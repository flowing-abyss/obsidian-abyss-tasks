import { expect, it, vi } from 'vitest';
import { McpOperations } from '../src/mcp/operations';
import { expectDefined, useRealMoment } from './helpers';
import { mcpHarness } from './support/mcpHarness';

useRealMoment();
function operationsWithJournal() {
  let journal: unknown;
  return () =>
    new McpOperations({
      load: () => journal,
      store: (x) => {
        journal = structuredClone(x);
      },
    });
}
it('serializes multiple clients and deduplicates lost responses including after reload', async () => {
  const create = operationsWithJournal();
  const q = create(),
    order: string[] = [];
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = async () => {
    order.push('a');
    await wait;
    order.push('b');
    return { changed: 1 };
  };
  const second = async () => {
    order.push('c');
    return { changed: 2 };
  };
  const one = q.write('edit', { key: 'one', a: 1 }, first);
  const two = q.write('edit', { key: 'two' }, second);
  const again = q.write('edit', { a: 1, key: 'one' }, first);
  release();
  expect(await Promise.all([one, two, again])).toEqual([
    { changed: 1 },
    { changed: 2 },
    { changed: 1 },
  ]);
  await expect(q.write('edit', { key: 'one', a: 2 }, first)).rejects.toMatchObject({
    code: 'KEY_CONFLICT',
  });
  await expect(create().write('edit', { key: 'one', a: 1 }, first)).rejects.toMatchObject({
    code: 'RECONCILE',
  });
  expect(order).toEqual(['a', 'b', 'c']);
});
it('does not send writes if storage has failed or server has closed', async () => {
  let called = false;
  const q = new McpOperations({
    load: () => null,
    store: () => {
      throw new Error('full');
    },
  });
  const work = async () => {
    called = true;
    return {};
  };
  await expect(q.write('create', { key: 'new' }, work)).rejects.toThrow();
  q.stop();
  await expect(q.write('create', { key: 'new' }, work)).rejects.toThrow();
  expect(called).toBe(false);
});
it('limits replays to counts and retains unknown writes through cache churn', async () => {
  let journal: unknown;
  const q = new McpOperations({
    load: () => journal,
    store: (x) => {
      journal = structuredClone(x);
    },
  });
  const { plugin, ctx } = await mcpHarness({});
  const api = expectDefined(q.instrument(ctx.api).projects);
  let sent = 0;
  const work = async () => {
    sent++;
    await api.create({ name: 'Receipt', requestId: 'r', expiresAt: Date.now() + 1500 });
    return { outcome: 'unknown', changed: 1, tasks: [{ title: 'sensitive' }] };
  };
  const retry = () => q.write('create', { key: 'uncertain' }, work);
  try {
    await retry();
  } finally {
    plugin.onunload();
  }
  expect(await retry()).toEqual({ outcome: 'unknown', changed: 1 });
  for (let i = 0; i < 257; i++)
    await q.write('create', { key: String(i) }, async () => ({ outcome: 'changed', changed: 1 }));
  await expect(retry()).rejects.toMatchObject({ code: 'RECONCILE' });
  expect(sent).toBe(1);
  expect(JSON.stringify(journal)).not.toContain('sensitive');
});
it('records the outcome of an admitted operation while shutting down', async () => {
  let journal: unknown;
  const q = new McpOperations({
    load: () => journal,
    store: (x) => {
      journal = structuredClone(x);
    },
  });
  await q.write('edit', { key: 'one' }, async () => {
    q.stop();
    return { outcome: 'changed', changed: 1 };
  });
  expect(journal).toMatchObject([{ state: 'changed' }]);
});

it('expires settled writes even when the next call uses the same key', async () => {
  let journal: unknown;
  const queue = new McpOperations({
    load: () => journal,
    store: (x) => {
      journal = structuredClone(x);
    },
  });
  const clock = vi.spyOn(Date, 'now');
  try {
    await queue.write('edit', { key: 'prior' }, async () => ({ outcome: 'changed', changed: 1 }));
    clock.mockReturnValue(Date.now() + 86_400_001);
    expect(await queue.write('edit', { key: 'prior' }, async () => ({ outcome: 'noop' }))).toEqual({
      outcome: 'noop',
    });
  } finally {
    clock.mockRestore();
  }
});

it('does not replay a pre-merge dependency key through update_tasks after reload', async () => {
  const open = operationsWithJournal();
  const key = 'wire';
  const dependencies = { add: [{ blocker: 'a', dependent: 'b' }] };
  const write = vi.fn(async () => ({ outcome: 'changed', changed: 1 }));
  await open().write('update_dependencies', { key, ...dependencies }, write);
  await expect(open().write('update_tasks', { key, dependencies }, write)).rejects.toMatchObject({
    code: 'KEY_CONFLICT',
  });
  expect(write).toHaveBeenCalledTimes(1);
});
