import { expect, it } from 'vitest';
import { renderRuleForm } from '../src/panels/rules/RuleForm';
import { ruleExamples } from '../src/rules/ruleExamples';
import {
  exampleRuleStatuses,
  ruleCatalog,
  type RuleCondition,
  type RuleDefinition,
} from '../src/rules/ruleSchema';
import { expectDefined } from './helpers';
import { ruleControl, pickRuleValue as select } from './support/ruleControl';

function editor(n: number | RuleDefinition, statuses = () => exampleRuleStatuses) {
  let rule = structuredClone(typeof n === 'number' ? expectDefined(ruleExamples[n]) : n);
  const host = document.createElement('div');
  function render(): void {
    renderRuleForm(host, {
      read: () => rule,
      statuses,
      id: () => crypto.randomUUID(),
      change: (next, structure) => {
        rule = next;
        if (structure) render();
      },
    });
  }
  render();
  return { host, read: () => rule };
}
it('keeps Match controls and add buttons visible and switches dates between all eligible sources', () => {
  const e = editor(13);
  const offset = ruleControl(e.host, 'Day offset');
  expect(offset.closest('label')?.textContent).toContain('Offset (days)');
  expect(e.host.textContent).toContain('Add condition');
  expect(e.host.textContent).toContain('Add action');
  const modes = ruleControl(e.host, 'Match conditions');
  expect(modes.hasAttribute('aria-labelledby')).toBe(true);
  expect(modes.hasAttribute('aria-label')).toBe(false);
  expect(Array.from(modes.querySelectorAll('button'), (b) => b.textContent)).toEqual([
    'All',
    'Any',
    'None',
  ]);
  expect(e.host.querySelector('.abyss-rule-hint')?.textContent).not.toBe('Match');
  ruleControl(modes, 'None').click();
  expect(e.read().when.match).toBe('none');
  for (const name of ruleCatalog.dateSources) {
    select(e.host, 'Date source', name);
  }
  select(e.host, 'Date source', 'parent');
  select(e.host, 'Source date field', 'created');
  expect(e.read().then[0]).toMatchObject({
    kind: 'setDate',
    source: { source: 'parent', field: 'created' },
  });
});
it('edits a nested related scope and reorders actions without replacing their IDs', () => {
  const e = editor(4);
  select(e.host, 'Related tasks', 'children');
  select(e.host, 'Matching related tasks', 'none');
  expect(e.read().when.children[1]).toMatchObject({
    kind: 'related',
    relation: 'children',
    quantifier: 'none',
  });
  const o = editor(5),
    before = o.read().then;
  expectDefined(
    o.host.querySelector<HTMLButtonElement>('button[aria-label="Move action down"]'),
  ).click();
  expect(o.read().then.map((a) => a.id)).toEqual([before[1]?.id, before[0]?.id]);
});
it('binds replacement to its text predicate and makes source and destination status choices explicit', () => {
  const r = editor(10);
  expect(ruleControl(r.host, 'Matched text').getAttribute('aria-haspopup')).toBe('dialog');
  const e = editor(4);
  select(e.host, 'Status target', 'self');
  select(e.host, 'Desired status', 'symbol:r');
  expect(e.read().then[0]).toMatchObject({ kind: 'setStatus', target: 'self', value: 'r' });
});

it('leaves siblings editable but disables adding below the deepest group or related condition', () => {
  let child: RuleCondition = {
    id: 'deepest',
    kind: 'related',
    relation: 'parent',
    quantifier: 'any',
  };
  for (let level = ruleCatalog.limits.depth - 1; level > 1; level--)
    child = { id: `g${level}`, kind: 'group', match: 'all', children: [child] };
  const base = expectDefined(ruleExamples[0]);
  const { host } = editor({ ...base, when: { ...base.when, children: [child] } });
  const btn = (id: string, label: string) =>
    expectDefined(
      [...host.querySelectorAll<HTMLButtonElement>('button')]
        .filter((el) => el.textContent.trim() === label)
        .find(
          (button) => button.closest<HTMLElement>('[data-rule-node]')?.dataset['ruleNode'] === id,
        ),
    );
  expect(btn('deepest', 'Filter related tasks').disabled).toBe(true);
  expect(btn(base.when.id, 'Add condition').disabled).toBe(false);
  expect(
    host.querySelector('[data-rule-node="deepest"] [aria-label="Remove condition"]'),
  ).not.toBeNull();
});
it('disables additions when the node or action budget is full, preserving removals and edits', () => {
  const base = expectDefined(ruleExamples[0]);
  const children = Array.from(
    { length: ruleCatalog.limits.nodes - 1 },
    (_, i) => ({ id: String(i), kind: 'related', relation: 'parent', quantifier: 'any' }) as const,
  );
  const then = Array.from(
    { length: ruleCatalog.limits.actions },
    (_, i) => ({ id: `a${i}`, kind: 'archive' }) as const,
  );
  const { host } = editor({ ...base, when: { ...base.when, children }, then });
  for (const label of ['Add condition', 'Add action', 'Filter related tasks'])
    expect(ruleControl<HTMLButtonElement>(host, label).disabled).toBe(true);
  expect(
    expectDefined(host.querySelector<HTMLButtonElement>('[aria-label="Remove condition"]'))
      .disabled,
  ).toBe(false);
});

it('adds an independently editable Match group directly from its parent', () => {
  const view = editor(0);
  const old = view.read().when.children;
  ruleControl(view.host, 'Add group').click();
  const added = view.read().when.children[old.length];
  expect(added).toMatchObject({ kind: 'group', match: 'all', children: [] });
  const group = expectDefined(
    view.host.querySelector<HTMLElement>(`[data-rule-node="${added?.id}"]`),
  );
  ruleControl(group, 'Any').click();
  expect(view.read().when.children[old.length]).toMatchObject({ match: 'any' });
  expect(view.read().when.match).toBe('all');
});

it('lets keyboard users traverse filtered fields and choose one without tabbing through the catalog', () => {
  const view = editor(0);
  document.body.append(view.host);
  try {
    ruleControl(view.host, 'Add condition').click();
    const search = ruleControl<HTMLInputElement>(document, 'Search fields');
    search.value = 'date';
    search.dispatchEvent(new Event('input'));
    const down = () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      );
    down();
    expect(document.activeElement?.textContent).toBe('Start');
    down();
    expect(document.activeElement?.textContent).toBe('Scheduled');
    expectDefined(document.activeElement as HTMLButtonElement).click();
    expect(view.read().when.children.slice(-1)[0]).toMatchObject({ field: 'scheduled' });
  } finally {
    view.host.remove();
  }
});

it('searches fields when adding and changing a condition, and applies the chosen task scope', () => {
  const view = editor(0);
  const open = (label: string, host: HTMLElement) => {
    ruleControl<HTMLButtonElement>(host, label).click();
  };
  const search = (query: string) => {
    const field = ruleControl<HTMLInputElement>(document, 'Search fields');
    field.value = query;
    field.dispatchEvent(new Event('input'));
    return expectDefined(field.closest<HTMLElement>('[role="dialog"]'));
  };
  document.body.append(view.host);
  try {
    open('Add condition', view.host);
    let picker = search('date');
    expect(ruleControl(picker, 'Due')).toBeDefined();
    expect(picker.textContent).not.toContain('Comment');
    select(picker, 'Task source', 'parent');
    open('Due', picker);
    const added = view.read().when.children.slice(-1)[0];
    expect(added).toMatchObject({ kind: 'related', relation: 'parent', where: { field: 'due' } });
    const row = expectDefined(
      view.host.querySelector<HTMLElement>(`[data-rule-node="${added?.id}"]`),
    );
    open('Condition field', row);
    picker = search('date');
    expect(ruleControl<HTMLButtonElement>(picker, 'Task source').value).toBe('parent');
    expect(picker.querySelector('[aria-pressed="true"]')?.textContent).toBe('Due');
    select(picker, 'Task source', 'blockers');
    picker = search('comment');
    open('Comment', picker);
    const changed = view.read().when.children.slice(-1)[0];
    expect(changed).toMatchObject({
      id: added?.id,
      kind: 'related',
      relation: 'blockers',
      quantifier: 'any',
      where: {
        id: added?.kind === 'related' ? added.where?.id : '',
        kind: 'predicate',
        field: 'comment',
      },
    });
    const updated = expectDefined(
      view.host.querySelector<HTMLElement>(`[data-rule-node="${added?.id}"]`),
    );
    open('Condition field', updated);
    picker = search('comment');
    select(picker, 'Task source', 'self');
    open('Comment', picker);
    expect(view.read().when.children.slice(-1)[0]).toEqual(
      changed?.kind === 'related' ? changed.where : undefined,
    );
    expect(document.querySelector('.abyss-rule-picker input[type=search]')).toBeNull();
  } finally {
    view.host.remove();
  }
});

it('provides one keyboard-operable picker for operator, status, action and group controls without duplicate hover labels', () => {
  const view = editor(4);
  document.body.append(view.host);
  try {
    for (const label of [
      'Condition operator',
      'Status target',
      'Desired status',
      'Action',
      'Add action',
    ]) {
      const button = ruleControl<HTMLButtonElement>(view.host, label);
      expect(button.tagName).toBe('BUTTON');
      expect(button.getAttribute('title')).toBeNull();
      expect(button.getAttribute('aria-label')).toBeNull();
      button.click();
      const popup = expectDefined(document.querySelector<HTMLElement>('.abyss-rule-picker'));
      expect(popup.querySelector('button.abyss-view-state-option')).not.toBeNull();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(document.activeElement).toBe(button);
      expect(popup.isConnected).toBe(false);
    }
    expect(view.host.querySelector('select')).toBeNull();
    expect(view.host.querySelector('[aria-label][title]')).toBeNull();
  } finally {
    view.host.remove();
  }
});

it('loads current configured checkbox symbols in order before category defaults when a status picker opens', () => {
  let catalog = exampleRuleStatuses;
  const view = editor(4, () => catalog);
  catalog = [
    { symbol: '9', name: 'Queued', type: 'todo' },
    { symbol: '2', name: 'Hold', type: 'todo' },
    ...exampleRuleStatuses,
  ];
  try {
    ruleControl(view.host, 'Desired status').click();
    const buttons = [
      ...document.querySelectorAll<HTMLButtonElement>(
        '.abyss-rule-picker .abyss-view-state-option',
      ),
    ];
    expect(buttons.map((b) => b.value).slice(0, 2)).toEqual(['symbol:9', 'symbol:2']);
    expect(buttons[0]?.textContent).toBe('Queued [9]');
    const firstDefault = buttons.findIndex((b) => b.value.startsWith('category:'));
    expect(firstDefault).toBe(catalog.length);
  } finally {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  }
});
