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
  expect(e.host.textContent).toContain('Add condition');
  expect(e.host.textContent).toContain('Add action');
  select(e.host, 'Match conditions', 'none');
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
      host.querySelector<HTMLButtonElement>(
        `[data-rule-node="${id}"] > :is(button,.abyss-rule-nested)${
          label === 'Filter related tasks' ? ' > button' : ''
        }[aria-label="${label}"]`,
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
