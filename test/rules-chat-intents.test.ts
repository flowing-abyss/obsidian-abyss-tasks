import { expect, it } from 'vitest';
import { expectDefined } from './helpers';
import { intentCases } from './rules-chat-intents/cases';
import { parentRule, save, scripted, scriptedIntent } from './rules-chat-intents/controls';
import { runIntentCase } from './rules-chat-intents/harness';

it.each(intentCases)('scripted Rules pipeline and Markdown effects for $id', async (scenario) => {
  const results = await runIntentCase(scenario, scriptedIntent(scenario.id));
  expect(results.map((t) => t.failures)).toEqual(scenario.turns.map(() => []));
});
it('rejects the missing-blocker warning on a date action even when both runs have the expected task effects', async () => {
  const scenario = intentCases.find((c) => c.id === 'blocker-due');
  if (scenario === undefined) throw Error('Missing fixture');
  const [turn] = await runIntentCase(
    scenario,
    scripted([
      save({
        name: 'Selected by title',
        when: {
          id: 'named',
          kind: 'predicate',
          field: 'title',
          op: 'regex',
          value: '^(Waiting|Unresolved)$',
        },
        then: [
          {
            id: 'date-action',
            kind: 'setDate',
            field: 'due',
            mode: 'set',
            source: { source: 'latestBlockerDue', offset: 1 },
          },
        ],
      }),
    ]),
  );
  expect(turn?.failures).toEqual(['first-run-issues', 'replay-issues']);
  const effects = expectDefined(turn?.effects);
  const misplaced = [
    {
      ruleId: 'fixture-rule-1',
      nodeId: 'date-action',
      message: scenario.turns[0]?.effects?.expectedIssue?.message,
      revision: 2,
    },
  ];
  expect(effects.runIssues).toEqual({ first: misplaced, replay: misplaced });
  expect(effects.counts).toEqual([1]);
  expect(effects.replayChanges).toBe(0);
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
