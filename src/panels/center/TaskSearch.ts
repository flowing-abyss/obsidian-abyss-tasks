import type { AppState, ListSelection } from '../../app/AppState';
import {
  BrowserTaskScheduleError,
  createBrowserTaskScheduler,
  type BrowserTaskScheduler,
} from '../../browserTaskScheduler';
import { displayLocale, uiText } from '../../languages/messages';
import { moment } from '../../obsidianMoment';
import type { CalendarSettings } from '../../settings/types';
import { collectTaskLinkValuesSteps, type TaskLinkResolver } from '../../task-lists/taskLinkValues';
import {
  organizeTaskSearch,
  type TaskSearchOrganization,
  type TaskSearchOrganizationInput,
} from '../../task-lists/taskSearchOrganization';
import {
  createSearchWordSegmenter,
  localDate,
  prepareSearchQuery,
  shiftLocalDate,
  taskSearchAddressKey,
  taskSearchContext,
  TaskSearchError,
  type TaskOrganizationRecord,
  type TaskReadProjectionApi,
  type TaskSearchAddress,
  type TaskSearchApi,
  type TaskSearchHit,
  type TaskSearchState,
  type TaskSearchTreeNode,
  type TaskSnapshot,
} from '../../tasks';
import type { LocalSearchFocusTarget } from '../../ui/localSearchKeys';
import { SearchStatus } from '../../ui/searchStatus';
import type { TaskRenderOutcome } from '../../ui/taskRenderScope';
import type { PanelNavigationActions } from '../../views/panelNavigation';
import {
  runTaskOrganization,
  TaskOrganizationFailure,
  type TaskOrganizationPhase,
} from '../task-list/runTaskOrganization';
import type { TaskSearchRowsIdentity } from '../task-list/TaskSearchRows';
import type { SearchViewState } from './SearchViewState';
import type { TaskCardHighlight, TaskCardSearchPresentation } from './TaskCardRenderer';
import { navigateTaskListTarget, resolveTaskListAddress } from './TaskListNavigation';
import type { TaskListInclusion, TaskRevealReceipt } from './TaskSearchReveal';

export interface TaskSearchRowOptions {
  readonly identity: TaskSearchRowsIdentity;
  readonly groupBy: string;
  readonly preserveAnchor: boolean;
  readonly isCurrent: () => boolean;
  readonly reportFailure: (error: unknown) => void;
  readonly onActivate?: ((address: TaskSearchAddress) => void) | undefined;
  readonly highlight?: TaskCardHighlight | undefined;
  readonly presentation?:
    | ((task: TaskSnapshot, address: TaskSearchAddress) => TaskCardSearchPresentation | undefined)
    | undefined;
}

interface TaskSearchHost {
  destination(task: TaskSnapshot): ListSelection;
  installReveal(receipt: TaskRevealReceipt): void;
  currentReveal(): TaskRevealReceipt | undefined;
  currentInclusion?(): TaskListInclusion | undefined;
  expireReveal(): void;
  revealTask(key: string, identity: TaskSearchRowsIdentity): Promise<void>;
  beginResults(): void;
  discardResults?(): void;
  renderRows(
    host: HTMLElement,
    organization: TaskSearchOrganization,
    options: TaskSearchRowOptions,
  ): Promise<TaskRenderOutcome>;
  completeResults(): void;
  clearSelection(): void;
  renderControls(host: HTMLElement): void;
}
export interface TaskSearchOptions {
  readonly selection?: () => ListSelection;
  readonly filterQuery?: () => string;
  readonly organizationScheduler?:
    ((owner: Window) => Pick<BrowserTaskScheduler, 'now' | 'yield'>) | undefined;
  readonly state: AppState;
  readonly search: TaskSearchApi | undefined;
  readonly reads: TaskReadProjectionApi | undefined;
  readonly settings: CalendarSettings;
  readonly view: () => SearchViewState;
  readonly resolveLink: TaskLinkResolver;
  readonly navigation: PanelNavigationActions;
  readonly host: TaskSearchHost;
}
type TaskSearchCursor = Awaited<ReturnType<TaskSearchApi['open']>>;
type TaskSearchBatch = Awaited<ReturnType<TaskSearchApi['read']>>;
type OrganizationIterator = ReturnType<
  ReturnType<TaskReadProjectionApi['organization']>[typeof Symbol.asyncIterator]
>;
interface SearchPreparation {
  readonly root: HTMLElement | null;
  readonly results: HTMLElement | null;
  readonly owner: Document['defaultView'] | undefined;
  readonly request: number;
  readonly signal: AbortSignal;
  generation: number | undefined;
  phase: TaskOrganizationPhase;
  secondaryCleanup: boolean;
}
interface SearchCollection {
  hits: TaskSearchHit[] | null;
  roots: TaskSearchAddress[];
  records: TaskOrganizationRecord[];
}
type CapturedOrganization = Omit<
  TaskSearchOrganizationInput,
  'generation' | 'records' | 'hits' | 'outgoingLinks' | 'observedTags'
>;
function validateBatch(batch: TaskSearchBatch, cursor: TaskSearchCursor, offset: number): void {
  const end = offset + batch.hits.length;
  const identity =
    batch.cursor.id === cursor.id &&
    batch.cursor.generation === cursor.generation &&
    batch.offset === offset;
  const progress = batch.done ? end === cursor.total : batch.hits.length > 0;
  if (!identity || !progress || batch.hits.length > 200 || end > cursor.total)
    throw new TaskOrganizationFailure('cursor', 'step');
}
function observedBackend(state: TaskSearchState | null): 'unknown' | 'inline' | 'worker' {
  if (state?.phase !== 'ready') return 'unknown';
  return state.compatibility ? 'inline' : 'worker';
}
class TaskRevealChanged extends Error {}

/** One mounted query owns collection, compact organization, one compact order and mounted render receipts. */
export class TaskSearch {
  private readonly segment_abyssPrivate = createSearchWordSegmenter();
  private readonly options_abyssPrivate: TaskSearchOptions;
  private root_abyssPrivate: HTMLElement | null = null;
  private owner_abyssPrivate: Window | null = null;
  private input_abyssPrivate: HTMLInputElement | null = null;
  private results_abyssPrivate: HTMLElement | null = null;
  private status_abyssPrivate: SearchStatus | null = null;
  private timer_abyssPrivate: { owner: Window; id: number } | null = null;
  private cancelFocus_abyssPrivate: (() => void) | null = null;
  private pending_abyssPrivate: AbortController | null = null;
  private activation_abyssPrivate: AbortController | null = null;
  private activationId_abyssPrivate = 0;
  private activationIntent_abyssPrivate = 0;
  private unsubscribeIntent_abyssPrivate: (() => void) | null = null;
  private unsubscribe_abyssPrivate: (() => void) | null = null;
  private observed_abyssPrivate: TaskSearchState | null = null;
  private generation_abyssPrivate: number | null = null;
  private request_abyssPrivate = 0;
  private query_abyssPrivate = '';
  private filter_abyssPrivate = false;
  private composing_abyssPrivate = false;
  private restart_abyssPrivate = false;
  private failedRenderRequest_abyssPrivate = -1;
  private organization_abyssPrivate: TaskSearchOrganization | undefined;
  private publicationHold_abyssPrivate: { accept: () => boolean; cancel: () => void } | undefined;
  private deferredState_abyssPrivate: TaskSearchState | undefined;
  constructor(options: TaskSearchOptions) {
    this.options_abyssPrivate = options;
  }
  private inclusion_abyssPrivate(): TaskListInclusion | undefined {
    const creation = this.options_abyssPrivate.host.currentInclusion?.();
    const navigation = this.options_abyssPrivate.host.currentReveal();
    return (
      creation ??
      (navigation === undefined
        ? undefined
        : { id: navigation.id, kind: 'navigation', address: navigation.address })
    );
  }
  refresh(reason: 'view' | 'source' | 'projects' | 'links' = 'view'): boolean {
    if (!this.live_abyssPrivate()) return false;
    if (reason === 'projects') this.cancelActivation_abyssPrivate();
    if (reason === 'source' || reason === 'projects') return true;
    if (reason === 'links') {
      const view = this.options_abyssPrivate.view();
      if (
        view.list.groupBy !== 'outgoing-link' &&
        (view.relevance || view.list.sortBy.field !== 'outgoing-link')
      )
        return true;
    }
    this.refreshQuery_abyssPrivate();
    return true;
  }
  private refreshQuery_abyssPrivate(): void {
    const query = this.currentQuery_abyssPrivate();
    // The pending request captures the latest view when it starts. A view/source notification
    // during typing must neither shorten nor restart the query's debounce window.
    if (query === this.query_abyssPrivate && this.timer_abyssPrivate !== null) return;
    this.schedule_abyssPrivate(query, query === this.query_abyssPrivate ? 0 : 60);
  }
  refreshFilter(root: HTMLElement, results: HTMLElement): boolean {
    if (
      !this.filter_abyssPrivate ||
      this.root_abyssPrivate !== root ||
      this.results_abyssPrivate !== results
    )
      return false;
    return this.refresh();
  }
  render(root: HTMLElement): void {
    this.clear();
    this.root_abyssPrivate = root;
    this.filter_abyssPrivate = false;
    const header = root.createDiv({ cls: 'abyss-center-header' });
    header.createEl('h2', { cls: 'abyss-center-title', text: uiText('search') });
    const controls = header.createDiv({ cls: 'abyss-center-controls' });
    this.options_abyssPrivate.host.renderControls(controls);
    const input = header.createEl('input', {
      cls: 'abyss-center-search abyss-search-global',
      attr: {
        type: 'text',
        placeholder: uiText('searchAllTasks'),
        'aria-label': uiText('searchAllTasksLabel'),
      },
    });
    input.value = this.options_abyssPrivate.state.get('searchQuery');
    this.input_abyssPrivate = input;
    input.addEventListener('focus', () => {
      if (this.input_abyssPrivate !== input) return;
      this.cancelFocus_abyssPrivate?.();
      this.cancelFocus_abyssPrivate = null;
    });
    input.addEventListener('compositionstart', () => {
      this.composing_abyssPrivate = true;
      if (this.root_abyssPrivate?.dataset['searchPhase'] === 'pending')
        this.cancelPending_abyssPrivate();
    });
    input.addEventListener('compositionend', () => {
      this.composing_abyssPrivate = false;
      this.options_abyssPrivate.state.set('searchQuery', input.value);
      this.queryChanged(input.value);
    });
    input.addEventListener('input', () => {
      if (!this.composing_abyssPrivate)
        this.options_abyssPrivate.state.set('searchQuery', input.value);
    });
    this.results_abyssPrivate = root.createDiv({ cls: 'abyss-center-scroll' });
    this.attach_abyssPrivate(root);
    this.schedule_abyssPrivate(input.value, 0);
    const owner = root.ownerDocument.defaultView;
    if (owner !== null) {
      const timer = owner.setTimeout(() => {
        this.cancelFocus_abyssPrivate = null;
        if (
          this.owner_abyssPrivate === owner &&
          this.input_abyssPrivate === input &&
          input.isConnected
        )
          input.focus();
      }, 0);
      this.cancelFocus_abyssPrivate = () => {
        owner.clearTimeout(timer);
      };
    }
  }
  localSearchTarget(): LocalSearchFocusTarget | undefined {
    if (
      this.root_abyssPrivate?.isConnected !== true ||
      this.input_abyssPrivate?.isConnected !== true
    )
      return undefined;
    return { input: this.input_abyssPrivate, owner: this.root_abyssPrivate };
  }
  renderFilter(root: HTMLElement, results: HTMLElement, query: string): void {
    this.clear();
    this.root_abyssPrivate = root;
    this.results_abyssPrivate = results;
    this.filter_abyssPrivate = true;
    this.attach_abyssPrivate(root);
    this.schedule_abyssPrivate(query, query.trim() === '' ? 0 : 60);
  }
  private attach_abyssPrivate(root: HTMLElement): void {
    this.owner_abyssPrivate = root.ownerDocument.defaultView;
    this.status_abyssPrivate = new SearchStatus(root, root, (message) => {
      this.options_abyssPrivate.host.beginResults();
      this.options_abyssPrivate.host.discardResults?.();
      this.organization_abyssPrivate = undefined;
      this.results_abyssPrivate?.empty();
      this.results_abyssPrivate?.toggleClass('abyss-search-empty', true);
      this.results_abyssPrivate?.createDiv({ cls: 'abyss-center-empty', text: message });
    });
    const search = this.options_abyssPrivate.search;
    if (search !== undefined) {
      this.unsubscribeIntent_abyssPrivate = this.options_abyssPrivate.state.onCommit(() => {
        if (
          this.activation_abyssPrivate !== null &&
          this.activationIntent_abyssPrivate !==
            this.options_abyssPrivate.state.taskActivationGeneration
        )
          this.cancelActivation_abyssPrivate();
      });
      this.unsubscribe_abyssPrivate = search.subscribe((state) => {
        this.changed_abyssPrivate(state);
      });
    }
  }
  private changed_abyssPrivate(state: TaskSearchState): void {
    if (this.deferPublication_abyssPrivate(state)) return;
    this.acceptPublication_abyssPrivate(state);
  }
  private acceptPublication_abyssPrivate(state: TaskSearchState): void {
    this.observed_abyssPrivate = state;
    this.markChangedActivation_abyssPrivate(state);
    if (this.invalidates_abyssPrivate(state)) {
      this.cancelPending_abyssPrivate();
      this.generation_abyssPrivate = null;
      this.restart_abyssPrivate = true;
      this.status_abyssPrivate?.pending(++this.request_abyssPrivate, this.query_abyssPrivate);
    }
    if (
      (state.phase === 'failed' || state.phase === 'disposed') &&
      (this.filter_abyssPrivate ||
        this.currentQuery_abyssPrivate().trim() !== '' ||
        this.inclusion_abyssPrivate() !== undefined)
    ) {
      this.cancelPending_abyssPrivate();
      this.handleFailure_abyssPrivate(
        this.request_abyssPrivate,
        new TaskSearchError('unavailable', 'Task results unavailable'),
      );
    } else if (state.phase === 'ready' && this.restart_abyssPrivate) {
      this.restart_abyssPrivate = false;
      this.schedule_abyssPrivate(this.currentQuery_abyssPrivate(), 0);
    }
  }
  private markChangedActivation_abyssPrivate(state: TaskSearchState): void {
    if (this.activation_abyssPrivate !== null && this.invalidates_abyssPrivate(state))
      this.status_abyssPrivate?.announceChanged(this.request_abyssPrivate);
  }
  private deferPublication_abyssPrivate(state: TaskSearchState): boolean {
    const hold = this.publicationHold_abyssPrivate;
    if (hold === undefined) return false;
    if (
      this.live_abyssPrivate() &&
      state.phase !== 'failed' &&
      state.phase !== 'disposed' &&
      state.semanticsRevision === this.observed_abyssPrivate?.semanticsRevision &&
      hold.accept()
    ) {
      this.deferredState_abyssPrivate = state;
      return true;
    }
    this.endPublicationHold_abyssPrivate();
    return false;
  }
  private invalidates_abyssPrivate(state: TaskSearchState): boolean {
    return (
      this.generation_abyssPrivate !== null &&
      (state.generation !== this.generation_abyssPrivate ||
        state.phase === 'recovering' ||
        state.phase === 'failed' ||
        state.phase === 'disposed')
    );
  }
  queryChanged(query: string): void {
    if (!this.live_abyssPrivate() || this.filter_abyssPrivate || this.composing_abyssPrivate)
      return;
    if (this.input_abyssPrivate !== null) this.input_abyssPrivate.value = query;
    this.schedule_abyssPrivate(query);
  }
  onWindowMigrated(): void {
    const owner = this.root_abyssPrivate?.ownerDocument.defaultView ?? null;
    if (owner === this.owner_abyssPrivate) return;
    this.endPublicationHold_abyssPrivate();
    this.cancelPending_abyssPrivate();
    this.cancelFocus_abyssPrivate?.();
    this.cancelFocus_abyssPrivate = null;
    this.owner_abyssPrivate = owner;
    if (!this.live_abyssPrivate()) return;
    const organization = this.organization_abyssPrivate;
    if (organization !== undefined && this.canRebindOrganization_abyssPrivate(organization)) {
      const controller = new AbortController();
      const request = this.request_abyssPrivate;
      this.pending_abyssPrivate = controller;
      void this.publishRows_abyssPrivate(organization, request, controller, false).catch(
        (error: unknown) => {
          this.handleFailure_abyssPrivate(request, error);
        },
      );
    } else this.schedule_abyssPrivate(this.currentQuery_abyssPrivate(), 0);
  }
  private canRebindOrganization_abyssPrivate(organization: TaskSearchOrganization): boolean {
    return (
      this.root_abyssPrivate?.dataset['searchPhase'] === 'complete' &&
      this.observed_abyssPrivate?.phase === 'ready' &&
      this.observed_abyssPrivate.generation === organization.generation
    );
  }
  private currentQuery_abyssPrivate(): string {
    if (!this.filter_abyssPrivate) return this.options_abyssPrivate.state.get('searchQuery');
    return (
      this.options_abyssPrivate.filterQuery?.() ??
      this.options_abyssPrivate.state.get('centerFilter')
    );
  }
  private selection_abyssPrivate(): ListSelection {
    return (
      this.options_abyssPrivate.selection?.() ?? this.options_abyssPrivate.state.get('selectedList')
    );
  }
  private live_abyssPrivate(): boolean {
    return (
      this.root_abyssPrivate?.isConnected === true &&
      this.results_abyssPrivate?.isConnected === true &&
      this.root_abyssPrivate.ownerDocument.defaultView === this.owner_abyssPrivate
    );
  }
  private cancelActivation_abyssPrivate(): void {
    this.activation_abyssPrivate?.abort();
    this.activation_abyssPrivate = null;
  }
  private cancelPending_abyssPrivate(): void {
    if (this.timer_abyssPrivate !== null)
      this.timer_abyssPrivate.owner.clearTimeout(this.timer_abyssPrivate.id);
    this.timer_abyssPrivate = null;
    this.cancelActivation_abyssPrivate();
    this.pending_abyssPrivate?.abort();
    this.pending_abyssPrivate = null;
  }
  private schedule_abyssPrivate(query: string, delay = 60): void {
    this.endPublicationHold_abyssPrivate();
    this.cancelPending_abyssPrivate();
    const changedQuery = this.query_abyssPrivate !== query;
    this.query_abyssPrivate = query;
    this.restart_abyssPrivate = false;
    this.generation_abyssPrivate = null;
    const request = ++this.request_abyssPrivate;
    if (changedQuery) {
      this.organization_abyssPrivate = undefined;
      this.options_abyssPrivate.host.clearSelection();
    }
    this.status_abyssPrivate?.pending(request, query);
    if (
      !this.filter_abyssPrivate &&
      query.trim().length === 0 &&
      this.inclusion_abyssPrivate() === undefined
    ) {
      this.empty_abyssPrivate(request);
      return;
    }
    const owner = this.owner_abyssPrivate;
    if (owner === null) return;
    const id = owner.setTimeout(() => {
      this.timer_abyssPrivate = null;
      if (request !== this.request_abyssPrivate || !this.live_abyssPrivate()) return;
      void this.run_abyssPrivate(request, query).catch((error: unknown) => {
        this.handleFailure_abyssPrivate(request, error);
      });
    }, delay);
    this.timer_abyssPrivate = { owner, id };
  }
  private empty_abyssPrivate(request: number): void {
    this.organization_abyssPrivate = undefined;
    this.options_abyssPrivate.host.beginResults();
    const results = this.results_abyssPrivate;
    if (results === null) return;
    this.options_abyssPrivate.host.discardResults?.();
    results.empty();
    results.toggleClass('abyss-search-empty', true);
    results.createDiv({ cls: 'abyss-center-empty', text: uiText('typeToSearchTasks') });
    this.root_abyssPrivate?.setAttribute('data-search-logical-results', '0');
    this.status_abyssPrivate?.complete(request, this.observed_abyssPrivate?.generation ?? 0);
    this.options_abyssPrivate.host.completeResults();
  }
  private async run_abyssPrivate(request: number, query: string): Promise<void> {
    const controller = new AbortController();
    this.pending_abyssPrivate = controller;
    try {
      const organization = await this.collectOrganization_abyssPrivate(query, controller.signal);
      if (!this.canPublish_abyssPrivate(request, organization.generation, controller.signal))
        return;
      await this.publishRows_abyssPrivate(organization, request, controller);
    } catch (error) {
      this.handleFailure_abyssPrivate(request, error);
    }
  }
  private handleFailure_abyssPrivate(request: number, error: unknown): void {
    if (request !== this.request_abyssPrivate || !this.live_abyssPrivate()) return;
    if (error instanceof TaskRevealChanged) {
      this.endChangedReveal_abyssPrivate();
      return;
    }
    if (error instanceof TaskSearchError && (error.code === 'aborted' || error.code === 'stale')) {
      this.restart_abyssPrivate = true;
      if (this.observed_abyssPrivate?.phase === 'ready') {
        this.restart_abyssPrivate = false;
        this.schedule_abyssPrivate(this.currentQuery_abyssPrivate(), 0);
      }
      return;
    }
    this.failResults_abyssPrivate(request, error);
  }
  private failResults_abyssPrivate(request: number, error: unknown): void {
    this.options_abyssPrivate.host.clearSelection();
    this.options_abyssPrivate.host.discardResults?.();
    this.root_abyssPrivate?.removeAttribute('data-search-logical-results');
    this.status_abyssPrivate?.fail(request, error);
  }
  private endChangedReveal_abyssPrivate(): void {
    this.options_abyssPrivate.host.expireReveal();
  }
  private joinPreparation_abyssPrivate(current: SearchPreparation, generation: number): void {
    current.generation = generation;
  }
  private cleanupFailed_abyssPrivate(current: SearchPreparation): void {
    current.secondaryCleanup = true;
  }
  private organizationPhase_abyssPrivate(current: SearchPreparation): void {
    current.phase = 'organization';
  }
  private preparationInvalidation_abyssPrivate(
    current: SearchPreparation,
  ): TaskSearchError | undefined {
    if (
      current.signal.aborted ||
      current.request !== this.request_abyssPrivate ||
      !this.samePreparationOwner_abyssPrivate(current)
    )
      return new TaskSearchError('aborted', 'Search cancelled');
    if (current.generation === undefined) return undefined;
    const observed = this.observed_abyssPrivate;
    if (
      observed?.generation !== current.generation ||
      observed.phase === 'recovering' ||
      observed.phase === 'failed' ||
      observed.phase === 'disposed'
    )
      return new TaskSearchError('stale', 'Task generation changed');
    return undefined;
  }
  private samePreparationOwner_abyssPrivate(current: SearchPreparation): boolean {
    return (
      current.root === this.root_abyssPrivate &&
      current.results === this.results_abyssPrivate &&
      current.owner != null &&
      current.root?.ownerDocument.defaultView === current.owner &&
      this.live_abyssPrivate()
    );
  }
  private assertPreparation_abyssPrivate(current: SearchPreparation): void {
    const error = this.preparationInvalidation_abyssPrivate(current);
    if (error !== undefined) throw error;
  }
  private organizationScope_abyssPrivate(): 'nodes' | 'roots' {
    const selection = this.selection_abyssPrivate();
    return this.filter_abyssPrivate &&
      !(typeof selection === 'object' && selection.type === 'project')
      ? 'nodes'
      : 'roots';
  }
  private captureOrganization_abyssPrivate(): CapturedOrganization {
    const { settings } = this.options_abyssPrivate;
    const captured = structuredClone({
      scope: this.organizationScope_abyssPrivate(),
      selection: this.filter_abyssPrivate ? this.selection_abyssPrivate() : null,
      view: this.options_abyssPrivate.view(),
      settings: {
        inbox: settings.inbox,
        taskStatuses: settings.taskStatuses,
        tagGroups: settings.tagGroups,
        archivedTags: settings.archivedTags,
        archivedTagPrefixes: settings.archivedTagPrefixes,
      },
    });
    const locale = displayLocale(moment.locale());
    const today = localDate(moment().format('YYYY-MM-DD'));
    const tomorrow = shiftLocalDate(today, 1);
    return {
      ...captured,
      today,
      nowMs: Date.now(),
      formatDate: (date) =>
        `${date === tomorrow ? uiText('tomorrowLabel') : ''}${moment(date, 'YYYY-MM-DD').locale(locale).format('ddd, LL')}`,
    };
  }
  private organizationScheduler_abyssPrivate(
    current: SearchPreparation,
  ): Pick<BrowserTaskScheduler, 'now' | 'yield'> {
    if (current.owner == null) throw new TaskSearchError('aborted', 'Search cancelled');
    try {
      return (this.options_abyssPrivate.organizationScheduler ?? createBrowserTaskScheduler)(
        current.owner,
      );
    } catch {
      throw new TaskOrganizationFailure('scheduler', 'construction');
    }
  }
  private async handoff_abyssPrivate(
    current: SearchPreparation,
    scheduler: Pick<BrowserTaskScheduler, 'yield'>,
    signal: AbortSignal,
  ): Promise<void> {
    this.assertPreparation_abyssPrivate(current);
    try {
      await scheduler.yield(signal);
    } catch (error) {
      if (error instanceof BrowserTaskScheduleError)
        throw new TaskOrganizationFailure('scheduler', error.kind, error.cleanupFailed);
      throw new TaskOrganizationFailure('scheduler', 'rejection');
    }
    this.assertPreparation_abyssPrivate(current);
  }
  private async readCursor_abyssPrivate(
    cursor: TaskSearchCursor,
    current: SearchPreparation,
    collection: SearchCollection,
    handoff: () => Promise<void>,
  ): Promise<void> {
    const search = this.options_abyssPrivate.search;
    if (search === undefined) throw new TaskSearchError('unavailable', 'Search capability missing');
    this.assertPreparation_abyssPrivate(current);
    if (this.observed_abyssPrivate?.phase !== 'ready')
      throw new TaskSearchError('stale', 'Task generation changed');
    this.generation_abyssPrivate = cursor.generation;
    await handoff();
    let offset = 0;
    for (;;) {
      this.assertPreparation_abyssPrivate(current);
      let done: boolean;
      {
        const batch = await search.read(cursor, offset, 200, current.signal);
        this.assertPreparation_abyssPrivate(current);
        validateBatch(batch, cursor, offset);
        for (const hit of batch.hits) {
          this.assertPreparation_abyssPrivate(current);
          collection.hits?.push(hit);
          collection.roots.push({ ...hit.address, childLines: [] });
        }
        offset += batch.hits.length;
        done = batch.done;
      }
      await handoff();
      if (done) return;
    }
  }
  private async drainCursor_abyssPrivate(
    query: string,
    current: SearchPreparation,
    collection: SearchCollection,
    handoff: () => Promise<void>,
  ): Promise<number> {
    const search = this.options_abyssPrivate.search;
    if (search === undefined) throw new TaskSearchError('unavailable', 'Search capability missing');
    const kind = this.organizationScope_abyssPrivate();
    const cursor = await search.open(
      kind === 'nodes' ? { kind, matchScope: 'subtree', query } : { kind, query },
      current.signal,
    );
    this.joinPreparation_abyssPrivate(current, cursor.generation);
    let failed = false,
      failure: unknown;
    try {
      await this.readCursor_abyssPrivate(cursor, current, collection, handoff);
    } catch (error) {
      failed = true;
      failure = error;
    } finally {
      try {
        search.release(cursor);
      } catch {
        this.cleanupFailed_abyssPrivate(current);
        if (!failed) {
          failed = true;
          failure = new TaskOrganizationFailure('cleanup', 'cleanup', true);
        }
      }
    }
    if (failed) throw failure;
    return cursor.generation;
  }
  private async collectCursor_abyssPrivate(
    query: string,
    current: SearchPreparation,
    collection: SearchCollection,
    handoff: () => Promise<void>,
  ): Promise<number> {
    current.phase = 'cursor';
    try {
      return await this.drainCursor_abyssPrivate(query, current, collection, handoff);
    } catch (error) {
      if (!(error instanceof TaskSearchError) || error.code !== 'cursor-expired') throw error;
      this.assertPreparation_abyssPrivate(current);
      collection.hits = [];
      collection.roots = [];
      current.generation = undefined;
      return this.drainCursor_abyssPrivate(query, current, collection, handoff);
    }
  }
  private projectScope_abyssPrivate(selection: ListSelection): { filePath?: string } {
    return this.filter_abyssPrivate && typeof selection === 'object' && selection.type === 'project'
      ? { filePath: selection.path }
      : {};
  }
  private projectionRequest_abyssPrivate(
    generation: number,
    collection: SearchCollection,
  ): Parameters<TaskReadProjectionApi['organization']>[0] {
    const inclusion = this.inclusion_abyssPrivate();
    const selection = this.selection_abyssPrivate();
    const request: Parameters<TaskReadProjectionApi['organization']>[0] = {
      expectedGeneration: generation,
      ...((this.options_abyssPrivate.view().list.dependencyFilter ?? 'all') !== 'all' && {
        includeBlocking: true,
      }),
      // Membership keeps its captured root scope; only the exact reveal may admit a child.
      scope:
        (inclusion?.address.childLines.length ?? 0) > 0
          ? 'nodes'
          : this.organizationScope_abyssPrivate(),
      ...this.projectScope_abyssPrivate(selection),
    };
    return inclusion?.kind === 'navigation' || collection.hits === null
      ? request
      : {
          ...request,
          roots:
            inclusion === undefined ? collection.roots : [...collection.roots, inclusion.address],
        };
  }
  private async collectProjection_abyssPrivate(
    generation: number,
    current: SearchPreparation,
    collection: SearchCollection,
    handoff: () => Promise<void>,
  ): Promise<void> {
    current.phase = 'projection';
    const reads = this.options_abyssPrivate.reads;
    if (reads === undefined) throw new TaskSearchError('unavailable', 'Search capability missing');
    const batches = reads.organization(
      this.projectionRequest_abyssPrivate(generation, collection),
      current.signal,
    );
    const iterator = batches[Symbol.asyncIterator]();
    let complete = false,
      failed = false,
      failure: unknown;
    try {
      await this.readProjection_abyssPrivate(iterator, current, collection, handoff);
      complete = true;
    } catch (error) {
      failed = true;
      failure = error;
    } finally {
      if (!complete)
        try {
          await iterator.return?.();
        } catch {
          this.cleanupFailed_abyssPrivate(current);
          if (!failed) {
            failed = true;
            failure = new TaskOrganizationFailure('cleanup', 'cleanup', true);
          }
        }
    }
    if (failed) throw failure;
  }
  private async readProjection_abyssPrivate(
    iterator: OrganizationIterator,
    current: SearchPreparation,
    collection: SearchCollection,
    handoff: () => Promise<void>,
  ): Promise<void> {
    for (;;) {
      this.assertPreparation_abyssPrivate(current);
      const next = await iterator.next();
      this.assertPreparation_abyssPrivate(current);
      if (next.done === true) return;
      const batch = next.value;
      if (batch.generation !== current.generation)
        throw new TaskSearchError('stale', 'Task generation changed');
      if (batch.items.length > 200) throw new TaskOrganizationFailure('projection', 'step');
      for (const record of batch.items) {
        this.assertPreparation_abyssPrivate(current);
        collection.records.push(record);
      }
      await handoff();
    }
  }
  private normalizePreparationFailure_abyssPrivate(
    current: SearchPreparation,
    error: unknown,
  ): TaskSearchError | TaskRevealChanged {
    const invalid = this.preparationInvalidation_abyssPrivate(current);
    if (invalid !== undefined) return invalid;
    if (error instanceof TaskRevealChanged) return error;
    if (
      error instanceof TaskSearchError &&
      ['invalid-query', 'cursor-expired', 'unavailable', 'stale'].includes(error.code)
    )
      return error;
    const failure =
      error instanceof TaskOrganizationFailure
        ? error
        : new TaskOrganizationFailure(current.phase, 'step');
    console.error('[abyss-tasks] task organization failed', {
      phase: failure.phase,
      category: failure.kind,
      request: current.request,
      generation: current.generation,
      backend: observedBackend(this.observed_abyssPrivate),
      cleanupFailed: current.secondaryCleanup || failure.cleanupFailed,
    });
    return new TaskSearchError('unavailable', 'Task organization failed');
  }
  private revealInput_abyssPrivate(
    collection: SearchCollection,
  ): Pick<TaskSearchOrganizationInput, 'hits' | 'reveal' | 'revealKind' | 'revealReceiptId'> {
    const receipt = this.inclusion_abyssPrivate();
    return {
      hits: collection.hits,
      reveal: receipt?.address,
      revealKind: receipt?.kind,
      revealReceiptId: receipt === undefined ? undefined : String(receipt.id),
    };
  }
  private organizationRevision_abyssPrivate(
    current: SearchPreparation,
    captured: CapturedOrganization,
  ): string {
    return JSON.stringify([
      current.request,
      current.generation,
      this.observed_abyssPrivate?.semanticsRevision,
      captured.selection,
      captured.view,
      captured.today,
      displayLocale(moment.locale()),
      this.query_abyssPrivate,
    ]);
  }
  private async organizeCollected_abyssPrivate(
    current: SearchPreparation,
    collection: SearchCollection,
    captured: CapturedOrganization,
    scheduler: Pick<BrowserTaskScheduler, 'now' | 'yield'>,
  ): Promise<TaskSearchOrganization> {
    const generation = current.generation;
    if (generation === undefined) throw new TaskOrganizationFailure('organization', 'step');
    const execution = {
      signal: current.signal,
      scheduler,
      assertCurrent: (): void => {
        this.assertPreparation_abyssPrivate(current);
      },
      budget: { targetMs: 4, maxSteps: 8192, clockCheckEvery: 32 },
    };
    current.phase = 'outgoing-links';
    const needsOutgoing =
      captured.view.list.groupBy === 'outgoing-link' ||
      (!captured.view.relevance && captured.view.list.sortBy.field === 'outgoing-link');
    const outgoingLinks = needsOutgoing
      ? await runTaskOrganization(
          collectTaskLinkValuesSteps(collection.records, this.options_abyssPrivate.resolveLink),
          { ...execution, phase: 'outgoing-links' },
        )
      : new Map();
    this.organizationPhase_abyssPrivate(current);
    this.assertPreparation_abyssPrivate(current);
    const selection = captured.selection;
    const observedTags =
      selection !== null && typeof selection === 'object' && selection.type === 'group'
        ? this.options_abyssPrivate.reads?.observedTags()
        : undefined;
    this.assertPreparation_abyssPrivate(current);
    const organization = await runTaskOrganization(
      organizeTaskSearch({
        ...captured,
        revision: this.organizationRevision_abyssPrivate(current, captured),
        ...(observedTags === undefined ? {} : { observedTags }),
        generation,
        records: collection.records,
        ...this.revealInput_abyssPrivate(collection),
        outgoingLinks,
      }),
      { ...execution, phase: 'organization' },
    );
    this.assertPreparation_abyssPrivate(current);
    return organization;
  }
  private async collectOrganization_abyssPrivate(
    query: string,
    signal: AbortSignal,
  ): Promise<TaskSearchOrganization> {
    const current: SearchPreparation = {
      root: this.root_abyssPrivate,
      results: this.results_abyssPrivate,
      owner: this.root_abyssPrivate?.ownerDocument.defaultView,
      request: this.request_abyssPrivate,
      signal,
      generation: undefined,
      phase: 'context',
      secondaryCleanup: false,
    };
    const continuation = new AbortController();
    const abort = (): void => {
      continuation.abort();
    };
    const collection: SearchCollection = { hits: [], roots: [], records: [] };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    try {
      this.assertPreparation_abyssPrivate(current);
      const captured = this.captureOrganization_abyssPrivate();
      const scheduler = this.organizationScheduler_abyssPrivate(current);
      const handoff = (): Promise<void> =>
        this.handoff_abyssPrivate(current, scheduler, continuation.signal);
      const generation = await this.collectGeneration_abyssPrivate(
        query,
        current,
        collection,
        handoff,
      );
      await this.collectProjection_abyssPrivate(generation, current, collection, handoff);
      return await this.organizeCollected_abyssPrivate(current, collection, captured, scheduler);
    } catch (error) {
      throw this.normalizePreparationFailure_abyssPrivate(current, error);
    } finally {
      continuation.abort();
      signal.removeEventListener('abort', abort);
      collection.hits = [];
      collection.roots = [];
      collection.records = [];
    }
  }
  private needsCursor_abyssPrivate(query: string): boolean {
    if (query.trim() !== '') return true;
    return this.inclusion_abyssPrivate()?.kind !== 'navigation' && !this.filter_abyssPrivate;
  }
  private async collectGeneration_abyssPrivate(
    query: string,
    current: SearchPreparation,
    collection: SearchCollection,
    handoff: () => Promise<void>,
  ): Promise<number> {
    const signal = current.signal;
    let generation: number;
    if (this.needsCursor_abyssPrivate(query)) {
      generation = await this.collectCursor_abyssPrivate(query, current, collection, handoff);
      if (this.inclusion_abyssPrivate() !== undefined) await this.proveReveal_abyssPrivate(current);
    } else {
      collection.hits = null;
      await this.options_abyssPrivate.search?.prepare(signal);
      if (this.observed_abyssPrivate?.phase !== 'ready')
        throw new TaskSearchError('stale', 'Task generation changed');
      generation = this.observed_abyssPrivate.generation;
      this.joinPreparation_abyssPrivate(current, generation);
      this.generation_abyssPrivate = generation;
      this.assertPreparation_abyssPrivate(current);
      if (this.inclusion_abyssPrivate() !== undefined) await this.proveReveal_abyssPrivate(current);
    }
    return generation;
  }
  private async proveReveal_abyssPrivate(current: SearchPreparation): Promise<void> {
    const reveal = this.inclusion_abyssPrivate();
    if (reveal === undefined) throw new TaskSearchError('aborted', 'Reveal cancelled');
    try {
      const result = await this.options_abyssPrivate.search?.resolveHits(
        [{ address: reveal.address, score: 0 }],
        current.signal,
      );
      this.assertPreparation_abyssPrivate(current);
      if (result?.length !== 1) throw new TaskRevealChanged();
    } catch (error) {
      this.assertPreparation_abyssPrivate(current);
      if (error instanceof TaskSearchError && error.code === 'stale') throw new TaskRevealChanged();
      throw error;
    }
  }
  private async publishRows_abyssPrivate(
    organization: TaskSearchOrganization,
    request: number,
    controller: AbortController,
    complete = true,
  ): Promise<void> {
    const host = this.results_abyssPrivate;
    const observed = this.publicationState_abyssPrivate(organization, request, controller.signal);
    if (host === null || observed === undefined) return;
    this.organization_abyssPrivate = organization;
    const identity: TaskSearchRowsIdentity = {
      request,
      generation: organization.generation,
      semanticsRevision: observed.semanticsRevision,
      query: this.query_abyssPrivate,
      signal: controller.signal,
    };
    const options = this.rowOptions_abyssPrivate(identity);
    this.options_abyssPrivate.host.beginResults();
    host.querySelector(':scope > .abyss-center-empty')?.remove();
    host.toggleClass('abyss-search-empty', false);
    const rendered = await this.renderRows_abyssPrivate(host, organization, options);
    if (!options.isCurrent() || rendered.type !== 'ready') return;
    if (organization.rows.taskCount === 0)
      host.createDiv({ cls: 'abyss-center-empty', text: uiText('noResults') });
    await this.revealOccurrence_abyssPrivate(organization, identity);
    if (!options.isCurrent()) return;
    this.completeRows_abyssPrivate(organization, request, complete);
  }
  private completeRows_abyssPrivate(
    organization: TaskSearchOrganization,
    request: number,
    complete: boolean,
  ): void {
    this.root_abyssPrivate?.setAttribute(
      'data-search-logical-results',
      String(organization.scope === 'roots' ? organization.rootTotal : organization.nodeTotal),
    );
    this.status_abyssPrivate?.complete(request, organization.generation);
    if (complete) this.options_abyssPrivate.host.completeResults();
  }
  private async revealOccurrence_abyssPrivate(
    organization: TaskSearchOrganization,
    identity: TaskSearchRowsIdentity,
  ): Promise<void> {
    const occurrence =
      organization.revealIndex === undefined
        ? undefined
        : organization.rows.taskKeyAt(organization.revealIndex);
    if (occurrence !== undefined && this.inclusion_abyssPrivate()?.kind !== 'creation')
      await this.options_abyssPrivate.host.revealTask(occurrence, identity);
  }
  private publicationState_abyssPrivate(
    organization: TaskSearchOrganization,
    request: number,
    signal: AbortSignal,
  ): TaskSearchState | undefined {
    const observed = this.observed_abyssPrivate;
    return observed?.generation === organization.generation &&
      this.canPublish_abyssPrivate(request, organization.generation, signal)
      ? observed
      : undefined;
  }
  private rowOptions_abyssPrivate(identity: TaskSearchRowsIdentity): TaskSearchRowOptions {
    const isCurrent = (): boolean =>
      this.canPublish_abyssPrivate(identity.request, identity.generation, identity.signal);
    const activate = (address: TaskSearchAddress): void => {
      if (!isCurrent()) return;
      void this.activate(address).catch((error: unknown) => {
        this.handleFailure_abyssPrivate(identity.request, error);
      });
    };
    const highlight =
      this.query_abyssPrivate.trim() === ''
        ? undefined
        : {
            query: prepareSearchQuery(this.query_abyssPrivate, this.segment_abyssPrivate),
            segment: this.segment_abyssPrivate,
          };
    return {
      identity,
      groupBy: this.options_abyssPrivate.view().list.groupBy,
      preserveAnchor: true,
      isCurrent,
      reportFailure: (error) => {
        if (isCurrent()) this.renderFailed_abyssPrivate(identity.request, error);
      },
      onActivate: this.filter_abyssPrivate ? undefined : activate,
      highlight: this.filter_abyssPrivate ? highlight : undefined,
      presentation: this.presentation_abyssPrivate(activate, highlight),
    };
  }
  private async renderRows_abyssPrivate(
    host: HTMLElement,
    organization: TaskSearchOrganization,
    options: TaskSearchRowOptions,
  ): Promise<TaskRenderOutcome> {
    try {
      const outcome = await this.options_abyssPrivate.host.renderRows(host, organization, options);
      if (options.isCurrent() && outcome.type === 'failed')
        this.renderFailed_abyssPrivate(options.identity.request, outcome.error);
      return outcome;
    } catch (error) {
      if (options.isCurrent()) this.renderFailed_abyssPrivate(options.identity.request, error);
      return { type: 'cancelled' };
    }
  }
  private presentation_abyssPrivate(
    activate: (address: TaskSearchAddress) => void,
    highlight: TaskCardHighlight | undefined,
  ): TaskSearchRowOptions['presentation'] {
    if (highlight === undefined) return undefined;
    const { query } = highlight;
    const mode = this.filter_abyssPrivate ? 'filter' : 'search';
    const forcedTarget = this.organization_abyssPrivate?.revealTarget;
    const contexts = new WeakMap<
      TaskSnapshot,
      {
        trees: Map<string, TaskSearchTreeNode>;
        presentations: Map<string, TaskCardSearchPresentation>;
      }
    >();
    return (task, address) => {
      let cached = contexts.get(task);
      if (cached === undefined) {
        const context = taskSearchContext(task, { ...address, childLines: [] }, query, {
          segment: this.segment_abyssPrivate,
          forcedTarget,
        });
        const trees = new Map<string, TaskSearchTreeNode>();
        const pending = [context.tree];
        for (const tree of pending) {
          trees.set(taskSearchAddressKey(tree.address), tree);
          for (const child of tree.children) pending.push(child);
        }
        cached = { trees, presentations: new Map() };
        contexts.set(task, cached);
      }
      const key = taskSearchAddressKey(address);
      const tree = cached.trees.get(key);
      if (tree === undefined) return undefined;
      let presentation = cached.presentations.get(key);
      if (presentation === undefined) {
        presentation = {
          mode,
          context: { tree },
          query,
          segment: this.segment_abyssPrivate,
          onActivate: activate,
        };
        cached.presentations.set(key, presentation);
      }
      return presentation;
    };
  }

  private renderFailed_abyssPrivate(request: number, error: unknown): void {
    if (this.failedRenderRequest_abyssPrivate === request) return;
    this.failedRenderRequest_abyssPrivate = request;
    this.options_abyssPrivate.host.discardResults?.();
    console.error('[abyss-tasks] task search render failed', {
      request,
      generation: this.generation_abyssPrivate,
      kind: error instanceof Error ? error.name : typeof error,
    });
    this.failResults_abyssPrivate(request, error);
  }
  private canPublish_abyssPrivate(
    request: number,
    generation: number,
    signal: AbortSignal,
  ): boolean {
    return (
      this.live_abyssPrivate() &&
      request === this.request_abyssPrivate &&
      !signal.aborted &&
      this.observed_abyssPrivate?.phase === 'ready' &&
      this.observed_abyssPrivate.generation === generation
    );
  }
  clear(): void {
    this.endPublicationHold_abyssPrivate();
    this.cancelPending_abyssPrivate();
    this.cancelFocus_abyssPrivate?.();
    this.cancelFocus_abyssPrivate = null;
    this.request_abyssPrivate++;
    this.unsubscribe_abyssPrivate?.();
    this.unsubscribe_abyssPrivate = null;
    this.unsubscribeIntent_abyssPrivate?.();
    this.unsubscribeIntent_abyssPrivate = null;
    this.status_abyssPrivate?.dispose();
    this.status_abyssPrivate = null;
    this.root_abyssPrivate?.removeAttribute('data-search-logical-results');
    this.input_abyssPrivate = null;
    this.results_abyssPrivate = null;
    this.root_abyssPrivate = null;
    this.owner_abyssPrivate = null;
    this.observed_abyssPrivate = null;
    this.generation_abyssPrivate = null;
    this.restart_abyssPrivate = false;
    this.organization_abyssPrivate = undefined;
  }
  /** Retain one mounted status activation; the backend and source authority remain live. */
  holdStatusPublication(accept: () => boolean, cancel: () => void): (() => void) | undefined {
    if (!this.live_abyssPrivate() || this.generation_abyssPrivate === null || !accept())
      return undefined;
    const previous = this.publicationHold_abyssPrivate;
    const hold = { accept, cancel };
    this.publicationHold_abyssPrivate = hold;
    previous?.cancel();
    return () => {
      if (this.publicationHold_abyssPrivate !== hold) return;
      const deferred = this.deferredState_abyssPrivate;
      this.publicationHold_abyssPrivate = undefined;
      this.deferredState_abyssPrivate = undefined;
      if (deferred !== undefined) this.changed_abyssPrivate(deferred);
    };
  }
  private endPublicationHold_abyssPrivate(): void {
    const hold = this.publicationHold_abyssPrivate;
    this.publicationHold_abyssPrivate = undefined;
    if (this.deferredState_abyssPrivate !== undefined)
      this.observed_abyssPrivate = this.deferredState_abyssPrivate;
    this.deferredState_abyssPrivate = undefined;
    hold?.cancel();
  }
  /** Shared card/context activation; exact hydration remains valid through delayed guard acceptance. */
  async activate(address: TaskSearchAddress): Promise<void> {
    const search = this.options_abyssPrivate.search;
    const generation = this.activationGeneration_abyssPrivate();
    if (search === undefined || generation === undefined) return;
    this.activation_abyssPrivate?.abort();
    const controller = new AbortController();
    this.activation_abyssPrivate = controller;
    const id = ++this.activationId_abyssPrivate;
    const request = this.request_abyssPrivate;
    const intent = this.options_abyssPrivate.state.taskActivationGeneration;
    this.activationIntent_abyssPrivate = intent;
    const current = (): boolean =>
      this.activation_abyssPrivate === controller &&
      this.options_abyssPrivate.state.taskActivationGeneration === intent &&
      this.canPublish_abyssPrivate(request, generation, controller.signal);
    try {
      if (this.filter_abyssPrivate) {
        const target = await resolveTaskListAddress(search, address, {
          signal: controller.signal,
          isCurrent: current,
        });
        if (target !== undefined && current()) {
          this.activation_abyssPrivate = null;
          this.options_abyssPrivate.state.set('taskStack', target.path);
        }
        return;
      }
      await navigateTaskListTarget(
        { type: 'address', address },
        {
          search,
          state: this.options_abyssPrivate.state,
          navigation: this.options_abyssPrivate.navigation,
          request: { signal: controller.signal, isCurrent: current },
          destination: (root) => this.options_abyssPrivate.host.destination(root),
          installReveal: (address, selection) => {
            this.options_abyssPrivate.host.installReveal({ id, address, selection });
          },
          onCommitted: () => {
            this.activation_abyssPrivate = null;
          },
        },
      );
    } catch (error) {
      if (current()) this.activationFailed_abyssPrivate(request, error);
    }
  }
  private activationGeneration_abyssPrivate(): number | undefined {
    return this.live_abyssPrivate() && this.observed_abyssPrivate?.phase === 'ready'
      ? this.observed_abyssPrivate.generation
      : undefined;
  }
  private activationFailed_abyssPrivate(request: number, error: unknown): void {
    if (error instanceof TaskSearchError && error.code === 'stale') {
      this.status_abyssPrivate?.announceChanged(this.request_abyssPrivate);
      this.schedule_abyssPrivate(this.currentQuery_abyssPrivate(), 0);
    } else this.handleFailure_abyssPrivate(request, error);
  }
}
