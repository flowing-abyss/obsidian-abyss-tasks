import type { CalendarSettings, ListViewState, ProjectsSettings, TaskStatusDef } from './types';

/** Keep live list objects shared with navigation while removing only this definition's references. */
export function removeTaskStatusViewState(
  settings: CalendarSettings,
  status: Pick<TaskStatusDef, 'id' | 'symbol'>,
): void {
  for (const saved of Object.values(settings.listViewStates ?? {})) {
    for (const view of [saved, ...(saved.tabs?.items ?? []).map((tab) => tab.state)]) {
      if (view !== undefined) clearStatus(view, status);
    }
  }
}

function clearStatus(view: ListViewState, status: Pick<TaskStatusDef, 'id' | 'symbol'>): void {
  view.filters = view.filters.filter(
    (filter) => filter.type !== 'status' || filter.value !== status.symbol,
  );
  for (const layout of [view.kanban, view.timeline, view.canvas]) {
    if (layout !== undefined)
      layout.hiddenStatuses = layout.hiddenStatuses.filter((id) => id !== status.id);
  }
  if (view.kanban !== undefined) {
    view.kanban.collapsedColumns = view.kanban.collapsedColumns.filter(
      (key) => key !== `status:${status.id}`,
    );
  }
}

/** Raw frontmatter values and collapse keys for other fields retain their independent meaning. */
export function removeProjectStatusViewState(projects: ProjectsSettings, id: string): void {
  const key = `id:${id}`;
  const group = JSON.stringify(['status', key]);
  for (const view of [projects.table, projects.kanban, projects.timeline]) {
    if (view !== undefined)
      view.hiddenStatuses = view.hiddenStatuses.filter((value) => value !== key);
  }
  for (const view of [projects.table, projects.timeline]) {
    if (view?.collapsedGroups !== undefined)
      view.collapsedGroups = view.collapsedGroups.filter((value) => value !== group);
  }
  if (projects.kanban !== undefined) {
    projects.kanban.collapsedColumns = projects.kanban.collapsedColumns.filter(
      (value) => value !== key,
    );
    delete projects.kanban.manualOrder[key];
  }
}
