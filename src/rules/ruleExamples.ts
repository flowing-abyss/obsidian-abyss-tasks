import type { RuleAction, RuleCondition, RuleDefinition, RulePredicate } from './ruleSchema';

type WithoutId<T> = T extends unknown ? Omit<T, 'id' | 'kind'> : never;
function p(field: WithoutId<RulePredicate>, id?: string): RulePredicate {
  return { kind: 'predicate', id: id ?? field.field, ...field };
}
const active: RuleCondition = {
  id: 'active',
  kind: 'group',
  match: 'any',
  children: [
    p({ field: 'category', op: 'equals', value: 'todo' }, 'todo'),
    p({ field: 'category', op: 'equals', value: 'in-progress' }, 'progress'),
  ],
};
const done = p({ field: 'category', op: 'equals', value: 'done' });
function tag(value: string): RuleAction {
  return { id: 'tag', kind: 'addTag', value };
}
function date(field: 'due' | 'start' | 'scheduled', mode: 'set' | 'fill', offset = 0): RuleAction {
  return { kind: 'setDate', id: 'date', field, mode, source: { source: 'today', offset } };
}
function example(
  number: number,
  name: string,
  children: readonly RuleCondition[],
  then: readonly RuleAction[],
): RuleDefinition {
  return {
    id: `example-${number}`,
    name,
    when: { id: 'when', kind: 'group', match: 'all', children },
    then,
  };
}
/** Editable examples use the synthetic Waiting (?) and Review (r) symbols. Never installed by default. */
export const ruleExamples: readonly RuleDefinition[] = [
  example(
    1,
    'Reading tasks',
    [p({ field: 'title', op: 'contains', value: 'прочитать' })],
    [tag('#category/reading')],
  ),
  example(
    2,
    'Work due in three days',
    [p({ field: 'tags', op: 'has', value: '#context/work' }), p({ field: 'due', op: 'empty' })],
    [date('due', 'fill', 3)],
  ),
  example(
    3,
    'Track work in progress',
    [p({ field: 'status', op: 'equals', value: '/' })],
    [{ kind: 'startTimer', id: 'timer' }, date('start', 'fill')],
  ),
  example(
    4,
    'Review waiting tasks',
    [p({ field: 'status', op: 'equals', value: '?' })],
    [{ kind: 'stopTimer', id: 'timer' }, date('scheduled', 'fill', 3)],
  ),
  example(
    5,
    'Complete descendants',
    [
      done,
      {
        id: 'children',
        kind: 'related',
        relation: 'descendants',
        quantifier: 'any',
        where: active,
      },
    ],
    [{ id: 'status', kind: 'setStatus', target: 'descendants', value: { defaultFor: 'done' } }],
  ),
  example(
    6,
    'Urgent tasks',
    [active, p({ field: 'due', op: 'withinNext', value: 2 })],
    [{ id: 'priority', kind: 'setPriority', value: 'B' }, tag('#urgent')],
  ),
  example(
    7,
    'Ready for next action',
    [{ id: 'blockers', kind: 'related', relation: 'blockers', quantifier: 'all', where: done }],
    [tag('#type/next'), date('scheduled', 'fill')],
  ),
  example(
    8,
    'Research notes',
    [p({ field: 'linkedNote', op: 'underFolder', value: 'Research/' })],
    [tag('#category/research')],
  ),
  example(
    9,
    'Inherit parent tags',
    [{ id: 'parent', kind: 'related', relation: 'parent', quantifier: 'any' }],
    [{ id: 'inherit', kind: 'copyParentTags' }],
  ),
  example(
    10,
    'Ready for review',
    [
      active,
      { id: 'children', kind: 'related', relation: 'children', quantifier: 'all', where: done },
    ],
    [{ kind: 'setStatus', id: 'review', target: 'self', value: 'r' }],
  ),
  example(
    11,
    'Correct a title',
    [p({ field: 'title', op: 'regex', value: 'TODO: (\\w+)' }, 'capture')],
    [{ kind: 'replace', id: 'correction', conditionId: 'capture', value: 'Done: $1' }],
  ),
  example(
    12,
    'Catch up scheduled tasks',
    [active, p({ field: 'scheduled', op: 'before', value: { source: 'today' } })],
    [date('scheduled', 'set')],
  ),
  example(
    13,
    'Archive tagged completions',
    [
      p({ field: 'kind', op: 'equals', value: 'root' }),
      done,
      p({ field: 'tags', op: 'has', value: '#archive' }),
    ],
    [{ kind: 'archive', id: 'archive' }],
  ),
  example(
    14,
    'Start after prerequisites',
    [p({ field: 'blocking', op: 'equals', value: 'blocked' })],
    [
      {
        id: 'start',
        kind: 'setDate',
        field: 'start',
        mode: 'set',
        source: { source: 'latestBlockerDue', offset: 1 },
      },
    ],
  ),
];
