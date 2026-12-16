import { uiText } from '../../languages/messages';
import {
  findProjectFieldById,
  isGroupableProjectField,
  type ProjectFieldCatalogItem,
} from '../../projects/projectFields';
import {
  buildDefaultProjectKanbanSettings,
  normalizeProjectKanbanSettings,
  type ProjectKanbanSettings,
} from '../../projects/projectKanbanSettings';
import { sameProjectPropertyName } from '../../projects/projectPropertyNames';
import type { ViewOption, ViewOptionsRow } from '../../ui/ViewOptionsPopover';
import { projectCardFieldsOptionsRow } from './projectCardFields';
import { projectFieldLabelById } from './projectFieldLabel';

interface ProjectKanbanOptionsContext {
  readonly settings: () => ProjectKanbanSettings;
  readonly effectiveSettings?: () => ProjectKanbanSettings;
  readonly tableSettings: () => Parameters<typeof buildDefaultProjectKanbanSettings>[0];
  readonly fields: () => readonly ProjectFieldCatalogItem[];
  readonly onChange: (mutation: () => void) => Promise<boolean>;
}

function effectiveSettings(context: ProjectKanbanOptionsContext): ProjectKanbanSettings {
  return context.effectiveSettings?.() ?? context.settings();
}

async function applyMutation(
  context: ProjectKanbanOptionsContext,
  mutation: () => void,
): Promise<void> {
  await context.onChange(mutation);
}

function labelFor(context: ProjectKanbanOptionsContext, fieldId: string): string {
  if (fieldId === 'none') return uiText('none');
  return (
    context.settings().fields.find(({ id }) => sameProjectPropertyName(id, fieldId))?.label ??
    context.tableSettings().columns.find(({ id }) => sameProjectPropertyName(id, fieldId))?.label ??
    projectFieldLabelById(context.fields(), fieldId)
  );
}

function optionFieldId(context: ProjectKanbanOptionsContext, fieldId: string): string {
  return findProjectFieldById(context.fields(), fieldId)?.id ?? fieldId;
}

function setBoolean(
  settings: ProjectKanbanSettings,
  key: 'showEmptyFields' | 'showEmptyProgress',
  value: string,
): void {
  settings[key] = value === 'show';
}

function groupFieldOptions(context: ProjectKanbanOptionsContext): ViewOption[] {
  return context
    .fields()
    .filter((field) => field.id !== 'status' && isGroupableProjectField(field))
    .map((field) => ({
      value: field.id,
      label: () => labelFor(context, field.id),
    }));
}

function descriptionLines(value: string): ProjectKanbanSettings['descriptionLines'] {
  const values: Readonly<Record<string, ProjectKanbanSettings['descriptionLines']>> = {
    '1': 1,
    '2': 2,
    full: 'full',
  };
  return values[value] ?? 0;
}

function descriptionDisplay(lines: ProjectKanbanSettings['descriptionLines']): string {
  if (lines === 0) return uiText('hidden');
  if (lines === 1) return uiText('oneLine');
  return lines === 2 ? uiText('twoLines') : uiText('full');
}

function descriptionRow(context: ProjectKanbanOptionsContext): ViewOptionsRow {
  return {
    kind: 'single',
    icon: 'text',
    label: uiText('description'),
    displayValue: () => descriptionDisplay(context.settings().descriptionLines),
    activeValue: () => String(context.settings().descriptionLines),
    options: [
      { value: '0', label: uiText('hidden') },
      { value: '1', label: uiText('oneLine'), isDefault: true },
      { value: '2', label: uiText('twoLines') },
      { value: 'full', label: uiText('full') },
    ],
    onSelect: (value) =>
      applyMutation(context, () => {
        context.settings().descriptionLines = descriptionLines(value);
      }),
  };
}

function progressDisplay(progress: ProjectKanbanSettings['progress']): string {
  if (progress === 'hidden') return uiText('hidden');
  return progress === 'bar' ? uiText('bars') : uiText('barsAndNumbers');
}

function progressRow(context: ProjectKanbanOptionsContext): ViewOptionsRow {
  return {
    kind: 'single',
    icon: 'chart-no-axes-column-increasing',
    label: uiText('progress'),
    displayValue: () => progressDisplay(context.settings().progress),
    activeValue: () => context.settings().progress,
    options: [
      { value: 'hidden', label: uiText('hidden') },
      { value: 'bar', label: uiText('bars') },
      { value: 'full', label: uiText('barsAndNumbers'), isDefault: true },
    ],
    onSelect: (value) =>
      applyMutation(context, () => {
        context.settings().progress = value === 'bar' || value === 'hidden' ? value : 'full';
      }),
  };
}

function booleanRow(
  context: ProjectKanbanOptionsContext,
  key: 'showEmptyFields' | 'showEmptyProgress',
  label: string,
  icon: string,
): ViewOptionsRow {
  return {
    kind: 'single',
    icon,
    label,
    displayValue: () => (context.settings()[key] ? uiText('show') : uiText('hide')),
    activeValue: () => (context.settings()[key] ? 'show' : 'hide'),
    options: [
      { value: 'hide', label: uiText('hide'), isDefault: true },
      { value: 'show', label: uiText('show') },
    ],
    onSelect: (value) =>
      applyMutation(context, () => {
        setBoolean(context.settings(), key, value);
      }),
  };
}

function emptyColumnsRow(context: ProjectKanbanOptionsContext): ViewOptionsRow {
  return {
    kind: 'single',
    icon: 'columns-3',
    label: uiText('emptyColumns'),
    displayValue: () =>
      context.settings().emptyColumns === 'compact' ? uiText('compact') : uiText('expanded'),
    activeValue: () => context.settings().emptyColumns,
    options: [
      { value: 'compact', label: uiText('compact'), isDefault: true },
      { value: 'expanded', label: uiText('expanded') },
    ],
    onSelect: (value) =>
      applyMutation(context, () => {
        context.settings().emptyColumns = value === 'expanded' ? 'expanded' : 'compact';
      }),
  };
}

function groupRow(context: ProjectKanbanOptionsContext): ViewOptionsRow {
  return {
    kind: 'single',
    icon: 'layout-list',
    label: uiText('groupBy'),
    displayValue: () =>
      effectiveSettings(context).groupBy === 'status'
        ? uiText('statusColumns')
        : labelFor(context, effectiveSettings(context).groupBy),
    activeValue: () => optionFieldId(context, effectiveSettings(context).groupBy),
    options: [
      { value: 'none', label: uiText('none') },
      { value: 'status', label: uiText('statusColumns'), isDefault: true },
      ...groupFieldOptions(context),
    ],
    onSelect: (value) =>
      applyMutation(context, () => {
        context.settings().groupBy = value;
      }),
  };
}

function updateSort(settings: ProjectKanbanSettings, field: string): void {
  if (field === 'none') {
    settings.sortBy = { field: 'none', dir: 'asc' };
    return;
  }
  if (!sameProjectPropertyName(settings.sortBy.field, field)) {
    settings.sortBy = { field, dir: 'asc' };
    return;
  }
  settings.sortBy = { field, dir: settings.sortBy.dir === 'asc' ? 'desc' : 'asc' };
}

function sortRow(context: ProjectKanbanOptionsContext): ViewOptionsRow {
  return {
    kind: 'single',
    icon: 'arrow-up-down',
    label: uiText('sortBy'),
    displayValue: () => {
      const settings = effectiveSettings(context);
      const label = labelFor(context, settings.sortBy.field);
      const arrow = settings.sortBy.dir === 'asc' ? '↑' : '↓';
      return settings.sortBy.field === 'none' ? uiText('manual') : `${label} ${arrow}`;
    },
    activeValue: () => optionFieldId(context, effectiveSettings(context).sortBy.field),
    options: [
      { value: 'none', label: uiText('manual') },
      ...context.fields().map((field) => ({
        value: field.id,
        label: () => {
          const settings = effectiveSettings(context);
          const label = labelFor(context, field.id);
          const arrow = settings.sortBy.dir === 'asc' ? '↑' : '↓';
          return `${label} ${sameProjectPropertyName(settings.sortBy.field, field.id) ? arrow : ''}`.trim();
        },
      })),
    ],
    onSelect: (value) =>
      applyMutation(context, () => {
        updateSort(context.settings(), value);
      }),
  };
}

/** Builds the board-specific rows inside the existing project view-options surface. */
export function projectKanbanOptionsRows(context: ProjectKanbanOptionsContext): ViewOptionsRow[] {
  return [
    groupRow(context),
    sortRow(context),
    {
      kind: 'group',
      icon: 'columns-3',
      label: uiText('kanban'),
      displayValue: uiText('sixOptions'),
      rows: [
        projectCardFieldsOptionsRow(context, { label: uiText('cardFields') }),
        descriptionRow(context),
        progressRow(context),
        booleanRow(context, 'showEmptyFields', uiText('emptyFields'), 'rows-3'),
        booleanRow(context, 'showEmptyProgress', uiText('progressWithoutTasks'), 'circle-slash-2'),
        emptyColumnsRow(context),
      ],
    },
  ];
}

export function isProjectKanbanCustomized(
  settings: ProjectKanbanSettings,
  tableSettings: Parameters<typeof buildDefaultProjectKanbanSettings>[0],
): boolean {
  const preferences = normalizeProjectKanbanSettings(
    projectKanbanPreferences(settings),
    tableSettings,
  );
  const defaults = normalizeProjectKanbanSettings(
    projectKanbanPreferences(buildDefaultProjectKanbanSettings(tableSettings)),
    tableSettings,
  );
  return JSON.stringify(preferences) !== JSON.stringify(defaults);
}

function projectKanbanPreferences({
  manualOrder: _manualOrder,
  ...preferences
}: ProjectKanbanSettings): Omit<ProjectKanbanSettings, 'manualOrder'> {
  return preferences;
}
