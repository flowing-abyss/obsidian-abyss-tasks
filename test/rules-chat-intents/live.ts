import { wrapLanguageModel } from 'ai';
import { Platform } from 'obsidian';
import { expect, it } from 'vitest';
import type { parseArgs } from '../../tooling/command-eval.mjs';
import {
  SubscriptionEvaluationFailure,
  subscriptionModel,
} from '../../tooling/command-subscription.mjs';
import { RequestBudget } from '../command-live/safety';
import { intentCases } from './cases';
import { scriptedIntent } from './controls';
import { runIntentCase, type IntentResult } from './harness';

function configuration() {
  const options = JSON.parse(process.env['COMMAND_EVAL_OPTIONS'] ?? '{}') as ReturnType<
    typeof parseArgs
  >;
  if (
    !options.rules ||
    options.vault !== 'dev-vault-tasks' ||
    options.provider !== 'chatgpt-plan' ||
    options.allowPaid
  )
    throw Error('Use pnpm rules:eval with the selected development subscription.');
  if (
    !Number.isSafeInteger(options.maxRequests) ||
    options.maxRequests < 1 ||
    options.maxRequests > 60
  )
    throw Error('Choose a generation budget from 1 to 60.');
  return options;
}
it('evaluates Rules chat against the selected corpus', async () => {
  if (!Platform.isDesktop) throw Error('Requires desktop.');
  const options = configuration();
  if (options.list) {
    for (const scenario of intentCases) process.stdout.write(`${scenario.id}\n`);
    return;
  }
  const ids = options.cases === 'all' ? intentCases.map((c) => c.id) : options.cases.split(',');
  const selected = ids.map((id) => {
    const scenario = intentCases.find((c) => c.id === id);
    if (scenario === undefined) throw Error('Unknown Rules case. Use --list.');
    return scenario;
  });
  const { writeFile } = await import('node:fs/promises');
  const budget = new RequestBudget(options.maxRequests);
  let providerFailure: string | undefined;
  const model = options.scripted
    ? undefined
    : wrapLanguageModel({
        model: subscriptionModel(options.model, budget, undefined, true),
        middleware: {
          specificationVersion: 'v4',
          wrapGenerate: async ({ doGenerate }) => {
            try {
              return await doGenerate();
            } catch (cause) {
              providerFailure =
                cause instanceof SubscriptionEvaluationFailure ? cause.code : 'generation-failed';
              throw cause;
            }
          },
        },
      });
  const cases: Array<{ id: string; expectedTurns: number; turns: IntentResult[] }> = [];
  const save = async () =>
    writeFile(
      `${options.out}/report.json`,
      `${JSON.stringify(
        {
          source: options.scripted ? 'scripted-control' : 'live-provider',
          ...(options.scripted ? {} : { provider: options.provider, model: options.model }),
          fixture: 'synthetic Markdown',
          requested: ids,
          generationLimit: budget.cap,
          admitted: budget.used,
          completedSteps: cases.flatMap((c) => c.turns).flatMap((t) => t.generations).length,
          providerFailure,
          cases,
          unrun: ids.filter((id) => !cases.some((r) => r.id === id)),
        },
        null,
        2,
      )}\n`,
      { mode: 0o600 },
    );
  await save();
  for (const scenario of selected) {
    if (providerFailure !== undefined || budget.used >= budget.cap) break;
    const turns = await runIntentCase(scenario, model ?? scriptedIntent(scenario.id));
    cases.push({ id: scenario.id, expectedTurns: scenario.turns.length, turns });
    await save();
  }
  process.stdout.write(
    `Rules evaluation admitted ${budget.used}/${budget.cap} native generation attempts. Report: ${options.out}/report.json\n`,
  );
  expect(
    cases
      .filter(
        (c) => c.turns.length === c.expectedTurns && c.turns.every((t) => t.failures.length === 0),
      )
      .map((c) => c.id),
  ).toEqual(ids);
});
