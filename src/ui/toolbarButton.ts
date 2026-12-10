import { writeAttribute, writeIcon, writeTooltip } from './guardedDomWrites';

export function setToolbarAction(button: HTMLButtonElement, label: string, icon: string): void {
  writeIcon(button, icon);
  writeTooltip(button, label);
  writeAttribute(button, 'aria-label', label);
}

export function createToolbarButton(
  host: HTMLElement,
  label: string,
  icon: string,
): HTMLButtonElement {
  const button = host.createEl('button', { cls: 'clickable-icon', attr: { type: 'button' } });
  setToolbarAction(button, label, icon);
  return button;
}
