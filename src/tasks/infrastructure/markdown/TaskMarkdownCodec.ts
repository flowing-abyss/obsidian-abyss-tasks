import { collapseWikiLinks, parseLinks } from '../../../markdown/links';
import { sameTag } from '../../../markdown/tagSyntax';
import { parseRecurrenceRule } from '../../domain/recurrence';
import {
  editRecurrenceIterationTaskLine,
  type RecurrenceTaskLineEdit,
  type RecurrenceTaskLineEditResult,
} from '../../domain/recurrenceIteration';
import { type StatusCatalog } from '../../domain/StatusCatalog';
import { clampDurationToDay } from '../../domain/taskDuration';
import {
  isCanonicalTaskTag,
  isTaskDependencyId,
  parseTaskLineSourceModel,
  type TaskLineSourceModel,
} from '../../domain/taskLineSourceModel';
import type {
  OnCompletion,
  TaskPriority,
  TaskStatus,
  TaskStatusRule,
  TaskStatusType,
} from '../../domain/types';
import {
  formatDurationMinutes,
  invalidTaskResult,
  invalidTaskSyntax,
  invalidTaskTarget,
  isSingleLineText,
  localDate,
  localTime,
  type TaskIssue,
  type TaskValidationField,
  type TaskValidationState,
  durationMinutes as validatedDurationMinutes,
  validateTaskChange,
} from '../../domain/validation';

export type LineEdit =
  | { readonly type: 'reorder-tags'; readonly tags: readonly string[] }
  | { readonly type: 'set-title'; readonly markdownTitle: string }
  | { readonly type: 'append-title'; readonly markdown: string }
  | { readonly type: 'edit-link'; readonly occurrence: number; readonly replacement: string }
  | {
      readonly type: 'set-status';
      readonly symbol: string;
      readonly today?: string;
      readonly addCompletionDate?: boolean;
      readonly semanticTransition?: boolean;
    }
  | { readonly type: 'set-priority'; readonly priority: TaskPriority }
  | {
      readonly type: 'set-date';
      readonly field: 'due' | 'scheduled' | 'start';
      readonly value: string | null;
    }
  | { readonly type: 'set-time'; readonly value: string | null }
  | { readonly type: 'set-duration'; readonly value: number | null }
  | { readonly type: 'set-recurrence'; readonly value: string | null }
  | { readonly type: 'set-on-completion'; readonly value: OnCompletion | null }
  | { readonly type: 'set-dependency-id'; readonly value: string | null }
  | { readonly type: 'set-depends-on'; readonly values: readonly string[] }
  | {
      readonly type: 'change-tags';
      readonly add: readonly string[];
      readonly remove: readonly string[];
    };

export type LineEditResult =
  | { readonly type: 'changed'; readonly content: string }
  | { readonly type: 'unchanged'; readonly content: string }
  | { readonly type: 'invalid'; readonly issues: readonly TaskIssue[] };

/** A link in a line, named by the column it starts at and its text. */
export interface LinkAtColumn {
  readonly column: number;
  readonly raw: string;
}

type PreparedLineEdit =
  | {
      readonly type: 'prepared';
      readonly content: string;
      readonly fields: readonly TaskValidationField[];
    }
  | Extract<LineEditResult, { readonly type: 'unchanged' | 'invalid' }>;

type TitleLineEdit = Extract<
  LineEdit,
  { readonly type: 'set-title' | 'append-title' | 'edit-link' }
>;

type DependencyLineEdit = Extract<
  LineEdit,
  { readonly type: 'set-dependency-id' | 'set-depends-on' }
>;

type PlanningLineEdit = Extract<
  LineEdit,
  { readonly type: 'set-date' | 'set-time' | 'set-duration' }
>;

type StatusStampKind = 'completion' | 'cancelled';

type StatusContentResult =
  | { readonly type: 'content'; readonly content: string }
  | Extract<LineEditResult, { readonly type: 'invalid' }>;

type StatusTransitionPreparation =
  | {
      readonly type: 'status-transition';
      readonly stampedKind: StatusStampKind | undefined;
      readonly preservedStamp: StatusStampKind | undefined;
    }
  | Extract<PreparedLineEdit, { readonly type: 'unchanged' | 'invalid' }>;

type AppliedLineEdit =
  | {
      readonly type: 'applied';
      readonly content: string;
      readonly parsed: ParsedTaskLine;
      readonly fields: readonly TaskValidationField[];
    }
  | Extract<LineEditResult, { readonly type: 'unchanged' | 'invalid' }>;

export type TaskSpanKind =
  | 'prefix'
  | 'title'
  | 'tag'
  | 'priority'
  | 'recurrence'
  | 'on-completion'
  | 'created'
  | 'start'
  | 'scheduled'
  | 'due'
  | 'completion'
  | 'cancelled'
  | 'time'
  | 'duration'
  | 'task-id'
  | 'depends-on'
  | 'block-id'
  | 'malformed-known'
  | 'separator'
  | 'unknown';

export interface SourceSpan {
  readonly kind: TaskSpanKind;
  readonly from: number;
  readonly to: number;
  readonly malformedKind?: Exclude<
    TaskSpanKind,
    'prefix' | 'title' | 'tag' | 'malformed-known' | 'separator' | 'unknown'
  >;
}

export interface ParsedTaskLine {
  readonly original: string;
  readonly lineEnding: '' | '\n' | '\r\n';
  readonly statusSymbol: string;
  readonly markdownTitle: string;
  readonly title: string;
  readonly tags: readonly string[];
  readonly dependencyId?: string;
  readonly dependsOn: readonly string[];
  readonly spans: readonly SourceSpan[];
  readonly occurrences: ReadonlyMap<TaskSpanKind, readonly SourceSpan[]>;
  readonly planning: {
    readonly due?: string;
    readonly created?: string;
    readonly scheduled?: string;
    readonly start?: string;
    readonly completion?: string;
    readonly cancelled?: string;
    readonly time?: string;
    readonly duration?: number;
  };
  readonly priority: TaskPriority;
  readonly recurrence?: string;
  readonly onCompletion: OnCompletion;
  readonly onCompletionExplicit: boolean;
  readonly source: {
    readonly filePath: string;
    readonly line: number;
    readonly originalMarkdown: string;
  };
}

interface ParseSource {
  readonly filePath: string;
  readonly line: number;
}

const MARKER_BY_FIELD: Readonly<Record<TaskValidationField, string>> = {
  title: '',
  status: '',
  due: '📅',
  scheduled: '⏳',
  start: '🛫',
  completion: '✅',
  cancelled: '❌',
  time: '⏰',
  duration: '⏱️',
  recurrence: '🔁',
  'on-completion': '🏁',
};

const SPAN_KIND_BY_FIELD: Readonly<Partial<Record<TaskValidationField, TaskSpanKind>>> = {
  due: 'due',
  scheduled: 'scheduled',
  start: 'start',
  completion: 'completion',
  cancelled: 'cancelled',
  time: 'time',
  duration: 'duration',
  recurrence: 'recurrence',
  'on-completion': 'on-completion',
};

const TOKEN_BY_PRIORITY: Readonly<Record<TaskPriority, string>> = {
  A: '🔺',
  B: '⏫',
  C: '🔼',
  D: '',
  E: '🔽',
  F: '⏬',
};

const TOKEN_RANK: Readonly<Partial<Record<TaskSpanKind, number>>> = {
  time: 10,
  duration: 20,
  priority: 30,
  recurrence: 40,
  'on-completion': 45,
  created: 50,
  start: 60,
  scheduled: 70,
  due: 80,
  cancelled: 90,
  completion: 100,
};

const METADATA_KINDS = new Set<TaskSpanKind>([
  'priority',
  'recurrence',
  'on-completion',
  'created',
  'start',
  'scheduled',
  'due',
  'completion',
  'cancelled',
  'time',
  'duration',
  'task-id',
  'depends-on',
  'block-id',
  'malformed-known',
]);

const TITLE_SEMANTIC_KINDS = new Set<TaskSpanKind>([...METADATA_KINDS, 'tag']);

const DATE_SPAN_KINDS = new Set<TaskSpanKind>([
  'created',
  'start',
  'scheduled',
  'due',
  'cancelled',
  'completion',
]);

const MD_LINK_RE = /\[([^[\]]+)\]\(([^)]+)\)/gu;
const BRACKETS_RE = /\[([^[\]]*)\]/gu;

/** A Markdown link ends at a `)`, so the search stops at the last one. */
function collapseMarkdownLinks(input: string): string {
  const end = input.lastIndexOf(')') + 1;
  return input.slice(0, end).replace(MD_LINK_RE, '🌐 $1') + input.slice(end);
}

function collapseLinks(input: string): string {
  return collapseMarkdownLinks(collapseWikiLinks(input)).replace(BRACKETS_RE, '$1');
}

function spliceSource(source: string, from: number, to: number, replacement: string): string {
  return source.slice(0, from) + replacement + source.slice(to);
}

function removeSpan(source: string, span: SourceSpan): string {
  let from = span.from;
  let to = span.to;
  if (source[from - 1] === ' ') from--;
  else if (source[to] === ' ') to++;
  return spliceSource(source, from, to, '');
}

function isSemanticTitleSpan(span: SourceSpan): boolean {
  return span.kind === 'title' || span.kind === 'unknown';
}

function isIgnoredTitleSpan(span: SourceSpan, contentEnd: number): boolean {
  return span.kind === 'prefix' || (span.kind === 'separator' && span.from === contentEnd);
}

function appendTitleFragment(fragments: SourceSpan[], fragment: SourceSpan | null): void {
  if (fragment != null) fragments.push(fragment);
}

function extendTitleFragment(fragment: SourceSpan | null, span: SourceSpan): SourceSpan {
  return {
    kind: 'title',
    from: fragment === null ? span.from : fragment.from,
    to: span.to,
  };
}

function semanticTitleFragments(
  spans: readonly SourceSpan[],
  contentEnd: number,
): readonly SourceSpan[] {
  const fragments: SourceSpan[] = [];
  let fragment: SourceSpan | null = null;
  for (const span of spans) {
    if (isIgnoredTitleSpan(span, contentEnd)) continue;
    if (isSemanticTitleSpan(span)) {
      fragment = extendTitleFragment(fragment, span);
      continue;
    }
    if (span.kind === 'separator' && fragment != null) continue;
    appendTitleFragment(fragments, fragment);
    fragment = null;
  }
  appendTitleFragment(fragments, fragment);
  return fragments;
}

function isValidRankedSpan(parsed: ParsedTaskLine, span: SourceSpan, rank: number): boolean {
  const candidateRank = TOKEN_RANK[span.kind];
  if (candidateRank === undefined || candidateRank <= rank) return false;
  const raw = parsed.original.slice(span.from, span.to);
  try {
    if (DATE_SPAN_KINDS.has(span.kind)) localDate(raw.slice(-10));
    else if (span.kind === 'time') localTime(raw.slice(-5));
  } catch {
    return false;
  }
  return true;
}

function rankedInsertionSpan(parsed: ParsedTaskLine, rank: number): SourceSpan | undefined {
  return parsed.spans.find((span) => isValidRankedSpan(parsed, span, rank));
}

function firstOccurrenceFrom(parsed: ParsedTaskLine, kind: TaskSpanKind): number {
  return parsed.occurrences.get(kind)?.[0]?.from ?? Infinity;
}

function relationCarrierInsertionPoint(parsed: ParsedTaskLine, kind: TaskSpanKind): number {
  if (kind !== 'recurrence' && kind !== 'on-completion') return Infinity;
  return Math.min(
    firstOccurrenceFrom(parsed, 'task-id'),
    firstOccurrenceFrom(parsed, 'depends-on'),
    firstOccurrenceFrom(parsed, 'block-id'),
  );
}

function fallbackInsertionPoint(parsed: ParsedTaskLine): number {
  return (
    parsed.occurrences.get('block-id')?.[0]?.from ??
    parsed.original.length - parsed.lineEnding.length
  );
}

function dependencyCarrierInsertionPoint(
  parsed: ParsedTaskLine,
  kind: 'task-id' | 'depends-on',
): number {
  const blockId = firstOccurrenceFrom(parsed, 'block-id');
  const carrier =
    kind === 'task-id' ? Math.min(firstOccurrenceFrom(parsed, 'depends-on'), blockId) : blockId;
  return carrier === Infinity ? parsed.original.length - parsed.lineEnding.length : carrier;
}

function insertionPoint(parsed: ParsedTaskLine, kind: TaskSpanKind): number {
  if (kind === 'task-id' || kind === 'depends-on') {
    return dependencyCarrierInsertionPoint(parsed, kind);
  }
  const rank = TOKEN_RANK[kind];
  if (rank === undefined) return fallbackInsertionPoint(parsed);
  const later = rankedInsertionSpan(parsed, rank);
  const carrierAt = relationCarrierInsertionPoint(parsed, kind);
  if (later != null) return Math.min(later.from, carrierAt);
  return carrierAt === Infinity ? fallbackInsertionPoint(parsed) : carrierAt;
}

function insertToken(parsed: ParsedTaskLine, kind: TaskSpanKind, token: string): string {
  const at = insertionPoint(parsed, kind);
  const before = parsed.original[at - 1];
  const after = parsed.original[at];
  const left = before === undefined || /\s/u.test(before) ? '' : ' ';
  const right = after === undefined || /\s/u.test(after) ? '' : ' ';
  return spliceSource(parsed.original, at, at, `${left}${token}${right}`);
}

function invalid(
  code: TaskIssue['code'],
  field?: string,
): Extract<LineEditResult, { readonly type: 'invalid' }> {
  return { type: 'invalid', issues: [{ code, ...(field !== undefined && { field }) }] };
}

function normalizedTags(tags: readonly string[]): string[] {
  const result: string[] = [];
  for (const value of tags) {
    const tag = value.startsWith('#') ? value : `#${value}`;
    if (!result.some((existing) => sameTag(existing, tag))) result.push(tag);
  }
  return result;
}

function tagsAreValid(tags: Iterable<string>): boolean {
  return [...tags].every(isCanonicalTaskTag);
}

function contentWithoutTags(parsed: ParsedTaskLine, removals: ReadonlySet<string>): string {
  let content = parsed.original;
  for (const span of [...(parsed.occurrences.get('tag') ?? [])].reverse()) {
    const tag = parsed.original.slice(span.from, span.to);
    if ([...removals].some((candidate) => sameTag(candidate, tag)))
      content = removeSpan(content, span);
  }
  return content;
}

function insertTags(
  content: string,
  parsed: ParsedTaskLine,
  tags: readonly string[],
): PreparedLineEdit {
  const occurrences = parsed.occurrences.get('tag') ?? [];
  const lastTag = occurrences[occurrences.length - 1];
  if (lastTag != null) {
    return {
      type: 'prepared',
      content: spliceSource(content, lastTag.to, lastTag.to, ` ${tags.join(' ')}`),
      fields: [],
    };
  }
  const protectedSpan = parsed.spans.find(
    (span) => METADATA_KINDS.has(span.kind) || span.kind === 'block-id',
  );
  const at = protectedSpan?.from ?? content.length - parsed.lineEnding.length;
  const left = /\s/u.test(content[at - 1] ?? '') ? '' : ' ';
  const right = /\s/u.test(content[at] ?? '') || at === content.length ? '' : ' ';
  return {
    type: 'prepared',
    content: spliceSource(content, at, at, `${left}${tags.join(' ')}${right}`),
    fields: [],
  };
}

function hasMalformedKind(parsed: ParsedTaskLine, kind: TaskSpanKind): boolean {
  return parsed.spans.some(
    (span) => span.kind === 'malformed-known' && span.malformedKind === kind,
  );
}

function hasUnparsedOccurrence(
  parsed: ParsedTaskLine,
  kind: TaskSpanKind,
  value: unknown,
): boolean {
  return (parsed.occurrences.get(kind)?.length ?? 0) > 0 && value === undefined;
}

function replaceExistingTitle(
  parsed: ParsedTaskLine,
  fragments: readonly SourceSpan[],
  markdownTitle: string,
): string {
  const first = fragments[0];
  if (first == null) return parsed.original;
  let content = parsed.original;
  const removals = markdownTitle.length > 0 ? fragments.slice(1) : fragments;
  for (const fragment of [...removals].reverse()) content = removeSpan(content, fragment);
  return markdownTitle.length > 0
    ? spliceSource(content, first.from, first.to, markdownTitle)
    : content;
}

function insertTitleBeforeMetadata(parsed: ParsedTaskLine, markdownTitle: string): string {
  const contentEnd = parsed.original.length - parsed.lineEnding.length;
  const firstProtected = parsed.spans.find(
    (span) => span.kind !== 'prefix' && span.kind !== 'separator',
  );
  const at = firstProtected?.from ?? contentEnd;
  const left = /\s/u.test(parsed.original[at - 1] ?? '') ? '' : ' ';
  const right = /\s/u.test(parsed.original[at] ?? '') || at === contentEnd ? '' : ' ';
  return spliceSource(parsed.original, at, at, `${left}${markdownTitle}${right}`);
}

function statusStampKind(type: TaskStatusType): StatusStampKind | undefined {
  if (type === 'done') return 'completion';
  return type === 'cancelled' ? 'cancelled' : undefined;
}

function validStatusTarget(
  symbol: string,
  rule: TaskStatusRule | undefined,
): rule is TaskStatusRule {
  return symbol.length === 1 && rule !== undefined;
}

function statusDateIsMissing(
  stampedKind: StatusStampKind | undefined,
  preservesStamp: boolean,
  today: string | undefined,
): boolean {
  return stampedKind !== undefined && !preservesStamp && today === undefined;
}

function isTitleLineEdit(edit: LineEdit): edit is TitleLineEdit {
  return edit.type === 'set-title' || edit.type === 'append-title' || edit.type === 'edit-link';
}

function isDependencyLineEdit(edit: LineEdit): edit is DependencyLineEdit {
  return edit.type === 'set-dependency-id' || edit.type === 'set-depends-on';
}

function isPlanningLineEdit(edit: LineEdit): edit is PlanningLineEdit {
  return edit.type === 'set-date' || edit.type === 'set-time' || edit.type === 'set-duration';
}

function invalidRecurrenceValue(
  value: string | null,
): Extract<LineEditResult, { readonly type: 'invalid' }> | null {
  if (value === null) return null;
  if (!isSingleLineText(value)) return invalidTaskTarget('recurrence');
  const recurrence = parseRecurrenceRule(value);
  return recurrence.type === 'invalid' ? invalid(recurrence.code, 'recurrence') : null;
}

function malformedFields(parsed: ParsedTaskLine): ReadonlySet<TaskValidationField> {
  const malformed = new Set<TaskValidationField>();
  for (const [field, kind] of Object.entries(SPAN_KIND_BY_FIELD) as Array<
    [TaskValidationField, TaskSpanKind]
  >) {
    if (hasMalformedKind(parsed, kind)) malformed.add(field);
  }
  if (hasUnparsedOccurrence(parsed, 'duration', parsed.planning.duration))
    malformed.add('duration');
  if (hasUnparsedOccurrence(parsed, 'recurrence', parsed.recurrence)) malformed.add('recurrence');
  return malformed;
}

function duplicateIssue(parsed: ParsedTaskLine, kind: TaskSpanKind, field: string): TaskIssue[] {
  return (parsed.occurrences.get(kind)?.length ?? 0) > 1
    ? [{ code: 'duplicate-field', field }]
    : [];
}

function malformedTargetIssue(parsed: ParsedTaskLine, field: TaskValidationField): TaskIssue[] {
  if (!malformedFields(parsed).has(field)) return [];
  if (field === 'time') return [{ code: 'invalid-time', field }];
  if (field === 'duration') return [{ code: 'invalid-duration', field }];
  if (field === 'on-completion') return [{ code: 'invalid-on-completion', field }];
  if (field === 'recurrence') return [{ code: 'unparseable-rule', field }];
  return [{ code: 'invalid-date', field }];
}

function replaceOrInsertToken(
  parsed: ParsedTaskLine,
  kind: TaskSpanKind,
  token: string | null,
): string {
  const occurrence = parsed.occurrences.get(kind)?.[0];
  if (occurrence != null) {
    return token === null
      ? removeSpan(parsed.original, occurrence)
      : spliceSource(parsed.original, occurrence.from, occurrence.to, token);
  }
  return token === null ? parsed.original : insertToken(parsed, kind, token);
}

function editableTitleFragments(parsed: ParsedTaskLine): readonly SourceSpan[] {
  const contentEnd = parsed.original.length - parsed.lineEnding.length;
  return semanticTitleFragments(parsed.spans, contentEnd);
}

function replaceTitle(parsed: ParsedTaskLine, markdownTitle: string): string {
  const fragments = editableTitleFragments(parsed);
  return fragments.length > 0
    ? replaceExistingTitle(parsed, fragments, markdownTitle)
    : insertTitleBeforeMetadata(parsed, markdownTitle);
}

function appendTitle(parsed: ParsedTaskLine, markdown: string): string {
  const fragments = editableTitleFragments(parsed);
  const last = fragments[fragments.length - 1];
  if (last == null) return replaceTitle(parsed, markdown);
  return spliceSource(parsed.original, last.to, last.to, ` ${markdown}`);
}

/** Collapses each run of two or more whitespace characters to one space, as the title renders. */
function collapseWhitespaceRuns(text: string): string {
  return text.replace(/\s{2,}/gu, ' ');
}

/** A link in a title fragment, with the index of its first character in the rendered title. */
interface TitleLink extends LinkAtColumn {
  readonly titleIndex: number;
}

/**
 * The links in the title fragments of the source, in order, each at its column in the line and at
 * its index in the rendered title. The rendered title joins the fragments with one space,
 * collapses each run of two or more whitespace characters to one space, and trims. A fragment
 * starts and ends with a character that is not whitespace, and so does a link, so no whitespace
 * run crosses a fragment's or a link's edge, and the trim removes nothing. A link's index is then
 * a running sum: the collapsed length of the text before it in its fragment, plus, for each
 * earlier fragment, its collapsed length and one space for the join.
 */
function sourceTitleLinks(parsed: ParsedTaskLine): TitleLink[] {
  const links: TitleLink[] = [];
  let titleIndex = 0;
  for (const fragment of editableTitleFragments(parsed)) {
    const text = parsed.original.slice(fragment.from, fragment.to);
    let counted = 0;
    for (const link of parseLinks(text)) {
      titleIndex += collapseWhitespaceRuns(text.slice(counted, link.index)).length;
      counted = link.index;
      links.push({ column: fragment.from + link.index, raw: link.raw, titleIndex });
    }
    titleIndex += collapseWhitespaceRuns(text.slice(counted)).length + 1;
  }
  return links;
}

/**
 * Replaces title link `occurrence`, numbered as the panel numbers the links of the rendered title.
 * The edit rewrites the source link whose first character renders where that link starts and
 * whose text, with each run of two or more whitespace characters collapsed to one space, is that
 * link's text. When the source holds no such link, for example because a lone CR in a whitespace
 * run hides a wiki link from the source, or because the join makes a link across a removed field,
 * only this edit is refused; each other link on the line is matched on its own. Today a source
 * link that renders at that place always reads as that link. The text comparison stays because a
 * grammar change that reads a link's end from its context (SP1q) could make the two readings
 * differ, and the comparison then refuses the edit rather than rewriting other text.
 */
function editTitleLink(
  parsed: ParsedTaskLine,
  occurrence: number,
  replacement: string,
): PreparedLineEdit {
  if (!Number.isInteger(occurrence) || occurrence < 0) return invalidTaskTarget('link');
  const shown = parseLinks(parsed.markdownTitle)[occurrence];
  if (shown === undefined) return invalidTaskTarget('link');
  const link = sourceTitleLinks(parsed).find(
    (candidate) =>
      candidate.titleIndex === shown.index && collapseWhitespaceRuns(candidate.raw) === shown.raw,
  );
  if (link === undefined) return invalidTaskTarget('link');
  return {
    type: 'prepared',
    content: spliceSource(parsed.original, link.column, link.column + link.raw.length, replacement),
    fields: ['title'],
  };
}

/** Replaces the link text `link.raw` that starts at `link.column`. */
function replaceLinkText(source: string, link: LinkAtColumn, replacement: string): LineEditResult {
  const content = spliceSource(source, link.column, link.column + link.raw.length, replacement);
  return content === source ? { type: 'unchanged', content: source } : { type: 'changed', content };
}

function statusTransitionIssues(parsed: ParsedTaskLine): readonly TaskIssue[] {
  const issues: TaskIssue[] = [];
  for (const field of ['completion', 'cancelled'] as const) {
    issues.push(...duplicateIssue(parsed, field, field));
    issues.push(...malformedTargetIssue(parsed, field));
  }
  return issues;
}

function preparePriorityEdit(
  parsed: ParsedTaskLine,
  edit: Extract<LineEdit, { readonly type: 'set-priority' }>,
): PreparedLineEdit {
  const issues = duplicateIssue(parsed, 'priority', 'priority');
  if (issues.length > 0) return invalidTaskResult(issues);
  const occurrences = parsed.occurrences.get('priority')?.length ?? 0;
  if (parsed.priority === edit.priority && (edit.priority !== 'D' || occurrences === 0)) {
    return unchangedLine(parsed);
  }
  const priorityToken = TOKEN_BY_PRIORITY[edit.priority];
  const content = replaceOrInsertToken(
    parsed,
    'priority',
    priorityToken.length === 0 ? null : priorityToken,
  );
  return { type: 'prepared', content, fields: [] };
}

type ScalarMetadataField =
  'due' | 'scheduled' | 'start' | 'time' | 'duration' | 'recurrence' | 'on-completion';

function scalarMetadataPreflight(
  parsed: ParsedTaskLine,
  field: ScalarMetadataField,
  current: string | number | undefined,
  value: string | number | null,
): Extract<PreparedLineEdit, { type: 'invalid' | 'unchanged' }> | undefined {
  const issues = [...duplicateIssue(parsed, field, field), ...malformedTargetIssue(parsed, field)];
  if (issues.length > 0) return invalidTaskResult(issues);
  if ((value === null && current === undefined) || (value !== null && current === value)) {
    return unchangedLine(parsed);
  }
  return undefined;
}

function preparePlanningLineEdit(parsed: ParsedTaskLine, edit: PlanningLineEdit): PreparedLineEdit {
  let field: ScalarMetadataField = edit.type === 'set-time' ? 'time' : 'duration';
  if (edit.type === 'set-date') field = edit.field;
  const preflight = scalarMetadataPreflight(parsed, field, parsed.planning[field], edit.value);
  if (preflight !== undefined) return preflight;
  let token: string | null = null;
  if (edit.value !== null) {
    try {
      const value =
        edit.type === 'set-duration'
          ? formatDurationMinutes(validatedDurationMinutes(edit.value))
          : edit.value;
      token = `${MARKER_BY_FIELD[field]} ${value}`;
    } catch {
      return invalid('invalid-duration', 'duration');
    }
  }
  return preparedToken(parsed, field, token, [field]);
}

function unchangedLine(parsed: ParsedTaskLine): Extract<PreparedLineEdit, { type: 'unchanged' }> {
  return { type: 'unchanged', content: parsed.original };
}

function preparedToken(
  parsed: ParsedTaskLine,
  kind: TaskSpanKind,
  token: string | null,
  fields: readonly TaskValidationField[],
): PreparedLineEdit {
  return { type: 'prepared', content: replaceOrInsertToken(parsed, kind, token), fields };
}

function prepareRecurrenceEdit(
  parsed: ParsedTaskLine,
  edit: Extract<LineEdit, { readonly type: 'set-recurrence' }>,
): PreparedLineEdit {
  const valueIssue = invalidRecurrenceValue(edit.value);
  if (valueIssue !== null) return valueIssue;
  const preflight = scalarMetadataPreflight(parsed, 'recurrence', parsed.recurrence, edit.value);
  if (preflight !== undefined) return preflight;
  return preparedToken(parsed, 'recurrence', edit.value === null ? null : `🔁 ${edit.value}`, [
    'recurrence',
  ]);
}

function prepareOnCompletionEdit(
  parsed: ParsedTaskLine,
  edit: Extract<LineEdit, { readonly type: 'set-on-completion' }>,
): PreparedLineEdit {
  if (edit.value !== null && !isSingleLineText(edit.value)) {
    return invalidTaskTarget('on-completion');
  }
  const preflight = scalarMetadataPreflight(
    parsed,
    'on-completion',
    parsed.onCompletionExplicit ? parsed.onCompletion : undefined,
    edit.value,
  );
  if (preflight !== undefined) return preflight;
  return preparedToken(parsed, 'on-completion', edit.value === null ? null : `🏁 ${edit.value}`, [
    'on-completion',
  ]);
}

function dependencyEditValues(
  parsed: ParsedTaskLine,
  edit: DependencyLineEdit,
): {
  readonly kind: 'task-id' | 'depends-on';
  readonly field: 'dependency-id' | 'depends-on';
  readonly marker: string;
  readonly before: readonly string[];
  readonly after: readonly string[];
} {
  return edit.type === 'set-dependency-id'
    ? {
        kind: 'task-id' as const,
        field: 'dependency-id' as const,
        marker: '🆔',
        before: parsed.dependencyId === undefined ? [] : [parsed.dependencyId],
        after: edit.value === null ? [] : [edit.value],
      }
    : {
        kind: 'depends-on' as const,
        field: 'depends-on' as const,
        marker: '⛔',
        before: parsed.dependsOn,
        after: edit.values,
      };
}

function prepareDependencyLineEdit(
  parsed: ParsedTaskLine,
  edit: DependencyLineEdit,
): PreparedLineEdit {
  const { kind, field, marker, before, after } = dependencyEditValues(parsed, edit);
  if (!after.every(isTaskDependencyId)) return invalidTaskTarget(field);
  const issues = duplicateIssue(parsed, kind, field);
  if (issues.length > 0) return invalidTaskResult(issues);
  if (hasMalformedKind(parsed, kind)) return invalidTaskTarget(field);
  if (before.length === after.length && before.every((value, index) => value === after[index]))
    return unchangedLine(parsed);
  return preparedToken(
    parsed,
    kind,
    after.length === 0 ? null : `${marker} ${after.join(', ')}`,
    [],
  );
}

function prepareSetTitleEdit(
  parsed: ParsedTaskLine,
  edit: Extract<LineEdit, { readonly type: 'set-title' }>,
): PreparedLineEdit {
  if (!isSingleLineText(edit.markdownTitle)) return invalidTaskTarget('title');
  return parsed.markdownTitle === edit.markdownTitle
    ? unchangedLine(parsed)
    : {
        type: 'prepared',
        content: replaceTitle(parsed, edit.markdownTitle),
        fields: ['title'],
      };
}

function prepareAppendTitleEdit(
  parsed: ParsedTaskLine,
  edit: Extract<LineEdit, { readonly type: 'append-title' }>,
): PreparedLineEdit {
  if (!isSingleLineText(edit.markdown)) return invalidTaskTarget('title');
  return edit.markdown.length === 0
    ? unchangedLine(parsed)
    : {
        type: 'prepared',
        content: appendTitle(parsed, edit.markdown),
        fields: ['title'],
      };
}

function prepareTitleLineEdit(parsed: ParsedTaskLine, edit: TitleLineEdit): PreparedLineEdit {
  switch (edit.type) {
    case 'set-title':
      return prepareSetTitleEdit(parsed, edit);
    case 'append-title':
      return prepareAppendTitleEdit(parsed, edit);
    case 'edit-link':
      if (!isSingleLineText(edit.replacement)) return invalidTaskTarget('link');
      return editTitleLink(parsed, edit.occurrence, edit.replacement);
  }
}

function validationState(
  statusCatalog: StatusCatalog,
  parsed: ParsedTaskLine,
): TaskValidationState {
  return {
    markdownTitle: parsed.markdownTitle,
    statusSymbol: parsed.statusSymbol,
    statusConfigured: statusCatalog.ruleForSymbol(parsed.statusSymbol) !== undefined,
    planning: parsed.planning,
    ...(parsed.recurrence !== undefined && { recurrence: parsed.recurrence }),
    onCompletion: parsed.onCompletion,
    malformedFields: [...malformedFields(parsed)],
  };
}

function introducedTitleIssues(
  statusCatalog: StatusCatalog,
  before: ParsedTaskLine,
  after: ParsedTaskLine,
): readonly TaskIssue[] {
  const introducedFields = new Set<TaskValidationField>();
  const duplicateIssues: TaskIssue[] = [];
  for (const [field, kind] of Object.entries(SPAN_KIND_BY_FIELD) as Array<
    [TaskValidationField, TaskSpanKind]
  >) {
    const carrierCount = (parsed: ParsedTaskLine): number =>
      (parsed.occurrences.get(kind)?.length ?? 0) +
      parsed.spans.filter((span) => span.kind === 'malformed-known' && span.malformedKind === kind)
        .length;
    const beforeOccurrences = carrierCount(before);
    const afterOccurrences = carrierCount(after);
    if (afterOccurrences > beforeOccurrences) introducedFields.add(field);
    if (afterOccurrences > beforeOccurrences && afterOccurrences > 1) {
      duplicateIssues.push({ code: 'duplicate-field', field });
    }
  }
  if (duplicateIssues.length > 0) return duplicateIssues;

  const introducedSemanticSpan = [...TITLE_SEMANTIC_KINDS].some(
    (kind) =>
      (after.occurrences.get(kind)?.length ?? 0) > (before.occurrences.get(kind)?.length ?? 0),
  );
  if (introducedFields.size === 0 && !introducedSemanticSpan) {
    return [];
  }

  const valueIssues = validateTaskChange(validationState(statusCatalog, after), introducedFields);
  return valueIssues.length > 0 ? valueIssues : [{ code: 'invalid-target', field: 'title' }];
}

// Only permute exact source tokens. Titles, intervening metadata and whitespace keep their slots.
function prepareTagOrder(parsed: ParsedTaskLine, tags: readonly string[]): PreparedLineEdit {
  const slots = parsed.occurrences.get('tag') ?? [];
  const original = slots.map(({ from, to }) => parsed.original.slice(from, to));
  if (
    !tagsAreValid(tags) ||
    JSON.stringify([...original].sort()) !== JSON.stringify([...tags].sort())
  )
    return invalidTaskTarget('tags');
  let content = parsed.original;
  for (let i = slots.length - 1; i >= 0; i--) {
    const span = slots[i],
      tag = tags[i];
    if (span === undefined || tag === undefined) return invalidTaskTarget('tags');
    content = spliceSource(content, span.from, span.to, tag);
  }
  return { type: 'prepared', content, fields: [] };
}

function prepareTagChange(
  parsed: ParsedTaskLine,
  add: readonly string[],
  remove: readonly string[],
): PreparedLineEdit {
  const additions = normalizedTags(add);
  const removals = new Set(normalizedTags(remove));
  if (!tagsAreValid([...additions, ...removals])) return invalidTaskTarget('tags');

  const content = contentWithoutTags(parsed, removals);
  const candidate = parseTaskLine(content);
  if (candidate === null) return invalidTaskSyntax();
  const present = new Set(candidate.tags);
  const pending = additions.filter(
    (tag) => ![...present].some((existing) => sameTag(existing, tag)),
  );
  if (pending.length === 0) return { type: 'prepared', content, fields: [] };
  return insertTags(content, candidate, pending);
}

function clearStatusStamps(
  content: string,
  preserved: StatusStampKind | undefined,
): StatusContentResult {
  let updated = content;
  for (const kind of ['completion', 'cancelled'] as const) {
    if (kind === preserved) continue;
    const parsed = parseTaskLine(updated);
    if (parsed === null) return invalidTaskSyntax();
    updated = replaceOrInsertToken(parsed, kind, null);
  }
  return { type: 'content', content: updated };
}

function writeStatusStamp(
  content: string,
  stampedKind: StatusStampKind | undefined,
  edit: Extract<LineEdit, { readonly type: 'set-status' }>,
): StatusContentResult {
  if (stampedKind === undefined || edit.today === undefined) {
    return { type: 'content', content };
  }
  if (stampedKind === 'completion' && edit.addCompletionDate === false) {
    return { type: 'content', content };
  }
  const parsed = parseTaskLine(content);
  if (parsed === null) return invalidTaskSyntax();
  const marker = stampedKind === 'completion' ? '✅' : '❌';
  return {
    type: 'content',
    content: replaceOrInsertToken(parsed, stampedKind, `${marker} ${edit.today}`),
  };
}

function prepareStatusTransition(
  statusCatalog: StatusCatalog,
  parsed: ParsedTaskLine,
  edit: Extract<LineEdit, { readonly type: 'set-status' }>,
): StatusTransitionPreparation {
  if (parsed.statusSymbol === edit.symbol && edit.semanticTransition !== true) {
    return unchangedLine(parsed);
  }
  const rule = statusCatalog.ruleForSymbol(edit.symbol);
  if (!validStatusTarget(edit.symbol, rule)) return invalid('invalid-status', 'status');
  const issues = statusTransitionIssues(parsed);
  if (issues.length > 0) return invalidTaskResult(issues);

  const stampedKind = statusStampKind(rule.type);
  const currentRule = statusCatalog.ruleForSymbol(parsed.statusSymbol);
  const preservesStamp =
    edit.semanticTransition !== true &&
    stampedKind !== undefined &&
    currentRule?.type === rule.type;
  if (statusDateIsMissing(stampedKind, preservesStamp, edit.today)) {
    return invalid('invalid-status', 'status');
  }
  return {
    type: 'status-transition',
    stampedKind,
    preservedStamp: preservesStamp ? stampedKind : undefined,
  };
}

function prepareStatusEdit(
  statusCatalog: StatusCatalog,
  parsed: ParsedTaskLine,
  edit: Extract<LineEdit, { readonly type: 'set-status' }>,
): PreparedLineEdit {
  const transition = prepareStatusTransition(statusCatalog, parsed, edit);
  if (transition.type !== 'status-transition') return transition;
  const statusAt = (parsed.occurrences.get('prefix')?.[0]?.to ?? 0) - 2;
  const statusContent = spliceSource(parsed.original, statusAt, statusAt + 1, edit.symbol);
  const cleared = clearStatusStamps(statusContent, transition.preservedStamp);
  if (cleared.type === 'invalid') return cleared;
  const stamped = writeStatusStamp(cleared.content, transition.stampedKind, edit);
  if (stamped.type === 'invalid') return stamped;
  return {
    type: 'prepared',
    content: stamped.content,
    fields: ['status', 'completion', 'cancelled'],
  };
}

function prepareLineEdit(
  statusCatalog: StatusCatalog,
  parsed: ParsedTaskLine,
  edit: LineEdit,
): PreparedLineEdit {
  if (isTitleLineEdit(edit)) return prepareTitleLineEdit(parsed, edit);
  if (isDependencyLineEdit(edit)) return prepareDependencyLineEdit(parsed, edit);
  if (isPlanningLineEdit(edit)) return preparePlanningLineEdit(parsed, edit);
  if (edit.type === 'reorder-tags') return prepareTagOrder(parsed, edit.tags);
  if (edit.type === 'change-tags') return prepareTagChange(parsed, edit.add, edit.remove);
  switch (edit.type) {
    case 'set-status':
      return prepareStatusEdit(statusCatalog, parsed, edit);
    case 'set-priority':
      return preparePriorityEdit(parsed, edit);
    case 'set-recurrence':
      return prepareRecurrenceEdit(parsed, edit);
    case 'set-on-completion':
      return prepareOnCompletionEdit(parsed, edit);
  }
}

function applyPreparedLineEdit(
  statusCatalog: StatusCatalog,
  current: ParsedTaskLine,
  edit: LineEdit,
  prepared = prepareLineEdit(statusCatalog, current, edit),
): AppliedLineEdit {
  if (prepared.type !== 'prepared') return prepared;
  const reparsed = parseTaskLine(prepared.content);
  if (reparsed === null) return invalidTaskSyntax();
  if (isTitleLineEdit(edit)) {
    const titleIssues = introducedTitleIssues(statusCatalog, current, reparsed);
    if (titleIssues.length > 0) return invalidTaskResult(titleIssues);
  }
  return {
    type: 'applied',
    content: prepared.content,
    parsed: reparsed,
    fields: prepared.fields,
  };
}

/** Normalize only after all requested fields have formed their final candidate. */
function normalizeTaskDuration(
  statusCatalog: StatusCatalog,
  parsed: ParsedTaskLine,
): AppliedLineEdit {
  const { time, duration } = parsed.planning;
  if (duration === undefined || hasMalformedKind(parsed, 'time')) return unchangedLine(parsed);
  let bounded: number;
  try {
    bounded = clampDurationToDay(
      time === undefined ? undefined : localTime(time),
      validatedDurationMinutes(duration),
    );
  } catch {
    // Unparsed/invalid companions remain opaque unless explicitly edited.
    return unchangedLine(parsed);
  }
  if (bounded === duration) return unchangedLine(parsed);
  const issues = duplicateIssue(parsed, 'time', 'time');
  if (issues.length > 0) return invalidTaskResult(issues);
  return applyPreparedLineEdit(statusCatalog, parsed, {
    type: 'set-duration',
    value: bounded,
  });
}

function timingEditFields(edits: readonly LineEdit[]): TaskValidationField[] {
  return edits.flatMap((edit) => {
    if (edit.type === 'set-time') return ['time'];
    return edit.type === 'set-duration' ? ['duration'] : [];
  });
}

function finalizeLineEdits(
  statusCatalog: StatusCatalog,
  original: string,
  candidate: ParsedTaskLine,
  { fields, normalize }: { fields: Set<TaskValidationField>; normalize: boolean },
): LineEditResult {
  const result = normalize
    ? normalizeTaskDuration(statusCatalog, candidate)
    : unchangedLine(candidate);
  if (result.type === 'invalid') return result;
  const final = result.type === 'applied' ? result.parsed : candidate;
  if (result.type === 'applied') {
    for (const field of result.fields) fields.add(field);
  }
  const issues = validateTaskChange(validationState(statusCatalog, final), fields);
  if (issues.length > 0) return invalidTaskResult(issues);
  return { type: final.original === original ? 'unchanged' : 'changed', content: final.original };
}

/** Omit source-scanner coordinates/carriers from the codec's public line shape. */
function taskLineFields({
  contentEnd: _contentEnd,
  statusAt: _statusAt,
  carriers: _carriers,
  ...fields
}: TaskLineSourceModel): Omit<TaskLineSourceModel, 'contentEnd' | 'statusAt' | 'carriers'> {
  return fields;
}

function parseTaskLine(
  original: string,
  source: ParseSource = { filePath: '', line: 0 },
): ParsedTaskLine | null {
  const model = parseTaskLineSourceModel(original);
  if (model == null) return null;
  return {
    ...taskLineFields(model),
    title: collapseLinks(model.markdownTitle),
    source: { ...source, originalMarkdown: original },
  };
}

export class TaskMarkdownCodec {
  constructor(private readonly statusCatalog: StatusCatalog) {}

  statusForSymbol(symbol: string): TaskStatus {
    return this.statusCatalog.statusForSymbol(symbol);
  }

  matchesStatusRule(expected: Pick<TaskStatusRule, 'id' | 'symbol' | 'type'>): boolean {
    return this.statusCatalog.matchesRule(expected);
  }

  applyRecurrenceIterationLineEdit(
    original: string,
    edit: RecurrenceTaskLineEdit,
  ): RecurrenceTaskLineEditResult {
    if (this.validateLine(original).length > 0) {
      return { type: 'invalid', code: 'invalid-task-syntax' };
    }
    return editRecurrenceIterationTaskLine(original, edit);
  }

  editTextLink(source: string, occurrence: number, replacement: string): LineEditResult {
    if (!isSingleLineText(replacement)) return invalidTaskTarget('link');
    if (!Number.isInteger(occurrence) || occurrence < 0) return invalidTaskTarget('link');
    const link = parseLinks(source)[occurrence];
    if (link == null) return invalidTaskTarget('link');
    return replaceLinkText(source, { column: link.index, raw: link.raw }, replacement);
  }

  /**
   * Replaces the link that starts at `link.column`. `link` must be a token read from this line's
   * text, so `link.column` is a non-negative integer and `link.raw` is not empty. Under that
   * precondition, a line that does not hold `link.raw` at `link.column` is a conflict.
   */
  editTextLinkAt(
    source: string,
    link: LinkAtColumn,
    replacement: string,
  ): LineEditResult | { readonly type: 'conflict' } {
    if (!isSingleLineText(replacement)) return invalidTaskTarget('link');
    if (!source.startsWith(link.raw, link.column)) return { type: 'conflict' };
    return replaceLinkText(source, link, replacement);
  }

  /** Validates a complete candidate line before task creation writes it to the vault. */
  validateLine(original: string): readonly TaskIssue[] {
    const parsed = parseTaskLine(original);
    if (parsed == null) return [{ code: 'invalid-task-syntax' }];
    return validateTaskChange(
      validationState(this.statusCatalog, parsed),
      new Set<TaskValidationField>([
        'due',
        'scheduled',
        'start',
        'completion',
        'cancelled',
        'time',
        'duration',
        'recurrence',
        'on-completion',
      ]),
    );
  }

  applyLineEdit(original: string, edit: LineEdit): LineEditResult {
    return this.applyLineEdits(original, [edit]);
  }

  /** Applies correlated field edits as one candidate and validates only the final state. */
  applyLineEdits(
    original: string,
    edits: readonly LineEdit[],
    requestedFields: readonly TaskValidationField[] = [],
  ): LineEditResult {
    const before = parseTaskLine(original);
    if (before == null) return invalidTaskSyntax();

    let current = before;
    const timingFields = timingEditFields(edits);
    const changedFields = new Set<TaskValidationField>([...requestedFields, ...timingFields]);
    for (const edit of edits) {
      const applied = applyPreparedLineEdit(this.statusCatalog, current, edit);
      if (applied.type === 'invalid') return applied;
      if (applied.type === 'unchanged') continue;
      for (const field of applied.fields) changedFields.add(field);
      current = applied.parsed;
    }
    return finalizeLineEdits(this.statusCatalog, original, current, {
      fields: changedFields,
      normalize: timingFields.length > 0,
    });
  }
  parseLine(original: string, source: ParseSource): ParsedTaskLine | null {
    return parseTaskLine(original, source);
  }
}
