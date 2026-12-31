import type { ListViewState } from '../settings/types';
import { normalizeTaskCanvasSettings } from './taskCanvasSettings';
import { normalizeTaskKanbanSettings } from './taskKanbanSettings';
import { normalizeTaskTimelineSettings } from './taskTimelineSettings';

/** Layout organization is derived; switching never overwrites saved List preferences. */
export function taskCollectionListState(saved: ListViewState): ListViewState {
  // Keep the search request and its serialized identity independent of inactive tabs.
  const view = saved.tabs === undefined ? saved : { ...saved };
  if (view !== saved) delete view.tabs;
  let presentation: Pick<
    ListViewState,
    'groupBy' | 'sortBy' | 'dependencyFilter' | 'tagGroupPrefixes'
  >;
  if (view.view === 'canvas') {
    presentation = { groupBy: 'none', sortBy: normalizeTaskCanvasSettings(view.canvas).sortBy };
  } else if (view.view === 'kanban') presentation = normalizeTaskKanbanSettings(view.kanban);
  else if (view.view === 'timeline') presentation = normalizeTaskTimelineSettings(view.timeline);
  else return view;
  const result = { ...view, groupBy: presentation.groupBy, sortBy: presentation.sortBy };
  delete result.tagGroupPrefixes;
  if (presentation.tagGroupPrefixes !== undefined)
    result.tagGroupPrefixes = presentation.tagGroupPrefixes;
  delete result.dependencyFilter;
  if (presentation.dependencyFilter !== undefined)
    result.dependencyFilter = presentation.dependencyFilter;
  delete result.statusGroups;
  return result;
}
