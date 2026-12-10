import { parseLinks } from '../../markdown/links';
import { sameTag, tagHasPrefix } from '../../markdown/tagSyntax';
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
import { changedSpan } from '../../rules/ruleText';
import { rulePredicates } from '../../rules/ruleValidation';
import type { RulePreview } from '../../rules/ruleWork';
import { durationMinutes, formatDurationMinutes } from '../../tasks';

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
  return c.op === 'subtree' ? tagHasPrefix(value, c.value) : sameTag(value, c.value);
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
function afterSpans(t: Token, intents: readonly RuleIntent[]): Span[] {
  const changes = intents.filter(
    (i) => i.field === t.field && (i.field !== 'comment' || i.commentId === t.comment),
  );
  const c = changes[0];
  if (c === undefined) return [];
  if (c.field === 'tags' && c.before.includes(t.value)) return [];
  if (c.field === 'title' || c.field === 'description' || c.field === 'comment') {
    if (changes.length === 1 && c.textSpans !== undefined) return [...c.textSpans];
    return [changedSpan(c.before ?? '', t.value)];
  }
  return [{ from: 0, to: t.value.length }];
}
function marked(el: HTMLElement, value: string, spans: Span[]): void {
  let at = 0;
  for (const { from, to } of spans.sort((a, b) => a.from - b.from)) {
    if (to <= at || to <= from) continue;
    if (from > at) el.appendText(value.slice(at, from));
    el.createEl('mark', { text: value.slice(Math.max(at, from), to) });
    at = to;
  }
  el.appendText(value.slice(at));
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
  const spans = (t: Token): Span[] =>
    after ? afterSpans(t, intents) : evidence.flatMap((e) => rangeFor(e, t, lane));
  for (const row of rows(f, depth)) {
    const line = el.createEl('code');
    line.appendText(row.indent + row.prefix);
    row.tokens.forEach((t, i) => {
      if (i > 0) line.appendText(' ');
      marked(line, t.value, spans(t));
    });
  }
  if (evidence.some((e) => e.field === 'filePath'))
    marked(el.createEl('code'), f.filePath, spans({ field: 'filePath', value: f.filePath }));
  if (after) for (const intent of intents) renderEffect(el, intent);
}
function renderEffect(el: HTMLElement, i: RuleIntent): void {
  if (i.field === 'running') el.createEl('mark', { text: i.after ? 'Start timer' : 'Stop timer' });
  if (i.after === null || (i.field === 'priority' && i.after === 'D'))
    el.createEl('mark', { text: `Clear ${i.field}` });
  if (i.field === 'tags')
    for (const tag of i.before.filter((v) => !i.after.includes(v)))
      el.createEl('mark', { text: `Remove ${tag}` });
}
export function renderRuleComparison(
  host: HTMLElement,
  rule: RuleDefinition,
  result: RulePreview,
): void {
  const conditions = rulePredicates(rule.when);
  const resolve = sampleLinkResolver(result.notes ?? []);
  for (const after of [false, true]) renderLane(host, { after, result, conditions, resolve });
  if (result.evaluation.matched !== true)
    host.createEl('p', { text: 'The sample does not satisfy this rule.' });
  else if (result.evaluation.intents.length === 0)
    host.createEl('p', { text: 'The sample needs no changes.' });
  for (const skip of result.evaluation.skipped) host.createEl('p', { text: skip.message });
  if (!result.stable) host.createEl('p', { text: 'A second pass would change this sample again.' });
}

function renderLane(host: HTMLElement, lane: Lane): void {
  const { after, result } = lane;
  const label = after ? 'After' : 'Before',
    el = host.createEl('section', { cls: 'abyss-rule-lane', attr: { 'aria-label': label } });
  el.createEl('h3', { text: label });
  for (const { fact, depth } of ordered(result.before)) {
    const sample = after ? result.after.find((f) => f.id === fact.id) : fact;
    if (sample !== undefined) renderTask(el, sample, depth, lane);
    else el.createEl('mark', { text: `Archive ${fact.title}` });
  }
}
