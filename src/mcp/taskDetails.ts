import type { ObservationV1, TaskDtoV1, TaskTreeV1 } from '../../api';
import { observationKey } from '../apiClient/reads';
import { checked, fail, type McpContext } from './context';
import { dependencyPage, type DependencyPage } from './taskDependencies';
import { available, compact, currentTask, readTreePage, type CommentRef } from './taskReads';
import type { GetInput } from './taskSchemas';

type Details = ReturnType<typeof compact> &
  Record<string, unknown> & {
    description?: string | null;
    children?: Details[];
    comments?: Array<{ ref: string; text: string }>;
    complete: boolean;
  };

function taskSnapshot(tree: TaskTreeV1): TaskDtoV1 {
  const {
    target,
    revision,
    title,
    markdownTitle,
    status,
    statusSymbol,
    priority,
    dates,
    tags,
    onCompletion,
    onCompletionExplicit,
    parentTarget,
    durationMinutes,
    time,
    recurrence,
    authoredId,
  } = tree;
  return {
    target,
    revision,
    title,
    markdownTitle,
    status,
    statusSymbol,
    priority,
    dates,
    tags,
    onCompletion,
    onCompletionExplicit,
    source: available(tree.source),
    ...(parentTarget !== undefined ? { parentTarget } : {}),
    ...(durationMinutes !== undefined ? { durationMinutes } : {}),
    ...(time !== undefined ? { time } : {}),
    ...(recurrence !== undefined ? { recurrence } : {}),
    ...(authoredId !== undefined ? { authoredId } : {}),
  };
}
function detail(
  ctx: McpContext,
  node: TaskTreeV1,
  include: NonNullable<GetInput['include']>,
  refs: { ref: string; parent: string | undefined },
): Details {
  const { ref, parent } = refs;
  const { children, comments, activity, timeEntries, description, complete, source, ...dto } = node;
  const task = { ...dto, source: available(source) };
  return {
    ...compact(task, ref, parent),
    complete,
    markdownTitle: node.markdownTitle,
    priority: node.priority,
    time: node.time,
    durationMinutes: node.durationMinutes,
    recurrence: node.recurrence,
    onCompletion: node.onCompletion,
    childCount: node.childCount,
    commentCount: node.commentCount,
    timeEntryCount: node.timeEntryCount,
    ...(include.includes('description') ? { description: description ?? null } : {}),
    ...(include.includes('comments')
      ? {
          comments: comments.map(({ text, target, timestamp }, index) => ({
            text,
            timestamp,
            ref: ctx.save<CommentRef>('c', {
              target,
              owner: node.target,
              revision: node.revision,
              index,
              expires: Date.now() + available(ctx.api.info.contentLimits).entryHandleTtlMs,
            }),
          })),
        }
      : {}),
    ...(include.includes('activity') ? { activity } : {}),
    ...(include.includes('timeEntries')
      ? {
          timeEntries: timeEntries.map(({ state, startMs, endMs, note, issue }) => ({
            state,
            startMs,
            endMs,
            note,
            issue,
          })),
        }
      : {}),
    ...(include.includes('children')
      ? {
          children: children.map((child) =>
            detail(ctx, child, include, {
              ref: ctx.task(taskSnapshot(child)),
              parent: ref,
            }),
          ),
        }
      : {}),
  };
}

type DetailCursor = { offset: number; key: string; basis?: string | undefined };
function detailKey(input: GetInput): string {
  return JSON.stringify([input.refs, input.include, input.limit]);
}
function detailCursor(ctx: McpContext, input: GetInput): DetailCursor | undefined {
  if (input.cursor === undefined) return;
  const page = ctx.load<DetailCursor>(input.cursor, 'tg');
  if (page.key !== detailKey(input)) fail('STALE_CURSOR', 'Use the same detail refs and options.');
  return page;
}

function checkObservation(
  graph: DependencyPage | undefined,
  page: ObservationV1 | undefined,
): void {
  if (graph !== undefined && page !== undefined && observationKey(page) !== graph.basis)
    fail('STALE_REF', 'The graph changed while reading task details. Find the tasks again.');
}

async function taskDetail(
  ctx: McpContext,
  ref: string,
  include: NonNullable<GetInput['include']>,
  graph: DependencyPage | undefined,
): Promise<Details> {
  const linked = graph?.tasks.get(ref);
  const dto = linked?.task ?? (await currentTask(ctx.api, ctx.getTask(ref)));
  const parent =
    dto.parentTarget != null
      ? ctx.task(checked(await ctx.api.tasks.get(dto.parentTarget)))
      : undefined;
  const page = await readTreePage(ctx, dto);
  checkObservation(graph, page);
  return {
    ...detail(ctx, page.tree, include, { ref, parent }),
    ...(linked !== undefined ? { dependencies: linked.dependencies } : {}),
  };
}

function detailRefs(input: GetInput, start: number, linked: boolean): string[] {
  const limit = input.limit ?? 20;
  return input.refs.slice(start, start + (linked ? Math.min(50, limit) : limit));
}

function continuation(
  ctx: McpContext,
  input: GetInput,
  offset: number,
  graph: DependencyPage | undefined,
): { complete: boolean; cursor?: string } {
  if (offset === input.refs.length) return { complete: true };
  const cursor = ctx.save<DetailCursor>('tg', {
    offset,
    key: detailKey(input),
    basis: graph?.basis,
  });
  return { complete: false, cursor };
}

export async function getTasks(
  ctx: McpContext,
  input: GetInput,
): Promise<Record<string, unknown> & { tasks: Details[] }> {
  const { include = [] } = input;
  const cursor = detailCursor(ctx, input);
  const start = cursor?.offset ?? 0;
  const linked = include.includes('dependencies');
  const page = detailRefs(input, start, linked);
  const graph = linked ? await dependencyPage(ctx, page, cursor?.basis) : undefined;
  const tasks = [];
  for (const ref of page) tasks.push(await taskDetail(ctx, ref, include, graph));
  const statuses = include.includes('statuses')
    ? checked(await ctx.api.tasks.statuses({ signal: ctx.signal }))
    : undefined;
  checkObservation(graph, statuses);
  return {
    tasks,
    ...continuation(ctx, input, start + tasks.length, graph),
    ...(graph !== undefined ? { generation: graph.generation } : {}),
    ...(statuses !== undefined ? { statuses: statuses.items } : {}),
  };
}
