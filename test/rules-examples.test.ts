import { expect, it } from 'vitest';
import { applyRuleIntents, createRuleWorld, evaluateRule, ruleExamples } from '../src/rules';
import { expectDefined } from './helpers';
import { fact } from './support/ruleFixtures';

it('classifies a matching Cyrillic title once and preserves the source spelling of existing tags', () => {
  const rule = expectDefined(ruleExamples[0]);
  const world = createRuleWorld(
    [fact('a', { title: 'прочитать главу', tags: ['#Old'] })],
    '2026-12-10',
  );
  const intents = evaluateRule(rule, world, 'a').intents;
  expect(intents).toMatchObject([
    { targetId: 'a', field: 'tags', after: ['#Old', '#category/reading'] },
  ]);
  expect(evaluateRule(rule, applyRuleIntents(world, intents), 'a').intents).toEqual([]);
});
it('freezes the first observed work due date across a month and year boundary', () => {
  const rule = expectDefined(ruleExamples[1]);
  const world = createRuleWorld([fact('a', { tags: ['#Context/Work'] })], '2026-12-30');
  const intents = evaluateRule(rule, world, 'a').intents;
  expect(intents).toMatchObject([{ field: 'due', after: '2027-01-02' }]);
  const later = createRuleWorld([...applyRuleIntents(world, intents).facts.values()], '2027-01-05');
  expect(evaluateRule(rule, later, 'a').intents).toEqual([]);
});
const today = '2026-03-01';
const nodes = [
  fact('progress', { status: '/' }),
  fact('waiting', { status: '?', running: true }),
  fact('parent', { status: 'x' }),
  fact('child', { parentId: 'parent' }),
  fact('grandchild', { parentId: 'child' }),
  fact('recurring', { parentId: 'child', recurrence: 'every day' }),
  fact('delete', { parentId: 'parent', onCompletion: 'delete' }),
  fact('soon', { due: '2026-03-03' }),
  fact('done', { dependencyId: 'ok', status: 'x' }),
  fact('ready', { dependsOn: ['ok'] }),
  fact('paper', { linkedNotes: ['Research/P.md'] }),
  fact('folderPrefix', { linkedNotes: ['Researchers/P.md'] }),
  fact('tagParent', { tags: ['#work', '#test'] }),
  fact('tagChild', { parentId: 'tagParent', tags: ['#Work'] }),
  fact('review'),
  fact('sub', { parentId: 'review', status: 'x' }),
  fact('correct', { title: 'before TODO: proof after' }),
  fact('overdue', { scheduled: '2026-02-28' }),
  fact('archive', { status: 'x', tags: ['#archive'] }),
  fact('prereq', { dependencyId: 'one', due: '2026-03-02' }),
  fact('later', { dependencyId: 'two', due: '2026-03-05', status: '/' }),
  fact('start', { dependsOn: ['one', 'two', 'ok'] }),
];
it.each([
  [
    3,
    'progress',
    [
      ['progress', 'running', true],
      ['progress', 'start', today],
    ],
  ],
  [
    4,
    'waiting',
    [
      ['waiting', 'running', false],
      ['waiting', 'scheduled', '2026-03-04'],
    ],
  ],
  [
    5,
    'parent',
    [
      ['child', 'status', 'x'],
      ['grandchild', 'status', 'x'],
    ],
  ],
  [
    6,
    'soon',
    [
      ['soon', 'priority', 'B'],
      ['soon', 'tags', ['#urgent']],
    ],
  ],
  [
    7,
    'ready',
    [
      ['ready', 'tags', ['#type/next']],
      ['ready', 'scheduled', today],
    ],
  ],
  [8, 'paper', [['paper', 'tags', ['#category/research']]]],
  [8, 'folderPrefix', []],
  [9, 'tagChild', [['tagChild', 'tags', ['#Work', '#test']]]],
  [10, 'review', [['review', 'status', 'r']]],
  [11, 'correct', [['correct', 'title', 'before Done: proof after']]],
  [12, 'overdue', [['overdue', 'scheduled', today]]],
  [13, 'archive', [['archive', 'archive', true]]],
  [14, 'start', [['start', 'start', '2026-03-06']]],
] as const)('evaluates recipe %i for %s', (number, id, expected) => {
  const rule = expectDefined(ruleExamples[number - 1]);
  const world = createRuleWorld(nodes, today);
  const result = evaluateRule(rule, world, id);
  expect(result.intents.map((intent) => [intent.targetId, intent.field, intent.after])).toEqual(
    expected,
  );
  expect(evaluateRule(rule, applyRuleIntents(world, result.intents), id).intents).toEqual([]);
});
