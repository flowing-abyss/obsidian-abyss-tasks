import { evaluateRule } from './ruleEvaluation';
import { createRuleWorld, type RuleFact, type RuleWorld } from './ruleFacts';
import type { RelatedMatches } from './ruleMatching';
import type { RuleDefinition, RuleIntent, RuleStatusCatalog } from './ruleSchema';
import { applyRuleIntents } from './ruleSimulation';

export interface RulePlanInput {
  readonly previewNotes?: readonly string[];
  readonly facts: readonly RuleFact[];
  readonly subjects: readonly string[];
  readonly statuses: RuleStatusCatalog;
  readonly today: string;
  readonly rules: readonly RuleDefinition[];
  readonly runningCount: number;
}

export interface RulePlan {
  readonly intents: readonly RuleIntent[];
  readonly issues: ReadonlyArray<{ ruleId: string; message: string }>;
}

type Changes = ReadonlyArray<{ key: string; before: string; after: string }>;
function cell(intent: RuleIntent): string {
  return JSON.stringify([
    intent.targetId,
    intent.field,
    intent.field === 'comment' ? intent.commentId : '',
  ]);
}

function changes(intent: RuleIntent): Changes {
  const key = cell(intent);
  if (intent.field !== 'tags')
    return [{ key, before: JSON.stringify(intent.before), after: JSON.stringify(intent.after) }];
  const previous = new Set(intent.before.map((tag) => tag.toLowerCase()));
  const next = new Set(intent.after.map((tag) => tag.toLowerCase()));
  return [...new Set([...previous, ...next])]
    .filter((tag) => previous.has(tag) !== next.has(tag))
    .map((tag) => ({
      key: key + tag,
      before: String(previous.has(tag)),
      after: String(next.has(tag)),
    }));
}

function independentTags(
  current: readonly string[],
  intent: Extract<RuleIntent, { field: 'tags' }>,
): readonly string[] {
  const previous = new Set(intent.before.map((tag) => tag.toLowerCase()));
  const next = new Set(intent.after.map((tag) => tag.toLowerCase()));
  const tags = new Map(
    current
      .filter((tag) => !previous.has(tag.toLowerCase()) || next.has(tag.toLowerCase()))
      .map((tag) => [tag.toLowerCase(), tag]),
  );
  for (const tag of intent.after)
    if (!previous.has(tag.toLowerCase())) tags.set(tag.toLowerCase(), tag);
  return [...tags.values()];
}

function simulate(
  world: RuleWorld,
  intents: readonly RuleIntent[],
  externalRunning: number,
): RuleWorld {
  const tags = new Map<string, readonly string[]>();
  const merged = intents.map((intent) => {
    if (intent.field !== 'tags') return intent;
    const current = tags.get(intent.targetId) ?? world.facts.get(intent.targetId)?.tags ?? [];
    const after = independentTags(current, intent);
    tags.set(intent.targetId, after);
    return { ...intent, after };
  });
  const next = applyRuleIntents(world, merged);
  return { ...next, runningCount: next.runningCount + externalRunning };
}

function orderedSubjects(world: RuleWorld, ids: readonly string[]): string[] {
  const facts = ids
    .map((id) => world.facts.get(id))
    .filter((fact): fact is RuleFact => fact !== undefined);
  facts.sort((a, b) => {
    const byPath = a.filePath.localeCompare(b.filePath);
    if (byPath !== 0) return byPath;
    return a.line === b.line ? a.id.localeCompare(b.id) : a.line - b.line;
  });
  return facts.map((f) => f.id);
}

/** Ordered actions can read intermediate values. Commit their final value for each field. */
function netChanges(intents: readonly RuleIntent[]): RuleIntent[] {
  const cells = new Map<string, RuleIntent>();
  for (const intent of intents) {
    const key = cell(intent);
    const previous = cells.get(key);
    cells.set(
      key,
      previous === undefined
        ? intent
        : ({ ...previous, after: intent.after, actionId: intent.actionId } as RuleIntent),
    );
  }
  return [...cells.values()].filter((i) => JSON.stringify(i.before) !== JSON.stringify(i.after));
}

/** Candidate and action order decide which single idle timer may start in this round. */
function admitStarts(): (intent: RuleIntent) => boolean {
  let target: string | undefined;
  return (intent) => {
    if (intent.field !== 'running' || !intent.after) return true;
    target ??= intent.targetId;
    return target === intent.targetId;
  };
}

function* candidateIntents(
  world: RuleWorld,
  subjects: readonly string[],
  rules: readonly RuleDefinition[],
  issues: Map<string, string>,
): Iterable<RuleIntent> {
  const relatedMatches: RelatedMatches = new Map();
  for (const id of subjects) {
    for (const rule of rules) {
      const result = evaluateRule(rule, world, id, { relatedMatches });
      const skipped = result.skipped[0];
      if (skipped !== undefined && !issues.has(rule.id)) issues.set(rule.id, skipped.message);
      yield* netChanges(result.intents);
    }
  }
}

function proposals(
  world: RuleWorld,
  subjects: readonly string[],
  rules: readonly RuleDefinition[],
  issues: Map<string, string>,
): RuleIntent[] {
  const admit = admitStarts(),
    intents: RuleIntent[] = [];
  for (const intent of candidateIntents(world, subjects, rules, issues))
    if (admit(intent)) intents.push(intent);
  return intents;
}

interface CellHistory {
  readonly seen: Set<string>;
  current: string;
}

function conflicts(prior: string | undefined, trace: CellHistory, after: string): boolean {
  return (
    (prior !== undefined && prior !== after) || (trace.current !== after && trace.seen.has(after))
  );
}

/** Repeated values in a projected cell, or two simultaneous requirements, cannot be enforced. */
function inspectRound(
  intents: readonly RuleIntent[],
  history: Map<string, CellHistory>,
  held: Set<string>,
  issues: Map<string, string>,
): void {
  const wanted = new Map<string, string>();
  for (const intent of intents)
    for (const change of changes(intent)) {
      const prior = wanted.get(change.key);
      let trace = history.get(change.key);
      if (trace === undefined) {
        trace = { seen: new Set([change.before]), current: change.before };
        history.set(change.key, trace);
      }
      if (conflicts(prior, trace, change.after)) {
        held.add(change.key);
        issues.set(intent.ruleId, `Rules require conflicting values for ${intent.field}.`);
      }
      trace.current = change.after;
      trace.seen.add(change.after);
      wanted.set(change.key, change.after);
    }
}

function holdUnstable(
  intents: readonly RuleIntent[],
  held: Set<string>,
  issues: Map<string, string>,
): void {
  for (const outstanding of intents) {
    for (const change of changes(outstanding)) held.add(change.key);
    issues.set(outstanding.ruleId, 'The rule did not reach a stable value.');
  }
}

/** Return the first safe writes only. Native acceptance supplies the next actual state. */
export function reconcileRules(input: RulePlanInput): RulePlan {
  const initial = createRuleWorld(input.facts, input.today, input.statuses);
  const externalRunning = input.runningCount - initial.runningCount;
  let world = { ...initial, runningCount: input.runningCount };
  const subjects = orderedSubjects(world, input.subjects),
    issues = new Map<string, string>(),
    held = new Set<string>(),
    history = new Map<string, CellHistory>();
  const first = proposals(world, subjects, input.rules, issues);
  let intents = first;
  const allowed = (intent: RuleIntent): boolean =>
    changes(intent).every((change) => !held.has(change.key));
  for (let round = 0; round < 12 && intents.length > 0; round++) {
    inspectRound(intents, history, held, issues);
    const safe = intents.filter(allowed);
    if (safe.length === 0) break;
    world = simulate(world, safe, externalRunning);
    intents = proposals(world, subjects, input.rules, new Map<string, string>());
    if (round === 11) holdUnstable(intents, held, issues);
  }
  return {
    intents: first.filter(allowed),
    issues: [...issues].map(([ruleId, message]) => ({ ruleId, message })),
  };
}
