import { uiText } from '../../languages/messages';
/** The shared bottom capture action; its owner retains the editor and return focus. */
export function renderAddTaskTrigger(
  host: HTMLElement,
  activate: (trigger: HTMLButtonElement) => void,
  label = uiText('addTask'),
): HTMLButtonElement {
  const trigger = host.createEl('button', {
    cls: 'abyss-add-task-trigger',
    attr: { type: 'button' },
  });
  trigger.createSpan({ cls: 'abyss-add-task-plus', text: '+', attr: { 'aria-hidden': 'true' } });
  trigger.createSpan({ cls: 'abyss-add-task-label', text: label });
  trigger.addEventListener('click', () => {
    activate(trigger);
  });
  return trigger;
}
