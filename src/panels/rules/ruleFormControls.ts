import { Menu, setIcon } from 'obsidian';
import { ruleCatalog, type RuleDateSource, type RuleStatusCatalog } from '../../rules/ruleSchema';
import { showMenuAtMouseEventWithFocus } from '../../ui/nativeMenuFocus';

const names: Record<string, string> = {
  title: 'Title',
  description: 'Description',
  comment: 'Comment',
  filePath: 'Source path',
  onCompletion: 'On completion',
  childCount: 'Subtask count',
  commentCount: 'Comment count',
  linkedNote: 'Linked note',
  kind: 'Task kind',
  blocking: 'Dependency state',
  running: 'Timer running',
  notEquals: 'is not',
  equals: 'is',
  contains: 'contains',
  regex: 'matches regex',
  present: 'is present',
  empty: 'is empty',
  subtree: 'includes tag or subtag',
  lacks: 'has no tag',
  has: 'has tag',
  underFolder: 'is in folder',
  less: 'is less than',
  greater: 'is greater than',
  before: 'is before',
  on: 'is on',
  after: 'is after',
  withinNext: 'is within the next days',
  addTag: 'Add tag',
  removeTag: 'Remove tag',
  copyParentTags: 'Inherit parent tags',
  setDate: 'Set date',
  clear: 'Clear field',
  setPriority: 'Set priority',
  setStatus: 'Set status',
  setTime: 'Set time',
  setDuration: 'Set duration',
  setText: 'Set text',
  replace: 'Replace matched text',
  startTimer: 'Start timer if idle',
  stopTimer: 'Stop own timer',
  archive: 'Archive task',
  self: 'This task',
  descendants: 'All descendants',
  children: 'Direct subtasks',
  parent: 'Parent',
  ancestors: 'Ancestors',
  blockers: 'Blockers',
  dependents: 'Dependents',
  latestBlockerDue: 'Latest active blocker due',
  task: 'This task',
  fixed: 'Fixed date',
  today: 'Today',
  set: 'Set to',
  fill: 'Fill if empty',
  todo: 'To-do',
  'in-progress': 'In progress',
};
export function ruleLabel(value: string): string {
  return names[value] ?? value.charAt(0).toUpperCase() + value.slice(1);
}
export interface Choice<V extends string = string> {
  value: V;
  label: string;
}
export function choices<V extends string>(values: readonly V[]): Array<Choice<V>> {
  return values.map((value) => ({ value, label: ruleLabel(value) }));
}
export function statuses(values: RuleStatusCatalog): Choice[] {
  return values.map((s) => ({ value: s.symbol, label: `${s.name} [${s.symbol}]` }));
}
export function select<V extends string>(
  host: HTMLElement,
  label: string,
  spec: { value: string; options: ReadonlyArray<Choice<V>>; change: (v: V) => void },
): void {
  const field = host.createEl('select', {
    cls: 'dropdown',
    attr: { 'aria-label': label, title: label },
  });
  for (const item of spec.options)
    field.createEl('option', { text: item.label, value: item.value });
  field.value = spec.value;
  field.addEventListener('change', () => {
    const picked = spec.options.find((option) => option.value === field.value);
    if (picked !== undefined) spec.change(picked.value);
  });
}
export function input(
  host: HTMLElement,
  label: string,
  spec: { type?: string; value: string; change: (v: string) => void },
): void {
  const field = host.createEl('input', {
    attr: { 'aria-label': label, title: label, placeholder: label, type: spec.type ?? 'text' },
  });
  field.value = spec.value;
  field.addEventListener('input', () => {
    spec.change(field.value);
  });
}
export function icon(
  host: HTMLElement,
  label: string,
  spec: { icon: string; click: () => void; disabled?: boolean },
): void {
  const button = host.createEl('button', {
    cls: 'clickable-icon',
    attr: { type: 'button', 'aria-label': label, title: label },
  });
  setIcon(button, spec.icon);
  button.disabled = spec.disabled === true;
  button.addEventListener('click', spec.click);
}
export function addButton(
  host: HTMLElement,
  label: string,
  unavailable?: string,
): HTMLButtonElement {
  const button = host.createEl('button', {
    cls: 'abyss-rule-add clickable-icon',
    attr: { type: 'button', 'aria-label': label },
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
export function addMenu(
  host: HTMLElement,
  label: string,
  add: (menu: Menu) => void,
  unavailable?: string,
): void {
  const button = addButton(host, label, unavailable);
  button.setAttribute('aria-haspopup', 'menu');
  button.addEventListener('click', (event) => {
    const menu = new Menu();
    add(menu);
    showMenuAtMouseEventWithFocus(menu, event);
  });
}
export function dateSource(
  host: HTMLElement,
  initial: RuleDateSource,
  options: { reference: boolean; change: (s: RuleDateSource, structure: boolean) => void },
): void {
  let source = initial;
  function edit(next: RuleDateSource, structure = false): void {
    source = next;
    options.change(next, structure);
  }
  const sources = options.reference ? (['today', 'fixed'] as const) : ruleCatalog.dateSources;
  select(host, 'Date source', {
    value: source.source,
    options: choices(sources),
    change: (kind) => {
      if (kind === 'fixed') {
        edit({ source: kind, day: '', offset: source.offset ?? 0 }, true);
        return;
      }
      if (kind === 'parent' || kind === 'task') {
        edit({ source: kind, field: 'due', offset: source.offset ?? 0 }, true);
        return;
      }
      edit({ source: kind, offset: source.offset ?? 0 }, true);
    },
  });
  if (source.source === 'fixed')
    input(host, 'Fixed date', {
      type: 'date',
      value: source.day,
      change: (day) => {
        if (source.source === 'fixed') edit({ ...source, day });
      },
    });
  if (source.source === 'parent' || source.source === 'task')
    select(host, 'Source date field', {
      options: choices(ruleCatalog.dates),
      value: source.field,
      change: (field) => {
        if (source.source === 'parent' || source.source === 'task') edit({ ...source, field });
      },
    });
  const offset = host.createEl('label', { cls: 'abyss-rule-hint', text: 'Offset (days) ' });
  input(offset, 'Day offset', {
    type: 'number',
    value: String(source.offset ?? 0),
    change: (value) => {
      edit({ ...source, offset: Number(value) });
    },
  });
}
