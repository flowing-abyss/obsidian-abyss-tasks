import type { TaskStatusDef } from '../../settings/types';
import type { TaskCanvasSettings } from '../../task-lists/taskCanvasSettings';
import type { ViewOptionsRow } from '../../ui/ViewOptionsPopover';
import {
  taskDescriptionOptionsRow,
  taskMetadataOptionsRow,
  taskStatusOptionsRow,
} from './TaskKanbanOptions';

interface Context {
  read(): TaskCanvasSettings;
  update(patch: Partial<TaskCanvasSettings>): void;
  statuses(): readonly TaskStatusDef[];
  readonly sort: ViewOptionsRow;
}

function gridRow(context: Context): ViewOptionsRow {
  return {
    kind: 'single',
    label: 'Grid',
    icon: 'layout-grid',
    displayValue: () => (context.read().showGrid ? 'Show' : 'Hidden'),
    activeValue: () => String(context.read().showGrid),
    options: [
      { value: 'true', label: 'Show', isDefault: true },
      { value: 'false', label: 'Hidden' },
    ],
    onSelect: (value) => {
      context.update({ showGrid: value === 'true' });
    },
  };
}

function unlinkedRow(context: Context): ViewOptionsRow {
  const mode = (): TaskCanvasSettings['unlinkedFilter'] | 'hidden' => {
    const settings = context.read();
    return settings.showUnlinked ? settings.unlinkedFilter : 'hidden';
  };
  const labels = { active: 'Active', all: 'All', hidden: 'Hidden' };
  const rows = { 1: '1 row', 2: '2 rows' };
  return {
    kind: 'multi',
    label: 'Unlinked tasks',
    icon: 'unlink',
    displayValue: () => `${labels[mode()]} · ${rows[context.read().unlinkedRows]}`,
    presets: (['active', 'all', 'hidden'] as const).map((value) => ({
      label: labels[value],
      active: () => mode() === value,
      onSelect: () => {
        context.update(
          value === 'hidden'
            ? { showUnlinked: false }
            : { showUnlinked: true, unlinkedFilter: value },
        );
      },
    })),
    preserveOrder: true,
    selected: () => [String(context.read().unlinkedRows)],
    options: Object.entries(rows).map(([value, label]) => ({ value, label })),
    onToggle: (value) => {
      context.update({ unlinkedRows: value === '2' ? 2 : 1 });
    },
  };
}

export function taskCanvasOptionsRows(context: Context): ViewOptionsRow[] {
  return [
    context.sort,
    taskStatusOptionsRow(context),
    taskDescriptionOptionsRow(context),
    taskMetadataOptionsRow(context),
    gridRow(context),
    unlinkedRow(context),
  ];
}
