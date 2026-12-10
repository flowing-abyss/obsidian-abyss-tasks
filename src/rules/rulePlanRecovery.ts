import type { RuleCompute } from './RuleComputer';
import type { RulePlan, RulePlanInput } from './ruleReconciliation';
import type { RuleDefinition } from './ruleSchema';
import { ruleRequiresWorker } from './ruleValidation';

interface WorkOptions {
  compute: RuleCompute;
  full: boolean;
  signal: AbortSignal;
  failed: Map<string, string>;
}
async function attempt(input: RulePlanInput, options: WorkOptions): Promise<RulePlan> {
  const background =
    options.full || input.facts.length > 48 || input.rules.some(ruleRequiresWorker);
  const result = await options.compute('plan', input, background, options.signal);
  if (result.mode === 'plan') return result.plan;
  throw Error(result.mode === 'error' ? result.message : 'Unexpected rule evaluation.');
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
