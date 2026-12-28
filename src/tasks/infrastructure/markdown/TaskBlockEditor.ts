import { parseLinks } from '../../../markdown/links';
import {
  commentBlockEnd,
  readCommentBlock,
  replacementCommentSourceLines,
  type CommentSource,
  type CommentSourceLine,
} from '../../domain/commentSource';
import { normalizeCommentText } from '../../domain/commentText';
import { instantOffsetMinutes, type AtomDateTime } from '../../domain/commentTimestamp';
import {
  recurrenceOwnedSubtree,
  stripRecurrenceTerminalBlockId,
  type RecurrenceOwnedSubtree,
} from '../../domain/recurrenceIteration';
import type { DependencyDirection } from '../../domain/taskDependencies';
import { readTaskLinePrefix } from '../../domain/taskLineSourceModel';
import {
  closeEntryLine,
  formatOpenEntry,
  isTimeEntryShape,
  parseTimeEntryLine,
  type OffsetAt,
  type ParsedTimeEntry,
} from '../../domain/timeEntry';
import type { CommentRef, LocalDate, TaskInsertionPolicy } from '../../domain/types';
import { createLinkedTaskLines } from './createTaskLine';
import {
  consumeMarkdownFenceLine,
  isTaskBlockBlankLine,
  parseMarkdownFrontmatter,
  readTaskDescriptionLine,
  type MarkdownFence,
  type TaskDescriptionLine,
} from './taskBlockSyntax';
import type { TaskMarkdownCodec } from './TaskMarkdownCodec';
import {
  fallbackListItems,
  hasTaskAncestor,
  taskSourceListItemSteps,
  type FallbackListItem,
} from './taskSourceListItems';

const PREFIX_RE = /^([\s>]*)/u;
const LINE_BREAK_RE = /[\r\n]/u;
const STAMP_OFFSET_RE = /(?:Z|[+-]\d{2}:\d{2})$/u;

export function stripTerminalBlockId(line: string): string {
  return stripRecurrenceTerminalBlockId(line);
}

export type TaskIndentUnit = '\t' | '    ';

export interface TaskRootBlock {
  readonly line: number;
  readonly toLine: number;
  readonly source: string;
}

interface SourceLine {
  text: string;
  ending: '' | '\n' | '\r\n';
  readonly from: number;
  readonly to: number;
}

interface ReadSourceLineResult {
  readonly line: SourceLine;
  readonly next: number;
}

function readSourceLine(content: string, from: number): ReadSourceLineResult {
  const newline = content.indexOf('\n', from);
  const to = newline < 0 ? content.length : newline + 1;
  const hasCrLf = newline > from && content[newline - 1] === '\r';
  if (newline < 0) {
    return { line: { text: content.slice(from), ending: '', from, to }, next: to };
  }
  const textTo = newline - (hasCrLf ? 1 : 0);
  const ending = hasCrLf ? '\r\n' : '\n';
  return { line: { text: content.slice(from, textTo), ending, from, to }, next: to };
}

export interface TaskBlockTarget {
  readonly relativeLine: number;
  readonly lineCount: number;
  readonly childRanges: ReadonlyArray<{ readonly from: number; readonly to: number }>;
  readonly description?: string;
}

/** Where a description link sits in the file, or why it cannot be edited. */
export type DescriptionLinkTarget =
  | {
      readonly type: 'ready';
      readonly relativeLine: number;
      readonly column: number;
      readonly raw: string;
    }
  | { readonly type: 'conflict' }
  | { readonly type: 'invalid' };

export interface CreateDependencySubtaskEdit {
  readonly type: 'create-dependency-subtask';
  readonly current: TaskBlockTarget;
  readonly direction: DependencyDirection;
  readonly text: string;
  readonly currentId?: string;
  readonly childId?: string;
  readonly createdDate?: LocalDate;
}

export type CreateDependencySubtaskEditResult =
  | (Extract<TaskBlockEditResult, { readonly type: 'changed' }> & {
      readonly createdChildRelativeLine: number;
    })
  | Extract<TaskBlockEditResult, { readonly type: 'invalid' | 'conflict' }>;

export type TaskBlockEdit =
  | { readonly type: 'set-description'; readonly text: string | null }
  | { readonly type: 'add-subtask'; readonly text: string }
  | {
      readonly type: 'restore-subtask';
      readonly markdown: string;
      readonly placement: {
        readonly relativeLine: number;
        readonly before?: { readonly relativeLine: number; readonly originalBlock: string };
        readonly after?: { readonly relativeLine: number; readonly originalBlock: string };
        readonly lineEnding?: '\n' | '\r\n';
      };
    }
  | {
      readonly type: 'delete-subtask';
      readonly relativeLine: number;
      readonly originalBlock: string;
    }
  | {
      readonly type: 'reorder-subtask';
      readonly source: { readonly relativeLine: number; readonly originalBlock: string };
      readonly target: { readonly relativeLine: number; readonly originalBlock: string };
      readonly placement: 'before' | 'after';
    }
  | { readonly type: 'add-comment'; readonly text: string; readonly stamp: AtomDateTime }
  | {
      readonly type: 'update-comment';
      readonly relativeLine: number;
      readonly originalMarkdown: string;
      readonly text: string;
    }
  | {
      readonly type: 'delete-comment';
      readonly relativeLine: number;
      readonly originalMarkdown: string;
    }
  | { readonly type: 'add-time-entry'; readonly stamp: AtomDateTime }
  | {
      readonly type: 'close-time-entry';
      readonly relativeLine: number;
      readonly originalMarkdown: string;
      readonly stamp: AtomDateTime;
      readonly endMs: number;
      readonly minimumMs: number;
    }
  | {
      readonly type: 'update-time-entry-note';
      readonly relativeLine: number;
      readonly originalMarkdown: string;
      readonly text: string;
    }
  | {
      readonly type: 'delete-time-entry';
      readonly relativeLine: number;
      readonly originalMarkdown: string;
    }
  | {
      readonly type: 'restore-time-entry';
      readonly markdown: string;
      readonly relativeLine: number;
    };

export interface TaskNodeLineMapping {
  readonly beforeOffset: number;
  readonly afterOffset?: number;
}

export type TaskBlockEditResult =
  | {
      readonly type: 'changed';
      readonly nodeMap?: readonly TaskNodeLineMapping[];
      readonly lineMap?: readonly TaskNodeLineMapping[];
      readonly content: string;
      readonly block: TaskRootBlock;
      readonly removedSubtask?: { readonly markdown: string; readonly lineEnding?: '\n' | '\r\n' };
      readonly removedTimeEntry?: { readonly markdown: string; readonly relativeLine: number };
      readonly discardedShortEntry?: true;
    }
  | { readonly type: 'unchanged'; readonly content: string; readonly block: TaskRootBlock }
  | { readonly type: 'conflict' }
  | {
      readonly type: 'invalid';
      readonly field: 'description' | 'comment' | 'subtask' | 'time-entry';
    };

type TimeEntryEdit = Extract<
  TaskBlockEdit,
  {
    readonly type:
      | 'add-time-entry'
      | 'close-time-entry'
      | 'delete-time-entry'
      | 'restore-time-entry'
      | 'update-time-entry-note';
  }
>;

/** Exhaustive by construction, so a new entry edit cannot be added without reaching its dispatch. */
const TIME_ENTRY_EDIT_TYPES: ReadonlySet<string> = new Set(
  Object.keys({
    'add-time-entry': true,
    'close-time-entry': true,
    'delete-time-entry': true,
    'update-time-entry-note': true,
    'restore-time-entry': true,
  } satisfies Readonly<Record<TimeEntryEdit['type'], true>>),
);

function isTimeEntryEdit(edit: TaskBlockEdit): edit is TimeEntryEdit {
  return TIME_ENTRY_EDIT_TYPES.has(edit.type);
}

function sourceLines(content: string): SourceLine[] {
  return [...sourceLineSteps(content)];
}

function* sourceLineSteps(content: string): Generator<SourceLine> {
  let from = 0;
  while (from < content.length) {
    const read = readSourceLine(content, from);
    yield read.line;
    from = read.next;
  }
}

function indentation(line: string): number {
  const prefix = PREFIX_RE.exec(line)?.[1] ?? '';
  return prefix.replace(/>/gu, ' ').replace(/\t/gu, '    ').length;
}

function quoteDepth(line: string): number {
  return [...(PREFIX_RE.exec(line)?.[1] ?? '')].filter((character) => character === '>').length;
}

function firstNonEmptyEnding(lines: readonly SourceLine[]): '\n' | '\r\n' {
  const ending = lines.find((line) => line.ending !== '')?.ending;
  return ending === '\r\n' ? '\r\n' : '\n';
}

function preferredEnding(lines: readonly SourceLine[], parentLine: number): '\n' | '\r\n' {
  const parentEnding = lines[parentLine]?.ending;
  if (parentEnding === '\n' || parentEnding === '\r\n') return parentEnding;
  return firstNonEmptyEnding(lines);
}

function serializeLines(
  lines: SourceLine[],
  hadFinalEnding: boolean,
  ending: '\n' | '\r\n',
): string {
  const last = lines[lines.length - 1];
  for (let index = 0; index < lines.length - 1; index++) {
    const line = lines[index];
    if (line?.ending === '') line.ending = ending;
  }
  if (last !== undefined) {
    if (!hadFinalEnding) last.ending = '';
    else if (last.ending === '') last.ending = ending;
  }
  return lines.map((line) => line.text + line.ending).join('');
}

function insertedLines(texts: readonly string[], ending: '\n' | '\r\n'): SourceLine[] {
  return texts.map((text) => ({ text, ending, from: 0, to: 0 }));
}

function insertAt(
  lines: SourceLine[],
  index: number,
  additions: readonly SourceLine[],
  ending: '\n' | '\r\n',
): void {
  const previous = lines[index - 1];
  if (index === lines.length && previous?.ending === '') previous.ending = ending;
  lines.splice(index, 0, ...additions);
}

function lineWithoutCr(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

interface ConfirmedChildRange {
  readonly from: number;
  readonly to: number;
}

function childBlockLines(originalBlock: string): readonly string[] {
  return originalBlock.split(/\r?\n/u).map(lineWithoutCr);
}

function confirmedChildRange(
  lines: readonly SourceLine[],
  parentLine: number,
  target: TaskBlockTarget,
  child: { readonly relativeLine: number; readonly originalBlock: string },
): ConfirmedChildRange | undefined {
  const expected = childBlockLines(child.originalBlock);
  if (child.relativeLine <= 0 || expected.length === 0) return undefined;
  const range = target.childRanges.find(
    (candidate) =>
      candidate.from === child.relativeLine &&
      candidate.to === child.relativeLine + expected.length - 1,
  );
  if (range == null) return undefined;
  const from = parentLine + range.from;
  const to = parentLine + range.to;
  if (to >= lines.length) return undefined;
  return expected.every((line, index) => lines[from + index]?.text === line)
    ? { from, to }
    : undefined;
}

function isConfirmedTarget(
  parent: SourceLine | undefined,
  parentLine: number,
  block: TaskRootBlock,
  target: TaskBlockTarget,
): parent is SourceLine {
  return (
    parent !== undefined &&
    readTaskLinePrefix(parent.text) !== null &&
    target.lineCount >= 1 &&
    parentLine + target.lineCount - 1 <= block.toLine
  );
}

interface NestedList {
  readonly prefix: string;
  readonly lastChildEnd: number;
  readonly insertSubtaskAt: number;
}

interface BlockEditContext {
  nested?: NestedList;
  readonly originalNodes?: ReadonlyMap<SourceLine, number>;
  readonly originalLines?: ReadonlyMap<SourceLine, number>;
  readonly indentUnit: TaskIndentUnit;
  readonly lines: SourceLine[];
  readonly content: string;
  readonly block: TaskRootBlock;
  readonly target: TaskBlockTarget;
  readonly parent: SourceLine;
  readonly parentLine: number;
  readonly ending: '\n' | '\r\n';
  readonly hadFinalEnding: boolean;
}

function compatibleBlankLine(line: string, parent: string): boolean {
  return (
    isTaskBlockBlankLine(line) &&
    (quoteDepth(line) === 0 || quoteDepth(line) === quoteDepth(parent))
  );
}

function compatibleNestedLine(line: string, parent: string): boolean {
  return (
    compatibleBlankLine(line, parent) ||
    (indentation(line) > indentation(parent) && quoteDepth(line) === quoteDepth(parent))
  );
}

function validRestoredSubtree(lines: readonly SourceLine[], parent: string): boolean {
  const first = lines[0]?.text;
  if (first === undefined || readTaskLinePrefix(first) === null) return false;
  if (!compatibleNestedLine(first, parent)) return false;
  const commentLines = lines.map((line) => line.text);
  let at = 1;
  while (at < lines.length) {
    if (!compatibleNestedLine(commentLines[at] ?? '', first)) return false;
    at = commentBlockEnd(commentLines, at);
  }
  return true;
}

type RestorePlacement = Extract<TaskBlockEdit, { readonly type: 'restore-subtask' }>['placement'];

function restoredSubtaskLine(
  context: BlockEditContext,
  placement: RestorePlacement,
): number | undefined {
  const { relativeLine } = placement;
  if (!Number.isSafeInteger(relativeLine) || relativeLine <= 0) return undefined;
  const anchors = restorationAnchors(context, placement);
  if (anchors === undefined) return undefined;
  const { before: beforeRange, after: afterRange } = anchors;
  const insertion = anchoredRestorationLine(context, placement, anchors);
  if (!safeRestorationGap(context, insertion)) return undefined;
  if (
    (beforeRange !== undefined && insertion > beforeRange.from) ||
    (afterRange !== undefined && insertion <= afterRange.to)
  )
    return undefined;
  if (
    context.target.childRanges.some(
      (range) => relativeLine > range.from && relativeLine <= range.to,
    )
  )
    return undefined;
  return insertion;
}

function safeRestorationGap(context: BlockEditContext, insertion: number): boolean {
  if (insertion > context.lines.length) return false;
  for (let line = context.parentLine + context.target.lineCount; line < insertion; line++) {
    const source = context.lines[line];
    if (source === undefined || !compatibleBlankLine(source.text, context.parent.text))
      return false;
  }
  return true;
}

interface RestorationAnchors {
  readonly before: ConfirmedChildRange | undefined;
  readonly after: ConfirmedChildRange | undefined;
}

function restorationAnchors(
  context: BlockEditContext,
  placement: RestorePlacement,
): RestorationAnchors | undefined {
  const ranges = [placement.before, placement.after].map((anchor) =>
    anchor === undefined
      ? undefined
      : confirmedChildRange(context.lines, context.parentLine, context.target, anchor),
  );
  if (
    (placement.before !== undefined && ranges[0] === undefined) ||
    (placement.after !== undefined && ranges[1] === undefined)
  )
    return undefined;
  return { before: ranges[0], after: ranges[1] };
}

function anchoredRestorationLine(
  context: BlockEditContext,
  placement: RestorePlacement,
  anchors: RestorationAnchors,
): number {
  if (placement.before !== undefined && anchors.before !== undefined)
    return anchors.before.from + placement.relativeLine - placement.before.relativeLine;
  if (placement.after !== undefined && anchors.after !== undefined)
    return anchors.after.from + placement.relativeLine - placement.after.relativeLine;
  return context.parentLine + placement.relativeLine;
}

function restoreSeparator(
  context: BlockEditContext,
  placement: RestorePlacement,
): '\n' | '\r\n' | undefined {
  if (
    placement.before === undefined &&
    placement.after === undefined &&
    placement.lineEnding !== undefined
  )
    return placement.lineEnding;
  const endings = new Set(
    context.lines.map((line) => line.ending).filter((ending) => ending !== ''),
  );
  return endings.size === 1 ? [...endings][0] : undefined;
}

function* rootBlockAtSteps(
  lines: readonly SourceLine[],
  commentLines: readonly string[],
  content: string,
  index: number,
): Generator<undefined, { readonly block: TaskRootBlock; readonly next: number } | undefined> {
  const rootLine = lines[index];
  if (rootLine == null || readTaskLinePrefix(rootLine.text) === null) return undefined;
  const rootIndent = indentation(rootLine.text);
  const rootQuote = quoteDepth(rootLine.text);
  let toLine = index;
  let cursor = index + 1;
  while (cursor < lines.length) {
    yield undefined;
    const line = lines[cursor];
    if (line == null) break;
    if (isTaskBlockBlankLine(line.text)) {
      cursor++;
      continue;
    }
    if (quoteDepth(line.text) !== rootQuote || indentation(line.text) <= rootIndent) break;
    cursor = commentBlockEnd(commentLines, cursor);
    toLine = cursor - 1;
  }
  const last = lines[toLine];
  const to = last != null ? last.to - last.ending.length : rootLine.from;
  return {
    block: { line: index, toLine, source: content.slice(rootLine.from, to) },
    next: Math.max(index + 1, cursor),
  };
}

function validCapturedBlock(
  source: string,
  lines: readonly SourceLine[],
  blocks: readonly TaskRootBlock[],
): boolean {
  const block = blocks[0];
  return (
    lines.length > 0 &&
    blocks.length === 1 &&
    block?.line === 0 &&
    block.toLine === lines.length - 1 &&
    block.source === source
  );
}

function rootInsertionIndex(
  lines: SourceLine[],
  insertion: TaskInsertionPolicy,
  ending: '\n' | '\r\n',
): number | undefined {
  const contentStart = frontmatterContentStart(lines);
  if (contentStart === undefined) return undefined;
  if (insertion.type === 'prepend') return contentStart;
  if (insertion.type !== 'section' || insertion.heading.trim().length === 0) return lines.length;
  const heading = insertion.heading.trim();
  const semantic = semanticHeading(lines, contentStart, heading);
  if (semantic.line >= 0) {
    return insertion.position === 'bottom'
      ? sectionBottomInsertionIndex(lines, semantic, contentStart)
      : semantic.line + 1;
  }
  return insertMissingSection({
    lines,
    heading: insertion.heading,
    contentStart,
    ending,
  });
}

interface MissingSectionInsertion {
  readonly lines: SourceLine[];
  readonly heading: string;
  readonly contentStart: number;
  readonly ending: '\n' | '\r\n';
}

function insertMissingSection(input: MissingSectionInsertion): number {
  const { lines, heading, contentStart, ending } = input;
  insertAt(lines, contentStart, insertedLines([heading], ending), ending);
  return contentStart + 1;
}

interface SemanticScanState {
  readonly fence: MarkdownFence | undefined;
  readonly comment: boolean;
}

interface SemanticLine {
  readonly state: SemanticScanState;
  readonly isContent: boolean;
}

function frontmatterContentStart(lines: readonly SourceLine[]): number | undefined {
  const frontmatter = parseMarkdownFrontmatter(lines.map(({ text }) => text));
  return frontmatter.type === 'invalid' ? undefined : frontmatter.contentStart;
}

function consumeSemanticFence(state: SemanticScanState, text: string): SemanticLine | undefined {
  const consumed = consumeMarkdownFenceLine(state.fence, text);
  if (consumed.isContent) return undefined;
  return { state: { ...state, fence: consumed.fence }, isContent: false };
}

function consumeSemanticLine(state: SemanticScanState, text: string): SemanticLine {
  const fenced = consumeSemanticFence(state, text);
  if (fenced !== undefined) return fenced;
  const commentMarkers = text.match(/%%/gu)?.length ?? 0;
  return {
    state: {
      fence: undefined,
      comment: commentMarkers % 2 === 1 ? !state.comment : state.comment,
    },
    isContent: true,
  };
}

function semanticHeading(
  lines: readonly SourceLine[],
  contentStart: number,
  heading: string,
): { readonly line: number; readonly state: SemanticScanState } {
  let state: SemanticScanState = { fence: undefined, comment: false };
  for (let index = contentStart; index < lines.length; index++) {
    const text = lines[index]?.text ?? '';
    const consumed = consumeSemanticLine(state, text);
    state = consumed.state;
    if (consumed.isContent && text.trim() === heading) {
      return { line: index, state };
    }
  }
  return { line: -1, state };
}

function markdownHeadingLevel(text: string): number | undefined {
  const match = /^ {0,3}(#{1,6})(?:[ \t]+|$)/u.exec(text);
  return match?.[1]?.length;
}

function sectionBottomInsertionIndex(
  lines: readonly SourceLine[],
  heading: { readonly line: number; readonly state: SemanticScanState },
  contentStart: number,
): number {
  const headingLevel = markdownHeadingLevel(lines[heading.line]?.text ?? '');
  const section = scanSection(lines, heading, contentStart, headingLevel);
  const blocks = readTaskRootBlocks(lines.map((line) => line.text + line.ending).join('')).filter(
    (block) => isOwnedSectionBlock(block, heading.line, section.end, section.semanticLines),
  );
  const last = blocks[blocks.length - 1];
  return last === undefined ? heading.line + 1 : Math.min(last.toLine + 1, section.end);
}

function scanSection(
  lines: readonly SourceLine[],
  heading: { readonly line: number; readonly state: SemanticScanState },
  contentStart: number,
  headingLevel: number | undefined,
): { readonly end: number; readonly semanticLines: ReadonlyMap<number, boolean> } {
  const semanticLines = new Map<number, boolean>();
  let state: SemanticScanState = { fence: undefined, comment: false };

  for (let index = contentStart; index < lines.length; index++) {
    const consumed = consumeSemanticLine(state, lines[index]?.text ?? '');
    state = consumed.state;
    semanticLines.set(index, consumed.isContent);
    if (index <= heading.line) continue;
    if (
      isSectionBoundary({ heading, state, consumed, text: lines[index]?.text ?? '', headingLevel })
    ) {
      return { end: index, semanticLines };
    }
  }
  return { end: lines.length, semanticLines };
}

interface SectionBoundaryInput {
  readonly heading: { readonly state: SemanticScanState };
  readonly state: SemanticScanState;
  readonly consumed: SemanticLine;
  readonly text: string;
  readonly headingLevel: number | undefined;
}

function isSectionBoundary(input: SectionBoundaryInput): boolean {
  const { heading, state, consumed, text, headingLevel } = input;
  if (heading.state.comment && !state.comment) return true;
  const level = consumed.isContent ? markdownHeadingLevel(text) : undefined;
  return level !== undefined && headingLevel !== undefined && level <= headingLevel;
}

function isOwnedSectionBlock(
  block: TaskRootBlock,
  headingLine: number,
  sectionEnd: number,
  semanticLines: ReadonlyMap<number, boolean>,
): boolean {
  return (
    block.line > headingLine && block.line < sectionEnd && semanticLines.get(block.line) === true
  );
}

/** Keep authored ancestry separate from host metadata, which can retain stale checkboxes. */
export function scanTaskSource(content: string): {
  readonly listItems: readonly FallbackListItem[];
  readonly rootBlocks: () => readonly TaskRootBlock[];
} {
  const listItems = fallbackListItems(content);
  // The editor strips CRLF endings before scanning. Only reuse a scan of the same lines.
  const reusable = content.includes('\r\n') ? undefined : listItems;
  return { listItems, rootBlocks: () => readTaskRootBlocks(content, reusable) };
}

function readTaskRootBlocks(
  content: string,
  items?: readonly FallbackListItem[],
): readonly TaskRootBlock[] {
  const roots: TaskRootBlock[] = [];
  for (const step of taskRootBlockSteps(content, items)) {
    if (step !== undefined) roots.push(step);
  }
  return roots;
}

/** The synchronous editor and cooperative evidence reader consume the same ownership algorithm. */
function* semanticTaskRootLines(
  items: Iterable<FallbackListItem | undefined>,
): Generator<undefined, ReadonlySet<number>> {
  const semanticItems = new Map<number, FallbackListItem>();
  const rootLines = new Set<number>();
  for (const item of items) {
    if (item !== undefined) {
      semanticItems.set(item.position.start.line, item);
      if (item.task !== undefined && !hasTaskAncestor(item, semanticItems))
        rootLines.add(item.position.start.line);
    }
    yield undefined;
  }
  return rootLines;
}

function* taskRootBlockSteps(
  content: string,
  items?: readonly FallbackListItem[],
): Generator<TaskRootBlock | undefined> {
  const lines: SourceLine[] = [];
  for (const line of sourceLineSteps(content)) {
    lines.push(line);
    yield undefined;
  }
  const commentLines = lines.map((line) => line.text);
  const rootLines = yield* semanticTaskRootLines(items ?? taskSourceListItemSteps(commentLines));
  let index = 0;
  while (index < lines.length) {
    const found = rootLines.has(index)
      ? yield* rootBlockAtSteps(lines, commentLines, content, index)
      : undefined;
    if (found === undefined) {
      index++;
      yield undefined;
      continue;
    }
    yield found.block;
    index = found.next;
  }
}

interface DescriptionSourceLine extends TaskDescriptionLine {
  readonly relativeLine: number;
}

function readDescriptionSourceLines(
  content: string,
  block: TaskRootBlock,
  target: TaskBlockTarget,
): DescriptionSourceLine[] {
  const lines = sourceLines(content);
  const result: DescriptionSourceLine[] = [];
  for (let relative = 1; relative < target.lineCount; relative++) {
    if (target.childRanges.some((range) => relative >= range.from && relative <= range.to)) {
      continue;
    }
    const rootRelative = target.relativeLine + relative;
    const line = readTaskDescriptionLine(lines[block.line + rootRelative]?.text ?? '');
    if (line !== undefined) result.push({ ...line, relativeLine: rootRelative });
  }
  return result;
}

/**
 * Finds link `occurrence` of the description as the panel numbers it, in the text of `lines`
 * joined by line breaks, and the line that holds it.
 */
function descriptionLinkIn(
  lines: readonly DescriptionSourceLine[],
  description: string | undefined,
  occurrence: number,
): DescriptionLinkTarget {
  const text = lines.map((line) => line.text).join('\n');
  if (text !== (description ?? '')) return { type: 'conflict' };
  const link = parseLinks(text)[occurrence];
  if (link === undefined) return { type: 'invalid' };
  let from = 0;
  for (const line of lines) {
    const to = from + line.text.length;
    if (link.index >= from && link.index + link.raw.length <= to) {
      return {
        type: 'ready',
        relativeLine: line.relativeLine,
        column: line.column + link.index - from,
        raw: link.raw,
      };
    }
    from = to + 1;
  }
  // No one line holds the link: it crosses a line break.
  return { type: 'invalid' };
}

function editDescription(
  context: BlockEditContext,
  edit: Extract<TaskBlockEdit, { readonly type: 'set-description' }>,
): TaskBlockEditResult | undefined {
  const { content, block, target } = context;
  if (edit.text?.includes('\r') ?? false) return { type: 'invalid', field: 'description' };
  const requested = edit.text ?? undefined;
  if (requested === target.description) return { type: 'unchanged', content, block };
  const directDescriptions = readDescriptionSourceLines(content, block, target).map(
    (line) => line.relativeLine,
  );
  replaceDescriptionLines(context, directDescriptions, requested);
  return undefined;
}

function replaceDescriptionLines(
  context: BlockEditContext,
  directDescriptions: readonly number[],
  requested: string | undefined,
): void {
  const { lines, block, parentLine, ending } = context;
  const firstDescription = directDescriptions[0];
  const insertionLine =
    firstDescription === undefined ? parentLine + 1 : block.line + firstDescription;
  const replacements = requested?.split('\n').map((line, index) => {
    const relative = directDescriptions[index];
    const original = relative === undefined ? undefined : lines[block.line + relative];
    const prefix =
      original === undefined ? nestedList(context).prefix : PREFIX_RE.exec(original.text)?.[1];
    return `${prefix ?? ''}- > ${line}`;
  });
  for (const relativeLine of [...directDescriptions].sort((left, right) => right - left)) {
    lines.splice(block.line + relativeLine, 1);
  }
  if (replacements !== undefined)
    insertAt(lines, insertionLine, insertedLines(replacements, ending), ending);
}

function editSubtaskStructure(
  context: BlockEditContext,
  edit: Extract<
    TaskBlockEdit,
    { readonly type: 'add-subtask' | 'delete-subtask' | 'restore-subtask' | 'reorder-subtask' }
  >,
): TaskBlockEditResult | undefined {
  if (edit.type === 'add-subtask') return addSubtask(context, edit);
  if (edit.type === 'delete-subtask') return deleteSubtask(context, edit);
  if (edit.type === 'restore-subtask') return restoreSubtask(context, edit);
  return reorderSubtask(context, edit);
}

function addSubtask(
  context: BlockEditContext,
  edit: Extract<TaskBlockEdit, { readonly type: 'add-subtask' }>,
): TaskBlockEditResult | undefined {
  if (edit.text.trim().length === 0 || /[\r\n]/u.test(edit.text)) {
    return { type: 'invalid', field: 'subtask' };
  }
  insertChildLine(context, nestedList(context).insertSubtaskAt, `- [ ] ${edit.text}`);
  return undefined;
}

/** Visible items owned by the target task, including those beneath ordinary list items. */
function* ownedListItems(lines: readonly string[]): Generator<FallbackListItem> {
  let child: number | undefined;
  for (const item of taskSourceListItemSteps(lines)) {
    if (item === undefined || item.position.start.line === 0) continue;
    if (item.parent < 0) return;
    // List items arrive in source order. The first parent above this child ends its subtree.
    if (child !== undefined && item.parent >= child) continue;
    child = item.task === undefined ? undefined : item.position.start.line;
    yield item;
  }
}

function childPrefix(
  context: BlockEditContext,
  lines: readonly string[],
  sibling?: string,
): string {
  const parentIndent = indentation(context.parent.text);
  const nested =
    sibling ??
    lines.find((line) => !isTaskBlockBlankLine(line) && indentation(line) > parentIndent);
  if (nested !== undefined) return PREFIX_RE.exec(nested)?.[1] ?? '';
  return `${PREFIX_RE.exec(context.parent.text.replace(/^\uFEFF/u, ''))?.[1] ?? ''}${context.indentUnit}`;
}

function subtaskInsertionLine(
  lines: readonly string[],
  lastChildEnd: number,
  description: number,
): number {
  if (lastChildEnd > 0) return lastChildEnd + 1;
  if (description > 0) return description + 1;
  return afterFence(lines, 1) ?? 1;
}

/** The prefix and insertion anchors come from the same visible list in this edit's source. */
function nestedList(context: BlockEditContext): NestedList {
  if (context.nested !== undefined) return context.nested;
  const lines = context.lines
    .slice(context.parentLine, blockEndLine(context))
    .map((line) => line.text);
  let shallowest = Infinity,
    sibling: string | undefined;
  let child = 0,
    description = 0;
  for (const item of ownedListItems(lines)) {
    const at = item.position.start.line,
      text = lines[at] ?? '';
    const depth = indentation(text);
    if (item.parent === 0 && depth < shallowest) {
      shallowest = depth;
      sibling = text;
    }
    if (item.task !== undefined) child = at;
    else if (readTaskDescriptionLine(text) !== undefined) description = at;
  }
  const lastChildEnd = child > 0 ? childBlockEnd(lines, child) : 0;
  context.nested = {
    prefix: childPrefix(context, lines, sibling),
    lastChildEnd: context.parentLine + lastChildEnd,
    insertSubtaskAt: context.parentLine + subtaskInsertionLine(lines, lastChildEnd, description),
  };
  return context.nested;
}

function insertChildLine(context: BlockEditContext, at: number, text: string): void {
  insertAt(
    context.lines,
    at,
    insertedLines([`${nestedList(context).prefix}${text}`], context.ending),
    context.ending,
  );
}

function blockEndLine(context: BlockEditContext): number {
  return context.parentLine + context.target.lineCount;
}

function appendChildLine(context: BlockEditContext, text: string): void {
  insertChildLine(context, blockEndLine(context), text);
}

/** An unterminated example has a safe insertion boundary only before its opening line. */
function afterFence(lines: readonly string[], start: number): number | undefined {
  let fence = consumeMarkdownFenceLine(undefined, lines[start] ?? '').fence;
  if (fence === undefined) return undefined;
  for (let at = start + 1; at < lines.length; at++) {
    const next = consumeMarkdownFenceLine(fence, lines[at] ?? '');
    if (next.fence === undefined) return next.isContent ? at : at + 1;
    fence = next.fence;
  }
  return start;
}

/** Where a child's own block ends, by the same indentation rule that bounds a root block. */
function childBlockEnd(lines: readonly string[], from: number): number {
  const child = lines[from] ?? '';
  const childIndent = indentation(child);
  const childQuote = quoteDepth(child);
  let to = from;
  let at = from + 1;
  while (at < lines.length) {
    const text = lines[at];
    if (text === undefined) break;
    if (isTaskBlockBlankLine(text)) {
      at++;
      continue;
    }
    if (quoteDepth(text) !== childQuote || indentation(text) <= childIndent) break;
    const next = afterFence(lines, at) ?? commentBlockEnd(lines, at);
    if (next === at) break;
    at = next;
    to = at - 1;
  }
  return to;
}

/**
 * Where the node's closing run of tracking lines starts, which is the end of its block when it has
 * none. The run is the topmost entry of the longest suffix of the node's own lines that holds
 * nothing but entries and blank lines, so a child block or a comment closes it and a child's
 * entries are never read as the parent's. A blank line neither belongs to the run nor closes it: a
 * note spaced out by hand still gets its new comment above the entries rather than after them.
 */
function trailingEntryRunStart(context: BlockEditContext): number {
  const { lastChildEnd } = nestedList(context);
  const blockEnd = blockEndLine(context);
  let start = blockEnd;
  for (let at = blockEnd - 1; at > lastChildEnd; at--) {
    const text = context.lines[at]?.text;
    if (text === undefined) break;
    if (isTaskBlockBlankLine(text)) continue;
    if (!isTimeEntryShape(text)) break;
    start = at;
  }
  return start;
}

function deleteSubtask(
  context: BlockEditContext,
  edit: Extract<TaskBlockEdit, { readonly type: 'delete-subtask' }>,
): TaskBlockEditResult | undefined {
  const range = confirmedChildRange(context.lines, context.parentLine, context.target, edit);
  if (range == null) return { type: 'conflict' };
  const first = context.lines[range.from];
  const last = context.lines[range.to];
  if (first === undefined || last === undefined) return { type: 'conflict' };
  const previousEnding = context.lines[range.from - 1]?.ending;
  const lineEnding = last.ending === '' ? previousEnding : undefined;
  const markdown = context.content.slice(first.from, last.to);
  context.lines.splice(range.from, range.to - range.from + 1);
  const result = editedResult(context);
  return result.type === 'changed'
    ? {
        ...result,
        removedSubtask: {
          markdown,
          ...(lineEnding === '\n' || lineEnding === '\r\n' ? { lineEnding } : {}),
        },
      }
    : result;
}

function restoreSubtask(
  context: BlockEditContext,
  edit: Extract<TaskBlockEdit, { readonly type: 'restore-subtask' }>,
): TaskBlockEditResult | undefined {
  const additions = sourceLines(edit.markdown);
  if (!validRestoredSubtree(additions, context.parent.text)) {
    return { type: 'invalid', field: 'subtask' };
  }
  // Deleting a no-final-newline subtree can leave an empty EOF line omitted by sourceLines.
  if (
    context.hadFinalEnding &&
    !edit.markdown.endsWith('\n') &&
    context.parentLine + edit.placement.relativeLine === context.lines.length + 1
  ) {
    context.lines.push({
      text: '',
      ending: '',
      from: context.content.length,
      to: context.content.length,
    });
  }
  const insertion = restoredSubtaskLine(context, edit.placement);
  if (insertion === undefined) return { type: 'conflict' };
  const hadFinalEnding =
    insertion === context.lines.length ? edit.markdown.endsWith('\n') : context.hadFinalEnding;
  const previous = context.lines[insertion - 1];
  if (previous?.ending === '') {
    const ending = restoreSeparator(context, edit.placement);
    if (ending === undefined) return { type: 'conflict' };
    previous.ending = ending;
  }
  context.lines.splice(insertion, 0, ...additions);
  return editedResult({ ...context, hadFinalEnding });
}

function reorderSubtask(
  context: BlockEditContext,
  edit: Extract<TaskBlockEdit, { readonly type: 'reorder-subtask' }>,
): TaskBlockEditResult | undefined {
  const { lines, parentLine, target, content, block } = context;
  const source = confirmedChildRange(lines, parentLine, target, edit.source);
  const destination = confirmedChildRange(lines, parentLine, target, edit.target);
  if (source == null || destination == null) return { type: 'conflict' };
  if (source.from === destination.from && source.to === destination.to) {
    return { type: 'unchanged', content, block };
  }
  const moved = lines.splice(source.from, source.to - source.from + 1);
  const removed = moved.length;
  const targetFrom = destination.from - (source.from < destination.from ? removed : 0);
  const targetTo = destination.to - (source.from < destination.from ? removed : 0);
  const insertion = edit.placement === 'before' ? targetFrom : targetTo + 1;
  lines.splice(insertion, 0, ...moved);
  return undefined;
}

function ownedComment(
  content: string,
  block: TaskRootBlock,
  target: TaskBlockTarget,
  comment: Pick<CommentRef, 'relativeLine' | 'originalMarkdown'>,
): CommentSource | undefined {
  const from = block.line + target.relativeLine + comment.relativeLine;
  const end = block.line + target.relativeLine + target.lineCount;
  if (comment.relativeLine <= 0 || end > block.toLine + 1) return undefined;
  const found = readCommentBlock(content.split('\n'), from, end);
  if (
    found === undefined ||
    lineWithoutCr(found.originalMarkdown) !== lineWithoutCr(comment.originalMarkdown)
  )
    return undefined;
  if (
    target.childRanges.some(
      (range) =>
        from <= block.line + target.relativeLine + range.to &&
        found.toExclusive > block.line + target.relativeLine + range.from,
    )
  )
    return undefined;
  return found;
}

function commentLines(text: string, headPrefix: string, continuationPrefix: string): string[] {
  return text
    .split('\n')
    .map((line, index) => `${index === 0 ? headPrefix : continuationPrefix}${line}`);
}

function copiedCommentLines(
  source: CommentSource,
  prefix: string,
  rewrite: (source: string) => string | undefined,
): SourceLine[] | undefined {
  const originalPrefix = /^[\t >]*/u.exec(source.originalMarkdown)?.[0] ?? '';
  const captured = sourceLines(source.originalMarkdown.replace(/\r$/u, '\r\n'));
  if (captured.some((line) => !line.text.startsWith(originalPrefix))) return undefined;
  const adjusted = captured
    .map((line) => prefix + line.text.slice(originalPrefix.length) + line.ending)
    .join('');
  const rewritten = rewrite(adjusted);
  if (rewritten === undefined) return undefined;
  const additions = sourceLines(rewritten);
  const parsed = readCommentBlock(rewritten.split('\n'), 0);
  if (parsed?.toExclusive !== additions.length || parsed.timestamp?.raw !== source.timestamp?.raw)
    return undefined;
  return additions;
}

function addComment(
  context: BlockEditContext,
  edit: Extract<TaskBlockEdit, { readonly type: 'add-comment' }>,
): TaskBlockEditResult | undefined {
  const normalized = normalizeCommentText(edit.text);
  if (normalized.type !== 'ready') return { type: 'invalid', field: 'comment' };
  const prefix = nestedList(context).prefix;
  insertAt(
    context.lines,
    trailingEntryRunStart(context),
    insertedLines(
      commentLines(normalized.text, `${prefix}- ${edit.stamp}: `, `${prefix}  `),
      context.ending,
    ),
    context.ending,
  );
  return undefined;
}

function editExistingComment(
  context: BlockEditContext,
  edit: Extract<TaskBlockEdit, { readonly type: 'update-comment' | 'delete-comment' }>,
): TaskBlockEditResult | undefined {
  const comment = ownedComment(context.content, context.block, context.target, edit);
  if (comment === undefined) return { type: 'conflict' };
  if (edit.type === 'delete-comment') {
    context.lines.splice(comment.from, comment.toExclusive - comment.from);
    return undefined;
  }
  const normalized = normalizeCommentText(edit.text);
  if (normalized.type !== 'ready') return { type: 'invalid', field: 'comment' };
  if (comment.text === normalized.text)
    return { type: 'unchanged', content: context.content, block: context.block };
  const replacements = replacementCommentSourceLines(comment, normalized.text);
  const original = context.lines.splice(comment.from, comment.toExclusive - comment.from);
  const additions = insertedLines(replacements, context.ending);
  for (const [index, line] of additions.entries()) {
    const ending = original[index]?.ending;
    if (ending !== undefined && ending !== '') line.ending = ending;
  }
  insertAt(context.lines, comment.from, additions, context.ending);
  return undefined;
}

/**
 * A stamp written by the plugin always carries its offset, so the start needs no clock. Undefined
 * when the closing stamp has no readable offset, because guessing one would misplace the start.
 */
function stampOffsetAt(stamp: AtomDateTime): OffsetAt | undefined {
  const written = STAMP_OFFSET_RE.exec(stamp)?.[0];
  const offsetMinutes = written === undefined ? undefined : instantOffsetMinutes(written);
  return offsetMinutes === undefined ? undefined : () => offsetMinutes;
}

interface ConfirmedEntryLine {
  readonly index: number;
  readonly line: SourceLine;
}

/** The line a stored entry still occupies, or undefined when its evidence no longer holds. */
function confirmedEntryLine(
  context: BlockEditContext,
  edit: { readonly relativeLine: number; readonly originalMarkdown: string },
): ConfirmedEntryLine | undefined {
  const { relativeLine } = edit;
  const ownedByNode =
    relativeLine > 0 &&
    relativeLine < context.target.lineCount &&
    !context.target.childRanges.some(
      (range) => relativeLine >= range.from && relativeLine <= range.to,
    );
  if (!ownedByNode) return undefined;
  const index = context.parentLine + relativeLine;
  const line = context.lines[index];
  if (line?.text !== lineWithoutCr(edit.originalMarkdown)) return undefined;
  return { index, line };
}

function addTimeEntry(
  context: BlockEditContext,
  edit: Extract<TaskBlockEdit, { readonly type: 'add-time-entry' }>,
): TaskBlockEditResult | undefined {
  appendChildLine(context, `- ${formatOpenEntry(edit.stamp)}`);
  return undefined;
}

function closeTimeEntry(
  context: BlockEditContext,
  edit: Extract<TaskBlockEdit, { readonly type: 'close-time-entry' }>,
): TaskBlockEditResult | undefined {
  const found = confirmedEntryLine(context, edit);
  const offsetAt = stampOffsetAt(edit.stamp);
  if (found === undefined || offsetAt === undefined) return { type: 'conflict' };
  const running = parseTimeEntryLine(found.line.text, offsetAt);
  if (running?.state !== 'running' || running.startMs === undefined) return { type: 'conflict' };
  const elapsedMs = edit.endMs - running.startMs;
  // A start after the end is not a short session; discarding it would destroy unexplained evidence.
  if (elapsedMs < 0) return { type: 'conflict' };
  if (elapsedMs < edit.minimumMs && discardable(running)) {
    return discardShortEntry(context, found.index);
  }
  const closed = closeEntryLine(found.line.text, edit.stamp);
  if (closed === undefined) return { type: 'conflict' };
  found.line.text = closed;
  return undefined;
}

/** A line the reader wrote a note on is never thrown away, however short its session was. */
function discardable(running: ParsedTimeEntry): boolean {
  return running.tail === undefined || running.tail.length === 0;
}

/** A session too short to be worth recording leaves no trace in the note. */
function discardShortEntry(context: BlockEditContext, entryLine: number): TaskBlockEditResult {
  context.lines.splice(entryLine, 1);
  const result = editedResult(context);
  return result.type === 'changed' ? { ...result, discardedShortEntry: true } : result;
}

function deleteTimeEntry(
  context: BlockEditContext,
  edit: Extract<TaskBlockEdit, { readonly type: 'delete-time-entry' }>,
): TaskBlockEditResult | undefined {
  const found = confirmedEntryLine(context, edit);
  if (found === undefined || !isTimeEntryShape(found.line.text)) return { type: 'conflict' };
  const markdown = found.line.text;
  context.lines.splice(found.index, 1);
  const result = editedResult(context);
  return result.type === 'changed'
    ? { ...result, removedTimeEntry: { markdown, relativeLine: edit.relativeLine } }
    : result;
}

function restoreTimeEntry(
  context: BlockEditContext,
  edit: Extract<TaskBlockEdit, { readonly type: 'restore-time-entry' }>,
): TaskBlockEditResult | undefined {
  if (LINE_BREAK_RE.test(edit.markdown) || !isTimeEntryShape(edit.markdown)) {
    return { type: 'invalid', field: 'time-entry' };
  }
  insertAt(
    context.lines,
    restoredEntryLine(context, edit.relativeLine),
    insertedLines([edit.markdown], context.ending),
    context.ending,
  );
  return undefined;
}

/** A remembered position the node no longer owns falls back to the end of its block. */
function restoredEntryLine(context: BlockEditContext, relativeLine: number): number {
  const appended = context.parentLine + context.target.lineCount;
  if (!Number.isSafeInteger(relativeLine) || relativeLine <= 0) return appended;
  if (relativeLine > context.target.lineCount) return appended;
  return context.target.childRanges.some(
    (range) => relativeLine > range.from && relativeLine <= range.to,
  )
    ? appended
    : context.parentLine + relativeLine;
}

function sameSession(
  before: ParsedTimeEntry,
  after: ParsedTimeEntry | undefined,
  text: string,
): boolean {
  return (
    after?.state === before.state &&
    after.startMs === before.startMs &&
    after.endMs === before.endMs &&
    (after.tail ?? '') === text
  );
}

function updateTimeEntryNote(
  context: BlockEditContext,
  edit: Extract<TaskBlockEdit, { readonly type: 'update-time-entry-note' }>,
): TaskBlockEditResult | undefined {
  const found = confirmedEntryLine(context, edit);
  if (found === undefined) return { type: 'conflict' };
  const source = found.line.text;
  // Both parses use the same offset. A note must never become an end stamp on a running line.
  const before = parseTimeEntryLine(source, () => 0);
  if (before === undefined || before.state === 'broken' || /[\r\n]/u.test(edit.text))
    return { type: 'invalid', field: 'time-entry' };
  const body = source.trimEnd();
  const head = body.slice(0, body.length - (before.tail?.length ?? 0)).trimEnd();
  const text = edit.text.trim();
  const next = (text === '' ? head : `${head} ${text}`) + source.slice(body.length);
  const after = parseTimeEntryLine(next, () => 0);
  if (!sameSession(before, after, text)) return { type: 'invalid', field: 'time-entry' };
  found.line.text = next;
  return undefined;
}

function editTimeEntry(
  context: BlockEditContext,
  edit: TimeEntryEdit,
): TaskBlockEditResult | undefined {
  switch (edit.type) {
    case 'add-time-entry':
      return addTimeEntry(context, edit);
    case 'close-time-entry':
      return closeTimeEntry(context, edit);
    case 'update-time-entry-note':
      return updateTimeEntryNote(context, edit);
    case 'delete-time-entry':
      return deleteTimeEntry(context, edit);
    case 'restore-time-entry':
      return restoreTimeEntry(context, edit);
  }
}

function applyEdit(
  context: BlockEditContext,
  edit: TaskBlockEdit,
): TaskBlockEditResult | undefined {
  return isTimeEntryEdit(edit) ? editTimeEntry(context, edit) : editTaskContent(context, edit);
}

function editTaskContent(
  context: BlockEditContext,
  edit: Exclude<TaskBlockEdit, TimeEntryEdit>,
): TaskBlockEditResult | undefined {
  switch (edit.type) {
    case 'set-description':
      return editDescription(context, edit);
    case 'add-subtask':
    case 'delete-subtask':
    case 'restore-subtask':
    case 'reorder-subtask':
      return editSubtaskStructure(context, edit);
    case 'add-comment':
      return addComment(context, edit);
    case 'update-comment':
    case 'delete-comment':
      return editExistingComment(context, edit);
  }
}

function survivingNodeLines(context: BlockEditContext): readonly TaskNodeLineMapping[] {
  const positions = new Map(context.lines.map((line, index) => [line, index - context.block.line]));
  return [...(context.originalNodes ?? [])].map(([line, beforeOffset]) => {
    const afterOffset = positions.get(line);
    return { beforeOffset, ...(afterOffset === undefined ? {} : { afterOffset }) };
  });
}

function survivingSourceLines(context: BlockEditContext): readonly TaskNodeLineMapping[] {
  const positions = new Map(context.lines.map((line, index) => [line, index - context.block.line]));
  return [...(context.originalLines ?? [])].map(([line, beforeOffset]) => {
    const afterOffset = positions.get(line);
    return { beforeOffset, ...(afterOffset === undefined ? {} : { afterOffset }) };
  });
}

function editedResult(context: BlockEditContext): TaskBlockEditResult {
  const next = serializeLines(context.lines, context.hadFinalEnding, context.ending);
  if (next === context.content) {
    return { type: 'unchanged', content: context.content, block: context.block };
  }
  const updated = readTaskRootBlocks(next).find(
    (candidate) => candidate.line === context.block.line,
  );
  return updated != null
    ? {
        type: 'changed',
        content: next,
        block: updated,
        ...(context.originalNodes === undefined
          ? {}
          : { nodeMap: survivingNodeLines(context), lineMap: survivingSourceLines(context) }),
      }
    : { type: 'conflict' };
}

function editContext(
  ...[content, block, target, indentUnit, collectNodes = false]: [
    content: string,
    block: TaskRootBlock,
    target: TaskBlockTarget,
    indentUnit: TaskIndentUnit,
    collectNodes?: boolean,
  ]
): BlockEditContext | undefined {
  const lines = sourceLines(content);
  const parentLine = block.line + target.relativeLine;
  const parent = lines[parentLine];
  if (!isConfirmedTarget(parent, parentLine, block, target)) {
    return undefined;
  }

  return {
    ...(collectNodes
      ? {
          originalLines: new Map(
            lines.slice(block.line, block.toLine + 1).map((line, offset) => [line, offset]),
          ),
          originalNodes: new Map(
            (recurrenceOwnedSubtree(block.source, 0)?.taskLines ?? []).flatMap((offset) => {
              const line = lines[block.line + offset];
              return line === undefined ? [] : [[line, offset] as const];
            }),
          ),
        }
      : {}),
    lines,
    content,
    block,
    target,
    parent,
    parentLine,
    indentUnit,
    ending: preferredEnding(lines, parentLine),
    hadFinalEnding: content.endsWith('\n'),
  };
}

export class TaskBlockEditor {
  constructor(private readonly indentUnit_abyssPrivate: () => TaskIndentUnit = () => '\t') {}

  captureComment(
    content: string,
    block: TaskRootBlock,
    target: TaskBlockTarget,
    comment: CommentRef,
  ): CommentSource | undefined {
    return ownedComment(content, block, target, comment);
  }

  copyComment(
    content: string,
    block: TaskRootBlock,
    target: TaskBlockTarget,
    captured: { source: CommentSource; rewrite: (source: string) => string | undefined },
  ):
    | { readonly edit: TaskBlockEditResult; readonly from: number; readonly count: number }
    | undefined {
    const { source, rewrite } = captured;
    const context = editContext(content, block, target, this.indentUnit_abyssPrivate(), true);
    if (context === undefined) return undefined;
    const additions = copiedCommentLines(source, nestedList(context).prefix, rewrite);
    if (additions === undefined) return undefined;
    const at = trailingEntryRunStart(context);
    insertAt(context.lines, at, additions, context.ending);
    return { edit: editedResult(context), from: at - block.line, count: additions.length };
  }

  hierarchyInsertion(
    content: string,
    block: TaskRootBlock,
    target: TaskBlockTarget,
  ): { readonly line: number; readonly prefix: string } | undefined {
    const context = editContext(content, block, target, this.indentUnit_abyssPrivate());
    if (context === undefined) return undefined;
    let insertion = nestedList(context).insertSubtaskAt;
    let fence: MarkdownFence | undefined;
    for (let line = context.parentLine; line < insertion; line++) {
      fence = consumeMarkdownFenceLine(fence, context.lines[line]?.text ?? '').fence;
    }
    while (fence !== undefined && insertion < blockEndLine(context)) {
      fence = consumeMarkdownFenceLine(fence, context.lines[insertion]?.text ?? '').fence;
      insertion++;
    }
    if (fence !== undefined) return undefined;
    return { line: insertion, prefix: nestedList(context).prefix };
  }

  ownedTaskSubtree(
    rootBlock: string,
    ownerRelativeLine: number,
  ): RecurrenceOwnedSubtree | undefined {
    return recurrenceOwnedSubtree(rootBlock, ownerRelativeLine);
  }

  rootBlocks(content: string): readonly TaskRootBlock[] {
    return readTaskRootBlocks(content);
  }

  /** Internal read-only ownership steps; undefined steps let callers yield within a large block. */
  rootBlockSteps(content: string): Generator<TaskRootBlock | undefined> {
    return taskRootBlockSteps(content);
  }

  insertRoot(
    content: string,
    taskLine: string,
    insertion: TaskInsertionPolicy,
  ): { readonly content: string; readonly block: TaskRootBlock } | undefined {
    if (/[\r\n]/u.test(taskLine)) return undefined;
    return this.insertRootBlock(content, taskLine, insertion);
  }

  insertRootBlock(
    content: string,
    blockSource: string,
    insertion: TaskInsertionPolicy,
  ): { readonly content: string; readonly block: TaskRootBlock } | undefined {
    const capturedLines = sourceLines(blockSource);
    const capturedBlocks = readTaskRootBlocks(blockSource);
    if (!validCapturedBlock(blockSource, capturedLines, capturedBlocks)) return undefined;
    const bom = content.startsWith('\uFEFF') ? '\uFEFF' : '';
    const workingContent = bom.length > 0 ? content.slice(1) : content;
    const lines = sourceLines(workingContent);
    const ending = firstNonEmptyEnding(lines);
    const hadFinalEnding = workingContent.endsWith('\n');
    const at = rootInsertionIndex(lines, insertion, ending);
    if (at === undefined) return undefined;
    insertAt(
      lines,
      at,
      capturedLines.map((line) => ({ ...line })),
      ending,
    );
    const next = serializeLines(lines, hadFinalEnding, ending);
    const block = readTaskRootBlocks(next).find((candidate) => candidate.line === at);
    return block != null ? { content: `${bom}${next}`, block } : undefined;
  }

  deleteRoot(content: string, block: TaskRootBlock): string | undefined {
    const lines = sourceLines(content);
    const first = lines[block.line];
    const last = lines[block.toLine];
    if (first == null || last == null) return undefined;
    let from = first.from;
    if (last.ending === '' && from > 0) {
      const previous = lines[block.line - 1];
      if (previous != null) from -= previous.ending.length;
    }
    return content.slice(0, from) + content.slice(last.to);
  }

  /** Physical continuations outside a single canonical root replacement. */
  retainedRootLines(
    content: string,
    candidate: string,
    rootLine: number,
  ): ReadonlyArray<{ before: TaskRootBlock; after: TaskRootBlock }> | undefined {
    const roots = this.rootBlocks(content);
    const target = roots.find((root) => root.line === rootLine);
    if (target === undefined) return undefined;
    const lines = sourceLines(content);
    const first = lines[target.line],
      last = lines[target.toLine];
    if (first === undefined || last === undefined) return undefined;
    const prefix = content.slice(0, first.from),
      suffix = content.slice(last.to);
    if (
      !candidate.startsWith(prefix) ||
      !candidate.endsWith(suffix) ||
      candidate.length < prefix.length + suffix.length
    )
      return undefined;
    const delta = sourceLines(candidate).length - lines.length;
    const current = this.rootBlocks(candidate);
    const result: Array<{ before: TaskRootBlock; after: TaskRootBlock }> = [];
    for (const before of roots.filter((root) => root.line !== rootLine)) {
      const line = before.line < rootLine ? before.line : before.line + delta;
      const after = current.find((root) => root.line === line && root.source === before.source);
      if (after === undefined) return undefined;
      result.push({ before, after });
    }
    return result;
  }

  /** Transplant an already reviewed canonical root without normalizing its sealed bytes. */
  replaceRootBlock(content: string, block: TaskRootBlock, replacement: string): string | undefined {
    const captured = sourceLines(replacement);
    if (!validCapturedBlock(replacement, captured, readTaskRootBlocks(replacement)))
      return undefined;
    const lines = sourceLines(content);
    const first = lines[block.line];
    const last = lines[block.toLine];
    if (first === undefined || last === undefined) return undefined;
    return content.slice(0, first.from) + replacement + last.ending + content.slice(last.to);
  }

  replaceOwnedTaskSubtree(
    content: string,
    block: TaskRootBlock,
    ownerRelativeLine: number,
    replacements: readonly string[],
  ): string | undefined {
    const ownership = this.ownedTaskSubtree(block.source, ownerRelativeLine);
    if (ownership == null || replacements.some((replacement) => replacement.length === 0)) {
      return undefined;
    }
    const lines = sourceLines(content);
    const first = lines[block.line + ownership.fromLine];
    const last = lines[block.line + ownership.toLine];
    if (first == null || last == null || block.line + ownership.toLine > block.toLine)
      return undefined;

    if (replacements.length === 0) {
      return content.slice(0, first.from) + content.slice(last.to);
    }
    const ending = preferredEnding(lines, block.line + ownership.fromLine);
    const replacement = replacements.join(ending) + last.ending;
    return content.slice(0, first.from) + replacement + content.slice(last.to);
  }

  replaceLine(
    ...[content, block, relativeLine, replacement, collectNodes = false]: [
      content: string,
      block: TaskRootBlock,
      relativeLine: number,
      replacement: string,
      collectNodes?: boolean,
    ]
  ): {
    readonly content: string;
    readonly block: TaskRootBlock;
    readonly nodeMap?: readonly TaskNodeLineMapping[];
    readonly lineMap?: readonly TaskNodeLineMapping[];
  } {
    const lines = sourceLines(content);
    const absoluteLine = block.line + relativeLine;
    const current = lines[absoluteLine];
    if (current == null || absoluteLine > block.toLine) return { content, block };
    const next =
      content.slice(0, current.from) + replacement + current.ending + content.slice(current.to);
    const updated =
      readTaskRootBlocks(next).find((candidate) => candidate.line === block.line) ?? block;
    return {
      content: next,
      block: updated,
      ...(collectNodes && !LINE_BREAK_RE.test(replacement)
        ? {
            lineMap: lines
              .slice(block.line, block.toLine + 1)
              .map((_, offset) => ({ beforeOffset: offset, afterOffset: offset })),
            nodeMap: (recurrenceOwnedSubtree(block.source, 0)?.taskLines ?? []).map((offset) => ({
              beforeOffset: offset,
              afterOffset: offset,
            })),
          }
        : {}),
    };
  }

  /**
   * Finds description link `occurrence` as the panel numbers it: over the target's description
   * lines joined by line breaks. Text that is not the target's description is a conflict, and a
   * link that crosses a line break cannot be edited.
   */
  descriptionLink(
    content: string,
    block: TaskRootBlock,
    target: TaskBlockTarget,
    occurrence: number,
  ): DescriptionLinkTarget {
    return descriptionLinkIn(
      readDescriptionSourceLines(content, block, target),
      target.description,
      occurrence,
    );
  }

  /** Proves a full comment block and maps its logical occurrence to one physical token. */
  commentLink(
    ...[content, block, target, comment, occurrence]: [
      content: string,
      block: TaskRootBlock,
      target: TaskBlockTarget,
      comment: CommentRef,
      occurrence: number,
    ]
  ): DescriptionLinkTarget {
    const source = ownedComment(content, block, target, comment);
    if (source === undefined) return { type: 'conflict' };
    return descriptionLinkIn(
      source.lines.map((line: CommentSourceLine) => ({
        ...line,
        relativeLine: line.line - block.line,
      })),
      source.text,
      occurrence,
    );
  }

  edit(
    ...[content, block, target, edit, collectNodes = false]: [
      content: string,
      block: TaskRootBlock,
      target: TaskBlockTarget,
      edit: TaskBlockEdit,
      collectNodes?: boolean,
    ]
  ): TaskBlockEditResult {
    const supported = !['restore-subtask', 'restore-time-entry'].includes(edit.type);
    const context = editContext(
      content,
      block,
      target,
      this.indentUnit_abyssPrivate(),
      collectNodes && supported,
    );
    if (context === undefined) return { type: 'conflict' };
    const earlyResult = applyEdit(context, edit);
    return earlyResult ?? editedResult(context);
  }

  createDependencySubtask(
    codec: TaskMarkdownCodec,
    content: string,
    block: TaskRootBlock,
    edit: CreateDependencySubtaskEdit,
  ): CreateDependencySubtaskEditResult {
    const context = editContext(content, block, edit.current, this.indentUnit_abyssPrivate());
    if (context === undefined) return { type: 'conflict' };
    const linked = createLinkedTaskLines(codec, context.parent.text, edit);
    if (linked === undefined) return { type: 'invalid', field: 'subtask' };
    context.parent.text = linked.current;
    const insertion = nestedList(context).insertSubtaskAt;
    const createdChildRelativeLine = insertion - block.line;
    insertChildLine(context, insertion, linked.child);
    const result = editedResult(context);
    return result.type === 'changed'
      ? { ...result, createdChildRelativeLine }
      : { type: 'conflict' };
  }
}
