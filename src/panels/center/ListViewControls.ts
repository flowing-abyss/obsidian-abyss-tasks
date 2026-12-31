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
  readonly #options: ListViewControlsOptions;
  readonly #chipKeys = new WeakMap<HTMLElement, string>();
  #viewStatePopoverCleanup: ((restoreFocus?: boolean) => void) | null = null;
  #popoverStatuses = '';

  constructor(options: ListViewControlsOptions) {
    this.#options = options;
  }

  closeViewStatePopover(): void {
    this.#viewStatePopoverCleanup?.();
  }

  #read(): ListViewState {
    return (
      this.#options.statePort?.read() ??
      this.#options.listContext?.()?.view ??
      this.#options.state.get('centerListViewState')
    );
  }

  initializeListViewState(): void {
    if (this.#options.statePort !== undefined || this.#options.listContext?.() !== undefined)
      return;
    const key = this.#savedStateKey();
    const viewState = this.#options.settings.listViewStates?.[key] ?? getListViewDefaults(key);
    this.#options.state.set('centerListViewState', viewState);
  }

  /** Renders filters in source order, optionally before a toolbar anchor. */
  renderPropertyChips(
    controls: HTMLElement,
    anchor?: HTMLElement,
    previous: readonly HTMLElement[] = [],
    focusFallback?: HTMLElement,
  ): HTMLElement[] {
    if (
      this.#viewStatePopoverCleanup !== null &&
      this.#popoverStatuses !== JSON.stringify(this.#options.statusRegistry.all())
    )
      this.closeViewStatePopover();
    const vs = this.#read();
    const focused = previous.findIndex((chip) =>
      chip.contains(controls.ownerDocument.activeElement),
    );
    const chips = vs.filters.map((f, i) => {
      const label = this.#filterChipLabel(f);
      const key = JSON.stringify([f, label]);
      const retained = previous[i];
      if (retained?.parentElement === controls && this.#chipKeys.get(retained) === key) {
        return retained;
      }
      const chip = controls.createSpan({ cls: 'abyss-filter-chip' });
      this.#chipKeys.set(chip, key);
      if (retained?.parentElement === controls) retained.before(chip);
      else anchor?.before(chip);
      chip.createSpan({ cls: 'abyss-filter-chip-label', text: label });
      const x = chip.createEl('button', { cls: 'abyss-filter-chip-x', text: '×' });
      const idx = i;
      x.addEventListener('click', (e) => {
        e.stopPropagation();
        this.#removePropertyFilter(idx);
      });
      return chip;
    });
    this.#finishPropertyChips(previous, chips, focused, focusFallback ?? anchor);
    return chips;
  }

  #finishPropertyChips(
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

  #filterChipLabel(f: PropertyFilter): string {
    if (f.type === 'file' || f.type === 'file-exclude') {
      const label = `📄 ${noteNameOfPath(f.filePath)}`;
      return f.type === 'file-exclude' ? `−${label}` : label;
    }
    if (f.type !== 'priority') return this.#nonPriorityFilterLabel(f);
    const level = PRIORITY_LEVELS.find((l) => l.value === f.value);
    if (level == null) return f.value;
    // D/None has no emoji and reads as "Normal" here (distinct from the
    // "None" label used in priority-picker menus).
    return level.emoji.length > 0
      ? `${level.emoji} ${priorityLabel(level.value)}`
      : uiText('normal');
  }

  #nonPriorityFilterLabel(
    filter: Exclude<PropertyFilter, { type: 'file' | 'file-exclude' | 'priority' }>,
  ): string {
    if (filter.type === 'tag' || filter.type === 'tag-exclude') {
      const tag = normalizeTag(filter.value) ?? filter.value;
      return filter.type === 'tag-exclude' ? `−${tag}` : tag;
    }
    if (filter.type === 'time') return `⏰ ${filter.value}`;
    if (filter.type === 'status') {
      return this.#options.statusRegistry.bySymbol(filter.value)?.name ?? filter.value;
    }
    return `📅 ${this.#options.host.formatDate(filter.value)}`;
  }

  addPropertyFilter(filter: PropertyFilter): void {
    const vs = this.#read();
    if (filter.type === 'tag' || filter.type === 'tag-exclude') {
      const filters = upsertTagFilter(vs.filters, filter);
      if (JSON.stringify(filters) === JSON.stringify(vs.filters)) return;
      this.#updateViewState({ ...vs, filters });
      return;
    }
    const key = this.#propertyFilterKey(filter);
    const slot = vs.filters.findIndex((existing) => this.#propertyFilterKey(existing) === key);
    if (vs.filters[slot]?.type === filter.type) return;
    const filters = [...vs.filters];
    if (slot < 0) filters.push(filter);
    else filters[slot] = { ...filters[slot], ...filter };
    this.#updateViewState({ ...vs, filters });
  }

  #propertyFilterKey(filter: PropertyFilter): string {
    return filter.type === 'file' || filter.type === 'file-exclude'
      ? `file:${filter.filePath}`
      : `${filter.type}:${filter.value}`;
  }

  #removePropertyFilter(idx: number): void {
    const vs = this.#read();
    const next: ListViewState = { ...vs, filters: vs.filters.filter((_, i) => i !== idx) };
    this.#updateViewState(next);
  }

  #updateViewState(change: ListViewState): void {
    if (this.#options.statePort !== undefined) {
      this.#options.statePort.write(change);
      return;
    }
    this.#options.settings.listViewStates ??= {};
    const key = this.#savedStateKey();
    this.#options.settings.listViewStates[key] = change;
    runAsyncAction(this.#options.saveViewState(), uiText('couldNotSaveListViewState'));
    const context = this.#options.listContext?.();
    if (context === undefined) this.#options.state.set('centerListViewState', change);
    else context.changed();
  }

  /** The surface can flush after another tab has mounted. Do not notify and repaint on a pan. */
  canvasCamera(): { viewport: CanvasViewport | undefined; save(position: CanvasViewport): void } {
    const key = this.#savedStateKey();
    const id = activeTaskViewId(this.#read());
    const { settings, saveViewState } = this.#options;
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
    const current = this.#read();
    const next = changeTaskView(current, this.#savedStateKey(), change);
    if (next === current) return;
    this.closeViewStatePopover();
    this.#updateViewState(next);
  }

  updateKanban(patch: Partial<TaskKanbanSettings>): void {
    const current = this.#read();
    this.#updateViewState({
      ...current,
      kanban: { ...normalizeTaskKanbanSettings(current.kanban), ...patch },
    });
  }

  updateTimeline(patch: Partial<TaskTimelineSettings>): void {
    const current = this.#read();
    this.#updateViewState({
      ...current,
      timeline: { ...normalizeTaskTimelineSettings(current.timeline), ...patch },
    });
  }

  updateCanvas(patch: Partial<TaskCanvasSettings>): void {
    const current = this.#read();
    this.#updateViewState({
      ...current,
      canvas: { ...normalizeTaskCanvasSettings(current.canvas), ...patch },
    });
  }

  #organization(): ListViewState {
    return taskCollectionListState(this.#read());
  }

  #setSort(sortBy: ListViewState['sortBy']): void {
    const current = this.#read();
    if (current.view === 'canvas') this.updateCanvas({ sortBy, branchOrder: false });
    else if (current.view === 'timeline') this.updateTimeline({ sortBy });
    else if (current.view === 'kanban') this.updateKanban({ sortBy });
    else this.#updateViewState({ ...current, sortBy });
  }

  #reset(): void {
    const current = this.#read();
    if (current.view === 'canvas') {
      this.#updateViewState({ ...current, filters: [], canvas: defaultTaskCanvasSettings() });
    } else if (current.view === 'timeline') {
      this.#updateViewState({ ...current, filters: [], timeline: defaultTaskTimelineSettings() });
    } else if (current.view === 'kanban') {
      this.#updateViewState({ ...current, filters: [], kanban: defaultTaskKanbanSettings() });
    } else {
      this.#options.statePort?.setRelevance(true);
      const defaults = this.#defaults();
      const next = { ...current, ...defaults };
      delete next.dependencyFilter;
      delete next.tagGroupPrefixes;
      if (defaults.statusGroups === undefined) delete next.statusGroups;
      this.#updateViewState(next);
    }
  }

  activeListKey(): string {
    return listSelectionToKey(this.#selection());
  }
  #selection(): ListSelection {
    return this.#options.listContext?.()?.selection ?? this.#options.state.get('selectedList');
  }

  #savedStateKey(): string {
    if (this.#options.statePort !== undefined) return 'all';
    return resolveListViewStateKey(
      this.#selection(),
      this.#options.settings.listViewStates,
      new Set(this.#options.settings.tagGroups.map((g) => g.id)),
    );
  }

  #defaults(): ListViewState {
    if (this.#options.statePort !== undefined)
      return { groupBy: 'none', sortBy: { field: 'date', dir: 'asc' }, filters: [] };
    return getListViewDefaults(this.#savedStateKey());
  }
  #customized(includeFilters: boolean): boolean {
    const view = this.#read();
    const filters = includeFilters && view.filters.length > 0;
    if (this.#options.statePort !== undefined)
      return (
        (view.dependencyFilter ?? 'all') !== 'all' ||
        !this.#options.statePort.relevance() ||
        view.groupBy !== 'none' ||
        view.tagGroupPrefixes !== undefined ||
        normalizeStatusGroups(view.statusGroups) !== undefined ||
        filters
      );
    return isListViewOptionsCustomized(view, this.#savedStateKey()) || filters;
  }

  renderViewStateButton(container: HTMLElement): HTMLButtonElement {
    const isNonDefault = this.#customized(false);

    const btn = container.createEl('button', {
      cls: `abyss-view-state-btn${isNonDefault ? ' abyss-view-state-btn--active' : ''}`,
      attr: { 'aria-label': uiText('sortGroupOptions') },
    });
    setIcon(btn, 'arrow-up-down');
    btn.addEventListener('click', () => {
      this.#showViewStatePopover(btn);
    });
    return btn;
  }

  #layoutDefaults(): ListViewState {
    const view = this.#read().view;
    const defaults = this.#defaults();
    return view === undefined ? defaults : taskCollectionListState({ ...defaults, view });
  }
  #optionRows(defaults: ListViewState): ViewOptionsRow[] {
    const rows = this.#layoutRows(defaults);
    if (this.#read().view !== 'canvas') rows.splice(3, 0, this.#dependencyRow());
    return rows;
  }
  #dependencyRow(): ViewOptionsSingleRow {
    const labels = {
      all: uiText('allTasks'),
      blocked: uiText('blocked'),
      unblocked: uiText('unblocked'),
    };
    const activeValue = (): keyof typeof labels => this.#organization().dependencyFilter ?? 'all';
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
        const current = this.#read();
        if (current.view === 'kanban') this.updateKanban(patch);
        else if (current.view === 'timeline') this.updateTimeline(patch);
        else this.#updateViewState({ ...current, ...patch });
      },
    };
  }
  #layoutRows(defaults: ListViewState): ViewOptionsRow[] {
    const common = {
      statuses: () => this.#options.statusRegistry.grouped().flatMap((group) => group.statuses),
      sort: this.#sortByRowSpec(defaults),
    };
    const view = this.#read().view;
    if (view === 'canvas')
      return taskCanvasOptionsRows({
        ...common,
        read: () => normalizeTaskCanvasSettings(this.#read().canvas),
        update: (patch) => {
          this.updateCanvas(patch);
        },
      });
    const group = this.#groupByRowSpec(defaults);
    if (view === 'kanban')
      return taskKanbanOptionsRows({
        ...common,
        group,
        read: () => normalizeTaskKanbanSettings(this.#read().kanban),
        update: (patch) => {
          this.updateKanban(patch);
        },
      });
    if (view === 'timeline')
      return taskTimelineOptionsRows({
        ...common,
        group,
        read: () => normalizeTaskTimelineSettings(this.#read().timeline),
        update: (patch) => {
          this.updateTimeline(patch);
        },
      });
    return [group, common.sort, this.#statusGroupsRowSpec()];
  }

  #showViewStatePopover(anchor: HTMLElement): void {
    if (this.#viewStatePopoverCleanup != null) {
      this.#viewStatePopoverCleanup(true);
      return;
    }

    const defaults = this.#layoutDefaults();
    const close = openViewOptionsPopover({
      host: this.#options.host.root(),
      anchor,
      rows: this.#optionRows(defaults),
      showReset: () => this.#customized(true),
      onReset: () => {
        this.#reset();
      },
      interactionOwnership: this.#options.interactionOwnership,
      onClose: () => {
        if (this.#viewStatePopoverCleanup === close) {
          this.#viewStatePopoverCleanup = null;
          this.#popoverStatuses = '';
        }
      },
    });
    this.#viewStatePopoverCleanup = close;
    this.#popoverStatuses = JSON.stringify(this.#options.statusRegistry.all());
  }

  #setTagGroupPrefixes(prefixes: string[]): void {
    const current = this.#read();
    const set = <T extends { tagGroupPrefixes?: string[] }>(settings: T): T => {
      const next = { ...settings };
      if (prefixes.length === 0) delete next.tagGroupPrefixes;
      else next.tagGroupPrefixes = prefixes;
      return next;
    };
    if (current.view === 'kanban')
      this.#updateViewState({
        ...current,
        kanban: set(normalizeTaskKanbanSettings(current.kanban)),
      });
    else if (current.view === 'timeline')
      this.#updateViewState({
        ...current,
        timeline: set(normalizeTaskTimelineSettings(current.timeline)),
      });
    else this.#updateViewState(set(current));
  }

  #groupByRowSpec(defaults: ListViewState): ViewOptionsSingleRow {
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
        const groupBy = this.#organization().groupBy;
        return labels[groupBy] ?? groupBy;
      },
      activeValue: () => this.#organization().groupBy,
      options: Object.entries(labels)
        .filter(([value]) => this.#read().view !== 'kanban' || value !== 'status')
        .map(([value, label]) => ({
          label,
          value,
          isDefault: value === defaults.groupBy,
          ...(value === 'tag' && {
            action: groupingTagsAction({
              observed: () => [
                ...(this.#options.observedTags?.() ?? []),
                ...configuredSidebarTags(this.#options.settings),
              ],
              read: () => this.#organization().tagGroupPrefixes ?? [],
              write: (prefixes) => {
                this.#setTagGroupPrefixes(prefixes);
              },
            }),
          }),
          ...this.#noteDescription(value),
        })),
      onSelect: (value) => {
        if (this.#read().view === 'timeline') {
          this.updateTimeline({ groupBy: value as TaskTimelineSettings['groupBy'] });
        } else if (this.#read().view === 'kanban') {
          this.updateKanban({ groupBy: value as TaskKanbanSettings['groupBy'] });
        } else {
          this.#updateViewState({ ...this.#read(), groupBy: value as ListViewState['groupBy'] });
        }
      },
    };
  }

  #sortByRowSpec(defaults: ListViewState): ViewOptionsSingleRow {
    const canvas = this.#read().view === 'canvas';
    const branches = (): boolean =>
      canvas && normalizeTaskCanvasSettings(this.#read().canvas).branchOrder === true;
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
        if (this.#options.statePort?.relevance() === true) return uiText('relevance');
        const { sortBy } = this.#organization();
        return `${this.#capitalize(sortBy.field)} ${sortBy.dir === 'asc' ? '↑' : '↓'}`;
      },
      activeValue: () => {
        if (branches()) return 'branches';
        return this.#options.statePort?.relevance() === true
          ? 'relevance'
          : this.#organization().sortBy.field;
      },
      options: [
        ...(this.#options.statePort?.canUseRelevance() === true
          ? [{ label: uiText('relevance'), value: 'relevance' }]
          : []),
        ...(canvas ? [{ label: uiText('branches'), value: 'branches', isDefault: true }] : []),
        ...fields.map((field) => ({
          label: () => {
            const { sortBy } = this.#organization();
            const arrow = sortBy.dir === 'asc' ? '↑' : '↓';
            return `${this.#capitalize(field)} ${!branches() && sortBy.field === field ? arrow : ''}`.trim();
          },
          value: field,
          isDefault: !canvas && field === defaults.sortBy.field,
          ...this.#noteDescription(field),
        })),
      ],
      onSelect: (value) => {
        if (value === 'relevance') {
          this.#options.statePort?.setRelevance(true);
          return;
        }
        this.#options.statePort?.setRelevance(false);
        if (canvas && value === 'branches') {
          this.updateCanvas({ branchOrder: true, sortBy: defaultTaskCanvasSettings().sortBy });
          return;
        }
        const viewState = this.#organization();
        const field = value as ListViewState['sortBy']['field'];
        // Tracked time is asked for to find where the time went, so it opens on the busiest task;
        // every other field opens ascending. Choosing the field again flips it either way.
        const opening = field === 'tracked' ? 'desc' : 'asc';
        const flipped = viewState.sortBy.dir === 'asc' ? 'desc' : 'asc';
        const dir = !branches() && viewState.sortBy.field === field ? flipped : opening;
        this.#setSort({ field, dir });
      },
    };
  }

  #noteDescription(value: string): { description?: string } {
    if (value === 'source-note')
      return { description: uiText('sourceNoteTheFileContainingTheTask') };
    if (value === 'outgoing-link')
      return {
        description: uiText('outgoingLinkWikiNotesLinkedInThe'),
      };
    return {};
  }

  #capitalize(value: ListViewState['sortBy']['field']): string {
    if (value === 'tag') return uiText('tagLabel');
    if (value === 'source-note') return uiText('sourceNote');
    if (value === 'outgoing-link') return uiText('outgoingLink');
    return uiText(value);
  }

  #statusGroupsRowSpec(): ViewOptionsMultiRow {
    const apply = (groups: TaskStatusType[] | undefined): void => {
      this.#applyStatusGroupsChange(groups);
    };
    return {
      kind: 'multi',
      icon: 'eye',
      label: uiText('show'),
      displayValue: () => this.#statusGroupsLabel(this.#read().statusGroups),
      selected: () => this.#read().statusGroups ?? ALL_STATUS_GROUPS,
      options: ALL_STATUS_GROUPS.map((value) => ({ label: TYPE_LABELS[value], value })),
      onToggle: (rawValue) => {
        const value = rawValue as TaskStatusType;
        const viewState = this.#read();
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
          active: () => statusGroupsEqual(this.#read().statusGroups, ACTIVE_STATUS_GROUPS),
        },
        {
          label: uiText('all'),
          onSelect: () => {
            apply(undefined);
          },
          active: () => normalizeStatusGroups(this.#read().statusGroups) === undefined,
        },
      ],
    };
  }

  #statusGroupsLabel(selected: TaskStatusType[] | undefined): string {
    const effective = normalizeStatusGroups(selected) ?? ALL_STATUS_GROUPS;
    if (effective.length >= 4) return uiText('all');
    if (statusGroupsEqual(effective, ACTIVE_STATUS_GROUPS)) return uiText('active');
    return uiText('valueSelected', { value: effective.length });
  }

  #applyStatusGroupsChange(groups: TaskStatusType[] | undefined): void {
    const viewState = this.#read();
    const withoutStatusGroups = { ...viewState };
    delete withoutStatusGroups.statusGroups;
    this.#updateViewState(
      groups === undefined ? withoutStatusGroups : { ...viewState, statusGroups: groups },
    );
  }
}
