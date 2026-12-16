import type {
  TaskDependencyChangeV1,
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
import type { DependencyPair, UpdateInput } from './taskSchemas';
import { Batch, unverified, type Row, type WriteResult } from './taskWrites';

type DependencyChange = NonNullable<UpdateInput['dependencies']>;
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
export interface DependencyPage {
  tasks: Map<
    string,
    {
      task: TaskDtoV1;
      dependencies: { activeBlockedByCount: number; blockedBy: Data[]; blocks: Data[] };
    }
  >;
  generation: number;
  basis: string;
}
function relationMapper(ctx: McpContext, refs: string[]) {
  const handles = new Map(refs.map((id) => [ctx.getTask(id).target, id]));
  return (item: TaskDependencyRelationV1): Data => {
    if (item.type !== 'resolved') return item;
    const { task, state } = item;
    const id = handles.get(task.target) ?? ctx.task(task);
    handles.set(task.target, id);
    return { ...compact(task, id), state, type: item.type };
  };
}
export async function dependencyPage(
  ctx: McpContext,
  refs: string[],
  previous?: string,
): Promise<DependencyPage> {
  const read = available(ctx.api.tasks.dependencies);
  const relation = relationMapper(ctx, refs);
  const tasks: DependencyPage['tasks'] = new Map();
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
    tasks.set(id, {
      task: links.task,
      dependencies: {
        activeBlockedByCount: links.activeBlockedByCount,
        blockedBy: links.blockedBy.map(relation),
        blocks: links.blocks.map(relation),
      },
    });
  }
  if (previous !== undefined && basis !== previous)
    fail('STALE_CURSOR', 'The graph changed. Read the dependencies again from the first page.');
  return { tasks, generation, basis: available(basis) };
}
function resolveLinks(
  ctx: McpContext,
  links: DependencyChange,
): { refs: Map<string, string>; change: TaskDependencyChangeV1 } {
  const refs = new Map<string, string>();
  const resolve = (id: string): TaskDependencyEndpointV1 => {
    const dto = ctx.getTask(id);
    refs.set(dto.target, id);
    return endpoint(dto);
  };
  const pair = ({ blocker, dependent }: DependencyPair): TaskDependencyEdgeV1 => ({
    blocker: resolve(blocker),
    dependent: resolve(dependent),
  });
  const change = { add: (links.add ?? []).map(pair), remove: (links.remove ?? []).map(pair) };
  return { refs, change };
}

export async function updateDependencies(
  ctx: McpContext,
  links: DependencyChange,
  input: Pick<UpdateInput, 'dryRun' | 'expectedGeneration'>,
): Promise<WriteResult> {
  const { api, signal } = ctx;
  const preview = available(api.tasks.previewDependencies);
  const edit = available(api.tasks.editDependencies);
  const read = available(api.tasks.dependencies);
  const { refs, change } = resolveLinks(ctx, links);
  const result = await preview(change, { signal });
  if (!result.ok && result.error.category === 'conflict') stale();
  const plan = checked(result);
  if (input.expectedGeneration !== undefined && input.expectedGeneration !== plan.generation)
    stale();
  const batch = new Batch(ctx, input.dryRun === true);
  // Count every link edit, but return one fresh ref per verified dependent.
  const dependents = new Map<string, Row>();
  for (const { dependent } of [...plan.add, ...plan.remove])
    dependents.set(dependent.target, batch.add());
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
  const verified: TaskDtoV1[] = [];
  try {
    await batch.write(
      batch.rows,
      'dependencies',
      (request) => edit({ ...change, ...request, expectedGeneration: plan.generation }, { signal }),
      async () => {
        const matches = await matchesDependencyPreview(plan, async (target) => {
          const current = checked(
            await retryIncompleteRead(() => {
              signal.throwIfAborted();
              return read({ target }, { signal });
            }),
          );
          verified.push(current.task);
          return current;
        });
        if (!matches) unverified();
      },
    );
  } catch (error) {
    return batch.result(error);
  }
  for (const task of verified) available(dependents.get(task.target)).task = task;
  return batch.result(undefined, [...dependents.values()]);
}
