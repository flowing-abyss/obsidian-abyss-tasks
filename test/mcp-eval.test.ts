import { expect, it } from 'vitest';
import { parseOptions } from '../tooling/mcp-eval.mjs';
import { assess, selectCases } from './mcp-live/scenarios';
import { WriteScope } from './mcp-live/writeScope';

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
  const update = (target: string) => scope.admit('update_tasks', { changes: [{ target }] });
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
    edits: { 'tasks/active.md': 'new', 'projects/Live.md': 'new' },
    writes: ['update_tasks'],
  });
  scope.observe(
    {},
    {
      projects: [
        { ref: 'p', path: 'projects/Live.md' },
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
