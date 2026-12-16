import { uiText } from '../../languages/messages';
import {
  ruleCatalog,
  type RuleField,
  type RuleRelation,
  type RuleTextField,
} from '../../rules/ruleSchema';
import { choiceButton, displayChoice, type RulePickerPage } from './ruleChoicePicker';
import { choices, ruleLabel } from './ruleFormControls';

type Entry = RuleField | 'related' | 'group';
const sections = (): ReadonlyArray<readonly [string, readonly Entry[]]> => [
  [uiText('task'), ['title', 'status', 'category', 'priority', 'tags', 'kind', 'onCompletion']],
  [uiText('textAndLinks'), ['description', 'comment', 'commentCount', 'filePath', 'linkedNote']],
  [uiText('dates'), ruleCatalog.dates],
  [uiText('timeAndRecurrence'), ['time', 'duration', 'running', 'recurrence']],
  [uiText('relationships'), ['blocking', 'childCount', 'related', 'group']],
];
function label(entry: Entry): string {
  if (entry === 'related') return uiText('relatedTasks');
  if (entry === 'group') return uiText('groupOfConditions');
  return ruleLabel(entry);
}

interface FieldPickerOptions {
  field: RuleField | undefined;
  source: RuleRelation | 'self';
  canGroup: boolean;
  canScope: boolean;
  textOnly?: boolean;
  choose(entry: Entry, scope: RuleRelation | 'self'): void;
}

export function showFieldPicker(page: RulePickerPage, options: FieldPickerOptions): void {
  let scope = options.source;
  const fields = (query = ''): void => {
    const available =
      options.textOnly === true
        ? [[uiText('textFields'), ruleCatalog.actions.replace.fields] as const]
        : sections();
    const entries = available.flatMap(([section, group]) =>
      group
        .filter(
          (entry) =>
            (entry !== 'related' && entry !== 'group') ||
            (scope === 'self' &&
              options.field === undefined &&
              (entry !== 'group' || options.canGroup)),
        )
        .map((entry) => ({ value: entry, label: label(entry), section })),
    );
    page.show({
      label: options.textOnly === true ? uiText('addATextCondition') : uiText('chooseAField'),
      search: { label: uiText('searchFields'), query },
      value: scope === options.source ? (options.field ?? '') : '',
      options: entries,
      ...(options.canScope && {
        controls: (row: HTMLElement, search: HTMLInputElement | undefined) => {
          const button = choiceButton(row, uiText('taskSource'));
          displayChoice(button, scope, ruleLabel(scope));
          button.onclick = () => {
            const retained = search?.value ?? '';
            page.show({
              label: uiText('taskSource'),
              value: scope,
              options: choices(['self', ...ruleCatalog.relations] as const),
              change: (choice) => {
                scope = choice;
                fields(retained);
              },
            });
          };
        },
      }),
      change: (entry) => {
        page.close();
        options.choose(entry, scope);
      },
    });
  };
  fields();
}

export function showTextFieldPicker(
  page: RulePickerPage,
  canScope: boolean,
  choose: (field: RuleTextField, scope: RuleRelation | 'self') => void,
): void {
  showFieldPicker(page, {
    field: undefined,
    source: 'self',
    canScope,
    canGroup: false,
    textOnly: true,
    choose: (entry, scope) => {
      if (entry === 'title' || entry === 'description' || entry === 'comment') choose(entry, scope);
    },
  });
}
