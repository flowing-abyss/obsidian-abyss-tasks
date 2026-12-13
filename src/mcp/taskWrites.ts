import type {
  ApiErrorV1,
  ContentPlanV1,
  EffectStateV1,
  MutationReceiptV1,
  PrepareTaskContentV1,
  ProjectMutationReceiptV1,
  ProjectRequestV1,
  RecoveryV1,
  TaskContentReceiptV1,
  TaskDtoV1,
  TasksApiV1,
  TaskTreeV1,
} from '../../api';
import { canonicalCommandPlan } from '../ai/commandReads';
import { sameReviewedContent } from '../ai/commandSchemas';
import { checked, fail, McpFailure, randomKey, type McpContext } from './context';
import { available, currentTask, readOccurrence } from './taskReads';

export interface Row {
  task?: TaskDtoV1;
  next?: TaskDtoV1;
  removed?: boolean;
  destinationPath?: string;
  code?: string;
  state: 'planned' | 'changed' | 'skipped' | 'noop' | 'failed' | 'unknown';
  stages: string[];
  preview?: Record<string, unknown>;
}

type Receipt = TaskContentReceiptV1 | MutationReceiptV1 | ProjectMutationReceiptV1;
type Result<R extends Receipt> =
  | { ok: true; receipt: R }
  | { ok: false; error: ApiErrorV1; effects: EffectStateV1; recovery: RecoveryV1; receipt?: R };

export function unverified(): never {
  fail('UNVERIFIED', 'The write could not be verified. Read the affected tasks before continuing.');
}

export interface WriteResult extends Record<string, unknown> {
  outcome: string;
  changed: number;
  project?: string;
}
function moveEffects(receipt: Receipt | undefined, row: Row | undefined): Record<string, unknown> {
  if (
    row?.destinationPath === undefined ||
    receipt === undefined ||
    !('destinationCopy' in receipt)
  )
    return {};
  const { destinationCopy, sourceRemoval } = receipt;
  if (destinationCopy === 'committed' && sourceRemoval === 'unchanged') row.state = 'failed';
  return {
    destinationCopy,
    sourceRemoval,
    sourcePath: row.task?.source.path,
    destinationPath: row.destinationPath,
    possibleDuplicate: destinationCopy !== 'unchanged' && sourceRemoval !== 'committed',
  };
}
function receiptFor<R extends Receipt>(result: Result<R>, rows: Row[], stage: string): R {
  if (result.ok) return result.receipt;
  for (const row of rows) {
    row.code = result.error.code;
    if (result.effects === 'unchanged') row.state = 'failed';
    if (result.effects === 'partial') row.stages.push(`${stage}-partial`);
  }
  fail(result.error.code, result.error.message, {
    effects: result.effects,
    recovery: result.recovery,
    ...moveEffects(result.receipt, rows[0]),
  });
}

function verifyIdentity(r: Receipt, request: ProjectRequestV1, api: TasksApiV1): void {
  if (
    r.requestId !== request.requestId ||
    r.expiresAt !== request.expiresAt ||
    r.providerEpoch !== api.info.providerEpoch
  )
    unverified();
}

function verifyRequest(r: Receipt): void {
  if (r.outcome === 'failed' || r.effects !== (r.outcome === 'noop' ? 'unchanged' : 'committed'))
    unverified();
}

type Send<R extends Receipt> = (request: ProjectRequestV1) => Promise<Result<R>>;
// Retained plans and receipts share a byte budget across clients. Wait for older
// reservations only on v1's explicit unchanged, retry-same-request response.
async function dispatch<R extends Receipt>(
  send: Send<R>,
  request: ProjectRequestV1,
  signal: AbortSignal,
): Promise<Result<R>> {
  let result = await send(request);
  while (
    !result.ok &&
    result.effects === 'unchanged' &&
    result.recovery === 'retry-same-request' &&
    result.error.code === 'RESOURCE_LIMIT'
  ) {
    if (signal.aborted || Date.now() + 25 >= request.expiresAt) break;
    await new Promise<void>((resolve) => window.setTimeout(resolve, 20));
    if (Date.now() >= request.expiresAt) break;
    signal.throwIfAborted();
    result = await send(request);
  }
  return result;
}
function outcomeFor(
  counts: { unknown: number; committed: number; changed: number },
  dryRun: boolean,
  error: unknown,
): string {
  if (counts.unknown > 0) return 'unknown';
  if (error !== undefined) return counts.committed > 0 ? 'partial' : 'failed';
  if (dryRun) return 'preview';
  return counts.changed > 0 ? 'changed' : 'noop';
}
function issueFor(batch: Batch, error: unknown): Record<string, unknown> {
  if (error instanceof McpFailure)
    return { code: error.code, message: error.message, ...error.details };
  if (error !== undefined) return { code: batch.ctx.signal.aborted ? 'CANCELLED' : 'UNVERIFIED' };
  const issue = batch.rows.find((r) => r.code !== undefined);
  return issue === undefined ? {} : { code: issue.code };
}

/** Record admitted steps independently. A later blocked status cannot undo a saved edit. */
export class Batch {
  readonly rows: Row[] = [];
  project?: string;
  constructor(
    readonly ctx: McpContext,
    readonly dryRun: boolean,
  ) {}
  add(task?: TaskDtoV1): Row {
    const row: Row = { state: 'planned', stages: [], ...(task != null ? { task } : {}) };
    this.rows.push(row);
    return row;
  }
  async write<R extends Receipt>(
    rows: Row[],
    stage: string,
    send: Send<R>,
    verify: (receipt: R) => Promise<void>,
  ): Promise<R> {
    const { api, signal } = this.ctx;
    signal.throwIfAborted();
    const request = {
      requestId: randomKey(),
      expiresAt:
        Date.now() + Math.min(api.info.limits.maxRequestWindowMs, stage === 'create' ? 1500 : 250),
    };
    for (const row of rows) row.state = 'unknown';
    const result = await dispatch(send, request, signal);
    if (result.receipt !== undefined) verifyIdentity(result.receipt, request, api);
    const r = receiptFor(result, rows, stage);
    verifyRequest(r);
    if (r.effects === 'committed')
      rows.forEach((row) => {
        row.stages.push(stage);
      });
    if (r.recovery !== 'none' && !(stage === 'status' && r.recovery === 'reread')) unverified();
    await verify(r);
    for (const row of rows) row.state = row.stages.length > 0 ? 'changed' : 'noop';
    return r;
  }

  private describe({
    task,
    next,
    removed,
    state,
    stages,
    code,
    preview,
  }: Row): Record<string, unknown> {
    return {
      state,
      stages,
      ...(code !== undefined ? { code } : {}),
      ...(task !== undefined
        ? {
            title: task.title,
            path: task.source.path,
            line: task.source.line + 1,
            ...(removed === true
              ? { removed: true }
              : {
                  ref: this.ctx.task(task),
                  ...((state === 'changed' || state === 'noop') && { tags: task.tags }),
                }),
          }
        : {}),
      ...(next !== undefined
        ? { next: { ref: this.ctx.task(next), title: next.title, dates: next.dates } }
        : {}),
      ...(this.dryRun ? preview : {}),
    };
  }

  async finish(): Promise<WriteResult> {
    if (this.dryRun) return this.result();
    // Prepending, moving and later status transitions can relocate earlier rows.
    for (const row of this.rows.slice(0, 40)) {
      if (row.state !== 'changed' || row.task === undefined || row.removed === true) continue;
      const read = await readOccurrence(this.ctx.api, row.task.target);
      if (!read.ok || authored(read.value) !== authored(row.task)) {
        row.state = 'unknown';
        row.code = 'UNVERIFIED';
      } else row.task = read.value;
    }
    return this.result();
  }

  link(ref: string): void {
    this.project = ref;
  }

  result(error?: unknown): WriteResult {
    const count = (state: Row['state']): number =>
      this.rows.filter((row) => row.state === state).length;
    const unknown = count('unknown'),
      failed = count('failed'),
      skipped = count('skipped'),
      changed = count('changed');
    const committed = this.rows.filter((row) => row.stages.length > 0).length;
    if (error instanceof Error && unknown === 0 && failed === 0 && committed === 0) throw error;
    const outcome = outcomeFor({ unknown, committed, changed }, this.dryRun, error);
    const tasks = this.rows.slice(0, 40).map((row) => this.describe(row));
    return {
      outcome,
      changed,
      committed,
      skipped,
      failed,
      unknown,
      noop: count('noop'),
      planned: this.dryRun ? count('planned') : 0,
      notStarted: this.dryRun ? 0 : count('planned'),
      ...issueFor(this, error),
      tasks,
      truncated: this.rows.length > tasks.length,
      ...(this.project !== undefined ? { project: this.project } : {}),
    };
  }
}
export async function withClient<T>(
  ctx: McpContext,
  work: (api: TasksApiV1) => Promise<T>,
): Promise<T> {
  const api = ctx.open();
  try {
    checked(await api.ready({ signal: ctx.signal }));
    if (api.info.providerEpoch !== ctx.api.info.providerEpoch)
      fail('STALE_REF', 'The tasks provider restarted. Search again.');
    return await work(api);
  } finally {
    if (api !== ctx.api) api.dispose();
  }
}
export async function prepare(
  ctx: McpContext,
  api: TasksApiV1,
  input: PrepareTaskContentV1,
): Promise<ContentPlanV1> {
  const plan = checked(await available(api.tasks.prepare)(input, { signal: ctx.signal }));
  return canonicalCommandPlan(api, plan, ctx.signal, {
    now: Date.now,
    deadline: Date.now() + 5000,
  });
}
export async function refresh(
  ctx: McpContext,
  api: TasksApiV1,
  plan: ContentPlanV1,
  anchor?: string,
): Promise<ContentPlanV1> {
  const current = await prepare(ctx, api, {
    kind: 'refresh',
    plan: plan.target,
    expectedPlanRevision: plan.revision,
    ...(anchor != null ? { afterRequestId: anchor } : {}),
  });
  if (!sameReviewedContent(plan, current)) fail('STALE_REF', 'The prepared task edit changed.');
  return current;
}
export function nodes(tree: TaskTreeV1 | null): TaskTreeV1[] {
  return tree != null ? [tree, ...tree.children.flatMap(nodes)] : [];
}

function verifiedContent(receipt: TaskContentReceiptV1, plan: ContentPlanV1): void {
  const c = receipt.contentContinuity;
  if (
    receipt.plan !== plan.target ||
    receipt.planRevision !== plan.revision ||
    c.plan !== plan.target ||
    c.planRevision !== plan.revision
  )
    unverified();
}
function authored(dto: TaskDtoV1 | TaskTreeV1): string {
  return JSON.stringify([
    dto.markdownTitle,
    dto.statusSymbol,
    dto.dates,
    dto.tags,
    dto.time,
    dto.priority,
    dto.durationMinutes,
    dto.recurrence,
    dto.onCompletion,
    dto.authoredId,
  ]);
}
function verifyValues(saved: TaskDtoV1, expected: TaskTreeV1, plan: ContentPlanV1): void {
  if (authored(saved) !== authored(expected)) unverified();
  if (plan.kind === 'create' && saved.source.path !== plan.destination?.path) unverified();
}
async function verifyContent(
  api: TasksApiV1,
  plan: ContentPlanV1,
  receipt: TaskContentReceiptV1,
  witnesses: Row[],
): Promise<void> {
  verifiedContent(receipt, plan);
  const map = receipt.contentContinuity.correspondence;
  if (map.state !== 'complete' || map.root === null || plan.after === null) unverified();
  const after = new Map(nodes(plan.after).map((n) => [n.target, n]));
  for (const row of witnesses) {
    const id = row.task?.target ?? plan.after.target;
    const pair = map.tasks.find((t) => t.preparedTarget === id),
      expected = after.get(id);
    if (pair === undefined || expected === undefined) unverified();
    const saved = await currentTask(api, {
      target: pair.committedTarget,
      revision: pair.committedRevision,
    });
    verifyValues(saved, expected, plan);
    row.task = saved;
  }
}
export async function commitPlan(
  batch: Batch,
  api: TasksApiV1,
  plan: ContentPlanV1,
  targets: { rows: Row[]; witnesses: Row[] },
): Promise<TaskContentReceiptV1> {
  const create = plan.kind === 'create';
  const write = available(create ? api.tasks.create : api.tasks.apply);
  return batch.write<TaskContentReceiptV1>(
    targets.rows,
    create ? 'create' : 'content',
    (request) =>
      write(
        { ...request, plan: plan.target, expectedPlanRevision: plan.revision },
        { signal: batch.ctx.signal },
      ),
    (receipt) => verifyContent(api, plan, receipt, targets.witnesses),
  );
}
