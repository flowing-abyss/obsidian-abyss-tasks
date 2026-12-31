import { expect, it } from 'vitest';
import { getListViewDefaults } from '../src/settings/defaults';
import * as tabModel from '../src/settings/taskViewTabs';
import type { ListViewState } from '../src/settings/types';
import { taskCollectionListState } from '../src/task-lists/taskCollectionSettings';

it('keeps duplicates detached and new lists at source defaults', () => {
  let state: ListViewState = {
    ...getListViewDefaults('today'),
    groupBy: 'priority',
    filters: [{ type: 'tag', value: '#plan' }],
  };
  const apply = (change: tabModel.TaskViewChange) => {
    state = tabModel.changeTaskView(state, 'today', change);
  };
  apply({ type: 'duplicate', id: 'list', newId: 'copy' });
  expect(state.groupBy).toBe('priority');
  expect(state.filters).toEqual([{ type: 'tag', value: '#plan' }]);
  state.filters.length = 0;
  state.sortBy.dir = 'desc';
  apply({ type: 'edit', id: 'copy', name: 'Later', icon: 'alarm-clock' });
  apply({ type: 'add', view: 'list', newId: 'clean' });
  expect(state).toMatchObject({ filters: [], groupBy: 'date', sortBy: { dir: 'asc' } });
  apply({ type: 'select', id: 'list' });
  expect(state).toMatchObject({
    filters: [{ type: 'tag', value: '#plan' }],
    groupBy: 'priority',
    sortBy: { dir: 'asc' },
  });
  apply({ type: 'move', id: 'copy', index: 0 });
  expect(state.tabs?.items.map((t) => t.id)).toEqual(['copy', 'list', 'clean']);
  expect(state.tabs?.items[0]).toMatchObject({
    name: 'Later',
    icon: 'alarm-clock',
    state: { filters: [], sortBy: { dir: 'desc' } },
  });
  apply({ type: 'delete', id: 'list' });
  expect(state.tabs?.activeId).toBe('clean');
  apply({ type: 'delete', id: 'clean' });
  expect(state.tabs?.activeId).toBe('copy');
  apply({ type: 'delete', id: 'copy' });
  expect(state.tabs?.items).toHaveLength(1);
});

it.each(['list', 'kanban', 'canvas', 'timeline'] as const)(
  'opens independent %s options, with no inherited filters or camera',
  (view) => {
    const state: ListViewState = {
      ...getListViewDefaults('today'),
      view: 'canvas',
      canvasViewport: { centerX: 1, centerY: 2, scale: 1 },
      filters: [{ type: 'tag', value: '#old' }],
    };
    const added = tabModel.changeTaskView(state, 'today', { type: 'add', view, newId: 'second' });
    expect(added.view).toBe(view);
    expect(taskCollectionListState(added).tabs).toBeUndefined();
    expect(added.tabs?.items).toHaveLength(2);
    expect(added.filters).toEqual([]);
    expect(added.canvasViewport).toBeUndefined();
    const back = tabModel.changeTaskView(added, 'today', { type: 'select', id: 'canvas' });
    expect(back.canvasViewport).toEqual({ centerX: 1, centerY: 2, scale: 1 });
    expect(back.filters).toEqual([{ type: 'tag', value: '#old' }]);
  },
);
