import { expect, it } from 'vitest';
import { checked } from '../src/mcp/context';
import { createTasks, findTasks, updateTasks } from '../src/mcp/tasks';
import { expectDefined, useRealMoment } from './helpers';
import { mcpHarness } from './support/mcpHarness';

useRealMoment();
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
