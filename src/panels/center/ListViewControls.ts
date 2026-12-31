import { setIcon } from 'obsidian';
import type { AppState, ListSelection } from '../../app/AppState';
import {
  isListViewOptionsCustomized,
  listSelectionToKey,
  normalizeStatusGroups,
  resolveListViewStateKey,
  statusGroupsEqual,
} from '../../app/listViewState';
import { priorityLabel, uiText } from '../../languages/messages';
import { noteNameOfPath } from '../../markdown/noteName';
import { normalizeTag } from '../../markdown/tagSyntax';
import { PRIORITY_LEVELS } from '../../priority';
import { getListViewDefaults } from '../../settings/defaults';
import { upsertTagFilter } from '../../settings/tagFilters';
import { activeTaskViewId, changeTaskView, type TaskViewChange } from '../../settings/taskViewTabs';
import type { CalendarSettings, ListViewState, PropertyFilter } from '../../settings/types';
import type { StatusRegistry } from '../../status/StatusRegistry';
import { ACTIVE_STATUS_GROUPS, ALL_STATUS_GROUPS, TYPE_LABELS } from '../../status/statusConstants';
import { configuredSidebarTags } from '../../tags/effectiveTagGroups';
import {
  defaultTaskCanvasSettings,
  normalizeTaskCanvasSettings,
  type CanvasViewport,
  type TaskCanvasSettings,
} from '../../task-lists/taskCanvasSettings';
import { taskCollectionListState } from '../../task-lists/taskCollectionSettings';
import {
  defaultTaskKanbanSettings,
  normalizeTaskKanbanSettings,
  type TaskKanbanSettings,
} from '../../task-lists/taskKanbanSettings';
import {
  defaultTaskTimelineSettings,
  normalizeTaskTimelineSettings,
  type TaskTimelineSettings,
} from '../../task-lists/taskTimelineSettings';
import type { TaskStatusType } from '../../tasks';
import {
  openViewOptionsPopover,
  type ViewOptionsMultiRow,
  type ViewOptionsRow,
  type ViewOptionsSingleRow,
} from '../../ui/ViewOptionsPopover';
import type { InteractionOwnershipPort } from '../../ui/interactionOwnership';
import { runAsyncAction } from '../../ui/runAsyncAction';
import { taskCanvasOptionsRows } from '../task-collection/TaskCanvasOptions';
import { taskKanbanOptionsRows } from '../task-collection/TaskKanbanOptions';
import { taskTimelineOptionsRows } from '../task-collection/TaskTimelineOptions';

import { groupingTagsAction } from './groupingTags';

interface ListViewControlsHost {
  root(): HTMLElement;
  formatDate(value: string): string;
}

export interface ListViewControlsStatePort {
  read(): ListViewState;
  write(next: ListViewState): void;
  relevance(): boolean;
  setRelevance(value: boolean): void;
  canUseRelevance(): boolean;
}

interface ListViewControlsOptions {
  readonly observedTags?: () => readonly string[];
  readonly state: AppState;
  readonly statePort?: ListViewControlsStatePort;
  readonly listContext?: () =>
    | {
        readonly selection: ListSelection;
        readonly view: ListViewState;
        changed(): void;
      }
    | undefined;
  readonly settings: CalendarSettings;
  readonly statusRegistry: StatusRegistry;
  readonly interactionOwnership: InteractionOwnershipPort;
  readonly saveViewState: () => Promise<void>;
  readonly host: ListViewControlsHost;
}

export class ListViewControls {
  private readonly options_abyssPrivate: ListViewControlsOptions;
  private readonly chipKeys_abyssPrivate = new WeakMap<HTMLElement, string>();
  private viewStatePopoverCleanup_abyssPrivate: ((restoreFocus?: boolean) => void) | null = null;
  private popoverStatuses_abyssPrivate = '';

  constructor(options: ListViewControlsOptions) {
    this.options_abyssPrivate = options;
  }

  closeViewStatePopover(): void {
    this.viewStatePopoverCleanup_abyssPrivate?.();
  }

  private read_abyssPrivate(): ListViewState {
    const direct =
      this.options_abyssPrivate.statePort?.read() ??
      this.options_abyssPrivate.listContext?.()?.view;
    if (direct !== undefined) return direct;
    const displayed = this.options_abyssPrivate.state.get('centerListViewState');
    const key = this.savedStateKey_abyssPrivate();
    const saved = this.options_abyssPrivate.settings.listViewStates?.[key];
    if (saved?.tabs === undefined || displayed === saved) return displayed;
    // Another panel can own the flat slot. Rebase this panel's edit on the latest tab set.
    return changeTaskView(saved, key, { type: 'select', id: activeTaskViewId(displayed) });
  }

  initializeListViewState(): void {
    if (
      this.options_abyssPrivate.statePort !== undefined ||
      this.options_abyssPrivate.listContext?.() !== undefined
    )
      return;
    const key = this.savedStateKey_abyssPrivate();
    const viewState =
      this.options_abyssPrivate.settings.listViewStates?.[key] ?? getListViewDefaults(key);
    this.options_abyssPrivate.state.set('centerListViewState', viewState);
  }

  /** Renders filters in source order, optionally before a toolbar anchor. */
  renderPropertyChips(
    controls: HTMLElement,
    anchor?: HTMLElement,
    previous: readonly HTMLElement[] = [],
    focusFallback?: HTMLElement,
  ): HTMLElement[] {
    if (
      this.viewStatePopoverCleanup_abyssPrivate !== null &&
      this.popoverStatuses_abyssPrivate !==
        JSON.stringify(this.options_abyssPrivate.statusRegistry.all())
    )
      this.closeViewStatePopover();
    const vs = this.read_abyssPrivate();
    const focused = previous.findIndex((chip) =>
      chip.contains(controls.ownerDocument.activeElement),
    );
    const chips = vs.filters.map((f, i) => {
      const label = this.filterChipLabel_abyssPrivate(f);
      const key = JSON.stringify([f, label]);
      const retained = previous[i];
      if (
        retained?.parentElement === controls &&
        this.chipKeys_abyssPrivate.get(retained) === key
      ) {
        return retained;
      }
      const chip = controls.createSpan({ cls: 'abyss-filter-chip' });
      this.chipKeys_abyssPrivate.set(chip, key);
      if (retained?.parentElement === controls) retained.before(chip);
      else anchor?.before(chip);
      chip.createSpan({ cls: 'abyss-filter-chip-label', text: label });
      const x = chip.createEl('button', { cls: 'abyss-filter-chip-x', text: '×' });
      const idx = i;
      x.addEventListener('click', (e) => {
        e.stopPropagation();
        this.removePropertyFilter_abyssPrivate(idx);
      });
      return chip;
    });
    this.finishPropertyChips_abyssPrivate(previous, chips, focused, focusFallback ?? anchor);
    return chips;
  }

  private finishPropertyChips_abyssPrivate(
    previous: readonly HTMLElement[],
    chips: readonly HTMLElement[],
    focused: number,
    fallback: HTMLElement | undefined,
  ): void {
    previous.forEach((chip) => {
      if (!chips.includes(chip)) chip.remove();
    });
    const former = previous[focused];
    if (former === undefined || chips.includes(former)) return;
    const next = chips[Math.min(focused, chips.length - 1)]?.querySelector<HTMLElement>('button');
    (next ?? fallback)?.focus({ preventScroll: true });
  }

  private filterChipLabel_abyssPrivate(f: PropertyFilter): string {
    if (f.type === 'file' || f.type === 'file-exclude') {
      const label = `📄 ${noteNameOfPath(f.filePath)}`;
      return f.type === 'file-exclude' ? `−${label}` : label;
    }
    if (f.type !== 'priority') return this.nonPriorityFilterLabel_abyssPrivate(f);
    const level = PRIORITY_LEVELS.find((l) => l.value === f.value);
    if (level == null) return f.value;
    // D/None has no emoji and reads as "Normal" here (distinct from the
    // "None" label used in priority-picker menus).
    return level.emoji.length > 0
      ? `${level.emoji} ${priorityLabel(level.value)}`
      : uiText('normal');
  }

  private nonPriorityFilterLabel_abyssPrivate(
    filter: Exclude<PropertyFilter, { type: 'file' | 'file-exclude' | 'priority' }>,
  ): string {
    if (filter.type === 'tag' || filter.type === 'tag-exclude') {
      const tag = normalizeTag(filter.value) ?? filter.value;
      return filter.type === 'tag-exclude' ? `−${tag}` : tag;
    }
    if (filter.type === 'time') return `⏰ ${filter.value}`;
    if (filter.type === 'status') {
      return this.options_abyssPrivate.statusRegistry.bySymbol(filter.value)?.name ?? filter.value;
    }
    return `📅 ${this.options_abyssPrivate.host.formatDate(filter.value)}`;
  }

  addPropertyFilter(filter: PropertyFilter): void {
    const vs = this.read_abyssPrivate();
    if (filter.type === 'tag' || filter.type === 'tag-exclude') {
      const filters = upsertTagFilter(vs.filters, filter);
      if (JSON.stringify(filters) === JSON.stringify(vs.filters)) return;
      this.updateViewState_abyssPrivate({ ...vs, filters });
      return;
    }
    const key = this.propertyFilterKey_abyssPrivate(filter);
    const slot = vs.filters.findIndex(
      (existing) => this.propertyFilterKey_abyssPrivate(existing) === key,
    );
    if (vs.filters[slot]?.type === filter.type) return;
    const filters = [...vs.filters];
    if (slot < 0) filters.push(filter);
    else filters[slot] = { ...filters[slot], ...filter };
    this.updateViewState_abyssPrivate({ ...vs, filters });
  }

  private propertyFilterKey_abyssPrivate(filter: PropertyFilter): string {
    return filter.type === 'file' || filter.type === 'file-exclude'
      ? `file:${filter.filePath}`
      : `${filter.type}:${filter.value}`;
  }

  private removePropertyFilter_abyssPrivate(idx: number): void {
    const vs = this.read_abyssPrivate();
    const next: ListViewState = { ...vs, filters: vs.filters.filter((_, i) => i !== idx) };
    this.updateViewState_abyssPrivate(next);
  }

  private updateViewState_abyssPrivate(change: ListViewState, editingTabs = false): void {
    if (this.options_abyssPrivate.statePort !== undefined) {
      this.options_abyssPrivate.statePort.write(change);
      return;
    }
    this.options_abyssPrivate.settings.listViewStates ??= {};
    const key = this.savedStateKey_abyssPrivate();
    const context = this.options_abyssPrivate.listContext?.();
    if (
      !editingTabs &&
      context === undefined &&
      activeTaskViewId(change) !==
        activeTaskViewId(this.options_abyssPrivate.state.get('centerListViewState'))
    ) {
      // The visible tab was deleted in another panel. Never apply its edit to the fallback.
      this.closeViewStatePopover();
      this.initializeListViewState();
      return;
    }
    this.options_abyssPrivate.settings.listViewStates[key] = change;
    runAsyncAction(this.options_abyssPrivate.saveViewState(), uiText('couldNotSaveListViewState'));
    if (context === undefined) this.options_abyssPrivate.state.set('centerListViewState', change);
    else context.changed();
  }

  /** The surface can flush after another tab has mounted. Do not notify and repaint on a pan. */
  canvasCamera(): { viewport: CanvasViewport | undefined; save(position: CanvasViewport): void } {
    const key = this.savedStateKey_abyssPrivate();
    const id = activeTaskViewId(this.read_abyssPrivate());
    const { settings, saveViewState } = this.options_abyssPrivate;
    const owner = (): ListViewState | undefined => {
      const saved = settings.listViewStates?.[key];
      if (saved === undefined) return undefined;
      if (activeTaskViewId(saved) === id) return saved;
      return saved.tabs?.items.find((tab) => tab.id === id)?.state;
    };
    return {
      viewport: owner()?.canvasViewport,
      save: (canvasViewport) => {
        const view = owner();
        if (view?.view !== 'canvas') return;
        view.canvasViewport = canvasViewport;
        runAsyncAction(saveViewState(), uiText('couldNotSaveCanvasPosition'));
      },
    };
  }

  changeView(change: TaskViewChange): void {
    const current = this.read_abyssPrivate();
    const next = changeTaskView(current, this.savedStateKey_abyssPrivate(), change);
    if (next === current) {
      this.initializeListViewState();
      return;
    }
    this.closeViewStatePopover();
    this.updateViewState_abyssPrivate(next, true);
  }

  updateKanban(patch: Partial<TaskKanbanSettings>): void {
    const current = this.read_abyssPrivate();
    this.updateViewState_abyssPrivate({
      ...current,
      kanban: { ...normalizeTaskKanbanSettings(current.kanban), ...patch },
    });
  }

  updateTimeline(patch: Partial<TaskTimelineSettings>): void {
    const current = this.read_abyssPrivate();
    this.updateViewState_abyssPrivate({
      ...current,
      timeline: { ...normalizeTaskTimelineSettings(current.timeline), ...patch },
    });
  }

  updateCanvas(patch: Partial<TaskCanvasSettings>): void {
    const current = this.read_abyssPrivate();
    this.updateViewState_abyssPrivate({
      ...current,
      canvas: { ...normalizeTaskCanvasSettings(current.canvas), ...patch },
    });
  }

  private organization_abyssPrivate(): ListViewState {
    return taskCollectionListState(this.read_abyssPrivate());
  }

  private setSort_abyssPrivate(sortBy: ListViewState['sortBy']): void {
    const current = this.read_abyssPrivate();
    if (current.view === 'canvas') this.updateCanvas({ sortBy, branchOrder: false });
    else if (current.view === 'timeline') this.updateTimeline({ sortBy });
    else if (current.view === 'kanban') this.updateKanban({ sortBy });
    else this.updateViewState_abyssPrivate({ ...current, sortBy });
  }

  private reset_abyssPrivate(): void {
    const current = this.read_abyssPrivate();
    if (current.view === 'canvas') {
      this.updateViewState_abyssPrivate({
        ...current,
        filters: [],
        canvas: defaultTaskCanvasSettings(),
      });
    } else if (current.view === 'timeline') {
      this.updateViewState_abyssPrivate({
        ...current,
        filters: [],
        timeline: defaultTaskTimelineSettings(),
      });
    } else if (current.view === 'kanban') {
      this.updateViewState_abyssPrivate({
        ...current,
        filters: [],
        kanban: defaultTaskKanbanSettings(),
      });
    } else {
      this.options_abyssPrivate.statePort?.setRelevance(true);
      const defaults = this.defaults_abyssPrivate();
      const next = { ...current, ...defaults };
      delete next.dependencyFilter;
      delete next.tagGroupPrefixes;
      if (defaults.statusGroups === undefined) delete next.statusGroups;
      this.updateViewState_abyssPrivate(next);
    }
  }

  activeListKey(): string {
    return listSelectionToKey(this.selection_abyssPrivate());
  }
  private selection_abyssPrivate(): ListSelection {
    return (
      this.options_abyssPrivate.listContext?.()?.selection ??
      this.options_abyssPrivate.state.get('selectedList')
    );
  }

  private savedStateKey_abyssPrivate(): string {
    if (this.options_abyssPrivate.statePort !== undefined) return 'all';
    return resolveListViewStateKey(
      this.selection_abyssPrivate(),
      this.options_abyssPrivate.settings.listViewStates,
      new Set(this.options_abyssPrivate.settings.tagGroups.map((g) => g.id)),
    );
  }

  private defaults_abyssPrivate(): ListViewState {
    if (this.options_abyssPrivate.statePort !== undefined)
      return { groupBy: 'none', sortBy: { field: 'date', dir: 'asc' }, filters: [] };
    return getListViewDefaults(this.savedStateKey_abyssPrivate());
  }
  private customized_abyssPrivate(includeFilters: boolean): boolean {
    const view = this.read_abyssPrivate();
    const filters = includeFilters && view.filters.length > 0;
    if (this.options_abyssPrivate.statePort !== undefined)
      return (
        (view.dependencyFilter ?? 'all') !== 'all' ||
        !this.options_abyssPrivate.statePort.relevance() ||
        view.groupBy !== 'none' ||
        view.tagGroupPrefixes !== undefined ||
        normalizeStatusGroups(view.statusGroups) !== undefined ||
        filters
      );
    return isListViewOptionsCustomized(view, this.savedStateKey_abyssPrivate()) || filters;
  }

  renderViewStateButton(container: HTMLElement): HTMLButtonElement {
    const isNonDefault = this.customized_abyssPrivate(false);

    const btn = container.createEl('button', {
      cls: `abyss-view-state-btn${isNonDefault ? ' abyss-view-state-btn--active' : ''}`,
      attr: { 'aria-label': uiText('sortGroupOptions') },
    });
    setIcon(btn, 'arrow-up-down');
    btn.addEventListener('click', () => {
      this.showViewStatePopover_abyssPrivate(btn);
    });
    return btn;
  }

  private layoutDefaults_abyssPrivate(): ListViewState {
    const view = this.read_abyssPrivate().view;
    const defaults = this.defaults_abyssPrivate();
    return view === undefined ? defaults : taskCollectionListState({ ...defaults, view });
  }
  private optionRows_abyssPrivate(defaults: ListViewState): ViewOptionsRow[] {
    const rows = this.layoutRows_abyssPrivate(defaults);
    if (this.read_abyssPrivate().view !== 'canvas')
      rows.splice(3, 0, this.dependencyRow_abyssPrivate());
    return rows;
  }
  private dependencyRow_abyssPrivate(): ViewOptionsSingleRow {
    const labels = {
      all: uiText('allTasks'),
      blocked: uiText('blocked'),
      unblocked: uiText('unblocked'),
    };
    const activeValue = (): keyof typeof labels =>
      this.organization_abyssPrivate().dependencyFilter ?? 'all';
    return {
      kind: 'single',
      label: uiText('dependencies'),
      icon: 'lock',
      displayValue: () => labels[activeValue()],
      activeValue,
      options: Object.entries(labels).map(([value, label]) => ({
        value,
        label,
        isDefault: value === 'all',
      })),
      onSelect: (value) => {
        if (value !== 'blocked' && value !== 'unblocked' && value !== 'all') return;
        const patch = { dependencyFilter: value } as const;
        const current = this.read_abyssPrivate();
        if (current.view === 'kanban') this.updateKanban(patch);
        else if (current.view === 'timeline') this.updateTimeline(patch);
        else this.updateViewState_abyssPrivate({ ...current, ...patch });
      },
    };
  }
  private layoutRows_abyssPrivate(defaults: ListViewState): ViewOptionsRow[] {
    const common = {
      statuses: () =>
        this.options_abyssPrivate.statusRegistry.grouped().flatMap((group) => group.statuses),
      sort: this.sortByRowSpec_abyssPrivate(defaults),
    };
    const view = this.read_abyssPrivate().view;
    if (view === 'canvas')
      return taskCanvasOptionsRows({
        ...common,
        read: () => normalizeTaskCanvasSettings(this.read_abyssPrivate().canvas),
        update: (patch) => {
          this.updateCanvas(patch);
        },
      });
    const group = this.groupByRowSpec_abyssPrivate(defaults);
    if (view === 'kanban')
      return taskKanbanOptionsRows({
        ...common,
        group,
        read: () => normalizeTaskKanbanSettings(this.read_abyssPrivate().kanban),
        update: (patch) => {
          this.updateKanban(patch);
        },
      });
    if (view === 'timeline')
      return taskTimelineOptionsRows({
        ...common,
        group,
        read: () => normalizeTaskTimelineSettings(this.read_abyssPrivate().timeline),
        update: (patch) => {
          this.updateTimeline(patch);
        },
      });
    return [group, common.sort, this.statusGroupsRowSpec_abyssPrivate()];
  }

  private showViewStatePopover_abyssPrivate(anchor: HTMLElement): void {
    if (this.viewStatePopoverCleanup_abyssPrivate != null) {
      this.viewStatePopoverCleanup_abyssPrivate(true);
      return;
    }

    const defaults = this.layoutDefaults_abyssPrivate();
    const close = openViewOptionsPopover({
      host: this.options_abyssPrivate.host.root(),
      anchor,
      rows: this.optionRows_abyssPrivate(defaults),
      showReset: () => this.customized_abyssPrivate(true),
      onReset: () => {
        this.reset_abyssPrivate();
      },
      interactionOwnership: this.options_abyssPrivate.interactionOwnership,
      onClose: () => {
        if (this.viewStatePopoverCleanup_abyssPrivate === close) {
          this.viewStatePopoverCleanup_abyssPrivate = null;
          this.popoverStatuses_abyssPrivate = '';
        }
      },
    });
    this.viewStatePopoverCleanup_abyssPrivate = close;
    this.popoverStatuses_abyssPrivate = JSON.stringify(
      this.options_abyssPrivate.statusRegistry.all(),
    );
  }

  private setTagGroupPrefixes_abyssPrivate(prefixes: string[]): void {
    const current = this.read_abyssPrivate();
    const set = <T extends { tagGroupPrefixes?: string[] }>(settings: T): T => {
      const next = { ...settings };
      if (prefixes.length === 0) delete next.tagGroupPrefixes;
      else next.tagGroupPrefixes = prefixes;
      return next;
    };
    if (current.view === 'kanban')
      this.updateViewState_abyssPrivate({
        ...current,
        kanban: set(normalizeTaskKanbanSettings(current.kanban)),
      });
    else if (current.view === 'timeline')
      this.updateViewState_abyssPrivate({
        ...current,
        timeline: set(normalizeTaskTimelineSettings(current.timeline)),
      });
    else this.updateViewState_abyssPrivate(set(current));
  }

  private groupByRowSpec_abyssPrivate(defaults: ListViewState): ViewOptionsSingleRow {
    const labels: Record<string, string> = {
      none: uiText('none'),
      date: uiText('date'),
      priority: uiText('priority'),
      tag: uiText('tagLabel'),
      status: uiText('status'),
      'source-note': uiText('sourceNote'),
      'outgoing-link': uiText('outgoingLink'),
    };
    return {
      kind: 'single',
      icon: 'layout-list',
      label: uiText('groupBy'),
      displayValue: () => {
        const groupBy = this.organization_abyssPrivate().groupBy;
        return labels[groupBy] ?? groupBy;
      },
      activeValue: () => this.organization_abyssPrivate().groupBy,
      options: Object.entries(labels)
        .filter(([value]) => this.read_abyssPrivate().view !== 'kanban' || value !== 'status')
        .map(([value, label]) => ({
          label,
          value,
          isDefault: value === defaults.groupBy,
          ...(value === 'tag' && {
            action: groupingTagsAction({
              observed: () => [
                ...(this.options_abyssPrivate.observedTags?.() ?? []),
                ...configuredSidebarTags(this.options_abyssPrivate.settings),
              ],
              read: () => this.organization_abyssPrivate().tagGroupPrefixes ?? [],
              write: (prefixes) => {
                this.setTagGroupPrefixes_abyssPrivate(prefixes);
              },
            }),
          }),
          ...this.noteDescription_abyssPrivate(value),
        })),
      onSelect: (value) => {
        if (this.read_abyssPrivate().view === 'timeline') {
          this.updateTimeline({ groupBy: value as TaskTimelineSettings['groupBy'] });
        } else if (this.read_abyssPrivate().view === 'kanban') {
          this.updateKanban({ groupBy: value as TaskKanbanSettings['groupBy'] });
        } else {
          this.updateViewState_abyssPrivate({
            ...this.read_abyssPrivate(),
            groupBy: value as ListViewState['groupBy'],
          });
        }
      },
    };
  }

  private sortByRowSpec_abyssPrivate(defaults: ListViewState): ViewOptionsSingleRow {
    const canvas = this.read_abyssPrivate().view === 'canvas';
    const branches = (): boolean =>
      canvas && normalizeTaskCanvasSettings(this.read_abyssPrivate().canvas).branchOrder === true;
    const fields: Array<ListViewState['sortBy']['field']> = [
      'date',
      'priority',
      'title',
      'tag',
      'status',
      'tracked',
      'source-note',
      'outgoing-link',
    ];
    return {
      kind: 'single',
      icon: 'arrow-up-down',
      label: uiText('sortBy'),
      displayValue: () => {
        if (branches()) return uiText('branches');
        if (this.options_abyssPrivate.statePort?.relevance() === true) return uiText('relevance');
        const { sortBy } = this.organization_abyssPrivate();
        return `${this.capitalize_abyssPrivate(sortBy.field)} ${sortBy.dir === 'asc' ? '↑' : '↓'}`;
      },
      activeValue: () => {
        if (branches()) return 'branches';
        return this.options_abyssPrivate.statePort?.relevance() === true
          ? 'relevance'
          : this.organization_abyssPrivate().sortBy.field;
      },
      options: [
        ...(this.options_abyssPrivate.statePort?.canUseRelevance() === true
          ? [{ label: uiText('relevance'), value: 'relevance' }]
          : []),
        ...(canvas ? [{ label: uiText('branches'), value: 'branches', isDefault: true }] : []),
        ...fields.map((field) => ({
          label: () => {
            const { sortBy } = this.organization_abyssPrivate();
            const arrow = sortBy.dir === 'asc' ? '↑' : '↓';
            return `${this.capitalize_abyssPrivate(field)} ${!branches() && sortBy.field === field ? arrow : ''}`.trim();
          },
          value: field,
          isDefault: !canvas && field === defaults.sortBy.field,
          ...this.noteDescription_abyssPrivate(field),
        })),
      ],
      onSelect: (value) => {
        if (value === 'relevance') {
          this.options_abyssPrivate.statePort?.setRelevance(true);
          return;
        }
        this.options_abyssPrivate.statePort?.setRelevance(false);
        if (canvas && value === 'branches') {
          this.updateCanvas({ branchOrder: true, sortBy: defaultTaskCanvasSettings().sortBy });
          return;
        }
        const viewState = this.organization_abyssPrivate();
        const field = value as ListViewState['sortBy']['field'];
        // Tracked time is asked for to find where the time went, so it opens on the busiest task;
        // every other field opens ascending. Choosing the field again flips it either way.
        const opening = field === 'tracked' ? 'desc' : 'asc';
        const flipped = viewState.sortBy.dir === 'asc' ? 'desc' : 'asc';
        const dir = !branches() && viewState.sortBy.field === field ? flipped : opening;
        this.setSort_abyssPrivate({ field, dir });
      },
    };
  }

  private noteDescription_abyssPrivate(value: string): { description?: string } {
    if (value === 'source-note')
      return { description: uiText('sourceNoteTheFileContainingTheTask') };
    if (value === 'outgoing-link')
      return {
        description: uiText('outgoingLinkWikiNotesLinkedInThe'),
      };
    return {};
  }

  private capitalize_abyssPrivate(value: ListViewState['sortBy']['field']): string {
    if (value === 'tag') return uiText('tagLabel');
    if (value === 'source-note') return uiText('sourceNote');
    if (value === 'outgoing-link') return uiText('outgoingLink');
    return uiText(value);
  }

  private statusGroupsRowSpec_abyssPrivate(): ViewOptionsMultiRow {
    const apply = (groups: TaskStatusType[] | undefined): void => {
      this.applyStatusGroupsChange_abyssPrivate(groups);
    };
    return {
      kind: 'multi',
      icon: 'eye',
      label: uiText('show'),
      displayValue: () =>
        this.statusGroupsLabel_abyssPrivate(this.read_abyssPrivate().statusGroups),
      selected: () => this.read_abyssPrivate().statusGroups ?? ALL_STATUS_GROUPS,
      options: ALL_STATUS_GROUPS.map((value) => ({ label: TYPE_LABELS[value], value })),
      onToggle: (rawValue) => {
        const value = rawValue as TaskStatusType;
        const viewState = this.read_abyssPrivate();
        const current = viewState.statusGroups ?? ALL_STATUS_GROUPS;
        const next = current.includes(value)
          ? current.filter((group) => group !== value)
          : [...current, value];
        apply(next.length === 0 || next.length >= 4 ? undefined : next);
      },
      presets: [
        {
          label: uiText('active'),
          onSelect: () => {
            apply(ACTIVE_STATUS_GROUPS);
          },
          active: () =>
            statusGroupsEqual(this.read_abyssPrivate().statusGroups, ACTIVE_STATUS_GROUPS),
        },
        {
          label: uiText('all'),
          onSelect: () => {
            apply(undefined);
          },
          active: () => normalizeStatusGroups(this.read_abyssPrivate().statusGroups) === undefined,
        },
      ],
    };
  }

  private statusGroupsLabel_abyssPrivate(selected: TaskStatusType[] | undefined): string {
    const effective = normalizeStatusGroups(selected) ?? ALL_STATUS_GROUPS;
    if (effective.length >= 4) return uiText('all');
    if (statusGroupsEqual(effective, ACTIVE_STATUS_GROUPS)) return uiText('active');
    return uiText('valueSelected', { value: effective.length });
  }

  private applyStatusGroupsChange_abyssPrivate(groups: TaskStatusType[] | undefined): void {
    const viewState = this.read_abyssPrivate();
    const withoutStatusGroups = { ...viewState };
    delete withoutStatusGroups.statusGroups;
    this.updateViewState_abyssPrivate(
      groups === undefined ? withoutStatusGroups : { ...viewState, statusGroups: groups },
    );
  }
}
