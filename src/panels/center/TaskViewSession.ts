import type { AppState, ListSelection } from '../../app/AppState';
import { listSelectionToKey, resolveListViewStateKey } from '../../app/listViewState';
import { uiText } from '../../languages/messages';
import type { TagRenameChange } from '../../markdown/tagSyntax';
import { getListViewDefaults } from '../../settings/defaults';
import { renameTagSelection } from '../../settings/tagViewState';
import { activeTaskViewId, displayedTaskView } from '../../settings/taskViewTabs';
import type { CalendarSettings, ListViewState } from '../../settings/types';
import type { CanvasViewport } from '../../task-lists/taskCanvasSettings';
import { runAsyncAction } from '../../ui/runAsyncAction';

export interface ListViewControlsStatePort {
  read(): ListViewState;
  write(next: ListViewState): void;
  relevance(): boolean;
  setRelevance(value: boolean): void;
  canUseRelevance(): boolean;
}

export interface TaskViewSessionOptions {
  readonly state: AppState;
  readonly statePort?: ListViewControlsStatePort;
  readonly listContext?: () =>
    | {
        readonly selection: ListSelection;
        readonly view: ListViewState;
        changed(next: ListViewState): void;
      }
    | undefined;
  readonly settings: CalendarSettings;
  readonly saveViewState: () => Promise<void>;
}

export type SourceRename = TagRenameChange | { oldPath: string; path: string };

/** Resolve edits against the latest preferences for the visible tab, even across panels. */
export class TaskViewSession {
  private camera_abyssPrivate?: { key: string; selection: ListSelection };

  constructor(private readonly options_abyssPrivate: TaskViewSessionOptions) {}

  selection(): ListSelection {
    return (
      this.options_abyssPrivate.listContext?.()?.selection ??
      this.options_abyssPrivate.state.get('selectedList')
    );
  }

  savedKey(selection = this.selection()): string {
    if (this.options_abyssPrivate.statePort !== undefined) return 'all';
    const { settings } = this.options_abyssPrivate;
    if (typeof selection === 'string' || selection.type === 'project')
      return listSelectionToKey(selection);
    return resolveListViewStateKey(
      selection,
      settings.listViewStates,
      new Set(settings.tagGroups.map((g) => g.id)),
    );
  }

  displayed(): ListViewState {
    return (
      this.options_abyssPrivate.statePort?.read() ??
      this.options_abyssPrivate.listContext?.()?.view ??
      this.options_abyssPrivate.state.get('centerListViewState')
    );
  }

  read(): ListViewState {
    const displayed = this.displayed();
    if (this.options_abyssPrivate.statePort !== undefined) return displayed;
    const saved = this.options_abyssPrivate.settings.listViewStates?.[this.savedKey()];
    return saved === undefined ? displayed : displayedTaskView(saved, displayed);
  }

  initialize(): void {
    if (
      this.options_abyssPrivate.statePort !== undefined ||
      this.options_abyssPrivate.listContext?.() !== undefined
    )
      return;
    const key = this.savedKey();
    this.options_abyssPrivate.state.set(
      'centerListViewState',
      this.options_abyssPrivate.settings.listViewStates?.[key] ?? getListViewDefaults(key),
    );
  }

  refresh(view: ListViewState): void {
    const context = this.options_abyssPrivate.listContext?.();
    if (context !== undefined) context.changed(view);
    else if (this.options_abyssPrivate.statePort === undefined)
      this.options_abyssPrivate.state.set('centerListViewState', view);
  }

  write(change: ListViewState, editingTabs = false): boolean {
    const { statePort, settings, saveViewState } = this.options_abyssPrivate;
    if (statePort !== undefined) {
      statePort.write(change);
      return true;
    }
    const key = this.savedKey();
    if (!editingTabs && activeTaskViewId(change) !== activeTaskViewId(this.displayed())) {
      // The visible tab was deleted in another panel. Never edit its replacement.
      this.refresh(settings.listViewStates?.[key] ?? getListViewDefaults(key));
      return false;
    }
    settings.listViewStates ??= {};
    settings.listViewStates[key] = change;
    runAsyncAction(saveViewState(), uiText('couldNotSaveListViewState'));
    this.refresh(change);
    return true;
  }

  followSourceRename(change: SourceRename): void {
    const camera = this.camera_abyssPrivate;
    if (camera === undefined) return;
    const { selection } = camera;
    if (typeof selection === 'string') return;
    if ('oldPath' in change) {
      if (selection.type !== 'project' || selection.path !== change.oldPath) return;
      camera.selection = { type: 'project', path: change.path };
    } else {
      const ids = new Set(this.options_abyssPrivate.settings.tagGroups.map((group) => group.id));
      camera.selection = renameTagSelection(selection, change, ids);
    }
    camera.key = this.savedKey(camera.selection);
  }

  /** The surface can flush after another tab has mounted. Do not notify and repaint on a pan. */
  canvasCamera(): { viewport: CanvasViewport | undefined; save(position: CanvasViewport): void } {
    const selection = this.selection();
    const camera = { selection, key: this.savedKey(selection) };
    this.camera_abyssPrivate = camera;
    const id = activeTaskViewId(this.displayed());
    const { settings, saveViewState } = this.options_abyssPrivate;
    const owner = (): ListViewState | undefined => {
      const saved = settings.listViewStates?.[camera.key];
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
}
