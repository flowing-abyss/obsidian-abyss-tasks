import { ruleCatalog, type RuleAction, type RuleDefinition } from '../../src/rules/ruleSchema';
import type { MatrixCase } from './cases.mts';

const kinds = ['field', 'relation', 'action', 'date', 'example'] as const;
type Kind = (typeof kinds)[number];
function catalog(): Record<Kind, string[]> {
  const field = Object.entries(ruleCatalog.fields).flatMap(([name, ops]) =>
    ops.map((op) => `field-${name}-${op}`),
  );
  const relation = ruleCatalog.relations.flatMap((rel) =>
    ruleCatalog.quantifiers.map((q) => `relation-${rel}-${q}`),
  );
  const action = Object.entries(ruleCatalog.actions).flatMap(([name, a]) =>
    a.fields.map((f) => `action-${name}-${f}`),
  );
  const date: string[] = [];
  for (const field of ruleCatalog.actions.setDate.fields)
    for (const mode of ruleCatalog.writeModes)
      for (const source of ruleCatalog.dateSources) {
        const base = `date-${field}-${mode}-${source}`;
        if (source === 'parent' || source === 'task')
          date.push(...ruleCatalog.dates.map((f) => `${base}-${f}`));
        else date.push(base);
      }
  return {
    field,
    relation,
    action,
    date,
    example: Array.from({ length: 14 }, (_, i) => `example-${i + 1}`),
  };
}
function writtenField(rule: RuleDefinition, action: RuleAction) {
  if (action.kind === 'setDate' || action.kind === 'setText' || action.kind === 'clear')
    return action.field;
  if (action.kind === 'replace') {
    const bound = rule.when.children.find((c) => c.id === action.conditionId);
    if (bound?.kind !== 'predicate') throw Error('Missing replacement capture in ' + rule.id);
    return bound.field;
  }
  const fields = ruleCatalog.actions[action.kind].fields;
  if (fields.length !== 1) throw Error('Missing action field mapping for ' + action.kind);
  return fields[0];
}
function observed(c: MatrixCase) {
  const d = c.definition;
  if (c.group === 'example') return c.id;
  if (c.group === 'field') {
    const predicate = d.when.children.find((v) => v.id === 'field-check');
    if (predicate?.kind !== 'predicate') throw Error('Missing field assertion in ' + c.id);
    return `field-${predicate.field}-${predicate.op}`;
  }
  if (c.group === 'relation') {
    const related = d.when.children.find((v) => v.kind === 'related');
    if (related?.kind !== 'related') throw Error('Missing relation in ' + c.id);
    return `relation-${related.relation}-${related.quantifier}`;
  }
  const action = d.then[0];
  if (!action) throw Error('Missing action in ' + c.id);
  if (c.group === 'action') return `action-${action.kind}-${writtenField(d, action)}`;
  if (c.group !== 'date' || action.kind !== 'setDate') throw Error('Invalid case type ' + c.id);
  const source = action.source;
  const suffix = source.source === 'task' || source.source === 'parent' ? `-${source.field}` : '';
  return `date-${action.field}-${action.mode}-${source.source}${suffix}`;
}
/** Check the AST actually exercised against an independent expansion of the public catalog. */
export function verifyCoverage(cases: readonly MatrixCase[]) {
  const expected = catalog();
  const actual = new Map<string, string>();
  for (const item of cases) {
    const key = observed(item);
    if (key !== item.id) throw Error(`Mislabeled native case ${item.id}: ${key}`);
    if (actual.has(key)) throw Error('Duplicate native case ' + key);
    actual.set(key, item.group);
  }
  const groups: Record<string, { expected: number; verified: number }> = {};
  for (const kind of kinds) {
    const missing = expected[kind].filter((k) => !actual.has(k));
    if (missing.length) throw Error(`Missing ${kind} cases: ${missing.join(', ')}`);
    const verified = [...actual.values()].filter((group) => group === kind).length;
    if (verified !== expected[kind].length) throw Error('Unexpected native cases in ' + kind);
    groups[kind] = { expected: expected[kind].length, verified };
  }
  return { groups, expected, verified: cases.length };
}
