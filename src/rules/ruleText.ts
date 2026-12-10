import { normalizeCommentText } from '../tasks/domain/commentText';
import { isSingleLineText, isValidTaskDescription } from '../tasks/domain/taskTextValidation';
import type { RuleFact } from './ruleFacts';
import { replacementTokens } from './rulePattern';
import { ruleCatalog, type RulePredicate, type RuleTextField } from './ruleSchema';

export type TextTest = Extract<
  RulePredicate,
  { field: 'title' | 'description' | 'comment' | 'recurrence' | 'filePath' }
>;
interface TextOwner {
  readonly text: string;
  readonly commentId?: string;
}
interface Span {
  readonly from: number;
  readonly to: number;
  readonly captures: ReadonlyArray<string | undefined>;
  readonly groups?: Readonly<Record<string, string | undefined>>;
}
export interface TextHit extends TextOwner {
  readonly field: TextTest['field'];
  readonly predicate: TextTest;
  readonly targetId: string;
  readonly spans: readonly Span[];
}

function literalHits(p: TextTest, text: string): Span[] {
  if (p.op === 'empty' || p.op === 'present') return [];
  if (p.op === 'equals')
    return text === p.value ? [{ from: 0, to: text.length, captures: [text] }] : [];
  const spans: Span[] = [];
  if (p.value.length === 0) return spans;
  let index = text.indexOf(p.value);
  while (index >= 0) {
    spans.push({ from: index, to: index + p.value.length, captures: [p.value] });
    index = text.indexOf(p.value, index + p.value.length);
  }
  return spans;
}
function textSpans(p: TextTest, text: string): Span[] {
  if (p.op !== 'regex') return literalHits(p, text);
  return Array.from(text.matchAll(new RegExp(p.value, 'gu')), (match) => ({
    from: match.index,
    to: match.index + match[0].length,
    captures: [...match],
    ...(match.groups !== undefined && { groups: match.groups }),
  }));
}
function owners(f: RuleFact, field: TextTest['field']): TextOwner[] {
  if (field === 'comment') return f.comments.map((c) => ({ text: c.text, commentId: c.id }));
  return [{ text: f[field] ?? '' }];
}
export function textHits(p: TextTest, f: RuleFact): TextHit[] {
  const result: TextHit[] = [];
  for (const owner of owners(f, p.field)) {
    const spans = textSpans(p, owner.text);
    const exists =
      p.op === 'present' ? Boolean(owner.text) : p.op === 'empty' && owner.text.length === 0;
    if (spans.length > 0 || exists)
      result.push({ ...owner, targetId: f.id, predicate: p, field: p.field, spans });
  }
  if (p.op === 'empty' && p.field === 'comment' && f.comments.length === 0)
    result.push({ text: '', targetId: f.id, field: p.field, predicate: p, spans: [] });
  return result;
}
function expand(template: string, span: Span): string | undefined {
  const missing: string[] = [];
  const output = template.replace(
    replacementTokens,
    (token: string, number: string | undefined, name: string | undefined) => {
      if (token === '$$') return '$';
      if (token === '$&') return span.captures[0] ?? '';
      const value = name === undefined ? span.captures[Number(number)] : span.groups?.[name];
      if (value === undefined) missing.push(token);
      return value ?? '';
    },
  );
  return missing.length > 0 ? undefined : output;
}
export function changedSpan(before: string, after: string): { from: number; to: number } {
  let from = 0,
    to = after.length;
  while (from < before.length && from < to && before[from] === after[from]) from++;
  let end = before.length;
  while (end > from && to > from && before[end - 1] === after[to - 1]) {
    end--;
    to--;
  }
  return { from, to };
}
function recordSubstitution(
  changes: Array<{ from: number; to: number }>,
  before: string,
  after: string,
  offset: number,
): void {
  const part = changedSpan(before, after);
  if (part.from < part.to) changes.push({ from: offset + part.from, to: offset + part.to });
}
function transform(
  text: string,
  spans: readonly Span[],
  template: string,
  changes?: Array<{ from: number; to: number }>,
): string | undefined {
  const chunks: string[] = [];
  let cursor = 0,
    size = 0;
  for (const span of spans) {
    if (span.to <= span.from) return undefined;
    const replaced = expand(template, span);
    if (replaced === undefined) return undefined;
    size += span.from - cursor;
    if (changes !== undefined)
      recordSubstitution(changes, text.slice(span.from, span.to), replaced, size);
    size += replaced.length;
    if (size > ruleCatalog.limits.output) return undefined;
    chunks.push(text.slice(cursor, span.from), replaced);
    cursor = span.to;
  }
  if (size + text.length - cursor > ruleCatalog.limits.output) return undefined;
  return chunks.join('') + text.slice(cursor);
}
function validOutput(field: RuleTextField, output: string): boolean {
  if (field === 'title') return Boolean(output.trim()) && isSingleLineText(output);
  if (field === 'description') return isValidTaskDescription(output);
  const normalized = normalizeCommentText(output);
  return normalized.type === 'ready' && normalized.text === output;
}
export function replacedText(
  hit: TextHit,
  template: string,
  changes?: Array<{ from: number; to: number }>,
): string | undefined {
  if (hit.field === 'recurrence' || hit.field === 'filePath') return undefined;
  const output = transform(hit.text, hit.spans, template, changes);
  if (output === undefined || !validOutput(hit.field, output)) return undefined;
  if (output === hit.text) return output;
  const second = transform(output, textSpans(hit.predicate, output), template);
  return second === output ? output : undefined;
}
