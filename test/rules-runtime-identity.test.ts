import { afterEach, expect, it, vi } from 'vitest';
import { RulesStore } from '../src/rules/RuleStore';
import { createRuleTaskWriter } from '../src/rules/RuleTaskWriter';
import { RulesRuntime } from '../src/rules/RulesRuntime';
import { ruleExamples } from '../src/rules/ruleExamples';
import { exampleRuleStatuses, type RuleDefinition } from '../src/rules/ruleSchema';
import { validateRule } from '../src/rules/ruleValidation';
import { runRuleWork } from '../src/rules/ruleWork';
import { expectDefined } from './helpers';
import { publicApiHarness } from './support/publicApiHarness';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const stop of cleanup.splice(0).reverse()) stop();
});
const path = 'a.md';
const archive = 'tasks/archive.md';
async function fixture(markdown: string) {
  const h = await publicApiHarness(
    { [path]: markdown, [archive]: '# Archive\n' },
    {
      provision: true,
      index: { excludePath: (p) => p === archive, excludeSource: (s) => s.filePath === archive },
    },
  );
  const store = new RulesStore({ read: async () => null, write: async () => {} }, validateRule);
  const native = createRuleTaskWriter(h.service);
  const write = vi.fn(native);
  const runtime = new RulesRuntime({
    ...h.index.ruleSources(),
    store,
    write,
    settled: (p) => h.reads.coverage({ path: p }).type === 'ok',
    ready: () => true,
    resolve: () => undefined,
    statuses: () => exampleRuleStatuses,
    today: () => '2026-12-10',
    yield: async () => {},
    compute: async (mode, input) => runRuleWork(mode, input),
    id: () => crypto.randomUUID(),
    report: () => {},
  });
  const sub = h.reads.subscribe((e) => {
    if (e.type === 'accepted') runtime.accepted(e.change);
    if (e.type === 'health') runtime.sourceHealth(e.change.filePath, e.change.phase);
  });
  cleanup.push(() => {
    sub.unsubscribe();
    runtime.dispose();
    store.dispose();
    h.dispose();
  });
  h.reads.activateOccurrences();
  await store.load();
  return {
    h,
    native,
    write,
    store,
    runtime,
    enable: async (rule: RuleDefinition) => {
      const entry = await store.addRule(rule);
      await store.setEnabled(rule.id, entry.revision, true);
      await runtime.idle();
    },
  };
}

it('rechecks the match when another editor changes the same file after an ordered action', async () => {
  const f = await fixture('- [ ] Draft');
  f.write.mockImplementationOnce(async (...args) => {
    const result = await f.native(...args);
    await f.h.external(path, (await f.h.read(path)).replace('Draft', 'Other'));
    return result;
  });
  await f.enable({
    id: 'draft',
    name: 'Draft',
    when: {
      id: 'w',
      kind: 'group',
      match: 'all',
      children: [{ id: 'p', kind: 'predicate', field: 'title', op: 'equals', value: 'Draft' }],
    },
    then: [
      { id: 'a', kind: 'addTag', value: '#seen' },
      { id: 'b', kind: 'setPriority', value: 'A' },
    ],
  });
  expect(await f.h.read(path)).toBe('- [ ] Other #seen');
  expect(f.store.state.rules[0]?.runCount).toBe(1);
});

it.each([false, true])(
  'archives each adjacent occurrence once when duplicate titles are %s',
  async (duplicates) => {
    const tasks = Array.from({ length: 6 }, (_, i) => {
      const name = duplicates ? `Copy #group${i}` : String(i);
      return `- [x] ${name} #archive`;
    });
    const f = await fixture(`${tasks.join('\n')}\n`);
    await f.enable(expectDefined(ruleExamples[12]));
    expect((await f.h.read(path)).trim()).toBe('');
    expect(
      (await f.h.read(archive))
        .split('\n')
        .filter((l) => l.startsWith('- [x]'))
        .sort((a, b) => a.localeCompare(b)),
    ).toEqual([...tasks].sort((a, b) => a.localeCompare(b)));
    expect(f.store.state.rules[0]?.runCount).toBe(tasks.length);
    expect((await f.runtime.runAll()).changed).toBe(0);
  },
);

it('preserves canonical ambiguity for byte-identical archive sources', async () => {
  const markdown = '- [x] Copy #archive\n'.repeat(6);
  const f = await fixture(markdown);
  await f.enable(expectDefined(ruleExamples[12]));
  expect(await f.h.read(path)).toBe(markdown);
  expect(await f.h.read(archive)).toBe('# Archive\n');
  expect(f.store.state.rules[0]?.runCount).toBe(0);
});

it('rechecks collateral conditions on another root in the edited file', async () => {
  const f = await fixture('- [ ] Plan 🆔 plan\n- [ ] Work ⛔ plan');
  f.write.mockImplementationOnce(async (...args) => {
    const result = await f.native(...args);
    await f.h.external(path, (await f.h.read(path)).replace('Plan', 'Other'));
    return result;
  });
  await f.enable({
    id: 'dependent',
    name: 'Dependent',
    when: {
      id: 'w',
      kind: 'group',
      match: 'all',
      children: [
        {
          id: 'blocker',
          kind: 'related',
          relation: 'blockers',
          quantifier: 'any',
          where: { id: 'p', kind: 'predicate', field: 'title', op: 'equals', value: 'Plan' },
        },
      ],
    },
    then: [
      { id: 'a', kind: 'addTag', value: '#seen' },
      { id: 'b', kind: 'setPriority', value: 'A' },
    ],
  });
  expect(await f.h.read(path)).toContain('#seen');
  expect(await f.h.read(path)).not.toContain('🔺');
});

it.each(['setStatus', 'startTimer'] as const)(
  'continues ordered actions using the exact %s transaction',
  async (kind) => {
    const f = await fixture('- [ ] Draft');
    await f.enable({
      id: 'once',
      name: 'Once',
      when: {
        id: 'w',
        kind: 'group',
        match: 'all',
        children: [
          kind === 'setStatus'
            ? { id: 'p', kind: 'predicate', field: 'status', op: 'equals', value: ' ' }
            : { id: 'p', kind: 'predicate', field: 'running', op: 'equals', value: false },
        ],
      },
      then: [
        kind === 'setStatus' ? { id: 'a', kind, target: 'self', value: 'x' } : { id: 'a', kind },
        { id: 'b', kind: 'setPriority', value: 'A' },
      ],
    });
    expect(await f.h.read(path)).toContain('🔺');
    expect(f.store.state.rules[0]?.runCount).toBe(1);
  },
);
