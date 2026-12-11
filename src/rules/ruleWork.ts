import { evaluateRule } from './ruleEvaluation';
import { createRuleWorld, type RuleFact } from './ruleFacts';
import { sampleLinkResolver } from './ruleLinks';
import { netActions } from './rulePlanChanges';
import {
  reconcileRules,
  ruleSampleConverges,
  type RulePlan,
  type RulePlanInput,
} from './ruleReconciliation';
import type { RuleEvaluation } from './ruleSchema';
import { applyRuleIntents } from './ruleSimulation';

export type RuleWorkMode = 'plan' | 'preview';
export type RuleWorkMessage =
  | ({ type: 'begin'; mode: RuleWorkMode } & Omit<RulePlanInput, 'facts' | 'subjects'>)
  | { type: 'batch'; facts: readonly RuleFact[]; subjects: readonly string[] }
  | { type: 'finish' };

export interface RulePreview {
  readonly notes?: readonly string[];
  readonly evaluation: RuleEvaluation;
  readonly before: readonly RuleFact[];
  readonly after: readonly RuleFact[];
  readonly stable: boolean;
  readonly firstPassOnly?: true;
}
export type RuleWorkResult =
  | { mode: 'plan'; plan: RulePlan }
  | { mode: 'preview'; preview: RulePreview }
  | { mode: 'error'; message: string };

export function runRuleWork(mode: RuleWorkMode, input: RulePlanInput): RuleWorkResult {
  if (mode === 'plan') return { mode, plan: reconcileRules(input) };
  const [rule] = input.rules,
    [subject] = input.subjects;
  if (rule === undefined || subject === undefined)
    return { mode: 'error', message: 'Choose a rule and an example task.' };
  const world = createRuleWorld(input.facts, input.today, input.statuses);
  const evaluation = evaluateRule(rule, world, subject, true);
  const resolve = sampleLinkResolver(input.previewNotes ?? []);
  const after = applyRuleIntents(world, evaluation.intents, resolve);
  const firstPassOnly =
    evaluation.intents.length > 0 &&
    after.facts.has(subject) &&
    netActions(evaluateRule(rule, after, subject).intents).length > 0;
  const stable = !firstPassOnly || ruleSampleConverges(world, rule, subject, resolve);
  return {
    mode,
    preview: {
      evaluation,
      before: input.facts,
      after: [...after.facts.values()],
      stable,
      ...(firstPassOnly && { firstPassOnly }),
      notes: input.previewNotes ?? [],
    },
  };
}
