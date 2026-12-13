import type {
  ProjectSummaryV1,
  StatusCatalogV1,
  TaskContentOperationV1,
  TaskDtoV1,
  TaskPatchV1,
} from '../../api';
import { preserveAuthoredAnnotations } from '../apiClient/taskContent';
import { taskNodes } from '../apiClient/taskTree';
import { parseSourceReferences } from '../markdown/links';
import {
  isValidTaskDescription,
  localDate,
  normalizeCommentText,
  parseRecurrenceRule,
  sameTag,
  shiftLocalDate,
} from '../tasks';
import { checked, fail, type McpContext } from './context';
import { fields } from './taskCreate';
import {
  available,
  currentProject,
  currentTask,
  normalizeTag,
  readTree,
  verifiedTargets,
  type CommentRef,
} from './taskReads';
import type { TaskChange, UpdateInput } from './taskSchemas';
import type { Batch, Row } from './taskWrites';

type Status = StatusCatalogV1['items'][number] & { complete: boolean };
export interface Edit {
  row: Row;
  operations: TaskContentOperationV1[];
  status?: Status;
  move?: string;
  comment?: CommentRef;
}
export interface Work {
  groups: Edit[][];
  completions: Set<string>;
  projects: Map<string, ProjectSummaryV1>;
}

function conflict(field: string): never {
  fail('CONFLICTING_CHANGE', 'Use each task field once.', { field });
}
function merge(previous: TaskChange, change: TaskChange): TaskChange {
  for (const field of Object.keys(change))
    if (field !== 'set' && field !== 'target' && field in previous) conflict(field);
  for (const field of Object.keys(change.set ?? {}))
    if (field in (previous.set ?? {})) conflict(field);
  return { ...previous, ...change, set: { ...previous.set, ...change.set } };
}
function validate(change: TaskChange): void {
  if (
    !Object.keys(change).some((k) => k !== 'target' && k !== 'set') &&
    Object.keys(change.set ?? {}).length === 0
  )
    fail('EMPTY_CHANGE', 'Supply at least one task change.');
  const single = [change.set?.title, change.addComment, change.editComment, change.addChildren];
  if (change.target.startsWith('s_') && single.some((field) => field !== undefined))
    fail(
      'EXACT_TASK_REQUIRED',
      'Use an individual task reference for titles, comments and children.',
    );
}
async function expand(
  ctx: McpContext,
  input: UpdateInput,
): Promise<Map<string, { dto: TaskDtoV1; change: TaskChange }>> {
  const targets = new Map<string, { dto: TaskDtoV1; change: TaskChange }>();
  for (const change of input.changes) {
    validate(change);
    for (const dto of await verifiedTargets(ctx, change.target)) {
      const previous = targets.get(dto.target);
      if (previous != null && previous.dto.revision !== dto.revision)
        fail('STALE_REF', 'Do not mix different revisions of one task.');
      targets.set(dto.target, {
        dto,
        change: previous != null ? merge(previous.change, change) : change,
      });
    }
  }
  return targets;
}

function statusFor(set: TaskChange['set'], catalog: StatusCatalogV1): Status | undefined {
  const { status, statusSymbol } = set ?? {};
  if (status === undefined && statusSymbol == null) return;
  if (status !== undefined && statusSymbol != null) conflict('status');
  const symbol = statusSymbol === 'X' ? 'x' : statusSymbol;
  const entry = catalog.items.find((item) =>
    status !== undefined ? item.status === status && item.defaultForStatus : item.symbol === symbol,
  );
  if (entry == null)
    fail('UNSUPPORTED_STATUS', 'Choose a configured status.', {
      field: status !== undefined ? 'status' : 'statusSymbol',
      allowed: catalog.items,
    });
  return { ...entry, complete: status === 'done' };
}
function titleWithLinks(before: string, title: string): string {
  const retained = preserveAuthoredAnnotations(before, title);
  const links = parseSourceReferences(before)
    .map((link) => link.raw)
    .filter((raw) => !retained.includes(raw));
  return [retained, ...links].join(' ');
}
export function plannedFields(
  dto: TaskDtoV1,
  change: Pick<TaskChange, 'set' | 'shift'>,
): NonNullable<TaskChange['set']> {
  const set = { ...change.set };
  for (const field of change.shift?.fields ?? []) {
    if (set[field] !== undefined) conflict(field);
    const date = dto.dates[field];
    if (date != null) {
      const value = shiftLocalDate(localDate(date), available(change.shift).days);
      if (value === undefined)
        fail('INVALID_DATE', 'The shifted date is outside the calendar.', { field });
      set[field] = value;
    }
  }
  checkDates(dto, set);
  return set;
}
function checkDates(dto: TaskDtoV1, set: NonNullable<TaskChange['set']>): void {
  const start = set.start === undefined ? dto.dates.start : set.start;
  const due = set.due === undefined ? dto.dates.due : set.due;
  if (start != null && due != null && start > due)
    fail('INVALID_DATE', 'The task cannot start after its due date.', { field: 'due' });
}
function patchFor(dto: TaskDtoV1, change: TaskChange): TaskPatchV1 {
  const set = plannedFields(dto, change);
  if (set.recurrence != null && parseRecurrenceRule(set.recurrence).type === 'invalid')
    fail('INVALID_ARGUMENT', 'Use a supported English recurrence rule.', { field: 'recurrence' });
  return {
    ...fields(set),
    ...(set.title != null
      ? { markdownTitle: { type: 'set', value: titleWithLinks(dto.markdownTitle, set.title) } }
      : {}),
    ...tagPatch(change),
  };
}
function tagPatch(change: TaskChange): TaskPatchV1 {
  const add = change.addTags?.map(normalizeTag),
    remove = change.removeTags?.map(normalizeTag);
  if (add === undefined && remove === undefined) return {};
  if (add?.some((tag) => remove?.some((other) => sameTag(tag, other)) === true) === true)
    conflict('tags');
  return {
    tags: { ...(add !== undefined ? { add } : {}), ...(remove !== undefined ? { remove } : {}) },
  };
}
function content(ctx: McpContext, dto: TaskDtoV1, change: TaskChange, row: Row): Edit {
  const { target } = dto;
  const operations: TaskContentOperationV1[] = [];
  const edit: Edit = { row, operations };
  const patch = patchFor(dto, change);
  const { addComment, set } = change;
  comments(ctx, dto, change, edit);
  if (Object.keys(patch).length > 0) operations.push({ type: 'patch', target, patch });
  if (set?.description !== undefined) {
    if (set.description != null && !isValidTaskDescription(set.description))
      fail('INVALID_ARGUMENT', 'Use a valid task description.');
    operations.push({ type: 'description', target, text: set.description });
  }
  if (addComment != null) operations.push({ type: 'add-comment', target, text: addComment });
  for (const markdownTitle of change.addChildren ?? [])
    operations.push({ type: 'add-child', target, markdownTitle });
  return edit;
}

function comments(ctx: McpContext, dto: TaskDtoV1, change: TaskChange, edit: Edit): void {
  const { addComment, editComment } = change;
  const { target } = dto;
  const { operations } = edit;
  for (const text of [addComment, editComment?.text])
    if (text !== undefined && normalizeCommentText(text).type !== 'ready')
      fail('INVALID_ARGUMENT', 'Use valid comment text.');
  if (editComment != null) {
    const ref = ctx.load<CommentRef>(editComment.ref, 'c');
    if (ref.owner !== target || ref.revision !== dto.revision)
      fail('COMMENT_OWNER', 'Read comments on this exact task again.');
    if (ref.expires <= Date.now()) fail('STALE_REF', 'Read comments on this task again.');
    edit.comment = ref;
    operations.push({ type: 'update-comment', target: ref.target, text: editComment.text });
  }
}
async function allowedCompletion(
  ctx: McpContext,
  dto: TaskDtoV1,
  completions: Set<string>,
): Promise<boolean> {
  if (dto.onCompletion !== 'delete') return true;
  const tree = await readTree(ctx, dto);
  for (const node of taskNodes(tree)) if (!completions.has(node.target)) return false;
  return true;
}

export async function rootTarget(
  ctx: McpContext,
  dto: TaskDtoV1,
  parents = new Map<string, string>(),
): Promise<string> {
  let current = dto;
  while (current.parentTarget != null) {
    const known = parents.get(current.parentTarget);
    if (known != null) return known;
    current = checked(await ctx.api.tasks.get(current.parentTarget, { signal: ctx.signal }));
  }
  return current.target;
}
function addStatus(edit: Edit, status: Status | undefined, dto: TaskDtoV1): void {
  if (
    status === undefined ||
    dto.statusSymbol === status.symbol ||
    (status.complete && dto.status === 'done')
  )
    return;
  edit.status = status;
  edit.row.preview = {
    status: status.status,
    statusSymbol: status.symbol,
    onCompletion: dto.onCompletion,
  };
}
function checkRecurringMove(dto: TaskDtoV1, edit: Edit, set: TaskChange['set']): void {
  const recurrence = set?.recurrence === undefined ? dto.recurrence : set.recurrence;
  if (
    edit.status?.status === 'done' &&
    dto.status !== 'done' &&
    recurrence != null &&
    parseRecurrenceRule(recurrence).type === 'valid'
  )
    fail(
      'RECURRING_MOVE',
      'Completing before moving leaves the next occurrence in the original note. To keep the series together, move first and complete the returned task ref in a separate call.',
    );
}
async function addMove(batch: Batch, work: Work, edit: Edit, change: TaskChange): Promise<void> {
  const { ctx } = batch;
  const dto = available(edit.row.task);
  const ref = available(change.moveToProject);
  const project = ctx.getProject(ref);
  if (
    dto.parentTarget !== undefined ||
    project.path === dto.source.path ||
    (edit.status?.status === 'done' && dto.onCompletion === 'delete')
  )
    fail('INVALID_MOVE', 'Move a retained root task to a different project.');
  checkRecurringMove(dto, edit, change.set);
  edit.move = project.target;
  edit.row.preview = { ...edit.row.preview, moveToProject: ref };
  work.projects.set(project.target, await currentProject(ctx.api, project));
}
async function blocked(batch: Batch, work: Work, edit: Edit, change: TaskChange): Promise<boolean> {
  const { row, status } = edit;
  const dto = available(row.task);
  if (
    status?.status === 'done' &&
    dto.onCompletion === 'delete' &&
    (change.addChildren !== undefined ||
      !(await allowedCompletion(batch.ctx, dto, work.completions)))
  ) {
    row.state = 'skipped';
    row.code = 'WOULD_REMOVE_UNSELECTED_CHILDREN';
    return true;
  }
  return false;
}
async function actionable(
  batch: Batch,
  work: Work,
  edit: Edit,
  change: TaskChange,
): Promise<boolean> {
  const { row } = edit;
  if (await blocked(batch, work, edit, change)) return false;
  if (change.moveToProject !== undefined) await addMove(batch, work, edit, change);
  if (edit.status !== undefined || edit.move !== undefined || edit.operations.length > 0)
    return true;
  row.state = change.shift !== undefined ? 'skipped' : 'noop';
  if (change.shift !== undefined) row.code = 'NO_DATES';
  return false;
}

function source(group: Edit[]): TaskDtoV1['source'] {
  return available(group[0]?.row.task).source;
}
function checkDescendantMove(
  ctx: McpContext,
  dto: TaskDtoV1,
  root: string,
  project?: string,
): void {
  // The move receipt identifies the new root only. Even an unchanged child loses its ref.
  if (
    root !== dto.target &&
    project !== undefined &&
    ctx.getProject(project).path !== dto.source.path
  )
    fail(
      'MOVE_WITH_DESCENDANTS',
      'Move the root first. Use get_tasks with children on its new ref, then edit the subtasks with their new refs.',
    );
}
export async function changesFor(batch: Batch, input: UpdateInput): Promise<Work> {
  const ctx = batch.ctx;
  const targets = await expand(ctx, input);
  const groups = new Map<string, Edit[]>();
  const catalog = checked(await ctx.api.tasks.statuses({ signal: ctx.signal }));
  // Resolve completion intent before filtering no-ops or checking a deleting parent.
  const changes = [...targets.values()].map(({ dto, change }) => ({
    dto,
    change,
    status: statusFor(change.set, catalog),
  }));
  const completions = new Set(
    changes.filter(({ status }) => status?.status === 'done').map(({ dto }) => dto.target),
  );
  const work: Work = { groups: [], completions, projects: new Map() };
  const parents = new Map<string, string>();
  for (const { dto, change, status } of changes) {
    ctx.signal.throwIfAborted();
    await currentTask(ctx.api, dto);
    const edit = content(ctx, dto, change, batch.add(dto));
    addStatus(edit, status, dto);
    const root = await rootTarget(ctx, dto, parents);
    parents.set(dto.target, root);
    checkDescendantMove(ctx, dto, root, targets.get(root)?.change.moveToProject);
    if (!(await actionable(batch, work, edit, change))) continue;
    const group = groups.get(root) ?? [];
    group.push(edit);
    groups.set(root, group);
  }
  // Work upwards within each note so earlier roots retain their source coordinates.
  work.groups = [...groups.values()].sort((a, b) => {
    const byPath = source(a).path.localeCompare(source(b).path);
    return byPath === 0 ? source(b).line - source(a).line : byPath;
  });
  return work;
}
