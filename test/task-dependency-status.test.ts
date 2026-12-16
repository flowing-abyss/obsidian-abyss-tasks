import { expect, it, onTestFinished } from 'vitest';
import type { ApiResultV1, TaskDtoV1 } from '../api';
import { StatusCatalog } from '../src/tasks/domain/StatusCatalog';
import { expectDefined } from './helpers';
import { publicApiHarness } from './support/publicApiHarness';

function ok<T>(result: ApiResultV1<T>): T {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function endpoint({ target, revision }: TaskDtoV1) {
  return { target, expectedRevision: revision };
}

async function setup(content: string) {
  const h = await publicApiHarness({ 'a.md': content });
  onTestFinished(() => {
    h.dispose();
  });
  const { tasks } = h.client();
  const dependencies = expectDefined(tasks.dependencies);
  const items = ok(await tasks.list()).items;
  const at = (line: number) => expectDefined(items.find((task) => task.source.line === line));
  return { h, tasks, at, dependencies };
}

it.each([
  ['- [ ] Draft ❌ 2026-01-02 🆔 a\n  - [ ] Publish ⛔ a\n', 'cancelled', 'open'],
  ['- [ ] Draft 🆔 a\n  - [/] Publish ❌ 2026-01-02 ⛔ a\n', 'open', 'cancelled'],
  ['- [ ] Draft 🆔 a\n  - [ ] Publish ❌ 2026-02-30 ⛔ a\n', 'open', 'cancelled'],
])('respects authored cancellation in both directions for %s', async (source, from, to) => {
  const { at, dependencies, h } = await setup(source);
  expect(ok(await dependencies(endpoint(at(1))))).toMatchObject({
    task: { status: to },
    blockedBy: [{ state: 'satisfied', task: { status: from } }],
    activeBlockedByCount: 0,
  });
  expect(ok(await dependencies(endpoint(at(0)))).blocks).toMatchObject([
    { state: 'satisfied', task: { status: to } },
  ]);
  const nodes = h.index.listNodes();
  expect(nodes.map(({ node }) => node.status)).toEqual([from, to]);
  expect(h.index.dependencyLinks(expectDefined(nodes[1]).target).activeBlockedByCount).toBe(0);
});

it('preserves a cancelled sibling when adding a link to the second of two identical subtasks', async () => {
  const source =
    '- [ ] Draft 🆔 a\n- [ ] Book\n  - [ ] Superseded ❌ 2026-01-02\n  - [ ] Review\n  - [ ] Review\n';
  const { at, dependencies, tasks, h } = await setup(source);
  const change = {
    add: [{ blocker: endpoint(at(0)), dependent: endpoint(at(4)) }],
    remove: [],
  };
  const preview = ok(await expectDefined(tasks.previewDependencies)(change));
  const result = await expectDefined(tasks.editDependencies)({
    ...change,
    expectedGeneration: preview.generation,
    requestId: 'link',
    expiresAt: Date.UTC(2026, 7, 1, 12, 1),
  });
  expect(result).toMatchObject({ ok: true, receipt: { effects: 'committed' } });
  expect(await h.read('a.md')).toEqual(
    '- [ ] Draft 🆔 a\n- [ ] Book\n  - [ ] Superseded ❌ 2026-01-02\n  - [ ] Review\n  - [ ] Review ⛔ a\n',
  );
  expect(ok(await tasks.get(at(2).target)).status).toBe('cancelled');
  expect(ok(await dependencies({ target: at(3).target })).blockedBy).toEqual([]);
  expect(ok(await dependencies({ target: at(4).target })).activeBlockedByCount).toBe(1);
});

it('reclassifies an unstamped checkbox without reactivating a cancelled prerequisite', async () => {
  const { at, dependencies, h } = await setup(
    '- [-] Draft 🆔 a\n- [-] Review ❌ 2026-01-02 🆔 b\n- [ ] Publish ⛔ a, b\n',
  );
  expect(ok(await dependencies(endpoint(at(2)))).activeBlockedByCount).toBe(0);
  h.index.setStatusCatalog(
    new StatusCatalog([{ id: 'custom', symbol: '-', type: 'in-progress', defaultForType: true }]),
  );
  expect(ok(await dependencies({ target: at(2).target }))).toMatchObject({
    blockedBy: [
      { state: 'active', task: { status: 'in-progress' } },
      { state: 'satisfied', task: { status: 'cancelled' } },
    ],
    activeBlockedByCount: 1,
  });
  expect(h.index.listNodes({ statuses: ['cancelled'] }).map(({ node }) => node.title)).toEqual([
    'Review',
  ]);
});
