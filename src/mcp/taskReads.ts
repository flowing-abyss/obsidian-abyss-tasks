import type {
  ApiResultV1,
  ListTasksV1,
  ProjectSummaryV1,
  TaskCreationPolicyV1,
  TaskDtoV1,
  TaskPageV1,
  TasksApiV1,
  TaskTreePageV1,
  TaskTreeV1,
} from '../../api';
import { canonicalTree, observationKey } from '../apiClient/reads';
import type { ReadActiveTask } from '../app/ActiveTaskContext';
import { normalizeTaskTagInput } from '../tasks';
import { checked, fail, McpFailure, type McpContext } from './context';
import type { FindInput } from './taskSchemas';

export function available<T>(value: T | undefined): T {
  return value ?? fail('UNSUPPORTED', 'This operation is unavailable on the current tasks API.');
}
export function normalizeTag(tag: string): string {
  const tags = normalizeTaskTagInput(tag);
  if (tags?.length !== 1 || tags[0] == null) fail('INVALID_ARGUMENT', 'Expected one Markdown tag.');
  return tags[0];
}
export async function currentProject(
  api: TasksApiV1,
  project: ProjectSummaryV1,
): Promise<ProjectSummaryV1> {
  const current = checked(await available(api.projects).get(project.target));
  if (
    current.target !== project.target ||
    current.revision !== project.revision ||
    current.path !== project.path
  )
    fail('STALE_REF', 'Find the changed project again.');
  return current;
}

// A successful write can briefly leave another vault source unindexed. Only
// repeat this exact read. Admission and the original write remain untouched.
export async function readOccurrence(
  api: TasksApiV1,
  target: string,
): Promise<ApiResultV1<TaskDtoV1>> {
  return retryIncompleteRead(() => api.tasks.get(target));
}
export async function retryIncompleteRead<T>(
  read: () => Promise<ApiResultV1<T>>,
): Promise<ApiResultV1<T>> {
  let result = await read();
  for (const ms of [25, 75, 150, 300]) {
    if (result.ok || result.error.code !== 'INCOMPLETE_READ') break;
    await new Promise<void>((resolve) => window.setTimeout(resolve, ms));
    result = await read();
  }
  return result;
}
export async function currentTask(
  api: TasksApiV1,
  dto: Pick<TaskDtoV1, 'target' | 'revision'>,
): Promise<TaskDtoV1> {
  const task = checked(await readOccurrence(api, dto.target));
  if (task.target !== dto.target || task.revision !== dto.revision)
    fail('STALE_REF', 'Find the changed task again.');
  return task;
}

type ScanCursor = {
  input: FindInput;
  version: string;
  native: string | undefined;
  buffer: TaskDtoV1[];
};
function query(input: FindInput, path: string | undefined, limit: number): ListTasksV1 {
  const { folder, inbox, statuses, tagsAll, dates } = input;
  return {
    limit,
    ...(path === undefined ? {} : { path }),
    ...(folder === undefined ? {} : { folder }),
    ...(inbox === undefined ? {} : { inbox }),
    ...(statuses != null ? { statuses } : {}),
    ...(tagsAll != null ? { tagsAll: tagsAll.map(normalizeTag) } : {}),
    ...(dates != null
      ? {
          dates: dates.map(({ field, from, to }) => ({
            field,
            ...(from != null ? { from } : {}),
            ...(to != null ? { to } : {}),
          })),
        }
      : {}),
  };
}

type Scan = { matches: TaskDtoV1[]; native: string | undefined; version: string };
function accepts(input: FindInput, dto: TaskDtoV1): boolean {
  return (
    (input.authoredId === undefined || dto.authoredId === input.authoredId) &&
    (input.line === undefined || dto.source.line + 1 === input.line) &&
    (input.scope !== 'roots' || dto.parentTarget === undefined) &&
    (input.scope !== 'subtasks' || dto.parentTarget !== undefined)
  );
}
function exact(input: FindInput): boolean {
  return (
    (input.authoredId !== undefined || input.line !== undefined) &&
    [input.dates, input.tagsAll, input.statuses, input.inbox].every((v) => v === undefined)
  );
}
async function resolve(
  ctx: McpContext,
  input: FindInput,
  base: ListTasksV1,
): Promise<TaskPageV1 | undefined> {
  const selector =
    input.line === undefined
      ? { authoredId: available(input.authoredId) }
      : { source: { path: available(input.path), line: input.line - 1 } };
  const result = checked(await ctx.api.tasks.resolve(selector, { signal: ctx.signal }));
  if (result.type === 'ambiguous' && result.truncated) return;
  const candidates = result.type === 'found' ? [result.task] : [];
  if (result.type === 'ambiguous') candidates.push(...result.candidates);
  const items = candidates.filter(
    (t) =>
      (base.path === undefined || base.path === t.source.path) &&
      (base.folder === undefined ||
        base.folder === '' ||
        t.source.path.startsWith(`${base.folder}/`)),
  );
  return { ...result.observation, items };
}
async function fetchPage(
  ctx: McpContext,
  input: FindInput,
  base: ListTasksV1,
): Promise<TaskPageV1> {
  const { api, signal } = ctx;
  if (input.query === undefined) return checked(await api.tasks.list(base, { signal }));
  const page = checked(
    await available(api.tasks.search)(
      {
        ...base,
        query: input.query,
        fields: input.fields ?? 'all',
        matchScope: input.matchScope ?? 'node',
      },
      { signal },
    ),
  );
  if (page.nextCursor === undefined && !page.complete)
    fail('INCOMPLETE_READ', 'The search did not return every match.');
  return page;
}

async function nextPage(
  ctx: McpContext,
  input: FindInput,
  base: ListTasksV1,
  native: string | undefined,
): Promise<TaskPageV1> {
  if (native !== undefined) return fetchPage(ctx, input, { ...base, cursor: native });
  if (exact(input)) {
    const resolved = await resolve(ctx, input, base);
    if (resolved !== undefined) return resolved;
  }
  return fetchPage(ctx, input, base);
}
async function readPages(
  ctx: McpContext,
  base: ListTasksV1,
  request: { input: FindInput; version: string; resume: ScanCursor | undefined },
): Promise<Scan> {
  const { input, version, resume } = request;
  const matches = resume?.buffer.slice() ?? [];
  let native = resume?.native;
  const limit = input.collect === true ? Infinity : available(base.limit);
  if (resume !== undefined && native === undefined) return { matches, native, version };
  while (matches.length < limit) {
    const page = await nextPage(ctx, input, base, native);
    if (observationKey(page) !== version)
      fail('STALE_CURSOR', 'The vault changed during this search. Search again.');
    matches.push(...page.items.filter((dto) => accepts(input, dto)));
    native = page.nextCursor;
    if (native === undefined) break;
  }
  return { matches, native, version };
}
async function scan(
  ctx: McpContext,
  input: FindInput,
  project?: ProjectSummaryV1,
  resume?: ScanCursor,
): Promise<Scan> {
  const { api } = ctx;
  let latest = '';
  const stop = checked(
    api.subscribe((event) => {
      latest = observationKey(event);
    }),
  );
  try {
    const version = resume?.version ?? latest;
    if (project !== undefined) await currentProject(api, project);
    const base = query(
      input,
      project?.path ?? input.path,
      input.collect === true ? api.info.limits.maxPageSize : (input.limit ?? 25),
    );
    const result = await readPages(ctx, base, { input, version, resume });
    if (project !== undefined) await currentProject(api, project);
    if (version !== latest)
      fail('STALE_CURSOR', 'The vault changed during this search. Search again.');
    return result;
  } finally {
    stop();
  }
}
async function stableScan(
  ctx: McpContext,
  input: FindInput,
  project?: ProjectSummaryV1,
  resume?: ScanCursor,
): Promise<Scan> {
  try {
    return await scan(ctx, input, project, resume);
  } catch (error) {
    if (
      resume != null ||
      !(error instanceof McpFailure) ||
      !['STALE_CURSOR', 'INCOMPLETE_READ'].includes(error.code)
    )
      throw error;
    return scan(ctx, input, project);
  }
}
export async function projectTasks(
  ctx: McpContext,
  project: ProjectSummaryV1,
): Promise<TaskDtoV1[]> {
  return (await stableScan(ctx, { collect: true }, project)).matches;
}

type Compact = Record<string, unknown> & { ref: string; title: string; parent?: string };
type Found = Record<string, unknown> & {
  tasks: Compact[];
  inboxPolicy?: TaskCreationPolicyV1['inbox'];
  count: number;
  cursor?: string;
  selection?: string;
};
export function compact(dto: TaskDtoV1, ref: string, parent?: string): Compact {
  return {
    ref,
    title: dto.title,
    path: dto.source.path,
    line: dto.source.line + 1,
    status: dto.status,
    statusSymbol: dto.statusSymbol,
    dates: dto.dates,
    tags: dto.tags,
    ...(parent != null ? { parent } : {}),
    ...(dto.authoredId != null ? { authoredId: dto.authoredId } : {}),
  };
}

function validateSearch(input: FindInput, resume?: ScanCursor): void {
  if (resume !== undefined) {
    const mismatch = Object.entries(input).some(
      ([key, value]) =>
        key !== 'cursor' &&
        JSON.stringify(Reflect.get(resume.input, key)) !== JSON.stringify(value),
    );
    if (mismatch) fail('STALE_CURSOR', 'Use cursor alone to continue the search.');
    return;
  }
  const { path, folder, project, line } = input;
  if (
    [path, folder, project].filter((v) => v !== undefined).length > 1 ||
    (line !== undefined && path === undefined)
  )
    fail('INVALID_ARGUMENT', 'Use one location and specify an exact path with a line.');
  validateTextSearch(input);
}
function validateTextSearch({ query, fields, matchScope, authoredId, line }: FindInput): void {
  if (query === undefined && (fields !== undefined || matchScope !== undefined))
    fail(
      'INVALID_ARGUMENT',
      'fields and matchScope require query. Omit both to filter without a text search.',
      { requires: 'query' },
    );
  if (query !== undefined && (authoredId !== undefined || line !== undefined))
    fail('INVALID_ARGUMENT', 'Omit query when looking up a task by authoredId or line.');
}
function collect(input: FindInput): boolean {
  const { path, folder, project, inbox, statuses, tagsAll, dates, scope, authoredId, line } = input;
  const structured =
    [path, folder, project, inbox, statuses, tagsAll, dates].some((v) => v !== undefined) ||
    scope === 'roots' ||
    scope === 'subtasks';
  return (
    input.collect === true &&
    input.matchScope !== 'subtree' &&
    structured &&
    authoredId === undefined &&
    line === undefined
  );
}
async function rowsFor(ctx: McpContext, shown: TaskDtoV1[]): Promise<Compact[]> {
  const refs = new Map(shown.map((dto) => [dto.target, ctx.task(dto)]));
  const tasks = [];
  for (const dto of shown) {
    const parent = dto.parentTarget;
    if (parent !== undefined && !refs.has(parent))
      refs.set(parent, ctx.task(checked(await ctx.api.tasks.get(parent, { signal: ctx.signal }))));
    tasks.push(
      compact(
        dto,
        available(refs.get(dto.target)),
        parent !== undefined ? refs.get(parent) : undefined,
      ),
    );
  }
  return tasks;
}

// References own their frozen arrays. Dropping a reference also releases the
// query that produced it. Selections made by the project writer are separately
// checked against that project's post-write revision.
const filters = new WeakMap<readonly TaskDtoV1[], FindInput>();
export async function verifiedTargets(ctx: McpContext, ref: string): Promise<readonly TaskDtoV1[]> {
  const targets = ctx.targets(ref);
  const input = filters.get(targets);
  if (input === undefined) return targets;
  const project = input.project === undefined ? undefined : ctx.getProject(input.project);
  const current = await stableScan(ctx, input, project);
  const revisions = new Map(current.matches.map((t) => [t.target, t.revision]));
  if (targets.some((t) => revisions.get(t.target) !== t.revision))
    fail(
      'STALE_REF',
      'A selected task changed or no longer matches the original filters. Search again.',
    );
  return targets;
}
function retainSelection(
  ctx: McpContext,
  matches: TaskDtoV1[],
  input: FindInput,
): { selection?: string } {
  if (matches.length === 0 || !collect(input)) return {};
  filters.set(matches, input);
  return { selection: ctx.selection(matches) };
}
async function inboxRules(ctx: McpContext, input: FindInput): Promise<Pick<Found, 'inboxPolicy'>> {
  if (input.inbox !== true || ctx.api.tasks.creationPolicy === undefined) return {};
  const policy = checked(await ctx.api.tasks.creationPolicy({ signal: ctx.signal }));
  return { inboxPolicy: policy.inbox };
}
function localDay(): { today: string; timeZone: string } {
  const now = new Date();
  const today = new Date(now.valueOf() - now.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
  return { today, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
}

type NoSelection = { status: 'none' | 'ambiguous' | 'stale'; message: string };
type ActiveContext =
  NoSelection | { status: 'active'; task: Compact; today: string; timeZone: string };

function unavailableSelection(status: NoSelection['status']): NoSelection {
  return {
    status,
    message:
      'Ask the user to select one saved task in Abyss Tasks or clarify which task they mean.',
  };
}

export async function getActiveContext(
  ctx: McpContext,
  read?: ReadActiveTask,
): Promise<ActiveContext> {
  if (read === undefined) return unavailableSelection('none');
  const choice = await read(ctx.signal);
  if (choice.status !== 'active') return unavailableSelection(choice.status);
  try {
    const dto = checked(await ctx.api.tasks.get(choice.target, { signal: ctx.signal }));
    const [task] = await rowsFor(ctx, [dto]);
    // Fetching the parent can span a vault edit. Recheck the selected revision.
    if (dto.parentTarget !== undefined) await currentTask(ctx.api, dto);
    ctx.signal.throwIfAborted();
    if (!choice.isCurrent() || dto.target !== choice.target) return unavailableSelection('stale');
    return { status: 'active', task: available(task), ...localDay() };
  } catch (error) {
    if (isLostSelection(error)) return unavailableSelection('stale');
    throw error;
  }
}

function isLostSelection(error: unknown): boolean {
  return (
    error instanceof McpFailure &&
    [
      'NOT_FOUND',
      'EXPIRED_TARGET',
      'STALE_TARGET',
      'STALE_REF',
      'TARGET_UNAVAILABLE',
      'AMBIGUOUS_TARGET',
    ].includes(error.code)
  );
}

export async function findTasks(ctx: McpContext, request: FindInput): Promise<Found> {
  const resume =
    request.cursor !== undefined ? ctx.load<ScanCursor>(request.cursor, 'tf') : undefined;
  validateSearch(request, resume);
  const input = resume?.input ?? request;
  const project = input.project !== undefined ? ctx.getProject(input.project) : undefined;
  const { matches, native, version } = await stableScan(ctx, input, project, resume);
  const limit = input.limit ?? 25;
  const complete = native === undefined && matches.length <= limit;
  const collected = collect(input);
  const tasks = await rowsFor(ctx, matches.slice(0, limit));
  return {
    tasks,
    ...(await inboxRules(ctx, input)),
    count: matches.length,
    complete,
    selectionComplete: collected,
    ...localDay(),
    ...(!complete
      ? {
          cursor: ctx.save<ScanCursor>('tf', {
            input: { ...input, collect: false },
            native,
            version,
            buffer: matches.slice(limit),
          }),
        }
      : {}),
    ...retainSelection(ctx, matches, input),
  };
}
export async function readTree(ctx: McpContext, dto: TaskDtoV1): Promise<TaskTreeV1> {
  return (await readTreePage(ctx, dto)).tree;
}
export async function readTreePage(ctx: McpContext, dto: TaskDtoV1): Promise<TaskTreePageV1> {
  const page = checked(
    await available(ctx.api.tasks.tree)(
      { target: dto.target, expectedRevision: dto.revision },
      { signal: ctx.signal },
    ),
  );
  return canonicalTree(ctx.api, page, ctx.signal, {
    now: Date.now,
    deadline: Date.now() + 5000,
  });
}
export type CommentRef = {
  target: string;
  owner: string;
  revision: string;
  index: number;
  expires: number;
};
