import { Component, Notice, Platform, type App, type Menu } from 'obsidian';
import type { AppState, ListSelection } from '../app/AppState';
import { isListViewOptionsCustomized, listSelectionToKey } from '../app/listViewState';
import { createBrowserTaskScheduler } from '../browserTaskScheduler';
import { countWord, uiText } from '../languages/messages';
import type { TagRenameChange } from '../markdown/tagSyntax';
import { moment } from '../obsidianMoment';
import type { ProjectManager } from '../projects/ProjectManager';
import type { ProjectStore } from '../projects/ProjectStore';
import { getListViewDefaults } from '../settings/defaults';
import { renameTagGroupPrefixes } from '../settings/tagViewState';
import { activeTaskViewId, onlyTaskTabsChanged } from '../settings/taskViewTabs';
import type { CalendarSettings, ListViewState, TaskStatusDef } from '../settings/types';
import type { StatusRegistry } from '../status/StatusRegistry';
import {
  isTagNavigationArchived,
  resolveEffectiveTagGroups,
  tagNavigationGroupTags,
  type EffectiveTagGroup,
} from '../tags/effectiveTagGroups';
import { tagAppearanceFor } from '../tags/tagColor';
import { selectTaskNodes, taskNodeSortComparison } from '../task-lists/TaskListSelector';
import { normalizeTaskCanvasSettings } from '../task-lists/taskCanvasSettings';
import { taskCollectionListState } from '../task-lists/taskCollectionSettings';
import { buildTaskKanbanModel } from '../task-lists/taskKanbanModel';
import { normalizeTaskKanbanSettings } from '../task-lists/taskKanbanSettings';
import { outgoingTaskLinkValues, type TaskLinkValues } from '../task-lists/taskLinkValues';
import { taskNodeMembershipValue } from '../task-lists/taskNodeMembership';
import type { TaskOccurrencePresentation } from '../task-lists/taskOccurrencePresentation';
import type {
  TaskSearchOccurrence,
  TaskSearchOrganization,
} from '../task-lists/taskSearchOrganization';
import { buildTaskTimelineRows } from '../task-lists/taskTimelineRows';
import { normalizeTaskTimelineSettings } from '../task-lists/taskTimelineSettings';
import { todayTaskOccurrence } from '../task-lists/todayTaskCategory';
import type { TaskStatisticsSource } from '../tasks';
import {
  localDate,
  rootTaskNodeSnapshot,
  sameTaskNodeRef,
  taskNodeSourceLine,
  taskReconciliationKey,
  taskSearchAddressKey,
  TaskSearchError,
  taskTreeNodes,
  type CommentTimeContextProvider,
  type LocalDate,
  type RecurrenceInputParser,
  type SubtaskSnapshot,
  type TaskApplicationApi,
  type TaskCaptureApplicationApi,
  type TaskCommandResult,
  type TaskNodeRef,
  type TaskNodeSnapshot,
  type TaskOccurrenceCompletion,
  type TaskOccurrenceResult,
  type TaskQueryApi,
  type TaskRef,
  type TaskSearchAddress,
  type TaskSearchApi,
  type TaskSearchState,
  type TaskSnapshot,
} from '../tasks';
import { showDatePickerPopover } from '../ui/DatePickerPopover';
import { TaskModal } from '../ui/TaskModal';
import type {
  CreationRevealAuthority,
  CreationRevealRequest,
} from '../ui/creation/CreationPresentationController';
import { isRealmHTMLElement } from '../ui/domRealm';
import { isImeOwnedEvent } from '../ui/ime';
import type { CreationEditor, InspectorCreation } from '../ui/inspectorCreation';
import { noInteractionOwnership, type InteractionOwnershipPort } from '../ui/interactionOwnership';
import type { LocalSearchFocusTarget } from '../ui/localSearchKeys';
import { showMenuAtMouseEventWithFocus } from '../ui/nativeMenuFocus';
import { mountAnchoredRecurrenceEditor } from '../ui/recurrence/RecurrenceEditor';
import { runAsyncAction } from '../ui/runAsyncAction';
import { showStatusMenuAt } from '../ui/statusMenu';
import type { CaptureRevealAuthority } from '../ui/taskCapture/CaptureRevealIntent';
import { commandBodyForCapture, type CaptureTarget } from '../ui/taskCapture/CaptureTargetResolver';
import type { CaptureSmartOptions } from '../ui/taskCapture/TaskCaptureController';
import { formatDateForCapture, getDateClassForCapture } from '../ui/taskCapture/captureDates';
import { type CreationResultDescription } from '../ui/taskCommandResult';
import type { TaskContextAction } from '../ui/taskContextMenu';
import type { TaskDependencyLookup } from '../ui/taskDependencyPresentation';
import type { TaskListDraftHandoff } from '../ui/taskDraftContinuity';
import { bindTaskHierarchyDrop, executeTaskHierarchy } from '../ui/taskHierarchyActions';
import { startTaskNodeDrag } from '../ui/taskNodeDrag';
import { renderedTaskElements, renderedTaskNodeElements } from '../ui/taskPresentationIdentity';
import type { TaskRenderOutcome, TaskRenderScope } from '../ui/taskRenderScope';
import {
  rootTaskRef,
  taskNodeRef,
  taskSelectionPath,
  taskSelectionRefPath,
  type TaskSelectionNode,
} from '../ui/taskSelection';
import type { TrackingSurface } from '../ui/timeTracking/TimeBadge';
import { deviceTrackedTimeContext } from '../ui/timeTracking/TimeBadge';
import {
  calendarMutationTarget,
  calendarSourcePatchCommand,
  hasOtherCalendarRecurrenceOwner,
  isForecastCalendarTask,
  type CalendarTaskSource,
} from '../views/calendarOccurrences';
import { PanelNavigator, type PanelNavigationActions } from '../views/panelNavigation';
import { listSelectionTitle } from '../views/panelTitle';
import type { RightPanelMutationLifecycle } from './RightPanel';
import { CalendarMode, type CalendarModeHost } from './calendar/CalendarMode';
import type { CalViewType } from './calendar/calendarViewType';
import { CaptureSessions } from './center/CaptureSessions';
import { ListViewControls, type ListViewControlsStatePort } from './center/ListViewControls';
import type { SearchViewState } from './center/SearchViewState';
import {
  TaskCardRenderer,
  type TaskCardInteractionContext,
  type TaskCardMount,
} from './center/TaskCardRenderer';
import {
  commandNode,
  commandPatch,
  commandSource,
  commandTarget,
  TaskCommands,
  type TaskCommandSubject,
} from './center/TaskCommands';
import {
  navigateTaskListTarget,
  resolveTaskListRef,
  type ResolvedTaskListTarget,
  type TaskListNavigationRequest,
} from './center/TaskListNavigation';
import { TaskMenus, type TaskMenuTargets } from './center/TaskMenus';
import { TaskSearch, type TaskSearchOptions, type TaskSearchRowOptions } from './center/TaskSearch';
import { TaskSearchReveal, type TaskListInclusion } from './center/TaskSearchReveal';
import { TaskViewTabBar } from './center/TaskViewTabBar';
import { taskSearchDestination } from './center/taskSearchDestination';
import { mountTaskSearchKeyboardActivation } from './center/taskSearchKeyboardActivation';
import { ProjectsPanel } from './projects/ProjectsPanel';
import { StatisticsMode } from './statistics/StatisticsMode';
import type { StatisticsNavigationPort } from './statistics/StatisticsNavigation';
import { TanStackStatisticsChart } from './statistics/TanStackStatisticsChart';
import { TaskCanvasSurface } from './task-collection/TaskCanvasSurface';
import type { TaskCollectionSurface } from './task-collection/TaskCollectionSurface';
import { TaskKanbanDrag } from './task-collection/TaskKanbanDrag';
import {
  TaskKanbanSurface,
  type TaskKanbanScrollPosition,
} from './task-collection/TaskKanbanSurface';
import {
  TaskTimelineSurface,
  type TaskTimelineScrollPosition,
} from './task-collection/TaskTimelineSurface';
import { commitCanvasEdit, undoCanvasLinks } from './task-collection/canvasCommands';
import {
  canvasKey,
  projectCanvas,
  resolveCanvasTask,
  type CanvasGraph,
} from './task-collection/canvasProjection';
import { TaskListStatusPublication } from './task-list/TaskListStatusPublication';
import type {
  TaskListScrollPosition,
  TaskListSurfaceOptions,
  TaskRowHeights,
} from './task-list/TaskListSurface';
import { TaskListSurface, type TaskRowMount } from './task-list/TaskListSurface';
import { TaskSearchRows, type TaskSearchRowsIdentity } from './task-list/TaskSearchRows';
import {
  mountGroupHeader,
  mountTaskListRow,
  NO_MOUNTED_TASK_LIST_ROWS,
  type MountedTaskListRows,
} from './task-list/taskListRowView';
import {
  buildTaskNodeListRows,
  indexedRows,
  NO_TASK_LIST_ROWS,
  taskListGrouping,
  taskRowKey,
  taskStackRowKey,
  type TaskListRow,
  type TaskListRows,
} from './task-list/taskListRows';
import { TaskRowSelection } from './task-list/taskRowSelection';

const initialRowHeights = { group: 32, task: 64 } as const;
const MAX_SAVED_TASK_VIEWPORTS = 32;

type SurfaceTask = TaskNodeSnapshot | TaskSearchOccurrence;
interface TaskRowOptions {
  readonly canvas?: CanvasGraph;
  readonly signal?: AbortSignal;
  readonly isCurrent?: () => boolean;
  readonly reportFailure?: (error: unknown) => void;
  scope?: TaskRenderScope;
  readonly onCard?: (card: HTMLElement, task: TaskSnapshot) => void | (() => void);
  readonly failure?: 'report' | 'throw';
}

type TaskCollectionView = NonNullable<ListViewState['view']>;
type TaskCollectionScroll =
  | { readonly type: 'list'; readonly value: TaskListScrollPosition }
  | { readonly type: 'kanban'; readonly value: TaskKanbanScrollPosition }
  | { readonly type: 'timeline'; readonly value: TaskTimelineScrollPosition };

interface TaskSurfaceState {
  readonly viewKey?: string | undefined;
  readonly host: HTMLElement;
  readonly surface: TaskCollectionSurface<SurfaceTask>;
  tagGroups: readonly EffectiveTagGroup[];
  options: TaskRowOptions;
  search?: {
    readonly rows: TaskSearchRows;
    readonly identity: TaskSearchRowsIdentity;
    readonly order: TaskListRows<TaskSearchOccurrence>;
    readonly revealOwner?: TaskSearchAddress | undefined;
  };
}

function taskSearchPlaceholder(): string {
  if (Platform.isPhone) return uiText('search');
  return Platform.isMacOS ? uiText('searchF') : uiText('searchCtrlF');
}

function searchRevealOwner(organization: TaskSearchOrganization): TaskSearchAddress | undefined {
  const key =
    organization.revealIndex === undefined
      ? undefined
      : organization.rows.taskKeyAt(organization.revealIndex);
  return key === undefined ? undefined : organization.rows.task(key)?.address;
}
interface CreationAttempt {
  readonly retained: TaskSurfaceState;
  readonly ref: TaskRef;
  readonly request: CreationRevealRequest;
  readonly scroll: RevealLifetime;
  readonly isCurrent: () => boolean;
}
interface CreationRowAttempt extends CreationAttempt {
  readonly key: string;
}

interface TaskDropReveal {
  readonly destination: TaskOccurrenceResult;
  readonly surface: TaskKanbanSurface<SurfaceTask>;
  readonly intent: number;
  readonly controller: AbortController;
  revealing: boolean;
}

interface ListActivation extends TaskListNavigationRequest {
  readonly source: { generation?: number; observed?: TaskSearchState };
  readonly cancel: () => void;
}
interface RevealLifetime extends TaskListNavigationRequest {
  readonly cancel: () => void;
}

interface CreationInclusion {
  readonly inclusion: TaskListInclusion;
  readonly task: TaskSnapshot;
  accepted: boolean;
  element?: HTMLElement;
  publish(): void;
  readonly cancel: () => void;
}

interface CenterPanelOptions {
  readonly aiContext?: TaskContextAction | undefined;
  readonly recurrenceInput?: RecurrenceInputParser | undefined;
  readonly statisticsSource?: TaskStatisticsSource | undefined;
  readonly onTaskListDraftHandoff?: TaskListDraftHandoff | undefined;
  readonly state: AppState;
  readonly app: App;
  readonly settings: CalendarSettings;
  readonly queries: TaskQueryApi & Partial<Pick<TaskApplicationApi['queries'], 'listNodes'>>;
  readonly search?: TaskSearchApi;
  readonly organizationScheduler?: TaskSearchOptions['organizationScheduler'];
  readonly statusRegistry: StatusRegistry;
  readonly onSaveSettings?: (() => Promise<void>) | undefined;
  readonly projectStore?: ProjectStore | null | undefined;
  readonly projectManager?: ProjectManager | null | undefined;
  readonly tasks?: TaskApplicationApi | undefined;
  readonly commentTimeContext?: CommentTimeContextProvider | undefined;
  readonly canvasInspector?: (draft: InspectorCreation) => CreationEditor;
  readonly captureApplication?: (TaskApplicationApi & TaskCaptureApplicationApi) | undefined;
  readonly barRecognition?: () => CaptureSmartOptions | undefined;
  readonly onCreationResult?:
    | ((
        result: TaskCommandResult,
        description: CreationResultDescription,
        revealAuthority?: CreationRevealAuthority,
      ) => void)
    | undefined;
  readonly onTaskRowsSettled?: ((root: HTMLElement, visible: () => boolean) => void) | undefined;
  readonly onTaskFooterVisibilityChange?: ((visible: boolean) => void) | undefined;
  readonly onRenderComplete?: ((root: HTMLElement) => void) | undefined;
  readonly interactionOwnership?: InteractionOwnershipPort | undefined;
  readonly navigation?: PanelNavigationActions | undefined;
  readonly onSaveViewState?: (() => Promise<void>) | undefined;
  readonly timeTracking?: TrackingSurface | undefined;
  readonly onRenderTaskHeaderActions?:
    ((header: HTMLElement, title: HTMLElement, controls: HTMLElement) => void) | undefined;
}

export class CenterPanel {
  private readonly aiContext_abyssPrivate: TaskContextAction | undefined;
  private readonly onTaskListDraftHandoff_abyssPrivate: TaskListDraftHandoff | undefined;
  private el!: HTMLElement;
  private readonly statistics_abyssPrivate: StatisticsMode | undefined;
  private readonly offs_abyssPrivate: Array<() => void> = [];
  private taskDatePickerCleanup_abyssPrivate: ((restoreFocus?: boolean) => void) | null = null;
  private taskCardRenderGeneration_abyssPrivate = 0;
  private captureContextRevision_abyssPrivate = 0;
  private readonly creationAttempts_abyssPrivate = new Set<() => void>();
  private taskRowsSettledQueued_abyssPrivate = false;
  private onTaskRowsSettled_abyssPrivate:
    ((root: HTMLElement, visible: () => boolean) => void) | undefined;
  private onTaskFooterVisibilityChange_abyssPrivate: ((visible: boolean) => void) | undefined;
  private taskDateFocusContinuityKey_abyssPrivate: string | null = null;
  private taskDateFocusRefs_abyssPrivate: TaskRef[] = [];
  private pendingTaskDateFocus_abyssPrivate: {
    key: string;
    armedRenderGeneration: number;
    changed: boolean;
  } | null = null;
  private cardReturn_abyssPrivate: {
    readonly original: TaskSnapshot;
    readonly key: string;
    ref: TaskRef;
    readonly opener: HTMLElement;
    readonly list: string;
    readonly kind: 'menu' | 'recurrence';
    surface: HTMLElement | undefined;
    pending: boolean;
    resolving: boolean;
    hidden: boolean;
    releasePin?: (() => void) | undefined;
  } | null = null;
  private showingTaskMenu_abyssPrivate = false;
  private taskMenuCleanup_abyssPrivate: (() => void) | null = null;
  private wholeCardFocus_abyssPrivate: HTMLElement | null = null;
  private renderingRecurrenceCleanup_abyssPrivate = false;
  private renderCardFocus_abyssPrivate: {
    readonly key: string;
    readonly ref: TaskRef;
    readonly list: string;
    readonly opener: HTMLElement;
  } | null = null;
  private recurrenceEditorCleanup_abyssPrivate: (() => void) | null = null;
  private readonly listViewControls_abyssPrivate: ListViewControls;
  private taskModal_abyssPrivate: TaskModal | null = null;
  /** The list's multi-selection, anchor, and keyboard focus, kept across renders and modes. */
  private readonly rowSelection_abyssPrivate = new TaskRowSelection();
  private selectionRows_abyssPrivate: TaskListRows<SurfaceTask> = NO_TASK_LIST_ROWS;
  private selectionGeneration_abyssPrivate: number | undefined;
  private selectionView_abyssPrivate = 'list';
  private readonly taskCommands_abyssPrivate: TaskCommands;
  private readonly taskMenus_abyssPrivate: TaskMenus;
  private lastAnnouncedSelectionCount_abyssPrivate = 0;
  /** Full logical rows and the bounded mounted-card lookup for the active list host. */
  private mountedRows_abyssPrivate: MountedTaskListRows<SurfaceTask> = NO_MOUNTED_TASK_LIST_ROWS;
  private readonly taskInteractionPins_abyssPrivate = new Set<{
    readonly key: string;
    readonly ref: TaskRef;
    readonly cancel: () => void;
  }>();
  private readonly ordinaryCards_abyssPrivate = new Map<string, TaskCardMount>();
  private readonly mountedSnapshots_abyssPrivate = new Map<string, TaskNodeSnapshot>();
  private keyboardTarget_abyssPrivate: AbortController | undefined;
  private taskSurface_abyssPrivate: TaskSurfaceState | null = null;
  private taskKanbanDrag_abyssPrivate: TaskKanbanDrag | undefined;
  private readonly projectTaskQueries_abyssPrivate = new Map<string, string>();
  private readonly taskScroll_abyssPrivate = new Map<string, TaskCollectionScroll>();
  private readonly lastOpenedTasks_abyssPrivate = new Map<string, string>();
  private resetTimelineFocus_abyssPrivate = false;
  private outgoingLinks_abyssPrivate: TaskLinkValues = new Map();
  private refocusSearch_abyssPrivate = false;
  private taskShell_abyssPrivate: {
    readonly key: string;
    readonly header: HTMLElement;
    readonly title: HTMLElement;
    readonly controls: HTMLElement;
    filterChips: HTMLElement[];
    readonly viewSwitcher: TaskViewTabBar;
    displayed?: ListViewState;
    readonly viewButton: HTMLButtonElement;
    readonly filterInput: HTMLInputElement;
    readonly filterChipsHost: HTMLElement;
    readonly scroll: HTMLElement;
    readonly addBar: HTMLElement;
  } | null = null;
  private readonly onSaveViewState_abyssPrivate: () => Promise<void>;
  private readonly onSaveSettings_abyssPrivate: (() => Promise<void>) | undefined;
  private md_abyssPrivate = new Component();
  private cancelListActivation_abyssPrivate: (() => void) | undefined;
  private revealId_abyssPrivate = 0;
  private taskDropReveal_abyssPrivate: TaskDropReveal | undefined;
  private cancelTaskDropPulse_abyssPrivate: (() => void) | undefined;
  private creationInclusion_abyssPrivate: CreationInclusion | undefined;
  private readonly taskSearch_abyssPrivate: TaskSearch;
  private readonly statusPublication_abyssPrivate = new TaskListStatusPublication(
    { resolve: (ref) => this.queries_abyssPrivate.resolve(ref) },
    (accept, cancel) => this.taskSearch_abyssPrivate.holdStatusPublication(accept, cancel),
    (key, ref, cancel) => this.pinTaskInteraction_abyssPrivate(key, ref, cancel),
  );
  private readonly taskSearchReveal_abyssPrivate: TaskSearchReveal;
  private canvasRevealTarget_abyssPrivate: TaskNodeRef | undefined;
  private readonly searchApi_abyssPrivate: TaskSearchApi | undefined;
  private readonly searchControls_abyssPrivate: ListViewControls;
  private searchHeader_abyssPrivate: {
    host: HTMLElement;
    button: HTMLButtonElement;
    chips: HTMLElement[];
  } | null = null;
  private searchView_abyssPrivate: SearchViewState = {
    list: { groupBy: 'none', sortBy: { field: 'date', dir: 'asc' }, filters: [] },
    relevance: true,
  };

  private projectsPanel_abyssPrivate: ProjectsPanel | null = null;
  private readonly captureApplication_abyssPrivate:
    (TaskApplicationApi & TaskCaptureApplicationApi) | null;
  private canvasInspector_abyssPrivate: CenterPanelOptions['canvasInspector'];
  private readonly captureSessions_abyssPrivate: CaptureSessions;
  private readonly navigation_abyssPrivate: PanelNavigationActions;
  private readonly calendar_abyssPrivate: CalendarMode;
  private readonly state_abyssPrivate: AppState;
  private readonly app_abyssPrivate: App;
  private readonly recurrenceInput_abyssPrivate: RecurrenceInputParser | undefined;
  private readonly settings_abyssPrivate: CalendarSettings;
  private readonly queries_abyssPrivate: CenterPanelOptions['queries'];
  private readonly statusRegistry_abyssPrivate: StatusRegistry;
  private readonly projectStore_abyssPrivate: ProjectStore | null;
  private readonly projectManager_abyssPrivate: ProjectManager | null;
  private readonly tasks_abyssPrivate: TaskApplicationApi | undefined;
  private endTaskDrag_abyssPrivate: (() => void) | undefined;
  private mounted_abyssPrivate = false;
  private readonly commentTimeContext_abyssPrivate: CommentTimeContextProvider | undefined;
  private readonly onCreationResult_abyssPrivate: (
    result: TaskCommandResult,
    description: CreationResultDescription,
    revealAuthority?: CreationRevealAuthority,
  ) => void;
  private onRenderComplete_abyssPrivate: (root: HTMLElement) => void = () => {};
  private readonly interactionOwnership_abyssPrivate: InteractionOwnershipPort;
  private readonly timeTracking_abyssPrivate: TrackingSurface | undefined;
  private readonly onRenderTaskHeaderActions_abyssPrivate:
    ((header: HTMLElement, title: HTMLElement, controls: HTMLElement) => void) | undefined;
  /** Owns card DOM and the running badges the shared ticker repaints. */
  private readonly taskCardRenderer_abyssPrivate: TaskCardRenderer;
  /** The one instant every card badge of the current render is read against. */
  private cardRenderNowMs_abyssPrivate = 0;
  private cardRenderDate_abyssPrivate = localDate(moment().format('YYYY-MM-DD'));
  private trackingUnsubscribe_abyssPrivate: (() => void) | undefined;

  constructor(options: CenterPanelOptions) {
    ({
      aiContext: this.aiContext_abyssPrivate,
      recurrenceInput: this.recurrenceInput_abyssPrivate,
      onTaskListDraftHandoff: this.onTaskListDraftHandoff_abyssPrivate,
    } = options);
    const {
      state,
      app,
      settings,
      queries,
      statusRegistry,
      onSaveSettings,
      projectStore = null,
      projectManager = null,
      tasks,
      commentTimeContext,
      captureApplication,
      onCreationResult = (): void => {},
      onRenderComplete = (): void => {},
      interactionOwnership = noInteractionOwnership,
      navigation,
      onSaveViewState = async () => {},
      timeTracking,
      onRenderTaskHeaderActions,
    } = options;
    this.state_abyssPrivate = state;
    this.app_abyssPrivate = app;
    this.settings_abyssPrivate = settings;
    this.queries_abyssPrivate = queries;
    this.searchApi_abyssPrivate = options.search;
    this.taskSearchReveal_abyssPrivate = this.createTaskSearchReveal_abyssPrivate();
    this.statusRegistry_abyssPrivate = statusRegistry;
    this.onSaveViewState_abyssPrivate = onSaveViewState;
    this.onSaveSettings_abyssPrivate = onSaveSettings;
    this.projectStore_abyssPrivate = projectStore;
    this.projectManager_abyssPrivate = projectManager;
    this.tasks_abyssPrivate = tasks;
    this.commentTimeContext_abyssPrivate = commentTimeContext;
    this.onCreationResult_abyssPrivate = onCreationResult;
    this.configureRenderCallbacks_abyssPrivate(options, onRenderComplete);
    this.interactionOwnership_abyssPrivate = interactionOwnership;
    this.timeTracking_abyssPrivate = timeTracking;
    this.onRenderTaskHeaderActions_abyssPrivate = onRenderTaskHeaderActions;
    this.captureApplication_abyssPrivate = captureApplication ?? null;
    this.navigation_abyssPrivate = this.createNavigation_abyssPrivate(navigation);
    this.taskCommands_abyssPrivate = new TaskCommands({
      app,
      state,
      tasks,
      statusRegistry,
      interactionOwnership,
      projectManager,
      selection: this.rowSelection_abyssPrivate,
      selectedSnapshots: () =>
        [...this.selectionCandidates_abyssPrivate(this.selectionRows_abyssPrivate).values()].filter(
          (task): task is TaskNodeSnapshot => 'root' in task,
        ),
      onSelectionChanged: () => {
        this.updateSelectionVisuals_abyssPrivate();
      },
    });
    this.taskMenus_abyssPrivate = this.createTaskMenus_abyssPrivate();
    this.captureSessions_abyssPrivate = this.createCaptureSessions_abyssPrivate(options);
    this.listViewControls_abyssPrivate = this.createListViewControls_abyssPrivate();
    this.searchControls_abyssPrivate = this.createSearchControls_abyssPrivate();
    this.taskCardRenderer_abyssPrivate = this.createTaskCardRenderer_abyssPrivate();
    this.taskSearch_abyssPrivate = this.createTaskSearch_abyssPrivate(
      options.organizationScheduler,
    );
    [this.statistics_abyssPrivate, this.calendar_abyssPrivate] =
      this.createRetainedModes_abyssPrivate(options);
  }

  private createRetainedModes_abyssPrivate(
    options: CenterPanelOptions,
  ): readonly [StatisticsMode | undefined, CalendarMode] {
    const { state, app, settings, queries, tasks, statusRegistry } = options;
    return [
      this.createStatistics_abyssPrivate(options),
      new CalendarMode({
        state,
        app,
        settings,
        queries,
        tasks,
        statusRegistry,
        interactionOwnership: this.interactionOwnership_abyssPrivate,
        navigation: this.navigation_abyssPrivate,
        host: this.createCalendarHost_abyssPrivate(),
      }),
    ];
  }

  getStatisticsNavigation(): StatisticsNavigationPort | undefined {
    return this.statistics_abyssPrivate?.navigation;
  }

  private createStatistics_abyssPrivate(options: CenterPanelOptions): StatisticsMode | undefined {
    const {
      state,
      app,
      settings,
      queries,
      projectStore,
      timeTracking,
      onRenderTaskHeaderActions,
      onRenderComplete = () => {},
    } = options;
    let statisticsGroups: readonly EffectiveTagGroup[] = [];
    return options.statisticsSource === undefined
      ? undefined
      : new StatisticsMode({
          state,
          app,
          settings,
          source: options.statisticsSource,
          queries,
          projects: projectStore ?? {
            list: () => [],
            onUpdate: () => () => {},
            whenSettled: async () => {},
          },
          renderer: new TanStackStatisticsChart(),
          context: timeTracking?.context ?? deviceTrackedTimeContext,
          ticker: timeTracking?.ticker,
          interactionOwnership: this.interactionOwnership_abyssPrivate,
          host: {
            renderComplete: () => {
              onRenderComplete(this.el);
            },
            header: onRenderTaskHeaderActions,
            beginEvidence: () => {
              this.beginTaskCardRender_abyssPrivate();
              this.md_abyssPrivate.unload();
              this.md_abyssPrivate = new Component();
              this.md_abyssPrivate.load();
              statisticsGroups = this.effectiveTagGroups_abyssPrivate();
            },
            renderNode: (host, projection, activate) => {
              const rowKey = taskStackRowKey([projection.root, ...projection.path]) ?? '';
              return this.taskCardRenderer_abyssPrivate.mount(
                host,
                projection.root,
                statisticsGroups,
                {
                  projection,
                  selected: taskStackRowKey(state.get('taskStack')) === rowKey,
                  showDelete: false,
                  onActivate: activate,
                  rowKey,
                  isCurrent: () => queries.resolve(projection.root.ref).type === 'exact',
                },
              );
            },
            select: (stack) => {
              state.set('taskStack', stack);
            },
            openSource: async (path, line) => {
              await app.workspace.openLinkText(path, '', false, { eState: { line } });
            },
          },
        });
  }

  private createTaskCardRenderer_abyssPrivate(): TaskCardRenderer {
    return new TaskCardRenderer({
      app: this.app_abyssPrivate,
      state: this.state_abyssPrivate,
      settings: this.settings_abyssPrivate,
      statusRegistry: this.statusRegistry_abyssPrivate,
      commands: this.taskCommands_abyssPrivate,
      listControls: {
        addPropertyFilter: (filter) => {
          if (this.state_abyssPrivate.get('mode') === 'statistics')
            this.navigation_abyssPrivate.openTasks();
          (this.state_abyssPrivate.get('mode') === 'search'
            ? this.searchControls_abyssPrivate
            : this.listViewControls_abyssPrivate
          ).addPropertyFilter(filter);
        },
      },
      trackingEnabled: this.timeTracking_abyssPrivate !== undefined,
      host: {
        currentDate: () => this.cardRenderDate_abyssPrivate,
        component: () => this.md_abyssPrivate,
        dependenciesFor: (task) => this.dependenciesFor_abyssPrivate(task),
        dependenciesForNode: (target) => this.tasks_abyssPrivate?.queries.dependencySummary(target),
        showTaskInList: (target, request) => this.showTaskInList(target, request),
        mountInteractions: (card, task, rowKey, context) => {
          this.mountTaskCardInteractions_abyssPrivate(card, task, rowKey, context);
        },
        reportFailure: (error) => {
          this.reportTaskRenderFailure_abyssPrivate(error);
        },
        openChildContextMenu: (event, child, row) => {
          const card = row.closest<HTMLElement>('.abyss-task-card');
          if (card === null) return;
          const menu = this.taskMenus_abyssPrivate.createTaskContextMenu(card, child);
          this.showTaskMenu_abyssPrivate(menu, event, card);
        },
        openStatusMenu: (event, task, completion) => {
          this.openStatusMenu_abyssPrivate(event, task, completion);
        },
        runStatusAction: (subject, action) =>
          this.statusPublication_abyssPrivate.run(subject, action),
        captureStatusTarget: (marker, current) => {
          this.statusPublication_abyssPrivate.capture(marker, current);
        },
        formatDate: (date) => this.formatDate_abyssPrivate(date, this.cardRenderDate_abyssPrivate),
        getDateClass: (date) =>
          this.getDateClass_abyssPrivate(date, this.cardRenderDate_abyssPrivate),
        getTagAppearance: (tag, groups) => this.getTagAppearance_abyssPrivate(tag, groups),
      },
    });
  }

  private createTaskSearch_abyssPrivate(
    organizationScheduler: TaskSearchOptions['organizationScheduler'],
  ): TaskSearch {
    return new TaskSearch({
      organizationScheduler,
      selection: () => this.taskCollectionSelection_abyssPrivate(),
      filterQuery: () => this.taskCollectionQuery_abyssPrivate(),
      state: this.state_abyssPrivate,
      search: this.searchApi_abyssPrivate,
      reads: this.tasks_abyssPrivate?.queries,
      settings: this.settings_abyssPrivate,
      view: () =>
        this.state_abyssPrivate.get('mode') === 'search'
          ? this.searchView_abyssPrivate
          : {
              list: taskCollectionListState(this.taskCollectionState_abyssPrivate()),
              relevance: false,
            },
      resolveLink: (target, sourcePath) =>
        this.app_abyssPrivate.metadataCache.getFirstLinkpathDest(target, sourcePath)?.path,
      navigation: this.navigation_abyssPrivate,
      host: {
        clearSelection: () => {
          this.clearResultsSelection_abyssPrivate();
        },
        renderControls: (host) => {
          const button = this.searchControls_abyssPrivate.renderViewStateButton(host);
          this.searchHeader_abyssPrivate = { host, button, chips: [] };
          this.syncSearchHeader_abyssPrivate();
        },
        destination: (root) => this.taskListDestination_abyssPrivate(root),
        installReveal: (receipt) => {
          this.taskSearchReveal_abyssPrivate.install({
            ...receipt,
            id: ++this.revealId_abyssPrivate,
          });
        },
        currentReveal: () => this.taskSearchReveal_abyssPrivate.current(),
        currentInclusion: () => this.creationInclusion_abyssPrivate?.inclusion,
        expireReveal: () => {
          this.clearCreationInclusion_abyssPrivate();
          this.taskSearchReveal_abyssPrivate.clear();
          this.render_abyssPrivate();
        },
        revealTask: (key, identity) => this.revealSearchTask_abyssPrivate(key, identity),
        beginResults: () => {
          this.beginTaskCardRender_abyssPrivate();
        },
        discardResults: () => {
          this.destroyTaskSurface_abyssPrivate();
        },
        renderRows: (host, organization, options) =>
          this.mountSearchRows_abyssPrivate(host, organization, options),
        completeResults: () => {
          this.completeTaskCardRender_abyssPrivate();
        },
      },
    });
  }

  private taskListDestination_abyssPrivate(root: TaskSnapshot): ListSelection {
    return taskSearchDestination({
      root,
      today: localDate(moment().format('YYYY-MM-DD')),
      settings: this.settings_abyssPrivate,
      projectPaths: new Set(
        this.projectStore_abyssPrivate?.list().map((project) => project.path) ?? [],
      ),
      configuredTags: this.searchDestinationTags_abyssPrivate(),
    });
  }

  async showTaskInList(target: TaskNodeRef, request: TaskListNavigationRequest): Promise<void> {
    this.cancelListActivation_abyssPrivate?.();
    const search = this.searchApi_abyssPrivate;
    const reads = this.tasks_abyssPrivate?.queries;
    if (search === undefined || reads === undefined)
      throw new TaskSearchError('unavailable', 'Task search unavailable');
    const activation = this.createListActivation_abyssPrivate(search, request);
    const { source, cancel, isCurrent: current } = activation;
    try {
      await this.prepareListActivation_abyssPrivate(search, activation);
      const navigationRequest = activation;
      const resolved = await resolveTaskListRef({
        reads,
        search,
        target,
        generation: source.generation ?? 0,
        request: navigationRequest,
      });
      if (resolved === undefined || !current()) {
        cancel();
        return;
      }
      await navigateTaskListTarget(
        { type: 'resolved', target: resolved },
        {
          search,
          state: this.state_abyssPrivate,
          navigation: this.navigation_abyssPrivate,
          request: navigationRequest,
          destination: (root) => this.taskListDestination_abyssPrivate(root),
          installReveal: (address, selection) => {
            this.taskSearchReveal_abyssPrivate.install({
              id: ++this.revealId_abyssPrivate,
              address,
              selection,
            });
          },
          onCommitted: cancel,
          afterCommit: () => request.onCommitted?.(resolved.root, resolved.path),
        },
      );
    } catch (error) {
      if (current()) this.reportListActivationFailure_abyssPrivate(error);
      cancel();
    }
  }

  private async prepareListActivation_abyssPrivate(
    search: TaskSearchApi,
    activation: ListActivation,
  ): Promise<void> {
    await search.prepare(activation.signal);
    if (!activation.isCurrent()) throw new TaskSearchError('aborted', 'Navigation cancelled');
    if (activation.source.observed?.phase !== 'ready')
      throw new TaskSearchError('unavailable', 'Task search unavailable');
    activation.source.generation = activation.source.observed.generation;
  }

  private reportListActivationFailure_abyssPrivate(error: unknown): void {
    if (error instanceof TaskSearchError && error.code === 'aborted') return;
    if (error instanceof TaskSearchError && error.code === 'stale') {
      new Notice(uiText('taskChangedShowItInTheTask'));
      return;
    }
    console.error('[abyss-tasks] task list navigation failed', {
      phase: 'resolution',
      category: error instanceof Error ? error.name : typeof error,
    });
    new Notice(uiText('couldNotShowTaskInTaskList'));
  }

  private createListActivation_abyssPrivate(
    search: TaskSearchApi,
    request: TaskListNavigationRequest,
  ): ListActivation {
    const controller = new AbortController();
    const intent = this.state_abyssPrivate.taskActivationGeneration;
    const window = this.el.ownerDocument.defaultView;
    const source: { generation?: number; observed?: TaskSearchState } = {};
    const current = (): boolean =>
      !controller.signal.aborted &&
      !request.signal.aborted &&
      request.isCurrent() &&
      this.el.isConnected &&
      this.el.ownerDocument.defaultView === window &&
      this.state_abyssPrivate.taskActivationGeneration === intent;
    let offSource = (): void => {};
    let offState = (): void => {};
    const cancel = (): void => {
      controller.abort();
      offSource();
      offState();
      request.signal.removeEventListener('abort', cancel);
      if (this.cancelListActivation_abyssPrivate === cancel)
        this.cancelListActivation_abyssPrivate = undefined;
    };
    this.cancelListActivation_abyssPrivate = cancel;
    request.signal.addEventListener('abort', cancel, { once: true });
    offState = this.state_abyssPrivate.onCommit(() => {
      if (!current()) cancel();
    });
    offSource = search.subscribe((state) => {
      source.observed = state;
      if (
        source.generation !== undefined &&
        (state.generation !== source.generation || state.phase !== 'ready')
      ) {
        if (current()) new Notice(uiText('taskChangedShowItInTheTask'));
        cancel();
      }
    });
    return { source, cancel, signal: controller.signal, isCurrent: current };
  }

  private createTaskSearchReveal_abyssPrivate(): TaskSearchReveal {
    return new TaskSearchReveal(
      () => this.el.ownerDocument.defaultView ?? null,
      () => this.state_abyssPrivate.taskSelectionIntentGeneration,
      (card) => {
        if (
          this.taskSurface_abyssPrivate?.search === undefined &&
          !(this.taskSurface_abyssPrivate?.surface instanceof TaskCanvasSurface)
        )
          this.scrollTaskCardIntoView_abyssPrivate(card);
      },
    );
  }

  private async revealSearchTask_abyssPrivate(
    key: string,
    identity: TaskSearchRowsIdentity,
  ): Promise<void> {
    const retained = this.taskSurface_abyssPrivate;
    const compact = retained?.search;
    if (retained === null || compact?.identity !== identity) return;
    if (this.taskSearchReveal_abyssPrivate.consumedScroll) {
      this.refreshSearchPulse_abyssPrivate(() => true);
      return;
    }
    const intent = this.state_abyssPrivate.taskSelectionIntentGeneration;
    const owner = retained.host.ownerDocument.defaultView;
    const controller = new AbortController();
    const abort = (): void => {
      controller.abort();
    };
    const current = (): boolean =>
      !controller.signal.aborted &&
      !identity.signal.aborted &&
      retained === this.taskSurface_abyssPrivate &&
      retained.search === compact &&
      intent === this.state_abyssPrivate.taskSelectionIntentGeneration &&
      retained.host.ownerDocument.defaultView === owner &&
      this.creationHostVisible_abyssPrivate(retained.host);
    const off = this.state_abyssPrivate.onCommit(() => {
      if (!current()) abort();
    });
    identity.signal.addEventListener('abort', abort, { once: true });
    const release = retained.surface.pin(key, abort);
    try {
      const ready = await this.prepareTaskReveal_abyssPrivate(retained, key, {
        signal: controller.signal,
        isCurrent: current,
      });
      if (ready === undefined) return;
      if (current()) this.taskSearchReveal_abyssPrivate.show(ready.card);
    } catch (error) {
      if (current()) this.reportTaskRenderFailure_abyssPrivate(error);
    } finally {
      off();
      release();
      identity.signal.removeEventListener('abort', abort);
      controller.abort();
    }
  }

  private async prepareTaskReveal_abyssPrivate(
    retained: TaskSurfaceState,
    key: string,
    request: TaskListNavigationRequest,
    options: { readonly expectedRef?: TaskRef; readonly scroll?: RevealLifetime } = {},
  ): Promise<{ task: TaskSnapshot; card: HTMLElement } | undefined> {
    const { expectedRef, scroll } = options;
    const lifetime = this.createRevealLifetime_abyssPrivate(retained, key, request, scroll);
    const current = lifetime.isCurrent;
    try {
      const task = await this.snapshotForKey_abyssPrivate(key, lifetime.signal);
      if (
        !current() ||
        task === undefined ||
        (expectedRef !== undefined && !this.sameCardRef_abyssPrivate(task.root.ref, expectedRef))
      )
        return undefined;
      return await this.settleTaskDestination_abyssPrivate(retained, key, task, lifetime);
    } catch (error) {
      if (!current()) return undefined;
      throw error;
    } finally {
      lifetime.cancel();
    }
  }

  private createRevealLifetime_abyssPrivate(
    retained: TaskSurfaceState,
    key: string,
    request: TaskListNavigationRequest,
    sharedScroll?: RevealLifetime,
  ): RevealLifetime {
    const compact = retained.search;
    const intent = this.state_abyssPrivate.taskSelectionIntentGeneration;
    const controller = new AbortController();
    const current = (): boolean =>
      !controller.signal.aborted &&
      !request.signal.aborted &&
      request.isCurrent() &&
      retained.search === compact &&
      retained.options.isCurrent?.() !== false &&
      intent === this.state_abyssPrivate.taskSelectionIntentGeneration;
    const scroll =
      sharedScroll ??
      this.createScrollLifetime_abyssPrivate(retained, {
        signal: controller.signal,
        isCurrent: current,
      });
    const abort = (): void => {
      controller.abort();
    };
    const release = retained.surface.pin(key, abort);
    const signals = [request.signal, scroll.signal, compact?.identity.signal];
    for (const signal of signals) signal?.addEventListener('abort', abort, { once: true });
    controller.signal.addEventListener(
      'abort',
      () => {
        release();
        for (const signal of signals) signal?.removeEventListener('abort', abort);
        if (sharedScroll === undefined) scroll.cancel();
      },
      { once: true },
    );
    if (signals.some((signal) => signal?.aborted === true)) abort();
    return {
      signal: controller.signal,
      isCurrent: () => {
        if (!current() || !scroll.isCurrent()) abort();
        return !controller.signal.aborted;
      },
      cancel: abort,
    };
  }

  private createScrollLifetime_abyssPrivate(
    retained: TaskSurfaceState,
    request: CreationRevealRequest,
  ): RevealLifetime {
    const controller = new AbortController();
    const abort = (): void => {
      controller.abort();
    };
    const window = retained.host.ownerDocument.defaultView;
    const current = (): boolean =>
      !controller.signal.aborted &&
      !request.signal.aborted &&
      request.isCurrent() &&
      retained === this.taskSurface_abyssPrivate &&
      retained.host.ownerDocument.defaultView === window &&
      this.creationHostVisible_abyssPrivate(retained.host);
    const scroll = this.taskCollectionScrollElement_abyssPrivate(retained.host);
    let expectedTop = scroll.scrollTop;
    const beforeWrite = (top: number): boolean => {
      if (!current() || top !== expectedTop) abort();
      return !controller.signal.aborted;
    };
    const onScroll = (): void => {
      beforeWrite(scroll.scrollTop);
    };
    const observer = {
      beforeWrite,
      afterWrite: (top: number) => {
        expectedTop = top;
      },
    };
    const release = retained.surface.observeNativeWrites(observer, abort);
    const document = retained.host.ownerDocument;
    const checkVisibility = (): void => {
      if (!current()) abort();
    };
    const visibilityObserver =
      window === null ? undefined : new window.ResizeObserver(checkVisibility);
    visibilityObserver?.observe(retained.host);
    document.addEventListener('visibilitychange', checkVisibility);
    request.signal.addEventListener('abort', abort, { once: true });
    scroll.addEventListener('scroll', onScroll, { passive: true });
    const off = this.state_abyssPrivate.onCommit(() => {
      if (!current()) abort();
    });
    this.creationAttempts_abyssPrivate.add(abort);
    const dispose = (): void => {
      off();
      release();
      visibilityObserver?.disconnect();
      document.removeEventListener('visibilitychange', checkVisibility);
      this.creationAttempts_abyssPrivate.delete(abort);
      scroll.removeEventListener('scroll', onScroll);
      request.signal.removeEventListener('abort', abort);
    };
    controller.signal.addEventListener('abort', dispose, { once: true });
    return {
      signal: controller.signal,
      isCurrent: () => beforeWrite(scroll.scrollTop),
      cancel: abort,
    };
  }

  private revealReceipts_abyssPrivate(): Array<Promise<TaskRenderOutcome>> {
    return [...this.ordinaryCards_abyssPrivate.values()].map((card) => card.settled);
  }

  private async settleRevealRows_abyssPrivate(
    retained: TaskSurfaceState,
    key: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    const rows = retained.search?.rows;
    const receipts =
      rows === undefined
        ? this.revealReceipts_abyssPrivate()
        : [rows.settleRow(key, signal), rows.settleMounted(signal)];
    let release = (): void => {};
    const cancelled = new Promise<TaskRenderOutcome[]>((resolve) => {
      const abort = (): void => {
        resolve([{ type: 'cancelled' }]);
      };
      signal.addEventListener('abort', abort, { once: true });
      release = () => {
        signal.removeEventListener('abort', abort);
      };
      if (signal.aborted) abort();
    });
    try {
      const outcomes = await Promise.race([Promise.all(receipts), cancelled]);
      for (const outcome of outcomes) {
        if (outcome.type === 'failed') throw outcome.error;
        if (outcome.type !== 'ready') return false;
      }
      return true;
    } finally {
      release();
    }
  }

  private async settleTaskDestination_abyssPrivate(
    retained: TaskSurfaceState,
    key: string,
    task: TaskNodeSnapshot,
    lifetime: TaskListNavigationRequest,
  ): Promise<{ task: TaskSnapshot; card: HTMLElement } | undefined> {
    for (let round = 0; round < 8 && lifetime.isCurrent(); round++) {
      const outcome = await this.settleDestinationRound_abyssPrivate(retained, key, lifetime);
      if (outcome.type === 'cancelled') return undefined;
      if (outcome.type === 'changed') continue;
      const card = outcome.card;
      const mounted = this.mountedProjection_abyssPrivate(key);
      if (mounted === undefined || !sameTaskNodeRef(task.target, mounted.target)) return undefined;
      return { task: task.root, card };
    }
    if (lifetime.isCurrent()) throw new Error('Task destination receipts did not converge');
    return undefined;
  }

  private async settleDestinationRound_abyssPrivate(
    retained: TaskSurfaceState,
    key: string,
    lifetime: TaskListNavigationRequest,
  ): Promise<{ type: 'cancelled' } | { type: 'changed' } | { type: 'ready'; card: HTMLElement }> {
    const rows = retained.search?.rows;
    if (!(await this.settleRevealRows_abyssPrivate(retained, key, lifetime.signal)))
      return { type: 'cancelled' };
    if (!lifetime.isCurrent()) return { type: 'cancelled' };
    const revision = rows?.receiptRevision;
    const receipts = this.revealReceipts_abyssPrivate();
    const card = retained.surface.reveal(key, { waitForReady: true });
    if (!lifetime.isCurrent() || card === undefined) return { type: 'cancelled' };
    if (!(await this.settleRevealRows_abyssPrivate(retained, key, lifetime.signal)))
      return { type: 'cancelled' };
    if (!lifetime.isCurrent()) return { type: 'cancelled' };
    const changed = this.revealReceiptsChanged_abyssPrivate(rows, revision, receipts);
    return this.destinationRoundOutcome_abyssPrivate(card, changed);
  }

  private destinationRoundOutcome_abyssPrivate(
    card: HTMLElement | 'pending',
    changed: boolean,
  ): { type: 'cancelled' } | { type: 'changed' } | { type: 'ready'; card: HTMLElement } {
    if (changed) return { type: 'changed' };
    return card === 'pending' ? { type: 'cancelled' } : { type: 'ready', card };
  }

  private revealReceiptsChanged_abyssPrivate(
    rows: TaskSearchRows | undefined,
    revision: number | undefined,
    receipts: Array<Promise<TaskRenderOutcome>>,
  ): boolean {
    return rows === undefined
      ? !this.sameRevealReceipts_abyssPrivate(receipts)
      : revision !== rows.receiptRevision;
  }

  private sameRevealReceipts_abyssPrivate(receipts: Array<Promise<TaskRenderOutcome>>): boolean {
    const current = this.revealReceipts_abyssPrivate();
    return (
      receipts.length === current.length &&
      receipts.every((receipt, index) => current[index] === receipt)
    );
  }

  private searchDestinationTags_abyssPrivate(): string[] {
    const settings = this.settings_abyssPrivate;
    const observed = this.queries_abyssPrivate.observedTags();
    return [
      ...settings.pinnedTags,
      ...settings.tagGroups
        .filter((group) => group.archived !== true)
        .flatMap((group) =>
          tagNavigationGroupTags(
            { ...group, origin: 'configured', archived: false },
            observed,
            settings.tagGroups,
          ),
        ),
    ].filter((tag) => !isTagNavigationArchived(settings, tag));
  }

  private createSearchControls_abyssPrivate(): ListViewControls {
    return new ListViewControls({
      observedTags: () => this.queries_abyssPrivate.observedTags(),
      state: this.state_abyssPrivate,
      settings: this.settings_abyssPrivate,
      statusRegistry: this.statusRegistry_abyssPrivate,
      interactionOwnership: this.interactionOwnership_abyssPrivate,
      saveViewState: this.onSaveViewState_abyssPrivate,
      host: { root: () => this.el, formatDate: (value) => this.formatDate_abyssPrivate(value) },
      statePort: this.createSearchStatePort_abyssPrivate(),
    });
  }

  followTagRename(change: TagRenameChange): void {
    this.listViewControls_abyssPrivate.followSourceRename(change);
    const { list } = this.searchView_abyssPrivate;
    const tags = list.tagGroupPrefixes;
    if (tags === undefined) return;
    const renamed = renameTagGroupPrefixes(tags, change);
    if (tags.length === renamed.length && tags.every((tag, i) => tag === renamed[i])) return;
    this.searchControls_abyssPrivate.closeViewStatePopover();
    this.setSearchList_abyssPrivate({ ...list, tagGroupPrefixes: renamed });
  }

  private setSearchList_abyssPrivate(list: ListViewState): void {
    this.searchView_abyssPrivate = { ...this.searchView_abyssPrivate, list };
    this.syncSearchHeader_abyssPrivate();
    if (this.state_abyssPrivate.get('mode') === 'search') this.taskSearch_abyssPrivate.refresh();
  }

  private createSearchStatePort_abyssPrivate(): ListViewControlsStatePort {
    return {
      read: () => this.searchView_abyssPrivate.list,
      write: (list) => {
        this.setSearchList_abyssPrivate(list);
      },
      relevance: () => this.searchView_abyssPrivate.relevance,
      setRelevance: (relevance) => {
        this.searchView_abyssPrivate = { ...this.searchView_abyssPrivate, relevance };
        this.syncSearchHeader_abyssPrivate();
        this.taskSearch_abyssPrivate.refresh();
      },
      canUseRelevance: () => true,
    };
  }

  private syncSearchHeader_abyssPrivate(): void {
    const header = this.searchHeader_abyssPrivate;
    if (header === null) return;
    header.chips = this.searchControls_abyssPrivate.renderPropertyChips(
      header.host,
      header.button,
      header.chips,
    );
    header.button.toggleClass(
      'abyss-view-state-btn--active',
      this.searchView_abyssPrivate.list.filters.length > 0 ||
        this.searchView_abyssPrivate.list.groupBy !== 'none' ||
        this.searchView_abyssPrivate.list.tagGroupPrefixes !== undefined ||
        !this.searchView_abyssPrivate.relevance,
    );
  }

  private clearResultsSelection_abyssPrivate(): void {
    const selected = this.rowSelection_abyssPrivate.size > 0;
    this.state_abyssPrivate.clearTaskRows();
    this.rowSelection_abyssPrivate.clear();
    this.taskCommands_abyssPrivate.retireSelectionEvidence();
    this.updateSelectionVisuals_abyssPrivate();
    if (selected)
      this.el
        .querySelector('.abyss-selection-live')
        ?.setText(uiText('selectionClearedForTheNewQuery'));
  }

  private async mountSearchRows_abyssPrivate(
    host: HTMLElement,
    organization: TaskSearchOrganization,
    options: TaskSearchRowOptions,
  ): Promise<TaskRenderOutcome> {
    if (
      this.taskSurface_abyssPrivate?.host !== host ||
      this.taskSurface_abyssPrivate.search === undefined ||
      !this.taskSurfaceMatchesView_abyssPrivate()
    ) {
      if (!this.createSearchSurface_abyssPrivate(host, options.identity))
        return { type: 'cancelled' };
    }
    const retained = this.taskSurface_abyssPrivate;
    const compact = retained?.search;
    if (retained === null || compact === undefined) return { type: 'cancelled' };
    const previous = compact.order;

    retained.tagGroups = this.effectiveTagGroups_abyssPrivate();
    retained.options = {
      signal: options.identity.signal,
      isCurrent: options.isCurrent,
      reportFailure: options.reportFailure,
    };
    this.compactPresentation_abyssPrivate = options;
    const displayOrganization = {
      ...organization,
      rows: this.prepareCollectionRows_abyssPrivate(organization.rows),
    };
    const order = compact.rows.set(displayOrganization, options.groupBy, options.identity);
    this.reconcileCompactSelection_abyssPrivate(order, organization.generation);
    retained.search = {
      rows: compact.rows,
      identity: options.identity,
      order,
      revealOwner: searchRevealOwner(organization),
    };
    this.invalidateCompactInteractions_abyssPrivate(previous, order);
    this.mountedRows_abyssPrivate = retained.surface;
    retained.surface.update(
      order,
      {
        revision: JSON.stringify([
          this.settings_abyssPrivate.sourceNoteDisplay,
          this.settings_abyssPrivate.taskFilePath,
          retained.tagGroups,
        ]),
        preserveAnchor: options.preserveAnchor,
        indexedHeights: this.taskRowHeights_abyssPrivate(),
        estimate: (row) => initialRowHeights[row.kind],
        measurementRevision: (row) =>
          row.kind === 'group'
            ? `${row.label}:${row.count}`
            : JSON.stringify(
                this.rowMeasurementIdentity_abyssPrivate(
                  row.task,
                  options.identity.semanticsRevision,
                ),
              ),
      },
      'throw',
    );
    this.updateSelectionVisuals_abyssPrivate();
    this.creationInclusion_abyssPrivate?.publish();
    this.refreshTaskDropReveal_abyssPrivate();
    return compact.rows.settleMounted(options.identity.signal);
  }

  private reconcileCompactSelection_abyssPrivate(
    next: TaskListRows<TaskSearchOccurrence>,
    generation: number,
  ): void {
    const physicalKeys = new Map<string, string>();
    const candidates = this.selectionCandidates_abyssPrivate(this.selectionRows_abyssPrivate);
    for (const [key, before] of candidates) {
      const occurrence = next.firstOccurrenceOf(key);
      const after = occurrence === undefined ? undefined : next.task(occurrence);
      if (
        after !== undefined &&
        ('address' in before
          ? taskSearchAddressKey(before.address) === taskSearchAddressKey(after.address)
          : this.tasks_abyssPrivate?.queries.matchesSearchAddress(
              after.address,
              before.target,
              generation,
            ) === true)
      )
        physicalKeys.set(key, key);
    }
    this.taskCommands_abyssPrivate.archiveSelectionRebase(
      (task) => {
        const key = taskRowKey(task);
        const occurrence = next.firstOccurrenceOf(key);
        const after = occurrence === undefined ? undefined : next.task(occurrence);
        return after !== undefined &&
          this.tasks_abyssPrivate?.queries.matchesSearchAddress(
            after.address,
            { type: 'task', ref: task.ref },
            generation,
          ) === true
          ? key
          : undefined;
      },
      (proof) => {
        for (const [before, after] of proof) physicalKeys.set(before, after);
        this.taskCommands_abyssPrivate.ownedSelectionRebase(
          (task) => {
            const key = `${task.root.source.filePath}:${taskNodeSourceLine(task.target)}`;
            const occurrence = next.firstOccurrenceOf(key);
            const after = occurrence === undefined ? undefined : next.task(occurrence);
            return after !== undefined &&
              this.tasks_abyssPrivate?.queries.matchesSearchAddress(
                after.address,
                task.target,
                generation,
              ) === true
              ? key
              : undefined;
          },
          (owned) => {
            for (const [before, after] of owned) physicalKeys.set(before, after);
            this.bindSelectionRows_abyssPrivate(next, physicalKeys);
          },
        );
      },
    );
    this.selectionGeneration_abyssPrivate = generation;
  }

  private isTaskKanban_abyssPrivate(): boolean {
    return (
      this.isTaskCollection_abyssPrivate() &&
      this.taskCollectionState_abyssPrivate().view === 'kanban'
    );
  }

  private dashboardTaskPath_abyssPrivate(): string | undefined {
    const project = this.state_abyssPrivate.get('projectsPanel');
    return this.state_abyssPrivate.get('mode') === 'projects' && project.view === 'dashboard'
      ? project.path
      : undefined;
  }
  private isTaskCollection_abyssPrivate(): boolean {
    return (
      this.state_abyssPrivate.get('mode') === 'tasks' ||
      this.dashboardTaskPath_abyssPrivate() !== undefined
    );
  }
  private taskCollectionSelection_abyssPrivate(): ListSelection {
    const path = this.dashboardTaskPath_abyssPrivate();
    return path === undefined
      ? this.state_abyssPrivate.get('selectedList')
      : { type: 'project', path };
  }
  private taskCollectionState_abyssPrivate(): ListViewState {
    const path = this.dashboardTaskPath_abyssPrivate();
    if (path === undefined) return this.state_abyssPrivate.get('centerListViewState');
    const key = `project:${path}`;
    return this.settings_abyssPrivate.listViewStates?.[key] ?? getListViewDefaults(key);
  }
  private taskCollectionQuery_abyssPrivate(): string {
    const path = this.dashboardTaskPath_abyssPrivate();
    return path === undefined
      ? this.state_abyssPrivate.get('centerFilter')
      : (this.projectTaskQueries_abyssPrivate.get(path) ?? '');
  }
  private setTaskCollectionQuery_abyssPrivate(query: string): void {
    const path = this.dashboardTaskPath_abyssPrivate();
    if (path === undefined) this.state_abyssPrivate.set('centerFilter', query);
    else if (this.taskCollectionQuery_abyssPrivate() !== query) {
      this.projectTaskQueries_abyssPrivate.set(path, query);
      if (!this.searchCanvas_abyssPrivate()) this.taskCollectionChanged_abyssPrivate();
    }
  }
  private searchCanvas_abyssPrivate(): boolean {
    const surface = this.taskSurface_abyssPrivate?.surface;
    if (!(surface instanceof TaskCanvasSurface)) return false;
    surface.search(this.taskCollectionQuery_abyssPrivate());
    return true;
  }
  private taskCollectionChanged_abyssPrivate(): void {
    this.menuIntent_abyssPrivate.abort();
    this.clearCreationInclusion_abyssPrivate();
    this.cancelCreationAttempts_abyssPrivate();
    this.captureContextRevision_abyssPrivate++;
    this.captureSessions_abyssPrivate.cancelStaleListCapture();
    this.render_abyssPrivate();
  }

  private taskCollectionView_abyssPrivate(): TaskCollectionView {
    return this.isTaskCollection_abyssPrivate()
      ? (this.taskCollectionState_abyssPrivate().view ?? 'list')
      : 'list';
  }
  private taskSurfaceMatchesView_abyssPrivate(): boolean {
    if (this.taskSurface_abyssPrivate?.viewKey !== this.taskViewportKey_abyssPrivate())
      return false;
    const surface = this.taskSurface_abyssPrivate?.surface;
    const view = this.taskCollectionView_abyssPrivate();
    if (view === 'canvas') return surface instanceof TaskCanvasSurface;
    if (view === 'timeline') return surface instanceof TaskTimelineSurface;
    if (view === 'kanban') return surface instanceof TaskKanbanSurface;
    return surface instanceof TaskListSurface;
  }
  private timelineSnapshot_abyssPrivate(key: string): TaskNodeSnapshot | undefined {
    const value = this.taskSurface_abyssPrivate?.surface.rows.task(key);
    if (value === undefined) return undefined;
    return 'root' in value ? value : this.mountedSnapshots_abyssPrivate.get(key);
  }
  private createTaskTimelineSurface_abyssPrivate(
    options: TaskListSurfaceOptions<SurfaceTask>,
  ): TaskTimelineSurface<SurfaceTask> {
    return new TaskTimelineSurface(options, {
      mountContext: (host, layout) =>
        this.dashboardTaskPath_abyssPrivate() === undefined
          ? undefined
          : this.projectsPanel_abyssPrivate?.mountDashboardTimeline(host, layout),
      settings: () =>
        normalizeTaskTimelineSettings(this.taskCollectionState_abyssPrivate().timeline),
      now: () => new Date(),
      planning: (value) => ('root' in value ? value.node.planning : value.menu.planning),
      completed: (value) => ('root' in value ? value.node.status : value.menu.status) === 'done',
      snapshot: (key) => this.timelineSnapshot_abyssPrivate(key),
      commit: (task, patch, accept) =>
        this.taskCommands_abyssPrivate.setTaskPlanningDates(task, patch, accept),
      select: (_key, focus) => {
        focus.focus({ preventScroll: true });
      },
      inspect: (key) => {
        const task = this.timelineSnapshot_abyssPrivate(key);
        if (task !== undefined) this.openTaskDetails_abyssPrivate(task);
      },
      openDates: (key, anchor) => {
        const task = this.timelineSnapshot_abyssPrivate(key);
        if (task !== undefined) this.openTaskDatePicker_abyssPrivate(anchor, [task]);
      },
      changeScale: (scale) => {
        this.listViewControls_abyssPrivate.updateTimeline({ scale });
      },
    });
  }

  private restoreTaskTimeline_abyssPrivate(
    options: TaskListSurfaceOptions<SurfaceTask>,
    saved: TaskCollectionScroll | undefined,
  ): TaskTimelineSurface<SurfaceTask> {
    const surface = this.createTaskTimelineSurface_abyssPrivate(options);
    if (saved?.type === 'timeline') surface.restoreScroll(saved.value);
    if (this.resetTimelineFocus_abyssPrivate) surface.focusToday();
    this.resetTimelineFocus_abyssPrivate = false;
    return surface;
  }

  private createCanvas_abyssPrivate(
    options: TaskListSurfaceOptions<SurfaceTask>,
  ): TaskCanvasSurface<SurfaceTask> {
    const api = this.tasks_abyssPrivate;
    const inspector = this.canvasInspector_abyssPrivate;
    const create = async (
      title: string,
      signal: AbortSignal,
      prepared?: CaptureTarget,
    ): Promise<TaskNodeSnapshot | null | undefined> => {
      const task = await this.captureSessions_abyssPrivate.createCanvasTask(
        title,
        signal,
        prepared,
      );
      return task === undefined || task === null ? task : rootTaskNodeSnapshot(task);
    };
    const canvas: TaskCanvasSurface<SurfaceTask> = new TaskCanvasSurface(options, {
      ...(this.taskShell_abyssPrivate !== null && {
        search: this.taskShell_abyssPrivate.filterInput,
      }),
      resizeTray: (unlinkedRows) => {
        this.listViewControls_abyssPrivate.updateCanvas({ unlinkedRows });
      },
      camera: {
        ...this.listViewControls_abyssPrivate.canvasCamera(),
        lastTask:
          taskStackRowKey(this.state_abyssPrivate.get('taskStack')) ??
          this.lastOpenedTasks_abyssPrivate.get(this.listViewControls_abyssPrivate.activeListKey()),
      },
      registry: this.statusRegistry_abyssPrivate,
      draggedChild: () => {
        const payload = this.state_abyssPrivate.get('draggingTaskNode');
        return payload?.source === 'inspector-subtask' ? payload.task : undefined;
      },
      clear: () => {
        this.clearTaskSelection_abyssPrivate();
        this.state_abyssPrivate.set('taskStack', []);
      },
      ...(inspector === undefined
        ? {}
        : {
            inspector: async (dependencies, signal) => {
              const current = this.captureCreationSelection();
              const target = await this.captureSessions_abyssPrivate.canvasTarget();
              if (signal.aborted || !current()) return;
              const { session, initial } = target;
              const preview = session.previewContext?.({
                markdownBody: commandBodyForCapture(target, ''),
                ...(initial !== undefined && { initial }),
              });
              const metadata =
                preview?.type === 'ready'
                  ? preview.metadata
                  : { planning: {}, tags: [], priority: 'D' as const };
              const filePath = session.type === 'ready' ? session.destination.filePath : '';
              return {
                ...inspector({ dependencies, metadata, filePath }),
                create: (title, active) => create(title, active, target),
              };
            },
          }),
      captureSelection: () => this.captureCreationSelection(),
      resolve: (target) => resolveCanvasTask(api?.queries, target),
      select: (node) => {
        this.state_abyssPrivate.set('taskStack', [node.root, ...node.path]);
      },
      create,
      commit: async (edit) => {
        if (api === undefined) throw new Error('Task editing unavailable');
        return commitCanvasEdit(api, edit);
      },
      undo: async (change) => (api === undefined ? undefined : undoCanvasLinks(api, change)),
      refresh: () => {
        if (this.taskSurface_abyssPrivate?.surface === canvas) this.render_abyssPrivate();
      },
    });
    return canvas;
  }

  private createTaskCollectionSurface_abyssPrivate(
    options: TaskListSurfaceOptions<SurfaceTask>,
    scrollReservePx = 0,
  ): TaskCollectionSurface<SurfaceTask> {
    const key = this.taskViewportKey_abyssPrivate();
    const saved = key === undefined ? undefined : this.taskScroll_abyssPrivate.get(key);
    if (this.taskCollectionView_abyssPrivate() === 'canvas')
      return this.createCanvas_abyssPrivate(options);
    if (this.taskCollectionView_abyssPrivate() === 'timeline')
      return this.restoreTaskTimeline_abyssPrivate(options, saved);
    if (!this.isTaskKanban_abyssPrivate()) {
      const surface = new TaskListSurface(options, scrollReservePx);
      if (saved?.type === 'list') surface.restoreScroll(saved.value);
      return surface;
    }
    const tabId = activeTaskViewId(this.taskCollectionState_abyssPrivate());
    const surface = new TaskKanbanSurface(options, {
      createTask: (status, _host, trigger) => {
        this.captureSessions_abyssPrivate.openKanbanCapture(status, trigger, tabId);
      },
      toggleColumn: (key) => {
        this.listViewControls_abyssPrivate.toggleColumn(key);
      },
    });
    if (saved?.type === 'kanban') surface.restoreScroll(saved.value);
    this.taskKanbanDrag_abyssPrivate = new TaskKanbanDrag({
      host: options.host,
      state: this.state_abyssPrivate,
      statuses: () => this.statusRegistry_abyssPrivate.all(),
      capture: (key) => this.captureKanbanSelection_abyssPrivate(key, surface),
      drop: (task, status, accept) => {
        const rows = surface.rows;
        const key = rows.firstOccurrenceOf(
          `${task.root.source.filePath}:${taskNodeSourceLine(task.target)}`,
        );
        const row = key === undefined ? undefined : rows.rowAt(rows.rowIndexOf(key));
        const completion = row?.kind === 'task' ? row.presentation?.completion : undefined;
        return this.statusPublication_abyssPrivate.run(task.node, (current) =>
          this.taskCommands_abyssPrivate.setTaskStatusInColumn(current, status, {
            completion: completion ?? { kind: 'allowed' },
            onChanged: (destination) => {
              this.queueTaskDropReveal_abyssPrivate(destination, surface);
            },
            accept: () =>
              accept() &&
              this.taskSurface_abyssPrivate?.surface === surface &&
              this.isTaskKanban_abyssPrivate(),
          }),
        );
      },
    });
    return surface;
  }

  private captureKanbanSelection_abyssPrivate(
    key: string,
    surface: TaskKanbanSurface<SurfaceTask>,
  ): ((status: TaskStatusDef, accept: () => boolean) => Promise<void>) | undefined {
    if (!this.rowSelection_abyssPrivate.has(key) || this.rowSelection_abyssPrivate.size < 2)
      return undefined;
    const targets = this.taskMenuTargets_abyssPrivate();
    return async (status, accept) => {
      if (!accept()) return;
      const selected = await targets.resolve(targets.signal);
      await this.taskCommands_abyssPrivate.setBulkTaskStatusInColumn(
        selected,
        status,
        () =>
          accept() &&
          this.taskSurface_abyssPrivate?.surface === surface &&
          this.isTaskKanban_abyssPrivate(),
      );
    };
  }

  private queueTaskDropReveal_abyssPrivate(
    destination: TaskOccurrenceResult,
    surface: TaskKanbanSurface<SurfaceTask>,
  ): void {
    this.taskDropReveal_abyssPrivate?.controller.abort();
    this.cancelTaskDropPulse_abyssPrivate?.();
    this.taskDropReveal_abyssPrivate = {
      destination,
      surface,
      intent: this.state_abyssPrivate.taskSelectionIntentGeneration,
      controller: new AbortController(),
      revealing: false,
    };
    this.refreshTaskDropReveal_abyssPrivate();
  }

  private refreshTaskDropReveal_abyssPrivate(): void {
    const pending = this.taskDropReveal_abyssPrivate;
    const retained = this.taskSurface_abyssPrivate;
    if (pending === undefined || retained === null || pending.revealing) return;
    const current = (): boolean => this.taskDropCurrent_abyssPrivate(pending);
    if (!current()) {
      pending.controller.abort();
      this.taskDropReveal_abyssPrivate = undefined;
      return;
    }
    const key = retained.surface.rows.firstOccurrenceOf(
      `${pending.destination.root.source.filePath}:${taskNodeSourceLine(pending.destination.target)}`,
    );
    if (key === undefined) return;
    if (!this.taskDropRowCurrent_abyssPrivate(retained, key, pending)) return;
    pending.revealing = true;
    runAsyncAction(
      this.prepareTaskReveal_abyssPrivate(
        retained,
        key,
        {
          signal: pending.controller.signal,
          isCurrent: current,
        },
        { expectedRef: pending.destination.root.ref },
      )
        .then((ready) => {
          if (ready === undefined || !current()) return;
          this.pulseTaskDrop_abyssPrivate(ready.card);
        })
        .finally(() => {
          if (this.taskDropReveal_abyssPrivate === pending)
            this.taskDropReveal_abyssPrivate = undefined;
          pending.controller.abort();
        }),
      uiText('couldNotRevealMovedTask'),
    );
  }

  private taskDropCurrent_abyssPrivate(pending: TaskDropReveal): boolean {
    return (
      this.taskDropReveal_abyssPrivate === pending &&
      !pending.controller.signal.aborted &&
      this.taskSurface_abyssPrivate?.surface === pending.surface &&
      this.state_abyssPrivate.taskSelectionIntentGeneration === pending.intent &&
      this.queries_abyssPrivate.resolve(pending.destination.root.ref).type === 'exact'
    );
  }

  private taskDropRowCurrent_abyssPrivate(
    retained: TaskSurfaceState,
    key: string,
    pending: TaskDropReveal,
  ): boolean {
    const row = retained.surface.rows.task(key);
    if (row === undefined) return false;
    return 'root' in row
      ? this.sameCardRef_abyssPrivate(row.root.ref, pending.destination.root.ref)
      : this.tasks_abyssPrivate?.queries.matchesSearchAddress(
          row.address,
          pending.destination.target,
          retained.search?.identity.generation ?? -1,
        ) === true;
  }

  private clearTaskDropReveal_abyssPrivate(): void {
    this.taskDropReveal_abyssPrivate?.controller.abort();
    this.taskDropReveal_abyssPrivate = undefined;
    this.cancelTaskDropPulse_abyssPrivate?.();
  }

  private pulseTaskDrop_abyssPrivate(card: HTMLElement): void {
    this.cancelTaskDropPulse_abyssPrivate?.();
    const owner = card.ownerDocument.defaultView;
    if (owner === null) return;
    card.addClass('is-search-revealed');
    const clear = (): void => {
      owner.clearTimeout(timer);
      card.removeClass('is-search-revealed');
      this.cancelTaskDropPulse_abyssPrivate = undefined;
    };
    const timer = owner.setTimeout(clear, 1600);
    this.cancelTaskDropPulse_abyssPrivate = clear;
  }

  private taskViewportKey_abyssPrivate(): string | undefined {
    if (!this.isTaskCollection_abyssPrivate()) return undefined;
    return JSON.stringify([
      this.listViewControls_abyssPrivate.activeListKey(),
      activeTaskViewId(this.taskCollectionState_abyssPrivate()),
    ]);
  }
  private taskCollectionScrollElement_abyssPrivate(host: HTMLElement): HTMLElement {
    return host;
  }

  private prepareCollectionRows_abyssPrivate<T extends SurfaceTask>(
    rows: TaskListRows<T>,
  ): TaskListRows<T> {
    const surface = this.taskSurface_abyssPrivate?.surface;
    this.taskKanbanDrag_abyssPrivate?.refresh();
    if (surface instanceof TaskTimelineSurface)
      return buildTaskTimelineRows(
        rows,
        normalizeTaskTimelineSettings(this.taskCollectionState_abyssPrivate().timeline),
        this.statusRegistry_abyssPrivate.all(),
        (task) => ('root' in task ? taskNodeMembershipValue(task) : task.menu),
      );
    if (!(surface instanceof TaskKanbanSurface)) return rows;
    const settings = normalizeTaskKanbanSettings(this.taskCollectionState_abyssPrivate().kanban);
    const model = buildTaskKanbanModel(
      rows,
      this.statusRegistry_abyssPrivate.grouped().flatMap((group) => group.statuses),
      settings,
      (task) => ('root' in task ? task.node : task.menu),
    );
    surface.setModel(model, settings);
    return model.rows;
  }

  private createSearchSurface_abyssPrivate(
    host: HTMLElement,
    identity: TaskSearchRowsIdentity,
  ): boolean {
    this.destroyTaskSurface_abyssPrivate();
    const search = this.searchApi_abyssPrivate;
    const owner = host.ownerDocument.defaultView;
    if (search === undefined || owner === null) return false;
    const rows = new TaskSearchRows({
      search,
      ...(this.isTaskCollection_abyssPrivate() && {
        onDateCapture: (date) => {
          this.captureSessions_abyssPrivate.openDateCapture(date);
        },
      }),
      scheduler: createBrowserTaskScheduler(owner),
      ...(this.taskCollectionView_abyssPrivate() === 'timeline' && {
        visibleTimelineRows: () => {
          const surface = this.taskSurface_abyssPrivate?.surface;
          return surface instanceof TaskTimelineSurface ? surface.visibleMountedKeys() : [];
        },
      }),
      prepareDependencies: (g, signal) =>
        this.tasks_abyssPrivate?.queries.prepareDependencies(g, signal) ??
        Promise.reject(new Error('Task dependency capability missing')),
      isCurrent: (identity) =>
        this.taskSurface_abyssPrivate?.search?.identity === identity &&
        this.taskSurface_abyssPrivate.options.isCurrent?.() !== false,
      mountCard: (element, task, occurrence) =>
        this.mountCompactCard_abyssPrivate(element, task, occurrence),
      updateCard: (card, task, occurrence) =>
        this.updateCompactCard_abyssPrivate(card, task, occurrence),
      refreshMeasurements: () => this.taskSurface_abyssPrivate?.surface.refreshMeasurements(),
      reportFailure: (error) => {
        this.reportTaskRenderFailure_abyssPrivate(error);
      },
    });
    const surface = this.createTaskCollectionSurface_abyssPrivate({
      host,
      scroll: this.taskCollectionScrollElement_abyssPrivate(host),
      ...(this.taskCollectionView_abyssPrivate() === 'timeline' && { stagedMounts: 'detached' }),
      mount: (container, row) => {
        if (row.kind === 'task' && 'root' in row.task) throw new Error('Expected compact row');
        const mount = rows.mount(
          container,
          row.kind === 'group' ? row : { ...row, task: row.task as TaskSearchOccurrence },
        );
        return {
          ...mount,
          destroy: () => {
            this.mountedSnapshots_abyssPrivate.delete(row.key);
            mount.destroy();
          },
        };
      },
      mountedChanged: () => {
        rows.mountedChanged(surface.mountedKeys());
        this.patchMountedSelection_abyssPrivate();
        this.scheduleTaskRowsSettled_abyssPrivate();
      },
      reportFailure: (error) => {
        this.reportTaskRenderFailure_abyssPrivate(error);
      },
    });
    this.taskSurface_abyssPrivate = {
      viewKey: this.taskViewportKey_abyssPrivate(),
      host,
      surface,
      tagGroups: [],
      options: {},
      search: { rows, identity, order: indexedRows<TaskSearchOccurrence>([]) },
    };
    return true;
  }

  private compactPresentation_abyssPrivate: TaskSearchRowOptions | undefined;
  private taskRowRevision_abyssPrivate(task: SurfaceTask): string {
    return 'root' in task ? task.root.ref.revision : String(task.address.version);
  }
  private rowMeasurementIdentity_abyssPrivate(
    task: SurfaceTask,
    semanticsRevision?: number,
  ): unknown {
    return 'root' in task ? task.target : [task.address, semanticsRevision];
  }
  private compactCardOptions_abyssPrivate(
    task: TaskNodeSnapshot,
    occurrence: TaskSearchOccurrence,
  ): Parameters<TaskCardMount['update']>[2] {
    const options = this.compactPresentation_abyssPrivate;
    return {
      ...this.taskCardOptions_abyssPrivate(task, occurrence.key),
      interactionRevision: taskSearchAddressKey(occurrence.address),
      projection: task,
      occurrence: occurrence.presentation,
      search: options?.presentation?.(task.root, occurrence.address),
      highlight: options?.highlight,
      onActivate:
        options?.onActivate === undefined
          ? undefined
          : () => options.onActivate?.(occurrence.address),
    };
  }
  private mountCompactCard_abyssPrivate(
    element: HTMLElement,
    task: TaskNodeSnapshot,
    occurrence: TaskSearchOccurrence,
  ): TaskCardMount {
    const card = this.taskCardRenderer_abyssPrivate.mountInto(
      element,
      task.root,
      this.taskSurface_abyssPrivate?.tagGroups ?? [],
      this.compactCardOptions_abyssPrivate(task, occurrence),
    );
    this.mountedSnapshots_abyssPrivate.set(occurrence.key, task);
    this.observeTaskCardReceipt_abyssPrivate(card);
    return card;
  }
  private updateCompactCard_abyssPrivate(
    card: TaskCardMount,
    task: TaskNodeSnapshot,
    occurrence: TaskSearchOccurrence,
  ): TaskCardMount {
    this.mountedSnapshots_abyssPrivate.set(occurrence.key, task);
    const flags = this.compactCardOptions_abyssPrivate(task, occurrence);
    if (!card.accepts(task.root, flags)) {
      const element = card.element;
      const parent = element.parentElement;
      const next = element.nextSibling;
      card.destroy();
      element.empty();
      const replacement = this.mountCompactCard_abyssPrivate(element, task, occurrence);
      parent?.insertBefore(element, next);
      return replacement;
    }
    card.update(task.root, this.taskSurface_abyssPrivate?.tagGroups ?? [], flags);
    this.observeTaskCardReceipt_abyssPrivate(card);
    return card;
  }

  private mountedProjection_abyssPrivate(key: string): TaskNodeSnapshot | undefined {
    if (this.taskSurface_abyssPrivate?.search !== undefined)
      return this.mountedSnapshots_abyssPrivate.get(key);
    const task = this.mountedRows_abyssPrivate.rows.task(key);
    return task !== undefined && 'root' in task ? task : undefined;
  }
  private mountedSnapshot_abyssPrivate(key: string): TaskSnapshot | undefined {
    if (this.taskSurface_abyssPrivate?.search !== undefined)
      return this.mountedSnapshots_abyssPrivate.get(key)?.root;
    const task = this.mountedRows_abyssPrivate.rows.task(key);
    return task !== undefined && 'root' in task ? task.root : undefined;
  }
  private invalidateCompactInteractions_abyssPrivate(
    previous: TaskListRows<TaskSearchOccurrence>,
    next: TaskListRows<TaskSearchOccurrence>,
  ): void {
    const same = (key: string): boolean => {
      const a = previous.task(key)?.address,
        b = next.task(key)?.address;
      return (
        a !== undefined && b !== undefined && taskSearchAddressKey(a) === taskSearchAddressKey(b)
      );
    };
    this.invalidateCompactReturn_abyssPrivate(same);
    this.invalidateCompactDrag_abyssPrivate(previous, same);
    for (const record of [...this.taskInteractionPins_abyssPrivate])
      if (!same(record.key)) {
        this.taskInteractionPins_abyssPrivate.delete(record);
        record.cancel();
      }
    const active = this.el.ownerDocument.activeElement;
    const key = this.eventTaskCardKey_abyssPrivate(active);
    if (key !== undefined && !same(key) && isRealmHTMLElement(active)) {
      active.blur();
      this.wholeCardFocus_abyssPrivate = null;
    }
  }

  private invalidateCompactDrag_abyssPrivate(
    previous: TaskListRows<TaskSearchOccurrence>,
    same: (key: string) => boolean,
  ): void {
    const payload = this.state_abyssPrivate.get('draggingTaskNode');
    if (payload?.source !== 'center-card') return;
    const key = previous.firstOccurrenceOf(
      `${payload.task.root.source.filePath}:${taskNodeSourceLine(payload.task.target)}`,
    );
    if (key !== undefined && !same(key)) this.endTaskDrag_abyssPrivate?.();
  }

  private invalidateCompactReturn_abyssPrivate(same: (key: string) => boolean): void {
    const record = this.cardReturn_abyssPrivate;
    if (record !== null && !same(record.key)) this.clearCardReturn_abyssPrivate();
  }

  private createListViewControls_abyssPrivate(): ListViewControls {
    return new ListViewControls({
      observedTags: () => this.queries_abyssPrivate.observedTags(),
      state: this.state_abyssPrivate,
      listContext: () =>
        this.dashboardTaskPath_abyssPrivate() === undefined
          ? undefined
          : {
              selection: this.taskCollectionSelection_abyssPrivate(),
              view:
                this.taskShell_abyssPrivate?.displayed ?? this.taskCollectionState_abyssPrivate(),
              changed: (next) => {
                if (!this.refreshTabMetadata_abyssPrivate(next))
                  this.taskCollectionChanged_abyssPrivate();
              },
            },
      settings: this.settings_abyssPrivate,
      statusRegistry: this.statusRegistry_abyssPrivate,
      interactionOwnership: this.interactionOwnership_abyssPrivate,
      saveViewState: this.onSaveViewState_abyssPrivate,
      host: {
        root: () => this.el,
        formatDate: (value) => this.formatDate_abyssPrivate(value),
      },
    });
  }

  private createCaptureSessions_abyssPrivate(options: CenterPanelOptions): CaptureSessions {
    return new CaptureSessions({
      collection: {
        selection: () => this.taskCollectionSelection_abyssPrivate(),
        view: () => this.taskCollectionState_abyssPrivate(),
        active: () => this.isTaskCollection_abyssPrivate(),
      },
      app: this.app_abyssPrivate,
      state: this.state_abyssPrivate,
      settings: this.settings_abyssPrivate,
      application: this.captureApplication_abyssPrivate,
      barRecognition: options.barRecognition,
      listNodes: () => this.tasks_abyssPrivate?.queries.listNodes() ?? [],
      captureReveal: (isCurrent) => this.captureRevealAuthority_abyssPrivate(isCurrent),
      onCreationResult: (result, description, revealAuthority) => {
        this.onCreationResult_abyssPrivate(result, description, revealAuthority);
      },
      root: () => this.el,
      onFooterVisibilityChange: this.onTaskFooterVisibilityChange_abyssPrivate,
    });
  }

  private configureRenderCallbacks_abyssPrivate(
    options: CenterPanelOptions,
    complete: (root: HTMLElement) => void,
  ): void {
    this.canvasInspector_abyssPrivate = options.canvasInspector;
    this.onRenderComplete_abyssPrivate = complete;
    this.onTaskRowsSettled_abyssPrivate = options.onTaskRowsSettled;
    this.onTaskFooterVisibilityChange_abyssPrivate = options.onTaskFooterVisibilityChange;
  }

  /** Selection permission survives blur, but not a later selection or list context change. */
  captureCreationSelection(): () => boolean {
    const selection = this.state_abyssPrivate.taskActivationGeneration;
    const context = this.captureContextRevision_abyssPrivate;
    return () =>
      selection === this.state_abyssPrivate.taskActivationGeneration &&
      context === this.captureContextRevision_abyssPrivate;
  }

  private captureRevealAuthority_abyssPrivate(ownsCapture: () => boolean): CaptureRevealAuthority {
    const retained = this.taskSurface_abyssPrivate;
    const context = this.captureContextRevision_abyssPrivate;
    const document = retained?.host.ownerDocument;
    const owner = document?.defaultView;
    const ownsOrigin = (): boolean =>
      retained !== null &&
      retained === this.taskSurface_abyssPrivate &&
      context === this.captureContextRevision_abyssPrivate &&
      retained.host.ownerDocument === document &&
      document.defaultView === owner &&
      this.creationHostVisible_abyssPrivate(retained.host) &&
      ownsCapture();
    return {
      forSubmission: (submission) => {
        const canSelect = this.captureCreationSelection();
        let revealSelection: number | undefined;
        const lifetime =
          retained === null
            ? undefined
            : this.createScrollLifetime_abyssPrivate(retained, {
                signal: submission.signal,
                isCurrent: () =>
                  ownsOrigin() &&
                  submission.isCurrent() &&
                  (revealSelection === undefined ||
                    revealSelection === this.state_abyssPrivate.taskSelectionIntentGeneration),
              });
        let accepted = false;
        const isCurrent = (): boolean =>
          ownsOrigin() && (accepted || lifetime?.isCurrent() === true);
        return {
          canSelect,
          isCurrent,
          onPresented: (ref, element) => {
            accepted = true;
            const pending = this.creationInclusion_abyssPrivate;
            if (
              pending?.element === element &&
              this.sameCardRef_abyssPrivate(pending.task.ref, ref)
            )
              pending.accepted = true;
          },
          reveal: (ref, request) => {
            const intent = this.state_abyssPrivate.taskSelectionIntentGeneration;
            revealSelection = intent;
            const current = (): boolean =>
              isCurrent() &&
              request.isCurrent() &&
              !request.signal.aborted &&
              intent === this.state_abyssPrivate.taskSelectionIntentGeneration;
            if (!current() || retained === null || lifetime === undefined) return undefined;
            return this.revealCreatedTask_abyssPrivate({
              retained,
              ref,
              request,
              isCurrent: current,
              scroll: lifetime,
            });
          },
        };
      },
    };
  }

  private revealCreatedTask_abyssPrivate(
    attempt: CreationAttempt,
  ): Promise<HTMLElement | undefined> | undefined {
    const { retained, ref, isCurrent: current } = attempt;
    const previous = this.creationInclusion_abyssPrivate;
    if (previous !== undefined && !this.sameCardRef_abyssPrivate(previous.task.ref, ref)) {
      this.clearCreationInclusion_abyssPrivate();
      if (retained.search !== undefined) this.taskSearch_abyssPrivate.refresh();
      else this.render_abyssPrivate();
      return undefined;
    }
    const order = retained.search?.order ?? retained.surface.rows;
    const key = order.firstOccurrenceOf(`${ref.filePath}:${ref.line}`);
    const result =
      key === undefined
        ? this.includeCreatedTask_abyssPrivate(attempt)
        : this.revealSnapshotCreation_abyssPrivate({ ...attempt, key });
    return result.catch((error: unknown) => {
      if (current()) this.reportCaptureRevealFailure_abyssPrivate(retained, error);
      return undefined;
    });
  }

  /** Retains only the live task surface that the capture actually opened from. */
  captureCreationReveal(isCaptureCurrent: () => boolean): CaptureRevealAuthority | undefined {
    const retained = this.taskSurface_abyssPrivate;
    if (
      retained === null ||
      !this.el.contains(retained.host) ||
      !this.creationHostVisible_abyssPrivate(retained.host)
    )
      return undefined;
    return this.captureRevealAuthority_abyssPrivate(isCaptureCurrent);
  }

  private reportCaptureRevealFailure_abyssPrivate(
    retained: TaskSurfaceState,
    error: unknown,
  ): void {
    if (error instanceof TaskSearchError && (error.code === 'aborted' || error.code === 'stale'))
      return;
    if (retained.options.reportFailure !== undefined) retained.options.reportFailure(error);
    else this.reportTaskRenderFailure_abyssPrivate(error);
  }

  private clearCreationInclusion_abyssPrivate(): void {
    const previous = this.creationInclusion_abyssPrivate;
    this.creationInclusion_abyssPrivate = undefined;
    previous?.cancel();
  }

  private async includeCreatedTask_abyssPrivate(
    attempt: CreationAttempt,
  ): Promise<HTMLElement | undefined> {
    const { retained, ref, request, isCurrent: current, scroll } = attempt;
    this.clearCreationInclusion_abyssPrivate();
    const resolved = await this.resolveCreationInclusion_abyssPrivate(
      retained,
      ref,
      request,
      current,
    );
    if (!current() || resolved === undefined) return undefined;
    const { inclusion, published, aborted } = this.installCreationInclusion_abyssPrivate(
      retained,
      resolved.root,
      resolved.address,
      request,
    );
    if (retained.search !== undefined) {
      this.taskSearch_abyssPrivate.refresh();
      await published;
    } else this.mountCreationInclusion_abyssPrivate(retained, resolved.root);
    if (!current() || this.creationInclusion_abyssPrivate !== inclusion) {
      aborted();
      return undefined;
    }
    const key = (retained.search?.order ?? retained.surface.rows).firstOccurrenceOf(
      taskRowKey(resolved.root),
    );
    if (key === undefined) return undefined;
    const ready = await this.prepareTaskReveal_abyssPrivate(
      retained,
      key,
      { signal: request.signal, isCurrent: current },
      { expectedRef: ref, scroll },
    );
    return this.recordCreationElement_abyssPrivate(inclusion, ready?.card);
  }

  private async resolveCreationInclusion_abyssPrivate(
    retained: TaskSurfaceState,
    ref: TaskRef,
    request: CreationRevealRequest,
    current: () => boolean,
  ): Promise<ResolvedTaskListTarget | undefined> {
    const search = this.searchApi_abyssPrivate;
    const reads = this.tasks_abyssPrivate?.queries;
    if (search === undefined || reads === undefined || !current()) return undefined;
    let generation: number | undefined;
    const off = search.subscribe((state) => {
      if (state.phase === 'ready') generation = state.generation;
    });
    try {
      await search.prepare(request.signal);
    } finally {
      off();
    }
    if (!current() || generation === undefined) return undefined;
    if (retained.search !== undefined && retained.search.identity.generation !== generation)
      return undefined;
    return resolveTaskListRef({
      reads,
      search,
      target: { type: 'task', ref },
      generation,
      request: { signal: request.signal, isCurrent: current },
    });
  }

  private recordCreationElement_abyssPrivate(
    inclusion: CreationInclusion,
    element: HTMLElement | undefined,
  ): HTMLElement | undefined {
    if (element !== undefined && this.creationInclusion_abyssPrivate === inclusion)
      inclusion.element = element;
    return element;
  }

  private installCreationInclusion_abyssPrivate(
    retained: TaskSurfaceState,
    task: TaskSnapshot,
    address: TaskSearchAddress,
    request: CreationRevealRequest,
  ): { inclusion: CreationInclusion; published: Promise<void>; aborted: () => void } {
    let publish = (): void => {};
    const published = new Promise<void>((resolve) => {
      publish = resolve;
    });
    const cancel = (): void => {
      request.signal.removeEventListener('abort', aborted);
      publish();
    };
    const inclusion: CreationInclusion = {
      inclusion: { id: ++this.revealId_abyssPrivate, kind: 'creation', address },
      task,
      accepted: false,
      publish,
      cancel,
    };
    const aborted = (): void => {
      if (this.creationInclusion_abyssPrivate === inclusion && !inclusion.accepted) {
        this.clearCreationInclusion_abyssPrivate();
        if (retained === this.taskSurface_abyssPrivate) {
          if (retained.search !== undefined) this.taskSearch_abyssPrivate.refresh();
          else this.render_abyssPrivate();
        }
      } else cancel();
    };
    this.creationInclusion_abyssPrivate = inclusion;
    request.signal.addEventListener('abort', aborted, { once: true });
    return { inclusion, published, aborted };
  }

  private mountCreationInclusion_abyssPrivate(
    retained: TaskSurfaceState,
    task: TaskSnapshot,
  ): void {
    const rows = this.withCreationInclusion_abyssPrivate(
      retained.surface.rows as TaskListRows<TaskNodeSnapshot>,
      task,
    );
    this.mountTaskRows_abyssPrivate(retained.host, rows, retained.tagGroups);
  }

  private withCreationInclusion_abyssPrivate(
    rows: TaskListRows<TaskNodeSnapshot>,
    task: TaskSnapshot,
  ): TaskListRows<TaskNodeSnapshot> {
    const key = taskRowKey(task);
    return indexedRows([
      ...rows.slice(0, rows.rowCount),
      {
        kind: 'group',
        key: 'creation-reveal',
        label: uiText('createdTask'),
        count: 1,
        first: rows.taskCount === 0,
      },
      { kind: 'task', key, taskKey: key, task: rootTaskNodeSnapshot(task) },
    ]);
  }

  private async revealSnapshotCreation_abyssPrivate(
    attempt: CreationRowAttempt,
  ): Promise<HTMLElement | undefined> {
    const ready = await this.prepareTaskReveal_abyssPrivate(
      attempt.retained,
      attempt.key,
      { signal: attempt.request.signal, isCurrent: () => attempt.isCurrent() },
      { expectedRef: attempt.ref, scroll: attempt.scroll },
    );
    return ready !== undefined && this.readyCreationCard_abyssPrivate(ready.card, attempt.ref)
      ? ready.card
      : undefined;
  }

  private async snapshotForKey_abyssPrivate(
    key: string,
    signal: AbortSignal,
  ): Promise<TaskNodeSnapshot | undefined> {
    if (signal.aborted) return undefined;
    const retained = this.taskSurface_abyssPrivate;
    if (retained?.search !== undefined) return retained.search.rows.snapshot(key, signal);
    return this.mountedProjection_abyssPrivate(key);
  }

  private readyCreationCard_abyssPrivate(element: HTMLElement, ref: TaskRef): boolean {
    const rect = element.getBoundingClientRect();
    return (
      element.isConnected &&
      rect.width > 0 &&
      rect.height > 0 &&
      renderedTaskElements(this.el, ref).includes(element) &&
      this.creationHostVisible_abyssPrivate(element)
    );
  }

  private creationHostVisible_abyssPrivate(host: HTMLElement): boolean {
    const document = host.ownerDocument;
    const owner = document.defaultView;
    const rect = host.getBoundingClientRect();
    if (
      !host.isConnected ||
      document.hidden ||
      owner === null ||
      rect.width <= 0 ||
      rect.height <= 0
    )
      return false;
    for (let node: HTMLElement | null = host; node !== null; node = node.parentElement) {
      const style = owner.getComputedStyle(node);
      if (
        style.display === 'none' ||
        ['hidden', 'collapse'].includes(style.visibility) ||
        style.opacity === '0'
      )
        return false;
    }
    return true;
  }

  private cancelCreationAttempts_abyssPrivate(): void {
    for (const cancel of this.creationAttempts_abyssPrivate) cancel();
    this.creationAttempts_abyssPrivate.clear();
  }

  private sameSearchAddress_abyssPrivate(
    a: TaskSearchAddress | undefined,
    b: TaskSearchAddress,
  ): boolean {
    return a !== undefined && taskSearchAddressKey(a) === taskSearchAddressKey(b);
  }

  private refreshSearchPulse_abyssPrivate(visible: () => boolean): void {
    const retained = this.taskSurface_abyssPrivate;
    if (retained === null) return;
    const compact = retained.search;
    if (compact?.revealOwner === undefined || !visible()) return;
    for (const key of retained.surface.mountedKeys()) {
      const address = compact.order.task(key)?.address;
      if (
        !this.sameSearchAddress_abyssPrivate(address, compact.revealOwner) ||
        this.mountedSnapshot_abyssPrivate(key) === undefined
      )
        continue;
      const card = retained.surface.element(key);
      if (card === undefined) continue;
      this.taskSearchReveal_abyssPrivate.refresh(card);
      return;
    }
  }

  private scheduleTaskRowsSettled_abyssPrivate(): void {
    if (this.taskRowsSettledQueued_abyssPrivate) return;
    const retained = this.taskSurface_abyssPrivate;
    const identity = retained?.search?.identity;
    const owner = retained?.host.ownerDocument.defaultView;
    this.taskRowsSettledQueued_abyssPrivate = true;
    void Promise.resolve()
      .then(() => {
        this.taskRowsSettledQueued_abyssPrivate = false;
        if (
          retained === null ||
          retained !== this.taskSurface_abyssPrivate ||
          retained.search?.identity !== identity ||
          retained.host.ownerDocument.defaultView !== owner ||
          retained.options.isCurrent?.() === false
        )
          return;
        const visible = (): boolean => this.creationHostVisible_abyssPrivate(retained.host);
        this.refreshSearchPulse_abyssPrivate(visible);
        this.onTaskRowsSettled_abyssPrivate?.(this.el, visible);
      })
      .catch((error: unknown) => {
        if (retained === this.taskSurface_abyssPrivate)
          this.reportTaskRenderFailure_abyssPrivate(error);
      });
  }

  private createTaskMenus_abyssPrivate(): TaskMenus {
    return new TaskMenus({
      aiContext: this.aiContext_abyssPrivate,
      app: this.app_abyssPrivate,
      queries: this.queries_abyssPrivate,
      settings: this.settings_abyssPrivate,
      statusRegistry: this.statusRegistry_abyssPrivate,
      interactionOwnership: this.interactionOwnership_abyssPrivate,
      timeTracking: this.timeTracking_abyssPrivate,
      commands: this.taskCommands_abyssPrivate,
      host: {
        beginBulkResolution: (card) => {
          const record = this.cardReturn_abyssPrivate;
          if (record?.opener !== card) return () => {};
          record.resolving = true;
          return () => {
            if (this.cardReturn_abyssPrivate !== record) return;
            record.resolving = false;
            this.finishCardReturn_abyssPrivate();
          };
        },
        reportTargetFailure: (error) => {
          this.reportTaskRenderFailure_abyssPrivate(error);
        },
        showTaskMenu: (menu, event, card) => {
          this.showTaskMenu_abyssPrivate(menu, event, card);
        },
        applyBulkDuePreset: (card, tasks, value) => {
          this.applyBulkDuePreset_abyssPrivate(card, tasks, value);
        },
        applyBulkTaskTags: (card, tasks, add, remove) => {
          this.runBulkMenuAction_abyssPrivate(card, (onResult) =>
            this.taskCommands_abyssPrivate.applyBulkTaskTags(tasks, add, remove, { onResult }),
          );
        },
        openDatePicker: (anchor, selectedTasks, targets) => {
          this.openTaskDatePicker_abyssPrivate(anchor, selectedTasks, targets);
        },
        openRecurrenceEditor: (anchor, task) => {
          this.openRecurrenceEditor_abyssPrivate(anchor, task);
        },
        addFilter: (filter) => {
          (this.state_abyssPrivate.get('mode') === 'search'
            ? this.searchControls_abyssPrivate
            : this.listViewControls_abyssPrivate
          ).addPropertyFilter(filter);
        },
        observedTags: () => this.tasks_abyssPrivate?.queries.observedTags() ?? [],
        getTagAppearance: (tag) => tagAppearanceFor(tag, this.settings_abyssPrivate.tagGroups),
      },
    });
  }

  private createCalendarHost_abyssPrivate(): CalendarModeHost {
    let tagGroups: readonly EffectiveTagGroup[] = [];
    return {
      mountAgendaEntry: (container, entry, date, actions) => {
        const { source, planning, kind } = entry.occurrence;
        const path = taskSelectionPath(source.root, source.node);
        if (path === undefined)
          throw new Error('Cannot mount a calendar task outside its source tree');
        return this.taskCardRenderer_abyssPrivate.mount(container, source.root, tagGroups, {
          projection: {
            ...source,
            path: path.filter((node): node is SubtaskSnapshot => !('source' in node)),
          },
          occurrence: { kind: 'node', displayDate: date, completion: entry.completion },
          rowKey: entry.key,
          selected: false,
          showDelete: false,
          calendar: { kind, planning, ...actions },
        });
      },
      rerender: () => {
        this.render_abyssPrivate();
      },
      onShowParent: (target, request) => this.showTaskInList(target, request),
      openTask: (task, initialTarget) => {
        this.taskModal_abyssPrivate?.open(task, undefined, initialTarget);
      },
      openForecastTask: (source, referenceDate) => {
        this.openForecastTask_abyssPrivate(source, referenceDate);
      },
      toggleTask: (task) => this.taskCommands_abyssPrivate.toggleTask(task),
      setTaskStatus: (task, symbol) => this.taskCommands_abyssPrivate.setTaskStatus(task, symbol),
      setPriority: (task, priority) => this.taskCommands_abyssPrivate.setPriority(task, priority),
      dependenciesFor: (task) => this.dependenciesFor_abyssPrivate(task),
      tagGroups: () => {
        tagGroups = this.effectiveTagGroups_abyssPrivate();
        return tagGroups;
      },
      openForecastRecurrenceEditor: (anchor, source) => {
        this.openForecastRecurrenceEditor_abyssPrivate(anchor, source);
      },
      dismissRecurrenceEditor: () => {
        this.dismissRecurrenceEditor_abyssPrivate();
      },
      openCapture: (placement) => {
        this.captureSessions_abyssPrivate.openCapture(placement, {
          type: 'default',
          source: 'calendar',
        });
      },
      unmountActiveCapture: () => {
        this.captureSessions_abyssPrivate.unmountActiveCapture();
      },
      remountActiveCapture: () => {
        this.captureSessions_abyssPrivate.remountActiveCapture();
      },
      syncTaskStackSelection: () => {
        this.updateTaskStackSelection_abyssPrivate();
      },
      onRenderComplete: (root) => {
        this.onRenderComplete_abyssPrivate(root);
      },
    };
  }

  private createNavigation_abyssPrivate(
    navigation: PanelNavigationActions | undefined,
  ): PanelNavigationActions {
    return (
      navigation ??
      new PanelNavigator(
        this.state_abyssPrivate,
        this.settings_abyssPrivate,
        {
          calendarView: () => this.calendarView(),
          setCalendarView: (view) => {
            this.setCalendarView(view);
          },
          openQuickCapture: () => undefined,
          clearTaskSearchReveal: () => {
            this.clearTaskSearchReveal();
          },
          finishProjectTableEditorBefore: (action) => {
            this.finishProjectTableEditorBefore(action);
          },
        },
        this.onSaveViewState_abyssPrivate,
      )
    );
  }

  mount(container: HTMLElement): void {
    this.mounted_abyssPrivate = true;
    this.el = container;
    this.initializeOwnedUi_abyssPrivate();
    this.listViewControls_abyssPrivate.initializeListViewState();
    this.subscribeToState_abyssPrivate();
    this.subscribeToTracking_abyssPrivate();
    this.subscribeToLinkOrganization_abyssPrivate();
    this.render_abyssPrivate();
    this.el.setAttribute('tabindex', '0');
    this.mountKeyboardNavigation_abyssPrivate();
    this.mountFocusContinuity_abyssPrivate();
  }

  private subscribeToLinkOrganization_abyssPrivate(): void {
    const refresh = (): void => {
      this.taskSearch_abyssPrivate.refresh('links');
    };
    if (this.searchApi_abyssPrivate === undefined) return;
    const vault = this.app_abyssPrivate.vault;
    const refs = [
      vault.on('create', refresh),
      vault.on('rename', refresh),
      vault.on('delete', refresh),
    ];
    this.offs_abyssPrivate.push(() => {
      for (const ref of refs) vault.offref(ref);
    });
    const cache = this.app_abyssPrivate.metadataCache;
    const ref = cache.on('resolved', refresh);
    this.offs_abyssPrivate.push(() => {
      cache.offref(ref);
    });
  }

  private initializeOwnedUi_abyssPrivate(): void {
    this.taskModal_abyssPrivate = new TaskModal({
      onSaveViewState: this.onSaveViewState_abyssPrivate,
      activeTaskContext: this.state_abyssPrivate.activeTaskContext,
      aiContext: this.aiContext_abyssPrivate,
      recurrenceInput: this.recurrenceInput_abyssPrivate,
      app: this.app_abyssPrivate,
      statusRegistry: this.statusRegistry_abyssPrivate,
      settings: this.settings_abyssPrivate,
      queries: this.queries_abyssPrivate,
      search: this.searchApi_abyssPrivate,
      onShowInTaskList: (target, request) => this.showTaskInList(target, request),
      onTaskListDraftHandoff: this.onTaskListDraftHandoff_abyssPrivate,
      tasks: this.tasks_abyssPrivate,
      commentTimeContext: this.commentTimeContext_abyssPrivate,
      interactionOwnership: this.interactionOwnership_abyssPrivate,
    });
  }

  private subscribeToState_abyssPrivate(): void {
    this.offs_abyssPrivate.push(
      this.state_abyssPrivate.on('selectedList', () => {
        this.handleSelectedListChanged_abyssPrivate();
      }),
      this.state_abyssPrivate.on('mode', (mode, previous) => {
        if (mode === 'rules') {
          this.prepareRender_abyssPrivate(mode);
          this.destroyProjectsPanel_abyssPrivate();
          this.prepareNonCalendarRoot_abyssPrivate();
          this.el.removeClass('abyss-center--projects');
        }
        this.resetTimelineFocus_abyssPrivate = true;
        if (previous === 'statistics') this.statistics_abyssPrivate?.unmount();
        this.wholeCardFocus_abyssPrivate = null;
        this.clearCardReturn_abyssPrivate();
        this.captureSessions_abyssPrivate.cancelStaleListCapture();
        this.calendar_abyssPrivate.cancelKeyboardInteraction();
      }),
      this.state_abyssPrivate.on('projectsPanel', (next, previous) => {
        if (
          next.view !== previous.view ||
          (next.view === 'dashboard' &&
            previous.view === 'dashboard' &&
            next.path !== previous.path)
        )
          this.resetTimelineFocus_abyssPrivate = true;
      }),
      this.state_abyssPrivate.on('searchQuery', (query) => {
        this.taskSearch_abyssPrivate.queryChanged(query);
      }),
      this.state_abyssPrivate.on('taskStack', () => {
        this.updateTaskStackSelection_abyssPrivate();
      }),
      this.state_abyssPrivate.onCommit((changed) => {
        this.handleStateCommit_abyssPrivate(changed);
      }),
    );
  }

  private handleSelectedListChanged_abyssPrivate(): void {
    this.resetTimelineFocus_abyssPrivate = true;
    this.wholeCardFocus_abyssPrivate = null;
    this.clearCardReturn_abyssPrivate();
    this.captureSessions_abyssPrivate.cancelStaleListCapture();
    this.state_abyssPrivate.clearTaskRows();
    this.rowSelection_abyssPrivate.clear();
    this.taskCommands_abyssPrivate.retireSelectionEvidence();
  }

  private detailOccurrenceKey_abyssPrivate(): string | undefined {
    const physical = taskStackRowKey(this.state_abyssPrivate.get('taskStack'));
    if (physical === undefined) return undefined;
    const rows = this.mountedRows_abyssPrivate.rows;
    const previous = this.rowSelection_abyssPrivate.focus;
    return previous !== null && rows.physicalKey(previous) === physical
      ? previous
      : rows.firstOccurrenceOf(physical);
  }

  private rememberOpenedTask_abyssPrivate(task: string | undefined): void {
    if (task === undefined || !this.isTaskCollection_abyssPrivate()) return;
    const key = this.listViewControls_abyssPrivate.activeListKey();
    const recent = this.lastOpenedTasks_abyssPrivate;
    recent.delete(key);
    recent.set(key, task);
    if (recent.size > MAX_SAVED_TASK_VIEWPORTS) {
      const oldest = recent.keys().next();
      if (oldest.done !== true) recent.delete(oldest.value);
    }
  }

  private updateTaskStackSelection_abyssPrivate(): void {
    const stack = this.state_abyssPrivate.get('taskStack');
    this.rememberOpenedTask_abyssPrivate(taskStackRowKey(stack));
    if (this.state_abyssPrivate.get('mode') === 'statistics')
      this.updateStatisticsEvidenceSelection_abyssPrivate(taskStackRowKey(stack));
    const root = stack[0];
    const current = stack[stack.length - 1];
    const detailKey = this.detailOccurrenceKey_abyssPrivate();
    const deletable =
      root !== undefined &&
      'source' in root &&
      this.rowSelection_abyssPrivate.size === 0 &&
      (!this.isTaskCollection_abyssPrivate() || this.taskCollectionView_abyssPrivate() === 'list')
        ? current
        : undefined;
    for (const [key, card] of this.mountedRows_abyssPrivate.cards()) {
      const isSelected = key === detailKey;
      card.classList.toggle('is-selected', isSelected);
      this.taskCardRenderer_abyssPrivate.syncDeleteButton(card, isSelected ? deletable : undefined);
    }
    this.el.querySelectorAll<HTMLElement>('.abyss-calendar-item.is-selected').forEach((item) => {
      item.classList.remove('is-selected');
    });
    if (current !== undefined) {
      renderedTaskNodeElements(this.el, taskNodeRef(current)).forEach((item) => {
        if (item.classList.contains('abyss-task-card')) return;
        item.classList.add('is-selected');
      });
    }
  }

  private updateStatisticsEvidenceSelection_abyssPrivate(selected: string | undefined): void {
    for (const card of this.el.querySelectorAll<HTMLElement>('.abyss-statistics .abyss-task-card'))
      card.classList.toggle(
        'is-selected',
        selected !== undefined && card.dataset['rowKey'] === selected,
      );
  }

  private commitReveal_abyssPrivate(changed: ReadonlySet<string>): boolean {
    const revealCommitted = this.taskSearchReveal_abyssPrivate.committed(changed);
    if (revealCommitted) {
      const stack = this.state_abyssPrivate.get('taskStack');
      const selected = stack[stack.length - 1];
      this.canvasRevealTarget_abyssPrivate =
        selected === undefined ? undefined : taskNodeRef(selected);
    }
    if (this.taskSearchReveal_abyssPrivate.current() === undefined)
      this.canvasRevealTarget_abyssPrivate = undefined;
    return revealCommitted;
  }

  private refreshTabMetadata_abyssPrivate(next: ListViewState): boolean {
    const shell = this.taskShell_abyssPrivate;
    if (shell?.displayed === undefined || !onlyTaskTabsChanged(shell.displayed, next)) return false;
    shell.displayed = next;
    shell.viewSwitcher.update(next);
    return true;
  }

  private handleStateCommit_abyssPrivate(changed: ReadonlySet<string>): void {
    if (
      changed.size === 1 &&
      changed.has('centerListViewState') &&
      this.state_abyssPrivate.get('mode') === 'tasks' &&
      this.refreshTabMetadata_abyssPrivate(this.taskCollectionState_abyssPrivate())
    )
      return;
    const hadReveal = this.canvasRevealTarget_abyssPrivate !== undefined;
    const revealCommitted = this.commitReveal_abyssPrivate(changed);
    if (
      !hadReveal &&
      !revealCommitted &&
      changed.size === 1 &&
      changed.has('centerFilter') &&
      this.searchCanvas_abyssPrivate()
    )
      return;
    this.renderCommittedState_abyssPrivate(changed, revealCommitted);
  }

  private renderCommittedState_abyssPrivate(
    changed: ReadonlySet<string>,
    revealCommitted: boolean,
  ): void {
    const hadCreationInclusion = this.creationInclusion_abyssPrivate !== undefined;
    if (
      ['taskStack', 'selectedList', 'centerFilter', 'centerListViewState', 'mode'].some((key) =>
        changed.has(key),
      )
    )
      this.clearCreationInclusion_abyssPrivate();
    if (changed.size === 0 && this.state_abyssPrivate.get('mode') === 'calendar') {
      this.calendar_abyssPrivate.cancelKeyboardInteraction();
    }
    const renderKeys = ['selectedList', 'centerListViewState', 'centerFilter', 'mode'];
    if (renderKeys.some((key) => changed.has(key))) {
      this.captureSessions_abyssPrivate.cancelStaleListCapture();
      this.menuIntent_abyssPrivate.abort();
      this.cancelCreationAttempts_abyssPrivate();
      this.captureContextRevision_abyssPrivate++;
    }
    if (
      revealCommitted ||
      (hadCreationInclusion && changed.has('taskStack')) ||
      changed.size === 0 ||
      renderKeys.some((key) => changed.has(key))
    )
      this.render_abyssPrivate();
  }

  private mountKeyboardNavigation_abyssPrivate(): void {
    const onKeyDown = (event: KeyboardEvent): void => {
      this.handlePanelKeyDown_abyssPrivate(event);
    };
    this.el.addEventListener('keydown', onKeyDown);
    this.offs_abyssPrivate.push(() => {
      this.el.removeEventListener('keydown', onKeyDown);
    });
  }

  private handlePanelKeyDown_abyssPrivate(event: KeyboardEvent): void {
    if (isImeOwnedEvent(event)) return;
    if (event.key === 'Escape' && this.rowSelection_abyssPrivate.isActive()) {
      if (this.isTaskCollection_abyssPrivate()) {
        event.preventDefault();
        event.stopPropagation();
      }
      this.clearTaskSelection_abyssPrivate();
      return;
    }
    if (this.selectAllTaskRows_abyssPrivate(event)) return;
    if (!this.isTaskNavigationEvent_abyssPrivate(event)) return;
    const order = this.listOrder_abyssPrivate();
    if (order.taskCount === 0) return;
    event.preventDefault();
    this.moveTaskSelection_abyssPrivate(event, order);
  }

  private clearTaskSelection_abyssPrivate(): void {
    this.state_abyssPrivate.selectTaskRows(undefined);
    this.rowSelection_abyssPrivate.clear();
    this.taskCommands_abyssPrivate.retireSelectionEvidence();
    this.updateSelectionVisuals_abyssPrivate();
  }

  private isTaskNavigationEvent_abyssPrivate(event: KeyboardEvent): boolean {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return false;
    return this.isTaskListKeyboardTarget_abyssPrivate(event.target);
  }

  private isTaskSelectAllEvent_abyssPrivate(event: KeyboardEvent): boolean {
    return (
      !event.defaultPrevented &&
      event.key.toLowerCase() === 'a' &&
      event.ctrlKey !== event.metaKey &&
      !event.altKey &&
      !event.shiftKey &&
      this.isTaskListKeyboardTarget_abyssPrivate(event.target)
    );
  }

  private selectAllTaskRows_abyssPrivate(event: KeyboardEvent): boolean {
    if (!this.isTaskSelectAllEvent_abyssPrivate(event)) return false;
    const order = this.listOrder_abyssPrivate();
    if (order.taskCount === 0) return false;
    const origin = {
      target: this.eventTaskCardKey_abyssPrivate(event.target),
      detail: this.detailOccurrenceKey_abyssPrivate(),
    };
    const surface = this.taskSurface_abyssPrivate?.surface;
    const span =
      surface instanceof TaskKanbanSurface
        ? surface.selectionSpan(event.target, this.rowSelection_abyssPrivate.focus ?? origin.detail)
        : undefined;
    if (surface instanceof TaskKanbanSurface && span === undefined) return false;
    event.preventDefault();
    event.stopPropagation();
    this.rowSelection_abyssPrivate.selectAll(order, origin, span);
    this.taskCommands_abyssPrivate.retireSelectionEvidence();
    this.updateSelectionVisuals_abyssPrivate(true);
    return true;
  }

  private isTaskListKeyboardTarget_abyssPrivate(target: EventTarget | null): boolean {
    if (!this.isTaskCollection_abyssPrivate()) return false;
    if (!isRealmHTMLElement(target)) return true;
    return (
      target.closest(
        'input, textarea, select, button, a, [contenteditable]:not([contenteditable="false"]), .abyss-status-marker, .abyss-status-control, .abyss-popover',
      ) == null
    );
  }

  /** Model, visuals, the opened task for a plain arrow, then focus, as the list always did. */
  private moveTaskSelection_abyssPrivate(
    event: KeyboardEvent,
    order: TaskListRows<SurfaceTask>,
  ): void {
    const extend = event.shiftKey;
    const origin = {
      target: this.eventTaskCardKey_abyssPrivate(event.target),
      detail: this.detailOccurrenceKey_abyssPrivate(),
    };
    const edge = event.key === 'Home' ? 'first' : 'last';
    const direction = event.key === 'ArrowDown' ? 'down' : 'up';
    const next =
      event.key === 'Home' || event.key === 'End'
        ? this.rowSelection_abyssPrivate.moveEdge(edge, order, origin, extend)
        : this.rowSelection_abyssPrivate.move(direction, order, origin, extend);
    if (next === undefined) return;
    this.taskCommands_abyssPrivate.retireSelectionEvidence();
    this.updateSelectionVisuals_abyssPrivate(extend);
    if (this.taskSurface_abyssPrivate?.search !== undefined) {
      void this.readyKeyboardTarget_abyssPrivate(next, extend).catch((error: unknown) => {
        this.reportTaskRenderFailure_abyssPrivate(error);
      });
      return;
    }
    const task = extend ? undefined : this.mountedProjection_abyssPrivate(next);
    if (task !== undefined) this.state_abyssPrivate.set('taskStack', [task.root, ...task.path]);
    this.focusTaskKey_abyssPrivate(next);
  }

  private selectMountedProjection_abyssPrivate(key: string): void {
    const projection = this.mountedProjection_abyssPrivate(key);
    if (projection !== undefined)
      this.state_abyssPrivate.set('taskStack', [projection.root, ...projection.path]);
  }

  private async readyKeyboardTarget_abyssPrivate(key: string, extend: boolean): Promise<void> {
    this.keyboardTarget_abyssPrivate?.abort();
    const controller = new AbortController();
    this.keyboardTarget_abyssPrivate = controller;
    const retained = this.taskSurface_abyssPrivate,
      compact = retained?.search;
    if (retained === null || compact === undefined) return;
    const doc = this.el.ownerDocument,
      owner = doc.defaultView,
      opener = doc.activeElement;
    const intent = this.state_abyssPrivate.taskActivationGeneration;
    const current = (): boolean =>
      !controller.signal.aborted &&
      !compact.identity.signal.aborted &&
      this.taskSurface_abyssPrivate === retained &&
      retained.search === compact &&
      this.rowSelection_abyssPrivate.focus === key &&
      this.isTaskCollection_abyssPrivate() &&
      this.state_abyssPrivate.taskActivationGeneration === intent &&
      this.keyboardFocusCurrent_abyssPrivate(doc, owner, opener, retained.host);
    const abort = (): void => {
      controller.abort();
    };
    const focus = (): void => {
      if (!current()) abort();
    };
    doc.addEventListener('focusin', focus);
    compact.identity.signal.addEventListener('abort', abort, { once: true });
    const release = retained.surface.pin(key, abort);
    try {
      const ready = await this.prepareTaskReveal_abyssPrivate(retained, key, {
        signal: controller.signal,
        isCurrent: current,
      });
      if (ready === undefined || !current()) return;
      if (!extend) {
        this.selectMountedProjection_abyssPrivate(key);
      }
      ready.card.focus({ preventScroll: true });
    } catch (error) {
      if (current()) this.reportTaskRenderFailure_abyssPrivate(error);
    } finally {
      release();
      doc.removeEventListener('focusin', focus);
      compact.identity.signal.removeEventListener('abort', abort);
      controller.abort();
    }
  }

  private keyboardFocusCurrent_abyssPrivate(
    doc: Document,
    owner: Window | null,
    opener: Element | null,
    host: HTMLElement,
  ): boolean {
    return (
      doc.defaultView === owner &&
      this.el.ownerDocument === doc &&
      (doc.activeElement === opener || doc.activeElement === doc.body) &&
      this.creationHostVisible_abyssPrivate(host)
    );
  }

  /** The key of the card a key event came from, read from that card. */
  private eventTaskCardKey_abyssPrivate(target: EventTarget | null): string | undefined {
    const card = isRealmHTMLElement(target)
      ? target.closest<HTMLElement>('.abyss-task-card')
      : null;
    return card != null && this.el.contains(card)
      ? (card.dataset['rowKey'] ??
          `${card.dataset['filePath'] ?? ''}:${card.dataset['line'] ?? ''}`)
      : undefined;
  }

  private mountFocusContinuity_abyssPrivate(): void {
    const onFocusIn = (event: FocusEvent): void => {
      this.handlePanelFocusIn_abyssPrivate(event.target);
    };
    const ownerDocument = this.el.ownerDocument;
    ownerDocument.addEventListener('focusin', onFocusIn);
    this.offs_abyssPrivate.push(() => {
      ownerDocument.removeEventListener('focusin', onFocusIn);
    });
    const onPointerDown = (event: PointerEvent): void => {
      if (
        event.target !== this.wholeCardFocus_abyssPrivate &&
        !(
          isRealmHTMLElement(event.target) &&
          this.wholeCardFocus_abyssPrivate?.contains(event.target) === true
        )
      )
        this.wholeCardFocus_abyssPrivate = null;
      this.revokeCardReturnOutside_abyssPrivate(event.target, true);
      this.revokeTaskDateFocusOutside_abyssPrivate(event.target);
    };
    ownerDocument.addEventListener('pointerdown', onPointerDown, true);
    this.offs_abyssPrivate.push(() => {
      ownerDocument.removeEventListener('pointerdown', onPointerDown, true);
    });
    const ownerWindow = ownerDocument.defaultView;
    const onOwnerWindowBlur = (event: Event): void => {
      const nextTarget = (event as FocusEvent).relatedTarget;
      if (
        isRealmHTMLElement(nextTarget) &&
        nextTarget.isConnected &&
        nextTarget.ownerDocument === ownerDocument
      )
        return;
      this.clearCardReturn_abyssPrivate();
      this.wholeCardFocus_abyssPrivate = null;
      this.abandonTaskDateFocus_abyssPrivate();
      if (this.calendar_abyssPrivate.hasPendingTimedBlockFocus())
        this.calendar_abyssPrivate.cancelKeyboardInteraction();
    };
    ownerWindow?.addEventListener('blur', onOwnerWindowBlur);
    this.offs_abyssPrivate.push(() => {
      ownerWindow?.removeEventListener('blur', onOwnerWindowBlur);
    });
  }

  private captureWholeCardFocus_abyssPrivate(target: EventTarget | null): void {
    if (
      isRealmHTMLElement(target) &&
      target !== this.el.ownerDocument.body &&
      target !== this.el.ownerDocument.documentElement
    )
      this.wholeCardFocus_abyssPrivate =
        target.matches('.abyss-task-card') && this.el.contains(target) ? target : null;
  }

  private handlePanelFocusIn_abyssPrivate(target: EventTarget | null): void {
    this.captureWholeCardFocus_abyssPrivate(target);
    this.revokeCardReturnOutside_abyssPrivate(target);
    this.revokeTaskDateFocusOutside_abyssPrivate(target);
    if (!isRealmHTMLElement(target)) return;
    const ownerDocument = this.el.ownerDocument;
    if (target === ownerDocument.body || target === ownerDocument.documentElement) return;
    const block = target.closest<HTMLElement>('.abyss-tg-block');
    if (block != null && this.el.contains(block))
      this.calendar_abyssPrivate.retainTimedBlockFocus(block);
    else if (this.calendar_abyssPrivate.hasPendingTimedBlockFocus())
      this.calendar_abyssPrivate.cancelKeyboardInteraction();
  }

  private revokeTaskDateFocusOutside_abyssPrivate(target: EventTarget | null): void {
    const key = this.taskDateFocusContinuityKey_abyssPrivate;
    if (key !== null && this.taskDateTriggerKey_abyssPrivate(target) !== key)
      this.abandonTaskDateFocus_abyssPrivate();
  }

  followNote(oldPath: string, newPath?: string): void {
    if (newPath !== undefined)
      this.listViewControls_abyssPrivate.followSourceRename({ oldPath, path: newPath });
    this.statistics_abyssPrivate?.followNote(oldPath, newPath);
  }

  localSearchTarget(): LocalSearchFocusTarget | undefined {
    if (!this.el.isConnected) return undefined;
    const mode = this.state_abyssPrivate.get('mode');
    if (mode === 'search') return this.taskSearch_abyssPrivate.localSearchTarget();
    if (mode === 'projects' && !this.isTaskCollection_abyssPrivate())
      return this.projectsPanel_abyssPrivate?.localSearchTarget();
    if (
      !this.isTaskCollection_abyssPrivate() ||
      this.taskShell_abyssPrivate?.filterInput.isConnected !== true
    )
      return undefined;
    return { input: this.taskShell_abyssPrivate.filterInput, owner: this.el };
  }

  onWindowMigrated(): void {
    this.taskShell_abyssPrivate?.viewSwitcher.watchSize();
    this.cancelListActivation_abyssPrivate?.();
    this.menuIntent_abyssPrivate.abort();
    this.cancelCreationAttempts_abyssPrivate();
    this.taskSearchReveal_abyssPrivate.cancelPulse();
    const canvas = this.taskSurface_abyssPrivate?.surface instanceof TaskCanvasSurface;
    if (canvas || this.taskSurface_abyssPrivate?.search !== undefined)
      this.destroyTaskSurface_abyssPrivate();
    this.taskSearch_abyssPrivate.onWindowMigrated();
    if (canvas) this.render_abyssPrivate();
    if (this.state_abyssPrivate.get('mode') === 'statistics')
      this.statistics_abyssPrivate?.render(this.el);
  }

  refresh(reason: 'view' | 'source' | 'projects' | 'links' = 'view'): void {
    if (this.state_abyssPrivate.get('mode') === 'statistics') {
      this.statistics_abyssPrivate?.render(this.el);
      return;
    }
    if (this.state_abyssPrivate.get('mode') === 'rules') return;
    if (reason === 'projects') this.cancelListActivation_abyssPrivate?.();
    if (this.refreshMountedProjects_abyssPrivate(this.state_abyssPrivate.get('mode'))) return;
    if (this.taskSearch_abyssPrivate.refresh(reason)) return;
    this.render_abyssPrivate();
  }

  refreshSettings(): void {
    this.taskModal_abyssPrivate?.refreshTagAppearance();
    this.refresh();
  }

  refreshLanguage(): void {
    const shell = this.taskShell_abyssPrivate;
    if (shell !== null) {
      shell.filterInput.placeholder = taskSearchPlaceholder();
      shell.filterInput.setAttribute('aria-label', uiText('searchTasks'));
      shell.addBar.querySelector('.abyss-add-task-label')?.setText(uiText('addTask'));
      shell.viewSwitcher.update(this.taskCollectionState_abyssPrivate());
    }
    const surface = this.taskSurface_abyssPrivate?.surface;
    if (surface instanceof TaskCanvasSurface) surface.refreshLanguage();
    this.refresh('view');
  }

  refreshProjectTableSettings(): void {
    this.projectsPanel_abyssPrivate?.refreshTableSettings();
  }

  /** Keeps project-table draft ownership at the table before a mode transition. */
  clearTaskSearchReveal(): void {
    this.clearCreationInclusion_abyssPrivate();
    this.taskSearchReveal_abyssPrivate.clear();
  }

  finishProjectTableEditorBefore(action: () => void): void {
    const panel = this.projectsPanel_abyssPrivate;
    if (panel === null) action();
    else panel.finishTableEditorBefore(action);
  }

  selectedProjectPath(): string | undefined {
    if (this.state_abyssPrivate.get('mode') !== 'projects') return undefined;
    return this.projectsPanel_abyssPrivate?.selectedProjectPath();
  }

  calendarView(): CalViewType {
    return this.calendar_abyssPrivate.view();
  }

  calendarCaptureDate(): LocalDate | undefined {
    return this.calendar_abyssPrivate.captureDate();
  }

  /** The heading of the tasks list for the current selection, as the center header shows it. */
  title(): string {
    return this.getTitle_abyssPrivate();
  }

  setCalendarView(view: CalViewType): void {
    this.calendar_abyssPrivate.setView(view);
  }

  onInspectorMutation(event: RightPanelMutationLifecycle): void {
    this.statusPublication_abyssPrivate.mutation(event);
  }

  destroy(): void {
    this.statusPublication_abyssPrivate.dispose();
    this.statistics_abyssPrivate?.destroy();
    this.releaseTaskSelection_abyssPrivate();
    this.mounted_abyssPrivate = false;
    this.wholeCardFocus_abyssPrivate = null;
    this.clearCardReturn_abyssPrivate();
    this.renderCardFocus_abyssPrivate = null;
    this.taskMenuCleanup_abyssPrivate?.();
    this.trackingUnsubscribe_abyssPrivate?.();
    this.trackingUnsubscribe_abyssPrivate = undefined;
    // Nothing can repaint them any more, and their elements go with the panel.
    this.destroyTaskSurface_abyssPrivate();
    this.taskCardRenderer_abyssPrivate.clear();
    this.endTaskDrag_abyssPrivate?.();
    this.taskCommands_abyssPrivate.dispose();
    this.captureSessions_abyssPrivate.cancelActiveCapture();
    this.calendar_abyssPrivate.cancelKeyboardInteraction();
    this.abandonTaskDateFocus_abyssPrivate();
    this.taskSearchReveal_abyssPrivate.dispose();
    this.taskSearch_abyssPrivate.clear();
    this.clearTaskDatePicker_abyssPrivate();
    this.dismissRecurrenceEditor_abyssPrivate();
    this.listViewControls_abyssPrivate.closeViewStatePopover();
    this.searchControls_abyssPrivate.closeViewStatePopover();
    this.taskModal_abyssPrivate?.close();
    this.offs_abyssPrivate.forEach((f) => {
      f();
    });
    this.calendar_abyssPrivate.destroy();
    this.destroyProjectsPanel_abyssPrivate();
    this.md_abyssPrivate.unload();
    this.clearTaskShell_abyssPrivate();
    if ('el' in this) this.el.empty();
  }

  private releaseTaskSelection_abyssPrivate(): void {
    this.state_abyssPrivate.clearTaskRows();
    this.rowSelection_abyssPrivate.clear();
    this.rowSelection_abyssPrivate.bind(NO_TASK_LIST_ROWS);
    this.selectionRows_abyssPrivate = NO_TASK_LIST_ROWS;
    this.selectionGeneration_abyssPrivate = undefined;
    this.selectionView_abyssPrivate = 'list';
    this.cancelListActivation_abyssPrivate?.();
  }

  private destroyProjectsPanel_abyssPrivate(): void {
    this.projectsPanel_abyssPrivate?.destroy();
    this.projectsPanel_abyssPrivate = null;
  }

  private refreshTaskFilter_abyssPrivate(scroll: HTMLElement): boolean {
    if (!this.hasCompactTasks_abyssPrivate()) return false;
    // Retire controls belonging to the previous tab before awaiting a different query.
    if (this.taskSurface_abyssPrivate !== null && !this.taskSurfaceMatchesView_abyssPrivate())
      this.destroyTaskSurface_abyssPrivate();
    return this.taskSearch_abyssPrivate.refreshFilter(this.el, scroll);
  }

  /** Mounts the shared task collection in the dashboard, scoped to its note. */
  private renderProjectTasks_abyssPrivate(host: HTMLElement, path: string): void {
    const retain = this.canRetainTaskShell_abyssPrivate('projects');
    const previous = this.taskShell_abyssPrivate;
    if (retain && previous !== null && this.refreshTaskFilter_abyssPrivate(previous.scroll)) {
      this.taskSurface_abyssPrivate?.surface.refreshMeasurements();
      this.syncTaskHeader_abyssPrivate(previous);
      return;
    }
    this.beginTaskCardRender_abyssPrivate();
    this.prepareRender_abyssPrivate('projects', retain);
    if (!retain) {
      this.destroyTaskSurface_abyssPrivate();
      this.clearTaskShell_abyssPrivate();
      host.empty();
    }
    const shell = this.ensureTaskShell_abyssPrivate(host);
    shell.header.dataset['projectPath'] = path;
    shell.title.hidden = true;
    shell.scroll.addClass('abyss-project-tasks-scroll');
    this.syncTaskHeader_abyssPrivate(shell);
    this.renderTaskCollection_abyssPrivate(shell);
  }

  private render_abyssPrivate(): void {
    const mode = this.state_abyssPrivate.get('mode');
    if (mode === 'rules') return;
    if (mode === 'statistics' && this.statistics_abyssPrivate !== undefined) {
      if (this.el.querySelector('.abyss-statistics') === null) {
        this.beginTaskCardRender_abyssPrivate();
        this.prepareRender_abyssPrivate(mode);
        this.destroyProjectsPanel_abyssPrivate();
        this.prepareNonCalendarRoot_abyssPrivate();
        this.el.removeClass('abyss-center--projects');
      }
      this.statistics_abyssPrivate.render(this.el);
      return;
    }
    this.statistics_abyssPrivate?.unmount();
    this.renderOrdinaryMode_abyssPrivate(mode);
  }

  private renderOrdinaryMode_abyssPrivate(mode: string): void {
    if (this.refreshMountedProjects_abyssPrivate(mode)) return;
    const retainTaskShell = this.canRetainTaskShell_abyssPrivate(mode);
    const shell = this.taskShell_abyssPrivate;
    if (retainTaskShell && shell !== null && this.refreshTaskFilter_abyssPrivate(shell.scroll)) {
      this.syncTaskHeader_abyssPrivate(shell);
      return;
    }
    this.beginTaskCardRender_abyssPrivate();
    this.prepareRender_abyssPrivate(mode, retainTaskShell);
    if (mode !== 'projects') this.destroyProjectsPanel_abyssPrivate();
    if (mode === 'calendar') {
      this.destroyTaskSurface_abyssPrivate();
      this.clearTaskShell_abyssPrivate();
      this.el.removeClass('abyss-center--projects');
      this.el.addClass('abyss-center--calendar');
      this.calendar_abyssPrivate.render(this.el);
      return;
    }
    this.prepareNonCalendarRoot_abyssPrivate(retainTaskShell);
    if (mode === 'search') {
      this.taskSearch_abyssPrivate.render(this.el);
      return;
    }
    if (mode === 'projects') {
      this.renderProjectsMode_abyssPrivate();
      return;
    }
    this.renderTasksMode_abyssPrivate();
  }

  private refreshMountedProjects_abyssPrivate(mode: string): boolean {
    const panel = this.projectsPanel_abyssPrivate;
    if (mode !== 'projects' || panel === null) return false;
    panel.refresh();
    return true;
  }

  private canRetainTaskShell_abyssPrivate(mode: string): boolean {
    const shell = this.taskShell_abyssPrivate;
    if (shell === null) return false;
    return (
      (mode === 'tasks'
        ? shell.header.parentElement === this.el
        : mode === 'projects' &&
          this.dashboardTaskPath_abyssPrivate() !== undefined &&
          shell.header.dataset['projectPath'] === this.dashboardTaskPath_abyssPrivate()) &&
      shell.key === this.listViewControls_abyssPrivate.activeListKey() &&
      shell.header.isConnected &&
      shell.scroll.isConnected &&
      shell.addBar.isConnected
    );
  }

  private prepareRender_abyssPrivate(mode: string, retainTaskShell = false): void {
    if (!retainTaskShell) {
      this.onTaskFooterVisibilityChange_abyssPrivate?.(false);
      this.taskMenuCleanup_abyssPrivate?.();
      this.captureSessions_abyssPrivate.unmountActiveCapture();
    }
    if (!retainTaskShell) this.clearTaskDatePicker_abyssPrivate();
    this.renderingRecurrenceCleanup_abyssPrivate = true;
    try {
      if (!retainTaskShell) this.dismissRecurrenceEditor_abyssPrivate();
    } finally {
      this.renderingRecurrenceCleanup_abyssPrivate = false;
    }
    if (!retainTaskShell) this.listViewControls_abyssPrivate.closeViewStatePopover();
    this.taskSearch_abyssPrivate.clear();
    if (mode !== 'search') this.searchControls_abyssPrivate.closeViewStatePopover();
    if (mode === 'search') return;
    this.md_abyssPrivate.unload();
    this.md_abyssPrivate = new Component();
    this.md_abyssPrivate.load();
  }

  private prepareNonCalendarRoot_abyssPrivate(retainTaskShell = false): void {
    this.el.removeClass('abyss-center--calendar');
    this.calendar_abyssPrivate.unmount();
    if (!retainTaskShell) {
      this.destroyTaskSurface_abyssPrivate();
      this.clearTaskShell_abyssPrivate();
      this.el.empty();
    }
  }

  private renderProjectsMode_abyssPrivate(): void {
    this.el.addClass('abyss-center--projects');
    if (this.projectStore_abyssPrivate == null || this.projectManager_abyssPrivate == null) {
      this.el.createDiv({ cls: 'abyss-center-empty', text: uiText('projectsUnavailable') });
      this.onRenderComplete_abyssPrivate(this.el);
      return;
    }
    this.destroyProjectsPanel_abyssPrivate();
    this.projectsPanel_abyssPrivate = new ProjectsPanel(
      this.state_abyssPrivate,
      this.projectStore_abyssPrivate,
      this.projectManager_abyssPrivate,
      this.settings_abyssPrivate,
      this.app_abyssPrivate,
      {
        saveViewState: this.onSaveViewState_abyssPrivate,
        ...(this.onSaveSettings_abyssPrivate === undefined
          ? {}
          : { saveStatic: this.onSaveSettings_abyssPrivate }),
        unmountTasks: () => {
          this.menuIntent_abyssPrivate.abort();
          this.clearCreationInclusion_abyssPrivate();
          this.cancelCreationAttempts_abyssPrivate();
          this.captureContextRevision_abyssPrivate++;
          this.captureSessions_abyssPrivate.cancelActiveCapture();
          this.clearTaskDatePicker_abyssPrivate();
          this.dismissRecurrenceEditor_abyssPrivate();
          this.destroyTaskSurface_abyssPrivate();
          this.taskSearch_abyssPrivate.clear();
          this.clearTaskShell_abyssPrivate();
          this.listViewControls_abyssPrivate.closeViewStatePopover();
          this.releaseTaskSelection_abyssPrivate();
        },
        renderTasks: (host, path) => {
          this.renderProjectTasks_abyssPrivate(host, path);
        },
      },
    );
    const host = this.el.createDiv({ cls: 'abyss-projects-host' });
    this.projectsPanel_abyssPrivate.mount(host);
    this.onRenderComplete_abyssPrivate(this.el);
  }

  private taskRowHeights_abyssPrivate(): TaskRowHeights {
    const view = this.taskCollectionView_abyssPrivate();
    if (
      this.isTaskCollection_abyssPrivate() &&
      (view === 'timeline' || (Platform.isMobile && view === 'list'))
    )
      return { ...initialRowHeights, sampleOpeningTasks: true };
    return initialRowHeights;
  }
  private hasCompactTasks_abyssPrivate(): boolean {
    // Graph edges need all source identities, including offscreen endpoints.
    if (this.taskCollectionView_abyssPrivate() === 'canvas') return false;
    return (
      this.isTaskCollection_abyssPrivate() &&
      ((this.taskCollectionView_abyssPrivate() !== 'list' &&
        this.searchApi_abyssPrivate !== undefined) ||
        this.taskCollectionQuery_abyssPrivate().length > 0 ||
        this.taskSearchReveal_abyssPrivate.current() !== undefined ||
        this.creationInclusion_abyssPrivate !== undefined ||
        (this.taskCollectionSelection_abyssPrivate() === 'upcoming' &&
          this.taskCollectionState_abyssPrivate().groupBy === 'date'))
    );
  }

  private renderTasksMode_abyssPrivate(): void {
    this.el.removeClass('abyss-center--projects');
    const shell = this.ensureTaskShell_abyssPrivate();
    this.syncTaskHeader_abyssPrivate(shell);
    this.renderTaskCollection_abyssPrivate(shell);
  }
  private renderTaskCollection_abyssPrivate(
    shell: NonNullable<CenterPanel['taskShell_abyssPrivate']>,
  ): void {
    const { scroll, addBar } = shell;
    const path = this.dashboardTaskPath_abyssPrivate();
    const placement =
      path === undefined
        ? {
            type: 'list' as const,
            selectionKey: listSelectionToKey(this.taskCollectionSelection_abyssPrivate()),
          }
        : { type: 'project' as const, path };
    this.captureSessions_abyssPrivate.renderCaptureHost(addBar, placement);
    if (this.hasCompactTasks_abyssPrivate()) {
      this.taskSearch_abyssPrivate.renderFilter(
        this.el,
        scroll,
        this.taskCollectionQuery_abyssPrivate(),
      );
      return;
    }
    const tasks = this.getFilteredTasks_abyssPrivate();
    const canvas = this.taskCollectionView_abyssPrivate() === 'canvas';
    const empty = canvas ? this.renderCanvasRows_abyssPrivate(scroll, tasks) : tasks.length === 0;
    if (!canvas)
      this.renderWithGrouping_abyssPrivate(scroll, tasks, this.effectiveTagGroups_abyssPrivate());
    this.renderTaskEmptyState_abyssPrivate(scroll, empty, uiText('noTasks'));
    this.updateSelectionVisuals_abyssPrivate();
    this.completeTaskCardRender_abyssPrivate();
  }

  private renderCanvasRows_abyssPrivate(
    scroll: HTMLElement,
    tasks: readonly TaskNodeSnapshot[],
  ): boolean {
    const selection = this.taskCollectionSelection_abyssPrivate();
    const target = this.canvasRevealTarget_abyssPrivate;
    const reveal =
      this.taskSearchReveal_abyssPrivate.current() !== undefined && target !== undefined
        ? resolveCanvasTask(this.tasks_abyssPrivate?.queries, target)
        : undefined;
    const canvas = projectCanvas(
      tasks,
      this.tasks_abyssPrivate?.queries,
      normalizeTaskCanvasSettings(this.taskCollectionState_abyssPrivate().canvas),
      {
        statuses: this.statusRegistry_abyssPrivate.all(),
        projectRoots: typeof selection === 'object' && selection.type === 'project',
        ...(reveal !== undefined ? { reveal } : {}),
      },
    );
    const rows = indexedRows(
      [...canvas.nodes].map(([key, task]) => ({
        kind: 'task' as const,
        key,
        taskKey: key,
        task,
      })),
    );
    const display = this.todayRows_abyssPrivate(rows, this.cardRenderDate_abyssPrivate);
    this.mountTaskRows_abyssPrivate(scroll, display, this.effectiveTagGroups_abyssPrivate(), {
      canvas,
    });
    if (reveal !== undefined) this.revealCanvasTask_abyssPrivate(canvasKey(reveal));
    return canvas.nodes.size === 0;
  }
  private revealCanvasTask_abyssPrivate(key: string): void {
    const surface = this.taskSurface_abyssPrivate?.surface;
    if (!(surface instanceof TaskCanvasSurface)) return;
    const receipt = this.taskSearchReveal_abyssPrivate;
    const card = receipt.consumedScroll ? surface.element(key) : surface.revealSearchResult(key);
    if (card !== undefined) receipt.show(card);
  }

  private ensureTaskShell_abyssPrivate(
    host = this.el,
  ): NonNullable<CenterPanel['taskShell_abyssPrivate']> {
    if (
      this.canRetainTaskShell_abyssPrivate(this.state_abyssPrivate.get('mode')) &&
      this.taskShell_abyssPrivate?.header.parentElement === host
    ) {
      return this.taskShell_abyssPrivate;
    }
    this.clearTaskShell_abyssPrivate();
    const header = host.createDiv({ cls: 'abyss-center-header abyss-task-header' });
    const title = header.createEl('h2', { cls: 'abyss-center-title' });
    const controls = header.createDiv({ cls: 'abyss-center-controls' });
    const filterChipsHost = controls.createDiv({ cls: 'abyss-task-collection-filters' });
    const viewSwitcher = new TaskViewTabBar(
      controls,
      this.el,
      this.interactionOwnership_abyssPrivate,
      {
        beforeOpen: () => {
          this.listViewControls_abyssPrivate.closeViewStatePopover();
        },
        change: (change) => {
          this.finishProjectTableEditorBefore(() => {
            if (this.taskShell_abyssPrivate?.header !== header || !header.isConnected) return;
            const surface = this.taskSurface_abyssPrivate?.surface;
            if (change.type === 'duplicate' && surface instanceof TaskCanvasSurface)
              surface.flushCamera();
            if (this.taskCollectionView_abyssPrivate() !== 'timeline')
              this.resetTimelineFocus_abyssPrivate = true;
            this.listViewControls_abyssPrivate.changeView(change);
          });
        },
      },
    );
    const viewButton = this.listViewControls_abyssPrivate.renderViewStateButton(controls);
    const filterInput = this.renderTaskFilterInput_abyssPrivate(controls);
    this.onRenderTaskHeaderActions_abyssPrivate?.(header, title, controls);
    const scroll = host.createDiv({ cls: 'abyss-center-scroll' });
    const addBar = host.createDiv({ cls: 'abyss-add-task-bar' });
    const shell: NonNullable<CenterPanel['taskShell_abyssPrivate']> = {
      key: this.listViewControls_abyssPrivate.activeListKey(),
      header,
      title,
      controls,
      filterChips: [],
      viewSwitcher,
      viewButton,
      filterInput,
      filterChipsHost,
      scroll,
      addBar,
    };
    this.taskShell_abyssPrivate = shell;
    return shell;
  }

  private syncTaskHeader_abyssPrivate(
    shell: NonNullable<CenterPanel['taskShell_abyssPrivate']>,
  ): void {
    const viewState = this.taskCollectionState_abyssPrivate();
    shell.displayed = viewState;
    shell.title.setText(this.getTitle_abyssPrivate());
    shell.filterChips = this.listViewControls_abyssPrivate.renderPropertyChips(
      shell.filterChipsHost,
      undefined,
      shell.filterChips,
      shell.viewButton,
    );
    shell.viewSwitcher.update(viewState);
    shell.controls.toggleClass('is-canvas', viewState.view === 'canvas');
    // The open menu provides the accessible name without triggering an Obsidian tooltip.
    if (shell.viewButton.getAttribute('aria-expanded') !== 'true') {
      shell.viewButton.setAttribute(
        'aria-label',
        viewState.view === 'canvas' ? uiText('canvasOptions') : uiText('sortGroupOptions'),
      );
    }
    shell.viewButton.toggleClass(
      'abyss-view-state-btn--active',
      isListViewOptionsCustomized(viewState, this.listViewControls_abyssPrivate.activeListKey()),
    );
    const { filterInput } = shell;
    const filter = this.taskCollectionQuery_abyssPrivate();
    if (filterInput.value !== filter) filterInput.value = filter;
    if (this.refocusSearch_abyssPrivate) {
      this.refocusSearch_abyssPrivate = false;
      window.setTimeout(() => {
        if (!filterInput.isConnected) return;
        filterInput.focus();
        filterInput.setSelectionRange(filterInput.value.length, filterInput.value.length);
      }, 0);
    }
  }

  private clearTaskShell_abyssPrivate(): void {
    this.taskShell_abyssPrivate?.viewSwitcher.dispose();
    this.taskShell_abyssPrivate = null;
    this.onTaskFooterVisibilityChange_abyssPrivate?.(false);
  }

  private renderTaskFilterInput_abyssPrivate(controls: HTMLElement): HTMLInputElement {
    const searchInput = controls.createEl('input', {
      cls: 'abyss-center-search',
      attr: {
        type: 'text',
        placeholder: taskSearchPlaceholder(),
        'aria-label': uiText('searchTasks'),
      },
    });
    searchInput.value = this.taskCollectionQuery_abyssPrivate();
    if (this.refocusSearch_abyssPrivate) {
      this.refocusSearch_abyssPrivate = false;
      window.setTimeout(() => {
        searchInput.focus();
        searchInput.setSelectionRange(searchInput.value.length, searchInput.value.length);
      }, 0);
    }
    let composing = false;
    searchInput.addEventListener('compositionstart', () => {
      composing = true;
    });
    searchInput.addEventListener('compositionend', () => {
      composing = false;
      this.setTaskCollectionQuery_abyssPrivate(searchInput.value);
    });
    searchInput.addEventListener('input', () => {
      if (composing) return;
      this.setTaskCollectionQuery_abyssPrivate(searchInput.value);
    });
    return searchInput;
  }

  private openForecastTask_abyssPrivate(
    source: CalendarTaskSource,
    referenceDate: LocalDate,
  ): void {
    // The anchored editor ignores presses on its own anchor, so close it before the modal opens.
    this.dismissRecurrenceEditor_abyssPrivate();
    if (source.target.type === 'subtask')
      this.taskModal_abyssPrivate?.open(source.root, undefined, source.target);
    else this.taskModal_abyssPrivate?.open(source.root);
    const modal = activeDocument.querySelector<HTMLElement>('.abyss-modal');
    if (modal == null) return;
    const context = modal.createDiv({
      cls: 'abyss-forecast-source-context',
      text: uiText('forecastForValue', { referenceDate }),
    });
    modal.prepend(context);
  }

  private todayRows_abyssPrivate(
    grouped: TaskListRows<TaskNodeSnapshot>,
    today: LocalDate,
  ): TaskListRows<TaskNodeSnapshot> {
    if (this.taskCollectionSelection_abyssPrivate() !== 'today') return grouped;
    return indexedRows(
      Array.from(grouped.slice(0, grouped.rowCount), (row) => {
        if (row.kind === 'group') return row;
        const occurrence = todayTaskOccurrence(row.task.node, today);
        return occurrence === undefined
          ? row
          : {
              ...row,
              presentation: {
                kind: 'today' as const,
                displayDate: occurrence.displayDate,
                completion: occurrence.completion,
              },
            };
      }),
    );
  }
  private renderWithGrouping_abyssPrivate(
    container: HTMLElement,
    tasks: TaskNodeSnapshot[],
    tagGroups: readonly EffectiveTagGroup[] = this.effectiveTagGroups_abyssPrivate(),
  ): void {
    const vs = taskCollectionListState(this.taskCollectionState_abyssPrivate());
    const today = localDate(window.moment().format('YYYY-MM-DD'));
    const selection = this.taskCollectionSelection_abyssPrivate();
    const todayList = selection === 'today';
    const grouping = taskListGrouping(vs.groupBy, {
      tagGroupPrefixes: vs.tagGroupPrefixes,
      selection,
      todayList,
      today,
      tomorrow: window.moment().add(1, 'day').format('YYYY-MM-DD'),
      statuses: this.statusRegistry_abyssPrivate,
      outgoingLinks: this.outgoingLinks_abyssPrivate,
    });
    const grouped = buildTaskNodeListRows(tasks, grouping);
    const rows = this.todayRows_abyssPrivate(grouped, today);
    const inclusion = this.creationInclusion_abyssPrivate;
    if (
      inclusion !== undefined &&
      rows.firstOccurrenceOf(taskRowKey(inclusion.task)) === undefined
    ) {
      const exact = this.queries_abyssPrivate.resolve(inclusion.task.ref);
      if (exact.type === 'exact') {
        this.mountTaskRows_abyssPrivate(
          container,
          this.withCreationInclusion_abyssPrivate(rows, inclusion.task),
          tagGroups,
        );
        return;
      }
      this.clearCreationInclusion_abyssPrivate();
    }
    this.mountTaskRows_abyssPrivate(container, rows, tagGroups);
  }

  /** The one place list rows become elements; the handle it keeps serves every later patch. */
  private mountTaskRows_abyssPrivate(
    container: HTMLElement,
    rows: TaskListRows<TaskNodeSnapshot>,
    tagGroups: readonly EffectiveTagGroup[],
    options: TaskRowOptions = {},
  ): void {
    this.updateTaskSurface_abyssPrivate(container, rows, tagGroups, options);
  }

  private collectionRows_abyssPrivate(
    rows: TaskListRows<TaskNodeSnapshot>,
    surface: TaskCollectionSurface<SurfaceTask>,
    graph: CanvasGraph | undefined,
  ): TaskListRows<TaskNodeSnapshot> {
    if (surface instanceof TaskCanvasSurface && graph !== undefined) {
      const settings = normalizeTaskCanvasSettings(this.taskCollectionState_abyssPrivate().canvas);
      surface.setModel(
        graph,
        settings,
        settings.branchOrder === true
          ? undefined
          : taskNodeSortComparison({
              tasks: [...graph.nodes.values()],
              outgoingLinks: this.outgoingLinks_abyssPrivate,
              selection: this.taskCollectionSelection_abyssPrivate(),
              viewState: taskCollectionListState(this.taskCollectionState_abyssPrivate()),
              settings: this.settings_abyssPrivate,
              today: this.cardRenderDate_abyssPrivate,
              nowMs: this.cardRenderNowMs_abyssPrivate,
            }),
      );
      return surface.selectable(rows);
    }
    return this.prepareCollectionRows_abyssPrivate(rows);
  }

  private updateTaskSurface_abyssPrivate(
    host: HTMLElement,
    rows: TaskListRows<TaskNodeSnapshot>,
    tagGroups: readonly EffectiveTagGroup[],
    options: TaskRowOptions = {},
  ): void {
    if (
      this.taskSurface_abyssPrivate?.host !== host ||
      this.taskSurface_abyssPrivate.search !== undefined ||
      !this.taskSurfaceMatchesView_abyssPrivate()
    ) {
      this.destroyTaskSurface_abyssPrivate();
      const surface = this.createTaskCollectionSurface_abyssPrivate(
        {
          host,
          scroll: this.taskCollectionScrollElement_abyssPrivate(host),
          mount: (container, row) => {
            if (row.kind === 'task' && !('root' in row.task))
              throw new Error('Expected snapshot row');
            return this.mountTaskRow_abyssPrivate(
              container,
              row.kind === 'group' ? row : { ...row, task: row.task as TaskNodeSnapshot },
              tagGroups,
            );
          },
          mountedChanged: () => {
            this.patchMountedSelection_abyssPrivate();
          },
          reportFailure: (error) => {
            this.reportTaskRenderFailure_abyssPrivate(error);
          },
        },
        400,
      );
      this.taskSurface_abyssPrivate = {
        viewKey: this.taskViewportKey_abyssPrivate(),
        host,
        surface,
        tagGroups,
        options,
      };
    }
    const displayRows = this.collectionRows_abyssPrivate(
      rows,
      this.taskSurface_abyssPrivate.surface,
      options.canvas,
    );
    this.bindSnapshotSelection_abyssPrivate(displayRows);
    this.invalidateTaskInteractions_abyssPrivate(displayRows);
    const retained = this.taskSurface_abyssPrivate;
    retained.tagGroups = tagGroups;
    retained.options = options;
    this.mountedRows_abyssPrivate = retained.surface;
    const heights = this.taskRowHeights_abyssPrivate();
    retained.surface.update(
      displayRows,
      {
        revision: JSON.stringify([
          this.settings_abyssPrivate.sourceNoteDisplay,
          this.settings_abyssPrivate.taskFilePath,
          tagGroups,
        ]),
        preserveAnchor: true,
        ...(heights.sampleOpeningTasks === true && { indexedHeights: heights }),
        estimate: (row) => initialRowHeights[row.kind],
        measurementRevision: (row) =>
          row.kind === 'task'
            ? this.taskRowRevision_abyssPrivate(row.task)
            : `${row.label}:${row.count}`,
      },
      options.failure ?? 'report',
    );
    this.refreshTaskDropReveal_abyssPrivate();
  }

  private selectionCandidates_abyssPrivate<T>(rows: TaskListRows<T>): Map<string, T> {
    const candidates = new Map(
      this.rowSelection_abyssPrivate
        .selectedNodes(rows)
        .map((entry) => [entry.taskKey, entry.task]),
    );
    for (const key of [
      this.rowSelection_abyssPrivate.anchor,
      this.rowSelection_abyssPrivate.focus,
    ]) {
      if (key === null) continue;
      const task = rows.task(key),
        physical = rows.physicalKey(key);
      if (task !== undefined && physical !== undefined) candidates.set(physical, task);
    }
    return candidates;
  }

  private bindSelectionRows_abyssPrivate(
    rows: TaskListRows<SurfaceTask>,
    physicalKeys: ReadonlyMap<string, string>,
  ): void {
    const view = activeTaskViewId(this.taskCollectionState_abyssPrivate());
    this.rowSelection_abyssPrivate.bind(rows, {
      physicalKeys,
      regroup: this.selectionView_abyssPrivate !== view,
    });
    this.selectionRows_abyssPrivate = rows;
    this.selectionView_abyssPrivate = view;
  }

  private snapshotKeyForCompactSelection_abyssPrivate(
    key: string,
    before: TaskSearchOccurrence,
    rows: TaskListRows<TaskNodeSnapshot>,
  ): string | undefined {
    const occurrence = rows.firstOccurrenceOf(key);
    const after = occurrence === undefined ? undefined : rows.task(occurrence);
    return after !== undefined &&
      this.selectionGeneration_abyssPrivate !== undefined &&
      this.tasks_abyssPrivate?.queries.matchesSearchAddress(
        before.address,
        after.target,
        this.selectionGeneration_abyssPrivate,
      ) === true
      ? key
      : undefined;
  }

  private snapshotSelectionSuccessor_abyssPrivate(
    key: string,
    before: SurfaceTask,
    rows: TaskListRows<TaskNodeSnapshot>,
  ): string | undefined {
    if ('address' in before)
      return this.snapshotKeyForCompactSelection_abyssPrivate(key, before, rows);
    const resolution = this.queries_abyssPrivate.resolve(before.root.ref);
    if (resolution.type !== 'exact' && resolution.type !== 'rebased') return undefined;
    const current = resolution.type === 'exact' ? resolution.task : resolution.current;
    if (resolution.type === 'rebased' && resolution.evidence !== 'byte-identical-relocation')
      return undefined;
    const line =
      Number(key.slice(key.lastIndexOf(':') + 1)) + current.source.line - before.root.source.line;
    const nextKey = `${current.source.filePath}:${line}`;
    const occurrence = rows.firstOccurrenceOf(nextKey);
    const after = occurrence === undefined ? undefined : rows.task(occurrence);
    return after !== undefined && this.sameCardRef_abyssPrivate(after.root.ref, current.ref)
      ? nextKey
      : undefined;
  }

  private bindSnapshotSelection_abyssPrivate(rows: TaskListRows<TaskNodeSnapshot>): void {
    if (!this.isTaskCollection_abyssPrivate()) return;
    const previous = this.selectionRows_abyssPrivate;
    const physicalKeys = new Map<string, string>();
    for (const [key, before] of this.selectionCandidates_abyssPrivate(previous)) {
      const nextKey = this.snapshotSelectionSuccessor_abyssPrivate(key, before, rows);
      if (nextKey !== undefined) physicalKeys.set(key, nextKey);
    }
    this.taskCommands_abyssPrivate.archiveSelectionRebase(
      (task) => {
        const key = rows.firstOccurrenceOf(taskRowKey(task));
        const mounted = key === undefined ? undefined : rows.task(key);
        return mounted !== undefined && this.sameCardRef_abyssPrivate(mounted.root.ref, task.ref)
          ? taskRowKey(task)
          : undefined;
      },
      (proof) => {
        for (const [before, after] of proof) physicalKeys.set(before, after);
        this.taskCommands_abyssPrivate.ownedSelectionRebase(
          (task) => {
            const key = `${task.root.source.filePath}:${taskNodeSourceLine(task.target)}`;
            const occurrence = rows.firstOccurrenceOf(key);
            const after = occurrence === undefined ? undefined : rows.task(occurrence);
            return after !== undefined && sameTaskNodeRef(after.target, task.target)
              ? key
              : undefined;
          },
          (owned) => {
            for (const [before, after] of owned) physicalKeys.set(before, after);
            this.bindSelectionRows_abyssPrivate(rows, physicalKeys);
          },
        );
      },
    );
    this.selectionGeneration_abyssPrivate = undefined;
  }

  private mountTaskRow_abyssPrivate(
    container: HTMLElement,
    row: TaskListRow<TaskNodeSnapshot>,
    tagGroups: readonly EffectiveTagGroup[],
  ): TaskRowMount<TaskNodeSnapshot> {
    if (row.kind === 'group')
      return mountGroupHeader(
        container,
        row,
        this.isTaskCollection_abyssPrivate()
          ? (date) => {
              this.captureSessions_abyssPrivate.openDateCapture(date);
            }
          : undefined,
      );
    let card: TaskCardMount | undefined;
    let releaseNavigation: void | (() => void);
    const readiness = this.taskRowReadiness_abyssPrivate(() => card);
    const element = mountTaskListRow(container, row, (parent, taskRow) => {
      card = this.taskCardRenderer_abyssPrivate.mount(
        parent,
        taskRow.task.root,
        this.taskSurface_abyssPrivate?.tagGroups ?? tagGroups,
        this.taskCardOptions_abyssPrivate(taskRow.task, taskRow.key, taskRow.presentation),
      );
      try {
        releaseNavigation = this.taskSurface_abyssPrivate?.options.onCard?.(
          card.element,
          taskRow.task.root,
        );
      } catch (error) {
        card.destroy();
        throw error;
      }
      this.ordinaryCards_abyssPrivate.set(taskRow.key, card);
      readiness.observe(card);
      return card.element;
    });
    return {
      element,
      measurementReady: readiness.measurementReady,
      update: (next) => {
        if (next.kind === 'task') {
          if (card === undefined) return;
          if (typeof releaseNavigation === 'function') releaseNavigation();
          releaseNavigation = undefined;
          const groups = this.taskSurface_abyssPrivate?.tagGroups ?? tagGroups;
          const flags = this.taskCardOptions_abyssPrivate(next.task, next.key, next.presentation);
          if (!card.accepts(next.task.root, flags)) {
            card.destroy();
            element.empty();
            card = this.taskCardRenderer_abyssPrivate.mountInto(
              element,
              next.task.root,
              groups,
              flags,
            );
            this.ordinaryCards_abyssPrivate.set(next.key, card);
          } else card.update(next.task.root, groups, flags);
          readiness.observe(card);
          releaseNavigation = this.taskSurface_abyssPrivate?.options.onCard?.(
            element,
            next.task.root,
          );
        }
      },
      destroy: () => {
        if (typeof releaseNavigation === 'function') releaseNavigation();
        releaseNavigation = undefined;
        this.ordinaryCards_abyssPrivate.delete(row.key);
        if (card !== undefined) card.destroy();
        else element.remove();
        card = undefined;
      },
    };
  }

  private taskRowReadiness_abyssPrivate(current: () => TaskCardMount | undefined): {
    readonly measurementReady: (scrolling?: boolean) => boolean;
    readonly observe: (card: TaskCardMount) => void;
  } {
    let readyReceipt: Promise<TaskRenderOutcome> | undefined;
    return {
      measurementReady: (scrolling = false) => {
        const card = current();
        if (card === undefined) return false;
        if (scrolling && card.committedSynchronously === true) readyReceipt = card.settled;
        return card.settled === readyReceipt;
      },
      observe: (card) => {
        const retained = this.taskSurface_abyssPrivate;
        const document = card.element.ownerDocument;
        this.observeTaskCardReceipt_abyssPrivate(card, (receipt) => {
          if (
            readyReceipt === receipt ||
            current() !== card ||
            retained !== this.taskSurface_abyssPrivate ||
            card.element.ownerDocument !== document
          )
            return;
          readyReceipt = receipt;
          retained?.surface.refreshMeasurements();
        });
      },
    };
  }

  private observeTaskCardReceipt_abyssPrivate(
    card: TaskCardMount,
    ready?: (receipt: Promise<TaskRenderOutcome>) => void,
  ): void {
    const receipt = card.settled;
    void receipt
      .then((outcome) => {
        if (outcome.type === 'ready' && receipt === card.settled && card.element.isConnected) {
          ready?.(receipt);
          this.scheduleTaskRowsSettled_abyssPrivate();
        }
      })
      .catch((error: unknown) => {
        this.reportTaskRenderFailure_abyssPrivate(error);
      });
  }

  private taskCardOptions_abyssPrivate(
    task: TaskNodeSnapshot,
    rowKey: string,
    occurrence?: TaskOccurrencePresentation,
  ): Parameters<TaskCardMount['update']>[2] {
    const options = this.taskSurface_abyssPrivate?.options;
    const view = this.taskCollectionState_abyssPrivate();
    const layout = this.taskCollectionView_abyssPrivate();
    let lines = normalizeTaskKanbanSettings(view.kanban).descriptionLines;
    if (layout === 'canvas') lines = normalizeTaskCanvasSettings(view.canvas).descriptionLines;
    if (layout === 'timeline')
      lines = normalizeTaskTimelineSettings(view.timeline).descriptionLines;
    return {
      projection: task,
      fullDescription:
        this.taskCollectionView_abyssPrivate() !== 'list' && (lines === 2 || lines === 'full'),
      ...(occurrence === undefined ? {} : { occurrence }),
      selected: this.detailOccurrenceKey_abyssPrivate() === rowKey,
      showDelete: false,
      rowKey,
      get renderScope() {
        return options?.scope;
      },
      isCurrent: options?.isCurrent,
      signal: options?.signal,
      reportFailure: options?.reportFailure,
    };
  }

  private pinTaskInteraction_abyssPrivate(
    key: string,
    ref: TaskRef,
    cancel: () => void,
  ): () => void {
    const record = {
      key,
      ref,
      cancel: (): void => {
        this.taskInteractionPins_abyssPrivate.delete(record);
        release?.();
        cancel();
      },
    };
    this.taskInteractionPins_abyssPrivate.add(record);
    const release = this.taskSurface_abyssPrivate?.surface.pin(key, record.cancel);
    return () => {
      this.taskInteractionPins_abyssPrivate.delete(record);
      release?.();
    };
  }

  private invalidateTaskInteractions_abyssPrivate(rows: TaskListRows<TaskNodeSnapshot>): void {
    for (const record of [...this.taskInteractionPins_abyssPrivate]) {
      const next = rows.task(record.key);
      if (next === undefined || !this.sameCardRef_abyssPrivate(next.root.ref, record.ref)) {
        this.taskInteractionPins_abyssPrivate.delete(record);
        record.cancel();
      }
    }
    this.invalidateTaskFocus_abyssPrivate(rows);
  }

  private invalidateTaskFocus_abyssPrivate(rows: TaskListRows<TaskNodeSnapshot>): void {
    const active = this.el.ownerDocument.activeElement;
    const key = this.eventTaskCardKey_abyssPrivate(active);
    if (key === undefined || !isRealmHTMLElement(active)) return;
    const previous = this.mountedSnapshot_abyssPrivate(key);
    const next = rows.task(key);
    if (
      previous === undefined ||
      (next !== undefined && this.sameCardRef_abyssPrivate(previous.ref, next.root.ref))
    )
      return;
    if (next === undefined || !this.acceptedTaskFocusRef_abyssPrivate(key, next.root.ref)) {
      active.blur();
      this.wholeCardFocus_abyssPrivate = null;
    }
  }

  private acceptedTaskFocusRef_abyssPrivate(key: string, ref: TaskRef): boolean {
    if (
      this.taskDateFocusContinuityKey_abyssPrivate === key &&
      this.taskDateFocusRefs_abyssPrivate.some((accepted) =>
        this.sameCardRef_abyssPrivate(accepted, ref),
      )
    )
      return true;
    const record = this.cardReturn_abyssPrivate;
    return record?.key === key && this.sameCardRef_abyssPrivate(record.ref, ref);
  }

  private destroyTaskSurface_abyssPrivate(): void {
    this.clearTaskDropReveal_abyssPrivate();
    this.taskKanbanDrag_abyssPrivate?.destroy();
    this.taskKanbanDrag_abyssPrivate = undefined;
    this.clearCreationInclusion_abyssPrivate();
    this.cancelCreationAttempts_abyssPrivate();
    this.menuIntent_abyssPrivate.abort();
    const retained = this.taskSurface_abyssPrivate;
    this.saveTaskViewport_abyssPrivate(retained);
    this.taskSurface_abyssPrivate = null;
    retained?.search?.rows.dispose();
    retained?.surface.destroy();
    this.mountedSnapshots_abyssPrivate.clear();
    this.compactPresentation_abyssPrivate = undefined;
    this.keyboardTarget_abyssPrivate?.abort();
    this.mountedRows_abyssPrivate = NO_MOUNTED_TASK_LIST_ROWS;
  }
  private saveTaskViewport_abyssPrivate(retained: TaskSurfaceState | null): void {
    if (retained?.viewKey === undefined) return;
    const { viewKey, surface } = retained;
    let position: TaskCollectionScroll;
    if (surface instanceof TaskKanbanSurface)
      position = { type: 'kanban', value: surface.captureScroll() };
    else if (surface instanceof TaskTimelineSurface)
      position = { type: 'timeline', value: surface.captureScroll() };
    else if (surface instanceof TaskListSurface)
      position = { type: 'list', value: surface.captureScroll() };
    else return;

    const history = this.taskScroll_abyssPrivate;
    history.delete(viewKey);
    history.set(viewKey, position);
    if (history.size > MAX_SAVED_TASK_VIEWPORTS) {
      const oldest = history.keys().next();
      if (oldest.done !== true) history.delete(oldest.value);
    }
  }

  private reportTaskRenderFailure_abyssPrivate(error: unknown): void {
    const report = this.taskSurface_abyssPrivate?.options.reportFailure;
    if (report !== undefined) {
      report(error);
      return;
    }
    new Notice(uiText('couldNotRenderTaskListRefreshThe'));
    console.error('[abyss-tasks] Could not render task list', {
      kind: error instanceof Error ? error.name : typeof error,
    });
  }

  private renderTaskEmptyState_abyssPrivate(
    host: HTMLElement,
    empty: boolean,
    label: string,
  ): void {
    host.querySelector(':scope > .abyss-center-empty')?.remove();
    if (empty) host.createDiv({ cls: 'abyss-center-empty', text: label });
  }

  private readonly dependenciesFor_abyssPrivate: TaskDependencyLookup = (task) => {
    const target = calendarMutationTarget(task);
    return target === undefined
      ? undefined
      : this.tasks_abyssPrivate?.queries.dependencySummary(target);
  };

  /**
   * A render owns the badges it creates and the instant they are read against, so the previous
   * render's badges go with it and every card in this one shows the same clock.
   */
  private beginTaskCardRender_abyssPrivate(): void {
    this.cardRenderDate_abyssPrivate = localDate(moment().format('YYYY-MM-DD'));
    this.taskSearchReveal_abyssPrivate.cancelPulse();
    this.renderCardFocus_abyssPrivate = null;
    const active = this.el.ownerDocument.activeElement;
    for (const [key, card] of this.mountedRows_abyssPrivate.cards()) {
      const task = this.mountedSnapshot_abyssPrivate(key);
      if (
        active === card &&
        this.wholeCardFocus_abyssPrivate === card &&
        this.cardReturn_abyssPrivate === null &&
        task != null &&
        this.isTaskCollection_abyssPrivate()
      ) {
        this.renderCardFocus_abyssPrivate = {
          key,
          ref: task.ref,
          list: this.listViewControls_abyssPrivate.activeListKey(),
          opener: card,
        };
        break;
      }
    }
    if (this.taskSurface_abyssPrivate === null)
      this.mountedRows_abyssPrivate = NO_MOUNTED_TASK_LIST_ROWS;
    this.cardRenderNowMs_abyssPrivate = this.timeTracking_abyssPrivate?.context().nowMs ?? 0;
    this.taskCardRenderer_abyssPrivate.beginRender(this.cardRenderNowMs_abyssPrivate);
  }

  /** One subscription per panel repaints the running roots, and only those. */
  private subscribeToTracking_abyssPrivate(): void {
    const tracking = this.timeTracking_abyssPrivate;
    if (tracking === undefined) return;
    // A remount must not leave the previous mount listening, so the panel keeps exactly one.
    this.trackingUnsubscribe_abyssPrivate?.();
    this.trackingUnsubscribe_abyssPrivate = tracking.ticker.subscribe((state) => {
      this.taskCardRenderer_abyssPrivate.paintTracking(state);
    });
  }

  private mountTaskCardInteractions_abyssPrivate(
    card: HTMLElement,
    task: TaskSnapshot,
    rowKey = taskRowKey(task),
    context?: TaskCardInteractionContext,
  ): void {
    if (context?.calendar === undefined) {
      this.mountOrdinaryTaskCardInteractions_abyssPrivate(card, task, rowKey, context);
      return;
    }
    context.component.registerDomEvent(card, 'contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const projection =
        context.currentProjection?.() ?? rootTaskNodeSnapshot(context.currentTask());
      const menu = this.taskMenus_abyssPrivate.createTaskContextMenu(card, projection);
      this.showTaskMenu_abyssPrivate(menu, event, card);
    });
  }

  private mountOrdinaryTaskCardInteractions_abyssPrivate(
    card: HTMLElement,
    task: TaskSnapshot,
    rowKey = taskRowKey(task),
    context?: TaskCardInteractionContext,
  ): void {
    const currentTask = context?.currentTask ?? (() => task);
    const currentProjection =
      context?.currentProjection ?? (() => rootTaskNodeSnapshot(currentTask()));
    const component = context?.component ?? this.md_abyssPrivate;
    this.statusPublication_abyssPrivate.bind(card, component, rowKey, currentTask);
    component.registerDomEvent(card, 'click', (event) => {
      if (context?.onActivate !== undefined) {
        context.onActivate(currentTask());
        return;
      }
      this.handleTaskCardClick_abyssPrivate(event, currentTask(), rowKey, currentProjection());
    });
    if (context?.onActivate !== undefined) {
      mountTaskSearchKeyboardActivation(card, component, () => {
        context.onActivate?.(currentTask());
      });
    }
    this.mountTaskCardDrag_abyssPrivate(card, currentTask, component, {
      key: rowKey,
      current: currentProjection,
    });
    component.registerDomEvent(card, 'contextmenu', (event) => {
      this.handleTaskContextMenu_abyssPrivate(event, card, currentProjection(), rowKey);
    });
  }

  private handleTaskCardClick_abyssPrivate(
    event: MouseEvent,
    task: TaskSnapshot,
    key = taskRowKey(task),
    projection = rootTaskNodeSnapshot(task),
  ): void {
    this.taskCommands_abyssPrivate.retireSelectionEvidence();
    if (event.ctrlKey || event.metaKey) {
      this.rowSelection_abyssPrivate.toggle(key);
      this.updateSelectionVisuals_abyssPrivate(true);
      this.focusTaskKey_abyssPrivate(key);
      return;
    }
    if (event.shiftKey) {
      this.rowSelection_abyssPrivate.extendTo(key, this.listOrder_abyssPrivate());
      this.updateSelectionVisuals_abyssPrivate(true);
      this.focusTaskKey_abyssPrivate(key);
      return;
    }
    this.rowSelection_abyssPrivate.collapseTo(key);
    this.updateSelectionVisuals_abyssPrivate();
    this.focusTaskKey_abyssPrivate(key);
    this.state_abyssPrivate.set('taskStack', [projection.root, ...projection.path]);
  }

  private pinTaskDrag_abyssPrivate(
    card: HTMLElement,
    task: TaskSnapshot,
  ): (() => void) | undefined {
    if (this.isTaskKanban_abyssPrivate()) return this.statusPublication_abyssPrivate.drag(card);
    const key = this.eventTaskCardKey_abyssPrivate(card);
    return key === undefined
      ? undefined
      : this.pinTaskInteraction_abyssPrivate(key, task.ref, () =>
          this.endTaskDrag_abyssPrivate?.(),
        );
  }

  private mountTaskCardDrag_abyssPrivate(
    card: HTMLElement,
    currentTask: () => TaskSnapshot,
    component: Component,
    source: { key: string; current: () => TaskNodeSnapshot },
  ): void {
    if (
      isForecastCalendarTask(currentTask()) ||
      this.taskCollectionView_abyssPrivate() === 'canvas'
    )
      return;
    const { key: rowKey, current: currentProjection } = source;
    const kanban = this.isTaskKanban_abyssPrivate();
    if (kanban) this.statusPublication_abyssPrivate.captureDrag(card, source);
    card.setAttribute('draggable', 'true');
    component.register(() => {
      if (card.hasClass('abyss-dragging')) this.endTaskDrag_abyssPrivate?.();
    });
    component.registerDomEvent(card, 'dragstart', () => {
      const task = currentTask();
      this.endTaskDrag_abyssPrivate?.();
      const releasePin = this.pinTaskDrag_abyssPrivate(card, task);
      card.classList.add('abyss-dragging');
      this.endTaskDrag_abyssPrivate = startTaskNodeDrag(this.state_abyssPrivate, this.el, card, {
        payload: {
          source: 'center-card',
          ...(kanban && { rowKey }),
          task: currentProjection(),
        },
        onEnd: () => {
          card.classList.remove('abyss-dragging');
          releasePin?.();
        },
      });
    });
    component.registerDomEvent(card, 'dragover', (event) => {
      const draggingTag = this.state_abyssPrivate.get('draggingTag');
      if (
        (draggingTag === null || draggingTag === '') &&
        !(
          currentProjection().target.type === 'task' &&
          this.canDropProjectOnTask_abyssPrivate(currentTask())
        )
      )
        return;
      event.preventDefault();
      card.classList.add('abyss-drop-target');
    });
    component.registerDomEvent(card, 'dragleave', () => {
      card.classList.remove('abyss-drop-target');
    });
    component.registerDomEvent(card, 'drop', (event) => {
      this.handleTaskCardDrop_abyssPrivate(event, card, currentTask(), currentProjection());
    });
    if (this.tasks_abyssPrivate !== undefined) {
      const tasks = this.tasks_abyssPrivate;
      component.register(
        bindTaskHierarchyDrop(card, {
          state: this.state_abyssPrivate,
          tasks,
          parent: () =>
            this.isTaskCollection_abyssPrivate() ? currentProjection().target : undefined,
          execute: (command) =>
            executeTaskHierarchy(
              this.state_abyssPrivate,
              tasks,
              command,
              () => this.mounted_abyssPrivate && this.el.isConnected,
            ),
        }),
      );
    }
  }

  private canDropProjectOnTask_abyssPrivate(task: TaskSnapshot): boolean {
    const project = this.state_abyssPrivate.get('draggingProject');
    return (
      project !== null &&
      project !== '' &&
      project !== task.source.filePath &&
      this.projectManager_abyssPrivate != null &&
      this.tasks_abyssPrivate != null
    );
  }

  private handleTaskCardDrop_abyssPrivate(
    event: DragEvent,
    card: HTMLElement,
    task: TaskSnapshot,
    projection = rootTaskNodeSnapshot(task),
  ): void {
    card.classList.remove('abyss-drop-target');
    const tag = this.state_abyssPrivate.get('draggingTag');
    if (tag !== null && tag !== '') {
      event.preventDefault();
      runAsyncAction(this.taskCommands_abyssPrivate.patchTaskTags(projection, [tag], []));
      return;
    }
    const project = this.state_abyssPrivate.get('draggingProject');
    if (
      projection.target.type !== 'task' ||
      !this.canDropProjectOnTask_abyssPrivate(task) ||
      project === null ||
      this.tasks_abyssPrivate == null ||
      this.projectManager_abyssPrivate == null
    )
      return;
    event.preventDefault();
    runAsyncAction(this.taskCommands_abyssPrivate.moveTaskToProject(task, project));
  }

  private clearCardReturn_abyssPrivate(): void {
    const previous = this.cardReturn_abyssPrivate;
    this.cardReturn_abyssPrivate = null;
    previous?.releasePin?.();
  }

  private sameCardRef_abyssPrivate(a: TaskRef, b: TaskRef): boolean {
    return taskReconciliationKey(a) === taskReconciliationKey(b);
  }

  private neutralCardFocus_abyssPrivate(opener: HTMLElement, surface?: HTMLElement): boolean {
    const doc = this.el.ownerDocument;
    const active = doc.activeElement;
    return (
      active === doc.body ||
      active === doc.documentElement ||
      active === opener ||
      (active != null && surface?.contains(active) === true)
    );
  }

  private connectedTaskCard_abyssPrivate(card: HTMLElement | undefined): card is HTMLElement {
    return card?.isConnected === true && card.ownerDocument === this.el.ownerDocument;
  }

  private returnExactCard_abyssPrivate(
    ref: TaskRef,
    key: string,
    ownsFocus: () => boolean,
  ): boolean {
    const valid = (): boolean => {
      const task = this.mountedSnapshot_abyssPrivate(key);
      return (
        this.isTaskCollection_abyssPrivate() &&
        task !== undefined &&
        this.sameCardRef_abyssPrivate(task.ref, ref) &&
        ownsFocus()
      );
    };
    if (!valid()) return false;
    const card =
      this.taskSurface_abyssPrivate?.surface.reveal(key) ??
      this.mountedRows_abyssPrivate.element(key);
    if (!valid() || !this.connectedTaskCard_abyssPrivate(card)) return false;
    card.focus({ preventScroll: true });
    if (this.taskSurface_abyssPrivate === null) this.scrollTaskCardIntoView_abyssPrivate(card);
    return true;
  }

  private armCardReturn_abyssPrivate(
    opener: HTMLElement,
    kind: 'menu' | 'recurrence',
  ): CenterPanel['cardReturn_abyssPrivate'] {
    const key = this.eventTaskCardKey_abyssPrivate(opener);
    const task = key == null ? undefined : this.mountedSnapshot_abyssPrivate(key);
    if (
      key == null ||
      task == null ||
      opener.isConnected !== true ||
      opener.ownerDocument !== this.el.ownerDocument
    )
      return null;
    this.clearCardReturn_abyssPrivate();
    const record: NonNullable<CenterPanel['cardReturn_abyssPrivate']> = {
      original: task,
      key,
      ref: task.ref,
      opener,
      list: this.listViewControls_abyssPrivate.activeListKey(),
      kind,
      surface: undefined,
      pending: false,
      resolving: false,
      hidden: false,
    };
    this.cardReturn_abyssPrivate = record;
    record.releasePin = this.taskSurface_abyssPrivate?.surface.pin(key, () => {
      if (this.cardReturn_abyssPrivate === record) this.clearCardReturn_abyssPrivate();
    });
    return record;
  }

  private ownsCardReturnTarget_abyssPrivate(
    record: NonNullable<CenterPanel['cardReturn_abyssPrivate']>,
    target: HTMLElement,
  ): boolean {
    return record.opener.contains(target) || record.surface?.contains(target) === true;
  }

  private revokeCardReturnOutside_abyssPrivate(target: EventTarget | null, pointer = false): void {
    const record = this.cardReturn_abyssPrivate;
    if (record == null || this.showingTaskMenu_abyssPrivate) return;
    const doc = this.el.ownerDocument;
    if (!pointer && (target === doc.body || target === doc.documentElement)) return;
    if (target === record.opener) return;
    if (isRealmHTMLElement(target) && this.ownsCardReturnTarget_abyssPrivate(record, target))
      return;
    this.clearCardReturn_abyssPrivate();
  }

  private finishCardReturn_abyssPrivate(): void {
    const record = this.cardReturn_abyssPrivate;
    if (record == null || record.pending || record.resolving || !record.hidden) return;
    this.returnExactCard_abyssPrivate(
      record.ref,
      record.key,
      () =>
        this.cardReturn_abyssPrivate === record &&
        record.list === this.listViewControls_abyssPrivate.activeListKey() &&
        this.neutralCardFocus_abyssPrivate(record.opener, record.surface),
    );
    if (this.cardReturn_abyssPrivate === record) this.clearCardReturn_abyssPrivate();
  }

  private showTaskMenu_abyssPrivate(menu: Menu, event: MouseEvent, card: HTMLElement): void {
    this.taskMenuCleanup_abyssPrivate?.();
    const record = this.armCardReturn_abyssPrivate(card, 'menu');
    const releasePin =
      record === null
        ? undefined
        : this.pinTaskInteraction_abyssPrivate(record.key, record.ref, () => {
            if (this.cardReturn_abyssPrivate === record && !record.pending)
              this.clearCardReturn_abyssPrivate();
            menu.hide();
          });
    const close = (): void => {
      releasePin?.();
      menu.hide();
      if (this.taskMenuCleanup_abyssPrivate === close) this.taskMenuCleanup_abyssPrivate = null;
    };
    this.taskMenuCleanup_abyssPrivate = close;
    menu.onHide(() => {
      releasePin?.();
      if (this.taskMenuCleanup_abyssPrivate === close) this.taskMenuCleanup_abyssPrivate = null;
      if (record == null || this.cardReturn_abyssPrivate !== record) return;
      record.hidden = true;
      this.finishCardReturn_abyssPrivate();
    });
    this.showingTaskMenu_abyssPrivate = true;
    try {
      const surface = showMenuAtMouseEventWithFocus(menu, event);
      if (record != null) record.surface = surface;
    } finally {
      this.showingTaskMenu_abyssPrivate = false;
    }
  }

  private applyBulkDuePreset_abyssPrivate(
    card: HTMLElement,
    tasks: readonly TaskCommandSubject[],
    value: LocalDate,
  ): void {
    this.runBulkMenuAction_abyssPrivate(card, (onResult) =>
      this.taskCommands_abyssPrivate.applyBulkDuePreset(tasks, value, onResult),
    );
  }

  private runBulkMenuAction_abyssPrivate(
    card: HTMLElement,
    action: (
      onResult: (task: TaskCommandSubject, result: TaskCommandResult) => void,
    ) => Promise<unknown>,
  ): void {
    const existing = this.cardReturn_abyssPrivate;
    const record =
      existing?.opener === card ? existing : this.armCardReturn_abyssPrivate(card, 'menu');
    if (record != null) {
      record.pending = true;
      if (record !== existing) record.hidden = true;
    }
    let openerAccepted = false;
    runAsyncAction(
      action((submitted, result) => {
        if (record == null || this.cardReturn_abyssPrivate !== record) return;
        if (result.type !== 'ok') {
          if (!openerAccepted) this.clearCardReturn_abyssPrivate();
          return;
        }
        if (
          !this.sameCardRef_abyssPrivate(rootTaskRef(commandNode(submitted)), record.original.ref)
        )
          return;
        if (result.outcome.type === 'task') {
          openerAccepted = true;
          record.ref = result.outcome.task.ref;
        } else this.clearCardReturn_abyssPrivate();
      }).finally(() => {
        if (record != null && this.cardReturn_abyssPrivate === record) {
          record.pending = false;
          this.finishCardReturn_abyssPrivate();
        }
      }),
    );
  }

  private handleTaskContextMenu_abyssPrivate(
    event: MouseEvent,
    card: HTMLElement,
    task: TaskNodeSnapshot,
    key: string,
  ): void {
    event.preventDefault();
    const selection = this.rowSelection_abyssPrivate;
    if (selection.size > 0 && !selection.has(key)) this.clearTaskSelection_abyssPrivate();
    const targets = this.taskMenuTargets_abyssPrivate();
    if (targets.summaries.length >= 2) {
      this.taskMenus_abyssPrivate.showBulkContextMenu(event, card, targets);
      return;
    }
    const representedTags =
      this.state_abyssPrivate.get('mode') === 'search'
        ? [...card.querySelectorAll<HTMLElement>('.abyss-task-tag')].flatMap(
            (chip) => chip.dataset['tag'] ?? [],
          )
        : [];
    const menu = this.taskMenus_abyssPrivate.createTaskContextMenu(card, task, representedTags);
    this.showTaskMenu_abyssPrivate(menu, event, card);
  }

  private menuIntent_abyssPrivate = new AbortController();
  private taskMenuTargets_abyssPrivate(): TaskMenuTargets {
    this.menuIntent_abyssPrivate.abort();
    const controller = new AbortController();
    this.menuIntent_abyssPrivate = controller;
    const order = this.listOrder_abyssPrivate();
    const selected = this.rowSelection_abyssPrivate.selectedNodes(order);
    const compact = this.taskSurface_abyssPrivate?.search;
    const tasks = selected.flatMap((entry) => ('root' in entry.task ? [entry.task] : []));
    const summaries = selected.map(({ task, completion }) =>
      'root' in task
        ? { ...task.node, depth: task.path.length, completion }
        : { ...task.menu, depth: task.depth, completion },
    );
    const abort = (): void => {
      controller.abort();
    };
    const off = this.queries_abyssPrivate.subscribe(abort);
    compact?.identity.signal.addEventListener('abort', abort, { once: true });
    controller.signal.addEventListener(
      'abort',
      () => {
        off();
        compact?.identity.signal.removeEventListener('abort', abort);
      },
      { once: true },
    );
    if (compact?.identity.signal.aborted === true) abort();
    return {
      signal: controller.signal,
      summaries,
      resolve: async (signal) => {
        this.assertMenuTargets_abyssPrivate(signal, controller.signal, compact);
        const resolved =
          compact === undefined
            ? tasks
            : await compact.rows.resolve(
                selected.flatMap((entry) => ('root' in entry.task ? [] : [entry.task.key])),
                signal,
              );
        this.assertMenuTargets_abyssPrivate(signal, controller.signal, compact);
        if (compact === undefined) this.assertExactMenuSnapshots_abyssPrivate(tasks);
        return resolved.map((task, index) => ({
          task,
          completion:
            selected[index]?.completion ??
            (() => {
              throw new TaskSearchError('stale', 'Selected node changed');
            })(),
        }));
      },
    };
  }
  private assertMenuTargets_abyssPrivate(
    signal: AbortSignal,
    intent: AbortSignal,
    compact: TaskSurfaceState['search'],
  ): void {
    if (signal.aborted || intent.aborted) throw new TaskSearchError('aborted', 'Menu cancelled');
    if (compact !== undefined && this.taskSurface_abyssPrivate?.search !== compact)
      throw new TaskSearchError('stale', 'Menu changed');
  }
  private assertExactMenuSnapshots_abyssPrivate(tasks: readonly TaskNodeSnapshot[]): void {
    for (const task of tasks) {
      const proof = this.queries_abyssPrivate.resolve(task.root.ref);
      if (proof.type !== 'exact' || !this.sameCardRef_abyssPrivate(proof.task.ref, task.root.ref))
        throw new TaskSearchError('stale', 'Task changed');
    }
  }

  private async resolveMenuCommit_abyssPrivate(
    targets: TaskMenuTargets,
    submit: (tasks: readonly TaskCommandSubject[]) => void,
  ): Promise<void> {
    try {
      const tasks = await targets.resolve(targets.signal);
      if (!targets.signal.aborted) submit(tasks.map((entry) => entry.task));
    } catch (error) {
      if (
        !targets.signal.aborted &&
        !(error instanceof TaskSearchError && error.code === 'aborted')
      )
        this.reportTaskRenderFailure_abyssPrivate(error);
    }
  }

  private taskNodeSnapshots_abyssPrivate(
    query: Parameters<TaskQueryApi['list']>[0],
  ): readonly TaskNodeSnapshot[] {
    if (query !== undefined) return this.queries_abyssPrivate.list(query).map(rootTaskNodeSnapshot);
    return (
      this.queries_abyssPrivate.listNodes?.() ??
      this.queries_abyssPrivate.list().flatMap((root) => [...taskTreeNodes(root)])
    );
  }

  private getFilteredTasks_abyssPrivate(): TaskNodeSnapshot[] {
    const selection = this.taskCollectionSelection_abyssPrivate();
    let query: { filePath: string } | { tag: string } | undefined;
    if (typeof selection === 'object') {
      if (selection.type === 'project') query = { filePath: selection.path };
    }
    const nodes = this.taskNodeSnapshots_abyssPrivate(query);
    const tasks = query === undefined ? nodes : nodes.filter((task) => task.target.type === 'task');
    const viewState = taskCollectionListState(this.taskCollectionState_abyssPrivate());
    this.outgoingLinks_abyssPrivate =
      viewState.groupBy === 'outgoing-link' || viewState.sortBy.field === 'outgoing-link'
        ? new Map(
            tasks.map((task) => [
              taskStackRowKey([task.root, ...task.path]) ?? '',
              outgoingTaskLinkValues(
                { ...task.node, source: task.root.source },
                (target, sourcePath) =>
                  this.app_abyssPrivate.metadataCache.getFirstLinkpathDest(target, sourcePath)
                    ?.path,
              ),
            ]),
          )
        : new Map();
    return [
      ...selectTaskNodes({
        tasks,
        isBlocked: (node) =>
          (this.tasks_abyssPrivate?.queries.dependencySummary(node.target).activeBlockedByCount ??
            0) > 0,
        outgoingLinks: this.outgoingLinks_abyssPrivate,
        selection,
        viewState,
        settings: this.settings_abyssPrivate,
        today: window.moment().format('YYYY-MM-DD') as LocalDate,
        // The clock this render pass already read, so sorting by tracked time and the badges it
        // orders agree on one instant instead of each asking the ticker again.
        nowMs: this.cardRenderNowMs_abyssPrivate,
        textQuery: viewState.view === 'canvas' ? '' : this.taskCollectionQuery_abyssPrivate(),
      }),
    ];
  }

  private getTitle_abyssPrivate(): string {
    const selection = this.taskCollectionSelection_abyssPrivate();
    const groups =
      typeof selection === 'object' && selection.type === 'group'
        ? this.effectiveTagGroups_abyssPrivate()
        : [];
    return listSelectionTitle(selection, groups);
  }

  formatDateForCapture(value: string, referenceDate?: string): string {
    return this.formatDate_abyssPrivate(value, referenceDate);
  }

  private formatDate_abyssPrivate(value: string, referenceDate?: string): string {
    return formatDateForCapture(value, referenceDate);
  }

  getDateClassForCapture(value: string, referenceDate?: string): string {
    return this.getDateClass_abyssPrivate(value, referenceDate);
  }

  private getDateClass_abyssPrivate(value: string, referenceDate?: string): string {
    return getDateClassForCapture(value, referenceDate);
  }

  private getTagAppearance_abyssPrivate(
    tag: string,
    tagGroups: readonly EffectiveTagGroup[] = this.effectiveTagGroups_abyssPrivate(),
  ): ReturnType<typeof tagAppearanceFor> {
    return tagAppearanceFor(tag, tagGroups);
  }

  private effectiveTagGroups_abyssPrivate(): readonly EffectiveTagGroup[] {
    const tags = this.tasks_abyssPrivate?.queries.observedTags() ?? [];
    return resolveEffectiveTagGroups(this.settings_abyssPrivate, tags);
  }

  private openTaskDatePicker_abyssPrivate(
    anchor: HTMLElement,
    tasks: readonly TaskCommandSubject[],
    targets?: TaskMenuTargets,
  ): void {
    this.clearTaskDatePicker_abyssPrivate();
    const focusKey = this.taskDateTriggerKey_abyssPrivate(anchor);
    const openerRef =
      focusKey === undefined ? undefined : this.mountedSnapshot_abyssPrivate(focusKey)?.ref;
    const firstDue = tasks[0] === undefined ? undefined : commandNode(tasks[0]).planning.due;
    const initialValue =
      firstDue != null && tasks.every((task) => commandNode(task).planning.due === firstDue)
        ? firstDue
        : undefined;
    const releasePin =
      focusKey === undefined || openerRef === undefined
        ? undefined
        : this.pinTaskInteraction_abyssPrivate(focusKey, openerRef, () => {
            this.abandonTaskDateFocus_abyssPrivate();
            this.clearTaskDatePicker_abyssPrivate(false);
          });
    const cleanup = showDatePickerPopover({
      owner: this.el,
      anchor,
      boundary: this.el,
      interactionOwnership: this.interactionOwnership_abyssPrivate,
      ...(initialValue !== undefined && { initialValue }),
      onPick: (inputValue, pick) => {
        // A pick made by leaving the picker arms no focus continuity: focus stays where it went.
        const commit = (snapshots: readonly TaskCommandSubject[]): void => {
          this.pickTaskDate_abyssPrivate(
            snapshots,
            inputValue,
            pick.returnFocus ? focusKey : undefined,
          );
        };
        if (targets === undefined) commit(tasks);
        else
          void this.resolveMenuCommit_abyssPrivate(targets, commit).catch((error: unknown) => {
            this.reportTaskRenderFailure_abyssPrivate(error);
          });
      },
      onClose: () => {
        this.taskDatePickerCleanup_abyssPrivate = null;
        releasePin?.();
      },
      ...(focusKey !== undefined && {
        restoreFocus: () =>
          this.focusTaskDateTrigger_abyssPrivate(
            focusKey,
            openerRef === undefined ? [] : [openerRef],
            () => this.neutralCardFocus_abyssPrivate(anchor),
          ),
      }),
    });
    this.taskDatePickerCleanup_abyssPrivate = cleanup;
  }

  private pickTaskDate_abyssPrivate(
    tasks: readonly TaskCommandSubject[],
    inputValue: string,
    focusKey: string | undefined,
  ): void {
    try {
      const value = localDate(inputValue);
      const pendingFocus =
        focusKey !== undefined && focusKey !== ''
          ? {
              key: focusKey,
              armedRenderGeneration: this.taskCardRenderGeneration_abyssPrivate,
              changed: false,
            }
          : undefined;
      if (pendingFocus != null) {
        this.pendingTaskDateFocus_abyssPrivate = pendingFocus;
        this.taskDateFocusContinuityKey_abyssPrivate = pendingFocus.key;
        const originalRef = this.mountedSnapshot_abyssPrivate(pendingFocus.key)?.ref;
        this.taskDateFocusRefs_abyssPrivate = originalRef === undefined ? [] : [originalRef];
      }
      const firstTask = tasks[0];
      if (firstTask === undefined) return;
      const onResult = (submitted: TaskCommandSubject, result: TaskCommandResult): void => {
        if (pendingFocus === undefined || this.pendingTaskDateFocus_abyssPrivate !== pendingFocus)
          return;
        const originalRef = this.taskDateFocusRefs_abyssPrivate[0];
        if (
          originalRef === undefined ||
          !this.sameCardRef_abyssPrivate(rootTaskRef(commandNode(submitted)), originalRef)
        )
          return;
        if (result.type === 'ok' && result.outcome.type === 'task')
          this.taskDateFocusRefs_abyssPrivate.push(result.outcome.task.ref);
        else this.clearTaskDateFocusContinuity_abyssPrivate(pendingFocus.key);
      };
      const update =
        tasks.length === 1
          ? this.taskCommands_abyssPrivate.setTaskDue(firstTask, value, onResult)
          : this.taskCommands_abyssPrivate.applyDueInOrder(tasks, value, onResult);
      if (pendingFocus != null) {
        const settleFocus = (changed: boolean): void => {
          if (this.pendingTaskDateFocus_abyssPrivate !== pendingFocus) return;
          if (!changed) {
            this.clearTaskDateFocusContinuity_abyssPrivate(pendingFocus.key);
            return;
          }
          pendingFocus.changed = true;
          this.releaseSettledTaskDateFocus_abyssPrivate(pendingFocus);
        };
        const abandonFocus = (): void => {
          settleFocus(false);
        };
        void update.then(settleFocus, abandonFocus);
      }
    } catch {
      // Native date inputs are normally valid; malformed programmatic values remain a no-op.
    }
  }

  private clearTaskDatePicker_abyssPrivate(restoreFocus = true): void {
    this.taskDatePickerCleanup_abyssPrivate?.(restoreFocus);
  }

  private taskDateTriggerKey_abyssPrivate(target: EventTarget | null): string | undefined {
    if (!this.isElementFromPanelRealm_abyssPrivate(target)) return undefined;
    const card = target.closest<HTMLElement>('.abyss-task-card');
    if (card == null || !this.el.contains(card)) return undefined;
    const filePath = card.dataset['filePath'];
    const line = card.dataset['line'];
    return (
      card.dataset['rowKey'] ??
      (filePath === undefined || line === undefined ? undefined : `${filePath}:${line}`)
    );
  }

  private isElementFromPanelRealm_abyssPrivate(target: EventTarget | null): target is Element {
    if (target == null || !('ownerDocument' in target)) return false;
    const ownerDocument = (target as { readonly ownerDocument?: Document }).ownerDocument;
    const ownerWindow = ownerDocument?.defaultView;
    return ownerWindow != null && target instanceof ownerWindow.Element;
  }

  /** Returns focus to a card after its date picker in every mode, as the picker has no fallback. */
  private focusTaskDateTrigger_abyssPrivate(
    key: string,
    refs: readonly TaskRef[] = this.taskDateFocusRefs_abyssPrivate,
    ownsFocus: () => boolean = () => this.taskDateFocusContinuityKey_abyssPrivate === key,
  ): boolean {
    const valid = (): boolean => {
      const task = this.mountedSnapshot_abyssPrivate(key);
      return (
        ownsFocus() &&
        task !== undefined &&
        refs.some((ref) => this.sameCardRef_abyssPrivate(task.ref, ref))
      );
    };
    if (!valid()) return false;
    const card =
      this.taskSurface_abyssPrivate?.surface.reveal(key) ??
      this.mountedRows_abyssPrivate.element(key);
    if (!valid() || !this.connectedTaskCard_abyssPrivate(card)) return false;
    card.focus({ preventScroll: true });
    this.wholeCardFocus_abyssPrivate = null;
    if (this.taskSurface_abyssPrivate === null) this.scrollTaskCardIntoView_abyssPrivate(card);
    return true;
  }

  private completeTaskCardRender_abyssPrivate(): void {
    const focused = this.renderCardFocus_abyssPrivate;
    this.renderCardFocus_abyssPrivate = null;
    if (
      focused?.list === this.listViewControls_abyssPrivate.activeListKey() &&
      this.neutralCardFocus_abyssPrivate(focused.opener)
    ) {
      this.returnExactCard_abyssPrivate(
        focused.ref,
        focused.key,
        () =>
          focused.list === this.listViewControls_abyssPrivate.activeListKey() &&
          this.neutralCardFocus_abyssPrivate(focused.opener),
      );
    }
    this.finishCardReturn_abyssPrivate();
    this.taskCardRenderGeneration_abyssPrivate += 1;
    this.onRenderComplete_abyssPrivate(this.el);
    this.restoreTaskDateContinuity_abyssPrivate();
  }

  private restoreTaskDateContinuity_abyssPrivate(): void {
    const continuityKey = this.taskDateFocusContinuityKey_abyssPrivate;
    const restored =
      continuityKey !== null && this.focusTaskDateTrigger_abyssPrivate(continuityKey);
    if (
      continuityKey !== null &&
      !restored &&
      this.pendingTaskDateFocus_abyssPrivate?.changed !== false
    ) {
      this.clearTaskDateFocusContinuity_abyssPrivate(continuityKey);
      return;
    }
    const pending = this.pendingTaskDateFocus_abyssPrivate;
    if (pending?.changed === true) this.releaseSettledTaskDateFocus_abyssPrivate(pending, restored);
  }

  private releaseSettledTaskDateFocus_abyssPrivate(
    pending: NonNullable<CenterPanel['pendingTaskDateFocus_abyssPrivate']>,
    restored?: boolean,
  ): void {
    if (
      this.pendingTaskDateFocus_abyssPrivate !== pending ||
      !pending.changed ||
      this.taskCardRenderGeneration_abyssPrivate <= pending.armedRenderGeneration
    ) {
      return;
    }
    const didRestore =
      restored ??
      this.focusTaskDateTrigger_abyssPrivate(
        pending.key,
        this.taskDateFocusRefs_abyssPrivate,
        () =>
          this.pendingTaskDateFocus_abyssPrivate === pending &&
          this.taskDateFocusContinuityKey_abyssPrivate === pending.key,
      );
    this.pendingTaskDateFocus_abyssPrivate = null;
    if (!didRestore && this.taskDateFocusContinuityKey_abyssPrivate === pending.key) {
      this.taskDateFocusContinuityKey_abyssPrivate = null;
    }
  }

  private clearTaskDateFocusContinuity_abyssPrivate(key: string): void {
    if (this.pendingTaskDateFocus_abyssPrivate?.key === key) {
      this.pendingTaskDateFocus_abyssPrivate = null;
    }
    if (this.taskDateFocusContinuityKey_abyssPrivate === key)
      this.taskDateFocusContinuityKey_abyssPrivate = null;
  }

  private abandonTaskDateFocus_abyssPrivate(): void {
    this.pendingTaskDateFocus_abyssPrivate = null;
    this.taskDateFocusContinuityKey_abyssPrivate = null;
    this.taskDateFocusRefs_abyssPrivate = [];
  }

  /**
   * The order selection and the keyboard work in: all logical rows in Lists and Tags, none in
   * Search or Calendar.
   */
  private listOrder_abyssPrivate(): TaskListRows<SurfaceTask> {
    return this.isTaskCollection_abyssPrivate()
      ? this.mountedRows_abyssPrivate.rows
      : NO_TASK_LIST_ROWS;
  }

  /** Focuses and scrolls to a listed card; a click in Search or a dashboard moves nothing. */
  private focusTaskKey_abyssPrivate(key: string): void {
    if (this.listOrder_abyssPrivate().indexOf(key) === -1) return;
    const card =
      this.taskSurface_abyssPrivate?.surface.reveal(key) ??
      this.mountedRows_abyssPrivate.element(key);
    if (card?.isConnected !== true) return;
    card.focus({ preventScroll: true });
    if (this.taskSurface_abyssPrivate === null) this.scrollTaskCardIntoView_abyssPrivate(card);
  }

  private scrollTaskCardIntoView_abyssPrivate(card: HTMLElement): void {
    const scrollHost = card as Partial<Pick<HTMLElement, 'scrollIntoView'>>;
    scrollHost.scrollIntoView?.({ block: 'nearest' });
  }

  private patchMountedSelection_abyssPrivate(): void {
    for (const [key, card] of this.mountedRows_abyssPrivate.cards()) {
      this.patchCardSelection_abyssPrivate(card, key, this.rowSelection_abyssPrivate.has(key));
    }
    this.updateTaskStackSelection_abyssPrivate();
  }

  private publishRowSelection_abyssPrivate(count: number, row: SurfaceTask | undefined): void {
    if (count > 1) this.state_abyssPrivate.selectTaskRows('ambiguous');
    else if (row === undefined) this.state_abyssPrivate.selectTaskRows(undefined);
    else if ('root' in row) this.state_abyssPrivate.selectTaskRows(row.target);
    else
      this.state_abyssPrivate.selectTaskRows(
        this.mountedProjection_abyssPrivate(row.key)?.target ?? row.address,
      );
  }

  private updateSelectionVisuals_abyssPrivate(explicit = false): void {
    this.menuIntent_abyssPrivate.abort();
    this.patchMountedSelection_abyssPrivate();
    const live =
      this.el.querySelector<HTMLElement>('.abyss-selection-live') ??
      this.el.createDiv({
        cls: 'abyss-selection-live abyss-sr-only',
        attr: { 'aria-live': 'polite', 'aria-atomic': 'true' },
      });
    const order = this.listOrder_abyssPrivate();
    const selected = this.rowSelection_abyssPrivate.selectedNodes(order);
    const count = selected.length;
    if (explicit) this.publishRowSelection_abyssPrivate(count, selected[0]?.task);
    else if (count === 0) this.state_abyssPrivate.clearTaskRows();
    if (count !== this.lastAnnouncedSelectionCount_abyssPrivate) {
      this.lastAnnouncedSelectionCount_abyssPrivate = count;
      live.textContent = uiText('valueValueSelected', {
        count,
        value2: countWord('task', count),
      });
    }
  }

  /**
   * One card's multi-selection look and its "Selected" description, patched in place; a windowed
   * renderer can run it on each card it mounts.
   */
  private patchCardSelection_abyssPrivate(
    card: HTMLElement,
    key: string,
    isSelected: boolean,
  ): void {
    const selectedStateId = `abyss-selected-state-${encodeURIComponent(key)}`;
    const selectedState = card.querySelector<HTMLElement>('.abyss-selected-state');
    card.classList.toggle('abyss-multi-selected', isSelected);

    if (isSelected) {
      const description = selectedState ?? card.createDiv({ cls: 'abyss-selected-state' });
      description.addClass('abyss-sr-only');
      description.id = selectedStateId;
      description.textContent = uiText('selected');
      const describedBy = (card.getAttribute('aria-describedby') ?? '')
        .split(/\s+/)
        .filter(Boolean);
      if (!describedBy.includes(selectedStateId)) {
        card.setAttribute('aria-describedby', [...describedBy, selectedStateId].join(' '));
      }
    } else {
      selectedState?.remove();
      const describedBy = (card.getAttribute('aria-describedby') ?? '')
        .split(/\s+/)
        .filter((id): boolean => Boolean(id) && id !== selectedStateId && id !== selectedState?.id);
      if (describedBy.length > 0) {
        card.setAttribute('aria-describedby', describedBy.join(' '));
      } else {
        card.removeAttribute('aria-describedby');
      }
    }
  }

  private openTaskDetails_abyssPrivate(task: TaskCommandSubject): void {
    const source = commandSource(task, this.queries_abyssPrivate);
    if (source === undefined) return;
    const path = taskSelectionRefPath(source.root, source.target);
    if (path !== undefined) this.state_abyssPrivate.set('taskStack', path);
  }

  private openStatusMenu_abyssPrivate(
    event: MouseEvent,
    task: TaskSelectionNode,
    completion: TaskOccurrenceCompletion = { kind: 'allowed' },
  ): void {
    this.clearTaskDatePicker_abyssPrivate();
    this.dismissRecurrenceEditor_abyssPrivate();
    this.listViewControls_abyssPrivate.closeViewStatePopover();
    if (completion.kind === 'continuation') {
      this.openTaskDetails_abyssPrivate(task);
      return;
    }
    const key = this.eventTaskCardKey_abyssPrivate(event.target);
    const releasePublication = this.statusPublication_abyssPrivate.menu(() => {
      handle.close();
    });
    const releasePin =
      key === undefined
        ? undefined
        : this.pinTaskInteraction_abyssPrivate(key, rootTaskRef(task), () => {
            handle.close();
          });
    const handle = showStatusMenuAt(event, {
      task,
      registry: this.statusRegistry_abyssPrivate,
      ...(this.taskSurface_abyssPrivate === null ? { owner: this.md_abyssPrivate } : {}),
      onClose: () => {
        releasePin?.();
        releasePublication();
      },
      onPickStatus: (symbol) => {
        runAsyncAction(
          this.statusPublication_abyssPrivate.run(task, (current) =>
            this.taskCommands_abyssPrivate.setTaskStatus(current, symbol, completion),
          ),
        );
      },
      onPickPriority: (priority) => {
        runAsyncAction(
          this.statusPublication_abyssPrivate.run(task, (current) =>
            this.taskCommands_abyssPrivate.setPriority(current, priority),
          ),
        );
      },
      interactionOwnership: this.interactionOwnership_abyssPrivate,
    });
  }

  private openRecurrenceEditor_abyssPrivate(anchor: HTMLElement, task: TaskCommandSubject): void {
    if (commandTarget(task) === undefined) return;
    const source = commandSource(task, this.queries_abyssPrivate);
    if (source === undefined) return;
    const { root } = source;
    this.dismissRecurrenceEditor_abyssPrivate();
    const lifecycle: { handle?: ReturnType<typeof mountAnchoredRecurrenceEditor> } = {};
    const cleanup = (): void => {
      lifecycle.handle?.dismiss();
    };
    const key = this.eventTaskCardKey_abyssPrivate(anchor);
    const releasePin =
      key === undefined
        ? undefined
        : this.pinTaskInteraction_abyssPrivate(key, root.ref, () => {
            const previous = this.renderingRecurrenceCleanup_abyssPrivate;
            this.renderingRecurrenceCleanup_abyssPrivate = true;
            try {
              lifecycle.handle?.destroy();
            } finally {
              this.renderingRecurrenceCleanup_abyssPrivate = previous;
            }
          });
    const handle = mountAnchoredRecurrenceEditor({
      recurrenceInput: this.recurrenceInput_abyssPrivate,
      anchor,
      source,
      policy: { removeScheduledDate: this.settings_abyssPrivate.recurrence.removeScheduledDate },
      ownershipConflict: hasOtherCalendarRecurrenceOwner(source),
      onSubmit: async (patch) => {
        const command = commandPatch(task, patch);
        if (this.tasks_abyssPrivate == null || command == null) {
          return Promise.resolve({
            type: 'io-error' as const,
            cause: 'application-unavailable',
            contentState: 'unchanged' as const,
          });
        }
        const record = this.armCardReturn_abyssPrivate(anchor, 'recurrence');
        if (record != null) {
          record.surface =
            anchor.ownerDocument.querySelector<HTMLElement>('.abyss-recurrence-popover') ??
            undefined;
          record.pending = true;
        }
        const result = await this.tasks_abyssPrivate.execute(command);
        if (record != null && this.cardReturn_abyssPrivate === record) {
          if (result.type === 'ok' && result.outcome.type === 'task')
            record.ref = result.outcome.task.ref;
          else this.clearCardReturn_abyssPrivate();
          record.pending = false;
          record.hidden = true;
          this.finishCardReturn_abyssPrivate();
        }
        return result;
      },
      onClose: () => {
        releasePin?.();
        if (this.recurrenceEditorCleanup_abyssPrivate === cleanup) {
          this.recurrenceEditorCleanup_abyssPrivate = null;
          if (
            !this.renderingRecurrenceCleanup_abyssPrivate &&
            this.cardReturn_abyssPrivate?.kind === 'recurrence'
          )
            this.clearCardReturn_abyssPrivate();
        }
      },
      interactionOwnership: this.interactionOwnership_abyssPrivate,
    });
    lifecycle.handle = handle;
    this.recurrenceEditorCleanup_abyssPrivate = cleanup;
  }

  private openForecastRecurrenceEditor_abyssPrivate(
    anchor: HTMLElement,
    source: CalendarTaskSource,
  ): void {
    this.dismissRecurrenceEditor_abyssPrivate();
    const lifecycle: { handle?: ReturnType<typeof mountAnchoredRecurrenceEditor> } = {};
    const cleanup = (): void => {
      lifecycle.handle?.dismiss();
    };
    const handle = mountAnchoredRecurrenceEditor({
      recurrenceInput: this.recurrenceInput_abyssPrivate,
      anchor,
      source,
      policy: { removeScheduledDate: this.settings_abyssPrivate.recurrence.removeScheduledDate },
      ownershipConflict: hasOtherCalendarRecurrenceOwner(source),
      onSubmit: (patch) => {
        if (this.tasks_abyssPrivate == null) {
          return Promise.resolve({
            type: 'io-error' as const,
            cause: 'application-unavailable',
            contentState: 'unchanged' as const,
          });
        }
        const command = calendarSourcePatchCommand(source, patch);
        if (command == null) {
          return Promise.resolve({
            type: 'io-error' as const,
            cause: 'unsupported-calendar-patch',
            contentState: 'unchanged' as const,
          });
        }
        return this.tasks_abyssPrivate.execute(command);
      },
      onClose: () => {
        if (this.recurrenceEditorCleanup_abyssPrivate === cleanup) {
          this.recurrenceEditorCleanup_abyssPrivate = null;
        }
      },
      interactionOwnership: this.interactionOwnership_abyssPrivate,
    });
    lifecycle.handle = handle;
    this.recurrenceEditorCleanup_abyssPrivate = cleanup;
  }

  private dismissRecurrenceEditor_abyssPrivate(): void {
    if (
      !this.renderingRecurrenceCleanup_abyssPrivate &&
      this.cardReturn_abyssPrivate?.kind === 'recurrence'
    )
      this.clearCardReturn_abyssPrivate();
    const cleanup = this.recurrenceEditorCleanup_abyssPrivate;
    this.recurrenceEditorCleanup_abyssPrivate = null;
    cleanup?.();
  }
}
