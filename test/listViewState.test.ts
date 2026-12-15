// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  isListViewCustomized,
  isListViewOptionsCustomized,
  listSelectionToKey,
} from '../src/app/listViewState';
import { getListViewDefaults } from '../src/settings/defaults';
import type { ListViewState } from '../src/settings/types';
import { defaultTaskCanvasSettings } from '../src/task-lists/taskCanvasSettings';
import {
  defaultTaskKanbanSettings,
  normalizeTaskKanbanSettings,
} from '../src/task-lists/taskKanbanSettings';
import {
  defaultTaskTimelineSettings,
  normalizeTaskTimelineSettings,
} from '../src/task-lists/taskTimelineSettings';

const base = (key: string): ListViewState => getListViewDefaults(key);

function withoutStatusGroups(state: ListViewState): ListViewState {
  const result = { ...state };
  delete result.statusGroups;
  return result;
}

describe('isListViewOptionsCustomized', () => {
  it.each(['kanban', 'timeline'] as const)(
    'treats default and normalized %s options as unchanged in both indicators',
    (view) => {
      const defaults =
        view === 'kanban' ? defaultTaskKanbanSettings() : defaultTaskTimelineSettings();
      const normalized =
        view === 'kanban'
          ? normalizeTaskKanbanSettings(defaults)
          : normalizeTaskTimelineSettings(defaults);
      for (const options of [undefined, defaults, normalized]) {
        const state = {
          ...base('today'),
          view,
          ...(options === undefined ? {} : { [view]: options }),
        };
        expect(isListViewOptionsCustomized(state, 'today')).toBe(false);
        expect(isListViewCustomized(state, 'today')).toBe(false);
      }
    },
  );

  it.each(['kanban', 'timeline', 'canvas'] as const)(
    'ignores inactive List preferences in %s but still marks property filters',
    (view) => {
      const state: ListViewState = {
        ...base('today'),
        view,
        groupBy: 'priority',
        sortBy: { field: 'title', dir: 'desc' },
        statusGroups: ['done'],
      };
      expect(isListViewCustomized(state, 'today')).toBe(false);
      expect(
        isListViewCustomized({ ...state, filters: [{ type: 'tag', value: '#work' }] }, 'today'),
      ).toBe(true);
    },
  );

  it('clears the Canvas options indicator when the tray returns to one row', () => {
    const canvas = defaultTaskCanvasSettings();
    const state: ListViewState = { ...base('today'), view: 'canvas', canvas };
    expect(isListViewOptionsCustomized(state, 'today')).toBe(false);
    canvas.unlinkedRows = 2;
    expect(isListViewOptionsCustomized(state, 'today')).toBe(true);
    canvas.unlinkedRows = 1;
    expect(isListViewOptionsCustomized(state, 'today')).toBe(false);
  });

  it('marks a hidden Canvas grid only while Canvas is selected', () => {
    const state: ListViewState = {
      ...base('today'),
      canvas: {
        sortBy: { field: 'date', dir: 'asc' },
        hiddenStatuses: [],
        descriptionLines: 1,
        showMetadata: true,
        showUnlinked: true,
        unlinkedFilter: 'active',
        unlinkedRows: 1,
        showGrid: false,
      },
    };
    expect(isListViewCustomized(state, 'today')).toBe(false);
    expect(isListViewOptionsCustomized({ ...state, view: 'canvas' }, 'today')).toBe(true);
  });

  it.each([
    { groupBy: 'priority' },
    { sortBy: { field: 'date', dir: 'desc' } },
    { hiddenStatuses: ['done'] },
    { scale: 'week' },
    { descriptionLines: 2 },
    { showMetadata: false },
    { showScheduled: false },
    { showUnscheduled: false },
  ])('detects a changed Timeline option: %j', (patch) => {
    expect(
      isListViewOptionsCustomized(
        { ...base('today'), view: 'timeline', timeline: normalizeTaskTimelineSettings(patch) },
        'today',
      ),
    ).toBe(true);
  });

  it.each(['tag', 'tag-exclude'] as const)(
    'ignores %s filters while retaining broader customization',
    (type) => {
      const filtered = { ...base('tag:#work'), filters: [{ type, value: '#home' }] };
      expect(isListViewOptionsCustomized(filtered, 'tag:#work')).toBe(false);
      expect(isListViewCustomized(filtered, 'tag:#work')).toBe(true);
    },
  );

  it('detects group and sort differences', () => {
    expect(isListViewOptionsCustomized({ ...base('inbox'), groupBy: 'priority' }, 'inbox')).toBe(
      true,
    );
    expect(
      isListViewOptionsCustomized(
        { ...base('inbox'), sortBy: { field: 'title', dir: 'asc' } },
        'inbox',
      ),
    ).toBe(true);
    expect(
      isListViewOptionsCustomized(
        { ...base('inbox'), sortBy: { field: 'date', dir: 'desc' } },
        'inbox',
      ),
    ).toBe(true);
  });

  it('compares normalized Show values against Active without order sensitivity', () => {
    expect(isListViewOptionsCustomized(withoutStatusGroups(base('inbox')), 'inbox')).toBe(true);
    expect(
      isListViewOptionsCustomized(
        { ...base('inbox'), statusGroups: ['todo', 'in-progress', 'done', 'cancelled'] },
        'inbox',
      ),
    ).toBe(true);
    expect(
      isListViewOptionsCustomized(
        { ...base('inbox'), statusGroups: ['in-progress', 'todo'] },
        'inbox',
      ),
    ).toBe(false);
  });

  it('respects Today and tag grouping defaults', () => {
    expect(isListViewOptionsCustomized(base('today'), 'today')).toBe(false);
    expect(isListViewOptionsCustomized({ ...base('today'), groupBy: 'none' }, 'today')).toBe(true);
    expect(isListViewOptionsCustomized(base('tag:#work'), 'tag:#work')).toBe(false);
    expect(
      isListViewOptionsCustomized({ ...base('tag:#work'), groupBy: 'date' }, 'tag:#work'),
    ).toBe(true);
  });
});

describe('isListViewCustomized', () => {
  it('returns false for a container at its defaults', () => {
    expect(isListViewCustomized(base('inbox'), 'inbox')).toBe(false);
    expect(isListViewCustomized(base('today'), 'today')).toBe(false);
  });

  it('returns true when groupBy differs from default', () => {
    expect(isListViewCustomized({ ...base('inbox'), groupBy: 'priority' }, 'inbox')).toBe(true);
  });

  it('returns true when sort field or dir differs', () => {
    expect(
      isListViewCustomized({ ...base('inbox'), sortBy: { field: 'title', dir: 'asc' } }, 'inbox'),
    ).toBe(true);
    expect(
      isListViewCustomized({ ...base('inbox'), sortBy: { field: 'date', dir: 'desc' } }, 'inbox'),
    ).toBe(true);
  });

  it('returns true when the Show status filter differs from default (Active)', () => {
    // undefined === "Show: All", which differs from the Active default
    expect(isListViewCustomized(withoutStatusGroups(base('inbox')), 'inbox')).toBe(true);
    // a different subset
    expect(isListViewCustomized({ ...base('inbox'), statusGroups: ['done'] }, 'inbox')).toBe(true);
  });

  it('treats an all-4 statusGroups selection as "no filter" → still different from Active default', () => {
    expect(
      isListViewCustomized(
        { ...base('inbox'), statusGroups: ['todo', 'in-progress', 'done', 'cancelled'] },
        'inbox',
      ),
    ).toBe(true);
  });

  it('order-insensitive: same status groups in different order are NOT customized', () => {
    expect(
      isListViewCustomized({ ...base('inbox'), statusGroups: ['in-progress', 'todo'] }, 'inbox'),
    ).toBe(false);
  });

  it('returns true when there is at least one filter', () => {
    expect(
      isListViewCustomized(
        { ...base('inbox'), filters: [{ type: 'priority', value: 'A' }] },
        'inbox',
      ),
    ).toBe(true);
  });

  it('respects per-container defaults (today defaults to date grouping)', () => {
    // date grouping is the DEFAULT for today → not customized
    expect(isListViewCustomized({ ...base('today'), groupBy: 'date' }, 'today')).toBe(false);
    // but none grouping IS a change from today's default
    expect(isListViewCustomized({ ...base('today'), groupBy: 'none' }, 'today')).toBe(true);
  });
});

describe('listSelectionToKey', () => {
  it('maps smart-list strings verbatim', () => {
    expect(listSelectionToKey('inbox')).toBe('inbox');
  });
  it('maps tag/project/group selections', () => {
    expect(listSelectionToKey({ type: 'tag', tag: '#work' })).toBe('tag:#work');
    expect(listSelectionToKey({ type: 'project', path: 'A/B.md' })).toBe('project:A/B.md');
    expect(listSelectionToKey({ type: 'group', groupId: 'g1' })).toBe('group:g1');
  });
});
