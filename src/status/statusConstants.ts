import { uiText } from '../languages/messages';
import type { TaskStatusType } from '../tasks/domain/types';

/** Canonical display/grouping order for the four status types. */
export const TYPE_ORDER: TaskStatusType[] = ['todo', 'in-progress', 'done', 'cancelled'];

/** Human-readable labels for the four status types, used by settings/menus. */
export const TYPE_LABELS: Record<TaskStatusType, string> = {
  get todo() {
    return uiText('todoStatus');
  },
  get 'in-progress'() {
    return uiText('inProgress');
  },
  get done() {
    return uiText('done');
  },
  get cancelled() {
    return uiText('cancelled');
  },
};

/** The "Active" statusGroups preset: not-yet-done work. */
export const ACTIVE_STATUS_GROUPS: TaskStatusType[] = ['todo', 'in-progress'];

/** The "All" statusGroups preset: every status type. */
export const ALL_STATUS_GROUPS: TaskStatusType[] = [...TYPE_ORDER];
