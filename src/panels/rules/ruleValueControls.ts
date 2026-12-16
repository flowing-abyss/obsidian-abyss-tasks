import { priorityLabel, uiText } from '../../languages/messages';
import { PRIORITY_LEVELS } from '../../priority';
import {
  ruleCatalog,
  type RuleAction,
  type RulePredicate,
  type RuleStatusCatalog,
} from '../../rules/ruleSchema';
import type { Choice, RuleChoicePicker } from './ruleChoicePicker';
import { choices, dateSource, input, ruleLabel, statuses } from './ruleFormControls';
import { isTextMatch } from './ruleFormModel';

const priorities = (): Array<Choice<(typeof PRIORITY_LEVELS)[number]['value']>> =>
  PRIORITY_LEVELS.map(({ value }) => ({ value, label: priorityLabel(value), priority: value }));
// Drafts require finite numbers. Keep an empty comparison outside every valid count and day range.
const emptyComparison = -1;

function enumChoices(
  field: RulePredicate['field'],
  catalog: RuleStatusCatalog,
): Choice[] | undefined {
  const basic = {
    category: ruleCatalog.categories,
    kind: ruleCatalog.kinds,
    blocking: ruleCatalog.blocking,
    onCompletion: ruleCatalog.onCompletion,
    running: ['true', 'false'],
  } as const;
  if (field === 'priority') return priorities();
  if (field === 'blocking')
    return ruleCatalog.blocking.map((value) => ({
      value,
      label: value === 'clear' ? uiText('dependencyClear') : ruleLabel(value),
    }));
  if (field === 'status') return statuses(catalog);
  if (!Object.prototype.hasOwnProperty.call(basic, field)) return undefined;
  return choices(basic[field as keyof typeof basic]);
}
function comparisonText(value: string | number | boolean): string {
  return value === emptyComparison ? '' : String(value);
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
    options.picker.select(row, uiText('conditionValue'), {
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
  const field = input(row, p.op === 'regex' ? uiText('pattern') : uiText('conditionValue'), {
    tag: p.field === 'tags',
    multiline: ['description', 'comment'].includes(p.field),
    type,
    value: comparisonText(p.value),
    change: (v) => {
      if (numeric) set(v === '' ? emptyComparison : Number(v));
      else set(v);
    },
  });
  if (isTextMatch(p)) field.dataset['ruleTextMatch'] = p.id;
}
type ActionPatch<A extends RuleAction = RuleAction> = A extends RuleAction
  ? Pick<A, 'kind'> & Partial<Omit<A, 'id' | 'kind'>>
  : never;
interface ActionOptions {
  picker: RuleChoicePicker;
  statuses(): RuleStatusCatalog;
  change: (patch: ActionPatch, redraw?: boolean) => void;
}
function defaultStatusLabel(type: string): string {
  return uiText('defaultValue', { value: ruleLabel(type).toLowerCase() });
}
function statusAction(
  row: HTMLElement,
  a: Extract<RuleAction, { kind: 'setStatus' }>,
  o: ActionOptions,
): void {
  o.picker.select(row, uiText('statusTarget'), {
    options: choices(['self', 'descendants'] as const),
    value: a.target,
    change: (target) => {
      o.change({ kind: a.kind, target }, true);
    },
  });
  const value =
    typeof a.value === 'string' ? `symbol:${a.value}` : `category:${a.value.defaultFor}`;
  o.picker.select(row, uiText('desiredStatus'), {
    get options() {
      const catalog = o.statuses();
      return [
        ...statuses(catalog).map((s) => ({ ...s, value: `symbol:${s.value}` })),
        ...catalog
          .filter((s) => s.defaultForType === true)
          .map(({ type }) => ({
            section: uiText('statusTypeDefaults'),
            value: `category:${type}`,
            label: defaultStatusLabel(type),
          })),
      ];
    },
    value,
    fallbackLabel:
      typeof a.value === 'string' ? `[${a.value}]` : defaultStatusLabel(a.value.defaultFor),
    change: (v) => {
      const category = ruleCatalog.categories.find((c) => `category:${c}` === v);
      o.change(
        {
          kind: a.kind,
          value: category === undefined ? v.slice('symbol:'.length) : { defaultFor: category },
        },
        true,
      );
    },
  });
}
function dateAction(
  row: HTMLElement,
  a: Extract<RuleAction, { kind: 'setDate' }>,
  o: ActionOptions,
): void {
  o.picker.select(row, uiText('dateField'), {
    options: choices(ruleCatalog.actions.setDate.fields),
    value: a.field,
    change: (field) => {
      o.change({ kind: a.kind, field }, true);
    },
  });
  o.picker.select(row, uiText('dateMode'), {
    options: choices(ruleCatalog.writeModes),
    value: a.mode,
    change: (mode) => {
      o.change({ kind: a.kind, mode }, true);
    },
  });
  dateSource(row, a.source, {
    picker: o.picker,
    reference: false,
    change: (source, structure) => {
      o.change({ kind: a.kind, source }, structure);
    },
  });
}
type Plain = Exclude<
  RuleAction,
  { kind: 'setStatus' | 'replace' | 'setDate' | 'clear' | 'setText' | 'setPriority' }
>;
function basicAction(row: HTMLElement, a: Plain, o: ActionOptions): void {
  if (a.kind === 'setDuration') {
    input(row, uiText('durationInMinutes'), {
      type: 'number',
      value: String(a.value),
      change: (v) => {
        o.change({ kind: a.kind, value: Number(v) });
      },
    });
    return;
  }
  if (a.kind === 'setTime') {
    input(row, uiText('time'), {
      type: 'time',
      value: a.value,
      change: (value) => {
        o.change({ kind: a.kind, value });
      },
    });
    return;
  }
  if (a.kind === 'addTag' || a.kind === 'removeTag')
    input(row, uiText('tagLabel'), {
      tag: true,
      value: a.value,
      change: (value) => {
        o.change({ kind: a.kind, value });
      },
    });
}
export function actionValue(
  row: HTMLElement,
  a: Exclude<RuleAction, { kind: 'replace' }>,
  o: ActionOptions,
): void {
  if (a.kind === 'setStatus') {
    statusAction(row, a, o);
    return;
  }
  if (a.kind === 'setDate') {
    dateAction(row, a, o);
    return;
  }
  if (a.kind === 'clear') {
    o.picker.select(row, uiText('fieldToClear'), {
      options: choices(ruleCatalog.actions.clear.fields),
      value: a.field,
      change: (field) => {
        o.change({ kind: a.kind, field }, true);
      },
    });
    return;
  }
  if (a.kind === 'setText') {
    o.picker.select(row, uiText('textField'), {
      options: choices(ruleCatalog.actions.setText.fields),
      value: a.field,
      change: (field) => {
        o.change({ kind: a.kind, field }, true);
      },
    });
    input(row, uiText('newText'), {
      multiline: true,
      value: a.value,
      change: (value) => {
        o.change({ kind: a.kind, value });
      },
    });
    return;
  }
  if (a.kind === 'setPriority') {
    o.picker.select(row, uiText('priority'), {
      options: priorities(),
      value: a.value,
      change: (value) => {
        o.change({ kind: a.kind, value }, true);
      },
    });
    return;
  }
  basicAction(row, a, o);
}
