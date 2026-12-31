import type { ListViewState, TaskViewTab, TaskViewTabs } from './types';

/** Pre-tab records stored one slot per layout and a single set of property filters.
 * No I/O. The next ordinary view save persists the descriptors and retires this path.
 */
export function migrateTaskViewTabs(view: ListViewState): TaskViewTabs | undefined {
  const activeId = view.view ?? 'list';
  const layouts = { kanban: view.kanban, timeline: view.timeline, canvas: view.canvas };
  const { canvasViewport } = view;
  const items: TaskViewTab[] = [];
  for (const id of ['list', 'kanban', 'timeline', 'canvas'] as const) {
    if (id === activeId) {
      items.push({ id });
      continue;
    }
    if (id === 'list') {
      const list = { ...view };
      delete list.view;
      delete list.kanban;
      delete list.timeline;
      delete list.canvas;
      delete list.canvasViewport;
      items.push({ id, state: structuredClone(list) });
      continue;
    }
    if (layouts[id] === undefined && (id !== 'canvas' || canvasViewport === undefined)) continue;
    const state: ListViewState = {
      groupBy: 'none',
      sortBy: { field: 'date', dir: 'asc' },
      filters: structuredClone(view.filters),
      view: id,
      [id]: structuredClone(layouts[id]),
      ...camera(id, view),
    };

    items.push({ id, state });
  }
  return items.length > 1 ? { activeId, items } : undefined;
}

export function legacyTabSource(base: Record<string, unknown>, id: string): unknown {
  if (id === 'list') return { sortBy: base['sortBy'] };
  if (id === 'kanban' || id === 'timeline' || id === 'canvas')
    return { [id]: base[id], ...(id === 'canvas' && { canvasViewport: base['canvasViewport'] }) };
  return undefined;
}

function camera(id: string, view: ListViewState): Pick<ListViewState, 'canvasViewport'> {
  return id === 'canvas' && view.canvasViewport !== undefined
    ? { canvasViewport: view.canvasViewport }
    : {};
}
