import { expect, it } from 'vitest';
import { ruleExamples } from '../src/rules/ruleExamples';
import { previewRule, type PreviewEdits } from '../src/rules/rulePreview';
import { exampleRuleStatuses, ruleCatalog, type RuleDefinition } from '../src/rules/ruleSchema';
import { runRuleWork } from '../src/rules/ruleWork';
import { expectDefined } from './helpers';

const preview = (rule: RuleDefinition, edits?: PreviewEdits) =>
  previewRule(
    rule,
    {
      today: '2026-12-10',
      statuses: exampleRuleStatuses,
      compute: async (mode, input) => runRuleWork(mode, input),
    },
    new AbortController().signal,
    edits,
  );
it.each(ruleExamples)('shows a real match and effect for $name', async (rule) => {
  const result = await preview(rule);
  expect(result.evaluation.matched).toBe(true);
  expect(result.evaluation.intents.length).toBeGreaterThan(0);
  expect(result.stable).toBe(true);
});
it.each([
  ['blockers', 'blockers'],
  ['dependents', 'dependents'],
  ['dependents', 'blockers'],
] as const)('resolves %s followed by %s in the generated sample', async (outer, inner) => {
  const base = expectDefined(ruleExamples[0]);
  const result = await preview({
    ...base,
    when: {
      ...base.when,
      children: [
        {
          kind: 'related',
          id: 'outer',
          relation: outer,
          quantifier: 'any',
          where: { kind: 'related', id: 'inner', relation: inner, quantifier: 'any' },
        },
      ],
    },
  });
  expect(result.evaluation).toMatchObject({ matched: true, skipped: [] });
  expect(result.evaluation.intents).toHaveLength(1);
});
it('keeps reference IDs and unrelated task text stable as conditions are added', async () => {
  const base = expectDefined(ruleExamples[8]);
  const first = await preview(base);
  const added: RuleDefinition = {
    ...base,
    when: {
      ...base.when,
      children: [
        {
          kind: 'related',
          id: 'parent',
          relation: 'parent',
          quantifier: 'any',
          where: { id: 'tag', kind: 'predicate', field: 'tags', op: 'has', value: '#editorial' },
        },
      ],
    },
  };
  const second = await preview(added);
  expect(second.before.map((f) => [f.id, f.title])).toEqual(
    first.before.map((f) => [f.id, f.title]),
  );
  expect(second.before.find((f) => f.id === 'parent')?.tags).toContain('#editorial');
  expect(second.after.find((f) => f.id === 'task')?.tags).toContain('#editorial');
  expect(second.before.map((f) => f.id)).toHaveLength(2);
});
it('allows editing a synthetic comment used for a regex replacement, with no vault read', async () => {
  const base = expectDefined(ruleExamples[10]);
  const rule: RuleDefinition = {
    ...base,
    when: {
      ...base.when,
      children: [
        { id: 'capture', kind: 'predicate', field: 'comment', op: 'regex', value: 'ticket (\\d+)' },
      ],
    },
    then: [{ id: 'a', kind: 'replace', conditionId: 'capture', value: 'issue $1' }],
  };
  const result = await preview(rule, { task: { comment: 'Review ticket 17 tomorrow' } });
  expect(result.before[0]?.comments[0]?.text).toBe('Review ticket 17 tomorrow');
  expect(result.after[0]?.comments[0]?.text).toBe('Review issue 17 tomorrow');
});

it.each(ruleCatalog.actions.clear.fields)(
  'shows the writable %s field before a clear action',
  async (field) => {
    const base = expectDefined(ruleExamples[0]);
    const result = await preview({ ...base, then: [{ id: 'clear', kind: 'clear', field }] });
    expect(result.evaluation.intents).toContainEqual(expect.objectContaining({ field }));
    expect(result.stable).toBe(true);
  },
);

it('retains the text evidence for two compatible contains predicates on the same field', async () => {
  const base = expectDefined(ruleExamples[0]);
  const result = await preview({
    ...base,
    when: {
      ...base.when,
      children: [
        { kind: 'predicate', id: 'a', field: 'title', op: 'contains', value: 'Invoice' },
        { kind: 'predicate', id: 'b', field: 'title', op: 'contains', value: 'Q4' },
      ],
    },
  });
  expect(result.evaluation.matched).toBe(true);
  expect(result.before[0]?.title).toMatch(/Invoice.*Q4/u);
  expect(result.evaluation.evidence.map((e) => e.conditionId)).toEqual(
    expect.arrayContaining(['a', 'b']),
  );
});

it('projects links from the edited synthetic title, description and comments', async () => {
  const rule = expectDefined(ruleExamples[7]);
  const unlinked = await preview(rule, { task: { title: 'Prepare notes without a link' } });
  expect(unlinked.before[0]?.linkedNotes).toEqual([]);
  expect(unlinked.evaluation.matched).toBe(false);
  for (const field of ['description', 'comment'] as const) {
    const relinked = await preview(rule, {
      task: { title: 'Prepare notes', [field]: 'See [[Research/Release brief|the draft]]' },
    });
    expect(relinked.before[0]?.linkedNotes).toEqual(['Research/Release brief.md']);
    expect(relinked.evaluation.matched).toBe(true);
  }
});
