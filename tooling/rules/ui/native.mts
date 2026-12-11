import type { MarkdownView } from 'obsidian';
import { ruleExamples } from '../../../src/rules/ruleExamples';
import type { RuleFile } from '../../../src/rules/ruleFile';
import {
  application,
  diagnostic,
  fs,
  ownerDocument,
  path,
  requireValue,
  type Config,
} from '../host.mts';
import {
  automation,
  awaitSources,
  compareBytes,
  createNotes,
  fileEvidence,
  guard,
  identify,
  install,
  inventory,
  restore,
  type FilesEvidence,
} from '../matrix.mts';
import { outsideControl } from '../scope-control.mts';
import { authoringGuards } from './authoringGuards.mts';
import { chatChecks } from './chat.mts';
import {
  allFiles,
  atViewport,
  authoredFile,
  byName,
  cases,
  checkListRows,
  collection,
  description,
  groupName,
  incompleteName,
  plugin,
  read,
  requiredRule,
  save,
  saved,
  screenshot,
  storedFile,
  type Recipe,
} from './evidence.mts';
import {
  accessible,
  author,
  click,
  control,
  ensure,
  inputValue,
  named,
  panel,
  pause,
  pick,
  press,
  selectField,
  shown,
  typeValue,
  verifyAuthored,
  waitFor,
} from './form.mts';
export { bind } from '../host.mts';

export { afterReloadOwner, beforeReloadOwner } from '../retire.mts';
export { identity, prepareForeground, quit, restoreWindow, verifyWindow } from '../window.mts';
export { identify, install, restore };
const modal = () => {
  const el = [...ownerDocument.querySelectorAll('.modal')].find(shown);
  ensure(el, 'Missing group modal');
  return el;
};
const statusText = () => panel().querySelector('.abyss-rule-body [role="status"]')?.textContent;
const updates = (cfg: Config, current: string, done = 0) =>
  save(cfg, 'progress', { current, done });
function phase(cfg: Config, label: string, work: () => Promise<unknown>) {
  guard(cfg);
  void (async () => {
    try {
      const details = await work();
      ensure(plugin().commandRuntimes.size === 0, 'Command Model runtime unexpectedly created');
      save(cfg, label + '-phase', { passed: true, details, commandRuntimes: 0 });
    } catch (error) {
      try {
        await screenshot(cfg, label + '-failure');
      } catch (screenshotError) {
        save(cfg, label + '-capture-error', { error: String(screenshotError) });
      }
      save(cfg, label + '-phase', {
        passed: false,
        error: diagnostic(error),
        alerts: [...ownerDocument.querySelectorAll('[role="alert"]')]
          .filter(shown)
          .map((e) => e.innerText),
        menus: [...ownerDocument.querySelectorAll('.menu')].filter(shown).map((e) => e.innerText),
        rules: plugin()?.rulesStore?.state.rules,
      });
    }
  })();
  return 'Started ' + label;
}
function checkCancel(cfg: Config) {
  ensure(!fs.existsSync(path.join(cfg.temp, 'cancel')), 'QA cancelled');
}
async function openRule(name: string) {
  await press(name);
  await control('Rule name');
  ensure((await inputValue('Rule name')) === name, 'Unexpected rule editor');
}
async function groupForFirst() {
  await pick('Rule group', '$new');
  await typeValue('Group name', 'Draft release workflow', modal);
  await typeValue('Group description', 'Temporary group', modal);
  await press('Create group', modal);
  const id = await waitFor(() => {
    const f = named(panel(), 'Rule group');
    return selectField(f) && f.value !== '$new' && f.value;
  }, 'assigned new group');
  await pick('Rule group', '$edit');
  await typeValue('Group name', groupName, modal);
  await typeValue('Group description', 'Manually authored native scenarios', modal);
  await press('Update group', modal);
  await waitFor(
    () =>
      plugin().rulesStore.state.groups.some(
        (g) =>
          g.id === id &&
          g.name === groupName &&
          g.description === 'Manually authored native scenarios',
      ) && saved(),
    'renamed saved group',
  );
  return id;
}
async function captureCleanExample(cfg: Config) {
  const rule = ruleExamples.find((example) => example.id === 'example-5');
  ensure(rule, 'Missing clean descendants example');
  const ids = await author(
    rule,
    'When a parent task is complete, mark its unfinished descendants done.',
  );
  await waitFor(saved, 'saved example for screenshots');
  const entry = requiredRule(rule.name);
  verifyAuthored(rule, entry.definition, ids);
  ensure(!entry.enabled, 'The example for screenshots must stay disabled');
  const desired = await control('Desired status');
  ensure(
    accessible(desired).startsWith('Desired status ') &&
      !desired.hasAttribute('aria-label') &&
      !desired.hasAttribute('title'),
    'Status picker must announce its field and selected value without a repeated hover label',
  );
  click(desired);
  const menu = await waitFor(
    () => [...ownerDocument.querySelectorAll('.abyss-rule-picker[role="dialog"]')].find(shown),
    'status choices',
  );
  const options = [...menu.querySelectorAll<HTMLButtonElement>('.abyss-view-state-option')];
  const statuses = plugin().ruleStatuses();
  ensure(
    statuses.length > 0 &&
      options.length > statuses.length &&
      statuses.every(
        (status, i) =>
          options[i]?.value === 'symbol:' + status.symbol &&
          accessible(requireValue(options[i], 'configured status')) ===
            status.name + ' [' + status.symbol + ']',
      ) &&
      options.slice(statuses.length).every((o) => o.value.startsWith('category:')),
    'Configured statuses and category defaults are out of order',
  );
  await screenshot(cfg, 'desktop-status-choices');
  ownerDocument.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await waitFor(
    () => !menu.isConnected && desired === ownerDocument.activeElement,
    'status picker returned focus',
  );
  await press('Task preview');
  await waitFor(() => panel().querySelector('[data-side="after"] ins'), 'clean example preview');
  await screenshot(cfg, 'rules-editor-desktop');
  await atViewport(cfg, 390, async () => {
    await control('Show task preview and chat');
    await screenshot(cfg, 'rules-editor-constrained');
    await press('Show task preview and chat');
    await control('Task preview');
    await screenshot(cfg, 'rules-preview-constrained');
  });
  save(cfg, 'screenshot-example', {
    name: rule.name,
    enabled: entry.enabled,
    when: entry.definition.when,
    then: entry.definition.then,
  });
  await press('Back to rules');
  await press('Delete ' + rule.name);
  await waitFor(() => !byName(rule.name) && saved(), 'removed screenshot rule');
}
export function authorRecipes(cfg: Config) {
  return phase(cfg, 'authorship', async () => {
    await collection(cfg);
    await captureCleanExample(cfg);
    const recipes = cases(cfg),
      authored = [];
    let group;
    for (const [index, c] of recipes.entries()) {
      checkCancel(cfg);
      updates(cfg, 'Authoring ' + c.definition.name, index);
      const ids = await author(c.definition, description(c));
      if (index === 0) group = await groupForFirst();
      if (index === 4) await pick('Rule group', requireValue(group, 'saved first group'));
      await waitFor(saved, 'saved form');
      const actual = byName(c.definition.name);
      ensure(actual && !actual.enabled, 'Expected disabled new rule');
      verifyAuthored(c.definition, actual.definition, ids);
      ensure(actual.definition.description === description(c), 'Description did not persist');
      if (index === 0 || index === 4)
        ensure(actual.definition.groupId === group, 'Group not assigned');
      const item = {
        id: c.id,
        ruleId: actual.definition.id,
        nodes: ids,
        definition: actual.definition,
        enabled: actual.enabled,
        revision: actual.revision,
      };
      save(cfg, 'cases/' + c.id + '-authored', item);
      authored.push(item);
      if (index === 4) {
        await press('Task preview');
        await waitFor(
          () => panel().querySelector('.abyss-rule-lane[data-side="after"]'),
          'nested preview',
        );
        await screenshot(cfg, 'desktop-nested-editor');
      }
      await press('Back to rules');
    }
    save(cfg, 'authored', { group, recipes: authored });
    return { count: authored.length, group };
  });
}
async function settled(cfg: Config, c: Recipe) {
  const p = plugin();
  await p.rulesRuntime.idle();
  await awaitSources(c, { ...cfg, scope: c.scope }, p, false);
  await pause(45);
  await p.rulesRuntime.idle();
  await waitFor(saved, 'saved counters');
}
async function replay(cfg: Config, recipes: Recipe[]) {
  await collection(cfg);
  await plugin().rulesRuntime.idle();
  await waitFor(saved, 'saved rules before replay');
  const before = allFiles(cfg, recipes),
    auto = automation(cfg),
    writes: string[] = [],
    activity: boolean[] = [];
  const ref = application.vault.on('modify', (f) => {
    if (f.path.startsWith(cfg.namespace + '/')) writes.push(f.path);
  });
  const off = plugin().rulesRuntime.subscribe(() =>
    activity.push(plugin().rulesRuntime.status.running),
  );
  try {
    const previous = plugin().rulesRuntime.status.report;
    await press('Run all rules');
    await waitFor(
      () => activity.includes(true) || previous !== plugin().rulesRuntime.status.report,
      'UI run-all dispatch',
    );
    await plugin().rulesRuntime.idle();
    await pause(80);
    await plugin().rulesRuntime.idle();
    const result = plugin().rulesRuntime.status.report,
      after = allFiles(cfg, recipes),
      again = automation(cfg);
    const summary = {
      result,
      activity,
      writes,
      counts: again.counts,
      bytesAndMtimesUnchanged: JSON.stringify(before) === JSON.stringify(after),
      automationBytesAndMtimeUnchanged: JSON.stringify(auto) === JSON.stringify(again),
    };
    ensure(
      result.changed === 0 &&
        result.issues.length === 0 &&
        !writes.length &&
        summary.bytesAndMtimesUnchanged &&
        summary.automationBytesAndMtimeUnchanged,
      'Manual replay failed ' + JSON.stringify(summary),
    );
    return summary;
  } finally {
    application.vault.offref(ref);
    off();
  }
}
export function exerciseRecipes(cfg: Config) {
  return phase(cfg, 'exercise', async () => {
    await collection(cfg);
    const authored = authoredFile(cfg),
      recipes = cases(cfg),
      results = [],
      failures = [];
    if (!application.vault.getAbstractFileByPath(cfg.scope))
      await application.vault.createFolder(cfg.scope);
    for (const [index, c] of recipes.entries()) {
      checkCancel(cfg);
      updates(cfg, 'Testing Markdown for ' + c.definition.name, index);
      const env = { ...cfg, scope: c.scope },
        p = plugin();
      try {
        const outside = outsideControl(c, cfg),
          controlCfg = { ...cfg, scope: outside.scope };
        await createNotes(outside.scenario, controlCfg);
        await awaitSources(outside.scenario, controlCfg, p, true);
        const controlBefore = inventory(outside.scenario, controlCfg);
        await createNotes(c, env);
        await awaitSources(c, env, p, true);
        const before = inventory(c, env),
          rule = requireValue(authored.recipes[index], c.id);
        click(await control('Enable ' + c.definition.name));
        if (index === 0) {
          click(requireValue(named(panel(), 'Run all rules'), 'Run all beside Enable'));
          await waitFor(
            () =>
              [...ownerDocument.querySelectorAll('.notice')].some(
                (notice) => notice.textContent === '1 confirmed run.',
              ),
            'manual run joined the pending enable',
          );
        }
        await waitFor(() => byName(c.definition.name)?.enabled, 'enabled UI switch');
        await settled(cfg, c);
        const after = inventory(c, env),
          count = automation(cfg).counts[rule.ruleId];
        const controlAfter = inventory(outside.scenario, controlCfg);
        save(cfg, 'cases/' + c.id + '-bytes', {
          outOfScope: { path: outside.scope, before: controlBefore, after: controlAfter },
          before,
          after,
          definition: rule.definition,
          expected: c.expected,
          markers: c.markers,
          dynamic: c.dynamic,
          count,
          expectedCount: c.expectedCount,
        });
        ensure(
          JSON.stringify(controlBefore) === JSON.stringify(controlAfter),
          'Matching out-of-scope fixture changed',
        );
        compareBytes(c, after);
        ensure(
          count === c.expectedCount,
          'Run count ' + count + ' for ' + c.id + ' expected ' + c.expectedCount,
        );
        for (const k of Object.keys(before))
          if (fileEvidence(before, k).text === fileEvidence(after, k).text)
            ensure(
              fileEvidence(before, k).mtimeNs === fileEvidence(after, k).mtimeNs,
              'Unchanged note rewritten in ' + c.id + '/' + k,
            );
        const badge = panel().querySelector('[data-rule-count="' + CSS.escape(rule.ruleId) + '"]');
        ensure(
          badge?.textContent === String(count) + (count === 1 ? ' run' : ' runs'),
          'Collection counter mismatched',
        );
        results.push({ recipe: c.id, targets: count, markdownFiles: Object.keys(after) });
      } catch (error) {
        const info = {
          recipe: c.id,
          error: diagnostic(error),
          actual: inventory(c, env),
          runtimeReport: p.rulesRuntime.status.report,
          rule: byName(c.definition.name),
        };
        save(cfg, 'cases/' + c.id + '-failure', info);
        failures.push(info);
      }
    }
    const repeat = await replay(cfg, recipes);
    save(cfg, 'replay', repeat);
    save(cfg, 'recipe-results', { results, failures, repeat });
    ensure(
      !failures.length,
      'Markdown or counter assertion failed for ' + failures.map((v) => v.recipe).join(', '),
    );
    return { recipes: results, repeat };
  });
}
async function checkVaultEvidence(cfg: Config, scope: string) {
  const file = scope + '/Preview paging.md';
  const local = path.join(cfg.vault, file);
  const tasks = Array.from({ length: 43 }, (_, i) => 'прочитать страницу ' + String(i + 1));
  const markdown = tasks.map((title) => '- [ ] ' + title + ' #matrix-subject').join('\n') + '\n';
  const note = await application.vault.create(file, markdown);
  const initialTime = fs.statSync(local, { bigint: true }).mtimeNs;
  const expected = '44 initial matches · 43 would change';
  try {
    const dryRun = await waitFor(() => {
      const details = panel().querySelector<HTMLDetailsElement>('.abyss-rule-dry-run');
      return details?.querySelector('summary')?.textContent?.includes(expected) && details;
    }, expected);
    const rows = () => [...dryRun.querySelectorAll<HTMLElement>('.abyss-statistics-evidence-row')];
    const summary = requireValue(dryRun.querySelector('summary'), 'dry run disclosure');
    ensure(rows().length === 0, 'Collapsed preview mounted results');
    click(summary);
    await waitFor(() => rows().length === 41, '40 changes and one already satisfied match');
    await screenshot(cfg, 'vault-dry-run');
    await press('Load more', () => dryRun);
    ensure(rows().length === 44, 'Missing evidence after pagination');
    click(summary);
    await waitFor(() => rows().length === 0, 'collapsed evidence released rows');
    click(summary);
    await waitFor(() => rows().length === 41, 'reopened first page');
    await press('Load more', () => dryRun);
    const editor = requireValue(
      application.workspace
        .getLeavesOfType('task-calendar-panel')
        .find((l) => l.view.containerEl.contains(dryRun)),
      'source editor leaf',
    );
    const last = requireValue(tasks[42], 'last task title');
    const button = await control(last, () => dryRun);
    click(button);
    const leaf = await waitFor(
      () =>
        application.workspace
          .getLeavesOfType('markdown')
          .find((candidate) => candidate.view.getState()['file'] === file),
      'preview opened the current native note',
    );
    try {
      const view = leaf.view as MarkdownView;
      await waitFor(
        () => view.editor.getCursor().line === 42 || view.getEphemeralState()['line'] === 42,
        'source navigation to line 43',
      );
    } finally {
      leaf.detach();
      await application.workspace.revealLeaf(editor);
      application.workspace.setActiveLeaf(editor, { focus: true });
    }
    await waitFor(
      () =>
        shown(editor.view.containerEl) &&
        editor.view.containerEl.querySelector('.abyss-rule-dry-run'),
      'dry run after source navigation',
    );
    ensure(
      fs.readFileSync(local, 'utf8') === markdown &&
        fs.statSync(local, { bigint: true }).mtimeNs === initialTime,
      'Evidence modified the source',
    );
    save(cfg, 'vault-evidence', {
      count: expected,
      firstPageRows: 41,
      expandedRows: 44,
      source: file,
      openedLine: 43,
      mtimeNs: String(initialTime),
    });
  } finally {
    await application.vault.delete(note);
  }
  await waitFor(
    () =>
      panel()
        .querySelector('.abyss-rule-dry-run summary')
        ?.textContent?.includes('1 initial match · 0 would change'),
    'evidence refreshed after deletion',
  );
}
export function interactionChecks(cfg: Config) {
  return phase(cfg, 'interaction', async () => {
    const recipes = cases(cfg),
      authored = authoredFile(cfg);
    await collection(cfg);
    updates(cfg, 'Testing groups, list and card views');
    await press('Cards');
    ensure((await control('Cards')).getAttribute('aria-pressed') === 'true', 'Cards not selected');
    await screenshot(cfg, 'desktop-cards');
    await pick('Group filter', authored.group);
    const grouped = [...panel().querySelectorAll<HTMLElement>('article[data-rule-id]')]
      .map((e) => requireValue(e.dataset['ruleId'], 'rule row ID'))
      .sort((a, b) => a.localeCompare(b));
    ensure(
      JSON.stringify(grouped) ===
        JSON.stringify(
          [
            requireValue(authored.recipes[0], 'first recipe').ruleId,
            requireValue(authored.recipes[4], 'fifth recipe').ruleId,
          ].sort((a, b) => a.localeCompare(b)),
        ),
      'Group filter did not limit rows',
    );
    await press('New');
    await typeValue('Rule name', 'Disposable filtered rule');
    await typeValue('Rule description', 'Created in this group');
    await press('Back to rules');
    await waitFor(
      () => byName('Disposable filtered rule')?.definition.groupId === authored.group,
      'new row group from filter',
    );
    const disposable = 'Disposable filtered rule';
    await openRule(disposable);
    async function newGroup(name: string) {
      await pick('Rule group', '$new');
      await typeValue('Group name', name, modal);
      await press('Create group', modal);
      return await waitFor(
        () => saved() && plugin().rulesStore.state.groups.find((g) => g.name === name)?.id,
        name,
      );
    }
    const movedGroup = await newGroup('Only member will move');
    await pick('Rule group', authored.group);
    await waitFor(
      () => saved() && storedFile(cfg).groups.every((g) => g.id !== movedGroup),
      'empty group pruned after moving sole member',
    );
    const deletedGroup = await newGroup('Only member will be deleted');
    await press('Back to rules');
    await pick('Group filter', deletedGroup);
    await press('Delete ' + disposable);
    await waitFor(
      () =>
        !byName(disposable) &&
        saved() &&
        storedFile(cfg).groups.every((g) => g.id !== deletedGroup),
      'deleted last member and its group',
    );
    ensure(
      (await inputValue('Group filter')) === '',
      'Removing the selected group did not return to all rules',
    );
    save(cfg, 'empty-groups', { movedGroup, deletedGroup, remaining: storedFile(cfg).groups });
    await press('List');
    ensure((await control('List')).getAttribute('aria-pressed') === 'true', 'List not selected');
    await atViewport(cfg, 1520, async () => {
      checkListRows(panel(), false);
      await screenshot(cfg, 'desktop-list');
    });
    await atViewport(cfg, 390, async () => {
      checkListRows(panel(), true);
      await screenshot(cfg, 'rules-list-constrained');
    });
    updates(cfg, 'Testing vault dry run and active autosave');
    const first = requireValue(recipes[0], 'first recipe');
    await openRule(first.definition.name);
    await press('Task preview');
    await waitFor(
      () =>
        panel().querySelector('[data-side="before"] mark') &&
        panel().querySelector('[data-side="after"] ins'),
      'highlighted preview before and after',
    );
    await screenshot(cfg, 'desktop-editor-preview');
    const beforeUI = allFiles(cfg, recipes);
    ensure(!panel().querySelector('.abyss-rule-dry-run'), 'Enabled rule still shows a dry run');
    ensure(!panel().querySelector('.abyss-rule-preview details'), 'Sample editing still visible');
    await press('Enable rule');
    await checkVaultEvidence(cfg, first.scope);
    ensure(
      JSON.stringify(beforeUI) === JSON.stringify(allFiles(cfg, recipes)),
      'Dry run changed Markdown',
    );
    await press('Enable rule');
    await waitFor(
      () => requiredRule(first.definition.name).enabled && saved(),
      're-enabled first rule',
    );
    const titleId = requireValue(
      requireValue(authored.recipes[0], 'first recipe').nodes['title'],
      'title node',
    );
    const field = () =>
      requireValue(
        panel().querySelector('[data-rule-node="' + CSS.escape(titleId) + '"]'),
        'title field',
      );
    await typeValue('Condition value', 'прочитать временно', field);
    await waitFor(
      () => !requiredRule(first.definition.name).enabled && saved(),
      'paused changed active rule',
    );
    await typeValue('Condition value', 'прочитать', field);
    await press('Back to rules');
    await waitFor(
      () => requiredRule(first.definition.name).enabled && saved(),
      'valid active rule resumed',
    );
    await openRule(first.definition.name);
    await press('Task preview');
    await atViewport(cfg, 390, async () => {
      await control('Show task preview and chat');
      await screenshot(cfg, 'constrained-editor');
      await press('Show task preview and chat');
      await control('Task preview');
      await screenshot(cfg, 'constrained-preview');
      await press('Chat');
      await control('Connect provider');
      await screenshot(cfg, 'constrained-chat');
      const close = [...panel().querySelectorAll('button')].find(
        (e) =>
          shown(e) &&
          /close|hide/i.test(e.getAttribute('aria-label') || '') &&
          e.getAttribute('aria-label') !== 'Back to rules',
      );
      if (close) click(close);
    });
    updates(cfg, 'Testing disabled and deterministic provider chat');
    const chat = await chatChecks(
      cfg,
      first.definition.name,
      requireValue(recipes[1], 'second recipe').definition.name,
    );
    save(cfg, 'chat', chat);
    save(cfg, 'authoring-guards', await authoringGuards(cfg));
    return {
      group: authored.group,
      grouped,
      activeAutosave: true,
      previewMarkdownUnchanged: true,
      chat,
    };
  });
}
export function beforeReload(cfg: Config) {
  return phase(cfg, 'before-reload', async () => {
    await collection(cfg);
    const recipes = cases(cfg);
    const copy = structuredClone(requireValue(recipes[0], 'first recipe').definition);
    const draftRule = { ...copy, name: incompleteName };
    const ids = await author(draftRule, 'This draft stays disabled across reload');
    await press('Enable rule');
    await waitFor(() => byName(incompleteName)?.enabled, 'active draft');
    const titleId = requireValue(ids['title'], 'title condition');
    const area = () =>
      requireValue(
        panel().querySelector('[data-rule-node="' + CSS.escape(titleId) + '"]'),
        'title predicate',
      );
    await typeValue('Condition value', '', area);
    await waitFor(
      () => !requiredRule(incompleteName).enabled && Boolean(statusText()) && saved(),
      'paused incomplete draft',
    );
    await press('Back to rules');
    await waitFor(
      () => !requiredRule(incompleteName).enabled && saved(),
      'incomplete draft stayed paused on Back',
    );
    await openRule(incompleteName);
    ensure((await inputValue('Condition value', area)) === '', 'Incomplete content lost on back');
    await typeValue('Rule description', 'Persist edits from inside the editor');
    await waitFor(saved, 'saved incomplete edit before reload');
    const file = storedFile(cfg);
    ensure(file.rules.length === 15, 'Unexpected number of rules before reload');
    save(cfg, 'automation-before-reload', file);
    return { ruleId: requiredRule(incompleteName).definition.id, titleNode: titleId };
  });
}
export function afterReload(cfg: Config) {
  return phase(cfg, 'after-reload', async () => {
    await waitFor(
      () =>
        plugin()?.rulesStore?.state.ready &&
        plugin().taskIndex.integrationReads().capture().lifecycle === 'ready',
      'candidate ready after reload',
    );
    await collection(cfg);
    const savedBefore = read<RuleFile>(cfg, 'automation-before-reload'),
      actual = storedFile(cfg);
    ensure(
      JSON.stringify(actual) === JSON.stringify(savedBefore),
      'Rule configuration changed across reload',
    );
    const recipes = cases(cfg),
      authored = authoredFile(cfg);
    for (const [i, c] of recipes.entries()) {
      const entry = requiredRule(c.definition.name);
      verifyAuthored(c.definition, entry.definition, requireValue(authored.recipes[i], c.id).nodes);
      ensure(
        entry.enabled && entry.runCount === c.expectedCount,
        'Lost enabled state or run count after reload',
      );
    }
    await openRule(incompleteName);
    const draft = requiredRule(incompleteName);
    ensure(
      !draft.enabled &&
        draft.definition.description === 'Persist edits from inside the editor' &&
        Boolean(statusText()),
      'Invalid draft lost after reload',
    );
    await screenshot(cfg, 'reloaded-incomplete-draft');
    await press('Back to rules');
    await press('Delete ' + incompleteName);
    await waitFor(() => !byName(incompleteName) && saved(), 'removed disposable draft');
    save(cfg, 'automation-after-reload', actual);
    return {
      restoredRules: actual.rules.length,
      groupCount: actual.groups.length,
      replay: await replay(cfg, recipes),
    };
  });
}
async function dependent(cfg: Config, want: string, counter: number) {
  await waitFor(
    () =>
      plugin()?.rulesStore?.state.ready &&
      plugin().taskIndex.integrationReads().capture().lifecycle === 'ready',
    'rules/index after external edit',
  );
  const recipes = cases(cfg),
    item = requireValue(
      recipes.find((recipe) => recipe.id === 'example-14'),
      'last recipe',
    ),
    record = requireValue(
      authoredFile(cfg).recipes.find((recipe) => recipe.id === 'example-14'),
      'last authored rule',
    );
  await waitFor(
    () => {
      const match = inventory(item, { ...cfg, scope: item.scope })['Match.md'];
      return (
        match?.text.includes('🛫 ' + want) &&
        byName(item.definition.name)?.runCount === counter &&
        saved()
      );
    },
    'dependent native correction ' + want,
    35000,
  );
  await settled(cfg, item);
  const result = inventory(item, { ...cfg, scope: item.scope });
  const original = read<{ after: FilesEvidence }>(cfg, 'cases/' + item.id + '-bytes').after;
  ensure(
    fileEvidence(result, 'Match.md').text ===
      fileEvidence(original, 'Match.md').text.replace('2024-03-04', want),
    'Dependent Markdown changed outside start date',
  );
  for (const k of Object.keys(original))
    if (k !== 'Match.md' && k !== 'Later.md')
      ensure(
        JSON.stringify(result[k]) === JSON.stringify(original[k]),
        'Unrelated dependency fixture changed: ' + k,
      );
  ensure(
    automation(cfg).counts[record.ruleId] === counter,
    'Persisted dependency counter mismatch',
  );
  await collection(cfg);
  return { date: want, counter, files: result, replay: await replay(cfg, recipes) };
}
export const liveDependency = (cfg: Config) =>
  phase(cfg, 'live-dependency', () => dependent(cfg, '2024-03-09', 2));
export const offlineDependency = (cfg: Config) =>
  phase(cfg, 'offline-dependency', () => dependent(cfg, '2024-03-14', 3));
