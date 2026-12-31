import { setIcon } from 'obsidian';
import { noteNameOfPath } from '../markdown/noteName';
import type { TagAppearanceOverride } from '../settings/types';
import { writeClass, writeOptionalAttribute, writeText } from './guardedDomWrites';

export type TagAppearanceLookup = (tag: string) => TagAppearanceOverride | undefined;

export function updateTaskTagContent(
  element: HTMLElement,
  tag: string,
  appearance?: TagAppearanceOverride,
): void {
  const { color, displayName } = appearance ?? {};
  writeText(element, displayName ?? tag);
  writeOptionalAttribute(element, 'title', displayName === undefined ? undefined : tag);
  writeClass(element, 'abyss-task-tag--colored', color !== undefined && color !== '');
  if (color === undefined || color === '') element.style.removeProperty('--abyss-tag-color');
  else if (element.style.getPropertyValue('--abyss-tag-color') !== color)
    element.setCssProps({ '--abyss-tag-color': color });
}

export function renderTaskTagContent(
  host: HTMLElement,
  tag: string,
  appearance?: TagAppearanceOverride,
): HTMLElement {
  const element = host.createSpan({ cls: 'abyss-task-tag', attr: { 'data-tag': tag } });
  updateTaskTagContent(element, tag, appearance);
  return element;
}

export function renderSourceNoteContent(
  host: HTMLElement,
  filePath: string,
  icon: 'file-text' | 'inbox' = 'file-text',
  label?: string,
): HTMLElement {
  const chip = host.createSpan({ cls: 'abyss-task-source-note', attr: { title: filePath } });
  setIcon(chip.createSpan({ cls: 'abyss-task-source-note-icon' }), icon);
  chip.createSpan({ cls: 'abyss-task-source-note-name', text: label ?? noteNameOfPath(filePath) });
  return chip;
}
