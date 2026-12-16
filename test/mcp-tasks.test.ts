import { afterEach, expect, it } from 'vitest';
import { McpContext } from '../src/mcp/context';
import { createTasks, findTasks, getTasks, taskItemSchema, updateTasks } from '../src/mcp/tasks';
import type { TaskBehaviorSettings } from '../src/tasks/application/TaskBehaviorSettings';
import { StatusCatalog } from '../src/tasks/domain/StatusCatalog';
import { expectDefined, useRealMoment } from './helpers';
import { publicApiHarness, type PublicApiHarness } from './support/publicApiHarness';

useRealMoment();
const owners: PublicApiHarness[] = [];
afterEach(() => {
  for (const owner of owners.splice(0)) owner.dispose();
});

async function setup(
  content: string | Record<string, string>,
  inbox: TaskBehaviorSettings['inbox'] = { mode: 'both', tag: '#inbox', removeTagOnAssign: true },
) {
  const h = await publicApiHarness(typeof content === 'string' ? { 'a.md': content } : content, {
    provision: true,
    behaviorSettings: () => ({
      taskPrefix: '#general',
      applyTaskPrefixToSubtasks: false,
      inbox,
      taskLifecycle: { addCreatedDate: false, addCompletionDate: false },
      recurrence: { newOccurrencePlacement: 'after', removeScheduledDate: false },
    }),
  });
  owners.push(h);
  h.clock(Date.now());
  const api = h.client();
  await api.ready();
  const ctx = new McpContext(
    api,
    () => {
      const worker = h.client();
      const apply = expectDefined(worker.tasks.apply);
      return {
        ...worker,
        tasks: {
          ...worker.tasks,
          apply: (input, options) => {
            h.clock(Date.now());
            return apply(input, options);
          },
        },
      };
    },
    new AbortController().signal,
  );
  return { h, ctx };
}

it('reads exact occurrences, pages and Inbox roots without widening a search', async () => {
  const { ctx } = await setup(
    '- [ ] First #inbox 🆔 shared\n  - [ ] Child #ops 📅 2026-12-30\n- [ ] Other #ops 🆔 shared\n',
  );
  expect((await findTasks(ctx, { inbox: true, scope: 'roots' })).tasks).toHaveLength(1);
  const page = await findTasks(ctx, { path: 'a.md', limit: 1 });
  expect(page.tasks).toMatchObject([{ line: 1, title: 'First' }]);
  const next = await findTasks(ctx, { cursor: expectDefined(page.cursor) });
  expect(next.tasks).toMatchObject([{ line: 2, title: 'Child' }]);
  expect(next.tasks[0]?.parent).toBeTypeOf('string');
  expect(
    (
      await findTasks(ctx, {
        query: 'Child',
        scope: 'subtasks',
        tagsAll: ['ops'],
        dates: [{ field: 'due', from: '2026-12-30' }],
      })
    ).tasks,
  ).toMatchObject([{ line: 2 }]);
  expect((await findTasks(ctx, { path: 'a.md', line: 4 })).tasks).toHaveLength(0);
  expect(
    (await findTasks(ctx, { path: 'a.md', line: 2, authoredId: 'shared' })).tasks,
  ).toHaveLength(0);
  const ambiguous = await findTasks(ctx, { authoredId: 'shared', collect: true });
  expect(ambiguous.tasks).toHaveLength(2);
  expect(ambiguous.selection).toBeUndefined();
  expect((await findTasks(ctx, { query: 'Other', collect: true })).selection).toBeUndefined();
});

it('allows fields with a text query and still applies the Inbox filter', async () => {
  const { ctx } = await setup('- [ ] Sort A #inbox\n- [ ] Sort B #outside\n- [ ] Other #inbox\n');
  const result = await findTasks(ctx, { inbox: true, query: 'Sort', fields: 'all' });
  expect(result.tasks).toMatchObject([{ title: 'Sort A' }]);
  expect(await findTasks(ctx, { path: 'a.md' })).not.toHaveProperty('inboxPolicy');
});

it.each([
  { mode: 'tag', removeTagOnAssign: true, tags: ['#keep', '#task/idea'], remaining: 0 },
  {
    mode: 'tag',
    removeTagOnAssign: false,
    tags: ['#task/inbox', '#keep', '#task/idea'],
    remaining: 1,
  },
  { mode: 'both', removeTagOnAssign: true, tags: ['#keep', '#task/idea'], remaining: 0 },
  { mode: 'untagged', removeTagOnAssign: false, tags: ['#task/idea'], remaining: 0 },
] as const)(
  'reports tags after adding a tag without moving ($mode, auto-remove $removeTagOnAssign)',
  async ({ mode, removeTagOnAssign, tags, remaining }) => {
    const original = mode === 'untagged' ? '- [ ] Sort\n' : '- [ ] Sort #task/inbox #keep\n';
    const { ctx, h } = await setup(original, { mode, tag: '#task/inbox', removeTagOnAssign });
    const inbox = await findTasks(ctx, { inbox: true, scope: 'roots' });
    expect(inbox.inboxPolicy).toEqual({
      mode,
      removeTagOnAssign,
      ...(mode !== 'untagged' && { serviceTag: '#task/inbox' }),
    });
    const target = expectDefined(inbox.tasks[0]).ref;
    const request = { key: 'tag', changes: [{ target, addTags: ['#task/idea'] }] };
    const preview = await updateTasks(ctx, { ...request, dryRun: true });
    expect(preview['tasks']).toMatchObject([{ tags }]);
    expect(await h.read('a.md')).toBe(original);
    const saved = await updateTasks(ctx, request);
    expect(await h.read('a.md')).toBe(`- [ ] Sort ${tags.join(' ')}\n`);
    expect((await findTasks(ctx, { inbox: true })).tasks).toHaveLength(remaining);
    expect(saved['tasks']).toMatchObject([{ state: 'changed', tags }]);
  },
);

it('shifts 501 selected occurrences exactly once across a page boundary', async () => {
  const { h, ctx } = await setup(
    Object.fromEntries(
      Array.from({ length: 501 }, (_, i) => [`a/${i}.md`, `- [ ] Item ${i} 📅 2026-12-30\n`]),
    ),
  );
  const found = await findTasks(ctx, { folder: 'a', collect: true, limit: 2 });
  expect(found.tasks).toHaveLength(2);
  expect(found.count).toBe(501);
  const result = await updateTasks(ctx, {
    key: 'all',
    changes: [{ target: expectDefined(found.selection), shift: { days: 7, fields: ['due'] } }],
  });
  expect(result.changed).toBe(501);
  for (let i = 0; i < 501; i++)
    expect(await h.read(`a/${i}.md`)).toBe(`- [ ] Item ${i} 📅 2027-01-06\n`);
});

it('previews and shifts siblings and roots in the same file, preserving unrelated dates', async () => {
  const original =
    '- [ ] Parent 🛫 2026-12-01 📅 2026-12-29\n  - [ ] One 📅 2026-12-30\n  - [ ] Two 📅 2026-12-31\n- [ ] Other 📅 2027-01-01\n- [ ] Empty\n';
  const { h, ctx } = await setup(original);
  const target = expectDefined((await findTasks(ctx, { path: 'a.md', collect: true })).selection);
  const changes = [{ target, shift: { days: 7, fields: ['due' as const] } }];
  expect(await updateTasks(ctx, { key: 'shift', dryRun: true, changes })).toMatchObject({
    planned: 4,
    skipped: 1,
  });
  expect(await h.read('a.md')).toBe(original);
  expect(await updateTasks(ctx, { key: 'shift', changes })).toMatchObject({
    changed: 4,
    skipped: 1,
  });
  expect(await h.read('a.md')).toBe(
    '- [ ] Parent 🛫 2026-12-01 📅 2027-01-05\n  - [ ] One 📅 2027-01-06\n  - [ ] Two 📅 2027-01-07\n- [ ] Other 📅 2027-01-08\n- [ ] Empty\n',
  );
});

it('applies creation policy once per independent tree and preserves sibling order', async () => {
  const { ctx, h } = await setup('- [ ] Neighbor\n');
  expect(
    await createTasks(ctx, {
      key: 'new',
      destination: 'inbox',
      items: [{ title: 'First', children: [{ title: 'Child' }] }, { title: 'Second' }],
    }),
  ).toMatchObject({ changed: 2 });
  expect(await createTasks(ctx, { key: 'ordinary', items: [{ title: 'Normal' }] })).toMatchObject({
    changed: 1,
  });
  expect((await findTasks(ctx, { inbox: true, scope: 'roots' })).tasks.map((t) => t.title)).toEqual(
    ['Neighbor', 'First', 'Second'],
  );
  expect(await h.read('a.md')).toMatch(/First.*\n\s*- \[ \] Child.*\n- \[ \].*Second/u);
  expect(await h.read('a.md')).toContain('#general');
});

it('binds comments to their exact owner through a rename and completion', async () => {
  const { ctx, h } = await setup(
    '- [ ] Root\n  - [ ] Same\n    - 2026-08-01: Equal\n  - [ ] Same [cost:: 5]\n    - 2026-08-01: Equal\n',
  );
  const [a, b] = (await findTasks(ctx, { scope: 'subtasks' })).tasks;
  const target = expectDefined(b).ref;
  const details = await getTasks(ctx, {
    refs: [target],
    include: ['comments', 'statuses', 'activity'],
  });
  const ref = expectDefined(details.tasks[0]?.comments?.[0]).ref;
  await expect(
    updateTasks(ctx, {
      key: 'wrong',
      changes: [{ target: expectDefined(a).ref, editComment: { ref, text: 'Revised' } }],
    }),
  ).rejects.toMatchObject({ code: 'COMMENT_OWNER' });
  expect(
    await updateTasks(ctx, {
      key: 'right',
      changes: [
        {
          target,
          editComment: { ref, text: 'Revised' },
          set: { title: 'Fixed', status: 'done' },
          addTags: ['ops'],
        },
      ],
    }),
  ).toMatchObject({ changed: 1 });
  expect(await h.read('a.md')).toContain('- [ ] Same\n    - 2026-08-01: Equal');
  expect(await h.read('a.md')).toMatch(
    /- \[x\] Fixed \[cost:: 5\].*#ops.*\n\s*- 2026-08-01: Revised/u,
  );
});

it('refuses stale targets before changing a different file', async () => {
  const { ctx, h } = await setup({ 'a.md': '- [ ] One\n', 'b.md': '- [ ] Two\n' });
  const { tasks } = await findTasks(ctx, {});
  await h.external('b.md', '- [ ] Edited\n');
  await expect(
    updateTasks(ctx, {
      key: 'stale',
      changes: tasks.map((t) => ({ target: t.ref, set: { status: 'done' } })),
    }),
  ).rejects.toThrow();
  expect(await h.read('a.md')).toBe('- [ ] One\n');
  await expect(getTasks(ctx, { refs: [expectDefined(tasks[1]).ref] })).rejects.toThrow();
});

it('guards unselected children from deletion even through an exact completion symbol', async () => {
  const original = '- [ ] Parent 🏁 delete\n  - [ ] Child\n';
  const { ctx, h } = await setup(original);
  const root = expectDefined((await findTasks(ctx, { scope: 'roots' })).tasks[0]);
  expect(
    await updateTasks(ctx, {
      key: 'guard',
      changes: [{ target: root.ref, set: { statusSymbol: 'x' } }],
    }),
  ).toMatchObject({ skipped: 1, code: 'WOULD_REMOVE_UNSELECTED_CHILDREN' });
  expect(await h.read('a.md')).toBe(original);
});

it('distinguishes a committed comment from a blocked completion', async () => {
  const { ctx, h } = await setup('- [ ] Task ⛔ block\n- [ ] Blocker 🆔 block\n');
  const target = expectDefined((await findTasks(ctx, {})).tasks[0]).ref;
  expect(
    await updateTasks(ctx, {
      key: 'blocked',
      changes: [{ target, addComment: 'Only once', set: { status: 'done' } }],
    }),
  ).toMatchObject({ outcome: 'partial', code: 'DEPENDENCY_BLOCKED' });
  expect((await h.read('a.md')).match(/Only once/gu)).toHaveLength(1);
  expect(await h.read('a.md')).toContain('- [ ] Task');
});

it('continues a large sibling selection through content-plan capacity changes', async () => {
  const text = Array.from(
    { length: 32 },
    (_, i) => `  - [ ] Child ${i} ${'x'.repeat(900)} 📅 2026-12-30\n`,
  ).join('');
  const { h, ctx } = await setup(`- [ ] Root\n${text}`);
  const target = expectDefined(
    (await findTasks(ctx, { path: 'a.md', scope: 'subtasks', collect: true })).selection,
  );
  const result = await updateTasks(ctx, {
    key: 'children',
    changes: [{ target, shift: { days: 7, fields: ['due'] } }],
  });
  expect(result.changed, JSON.stringify({ ...result, tasks: [] })).toBe(32);
  expect(await h.read('a.md')).toBe(`- [ ] Root\n${text.replaceAll('2026-12-30', '2027-01-06')}`);
});
it('reports a new recurrence separately from the removed original', async () => {
  const { ctx, h } = await setup('- [ ] Repeat 🔁 every day 📅 2026-12-30 🏁 delete\n');
  const target = expectDefined((await findTasks(ctx, {})).tasks[0]).ref;
  expect(
    await updateTasks(ctx, { key: 'next', changes: [{ target, set: { status: 'done' } }] }),
  ).toMatchObject({
    changed: 1,
    tasks: [{ removed: true, next: { dates: { due: '2026-12-31' } } }],
  });
  expect((await h.read('a.md')).match(/Repeat/gu)).toHaveLength(1);
});

it('preflights conflicting shifts and unknown status symbols for the entire batch', async () => {
  const original = '- [ ] First 📅 2026-12-30\n- [ ] Second\n';
  const { ctx, h } = await setup(original);
  const { tasks } = await findTasks(ctx, { path: 'a.md' });
  const first = expectDefined(tasks[0]).ref,
    second = expectDefined(tasks[1]).ref;
  await expect(
    updateTasks(ctx, {
      key: 'conflict',
      changes: [{ target: first, set: { due: null }, shift: { days: 2, fields: ['due'] } }],
    }),
  ).rejects.toMatchObject({ code: 'CONFLICTING_CHANGE' });
  await expect(
    updateTasks(ctx, {
      key: 'symbol',
      changes: [
        { target: first, addTags: ['ops'] },
        { target: second, set: { statusSymbol: 'λ' } },
      ],
    }),
  ).rejects.toMatchObject({ code: 'UNSUPPORTED_STATUS' });
  expect(await h.read('a.md')).toBe(original);
});

it('preserves links through edits of the child refs returned by get_tasks', async () => {
  const { ctx, h } = await setup(
    '- [ ] Parent\n  - [ ] Old [owner:: Ada] `[code:: sample]` [[Topic]] [link](https://example.net)\n',
  );
  const root = expectDefined((await findTasks(ctx, { scope: 'roots' })).tasks[0]).ref;
  const details = await getTasks(ctx, { refs: [root], include: ['children'] });
  const target = expectDefined(details.tasks[0]?.children?.[0]).ref;
  expect(
    await updateTasks(ctx, {
      key: 'child',
      changes: [{ target, set: { title: 'New' }, addChildren: ['Inside'] }],
    }),
  ).toMatchObject({ changed: 1 });
  expect(await h.read('a.md')).toContain('New [owner:: Ada] [[Topic]] [link](https://example.net)');
  expect(await h.read('a.md')).toContain('Inside');
});

it('creates into an explicit section and returns references for the final lines after prepending', async () => {
  const { ctx, h } = await setup('# Plan\n- [ ] Neighbor\n');
  const result = await createTasks(ctx, {
    key: 'section',
    destination: { path: 'a.md', heading: '# Plan', position: 'top' },
    items: [{ title: 'One' }, { title: 'Two' }],
  });
  expect(result).toMatchObject({ changed: 2, tasks: [{ line: 2 }, { line: 3 }] });
  expect(await h.read('a.md')).toMatch(/One.*\n- \[ \].*Two.*\n- \[ \] Neighbor/u);
});

it('rejects a cursor used for a different list of detail references', async () => {
  const { ctx } = await setup('- [ ] A\n- [ ] B\n');
  const refs = (await findTasks(ctx, {})).tasks.map((t) => t.ref);
  const page = await getTasks(ctx, { refs, limit: 1 });
  const cursor = String(page['cursor']);
  refs.reverse();
  await expect(getTasks(ctx, { refs, limit: 1, cursor })).rejects.toMatchObject({
    code: 'STALE_CURSOR',
  });
});

it('completes children first and removes a fully selected deleting root', async () => {
  const { ctx, h } = await setup('- [ ] Parent 🏁 delete\n  - [ ] Child\n');
  const target = expectDefined((await findTasks(ctx, { path: 'a.md', collect: true })).selection);
  expect(
    await updateTasks(ctx, { key: 'complete', changes: [{ target, set: { status: 'done' } }] }),
  ).toMatchObject({ changed: 2, tasks: [{ removed: true }, { removed: true }] });
  expect(await h.read('a.md')).not.toContain('Child');
});

it('rejects invalid child text, recurrence and oversized task trees before creating projects', () => {
  expect(
    taskItemSchema.safeParse({ title: 'OK', children: [{ title: 'Child', comments: ['   '] }] })
      .success,
  ).toBe(false);
  expect(
    taskItemSchema.safeParse({
      title: 'OK',
      children: [{ title: 'Child', recurrence: 'every nonsense' }],
    }).success,
  ).toBe(false);
  expect(
    taskItemSchema.safeParse({
      title: 'OK',
      children: Array.from({ length: 500 }, () => ({ title: 'Child' })),
    }).success,
  ).toBe(false);
});

it('rechecks native Inbox membership even when the task itself has not changed', async () => {
  const behavior = {
    taskPrefix: '',
    applyTaskPrefixToSubtasks: false,
    inbox: { mode: 'tag' as const, tag: '#inbox', removeTagOnAssign: true },
    taskLifecycle: { addCreatedDate: false, addCompletionDate: false },
    recurrence: { newOccurrencePlacement: 'after' as const, removeScheduledDate: false },
  };
  const original = '- [ ] Sort #inbox\n';
  const h = await publicApiHarness({ 'a.md': original }, { behaviorSettings: () => behavior });
  owners.push(h);
  h.clock(Date.now());
  const ctx = new McpContext(h.client(), () => h.client(), new AbortController().signal);
  const target = expectDefined(
    (await findTasks(ctx, { inbox: true, scope: 'roots', collect: true })).selection,
  );
  behavior.inbox.tag = '#later';
  await expect(
    updateTasks(ctx, { key: 'triage', changes: [{ target, addTags: ['ops'] }] }),
  ).rejects.toMatchObject({ code: 'STALE_REF' });
  expect(await h.read('a.md')).toBe(original);
});

it('does not widen the frozen selection to include newly matching tasks', async () => {
  const { ctx, h } = await setup({ 'a.md': '- [ ] Original #ops\n', 'b.md': 'Unrelated\n' });
  const target = expectDefined(
    (await findTasks(ctx, { tagsAll: ['ops'], collect: true })).selection,
  );
  await h.external('b.md', '- [ ] New #ops\n');
  expect(
    await updateTasks(ctx, { key: 'frozen', changes: [{ target, addTags: ['processed'] }] }),
  ).toMatchObject({ changed: 1 });
  expect(await h.read('a.md')).toContain('#processed');
  expect(await h.read('b.md')).toBe('- [ ] New #ops\n');
});

it.each([true, false])(
  'verifies a committed retained status with unavailable snapshots only by exact readback (available %s)',
  async (available) => {
    const { ctx, h } = await setup('- [ ] First\n- [ ] Neighbor\n');
    const base = ctx.api.tasks;
    let dispatched = 0;
    let waiting = true;
    const wrapped: typeof ctx.api.tasks = {
      ...base,
      setStatus: async (input, options) => {
        const result = await base.setStatus(input, options);
        dispatched++;
        if (!result.ok) return result;
        const receipt = result.receipt;
        return {
          ok: true,
          receipt: {
            ...receipt,
            original: { target: receipt.original.target, state: 'retained' },
            snapshots: 'unavailable',
            recovery: 'reread',
            warnings: [{ code: 'RESULT_SNAPSHOT_UNAVAILABLE', message: 'Read again.' }],
          },
        };
      },
      get: async (target, options) => {
        if (dispatched > 0 && waiting) {
          waiting = false;
          return {
            ok: false,
            error: { code: 'INCOMPLETE_READ', category: 'unavailable', message: 'Still indexing.' },
          };
        }
        if (dispatched > 0 && !available)
          return {
            ok: false,
            error: {
              code: 'STALE_TARGET',
              category: 'unavailable',
              message: 'Lost correspondence.',
            },
          };
        return base.get(target, options);
      },
    };
    const client = new McpContext({ ...ctx.api, tasks: wrapped }, ctx.open, ctx.signal);
    const target = expectDefined((await findTasks(client, { path: 'a.md', line: 1 })).tasks[0]).ref;
    const result = await updateTasks(client, {
      key: 'status',
      changes: [{ target, set: { due: '2026-12-30', statusSymbol: 'x' } }],
    });
    expect(result).toMatchObject(
      available ? { outcome: 'changed', changed: 1 } : { outcome: 'unknown', unknown: 1 },
    );
    expect(await h.read('a.md')).toBe('- [x] First 📅 2026-12-30\n- [ ] Neighbor\n');
    expect(dispatched).toBe(1);
  },
);

it('keeps subtree search discovery-only when a root matches through a child', async () => {
  const { ctx } = await setup('- [ ] Parent\n  - [ ] Needle\n');
  const result = await findTasks(ctx, {
    query: 'Needle',
    matchScope: 'subtree',
    scope: 'roots',
    collect: true,
  });
  expect(result.tasks).toMatchObject([{ title: 'Parent' }]);
  expect(result.selection).toBeUndefined();
  expect(result).toMatchObject({ selectionComplete: false });
});

it('counts unchanged nodes in a mixed tag plan separately from changed children', async () => {
  const { ctx, h } = await setup('- [ ] Parent #ops\n  - [ ] One #ops\n  - [ ] Two\n');
  const target = expectDefined((await findTasks(ctx, { path: 'a.md', collect: true })).selection);
  const changes = [{ target, addTags: ['ops'] }];
  const preview = await updateTasks(ctx, { key: 'mixed', dryRun: true, changes });
  const result = await updateTasks(ctx, { key: 'mixed', changes });
  expect(result).toMatchObject({
    changed: 1,
    committed: 1,
    noop: 2,
    tasks: [
      { state: 'noop', stages: [] },
      { state: 'noop', stages: [] },
      { state: 'changed', stages: ['content'] },
    ],
  });
  expect(preview).toMatchObject({ planned: 1, noop: 2 });
  expect(await h.read('a.md')).toBe('- [ ] Parent #ops\n  - [ ] One #ops\n  - [ ] Two #ops\n');
});

it('stops before deleting a parent that gained a comment after a child completed', async () => {
  const { ctx, h } = await setup('- [ ] Parent 🏁 delete\n  - [ ] Child\n');
  const base = ctx.api.tasks;
  let inserted = false;
  const wrapped: typeof base = {
    ...base,
    get: async (target, options) => {
      const read = await base.get(target, options);
      if (!inserted && read.ok && read.value.title === 'Child' && read.value.status === 'done') {
        inserted = true;
        const parent = expectDefined((await findTasks(ctx, { scope: 'roots' })).tasks[0]).ref;
        const saved = await updateTasks(ctx, {
          key: 'manual',
          changes: [{ target: parent, addComment: 'Keep' }],
        });
        expect(saved).toMatchObject({ changed: 1 });
      }
      return read;
    },
  };
  const client = new McpContext({ ...ctx.api, tasks: wrapped }, ctx.open, ctx.signal);
  const target = expectDefined(
    (await findTasks(client, { path: 'a.md', collect: true })).selection,
  );
  const result = await updateTasks(client, {
    key: 'complete',
    changes: [{ target, set: { status: 'done' } }],
  });
  expect(inserted).toBe(true);
  expect(result).toMatchObject({
    outcome: 'partial',
    code: 'STALE_REF',
    changed: 1,
    notStarted: 1,
  });
  const body = await h.read('a.md');
  expect(body).toContain('- [ ] Parent');
  expect(body).toContain('- [x] Child');
  expect(body).toContain('Keep');
});

it('continues a mixed sibling completion with unchanged comments and a deleting child', async () => {
  const { ctx, h } = await setup(
    '- [ ] Parent\n  - [ ] One\n    - 2026-08-01: Keep\n  - [ ] Two 🏁 delete\n  - [ ] Three\n',
  );
  const target = expectDefined(
    (await findTasks(ctx, { scope: 'subtasks', collect: true })).selection,
  );
  const result = await updateTasks(ctx, {
    key: 'siblings',
    changes: [{ target, addTags: ['ops'], set: { status: 'done' } }],
  });
  expect(result).toMatchObject({ outcome: 'changed', changed: 3 });
  const body = await h.read('a.md');
  expect(body).toContain('- [x] One #ops');
  expect(body).toContain('- [x] Three #ops');
  expect(body).toContain('Keep');
  expect(body).not.toContain('Two');
});

it('continues past a recurring sibling and leaves a new occurrence open', async () => {
  const { ctx, h } = await setup(
    '- [ ] Parent\n  - [ ] One #ops\n  - [ ] Repeat #ops 🔁 every day 📅 2026-12-30\n',
  );
  const target = expectDefined(
    (await findTasks(ctx, { scope: 'subtasks', collect: true })).selection,
  );
  const result = await updateTasks(ctx, {
    key: 'next',
    changes: [{ target, addTags: ['ops'], set: { status: 'done' } }],
  });
  expect(result).toMatchObject({
    outcome: 'changed',
    changed: 2,
    noop: 0,
    tasks: [{ stages: ['status'] }, { stages: ['status'], next: { dates: { due: '2026-12-31' } } }],
  });
  const body = await h.read('a.md');
  expect(body).toContain('- [x] One #ops');
  expect(body).toContain('- [x] Repeat #ops');
  expect(body).toContain('- [ ] Repeat #ops');
});

it('stops after a deleting child when an unselected sibling gains a description', async () => {
  const { ctx, h } = await setup(
    '- [ ] Parent\n  - [ ] First #batch\n  - [ ] Other\n  - [ ] Last #batch 🏁 delete\n',
  );
  const base = ctx.api.tasks;
  const wrapped: typeof base = {
    ...base,
    complete: async (input, options) => {
      const result = await base.complete(input, options);
      if (result.ok && result.receipt.original.state === 'removed') {
        const other = expectDefined((await findTasks(ctx, { query: 'Other' })).tasks[0]).ref;
        const saved = await updateTasks(ctx, {
          key: 'manual',
          changes: [{ target: other, set: { description: 'Keep' } }],
        });
        expect(saved).toMatchObject({ changed: 1 });
      }
      return result;
    },
  };
  const client = new McpContext({ ...ctx.api, tasks: wrapped }, ctx.open, ctx.signal);
  const target = expectDefined(
    (await findTasks(client, { tagsAll: ['batch'], collect: true })).selection,
  );
  const result = await updateTasks(client, {
    key: 'complete',
    changes: [{ target, set: { status: 'done' } }],
  });
  expect(result).toMatchObject({
    outcome: 'partial',
    code: 'STALE_REF',
    changed: 1,
    notStarted: 1,
  });
  const body = await h.read('a.md');
  expect(body).toContain('- [ ] First');
  expect(body).not.toContain('Last');
  expect(body).toContain('Keep');
});

it.each([{ status: 'open' as const }, { due: '2026-12-30' }])(
  'preserves a deleting parent when a child is only assigned %j',
  async (set) => {
    const { ctx, h } = await setup('- [ ] Parent 🏁 delete\n  - [ ] Child\n');
    const [parent, child] = (await findTasks(ctx, { path: 'a.md' })).tasks;
    const changes = [
      { target: expectDefined(parent).ref, set: { status: 'done' as const } },
      { target: expectDefined(child).ref, set },
    ];
    const preview = await updateTasks(ctx, { key: 'mixed', dryRun: true, changes });
    const result = await updateTasks(ctx, { key: 'mixed', changes });
    expect(result).toMatchObject({
      skipped: 1,
      code: 'WOULD_REMOVE_UNSELECTED_CHILDREN',
      changed: set.due === undefined ? 0 : 1,
    });
    expect(preview).toMatchObject({ skipped: 1, code: 'WOULD_REMOVE_UNSELECTED_CHILDREN' });
    expect(await h.read('a.md')).toBe(
      `- [ ] Parent 🏁 delete\n  - [ ] Child${set.due === undefined ? '' : ' 📅 2026-12-30'}\n`,
    );
  },
);

it('counts explicit done symbols on descendants even when the parent comes first', async () => {
  const { ctx, h } = await setup('- [ ] Parent 🏁 delete\n  - [ ] Child\n');
  const [parent, child] = (await findTasks(ctx, { path: 'a.md' })).tasks;
  const result = await updateTasks(ctx, {
    key: 'done',
    changes: [
      { target: expectDefined(parent).ref, set: { status: 'done' } },
      { target: expectDefined(child).ref, set: { statusSymbol: 'x' } },
    ],
  });
  expect(result).toMatchObject({ changed: 2, skipped: 0 });
  expect(await h.read('a.md')).not.toContain('Child');
});

it('retries a transient dependency verification without repeating the mutation', async () => {
  const { ctx, h } = await setup('- [ ] Draft\n- [ ] Publish\n');
  let reads = 0,
    writes = 0;
  const read = expectDefined(ctx.api.tasks.dependencies),
    edit = expectDefined(ctx.api.tasks.editDependencies);
  const retry = new McpContext(
    {
      ...ctx.api,
      tasks: {
        ...ctx.api.tasks,
        dependencies: async (input, opts) => {
          if (++reads === 1)
            return {
              ok: false,
              error: { category: 'unavailable', code: 'INCOMPLETE_READ', message: 'Indexing' },
            };
          return read(input, opts);
        },
        editDependencies: (input, opts) => {
          writes++;
          h.clock(Date.now());
          return edit(input, opts);
        },
      },
    },
    ctx.open,
    ctx.signal,
  );
  const [a, b] = (await findTasks(retry, {})).tasks;
  const add = [{ blocker: expectDefined(a).ref, dependent: expectDefined(b).ref }];
  expect(await updateTasks(retry, { key: 'link', dependencies: { add } })).toMatchObject({
    outcome: 'changed',
    changed: 1,
  });
  expect(writes).toBe(1);
  expect(reads).toBe(2);
});

it('adds direct links only to requested details and reuses the requested task refs', async () => {
  const { ctx } = await setup('- [ ] Draft 🆔 a\n  - [ ] Child\n- [ ] Publish ⛔ a, missing\n');
  const refs = (await findTasks(ctx, { scope: 'roots' })).tasks.map((t) => t.ref);
  const primary = await getTasks(ctx, { refs, include: ['children'] });
  expect(primary).not.toHaveProperty('generation');
  expect(primary.tasks[0]).not.toHaveProperty('dependencies');
  const page = await getTasks(ctx, { refs, include: ['dependencies', 'children', 'statuses'] });
  expect(page).toMatchObject({
    complete: true,
    tasks: [
      {
        title: 'Draft',
        children: [{ title: 'Child' }],
        dependencies: {
          activeBlockedByCount: 0,
          blockedBy: [],
          blocks: [{ ref: refs[1], state: 'active', title: 'Publish' }],
        },
      },
      {
        title: 'Publish',
        dependencies: {
          activeBlockedByCount: 1,
          blockedBy: [
            { ref: refs[0], state: 'active', title: 'Draft' },
            { type: 'missing', dependencyId: 'missing' },
          ],
          blocks: [],
        },
      },
    ],
  });
  expect(page.tasks[0]?.children?.[0]).not.toHaveProperty('dependencies');
  expect(page).toHaveProperty('statuses');
});

it('rejects a status catalog that changes after reading the dependency graph', async () => {
  const { ctx, h } = await setup('- [/] Draft 🆔 a\n- [ ] Publish ⛔ a\n');
  const changed = new McpContext(
    {
      ...ctx.api,
      tasks: {
        ...ctx.api.tasks,
        statuses: (options) => {
          h.index.setStatusCatalog(
            new StatusCatalog([
              { id: 'open', symbol: ' ', type: 'todo', defaultForType: true },
              { id: 'done', symbol: '/', type: 'done', defaultForType: true },
            ]),
          );
          return ctx.api.tasks.statuses(options);
        },
      },
    },
    ctx.open,
    ctx.signal,
  );
  const refs = (await findTasks(changed, { line: 2, path: 'a.md' })).tasks.map((t) => t.ref);
  await expect(
    getTasks(changed, { refs, include: ['dependencies', 'statuses'] }),
  ).rejects.toMatchObject({
    code: 'STALE_REF',
  });
  const fresh = (await findTasks(changed, { line: 2, path: 'a.md' })).tasks.map((t) => t.ref);
  expect(
    await getTasks(changed, { refs: fresh, include: ['dependencies', 'statuses'] }),
  ).toMatchObject({
    tasks: [{ dependencies: { blockedBy: [{ state: 'satisfied', status: 'done' }] } }],
  });
});

it('rejects a dependency cycle without editing the note', async () => {
  const note = '- [ ] Draft 🆔 a\n- [ ] Publish 🆔 b ⛔ a\n';
  const { ctx, h } = await setup(note);
  const refs = (await findTasks(ctx, {})).tasks.map((t) => t.ref);
  await expect(
    updateTasks(ctx, {
      key: 'cycle',
      dependencies: {
        add: [{ blocker: expectDefined(refs[1]), dependent: expectDefined(refs[0]) }],
      },
    }),
  ).rejects.toMatchObject({ code: 'INVALID_DEPENDENCY' });
  expect(await h.read('a.md')).toBe(note);
});
it('pins the dependency observation across pages and rejects inconsistent details', async () => {
  const { ctx } = await setup('- [ ] Draft 🆔 a\n- [ ] Publish ⛔ a\n');
  let shift = 0;
  const read = expectDefined(ctx.api.tasks.dependencies);
  const changed = new McpContext(
    {
      ...ctx.api,
      tasks: {
        ...ctx.api.tasks,
        dependencies: async (input, opts) => {
          const result = await read(input, opts);
          if (result.ok)
            return {
              ...result,
              value: { ...result.value, generation: result.value.generation + shift },
            };
          return result;
        },
      },
    },
    ctx.open,
    ctx.signal,
  );
  const refs = (await findTasks(changed, {})).tasks.map((t) => t.ref);
  const page = await getTasks(changed, { refs, include: ['dependencies'], limit: 1 });
  const cursor = String(page['cursor']);
  const next = await getTasks(changed, { refs, include: ['dependencies'], limit: 1, cursor });
  expect(next).toMatchObject({
    complete: true,
    generation: page['generation'],
    tasks: [{ title: 'Publish', dependencies: { blockedBy: [{ title: 'Draft' }] } }],
  });
  shift = 1;
  await expect(
    getTasks(changed, { refs, include: ['dependencies'], limit: 1, cursor }),
  ).rejects.toMatchObject({ code: 'STALE_CURSOR' });
  await expect(getTasks(changed, { refs, include: ['dependencies'] })).rejects.toMatchObject({
    code: 'STALE_REF',
  });
});

it('limits only dependency pages to 50 refs and rejects more than 500 direct connections', async () => {
  const sources = Array.from({ length: 50 }, (_, i) => `- [ ] Task ${String(i)} ⛔ root`);
  const { ctx } = await setup(['- [ ] Root 🆔 root', ...sources].join('\n'));
  const refs = (await findTasks(ctx, { limit: 100 })).tasks.map((t) => t.ref);
  expect((await getTasks(ctx, { refs, limit: 100 })).tasks).toHaveLength(51);
  const page = await getTasks(ctx, { refs, limit: 100, include: ['dependencies'] });
  expect(page.tasks).toHaveLength(50);
  expect(page['complete']).toBe(false);
  const end = await getTasks(ctx, {
    refs,
    limit: 100,
    include: ['dependencies'],
    cursor: String(page['cursor']),
  });
  expect(end).toMatchObject({ complete: true, tasks: [{ ref: refs[50] }] });
  const repeated = Array.from({ length: 11 }, () => expectDefined(refs[0]));
  await expect(getTasks(ctx, { refs: repeated, include: ['dependencies'] })).rejects.toMatchObject({
    code: 'RESOURCE_LIMIT',
  });
});

it('returns a single fresh dependent ref for multiple verified changes to the same task', async () => {
  const { ctx, h } = await setup('- [ ] Draft 🆔 a\n- [ ] Review 🆔 b\n- [ ] Publish ⛔ a\n');
  const [draft, review, publish] = (await findTasks(ctx, {})).tasks.map((t) => t.ref);
  const dependent = expectDefined(publish);
  h.clock(Date.now());
  const saved = await updateTasks(ctx, {
    key: 'replace',
    dependencies: {
      add: [{ blocker: expectDefined(review), dependent }],
      remove: [{ blocker: expectDefined(draft), dependent }],
    },
  });
  expect(saved).toMatchObject({
    changed: 2,
    committed: 2,
    tasks: [{ title: 'Publish', state: 'changed' }],
  });
});
