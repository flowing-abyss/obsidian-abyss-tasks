import { uiText } from '../../languages/messages';
import { parseLinks } from '../../markdown/links';
import { prefixedTag, sameTag, tagHasPrefix } from '../../markdown/tagSyntax';
import { PRIORITY_LEVELS } from '../../priority';
import type { RuleFact } from '../../rules/ruleFacts';
import { localLinkTarget, sampleLinkResolver } from '../../rules/ruleLinks';
import type {
  RuleDefinition,
  RuleEvidence,
  RuleField,
  RuleIntent,
  RulePredicate,
} from '../../rules/ruleSchema';
import { rulePredicates } from '../../rules/ruleValidation';
import type { RulePreview } from '../../rules/ruleWork';
import { durationMinutes, formatDurationMinutes } from '../../tasks';
import { labelWithElement } from '../../ui/guardedDomWrites';
import { taskTextDifferences } from '../../ui/taskTextDifference';

interface Token {
  field: RuleField;
  value: string;
  comment?: string;
}
interface Row {
  indent: string;
  prefix: string;
  tokens: Token[];
}
interface Span {
  from: number;
  to: number;
}
const markers = {
  created: '➕',
  start: '🛫',
  scheduled: '⏳',
  due: '📅',
  cancelled: '❌',
  completion: '✅',
  time: '⏰',
  recurrence: '🔁',
} as const;
function tokens(f: RuleFact): Token[] {
  const parts: Token[] = [
    { field: 'status', value: `[${f.status}]` },
    { field: 'title', value: f.title },
    ...f.tags.map((value) => ({ field: 'tags' as const, value })),
  ];
  const priority = PRIORITY_LEVELS.find((p) => p.value === f.priority)?.emoji;
  if (priority !== undefined && priority.length > 0)
    parts.push({ field: 'priority', value: priority });
  if (f.duration !== undefined)
    parts.push({
      field: 'duration',
      value: `⏱️ ${formatDurationMinutes(durationMinutes(f.duration))}`,
    });
  for (const field of Object.keys(markers) as Array<keyof typeof markers>) {
    const value = f[field];
    if (value !== undefined) parts.push({ field, value: `${markers[field]} ${value}` });
  }
  if (f.dependencyId !== undefined)
    parts.push({ field: 'blocking', value: `🆔 ${f.dependencyId}` });
  if (f.dependsOn.length > 0)
    parts.push({ field: 'blocking', value: `⛔ ${f.dependsOn.join(',')}` });
  if (f.onCompletion === 'delete') parts.push({ field: 'onCompletion', value: '🏁 delete' });
  return parts;
}
function rows(f: RuleFact, depth: number): Row[] {
  const indent = '  '.repeat(depth);
  const output: Row[] = [{ indent, prefix: '- ', tokens: tokens(f) }];
  if (f.description !== undefined)
    output.push({
      indent: `${indent}  `,
      prefix: '- > ',
      tokens: [{ field: 'description', value: f.description }],
    });
  for (const c of f.comments)
    output.push({
      indent: `${indent}  `,
      prefix: '- 2026-07-14: ',
      tokens: [{ field: 'comment', comment: c.id, value: c.text }],
    });
  return output;
}
function relatedField(field: RuleField, t: Token): boolean {
  return field === t.field || (field === 'category' && t.field === 'status');
}
function selectedTag(c: RulePredicate | undefined, value: string): boolean {
  if (c?.field !== 'tags' || c.op === 'lacks') return false;
  const tag = prefixedTag(c.value);
  return c.op === 'subtree' ? tagHasPrefix(value, tag) : sameTag(value, tag);
}
function linkRanges(e: RuleEvidence, t: Token, lane: Lane): Span[] {
  const condition = lane.conditions.find((c) => c.id === e.conditionId);
  if (condition?.field !== 'linkedNote') return [];
  const folder = `${condition.value.replace(/\/$/u, '')}/`;
  return parseLinks(t.value)
    .filter((link) => {
      const target = localLinkTarget(link);
      return target !== undefined && lane.resolve(target)?.startsWith(folder) === true;
    })
    .map((link) => ({ from: link.index, to: link.index + link.raw.length }));
}
function rangeFor(e: RuleEvidence, t: Token, lane: Lane): Span[] {
  if (e.field === 'linkedNote' && ['title', 'description', 'comment'].includes(t.field))
    return linkRanges(e, t, lane);
  if (e.commentId !== t.comment || !relatedField(e.field, t)) return [];
  if (
    t.field === 'tags' &&
    !selectedTag(
      lane.conditions.find((c) => c.id === e.conditionId),
      t.value,
    )
  )
    return [];
  const offset = t.field === 'recurrence' ? '🔁 '.length : 0;
  return [
    {
      from: e.from === undefined ? 0 : e.from + offset,
      to: e.to === undefined ? t.value.length : e.to + offset,
    },
  ];
}
interface TextEdits {
  before: Span[];
  after: Span[];
}
function textEdits(before: string, after: string, intent?: RuleIntent): TextEdits {
  const edits: TextEdits = { before: [], after: [] };
  const parts = intent?.textSpans ?? [
    { beforeFrom: 0, beforeTo: before.length, afterFrom: 0, afterTo: after.length },
  ];
  for (const part of parts) {
    const old = before.slice(part.beforeFrom, part.beforeTo),
      next = after.slice(part.afterFrom, part.afterTo);
    let shift = 0;
    for (const change of taskTextDifferences(old, next)) {
      const from = part.beforeFrom + change.start + shift;
      if (change.removed.length > 0) edits.before.push({ from, to: from + change.removed.length });
      if (change.end > change.start)
        edits.after.push({ from: part.afterFrom + change.start, to: part.afterFrom + change.end });
      shift += change.removed.length - (change.end - change.start);
    }
  }
  return edits;
}
interface TaskLane {
  lane: Lane;
  other: Token[];
  evidence: RuleEvidence[];
  intents: RuleIntent[];
}
function changes(token: Token, view: TaskLane): Span[] {
  const peers = view.other.filter((t) => t.field === token.field && t.comment === token.comment);
  if (peers.some((t) => t.value === token.value)) return [];
  const peer = peers[0];
  if (peer === undefined || !['title', 'description', 'comment'].includes(token.field))
    return [{ from: 0, to: token.value.length }];
  const relevant = view.intents.filter(
    (i) => i.field === token.field && (i.field !== 'comment' || i.commentId === token.comment),
  );
  const substitution = relevant.length === 1 ? relevant[0] : undefined;
  if (view.lane.after) return textEdits(peer.value, token.value, substitution).after;
  return textEdits(token.value, peer.value, substitution).before;
}
interface Boundary {
  offset: number;
  matched: number;
  changed: number;
}
function boundaries(spans: Span[], channel: 'matched' | 'changed'): Boundary[] {
  return spans
    .filter((s) => s.from < s.to)
    .flatMap(({ from, to }) => [
      { offset: from, matched: 0, changed: 0, [channel]: 1 },
      { offset: to, matched: 0, changed: 0, [channel]: -1 },
    ]);
}
function renderToken(el: HTMLElement, token: Token, view: TaskLane): void {
  const matched = view.lane.after
    ? []
    : view.evidence.flatMap((e) => rangeFor(e, token, view.lane));
  const events = [
    ...boundaries(matched, 'matched'),
    ...boundaries(changes(token, view), 'changed'),
  ].sort((a, b) => a.offset - b.offset);
  const delta = view.lane.after ? 'ins' : 'del';
  let hits = 0,
    edits = 0,
    start = 0;
  for (const point of events) {
    if (point.offset > start) {
      const text = token.value.slice(start, point.offset);
      if (edits > 0) el.createEl(delta, { text, cls: 'abyss-text-difference' });
      else if (hits > 0) el.createEl('mark', { text });
      else el.appendText(text);
    }
    hits += point.matched;
    edits += point.changed;
    start = point.offset;
  }
  el.appendText(token.value.slice(start));
}
function ordered(facts: readonly RuleFact[]): Array<{ fact: RuleFact; depth: number }> {
  const result: Array<{ fact: RuleFact; depth: number }> = [];
  function append(fact: RuleFact, depth: number): void {
    result.push({ fact, depth });
    for (const child of facts.filter((f) => f.parentId === fact.id)) append(child, depth + 1);
  }
  for (const f of facts.filter((f) => f.parentId === undefined)) append(f, 0);
  return result;
}
interface Lane {
  after: boolean;
  result: RulePreview;
  conditions: RulePredicate[];
  resolve: ReturnType<typeof sampleLinkResolver>;
}
function renderTask(el: HTMLElement, f: RuleFact, depth: number, lane: Lane): void {
  const { after, result } = lane;
  const evidence = result.evaluation.evidence.filter((e) => e.targetId === f.id);
  const intents = result.evaluation.intents.filter((i) => i.targetId === f.id);
  const otherFact = (after ? result.before : result.after).find((other) => other.id === f.id);
  const other = otherFact === undefined ? [] : rows(otherFact, 0).flatMap((row) => row.tokens);
  const view = { lane, evidence, intents, other };
  for (const row of rows(f, depth)) {
    const line = el.createEl('code');
    line.appendText(row.indent + row.prefix);
    row.tokens.forEach((t, i) => {
      if (i > 0) line.appendText(' ');
      renderToken(line, t, view);
    });
  }
  if (evidence.some((e) => e.field === 'filePath')) {
    const path: Token = { field: 'filePath', value: f.filePath };
    renderToken(el.createEl('code'), path, { ...view, other: [path] });
  }
  if (otherFact !== undefined && otherFact.running !== f.running) {
    const timer: Token = {
      field: 'running',
      value: f.running ? uiText('timerRunning') : uiText('timerStopped'),
    };
    renderToken(el.createEl('code'), timer, view);
  }
}
export function renderRuleComparison(
  host: HTMLElement,
  rule: RuleDefinition,
  result: RulePreview,
): void {
  const conditions = rulePredicates(rule.when);
  const resolve = sampleLinkResolver(result.notes ?? []);
  const view = { result, conditions, resolve };
  renderLane(host, { ...view, after: false }, uiText('before'));
  renderLane(
    host,
    { ...view, after: true },
    result.firstPassOnly === true ? uiText('afterOnePass') : uiText('after'),
  );
  if (result.evaluation.matched !== true)
    host.createEl('p', { text: uiText('theSampleDoesNotSatisfyThisRule') });
  else if (result.evaluation.intents.length === 0)
    host.createEl('p', { text: uiText('theSampleNeedsNoChanges') });
  for (const skip of result.evaluation.skipped) host.createEl('p', { text: skip.message });
  if (!result.stable) host.createEl('p', { text: uiText('theRuleDidNotReachAStable') });
}

function renderLane(host: HTMLElement, lane: Lane, label: string): void {
  const { after, result } = lane;
  const el = host.createEl('section', {
    cls: 'abyss-rule-lane',
    attr: { 'data-side': after ? 'after' : 'before' },
  });
  const heading = el.createEl('h3', { text: label });
  labelWithElement(el, heading);
  for (const { fact, depth } of ordered(result.before)) {
    const sample = after ? result.after.find((f) => f.id === fact.id) : fact;
    if (sample !== undefined) renderTask(el, sample, depth, lane);
    else if (result.evaluation.intents.some((i) => i.field === 'archive' && i.targetId === fact.id))
      el.createEl('p', { text: uiText('archivedValue', { title: fact.title }) });
  }
}
