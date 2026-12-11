import { expect, it } from 'vitest';
import {
  applyRuleIntents,
  createRuleWorld,
  evaluateRule,
  projectRuleFacts,
  ruleExamples,
  ruleRequiresWorker,
  validateRule,
  type RuleCondition,
} from '../src/rules';
import { reconcileRules } from '../src/rules/ruleReconciliation';
import { TaskMarkdownCodec } from '../src/tasks/infrastructure/markdown/TaskMarkdownCodec';
import { projectTaskSnapshot } from '../src/tasks/infrastructure/markdown/TaskSnapshotProjector';
import { canonicalStatusCatalog, expectDefined } from './helpers';
import { authoredRule } from './support/authoredRule';
import { definition, fact } from './support/ruleFixtures';

it('projects identical source siblings and their own comments into distinct occurrences', () => {
  const statusCatalog = canonicalStatusCatalog();
  const filePath = 'Lists/Tasks.md';
  const lines = [
    '- [ ] Root',
    '  - [ ] [[Paper|Read]]',
    '    - First',
    '  - [ ] [[Paper|Read]]',
    '    - Second',
    '    - [ ] Nested',
  ];
  const snapshot = expectDefined(
    projectTaskSnapshot({
      codec: new TaskMarkdownCodec(statusCatalog),
      statusCatalog,
      filePath,
      lines,
      line: 0,
      exactBlock: lines.join('\n'),
      ref: { filePath, line: 0, revision: 'r1' },
      presentation: { linkCount: 0 },
      offsetAt: () => 0,
    }),
  );
  const projected = projectRuleFacts([snapshot], (target, from) =>
    from === filePath && target === 'Paper' ? 'Research/Paper.md' : undefined,
  );
  const children = projected.facts.filter((node) => node.parentId === projected.facts[0]?.id);
  expect(projected.facts.map((node) => node.line)).toEqual([0, 1, 3, 5]);
  expect(children.map((node) => node.comments.map((c) => c.text))).toEqual([['First'], ['Second']]);
  expect(children.map((node) => node.linkedNotes)).toEqual([
    ['Research/Paper.md'],
    ['Research/Paper.md'],
  ]);
  expect(new Set(children.map((node) => node.id)).size).toBe(2);
  expect(projected.refs.size).toBe(4);
});
it('previews timer starts only on statuses the tracking command can start', () => {
  const match = {
    id: 'work',
    kind: 'predicate',
    field: 'tags',
    op: 'has',
    value: '#work',
  } as const;
  const start = { id: 'start', kind: 'startTimer' } as const;
  const stop = { id: 'stop', kind: 'stopTimer' } as const;
  const statuses = [
    ...exampleRuleStatuses,
    { symbol: 'f', name: 'Filed', type: 'done' },
    { symbol: 'c', name: 'Abandoned', type: 'cancelled' },
  ] as const;
  function preview(status: string, running: boolean, ...actions: RuleAction[]) {
    const world = createRuleWorld(
      [fact('t', { status, running, tags: ['#work'] })],
      '2026-12-10',
      statuses,
    );
    return evaluateRule(definition(match, ...actions), world, 't', true).intents;
  }
  for (const symbol of ['x', 'X', '-', 'f', 'c']) {
    expect(preview(symbol, false, start)).toEqual([]);
    expect(preview(symbol, true, start)).toEqual([]);
    expect(preview(symbol, true, stop)).toMatchObject([{ field: 'running', after: false }]);
  }
  for (const symbol of [' ', '/', '?', 'r', '~'])
    expect(preview(symbol, false, start)).toMatchObject([{ field: 'running', after: true }]);
  expect(
    preview(' ', false, { id: 'finish', kind: 'setStatus', target: 'self', value: 'f' }, start),
  ).toMatchObject([{ field: 'status', after: 'f' }]);
  expect(
    preview('f', false, { id: 'reopen', kind: 'setStatus', target: 'self', value: ' ' }, start),
  ).toMatchObject([
    { field: 'status', after: ' ' },
    { field: 'running', after: true },
  ]);
});
it('gives one actionable completion warning for recurring descendants without exposing occurrence IDs', () => {
  const rule = definition(
    { id: 'check', kind: 'predicate', field: 'title', op: 'equals', value: 'Task' },
    { id: 'close', kind: 'setStatus', target: 'descendants', value: 'x' },
  );
  const world = createRuleWorld(
    [
      fact('root'),
      fact('child-one', { parentId: 'root', recurrence: 'every day' }),
      fact('child-two', { parentId: 'root', recurrence: 'every week' }),
    ],
    '2026-03-01',
  );
  const { skipped } = evaluateRule(rule, world, 'root');
  expect(skipped).toEqual([
    { path: 'close', message: expect.stringMatching(/recurring.*complete.*manually/iu) as unknown },
  ]);
  expect(skipped[0]?.message).not.toContain('child-');
});
it('keeps an unavailable example task outside authored clause diagnostics', () => {
  const rule = definition({
    id: 'match',
    kind: 'predicate',
    field: 'title',
    op: 'equals',
    value: 'Task',
  });
  const world = createRuleWorld([], '2026-03-01');
  expect(evaluateRule(rule, world, 'match').skipped.map((s) => s.path)).toEqual(['']);
});
it('rejects malformed, oversized and cyclic definitions and retired configured symbols', () => {
  const rule = expectDefined(ruleExamples[3]);
  for (const malformed of [
    null,
    {},
    { ...rule, then: [] },
    { ...rule, when: { ...rule.when, children: Array(5000).fill(rule.when) } },
  ])
    expect(validateRule(malformed).length).toBeGreaterThan(0);
  const cyclic: unknown[] = [];
  const group = { kind: 'group', id: 'g', match: 'all', children: cyclic };
  cyclic.push(group);
  expect(validateRule({ ...rule, when: group }).length).toBeGreaterThan(0);
  expect(validateRule(rule, []).length).toBeGreaterThan(0);
});
it('binds replacement to each matched related comment and expands captures and literal dollars', () => {
  const when: RuleCondition = {
    id: 'related',
    kind: 'related',
    relation: 'children',
    quantifier: 'any',
    where: {
      id: 'text',
      kind: 'predicate',
      field: 'comment',
      op: 'regex',
      value: 'old-(?<code>[a-z]+)-(\\d+)',
    },
  };
  const rule = definition(when, {
    kind: 'replace',
    id: 'edit',
    conditionId: 'text',
    value: '$<code>:$2:$$',
  });
  const world = createRuleWorld(
    [
      fact('p'),
      fact('c', {
        parentId: 'p',
        comments: [
          { id: 'one', text: 'a old-abc-42 b' },
          { id: 'two', text: 'unchanged' },
        ],
      }),
    ],
    '2026-01-01',
  );
  expect(ruleRequiresWorker(rule)).toBe(true);
  expect(evaluateRule(rule, world, 'p').intents).toMatchObject([
    {
      targetId: 'c',
      commentId: 'one',
      field: 'comment',
      before: 'a old-abc-42 b',
      after: 'a abc:42:$ b',
    },
  ]);
});
it.each([
  ['a', 'aa'],
  ['a', ''],
  ['(?=a)', 'x'],
  ['a', '$8'],
])('rejects unsafe title replacement %s → %s', (pattern, replacement) => {
  const rule = definition(
    { kind: 'predicate', id: 'p', field: 'title', op: 'regex', value: pattern },
    { kind: 'replace', id: 'a', conditionId: 'p', value: replacement },
  );
  expect(
    evaluateRule(rule, createRuleWorld([fact('t', { title: 'a' })], '2026-01-01'), 't').intents,
  ).toEqual([]);
});
it('a Match none group propagates unknown and excludes negated captures', () => {
  const negative: RuleCondition = {
    id: 'neg',
    kind: 'group',
    match: 'none',
    children: [
      {
        kind: 'related',
        id: 'rel',
        relation: 'blockers',
        quantifier: 'any',
        where: { id: 'cap', kind: 'predicate', field: 'title', op: 'contains', value: 'fix' },
      },
    ],
  };
  const rule = definition(negative);
  const world = createRuleWorld([fact('a', { dependsOn: ['missing'] })], '2026-03-01');
  expect(evaluateRule(rule, world, 'a').matched).toBe('unknown');
  expect(
    validateRule(
      definition(negative, { kind: 'replace', id: 'r', conditionId: 'cap', value: 'done' }),
    ),
  ).not.toEqual([]);
});
it.each(['a*', '(?:foo|)', '\\b', '(?=p)(?!q)', '(a)?\\1', '^x{0,2}$'])(
  'rejects a potentially zero-width replacement pattern %s at authoring time',
  (pattern) => {
    const p = { kind: 'predicate', id: 'p', field: 'title', op: 'regex', value: pattern } as const;
    expect(
      validateRule(definition(p, { kind: 'replace', id: 'r', conditionId: 'p', value: 'new' })),
    ).not.toEqual([]);
    expect(validateRule(definition(p))).toEqual([]);
  },
);
it.each([
  '(?=pre)pre',
  '\\p{Letter}+',
  'word(?:a|)',
  '(?<id>\\d{1,4})',
  '[a-z]',
  '\\u{1F600}',
  'x{1,2}?',
])('accepts a consuming replacement pattern %s', (pattern) => {
  const rule = definition(
    { kind: 'predicate', id: 'p', field: 'title', op: 'regex', value: pattern },
    { kind: 'replace', id: 'r', conditionId: 'p', value: 'new' },
  );
  expect(validateRule(rule)).toEqual([]);
});
it('validates missing named and numbered captures without executing a user pattern', () => {
  const condition = {
    kind: 'predicate',
    id: 'p',
    field: 'comment',
    op: 'regex',
    value: '(?<first>a)(b)',
  } as const;
  for (const invalid of ['$3', '$<last>'])
    expect(
      validateRule(
        definition(condition, { kind: 'replace', id: 'r', conditionId: 'p', value: invalid }),
      ),
    ).not.toEqual([]);
  expect(
    validateRule(
      definition(condition, {
        kind: 'replace',
        id: 'r',
        conditionId: 'p',
        value: '$1$<first>$2$$',
      }),
    ),
  ).toEqual([]);
});

it.each([
  [String.raw`\u006E`, 'n'],
  [String.raw`\u{10400}`, '𐐀'],
  [String.raw`\uD801\uDC00`, '𐐀'],
])('uses the JavaScript capture name for %s in a replacement', (escaped, name) => {
  const rule = definition(
    { kind: 'predicate', id: 'p', field: 'title', op: 'regex', value: `old-(?<${escaped}>draft)` },
    { kind: 'replace', id: 'r', conditionId: 'p', value: `new-$<${name}>` },
  );
  expect(validateRule(rule)).toEqual([]);
  const world = createRuleWorld([fact('t', { title: 'old-draft' })], '2026-03-01');
  expect(evaluateRule(rule, world, 't').intents).toMatchObject([{ after: 'new-draft' }]);
});

import {
  exampleRuleStatuses,
  isRuleDefinition,
  newRuleAction,
  newRulePredicate,
  ruleCatalog,
  type RuleAction,
  type RuleDateSource,
  type RuleFact,
  type RuleField,
} from '../src/rules';
import { fieldWorldFacts, ruleFieldScenario } from './support/ruleCoverageFixtures';
const allOperators = Object.entries(ruleCatalog.fields).flatMap(([field, ops]) =>
  ops.map((op) => ({ field: field as RuleField, op })),
);
it.each(allOperators)(
  'distinguishes positive and negative $field $op facts and rejects an unrelated operator',
  ({ field, op }) => {
    const scenario = ruleFieldScenario(field, op);
    const input = {
      ...definition({ id: 's', kind: 'predicate', field: 'running', op: 'equals', value: true }),
      when: {
        kind: 'group',
        id: 'w',
        match: 'all',
        children: [
          {
            kind: 'predicate',
            id: 'p',
            field,
            op,
            ...(scenario.value !== undefined && { value: scenario.value }),
          },
        ],
      },
    };
    expect(validateRule(input, exampleRuleStatuses)).toEqual([]);
    if (!isRuleDefinition(input)) throw new Error('Rejected coverage fixture');
    const w = createRuleWorld(fieldWorldFacts(field, scenario), '2026-03-01');
    for (const candidate of [input, authoredRule(input, 'when')]) {
      expect(evaluateRule(candidate, w, 'yes').matched).toBe(true);
      expect(evaluateRule(candidate, w, 'no').matched).toBe(false);
    }
    expect(
      validateRule({
        ...input,
        when: {
          ...input.when,
          children: [{ id: 'p', kind: 'predicate', field, op: 'unsupported', value: 'x' }],
        },
      }),
    ).not.toEqual([]);
  },
);
it.each(ruleExamples.map((rule, i) => [i + 1, rule] as const))(
  'accepts example %d with the configured example statuses',
  (_, rule) => {
    expect(validateRule(rule, exampleRuleStatuses)).toEqual([]);
  },
);
const enumCases: Record<string, ReadonlyArray<readonly [string | boolean, Partial<RuleFact>]>> = {
  status: exampleRuleStatuses.map(({ symbol }) => [symbol, { status: symbol }]),
  category: ruleCatalog.categories.map((type) => [
    type,
    { status: expectDefined(exampleRuleStatuses.find((s) => s.type === type)).symbol },
  ]),
  priority: ruleCatalog.priorities.map((priority) => [priority, { priority }]),
  onCompletion: ruleCatalog.onCompletion.map((onCompletion) => [onCompletion, { onCompletion }]),
  kind: ruleCatalog.kinds.map((kind) => [kind, kind === 'subtask' ? { parentId: 'parent' } : {}]),
  blocking: ruleCatalog.blocking.map((state) => [
    state,
    { dependsOn: state === 'clear' ? [] : [state === 'blocked' ? 'active' : 'missing'] },
  ]),
  running: [true, false].map((running) => [running, { running }]),
};
it.each(Object.entries(enumCases))('compares every %s menu value on its task', (field, cases) => {
  for (const [value, patch] of cases) {
    const world = createRuleWorld(
      [fact('task', patch), fact('parent'), fact('blocker', { dependencyId: 'active' })],
      '2026-03-01',
    );
    for (const op of ['equals', 'notEquals'] as const) {
      const predicate = { id: 'value', kind: 'predicate', field, op, value } as RuleCondition;
      const rule = authoredRule(definition(predicate), 'when');
      expect(evaluateRule(rule, world, 'task').matched).toBe(op === 'equals');
    }
  }
});
it.each(ruleCatalog.dates)(
  'compares %s against today with an offset through its date menu',
  (field) => {
    const days = { before: '2026-03-01', on: '2026-03-02', after: '2026-03-03' } as const;
    for (const op of ['before', 'on', 'after'] as const) {
      const rule = authoredRule(
        definition({
          id: 'date',
          kind: 'predicate',
          field,
          op,
          value: { source: 'today', offset: 1 },
        }),
        'when',
      );
      const world = createRuleWorld(
        [fact('match', { [field]: days[op] }), fact('empty')],
        '2026-03-01',
      );
      expect(evaluateRule(rule, world, 'match').matched).toBe(true);
      expect(evaluateRule(rule, world, 'empty').matched).toBe(false);
    }
  },
);
it.each(ruleCatalog.actions.setStatus.targets)(
  'applies every configured or default status to %s',
  (target) => {
    const options = exampleRuleStatuses.flatMap(({ symbol, type, defaultForType }) =>
      defaultForType === true
        ? [
            { value: symbol, symbol },
            { value: { defaultFor: type }, symbol },
          ]
        : [{ value: symbol, symbol }],
    );
    for (const { value, symbol } of options) {
      const status = symbol === ' ' ? '/' : ' ';
      const world = createRuleWorld(
        [
          fact('parent', { status }),
          fact('child', { parentId: 'parent', status }),
          fact('grandchild', { parentId: 'child', status }),
          fact('other', { status }),
        ],
        '2026-03-01',
      );
      const rule = authoredRule(
        definition(
          { id: 'condition', kind: 'predicate', field: 'title', op: 'present' },
          { id: 'action', kind: 'setStatus', target, value },
        ),
        'then',
      );
      const targets = target === 'self' ? ['parent'] : ['child', 'grandchild'];
      expect(evaluateRule(rule, world, 'parent').intents).toMatchObject(
        targets.map((targetId) => ({ targetId, field: 'status', after: symbol })),
      );
    }
  },
);
it.each(ruleCatalog.priorities)('applies priority %s from the flag menu', (value) => {
  const rule = authoredRule(
    definition(
      { id: 'condition', kind: 'predicate', field: 'title', op: 'present' },
      { id: 'action', kind: 'setPriority', value },
    ),
    'then',
  );
  const world = createRuleWorld(
    [fact('task', { priority: value === 'D' ? 'A' : 'D' })],
    '2026-03-01',
  );
  expect(evaluateRule(rule, world, 'task').intents).toMatchObject([
    { field: 'priority', after: value },
  ]);
});
type ActionKind = keyof typeof ruleCatalog.actions;
const actionCases: Record<
  ActionKind,
  (field: string) => { action: RuleAction; expected: unknown; patch?: Partial<RuleFact> }
> = {
  setPriority: () => ({ action: { kind: 'setPriority', id: 'a', value: 'B' }, expected: 'B' }),
  setTime: () => ({ action: { kind: 'setTime', id: 'a', value: '10:00' }, expected: '10:00' }),
  setDuration: () => ({ action: { kind: 'setDuration', id: 'a', value: 15 }, expected: 15 }),
  clear: (field) => ({
    action: {
      kind: 'clear',
      id: 'a',
      field: field as Extract<RuleAction, { kind: 'clear' }>['field'],
    },
    expected: field === 'priority' ? 'D' : null,
    patch: {
      priority: 'B',
      time: '13:01',
      duration: 30,
      due: '2026-02-28',
      start: '2026-02-28',
      scheduled: '2026-02-28',
      description: 'owned',
    },
  }),
  setDate: (field) => ({
    action: {
      kind: 'setDate',
      id: 'a',
      field: field as 'due' | 'scheduled' | 'start',
      mode: 'set',
      source: { source: 'today' },
    },
    expected: '2026-03-01',
  }),
  addTag: () => ({ action: { id: 'a', kind: 'addTag', value: '#work' }, expected: ['#work'] }),
  removeTag: () => ({
    action: { id: 'a', kind: 'removeTag', value: '#work' },
    expected: [],
    patch: { tags: ['#WORK'] },
  }),
  copyParentTags: () => ({
    action: { id: 'a', kind: 'copyParentTags' },
    expected: ['#parent'],
    patch: { parentId: 'parent' },
  }),
  setStatus: () => ({
    action: { id: 'a', kind: 'setStatus', target: 'self', value: '?' },
    expected: '?',
  }),
  setText: (field) => ({
    action: { id: 'a', kind: 'setText', field: field as 'title' | 'description', value: 'fixed' },
    expected: 'fixed',
  }),
  replace: (field) => ({
    action: { id: 'a', kind: 'replace', conditionId: 'condition', value: 'fixed' },
    expected: `${field} fixed after`,
    patch: {
      title: 'title fixme after',
      description: 'description fixme after',
      comments: [{ id: 'c', text: 'comment fixme after' }],
    },
  }),
  startTimer: () => ({ action: { id: 'a', kind: 'startTimer' }, expected: true }),
  stopTimer: () => ({
    action: { id: 'a', kind: 'stopTimer' },
    expected: false,
    patch: { running: true },
  }),
  archive: () => ({ action: { id: 'a', kind: 'archive' }, expected: true }),
};
const allActions = Object.entries(ruleCatalog.actions).flatMap(([kind, schema]) =>
  schema.fields.map((field) => ({ kind: kind as ActionKind, field })),
);
it.each(allActions)(
  '$kind has a verified effect on $field and preserves an unrelated source node',
  ({ kind, field }) => {
    const { action, expected, patch } = actionCases[kind](field);
    const condition: RuleCondition =
      kind === 'replace'
        ? {
            id: 'condition',
            kind: 'predicate',
            field: field as 'title' | 'description' | 'comment',
            op: 'contains',
            value: 'fixme',
          }
        : { kind: 'predicate', id: 'condition', field: 'category', op: 'equals', value: 'todo' };
    const rule = definition(condition, action);
    expect(validateRule(rule)).toEqual([]);
    const world = createRuleWorld(
      [
        fact('node', patch),
        fact('untouched', { status: 'x' }),
        fact('parent', { tags: ['#parent'] }),
      ],
      '2026-03-01',
    );
    for (const candidate of [rule, authoredRule(rule, 'then')]) {
      expect(evaluateRule(candidate, world, 'node').intents).toMatchObject([
        { targetId: 'node', field, after: expected },
      ]);
      expect(evaluateRule(candidate, world, 'untouched').intents).toEqual([]);
    }
  },
);
const dateSources = ruleCatalog.dateSources.flatMap<RuleDateSource>((source) =>
  source === 'task' || source === 'parent'
    ? ruleCatalog.dates.map((field) => ({ source, field }))
    : [source === 'fixed' ? { source, day: '2024-02-28' } : { source }],
);
const dateClasses = ruleCatalog.actions.setDate.fields.flatMap((field) =>
  ruleCatalog.writeModes.flatMap((mode) => dateSources.map((source) => ({ field, mode, source }))),
);
const sourceDays = {
  today: '2024-03-31',
  latestBlockerDue: '2024-04-30',
  task: {
    start: '2024-05-01',
    scheduled: '2024-05-03',
    due: '2024-05-05',
    created: '2024-05-07',
    completion: '2024-05-09',
    cancelled: '2024-05-11',
  },
  parent: {
    start: '2024-06-01',
    scheduled: '2024-06-03',
    due: '2024-06-05',
    created: '2024-06-07',
    completion: '2024-06-09',
    cancelled: '2024-06-11',
  },
};
function nextDayFor(source: RuleDateSource): string {
  let date: string;
  if (source.source === 'fixed') date = source.day;
  else if (source.source === 'task' || source.source === 'parent')
    date = sourceDays[source.source][source.field];
  else date = sourceDays[source.source];
  const expected = new Date(`${date}T00:00:00Z`);
  expected.setUTCDate(expected.getUTCDate() + 1);
  return expected.toISOString().slice(0, 10);
}
it.each(dateClasses)(
  'sets or fills $field from $source.source with civil offset in $mode mode',
  ({ field, mode, source }) => {
    const node = fact('t', { parentId: 'p', dependsOn: ['one', 'two'], ...sourceDays.task });
    const rule = definition(
      { kind: 'predicate', id: 's', field: 'status', op: 'equals', value: ' ' },
      { kind: 'setDate', id: 'date', field, mode, source: { ...source, offset: 1 } },
    );
    expect(validateRule(rule)).toEqual([]);
    const family = [
      fact('p', sourceDays.parent),
      fact('b', { dependencyId: 'one', due: sourceDays.latestBlockerDue }),
      fact('c', { dependencyId: 'two', due: '2024-04-01' }),
    ];
    const world = createRuleWorld([node, ...family], sourceDays.today);
    const clear = { ...node };
    delete clear[field];
    const empty = createRuleWorld([clear, ...family], sourceDays.today);
    const missing = source.source === 'task' && source.field === field;
    const after = nextDayFor(source);
    for (const candidate of [rule, authoredRule(rule, 'then')]) {
      const result = evaluateRule(candidate, world, 't').intents;
      expect(result).toMatchObject(
        mode === 'fill' || node[field] === after ? [] : [{ field, after }],
      );
      const filled = evaluateRule(candidate, empty, 't').intents;
      expect(filled).toMatchObject(missing ? [] : [{ field, after }]);
    }
  },
);
const family = [
  fact('root', { title: 'root', status: 'x' }),
  fact('parent', { parentId: 'root', title: 'parent' }),
  fact('node', { parentId: 'parent', dependsOn: ['other'], dependencyId: 'me' }),
  fact('child', { parentId: 'node', title: 'child' }),
  fact('deep', { parentId: 'child', title: 'deep' }),
  fact('block', { dependencyId: 'other', title: 'block' }),
  fact('consumer', { dependsOn: ['me'], title: 'consumer' }),
];
const relationTitles = {
  parent: 'parent',
  ancestors: 'root',
  children: 'child',
  descendants: 'deep',
  blockers: 'block',
  dependents: 'consumer',
};
it.each(
  ruleCatalog.relations.flatMap((relation) =>
    ruleCatalog.quantifiers.map((quantifier) => ({ relation, quantifier })),
  ),
)('binds $quantifier to the same $relation occurrence', ({ relation, quantifier }) => {
  const rule = definition({
    id: 'related',
    kind: 'related',
    relation,
    quantifier,
    where: {
      kind: 'predicate',
      id: 'title',
      field: 'title',
      op: 'equals',
      value: relationTitles[relation],
    },
  });
  const expected =
    quantifier === 'all' ? !['ancestors', 'descendants'].includes(relation) : quantifier === 'any';
  const world = createRuleWorld(family, '2024-02-01');
  for (const candidate of [rule, authoredRule(rule, 'when')])
    expect(evaluateRule(candidate, world, 'node').matched).toBe(expected);
});
it('keeps new, unused status symbols available and treats retired task symbols as unknown', () => {
  const statuses = [
    { symbol: 'v', name: 'Verified', type: 'done' as const, defaultForType: true },
    { symbol: '.', name: 'Open', type: 'todo' as const },
  ];
  const rule = definition(
    { id: 'test', kind: 'predicate', field: 'category', op: 'equals', value: 'todo' },
    { kind: 'setStatus', id: 'a', target: 'self', value: { defaultFor: 'done' } },
  );
  expect(validateRule(rule, statuses)).toEqual([]);
  const w = createRuleWorld(
    [fact('node', { status: '.' }), fact('obsolete', { status: '?' })],
    '2026-03-01',
    statuses,
  );
  expect(evaluateRule(rule, w, 'node').intents).toMatchObject([{ after: 'v' }]);
  expect(evaluateRule(rule, w, 'obsolete')).toMatchObject({
    matched: 'unknown',
    intents: [],
    skipped: [],
  });
});
it.each<RuleCondition>([
  { kind: 'predicate', id: 's', field: 'status', op: 'notEquals', value: 'x' },
  { kind: 'predicate', id: 't', field: 'category', op: 'notEquals', value: 'done' },
  {
    kind: 'group',
    id: 'negated',
    match: 'none',
    children: [{ kind: 'predicate', id: 't', field: 'category', op: 'equals', value: 'done' }],
  },
  {
    kind: 'related',
    id: 'children',
    relation: 'children',
    quantifier: 'none',
    where: { kind: 'predicate', id: 's', field: 'status', op: 'equals', value: 'x' },
  },
])('keeps an unknown checkbox from satisfying a negative status condition ($id)', (condition) => {
  const world = createRuleWorld(
    [fact('parent', { status: '~' }), fact('child', { parentId: 'parent', status: '~' })],
    '2026-03-01',
  );
  expect(evaluateRule(definition(condition), world, 'parent')).toMatchObject({
    matched: 'unknown',
    intents: [],
    skipped: [],
  });
});
it.each([
  ['blocked', 'equals', 'all', 'unknown'],
  ['clear', 'equals', 'all', 'unknown'],
  ['blocked', 'notEquals', 'all', 'unknown'],
  ['clear', 'equals', 'none', 'unknown'],
  ['unresolved', 'equals', 'all', true],
  ['unresolved', 'notEquals', 'all', false],
] as const)('compares unclear dependency states with %s %s in %s', (value, op, match, expected) => {
  const world = createRuleWorld(
    [
      fact('unknown-task', { status: '~', dependsOn: ['active'] }),
      fact('dependent', { dependsOn: ['unknown'] }),
      fact('active-blocker', { dependencyId: 'active' }),
      fact('unknown-blocker', { status: '~', dependencyId: 'unknown' }),
    ],
    '2026-03-01',
  );
  const rule = definition({
    id: 'group',
    kind: 'group',
    match,
    children: [{ id: 'check', kind: 'predicate', field: 'blocking', op, value }],
  });
  for (const id of ['unknown-task', 'dependent']) {
    const result = evaluateRule(rule, world, id);
    expect(result).toMatchObject({ matched: expected, skipped: [] });
    expect(result.intents).toHaveLength(expected === true ? 1 : 0);
  }
});
it.each<RuleCondition>([
  { id: 'check', kind: 'related', relation: 'blockers', quantifier: 'none' },
  { id: 'check', kind: 'predicate', field: 'blocking', op: 'equals', value: 'blocked' },
])('identifies a missing or ambiguous blocker in its condition ($kind)', (condition) => {
  const rule = definition(condition);
  const duplicate = ['a', 'b'].map((id) => fact(id, { dependencyId: 'blocker' }));
  for (const [blockers, advice] of [
    [[], /blocker ID.*no task.*correct/iu],
    [duplicate, /blocker ID.*multiple tasks.*unique/iu],
  ] as const) {
    const world = createRuleWorld(
      [fact('t', { dependsOn: ['blocker'] }), ...blockers],
      '2026-03-01',
    );
    expect(evaluateRule(rule, world, 't')).toMatchObject({
      matched: 'unknown',
      skipped: [{ path: 'check', message: expect.stringMatching(advice) as unknown }],
    });
  }
});
it('counts only actionable unresolved matches in a vault preview', () => {
  const rule = definition({
    kind: 'group',
    id: 'either',
    match: 'any',
    children: [
      { kind: 'predicate', id: 's', field: 'category', op: 'equals', value: 'done' },
      { kind: 'related', id: 'b', relation: 'blockers', quantifier: 'any' },
    ],
  });
  const preview = reconcileRules({
    facts: [fact('retired', { status: '~' }), fact('broken', { dependsOn: ['missing'] })],
    subjects: ['retired', 'broken'],
    statuses: exampleRuleStatuses,
    today: '2026-03-01',
    rules: [rule],
    inspectRule: rule.id,
  });
  expect(preview.issues).toEqual([
    {
      ruleId: rule.id,
      nodeId: 'b',
      message: expect.stringMatching(/blocker ID.*no task/iu) as unknown,
    },
    { ruleId: '', message: 'Could not evaluate every task (1 unresolved).' },
  ]);
});
it('skips active blocker date changes with an unknown edge, missing due, inactive dependent, or no active prerequisites', () => {
  const rule = expectDefined(ruleExamples[13]);
  for (const rows of [
    [
      fact('t', { dependsOn: ['b', 'missing'] }),
      fact('b', { dependencyId: 'b', due: '2024-01-02' }),
    ],
    [fact('t', { dependsOn: ['b'] }), fact('b', { dependencyId: 'b' })],
    [
      fact('t', { status: 'x', dependsOn: ['b'] }),
      fact('b', { dependencyId: 'b', due: '2024-01-02' }),
    ],
    [
      fact('t', { dependsOn: ['b'] }),
      fact('b', { status: '-', dependencyId: 'b', due: '2024-01-02' }),
    ],
  ])
    expect(evaluateRule(rule, createRuleWorld(rows, '2024-01-01'), 't').intents).toEqual([]);
});
it.each<{
  source: Extract<RuleAction, { kind: 'setDate' }>['source'];
  rows: RuleFact[];
}>([
  {
    source: { source: 'task', field: 'due' },
    rows: [fact('t')],
  },
  {
    source: { source: 'parent', field: 'due' },
    rows: [fact('t')],
  },
  {
    source: { source: 'parent', field: 'start' },
    rows: [fact('t', { parentId: 'p' }), fact('p')],
  },
  {
    source: { source: 'latestBlockerDue' },
    rows: [fact('t', { dependsOn: ['b'] }), fact('b', { dependencyId: 'b' })],
  },
  {
    source: { source: 'latestBlockerDue' },
    rows: [fact('t'), fact('b')],
  },
  {
    source: { source: 'latestBlockerDue' },
    rows: [fact('t', { status: 'x', dependsOn: ['b'] }), fact('b', { dependencyId: 'b' })],
  },
  {
    source: { source: 'latestBlockerDue' },
    rows: [fact('t', { dependsOn: ['b'] }), fact('b', { status: '~', dependencyId: 'b' })],
  },
  {
    source: { source: 'latestBlockerDue' },
    rows: [fact('t', { status: '~', dependsOn: ['b'] }), fact('b', { dependencyId: 'b' })],
  },
  {
    source: { source: 'latestBlockerDue' },
    rows: [
      fact('t', { dependsOn: ['a', 'b'] }),
      fact('a', { due: '2026-03-01', dependencyId: 'a' }),
      fact('b', { dependencyId: 'b' }),
    ],
  },
])('waits silently for an applicable date source', ({ source, rows }) => {
  const w = createRuleWorld(
    rows.map((row) => ({ ...row, scheduled: '2026-03-03' })),
    '2026-03-01',
  );
  const rule = definition(
    { id: 'check', kind: 'predicate', field: 'title', op: 'equals', value: 'Task' },
    { id: 'date', kind: 'setDate', field: 'scheduled', mode: 'set', source },
    { id: 'next', kind: 'addTag', value: '#review' },
  );
  expect(evaluateRule(rule, w, 't')).toMatchObject({
    matched: true,
    skipped: [],
    intents: [{ actionId: 'next' }],
  });
});
it.each<{
  source: Extract<RuleAction, { kind: 'setDate' }>['source'];
  rows: RuleFact[];
  advice: RegExp;
}>([
  {
    source: { source: 'latestBlockerDue' },
    rows: [fact('t', { dependsOn: ['missing'] })],
    advice: /blocker ID.*no task.*correct/iu,
  },
  {
    source: { source: 'latestBlockerDue' },
    rows: [
      fact('t', { dependsOn: ['b'] }),
      fact('b1', { dependencyId: 'b' }),
      fact('b2', { dependencyId: 'b' }),
    ],
    advice: /blocker ID.*multiple tasks.*unique/iu,
  },
  {
    source: { source: 'fixed', day: '9999-12-31', offset: 1 },
    rows: [fact('t')],
    advice: /offset.{1,120}0000.{1,40}9999/iu,
  },
])('explains which date source needs attention ($advice)', ({ source, rows, advice }) => {
  const rule = definition(
    { id: 'check', kind: 'predicate', field: 'title', op: 'equals', value: 'Task' },
    { id: 'date', kind: 'setDate', field: 'scheduled', mode: 'set', source },
  );
  expect(validateRule(rule)).toEqual([]);
  expect(evaluateRule(rule, createRuleWorld(rows, '2026-03-01'), 't')).toMatchObject({
    matched: true,
    intents: [],
    skipped: [{ path: 'date', message: expect.stringMatching(advice) as unknown }],
  });
});
it('recognizes escaped Unicode surrogate pairs as one regex atom', () => {
  const rule = definition(
    { id: 's', kind: 'predicate', field: 'title', op: 'regex', value: '\\uD83D\\uDE00?' },
    { id: 'r', kind: 'replace', conditionId: 's', value: 'abc' },
  );
  expect(validateRule(rule)).not.toEqual([]);
});
it('returns no replacement for a successful sibling of a failed witness branch', () => {
  const branch: RuleCondition = {
    id: 'branch',
    kind: 'group',
    match: 'all',
    children: [
      { kind: 'predicate', id: 's', field: 'title', op: 'contains', value: 'Task' },
      { kind: 'predicate', id: 'blocked', field: 'status', op: 'equals', value: 'x' },
    ],
  };
  const rule = definition(
    {
      id: 'or',
      kind: 'group',
      match: 'any',
      children: [
        branch,
        { kind: 'predicate', id: 'ok', field: 'status', op: 'equals', value: ' ' },
      ],
    },
    { id: 'r', kind: 'replace', conditionId: 's', value: 'Edited' },
  );
  const result = evaluateRule(rule, createRuleWorld([fact('n')], '2026-03-01'), 'n');
  expect(result.matched).toBe(true);
  expect(result.intents).toEqual([]);
});
it('creates an authorable row for every advertised field and action and keeps selections in the current catalog', () => {
  const statuses = [{ symbol: '.', name: 'Open', type: 'todo' as const, defaultForType: true }];
  for (const field of Object.keys(ruleCatalog.fields) as RuleField[]) {
    const p = newRulePredicate('node', field, statuses);
    expect(p.field).toBe(field);
    expect(ruleCatalog.fields[field]).toContain(p.op);
  }
  expect(newRulePredicate('node', 'status', statuses)).toMatchObject({ value: '.' });
  for (const kind of Object.keys(ruleCatalog.actions) as ActionKind[])
    expect(newRuleAction('action', kind, statuses)).toMatchObject({ kind, id: 'action' });
  expect(newRuleAction('action', 'setStatus', [])).toMatchObject({ value: '' });
});
it('preserves the canonical uppercase spelling of an already checked box', () => {
  const rule = definition(
    { id: 'c', kind: 'predicate', field: 'status', op: 'equals', value: 'x' },
    { id: 'a', kind: 'setStatus', target: 'self', value: { defaultFor: 'done' } },
  );
  const result = evaluateRule(
    rule,
    createRuleWorld([fact('n', { status: 'X' })], '2024-01-01'),
    'n',
  );
  expect(result.matched).toBe(true);
  expect(result.intents).toEqual([]);
});
it('a later date action sees only blockers still active after descendant completion', () => {
  const rule = definition(
    { id: 's', kind: 'predicate', field: 'status', op: 'equals', value: ' ' },
    { id: 'done', kind: 'setStatus', target: 'descendants', value: 'x' },
    {
      id: 'date',
      kind: 'setDate',
      field: 'start',
      mode: 'set',
      source: { source: 'latestBlockerDue' },
    },
  );
  const root = fact('root', { dependsOn: ['child', 'external'] });
  const child = fact('child', { parentId: 'root', dependencyId: 'child', due: '2026-03-20' });
  const external = fact('external', { dependencyId: 'external', due: '2026-03-04' });
  const w = createRuleWorld([root, child, external], '2026-03-01');
  expect(evaluateRule(rule, w, 'root').intents).toMatchObject([
    { targetId: 'child', after: 'x' },
    { targetId: 'root', after: '2026-03-04' },
  ]);
  expect(w.facts.get('child')?.status).toBe(' ');
});
it.each(['title', 'description', 'comment'] as const)(
  'recomputes links after changing the owned %s and preserves uncertainty without resolution',
  (field) => {
    const old = '[[First|old]]',
      next = '[new](Second.md)';
    const patch =
      field === 'comment' ? { comments: [{ id: 'owned', text: old }] } : { [field]: old };
    const w = createRuleWorld(
      [fact('node', { ...patch, linkedNotes: ['Research/First.md'] })],
      '2026-03-01',
    );
    const edit = definition(
      { kind: 'predicate', id: 'p', field, op: 'equals', value: old },
      { id: 'r', kind: 'replace', conditionId: 'p', value: next },
    );
    const classifier = expectDefined(ruleExamples[7]),
      intents = evaluateRule(edit, w, 'node').intents;
    expect(intents).toHaveLength(1);
    const pending = applyRuleIntents(w, intents);
    expect(evaluateRule(classifier, pending, 'node').matched).toBe('unknown');
    const updated = applyRuleIntents(w, intents, (target, from) =>
      target === 'Second.md' && from === 'Tasks.md' ? 'Archive/Second.md' : undefined,
    );
    expect(updated.facts.get('node')?.linkedNotes).toEqual(['Archive/Second.md']);
    expect(evaluateRule(classifier, updated, 'node').matched).toBe(false);
    const removed = definition(
      { kind: 'predicate', id: 'p', field, op: 'equals', value: old },
      { id: 'r', kind: 'replace', conditionId: 'p', value: 'plain' },
    );
    expect(
      evaluateRule(
        classifier,
        applyRuleIntents(w, evaluateRule(removed, w, 'node').intents),
        'node',
      ).matched,
    ).toBe(false);
  },
);
it.each([{ invalid: ['p'] }, { invalid: { toString: null } }])(
  'rejects a non-string replacement condition reference without coercion (%j)',
  ({ invalid }) => {
    const rule = definition({
      kind: 'predicate',
      id: 'p',
      field: 'title',
      op: 'contains',
      value: 'old',
    });
    const malformed = {
      ...rule,
      then: [{ kind: 'replace', id: 'r', conditionId: invalid, value: 'new' }],
    };
    expect(validateRule(malformed).length).toBeGreaterThan(0);
  },
);
it('preserves a resolved note through an alias edit and recognizes a previously absent note with a resolver', () => {
  const classifier = expectDefined(ruleExamples[7]);
  const rename = definition(
    { kind: 'predicate', id: 's', field: 'status', op: 'equals', value: ' ' },
    { kind: 'setText', id: 'a', field: 'title', value: '[[Paper|new alias]]' },
  );
  const before = createRuleWorld(
    [fact('n', { title: '[[Paper|old alias]]', linkedNotes: ['Research/Paper.md'] })],
    '2026-03-01',
  );
  expect(
    evaluateRule(
      classifier,
      applyRuleIntents(before, evaluateRule(rename, before, 'n').intents),
      'n',
    ).matched,
  ).toBe(true);
  const empty = createRuleWorld([fact('n')], '2026-03-01');
  const projected = applyRuleIntents(empty, evaluateRule(rename, empty, 'n').intents, (target) =>
    target === 'Paper' ? 'Research/Paper.md' : undefined,
  );
  expect(evaluateRule(classifier, projected, 'n').matched).toBe(true);
});
