import { Modal, Notice, Scope, type App } from 'obsidian';
import type { ActiveTaskContext } from '../app/ActiveTaskContext';
import { AppState } from '../app/AppState';
import { createBrowserTaskScheduler } from '../browserTaskScheduler';
import { uiText } from '../languages/messages';
import { RightPanel, type RightPanelMutationLifecycle } from '../panels/RightPanel';
import type { ShowInTaskList } from '../panels/right/inspectorTypes';
import type { CalendarSettings } from '../settings/types';
import type { StatusRegistry } from '../status/StatusRegistry';
import type { TaskSearchApi } from '../tasks';
import {
  sameTaskNodeRef,
  type CommentTimeContextProvider,
  type RecurrenceInputParser,
  type TaskApplicationApi,
  type TaskIndexEvent,
  type TaskNodeRef,
  type TaskQueryApi,
  type TaskRef,
  type TaskResolution,
  type TaskSnapshot,
} from '../tasks';
import {
  createTaskDependencySearchProvider,
  type TaskDependencySearchProvider,
} from './TaskDependencySearchProvider';
import { isRealmHTMLElement } from './domRealm';
import { createControlName } from './guardedDomWrites';
import { noInteractionOwnership, type InteractionOwnershipPort } from './interactionOwnership';
import {
  isPlainSearchEscape,
  localSearchEditorOwnsEvent,
  localSearchEventIsOwned,
  localSearchKeyIsBlocked,
  localSearchSurfaceIsVisible,
} from './localSearchKeys';
import { presentTaskCommandResult } from './taskCommandResult';
import type { TaskContextAction } from './taskContextMenu';
import {
  isDirtyDraftBundle,
  type RightPanelDraftBundle,
  type TaskListDraftHandoff,
} from './taskDraftContinuity';
import { restoreTaskFocus } from './taskPresentationIdentity';
import {
  isCurrentTaskSelectionSnapshot,
  rebuildTaskSelection,
  renamedRootSelection,
  rootTaskRef,
  selectedRootResolution,
  taskNodeRef,
  taskSelectionPath,
  taskSelectionRefPath,
  type TaskSelectionNode,
} from './taskSelection';
import { deviceTrackedTimeContext, type TrackingSurface } from './timeTracking/TimeBadge';
import { TrackingTicker } from './timeTracking/TrackingTicker';
import { createTrackingActions } from './timeTracking/trackingActions';

interface TaskModalOptions {
  readonly activeTaskContext?: ActiveTaskContext | undefined;
  readonly aiContext?: TaskContextAction | undefined;
  readonly recurrenceInput?: RecurrenceInputParser | undefined;
  readonly onTaskListDraftHandoff?: TaskListDraftHandoff | undefined;
  readonly onShowInTaskList?: ShowInTaskList | undefined;
  readonly app: App;
  readonly statusRegistry: StatusRegistry;
  readonly settings?: CalendarSettings | undefined;
  readonly onSaveViewState?: (() => Promise<void>) | undefined;
  readonly queries?: TaskQueryApi | undefined;
  readonly tasks?: TaskApplicationApi | undefined;
  readonly search?: TaskSearchApi | undefined;
  readonly commentTimeContext?: CommentTimeContextProvider | undefined;
  readonly interactionOwnership?: InteractionOwnershipPort | undefined;
}

interface HierarchyContinuation {
  readonly state: AppState;
  readonly intent: number;
  readonly ref: TaskRef;
  readonly selection: readonly TaskSelectionNode[];
  deferredClose: boolean;
  draft: RightPanelDraftBundle | undefined;
}

/** Native Modal owns platform Back and the scope stack; the facade owns inspector disposal. */
class TaskModalHost extends Modal {
  constructor(
    app: App,
    private readonly dismissNested: () => boolean,
    private readonly closed: () => void,
  ) {
    super(app);
    this.shouldRestoreSelection = false;
    // Replace the default Escape binding with the inspector's nested-editor-aware route.
    this.scope = new Scope(app.scope);
    this.containerEl.addClass('abyss-modal-backdrop');
    this.modalEl.addClass('abyss-modal', 'abyss-scroll-root');
    createControlName(this.modalEl, this.modalEl).setText(uiText('taskDetails'));
    this.modalEl.setAttribute('role', 'dialog');
    this.modalEl.setAttribute('aria-modal', 'true');
  }

  override onHistoryBack(): void {
    if (!this.dismissNested()) this.close();
  }

  override onClose(): void {
    this.closed();
  }
}

export class TaskModal {
  private readonly activeTaskContext_abyssPrivate: ActiveTaskContext | undefined;
  private readonly app_abyssPrivate: App;
  private readonly recurrenceInput_abyssPrivate: RecurrenceInputParser | undefined;
  private readonly statusRegistry_abyssPrivate: StatusRegistry;
  private readonly settings_abyssPrivate: CalendarSettings | undefined;
  private readonly onSaveViewState_abyssPrivate: TaskModalOptions['onSaveViewState'];
  private readonly queries_abyssPrivate: TaskQueryApi | undefined;
  private readonly onTaskListDraftHandoff_abyssPrivate: TaskListDraftHandoff | undefined;
  private readonly aiContext_abyssPrivate: TaskContextAction | undefined;
  private readonly onShowInTaskList_abyssPrivate: ShowInTaskList | undefined;
  private readonly search_abyssPrivate: TaskSearchApi | undefined;
  private readonly tasks_abyssPrivate: TaskApplicationApi | undefined;
  private readonly commentTimeContext_abyssPrivate: CommentTimeContextProvider | undefined;
  private readonly interactionOwnership_abyssPrivate: InteractionOwnershipPort;
  private host_abyssPrivate: TaskModalHost | null = null;
  private backdropEl_abyssPrivate: HTMLElement | null = null;
  private modalEl_abyssPrivate: HTMLElement | null = null;
  private innerState_abyssPrivate: AppState | null = null;
  private innerPanel_abyssPrivate: RightPanel | null = null;
  private releaseScope_abyssPrivate: (() => void) | undefined;
  private closing_abyssPrivate = false;
  private keyHandler_abyssPrivate: ((e: KeyboardEvent) => void) | null = null;
  private opener_abyssPrivate: HTMLElement | null = null;
  private ownerDoc_abyssPrivate: Document | null = null;
  private queryUnsub_abyssPrivate: (() => void) | null = null;
  private selectionUnsub_abyssPrivate: (() => void) | null = null;
  private ownedWriteRef_abyssPrivate: TaskRef | undefined = undefined;
  private ownershipToken_abyssPrivate: { release(): void } | null = null;
  private timeTracking_abyssPrivate: TrackingSurface | undefined;
  private readonly hierarchyContinuations_abyssPrivate = new Map<object, HierarchyContinuation>();

  constructor(options: TaskModalOptions) {
    this.activeTaskContext_abyssPrivate = options.activeTaskContext;
    this.recurrenceInput_abyssPrivate = options.recurrenceInput;
    const {
      app,
      statusRegistry,
      settings,
      queries,
      tasks,
      commentTimeContext,
      interactionOwnership: ownership,
    } = options;
    this.app_abyssPrivate = app;
    this.statusRegistry_abyssPrivate = statusRegistry;
    this.settings_abyssPrivate = settings;
    this.onSaveViewState_abyssPrivate = options.onSaveViewState;
    this.queries_abyssPrivate = queries;
    this.tasks_abyssPrivate = tasks;
    this.aiContext_abyssPrivate = options.aiContext;
    this.search_abyssPrivate = options.search;
    this.onShowInTaskList_abyssPrivate = options.onShowInTaskList;
    this.onTaskListDraftHandoff_abyssPrivate = options.onTaskListDraftHandoff;
    this.commentTimeContext_abyssPrivate = commentTimeContext;
    this.interactionOwnership_abyssPrivate = ownership ?? noInteractionOwnership;
  }

  refreshTagAppearance(): void {
    this.innerPanel_abyssPrivate?.refreshTagAppearance();
  }

  open(task: TaskSnapshot, context?: string, initialTarget?: TaskNodeRef): void {
    const selection =
      initialTarget === undefined ? [task] : taskSelectionRefPath(task, initialTarget);
    if (selection === undefined) return;
    this.close();
    try {
      this.mount_abyssPrivate(selection, context);
    } catch (error) {
      this.close();
      throw error;
    }
  }

  private mount_abyssPrivate(selection: TaskSelectionNode[], context?: string): void {
    this.ownershipToken_abyssPrivate = this.interactionOwnership_abyssPrivate.acquire({
      blocksShortcuts: true,
    });
    // Capture the active document at open time so close() removes from the same document
    this.ownerDoc_abyssPrivate = activeDocument;
    const active = this.ownerDoc_abyssPrivate.activeElement;
    this.opener_abyssPrivate =
      isRealmHTMLElement(active) && active !== this.ownerDoc_abyssPrivate.body ? active : null;
    this.innerState_abyssPrivate = new AppState(this.activeTaskContext_abyssPrivate);
    this.innerState_abyssPrivate.set('taskStack', selection);
    const openingState = this.innerState_abyssPrivate;
    const offStack = openingState.on('taskStack', (stack) => {
      if (this.ownedWriteRef_abyssPrivate == null) return;
      const ref = stack[0] != null ? rootTaskRef(stack[0]) : undefined;
      if (ref == null || !this.sameRef_abyssPrivate(ref, this.ownedWriteRef_abyssPrivate))
        this.ownedWriteRef_abyssPrivate = undefined;
    });

    this.selectionUnsub_abyssPrivate = () => {
      offStack();
      openingState.releaseActiveTask();
    };

    const host = new TaskModalHost(
      this.app_abyssPrivate,
      (): boolean =>
        this.host_abyssPrivate === host &&
        this.innerPanel_abyssPrivate?.dismissNestedSurface() === true,
      () => {
        if (this.host_abyssPrivate !== host) return;
        this.host_abyssPrivate = null;
        this.closeFromUser_abyssPrivate();
      },
    );
    this.host_abyssPrivate = host;
    const backdrop = host.containerEl;
    this.backdropEl_abyssPrivate = backdrop;
    // Marks the document so hover-preview popovers can stack above the modal (see styles.css).
    this.ownerDoc_abyssPrivate.body.addClass('abyss-modal-open');

    const modal = host.modalEl;
    this.modalEl_abyssPrivate = modal;
    if (context !== undefined && context.length > 0) {
      host.contentEl.createDiv({ cls: 'abyss-forecast-source-context', text: context });
    }

    const panelEl = host.contentEl.createDiv({ cls: 'abyss-right abyss-modal-body' });
    const scope = host.scope;
    this.innerPanel_abyssPrivate = new RightPanel({
      recurrenceInput: this.recurrenceInput_abyssPrivate,
      aiContext: () => this.aiHandoff_abyssPrivate(openingState),
      localSearchScope: { parent: scope, keymap: this.app_abyssPrivate.keymap },
      state: this.innerState_abyssPrivate,
      app: this.app_abyssPrivate,
      statusRegistry: this.statusRegistry_abyssPrivate,
      settings: this.settings_abyssPrivate,
      onSaveViewState: this.onSaveViewState_abyssPrivate,
      tasks: this.tasks_abyssPrivate,
      search: this.search_abyssPrivate,
      onShowInTaskList: this.listHandoff_abyssPrivate(openingState),
      dependencySearch: this.createDependencySearch_abyssPrivate(),
      onMutationLifecycle: (event) => {
        if (this.innerState_abyssPrivate !== openingState) return;
        if (event.operation === 'hierarchy') this.trackHierarchy_abyssPrivate(event, openingState);
        else this.trackOwnWrite_abyssPrivate(event);
      },
      commentTimeContext: this.commentTimeContext_abyssPrivate,
      interactionOwnership: this.interactionOwnership_abyssPrivate,
      timeTracking: this.createTrackingSurface_abyssPrivate(),
    });
    this.innerPanel_abyssPrivate.mount(panelEl);
    // As in PanelView, RightPanel's synchronous history maintenance must run before
    // active-selection convergence consumes the pending owned-command evidence.
    this.queryUnsub_abyssPrivate =
      this.queries_abyssPrivate?.subscribe((event) => {
        this.onIndexEvent_abyssPrivate(event);
      }) ?? null;

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) this.closeFromUser_abyssPrivate();
    });

    host.open();
    this.bindScope_abyssPrivate(modal, scope);
  }

  // A session editor owns the original entry revision until the write succeeds or is cancelled.
  private canReleaseDrafts_abyssPrivate(destination?: {
    root: TaskSnapshot;
    path: readonly TaskSelectionNode[];
  }): boolean {
    const panel = this.innerPanel_abyssPrivate;
    if (panel === null || panel.hasUnsavedSessionNote()) return false;
    const drafts = panel.captureDraftHandoff();
    if (destination !== undefined && this.onTaskListDraftHandoff_abyssPrivate !== undefined)
      return this.onTaskListDraftHandoff_abyssPrivate(drafts, destination.root, destination.path);
    return !isDirtyDraftBundle(drafts.live) && drafts.detached.length === 0;
  }

  private aiHandoff_abyssPrivate(openingState: AppState): ReturnType<TaskContextAction> {
    const add = this.aiContext_abyssPrivate?.();
    if (add === undefined) return undefined;
    return (targets) => {
      if (this.innerState_abyssPrivate !== openingState) return;
      if (!this.canReleaseDrafts_abyssPrivate()) {
        new Notice(uiText('finishEditingBeforeOpeningAiContext'));
        return;
      }
      this.close();
      add(targets);
    };
  }

  private listHandoff_abyssPrivate(openingState: AppState): ShowInTaskList | undefined {
    const action = this.onShowInTaskList_abyssPrivate;
    if (action === undefined) return undefined;
    return (target, request) => {
      const current = (): boolean =>
        this.innerState_abyssPrivate === openingState &&
        !request.signal.aborted &&
        request.isCurrent();
      return action(target, {
        ...request,
        isCurrent: current,
        onCommitted: (root, path) => {
          if (current() && this.canReleaseDrafts_abyssPrivate({ root, path })) this.close();
        },
      });
    };
  }

  private bindScope_abyssPrivate(modal: HTMLElement, scope: Scope): void {
    if (this.modalEl_abyssPrivate !== modal || !localSearchSurfaceIsVisible(modal)) {
      this.close();
      return;
    }
    const doc = modal.ownerDocument;
    const route = (event: KeyboardEvent, origin: 'dom' | 'scope'): boolean => {
      if (
        this.modalEl_abyssPrivate !== modal ||
        modal.ownerDocument !== doc ||
        !modalEscapeIsEligible(event, modal, origin)
      )
        return false;
      event.preventDefault();
      event.stopImmediatePropagation();
      this.closeFromUser_abyssPrivate();
      return true;
    };
    const escape = scope.register([], 'Escape', (event) =>
      route(event, 'scope') ? false : undefined,
    );
    this.releaseScope_abyssPrivate = () => {
      scope.unregister(escape);
    };
    this.keyHandler_abyssPrivate = (event) => {
      route(event, 'dom');
    };
    doc.addEventListener('keydown', this.keyHandler_abyssPrivate);
  }

  private createDependencySearch_abyssPrivate(): TaskDependencySearchProvider | undefined {
    const search = this.search_abyssPrivate,
      tasks = this.tasks_abyssPrivate,
      owner = this.ownerDoc_abyssPrivate?.defaultView;
    return search === undefined || tasks === undefined || owner == null
      ? undefined
      : createTaskDependencySearchProvider(
          search,
          tasks.queries,
          createBrowserTaskScheduler(owner),
        );
  }

  /** The modal hosts its own inspector, so it owns the tick and the write boundary it runs on. */
  private createTrackingSurface_abyssPrivate(): TrackingSurface | undefined {
    const tasks = this.tasks_abyssPrivate;
    const ownerWindow = this.ownerDoc_abyssPrivate?.defaultView;
    if (tasks === undefined || ownerWindow == null) return undefined;
    const surface: TrackingSurface = {
      ticker: new TrackingTicker({
        queries: tasks.queries,
        now: () => Date.now(),
        win: ownerWindow,
      }),
      actions: createTrackingActions(tasks, presentTaskCommandResult),
      context: deviceTrackedTimeContext,
    };
    this.timeTracking_abyssPrivate = surface;
    return surface;
  }

  private closeFromUser_abyssPrivate(): void {
    const doc = this.ownerDoc_abyssPrivate;
    if (doc == null) {
      this.close();
      return;
    }
    const opener = this.opener_abyssPrivate;
    const active = doc.activeElement;
    const allowed =
      active === doc.body ||
      active === opener ||
      this.backdropEl_abyssPrivate?.contains(active) === true;
    this.close();
    if (allowed && opener?.isConnected === true && opener.ownerDocument === doc)
      restoreTaskFocus(opener, true);
  }

  close(): void {
    if (this.closing_abyssPrivate) return;
    this.closing_abyssPrivate = true;
    try {
      const host = this.host_abyssPrivate;
      this.host_abyssPrivate = null;
      this.closeContents_abyssPrivate();
      host?.close();
    } finally {
      this.closing_abyssPrivate = false;
    }
  }

  private closeContents_abyssPrivate(): void {
    this.hierarchyContinuations_abyssPrivate.clear();
    this.opener_abyssPrivate = null;
    const ownershipToken = this.ownershipToken_abyssPrivate;
    this.ownershipToken_abyssPrivate = null;
    ownershipToken?.release();
    if (this.keyHandler_abyssPrivate != null && this.ownerDoc_abyssPrivate != null) {
      this.ownerDoc_abyssPrivate.removeEventListener('keydown', this.keyHandler_abyssPrivate);
      this.keyHandler_abyssPrivate = null;
    }
    this.queryUnsub_abyssPrivate?.();
    this.queryUnsub_abyssPrivate = null;
    this.selectionUnsub_abyssPrivate?.();
    this.selectionUnsub_abyssPrivate = null;
    this.ownerDoc_abyssPrivate?.body.removeClass('abyss-modal-open');
    this.ownerDoc_abyssPrivate = null;
    this.innerPanel_abyssPrivate?.destroy();
    this.innerPanel_abyssPrivate = null;
    this.releaseParentScope_abyssPrivate();
    this.timeTracking_abyssPrivate?.ticker.destroy();
    this.timeTracking_abyssPrivate = undefined;
    this.innerState_abyssPrivate = null;
    this.ownedWriteRef_abyssPrivate = undefined;
    this.modalEl_abyssPrivate = null;
    this.backdropEl_abyssPrivate?.remove();
    this.backdropEl_abyssPrivate = null;
  }

  private releaseParentScope_abyssPrivate(): void {
    const releaseScope = this.releaseScope_abyssPrivate;
    this.releaseScope_abyssPrivate = undefined;
    releaseScope?.();
  }

  private trackHierarchy_abyssPrivate(event: RightPanelMutationLifecycle, state: AppState): void {
    if (event.phase === 'started') {
      this.hierarchyContinuations_abyssPrivate.set(event.token, {
        state,
        intent: state.taskSelectionIntentGeneration,
        ref: event.ref,
        selection: [...state.get('taskStack')],
        deferredClose: false,
        draft: undefined,
      });
      return;
    }
    const continuation = this.hierarchyContinuations_abyssPrivate.get(event.token);
    this.hierarchyContinuations_abyssPrivate.delete(event.token);
    if (continuation !== undefined) this.settleHierarchy_abyssPrivate(continuation);
  }

  private settleHierarchy_abyssPrivate(continuation: HierarchyContinuation): void {
    const state = continuation.state;
    if (
      !continuation.deferredClose ||
      this.innerState_abyssPrivate !== state ||
      this.modalEl_abyssPrivate === null ||
      state.get('taskStack').length > 0
    )
      return;
    const restored = this.exactHierarchyRestoration_abyssPrivate(continuation);
    if (restored !== undefined) {
      state.updateInspectorSelection(restored.selection);
      this.innerPanel_abyssPrivate?.restoreDraftState(continuation.draft, restored.root);
      return;
    }
    if (
      this.hierarchyContinuations_abyssPrivate.size === 0 &&
      !isDirtyDraftBundle(continuation.draft) &&
      this.canReleaseDrafts_abyssPrivate()
    )
      this.close();
  }

  private exactHierarchyRestoration_abyssPrivate(
    continuation: HierarchyContinuation,
  ): { root: TaskSnapshot; selection: TaskSelectionNode[] } | undefined {
    if (continuation.state.taskSelectionIntentGeneration !== continuation.intent) return undefined;
    const resolution = this.queries_abyssPrivate?.resolve(continuation.ref);
    if (
      resolution?.type !== 'exact' ||
      !this.sameRef_abyssPrivate(resolution.task.ref, continuation.ref)
    )
      return undefined;
    const selected = continuation.selection[continuation.selection.length - 1];
    if (selected === undefined) return undefined;
    const restored = taskSelectionPath(resolution.task, selected);
    if (
      restored?.length !== continuation.selection.length ||
      !restored.every((node, index) => {
        const prior = continuation.selection[index];
        return prior !== undefined && sameTaskNodeRef(taskNodeRef(node), taskNodeRef(prior));
      })
    )
      return undefined;
    return { root: resolution.task, selection: restored };
  }

  private deferHierarchyClose_abyssPrivate(
    stack: readonly TaskSelectionNode[],
    draft: RightPanelDraftBundle | undefined,
  ): boolean {
    const root = stack[0];
    if (root === undefined) return false;
    const continuations = [...this.hierarchyContinuations_abyssPrivate.values()].filter(
      (candidate) =>
        candidate.state === this.innerState_abyssPrivate &&
        this.sameRef_abyssPrivate(candidate.ref, rootTaskRef(root)),
    );
    for (const continuation of continuations) {
      continuation.deferredClose = true;
      continuation.draft = draft;
    }
    return continuations.length > 0;
  }

  private onIndexEvent_abyssPrivate(event: TaskIndexEvent): void {
    const stack = this.innerState_abyssPrivate?.get('taskStack');
    const root = stack?.[0];
    if (stack == null || root == null) return;
    const ref = rootTaskRef(root);
    if (this.queries_abyssPrivate == null || !this.affects_abyssPrivate(event, ref.filePath))
      return;
    if ('source' in root && this.applyRenamedRoot_abyssPrivate(event, root, stack)) return;
    const removalPending = this.innerState_abyssPrivate?.isTaskRemovalPending(ref) === true;
    this.applyResolution_abyssPrivate(
      selectedRootResolution(this.queries_abyssPrivate, ref, removalPending),
      stack,
    );
  }

  private applyRenamedRoot_abyssPrivate(
    event: TaskIndexEvent,
    root: TaskSnapshot,
    stack: TaskSelectionNode[],
  ): boolean {
    if (this.queries_abyssPrivate == null) return false;
    const renamed = renamedRootSelection(event, root, this.queries_abyssPrivate);
    if (renamed == null) return false;
    const draft = this.innerPanel_abyssPrivate?.captureDraftState();
    this.ownedWriteRef_abyssPrivate = undefined;
    this.innerState_abyssPrivate?.updateInspectorSelection(rebuildTaskSelection(renamed, stack));
    this.innerPanel_abyssPrivate?.restoreDraftState(draft, renamed);
    return true;
  }

  private affects_abyssPrivate(event: TaskIndexEvent, path: string): boolean {
    if (event.type === 'initialized') return true;
    if (event.type === 'changed') return event.files.includes(path);
    if (event.type === 'renamed') return event.oldPath === path || event.newPath === path;
    return event.path === path;
  }

  private applyResolution_abyssPrivate(
    resolution: TaskResolution,
    stack: TaskSelectionNode[],
  ): void {
    this.clearResolutionMessage_abyssPrivate();
    if (resolution.type === 'exact' || resolution.type === 'rebased') {
      this.applyResolvedTask_abyssPrivate(resolution, stack);
      return;
    }
    const draft = this.innerPanel_abyssPrivate?.captureDraftState();
    this.ownedWriteRef_abyssPrivate = undefined;
    if (resolution.type === 'visual') {
      this.innerState_abyssPrivate?.updateInspectorSelection([resolution.current]);
      this.innerPanel_abyssPrivate?.detachDraftState(draft);
      return;
    }
    this.detachUnavailableHierarchy_abyssPrivate(stack, draft);
  }

  private detachUnavailableHierarchy_abyssPrivate(
    stack: readonly TaskSelectionNode[],
    draft: RightPanelDraftBundle | undefined,
  ): void {
    const canClose = this.canReleaseDrafts_abyssPrivate();
    this.innerState_abyssPrivate?.clearReconciledTaskSelection();
    this.innerPanel_abyssPrivate?.detachDraftState(draft);
    if (this.deferHierarchyClose_abyssPrivate(stack, draft)) return;
    if (canClose) this.close();
  }

  private applyResolvedTask_abyssPrivate(
    resolution: Extract<TaskResolution, { type: 'exact' | 'rebased' }>,
    stack: TaskSelectionNode[],
  ): void {
    const current = resolution.type === 'exact' ? resolution.task : resolution.current;
    if (resolution.type === 'exact' && isCurrentTaskSelectionSnapshot(current, stack)) return;
    const consumedOwnedRef = this.consumedOwnedRef_abyssPrivate(resolution);
    const ownedSelection =
      consumedOwnedRef === undefined
        ? undefined
        : this.innerPanel_abyssPrivate?.selectionForOwnedTransition(
            consumedOwnedRef,
            current,
            stack,
          );
    const draft = this.captureResolvedDraft_abyssPrivate(consumedOwnedRef, current.ref);
    this.ownedWriteRef_abyssPrivate = undefined;
    this.innerState_abyssPrivate?.updateInspectorSelection(
      ownedSelection ??
        rebuildTaskSelection(current, stack, {
          preserveDependencyChanges:
            resolution.type === 'rebased' && resolution.evidence === 'authority-transition',
        }),
    );
    this.innerPanel_abyssPrivate?.restoreDraftState(draft, current);
  }

  private captureResolvedDraft_abyssPrivate(
    ownedRef: TaskRef | undefined,
    currentRef: TaskRef,
  ): RightPanelDraftBundle | undefined {
    return ownedRef === undefined
      ? this.innerPanel_abyssPrivate?.captureDraftState()
      : this.innerPanel_abyssPrivate?.captureDraftStateForOwnedTransition(ownedRef, currentRef);
  }

  private consumedOwnedRef_abyssPrivate(
    resolution: Extract<TaskResolution, { type: 'exact' | 'rebased' }>,
  ): TaskRef | undefined {
    if (resolution.type !== 'rebased' || resolution.evidence !== 'authority-transition') {
      return undefined;
    }
    const ownedWriteRef = this.ownedWriteRef_abyssPrivate;
    return ownedWriteRef != null &&
      this.sameRef_abyssPrivate(ownedWriteRef, resolution.previous.ref)
      ? ownedWriteRef
      : undefined;
  }

  private acknowledgeOwnWrite_abyssPrivate(taskOrRef?: TaskSelectionNode | TaskRef): void {
    const selected = this.innerState_abyssPrivate?.get('taskStack')[0];
    const selectedRef = selected != null ? rootTaskRef(selected) : undefined;
    let suppliedRef: TaskRef | undefined;
    if (taskOrRef != null)
      suppliedRef = 'revision' in taskOrRef ? taskOrRef : rootTaskRef(taskOrRef);
    if (
      suppliedRef != null &&
      (selectedRef == null || !this.sameRef_abyssPrivate(suppliedRef, selectedRef))
    )
      return;
    const acknowledged = suppliedRef ?? selectedRef;
    this.ownedWriteRef_abyssPrivate = acknowledged != null ? { ...acknowledged } : undefined;
  }

  private trackOwnWrite_abyssPrivate(event: {
    readonly phase: 'started' | 'settled';
    readonly ref: TaskRef;
  }): void {
    if (event.phase === 'started') {
      this.acknowledgeOwnWrite_abyssPrivate(event.ref);
      return;
    }
    if (
      this.ownedWriteRef_abyssPrivate != null &&
      this.sameRef_abyssPrivate(this.ownedWriteRef_abyssPrivate, event.ref)
    ) {
      this.ownedWriteRef_abyssPrivate = undefined;
    }
  }

  private sameRef_abyssPrivate(left: TaskRef, right: TaskRef): boolean {
    return (
      left.filePath === right.filePath &&
      left.line === right.line &&
      left.revision === right.revision
    );
  }

  private clearResolutionMessage_abyssPrivate(): void {
    this.modalEl_abyssPrivate?.querySelector('.abyss-task-selection-message')?.remove();
  }
}

function modalEscapeIsEligible(
  event: KeyboardEvent,
  modal: HTMLElement,
  origin: 'dom' | 'scope',
): boolean {
  if (
    !localSearchSurfaceIsVisible(modal) ||
    !isPlainSearchEscape(event) ||
    localSearchKeyIsBlocked(event)
  )
    return false;
  const doc = modal.ownerDocument;
  if (
    !localSearchEventIsOwned(event, modal, 'scope', true) &&
    !(origin === 'dom' && event.target === doc && modal.contains(doc.activeElement))
  )
    return false;
  return origin === 'dom' || !modalNestedEscapeOwner(event, doc);
}

function modalNestedEscapeOwner(event: KeyboardEvent, doc: Document): boolean {
  // Existing editor/popover DOM handlers get their cancellation before the modal fallback.
  const popover = (value: EventTarget | null): boolean =>
    typeof (value as Element | null)?.closest === 'function' &&
    (value as Element).closest(
      '.abyss-popover, .abyss-task-context-menu, .abyss-inspector-path',
    ) !== null;
  return (
    localSearchEditorOwnsEvent(event, doc) ||
    popover(doc.activeElement) ||
    event.composedPath().some(popover)
  );
}
