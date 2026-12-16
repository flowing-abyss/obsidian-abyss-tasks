import { uiText } from '../../languages/messages';
import { newRuleAction, newRulePredicate } from '../../rules/ruleDraft';
import { moveRuleItem, type RuleOrderSide } from '../../rules/ruleOrder';
import {
  ruleCatalog,
  type RuleAction,
  type RuleCondition,
  type RuleDefinition,
  type RuleGroup,
  type RuleIssue,
  type RulePredicate,
  type RuleRelated,
  type RuleStatusCatalog,
} from '../../rules/ruleSchema';
import type { RuleRunIssue } from '../../rules/RulesRuntime';
import { rulePredicates, validateRule } from '../../rules/ruleValidation';
import type { InteractionOwnershipPort } from '../../ui/interactionOwnership';
import { ViewModeSwitcher } from '../../ui/ViewModeSwitcher';
import { choiceButton, displayChoice, RuleChoicePicker } from './ruleChoicePicker';
import { addButton, choices, icon, ruleLabel } from './ruleFormControls';
import { RuleFormFeedback } from './ruleFormFeedback';
import { changeCondition, group, nodeCount, operatorValue, textConditions } from './ruleFormModel';
import { showFieldPicker } from './ruleFormPicker';
import { RuleReorder } from './RuleReorder';
import { renderReplacement } from './ruleReplacementControls';
import { actionValue, predicateValue } from './ruleValueControls';

export interface RuleFormOptions {
  readonly initialIssues?: readonly RuleIssue[];
  readonly ownership?: InteractionOwnershipPort | undefined;
  read(): RuleDefinition;
  statuses(): RuleStatusCatalog;
  id(): string;
  change(rule: RuleDefinition, structure: boolean): void;
}
const kinds = Object.keys(ruleCatalog.actions) as Array<keyof typeof ruleCatalog.actions>;
interface Position {
  depth: number;
  path: string;
}
interface FieldEdit {
  predicate: RulePredicate;
  related: RuleRelated | undefined;
}
type Edit = (c: RuleCondition) => RuleCondition | undefined;
function moveById<T extends { id: string }>(
  items: readonly T[],
  id: string,
  anchor: string,
  side: RuleOrderSide,
): readonly T[] {
  return moveRuleItem(
    items,
    items.find((item) => item.id === id),
    items.find((item) => item.id === anchor),
    side,
  );
}
class RuleForm {
  readonly feedback: RuleFormFeedback;
  private readonly remaining_abyssPrivate: number;
  private readonly picker_abyssPrivate: RuleChoicePicker;
  constructor(
    private readonly options_abyssPrivate: RuleFormOptions,
    private readonly order: RuleReorder,
  ) {
    this.feedback = new RuleFormFeedback(options_abyssPrivate.ownership);
    this.picker_abyssPrivate = new RuleChoicePicker(options_abyssPrivate.ownership);
    this.remaining_abyssPrivate =
      ruleCatalog.limits.nodes - nodeCount(options_abyssPrivate.read().when);
  }
  private unavailable_abyssPrivate(depth: number): string | undefined {
    if (depth >= ruleCatalog.limits.depth) return uiText('maximumNestingDepthReached');
    if (this.remaining_abyssPrivate <= 0) return uiText('maximumConditionCountReached');
    return undefined;
  }
  private edit_abyssPrivate(id: string, change: Edit, structure = true): void {
    const original = this.options_abyssPrivate.read(),
      when = changeCondition(original.when, id, change);
    if (when?.kind === 'group') this.options_abyssPrivate.change({ ...original, when }, structure);
  }
  closePicker(): void {
    this.picker_abyssPrivate.close();
  }
  private fieldPicker_abyssPrivate(
    button: HTMLButtonElement,
    depth: number,
    mode: FieldEdit | 'add' | 'filter',
    choose: (condition: RuleCondition) => void,
  ): void {
    const edit = typeof mode === 'object' ? mode : undefined;
    const related = edit?.related;
    this.picker_abyssPrivate.bind(button, (page) => {
      const replace =
        edit === undefined
          ? undefined
          : rulePredicates(this.options_abyssPrivate.read().when).find(
              (p) => p.id === edit.predicate.id,
            );
      showFieldPicker(page, {
        field: replace?.field,
        source: related?.relation ?? 'self',
        canScope:
          related !== undefined ||
          (depth < ruleCatalog.limits.depth &&
            this.remaining_abyssPrivate >= (replace === undefined ? 2 : 1)),
        canGroup:
          mode === 'filter' && depth < ruleCatalog.limits.depth && this.remaining_abyssPrivate >= 2,
        choose: (entry, scope) => {
          const opts = this.options_abyssPrivate,
            id = replace?.id ?? opts.id();
          if (entry === 'group') choose(group(id));
          else if (entry === 'related')
            choose({ id, kind: 'related', relation: 'parent', quantifier: 'any' });
          else {
            const predicate =
              replace?.field === entry ? replace : newRulePredicate(id, entry, opts.statuses());
            if (scope === 'self') choose(predicate);
            else {
              const owner = related ?? {
                id: opts.id(),
                kind: 'related' as const,
                quantifier: 'any' as const,
              };
              choose({ ...owner, relation: scope, where: predicate });
            }
          }
        },
      });
    });
  }
  private remove_abyssPrivate(row: HTMLElement, c: RuleCondition): void {
    icon(row, uiText('removeCondition'), {
      icon: 'x',
      click: () => {
        this.edit_abyssPrivate(c.id, () => undefined);
      },
    });
  }
  private predicate(
    row: HTMLElement,
    p: RulePredicate,
    depth: number,
    related?: RuleRelated,
  ): void {
    const field = choiceButton(row, uiText('conditionField'));
    displayChoice(field, p.field, ruleLabel(p.field));
    this.fieldPicker_abyssPrivate(field, depth, { predicate: p, related }, (next) => {
      this.edit_abyssPrivate(related?.id ?? p.id, () => next);
    });
    this.picker_abyssPrivate.select(row, uiText('conditionOperator'), {
      options: choices(ruleCatalog.fields[p.field]),
      value: p.op,
      change: (op) => {
        this.edit_abyssPrivate(p.id, (current) =>
          current.kind === 'predicate'
            ? operatorValue(current, op, this.options_abyssPrivate.statuses())
            : current,
        );
      },
    });
    predicateValue(row, p, {
      picker: this.picker_abyssPrivate,
      statuses: () => this.options_abyssPrivate.statuses(),
      change: (patch, structure = false) => {
        this.edit_abyssPrivate(
          p.id,
          (current) => ({ ...current, ...patch }) as RulePredicate,
          structure,
        );
      },
    });
  }
  private related(row: HTMLElement, c: RuleRelated): void {
    this.picker_abyssPrivate.select(row, uiText('matchingRelatedTasks'), {
      options: choices(ruleCatalog.quantifiers),
      value: c.quantifier,
      change: (quantifier) => {
        this.edit_abyssPrivate(c.id, (current) => ({ ...current, quantifier }));
      },
    });
    this.picker_abyssPrivate.select(row, uiText('relatedTasks'), {
      options: choices(ruleCatalog.relations),
      value: c.relation,
      change: (relation) => {
        this.edit_abyssPrivate(c.id, (current) => ({ ...current, relation }));
      },
    });
  }
  private condition_abyssPrivate(
    host: HTMLElement,
    c: RuleCondition,
    pos: Position,
    parent?: RuleRelated,
  ): void {
    const { depth, path } = pos;
    if (c.kind === 'group') {
      this.conditions(host, c, pos);
      return;
    }
    const block = host.createDiv({
      cls: 'abyss-rule-expression',
      attr: { 'data-rule-node': c.id },
    });
    const line = block.createDiv({ cls: 'abyss-rule-clause' });
    const row = line.createDiv({ cls: 'abyss-rule-line' });
    if (c.kind === 'predicate') this.predicate(row, c, depth, parent);
    else this.related(row, c);
    this.feedback.register(path, line, uiText('conditionIssue'), [
      ...row.querySelectorAll<HTMLElement>('[data-rule-control]'),
    ]);
    this.remove_abyssPrivate(line, c);
    if (c.kind === 'predicate') return;
    block.addClass('abyss-rule-clauses');
    const child = block.createDiv({ cls: 'abyss-rule-nested' });
    if (c.where === undefined) {
      const filter = addButton(
        child,
        uiText('filterRelatedTasks'),
        this.unavailable_abyssPrivate(depth),
      );
      this.fieldPicker_abyssPrivate(filter, depth + 1, 'filter', (where) => {
        this.edit_abyssPrivate(c.id, (current) => ({ ...current, where }));
      });
    } else
      this.condition_abyssPrivate(child, c.where, { depth: depth + 1, path: `${path}.where` }, c);
  }
  conditions(host: HTMLElement, g: RuleGroup, { depth, path }: Position): void {
    const root = depth === 1;
    const section = host.createDiv({
      cls: root ? 'abyss-rule-section' : 'abyss-rule-nested',
      attr: { 'data-rule-node': g.id },
    });
    if (root)
      section.createDiv({ cls: 'abyss-rule-heading' }).createEl('h3', { text: uiText('when') });
    const body = section.createDiv({ cls: 'abyss-rule-clauses' });
    const heading = body.createDiv({ cls: 'abyss-rule-clause' });
    const modes = new ViewModeSwitcher(
      heading,
      uiText('matchConditions'),
      ruleCatalog.matches.map((value) => ({ value, label: ruleLabel(value) })),
      {
        family: 'abyss-rule-match',
        groupTooltip: false,
        onSelect: (match) => {
          this.edit_abyssPrivate(g.id, (c) => ({ ...c, match }));
        },
      },
    );
    modes.update(g.match);
    for (const button of modes.element.querySelectorAll('button'))
      button.dataset['ruleControl'] = button.textContent;
    if (!root) this.remove_abyssPrivate(heading, g);
    g.children.forEach((item, index) => {
      this.condition_abyssPrivate(body, item, {
        depth: depth + 1,
        path: `${path}.children[${String(index)}]`,
      });
    });
    this.order.bind(
      [...body.querySelectorAll<HTMLElement>(':scope > [data-rule-node]')],
      uiText('condition'),
      (id, anchor, side) => {
        this.edit_abyssPrivate(g.id, (current) =>
          current.kind === 'group'
            ? { ...current, children: moveById(current.children, id, anchor, side) }
            : current,
        );
      },
    );
    const add = body.createDiv({ cls: 'abyss-rule-line' });
    const append = (c: RuleCondition): void => {
      this.edit_abyssPrivate(g.id, (current) =>
        current.kind === 'group' ? { ...current, children: [...current.children, c] } : current,
      );
    };
    const addCondition = addButton(
      add,
      uiText('addCondition'),
      this.unavailable_abyssPrivate(depth),
    );
    this.fieldPicker_abyssPrivate(addCondition, depth + 1, 'add', append);
    this.feedback.register(path, heading, uiText('groupIssue'), [modes.element, addCondition]);
    const unavailable =
      this.unavailable_abyssPrivate(depth + 1) ??
      (this.remaining_abyssPrivate < 2 ? uiText('maximumConditionCountReached') : undefined);
    addButton(add, uiText('addGroup'), unavailable).onclick = () => {
      append(group(this.options_abyssPrivate.id()));
    };
  }
  private actionsChanged_abyssPrivate(then: readonly RuleAction[], structure = true): void {
    this.options_abyssPrivate.change({ ...this.options_abyssPrivate.read(), then }, structure);
  }
  private newAction(id: string, kind: RuleAction['kind']): RuleAction {
    const options = this.options_abyssPrivate;
    const action = newRuleAction(id, kind, options.statuses());
    if (action.kind !== 'replace') return action;
    const [first, second] = textConditions(options.read().when);
    return first !== undefined && second === undefined
      ? { ...action, conditionId: first.predicate.id }
      : action;
  }
  private action(host: HTMLElement, a: RuleAction, index: number): void {
    const line = host.createDiv({ cls: 'abyss-rule-clause', attr: { 'data-rule-node': a.id } });
    const row = line.createDiv({ cls: 'abyss-rule-line' });
    if (this.options_abyssPrivate.read().then.length > 1)
      row.createSpan({
        cls: 'abyss-rule-hint',
        text: String(index + 1),
        attr: { 'aria-hidden': 'true' },
      });
    const edit = (update: (current: RuleAction) => RuleAction, structure = false): void => {
      this.actionsChanged_abyssPrivate(
        this.options_abyssPrivate
          .read()
          .then.map((old) => (old.id === a.id && old.kind === a.kind ? update(old) : old)),
        structure,
      );
    };
    this.picker_abyssPrivate.select(row, uiText('action'), {
      options: choices(kinds),
      value: a.kind,
      change: (kind) => {
        if (kind !== a.kind) edit(() => this.newAction(a.id, kind), true);
      },
    });
    if (a.kind === 'replace')
      renderReplacement(row, a, this.picker_abyssPrivate, this.options_abyssPrivate);
    else
      actionValue(row, a, {
        picker: this.picker_abyssPrivate,
        statuses: () => this.options_abyssPrivate.statuses(),
        change: (patch, structure) => {
          edit((current) => Object.assign({}, current, patch), structure);
        },
      });
    if (a.kind === 'archive' && index < this.options_abyssPrivate.read().then.length - 1)
      row.createSpan({
        cls: 'abyss-rule-hint',
        text: uiText('archivedRootTasksSkipLaterActionsMove'),
      });
    this.feedback.register(`then[${String(index)}]`, line, uiText('actionIssue'), [
      ...row.querySelectorAll<HTMLElement>('[data-rule-control]'),
    ]);
    icon(line, uiText('removeAction'), {
      icon: 'x',
      click: () => {
        this.actionsChanged_abyssPrivate(
          this.options_abyssPrivate.read().then.filter((item) => item.id !== a.id),
        );
      },
    });
  }
  actions(host: HTMLElement): void {
    const section = host.createDiv({ cls: 'abyss-rule-section' });
    section.createDiv({ cls: 'abyss-rule-heading' }).createEl('h3', { text: uiText('then') });
    const body = section.createDiv({ cls: 'abyss-rule-clauses' });
    const actions = this.options_abyssPrivate.read().then;
    actions.forEach((a, i) => {
      this.action(body, a, i);
    });
    this.order.bind(
      [...body.querySelectorAll<HTMLElement>(':scope > [data-rule-node]')],
      uiText('action'),
      (id, anchor, side) => {
        this.actionsChanged_abyssPrivate(
          moveById(this.options_abyssPrivate.read().then, id, anchor, side),
        );
      },
    );
    const addRow = body.createDiv({ cls: 'abyss-rule-line' });
    const add = addButton(
      addRow,
      uiText('addAction'),
      actions.length >= ruleCatalog.limits.actions
        ? uiText('maximumActionCountReached')
        : undefined,
    );
    this.feedback.register('then', addRow, uiText('actionsIssue'), [add]);
    this.picker_abyssPrivate.bind(add, (page) => {
      page.show({
        label: uiText('addAction'),
        search: { label: uiText('searchActions') },
        value: '',
        options: choices(kinds),
        change: (kind) => {
          page.close();
          this.actionsChanged_abyssPrivate([
            ...this.options_abyssPrivate.read().then,
            this.newAction(this.options_abyssPrivate.id(), kind),
          ]);
        },
      });
    });
  }
}
export interface RuleFormView {
  refresh(issues: readonly RuleIssue[], notices?: readonly RuleRunIssue[]): void;
  dispose(): void;
}
export function renderRuleForm(
  host: HTMLElement,
  options: RuleFormOptions,
  sharedOrder?: RuleReorder,
): RuleFormView {
  host.empty();
  const order = sharedOrder ?? new RuleReorder(host);
  const form = new RuleForm(options, order);
  form.conditions(host, options.read().when, { depth: 1, path: 'when' });
  form.actions(host);
  const fields = [
    ...host.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-rule-text-match]'),
  ];
  const view: RuleFormView = {
    refresh(issues, notices = []) {
      form.feedback.update(issues, notices);
      if (fields.length === 0) return;
      const values = new Map(
        textConditions(options.read().when).map(({ predicate: p }) => [p.id, p.value]),
      );
      for (const field of fields) {
        const value = values.get(field.dataset['ruleTextMatch'] ?? '');
        if (value !== undefined && value !== field.value) field.value = value;
      }
    },
    dispose() {
      form.feedback.dispose();
      form.closePicker();
      if (sharedOrder === undefined) order.dispose();
      else order.clear();
    },
  };
  view.refresh(options.initialIssues ?? validateRule(options.read(), options.statuses()));
  return view;
}
