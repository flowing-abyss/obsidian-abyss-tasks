import { newRulePredicate } from '../../rules/ruleDraft';
import {
  ruleCatalog,
  type RuleCondition,
  type RuleField,
  type RuleGroup,
  type RulePredicate,
  type RuleStatusCatalog,
} from '../../rules/ruleSchema';

export function changeCondition(
  node: RuleCondition,
  id: string,
  change: (node: RuleCondition) => RuleCondition | undefined,
): RuleCondition | undefined {
  if (node.id === id) return change(node);
  if (node.kind === 'group')
    return {
      ...node,
      children: node.children.flatMap((n) => changeCondition(n, id, change) ?? []),
    };
  if (node.kind === 'related' && node.where !== undefined) {
    const where = changeCondition(node.where, id, change);
    if (where !== undefined) return { ...node, where };
    const next = { ...node };
    delete next.where;
    return next;
  }
  return node;
}
export function textConditions(node: RuleCondition): RulePredicate[] {
  if (node.kind === 'group')
    return node.match === 'none' ? [] : node.children.flatMap(textConditions);
  if (node.kind === 'related')
    return node.quantifier === 'none' || node.where === undefined ? [] : textConditions(node.where);
  return ['title', 'description', 'comment'].includes(node.field) &&
    ['contains', 'equals', 'regex'].includes(node.op)
    ? [node]
    : [];
}
export function group(id: string): RuleGroup {
  return { id, kind: 'group', match: 'all', children: [] };
}
export function operatorValue(
  node: RulePredicate,
  op: string,
  statuses: RuleStatusCatalog,
): RulePredicate {
  const base = { id: node.id, kind: 'predicate', field: node.field, op };
  if (op === 'present' || op === 'empty') return base as RulePredicate;
  return { ...base, value: defaultValue(node, op, statuses) } as RulePredicate;
}
function defaultValue(p: RulePredicate, op: string, statuses: RuleStatusCatalog): unknown {
  if (op === 'withinNext') return 2;
  if (ruleCatalog.dates.some((d) => d === p.field))
    return typeof p.value === 'object' ? p.value : { source: 'today' };
  if (p.value !== undefined) return p.value;
  if (p.field === 'time') return '09:00';
  if (p.field === 'duration') return 30;
  return newRulePredicate(p.id, p.field, statuses).value ?? '';
}
export const fieldNames = Object.keys(ruleCatalog.fields) as RuleField[];
