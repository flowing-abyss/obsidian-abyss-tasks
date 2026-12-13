import type {
  CalendarProjectionSources,
  CalendarTaskSource,
} from '../application/TaskApplicationApi';
import { taskSnapshotWithStatuses } from '../domain/cloneTaskSnapshot';
import {
  stableTaskOrder,
  type LocalDate,
  type SubtaskSnapshot,
  type TaskNodeRef,
  type TaskSnapshot,
} from '../domain/types';
import { calendarDatesForPlanning, calendarRangeForPlanning, TaskDateIndex } from './TaskDateIndex';

function targetPath(target: TaskNodeRef): readonly number[] {
  const path: number[] = [];
  let current = target;
  while (current.type === 'subtask') {
    path.push(current.ref.relativeLine);
    current = current.ref.parent;
  }
  path.reverse();
  return path;
}

function stableCalendarSourceOrder(left: CalendarTaskSource, right: CalendarTaskSource): number {
  const rootOrder = stableTaskOrder(left.root, right.root);
  if (rootOrder !== 0) return rootOrder;
  const leftPath = targetPath(left.target);
  const rightPath = targetPath(right.target);
  const shared = Math.min(leftPath.length, rightPath.length);
  for (let index = 0; index < shared; index++) {
    const leftPart = leftPath[index];
    const rightPart = rightPath[index];
    if (leftPart === undefined || rightPart === undefined) continue;
    const order = leftPart - rightPart;
    if (order !== 0) return order;
  }
  return leftPath.length - rightPath.length;
}

function calendarSources(tasks: readonly TaskSnapshot[]): readonly CalendarTaskSource[] {
  const sources: CalendarTaskSource[] = [];
  const visit = (root: TaskSnapshot, subtasks: readonly SubtaskSnapshot[]): void => {
    for (const node of subtasks) {
      const target: TaskNodeRef = { type: 'subtask', ref: node.ref };
      sources.push({ root, target, node });
      visit(root, node.subtasks);
    }
  };
  for (const root of tasks) {
    sources.push({ root, target: { type: 'task', ref: root.ref }, node: root });
    visit(root, root.subtasks);
  }
  return sources;
}

function activeRecurringSources(
  sources: readonly CalendarTaskSource[],
): readonly CalendarTaskSource[] {
  return sources.filter(
    ({ node }) =>
      node.recurrence !== undefined && (node.status === 'open' || node.status === 'in-progress'),
  );
}

/** Dated occurrences and active recurrence owners share one source graph per file. */
export class TaskCalendarIndex {
  private readonly dates = new TaskDateIndex<CalendarTaskSource>(
    (source) => calendarDatesForPlanning(source.node.planning),
    (source) => calendarRangeForPlanning(source.node.planning),
  );
  private readonly recurring = new Map<string, readonly CalendarTaskSource[]>();

  updateFile(filePath: string, tasks: readonly TaskSnapshot[]): void {
    const sources = calendarSources(tasks);
    this.dates.updateFile(filePath, sources);
    const recurring = activeRecurringSources(sources);
    if (recurring.length > 0) this.recurring.set(filePath, recurring);
    else this.recurring.delete(filePath);
  }

  clear(): void {
    this.dates.clear();
    this.recurring.clear();
  }

  project(dates: readonly LocalDate[]): CalendarProjectionSources {
    const seen = new Set<CalendarTaskSource>();
    for (const date of dates) {
      for (const source of this.dates.get(date)) seen.add(source);
    }
    const copies = new Map<TaskSnapshot | SubtaskSnapshot, TaskSnapshot | SubtaskSnapshot>();
    const cloneSource = (source: CalendarTaskSource): CalendarTaskSource => {
      const root =
        copies.get(source.root) ?? taskSnapshotWithStatuses(source.root, undefined, copies);
      const node = copies.get(source.node);
      if (node === undefined || !('source' in root))
        throw new Error('calendar-source-node-missing');
      const target: TaskNodeRef =
        'source' in node ? { type: 'task', ref: root.ref } : { type: 'subtask', ref: node.ref };
      return { root, target, node };
    };
    return {
      materialized: [...seen].sort(stableCalendarSourceOrder).map(cloneSource),
      recurringSources: [...this.recurring.values()]
        .flat()
        .sort(stableCalendarSourceOrder)
        .map(cloneSource),
    };
  }
}
