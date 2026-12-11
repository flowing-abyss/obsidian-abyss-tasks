import { prefixedTag, sameTag } from '../markdown/tagSyntax';
import { isTrackingComplete } from '../tasks/domain/timeTracking';
import { ruleStatus, type RuleFact, type RuleWorld } from './ruleFacts';
import { matchCondition, type Match, type RelatedMatches } from './ruleMatching';
import { blocksCompletion, related, resolveRuleDate } from './ruleRelations';
import type {
  RuleAction,
  RuleDefinition,
  RuleEvaluation,
  RuleIntent,
  RuleIssue,
  RuleStatus,
  RuleSubstitution,
} from './ruleSchema';
import { factAfterIntent } from './ruleSimulation';
import { replacedText, type TextHit } from './ruleText';

type Payload<T> = T extends RuleIntent
  ? Omit<T, 'ruleId' | 'actionId' | 'sourceId' | 'targetId'>
  : never;
type Change = Payload<RuleIntent>;
interface Context {
  readonly preview: boolean;
  readonly rule: RuleDefinition;
  readonly source: RuleFact;
  readonly world: RuleWorld;
  readonly match: Match;
  readonly updated: Map<string, RuleFact>;
  readonly intents: RuleIntent[];
  readonly skipped: RuleIssue[];
  archived: boolean;
}
interface Step {
  readonly ctx: Context;
  readonly id: string;
}
function skip(step: Step, reason: string): void {
  if (step.ctx.skipped.some((s) => s.path === step.id && s.message === reason)) return;
  step.ctx.skipped.push({ path: step.id, message: reason });
}
function same(before: Change['before'], after: Change['after']): boolean {
  if (Array.isArray(before) && Array.isArray(after))
    return before.length === after.length && before.every((v, i) => v === after[i]);
  return before === after;
}
function emit(step: Step, f: RuleFact, change: Change): void {
  if (same(change.before, change.after)) return;
  const { ctx } = step;
  const intent: RuleIntent = {
    ...change,
    ruleId: ctx.rule.id,
    actionId: step.id,
    sourceId: ctx.source.id,
    targetId: f.id,
  };
  ctx.intents.push(intent);
  const after = factAfterIntent(f, intent);
  if (after !== undefined) ctx.updated.set(f.id, after);
  if (intent.field === 'archive') ctx.archived = true;
}
function completionIssue(ctx: Context, target: RuleFact, status: RuleStatus): string | undefined {
  if (status.type === 'done' && target.recurrence !== undefined)
    return 'The task is recurring. Complete it manually to create its next occurrence.';
  if (status.type === 'done' && target.onCompletion === 'delete')
    return 'The task deletes itself on completion. Complete it manually or change its on-completion setting.';
  if (isTrackingComplete(status.type) && blocksCompletion(ctx.world, target, ctx.updated))
    return 'An active dependency blocks completion.';
  return undefined;
}
function setStatus(a: Extract<RuleAction, { kind: 'setStatus' }>, f: RuleFact, step: Step): void {
  const w = step.ctx.world,
    choice = a.value;
  const status =
    typeof choice === 'string'
      ? ruleStatus(w, choice)
      : w.statuses.find((s) => s.type === choice.defaultFor && s.defaultForType === true);
  if (status === undefined) {
    skip(step, 'The selected status is unavailable.');
    return;
  }
  const nodes = a.target === 'self' ? [f] : related(w, f, 'descendants', step.ctx.updated).nodes;
  for (const n of nodes) {
    if (ruleStatus(w, n.status)?.symbol === status.symbol) continue;
    const issue = completionIssue(step.ctx, n, status);
    if (issue !== undefined) {
      skip(step, issue);
      continue;
    }
    emit(step, n, { field: 'status', before: n.status, after: status.symbol });
  }
}
function textChange(
  hit: TextHit,
  template: string,
  preview: boolean,
): { after: string | undefined; textSpans?: readonly RuleSubstitution[] } {
  if (!preview) return { after: replacedText(hit, template) };
  const textSpans: RuleSubstitution[] = [];
  return { after: replacedText(hit, template, textSpans), textSpans };
}
function writeHit(hit: TextHit, template: string, step: Step): void {
  const f = step.ctx.updated.get(hit.targetId) ?? step.ctx.world.facts.get(hit.targetId);
  if (f === undefined) return;
  const { after, ...detail } = textChange(hit, template, step.ctx.preview);
  if (after === undefined) {
    skip(
      step,
      'The replacement has a missing capture, invalid output, empty match or repeated change.',
    );
    return;
  }
  if (hit.field === 'comment') {
    const comment = f.comments.find((c) => c.id === hit.commentId);
    if (comment?.text !== hit.text) {
      skip(step, 'The matching comment changed.');
      return;
    }
    emit(step, f, { ...detail, field: 'comment', commentId: comment.id, before: hit.text, after });
    return;
  }
  if (hit.field !== 'description' && hit.field !== 'title') return;
  if (f[hit.field] !== hit.text) {
    skip(step, 'The matching text changed.');
    return;
  }
  emit(step, f, { ...detail, field: hit.field, before: hit.text, after });
}
function replacement(a: Extract<RuleAction, { kind: 'replace' }>, step: Step): void {
  const seen = new Set<TextHit>();
  for (const hit of step.ctx.match.hits) {
    if (hit.predicate.id !== a.conditionId || seen.has(hit)) continue;
    seen.add(hit);
    writeHit(hit, a.value, step);
  }
}
function writeTags(
  a: Extract<RuleAction, { kind: 'addTag' | 'removeTag' | 'copyParentTags' }>,
  f: RuleFact,
  step: Step,
): void {
  let after = [...f.tags];
  if (a.kind === 'removeTag') {
    const tag = prefixedTag(a.value);
    after = after.filter((t) => !sameTag(t, tag));
  } else {
    const additions =
      a.kind === 'addTag'
        ? [prefixedTag(a.value)]
        : (related(step.ctx.world, f, 'parent', step.ctx.updated).nodes[0]?.tags ?? []);
    for (const tag of additions) if (!after.some((t) => sameTag(t, tag))) after.push(tag);
  }
  emit(step, f, { field: 'tags', before: f.tags, after });
}
function clear(
  field: Extract<RuleAction, { kind: 'clear' }>['field'],
  f: RuleFact,
  step: Step,
): void {
  if (field === 'priority') emit(step, f, { field, before: f.priority, after: 'D' });
  else if (field === 'duration') emit(step, f, { field, before: f.duration ?? null, after: null });
  else emit(step, f, { field, before: f[field] ?? null, after: null });
}
function effect(
  a: Extract<RuleAction, { kind: 'archive' | 'startTimer' | 'stopTimer' }>,
  f: RuleFact,
  step: Step,
): void {
  if (a.kind === 'archive') {
    if (f.parentId !== undefined) {
      skip(step, 'Only root tasks can be archived.');
      return;
    }
    if (f.archiveIssue !== undefined) {
      skip(step, f.archiveIssue);
      return;
    }
    emit(step, f, { field: 'archive', before: false, after: true });
    return;
  }
  if (
    a.kind === 'startTimer' &&
    isTrackingComplete(ruleStatus(step.ctx.world, f.status)?.type ?? 'todo')
  )
    return;
  emit(step, f, { field: 'running', before: f.running, after: a.kind === 'startTimer' });
}
function setDate(a: Extract<RuleAction, { kind: 'setDate' }>, f: RuleFact, step: Step): void {
  if (a.mode === 'fill' && f[a.field] !== undefined) return;
  const day = resolveRuleDate(a.source, step.ctx.world, f, step.ctx.updated);
  if ('message' in day) {
    skip(step, day.message);
    return;
  }
  emit(step, f, { field: a.field, before: f[a.field] ?? null, after: day.value });
}
function planning(
  a: Extract<RuleAction, { kind: 'setDate' | 'setTime' | 'setPriority' | 'setDuration' | 'clear' }>,
  f: RuleFact,
  step: Step,
): void {
  switch (a.kind) {
    case 'clear':
      clear(a.field, f, step);
      return;
    case 'setDate':
      setDate(a, f, step);
      return;
    case 'setPriority':
      emit(step, f, { field: 'priority', before: f.priority, after: a.value });
      return;
    case 'setTime':
      emit(step, f, { field: 'time', before: f.time ?? null, after: a.value });
      return;
    case 'setDuration':
      emit(step, f, { field: 'duration', before: f.duration ?? null, after: a.value });
      return;
  }
}
function isTagAction(
  a: RuleAction,
): a is Extract<RuleAction, { kind: 'addTag' | 'removeTag' | 'copyParentTags' }> {
  return a.kind === 'addTag' || a.kind === 'removeTag' || a.kind === 'copyParentTags';
}
function isEffect(
  a: RuleAction,
): a is Extract<RuleAction, { kind: 'archive' | 'startTimer' | 'stopTimer' }> {
  return a.kind === 'archive' || a.kind === 'startTimer' || a.kind === 'stopTimer';
}
function action(a: RuleAction, f: RuleFact, step: Step): void {
  if (a.kind === 'setStatus') {
    setStatus(a, f, step);
    return;
  }
  if (a.kind === 'replace') {
    replacement(a, step);
    return;
  }
  if (a.kind === 'setText') {
    const change: Change =
      a.field === 'title'
        ? { field: 'title', before: f.title, after: a.value }
        : { field: 'description', before: f.description ?? null, after: a.value };
    emit(step, f, change);
    return;
  }
  if (isTagAction(a)) {
    writeTags(a, f, step);
    return;
  }
  if (isEffect(a)) {
    effect(a, f, step);
    return;
  }
  planning(a, f, step);
}
/** Evaluate a validated rule against accepted facts. A host must route arbitrary regex to its worker. */
export function evaluateRule(
  rule: RuleDefinition,
  world: RuleWorld,
  taskId: string,
  options: boolean | { relatedMatches: RelatedMatches } = false,
): RuleEvaluation {
  const source = world.facts.get(taskId);
  if (source === undefined)
    return {
      matched: 'unknown',
      intents: [],
      evidence: [],
      skipped: [
        {
          path: '',
          message: 'The task is unavailable. Check the source note or refresh the preview.',
        },
      ],
    };
  const match = matchCondition(
    rule.when,
    source,
    world,
    typeof options === 'object' ? options.relatedMatches : undefined,
  );
  const ctx: Context = {
    preview: options === true,
    world,
    rule,
    source,
    match,
    intents: [],
    updated: new Map(),
    skipped: [],
    archived: false,
  };
  if (match.value === true) {
    for (const a of rule.then) {
      if (ctx.archived) break;
      action(a, ctx.updated.get(taskId) ?? source, { ctx, id: a.id });
    }
  }
  return {
    matched: match.value ?? 'unknown',
    evidence: match.evidence,
    intents: ctx.intents,
    skipped: match.unresolved ?? ctx.skipped,
  };
}
