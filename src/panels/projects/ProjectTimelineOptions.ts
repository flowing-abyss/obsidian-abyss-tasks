import { uiText } from '../../languages/messages';
import {
  findProjectFieldById,
  isGroupableProjectField,
  type ProjectFieldCatalogItem,
  type ProjectTableSettings,
} from '../../projects/projectFields';
import { sameProjectPropertyName } from '../../projects/projectPropertyNames';
import {
  buildDefaultProjectTimelineSettings,
  normalizeProjectTimelineSettings,
  projectTimelineDescriptionLines,
  projectTimelineFields,
  type ProjectTimelineSettings,
} from '../../projects/projectTimelineSettings';
import type { ViewOption, ViewOptionsRow } from '../../ui/ViewOptionsPopover';
import { projectCardFieldsOptionsRow } from './projectCardFields';
import { projectFieldLabelById } from './projectFieldLabel';

export interface ProjectTimelineOptionsContext {
  readonly settings: () => ProjectTimelineSettings;
  readonly effectiveSettings?: () => ProjectTimelineSettings;
  readonly tableSettings: () => ProjectTableSettings;
  readonly fields: () => readonly ProjectFieldCatalogItem[];
  readonly onChange: (mutation: () => void) => Promise<boolean>;
  readonly onScaleChange: (scale: ProjectTimelineSettings['scale']) => Promise<boolean>;
}

function effectiveSettings(context: ProjectTimelineOptionsContext): ProjectTimelineSettings {
  return context.effectiveSettings?.() ?? context.settings();
}

function labelFor(context: ProjectTimelineOptionsContext, id: string): string {
  if (id === 'none') return uiText('none');
  return (
    context.settings().fields?.find((field) => sameProjectPropertyName(field.id, id))?.label ??
    context.tableSettings().columns.find((column) => sameProjectPropertyName(column.id, id))
      ?.label ??
    projectFieldLabelById(context.fields(), id)
  );
}

function optionFieldId(context: ProjectTimelineOptionsContext, id: string): string {
  return findProjectFieldById(context.fields(), id)?.id ?? id;
}

function updateSort(settings: ProjectTimelineSettings, field: string): void {
  if (sameProjectPropertyName(settings.sortBy.field, field)) {
    settings.sortBy = { field, dir: settings.sortBy.dir === 'asc' ? 'desc' : 'asc' };
  } else {
    settings.sortBy = { field, dir: 'asc' };
  }
}

function fieldOptions(
  context: ProjectTimelineOptionsContext,
  fields: readonly ProjectFieldCatalogItem[],
): ViewOption[] {
  return [
    { value: 'none', label: uiText('none') },
    ...fields.map((field) => ({ value: field.id, label: labelFor(context, field.id) })),
  ];
}

/** Sorting reads every field; grouping skips the ones whose values cannot name a group. */
function groupOptions(context: ProjectTimelineOptionsContext): ViewOption[] {
  return fieldOptions(context, context.fields().filter(isGroupableProjectField));
}

function sortOptions(context: ProjectTimelineOptionsContext): ViewOption[] {
  return fieldOptions(context, context.fields());
}

function sortDisplay(context: ProjectTimelineOptionsContext): string {
  const { field, dir } = effectiveSettings(context).sortBy;
  if (field === 'none') return uiText('none');
  const arrow = dir === 'asc' ? '↑' : '↓';
  return `${labelFor(context, field)} ${arrow}`;
}

function sortOptionLabel(context: ProjectTimelineOptionsContext, option: ViewOption): string {
  const settings = effectiveSettings(context);
  if (!sameProjectPropertyName(settings.sortBy.field, option.value)) return String(option.label);
  return `${String(option.label)} ${settings.sortBy.dir === 'asc' ? '↑' : '↓'}`;
}

function single(
  context: ProjectTimelineOptionsContext,
  row: Omit<Extract<ViewOptionsRow, { kind: 'single' }>, 'onSelect'> & {
    readonly mutate: (value: string) => void;
  },
): ViewOptionsRow {
  const { mutate, ...options } = row;
  return {
    ...options,
    kind: 'single',
    onSelect: async (value) => {
      await context.onChange(() => {
        mutate(value);
      });
    },
  };
}

const SCALE_LABELS = {
  get day() {
    return uiText('day');
  },
  get week() {
    return uiText('week');
  },
  get month() {
    return uiText('month');
  },
  get quarter() {
    return uiText('quarter');
  },
  get year() {
    return uiText('year');
  },
} as const;

function scaleRow(context: ProjectTimelineOptionsContext): ViewOptionsRow {
  return {
    kind: 'single',
    icon: 'calendar-range',
    label: uiText('scale'),
    displayValue: () => SCALE_LABELS[context.settings().scale],
    activeValue: () => context.settings().scale,
    options: Object.entries(SCALE_LABELS).map(([value, label]) => ({ value, label })),
    onSelect: async (value) => {
      if (value in SCALE_LABELS) {
        await context.onScaleChange(value as ProjectTimelineSettings['scale']);
      }
    },
  };
}

function metadataRow(context: ProjectTimelineOptionsContext): ViewOptionsRow {
  return single(context, {
    kind: 'single',
    icon: 'list-tree',
    label: uiText('metadata'),
    displayValue: () => (context.settings().showMetadata ? uiText('shown') : uiText('hidden')),
    activeValue: () => String(context.settings().showMetadata),
    options: [
      { value: 'true', label: uiText('shown') },
      { value: 'false', label: uiText('hidden') },
    ],
    mutate: (value) => {
      context.settings().showMetadata = value === 'true';
    },
  });
}

function descriptionLines(value: string): NonNullable<ProjectTimelineSettings['descriptionLines']> {
  const values: Readonly<Record<string, NonNullable<ProjectTimelineSettings['descriptionLines']>>> =
    {
      '0': 0,
      '1': 1,
      '2': 2,
      full: 'full',
    };
  return values[value] ?? 0;
}

function descriptionDisplay(context: ProjectTimelineOptionsContext): string {
  const lines = projectTimelineDescriptionLines(context.settings());
  if (lines === 0) return uiText('hidden');
  if (lines === 1) return uiText('oneLine');
  return lines === 2 ? uiText('twoLines') : uiText('full');
}

function descriptionRow(context: ProjectTimelineOptionsContext): ViewOptionsRow {
  return single(context, {
    kind: 'single',
    icon: 'text',
    label: uiText('description'),
    displayValue: () => descriptionDisplay(context),
    activeValue: () => String(projectTimelineDescriptionLines(context.settings())),
    options: [
      { value: '0', label: uiText('hidden'), isDefault: true },
      { value: '1', label: uiText('oneLine') },
      { value: '2', label: uiText('twoLines') },
      { value: 'full', label: uiText('full') },
    ],
    mutate: (value) => {
      context.settings().descriptionLines = descriptionLines(value);
    },
  });
}

function progressRow(context: ProjectTimelineOptionsContext): ViewOptionsRow {
  return single(context, {
    kind: 'single',
    icon: 'chart-no-axes-column-increasing',
    label: uiText('progress'),
    displayValue: () =>
      ({ hidden: uiText('hidden'), bar: uiText('bars'), full: uiText('barsAndNumbers') })[
        context.settings().progress
      ],
    activeValue: () => context.settings().progress,
    options: [
      { value: 'hidden', label: uiText('hidden') },
      { value: 'bar', label: uiText('bars') },
      { value: 'full', label: uiText('barsAndNumbers') },
    ],
    mutate: (value) => {
      if (value === 'hidden' || value === 'bar' || value === 'full') {
        context.settings().progress = value;
      }
    },
  });
}

function emptyFieldsRow(context: ProjectTimelineOptionsContext): ViewOptionsRow {
  return single(context, {
    kind: 'single',
    icon: 'rows-3',
    label: uiText('emptyFields'),
    displayValue: () =>
      (context.settings().showEmptyFields ?? true) ? uiText('show') : uiText('hide'),
    activeValue: () => ((context.settings().showEmptyFields ?? true) ? 'show' : 'hide'),
    options: [
      { value: 'hide', label: uiText('hide') },
      { value: 'show', label: uiText('show'), isDefault: true },
    ],
    mutate: (value) => {
      context.settings().showEmptyFields = value === 'show';
    },
  });
}

function unscheduledRow(context: ProjectTimelineOptionsContext): ViewOptionsRow {
  return single(context, {
    kind: 'single',
    icon: 'calendar-days',
    label: uiText('unscheduled'),
    displayValue: () => (context.settings().showUnscheduled ? uiText('shown') : uiText('hidden')),
    activeValue: () => String(context.settings().showUnscheduled),
    options: [
      { value: 'true', label: uiText('shown') },
      { value: 'false', label: uiText('hidden') },
    ],
    mutate: (value) => {
      context.settings().showUnscheduled = value === 'true';
    },
  });
}

function timelinePresentationRows(context: ProjectTimelineOptionsContext): ViewOptionsRow[] {
  return [
    scaleRow(context),
    metadataRow(context),
    projectCardFieldsOptionsRow(context, {
      label: uiText('metadataFields'),
      fallbackFields: projectTimelineFields(context.settings()),
    }),
    descriptionRow(context),
    progressRow(context),
    emptyFieldsRow(context),
    unscheduledRow(context),
  ];
}

/** Builds Timeline-specific rows in the shared project options popover. */
export function projectTimelineOptionsRows(
  context: ProjectTimelineOptionsContext,
): ViewOptionsRow[] {
  const groupingOptions = groupOptions(context);
  const sortingOptions = sortOptions(context);
  return [
    single(context, {
      kind: 'single',
      icon: 'layout-list',
      label: uiText('groupBy'),
      displayValue: () => labelFor(context, effectiveSettings(context).groupBy),
      activeValue: () => optionFieldId(context, effectiveSettings(context).groupBy),
      options: groupingOptions,
      mutate: (value) => {
        context.settings().groupBy = value;
      },
    }),
    single(context, {
      kind: 'single',
      icon: 'arrow-up-down',
      label: uiText('sortBy'),
      displayValue: () => sortDisplay(context),
      activeValue: () => optionFieldId(context, effectiveSettings(context).sortBy.field),
      options: sortingOptions.map((option) => ({
        ...option,
        label: () => sortOptionLabel(context, option),
      })),
      mutate: (value) => {
        updateSort(context.settings(), value);
      },
    }),
    {
      kind: 'group',
      icon: 'gantt-chart',
      label: uiText('timeline'),
      displayValue: uiText('sevenOptions'),
      rows: timelinePresentationRows(context),
    },
  ];
}

export function isProjectTimelineCustomized(
  settings: ProjectTimelineSettings,
  table: ProjectTableSettings,
): boolean {
  const preferences = normalizeProjectTimelineSettings(
    {
      ...settings,
      fields: projectTimelineFields(settings),
      showEmptyFields: settings.showEmptyFields ?? true,
      descriptionLines: projectTimelineDescriptionLines(settings),
    },
    table,
  );
  return (
    JSON.stringify(preferences) !==
    JSON.stringify(
      normalizeProjectTimelineSettings(buildDefaultProjectTimelineSettings(table), table),
    )
  );
}
