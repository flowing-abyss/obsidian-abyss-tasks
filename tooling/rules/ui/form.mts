import type {
  RuleAction,
  RuleCondition,
  RuleDateSource,
  RuleDefinition,
} from '../../../src/rules/ruleSchema';
import { ownerDocument, ownerWindow } from '../host.mts';

const labels: Record<string, string> = {
  title: 'Title',
  category: 'Status type',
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
  startTimer: 'Start timer',
  stopTimer: 'Stop timer',
  archive: 'Archive root task',
};
const menuLabel = (name: string) => labels[name] ?? name.charAt(0).toUpperCase() + name.slice(1);
export const pause = (ms: number) => new Promise((resolve) => ownerWindow.setTimeout(resolve, ms));
export function ensure(yes: unknown, message: string): asserts yes {
  if (!yes) throw Error(message);
}
export async function waitFor<T>(
  check: () => T | undefined | null | false,
  message: string,
  ms = 12000,
): Promise<T> {
  const limit = Date.now() + ms;
  while (true) {
    const result = check();
    if (result) return result;
    if (Date.now() > limit) throw Error('Timed out waiting for ' + message);
    await pause(24);
  }
}
export function selectField(el: Element | undefined): el is HTMLButtonElement {
  return el?.matches('button.abyss-rule-choice') === true;
}
function textField(el: Element): el is HTMLInputElement | HTMLTextAreaElement {
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
}
export function valueField(
  el: Element,
): el is HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement {
  return selectField(el) || textField(el);
}
export function shown(el: Element | null | undefined): el is HTMLElement {
  if (el?.namespaceURI !== 'http://www.w3.org/1999/xhtml' || el.closest('[inert]')) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
}
export const panel = () => {
  const p = Array.from(ownerDocument.querySelectorAll('.abyss-panel-view')).find(shown);
  ensure(p, 'Open Abyss Tasks panel is missing');
  return p;
};
function nameText(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"],[hidden]')) hidden.remove();
  return copy.textContent?.trim() ?? '';
}
export const accessible = (el: Element) =>
  el
    .getAttribute('aria-labelledby')
    ?.split(' ')
    .map((id) => el.ownerDocument.getElementById(id)?.textContent)
    .join(' ')
    .trim() ||
  el.getAttribute('aria-label') ||
  nameText(el);
const controlLabel = (el: Element) => el.getAttribute('data-rule-control') ?? accessible(el);
export function named(
  host: ParentNode,
  label: string,
  selector = 'button,[role="button"],input,select,textarea,[role="switch"],[role="tab"]',
): HTMLElement | undefined {
  return Array.from(host.querySelectorAll(selector)).find(
    (e) => shown(e) && controlLabel(e) === label,
  ) as HTMLElement | undefined;
}
export async function control(label: string, host: () => ParentNode = panel): Promise<HTMLElement> {
  return await waitFor(() => named(host(), label), label);
}
export function click(el: HTMLElement, type: 'click' | 'contextmenu' = 'click') {
  ensure(shown(el), 'Control is hidden: ' + accessible(el));
  if (type === 'click')
    ensure(
      !el.matches(':disabled,[aria-disabled="true"]'),
      'Control is disabled: ' + accessible(el),
    );
  el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  const rect = el.getBoundingClientRect(),
    x = rect.x + rect.width / 2,
    y = rect.y + rect.height / 2;
  const args = {
    view: el.ownerDocument.defaultView,
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: type === 'contextmenu' ? 2 : 0,
  };
  el.dispatchEvent(new MouseEvent('mousedown', args));
  el.focus({ preventScroll: true });
  el.dispatchEvent(new MouseEvent('mouseup', args));
  el.dispatchEvent(new MouseEvent(type, args));
}
export async function press(label: string, host: () => ParentNode = panel) {
  click(await control(label, host));
  await pause(16);
}
export async function pick(label: string, value: string, host: () => ParentNode = panel) {
  const field = await control(label, host);
  ensure(selectField(field), 'Expected select for ' + label);
  click(field);
  const option = await waitFor(
    () =>
      [
        ...ownerDocument.querySelectorAll<HTMLButtonElement>(
          '.abyss-rule-picker .abyss-view-state-option',
        ),
      ].find((o) => shown(o) && o.value === value),
    label + ' option ' + value,
  );
  click(option);
  await pause(16);
}
export async function typeValue(label: string, value: string, host: () => ParentNode = panel) {
  const field = await control(label, host);
  if (selectField(field)) {
    await pick(label, value, host);
    return;
  }
  ensure(textField(field), 'Expected input for ' + label);
  field.focus({ preventScroll: true });
  field.value = value;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  field.dispatchEvent(new Event('change', { bubbles: true }));
  await pause(16);
}
export async function menuItem(label: string) {
  const item = await waitFor(
    () =>
      [...ownerDocument.querySelectorAll('.abyss-rule-picker .abyss-view-state-option')].find(
        (el) => shown(el) && el.textContent?.trim() === label,
      ) ??
      [...ownerDocument.querySelectorAll('.menu')]
        .filter(shown)
        .flatMap((menu) => [...menu.querySelectorAll('.menu-item:not(.is-disabled)')])
        .find(
          (el) =>
            shown(el) &&
            (el.querySelector('.menu-item-title')?.textContent?.trim() ||
              el.textContent?.trim()) === label,
        ),
    'native menu item ' + label,
  );
  click(item as HTMLElement);
  await pause(16);
}
function nodeId(el: Element) {
  const id = el.getAttribute('data-rule-node');
  ensure(id, 'Missing authored node ID');
  return id;
}
function node(id: string): HTMLElement {
  const curr = [...panel().querySelectorAll('[data-rule-node]')].find(
    (el) => el.getAttribute('data-rule-node') === id,
  );
  ensure(shown(curr), 'Authored node missing ' + id);
  return curr;
}
function whenSection() {
  const section = [...panel().querySelectorAll('[data-rule-node]')].find(
    (e) => e.querySelector(':scope > .abyss-rule-heading > h3')?.textContent === 'When',
  );
  ensure(section, 'Missing When section');
  return section as HTMLElement;
}
function thenSection() {
  const heading = [...panel().querySelectorAll('h3')].find(
    (e) => e.textContent === 'Then' && shown(e),
  );
  ensure(heading?.parentElement?.parentElement, 'Missing Then section');
  return heading.parentElement.parentElement;
}
function ourNodeControl(parentId: string, label: string) {
  return [...node(parentId).querySelectorAll('button')].find(
    (b) =>
      controlLabel(b) === label && b.closest('[data-rule-node]') === node(parentId) && shown(b),
  );
}
const allNodeIds = () => new Set([...panel().querySelectorAll('[data-rule-node]')].map(nodeId));
async function addNode(parentId: string, menuName: string, entry: string) {
  const previous = allNodeIds();
  const directGroup = menuName === 'Add condition' && entry === 'Group of conditions';
  const b = await waitFor(
    () => ourNodeControl(parentId, directGroup ? 'Add group' : menuName),
    menuName + ' inside ' + parentId,
  );
  click(b);
  if (!directGroup) {
    const picker = await waitFor(
      () => [...ownerDocument.querySelectorAll('.abyss-rule-picker[role="dialog"]')].find(shown),
      'field picker',
    );
    await typeValue('Search fields', entry, () => picker);
    await press(entry, () => picker);
  }
  return await waitFor(
    () =>
      [...panel().querySelectorAll('[data-rule-node]')].map(nodeId).find((id) => !previous.has(id)),
    'new ' + entry + ' node',
  );
}
async function setSource(id: string, source: RuleDateSource) {
  const area = () => node(id);
  await pick('Date source', source.source, area);
  if (source.source === 'fixed') await typeValue('Fixed date', source.day, area);
  if (source.source === 'task' || source.source === 'parent')
    await pick('Source date field', source.field, area);
  if (source.offset !== undefined) await typeValue('Day offset', String(source.offset), area);
}
function conditionLabel(condition: RuleCondition) {
  if (condition.kind === 'group') return 'Group of conditions';
  if (condition.kind === 'related') return 'Related tasks';
  return menuLabel(condition.field);
}
async function writeCondition(
  parentId: string,
  conditional: RuleCondition,
  ids: Map<string, string>,
  within = false,
): Promise<void> {
  const label = conditionLabel(conditional);
  const id = await addNode(parentId, within ? 'Filter related tasks' : 'Add condition', label);
  ids.set(conditional.id, id);
  const area = () => node(id);
  if (conditional.kind === 'group') {
    await press(menuLabel(conditional.match), area);
    for (const child of conditional.children) await writeCondition(id, child, ids);
  } else if (conditional.kind === 'related') {
    await pick('Related tasks', conditional.relation, area);
    await pick('Matching related tasks', conditional.quantifier, area);
    if (conditional.where) await writeCondition(id, conditional.where, ids, true);
  } else {
    await writePredicate(id, conditional);
  }
}
async function writePredicate(id: string, p: Extract<RuleCondition, { kind: 'predicate' }>) {
  const area = () => node(id);
  await pick('Condition operator', p.op, area);
  if (p.value === undefined) return;
  if (typeof p.value === 'object') {
    await setSource(id, p.value);
    return;
  }
  await typeValue(p.op === 'regex' ? 'Pattern' : 'Condition value', String(p.value), area);
}
async function writeAction(action: RuleAction, ids: Map<string, string>) {
  const old = allNodeIds();
  await press('Add action', thenSection);
  await menuItem(menuLabel(action.kind));
  const id = await waitFor(
    () =>
      [...thenSection().querySelectorAll('[data-rule-node]')].map(nodeId).find((k) => !old.has(k)),
    'new action ' + action.kind,
  );
  ids.set(action.id, id);
  const area = () => node(id);
  if (action.kind === 'setDate') {
    await pick('Date field', action.field, area);
    await pick('Date mode', action.mode, area);
    await setSource(id, action.source);
  } else if (action.kind === 'setStatus') {
    await pick('Status target', action.target, area);
    await pick(
      'Desired status',
      typeof action.value === 'string'
        ? 'symbol:' + action.value
        : 'category:' + action.value.defaultFor,
      area,
    );
  } else if (action.kind === 'replace') {
    const selected = ids.get(action.conditionId);
    ensure(selected, 'Missing referenced UI capture ' + action.conditionId);
    await pick('Find in', selected, area);
    await typeValue('Replace with', action.value, area);
  } else if (action.kind === 'addTag' || action.kind === 'removeTag')
    await typeValue('Tag', action.value, area);
  else if (action.kind === 'setPriority') await pick('Priority', action.value, area);
  else if (action.kind === 'setTime') await typeValue('Time', action.value, area);
  else if (action.kind === 'setDuration')
    await typeValue('Duration in minutes', String(action.value), area);
  else if (action.kind === 'setText') {
    await pick('Text field', action.field, area);
    await typeValue('New text', action.value, area);
  } else if (action.kind === 'clear') await pick('Field to clear', action.field, area);
}
export async function author(def: RuleDefinition, description: string) {
  await press('New');
  await typeValue('Rule name', def.name);
  await typeValue('Rule description', description);
  const root = nodeId(whenSection()),
    ids = new Map<string, string>([[def.when.id, root]]);
  await press(menuLabel(def.when.match), () => node(root));
  for (const cond of def.when.children) await writeCondition(root, cond, ids);
  for (const action of def.then) await writeAction(action, ids);
  return Object.fromEntries(ids);
}
function normalize(value: unknown, ids: Record<string, string>, key = ''): unknown {
  if (Array.isArray(value)) return value.map((item) => normalize(item, ids));
  if (value !== null && typeof value === 'object') {
    const fields = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(fields)
        .sort((a, b) => a.localeCompare(b))
        .filter((k) => !(k === 'offset' && fields[k] === 0))
        .map((k) => [k, normalize(fields[k], ids, k)]),
    );
  }
  if ((key === 'id' || key === 'conditionId') && typeof value === 'string')
    return ids[value] ?? value;
  return value;
}
export function verifyAuthored(
  expected: RuleDefinition,
  actual: RuleDefinition,
  ids: Record<string, string>,
) {
  ensure(actual.name === expected.name, 'Rule name did not persist');
  const want = normalize({ when: expected.when, then: expected.then }, ids),
    got = normalize({ when: actual.when, then: actual.then }, {});
  ensure(
    JSON.stringify(want) === JSON.stringify(got),
    'UI-authored definition differs from expected: ' + JSON.stringify({ want, got }),
  );
}

export async function inputValue(label: string, host: () => ParentNode = panel) {
  const field = await control(label, host);
  ensure(valueField(field), 'Expected value control ' + label);
  return field.value;
}
