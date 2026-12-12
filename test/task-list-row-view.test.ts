import { describe, expect, it, vi } from 'vitest';
import {
  buildTaskListRows,
  NO_TASK_LIST_ROWS,
  type TaskListTaskRow,
} from '../src/panels/task-list/taskListRows';
import {
  mountGroupHeader,
  mountTaskListRow,
  mountTaskListRows,
  NO_MOUNTED_TASK_LIST_ROWS,
} from '../src/panels/task-list/taskListRowView';
import { localDate } from '../src/tasks';
import { TaskRenderScope, type TaskRenderOutcome } from '../src/ui/taskRenderScope';
import { freshContainer, task } from './helpers';

const TODAY = '2026-06-26';

const rows = buildTaskListRows(
  [
    task({ title: 'late', planning: { due: '2026-06-20' }, source: { filePath: 'n.md', line: 0 } }),
    task({ title: 'loose', source: { filePath: 'n.md', line: 1 } }),
    task({ title: 'now', planning: { due: TODAY }, source: { filePath: 'n.md', line: 2 } }),
  ],
  { by: 'date', today: TODAY, tomorrow: '2026-06-27' },
);

function renderCard(container: HTMLElement, row: TaskListTaskRow): HTMLElement {
  return container.createDiv({ cls: 'abyss-task-card', text: row.task.title });
}

describe('mountTaskListRows', () => {
  it('mounts a lone Today task at the ordinary first-row origin without a heading', () => {
    const container = freshContainer();
    const list = buildTaskListRows(
      [task({ title: 'now', planning: { due: TODAY }, source: { filePath: 'n.md', line: 2 } })],
      { by: 'date', today: TODAY, tomorrow: '2026-06-27', todayList: true },
    );
    const mounted = mountTaskListRows(container, list, renderCard);
    expect(list.rowCount).toBe(1);
    expect([...list.slice(0, list.rowCount)].map((row) => row.kind)).toEqual(['task']);
    expect(list.estimatedOffset(0, { group: 20, task: 50 })).toBe(0);
    expect(container.firstElementChild).toBe(mounted.element('n.md:2'));
    expect(container.firstElementChild?.className).toBe('abyss-task-card');
    expect(container.querySelector('.abyss-group-header')).toBeNull();
  });

  it('appends one direct child per row in row order with the header classes and text', () => {
    const container = freshContainer();

    mountTaskListRows(container, rows, renderCard);

    expect(
      Array.from(container.children).map((child) => [child.className, child.textContent]),
    ).toEqual([
      ['abyss-group-header abyss-group-header--first', 'Overdue'],
      ['abyss-task-card', 'late'],
      ['abyss-group-header', 'Today'],
      ['abyss-task-card', 'now'],
      ['abyss-group-header', 'No date'],
      ['abyss-task-card', 'loose'],
    ]);
  });

  it('finds the mounted header or card of a key', () => {
    const container = freshContainer();

    const mounted = mountTaskListRows(container, rows, renderCard);

    expect(mounted.rows).toBe(rows);
    expect(mounted.element('group:date:Today')).toBe(container.children[2]);
    expect(mounted.element('n.md:2')).toBe(container.children[3]);
    expect(mounted.element('n.md:9')).toBeUndefined();
  });

  it('lists the cards renderTask returned, in row order', () => {
    const container = freshContainer();
    const renderTask = vi.fn(renderCard);

    const mounted = mountTaskListRows(container, rows, renderTask);

    const returned = renderTask.mock.results.map((result) => result.value as HTMLElement);
    expect([...mounted.cards()]).toEqual([
      ['n.md:0', returned[0]],
      ['n.md:2', returned[1]],
      ['n.md:1', returned[2]],
    ]);
    expect(renderTask.mock.calls.map(([host, row]) => [host, row.key])).toEqual([
      [container, 'n.md:0'],
      [container, 'n.md:2'],
      [container, 'n.md:1'],
    ]);
  });

  it('mounts nothing for zero rows', () => {
    const container = freshContainer();
    const renderTask = vi.fn(renderCard);

    const mounted = mountTaskListRows(container, NO_TASK_LIST_ROWS, renderTask);

    expect(container.childElementCount).toBe(0);
    expect(renderTask).not.toHaveBeenCalled();
    expect([...mounted.cards()]).toEqual([]);
    expect(mounted.element('n.md:0')).toBeUndefined();
  });
});

describe('NO_MOUNTED_TASK_LIST_ROWS', () => {
  it('holds the empty order and no element', () => {
    expect(NO_MOUNTED_TASK_LIST_ROWS.rows).toBe(NO_TASK_LIST_ROWS);
    expect([...NO_MOUNTED_TASK_LIST_ROWS.cards()]).toEqual([]);
    expect(NO_MOUNTED_TASK_LIST_ROWS.element('n.md:0')).toBeUndefined();
  });
});

it('mounts each outgoing occurrence with its own address and element', () => {
  const linked = task({ source: { filePath: 'n.md', line: 0 } });
  const list = buildTaskListRows([linked], {
    by: 'outgoing-link',
    values: new Map([
      [
        'n.md:0',
        [
          { key: 'note:Alice.md', label: 'Alice', target: 'Alice.md' },
          { key: 'note:Bob.md', label: 'Bob', target: 'Bob.md' },
        ],
      ],
    ]),
  });
  const container = freshContainer();
  const mounted = mountTaskListRows(container, list, renderCard);
  const cards = [...mounted.cards()];
  expect(
    Array.from(container.querySelectorAll('.abyss-group-label'), (el) => el.textContent),
  ).toEqual(['Alice • 1', 'Bob • 1']);
  expect(cards).toHaveLength(2);
  expect(new Set(cards.map(([key]) => key)).size).toBe(2);
  expect(new Set(cards.map(([, card]) => card)).size).toBe(2);
  for (const [key, card] of cards) expect(mounted.element(key)).toBe(card);
});

it('gives source-note headers their full physical path through the host tooltip', () => {
  const container = freshContainer();
  const list = buildTaskListRows(
    [
      task({ source: { filePath: 'Work/Projects/Unique.md', line: 0 } }),
      task({ source: { filePath: 'Work/Shared.md', line: 0 } }),
      task({ source: { filePath: 'Home/Shared.md', line: 0 } }),
    ],
    { by: 'source-note' },
  );
  const mounted = mountTaskListRows(container, list, renderCard);
  for (const path of ['Work/Projects/Unique.md', 'Work/Shared.md', 'Home/Shared.md']) {
    const header = mounted.element(`group:source-note:${path}`);
    expect(header?.getAttribute('aria-label')).toBe(path);
  }
  expect(mounted.element('group:source-note:Work/Projects/Unique.md')?.textContent).toBe(
    'Unique • 1',
  );
});

it('separates the count from a tag ending in digits, including after a row update', () => {
  const header = {
    kind: 'group',
    key: 'group:tag:#phase/2',
    label: '#phase/2',
    count: 1,
    first: true,
  } as const;
  const mount = mountGroupHeader(freshContainer(), header);
  expect(mount.element.textContent).toBe('#phase/2 • 1');
  mount.update({ ...header, count: 12 });
  expect(mount.element.textContent).toBe('#phase/2 • 12');
  mount.destroy();
});

it('waits for every owned text receipt and cancels the mount scope', async () => {
  const scope = new TaskRenderScope(new AbortController().signal);
  let resolve!: (outcome: TaskRenderOutcome) => void;
  const render = {
    settled: new Promise<TaskRenderOutcome>((r) => {
      resolve = r;
    }),
    cancel: () => {
      resolve({ type: 'cancelled' });
    },
  };
  const mounted = mountTaskListRows(
    freshContainer(),
    rows,
    (host, row) => {
      scope.track(render);
      return renderCard(host, row);
    },
    scope,
  );
  let done = false;
  void mounted.settled.then(
    () => {
      done = true;
    },
    () => {
      done = true;
    },
  );
  await Promise.resolve();
  expect(done).toBe(false);
  mounted.cancel();
  expect(await mounted.settled).toEqual({ type: 'cancelled' });
});
it('settles a failed mount without leaving another render pending', async () => {
  const scope = new TaskRenderScope(new AbortController().signal);
  let resolve!: (outcome: TaskRenderOutcome) => void;
  const pending = {
    settled: new Promise<TaskRenderOutcome>((r) => {
      resolve = r;
    }),
    cancel: () => {
      resolve({ type: 'cancelled' });
    },
  };
  const error = new Error('render failed');
  scope.track(pending);
  scope.track({ settled: Promise.resolve({ type: 'failed', error }), cancel: () => {} });
  expect(await scope.finish()).toEqual({ type: 'failed', error });
});
it('mounts an isolated non-first logical header without the first-header class', () => {
  const container = freshContainer();
  const header = rows.rowAt(rows.rowIndexOf('group:date:Today'));
  if (header === undefined) throw new Error('Missing Today fixture');
  const element = mountTaskListRow(container, header, renderCard);
  expect(container.firstElementChild).toBe(element);
  expect(element.className).toBe('abyss-group-header');
  expect(element.textContent).toBe('Today');
});

it('retains focused date actions across updates, uses current date and retires detached handlers', () => {
  const host = activeDocument.body.createDiv();
  const dates: string[] = [];
  const row = {
    kind: 'group',
    key: 'opaque',
    label: 'Localized day',
    count: 7,
    first: true,
    dateGroup: { date: localDate('2026-10-08') },
  } as const;
  const mount = mountGroupHeader(host, row, (date) => dates.push(date));
  expect(mount.element.dataset['rowKey']).toBe('opaque');
  const button = mount.element.querySelector('button');
  expect(button).not.toBeNull();
  button?.focus();
  mount.update({
    ...row,
    key: 'next-day',
    label: 'Another day',
    first: false,
    dateGroup: { date: localDate('2026-10-09') },
  });
  expect(activeDocument.activeElement).toBe(button);
  expect(mount.element.dataset['rowKey']).toBe('next-day');
  expect(mount.element.querySelector('button')).toBe(button);
  button?.click();
  expect(dates).toEqual(['2026-10-09']);
  expect(mount.element.textContent).toBe('Another day');
  mount.update({ ...row, dateGroup: {} });
  expect(mount.element.querySelector('button')).toBeNull();
  button?.click();
  expect(dates).toHaveLength(1);
  mount.update(row);
  expect(mount.element.dataset['rowKey']).toBe('opaque');
  const retired = mount.element.querySelector('button');
  mount.destroy();
  retired?.click();
  expect(dates).toHaveLength(1);
  host.remove();
});
