import { evaluateRule } from './ruleEvaluation';
import { createRuleWorld, type RuleFact, type RuleWorld } from './ruleFacts';
import type { RuleLinkResolver } from './ruleLinks';
import type { RelatedMatches } from './ruleMatching';
import type { RuleDefinition, RuleEvaluation, RuleIntent, RuleStatusCatalog } from './ruleSchema';
import { applyRuleIntents } from './ruleSimulation';
import { rulePredicates } from './ruleValidation';

export const maxRuleRounds = 12;
export type LinkQuery = readonly [target: string, from: string];
export type LinkResolution = readonly [target: string, from: string, path: string | null];
export interface RulePlanInput {
  readonly inspectRule?: string;
  readonly resolvedLinks?: readonly LinkResolution[];
  readonly previewNotes?: readonly string[];
  readonly facts: readonly RuleFact[];
  readonly subjects: readonly string[];
  readonly statuses: RuleStatusCatalog;
  readonly today: string;
  readonly rules: readonly RuleDefinition[];
}

interface RuleInspection {
  readonly matches: readonly string[];
  readonly changes: readonly string[];
}
export interface RulePlan {
  readonly inspection?: RuleInspection;
  readonly neededLinks?: readonly LinkQuery[];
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
  resolve?: RuleLinkResolver,
  onChange?: (intent: RuleIntent) => void,
): RuleWorld {
  const tags = new Map<string, readonly string[]>();
  const merged = intents.map((intent) => {
    if (intent.field !== 'tags') return intent;
    const current = tags.get(intent.targetId) ?? world.facts.get(intent.targetId)?.tags ?? [];
    const after = independentTags(current, intent);
    tags.set(intent.targetId, after);
    return { ...intent, after };
  });
  return applyRuleIntents(world, merged, resolve, onChange);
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

interface InspectedMatches {
  readonly ruleId: string;
  readonly ids: string[];
  unknown: number;
}
interface PlanContext {
  readonly subjects: readonly string[];
  readonly rules: readonly RuleDefinition[];
  readonly links: ReturnType<typeof simulationLinks>;
}
function inspectMatch(
  inspect: InspectedMatches | undefined,
  ruleId: string,
  id: string,
  result: RuleEvaluation,
): void {
  if (inspect?.ruleId !== ruleId) return;
  if (result.matched === true) inspect.ids.push(id);
  else if (result.matched === 'unknown') inspect.unknown++;
}
function* candidateIntents(
  world: RuleWorld,
  context: PlanContext,
  issues: Map<string, string>,
  inspect?: InspectedMatches,
): Iterable<RuleIntent> {
  const relatedMatches: RelatedMatches = new Map();
  for (const id of context.subjects) {
    if (!world.facts.has(id)) continue;
    for (const rule of context.rules) {
      const result = evaluateRule(rule, world, id, { relatedMatches });
      inspectMatch(inspect, rule.id, id, result);
      const skipped = result.skipped[0];
      if (skipped !== undefined && !issues.has(rule.id)) issues.set(rule.id, skipped.message);
      yield* netChanges(result.intents);
    }
  }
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

function simulationLinks(
  input: RulePlanInput,
): { resolve: RuleLinkResolver; missing: Map<string, LinkQuery> } | undefined {
  if (!input.rules.some((r) => rulePredicates(r.when).some((p) => p.field === 'linkedNote')))
    return undefined;
  const known = new Map(
    (input.resolvedLinks ?? []).map(([target, from, path]) => [
      JSON.stringify([target, from]),
      path,
    ]),
  );
  const missing = new Map<string, LinkQuery>();
  const resolve: RuleLinkResolver = (target, from) => {
    const key = JSON.stringify([target, from]);
    const path = known.get(key);
    if (path === undefined) missing.set(key, [target, from]);
    return path ?? undefined;
  };
  return { resolve, missing };
}

/** Commit the first safe writes only. Native acceptance supplies the next actual state. */
function nextPlan(initial: RuleWorld, context: PlanContext, inspect?: InspectedMatches): RulePlan {
  let world = initial;
  const { links } = context;
  const issues = new Map<string, string>(),
    held = new Set<string>(),
    history = new Map<string, CellHistory>();
  const first = [...candidateIntents(world, context, issues, inspect)];
  let intents = first;
  const allowed = (intent: RuleIntent): boolean =>
    changes(intent).every((change) => !held.has(change.key));
  for (let round = 0; round < maxRuleRounds && intents.length > 0; round++) {
    inspectRound(intents, history, held, issues);
    const safe = intents.filter(allowed);
    if (safe.length === 0) break;
    world = simulate(world, safe, links?.resolve);
    if (links !== undefined && links.missing.size > 0) {
      return { intents: [], issues: [], neededLinks: [...links.missing.values()] };
    }
    intents = [...candidateIntents(world, context, new Map<string, string>())];
    if (round + 1 === maxRuleRounds) holdUnstable(intents, held, issues);
  }
  return {
    intents: first.filter(allowed),
    issues: [...issues].map(([ruleId, message]) => ({ ruleId, message })),
  };
}

/** Forecast later applications of the same guarded plan without writing to any source. */
function inspectPlans(
  initial: RuleWorld,
  context: PlanContext,
  inspect: InspectedMatches,
  first: RulePlan,
): RulePlan {
  let world = initial,
    plan = first;
  const changes = new Set<string>(),
    issues = new Map<string, string>();
  const observe = (intent: RuleIntent): void => {
    if (intent.ruleId === inspect.ruleId) changes.add(intent.targetId);
  };
  for (let round = 0; ; round++) {
    if (plan.neededLinks !== undefined) return plan;
    for (const issue of plan.issues) issues.set(issue.ruleId, issue.message);
    if (plan.intents.length === 0) break;
    if (round === maxRuleRounds) {
      issues.set(inspect.ruleId, 'The vault preview did not reach a stable value.');
      break;
    }
    world = simulate(world, plan.intents, context.links?.resolve, observe);
    plan = nextPlan(world, context);
  }
  if (inspect.unknown > 0)
    issues.set('', `Could not evaluate every task (${inspect.unknown} unresolved).`);
  return {
    intents: [],
    issues: [...issues].map(([ruleId, message]) => ({ ruleId, message })),
    inspection: { matches: inspect.ids, changes: [...changes] },
  };
}

export function reconcileRules(input: RulePlanInput): RulePlan {
  const links = simulationLinks(input);
  const world = createRuleWorld(input.facts, input.today, input.statuses);
  const subjects = orderedSubjects(world, input.subjects);
  const inspect: InspectedMatches | undefined =
    input.inspectRule === undefined
      ? undefined
      : { ruleId: input.inspectRule, ids: [], unknown: 0 };
  const context = { subjects, links, rules: input.rules };
  const first = nextPlan(world, context, inspect);
  return inspect === undefined ? first : inspectPlans(world, context, inspect, first);
}
