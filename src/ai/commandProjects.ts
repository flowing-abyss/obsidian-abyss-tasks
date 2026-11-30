import type {
  ProjectDtoV1,
  ProjectFieldAssignmentV1,
  ProjectSchemaV1,
  StatusCatalogV1,
  TaskCreateTreeV1,
} from '../../api';
import { parseProjectDate } from '../projects/projectDateValue';
import { fieldCompatible } from '../projects/projectMetadataPolicy';
import {
  durationMinutes,
  isSingleLineText,
  isValidTaskDescription,
  localDate,
  localTime,
  normalizeCommentText,
  normalizeTaskTagInput,
  parseRecurrenceRule,
} from '../tasks';
import { CommandFailure, type CommandChange, type CommandFocus } from './commandTypes';

export function projectMoveWithDescendantFocus(
  changes: readonly CommandChange[],
  focus: readonly CommandFocus[],
): Extract<CommandChange, { kind: 'project-move' }> | undefined {
  const selected = new Set(
    focus.filter((entry) => entry.kind === 'task').map((entry) => entry.target),
  );
  const contains = (tree: Extract<CommandChange, { kind: 'project-move' }>['before']): boolean =>
    tree.children.some((child) => selected.has(child.target) || contains(child));
  return changes.find(
    (change): change is Extract<CommandChange, { kind: 'project-move' }> =>
      change.kind === 'project-move' && contains(change.before),
  );
}

export function validateCommandProject(
  schema: ProjectSchemaV1,
  input: {
    readonly name?: string;
    readonly fields?: readonly ProjectFieldAssignmentV1[];
    readonly statusId?: string | null;
  },
  before?: ProjectDtoV1,
): void {
  if (input.name !== undefined && (input.name.trim().length === 0 || /[\r\n\0]/u.test(input.name)))
    throw new CommandFailure('PROJECT_VALUE', 'Use a nonempty, single-line project name.');
  validateStatus(schema, input.statusId);
  const seen = new Set<string>();
  const fields = new Map(
    (before?.fields ?? []).flatMap((f) =>
      f.state === 'value' ? [[f.fieldId, f.value] as const] : [],
    ),
  );
  for (const assignment of input.fields ?? []) {
    validateField(schema, assignment, seen);
    if (assignment.value === null) fields.delete(assignment.fieldId);
    else fields.set(assignment.fieldId, assignment.value);
  }
  validateRange(fields.get('start'), fields.get('end'));
}
function validateStatus(schema: ProjectSchemaV1, statusId: string | null | undefined): void {
  if (statusId === undefined) return;
  if (
    !schema.fields.some((f) => f.kind === 'status' && f.writable) ||
    (statusId !== null && !schema.statuses.some((s) => s.id === statusId))
  )
    throw new CommandFailure('PROJECT_VALUE', 'Choose a writable configured project status.');
}
function validateField(
  schema: ProjectSchemaV1,
  assignment: ProjectFieldAssignmentV1,
  seen: Set<string>,
): void {
  const field = schema.fields.find((f) => f.id === assignment.fieldId);
  if (
    seen.has(assignment.fieldId) ||
    field?.kind !== 'field' ||
    !field.writable ||
    (assignment.value !== null && !fieldCompatible(field, assignment.value))
  )
    throw new CommandFailure(
      'PROJECT_VALUE',
      `Use a valid value for writable project field ${assignment.fieldId}.`,
    );
  seen.add(assignment.fieldId);
}
function validateRange(startValue: unknown, endValue: unknown): void {
  const start = parseProjectDate(startValue),
    end = parseProjectDate(endValue);
  if (start !== undefined && end !== undefined && start.value.getTime() > end.value.getTime())
    throw new CommandFailure('PROJECT_VALUE', 'End date must be on or after start date.');
}
export function sameCommandProjectSchema(
  before: ProjectSchemaV1,
  current: ProjectSchemaV1,
): boolean {
  return (
    before.providerEpoch === current.providerEpoch &&
    before.scopeRevision === current.scopeRevision &&
    before.semanticsRevision === current.semanticsRevision &&
    JSON.stringify([before.fields, before.statuses, before.defaultStatusId]) ===
      JSON.stringify([current.fields, current.statuses, current.defaultStatusId])
  );
}

export function projectTaskNodes(trees: readonly TaskCreateTreeV1[] = []): TaskCreateTreeV1[] {
  return trees.flatMap((node) => [node, ...projectTaskNodes(node.children)]);
}

export function projectTaskEdits(
  prior: readonly TaskCreateTreeV1[] | undefined,
  next: readonly TaskCreateTreeV1[] | undefined,
): number {
  if (next === undefined) return 0;
  const before = projectTaskNodes(prior),
    after = projectTaskNodes(next);
  const same = after.filter(
    (node, index) => JSON.stringify(node) === JSON.stringify(before[index]),
  );
  return Math.max(before.length, after.length) - same.length;
}

function validTaskPlanning(initial: NonNullable<TaskCreateTreeV1['initial']>): boolean {
  const date = (field: typeof initial.due): string | undefined =>
    field?.type === 'set' ? localDate(field.value) : undefined;
  try {
    date(initial.scheduled);
    const start = date(initial.start),
      due = date(initial.due);
    if (initial.time?.type === 'set') localTime(initial.time.value);
    if (initial.durationMinutes?.type === 'set') durationMinutes(initial.durationMinutes.value);
    return start === undefined || due === undefined || start <= due;
  } catch {
    return false;
  }
}

function validTaskText(node: TaskCreateTreeV1): boolean {
  return (
    isSingleLineText(node.markdownTitle) &&
    node.markdownTitle.trim().length > 0 &&
    !node.markdownTitle.includes('\0') &&
    isValidTaskDescription(node.description ?? '') &&
    (node.comments ?? []).every((comment) => normalizeCommentText(comment.text).type === 'ready')
  );
}

function validDraftTags(tags: NonNullable<TaskCreateTreeV1['initial']>['tags']): boolean {
  const values = [...(tags?.add ?? []), ...(tags?.remove ?? [])];
  return values.every((tag) => tag.length <= 512 && normalizeTaskTagInput(tag)?.length === 1);
}

export function validProjectTask(node: TaskCreateTreeV1): boolean {
  if (!validTaskText(node)) return false;
  const initial = node.initial ?? {};
  return (
    validTaskPlanning(initial) &&
    validDraftTags(initial.tags) &&
    (initial.recurrence?.type !== 'set' ||
      parseRecurrenceRule(initial.recurrence.value).type !== 'invalid')
  );
}

export async function validateProjectTaskStatuses(
  trees: readonly TaskCreateTreeV1[] | undefined,
  read: () => Promise<StatusCatalogV1>,
): Promise<void> {
  const symbols = projectTaskNodes(trees).flatMap((node) =>
    node.initial?.statusSymbol === undefined ? [] : [node.initial.statusSymbol],
  );
  if (symbols.length === 0) return;
  const catalog = await read();
  if (symbols.some((symbol) => !catalog.items.some((status) => status.symbol === symbol)))
    throw new CommandFailure('UNSUPPORTED_STATUS', 'Choose a configured task status.');
}
