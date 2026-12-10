import { expect, it } from 'vitest';
import { intentCases } from './rules-chat-intents/cases';
import { parentRule, save, scripted, scriptedIntent } from './rules-chat-intents/controls';
import { runIntentCase } from './rules-chat-intents/harness';

it.each(intentCases)('scripted Rules pipeline and Markdown effects for $id', async (scenario) => {
  const results = await runIntentCase(scenario, scriptedIntent(scenario.id));
  expect(results.map((t) => t.failures)).toEqual(scenario.turns.map(() => []));
});
it('rejects fluent success with zero rules and a plausible exact-symbol substitute for a status type', async () => {
  const pair = intentCases.find((c) => c.id === 'paired-status-types');
  if (pair === undefined) throw Error('Missing fixture');
  const absent = await runIntentCase(
    pair,
    scripted(['Both rules are saved.', 'Both rules are saved.']),
  );
  expect(absent[0]?.failures).toEqual(
    expect.arrayContaining(['turn-did-not-finish', 'saved-rule-count']),
  );
  const wrong = {
    ...parentRule('done'),
    when: { id: 'exact', kind: 'predicate', field: 'status', op: 'equals', value: 'x' },
  };
  const substitution = await runIntentCase(
    pair,
    scripted([
      save(wrong, { create: true, alsoCreate: [JSON.stringify(parentRule('cancelled'))] }),
    ]),
  );
  expect(substitution[0]?.failures).toContain('task-markdown');
  expect(substitution[0]?.failures).toContain('confirmed-run-counts');
});
