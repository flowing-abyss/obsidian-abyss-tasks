import {
  ruleCatalog,
  type RuleAction,
  type RuleDefinition,
  type RuleField,
  type RulePredicate,
  type RuleStatusCatalog,
} from './ruleSchema';

type WithoutIdentity<T> = T extends unknown ? Omit<T, 'id' | 'kind'> : never;
type PredicateInput = WithoutIdentity<RulePredicate>;
function selectedStatus(statuses: RuleStatusCatalog): string {
  return (
    (statuses.find((s) => s.defaultForType === true && s.type === 'todo') ?? statuses[0])?.symbol ??
    ''
  );
}
function initialText<F extends 'title' | 'description' | 'comment' | 'recurrence' | 'filePath'>(
  field: F,
): { field: F; op: 'contains'; value: string } {
  return { field, op: 'contains', value: '' };
}
const predicates: Record<RuleField, (statuses: RuleStatusCatalog) => PredicateInput> = {
  title: () => initialText('title'),
  description: () => initialText('description'),
  comment: () => initialText('comment'),
  recurrence: () => initialText('recurrence'),
  filePath: () => initialText('filePath'),
  status: (statuses) => ({ field: 'status', op: 'equals', value: selectedStatus(statuses) }),
  category: () => ({ field: 'category', op: 'equals', value: ruleCatalog.categories[0] }),
  priority: () => ({ field: 'priority', op: 'equals', value: 'D' }),
  onCompletion: () => ({ field: 'onCompletion', op: 'equals', value: 'keep' }),
  tags: () => ({ field: 'tags', op: 'has', value: '' }),
  kind: () => ({ field: 'kind', op: 'equals', value: 'root' }),
  blocking: () => ({ field: 'blocking', op: 'equals', value: 'blocked' }),
  linkedNote: () => ({ field: 'linkedNote', op: 'underFolder', value: '' }),
  running: () => ({ field: 'running', op: 'equals', value: true }),
  childCount: () => ({ field: 'childCount', op: 'greater', value: 0 }),
  commentCount: () => ({ field: 'commentCount', op: 'greater', value: 0 }),
  time: () => ({ field: 'time', op: 'present' }),
  duration: () => ({ field: 'duration', op: 'present' }),
  start: () => ({ field: 'start', op: 'empty' }),
  scheduled: () => ({ field: 'scheduled', op: 'empty' }),
  due: () => ({ field: 'due', op: 'empty' }),
  created: () => ({ field: 'created', op: 'present' }),
  completion: () => ({ field: 'completion', op: 'present' }),
  cancelled: () => ({ field: 'cancelled', op: 'present' }),
};
export function newRulePredicate(
  id: string,
  field: RuleField,
  statuses: RuleStatusCatalog,
): RulePredicate {
  return { id, kind: 'predicate', ...predicates[field](statuses) };
}
type ActionKind = keyof typeof ruleCatalog.actions;
const actions: Record<ActionKind, (statuses: RuleStatusCatalog) => ActionInput> = {
  setPriority: () => ({ kind: 'setPriority', value: 'B' }),
  setTime: () => ({ kind: 'setTime', value: '09:00' }),
  setDuration: () => ({ kind: 'setDuration', value: 30 }),
  clear: () => ({ kind: 'clear', field: 'due' }),
  setDate: () => ({ kind: 'setDate', field: 'due', mode: 'set', source: { source: 'today' } }),
  setStatus: (statuses) => ({ kind: 'setStatus', value: selectedStatus(statuses), target: 'self' }),
  setText: () => ({ kind: 'setText', field: 'title', value: '' }),
  replace: () => ({ kind: 'replace', conditionId: '', value: '' }),
  addTag: () => ({ kind: 'addTag', value: '' }),
  removeTag: () => ({ kind: 'removeTag', value: '' }),
  copyParentTags: () => ({ kind: 'copyParentTags' }),
  startTimer: () => ({ kind: 'startTimer' }),
  stopTimer: () => ({ kind: 'stopTimer' }),
  archive: () => ({ kind: 'archive' }),
};
type ActionInput<T = RuleAction> = T extends RuleAction ? Omit<T, 'id'> : never;
export function newRuleAction(
  id: string,
  kind: ActionKind,
  statuses: RuleStatusCatalog,
): RuleAction {
  return { id, ...actions[kind](statuses) };
}

export function emptyRule(id: string): RuleDefinition {
  return {
    id,
    name: 'New rule',
    when: { id: 'when', kind: 'group', match: 'all', children: [] },
    then: [],
  };
}
