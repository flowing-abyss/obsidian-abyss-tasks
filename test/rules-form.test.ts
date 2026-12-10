import { expect, it } from 'vitest';
import { renderRuleForm } from '../src/panels/rules/RuleForm';
import { ruleExamples } from '../src/rules/ruleExamples';
import { exampleRuleStatuses, ruleCatalog } from '../src/rules/ruleSchema';
import { expectDefined } from './helpers';

function editor(n: number) {
  let rule = structuredClone(expectDefined(ruleExamples[n]));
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
