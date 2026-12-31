import { describe, expect, it, vi } from 'vitest';
import { AppState, type ListSelection } from '../src/app/AppState';
import { CenterPanel } from '../src/panels/CenterPanel';
import type { CalViewType } from '../src/panels/calendar/calendarViewType';
import { ListViewControls } from '../src/panels/center/ListViewControls';
import { DEFAULT_SETTINGS, getListViewDefaults } from '../src/settings/defaults';
import type { CalendarSettings, ListViewState } from '../src/settings/types';
import { noInteractionOwnership } from '../src/ui/interactionOwnership';
import { PanelNavigator, type PanelNavigationCenterPort } from '../src/views/panelNavigation';
import {
  configuredTaskApplication,
  createAppWithFiles,
  expectDefined,
  makeStubStore,
  methodOf,
  useRealMoment,
} from './helpers';
import { useTaskPanelViewport } from './support/taskPanelViewport';

useTaskPanelViewport();

useRealMoment();

function settings(overrides: Partial<CalendarSettings> = {}): CalendarSettings {
  return { ...structuredClone(DEFAULT_SETTINGS), ...overrides };
}

function listState(groupBy: ListViewState['groupBy']): ListViewState {
  return {
    groupBy,
    sortBy: { field: 'title', dir: 'desc' },
    filters: [],
    statusGroups: ['todo'],
  };
}

function harness(
  options: {
    mode?: 'tasks' | 'calendar' | 'projects' | 'search';
    selection?: ListSelection;
    calendarView?: CalViewType;
    settings?: CalendarSettings;
  } = {},
) {
  const state = new AppState();
  if (options.mode !== undefined) state.set('mode', options.mode);
  if (options.selection !== undefined) state.set('selectedList', options.selection);
  let calendarView = options.calendarView ?? 'month';
  const finishProjectTableEditorBefore = vi.fn((action: () => void) => {
    action();
  });
  const center: PanelNavigationCenterPort = {
    calendarView: vi.fn(() => calendarView),
    setCalendarView: vi.fn((view: CalViewType) => {
      calendarView = view;
    }),
    openQuickCapture: vi.fn(),
    finishProjectTableEditorBefore,
    clearTaskSearchReveal: vi.fn(),
  };
  const save = vi.fn().mockResolvedValue(undefined);
  const navigator = new PanelNavigator(state, options.settings ?? settings(), center, save);
  return { state, center, navigator, save, finishProjectTableEditorBefore };
}

describe('center inspector selection', () => {
  it.each(['A', 'B'])(
    'clears dependency history when an ordinary center card selects %s',
    async (title) => {
      const app = await createAppWithFiles({
        'tasks.md': '\n- [ ] A\n- [ ] B\n',
      });
      const application = configuredTaskApplication(app, DEFAULT_SETTINGS);
      await application.index.initialize();
      const state = new AppState();
      state.set('selectedList', 'inbox');
      const center = new CenterPanel({
        state,
        app,
        settings: DEFAULT_SETTINGS,
        queries: application.index,
        statusRegistry: application.statusRegistry,
      });
      const container = activeDocument.body.createDiv();
      center.mount(container);
      try {
        const nodes = application.index.listNodes();
        const a = expectDefined(nodes.find(({ node }) => node.title === 'A'));
        const b = expectDefined(nodes.find(({ node }) => node.title === 'B'));
        state.set('taskStack', [a.root]);
        state.openInspectorDependency(b);
        const card = expectDefined(
          container.querySelector<HTMLElement>(
            `.abyss-task-card[data-line="${title === 'A' ? '1' : '2'}"]`,
          ),
        );
        card.click();
        expect(state.get('taskStack').map((node) => node.title)).toEqual([title]);
        expect(state.get('inspectorBackStack')).toEqual([]);
        expect(state.backInspectorDependency()).toBe(false);
      } finally {
        center.destroy();
        container.remove();
        application.index.destroy();
      }
    },
  );
});

describe('PanelNavigator', () => {
  function leaf(config: CalendarSettings) {
    const { state, navigator, save } = harness({ selection: 'inbox', settings: config });
    const controls = new ListViewControls({
      state,
      settings: config,
      saveViewState: save,
      statusRegistry: makeStubStore([]).statusRegistry,
      interactionOwnership: noInteractionOwnership,
      host: { root: () => activeDocument.body, formatDate: (value) => value },
    });
    controls.initializeListViewState();
    return { controls, navigator, state, save };
  }

  it('keeps edits on the initial List when a second panel adds a tab or leaves', () => {
    const config = settings();
    const a = leaf(config),
      b = leaf(config),
      c = leaf(config);
    const filter = { type: 'tag' as const, value: '#one' };
    a.controls.addPropertyFilter(filter);
    b.navigator.openList('today');
    expect(config.listViewStates?.['inbox']?.filters).toEqual([filter]);
    expect(b.save).not.toHaveBeenCalled();
    c.controls.changeView({ type: 'add', view: 'list', newId: 'plan' });
    expect(config.listViewStates?.['inbox']?.tabs?.items[0]?.state?.filters).toEqual([filter]);
    a.navigator.followTagRename({ oldTag: '#other', newTag: '#renamed', scope: 'prefix' });
    expect(a.state.get('centerListViewState').tabs?.activeId).toBe('list');
  });

  it.each([
    { type: 'tag', value: '#red' },
    { type: 'file', filePath: 'work.md' },
  ] as const)(
    'shows a $type filter already applied in a second panel without writing it again',
    (filter) => {
      const config = settings();
      const a = leaf(config),
        b = leaf(config);
      a.controls.addPropertyFilter(filter);
      const chips = () => b.controls.renderPropertyChips(document.createElement('div'));
      expect(b.state.get('centerListViewState').filters).toEqual([]);
      expect(chips()).toHaveLength(0);
      b.controls.addPropertyFilter(filter);
      expect(chips()).toHaveLength(1);
      expect(b.save).not.toHaveBeenCalled();
      b.controls.addPropertyFilter({ type: 'tag', value: '#blue' });
      expect(chips()).toHaveLength(2);
    },
  );

  it('keeps the collapse requested on screen when the same column changed in another panel', () => {
    const config = settings();
    const a = leaf(config);
    a.controls.changeView({ type: 'add', view: 'kanban', newId: 'plan' });
    const b = leaf(config);
    a.controls.toggleColumn('first');
    b.controls.toggleColumn('first');
    expect(b.state.get('centerListViewState').kanban?.collapsedColumns).toEqual(['first']);
    expect(b.save).not.toHaveBeenCalled();
    a.controls.toggleColumn('second');
    b.controls.toggleColumn('first');
    expect(config.listViewStates?.['inbox']?.kanban?.collapsedColumns).toEqual(['second']);
  });

  it('never removes a different filter when the same chip was removed in another panel', () => {
    const config = settings();
    const a = leaf(config);
    a.controls.changeView({ type: 'add', view: 'list', newId: 'plan' });
    for (const value of ['#one', '#two']) a.controls.addPropertyFilter({ type: 'tag', value });
    const b = leaf(config);
    for (const node of [a, b].map(
      ({ controls }) => controls.renderPropertyChips(document.createElement('div'))[0],
    )) {
      expectDefined(node?.querySelector('button')).click();
    }
    expect(config.listViewStates?.['inbox']?.filters).toEqual([{ type: 'tag', value: '#two' }]);
    expect(b.state.get('centerListViewState').filters).toEqual([{ type: 'tag', value: '#two' }]);
    expect(b.save).not.toHaveBeenCalled();
  });

  it('does not save or publish metadata when an unchanged name is submitted', () => {
    const a = leaf(settings());
    const commits = vi.fn();
    a.state.onCommit(commits);
    a.controls.changeView({ type: 'edit', id: 'list', name: ' ' });
    expect(a.save).not.toHaveBeenCalled();
    expect(commits).not.toHaveBeenCalled();
  });

  it('applies edits to the visible tab without losing newer tabs from a second panel', () => {
    const config = settings();
    const a = leaf(config);
    const b = leaf(config);
    a.controls.changeView({ type: 'add', view: 'list', newId: 'plan' });
    b.controls.addPropertyFilter({ type: 'tag', value: '#work' });
    const saved = () => expectDefined(config.listViewStates?.['inbox']);
    expect(saved().tabs?.items.map((tab) => tab.id)).toEqual(['list', 'plan']);
    a.controls.changeView({ type: 'duplicate', id: 'plan', newId: 'copy' });
    expect(saved().filters).toEqual([]);
    expect(saved().tabs?.items[0]?.state?.filters).toEqual([{ type: 'tag', value: '#work' }]);
    a.controls.changeView({ type: 'delete', id: 'list' });
    b.controls.addPropertyFilter({ type: 'tag', value: '#stale' });
    expect(saved().filters).toEqual([]);
    expect(saved().tabs?.items.map((tab) => tab.id)).toEqual(['plan', 'copy']);
    expect(b.state.get('centerListViewState')).toBe(saved());
  });

  it('keeps the existing tab set at the new project key when a stale panel follows a rename', () => {
    const after = 'Projects/After.md';
    const before = 'Projects/Before.md';
    const saved = { ...listState('tag'), tabs: { activeId: 'plan', items: [{ id: 'plan' }] } };
    const config = settings({ listViewStates: { [`project:${after}`]: saved } });
    const { state, navigator } = harness({
      selection: { type: 'project', path: before },
      settings: config,
    });
    navigator.followNoteRename(before, after);
    expect(state.get('centerListViewState')).toBe(saved);
    expect(config.listViewStates).not.toHaveProperty([`project:${before}`]);
  });

  it('ignores a remounted camera from a tab deleted in another panel', () => {
    const config = settings();
    const a = leaf(config);
    a.controls.changeView({ type: 'add', view: 'canvas', newId: 'first' });
    const b = leaf(config);
    a.controls.changeView({ type: 'add', view: 'canvas', newId: 'second' });
    a.controls.changeView({ type: 'delete', id: 'first' });
    b.controls.canvasCamera().save({ centerX: 22, centerY: 40, scale: 1 });
    expect(a.controls.canvasCamera().viewport).toBeUndefined();
    expect(b.save).not.toHaveBeenCalled();
  });

  it('routes a pending camera to its renamed source before the surface unmounts', () => {
    const config = settings();
    const { controls, navigator } = leaf(config);
    navigator.openList({ type: 'project', path: 'Projects/A.md' });
    controls.changeView({ type: 'add', view: 'canvas', newId: 'board' });
    const camera = controls.canvasCamera();
    const states = expectDefined(config.listViewStates);
    states['project:Projects/B.md'] = expectDefined(states['project:Projects/A.md']);
    delete states['project:Projects/A.md'];
    controls.followSourceRename({ oldPath: 'Projects/A.md', path: 'Projects/B.md' });
    navigator.followNoteRename('Projects/A.md', 'Projects/B.md');
    const position = { centerX: 22, centerY: 40, scale: 1 };
    camera.save(position);
    expect(states['project:Projects/B.md'].canvasViewport).toEqual(position);
    expect(states['project:Projects/A.md']).toBeUndefined();
  });

  it('keeps camera saves after tag rename and ignores a disposed camera after tab deletion', () => {
    const config = settings();
    const { controls, navigator, save } = leaf(config);
    navigator.openList({ type: 'tag', tag: '#before' });
    controls.changeView({ type: 'add', view: 'canvas', newId: 'canvas' });
    const camera = controls.canvasCamera();
    const change = { oldTag: '#before', newTag: '#after', scope: 'prefix' as const };
    const states = expectDefined(config.listViewStates);
    states['tag:#after'] = expectDefined(states['tag:#before']);
    delete states['tag:#before'];
    controls.followSourceRename(change);
    navigator.followTagRename(change);
    const position = { centerX: 22, centerY: 40, scale: 1 };
    camera.save(position);
    controls.changeView({ type: 'select', id: 'list' });
    controls.changeView({ type: 'select', id: 'canvas' });
    expect(controls.canvasCamera().viewport).toEqual(position);
    controls.changeView({ type: 'delete', id: 'canvas' });
    save.mockClear();
    camera.save(position);
    expect(save).not.toHaveBeenCalled();
  });

  it('preserves a flushed Canvas camera when leaving a list and returning', () => {
    const config = settings();
    const { state, navigator, save } = harness({ selection: 'inbox', settings: config });
    const controls = new ListViewControls({
      state,
      settings: config,
      saveViewState: save,
      statusRegistry: makeStubStore([]).statusRegistry,
      interactionOwnership: noInteractionOwnership,
      host: { root: () => activeDocument.body, formatDate: (value) => value },
    });
    controls.changeView({ type: 'add', view: 'canvas', newId: 'canvas' });
    const position = { centerX: 44, centerY: -74, scale: 0.9 };
    controls.canvasCamera().save(position);
    navigator.openList('today');
    expect(controls.canvasCamera().viewport).toBeUndefined();
    navigator.openList('inbox');
    expect(controls.canvasCamera().viewport).toEqual(position);
  });

  it('opens a specific project atomically and preserves the outgoing Tasks view', () => {
    const saved = settings();
    const { state, navigator, save } = harness({ selection: 'inbox', settings: saved });
    const view = listState('priority');
    state.set('centerListViewState', view);
    const observed: unknown[] = [];
    state.onCommit(() => observed.push([state.get('mode'), state.get('projectsPanel')]));

    navigator.openProjects('Projects/A.md');

    expect(observed).toEqual([['projects', { view: 'dashboard', path: 'Projects/A.md' }]]);
    expect(saved.listViewStates?.['inbox']).toEqual(view);
    expect(save).toHaveBeenCalledTimes(1);
    navigator.openTasks();
    expect(state.get('selectedList')).toBe('inbox');
    expect(state.get('centerListViewState')).toEqual(view);
  });

  it('waits for the current project editor before opening another dashboard', () => {
    const { state, navigator, finishProjectTableEditorBefore } = harness({ mode: 'projects' });
    let apply: (() => void) | undefined;
    finishProjectTableEditorBefore.mockImplementation((next) => {
      apply = next;
    });
    navigator.openProjects('Projects/B.md');
    expect(state.get('projectsPanel')).toEqual({ view: 'table' });
    expectDefined(apply)();
    expect(state.get('projectsPanel')).toEqual({ view: 'dashboard', path: 'Projects/B.md' });
  });

  it.each(['today', 'inbox'] as const)(
    'notifies an accepted %s destination after its complete state commit',
    (selection) => {
      const { state, center, navigator } = harness();
      state.set('centerFilter', 'needle');
      const order: string[] = [];
      state.onCommit(() => order.push('state'));
      const committed = vi.fn(() => {
        expect(state.get('selectedList')).toBe(selection);
        expect(state.get('centerFilter')).toBe('');
        expect(state.get('mode')).toBe('tasks');
        order.push('callback');
      });

      navigator.openList(selection, undefined, committed);

      expect(committed).toHaveBeenCalledTimes(1);
      expect(order).toEqual(['state', 'callback']);
      expect(methodOf(center, 'clearTaskSearchReveal')).toHaveBeenCalledTimes(1);
    },
  );

  it('notifies only after the accepted transition afterCommit', () => {
    const { state, center, navigator } = harness();
    const order: string[] = [];
    const committed = vi.fn(() => order.push('callback'));
    navigator.openList(
      'inbox',
      {
        canCommit: () => true,
        commit: () => order.push('transition'),
        afterCommit: () => {
          expect(state.get('selectedList')).toBe('inbox');
          order.push('afterCommit');
        },
      },
      committed,
    );
    expect(order).toEqual(['transition', 'afterCommit', 'callback']);
    expect(methodOf(center, 'clearTaskSearchReveal')).not.toHaveBeenCalled();
  });

  it('does not notify for a rejected transition', () => {
    const { state, navigator } = harness();
    const committed = vi.fn();
    const commit = vi.fn();
    const afterCommit = vi.fn();
    navigator.openList('inbox', { canCommit: () => false, commit, afterCommit }, committed);
    expect(state.get('selectedList')).toBe('today');
    expect(committed).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
    expect(afterCommit).not.toHaveBeenCalled();
  });

  it.each(['accept', 'reject'] as const)(
    'waits for project editor %s before notifying the destination',
    (outcome) => {
      const { state, navigator, finishProjectTableEditorBefore } = harness({ mode: 'projects' });
      let continuation: (() => void) | undefined;
      finishProjectTableEditorBefore.mockImplementation((action) => {
        continuation = action;
      });
      const committed = vi.fn();
      navigator.openList('inbox', undefined, committed);
      expect(committed).not.toHaveBeenCalled();
      expect(state.get('mode')).toBe('projects');
      if (outcome === 'accept') expectDefined(continuation)();
      expect(committed).toHaveBeenCalledTimes(outcome === 'accept' ? 1 : 0);
      expect(state.get('selectedList')).toBe(outcome === 'accept' ? 'inbox' : 'today');
    },
  );

  it('opens a list atomically after saving outgoing state and restoring incoming state', () => {
    const todayState = listState('priority');
    const inboxState = listState('status');
    const calendarSettings = settings({ listViewStates: { inbox: inboxState } });
    const { state, navigator, save } = harness({ settings: calendarSettings });
    const commits: Array<{
      changed: ReadonlySet<string>;
      mode: string;
      selection: ListSelection;
      viewState: ListViewState;
      filter: string;
    }> = [];
    state.set('centerListViewState', todayState);
    state.set('centerFilter', 'needle');
    state.onCommit((changed) =>
      commits.push({
        changed: new Set(changed),
        mode: state.get('mode'),
        selection: state.get('selectedList'),
        viewState: state.get('centerListViewState'),
        filter: state.get('centerFilter'),
      }),
    );

    navigator.openList('inbox');

    expect(calendarSettings.listViewStates?.['today']).toBe(todayState);
    expect(save).toHaveBeenCalledOnce();
    expect(commits).toEqual([
      {
        changed: new Set(['selectedList', 'centerListViewState', 'centerFilter']),
        mode: 'tasks',
        selection: 'inbox',
        viewState: inboxState,
        filter: '',
      },
    ]);
  });

  it('restores defaults for a list without saved state', () => {
    const { state, navigator } = harness();

    navigator.openList({ type: 'tag', tag: '#work' });

    expect(state.get('centerListViewState')).toEqual(getListViewDefaults('tag:#work'));
  });

  it('preserves the last Tasks list across other modes', () => {
    const selection = { type: 'project', path: 'Projects/A.md' } as const;
    const { state, navigator } = harness();

    navigator.openList(selection);
    navigator.openCalendar();
    navigator.openSearch();
    navigator.openTasks();

    expect(state.get('mode')).toBe('tasks');
    expect(state.get('selectedList')).toEqual(selection);
  });

  it('preserves and normalizes the current Calendar view when opening Calendar', () => {
    const { state, center, navigator } = harness({ calendarView: 'week' });

    navigator.openCalendar();

    expect(methodOf(center, 'calendarView')).toHaveBeenCalledOnce();
    expect(methodOf(center, 'setCalendarView')).toHaveBeenCalledWith('week');
    expect(state.get('mode')).toBe('calendar');
  });

  it.each(['today', 'week', 'month'] as const)(
    'opens and normalizes the explicit %s Calendar view',
    (view) => {
      const { state, center, navigator } = harness({ mode: 'calendar' });

      navigator.openCalendarView(view);

      expect(methodOf(center, 'setCalendarView')).toHaveBeenCalledWith(view);
      expect(state.get('mode')).toBe('calendar');
    },
  );

  it('opens Projects and Search through complete semantic transitions', () => {
    const projects = harness();
    const search = harness();

    projects.navigator.openProjects();
    search.navigator.openSearch();

    expect(projects.state.get('mode')).toBe('projects');
    expect(search.state.get('mode')).toBe('search');
  });

  it('lets the project table finish its editor before mutating the active mode', () => {
    let continueNavigation: (() => void) | undefined;
    const { state, navigator, finishProjectTableEditorBefore } = harness({ mode: 'projects' });
    finishProjectTableEditorBefore.mockImplementation((action: () => void) => {
      continueNavigation = action;
    });

    navigator.openCalendar();

    expect(state.get('mode')).toBe('projects');
    expectDefined(continueNavigation)();
    expect(state.get('mode')).toBe('calendar');
  });

  it.each(['accept', 'reject'] as const)(
    'keeps Analysis navigation pending until project editor %s',
    (outcome) => {
      const h = harness({ mode: 'projects' });
      let continueNavigation: (() => void) | undefined;
      h.finishProjectTableEditorBefore.mockImplementation((action) => {
        continueNavigation = action;
      });
      h.navigator.openStatistics();
      expect(h.state.get('mode')).toBe('projects');
      expect(h.save).not.toHaveBeenCalled();
      // The editor boundary calls the continuation only after accepted completion.
      if (outcome === 'accept') expectDefined(continueNavigation)();
      expect(h.state.get('mode')).toBe(outcome === 'accept' ? 'statistics' : 'projects');
      expect(h.save).not.toHaveBeenCalled();
    },
  );

  it('opens Quick Capture through its port without changing the active mode or list', () => {
    const selection = { type: 'tag', tag: '#next' } as const;
    const { state, center, navigator } = harness({ mode: 'search', selection });
    const commits = vi.fn();
    state.onCommit(commits);

    navigator.openQuickCapture();

    expect(state.get('mode')).toBe('search');
    expect(state.get('selectedList')).toEqual(selection);
    expect(methodOf(center, 'openQuickCapture')).toHaveBeenCalledOnce();
    expect(commits).not.toHaveBeenCalled();
  });

  it.each(['calendar', 'search', 'projects'] as const)(
    'rebases a renamed list identity in %s without opening Tasks',
    (mode) => {
      const previous = { type: 'tag', tag: '#work' } as const;
      const renamed = { type: 'tag', tag: '#focus' } as const;
      const current = listState('priority');
      const calendarSettings = settings({ listViewStates: { 'tag:#work': current } });
      const { state, navigator, save } = harness({
        mode,
        selection: previous,
        settings: calendarSettings,
      });
      state.set('centerListViewState', current);
      state.set('centerFilter', 'needle');
      const commits = vi.fn();
      state.onCommit(commits);

      navigator.rebaseListIdentity(renamed);

      expect(state.get('mode')).toBe(mode);
      expect(state.get('selectedList')).toEqual(renamed);
      expect(state.get('centerListViewState')).toBe(current);
      expect(state.get('centerFilter')).toBe('');
      expect(calendarSettings.listViewStates?.['tag:#work']).toBeUndefined();
      expect(calendarSettings.listViewStates?.['tag:#focus']).toBe(current);
      expect(save).toHaveBeenCalledOnce();
      expect(commits).toHaveBeenCalledOnce();
    },
  );

  it.each([
    [
      'tag',
      { type: 'tag', tag: '#work' } as const,
      { type: 'tag', tag: '#focus' } as const,
      'tag:#work',
      'tag:#focus',
    ],
    [
      'project',
      { type: 'project', path: 'Projects/Before.md' } as const,
      { type: 'project', path: 'Projects/After.md' } as const,
      'project:Projects/Before.md',
      'project:Projects/After.md',
    ],
  ])(
    'migrates an active %s list identity without losing its view state',
    (
      ...[_kind, previous, renamed, previousKey, renamedKey]: readonly [
        string,
        ListSelection,
        ListSelection,
        string,
        string,
      ]
    ) => {
      const current = listState('priority');
      const calendarSettings = settings({ listViewStates: { [previousKey]: current } });
      const { state, navigator, save } = harness({
        mode: 'tasks',
        selection: previous,
        settings: calendarSettings,
      });
      state.set('centerListViewState', current);
      state.set('centerFilter', 'needle');
      const commits = vi.fn();
      state.onCommit(commits);

      navigator.rebaseListIdentity(renamed);

      expect(state.get('mode')).toBe('tasks');
      expect(state.get('selectedList')).toEqual(renamed);
      expect(state.get('centerListViewState')).toBe(current);
      expect(state.get('centerFilter')).toBe('');
      expect(calendarSettings.listViewStates?.[previousKey]).toBeUndefined();
      expect(calendarSettings.listViewStates?.[renamedKey]).toBe(current);
      expect(save).toHaveBeenCalledOnce();
      expect(commits).toHaveBeenCalledOnce();
    },
  );

  it('preserves the complete foreground Tasks transition when rebasing identity', () => {
    const current = listState('priority');
    const inbox = listState('status');
    const calendarSettings = settings({ listViewStates: { inbox } });
    const { state, navigator, save } = harness({ settings: calendarSettings });
    state.set('centerListViewState', current);
    state.set('centerFilter', 'needle');

    navigator.rebaseListIdentity('inbox');

    expect(state.get('mode')).toBe('tasks');
    expect(state.get('selectedList')).toBe('inbox');
    expect(state.get('centerListViewState')).toBe(inbox);
    expect(state.get('centerFilter')).toBe('');
    expect(calendarSettings.listViewStates?.['today']).toBe(current);
    expect(save).toHaveBeenCalledOnce();
  });

  it('leaves a deleted project list for Today without storing its state under the deleted key', () => {
    const project = { type: 'project', path: 'Projects/Gone.md' } as const;
    const projectState = listState('priority');
    const todayState = listState('date');
    const sentinel = listState('status');
    const calendarSettings = settings({
      listViewStates: { today: todayState, 'project:Projects/Gone.md': sentinel },
    });
    const { state, navigator, save } = harness({
      mode: 'calendar',
      selection: project,
      settings: calendarSettings,
    });
    state.set('centerListViewState', projectState);
    state.set('centerFilter', 'needle');
    const commits = vi.fn();
    state.onCommit(commits);

    navigator.followNoteDelete('Projects/Gone.md');

    expect(state.get('mode')).toBe('calendar');
    expect(state.get('selectedList')).toBe('today');
    expect(state.get('centerListViewState')).toBe(todayState);
    expect(state.get('centerFilter')).toBe('');
    expect(calendarSettings.listViewStates?.['project:Projects/Gone.md']).toBe(sentinel);
    expect(save).toHaveBeenCalledOnce();
    expect(commits).toHaveBeenCalledOnce();

    state.set('mode', 'projects');
    navigator.openTasks();

    expect(state.get('mode')).toBe('tasks');
    expect(state.get('selectedList')).toBe('today');
    expect(calendarSettings.listViewStates?.['project:Projects/Gone.md']).toBe(sentinel);
  });

  it('ignores a deleted note that is not the selected project', () => {
    const selection = { type: 'project', path: 'Projects/Kept.md' } as const;
    const { state, navigator, save } = harness({ selection });
    const commits = vi.fn();
    state.onCommit(commits);

    navigator.followNoteDelete('Projects/Gone.md');

    expect(state.get('selectedList')).toBe(selection);
    expect(commits).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('rewrites the file filters on screen in one commit without a save', () => {
    const onScreen: ListViewState = {
      ...listState('priority'),
      filters: [
        { type: 'file', filePath: 'Notes/Before.md' },
        { type: 'tag', value: '#work' },
      ],
    };
    const { state, navigator, save } = harness({ selection: 'inbox' });
    state.set('centerListViewState', onScreen);
    const commits = vi.fn();
    state.onCommit(commits);

    navigator.followNoteRename('Notes/Before.md', 'Notes/After.md');

    expect(state.get('centerListViewState').filters).toEqual([
      { type: 'file', filePath: 'Notes/After.md' },
      { type: 'tag', value: '#work' },
    ]);
    expect(state.get('selectedList')).toBe('inbox');
    expect(commits).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps newer saved dashboard preferences when rebasing an inactive Tasks project', () => {
    const before = 'Projects/Before.md';
    const after = 'Projects/After.md';
    const onScreen: ListViewState = {
      ...listState('priority'),
      filters: [{ type: 'file', filePath: before }],
    };
    const saved: ListViewState = {
      ...listState('date'),
      view: 'timeline',
      filters: [{ type: 'file', filePath: after }],
    };
    const calendarSettings = settings({
      listViewStates: { [`project:${after}`]: saved },
    });
    const { state, navigator, save } = harness({
      mode: 'projects',
      selection: { type: 'project', path: before },
      settings: calendarSettings,
    });
    state.set('centerListViewState', onScreen);
    const commits = vi.fn();
    state.onCommit(commits);

    navigator.followNoteRename(before, after);

    const moved = state.get('centerListViewState');
    expect(moved.filters).toEqual([{ type: 'file', filePath: after }]);
    expect(moved).toBe(saved);
    expect(moved.view).toBe('timeline');
    expect(state.get('selectedList')).toEqual({ type: 'project', path: after });
    expect(state.get('mode')).toBe('projects');
    expect(calendarSettings.listViewStates?.[`project:${after}`]).toBe(moved);
    expect(calendarSettings.listViewStates).not.toHaveProperty([`project:${before}`]);
    expect(save).toHaveBeenCalledOnce();
    expect(commits).toHaveBeenCalledOnce();
  });

  it('delivers no commit and no save for an unrelated rename', () => {
    const { state, navigator, save } = harness({
      selection: { type: 'project', path: 'Projects/Kept.md' },
    });
    state.set('centerListViewState', listState('priority'));
    const commits = vi.fn();
    state.onCommit(commits);

    navigator.followNoteRename('Notes/Other.md', 'Notes/Renamed.md');

    expect(commits).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it.each([
    ['openTasks', { mode: 'search' }],
    ['openList', { mode: 'calendar' }],
    ['openCalendar', {}],
    ['openCalendarView', { mode: 'calendar' }],
    ['openProjects', {}],
    ['openStatistics', {}],
    ['openSearch', {}],
  ] as const)('%s emits exactly one outer commit', (action, options) => {
    const { state, navigator } = harness(options);
    const commits = vi.fn();
    state.onCommit(commits);

    if (action === 'openList') navigator.openList('upcoming');
    else if (action === 'openCalendarView') navigator.openCalendarView('today');
    else navigator[action]();

    expect(commits).toHaveBeenCalledOnce();
  });
});

it('retires accepted inclusion on explicit same-list navigation while preserving a guarded transition until acceptance', () => {
  const h = harness({ selection: 'inbox' });
  const clear = vi.fn();
  h.center.clearTaskSearchReveal = clear;
  h.navigator.openList('inbox');
  expect(clear).toHaveBeenCalledOnce();
  h.state.set('mode', 'projects');
  let accept: (() => void) | undefined;
  h.finishProjectTableEditorBefore.mockImplementation((action) => {
    accept = action;
  });
  const commit = vi.fn();
  h.navigator.openList('today', { canCommit: () => true, commit });
  expect(clear).toHaveBeenCalledOnce();
  expect(commit).not.toHaveBeenCalled();
  expect(h.state.get('mode')).toBe('projects');
  expectDefined(accept)();
  expect(clear).toHaveBeenCalledOnce();
  expect(commit).toHaveBeenCalledOnce();
  expect(h.state.get('selectedList')).toBe('today');
});
