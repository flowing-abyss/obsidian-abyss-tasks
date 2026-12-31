import { setIcon, Setting } from 'obsidian';
import { uiText } from '../../languages/messages';
import { normalizeTag, tagComparisonKey } from '../../markdown/tagSyntax';
import { normalizeTagPrefix } from '../../tags/effectiveTagGroups';
import { tagAppearanceFor, tagAppearanceOwner } from '../../tags/tagColor';
import type { TagGroup } from '../types';

function relativePath(group: TagGroup, tag: string): string {
  if (group.mode !== 'prefix') return tag;
  const prefix = normalizeTagPrefix(group.prefix ?? '');
  const start = prefix === undefined ? 0 : tagComparisonKey(prefix).length + 2;
  return start < tag.length ? tag.slice(start) : tag;
}

function customization(
  tag: string,
  group: TagGroup,
  groups: readonly TagGroup[],
): ReturnType<typeof tagAppearanceFor> | undefined {
  if (
    normalizeTag(tag) !== tag ||
    tagComparisonKey(tag) !== tag ||
    tagAppearanceOwner(tag, groups) !== group
  )
    return undefined;
  const appearance = tagAppearanceFor(tag, groups);
  return appearance.ownColor === undefined && appearance.displayName === undefined
    ? undefined
    : appearance;
}

function renderBadge(
  host: HTMLElement,
  tag: string,
  label: string,
  color: string | undefined,
): HTMLButtonElement {
  const pill = host.createDiv({ cls: 'multi-select-pill abyss-tag-pill' });
  pill.title = tag;
  if (color !== undefined) {
    const marker = pill.createSpan({ cls: 'abyss-group-dot' });
    marker.style.background = color;
  }
  pill.createSpan({ cls: 'multi-select-pill-content', text: label });
  const button = pill.createEl('button', {
    cls: 'clickable-icon',
    attr: { type: 'button', 'aria-label': uiText('resetTagAppearanceFor', { tag }) },
  });
  setIcon(button, 'x');
  return button;
}

/** Replace just the badges so a selector or color edit can keep its focus and selection. */
export function renderTagAppearanceBadges(
  actions: HTMLElement,
  groups: readonly TagGroup[],
  onReset: (tag: string) => void,
): void {
  const card = actions.parentElement;
  if (card === null) return;
  card.querySelector('.abyss-tag-customizations')?.remove();
  const group = groups.find((candidate) => candidate.id === actions.dataset['tagGroupActions']);
  if (group?.tagOverrides === undefined) return;
  let row: Setting | undefined;
  for (const tag of Object.keys(group.tagOverrides)) {
    const appearance = customization(tag, group, groups);
    if (appearance === undefined) continue;
    if (row === undefined) {
      row = new Setting(card).setName(uiText('customizedTags'));
      row.settingEl.addClass('abyss-tag-customizations');
      actions.before(row.settingEl);
    }
    const label = appearance.displayName ?? relativePath(group, tag);
    const button = renderBadge(row.controlEl, tag, label, appearance.color);
    button.addEventListener('click', () => {
      if (card.contains(button)) onReset(tag);
    });
  }
}
