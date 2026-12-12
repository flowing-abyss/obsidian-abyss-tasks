import * as z from 'zod/v4';
import type { ProjectDtoV1, ProjectSummaryV1, ProjectsApiV1 } from '../../api';
import { checked, fail, type McpContext } from './context';

const text = z.string().min(1);
export const findProjectsInput = z.strictObject({
  query: text.optional(),
  path: text.optional(),
  ref: text.optional(),
  include: z.array(z.enum(['fields', 'schema'])).optional(),
  schemaOnly: z
    .boolean()
    .describe(
      'Read configured fields, project and task statuses, task tags and Inbox rules without listing projects.',
    )
    .optional(),
  limit: z.int().min(1).max(500).optional(),
  cursor: text.optional(),
});
type Find = z.infer<typeof findProjectsInput>;
type Page = { request: Find; revision: number; remaining: ProjectSummaryV1[] };

export function projects(ctx: McpContext): ProjectsApiV1 {
  return ctx.api.projects ?? fail('UNAVAILABLE', 'The projects API is unavailable.');
}
export async function freshProject(ctx: McpContext, ref: string): Promise<ProjectDtoV1> {
  const before = ctx.getProject(ref);
  const current = checked(await projects(ctx).get(before.target, { signal: ctx.signal }));
  if (current.path !== before.path || current.revision !== before.revision)
    fail('STALE_PROJECT', 'The project changed. Find it again.');
  return current;
}
export function summary(
  ctx: McpContext,
  p: ProjectSummaryV1,
  detail?: ProjectDtoV1,
): Record<string, unknown> {
  return {
    ref: ctx.project(p),
    name: p.name,
    path: p.path,
    status: p.status,
    roots: {
      total: p.stats.total,
      done: p.stats.done,
      inProgress: p.stats.inProgress,
      cancelled: p.stats.cancelled,
    },
    ...(detail !== undefined && { fields: detail.fields, tags: detail.tags }),
  };
}
async function vocabulary(ctx: McpContext): Promise<Record<string, unknown>> {
  const { tasks } = ctx.api;
  const { statuses, fields, defaultStatusId } = checked(await projects(ctx).schema());
  const taskStatuses = checked(await tasks.statuses()).items;
  const creationPolicy =
    tasks.creationPolicy !== undefined ? checked(await tasks.creationPolicy()) : undefined;
  const tags: string[] = [];
  let cursor: string | undefined;
  let tagsComplete = false;
  if (tasks.tags !== undefined) {
    do {
      const page = checked(
        await tasks.tags(
          { limit: ctx.api.info.limits.maxPageSize, ...(cursor !== undefined && { cursor }) },
          { signal: ctx.signal },
        ),
      );
      tags.push(...page.items);
      tagsComplete = page.complete && !page.truncated;
      cursor = page.nextCursor;
    } while (cursor !== undefined);
  }
  return {
    schema: { statuses, fields, defaultStatusId },
    taskStatuses,
    creationPolicy,
    tags,
    tagsComplete,
  };
}
async function candidates(ctx: McpContext, input: Find): Promise<ProjectSummaryV1[]> {
  const api = projects(ctx);
  if (input.path !== undefined) {
    const value = checked(await api.resolve({ path: input.path }));
    return value.type === 'found' ? [value.project] : [];
  }
  if (input.ref !== undefined) return [await freshProject(ctx, input.ref)];
  const matches: ProjectSummaryV1[] = [];
  const term = input.query?.toLocaleLowerCase();
  let cursor: string | undefined;
  do {
    const page = checked(
      await api.list(
        { limit: ctx.api.info.limits.maxPageSize, ...(cursor !== undefined && { cursor }) },
        { signal: ctx.signal },
      ),
    );
    matches.push(
      ...page.items.filter((p) => term === undefined || p.name.toLocaleLowerCase().includes(term)),
    );
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  return matches;
}
export async function findProjects(
  ctx: McpContext,
  request: Find,
): Promise<Record<string, unknown>> {
  let revision = -1;
  const unsubscribe = checked(
    ctx.api.subscribe((event) => {
      revision = event.revision;
    }),
  );
  try {
    const start = revision;
    const saved =
      request.cursor !== undefined ? ctx.load<Page>(request.cursor, 'projects') : undefined;
    const input = saved?.request ?? request;
    if (saved !== undefined && saved.revision !== start)
      fail('STALE_CURSOR', 'The vault changed. Search again.');
    const result = await page(ctx, input, start, saved);
    if (revision !== start) fail('STALE_CURSOR', 'Vault changed during the search. Search again.');
    return result;
  } finally {
    unsubscribe();
  }
}

async function page(
  ctx: McpContext,
  input: Find,
  revision: number,
  saved?: Page,
): Promise<Record<string, unknown>> {
  if ([input.path, input.ref, input.query, input.schemaOnly].filter(Boolean).length > 1)
    fail('INVALID_QUERY', 'Use only one of query, path, ref or schemaOnly.');
  const extra =
    input.schemaOnly === true || input.include?.includes('schema') === true
      ? await vocabulary(ctx)
      : {};
  const all = input.schemaOnly === true ? [] : (saved?.remaining ?? (await candidates(ctx, input)));
  const limit = input.limit ?? 50;
  const rows = await projectRows(ctx, all.slice(0, limit), input);
  return {
    projects: rows,
    ...extra,
    ...(all.length > limit && {
      cursor: ctx.save<Page>('projects', {
        request: input,
        revision,
        remaining: all.slice(limit),
      }),
    }),
  };
}

async function projectRows(
  ctx: McpContext,
  items: ProjectSummaryV1[],
  input: Find,
): Promise<Array<Record<string, unknown>>> {
  const rows = [];
  for (const p of items) {
    const detail =
      input.include?.includes('fields') === true
        ? checked(await projects(ctx).get(p.target, { signal: ctx.signal }))
        : undefined;
    rows.push(summary(ctx, p, detail));
  }

  return rows;
}
