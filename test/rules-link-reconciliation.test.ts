import { expect, it, vi } from 'vitest';
import { RulesStore } from '../src/rules/RuleStore';
import { createRuleTaskWriter } from '../src/rules/RuleTaskWriter';
import { RulesRuntime } from '../src/rules/RulesRuntime';
import { planWithRecovery } from '../src/rules/rulePlanRecovery';
import { exampleRuleStatuses, type RuleDefinition } from '../src/rules/ruleSchema';
import { validateRule } from '../src/rules/ruleValidation';
import { runRuleWork } from '../src/rules/ruleWork';
import { publicApiHarness } from './support/publicApiHarness';
import { definition, fact } from './support/ruleFixtures';

const path = 'Tasks.md',
  original = '[B](Research/A.md)',
  other = '[B](Work/B.md)';
const folder = (value: string) =>
  ({ id: 'folder', kind: 'predicate', field: 'linkedNote', op: 'underFolder', value }) as const;
function cycle(replacement: boolean): RuleDefinition[] {
  const first = definition(folder('Research'), {
    id: 'change',
    kind: 'setText',
    field: 'title',
    value: other,
  });
  const dynamic: RuleDefinition = {
    ...first,
    when: {
      ...first.when,
      children: [
        folder('Research'),
        {
          id: 'name',
          kind: 'predicate',
          field: 'title',
          op: 'regex',
          value: '^\\[([^\\]]+)\\]\\(Research/A\\.md\\)$',
        },
      ],
    },
    then: [{ id: 'replace', kind: 'replace', conditionId: 'name', value: '[$1](Work/$1.md)' }],
  };
  const reverse = definition(folder('Work'), {
    id: 'change',
    kind: 'setText',
    field: 'title',
    value: original,
  });
  return [replacement ? dynamic : first, { ...reverse, id: 'reverse' }];
}
it.each([false, true])(
  'holds a native link-driven title cycle at startup and on replay, capture replacement %s',
  async (replacement) => {
    const rules = cycle(replacement);
    for (const rule of rules) expect(validateRule(rule)).toEqual([]);
    const markdown = `- [ ] ${original}`,
      stored = JSON.stringify({
        version: 1,
        groups: [],
        rules: rules.map((definition) => ({ definition, enabled: true, runCount: 0, revision: 1 })),
      });
    const h = await publicApiHarness({
      [path]: markdown,
      'Research/A.md': '# A',
      'Work/B.md': '# B',
      'Unrelated.md': '# Other',
    });
    const writeStorage = vi.fn(async () => {}),
      store = new RulesStore({ read: async () => stored, write: writeStorage }, validateRule);
    const known = new Set(['Research/A.md', 'Work/B.md']),
      resolve = vi.fn((target: string, from: string) =>
        from === path && known.has(target) ? target : undefined,
      );
    const write = vi.fn(createRuleTaskWriter(h.service));
    const runtime = new RulesRuntime({
      ...h.index.ruleSources(),
      store,
      write,
      resolve,
      ready: () => true,
      complete: () => true,
      settled: (p) => h.reads.coverage({ path: p }).type === 'ok',
      statuses: () => exampleRuleStatuses,
      today: () => '2026-12-10',
      id: () => crypto.randomUUID(),
      report: () => {},
      yield: async () => {},
      compute: async (mode, input) => runRuleWork(mode, input),
    });
    const sub = h.reads.subscribe((e) => {
      if (e.type === 'accepted') runtime.accepted(e.change);
    });
    try {
      h.reads.activateOccurrences();
      await store.load();
      await runtime.idle();
      expect(write).not.toHaveBeenCalled();
      expect(
        runtime.status.report.issues.some((issue) => issue.message.includes('conflicting')),
      ).toBe(true);
      const replay = await runtime.runAll();
      expect(replay.changed).toBe(0);
      expect(write).not.toHaveBeenCalled();
      expect(writeStorage).not.toHaveBeenCalled();
      expect(store.state.rules.map((r) => r.runCount)).toEqual([0, 0]);
      expect(await h.read(path)).toBe(markdown);
      expect(
        new Set(resolve.mock.calls.map(([target, from]) => JSON.stringify([target, from]))),
      ).toEqual(new Set([...known].map((target) => JSON.stringify([target, path]))));
    } finally {
      sub.unsubscribe();
      runtime.dispose();
      store.dispose();
      h.dispose();
    }
  },
);

function linkedBatch() {
  const change = definition(
    { id: 'filename', kind: 'predicate', field: 'title', op: 'regex', value: '^See (B[0-9]+)$' },
    { id: 'edit', kind: 'replace', conditionId: 'filename', value: '[note](Work/$1.md)' },
  );
  const classifier = { ...definition(folder('Work')), id: 'classify' };
  const facts = Array.from({ length: 132 }, (_, i) =>
    fact(String(i), { title: `See B${i % 130}`, filePath: path }),
  );
  return {
    facts,
    subjects: facts.map((f) => f.id),
    rules: [change, classifier],
    today: '2026-12-10',
    statuses: exampleRuleStatuses,
  };
}
it('resolves each generated destination once per source and yields through large projections', async () => {
  const input = linkedBatch(),
    signal = new AbortController().signal;
  const resolve = vi.fn((target: string, from: string) =>
    from === path && target === 'Work/B0.md' ? target : undefined,
  );
  const pause = vi.fn(async () => {});
  const result = await planWithRecovery(input, {
    signal,
    full: true,
    failed: new Map(),
    resolve,
    yield: pause,
    compute: async (mode, payload) => runRuleWork(mode, payload),
  });
  expect(result.intents.filter((i) => i.field === 'title')).toHaveLength(132);
  const dependent = (result.afterAcceptance ?? []).map((i) => result.intents[i]);
  expect(dependent.map((i) => [i?.targetId, i?.field])).toEqual([
    ['0', 'tags'],
    ['130', 'tags'],
  ]);
  expect(result.intents).toHaveLength(134);
  expect(result.issues).toEqual([]);
  expect(resolve).toHaveBeenCalledTimes(130);
  expect(new Set(resolve.mock.calls.map(([, from]) => from))).toEqual(new Set([path]));
  expect(pause).toHaveBeenCalledTimes(2);
});
it('cancels the host lookup batch before issuing writes or requesting another plan', async () => {
  const controller = new AbortController();
  const resolve = vi.fn(() => undefined);
  const compute = vi.fn(runRuleWork);
  await expect(
    planWithRecovery(linkedBatch(), {
      signal: controller.signal,
      full: true,
      failed: new Map(),
      resolve,
      yield: async () => {
        controller.abort(Error('cancelled'));
      },
      compute: async (mode, input) => compute(mode, input),
    }),
  ).rejects.toThrow('cancelled');
  expect(resolve).toHaveBeenCalledTimes(64);
  expect(compute).toHaveBeenCalledTimes(1);
});
