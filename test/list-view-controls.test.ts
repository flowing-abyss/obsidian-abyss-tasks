import { describe, expect, it, vi } from 'vitest';
import { AppState } from '../src/app/AppState';
import { groupingTagsAction } from '../src/panels/center/groupingTags';
import { ListViewControls } from '../src/panels/center/ListViewControls';
import { taskStatusOptionsRow } from '../src/panels/task-collection/TaskKanbanOptions';
import { DEFAULT_SETTINGS, getListViewDefaults } from '../src/settings/defaults';
import type { ListViewState } from '../src/settings/types';
import { taskCollectionListState } from '../src/task-lists/taskCollectionSettings';
import { defaultTaskKanbanSettings } from '../src/task-lists/taskKanbanSettings';
import { noInteractionOwnership } from '../src/ui/interactionOwnership';
import { deferred, expectDefined, makeStubStore } from './helpers';

it('renders large tag catalogs in batches and searches the entire catalog', () => {
  const host = document.body.createDiv();
  const action = groupingTagsAction({
    observed: () => Array.from({ length: 1_000 }, (_, i) => `#tag${String(i).padStart(3, '0')}`),
    read: () => ['#tag998'],
    write: vi.fn(),
  });
  if (!('page' in action)) throw new Error('Missing tag page');
  try {
    const input = action.page.render(host, () => {});
    const list = expectDefined(host.querySelector<HTMLElement>('.abyss-prefixes'));
    const count = list.childElementCount;
    expect(count).toBeGreaterThan(10);
    expect(count).toBeLessThan(1_000);
    list.dispatchEvent(new Event('scroll'));
    expect(list.childElementCount).toBeGreaterThan(count);
    if (!(input instanceof HTMLInputElement)) throw new Error('Missing search');
    input.value = '998';
    input.dispatchEvent(new Event('input'));
    expect(list.childElementCount).toBe(1);
    expect(list.querySelector('[aria-pressed=true]')?.textContent).toBe('#tag998');
  } finally {
    host.remove();
  }
});

it.each(['list', 'kanban', 'timeline'] as const)(
  'chooses standalone tags and branches independently on the %s options page',
  async (view) => {
    const root = document.body.createDiv();
    const state = new AppState();
    state.set('selectedList', 'inbox');
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.tagGroups = [
      { id: 'block', name: 'Blocked', mode: 'manual', tags: ['#block'] },
      { id: 'next', name: 'Next', mode: 'manual', tags: ['#NEXT'] },
      { id: 'manual', name: 'Manual', mode: 'manual', tags: ['#later', '#idea', '#skip/me'] },
      { id: 'hidden', name: 'Hidden', mode: 'manual', tags: ['#hidden'], archived: true },
      { id: 'old', name: 'Old', mode: 'manual', tags: ['#old'] },
    ];
    settings.archivedTags = ['#old'];
    settings.archivedTagPrefixes = ['#skip'];
    settings.pinnedTags = ['#pinned', '#next'];
    const observedTags = vi.fn(() => [
      '#next',
      '#2026/work',
      '#archive/Project/a',
      '#Project/a/deep',
      '#project/b',
      '#project-alt',
      '#effort/s',
      '#context',
    ]);
    const controls = new ListViewControls({
      state,
      settings,
      observedTags,
      statusRegistry: makeStubStore([]).statusRegistry,
      interactionOwnership: noInteractionOwnership,
      saveViewState: async () => {},
      host: { root: () => root, formatDate: (v) => v },
    });
    const read = () => taskCollectionListState(state.get('centerListViewState'));
    const find = (selector: string) =>
      expectDefined(root.querySelector<HTMLButtonElement>(selector));
    const choice = (name: string) =>
      expectDefined(
        [...root.querySelectorAll<HTMLButtonElement>('.abyss-view-state-option')].find(
          (btn) => btn.querySelector('.abyss-view-state-option-label')?.textContent === name,
        ),
      );
    try {
      controls.changeView({ type: 'add', view, newId: `new-${view}` });
      const anchor = controls.renderViewStateButton(root);
      anchor.click();
      find('.abyss-view-state-row-main').click();
      choice('Tag').click();
      await Promise.resolve();
      const chip = find('.abyss-view-state-option-action');
      expect(chip.hidden).toBe(false);
      expect(chip.hasAttribute('aria-label')).toBe(false);
      expect(chip.getAttribute('aria-description')).toBe('Grouping tags');
      expect(chip.textContent).toBe('All');
      expect(observedTags).not.toHaveBeenCalled();
      chip.click();
      expect(observedTags).toHaveBeenCalledTimes(1);
      const input = expectDefined(
        root.querySelector<HTMLInputElement>('.abyss-options-page input'),
      );
      expect(document.activeElement).toBe(input);
      const page = expectDefined(root.querySelector('.abyss-options-page'));
      expect(page.querySelector('[aria-label], [title]')).toBeNull();
      const accessibleName = (control: Element) =>
        document.getElementById(expectDefined(control.getAttribute('aria-labelledby')))
          ?.textContent;
      expect(accessibleName(input)).toBe('Search tags');
      expect(accessibleName(find('.abyss-options-page .abyss-view-state-row-main'))).toBe('Back');
      const disclosure = (name: string) =>
        expectDefined(
          [...page.querySelectorAll<HTMLButtonElement>('[aria-expanded]')].find(
            (el) => accessibleName(el) === name,
          ),
        );
      expect(
        root.querySelector('.abyss-options-page .abyss-view-state-row-value')?.textContent,
      ).toBe('0 selected');
      const offered = [
        ...root.querySelectorAll('.abyss-prefixes .abyss-view-state-option-label'),
      ].map((el) => el.textContent);
      expect(offered).toEqual(expect.arrayContaining(['#pinned', '#later', '#idea']));
      expect(offered).not.toContain('#skip');
      expect(offered).not.toContain('#hidden');
      expect(offered).not.toContain('#old');
      expect(offered.filter((tag) => tag.toLowerCase() === '#next')).toEqual(['#next']);
      expect(offered.filter((tag) => tag === '#block')).toEqual(['#block']);
      choice('#block').click();
      expect(chip.textContent).toBe('#block');
      choice('#next').click();
      expect(read().tagGroupPrefixes).toEqual(['#block', '#next']);
      expect(chip.textContent).toBe('2 selected');
      choice('All tags').click();
      choice('#2026').click();
      expect(read().tagGroupPrefixes).toEqual(['#2026']);
      choice('All tags').click();
      const expand = disclosure('Expand #Project');
      expand.click();
      const names = () =>
        [...root.querySelectorAll('.abyss-prefixes .abyss-view-state-option-label')].map(
          (el) => el.textContent,
        );
      expect(names().slice(-4)).toEqual(['#Project', '#Project/a', '#project/b', '#project-alt']);
      disclosure('Expand #Project/a').click();
      choice('#Project/a/deep').click();
      expect(choice('#Project').getAttribute('aria-pressed')).toBe('mixed');
      choice('#Project').click();
      expect(choice('#Project/a/deep').disabled).toBe(true);
      disclosure('Collapse #Project').click();
      expect(names()).not.toContain('#Project/a/deep');
      expect(read().tagGroupPrefixes).toEqual(['#Project']);
      input.value = 'project/a';
      input.dispatchEvent(new Event('input'));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(read().tagGroupPrefixes).toEqual(['#Project']);
      input.value = '';
      input.dispatchEvent(new Event('input'));
      choice('#effort').click();
      expect(root.querySelector('.abyss-options-page')?.textContent).toContain('2 selected');
      find('.abyss-options-page .abyss-view-state-row-main').click();
      expect(document.activeElement).toBe(chip);
      expect(chip.textContent).toBe('2 selected');
      chip.click();
      choice('All tags').click();
      expect(read().tagGroupPrefixes).toBeUndefined();
      const search = expectDefined(
        root.querySelector<HTMLInputElement>('.abyss-options-page input'),
      );
      search.value = 'PROJECT/A';
      search.dispatchEvent(new Event('input'));
      search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(read().tagGroupPrefixes).toEqual(['#Project/a']);
      expect(read().filters).toEqual([]);
      search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(chip.textContent).toContain('#Project/a');
      choice('Date').click();
      await Promise.resolve();
      expect(chip.hidden).toBe(true);
      choice('Tag').click();
      await Promise.resolve();
      expect(read().tagGroupPrefixes).toEqual(['#Project/a']);
      const stored = state.get('centerListViewState');
      for (const other of ['list', 'kanban', 'timeline', 'canvas'] as const)
        if (other !== view)
          expect(
            taskCollectionListState({ ...stored, view: other }).tagGroupPrefixes,
          ).toBeUndefined();
      find('.abyss-view-state-reset-btn').click();
      expect(read().tagGroupPrefixes).toBeUndefined();
    } finally {
      controls.closeViewStatePopover();
      root.remove();
    }
  },
);

it.each(['kanban', 'timeline', 'canvas'] as const)(
  'retires stale %s options when the status catalog changes',
  (view) => {
    const state = new AppState();
    const settings = structuredClone(DEFAULT_SETTINGS);
    const registry = makeStubStore([]).statusRegistry;
    const root = document.body.createDiv();
    const controls = new ListViewControls({
      state,
      settings,
      statusRegistry: registry,
      saveViewState: async () => {},
      interactionOwnership: noInteractionOwnership,
      host: { root: () => root, formatDate: (v) => v },
    });
    try {
      controls.changeView({ type: 'add', view, newId: `new-${view}` });
      const button = controls.renderViewStateButton(root);
      button.click();
      expect(root.querySelector('.abyss-view-state-popover')).not.toBeNull();
      registry.replace([
        ...registry.all(),
        { id: 'custom', name: 'Fresh status', symbol: '!', type: 'todo', icon: '', core: false },
      ]);
      controls.renderPropertyChips(root);
      expect(root.querySelector('.abyss-view-state-popover')).toBeNull();
      button.click();
      expect(root.textContent).toContain('Fresh status');
    } finally {
      controls.closeViewStatePopover();
      root.remove();
    }
  },
);

it.each(['removed', 'reused'] as const)(
  'ignores a stale status toggle after its id was %s',
  async (change) => {
    const old = {
      id: 'custom',
      name: 'Old',
      symbol: '!',
      type: 'todo' as const,
      icon: '',
      core: false,
    };
    let statuses = [old];
    const settings = defaultTaskKanbanSettings();
    const row = taskStatusOptionsRow({
      read: () => settings,
      update: (patch) => Object.assign(settings, patch),
      statuses: () => statuses,
    });
    statuses = change === 'removed' ? [] : [{ ...old, name: 'New', symbol: '?' }];
    if (row.kind !== 'multi') throw Error('Expected visibility row');
    await row.onToggle('custom');
    expect(settings.hiddenStatuses).toEqual([]);
  },
);

describe('list view persistence ordering', () => {
  it('keeps a late camera save bound to the starting list without changing the new layout', () => {
    const state = new AppState();
    state.set('selectedList', 'inbox');
    const settings = structuredClone(DEFAULT_SETTINGS);
    const saveViewState = vi.fn(async () => {});
    const controls = new ListViewControls({
      state,
      settings,
      saveViewState,
      statusRegistry: makeStubStore([]).statusRegistry,
      interactionOwnership: noInteractionOwnership,
      host: { root: () => activeDocument.body, formatDate: (value) => value },
    });
    controls.changeView({ type: 'add', view: 'canvas', newId: 'canvas' });
    const camera = controls.canvasCamera();
    expect(camera.viewport).toBeUndefined();
    controls.changeView({ type: 'add', view: 'kanban', newId: 'kanban' });
    state.set('selectedList', 'today');
    controls.initializeListViewState();
    const current = state.get('centerListViewState');
    const position = { centerX: 500, centerY: -50, scale: 0.8 };
    camera.save(position);
    expect(state.get('centerListViewState')).toBe(current);
    expect(controls.canvasCamera().viewport).toBeUndefined();
    expect(settings.listViewStates?.['inbox']).toMatchObject({
      view: 'kanban',
      tabs: {
        items: [
          { id: 'list' },
          { id: 'canvas', state: { canvasViewport: position } },
          { id: 'kanban' },
        ],
      },
    });
    expect(saveViewState).toHaveBeenCalledTimes(3);
    state.set('selectedList', 'inbox');
    controls.initializeListViewState();
    controls.changeView({ type: 'select', id: 'canvas' });
    expect(controls.canvasCamera().viewport).toEqual(position);
  });
  it('updates the settings entry, starts one save, then notifies state without waiting for persistence', async () => {
    const state = new AppState();
    state.set('selectedList', 'inbox');
    const settings = structuredClone(DEFAULT_SETTINGS);
    const pending = deferred<void>();
    const events: string[] = [];
    const store = makeStubStore([]);
    const previous = state.get('centerListViewState');
    const expected: ListViewState = { ...previous, filters: [{ type: 'tag', value: '#work' }] };
    const saveViewState = vi.fn(() => {
      expect(settings.listViewStates?.['inbox']).toEqual(expected);
      expect(state.get('centerListViewState')).toBe(previous);
      events.push('save');
      return pending.promise;
    });
    const controls = new ListViewControls({
      state,
      settings,
      statusRegistry: store.statusRegistry,
      interactionOwnership: noInteractionOwnership,
      saveViewState,
      host: {
        root: () => activeDocument.body,
        formatDate: (value) => value,
      },
    });
    const off = state.on('centerListViewState', (next) => {
      expect(next).toEqual(expected);
      expect(saveViewState).toHaveBeenCalledTimes(1);
      events.push('state');
    });
    try {
      controls.addPropertyFilter({ type: 'tag', value: '#work' });
      expect(events).toEqual(['save', 'state']);
      expect(state.get('centerListViewState')).toEqual(expected);
      pending.resolve();
      await pending.promise;
      expect(events).toEqual(['save', 'state']);
      expect(saveViewState).toHaveBeenCalledTimes(1);
    } finally {
      off();
    }
  });
});

describe('case-compatible physical saved keys', () => {
  it('reads and stores one old tag alias without deleting it', () => {
    const state = new AppState();
    state.set('selectedList', { type: 'tag', tag: '#work' });
    const settings = structuredClone(DEFAULT_SETTINGS),
      saved = {
        groupBy: 'priority' as const,
        sortBy: { field: 'title' as const, dir: 'asc' as const },
        filters: [],
      };
    settings.listViewStates = { 'tag:#Work': saved };
    const store = makeStubStore([]),
      controls = new ListViewControls({
        state,
        settings,
        statusRegistry: store.statusRegistry,
        interactionOwnership: noInteractionOwnership,
        saveViewState: async () => {},
        host: { root: () => activeDocument.body, formatDate: (value) => value },
      });
    expect(controls.activeListKey()).toBe('tag:#work');
    controls.initializeListViewState();
    expect(state.get('centerListViewState')).toBe(saved);
    controls.addPropertyFilter({ type: 'tag', value: '#new' });
    expect(Object.keys(settings.listViewStates)).toEqual(['tag:#Work']);
    expect(settings.listViewStates['tag:#Work']?.filters).toEqual([{ type: 'tag', value: '#new' }]);
  });
  it('promoted discovered-looking configured ID uses its own missing/existing physical key', () => {
    const state = new AppState(),
      id = 'discovered:tag:%23Work';
    state.set('selectedList', { type: 'group', groupId: id });
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.tagGroups = [{ id, name: 'Promoted', mode: 'manual', tags: ['#Work'] }];
    settings.listViewStates = {
      'group:discovered:tag:%23work': {
        groupBy: 'priority',
        sortBy: { field: 'title', dir: 'asc' },
        filters: [],
      },
    };
    const store = makeStubStore([]),
      controls = new ListViewControls({
        state,
        settings,
        statusRegistry: store.statusRegistry,
        interactionOwnership: noInteractionOwnership,
        saveViewState: async () => {},
        host: { root: () => activeDocument.body, formatDate: (value) => value },
      });
    controls.initializeListViewState();
    expect(state.get('centerListViewState').groupBy).toBe('none');
    controls.addPropertyFilter({ type: 'tag', value: '#new' });
    expect(settings.listViewStates[`group:${id}`]?.filters).toEqual([
      { type: 'tag', value: '#new' },
    ]);
    expect(settings.listViewStates['group:discovered:tag:%23work']?.groupBy).toBe('priority');
    controls.initializeListViewState();
    expect(state.get('centerListViewState').filters).toEqual([{ type: 'tag', value: '#new' }]);
  });
});

describe('initial list options indicator', () => {
  it('renders filter-only inactive and a real group customization active', () => {
    const state = new AppState();
    state.set('selectedList', { type: 'tag', tag: '#work' });
    const settings = structuredClone(DEFAULT_SETTINGS);
    const store = makeStubStore([]);
    const container = activeDocument.body.createDiv();
    const controls = new ListViewControls({
      state,
      settings,
      statusRegistry: store.statusRegistry,
      interactionOwnership: noInteractionOwnership,
      saveViewState: async () => {},
      host: { root: () => container, formatDate: (value) => value },
    });
    const filtered: ListViewState = {
      ...getListViewDefaults('tag:#work'),
      filters: [{ type: 'tag', value: '#home' }],
    };
    state.set('centerListViewState', filtered);
    expect(
      controls.renderViewStateButton(container).classList.contains('abyss-view-state-btn--active'),
    ).toBe(false);
    state.set('centerListViewState', { ...filtered, groupBy: 'priority' });
    expect(
      controls.renderViewStateButton(container).classList.contains('abyss-view-state-btn--active'),
    ).toBe(true);
    container.remove();
  });
});

describe('mounted tag polarity chips', () => {
  it('retains focused filter controls on a source refresh and removes the correct updated filter', () => {
    const state = new AppState();
    const root = document.body.createDiv();
    const controls = new ListViewControls({
      state,
      settings: structuredClone(DEFAULT_SETTINGS),
      statusRegistry: makeStubStore([]).statusRegistry,
      interactionOwnership: noInteractionOwnership,
      saveViewState: async () => {},
      host: { root: () => root, formatDate: (value) => value },
    });
    try {
      controls.addPropertyFilter({ type: 'tag', value: '#work' });
      controls.addPropertyFilter({ type: 'priority', value: 'A' });
      const options = controls.renderViewStateButton(root);
      let chips = controls.renderPropertyChips(root, options);
      const close = expectDefined(root.querySelector<HTMLButtonElement>('.abyss-filter-chip-x'));
      close.focus();
      chips = controls.renderPropertyChips(root, options, chips);
      expect(document.activeElement).toBe(close);
      expect(root.querySelectorAll('.abyss-filter-chip')).toHaveLength(2);
      close.click();
      chips = controls.renderPropertyChips(root, options, chips);
      expect(root.querySelectorAll('.abyss-filter-chip')).toHaveLength(1);
      expect(chips[0]?.textContent).toContain('Highest');
      const remaining = expectDefined(
        root.querySelector<HTMLButtonElement>('.abyss-filter-chip-x'),
      );
      expect(document.activeElement).toBe(remaining);
      remaining.click();
      controls.renderPropertyChips(root, options, chips);
      expect(state.get('centerListViewState').filters).toEqual([]);
      expect(document.activeElement).toBe(options);
    } finally {
      root.remove();
    }
  });
  it('replaces aliases at the original slot, preserves selected spelling and removes through the chip button', () => {
    const state = new AppState();
    const settings = structuredClone(DEFAULT_SETTINGS);
    state.set('selectedList', 'inbox');
    const saveViewState = vi.fn(async () => {});
    const root = document.body.createDiv();
    const controls = new ListViewControls({
      state,
      settings,
      saveViewState,
      statusRegistry: makeStubStore([]).statusRegistry,
      interactionOwnership: noInteractionOwnership,
      host: { root: () => root, formatDate: (value) => value },
    });
    const button = controls.renderViewStateButton(root);
    const render = () => {
      root.querySelectorAll('.abyss-filter-chip').forEach((chip) => {
        chip.remove();
      });
      controls.renderPropertyChips(root, button);
    };
    const off = state.on('centerListViewState', render);
    try {
      controls.addPropertyFilter({ type: 'tag', value: '#work' });
      const included = state.get('centerListViewState');
      controls.addPropertyFilter({ type: 'tag', value: '#WORK' });
      expect(state.get('centerListViewState')).toBe(included);
      expect(saveViewState).toHaveBeenCalledTimes(1);
      controls.addPropertyFilter({ type: 'priority', value: 'A' });
      controls.addPropertyFilter({ type: 'tag-exclude', value: '#Work' });
      expect(
        [...root.querySelectorAll('.abyss-filter-chip-label')].map((el) => el.textContent),
      ).toEqual(['−#Work', '🔺 Highest']);
      expect(saveViewState).toHaveBeenCalledTimes(3);
      controls.addPropertyFilter({ type: 'tag-exclude', value: '#WORK' });
      expect(saveViewState).toHaveBeenCalledTimes(3);
      expect(state.get('centerListViewState').filters).toEqual([
        { type: 'tag-exclude', value: '#Work' },
        { type: 'priority', value: 'A' },
      ]);
      controls.addPropertyFilter({ type: 'tag', value: '#work/deep' });
      expect(state.get('centerListViewState').filters).toHaveLength(3);
      root.querySelector<HTMLButtonElement>('.abyss-filter-chip-x')?.click();
      expect(state.get('centerListViewState').filters).toEqual([
        { type: 'priority', value: 'A' },
        { type: 'tag', value: '#work/deep' },
      ]);
      expect(settings.listViewStates?.['inbox']?.filters).toEqual(
        state.get('centerListViewState').filters,
      );
      expect(saveViewState).toHaveBeenCalledTimes(5);
    } finally {
      off();
      root.remove();
    }
  });
  it('displays canonical hashes for bare and authored inclusion and exclusion values', () => {
    const state = new AppState();
    state.set('centerListViewState', {
      ...getListViewDefaults('all'),
      filters: [
        { type: 'tag', value: 'Work' },
        { type: 'tag-exclude', value: '#Private' },
        { type: 'tag-exclude', value: 'Work/deep' },
      ],
    });
    const root = document.body.createDiv();
    const controls = new ListViewControls({
      state,
      settings: structuredClone(DEFAULT_SETTINGS),
      statusRegistry: makeStubStore([]).statusRegistry,
      interactionOwnership: noInteractionOwnership,
      saveViewState: async () => {},
      host: { root: () => root, formatDate: (value) => value },
    });
    try {
      controls.renderPropertyChips(root, controls.renderViewStateButton(root));
      expect(
        [...root.querySelectorAll('.abyss-filter-chip-label')].map((el) => el.textContent),
      ).toEqual(['#Work', '−#Private', '−#Work/deep']);
    } finally {
      root.remove();
    }
  });
});

describe('task collection view controls', () => {
  it.each(['kanban', 'timeline', 'canvas'] as const)(
    'edits %s organization and visibility without changing saved List preferences',
    async (view) => {
      const state = new AppState();
      const settings = structuredClone(DEFAULT_SETTINGS);
      const root = document.body.createDiv();
      const controls = new ListViewControls({
        state,
        settings,
        saveViewState: async () => {},
        statusRegistry: makeStubStore([]).statusRegistry,
        interactionOwnership: noInteractionOwnership,
        host: { root: () => root, formatDate: (v) => v },
      });
      const list: ListViewState = {
        groupBy: 'date',
        sortBy: { field: 'title', dir: 'desc' },
        statusGroups: ['todo'],
        filters: [{ type: 'tag', value: '#work' }],
      };
      state.set('centerListViewState', list);
      controls.changeView({ type: 'add', view, newId: view });
      const options = controls.renderViewStateButton(root);
      options.click();
      const row = (label: string): HTMLElement => {
        const value = [...root.querySelectorAll<HTMLElement>('.abyss-view-state-row')].find(
          (el) => el.querySelector('.abyss-view-state-row-label')?.textContent === label,
        );
        if (value === undefined) throw new Error(`Missing row ${label}`);
        return value;
      };
      const choose = (label: string, option: string): void => {
        const section = row(label);
        const main = section.querySelector<HTMLButtonElement>('.abyss-view-state-row-main');
        if (main?.getAttribute('aria-expanded') !== 'true') main?.click();
        const button = [
          ...section.querySelectorAll<HTMLButtonElement>('.abyss-view-state-option'),
        ].find((el) => el.querySelector('.abyss-view-state-option-label')?.textContent === option);
        if (button === undefined) throw new Error(`Missing option ${option}`);
        button.click();
      };
      try {
        const verifyDependencyMode = (): void => {
          if (view === 'canvas') expect(root.textContent).not.toContain('Dependencies');
          else {
            choose('Dependencies', 'Unblocked');
            expect(taskCollectionListState(state.get('centerListViewState')).dependencyFilter).toBe(
              'unblocked',
            );
          }
        };
        verifyDependencyMode();
        if (view === 'canvas') {
          expect(root.textContent).not.toContain('Group by');
          expect(row('Sort by').textContent).toContain('Branches');
          choose('Sort by', 'Date');
          expect(state.get('centerListViewState').canvas).toMatchObject({
            branchOrder: false,
            sortBy: { field: 'date', dir: 'asc' },
          });
          choose('Sort by', 'Branches');
          expect(state.get('centerListViewState').canvas).toMatchObject({ branchOrder: true });
          choose('Grid', 'Hidden');
          const tray = row('Unlinked tasks');
          const summary = expectDefined(tray.querySelector('.abyss-view-state-row-value'));
          expect(summary.textContent).toBe('Active · 1 row');
          expectDefined(
            tray.querySelector<HTMLButtonElement>('.abyss-view-state-row-main'),
          ).click();
          expect(tray.querySelector('.abyss-view-state-row')).toBeNull();
          choose('Unlinked tasks', '2 rows');
          await Promise.resolve();
          expect(summary.textContent).toBe('Active · 2 rows');
          choose('Unlinked tasks', 'All');
          expect(state.get('centerListViewState').canvas).toMatchObject({
            unlinkedFilter: 'all',
            showUnlinked: true,
            unlinkedRows: 2,
          });
          choose('Unlinked tasks', '1 row');
          await Promise.resolve();
          expect(summary.textContent).toBe('All · 1 row');
          choose('Unlinked tasks', 'Active');
          expect(state.get('centerListViewState').canvas).toMatchObject({
            unlinkedFilter: 'active',
            unlinkedRows: 1,
          });
          choose('Unlinked tasks', '2 rows');
          choose('Unlinked tasks', 'Hidden');
          choose('Task metadata', 'Hidden');
          choose('Description', '2 lines');
          expect(state.get('centerListViewState').canvas).toMatchObject({
            showGrid: false,
            showUnlinked: false,
            showMetadata: false,
            descriptionLines: 2,
          });
        } else choose('Group by', 'Priority');
        choose('Sort by', view === 'kanban' ? 'Priority ↑' : 'Priority');
        expect(state.get('centerListViewState')).toMatchObject({
          filters: [],
          view,
          [view]: {
            ...(view === 'canvas' ? {} : { groupBy: 'priority' }),
            sortBy: { field: 'priority', dir: view === 'kanban' ? 'desc' : 'asc' },
          },
        });
        if (view === 'canvas') {
          const organization = taskCollectionListState(state.get('centerListViewState'));
          expect(organization).toMatchObject({
            groupBy: 'none',
            sortBy: { field: 'priority', dir: 'asc' },
            filters: [],
          });
          expect(organization.statusGroups).toBeUndefined();
        }
        if (view === 'timeline') {
          choose('Scale', 'Week');
          choose('Scheduled', 'Hidden');
          choose('Undated tasks', 'Hidden');
          expect(state.get('centerListViewState').timeline).toMatchObject({
            scale: 'week',
            showScheduled: false,
            showUnscheduled: false,
          });
        }
        choose('Show', 'Active');
        await Promise.resolve();
        expect(row('Show').querySelector('.abyss-view-state-row-value')?.textContent).toBe(
          'Active',
        );
        const hiddenStatuses = () =>
          expectDefined(state.get('centerListViewState')[view]).hiddenStatuses;
        expect(hiddenStatuses()).toEqual(['status-3', 'status-4']);
        choose('Show', 'All');
        expect(hiddenStatuses()).toEqual([]);
        choose('Show', 'Done');
        expect(hiddenStatuses()).toHaveLength(1);
        controls.closeViewStatePopover();
        controls.changeView({ type: 'select', id: 'list' });
        expect(state.get('centerListViewState')).toMatchObject(list);
        options.click();
        choose('Dependencies', 'Blocked');
        expect(state.get('centerListViewState').dependencyFilter).toBe('blocked');
        controls.changeView({ type: 'select', id: view });
        expect(taskCollectionListState(state.get('centerListViewState')).dependencyFilter).toBe(
          { canvas: undefined, kanban: 'unblocked', timeline: 'unblocked' }[view],
        );
        options.click();
        expectDefined(root.querySelector<HTMLButtonElement>('.abyss-view-state-reset-btn')).click();
        expect(state.get('centerListViewState')).toMatchObject({
          view,
          sortBy: { field: 'date', dir: 'asc' },
          groupBy: 'date',
          filters: [],
          [view]: {
            ...(view === 'canvas'
              ? { showGrid: true, showUnlinked: true, unlinkedRows: 1 }
              : { groupBy: 'none' }),
            hiddenStatuses: [],
            sortBy: { field: view === 'kanban' ? 'priority' : 'date', dir: 'asc' },
          },
        });
        const resetOptions = controls.renderViewStateButton(root);
        expect(resetOptions.classList.contains('abyss-view-state-btn--active')).toBe(false);
        resetOptions.click();
        expect(root.querySelector('.abyss-view-state-reset-btn')).toBeNull();
      } finally {
        controls.closeViewStatePopover();
        root.remove();
      }
    },
  );
});

it('keeps Kanban status visibility in settings order and offers the same grouping fields as List except status', async () => {
  const state = new AppState();
  const settings = structuredClone(DEFAULT_SETTINGS);
  const registry = makeStubStore([]).statusRegistry;
  registry.replace([
    ...registry.all(),
    { id: 'important', name: 'Important', symbol: '!', type: 'todo', icon: '', core: false },
  ]);
  const root = document.body.createDiv();
  const controls = new ListViewControls({
    state,
    settings,
    saveViewState: async () => {},
    statusRegistry: registry,
    interactionOwnership: noInteractionOwnership,
    host: { root: () => root, formatDate: (v) => v },
  });
  try {
    controls.changeView({ type: 'add', view: 'kanban', newId: 'kanban' });
    controls.renderViewStateButton(root).click();
    const row = (label: string) =>
      expectDefined(
        [...root.querySelectorAll<HTMLElement>('.abyss-view-state-row')].find(
          (el) => el.querySelector('.abyss-view-state-row-label')?.textContent === label,
        ),
      );
    const labels = (el: HTMLElement) =>
      [...el.querySelectorAll('.abyss-view-state-option-label')].map((x) => x.textContent);
    const groups = row('Group by');
    expectDefined(groups.querySelector<HTMLButtonElement>('.abyss-view-state-row-main')).click();
    expect(labels(groups)).toEqual([
      'None',
      'Date',
      'Priority',
      'Tag',
      'Source note',
      'Outgoing link',
    ]);
    const show = row('Show');
    expectDefined(show.querySelector<HTMLButtonElement>('.abyss-view-state-row-main')).click();
    const ordered = registry
      .grouped()
      .flatMap((g) => g.statuses)
      .map((s) => s.name);
    expect(labels(show).slice(2)).toEqual(ordered);
    expect(labels(show).slice(0, 2)).toEqual(['Active', 'All']);
    expectDefined(
      [...show.querySelectorAll<HTMLButtonElement>('.abyss-view-state-option')].find(
        (b) => b.querySelector('.abyss-view-state-option-label')?.textContent === 'Active',
      ),
    ).click();
    await Promise.resolve();
    expect(state.get('centerListViewState').kanban?.hiddenStatuses).toEqual([
      'status-3',
      'status-4',
    ]);
    expect(labels(show).slice(2)).toEqual(ordered);
    const first = expectDefined(
      [...show.querySelectorAll<HTMLButtonElement>('.abyss-view-state-option')].find(
        (b) => b.querySelector('.abyss-view-state-option-label')?.textContent === ordered[0],
      ),
    );
    first.click();
    await Promise.resolve();
    expect(labels(show).slice(2)).toEqual(ordered);
    expect(first.getAttribute('aria-pressed')).toBe('false');
    first.click();
    await Promise.resolve();
    expect(labels(show).slice(2)).toEqual(ordered);
  } finally {
    controls.closeViewStatePopover();
    root.remove();
  }
});

it('routes delayed camera writes by tab id and ignores removed canvases', () => {
  const state = new AppState();
  const settings = structuredClone(DEFAULT_SETTINGS);
  const controls = new ListViewControls({
    state,
    settings,
    saveViewState: async () => {},
    statusRegistry: makeStubStore([]).statusRegistry,
    interactionOwnership: noInteractionOwnership,
    host: { root: () => activeDocument.body, formatDate: (v) => v },
  });
  controls.changeView({ type: 'add', view: 'canvas', newId: 'one' });
  const first = controls.canvasCamera();
  controls.changeView({ type: 'add', view: 'canvas', newId: 'two' });
  const position = { centerX: 22, centerY: 3, scale: 1 };
  first.save(position);
  expect(controls.canvasCamera().viewport).toBeUndefined();
  controls.changeView({ type: 'select', id: 'one' });
  expect(controls.canvasCamera().viewport).toEqual(position);
  controls.changeView({ type: 'delete', id: 'one' });
  first.save({ ...position, centerY: 44 });
  expect(controls.canvasCamera().viewport).toBeUndefined();
  expect(settings.listViewStates?.['today']?.tabs?.items.map((t) => t.id)).toEqual(['list', 'two']);
});
