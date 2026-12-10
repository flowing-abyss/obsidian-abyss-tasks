import type { RuleDefinition } from '../../../src/rules/ruleSchema';
import { application, fs, path, requireValue, type Config } from '../host.mts';
import { guard } from '../matrix.mts';
import { byName, collection, plugin, requiredRule, saved, storedFile } from './evidence.mts';
import {
  author,
  control,
  ensure,
  named,
  panel,
  press,
  selectField,
  shown,
  typeValue,
  valueField,
  waitFor,
} from './form.mts';

const name = 'UI editor guard fixture';
const initial = '- [ ] Unrelated\n';
const first = initial + '- [ ] Ready #qa-edited\n';
const waiting = first + '- [ ] Ready!\n';
const fixed = first + '- [ ] Ready! #qa-edited\n';

function definition(file: string): RuleDefinition {
  return {
    id: 'qa-editor',
    name,
    when: {
      id: 'when',
      kind: 'group',
      match: 'all',
      children: [
        { id: 'path', kind: 'predicate', field: 'filePath', op: 'equals', value: file },
        { id: 'title', kind: 'predicate', field: 'title', op: 'equals', value: 'Ready' },
      ],
    },
    then: [{ id: 'tag', kind: 'addTag', value: '#qa-edited' }],
  };
}
function field(root: HTMLElement, id: string) {
  return () =>
    requireValue(
      root.querySelector<HTMLElement>('[data-rule-node="' + CSS.escape(id) + '"]'),
      'guard title row',
    );
}
function bytes(cfg: Config, file: string) {
  return fs.readFileSync(path.join(cfg.vault, file), 'utf8');
}
async function accepted(cfg: Config, file: string, text: string, count: number) {
  await waitFor(() => {
    const source = plugin().taskIndex.projectSources().get(file);
    return (
      source.type === 'ok' &&
      source.value?.content === text &&
      bytes(cfg, file) === text &&
      requiredRule(name).runCount === count &&
      saved() &&
      !plugin().rulesRuntime.status.running
    );
  }, 'accepted guard Markdown and count ' + count);
}
function disk(cfg: Config) {
  return requireValue(
    storedFile(cfg).rules.find((r) => r.definition.name === name),
    'guard rule on disk',
  );
}
export async function secondEditor(openName: string) {
  const leaf = application.workspace.getLeaf('split', 'vertical');
  try {
    await leaf.setViewState({ type: 'task-calendar-panel', active: true });
    const root = await waitFor(() => {
      const view = leaf.view.containerEl.querySelector<HTMLElement>('.abyss-panel-view');
      return shown(view) && view;
    }, 'second native panel');
    const host = () => root;
    await press('Rules', host);
    await press(openName, host);
    await control('Rule name', host);
    return {
      root,
      close: () => {
        leaf.detach();
      },
    };
  } catch (error) {
    leaf.detach();
    throw error;
  }
}
function semanticKeystroke(input: HTMLElement) {
  ensure(
    valueField(input) && !selectField(input) && input.value === 'Ready',
    'Expected active title condition',
  );
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  input.setRangeText('!', input.selectionStart ?? 0, input.selectionEnd ?? 0, 'end');
  input.dispatchEvent(
    new InputEvent('input', { bubbles: true, data: '!', inputType: 'insertText' }),
  );
  ensure(
    requiredRule(name).enabled === false,
    'First semantic input event returned with the rule still active',
  );
}
export async function authoringGuards(cfg: Config) {
  guard(cfg);
  await collection(cfg);
  const file = cfg.scope + '/Authoring guard.md';
  ensure(
    !application.vault.getAbstractFileByPath(file) && !byName(name),
    'Guard fixture already exists',
  );
  const note = await application.vault.create(file, initial);
  let split: Awaited<ReturnType<typeof secondEditor>> | undefined;
  try {
    const ids = await author(definition(file), 'Baseline metadata');
    const title = requireValue(ids['title'], 'guard title node'),
      primary = panel(),
      host = () => primary;
    await press('Enable rule', host);
    await waitFor(() => requiredRule(name).enabled && saved(), 'initial enabled guard');
    const initialRevision = disk(cfg).revision;
    await typeValue('Rule description', 'Metadata may stay live', host);
    await waitFor(
      () => saved() && disk(cfg).definition.description === 'Metadata may stay live',
      'persisted metadata',
    );
    ensure(
      disk(cfg).enabled && disk(cfg).revision > initialRevision,
      'Metadata edit paused the rule',
    );
    await application.vault.modify(note, initial + '- [ ] Ready\n');
    await accepted(cfg, file, first, 1);
    split = await secondEditor(name);
    const rival = split.root;
    semanticKeystroke(await control('Condition value', field(primary, title)));
    await application.vault.modify(note, waiting);
    await accepted(cfg, file, waiting, 1);
    const lease = disk(cfg),
      fileTime = fs.statSync(path.join(cfg.vault, file), { bigint: true }).mtimeNs;
    await typeValue('Condition value', 'Second editor attempt', field(rival, title));
    await waitFor(
      () =>
        rival
          .querySelector('.abyss-rule-surface [role="alert"]')
          ?.textContent?.includes('another view'),
      'second editor conflict',
    );
    await plugin().rulesRuntime.runAll();
    await accepted(cfg, file, waiting, 1);
    ensure(
      JSON.stringify(disk(cfg)) === JSON.stringify(lease),
      'Rejected second editor changed the saved rule',
    );
    ensure(
      fs.statSync(path.join(cfg.vault, file), { bigint: true }).mtimeNs === fileTime,
      'Paused rule rewrote matching Markdown',
    );
    await press('Enable rule', host);
    await accepted(cfg, file, fixed, 2);
    ensure(
      disk(cfg).enabled && !!named(primary, 'Back to rules'),
      'Explicit enable failed in the open editor',
    );
    return {
      initialRevision,
      pausedRevision: lease.revision,
      enabledRevision: disk(cfg).revision,
      metadataStayedEnabled: true,
      firstInputPaused: true,
      secondEditorRejected: true,
      pausedBytes: waiting,
      pausedMtime: String(fileTime),
      pausedCount: lease.runCount,
      enabledBytes: fixed,
      enabledCount: disk(cfg).runCount,
    };
  } finally {
    split?.close();
    await collection(cfg);
    if (byName(name)) {
      await press('Delete ' + name);
      await waitFor(() => !byName(name) && saved(), 'removed guard rule');
    }
    await application.vault.delete(note);
  }
}
