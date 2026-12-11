import { newRulePredicate } from '../../rules/ruleDraft';
import {
  ruleCatalog,
  type RuleCondition,
  type RuleGroup,
  type RulePredicate,
  type RuleRelated,
  type RuleStatusCatalog,
  type RuleTextField,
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
type TextMatch = Extract<
  RulePredicate,
  { field: RuleTextField; op: 'contains' | 'equals' | 'regex' }
>;
export interface TextCondition {
  predicate: TextMatch;
  relations: readonly RuleRelated[];
}
export function isTextMatch(node: RulePredicate): node is TextMatch {
  return (
    (node.field === 'title' || node.field === 'description' || node.field === 'comment') &&
    (node.op === 'contains' || node.op === 'equals' || node.op === 'regex')
  );
}
export function textConditions(
  node: RuleCondition,
  relations: readonly RuleRelated[] = [],
): TextCondition[] {
  if (node.kind === 'group')
    return node.match === 'none' ? [] : node.children.flatMap((c) => textConditions(c, relations));
  if (node.kind === 'related')
    return node.quantifier === 'none' || node.where === undefined
      ? []
      : textConditions(node.where, [...relations, node]);
  return isTextMatch(node) ? [{ predicate: node, relations }] : [];
}
function children(c: RuleCondition): readonly RuleCondition[] {
  if (c.kind === 'group') return c.children;
  return c.kind === 'related' && c.where !== undefined ? [c.where] : [];
}
export function nodeCount(c: RuleCondition): number {
  return children(c).reduce((sum, child) => sum + nodeCount(child), 1);
}
function height(c: RuleCondition): number {
  return 1 + Math.max(0, ...children(c).map(height));
}
function needsGroup(when: RuleGroup): boolean {
  return when.match !== 'all' && when.children.length > 0;
}
export function textMatchCapacity(when: RuleGroup): number {
  const wrap = needsGroup(when);
  if (wrap && height(when) >= ruleCatalog.limits.depth) return 0;
  return ruleCatalog.limits.nodes - nodeCount(when) - Number(wrap);
}
/** Keep an existing Any or None intact when requiring a new replacement match. */
export function requireTextMatch(
  when: RuleGroup,
  condition: RuleCondition,
  id: () => string,
): RuleGroup {
  return needsGroup(when)
    ? { ...group(id()), children: [when, condition] }
    : { ...when, match: 'all', children: [...when.children, condition] };
}
export function group(id: string): RuleGroup {
  return { id, kind: 'group', match: 'all', children: [] };
}
export function operatorValue(
  node: RulePredicate,
  op: string,
  statuses: RuleStatusCatalog,
): RulePredicate {
  if (node.op === op) return node;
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
