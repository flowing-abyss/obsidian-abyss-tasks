import { expectDefined } from '../helpers';

export function chooseTaskView(root: ParentNode, name: string): void {
  const existing = root.querySelector<HTMLButtonElement>(
    `.abyss-task-collection-mode[aria-label="${name} view"]`,
  );
  if (existing !== null) {
    existing.click();
    return;
  }
  expectDefined(root.querySelector<HTMLButtonElement>('.abyss-task-view-add')).click();
  expectDefined(
    [...root.querySelectorAll<HTMLButtonElement>('.abyss-task-view-menu button')].find(
      (button) => button.textContent === `${name} view`,
    ),
  ).click();
}
