import type { ListSelection, ViewMode } from '../app/AppState';
import { resolveListViewStateKey } from '../app/listViewState';
import { uiMessage } from '../i18n/uiMessages';
import { noteNameOfPath } from '../markdown/noteName';

/** The static tab title on desktop; the phone view header shows the panel title instead. */
export const PANEL_DISPLAY_TEXT = 'Abyss Tasks';

export interface PanelTitleGroup {
  readonly id: string;
  readonly name: string;
  readonly origin?: 'configured' | 'discovered';
}

/**
 * The heading of the tasks list for one selection, as the center panel and the phone header show
 * it. Persisted state may carry a selection this build does not know; that reads as "Tasks".
 */
export function listSelectionTitle(
  selection: ListSelection,
  groups: readonly PanelTitleGroup[],
): string {
  if (typeof selection === 'string') {
    switch (selection) {
      case 'inbox':
        return uiMessage('Inbox');
      case 'today':
        return uiMessage('Today');
      case 'upcoming':
        return uiMessage('Upcoming');
      default:
        return uiMessage('Tasks');
    }
  }
  switch (selection.type) {
    case 'tag':
      return selection.tag;
    case 'project':
      return noteNameOfPath(selection.path);
    case 'group':
      return groupTitle(selection.groupId, groups);
    default:
      return uiMessage('Tasks');
  }
}

/**
 * The phone title follows the open list or project; the overview keeps its mode name.
 */
export function panelTitle(mode: ViewMode, listTitle: () => string, projectPath?: string): string {
  switch (mode) {
    case 'tasks':
      return listTitle();
    case 'calendar':
      return uiMessage('Calendar');
    case 'projects':
      return projectPath === undefined ? uiMessage('Projects') : noteNameOfPath(projectPath);
    case 'statistics':
      return uiMessage('Analysis');
    case 'search':
      return uiMessage('Search');
  }
}

function groupTitle(groupId: string, groups: readonly PanelTitleGroup[]): string {
  const configuredIds = new Set(
    groups.filter((group) => group.origin !== 'discovered').map((group) => group.id),
  );
  const key = resolveListViewStateKey({ type: 'group', groupId }, undefined, configuredIds);
  return (
    (
      groups.find((group) => group.id === groupId) ??
      groups.find(
        (group) =>
          group.origin === 'discovered' &&
          resolveListViewStateKey(
            { type: 'group', groupId: group.id },
            undefined,
            configuredIds,
          ) === key,
      )
    )?.name ?? uiMessage('Group')
  );
}
