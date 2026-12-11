import { normalizeTag } from '../markdown/tagSyntax';
import { ruleCatalog, type RuleDefinition } from './ruleSchema';

export interface RuleFolder {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
}

export const RULES_FILENAME = 'rules.json';
export const LEGACY_RULES_FILENAME = 'automation.json';

export interface PendingRuleArchive {
  readonly sourceDigest?: string;
  readonly sourceLength?: number;
  readonly token: string;
  readonly source: string;
  readonly line: number;
  readonly destination: string;
}

export interface StoredRule {
  readonly definition: RuleDefinition;
  readonly enabled: boolean;
  readonly revision: number;
  readonly runCount: number;
  readonly pendingArchive?: PendingRuleArchive;
}

export interface RuleFile {
  readonly version: 1;
  readonly rules: readonly StoredRule[];
  readonly groups: readonly RuleFolder[];
}

export function emptyRuleFile(): RuleFile {
  return { version: 1, rules: [], groups: [] };
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const definitionKeys = new Set(['id', 'name', 'description', 'icon', 'groupId', 'when', 'then']);
const expressionKeys = new Set([
  'id',
  'kind',
  'op',
  'match',
  'children',
  'relation',
  'quantifier',
  'where',
  'field',
  'value',
  'mode',
  'source',
  'day',
  'offset',
  'target',
  'conditionId',
  'defaultFor',
]);

/** Revisions from chat contain only the known grammar. Preserve extensions of surviving nodes. */
export function copyRuleEdit(previous: RuleDefinition, incoming: RuleDefinition): RuleDefinition {
  const updated = copyRuleDraft(incoming);
  retainExtensions(previous, updated, definitionKeys);
  return updated;
}

function retainExtensions(previous: unknown, updated: unknown, owned: ReadonlySet<string>): void {
  if (Array.isArray(previous) && Array.isArray(updated)) {
    retainListExtensions(previous, updated);
    return;
  }
  if (
    !object(previous) ||
    !object(updated) ||
    previous['kind'] !== updated['kind'] ||
    previous['id'] !== updated['id']
  )
    return;
  for (const [key, value] of Object.entries(previous)) {
    if (owned.has(key)) {
      retainExtensions(value, updated[key], expressionKeys);
    } else if (!Object.prototype.hasOwnProperty.call(updated, key)) {
      Object.defineProperty(updated, key, {
        value,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
  }
}

function retainListExtensions(previous: unknown[], updated: unknown[]): void {
  const nodes = new Map(previous.filter(object).map((item) => [item['id'], item]));
  for (const item of updated.filter(object))
    retainExtensions(nodes.get(item['id']), item, expressionKeys);
}

function identified(value: unknown): value is Record<string, unknown> {
  return object(value) && string(value['id']);
}

function string(value: unknown): value is string {
  return typeof value === 'string';
}

function natural(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function optionalText(value: unknown): boolean {
  return value === undefined || string(value);
}

function named(value: unknown): value is Record<string, unknown> {
  return (
    object(value) &&
    string(value['id']) &&
    value['id'].length > 0 &&
    string(value['name']) &&
    optionalText(value['description'])
  );
}

function ruleFolder(value: unknown): value is RuleFolder & { icon?: string } {
  return named(value) && optionalText(value['icon']);
}

// Mutates only a freshly decoded definition. An explicit empty icon selects the default.
function decodeRuleIcon(definition: { icon?: string }, inherited?: string): void {
  if (definition.icon === '') delete definition.icon;
  else if (definition.icon === undefined && inherited !== undefined && inherited !== '')
    definition.icon = inherited;
}

function adoptGroupIcons(groups: Array<RuleFolder & { icon?: string }>, rules: StoredRule[]): void {
  const legacyIcons = new Map<string, string>();
  for (const group of groups) {
    if (group.icon === undefined) continue;
    legacyIcons.set(group.id, group.icon);
    delete group.icon;
  }
  for (const { definition } of rules)
    decodeRuleIcon(definition, legacyIcons.get(definition.groupId ?? ''));
}

function pendingArchive(value: unknown): value is PendingRuleArchive {
  return (
    object(value) &&
    string(value['token']) &&
    value['token'].length > 0 &&
    string(value['source']) &&
    natural(value['line']) &&
    optionalText(value['sourceDigest']) &&
    (value['sourceLength'] === undefined || natural(value['sourceLength'])) &&
    string(value['destination'])
  );
}

// Drafts may have empty values. Unknown grammar must survive a rollback to this plugin.
interface ConditionBudget {
  remaining: number;
}
function knownCondition(value: unknown, depth: number, budget: ConditionBudget): boolean {
  if (!identified(value) || depth > ruleCatalog.limits.depth || budget.remaining === 0)
    return false;
  budget.remaining--;
  switch (value['kind']) {
    case 'group':
      return (
        ruleCatalog.matches.some((match) => match === value['match']) &&
        Array.isArray(value['children']) &&
        value['children'].every((child) => knownCondition(child, depth + 1, budget))
      );
    case 'related':
      return validRelated(value, depth, budget);
    case 'predicate':
      return knownPredicate(value);
    default:
      return false;
  }
}

function validRelated(
  node: Record<string, unknown>,
  depth: number,
  budget: ConditionBudget,
): boolean {
  return (
    ruleCatalog.relations.some((relation) => relation === node['relation']) &&
    ruleCatalog.quantifiers.some((q) => q === node['quantifier']) &&
    (node['where'] === undefined || knownCondition(node['where'], depth + 1, budget))
  );
}

function dateShape(value: unknown): boolean {
  if (!object(value) || (value['offset'] !== undefined && !Number.isFinite(value['offset'])))
    return false;
  switch (value['source']) {
    case 'fixed':
      return string(value['day']);
    case 'today':
    case 'latestBlockerDue':
      return true;
    case 'task':
    case 'parent':
      return ruleCatalog.dates.some((field) => field === value['field']);
    default:
      return false;
  }
}

// Decode only grammar-owned tag values on the fresh JSON copy. Keep incomplete drafts editable.
function decodeTag(node: Record<string, unknown>): boolean {
  const value = node['value'];
  if (!string(value)) return false;
  node['value'] = normalizeTag(value) ?? value;
  return true;
}

function predicateValue(node: Record<string, unknown>): boolean {
  const field = node['field'],
    op = node['op'],
    value = node['value'];
  if (op === 'present' || op === 'empty') return value === undefined;
  if (field === 'running') return typeof value === 'boolean';
  if (field === 'tags') return decodeTag(node);
  if (op === 'withinNext' || ['duration', 'commentCount', 'childCount'].some((k) => k === field))
    return Number.isFinite(value);
  if (ruleCatalog.dates.some((k) => k === field)) return dateShape(value);
  return string(value);
}

function knownPredicate(node: Record<string, unknown>): boolean {
  return (
    Object.entries(ruleCatalog.fields).some(
      ([field, ops]) => field === node['field'] && ops.some((op) => op === node['op']),
    ) && predicateValue(node)
  );
}

type PayloadCheck = (item: Record<string, unknown>) => boolean;
const textValue: PayloadCheck = (item) => string(item['value']);
const emptyPayload: PayloadCheck = () => true;
function statusValue(value: unknown): boolean {
  return (
    string(value) ||
    (object(value) && ruleCatalog.categories.some((v) => v === value['defaultFor']))
  );
}
const actionShape = {
  setDate: (item) =>
    ruleCatalog.actions.setDate.fields.some((v) => v === item['field']) &&
    ruleCatalog.writeModes.some((v) => v === item['mode']) &&
    dateShape(item['source']),
  setStatus: (item) =>
    ruleCatalog.actions.setStatus.targets.some((v) => v === item['target']) &&
    statusValue(item['value']),
  setText: (item) =>
    ruleCatalog.actions.setText.fields.some((v) => v === item['field']) && textValue(item),
  replace: (item) => string(item['conditionId']) && textValue(item),
  clear: (item) => ruleCatalog.actions.clear.fields.some((v) => v === item['field']),
  setDuration: (item) => Number.isFinite(item['value']),
  setPriority: textValue,
  setTime: textValue,
  addTag: decodeTag,
  removeTag: decodeTag,
  copyParentTags: emptyPayload,
  startTimer: emptyPayload,
  stopTimer: emptyPayload,
  archive: emptyPayload,
} satisfies Record<keyof typeof ruleCatalog.actions, PayloadCheck>;

function knownAction(item: unknown): boolean {
  return (
    identified(item) &&
    Object.entries(actionShape).some(([kind, check]) => kind === item['kind'] && check(item))
  );
}

function knownDefinition(definition: unknown): definition is RuleDefinition {
  if (
    !named(definition) ||
    !optionalText(definition['groupId']) ||
    !optionalText(definition['icon'])
  )
    return false;
  return (
    object(definition['when']) &&
    definition['when']['kind'] === 'group' &&
    knownCondition(definition['when'], 1, { remaining: ruleCatalog.limits.nodes }) &&
    Array.isArray(definition['then']) &&
    definition['then'].length <= ruleCatalog.limits.actions &&
    definition['then'].every(knownAction)
  );
}

// Validate the JSON representation that will actually be read on next startup.
export function copyRuleDraft(input: RuleDefinition): RuleDefinition {
  const draft: unknown = JSON.parse(JSON.stringify(input));
  if (!knownDefinition(draft))
    throw Error('This draft exceeds a rule limit or contains an unsupported field value.');
  decodeRuleIcon(draft);
  return draft;
}

function storedRule(value: unknown): value is StoredRule {
  return (
    object(value) &&
    typeof value['enabled'] === 'boolean' &&
    natural(value['revision']) &&
    natural(value['runCount']) &&
    (value['pendingArchive'] === undefined || pendingArchive(value['pendingArchive'])) &&
    knownDefinition(value['definition'])
  );
}

function uniqueEntries<T>(
  value: unknown,
  valid: (entry: unknown) => entry is T,
  id: (entry: T) => string,
): value is T[] {
  return Array.isArray(value) && value.every(valid) && new Set(value.map(id)).size === value.length;
}

export function readRuleFile(bytes: string | null, filename = RULES_FILENAME): RuleFile {
  if (bytes === null) return emptyRuleFile();
  let value: unknown;
  try {
    value = JSON.parse(bytes);
  } catch {
    throw Error(`Could not read ${filename}. Check the JSON syntax and retry.`);
  }
  if (!object(value) || value['version'] !== 1) throw Error(`Unsupported ${filename} version.`);
  const rules: unknown = value['rules'],
    groups: unknown = value['groups'];
  if (
    !uniqueEntries(rules, storedRule, (rule) => rule.definition.id) ||
    !uniqueEntries(groups, ruleFolder, (group) => group.id)
  ) {
    throw Error(`Could not read rules or groups in ${filename}.`);
  }
  adoptGroupIcons(groups, rules);
  return { ...value, version: 1, rules, groups };
}
