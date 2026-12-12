import { expect, it, vi } from 'vitest';
import { createRuleWorld, evaluateRule } from '../src/rules';
import { emptyRule } from '../src/rules/ruleDraft';
import { ruleExamples } from '../src/rules/ruleExamples';
import {
  exampleRuleStatuses,
  ruleCatalog,
  type RuleCondition,
  type RuleDefinition,
} from '../src/rules/ruleSchema';
import { validateRule } from '../src/rules/ruleValidation';
import { expectDefined, loadPluginStyles } from './helpers';
import { mountRuleForm } from './support/authoredRule';
import { ruleControl, pickRuleValue as select } from './support/ruleControl';
import { fact } from './support/ruleFixtures';

function editor(n: number | RuleDefinition, statuses = () => exampleRuleStatuses) {
  return mountRuleForm(typeof n === 'number' ? expectDefined(ruleExamples[n]) : n, { statuses });
}
function node(host: HTMLElement, id: string): HTMLElement {
  return expectDefined(
    [...host.querySelectorAll<HTMLElement>('[data-rule-node]')].find(
      (item) => item.dataset['ruleNode'] === id,
    ),
  );
}
function moveDown(row: HTMLElement): void {
  row.dispatchEvent(
    new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      altKey: true,
      key: 'ArrowDown',
    }),
  );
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
it.each([
  [4, 'children'],
  [6, 'blockers'],
  [8, 'parent'],
] as const)(
  'example %i spaces its %s filter like sibling conditions',
  async (example, relation) => {
    const view = editor(example);
    const sheet = document.createElement('style');
    sheet.textContent = await loadPluginStyles();
    view.host.style.setProperty('--size-4-2', '8px');
    document.head.append(sheet);
    document.body.append(view.host);
    try {
      const container = node(view.host, relation);
      for (const rows of [expectDefined(container.parentElement), container]) {
        const style = getComputedStyle(rows);
        expect(style.display).toBe('grid');
        expect(style.gap).toBe('8px');
      }
    } finally {
      view.dispose();
      view.host.remove();
      sheet.remove();
    }
  },
);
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
  moveDown(node(o.host, 'priority'));
  expect(o.read().then.map((a) => a.id)).toEqual([before[1]?.id, before[0]?.id]);
});
it('moves nested siblings and their whole group in separate steps', () => {
  const view = editor(5);
  for (const [id, label] of [
    ['todo', 'Status type'],
    ['active', 'Any'],
    ['priority', 'Set priority'],
  ] as const) {
    const group = node(view.host, id);
    const ref = expectDefined(group.getAttribute('aria-labelledby'));
    expect(view.host.querySelector(`[id="${ref}"]`)?.textContent).toContain(label);
  }
  moveDown(node(view.host, 'todo'));
  moveDown(node(view.host, 'active'));
  expect(view.read().when.children).toMatchObject([
    { id: 'due' },
    { id: 'active', match: 'any', children: [{ id: 'progress' }, { id: 'todo' }] },
  ]);
});

it('accepts a held touch over a sibling control while preserving native scrolling, cancellation and a tap', () => {
  const view = editor(5);
  document.body.append(view.host);
  vi.useFakeTimers();
  const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
  const source = () => ruleControl(node(view.host, 'priority'), 'Action');
  const destination = () => ruleControl(node(view.host, 'tag'), 'Action');
  const pointer = (type: string, y: number) =>
    source().dispatchEvent(
      new PointerEvent(type, {
        pointerType: 'touch',
        pointerId: 7,
        isPrimary: true,
        button: 0,
        clientY: y,
        clientX: 20,
        bubbles: true,
        cancelable: true,
      }),
    );
  const touchMove = () =>
    source().dispatchEvent(new TouchEvent('touchmove', { bubbles: true, cancelable: true }));
  const ids = () => view.read().then.map((a) => a.id);
  try {
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => destination(),
    });
    node(view.host, 'tag').getBoundingClientRect = () => new DOMRect(0, 60, 300, 30);
    pointer('pointerdown', 20);
    pointer('pointermove', 80);
    expect(touchMove()).toBe(true);
    vi.advanceTimersByTime(600);
    pointer('pointerup', 80);
    expect(ids()).toEqual(['priority', 'tag']);

    pointer('pointerdown', 20);
    vi.advanceTimersByTime(400);
    pointer('pointermove', 80);
    expect(touchMove()).toBe(false);
    pointer('pointercancel', 80);
    source().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    expect(document.querySelector('.abyss-rule-picker')).toBeNull();
    expect(ids()).toEqual(['priority', 'tag']);

    pointer('pointerdown', 20);
    pointer('pointerup', 20);
    source().dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(document.querySelector('.abyss-rule-picker')).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    pointer('pointerdown', 20);
    vi.advanceTimersByTime(500);
    pointer('pointermove', 80);
    pointer('pointerup', 80);
    expect(ids()).toEqual(['tag', 'priority']);
  } finally {
    if (original === undefined) Reflect.deleteProperty(document, 'elementFromPoint');
    else Object.defineProperty(document, 'elementFromPoint', original);
    view.dispose();
    view.host.remove();
    vi.useRealTimers();
  }
});
it('makes source and destination status choices explicit', () => {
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
    ...exampleRuleStatuses.filter((status) => status.type !== 'cancelled'),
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
    expect(buttons.slice(firstDefault).map((button) => button.value)).toEqual([
      'category:todo',
      'category:in-progress',
      'category:done',
    ]);
  } finally {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  }
});

it.each([
  { value: { defaultFor: 'done' }, label: 'Default done' },
  { value: 'x', label: '[x]' },
] as const)('shows the saved status $label when it needs a replacement', ({ value, label }) => {
  const base = expectDefined(ruleExamples[4]);
  const catalog = exampleRuleStatuses.filter((s) => s.type !== 'done');
  const view = editor(
    {
      ...base,
      then: [{ id: 'target', kind: 'setStatus', target: 'self', value }],
    },
    () => catalog,
  );
  try {
    expect(ruleControl(view.host, 'Desired status').textContent).toBe(label);
    expect(validateRule(view.read(), catalog)).toEqual([
      {
        path: 'then[0]',
        message: expect.stringMatching(/choose a configured status/iu) as unknown,
      },
    ]);
    select(view.host, 'Desired status', 'category:todo');
    expect(validateRule(view.read(), catalog)).toEqual([]);
  } finally {
    view.dispose();
  }
});

function enter(host: HTMLElement, label: string, value: string): HTMLInputElement {
  const field = ruleControl<HTMLInputElement>(host, label);
  field.value = value;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  return field;
}

it.each(['self', ...ruleCatalog.relations])(
  'adds a field on the %s task from the source shortcut',
  (scope) => {
    const view = editor(emptyRule('rule'));
    try {
      ruleControl(view.host, 'Add condition').click();
      const picker = expectDefined(document.querySelector<HTMLElement>('.abyss-rule-picker'));
      select(picker, 'Task source', scope);
      ruleControl(picker, 'Title').click();
      enter(view.host, 'Condition value', 'release');
      const field = { kind: 'predicate', field: 'title', op: 'contains', value: 'release' };
      expect(view.read().when.children).toMatchObject([
        scope === 'self'
          ? field
          : { kind: 'related', relation: scope, quantifier: 'any', where: field },
      ]);
    } finally {
      view.dispose();
    }
  },
);

it('matches nested groups built with the All, Any and None buttons', () => {
  const view = editor(emptyRule('rule'));
  try {
    ruleControl(view.host, 'Add group').click();
    const id = expectDefined(view.read().when.children[0]).id;
    for (const tag of ['#a', '#b']) {
      select(node(view.host, id), 'Add condition', 'tags');
      const current = view.read().when.children[0];
      if (current?.kind !== 'group') throw Error('Expected the new group');
      const last = expectDefined(current.children[current.children.length - 1]);
      enter(node(view.host, last.id), 'Condition value', tag);
    }
    select(view.host, 'Add action', 'startTimer');
    for (const mode of ruleCatalog.matches) {
      const button = ruleControl(
        node(view.host, id),
        { all: 'All', any: 'Any', none: 'None' }[mode],
      );
      button.click();
      for (const tags of [[], ['#a'], ['#b'], ['#a', '#b']]) {
        const world = createRuleWorld([fact('task', { tags })], '2026-03-01');
        const expected = { all: tags.length === 2, any: tags.length > 0, none: tags.length === 0 };
        expect(evaluateRule(view.read(), world, 'task').matched).toBe(expected[mode]);
      }
    }
  } finally {
    view.dispose();
  }
});

it('edits the exact related match in either row and preserves empty replacements and capture IDs', () => {
  const sample = expectDefined(ruleExamples[10]);
  const capture = {
    id: 'hit',
    kind: 'predicate',
    field: 'comment',
    op: 'regex',
    value: 'due (.+)',
  } as const;
  const view = editor({
    ...sample,
    when: {
      ...sample.when,
      children: [
        ...sample.when.children,
        {
          id: 'parent',
          kind: 'related',
          relation: 'parent',
          quantifier: 'any',
          where: {
            id: 'children',
            kind: 'related',
            relation: 'children',
            quantifier: 'all',
            where: capture,
          },
        },
      ],
    },
    then: [{ id: 'rewrite', kind: 'replace', conditionId: 'hit', value: '$1' }],
  });
  document.body.append(view.host);
  try {
    const row = () => node(view.host, 'rewrite');
    const where = ruleControl(row(), 'Find in');
    expect(where.textContent).toMatch(/parent.*direct subtasks.*comment/i);
    expect(ruleControl(row(), 'Match mode').textContent).toMatch(/regular expression/i);
    const pattern = enter(row(), 'Find pattern', '(next)');
    expect(ruleControl<HTMLInputElement>(node(view.host, 'hit'), 'Pattern').value).toBe('(next)');
    enter(node(view.host, 'hit'), 'Pattern', 'old (.+)');
    expect(pattern.value).toBe('old (.+)');
    const replacement = enter(row(), 'Replace with', '');
    expect(replacement.placeholder).toMatch(/remove/i);
    expect(view.read().then[0]).toEqual({
      id: 'rewrite',
      kind: 'replace',
      conditionId: 'hit',
      value: '',
    });
    expect(validateRule(view.read())).toEqual([]);
    select(row(), 'Match mode', 'equals');
    expect(ruleControl(row(), 'Match mode').textContent).toMatch(/whole field/i);
    select(row(), 'Match mode', 'contains');
    enter(row(), 'Find text', 'literal');
    expect(ruleControl<HTMLInputElement>(node(view.host, 'hit'), 'Condition value').value).toBe(
      'literal',
    );
    expect(view.read().when.children[0]).toEqual(sample.when.children[0]);
    select(row(), 'Find in', 'capture');
    expect(view.read().then[0]).toMatchObject({ conditionId: 'capture', value: '' });
    expect(ruleControl(row(), 'Find in').textContent).toMatch(/this task.*title/i);
  } finally {
    view.dispose();
    view.host.remove();
  }
});

it.each(['any', 'none'] as const)(
  'adds a related text match from the action without widening an existing %s rule',
  (match) => {
    const sample = expectDefined(ruleExamples[2]);
    const original = { ...sample.when, match };
    const view = editor({ ...sample, when: original });
    document.body.append(view.host);
    try {
      select(view.host, 'Add action', 'replace');
      const actionId = expectDefined(view.read().then.slice(-1)[0]).id;
      const action = () => node(view.host, actionId);
      ruleControl(action(), 'Find in').click();
      let popup = expectDefined(document.querySelector<HTMLElement>('.abyss-rule-picker'));
      select(popup, 'Task source', 'blockers');
      popup = expectDefined(document.querySelector<HTMLElement>('.abyss-rule-picker'));
      ruleControl(popup, 'Description').click();
      enter(action(), 'Find text', 'draft');
      enter(action(), 'Replace with', 'review');
      const rule = view.read();
      expect(rule.when.match).toBe('all');
      expect(rule.when.children[0]).toEqual(original);
      const related = rule.when.children[1];
      expect(related).toMatchObject({
        kind: 'related',
        relation: 'blockers',
        quantifier: 'any',
        where: { field: 'description', op: 'contains', value: 'draft' },
      });
      expect(rule.then.slice(-1)[0]).toMatchObject({
        kind: 'replace',
        conditionId: related?.kind === 'related' ? related.where?.id : '',
        value: 'review',
      });
      expect(rule.then.slice(0, -1)).toEqual(sample.then);
      expect(validateRule(rule)).toEqual([]);
    } finally {
      view.dispose();
      view.host.remove();
    }
  },
);

it('shows the inspector priority flags and names for both conditions and actions', () => {
  const sample = expectDefined(ruleExamples[5]);
  const view = editor({
    ...sample,
    when: {
      ...sample.when,
      children: [{ id: 'p', kind: 'predicate', field: 'priority', op: 'equals', value: 'D' }],
    },
  });
  document.body.append(view.host);
  try {
    for (const [id, label, initial] of [
      ['p', 'Condition value', 'None'],
      ['priority', 'Priority', 'High'],
    ] as const) {
      const row = () => node(view.host, id);
      const trigger = ruleControl(row(), label);
      expect(trigger.textContent).toBe(initial);
      expect(trigger.querySelector('.abyss-priority-option-flag')).not.toBeNull();
      trigger.click();
      const items = [
        ...document.querySelectorAll<HTMLButtonElement>(
          '.abyss-rule-picker .abyss-view-state-option',
        ),
      ];
      expect(items.map((item) => item.textContent)).toEqual([
        'Highest',
        'High',
        'Medium',
        'None',
        'Low',
        'Lowest',
      ]);
      for (const item of items) {
        expect(
          item.querySelector<HTMLElement>('.abyss-priority-option-flag')?.dataset['priority'],
        ).toBe(item.value);
      }
      expectDefined(items.find((item) => item.value === 'E')).click();
      expect(ruleControl(row(), label).textContent).toBe('Low');
      expect(
        ruleControl(row(), label).querySelector<HTMLElement>('.abyss-priority-option-flag')
          ?.dataset['priority'],
      ).toBe('E');
    }
    expect(view.read().then[0]).toMatchObject({ value: 'E' });
    expect(view.read().when.children[0]).toMatchObject({ value: 'E' });
  } finally {
    view.dispose();
    view.host.remove();
  }
});

it('anchors validation by exact nested row and clears only the repaired issue while typing', () => {
  const sample = expectDefined(ruleExamples[0]);
  const view = editor({
    ...sample,
    when: {
      ...sample.when,
      children: [
        {
          id: 'rel',
          kind: 'related',
          quantifier: 'any',
          relation: 'parent',
          where: {
            id: 'p',
            kind: 'predicate',
            field: 'title',
            op: 'regex',
            value: '[',
          },
        },
        { id: 'group', kind: 'group', match: 'all', children: [] },
      ],
    },
    then: [{ id: 'bad', kind: 'addTag', value: '' }],
  });
  document.body.append(view.host);
  try {
    const field = ruleControl<HTMLInputElement>(node(view.host, 'p'), 'Pattern');
    const tag = ruleControl<HTMLInputElement>(node(view.host, 'bad'), 'Tag');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    const description = expectDefined(field.getAttribute('aria-describedby'));
    expect(document.getElementById(description)?.textContent).toMatch(/regular expression/i);
    const issue = ruleControl(node(view.host, 'p'), 'Condition issue');
    expect(ruleControl(node(view.host, 'group'), 'Group issue')).toBeDefined();
    expect(ruleControl(node(view.host, 'bad'), 'Action issue')).toBeDefined();
    issue.click();
    const pop = expectDefined(
      document.getElementById(expectDefined(issue.getAttribute('aria-controls'))),
    );
    expect(pop.getAttribute('role')).toBe('dialog');
    expect(pop.textContent).toMatch(/regular expression/i);
    pop.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.activeElement).toBe(issue);
    expect(pop.isConnected).toBe(false);
    field.focus();
    enter(node(view.host, 'p'), 'Pattern', '.+');
    expect(document.activeElement).toBe(field);
    expect(field.hasAttribute('aria-invalid')).toBe(false);
    expect(field.hasAttribute('aria-describedby')).toBe(false);
    expect(tag.getAttribute('aria-invalid')).toBe('true');
    ruleControl(node(view.host, 'bad'), 'Action issue').click();
    expect(document.querySelector('.abyss-rule-issue-popover')?.textContent).toContain('#review');
    view.dispose();
    expect(document.querySelector('.abyss-rule-issue-popover')).toBeNull();
  } finally {
    view.dispose();
    view.host.remove();
  }
});

it('opens a new replacement with the only matching text condition and asks when there are two', () => {
  const sample = expectDefined(ruleExamples[0]);
  for (const extra of [false, true]) {
    const view = editor({
      ...sample,
      when: {
        ...sample.when,
        children: [
          ...sample.when.children,
          ...(extra
            ? [
                {
                  id: 'notes',
                  kind: 'predicate',
                  field: 'description',
                  op: 'contains',
                  value: 'later',
                } as const,
              ]
            : []),
        ],
      },
    });
    try {
      select(view.host, 'Add action', 'replace');
      expect(view.read().then.slice(-1)[0]).toMatchObject({
        kind: 'replace',
        conditionId: extra ? '' : 'title',
      });
      if (!extra)
        expect(ruleControl<HTMLInputElement>(view.host, 'Find text').value).toBe('прочитать');
    } finally {
      view.dispose();
    }
  }
});

it('preserves nesting and node budgets when adding a text match from the action', () => {
  const sample = expectDefined(ruleExamples[0]);
  let nested: RuleCondition = {
    id: 'last',
    kind: 'related',
    relation: 'parent',
    quantifier: 'any',
  };
  for (let i = 2; i < ruleCatalog.limits.depth; i++) {
    nested = {
      id: String(i),
      kind: 'related',
      relation: 'parent',
      quantifier: 'any',
      where: nested,
    };
  }
  const view = editor({
    ...sample,
    when: { ...sample.when, match: 'none', children: [nested] },
    then: [{ id: 'a', kind: 'replace', conditionId: '', value: '' }],
  });
  const button = ruleControl(view.host, 'Find in');
  try {
    button.click();
    expect(ruleControl<HTMLButtonElement>(document, 'Add a text condition').disabled).toBe(true);
    expect(view.read().when.children).toEqual([nested]);
  } finally {
    view.dispose();
  }

  const children = Array.from(
    { length: ruleCatalog.limits.nodes - 2 },
    (_, i) =>
      ({
        id: `c${String(i)}`,
        kind: 'predicate',
        field: 'priority',
        op: 'equals',
        value: 'D',
      }) as const,
  );
  const last = editor({
    ...sample,
    when: { ...sample.when, children },
    then: [{ id: 'a', kind: 'replace', conditionId: '', value: '' }],
  });
  try {
    ruleControl(last.host, 'Find in').click();
    const picker = expectDefined(document.querySelector<HTMLElement>('.abyss-rule-picker'));
    expect(picker.querySelector('[data-rule-control="Task source"]')).toBeNull();
    ruleControl(picker, 'Title').click();
    enter(node(last.host, 'a'), 'Find text', 'draft');
    expect(validateRule(last.read())).toEqual([]);
  } finally {
    last.dispose();
  }
});

it('retains the selected capture and replacement when the current action kind is chosen again', () => {
  const view = editor(10);
  const original = view.read();
  try {
    select(view.host, 'Action', 'replace');
    expect(view.read()).toEqual(original);
  } finally {
    view.dispose();
  }
});

it('retains the typed day window when its current comparison is selected again', () => {
  const view = editor({
    ...expectDefined(ruleExamples[0]),
    when: {
      id: 'when',
      kind: 'group',
      match: 'all',
      children: [{ id: 'window', kind: 'predicate', field: 'due', op: 'withinNext', value: 2 }],
    },
  });
  try {
    enter(view.host, 'Condition value', '12');
    select(view.host, 'Condition operator', 'withinNext');
    expect(view.read().when.children[0]).toMatchObject({ value: 12 });
  } finally {
    view.dispose();
  }
});

it('keeps the fixed day and offset on reselection and preserves the date field between task and parent', () => {
  const view = editor(13);
  try {
    select(view.host, 'Date source', 'fixed');
    enter(view.host, 'Fixed date', '2027-01-02');
    enter(view.host, 'Day offset', '-3');
    select(view.host, 'Date source', 'fixed');
    expect(view.read().then[0]).toMatchObject({
      source: { source: 'fixed', day: '2027-01-02', offset: -3 },
    });
    select(view.host, 'Date source', 'task');
    select(view.host, 'Source date field', 'scheduled');
    select(view.host, 'Date source', 'parent');
    expect(view.read().then[0]).toMatchObject({
      source: { source: 'parent', field: 'scheduled', offset: -3 },
    });
  } finally {
    view.dispose();
  }
});

it('retains the live search text when the condition operator or relationship changes', () => {
  const view = editor(10);
  document.body.append(view.host);
  try {
    enter(node(view.host, 'correction'), 'Find pattern', 'urgent (.+)');
    select(node(view.host, 'capture'), 'Condition operator', 'contains');
    expect(ruleControl<HTMLInputElement>(view.host, 'Find text').value).toBe('urgent (.+)');
    enter(node(view.host, 'correction'), 'Find text', 'Friday');
    ruleControl(node(view.host, 'capture'), 'Condition field').click();
    const picker = expectDefined(document.querySelector<HTMLElement>('.abyss-rule-picker'));
    select(picker, 'Task source', 'parent');
    ruleControl(picker, 'Title').click();
    expect(view.read().when.children[0]).toMatchObject({
      kind: 'related',
      relation: 'parent',
      where: { id: 'capture', op: 'contains', value: 'Friday' },
    });
    expect(ruleControl(node(view.host, 'correction'), 'Find in').textContent).toMatch(
      /parent.*title/i,
    );
  } finally {
    view.dispose();
    view.host.remove();
  }
});

it('round-trips multi-line description matches and replacement text without flattening either', () => {
  const view = editor({
    ...expectDefined(ruleExamples[10]),
    when: {
      id: 'when',
      kind: 'group',
      match: 'all',
      children: [
        {
          id: 'p',
          kind: 'predicate',
          field: 'description',
          op: 'contains',
          value: 'draft\nversion',
        },
      ],
    },
    then: [{ id: 'changes', kind: 'replace', conditionId: 'p', value: 'ready\ntoday' }],
  });
  const a = node(view.host, 'changes');
  try {
    expect(ruleControl<HTMLTextAreaElement>(a, 'Replace with').value).toBe('ready\ntoday');
    const when = ruleControl<HTMLTextAreaElement>(node(view.host, 'p'), 'Condition value');
    expect(when.value).toBe('draft\nversion');
    expect(ruleControl<HTMLTextAreaElement>(a, 'Find text').value).toBe('draft\nversion');
    enter(a, 'Find text', 'due\nFriday');
    enter(a, 'Replace with', 'done\nFriday');
    expect(when.value).toBe('due\nFriday');
    expect(view.read().when.children[0]).toMatchObject({ value: 'due\nFriday' });
    expect(view.read().then[0]).toMatchObject({ value: 'done\nFriday' });
  } finally {
    view.dispose();
  }
});

it('points an unbound replacement to its source and a bad template to the missing capture', () => {
  const view = editor(10);
  document.body.append(view.host);
  try {
    const row = () => node(view.host, 'correction');
    enter(row(), 'Replace with', '$2');
    ruleControl(row(), 'Action issue').click();
    expect(document.querySelector('.abyss-rule-issue-popover')?.textContent).toMatch(
      /capture group.*search pattern/i,
    );
    const remove = ruleControl(node(view.host, 'capture'), 'Remove condition');
    remove.click();
    ruleControl(row(), 'Action issue').click();
    expect(document.querySelector('.abyss-rule-issue-popover')?.textContent).toMatch(/find in/i);
  } finally {
    view.dispose();
    view.host.remove();
  }
});

it('preserves line breaks when setting a description and reopening the action', () => {
  const view = editor(0);
  select(view.host, 'Action', 'setText');
  select(view.host, 'Text field', 'description');
  enter(view.host, 'New text', 'First line\nSecond line');
  expect(view.read().then[0]).toMatchObject({
    field: 'description',
    value: 'First line\nSecond line',
  });
  const reopened = editor(view.read());
  expect(ruleControl<HTMLTextAreaElement>(reopened.host, 'New text').value).toBe(
    'First line\nSecond line',
  );
  select(reopened.host, 'Text field', 'title');
  expect(validateRule(reopened.read())).toMatchObject([
    { path: 'then[0]', message: expect.stringMatching(/title.*single line/iu) as unknown },
  ]);
  expect(ruleControl<HTMLTextAreaElement>(reopened.host, 'New text').value).toBe(
    'First line\nSecond line',
  );
  enter(reopened.host, 'New text', 'One line');
  expect(validateRule(reopened.read())).toEqual([]);
});

it.each([
  { field: 'childCount', op: 'equals' },
  { field: 'commentCount', op: 'greater' },
  { field: 'due', op: 'withinNext' },
] as const)(
  'keeps an empty $field comparison invalid until an explicit zero is entered',
  ({ field, op }) => {
    const view = editor({
      ...expectDefined(ruleExamples[0]),
      when: {
        id: 'when',
        kind: 'group',
        match: 'all',
        children: [{ id: 'p', kind: 'predicate', field, op, value: 1 } as RuleCondition],
      },
    });
    const fieldEl = enter(view.host, 'Condition value', '');
    expect(fieldEl.getAttribute('aria-invalid')).toBe('true');
    expect(validateRule(view.read())).toMatchObject([{ path: 'when.children[0]' }]);
    const reopened = editor(view.read());
    expect(ruleControl<HTMLInputElement>(reopened.host, 'Condition value').value).toBe('');
    enter(reopened.host, 'Condition value', '0');
    expect(validateRule(reopened.read())).toEqual([]);
    expect(reopened.read().when.children[0]).toMatchObject({ value: 0 });
  },
);

it('explains which actions a root task skips when archive is moved before them', () => {
  const view = editor({
    ...expectDefined(ruleExamples[0]),
    then: [
      { id: 'tag', kind: 'addTag', value: '#finished' },
      { id: 'move', kind: 'archive' },
    ],
  });
  const advice = () => node(view.host, 'move').querySelector('.abyss-rule-line')?.textContent;
  expect(advice()).not.toMatch(/later actions/iu);
  moveDown(node(view.host, 'tag'));
  expect(advice()).toMatch(/root tasks.*later actions/iu);
  expect(validateRule(view.read())).toEqual([]);
  moveDown(node(view.host, 'move'));
  expect(advice()).not.toMatch(/later actions/iu);
});
