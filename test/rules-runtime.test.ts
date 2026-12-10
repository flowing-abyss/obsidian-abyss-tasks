import { afterEach, expect, it, vi } from 'vitest';
import { RuleStorageConflict, RulesStore } from '../src/rules/RuleStore';
import type { RuleTaskWriter } from '../src/rules/RuleTaskWriter';
import { createRuleTaskWriter } from '../src/rules/RuleTaskWriter';
import { RulesRuntime } from '../src/rules/RulesRuntime';
import { ruleExamples } from '../src/rules/ruleExamples';
import { exampleRuleStatuses, type RuleDefinition } from '../src/rules/ruleSchema';
import { validateRule } from '../src/rules/ruleValidation';
import { runRuleWork } from '../src/rules/ruleWork';
import { deferred, expectDefined, flushMicrotasks } from './helpers';
import { publicApiHarness } from './support/publicApiHarness';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const stop of cleanup.splice(0).reverse()) stop();
});
async function fixture(files: Record<string, string>, initialReady = true) {
  let ready = initialReady;
  const h = await publicApiHarness(files);
  cleanup.push(() => {
    h.dispose();
  });
  let raw: string | null = null;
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
  const runtime = new RulesRuntime({
    store,
    paths,
    roots: (path) => h.index.list({ filePath: path }),
    settled: (path) => h.reads.coverage({ path }).type === 'ok',
    ready: () => ready,
    complete: () => h.reads.coverage().type === 'ok',
    resolve,
    statuses: () => exampleRuleStatuses,
    today: () => '2026-12-10',
    yield: async () => {},
    compute,
    write: writer,
    id: () => crypto.randomUUID(),
    report: () => {},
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
it('repairs all descendants on accepted changes and counts only confirmed target changes', async () => {
  const f = await fixture({ 'Tasks.md': '- [ ] Release\n\t- [ ] Check\n\t\t- [ ] Proof' });
  await f.enable(expectDefined(ruleExamples[4]));
  await f.runtime.idle();
  await f.h.external('Tasks.md', '- [x] Release\n\t- [ ] Check\n\t\t- [ ] Proof');
  await f.runtime.idle();
  expect(await f.h.read('Tasks.md')).toMatch(/\[x\] Check[\s\S]*\[x\] Proof/u);
  expect(f.store.state.rules[0]?.runCount).toBe(2);
  expect((await f.runtime.runAll()).changed).toBe(0);
  expect(f.store.state.rules[0]?.runCount).toBe(2);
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

it('waits for complete timer and dependency evidence while independent tag rules keep running', async () => {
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
    expect(await f.h.read('Work.md')).toBe('- [/] Work');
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
it('reconsiders disconnected candidates when a manual or synced edit releases the only timer', async () => {
  const f = await fixture({
    'Work.md': '- [/] Active project',
    'Other.md': '- [ ] Other task\n\t- 2026-07-30T09:00:00+00:00 →',
  });
  await f.enable(expectDefined(ruleExamples[2]));
  await f.runtime.idle();
  expect(await f.h.read('Work.md')).not.toContain('→');
  await f.h.external('Other.md', '- [ ] Other task');
  await f.runtime.idle();
  expect(await f.h.read('Work.md')).toContain('→');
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
  await next.putGroup({ id: 'extra', name: 'New group' });
  release();
  await f.runtime.idle();
  await next.putGroup({ id: 'another', name: 'Another group' });
  expect(next.state.rules[0]?.runCount).toBe(1);
  next.dispose();
  expect(f.bytes()).toContain('New group');
  expect(f.bytes()).toContain('"runCount": 1');
});
