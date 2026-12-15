import * as z from 'zod/v4';
import type {
  TaskDependencyEdgeV1,
  TaskDependencyEndpointV1,
  TaskDependencyPairV1,
  TaskDependencyRelationV1,
  TaskDtoV1,
} from '../../api';
import { observationKey } from '../apiClient/reads';
import { matchesDependencyPreview } from '../apiClient/taskDependencies';
import { checked, fail, type McpContext } from './context';
import { available, compact, retryIncompleteRead } from './taskReads';
import { Batch, unverified, type WriteResult } from './taskWrites';

const ref = z
  .string()
  .min(1)
  .max(128)
  .describe('Task ref returned by find_tasks or get_dependencies');
const edge = z.strictObject({ blocker: ref, dependent: ref });
export const getDependenciesInput = z.strictObject({ refs: z.array(ref).min(1).max(50) });
export const updateDependenciesInput = z.strictObject({
  key: z.string().min(1).max(128),
  dryRun: z.boolean().optional(),
  expectedGeneration: z.int().nonnegative().optional(),
  add: z.array(edge).max(100).optional(),
  remove: z.array(edge).max(100).optional(),
});
type Data = Record<string, unknown>;
function endpoint(dto: TaskDtoV1): TaskDependencyEndpointV1 {
  return { target: dto.target, expectedRevision: dto.revision };
}
function stale(): never {
  fail(
    'STALE_REF',
    'The tasks or dependencies changed. Find the tasks again and review their current links.',
  );
}
export async function getDependencies(
  ctx: McpContext,
  { refs }: z.infer<typeof getDependenciesInput>,
): Promise<Data> {
  const read = available(ctx.api.tasks.dependencies);
  const handles = new Map(refs.map((id) => [ctx.getTask(id).target, id]));
  const relation = (item: TaskDependencyRelationV1): Data => {
    if (item.type !== 'resolved') return item;
    const { task, state } = item;
    const id = handles.get(task.target) ?? ctx.task(task);
    handles.set(task.target, id);
    return { ...compact(task, id), state, type: item.type };
  };
  const tasks = [];
  let basis: string | undefined,
    generation = 0,
    count = 0;
  for (const id of refs) {
    const result = await read(endpoint(ctx.getTask(id)), { signal: ctx.signal });
    if (!result.ok && result.error.category === 'conflict') stale();
    const links = checked(result);
    generation = links.generation;
    basis ??= observationKey(links);
    if (observationKey(links) !== basis) stale();
    count += links.blockedBy.length + links.blocks.length;
    if (count > 500)
      fail(
        'RESOURCE_LIMIT',
        'Read fewer tasks at once. The result exceeds 500 direct connections.',
      );
    tasks.push({
      ...compact(links.task, id),
      activeBlockedByCount: links.activeBlockedByCount,
      blockedBy: links.blockedBy.map(relation),
      blocks: links.blocks.map(relation),
    });
  }
  return { tasks, generation };
}
export async function updateDependencies(
  ctx: McpContext,
  input: z.infer<typeof updateDependenciesInput>,
): Promise<WriteResult> {
  const { api, signal } = ctx;
  const preview = available(api.tasks.previewDependencies);
  const edit = available(api.tasks.editDependencies);
  const read = available(api.tasks.dependencies);
  const refs = new Map<string, string>();
  const resolve = (id: string): TaskDependencyEndpointV1 => {
    const dto = ctx.getTask(id);
    refs.set(dto.target, id);
    return endpoint(dto);
  };
  const pair = ({ blocker, dependent }: z.infer<typeof edge>): TaskDependencyEdgeV1 => ({
    blocker: resolve(blocker),
    dependent: resolve(dependent),
  });
  const change = { add: (input.add ?? []).map(pair), remove: (input.remove ?? []).map(pair) };
  const result = await preview(change, { signal });
  if (!result.ok && result.error.category === 'conflict') stale();
  const plan = checked(result);
  if (input.expectedGeneration !== undefined && input.expectedGeneration !== plan.generation)
    stale();
  const batch = new Batch(ctx, input.dryRun === true);
  for (let i = 0; i < plan.add.length + plan.remove.length; i++) batch.add();
  if (batch.dryRun) {
    const show = ({ blocker, dependent }: TaskDependencyPairV1): Data => ({
      blocker: compact(blocker, refs.get(blocker.target) ?? stale()),
      dependent: compact(dependent, refs.get(dependent.target) ?? stale()),
    });
    return {
      ...batch.result(),
      expectedGeneration: plan.generation,
      add: plan.add.map(show),
      remove: plan.remove.map(show),
    };
  }
  try {
    await batch.write(
      batch.rows,
      'dependencies',
      (request) => edit({ ...change, ...request, expectedGeneration: plan.generation }, { signal }),
      async () => {
        if (
          !(await matchesDependencyPreview(plan, async (target) =>
            checked(
              await retryIncompleteRead(() => {
                signal.throwIfAborted();
                return read({ target }, { signal });
              }),
            ),
          ))
        )
          unverified();
      },
    );
  } catch (error) {
    return batch.result(error);
  }
  return batch.result();
}
