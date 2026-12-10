import type { Menu } from 'obsidian';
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
import { addMenu, choices, icon, ruleLabel, select } from './ruleFormControls';
import { changeCondition, fieldNames, group, operatorValue } from './ruleFormModel';
import { actionValue, predicateValue } from './ruleValueControls';

export interface RuleFormOptions {
  read(): RuleDefinition;
  statuses(): RuleStatusCatalog;
  id(): string;
  change(rule: RuleDefinition, structure: boolean): void;
}
const kinds = Object.keys(ruleCatalog.actions) as Array<keyof typeof ruleCatalog.actions>;
type Edit = (c: RuleCondition) => RuleCondition | undefined;
class Form {
  constructor(private readonly options: RuleFormOptions) {}
  private edit(id: string, change: Edit, structure = true): void {
    const original = this.options.read(),
      when = changeCondition(original.when, id, change);
    if (when?.kind === 'group') this.options.change({ ...original, when }, structure);
  }
  private conditionMenu(menu: Menu, append: (condition: RuleCondition) => void): void {
    const opts = this.options;
    menu.addItem((i) =>
      i
        .setTitle('Group of conditions')
        .setIcon('group')
        .onClick(() => {
          append(group(opts.id()));
        }),
    );
    menu.addItem((i) =>
      i
        .setTitle('Related tasks')
        .setIcon('git-branch')
        .onClick(() => {
          append({ id: opts.id(), kind: 'related', relation: 'parent', quantifier: 'any' });
        }),
    );
    menu.addSeparator();
    for (const field of fieldNames)
      menu.addItem((i) =>
        i.setTitle(ruleLabel(field)).onClick(() => {
          append(newRulePredicate(opts.id(), field, opts.statuses()));
        }),
      );
  }
  private remove(row: HTMLElement, c: RuleCondition): void {
    icon(row, 'Remove condition', {
      icon: 'x',
      click: () => {
        this.edit(c.id, () => undefined);
      },
    });
  }
  private predicate(row: HTMLElement, p: RulePredicate): void {
    select(row, 'Condition field', {
      options: choices(fieldNames),
      value: p.field,
      change: (field) => {
        this.edit(p.id, () => newRulePredicate(p.id, field, this.options.statuses()));
      },
    });
    select(row, 'Condition operator', {
      options: choices(ruleCatalog.fields[p.field]),
      value: p.op,
      change: (op) => {
        this.edit(p.id, () => operatorValue(p, op, this.options.statuses()));
      },
    });
    predicateValue(row, p, {
      statuses: this.options.statuses(),
      change: (patch, structure = false) => {
        this.edit(p.id, (current) => ({ ...current, ...patch }) as RulePredicate, structure);
      },
    });
    this.remove(row, p);
  }
  private related(row: HTMLElement, c: RuleRelated): void {
    select(row, 'Matching related tasks', {
      options: choices(ruleCatalog.quantifiers),
      value: c.quantifier,
      change: (quantifier) => {
        this.edit(c.id, (current) => ({ ...current, quantifier }));
      },
    });
    select(row, 'Related tasks', {
      options: choices(ruleCatalog.relations),
      value: c.relation,
      change: (relation) => {
        this.edit(c.id, (current) => ({ ...current, relation }));
      },
    });
    this.remove(row, c);
  }
  private condition(host: HTMLElement, c: RuleCondition): void {
    if (c.kind === 'group') {
      this.conditions(host, c);
      return;
    }
    const block = host.createDiv({
      cls: 'abyss-rule-expression',
      attr: { 'data-rule-node': c.id },
    });
    const row = block.createDiv({ cls: 'abyss-rule-line' });
    if (c.kind === 'predicate') {
      this.predicate(row, c);
      return;
    }
    this.related(row, c);
    const child = block.createDiv({ cls: 'abyss-rule-nested' });
    if (c.where === undefined) {
      addMenu(child, 'Filter related tasks', (m) => {
        this.conditionMenu(m, (where) => {
          this.edit(c.id, (current) => ({ ...current, where }));
        });
      });
    } else this.condition(child, c.where);
  }
  conditions(host: HTMLElement, g: RuleGroup, root = false): void {
    const section = host.createDiv({
      cls: root ? 'abyss-rule-section' : 'abyss-rule-nested',
      attr: { 'data-rule-node': g.id },
    });
    const heading = section.createDiv({ cls: 'abyss-rule-heading' });
    if (root) heading.createEl('h3', { text: 'When' });
    select(heading, 'Match conditions', {
      options: ruleCatalog.matches.map((v) => ({ value: v, label: `Match ${v}` })),
      value: g.match,
      change: (match) => {
        this.edit(g.id, (c) => ({ ...c, match }));
      },
    });
    if (!root) this.remove(heading, g);
    for (const item of g.children) this.condition(section, item);
    addMenu(section, 'Add condition', (menu) => {
      this.conditionMenu(menu, (c) => {
        this.edit(g.id, (current) =>
          current.kind === 'group' ? { ...current, children: [...current.children, c] } : current,
        );
      });
    });
  }
  private ordered(rows: readonly RuleAction[], i: number, offset: number): void {
    const next = [...rows],
      removed = next.splice(i, 1)[0];
    if (removed !== undefined) {
      next.splice(i + offset, 0, removed);
      this.actionsChanged(next);
    }
  }
  private actionsChanged(then: readonly RuleAction[], structure = true): void {
    this.options.change({ ...this.options.read(), then }, structure);
  }
  private action(host: HTMLElement, a: RuleAction, index: number): void {
    const row = host.createDiv({ cls: 'abyss-rule-line', attr: { 'data-rule-node': a.id } });
    const edit = (value: RuleAction, structure = false): void => {
      this.actionsChanged(
        this.options.read().then.map((old) => (old.id === a.id ? value : old)),
        structure,
      );
    };
    select(row, 'Action', {
      options: choices(kinds),
      value: a.kind,
      change: (kind) => {
        edit(newRuleAction(a.id, kind, this.options.statuses()), true);
      },
    });
    actionValue(row, a, {
      catalog: this.options.statuses(),
      when: this.options.read().when,
      change: edit,
    });
    const rows = this.options.read().then;
    if (rows.length > 1) {
      icon(row, 'Move action up', {
        icon: 'arrow-up',
        disabled: index === 0,
        click: () => {
          this.ordered(this.options.read().then, index, -1);
        },
      });
      icon(row, 'Move action down', {
        icon: 'arrow-down',
        disabled: index === rows.length - 1,
        click: () => {
          this.ordered(this.options.read().then, index, 1);
        },
      });
    }
    icon(row, 'Remove action', {
      icon: 'x',
      click: () => {
        this.actionsChanged(this.options.read().then.filter((item) => item.id !== a.id));
      },
    });
  }
  actions(host: HTMLElement): void {
    const section = host.createDiv({ cls: 'abyss-rule-section' });
    section.createDiv({ cls: 'abyss-rule-heading' }).createEl('h3', { text: 'Then' });
    this.options.read().then.forEach((a, i) => {
      this.action(section, a, i);
    });
    addMenu(section, 'Add action', (menu) => {
      for (const kind of kinds)
        menu.addItem((i) =>
          i.setTitle(ruleLabel(kind)).onClick(() => {
            this.actionsChanged([
              ...this.options.read().then,
              newRuleAction(this.options.id(), kind, this.options.statuses()),
            ]);
          }),
        );
    });
  }
}
export function renderRuleForm(host: HTMLElement, options: RuleFormOptions): void {
  host.empty();
  const form = new Form(options);
  form.conditions(host, options.read().when, true);
  form.actions(host);
}
