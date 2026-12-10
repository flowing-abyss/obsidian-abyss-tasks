import { newRuleAction, newRulePredicate } from '../../rules/ruleDraft';
import {
  ruleCatalog,
  type RuleAction,
  type RuleCondition,
  type RuleDefinition,
  type RuleGroup,
  type RulePredicate,
  type RuleRelated,
  type RuleStatusCatalog,
} from '../../rules/ruleSchema';
import { ViewModeSwitcher } from '../../ui/ViewModeSwitcher';
import { choiceButton, displayChoice, RuleChoicePicker } from './ruleChoicePicker';
import { addButton, choices, icon, ruleLabel } from './ruleFormControls';
import { changeCondition, group, operatorValue } from './ruleFormModel';
import { showFieldPicker } from './ruleFormPicker';
import { actionValue, predicateValue } from './ruleValueControls';

export interface RuleFormOptions {
  read(): RuleDefinition;
  statuses(): RuleStatusCatalog;
  id(): string;
  change(rule: RuleDefinition, structure: boolean): void;
}
const kinds = Object.keys(ruleCatalog.actions) as Array<keyof typeof ruleCatalog.actions>;
interface FieldEdit {
  predicate: RulePredicate;
  related: RuleRelated | undefined;
}
type Edit = (c: RuleCondition) => RuleCondition | undefined;
function nodeCount(c: RuleCondition): number {
  if (c.kind === 'group') return c.children.reduce((sum, child) => sum + nodeCount(child), 1);
  if (c.kind === 'related' && c.where !== undefined) return 1 + nodeCount(c.where);
  return 1;
}
class RuleForm {
  private readonly remaining_abyssPrivate: number;
  private readonly picker_abyssPrivate = new RuleChoicePicker();
  constructor(private readonly options_abyssPrivate: RuleFormOptions) {
    this.remaining_abyssPrivate =
      ruleCatalog.limits.nodes - nodeCount(options_abyssPrivate.read().when);
  }
  private unavailable_abyssPrivate(depth: number): string | undefined {
    if (depth >= ruleCatalog.limits.depth) return 'Maximum nesting depth reached.';
    if (this.remaining_abyssPrivate <= 0) return 'Maximum condition count reached.';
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
    const replace = edit?.predicate,
      related = edit?.related;
    this.picker_abyssPrivate.bind(button, (page) => {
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
    icon(row, 'Remove condition', {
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
    const field = choiceButton(row, 'Condition field');
    displayChoice(field, p.field, ruleLabel(p.field));
    this.fieldPicker_abyssPrivate(field, depth, { predicate: p, related }, (next) => {
      this.edit_abyssPrivate(related?.id ?? p.id, () => next);
    });
    this.picker_abyssPrivate.select(row, 'Condition operator', {
      options: choices(ruleCatalog.fields[p.field]),
      value: p.op,
      change: (op) => {
        this.edit_abyssPrivate(p.id, () =>
          operatorValue(p, op, this.options_abyssPrivate.statuses()),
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
    this.picker_abyssPrivate.select(row, 'Matching related tasks', {
      options: choices(ruleCatalog.quantifiers),
      value: c.quantifier,
      change: (quantifier) => {
        this.edit_abyssPrivate(c.id, (current) => ({ ...current, quantifier }));
      },
    });
    this.picker_abyssPrivate.select(row, 'Related tasks', {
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
    depth: number,
    parent?: RuleRelated,
  ): void {
    if (c.kind === 'group') {
      this.conditions(host, c, depth);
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
    this.remove_abyssPrivate(line, c);
    if (c.kind === 'predicate') return;
    const child = block.createDiv({ cls: 'abyss-rule-nested' });
    if (c.where === undefined) {
      const filter = addButton(child, 'Filter related tasks', this.unavailable_abyssPrivate(depth));
      this.fieldPicker_abyssPrivate(filter, depth + 1, 'filter', (where) => {
        this.edit_abyssPrivate(c.id, (current) => ({ ...current, where }));
      });
    } else this.condition_abyssPrivate(child, c.where, depth + 1, c);
  }
  conditions(host: HTMLElement, g: RuleGroup, depth: number): void {
    const root = depth === 1;
    const section = host.createDiv({
      cls: root ? 'abyss-rule-section' : 'abyss-rule-nested',
      attr: { 'data-rule-node': g.id },
    });
    if (root) section.createDiv({ cls: 'abyss-rule-heading' }).createEl('h3', { text: 'When' });
    const body = section.createDiv({ cls: 'abyss-rule-clauses' });
    const heading = body.createDiv({ cls: 'abyss-rule-line' });
    const modes = new ViewModeSwitcher(
      heading,
      'Match conditions',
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
    for (const item of g.children) this.condition_abyssPrivate(body, item, depth + 1);
    const add = body.createDiv({ cls: 'abyss-rule-line' });
    const append = (c: RuleCondition): void => {
      this.edit_abyssPrivate(g.id, (current) =>
        current.kind === 'group' ? { ...current, children: [...current.children, c] } : current,
      );
    };
    this.fieldPicker_abyssPrivate(
      addButton(add, 'Add condition', this.unavailable_abyssPrivate(depth)),
      depth + 1,
      'add',
      append,
    );
    const unavailable =
      this.unavailable_abyssPrivate(depth + 1) ??
      (this.remaining_abyssPrivate < 2 ? 'Maximum condition count reached.' : undefined);
    addButton(add, 'Add group', unavailable).onclick = () => {
      append(group(this.options_abyssPrivate.id()));
    };
  }
  private ordered_abyssPrivate(rows: readonly RuleAction[], i: number, offset: number): void {
    const next = [...rows],
      removed = next.splice(i, 1)[0];
    if (removed !== undefined) {
      next.splice(i + offset, 0, removed);
      this.actionsChanged_abyssPrivate(next);
    }
  }
  private actionsChanged_abyssPrivate(then: readonly RuleAction[], structure = true): void {
    this.options_abyssPrivate.change({ ...this.options_abyssPrivate.read(), then }, structure);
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
    const edit = (value: RuleAction, structure = false): void => {
      this.actionsChanged_abyssPrivate(
        this.options_abyssPrivate.read().then.map((old) => (old.id === a.id ? value : old)),
        structure,
      );
    };
    this.picker_abyssPrivate.select(row, 'Action', {
      options: choices(kinds),
      value: a.kind,
      change: (kind) => {
        edit(newRuleAction(a.id, kind, this.options_abyssPrivate.statuses()), true);
      },
    });
    actionValue(row, a, {
      picker: this.picker_abyssPrivate,
      statuses: () => this.options_abyssPrivate.statuses(),
      when: this.options_abyssPrivate.read().when,
      change: edit,
    });
    const controls = line.createDiv({ cls: 'abyss-rule-clause' });
    const rows = this.options_abyssPrivate.read().then;
    if (rows.length > 1) {
      icon(controls, 'Move action up', {
        icon: 'arrow-up',
        disabled: index === 0,
        click: () => {
          this.ordered_abyssPrivate(this.options_abyssPrivate.read().then, index, -1);
        },
      });
      icon(controls, 'Move action down', {
        icon: 'arrow-down',
        disabled: index === rows.length - 1,
        click: () => {
          this.ordered_abyssPrivate(this.options_abyssPrivate.read().then, index, 1);
        },
      });
    }
    icon(controls, 'Remove action', {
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
    section.createDiv({ cls: 'abyss-rule-heading' }).createEl('h3', { text: 'Then' });
    const body = section.createDiv({ cls: 'abyss-rule-clauses' });
    const actions = this.options_abyssPrivate.read().then;
    actions.forEach((a, i) => {
      this.action(body, a, i);
    });
    const add = addButton(
      body,
      'Add action',
      actions.length >= ruleCatalog.limits.actions ? 'Maximum action count reached.' : undefined,
    );
    this.picker_abyssPrivate.bind(add, (page) => {
      page.show({
        label: 'Add action',
        search: { label: 'Search actions' },
        value: '',
        options: choices(kinds),
        change: (kind) => {
          page.close();
          this.actionsChanged_abyssPrivate([
            ...this.options_abyssPrivate.read().then,
            newRuleAction(
              this.options_abyssPrivate.id(),
              kind,
              this.options_abyssPrivate.statuses(),
            ),
          ]);
        },
      });
    });
  }
}
export function renderRuleForm(host: HTMLElement, options: RuleFormOptions): () => void {
  host.empty();
  const form = new RuleForm(options);
  form.conditions(host, options.read().when, 1);
  form.actions(host);
  return () => {
    form.closePicker();
  };
}
