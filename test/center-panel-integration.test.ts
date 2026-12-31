import {
  addIcon,
  MarkdownRenderer,
  Menu,
  Modal,
  Platform,
  removeIcon,
  Scope,
  TFile,
  type App,
} from 'obsidian';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import { AppState } from '../src/app/AppState';
import { moment } from '../src/obsidianMoment';
import { CenterPanel } from '../src/panels/CenterPanel';
import { RightPanel } from '../src/panels/RightPanel';
import type { TaskCardRenderer } from '../src/panels/center/TaskCardRenderer';
import { TaskListSurface } from '../src/panels/task-list/TaskListSurface';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';
import type { CalendarSettings } from '../src/settings/types';
import { StatusRegistry } from '../src/status/StatusRegistry';
import { discoveredPrefixGroupId } from '../src/tags/effectiveTagGroups';
import type {
  LocalDate,
  TaskApplicationApi,
  TaskCaptureApplicationApi,
  TaskCommandResult,
  TaskCreateSession,
  TaskIndexEvent,
  TaskNodeSnapshot,
  TaskQueryApi,
  TaskSnapshot,
} from '../src/tasks';
import { localDate, localTime, rootTaskNodeSnapshot } from '../src/tasks';
import type { TaskQuery } from '../src/tasks/application/TaskApplicationApi';
import { TaskModal } from '../src/ui/TaskModal';
import { isRealmHTMLElement } from '../src/ui/domRealm';
import { InteractionRegistry, type InteractionOwnershipPort } from '../src/ui/interactionOwnership';
import { PanelShortcutRouter } from '../src/ui/panelShortcutRouter';
import { TrackingTicker } from '../src/ui/timeTracking/TrackingTicker';
import type { TrackingActions } from '../src/ui/timeTracking/trackingActions';
import { TodayView } from '../src/views/TodayView';
import { WeekTimeGridView } from '../src/views/WeekTimeGridView';
import {
  projectCalendarOccurrences,
  taskSnapshotForCalendarOccurrence,
} from '../src/views/calendarOccurrences';
import { PanelNavigator } from '../src/views/panelNavigation';
import { MIN_BLOCK_HEIGHT_PX } from '../src/views/timegrid/layout';
import {
  configuredTaskApplication,
  createAppWithFiles,
  deferred,
  expectDefined,
  fixedToday,
  flushMicrotasks,
  freshContainer,
  methodOf,
  seedTaskCache,
  subtask,
  task,
  taskQueryApi,
  useRealMoment,
} from './helpers';
import {
  calendarCommand,
  calendarDateOf,
  calendarOf,
  calendarViewInstanceOf,
  captureSessionsOf,
  pendingTimedBlockFocusOf,
  setCalendarDate,
  setCalendarViewType,
  taskCommandsOf,
} from './support/panelHarness';
import { prepareTaskPanelViewport } from './support/taskPanelViewport';
import { canonicalSearchForIndex } from './support/taskSearchHarness';
import { mountCanonicalSearchUi, searchUiCompleted } from './support/taskSearchUiHarness';

import { taskViewportOwner } from './support/taskViewportOwner';

const TODAY = moment().format('YYYY-MM-DD');

type CalendarViewLabel = 'Day' | 'Week' | 'Month';
type ExecutedTaskCommand = Parameters<TaskApplicationApi['execute']>[0];

function successfulCapture(title = 'Captured'): TaskCommandResult {
  return {
    type: 'ok',
    changed: true,
    outcome: {
      type: 'task',
      task: task({ title, source: { filePath: 'Capture.md', line: 0 } }),
    },
  };
}

function expectRootTaskPatch(
  command: ExecutedTaskCommand,
  expected: { readonly line: number; readonly revision: string },
): Extract<ExecutedTaskCommand, { readonly type: 'patch'; readonly target: { type: 'task' } }> {
  expect(command.type).toBe('patch');
  if (command.type !== 'patch') throw new Error(`expected patch command, got ${command.type}`);
  expect(command.target.type).toBe('task');
  if (command.target.type !== 'task') throw new Error('expected a root task patch');
  expect(command.target.ref.line).toBe(expected.line);
  expect(command.target.ref.revision).toBe(expected.revision);
  return { type: 'patch', target: command.target, patch: command.patch };
}

useRealMoment();

const searchCleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of searchCleanups.splice(0)) cleanup();
  vi.useRealTimers();
});

function queryApiForSnapshots(
  getTasks: () => readonly TaskSnapshot[],
): TaskApplicationApi['queries'] {
  const list = (query?: TaskQuery): readonly TaskSnapshot[] =>
    getTasks()
      .filter((item) => query?.filePath === undefined || item.source.filePath === query.filePath)
      .filter(
        (item) => query?.folder === undefined || item.source.filePath.startsWith(query.folder),
      )
      .filter((item) => query?.tag === undefined || item.tags.includes(query.tag))
      .filter((item) => query?.statuses === undefined || query.statuses.includes(item.status))
      .filter((item) => {
        if (query?.dateRange === undefined) return true;
        const dates = [item.planning.due, item.planning.scheduled, item.planning.start].filter(
          (date): date is LocalDate => date !== undefined,
        );
        return dates.some(
          (date) =>
            date >= expectDefined(query.dateRange).from &&
            date <= expectDefined(query.dateRange).to,
        );
      });

  return taskQueryApi({
    list,
    forCalendarProjection: (dates) => {
      const wanted = new Set(dates);
      const materialized = getTasks()
        .filter((item) => {
          const exactDate = [item.planning.due, item.planning.scheduled, item.planning.start].some(
            (date) => date !== undefined && wanted.has(date),
          );
          if (exactDate) return true;
          return (
            item.planning.start !== undefined &&
            item.planning.due !== undefined &&
            dates.some(
              (date) =>
                date >= expectDefined(item.planning.start) &&
                date <= expectDefined(item.planning.due),
            )
          );
        })
        .map((root) => ({
          root,
          target: { type: 'task' as const, ref: root.ref },
          node: root,
        }));
      return { materialized, recurringSources: [] };
    },
    resolve: (ref) => {
      const found = getTasks().find(
        (item) => item.ref.filePath === ref.filePath && item.ref.line === ref.line,
      );
      return found != null
        ? { type: 'exact', task: found, basis: { observed: found } }
        : { type: 'not-found', ref };
    },
  });
}

function makeStaticPanel(
  ...[
    state,
    snapshots,
    settings = DEFAULT_SETTINGS,
    app = {} as App,
    interactionOwnership,
  ]: readonly [
    state: AppState,
    snapshots: readonly TaskSnapshot[],
    settings?: CalendarSettings,
    app?: App,
    interactionOwnership?: InteractionOwnershipPort,
  ]
): CenterPanel {
  return new CenterPanel({
    state,
    app,
    settings,
    queries: queryApiForSnapshots(() => snapshots),
    statusRegistry: new StatusRegistry(settings.taskStatuses),
    projectStore: null,
    projectManager: null,
    interactionOwnership,
  });
}

/** The writes a tracking surface offers, for a panel under test that only ever reads its clock. */
function trackingActionStubs(): TrackingActions {
  return {
    start: async () => {},
    pause: async () => {},
    updateNote: async () => true,
    remove: async () => undefined,
    restore: async () => ({ type: 'ok', changed: false }) as TaskCommandResult,
  };
}

/**
 * Read a markdown file's current content via the vault. Throws if the path is
 * not a TFile so tests fail loudly when a write didn't happen.
 */
async function readMd(app: App, path: string): Promise<string> {
  const f = app.vault.getAbstractFileByPath(path);
  if (!(f instanceof TFile)) throw new Error(`${path} is not a TFile`);
  return app.vault.cachedRead(f);
}

/** Bracket-access helper to call private methods (preserves `this` binding). */
function call<T>(panel: CenterPanel, method: string, ...args: unknown[]): Promise<T> | T {
  const fn = expectDefined(
    (panel as unknown as Record<string, (...a: unknown[]) => T>)[`${method}_abyssPrivate`],
  );
  return fn.call(panel, ...args);
}

async function openListCapture(container: HTMLElement): Promise<HTMLInputElement> {
  container.querySelector<HTMLElement>('.abyss-add-task-trigger')?.click();
  await flushMicrotasks();
  const input = container.querySelector<HTMLInputElement>('.abyss-quick-capture-input');
  if (input == null) throw new Error('list capture did not open');
  return input;
}

function setCaptureDraft(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function pressCaptureKey(input: HTMLInputElement, key: string): void {
  input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

function returnToTasksMode(state: AppState): void {
  state.set('mode', 'tasks');
}

function visibleChildren(element: HTMLElement): HTMLElement[] {
  return [...element.children].filter(
    (child): child is HTMLElement => isRealmHTMLElement(child) && child.hidden === false,
  );
}

async function submitListCapture(container: HTMLElement, value: string): Promise<HTMLInputElement> {
  const input = await openListCapture(container);
  setCaptureDraft(input, value);
  pressCaptureKey(input, 'Enter');
  await flushMicrotasks();
  return input;
}

/**
 * Wire up a real CenterPanel + real task index/application API + real AppState.
 * Vault is pre-populated with `files`; each seeded file also gets a task cache.
 */
async function makePanel(
  files: Record<string, string>,
  settings: CalendarSettings = DEFAULT_SETTINGS,
  seeds: Array<{ path: string; items: Array<{ task: string; parent: number; line: number }> }> = [],
  options: { authority?: boolean } = {},
): Promise<{
  panel: CenterPanel;
  state: AppState;
  index: ReturnType<typeof configuredTaskApplication>['index'];
  tasks: TaskApplicationApi;
  app: App;
}> {
  const app = await createAppWithFiles(files);
  for (const s of seeds) seedTaskCache(app, s.path, s.items);
  const state = new AppState();
  const taskApplication = configuredTaskApplication(app, settings, options);
  await taskApplication.index.initialize();
  const search = canonicalSearchForIndex(taskApplication.index);
  searchCleanups.push(() => {
    search.dispose();
  });
  const panel = new CenterPanel({
    state,
    app,
    settings,
    queries: taskApplication.index,
    search,
    statusRegistry: taskApplication.statusRegistry,
    projectStore: null,
    projectManager: null,
    tasks: taskApplication.tasks,
    captureApplication: taskApplication.tasks,
  });
  return {
    panel,
    state,
    index: taskApplication.index,
    tasks: taskApplication.tasks,
    app,
  };
}

describe('CenterPanel task-card primary row', () => {
  fixedToday('2026-06-25');

  it('mounts the delete control in the primary row only after task activation', () => {
    const snapshot = task({
      title: 'Pay Migaku',
      recurrence: 'every week',
      tags: ['#task/regular'],
      planning: { due: '2026-08-05' },
      description: 'Renew before the next lesson',
      source: { filePath: 'regular-tasks.md', line: 4 },
    });
    const state = new AppState();
    state.set('selectedList', { type: 'project', path: snapshot.source.filePath });
    state.set('searchQuery', 'Migaku');
    const panel = makeStaticPanel(state, [snapshot]);
    addIcon('x', '<svg data-lucide="x"><path d="M18 6 6 18M6 6l12 12" /></svg>');
    try {
      panel.mount(freshContainer());

      const card = expectDefined(panel['el'].querySelector<HTMLElement>('.abyss-task-card'));
      const mainRow = expectDefined(card.querySelector<HTMLElement>('.abyss-task-card-main-row'));
      expect(Array.from(mainRow.children, (child) => child.className)).toEqual([
        expect.stringContaining('abyss-status-marker'),
        'abyss-task-body',
        'abyss-task-meta-right',
      ]);
      expect(mainRow.querySelector('.abyss-task-delete-btn')).toBeNull();

      const titleRow = expectDefined(mainRow.querySelector<HTMLElement>('.abyss-task-title-row'));
      const recurrence = expectDefined(
        titleRow.querySelector<HTMLElement>('.abyss-recurrence-badge'),
      );
      const badges = expectDefined(titleRow.querySelector<HTMLElement>('.abyss-task-badges'));
      const title = expectDefined(titleRow.querySelector<HTMLElement>('.abyss-task-title'));
      expect(recurrence.parentElement).toBe(badges);
      expect(badges.parentElement).toBe(titleRow);
      expect(badges.nextElementSibling?.tagName).toBe('WBR');
      expect(badges.nextElementSibling?.nextElementSibling).toBe(title);

      const body = expectDefined(mainRow.querySelector<HTMLElement>('.abyss-task-body'));
      const description = expectDefined(card.querySelector<HTMLElement>('.abyss-task-desc'));
      expect(description.parentElement).toBe(body);
      expect(description.previousElementSibling).toBe(titleRow);
      expect(card.querySelector(':scope > .abyss-task-desc')).toBeNull();

      card.click();
      expect(state.get('taskStack')).toEqual([snapshot]);
      const activeCard = expectDefined(
        panel['el'].querySelector<HTMLElement>('.abyss-task-card.is-selected'),
      );
      const activeMainRow = expectDefined(
        activeCard.querySelector<HTMLElement>('.abyss-task-card-main-row'),
      );
      const deleteButton = expectDefined(
        activeMainRow.querySelector<HTMLButtonElement>('.abyss-task-delete-btn'),
      );
      expect(Array.from(activeMainRow.children, (child) => child.className)).toEqual([
        expect.stringContaining('abyss-status-marker'),
        'abyss-task-body',
        'abyss-task-meta-right',
        'abyss-task-delete-btn',
      ]);
      expect(deleteButton.querySelector('svg[data-lucide="x"]')).not.toBeNull();
      expect(deleteButton.textContent).toBe('');
    } finally {
      panel.destroy();
      removeIcon('x');
    }
  });

  it('does not reserve a recurrence slot for an ordinary one-line task', () => {
    const snapshot = task({
      title: 'Ordinary task',
      source: { filePath: 'inbox.md', line: 2 },
    });
    const state = new AppState();
    state.set('selectedList', { type: 'project', path: snapshot.source.filePath });
    state.set('searchQuery', 'Ordinary');
    const panel = makeStaticPanel(state, [snapshot]);
    try {
      panel.mount(freshContainer());

      const mainRow = expectDefined(
        panel['el'].querySelector<HTMLElement>('.abyss-task-card-main-row'),
      );
      const titleRow = expectDefined(mainRow.querySelector<HTMLElement>('.abyss-task-title-row'));
      expect(titleRow.querySelector('.abyss-recurrence-badge')).toBeNull();
      expect(titleRow.firstElementChild?.classList.contains('abyss-task-title')).toBe(true);
      expect(mainRow.querySelector<HTMLElement>('.abyss-task-desc')?.hidden).toBe(true);
    } finally {
      panel.destroy();
    }
  });

  it('keeps a long-title fixture inside the same shrinkable primary-row body', () => {
    const snapshot = task({
      title:
        'A deliberately long task title that wraps on a narrow center panel without moving its controls',
      planning: { due: '2026-08-05', time: localTime('09:30') },
      source: { filePath: 'inbox.md', line: 3 },
    });
    const state = new AppState();
    state.set('selectedList', { type: 'project', path: snapshot.source.filePath });
    state.set('searchQuery', 'deliberately');
    const panel = makeStaticPanel(state, [snapshot]);
    try {
      panel.mount(freshContainer());

      const mainRow = expectDefined(
        panel['el'].querySelector<HTMLElement>('.abyss-task-card-main-row'),
      );
      const body = expectDefined(mainRow.querySelector<HTMLElement>('.abyss-task-body'));
      expect(body.querySelector('.abyss-task-title')).not.toBeNull();
      expect(mainRow.querySelector('.abyss-task-meta-right')).not.toBeNull();
      expect(panel['el'].querySelector<HTMLElement>('.abyss-task-desc')?.hidden).toBe(true);
    } finally {
      panel.destroy();
    }
  });
});

describe('CenterPanel list selection', () => {
  it('restores the last 32 collection positions and refreshes a revisited tag', () => {
    const state = new AppState();
    const selectTag = (tag: string): void => {
      state.set('selectedList', { type: 'tag', tag });
    };
    selectTag('#recent');
    const panel = makeStaticPanel(
      state,
      Array.from({ length: 20 }, (_, line) =>
        task({
          title: `Task ${line}`,
          tags: ['#recent', '#older'],
          source: { filePath: 'tags.md', line },
        }),
      ),
    );
    const container = freshContainer();
    const scroll = (): HTMLElement =>
      expectDefined(container.querySelector<HTMLElement>('.abyss-center-scroll'));

    try {
      panel.mount(container);
      scroll().scrollTop = 80;
      selectTag('#older');
      scroll().scrollTop = 100;
      for (let index = 0; index < 30; index++) selectTag(`#other-${index}`);

      selectTag('#recent');
      expect(scroll().scrollTop).toBe(80);
      scroll().scrollTop = 90;
      selectTag('#new');
      selectTag('#older');
      expect(scroll().scrollTop).toBe(0);
      selectTag('#recent');
      expect(scroll().scrollTop).toBe(90);
    } finally {
      panel.destroy();
      container.remove();
    }
  });

  it('lets the recursive list selector apply the exact tag boundary across roots and subtasks', () => {
    const state = new AppState();
    state.set('selectedList', { type: 'tag', tag: '#work' });
    const exact = task({ title: 'exact', tags: ['#work'] });
    const nested = task({
      title: 'nested',
      tags: ['#work/next'],
      source: { filePath: 'nested.md' },
    });
    const panel = makeStaticPanel(state, [exact, nested]);
    const queries = (panel as unknown as { readonly queries_abyssPrivate: TaskQueryApi })
      .queries_abyssPrivate;
    const list = vi.spyOn(queries, 'list');

    const selected = call<TaskNodeSnapshot[]>(panel, 'getFilteredTasks') as TaskNodeSnapshot[];

    expect(list).toHaveBeenCalledWith(undefined);
    expect(selected.map(({ node }) => node.title)).toEqual(['exact']);
  });

  it('excludes a date-less task from today while retaining an explicitly planned task from the same daily note', () => {
    fixedToday(TODAY);
    const state = new AppState();
    state.set('selectedList', 'today');
    const source = { filePath: `daily/${TODAY}.md` };
    const dailyOnly = task({
      title: 'daily-only',
      source,
      presentation: {},
    });
    const planned = task({
      title: 'planned',
      source: { ...source, line: 1 },
      planning: { due: TODAY },
      presentation: {},
    });
    const panel = makeStaticPanel(state, [dailyOnly, planned]);

    expect(
      (call<TaskNodeSnapshot[]>(panel, 'getFilteredTasks') as TaskNodeSnapshot[]).map(
        (item) => item.node.title,
      ),
    ).toEqual(['planned']);
  });
});

describe('CenterPanel semantic navigation render boundary', () => {
  it('does not expose or forward the PanelView-owned Quick Capture action', () => {
    const panel = makeStaticPanel(new AppState(), [], structuredClone(DEFAULT_SETTINGS));

    expect('openQuickCapture' in panel).toBe(false);

    panel.destroy();
  });

  it('keeps direct selectedList notification bookkeeping-only', () => {
    const state = new AppState();
    const settings = structuredClone(DEFAULT_SETTINGS);
    const panel = makeStaticPanel(state, [], settings);
    panel.mount(freshContainer());
    const current = {
      groupBy: 'priority' as const,
      sortBy: { field: 'priority' as const, dir: 'desc' as const },
      filters: [],
      statusGroups: ['todo' as const],
    };
    state.set('centerListViewState', current);
    const render = vi.spyOn(
      panel as unknown as { render_abyssPrivate(): void },
      'render_abyssPrivate',
    );

    state.set('selectedList', 'inbox');

    expect(state.get('centerListViewState')).toBe(current);
    expect(render).toHaveBeenCalledOnce();
    panel.destroy();
  });

  it('performs one real full render after final state for every semantic action', () => {
    const state = new AppState();
    const settings = structuredClone(DEFAULT_SETTINGS);
    const panel = makeStaticPanel(state, [], settings);
    panel.mount(freshContainer());
    const render = vi.spyOn(
      panel as unknown as { render_abyssPrivate(): void },
      'render_abyssPrivate',
    );
    const openQuickCapture = vi.fn();
    const navigator = new PanelNavigator(state, settings, {
      calendarView: () => panel.calendarView(),
      setCalendarView: (view) => {
        panel.setCalendarView(view);
      },
      openQuickCapture,
    });

    const once = (run: () => void): void => {
      render.mockClear();
      run();
      expect(render).toHaveBeenCalledOnce();
    };

    once(() => {
      navigator.openCalendar();
    });
    expect(state.get('mode')).toBe('calendar');

    const cancelKeyboardInteraction = vi.spyOn(calendarOf(panel), 'cancelKeyboardInteraction');
    once(() => {
      navigator.openCalendarView('week');
    });
    expect(cancelKeyboardInteraction).toHaveBeenCalledOnce();
    expect(panel.calendarView()).toBe('week');
    expect(calendarDateOf(panel).format('YYYY-MM-DD')).toBe(window.moment().format('YYYY-MM-DD'));

    once(() => {
      navigator.openProjects();
    });
    expect(state.get('mode')).toBe('projects');

    once(() => {
      navigator.openSearch();
    });
    expect(state.get('mode')).toBe('search');

    once(() => {
      navigator.openList('inbox');
    });
    expect(state.get('selectedList')).toBe('inbox');
    expect(panel['el'].querySelector('.abyss-center-title')?.textContent).toBe('Inbox');

    once(() => {
      navigator.openTasks();
    });

    navigator.openSearch();
    render.mockClear();
    navigator.openQuickCapture();
    expect(openQuickCapture).toHaveBeenCalledOnce();
    expect(state.get('mode')).toBe('search');
    expect(render).not.toHaveBeenCalled();

    panel.destroy();
  });

  it('renders once with final batch state after rejecting a listener mutation', () => {
    const state = new AppState();
    const settings = structuredClone(DEFAULT_SETTINGS);
    state.set('centerFilter', 'before');
    const panel = makeStaticPanel(state, [], settings);
    panel.mount(freshContainer());
    const render = vi.spyOn(
      panel as unknown as { render_abyssPrivate(): void },
      'render_abyssPrivate',
    );
    const commits = vi.fn();
    state.on('selectedList', () => {
      state.set('centerFilter', 'listener-final');
    });
    state.onCommit(commits);
    const navigator = new PanelNavigator(state, settings, {
      calendarView: () => panel.calendarView(),
      setCalendarView: (view) => {
        panel.setCalendarView(view);
      },
      openQuickCapture: () => undefined,
    });

    let thrown: unknown;
    try {
      navigator.openList('inbox');
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toMatchObject({ name: 'AppStateReentrantMutationError' });
    expect(state.get('centerFilter')).toBe('');
    expect(panel['el'].querySelector<HTMLInputElement>('.abyss-center-search')?.value).toBe('');
    expect(commits).toHaveBeenCalledOnce();
    expect(render).toHaveBeenCalledOnce();
    panel.destroy();
  });
});

describe('CenterPanel interaction ownership', () => {
  const cases = [
    {
      category: 'sort/group',
      mode: 'tasks' as const,
      open: (container: HTMLElement) => {
        expectDefined(container.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
      },
      focus: '.abyss-view-state-row-main',
    },
    {
      category: 'month',
      mode: 'calendar' as const,
      open: (container: HTMLElement) => {
        expectDefined(container.querySelector<HTMLButtonElement>('.abyss-cal-nav-month')).click();
      },
      focus: '.abyss-month-picker-btn',
    },
    {
      category: 'year',
      mode: 'calendar' as const,
      open: (container: HTMLElement) => {
        expectDefined(container.querySelector<HTMLButtonElement>('.abyss-cal-nav-year')).click();
      },
      focus: '.abyss-year-picker-btn',
    },
  ];

  it.each(cases)(
    'blocks semantic navigation in the $category popover and releases when its context is replaced',
    ({ mode, open, focus }) => {
      const registry = new InteractionRegistry<'navigate'>();
      const state = new AppState();
      state.set('mode', mode);
      const panel = makeStaticPanel(state, [], DEFAULT_SETTINGS, {} as App, registry);
      const container = freshContainer();
      activeDocument.body.append(container);
      const navigate = vi.fn();
      const onKeydown = (event: KeyboardEvent): void => {
        if (event.key === 'n' && registry.allows('navigate')) navigate();
      };
      activeDocument.addEventListener('keydown', onKeydown);
      panel.mount(container);

      try {
        open(container);
        const focused = expectDefined(container.querySelector<HTMLElement>(focus));
        focused.focus();
        focused.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true }));
        expect(navigate).not.toHaveBeenCalled();

        panel.refresh();
        if (mode === 'tasks') state.set('selectedList', 'upcoming');
        activeDocument.body.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'n', bubbles: true }),
        );
        expect(navigate).toHaveBeenCalledOnce();
      } finally {
        activeDocument.removeEventListener('keydown', onKeydown);
        panel.destroy();
        registry.destroy();
        container.remove();
      }
    },
  );

  it('releases and removes the sort/group popover before opening a task status menu', () => {
    const releases = [vi.fn(), vi.fn()];
    const acquire = vi
      .fn()
      .mockReturnValueOnce({ release: releases[0] })
      .mockReturnValueOnce({ release: releases[1] });
    const state = new AppState();
    state.set('mode', 'tasks');
    state.set('selectedList', 'today');
    const panel = makeStaticPanel(
      state,
      [task({ title: 'Replace sort surface', planning: { due: TODAY } })],
      DEFAULT_SETTINGS,
      {} as App,
      { acquire },
    );
    const container = freshContainer();
    activeDocument.body.append(container);
    panel.mount(container);

    try {
      expectDefined(container.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
      expect(container.querySelector('.abyss-view-state-popover')).not.toBeNull();

      const statusMarker = expectDefined(
        container.querySelector<HTMLElement>('.abyss-status-marker'),
      );
      statusMarker.focus();
      statusMarker.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
      );

      expect(container.querySelector('.abyss-view-state-popover')).toBeNull();
      expect(
        activeDocument
          .querySelector<HTMLElement>('.abyss-status-popover')
          ?.contains(activeDocument.activeElement),
      ).toBe(true);
      expect(releases[0]).toHaveBeenCalledOnce();
      expect(releases[1]).not.toHaveBeenCalled();
      expect(activeDocument.querySelector('.abyss-status-popover')).not.toBeNull();
      expect(expectDefined(releases[0]).mock.invocationCallOrder[0]).toBeLessThan(
        expectDefined(acquire.mock.invocationCallOrder[1]),
      );

      panel.destroy();
      expect(releases[0]).toHaveBeenCalledOnce();
      expect(releases[1]).toHaveBeenCalledOnce();
    } finally {
      panel.destroy();
      container.remove();
    }
  });
});

describe('CenterPanel sort and group popover keyboard ownership', () => {
  it('moves focus from the trigger to an interactive control inside the opened popover', () => {
    const state = new AppState();
    state.set('selectedList', 'today');
    const panel = makeStaticPanel(state, []);
    const container = freshContainer();
    activeDocument.body.append(container);

    try {
      panel.mount(container);
      const trigger = expectDefined(
        container.querySelector<HTMLButtonElement>('.abyss-view-state-btn'),
      );
      trigger.focus();
      trigger.dispatchEvent(new PointerEvent('click', { bubbles: true }));

      const popover = expectDefined(
        container.querySelector<HTMLElement>('.abyss-view-state-popover'),
      );
      expect(activeDocument.activeElement).toBe(
        popover.querySelector<HTMLElement>('.abyss-view-state-row-main'),
      );
      expect(popover.contains(activeDocument.activeElement)).toBe(true);
      const focusedRow = activeDocument.activeElement as HTMLElement;
      focusedRow.click();
      expect(focusedRow.getAttribute('aria-expanded')).toBe('true');
      expect(
        focusedRow.parentElement?.querySelector('.abyss-view-state-sublist')?.classList,
      ).not.toContain('abyss-hidden');
      focusedRow.click();
      expect(focusedRow.getAttribute('aria-expanded')).toBe('false');
      expect(
        focusedRow.parentElement?.querySelector('.abyss-view-state-sublist')?.classList,
      ).toContain('abyss-hidden');
    } finally {
      panel.destroy();
      container.remove();
    }
  });

  it('closes on Escape and restores focus to its trigger', () => {
    const state = new AppState();
    state.set('selectedList', 'today');
    const panel = makeStaticPanel(state, []);
    const container = freshContainer();
    activeDocument.body.append(container);

    try {
      panel.mount(container);
      const trigger = expectDefined(
        container.querySelector<HTMLButtonElement>('.abyss-view-state-btn'),
      );
      trigger.focus();
      trigger.dispatchEvent(new PointerEvent('click', { bubbles: true }));
      (activeDocument.activeElement as HTMLElement).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );

      expect(container.querySelector('.abyss-view-state-popover')).toBeNull();
      expect(activeDocument.activeElement).toBe(trigger);
    } finally {
      panel.destroy();
      container.remove();
    }
  });

  it('retains its registered outside-click listener on a same-list refresh and removes it on navigation', () => {
    vi.useFakeTimers();
    const addListener = vi.spyOn(activeDocument, 'addEventListener');
    const removeListener = vi.spyOn(activeDocument, 'removeEventListener');
    const state = new AppState();
    state.set('selectedList', 'today');
    const panel = makeStaticPanel(state, []);
    const container = freshContainer();
    activeDocument.body.append(container);
    let destroyed = false;

    const openAndRegisteredListener = (): EventListener => {
      const start = addListener.mock.calls.length;
      const trigger = expectDefined(
        container.querySelector<HTMLButtonElement>('.abyss-view-state-btn'),
      );
      trigger.click();
      vi.runOnlyPendingTimers();
      const registration = addListener.mock.calls
        .slice(start)
        .find(([type, , options]) => type === 'click' && options === true);
      expect(registration).toBeDefined();
      return expectDefined(registration)[1] as EventListener;
    };

    try {
      panel.mount(container);

      const toggledListener = openAndRegisteredListener();
      expectDefined(container.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
      expect(removeListener).toHaveBeenCalledWith('click', toggledListener, true);

      const retainedListener = openAndRegisteredListener();
      const retainedPopover = expectDefined(
        container.querySelector<HTMLElement>('.abyss-view-state-popover'),
      );
      panel.refresh();
      expect(container.querySelector('.abyss-view-state-popover')).toBe(retainedPopover);
      expect(removeListener).not.toHaveBeenCalledWith('click', retainedListener, true);

      state.set('selectedList', 'upcoming');
      expect(container.querySelector('.abyss-view-state-popover')).toBeNull();
      expect(removeListener).toHaveBeenCalledWith('click', retainedListener, true);

      const destroyedListener = openAndRegisteredListener();
      panel.destroy();
      destroyed = true;
      expect(removeListener).toHaveBeenCalledWith('click', destroyedListener, true);
    } finally {
      if (!destroyed) panel.destroy();
      for (const [type, listener, options] of addListener.mock.calls) {
        if (type === 'click' && options === true) {
          activeDocument.removeEventListener('click', listener as EventListener, true);
        }
      }
      addListener.mockRestore();
      removeListener.mockRestore();
      vi.clearAllTimers();
      vi.useRealTimers();
      container.remove();
    }
  });

  it('keeps dismissal and cleanup owned by the mounted document after activeDocument changes', () => {
    vi.useFakeTimers();
    const originalActiveDocument = activeDocument;
    const ownerDocument = document.implementation.createHTMLDocument('mounted panel');
    const replacementActiveDocument = document.implementation.createHTMLDocument('active window');
    const ownerAdd = vi.spyOn(ownerDocument, 'addEventListener');
    const ownerRemove = vi.spyOn(ownerDocument, 'removeEventListener');
    const replacementAdd = vi.spyOn(replacementActiveDocument, 'addEventListener');
    const state = new AppState();
    state.set('selectedList', 'today');
    const panel = makeStaticPanel(state, []);
    const container = ownerDocument.body.createDiv();
    let destroyed = false;

    try {
      panel.mount(container);
      expectDefined(container.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
      vi.stubGlobal('activeDocument', replacementActiveDocument);
      vi.runOnlyPendingTimers();

      const outsideRegistration = ownerAdd.mock.calls.find(
        ([type, , options]) => type === 'click' && options === true,
      );
      expect(outsideRegistration).toBeDefined();
      expect(
        replacementAdd.mock.calls.some(([type, , options]) => type === 'click' && options === true),
      ).toBe(false);

      ownerDocument.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(container.querySelector('.abyss-view-state-popover')).toBeNull();
      expect(ownerRemove).toHaveBeenCalledWith(
        'click',
        expectDefined(outsideRegistration)[1],
        true,
      );

      expectDefined(container.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
      vi.runOnlyPendingTimers();
      const ownerClickRegistrations = ownerAdd.mock.calls.filter(
        ([type, , options]) => type === 'click' && options === true,
      );
      const destroyRegistration = expectDefined(
        ownerClickRegistrations[ownerClickRegistrations.length - 1],
      );
      vi.stubGlobal('activeDocument', originalActiveDocument);
      panel.destroy();
      destroyed = true;
      expect(ownerRemove).toHaveBeenCalledWith('click', destroyRegistration[1], true);
    } finally {
      if (!destroyed) panel.destroy();
      for (const doc of [ownerDocument, replacementActiveDocument]) {
        const addSpy = doc === ownerDocument ? ownerAdd : replacementAdd;
        for (const [type, listener, options] of addSpy.mock.calls) {
          if (type === 'click' && options === true) {
            doc.removeEventListener('click', listener as EventListener, true);
          }
        }
      }
      vi.stubGlobal('activeDocument', originalActiveDocument);
      ownerAdd.mockRestore();
      ownerRemove.mockRestore();
      replacementAdd.mockRestore();
      vi.clearAllTimers();
      vi.useRealTimers();
      container.remove();
    }
  });

  it('keeps one task header and popover while synchronizing successive group, sort, and show changes', async () => {
    const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as CalendarSettings;
    const state = new AppState();
    state.set('selectedList', 'today');
    const panel = makeStaticPanel(state, [], settings);
    const container = freshContainer();
    activeDocument.body.append(container);

    const open = (): HTMLElement => {
      expectDefined(container.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
      return expectDefined(container.querySelector<HTMLElement>('.abyss-view-state-popover'));
    };
    const row = (popover: HTMLElement, label: string): HTMLElement =>
      expectDefined(
        Array.from(popover.querySelectorAll<HTMLElement>('.abyss-view-state-row')).find(
          (candidate) =>
            candidate.querySelector('.abyss-view-state-row-label')?.textContent === label,
        ),
      );
    const option = (popover: HTMLElement, rowLabel: string, label: string): HTMLButtonElement =>
      expectDefined(
        Array.from(row(popover, rowLabel).querySelectorAll<HTMLButtonElement>('button')).find(
          (candidate) =>
            candidate.querySelector('.abyss-view-state-option-label')?.textContent === label,
        ),
      );

    try {
      panel.mount(container);

      const header = expectDefined(container.querySelector<HTMLElement>('.abyss-center-header'));
      const popover = open();
      expect(option(popover, 'Group by', 'Date').getAttribute('aria-pressed')).toBe('true');
      expect(option(popover, 'Group by', 'None').getAttribute('aria-pressed')).toBe('false');
      option(popover, 'Group by', 'None').click();
      await flushMicrotasks();

      expect(container.querySelector('.abyss-center-header')).toBe(header);
      expect(container.querySelector('.abyss-view-state-popover')).toBe(popover);
      expect(option(popover, 'Group by', 'None').getAttribute('aria-pressed')).toBe('true');
      expect(option(popover, 'Group by', 'Date').getAttribute('aria-pressed')).toBe('false');
      expect(option(popover, 'Sort by', 'Date ↑').getAttribute('aria-pressed')).toBe('true');
      option(popover, 'Sort by', 'Priority').click();
      await flushMicrotasks();

      expect(container.querySelector('.abyss-center-header')).toBe(header);
      expect(container.querySelector('.abyss-view-state-popover')).toBe(popover);
      expect(option(popover, 'Sort by', 'Priority ↑').getAttribute('aria-pressed')).toBe('true');
      expect(option(popover, 'Sort by', 'Date').getAttribute('aria-pressed')).toBe('false');
      option(popover, 'Sort by', 'Priority ↑').click();
      await flushMicrotasks();
      expect(option(popover, 'Sort by', 'Priority ↓').getAttribute('aria-pressed')).toBe('true');
      expect(
        row(popover, 'Sort by').querySelector('.abyss-view-state-row-value')?.textContent,
      ).toBe('Priority ↓');
      expect(option(popover, 'Show', 'Active').getAttribute('aria-pressed')).toBe('true');
      expect(option(popover, 'Show', 'All').getAttribute('aria-pressed')).toBe('false');
      option(popover, 'Show', 'All').click();
      await flushMicrotasks();

      expect(container.querySelector('.abyss-center-header')).toBe(header);
      expect(container.querySelector('.abyss-view-state-popover')).toBe(popover);
      expect(option(popover, 'Show', 'All').getAttribute('aria-pressed')).toBe('true');
      expect(option(popover, 'Show', 'Active').getAttribute('aria-pressed')).toBe('false');
      expect(option(popover, 'Show', 'Done').getAttribute('aria-pressed')).toBe('true');
      option(popover, 'Show', 'Done').click();
      await flushMicrotasks();

      expect(container.querySelector('.abyss-view-state-popover')).toBe(popover);
      expect(option(popover, 'Show', 'Done').getAttribute('aria-pressed')).toBe('false');
      expect(option(popover, 'Show', 'To do').getAttribute('aria-pressed')).toBe('true');
      expect(option(popover, 'Show', 'All').getAttribute('aria-pressed')).toBe('false');
      expect(option(popover, 'Show', 'Active').getAttribute('aria-pressed')).toBe('false');
    } finally {
      panel.destroy();
      container.remove();
    }
  });

  it('renders the filter chips again in a kept header, before the view switcher', async () => {
    const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as CalendarSettings;
    const state = new AppState();
    state.set('selectedList', 'today');
    const panel = makeStaticPanel(state, [], settings);
    const container = freshContainer();
    activeDocument.body.append(container);
    const chips = (): HTMLElement[] =>
      Array.from(
        container.querySelectorAll<HTMLElement>(
          '.abyss-task-collection-filters > .abyss-filter-chip',
        ),
      );
    const labels = (): Array<string | null | undefined> =>
      chips().map((chip) => chip.querySelector('.abyss-filter-chip-label')?.textContent);

    try {
      panel.mount(container);
      const button = expectDefined(
        container.querySelector<HTMLButtonElement>('.abyss-view-state-btn'),
      );
      expect(button.classList.contains('abyss-view-state-btn--active')).toBe(false);
      state.set('centerListViewState', {
        ...state.get('centerListViewState'),
        filters: [
          { type: 'tag', value: '#work' },
          { type: 'tag', value: '#home' },
        ],
      });
      await flushMicrotasks();
      const header = expectDefined(container.querySelector<HTMLElement>('.abyss-center-header'));
      expect(labels()).toEqual(['#work', '#home']);
      expect(container.querySelector('.abyss-view-state-btn')).toBe(button);
      expect(button.classList.contains('abyss-view-state-btn--active')).toBe(false);

      state.set('centerListViewState', { ...state.get('centerListViewState'), groupBy: 'none' });
      await flushMicrotasks();

      expect(button.classList.contains('abyss-view-state-btn--active')).toBe(true);
      state.set('centerListViewState', { ...state.get('centerListViewState'), groupBy: 'date' });
      await flushMicrotasks();
      expect(container.querySelector('.abyss-view-state-btn')).toBe(button);
      expect(button.classList.contains('abyss-view-state-btn--active')).toBe(false);

      expect(container.querySelector('.abyss-center-header')).toBe(header);
      expect(labels()).toEqual(['#work', '#home']);
      expect(container.querySelector('.abyss-task-collection-filters')?.nextElementSibling).toBe(
        container.querySelector('.abyss-center-controls > .abyss-view-switcher'),
      );
    } finally {
      panel.destroy();
      container.remove();
    }
  });

  /**
   * A running entry is only worth anything against a clock, and the panel is the one that owns it,
   * so this pins the instant the render reads travelling into the sort rather than into the badges
   * alone. Without it a running timer would sort as no time at all.
   */
  it('sorts a running task by the clock the render reads', () => {
    const nowMs = Date.UTC(2026, 8, 18, 9, 0);
    const running = task({
      title: 'Running',
      source: { line: 0 },
      planning: { due: TODAY },
      timeEntries: [
        {
          relativeLine: 1,
          originalMarkdown: '  - running',
          state: 'running',
          startMs: nowMs - 90 * 60_000,
        },
      ],
    });
    const closed = task({
      title: 'Closed',
      source: { line: 1 },
      planning: { due: TODAY },
      timeEntries: [
        {
          relativeLine: 1,
          originalMarkdown: '  - closed',
          state: 'closed',
          startMs: nowMs - 120 * 60_000,
          endMs: nowMs - 90 * 60_000,
        },
      ],
    });
    const state = new AppState();
    state.set('selectedList', 'today');
    const queries = queryApiForSnapshots(() => [closed, running]);
    const ticker = new TrackingTicker({ queries, now: () => nowMs, win: window });
    const panel = new CenterPanel({
      state,
      app: {} as App,
      settings: DEFAULT_SETTINGS,
      queries,
      statusRegistry: new StatusRegistry(DEFAULT_SETTINGS.taskStatuses),
      projectStore: null,
      projectManager: null,
      timeTracking: {
        ticker,
        actions: trackingActionStubs(),
        context: () => ({ nowMs, offsetAt: () => 0 }),
      },
    });
    const container = freshContainer();
    activeDocument.body.append(container);

    const titles = (): readonly string[] =>
      Array.from(container.querySelectorAll<HTMLElement>('.abyss-task-card')).map(
        (card) => card.querySelector('.abyss-task-title')?.textContent ?? '',
      );

    try {
      // The mount reads the stored view state, so the sort under test is set from there on.
      panel.mount(container);
      state.set('centerListViewState', {
        groupBy: 'none',
        sortBy: { field: 'tracked', dir: 'desc' },
        filters: [],
      });

      expect(titles()).toEqual(['Running', 'Closed']);

      state.set('centerListViewState', {
        groupBy: 'none',
        sortBy: { field: 'tracked', dir: 'asc' },
        filters: [],
      });

      expect(titles()).toEqual(['Closed', 'Running']);
    } finally {
      panel.destroy();
      ticker.destroy();
      container.remove();
    }
  });

  it('opens the tracked sort on the most tracked task and toggles from there', async () => {
    const state = new AppState();
    state.set('selectedList', 'today');
    const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as CalendarSettings;
    const panel = makeStaticPanel(state, [], settings);
    const container = freshContainer();
    activeDocument.body.append(container);

    const sortOption = (label: string): HTMLButtonElement => {
      const popover = expectDefined(
        container.querySelector<HTMLElement>('.abyss-view-state-popover'),
      );
      const sortRow = expectDefined(
        Array.from(popover.querySelectorAll<HTMLElement>('.abyss-view-state-row')).find(
          (candidate) =>
            candidate.querySelector('.abyss-view-state-row-label')?.textContent === 'Sort by',
        ),
      );
      return expectDefined(
        Array.from(sortRow.querySelectorAll<HTMLButtonElement>('button')).find(
          (candidate) =>
            candidate.querySelector('.abyss-view-state-option-label')?.textContent === label,
        ),
      );
    };

    try {
      panel.mount(container);
      expectDefined(container.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();

      sortOption('Tracked').click();
      await flushMicrotasks();

      expect(sortOption('Tracked ↓').getAttribute('aria-pressed')).toBe('true');
      expect(state.get('centerListViewState').sortBy).toEqual({ field: 'tracked', dir: 'desc' });

      sortOption('Tracked ↓').click();
      await flushMicrotasks();

      expect(state.get('centerListViewState').sortBy).toEqual({ field: 'tracked', dir: 'asc' });
    } finally {
      panel.destroy();
      container.remove();
    }
  });

  it('retains task-list scroll while refreshing content under an open options popover', () => {
    const state = new AppState();
    state.set('selectedList', 'today');
    const panel = makeStaticPanel(
      state,
      Array.from({ length: 50 }, (_, line) =>
        task({
          title: `Task ${line}`,
          planning: { due: TODAY },
          source: { filePath: 'large.md', line },
        }),
      ),
      DEFAULT_SETTINGS,
    );
    const container = freshContainer();
    activeDocument.body.append(container);

    try {
      panel.mount(container);
      const scroll = expectDefined(container.querySelector<HTMLElement>('.abyss-center-scroll'));
      Object.defineProperties(scroll, {
        scrollHeight: { configurable: true, value: 900 },
        clientHeight: { configurable: true, value: 300 },
        scrollWidth: { configurable: true, value: 700 },
        clientWidth: { configurable: true, value: 400 },
      });
      scroll.scrollTop = 180;
      scroll.scrollLeft = 35;
      const trigger = expectDefined(
        container.querySelector<HTMLButtonElement>('.abyss-view-state-btn'),
      );
      expect(trigger.getAttribute('aria-label')).toBe('Sort & group options');
      trigger.click();
      const popover = expectDefined(
        container.querySelector<HTMLElement>('.abyss-view-state-popover'),
      );

      panel.refresh();

      expect(trigger.hasAttribute('aria-label')).toBe(false);
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(container.querySelector('.abyss-center-scroll')).toBe(scroll);
      expect(scroll.scrollTop).toBe(180);
      expect(scroll.scrollLeft).toBe(35);
      expect(container.querySelector('.abyss-view-state-popover')).toBe(popover);
    } finally {
      panel.destroy();
      container.remove();
    }
  });

  it('does not read task-list dimensions when refreshing at the scroll origin', () => {
    const state = new AppState();
    state.set('selectedList', 'today');
    const panel = makeStaticPanel(
      state,
      [task({ title: 'Origin task', planning: { due: TODAY } })],
      DEFAULT_SETTINGS,
    );
    const container = freshContainer();
    activeDocument.body.append(container);

    try {
      panel.mount(container);
      const scroll = expectDefined(container.querySelector<HTMLElement>('.abyss-center-scroll'));
      const reads = { height: 0, width: 0 };
      Object.defineProperties(scroll, {
        scrollHeight: {
          configurable: true,
          get: () => {
            reads.height += 1;
            return 900;
          },
        },
        clientHeight: { configurable: true, value: 300 },
        scrollWidth: {
          configurable: true,
          get: () => {
            reads.width += 1;
            return 700;
          },
        },
        clientWidth: { configurable: true, value: 400 },
      });

      panel.refresh();

      expect(scroll.scrollTop).toBe(0);
      expect(scroll.scrollLeft).toBe(0);
      expect(reads).toEqual({ height: 0, width: 0 });
    } finally {
      panel.destroy();
      container.remove();
    }
  });

  it('clamps retained task-list offsets after refreshed content shrinks', () => {
    const state = new AppState();
    state.set('selectedList', 'today');
    const tasks = Array.from({ length: 50 }, (_, line) =>
      task({
        title: `Task ${line}`,
        planning: { due: TODAY },
        source: { filePath: 'large.md', line },
      }),
    );
    const panel = makeStaticPanel(state, tasks, DEFAULT_SETTINGS);
    const container = freshContainer();
    activeDocument.body.append(container);

    try {
      panel.mount(container);
      const scroll = expectDefined(container.querySelector<HTMLElement>('.abyss-center-scroll'));
      Object.defineProperties(scroll, {
        scrollHeight: { configurable: true, value: 420 },
        clientHeight: { configurable: true, value: 300 },
        scrollWidth: { configurable: true, value: 510 },
        clientWidth: { configurable: true, value: 400 },
      });
      scroll.scrollTop = 380;
      scroll.scrollLeft = 260;

      tasks.splice(5);
      state.set('centerListViewState', { ...state.get('centerListViewState'), groupBy: 'none' });
      panel.refresh();

      expect(scroll.scrollTop).toBe(20);
    } finally {
      panel.destroy();
      container.remove();
    }
  });

  it('installs a complete interactive grouped list with bounded attached-list mutations', async () => {
    vi.useFakeTimers();
    vi.spyOn(MarkdownRenderer, 'render').mockImplementation(async (_app, markdown, holder) => {
      holder.createEl('p', undefined, (paragraph) => {
        paragraph.createEl('a', {
          text: markdown,
          attr: { class: 'internal-link', 'data-href': 'Note' },
        });
      });
    });
    const state = new AppState();
    state.set('selectedList', { type: 'project', path: 'Projects/A.md' });
    const snapshots = [
      task({
        title: 'First task',
        markdownTitle: 'First task [[Note]]',
        source: { filePath: 'Projects/A.md', line: 0 },
      }),
      task({ title: 'Second task', source: { filePath: 'Projects/A.md', line: 1 } }),
      task({ title: 'Third task', source: { filePath: 'Projects/A.md', line: 2 } }),
    ];
    const panel = makeStaticPanel(state, snapshots);
    const container = freshContainer();
    activeDocument.body.append(container);

    try {
      panel.mount(container);
      state.set('centerListViewState', {
        groupBy: 'status',
        sortBy: { field: 'date', dir: 'asc' },
        filters: [],
      });
      vi.runAllTimers();
      const scroll = expectDefined(container.querySelector<HTMLElement>('.abyss-center-scroll'));
      const observer = new MutationObserver(() => {});
      observer.observe(scroll, { childList: true });

      panel.refresh();

      const attachedListRecords = observer.takeRecords();
      expect(attachedListRecords.length).toBeLessThanOrEqual(2);
      expect(container.querySelector('.abyss-center-scroll')).toBe(scroll);
      expect(
        scroll.querySelectorAll(':scope > .abyss-virtual-row-frame > .abyss-group-header'),
      ).toHaveLength(1);
      const cards = Array.from(
        scroll.querySelectorAll<HTMLElement>(
          ':scope > .abyss-virtual-row-frame > .abyss-task-card',
        ),
      );
      expect(cards.map(({ dataset }) => dataset['line'])).toEqual(['0', '1', '2']);
      expect(Array.from(scroll.children, (frame) => frame.firstElementChild)).toEqual([
        expectDefined(
          scroll.querySelector(':scope > .abyss-virtual-row-frame > .abyss-group-header'),
        ),
        ...cards,
      ]);
      expect(cards.every((card) => card.getAttribute('draggable') === 'true')).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      const markdownHolder = expectDefined(scroll.querySelector<HTMLElement>('.abyss-md'));
      expect(markdownHolder.isConnected).toBe(true);
      expect(markdownHolder.querySelector(':scope > p')).toBeNull();

      expectDefined(cards[1]).click();
      expect(state.get('taskStack')).toEqual([snapshots[1]]);
    } finally {
      panel.destroy();
      container.remove();
    }
  });
});

describe('CenterPanel shared list capture', () => {
  function captureHarness(
    implementation: () => Promise<TaskCommandResult>,
    snapshots: readonly TaskSnapshot[] = [],
    plan?: () => Promise<TaskCreateSession>,
  ): {
    readonly panel: CenterPanel;
    readonly state: AppState;
    readonly planCreate: ReturnType<typeof vi.fn>;
    readonly sessionExecute: ReturnType<typeof vi.fn<TaskCreateSession['execute']>>;
  } {
    const state = new AppState();
    const queries = taskQueryApi({ list: () => snapshots });
    const sessionExecute = vi.fn<TaskCreateSession['execute']>(implementation);
    const planCreate = vi.fn(
      plan ??
        (async () => ({
          preview: () => ({ type: 'unavailable' as const, cause: 'preview-capability' as const }),
          type: 'ready' as const,
          destination: { filePath: 'Capture.md', insertion: { type: 'append' as const } },
          execute: sessionExecute,
        })),
    );
    const application: TaskApplicationApi & TaskCaptureApplicationApi = {
      queries,
      planCreate,
      execute: vi.fn(async () => ({
        type: 'invalid' as const,
        issues: [{ code: 'invalid-target' as const }],
      })),
    };
    return {
      panel: new CenterPanel({
        state,
        app: {} as App,
        settings: { ...DEFAULT_SETTINGS, taskPrefix: '' },
        queries,
        statusRegistry: new StatusRegistry(DEFAULT_SETTINGS.taskStatuses),
        projectStore: null,
        projectManager: null,
        tasks: application,
        captureApplication: application,
      }),
      state,
      planCreate,
      sessionExecute,
    };
  }

  const captureFailure = (): TaskCommandResult => ({
    type: 'io-error',
    cause: 'repository-error',
    contentState: 'unknown',
  });

  it('keeps the active capture draft and composition while adopted Tasks resume native scrolling', async () => {
    const snapshots = Array.from({ length: 1200 }, (_, line) =>
      task({
        title: `Task ${line}`,
        planning: { due: TODAY },
        source: { filePath: 'adopt.md', line },
      }),
    );
    const { panel, state, planCreate, sessionExecute } = captureHarness(
      async () => successfulCapture(),
      snapshots,
    );
    state.set('selectedList', 'today');
    const container = freshContainer();
    panel.mount(container);
    const owner = taskViewportOwner();
    try {
      const input = await openListCapture(container);
      setCaptureDraft(input, 'unfinished draft');
      input.setSelectionRange(2, 8);
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      const scroll = expectDefined(container.querySelector<HTMLElement>('.abyss-center-scroll'));
      container.remove();
      scroll.dispatchEvent(new Event('scroll'));
      owner.doc.body.append(container);
      scroll.scrollTop = 76000;
      scroll.dispatchEvent(new owner.win.Event('scroll'));
      owner.flush();
      expect(
        [...scroll.querySelectorAll<HTMLElement>('.abyss-task-card')].some(
          (card) => Number(card.dataset['line']) > 1100,
        ),
      ).toBe(true);
      expect(container.querySelector('.abyss-quick-capture-input')).toBe(input);
      expect(input.value).toBe('unfinished draft');
      expect([input.selectionStart, input.selectionEnd]).toEqual([2, 8]);
      input.dispatchEvent(
        new owner.win.KeyboardEvent('keydown', {
          key: 'Enter',
          isComposing: true,
          bubbles: true,
        }),
      );
      expect(planCreate).toHaveBeenCalledOnce();
      expect(sessionExecute).not.toHaveBeenCalled();
    } finally {
      panel.destroy();
      owner.destroy();
    }
  });

  it('keeps one focused session open across consecutive Enter successes', async () => {
    const { panel, planCreate, sessionExecute } = captureHarness(async () => successfulCapture());
    const container = freshContainer();
    activeDocument.body.append(container);
    panel.mount(container);
    try {
      const input = await openListCapture(container);
      input.focus();
      setCaptureDraft(input, 'first task');
      pressCaptureKey(input, 'Enter');
      await flushMicrotasks();

      expect(container.querySelector('.abyss-quick-capture-input')).toBe(input);
      expect(input.value).toBe('');
      expect(activeDocument.activeElement).toBe(input);
      setCaptureDraft(input, 'second task');
      pressCaptureKey(input, 'Enter');
      await flushMicrotasks();

      expect(planCreate).toHaveBeenCalledOnce();
      expect(sessionExecute).toHaveBeenCalledTimes(2);
      expect(sessionExecute.mock.calls.map(([request]) => request.markdownBody)).toEqual([
        'first task',
        'second task',
      ]);
      expect(container.querySelector('.abyss-quick-capture-input')).toBe(input);
      expect(activeDocument.activeElement).toBe(input);
    } finally {
      panel.destroy();
      container.remove();
    }
  });

  it('uses a native named Add task trigger and restores it only after Escape dismissal', async () => {
    const { panel } = captureHarness(async () => successfulCapture());
    const container = freshContainer();
    activeDocument.body.append(container);
    panel.mount(container);
    try {
      const trigger = expectDefined(
        container.querySelector<HTMLButtonElement>('.abyss-add-task-trigger'),
      );
      expect(trigger.tagName).toBe('BUTTON');
      expect(trigger.type).toBe('button');
      expect(trigger.textContent).toContain('Add task');
      trigger.focus();

      trigger.click();
      await flushMicrotasks();
      const input = expectDefined(
        container.querySelector<HTMLInputElement>('.abyss-quick-capture-input'),
      );
      expect(activeDocument.activeElement).toBe(input);
      expect(trigger.isConnected).toBe(true);
      expect(trigger.hidden).toBe(true);
      expect(
        input
          .closest('.abyss-capture-surface')
          ?.classList.contains('abyss-capture-surface--inline'),
      ).toBe(true);
      expect(trigger.parentElement?.querySelectorAll('.abyss-capture-surface')).toHaveLength(1);

      pressCaptureKey(input, 'Escape');

      expect(container.querySelector('.abyss-quick-capture-input')).toBeNull();
      expect(trigger.hidden).toBe(false);
      expect(activeDocument.activeElement).toBe(trigger);
    } finally {
      panel.destroy();
      container.remove();
    }
  });

  it('closes on Escape without clearing the current multi-selection', async () => {
    const snapshots = [
      task({
        title: 'First selected task',
        source: { filePath: 'Capture.md', line: 0 },
      }),
      task({
        title: 'Second selected task',
        source: { filePath: 'Capture.md', line: 1 },
      }),
    ];
    const { panel, state } = captureHarness(async () => successfulCapture(), snapshots);
    state.set('selectedList', 'inbox');
    const container = freshContainer();
    activeDocument.body.append(container);
    panel.mount(container);
    try {
      const cards = container.querySelectorAll<HTMLElement>('.abyss-task-card');
      expectDefined(cards[0]).dispatchEvent(
        new MouseEvent('click', { bubbles: true, ctrlKey: true }),
      );
      expectDefined(cards[1]).dispatchEvent(
        new MouseEvent('click', { bubbles: true, ctrlKey: true }),
      );
      expect(container.querySelectorAll('.abyss-task-card.abyss-multi-selected')).toHaveLength(2);

      const input = await openListCapture(container);
      pressCaptureKey(input, 'Escape');

      expect(container.querySelector('.abyss-quick-capture-input')).toBeNull();
      expect(container.querySelectorAll('.abyss-task-card.abyss-multi-selected')).toHaveLength(2);
    } finally {
      panel.destroy();
      container.remove();
    }
  });

  it('closes after blur success without taking focus from the next control', async () => {
    const { panel, sessionExecute } = captureHarness(async () => successfulCapture());
    const container = freshContainer();
    const next = activeDocument.body.createEl('button', { text: 'Next control' });
    activeDocument.body.append(container);
    panel.mount(container);
    try {
      const input = await openListCapture(container);
      setCaptureDraft(input, 'blurred task');
      input.focus();
      next.focus();
      await flushMicrotasks();

      expect(sessionExecute).toHaveBeenCalledOnce();
      expect(container.querySelector('.abyss-quick-capture-input')).toBeNull();
      expect(activeDocument.activeElement).toBe(next);
    } finally {
      panel.destroy();
      container.remove();
      next.remove();
    }
  });

  it('closes after pending Enter blur without a duplicate write or focus theft', async () => {
    const pendingResult = deferred<TaskCommandResult>();
    const { panel, sessionExecute } = captureHarness(() => pendingResult.promise);
    const container = freshContainer();
    const next = activeDocument.body.createEl('button', { text: 'Next control' });
    activeDocument.body.append(container);
    panel.mount(container);
    try {
      const input = await openListCapture(container);
      setCaptureDraft(input, 'submit once then leave');
      input.focus();
      pressCaptureKey(input, 'Enter');
      next.focus();
      pendingResult.resolve(successfulCapture());
      await flushMicrotasks();

      expect(sessionExecute).toHaveBeenCalledOnce();
      expect(container.querySelector('.abyss-quick-capture-input')).toBeNull();
      expect(activeDocument.activeElement).toBe(next);
    } finally {
      panel.destroy();
      container.remove();
      next.remove();
    }
  });

  it('closes an empty inline capture on blur without executing or taking focus', async () => {
    const { panel, sessionExecute } = captureHarness(async () => successfulCapture());
    const container = freshContainer();
    const next = activeDocument.body.createEl('button', { text: 'Next control' });
    activeDocument.body.append(container);
    panel.mount(container);
    try {
      const input = await openListCapture(container);
      input.focus();
      next.focus();
      await flushMicrotasks();

      expect(sessionExecute).not.toHaveBeenCalled();
      expect(container.querySelector('.abyss-quick-capture-input')).toBeNull();
      expect(activeDocument.activeElement).toBe(next);
    } finally {
      panel.destroy();
      container.remove();
      next.remove();
    }
  });

  it('opens inline capture without moving the first card or its scrolling container', async () => {
    const snapshots = [
      task({
        title: 'First task',
        planning: { due: TODAY },
        source: { filePath: 'Capture.md', line: 0 },
      }),
    ];
    const { panel } = captureHarness(async () => successfulCapture(), snapshots);
    const container = freshContainer();
    activeDocument.body.append(container);
    panel.mount(container);
    try {
      const scroll = expectDefined(container.querySelector<HTMLElement>('.abyss-center-scroll'));
      const card = expectDefined(container.querySelector<HTMLElement>('.abyss-task-card'));
      const bar = expectDefined(container.querySelector<HTMLElement>('.abyss-add-task-bar'));
      scroll.scrollTop = 41;
      const rectForCurrentBar = (): DOMRect => {
        const visibleRows = visibleChildren(bar).length;
        return {
          x: 0,
          y: 73 + visibleRows * 24,
          top: 73 + visibleRows * 24,
          right: 100,
          bottom: 93 + visibleRows * 24,
          left: 0,
          width: 100,
          height: 20,
          toJSON: () => ({}),
        };
      };
      vi.spyOn(card, 'getBoundingClientRect').mockImplementation(rectForCurrentBar);
      const beforeTop = card.getBoundingClientRect().top;

      await openListCapture(container);

      expect(container.querySelector('.abyss-task-card')).toBe(card);
      expect(card.getBoundingClientRect().top).toBe(beforeTop);
      expect(visibleChildren(bar)).toHaveLength(1);
      expect(scroll.scrollTop).toBe(41);
    } finally {
      panel.destroy();
      container.remove();
    }
  });

  it('leaves composing inline Enter and Escape to the IME', async () => {
    const { panel, sessionExecute } = captureHarness(async () => successfulCapture());
    const container = freshContainer();
    activeDocument.body.append(container);
    panel.mount(container);
    try {
      const input = await openListCapture(container);
      setCaptureDraft(input, 'composing draft');
      const composingEnter = new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
        isComposing: true,
      });
      const legacyEscape = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(legacyEscape, 'keyCode', { configurable: true, value: 229 });
      input.dispatchEvent(composingEnter);
      input.dispatchEvent(legacyEscape);
      await flushMicrotasks();

      expect(sessionExecute).not.toHaveBeenCalled();
      expect(composingEnter.defaultPrevented).toBe(false);
      expect(legacyEscape.defaultPrevented).toBe(false);
      expect(container.querySelector('.abyss-quick-capture-input')).toBe(input);
      expect(input.value).toBe('composing draft');
    } finally {
      panel.destroy();
      container.remove();
    }
  });

  function submitFailedCapture(
    cause: 'Enter' | 'blur',
    input: HTMLInputElement,
    next: HTMLElement,
  ): void {
    if (cause === 'Enter') {
      pressCaptureKey(input, cause);
      return;
    }
    input.focus();
    next.focus();
  }

  function expectFailedCaptureState(container: HTMLElement, input: HTMLInputElement): void {
    const current = expectDefined(
      container.querySelector<HTMLInputElement>('.abyss-quick-capture-input'),
    );
    const surface = expectDefined(current.closest<HTMLElement>('.abyss-capture-surface'));
    const error = expectDefined(surface.querySelector<HTMLElement>('.abyss-capture-error'));
    expect(current).toBe(input);
    expect(current.value).toBe('  repair this exact draft  ');
    expect(surface.classList).toContain('has-error');
    expect(surface.classList.contains('abyss-capture-surface--inline')).toBe(true);
    expect(current.getAttribute('aria-invalid')).toBe('true');
    expect(error.hidden).toBe(false);
    expect(current.getAttribute('aria-describedby')).toContain(error.id);
  }

  it.each(['Enter', 'blur'] as const)(
    'preserves the exact draft and shared error state after a %s failure',
    async (cause) => {
      const { panel, sessionExecute } = captureHarness(async () => captureFailure());
      const container = freshContainer();
      const next = activeDocument.body.createEl('button', { text: 'Next control' });
      activeDocument.body.append(container);
      panel.mount(container);
      try {
        const input = await openListCapture(container);
        setCaptureDraft(input, '  repair this exact draft  ');
        submitFailedCapture(cause, input, next);
        await flushMicrotasks();

        expect(sessionExecute).toHaveBeenCalledOnce();
        expectFailedCaptureState(container, input);
      } finally {
        panel.destroy();
        container.remove();
        next.remove();
      }
    },
  );

  it('retains the composing draft input and selection across a full CenterPanel rerender', async () => {
    const { panel, sessionExecute } = captureHarness(async () => successfulCapture());
    const container = freshContainer();
    activeDocument.body.append(container);
    panel.mount(container);
    try {
      const before = await openListCapture(container);
      setCaptureDraft(before, 'survive the render');
      before.focus();
      before.setSelectionRange(2, 6);
      before.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));

      panel.refresh();

      const after = container.querySelector<HTMLInputElement>('.abyss-quick-capture-input');
      expect(after).toBe(before);
      expect(before.isConnected).toBe(true);
      expect(after?.value).toBe('survive the render');
      expect(activeDocument.activeElement).toBe(after);
      expect([before.selectionStart, before.selectionEnd]).toEqual([2, 6]);
      before.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }),
      );
      expect(sessionExecute).not.toHaveBeenCalled();
    } finally {
      panel.destroy();
      container.remove();
    }
  });

  it.each([
    {
      name: 'selected-list',
      navigate: (state: AppState) => {
        state.set('selectedList', 'inbox');
      },
      restore: (state: AppState) => {
        state.set('selectedList', 'today');
      },
    },
    {
      name: 'mode',
      navigate: (state: AppState) => {
        state.set('mode', 'search');
      },
      restore: (state: AppState) => {
        state.set('mode', 'tasks');
      },
    },
  ])(
    'invalidates a deferred list capture after $name navigation',
    async ({ navigate, restore }) => {
      const planned = deferred<TaskCreateSession>();
      const { panel, state, planCreate, sessionExecute } = captureHarness(
        async () => successfulCapture(),
        [],
        () => planned.promise,
      );
      const container = freshContainer();
      activeDocument.body.append(container);
      panel.mount(container);
      try {
        expectDefined(
          container.querySelector<HTMLButtonElement>('.abyss-add-task-trigger'),
        ).click();
        expect(planCreate).toHaveBeenCalledOnce();

        navigate(state);
        planned.resolve({
          preview: () => ({ type: 'unavailable' as const, cause: 'preview-capability' as const }),
          type: 'ready',
          destination: { filePath: 'Capture.md', insertion: { type: 'append' } },
          execute: sessionExecute,
        });
        await flushMicrotasks();
        restore(state);

        expect(container.querySelector('.abyss-quick-capture-input')).toBeNull();
        expect(sessionExecute).not.toHaveBeenCalled();
      } finally {
        panel.destroy();
        container.remove();
      }
    },
  );

  it.each([
    {
      name: 'selected-list',
      navigate: (state: AppState) => {
        state.set('selectedList', 'inbox');
      },
      restore: (state: AppState) => {
        state.set('selectedList', 'today');
      },
    },
    {
      name: 'mode',
      navigate: (state: AppState) => {
        state.set('mode', 'search');
      },
      restore: (state: AppState) => {
        state.set('mode', 'tasks');
      },
    },
  ])('detaches an active list capture after $name navigation', async ({ navigate, restore }) => {
    const { panel, state, sessionExecute } = captureHarness(async () => successfulCapture());
    const container = freshContainer();
    activeDocument.body.append(container);
    panel.mount(container);
    try {
      const input = await openListCapture(container);
      setCaptureDraft(input, 'stale draft');

      navigate(state);
      restore(state);

      expect(input.isConnected).toBe(false);
      expect(container.querySelector('.abyss-quick-capture-input')).toBeNull();
      expect(sessionExecute).not.toHaveBeenCalled();
    } finally {
      panel.destroy();
      container.remove();
    }
  });

  it('keeps an escaped pending failure editable on only the remounted surface', async () => {
    const result = deferred<TaskCommandResult>();
    const { panel, sessionExecute } = captureHarness(() => result.promise);
    const container = freshContainer();
    activeDocument.body.append(container);
    panel.mount(container);
    try {
      const before = await openListCapture(container);
      setCaptureDraft(before, 'pending repair');
      before.focus();
      pressCaptureKey(before, 'Enter');
      pressCaptureKey(before, 'Escape');
      panel.refresh();

      const after = expectDefined(
        container.querySelector<HTMLInputElement>('.abyss-quick-capture-input'),
      );
      expect(after).toBe(before);
      expect(after.readOnly).toBe(true);
      expect(after.value).toBe('pending repair');
      result.resolve(captureFailure());
      await flushMicrotasks();

      expect(sessionExecute).toHaveBeenCalledOnce();
      expect(before.isConnected).toBe(true);
      expect(container.querySelector('.abyss-quick-capture-input')).toBe(after);
      expect(after.readOnly).toBe(false);
      expect(after.value).toBe('pending repair');
      expect(after.closest('.abyss-capture-surface')?.classList).toContain('has-error');
    } finally {
      panel.destroy();
      container.remove();
    }
  });

  it('freezes the configured destination when the inline capture opens', async () => {
    const settings: CalendarSettings = {
      ...DEFAULT_SETTINGS,
      taskFilePath: 'first.md',
      taskPrefix: '',
    };
    const { panel, state, app } = await makePanel({ 'first.md': '', 'changed.md': '' }, settings);
    state.set('selectedList', 'today');
    const container = freshContainer();
    panel.mount(container);

    container.querySelector<HTMLElement>('.abyss-add-task-trigger')?.click();
    await flushMicrotasks();
    settings.taskFilePath = 'changed.md';
    const input = expectDefined(
      container.querySelector<HTMLInputElement>('.abyss-quick-capture-input'),
    );
    setCaptureDraft(input, 'frozen target');
    pressCaptureKey(input, 'Enter');

    await vi.waitFor(async () => {
      expect(await readMd(app, 'first.md')).toContain('- [ ] frozen target');
    });
    expect(await readMd(app, 'changed.md')).toBe('');
  });

  it("sel='today' creates through TaskApplicationApi in the configured task file", async () => {
    const settings: CalendarSettings = {
      ...DEFAULT_SETTINGS,
      taskFilePath: 'inbox.md',
      taskPrefix: '',
    };
    const { panel, state, app } = await makePanel({ 'inbox.md': '- [ ] existing' }, settings);
    state.set('selectedList', 'today');
    fixedToday(TODAY);
    const container = freshContainer();
    panel.mount(container);
    await submitListCapture(container, 'buy milk');
    const content = await readMd(app, 'inbox.md');
    expect(content).toContain(`- [ ] buy milk ➕ ${TODAY} 📅 ${TODAY}`);
  });

  it("sel='upcoming' freezes tomorrow through the capture application route", async () => {
    const settings: CalendarSettings = {
      ...DEFAULT_SETTINGS,
      taskFilePath: 'inbox.md',
      taskPrefix: '',
    };
    const { panel, state, app } = await makePanel({ 'inbox.md': '' }, settings);
    state.set('selectedList', 'upcoming');
    fixedToday(TODAY);
    const container = freshContainer();
    panel.mount(container);
    await submitListCapture(container, 'future task');
    const content = await readMd(app, 'inbox.md');
    const tomorrow = moment(TODAY).add(1, 'day').format('YYYY-MM-DD');
    expect(content).toContain(`- [ ] future task ➕ ${TODAY} 📅 ${tomorrow}`);
  });

  it("sel='inbox' tag mode appends task line with inboxTag to the configured task file", async () => {
    const settings: CalendarSettings = {
      ...DEFAULT_SETTINGS,
      taskFilePath: 'Inbox.md',
      inbox: { mode: 'tag', tag: '#inbox', removeTagOnAssign: true },
    };
    const { panel, state, app } = await makePanel({ 'Inbox.md': '- [ ] existing' }, settings);
    state.set('selectedList', 'inbox');
    const container = freshContainer();
    panel.mount(container);
    await submitListCapture(container, 'new inbox task');
    const content = await readMd(app, 'Inbox.md');
    expect(content).toContain('- [ ] new inbox task #inbox');
  });

  it("sel='inbox' untagged mode appends plain task line to the configured task file", async () => {
    const settings: CalendarSettings = {
      ...DEFAULT_SETTINGS,
      taskFilePath: 'Inbox.md',
      inbox: { mode: 'untagged', tag: '', removeTagOnAssign: true },
    };
    const { panel, state, app } = await makePanel({ 'Inbox.md': '- [ ] existing' }, settings);
    state.set('selectedList', 'inbox');
    const container = freshContainer();
    panel.mount(container);
    await submitListCapture(container, 'plain task');
    const content = await readMd(app, 'Inbox.md');
    expect(content).toContain('- [ ] plain task');
    expect(content).not.toContain('#inbox');
  });

  it("sel={type:'tag'} appends task line with the tag to the configured task file", async () => {
    const settings: CalendarSettings = {
      ...DEFAULT_SETTINGS,
      taskFilePath: 'Inbox.md',
    };
    const { panel, state, app } = await makePanel({ 'Inbox.md': '' }, settings);
    state.set('selectedList', { type: 'tag', tag: '#work' });
    const container = freshContainer();
    panel.mount(container);
    await submitListCapture(container, 'tagged task');
    const content = await readMd(app, 'Inbox.md');
    expect(content).toContain('- [ ] tagged task #work');
  });

  it('routes the inbox body/tag rule through TaskApplicationApi to a dated configured task file', async () => {
    const settings: CalendarSettings = {
      ...DEFAULT_SETTINGS,
      inbox: { mode: 'tag', tag: '#inbox', removeTagOnAssign: true },
      taskFilePath: 'periodic/daily/{{YYYY-MM-DD}}.md',
    };
    const { panel, state, app } = await makePanel(
      { [`periodic/daily/${TODAY}.md`]: '# Today\n' },
      settings,
    );
    state.set('selectedList', 'inbox');
    fixedToday(TODAY);
    const container = freshContainer();
    panel.mount(container);
    await submitListCapture(container, 'today inbox task');
    const content = await readMd(app, `periodic/daily/${TODAY}.md`);
    expect(content).toContain('- [ ] today inbox task #inbox');
  });
});

describe('CenterPanel.deleteTask', () => {
  it('single-line task (no subtaskRange) removes exactly one line', async () => {
    const { panel, index, app } = await makePanel(
      { 't.md': '- [ ] keep\n- [ ] delete me\n- [ ] keep2' },
      DEFAULT_SETTINGS,
      [{ path: 't.md', items: [{ task: ' ', parent: -1, line: 1 }] }],
    );
    const target = expectDefined(index.list().find((item) => item.title === 'delete me'));
    await taskCommandsOf(panel).deleteTask(target);
    const content = await readMd(app, 't.md');
    expect(content).toBe('- [ ] keep\n- [ ] keep2');
  });

  it('multi-line root task removes its complete source block', async () => {
    // The root snapshot owns the indented subtask in source.originalBlock.
    const content = '- [ ] parent\n    - [ ] sub\n- [ ] other';
    const { panel, index, app } = await makePanel({ 't.md': content }, DEFAULT_SETTINGS, [
      { path: 't.md', items: [{ task: ' ', parent: -1, line: 0 }] },
    ]);
    const target = expectDefined(index.list()[0]);
    await taskCommandsOf(panel).deleteTask(target);
    const after = await readMd(app, 't.md');
    expect(after).toBe('- [ ] other');
  });

  it('file not found (task source path missing from vault) is a no-op', async () => {
    const { panel, index } = await makePanel({ 't.md': '- [ ] x' }, DEFAULT_SETTINGS, [
      { path: 't.md', items: [{ task: ' ', parent: -1, line: 0 }] },
    ]);
    const original = expectDefined(index.list()[0]);
    const target: TaskSnapshot = {
      ...original,
      ref: { ...original.ref, filePath: 'does-not-exist.md' },
      source: { ...original.source, filePath: 'does-not-exist.md' },
    };
    await expect(taskCommandsOf(panel).deleteTask(target)).resolves.toBeUndefined();
  });

  it('clears taskStack when the deleted task was the stack top', async () => {
    const { panel, state, index } = await makePanel({ 't.md': '- [ ] x' }, DEFAULT_SETTINGS, [
      { path: 't.md', items: [{ task: ' ', parent: -1, line: 0 }] },
    ]);
    const target = expectDefined(index.list()[0]);
    state.set('taskStack', [target]);
    await taskCommandsOf(panel).deleteTask(target);
    expect(state.get('taskStack')).toEqual([]);
  });
});

describe('CalendarCommands.rescheduleFromDrag', () => {
  it.each([
    {
      name: 'task with due date → 📅 replaced with targetDate',
      source: '- [ ] task 📅 2026-06-20',
      dragData: 'indexed-task',
      expected: '- [ ] task 📅 2026-06-28',
    },
    {
      name: 'task with scheduled (no due) → ⏳ replaced with targetDate',
      source: '- [ ] task ⏳ 2026-06-20',
      dragData: 'indexed-task',
      expected: '- [ ] task ⏳ 2026-06-28',
    },
    {
      name: 'task with no due/scheduled → 📅 targetDate appended',
      source: '- [ ] plain task',
      dragData: 'indexed-task',
      expected: '- [ ] plain task 📅 2026-06-28',
    },
    {
      name: 'invalid dragData (no ::: separator) → no-op',
      source: '- [ ] task 📅 2026-06-20',
      dragData: 'bogus',
      expected: '- [ ] task 📅 2026-06-20',
      expectedDue: '2026-06-20',
    },
    {
      name: 'task not found in the query index → no-op',
      source: '- [ ] task 📅 2026-06-20',
      dragData: 't.md:::999',
      expected: '- [ ] task 📅 2026-06-20',
      expectedDue: '2026-06-20',
    },
  ])('$name', async ({ source, dragData, expected, expectedDue }) => {
    const { panel, index, app } = await makePanel({ 't.md': source }, DEFAULT_SETTINGS, [
      { path: 't.md', items: [{ task: ' ', parent: -1, line: 0 }] },
    ]);
    const target = expectDefined(index.list()[0]);
    const resolvedDragData =
      dragData === 'indexed-task' ? `${target.source.filePath}:::0` : dragData;
    await calendarCommand<void>(panel, 'rescheduleFromDrag', resolvedDragData, '2026-06-28');
    expect(await readMd(app, 't.md')).toBe(expected);
    if (expectedDue !== undefined) {
      expect(index.list()[0]?.planning.due).toBe(expectedDue);
    }
  });

  // Moving an already timed point to all-day preserves the existing time-and-duration clearing.
  it('a timed point dropped onto the all-day row clears time and duration and moves its date', async () => {
    const { panel, index, app } = await makePanel(
      { 't.md': '- [ ] task 📅 2026-06-20 ⏰ 09:00 ⏱️ 1h30m' },
      DEFAULT_SETTINGS,
      [{ path: 't.md', items: [{ task: ' ', parent: -1, line: 0 }] }],
    );
    const target = expectDefined(index.list()[0]);
    expect(target.planning.time).toBe('09:00');
    await calendarCommand<void>(
      panel,
      'rescheduleFromDrag',
      `${target.source.filePath}:::0`,
      '2026-06-28',
    );
    const content = await readMd(app, 't.md');
    expect(content).toBe('- [ ] task 📅 2026-06-28');
    expect(content).not.toContain('⏰');
    expect(content).not.toContain('⏱️');
  });

  it('a task with time but no duration dropped onto the all-day row strips only ⏰', async () => {
    const { panel, index, app } = await makePanel(
      { 't.md': '- [ ] task 📅 2026-06-20 ⏰ 09:00' },
      DEFAULT_SETTINGS,
      [{ path: 't.md', items: [{ task: ' ', parent: -1, line: 0 }] }],
    );
    const target = expectDefined(index.list()[0]);
    await calendarCommand<void>(
      panel,
      'rescheduleFromDrag',
      `${target.source.filePath}:::0`,
      '2026-06-28',
    );
    const content = await readMd(app, 't.md');
    expect(content).toBe('- [ ] task 📅 2026-06-28');
  });

  it('a task with no time is unaffected by the time/duration-stripping branch (unchanged prior behavior)', async () => {
    const { panel, index, app } = await makePanel(
      { 't.md': '- [ ] task 📅 2026-06-20' },
      DEFAULT_SETTINGS,
      [{ path: 't.md', items: [{ task: ' ', parent: -1, line: 0 }] }],
    );
    const target = expectDefined(index.list()[0]);
    await calendarCommand<void>(
      panel,
      'rescheduleFromDrag',
      `${target.source.filePath}:::0`,
      '2026-06-28',
    );
    const content = await readMd(app, 't.md');
    expect(content).toBe('- [ ] task 📅 2026-06-28');
  });
});

describe('CenterPanel.renderWithGrouping (date grouping)', () => {
  fixedToday('2026-06-25');

  /**
   * Call the private renderWithGrouping directly with groupBy='date' to exercise
   * the bucketing logic in isolation.
   */
  function renderWithGroupingByDate(tasks: TaskSnapshot[]): HTMLElement {
    const state = new AppState();
    state.set('centerListViewState', {
      groupBy: 'date',
      sortBy: { field: 'date', dir: 'asc' },
      filters: [],
    });
    const panel = makeStaticPanel(state, tasks);
    const container = freshContainer();
    panel.mount(container);
    const host = expectDefined(container.querySelector<HTMLElement>('.abyss-center-scroll'));
    const renderResult = call<void>(
      panel,
      'renderWithGrouping',
      host,
      tasks.map(rootTaskNodeSnapshot),
    );
    if (renderResult instanceof Promise) throw new Error('Expected synchronous grouped rendering');
    return container;
  }

  it('buckets tasks into Overdue/Today/Tomorrow/Upcoming with counts', () => {
    const tasks = [
      task({
        title: 'overdue',
        planning: { due: '2026-06-20' },
        source: { filePath: 't.md', line: 0 },
      }),
      task({
        title: 'today',
        planning: { due: '2026-06-25' },
        source: { filePath: 't.md', line: 1 },
      }),
      task({
        title: 'tomorrow',
        planning: { due: '2026-06-26' },
        source: { filePath: 't.md', line: 2 },
      }),
      task({
        title: 'upcoming',
        planning: { due: '2026-07-05' },
        source: { filePath: 't.md', line: 3 },
      }),
    ];
    const container = renderWithGroupingByDate(tasks);
    const headers = container.querySelectorAll('.abyss-group-header');
    const labels = Array.from(headers).map((h) => h.textContent.trim());
    expect(labels).toContain('Overdue');
    expect(labels).toContain('Today');
    expect(labels).toContain('Tomorrow');
    expect(labels).toContain('Upcoming');
  });

  it('renders a daily-note-only task in No date rather than Today', () => {
    const container = renderWithGroupingByDate([task({ title: 'daily-only', presentation: {} })]);
    expect(
      Array.from(container.querySelectorAll('.abyss-group-header')).map(
        (header) => header.textContent,
      ),
    ).toContain('No date');
  });

  it('omits the redundant Today heading when it is the only nonempty group', () => {
    const tasks = [
      task({
        title: 'today only',
        planning: { due: '2026-06-25' },
        source: { filePath: 't.md', line: 0 },
      }),
    ];
    const container = renderWithGroupingByDate(tasks);
    const headers = container.querySelectorAll('.abyss-group-header');
    const labels = Array.from(headers).map((h) => h.textContent.trim());
    expect(labels).toEqual([]);
    expect(container.querySelectorAll('.abyss-task-card')).toHaveLength(1);
  });

  it('no-date task falls into "No date" bucket (not Overdue)', () => {
    const tasks = [task({ title: 'no date', source: { filePath: 't.md', line: 0 } })];
    const container = renderWithGroupingByDate(tasks);
    const headers = container.querySelectorAll('.abyss-group-header');
    const labels = Array.from(headers).map((h) => h.textContent.trim());
    expect(labels).toEqual(['No date']);
  });
});

it.each([
  { isPhone: true, isMacOS: false, placeholder: 'Search' },
  { isPhone: false, isMacOS: true, placeholder: 'Search (⌘+F)' },
  { isPhone: false, isMacOS: false, placeholder: 'Search (Ctrl+F)' },
])('uses the Tasks search hint "$placeholder"', ({ isPhone, isMacOS, placeholder }) => {
  const previous = { isPhone: Platform.isPhone, isMacOS: Platform.isMacOS };
  Platform.isPhone = isPhone;
  Platform.isMacOS = isMacOS;
  const state = new AppState();
  const panel = makeStaticPanel(state, []);
  const container = freshContainer();
  try {
    document.body.append(container);
    panel.mount(container);
    const input = expectDefined(container.querySelector<HTMLInputElement>('.abyss-center-search'));
    expect(input.closest('.abyss-task-header')).not.toBeNull();
    expect(input.placeholder).toBe(placeholder);
    expect(input.getAttribute('aria-label')).toBe('Search tasks');
    expect(panel.localSearchTarget()?.input).toBe(input);
    panel.refreshLanguage();
    expect(input.placeholder).toBe(placeholder);
  } finally {
    panel.destroy();
    container.remove();
    Platform.isPhone = previous.isPhone;
    Platform.isMacOS = previous.isMacOS;
  }
});

describe('CenterPanel.renderSearch', () => {
  fixedToday('2026-06-25');

  it('releases non-composing Escape from Search without changing the query or results', async () => {
    vi.useFakeTimers();
    const h = await mountCanonicalSearchUi(
      { 'a.md': '- [ ] buy milk', 'b.md': '- [ ] walk dog' },
      structuredClone(DEFAULT_SETTINGS),
    );
    const { state, panel } = h;
    const container = h.root;
    const ownerDocument = container.ownerDocument;
    ownerDocument.body.append(container);
    panel['navigation_abyssPrivate'].openSearch();
    vi.runOnlyPendingTimers();
    const input = expectDefined(
      panel['el'].querySelector<HTMLInputElement>('.abyss-search-global'),
    );
    const focus = vi.spyOn(panel['el'], 'focus');
    const router = new PanelShortcutRouter({
      ownerDocument,
      ownerElement: panel['el'],
      localSearchTarget: () => panel.localSearchTarget(),
      isActive: () => true,
      settings: () => DEFAULT_SETTINGS.shortcuts,
      platform: { mod: 'ctrl' },
      actions: panel['navigation_abyssPrivate'],
      registry: new InteractionRegistry(),
      nativeHostBlocks: () => false,
    });

    try {
      expect(ownerDocument.activeElement).toBe(input);
      h.query('milk');
      await vi.advanceTimersByTimeAsync(100);
      await h.completed();
      const resultText = expectDefined(
        panel['el'].querySelector<HTMLElement>('.abyss-center-scroll'),
      ).textContent;

      const escape = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      input.dispatchEvent(escape);

      expect(escape.defaultPrevented).toBe(true);
      expect(state.get('searchQuery')).toBe('milk');
      expect(
        expectDefined(panel['el'].querySelector<HTMLElement>('.abyss-center-scroll')).textContent,
      ).toBe(resultText);
      expect(state.get('mode')).toBe('search');
      expect(panel['el'].ownerDocument.activeElement).toBe(panel['el']);
      expect(focus).toHaveBeenCalledWith({ preventScroll: true });

      const shortcut = new KeyboardEvent('keydown', {
        code: 'KeyP',
        key: 'p',
        bubbles: true,
        cancelable: true,
      });
      panel['el'].dispatchEvent(shortcut);

      expect(shortcut.defaultPrevented).toBe(true);
      expect(state.get('mode')).toBe('projects');
    } finally {
      router.destroy();
      h.dispose();
    }
  });

  it('keeps Search input focus for composing Escape key events', () => {
    const state = new AppState();
    state.set('mode', 'search');
    const panel = makeStaticPanel(state, []);
    const container = freshContainer();
    const ownerDocument = container.ownerDocument;
    ownerDocument.body.append(container);
    panel.mount(container);
    const input = expectDefined(
      panel['el'].querySelector<HTMLInputElement>('.abyss-search-global'),
    );

    try {
      input.focus();
      const composing = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
        isComposing: true,
      });
      input.dispatchEvent(composing);
      expect(composing.defaultPrevented).toBe(false);
      expect(ownerDocument.activeElement).toBe(input);

      const imeSentinel = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(imeSentinel, 'keyCode', { value: 229 });
      input.dispatchEvent(imeSentinel);
      expect(imeSentinel.defaultPrevented).toBe(false);
      expect(ownerDocument.activeElement).toBe(input);
    } finally {
      panel.destroy();
      container.remove();
    }
  });

  it('renders canonical matches without calendar projection or full-list clones', async () => {
    const h = await mountCanonicalSearchUi(
      {
        'persisted.md': '- [ ] forecast boundary needle 🔁 every day 📅 2026-06-01',
        'other.md': '- [ ] walk dog',
      },
      structuredClone(DEFAULT_SETTINGS),
    );
    try {
      const calendar = vi.spyOn(h.index, 'forCalendarProjection').mockImplementation(() => {
        throw new Error('Calendar read');
      });
      vi.spyOn(h.index, 'list').mockImplementation(() => {
        throw new Error('Full task read');
      });
      h.query('needle');
      await vi.advanceTimersByTimeAsync(100);
      await h.completed();
      expect(h.root.querySelectorAll('.abyss-task-card')).toHaveLength(1);
      expect(h.root.querySelector<HTMLElement>('.abyss-task-card')?.dataset['filePath']).toBe(
        'persisted.md',
      );
      expect(calendar).not.toHaveBeenCalled();
    } finally {
      h.dispose();
    }
  });
  it('retains live input and coalesces query and organization refreshes with the owner debounce', async () => {
    const h = await mountCanonicalSearchUi(
      { 'a.md': '- [ ] milk\n- [ ] dog' },
      structuredClone(DEFAULT_SETTINGS),
    );
    try {
      const input = expectDefined(h.root.querySelector<HTMLInputElement>('.abyss-search-global'));
      const open = vi.spyOn(h.search, 'open');
      h.query('m');
      h.query('mil');
      h.query('milk');
      h.panel.refresh();
      h.panel.refresh();
      expect(h.root.dataset['searchPhase']).toBe('pending');
      expect(open).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(100);
      await h.completed();
      expect(open).toHaveBeenCalledTimes(1);
      expect(h.root.querySelector('.abyss-search-global')).toBe(input);
      h.index.installCommittedContent('a.md', '- [ ] milk changed');
      await vi.advanceTimersByTimeAsync(100);
      await h.completed();
      expect(h.root.querySelector('.abyss-search-global')).toBe(input);
      expect(h.root.textContent).toContain('milk changed');
    } finally {
      h.dispose();
    }
  });
  it.each(['mode', 'dispose'] as const)(
    'cancels a queued query on %s replacement',
    async (kind) => {
      const h = await mountCanonicalSearchUi(
        { 'a.md': '- [ ] milk' },
        structuredClone(DEFAULT_SETTINGS),
      );
      const open = vi.spyOn(h.search, 'open');
      h.query('milk');
      if (kind === 'mode') h.state.set('mode', 'tasks');
      else h.panel.destroy();
      await vi.advanceTimersByTimeAsync(100);
      expect(open).not.toHaveBeenCalled();
      expect(h.root.querySelector('.abyss-search-global')).toBeNull();
      h.dispose();
    },
  );
  it.each([
    ['📅 2026-06-25', 'today'],
    ['📅 2026-07-01', 'upcoming'],
    ['', 'inbox'],
  ] as const)('routes canonical activation with %s planning to %s', async (planning, want) => {
    const h = await mountCanonicalSearchUi(
      { 'a.md': `- [ ] buy milk ${planning}` },
      structuredClone(DEFAULT_SETTINGS),
    );
    try {
      h.query('milk');
      await vi.advanceTimersByTimeAsync(100);
      await h.completed();
      expectDefined(h.root.querySelector<HTMLElement>('.abyss-task-card')).click();
      await vi.waitFor(() => {
        expect(h.state.get('mode')).toBe('tasks');
      });
      await vi.advanceTimersByTimeAsync(100);
      await h.completed();
      expect(h.state.get('mode')).toBe('tasks');
      expect(h.state.get('selectedList')).toBe(want);
      expect(h.state.get('taskStack')[0]?.title).toBe('buy milk');
    } finally {
      h.dispose();
    }
  });
});

describe('CenterPanel source note chip', () => {
  fixedToday('2026-06-25');

  function makeSourcePanel(
    tasks: TaskSnapshot[],
    settingsOverrides: Partial<typeof DEFAULT_SETTINGS> = {},
    projectScope = false,
  ): CenterPanel {
    const state = new AppState();
    state.set(
      'selectedList',
      projectScope ? { type: 'project', path: tasks[0]?.source.filePath ?? 'a.md' } : 'today',
    );
    state.set('searchQuery', tasks[0]?.title ?? '');
    const panel = makeStaticPanel(state, tasks, {
      ...DEFAULT_SETTINGS,
      ...settingsOverrides,
    });
    panel.mount(freshContainer());
    return panel;
  }

  it('hides the redundant source in project context even when source display is always', () => {
    const t = task({
      title: 'project task',
      planning: { due: '2026-06-25' },
      source: { filePath: 'Projects/alpha.md' },
    });
    const panel = makeSourcePanel([t], { sourceNoteDisplay: 'always' }, true);
    expect(panel['el'].querySelector('.abyss-task-title')?.textContent).toContain('project task');
    expect(panel['el'].querySelector('.abyss-task-source-note')).toBeNull();
    panel.destroy();
  });

  it('sourceNoteDisplay always → chip shown for daily note task', () => {
    const t = task({
      title: 'daily task',
      planning: { due: '2026-06-25' },
      source: { filePath: 'periodic/daily/2026-06-25.md' },
      presentation: {},
    });
    const panel = makeSourcePanel([t], { sourceNoteDisplay: 'always' });
    expect(panel['el'].querySelector('.abyss-task-source-note')).not.toBeNull();
    panel.destroy();
  });

  it('sourceNoteDisplay never → no chip', () => {
    const t = task({
      title: 'project task',
      tags: ['#work'],
      planning: { due: '2026-06-25' },
      source: { filePath: 'Projects/alpha.md' },
    });
    const panel = makeSourcePanel([t], { sourceNoteDisplay: 'never' });
    expect(panel['el'].querySelector('.abyss-task-source-note')).toBeNull();
    panel.destroy();
  });

  it('sourceNoteDisplay non-default → chip for project note', () => {
    const t = task({
      title: 'project task',
      planning: { due: '2026-06-25' },
      source: { filePath: 'Projects/alpha.md' },
    });
    const panel = makeSourcePanel([t], { sourceNoteDisplay: 'non-default' });
    const chip = panel['el'].querySelector('.abyss-task-source-note');
    expect(chip).not.toBeNull();
    expect(chip?.textContent).toContain('alpha');
    panel.destroy();
  });

  it('sourceNoteDisplay non-default → chip shown for dated note outside taskFilePath', () => {
    const t = task({
      title: 'daily task',
      planning: { due: '2026-06-25' },
      source: { filePath: 'periodic/daily/2026-06-25.md' },
      presentation: {},
    });
    const panel = makeSourcePanel([t], { sourceNoteDisplay: 'non-default' });
    expect(panel['el'].querySelector('.abyss-task-source-note')?.textContent).toContain(
      '2026-06-25',
    );
    panel.destroy();
  });

  it('chip appears before tag in abyss-task-meta-right', () => {
    const t = task({
      title: 'project task',
      tags: ['#work'],
      planning: { due: '2026-06-25' },
      source: {
        filePath: 'Projects/alpha.md',
        originalMarkdown: '- [ ] project task #work',
        originalBlock: '- [ ] project task #work',
      },
    });
    const panel = makeSourcePanel([t], { sourceNoteDisplay: 'always' });
    const meta = panel['el'].querySelector('.abyss-task-meta-right');
    expect(meta).not.toBeNull();
    const children = Array.from(expectDefined(meta).children);
    const noteIdx = children.findIndex((el) => el.classList.contains('abyss-task-source-note'));
    const tagIdx = children.findIndex((el) => el.classList.contains('abyss-task-tag'));
    expect(noteIdx).toBeGreaterThanOrEqual(0);
    expect(tagIdx).toBeGreaterThan(noteIdx);
    panel.destroy();
  });
});

describe('CenterPanel project selection', () => {
  it("sel={type:'project'} filters tasks to that note and titles by basename", async () => {
    const files = {
      'Projects/A.md': '- [ ] task one\n- [ ] task two\n',
      'Other.md': '- [ ] elsewhere\n',
    };
    const seeds = [
      {
        path: 'Projects/A.md',
        items: [
          { task: ' ', parent: -1, line: 0 },
          { task: ' ', parent: -1, line: 1 },
        ],
      },
      { path: 'Other.md', items: [{ task: ' ', parent: -1, line: 0 }] },
    ];
    const { panel, state, index } = await makePanel(files, DEFAULT_SETTINGS, seeds);
    const list = vi.spyOn(index, 'list');
    state.set('selectedList', { type: 'project', path: 'Projects/A.md' });
    const tasks = call<TaskNodeSnapshot[]>(panel, 'getFilteredTasks') as TaskNodeSnapshot[];
    expect(list).toHaveBeenCalledWith({ filePath: 'Projects/A.md' });
    expect(tasks).toHaveLength(2);
    expect(
      tasks.every(
        (item) => item.root.source.filePath === 'Projects/A.md' && item.target.type === 'task',
      ),
    ).toBe(true);
    expect(call<string>(panel, 'getTitle')).toBe('A');
  });

  it("sel={type:'project'} capture appends into the project note", async () => {
    const { panel, state, app } = await makePanel({ 'Projects/A.md': '# Project A\n' });
    state.set('selectedList', { type: 'project', path: 'Projects/A.md' });
    const container = freshContainer();
    panel.mount(container);
    await submitListCapture(container, 'write the brief');
    const content = await readMd(app, 'Projects/A.md');
    expect(content).toContain('- [ ] write the brief');
  });

  it("sel={type:'project'} capture honors the project section-insertion setting", async () => {
    const settings: CalendarSettings = {
      ...DEFAULT_SETTINGS,
      // Project creation uses the project-specific insertion setting, not the global one.
      projects: {
        ...DEFAULT_SETTINGS.projects,
        taskInsertionMode: 'section',
        taskInsertionSection: '## Tasks',
      },
    };
    const { panel, state, app } = await makePanel(
      { 'Projects/A.md': '# Project A\n\n## Tasks\n- [ ] existing\n' },
      settings,
    );
    state.set('selectedList', { type: 'project', path: 'Projects/A.md' });
    fixedToday(TODAY);
    const container = freshContainer();
    panel.mount(container);
    await submitListCapture(container, 'under section');
    const content = await readMd(app, 'Projects/A.md');
    const lines = content.split('\n');
    const sectionIdx = lines.findIndex((l) => l.trim() === '## Tasks');
    expect(lines[sectionIdx + 1]).toBe(`- [ ] under section ➕ ${TODAY}`);
  });
});

describe('CenterPanel projects mode teardown (regression)', () => {
  function stubProjectStore() {
    return {
      list: () => [],
      get: () => undefined,
      activeForLeftPanel: () => [],
      onUpdate: () => () => {},
      onSourceObservation: () => () => {},
      refresh: () => {},
    } as never;
  }
  function stubProjectManager() {
    return { setStatus: async () => {}, create: async () => null } as never;
  }

  async function makeProjectsPanel(options?: {
    readonly settings?: CalendarSettings;
    readonly saveSettings?: () => Promise<void>;
  }): Promise<{
    panel: CenterPanel;
    state: AppState;
    el: HTMLElement;
  }> {
    const app = await createAppWithFiles({ 'Projects/A.md': '---\nstatus: active\n---\n' });
    const settings = options?.settings ?? DEFAULT_SETTINGS;
    const taskApplication = configuredTaskApplication(app, settings);
    await taskApplication.index.initialize();
    const state = new AppState();
    const panel = new CenterPanel({
      state,
      app,
      settings,
      queries: taskApplication.index,
      statusRegistry: taskApplication.statusRegistry,
      onSaveSettings: options?.saveSettings ?? (async () => {}),
      projectStore: stubProjectStore(),
      projectManager: stubProjectManager(),
      tasks: taskApplication.tasks,
    });
    const el = freshContainer();
    panel.mount(el);
    return { panel, state, el };
  }

  function projectCaptureSuccess(): TaskCommandResult {
    return {
      type: 'ok',
      changed: true,
      outcome: {
        type: 'task',
        task: task({ title: 'Captured', source: { filePath: 'Projects/A.md', line: 1 } }),
      },
    };
  }

  async function projectCaptureHarness(
    implementation: TaskCreateSession['execute'] = async () => projectCaptureSuccess(),
  ): Promise<{
    panel: CenterPanel;
    state: AppState;
    container: HTMLElement;
    sessionExecute: ReturnType<typeof vi.fn<TaskCreateSession['execute']>>;
  }> {
    const app = await createAppWithFiles({ 'Projects/A.md': '# Project\n' });
    const state = new AppState();
    state.set('projectsPanel', { view: 'dashboard', path: 'Projects/A.md' });
    const queries = taskQueryApi({
      list: () => [
        task({ title: 'First project task', source: { filePath: 'Projects/A.md', line: 0 } }),
      ],
    });
    const sessionExecute = vi.fn<TaskCreateSession['execute']>(implementation);
    const application: TaskApplicationApi & TaskCaptureApplicationApi = {
      queries,
      planCreate: vi.fn(async () => ({
        preview: () => ({ type: 'unavailable' as const, cause: 'preview-capability' as const }),
        type: 'ready' as const,
        destination: { filePath: 'Projects/A.md', insertion: { type: 'append' as const } },
        execute: sessionExecute,
      })),
      execute: vi.fn(async () => ({
        type: 'invalid' as const,
        issues: [{ code: 'invalid-target' as const }],
      })),
    };
    const project = {
      path: 'Projects/A.md',
      name: 'A',
      frontmatter: {},
      tags: [],
      statusId: expectDefined(DEFAULT_SETTINGS.projects.statuses[0]).id,
      rawStatus: null,
      stats: {
        total: 1,
        done: 0,
        cancelled: 0,
        inProgress: 0,
        tracked: { closedMs: 0, openStartsMs: [] },
      },
    };
    const projectStore = {
      list: () => [project],
      get: () => project,
      activeForLeftPanel: () => [project],
      onUpdate: () => () => {},
      onSourceObservation: () => () => {},
      refresh: () => {},
    } as never;
    const panel = new CenterPanel({
      state,
      app,
      settings: DEFAULT_SETTINGS,
      queries,
      statusRegistry: new StatusRegistry(DEFAULT_SETTINGS.taskStatuses),
      projectStore,
      projectManager: stubProjectManager(),
      tasks: application,
      captureApplication: application,
    });
    const container = freshContainer();
    activeDocument.body.append(container);
    panel.mount(container);
    state.set('mode', 'projects');
    return { panel, state, container, sessionExecute };
  }

  it('mounts the projects panel on a child host, not the shared center element', async () => {
    const { state, el } = await makeProjectsPanel();
    state.set('mode', 'projects');
    // The projects panel class lives on the child host, never on the center el.
    expect(el.classList.contains('abyss-projects-panel')).toBe(false);
    expect(el.querySelector('.abyss-projects-host .abyss-projects-table')).toBeTruthy();
  });

  it('forwards the static settings save callback to project column type actions', async () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.projects.table.columns.push({ id: 'property:Priority', visible: true });
    settings.projects.propertyDefinitions['property:Priority'] = { type: 'text' };
    const saveSettings = vi.fn().mockResolvedValue(undefined);
    const show = vi.spyOn(Menu.prototype, 'showAtMouseEvent');
    const { state, el } = await makeProjectsPanel({ settings, saveSettings });
    state.set('mode', 'projects');
    expectDefined(
      el.querySelector<HTMLElement>(
        '.abyss-project-table-header-cell[data-column-id="property:Priority"]',
      ),
    ).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    const shown = expectDefined(show.mock.instances[show.mock.instances.length - 1]) as Menu;
    const typeMenu = (
      shown as unknown as {
        menuItems__: Array<{ title__: string; submenu: Menu | null }>;
      }
    ).menuItems__.find(({ title__ }) => title__ === 'Property type')?.submenu;
    const numberAction = (
      expectDefined(typeMenu) as unknown as {
        menuItems__: Array<{
          title__: string;
          onClick__: ((event: MouseEvent | KeyboardEvent) => void) | null;
        }>;
      }
    ).menuItems__.find(({ title__ }) => title__ === 'Number')?.onClick__;
    expectDefined(numberAction)(new MouseEvent('click'));
    await flushMicrotasks();

    expect(expectDefined(settings.projects.propertyDefinitions['property:Priority']).type).toBe(
      'number',
    );
    expect(saveSettings).toHaveBeenCalledOnce();
  });

  it('leaving projects mode restores a clean tasks center (no leaked class or DOM)', async () => {
    const { state, el } = await makeProjectsPanel();
    state.set('mode', 'projects');
    // Back to tasks with a tag selection.
    state.set('selectedList', { type: 'tag', tag: '#work' });
    returnToTasksMode(state);
    expect(el.classList.contains('abyss-projects-panel')).toBe(false);
    expect(el.classList.contains('abyss-center--projects')).toBe(false);
    expect(el.querySelector('.abyss-projects-host')).toBeNull();
    // Normal tasks-mode header (title + controls) renders again.
    expect(el.querySelector('.abyss-center-header')).toBeTruthy();
    expect(el.querySelector('.abyss-center-scroll')).toBeTruthy();
  });

  it('leaving projects mode for Calendar removes the project mode class', async () => {
    const { state, el } = await makeProjectsPanel();
    state.set('mode', 'projects');
    expect(el.classList.contains('abyss-center--projects')).toBe(true);

    state.set('mode', 'calendar');

    expect(el.classList.contains('abyss-center--projects')).toBe(false);
    expect(el.classList.contains('abyss-center--calendar')).toBe(true);
  });

  it('restores project trigger on Escape and preserves blur focus semantics', async () => {
    const { panel, container, sessionExecute } = await projectCaptureHarness();
    const next = activeDocument.body.createEl('button', { text: 'Next project control' });
    try {
      const trigger = expectDefined(
        container.querySelector<HTMLButtonElement>('.abyss-add-task-trigger'),
      );
      const escaped = await openListCapture(container);
      escaped.focus();
      pressCaptureKey(escaped, 'Escape');

      expect(trigger.hidden).toBe(false);
      expect(activeDocument.activeElement).toBe(trigger);

      const empty = await openListCapture(container);
      empty.focus();
      next.focus();
      await flushMicrotasks();

      expect(sessionExecute).not.toHaveBeenCalled();
      expect(container.querySelector('.abyss-quick-capture-input')).toBeNull();
      expect(activeDocument.activeElement).toBe(next);

      const blurred = await openListCapture(container);
      setCaptureDraft(blurred, 'project blur task');
      blurred.focus();
      next.focus();
      await flushMicrotasks();

      expect(sessionExecute).toHaveBeenCalledOnce();
      expect(container.querySelector('.abyss-quick-capture-input')).toBeNull();
      expect(activeDocument.activeElement).toBe(next);
    } finally {
      panel.destroy();
      container.remove();
      next.remove();
    }
  });

  it('keeps a failed project Enter open and leaves composing keys to the IME', async () => {
    const failure: TaskCommandResult = {
      type: 'io-error',
      cause: 'repository-error',
      contentState: 'unknown',
    };
    const { panel, container, sessionExecute } = await projectCaptureHarness(async () => failure);
    try {
      const input = await openListCapture(container);
      setCaptureDraft(input, 'project repair draft');
      const composingEnter = new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
        isComposing: true,
      });
      const legacyEscape = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(legacyEscape, 'keyCode', { configurable: true, value: 229 });
      input.dispatchEvent(composingEnter);
      input.dispatchEvent(legacyEscape);
      await flushMicrotasks();

      expect(sessionExecute).not.toHaveBeenCalled();
      expect(container.querySelector('.abyss-quick-capture-input')).toBe(input);
      expect(input.value).toBe('project repair draft');

      pressCaptureKey(input, 'Enter');
      await flushMicrotasks();

      const error = input
        .closest('.abyss-capture-surface')
        ?.querySelector<HTMLElement>('.abyss-capture-error');
      expect(sessionExecute).toHaveBeenCalledOnce();
      expect(container.querySelector('.abyss-quick-capture-input')).toBe(input);
      expect(input.value).toBe('project repair draft');
      expect(error?.hidden).toBe(false);
      expect(input.getAttribute('aria-describedby')).toContain(error?.id);
    } finally {
      panel.destroy();
      container.remove();
    }
  });

  it('opens project inline capture without adding a visual bar row or moving its task scroll', async () => {
    const { panel, container } = await projectCaptureHarness();
    try {
      const scroll = expectDefined(
        container.querySelector<HTMLElement>('.abyss-project-tasks-scroll'),
      );
      const card = expectDefined(scroll.querySelector<HTMLElement>('.abyss-task-card'));
      const bar = expectDefined(container.querySelector<HTMLElement>('.abyss-add-task-bar'));
      scroll.scrollTop = 29;
      const rectForCurrentBar = (): DOMRect => {
        const visibleRows = visibleChildren(bar).length;
        return {
          x: 0,
          y: 51 + visibleRows * 24,
          top: 51 + visibleRows * 24,
          right: 100,
          bottom: 71 + visibleRows * 24,
          left: 0,
          width: 100,
          height: 20,
          toJSON: () => ({}),
        };
      };
      vi.spyOn(card, 'getBoundingClientRect').mockImplementation(rectForCurrentBar);
      const beforeTop = card.getBoundingClientRect().top;

      await openListCapture(container);

      expect(card.getBoundingClientRect().top).toBe(beforeTop);
      expect(visibleChildren(bar)).toHaveLength(1);
      expect(scroll.scrollTop).toBe(29);
    } finally {
      panel.destroy();
      container.remove();
    }
  });

  it('cancels an unfocused dashboard draft across Table and back without blur submission', async () => {
    const { panel, state, container, sessionExecute } = await projectCaptureHarness();
    const execute = vi.spyOn(expectDefined(panel['captureApplication_abyssPrivate']), 'execute');
    try {
      const focus = vi.spyOn(HTMLInputElement.prototype, 'focus').mockImplementation(() => {});
      const draft = await openListCapture(container);
      focus.mockRestore();
      const blur = vi.fn();
      draft.addEventListener('blur', blur);
      // Set a draft on an unfocused input before any event can submit it.
      setCaptureDraft(draft, 'must not return');
      expect(activeDocument.activeElement).not.toBe(draft);
      state.set('projectsPanel', { view: 'table' });
      await flushMicrotasks();
      expect(container.querySelector('.abyss-quick-capture-input')).toBeNull();
      state.set('projectsPanel', { view: 'dashboard', path: 'Projects/A.md' });
      await flushMicrotasks();
      expect(blur).not.toHaveBeenCalled();
      expect(sessionExecute).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
      expect(container.querySelector('.abyss-quick-capture-input')).toBeNull();
      const trigger = expectDefined(
        container.querySelector<HTMLButtonElement>('.abyss-add-task-trigger'),
      );
      expect(trigger.hidden).toBe(false);
      expect(trigger.textContent).toContain('Add task');
    } finally {
      panel.destroy();
      container.remove();
    }
  });

  it('keeps a project-dashboard capture session across success and a full panel rerender', async () => {
    const app = await createAppWithFiles({ 'Projects/A.md': '# Project\n' });
    const state = new AppState();
    state.set('projectsPanel', { view: 'dashboard', path: 'Projects/A.md' });
    const queries = taskQueryApi();
    const sessionExecute = vi.fn<TaskCreateSession['execute']>(async () => ({
      type: 'ok' as const,
      changed: true,
      outcome: {
        type: 'task' as const,
        task: task({ title: 'Captured', source: { filePath: 'Projects/A.md', line: 1 } }),
      },
    }));
    const planCreate = vi.fn(async () => ({
      preview: () => ({ type: 'unavailable' as const, cause: 'preview-capability' as const }),
      type: 'ready' as const,
      destination: { filePath: 'Projects/A.md', insertion: { type: 'append' as const } },
      execute: sessionExecute,
    }));
    const application: TaskApplicationApi & TaskCaptureApplicationApi = {
      queries,
      planCreate,
      execute: vi.fn(async () => ({
        type: 'invalid' as const,
        issues: [{ code: 'invalid-target' as const }],
      })),
    };
    const project = {
      path: 'Projects/A.md',
      name: 'A',
      frontmatter: {},
      tags: [],
      statusId: expectDefined(DEFAULT_SETTINGS.projects.statuses[0]).id,
      rawStatus: null,
      stats: {
        total: 0,
        done: 0,
        cancelled: 0,
        inProgress: 0,
        tracked: { closedMs: 0, openStartsMs: [] },
      },
    };
    const projectStore = {
      list: () => [project],
      get: () => project,
      activeForLeftPanel: () => [project],
      onUpdate: () => () => {},
      onSourceObservation: () => () => {},
      refresh: () => {},
    } as never;
    const panel = new CenterPanel({
      state,
      app,
      settings: DEFAULT_SETTINGS,
      queries,
      statusRegistry: new StatusRegistry(DEFAULT_SETTINGS.taskStatuses),
      projectStore,
      projectManager: stubProjectManager(),
      tasks: application,
      captureApplication: application,
    });
    const container = freshContainer();
    activeDocument.body.append(container);
    panel.mount(container);
    try {
      state.set('mode', 'projects');
      const first = await openListCapture(container);
      const trigger = expectDefined(
        container.querySelector<HTMLButtonElement>('.abyss-add-task-trigger'),
      );
      expect(trigger.isConnected).toBe(true);
      expect(trigger.hidden).toBe(true);
      expect(
        first
          .closest('.abyss-capture-surface')
          ?.classList.contains('abyss-capture-surface--inline'),
      ).toBe(true);
      expect(trigger.parentElement?.querySelectorAll('.abyss-capture-surface')).toHaveLength(1);
      first.focus();
      setCaptureDraft(first, 'first project task');
      pressCaptureKey(first, 'Enter');
      await flushMicrotasks();
      expect(container.querySelector('.abyss-quick-capture-input')).toBe(first);

      state.set('centerFilter', 'force project rerender');
      const remounted = expectDefined(
        container.querySelector<HTMLInputElement>('.abyss-quick-capture-input'),
      );
      expect(remounted).toBe(first);
      expect(activeDocument.activeElement).toBe(remounted);
      setCaptureDraft(remounted, 'second project task');
      pressCaptureKey(remounted, 'Enter');
      await flushMicrotasks();

      expect(planCreate).toHaveBeenCalledOnce();
      expect(planCreate).toHaveBeenCalledWith({
        type: 'explicit',
        destination: {
          filePath: 'Projects/A.md',
          insertion: { type: 'section', heading: '# Tasks', position: 'top' },
        },
      });
      expect(sessionExecute.mock.calls.map(([request]) => request.markdownBody)).toEqual([
        'first project task',
        'second project task',
      ]);
    } finally {
      panel.destroy();
      container.remove();
    }
  });
});

describe('CenterPanel calendar mode — Today/Week/Month switcher', () => {
  async function makeCalendarPanel(): Promise<{
    panel: CenterPanel;
    state: AppState;
    el: HTMLElement;
    app: App;
  }> {
    const { panel, state, app } = await makePanel(
      { 't.md': '- [ ] task 📅 2026-06-15' },
      DEFAULT_SETTINGS,
      [{ path: 't.md', items: [{ task: ' ', parent: -1, line: 0 }] }],
    );
    const el = freshContainer();
    panel.mount(el);
    state.set('mode', 'calendar');
    return { panel, state, el, app };
  }

  it('view switcher shows Day, Week, Month (not Today/Week/Month)', async () => {
    const { el } = await makeCalendarPanel();
    const labels = Array.from(el.querySelectorAll('.abyss-cal-view-btn')).map((b) => b.textContent);
    expect(labels).toEqual(['Day', 'Week', 'Month']);
  });

  it('defaults to Month and mounts MonthGridView', async () => {
    const { el } = await makeCalendarPanel();
    expect(el.querySelector('.abyss-mg-grid')).not.toBeNull();
  });

  it('selects and focuses materialized Month and Week items so keyboard actions start from a click', () => {
    const timed = keyboardSnapshot(TODAY);
    const secondTimed = keyboardSnapshot(TODAY, '11:00', 'second-timed.md', 'second-revision');
    const allDay = task({
      title: 'All day',
      ref: { filePath: 'all-day.md', line: 2, revision: 'all-day-revision' },
      source: { filePath: 'all-day.md', line: 2 },
      planning: { due: TODAY },
    });
    const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
      type: 'invalid',
      issues: [{ code: 'invalid-target' }],
    });
    const h = keyboardPanelHarness([timed, secondTimed, allDay], execute);
    try {
      const monthTimed = expectDefined(h.el.querySelector<HTMLElement>('.abyss-mg-block-dot'));
      monthTimed.click();
      expect(h.state.get('taskStack')).toEqual([timed]);
      expect(h.el.ownerDocument.activeElement).toBe(monthTimed);
      expect(monthTimed.classList.contains('is-selected')).toBe(true);

      const monthAllDay = expectDefined(h.el.querySelector<HTMLElement>('.abyss-mg-plain'));
      monthAllDay.click();
      expect(h.state.get('taskStack')).toEqual([allDay]);
      expect(h.el.ownerDocument.activeElement).toBe(monthAllDay);
      expect(monthAllDay.classList.contains('is-selected')).toBe(true);

      clickCalendarView(h.el, 'Week');
      const weekAllDay = expectDefined(h.el.querySelector<HTMLElement>('.abyss-tg-plain'));
      weekAllDay.click();
      expect(h.state.get('taskStack')).toEqual([allDay]);
      expect(h.el.ownerDocument.activeElement).toBe(weekAllDay);
      expect(weekAllDay.classList.contains('is-selected')).toBe(true);

      const weekTimed = timedBlock(h.el);
      weekTimed.click();
      expect(h.state.get('taskStack')).toEqual([timed]);
      expect(h.el.ownerDocument.activeElement).toBe(weekTimed);
      expect(weekTimed.classList.contains('is-selected')).toBe(true);

      press(weekTimed, 'ArrowDown');
      expect(execute).toHaveBeenCalledOnce();
      expect(execute).toHaveBeenCalledWith(
        {
          type: 'patch',
          target: { type: 'task', ref: timed.ref },
          patch: { time: { type: 'set', value: '09:05' } },
        },
        { onPreparedPatch: expect.any(Function) as unknown },
      );

      press(weekTimed, 'Tab');
      const secondWeekTimed = timedBlock(h.el, secondTimed.source.filePath);
      expect(h.el.ownerDocument.activeElement).toBe(secondWeekTimed);
      expect(h.state.get('taskStack')).toEqual([secondTimed]);
    } finally {
      h.panel.destroy();
      h.el.remove();
    }
  });

  it('paints only the selected materialized recurring node while preserving all of its segments', () => {
    const rootBase = task({
      title: 'Recurring family',
      planning: { due: TODAY },
      ref: { filePath: 'family.md', line: 4, revision: 'family-revision' },
      source: { filePath: 'family.md', line: 4 },
    });
    const first = subtask({
      title: 'First recurring child',
      recurrence: 'every day',
      planning: { due: TODAY, time: localTime('11:00') },
      ref: {
        parent: { type: 'task', ref: rootBase.ref },
        relativeLine: 1,
        originalBlock: '  - [ ] First recurring child',
      },
    });
    const second = subtask({
      title: 'Second recurring child',
      recurrence: 'every day',
      planning: { due: TODAY, time: localTime('13:00') },
      ref: {
        parent: { type: 'task', ref: rootBase.ref },
        relativeLine: 2,
        originalBlock: '  - [ ] Second recurring child',
      },
    });
    const intermediateBase = subtask({
      title: 'Intermediate child',
      ref: {
        parent: { type: 'task', ref: rootBase.ref },
        relativeLine: 3,
        originalBlock: '  - [ ] Intermediate child',
      },
    });
    const grandchild = subtask({
      title: 'Recurring grandchild',
      recurrence: 'every day',
      planning: { due: TODAY, time: localTime('15:00') },
      ref: {
        parent: { type: 'subtask', ref: intermediateBase.ref },
        relativeLine: 1,
        originalBlock: '    - [ ] Recurring grandchild',
      },
    });
    const intermediate = { ...intermediateBase, subtasks: [grandchild] };
    const root = { ...rootBase, subtasks: [first, second, intermediate] };
    const sources = [
      { root, node: root, target: { type: 'task' as const, ref: root.ref } },
      { root, node: first, target: { type: 'subtask' as const, ref: first.ref } },
      { root, node: second, target: { type: 'subtask' as const, ref: second.ref } },
      { root, node: grandchild, target: { type: 'subtask' as const, ref: grandchild.ref } },
    ];
    const queries = taskQueryApi({
      list: () => [root],
      forCalendarProjection: () => ({ materialized: sources, recurringSources: [] }),
    });
    const state = new AppState();
    const panel = new CenterPanel({
      state,
      app: {} as App,
      settings: DEFAULT_SETTINGS,
      queries,
      statusRegistry: new StatusRegistry(DEFAULT_SETTINGS.taskStatuses),
      projectStore: null,
      projectManager: null,
      tasks: {
        queries,
        execute: vi.fn().mockResolvedValue({
          type: 'invalid',
          issues: [{ code: 'invalid-target' }],
        }),
      },
    });
    const el = freshContainer();
    panel.mount(el);
    setCalendarDate(panel, moment(TODAY));
    state.set('mode', 'calendar');

    const item = (title: string): HTMLElement =>
      expectDefined(
        Array.from(el.querySelectorAll<HTMLElement>('.abyss-calendar-item')).find((candidate) =>
          candidate.textContent.includes(title),
        ),
      );
    const selectedTitles = (): string[] =>
      Array.from(el.querySelectorAll<HTMLElement>('.abyss-calendar-item.is-selected')).map(
        (candidate) => candidate.textContent,
      );

    item(first.title).click();
    expect(state.get('taskStack')).toEqual([root, first]);
    expect(selectedTitles()).toEqual([expect.stringContaining(first.title)]);

    item(second.title).click();
    expect(state.get('taskStack')).toEqual([root, second]);
    expect(selectedTitles()).toEqual([expect.stringContaining(second.title)]);

    item(grandchild.title).click();
    expect(state.get('taskStack')).toEqual([root, intermediate, grandchild]);
    expect(selectedTitles()).toEqual([expect.stringContaining(grandchild.title)]);

    item(root.title).click();
    expect(state.get('taskStack')).toEqual([root]);
    expect(selectedTitles()).toEqual([expect.stringContaining(root.title)]);

    clickCalendarView(el, 'Week');
    item(first.title).click();
    expect(state.get('taskStack')).toEqual([root, first]);
    expect(selectedTitles()).toEqual([expect.stringContaining(first.title)]);

    item(grandchild.title).click();
    expect(state.get('taskStack')).toEqual([root, intermediate, grandchild]);
    expect(selectedTitles()).toEqual([expect.stringContaining(grandchild.title)]);

    panel.destroy();
  });

  it('updates the displayed alias on a retained card and filters by the original spelling', () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.tagGroups = [
      {
        id: 'work',
        name: 'Work',
        mode: 'prefix',
        prefix: 'work',
        color: '#ff0000',
        tagOverrides: { '#work/client': { displayName: 'Partner' } },
      },
    ];
    const state = new AppState();
    state.set('selectedList', 'today');
    const panel = makeStaticPanel(
      state,
      [task({ tags: ['#Work/client'], planning: { due: TODAY } })],
      settings,
    );
    const el = freshContainer();
    try {
      panel.mount(el);
      const card = expectDefined(el.querySelector<HTMLElement>('.abyss-task-card'));
      const chip = () => expectDefined(card.querySelector<HTMLElement>('.abyss-task-tag'));
      expect(chip().textContent).toBe('Partner');
      expect(chip().title).toBe('#Work/client');
      expect(chip().style.getPropertyValue('--abyss-tag-color')).toBe('#ff0000');
      expectDefined(settings.tagGroups[0]).tagOverrides = {
        '#work/client': { displayName: 'Customer', color: '#00ff00' },
      };
      panel.refresh();
      expect(el.querySelector('.abyss-task-card')).toBe(card);
      expect(chip().textContent).toBe('Customer');
      expect(chip().style.getPropertyValue('--abyss-tag-color')).toBe('#00ff00');
      chip().click();
      expect(state.get('centerListViewState').filters).toContainEqual({
        type: 'tag',
        value: '#Work/client',
      });
    } finally {
      panel.destroy();
    }
  });

  it('derives tag colors once per dense task-card render and preserves promoted group color', () => {
    const tasks = Array.from({ length: 128 }, (_, index) =>
      task({
        title: `Dense task ${index}`,
        ref: { filePath: 'dense.md', line: index, revision: `dense-${index}` },
        source: { filePath: 'dense.md', line: index },
        planning: { due: TODAY },
        tags: ['#work/client', `#row-${index}`],
      }),
    );
    const settings: CalendarSettings = {
      ...DEFAULT_SETTINGS,
      tagGroups: [
        {
          id: discoveredPrefixGroupId('work'),
          name: 'Focused work',
          color: '#ff0000',
          mode: 'prefix',
          prefix: 'work',
        },
      ],
    };
    const queries = queryApiForSnapshots(() => tasks);
    const listNodes = vi.fn(queries.listNodes.bind(queries));
    queries.listNodes = listNodes;
    // Match the production compact tag port; count population and color reads independently.
    const observedTags = vi.fn(() => tasks.flatMap((task) => task.tags));
    queries.observedTags = observedTags;
    const state = new AppState();
    state.set('selectedList', 'today');
    const panel = new CenterPanel({
      state,
      app: {} as App,
      settings,
      queries,
      statusRegistry: new StatusRegistry(settings.taskStatuses),
      projectStore: null,
      projectManager: null,
      tasks: {
        queries,
        execute: vi.fn().mockResolvedValue({
          type: 'invalid',
          issues: [{ code: 'invalid-target' }],
        }),
      },
    });
    const el = freshContainer();

    panel.mount(el);

    expect(el.querySelectorAll('.abyss-task-card').length).toBeLessThanOrEqual(100);
    expect(listNodes).toHaveBeenCalledTimes(1);
    expect(observedTags).toHaveBeenCalledTimes(1);
    const firstTag = expectDefined(el.querySelector<HTMLElement>('.abyss-task-tag'));
    expect(firstTag.textContent).toBe('#work/client');
    expect(firstTag.classList.contains('abyss-task-tag--colored')).toBe(true);
    expect(firstTag.style.getPropertyValue('--abyss-tag-color')).toBe('#ff0000');

    panel.destroy();
  });

  it('uses one fresh tag-catalog snapshot for every single and bulk picker opening', () => {
    const tasks = Array.from({ length: 32 }, (_, index) =>
      task({
        title: `Picker task ${index}`,
        ref: { filePath: 'picker.md', line: index, revision: `picker-${index}` },
        source: { filePath: 'picker.md', line: index },
        tags: ['#work/client', `#choice-${index}`],
      }),
    );
    const settings: CalendarSettings = {
      ...DEFAULT_SETTINGS,
      tagGroups: [
        {
          id: discoveredPrefixGroupId('work'),
          name: 'Focused work',
          color: '#ff0000',
          mode: 'prefix',
          prefix: 'work',
          tagOverrides: { '#work/client': { displayName: 'Partner' } },
        },
      ],
    };
    const queries = queryApiForSnapshots(() => tasks);
    const listNodes = vi.fn(queries.listNodes.bind(queries));
    queries.listNodes = listNodes;
    const panel = new CenterPanel({
      state: new AppState(),
      app: {} as App,
      settings,
      queries,
      statusRegistry: new StatusRegistry(settings.taskStatuses),
      projectStore: null,
      projectManager: null,
      tasks: {
        queries,
        execute: vi.fn().mockResolvedValue({
          type: 'invalid',
          issues: [{ code: 'invalid-target' }],
        }),
      },
    });
    const open = vi.spyOn(Modal.prototype, 'open').mockImplementation(function (this: Modal) {
      const opening = this.onOpen();
      if (opening instanceof Promise) throw new Error('Expected synchronous tag picker open');
      expect(this.contentEl.querySelector('[data-tag="#work/client"]')?.textContent).toContain(
        'Partner',
      );
    });

    const originalAddItem = methodOf(Menu.prototype, 'addItem');
    const addItem = vi.spyOn(Menu.prototype, 'addItem').mockImplementation(function (
      this: Menu,
      callback,
    ) {
      return originalAddItem.call(this, (item) => {
        (item as unknown as { dom: HTMLElement }).dom = createDiv();
        callback(item);
      });
    });
    try {
      const card = createDiv();
      const singleMenu = panel['taskMenus_abyssPrivate'].createTaskContextMenu(
        card,
        expectDefined(tasks[0]),
      );
      const clickSetTag = (menu: Menu): void => {
        const items = (
          menu as unknown as {
            menuItems__: Array<{
              title__: string;
              onClick__: ((event: MouseEvent) => unknown) | null;
            }>;
          }
        ).menuItems__;
        expectDefined(items.find((item) => item.title__ === 'Set tag…')?.onClick__)(
          new MouseEvent('click'),
        );
      };
      clickSetTag(singleMenu);
      expect(listNodes).toHaveBeenCalledTimes(1);

      listNodes.mockClear();
      const shown = vi.spyOn(Menu.prototype, 'showAtMouseEvent').mockImplementation(function (
        this: Menu,
      ) {
        return this;
      });
      panel['taskMenus_abyssPrivate'].showBulkContextMenu(new MouseEvent('contextmenu'), card, {
        signal: new AbortController().signal,
        summaries: tasks.slice(0, 2),
        resolve: async () =>
          tasks.slice(0, 2).map((root) => ({
            task: rootTaskNodeSnapshot(root),
            completion: { kind: 'allowed' as const },
          })),
      });
      clickSetTag(expectDefined(shown.mock.instances[0]) as Menu);
      shown.mockRestore();
      expect(listNodes).toHaveBeenCalledTimes(1);
    } finally {
      addItem.mockRestore();
      open.mockRestore();
      panel.destroy();
    }
  });

  it('keeps forecast timing controls separate from task selection and native drag', () => {
    const root = task({
      title: 'Repeat source',
      recurrence: 'every day',
      planning: { due: '2026-07-31', time: '09:00', duration: 60 },
    });
    const source = {
      root,
      target: { type: 'task' as const, ref: root.ref },
      node: root,
    };
    const spanRoot = task({
      title: 'Span repeat',
      recurrence: 'every day',
      planning: { start: '2026-07-30', due: '2026-07-31' },
    });
    const spanSource = {
      root: spanRoot,
      target: { type: 'task' as const, ref: spanRoot.ref },
      node: spanRoot,
    };
    const queries = taskQueryApi({
      list: () => [root, spanRoot],
      forCalendarProjection: () => ({
        materialized: [],
        recurringSources: [source, spanSource],
      }),
    });
    const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
      type: 'invalid',
      issues: [{ code: 'invalid-target' }],
    });
    const state = new AppState();
    const panel = new CenterPanel({
      state,
      app: {
        scope: new Scope(),
        keymap: { pushScope: vi.fn(), popScope: vi.fn() },
      } as unknown as App,
      settings: DEFAULT_SETTINGS,
      queries,
      statusRegistry: new StatusRegistry(DEFAULT_SETTINGS.taskStatuses),
      projectStore: null,
      projectManager: null,
      tasks: { queries, execute },
    });
    const el = freshContainer();
    panel.mount(el);
    setCalendarDate(panel, moment('2026-08-09'));

    state.set('mode', 'calendar');

    const forecastBadge = expectDefined(
      el.querySelector<HTMLElement>("[data-recurrence-forecast='true']"),
    );
    const item = expectDefined(forecastBadge.parentElement);
    expect(item.getAttribute('draggable')).toBeNull();
    expect(item.querySelector('.abyss-task-parent-btn')).toBeNull();
    item.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(state.get('taskStack')).toEqual([]);
    item.dispatchEvent(new MouseEvent('dragstart', { bubbles: true }));
    expect(state.get('draggingTaskNode')).toBeNull();
    item
      .querySelector<HTMLElement>('.abyss-status-marker')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(execute).not.toHaveBeenCalled();

    clickCalendarView(el, 'Day');
    expect(calendarDateOf(panel).format('YYYY-MM-DD')).toBe('2026-08-01');
    const timedForecastBadge = expectDefined(
      el.querySelector<HTMLElement>(".abyss-tg-block [data-recurrence-forecast='true']"),
    );
    const timedBlock = expectDefined(timedForecastBadge.closest<HTMLElement>('.abyss-tg-block'));
    expect(timedBlock.querySelector('.abyss-status-marker')).toBeNull();
    expect(timedBlock.querySelector('.abyss-task-parent-btn')).toBeNull();
    expect(timedBlock.getAttribute('tabindex')).toBe('-1');
    expect(timedBlock.querySelectorAll('.abyss-tg-resize-handle')).toHaveLength(2);
    expect(timedBlock.querySelector('.abyss-tg-span-edge')).toBeNull();
    timedBlock.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(state.get('taskStack')).toEqual([]);
    timedBlock.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(execute).not.toHaveBeenCalled();
    const spanBadge = expectDefined(
      el.querySelector<HTMLElement>(".abyss-tg-body [data-recurrence-forecast='true']"),
    );
    const spanBody = expectDefined(spanBadge.closest<HTMLElement>('.abyss-tg-body'));
    expect(spanBody.getAttribute('draggable')).toBeNull();
    expect(spanBody.querySelector('.abyss-task-parent-btn')).toBeNull();
    expect(spanBody.querySelector('[data-resize-edge]')).toBeNull();
    spanBody.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(state.get('taskStack')).toEqual([]);
    for (const source of [timedBlock, spanBody]) {
      source.dispatchEvent(new MouseEvent('dragstart', { bubbles: true }));
      expect(state.get('draggingTaskNode')).toBeNull();
    }
    panel.destroy();
  });

  it('anchors the forecast recurrence editor to the occurrence and returns focus to it', () => {
    const { panel, el, item } = forecastPanelFixture();
    try {
      vi.spyOn(item, 'getBoundingClientRect').mockReturnValue(new DOMRect(120, 200, 80, 20));
      item.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      expectDefined(
        activeDocument.querySelector<HTMLButtonElement>('.abyss-forecast-context-menu-edit-repeat'),
      ).click();

      const popover = expectDefined(
        activeDocument.querySelector<HTMLElement>('.abyss-recurrence-popover'),
      );
      // AnchoredRecurrenceEditorController: left = clamp(anchor.left, 8, innerWidth - width - 8),
      // top = anchor.bottom + 4 when it fits below (jsdom: 1024x768 viewport, fallback width 352).
      expect(popover.style.left).toBe('120px');
      expect(popover.style.top).toBe('224px');

      expectDefined(popover.querySelector<HTMLElement>('.abyss-recurrence-editor')).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      expect(activeDocument.querySelector('.abyss-recurrence-popover')).toBeNull();
      expect(activeDocument.activeElement).toBe(item);
    } finally {
      panel.destroy();
      el.remove();
    }
  });

  it('dismisses the anchored forecast editor before opening the forecast modal from its occurrence', () => {
    const { panel, el, item } = forecastPanelFixture();
    try {
      item.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      expectDefined(
        activeDocument.querySelector<HTMLButtonElement>('.abyss-forecast-context-menu-edit-repeat'),
      ).click();
      expect(activeDocument.querySelector('.abyss-recurrence-popover')).not.toBeNull();

      item.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

      expect(activeDocument.querySelector('.abyss-recurrence-popover')).toBeNull();
      expect(
        activeDocument.querySelector('.abyss-modal .abyss-forecast-source-context')?.textContent,
      ).toBe('Forecast for 2026-08-09');
    } finally {
      panel.destroy();
      el.remove();
    }
  });

  it('keeps a projected forecast non-draggable when rendered through the shared center card', () => {
    const root = task({
      title: 'Forecast',
      recurrence: 'every day',
      planning: { due: '2026-08-08' },
    });
    const source = { root, node: root, target: { type: 'task' as const, ref: root.ref } };
    const projected = projectCalendarOccurrences(
      { materialized: [], recurringSources: [source] },
      { from: localDate('2026-08-09'), to: localDate('2026-08-09') },
      { removeScheduledDate: false },
    );
    const forecast = taskSnapshotForCalendarOccurrence(expectDefined(projected.occurrences[0]));
    const state = new AppState();
    state.set('selectedList', { type: 'project', path: root.ref.filePath });
    const panel = makeStaticPanel(state, [forecast]);
    const el = freshContainer();
    panel.mount(el);
    const card = expectDefined(el.querySelector<HTMLElement>('.abyss-task-card'));
    expect(card.getAttribute('draggable')).toBeNull();
    card.dispatchEvent(new MouseEvent('dragstart', { bubbles: true }));
    expect(state.get('draggingTaskNode')).toBeNull();
    panel.destroy();
  });

  it('routes a materialized nested recurrence owner through its subtask target', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-09T12:00:00Z'));
    const baseRoot = task({ title: 'Root' });
    const child = {
      ref: {
        parent: { type: 'task' as const, ref: baseRoot.ref },
        relativeLine: 1,
        originalBlock: '  - [ ] Nested repeat 🔁 every day 📅 2026-08-09',
      },
      title: 'Nested repeat',
      markdownTitle: 'Nested repeat',
      status: 'open' as const,
      statusSymbol: ' ',
      priority: 'D' as const,
      planning: { due: '2026-08-09' as LocalDate, time: localTime('09:00') },
      tags: [],
      dependsOn: [],
      recurrence: 'every day',
      onCompletion: 'keep' as const,
      onCompletionExplicit: false,
      subtasks: [],
      comments: [],
      timeEntries: [],
    };
    const root = { ...baseRoot, subtasks: [child] };
    const source = {
      root,
      target: { type: 'subtask' as const, ref: child.ref },
      node: child,
    };
    const queries = taskQueryApi({
      list: () => [root],
      forCalendarProjection: () => ({ materialized: [source], recurringSources: [] }),
    });
    const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
      type: 'invalid',
      issues: [{ code: 'invalid-target' }],
    });
    const state = new AppState();
    const panel = new CenterPanel({
      state,
      app: {
        scope: new Scope(),
        keymap: { pushScope: vi.fn(), popScope: vi.fn() },
      } as unknown as App,
      settings: DEFAULT_SETTINGS,
      queries,
      statusRegistry: new StatusRegistry(DEFAULT_SETTINGS.taskStatuses),
      projectStore: null,
      projectManager: null,
      tasks: { queries, execute },
    });
    const el = freshContainer();
    panel.mount(el);
    setCalendarDate(panel, moment('2026-08-09'));
    state.set('mode', 'calendar');

    const item = el.querySelector<HTMLElement>('.abyss-mg-block-dot');
    expect(item).not.toBeNull();
    expect(item?.getAttribute('draggable')).toBe('true');
    item?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(document.querySelector('.abyss-modal .abyss-right-title')?.textContent).toBe(
      'Nested repeat',
    );
    panel['taskModal_abyssPrivate']?.close();
    const marker = item?.querySelector<HTMLElement>('.abyss-status-marker');
    marker?.click();

    expect(execute).toHaveBeenCalledWith({
      type: 'toggle-completion',
      target: source.target,
    });

    clickCalendarView(el, 'Day');
    const timedBlock = expectDefined(el.querySelector<HTMLElement>('.abyss-tg-block'));
    expect(timedBlock.getAttribute('tabindex')).toBe('0');
    timedBlock.click();
    expect(state.get('taskStack')).toEqual([root, child]);
    expect(timedBlock.querySelector('[data-resize-edge="duration"]')).not.toBeNull();
  });

  it('keeps direct RightPanel and modal completion on the same exact application target seam', async () => {
    const app = await createAppWithFiles({
      'repeat.md': '- [ ] Shared surface repeat 🔁 every day 📅 2026-08-09\n',
    });
    const recurring = task({
      title: 'Shared surface repeat',
      recurrence: 'every day',
      planning: { due: '2026-08-09' },
      ref: { filePath: 'repeat.md', line: 0, revision: 'exact-shared-surface-ref' },
      source: {
        filePath: 'repeat.md',
        line: 0,
        originalMarkdown: '- [ ] Shared surface repeat 🔁 every day 📅 2026-08-09',
        originalBlock: '- [ ] Shared surface repeat 🔁 every day 📅 2026-08-09',
      },
    });
    const queries = taskQueryApi({
      list: () => [recurring],
      resolve: () => ({ type: 'exact', task: recurring, basis: { observed: recurring } }),
    });
    const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
      type: 'ok',
      changed: false,
      outcome: { type: 'task', task: recurring },
    });
    const application: TaskApplicationApi = { queries, execute };
    const registry = new StatusRegistry(DEFAULT_SETTINGS.taskStatuses);
    const state = new AppState();
    const panel = new RightPanel({
      state,
      app,
      statusRegistry: registry,
      settings: DEFAULT_SETTINGS,
      tasks: application,
    });
    const panelHost = freshContainer();
    panel.mount(panelHost);
    state.set('taskStack', [recurring]);

    const modal = new TaskModal({
      app,
      statusRegistry: registry,
      settings: DEFAULT_SETTINGS,
      queries,
      tasks: application,
    });
    try {
      panelHost
        .querySelector<HTMLElement>('.abyss-inspector-status .abyss-status-marker')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await flushMicrotasks();

      modal.open(recurring);
      activeDocument
        .querySelector<HTMLElement>('.abyss-modal .abyss-inspector-status .abyss-status-marker')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await flushMicrotasks();

      expect(execute.mock.calls.map(([command]) => command)).toEqual([
        {
          type: 'toggle-completion',
          target: { type: 'task', ref: recurring.ref },
        },
        {
          type: 'toggle-completion',
          target: { type: 'task', ref: recurring.ref },
        },
      ]);
    } finally {
      modal.close();
      panel.destroy();
    }
  });

  it('clicking Today switches to TodayView', async () => {
    const { el } = await makeCalendarPanel();
    (
      Array.from(el.querySelectorAll('.abyss-cal-view-btn')).find(
        (b) => b.textContent === 'Day',
      ) as HTMLElement
    ).click();
    expect(el.querySelector('.abyss-tg-root')).not.toBeNull();
  });

  it('clicking a Month day cell drills into Day (Today) view for that specific date', async () => {
    const { el } = await makeCalendarPanel();
    const cell = el.querySelector(
      '.abyss-mg-cell:not(.is-outside-month)[data-mg-date]',
    ) as HTMLElement;
    const date = expectDefined(cell.getAttribute('data-mg-date'));
    cell.click();
    // A single day column for the clicked date — not a 7-column week — confirms Today, not Week.
    const columns = el.querySelectorAll('.abyss-tg-day-column');
    expect(columns).toHaveLength(1);
    expect(columns[0]?.getAttribute('data-tg-date')).toBe(date);
  });

  it('clicking a Week header cell drills into Day (Today) view for that specific date', async () => {
    const { el } = await makeCalendarPanel();
    (
      Array.from(el.querySelectorAll('.abyss-cal-view-btn')).find(
        (b) => b.textContent === 'Week',
      ) as HTMLElement
    ).click();
    const headerCells = Array.from(el.querySelectorAll('.abyss-tg-header-cell'));
    expect(headerCells.length).toBeGreaterThan(1); // sanity: still in Week (multi-column)
    const dayColumnsBefore = Array.from(el.querySelectorAll('.abyss-tg-day-column'));
    const targetDate = dayColumnsBefore[2]?.getAttribute('data-tg-date');
    (headerCells[2] as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const columns = el.querySelectorAll('.abyss-tg-day-column');
    expect(columns).toHaveLength(1);
    expect(columns[0]?.getAttribute('data-tg-date')).toBe(targetDate);
  });

  it('clicking inside the all-day band in Week view does not drill into Today (separate row from the header)', async () => {
    const { el } = await makeCalendarPanel();
    (
      Array.from(el.querySelectorAll('.abyss-cal-view-btn')).find(
        (b) => b.textContent === 'Week',
      ) as HTMLElement
    ).click();
    const alldayCell = el.querySelector('.abyss-tg-allday-cell') as HTMLElement;
    alldayCell.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(el.querySelectorAll('.abyss-tg-day-column')).toHaveLength(7);
  });

  it('no 🎨 style-cycle button is rendered in the new calendar toolbar', async () => {
    const { el } = await makeCalendarPanel();
    expect(el.querySelector('.abyss-cal-style-btn')).toBeNull();
  });

  it.each([
    ['month', '.abyss-cal-nav-month', '.abyss-month-picker', '.abyss-month-picker-btn'],
    ['year', '.abyss-cal-nav-year', '.abyss-year-picker', '.abyss-year-picker-btn'],
  ] as const)(
    '%s picker removes its document listeners after selection, toggle-close, and destroy',
    async (_kind, anchorSelector, pickerSelector, optionSelector) => {
      const addSpy = vi.spyOn(activeDocument, 'addEventListener');
      const removeSpy = vi.spyOn(activeDocument, 'removeEventListener');
      const openHarness = async () => {
        const harness = await makeCalendarPanel();
        activeDocument.body.append(harness.el);
        addSpy.mockClear();
        removeSpy.mockClear();
        const anchor = expectDefined(harness.el.querySelector<HTMLElement>(anchorSelector));
        anchor.click();
        expect(anchor.getAttribute('aria-expanded')).toBe('true');
        const picker = expectDefined(harness.el.querySelector<HTMLElement>(pickerSelector));
        // The picker floats from the panel's mount container (the center pane in PanelView),
        // outside the scrolling toolbar strip.
        expect(picker.parentElement).toBe(harness.el);
        expect(addSpy.mock.calls.some(([type]) => type === 'pointerdown')).toBe(true);
        return { ...harness, anchor };
      };
      const allRemoved = (): boolean =>
        addSpy.mock.calls.every(([type, listener, options]) =>
          removeSpy.mock.calls.some(
            ([removedType, removedListener, removedOptions]) =>
              removedType === type &&
              removedListener === listener &&
              (removedOptions ?? false) === (options ?? false),
          ),
        );

      try {
        const selected = await openHarness();
        expectDefined(
          selected.el.querySelector<HTMLElement>(`${pickerSelector} ${optionSelector}`),
        ).click();
        expect(selected.el.querySelector(pickerSelector)).toBeNull();
        expect(selected.anchor.getAttribute('aria-expanded')).toBe('false');
        expect(allRemoved()).toBe(true);
        selected.panel.destroy();
        selected.el.remove();

        const toggled = await openHarness();
        toggled.anchor.click();
        expect(toggled.el.querySelector(pickerSelector)).toBeNull();
        expect(toggled.anchor.getAttribute('aria-expanded')).toBe('false');
        expect(allRemoved()).toBe(true);
        toggled.panel.destroy();
        toggled.el.remove();

        const destroyed = await openHarness();
        destroyed.panel.destroy();
        expect(destroyed.anchor.getAttribute('aria-expanded')).toBe('false');
        expect(allRemoved()).toBe(true);
        destroyed.el.remove();
      } finally {
        addSpy.mockRestore();
        removeSpy.mockRestore();
      }
    },
  );

  it.each([
    ['month', '.abyss-cal-nav-month', '.abyss-month-picker'],
    ['year', '.abyss-cal-nav-year', '.abyss-year-picker'],
  ] as const)(
    '%s picker closes on a pointer press outside without moving focus to the anchor',
    async (_kind, anchorSelector, pickerSelector) => {
      const { panel, el } = await makeCalendarPanel();
      activeDocument.body.append(el);
      try {
        const anchor = expectDefined(el.querySelector<HTMLElement>(anchorSelector));
        anchor.click();
        expect(el.querySelector(pickerSelector)).not.toBeNull();

        anchor.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        expect(
          el.querySelector(pickerSelector),
          'a press on the anchor is not outside',
        ).not.toBeNull();

        const outside = expectDefined(el.querySelector<HTMLElement>('.abyss-cal-body'));
        outside.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        expect(el.querySelector(pickerSelector)).toBeNull();
        expect(anchor.getAttribute('aria-expanded')).toBe('false');
        expect(activeDocument.activeElement).not.toBe(anchor);
      } finally {
        panel.destroy();
        el.remove();
      }
    },
  );

  it.each([
    ['month', '.abyss-cal-nav-month', '.abyss-month-picker', '.abyss-month-picker-btn'],
    ['year', '.abyss-cal-nav-year', '.abyss-year-picker', '.abyss-year-picker-btn'],
  ] as const)(
    '%s picker owns initial focus and Escape dismissal',
    async (_kind, anchorSelector, pickerSelector, optionSelector) => {
      const documentKeydown = vi.fn();
      activeDocument.addEventListener('keydown', documentKeydown);
      let panel: CenterPanel | undefined;
      let el: HTMLElement | undefined;
      try {
        ({ panel, el } = await makeCalendarPanel());
        activeDocument.body.append(el);
        const anchor = expectDefined(el.querySelector<HTMLElement>(anchorSelector));
        expect(anchor.getAttribute('aria-haspopup')).toBe('dialog');
        expect(anchor.getAttribute('aria-expanded')).toBe('false');
        anchor.focus();
        anchor.click();
        expect(anchor.getAttribute('aria-expanded')).toBe('true');

        const picker = expectDefined(el.querySelector<HTMLElement>(pickerSelector));
        const selected = expectDefined(
          picker.querySelector<HTMLElement>(`${optionSelector}.is-active`),
        );
        expect(selected).not.toBeNull();
        expect(picker.getAttribute('role')).toBe('dialog');
        expect(picker.getAttribute('aria-modal')).toBe('false');
        expect(picker.getAttribute('aria-label')).toBe(`Select ${_kind}`);
        expect(selected.getAttribute('aria-pressed')).toBe('true');
        expect(
          Array.from(picker.querySelectorAll<HTMLElement>(optionSelector))
            .filter((option) => option !== selected)
            .every((option) => option.getAttribute('aria-pressed') === 'false'),
        ).toBe(true);
        expect(picker.contains(activeDocument.activeElement)).toBe(true);
        expect(activeDocument.activeElement).toBe(selected);

        const escape = new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        });
        selected.dispatchEvent(escape);

        expect(escape.defaultPrevented).toBe(true);
        expect(documentKeydown).not.toHaveBeenCalled();
        expect(el.querySelector(pickerSelector)).toBeNull();
        expect(anchor.getAttribute('aria-expanded')).toBe('false');
        expect(activeDocument.activeElement).toBe(anchor);

        anchor.click();
        const reopenedPicker = expectDefined(el.querySelector<HTMLElement>(pickerSelector));
        const reopenedSelected = expectDefined(
          reopenedPicker.querySelector<HTMLElement>(`${optionSelector}.is-active`),
        );
        expect(activeDocument.activeElement).toBe(reopenedSelected);
        reopenedSelected.click();
        expect(el.querySelector(pickerSelector)).toBeNull();
        expect(anchor.getAttribute('aria-expanded')).toBe('false');
        expect(activeDocument.activeElement).toBe(anchor);
      } finally {
        panel?.destroy();
        el?.remove();
        activeDocument.removeEventListener('keydown', documentKeydown);
      }
    },
  );

  it('right-clicking a Month-view checkbox opens the status/priority popover instead of the task-edit modal, and picking a priority mutates the file through the task API', async () => {
    // The task must fall on a currently-visible day of the default (today's) month, so it's
    // anchored to TODAY rather than makeCalendarPanel's fixed June 2026 seed task.
    const { panel, state, app } = await makePanel(
      { 't.md': `- [ ] task 📅 ${TODAY}` },
      DEFAULT_SETTINGS,
      [{ path: 't.md', items: [{ task: ' ', parent: -1, line: 0 }] }],
    );
    const el = freshContainer();
    panel.mount(el);
    state.set('mode', 'calendar');
    const marker = el.querySelector(
      '.abyss-mg-plain .abyss-status-marker, .abyss-mg-deadline-marker .abyss-status-marker',
    ) as HTMLElement;
    expect(marker).not.toBeNull();

    // Right-click the checkbox: opens the popover, not the TaskModal (no modal container appended).
    marker.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    const popover = document.querySelector('.abyss-status-popover');
    expect(popover).not.toBeNull();
    expect(document.querySelector('.modal')).toBeNull();

    const flagBtn = expectDefined(popover).querySelector(
      '.abyss-status-popover-flag[data-abyss-priority="A"]',
    ) as HTMLElement;
    expect(flagBtn).not.toBeNull();
    flagBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushMicrotasks();

    const content = await readMd(app, 't.md');
    expect(content).toContain('🔺');
  });
});

async function makeReactiveCalendarPanel(): Promise<{
  panel: CenterPanel;
  state: AppState;
  index: TaskQueryApi;
  tasks: TaskApplicationApi;
  el: HTMLElement;
  app: App;
}> {
  const { panel, state, index, tasks, app } = await makePanel(
    { 't.md': `- [ ] task 📅 ${TODAY}` },
    DEFAULT_SETTINGS,
    [{ path: 't.md', items: [{ task: ' ', parent: -1, line: 0 }] }],
  );
  const el = freshContainer();
  panel.mount(el);
  state.set('mode', 'calendar');
  return { panel, state, index, tasks, el, app };
}

describe('CenterPanel calendar mode — scroll-to-now dedup (Task 27)', () => {
  function lastShouldScrollToNow(spy: { mock: { calls: unknown[][] } }): unknown {
    const calls = spy.mock.calls;
    const lastCall = calls[calls.length - 1];
    return lastCall?.[3];
  }

  it('switching into Week view for the first time scrolls (shouldScrollToNow=true)', async () => {
    const renderSpy = vi.spyOn(WeekTimeGridView.prototype, 'render');
    const { el } = await makeReactiveCalendarPanel();
    clickCalendarView(el, 'Week');
    expect(lastShouldScrollToNow(renderSpy)).toBe(true);
    renderSpy.mockRestore();
  });

  it('a reactive task-index update patches the same view/date without rendering or scrolling again', async () => {
    const renderSpy = vi.spyOn(WeekTimeGridView.prototype, 'render');
    const patchSpy = vi.spyOn(WeekTimeGridView.prototype, 'patch');
    const { el, index, tasks } = await makeReactiveCalendarPanel();
    clickCalendarView(el, 'Week');
    expect(lastShouldScrollToNow(renderSpy)).toBe(true);
    const renderCalls = renderSpy.mock.calls.length;

    const seededTask = expectDefined(index.list({ filePath: 't.md' })[0]);
    await tasks.execute({
      type: 'toggle-completion',
      target: { type: 'task', ref: seededTask.ref },
    });
    await flushMicrotasks();

    expect(renderSpy).toHaveBeenCalledTimes(renderCalls);
    expect(patchSpy).toHaveBeenCalledOnce();
    renderSpy.mockRestore();
    patchSpy.mockRestore();
  });

  it('switching view type (Week -> Day -> Week) scrolls again each time, since it is a new pair', async () => {
    const weekSpy = vi.spyOn(WeekTimeGridView.prototype, 'render');
    const todaySpy = vi.spyOn(TodayView.prototype, 'render');
    const { el } = await makeReactiveCalendarPanel();

    clickCalendarView(el, 'Week');
    expect(lastShouldScrollToNow(weekSpy)).toBe(true);

    clickCalendarView(el, 'Day');
    expect(lastShouldScrollToNow(todaySpy)).toBe(true);

    clickCalendarView(el, 'Week');
    expect(lastShouldScrollToNow(weekSpy)).toBe(true);

    weekSpy.mockRestore();
    todaySpy.mockRestore();
  });

  it('navigating to a different date (next week) scrolls again, since it is a new pair', async () => {
    const renderSpy = vi.spyOn(WeekTimeGridView.prototype, 'render');
    const { el } = await makeReactiveCalendarPanel();
    clickCalendarView(el, 'Week');
    expect(lastShouldScrollToNow(renderSpy)).toBe(true);

    const nextBtn = el.querySelector('.abyss-cal-nav-btn[aria-label="Next"]') as HTMLElement;
    expect(nextBtn).not.toBeNull();
    nextBtn.click();

    expect(lastShouldScrollToNow(renderSpy)).toBe(true);
    renderSpy.mockRestore();
  });

  it('returning to the calendar from another mode scrolls again, since the grid was rebuilt', async () => {
    const renderSpy = vi.spyOn(WeekTimeGridView.prototype, 'render');
    const { el, state } = await makeReactiveCalendarPanel();
    clickCalendarView(el, 'Week');
    expect(lastShouldScrollToNow(renderSpy)).toBe(true);
    const gridRowEl = el.querySelector('.abyss-tg-grid-row');

    state.set('mode', 'tasks');
    expect(el.querySelector('.abyss-tg-grid-row')).toBeNull();
    state.set('mode', 'calendar');

    const rebuilt = el.querySelector('.abyss-tg-grid-row');
    expect(rebuilt).not.toBeNull();
    expect(rebuilt).not.toBe(gridRowEl);
    expect(lastShouldScrollToNow(renderSpy)).toBe(true);
    renderSpy.mockRestore();
  });

  it("Round 2 Task 16's periodic now-line interval remains registered across a query patch", async () => {
    const { el, index, tasks } = await makeReactiveCalendarPanel();
    clickCalendarView(el, 'Week');

    const setIntervalSpy = vi.spyOn(window, 'setInterval');
    const clearIntervalSpy = vi.spyOn(window, 'clearInterval');

    const seededTask = expectDefined(index.list({ filePath: 't.md' })[0]);
    await tasks.execute({
      type: 'toggle-completion',
      target: { type: 'task', ref: seededTask.ref },
    });
    await flushMicrotasks();

    expect(clearIntervalSpy).not.toHaveBeenCalled();
    expect(setIntervalSpy).not.toHaveBeenCalled();

    setIntervalSpy.mockRestore();
    clearIntervalSpy.mockRestore();
  });
});

describe('CenterPanel calendar mode — preserve scroll position across reactive re-render (Task 31)', () => {
  it('patches only the task layer on a query notification while retaining the calendar skeleton, view instance, and scroll position', async () => {
    const { panel, el, index, tasks } = await makeReactiveCalendarPanel();
    clickCalendarView(el, 'Week');
    await flushMicrotasks();

    const nav = el.querySelector('.abyss-cal-nav');
    const body = el.querySelector('.abyss-cal-body');
    const header = el.querySelector('.abyss-tg-header-row');
    const gridRowEl = el.querySelector('.abyss-tg-grid-row') as HTMLElement;
    const hourRow = el.querySelector('.abyss-tg-hour-row');
    const dayCell = el.querySelector(`[data-tg-date="${TODAY}"].abyss-tg-day-column`);
    const nowLine = el.querySelector('.abyss-tg-now-line');
    const taskNode = el.querySelector('.abyss-tg-plain');
    const viewInstance = calendarViewInstanceOf(panel);
    expect(gridRowEl).not.toBeNull();
    gridRowEl.scrollTop = 777;

    const seededTask = expectDefined(index.list({ filePath: 't.md' })[0]);
    await tasks.execute({
      type: 'toggle-completion',
      target: { type: 'task', ref: seededTask.ref },
    });
    await flushMicrotasks();

    expect(el.querySelector('.abyss-cal-nav')).toBe(nav);
    expect(el.querySelector('.abyss-cal-body')).toBe(body);
    expect(calendarViewInstanceOf(panel)).toBe(viewInstance);
    expect(el.querySelector('.abyss-tg-header-row')).toBe(header);
    expect(el.querySelector('.abyss-tg-grid-row')).toBe(gridRowEl);
    expect(el.querySelector('.abyss-tg-hour-row')).toBe(hourRow);
    expect(el.querySelector(`[data-tg-date="${TODAY}"].abyss-tg-day-column`)).toBe(dayCell);
    expect(el.querySelector('.abyss-tg-now-line')).toBe(nowLine);
    expect(el.querySelector('.abyss-tg-plain')).not.toBe(taskNode);
    expect(gridRowEl.scrollTop).toBe(777);
  });

  it('a genuine navigation to a new view/date (Week -> Day) does not inherit the stale prior scroll position', async () => {
    const { el } = await makeReactiveCalendarPanel();
    clickCalendarView(el, 'Week');

    const gridRowEl = el.querySelector('.abyss-tg-grid-row') as HTMLElement;
    gridRowEl.scrollTop = 777;

    // Genuine navigation: switching view type is a new (viewType, date) pair, so
    // shouldScrollToNow is true here and must take priority over any stale prior scrollTop.
    clickCalendarView(el, 'Day');

    const newGridRowEl = el.querySelector('.abyss-tg-grid-row') as HTMLElement;
    expect(newGridRowEl).not.toBeNull();
    expect(newGridRowEl).not.toBe(gridRowEl);
    // Must NOT equal the stale Week-view scrollTop (777) it never asked to inherit.
    expect(newGridRowEl.scrollTop).not.toBe(777);
  });

  it('switching from Month (no grid-row) into Week does not error and scrolls to now as a fresh navigation', async () => {
    const { el } = await makeReactiveCalendarPanel();
    // Default calViewType is 'month' — no `.abyss-tg-grid-row` exists yet.
    expect(el.querySelector('.abyss-tg-grid-row')).toBeNull();

    clickCalendarView(el, 'Week');
    const gridRowEl = el.querySelector('.abyss-tg-grid-row') as HTMLElement;
    expect(gridRowEl).not.toBeNull();
  });
});

describe('CenterPanel calendar mode — click-to-create', () => {
  const clickToCreateSettings: CalendarSettings = {
    ...DEFAULT_SETTINGS,
    taskFilePath: 'inbox.md',
    taskPrefix: '',
  };

  async function makeClickToCreatePanel(): Promise<{
    panel: CenterPanel;
    state: AppState;
    el: HTMLElement;
    app: App;
  }> {
    const { panel, state, app } = await makePanel({ 'inbox.md': '' }, clickToCreateSettings);
    const el = freshContainer();
    panel.mount(el);
    state.set('mode', 'calendar');
    return { panel, state, el, app };
  }

  type CalendarCaptureKind = 'month' | 'timed' | 'all-day';

  function sharedCalendarCaptureHarness(implementation: () => Promise<TaskCommandResult>): {
    readonly panel: CenterPanel;
    readonly el: HTMLElement;
    readonly planCreate: Mock<TaskCaptureApplicationApi['planCreate']>;
    readonly sessionExecute: Mock<TaskCreateSession['execute']>;
    emitQueryChange(): void;
  } {
    const listeners = new Set<(event: TaskIndexEvent) => void>();
    const queries = taskQueryApi({
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    });
    const sessionExecute = vi.fn<TaskCreateSession['execute']>(implementation);
    const planCreate = vi.fn<TaskCaptureApplicationApi['planCreate']>(async () => ({
      preview: () => ({ type: 'unavailable' as const, cause: 'preview-capability' as const }),
      type: 'ready' as const,
      destination: { filePath: 'Capture.md', insertion: { type: 'append' as const } },
      execute: sessionExecute,
    }));
    const application: TaskApplicationApi & TaskCaptureApplicationApi = {
      queries,
      planCreate,
      execute: vi.fn(async () => ({
        type: 'invalid' as const,
        issues: [{ code: 'invalid-target' as const }],
      })),
    };
    const state = new AppState();
    const panel = new CenterPanel({
      state,
      app: {} as App,
      settings: { ...clickToCreateSettings },
      queries,
      statusRegistry: new StatusRegistry(DEFAULT_SETTINGS.taskStatuses),
      projectStore: null,
      projectManager: null,
      tasks: application,
      captureApplication: application,
    });
    const el = freshContainer();
    activeDocument.body.append(el);
    panel.mount(el);
    state.set('mode', 'calendar');
    return {
      panel,
      el,
      planCreate,
      sessionExecute,
      emitQueryChange: () => {
        for (const listener of [...listeners]) {
          listener({ type: 'changed', files: ['Capture.md'] });
        }
      },
    };
  }

  async function openCalendarCapture(
    el: HTMLElement,
    kind: CalendarCaptureKind,
  ): Promise<{
    readonly input: HTMLInputElement;
    readonly wrapper: HTMLElement;
    readonly date: string;
    readonly time?: string;
  }> {
    if (kind !== 'month') {
      (
        Array.from(el.querySelectorAll('.abyss-cal-view-btn')).find(
          (button) => button.textContent === 'Day',
        ) as HTMLElement
      ).click();
    }

    let wrapperSelector: string;
    let date: string;
    let time: string | undefined;
    if (kind === 'month') {
      const cell = expectDefined(
        el.querySelector<HTMLElement>('.abyss-mg-cell:not(.is-outside-month)[data-mg-date]'),
      );
      date = expectDefined(cell.dataset['mgDate']);
      expectDefined(cell.querySelector<HTMLElement>('.abyss-mg-add-btn')).click();
      wrapperSelector = '.abyss-mg-quick-add';
    } else if (kind === 'all-day') {
      const cell = expectDefined(
        el.querySelector<HTMLElement>('.abyss-tg-allday-cell[data-tg-date]'),
      );
      date = expectDefined(cell.dataset['tgDate']);
      cell.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      wrapperSelector = '.abyss-tg-allday-quick-add';
    } else {
      const day = expectDefined(
        el.querySelector<HTMLElement>('.abyss-tg-day-column[data-tg-date]'),
      );
      const hourColumn = expectDefined(day.querySelector<HTMLElement>('.abyss-tg-hour-column'));
      date = expectDefined(day.dataset['tgDate']);
      time = '10:00';
      vi.spyOn(hourColumn, 'getBoundingClientRect').mockReturnValue({
        top: 0,
        left: 0,
      } as DOMRect);
      hourColumn.dispatchEvent(new MouseEvent('click', { bubbles: true, clientY: 480 }));
      wrapperSelector = '.abyss-tg-quick-add';
    }

    await flushMicrotasks();
    const wrapper = expectDefined(el.querySelector<HTMLElement>(wrapperSelector));
    const input = wrapper.querySelector<HTMLInputElement>('.abyss-capture-input');
    if (input == null) throw new Error(`${kind} shared capture did not open`);
    return { input, wrapper, date, ...(time !== undefined && { time }) };
  }

  it.each(['month', 'timed', 'all-day'] as const)(
    '%s capture freezes its date/time and keeps one session across consecutive Enter successes',
    async (kind) => {
      const { panel, el, planCreate, sessionExecute } = sharedCalendarCaptureHarness(async () =>
        successfulCapture(),
      );
      try {
        const opened = await openCalendarCapture(el, kind);
        opened.input.focus();
        const frozenDate = opened.date;
        const positionedParent = opened.wrapper.parentElement;
        if (kind === 'timed') {
          expect(opened.wrapper.style.top).not.toBe('');
        }

        // Change the live DOM metadata after open: the capture request must retain the
        // placement that was selected when its controller/session was created.
        if (kind === 'month') expectDefined(positionedParent).dataset['mgDate'] = '2099-12-31';
        else expectDefined(positionedParent).dataset['tgDate'] = '2099-12-31';

        setCaptureDraft(opened.input, 'first calendar task');
        pressCaptureKey(opened.input, 'Enter');
        await flushMicrotasks();
        expect(opened.input.isConnected).toBe(true);
        expect(opened.input.value).toBe('');
        expect(activeDocument.activeElement).toBe(opened.input);

        setCaptureDraft(opened.input, 'second calendar task');
        pressCaptureKey(opened.input, 'Enter');
        await flushMicrotasks();

        expect(planCreate).toHaveBeenCalledOnce();
        expect(sessionExecute).toHaveBeenCalledTimes(2);
        expect(sessionExecute.mock.calls.map(([request]) => request.markdownBody)).toEqual([
          'first calendar task',
          'second calendar task',
        ]);
        for (const [request] of sessionExecute.mock.calls) {
          expect(request.initial?.due).toEqual({ type: 'set', value: frozenDate });
          if (kind === 'timed') {
            expect(request.initial?.time).toEqual({ type: 'set', value: '10:00' });
          } else {
            expect(request.initial?.time).toBeUndefined();
          }
        }
        expect(opened.wrapper.parentElement).toBe(positionedParent);
      } finally {
        panel.destroy();
        el.remove();
      }
    },
  );

  it('gives explicit calendar placements truthful labels and submitted due/time values', async () => {
    const { panel, el, sessionExecute } = sharedCalendarCaptureHarness(async () =>
      successfulCapture(),
    );
    const placements = [
      { type: 'calendar-month', date: '2026-09-03' },
      { type: 'calendar-timed', date: '2026-09-04', time: '10:00' },
      { type: 'calendar-all-day', date: '2026-09-05' },
    ] as const;
    try {
      // Minimal rendered calendar cells provide the hosts; target resolution/submission remain real.
      el.empty();
      const month = el.createDiv({ cls: 'abyss-mg-cell' });
      month.dataset['mgDate'] = '2026-09-03';
      const timed = el.createDiv({ cls: 'abyss-tg-day-column' });
      timed.dataset['tgDate'] = '2026-09-04';
      timed.createDiv({ cls: 'abyss-tg-hour-column' });
      const allDay = el.createDiv({ cls: 'abyss-tg-allday-cell' });
      allDay.dataset['tgDate'] = '2026-09-05';
      for (const placement of placements) {
        captureSessionsOf(panel).openCapture(placement, { type: 'default', source: 'calendar' });
        await flushMicrotasks();
        const input = expectDefined(el.querySelector<HTMLInputElement>('.abyss-capture-input'));
        expect(el.querySelector('.abyss-capture-destination')?.textContent).toBe(
          placement.type === 'calendar-timed'
            ? '2026-09-04 · 10:00'
            : `${placement.date} · all day`,
        );
        setCaptureDraft(input, `Capture ${placement.type}`);
        pressCaptureKey(input, 'Enter');
        await flushMicrotasks();
        const request = expectDefined(
          sessionExecute.mock.calls[sessionExecute.mock.calls.length - 1]?.[0],
        );
        expect(request.initial).toEqual({
          due: { type: 'set', value: localDate(placement.date) },
          ...(placement.type === 'calendar-timed'
            ? { time: { type: 'set', value: localTime('10:00') } }
            : {}),
        });
        expect(request.markdownBody).toBe(`Capture ${placement.type}`);
      }
      expect(sessionExecute).toHaveBeenCalledTimes(3);
    } finally {
      panel.destroy();
      el.remove();
    }
  });

  it.each(['month', 'timed', 'all-day'] as const)(
    '%s capture portals destination, pending, and error feedback outside the clipping calendar cell',
    async (kind) => {
      const result = deferred<TaskCommandResult>();
      const { panel, el } = sharedCalendarCaptureHarness(() => result.promise);
      try {
        const opened = await openCalendarCapture(el, kind);
        const feedback = expectDefined(
          el.querySelector<HTMLElement>('.abyss-calendar-capture-feedback'),
        );
        expect(feedback).not.toBeNull();
        expect(opened.wrapper.contains(feedback)).toBe(false);
        expect(feedback.querySelector('.abyss-capture-destination')).not.toBeNull();
        expect(feedback.querySelector('.abyss-capture-pending')).not.toBeNull();
        expect(feedback.querySelector('.abyss-capture-error')).not.toBeNull();
        expect(opened.input.getAttribute('aria-describedby')).toContain(
          expectDefined(feedback.querySelector<HTMLElement>('.abyss-capture-destination')).id,
        );

        setCaptureDraft(opened.input, 'pending calendar task');
        pressCaptureKey(opened.input, 'Enter');
        expect(feedback.querySelector<HTMLElement>('.abyss-capture-pending')?.hidden).toBe(false);

        result.resolve({
          type: 'io-error',
          cause: 'repository-error',
          contentState: 'unknown',
        });
        await flushMicrotasks();
        expect(feedback.querySelector<HTMLElement>('.abyss-capture-error')?.hidden).toBe(false);
        expect(feedback.textContent).toContain('Failed to create task');
      } finally {
        panel.destroy();
        el.remove();
      }
    },
  );

  it.each(['month', 'timed', 'all-day'] as const)(
    '%s capture preserves pending/error state through a deferred query patch and full rerender',
    async (kind) => {
      const result = deferred<TaskCommandResult>();
      const captureHarness = sharedCalendarCaptureHarness(() => result.promise);
      const { panel, el, sessionExecute } = captureHarness;
      const emitQueryChange = methodOf(captureHarness, 'emitQueryChange');
      try {
        const opened = await openCalendarCapture(el, kind);
        setCaptureDraft(opened.input, 'repair this calendar task');
        opened.input.focus();
        pressCaptureKey(opened.input, 'Enter');
        pressCaptureKey(opened.input, 'Escape');
        expect(opened.input.readOnly).toBe(true);

        emitQueryChange();
        await Promise.resolve();
        expect(el.querySelector('.abyss-capture-input')).toBe(opened.input);
        expect(opened.input.isConnected).toBe(true);
        expect(opened.input.value).toBe('repair this calendar task');
        expect(opened.input.readOnly).toBe(true);

        // Escape's native turn finishes before the queued query can remount the pending capture.
        await flushMicrotasks();
        const afterQuery = expectDefined(
          el.querySelector<HTMLInputElement>('.abyss-capture-input'),
        );
        expect(afterQuery).not.toBe(opened.input);
        expect(opened.input.isConnected).toBe(false);
        expect(afterQuery.value).toBe('repair this calendar task');
        expect(afterQuery.readOnly).toBe(true);

        result.resolve({
          type: 'io-error',
          cause: 'repository-error',
          contentState: 'unknown',
        });
        await flushMicrotasks();
        expect(sessionExecute).toHaveBeenCalledOnce();
        expect(el.querySelector('.abyss-capture-input')).toBe(afterQuery);
        expect(opened.input.readOnly).toBe(true);
        expect(afterQuery.value).toBe('repair this calendar task');
        expect(afterQuery.readOnly).toBe(false);
        expect(afterQuery.closest('.abyss-capture-surface')?.classList).toContain('has-error');
        expect(el.querySelector('.abyss-calendar-capture-feedback')?.textContent).toContain(
          'Failed to create task',
        );

        panel.refresh();
        const afterFullRender = expectDefined(
          el.querySelector<HTMLInputElement>('.abyss-capture-input'),
        );
        expect(afterFullRender).not.toBe(afterQuery);
        expect(afterQuery.isConnected).toBe(false);
        expect(afterFullRender.value).toBe('repair this calendar task');
        expect(afterFullRender.readOnly).toBe(false);
        expect(afterFullRender.closest('.abyss-capture-surface')?.classList).toContain('has-error');
        expect(sessionExecute).toHaveBeenCalledOnce();
      } finally {
        panel.destroy();
        el.remove();
      }
    },
  );

  it.each(['month', 'timed', 'all-day'] as const)(
    '%s explicit refresh replaces the pending capture and retires its queued query patch',
    async (kind) => {
      const result = deferred<TaskCommandResult>();
      const h = sharedCalendarCaptureHarness(() => result.promise);
      try {
        const opened = await openCalendarCapture(h.el, kind);
        setCaptureDraft(opened.input, 'pending through refresh');
        pressCaptureKey(opened.input, 'Enter');
        pressCaptureKey(opened.input, 'Escape');
        h.emitQueryChange();
        h.panel.refresh();
        const remounted = expectDefined(
          h.el.querySelector<HTMLInputElement>('.abyss-capture-input'),
        );
        expect(remounted).not.toBe(opened.input);
        expect(opened.input.isConnected).toBe(false);
        expect(remounted.value).toBe('pending through refresh');
        expect(remounted.readOnly).toBe(true);
        await flushMicrotasks();
        expect(h.el.querySelector('.abyss-capture-input')).toBe(remounted);

        result.resolve({
          type: 'io-error',
          cause: 'repository-error',
          contentState: 'unknown',
        });
        await flushMicrotasks();
        expect(h.sessionExecute).toHaveBeenCalledOnce();
        expect(h.el.querySelector('.abyss-capture-input')).toBe(remounted);
        expect(remounted.value).toBe('pending through refresh');
        expect(remounted.readOnly).toBe(false);
        expect(remounted.closest('.abyss-capture-surface')?.classList).toContain('has-error');
        expect(opened.input.readOnly).toBe(true);
      } finally {
        h.panel.destroy();
        h.el.remove();
      }
    },
  );

  it.each(['month', 'timed', 'all-day'] as const)(
    'destroying an idle %s capture does not synthesize a blur submission',
    async (kind) => {
      const { panel, el, sessionExecute } = sharedCalendarCaptureHarness(async () =>
        successfulCapture(),
      );
      const opened = await openCalendarCapture(el, kind);
      setCaptureDraft(opened.input, 'must not submit during teardown');
      opened.input.focus();

      panel.destroy();
      await flushMicrotasks();

      expect(opened.input.isConnected).toBe(false);
      expect(sessionExecute).not.toHaveBeenCalled();
      el.remove();
    },
  );

  it('Month quick-add relies on the task-index patch and retains the mounted grid and header', async () => {
    const { panel, el, app } = await makeClickToCreatePanel();
    const cell = el.querySelector(
      '.abyss-mg-cell:not(.is-outside-month)[data-mg-date]',
    ) as HTMLElement;
    const header = el.querySelector('.abyss-mg-head-row');
    const row = cell.closest('.abyss-mg-row');
    const viewInstance = calendarViewInstanceOf(panel);
    const date = expectDefined(cell.getAttribute('data-mg-date'));
    const addBtn = cell.querySelector('.abyss-mg-add-btn') as HTMLElement;
    addBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushMicrotasks();

    const input = el.querySelector('.abyss-mg-quick-add-input') as HTMLInputElement;
    expect(input).toBeTruthy();
    setCaptureDraft(input, 'water the plants');
    pressCaptureKey(input, 'Enter');
    await flushMicrotasks();

    const content = await readMd(app, 'inbox.md');
    expect(content).toContain(`- [ ] water the plants ➕ ${TODAY} 📅 ${date}`);
    expect(el.querySelector('.abyss-mg-head-row')).toBe(header);
    expect(el.querySelector(`[data-mg-date="${date}"]`)).toBe(cell);
    expect(cell.closest('.abyss-mg-row')).toBe(row);
    expect(calendarViewInstanceOf(panel)).toBe(viewInstance);
    expect(cell.textContent).toContain('water the plants');
  });

  it('clicking the + button does not also drill into Week (onDayClick suppressed)', async () => {
    const { el } = await makeClickToCreatePanel();
    const cell = el.querySelector(
      '.abyss-mg-cell:not(.is-outside-month)[data-mg-date]',
    ) as HTMLElement;
    const addBtn = cell.querySelector('.abyss-mg-add-btn') as HTMLElement;
    addBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    // Still on Month (a drill-down would swap in the hour grid).
    expect(el.querySelector('.abyss-mg-grid')).not.toBeNull();
    expect(el.querySelector('.abyss-tg-day-column')).toBeNull();
  });

  it('clicking elsewhere in a Month day cell still drills into Day (Today) view, unaffected by the + button', async () => {
    const { el } = await makeClickToCreatePanel();
    const cell = el.querySelector(
      '.abyss-mg-cell:not(.is-outside-month)[data-mg-date]',
    ) as HTMLElement;
    cell.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(el.querySelectorAll('.abyss-tg-day-column')).toHaveLength(1);
  });

  it('clicking empty hour-grid space in Today view opens an inline quick-add; Enter writes a timed task', async () => {
    const { el, app } = await makeClickToCreatePanel();
    (
      Array.from(el.querySelectorAll('.abyss-cal-view-btn')).find(
        (b) => b.textContent === 'Day',
      ) as HTMLElement
    ).click();

    const hourColumnEl = el.querySelector('.abyss-tg-hour-column') as HTMLElement;
    const date = expectDefined(
      (el.querySelector('.abyss-tg-day-column') as HTMLElement).getAttribute('data-tg-date'),
    );
    vi.spyOn(hourColumnEl, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      left: 0,
    } as DOMRect);
    hourColumnEl.dispatchEvent(new MouseEvent('click', { bubbles: true, clientY: 480 })); // 480px = 10:00
    await flushMicrotasks();

    const input = el.querySelector('.abyss-tg-quick-add-input') as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(input.placeholder).toBe('Task at 10:00…');
    setCaptureDraft(input, 'stand-up');
    pressCaptureKey(input, 'Enter');
    await flushMicrotasks();

    const content = await readMd(app, 'inbox.md');
    expect(content).toContain(`- [ ] stand-up ⏰ 10:00 ➕ ${TODAY} 📅 ${date}`);
  });

  it.each(['Enter', 'Escape'])(
    'a day-end grid click opens a valid capture and handles %s through the existing session',
    async (key) => {
      const { panel, el, app } = await makeClickToCreatePanel();
      try {
        expectDefined(
          Array.from(el.querySelectorAll<HTMLElement>('.abyss-cal-view-btn')).find(
            (button) => button.textContent === 'Day',
          ),
        ).click();
        const hourColumnEl = expectDefined(el.querySelector<HTMLElement>('.abyss-tg-hour-column'));
        vi.spyOn(hourColumnEl, 'getBoundingClientRect').mockReturnValue({
          top: -96.015625,
          left: 0,
        } as DOMRect);
        const before = await readMd(app, 'inbox.md');
        hourColumnEl.dispatchEvent(new MouseEvent('click', { bubbles: true, clientY: 1053 }));
        await flushMicrotasks();

        const input = expectDefined(
          el.querySelector<HTMLInputElement>('.abyss-tg-quick-add-input'),
        );
        expect(input.placeholder).toBe('Task at 23:55…');
        expect(await readMd(app, 'inbox.md')).toBe(before);
        setCaptureDraft(input, 'late capture');
        pressCaptureKey(input, key);
        await flushMicrotasks();

        const after = await readMd(app, 'inbox.md');
        if (key === 'Enter') {
          expect(after).toContain('- [ ] late capture ⏰ 23:55');
        } else {
          expect(after).toBe(before);
          expect(el.querySelector('.abyss-tg-quick-add-input')).toBeNull();
        }
      } finally {
        panel.destroy();
        el.remove();
      }
    },
  );

  it('clicking on an existing timed block in the hour grid does not open the quick-add', async () => {
    const { panel, state } = await makePanel(
      { 't.md': `- [ ] timed ⏰ 09:00 📅 ${TODAY}` },
      clickToCreateSettings,
      [{ path: 't.md', items: [{ task: ' ', parent: -1, line: 0 }] }],
    );
    const el = freshContainer();
    panel.mount(el);
    state.set('mode', 'calendar');
    (
      Array.from(el.querySelectorAll('.abyss-cal-view-btn')).find(
        (b) => b.textContent === 'Day',
      ) as HTMLElement
    ).click();

    const block = el.querySelector('.abyss-tg-block') as HTMLElement;
    expect(block).toBeTruthy();
    block.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(el.querySelector('.abyss-tg-quick-add')).toBeNull();
  });

  it('clicking empty space in the all-day/"no-time" row in Today view opens an inline quick-add; Enter writes a plain (untimed) task', async () => {
    const { el, app } = await makeClickToCreatePanel();
    (
      Array.from(el.querySelectorAll('.abyss-cal-view-btn')).find(
        (b) => b.textContent === 'Day',
      ) as HTMLElement
    ).click();

    const alldayCell = el.querySelector('.abyss-tg-allday-cell') as HTMLElement;
    const date = expectDefined(
      (el.querySelector('.abyss-tg-day-column') as HTMLElement).getAttribute('data-tg-date'),
    );
    alldayCell.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushMicrotasks();

    const input = el.querySelector('.abyss-tg-allday-quick-add-input') as HTMLInputElement;
    expect(input).toBeTruthy();
    setCaptureDraft(input, 'renew passport');
    pressCaptureKey(input, 'Enter');
    await flushMicrotasks();

    const content = await readMd(app, 'inbox.md');
    expect(content).toContain(`- [ ] renew passport ➕ ${TODAY} 📅 ${date}`);
  });

  it('clicking empty space in the all-day row in Week view opens an inline quick-add; Enter writes a plain task on that day', async () => {
    const { el, app } = await makeClickToCreatePanel();
    (
      Array.from(el.querySelectorAll('.abyss-cal-view-btn')).find(
        (b) => b.textContent === 'Week',
      ) as HTMLElement
    ).click();

    const alldayCell = el.querySelector('.abyss-tg-allday-cell') as HTMLElement;
    const date = expectDefined(alldayCell.getAttribute('data-tg-date'));
    alldayCell.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushMicrotasks();

    const input = el.querySelector('.abyss-tg-allday-quick-add-input') as HTMLInputElement;
    expect(input).toBeTruthy();
    setCaptureDraft(input, 'water plants');
    pressCaptureKey(input, 'Enter');
    await flushMicrotasks();

    const content = await readMd(app, 'inbox.md');
    expect(content).toContain(`- [ ] water plants ➕ ${TODAY} 📅 ${date}`);
  });

  it('clicking on an existing item in the all-day row does not open the quick-add (guarded, same as the hour grid)', async () => {
    const { panel, state } = await makePanel(
      { 't.md': `- [ ] plain task 📅 ${TODAY}` },
      clickToCreateSettings,
      [{ path: 't.md', items: [{ task: ' ', parent: -1, line: 0 }] }],
    );
    fixedToday(TODAY);
    const el = freshContainer();
    panel.mount(el);
    state.set('mode', 'calendar');
    (
      Array.from(el.querySelectorAll('.abyss-cal-view-btn')).find(
        (b) => b.textContent === 'Day',
      ) as HTMLElement
    ).click();

    const chip = el.querySelector('.abyss-tg-plain') as HTMLElement;
    expect(chip).toBeTruthy();
    chip.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(el.querySelector('.abyss-tg-allday-quick-add')).toBeNull();
  });
});

function deferredResult(): {
  promise: Promise<TaskCommandResult>;
  resolve(result: TaskCommandResult): void;
} {
  let resolve!: (result: TaskCommandResult) => void;
  const promise = new Promise<TaskCommandResult>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function keyboardSnapshot(
  ...[
    date,
    time = '09:00',
    filePath = 'Folder/[qa] "task".md',
    revision = 'revision-1',
    line = 0,
  ]: readonly [date: string, time?: string, filePath?: string, revision?: string, line?: number]
): TaskSnapshot {
  return task({
    ref: { filePath, line, revision },
    source: { filePath, line },
    title: filePath,
    planning: { due: date, time, duration: 60 },
  });
}

function okTask(updated: TaskSnapshot): TaskCommandResult {
  return { type: 'ok', changed: true, outcome: { type: 'task', task: updated } };
}

function okTaskUnchanged(updated: TaskSnapshot): TaskCommandResult {
  return { type: 'ok', changed: false, outcome: { type: 'task', task: updated } };
}

function keyboardPanelHarness(
  initial: readonly TaskSnapshot[],
  execute: TaskApplicationApi['execute'],
  ownerDocument: Document = activeDocument,
  includeForecasts = false,
): {
  panel: CenterPanel;
  state: AppState;
  el: HTMLElement;
  setSnapshots(next: readonly TaskSnapshot[]): void;
  emit(): void;
  listenerCount(): number;
} {
  let snapshots = initial;
  const listeners = new Set<(event: TaskIndexEvent) => void>();
  const queries = queryApiForSnapshots(() => snapshots);
  if (includeForecasts) {
    const project = queries.forCalendarProjection.bind(queries);
    queries.forCalendarProjection = (dates) => ({
      ...project(dates),
      recurringSources: snapshots.map((root) => ({
        root,
        node: root,
        target: { type: 'task' as const, ref: root.ref },
      })),
    });
  }
  queries.subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const tasks: TaskApplicationApi = { queries, execute };
  const state = new AppState();
  const panel = new CenterPanel({
    state,
    app: {} as App,
    settings: DEFAULT_SETTINGS,
    queries,
    statusRegistry: new StatusRegistry(DEFAULT_SETTINGS.taskStatuses),
    projectStore: null,
    projectManager: null,
    tasks,
  });
  const el = ownerDocument.body.createDiv();
  panel.mount(el);
  state.set('mode', 'calendar');
  return {
    panel,
    state,
    el,
    setSnapshots: (next) => {
      snapshots = next;
    },
    emit: () => {
      for (const listener of [...listeners]) {
        listener({ type: 'changed', files: snapshots.map((item) => item.source.filePath) });
      }
    },
    listenerCount: () => listeners.size,
  };
}

function clickCalendarView(el: HTMLElement, label: CalendarViewLabel): void {
  const button = Array.from(el.querySelectorAll<HTMLElement>('.abyss-cal-view-btn')).find(
    (candidate) => candidate.textContent === label,
  );
  if (button == null) throw new Error(`missing ${label} calendar view button`);
  button.click();
}

/** A mounted calendar panel showing one daily forecast on 2026-08-09, attached to the document. */
function forecastPanelFixture(): {
  panel: CenterPanel;
  el: HTMLElement;
  item: HTMLElement;
} {
  const root = task({
    title: 'Repeat source',
    recurrence: 'every day',
    planning: { due: '2026-08-08' },
  });
  const source = { root, target: { type: 'task' as const, ref: root.ref }, node: root };
  const queries = taskQueryApi({
    list: () => [root],
    forCalendarProjection: () => ({ materialized: [], recurringSources: [source] }),
  });
  const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
    type: 'invalid',
    issues: [{ code: 'invalid-target' }],
  });
  const state = new AppState();
  const panel = new CenterPanel({
    state,
    app: {
      scope: new Scope(),
      keymap: { pushScope: vi.fn(), popScope: vi.fn() },
    } as unknown as App,
    settings: DEFAULT_SETTINGS,
    queries,
    statusRegistry: new StatusRegistry(DEFAULT_SETTINGS.taskStatuses),
    projectStore: null,
    projectManager: null,
    tasks: { queries, execute },
  });
  const el = activeDocument.body.createDiv();
  panel.mount(el);
  setCalendarDate(panel, moment('2026-08-09'));
  state.set('mode', 'calendar');
  const badge = expectDefined(
    el.querySelector<HTMLElement>('[data-mg-date="2026-08-09"] [data-recurrence-forecast="true"]'),
  );
  const item = expectDefined(badge.closest<HTMLElement>('.abyss-calendar-item'));
  return { panel, el, item };
}

function timedBlock(el: HTMLElement, filePath?: string): HTMLElement {
  const blocks = Array.from(el.querySelectorAll<HTMLElement>('.abyss-tg-block'));
  const found =
    filePath !== undefined && filePath.length > 0
      ? blocks.find((block) => block.dataset['abyssTaskFile'] === filePath)
      : blocks[0];
  if (found == null)
    throw new Error(
      filePath !== undefined && filePath.length > 0
        ? `missing timed block for ${filePath}`
        : 'missing timed block',
    );
  return found;
}

function press(block: HTMLElement, key: string, shiftKey = false): void {
  block.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true }));
}

async function flushPromiseJobsUntil(settled: () => boolean): Promise<void> {
  for (let turn = 0; turn < 20 && !settled(); turn++) await Promise.resolve();
}

describe('CenterPanel calendar mode — task-index patch coordinator', () => {
  it.each([
    {
      kind: 'move',
      patch: { time: { type: 'set', value: '08:30' } },
      planning: { time: '08:30', duration: 60 },
      startMinutes: '510',
      height: '48px',
    },
    {
      kind: 'start-time',
      patch: {
        time: { type: 'set', value: '08:30' },
        duration: { type: 'set', value: 90 },
      },
      planning: { time: '08:30', duration: 90 },
      startMinutes: '510',
      height: '72px',
    },
    {
      kind: 'duration',
      patch: { duration: { type: 'set', value: 30 } },
      planning: { time: '09:00', duration: 30 },
      startMinutes: '540',
      height: '24px',
    },
  ] as const)(
    'keeps a future repeat $kind interactive at pending timing until its source command publishes',
    async ({ kind, patch, planning, startMinutes, height }) => {
      const original = task({
        recurrence: 'every day',
        planning: {
          due: moment(TODAY).subtract(7, 'days').format('YYYY-MM-DD'),
          time: '09:00',
          duration: 60,
        },
      });
      const receipt = deferredResult();
      const execute = vi.fn<TaskApplicationApi['execute']>().mockReturnValue(receipt.promise);
      const h = keyboardPanelHarness([original], execute, activeDocument, true);
      try {
        clickCalendarView(h.el, 'Day');
        const block = timedBlock(h.el);
        expect(block.dataset['occurrenceState']).toBe('forecast');
        const column = expectDefined(block.closest<HTMLElement>('.abyss-tg-day-column'));
        column.getBoundingClientRect = () => new DOMRect(0, 100, 200, 1152);
        expectDefined(
          column.querySelector<HTMLElement>('.abyss-tg-hour-column'),
        ).getBoundingClientRect = () => new DOMRect(0, 100, 200, 1152);
        expectDefined(
          h.el.querySelector<HTMLElement>('.abyss-tg-allday-cell'),
        ).getBoundingClientRect = () => new DOMRect(0, 10, 200, 30);
        block.getBoundingClientRect = () => new DOMRect(0, 532, 200, 48);
        const handle =
          kind === 'move'
            ? block
            : expectDefined(block.querySelector<HTMLElement>(`[data-resize-edge="${kind}"]`));
        handle.dispatchEvent(
          new PointerEvent('pointerdown', {
            bubbles: true,
            pointerId: 47,
            clientX: 100,
            clientY: 552,
          }),
        );
        window.dispatchEvent(
          new PointerEvent('pointerup', {
            pointerId: 47,
            clientX: 100,
            clientY: 528,
          }),
        );
        expect(execute).toHaveBeenCalledOnce();
        expect(execute).toHaveBeenCalledWith(
          {
            type: 'patch',
            target: { type: 'task', ref: original.ref },
            patch,
          },
          { onPreparedPatch: expect.any(Function) as unknown },
        );
        const pendingBlock = timedBlock(h.el);
        expect(block.isConnected).toBe(false);
        expect(pendingBlock.isConnected).toBe(true);
        expect(pendingBlock.dataset['occurrenceState']).toBe('forecast');
        expect(pendingBlock.dataset['abyssStartMinutes']).toBe(startMinutes);
        expect(pendingBlock.style.height).toBe(height);
        expect(pendingBlock.querySelector('[data-resize-edge="duration"]')).not.toBeNull();
        expect(h.el.querySelector<HTMLElement>('.abyss-cal-body')?.inert).not.toBe(true);
        expect(h.el.querySelector('.abyss-tg-drag-preview')).toBeNull();
        const updated = task({
          ...original,
          ref: { ...original.ref, revision: 'timing-updated' },
          planning: {
            ...original.planning,
            ...planning,
          },
        });
        h.setSnapshots([updated]);
        h.emit();
        expect(pendingBlock.isConnected).toBe(true);
        expect(timedBlock(h.el)).toBe(pendingBlock);
        expect(h.el.querySelector('.abyss-tg-drag-preview')).toBeNull();
        receipt.resolve(okTask(updated));
        await vi.waitFor(() => {
          expect(pendingBlock.isConnected).toBe(false);
          expect(h.el.querySelector('.abyss-tg-drag-preview')).toBeNull();
          expect(timedBlock(h.el).dataset['abyssStartMinutes']).toBe(startMinutes);
        });
        expect(execute).toHaveBeenCalledOnce();
        expect(h.state.get('taskStack')).toEqual([]);
        expect(h.el.querySelector('.abyss-tg-quick-add')).toBeNull();
      } finally {
        h.panel.destroy();
        h.el.remove();
      }
    },
  );

  it('keeps one subscription and performs one patch for each notification after repeated updates', () => {
    const original = keyboardSnapshot(TODAY);
    const h = keyboardPanelHarness([original], vi.fn());
    const patch = vi.spyOn(TodayView.prototype, 'patch');
    try {
      clickCalendarView(h.el, 'Day');
      expect(h.listenerCount()).toBe(1);

      for (let revision = 2; revision <= 4; revision++) {
        h.setSnapshots([
          keyboardSnapshot(
            TODAY,
            `09:${revision * 5}`,
            original.source.filePath,
            `revision-${revision}`,
          ),
        ]);
        const callsBefore = patch.mock.calls.length;
        h.emit();
        expect(patch).toHaveBeenCalledTimes(callsBefore + 1);
        expect(h.listenerCount()).toBe(1);
      }

      clickCalendarView(h.el, 'Week');
      clickCalendarView(h.el, 'Day');
      expect(h.listenerCount()).toBe(1);
      const callsBeforeFinalNotification = patch.mock.calls.length;
      h.emit();
      expect(patch).toHaveBeenCalledTimes(callsBeforeFinalNotification + 1);
      expect(h.listenerCount()).toBe(1);
    } finally {
      patch.mockRestore();
      h.panel.destroy();
      h.el.remove();
    }
  });

  it('closes an anchored recurrence editor before a query patch replaces its task anchor', () => {
    const original = task({
      title: 'Before patch',
      recurrence: 'every week',
      planning: { due: TODAY },
    });
    const h = keyboardPanelHarness([original], vi.fn());
    try {
      const marker = expectDefined(
        h.el.querySelector<HTMLElement>(
          '.abyss-mg-plain .abyss-status-marker, .abyss-mg-deadline-marker .abyss-status-marker',
        ),
      );
      (
        h.panel as unknown as {
          openRecurrenceEditor_abyssPrivate(anchor: HTMLElement, task: TaskSnapshot): void;
        }
      ).openRecurrenceEditor_abyssPrivate(marker, original);
      expect(activeDocument.querySelector('.abyss-recurrence-popover')).not.toBeNull();

      h.setSnapshots([
        task({ title: 'After patch', recurrence: 'every week', planning: { due: TODAY } }),
      ]);
      h.emit();

      expect(marker.isConnected).toBe(false);
      expect(activeDocument.querySelector('.abyss-recurrence-popover')).toBeNull();
    } finally {
      h.panel.destroy();
      h.el.remove();
    }
  });

  it('closes an anchored recurrence editor before a calendar mount replaces its task anchor', () => {
    const recurring = task({ recurrence: 'every week', planning: { due: TODAY } });
    const h = keyboardPanelHarness([recurring], vi.fn());
    try {
      const marker = expectDefined(
        h.el.querySelector<HTMLElement>(
          '.abyss-mg-plain .abyss-status-marker, .abyss-mg-deadline-marker .abyss-status-marker',
        ),
      );
      (
        h.panel as unknown as {
          openRecurrenceEditor_abyssPrivate(anchor: HTMLElement, task: TaskSnapshot): void;
        }
      ).openRecurrenceEditor_abyssPrivate(marker, recurring);
      expect(activeDocument.querySelector('.abyss-recurrence-popover')).not.toBeNull();

      h.el.querySelector<HTMLButtonElement>('[aria-label="Next"]')?.click();

      expect(marker.isConnected).toBe(false);
      expect(activeDocument.querySelector('.abyss-recurrence-popover')).toBeNull();
    } finally {
      h.panel.destroy();
      h.el.remove();
    }
  });
});

describe('CenterPanel calendar mode — timed pointer command bridge', () => {
  it('does not execute a command for stationary visible-body clicks on short terminal or ghost segments', async () => {
    const execute = vi.fn<TaskApplicationApi['execute']>();
    const weekStart = moment().startOf('isoWeek');
    const start = weekStart.format('YYYY-MM-DD');
    const due = weekStart.clone().add(2, 'days').format('YYYY-MM-DD');
    const t = task({
      ref: { filePath: 'short-span.md', line: 4, revision: 'revision-1' },
      source: { filePath: 'short-span.md', line: 4 },
      planning: { start, due, time: '09:00', duration: 5 },
    });
    const h = keyboardPanelHarness([t], execute);
    clickCalendarView(h.el, 'Week');

    const days = Array.from(h.el.querySelectorAll<HTMLElement>('.abyss-tg-day-column'));
    for (const [index, day] of days.entries()) {
      day.getBoundingClientRect = () =>
        ({
          left: index * 100,
          right: (index + 1) * 100,
          top: 100,
          bottom: 100 + 24 * 48,
          width: 100,
          height: 24 * 48,
        }) as DOMRect;
      const hour = day.querySelector<HTMLElement>('.abyss-tg-hour-column');
      if (hour == null) throw new Error('missing hour column');
      hour.getBoundingClientRect = methodOf(day, 'getBoundingClientRect');
    }
    const allDayCells = Array.from(h.el.querySelectorAll<HTMLElement>('.abyss-tg-allday-cell'));
    for (const [index, cell] of allDayCells.entries()) {
      cell.getBoundingClientRect = () =>
        ({
          left: index * 100,
          right: (index + 1) * 100,
          top: 10,
          bottom: 40,
          width: 100,
          height: 30,
        }) as DOMRect;
    }

    const segments = [start, due].map((date) => {
      const block = h.el.querySelector<HTMLElement>(
        `.abyss-tg-block[data-tg-segment-date="${date}"]`,
      );
      if (block == null) throw new Error(`missing timed segment ${date}`);
      const index = days.findIndex((day) => day.dataset['tgDate'] === date);
      block.getBoundingClientRect = () =>
        ({
          left: index * 100,
          right: (index + 1) * 100,
          top: 9 * 48 + 100,
          bottom: 9 * 48 + 100 + MIN_BLOCK_HEIGHT_PX,
          width: 100,
          height: MIN_BLOCK_HEIGHT_PX,
        }) as DOMRect;
      return { block, clientX: index * 100 + 25 };
    });

    for (const [index, { block, clientX }] of segments.entries()) {
      const pointerId = 40 + index;
      const clientY = 9 * 48 + 100 + 14;
      block.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, clientX, clientY, pointerId }),
      );
      window.dispatchEvent(new PointerEvent('pointerup', { clientX, clientY, pointerId }));
      expect(h.el.querySelector('.abyss-tg-drag-preview')).toBeNull();
    }
    await flushMicrotasks();
    expect(execute).not.toHaveBeenCalled();
    h.panel.destroy();
    h.el.remove();
  });

  it('routes exact move, all-day, duration, and actual boundary targets through TaskApplicationApi', async () => {
    const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
      type: 'ok',
      changed: false,
      outcome: { type: 'task', task: task() },
    });
    const t = task({
      ref: { filePath: 'span.md', line: 4, revision: 'revision-1' },
      source: { filePath: 'span.md', line: 4 },
      planning: {
        start: '2026-07-06',
        due: '2026-07-08',
        time: '09:00',
        duration: 60,
      },
    });
    const h = keyboardPanelHarness([t], execute);

    await calendarCommand<void>(h.panel, 'commitTimedMove', t, {
      date: '2026-07-07',
      startMinutes: 600,
      dayDelta: 1,
      destination: 'time-grid',
    });
    await calendarCommand<void>(h.panel, 'commitTimedMove', t, {
      date: '2026-07-07',
      startMinutes: 540,
      dayDelta: 1,
      destination: 'all-day',
    });
    await calendarCommand<void>(h.panel, 'commitTimedDuration', t, {
      edge: 'end',
      startMinutes: 540,
      durationMinutes: 120,
      endMinutes: 660,
    });
    await calendarCommand<void>(h.panel, 'commitTimedBoundary', t, {
      boundary: 'start',
      date: '2026-07-05',
      dayDelta: -1,
    });

    expect(execute).toHaveBeenNthCalledWith(1, {
      type: 'patch',
      target: { type: 'task', ref: t.ref },
      patch: {
        start: { type: 'set', value: '2026-07-07' },
        due: { type: 'set', value: '2026-07-09' },
        time: { type: 'set', value: '10:00' },
      },
    });
    expect(execute).toHaveBeenNthCalledWith(2, {
      type: 'patch',
      target: { type: 'task', ref: t.ref },
      patch: {
        start: { type: 'set', value: '2026-07-07' },
        due: { type: 'set', value: '2026-07-09' },
        time: { type: 'clear' },
        duration: { type: 'clear' },
      },
    });
    expect(execute).toHaveBeenNthCalledWith(3, {
      type: 'patch',
      target: { type: 'task', ref: t.ref },
      patch: {
        duration: { type: 'set', value: 120 },
      },
    });
    expect(execute).toHaveBeenNthCalledWith(4, {
      type: 'patch',
      target: { type: 'task', ref: t.ref },
      patch: { start: { type: 'set', value: '2026-07-05' } },
    });
    expect(execute).toHaveBeenCalledTimes(4);
  });

  it('keeps create-span as the explicit single-date exception', async () => {
    const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
      type: 'ok',
      changed: false,
      outcome: { type: 'task', task: task() },
    });
    const t = task({
      ref: { filePath: 'single.md', line: 2, revision: 'revision-1' },
      source: { filePath: 'single.md', line: 2 },
      planning: { due: '2026-07-08', time: '09:00', duration: 60 },
    });
    const h = keyboardPanelHarness([t], execute);

    await calendarCommand<void>(h.panel, 'commitTimedBoundary', t, {
      boundary: 'create-span',
      date: '2026-07-10',
      dayDelta: 2,
    });

    expect(execute).toHaveBeenCalledWith({
      type: 'patch',
      target: { type: 'task', ref: t.ref },
      patch: {
        start: { type: 'set', value: '2026-07-08' },
        due: { type: 'set', value: '2026-07-10' },
      },
    });
    expect(execute).toHaveBeenCalledOnce();
  });
});

describe('CenterPanel calendar mode — serialized keyboard focus and follow', () => {
  it('restores a queued keyboard interaction to the same pre-due ghost segment', async () => {
    const pending = deferredResult();
    const execute = vi.fn<TaskApplicationApi['execute']>().mockReturnValue(pending.promise);
    const weekStart = moment().startOf('isoWeek');
    const start = weekStart.format('YYYY-MM-DD');
    const grabbedDate = weekStart.clone().add(1, 'day').format('YYYY-MM-DD');
    const due = weekStart.clone().add(2, 'day').format('YYYY-MM-DD');
    const original = task({
      ref: { filePath: 'span.md', line: 4, revision: 'revision-1' },
      source: { filePath: 'span.md', line: 4 },
      planning: { start, due, time: '09:00', duration: 60 },
    });
    const updated = task({
      ...original,
      ref: { filePath: 'span.md', line: 4, revision: 'revision-2' },
      planning: { start, due, time: '09:05', duration: 60 },
    });
    const h = keyboardPanelHarness([original], execute);
    clickCalendarView(h.el, 'Week');

    const gridRow = h.el.querySelector('.abyss-tg-grid-row');
    const outgoing = h.el.querySelector<HTMLElement>(
      `.abyss-tg-block-continuation[data-tg-segment-date="${grabbedDate}"]`,
    );
    if (outgoing == null) throw new Error('missing pre-due ghost');
    outgoing.focus();
    press(outgoing, 'ArrowDown');
    pending.resolve(okTask(updated));
    await flushMicrotasks();
    expect(activeDocument.activeElement).toBe(outgoing);
    h.setSnapshots([updated]);
    h.emit();
    await flushMicrotasks();

    const replacement = h.el.querySelector<HTMLElement>(
      `.abyss-tg-block-continuation[data-tg-segment-date="${grabbedDate}"]`,
    );
    expect(h.el.querySelector('.abyss-tg-grid-row')).toBe(gridRow);
    expect(replacement).not.toBe(outgoing);
    expect(activeDocument.activeElement).toBe(replacement);
  });

  it.each([
    {
      direction: 'left',
      ordering: 'event-before-result',
      key: 'ArrowLeft',
      originalStart: '2026-07-06',
      originalDue: '2026-07-08',
      updatedStart: '2026-07-05',
      updatedDue: '2026-07-07',
      focusedDate: '2026-07-06',
      nextSegmentDate: '2026-07-05',
      expectedWeekStart: '2026-06-29',
    },
    {
      direction: 'left',
      ordering: 'result-before-event',
      key: 'ArrowLeft',
      originalStart: '2026-07-06',
      originalDue: '2026-07-08',
      updatedStart: '2026-07-05',
      updatedDue: '2026-07-07',
      focusedDate: '2026-07-06',
      nextSegmentDate: '2026-07-05',
      expectedWeekStart: '2026-06-29',
    },
    {
      direction: 'right',
      ordering: 'event-before-result',
      key: 'ArrowRight',
      originalStart: '2026-07-10',
      originalDue: '2026-07-22',
      updatedStart: '2026-07-11',
      updatedDue: '2026-07-23',
      focusedDate: '2026-07-12',
      nextSegmentDate: '2026-07-13',
      expectedWeekStart: '2026-07-13',
    },
    {
      direction: 'right',
      ordering: 'result-before-event',
      key: 'ArrowRight',
      originalStart: '2026-07-10',
      originalDue: '2026-07-22',
      updatedStart: '2026-07-11',
      updatedDue: '2026-07-23',
      focusedDate: '2026-07-12',
      nextSegmentDate: '2026-07-13',
      expectedWeekStart: '2026-07-13',
    },
  ] as const)(
    'follows the exact timed ghost across the Week $direction boundary with $ordering ordering',
    async ({
      ordering,
      key,
      originalStart,
      originalDue,
      updatedStart,
      updatedDue,
      focusedDate,
      nextSegmentDate,
      expectedWeekStart,
    }) => {
      const pending = deferredResult();
      const execute = vi.fn<TaskApplicationApi['execute']>().mockReturnValue(pending.promise);
      const original = task({
        ref: { filePath: 'boundary-span.md', line: 4, revision: 'revision-1' },
        source: { filePath: 'boundary-span.md', line: 4 },
        planning: {
          start: originalStart,
          due: originalDue,
          time: '09:00',
          duration: 60,
        },
      });
      const updated = task({
        ...original,
        ref: { ...original.ref, revision: 'revision-2' },
        planning: {
          start: updatedStart,
          due: updatedDue,
          time: '09:00',
          duration: 60,
        },
      });
      const h = keyboardPanelHarness([original], execute);
      clickCalendarView(h.el, 'Week');
      setCalendarDate(h.panel, moment('2026-07-06', 'YYYY-MM-DD'));
      (h.panel as unknown as { render_abyssPrivate(): void }).render_abyssPrivate();

      const outgoing = h.el.querySelector<HTMLElement>(
        `.abyss-tg-block-continuation[data-tg-segment-date="${focusedDate}"]`,
      );
      if (outgoing == null) throw new Error(`missing outgoing timed ghost ${focusedDate}`);
      outgoing.focus();
      press(outgoing, key);

      let preEventCandidate: HTMLElement | null = null;
      if (ordering === 'event-before-result') {
        h.setSnapshots([updated]);
        h.emit();
        pending.resolve(okTask(updated));
      } else {
        pending.resolve(okTask(updated));
        await flushMicrotasks();
        preEventCandidate = h.el.querySelector<HTMLElement>(
          `.abyss-tg-block[data-tg-segment-date="${nextSegmentDate}"]`,
        );
        h.setSnapshots([updated]);
        h.emit();
      }
      await flushMicrotasks();

      expect(execute.mock.calls[0]?.[0]).toEqual({
        type: 'shift-schedule',
        ref: original.ref,
        days: key === 'ArrowLeft' ? -1 : 1,
      });
      const visibleDates = Array.from(
        h.el.querySelectorAll<HTMLElement>('.abyss-tg-day-column'),
      ).map((column) => column.dataset['tgDate']);
      expect(visibleDates[0]).toBe(expectedWeekStart);
      expect(visibleDates).toContain(nextSegmentDate);
      expect(
        Array.from(h.el.querySelectorAll<HTMLElement>('.abyss-tg-block')).map(
          (block) => block.dataset['tgSegmentDate'],
        ),
      ).toContain(nextSegmentDate);
      const replacement = h.el.querySelector<HTMLElement>(
        `.abyss-tg-block-continuation[data-tg-segment-date="${nextSegmentDate}"]`,
      );
      expect(replacement).not.toBeNull();
      expect(replacement).not.toBe(outgoing);
      if (preEventCandidate != null) expect(replacement).not.toBe(preEventCandidate);
      await vi.waitFor(() => {
        expect(h.el.ownerDocument.activeElement).toBe(replacement);
      });

      h.panel.destroy();
      h.el.remove();
    },
  );

  it('uses the mounted popout document for command origin and restoration through remount', async () => {
    const iframe = activeDocument.body.createEl('iframe');
    const foreignDocument = iframe.contentDocument;
    const foreignWindow = iframe.contentWindow;
    if (foreignDocument == null || foreignWindow == null) throw new Error('missing iframe realm');
    const foreignRealm = foreignWindow as unknown as typeof window;
    // Obsidian extends the host HTMLElement prototype with createDiv/empty/etc. Mirror that
    // prototype chain in jsdom so this is a real foreign-document CenterPanel, not a synthetic
    // event aimed at a main-window panel.
    const prototypePairs: Array<[object, object]> = [
      [HTMLElement.prototype, foreignRealm.HTMLElement.prototype],
      [Element.prototype, foreignRealm.Element.prototype],
      [Node.prototype, foreignRealm.Node.prototype],
    ];
    for (const [source, target] of prototypePairs) {
      for (const name of Object.getOwnPropertyNames(source)) {
        if (name === 'constructor' || name in target) continue;
        const descriptor = Object.getOwnPropertyDescriptor(source, name);
        if (descriptor != null) Object.defineProperty(target, name, descriptor);
      }
    }
    const foreignElementPrototype = foreignRealm.HTMLElement.prototype as unknown as Record<
      string,
      unknown
    >;
    const createEl = function (
      this: HTMLElement,
      tag: string,
      options: { cls?: string | string[]; text?: string; attr?: Record<string, string> } = {},
    ): HTMLElement {
      const child = this.ownerDocument.createElementNS('http://www.w3.org/1999/xhtml', tag);
      const classes = Array.isArray(options.cls) ? options.cls : options.cls?.split(' ');
      if (classes != null) child.classList.add(...classes.filter(Boolean));
      if (options.text !== undefined) child.textContent = options.text;
      for (const [name, value] of Object.entries(options.attr ?? {}))
        child.setAttribute(name, value);
      this.append(child);
      return child;
    };
    Object.defineProperties(foreignElementPrototype, {
      createEl: { configurable: true, value: createEl },
      createDiv: {
        configurable: true,
        value(
          this: HTMLElement,
          value:
            string | { cls?: string | string[]; text?: string; attr?: Record<string, string> } = {},
        ) {
          return createEl.call(this, 'div', typeof value === 'string' ? { cls: value } : value);
        },
      },
      createSpan: {
        configurable: true,
        value(
          this: HTMLElement,
          value:
            string | { cls?: string | string[]; text?: string; attr?: Record<string, string> } = {},
        ) {
          return createEl.call(this, 'span', typeof value === 'string' ? { cls: value } : value);
        },
      },
    });

    const pending = deferredResult();
    const execute = vi.fn<TaskApplicationApi['execute']>().mockReturnValue(pending.promise);
    const original = keyboardSnapshot(TODAY);
    const updated = keyboardSnapshot(TODAY, '09:05', original.source.filePath, 'revision-2');
    const h = keyboardPanelHarness([original], execute, foreignDocument);
    try {
      clickCalendarView(h.el, 'Day');
      const block = timedBlock(h.el);
      expect(block).not.toBeInstanceOf(HTMLElement);
      expect(block).toBeInstanceOf(foreignRealm.HTMLElement);
      block.focus();
      expect(foreignDocument.activeElement).toBe(block);
      press(block, 'ArrowDown');
      expect(execute).toHaveBeenCalledOnce();
      const pendingFocus = pendingTimedBlockFocusOf(h.panel);
      expect(pendingFocus?.originElement).toBe(block);

      h.setSnapshots([updated]);
      h.emit();
      pending.resolve(okTask(updated));
      await flushMicrotasks();

      const remounted = timedBlock(h.el);
      expect(remounted).not.toBe(block);
      await vi.waitFor(() => {
        expect(foreignDocument.activeElement).toBe(remounted);
      });
    } finally {
      h.panel.destroy();
      iframe.remove();
    }
  });

  it.each(['window loss', 'detached target', 'foreign document'])(
    'cancels pending keyboard ownership on blur to %s',
    async (destination) => {
      const pending = deferredResult();
      const execute = vi.fn<TaskApplicationApi['execute']>().mockReturnValue(pending.promise);
      const original = keyboardSnapshot(TODAY);
      const tomorrow = moment(TODAY).add(1, 'day').format('YYYY-MM-DD');
      const updated = keyboardSnapshot(tomorrow, '09:00', original.source.filePath, 'revision-2');
      const h = keyboardPanelHarness([original], execute);
      clickCalendarView(h.el, 'Day');
      const block = timedBlock(h.el);
      block.focus();
      press(block, 'ArrowRight');

      const ownerWindow = expectDefined(h.el.ownerDocument.defaultView);
      let relatedTarget: EventTarget | null = null;
      if (destination === 'detached target') relatedTarget = ownerWindow.createEl('button');
      else if (destination === 'foreign document')
        relatedTarget = h.el.ownerDocument.implementation.createHTMLDocument().body;
      ownerWindow.dispatchEvent(new ownerWindow.FocusEvent('blur', { relatedTarget }));
      h.setSnapshots([updated]);
      h.emit();
      pending.resolve(okTask(updated));
      await flushMicrotasks();

      expect(h.el.querySelector('.abyss-tg-day-column')?.getAttribute('data-tg-date')).toBe(TODAY);
      expect(h.el.ownerDocument.activeElement).not.toBe(block);
      expect(h.el.ownerDocument.activeElement?.classList.contains('abyss-tg-block')).not.toBe(true);
    },
  );

  it('retains a special-path locator across two remounts and focuses only the newest connected block', async () => {
    const pending = deferredResult();
    const execute = vi.fn<TaskApplicationApi['execute']>().mockReturnValue(pending.promise);
    const original = keyboardSnapshot(TODAY);
    const updated = keyboardSnapshot(TODAY, '09:05', original.source.filePath, 'revision-2');
    const h = keyboardPanelHarness([original], execute);
    clickCalendarView(h.el, 'Day');

    const outgoing = timedBlock(h.el);
    outgoing.focus();
    press(outgoing, 'ArrowDown');
    expect(execute).toHaveBeenCalledOnce();

    h.setSnapshots([]);
    h.emit();
    calendarOf(h.panel).render(h.el);
    expect(outgoing.isConnected).toBe(false);
    h.setSnapshots([updated]);
    h.emit();
    calendarOf(h.panel).render(h.el);
    pending.resolve(okTask(updated));
    await flushMicrotasks();

    const connected = timedBlock(h.el);
    expect(connected).not.toBe(outgoing);
    expect(connected.isConnected).toBe(true);
    expect(activeDocument.activeElement).toBe(connected);
    expect(connected.classList.contains('is-selected')).toBe(true);
  });

  it('keeps vertical moves and duration changes on the same Day date', async () => {
    let current = keyboardSnapshot(TODAY);
    const execute = vi.fn<TaskApplicationApi['execute']>().mockImplementation(async (command) => {
      const revision = `revision-${execute.mock.calls.length + 1}`;
      const isTaskPatch = command.type === 'patch' && command.target.type === 'task';
      const nextTime =
        isTaskPatch && command.patch.time?.type === 'set'
          ? command.patch.time.value
          : current.planning.time;
      const nextDuration =
        isTaskPatch && 'duration' in command.patch && command.patch.duration.type === 'set'
          ? command.patch.duration.value
          : current.planning.duration;
      current = task({
        ...current,
        ref: { ...current.ref, revision },
        planning: {
          ...current.planning,
          ...(nextTime === undefined ? {} : { time: nextTime }),
          ...(nextDuration === undefined ? {} : { duration: nextDuration }),
        },
      });
      h.setSnapshots([current]);
      h.emit();
      return okTask(current);
    });
    const h = keyboardPanelHarness([current], execute);
    clickCalendarView(h.el, 'Day');
    const dateBefore = h.el.querySelector('.abyss-tg-day-column')?.getAttribute('data-tg-date');

    let block = timedBlock(h.el);
    block.focus();
    press(block, 'ArrowDown');
    await flushMicrotasks();
    block = timedBlock(h.el);
    press(block, 'ArrowDown', true);
    await flushMicrotasks();

    expect(execute).toHaveBeenCalledTimes(2);
    expect(h.el.querySelector('.abyss-tg-day-column')?.getAttribute('data-tg-date')).toBe(
      dateBefore,
    );
    expect(activeDocument.activeElement).toBe(timedBlock(h.el));
  });

  it('follows a successful horizontal move in Day view and restores focus there', async () => {
    vi.useFakeTimers();
    const tomorrow = moment(TODAY).add(1, 'day').format('YYYY-MM-DD');
    const original = keyboardSnapshot(TODAY);
    const updated = keyboardSnapshot(tomorrow, '09:00', original.source.filePath, 'revision-2');
    const execute = vi.fn<TaskApplicationApi['execute']>().mockImplementation(async () => {
      h.setSnapshots([updated]);
      h.emit();
      return okTask(updated);
    });
    const h = keyboardPanelHarness([original], execute);
    clickCalendarView(h.el, 'Day');
    const block = timedBlock(h.el);
    block.focus();
    press(block, 'ArrowRight');
    await execute.mock.results[0]?.value;
    // Settle receipt/publication jobs without advancing a deferred focus timer.
    await flushPromiseJobsUntil(
      () => h.el.querySelector('.abyss-tg-day-column')?.getAttribute('data-tg-date') === tomorrow,
    );

    expect(h.el.querySelector('.abyss-tg-day-column')?.getAttribute('data-tg-date')).toBe(tomorrow);
    const movedBlock = timedBlock(h.el);
    expect(activeDocument.activeElement).toBe(movedBlock);

    vi.runOnlyPendingTimers();

    expect(activeDocument.activeElement).toBe(movedBlock);
  });

  it('retains sequence ownership through an intermediate remount and follows two rapid Day moves', async () => {
    const first = deferredResult();
    const second = deferredResult();
    const execute = vi
      .fn<TaskApplicationApi['execute']>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const dayOne = keyboardSnapshot(TODAY);
    const dayTwoDate = moment(TODAY).add(1, 'day').format('YYYY-MM-DD');
    const dayThreeDate = moment(TODAY).add(2, 'days').format('YYYY-MM-DD');
    const dayTwo = keyboardSnapshot(dayTwoDate, '09:00', dayOne.source.filePath, 'revision-2');
    const dayThree = keyboardSnapshot(dayThreeDate, '09:00', dayOne.source.filePath, 'revision-3');
    const h = keyboardPanelHarness([dayOne], execute);
    clickCalendarView(h.el, 'Day');
    const patch = vi.spyOn(TodayView.prototype, 'patch');

    const block = timedBlock(h.el);
    block.focus();
    press(block, 'ArrowRight');
    press(block, 'ArrowRight');
    expect(execute).toHaveBeenCalledOnce();

    h.setSnapshots([dayTwo]);
    h.emit();
    first.resolve(okTask(dayTwo));
    await vi.waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(2);
    });
    await flushMicrotasks();
    expect(h.el.querySelector('.abyss-tg-day-column')?.getAttribute('data-tg-date')).toBe(
      dayTwoDate,
    );

    h.setSnapshots([dayThree]);
    h.emit();
    second.resolve(okTask(dayThree));
    await flushMicrotasks();

    expect(h.el.querySelector('.abyss-tg-day-column')?.getAttribute('data-tg-date')).toBe(
      dayThreeDate,
    );
    expect(patch).not.toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(activeDocument.activeElement).toBe(timedBlock(h.el));
    });
    patch.mockRestore();
  });

  it('keeps Week anchored for an in-range move and follows only after crossing its visible edge', async () => {
    const weekStart = moment().startOf('isoWeek');
    const inside = localDate(weekStart.clone().add(2, 'days').format('YYYY-MM-DD'));
    const nextInside = localDate(weekStart.clone().add(3, 'days').format('YYYY-MM-DD'));
    const edge = localDate(weekStart.clone().add(6, 'days').format('YYYY-MM-DD'));
    const outside = localDate(weekStart.clone().add(7, 'days').format('YYYY-MM-DD'));
    let current = keyboardSnapshot(inside);
    const execute = vi.fn<TaskApplicationApi['execute']>().mockImplementation(async () => {
      const nextDate = current.planning.due === inside ? nextInside : outside;
      current = keyboardSnapshot(
        nextDate,
        '09:00',
        current.source.filePath,
        `revision-${execute.mock.calls.length + 1}`,
      );
      h.setSnapshots([current]);
      h.emit();
      return okTask(current);
    });
    const h = keyboardPanelHarness([current], execute);
    clickCalendarView(h.el, 'Week');
    const originalDates = Array.from(
      h.el.querySelectorAll<HTMLElement>('.abyss-tg-day-column'),
    ).map((column) => column.dataset['tgDate']);

    let block = timedBlock(h.el);
    block.focus();
    press(block, 'ArrowRight');
    await flushMicrotasks();
    expect(
      Array.from(h.el.querySelectorAll<HTMLElement>('.abyss-tg-day-column')).map(
        (column) => column.dataset['tgDate'],
      ),
    ).toEqual(originalDates);

    current = keyboardSnapshot(edge, '09:00', current.source.filePath, 'revision-edge');
    h.setSnapshots([current]);
    h.emit();
    await flushMicrotasks();
    block = timedBlock(h.el);
    block.focus();
    press(block, 'ArrowRight');
    await flushMicrotasks();
    const followedDates = Array.from(
      h.el.querySelectorAll<HTMLElement>('.abyss-tg-day-column'),
    ).map((column) => column.dataset['tgDate']);
    expect(followedDates).toContain(outside);
    expect(followedDates).not.toEqual(originalDates);
  });

  it('follows ArrowRight across the exact Dec/Jan week boundary and restores focus', async () => {
    const original = keyboardSnapshot('2026-01-04');
    const updated = keyboardSnapshot('2026-01-05', '09:00', original.source.filePath, 'revision-2');
    const execute = vi.fn<TaskApplicationApi['execute']>().mockImplementation(async () => {
      h.setSnapshots([updated]);
      h.emit();
      return okTask(updated);
    });
    const h = keyboardPanelHarness([original], execute);
    clickCalendarView(h.el, 'Week');
    setCalendarDate(h.panel, moment('2025-12-29', 'YYYY-MM-DD'));
    (h.panel as unknown as { render_abyssPrivate(): void }).render_abyssPrivate();

    expect(
      Array.from(h.el.querySelectorAll<HTMLElement>('.abyss-tg-day-column')).map(
        (column) => column.dataset['tgDate'],
      ),
    ).toEqual([
      '2025-12-29',
      '2025-12-30',
      '2025-12-31',
      '2026-01-01',
      '2026-01-02',
      '2026-01-03',
      '2026-01-04',
    ]);
    const block = timedBlock(h.el);
    block.focus();
    press(block, 'ArrowRight');
    await flushMicrotasks();

    const followedDates = Array.from(
      h.el.querySelectorAll<HTMLElement>('.abyss-tg-day-column'),
    ).map((column) => column.dataset['tgDate']);
    expect(followedDates).toEqual([
      '2026-01-05',
      '2026-01-06',
      '2026-01-07',
      '2026-01-08',
      '2026-01-09',
      '2026-01-10',
      '2026-01-11',
    ]);
    await vi.waitFor(() => {
      expect(h.el.ownerDocument.activeElement).toBe(timedBlock(h.el));
    });
  });

  it('does not let task A late completion navigate or focus after task B owns the queue', async () => {
    const first = deferredResult();
    const second = deferredResult();
    const execute = vi
      .fn<TaskApplicationApi['execute']>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const taskA = keyboardSnapshot(TODAY, '09:00', 'a.md');
    const taskB = keyboardSnapshot(TODAY, '10:00', 'b.md');
    const h = keyboardPanelHarness([taskA, taskB], execute);
    clickCalendarView(h.el, 'Day');

    const blockA = timedBlock(h.el, 'a.md');
    blockA.focus();
    press(blockA, 'ArrowRight');
    const blockB = timedBlock(h.el, 'b.md');
    blockB.focus();
    press(blockB, 'ArrowDown');
    first.resolve(
      okTask(
        keyboardSnapshot(moment(TODAY).add(1, 'day').format('YYYY-MM-DD'), '09:00', 'a.md', 'a-2'),
      ),
    );
    await vi.waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(2);
    });
    expect(h.el.querySelector('.abyss-tg-day-column')?.getAttribute('data-tg-date')).toBe(TODAY);
    expect(execute.mock.calls[1]?.[0]).toMatchObject({
      type: 'patch',
      target: { type: 'task', ref: taskB.ref },
      patch: { time: { type: 'set', value: '10:05' } },
    });

    const updatedB = keyboardSnapshot(TODAY, '10:05', 'b.md', 'b-2');
    h.setSnapshots([taskA, updatedB]);
    h.emit();
    second.resolve(okTask(updatedB));
    await flushPromiseJobsUntil(() => timedBlock(h.el, 'b.md') !== blockB);
    expect(activeDocument.activeElement).toBe(timedBlock(h.el, 'b.md'));
  });

  it('invalidates task A focus ownership as soon as a newer task B receives focus', async () => {
    const pending = deferredResult();
    const execute = vi.fn<TaskApplicationApi['execute']>().mockReturnValue(pending.promise);
    const taskA = keyboardSnapshot(TODAY, '09:00', 'a.md');
    const taskB = keyboardSnapshot(TODAY, '10:00', 'b.md');
    const h = keyboardPanelHarness([taskA, taskB], execute);
    clickCalendarView(h.el, 'Day');

    const blockA = timedBlock(h.el, 'a.md');
    blockA.focus();
    press(blockA, 'ArrowRight');
    const blockB = timedBlock(h.el, 'b.md');
    blockB.focus();
    pending.resolve(
      okTask(
        keyboardSnapshot(moment(TODAY).add(1, 'day').format('YYYY-MM-DD'), '09:00', 'a.md', 'a-2'),
      ),
    );
    await flushMicrotasks();

    expect(h.el.querySelector('.abyss-tg-day-column')?.getAttribute('data-tg-date')).toBe(TODAY);
    expect(activeDocument.activeElement).toBe(blockB);
  });

  it('retains focus until publication commits and does not steal it after settlement', async () => {
    const pending = deferredResult();
    const execute = vi.fn<TaskApplicationApi['execute']>().mockReturnValue(pending.promise);
    const original = keyboardSnapshot(TODAY);
    const updated = keyboardSnapshot(TODAY, '09:05', original.source.filePath, 'revision-2');
    const h = keyboardPanelHarness([original], execute);
    clickCalendarView(h.el, 'Day');

    const gridRow = h.el.querySelector('.abyss-tg-grid-row');
    const block = timedBlock(h.el);
    block.focus();
    press(block, 'ArrowDown');
    h.setSnapshots([updated]);
    h.emit();
    await flushMicrotasks();
    expect(h.el.querySelector('.abyss-tg-grid-row')).toBe(gridRow);
    expect(timedBlock(h.el)).toBe(block);
    expect(activeDocument.activeElement).toBe(block);

    pending.resolve(okTask(updated));
    await flushMicrotasks();
    expect(timedBlock(h.el)).not.toBe(block);
    expect(activeDocument.activeElement).toBe(timedBlock(h.el));

    const other = expectDefined(h.el.querySelector<HTMLElement>('.abyss-cal-nav-today'));
    other.focus();
    h.emit();
    await flushMicrotasks();

    expect(activeDocument.activeElement).toBe(other);
  });

  it('abandons an in-flight sequence when focus moves to a non-task calendar control', async () => {
    const pending = deferredResult();
    const execute = vi.fn<TaskApplicationApi['execute']>().mockReturnValue(pending.promise);
    const original = keyboardSnapshot(TODAY);
    const tomorrow = moment(TODAY).add(1, 'day').format('YYYY-MM-DD');
    const updated = keyboardSnapshot(tomorrow, '09:00', original.source.filePath, 'revision-2');
    const h = keyboardPanelHarness([original], execute);
    clickCalendarView(h.el, 'Day');

    const block = timedBlock(h.el);
    block.focus();
    press(block, 'ArrowRight');
    const toolbarControl = expectDefined(h.el.querySelector<HTMLElement>('.abyss-cal-nav-today'));
    toolbarControl.focus();
    h.setSnapshots([updated]);
    h.emit();
    expect(toolbarControl.isConnected).toBe(true);
    expect(activeDocument.activeElement).toBe(toolbarControl);

    pending.resolve(okTask(updated));
    await flushMicrotasks();

    expect(h.el.querySelector('.abyss-tg-day-column')?.getAttribute('data-tg-date')).toBe(TODAY);
    expect(activeDocument.activeElement).toBe(toolbarControl);
  });

  it('abandons an in-flight sequence when focus moves to a connected control outside the center pane', async () => {
    const pending = deferredResult();
    const execute = vi.fn<TaskApplicationApi['execute']>().mockReturnValue(pending.promise);
    const original = keyboardSnapshot(TODAY);
    const tomorrow = moment(TODAY).add(1, 'day').format('YYYY-MM-DD');
    const updated = keyboardSnapshot(tomorrow, '09:00', original.source.filePath, 'revision-2');
    const h = keyboardPanelHarness([original], execute);
    clickCalendarView(h.el, 'Day');

    const block = timedBlock(h.el);
    block.focus();
    press(block, 'ArrowRight');
    const externalControl = activeDocument.body.createEl('button');
    try {
      externalControl.focus();
      h.setSnapshots([updated]);
      h.emit();
      pending.resolve(okTask(updated));
      await flushMicrotasks();

      expect(h.el.querySelector('.abyss-tg-day-column')?.getAttribute('data-tg-date')).toBe(TODAY);
      expect(activeDocument.activeElement).toBe(externalControl);
    } finally {
      externalControl.remove();
      h.panel.destroy();
      h.el.remove();
    }
  });

  it('abandons an in-flight sequence for a focused control from another window realm', async () => {
    const pending = deferredResult();
    const execute = vi.fn<TaskApplicationApi['execute']>().mockReturnValue(pending.promise);
    const original = keyboardSnapshot(TODAY);
    const tomorrow = moment(TODAY).add(1, 'day').format('YYYY-MM-DD');
    const updated = keyboardSnapshot(tomorrow, '09:00', original.source.filePath, 'revision-2');
    const addSpy = vi.spyOn(activeDocument, 'addEventListener');
    const h = keyboardPanelHarness([original], execute);
    const registration = addSpy.mock.calls.find(([type]) => type === 'focusin');
    addSpy.mockRestore();
    if (registration == null) throw new Error('missing CenterPanel focusin registration');
    clickCalendarView(h.el, 'Day');

    const iframe = activeDocument.body.createEl('iframe');
    const foreignDocument = iframe.contentDocument;
    const foreignWindow = iframe.contentWindow;
    if (foreignDocument == null || foreignWindow == null) throw new Error('missing iframe realm');
    const externalControl = foreignDocument.createElementNS(
      'http://www.w3.org/1999/xhtml',
      'button',
    );
    foreignDocument.body.append(externalControl);
    expect(externalControl).not.toBeInstanceOf(HTMLElement);

    try {
      const block = timedBlock(h.el);
      block.focus();
      press(block, 'ArrowRight');
      externalControl.focus();
      const ForeignFocusEvent = (foreignWindow as unknown as { FocusEvent: typeof FocusEvent })
        .FocusEvent;
      const foreignFocus = new ForeignFocusEvent('focusin', { bubbles: true });
      externalControl.dispatchEvent(foreignFocus);
      // A real Obsidian popout owns its own document listener. Calling the captured listener
      // with the iframe event models that dispatch while retaining a genuinely foreign-realm
      // event target (the regression is specifically the global HTMLElement instanceof check).
      const listener = registration[1] as EventListener;
      listener(foreignFocus);

      h.setSnapshots([updated]);
      h.emit();
      pending.resolve(okTask(updated));
      await flushMicrotasks();

      expect(h.el.querySelector('.abyss-tg-day-column')?.getAttribute('data-tg-date')).toBe(TODAY);
      expect(foreignDocument.activeElement).toBe(externalControl);
      expect(activeDocument.activeElement?.classList.contains('abyss-tg-block')).not.toBe(true);
    } finally {
      iframe.remove();
      h.panel.destroy();
      h.el.remove();
    }
  });

  it('removes its document focus ownership listener on destroy', () => {
    const addSpy = vi.spyOn(activeDocument, 'addEventListener');
    const removeSpy = vi.spyOn(activeDocument, 'removeEventListener');
    const addWindowSpy = vi.spyOn(window, 'addEventListener');
    const removeWindowSpy = vi.spyOn(window, 'removeEventListener');
    try {
      const h = keyboardPanelHarness([keyboardSnapshot(TODAY)], vi.fn());
      const registration = addSpy.mock.calls.find(([type]) => type === 'focusin');
      const blurRegistration = addWindowSpy.mock.calls.find(([type]) => type === 'blur');
      expect(registration).toBeDefined();
      expect(blurRegistration).toBeDefined();

      h.panel.destroy();

      expect(
        removeSpy.mock.calls.some(
          ([type, listener, options]) =>
            type === 'focusin' && listener === registration?.[1] && options === registration[2],
        ),
      ).toBe(true);
      expect(
        removeWindowSpy.mock.calls.some(
          ([type, listener, options]) =>
            type === 'blur' &&
            listener === blurRegistration?.[1] &&
            options === blurRegistration[2],
        ),
      ).toBe(true);
      h.el.remove();
    } finally {
      addSpy.mockRestore();
      removeSpy.mockRestore();
      addWindowSpy.mockRestore();
      removeWindowSpy.mockRestore();
    }
  });

  it('clears focus ownership when a clamped command executes without changing the task', async () => {
    const pending = deferredResult();
    const execute = vi.fn<TaskApplicationApi['execute']>().mockReturnValue(pending.promise);
    const original = keyboardSnapshot(TODAY, '00:00');
    const h = keyboardPanelHarness([original], execute);
    clickCalendarView(h.el, 'Day');

    const block = timedBlock(h.el);
    block.focus();
    press(block, 'ArrowUp');
    pending.resolve(okTaskUnchanged(original));
    await flushMicrotasks();

    const nav = expectDefined(h.el.querySelector<HTMLElement>('.abyss-cal-nav-today'));
    nav.focus();
    h.emit();
    await flushMicrotasks();

    expect(activeDocument.activeElement).toBe(nav);

    const current = timedBlock(h.el);
    current.focus();
    h.emit();
    await flushMicrotasks();

    const remounted = timedBlock(h.el);
    expect(remounted).not.toBe(current);
    expect(activeDocument.activeElement).toBe(remounted);
  });

  it.each([
    ['0000-01-01', 'ArrowLeft'],
    ['9999-12-31', 'ArrowRight'],
  ] as const)(
    'does not retain focus ownership for an unexecutable %s boundary extension',
    async (date, key) => {
      const execute = vi.fn<TaskApplicationApi['execute']>();
      const snapshot = keyboardSnapshot(date);
      const h = keyboardPanelHarness([snapshot], execute);
      setCalendarViewType(h.panel, 'today');
      setCalendarDate(h.panel, moment(date, 'YYYY-MM-DD'));
      h.panel.refresh();

      const block = timedBlock(h.el);
      block.focus();
      press(block, key, true);
      expect(execute).not.toHaveBeenCalled();
      const other = expectDefined(h.el.querySelector<HTMLElement>('.abyss-cal-nav-today'));
      other.focus();
      h.emit();
      await flushMicrotasks();

      expect(activeDocument.activeElement).toBe(other);
    },
  );

  it.each([
    ['0000-01-01', 'ArrowLeft'],
    ['9999-12-31', 'ArrowRight'],
  ] as const)(
    'clears focus ownership when an in-flight command is followed by an unexecutable %s boundary intent',
    async (date, key) => {
      const pending = deferredResult();
      const execute = vi.fn<TaskApplicationApi['execute']>().mockReturnValue(pending.promise);
      const snapshot = keyboardSnapshot(date);
      const h = keyboardPanelHarness([snapshot], execute);
      setCalendarViewType(h.panel, 'today');
      setCalendarDate(h.panel, moment(date, 'YYYY-MM-DD'));
      h.panel.refresh();

      const block = timedBlock(h.el);
      block.focus();
      press(block, 'ArrowDown');
      press(block, key, true);
      expect(execute).toHaveBeenCalledOnce();
      pending.resolve(okTaskUnchanged(snapshot));
      await flushMicrotasks();
      expect(execute).toHaveBeenCalledOnce();

      const nav = expectDefined(h.el.querySelector<HTMLElement>('.abyss-cal-nav-today'));
      nav.focus();
      h.emit();
      await flushMicrotasks();

      expect(activeDocument.activeElement).toBe(nav);
    },
  );

  it('retains focus ownership when an earlier command changed and the final command is a no-op', async () => {
    const first = deferredResult();
    const second = deferredResult();
    const execute = vi
      .fn<TaskApplicationApi['execute']>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const original = keyboardSnapshot(TODAY, '00:05');
    const changed = keyboardSnapshot(TODAY, '00:00', original.source.filePath, 'revision-2');
    const h = keyboardPanelHarness([original], execute);
    clickCalendarView(h.el, 'Day');

    const block = timedBlock(h.el);
    block.focus();
    press(block, 'ArrowUp');
    press(block, 'ArrowUp');
    first.resolve(okTask(changed));
    await vi.waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(2);
    });
    second.resolve(okTaskUnchanged(changed));
    await flushMicrotasks();

    h.setSnapshots([changed]);
    h.emit();
    await flushMicrotasks();

    expect(activeDocument.activeElement).toBe(timedBlock(h.el));
  });

  it('preserves an intermediate restoration through two queued no-op results', async () => {
    const first = deferredResult();
    const second = deferredResult();
    const third = deferredResult();
    const execute = vi
      .fn<TaskApplicationApi['execute']>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(third.promise);
    const original = keyboardSnapshot(TODAY, '00:05', 'clamped.md', 'revision-1');
    const boundary = keyboardSnapshot(TODAY, '00:00', 'clamped.md', 'revision-2');
    const h = keyboardPanelHarness([original], execute);
    clickCalendarView(h.el, 'Day');

    const outgoing = timedBlock(h.el);
    outgoing.focus();
    press(outgoing, 'ArrowUp');
    press(outgoing, 'ArrowUp');
    first.resolve(okTask(boundary));
    await vi.waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(2);
    });

    h.setSnapshots([boundary]);
    h.emit();
    await flushMicrotasks();
    const restored = timedBlock(h.el);
    expect(activeDocument.activeElement).toBe(restored);
    press(restored, 'ArrowUp');

    second.resolve(okTaskUnchanged(boundary));
    await vi.waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(3);
    });
    third.resolve(okTaskUnchanged(boundary));
    await flushMicrotasks();

    const nav = expectDefined(h.el.querySelector<HTMLElement>('.abyss-cal-nav-today'));
    nav.focus();
    h.emit();
    await flushMicrotasks();

    expect(activeDocument.activeElement).toBe(nav);
  });

  it('invalidates an intermediate restoration when a later queued result changes', async () => {
    const first = deferredResult();
    const second = deferredResult();
    const third = deferredResult();
    const execute = vi
      .fn<TaskApplicationApi['execute']>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(third.promise);
    const original = keyboardSnapshot(TODAY, '00:05', 'clamped.md', 'revision-1');
    const boundary = keyboardSnapshot(TODAY, '00:00', 'clamped.md', 'revision-2');
    const final = keyboardSnapshot(TODAY, '00:05', 'clamped.md', 'revision-3');
    const h = keyboardPanelHarness([original], execute);
    clickCalendarView(h.el, 'Day');

    const outgoing = timedBlock(h.el);
    outgoing.focus();
    press(outgoing, 'ArrowUp');
    press(outgoing, 'ArrowUp');
    first.resolve(okTask(boundary));
    await vi.waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(2);
    });

    h.setSnapshots([boundary]);
    h.emit();
    await flushMicrotasks();
    const restored = timedBlock(h.el);
    expect(activeDocument.activeElement).toBe(restored);
    press(restored, 'ArrowDown');

    second.resolve(okTaskUnchanged(boundary));
    await vi.waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(3);
    });
    third.resolve(okTask(final));
    await flushMicrotasks();

    h.setSnapshots([final]);
    h.emit();
    await flushMicrotasks();

    expect(activeDocument.activeElement).toBe(timedBlock(h.el));
  });

  it.each([
    ['vertical', 'ArrowDown', TODAY, '09:05'],
    ['horizontal', 'ArrowRight', moment(TODAY).add(1, 'day').format('YYYY-MM-DD'), '09:00'],
  ] as const)(
    'preserves a rebased queue locator when a %s result arrives before the index',
    async (_direction, key, updatedDate, updatedTime) => {
      const pending = deferredResult();
      const execute = vi.fn<TaskApplicationApi['execute']>().mockReturnValue(pending.promise);
      const original = keyboardSnapshot(TODAY, '09:00', 'moved.md', 'revision-1', 4);
      const moved = keyboardSnapshot(updatedDate, updatedTime, 'moved.md', 'revision-2', 5);
      const h = keyboardPanelHarness([original], execute);
      clickCalendarView(h.el, 'Day');

      const outgoing = timedBlock(h.el);
      outgoing.focus();
      press(outgoing, key);
      pending.resolve(okTask(moved));
      await flushMicrotasks();

      h.setSnapshots([moved]);
      h.emit();
      await flushMicrotasks();

      const focused = timedBlock(h.el);
      expect(focused.dataset['abyssTaskLine']).toBe('5');
      expect(activeDocument.activeElement).toBe(focused);
    },
  );

  it.each(['before', 'after'] as const)(
    'retains a changed:false moved-source locator when the index arrives %s the result',
    async (indexOrder) => {
      const pending = deferredResult();
      const execute = vi.fn<TaskApplicationApi['execute']>().mockReturnValue(pending.promise);
      const original = keyboardSnapshot(TODAY, '00:00', 'moved.md', 'revision-1', 4);
      const moved = keyboardSnapshot(TODAY, '00:00', 'moved.md', 'revision-2', 5);
      const h = keyboardPanelHarness([original], execute);
      clickCalendarView(h.el, 'Day');

      const outgoing = timedBlock(h.el);
      outgoing.focus();
      press(outgoing, 'ArrowUp');
      expect(execute).toHaveBeenCalledExactlyOnceWith(
        {
          type: 'patch',
          target: { type: 'task', ref: original.ref },
          patch: { time: { type: 'set', value: '00:00' } },
        },
        { onPreparedPatch: expect.any(Function) as unknown },
      );
      if (indexOrder === 'before') {
        h.setSnapshots([moved]);
        h.emit();
        await flushMicrotasks();
      }

      pending.resolve(okTaskUnchanged(moved));
      await flushMicrotasks();
      if (indexOrder === 'after') {
        h.setSnapshots([moved]);
        h.emit();
        await flushMicrotasks();
      }

      const focused = timedBlock(h.el);
      expect(focused.dataset['abyssTaskLine']).toBe('5');
      expect(activeDocument.activeElement).toBe(focused);

      const nav = expectDefined(h.el.querySelector<HTMLElement>('.abyss-cal-nav-today'));
      nav.focus();
      h.emit();
      await flushMicrotasks();
      expect(activeDocument.activeElement).toBe(nav);
    },
  );

  it('focuses a dirty publication synchronously when changed:false settles', async () => {
    const pending = deferredResult();
    const execute = vi.fn<TaskApplicationApi['execute']>().mockReturnValue(pending.promise);
    const original = keyboardSnapshot(TODAY, '00:00', 'same.md', 'revision-1', 4);
    const rebuilt = keyboardSnapshot(TODAY, '00:00', 'same.md', 'revision-2', 4);
    const h = keyboardPanelHarness([original], execute);
    clickCalendarView(h.el, 'Day');
    vi.useFakeTimers();

    const outgoing = timedBlock(h.el);
    outgoing.focus();
    press(outgoing, 'ArrowUp');
    expect(execute).toHaveBeenCalledExactlyOnceWith(
      {
        type: 'patch',
        target: { type: 'task', ref: original.ref },
        patch: { time: { type: 'set', value: '00:00' } },
      },
      { onPreparedPatch: expect.any(Function) as unknown },
    );
    h.setSnapshots([rebuilt]);
    h.emit();
    expect(outgoing.isConnected).toBe(true);
    pending.resolve(okTaskUnchanged(rebuilt));
    await flushPromiseJobsUntil(() => !outgoing.isConnected);

    const focused = timedBlock(h.el);
    expect(focused).not.toBe(outgoing);
    expect(activeDocument.activeElement).toBe(focused);
  });

  it('restores to an index candidate newer than the committed result revision', async () => {
    const pending = deferredResult();
    const execute = vi.fn<TaskApplicationApi['execute']>().mockReturnValue(pending.promise);
    const original = keyboardSnapshot(TODAY, '09:00', 'newer.md', 'revision-1', 4);
    const returned = keyboardSnapshot(TODAY, '09:05', 'newer.md', 'revision-2', 4);
    const indexed = keyboardSnapshot(TODAY, '09:30', 'newer.md', 'revision-3', 4);
    const h = keyboardPanelHarness([original], execute);
    clickCalendarView(h.el, 'Day');

    const outgoing = timedBlock(h.el);
    outgoing.focus();
    press(outgoing, 'ArrowDown');
    pending.resolve(okTask(returned));
    await flushMicrotasks();

    h.setSnapshots([indexed]);
    h.emit();
    await flushMicrotasks();

    const focused = timedBlock(h.el);
    expect(focused).not.toBe(outgoing);
    expect(activeDocument.activeElement).toBe(focused);
  });

  it('rebases the pending locator when a returned snapshot moves to a new line', async () => {
    const first = deferredResult();
    const second = deferredResult();
    const execute = vi
      .fn<TaskApplicationApi['execute']>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const original = keyboardSnapshot(TODAY, '09:00', 'moved.md', 'revision-1', 4);
    const moved = keyboardSnapshot(TODAY, '09:05', 'moved.md', 'revision-2', 5);
    const final = keyboardSnapshot(TODAY, '09:10', 'moved.md', 'revision-3', 5);
    const h = keyboardPanelHarness([original], execute);
    clickCalendarView(h.el, 'Day');

    const block = timedBlock(h.el);
    block.focus();
    press(block, 'ArrowDown');
    press(block, 'ArrowDown');
    h.setSnapshots([moved]);
    h.emit();
    first.resolve(okTask(moved));
    await vi.waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(2);
    });
    expectRootTaskPatch(expectDefined(execute.mock.calls[1]?.[0]), {
      line: 5,
      revision: 'revision-2',
    });

    h.setSnapshots([final]);
    h.emit();
    second.resolve(okTask(final));
    await flushMicrotasks();

    const focused = timedBlock(h.el);
    expect(focused.dataset['abyssTaskLine']).toBe('5');
    expect(activeDocument.activeElement).toBe(focused);
  });

  it('invalidates an intermediate restored identity before the final moved outcome settles', async () => {
    const first = deferredResult();
    const second = deferredResult();
    const execute = vi
      .fn<TaskApplicationApi['execute']>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const original = keyboardSnapshot(TODAY, '09:00', 'moved.md', 'revision-1', 4);
    const intermediate = keyboardSnapshot(TODAY, '09:05', 'moved.md', 'revision-2', 5);
    const final = keyboardSnapshot(TODAY, '09:10', 'moved.md', 'revision-3', 6);
    const h = keyboardPanelHarness([original], execute);
    clickCalendarView(h.el, 'Day');

    const outgoing = timedBlock(h.el);
    outgoing.focus();
    press(outgoing, 'ArrowDown');
    press(outgoing, 'ArrowDown');
    first.resolve(okTask(intermediate));
    await vi.waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(2);
    });
    h.setSnapshots([intermediate]);
    h.emit();
    await flushMicrotasks();
    expect(activeDocument.activeElement).toBe(timedBlock(h.el));

    second.resolve(okTask(final));
    await flushMicrotasks();
    h.setSnapshots([final]);
    h.emit();
    await flushMicrotasks();

    const focused = timedBlock(h.el);
    expect(focused.dataset['abyssTaskLine']).toBe('6');
    expect(activeDocument.activeElement).toBe(focused);
  });

  it('cancels an aliased sequence when explicit focus moves to a distinct timed block', async () => {
    const first = deferredResult();
    const staleSecond = deferredResult();
    const replacementResult = deferredResult();
    const execute = vi
      .fn<TaskApplicationApi['execute']>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(staleSecond.promise)
      .mockReturnValueOnce(replacementResult.promise);
    const original = keyboardSnapshot(TODAY, '09:00', 'shared.md', 'shared-revision', 4);
    const moved = keyboardSnapshot(TODAY, '09:05', 'shared.md', 'moved-revision', 5);
    const staleFinal = keyboardSnapshot(TODAY, '09:10', 'shared.md', 'stale-revision', 5);
    // Different source bytes require a different revision, including at the same line.
    const replacement = keyboardSnapshot(
      TODAY,
      '14:00',
      'shared.md',
      'replacement-index-revision',
      4,
    );
    const h = keyboardPanelHarness([original], execute);
    clickCalendarView(h.el, 'Day');

    const outgoing = timedBlock(h.el);
    outgoing.focus();
    press(outgoing, 'ArrowDown');
    press(outgoing, 'ArrowDown');
    first.resolve(okTask(moved));
    await vi.waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(2);
    });

    h.setSnapshots([replacement, moved]);
    h.emit();
    calendarOf(h.panel).render(h.el);
    await flushMicrotasks();
    const replacementBlock = expectDefined(
      Array.from(h.el.querySelectorAll<HTMLElement>('.abyss-tg-block')).find(
        (block) => block.dataset['abyssTaskLine'] === '4',
      ),
    );
    replacementBlock.focus();
    press(replacementBlock, 'ArrowDown');

    staleSecond.resolve(okTask(staleFinal));
    await vi.waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(3);
    });
    const replacementCommand = expectRootTaskPatch(expectDefined(execute.mock.calls[2]?.[0]), {
      line: 4,
      revision: 'replacement-index-revision',
    });
    expect(replacementCommand.patch).toEqual({ time: { type: 'set', value: '14:05' } });

    replacementResult.resolve(
      okTask(keyboardSnapshot(TODAY, '14:05', 'shared.md', 'replacement-revision', 4)),
    );
  });

  it.each([
    [4, 'replacement-line-4'],
    [6, 'replacement-line-6'],
  ] as const)(
    'cancels a pre-commit alias when replacement focus at line %i precedes the original result',
    async (replacementLine, replacementRevision) => {
      const originalResult = deferredResult();
      const replacementResult = deferredResult();
      const execute = vi
        .fn<TaskApplicationApi['execute']>()
        .mockReturnValueOnce(originalResult.promise)
        .mockReturnValueOnce(replacementResult.promise);
      const original = keyboardSnapshot(TODAY, '09:00', 'shared.md', 'shared-revision', 4);
      const moved = keyboardSnapshot(TODAY, '09:05', 'shared.md', 'moved-revision', 5);
      const replacement = keyboardSnapshot(
        TODAY,
        '14:00',
        'shared.md',
        replacementRevision,
        replacementLine,
      );
      const h = keyboardPanelHarness([original], execute);
      clickCalendarView(h.el, 'Day');

      const originBlock = timedBlock(h.el);
      originBlock.focus();
      press(originBlock, 'ArrowDown');
      h.setSnapshots([replacement, moved]);
      h.emit();
      calendarOf(h.panel).render(h.el);
      await flushMicrotasks();

      const replacementBlock = expectDefined(
        Array.from(h.el.querySelectorAll<HTMLElement>('.abyss-tg-block')).find(
          (block) => block.dataset['abyssTaskLine'] === String(replacementLine),
        ),
      );
      expect(activeDocument.activeElement).not.toBe(replacementBlock);
      replacementBlock.focus();
      press(replacementBlock, 'ArrowDown');
      originalResult.resolve(okTask(moved));
      await vi.waitFor(() => {
        expect(execute).toHaveBeenCalledTimes(2);
      });

      const replacementCommand = expectRootTaskPatch(expectDefined(execute.mock.calls[1]?.[0]), {
        line: replacementLine,
        revision: replacementRevision,
      });
      expect(replacementCommand.patch).toEqual({ time: { type: 'set', value: '14:05' } });
      replacementResult.resolve(
        okTask(
          keyboardSnapshot(TODAY, '14:05', 'shared.md', 'replacement-revision', replacementLine),
        ),
      );
    },
  );

  it.each(['throw', 'reject'] as const)(
    'clears focus ownership after execute %s and does not refocus on a later emit',
    async (failureMode) => {
      const execute = vi.fn<TaskApplicationApi['execute']>().mockImplementation(() => {
        if (failureMode === 'throw') throw new Error('boom');
        return Promise.reject(new Error('boom'));
      });
      const original = keyboardSnapshot(TODAY);
      const h = keyboardPanelHarness([original], execute);
      clickCalendarView(h.el, 'Day');

      const block = timedBlock(h.el);
      block.focus();
      press(block, 'ArrowDown');
      await flushMicrotasks();
      const other = expectDefined(h.el.querySelector<HTMLElement>('.abyss-cal-nav-today'));
      other.focus();
      h.emit();
      await flushMicrotasks();

      expect(activeDocument.activeElement).toBe(other);
    },
  );

  it('a failed horizontal command neither navigates nor steals focus', async () => {
    const pending = deferredResult();
    const original = keyboardSnapshot(TODAY);
    const execute = vi.fn<TaskApplicationApi['execute']>().mockReturnValue(pending.promise);
    const h = keyboardPanelHarness([original], execute);
    clickCalendarView(h.el, 'Day');
    const block = timedBlock(h.el);
    block.focus();
    press(block, 'ArrowRight');
    const other = expectDefined(h.el.querySelector<HTMLElement>('.abyss-cal-nav-today'));
    other.focus();
    pending.resolve({ type: 'conflict', current: original });
    await flushMicrotasks();

    expect(h.el.querySelector('.abyss-tg-day-column')?.getAttribute('data-tg-date')).toBe(TODAY);
    expect(activeDocument.activeElement).toBe(other);
  });

  it.each(['view', 'mode', 'destroy'] as const)(
    '%s cancellation suppresses every late calendar hook',
    async (kind) => {
      const pending = deferredResult();
      const original = keyboardSnapshot(TODAY);
      const updated = keyboardSnapshot(
        moment(TODAY).add(1, 'day').format('YYYY-MM-DD'),
        '09:00',
        original.source.filePath,
        'revision-2',
      );
      const execute = vi.fn<TaskApplicationApi['execute']>().mockReturnValue(pending.promise);
      const h = keyboardPanelHarness([original], execute);
      clickCalendarView(h.el, 'Day');
      const block = timedBlock(h.el);
      block.focus();
      press(block, 'ArrowRight');

      if (kind === 'view') clickCalendarView(h.el, 'Month');
      else if (kind === 'mode') h.state.set('mode', 'tasks');
      else h.panel.destroy();
      pending.resolve(okTask(updated));
      await flushMicrotasks();

      expect(activeDocument.activeElement?.classList.contains('abyss-tg-block')).toBe(false);
      if (kind === 'view') expect(h.el.querySelector('.abyss-mg-grid')).not.toBeNull();
      if (kind === 'mode') expect(h.el.querySelector('.abyss-center-header')).not.toBeNull();
      if (kind === 'destroy') expect(h.el.children).toHaveLength(0);
    },
  );
});

describe('calendar child day gestures persist on the child', () => {
  it.each([
    {
      method: 'extendToSpan',
      planning: '📅 2026-07-08',
      target: '2026-07-10',
      want: ['🛫 2026-07-08', '📅 2026-07-10'],
    },
    {
      method: 'commitTimedBoundary',
      planning: '🛫 2026-07-08 📅 2026-07-10',
      target: { boundary: 'start', date: '2026-07-07', dayDelta: -1 },
      want: ['🛫 2026-07-07', '📅 2026-07-10'],
    },
    {
      method: 'commitTimedBoundary',
      planning: '🛫 2026-07-08 📅 2026-07-10',
      target: { boundary: 'due', date: '2026-07-11', dayDelta: 1 },
      want: ['🛫 2026-07-08', '📅 2026-07-11'],
    },
    {
      method: 'commitSpanMove',
      planning: '⏳ 2026-07-08 📅 2026-07-12',
      target: { grabbedDate: '2026-07-08', targetDate: '2026-07-10', days: 2 },
      want: ['⏳ 2026-07-10', '📅 2026-07-12'],
    },
    {
      method: 'commitSpanMove',
      planning: '⏳ 2026-07-08',
      target: { grabbedDate: '2026-07-08', targetDate: '2026-07-10', days: 2 },
      want: ['⏳ 2026-07-10'],
    },
    {
      method: 'commitSpanMove',
      planning: '🛫 2026-07-08 📅 2026-07-10',
      target: { grabbedDate: '2026-07-09', targetDate: '2026-07-11', days: 2 },
      want: ['🛫 2026-07-10', '📅 2026-07-12'],
    },
  ])(
    '$method changes only the exact child planning',
    async ({ method, planning, target, want }) => {
      const parent = '- [ ] Parent 📅 2026-07-01';
      const h = await makePanel({
        'child.md': `${parent}\n  - [ ] Child ${planning}\n  - [ ] Sibling\n`,
      });
      const root = expectDefined(h.index.list()[0]);
      const child = expectDefined(root.subtasks[0]);
      const projected = taskSnapshotForCalendarOccurrence(
        expectDefined(
          projectCalendarOccurrences(
            {
              materialized: [{ root, node: child, target: { type: 'subtask', ref: child.ref } }],
              recurringSources: [],
            },
            { from: localDate('2026-07-08'), to: localDate('2026-07-08') },
            { removeScheduledDate: false },
          ).occurrences[0],
        ),
      );
      await calendarCommand<Promise<void>>(h.panel, method, projected, target);
      const file = h.app.vault.getAbstractFileByPath('child.md');
      if (!(file instanceof TFile)) throw new Error('Missing fixture');
      const lines = (await h.app.vault.read(file)).split('\n');
      expect(lines[0]).toBe(parent);
      expect(lines[2]).toBe('  - [ ] Sibling');
      expect(lines[1]).toBe(`  - [ ] Child ${want.join(' ')}`);
      h.panel.destroy();
    },
  );
});

describe('CenterPanel search mode — empty query hint', () => {
  it('renders the hint with the shared center empty-state style', () => {
    const state = new AppState();
    state.set('mode', 'search');
    const panel = makeStaticPanel(state, []);
    try {
      panel.mount(freshContainer());
      const hint = expectDefined(panel['el'].querySelector<HTMLElement>('.abyss-center-empty'));
      expect(hint.textContent).toBe('Type to search tasks…');
      expect(panel['el'].querySelector('.abyss-empty-state')).toBeNull();
    } finally {
      panel.destroy();
    }
  });
});

describe('CenterPanel actual centre focus continuity', () => {
  fixedToday('2026-10-02');
  async function mounted(
    settings: CalendarSettings = DEFAULT_SETTINGS,
    nativeWrites = false,
    outgoing = false,
  ) {
    const before =
      '- [ ] first #task/inbox 📅 2026-10-02\n- [ ] second #task/inbox 📅 2026-10-02\n- [ ] other #task/inbox'.replace(
        'first #',
        outgoing ? 'first [[Alice]] [[Bob]] #' : 'first #',
      );
    const addItem = methodOf(Menu.prototype, 'addItem');
    const add = vi.spyOn(Menu.prototype, 'addItem').mockImplementation(function (this: Menu, cb) {
      return addItem.call(this, (item) => {
        (item as unknown as { dom: HTMLElement }).dom = createDiv();
        cb(item);
      });
    });
    const h = await makePanel(
      { 'focus.md': before },
      settings,
      [{ path: 'focus.md', items: [0, 1, 2].map((line) => ({ task: ' ', parent: -1, line })) }],
      { authority: nativeWrites },
    );
    const process = h.app.vault.process.bind(h.app.vault);
    let tail: Promise<unknown> = Promise.resolve();
    // The host processes a file atomically; the upstream vault mock does not.
    const atomicProcess = nativeWrites
      ? vi.spyOn(h.app.vault, 'process').mockImplementation((file, transform, options) => {
          const pending = tail.then(() => process(file, transform, options));
          tail = pending.catch(() => undefined);
          return pending;
        })
      : undefined;
    const el = document.body.createDiv();
    h.panel.mount(el);
    h.state.set('selectedList', { type: 'project', path: 'focus.md' });
    if (outgoing)
      h.state.set('centerListViewState', {
        ...h.state.get('centerListViewState'),
        groupBy: 'outgoing-link',
      });
    const off = h.index.subscribe(() => {
      h.panel.refresh();
    });
    const cards = () => [...el.querySelectorAll<HTMLElement>('.abyss-task-card')];
    return {
      ...h,
      before,
      el,
      cards,
      cleanup: () => {
        off();
        h.panel.destroy();
        atomicProcess?.mockRestore();
        el.remove();
        add.mockRestore();
      },
    };
  }
  it.each([false, true])(
    'retires selection for a recurring successor even with identical source (%s)',
    async (identical) => {
      // With lifecycle stamps disabled, an undated successor retains the exact source bytes.
      const source = `- [ ] Repeat 🔁 every day 🏁 delete${identical ? '' : ' 📅 2026-10-02'}\n`;
      const h = await makePanel(
        { 'repeat.md': source },
        { ...DEFAULT_SETTINGS, taskLifecycle: { addCreatedDate: false, addCompletionDate: false } },
        [],
        { authority: true },
      );
      const el = document.body.createDiv();
      h.panel.mount(el);
      h.state.set('selectedList', { type: 'project', path: 'repeat.md' });
      try {
        const card = expectDefined(el.querySelector<HTMLElement>('.abyss-task-card'));
        card.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }));
        expect(el.querySelectorAll('.abyss-multi-selected')).toHaveLength(1);
        const original = expectDefined(h.index.list()[0]);
        const result = await h.tasks.execute({
          type: 'toggle-completion',
          target: { type: 'task', ref: original.ref },
        });
        expect(result).toMatchObject({ type: 'ok', outcome: { type: 'recurrence' } });
        expect(h.index.list()[0]?.ref.revision).not.toBe(original.ref.revision);
        if (identical) expect(await readMd(h.app, 'repeat.md')).toBe(source);
        h.panel.refresh();
        await vi.advanceTimersByTimeAsync(25);
        expect(el.querySelectorAll('.abyss-multi-selected')).toHaveLength(0);
      } finally {
        h.panel.destroy();
        el.remove();
      }
    },
  );
  it('returns menus and unrelated publications to Bob, then yields to native note focus', async () => {
    const h = await mounted(DEFAULT_SETTINGS, false, true);
    let menu: Menu | undefined;
    const show = vi.spyOn(Menu.prototype, 'showAtMouseEvent').mockImplementation(function (
      this: Menu,
    ) {
      menu = this.setParentElement(document.body);
      return this;
    });
    const outside = document.body.createEl('input');
    try {
      expect(h.cards()).toHaveLength(4);
      const bob = expectDefined(h.cards()[1]);
      bob.click();
      bob.focus();
      bob.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      expectDefined(menu).hide();
      expect(document.activeElement).toBe(bob);
      expect(h.cards().filter((card) => card.classList.contains('is-selected'))).toEqual([bob]);
      const file = h.app.vault.getAbstractFileByPath('focus.md');
      if (!(file instanceof TFile)) throw new Error('fixture');
      await h.app.vault.process(file, (text) => text.replace('other #', 'other changed #'));
      await vi.advanceTimersByTimeAsync(25);
      const nextBob = expectDefined(h.cards()[1]);
      expect(bob.isConnected).toBe(true);
      expect(document.activeElement).toBe(nextBob);
      nextBob.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      outside.focus();
      expectDefined(menu).hide();
      h.panel.refresh();
      await vi.advanceTimersByTimeAsync(25);
      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
      show.mockRestore();
      h.cleanup();
    }
  });
  it('retains the exact focused root after actual other-root vault publication and ArrowDown', async () => {
    const h = await mounted();
    try {
      const old = expectDefined(h.cards()[0]);
      old.click();
      old.focus();
      const ref = expectDefined(h.index.list()[0]).ref;
      const f = h.app.vault.getAbstractFileByPath('focus.md');
      if (!(f instanceof TFile)) throw new Error('owned file missing');
      await h.app.vault.process(f, (text) => text.replace('other #', 'other changed #'));
      await vi.advanceTimersByTimeAsync(25);
      expect(expectDefined(h.index.list()[0]).ref).toEqual(ref);
      expect(old.isConnected).toBe(true);
      const live = expectDefined(h.cards()[0]);
      expect(document.activeElement).toBe(live);
      live.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      expect(document.activeElement).toBe(h.cards()[1]);
      expect(h.state.get('taskStack')[0]).toEqual(h.index.list()[1]);
      expect(await readMd(h.app, 'focus.md')).toBe(h.before.replace('other #', 'other changed #'));
    } finally {
      h.cleanup();
    }
  });
  it('does not acquire card focus from an outside input on publication', async () => {
    const h = await mounted();
    const outside = document.body.createEl('input');
    try {
      expectDefined(h.cards()[0]).click();
      outside.focus();
      await h.tasks.execute({
        type: 'toggle-completion',
        target: { type: 'task', ref: expectDefined(h.index.list()[2]).ref },
      });
      await vi.advanceTimersByTimeAsync(25);
      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
      h.cleanup();
    }
  });
  it.each(['return', 'outside', 'row-retired'] as const)(
    'keeps asynchronous bulk context-menu focus ownership through %s',
    async (disposition) => {
      const h = await mounted();
      const pending = deferred<void>(),
        entered = deferred<void>();
      const targets = h.panel['taskMenuTargets_abyssPrivate'].bind(h.panel);
      vi.spyOn(h.panel, 'taskMenuTargets_abyssPrivate').mockImplementation(() => {
        const current = targets();
        return {
          ...current,
          resolve: async (signal: AbortSignal) => {
            entered.resolve();
            await pending.promise;
            return current.resolve(signal);
          },
        };
      });
      let menu: Menu | undefined;
      const show = vi.spyOn(Menu.prototype, 'showAtMouseEvent').mockImplementation(function (
        this: Menu,
      ) {
        menu = this.setParentElement(document.body);
        return this;
      });
      const outside = document.body.createEl('input');
      const execute = vi.spyOn(h.tasks, 'execute');
      try {
        const [first, second] = h.cards();
        expectDefined(first).dispatchEvent(
          new MouseEvent('click', { bubbles: true, metaKey: true }),
        );
        expectDefined(second).dispatchEvent(
          new MouseEvent('click', { bubbles: true, metaKey: true }),
        );
        const opener = expectDefined(second);
        opener.focus();
        opener.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        opener.blur();
        const items = (
          expectDefined(menu) as unknown as {
            menuItems__: Array<{ title__: string; onClick__: (event: MouseEvent) => void }>;
          }
        ).menuItems__;
        expectDefined(items.find((item) => item.title__ === 'Tomorrow')).onClick__(
          new MouseEvent('click'),
        );
        await entered.promise;
        expectDefined(menu).hide();
        expect(execute).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(document.body);
        if (disposition === 'outside') outside.focus();
        if (disposition === 'row-retired') {
          h.index.installCommittedContent('focus.md', '- [ ] other #task/inbox');
          await vi.advanceTimersByTimeAsync(25);
          expect(opener.isConnected).toBe(false);
        }
        pending.resolve();
        await vi.advanceTimersByTimeAsync(25);
        if (disposition === 'row-retired') {
          expect(execute).not.toHaveBeenCalled();
          expect(document.activeElement).toBe(document.body);
        } else {
          expect(await readMd(h.app, 'focus.md')).toBe(
            h.before.replaceAll('📅 2026-10-02', '📅 2026-10-03'),
          );
          const live = expectDefined(h.cards().find((card) => card.textContent.includes('second')));
          expect(document.activeElement).toBe(disposition === 'outside' ? outside : live);
        }
      } finally {
        pending.resolve();
        outside.remove();
        show.mockRestore();
        h.cleanup();
      }
    },
  );

  it('returns actual bulk Tomorrow only to the original second opener successor', async () => {
    const h = await mounted();
    let menu: Menu | undefined;
    const show = vi.spyOn(Menu.prototype, 'showAtMouseEvent').mockImplementation(function (
      this: Menu,
    ) {
      menu = this.setParentElement(document.body);
      return this;
    });
    try {
      const first = expectDefined(h.cards()[0]),
        second = expectDefined(h.cards()[1]);
      first.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }));
      second.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }));
      second.focus();
      second.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      const items = (
        expectDefined(menu) as unknown as {
          menuItems__: Array<{ title__: string; onClick__: ((e: MouseEvent) => unknown) | null }>;
        }
      ).menuItems__;
      expectDefined(items.find((i) => i.title__ === 'Tomorrow')?.onClick__)(
        new MouseEvent('click'),
      );
      expectDefined(menu).hide();
      await vi.advanceTimersByTimeAsync(25);
      expect(await readMd(h.app, 'focus.md')).toBe(
        h.before.replaceAll('📅 2026-10-02', '📅 2026-10-03'),
      );
      const live = expectDefined(h.cards().find((c) => c.textContent.includes('second')));
      expect(document.activeElement).toBe(live);
    } finally {
      show.mockRestore();
      h.cleanup();
    }
  });
  it.each([0, 1])(
    'returns bulk pinned add/remove to exact opener %s after real publications',
    async (openerIndex) => {
      const h = await mounted({ ...DEFAULT_SETTINGS, pinnedTags: ['#work'] }, true);
      let menu: Menu | undefined;
      const show = vi.spyOn(Menu.prototype, 'showAtMouseEvent').mockImplementation(function (
        this: Menu,
      ) {
        menu = this.setParentElement(document.body);
        return this;
      });
      const execute = vi.spyOn(h.tasks, 'execute');
      const fallback = vi.fn();
      const observe = (event: KeyboardEvent): void => {
        if (event.key === 'Escape' && !event.defaultPrevented) fallback();
      };
      const ownerWindow = expectDefined(h.el.ownerDocument.defaultView);
      ownerWindow.addEventListener('keydown', observe);
      try {
        expectDefined(h.cards()[2]).click();
        const inspectorRef = expectDefined(h.state.get('taskStack')[0]).ref;
        for (const card of h.cards().slice(0, 2))
          card.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }));
        for (const remove of [false, true]) {
          const held = h.index.list().slice(0, 2);
          const opener = expectDefined(h.cards()[openerIndex]);
          opener.focus();
          opener.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
          const items = (
            expectDefined(menu) as unknown as {
              menuItems__: Array<{
                title__: string;
                onClick__: ((event: MouseEvent) => unknown) | null;
              }>;
            }
          ).menuItems__;
          expectDefined(
            items.find((item) => item.title__ === (remove ? '✓ #work  (2/2)' : '#work  (0/2)'))
              ?.onClick__,
          )(new MouseEvent('click'));
          expectDefined(menu).hide();
          await vi.advanceTimersByTimeAsync(25);

          expect(await readMd(h.app, 'focus.md')).toBe(
            remove
              ? h.before
              : '- [ ] first #task/inbox #work 📅 2026-10-02\n- [ ] second #task/inbox #work 📅 2026-10-02\n- [ ] other #task/inbox',
          );
          expect(execute.mock.calls.slice(remove ? 2 : 0).map(([command]) => command)).toEqual(
            held.map((task) => ({
              type: 'patch',
              target: { type: 'task', ref: task.ref },
              patch: { tags: remove ? { remove: ['#work'] } : { add: ['#work'] } },
            })),
          );
          expect(opener.isConnected).toBe(true);
          expect(document.activeElement).toBe(h.cards()[openerIndex]);
          expect(h.state.get('taskStack')[0]?.ref).toEqual(inspectorRef);
          expect(h.el.querySelectorAll('.abyss-multi-selected')).toHaveLength(2);
        }
        const live = expectDefined(h.cards()[openerIndex]);
        const escape = new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        });
        live.dispatchEvent(escape);
        expect(escape.defaultPrevented).toBe(true);
        expect(h.el.querySelectorAll('.abyss-multi-selected')).toHaveLength(0);
        expect(document.activeElement).toBe(live);
        expect(fallback).not.toHaveBeenCalled();
      } finally {
        ownerWindow.removeEventListener('keydown', observe);
        execute.mockRestore();
        show.mockRestore();
        h.cleanup();
      }
    },
  );

  it.each(['outside', 'opener-failed', 'other-failed'] as const)(
    'preserves bulk pinned focus authority after %s settlement',
    async (disposition) => {
      const h = await mounted({ ...DEFAULT_SETTINGS, pinnedTags: ['#work'] }, true);
      const outside = document.body.createEl('input');
      let menu: Menu | undefined;
      const show = vi.spyOn(Menu.prototype, 'showAtMouseEvent').mockImplementation(function (
        this: Menu,
      ) {
        menu = this.setParentElement(document.body);
        return this;
      });
      const execute = h.tasks.execute.bind(h.tasks);
      const held = deferred<void>();
      let observed = false;
      const submit = vi.spyOn(h.tasks, 'execute').mockImplementation(async (command) => {
        if (command.type === 'patch' && command.target.type === 'task') {
          const line = command.target.ref.line;
          if (
            (disposition === 'opener-failed' && line === 0) ||
            (disposition === 'other-failed' && line === 1)
          )
            return { type: 'io-error', cause: 'repository-error', contentState: 'unchanged' };
          const result = await execute(command);
          if (disposition === 'outside' && line === 0) {
            observed = true;
            await held.promise;
          }
          return result;
        }
        return execute(command);
      });
      try {
        for (const card of h.cards().slice(0, 2))
          card.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }));
        const opener = expectDefined(h.cards()[0]);
        opener.focus();
        opener.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        const items = (
          expectDefined(menu) as unknown as {
            menuItems__: Array<{
              title__: string;
              onClick__: ((event: MouseEvent) => unknown) | null;
            }>;
          }
        ).menuItems__;
        if (disposition === 'opener-failed') opener.blur();
        expectDefined(items.find((item) => item.title__ === '#work  (0/2)')?.onClick__)(
          new MouseEvent('click'),
        );
        expectDefined(menu).hide();
        await vi.advanceTimersByTimeAsync(25);
        if (disposition === 'outside') {
          expect(observed).toBe(true);
          outside.focus();
        }
        held.resolve(undefined);
        await vi.advanceTimersByTimeAsync(25);
        const firstLine =
          disposition === 'opener-failed'
            ? '- [ ] first #task/inbox 📅 2026-10-02'
            : '- [ ] first #task/inbox #work 📅 2026-10-02';
        const secondLine =
          disposition !== 'outside'
            ? '- [ ] second #task/inbox 📅 2026-10-02'
            : '- [ ] second #task/inbox #work 📅 2026-10-02';
        expect(await readMd(h.app, 'focus.md')).toBe(
          `${firstLine}\n${secondLine}\n- [ ] other #task/inbox`,
        );
        const returnedFocus = disposition === 'opener-failed' ? document.body : h.cards()[0];
        expect(document.activeElement).toBe(disposition === 'outside' ? outside : returnedFocus);
        expect(h.el.querySelectorAll('.abyss-multi-selected')).toHaveLength(2);
      } finally {
        held.resolve(undefined);
        submit.mockRestore();
        show.mockRestore();
        outside.remove();
        h.cleanup();
      }
    },
  );

  it('reveals the exact Search destination after list and stack navigation without acquiring focus', async () => {
    const h = await mounted();
    const reveal = vi.spyOn(TaskListSurface.prototype, 'reveal');
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        let height = 900;
        if (this.classList.contains('abyss-task-card')) height = 64;
        if (this.classList.contains('abyss-group-header')) height = 32;
        return new DOMRect(0, 0, 700, height);
      });
    try {
      h.state.set('searchQuery', 'first');
      h.state.set('mode', 'search');
      await vi.advanceTimersByTimeAsync(100);
      await searchUiCompleted(h.el);
      expectDefined(h.el.querySelector<HTMLElement>('.abyss-task-title')).click();
      await vi.advanceTimersByTimeAsync(100);
      await searchUiCompleted(h.el);
      expect(h.state.get('mode')).toBe('tasks');
      expect(h.state.get('selectedList')).toBe('today');
      expect(h.state.get('taskStack')[0]).toEqual(h.index.list()[0]);
      const surface = expectDefined(h.panel['taskSurface_abyssPrivate']);
      const key = expectDefined(surface.search?.order.firstOccurrenceOf('focus.md:0'));
      expect(reveal).toHaveBeenCalledWith(key, { waitForReady: true });
      expect(surface.surface.element(key)?.classList.contains('is-search-revealed')).toBe(true);
      expect(document.activeElement).not.toBe(h.cards()[0]);
    } finally {
      rect.mockRestore();
      reveal.mockRestore();
      h.cleanup();
    }
  });
  it.each(['outside', 'rejected'] as const)(
    'does not return bulk focus after %s settlement',
    async (disposition) => {
      const h = await mounted();
      const outside = document.body.createEl('input');
      let menu: Menu | undefined;
      const show = vi.spyOn(Menu.prototype, 'showAtMouseEvent').mockImplementation(function (
        this: Menu,
      ) {
        menu = this.setParentElement(document.body);
        return this;
      });
      const execute = h.tasks.execute.bind(h.tasks);
      const held = deferred<void>();
      let observed = false;
      const submit = vi.spyOn(h.tasks, 'execute').mockImplementation(async (command) => {
        if (disposition === 'rejected')
          return { type: 'io-error', cause: 'repository-error', contentState: 'unchanged' };
        const result = await execute(command);
        if (!observed) {
          observed = true;
          await held.promise;
        }
        return result;
      });
      try {
        const first = expectDefined(h.cards()[0]),
          second = expectDefined(h.cards()[1]);
        first.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }));
        second.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }));
        second.focus();
        second.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        const items = (
          expectDefined(menu) as unknown as {
            menuItems__: Array<{ title__: string; onClick__: ((e: MouseEvent) => unknown) | null }>;
          }
        ).menuItems__;
        if (disposition === 'rejected') second.blur();
        expectDefined(items.find((i) => i.title__ === 'Tomorrow')?.onClick__)(
          new MouseEvent('click'),
        );
        expectDefined(menu).hide();
        await vi.advanceTimersByTimeAsync(25);
        if (disposition === 'outside') {
          expect(observed).toBe(true);
          outside.focus();
        }
        held.resolve(undefined);
        await vi.advanceTimersByTimeAsync(25);
        expect(document.activeElement).toBe(disposition === 'outside' ? outside : document.body);
        expect(await readMd(h.app, 'focus.md')).toBe(
          disposition === 'outside'
            ? h.before.replaceAll('📅 2026-10-02', '📅 2026-10-03')
            : h.before,
        );
      } finally {
        submit.mockRestore();
        show.mockRestore();
        outside.remove();
        h.cleanup();
      }
    },
  );
  it('returns from real Weekly Save to result successor without changing the second root', async () => {
    const h = await mounted();
    let menu: Menu | undefined;
    const show = vi.spyOn(Menu.prototype, 'showAtMouseEvent').mockImplementation(function (
      this: Menu,
    ) {
      menu = this.setParentElement(document.body);
      return this;
    });
    try {
      const first = expectDefined(h.cards()[0]);
      first.click();
      first.focus();
      first.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      const items = (
        expectDefined(menu) as unknown as {
          menuItems__: Array<{ title__: string; onClick__: ((e: MouseEvent) => unknown) | null }>;
        }
      ).menuItems__;
      expectDefined(items.find((i) => i.title__ === 'Edit repeat…')?.onClick__)(
        new MouseEvent('click'),
      );
      expectDefined(
        document.querySelector<HTMLElement>('[data-recurrence-preset="weekly"]'),
      ).click();
      const save = expectDefined(
        document.querySelector<HTMLButtonElement>('.abyss-recurrence-save'),
      );
      save.focus();
      save.click();
      await vi.advanceTimersByTimeAsync(25);
      expect(await readMd(h.app, 'focus.md')).toBe(
        h.before.replace('first #task/inbox 📅', 'first #task/inbox 🔁 every week on Friday 📅'),
      );
      const live = expectDefined(h.cards()[0]);
      expect(document.activeElement).toBe(live);
      live.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      expect(document.activeElement).toBe(h.cards()[1]);
    } finally {
      show.mockRestore();
      h.cleanup();
    }
  });
});

it('offers readable source-note and outgoing-link controls with explanatory hover text', () => {
  const state = new AppState();
  const panel = makeStaticPanel(state, []);
  const el = document.body.createDiv();
  try {
    panel.mount(el);
    expectDefined(el.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
    const options = [...el.querySelectorAll<HTMLButtonElement>('.abyss-view-state-option')];
    const source = expectDefined(
      options.find((option) => option.textContent.includes('Source note')),
    );
    const outgoing = expectDefined(
      options.find((option) => option.textContent.includes('Outgoing link')),
    );
    expect(source.getAttribute('aria-label')).toContain('containing');
    expect(outgoing.getAttribute('aria-label')).toContain('wiki');
    outgoing.click();
    expect(state.get('centerListViewState').groupBy).toBe('outgoing-link');
  } finally {
    panel.destroy();
    el.remove();
  }
});

it('Statistics evidence property chips explicitly enter Tasks before changing task filters', () => {
  const state = new AppState(),
    settings = structuredClone(DEFAULT_SETTINGS);
  const root = task({ title: 'Scoped evidence', tags: ['#work'] });
  const panel = makeStaticPanel(state, [root], settings);
  state.set('mode', 'statistics');
  const saved = JSON.stringify(settings);
  const renderer = (panel as unknown as { taskCardRenderer_abyssPrivate: TaskCardRenderer })
    .taskCardRenderer_abyssPrivate;
  const container = freshContainer();
  renderer.render(container, root, [], { selected: false, showDelete: false });
  expect(JSON.stringify(settings)).toBe(saved);
  expectDefined(container.querySelector<HTMLElement>('.abyss-task-tag')).click();
  expect(state.get('mode')).toBe('tasks');
  expect(state.get('centerListViewState').filters).toContainEqual({ type: 'tag', value: '#work' });
  panel.destroy();
});

describe('calendar native exact-node drag authority', () => {
  it.each([false, true].flatMap((child) => ['date', 'time'].map((lane) => ({ child, lane }))))(
    'retains native $lane drops for child=$child',
    async ({ child, lane }) => {
      const header = '- [ ] Start only 🛫 2026-10-08';
      const original = child ? `- [ ] Parent\n  ${header}\n` : `${header}\n`;
      const h = await makePanel({ 'native.md': original });
      h.state.set('mode', 'calendar');
      setCalendarViewType(h.panel, 'week');
      setCalendarDate(h.panel, moment('2026-10-08'));
      const container = freshContainer();
      h.panel.mount(container);
      const chip = expectDefined(
        [...container.querySelectorAll<HTMLElement>('.abyss-tg-plain')].find((item) =>
          item.textContent.includes('Start only'),
        ),
      );
      expect(chip.getAttribute('draggable')).toBe('true');
      let serialized = '';
      const transfer = {
        setData: (_format: string, text: string) => {
          serialized = text;
        },
        getData: () => serialized,
        effectAllowed: '',
      };
      const start = new MouseEvent('dragstart', { bubbles: true, cancelable: true });
      Object.defineProperty(start, 'dataTransfer', { value: transfer });
      chip.dispatchEvent(start);
      const payload = expectDefined(h.state.get('draggingTaskNode'));
      expect(payload.task.target.type).toBe(child ? 'subtask' : 'task');
      expect(serialized.startsWith('abyss-calendar:')).toBe(true);
      const selector =
        lane === 'time'
          ? '.abyss-tg-day-column[data-tg-date="2026-10-09"] .abyss-tg-hour-column'
          : '.abyss-tg-allday-cell[data-tg-date="2026-10-09"]';
      const destination = expectDefined(container.querySelector<HTMLElement>(selector));
      const drop = new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 432 });
      Object.defineProperty(drop, 'dataTransfer', { value: transfer });
      destination.dispatchEvent(drop);
      const file = h.app.vault.getAbstractFileByPath('native.md');
      if (!(file instanceof TFile)) throw new Error('missing native fixture');
      const expected =
        lane === 'time'
          ? original.replace('Start only 🛫 2026-10-08', 'Start only ⏰ 09:00 🛫 2026-10-09')
          : original.replace('2026-10-08', '2026-10-09');
      await vi.waitFor(async () => {
        expect(await h.app.vault.read(file)).toBe(expected);
      });
      expect(h.state.get('draggingTaskNode')).toBeNull();
      h.panel.destroy();
      container.remove();
    },
  );
});

describe('default empty-query indexed Upcoming', () => {
  fixedToday('2026-10-06');
  it('uses canonical browse and retains shell owners through filter clear and Date/None changes', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 9, 6, 12));
    const h = await makePanel({ 'daily.md': '- [ ] Range 🛫 2026-10-07 📅 2026-10-09' });
    const el = document.body.createDiv();
    h.state.set('selectedList', 'upcoming');
    h.panel.mount(el);
    try {
      await searchUiCompleted(el);
      const filter = el.querySelector('.abyss-center-search');
      const view = el.querySelector('.abyss-view-state-btn');
      const add = el.querySelector('.abyss-add-task-bar');
      expect(el.querySelectorAll('.abyss-group-header')).toHaveLength(3);
      expect(el.querySelectorAll('.abyss-task-card')).toHaveLength(3);
      expect(el.getAttribute('data-search-logical-results')).toBe('1');
      h.state.set('centerFilter', 'Range');
      await searchUiCompleted(el);
      h.state.set('centerFilter', '');
      await searchUiCompleted(el);
      expect(el.querySelectorAll('.abyss-task-card')).toHaveLength(3);
      expectDefined(el.querySelectorAll<HTMLElement>('.abyss-task-card')[1]).dispatchEvent(
        new MouseEvent('click', { bubbles: true, metaKey: true }),
      );
      expect(el.querySelectorAll('.abyss-multi-selected')).toHaveLength(1);
      h.state.set('centerListViewState', {
        ...h.state.get('centerListViewState'),
        groupBy: 'none',
      });
      await flushMicrotasks();
      expect(el.querySelectorAll('.abyss-task-card')).toHaveLength(1);
      expect(el.querySelectorAll('.abyss-multi-selected')).toHaveLength(0);
      h.state.set('centerListViewState', {
        ...h.state.get('centerListViewState'),
        groupBy: 'date',
      });
      await searchUiCompleted(el);
      expect(el.querySelectorAll('.abyss-task-card')).toHaveLength(3);
      expect(el.querySelector('.abyss-center-search')).toBe(filter);
      expect(el.querySelector('.abyss-view-state-btn')).toBe(view);
      expect(el.querySelector('.abyss-add-task-bar')).toBe(add);
    } finally {
      h.panel.destroy();
      el.remove();
    }
  });
  it('mounts a bounded first window from the complete domain and reaches its last task', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 9, 6, 12));
    const h = await makePanel({ 'full.md': '- [ ] All 🛫 0000-01-01 📅 9999-12-31' });
    const hydrate = vi.spyOn(h.index, 'resolveSearchHits');
    const updates = vi.spyOn(TaskListSurface.prototype, 'update');
    const el = document.body.createDiv();
    prepareTaskPanelViewport(el, true);
    h.state.set('selectedList', 'upcoming');
    h.panel.mount(el);
    try {
      await searchUiCompleted(el);
      const order = expectDefined(updates.mock.lastCall?.[0]);
      expect(order.taskCount).toBeGreaterThan(2_900_000);
      expect(order.rowCount).toBe(order.taskCount * 2);
      expect(order.anchorRanges()).toHaveLength(2);
      expect(el.querySelectorAll('.abyss-task-card').length).toBeLessThan(100);
      expect(hydrate.mock.calls.flatMap(([hits]) => hits).length).toBeLessThan(100);
      const key = expectDefined(order.taskKeyAt(order.taskCount - 1));
      expect(key).toContain('9999-12-31');
      expect(order.rowIndexOf(key)).toBe(order.rowCount - 1);
      expect(updates.mock.lastCall?.[1].indexedHeights).toEqual({ group: 32, task: 64 });
      const file = expectDefined(h.app.vault.getFileByPath('full.md'));
      expect(await h.app.vault.read(file)).toBe('- [ ] All 🛫 0000-01-01 📅 9999-12-31');
      const surface = expectDefined(h.panel['taskSurface_abyssPrivate']).surface;
      surface.reveal(key);
      await vi.waitFor(() => {
        expect(surface.element(key)?.textContent).toContain('All');
      });
      const selection = h.panel['rowSelection_abyssPrivate'];
      const press = (value: string, options: KeyboardEventInit = {}): void => {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, ...options }));
      };
      press('Home');
      expect(selection.focus).toBe(order.taskKeyAt(0));
      press('ArrowDown');
      expect(selection.focus).toBe(order.taskKeyAt(1));
      press('ArrowUp');
      expect(selection.focus).toBe(order.taskKeyAt(0));
      press('End', { shiftKey: true });
      expect(selection.focus).toBe(key);
      expect(selection.size).toBe(order.taskCount);
      expect(selection.selectedNodes(order)).toHaveLength(1);
      expect(selection.selectedNodes(order)[0]?.completion.kind).toBe('allowed');
      press('Home');
      press('a', { metaKey: true });
      expect(selection.size).toBe(order.taskCount);
      const targets = h.panel['taskMenuTargets_abyssPrivate']();
      expect(targets.summaries).toHaveLength(1);
      const selected = await targets.resolve(targets.signal);
      expect(selected).toHaveLength(1);
      const execute = vi.spyOn(h.tasks, 'execute');
      await taskCommandsOf(h.panel).setBulkTaskStatus(selected, 'x');
      expect(execute.mock.calls.filter(([command]) => command.type === 'set-status')).toHaveLength(
        1,
      );
      expect(await h.app.vault.read(file)).toContain('- [x] All');
      expect(await h.app.vault.read(file)).toContain('🛫 0000-01-01 📅 9999-12-31');
      expect(el.querySelectorAll('.abyss-task-card').length).toBeLessThan(100);
      expect(hydrate.mock.calls.flatMap(([hits]) => hits).length).toBeLessThan(200);
    } finally {
      h.panel.destroy();
      el.remove();
    }
  });
});

describe('central task contextmenu lifecycle', () => {
  it('restores card focus without taking outside focus and retires listeners on remount', () => {
    const addItem = methodOf(Menu.prototype, 'addItem');
    const add = vi.spyOn(Menu.prototype, 'addItem').mockImplementation(function (this: Menu, cb) {
      return addItem.call(this, (item) => {
        (item as unknown as { dom: HTMLElement }).dom = createDiv();
        cb(item);
      });
    });
    let menu: Menu | undefined;
    const surfaces: HTMLElement[] = [];
    const show = vi.spyOn(Menu.prototype, 'showAtMouseEvent').mockImplementation(function (
      this: Menu,
    ) {
      menu = this.setParentElement(document.body);
      const surface = (this as unknown as { dom: HTMLElement }).dom;
      surface.addClass('menu');
      surface.createDiv({ cls: 'menu-item', text: 'First action' });
      document.body.append(surface);
      surfaces.push(surface);
      return this;
    });
    const state = new AppState();
    state.set('selectedList', { type: 'project', path: 'f.md' });
    const panel = makeStaticPanel(
      state,
      [task({ tags: ['#Work'] })],
      structuredClone(DEFAULT_SETTINGS),
    );
    const root = document.body.createDiv();
    panel.mount(root);
    const single = vi.spyOn(panel['taskMenus_abyssPrivate'], 'createTaskContextMenu');
    try {
      const card = expectDefined(root.querySelector<HTMLElement>('.abyss-task-card'));
      const openMenu = (opener: HTMLElement) =>
        opener.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      card.focus();
      openMenu(card);
      expect(single).toHaveBeenCalledTimes(1);
      expect(state.get('taskStack')).toEqual([]);
      expect(panel['rowSelection_abyssPrivate'].size).toBe(0);
      expectDefined(menu).hide();
      expect(document.activeElement).toBe(card);
      const outside = document.body.createEl('input');
      openMenu(card);
      outside.focus();
      expectDefined(menu).hide();
      expect(document.activeElement).toBe(outside);
      outside.remove();
      panel.destroy();
      const remount = document.body.createDiv();
      panel.mount(remount);
      openMenu(card);
      expect(single).toHaveBeenCalledTimes(2);
      const retired = expectDefined(remount.querySelector<HTMLElement>('.abyss-task-card'));
      openMenu(retired);
      expect(single).toHaveBeenCalledTimes(3);
      expectDefined(menu).hide();
      panel.destroy();
      openMenu(retired);
      expect(single).toHaveBeenCalledTimes(3);
      remount.remove();
    } finally {
      panel.destroy();
      root.remove();
      add.mockRestore();
      show.mockRestore();
      for (const surface of surfaces) surface.remove();
    }
  });
});

it('central contextmenu preserves exact child menu authority, marker guards and the selected bulk route', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 8, 12));
  const addItem = methodOf(Menu.prototype, 'addItem');
  const add = vi.spyOn(Menu.prototype, 'addItem').mockImplementation(function (this: Menu, cb) {
    return addItem.call(this, (item) => {
      (item as unknown as { dom: HTMLElement }).dom = createDiv();
      cb(item);
    });
  });
  let menu: Menu | undefined;
  const show = vi.spyOn(Menu.prototype, 'showAtMouseEvent').mockImplementation(function (
    this: Menu,
  ) {
    menu = this.setParentElement(document.body);
    return this;
  });
  const settings = structuredClone(DEFAULT_SETTINGS);
  const h = await mountCanonicalSearchUi(
    {
      'a.md':
        '- [ ] Parent #parent 🛫 2026-10-07 📅 2026-10-09\n  - [ ] Child #child 🛫 2026-10-07 📅 2026-10-09',
    },
    settings,
    'tasks',
  );
  const single = vi.spyOn(h.panel['taskMenus_abyssPrivate'], 'createTaskContextMenu');
  const bulk = vi.spyOn(h.panel['taskMenus_abyssPrivate'], 'showBulkContextMenu');
  const execute = vi.spyOn(h.tasks, 'execute');
  try {
    h.state.set('selectedList', 'today');
    await vi.waitFor(() => {
      expect(h.root.querySelectorAll('.abyss-task-card')).toHaveLength(2);
    });
    const cards = [...h.root.querySelectorAll<HTMLElement>('.abyss-task-card')];
    const child = expectDefined(cards.find((card) => card.dataset['line'] === '1'));
    child.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(single.mock.lastCall?.[1]).toMatchObject({
      target: { type: 'subtask' },
      node: { title: 'Child', tags: ['#child'] },
    });
    expect(child.querySelector('[role=checkbox]')?.getAttribute('aria-disabled')).toBe('true');
    const items = (
      expectDefined(menu) as unknown as {
        menuItems__: Array<{ title__: string; disabled: boolean }>;
      }
    ).menuItems__;
    expect(items.find((item) => item.title__ === 'Status')?.disabled).toBe(false);
    expect(items.find((item) => item.title__.startsWith('Archive'))?.disabled).toBe(true);
    expectDefined(menu).hide();
    expectDefined(child.querySelector<HTMLElement>('[role=checkbox]')).click();
    expect(execute).not.toHaveBeenCalled();
    for (const card of cards)
      card.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    const selected = h.panel['rowSelection_abyssPrivate'].size;
    const selection = vi.spyOn(h.panel, 'handleTaskCardClick_abyssPrivate');
    expect(selected).toBe(2);
    child.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(bulk).toHaveBeenCalledTimes(1);
    expect(single).toHaveBeenCalledTimes(1);
    expect(selection).not.toHaveBeenCalled();
    expect(h.panel['rowSelection_abyssPrivate'].size).toBe(selected);
    expectDefined(menu).hide();
  } finally {
    h.dispose();
    add.mockRestore();
    show.mockRestore();
  }
});

describe('CenterPanel finite source occurrence replacement', () => {
  fixedToday('2026-10-02');
  async function mounted(before: string, outgoing = false) {
    const h = await makePanel({ 'identity.md': before }, structuredClone(DEFAULT_SETTINGS), [], {
      authority: true,
    });
    const el = document.body.createDiv();
    prepareTaskPanelViewport(el);
    h.panel.mount(el);
    h.state.set('selectedList', 'today');
    h.state.set('centerListViewState', {
      ...h.state.get('centerListViewState'),
      groupBy: outgoing ? 'outgoing-link' : 'none',
    });
    const off = h.index.subscribe(() => {
      h.panel.refresh();
    });
    const file = h.app.vault.getAbstractFileByPath('identity.md');
    if (!(file instanceof TFile)) throw new Error('Missing finite identity fixture');
    await vi.advanceTimersByTimeAsync(25);
    return {
      ...h,
      el,
      cards: (line: number) => [
        ...el.querySelectorAll<HTMLElement>(`.abyss-task-card[data-line="${line}"]`),
      ],
      replace: async (content: string) => {
        await h.app.vault.modify(file, content);
        h.index.installCommittedContent(file.path, content);
        await vi.advanceTimersByTimeAsync(25);
      },
      cleanup: () => {
        off();
        h.panel.destroy();
        el.remove();
      },
    };
  }
  const subject = '- [ ] Same [[A]] [[B]] ⏳ 2026-10-02';
  const neighbor = '- [ ] Neighbor ⏳ 2026-10-02';
  it.each([
    {
      name: 'child to root',
      before: ['- [ ] Parent', `  ${subject}`, neighbor],
      after: ['- [ ] Parent', subject, neighbor],
      line: 1,
      neighborLine: 2,
      outgoing: false,
    },
    {
      name: 'root to child',
      before: ['- [ ] Parent', subject, neighbor],
      after: ['- [ ] Parent', `  ${subject}`, neighbor],
      line: 1,
      neighborLine: 2,
      outgoing: false,
    },
    {
      name: 'changed child ancestry',
      before: ['- [ ] Outer', '  - [ ] Middle', `    ${subject}`, neighbor],
      after: ['- [ ] Outer', '- [ ] Middle', `  ${subject}`, neighbor],
      line: 2,
      neighborLine: 3,
      outgoing: false,
    },
    {
      name: 'duplicate outgoing child to root',
      before: ['- [ ] Parent', `  ${subject}`, neighbor],
      after: ['- [ ] Parent', subject, neighbor],
      line: 1,
      neighborLine: 2,
      outgoing: true,
    },
  ])('retires exact finite ownership on $name at the same physical key', async (fixture) => {
    const before = `${fixture.before.join('\n')}\n`;
    const after = `${fixture.after.join('\n')}\n`;
    const render = vi
      .spyOn(MarkdownRenderer, 'render')
      .mockImplementation(async (_app, text, holder) => {
        holder.setText(text);
      });
    const h = await mounted(before, fixture.outgoing);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const execute = vi.spyOn(h.tasks, 'execute');
    try {
      const old = h.cards(fixture.line);
      expect(old).toHaveLength(fixture.outgoing ? 2 : 1);
      const frames = old.map((card) => card.parentElement);
      const oldControls = old.flatMap((card) => [
        ...card.querySelectorAll<HTMLElement>('.abyss-task-parent-btn, [role="checkbox"]'),
      ]);
      const untouched = expectDefined(h.cards(fixture.neighborLine)[0]);
      const untouchedControl = untouched.querySelector('[role="checkbox"]');
      old[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }));
      await h.replace(after);
      expect(errors).not.toHaveBeenCalled();
      const live = h.cards(fixture.line);
      expect(live).toHaveLength(old.length);
      expect(live.map((card) => card.parentElement)).toEqual(frames);
      expect(h.cards(fixture.neighborLine)[0]).toBe(untouched);
      expect(untouched.querySelector('[role="checkbox"]')).toBe(untouchedControl);
      expect(h.el.querySelectorAll('.abyss-multi-selected')).toHaveLength(0);
      expect(live.every((card) => card.textContent.includes('Same'))).toBe(true);
      for (const control of oldControls) {
        expect(control.isConnected).toBe(false);
        control.click();
        control.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      }
      await vi.advanceTimersByTimeAsync(25);
      expect(execute).not.toHaveBeenCalled();
      expect(h.el.querySelector('.abyss-status-popover')).toBeNull();
      expect(h.el.querySelector('.abyss-search-revealed')).toBeNull();
      const current = expectDefined(
        h.index.listNodes().find((node) => node.node.title.startsWith('Same')),
      );
      expectDefined(live[0]?.querySelector<HTMLElement>('[role="checkbox"]')).click();
      await vi.advanceTimersByTimeAsync(25);
      expect(execute).toHaveBeenCalledExactlyOnceWith({
        type: 'toggle-completion',
        target: current.target,
      });
      expect(
        h.index.listNodes().find((node) => node.node.title.startsWith('Same'))?.node.status,
      ).toBe('done');
      expect(await readMd(h.app, 'identity.md')).toContain(neighbor);
    } finally {
      h.cleanup();
      render.mockRestore();
      errors.mockRestore();
    }
  });

  it('retains same-node metadata controls, focus, holder and neighboring frame', async () => {
    const before = ['- [ ] Parent', `  ${subject}`, neighbor, ''].join('\n');
    const h = await mounted(before);
    try {
      const card = expectDefined(h.cards(1)[0]);
      const frame = card.parentElement;
      const marker = expectDefined(card.querySelector<HTMLElement>('[role="checkbox"]'));
      const other = expectDefined(h.cards(2)[0]);
      const otherFrame = other.parentElement;
      const updated = before.replace('Same [[A]]', 'Same ⏫ [[A]]');
      await h.replace(updated);
      marker.focus();
      expect(document.activeElement).toBe(marker);
      await h.replace(updated.replace('Neighbor ⏳', 'Neighbor updated ⏳'));
      expect(h.cards(1)[0]).toBe(card);
      expect(card.parentElement).toBe(frame);
      expect(card.querySelector('[role="checkbox"]')).toBe(marker);
      expect(document.activeElement).toBe(marker);
      expect(marker.getAttribute('data-priority')).toBe('B');
      expect(h.cards(2)[0]).toBe(other);
      expect(other.parentElement).toBe(otherFrame);
    } finally {
      h.cleanup();
    }
  });
  it('cancels the replaced card receipt before late Markdown can settle its holder', async () => {
    const oldText = deferred<void>();
    const newText = deferred<void>();
    let calls = 0;
    const render = vi
      .spyOn(MarkdownRenderer, 'render')
      .mockImplementation(async (_app, text, holder) => {
        holder.setText(text);
        if (text !== '**Same**') return;
        if (++calls === 1) {
          await oldText.promise;
          holder.setText('Obsolete text');
          throw new Error('retired source Markdown');
        }
        await newText.promise;
      });
    const before = `- [ ] Parent\n  - [ ] **Same** ⏳ 2026-10-02\n${neighbor}\n`;
    const h = await mounted(before);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const card = expectDefined(h.cards(1)[0]);
      const previous = expectDefined(h.panel['ordinaryCards_abyssPrivate'].get('identity.md:1'));
      const oldReceipt = previous.settled;
      await h.replace(before.replace('  - [ ] **Same**', '- [ ] **Same**'));
      expect(errors).not.toHaveBeenCalled();
      const current = expectDefined(h.panel['ordinaryCards_abyssPrivate'].get('identity.md:1'));
      expect(current).not.toBe(previous);
      expect(current.element).toBe(card);
      expect(await oldReceipt).toEqual({ type: 'cancelled' });
      let settled = false;
      void current.settled.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      oldText.resolve();
      await vi.advanceTimersByTimeAsync(25);
      expect(settled).toBe(false);
      expect(card.textContent).not.toContain('Obsolete text');
      expect(errors).not.toHaveBeenCalled();
      newText.resolve();
      expect(await current.settled).toEqual({ type: 'ready' });
    } finally {
      oldText.resolve();
      newText.resolve();
      h.cleanup();
      render.mockRestore();
      errors.mockRestore();
    }
  });

  it('retires an open grouped context-menu pin and its focus return on identity replacement', async () => {
    const before = ['- [ ] Parent', `  ${subject}`, neighbor, ''].join('\n');
    const h = await mounted(before, true);
    const addItem = methodOf(Menu.prototype, 'addItem');
    const add = vi.spyOn(Menu.prototype, 'addItem').mockImplementation(function (this: Menu, cb) {
      return addItem.call(this, (item) => {
        (item as unknown as { dom: HTMLElement }).dom = createDiv();
        cb(item);
      });
    });
    let menu: Menu | undefined;
    const show = vi.spyOn(Menu.prototype, 'showAtMouseEvent').mockImplementation(function (
      this: Menu,
    ) {
      menu = this.setParentElement(document.body);
      return this;
    });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const card = expectDefined(h.cards(1)[1]);
      const marker = expectDefined(card.querySelector<HTMLElement>('[role="checkbox"]'));
      marker.focus();
      card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      const hide = vi.spyOn(expectDefined(menu), 'hide');
      expect(h.panel['taskInteractionPins_abyssPrivate'].size).toBe(1);
      await h.replace(before.replace(`  ${subject}`, subject));
      expect(errors).not.toHaveBeenCalled();
      expect(hide).toHaveBeenCalledOnce();
      expect(h.panel['taskInteractionPins_abyssPrivate'].size).toBe(0);
      expect(marker.isConnected).toBe(false);
      expect(document.activeElement).not.toBe(marker);
      expect(document.activeElement).not.toBe(card);
      expect(h.cards(1)).toHaveLength(2);
      expect(h.cards(1).every((row) => row.querySelector('.abyss-task-parent-btn') === null)).toBe(
        true,
      );
    } finally {
      h.cleanup();
      show.mockRestore();
      add.mockRestore();
      errors.mockRestore();
    }
  });
});

describe('calendar child inspector and parent navigation', () => {
  fixedToday('2026-10-08');
  const variants = [
    ['Day', '⏳ 2026-10-08 ⏰ 09:00', '.abyss-tg-block'],
    ['Week', '🛫 2026-10-08 📅 2026-10-09 ⏰ 09:00', '.abyss-tg-block-continuation'],
    [
      'Week',
      '🛫 2026-10-07 📅 2026-10-08 ⏰ 09:00',
      '.abyss-tg-block:not(.abyss-tg-block-continuation)',
    ],
    ['Day', '⏳ 2026-10-08', '.abyss-tg-body'],
    ['Day', '⏳ 2026-10-07 📅 2026-10-08', '.abyss-tg-deadline-marker'],
    ['Week', '🛫 2026-10-08 📅 2026-10-10', '.abyss-tg-body'],
    ['Month', '⏳ 2026-10-08', '.abyss-mg-plain'],
    ['Month', '⏳ 2026-10-08 ⏰ 09:00', '.abyss-mg-block-dot'],
    ['Month', '⏳ 2026-10-07 📅 2026-10-08', '.abyss-mg-deadline-marker'],
    ['Month', '🛫 2026-10-08 📅 2026-10-12', '.abyss-tg-body'],
  ] as const;

  async function mounted(planning: string, view: CalendarViewLabel, extra = '') {
    const h = await makePanel(
      {
        'calendar-child.md': `- [ ] Root\n  - [ ] Parent\n    - [/] Child ${planning}\n    - [ ] Child\n${extra}`,
      },
      DEFAULT_SETTINGS,
      [],
      { authority: true },
    );
    const el = document.body.createDiv();
    h.panel.mount(el);
    h.state.set('mode', 'calendar');
    clickCalendarView(el, view);
    return { ...h, el };
  }

  it.each(variants)(
    '%s %s opens the exact child inspector from the real card',
    async (view, planning, selector) => {
      const h = await mounted(planning, view);
      try {
        const card = expectDefined(h.el.querySelector<HTMLElement>(selector));
        card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        const modal = expectDefined(document.querySelector('.abyss-modal'));
        expect(modal).not.toBeNull();
        expect(modal.querySelector('.abyss-right-title')?.textContent).toBe('Child');
        expect(
          modal
            .querySelector('.abyss-inspector-status .abyss-status-marker')
            ?.getAttribute('data-status-type'),
        ).toBe('in-progress');
        expect(modal.querySelector('.abyss-breadcrumb-item')?.textContent).toContain('Parent');
        expectDefined(modal.querySelector<HTMLButtonElement>('[data-inspector-path]')).click();
        expect(
          [...modal.querySelectorAll('.abyss-inspector-path button')].map((e) => e.textContent),
        ).toEqual(['Root', 'Parent']);
        const modalOwner = expectDefined(h.panel['taskModal_abyssPrivate']);
        const selection = expectDefined(modalOwner['innerState_abyssPrivate']).get('taskStack');
        expect(selection.map((node) => node.title)).toEqual(['Root', 'Parent', 'Child']);
        expect(selection[2]?.statusSymbol).toBe('/');
        expect(selection[2]?.planning).toEqual(
          h.index.list()[0]?.subtasks[0]?.subtasks[0]?.planning,
        );
      } finally {
        h.panel.destroy();
        h.el.remove();
      }
    },
  );

  it('child inspector completion changes only that child and keeps its selection after publication', async () => {
    const h = await mounted('⏳ 2026-10-08 ⏰ 09:00', 'Day');
    try {
      expectDefined(h.el.querySelector<HTMLElement>('.abyss-tg-block')).dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
      );
      expectDefined(
        document.querySelector<HTMLElement>(
          '.abyss-modal .abyss-inspector-status .abyss-status-marker',
        ),
      ).click();
      await vi.advanceTimersByTimeAsync(30);
      const lines = (await readMd(h.app, 'calendar-child.md')).split('\n');
      expect(lines[0]).toBe('- [ ] Root');
      expect(lines[1]).toBe('  - [ ] Parent');
      expect(lines[2]).toContain('    - [x] Child');
      expect(lines[3]).toBe('    - [ ] Child');
      const selection = expectDefined(
        expectDefined(h.panel['taskModal_abyssPrivate'])['innerState_abyssPrivate'],
      ).get('taskStack');
      expect(selection.map((node) => node.title)).toEqual(['Root', 'Parent', 'Child']);
      expect(selection[2]?.status).toBe('done');
    } finally {
      h.panel.destroy();
      h.el.remove();
    }
  });
  it.each(variants)(
    '%s %s parent control reveals the immediate parent without selecting the child',
    async (view, planning, selector) => {
      const h = await mounted(planning, view);
      try {
        const card = expectDefined(h.el.querySelector<HTMLElement>(selector));
        const button = expectDefined(
          card.querySelector<HTMLButtonElement>('.abyss-task-parent-btn'),
        );
        expect(button.getAttribute('aria-label')).toBe('Show parent: Parent');
        h.state.set('taskStack', []);
        button.focus();
        button.dispatchEvent(
          new PointerEvent('pointerdown', {
            bubbles: true,
            cancelable: true,
            button: 0,
            pointerId: 1,
          }),
        );
        const mouse = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
        button.dispatchEvent(mouse);
        expect(mouse.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(button);
        expect(h.state.get('taskStack')).toEqual([]);
        const drag = new Event('dragstart', { bubbles: true, cancelable: true });
        button.dispatchEvent(drag);
        expect(drag.defaultPrevented).toBe(true);
        expect(h.state.get('draggingTaskNode')).toBeNull();
        button.click();
        await vi.advanceTimersByTimeAsync(100);
        expect(h.state.get('mode')).toBe('tasks');
        expect(h.state.get('taskStack').map((node) => node.title)).toEqual(['Root', 'Parent']);
        expect(await readMd(h.app, 'calendar-child.md')).toContain(`    - [/] Child ${planning}`);
      } finally {
        h.panel.destroy();
        h.el.remove();
      }
    },
  );

  it('timed parent control participates in Tab order and isolates arrows and activation', async () => {
    const h = await mounted('⏳ 2026-10-08 ⏰ 09:00', 'Day', '- [ ] Next ⏳ 2026-10-08 ⏰ 10:00\n');
    try {
      const card = expectDefined(h.el.querySelector<HTMLElement>('.abyss-tg-block'));
      const button = expectDefined(card.querySelector<HTMLButtonElement>('.abyss-task-parent-btn'));
      const execute = vi.spyOn(h.tasks, 'execute');
      card.focus();
      card.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
      );
      expect(document.activeElement).toBe(button);
      button.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
      );
      expect(execute).not.toHaveBeenCalled();
      button.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Tab',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(document.activeElement).toBe(card);
      button.focus();
      button.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
      );
      const next = expectDefined(h.el.querySelectorAll<HTMLElement>('.abyss-tg-block')[1]);
      expect(next.querySelector('.abyss-task-parent-btn')).toBeNull();
      expect(document.activeElement).toBe(next);
      next.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Tab',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(document.activeElement).toBe(button);
      button.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
      await vi.advanceTimersByTimeAsync(100);
      expect(h.state.get('taskStack').map((node) => node.title)).toEqual(['Root', 'Parent']);
    } finally {
      h.panel.destroy();
      h.el.remove();
    }
  });

  it.each(['Day', 'Week', 'Month'] as const)(
    '%s retires pending parent reveals and old controls on patch and destroy',
    async (view) => {
      const h = await mounted('⏳ 2026-10-08 ⏰ 09:00', view);
      const reveal = vi.spyOn(h.panel, 'showTaskInList').mockImplementation(async () => {});
      try {
        const old = expectDefined(h.el.querySelector<HTMLButtonElement>('.abyss-task-parent-btn'));
        old.click();
        const pending = expectDefined(reveal.mock.calls[0]?.[1]);
        expect(pending.signal.aborted).toBe(false);
        const root = expectDefined(h.index.list()[0]);
        await h.tasks.execute({
          type: 'set-status',
          target: { type: 'subtask', ref: expectDefined(root.subtasks[0]?.subtasks[0]).ref },
          symbol: ' ',
        });
        await vi.advanceTimersByTimeAsync(25);
        expect(pending.signal.aborted).toBe(true);
        document.body.append(old);
        old.click();
        expect(reveal).toHaveBeenCalledTimes(1);
        old.remove();
        const replacement = expectDefined(
          h.el.querySelector<HTMLButtonElement>('.abyss-task-parent-btn'),
        );
        replacement.dispatchEvent(
          new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }),
        );
        expect(reveal).toHaveBeenCalledTimes(2);
        expect(reveal.mock.calls[1]?.[0]).toEqual({
          type: 'subtask',
          ref: h.index.list()[0]?.subtasks[0]?.ref,
        });
        const next = expectDefined(reveal.mock.calls[1]?.[1]);
        h.panel.destroy();
        expect(next.signal.aborted).toBe(true);
        document.body.append(replacement);
        replacement.click();
        expect(reveal).toHaveBeenCalledTimes(2);
        replacement.remove();
      } finally {
        h.panel.destroy();
        h.el.remove();
      }
    },
  );

  function parentPress(button: HTMLElement): void {
    button.dispatchEvent(
      new PointerEvent('pointerdown', {
        pointerId: 7,
        button: 0,
        clientX: 100,
        clientY: 100,
        bubbles: true,
        cancelable: true,
      }),
    );
    button.dispatchEvent(
      new MouseEvent('mousedown', {
        button: 0,
        clientX: 100,
        clientY: 100,
        bubbles: true,
        cancelable: true,
      }),
    );
  }

  function releaseParentPress(target: HTMLElement, x = 150, y = 135): void {
    target.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerId: 7,
        clientX: x,
        clientY: y,
        bubbles: true,
        cancelable: true,
      }),
    );
    target.dispatchEvent(
      new PointerEvent('pointerup', {
        pointerId: 7,
        button: 0,
        clientX: x,
        clientY: y,
        bubbles: true,
        cancelable: true,
      }),
    );
    target.dispatchEvent(
      new MouseEvent('mouseup', {
        button: 0,
        clientX: x,
        clientY: y,
        bubbles: true,
        cancelable: true,
      }),
    );
  }

  function releasedClick(target: HTMLElement, x = 150, y = 135): void {
    target.dispatchEvent(
      new PointerEvent('click', {
        pointerId: 7,
        button: 0,
        detail: 1,
        clientX: x,
        clientY: y,
        bubbles: true,
        cancelable: true,
      }),
    );
  }

  it.each([
    ['Day', '⏳ 2026-10-08', '.abyss-tg-cell-items'],
    ['Day', '⏳ 2026-10-08 ⏰ 09:00', '.abyss-tg-hour-column'],
    ['Week', '⏳ 2026-10-08', '.abyss-tg-cell-items'],
    ['Month', '⏳ 2026-10-08', '.abyss-mg-cell-items'],
  ] as const)(
    '%s parent press with retargeted release does not activate the empty cell',
    async (view, planning, selector) => {
      const h = await mounted(planning, view, `- [ ] Neighbor ${planning}\n`);
      try {
        const before = await readMd(h.app, 'calendar-child.md');
        const button = expectDefined(
          h.el.querySelector<HTMLButtonElement>('.abyss-task-parent-btn'),
        );
        const empty = expectDefined(button.closest<HTMLElement>(selector));
        const execute = vi.spyOn(h.tasks, 'execute');
        h.state.set('taskStack', []);
        parentPress(button);
        // Browser release over another item retargets click to the shared items ancestor.
        const neighbor = expectDefined(
          [...empty.querySelectorAll<HTMLElement>('.abyss-calendar-item')].find((item) =>
            item.textContent.includes('Neighbor'),
          ),
        );
        releaseParentPress(neighbor);
        releasedClick(empty);
        await vi.advanceTimersByTimeAsync(30);
        expect(h.el.querySelector('.abyss-capture-input')).toBeNull();
        expect(h.state.get('mode')).toBe('calendar');
        expect(empty.isConnected).toBe(true);
        expect(h.state.get('taskStack')).toEqual([]);
        expect(h.state.get('draggingTaskNode')).toBeNull();
        expect(execute).not.toHaveBeenCalled();
        expect(await readMd(h.app, 'calendar-child.md')).toBe(before);
        empty.dispatchEvent(
          new PointerEvent('pointerdown', { pointerId: 8, button: 0, bubbles: true }),
        );
        empty.click();
        await vi.advanceTimersByTimeAsync(30);
        if (view === 'Month') expect(h.el.querySelector('.abyss-mg-grid')).toBeNull();
        else expect(h.el.querySelectorAll('.abyss-capture-input')).toHaveLength(1);
      } finally {
        h.panel.destroy();
        h.el.remove();
      }
    },
  );

  it('parent press moved away and back does not reveal on release, but the next genuine click does', async () => {
    const h = await mounted('⏳ 2026-10-08', 'Day');
    try {
      const button = expectDefined(h.el.querySelector<HTMLButtonElement>('.abyss-task-parent-btn'));
      parentPress(button);
      document.dispatchEvent(
        new PointerEvent('pointermove', { pointerId: 7, clientX: 150, clientY: 135 }),
      );
      releaseParentPress(button, 100, 100);
      releasedClick(button, 100, 100);
      await vi.advanceTimersByTimeAsync(30);
      expect(h.state.get('mode')).toBe('calendar');
      parentPress(button);
      releaseParentPress(button, 100, 100);
      releasedClick(button, 100, 100);
      await vi.advanceTimersByTimeAsync(100);
      expect(h.state.get('taskStack').map((node) => node.title)).toEqual(['Root', 'Parent']);
    } finally {
      h.panel.destroy();
      h.el.remove();
    }
  });

  it('keeps the parent release guard through publication and allows the next genuine cell press', async () => {
    const h = await mounted('⏳ 2026-10-08', 'Day');
    try {
      const button = expectDefined(h.el.querySelector<HTMLButtonElement>('.abyss-task-parent-btn'));
      const initialEmpty = expectDefined(button.closest<HTMLElement>('.abyss-tg-cell-items'));
      const execute = vi.spyOn(h.tasks, 'execute');
      parentPress(button);
      const child = expectDefined(h.index.list()[0]?.subtasks[0]?.subtasks[0]);
      await h.tasks.execute({
        type: 'set-status',
        target: { type: 'subtask', ref: child.ref },
        symbol: ' ',
      });
      const published = await readMd(h.app, 'calendar-child.md');
      await vi.advanceTimersByTimeAsync(30);
      expect(button.isConnected).toBe(true);

      releaseParentPress(initialEmpty);
      releasedClick(initialEmpty);
      expect(h.el.querySelector('.abyss-capture-input')).toBeNull();
      await vi.advanceTimersByTimeAsync(30);
      expect(h.el.querySelector('.abyss-capture-input')).toBeNull();
      expect(button.isConnected).toBe(false);
      expect(h.state.get('mode')).toBe('calendar');
      expect(h.state.get('taskStack')).toEqual([]);
      expect(execute).toHaveBeenCalledOnce();
      expect(await readMd(h.app, 'calendar-child.md')).toBe(published);

      const empty = expectDefined(h.el.querySelector<HTMLElement>('.abyss-tg-cell-items'));
      for (const type of ['pointerdown', 'pointerup', 'click'])
        empty.dispatchEvent(
          new PointerEvent(type, {
            pointerId: 8,
            button: 0,
            detail: type === 'click' ? 1 : 0,
            bubbles: true,
            cancelable: true,
          }),
        );
      await vi.advanceTimersByTimeAsync(30);
      expect(h.el.querySelectorAll('.abyss-capture-input')).toHaveLength(1);
      expect(execute).toHaveBeenCalledOnce();
    } finally {
      h.panel.destroy();
      h.el.remove();
    }
  });

  it.each(['pointercancel', 'blur', 'view', 'next-press', 'no-click'] as const)(
    'parent press releases its click guard on %s',
    async (end) => {
      const h = await mounted('⏳ 2026-10-08', 'Day');
      try {
        const button = expectDefined(
          h.el.querySelector<HTMLButtonElement>('.abyss-task-parent-btn'),
        );
        const initialEmpty = expectDefined(button.closest<HTMLElement>('.abyss-tg-cell-items'));
        parentPress(button);
        if (end === 'pointercancel')
          document.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 7 }));
        if (end === 'blur') window.dispatchEvent(new Event('blur'));
        if (end === 'view') {
          clickCalendarView(h.el, 'Month');
          clickCalendarView(h.el, 'Day');
        }
        if (end === 'next-press')
          initialEmpty.dispatchEvent(
            new PointerEvent('pointerdown', { pointerId: 8, button: 0, bubbles: true }),
          );
        if (end === 'no-click') {
          releaseParentPress(initialEmpty);
          await vi.advanceTimersByTimeAsync(1);
        }
        const empty = expectDefined(h.el.querySelector<HTMLElement>('.abyss-tg-cell-items'));
        releaseParentPress(empty);
        releasedClick(empty);
        await vi.advanceTimersByTimeAsync(30);
        expect(h.el.querySelectorAll('.abyss-capture-input')).toHaveLength(1);
        expect(h.state.get('taskStack')).toEqual([]);
      } finally {
        h.panel.destroy();
        h.el.remove();
      }
    },
  );

  it('Escape abandons parent activation while consuming only its pending release click', async () => {
    const h = await mounted('⏳ 2026-10-08', 'Day');
    try {
      const button = expectDefined(h.el.querySelector<HTMLButtonElement>('.abyss-task-parent-btn'));
      const empty = expectDefined(button.closest<HTMLElement>('.abyss-tg-cell-items'));
      parentPress(button);
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      releaseParentPress(empty);
      releasedClick(empty);
      await vi.advanceTimersByTimeAsync(30);
      expect(h.el.querySelector('.abyss-capture-input')).toBeNull();
      expect(h.state.get('mode')).toBe('calendar');
      releasedClick(empty);
      await vi.advanceTimersByTimeAsync(30);
      expect(h.el.querySelectorAll('.abyss-capture-input')).toHaveLength(1);
    } finally {
      h.panel.destroy();
      h.el.remove();
    }
  });
});

describe('date header capture through the retained task bar', () => {
  fixedToday('2026-10-08');
  it('preserves an authored draft across native header focus before click, then submits on ordinary outside blur', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 9, 8, 12));
    const { panel, state, index, app } = await makePanel(
      { 'range.md': '- [ ] Range 🛫 2026-10-09 📅 2026-10-11', 'capture.md': '' },
      { ...DEFAULT_SETTINGS, taskFilePath: 'capture.md', listViewStates: {} },
      [],
      { authority: true },
    );
    state.set('selectedList', 'upcoming');
    const container = activeDocument.body.createDiv();
    panel.mount(container);
    try {
      await searchUiCompleted(container);
      const buttons = container.querySelectorAll<HTMLButtonElement>('.abyss-group-add');
      expectDefined(buttons[1]).click();
      await flushMicrotasks();
      const input = expectDefined(
        container.querySelector<HTMLInputElement>('.abyss-capture-input'),
      );
      setCaptureDraft(input, 'Preserved edited date 📅 2026-10-12');
      const otherDate = expectDefined(buttons[0]);
      // The browser transfers focus and dispatches blur/relatedTarget before activating a button.
      otherDate.focus();
      await flushMicrotasks();
      const file = expectDefined(app.vault.getFileByPath('capture.md'));
      expect(await app.vault.read(file)).toBe('');
      expect(container.querySelector('.abyss-capture-input')).toBe(input);
      expect(input.value).toBe('Preserved edited date 📅 2026-10-12');
      expect(activeDocument.activeElement).toBe(otherDate);
      const outside = container.createEl('button', { text: 'Unrelated action' });
      // Tab through the header action without activating it leaves the retained draft available.
      outside.focus();
      await flushMicrotasks();
      expect(await app.vault.read(file)).toBe('');
      expect(container.querySelector('.abyss-capture-input')).toBe(input);
      otherDate.focus();
      otherDate.click();
      await flushMicrotasks();
      expect(container.querySelector('.abyss-capture-input')).toBe(input);
      expect(activeDocument.activeElement).toBe(input);
      expect(input.value).toBe('Preserved edited date 📅 2026-10-12');
      outside.focus();
      await flushMicrotasks();
      expect(await app.vault.read(file)).toBe(
        '- [ ] Preserved edited date ➕ 2026-10-08 📅 2026-10-12',
      );
      expect(container.querySelector('.abyss-capture-input')).toBeNull();
      expect(activeDocument.activeElement).toBe(outside);
    } finally {
      panel.destroy();
      index.destroy();
      container.remove();
    }
  });
  it.each(['today', 'upcoming'] as const)(
    'creates on the exact %s occurrence day with an editable seed and consecutive reset',
    async (selection) => {
      vi.useRealTimers();
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2026, 9, 8, 12));
      const { panel, state, index, app } = await makePanel(
        {
          'range.md': '- [ ] Range 🛫 2026-10-08 📅 2026-10-11\n- [ ] Overdue 📅 2026-10-07',
          'capture.md': '',
        },
        { ...DEFAULT_SETTINGS, taskFilePath: 'capture.md', listViewStates: {} },
        [],
        { authority: true },
      );
      state.set('selectedList', selection);
      state.set('centerListViewState', {
        groupBy: 'date',
        sortBy: { field: 'date', dir: 'asc' },
        filters: [],
      });
      const container = activeDocument.body.createDiv();
      panel.mount(container);
      try {
        if (selection === 'upcoming') await searchUiCompleted(container);
        const headers = [...container.querySelectorAll<HTMLElement>('.abyss-group-header')];
        const header = expectDefined(headers[1]);
        const expectedDate = selection === 'upcoming' ? '2026-10-10' : '2026-10-08';
        if (selection === 'upcoming') expect(headers[0]?.textContent).toContain('Tomorrow');
        else expect(headers[0]?.textContent).toContain('Overdue');
        expect(
          header.querySelector('button'),
          headers.map((h) => h.outerHTML).join('\n'),
        ).not.toBeNull();
        const plus = expectDefined(header.querySelector<HTMLButtonElement>('button'));
        plus.focus();
        panel.refresh();
        if (selection === 'upcoming') await searchUiCompleted(container);
        expect(activeDocument.activeElement).toBe(plus);
        plus.click();
        await flushMicrotasks();
        const input = expectDefined(
          container.querySelector<HTMLInputElement>('.abyss-capture-input'),
        );
        expect(input.closest('.abyss-add-task-bar')).not.toBeNull();
        expect(input.value).toBe(` 📅 ${expectedDate}`);
        expect(input.selectionStart).toBe(0);
        pressCaptureKey(input, 'Enter');
        await flushMicrotasks();
        const file = app.vault.getFileByPath('capture.md');
        expect(file).not.toBeNull();
        if (file === null) throw new Error('Missing capture fixture');
        expect(await app.vault.read(file)).toBe('');
        setCaptureDraft(input, ' 📅 2026-10-13');
        pressCaptureKey(input, 'Enter');
        await flushMicrotasks();
        expect(input.getAttribute('aria-invalid')).toBe('true');
        expect(await app.vault.read(file)).toBe('');
        setCaptureDraft(input, `First 📅 ${expectedDate}`);
        pressCaptureKey(input, 'Enter');
        await flushMicrotasks();
        expect(await app.vault.read(file)).toContain(
          `- [ ] First ➕ 2026-10-08 📅 ${expectedDate}`,
        );
        expect(input.value).toBe(` 📅 ${expectedDate}`);
        expect(input.selectionStart).toBe(0);
        vi.setSystemTime(new Date(2026, 9, 9, 12));
        setCaptureDraft(input, 'Edited 📅 2026-10-15');
        pressCaptureKey(input, 'Enter');
        await flushMicrotasks();
        expect(await app.vault.read(file)).toContain('- [ ] Edited ➕ 2026-10-08 📅 2026-10-15');
        setCaptureDraft(input, 'Undated');
        pressCaptureKey(input, 'Enter');
        await flushMicrotasks();
        expect(await app.vault.read(file)).toContain('- [ ] Undated ➕ 2026-10-08');
        const before = await app.vault.read(file);
        input.dispatchEvent(new Event('blur'));
        await flushMicrotasks();
        expect(container.querySelector('.abyss-capture-input')).toBeNull();
        expect(await app.vault.read(file)).toBe(before);
      } finally {
        panel.destroy();
        index.destroy();
        container.remove();
      }
    },
  );
});

describe('shared central capture date labels', () => {
  fixedToday('2026-10-13');
  it('formats actual Today/Tomorrow and near/far values against an explicit civil day', async () => {
    const { panel, index } = await makePanel({ 'tasks.md': '' });
    try {
      window.moment.locale('en');
      expect(panel.formatDateForCapture('2026-10-13', '2026-10-13')).toBe('Today');
      expect(panel.formatDateForCapture('2026-10-14', '2026-10-13')).toBe('Tomorrow');
      expect(panel.formatDateForCapture('2026-10-16', '2026-10-13')).toBe('Fri 16 Oct');
      expect(panel.formatDateForCapture('2026-10-12', '2026-10-13')).toBe('Mon 12 Oct');
      expect(panel.formatDateForCapture('2026-10-21', '2026-10-13')).toBe('21 Oct');
      expect(panel.formatDateForCapture('2027-01-02', '2026-10-13')).toBe('2 Jan');
      vi.setSystemTime(new Date('2026-10-14T00:01:00'));
      expect(panel.formatDateForCapture('2026-10-14', '2026-10-13')).toBe('Tomorrow');
      expect(panel.formatDateForCapture('2026-10-14')).toBe('Today');
    } finally {
      panel.destroy();
      index.destroy();
    }
  });
});

it('switches Tasks between List and status Kanban with independent priority order and all configured statuses', () => {
  const state = new AppState();
  state.set('selectedList', 'inbox');
  const settings = structuredClone(DEFAULT_SETTINGS);
  const el = document.body.createDiv();
  prepareTaskPanelViewport(el);
  const panel = makeStaticPanel(
    state,
    [
      task({ title: 'Low', priority: 'E', source: { filePath: 'n.md', line: 0 } }),
      task({ title: 'High', priority: 'A', source: { filePath: 'n.md', line: 1 } }),
      task({
        title: 'Finished',
        status: 'done',
        statusSymbol: 'x',
        source: { filePath: 'n.md', line: 2 },
      }),
    ],
    settings,
  );
  try {
    panel.mount(el);
    expectDefined(el.querySelector<HTMLButtonElement>('[aria-label="Kanban view"]')).click();
    expect(el.querySelectorAll('.abyss-task-kanban-column')).toHaveLength(
      settings.taskStatuses.length,
    );
    expect(
      [...el.querySelectorAll('.abyss-task-card .abyss-task-title')].map(
        (node) => node.textContent,
      ),
    ).toEqual(['High', 'Low', 'Finished']);
    const controls = expectDefined(el.querySelector('.abyss-center-controls'));
    expect(controls.querySelector('.abyss-task-collection-filters')?.nextElementSibling).toBe(
      controls.querySelector('.abyss-view-switcher'),
    );
    expectDefined(el.querySelector<HTMLButtonElement>('[aria-label="List view"]')).click();
    expect(el.querySelector('.abyss-task-kanban')).toBeNull();
    expect(el.textContent).not.toContain('Finished');
    expect(state.get('centerListViewState').sortBy).toEqual({ field: 'date', dir: 'asc' });
  } finally {
    panel.destroy();
    el.remove();
  }
});
