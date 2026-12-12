import type { ContentPlanV1, TaskDtoV1, TaskTreeV1 } from '../../api';
import { checked, fail, type McpContext } from './context';
import { rootTarget, type Edit } from './taskChanges';
import { available, readOccurrence, readTree } from './taskReads';
import { nodes, unverified, type Row } from './taskWrites';

// Compare the authored entries in order. Entry handles, activity observations
// and coordinates change when v1 reissues a tree, even for an untouched node.
function own(node: TaskTreeV1, omit?: string, status: TaskDtoV1 | TaskTreeV1 = node): unknown[] {
  return [
    node.title,
    node.markdownTitle,
    status.status,
    status.statusSymbol,
    node.priority,
    node.dates.created,
    node.dates.start,
    node.dates.scheduled,
    node.dates.due,
    status.dates.completion,
    status.dates.cancelled,
    node.time,
    node.durationMinutes,
    node.tags,
    node.recurrence,
    node.onCompletion,
    node.onCompletionExplicit,
    node.authoredId,
    node.description,
    node.comments.map(({ text, timestamp }) => [text, timestamp]),
    node.timeEntries.map(({ state, startMs, endMs, note, issue }) => [
      state,
      startMs,
      endMs,
      note,
      issue,
    ]),
    node.entries
      .filter((entry) => entry.target !== omit)
      .map((entry) => (entry.kind === 'child' ? [entry.kind, entry.target] : [entry.kind])),
  ];
}
function index(tree: TaskTreeV1 | null): Map<string, TaskTreeV1> {
  return new Map(nodes(tree).map((node) => [node.target, node]));
}

export function changedRows(plan: ContentPlanV1, edits: Edit[]): Row[] {
  const before = index(plan.before),
    after = index(plan.after);
  const changed: Row[] = [];
  for (const { row, status, move } of edits) {
    const target = available(row.task).target;
    const original = before.get(target),
      draft = after.get(target);
    if (original === undefined || draft === undefined) unverified();
    if (JSON.stringify(own(original)) !== JSON.stringify(own(draft))) changed.push(row);
    else if (status === undefined && move === undefined) row.state = 'noop';
  }
  return changed;
}

function stale(): never {
  fail('STALE_REF', 'The task tree changed during the operation. Read the remaining tasks again.');
}
async function liveTree(ctx: McpContext, target: string): Promise<TaskTreeV1> {
  const root = checked(await readOccurrence(ctx.api, target));
  if (root.target !== target || root.parentTarget !== undefined) stale();
  return readTree(ctx, root);
}

export async function startTree(ctx: McpContext, edits: Edit[]): Promise<TaskTreeV1> {
  const tree = await liveTree(ctx, await rootTarget(ctx, available(edits[0]?.row.task)));
  const byTarget = index(tree);
  for (const { row } of edits) {
    const task = available(row.task);
    if (byTarget.get(task.target)?.revision !== task.revision) stale();
  }
  return tree;
}
function contents(node: TaskTreeV1, omit?: string, saved?: TaskDtoV1): unknown[] {
  return [
    node.target,
    node.parentTarget,
    node.source?.path,
    own(node, omit, node.target === saved?.target ? saved : node),
    node.children
      .filter((child) => child.target !== omit)
      .map((child) => contents(child, omit, saved)),
  ];
}

function pinContinuation(byTarget: Map<string, TaskTreeV1>, row: Row): void {
  const task = available(row.task);
  const node = byTarget.get(task.target);
  if (node?.source === undefined) stale();
  row.task = { ...task, revision: node.revision, source: node.source };
}

// Only the preceding, verified status effect can explain a fresh revision.
// Reconcile the whole root before letting a subsequent write use that revision.
export async function continueTree(
  ctx: McpContext,
  tree: TaskTreeV1,
  previous: Row,
  row: Row,
): Promise<TaskTreeV1> {
  const current = await liveTree(ctx, tree.target);
  const byTarget = index(current);
  const saved = available(previous.task);
  const removed = previous.removed === true ? saved.target : undefined;
  const next = previous.next;
  if (removed === undefined && byTarget.get(saved.target)?.revision !== saved.revision) stale();
  if (next !== undefined && byTarget.get(next.target)?.revision !== next.revision) stale();
  const expected = contents(tree, removed, saved);
  if (JSON.stringify(expected) !== JSON.stringify(contents(current, next?.target))) stale();
  pinContinuation(byTarget, row);
  return current;
}
