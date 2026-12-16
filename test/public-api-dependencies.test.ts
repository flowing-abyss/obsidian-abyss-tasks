import { afterEach, expect, it, vi } from 'vitest';
import type { ApiResultV1, TaskDependencyChangeV1, TaskDtoV1 } from '../api';
import { runTaskFileMutation } from '../src/tasks/infrastructure/obsidian/taskFileMutationQueue';
import { deferred, expectDefined, flushMicrotasks, setVaultSource } from './helpers';
import { publicApiHarness, type PublicApiHarness } from './support/publicApiHarness';
const owners: PublicApiHarness[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const h of owners.splice(0)) h.dispose();
});
function ok<T>(value: ApiResultV1<T>): T {
  if (!value.ok) throw new Error(value.error.code);
  return value.value;
}
const expiresAt = Date.UTC(2026, 7, 1, 12) + 60000;
const endpoint = ({ target, revision }: TaskDtoV1) => ({ target, expectedRevision: revision });
const edge = (source: TaskDtoV1, dest: TaskDtoV1) => ({
  blocker: endpoint(source),
  dependent: endpoint(dest),
});
async function setup(content = '- [ ] A\n- [ ] B\n- [ ] C\n', other = '- [ ] D\n') {
  const h = await publicApiHarness({ 'a.md': content, 'b.md': other });
  owners.push(h);
  const api = h.client();
  const tasks = {
    ...api.tasks,
    dependencies: expectDefined(api.tasks.dependencies),
    previewDependencies: expectDefined(api.tasks.previewDependencies),
    editDependencies: expectDefined(api.tasks.editDependencies),
  };
  const lookup = async (title: string) => {
    const item = ok(await tasks.list()).items.find((t) => t.title === title);
    if (item === undefined) throw new Error(title);
    return item;
  };
  const change = async (patch: TaskDependencyChangeV1, requestId = 'edit') => {
    const preview = ok(await tasks.previewDependencies(patch));
    return { ...patch, expectedGeneration: preview.generation, requestId, expiresAt };
  };
  return { api, h, tasks, lookup, change };
}
it('edits a fork and join across files, reads both directions, replays and preserves the other branch', async () => {
  const { api, h, tasks, lookup, change } = await setup();
  expect(api.info.capabilities).toContain('tasks.dependencies');
  const a = await lookup('A'),
    b = await lookup('B'),
    c = await lookup('C'),
    d = await lookup('D');
  expect(ok(await tasks.dependencies(endpoint(a))).blocks).toEqual([]);
  const patch = { remove: [], add: [edge(a, b), edge(a, c), edge(b, d), edge(c, d)] };
  const writes = vi.spyOn(h.app.vault, 'process');
  const req = await change(patch);
  expect(writes).not.toHaveBeenCalled();
  const result = await tasks.editDependencies(req);
  expect(result).toMatchObject({ ok: true, receipt: { outcome: 'changed', effects: 'committed' } });
  for (const old of [a, b, c, d])
    expect(ok(await tasks.dependencies({ target: old.target })).task.target).toBe(old.target);
  const count = writes.mock.calls.length;
  expect(await tasks.editDependencies(req)).toEqual(result);
  expect(writes).toHaveBeenCalledTimes(count);
  expect(await tasks.editDependencies({ ...req, add: [edge(a, c)] })).toMatchObject({
    ok: false,
    error: { code: 'REQUEST_ID_REUSED' },
  });
  const graph = ok(await tasks.dependencies(endpoint(await lookup('D'))));
  expect(graph.activeBlockedByCount).toBe(2);
  expect(graph.blockedBy).toMatchObject([
    { state: 'active', task: { title: 'B' } },
    { state: 'active', task: { title: 'C' } },
  ]);
  const left = await lookup('A'),
    right = await lookup('B');
  const reverse = await change({ remove: [edge(left, right)], add: [edge(right, left)] }, 'flip');
  expect(await tasks.editDependencies(reverse)).toMatchObject({ ok: true });
  expect(ok(await tasks.dependencies(endpoint(await lookup('A'))))).toMatchObject({
    blocks: [{ task: { title: 'C' } }],
    blockedBy: [{ task: { title: 'B' } }],
  });
  expect(ok(await tasks.dependencies(endpoint(await lookup('D')))).activeBlockedByCount).toBe(2);
});
it('rejects invalid batches and intervening edits without a write', async () => {
  const { h, tasks, lookup, change } = await setup('- [ ] A 🆔 a\n- [ ] B ⛔ a\n');
  const a = await lookup('A'),
    b = await lookup('B'),
    d = await lookup('D');
  for (const add of [
    [],
    [edge(a, a)],
    [edge(b, a)],
    [edge(a, b)],
    [edge(b, d), edge(b, d)],
    [edge(b, d), edge(d, a)],
  ]) {
    expect(await tasks.previewDependencies({ add, remove: [] })).toMatchObject({ ok: false });
  }
  const before = await h.read('a.md');
  const req = await change({ add: [edge(b, d)], remove: [] });
  await h.external('b.md', '- [ ] D changed\n');
  expect(await tasks.editDependencies(req)).toMatchObject({
    ok: false,
    effects: 'unchanged',
    recovery: 'reread',
  });
  expect(await h.read('a.md')).toBe(before);
});
it('reports missing and ambiguous ids and completed prerequisites of nested tasks', async () => {
  const { tasks, lookup } = await setup(
    '- [x] A 🆔 a\n  - [ ] B ⛔ missing, dup, a\n- [ ] C 🆔 dup\n',
    '- [ ] D 🆔 dup\n',
  );
  const graph = ok(await tasks.dependencies(endpoint(await lookup('B'))));
  expect(graph.blockedBy).toEqual(
    expect.arrayContaining([
      { type: 'missing', dependencyId: 'missing' },
      { type: 'ambiguous', dependencyId: 'dup' },
      expect.objectContaining({ type: 'resolved', dependencyId: 'a', state: 'satisfied' }),
    ]),
  );
});
it('stops at the actual file queue when a different note changes after admission', async () => {
  const { tasks, lookup, h, change } = await setup();
  const original = await h.read('a.md');
  const untouched = await lookup('C');
  const req = await change({ add: [edge(await lookup('A'), await lookup('B'))], remove: [] });
  const gate = deferred<void>();
  const hold = runTaskFileMutation(h.app, 'a.md', () => gate.promise);
  const pending = tasks.editDependencies(req);
  await flushMicrotasks();
  await h.external('b.md', '- [ ] Other\n');
  gate.resolve();
  await hold;
  expect(await pending).toMatchObject({
    ok: false,
    error: { code: 'REVISION_CONFLICT' },
    effects: 'unchanged',
    recovery: 'reread',
  });
  expect(await h.read('a.md')).toEqual(original);
  expect(ok(await tasks.get(untouched.target))).toEqual(untouched);
});
it('preserves a concurrent edit identical to the queued candidate before the first write', async () => {
  const { tasks, lookup, h, change } = await setup('- [ ] A 🆔 a\n', '- [ ] B\n');
  const req = await change({ add: [edge(await lookup('A'), await lookup('B'))], remove: [] });
  const gate = deferred<void>();
  const hold = runTaskFileMutation(h.app, 'b.md', () => gate.promise);
  const reservation = vi.spyOn(h.authority, 'reserveMutation');
  const process = vi.spyOn(h.app.vault, 'process');
  const pending = tasks.editDependencies(req);
  const external = '- [ ] B ⛔ a\n';
  try {
    await vi.waitFor(() => {
      expect(reservation).toHaveBeenCalledOnce();
    });
    setVaultSource(h.app, 'b.md', external);
    expect(reservation.mock.calls[0]?.[0].find((source) => source.filePath === 'b.md')?.after).toBe(
      external,
    );
  } finally {
    gate.resolve();
    await hold;
  }
  const result = await pending;
  expect(await h.read('b.md')).toBe(external);
  expect(process).toHaveBeenCalledOnce();
  expect(result).toMatchObject({
    ok: false,
    error: { code: 'REVISION_CONFLICT' },
    effects: 'unchanged',
  });
});
it('does not undo a matching external edit to a file it never reached during rollback', async () => {
  const { tasks, lookup, h, change } = await setup('- [ ] A\n', '- [ ] B\n');
  const req = await change({ add: [edge(await lookup('A'), await lookup('B'))], remove: [] });
  const reservation = vi.spyOn(h.authority, 'reserveMutation');
  let external = '';
  vi.spyOn(h.app.vault, 'process').mockImplementationOnce(async (file, transform) => {
    const candidate = transform(await h.app.vault.read(file));
    await h.app.vault.modify(file, candidate);
    external = expectDefined(
      reservation.mock.calls[0]?.[0].find((source) => source.filePath === 'b.md'),
    ).after;
    setVaultSource(h.app, 'b.md', external);
    throw new Error('Failure after the first write');
  });
  const result = await tasks.editDependencies(req);
  expect(external).toContain('⛔');
  expect(await h.read('a.md')).toBe('- [ ] A\n');
  expect(await h.read('b.md')).toBe(external);
  expect(result).toMatchObject({ ok: false, effects: 'unknown', recovery: 'reconcile' });
});
it.each([
  '- [ ] A 🆔 a 🆔 b\n- [ ] B\n',
  '- [ ] A 🆔 bad.id\n- [ ] B\n',
  '- [ ] A\n  - [ ] B ⛔ c ⛔ d\n- [ ] C 🆔 c\n- [ ] D 🆔 d\n',
  '- [ ] A\n- [ ] B ⛔ bad.id\n',
])('rejects uneditable dependency metadata before preview or write: %s', async (content) => {
  const { tasks, h } = await setup(content);
  const [a, b] = ok(await tasks.list()).items;
  const patch = { add: [edge(expectDefined(a), expectDefined(b))], remove: [] };
  const process = vi.spyOn(h.app.vault, 'process');
  const invalid = { ok: false, error: { code: 'INVALID_DEPENDENCY' } };
  expect(await tasks.previewDependencies(patch)).toMatchObject(invalid);
  const { generation } = ok(await tasks.dependencies(endpoint(expectDefined(a))));
  expect(
    await tasks.editDependencies({
      ...patch,
      expectedGeneration: generation,
      requestId: 'invalid',
      expiresAt,
    }),
  ).toMatchObject({ ...invalid, effects: 'unchanged' });
  expect(process).not.toHaveBeenCalled();
  expect(await h.read('a.md')).toBe(content);
});
it('does not present a duplicate ID owner as a proven blocker', async () => {
  const { tasks, lookup } = await setup('- [ ] A 🆔 dup\n- [ ] B 🆔 dup\n- [ ] C ⛔ dup\n');
  expect(ok(await tasks.dependencies(endpoint(await lookup('A')))).blocks).toEqual([
    { type: 'ambiguous', dependencyId: 'dup' },
  ]);
});
it.each([
  ['- [ ] A 🆔 a\n- [ ] B ⛔ a\n', '- [ ] C 🆔 a\n', 'B'],
  ['- [ ] A 🆔 a\n- [ ] B 🆔 a\n', '- [ ] C ⛔ a\n', 'A'],
])(
  'protects undisclosed neighbors and counts during exclusion refresh: %s',
  async (visible, hidden, title) => {
    const { tasks, lookup, h } = await setup(visible, hidden);
    const b = endpoint(await lookup(title));
    const pending = deferred<void>(),
      read = h.app.vault.cachedRead.bind(h.app.vault);
    vi.spyOn(h.app.vault, 'cachedRead').mockImplementation(async (file) => {
      if (file.path === 'b.md') await pending.promise;
      return read(file);
    });
    const refresh = h.index.refreshSourceExclusion(
      (source) => source.filePath === 'b.md',
      (path) => path === 'b.md',
    );
    await flushMicrotasks();
    try {
      expect(await tasks.dependencies(b)).toMatchObject({ ok: false });
    } finally {
      pending.resolve();
      await refresh;
    }
  },
);
it('refuses bad input and stale handles, reports uncertain effects and replays without a second write', async () => {
  const { tasks, lookup, h, change } = await setup();
  const a = await lookup('A'),
    b = await lookup('B');
  const req = await change({ add: [edge(a, b)], remove: [] });
  const mutation = vi.spyOn(h.service, 'editDependencies').mockResolvedValue({
    type: 'partial',
    result: { type: 'io-error', cause: 'repository-error', contentState: 'unknown' },
    files: ['a.md'],
  });
  expect(await tasks.editDependencies(req, { signal: AbortSignal.abort() })).toMatchObject({
    ok: false,
    error: { code: 'ABORTED' },
  });
  expect(await tasks.editDependencies({ ...req, remove: [edge(a, b)] })).toMatchObject({
    ok: false,
    error: { code: 'INVALID_ARGUMENT' },
  });
  expect(await tasks.dependencies({ target: a.target, expectedRevision: 'stale' })).toMatchObject({
    ok: false,
    error: { code: 'REVISION_CONFLICT' },
  });
  expect(mutation).not.toHaveBeenCalled();
  const result = await tasks.editDependencies(req);
  expect(result).toMatchObject({ ok: false, effects: 'unknown', recovery: 'reconcile' });
  expect(await tasks.editDependencies(req)).toEqual(result);
  expect(mutation).toHaveBeenCalledTimes(1);
});

it('bounds the resulting direct connections, allowing a swap at the limit', async () => {
  const links = Array.from({ length: 500 }, (_, i) => `- [ ] Item ${i} ⛔ b\n`).join('');
  const { tasks, lookup } = await setup(`- [ ] A\n- [ ] B 🆔 b\n${links}`);
  const a = await lookup('A'),
    b = await lookup('B'),
    item = await lookup('Item 0');
  const add = [edge(a, b)];
  expect(await tasks.previewDependencies({ add, remove: [] })).toMatchObject({
    ok: false,
    error: { code: 'RESOURCE_LIMIT' },
  });
  expect(await tasks.previewDependencies({ add, remove: [edge(b, item)] })).toMatchObject({
    ok: true,
  });
});
