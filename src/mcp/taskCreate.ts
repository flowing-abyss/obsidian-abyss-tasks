import type {
  ContentPlanV1,
  TaskCreateDestinationV1,
  TaskCreateTreeV1,
  TaskInsertionV1,
  TaskPatchV1,
  TasksApiV1,
} from '../../api';
import { validProjectTask } from '../apiClient/projects';
import { checked, fail, type McpContext } from './context';
import { available, currentProject } from './taskReads';
import type { CreateInput, TaskChange } from './taskSchemas';
import {
  Batch,
  commitPlan,
  prepare,
  refresh,
  withClient,
  type Row,
  type WriteResult,
} from './taskWrites';

export function fields(input: NonNullable<TaskChange['set']>): TaskPatchV1 {
  const patch: TaskPatchV1 = {};
  for (const key of [
    'start',
    'scheduled',
    'due',
    'priority',
    'time',
    'durationMinutes',
    'recurrence',
  ] as const) {
    const value = input[key];
    if (value !== undefined)
      Object.assign(patch, { [key]: value === null ? { type: 'clear' } : { type: 'set', value } });
  }
  return patch;
}

export function creationTree(item: CreateInput['items'][number]): TaskCreateTreeV1 {
  const { title, description, tags, comments, children } = item;
  const node = {
    markdownTitle: title,
    initial: { ...fields(item), ...(tags != null ? { tags: { add: tags } } : {}) },
    ...(description != null ? { description } : {}),
    ...(comments != null ? { comments: comments.map((text) => ({ text })) } : {}),
    ...(children != null ? { children: children.map(creationTree) } : {}),
  };
  if (!validProjectTask(node))
    fail('INVALID_ARGUMENT', 'Check the task title, recurrence, dates, description and comments.');
  return node;
}

async function destination(
  ctx: McpContext,
  input: CreateInput['destination'],
): Promise<TaskCreateDestinationV1> {
  if (typeof input === 'object' && 'project' in input) {
    const p = await currentProject(ctx.api, ctx.getProject(input.project));
    return { type: 'project', target: p.target, expectedRevision: p.revision };
  }
  if (typeof input === 'object' && 'path' in input) {
    const { path, heading, position = 'bottom' } = input;
    return {
      type: 'note',
      path,
      insertion:
        heading != null
          ? { type: 'section', heading, position }
          : { type: position === 'top' ? 'prepend' : 'append' },
    };
  }
  return { type: 'configured-default' };
}

interface Creation {
  pending: Array<{ tree: TaskCreateTreeV1; row: Row }>;
  dest: TaskCreateDestinationV1;
  inbox: boolean;
  first: boolean;
}
interface Planned {
  plan: ContentPlanV1;
  row: Row;
}

function reverseOrder(work: Creation, insertion: TaskInsertionV1): boolean {
  if (!work.first) return false;
  work.first = false;
  if (
    insertion.type !== 'prepend' &&
    !(insertion.type === 'section' && insertion.position === 'top')
  )
    return false;
  work.pending.reverse();
  return work.pending.length > 1;
}
async function preparePage(ctx: McpContext, api: TasksApiV1, work: Creation): Promise<Planned[]> {
  const { pending, dest, inbox } = work;
  const plans: Planned[] = [];
  const max = Math.max(1, Math.floor(available(api.info.contentLimits).maxVersionsPerClient / 2));
  while (pending.length > 0 && plans.length < max) {
    const next = available(pending[0]);
    const plan = await prepare(ctx, api, {
      kind: 'create',
      tree: next.tree,
      destination: dest,
      ...(inbox ? { intent: 'inbox' } : {}),
    });
    const { path, insertion } = available(plan.destination);
    if (reverseOrder(work, insertion)) continue;
    next.row.preview = { title: next.tree.markdownTitle, path, insertion };
    plans.push({ plan, row: next.row });
    pending.shift();
  }
  return plans;
}
async function destinationAfter(
  batch: Batch,
  api: TasksApiV1,
  dest: TaskCreateDestinationV1,
  row: Row,
): Promise<TaskCreateDestinationV1> {
  if (dest.type !== 'project') return dest;
  const project = checked(await available(api.projects).get(dest.target));
  if (project.path !== row.task?.source.path) fail('STALE_REF', 'The destination project changed.');
  batch.link(batch.ctx.project(project));
  return { type: 'project', target: project.target, expectedRevision: project.revision };
}
async function createPage(
  batch: Batch,
  api: TasksApiV1,
  work: Creation,
): Promise<TaskCreateDestinationV1> {
  const { ctx } = batch;
  const plans = await preparePage(ctx, api, work);
  if (batch.dryRun) return work.dest;
  let destination = work.dest;
  let anchor: string | undefined;
  for (const [index, { plan, row }] of plans.entries()) {
    const actual = index !== 0 ? await refresh(ctx, api, plan, anchor) : plan;
    const receipt = await commitPlan(batch, api, actual, { rows: [row], witnesses: [row] });
    if (receipt.destinationEffects === 'committed') anchor = receipt.requestId;
    destination = await destinationAfter(batch, api, destination, row);
  }
  return destination;
}

export async function createTasks(ctx: McpContext, input: CreateInput): Promise<WriteResult> {
  const batch = new Batch(ctx, input.dryRun === true);
  const inbox =
    input.destination === 'inbox' ||
    (input.destination !== undefined && 'inbox' in input.destination);
  const dest = await destination(ctx, input.destination);
  checked(await available(ctx.api.tasks.creationPolicy)({ signal: ctx.signal }));
  const pending = input.items.map((item) => ({ tree: creationTree(item), row: batch.add() }));
  const work = { pending, dest, inbox, first: true };
  try {
    while (pending.length > 0)
      work.dest = await withClient(ctx, (api) => createPage(batch, api, work));
  } catch (error) {
    return batch.result(error);
  }
  return batch.finish();
}
