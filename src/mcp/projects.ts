import * as z from 'zod/v4';
import type {
  ApiInfoV1,
  ProjectDtoV1,
  ProjectFieldAssignmentV1,
  ProjectMutationReceiptV1,
  ProjectRequestV1,
  ProjectSchemaV1,
  TaskDtoV1,
} from '../../api';
import { sameCommandProjectSchema, validateCommandProject } from '../ai/commandProjects';
import {
  projectCalendarDayFromOrdinal,
  projectCalendarDayOrdinal,
} from '../projects/projectDateValue';
import { fieldCompatible } from '../projects/projectMetadataPolicy';
import { checked, fail, McpFailure, randomKey, type McpContext } from './context';
import { freshProject, projects, summary } from './projectReads';
import { plannedFields } from './taskChanges';
import { creationTree } from './taskCreate';
import { verifiedTargets } from './taskReads';
import type { TaskChange } from './taskSchemas';
import { createTasks, projectTasks, taskItemSchema, updateTasks } from './tasks';
export { findProjects, findProjectsInput } from './projectReads';

const text = z.string().min(1);
const writes = { key: text.max(128), dryRun: z.boolean().optional() };
const scalar = z.union([z.string(), z.number()]);
const metadata = {
  start: text.nullish(),
  end: text.nullish(),
  description: z.string().nullish(),
  statusId: text
    .nullish()
    .describe('Configured project status ID from find_projects, not a task status.'),
  properties: z
    .array(
      z.strictObject({
        fieldId: text,
        value: z.union([scalar, z.boolean(), z.array(scalar)]).nullable(),
      }),
    )
    .optional(),
};
const set = z.strictObject(metadata);
const shift = z.strictObject({
  days: z.int(),
  scope: z
    .enum(['project_only', 'project_and_tasks'])
    .describe('Ask which scope if the user did not specify it.'),
  taskSelection: text.optional(),
});
export const createProjectsInput = z.strictObject({
  ...writes,
  items: z
    .array(
      z.strictObject({ name: text, ...metadata, tasks: z.array(taskItemSchema).min(1).optional() }),
    )
    .min(1),
});
export const updateProjectsInput = z.strictObject({
  ...writes,
  changes: z
    .array(z.strictObject({ target: text, set: set.optional(), shift: shift.optional() }))
    .min(1),
});
type Meta = z.infer<typeof set>;
type Shift = z.infer<typeof shift>;
type Create = z.infer<typeof createProjectsInput>;
type Data = Record<string, unknown>;

function shifted(value: string, days: number): string {
  const n = projectCalendarDayOrdinal(value.slice(0, 10));
  const day = n === undefined ? undefined : projectCalendarDayFromOrdinal(n + days);
  if (day?.length !== 10) fail('INVALID_DATE', 'The shifted date is outside the calendar.');
  return day + value.slice(10);
}
function range(project: ProjectDtoV1, days: number): Meta {
  const result: Meta = {};
  for (const key of ['start', 'end'] as const) {
    const field = project.fields.find((f) => f.fieldId === key);
    if (field?.state === 'absent') continue;
    if (field?.state !== 'value' || typeof field.value !== 'string')
      fail('INVALID_FIELD', 'Cannot move an unreadable project date.', { field: key });
    result[key] = shifted(field.value, days);
  }
  return result;
}
type Limits = NonNullable<ApiInfoV1['projectLimits']>;
type MetadataChanges = { fields?: ProjectFieldAssignmentV1[]; statusId?: string | null };
function checkStatus(schema: ProjectSchemaV1, meta: Meta): void {
  const { statusId } = meta;
  const { statuses } = schema;
  if (
    statusId !== undefined &&
    (!schema.fields.some((f) => f.kind === 'status' && f.writable) ||
      (statusId !== null && !statuses.some((s) => s.id === statusId)))
  )
    fail('INVALID_STATUS', 'Choose a writable configured project status ID.', {
      field: 'statusId',
      allowed: statuses,
    });
}
function invalidValue(value: unknown, limits: Limits): boolean {
  const invalid = (v: unknown): boolean =>
    typeof v === 'string' &&
    (v.length === 0 || v.length > limits.maxTextLength || /[\n\r\0]/u.test(v));

  return (
    invalid(value) ||
    (Array.isArray(value) &&
      (value.length === 0 || value.length > limits.maxValuesPerField || value.some(invalid)))
  );
}
function checkFields(
  schema: ProjectSchemaV1,
  fields: ProjectFieldAssignmentV1[],
  limits: Limits,
): void {
  const seen = new Set<string>();
  for (const { fieldId, value } of fields) {
    const field = schema.fields.find((f) => f.id === fieldId);
    if (
      seen.has(fieldId) ||
      field?.kind !== 'field' ||
      !field.writable ||
      (value !== null && !fieldCompatible(field, value)) ||
      invalidValue(value, limits)
    )
      fail(
        'INVALID_FIELD',
        'Use each writable field once with a nonempty value of its configured type. Use null to clear a field.',
        {
          field: fieldId,
          expected: field,
          allowed: schema.fields.filter((f) => f.writable).map((f) => f.id),
        },
      );
    seen.add(fieldId);
  }
}
function assignments(meta: Meta): ProjectFieldAssignmentV1[] {
  const fields: ProjectFieldAssignmentV1[] = [...(meta.properties ?? [])];
  for (const key of ['start', 'end', 'description'] as const) {
    const value = meta[key];
    if (value !== undefined) fields.push({ fieldId: key, value });
  }
  return fields;
}
function validated(
  ctx: McpContext,
  schema: ProjectSchemaV1,
  meta: Meta,
  subject: ProjectDtoV1 | string,
): MetadataChanges {
  const before = typeof subject === 'string' ? undefined : subject;
  const name = typeof subject === 'string' ? subject : undefined;
  const fields = assignments(meta);
  const limits = ctx.api.info.projectLimits;
  if (limits === undefined) fail('UNAVAILABLE', 'The project API did not report its limits.');

  checkStatus(schema, meta);
  checkFields(schema, fields, limits);
  const { statusId } = meta;
  const changes = {
    ...(statusId !== undefined && { statusId }),
    ...(fields.length > 0 && { fields }),
  };
  checkSize(name, fields, changes, limits);
  try {
    validateCommandProject(schema, { ...(name !== undefined && { name }), ...changes }, before);
  } catch (error) {
    fail(
      'INVALID_PROJECT',
      error instanceof Error ? error.message : 'Invalid project name or date range.',
    );
  }
  return changes;
}
function checkSize(
  name: string | undefined,
  fields: ProjectFieldAssignmentV1[],
  changes: MetadataChanges,
  limits: Limits,
): void {
  if (
    (name?.length ?? 0) > limits.maxTextLength ||
    fields.length > limits.maxFieldsPerWrite ||
    new TextEncoder().encode(JSON.stringify({ name, ...changes })).length >
      limits.maxProjectInputBytes
  )
    fail('INPUT_LIMIT', 'The project exceeds the configured input limits.', { limits });
}
interface Plan {
  name?: string;
  before?: ProjectDtoV1;
  meta: ReturnType<typeof validated>;
  tasks?: Create['items'][number]['tasks'];
  move?: { days: number; tasks: TaskDtoV1[] };
}
function sameTask(a: TaskDtoV1, b: TaskDtoV1): boolean {
  const comparable = ({ revision: _r, source, ...dto }: TaskDtoV1): string =>
    JSON.stringify([source.path, dto]);
  return comparable(a) === comparable(b);
}
function confirmReceipt(
  ctx: McpContext,
  receipt: ProjectMutationReceiptV1,
  request: ProjectRequestV1,
): void {
  if (
    receipt.requestId !== request.requestId ||
    receipt.providerEpoch !== ctx.api.info.providerEpoch ||
    receipt.expiresAt !== request.expiresAt ||
    receipt.recovery !== 'none' ||
    receipt.outcome === 'failed' ||
    receipt.effects !== (receipt.outcome === 'changed' ? 'committed' : 'unchanged')
  )
    fail('RECONCILE', 'Could not verify the project receipt.', {
      effects: receipt.effects,
      recovery: receipt.recovery,
    });
}
function matchesMetadata(project: ProjectDtoV1, meta: MetadataChanges): boolean {
  if (meta.statusId === null && project.status.state !== 'absent') return false;
  if (
    typeof meta.statusId === 'string' &&
    (project.status.state !== 'configured' || project.status.id !== meta.statusId)
  )
    return false;
  return (meta.fields ?? []).every(({ fieldId, value }) => {
    const field = project.fields.find((f) => f.fieldId === fieldId);
    if (value === null) return field?.state === 'absent';
    return field?.state === 'value' && JSON.stringify(field.value) === JSON.stringify(value);
  });
}
function verifyProject(plan: Plan, current: ProjectDtoV1, receipt: ProjectMutationReceiptV1): void {
  if (
    current.revision !== receipt.project?.revision ||
    current.target !== receipt.project.target ||
    (plan.before !== undefined &&
      (current.target !== plan.before.target || current.path !== plan.before.path))
  )
    fail('STALE_PROJECT', 'Project changed immediately after the write.');
  if (!matchesMetadata(current, plan.meta))
    fail(
      'RECONCILE',
      'Read back different project fields. Check the note before making further changes.',
    );
}
async function writeProject(ctx: McpContext, plan: Plan, row: Data): Promise<ProjectDtoV1> {
  const { before } = plan;
  if (before !== undefined && Object.keys(plan.meta).length === 0) return before;
  const api = projects(ctx);
  const request = { requestId: randomKey(), expiresAt: Date.now() + 1500, ...plan.meta };
  if (ctx.signal.aborted) fail('CANCELLED', 'Cancelled before sending the project change.');
  const options = { signal: ctx.signal };
  const result =
    before !== undefined
      ? await api.update(
          { ...request, target: before.target, expectedRevision: before.revision },
          options,
        )
      : await api.create({ ...request, name: plan.name ?? '' }, options);
  if (!result.ok) {
    const reason =
      before === undefined && result.error.code === 'UNSUPPORTED_OPERATION'
        ? 'Project creation requires a static template or no template. Executable Templater templates are unavailable through the public API.'
        : result.error.message;
    fail(result.error.code, reason, { effects: result.effects, recovery: result.recovery });
  }
  confirmReceipt(ctx, result.receipt, request);
  row['outcome'] = result.receipt.outcome;
  const project =
    result.receipt.project ?? fail('RECONCILE', 'Missing project receipt. Read the project again.');
  const current = checked(await api.get(project.target, options));
  verifyProject(plan, current, result.receipt);
  return current;
}
async function relatedTasks(
  ctx: McpContext,
  current: ProjectDtoV1,
  plan: Plan,
  key: string,
): Promise<Data | undefined> {
  if (plan.tasks !== undefined)
    return createTasks(ctx, {
      key,
      destination: { project: ctx.project(current) },
      items: plan.tasks,
    });
  const { move } = plan;
  if (move === undefined || move.tasks.length === 0) return undefined;
  const after = new Map((await projectTasks(ctx, current)).map((t) => [t.target, t]));
  const verified = move.tasks.map((t) => {
    const item = after.get(t.target);
    if (item === undefined || !sameTask(t, item))
      fail('STALE_TASK', 'Tasks changed during the project update. Check remaining dates.');
    return item;
  });
  return updateTasks(ctx, {
    key,
    changes: [
      {
        target: ctx.selection(verified),
        shift: taskShift(move.days),
      },
    ],
  });
}
async function execute(ctx: McpContext, plan: Plan, row: Data, key: string): Promise<void> {
  const current = await writeProject(ctx, plan, row);
  Object.assign(row, summary(ctx, current, current));
  const result = await relatedTasks(ctx, current, plan, key);
  if (result === undefined) return;
  Object.assign(row, { tasks: result });
  if (result['outcome'] === 'changed') Object.assign(row, { outcome: 'changed' });
  else if (result['outcome'] !== 'noop')
    fail('TASK_WRITE', 'Project task operation did not finish.', { effects: result['outcome'] });
  const final = checked(await projects(ctx).get(current.target));
  Object.assign(row, summary(ctx, final, final));
}
function failure(error: unknown, changed: number): Data {
  if (!(error instanceof McpFailure))
    return {
      outcome: 'unknown',
      code: 'RECONCILE',
      message: 'Read current state before retrying.',
    };
  const committed = changed + Number(error.details['effects'] === 'committed');
  let outcome = committed > 0 || error.details['effects'] === 'partial' ? 'partial' : 'failed';
  if (error.details['effects'] === 'unknown' || error.code === 'RECONCILE') outcome = 'unknown';
  return { outcome, committed, code: error.code, message: error.message, ...error.details };
}
function preview(plans: Plan[]): Data {
  return {
    outcome: 'preview',
    planned: plans.length,
    projects: plans.map((p) => ({
      name: p.name ?? p.before?.name,
      ...p.meta,
      taskCount: p.tasks?.length ?? p.move?.tasks.length ?? 0,
      shiftDays: p.move?.days,
    })),
  };
}
async function run(
  ctx: McpContext,
  schema: ProjectSchemaV1,
  plans: Plan[],
  input: { key: string; dryRun?: boolean | undefined },
): Promise<Data> {
  if (input.dryRun === true) return preview(plans);
  const rows: Data[] = [];
  const count = (): number => rows.filter((r) => r['outcome'] === 'changed').length;
  let index = 0;
  try {
    for (const plan of plans) {
      if (ctx.signal.aborted) fail('CANCELLED', 'Cancelled before sending the project change.');
      if (
        !sameCommandProjectSchema(
          schema,
          checked(await projects(ctx).schema({ signal: ctx.signal })),
        )
      )
        fail('SCHEMA_CHANGED', 'Project settings changed. Read the schema again.');
      const row: Data = { name: plan.name ?? plan.before?.name };
      rows.push(row);
      await execute(ctx, plan, row, input.key);
      index++;
    }
    const changed = count();
    return { outcome: changed > 0 ? 'changed' : 'noop', changed, projects: rows };
  } catch (error) {
    const changed = count();
    return {
      ...failure(error, changed),
      changed,
      projects: rows,
      notStarted: plans.length - rows.length,
      failedAt: index,
    };
  }
}
export async function createProjects(ctx: McpContext, input: Create): Promise<Data> {
  const schema = checked(await projects(ctx).schema({ signal: ctx.signal }));
  for (const item of input.items) item.tasks?.forEach(creationTree);
  const plans = input.items.map((item) => ({
    name: item.name,
    meta: validated(ctx, schema, item, item.name),
    tasks: item.tasks,
  }));
  return run(ctx, schema, plans, input);
}
export async function updateProjects(
  ctx: McpContext,
  input: z.infer<typeof updateProjectsInput>,
): Promise<Data> {
  const schema = checked(await projects(ctx).schema({ signal: ctx.signal }));
  const plans: Plan[] = [];
  const seen = new Set<string>();
  for (const { target, set, shift } of input.changes) {
    const before = await freshProject(ctx, target);
    if (seen.has(before.target)) fail('DUPLICATE_TARGET', 'Use one change per project.');
    seen.add(before.target);
    if (shift !== undefined) checkShift(set, shift);
    const meta = validated(
      ctx,
      schema,
      { ...set, ...(shift !== undefined && range(before, shift.days)) },
      before,
    );
    requireChange(meta, shift);
    const plan: Plan = { before, meta };
    if (shift?.scope === 'project_and_tasks') plan.move = await prepareMove(ctx, before, shift);
    plans.push(plan);
  }
  return run(ctx, schema, plans, input);
}
function taskShift(days: number): NonNullable<TaskChange['shift']> {
  return { days, fields: ['start', 'scheduled', 'due'] };
}
async function prepareMove(
  ctx: McpContext,
  project: ProjectDtoV1,
  shift: Shift,
): Promise<NonNullable<Plan['move']>> {
  const full = await projectTasks(ctx, project);
  const snapshots = new Map(full.map((t) => [t.target, t]));
  const tasks =
    shift.taskSelection !== undefined
      ? [...(await verifiedTargets(ctx, shift.taskSelection))]
      : full;
  const change = { shift: taskShift(shift.days) };
  for (const task of tasks) {
    const current = snapshots.get(task.target);
    if (current?.revision !== task.revision)
      fail('STALE_TASK', 'Choose only current tasks in this project.');
    plannedFields(task, change);
  }
  return { days: shift.days, tasks };
}

function checkShift(set: Meta | undefined, shift: Shift): void {
  if (
    set?.start !== undefined ||
    set?.end !== undefined ||
    (shift.taskSelection !== undefined && shift.scope !== 'project_and_tasks')
  )
    fail('INVALID_SHIFT', 'Do not mix relative moves with absolute dates or incompatible scope.');
}

function requireChange(meta: MetadataChanges, shift: Shift | undefined): void {
  if (shift === undefined && Object.keys(meta).length === 0)
    fail('EMPTY_CHANGE', 'Supply set or shift.');
}
