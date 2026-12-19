import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { createRuleWorld, evaluateRule, ruleExamples } from '../src/rules';
import { expectDefined } from './helpers';
import { fact } from './support/ruleFixtures';

it('missing and nonunique dependency IDs never authorize all-blockers-done', async () => {
  const rule = expectDefined(ruleExamples[6]);
  await fc.assert(
    fc.property(fc.array(fc.string(), { maxLength: 8 }), (titles) => {
      const nodes = titles.map((title, i) =>
        fact(String(i), { title, status: 'x', dependencyId: 'duplicate' }),
      );
      nodes.push(fact('task', { dependsOn: ['duplicate', 'missing'] }));
      const world = createRuleWorld(nodes, '2026-12-10');
      expect(evaluateRule(rule, world, 'task').intents).toEqual([]);
    }),
  );
});

import { applyRuleIntents, ruleCatalog, validateRule, type RuleCondition } from '../src/rules';
import { definition } from './support/ruleFixtures';

it('normalized tag writes converge and preserve the original spelling, order, and all other tasks', async () => {
  await fc.assert(
    fc.property(
      fc.array(fc.constantFrom('#Tag', '#TAG', '#unrelated', '#tag/deeper'), { maxLength: 15 }),
      (tags) => {
        const rule = definition(
          { id: 'p', kind: 'predicate', field: 'status', op: 'equals', value: ' ' },
          { kind: 'addTag', id: 'a', value: '#tag' },
        );
        const untouched = fact('other', { tags: ['#OLD'], status: 'x' });
        const w = createRuleWorld([fact('node', { tags }), untouched], '2026-01-01');
        const first = evaluateRule(rule, w, 'node').intents,
          after = applyRuleIntents(w, first);
        expect(after.facts.get('node')?.tags).toEqual(
          tags.some((t) => t.toLowerCase() === '#tag') ? tags : [...tags, '#tag'],
        );
        expect(after.facts.get('other')).toBe(untouched);
        expect(evaluateRule(rule, after, 'node').intents).toEqual([]);
        expect(evaluateRule(rule, after, 'other').intents).toEqual([]);
      },
    ),
  );
});
it('shifts Gregorian civil dates independently of the local timezone and handles leap days', async () => {
  const dayMs = 86400000;
  await fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 30000 }),
      fc.integer({ min: -500, max: 500 }),
      (start, offset) => {
        const iso = (n: number): string =>
          new Date(Date.UTC(1980, 0, 1) + n * dayMs).toISOString().slice(0, 10);
        const rule = definition(
          { id: 'p', kind: 'predicate', field: 'due', op: 'empty' },
          {
            kind: 'setDate',
            id: 'a',
            field: 'due',
            mode: 'fill',
            source: { source: 'today', offset },
          },
        );
        expect(
          evaluateRule(rule, createRuleWorld([fact('t')], iso(start)), 't').intents,
        ).toMatchObject([{ after: iso(start + offset) }]);
      },
    ),
  );
});
it('captured replacements preserve unrelated Unicode text on both sides and all other comment owners', async () => {
  const clean = fc
    .array(fc.constantFrom('α', '🙂', ' ', 'м', '/', '<', '&', '\n'), { maxLength: 20 })
    .map((parts) => parts.join(''));
  await fc.assert(
    fc.property(clean, clean, (left, right) => {
      const rule = definition(
        { id: 'p', kind: 'predicate', field: 'description', op: 'regex', value: 'ID-([0-9]+)' },
        { kind: 'replace', id: 'a', conditionId: 'p', value: '[$1]' },
      );
      const w = createRuleWorld(
        [
          fact('t', {
            description: `${left}ID-42${right}`,
            comments: [{ id: 'one', text: 'ID-40' }],
          }),
        ],
        '2026-03-01',
      );
      const after = applyRuleIntents(w, evaluateRule(rule, w, 't').intents).facts.get('t');
      expect(after?.description).toBe(`${left}[42]${right}`);
      expect(after?.comments).toEqual([{ id: 'one', text: 'ID-40' }]);
    }),
  );
});
it('bounds externally authored nesting before evaluation', async () => {
  await fc.assert(
    fc.property(fc.integer({ min: 0, max: 100 }), (depth) => {
      let p: RuleCondition = {
        kind: 'predicate',
        field: 'status',
        op: 'equals',
        id: 'p',
        value: ' ',
      };
      for (let i = 0; i < depth; i++)
        p = { id: `g${i}`, kind: 'group', match: 'any', children: [p] };
      expect(validateRule(definition(p)).length === 0).toBe(depth + 2 <= ruleCatalog.limits.depth);
    }),
  );
});
