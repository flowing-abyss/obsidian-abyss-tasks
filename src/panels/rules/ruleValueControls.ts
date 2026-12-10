import {
  ruleCatalog,
  type RuleAction,
  type RuleGroup,
  type RulePredicate,
  type RuleStatusCatalog,
} from '../../rules/ruleSchema';
import type { Choice, RuleChoicePicker } from './ruleChoicePicker';
import { choices, dateSource, input, ruleLabel, statuses } from './ruleFormControls';
import { textConditions } from './ruleFormModel';

function enumChoices(
  field: RulePredicate['field'],
  catalog: RuleStatusCatalog,
): Choice[] | undefined {
  const basic = {
    priority: ruleCatalog.priorities,
    category: ruleCatalog.categories,
    kind: ruleCatalog.kinds,
    blocking: ruleCatalog.blocking,
    onCompletion: ruleCatalog.onCompletion,
    running: ['true', 'false'],
  } as const;
  if (field === 'status') return statuses(catalog);
  if (!Object.prototype.hasOwnProperty.call(basic, field)) return undefined;
  return choices(basic[field as keyof typeof basic]);
}
export function predicateValue(
  row: HTMLElement,
  p: RulePredicate,
  options: {
    picker: RuleChoicePicker;
    statuses(): RuleStatusCatalog;
    change: (patch: Partial<RulePredicate>, redraw?: boolean) => void;
  },
): void {
  if (p.op === 'present' || p.op === 'empty') return;
  const enumItems = enumChoices(p.field, options.statuses());
  const set = (value: unknown, redraw = false): void => {
    options.change({ value } as Partial<RulePredicate>, redraw);
  };
  if (enumItems !== undefined) {
    options.picker.select(row, 'Condition value', {
      get options() {
        return p.field === 'status' ? statuses(options.statuses()) : enumItems;
      },
      value: String(typeof p.value === 'object' ? '' : p.value),
      change: (v) => {
        set(p.field === 'running' ? v === 'true' : v);
      },
    });
    return;
  }
  if (typeof p.value === 'object') {
    dateSource(row, p.value, { picker: options.picker, reference: true, change: set });
    return;
  }
  const numeric = typeof p.value === 'number';
  let type = 'text';
  if (numeric) type = 'number';
  if (p.field === 'time') type = 'time';
  input(row, p.op === 'regex' ? 'Pattern' : 'Condition value', {
    tag: p.field === 'tags',
    type,
    value: String(typeof p.value === 'object' ? '' : p.value),
    change: (v) => {
      set(numeric ? Number(v) : v);
    },
  });
}
interface ActionOptions {
  picker: RuleChoicePicker;
  statuses(): RuleStatusCatalog;
  when: RuleGroup;
  change: (a: RuleAction, redraw?: boolean) => void;
}
function statusAction(
  row: HTMLElement,
  a: Extract<RuleAction, { kind: 'setStatus' }>,
  o: ActionOptions,
): void {
  o.picker.select(row, 'Status target', {
    options: choices(['self', 'descendants'] as const),
    value: a.target,
    change: (target) => {
      o.change({ ...a, target }, true);
    },
  });
  const value =
    typeof a.value === 'string' ? `symbol:${a.value}` : `category:${a.value.defaultFor}`;
  o.picker.select(row, 'Desired status', {
    get options() {
      return [
        ...statuses(o.statuses()).map((s) => ({ ...s, value: `symbol:${s.value}` })),
        ...ruleCatalog.categories.map((v) => ({
          section: 'Status type defaults',
          value: `category:${v}`,
          label: `Default ${ruleLabel(v).toLowerCase()}`,
        })),
      ];
    },
    value,
    change: (v) => {
      const category = ruleCatalog.categories.find((c) => `category:${c}` === v);
      o.change(
        {
          ...a,
          value: category === undefined ? v.slice('symbol:'.length) : { defaultFor: category },
        },
        true,
      );
    },
  });
}
function replacement(
  row: HTMLElement,
  a: Extract<RuleAction, { kind: 'replace' }>,
  o: ActionOptions,
): void {
  const captures = textConditions(o.when).map((p) => ({
    value: p.id,
    label: `${ruleLabel(p.field)} · ${String(typeof p.value === 'object' ? '' : p.value)}`,
  }));
  o.picker.select(row, 'Matched text', {
    options: [{ value: '', label: 'Choose a text condition' }, ...captures],
    value: a.conditionId,
    change: (conditionId) => {
      o.change({ ...a, conditionId }, true);
    },
  });
  input(row, 'Replacement', {
    value: a.value,
    change: (value) => {
      o.change({ ...a, value });
    },
  });
}
function dateAction(
  row: HTMLElement,
  a: Extract<RuleAction, { kind: 'setDate' }>,
  o: ActionOptions,
): void {
  o.picker.select(row, 'Date field', {
    options: choices(ruleCatalog.actions.setDate.fields),
    value: a.field,
    change: (field) => {
      o.change({ ...a, field }, true);
    },
  });
  o.picker.select(row, 'Date mode', {
    options: choices(ruleCatalog.writeModes),
    value: a.mode,
    change: (mode) => {
      o.change({ ...a, mode }, true);
    },
  });
  dateSource(row, a.source, {
    picker: o.picker,
    reference: false,
    change: (source, structure) => {
      o.change({ ...a, source }, structure);
    },
  });
}
type Plain = Exclude<
  RuleAction,
  { kind: 'setStatus' | 'replace' | 'setDate' | 'clear' | 'setText' | 'setPriority' }
>;
function basicAction(row: HTMLElement, a: Plain, o: ActionOptions): void {
  if (a.kind === 'setDuration') {
    input(row, 'Duration in minutes', {
      type: 'number',
      value: String(a.value),
      change: (v) => {
        o.change({ ...a, value: Number(v) });
      },
    });
    return;
  }
  if (a.kind === 'setTime') {
    input(row, 'Time', {
      type: 'time',
      value: a.value,
      change: (value) => {
        o.change({ ...a, value });
      },
    });
    return;
  }
  if (a.kind === 'addTag' || a.kind === 'removeTag')
    input(row, 'Tag', {
      tag: true,
      value: a.value,
      change: (value) => {
        o.change({ ...a, value });
      },
    });
}
export function actionValue(row: HTMLElement, a: RuleAction, o: ActionOptions): void {
  if (a.kind === 'setStatus') {
    statusAction(row, a, o);
    return;
  }
  if (a.kind === 'setDate') {
    dateAction(row, a, o);
    return;
  }
  if (a.kind === 'replace') {
    replacement(row, a, o);
    return;
  }
  if (a.kind === 'clear') {
    o.picker.select(row, 'Field to clear', {
      options: choices(ruleCatalog.actions.clear.fields),
      value: a.field,
      change: (field) => {
        o.change({ ...a, field }, true);
      },
    });
    return;
  }
  if (a.kind === 'setText') {
    o.picker.select(row, 'Text field', {
      options: choices(ruleCatalog.actions.setText.fields),
      value: a.field,
      change: (field) => {
        o.change({ ...a, field }, true);
      },
    });
    input(row, 'New text', {
      value: a.value,
      change: (value) => {
        o.change({ ...a, value });
      },
    });
    return;
  }
  if (a.kind === 'setPriority') {
    o.picker.select(row, 'Priority', {
      options: choices(ruleCatalog.priorities),
      value: a.value,
      change: (value) => {
        o.change({ ...a, value }, true);
      },
    });
    return;
  }
  basicAction(row, a, o);
}
