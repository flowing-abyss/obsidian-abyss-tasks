import { uiText } from '../../languages/messages';
import type { StatusRegistry } from '../../status/StatusRegistry';
import type { CanvasEdge } from '../../task-lists/taskCanvasModel';
import type { TaskDependencyProjection, TaskNodeSnapshot } from '../../tasks';

import { renderStatusMarker } from '../../ui/StatusMarker';
import { renderDependencyIndicator } from '../../ui/taskDependencyPresentation';
import { createTaskRow } from '../../ui/taskTreeDisplay';
import type { CanvasGraph } from './canvasProjection';

export interface DraftRelations {
  before: TaskNodeSnapshot[];
  after: TaskNodeSnapshot[];
}
export function draftRelations(
  key: string,
  edges: readonly CanvasEdge[],
  nodes: CanvasGraph['nodes'],
): DraftRelations {
  const before: TaskNodeSnapshot[] = [],
    after: TaskNodeSnapshot[] = [];
  for (const [a, b] of edges) {
    if (a === key) {
      const target = nodes.get(b);
      if (target !== undefined) after.push(target);
    } else if (b === key) {
      const source = nodes.get(a);
      if (source !== undefined) before.push(source);
    }
  }
  return { before, after };
}
function active(task: TaskNodeSnapshot): boolean {
  return task.node.status !== 'done' && task.node.status !== 'cancelled';
}
function previewMarker(parent: HTMLElement, registry: StatusRegistry): HTMLElement {
  return renderStatusMarker(parent, {
    task: { statusSymbol: registry.defaultForType('todo')?.symbol ?? ' ' },
    registry,
    interactive: false,
    onLeftClick: () => {},
    onContextMenu: () => {},
  });
}
export function draftCard(
  parent: HTMLElement,
  registry: StatusRegistry,
  links: DraftRelations,
): HTMLElement {
  const card = parent.createDiv({ cls: 'abyss-task-card is-selected' });
  const { row, titleRow, title } = createTaskRow(card, true);
  const marker = previewMarker(row, registry);
  row.prepend(marker);
  const activeBlockedByCount = links.before.filter(active).length;
  marker.toggleClass('abyss-status-marker--blocked', activeBlockedByCount > 0);
  const badges = titleRow.createSpan({ cls: 'abyss-task-badges' });
  const indicator = renderDependencyIndicator(badges, {
    activeBlockedByCount,
    activeBlocksCount: links.after.filter(active).length,
  });
  if (indicator === undefined) badges.remove();
  else title.before(badges, titleRow.createEl('wbr'));
  title.setText(uiText('newTask'));
  return title;
}

export function previewLinks(links: DraftRelations): TaskDependencyProjection {
  const relation = (task: TaskNodeSnapshot): TaskDependencyProjection['blocks'][number] => ({
    type: 'resolved',
    dependencyId: task.node.dependencyId ?? '',
    task,
    state: active(task) ? 'active' : 'satisfied',
  });
  return {
    blockedBy: links.before.map(relation),
    blocks: links.after.map(relation),
    activeBlockedByCount: links.before.filter(active).length,
    activeBlocksCount: links.after.filter(active).length,
  };
}
