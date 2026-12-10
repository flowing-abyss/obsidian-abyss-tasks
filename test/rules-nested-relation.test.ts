import { expect, it, vi } from 'vitest';
import { evaluateRule } from '../src/rules/ruleEvaluation';
import { createRuleWorld } from '../src/rules/ruleFacts';
import { planWithRecovery } from '../src/rules/rulePlanRecovery';
import { previewRule } from '../src/rules/rulePreview';
import { exampleRuleStatuses, type RuleCondition } from '../src/rules/ruleSchema';
import * as text from '../src/rules/ruleText';
import { validateRule } from '../src/rules/ruleValidation';
import { runRuleWork } from '../src/rules/ruleWork';
import { definition, fact } from './support/ruleFixtures';

const capture: RuleCondition = {
  id: 'capture',
  kind: 'predicate',
  field: 'comment',
  op: 'contains',
  value: 'old',
};
function nested() {
  let condition: RuleCondition = capture;
  for (let depth = 5; depth >= 0; depth--)
    condition = {
      id: `r${depth}`,
      kind: 'related',
      relation: depth % 2 === 0 ? 'descendants' : 'ancestors',
      quantifier: 'any',
      where: condition,
    };
  return definition(condition, {
    id: 'edit',
    kind: 'replace',
    conditionId: 'capture',
    value: 'new',
  });
}
const facts = Array.from({ length: 32 }, (_, n) =>
  fact(String(n), {
    ...(n > 0 && { parentId: String(n - 1) }),
    comments: [{ id: `comment-${n}`, text: 'old old' }],
  }),
);
const options = { statuses: exampleRuleStatuses, today: '2026-12-10' };
it('bounds nested matches by occurrence and preserves both spans on every matching comment', () => {
  const rule = nested();
  expect(validateRule(rule)).toEqual([]);
  const actual = text.textHits;
  let calls = 0;
  const measured = vi.spyOn(text, 'textHits').mockImplementation((p, f) => {
    if (++calls > 32)
      throw Error('Repeated predicate evaluation exceeded the 32 available occurrences');
    return actual(p, f);
  });
  try {
    const world = createRuleWorld(facts, options.today);
    const result = evaluateRule(rule, world, '0', true);
    expect(result.skipped).toEqual([]);
    const owners = facts.slice(0, -1).map((f) => f.id);
    expect(new Set(result.intents.map((i) => i.targetId))).toEqual(new Set(owners));
    expect(result.intents).toHaveLength(owners.length);
    expect(result.evidence).toHaveLength(owners.length * 2);
    for (const id of owners) {
      expect(result.evidence.filter((e) => e.targetId === id)).toMatchObject([
        { conditionId: 'capture', commentId: `comment-${id}`, from: 0, to: 3 },
        { conditionId: 'capture', commentId: `comment-${id}`, from: 4, to: 7 },
      ]);
      expect(result.intents.find((i) => i.targetId === id)).toMatchObject({
        field: 'comment',
        commentId: `comment-${id}`,
        after: 'new new',
      });
    }
  } finally {
    measured.mockRestore();
  }
});
it('routes nested previews to cancellable background work', async () => {
  const signal = new AbortController().signal;
  await previewRule(
    nested(),
    {
      ...options,
      compute: async (mode, input, background, active) => {
        expect([mode, background, active]).toEqual(['preview', true, signal]);
        return runRuleWork(mode, input);
      },
    },
    signal,
  );
});
it('isolates a failed nested worker and still plans the independent rule inline', async () => {
  const complex = nested(),
    simple = {
      ...definition({ id: 's', kind: 'predicate', field: 'kind', op: 'equals', value: 'root' }),
      id: 'simple',
    };
  const signal = new AbortController().signal,
    failed = new Map<string, string>();
  const result = await planWithRecovery(
    { ...options, facts, subjects: ['0'], rules: [complex, simple], runningCount: 0 },
    {
      full: false,
      signal,
      failed,
      compute: async (mode, input, background, active) => {
        expect(active).toBe(signal);
        if (input.rules.some((r) => r.id === complex.id)) {
          expect(background).toBe(true);
          throw Error('Native worker deadline');
        }
        expect(background).toBe(false);
        return runRuleWork(mode, input);
      },
    },
  );
  expect([...failed]).toEqual([[complex.id, 'Native worker deadline']]);
  expect(result.intents).toMatchObject([{ ruleId: simple.id, targetId: '0', field: 'tags' }]);
});
