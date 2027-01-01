import { recognizeTaskInput, type TaskInputServices } from '../../application/TaskInputRecognizer';
import { parseRecurrenceRule } from '../../domain/recurrence';
import { StatusCatalog } from '../../domain/StatusCatalog';
import { buildInputBody } from '../../domain/taskInputBody';
import {
  formattedRanges,
  inputRangesOverlap,
  maskInputRanges,
  noteLiteralRanges,
  validInputRange,
} from '../../domain/taskInputGuards';
import { inspectTaskInput } from '../../domain/taskInputInspection';
import { projectTaskInput, type TaskInputProjection } from '../../domain/taskInputProjection';
import { createTaskInputState } from '../../domain/taskInputState';
import type { TaskInputRange } from '../../domain/taskInputTypes';
import {
  parseTaskLineSourceModel,
  type TaskLineSourceCarrier,
  type TaskLineSourceModel,
} from '../../domain/taskLineSourceModel';
import type { LocalDate, TaskPlanning, TaskPriority } from '../../domain/types';
import { isSingleLineText, localDate } from '../../domain/validation';
import { languageRegistry, localeIds } from '../input/languageRegistry';
import { TaskMarkdownCodec, type LineEdit } from './TaskMarkdownCodec';

// These edits never read or write status semantics.
const codec = new TaskMarkdownCodec(new StatusCatalog([]));

export function noteTaskMarker(
  line: string,
): { statusSymbol: string; priority: TaskPriority } | undefined {
  const parsed = parseTaskLineSourceModel(line);
  if (parsed === null) return undefined;
  return { statusSymbol: parsed.statusSymbol, priority: parsed.priority };
}

export interface NoteTaskSuggestion extends TaskInputRange {
  readonly referenceDate: LocalDate;
  readonly planning: Pick<TaskPlanning, 'due' | 'time'>;
  readonly previous: { due?: string; time?: string };
  readonly recurrence?: string;
  readonly line: string;
  readonly preview: string;
  /** Source spans of the recognized date, clock and recurrence. */
  readonly ranges: readonly TaskInputRange[];
}

interface Recognized {
  readonly referenceDate: LocalDate;
  readonly projection: TaskInputProjection;
  readonly ranges: readonly TaskInputRange[];
  readonly markdownBody: string;
}

function recognize(raw: string, services: TaskInputServices): Recognized | undefined {
  const inspection = inspectTaskInput(raw);
  const protectedRanges = noteLiteralRanges(raw, inspection.protectedRanges, false);
  const reference = services.readReference();
  const {
    candidates,
    recurrences,
    protectedRanges: repeatProtection,
  } = recognizeTaskInput(services, { text: raw, reference, protectedRanges });
  const repeats = recurrences.flatMap((candidate) => candidate.ranges);
  const barriers = [...protectedRanges, ...repeats];
  // The parser protects unsupported expressions too. Never accept just their date or clock.
  if (
    repeatProtection.some(
      (range) => !barriers.some((other) => other.from <= range.from && range.to <= other.to),
    )
  )
    return undefined;
  if (candidates.some((point) => point.status !== 'point' || point.reason !== undefined))
    return undefined;
  const ranges = [...candidates.flatMap((point) => point.ranges), ...repeats];
  if (ranges.length === 0) return undefined;
  // Do not turn a formatted date with an unformatted clock into a clock alone.
  const formatting = formattedRanges(maskInputRanges(raw, protectedRanges));
  if (
    ranges.some(
      (range) =>
        !validInputRange(raw, range) ||
        formatting.some((other) => inputRangesOverlap(range, other)) ||
        protectedRanges.some((other) => inputRangesOverlap(range, other)),
    )
  )
    return undefined;
  // Only free the specific role being rescheduled. The original token is still
  // protected from recognition, and the codec replaces it in place on acceptance.
  const carriers = inspection.carriers.filter(
    ({ role }) =>
      (role !== 'due' && role !== 'time') ||
      !candidates.some((point) => point[role === 'due' ? 'date' : 'time'] !== undefined),
  );
  const projection = projectTaskInput({
    state: createTaskInputState(raw),
    inspection: { ...inspection, carriers },
    reference,
    candidates,
    recurrences,
    sourcePlanning: {},
  });
  if (!fullyBound(projection)) return undefined;
  // Capture owns delimiters around existing tags and fields. In a note only consume
  // separators belonging to the accepted natural phrases.
  const { markdownBody } = buildInputBody(raw, ranges, ranges, protectedRanges);
  if (!visibleTitle(markdownBody)) return undefined;
  return { projection, ranges, markdownBody, referenceDate: reference.localDate };
}

function visibleTitle(text: string): boolean {
  const comments = noteLiteralRanges(text, []).filter(
    ({ from }) => text.startsWith('<!--', from) || text.startsWith('%%', from),
  );
  const title = maskInputRanges(text, comments).trim();
  return title !== '' && !/(?:\*{4}|_{4}|~{4}|={4})/u.test(title);
}

function fullyBound(projection: TaskInputProjection): boolean {
  if (projection.ambiguity || !projection.hasAuthoredTitle) return false;
  const roles = new Set(projection.bindings.map(({ role }) => role));
  if (projection.recurrences.length > 0 && !roles.has('recurrence')) return false;
  return projection.candidates.every(
    (point) =>
      (point.date === undefined || roles.has('due')) &&
      (point.time === undefined || roles.has('time')),
  );
}

function unfinishedTail(line: string, ranges: readonly TaskInputRange[]): boolean {
  const end = ranges.reduce((to, range) => Math.max(to, range.to), 0);
  const tail = line.slice(end).trim().toLowerCase();
  return (
    /^(?:(?:or|или)(?:\s|$)|或)/u.test(tail) ||
    localeIds.some((id) =>
      languageRegistry[id].recurrence.clockCues.some((cue) => {
        if (tail === cue) return true;
        if (!tail.startsWith(`${cue} `)) return false;
        // A preposition also introduces places. Only suppress a time-like continuation.
        return /^(?:\d|noon\b|midnight\b|полдень|полночь)/u.test(
          tail.slice(cue.length).trimStart(),
        );
      }),
    )
  );
}

type Changes = Pick<NoteTaskSuggestion, 'planning' | 'recurrence'>;
function changesFor(projection: TaskInputProjection): Changes {
  const roles = new Set(projection.bindings.map((binding) => binding.role));
  const { due, time, recurrence } = projection.initial;
  return {
    planning: {
      ...(roles.has('due') && due?.type === 'set' ? { due: due.value } : {}),
      ...(roles.has('time') && time?.type === 'set' ? { time: time.value } : {}),
    },
    ...(roles.has('recurrence') && recurrence?.type === 'set'
      ? { recurrence: recurrence.value }
      : {}),
  };
}
function editsFor({ planning: { due, time }, recurrence }: Changes): LineEdit[] {
  const edits: LineEdit[] = [];
  if (time !== undefined) edits.push({ type: 'set-time', value: time });
  if (recurrence !== undefined) edits.push({ type: 'set-recurrence', value: recurrence });
  if (due !== undefined) edits.push({ type: 'set-date', field: 'due', value: due });
  return edits;
}
function previousValues(
  model: TaskLineSourceModel,
  { planning }: Changes,
): NoteTaskSuggestion['previous'] {
  const previous: { due?: string; time?: string } = {};
  for (const role of ['due', 'time'] as const) {
    const old = model.planning[role];
    if (old !== undefined && planning[role] !== undefined && old !== planning[role])
      previous[role] = old;
  }
  return previous;
}

function token(model: TaskLineSourceModel, range: TaskInputRange): string {
  return model.original.slice(range.from, range.to);
}

function sameTokens(
  model: TaskLineSourceModel,
  original: readonly TaskLineSourceCarrier[],
  result: TaskLineSourceModel,
  retained: readonly TaskLineSourceCarrier[],
): boolean {
  return (
    original.length === retained.length &&
    original.every((carrier, index) => {
      const other = retained[index];
      return other?.kind === carrier.kind && token(model, carrier) === token(result, other);
    })
  );
}

function ambiguous(model: TaskLineSourceModel): boolean {
  return model.carriers.some(
    ({ kind }) =>
      kind === 'malformed-known' ||
      (kind !== 'title' && kind !== 'tag' && model.occurrences.get(kind)?.length !== 1),
  );
}

function validLine(line: string): TaskLineSourceModel | undefined {
  if (!isSingleLineText(line)) return undefined;
  const model = parseTaskLineSourceModel(line);
  if (model === null || ambiguous(model) || codec.validateLine(line).length > 0) return undefined;
  // Created dates are read-only and outside the codec's editable field validation.
  if (model.planning.created !== undefined) {
    try {
      localDate(model.planning.created);
    } catch {
      return undefined;
    }
  }
  if (/\s\^\S/u.test(line.slice(0, textEnd(model)))) return undefined;
  if (model.carriers.some(isField) && movableFields(model, textEnd(model)).length === 0)
    return undefined;
  return model;
}

function applySuggestion(
  model: TaskLineSourceModel,
  offset: number,
  { projection, markdownBody }: Recognized,
): (Pick<NoteTaskSuggestion, 'line' | 'preview' | 'previous'> & Changes) | undefined {
  const changes = changesFor(projection);
  const edits = editsFor(changes);
  const edited = codec.applyLineEdits(model.original.slice(0, offset) + markdownBody, edits);
  if (edited.type !== 'changed') return undefined;
  const result = validLine(edited.content);
  if (result === undefined) return undefined;
  const inserted = (field: TaskLineSourceCarrier): boolean =>
    projection.bindings.some(({ role }) => role === field.kind);
  const added = result.carriers.filter(inserted);
  // A time edit can also shorten an existing duration. Only offer the exact visible change.
  if (
    added.length !== edits.length ||
    !sameTokens(
      model,
      model.carriers.filter((field) => field.kind === 'recurrence' || !inserted(field)),
      result,
      result.carriers.filter((field) => !inserted(field)),
    )
  )
    return undefined;
  return {
    ...changes,
    previous: previousValues(model, changes),
    line: edited.content + model.original.slice(model.original.trimEnd().length),
    preview: added.map((field) => token(result, field)).join(' '),
  };
}

export function noteTaskSuggestion(
  line: string,
  services: TaskInputServices,
): NoteTaskSuggestion | undefined {
  const model = validLine(line);
  if (model === undefined) return undefined;
  const start = model.spans[0]?.to;
  if (start === undefined) return undefined;
  const raw = line.slice(start).trim();
  const recognized = recognize(raw, services);
  if (recognized === undefined || unfinishedTail(raw, recognized.ranges)) return undefined;
  const offset = line.trimEnd().length - raw.length;
  const ranges = recognized.ranges
    .map(({ from, to }) => ({ from: from + offset, to: to + offset }))
    .sort((a, b) => a.from - b.from);
  const first = ranges[0],
    last = ranges[ranges.length - 1];
  if (first === undefined || last === undefined) return undefined;
  const result = applySuggestion(model, offset, recognized);
  if (result === undefined) return undefined;
  return {
    ...result,
    referenceDate: recognized.referenceDate,
    from: first.from,
    to: last.to,
    ranges,
  };
}

function isField({ kind }: TaskLineSourceCarrier): boolean {
  return kind !== 'title' && kind !== 'tag' && kind !== 'block-id';
}

function textEnd(model: TaskLineSourceModel): number {
  const block = model.occurrences.get('block-id')?.[0];
  return model.original.slice(0, block?.from ?? model.contentEnd).trimEnd().length;
}

function standalone(line: string, field: TaskLineSourceCarrier, end: number): boolean {
  return (
    /\s/u.test(line[field.from - 1] ?? '') && (field.to === end || /\s/u.test(line[field.to] ?? ''))
  );
}

function movableFields(model: TaskLineSourceModel, end: number): TaskLineSourceCarrier[] {
  const line = model.original;
  const atoms = model.carriers.filter(({ kind }) => kind === 'title');
  const literals = noteLiteralRanges(line, atoms);
  if (/\s\^\S/u.test(maskInputRanges(line.slice(0, end), literals))) return [];
  const fields: TaskLineSourceCarrier[] = [];
  for (const field of model.carriers.filter(isField)) {
    // A valid prefix of an unsupported rule can mean something quite different.
    // Never turn "every day except ..." into an active daily recurrence on blur.
    if (
      (field.kind === 'recurrence' &&
        (typeof field.value !== 'string' || parseRecurrenceRule(field.value).type !== 'valid')) ||
      !standalone(line, field, end) ||
      literals.some((range) => inputRangesOverlap(field, range))
    )
      return [];
    fields.push(field);
  }
  return fields;
}

/** Move each field together with its own leading whitespace, keeping the title runs intact. */
function moveFields(
  model: TaskLineSourceModel,
  fields: readonly TaskLineSourceCarrier[],
  end: number,
): string {
  const line = model.original;
  let title = '',
    metadata = '',
    cursor = 0;
  for (const field of fields) {
    const gap = line.slice(cursor, field.from);
    const text = gap.trimEnd();
    title += text;
    metadata += gap.slice(text.length) + token(model, field);
    cursor = field.to;
  }
  return title + line.slice(cursor, end) + metadata + line.slice(end);
}

export function normalizeNoteTaskLine(line: string): string {
  if (!isSingleLineText(line)) return line;
  const model = parseTaskLineSourceModel(line);
  if (model === null || ambiguous(model) || !model.carriers.some(isField)) return line;
  const end = textEnd(model);
  const fields = movableFields(model, end);
  if (fields.length === 0) return line;
  const candidate = moveFields(model, fields, end);
  if (candidate === line) return line;
  const result = validLine(candidate);
  if (result === undefined || !sameTokens(model, fields, result, result.carriers.filter(isField)))
    return line;
  const retained = (carrier: TaskLineSourceCarrier): boolean => !isField(carrier);
  return sameTokens(
    model,
    model.carriers.filter(retained),
    result,
    result.carriers.filter(retained),
  )
    ? candidate
    : line;
}
