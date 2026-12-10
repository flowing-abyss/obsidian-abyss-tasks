import { WorkspaceLeaf, type App } from 'obsidian';
import { expect, it, vi } from 'vitest';
import { AppState } from '../src/app/AppState';
import { RailPanel } from '../src/panels/RailPanel';
import { RulesSurface } from '../src/panels/rules/RulesSurface';
import { RulesStore } from '../src/rules/RuleStore';
import type { RulesPanelServices } from '../src/rules/RulesPanelServices';
import { ruleExamples } from '../src/rules/ruleExamples';
import { exampleRuleStatuses } from '../src/rules/ruleSchema';
import { validateRule } from '../src/rules/ruleValidation';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';
import { TagManager } from '../src/tags/TagManager';
import { PanelView } from '../src/views/PanelView';
import { panelTitle } from '../src/views/panelTitle';
import {
  configuredTaskApplication,
  createAppWithFiles,
  expectDefined,
  freshContainer,
  useRealMoment,
} from './helpers';

useRealMoment();
it('places Rules immediately before Analysis and names its phone header', () => {
  const rail = freshContainer();
  new RailPanel(new AppState(), {}, undefined, { rules: true, statistics: true }).mount(rail);
  const items = Array.from(rail.querySelectorAll('button'), (b) => b.ariaLabel);
  expect(items.slice(items.indexOf('Projects'), items.indexOf('Search'))).toEqual([
    'Projects',
    'Rules',
    'Analysis',
  ]);
  expect(panelTitle('rules', () => '')).toBe('Rules');
});
async function harness(write = vi.fn(async () => {}), saved: string | null = null) {
  let bytes = saved;
  const store = new RulesStore(
    {
      read: async () => bytes,
      write: async (_expected, content) => {
        await write();
        bytes = content;
      },
    },
    (def) => validateRule(def, exampleRuleStatuses),
  );
  await store.load();
  const rule = expectDefined(ruleExamples[0]);
  if (saved === null) await store.addRule(rule);
  const center = freshContainer(),
    right = freshContainer();
  const chatState = {
    messages: [],
    busy: false,
    ruleId: undefined as string | undefined,
    available: false,
  };
  const send = vi.fn(async () => {}),
    attach = vi.fn((id?: string) => {
      chatState.ruleId = id;
    }),
    reset = vi.fn(),
    configure = vi.fn();
  let statusChanged = (): void => {};
  const runtime = {
    status: {
      running: false,
      report: { changed: 0, issues: [] as Array<{ ruleId: string; message: string }> },
    },
    subscribe: (listener: () => void) => {
      statusChanged = listener;
      return () => {};
    },
    notify: () => {
      statusChanged();
    },
    runAll: vi.fn(async () => ({ changed: 0, issues: [] })),
    resumeArchive: vi.fn(async () => {}),
  };
  const svc = {
    store,
    runtime,
    id: () => 'fresh',
    statuses: () => exampleRuleStatuses,
    preview: vi.fn(async () => ({
      evaluation: { matched: true, evidence: [], intents: [], skipped: [] },
      before: [],
      after: [],
      stable: true,
    })),
    createChat: () => ({
      state: chatState,
      send,
      attach,
      reset,
      subscribe: () => () => {},
      dispose: vi.fn(),
    }),
  } as unknown as RulesPanelServices;
  const surface = new RulesSurface({
    app: await createAppWithFiles({}),
    center,
    right,
    services: svc,
    header: () => {},
    configure,
  });
  const get = (label: string, host = center) =>
    expectDefined(host.querySelector<HTMLElement>(`[aria-label="${label}"]`));
  return {
    store,
    rule,
    center,
    right,
    surface,
    get,
    runtime,
    configure,
    services: svc,
    chatState,
    reset,
  };
}
it('commits typing immediately and keeps the editor, caret and draft through count notifications', async () => {
  const { store, rule, center, surface, get } = await harness();
  get(rule.name).click();
  const name = get('Rule name') as HTMLInputElement;
  name.focus();
  name.value = 'Edited name';
  name.setSelectionRange(3, 3);
  name.dispatchEvent(new Event('input'));
  expect(store.state.rules[0]?.definition.name).toBe('Edited name');
  await store.recordFixes(new Map([[rule.id, 2]]));
  expect(get('Rule name')).toBe(name);
  expect(name.selectionStart).toBe(3);
  get('Back to rules').click();
  expect(center.textContent).toContain('2 fixes');
  expect(get('Delete Edited name').previousElementSibling?.getAttribute('role')).toBe('switch');
  get('Cards').click();
  expect(get('Cards').getAttribute('aria-pressed')).toBe('true');
  surface.dispose();
});
it('keeps an enabled rule with a missing group visible in Ungrouped with its recovery controls', async () => {
  const definition = { ...expectDefined(ruleExamples[0]), groupId: 'removed' };
  const entry = {
    definition,
    revision: 3,
    enabled: true,
    runCount: 7,
    pendingArchive: { source: 'Inbox.md', line: 9, destination: 'Archive.md', token: 'receipt' },
  };
  const saved = JSON.stringify({
    version: 1,
    groups: [{ id: 'present', name: 'Existing' }],
    rules: [entry],
  });
  const { store, get, surface, runtime } = await harness(undefined, saved);
  expect(get(definition.name).closest('section')?.querySelector('h3')?.textContent).toBe(
    'Ungrouped',
  );
  expect(get(`Enable ${definition.name}`).getAttribute('aria-checked')).toBe('true');
  expect(get(`Delete ${definition.name}`)).toBeDefined();
  runtime.resumeArchive.mockImplementation(async () => {
    await store.resumeArchive(definition.id, 'receipt', 3);
  });
  get('Resume archive').click();
  expect(runtime.resumeArchive).toHaveBeenCalledWith(definition.id, 'receipt', 3);
  get(`Enable ${definition.name}`).dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
  );
  expect(store.state.rules[0]?.enabled).toBe(false);
  get(definition.name).click();
  const group = get('Rule group') as HTMLSelectElement;
  expect(group.selectedOptions[0]?.textContent).toBe('Ungrouped');
  expect(group.querySelector('[value="$edit"]')).toBeNull();
  group.value = 'present';
  group.dispatchEvent(new Event('change'));
  expect(store.state.rules[0]?.definition.groupId).toBe('present');
  get('Back to rules').click();
  expect(get(definition.name).closest('section')?.querySelector('h3')?.textContent).toBe(
    'Existing',
  );
  get(`Delete ${definition.name}`).click();
  expect(store.state.rules).toEqual([]);
  surface.dispose();
});
it('shows pending archive inspection and requires the explicit resume control', async () => {
  const { store, rule, center, get, runtime, surface } = await harness();
  await store.setEnabled(rule.id, 1, true);
  await store.beginArchive(rule.id, 2, {
    source: 'Inbox.md',
    line: 9,
    destination: 'Archive.md',
    token: 'receipt',
  });
  expect(center.textContent).toContain('Inbox.md');
  expect(center.textContent).toContain('Archive.md');
  get('Run all rules').click();
  expect(runtime.resumeArchive).not.toHaveBeenCalled();
  get('Resume archive').click();
  expect(runtime.resumeArchive).toHaveBeenCalledWith(rule.id, 'receipt', 2);
  surface.dispose();
});
it('provides local provider configuration and keeps the Send menu reachable with an empty composer', async () => {
  const { get, right, configure, surface } = await harness();
  get('Chat', right).click();
  get('Connect provider', right).click();
  expect(configure).toHaveBeenCalledOnce();
  expect((get('Send', right) as HTMLButtonElement).disabled).toBe(false);
  surface.dispose();
});

it('highlights only the link and changes the two matches without marking intervening Markdown', async () => {
  const { renderRuleComparison } = await import('../src/panels/rules/ruleComparison');
  const { previewRule } = await import('../src/rules/rulePreview');
  const { runRuleWork } = await import('../src/rules/ruleWork');
  const options = {
    statuses: exampleRuleStatuses,
    today: '2026-07-14',
    compute: async (
      mode: Parameters<typeof runRuleWork>[0],
      input: Parameters<typeof runRuleWork>[1],
    ) => runRuleWork(mode, input),
  };
  const linked = expectDefined(ruleExamples[7]);
  const host = freshContainer();
  renderRuleComparison(
    host,
    linked,
    await previewRule(linked, options, new AbortController().signal),
  );
  expect(host.querySelector('[aria-label="Before"] mark')?.textContent).toContain('[[Research/');
  const edited = await previewRule(linked, options, new AbortController().signal, {
    task: {
      title: 'No title link',
      description:
        '[paper](Research/Release%20brief.md#Methods) and [[Release brief|draft]] and [[Research/Release%20brief.md|literal]]',
    },
  });
  host.empty();
  renderRuleComparison(host, linked, edited);
  expect(
    Array.from(host.querySelectorAll('[aria-label="Before"] mark'), (m) => m.textContent),
  ).toEqual(['[paper](Research/Release%20brief.md#Methods)', '[[Release brief|draft]]']);
  const rule = {
    ...expectDefined(ruleExamples[10]),
    when: {
      kind: 'group',
      id: 'w',
      match: 'all',
      children: [{ id: 'p', kind: 'predicate', field: 'comment', op: 'contains', value: 'ticket' }],
    },
    then: [{ id: 'r', kind: 'replace', conditionId: 'p', value: 'issue' }],
  } as const;
  const preview = await previewRule(rule, options, new AbortController().signal, {
    task: { comment: 'First ticket **between** second ticket.' },
  });
  host.empty();
  renderRuleComparison(host, rule, preview);
  const marks = Array.from(
    host.querySelectorAll('[aria-label="After"] mark'),
    (m) => m.textContent,
  );
  expect(marks).toEqual(['issue', 'issue']);
  const withGap = { ...rule, then: [{ ...rule.then[0], value: 'abc - def' }] };
  const repeated = await previewRule(withGap, options, new AbortController().signal, {
    task: { comment: 'ticket - ticket' },
  });
  host.empty();
  renderRuleComparison(host, withGap, repeated);
  expect(
    Array.from(host.querySelectorAll('[aria-label="After"] mark'), (m) => m.textContent),
  ).toEqual(['abc - def', 'abc - def']);
});

it('reconstructs the open rule when returning via the native rail and keeps task details out of its inspector', async () => {
  const { services, surface, rule } = await harness();
  surface.dispose();
  const app = await createAppWithFiles({ 'Tasks.md': '- [ ] Example\n' });
  const settings = structuredClone(DEFAULT_SETTINGS),
    tasks = configuredTaskApplication(app, settings, { authority: true });
  await tasks.index.initialize();
  const tags = new TagManager(app, settings, async () => {}, {
    check: () => 'ready',
    apply: async (_change, live) => {
      live();
    },
  });
  const leaf = new (WorkspaceLeaf as unknown as { new (app: App): WorkspaceLeaf })(app);
  const view = new PanelView(
    leaf,
    settings,
    tags,
    tasks.index,
    tasks.tasks,
    tasks.statusRegistry,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    services,
  );
  const by = (label: string) =>
    expectDefined(view.contentEl.querySelector<HTMLElement>(`[aria-label="${label}"]`));
  await view.onOpen();
  try {
    by('Rules').click();
    by(rule.name).click();
    by('Chat').click();
    expect(view.contentEl.querySelector('.abyss-right .abyss-rule-chat')).not.toBeNull();
    by('Tasks').click();
    expect(view.contentEl.querySelector('.abyss-rule-chat')).toBeNull();
    by('Rules').click();
    expect((by('Rule name') as HTMLInputElement).value).toBe(rule.name);
    expect(by('Chat').getAttribute('aria-pressed')).toBe('true');
  } finally {
    await view.onClose();
  }
});
it('uses a keyboard-operable native toggle and rolls it back when an invalid draft cannot be enabled', async () => {
  const { get, surface, store } = await harness();
  get('New').click();
  const control = get('Enable rule');
  expect(control.tagName).toBe('DIV');
  control.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
  expect(control.getAttribute('aria-checked')).toBe('false');
  expect(store.state.rules.find((entry) => entry.definition.id === 'fresh')?.enabled).toBe(false);
  surface.dispose();
});
it('preserves the retry control after a failed autosave promise rejects', async () => {
  const write = vi.fn(async () => {});
  const { get, surface, rule, store } = await harness(write);
  get(rule.name).click();
  write.mockRejectedValueOnce(Error('write failed'));
  const name = get('Rule name') as HTMLInputElement;
  name.value = 'Retry me';
  name.dispatchEvent(new Event('input'));
  await vi.waitFor(() => {
    expect(store.state.error).toBe('write failed');
  });
  expect(get('Retry')).toBeDefined();
  get('Retry').click();
  await vi.waitFor(() => {
    expect(store.state.saved).toBe(true);
  });
  expect(get('Rule name')).toBe(name);
  surface.dispose();
});
it('reports current rule conflicts in place without replacing a focused editor control', async () => {
  const { rule, runtime, get, center, surface } = await harness();
  get(rule.name).click();
  const name = get('Rule name');
  name.focus();
  runtime.status.report.issues.push({ ruleId: rule.id, message: 'Conflicting due dates.' });
  runtime.notify();
  expect(center.textContent).toContain('Conflicting due dates.');
  expect(get('Rule name')).toBe(name);
  surface.dispose();
});

it('cancels a detached chat turn when leaving its editor', async () => {
  const h = await harness();
  h.get(h.rule.name).click();
  h.get('Chat', h.right).click();
  h.get('Remove rule from context', h.right).click();
  h.chatState.busy = true;
  h.reset.mockClear();
  h.get('Back to rules').click();
  expect(h.reset).toHaveBeenCalledOnce();
  h.surface.dispose();
});
