import { setIcon } from 'obsidian';
import { uiFragment, uiText, type UiKey } from '../../languages/messages';
import { normalizeTag } from '../../markdown/tagSyntax';
import { ruleCatalog, type RuleDateSource, type RuleStatusCatalog } from '../../rules/ruleSchema';
import { TYPE_LABELS } from '../../status/statusConstants';
import { nameRuleControl, type Choice, type RuleChoicePicker } from './ruleChoicePicker';

const names: Record<string, UiKey> = {
  recurrence: 'recurrence',
  status: 'status',
  priority: 'priority',
  tags: 'tags',
  start: 'start',
  scheduled: 'scheduled',
  due: 'due',
  created: 'created',
  completion: 'completion',
  cancelled: 'cancelled',
  done: 'done',
  time: 'time',
  duration: 'duration',
  blocked: 'blocked',
  unresolved: 'unresolved',
  keep: 'keep',
  delete: 'delete',
  root: 'root',
  subtask: 'subtask',
  all: 'all',
  any: 'any',
  none: 'none',
  true: 'true',
  false: 'false',
  title: 'title',
  category: 'statusType',
  description: 'description',
  comment: 'comment',
  filePath: 'sourcePath',
  onCompletion: 'onCompletion',
  childCount: 'subtaskCount',
  commentCount: 'commentCount',
  linkedNote: 'linkedNote',
  kind: 'taskKind',
  blocking: 'dependencyState',
  running: 'timerRunning',
  addTag: 'addTag',
  removeTag: 'removeTag',
  copyParentTags: 'inheritParentTags',
  setDate: 'setDateLabel',
  clear: 'clearField',
  setPriority: 'setPriority',
  setStatus: 'setStatus',
  setTime: 'setTime',
  setDuration: 'setDuration',
  setText: 'setText',
  replace: 'replaceMatchedText',
  startTimer: 'startTimer',
  stopTimer: 'stopTimer',
  archive: 'archiveRootTask',
  self: 'thisTask',
  descendants: 'allDescendants',
  children: 'directSubtasks',
  parent: 'parent',
  ancestors: 'ancestors',
  blockers: 'blockers',
  dependents: 'dependents',
  latestBlockerDue: 'latestActiveBlockerDue',
  task: 'thisTask',
  fixed: 'fixedDate',
  today: 'today',
  set: 'setTo',
  fill: 'fillIfEmpty',
  todo: 'toDo',
  'in-progress': 'inProgress',
};
const operators: Record<string, UiKey> = {
  notEquals: 'isNot',
  equals: 'is',
  contains: 'contains',
  regex: 'matchesRegex',
  present: 'isPresent',
  empty: 'isEmpty',
  subtree: 'includesTagOrSubtag',
  lacks: 'hasNoTag',
  has: 'hasTag',
  underFolder: 'isInFolder',
  less: 'isLessThan',
  greater: 'isGreaterThan',
  before: 'isBefore',
  on: 'isOn',
  after: 'isAfter',
  withinNext: 'isWithinTheNextDays',
};
export function ruleLabel(value: string): string {
  const op = operators[value];
  if (op !== undefined) return uiFragment(op);
  const key = names[value];
  return key === undefined ? value.charAt(0).toUpperCase() + value.slice(1) : uiText(key);
}
export function choices<V extends string>(values: readonly V[]): Array<Choice<V>> {
  return values.map((value) => ({ value, label: ruleLabel(value) }));
}
export function statuses(values: RuleStatusCatalog): Choice[] {
  return values.map((s) => ({
    value: s.symbol,
    label: `${s.name} [${s.symbol}]`,
    section: TYPE_LABELS[s.type],
  }));
}
export function input(
  host: HTMLElement,
  label: string,
  spec: {
    type?: string;
    placeholder?: string;
    multiline?: boolean;
    value: string;
    tag?: boolean;
    change: (v: string) => void;
  },
): HTMLInputElement | HTMLTextAreaElement {
  const placeholder = spec.placeholder ?? label;
  const field =
    spec.multiline === true
      ? host.createEl('textarea', { cls: 'abyss-rule-text', attr: { placeholder, rows: '1' } })
      : host.createEl('input', { attr: { placeholder, type: spec.type ?? 'text' } });
  nameRuleControl(field, label, host);
  field.value = spec.value;
  const value = (): string =>
    spec.tag === true ? (normalizeTag(field.value) ?? field.value) : field.value;
  field.addEventListener('input', () => {
    spec.change(value());
  });
  if (spec.tag === true)
    field.addEventListener('blur', () => {
      field.value = value();
    });
  return field;
}
export function icon(
  host: HTMLElement,
  label: string,
  spec: { icon: string; click: () => void; disabled?: boolean; cls?: string },
): HTMLButtonElement {
  const button = host.createEl('button', {
    cls: spec.cls ?? 'clickable-icon',
    attr: { type: 'button', 'aria-label': label },
  });
  setIcon(button, spec.icon);
  button.disabled = spec.disabled === true;
  button.addEventListener('click', spec.click);
  return button;
}
export function addButton(
  host: HTMLElement,
  label: string,
  unavailable?: string,
): HTMLButtonElement {
  const button = host.createEl('button', {
    cls: 'abyss-rule-add clickable-icon',
    attr: { type: 'button', 'data-rule-control': label },
  });
  setIcon(button.createSpan(), 'plus');
  button.createSpan({ text: label });
  if (unavailable !== undefined) {
    button.disabled = true;
    button.title = unavailable;
    button.setAttribute('aria-description', unavailable);
  }
  return button;
}
export function dateSource(
  host: HTMLElement,
  initial: RuleDateSource,
  options: {
    picker: RuleChoicePicker;
    reference: boolean;
    change: (s: RuleDateSource, structure: boolean) => void;
  },
): void {
  let source = initial;
  function edit(next: RuleDateSource, structure = false): void {
    source = next;
    options.change(next, structure);
  }
  const sources = options.reference ? (['today', 'fixed'] as const) : ruleCatalog.dateSources;
  options.picker.select(host, uiText('dateSource'), {
    value: source.source,
    options: choices(sources),
    change: (kind) => {
      if (kind === source.source) return;
      if (kind === 'fixed') {
        edit({ source: kind, day: '', offset: source.offset ?? 0 }, true);
        return;
      }
      if (kind === 'parent' || kind === 'task') {
        const field = source.source === 'parent' || source.source === 'task' ? source.field : 'due';
        edit({ source: kind, field, offset: source.offset ?? 0 }, true);
        return;
      }
      edit({ source: kind, offset: source.offset ?? 0 }, true);
    },
  });
  if (source.source === 'fixed')
    input(host, uiText('fixedDate'), {
      type: 'date',
      value: source.day,
      change: (day) => {
        if (source.source === 'fixed') edit({ ...source, day });
      },
    });
  if (source.source === 'parent' || source.source === 'task')
    options.picker.select(host, uiText('sourceDateField'), {
      options: choices(ruleCatalog.dates),
      value: source.field,
      change: (field) => {
        if (source.source === 'parent' || source.source === 'task') edit({ ...source, field });
      },
    });
  const offset = host.createEl('label', { cls: 'abyss-rule-hint', text: uiText('offsetDays') });
  input(offset, uiText('dayOffset'), {
    type: 'number',
    value: String(source.offset ?? 0),
    change: (value) => {
      edit({ ...source, offset: Number(value) });
    },
  });
}
