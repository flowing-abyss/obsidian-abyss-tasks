import { expect } from 'vitest';
import {
  renderRuleForm,
  type RuleFormOptions,
  type RuleFormView,
} from '../../src/panels/rules/RuleForm';
import { readRuleFile } from '../../src/rules/ruleFile';
import {
  exampleRuleStatuses,
  type RuleAction,
  type RuleCondition,
  type RuleDateSource,
  type RuleDefinition,
} from '../../src/rules/ruleSchema';
import { validateRule } from '../../src/rules/ruleValidation';
import { expectDefined } from '../helpers';
import { pickRuleValue, ruleControl } from './ruleControl';

const actionInputs = {
  addTag: 'Tag',
  removeTag: 'Tag',
  setPriority: 'Priority',
  setTime: 'Time',
  setDuration: 'Duration in minutes',
};

export function mountRuleForm(
  initial: RuleDefinition,
  {
    statuses = () => exampleRuleStatuses,
    id = () => crypto.randomUUID(),
  }: Partial<Pick<RuleFormOptions, 'statuses' | 'id'>> = {},
) {
  const host = document.createElement('div');
  let rule = structuredClone(initial);
  let view: RuleFormView | undefined;
  function render(): void {
    view?.dispose();
    view = renderRuleForm(host, {
      read: () => rule,
      statuses,
      id,
      change(next, structural) {
        rule = next;
        if (structural) render();
        else view?.refresh(validateRule(rule, statuses()));
      },
    });
  }
  render();
  return { host, read: () => rule, dispose: () => view?.dispose() };
}

/** Rebuild the clause under test through the mounted form, then reopen its saved definition. */
export function authoredRule(expected: RuleDefinition, clause: 'when' | 'then'): RuleDefinition {
  let nextId = '';
  let editing: string | undefined;
  const { host, read, dispose } = mountRuleForm(
    {
      ...expected,
      when: clause === 'when' ? { ...expected.when, children: [] } : expected.when,
      then: clause === 'then' ? [] : expected.then,
    },
    { id: () => nextId },
  );
  function set(label: string, value: string | number | boolean): void {
    const row =
      editing === undefined
        ? host
        : expectDefined(
            host.querySelector<HTMLElement>(`[data-rule-node="${CSS.escape(editing)}"]`),
          );
    const element = ruleControl(row, label);
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      element.value = String(value);
      element.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      pickRuleValue(row, label, String(value));
    }
  }
  function date(source: RuleDateSource): void {
    set('Date source', source.source);
    if (source.source === 'fixed') set('Fixed date', source.day);
    if (source.source === 'task' || source.source === 'parent')
      set('Source date field', source.field);
    if (source.offset !== undefined) set('Day offset', source.offset);
  }
  function condition(c: RuleCondition, parent?: string): void {
    nextId = c.id;
    editing = parent;
    if (c.kind === 'group')
      throw Error('A catalog condition must specify the field or relation under test');
    set(
      parent === undefined ? 'Add condition' : 'Filter related tasks',
      c.kind === 'related' ? 'related' : c.field,
    );
    editing = c.id;
    if (c.kind === 'related') {
      set('Related tasks', c.relation);
      set('Matching related tasks', c.quantifier);
      if (c.where !== undefined) condition(c.where, c.id);
      return;
    }
    set('Condition operator', c.op);
    if (typeof c.value === 'object') date(c.value);
    else if (c.value !== undefined) set(c.op === 'regex' ? 'Pattern' : 'Condition value', c.value);
  }
  function action(a: RuleAction): void {
    nextId = a.id;
    editing = undefined;
    set('Add action', a.kind);
    editing = a.id;
    if (a.kind === 'setDate') {
      date(a.source);
      set('Date field', a.field);
      set('Date mode', a.mode);
    } else if (a.kind === 'setText') {
      set('New text', a.value);
      set('Text field', a.field);
    } else if (a.kind === 'setStatus') {
      set('Status target', a.target);
      set(
        'Desired status',
        typeof a.value === 'string' ? `symbol:${a.value}` : `category:${a.value.defaultFor}`,
      );
    } else if (a.kind === 'replace') {
      set('Find in', a.conditionId);
      set('Replace with', a.value);
    } else if (a.kind === 'clear') set('Field to clear', a.field);
    else if ('value' in a) set(actionInputs[a.kind], a.value);
    else a.kind satisfies 'copyParentTags' | 'startTimer' | 'stopTimer' | 'archive';
  }
  try {
    if (clause === 'then') expected.then.forEach(action);
    else for (const c of expected.when.children) condition(c);
    const bytes = JSON.stringify({
      version: 1,
      groups: [],
      rules: [{ definition: read(), enabled: false, revision: 1, runCount: 0 }],
    });
    const result = expectDefined(readRuleFile(bytes).rules[0]).definition;
    expect(result).toMatchObject(expected);
    expect(validateRule(result, exampleRuleStatuses)).toEqual([]);
    return result;
  } finally {
    dispose();
  }
}
