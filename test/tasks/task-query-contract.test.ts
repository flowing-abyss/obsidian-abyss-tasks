import { describe, expect, it, vi } from 'vitest';
import { taskSnapshotWithStatuses } from '../../src/tasks/domain/cloneTaskSnapshot';
import { StatusCatalog } from '../../src/tasks/domain/StatusCatalog';
import type { SubtaskSnapshot, TaskSnapshot } from '../../src/tasks/domain/types';
import { localDate } from '../../src/tasks/domain/validation';
import { TaskIndex } from '../../src/tasks/infrastructure/TaskIndex';
import {
  canonicalStatusCatalog,
  createAppWithFiles,
  expectDefined,
  seedTaskCache,
  useRealMoment,
} from '../helpers';

useRealMoment();

async function queryIndex(files: Record<string, string>): Promise<TaskIndex> {
  const app = await createAppWithFiles(files);
  for (const [path, content] of Object.entries(files)) {
    seedTaskCache(
      app,
      path,
      content
        .split('\n')
        .flatMap((line, index) =>
          /^- \[.\]/u.test(line) ? [{ task: line[3] ?? ' ', parent: -1, line: index }] : [],
        ),
    );
  }
  const index = new TaskIndex(app, {
    statusCatalog: canonicalStatusCatalog(),
  });
  await index.initialize();
  return index;
}

describe('TaskQueryApi contract', () => {
  it('filters root candidates before classifying descendants and preserves composed query semantics', async () => {
    const app = await createAppWithFiles({
      'Work/a.md': '- [ ] Root #Work 📅 2026-10-27\n  - [x] Child #Else',
      'Other/b.md': '- [ ] Other #Work\n  - [x] Unrelated child',
    });
    const catalog = new StatusCatalog(
      canonicalStatusCatalog()
        .all()
        .map((rule) => (rule.symbol === ' ' ? { ...rule, type: 'cancelled' as const } : rule)),
    );
    const index = new TaskIndex(app, { statusCatalog: canonicalStatusCatalog() });
    try {
      await index.initialize();
      index.setStatusCatalog(catalog);
      const classify = vi.spyOn(catalog, 'statusForSymbol');
      expect(index.listNodes({ tag: '#Missing', statuses: ['cancelled'] })).toEqual([]);
      expect(classify).not.toHaveBeenCalled();
      const query = {
        filePath: 'Work/a.md',
        folder: 'Work/',
        tag: '#work',
        statuses: ['cancelled'] as const,
        dateRange: { from: localDate('2026-10-27'), to: localDate('2026-10-27') },
      };
      expect(index.listNodes(query).map(({ node }) => [node.title, node.status])).toEqual([
        ['Root', 'cancelled'],
        ['Child', 'done'],
      ]);
      expect(index.listNodes({ ...query, tag: '#Else' })).toEqual([]);
      expect(index.listNodes({ ...query, filePath: 'missing.md' })).toEqual([]);
      expect(index.listNodes({ ...query, statuses: [] }).map(({ node }) => node.title)).toEqual([
        'Root',
        'Child',
      ]);
    } finally {
      index.destroy();
    }
  });

  it('enumerates only persisted nodes with hierarchy and detached dependency values', async () => {
    const index = await queryIndex({
      'z.md': '- [ ] last',
      'a.md': '- [ ] recurring 🆔 a 🔁 every day 📅 2026-09-05\n  - [ ] child ⛔ a\n    - [ ] leaf',
    });
    index.forCalendarProjection([localDate('2026-09-10'), localDate('2026-09-11')]);
    const nodes = index.listNodes();
    expect(nodes.map(({ node, path }) => [node.title, path.map((item) => item.title)])).toEqual([
      ['recurring', []],
      ['child', ['child']],
      ['leaf', ['child', 'leaf']],
      ['last', []],
    ]);
    expect(index.listNodes({ filePath: 'z.md' }).map((item) => item.node.title)).toEqual(['last']);
    const child = nodes[1];
    if (child === undefined) throw new Error('missing child');
    expect(Reflect.set(child.node.dependsOn, 'length', 0)).toBe(false);
    expect(index.dependencies(child.target).activeBlockedByCount).toBe(1);
    expect(index.listNodes()).toHaveLength(4);
    index.destroy();
  });

  it('keeps exact file/folder identity and case-compatible tag, status and list-date semantics', async () => {
    const index = await queryIndex({
      'Work/2026-07-01.md': [
        '- [ ] due #Work 📅 2026-07-10',
        '- [/] scheduled #work ⏳ 2026-07-11',
        '- [x] due wins #Work ⏳ 2026-07-01 📅 2027-01-01',
      ].join('\n'),
      'Workish.md': '- [-] start #Work 🛫 2026-07-12',
      'work/lower.md': '- [ ] lower #Work 📅 2026-07-13',
    });

    expect(index.list({ filePath: 'Work/2026-07-01.md' })).toHaveLength(3);
    expect(index.list({ filePath: 'work/2026-07-01.md' })).toEqual([]);
    expect(index.list({ folder: 'Work' })).toHaveLength(4);
    expect(index.list({ folder: 'work' })).toHaveLength(1);
    const upper = index.list({ tag: '#Work' });
    const lower = index.list({ tag: '#work' });
    const byLocation = (
      a: readonly [string, number, string],
      b: readonly [string, number, string],
    ): number => {
      const pathOrder = a[0].localeCompare(b[0]);
      return pathOrder !== 0 ? pathOrder : a[1] - b[1];
    };
    const expectedTasks: Array<[string, number, string]> = [
      ['Work/2026-07-01.md', 0, 'due'],
      ['Work/2026-07-01.md', 1, 'scheduled'],
      ['Work/2026-07-01.md', 2, 'due wins'],
      ['Workish.md', 0, 'start'],
      ['work/lower.md', 0, 'lower'],
    ];
    expectedTasks.sort(byLocation);
    for (const tasks of [upper, lower]) {
      expect(
        tasks
          .map<[string, number, string]>((task) => [task.ref.filePath, task.ref.line, task.title])
          .sort(byLocation),
      ).toEqual(expectedTasks);
    }
    expect(lower.map((task) => task.ref)).toEqual(upper.map((task) => task.ref));
    expect(index.list({ statuses: ['in-progress', 'cancelled'] })).toHaveLength(2);
    expect(
      index.list({
        dateRange: { from: localDate('2026-07-10'), to: localDate('2026-07-12') },
      }),
    ).toHaveLength(3);
    index.destroy();
  });

  it('does not use the daily-note date as a generic list-date anchor', async () => {
    const index = await queryIndex({ 'daily/2026-07-13.md': '- [ ] daily without marker' });
    expect(
      index.list({
        dateRange: { from: localDate('2026-07-13'), to: localDate('2026-07-13') },
      }),
    ).toHaveLength(0);
    index.destroy();
  });

  it('matches query tags canonically, excluding inline code and longer tag names', async () => {
    const index = await queryIndex({
      'tags.md': ['- [ ] inline `#work`', '- [ ] longer #workplace', '- [ ] real #work'].join('\n'),
    });

    expect(index.list({ tag: '#work' }).map((task) => task.title)).toEqual(['real']);
    index.destroy();
  });

  it('pairs each occurrence with its detached copy even under identical siblings', async () => {
    const index = await queryIndex({
      'owners.md': [
        '- [ ] Root',
        '  - [ ] Same',
        '    - [ ] Child 🔁 every day 📅 2026-07-01',
        '  - [ ] Same',
        '    - [ ] Child 🔁 every day 📅 2026-07-01',
      ].join('\n'),
    });
    try {
      const root = expectDefined(index.list()[0]);
      const copies = new Map<TaskSnapshot | SubtaskSnapshot, TaskSnapshot | SubtaskSnapshot>();
      const copy = taskSnapshotWithStatuses(root, undefined, copies);
      expect(copies.size).toBe(5);
      const { materialized, recurringSources } = index.forCalendarProjection([
        localDate('2026-07-01'),
      ]);
      expect(materialized).toHaveLength(2);
      for (const [at, branch] of root.subtasks.entries()) {
        const original = expectDefined(branch.subtasks[0]);
        expect(copies.get(original)).toBe(copy.subtasks[at]?.subtasks[0]);
        expect(copies.get(original)).not.toBe(original);
        const source = expectDefined(materialized[at]);
        expect(source.node).toBe(source.root.subtasks[at]?.subtasks[0]);
        expect(recurringSources[at]?.node).toBe(source.node);
        expect(source.target.ref).toBe(source.node.ref);
      }
    } finally {
      index.destroy();
    }
  });

  it('returns a distinct calendar union for spans, scheduled/due markers, and repeated dates', async () => {
    const index = await queryIndex({
      'calendar.md': [
        '- [ ] span 🛫 2026-07-01 📅 2026-07-03',
        '- [ ] deadline ⏳ 2026-07-02 📅 2026-07-05',
        '- [ ] scheduled only ⏳ 2026-07-03',
      ].join('\n'),
    });

    const tasks = index.forCalendarProjection([
      localDate('2026-07-02'),
      localDate('2026-07-03'),
      localDate('2026-07-05'),
      localDate('2026-07-02'),
    ]).materialized;
    expect(tasks.map(({ node }) => node.title)).toEqual(['span', 'deadline', 'scheduled only']);
    index.destroy();
  });

  it('queries every part of a multi-year span without leaking outside its range', async () => {
    const index = await queryIndex({
      'long.md': '- [ ] long 🛫 2026-01-01 📅 2027-12-31',
    });
    expect(index.forCalendarProjection([localDate('2026-01-01')]).materialized).toHaveLength(1);
    expect(index.forCalendarProjection([localDate('2026-07-01')]).materialized).toHaveLength(1);
    expect(index.forCalendarProjection([localDate('2027-01-02')]).materialized).toHaveLength(1);
    expect(index.forCalendarProjection([localDate('2027-12-31')]).materialized).toHaveLength(1);
    expect(index.forCalendarProjection([localDate('2028-01-01')]).materialized).toHaveLength(0);
    expect(index.forCalendarProjection([localDate('2027-01-01')]).materialized).toHaveLength(1);
    index.destroy();
  });

  it('indexes active root and nested recurrence owners independently of viewport and parent status', async () => {
    const index = await queryIndex({
      'owners.md': [
        '- [ ] root owner 🔁 every week 📅 2026-06-01',
        '  - [/] nested visible 🔁 every day 📅 2026-08-08',
        '  - [x] nested done 🔁 every day 📅 2026-08-08',
        '  - [-] nested cancelled 🔁 every day 📅 2026-08-08',
        '  - [ ] nested plain 📅 2026-08-08',
        '- [x] done parent',
        '  - [ ] nested active 🔁 every month 📅 2026-06-30',
        '- [/] progressing owner 🔁 every week 📅 2026-06-01',
        '- [x] done owner 🔁 every week 📅 2026-06-01',
        '- [-] cancelled owner 🔁 every week 📅 2026-06-01',
      ].join('\n'),
    });

    const projection = index.forCalendarProjection([localDate('2026-08-08')]);
    expect(projection.materialized.map(({ node }) => node.title)).toEqual([
      'nested visible',
      'nested done',
      'nested cancelled',
      'nested plain',
    ]);
    expect(projection.recurringSources.map(({ node }) => node.title)).toEqual([
      'root owner',
      'nested visible',
      'nested active',
      'progressing owner',
    ]);
    expect(projection.recurringSources.map(({ target }) => target.type)).toEqual([
      'task',
      'subtask',
      'subtask',
      'task',
    ]);
    expect(projection.recurringSources[2]?.root.status).toBe('done');
    index.destroy();
  });
});
