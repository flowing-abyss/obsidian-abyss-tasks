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

function visibilityRow(
  context: Context,
  field: 'showGrid' | 'showUnlinked',
  label: string,
  icon: string,
): ViewOptionsRow {
  return {
    kind: 'single',
    label,
    icon,
    displayValue: () => (context.read()[field] ? 'Show' : 'Hidden'),
    activeValue: () => String(context.read()[field]),
    options: [
      { value: 'true', label: 'Show', isDefault: true },
      { value: 'false', label: 'Hidden' },
    ],
    onSelect: (value) => {
      context.update({ [field]: value === 'true' });
    },
  };
}

export function taskCanvasOptionsRows(context: Context): ViewOptionsRow[] {
  return [
    context.sort,
    taskStatusOptionsRow(context),
    taskDescriptionOptionsRow(context),
    taskMetadataOptionsRow(context),
    visibilityRow(context, 'showGrid', 'Grid', 'layout-grid'),
    visibilityRow(context, 'showUnlinked', 'Unlinked tasks', 'unlink'),
  ];
}
