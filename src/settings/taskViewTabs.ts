import { getListViewDefaults } from './defaults';
import type { ListViewState, TaskViewTab, TaskViewTabs } from './types';

export type TaskViewKind = NonNullable<ListViewState['view']>;
export type TaskViewChange =
  | { type: 'add'; view: TaskViewKind; newId: string }
  | { type: 'duplicate'; id: string; newId: string }
  | { type: 'select'; id: string }
  | { type: 'delete'; id: string }
  | { type: 'move'; id: string; index: number }
  | { type: 'edit'; id: string; name?: string; icon?: string };

export function taskViewTabs(state: ListViewState): TaskViewTabs {
  const activeId = state.view ?? 'list';
  return state.tabs ?? { activeId, items: [{ id: activeId }] };
}

export function activeTaskViewId(state: ListViewState): string {
  return state.tabs?.activeId ?? state.view ?? 'list';
}

// A second panel may have activated a different tab or removed the one on screen.
export function displayedTaskView(saved: ListViewState, displayed: ListViewState): ListViewState {
  const id = activeTaskViewId(displayed);
  if (saved.tabs === undefined || saved.tabs.activeId === id) return saved;
  const target = saved.tabs.items.find((item) => item.id === id);
  return target === undefined ? saved : activate(saved, saved.tabs.items, target);
}

// Metadata commands retain all active preferences by reference. Filters and layout edits replace them.
export function onlyTaskTabsChanged(before: ListViewState, after: ListViewState): boolean {
  if (before.tabs === after.tabs || activeTaskViewId(before) !== activeTaskViewId(after))
    return false;
  const keys = Object.keys({ ...before, ...after }) as Array<keyof ListViewState>;
  return keys.every((key) => key === 'tabs' || before[key] === after[key]);
}

function snapshot(state: ListViewState): ListViewState {
  const result = { ...state };
  delete result.tabs;
  for (const kind of ['kanban', 'timeline', 'canvas'] as const)
    if (state.view !== kind) delete result[kind];
  if (state.view !== 'canvas') delete result.canvasViewport;
  return result;
}
function activate(state: ListViewState, items: TaskViewTab[], target: TaskViewTab): ListViewState {
  if (target.state === undefined) return state;
  const activeId = activeTaskViewId(state);
  return {
    ...target.state,
    tabs: {
      activeId: target.id,
      items: items.map((tab) => {
        if (tab.id === target.id) {
          const meta = { ...tab };
          delete meta.state;
          return meta;
        }
        return tab.id === activeId ? { ...tab, state: snapshot(state) } : tab;
      }),
    },
  };
}
function editTab(tab: TaskViewTab, change: Extract<TaskViewChange, { type: 'edit' }>): TaskViewTab {
  const updated = { ...tab };
  for (const field of ['name', 'icon'] as const) {
    const value = change[field]?.trim();
    if (value === '') delete updated[field];
    else if (value !== undefined) updated[field] = value;
  }
  return updated.name === tab.name && updated.icon === tab.icon ? tab : updated;
}

function arrange(
  state: ListViewState,
  index: number,
  tab: TaskViewTab,
  change: Extract<TaskViewChange, { type: 'move' | 'delete' }>,
): ListViewState {
  const activeId = activeTaskViewId(state);
  const next = [...taskViewTabs(state).items];
  if (change.type === 'move') {
    if (index === change.index || change.index < 0 || change.index >= next.length) return state;
    next.splice(index, 1);
    next.splice(change.index, 0, tab);
  } else {
    if (next.length === 1) return state;
    next.splice(index, 1);
    const neighbor = next[index] ?? next[index - 1];
    if (activeId === tab.id && neighbor !== undefined) return activate(state, next, neighbor);
  }
  return { ...state, tabs: { activeId, items: next } };
}

/** The active preferences live at the original location. Only inactive tabs carry a snapshot. */
export function changeTaskView(
  state: ListViewState,
  key: string,
  change: TaskViewChange,
): ListViewState {
  const { items } = taskViewTabs(state);
  if (change.type === 'add') {
    const tab = { id: change.newId, state: { ...getListViewDefaults(key), view: change.view } };
    return activate(state, [...items, tab], tab);
  }
  const index = items.findIndex((tab) => tab.id === change.id);
  const tab = items[index];
  if (tab === undefined) return state;
  switch (change.type) {
    case 'select':
      return activate(state, items, tab);
    case 'duplicate': {
      const copy = {
        ...tab,
        id: change.newId,
        state: structuredClone(tab.state ?? snapshot(state)),
      };
      const next = [...items];
      next.splice(index + 1, 0, copy);
      return activate(state, next, copy);
    }
    case 'edit': {
      const updated = editTab(tab, change);
      if (updated === tab) return state;
      const next = [...items];
      next[index] = updated;
      return { ...state, tabs: { activeId: activeTaskViewId(state), items: next } };
    }
    case 'move':
    case 'delete':
      return arrange(state, index, tab, change);
  }
}
