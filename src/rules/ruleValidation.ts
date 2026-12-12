import { normalizeTag } from '../markdown/tagSyntax';
import { isSingleLineText, isValidTaskDescription } from '../tasks/domain/taskTextValidation';
import { localDate, localTime } from '../tasks/domain/valueObjects';
import {
  ruleCatalog as c,
  type RuleCondition,
  type RuleDefinition,
  type RuleField,
  type RuleIssue,
  type RuleStatusCatalog,
} from './ruleSchema';

import { inspectRulePattern, validReplacement, type CaptureShape } from './rulePattern';

type Input = Record<string, unknown>;
function record(x: unknown): x is Input {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}
function member(list: readonly unknown[], x: unknown): boolean {
  return list.includes(x);
}
function own<T extends object>(o: T, key: unknown): key is keyof T {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(o, key);
}
function str(x: unknown, limit: number = c.limits.text): x is string {
  return typeof x === 'string' && x.length <= limit;
}
function bounded(x: unknown, low: number, high: number): x is number {
  return typeof x === 'number' && Number.isSafeInteger(x) && x >= low && x <= high;
}
function day(x: unknown): boolean {
  try {
    return str(x) && Boolean(localDate(x));
  } catch {
    return false;
  }
}
function time(x: unknown): boolean {
  try {
    return str(x) && Boolean(localTime(x));
  } catch {
    return false;
  }
}
function tag(x: unknown): boolean {
  return str(x) && str(normalizeTag(x));
}
function symbol(x: unknown, statuses?: RuleStatusCatalog): boolean {
  return (
    str(x, 2) &&
    [...x].length === 1 &&
    isSingleLineText(x) &&
    (statuses === undefined || statuses.some((s) => s.symbol === x))
  );
}
function dateSource(x: unknown, relativeOnly: boolean): boolean {
  if (!record(x)) return false;
  if (x['offset'] !== undefined && !bounded(x['offset'], -c.limits.offset, c.limits.offset))
    return false;
  switch (x['source']) {
    case 'fixed':
      return day(x['day']);
    case 'today':
      return true;
    case 'task':
    case 'parent':
      return !relativeOnly && member(c.dates, x['field']);
    case 'latestBlockerDue':
      return !relativeOnly;
    default:
      return false;
  }
}
function regex(x: unknown): boolean {
  if (!str(x, c.limits.pattern) || x.length === 0) return false;
  try {
    return Boolean(new RegExp(x, 'u'));
  } catch {
    return false;
  }
}
const options: Partial<Record<RuleField, readonly unknown[]>> = {
  category: c.categories,
  kind: c.kinds,
  priority: c.priorities,
  onCompletion: c.onCompletion,
  blocking: c.blocking,
  running: [false, true],
};
function valueFor(field: RuleField, op: string, x: unknown, statuses?: RuleStatusCatalog): boolean {
  if (op === 'present' || op === 'empty') return x === undefined;
  if (op === 'regex') return regex(x);
  if (op === 'withinNext') return bounded(x, 0, c.limits.offset);
  if (member(c.dates, field)) return dateSource(x, true);
  const choices = options[field];
  if (choices !== undefined) return member(choices, x);
  return (fieldValues[field] ?? nonempty)(x, statuses);
}
function nonempty(x: unknown): boolean {
  return str(x) && x.length > 0;
}
const fieldValues: Partial<
  Record<RuleField, (x: unknown, statuses?: RuleStatusCatalog) => boolean>
> = {
  status: symbol,
  time,
  tags: tag,
  duration: (x) => bounded(x, 1, Number.MAX_SAFE_INTEGER),
  childCount: (x) => bounded(x, 0, Number.MAX_SAFE_INTEGER),
  commentCount: (x) => bounded(x, 0, Number.MAX_SAFE_INTEGER),
  linkedNote: (x) =>
    str(x) &&
    x.length > 0 &&
    x
      .split('/')
      .filter(Boolean)
      .every((part) => part !== '.' && part !== '..') &&
    !x.startsWith('/'),
};
interface Validation {
  readonly issues: RuleIssue[];
  readonly ids: Set<string>;
  readonly captures: Map<string, CaptureShape>;
  readonly statuses: RuleStatusCatalog | undefined;
}
function issue(ctx: Validation, path: string, message: string): void {
  ctx.issues.push({ path, message });
}
function validId(id: unknown): id is string {
  return str(id, 128) && id.trim().length > 0;
}
function node(input: unknown, path: string, ctx: Validation): input is Input {
  if (!record(input)) {
    issue(ctx, path, 'Choose a condition or action.');
    return false;
  }
  const id = input['id'];
  if (!validId(id) || ctx.ids.has(id)) {
    issue(ctx, path, 'Give each condition and action a unique ID.');
    return false;
  }
  ctx.ids.add(id);
  return true;
}
function comparisonError(field: RuleField, op: string): string {
  if (op === 'regex') return 'Enter a valid regular expression.';
  if (field === 'status') return 'Choose a configured status. The selected symbol is unavailable.';
  return 'Enter a valid comparison value.';
}
function predicate(input: Input, path: string, ctx: Validation, positive: boolean): void {
  const field = input['field'],
    op = input['op'];
  if (!own(c.fields, field) || !str(op) || !member(c.fields[field], op)) {
    issue(ctx, path, 'Choose an operator supported by this field.');
    return;
  }
  if (!valueFor(field, op, input['value'], ctx.statuses)) {
    issue(ctx, path, comparisonError(field, op));
    return;
  }
  if (
    positive &&
    member(c.actions.replace.fields, field) &&
    member(['equals', 'contains', 'regex'], op)
  )
    ctx.captures.set(
      String(input['id']),
      op === 'regex'
        ? inspectRulePattern(String(input['value']))
        : { consumes: true, count: 0, names: new Set() },
    );
}
function group(input: Input, path: string, ctx: Validation, state: Walk): void {
  const children: unknown = input['children'];
  if (
    !member(c.matches, input['match']) ||
    !Array.isArray(children) ||
    !bounded(children.length, 1, c.limits.nodes)
  ) {
    issue(ctx, path, 'Choose a match mode and add a condition.');
    return;
  }
  for (const [index, child] of children.entries()) {
    if (ctx.ids.size >= c.limits.nodes) {
      issue(ctx, path, 'This rule has too many conditions.');
      break;
    }
    condition(child, `${path}.children[${index}]`, ctx, state);
  }
}
interface Walk {
  depth: number;
  positive: boolean;
}
function relation(input: Input, path: string, ctx: Validation, state: Walk): void {
  if (!member(c.relations, input['relation']) || !member(c.quantifiers, input['quantifier']))
    issue(ctx, path, 'Choose a supported relation and quantifier.');
  if (input['where'] !== undefined)
    condition(input['where'], `${path}.where`, ctx, {
      ...state,
      positive: state.positive && input['quantifier'] !== 'none',
    });
}
function condition(input: unknown, path: string, ctx: Validation, state: Walk): void {
  if (state.depth > c.limits.depth) {
    issue(ctx, path, 'Reduce the nesting depth.');
    return;
  }
  if (ctx.ids.size >= c.limits.nodes) {
    issue(ctx, path, 'This rule has too many conditions.');
    return;
  }
  if (!node(input, path, ctx)) return;
  const next = { ...state, depth: state.depth + 1 };
  switch (input['kind']) {
    case 'group':
      group(input, path, ctx, { ...next, positive: state.positive && input['match'] !== 'none' });
      return;
    case 'related':
      relation(input, path, ctx, next);
      return;
    case 'predicate':
      predicate(input, path, ctx, state.positive);
      return;
    default:
      issue(ctx, path, 'Choose a supported condition.');
  }
}
function targetStatus(x: unknown, statuses?: RuleStatusCatalog): boolean {
  if (!record(x)) return symbol(x, statuses);
  return (
    member(c.categories, x['defaultFor']) &&
    (statuses === undefined ||
      statuses.some((s) => s.defaultForType === true && s.type === x['defaultFor']))
  );
}
function textOutput(field: unknown, value: unknown): boolean {
  if (!str(value) || value.trim().length === 0) return false;
  return field === 'title' ? isSingleLineText(value) : isValidTaskDescription(value);
}
type ActionCheck = (a: Input, ctx: Validation) => boolean;
const checks: Partial<Record<keyof typeof c.actions, ActionCheck>> = {
  setPriority: (a) => member(c.priorities, a['value']),
  setTime: (a) => time(a['value']),
  setDuration: (a) => bounded(a['value'], 1, Number.MAX_SAFE_INTEGER),
  setDate: (a) => member(c.writeModes, a['mode']) && dateSource(a['source'], false),
  addTag: (a) => tag(a['value']),
  removeTag: (a) => tag(a['value']),
  setStatus: (a, ctx) =>
    member(c.actions.setStatus.targets, a['target']) && targetStatus(a['value'], ctx.statuses),
  setText: (a) => textOutput(a['field'], a['value']),
};
function replacementIssue(input: Input, ctx: Validation): string | undefined {
  const id = input['conditionId'],
    value = input['value'];
  const capture = typeof id === 'string' ? ctx.captures.get(id) : undefined;
  if (capture === undefined)
    return 'Choose a title, description or comment under “Find in” and enter the text or pattern to match.';
  if (!capture.consumes) return 'Use a search pattern that always matches at least one character.';
  if (!str(value)) return `Use at most ${String(c.limits.text)} characters in the replacement.`;
  if (!validReplacement(capture, value))
    return 'Use only capture groups defined in the search pattern for replacement references such as $1 or $<name>.';
  return undefined;
}
function actionValueIssue(
  kind: keyof typeof c.actions,
  input: Input,
  ctx: Validation,
): string | undefined {
  if (kind === 'replace') return replacementIssue(input, ctx);
  const check = checks[kind];
  if (check === undefined || check(input, ctx)) return undefined;
  if (kind === 'setText' && input['field'] === 'title')
    return 'Enter a nonempty title on a single line.';
  return actionError(kind);
}
function action(input: unknown, path: string, ctx: Validation): void {
  if (!node(input, path, ctx)) return;
  const kind = input['kind'];
  if (!own(c.actions, kind)) {
    issue(ctx, path, 'Choose a supported action.');
    return;
  }
  if (kind !== 'setStatus' && input['target'] !== undefined) {
    issue(ctx, path, 'This action operates on its own target.');
    return;
  }
  if (
    member(['clear', 'setText', 'setDate'], kind) &&
    !member(c.actions[kind].fields, input['field'])
  ) {
    issue(ctx, path, 'Choose a writable field.');
    return;
  }
  const message = actionValueIssue(kind, input, ctx);
  if (message !== undefined) issue(ctx, path, message);
}
function actionError(kind: keyof typeof c.actions): string {
  if (kind === 'addTag' || kind === 'removeTag')
    return 'Provide a tag such as #review in the value field.';
  if (kind === 'setStatus') return 'Choose a configured status and target.';
  return 'Choose a valid action value, date source or write mode.';
}
function metadata(input: Input, ctx: Validation): void {
  if (!validId(input['id'])) issue(ctx, 'id', 'Provide a rule ID.');
  if (!str(input['name'], 256) || input['name'].trim().length === 0)
    issue(ctx, 'name', 'Name this rule.');
  if (input['description'] !== undefined && !str(input['description']))
    issue(ctx, 'description', 'Shorten the description.');
  if (input['icon'] !== undefined && typeof input['icon'] !== 'string')
    issue(ctx, 'icon', 'Choose a rule icon.');
  if (input['groupId'] !== undefined && !validId(input['groupId']))
    issue(ctx, 'groupId', 'Choose a valid group.');
}
export function validateRule(input: unknown, statuses?: RuleStatusCatalog): RuleIssue[] {
  const ctx: Validation = { issues: [], ids: new Set(), captures: new Map(), statuses };
  if (!record(input)) return [{ path: 'rule', message: 'Expected a rule object.' }];
  metadata(input, ctx);
  if (!record(input['when']) || input['when']['kind'] !== 'group')
    issue(ctx, 'when', 'Start When with a condition group.');
  else condition(input['when'], 'when', ctx, { depth: 1, positive: true });
  const actions: unknown = input['then'];
  if (!Array.isArray(actions) || !bounded(actions.length, 1, c.limits.actions))
    issue(ctx, 'then', 'Add between one and 32 actions.');
  else for (const [i, a] of actions.entries()) action(a, `then[${i}]`, ctx);
  return ctx.issues;
}
export function isRuleDefinition(
  input: unknown,
  statuses?: RuleStatusCatalog,
): input is RuleDefinition {
  return validateRule(input, statuses).length === 0;
}
export function rulePredicates(
  condition: RuleCondition,
): Array<Extract<RuleCondition, { kind: 'predicate' }>> {
  if (condition.kind === 'predicate') return [condition];
  if (condition.kind === 'group') return condition.children.flatMap(rulePredicates);
  return condition.where !== undefined ? rulePredicates(condition.where) : [];
}
function requiresWorker(node: RuleCondition, inRelation: boolean): boolean {
  if (node.kind === 'predicate') return node.op === 'regex';
  if (node.kind === 'group')
    return node.children.some((child) => requiresWorker(child, inRelation));
  return inRelation || (node.where !== undefined && requiresWorker(node.where, true));
}
export function ruleRequiresWorker(rule: RuleDefinition): boolean {
  return requiresWorker(rule.when, false);
}
export function ruleUsesToday(rule: RuleDefinition): boolean {
  return (
    rule.then.some((a) => a.kind === 'setDate' && a.source.source === 'today') ||
    rulePredicates(rule.when).some(
      (p) => p.op === 'withinNext' || (typeof p.value === 'object' && p.value.source === 'today'),
    )
  );
}
