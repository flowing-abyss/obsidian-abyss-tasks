import { expect, it } from 'vitest';
import { renderRuleForm } from '../src/panels/rules/RuleForm';
import { createRuleWorld, evaluateRule, exampleRuleStatuses, validateRule } from '../src/rules';
import { copyRuleDraft, readRuleFile } from '../src/rules/ruleFile';
import { ruleControl } from './support/ruleControl';
import { definition, fact } from './support/ruleFixtures';

const tagRule = definition(
  {
    id: 'group',
    kind: 'related',
    relation: 'parent',
    quantifier: 'any',
    where: { id: 'tag', kind: 'predicate', field: 'tags', op: 'subtree', value: 'Проект' },
  },
  { id: 'remove', kind: 'removeTag', value: 'старый' },
  { id: 'add', kind: 'addTag', value: 'Готово/Этап' },
);

it('runs bare and prefixed hierarchical tags identically and writes a single canonical Markdown tag', () => {
  const world = createRuleWorld(
    [fact('p', { tags: ['#проект/А'] }), fact('c', { parentId: 'p', tags: ['#Старый'] })],
    '2026-12-10',
    exampleRuleStatuses,
  );
  expect(validateRule(tagRule)).toEqual([]);
  expect(evaluateRule(tagRule, world, 'c')).toMatchObject({
    matched: true,
    intents: [{ after: [] }, { after: ['#Готово/Этап'] }],
  });
  const settled = createRuleWorld(
    [fact('p', { tags: ['#ПРОЕКТ'] }), fact('c', { parentId: 'p', tags: ['#готово/ЭТАП'] })],
    '2026-12-10',
    exampleRuleStatuses,
  );
  expect(evaluateRule(tagRule, settled, 'c').intents).toEqual([]);
});

it('canonicalizes only valid tag fields of edited and older drafts, preserving arbitrary extensions', () => {
  const extra = { kind: 'addTag', value: 'literal' };
  const raw = { ...tagRule, extension: extra };
  const expected = {
    when: { children: [{ where: { value: '#Проект' } }] },
    then: [{ value: '#старый' }, { value: '#Готово/Этап' }],
    extension: extra,
  };
  expect(copyRuleDraft(raw)).toMatchObject(expected);
  expect(
    readRuleFile(
      JSON.stringify({
        version: 1,
        groups: [],
        rules: [{ definition: raw, enabled: false, revision: 7, runCount: 4 }],
      }),
    ).rules[0],
  ).toMatchObject({ definition: expected, revision: 7, runCount: 4 });
  expect(raw.then[0]).toMatchObject({ value: 'старый' });
  for (const value of ['', '#', 'work project', '##bad', '123']) {
    const draft = copyRuleDraft({ ...tagRule, then: [{ id: 'a', kind: 'addTag', value }] });
    expect(draft.then[0]).toMatchObject({ value });
    expect(validateRule(draft)).not.toEqual([]);
  }
});

it('accepts a bare tag while typing, renders its hash on blur and offers Status type beside Status', () => {
  let current = definition(
    { id: 'c', kind: 'predicate', field: 'tags', op: 'has', value: '' },
    { id: 'a', kind: 'addTag', value: '' },
  );
  const host = document.createElement('div');
  document.body.append(host);
  try {
    renderRuleForm(host, {
      read: () => current,
      change: (next) => {
        current = next;
      },
      id: () => 'new-id',
      statuses: () => exampleRuleStatuses,
    });
    for (const [label, text] of [
      ['Condition value', 'блок'],
      ['Tag', 'готово'],
    ] as const) {
      const field = ruleControl<HTMLInputElement>(host, label);
      field.focus();
      field.value = text;
      field.dispatchEvent(new Event('input'));
      field.blur();
      expect(field.value).toBe(`#${text}`);
    }
    expect(current).toMatchObject({
      when: { children: [{ value: '#блок' }] },
      then: [{ value: '#готово' }],
    });
    ruleControl<HTMLButtonElement>(host, 'Condition field').click();
    const fields = [
      ...document.querySelectorAll<HTMLButtonElement>(
        '.abyss-rule-picker .abyss-view-state-option',
      ),
    ].map((b) => b.textContent.trim());
    expect(fields).toEqual(expect.arrayContaining(['Status', 'Status type']));
  } finally {
    host.remove();
  }
});

it('matches every configured symbol of a status type and keeps exact status selection available', () => {
  const world = createRuleWorld(
    [
      fact('doing', { status: '/' }),
      fact('review', { status: 'r' }),
      fact('queued', { status: '?' }),
    ],
    '2026-12-10',
    exampleRuleStatuses,
  );
  const type = definition({
    id: 's',
    kind: 'predicate',
    field: 'category',
    op: 'equals',
    value: 'in-progress',
  });
  const exact = definition({
    id: 's',
    kind: 'predicate',
    field: 'status',
    op: 'equals',
    value: '/',
  });
  expect(['doing', 'review', 'queued'].map((id) => evaluateRule(type, world, id).matched)).toEqual([
    true,
    true,
    false,
  ]);
  expect(['doing', 'review', 'queued'].map((id) => evaluateRule(exact, world, id).matched)).toEqual(
    [true, false, false],
  );
});
