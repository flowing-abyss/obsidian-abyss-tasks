import { uiText } from '../../languages/messages';
import type { TaskStatusDef } from '../../settings/types';
import type { TaskTimelineSettings } from '../../task-lists/taskTimelineSettings';
import type { ViewOptionsRow } from '../../ui/ViewOptionsPopover';
import { timelineScales } from '../timeline/timelinePresentation';
import {
  taskDescriptionOptionsRow,
  taskMetadataOptionsRow,
  taskStatusOptionsRow,
} from './TaskKanbanOptions';
interface Context {
  read(): TaskTimelineSettings;
  update(patch: Partial<TaskTimelineSettings>): void;
  statuses(): readonly TaskStatusDef[];
  readonly group: ViewOptionsRow;
  readonly sort: ViewOptionsRow;
}
function visibilityRow(
  context: Context,
  field: 'showScheduled' | 'showUnscheduled',
  label: string,
  icon: string,
): ViewOptionsRow {
  return {
    kind: 'single',
    label,
    icon,
    displayValue: () => (context.read()[field] ? uiText('show') : uiText('hidden')),
    activeValue: () => String(context.read()[field]),
    options: [
      { value: 'true', label: uiText('show'), isDefault: true },
      { value: 'false', label: uiText('hidden') },
    ],
    onSelect: (value) => {
      context.update({ [field]: value === 'true' });
    },
  };
}
export function taskTimelineOptionsRows(context: Context): ViewOptionsRow[] {
  return [
    context.group,
    context.sort,
    taskStatusOptionsRow(context),
    {
      kind: 'single',
      icon: 'calendar-range',
      label: uiText('scale'),
      displayValue: () =>
        timelineScales().find(([value]) => value === context.read().scale)?.[1] ?? uiText('month'),
      activeValue: () => context.read().scale,
      options: timelineScales().map(([value, label]) => ({
        value,
        label,
        isDefault: value === 'month',
      })),
      onSelect: (value) => {
        const scale = timelineScales().find(([candidate]) => candidate === value)?.[0];
        if (scale !== undefined) context.update({ scale });
      },
    },
    taskDescriptionOptionsRow(context),
    taskMetadataOptionsRow(context),
    visibilityRow(context, 'showScheduled', uiText('scheduled'), 'diamond'),
    visibilityRow(context, 'showUnscheduled', uiText('undatedTasks'), 'calendar-off'),
  ];
}
