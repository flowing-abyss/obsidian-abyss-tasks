import { expect, it, vi } from 'vitest';
import { checked } from '../src/mcp/context';
import { createTasks, findTasks, updateTasks } from '../src/mcp/tasks';
import { expectDefined, useRealMoment } from './helpers';
import { mcpHarness } from './support/mcpHarness';

useRealMoment();
it('preserves the same-note move error even when the child is listed first', async () => {
  const path = 'projects/Atlas.md';
  const original = '- [ ] Sort\n  - [ ] Child\n';
  const { ctx, app, plugin } = await mcpHarness({ [path]: original });
  try {
    const project = ctx.project(
      expectDefined(checked(await expectDefined(ctx.api.projects).list()).items[0]),
    );
    const [root, child] = (await findTasks(ctx, { path })).tasks;
    const changes = [
      { target: expectDefined(child).ref, addTags: ['work'] },
      { target: expectDefined(root).ref, moveToProject: project },
    ];
    await expect(updateTasks(ctx, { key: 'same', changes })).rejects.toMatchObject({
      code: 'INVALID_MOVE',
    });
    expect(await app.vault.adapter.read(path)).toBe(original);
  } finally {
    plugin.onunload();
  }
});

it.each([true, false])(
  'rejects a project move with a separate descendant edit before touching any note (dryRun %s)',
  async (dryRun) => {
    const path = 'projects/Atlas.md';
    const original = '- [ ] Sort\n  - [ ] Child\n    - [ ] Nested\n- [ ] Other\n';
    const { ctx, app, plugin } = await mcpHarness({ [path]: '', 'source.md': original });
    try {
      const project = ctx.project(
        expectDefined(checked(await expectDefined(ctx.api.projects).list()).items[0]),
      );
      const [root, , nested, other] = (await findTasks(ctx, { path: 'source.md' })).tasks;
      const move = { target: expectDefined(root).ref, moveToProject: project };
      const edit = { target: expectDefined(nested).ref, addTags: ['work'] };
      const changes = [
        { target: expectDefined(other).ref, addComment: 'Independent' },
        ...(dryRun ? [move, edit] : [edit, move]),
      ];
      await expect(updateTasks(ctx, { key: 'mixed', changes, dryRun })).rejects.toMatchObject({
        code: 'MOVE_WITH_DESCENDANTS',
        message: expect.stringContaining('get_tasks') as unknown,
      });
      expect(await app.vault.adapter.read('source.md')).toBe(original);
      expect(await app.vault.adapter.read(path)).toBe('');
    } finally {
      plugin.onunload();
    }
  },
);

it.each([
  { rule: ' 🔁 every day', set: { status: 'done' as const } },
  { rule: '', set: { statusSymbol: 'x', recurrence: 'every day' } },
])(
  'does not split a recurring task between notes on completion with $set',
  async ({ rule, set }) => {
    const path = 'projects/Atlas.md';
    const original = `- [ ] Repeat${rule} 📅 2026-12-30\n`;
    const { ctx, app, plugin } = await mcpHarness({ [path]: '', 'source.md': original });
    try {
      const moveToProject = ctx.project(
        expectDefined(checked(await expectDefined(ctx.api.projects).list()).items[0]),
      );
      const target = expectDefined((await findTasks(ctx, { path: 'source.md' })).tasks[0]).ref;
      const changes = [{ target, set, moveToProject }];
      for (const dryRun of [true, false]) {
        await expect(updateTasks(ctx, { key: 'split', changes, dryRun })).rejects.toMatchObject({
          code: 'RECURRING_MOVE',
          message: expect.stringContaining('next occurrence') as unknown,
        });
        expect(await app.vault.adapter.read('source.md')).toBe(original);
        expect(await app.vault.adapter.read(path)).toBe('');
      }
    } finally {
      plugin.onunload();
    }
  },
);

it.each([
  { set: { status: 'in-progress' as const }, expected: '- [/] Repeat 🔁 every day 📅 2026-12-30' },
  { set: { status: 'done' as const, recurrence: null }, expected: '- [x] Repeat 📅 2026-12-30' },
])(
  'allows an independent child edit and a move without a new occurrence ($set)',
  async ({ set, expected }) => {
    const path = 'projects/Atlas.md';
    const original = '- [ ] Repeat 🔁 every day 📅 2026-12-30\n- [ ] Other\n  - [ ] Child\n';
    const { ctx, app, plugin } = await mcpHarness({ [path]: '', 'source.md': original });
    try {
      const moveToProject = ctx.project(
        expectDefined(checked(await expectDefined(ctx.api.projects).list()).items[0]),
      );
      const [root, , child] = (await findTasks(ctx, { path: 'source.md' })).tasks;
      const changes = [
        { target: expectDefined(root).ref, set, moveToProject },
        { target: expectDefined(child).ref, addTags: ['work'] },
      ];
      expect(await updateTasks(ctx, { key: 'independent', changes })).toMatchObject({
        outcome: 'changed',
        changed: 2,
      });
      expect(await app.vault.adapter.read('source.md')).toBe('- [ ] Other\n  - [ ] Child #work\n');
      expect(await app.vault.adapter.read(path)).toContain(expected);
    } finally {
      plugin.onunload();
    }
  },
);

it('adds tasks to an exact project in order and moves an Inbox root with its tagged subtree', async () => {
  const path = 'projects/Atlas.md';
  const { ctx, app, plugin } = await mcpHarness({
    [path]: '',
    'source.md': '- [ ] Sort\n  - [ ] Child #keep\n',
  });
  try {
    const project = ctx.project(
      expectDefined(checked(await expectDefined(ctx.api.projects).list()).items[0]),
    );
    const created = await createTasks(ctx, {
      key: 'create',
      destination: { project },
      items: [{ title: 'One' }, { title: 'Two' }],
    });
    expect(created).toMatchObject({ changed: 2 });
    const target = expectDefined(
      (await findTasks(ctx, { inbox: true, scope: 'roots', path: 'source.md' })).tasks[0],
    ).ref;
    const moved = await updateTasks(ctx, {
      key: 'move',
      changes: [{ target, moveToProject: expectDefined(created.project), addTags: ['work'] }],
    });
    expect(moved).toMatchObject({ changed: 1 });
    const body = await app.vault.read(expectDefined(app.vault.getFileByPath(path)));
    expect(body).toMatch(/Sort #work\n\s*- \[ \] Child #keep\n- \[ \] One\n- \[ \] Two/u);
    expect(await app.vault.read(expectDefined(app.vault.getFileByPath('source.md')))).not.toContain(
      'Sort',
    );
  } finally {
    plugin.onunload();
  }
});

it.each(['source changed', 'removal acknowledgement lost', 'copy acknowledgement lost'] as const)(
  'reports both endpoints and a possible duplicate when a move fails (%s)',
  async (race) => {
    const path = 'projects/Atlas.md';
    const original = '- [ ] Sort\n  - [ ] Child #keep\n';
    const { ctx, app, plugin } = await mcpHarness({ [path]: '', 'source.md': original });
    try {
      const project = ctx.project(
        expectDefined(checked(await expectDefined(ctx.api.projects).list()).items[0]),
      );
      const target = expectDefined(
        (await findTasks(ctx, { scope: 'roots', path: 'source.md' })).tasks[0],
      ).ref;
      const process = app.vault.process.bind(app.vault);
      vi.spyOn(app.vault, 'process').mockImplementation(async (file, edit) => {
        if (file.path === 'source.md' && race === 'source changed')
          await app.vault.modify(file, `${original}\n#external`);
        const result = await process(file, edit);
        if (
          (file.path === path && race === 'copy acknowledgement lost') ||
          (file.path === 'source.md' && race === 'removal acknowledgement lost')
        )
          throw new Error('Acknowledgement lost');
        return result;
      });
      const result = await updateTasks(ctx, {
        key: 'partial',
        changes: [{ target, moveToProject: project }],
      });
      expect(result).toMatchObject({
        outcome: race === 'source changed' ? 'partial' : 'unknown',
        effects: race === 'copy acknowledgement lost' ? 'unknown' : 'partial',
        recovery: 'reconcile',
        destinationCopy: race === 'copy acknowledgement lost' ? 'unknown' : 'committed',
        sourceRemoval: race === 'removal acknowledgement lost' ? 'unknown' : 'unchanged',
        possibleDuplicate: true,
        sourcePath: 'source.md',
        destinationPath: path,
      });
      expect(await app.vault.adapter.read(path)).toContain('Sort');
      expect((await app.vault.adapter.read('source.md')).includes('Sort')).toBe(
        race !== 'removal acknowledgement lost',
      );
    } finally {
      plugin.onunload();
    }
  },
);
