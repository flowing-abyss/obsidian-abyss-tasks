import { expect, it } from 'vitest';
import { checked, McpContext } from '../src/mcp/context';
import { McpOperations } from '../src/mcp/operations';
import { createProjects, findProjects, updateProjects } from '../src/mcp/projects';
import { expectDefined, useRealMoment } from './helpers';
import { mcpHarness } from './support/mcpHarness';

useRealMoment();
it('discovers the live vocabulary even before a project exists and validates the whole request', async () => {
  const { plugin, ctx } = await mcpHarness({ 'Tasks.md': '- [ ] Read #reading' });
  try {
    const schema = await findProjects(ctx, { schemaOnly: true });
    expect(schema).toMatchObject({
      tags: ['#reading'],
      schema: {
        statuses: expect.arrayContaining([expect.objectContaining({ id: 'status-1' })]) as unknown,
      },
    });
    await expect(
      createProjects(ctx, {
        key: 'a',
        items: [{ name: 'Try' }, { name: 'Bad', statusId: 'inbox' }],
      }),
    ).rejects.toMatchObject({
      code: 'INVALID_STATUS',
      details: { allowed: expect.any(Array) as unknown },
    });
    await expect(
      createProjects(ctx, {
        key: 'b',
        items: [{ name: 'Bad', properties: [{ fieldId: 'property:budget', value: false }] }],
      }),
    ).rejects.toMatchObject({ code: 'INVALID_FIELD' });
    expect(checked(await expectDefined(ctx.api.projects).list()).items).toHaveLength(0);
    expect(
      await createProjects(ctx, {
        key: 'c',
        items: [
          {
            name: 'Atlas',
            statusId: 'status-1',
            start: '2026-01-30',
            properties: [{ fieldId: 'property:budget', value: 0 }],
          },
        ],
      }),
    ).toMatchObject({ changed: 1 });
    const p = expectDefined(checked(await expectDefined(ctx.api.projects).list()).items[0]);
    const target = ctx.project(p);
    expect(
      await updateProjects(ctx, {
        key: 'd',
        changes: [{ target, shift: { days: 7, scope: 'project_only' } }],
      }),
    ).toMatchObject({ changed: 1 });
    expect(checked(await expectDefined(ctx.api.projects).get(p.target)).fields).toEqual(
      expect.arrayContaining([
        { fieldId: 'start', state: 'value', value: '2026-02-06' },
        { fieldId: 'property:budget', state: 'value', value: 0 },
      ]),
    );
    await expect(
      updateProjects(ctx, { key: 'e', changes: [{ target, set: { end: '2026-01-01' } }] }),
    ).rejects.toMatchObject({ code: 'STALE_PROJECT' });
  } finally {
    plugin.onunload();
  }
});
it('moves project boundaries and dated tasks together including children without changing undated tasks', async () => {
  const path = 'projects/Atlas.md';
  const { plugin, ctx, app } = await mcpHarness({
    [path]:
      '---\nstart: 2026-01-01\nend: 2026-02-01\n---\n- [ ] Root 📅 2026-01-04\n  - [ ] Child ⏳ 2026-01-05\n- [ ] No dates',
  });
  try {
    const target = ctx.project(
      expectDefined(checked(await expectDefined(ctx.api.projects).list()).items[0]),
    );
    expect(
      await updateProjects(ctx, {
        key: 'f',
        changes: [{ target, shift: { days: 7, scope: 'project_and_tasks' } }],
      }),
    ).toMatchObject({ outcome: 'changed' });
    const body = await app.vault.read(expectDefined(app.vault.getFileByPath(path)));
    for (const text of ['2026-01-08', '2026-02-08', '2026-01-11', '2026-01-12', '- [ ] No dates'])
      expect(body).toContain(text);
  } finally {
    plugin.onunload();
  }
});
it('preflights nested children before creating project files', async () => {
  const { plugin, ctx } = await mcpHarness({});
  try {
    await expect(
      createProjects(ctx, {
        key: 'test',
        items: [{ name: 'None', tasks: [{ title: 'Good', children: [{ title: 'Bad\0title' }] }] }],
      }),
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(checked(await expectDefined(ctx.api.projects).list()).items).toHaveLength(0);
  } finally {
    plugin.onunload();
  }
});
it('does not send a project write when disconnected during the schema read', async () => {
  const { plugin, ctx } = await mcpHarness({});
  const controller = new AbortController();
  const projectApi = expectDefined(ctx.api.projects);
  let reads = 0;
  const api = {
    ...ctx.api,
    projects: {
      ...projectApi,
      schema: async () => {
        const r = await projectApi.schema();
        if (++reads === 2) controller.abort();
        return r;
      },
    },
  };
  try {
    let journal: unknown;
    const queue = new McpOperations({
      load: () => journal,
      store: (x) => {
        journal = structuredClone(x);
      },
    });
    const call = new McpContext(queue.instrument(api), ctx.open, controller.signal);
    const input = { key: 'test', items: [{ name: 'Cancelled' }] };
    const result = await queue.write('create_projects', input, () => createProjects(call, input));
    expect(controller.signal.aborted).toBe(true);
    expect(journal).toEqual([]);
    expect(result).toMatchObject({ outcome: 'failed', code: 'CANCELLED' });
    expect(checked(await projectApi.list()).items).toHaveLength(0);
  } finally {
    plugin.onunload();
  }
});
it('keeps committed effects and recovery on failed receipts and never adds dependent tasks', async () => {
  const { plugin, ctx } = await mcpHarness({});
  const projectApi = expectDefined(ctx.api.projects);
  const api = {
    ...ctx.api,
    projects: {
      ...projectApi,
      create: async () => ({
        ok: false as const,
        error: { category: 'io' as const, code: 'IO_ERROR', message: 'Unverified' },
        effects: 'committed' as const,
        recovery: 'reconcile' as const,
      }),
    },
  };
  try {
    const result = await createProjects(new McpContext(api, ctx.open, ctx.signal), {
      key: 'test',
      items: [{ name: 'Test', tasks: [{ title: 'Child' }] }],
    });
    expect(result).toMatchObject({
      outcome: 'partial',
      committed: 1,
      effects: 'committed',
      recovery: 'reconcile',
    });
  } finally {
    plugin.onunload();
  }
});
