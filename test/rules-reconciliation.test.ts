import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { RuleFact } from '../src/rules/ruleFacts';
import { reconcileRules, type RulePlanInput } from '../src/rules/ruleReconciliation';
import { exampleRuleStatuses, type RuleAction, type RuleDefinition } from '../src/rules/ruleSchema';

const task: RuleFact = {
  id: 'a',
  filePath: 'Task.md',
  line: 0,
  title: 'Read',
  priority: 'D',
  status: ' ',
  tags: [],
  dependsOn: [],
  linkedNotes: [],
  running: false,
  comments: [],
  onCompletion: 'keep',
};
const rule = (id: string, actions: readonly RuleAction[]): RuleDefinition => ({
  id,
  name: id,
  when: {
    kind: 'group',
    id: 'w',
    match: 'all',
    children: [{ kind: 'predicate', id: 't', field: 'title', op: 'equals', value: 'Read' }],
  },
  then: actions,
});
const input = (
  rules: readonly RuleDefinition[],
  facts: readonly RuleFact[] = [task],
): RulePlanInput => ({
  rules,
  facts,
  subjects: facts.map((f) => f.id),
  today: '2026-12-10',
  statuses: exampleRuleStatuses,
});

describe('reconciling enabled rules', () => {
  it('holds a two-rule oscillation before the first write, even if one requirement is already satisfied', () => {
    const high = rule('high', [{ kind: 'setPriority', id: 'p', value: 'A' }]);
    const low = rule('none', [{ kind: 'setPriority', id: 'p', value: 'D' }]);
    const independent = rule('read', [{ kind: 'addTag', id: 'tag', value: '#books' }]);
    const result = reconcileRules(input([high, low, independent]));
    expect(result.intents.map((i) => i.field)).toEqual(['tags']);
    expect(result.issues.some((i) => i.message.includes('priority'))).toBe(true);
  });
  it('allows independent tag requirements and starts every matching task’s own timer', () => {
    const rules = [
      rule('books', [{ kind: 'addTag', id: 't', value: '#books' }]),
      rule('review', [{ kind: 'addTag', id: 't', value: '#review' }]),
      rule('timer', [{ kind: 'startTimer', id: 'timer' }]),
    ];
    const items = [
      { ...task, id: 'z', line: 9, status: '/' },
      { ...task, id: 'a', line: 0, status: '/' },
    ];
    const result = reconcileRules(input(rules, items));
    expect(result.intents.filter((i) => i.field === 'running').map((i) => i.targetId)).toEqual([
      'a',
      'z',
    ]);
    expect(result.intents.filter((i) => i.field === 'tags')).toHaveLength(4);
    expect(result.issues).toEqual([]);
  });
  it('keeps completed and already running targets untouched while other tasks start', () => {
    const timer = rule('work', [{ kind: 'startTimer', id: 'start' }]);
    const done = { ...task, id: 'done', status: 'x' };
    const open = { ...task, id: 'open', line: 1 };
    const planned = reconcileRules(input([timer], [open, done]));
    expect(planned.intents).toMatchObject([{ targetId: 'open', field: 'running', after: true }]);
    const occupied = input([timer], [open, { ...done, running: true }]);
    expect(reconcileRules(occupied).intents).toMatchObject([
      { targetId: 'open', field: 'running', after: true },
    ]);
  });
  it('applies the final desired value of ordered actions to the same field only once', () => {
    const ordered = rule('order', [
      { kind: 'setPriority', id: 'mid', value: 'B' },
      { kind: 'setPriority', id: 'final', value: 'A' },
    ]);
    const first = reconcileRules(input([ordered]));
    expect(first.intents.map((i) => [i.before, i.after])).toEqual([['D', 'A']]);
    expect(reconcileRules(input([ordered], [{ ...task, priority: 'A' }])).intents).toEqual([]);
  });
  it('detects opposite set membership even if one rule initially emits no write', () => {
    expect(
      reconcileRules(
        input([
          rule('add', [{ id: 'one', kind: 'addTag', value: '#books' }]),
          rule('remove', [{ id: 'two', kind: 'removeTag', value: '#books' }]),
        ]),
      ).intents,
    ).toEqual([]);
  });
  it('uses the captured date and returns stable first-pass intents under permutations of independent rules', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: 0, max: 10 }), { minLength: 1, maxLength: 5 }),
        (ids) => {
          const rules = ids.map((n) =>
            rule(`r${n}`, [{ id: 'append', kind: 'addTag', value: `#book${n}` }]),
          );
          const a = reconcileRules(input(rules)),
            b = reconcileRules(input([...rules].reverse()));
          expect(a.intents.map((i) => i.ruleId).sort((a, b) => a.localeCompare(b))).toEqual(
            b.intents.map((i) => i.ruleId).sort((a, b) => a.localeCompare(b)),
          );
          expect(a.intents).toHaveLength(ids.length);
        },
      ),
      { numRuns: 25 },
    );
  });
});
