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

function editor(n: number | RuleDefinition) {
  let rule = structuredClone(typeof n === 'number' ? expectDefined(ruleExamples[n]) : n);
  const host = document.createElement('div');
  function render(): void {
    renderRuleForm(host, {
      read: () => rule,
      statuses: () => exampleRuleStatuses,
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
function select(host: HTMLElement, label: string, value: string): void {
  const element = expectDefined(
    host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`),
  );
  expect([...element.options].some((o) => o.value === value)).toBe(true);
  element.value = value;
  element.dispatchEvent(new Event('change'));
}
it('keeps Match controls and add buttons visible and switches dates between all eligible sources', () => {
  const e = editor(13);
  const offset = expectDefined(e.host.querySelector('input[aria-label="Day offset"]'));
  expect(offset.closest('label')?.textContent).toContain('Offset (days)');
  expect(e.host.textContent).toContain('Add condition');
  expect(e.host.textContent).toContain('Add action');
  const modes = expectDefined(e.host.querySelector('[aria-label="Match conditions"]'));
  expect(Array.from(modes.querySelectorAll('button'), (b) => b.textContent)).toEqual([
    'all',
    'any',
    'none',
  ]);
  expectDefined(modes.querySelector<HTMLButtonElement>('[aria-label="Match none"]')).click();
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
  expectDefined(r.host.querySelector('select[aria-label="Matched text"]'));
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
      [...host.querySelectorAll<HTMLButtonElement>(`[aria-label="${label}"]`)].find(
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
    expect(
      expectDefined(host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`))
        .disabled,
    ).toBe(true);
  expect(
    expectDefined(host.querySelector<HTMLButtonElement>('[aria-label="Remove condition"]'))
      .disabled,
  ).toBe(false);
});

it('adds an independently editable Match group directly from its parent', () => {
  const view = editor(0);
  const old = view.read().when.children;
  expectDefined(view.host.querySelector<HTMLButtonElement>('[aria-label="Add group"]')).click();
  const added = view.read().when.children[old.length];
  expect(added).toMatchObject({ kind: 'group', match: 'all', children: [] });
  const group = expectDefined(
    view.host.querySelector<HTMLElement>(`[data-rule-node="${added?.id}"]`),
  );
  expectDefined(group.querySelector<HTMLButtonElement>('[aria-label="Match any"]')).click();
  expect(view.read().when.children[old.length]).toMatchObject({ match: 'any' });
  expect(view.read().when.match).toBe('all');
});

it('lets keyboard users traverse filtered fields and choose one without tabbing through the catalog', () => {
  const view = editor(0);
  document.body.append(view.host);
  try {
    expectDefined(
      view.host.querySelector<HTMLButtonElement>('[aria-label="Add condition"]'),
    ).click();
    const search = expectDefined(
      document.querySelector<HTMLInputElement>('[aria-label="Search fields"]'),
    );
    search.value = 'date';
    search.dispatchEvent(new Event('input'));
    const down = () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      );
    down();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Start');
    down();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Scheduled');
    expectDefined(document.activeElement as HTMLButtonElement).click();
    expect(view.read().when.children.slice(-1)[0]).toMatchObject({ field: 'scheduled' });
  } finally {
    view.host.remove();
  }
});

it('searches fields when adding and changing a condition, and applies the chosen task scope', () => {
  const view = editor(0);
  const open = (label: string, host: HTMLElement) => {
    expectDefined(host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)).click();
  };
  const search = (query: string) => {
    const field = expectDefined(
      document.querySelector<HTMLInputElement>('[aria-label="Search fields"]'),
    );
    field.value = query;
    field.dispatchEvent(new Event('input'));
    return expectDefined(field.closest<HTMLElement>('[role="dialog"]'));
  };
  document.body.append(view.host);
  try {
    open('Add condition', view.host);
    let picker = search('date');
    expect(picker.querySelector('[aria-label="Due"]')).not.toBeNull();
    expect(picker.querySelector('[aria-label="Comment"]')).toBeNull();
    select(picker, 'Task source', 'parent');
    open('Due', picker);
    const added = view.read().when.children.slice(-1)[0];
    expect(added).toMatchObject({ kind: 'related', relation: 'parent', where: { field: 'due' } });
    const row = expectDefined(
      view.host.querySelector<HTMLElement>(`[data-rule-node="${added?.id}"]`),
    );
    open('Condition field', row);
    picker = search('date');
    expect(
      expectDefined(picker.querySelector<HTMLSelectElement>('[aria-label="Task source"]')).value,
    ).toBe('parent');
    expect(picker.querySelector('[aria-current="true"]')?.getAttribute('aria-label')).toBe('Due');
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
    expect(document.querySelector('[aria-label="Search fields"]')).toBeNull();
  } finally {
    view.host.remove();
  }
});
