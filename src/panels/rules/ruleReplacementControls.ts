import { uiFragment, uiText } from '../../languages/messages';
import type {
  RuleAction,
  RuleDefinition,
  RuleRelation,
  RuleTextField,
} from '../../rules/ruleSchema';
import {
  choiceButton,
  displayChoice,
  type RuleChoicePicker,
  type RulePickerPage,
} from './ruleChoicePicker';
import type { RuleFormOptions } from './RuleForm';
import { addButton, input, ruleLabel } from './ruleFormControls';
import {
  changeCondition,
  isTextMatch,
  requireTextMatch,
  textConditions,
  textMatchCapacity,
  type TextCondition,
} from './ruleFormModel';
import { showTextFieldPicker } from './ruleFormPicker';

type Replace = Extract<RuleAction, { kind: 'replace' }>;
const matchModes = () =>
  [
    { value: 'contains', label: uiText('literalText') },
    { value: 'equals', label: uiText('wholeField') },
    { value: 'regex', label: uiText('regularExpression') },
  ] as const;
function location({ relations, predicate }: TextCondition): string {
  const parts = relations.map((r) => {
    const name =
      r.relation === 'descendants'
        ? uiFragment('descendantTasks')
        : ruleLabel(r.relation).toLowerCase();
    return `${ruleLabel(r.quantifier)} ${name}`;
  });
  return [...(parts.length > 0 ? parts : [uiText('thisTask')]), ruleLabel(predicate.field)].join(
    ' › ',
  );
}
function field(host: HTMLElement, label: string): HTMLElement {
  const wrapper = host.createDiv({ cls: 'abyss-rule-replacement-field' });
  wrapper.createSpan({
    cls: 'abyss-rule-hint',
    text: label,
    attr: { 'aria-hidden': 'true' },
  });
  return wrapper;
}
function bindCapture(
  rule: RuleDefinition,
  actionId: string,
  conditionId: string,
): readonly RuleAction[] {
  return rule.then.map((a) =>
    a.id === actionId && a.kind === 'replace' ? { ...a, conditionId } : a,
  );
}
function createMatch(
  options: RuleFormOptions,
  actionId: string,
  target: RuleTextField,
  scope: 'self' | RuleRelation,
): void {
  const rule = options.read();
  const related = scope !== 'self';
  if (textMatchCapacity(rule.when) < (related ? 2 : 1)) return;
  const predicate = {
    id: options.id(),
    kind: 'predicate',
    field: target,
    op: 'contains',
    value: '',
  } as const;
  const condition = related
    ? {
        id: options.id(),
        kind: 'related' as const,
        relation: scope,
        quantifier: 'any' as const,
        where: predicate,
      }
    : predicate;
  const when = requireTextMatch(rule.when, condition, () => options.id());
  options.change({ ...rule, when, then: bindCapture(rule, actionId, predicate.id) }, true);
}
function showSources(page: RulePickerPage, a: Replace, options: RuleFormOptions): void {
  const { when } = options.read();
  const captures = textConditions(when);
  const remaining = textMatchCapacity(when);
  const add = (): void => {
    showTextFieldPicker(page, remaining >= 2, (target, scope) => {
      createMatch(options, a.id, target, scope);
    });
  };
  if (captures.length === 0 && remaining > 0) {
    add();
    return;
  }
  page.show({
    label: uiText('findIn'),
    value: a.conditionId,
    options: captures.map((capture) => ({
      value: capture.predicate.id,
      label: `${ruleLabel(capture.predicate.op)} “${capture.predicate.value}”`,
      section: location(capture),
    })),
    controls: (host) => {
      const unavailable = remaining > 0 ? undefined : uiText('conditionLimitReached');
      addButton(host, uiText('addATextCondition'), unavailable).onclick = add;
    },
    change: (conditionId) => {
      page.close();
      const rule = options.read();
      options.change({ ...rule, then: bindCapture(rule, a.id, conditionId) }, true);
    },
  });
}
interface MatchEdit {
  op?: 'contains' | 'regex' | 'equals';
  value?: string;
}
function editMatch(options: RuleFormOptions, id: string, patch: MatchEdit): void {
  const rule = options.read();
  const when = changeCondition(rule.when, id, (c) =>
    c.kind === 'predicate' && isTextMatch(c) ? { ...c, ...patch } : c,
  );
  if (when?.kind === 'group') options.change({ ...rule, when }, patch.op !== undefined);
}
function renderFind(
  host: HTMLElement,
  capture: TextCondition,
  picker: RuleChoicePicker,
  options: RuleFormOptions,
): void {
  const p = capture.predicate;
  picker.select(field(host, uiText('matchMode')), uiText('matchMode'), {
    value: p.op,
    options: matchModes(),
    change: (op) => {
      editMatch(options, p.id, { op });
    },
  });
  const label = p.op === 'regex' ? uiText('findPattern') : uiText('findText');
  const search = input(field(host, label), label, {
    value: p.value,
    multiline: p.field !== 'title',
    change: (value) => {
      editMatch(options, p.id, { value });
    },
  });
  search.dataset['ruleTextMatch'] = p.id;
}

export function renderReplacement(
  row: HTMLElement,
  a: Replace,
  picker: RuleChoicePicker,
  options: RuleFormOptions,
): void {
  const host = row.createDiv({ cls: 'abyss-rule-replacement' });
  const select = choiceButton(field(host, uiText('findIn')), uiText('findIn'));
  const capture = textConditions(options.read().when).find((c) => c.predicate.id === a.conditionId);
  displayChoice(
    select,
    a.conditionId,
    capture === undefined ? uiText('chooseAFieldLabel') : location(capture),
  );
  picker.bind(select, (page) => {
    showSources(page, a, options);
  });
  if (capture !== undefined) renderFind(host, capture, picker, options);
  input(field(host, uiText('replaceWith')), uiText('replaceWith'), {
    value: a.value,
    placeholder: uiText('leaveEmptyToRemove'),
    multiline: capture?.predicate.field !== 'title',
    change: (value) => {
      const rule = options.read();
      const then = rule.then.map((old) =>
        old.id === a.id && old.kind === 'replace' ? { ...old, value } : old,
      );
      options.change({ ...rule, then }, false);
    },
  });
}
