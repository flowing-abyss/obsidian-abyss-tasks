import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { RuleFact } from '../src/rules/ruleFacts';
import { reconcileRules, type RulePlanInput } from '../src/rules/ruleReconciliation';
import { exampleRuleStatuses, type RuleAction, type RuleDefinition } from '../src/rules/ruleSchema';

const task: RuleFact = {
  id: 'a',
  filePath: 'Task.md',
  line: 0,
  title: 'Read',
  priority: 'D',
  status: ' ',
  tags: [],
  dependsOn: [],
  linkedNotes: [],
  running: false,
  comments: [],
  onCompletion: 'keep',
};
const rule = (id: string, actions: readonly RuleAction[]): RuleDefinition => ({
  id,
  name: id,
  when: {
    kind: 'group',
    id: 'w',
    match: 'all',
    children: [{ kind: 'predicate', id: 't', field: 'title', op: 'equals', value: 'Read' }],
  },
  then: actions,
});
const input = (
  rules: readonly RuleDefinition[],
  facts: readonly RuleFact[] = [task],
): RulePlanInput => ({
  rules,
  facts,
  subjects: facts.map((f) => f.id),
  today: '2026-12-10',
  statuses: exampleRuleStatuses,
});

describe('reconciling enabled rules', () => {
  it('waits for a parent date and copies it when a later rule supplies it', () => {
    const copy = rule('copy', [
      {
        kind: 'setDate',
        id: 'day',
        field: 'scheduled',
        mode: 'set',
        source: { source: 'parent', field: 'due' },
      },
    ]);
    const parent = { ...task, id: 'parent', title: 'Folder' };
    const facts = [
      task,
      { ...task, id: 'second' },
      parent,
      { ...task, id: 'child', parentId: parent.id },
    ];
    const initial = reconcileRules(input([copy], facts));
    expect(initial.issues).toEqual([]);
    expect(initial.intents).toEqual([]);
    const fix = rule('date-parent', [
      {
        kind: 'setDate',
        id: 'due',
        field: 'due',
        mode: 'set',
        source: { source: 'fixed', day: '2026-12-10' },
      },
    ]);
    const repair = {
      ...fix,
      when: {
        ...fix.when,
        children: [
          {
            kind: 'predicate',
            id: 'folder',
            field: 'title',
            op: 'equals',
            value: 'Folder',
          } as const,
        ],
      },
    };
    const final = reconcileRules({ ...input([copy, repair], facts), inspectRule: copy.id });
    expect(final.issues).toEqual([]);
    expect(final.inspection?.changes).toEqual(['child']);
  });

  it('archives a matching family once without flagging its nested rows', () => {
    const archive = rule('archive', [{ id: 'move', kind: 'archive' }]);
    const family = [task, { ...task, id: 'child', parentId: task.id }];
    const plan = reconcileRules(input([archive], family));
    expect(plan.issues).toEqual([]);
    expect(plan.intents).toMatchObject([{ field: 'archive', targetId: task.id }]);
    expect(reconcileRules({ ...input([archive], family), inspectRule: archive.id })).toMatchObject({
      issues: [],
      inspection: { changes: [task.id] },
    });
  });
  it.each([false, true])(
    'reports only unresolved subjects left after archive (another broken subject=%s)',
    (remaining) => {
      const tag = rule('tag-dependents', [{ kind: 'addTag', id: 'tag', value: '#dependent' }]);
      const dependent: RuleDefinition = {
        ...tag,
        when: {
          ...tag.when,
          children: [{ kind: 'related', id: 'link', relation: 'blockers', quantifier: 'any' }],
        },
      };
      const archive = rule('archive', [{ kind: 'archive', id: 'move' }]);
      const prune: RuleDefinition = {
        ...archive,
        when: {
          ...archive.when,
          children: [{ kind: 'predicate', id: 'old', field: 'tags', op: 'has', value: '#old' }],
        },
      };
      const facts = [
        { ...task, id: 'dependent', dependsOn: ['duplicate'] },
        { ...task, id: 'provider', dependencyId: 'duplicate' },
        { ...task, id: 'old-provider', dependencyId: 'duplicate', tags: ['#old'] },
        { ...task, id: 'old-broken', dependsOn: ['missing'], tags: ['#old'] },
      ];
      if (remaining) facts.push({ ...task, id: 'broken', dependsOn: ['missing'] });
      const data = input([dependent, prune], facts);
      const issues = remaining
        ? [
            {
              ruleId: dependent.id,
              nodeId: 'link',
              message: expect.stringMatching(/blocker ID matches no task/u) as unknown,
            },
          ]
        : [];
      expect(reconcileRules(data).issues).toEqual(issues);
      const dryRun = reconcileRules({ ...data, inspectRule: dependent.id });
      expect(dryRun.issues).toEqual(
        remaining
          ? [...issues, { ruleId: '', message: 'Could not evaluate every task (1 unresolved).' }]
          : [],
      );
      expect(dryRun.inspection).toEqual({ matches: [], changes: ['dependent'] });
    },
  );
  it('attributes an undecidable date comparison to its predicate only when the rule depends on it', () => {
    const compare = {
      id: 'compare',
      kind: 'predicate',
      field: 'due',
      op: 'after',
      value: { source: 'fixed', day: '0000-01-01', offset: -1 },
    } as const;
    const base = rule('compare-dates', [{ id: 'tag', kind: 'addTag', value: '#matched' }]);
    const comparisons = {
      ...base,
      when: { ...base.when, children: [{ ...base.when, id: 'nested', children: [compare] }] },
    };
    const first = { ...task, due: '2026-12-10' };
    const second = { ...first, id: 'b' };
    expect(reconcileRules(input([comparisons], [first, second]))).toEqual({
      intents: [],
      issues: [
        {
          ruleId: 'compare-dates',
          nodeId: 'compare',
          message: expect.stringMatching(/offset.{1,120}0000.{1,40}9999/iu) as unknown,
        },
      ],
    });
    const alsoMatches = {
      ...base.when,
      match: 'any',
      children: [compare, ...base.when.children],
    } as const;
    expect(reconcileRules(input([{ ...base, when: alsoMatches }], [first])).issues).toEqual([]);
    expect(reconcileRules(input([comparisons], [task])).issues).toEqual([]);
  });
  it('uses the last matching assignment even when it already holds and leaves independent changes available', () => {
    const high = rule('high', [{ kind: 'setPriority', id: 'p', value: 'A' }]);
    const low = rule('none', [{ kind: 'setPriority', id: 'p', value: 'D' }]);
    const independent = rule('read', [{ kind: 'addTag', id: 'tag', value: '#books' }]);
    expect(reconcileRules(input([high, low, independent]))).toMatchObject({
      intents: [{ ruleId: 'read', field: 'tags' }],
      issues: [],
    });
    expect(reconcileRules(input([low, high, independent]))).toMatchObject({
      intents: [
        { ruleId: 'high', field: 'priority', before: 'D', after: 'A' },
        { ruleId: 'read', field: 'tags' },
      ],
      issues: [],
    });
  });
  it('feeds a virtual intermediate assignment to the next condition, then commits only its final outputs', () => {
    const high = rule('assign', [{ kind: 'setPriority', id: 'set', value: 'A' }]);
    const consume: RuleDefinition = {
      ...rule('consume', [{ kind: 'addTag', id: 'tag', value: '#review' }]),
      when: {
        ...high.when,
        children: [{ id: 'p', kind: 'predicate', field: 'priority', op: 'equals', value: 'A' }],
      },
    };
    const reset = rule('reset', [{ kind: 'setPriority', id: 'set', value: 'D' }]);
    expect(reconcileRules(input([high, consume, reset]))).toMatchObject({
      intents: [{ ruleId: 'consume', field: 'tags' }],
      issues: [],
    });
    expect(reconcileRules(input([high, reset, consume]))).toMatchObject({
      intents: [],
      issues: [],
    });
    expect(
      reconcileRules({ ...input([high, consume, reset]), inspectRule: 'consume' }).inspection,
    ).toEqual({ matches: ['a'], changes: ['a'] });
    expect(
      reconcileRules({ ...input([high, reset, consume]), inspectRule: 'consume' }).inspection,
    ).toEqual({ matches: [], changes: [] });
  });
  it('collapses a sequence of matching title replacements into one guarded native candidate', () => {
    const rename = (before: string, after: string) =>
      ({
        ...rule(before, [{ kind: 'setText', field: 'title', id: 'rename', value: after }]),
        when: {
          ...rule('', []).when,
          children: [
            { id: 'title', kind: 'predicate', field: 'title', op: 'equals', value: before },
          ],
        },
      }) as const;
    expect(
      reconcileRules(input([rename('Read', 'Draft'), rename('Draft', 'Final')])),
    ).toMatchObject({
      intents: [{ ruleId: 'Draft', before: 'Read', after: 'Final' }],
      issues: [],
    });
    const cycle = [rename('Read', 'Draft'), rename('Draft', 'Read')];
    const held = reconcileRules(input(cycle));
    expect(held.intents).toEqual([]);
    expect(held.issues).toMatchObject([
      { ruleId: 'Read', nodeId: 'rename', message: expect.stringMatching(/conflict/u) as unknown },
      { ruleId: 'Draft', nodeId: 'rename', message: expect.stringMatching(/conflict/u) as unknown },
    ]);
  });
  it('holds a cycle that alternates conditions on two different fields while keeping an independent write', () => {
    const tagWhen = (op: 'has' | 'lacks') =>
      ({ kind: 'predicate', id: 'tag', field: 'tags', op, value: '#ready' }) as const;
    const priorityWhen = (value: 'A' | 'D') =>
      ({ kind: 'predicate', id: 'priority', field: 'priority', op: 'equals', value }) as const;
    const conditional = (
      id: string,
      test: RuleDefinition['when']['children'][number],
      action: RuleAction,
    ): RuleDefinition => ({
      ...rule(id, [action]),
      when: { ...rule(id, []).when, children: [test] },
    });
    const rules = [
      conditional('raise', tagWhen('has'), { id: 'raise', kind: 'setPriority', value: 'A' }),
      conditional('consume', priorityWhen('A'), {
        id: 'consume',
        kind: 'removeTag',
        value: '#ready',
      }),
      conditional('lower', tagWhen('lacks'), { id: 'lower', kind: 'setPriority', value: 'D' }),
      conditional('restore', priorityWhen('D'), { id: 'restore', kind: 'addTag', value: '#ready' }),
      rule('other', [{ id: 'note', kind: 'setText', field: 'description', value: 'Independent' }]),
    ];
    const result = reconcileRules(input(rules, [{ ...task, tags: ['#ready'] }]));
    expect(result.intents).toMatchObject([{ ruleId: 'other', field: 'description' }]);
    expect(result.issues.some((i) => i.message.includes('conflicting'))).toBe(true);
  });
  it('folds a reverse chain even when the first matching rule consumes its qualification', () => {
    const advance = (from: string, to: string): RuleDefinition => ({
      ...rule(from, [{ kind: 'setText', field: 'title', id: 'rename', value: to }]),
      when: {
        ...rule('', []).when,
        children: [{ kind: 'predicate', id: 'p', field: 'title', op: 'equals', value: from }],
      },
    });
    const entry = advance('Read', 'Draft'),
      qualify: RuleDefinition = {
        ...entry,
        when: {
          ...entry.when,
          children: [
            ...entry.when.children,
            { kind: 'predicate', id: 'tag', field: 'tags', op: 'has', value: '#apply' },
          ],
        },
        then: [...entry.then, { kind: 'removeTag', id: 'consume', value: '#apply' }],
      };
    const stages = ['Draft', ...Array.from({ length: 16 }, (_, i) => String(i)), 'Review', 'Final'];
    const rules = [
      ...stages
        .slice(1)
        .map((to, i) => advance(stages[i] ?? '', to))
        .reverse(),
      qualify,
    ];
    const data = input(rules, [{ ...task, tags: ['#apply'] }]);
    const result = reconcileRules(data);
    expect(result.issues).toEqual([]);
    expect(result.intents).toHaveLength(2);
    expect(result.intents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: 'title',
          ruleId: 'Review',
          before: 'Read',
          after: 'Final',
        }),
        expect.objectContaining({ field: 'tags', ruleId: 'Read', after: [] }),
      ]),
    );
    expect(reconcileRules({ ...data, inspectRule: 'Review' }).inspection?.changes).toEqual(['a']);
    expect(reconcileRules(input(rules, [{ ...task, title: 'Final' }])).intents).toEqual([]);
  });
  it('holds a rule that keeps moving the same date indefinitely', () => {
    const shift = rule('keep-moving', [
      {
        id: 'later',
        kind: 'setDate',
        field: 'due',
        mode: 'set',
        source: { source: 'task', field: 'due', offset: 1 },
      },
    ]);
    expect(reconcileRules(input([shift], [{ ...task, due: '2026-12-10' }]))).toEqual({
      intents: [],
      issues: [
        { ruleId: shift.id, nodeId: 'later', message: 'The rule did not reach a stable value.' },
      ],
    });
  });
  it('lets a one-shot condition settle before judging a repeated projected value a cycle', () => {
    const change = (id: string, from: string, to: string): RuleDefinition => ({
      ...rule(id, [{ kind: 'setText', field: 'title', id: 'set', value: to }]),
      when: {
        ...rule(id, []).when,
        children: [{ id: 'test', kind: 'predicate', field: 'title', op: 'equals', value: from }],
      },
    });
    const first = change('first', 'Read', 'Review'),
      other = change('once', 'Review', 'Read');
    const once: RuleDefinition = {
      ...other,
      when: {
        ...other.when,
        children: [
          ...other.when.children,
          { id: 't', kind: 'predicate', field: 'tags', op: 'lacks', value: '#seen' },
        ],
      },
      then: [...other.then, { id: 'tag', kind: 'addTag', value: '#seen' }],
    };
    const plan = reconcileRules(input([first, once]));
    expect(plan.issues).toEqual([]);
    expect(plan.intents).toMatchObject([{ ruleId: 'once', field: 'tags', after: ['#seen'] }]);
    expect(
      reconcileRules(input([first, once], [{ ...task, tags: ['#seen'] }])).intents,
    ).toMatchObject([{ ruleId: 'first', field: 'title', after: 'Review' }]);
  });
  it('previews every reachable date on a long dependency chain', () => {
    const propagate: RuleDefinition = {
      ...rule('due', [
        {
          id: 'set',
          kind: 'setDate',
          field: 'due',
          mode: 'set',
          source: { source: 'latestBlockerDue', offset: 1 },
        },
      ]),
      when: {
        ...rule('', []).when,
        children: [
          { id: 'condition', kind: 'predicate', field: 'blocking', op: 'equals', value: 'blocked' },
        ],
      },
    };
    const facts = Array.from({ length: 18 }, (_, i) => ({
      ...task,
      id: String(i),
      line: i,
      dependencyId: String(i),
      dependsOn: i === 0 ? [] : [String(i - 1)],
      ...(i === 0 && { due: '2026-12-01' }),
    }));
    const preview = reconcileRules({ ...input([propagate], facts), inspectRule: propagate.id });
    expect(preview.inspection?.changes).toEqual(facts.slice(1).map((f) => f.id));
    expect(preview.issues).toEqual([]);
  });
  it('allows independent tag requirements and starts every matching task’s own timer', () => {
    const rules = [
      rule('books', [{ kind: 'addTag', id: 't', value: '#books' }]),
      rule('review', [{ kind: 'addTag', id: 't', value: '#review' }]),
      rule('timer', [{ kind: 'startTimer', id: 'timer' }]),
    ];
    const items = [
      { ...task, id: 'z', line: 9, status: '/' },
      { ...task, id: 'a', line: 0, status: '/' },
    ];
    const result = reconcileRules(input(rules, items));
    expect(result.intents.filter((i) => i.field === 'running').map((i) => i.targetId)).toEqual([
      'a',
      'z',
    ]);
    expect(result.intents.filter((i) => i.field === 'tags')).toHaveLength(4);
    expect(result.issues).toEqual([]);
  });
  it('keeps completed and already running targets untouched while other tasks start', () => {
    const timer = rule('work', [{ kind: 'startTimer', id: 'start' }]);
    const done = { ...task, id: 'done', status: 'x' };
    const open = { ...task, id: 'open', line: 1 };
    const planned = reconcileRules(input([timer], [open, done]));
    expect(planned.intents).toMatchObject([{ targetId: 'open', field: 'running', after: true }]);
    const occupied = input([timer], [open, { ...done, running: true }]);
    expect(reconcileRules(occupied).intents).toMatchObject([
      { targetId: 'open', field: 'running', after: true },
    ]);
  });
  it('applies the final desired value of ordered actions to the same field only once', () => {
    const ordered = rule('order', [
      { kind: 'setPriority', id: 'mid', value: 'B' },
      { kind: 'setPriority', id: 'final', value: 'A' },
    ]);
    const first = reconcileRules(input([ordered]));
    expect(first.intents.map((i) => [i.before, i.after])).toEqual([['D', 'A']]);
    expect(reconcileRules(input([ordered], [{ ...task, priority: 'A' }])).intents).toEqual([]);
  });
  it('detects opposite set membership even if one rule initially emits no write', () => {
    expect(
      reconcileRules(
        input([
          rule('add', [{ id: 'one', kind: 'addTag', value: '#books' }]),
          rule('remove', [{ id: 'two', kind: 'removeTag', value: '#books' }]),
        ]),
      ).intents,
    ).toEqual([]);
  });
  it('uses the captured date and returns stable first-pass intents under permutations of independent rules', async () => {
    await fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: 0, max: 10 }), { minLength: 1, maxLength: 5 }),
        (ids) => {
          const rules = ids.map((n) =>
            rule(`r${n}`, [{ id: 'append', kind: 'addTag', value: `#book${n}` }]),
          );
          const a = reconcileRules(input(rules)),
            b = reconcileRules(input([...rules].reverse()));
          expect(a.intents.map((i) => i.ruleId).sort((a, b) => a.localeCompare(b))).toEqual(
            b.intents.map((i) => i.ruleId).sort((a, b) => a.localeCompare(b)),
          );
          expect(a.intents).toHaveLength(ids.length);
        },
      ),
      { numRuns: 25 },
    );
  });
});

it('does not pass a rejected parent date to a child in a dry run', () => {
  const parent = { ...task, start: '2026-03-04' };
  const child = { ...task, id: 'child', parentId: task.id, title: 'Child' };
  const set = rule('move', [
    {
      id: 'date',
      kind: 'setDate',
      field: 'due',
      mode: 'set',
      source: { source: 'fixed', day: '2026-03-01' },
    },
  ]);
  const copy = rule('copy', [
    {
      id: 'inherit',
      kind: 'setDate',
      field: 'scheduled',
      mode: 'set',
      source: { source: 'parent', field: 'due' },
    },
  ]);
  const inherited: RuleDefinition = {
    ...copy,
    when: {
      ...copy.when,
      children: [{ id: 'p', kind: 'predicate', field: 'title', op: 'equals', value: 'Child' }],
    },
  };
  const result = reconcileRules({
    ...input([set, inherited], [parent, child]),
    inspectRule: 'copy',
  });
  expect(result.inspection).toEqual({ matches: ['child'], changes: [] });
  expect(result.issues).toMatchObject([{ ruleId: 'move', nodeId: 'date' }]);
});

it('clears a temporary range refusal when another rule moves the start', () => {
  const due = rule('due', [
    {
      id: 'set',
      kind: 'setDate',
      field: 'due',
      mode: 'set',
      source: { source: 'fixed', day: '2026-03-01' },
    },
  ]);
  const start = rule('start', [
    {
      id: 'set',
      kind: 'setDate',
      field: 'start',
      mode: 'set',
      source: { source: 'fixed', day: '2026-02-28' },
    },
  ]);
  const result = reconcileRules({
    ...input([due, start], [{ ...task, start: '2026-03-04' }]),
    inspectRule: 'due',
  });
  expect(result.inspection?.changes).toEqual(['a']);
  expect(result.issues).toEqual([]);
});
