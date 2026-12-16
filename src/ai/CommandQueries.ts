import * as z from 'zod';
import type {
  ApiResultV1,
  ReadTaskTreeV1,
  SearchNotesV1,
  SearchTasksV1,
  TaskDtoV1,
  TaskSearchPageV1,
  TaskTreeV1,
  TasksApiV1,
} from '../../api';
import type { CommandEvidence } from './CommandEvidence';
import { commandMessage } from './commandMessages';
import { sourceLineConstraint, sourceLineGuidance } from './commandPrompt';
import { canonicalCommandTree, commandRead } from './commandReads';
import { commandReferences } from './commandReferences';
import { record } from './commandReferenceShapes';
import { checkedOutput, readSchema } from './commandSchemas';
import type { CommandSession } from './CommandSession';
import { CommandFailure, required } from './commandTypes';

export interface CommandQueryContext {
  readonly api: TasksApiV1;
  readonly session: CommandSession;
  readonly signal: AbortSignal;
  readonly now: () => number;
  deadline: number;
  readonly evidence: CommandEvidence;
}

function omitKind<T extends { kind: string }>(input: T): Omit<T, 'kind'> {
  const result = { ...input };
  Reflect.deleteProperty(result, 'kind');
  return result;
}
export const findSchema = readSchema.options[0]
  .omit({ kind: true })
  .extend({
    sourceLine: z.number().int().min(1).optional().describe('One-based line; exact path required.'),
    purpose: z
      .enum(['change', 'remove', 'show-only', 'locate-child'])
      .optional()
      .describe(
        'Effect on this search subject. Use locate-child when the named parent only locates the requested subtask. Use change for the actual edit subject.',
      ),
    showExact: z.boolean().optional().describe('Inspect a unique exact title match and continue.'),
    taskId: z
      .string()
      .min(1)
      .max(256)
      .optional()
      .describe(
        'Exact task ID supplied by the user; match authoredId case-sensitively, never by title.',
      ),
    retryOf: z
      .string()
      .min(1)
      .max(512)
      .optional()
      .describe(
        'Evidence for alternate wording of an empty change/removal search. For a change lookup that only located a parent or displayed a task, repeat its query and filters with locate-child or show-only and its evidence.',
      ),
  })
  .refine(
    (input) =>
      input.sourceLine === undefined ||
      (Boolean(input.path?.trim()) && input.taskId === undefined && input.showExact === undefined),
    sourceLineConstraint,
  );
type FindRequest = z.infer<typeof findSchema>;
type TaskSearchResult = TaskSearchPageV1 & { evidence: string };
/** Keep both constraints as lookup evidence. The API accepts a single source selector. */
function taskQueryScope(query: SearchTasksV1): SearchTasksV1 {
  const { folder, ...exact } = query;
  if (folder === undefined || query.path === undefined) return query;
  if (folder !== '' && !query.path.startsWith(`${folder}/`))
    throw new CommandFailure(
      'INVALID_ARGUMENT',
      'The task path must be inside the requested folder.',
    );
  return exact;
}
export function lookupFeedback(
  purpose: unknown,
  preview: unknown,
  inspections: Map<string, string>,
): unknown {
  const result = record(preview);
  const candidate = record(result?.['candidate']);
  if (typeof candidate?.['target'] === 'string' && typeof candidate['revision'] === 'string') {
    const request = { target: candidate['target'], expectedRevision: candidate['revision'] };
    const next = `One partial match. Call inspect(${JSON.stringify(request)}) to verify it. Then use its issued edit (b handle) for the requested change.`;
    inspections.set(request.target, next);
    return checkedOutput({ next, ...result });
  }
  const edit = record(result?.['match'])?.['edit'];
  if (typeof edit !== 'string') return preview;
  return checkedOutput({ next: verifiedMatchNext(edit, purpose), ...result });
}
function verifiedMatchNext(edit: string, purpose: unknown): string {
  const general = `Match. change_task(edit:"${edit}",operation:requested). Finish never prepares content.`;
  if (purpose === 'show-only')
    return 'Select row; root shows tree. Reveal only if asked; child needs own revision.';
  if (purpose === 'locate-child')
    return 'Use child’s own edit and owner-bound comment edit. If prepared, continue or finish.';
  if (purpose === 'remove')
    return `Delete with change_task edit "${edit}", operation:{type:"remove"}, complete:true.`;
  return general;
}
type TaskSearchSelector = Pick<FindRequest, 'query' | 'sourceLine' | 'showExact' | 'taskId'>;
function wholeSearchPage(result: TaskSearchPageV1, cursor: string | undefined): boolean {
  return (
    cursor === undefined && result.complete && !result.truncated && result.nextCursor === undefined
  );
}
function sourceRows(
  items: readonly TaskDtoV1[],
  path: string | undefined,
  line: number | undefined,
): readonly TaskDtoV1[] {
  return line === undefined
    ? items
    : items.filter((row) => row.source.path === path && row.source.line + 1 === line);
}
function soleTask(
  result: TaskSearchResult,
  cursor: string | undefined,
  selector: TaskSearchSelector,
  owners: readonly TaskDtoV1[] = result.items,
): TaskDtoV1 | undefined {
  if (!wholeSearchPage(result, cursor)) return undefined;
  if (
    selector.sourceLine !== undefined ||
    (selector.taskId === undefined && (owners.length === 1 || selector.showExact !== true))
  )
    return owners.length === 1 ? owners[0] : undefined;
  const title = selector.query.trim().toLowerCase();
  const matches = owners.filter((row) =>
    selector.taskId !== undefined
      ? row.authoredId === selector.taskId
      : title !== '' && row.title.toLowerCase() === title,
  );
  return matches.length === 1 ? matches[0] : undefined;
}
function shouldRetryExactTitle(
  result: TaskSearchResult,
  cursor: string | undefined,
  query: string,
  taskId: string | undefined,
): boolean {
  return taskId === undefined && soleTask(result, cursor, { query, showExact: true }) !== undefined;
}
function isPartialTaskCandidate(
  candidate: TaskDtoV1,
  query: string,
  taskId: string | undefined,
): boolean {
  const title = query.trim().toLowerCase();
  return taskId === undefined && title !== '' && candidate.title.toLowerCase() !== title;
}
function checkSavedVersion(tree: TaskTreeV1, requested: ReadTaskTreeV1): void {
  if (
    requested.expectedRevision !== undefined &&
    (tree.target !== requested.target || tree.revision !== requested.expectedRevision)
  )
    throw new CommandFailure(
      'REVISION_CONFLICT',
      'The task changed after the search. Repeat the lookup to inspect its current version.',
    );
}
function assertTreeReadSide(input: Extract<z.infer<typeof readSchema>, { kind: 'tree' }>): void {
  if (input.side !== undefined && input.plan === undefined)
    throw new CommandFailure(
      'INVALID_ARGUMENT',
      'side requires plan and expectedPlanRevision. For saved tasks omit side and use target/expectedRevision; for pending tasks copy the current editBasis plan/revision.',
    );
}

/** Keep cursor coverage and lookup evidence local to one turn. */
export class CommandQueries {
  private readonly discovery_abyssPrivate = new Map<string, { cursor?: string; count: number }>();
  constructor(private readonly ctx_abyssPrivate: CommandQueryContext) {}

  request<T>(work: () => Promise<ApiResultV1<T>>): Promise<T> {
    return commandRead(this.ctx_abyssPrivate.api, work, this.ctx_abyssPrivate.signal, {
      deadline: this.ctx_abyssPrivate.deadline,
      now: this.ctx_abyssPrivate.now,
    });
  }
  private searching_abyssPrivate(): void {
    this.ctx_abyssPrivate.session.status(
      'searching',
      commandMessage('Looking up the requested content…'),
    );
  }
  async find(input: FindRequest): Promise<unknown> {
    const { purpose, retryOf, showExact, taskId, sourceLine, ...query } = input;
    const ctx = this.ctx_abyssPrivate;
    this.searching_abyssPrivate();
    const { result, owners } = await this.readTasks_abyssPrivate(
      { ...query, kind: 'tasks' },
      sourceLine,
    );
    const candidate = soleTask(
      result,
      query.cursor,
      { query: query.query, sourceLine, showExact, taskId },
      owners,
    );
    const evidence = ctx.evidence;
    if (retryOf !== undefined)
      this.correctLookup_abyssPrivate({ ...result, items: owners }, retryOf, purpose);
    if (purpose === 'change' || purpose === 'remove')
      evidence.expectTaskChange(result.evidence, purpose, candidate, owners);
    if (candidate === undefined) {
      if (
        sourceLine === undefined &&
        shouldRetryExactTitle(result, query.cursor, query.query, taskId)
      )
        return {
          next: 'One title exactly matches this query; the other titles matched approximately. If the user named that exact title, repeat this find with the same filters and purpose and showExact:true. Check the requested parent before editing.',
          ...result,
        };
      return this.lookupCandidates_abyssPrivate(result, query.cursor, retryOf, sourceLine);
    }
    if (sourceLine === undefined && isPartialTaskCandidate(candidate, query.query, taskId))
      return {
        candidate: { kind: 'task', target: candidate.target, revision: candidate.revision },
        ...result,
      };
    return this.inspectMatch_abyssPrivate(candidate, result);
  }
  private correctLookup_abyssPrivate(
    result: TaskSearchResult,
    retryOf: string,
    purpose: FindRequest['purpose'],
  ): void {
    const evidence = this.ctx_abyssPrivate.evidence;
    if (purpose === 'show-only')
      evidence.correctDisplayLookup(retryOf, result.evidence, result.items);
    else if (purpose === 'locate-child')
      evidence.correctParentLookup(retryOf, result.evidence, result.items);
    else evidence.retryTaskLookup(retryOf, result.evidence, purpose);
  }
  private lookupCandidates_abyssPrivate(
    result: TaskSearchResult,
    cursor?: string,
    retryOf?: string,
    sourceLine?: number,
  ): unknown {
    if (sourceLine !== undefined)
      return {
        ...result,
        next: wholeSearchPage(result, cursor)
          ? 'No unique task at this path and line. Retry that coordinate or clarify it; earlier failed operations still need repair.'
          : 'Page cannot verify a unique coordinate. Restart without cursor: keep the same path and line, original filters and query phrase; add a distinctive word or filter. Otherwise ask with incomplete evidence.',
      };
    if (!result.complete)
      return {
        next: 'More candidates remain. Follow nextCursor with the same filters and purpose.',
        ...result,
      };
    if (result.items.length > 0)
      return {
        next: `Use an explicit tag or path clue from the user as a filter first; keep this query and preserve all existing filters. ${sourceLineGuidance} Otherwise ask with this evidence. Inspect a parent only when needed for an ordinal; its parentTarget can be inspected with expectedRevision omitted, but never use a child revision for the parent.`,
        ...(cursor === undefined &&
        result.items.length > 1 &&
        !result.truncated &&
        result.nextCursor === undefined
          ? {
              ifStillAmbiguous: {
                tool: 'finish',
                input: {
                  state: 'question',
                  blockingIssue: { kind: 'ambiguous', evidence: result.evidence },
                },
              },
            }
          : {}),
        ...result,
      };
    const next =
      retryOf === undefined
        ? 'No match for this wording. Try a shorter distinctive phrase from the user. For a change or removal, set retryOf to this evidence and keep the same purpose and filters. If genuinely missing, ask with this evidence.'
        : 'The alternative wording found no task. Ask with blockingIssue.kind=not-found and this evidence.';
    return { next, ...result };
  }
  private async inspectMatch_abyssPrivate(
    { target, revision }: TaskDtoV1,
    result: TaskSearchResult,
  ): Promise<unknown> {
    // A search row alone has no edit authority. Read the exact saved version through the usual
    // canonical reader; commandReferences also preserves any existing pending-plan basis.
    await this.readTree_abyssPrivate({ kind: 'tree', target, expectedRevision: revision });
    const rows = record(commandReferences(this.ctx_abyssPrivate.session.snapshot()))?.[
      'taskReferences'
    ];
    const match: unknown = Array.isArray(rows)
      ? rows.find((row: unknown) => record(row)?.['target'] === target)
      : undefined;
    return {
      ...result,
      selection: { kind: 'task', target, revision },
      ...(match === undefined ? {} : { match }),
    };
  }
  async read(input: z.infer<typeof readSchema>): Promise<unknown> {
    this.searching_abyssPrivate();
    switch (input.kind) {
      case 'tasks':
        return (await this.readTasks_abyssPrivate(input)).result;
      case 'tree':
        return this.readTree_abyssPrivate(input);
      case 'tags':
      case 'statuses':
      case 'project-schema':
        return this.readCatalog_abyssPrivate(input);
      case 'projects':
        return this.readProjects_abyssPrivate(input);
      case 'project': {
        const project = await this.request(() =>
          required(this.ctx_abyssPrivate.api.projects).get(input.target),
        );
        checkedOutput(project);
        this.ctx_abyssPrivate.signal.throwIfAborted();
        this.ctx_abyssPrivate.session.observeProject(project);
        this.ctx_abyssPrivate.evidence.acceptEntity('inspect', 'project', project);
        return project;
      }
      case 'note':
      case 'notes':
        return this.readNotes_abyssPrivate(input);
    }
  }
  private async readCatalog_abyssPrivate(
    input: Extract<z.infer<typeof readSchema>, { kind: 'tags' | 'statuses' | 'project-schema' }>,
  ): Promise<unknown> {
    const result = await this.request<unknown>(() => {
      if (input.kind === 'statuses') return this.ctx_abyssPrivate.api.tasks.statuses();
      if (input.kind === 'project-schema')
        return required(this.ctx_abyssPrivate.api.projects).schema();
      return required(this.ctx_abyssPrivate.api.tasks.tags)({
        ...(input.prefix === undefined ? {} : { prefix: input.prefix }),
        ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      });
    });
    this.ctx_abyssPrivate.evidence.accept({
      action: 'inspect',
      entity: 'catalog',
      complete: record(result)?.['nextCursor'] === undefined,
    });
    const fields = record(result)?.['fields'];
    const capabilities = Array.isArray(fields)
      ? fields.flatMap((value: unknown) => {
          const field = record(value);
          if (field === undefined || typeof field['id'] !== 'string') return [];
          return [
            {
              field: field['id'],
              evidence: this.ctx_abyssPrivate.evidence.discovery({
                entity: 'catalog',
                query: field['id'],
                scope: { catalog: input.kind },
                complete: true,
                count: 0,
                unsupported: field['writable'] === false,
              }),
            },
          ];
        })
      : [];
    return { ...record(result), capabilities };
  }
  private async readProjects_abyssPrivate(
    input: Extract<z.infer<typeof readSchema>, { kind: 'projects' }>,
  ): Promise<unknown> {
    const result = await this.request(() =>
      required(this.ctx_abyssPrivate.api.projects).list(
        input.cursor === undefined ? {} : { cursor: input.cursor },
      ),
    );
    return {
      ...result,
      evidence: this.discoveryEvidence_abyssPrivate('project', '', input, result),
    };
  }

  private async readTree_abyssPrivate(
    input: Extract<z.infer<typeof readSchema>, { kind: 'tree' }>,
  ): Promise<unknown> {
    assertTreeReadSide(input);
    const query = this.ctx_abyssPrivate.session.resolveTreeRead({
      ...omitKind(input),
      limit: input.limit ?? 50,
    } as ReadTaskTreeV1);
    const page = await this.request(() => required(this.ctx_abyssPrivate.api.tasks.tree)(query));
    checkSavedVersion(page.tree, query);
    const full =
      input.cursor === undefined && input.limit === undefined && input.plan === undefined
        ? await canonicalCommandTree(
            this.ctx_abyssPrivate.api,
            page,
            this.ctx_abyssPrivate.signal,
            {
              now: this.ctx_abyssPrivate.now,
              deadline: this.ctx_abyssPrivate.deadline,
              readCharacters: 48000,
              ...(query.plan === undefined
                ? {}
                : {
                    plan: { target: query.plan, revision: required(query.expectedPlanRevision) },
                    side: query.side ?? 'after',
                  }),
            },
          )
        : page;
    const observed = JSON.stringify(full).length <= 48000 ? full : page;
    checkedOutput(observed);
    this.ctx_abyssPrivate.signal.throwIfAborted();
    this.ctx_abyssPrivate.session.observeTree(observed);
    this.ctx_abyssPrivate.evidence.acceptTree('inspect', observed.tree);
    if (query.plan === undefined) this.ctx_abyssPrivate.evidence.observeSavedBranch(observed.tree);
    return { ...observed, request: { kind: 'tree', ...query } };
  }
  private previousCount_abyssPrivate(
    cursor: unknown,
    previous: { count: number } | undefined,
  ): number {
    return cursor === undefined ? 0 : (previous?.count ?? 0);
  }
  private discoveryEvidence_abyssPrivate(
    entity: 'task' | 'note' | 'project',
    subject: string,
    input: unknown,
    result: { items: readonly unknown[]; nextCursor?: string },
  ): string {
    const query = record(input) ?? {};
    const key = JSON.stringify([entity, subject, { ...query, cursor: undefined }]);
    const previous = this.discovery_abyssPrivate.get(key);
    const cursor = typeof query['cursor'] === 'string' ? query['cursor'] : undefined;
    const connected = cursor === undefined || previous?.cursor === cursor;
    const count = result.items.length + this.previousCount_abyssPrivate(query['cursor'], previous);
    if (connected)
      this.discovery_abyssPrivate.set(key, {
        count,
        ...(result.nextCursor === undefined ? {} : { cursor: result.nextCursor }),
      });
    for (const item of result.items)
      this.ctx_abyssPrivate.evidence.acceptEntity('find', entity, item);
    const scope = { ...query };
    Reflect.deleteProperty(scope, 'query');
    Reflect.deleteProperty(scope, 'cursor');
    return this.ctx_abyssPrivate.evidence.discovery({
      entity,
      query: subject,
      scope,
      complete: connected && result.nextCursor === undefined,
      count,
    });
  }
  private async readTasks_abyssPrivate(
    input: Extract<z.infer<typeof readSchema>, { kind: 'tasks' }>,
    sourceLine?: number,
  ): Promise<{ result: TaskSearchResult; owners: readonly TaskDtoV1[] }> {
    const query = { ...omitKind(input), limit: 50 } as SearchTasksV1;
    const scoped = taskQueryScope(query);
    let result: TaskSearchPageV1;
    if (query.query.trim() === '') {
      const filters = { ...scoped };
      for (const key of ['query', 'fields', 'matchScope']) Reflect.deleteProperty(filters, key);
      const page = await this.request(() => this.ctx_abyssPrivate.api.tasks.list(filters));
      result = {
        ...page,
        complete: page.nextCursor === undefined,
        truncated: page.nextCursor !== undefined,
      };
    } else
      result = await this.request(() => required(this.ctx_abyssPrivate.api.tasks.search)(scoped));
    const owners = sourceRows(result.items, query.path, sourceLine);
    let evidence: string;
    if (sourceLine === undefined)
      evidence = this.discoveryEvidence_abyssPrivate('task', query.query, query, result);
    else {
      const { query: subject, cursor, ...scope } = query;
      evidence = this.ctx_abyssPrivate.evidence.discovery({
        entity: 'task',
        query: subject,
        scope: { ...scope, sourceLine },
        complete: wholeSearchPage(result, cursor),
        count: owners.length,
      });
    }
    return { result: { ...result, evidence }, owners };
  }
  private async readNotes_abyssPrivate(
    input: Extract<z.infer<typeof readSchema>, { kind: 'note' | 'notes' }>,
  ): Promise<unknown> {
    switch (input.kind) {
      case 'notes': {
        const result = await this.request(() =>
          required(this.ctx_abyssPrivate.api.notes).search({
            ...omitKind(input),
            limit: 20,
          } as SearchNotesV1),
        );
        return {
          ...result,
          evidence: this.discoveryEvidence_abyssPrivate('note', input.query, input, result),
        };
      }
      case 'note': {
        const { cursor, ...request } = {
          ...omitKind(input),
          limitCharacters: input.limitCharacters ?? 12000,
        };
        const page = await this.request(() =>
          required(this.ctx_abyssPrivate.api.notes).read({
            ...request,
            ...(cursor === undefined ? {} : { cursor }),
          }),
        );
        const observed = { ...page, request, ...(cursor === undefined ? {} : { continued: true }) };
        checkedOutput(observed);
        this.ctx_abyssPrivate.signal.throwIfAborted();
        this.ctx_abyssPrivate.session.observeNote(observed);
        this.ctx_abyssPrivate.evidence.acceptEntity('inspect', 'note', {
          ...page.note,
          complete: page.nextCursor === undefined,
        });
        return observed;
      }
    }
  }
}
