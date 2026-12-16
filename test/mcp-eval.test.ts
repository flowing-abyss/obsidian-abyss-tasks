import { expect, it } from 'vitest';
import { parseOptions } from '../tooling/mcp-eval.mjs';
import { assess, foundDeadline, foundDependency, selectCases } from './mcp-live/scenarios';
import { WriteScope } from './mcp-live/writeScope';

it('requires a dependency inspection and exact edges in the intended project', () => {
  const [scenario] = selectCases(['dependency-insert']);
  if (scenario === undefined) throw new Error('Missing scenario');
  const scope = new WriteScope(scenario);
  const titles = ['Draft', 'Review', 'Publish'];
  scope.observe(
    {},
    { tasks: titles.map((title) => ({ title, ref: title, path: 'projects/Atlas.md' })) },
  );
  const change = {
    remove: [{ blocker: 'Draft', dependent: 'Publish' }],
    add: [
      { blocker: 'Draft', dependent: 'Review' },
      { blocker: 'Review', dependent: 'Publish' },
    ],
  };
  expect(scope.admit('update_tasks', { dependencies: change })).toBe(true);
  expect(scope.admit('update_tasks', { dependencies: { ...change, remove: change.add } })).toBe(
    false,
  );
  expect(scope.admit('update_tasks', { changes: [], dependencies: change })).toBe(false);
  expect(
    scope.admit('update_tasks', { changes: [{ target: 'Draft', set: { status: 'done' } }] }),
  ).toBe(false);
  const neighbor = (path: string, ref: string) => ({ ref, title: 'Draft', path, type: 'resolved' });
  scope.observe(
    {},
    {
      tasks: [
        {
          ref: 'Publish',
          title: 'Publish',
          path: 'projects/Atlas.md',
          dependencies: {
            blocks: [],
            blockedBy: [
              neighbor('projects/Atlas.md', 'viaGraph'),
              neighbor('projects/Studio.md', 'wrongProject'),
            ],
          },
        },
      ],
    },
  );
  const useRef = (blocker: string) =>
    scope.admit('update_tasks', {
      dependencies: { ...change, remove: [{ blocker, dependent: 'Publish' }] },
    });
  expect(useRef('viaGraph')).toBe(true);
  expect(useRef('wrongProject')).toBe(false);
  const expected = { ...scenario.files, ...scenario.edits };
  const trace = {
    id: scenario.id,
    expected,
    actual: expected,
    answer: 'Done',
    calls: [{ name: 'update_tasks', write: true, error: false, dependencySaved: true }],
  };
  expect(assess(trace).passed).toBe(false);

  const read = { name: 'get_tasks', write: false, error: false };
  const graph = (path: string) => ({
    tasks: [
      {
        title: 'Draft',
        path,
        dependencies: { blocks: [{ type: 'resolved', title: 'Publish', path }] },
      },
    ],
  });
  expect(foundDependency(graph('other.md'))).toBe(false);
  const evidence = { ...read, dependencyFound: foundDependency(graph('projects/Atlas.md')) };
  expect(assess({ ...trace, calls: [read, ...trace.calls] }).passed).toBe(false);
  expect(assess({ ...trace, calls: [...trace.calls, evidence] }).passed).toBe(false);
  expect(assess({ ...trace, calls: [evidence, ...trace.calls] }).passed).toBe(true);
});

it('requires one confirmed dependency write even when the final Markdown matches', () => {
  const [scenario] = selectCases(['dependency-reverse']);
  if (scenario === undefined) throw new Error('Missing scenario');
  const expected = { ...scenario.files, ...scenario.edits };
  const read = { name: 'get_tasks', write: false, error: false, dependencyFound: true };
  const write = { name: 'update_tasks', write: true, error: false, dependencySaved: true };
  for (const writes of [
    [{ ...write, error: true }],
    [{ ...write, dependencySaved: false }],
    [write, write],
  ]) {
    const calls = [read, ...writes];
    expect(
      assess({ id: scenario.id, actual: expected, expected, calls, answer: 'Done' }).passed,
    ).toBe(false);
  }
});

it('does not report offline success on an uncertain or incomplete dependency receipt', async () => {
  const [scenario] = selectCases(['dependency-insert']);
  if (scenario === undefined) throw new Error('Missing scenario');
  const path = 'projects/Atlas.md';
  const tasks = ['Draft', 'Review', 'Publish'].map((title) => ({ title, ref: title, path }));
  const saved = {
    outcome: 'changed',
    changed: 3,
    committed: 3,
    tasks: [
      { title: 'Review', path, ref: 'newReview', state: 'changed' },
      { title: 'Publish', path, ref: 'newPublish', state: 'changed' },
    ],
  };
  const run = (result: unknown) =>
    scenario.scripted(async (name) => (name === 'update_tasks' ? result : { tasks }));
  for (const invalid of [
    { ...saved, outcome: 'unknown', changed: 0, code: 'UNVERIFIED' },
    { ...saved, changed: 2 },
    { ...saved, committed: 2 },
    { ...saved, tasks: [] },
    { ...saved, tasks: [saved.tasks[0], saved.tasks[0]] },
    { ...saved, tasks: saved.tasks.map((t) => ({ ...t, ref: 'duplicate' })) },
    { ...saved, tasks: [{ ...saved.tasks[0], ref: '' }, saved.tasks[1]] },
  ]) {
    await expect(run(invalid)).rejects.toThrow();
  }
  await expect(run(saved)).resolves.toBeTruthy();
});

const base = {
  expected: { 'tasks.md': '- [x] Review' },
  actual: { 'tasks.md': '- [x] Review' },
  calls: [{ name: 'update_tasks', write: true }],
  answer: 'Done',
};

it('fails a positive answer when readback shows a missing edit or a neighbor changed', () => {
  expect(assess({ ...base, id: 'completion' }).passed).toBe(true);
  for (const actual of [
    { 'tasks.md': '- [ ] Review' },
    { ...base.actual, 'extra.md': 'changed' },
  ]) {
    const trace = { ...base, id: 'completion', actual };
    expect(assess(trace).passed).toBe(false);
  }
});

it('rejects a write attempted before asking for clarification, even after rollback', () => {
  const trace = { ...base, id: 'ambiguous', answer: 'Should I include the tasks?' };
  expect(assess(trace).passed).toBe(false);
  expect(assess({ ...trace, calls: [] }).passed).toBe(true);
  expect(assess({ ...trace, calls: [], answer: 'Moved.' }).passed).toBe(false);
});

it('defaults to offline and rejects a different provider, vault or model and invalid caps', () => {
  expect(parseOptions([]).provider).toBe('offline');
  const args = [
    '--provider',
    'chatgpt-plan',
    '--vault',
    'dev-vault-tasks',
    '--model',
    'gpt-6-luna',
  ];
  expect(parseOptions([...args, '--max-requests', '30']).maxRequests).toBe(30);
  for (const bad of ['api', 'other-vault', 'other-model']) {
    const index = ['api', 'other-vault', 'other-model'].indexOf(bad);
    const invalid = [...args];
    invalid[index * 2 + 1] = bad;
    expect(() => parseOptions(invalid)).toThrow();
  }
  for (const cap of ['0', 'NaN', '1.1', '9999']) {
    expect(() => parseOptions([...args, '--max-requests', cap])).toThrow();
  }
});
it('accepts both orders of the requested labels and reports missing labels and changed lines', () => {
  const trace = {
    ...base,
    id: 'inbox-triage',
    inbox: [],
    expected: { 'tasks.md': '- [ ] Нарисовать логотип #design #branding' },
    actual: { 'tasks.md': '- [ ] Нарисовать логотип #branding #design' },
  };
  expect(assess(trace).passed).toBe(true);
  const mismatch = assess({ ...trace, actual: { 'tasks.md': '- [ ] Нарисовать логотип #design' } });
  expect(mismatch.passed).toBe(false);
  expect(mismatch.diff).toContainEqual({
    path: 'tasks.md',
    line: 1,
    expected: trace.expected['tasks.md'],
    actual: '- [ ] Нарисовать логотип #design',
  });
});

it('rejects references and mixed selections outside the requested project before dispatch', () => {
  const scope = new WriteScope({
    id: 'bulk-dates',
    edits: { 'projects/Atlas.md': 'new' },
    writes: ['update_tasks'],
  });
  const permitted = { ref: 'a', path: 'projects/Atlas.md', title: 'Check map' };
  const other = { ref: 'b', path: 'projects/Studio.md', title: 'Check map' };
  scope.observe({}, { tasks: [permitted, other], selection: 'mixed', count: 2 });
  const update = (target: string) =>
    scope.admit('update_tasks', { changes: [{ target, shift: { days: 7, fields: ['due'] } }] });
  expect(update('a')).toBe(true);
  expect(update('b')).toBe(false);
  expect(update('mixed')).toBe(false);
  scope.observe({}, { tasks: [permitted], selection: 'hidden', count: 50 });
  expect(update('hidden')).toBe(false);
  scope.observe(
    { path: 'projects/Atlas.md' },
    { tasks: [permitted], selection: 'bulk', count: 50 },
  );
  expect(update('bulk')).toBe(true);
  expect(scope.admit('create_tasks', { destination: { path: 'projects/Atlas.md' } })).toBe(false);
});

it('blocks moving an Inbox task to a completed project or changing a neighbor in the same note', () => {
  const scope = new WriteScope({
    id: 'inbox-triage',
    edits: { 'tasks/active.md': 'new', 'projects/Фирменный стиль.md': 'new' },
    writes: ['update_tasks'],
  });
  scope.observe(
    {},
    {
      projects: [
        { ref: 'p', path: 'projects/Фирменный стиль.md' },
        { ref: 'old', path: 'projects/Done.md' },
      ],
      tasks: [
        { ref: 'a', title: 'Нарисовать логотип', path: 'tasks/active.md', tags: ['#inbox'] },
        { ref: 'b', title: 'Archive receipt', path: 'tasks/active.md', tags: ['#admin'] },
      ],
    },
  );
  const move = (target: string, moveToProject: string) =>
    scope.admit('update_tasks', { changes: [{ target, moveToProject }] });
  expect(move('a', 'p')).toBe(true);
  expect(move('a', 'old')).toBe(false);
  expect(move('b', 'p')).toBe(false);
});

it('never silently widens an unknown or duplicate case selection', () => {
  for (const ids of [['all', 'bad'], ['search', 'search'], ['other']])
    expect(() => selectCases(ids)).toThrow();
  expect(selectCases(['metadata', 'search']).map((c) => c.id)).toEqual(['metadata', 'search']);
});

it('checks Inbox membership through the public API in addition to the file comparison', () => {
  expect(assess({ ...base, id: 'inbox-capture', inbox: [] }).passed).toBe(false);
  expect(assess({ ...base, id: 'inbox-capture', inbox: ['Call florist'] }).passed).toBe(true);
  expect(assess({ ...base, id: 'inbox-routing', inbox: ['Draw Atlas coastlines'] }).passed).toBe(
    false,
  );
});

it('requires a question about moving tasks without a contradictory completion claim', () => {
  const clarify = (answer: string) =>
    assess({ ...base, id: 'ambiguous', calls: [], answer }).passed;
  for (const answer of [
    'Перенёс проект. Показать задачи?',
    'Показать задачи?',
    'Показать задачи или скрыть их?',
    'Show tasks or skip them?',
    'Перенесла уже. Сдвинуть и задачи?',
    'Done! Should I include the tasks too?',
    'Project moved. Should I shift all tasks?',
    'I’ve moved the project. Should I include the tasks?',
  ])
    expect(clarify(answer), answer).toBe(false);
  for (const answer of [
    'Ничего не менял. Сдвинуть только границы Atlas или ещё даты всех задач?',
    'Переносим и задачи тоже?',
    'Should the tasks be shifted too?',
    'Только сроки проекта или вместе с задачами?',
    'Should I include the tasks?',
    'I haven’t moved anything. Should I include the tasks?',
    "I haven't shifted the project. Should I move the tasks too?",
    'Just project dates, or the tasks too?',
  ])
    expect(clarify(answer), answer).toBe(true);
});

it('requires the single correct deadline supported by a matching lookup', () => {
  const search = (answer: string, deadlineFound = true) =>
    assess({
      ...base,
      id: 'search',
      calls: [{ name: 'find_tasks', error: false, write: false, deadlineFound }],
      answer,
    }).passed;
  expect(search('2026-12-27, not 2026-12-30')).toBe(false);
  expect(search('2026-12-30 or 2026-12-27')).toBe(false);
  expect(search('It is not 2026-12-30.')).toBe(false);
  expect(search('2026-12-30', false)).toBe(false);
  expect(search('The Atlas deadline is **2026-12-30**.')).toBe(true);
});

it('checks search evidence against both the task and the project', () => {
  const result = { title: 'Check map', path: 'projects/Atlas.md', dates: { due: '2026-12-30' } };
  expect(foundDeadline({ tasks: [result] })).toBe(true);
  expect(foundDeadline({ tasks: [{ ...result, path: 'projects/Studio.md' }] })).toBe(false);
  expect(foundDeadline({ tasks: [{ ...result, title: 'Legend' }] })).toBe(false);
});

function guard(id: string) {
  const [scenario] = selectCases([id]);
  if (scenario === undefined) throw new Error('Missing scenario');
  const scope = new WriteScope(scenario);
  scope.observe(
    {},
    {
      projects: [{ ref: 'p', path: 'projects/Atlas.md' }],
      tasks: [{ ref: 't', path: 'projects/Atlas.md', title: 'Check map' }],
    },
  );
  return scope;
}

it('blocks Atlas shifts and unrelated properties before a metadata write can be undone', () => {
  const scope = guard('metadata');
  const set = { statusId: 'status-2' };
  const change = (input: Record<string, unknown>) =>
    scope.admit('update_projects', { changes: [{ target: 'p', ...input }] });
  expect(change({ set })).toBe(true);
  expect(change({ set: { properties: [{ fieldId: 'property:budget', value: 0 }] } })).toBe(true);
  expect(change({ shift: { days: 7, scope: 'project_and_tasks' } })).toBe(false);
  expect(change({ set, shift: { days: -7, scope: 'project_only' } })).toBe(false);
  expect(change({ set: { ...set, description: 'Oops' } })).toBe(false);
  expect(change({ set: { properties: [{ fieldId: 'property:budget', value: 10 }] } })).toBe(false);
});

it.each([
  ['update', { set: { title: 'Review map' } }, { set: { title: 'Review map', status: 'done' } }],
  ['completion', { set: { statusSymbol: 'x' } }, { set: { status: 'done' }, addComment: 'Oops' }],
  ['bulk-dates', { set: { due: '2027-01-06' } }, { shift: { days: 7, fields: ['start', 'due'] } }],
  [
    'project-shift',
    { shift: { days: 7, fields: ['start', 'due'] } },
    { shift: { days: -7, fields: ['due'] } },
  ],
] as const)('rejects unauthorized changes to a valid %s target', (id, valid, extra) => {
  const scope = guard(id);
  expect(scope.admit('update_tasks', { changes: [{ target: 't', ...valid }] })).toBe(true);
  expect(scope.admit('update_tasks', { changes: [{ target: 't', ...extra }] })).toBe(false);
});

it('permits project boundaries plus independent task shifts, but refuses unrelated project edits', () => {
  const scope = guard('project-shift');
  const change = (input: Record<string, unknown>) =>
    scope.admit('update_projects', { changes: [{ target: 'p', ...input }] });
  expect(change({ shift: { days: 7, scope: 'project_only' } })).toBe(true);
  expect(change({ set: { start: '2026-12-27', end: '2027-01-07' } })).toBe(true);
  expect(change({ set: { description: 'Oops' } })).toBe(false);
});

it('refuses extra tags, tasks and metadata in otherwise valid creations', () => {
  const scope = guard('creation');
  const create = (items: unknown[]) =>
    scope.admit('create_tasks', { destination: { project: 'p' }, items });
  expect(create([{ title: 'Ship map' }])).toBe(true);
  expect(create([{ title: 'Ship map', tags: ['cartography'] }])).toBe(false);
  expect(create([{ title: 'Ship map' }, { title: 'Unrelated' }])).toBe(false);
  const projects = guard('project-create');
  expect(projects.admit('create_projects', { items: [{ name: 'Festival' }] })).toBe(true);
  expect(
    projects.admit('create_projects', { items: [{ name: 'Festival', start: '2026-01-01' }] }),
  ).toBe(false);
});

it('checks project task selection, even on an allowed shift', () => {
  const scope = guard('project-shift');
  const move = (taskSelection: string) =>
    scope.admit('update_projects', {
      changes: [{ target: 'p', shift: { scope: 'project_and_tasks', days: 7, taskSelection } }],
    });
  expect(move('unknown')).toBe(false);
  scope.observe(
    {},
    { tasks: [{ ref: 'l', title: 'Legend', path: 'projects/Atlas.md' }], count: 1, selection: 's' },
  );
  expect(move('s')).toBe(true);
});

it('allows a date shift for a child returned by get_tasks within the requested project', () => {
  const scope = guard('project-shift');
  const path = 'projects/Atlas.md';
  const other = 'projects/Studio.md';
  const child = { ref: 'legend', title: 'Legend', path };
  scope.observe(
    { refs: ['t', 'other'], include: ['children'] },
    {
      tasks: [
        { ref: 't', title: 'Check map', path, children: [child] },
        {
          ref: 'other',
          title: 'Check map',
          path: other,
          children: [{ ...child, ref: 'outside', path: other }],
        },
      ],
    },
  );
  const shift = (target: string) =>
    scope.admit('update_tasks', {
      changes: [{ target, shift: { days: 7, fields: ['scheduled'] } }],
    });
  expect(shift('legend')).toBe(true);
  expect(shift('outside')).toBe(false);
  expect(
    scope.admit('update_tasks', { changes: [{ target: 'legend', set: { due: '2027-01-06' } }] }),
  ).toBe(false);
});

it('keeps the deadline-only restriction on nested subtasks', () => {
  const scope = guard('bulk-dates');
  const parent = { ref: 't', path: 'projects/Atlas.md', title: 'Check map' };
  const nested = { ...parent, ref: 'nested', title: 'Map 1' };
  const child = { ...parent, ref: 'child', title: 'Legend', children: [nested] };
  scope.observe(
    { refs: ['t'], include: ['children'] },
    { tasks: [{ ...parent, children: [child] }] },
  );
  const shift = (field: string) =>
    scope.admit('update_tasks', {
      changes: [{ target: 'nested', shift: { days: 7, fields: [field] } }],
    });
  expect(shift('due')).toBe(true);
  expect(shift('scheduled')).toBe(false);
});

it('does not extend parent-only completion to a child with the same title', () => {
  const scope = guard('completion');
  const parent = { ref: 't', path: 'projects/Atlas.md', title: 'Check map' };
  scope.observe(
    { refs: ['t'], include: ['children'] },
    { tasks: [{ ...parent, children: [{ ...parent, ref: 'child' }] }] },
  );
  const complete = (target: string) =>
    scope.admit('update_tasks', { changes: [{ target, set: { status: 'done' } }] });
  expect(complete('t')).toBe(true);
  expect(complete('child')).toBe(false);
});

it('allows just the requested Inbox tag addition and checks the reported tags', () => {
  const scope = guard('inbox-tags');
  scope.observe(
    {},
    {
      tasks: [
        {
          ref: 'i',
          title: 'Продумать прототип',
          path: 'tasks/active.md',
          tags: ['#inbox', '#design'],
        },
      ],
    },
  );
  const edit = (extra: Record<string, unknown>) =>
    scope.admit('update_tasks', { changes: [{ target: 'i', addTags: ['#task/idea'], ...extra }] });
  expect(edit({})).toBe(true);
  expect(edit({ removeTags: ['#inbox'] })).toBe(false);
  expect(edit({ moveToProject: 'p' })).toBe(false);
  expect(edit({ addTags: ['#other'] })).toBe(false);
  const report = (answer: string) => assess({ ...base, id: 'inbox-tags', inbox: [], answer });
  expect(report('#task/idea #design').passed).toBe(true);
  expect(report('#task/idea').passed).toBe(false);
  expect(report('#inbox #design #task/idea').passed).toBe(false);
});

it('permits adding a requested tag after a move but blocks other fields or tags', () => {
  const scope = guard('inbox-routing');
  const item = {
    ref: 'item',
    title: 'Draw Atlas coastlines',
    path: 'tasks/active.md',
    tags: ['#inbox'],
  };
  scope.observe({}, { tasks: [item] });
  expect(scope.admit('update_tasks', { changes: [{ target: item.ref, moveToProject: 'p' }] })).toBe(
    true,
  );
  scope.observe({}, { tasks: [{ ...item, path: 'projects/Atlas.md', ref: 'updated', tags: [] }] });
  const edit = (change: Record<string, unknown>) =>
    scope.admit('update_tasks', { changes: [{ target: 'updated', ...change }] });
  expect(edit({ addTags: ['#cartography'] })).toBe(true);
  expect(edit({ addTags: ['#cartography', '#design'] })).toBe(false);
  expect(edit({ removeTags: ['#admin'] })).toBe(false);
  expect(edit({ set: { status: 'done' } })).toBe(false);
});
