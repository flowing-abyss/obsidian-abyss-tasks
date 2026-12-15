import { Notice } from 'obsidian';
import { canvasTail, type CanvasEdge, type CanvasSite } from '../../task-lists/taskCanvasModel';
import {
  editTaskDependencies,
  hierarchyWouldCycle,
  sameTaskNodeRef,
  taskNodeAtSourcePath,
  taskNodeRootRef,
  taskNodeSourceLine,
  type TaskApplicationApi,
  type TaskCommand,
  type TaskCommandResult,
  type TaskDependencyRelation,
  type TaskNodeRef,
  type TaskNodeSnapshot,
} from '../../tasks';
import { presentTaskCommandResult } from '../../ui/taskCommandResult';
import { canvasKey, type CanvasGraph } from './canvasProjection';

export interface CanvasEdit {
  graph: CanvasGraph;
  key: string;
  site: CanvasSite;
  next: readonly CanvasEdge[];
  parent?: string;
  created?: TaskNodeSnapshot;
  shift?: boolean;
}

export type CanvasUndo = Parameters<typeof editTaskDependencies>[1];
export interface CanvasResult {
  key: string;
  target?: TaskNodeRef;
  undo?: CanvasUndo;
  rebase?: (edit: CanvasUndo) => CanvasUndo;
}

type Applied = Extract<Awaited<ReturnType<typeof editTaskDependencies>>, { type: 'ok' }>;
type Target = (key: string) => TaskNodeRef | undefined;
interface Plan {
  source: TaskNodeRef;
  parent: TaskNodeRef | undefined;
  change: CanvasUndo;
}

const unlinked = 'The new task was saved without its links. Check the note before retrying.';

function difference(before: readonly CanvasEdge[], after: readonly CanvasEdge[]): CanvasEdge[] {
  const ids = new Set(after.map((edge) => JSON.stringify(edge)));
  return before.filter((edge) => !ids.has(JSON.stringify(edge)));
}

function location(target: TaskNodeRef): string {
  return `${taskNodeRootRef(target).filePath}:${taskNodeSourceLine(target)}`;
}

/** Prepending can shift the captured roots in the destination note. Follow only
 * a proven relocation of the same block, including the entire subtask path. */
function resolveCreatedNeighbor(
  api: TaskApplicationApi,
  task: TaskNodeSnapshot,
): TaskNodeRef | undefined {
  const resolved = api.queries.resolve(task.root.ref);
  if (resolved.type === 'exact') return task.target;
  if (resolved.type !== 'rebased' || resolved.evidence !== 'byte-identical-relocation') return;
  const node = taskNodeAtSourcePath(resolved.current, task.target);
  if (node === undefined) return;
  return 'source' in node ? { type: 'task', ref: node.ref } : { type: 'subtask', ref: node.ref };
}

function capture(api: TaskApplicationApi, { graph, key, created }: CanvasEdit): Target {
  const captured = new Map<string, TaskNodeRef>();
  return (id) => {
    if (created !== undefined && id === key) return created.target;
    const saved = captured.get(id);
    if (saved !== undefined) return saved;
    const task = graph.nodes.get(id);
    if (task === undefined) return;
    const target =
      created?.root.ref.filePath === task.root.ref.filePath
        ? resolveCreatedNeighbor(api, task)
        : task.target;
    if (target !== undefined) captured.set(id, target);
    return target;
  };
}

function resolveEdges(edges: readonly CanvasEdge[], target: Target): CanvasUndo['add'] | undefined {
  const pairs = [];
  for (const [a, b] of edges) {
    const blocker = target(a),
      dependent = target(b);
    if (blocker === undefined || dependent === undefined) return;
    pairs.push({ blocker, dependent });
  }
  return pairs;
}

function prepare(target: Target, edit: CanvasEdit): Plan | undefined {
  const source = target(edit.key);
  if (source === undefined) return;
  const parent = edit.parent === undefined ? undefined : target(edit.parent);
  if ((edit.site.kind === 'kid') !== (parent !== undefined)) return;
  if (parent !== undefined && hierarchyWouldCycle(source, parent)) return;
  const remove = resolveEdges(difference(edit.graph.edges, edit.next), target);
  const add = resolveEdges(difference(edit.next, edit.graph.edges), target);
  if (remove === undefined || add === undefined) return;
  return { source, parent, change: { remove, add } };
}

interface Neighbors {
  before: string[];
  after: string[];
}

// Shift derives attachment points from every branch leaf. A parallel drop
// also depends on the anchor, which may have filtered links of its own.
function neighborhoods({ graph, key, site, shift, created }: CanvasEdit): Map<string, Neighbors> {
  const keys = shift === true ? canvasTail(graph.edges, key) : new Set([key]);
  if (created !== undefined) keys.delete(key);
  if (site.kind === 'parallel') keys.add(site.key);
  const expected = new Map<string, Neighbors>();
  for (const id of keys) expected.set(id, { before: [], after: [] });
  for (const [a, b] of graph.edges) {
    expected.get(a)?.after.push(b);
    expected.get(b)?.before.push(a);
  }
  return expected;
}

function confirmedNeighbors(
  target: Target,
  keys: string[],
  links: readonly TaskDependencyRelation[],
): TaskNodeRef[] | undefined {
  if (keys.length !== links.length) return;
  const actual = new Map<string, TaskNodeRef>();
  for (const link of links) {
    if (link.type !== 'resolved') return;
    actual.set(canvasKey(link.task), link.task.target);
  }
  const captured: TaskNodeRef[] = [];
  for (const key of keys) {
    const expected = target(key);
    if (expected === undefined) return;
    const current = actual.get(location(expected));
    if (current === undefined || !sameTaskNodeRef(expected, current)) return;
    captured.push(expected);
  }
  return captured;
}

// Another note can start waiting on a task without changing its own revision.
// Carry the captured refs into the write so publication checks the same graph.
function neighborhoodGuard(
  api: TaskApplicationApi,
  edit: CanvasEdit,
  target: Target,
): CanvasUndo['guard'] {
  const { graph, site } = edit;
  if (site.kind === 'link' || site.kind === 'cut') return [];
  const guard = [];
  for (const [key, { before, after }] of neighborhoods(edit)) {
    const ref = target(key);
    if (ref === undefined || graph.issues.has(key)) return;
    const deps = api.queries.dependencies(ref);
    const blockers = confirmedNeighbors(target, before, deps.blockedBy);
    const dependents = confirmedNeighbors(target, after, deps.blocks);
    if (blockers === undefined || dependents === undefined) return;
    guard.push({ target: ref, blockers, dependents });
  }
  return guard;
}

function incompleteLinks(files: readonly string[]): void {
  const paths = [...new Set(files)];
  const notes = paths.length === 0 ? 'the affected notes' : paths.slice(0, 2).join(' and ');
  const extra = paths.length > 2 ? ` (+${paths.length - 2} more)` : '';
  new Notice(`Some links could not be restored. Check ${notes}${extra} before retrying.`);
}

async function applyLinks(
  api: TaskApplicationApi,
  edit: CanvasUndo,
  created = false,
): Promise<Applied | undefined | null> {
  const result = await editTaskDependencies(api, edit);
  if (result.type === 'ok') return result;
  if (result.type === 'partial') {
    incompleteLinks(result.files);
    console.error('[abyss-tasks] Canvas dependency edit incomplete', result.files);
  } else if (created) new Notice(unlinked);
  else presentTaskCommandResult(result.result);
  // An exact inverse rejected as stale or cyclic cannot be replayed as-is.
  // Retain a retryable I/O failure, but let older independent edits be undone.
  return result.type === 'failed' && result.result.type !== 'io-error' ? null : undefined;
}

export async function undoCanvasLinks(
  api: TaskApplicationApi,
  change: CanvasUndo,
): Promise<Pick<Applied, 'undo' | 'rebase'> | undefined | null> {
  return applyLinks(api, change);
}

async function reportFailure(
  api: TaskApplicationApi,
  result: Exclude<TaskCommandResult, { type: 'ok' }>,
  links: Applied | undefined,
): Promise<void> {
  if (result.type === 'io-error' && result.contentState === 'unknown') {
    new Notice('Could not confirm the move. Check the task and its links before retrying.');
    return;
  }
  // With a partial transfer the task can already exist in both notes. Preserve
  // both copies for inspection instead of applying an inverse to either one.
  if (links?.changed === true && result.type !== 'partial') {
    const rollback = await editTaskDependencies(api, links.undo);
    if (rollback.type !== 'ok') {
      console.error('[abyss-tasks] Canvas hierarchy compensation failed', rollback.files);
      incompleteLinks(rollback.files);
      return;
    }
  }
  presentTaskCommandResult(result);
}

function hierarchy(
  site: CanvasSite,
  source: TaskNodeRef,
  parent: TaskNodeRef | undefined,
): TaskCommand | undefined {
  if (parent !== undefined) return { type: 'reparent-task', source, parent };
  if (source.type === 'subtask' && site.kind !== 'cut' && site.kind !== 'link')
    return { type: 'promote-subtask', subtask: source.ref };
  return undefined;
}

async function moveTask(
  api: TaskApplicationApi,
  operation: TaskCommand,
  links: Applied | undefined,
): Promise<CanvasResult | undefined> {
  const result = await api.execute(operation);
  if (result.type !== 'ok') {
    await reportFailure(api, result, links);
    return;
  }
  if (result.outcome.type === 'hierarchy') {
    const { target } = result.outcome.moved;
    return { key: location(target), target };
  }
  new Notice('Could not confirm the moved task. Check the note before retrying.');
  return undefined;
}

function createdTask(api: TaskApplicationApi, target: TaskNodeRef): CanvasResult | undefined {
  const resolved = api.queries.resolve(taskNodeRootRef(target));
  if (resolved.type === 'exact' && taskNodeAtSourcePath(resolved.task, target) !== undefined)
    return { key: location(target), target };
  new Notice('The new task changed before it could be selected. Check the note.');
  return undefined;
}

async function finish(
  api: TaskApplicationApi,
  edit: CanvasEdit,
  plan: Plan,
  links: Applied | undefined,
): Promise<CanvasResult | undefined> {
  const current = (ref: TaskNodeRef): TaskNodeRef | undefined =>
    links === undefined ? ref : links.current(ref);
  const source = current(plan.source);
  const parent = plan.parent === undefined ? undefined : current(plan.parent);
  if (source === undefined || (plan.parent !== undefined && parent === undefined)) {
    await reportFailure(api, { type: 'not-found', target: plan.source }, links);
    return;
  }
  const operation = hierarchy(edit.site, source, parent);
  if (operation === undefined) {
    if (edit.created !== undefined) return createdTask(api, source);
    const key = location(source);
    if (links?.changed === true) return { key, undo: links.undo, rebase: links.rebase };
    return { key };
  }
  return moveTask(api, operation, links);
}

export async function commitCanvasEdit(
  api: TaskApplicationApi,
  edit: CanvasEdit,
): Promise<CanvasResult | undefined> {
  const target = capture(api, edit);
  const guard = neighborhoodGuard(api, edit, target);
  if (guard === undefined) {
    new Notice(
      edit.created !== undefined
        ? unlinked
        : 'Some links are hidden or have changed. Check the dependencies before moving this task.',
    );
    return;
  }
  const plan = prepare(target, edit);
  if (plan === undefined) {
    new Notice(edit.created === undefined ? 'This task cannot be moved there.' : unlinked);
    return;
  }
  const { change } = plan;
  if (change.add.length === 0 && change.remove.length === 0)
    return finish(api, edit, plan, undefined);
  const guarded = guard.length === 0 ? change : { ...change, guard };
  const links = await applyLinks(api, guarded, edit.created !== undefined);
  if (links == null) return;
  return finish(api, edit, plan, links);
}
