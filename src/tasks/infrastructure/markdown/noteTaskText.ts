import { recognizeTaskInput, type TaskInputServices } from '../../application/TaskInputRecognizer';
import { parseRecurrenceRule } from '../../domain/recurrence';
import { StatusCatalog } from '../../domain/StatusCatalog';
import { buildInputBody } from '../../domain/taskInputBody';
import {
  htmlElementBarriers,
  inputRangesOverlap,
  inputTextBarriers,
  maskInputRanges,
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
import { englishRecurrenceInput } from '../input/recurrence/englishRecurrenceInput';
import { RecurrenceTextInputParser } from '../input/RecurrenceTextInputParser';
import { TaskMarkdownCodec, type LineEdit } from './TaskMarkdownCodec';

// These edits never read or write status semantics.
const codec = new TaskMarkdownCodec(new StatusCatalog([]));
const canonicalRecurrence = new RecurrenceTextInputParser([englishRecurrenceInput]);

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

function noteLiterals(text: string, raw: string): TaskInputRange[] {
  const ranges: TaskInputRange[] = [];
  for (const match of text.matchAll(/\([^()\n]*/gu)) {
    if (match[0].includes('::'))
      ranges.push({ from: match.index, to: match.index + match[0].length });
  }
  for (const match of raw.matchAll(/\S+/gu)) {
    const word = match[0];
    if (word.includes('@') || word.includes('://') || word.includes(']('))
      ranges.push({ from: match.index, to: match.index + word.length });
  }
  return ranges;
}

/** Unfinished links, plugin fields and Obsidian comments are also opaque in a live draft. */
function literalRanges(raw: string, atoms: readonly TaskInputRange[]): TaskInputRange[] {
  const ranges = inputTextBarriers(raw, atoms);
  ranges.push(...htmlElementBarriers(raw, atoms));
  const text = maskInputRanges(raw, ranges);
  ranges.push(...noteLiterals(text, raw));
  let cursor = 0;
  for (const match of text.matchAll(/%%|\[/gu)) {
    if (match.index < cursor) continue;
    const close = match[0] === '[' ? ']' : '%%';
    const end = text.indexOf(close, match.index + match[0].length);
    cursor = end < 0 ? text.length : end + close.length;
    // Complete links are already masked by the codec.
    if (close === ']' && text[cursor] === '(') cursor = text.length;
    ranges.push({ from: match.index, to: cursor });
  }
  return ranges;
}

interface Recognized {
  readonly referenceDate: LocalDate;
  readonly projection: TaskInputProjection;
  readonly ranges: readonly TaskInputRange[];
  readonly markdownBody: string;
}

function recognize(raw: string, services: TaskInputServices): Recognized | undefined {
  const inspection = inspectTaskInput(raw);
  const protectedRanges = literalRanges(raw, inspection.protectedRanges);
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
  if (
    ranges.length === 0 ||
    ranges.some(
      (range) =>
        !validInputRange(raw, range) ||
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
  const comments = literalRanges(text, []).filter(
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
      languageRegistry[id].recurrence.clockCues.some(
        (cue) => tail === cue || tail.startsWith(`${cue} `),
      ),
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

function belongsToDraft(
  line: string,
  start: number,
  ranges: readonly TaskInputRange[],
  touched: readonly TaskInputRange[] | undefined,
): boolean {
  if (touched === undefined) return true;
  if (ranges.every((range) => touched.some((span) => inputRangesOverlap(span, range)))) return true;
  // A date alone is an unfinished draft. If the user wrote the entire title
  // after resuming, include that date. Keep old dates in existing titles inert.
  return (
    maskInputRanges(line, [...ranges, ...touched])
      .slice(start)
      .trim() === ''
  );
}

export function noteTaskSuggestion(
  line: string,
  services: TaskInputServices,
  touched?: readonly TaskInputRange[],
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
  if (!belongsToDraft(line, start, ranges, touched)) return undefined;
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

function recurrenceTail(rest: string): boolean {
  const next = rest.trimStart().toLowerCase();
  const head = /^\p{L}+/u.exec(next)?.[0];
  if (
    head === undefined ||
    englishRecurrenceInput.weekdayAbbreviations?.includes(head) === true ||
    ['unless', 'to', 'except', 'plus'].includes(head)
  )
    return false;
  return /^\s/u.test(rest) && !englishRecurrenceInput.isContinuation(next);
}

/** The line reader includes prose up to the next marker in a repeat value. Recover only a
 * complete, canonical prefix whose remainder cannot continue the recurrence grammar. */
function recurrenceField(field: TaskLineSourceCarrier): TaskLineSourceCarrier | undefined {
  const text = field.value;
  if (typeof text !== 'string') return undefined;
  if (parseRecurrenceRule(text).type === 'valid') return field;
  const { candidates } = canonicalRecurrence.extract({ text, protectedRanges: [] });
  const prefix = candidates[0]?.ranges[0];
  if (prefix?.from !== 0 || parseRecurrenceRule(text.slice(0, prefix.to)).type !== 'valid')
    return undefined;
  const rest = text.slice(prefix.to);
  if (!recurrenceTail(rest)) return undefined;
  return { ...field, to: field.to - rest.length };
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
  const literals = literalRanges(line, atoms);
  if (/\s\^\S/u.test(maskInputRanges(line.slice(0, end), literals))) return [];
  const fields: TaskLineSourceCarrier[] = [];
  for (const original of model.carriers.filter(isField)) {
    const field = original.kind === 'recurrence' ? recurrenceField(original) : original;
    if (
      field === undefined ||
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
