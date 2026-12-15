import type { TaskStatusDef } from '../../settings/types';
import type { CanvasEdge } from '../../task-lists/taskCanvasModel';
import type { TaskCanvasSettings } from '../../task-lists/taskCanvasSettings';
import { isActiveTaskNode } from '../../task-lists/taskNodeMembership';
import {
  sameTaskNodeRef,
  taskNodeRootRef,
  taskNodeSourceLine,
  taskTreeNodes,
  type TaskApplicationApi,
  type TaskDependencyRelation,
  type TaskNodeRef,
  type TaskNodeSnapshot,
} from '../../tasks';

export interface CanvasGraph {
  readonly nodes: ReadonlyMap<string, TaskNodeSnapshot>;
  readonly edges: readonly CanvasEdge[];
  readonly issues: ReadonlySet<string>;
  readonly blocked: ReadonlySet<string>;
  readonly children: ReadonlyMap<string, readonly string[]>;
  readonly outside?: ReadonlySet<string>;
  readonly reveal?: string;
}

export function canvasKey(task: TaskNodeSnapshot): string {
  return `${task.root.ref.filePath}:${taskNodeSourceLine(task.target)}`;
}

export function showInCanvasTray(
  settings: TaskCanvasSettings,
  task: TaskNodeSnapshot | undefined,
): boolean {
  return (
    settings.showUnlinked &&
    task !== undefined &&
    (settings.unlinkedFilter === 'all' || isActiveTaskNode(task.node))
  );
}

/** Search and creation can refer to an exact task excluded by the current list. */
export function resolveCanvasTask(
  queries: TaskApplicationApi['queries'] | undefined,
  target: TaskNodeRef,
): TaskNodeSnapshot | undefined {
  const resolved = queries?.resolve(taskNodeRootRef(target));
  if (resolved?.type !== 'exact') return;
  for (const task of taskTreeNodes(resolved.task))
    if (sameTaskNodeRef(task.target, target)) return task;
  return undefined;
}

class Projection implements CanvasGraph {
  readonly nodes = new Map<string, TaskNodeSnapshot>();
  readonly edges: CanvasEdge[] = [];
  readonly issues = new Set<string>();
  readonly blocked = new Set<string>();
  readonly children = new Map<string, string[]>();
  readonly outside = new Set<string>();
  reveal?: string;

  constructor(private readonly hidden: ReadonlySet<string>) {}

  include(task: TaskNodeSnapshot, outside = false): string | undefined {
    if (this.hidden.has(task.node.statusSymbol)) return;
    const key = canvasKey(task);
    const previous = this.nodes.get(key);
    if (previous === undefined) {
      this.nodes.set(key, task);
      if (outside) this.outside.add(key);
    } else if (!sameTaskNodeRef(previous.target, task.target)) {
      this.issues.add(key);
      return;
    }
    return key;
  }

  // Most links connect cards already in the filtered collection. Read their
  // identities without cloning both task trees for every edge.
  connect(key: string, refs: ReadonlyArray<TaskNodeRef | undefined>): boolean {
    const sources: string[] = [];
    for (const ref of refs) {
      if (ref === undefined) return false;
      const source = `${taskNodeRootRef(ref).filePath}:${taskNodeSourceLine(ref)}`;
      const node = this.nodes.get(source);
      if (node === undefined || !sameTaskNodeRef(node.target, ref)) return false;
      sources.push(source);
    }
    for (const source of sources) {
      if (source === key) this.issues.add(key);
      else this.edges.push([source, key]);
    }
    return true;
  }

  expand(
    key: string,
    queries: TaskApplicationApi['queries'] | undefined,
    task: TaskNodeSnapshot,
  ): void {
    for (const entry of queries?.dependencies(task.target).blockedBy ?? [])
      this.prerequisite(key, entry);
  }

  private prerequisite(key: string, entry: TaskDependencyRelation): void {
    if (entry.type !== 'resolved') {
      this.issues.add(key);
      return;
    }
    const source = this.include(entry.task, true);
    if (source === undefined || source === key) this.issues.add(key);
    else this.edges.push([source, key]);
  }

  expandProjectRoots(): void {
    for (const task of this.nodes.values()) {
      if (task.target.type !== 'task' || task.node.subtasks.length === 0) continue;
      for (const child of taskTreeNodes(task.root)) this.include(child);
    }
  }

  // The inspector owns unlinked descendants. Keep linked subtasks on the graph.
  foldChildren(reveal?: TaskNodeSnapshot): void {
    const cards = new Set([...this.edges.flat(), ...this.issues]);
    for (const [key, task] of this.nodes) {
      if (task === reveal || cards.has(key) || task.target.type === 'task') continue;
      const owner = this.owner(task, cards);
      if (owner === undefined) continue;
      const children = this.children.get(owner) ?? [];
      children.push(key);
      this.children.set(owner, children);
    }
  }

  private owner(task: TaskNodeSnapshot, cards: ReadonlySet<string>): string | undefined {
    let target = task.target;
    let owner: string | undefined;
    while (target.type === 'subtask') {
      target = target.ref.parent;
      const key = `${task.root.ref.filePath}:${taskNodeSourceLine(target)}`;
      if (!this.nodes.has(key)) break;
      owner = key;
      if (cards.has(key)) break;
    }
    return owner;
  }
}

function collectLinks(graph: Projection, queries: TaskApplicationApi['queries'] | undefined): void {
  const outgoing = new Map<string, number>();
  // Map iteration includes newly discovered predecessors. Each is inspected once,
  // even when a note contains a cycle or several branches share the same task.
  for (const [key, task] of graph.nodes) {
    if (task.node.dependsOn.length === 0 && task.node.dependencyId === undefined) continue;
    const deps = queries?.dependencyLinks(task.target);
    if (deps?.blockedBy.length !== new Set(task.node.dependsOn).size) {
      graph.issues.add(key);
      graph.blocked.add(key);
      continue;
    }
    if (deps.activeBlockedByCount > 0) graph.blocked.add(key);
    outgoing.set(key, deps.blocksCount);
    if (!graph.connect(key, deps.blockedBy)) graph.expand(key, queries, task);
  }
  checkOutgoing(graph, outgoing);
}

// An ambiguous ID can appear in both owners' outgoing lists. Only the dependent
// resolves the owner, so no outgoing-only relation is drawn or silently dropped.
function checkOutgoing(graph: Projection, outgoing: Map<string, number>): void {
  for (const [a] of graph.edges) outgoing.set(a, (outgoing.get(a) ?? 0) - 1);
  for (const [key, missing] of outgoing) {
    if (missing !== 0) graph.issues.add(key);
  }
}

/** Respect collection order and expand project roots before classifying child cards. */
export function projectCanvas(
  tasks: readonly TaskNodeSnapshot[],
  queries: TaskApplicationApi['queries'] | undefined,
  settings: TaskCanvasSettings,
  scope: { statuses: readonly TaskStatusDef[]; projectRoots?: boolean; reveal?: TaskNodeSnapshot },
): CanvasGraph {
  const hidden = new Set(
    scope.statuses.filter((s) => settings.hiddenStatuses.includes(s.id)).map((s) => s.symbol),
  );
  if (hidden.has('x')) hidden.add('X');
  const graph = new Projection(hidden);
  for (const task of tasks) graph.include(task);
  if (scope.projectRoots === true) graph.expandProjectRoots();
  if (scope.reveal !== undefined) {
    const key = canvasKey(scope.reveal);
    graph.nodes.set(key, scope.reveal);
    if (!showInCanvasTray(settings, scope.reveal)) graph.reveal = key;
  }
  collectLinks(graph, queries);
  graph.foldChildren(scope.reveal);
  return graph;
}
