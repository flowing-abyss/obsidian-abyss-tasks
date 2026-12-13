import type {
  ProjectDtoV1,
  ProjectFieldAssignmentV1,
  ProjectSchemaV1,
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
import { ClientFailure } from './failure';

export function validProjectStatus(
  schema: ProjectSchemaV1,
  statusId: string | null | undefined,
): boolean {
  return (
    statusId === undefined ||
    (schema.fields.some((f) => f.kind === 'status' && f.writable) &&
      (statusId === null || schema.statuses.some((s) => s.id === statusId)))
  );
}

export function invalidProjectField(
  schema: ProjectSchemaV1,
  fields: readonly ProjectFieldAssignmentV1[],
  rejectValue?: (value: unknown) => boolean,
): string | undefined {
  const seen = new Set<string>();
  for (const { fieldId, value } of fields) {
    const field = schema.fields.find((f) => f.id === fieldId);
    if (
      seen.has(fieldId) ||
      field?.kind !== 'field' ||
      !field.writable ||
      (value !== null && !fieldCompatible(field, value)) ||
      rejectValue?.(value) === true
    )
      return fieldId;
    seen.add(fieldId);
  }
  return undefined;
}

export function validateProjectName(name: string | undefined): void {
  if (name !== undefined && (name.trim().length === 0 || /[\r\n\0]/u.test(name)))
    throw new ClientFailure('PROJECT_VALUE', 'Use a nonempty, single-line project name.');
}

export function validateProjectDates(
  assignments: readonly ProjectFieldAssignmentV1[],
  before?: ProjectDtoV1,
): void {
  const fields = new Map(
    (before?.fields ?? []).flatMap((f) =>
      f.state === 'value' ? [[f.fieldId, f.value] as const] : [],
    ),
  );
  for (const { fieldId, value } of assignments) {
    if (value === null) fields.delete(fieldId);
    else fields.set(fieldId, value);
  }
  const start = parseProjectDate(fields.get('start')),
    end = parseProjectDate(fields.get('end'));
  if (start !== undefined && end !== undefined && start.value.getTime() > end.value.getTime())
    throw new ClientFailure('PROJECT_VALUE', 'End date must be on or after start date.');
}

export function sameProjectSchema(before: ProjectSchemaV1, current: ProjectSchemaV1): boolean {
  return (
    before.providerEpoch === current.providerEpoch &&
    before.scopeRevision === current.scopeRevision &&
    before.semanticsRevision === current.semanticsRevision &&
    JSON.stringify([before.fields, before.statuses, before.defaultStatusId]) ===
      JSON.stringify([current.fields, current.statuses, current.defaultStatusId])
  );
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
