import { setIcon } from 'obsidian';
import type { TaskPriority } from '../tasks';

/** The task inspector and rule editor use the same flag, including the neutral None state. */
export function renderPriorityFlag(host: HTMLElement, priority: TaskPriority): HTMLElement {
  const flag = host.createSpan({
    cls: 'abyss-priority-option-flag',
    attr: { 'aria-hidden': 'true', 'data-priority': priority },
  });
  setIcon(flag, 'flag');
  return flag;
}
