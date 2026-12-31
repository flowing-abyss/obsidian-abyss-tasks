import type { AppState, ListSelection, ViewMode } from '../app/AppState';
import { listSelectionToKey, resolveListViewStateKey } from '../app/listViewState';
import type { TagRenameChange } from '../markdown/tagSyntax';
import type { CalViewType } from '../panels/calendar/calendarViewType';
import { getListViewDefaults } from '../settings/defaults';
import { normalizeTagFilters } from '../settings/tagFilters';
import { renameTagSelection } from '../settings/tagViewState';
import type { CalendarSettings, ListViewState } from '../settings/types';
import { renameFileFilters } from '../settings/viewStatePaths';

export interface PanelNavigationTransition {
  canCommit(): boolean;
  commit(): void;
  afterCommit?(): void;
}

export interface PanelNavigationActions {
  openTasks(): void;
  openList(
    selection: ListSelection,
    transition?: PanelNavigationTransition,
    onCommitted?: () => void,
  ): void;
  openCalendar(): void;
  openCalendarView(view: CalViewType): void;
  openProjects(path?: string): void;
  openRules(): void;
  openStatistics(): void;
  openSearch(): void;
  openQuickCapture(): void;
  rebaseListIdentity(selection: ListSelection): void;
}

export interface PanelNavigationCenterPort {
  calendarView(): CalViewType;
  setCalendarView(view: CalViewType): void;
  openQuickCapture(): void;
  finishProjectTableEditorBefore?(action: () => void): void;
  clearTaskSearchReveal?(): void;
}

export class PanelNavigator implements PanelNavigationActions {
  private lastTasksList: ListSelection;

  constructor(
    private readonly state: AppState,
    private readonly settings: CalendarSettings,
    private readonly center: PanelNavigationCenterPort,
    private readonly onSaveViewState: () => Promise<void> = async () => {},
  ) {
    this.lastTasksList = state.get('selectedList');
  }

  openTasks(): void {
    this.openList(this.lastTasksList);
  }

  openList(
    selection: ListSelection,
    transition?: PanelNavigationTransition,
    onCommitted?: () => void,
  ): void {
    const change = (): void => {
      if (transition?.canCommit() === false) return;
      this.state.batch(() => {
        if (transition === undefined) this.center.clearTaskSearchReveal?.();
        if (this.state.get('mode') === 'tasks') this.persistListState(this.lastTasksList);
        this.lastTasksList = selection;
        const next = this.listState(selection);
        transition?.commit();
        this.state.set('selectedList', selection);
        this.state.set('centerListViewState', next);
        this.state.set('centerFilter', '');
        this.state.set('mode', 'tasks');
      });
      transition?.afterCommit?.();
      onCommitted?.();
    };
    if (transition !== undefined && this.center.finishProjectTableEditorBefore !== undefined)
      this.center.finishProjectTableEditorBefore(change);
    else this.beforeModeChange(change);
  }

  openCalendar(): void {
    this.openCalendarView(this.center.calendarView());
  }

  openCalendarView(view: CalViewType): void {
    this.openMode('calendar', () => {
      this.center.setCalendarView(view);
    });
  }

  openRules(): void {
    this.openMode('rules');
  }

  openStatistics(): void {
    this.openMode('statistics');
  }

  openProjects(path?: string): void {
    this.openMode('projects', () => {
      if (path !== undefined) this.state.set('projectsPanel', { view: 'dashboard', path });
    });
  }

  openSearch(): void {
    this.openMode('search');
  }

  openQuickCapture(): void {
    this.center.openQuickCapture();
  }

  rebaseListIdentity(selection: ListSelection): void {
    this.state.batch(() => {
      const previous = this.lastTasksList;
      // The settings owner can already have moved the shared entry before this panel follows.
      if (
        this.state.get('mode') === 'tasks' &&
        this.listViewStates()[listSelectionToKey(selection)]?.tabs === undefined
      )
        this.storeListState(previous);
      this.moveListStateIdentity(previous, selection);
      this.lastTasksList = selection;
      this.state.set('selectedList', selection);
      this.state.set('centerListViewState', this.listState(selection));
      this.state.set('centerFilter', '');
      this.saveViewState();
    });
  }

  followTagRename(change: TagRenameChange): void {
    const ids = new Set(this.settings.tagGroups.map((g) => g.id));
    this.lastTasksList = renameTagSelection(this.lastTasksList, change, ids);
    this.state.batch(() => {
      const selection = renameTagSelection(this.state.get('selectedList'), change, ids);
      this.state.set('selectedList', selection);
      const saved = this.listState(selection);
      if (saved.tabs !== undefined) {
        this.state.set('centerListViewState', saved);
        return;
      }
      const current = this.state.get('centerListViewState');
      const filters = current.filters.map((filter) => {
        if (filter.type !== 'tag' && filter.type !== 'tag-exclude') return filter;
        const renamed = renameTagSelection({ type: 'tag', tag: filter.value }, change, ids);
        return typeof renamed === 'object' && renamed.type === 'tag'
          ? { ...filter, value: renamed.tag }
          : filter;
      });
      this.state.set('centerListViewState', {
        ...saved,
        filters: normalizeTagFilters(filters),
      });
    });
  }

  /** Leaves a deleted project list for Today without storing its state under the deleted key. */
  followNoteDelete(path: string): void {
    if (!this.isSelectedProject(path)) return;
    this.state.batch(() => {
      this.lastTasksList = 'today';
      this.state.set('selectedList', 'today');
      this.state.set('centerListViewState', this.listState('today'));
      this.state.set('centerFilter', '');
      this.saveViewState();
    });
  }

  /** The list on screen follows a rename: its `file` filters, and a renamed project's selection. */
  followNoteRename(oldPath: string, newPath: string): void {
    const renamed = renameFileFilters(this.state.get('centerListViewState'), oldPath, newPath);
    const selected = this.isSelectedProject(oldPath);
    if (renamed === undefined && !selected) return;
    this.state.batch(() => {
      if (renamed !== undefined) this.state.set('centerListViewState', renamed);
      if (selected) this.rebaseListIdentity({ type: 'project', path: newPath });
    });
  }

  private isSelectedProject(path: string): boolean {
    const selected = this.state.get('selectedList');
    return typeof selected === 'object' && selected.type === 'project' && selected.path === path;
  }

  private openMode(mode: ViewMode, prepare: () => void = () => {}): void {
    this.beforeModeChange(() => {
      this.state.batch(() => {
        if (this.state.get('mode') === 'tasks') this.persistListState(this.lastTasksList);
        prepare();
        this.state.set('mode', mode);
      });
    });
  }

  private beforeModeChange(change: () => void): void {
    if (this.state.get('mode') !== 'projects') {
      change();
      return;
    }
    if (this.center.finishProjectTableEditorBefore === undefined) change();
    else this.center.finishProjectTableEditorBefore(change);
  }

  private persistListState(selection: ListSelection): void {
    this.storeListState(selection);
    this.saveViewState();
  }

  private saveViewState(): void {
    this.onSaveViewState().catch((error: unknown) => {
      console.error('[abyss-tasks] failed to persist list view settings', error);
    });
  }

  private storeListState(selection: ListSelection): void {
    const key = resolveListViewStateKey(
      selection,
      this.settings.listViewStates,
      new Set(this.settings.tagGroups.map((g) => g.id)),
    );
    const current = this.state.get('centerListViewState');
    // Tab edits already publish to settings. An older panel must never replace a newer tab set.
    const states = this.listViewStates();
    if (states[key]?.tabs === undefined) states[key] = current;
  }

  private moveListStateIdentity(previous: ListSelection, next: ListSelection): void {
    if (typeof previous !== 'object' || typeof next !== 'object' || previous.type !== next.type) {
      return;
    }
    const previousKey = listSelectionToKey(previous);
    const nextKey = listSelectionToKey(next);
    if (previousKey === nextKey) return;
    const states = this.listViewStates();
    const previousState = states[previousKey];
    if (previousState != null) states[nextKey] = previousState;
    delete states[previousKey];
  }

  private listState(selection: ListSelection): ListViewState {
    const key = resolveListViewStateKey(
      selection,
      this.settings.listViewStates,
      new Set(this.settings.tagGroups.map((g) => g.id)),
    );
    const saved = this.settings.listViewStates?.[key];
    if (saved != null) return saved;
    const defaults = getListViewDefaults(key);
    this.listViewStates()[key] = defaults;
    return defaults;
  }

  private listViewStates(): Record<string, ListViewState> {
    this.settings.listViewStates ??= {};
    return this.settings.listViewStates;
  }
}
