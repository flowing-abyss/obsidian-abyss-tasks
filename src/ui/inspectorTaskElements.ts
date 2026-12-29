import { setTooltip } from 'obsidian';
import { uiText } from '../languages/messages';
import type { DependencyDirection } from '../tasks';
import { dependencyDirectionLabel } from './taskDependencyPresentation';

export function inspectorTaskHeader(parent: HTMLElement): HTMLElement {
  return parent.createDiv({ cls: 'abyss-right-header' });
}

export function inspectorTitleEditor(header: HTMLElement, startHeight = 0): HTMLTextAreaElement {
  const field = header.createEl('textarea', { cls: 'abyss-right-title abyss-right-title-edit' });
  field.rows = 1;
  if (startHeight > 0) field.setCssStyles({ height: `${startHeight}px` });
  field.addEventListener('input', () => {
    // Keep fractional line heights intact when scrollHeight rounds up.
    if (startHeight > 0) field.setCssStyles({ height: `${startHeight}px` });
    else field.style.removeProperty('height');
    if (field.scrollHeight > field.clientHeight)
      field.setCssStyles({ height: `${field.scrollHeight}px` });
  });
  return field;
}

export function revealCommentComposer(
  input: HTMLTextAreaElement | null,
): HTMLTextAreaElement | null {
  if (input?.hasClass('is-collapsed') === true) {
    input.removeClass('is-collapsed');
    if (input.parentElement !== null) updateInspectorEmpty(input.parentElement, false);
  }
  return input;
}

/** Filtering already knows the result count. Only a dismissed composer needs to check the rows. */
export function updateInspectorEmpty(
  list: HTMLElement,
  empty = list.querySelector(
    '.abyss-subtask-row:not(.is-filtered-out):not(.abyss-undo-row), .abyss-comment-row:not(.is-filtered-out)',
  ) === null,
): void {
  const hint = list.querySelector<HTMLElement>('.abyss-inspector-empty');
  if (
    empty &&
    list.querySelector('.abyss-subtask-new-input, .abyss-comment-input:not(.is-collapsed)') === null
  )
    (hint ?? list.createDiv({ cls: 'abyss-inspector-empty' })).setText(uiText('noResults'));
  else hint?.remove();
}

export function inspectorDependencySection(
  parent: HTMLElement,
  direction: DependencyDirection,
): { section: HTMLElement; list: HTMLElement } {
  const section = parent.createDiv({
    cls: 'abyss-right-section abyss-dep-section',
    attr: { 'data-dependency-direction': direction },
  });
  section
    .createDiv({ cls: 'abyss-right-section-header' })
    .createSpan({ cls: 'abyss-right-section-label', text: dependencyDirectionLabel(direction) });
  return { section, list: section.createDiv({ cls: 'abyss-subtask-list' }) };
}

export function inspectorDependencyRow(
  parent: HTMLElement,
  state: string,
  unavailable = false,
): HTMLElement {
  return parent.createDiv({
    cls: `abyss-subtask-row abyss-dep-row${unavailable ? ' is-unavailable' : ''}`,
    attr: { 'data-state': state },
  });
}

export function inspectorDependencyTitle(
  row: HTMLElement,
  presentation: { done: boolean; title: string },
  tag: 'span' | 'button',
): void {
  const title = row.createEl(tag, {
    cls: `abyss-subtask-label abyss-dep-title${presentation.done ? ' is-done' : ''}`,
    text: presentation.title,
    attr: tag === 'button' ? { type: 'button' } : {},
  });
  setTooltip(title, presentation.title);
}
