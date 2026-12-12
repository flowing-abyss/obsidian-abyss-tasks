import { evaluateRule } from './ruleEvaluation';
import { createRuleWorld, type RuleFact, type RuleWorld } from './ruleFacts';
import type { RuleLinkResolver } from './ruleLinks';
import { matchCondition, type RelatedMatches } from './ruleMatching';
import {
  fieldChanges,
  invertedDates,
  netActions,
  selectChanges,
  type FieldChange,
} from './rulePlanChanges';
import { RuleRunIssues, type RuleRunIssue } from './ruleRunIssues';
import type {
  RuleDefinition,
  RuleEvaluation,
  RuleIntent,
  RuleIssue,
  RuleStatusCatalog,
} from './ruleSchema';
import { applyRuleIntents } from './ruleSimulation';
import { rulePredicates } from './ruleValidation';

export const maxRuleRounds = 12;
export type LinkQuery = readonly [target: string, from: string];
export type LinkResolution = readonly [target: string, from: string, path: string | null];
export interface RulePlanInput {
  readonly inspectRule?: string;
  readonly trackIssueSubjects?: true;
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
  /** Positions whose projected condition or action reads an earlier native result. */
  readonly afterAcceptance?: readonly number[];
  readonly issues: ReadonlyArray<RuleRunIssue & { readonly subjects?: readonly string[] }>;
}

/** Native candidates for independent tag memberships can share the same reviewed before value. */
function simulate(
  world: RuleWorld,
  intents: readonly RuleIntent[],
  resolve?: RuleLinkResolver,
  onChange?: (intent: RuleIntent) => void,
): RuleWorld {
  const tags = new Map<string, RuleFact>();
  const merged: RuleIntent[] = [];
  for (const intent of intents) {
    if (intent.field !== 'tags') {
      merged.push(intent);
      continue;
    }
    const original = world.facts.get(intent.targetId);
    if (original === undefined) continue;
    const previous = tags.get(intent.targetId);
    const next =
      previous === undefined ? intent : selectChanges(intent, previous, fieldChanges(intent));
    if (next?.field === 'tags') {
      tags.set(intent.targetId, { ...original, tags: next.after });
      merged.push(next);
    }
  }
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

interface InspectedMatches {
  readonly refused: Map<string, RuleRunIssue>;
  readonly ruleId: string;
  readonly ids: string[];
  unknown: number;
}
interface PlanContext {
  readonly subjects: readonly string[];
  readonly rules: readonly RuleDefinition[];
  readonly links: ReturnType<typeof simulationLinks>;
  readonly inspection?: InspectedMatches;
  readonly trackIssueSubjects?: true;
}
function inspectMatch(
  inspect: InspectedMatches | undefined,
  ruleId: string,
  id: string,
  result: RuleEvaluation,
): void {
  if (inspect?.ruleId === ruleId && result.matched === true) inspect.ids.push(id);
}
interface SkippedClauses {
  condition: boolean;
  issues: readonly RuleIssue[];
}
interface SubjectSkips {
  byTask: Map<string, SkippedClauses>;
  last?: SkippedClauses;
  consumed: Set<string>;
}
interface PassOptions {
  context: PlanContext;
  held: ReadonlySet<string>;
  skipped?: Map<string, SubjectSkips>;
  inspect?: InspectedMatches;
}
function skippedClauses(result: RuleEvaluation, last?: SkippedClauses): SkippedClauses {
  const issues = result.skipped;
  const condition = result.matched === 'unknown';
  if (
    last?.condition === condition &&
    last.issues.length === issues.length &&
    issues.every((issue, index) => {
      const previous = last.issues[index];
      return previous?.path === issue.path && previous.message === issue.message;
    })
  )
    return last;
  return { condition, issues };
}
function noteSkips(
  skipped: PassOptions['skipped'],
  ruleId: string,
  id: string,
  result: RuleEvaluation,
): void {
  if (skipped === undefined) return;
  let subjects = skipped.get(ruleId);
  if (result.skipped.length > 0) {
    if (subjects === undefined) {
      subjects = { byTask: new Map(), consumed: new Set() };
      skipped.set(ruleId, subjects);
    }
    // A broad rule often skips the same clauses for thousands of consecutive tasks.
    subjects.last = skippedClauses(result, subjects.last);
    subjects.byTask.set(id, subjects.last);
    subjects.consumed.delete(id);
    return;
  }
  if (subjects?.byTask.has(id) !== true) return;
  if (result.matched === true || subjects.byTask.get(id)?.condition === true) {
    subjects.byTask.delete(id);
    subjects.consumed.delete(id);
  } else {
    // Keep the action that was skipped when a one-shot match consumed its own condition.
    subjects.consumed.add(id);
  }
}
function candidates(rule: RuleDefinition, world: RuleWorld, options: PassOptions): RuleIntent[] {
  const relatedMatches: RelatedMatches = new Map(),
    intents: RuleIntent[] = [];
  for (const id of options.context.subjects) {
    if (!world.facts.has(id)) {
      options.skipped?.get(rule.id)?.byTask.delete(id);
      continue;
    }
    const result = evaluateRule(rule, world, id, { relatedMatches });
    inspectMatch(options.inspect, rule.id, id, result);
    noteSkips(options.skipped, rule.id, id, result);
    for (const intent of netActions(result.intents)) {
      const safe = allowedChange(intent, world, options.held);
      if (safe !== undefined) intents.push(safe);
    }
  }
  return intents;
}
function allowedChange(
  intent: RuleIntent,
  world: RuleWorld,
  held: ReadonlySet<string>,
): RuleIntent | undefined {
  if (held.size === 0) return intent;
  return selectChanges(
    intent,
    world.facts.get(intent.targetId),
    fieldChanges(intent).filter((c) => !held.has(c.key)),
  );
}
interface Stage {
  rule: RuleDefinition;
  before: RuleWorld;
  after: RuleWorld;
  intents: RuleIntent[];
}
interface Write {
  change: FieldChange;
  intent: RuleIntent;
  stage: Stage;
}
interface Cell {
  before: string;
  last: Write;
  previous: Write[];
}
interface Round {
  world: RuleWorld;
  stages: Stage[];
  cells: Map<string, Cell>;
}
function recordCell(cells: Round['cells'], write: Write): void {
  const { key, before, after } = write.change,
    cell = cells.get(key);
  if (cell === undefined) cells.set(key, { before, last: write, previous: [] });
  else if (cell.last.change.after !== after) {
    cell.previous.push(cell.last);
    cell.last = write;
  }
}
function orderedRound(initial: RuleWorld, options: PassOptions): Round {
  const round: Round = { world: initial, stages: [], cells: new Map() };
  for (const rule of options.context.rules) {
    const before = round.world,
      intents = candidates(rule, before, options);
    if (intents.length === 0) continue;
    const after = applyRuleIntents(before, intents, options.context.links?.resolve);
    const stage = { rule, before, after, intents };
    round.world = after;
    round.stages.push(stage);
    for (const intent of intents)
      for (const change of fieldChanges(intent)) recordCell(round.cells, { change, stage, intent });
  }
  return round;
}

function matchesIn(write: Write, world: RuleWorld): boolean {
  const source = world.facts.get(write.intent.sourceId);
  return (
    source !== undefined && matchCondition(write.stage.rule.when, source, world).value === true
  );
}
/** At a fixed point, writers with mutually switching conditions re-arm one another. */
function conditionalCycle(cell: Cell): Write[] | undefined {
  if (cell.previous.length === 0) return undefined;
  const writes = [...cell.previous, cell.last],
    seen = new Map<string, number>();
  for (const [index, write] of writes.entries()) {
    if (
      writes.every(
        (other) => matchesIn(write, other.stage.before) && matchesIn(write, other.stage.after),
      )
    ) {
      seen.clear();
      continue;
    }
    seen.set(write.change.before, index);
    const start = seen.get(write.change.after);
    if (start !== undefined) return writes.slice(start, index + 1);
  }
  return undefined;
}
interface Observation {
  initial: string;
  after: string;
  round: number;
  intent: RuleIntent;
}
interface Forecast {
  held: Set<string>;
  issues: RuleRunIssues;
  values: Map<string, Observation>;
}
function hold(forecast: Forecast, key: string, intent: RuleIntent, divergent = false): void {
  forecast.held.add(key);
  forecast.issues.add(
    {
      ruleId: intent.ruleId,
      nodeId: intent.actionId,
      message: divergent
        ? 'The rule did not reach a stable value.'
        : `Rules require conflicting values for ${intent.field}.`,
    },
    [intent.sourceId],
  );
}
function recordRound(round: Round, values: Forecast['values'], number: number): number {
  let changed = 0;
  for (const [key, cell] of round.cells) {
    const { change, intent } = cell.last,
      previous = values.get(key);
    if (cell.before === change.after && previous !== undefined) continue;
    values.set(key, {
      initial: previous?.initial ?? cell.before,
      after: change.after,
      round: cell.before === change.after ? 0 : number,
      intent,
    });
    if (cell.before !== change.after) changed++;
  }
  return changed;
}
function stateKey(values: Forecast['values']): string {
  return JSON.stringify(
    [...values].filter(([, v]) => v.initial !== v.after).map(([key, v]) => [key, v.after]),
  );
}
/** Keep one earlier state to compare against as the cycle detection window doubles. */
function repeatedState(
  checkpoint: { key: string; round: number; span: number },
  key: string,
  round: number,
): number | undefined {
  if (key === checkpoint.key) return checkpoint.round;
  if (round - checkpoint.round === checkpoint.span) {
    checkpoint.key = key;
    checkpoint.round = round;
    checkpoint.span *= 2;
  }
  return undefined;
}
function preflight(first: Round, options: PassOptions, forecast: Forecast): void {
  let round = first,
    known = 0,
    least = 0,
    deadline = maxRuleRounds;
  const checkpoint = { key: '[]', round: 0, span: 1 };
  const authors = new Set<string>();
  for (let n = 1; ; n++) {
    const changed = recordRound(round, forecast.values, n);
    if (changed === 0) {
      holdConditionalCycles(round, forecast);
      return;
    }
    for (const stage of round.stages) authors.add(stage.rule.id);
    const visited = forecast.values.size + authors.size;
    if (visited > known || changed < least) {
      known = visited;
      least = changed;
      deadline = n + maxRuleRounds;
    }
    if (
      holdUnstable(forecast, n, deadline, repeatedState(checkpoint, stateKey(forecast.values), n))
    )
      return;
    round = orderedRound(round.world, options);
  }
}
function holdUnstable(
  forecast: Forecast,
  n: number,
  deadline: number,
  repeated: number | undefined,
): boolean {
  if (repeated === undefined && n < deadline) return false;
  for (const [field, v] of forecast.values)
    if (v.round > (repeated ?? n - 1)) hold(forecast, field, v.intent, repeated === undefined);
  return true;
}
function holdConditionalCycles(round: Round, forecast: Forecast): void {
  for (const [key, cell] of round.cells) {
    const cycle = conditionalCycle(cell);
    if (cycle !== undefined) for (const write of cycle) hold(forecast, key, write.intent);
  }
}
/** Check the synthetic subject with the same convergence limits and ordering as a vault run. */
export function ruleSampleConverges(
  world: RuleWorld,
  rule: RuleDefinition,
  subject: string,
  resolve: RuleLinkResolver,
): boolean {
  const held = new Set<string>();
  const context: PlanContext = {
    rules: [rule],
    subjects: [subject],
    links: { resolve, missing: new Map() },
  };
  const options = { context, held };
  preflight(orderedRound(world, options), options, {
    held,
    issues: new RuleRunIssues(),
    values: new Map(),
  });
  return held.size === 0;
}
function intentId(i: RuleIntent): string {
  return JSON.stringify([
    i.sourceId,
    i.targetId,
    i.field,
    i.actionId,
    i.field === 'comment' ? i.commentId : '',
  ]);
}
interface NativePass {
  initial: RuleWorld;
  world: RuleWorld;
  round: Round;
  number: number;
  forecast: Forecast;
  intents: RuleIntent[];
  acceptNative: boolean;
}
function finalAssignment(
  pass: NativePass,
  intent: RuleIntent,
  change: FieldChange,
): number | undefined {
  const goal = pass.forecast.values.get(change.key);
  return goal !== undefined &&
    goal.initial !== goal.after &&
    change.after === goal.after &&
    pass.round.cells.get(change.key)?.last.intent === intent
    ? goal.round
    : undefined;
}
function selectCandidate(
  native: NativePass,
  world: RuleWorld,
  projected: RuleIntent,
  eligible: RuleIntent,
): RuleIntent | undefined {
  const actual = native.initial.facts.get(projected.targetId);
  const allowed = new Map(fieldChanges(eligible).map((c) => [c.key, c.after]));
  const physical: FieldChange[] = [],
    carry: FieldChange[] = [];
  for (const change of fieldChanges(projected)) {
    if (allowed.get(change.key) !== change.after) continue;
    const final = finalAssignment(native, projected, change);
    if (final === native.number) physical.push(change);
    if (final === undefined || native.number < final || native.acceptNative) carry.push(change);
  }
  const candidate = selectChanges(projected, actual, physical);
  if (candidate !== undefined) native.intents.push(candidate);
  return selectChanges(projected, world.facts.get(projected.targetId), carry);
}
function nativeStage(native: NativePass, stage: Stage, options: PassOptions): void {
  const world = native.world;
  const eligible =
    world === stage.before
      ? undefined
      : new Map(candidates(stage.rule, world, options).map((i) => [intentId(i), i]));
  const transient: RuleIntent[] = [];
  for (const projected of stage.intents) {
    const candidate = eligible === undefined ? projected : eligible.get(intentId(projected));
    if (candidate === undefined) continue;
    const virtual = selectCandidate(native, world, projected, candidate);
    if (virtual !== undefined) transient.push(virtual);
  }
  native.world = applyRuleIntents(world, transient, options.context.links?.resolve);
}
function replayRound(pass: NativePass, round: Round, number: number, options: PassOptions): void {
  pass.round = round;
  pass.number = number;
  for (const stage of round.stages) nativeStage(pass, stage, options);
}
function nativeCandidates(
  first: Round,
  options: PassOptions,
  forecast: Forecast,
  rounds: number,
): [RuleIntent[], RuleIntent[]] {
  const initial = first.stages[0]?.before;
  if (initial === undefined) return [[], []];
  const ready: NativePass = {
    initial,
    world: initial,
    round: first,
    number: 1,
    forecast,
    intents: [],
    acceptNative: false,
  };
  const accepted: NativePass = { ...ready, intents: [], acceptNative: true };
  const passes = rounds === 1 && first.stages.length < 2 ? [ready] : [ready, accepted];
  let round = first;
  for (let n = 1; n <= rounds; n++) {
    if (n > 1) round = orderedRound(round.world, options);
    for (const pass of passes) replayRound(pass, round, n, options);
  }
  return [ready.intents, passes.length === 1 ? ready.intents : accepted.intents];
}
/** Replaying with and without native acceptance separates unconditional writes from guarded continuations. */
function guardedCandidates(
  first: Round,
  options: PassOptions,
  forecast: Forecast,
): Pick<RulePlan, 'intents' | 'afterAcceptance'> {
  // An earlier rule may consume a later rule's intermediate value on the next pass.
  // Follow that field to its stable assignment before committing a one-shot qualification.
  let rounds = 1;
  for (const [key, cell] of first.cells) {
    const goal = forecast.values.get(key);
    if (
      goal !== undefined &&
      cell.before !== cell.last.change.after &&
      cell.last.change.after !== goal.after
    )
      rounds = Math.max(rounds, goal.round);
  }
  const [ready, intents] = nativeCandidates(first, options, forecast, rounds);
  if (ready === intents) return { intents };
  const independent = new Set(ready.map((i) => JSON.stringify(i)));
  const afterAcceptance = intents.flatMap((intent, i) =>
    independent.has(JSON.stringify(intent)) ? [] : [i],
  );
  return afterAcceptance.length === 0 ? { intents } : { intents, afterAcceptance };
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

function neededLinks(context: PlanContext): RulePlan | undefined {
  const missing = context.links?.missing;
  return missing !== undefined && missing.size > 0
    ? { intents: [], issues: [], neededLinks: [...missing.values()] }
    : undefined;
}
function inspectedRound(
  initial: RuleWorld,
  options: PassOptions,
  inspect?: InspectedMatches,
): Round {
  if (inspect === undefined) return orderedRound(initial, options);
  inspect.ids.length = 0;
  return orderedRound(initial, { ...options, inspect });
}
function unresolvedSubjects(subjects: SubjectSkips | undefined): number {
  let count = 0;
  for (const skip of subjects?.byTask.values() ?? []) if (skip.condition) count++;
  return count;
}
function skipOwners(
  subjects: SubjectSkips,
  trackSubjects: boolean,
): Map<SkippedClauses, string[] | null> {
  const groups = new Map<SkippedClauses, string[] | null>();
  for (const [id, entry] of subjects.byTask) {
    const ids = groups.get(entry);
    if (subjects.consumed.has(id)) groups.set(entry, null);
    else if (ids === undefined) groups.set(entry, trackSubjects ? [id] : []);
    else if (trackSubjects) ids?.push(id);
  }
  return groups;
}
function foldIssues(
  issues: RuleRunIssues,
  skipped: Map<string, SubjectSkips>,
  inspect?: InspectedMatches,
): void {
  if (inspect !== undefined) inspect.unknown = unresolvedSubjects(skipped.get(inspect.ruleId));
  for (const [ruleId, subjects] of skipped) {
    for (const [entry, ids] of skipOwners(subjects, issues.trackSubjects))
      for (const { path, message } of entry.issues)
        issues.add({ ruleId, ...(path !== '' && { nodeId: path }), message }, ids ?? undefined);
  }
}
/** Exclude rejected dates before forecasting any rule that reads them, including related tasks. */
function holdRejectedDates(
  world: RuleWorld,
  intents: readonly RuleIntent[],
  held: Set<string>,
  refused: Map<string, RuleRunIssue>,
): void {
  const spans = new Map<string, { start: string | null; due: string | null }>();
  for (const intent of intents) {
    if (intent.field !== 'start' && intent.field !== 'due') continue;
    const id = intent.targetId;
    const task = world.facts.get(id);
    const [change] = fieldChanges(intent);
    if (task === undefined || change === undefined) continue;
    const span = spans.get(id) ?? { start: task.start ?? null, due: task.due ?? null };
    const next = { ...span, [intent.field]: intent.after };
    if (invertedDates(next.start, next.due)) {
      held.add(change.key);
      refused.set(change.key, {
        ruleId: intent.ruleId,
        nodeId: intent.actionId,
        message: 'The start date must be on or before the due date.',
      });
    } else {
      refused.delete(change.key);
      spans.set(id, next);
    }
  }
}

/** Release guarded candidates only after the ordered projection reaches a stable result. */
function nextPlan(initial: RuleWorld, context: PlanContext, inspect?: InspectedMatches): RulePlan {
  const held = new Set<string>(),
    issues = new RuleRunIssues(context.trackIssueSubjects);
  for (let attempt = 0; attempt <= maxRuleRounds; attempt++) {
    const options = { context, held, skipped: new Map<string, SubjectSkips>() };
    const first = inspectedRound(initial, options, inspect);
    const forecast: Forecast = { held, issues, values: new Map() };
    const previous = held.size;
    preflight(first, options, forecast);
    if (held.size !== previous) {
      const missing = neededLinks(context);
      if (missing !== undefined) return missing;
      continue;
    }
    const candidates = guardedCandidates(first, { context, held }, forecast);
    if (context.inspection !== undefined)
      holdRejectedDates(initial, candidates.intents, held, context.inspection.refused);
    if (held.size !== previous) continue;
    foldIssues(issues, options.skipped, context.inspection);
    return (
      neededLinks(context) ?? {
        ...candidates,
        issues: [...issues.values()],
      }
    );
  }
  return { intents: [], issues: [...issues.values()] };
}

function repeatedPreview(intent: RuleIntent, attempts: Map<string, number>): boolean {
  for (const { key } of fieldChanges(intent)) {
    const n = (attempts.get(key) ?? 0) + 1;
    attempts.set(key, n);
    if (n > maxRuleRounds) return true;
  }
  return false;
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
    issues = new RuleRunIssues();
  const observe = (intent: RuleIntent): void => {
    if (intent.ruleId === inspect.ruleId) changes.add(intent.targetId);
  };
  const attempts = new Map<string, number>();
  for (;;) {
    if (plan.neededLinks !== undefined) return plan;
    for (const issue of plan.issues) issues.add(issue);
    if (plan.intents.length === 0) break;
    if (plan.intents.some((intent) => repeatedPreview(intent, attempts))) {
      issues.add({
        ruleId: inspect.ruleId,
        message: 'The vault preview did not reach a stable value.',
      });
      break;
    }
    world = simulate(world, plan.intents, context.links?.resolve, observe);
    plan = nextPlan(world, context);
  }
  inspect.refused.forEach((issue) => {
    issues.add(issue);
  });
  if (inspect.unknown > 0)
    issues.add({
      ruleId: '',
      message: `Could not evaluate every task (${inspect.unknown} unresolved).`,
    });
  return {
    intents: [],
    issues: [...issues.values()],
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
      : { ruleId: input.inspectRule, ids: [], unknown: 0, refused: new Map() };
  const context = {
    subjects,
    links,
    rules: input.rules,
    ...(input.trackIssueSubjects && { trackIssueSubjects: input.trackIssueSubjects }),
    ...(inspect !== undefined && { inspection: inspect }),
  };
  const first = nextPlan(world, context, inspect);
  return inspect === undefined ? first : inspectPlans(world, context, inspect, first);
}
