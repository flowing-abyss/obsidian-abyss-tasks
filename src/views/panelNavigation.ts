import type { AppState, ListSelection, ViewMode } from '../app/AppState';
import { listSelectionToKey, resolveListViewStateKey } from '../app/listViewState';
import type { TagRenameChange } from '../markdown/tagSyntax';
import type { CalViewType } from '../panels/calendar/calendarViewType';
import { getListViewDefaults } from '../settings/defaults';
import { normalizeTagFilters } from '../settings/tagFilters';
import { renameTagSelection } from '../settings/tagViewState';
import { displayedTaskView } from '../settings/taskViewTabs';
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
  private lastTasksList_abyssPrivate: ListSelection;

  constructor(
    private readonly state_abyssPrivate: AppState,
    private readonly settings_abyssPrivate: CalendarSettings,
    private readonly center_abyssPrivate: PanelNavigationCenterPort,
    private readonly onSaveViewState_abyssPrivate: () => Promise<void> = async () => {},
  ) {
    this.lastTasksList_abyssPrivate = this.state_abyssPrivate.get('selectedList');
  }

  openTasks(): void {
    this.openList(this.lastTasksList_abyssPrivate);
  }

  openList(
    selection: ListSelection,
    transition?: PanelNavigationTransition,
    onCommitted?: () => void,
  ): void {
    const change = (): void => {
      if (transition?.canCommit() === false) return;
      this.state_abyssPrivate.batch(() => {
        if (transition === undefined) this.center_abyssPrivate.clearTaskSearchReveal?.();
        if (this.state_abyssPrivate.get('mode') === 'tasks')
          this.persistListState_abyssPrivate(this.lastTasksList_abyssPrivate);
        this.lastTasksList_abyssPrivate = selection;
        const next = this.listState_abyssPrivate(selection);
        transition?.commit();
        this.state_abyssPrivate.set('selectedList', selection);
        this.state_abyssPrivate.set('centerListViewState', next);
        this.state_abyssPrivate.set('centerFilter', '');
        this.state_abyssPrivate.set('mode', 'tasks');
      });
      transition?.afterCommit?.();
      onCommitted?.();
    };
    if (
      transition !== undefined &&
      this.center_abyssPrivate.finishProjectTableEditorBefore !== undefined
    )
      this.center_abyssPrivate.finishProjectTableEditorBefore(change);
    else this.beforeModeChange_abyssPrivate(change);
  }

  openCalendar(): void {
    this.openCalendarView(this.center_abyssPrivate.calendarView());
  }

  openCalendarView(view: CalViewType): void {
    this.openMode_abyssPrivate('calendar', () => {
      this.center_abyssPrivate.setCalendarView(view);
    });
  }

  openRules(): void {
    this.openMode_abyssPrivate('rules');
  }

  openStatistics(): void {
    this.openMode_abyssPrivate('statistics');
  }

  openProjects(path?: string): void {
    this.openMode_abyssPrivate('projects', () => {
      if (path !== undefined)
        this.state_abyssPrivate.set('projectsPanel', { view: 'dashboard', path });
    });
  }

  openSearch(): void {
    this.openMode_abyssPrivate('search');
  }

  openQuickCapture(): void {
    this.center_abyssPrivate.openQuickCapture();
  }

  rebaseListIdentity(selection: ListSelection): void {
    this.state_abyssPrivate.batch(() => {
      const previous = this.lastTasksList_abyssPrivate;
      // The settings owner can already have moved the shared entry before this panel follows.
      if (
        this.state_abyssPrivate.get('mode') === 'tasks' &&
        (typeof previous !== 'object' ||
          this.listViewStates_abyssPrivate()[listSelectionToKey(selection)] === undefined)
      )
        this.storeListState_abyssPrivate(previous);
      this.moveListStateIdentity_abyssPrivate(previous, selection);
      this.lastTasksList_abyssPrivate = selection;
      this.state_abyssPrivate.set('selectedList', selection);
      this.state_abyssPrivate.set(
        'centerListViewState',
        displayedTaskView(
          this.listState_abyssPrivate(selection),
          this.state_abyssPrivate.get('centerListViewState'),
        ),
      );
      this.state_abyssPrivate.set('centerFilter', '');
      this.saveViewState_abyssPrivate();
    });
  }

  followTagRename(change: TagRenameChange): void {
    const ids = new Set(this.settings_abyssPrivate.tagGroups.map((g) => g.id));
    this.lastTasksList_abyssPrivate = renameTagSelection(
      this.lastTasksList_abyssPrivate,
      change,
      ids,
    );
    this.state_abyssPrivate.batch(() => {
      const selection = renameTagSelection(
        this.state_abyssPrivate.get('selectedList'),
        change,
        ids,
      );
      this.state_abyssPrivate.set('selectedList', selection);
      const saved = this.listState_abyssPrivate(selection);
      const current = this.state_abyssPrivate.get('centerListViewState');
      if (saved.tabs !== undefined) {
        this.state_abyssPrivate.set('centerListViewState', displayedTaskView(saved, current));
        return;
      }
      const filters = current.filters.map((filter) => {
        if (filter.type !== 'tag' && filter.type !== 'tag-exclude') return filter;
        const renamed = renameTagSelection({ type: 'tag', tag: filter.value }, change, ids);
        return typeof renamed === 'object' && renamed.type === 'tag'
          ? { ...filter, value: renamed.tag }
          : filter;
      });
      this.state_abyssPrivate.set('centerListViewState', {
        ...saved,
        filters: normalizeTagFilters(filters),
      });
    });
  }

  /** Leaves a deleted project list for Today without storing its state under the deleted key. */
  followNoteDelete(path: string): void {
    if (!this.isSelectedProject_abyssPrivate(path)) return;
    this.state_abyssPrivate.batch(() => {
      this.lastTasksList_abyssPrivate = 'today';
      this.state_abyssPrivate.set('selectedList', 'today');
      this.state_abyssPrivate.set('centerListViewState', this.listState_abyssPrivate('today'));
      this.state_abyssPrivate.set('centerFilter', '');
      this.saveViewState_abyssPrivate();
    });
  }

  /** The list on screen follows a rename: its `file` filters, and a renamed project's selection. */
  followNoteRename(oldPath: string, newPath: string): void {
    const renamed = renameFileFilters(
      this.state_abyssPrivate.get('centerListViewState'),
      oldPath,
      newPath,
    );
    const selected = this.isSelectedProject_abyssPrivate(oldPath);
    if (renamed === undefined && !selected) return;
    this.state_abyssPrivate.batch(() => {
      if (renamed !== undefined) this.state_abyssPrivate.set('centerListViewState', renamed);
      if (selected) this.rebaseListIdentity({ type: 'project', path: newPath });
    });
  }

  private isSelectedProject_abyssPrivate(path: string): boolean {
    const selected = this.state_abyssPrivate.get('selectedList');
    return typeof selected === 'object' && selected.type === 'project' && selected.path === path;
  }

  private openMode_abyssPrivate(mode: ViewMode, prepare: () => void = () => {}): void {
    this.beforeModeChange_abyssPrivate(() => {
      this.state_abyssPrivate.batch(() => {
        if (this.state_abyssPrivate.get('mode') === 'tasks')
          this.persistListState_abyssPrivate(this.lastTasksList_abyssPrivate);
        prepare();
        this.state_abyssPrivate.set('mode', mode);
      });
    });
  }

  private beforeModeChange_abyssPrivate(change: () => void): void {
    if (this.state_abyssPrivate.get('mode') !== 'projects') {
      change();
      return;
    }
    if (this.center_abyssPrivate.finishProjectTableEditorBefore === undefined) change();
    else this.center_abyssPrivate.finishProjectTableEditorBefore(change);
  }

  private persistListState_abyssPrivate(selection: ListSelection): void {
    if (this.storeListState_abyssPrivate(selection)) this.saveViewState_abyssPrivate();
  }

  private saveViewState_abyssPrivate(): void {
    this.onSaveViewState_abyssPrivate().catch((error: unknown) => {
      console.error('[abyss-tasks] failed to persist list view settings', error);
    });
  }

  private storeListState_abyssPrivate(selection: ListSelection): boolean {
    const key = resolveListViewStateKey(
      selection,
      this.settings_abyssPrivate.listViewStates,
      new Set(this.settings_abyssPrivate.tagGroups.map((g) => g.id)),
    );
    const current = this.state_abyssPrivate.get('centerListViewState');
    // Tab edits already publish to settings. An older panel must never replace a newer tab set.
    const states = this.listViewStates_abyssPrivate();
    if (states[key] !== undefined) return false;
    states[key] = current;
    return true;
  }

  private moveListStateIdentity_abyssPrivate(previous: ListSelection, next: ListSelection): void {
    if (typeof previous !== 'object' || typeof next !== 'object' || previous.type !== next.type) {
      return;
    }
    const previousKey = listSelectionToKey(previous);
    const nextKey = listSelectionToKey(next);
    if (previousKey === nextKey) return;
    const states = this.listViewStates_abyssPrivate();
    const previousState = states[previousKey];
    if (previousState != null) states[nextKey] = previousState;
    delete states[previousKey];
  }

  private listState_abyssPrivate(selection: ListSelection): ListViewState {
    const key = resolveListViewStateKey(
      selection,
      this.settings_abyssPrivate.listViewStates,
      new Set(this.settings_abyssPrivate.tagGroups.map((g) => g.id)),
    );
    return this.settings_abyssPrivate.listViewStates?.[key] ?? getListViewDefaults(key);
  }

  private listViewStates_abyssPrivate(): Record<string, ListViewState> {
    this.settings_abyssPrivate.listViewStates ??= {};
    return this.settings_abyssPrivate.listViewStates;
  }
}
