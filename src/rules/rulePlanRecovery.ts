import type { RuleCompute } from './RuleComputer';
import type { RuleLinkResolver } from './ruleLinks';
import {
  maxRuleRounds,
  type LinkQuery,
  type LinkResolution,
  type RulePlan,
  type RulePlanInput,
} from './ruleReconciliation';
import type { RuleDefinition } from './ruleSchema';
import { ruleRequiresWorker } from './ruleValidation';

interface WorkOptions {
  compute: RuleCompute;
  resolve?: RuleLinkResolver;
  yield?(signal: AbortSignal): Promise<void>;
  full: boolean;
  signal: AbortSignal;
  failed: Map<string, string>;
}
async function lookup(
  queries: readonly LinkQuery[],
  options: WorkOptions,
): Promise<LinkResolution[]> {
  const resolve = options.resolve;
  if (resolve === undefined) throw Error('Could not resolve note links for Rules.');
  const answers: LinkResolution[] = [];
  for (const [target, from] of queries) {
    options.signal.throwIfAborted();
    answers.push([target, from, resolve(target, from) ?? null]);
    if (answers.length % 64 === 0) await options.yield?.(options.signal);
  }
  return answers;
}
async function computePlan(input: RulePlanInput, options: WorkOptions): Promise<RulePlan> {
  options.signal.throwIfAborted();
  const background =
    options.full || input.facts.length > 48 || input.rules.some(ruleRequiresWorker);
  const result = await options.compute('plan', input, background, options.signal);
  if (result.mode === 'plan') return result.plan;
  throw Error(result.mode === 'error' ? result.message : 'Unexpected rule evaluation.');
}
async function attempt(input: RulePlanInput, options: WorkOptions): Promise<RulePlan> {
  let plan = await computePlan(input, options);
  const answers: LinkResolution[] = [...(input.resolvedLinks ?? [])];
  // Each response supplies every missing destination for one simulated round.
  for (let completed = 0; completed < maxRuleRounds; completed++) {
    if (plan.neededLinks === undefined) return plan;
    for (const answer of await lookup(plan.neededLinks, options)) answers.push(answer);
    plan = await computePlan({ ...input, resolvedLinks: answers }, options);
  }
  if (plan.neededLinks !== undefined)
    throw Error('Could not finish resolving note links for Rules.');
  return plan;
}
function failure(cause: unknown): string {
  return cause instanceof Error ? cause.message : 'Rule evaluation failed.';
}
async function isolate(
  patterns: readonly RuleDefinition[],
  input: RulePlanInput,
  options: WorkOptions,
  cause: unknown,
): Promise<void> {
  const previous = options.failed.size;
  for (const rule of patterns) {
    try {
      await attempt({ ...input, rules: [rule] }, options);
    } catch (error) {
      options.signal.throwIfAborted();
      options.failed.set(rule.id, failure(error));
    }
  }
  if (options.failed.size === previous) {
    for (const rule of patterns) options.failed.set(rule.id, failure(cause));
  }
}

/** Recover healthy rules as a single plan so their cross-rule conflict checks still agree. */
export async function planWithRecovery(
  input: RulePlanInput,
  options: WorkOptions,
): Promise<RulePlan> {
  const rules = input.rules.filter((r) => !options.failed.has(r.id));
  if (rules.length === 0) return { intents: [], issues: [] };
  try {
    return await attempt({ ...input, rules }, options);
  } catch (cause) {
    options.signal.throwIfAborted();
    const patterns = rules.filter(ruleRequiresWorker);
    if (patterns.length === 0) throw cause;
    if (rules.length === 1) {
      options.failed.set(rules[0]?.id ?? '', failure(cause));
      return { intents: [], issues: [] };
    }
    await isolate(patterns, input, options, cause);
    const healthy = rules.filter((r) => !options.failed.has(r.id));
    return healthy.length > 0
      ? await attempt({ ...input, rules: healthy }, options)
      : { intents: [], issues: [] };
  }
}
