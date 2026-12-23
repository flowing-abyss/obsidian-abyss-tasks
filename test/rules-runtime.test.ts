import { afterEach, expect, it, vi } from 'vitest';
import { RuleStorageConflict, RulesStore } from '../src/rules/RuleStore';
import type { RuleTaskWriter } from '../src/rules/RuleTaskWriter';
import { createRuleTaskWriter } from '../src/rules/RuleTaskWriter';
import { RulesRuntime } from '../src/rules/RulesRuntime';
import { ruleExamples } from '../src/rules/ruleExamples';
import type { RuleRunNotice } from '../src/rules/ruleRunNotice';
import { exampleRuleStatuses, type RuleDefinition } from '../src/rules/ruleSchema';
import { validateRule } from '../src/rules/ruleValidation';
import { runRuleWork } from '../src/rules/ruleWork';
import { deferred, expectDefined, flushMicrotasks } from './helpers';
import { publicApiHarness } from './support/publicApiHarness';
import { definition } from './support/ruleFixtures';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const stop of cleanup.splice(0).reverse()) stop();
});
async function fixture(
  files: Record<string, string>,
  initialReady = true,
  initialRules: string | null = null,
  options?: Parameters<typeof publicApiHarness>[1],
) {
  let ready = initialReady;
  const h = await publicApiHarness(files, options);
  cleanup.push(() => {
    h.dispose();
  });
  let raw = initialRules;
  const port = {
    read: async () => raw,
    write: async (expected: string | null, next: string) => {
      if (expected !== raw) throw new RuleStorageConflict('Concurrent edit');
      raw = next;
    },
  };
  const store = new RulesStore(port, validateRule);
  const resolve = vi.fn<(target: string, from: string) => string | undefined>(() => undefined);
  const paths = vi.fn(() => Object.keys(files));
  const compute = vi.fn(
    async (
      mode: Parameters<typeof runRuleWork>[0],
      input: Parameters<typeof runRuleWork>[1],
      _background: boolean,
    ) => runRuleWork(mode, input),
  );
  const writer = vi.fn<RuleTaskWriter>(createRuleTaskWriter(h.service));
  const applied = vi.fn<(notice: RuleRunNotice) => void>();
  const reportFailure = vi.fn<(message: string, delivery?: 'notice' | 'log') => void>();
  const statuses = vi.fn(() => exampleRuleStatuses);
  const runtime = new RulesRuntime({
    store,
    paths,
    roots: (path) => h.index.list({ filePath: path }),
    settled: (path) => h.reads.coverage({ path }).type === 'ok',
    ready: () => ready,
    complete: () => h.reads.coverage().type === 'ok',
    resolve,
    statuses,
    today: () => '2026-12-10',
    yield: async () => {},
    compute,
    write: writer,
    applied,
    id: () => crypto.randomUUID(),
    report: reportFailure,
  });
  cleanup.push(() => {
    runtime.dispose();
    store.dispose();
  });
  const sub = h.reads.subscribe((e) => {
    if (e.type === 'accepted') runtime.accepted(e.change);
    else if (e.type === 'health') runtime.sourceHealth(e.change.filePath, e.change.phase);
  });
  cleanup.push(sub.unsubscribe);
  h.reads.activateOccurrences();
  await store.load();
  const enable = async (def: RuleDefinition) => {
    const item = await store.addRule(def);
    await store.setEnabled(def.id, item.revision, true);
  };
  return {
    h,
    resolve,
    bytes: () => raw,
    reopen: () => new RulesStore(port, validateRule),
    store,
    runtime,
    paths,
    compute,
    writer,
    applied,
    reportFailure,
    statuses,
    storage: port,
    enable,
    makeReady() {
      ready = true;
      runtime.indexReady();
    },
  };
}
it('defers enabled catch-up until the index is ready and never scans a vault with no active rules', async () => {
  const f = await fixture({ 'Tasks.md': '- [ ] Read' }, false);
  await f.runtime.runAll();
  expect(f.paths).not.toHaveBeenCalled();
  await f.enable(expectDefined(ruleExamples[4]));
  await f.runtime.idle();
  expect(f.paths).not.toHaveBeenCalled();
  f.makeReady();
  await f.runtime.idle();
  expect(f.paths).toHaveBeenCalledTimes(1);
  expect(f.compute.mock.calls.some((c) => c[2])).toBe(true);
});
it('applies saved rules when the store becomes ready after the index', async () => {
  const rule = expectDefined(ruleExamples[0]);
  const f = await fixture(
    { 'Books.md': '- [ ] прочитать книгу' },
    true,
    JSON.stringify({
      version: 1,
      groups: [],
      rules: [{ definition: rule, enabled: true, revision: 1, runCount: 0 }],
    }),
  );
  await f.runtime.idle();
  expect(await f.h.read('Books.md')).toContain('#category/reading');
  expect(f.store.state.rules[0]?.runCount).toBe(1);
  expect(f.paths).toHaveBeenCalledTimes(1);
});
it('repairs all descendants on accepted changes and counts only confirmed target changes', async () => {
  const f = await fixture({ 'Tasks.md': '- [ ] Release\n\t- [ ] Check\n\t\t- [ ] Proof' });
  await f.enable(expectDefined(ruleExamples[4]));
  await f.runtime.idle();
  await f.h.external('Tasks.md', '- [x] Release\n\t- [ ] Check\n\t\t- [ ] Proof');
  await f.runtime.idle();
  expect(await f.h.read('Tasks.md')).toMatch(/\[x\] Check[\s\S]*\[x\] Proof/u);
  expect(f.store.state.rules[0]?.runCount).toBe(2);
  expect(f.applied).toHaveBeenCalledExactlyOnceWith({
    title: 'Release',
    focus: 'Check',
    tasks: 2,
    subtasks: true,
    otherRules: 0,
    rules: [
      { name: expectDefined(ruleExamples[4]).name, results: ['Status set to Done'], more: false },
    ],
  });
  expect((await f.runtime.runAll()).changed).toBe(0);
  expect(f.applied).toHaveBeenCalledTimes(1);
  expect(f.store.state.rules[0]?.runCount).toBe(2);
});
it('waits for the enabled rule to be saved before reporting a manual run', async () => {
  const f = await fixture({ 'Books.md': '- [ ] прочитать книгу' });
  const rule = expectDefined(ruleExamples[0]);
  const entry = await f.store.addRule(rule);
  const saving = f.store.setEnabled(rule.id, entry.revision, true);
  const manual = f.runtime.runAll();
  await saving;
  expect((await manual).changed).toBe(1);
  expect(f.applied).toHaveBeenCalledExactlyOnceWith({
    title: 'прочитать книгу',
    tasks: 1,
    subtasks: false,
    otherRules: 0,
    rules: [{ name: rule.name, results: ['Added #category/reading'], more: false }],
  });
  expect(f.store.state.rules[0]?.runCount).toBe(1);
  expect((await f.runtime.runAll()).changed).toBe(0);
  expect(f.applied).toHaveBeenCalledTimes(1);
});

it('previews and completes children of done parents alongside an unconfigured checkbox', async () => {
  const f = await fixture({
    'Family.md': '- [x] Release\n\t- [ ] Ship\n- [~] Parked\n\t- [ ] Keep open',
  });
  const rule = definition(
    { kind: 'predicate', id: 'done', field: 'category', op: 'equals', value: 'done' },
    { kind: 'setStatus', id: 'complete', target: 'descendants', value: { defaultFor: 'done' } },
  );
  const preview = await f.runtime.previewVault(rule, new AbortController().signal);
  expect(preview.matches.map((task) => task.title)).toEqual(['Release']);
  expect(preview.changes.map((task) => task.title)).toEqual(['Ship']);
  expect(preview.issues).toEqual([]);
  await f.enable(rule);
  expect((await f.runtime.idle()).issues).toEqual([]);
  expect(await f.h.read('Family.md')).toMatch(
    /^- \[x\] Release\n\t- \[x\] Ship[^\n]*\n- \[~\] Parked\n\t- \[ \] Keep open$/u,
  );
  expect(f.store.state.rules[0]?.runCount).toBe(1);
  expect(await f.runtime.runAll()).toMatchObject({ changed: 0, issues: [] });
});

it('runs a filtered blocker date rule as blockers gain and change dates without warning on completed dependents', async () => {
  const files = {
    'Source.md': '- [ ] Prepare 🆔 source',
    'Work.md':
      '- [ ] Ship #block ⛔ source\n- [x] Already sent #block ⛔ source\n- [ ] Other ⛔ source',
  };
  const f = await fixture(files);
  const rule = definition(
    {
      kind: 'group',
      id: 'both',
      match: 'all',
      children: [
        {
          kind: 'related',
          id: 'blockers',
          relation: 'blockers',
          quantifier: 'any',
          where: { kind: 'predicate', id: 'todo', field: 'status', op: 'equals', value: ' ' },
        },
        { kind: 'predicate', id: 'tag', field: 'tags', op: 'has', value: '#block' },
      ],
    },
    {
      id: 'start',
      kind: 'setDate',
      field: 'start',
      mode: 'set',
      source: { source: 'latestBlockerDue', offset: 0 },
    },
  );
  const preview = await f.runtime.previewVault(rule, new AbortController().signal);
  expect(preview.issues).toEqual([]);
  expect(preview.changes).toEqual([]);
  await f.enable(rule);
  expect((await f.runtime.idle()).issues).toEqual([]);
  for (const date of ['2026-03-10', '2026-03-17']) {
    await f.h.external('Source.md', `${files['Source.md']} 📅 ${date}`);
    expect((await f.runtime.idle()).issues).toEqual([]);
    const lines = (await f.h.read('Work.md')).split('\n');
    expect(lines[0]).toContain(`🛫 ${date}`);
    expect(lines.slice(1)).toEqual(files['Work.md'].split('\n').slice(1));
  }
  expect(await f.runtime.runAll()).toMatchObject({ changed: 0, issues: [] });
});
it('skips unavailable date sources and reports a rejected write once per rule revision', async () => {
  const markdown = '- [ ] Read 🛫 2026-03-05\n- [ ] Read 🛫 2026-03-05';
  const f = await fixture({ 'Tasks.md': markdown }, false);
  const when: RuleDefinition['when'] = {
    id: 'when',
    kind: 'group',
    match: 'all',
    children: [{ id: 'p', kind: 'predicate', field: 'title', op: 'equals', value: 'Read' }],
  };
  await f.enable({
    id: 'dates',
    name: 'Dates',
    when,
    then: [
      {
        id: 'copy',
        kind: 'setDate',
        field: 'scheduled',
        mode: 'set',
        source: { source: 'parent', field: 'due' },
      },
      {
        id: 'missing',
        kind: 'setDate',
        field: 'start',
        mode: 'set',
        source: { source: 'task', field: 'completion' },
      },
      {
        id: 'early',
        kind: 'setDate',
        field: 'due',
        mode: 'set',
        source: { source: 'fixed', day: '2026-03-01' },
      },
    ],
  });
  await f.enable({
    id: 'blockers',
    name: 'Blockers',
    when,
    then: [
      {
        id: 'copy',
        kind: 'setDate',
        field: 'scheduled',
        mode: 'set',
        source: { source: 'latestBlockerDue' },
      },
    ],
  });
  f.makeReady();
  const report = await f.runtime.idle();
  expect(report.issues).toEqual([
    {
      ruleId: 'dates',
      nodeId: 'early',
      revision: 2,
      message: expect.stringMatching(/start date.*due date/iu) as unknown,
    },
  ]);
  expect(await f.h.read('Tasks.md')).toBe(markdown);
  expect(f.store.state.rules.map(({ enabled, runCount }) => [enabled, runCount])).toEqual([
    [true, 0],
    [true, 0],
  ]);
  expect(f.applied).not.toHaveBeenCalled();
  expect(f.reportFailure).not.toHaveBeenCalled();
});

it('retains the skipped completion when the same rule consumes its one-shot tag', async () => {
  const f = await fixture({ 'Tasks.md': '- [ ] Read 🔁 every day #once' });
  await f.enable(
    definition(
      { id: 'check', kind: 'predicate', field: 'tags', op: 'has', value: '#once' },
      { id: 'remove', kind: 'removeTag', value: '#once' },
      { id: 'done', kind: 'setStatus', target: 'self', value: 'x' },
    ),
  );
  const report = await f.runtime.idle();
  expect(await f.h.read('Tasks.md')).toBe('- [ ] Read 🔁 every day');
  expect(report.issues).toMatchObject([{ ruleId: 'test', nodeId: 'done' }]);
});

it.each([false, true])(
  'refreshes recurring-task warnings for the subjects of a replan (another recurrence %s)',
  async (another) => {
    const f = await fixture(
      {
        'Tasks.md': '- [ ] Read 🔁 every day',
        'Trigger.md': '- [ ] Trigger',
        ...(another && { 'Other.md': '- [ ] Read 🔁 every week' }),
      },
      false,
    );
    await f.enable(
      definition(
        { id: 'check', kind: 'predicate', field: 'title', op: 'equals', value: 'Read' },
        { id: 'done', kind: 'setStatus', target: 'self', value: 'x' },
      ),
    );
    await f.enable({
      ...definition({
        id: 'check',
        kind: 'predicate',
        field: 'title',
        op: 'equals',
        value: 'Trigger',
      }),
      id: 'trigger',
    });
    const native = createRuleTaskWriter(f.h.service);
    f.writer.mockImplementationOnce(async (...args) => {
      await f.h.external('Tasks.md', '- [ ] Read');
      return await native(...args);
    });
    f.makeReady();
    const report = await f.runtime.idle();
    expect(await f.h.read('Tasks.md')).toContain('[x] Read');
    const notice = expectDefined(f.applied.mock.calls[0]?.[0]);
    if (another) {
      expect(await f.h.read('Other.md')).toContain('[ ] Read 🔁');
      expect(report.issues).toMatchObject([{ ruleId: 'test', nodeId: 'done' }]);
      expect(notice.issue).toMatch(/recurring/iu);
    } else {
      expect(report.issues).toEqual([]);
      expect(notice.issue).toBeUndefined();
    }
  },
);

it.each([false, true])(
  'clears a recovered write warning only for its own occurrence (another refusal %s)',
  async (another) => {
    const f = await fixture({
      ...(another && { 'A.md': '- [ ] Work 🛫 2026-03-05 ⏳ 2026-03-05' }),
      'Z.md': '- [ ] Work 🛫 2026-03-05 ⏳ 2026-02-28',
    });
    const rule = definition(
      { id: 'check', kind: 'predicate', field: 'title', op: 'equals', value: 'Work' },
      {
        id: 'due',
        kind: 'setDate',
        field: 'due',
        mode: 'set',
        source: { source: 'fixed', day: '2026-03-01' },
      },
      {
        id: 'start',
        kind: 'setDate',
        field: 'start',
        mode: 'set',
        source: { source: 'task', field: 'scheduled' },
      },
    );
    await f.enable(rule);
    const report = await f.runtime.idle();
    expect(await f.h.read('Z.md')).toContain('📅 2026-03-01');
    expect(await f.h.read('Z.md')).toContain('🛫 2026-02-28');
    const notice = expectDefined(f.applied.mock.calls[0]?.[0]);
    if (another) {
      expect(await f.h.read('A.md')).not.toContain('📅');
      expect(report.issues).toMatchObject([{ ruleId: rule.id, nodeId: 'due' }]);
      expect(notice.issue).toMatch(/start date/iu);
    } else {
      expect(report.issues).toEqual([]);
      expect(notice.issue).toBeUndefined();
    }
  },
);

it('retains the current write warning when an edited rule excludes another refused task', async () => {
  const f = await fixture(
    { 'Tasks.md': '- [ ] Work A 🛫 2026-03-05\n- [ ] Work B 🛫 2026-03-05' },
    false,
  );
  const action = {
    id: 'due',
    kind: 'setDate',
    field: 'due',
    mode: 'set',
    source: { source: 'fixed', day: '2026-03-01' },
  } as const;
  const old = definition(
    { id: 'check', kind: 'predicate', field: 'title', op: 'contains', value: 'Work' },
    action,
  );
  const updated = definition(
    { id: 'check', kind: 'predicate', field: 'title', op: 'equals', value: 'Work A' },
    action,
  );
  await f.enable(old);
  const native = createRuleTaskWriter(f.h.service);
  f.writer.mockImplementationOnce(native).mockImplementationOnce(async (...args) => {
    const result = await native(...args);
    await f.store.editRule(updated, 2);
    return result;
  });
  f.makeReady();
  expect((await f.runtime.idle()).issues).toMatchObject([
    { ruleId: updated.id, nodeId: 'due', revision: 3 },
  ]);
});

it.each(['after a completed run', 'while the planner is running'])(
  'keeps a clause warning visible across a rename %s until the source task is repaired',
  async (timing) => {
    const f = await fixture({ 'Tasks.md': '- [ ] Read 📅 9999-12-31' }, false);
    const rule: RuleDefinition = {
      id: 'copy-date',
      name: 'Copy the date',
      when: {
        id: 'w',
        kind: 'group',
        match: 'all',
        children: [{ id: 'p', kind: 'predicate', field: 'title', op: 'equals', value: 'Read' }],
      },
      then: [
        {
          id: 'copy',
          kind: 'setDate',
          field: 'scheduled',
          mode: 'set',
          source: { source: 'task', field: 'due', offset: 1 },
        },
      ],
    };
    await f.enable(rule);
    const started = deferred<void>(),
      resume = deferred<void>();
    f.compute.mockImplementationOnce(async (mode, input) => {
      started.resolve();
      await resume.promise;
      return runRuleWork(mode, input);
    });
    f.makeReady();
    await started.promise;
    if (timing === 'after a completed run') {
      resume.resolve();
      await f.runtime.idle();
    }
    await f.store.editRule({ ...rule, name: 'New name' }, 2);
    resume.resolve();
    await f.runtime.idle();
    expect(f.runtime.status.report.issues).toMatchObject([
      { ruleId: rule.id, nodeId: 'copy', revision: 3 },
    ]);
    expect(f.compute).toHaveBeenCalledTimes(1);
    await f.h.external('Tasks.md', '- [ ] Read 📅 2026-03-05');
    await f.runtime.idle();
    expect(await f.h.read('Tasks.md')).toContain('⏳ 2026-03-06');
    expect(f.runtime.status.report.issues).toEqual([]);
    await f.h.external('Tasks.md', '- [ ] Read 📅 9999-12-31');
    await f.runtime.idle();
    expect(f.runtime.status.report.issues).toHaveLength(1);
    await f.store.editRule(
      { ...rule, then: [{ id: 'copy', kind: 'setPriority', value: 'D' }] },
      3,
      Symbol('edit'),
    );
    expect(f.runtime.status.report.issues).toEqual([]);
  },
);

it('announces only confirmed parts of a rule and stays quiet when every write is refused', async () => {
  const f = await fixture({ 'Tasks.md': '- [ ] Review #apply' });
  const native = createRuleTaskWriter(f.h.service);
  f.writer.mockImplementation(async (...args) =>
    args[0].field === 'running'
      ? { state: 'failed', message: 'Could not start the timer.' }
      : await native(...args),
  );
  await f.enable({
    id: 'review',
    name: 'Review work',
    when: {
      id: 'when',
      kind: 'group',
      match: 'all',
      children: [{ id: 'p', kind: 'predicate', field: 'tags', op: 'has', value: '#apply' }],
    },
    then: [
      { id: 'raise', kind: 'setPriority', value: 'B' },
      { id: 'track', kind: 'startTimer' },
    ],
  });
  await f.runtime.idle();
  expect(f.applied).toHaveBeenCalledExactlyOnceWith({
    title: 'Review',
    tasks: 1,
    subtasks: false,
    otherRules: 0,
    issue: 'Could not start the timer.',
    rules: [{ name: 'Review work', results: ['Priority set to High'], more: false }],
  });
  expect((await f.runtime.runAll()).changed).toBe(0);
  expect(f.applied).toHaveBeenCalledTimes(1);
});

it('combines several confirmed rules and distinct tasks into one notice when manual and reactive sweeps overlap', async () => {
  const f = await fixture({ 'Tasks.md': '- [ ] First #batch\n- [ ] Second #batch' }, false);
  const actions: RuleDefinition['then'] = [
    { id: 'priority', kind: 'setPriority', value: 'B' },
    { id: 'start', kind: 'startTimer' },
    { id: 'tag', kind: 'addTag', value: '#checked' },
  ];
  for (const action of actions) {
    await f.enable({
      id: action.id,
      name: `Rule ${action.id}`,
      when: {
        id: 'when',
        kind: 'group',
        match: 'all',
        children: [{ id: 'p', kind: 'predicate', field: 'tags', op: 'has', value: '#batch' }],
      },
      then: [action],
    });
  }
  f.makeReady();
  const report = await f.runtime.runAll();
  expect(report.changed).toBe(6);
  expect(f.applied).toHaveBeenCalledExactlyOnceWith({
    title: 'First',
    tasks: 2,
    subtasks: false,
    otherRules: 1,
    rules: [
      { name: 'Rule priority', results: ['Priority set to High'], more: false },
      { name: 'Rule start', results: ['Started timer'], more: false },
    ],
  });
  expect((await f.runtime.runAll()).changed).toBe(0);
  expect(f.applied).toHaveBeenCalledTimes(1);
});

it('keeps another task’s timer out of the notice headed by a priority change', async () => {
  const f = await fixture({ 'Tasks.md': '- [ ] A\n- [ ] B' }, false);
  const cases = [
    {
      title: 'A',
      name: 'Raise priority',
      action: { id: 'priority', kind: 'setPriority', value: 'B' },
    },
    { title: 'B', name: 'Track time', action: { id: 'timer', kind: 'startTimer' } },
  ] as const;
  for (const { title, name, action } of cases)
    await f.enable({
      id: action.id,
      name,
      when: {
        id: 'when',
        kind: 'group',
        match: 'all',
        children: [{ id: 'p', kind: 'predicate', field: 'title', op: 'equals', value: title }],
      },
      then: [action],
    });
  f.makeReady();
  await f.runtime.idle();
  expect(f.h.index.activeEntries().map((entry) => entry.title)).toEqual(['B']);
  expect(f.applied).toHaveBeenCalledExactlyOnceWith({
    title: 'A',
    tasks: 2,
    subtasks: false,
    otherRules: 1,
    rules: [{ name: 'Raise priority', results: ['Priority set to High'], more: false }],
  });
});

it('keeps a counter save failure in the single change notice and retries persistence without another notice', async () => {
  const f = await fixture({ 'Books.md': '- [ ] прочитать книгу' }, false);
  await f.enable(expectDefined(ruleExamples[0]));
  vi.spyOn(f.storage, 'write').mockRejectedValueOnce(Error('Cannot save rule counters.'));
  f.makeReady();
  const report = await f.runtime.idle();
  expect(await f.h.read('Books.md')).toContain('#category/reading');
  expect(report.changed).toBe(1);
  expect(f.applied).toHaveBeenCalledTimes(1);
  expect(f.applied.mock.calls[0]?.[0]).toMatchObject({
    title: 'прочитать книгу',
    issue: 'Cannot save rule counters.',
  });
  expect(f.reportFailure).toHaveBeenCalledExactlyOnceWith('Cannot save rule counters.', 'log');
  await f.store.retry();
  await f.runtime.idle();
  expect(f.store.state.error).toBeUndefined();
  expect(f.runtime.status.report.issues).toEqual([]);
  const durable = f.reopen();
  await durable.load();
  expect(durable.state.rules[0]?.runCount).toBe(1);
  durable.dispose();
  expect(f.applied).toHaveBeenCalledTimes(1);
});

it('names one changed child and its parent, and retains the title of an archived task', async () => {
  const f = await fixture(
    {
      'Tasks.md': '- [ ] Release\n  - [ ] Check\n- [x] Note #archive\n',
      'tasks/archive.md': '# Archive\n',
    },
    true,
    null,
    { provision: true },
  );
  const descendants = expectDefined(ruleExamples[4]);
  await f.enable(descendants);
  await f.runtime.idle();
  expect(f.applied).not.toHaveBeenCalled();
  await f.h.external(
    'Tasks.md',
    (await f.h.read('Tasks.md')).replace('[ ] Release', '[x] Release'),
  );
  await f.runtime.idle();
  expect(f.applied.mock.calls[0]?.[0]).toMatchObject({
    title: 'Check',
    parent: 'Release',
    tasks: 1,
  });
  const archive = expectDefined(
    ruleExamples.find((r) => r.then.some((action) => action.kind === 'archive')),
  );
  await f.enable({
    ...archive,
    when: {
      ...archive.when,
      children: [
        ...archive.when.children,
        { kind: 'predicate', id: 'source', field: 'filePath', op: 'equals', value: 'Tasks.md' },
      ],
    },
  });
  await f.runtime.idle();
  expect(await f.h.read('Tasks.md')).not.toContain('Note #archive');
  expect(f.applied).toHaveBeenCalledTimes(2);
  expect(f.applied.mock.calls[1]?.[0]).toMatchObject({
    title: 'Note',
    rules: [{ name: archive.name, results: ['Archived task'] }],
  });
});

it('joins the confirmed part of an interrupted automatic run and the requested full sweep', async () => {
  const f = await fixture({ 'Books.md': '- [ ] прочитать книгу', 'Work.md': '- [ ] Draft' });
  const entered = deferred<void>();
  const release = deferred<void>();
  const write = createRuleTaskWriter(f.h.service);
  f.writer.mockImplementationOnce(async (...args) => {
    const result = await write(...args);
    entered.resolve();
    await release.promise;
    return result;
  });
  const first = expectDefined(ruleExamples[0]);
  await f.enable(first);
  await entered.promise;
  await f.enable({
    ...first,
    id: 'priority',
    when: {
      ...first.when,
      children: [{ kind: 'predicate', id: 'draft', field: 'title', op: 'equals', value: 'Draft' }],
    },
    then: [{ id: 'a', kind: 'setPriority', value: 'A' }],
  });
  const manual = f.runtime.runAll();
  release.resolve();
  expect((await manual).changed).toBe(2);
  expect(f.store.state.rules.map((entry) => entry.runCount)).toEqual([1, 1]);
  expect(f.runtime.status.report.changed).toBe(2);
  expect((await f.runtime.runAll()).changed).toBe(0);
});

it('retries a corrected definition when its previous regex failed in an overlapping wave', async () => {
  const f = await fixture({ 'Books.md': '- [ ] прочитать книгу', 'Work.md': '- [ ] Draft' }, false);
  const old = expectDefined(ruleExamples[10]);
  const entered = deferred<void>(),
    release = deferred<void>();
  const write = createRuleTaskWriter(f.h.service);
  f.compute.mockImplementation(async (mode, input) => {
    if (input.rules.some((r) => r.id === old.id && r.name === old.name))
      throw Error('Regex timed out.');
    return runRuleWork(mode, input);
  });
  f.writer.mockImplementationOnce(async (...args) => {
    const result = await write(...args);
    entered.resolve();
    await release.promise;
    return result;
  });
  await f.enable(old);
  await f.enable(expectDefined(ruleExamples[0]));
  f.makeReady();
  await entered.promise;
  await f.store.editRule(
    {
      ...old,
      name: 'Corrected',
      when: {
        ...old.when,
        children: [{ kind: 'predicate', id: 'm', field: 'title', op: 'equals', value: 'Draft' }],
      },
      then: [{ id: 'a', kind: 'addTag', value: '#checked' }],
    },
    expectDefined(f.store.state.rules[0]).revision,
  );
  const manual = f.runtime.runAll();
  release.resolve();
  const report = await manual;
  expect(await f.h.read('Work.md')).toContain('#checked');
  expect(report).toEqual({ changed: 2, issues: [] });
});

it('reports when a manual sweep has to wait for the initial vault scan', async () => {
  const f = await fixture({ 'Books.md': '- [ ] прочитать книгу' }, false);
  await f.enable(expectDefined(ruleExamples[0]));
  await expect(f.runtime.runAll()).rejects.toThrow(/index/iu);
  expect(f.writer).not.toHaveBeenCalled();
  f.makeReady();
  expect((await f.runtime.runAll()).changed).toBe(1);
});

it('previews the disabled draft against every accepted occurrence and never calls the writer', async () => {
  const f = await fixture({
    'Plan.md': '- [x] Plan\n  - [ ] Duplicate\n  - [x] Finished\n    - [ ] Nested',
    'Other.md': '- [ ] Duplicate',
  });
  const base = expectDefined(ruleExamples[4]);
  const stored = await f.store.addRule(base);
  const bytes = f.bytes();
  const draft: RuleDefinition = {
    ...base,
    when: {
      ...base.when,
      children: [{ kind: 'predicate', id: 'p', field: 'title', op: 'contains', value: 'Dup' }],
    },
    then: [
      { id: 't', kind: 'addTag', value: '#read' },
      { id: 'p2', kind: 'setPriority', value: 'B' },
    ],
  };
  const previews = await Promise.all(
    [draft, stored.definition].map((r) => f.runtime.previewVault(r, new AbortController().signal)),
  );
  const [direct, family] = previews;
  expect(direct?.matches.map((task) => task.filePath)).toEqual(['Other.md', 'Plan.md']);
  expect(new Set(direct?.changes.map((task) => task.id)).size).toBe(2);
  expect(family?.matches.map((task) => task.title)).toEqual(['Plan', 'Finished']);
  expect(family?.changes.map((task) => [task.filePath, task.line, task.title])).toEqual([
    ['Plan.md', 1, 'Duplicate'],
    ['Plan.md', 3, 'Nested'],
  ]);
  expect(family?.issues).toEqual([]);
  expect(f.compute.mock.calls.every((call) => call[2])).toBe(true);
  expect(f.writer).not.toHaveBeenCalled();
  expect(f.applied).not.toHaveBeenCalled();
  expect(f.bytes()).toBe(bytes);
  expect(f.store.state.rules[0]).toMatchObject({ enabled: false, runCount: 0, definition: base });
});

it('lists satisfied matches separately and previews a new draft after the enabled rules', async () => {
  const f = await fixture({
    'Books.md': '- [ ] прочитать первую #category/reading\n- [ ] прочитать вторую',
  });
  const rule = expectDefined(ruleExamples[0]);
  const signal = new AbortController().signal;
  const preview = await f.runtime.previewVault(rule, signal);
  expect(preview.matches.map((task) => task.line)).toEqual([0, 1]);
  expect(preview.changes.map((task) => task.line)).toEqual([1]);
  await f.enable({
    ...rule,
    id: 'clear',
    then: [{ id: 'untag', kind: 'removeTag', value: '#category/reading' }],
  });
  await f.runtime.idle();
  const last = await f.runtime.previewVault(rule, signal);
  expect(last.matches).toHaveLength(2);
  expect(last.changes.map((task) => task.line)).toEqual([0, 1]);
  expect(last.issues).toEqual([]);
});

it('forecasts later target changes from a relation while listing the initial matches', async () => {
  const f = await fixture({ 'Family.md': '- [ ] Root #team\n  - [ ] Child\n    - [ ] Grandchild' });
  const base = expectDefined(ruleExamples[0]);
  const rule: RuleDefinition = {
    ...base,
    when: {
      ...base.when,
      children: [
        {
          kind: 'related',
          id: 'parent',
          relation: 'parent',
          quantifier: 'any',
          where: { kind: 'predicate', id: 'tag', field: 'tags', op: 'has', value: '#team' },
        },
      ],
    },
    then: [{ kind: 'addTag', id: 'a', value: '#team' }],
  };
  const preview = await f.runtime.previewVault(rule, new AbortController().signal);
  expect(preview.matches.map((task) => task.title)).toEqual(['Child']);
  expect(preview.changes.map((task) => task.title)).toEqual(['Child', 'Grandchild']);
  const grandchild = expectDefined(preview.changes[1]);
  const root = expectDefined(f.h.index.list({ filePath: 'Family.md' })[0]);
  expect(grandchild).toMatchObject({
    rootLine: root.ref.line,
    rootRevision: root.ref.revision,
    nodeOffset: 2,
  });
  const file = expectDefined(f.h.app.vault.getFileByPath('Family.md'));
  expect(await f.h.index.fileForOccurrence(grandchild)).toBe(file);
  const physical = await f.h.read('Family.md');
  // An equal-length external edit can precede both the file-stat and metadata events.
  const contrary = vi
    .spyOn(f.h.app.vault, 'read')
    .mockResolvedValueOnce(physical.replace('Grandchild', 'Other task'));
  try {
    expect(await f.h.index.fileForOccurrence(grandchild)).toBeUndefined();
  } finally {
    contrary.mockRestore();
  }
  await f.enable(rule);
  expect((await f.runtime.idle()).changed).toBe(2);
  expect(await f.h.index.fileForOccurrence(grandchild)).toBeUndefined();
});

it('previews active completion blockers and keeps already matched blocked tasks in the list', async () => {
  const f = await fixture({
    'Tasks.md': '- [ ] Prepare 🆔 prepare\n- [ ] Work ⛔ prepare\n- [ ] Work elsewhere',
  });
  const base = expectDefined(ruleExamples[0]);
  const rule: RuleDefinition = {
    ...base,
    when: {
      ...base.when,
      children: [{ kind: 'predicate', id: 'p', field: 'title', op: 'contains', value: 'Work' }],
    },
    then: [{ id: 's', kind: 'setStatus', target: 'self', value: 'x' }],
  };
  const preview = await f.runtime.previewVault(rule, new AbortController().signal);
  expect(preview.matches).toHaveLength(2);
  expect(preview.changes.map((task) => task.title)).toEqual(['Work elsewhere']);
  expect(preview.issues.join(' ')).toMatch(/dependency/iu);
  await f.enable(rule);
  expect((await f.runtime.idle()).changed).toBe(1);
});

it('returns only the inspected draft’s date warnings with their original clause IDs', async () => {
  const f = await fixture({ 'Tasks.md': '- [ ] Work ⛔ missing' });
  const base = expectDefined(ruleExamples[0]);
  const active: RuleDefinition = {
    ...base,
    when: {
      ...base.when,
      children: [{ kind: 'predicate', id: 'title', field: 'title', op: 'equals', value: 'Work' }],
    },
    then: [
      {
        kind: 'setDate',
        id: 'copy',
        field: 'scheduled',
        mode: 'set',
        source: { source: 'latestBlockerDue' },
      },
    ],
  };
  await f.enable(active);
  expect((await f.runtime.idle()).issues).toMatchObject([{ ruleId: active.id, nodeId: 'copy' }]);
  const draft: RuleDefinition = {
    ...active,
    id: 'draft',
    then: [
      {
        kind: 'setDate',
        id: 'copy',
        field: 'scheduled',
        mode: 'set',
        source: { source: 'fixed', day: '9999-12-31', offset: 1 },
      },
    ],
  };
  const result = await f.runtime.previewVault(draft, new AbortController().signal);
  expect(result.matches.map((task) => task.title)).toEqual(['Work']);
  expect(result.issues).toEqual([expect.stringMatching(/offset.*9999/iu)]);
  expect(result.diagnostics).toEqual([
    {
      ruleId: 'draft',
      nodeId: 'copy',
      message: expect.stringMatching(/offset.*9999/iu) as unknown,
    },
  ]);
});

it('names the other enabled rule when its worker failure prevents a complete dry run', async () => {
  const f = await fixture({ 'Tasks.md': '- [ ] Work' });
  const regex = { ...expectDefined(ruleExamples[10]), name: 'Match invoice numbers' };
  await f.enable(regex);
  await f.runtime.idle();
  f.compute.mockImplementation(async (mode, input) => {
    if (input.rules.some((rule) => rule.id === regex.id))
      throw Error('Rule evaluation took too long.');
    return runRuleWork(mode, input);
  });
  const draft = expectDefined(ruleExamples[0]);
  await expect(f.runtime.previewVault(draft, new AbortController().signal)).rejects.toThrow(
    /Match invoice numbers.*took too long/iu,
  );
});

it('forecasts only identifiable root archives and reports paused recovery before any vault edit', async () => {
  const f = await fixture(
    {
      'Same.md': '- [x] Duplicate #archive\n- [x] Duplicate #archive\n',
      'Other.md': '- [x] Ready #archive\n',
    },
    false,
  );
  const rule = expectDefined(ruleExamples[12]);
  const held = { ...rule, id: 'previous' };
  await f.enable(held);
  await f.store.beginArchive(held.id, expectDefined(f.store.state.rules[0]).revision, {
    token: 'uncertain',
    source: 'Same.md',
    destination: 'Archive.md',
    line: 0,
  });
  f.makeReady();
  const signal = new AbortController().signal;
  const preview = await f.runtime.previewVault(rule, signal);
  expect(preview.matches).toHaveLength(3);
  expect(preview.changes).toEqual([]);
  expect(preview.issues.join(' ')).toMatch(/pending archive/iu);
  await f.store.setEnabled(held.id, expectDefined(f.store.state.rules[0]).revision, false);
  await f.runtime.resumeArchive(
    held.id,
    'uncertain',
    expectDefined(f.store.state.rules[0]).revision,
  );
  const resolved = await f.runtime.previewVault(rule, signal);
  expect(resolved.changes.map((task) => task.title)).toEqual(['Ready']);
  expect(resolved.issues.join(' ')).toMatch(/identical/iu);
  expect(f.writer).not.toHaveBeenCalled();
  expect(await f.h.read('Other.md')).toBe('- [x] Ready #archive\n');
});

it('rejects incomplete or superseded vault evidence even when no rule is enabled', async () => {
  const f = await fixture({ 'Books.md': '- [ ] прочитать первую' }, false);
  const rule = expectDefined(ruleExamples[0]);
  const signal = new AbortController().signal;
  const listener = vi.fn();
  const unsubscribe = f.runtime.subscribeVault(listener);
  await expect(f.runtime.previewVault(rule, signal)).rejects.toThrow(/index|vault/iu);
  f.makeReady();
  expect(listener).toHaveBeenCalled();
  const entered = deferred<void>(),
    release = deferred<void>();
  f.compute.mockImplementationOnce(async (mode, input) => {
    entered.resolve();
    await release.promise;
    return runRuleWork(mode, input);
  });
  const pending = f.runtime.previewVault(rule, signal);
  await entered.promise;
  listener.mockClear();
  await f.h.external('Books.md', '- [ ] Something else');
  expect(listener).toHaveBeenCalled();
  release.resolve();
  await expect(pending).rejects.toThrow(/changed/iu);
  expect((await f.runtime.previewVault(rule, signal)).matches).toEqual([]);
  const file = expectDefined(f.h.app.vault.getFileByPath('Books.md'));
  const read = deferred<string>();
  const acquire = vi.spyOn(f.h.app.vault, 'read').mockImplementationOnce(() => read.promise);
  f.h.app.metadataCache.trigger('changed', file, 'awaiting verification', {});
  try {
    expect(f.h.reads.coverage().type).toBe('error');
    await expect(f.runtime.previewVault(rule, signal)).rejects.toThrow(
      /incomplete|still reading/iu,
    );
  } finally {
    read.resolve('- [ ] Something else');
    await flushMicrotasks();
    acquire.mockRestore();
    unsubscribe();
  }
  expect(f.writer).not.toHaveBeenCalled();
});

it('rejects an invalid draft or a cancelled worker and keeps the last completed run report', async () => {
  const f = await fixture({ 'Books.md': '- [ ] прочитать первую' });
  const rule = expectDefined(ruleExamples[0]);
  await f.enable(rule);
  await f.runtime.idle();
  expect(f.runtime.status.report.changed).toBe(1);
  const controller = new AbortController();
  f.compute.mockClear();
  await expect(f.runtime.previewVault({ ...rule, then: [] }, controller.signal)).rejects.toThrow();
  expect(f.compute).not.toHaveBeenCalled();
  f.compute.mockImplementationOnce(async (mode, input) => {
    controller.abort();
    return runRuleWork(mode, input);
  });
  await expect(f.runtime.previewVault(rule, controller.signal)).rejects.toThrow();
  expect(f.runtime.status.report.changed).toBe(1);
  expect(f.store.state.rules[0]?.runCount).toBe(1);
});

it('repairs blocked dates across files after offline changes, and scopes a later correction to that component', async () => {
  const f = await fixture({
    'Plan.md': '- [ ] Design 🆔 plan 📅 2026-12-12',
    'Build.md': '- [ ] Implement ⛔ plan',
    'Other.md': '- [ ] Other',
  });
  const rule = expectDefined(
    ruleExamples.find((r) =>
      r.then.some((a) => a.kind === 'setDate' && a.source.source === 'latestBlockerDue'),
    ),
  );
  await f.enable(rule);
  await f.runtime.idle();
  expect(await f.h.read('Build.md')).toContain('2026-12-13');
  await f.h.external('Plan.md', '- [ ] Design 🆔 plan 📅 2026-12-17');
  await f.runtime.idle();
  expect(await f.h.read('Build.md')).toContain('2026-12-18');
  expect(f.compute.mock.calls.slice(-1)[0]?.[1].facts.some((t) => t.filePath === 'Other.md')).toBe(
    false,
  );
});

it('replans a reordered rule before a queued native commit and uses the saved order on reopen', async () => {
  const path = 'Work.md',
    markdown = '- [ ] Work';
  const f = await fixture({ [path]: markdown }, false);
  const base = expectDefined(ruleExamples[0]);
  const classify = (id: string, value: 'A' | 'B'): RuleDefinition => ({
    ...base,
    id,
    when: {
      ...base.when,
      children: [{ id: 'p', kind: 'predicate', field: 'title', op: 'equals', value: 'Work' }],
    },
    then: [{ id: 'assign', kind: 'setPriority', value }],
  });
  const a = classify('first', 'A'),
    b = classify('second', 'B');
  await f.enable(a);
  await f.enable(b);
  const entered = deferred<void>(),
    release = deferred<void>();
  const write = createRuleTaskWriter(f.h.service);
  const outcomes: string[] = [];
  f.writer.mockImplementationOnce(async (...args) => {
    entered.resolve();
    await release.promise;
    const outcome = await write(...args);
    outcomes.push(outcome.state);
    return outcome;
  });
  f.makeReady();
  await entered.promise;
  try {
    await f.store.moveRule(b.id, a.id, 'before');
  } finally {
    release.resolve();
  }
  await f.runtime.idle();
  expect(outcomes).toEqual(['stale']);
  expect(f.h.index.list({ filePath: path })[0]?.priority).toEqual('A');
  expect(f.store.state.rules.map((r) => [r.definition.id, r.runCount])).toEqual([
    ['second', 0],
    ['first', 1],
  ]);
  expect((await f.runtime.runAll()).changed).toEqual(0);
  const reopened = await fixture({ [path]: markdown }, true, f.bytes());
  await reopened.runtime.idle();
  expect(reopened.h.index.list({ filePath: path })[0]?.priority).toEqual('A');
  expect(reopened.writer.mock.calls.map(([i]) => i.ruleId)).toEqual([a.id]);
  await reopened.store.moveRule(b.id, a.id, 'after');
  await reopened.runtime.idle();
  expect(reopened.h.index.list({ filePath: path })[0]?.priority).toEqual('B');
  expect((await reopened.runtime.runAll()).changed).toBe(0);
});
it.each([false, true])(
  'retains a one-shot chain across an exact native edit (requires accepted tag removal %s)',
  async (requiresRemoval) => {
    const path = 'Work.md';
    const f = await fixture({ [path]: '- [ ] Work #apply' }, false);
    const base = expectDefined(ruleExamples[0]);
    const first: RuleDefinition = {
      ...base,
      id: 'consume',
      when: {
        ...base.when,
        children: [{ id: 'p', kind: 'predicate', field: 'tags', op: 'has', value: '#apply' }],
      },
      then: [
        { id: 'remove', kind: 'removeTag', value: '#apply' },
        { id: 'high', kind: 'setPriority', value: 'A' },
      ],
    };
    const middle: RuleDefinition = {
      ...base,
      id: 'flag',
      when: {
        ...base.when,
        children: [
          { id: 'p', kind: 'predicate', field: 'priority', op: 'equals', value: 'A' },
          ...(requiresRemoval
            ? [
                {
                  id: 'removed',
                  kind: 'predicate',
                  field: 'tags',
                  op: 'lacks',
                  value: '#apply',
                } as const,
              ]
            : []),
        ],
      },
      then: [{ id: 'tag', kind: 'addTag', value: '#seen' }],
    };
    const last: RuleDefinition = {
      ...base,
      id: 'ordinary',
      when: {
        ...base.when,
        children: [{ id: 'p', kind: 'predicate', field: 'title', op: 'equals', value: 'Work' }],
      },
      then: [{ id: 'reset', kind: 'setPriority', value: 'D' }],
    };
    await f.enable(first);
    await f.enable(middle);
    await f.enable(last);
    f.makeReady();
    await f.runtime.idle();
    expect(await f.h.read(path)).toBe('- [ ] Work #seen');
    expect(f.store.state.rules.map((r) => r.runCount)).toEqual([1, 1, 0]);
    expect(f.writer.mock.calls.map(([i]) => i.field)).toEqual(['tags', 'tags']);
    expect((await f.runtime.runAll()).changed).toBe(0);
  },
);
it('invalidates an in-flight vault preview when the disabled draft moves across an enabled rule', async () => {
  const f = await fixture({ 'Work.md': '- [ ] Work' });
  const base = expectDefined(ruleExamples[0]);
  const when: RuleDefinition['when'] = {
    ...base.when,
    children: [{ id: 'p', kind: 'predicate', field: 'title', op: 'equals', value: 'Work' }],
  };
  const enabled: RuleDefinition = {
    ...base,
    when,
    then: [{ id: 'assign', kind: 'setPriority', value: 'A' }],
  };
  const draft: RuleDefinition = {
    ...enabled,
    id: 'draft',
    then: [{ id: 'reset', kind: 'setPriority', value: 'D' }],
  };
  await f.enable(enabled);
  await f.runtime.idle();
  await f.store.addRule(draft);
  const entered = deferred<void>(),
    release = deferred<void>();
  f.compute.mockImplementationOnce(async (mode, input) => {
    entered.resolve();
    await release.promise;
    return runRuleWork(mode, input);
  });
  const signal = new AbortController().signal;
  const previous = f.runtime.previewVault(draft, signal);
  await entered.promise;
  await f.store.moveRule(draft.id, enabled.id, 'before');
  release.resolve();
  await expect(previous).rejects.toThrow(/changed/u);
  const current = await f.runtime.previewVault(draft, signal);
  expect(current.matches).toHaveLength(1);
  expect(current.changes).toHaveLength(0);
  expect(current.issues).toEqual([]);
});
it('propagates a freshly accepted parent due date through reversed dependency paths across reopen', async () => {
  const files = {
    'Z-source.md': '- [ ] Parent 📅 2026-12-10\n  - [ ] Child 🆔 child 📅 2026-07-01',
    'B-middle.md': '- [ ] Middle 🆔 middle ⛔ child 📅 2026-09-10',
    'A-tail.md': '- [ ] Tail ⛔ middle',
  };
  const f = await fixture(files, false);
  const base = expectDefined(ruleExamples[13]);
  await f.enable({
    ...base,
    then: [
      {
        id: 'due',
        kind: 'setDate',
        field: 'due',
        mode: 'set',
        source: { source: 'latestBlockerDue', offset: 1 },
      },
    ],
  });
  await f.enable({
    ...base,
    id: 'child-due',
    when: {
      ...base.when,
      children: [{ id: 'p', kind: 'predicate', field: 'kind', op: 'equals', value: 'subtask' }],
    },
    then: [
      {
        id: 'due',
        kind: 'setDate',
        field: 'due',
        mode: 'set',
        source: { source: 'parent', field: 'due', offset: -1 },
      },
    ],
  });
  f.makeReady();
  await f.runtime.idle();
  expect(await f.h.read('A-tail.md')).toContain('📅 2026-12-11');
  expect(f.writer.mock.calls.map(([i]) => i.after)).toEqual([
    '2026-12-09',
    '2026-12-10',
    '2026-12-11',
  ]);
  f.writer.mockClear();
  await f.h.external(
    'Z-source.md',
    (await f.h.read('Z-source.md')).replace('2026-12-10', '2026-12-20'),
  );
  await f.runtime.idle();
  expect(await f.h.read('B-middle.md')).toContain('📅 2026-12-20');
  expect(await f.h.read('A-tail.md')).toContain('📅 2026-12-21');
  expect(f.writer.mock.calls.map(([i]) => i.after)).toEqual([
    '2026-12-19',
    '2026-12-20',
    '2026-12-21',
  ]);
  const reopened = await fixture(
    {
      'Z-source.md': (await f.h.read('Z-source.md')).replace('2026-12-20', '2026-12-28'),
      'B-middle.md': await f.h.read('B-middle.md'),
      'A-tail.md': await f.h.read('A-tail.md'),
    },
    true,
    f.bytes(),
  );
  await reopened.runtime.idle();
  expect(await reopened.h.read('A-tail.md')).toContain('📅 2026-12-29');
  expect((await reopened.runtime.runAll()).changed).toBe(0);
});
it.each([false, true])(
  'reconciles a reversed status workflow through guarded writes (completion fails %s)',
  async (fails) => {
    const path = 'Work.md',
      source = '- [ ] Ship #flow\n- [ ] Blocked #flow ⛔ dep\n- [/] Active 🆔 dep';
    const f = await fixture({ [path]: source }, false);
    const base = expectDefined(ruleExamples[0]);
    const stage = (id: string, from: string, then: RuleDefinition['then']): RuleDefinition => ({
      ...base,
      id,
      when: {
        ...base.when,
        children: [
          { id: 's', kind: 'predicate', field: 'status', op: 'equals', value: from },
          { id: 't', kind: 'predicate', field: 'tags', op: 'has', value: '#flow' },
        ],
      },
      then,
    });
    await f.enable(
      stage('finish', '/', [{ id: 'close', kind: 'setStatus', target: 'self', value: 'x' }]),
    );
    await f.enable(
      stage('enter', ' ', [{ id: 'open', kind: 'setStatus', target: 'self', value: '/' }]),
    );
    await f.enable(stage('mark', 'x', [{ id: 'tag', kind: 'addTag', value: '#closed' }]));
    const native = createRuleTaskWriter(f.h.service);
    if (fails)
      f.writer.mockImplementation(async (...args) =>
        args[0].field === 'status' && args[0].after === 'x'
          ? { state: 'failed', message: 'Save failed' }
          : native(...args),
      );
    f.makeReady();
    await f.runtime.idle();
    const markdown = await f.h.read(path);
    expect(markdown).toContain(fails ? '- [ ] Ship #flow' : '- [x] Ship #flow #closed');
    expect(markdown).toContain('- [/] Blocked #flow');
    expect(markdown).toContain('- [/] Active 🆔 dep');
    expect(f.store.state.rules.map((r) => r.runCount)).toEqual(fails ? [0, 1, 0] : [1, 1, 1]);
    expect((await f.runtime.runAll()).changed).toBe(0);
    if (fails)
      expect(f.runtime.status.report.issues.map((i) => i.message)).toContain('Save failed');
  },
);
it('withholds actions that depend on a failed native prerequisite while applying an independent tag', async () => {
  const path = 'Work.md',
    markdown = '- [ ] Work';
  const f = await fixture({ [path]: markdown }, false);
  const base = expectDefined(ruleExamples[0]);
  const match: RuleDefinition['when'] = {
    ...base.when,
    children: [{ id: 'p', kind: 'predicate', field: 'title', op: 'equals', value: 'Work' }],
  };
  await f.enable({
    ...base,
    id: 'status',
    when: match,
    then: [{ id: 'a', kind: 'setStatus', target: 'self', value: 'x' }],
  });
  await f.enable({
    ...base,
    id: 'after',
    when: {
      ...match,
      children: [{ id: 'p', kind: 'predicate', field: 'status', op: 'equals', value: 'x' }],
    },
    then: [{ id: 'a', kind: 'addTag', value: '#closed' }],
  });
  await f.enable({
    ...base,
    id: 'other',
    when: match,
    then: [{ id: 'a', kind: 'addTag', value: '#work' }],
  });
  const native = createRuleTaskWriter(f.h.service);
  f.writer.mockImplementation(async (...args) =>
    args[0].field === 'status' ? { state: 'failed', message: 'Save failed' } : native(...args),
  );
  f.makeReady();
  await f.runtime.idle();
  expect(await f.h.read(path)).toBe('- [ ] Work #work');
  expect(f.store.state.rules.map((r) => r.runCount)).toEqual([0, 0, 1]);
  expect(f.runtime.status.report.issues.map((i) => i.message)).toContain('Save failed');
});
it('keeps a running session and its enabled rule when only the rule icon changes', async () => {
  const f = await fixture({ 'Tasks.md': '- [ ] Track' });
  const base = expectDefined(ruleExamples[0]);
  const rule: RuleDefinition = {
    ...base,
    when: {
      ...base.when,
      children: [{ kind: 'predicate', id: 'p', field: 'title', op: 'equals', value: 'Track' }],
    },
    then: [{ id: 'start', kind: 'startTimer' }],
  };
  await f.enable(rule);
  await f.runtime.idle();
  const session = await f.h.read('Tasks.md');
  expect(f.h.index.activeEntries()).toHaveLength(1);
  const enabled = expectDefined(f.store.state.rules[0]);
  await f.store.editRule({ ...rule, icon: 'timer' }, enabled.revision, Symbol());
  await f.runtime.idle();
  expect(f.store.state.rules[0]).toMatchObject({ enabled: true, runCount: 1 });
  expect(await f.h.read('Tasks.md')).toBe(session);
  expect(f.writer).toHaveBeenCalledTimes(1);
});

it('keeps timers through a rule status change and pauses only matching occurrences when a stop rule is enabled', async () => {
  const started = '2026-08-01T10:00:00+00:00';
  const child = `  - [ ] Child\n    - ${started} →\n`;
  const other = `- [ ] Other\n  - ${started} →\n`;
  const f = await fixture({ 'Tasks.md': `- [ ] Finish\n  - ${started} →\n${child}${other}` });
  const base = expectDefined(ruleExamples[0]);
  await f.enable({
    ...base,
    id: 'finish',
    when: {
      ...base.when,
      children: [{ kind: 'predicate', id: 'p', field: 'title', op: 'equals', value: 'Finish' }],
    },
    then: [{ id: 'a', kind: 'setStatus', target: 'self', value: 'x' }],
  });
  await f.runtime.idle();
  const finished = '- [x] Finish ✅ 2026-08-01\n';
  expect(await f.h.read('Tasks.md')).toBe(`${finished}  - ${started} →\n${child}${other}`);
  expect(f.h.index.activeEntries()).toHaveLength(3);
  await f.enable({
    ...base,
    id: 'pause',
    when: {
      ...base.when,
      children: [{ kind: 'predicate', id: 'done', field: 'status', op: 'equals', value: 'x' }],
    },
    then: [{ id: 'stop', kind: 'stopTimer' }],
  });
  await f.runtime.idle();
  expect(await f.h.read('Tasks.md')).toBe(
    `${finished}  - ${started} → 2026-08-01T12:00:00+00:00\n${child}${other}`,
  );
  expect(f.h.index.activeEntries()).toHaveLength(2);
  expect(f.store.state.rules.map((r) => r.runCount)).toEqual([1, 1]);
  expect((await f.runtime.runAll()).changed).toBe(0);
});

it.each(['checkbox', 'Markdown'] as const)(
  'runs an enabled stop rule when a %s edit completes one tracked task',
  async (edit) => {
    const started = '2026-08-01T10:00:00+00:00';
    const later = `- [ ] Other\n  - ${started} →\n`;
    const source = `- [ ] First\n  - ${started} →\n${later}`;
    const f = await fixture({ 'Tasks.md': source });
    const base = expectDefined(ruleExamples[0]);
    await f.enable({
      ...base,
      id: 'pause-done',
      when: {
        ...base.when,
        children: [
          { kind: 'predicate', id: 'is-done', field: 'category', op: 'equals', value: 'done' },
        ],
      },
      then: [{ id: 'stop', kind: 'stopTimer' }],
    });
    await f.runtime.idle();
    expect(f.store.state.rules[0]?.runCount).toBe(0);
    if (edit === 'Markdown')
      await f.h.external('Tasks.md', source.replace('[ ] First', '[x] First'));
    else {
      const first = expectDefined(f.h.index.list().find((task) => task.title === 'First'));
      await f.h.service.execute({
        type: 'toggle-completion',
        target: { type: 'task', ref: first.ref },
      });
    }
    await f.runtime.idle();
    const stamp = edit === 'checkbox' ? ' ✅ 2026-08-01' : '';
    expect(await f.h.read('Tasks.md')).toBe(
      `- [x] First${stamp}\n  - ${started} → 2026-08-01T12:00:00+00:00\n${later}`,
    );
    expect(f.h.index.activeEntries().map((entry) => entry.title)).toEqual(['Other']);
    expect(f.store.state.rules[0]?.runCount).toBe(1);
  },
);

it('drops an obsolete worker result after another editor disables the rule', async () => {
  const f = await fixture({ 'Tasks.md': '- [ ] прочитать книгу' });
  let release!: () => void, entered!: () => void;
  const waiting = new Promise<void>((r) => {
    entered = r;
  });
  const barrier = new Promise<void>((r) => {
    release = r;
  });
  f.compute.mockImplementationOnce(async (mode, input) => {
    entered();
    await barrier;
    return runRuleWork(mode, input);
  });
  const rule = expectDefined(ruleExamples[0]);
  await f.enable(rule);
  await waiting;
  await f.store.setEnabled(rule.id, expectDefined(f.store.state.rules[0]).revision, false);
  release();
  await f.runtime.idle();
  expect(await f.h.read('Tasks.md')).toBe('- [ ] прочитать книгу');
  expect(f.store.state.rules[0]?.runCount).toBe(0);
});
it('checks a cross-file blocker inside the actual queued writer when its date changes again', async () => {
  const f = await fixture({
    'Plan.md': '- [ ] Design 🆔 plan 📅 2026-12-12',
    'Build.md': '- [ ] Implement ⛔ plan',
  });
  const write = createRuleTaskWriter(f.h.service);
  const stale: string[] = [];
  f.writer.mockImplementationOnce(async (...args) => {
    await f.h.external('Plan.md', '- [ ] Design 🆔 plan 📅 2026-12-20');
    const result = await write(...args);
    stale.push(result.state);
    return result;
  });
  await f.enable(expectDefined(ruleExamples[13]));
  await f.runtime.idle();
  expect(stale).toEqual(['stale']);
  expect(await f.h.read('Build.md')).toContain('2026-12-21');
  expect(f.store.state.rules[0]?.runCount).toBe(1);
});
it('finishes ordered actions even when the first change removes the original match', async () => {
  const f = await fixture({ 'Tasks.md': '- [ ] Draft #apply' });
  const rule: RuleDefinition = {
    id: 'once',
    name: 'Apply once',
    when: {
      id: 'w',
      kind: 'group',
      match: 'all',
      children: [{ id: 'p', kind: 'predicate', field: 'tags', op: 'has', value: '#apply' }],
    },
    then: [
      { id: 'a', kind: 'removeTag', value: '#apply' },
      { id: 'b', kind: 'setPriority', value: 'A' },
    ],
  };
  await f.enable(rule);
  await f.runtime.idle();
  expect(await f.h.read('Tasks.md')).toContain('🔺');
  expect(await f.h.read('Tasks.md')).not.toContain('#apply');
  expect(f.store.state.rules[0]?.runCount).toBe(1);
});
it.each(['priority', 'stop', 'descendant'] as const)(
  'finishes a one-shot %s action after the host republishes the identical Markdown',
  async (kind) => {
    const path = 'Tasks.md';
    const child = kind === 'descendant';
    const task = child
      ? '- [ ] Scoped\n  - [ ] Child\n    - > A draft.'
      : '- [ ] Scoped\n  - > A draft.\n  - 2026-08-01T10:00:00Z →';
    const f = await fixture({ [path]: task });
    const capture = {
      id: 'find',
      kind: 'predicate',
      field: 'description',
      op: 'contains',
      value: 'draft',
    } as const;
    const rule: RuleDefinition = {
      id: 'once',
      name: 'Apply once',
      when: {
        id: 'when',
        kind: 'group',
        match: 'all',
        children: [
          { id: 'path', kind: 'predicate', field: 'filePath', op: 'equals', value: path },
          { id: 'name', kind: 'predicate', field: 'title', op: 'equals', value: 'Scoped' },
          child
            ? {
                id: 'child',
                kind: 'related',
                relation: 'children',
                quantifier: 'any',
                where: capture,
              }
            : capture,
        ],
      },
      then: [
        { id: 'replace', kind: 'replace', conditionId: 'find', value: 'ready' },
        kind === 'stop'
          ? { id: 'stop', kind: 'stopTimer' }
          : { id: 'high', kind: 'setPriority', value: 'B' },
      ],
    };
    const native = createRuleTaskWriter(f.h.service);
    f.writer.mockImplementation(async (...args) => {
      if (args[0].field !== 'description') await f.h.external(path, await f.h.read(path));
      return await native(...args);
    });
    await f.enable(rule);
    await f.runtime.idle();
    const markdown = await f.h.read(path);
    expect(markdown).toContain('A ready.');
    if (kind === 'stop') expect(markdown).toContain('→ 2026-');
    else expect(markdown).toContain('Scoped ⏫');
    expect(f.store.state.rules[0]?.runCount).toBe(child ? 2 : 1);
    expect(f.runtime.status.report.issues).toEqual([]);
  },
);
it.each(['same', 'edited', 'disabled rule'] as const)(
  'waits for a pending reread and checks the %s Markdown before continuing a one-shot match',
  async (kind) => {
    const path = 'Tasks.md';
    const f = await fixture({ [path]: '- [ ] Scoped #apply' });
    const pending = deferred<string>(),
      attempted = deferred<string>();
    const file = expectDefined(f.h.app.vault.getFileByPath(path));
    const native = createRuleTaskWriter(f.h.service);
    const read = vi.spyOn(f.h.app.vault, 'read');
    f.writer.mockImplementationOnce(native).mockImplementationOnce(async (...args) => {
      const bytes = await f.h.read(path);
      read.mockImplementationOnce(() => pending.promise);
      f.h.app.metadataCache.trigger('changed', file, 'awaiting verification', {});
      const outcome = await native(...args);
      attempted.resolve(bytes);
      return outcome;
    });
    await f.enable({
      id: 'once',
      name: 'Apply once',
      when: {
        id: 'when',
        kind: 'group',
        match: 'all',
        children: [{ id: 'apply', kind: 'predicate', field: 'tags', op: 'has', value: '#apply' }],
      },
      then: [
        { id: 'untag', kind: 'removeTag', value: '#apply' },
        { id: 'flag', kind: 'setPriority', value: 'B' },
      ],
    });
    const echo = await attempted.promise;
    const bytes = kind === 'edited' ? echo.replace('Scoped', 'Other task') : echo;
    await flushMicrotasks();
    try {
      expect(await f.h.read(path)).toBe(echo);
      if (kind === 'disabled rule') {
        await f.store.setEnabled('once', expectDefined(f.store.state.rules[0]).revision, false);
        await f.runtime.idle();
      }
      await f.h.app.vault.modify(file, bytes);
    } finally {
      pending.resolve(bytes);
      await flushMicrotasks();
      read.mockRestore();
    }
    await f.runtime.idle();
    expect(await f.h.read(path)).toBe(kind === 'same' ? '- [ ] Scoped ⏫' : bytes);
    expect(f.store.state.rules[0]?.runCount).toBe(1);
  },
);
it.each(['incomplete-read', 'revision-changed', 'persistent incomplete-read'] as const)(
  'rechecks a native %s status refusal after an earlier action consumed the match',
  async (kind) => {
    const path = 'Tasks.md';
    const f = await fixture({ [path]: '- [ ] Scoped #apply\n  - [ ] Child' });
    const status = vi.spyOn(f.h.service, 'setCheckedStatus');
    if (kind === 'persistent incomplete-read')
      status.mockResolvedValue({ type: 'rejected', reason: 'incomplete-read' });
    else
      status.mockImplementationOnce(async () => {
        await f.h.external(path, await f.h.read(path));
        return { type: 'rejected', reason: kind };
      });
    await f.enable({
      id: 'once',
      name: 'Apply once',
      when: {
        id: 'when',
        kind: 'group',
        match: 'all',
        children: [{ id: 'p', kind: 'predicate', field: 'tags', op: 'has', value: '#apply' }],
      },
      then: [
        { id: 'untag', kind: 'removeTag', value: '#apply' },
        { id: 'child', kind: 'setStatus', target: 'descendants', value: { defaultFor: 'done' } },
        { id: 'flag', kind: 'setPriority', value: 'B' },
      ],
    });
    await f.runtime.idle();
    const bytes = await f.h.read(path);
    expect(bytes).toContain('Scoped ⏫');
    if (kind === 'persistent incomplete-read') {
      expect(status).toHaveBeenCalledTimes(1);
      expect(bytes).toContain('[ ] Child');
      expect(f.runtime.status.report.issues[0]?.message).toContain('reading');
    } else {
      expect(status).toHaveBeenCalledTimes(2);
      expect(bytes).toContain('[x] Child');
      expect(f.runtime.status.report.issues).toEqual([]);
    }
  },
);
it('keeps native timer, descendant status and priority actions when Markdown is republished between each write', async () => {
  const path = 'Tasks.md';
  const f = await fixture({ [path]: '- [ ] Scoped\n    - > draft details\n  - [ ] Child' });
  const native = createRuleTaskWriter(f.h.service);
  f.writer.mockImplementation(async (...args) => {
    if (args[0].field !== 'description') {
      await f.h.external(path, await f.h.read(path));
      f.runtime.linkResolved(path);
    }
    return await native(...args);
  });
  await f.enable({
    id: 'mixed',
    name: 'Apply once',
    when: {
      id: 'when',
      kind: 'group',
      match: 'all',
      children: [
        { id: 'text', kind: 'predicate', field: 'description', op: 'contains', value: 'draft' },
      ],
    },
    then: [
      { id: 'rewrite', kind: 'replace', conditionId: 'text', value: 'ready' },
      { id: 'track', kind: 'startTimer' },
      { id: 'complete', kind: 'setStatus', target: 'descendants', value: { defaultFor: 'done' } },
      { id: 'flag', kind: 'setPriority', value: 'B' },
    ],
  });
  await f.runtime.idle();
  const markdown = await f.h.read(path);
  expect(markdown).toContain('> ready details');
  expect(f.h.index.activeEntries().map((entry) => entry.title)).toEqual(['Scoped']);
  expect(markdown).toContain('[x] Child');
  expect(markdown).toContain('Scoped ⏫');
  expect(f.store.state.rules[0]?.runCount).toBe(2);
  expect(f.runtime.status.report.issues).toEqual([]);
});
it.each(['source', 'link', 'link before write acknowledgement'] as const)(
  'rejects remaining actions after a genuine %s change',
  async (kind) => {
    const path = 'Tasks.md';
    const f = await fixture({ [path]: '- [ ] Scoped #apply\n  - > A [[Doc]].' });
    f.resolve.mockReturnValue('Project/Doc.md');
    const native = createRuleTaskWriter(f.h.service);
    f.writer.mockImplementation(async (...args) => {
      if (args[0].field === 'priority' && kind !== 'link before write acknowledgement') {
        if (kind === 'source')
          await f.h.external(path, (await f.h.read(path)).replace('Scoped', 'Other task'));
        else {
          f.resolve.mockReturnValue('Other/Doc.md');
          f.runtime.linkResolved(path);
        }
      }
      const outcome = await native(...args);
      if (args[0].field === 'tags' && kind === 'link before write acknowledgement') {
        f.resolve.mockReturnValue('Other/Doc.md');
        f.runtime.linkResolved(path);
      }
      return outcome;
    });
    await f.enable({
      id: 'once',
      name: 'Apply once',
      when: {
        id: 'when',
        kind: 'group',
        match: 'all',
        children: [
          { id: 'apply', kind: 'predicate', field: 'tags', op: 'has', value: '#apply' },
          {
            id: 'link',
            kind: 'predicate',
            field: 'linkedNote',
            op: 'underFolder',
            value: 'Project',
          },
        ],
      },
      then: [
        { id: 'untag', kind: 'removeTag', value: '#apply' },
        { id: 'flag', kind: 'setPriority', value: 'B' },
      ],
    });
    await f.runtime.idle();
    const markdown = await f.h.read(path);
    expect(markdown).not.toContain('#apply');
    expect(markdown).not.toContain('⏫');
    expect(f.store.state.rules[0]?.runCount).toBe(1);
    expect(f.runtime.status.report.issues).toEqual([
      {
        ruleId: 'once',
        nodeId: 'flag',
        revision: 2,
        message:
          'The task or its dependencies changed after part of this rule ran. Review the remaining actions.',
      },
    ]);
  },
);
it.each(['before acknowledgement', 'during next write'] as const)(
  'finishes a local one-shot match when an independent file changes %s',
  async (timing) => {
    const f = await fixture({ 'A.md': '- [ ] Scoped #apply', 'Z.md': '- [ ] Other task' });
    const native = createRuleTaskWriter(f.h.service);
    f.writer.mockImplementation(async (...args) => {
      if (args[0].field === 'priority' && timing === 'during next write')
        await f.h.external('Z.md', '- [ ] Edited unrelated task');
      const outcome = await native(...args);
      if (args[0].field === 'tags' && timing === 'before acknowledgement')
        await f.h.external('Z.md', '- [ ] Edited unrelated task');
      return outcome;
    });
    await f.enable({
      id: 'once',
      name: 'Apply once',
      when: {
        id: 'when',
        kind: 'group',
        match: 'all',
        children: [{ id: 'apply', kind: 'predicate', field: 'tags', op: 'has', value: '#apply' }],
      },
      then: [
        { id: 'untag', kind: 'removeTag', value: '#apply' },
        { id: 'flag', kind: 'setPriority', value: 'B' },
      ],
    });
    await f.runtime.idle();
    expect(await f.h.read('A.md')).toBe('- [ ] Scoped ⏫');
    expect(await f.h.read('Z.md')).toBe('- [ ] Edited unrelated task');
    expect(f.store.state.rules[0]?.runCount).toBe(1);
  },
);
it('clears an interrupted action from the report when a fresh match finishes it', async () => {
  const path = 'Tasks.md';
  const f = await fixture({ [path]: '- [ ] Scoped #apply\n- [ ] Other' });
  const native = createRuleTaskWriter(f.h.service);
  f.writer.mockImplementationOnce(native).mockImplementationOnce(async (...args) => {
    await f.h.external(path, (await f.h.read(path)).replace('Other', 'Updated'));
    return await native(...args);
  });
  await f.enable({
    id: 'apply',
    name: 'Apply',
    when: {
      id: 'when',
      kind: 'group',
      match: 'all',
      children: [{ id: 'p', kind: 'predicate', field: 'tags', op: 'has', value: '#apply' }],
    },
    then: [
      { id: 'tag', kind: 'addTag', value: '#checked' },
      { id: 'flag', kind: 'setPriority', value: 'B' },
    ],
  });
  await f.runtime.idle();
  expect(await f.h.read(path)).toContain('⏫');
  expect(f.runtime.status.report.issues).toEqual([]);
});
it('discards a scheduled write when another file introduces a duplicate blocker ID', async () => {
  const f = await fixture({
    'Plan.md': '- [ ] Design 🆔 plan 📅 2026-12-12',
    'Build.md': '- [ ] Implement ⛔ plan',
    'Copy.md': '- [ ] Spare',
  });
  const write = createRuleTaskWriter(f.h.service);
  const oldOutcomes: string[] = [];
  f.writer.mockImplementationOnce(async (...args) => {
    await f.h.external('Copy.md', '- [ ] Duplicate 🆔 plan 📅 2026-12-20');
    const result = await write(...args);
    oldOutcomes.push(result.state);
    return result;
  });
  await f.enable(expectDefined(ruleExamples[13]));
  await f.runtime.idle();
  expect(oldOutcomes).toEqual(['stale']);
  expect(await f.h.read('Build.md')).toBe('- [ ] Implement ⛔ plan');
});

it('waits for complete dependency evidence while independent tag and timer rules keep running', async () => {
  const f = await fixture(
    {
      'Work.md': '- [/] Work',
      'Build.md': '- [ ] Build ⛔ plan',
      'Plan.md': '- [ ] Design 🆔 plan 📅 2026-12-12',
      'Read.md': '- [ ] прочитать книгу',
      'Pending.md': '',
    },
    false,
  );
  for (const i of [0, 2, 13]) await f.enable(expectDefined(ruleExamples[i]));
  const file = expectDefined(f.h.app.vault.getFileByPath('Pending.md'));
  f.h.index.installCommittedContent(file.path, '');
  const acquired = deferred<string>();
  const read = vi.spyOn(f.h.app.vault, 'read').mockImplementationOnce(() => acquired.promise);
  f.h.app.metadataCache.trigger('changed', file, 'awaiting verification', {});
  expect(f.h.reads.coverage().type).toBe('error');
  f.makeReady();
  try {
    await f.runtime.idle();
    expect(await f.h.read('Work.md')).toContain('→');
    expect(await f.h.read('Build.md')).toBe('- [ ] Build ⛔ plan');
    expect(await f.h.read('Read.md')).toContain('#category/reading');
  } finally {
    acquired.resolve('');
    await flushMicrotasks();
    read.mockRestore();
  }
  await f.runtime.idle();
  expect(f.h.reads.coverage().type).toBe('ok');
  expect(await f.h.read('Work.md')).toContain('→');
  expect(await f.h.read('Build.md')).toContain('🛫 2026-12-13');
});

it('notifies open editors of updated task semantics with no enabled rules', async () => {
  const f = await fixture({});
  await f.store.addRule(expectDefined(ruleExamples[2]));
  const listener = vi.fn();
  const off = f.runtime.subscribe(listener);
  try {
    f.runtime.semanticsChanged();
    expect(listener).toHaveBeenCalledWith('semantics');
    expect(f.paths).not.toHaveBeenCalled();
  } finally {
    off();
  }
});

it.each(['completed', 'in flight'] as const)(
  'drops a warning when its status condition becomes invalid (%s run)',
  async (timing) => {
    const f = await fixture({ 'Tasks.md': '- [r] Review 🛫 2026-03-05' }, false);
    const rule = definition(
      { id: 'check', kind: 'predicate', field: 'status', op: 'equals', value: 'r' },
      {
        id: 'due',
        kind: 'setDate',
        field: 'due',
        mode: 'set',
        source: { source: 'fixed', day: '2026-03-01' },
      },
    );
    await f.enable(rule);
    const started = deferred<void>();
    const resume = deferred<void>();
    const native = createRuleTaskWriter(f.h.service);
    f.writer.mockImplementationOnce(async (...args) => {
      const result = await native(...args);
      started.resolve();
      await resume.promise;
      return result;
    });
    f.makeReady();
    await started.promise;
    if (timing === 'completed') {
      resume.resolve();
      expect((await f.runtime.idle()).issues).toMatchObject([{ ruleId: rule.id, nodeId: 'due' }]);
    }
    f.statuses.mockReturnValue(exampleRuleStatuses.filter((status) => status.symbol !== 'r'));
    f.runtime.semanticsChanged();
    resume.resolve();
    await f.runtime.idle();
    expect(f.runtime.status.report.issues).toEqual([]);
    f.statuses.mockReturnValue(exampleRuleStatuses);
    f.runtime.semanticsChanged();
    expect((await f.runtime.idle()).issues).toMatchObject([{ ruleId: rule.id, nodeId: 'due' }]);
  },
);

it('clears a rule-level coverage warning when its last enabled rule is disabled', async () => {
  const f = await fixture({ 'Build.md': '- [ ] Build ⛔ plan', 'Pending.md': '' }, false);
  const rule = expectDefined(ruleExamples[13]);
  await f.enable(rule);
  const file = expectDefined(f.h.app.vault.getFileByPath('Pending.md'));
  f.h.index.installCommittedContent(file.path, '');
  const acquired = deferred<string>();
  const read = vi.spyOn(f.h.app.vault, 'read').mockImplementationOnce(() => acquired.promise);
  f.h.app.metadataCache.trigger('changed', file, 'awaiting verification', {});
  try {
    f.makeReady();
    await f.runtime.idle();
    expect(f.runtime.status.report.issues).toContainEqual(
      expect.objectContaining({ ruleId: rule.id, message: 'Waiting for a complete vault read.' }),
    );
    const entry = expectDefined(f.store.state.rules[0]);
    await f.store.setEnabled(rule.id, entry.revision, false);
    expect(f.runtime.status.report.issues).toEqual([]);
  } finally {
    acquired.resolve('');
    await flushMicrotasks();
    read.mockRestore();
  }
});

it('rechecks global dependency evidence inside the checked Markdown write', async () => {
  const f = await fixture({
    'Plan.md': '- [ ] Design 🆔 plan 📅 2026-12-12',
    'Build.md': '- [ ] Build ⛔ plan',
    'Pending.md': '',
  });
  const file = expectDefined(f.h.app.vault.getFileByPath('Pending.md'));
  f.h.index.installCommittedContent(file.path, '');
  const acquired = deferred<string>();
  const process = f.h.app.vault.process.bind(f.h.app.vault);
  const write = vi.spyOn(f.h.app.vault, 'process').mockImplementationOnce(async (target, edit) => {
    vi.spyOn(f.h.app.vault, 'read').mockImplementationOnce(() => acquired.promise);
    f.h.app.metadataCache.trigger('changed', file, 'awaiting verification', {});
    return process(target, edit);
  });
  try {
    await f.enable(expectDefined(ruleExamples[13]));
    await f.runtime.idle();
    expect(write).toHaveBeenCalled();
    expect(await f.h.read('Build.md')).toBe('- [ ] Build ⛔ plan');
  } finally {
    acquired.resolve('');
    await flushMicrotasks();
    vi.restoreAllMocks();
  }
  await f.runtime.idle();
  expect(await f.h.read('Build.md')).toContain('🛫 2026-12-13');
});
it('starts each matching timer and counts each task once while another timer stays open', async () => {
  const f = await fixture(
    {
      'Work.md': '- [/] Active project\n\t- [/] Active subtask',
      'Other.md': '- [ ] Other task\n\t- 2026-07-30T09:00:00+00:00 →',
    },
    false,
  );
  await f.enable(expectDefined(ruleExamples[2]));
  f.makeReady();
  expect((await f.runtime.runAll()).changed).toBe(2);
  expect((await f.h.read('Work.md')).match(/→/gu)).toHaveLength(2);
  expect(await f.h.read('Other.md')).toBe('- [ ] Other task\n\t- 2026-07-30T09:00:00+00:00 →');
  expect(f.store.state.rules[0]?.runCount).toBe(2);
  expect((await f.runtime.runAll()).changed).toBe(0);
});
it('continues independent repairs and identifies the rule when its regex worker times out', async () => {
  const f = await fixture({ 'Tasks.md': '- [ ] прочитать книгу' }, false);
  const expensive = expectDefined(ruleExamples[10]);
  f.compute.mockImplementation(async (mode, input) => {
    if (input.rules.some((r) => r.id === expensive.id))
      throw Error('Rule evaluation took too long.');
    return runRuleWork(mode, input);
  });
  await f.enable(expensive);
  await f.enable(expectDefined(ruleExamples[0]));
  f.makeReady();
  const report = await f.runtime.idle();
  expect(await f.h.read('Tasks.md')).toContain('#category/reading');
  expect(report.issues).toContainEqual({
    ruleId: expensive.id,
    revision: expectDefined(
      f.store.state.rules.find((entry) => entry.definition.id === expensive.id),
    ).revision,
    message: 'Rule evaluation took too long.',
  });
});
it('reprojects outgoing links after Obsidian resolves the source note', async () => {
  const f = await fixture({ 'Tasks.md': '- [ ] Review [[Paper]]' });
  await f.enable(expectDefined(ruleExamples[7]));
  await f.runtime.idle();
  expect(await f.h.read('Tasks.md')).not.toContain('#category/research');
  f.resolve.mockReturnValue('Research/Paper.md');
  f.runtime.linkResolved('Tasks.md');
  await f.runtime.idle();
  expect(await f.h.read('Tasks.md')).toContain('#category/research');
});
it.each([
  ['[paper](Research/My%20Paper.md#Methods)', 'Research/My Paper.md'],
  ['[[Research/My%20Paper.md#Methods|paper]]', 'Research/My%20Paper.md'],
  ['[diagram](Research/Figure%232.md#Caption)', 'Research/Figure#2.md'],
  ['[draft](Research/100%.md#Draft)', 'Research/100%.md'],
])('reprojects %s when its decoded or literal destination appears', async (link, target) => {
  const f = await fixture({ 'Tasks.md': `- [ ] Review ${link}` });
  await f.enable(expectDefined(ruleExamples[7]));
  await f.runtime.idle();
  expect(f.resolve).toHaveBeenCalledWith(target, 'Tasks.md');
  expect(await f.h.read('Tasks.md')).not.toContain('#category/research');
  f.resolve.mockImplementation((path) => (path === target ? path : undefined));
  f.runtime.linkChanged(target);
  await f.runtime.idle();
  expect(await f.h.read('Tasks.md')).toContain('#category/research');
});
it('persists confirmed targets before unload even while another checked write is pending', async () => {
  const f = await fixture({
    'One.md': '- [ ] прочитать первую',
    'Two.md': '- [ ] прочитать вторую',
  });
  const write = createRuleTaskWriter(f.h.service);
  let release!: () => void, entered!: () => void;
  const waiting = new Promise<void>((r) => {
    entered = r;
  });
  const barrier = new Promise<void>((r) => {
    release = r;
  });
  f.writer.mockImplementationOnce(write).mockImplementationOnce(async (...args) => {
    entered();
    await barrier;
    return write(...args);
  });
  await f.enable(expectDefined(ruleExamples[0]));
  await waiting;
  f.runtime.dispose();
  f.store.dispose();
  release();
  await f.runtime.idle();
  expect(f.bytes()).toContain('"runCount": 1');
  expect(await f.h.read('Two.md')).not.toContain('#category/reading');
});
it('makes a released timer available across files after automatic completion', async () => {
  const tracked = '- [ ] Handoff\n\t- 2026-07-30T09:00:00+00:00 →';
  const f = await fixture({ 'Work.md': '- [/] Active project', 'Other.md': tracked });
  const done: RuleDefinition = {
    id: 'close',
    name: 'Close',
    when: {
      id: 'w',
      kind: 'group',
      match: 'all',
      children: [{ id: 'p', kind: 'predicate', field: 'tags', op: 'has', value: '#close' }],
    },
    then: [{ id: 'a', kind: 'setStatus', target: 'self', value: { defaultFor: 'done' } }],
  };
  await f.enable(done);
  await f.enable(expectDefined(ruleExamples[2]));
  await f.runtime.idle();
  await f.h.external('Other.md', tracked.replace('Handoff', 'Handoff #close'));
  await f.runtime.idle();
  expect(await f.h.read('Other.md')).toContain('[x]');
  expect(await f.h.read('Work.md')).toContain('→');
});
it('counts a checked write acknowledged just after unload, preserving other owners’ changes', async () => {
  const f = await fixture({ 'One.md': '- [ ] прочитать первую' });
  const write = createRuleTaskWriter(f.h.service);
  let release!: () => void, entered!: () => void;
  const waiting = new Promise<void>((r) => {
      entered = r;
    }),
    barrier = new Promise<void>((r) => {
      release = r;
    });
  f.writer.mockImplementationOnce(async (...args) => {
    const result = await write(...args);
    entered();
    await barrier;
    return result;
  });
  await f.enable(expectDefined(ruleExamples[0]));
  await waiting;
  f.runtime.dispose();
  f.store.dispose();
  const next = f.reopen();
  await next.load();
  await next.putGroup(
    { id: 'extra', name: 'Group' },
    {
      ruleId: expectDefined(next.state.rules[0]).definition.id,
      revision: expectDefined(next.state.rules[0]).revision,
    },
  );
  release();
  await f.runtime.idle();
  await next.putGroup({ id: 'extra', name: 'New group' });
  expect(next.state.rules[0]?.runCount).toBe(1);
  next.dispose();
  expect(f.bytes()).toContain('New group');
  expect(f.bytes()).toContain('"runCount": 1');
});

it('keeps both sides of a title cycle visible until the affected task changes', async () => {
  const f = await fixture({ 'Tasks.md': '- [ ] Draft', 'Other.md': '- [ ] Nothing' }, false);
  const rename = (from: string, to: string): RuleDefinition => ({
    ...definition(
      { id: 'check', kind: 'predicate', field: 'title', op: 'equals', value: from },
      { id: 'rename', kind: 'setText', field: 'title', value: to },
    ),
    id: from,
    name: from,
  });
  const draft = rename('Draft', 'Ready');
  await f.enable(draft);
  await f.enable(rename('Ready', 'Draft'));
  await f.enable(
    definition({
      id: 'other',
      kind: 'predicate',
      field: 'title',
      op: 'equals',
      value: 'Elsewhere',
    }),
  );
  f.makeReady();
  await f.runtime.idle();
  const result = await f.runtime.previewVault(draft, new AbortController().signal);
  expect(result.changes).toEqual([]);
  expect(result.diagnostics).toMatchObject([{ ruleId: 'Draft', nodeId: 'rename' }]);
  expect(await f.h.read('Tasks.md')).toBe('- [ ] Draft');
  const conflicts = () =>
    f.runtime.status.report.issues.map((i) => i.ruleId).sort((a, b) => a.localeCompare(b));
  expect(conflicts()).toEqual(['Draft', 'Ready']);
  await f.h.external('Other.md', '- [ ] Elsewhere');
  await f.runtime.idle();
  expect(await f.h.read('Other.md')).toContain('#matched');
  expect(expectDefined(f.applied.mock.calls[0]?.[0]).issue).toBeUndefined();
  expect(conflicts()).toEqual(['Draft', 'Ready']);
  await f.h.external('Tasks.md', '- [ ] Published');
  await f.runtime.idle();
  expect(conflicts()).toEqual([]);
});

it('removes a clause warning when its last affected task disappears', async () => {
  const f = await fixture({ 'Tasks.md': '- [ ] Read 🔁 every day', 'Other.md': '- [ ] Book' });
  await f.enable(
    definition(
      { id: 'read', kind: 'predicate', field: 'title', op: 'equals', value: 'Read' },
      { id: 'done', kind: 'setStatus', target: 'self', value: 'x' },
    ),
  );
  await f.runtime.idle();
  expect(f.runtime.status.report.issues).toMatchObject([{ nodeId: 'done' }]);
  await f.h.external('Other.md', '- [ ] New book');
  await f.runtime.idle();
  expect(f.runtime.status.report.issues).toMatchObject([{ nodeId: 'done' }]);
  await f.h.external('Tasks.md', 'No tasks left');
  await f.runtime.idle();
  expect(f.runtime.status.report.issues).toEqual([]);
});

it.each([
  { first: 'start', start: '2026-04-04', due: '2026-04-10' },
  { first: 'due', start: '2026-02-04', due: '2026-02-10' },
] as const)(
  'moves both dates when a one-shot rule sets $first across the original range',
  async ({ first, start, due }) => {
    const f = await fixture({ 'Tasks.md': '- [ ] Move #move 🛫 2026-03-04 📅 2026-03-10' });
    const dates = { start, due };
    const assign = (field: 'start' | 'due') =>
      ({
        id: field,
        kind: 'setDate',
        field,
        mode: 'set',
        source: { source: 'fixed', day: dates[field] },
      }) as const;
    const rule = definition(
      { id: 'check', kind: 'predicate', field: 'tags', op: 'has', value: '#move' },
      { id: 'consume', kind: 'removeTag', value: '#move' },
      assign(first),
      assign(first === 'due' ? 'start' : 'due'),
    );
    const preview = await f.runtime.previewVault(rule, new AbortController().signal);
    expect(preview.changes).toHaveLength(1);
    expect(preview.issues).toEqual([]);
    await f.enable(rule);
    const report = await f.runtime.idle();
    const markdown = await f.h.read('Tasks.md');
    expect(markdown).toContain(`🛫 ${start}`);
    expect(markdown).toContain(`📅 ${due}`);
    expect(markdown).not.toContain('#move');
    expect(report).toEqual({ changed: 1, issues: [] });
  },
);

it('does not forecast a due date that the native writer must reject', async () => {
  const f = await fixture({ 'Tasks.md': '- [ ] Work 🛫 2026-03-04', 'Other.md': '- [ ] Read' });
  const rule = definition(
    { id: 'check', kind: 'predicate', field: 'title', op: 'equals', value: 'Work' },
    {
      id: 'due',
      kind: 'setDate',
      field: 'due',
      mode: 'set',
      source: { source: 'fixed', day: '2026-03-01' },
    },
  );
  const preview = await f.runtime.previewVault(rule, new AbortController().signal);
  expect(preview.matches).toHaveLength(1);
  expect(preview.changes).toEqual([]);
  expect(preview.diagnostics).toMatchObject([{ ruleId: 'test', nodeId: 'due' }]);
  await f.enable(rule);
  await f.runtime.idle();
  await f.h.external('Other.md', '- [ ] Another book');
  await f.runtime.idle();
  expect(f.runtime.status.report.issues).toMatchObject([{ nodeId: 'due' }]);
  await f.h.external('Tasks.md', '- [ ] Work 🛫 2026-03-01');
  await f.runtime.idle();
  expect(await f.h.read('Tasks.md')).toContain('📅 2026-03-01');
  expect(f.runtime.status.report.issues).toEqual([]);
});
