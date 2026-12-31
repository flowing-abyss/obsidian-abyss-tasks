import { afterEach, expect, it, vi } from 'vitest';
import type { TaskRowSelection } from '../src/panels/task-list/taskRowSelection';
import { DEFAULT_SETTINGS, getListViewDefaults } from '../src/settings/defaults';
import { migrateTaskViewTabs } from '../src/settings/migrateTaskViewTabs';
import { StatusRegistry } from '../src/status/StatusRegistry';
import { defaultTaskKanbanSettings } from '../src/task-lists/taskKanbanSettings';
import { defaultTaskTimelineSettings } from '../src/task-lists/taskTimelineSettings';
import { expectDefined, useRealMoment } from './helpers';
import { mountCanonicalSearchUi } from './support/taskSearchUiHarness';
import { chooseTaskView } from './support/taskViewButtons';

useRealMoment();
afterEach(() => vi.restoreAllMocks());

it('retains the selection when switching between Lists with different groups', async () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.listViewStates = { inbox: { ...getListViewDefaults('inbox'), groupBy: 'priority' } };
  const h = await mountCanonicalSearchUi({ 'tasks.md': '- [ ] one\n- [ ] two' }, settings, 'tasks');
  try {
    for (const card of h.root.querySelectorAll('.abyss-task-card'))
      card.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    expect(selectedRows(h).size).toBe(2);
    expectDefined(h.root.querySelector<HTMLButtonElement>('.abyss-task-view-add')).click();
    expectDefined(h.root.querySelector<HTMLButtonElement>('.abyss-task-view-menu button')).click();
    expect(selectedRows(h).size).toBe(2);
  } finally {
    h.dispose();
  }
});

it('retires old column controls before a second Kanban finishes searching', async () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.listViewStates = { inbox: { ...getListViewDefaults('inbox'), view: 'kanban' } };
  const h = await mountCanonicalSearchUi({ 'tasks.md': '- [ ] one' }, settings, 'tasks');
  try {
    await h.completed();
    const toggle = expectDefined(
      h.root.querySelector<HTMLButtonElement>('.abyss-task-kanban-column-toggle'),
    );
    expectDefined(h.root.querySelector<HTMLButtonElement>('.abyss-task-view-add')).click();
    expectDefined(
      [...h.root.querySelectorAll<HTMLButtonElement>('.abyss-task-view-menu button')].find(
        (item) => item.textContent === 'Kanban view',
      ),
    ).click();
    expect(toggle.isConnected).toBe(false);
    toggle.click();
    expect(settings.listViewStates['inbox']?.kanban?.collapsedColumns ?? []).toEqual([]);
    await h.completed();
    expect(h.root.querySelector('.abyss-task-kanban-column-toggle')).not.toBeNull();
  } finally {
    h.dispose();
  }
});

it('keeps compact search membership and exact descendant cards across layout changes', async () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.taskStatuses.push({
    id: 'important',
    symbol: '!',
    name: 'Important',
    type: 'todo',
    icon: '',
    core: false,
  });
  settings.listViewStates = { inbox: { ...getListViewDefaults('inbox'), view: 'kanban' } };
  const h = await mountCanonicalSearchUi(
    { 'tasks.md': '- [ ] parent\n  - [/] needle child\n- [x] needle done\n- [ ] unrelated' },
    settings,
    'tasks',
  );
  try {
    await h.completed();
    expect(h.root.querySelectorAll('.abyss-task-kanban-column')).toHaveLength(
      settings.taskStatuses.length,
    );
    expect(
      [...h.root.querySelectorAll<HTMLElement>('.abyss-task-kanban-column')].map(
        (el) => el.dataset['columnKey'],
      ),
    ).toEqual(
      new StatusRegistry(settings.taskStatuses)
        .grouped()
        .flatMap((g) => g.statuses)
        .map((s) => `status:${s.id}`),
    );
    h.query('needle');
    await h.completed();
    const titles = [...h.root.querySelectorAll('.abyss-task-card .abyss-task-title')].map(
      (el) => el.textContent,
    );
    expect(titles.join(' ')).toContain('needle');
    expect(titles.join(' ')).not.toContain('unrelated');
    chooseTaskView(h.root, 'List');
    await h.completed();
    expect(h.root.querySelector<HTMLInputElement>('.abyss-center-search')?.value).toBe('needle');
    expect(h.root.querySelector('.abyss-task-kanban')).toBeNull();
  } finally {
    h.dispose();
  }
});

function selectedRows(h: Awaited<ReturnType<typeof mountCanonicalSearchUi>>): TaskRowSelection {
  return (h.panel as unknown as { rowSelection_abyssPrivate: TaskRowSelection })
    .rowSelection_abyssPrivate;
}

it.each(['metaKey', 'ctrlKey'] as const)(
  'selects only the current filtered Kanban column with %s+A',
  async (modifier) => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.listViewStates = { inbox: { ...getListViewDefaults('inbox'), view: 'kanban' } };
    const h = await mountCanonicalSearchUi(
      {
        'tasks.md': [
          '- [ ] needle todo',
          '- [ ] hidden todo',
          ...Array.from({ length: 120 }, (_, index) => `- [/] needle doing ${index}`),
          '- [x] needle done',
        ].join('\n'),
      },
      settings,
      'tasks',
    );
    try {
      h.query('needle');
      await h.completed();
      const column = expectDefined(
        h.root.querySelector<HTMLElement>('[data-column-key="status:status-2"]'),
      );
      const card = expectDefined(column.querySelector<HTMLElement>('.abyss-task-card'));
      card.click();
      await vi.waitFor(() => {
        expect(card.classList.contains('is-selected')).toBe(true);
      });
      const key = card.dataset['rowKey'];
      const select = (target: HTMLElement) => {
        const event = new KeyboardEvent('keydown', {
          key: 'a',
          [modifier]: true,
          bubbles: true,
          cancelable: true,
        });
        target.dispatchEvent(event);
        return event.defaultPrevented;
      };
      expect(select(card)).toBe(true);
      expect(selectedRows(h).size).toBe(120);
      expect(selectedRows(h).focus).toBe(key);
      expect(h.root.querySelectorAll('.abyss-multi-selected').length).toBeLessThan(120);
      const todo = expectDefined(
        h.root.querySelector<HTMLElement>('[data-column-key="status:status-1"] .abyss-task-card'),
      );
      expect(select(todo)).toBe(true);
      expect(selectedRows(h).size).toBe(1);
      expect(todo.classList.contains('abyss-multi-selected')).toBe(true);
      const input = expectDefined(h.root.querySelector<HTMLInputElement>('.abyss-center-search'));
      expect(select(input)).toBe(false);
      expect(selectedRows(h).size).toBe(1);
    } finally {
      h.dispose();
    }
  },
);

it.each([
  ['list', 'none'],
  ['kanban', 'none'],
  ['list', 'priority'],
  ['kanban', 'priority'],
  ['timeline', 'none'],
  ['timeline', 'priority'],
] as const)(
  'preserves selection, anchor and focus from unsearched %s with %s List grouping through a layout round trip',
  async (view, groupBy) => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.listViewStates = { inbox: { ...getListViewDefaults('inbox'), view, groupBy } };
    const h = await mountCanonicalSearchUi(
      { 'tasks.md': '- [ ] one\n- [ ] two' },
      settings,
      'tasks',
    );
    try {
      if (view !== 'list') await h.completed();
      const cards = [...h.root.querySelectorAll<HTMLElement>('.abyss-task-card')];
      expect(cards).toHaveLength(2);
      for (const card of cards)
        card.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
      const selection = selectedRows(h);
      const anchor = selection.anchor;
      const focus = selection.focus;
      expect(selection.size).toBe(2);
      for (const next of ['Timeline', 'Kanban', 'List', 'Timeline']) {
        chooseTaskView(h.root, next);
        if (next !== 'List') await h.completed();
        expect(selection.size).toBe(2);
        expect(selection.anchor).toBe(anchor);
        expect(selection.focus).toBe(focus);
        expect(h.root.querySelectorAll('.abyss-task-card.abyss-multi-selected')).toHaveLength(2);
      }
    } finally {
      h.dispose();
    }
  },
);

it.each(['list', 'kanban', 'timeline'] as const)(
  'does not transfer %s selection to an externally replaced task on a layout switch',
  async (view) => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.listViewStates = { inbox: { ...getListViewDefaults('inbox'), view } };
    const h = await mountCanonicalSearchUi(
      { 'one.md': '- [ ] one', 'two.md': '- [ ] two' },
      settings,
      'tasks',
    );
    try {
      if (view !== 'list') await h.completed();
      for (const card of h.root.querySelectorAll<HTMLElement>('.abyss-task-card'))
        card.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
      expect(selectedRows(h).size).toBe(2);
      const file = expectDefined(h.app.vault.getFileByPath('one.md'));
      await h.app.vault.modify(file, '- [ ] replacement');
      h.index.installCommittedContent(file.path, '- [ ] replacement');
      await h.search.prepare(new AbortController().signal);
      if (view !== 'list') await h.completed();
      const next = view === 'list' ? 'Kanban' : 'List';
      chooseTaskView(h.root, next);
      if (next === 'Kanban') await h.completed();
      const selected = h.root.querySelectorAll('.abyss-task-card.abyss-multi-selected');
      expect(selected).toHaveLength(1);
      expect(selected[0]?.textContent).toContain('two');
      expect(selected[0]?.textContent).not.toContain('replacement');
    } finally {
      h.dispose();
    }
  },
);

function tagBoard() {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.inbox = { ...settings.inbox, mode: 'tag', tag: '#a' };
  settings.listViewStates = {
    inbox: {
      ...getListViewDefaults('inbox'),
      view: 'kanban',
      groupBy: 'tag',
      kanban: { ...defaultTaskKanbanSettings(), groupBy: 'tag' },
      timeline: { ...defaultTaskTimelineSettings(), groupBy: 'tag' },
    },
  };
  const board = expectDefined(settings.listViewStates['inbox']);
  board.tabs = expectDefined(migrateTaskViewTabs(board));
  return mountCanonicalSearchUi({ 'tasks.md': '- [ ] one #a #z\n- [ ] two #a' }, settings, 'tasks');
}

it('keeps the selected tag copies and focus through layout changes', async () => {
  const h = await tagBoard();
  try {
    await h.completed();
    const cards = [...h.root.querySelectorAll<HTMLElement>('.abyss-task-card')];
    expect(cards).toHaveLength(3);
    const copies = cards.filter((card) => card.textContent.includes('one'));
    expect(copies).toHaveLength(2);
    for (const card of copies)
      card.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    const selection = selectedRows(h);
    const focus = selection.focus;
    for (const next of ['List', 'Timeline', 'Kanban']) {
      chooseTaskView(h.root, next);
      if (next !== 'List') await h.completed();
      expect(selection.focus).toBe(focus);
      expect(selection.size).toBe(2);
      expect(h.root.querySelectorAll('.abyss-task-card.abyss-multi-selected')).toHaveLength(2);
    }
  } finally {
    h.dispose();
  }
});

it.each([false, true])(
  'moves a selection only when the dragged tag occurrence is selected (%s)',
  async (selected) => {
    const h = await tagBoard();
    try {
      await h.completed();
      const cards = [...h.root.querySelectorAll<HTMLElement>('.abyss-task-card')];
      expect(cards).toHaveLength(3);
      const dragged = expectDefined(cards[2]);
      expect(dragged.textContent).toContain('one');
      for (const card of [selected ? dragged : expectDefined(cards[0]), expectDefined(cards[1])])
        card.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
      expect(selectedRows(h).size).toBe(2);
      dragged.dispatchEvent(new MouseEvent('dragstart', { bubbles: true }));
      const doing = expectDefined(DEFAULT_SETTINGS.taskStatuses.find((s) => s.symbol === '/'));
      const column = expectDefined(
        h.root.querySelector<HTMLElement>(`[data-column-key="status:${doing.id}"]`),
      );
      column.dispatchEvent(new MouseEvent('drop', { bubbles: true, cancelable: true }));
      await vi.waitFor(() => {
        expect(h.index.listNodes({ filePath: 'tasks.md' }).map((t) => t.node.statusSymbol)).toEqual(
          selected ? ['/', '/'] : ['/', ' '],
        );
      });
    } finally {
      h.dispose();
    }
  },
);

it.each([false, true])(
  'moves the captured selection (%s) to a column and only reveals single drops',
  async (bulk) => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.listViewStates = { inbox: { ...getListViewDefaults('inbox'), view: 'kanban' } };
    const h = await mountCanonicalSearchUi(
      { 'tasks.md': '- [ ] one\n- [ ] two\n- [ ] three' },
      settings,
      'tasks',
    );
    try {
      await h.completed();
      const cards = [...h.root.querySelectorAll<HTMLElement>('.abyss-task-card')];
      if (bulk)
        for (const card of cards.slice(0, 2))
          card.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
      expectDefined(cards[0]).dispatchEvent(new MouseEvent('dragstart', { bubbles: true }));
      const status = expectDefined(settings.taskStatuses.find((s) => s.symbol === '/'));
      const column = expectDefined(
        h.root.querySelector<HTMLElement>(`[data-column-key="status:${status.id}"]`),
      );
      column.dispatchEvent(new MouseEvent('drop', { bubbles: true, cancelable: true }));
      await vi.waitFor(() => {
        expect(h.index.listNodes({ filePath: 'tasks.md' }).map((t) => t.node.statusSymbol)).toEqual(
          bulk ? ['/', '/', ' '] : ['/', ' ', ' '],
        );
      });
      await h.completed();
      if (bulk) expect(h.root.querySelector('.abyss-task-card.is-search-revealed')).toBeNull();
      else
        await vi.waitFor(() => {
          expect(
            column.querySelector('.abyss-task-card.is-search-revealed')?.textContent,
          ).toContain('one');
        });
    } finally {
      h.dispose();
    }
  },
);

it.each(['list', 'kanban', 'timeline'] as const)(
  'keeps the selected %s card text width independent of a delete action',
  async (view) => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.listViewStates = { inbox: { ...getListViewDefaults('inbox'), view } };
    const h = await mountCanonicalSearchUi({ 'tasks.md': '- [ ] one' }, settings, 'tasks');
    try {
      if (view !== 'list') await h.completed();
      expectDefined(h.root.querySelector<HTMLElement>('.abyss-task-card')).click();
      await Promise.resolve();
      expect(h.state.get('taskStack')).toHaveLength(1);
      expect(h.root.querySelectorAll('.abyss-task-delete-btn')).toHaveLength(
        view === 'list' ? 1 : 0,
      );
      expect(h.root.querySelectorAll('.abyss-task-card-main-row--has-delete')).toHaveLength(
        view === 'list' ? 1 : 0,
      );
    } finally {
      h.dispose();
    }
  },
);
