import { prefixedTag, sameTag, tagHasPrefix } from '../markdown/tagSyntax';
import { shiftLocalDate } from '../tasks/domain/localDateMath';
import { ruleStatus, type RuleFact, type RuleWorld } from './ruleFacts';
import { blockage, related, resolveRuleDate } from './ruleRelations';
import type { RuleCondition, RuleEvidence, RulePredicate } from './ruleSchema';
import { textHits, type TextHit, type TextTest } from './ruleText';

export interface Match {
  readonly value: boolean | null;
  readonly evidence: readonly RuleEvidence[];
  readonly hits: readonly TextHit[];
}
function empty(value: boolean | null): Match {
  return { value, evidence: [], hits: [] };
}
function negate(value: boolean | null): boolean | null {
  return value === null ? value : !value;
}
function collective(mode: 'all' | 'any' | 'none', values: readonly Match[]): Match {
  if (mode === 'none') return empty(negate(collective('any', values).value));
  const any = mode === 'any',
    decisive = values.some((v) => v.value === any);
  let value: boolean | null = !any && values.length > 0;
  if (decisive) value = any;
  else if (values.some((v) => v.value === null)) value = null;
  if (value !== true) return empty(value);
  return positiveMatch(values);
}
function positiveMatch(values: readonly Match[]): Match {
  if (values.length === 1) return values[0] ?? empty(true);
  const evidence = new Set<RuleEvidence>(),
    hits = new Set<TextHit>();
  for (const match of values) {
    for (const item of match.evidence) evidence.add(item);
    for (const hit of match.hits) hits.add(hit);
  }
  return { value: true, evidence: [...evidence], hits: [...hits] };
}
function matchText(p: TextTest, f: RuleFact): Match {
  const hits = textHits(p, f);
  const evidence = hits.flatMap((hit) => {
    const base = {
      conditionId: p.id,
      targetId: f.id,
      field: p.field,
      ...(hit.commentId !== undefined && { commentId: hit.commentId }),
    };
    return hit.spans.length > 0 ? hit.spans.map(({ from, to }) => ({ ...base, from, to })) : [base];
  });
  return { value: hits.length > 0, evidence, hits };
}
function ordered(
  actual: string | number | undefined,
  p: Extract<RulePredicate, { field: 'time' | 'duration' | 'commentCount' | 'childCount' }>,
): boolean {
  if (p.op === 'present') return actual !== undefined;
  if (p.op === 'empty') return actual === undefined;
  if (actual === undefined) return false;
  switch (p.op) {
    case 'less':
      return actual < p.value;
    case 'greater':
      return actual > p.value;
    case 'equals':
      return actual === p.value;
  }
}
function withinNext(current: string, w: RuleWorld, offset: number): boolean {
  const last = shiftLocalDate(w.today, offset);
  return current >= w.today && (last === undefined || current <= last);
}
function compareDate(
  p: Extract<
    RulePredicate,
    { field: 'start' | 'due' | 'scheduled' | 'created' | 'completion' | 'cancelled' }
  >,
  f: RuleFact,
  w: RuleWorld,
): boolean | null {
  const current = f[p.field];
  if (p.op === 'empty') return current === undefined;
  if (p.op === 'present') return Boolean(current);
  if (current === undefined) return false;
  if (p.op === 'withinNext') return withinNext(current, w, p.value);
  const comparison = resolveRuleDate(p.value, w, f);
  if (comparison === undefined) return null;
  switch (p.op) {
    case 'before':
      return current < comparison;
    case 'on':
      return current === comparison;
    case 'after':
      return current > comparison;
  }
}
function equal<T>(
  value: T | undefined,
  p: { op: 'equals' | 'notEquals'; value: T },
): boolean | null {
  if (value === undefined) return null;
  return (value === p.value) === (p.op === 'equals');
}
function tagTest(p: Extract<RulePredicate, { field: 'tags' }>, f: RuleFact): boolean {
  const tag = prefixedTag(p.value);
  if (p.op === 'subtree') return f.tags.some((t) => tagHasPrefix(t, tag));
  return f.tags.some((t) => sameTag(t, tag)) === (p.op === 'has');
}
type EnumPredicate = Extract<
  RulePredicate,
  { field: 'status' | 'category' | 'priority' | 'onCompletion' | 'kind' | 'blocking' | 'running' }
>;
function compareBlockage(
  w: RuleWorld,
  f: RuleFact,
  p: Extract<EnumPredicate, { field: 'blocking' }>,
): boolean | null {
  const state = blockage(w, f);
  return state === 'unresolved' && p.value !== 'unresolved' ? null : equal(state, p);
}
function nodeKind(f: RuleFact): 'root' | 'subtask' {
  return f.parentId === undefined ? 'root' : 'subtask';
}
function enumTest(p: EnumPredicate, f: RuleFact, w: RuleWorld): boolean | null {
  switch (p.field) {
    case 'status':
      return equal(ruleStatus(w, f.status)?.symbol, p);
    case 'category':
      return equal(ruleStatus(w, f.status)?.type, p);
    case 'kind':
      return equal(nodeKind(f), p);
    case 'priority':
    case 'onCompletion':
    case 'running':
      return equal<string | boolean>(f[p.field], p);
    case 'blocking':
      return compareBlockage(w, f, p);
  }
}
function isText(p: RulePredicate): p is TextTest {
  return (
    p.field === 'title' ||
    p.field === 'description' ||
    p.field === 'comment' ||
    p.field === 'recurrence' ||
    p.field === 'filePath'
  );
}
type Remaining = Exclude<RulePredicate, TextTest | EnumPredicate>;
function isDayPredicate(
  p: Remaining,
): p is Extract<
  Remaining,
  { field: 'start' | 'due' | 'scheduled' | 'created' | 'completion' | 'cancelled' }
> {
  return ['start', 'due', 'scheduled', 'created', 'completion', 'cancelled'].includes(p.field);
}
function underFolder(f: RuleFact, value: string): boolean | null {
  if (f.linkResolutionPending === true) return null;
  const folder = `${value.replace(/\/$/u, '')}/`;
  return f.linkedNotes.some((path) => path.startsWith(folder));
}
function scalar(p: Remaining, f: RuleFact, w: RuleWorld): boolean | null {
  if (isDayPredicate(p)) return compareDate(p, f, w);
  switch (p.field) {
    case 'tags':
      return tagTest(p, f);
    case 'linkedNote':
      return underFolder(f, p.value);
    case 'childCount':
      return ordered(w.children.get(f.id)?.length ?? 0, p);
    case 'commentCount':
      return ordered(f.comments.length, p);
    case 'duration':
    case 'time':
      return ordered(f[p.field], p);
  }
}
function isEnum(p: Exclude<RulePredicate, TextTest>): p is EnumPredicate {
  return ['status', 'category', 'priority', 'onCompletion', 'kind', 'blocking', 'running'].includes(
    p.field,
  );
}
function predicate(p: RulePredicate, f: RuleFact, w: RuleWorld): Match {
  if (isText(p)) return matchText(p, f);
  const value = isEnum(p) ? enumTest(p, f, w) : scalar(p, f, w);
  if (value !== true) return empty(value);
  return { value, evidence: [{ conditionId: p.id, targetId: f.id, field: p.field }], hits: [] };
}
/** Evaluations in one immutable world share matches reached by multiple relation paths. */
export type RelatedMatches = Map<RuleCondition, Map<RuleFact, Match>>;
function relatedMatch(
  node: RuleCondition,
  f: RuleFact,
  w: RuleWorld,
  cache: RelatedMatches,
): Match {
  let matches = cache.get(node);
  if (matches === undefined) {
    matches = new Map();
    cache.set(node, matches);
  }
  const previous = matches.get(f);
  if (previous !== undefined) return previous;
  const result = matchCondition(node, f, w, cache);
  matches.set(f, result);
  return result;
}
export function matchCondition(
  node: RuleCondition,
  f: RuleFact,
  w: RuleWorld,
  cache?: RelatedMatches,
): Match {
  if (node.kind === 'predicate') return predicate(node, f, w);
  if (node.kind === 'group')
    return collective(
      node.match,
      node.children.map((c) => matchCondition(c, f, w, cache)),
    );
  const relations = related(w, f, node.relation);
  const inner = node.where,
    shared = cache ?? new Map<RuleCondition, Map<RuleFact, Match>>();
  const results = relations.nodes.map((item) =>
    inner !== undefined ? relatedMatch(inner, item, w, shared) : empty(true),
  );
  if (relations.unknown) results.push(empty(null));
  return collective(node.quantifier, results);
}
