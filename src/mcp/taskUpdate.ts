import type {
  ContentPlanV1,
  MutationReceiptV1,
  ProjectMutationReceiptV1,
  TaskContentOperationV1,
  TaskDtoV1,
  TasksApiV1,
} from '../../api';
import { findTaskNode, taskTreeIndex, treeTargets } from '../apiClient/taskTree';
import { checked, fail, McpFailure, type McpContext } from './context';
import { changesFor, type Edit, type Work } from './taskChanges';
import { updateDependencies } from './taskDependencies';
import { available, currentProject, currentTask, readOccurrence, readTree } from './taskReads';
import type { UpdateInput } from './taskSchemas';
import { changedRows, continueTree, startTree } from './taskTree';
import {
  Batch,
  commitPlan,
  prepare,
  refresh,
  unverified,
  withClient,
  type Row,
  type WriteResult,
} from './taskWrites';

function appliedTarget(
  plan: ContentPlanV1,
  edit: Edit,
  op: TaskContentOperationV1,
): TaskContentOperationV1 {
  const task = findTaskNode(plan.after, edit.row.task?.target);
  if (task == null) fail('STALE_REF', 'The prepared task is no longer available.');
  if (op.type !== 'update-comment') return op;
  const comment = task.comments[available(edit.comment).index];
  if (comment?.parentTarget !== task.target)
    fail('COMMENT_OWNER', 'The comment changed. Read the task again.');
  return { ...op, target: comment.target };
}

async function append(
  ctx: McpContext,
  api: TasksApiV1,
  edit: Edit,
  previous: ContentPlanV1 | undefined,
): Promise<ContentPlanV1> {
  const task = await currentTask(api, available(edit.row.task));
  let plan = previous;
  for (const op of edit.operations) {
    if (edit.comment !== undefined && edit.comment.expires <= Date.now())
      fail('STALE_REF', 'Read comments on this task again.');
    plan = await prepare(
      ctx,
      api,
      plan !== undefined
        ? {
            kind: 'append',
            plan: plan.target,
            expectedPlanRevision: plan.revision,
            operation: appliedTarget(plan, edit, op),
          }
        : { kind: 'edit', target: task.target, expectedRevision: task.revision, operation: op },
    );
  }
  return available(plan);
}

function preview(plan: ContentPlanV1, affected: Row[]): void {
  const drafts = taskTreeIndex(plan.after);
  for (const row of affected) {
    const draft = row.task === undefined ? undefined : drafts.get(row.task.target);
    if (draft === undefined) unverified();
    row.preview = { ...row.preview, dates: draft.dates, tags: draft.tags, title: draft.title };
  }
}

function reachedLimit(error: unknown, edit: Edit): boolean {
  return (
    error instanceof McpFailure && error.code === 'RESOURCE_LIMIT' && edit.comment === undefined
  );
}
async function stage(
  batch: Batch,
  api: TasksApiV1,
  edits: Edit[],
): Promise<{ plan: ContentPlanV1 | undefined; affected: Edit[] }> {
  let plan: ContentPlanV1 | undefined;
  const affected: Edit[] = [];
  for (const edit of edits) {
    if (edit.operations.length === 0) continue;
    try {
      plan = await append(batch.ctx, api, edit, plan);
    } catch (error) {
      if (plan === undefined || !reachedLimit(error, edit)) throw error;
      break;
    }
    affected.push(edit);
  }
  return { plan, affected };
}
async function editPlan(
  batch: Batch,
  api: TasksApiV1,
  edits: Edit[],
  sameFile: boolean,
): Promise<void> {
  const staged = await stage(batch, api, edits);
  const { affected } = staged;
  let { plan } = staged;
  if (plan === undefined) return;
  if (sameFile) plan = await refresh(batch.ctx, api, plan);
  const rows = changedRows(plan, affected);
  if (batch.dryRun)
    preview(
      plan,
      affected.map((edit) => edit.row),
    );
  else if (rows.length > 0)
    await commitPlan(batch, api, plan, { rows, witnesses: edits.map((e) => e.row) });
  for (const edit of affected) edit.operations = [];
}
async function content(batch: Batch, edits: Edit[], sameFile: boolean): Promise<void> {
  // Live comment handles are scoped to the reader and can start only that reader's edit.
  const sorted = [...edits].sort(
    (a, b) => Number(b.comment !== undefined) - Number(a.comment !== undefined),
  );
  let refreshNeeded = sameFile;
  const run = (api: TasksApiV1): Promise<void> => editPlan(batch, api, sorted, refreshNeeded);
  while (sorted.some((e) => e.operations.length > 0)) {
    if (sorted.some((e) => e.comment !== undefined && e.operations.length > 0))
      await run(batch.ctx.api);
    else await withClient(batch.ctx, run);
    refreshNeeded = false;
  }
}
async function transition(batch: Batch, work: Work, edit: Edit): Promise<void> {
  const { ctx } = batch;
  const { row, status } = edit;
  if (status == null) return;
  const task = await currentTask(ctx.api, available(row.task));
  const subtree = new Set<string>();
  if (status.status === 'done' && task.onCompletion === 'delete') {
    treeTargets(await readTree(ctx, task), subtree);
    for (const target of subtree)
      if (!work.completions.has(target))
        fail(
          'WOULD_REMOVE_UNSELECTED_CHILDREN',
          'Completing this task could remove a new descendant.',
        );
  }
  const catalog = checked(await ctx.api.tasks.statuses({ signal: ctx.signal }));
  if (
    !catalog.items.some(
      (s) =>
        s.symbol === status.symbol &&
        s.status === status.status &&
        s.defaultForStatus === status.defaultForStatus,
    )
  )
    fail('UNSUPPORTED_STATUS', 'The status settings changed.');
  await batch.write<MutationReceiptV1>(
    [row],
    'status',
    (request) => {
      const input = { ...request, target: task.target, expectedRevision: task.revision };
      return status.complete
        ? ctx.api.tasks.complete(input, { signal: ctx.signal })
        : ctx.api.tasks.setStatus({ ...input, symbol: status.symbol }, { signal: ctx.signal });
    },
    (receipt) => verifyStatus(ctx, edit, task, receipt),
  );
  if (row.removed === true) markRemoval(batch, subtree);
}

function markRemoval(batch: Batch, removed: ReadonlySet<string>): void {
  for (const row of batch.rows)
    if (row.task !== undefined && removed.has(row.task.target)) row.removed = true;
}

async function statusSnapshot(
  ctx: McpContext,
  slot: MutationReceiptV1['original'] | NonNullable<MutationReceiptV1['next']>,
  receipt: MutationReceiptV1,
): Promise<TaskDtoV1> {
  if (slot.task !== undefined) {
    if (slot.task.target !== slot.target) unverified();
    return currentTask(ctx.api, slot.task);
  }
  if (receipt.recovery !== 'reread' || receipt.snapshots !== 'unavailable') unverified();
  const task = checked(await readOccurrence(ctx.api, slot.target));
  if (task.target !== slot.target) unverified();
  return task;
}
async function verifyStatus(
  ctx: McpContext,
  edit: Edit,
  task: TaskDtoV1,
  receipt: MutationReceiptV1,
): Promise<void> {
  const { original, next } = receipt;
  const status = available(edit.status);
  const { row } = edit;
  if (original.target !== task.target || original.state === 'unproven') unverified();
  if (original.state === 'removed') {
    if (task.onCompletion !== 'delete' || status.status !== 'done') unverified();
    row.removed = true;
  } else {
    const saved = await statusSnapshot(ctx, original, receipt);
    if (saved.status !== status.status || saved.statusSymbol !== status.symbol) unverified();
    row.task = saved;
  }
  if (next !== undefined) {
    if (next.target === task.target) unverified();
    row.next = await statusSnapshot(ctx, next, receipt);
  }
}
async function moveTask(batch: Batch, work: Work, edit: Edit): Promise<void> {
  const { move, row } = edit;
  if (move == null) return;
  const { ctx } = batch;
  const destination = available(work.projects.get(move));
  row.destinationPath = destination.path;
  const project = await currentProject(ctx.api, destination);
  const task = await currentTask(ctx.api, available(row.task));
  await batch.write<ProjectMutationReceiptV1>(
    [row],
    'move',
    (request) =>
      available(ctx.api.projects).moveTask(
        {
          ...request,
          target: project.target,
          expectedRevision: project.revision,
          taskTarget: task.target,
          expectedTaskRevision: task.revision,
        },
        { signal: ctx.signal },
      ),
    async (receipt) => {
      if (
        receipt.project?.target !== move ||
        receipt.task == null ||
        receipt.sourceRemoval !== 'committed' ||
        receipt.destinationCopy !== 'committed'
      )
        unverified();
      const saved = await currentTask(ctx.api, receipt.task);
      if (saved.source.path !== project.path) unverified();
      row.task = saved;
      const current = await currentProject(ctx.api, {
        ...project,
        revision: receipt.project.revision,
      });
      work.projects.set(move, current);
      batch.project = ctx.project(current);
    },
  );
}

async function finishGroup(batch: Batch, work: Work, edits: Edit[]): Promise<void> {
  const ordered = edits
    .filter((edit) => edit.status !== undefined || edit.move !== undefined)
    .sort((a, b) => available(b.row.task).source.line - available(a.row.task).source.line);
  let tree = ordered.length > 1 ? await startTree(batch.ctx, ordered) : undefined;
  let previous: Row | undefined;
  for (const edit of ordered) {
    if (tree !== undefined && previous !== undefined)
      tree = await continueTree(batch.ctx, tree, previous, edit.row);
    await transition(batch, work, edit);
    await moveTask(batch, work, edit);
    previous = edit.row;
  }
}
async function projectLink(batch: Batch, paths: Set<string>): Promise<void> {
  const { ctx } = batch;
  if (paths.size !== 1 || ctx.api.projects === undefined || batch.project !== undefined) return;
  const found = await ctx.api.projects.resolve({ path: available([...paths][0]) });
  if (found.ok && found.value.type === 'found') batch.link(ctx.project(found.value.project));
}
export async function updateTasks(ctx: McpContext, input: UpdateInput): Promise<WriteResult> {
  if (input.dependencies !== undefined) return updateDependencies(ctx, input.dependencies, input);
  const batch = new Batch(ctx, input.dryRun === true);
  const work = await changesFor(batch, available(input.changes));
  const paths = new Set<string>();
  try {
    for (const [index, edits] of work.groups.entries()) {
      if (index % 32 === 31) await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      ctx.signal.throwIfAborted();
      const path = available(edits[0]?.row.task).source.path;
      await content(batch, edits, paths.has(path));
      if (!batch.dryRun) {
        await finishGroup(batch, work, edits);
        paths.add(path);
      }
    }
    await projectLink(batch, paths);
  } catch (error) {
    return batch.result(error);
  }
  return batch.finish();
}
