import { getIconIds, Platform, setIcon, Setting } from 'obsidian';
import { uiText } from '../languages/messages';
import {
  createSearchWordSegmenter,
  matchesSearchText,
  prepareSearchQuery,
  type SearchWordSegmenter,
  TaskSearchError,
} from '../tasks';
import { labelWithElement } from './guardedDomWrites';
import { handleLocalSearchKey } from './localSearchKeys';

function matchingIcons(
  iconIds: readonly string[],
  selected: string,
  query: string,
  segment: SearchWordSegmenter,
): string[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') {
    const first = iconIds.slice(0, 48);
    if (!first.includes(selected) && iconIds.includes(selected)) {
      first.pop();
      first.unshift(selected);
    }
    return first;
  }
  try {
    const prepared = prepareSearchQuery(query, segment);
    return iconIds
      .filter((id) => id.toLowerCase().includes(needle) || matchesSearchText(id, prepared, segment))
      .slice(0, 48);
  } catch (error) {
    if (error instanceof TaskSearchError && error.code === 'invalid-query') return [];
    throw error;
  }
}

/** Search the host's icon registry. An empty selection restores the caller's default. */
export function renderIconPicker(
  host: HTMLElement,
  label: string,
  initial: string,
  change: (icon: string) => void,
): () => void {
  const wrap = host.createDiv({ cls: 'abyss-status-icon-field' });
  wrap.tabIndex = -1;
  const inputHost = wrap.createDiv({ cls: 'abyss-status-icon-input-host' });
  const setting = new Setting(inputHost).setName(label);
  const results = inputHost.createDiv({ cls: 'abyss-status-icon-results' });
  const iconIds = [...new Set(getIconIds().map((id) => id.replace(/^lucide-/u, '')))];
  const segment = createSearchWordSegmenter();
  let selected = initial;
  let input!: HTMLInputElement;
  setting.addText((text) => {
    input = text.inputEl;
    labelWithElement(input, setting.nameEl);
    text.setPlaceholder(uiText('searchLucideIcons')).onChange(render);
  });

  function addChoice(icon: string, query: string): HTMLButtonElement {
    const clear = icon === '';
    const cell = results.createEl('button', {
      cls: 'abyss-status-icon-result',
      attr: {
        type: 'button',
        'data-icon': icon,
        'aria-label': clear ? uiText('clearIcon') : uiText('selectIconValue', { icon }),
        'aria-pressed': String(icon === selected),
      },
    });
    cell.toggleClass('abyss-status-icon-clear', clear);
    cell.toggleClass('is-selected', icon === selected);
    const preview = cell.createSpan({ cls: 'abyss-status-icon-result-icon' });
    if (clear) preview.setText('—');
    else setIcon(preview, icon);
    cell.addEventListener('click', () => {
      selected = icon;
      render(query, icon);
      change(icon);
    });
    return cell;
  }

  function render(query: string, focusIcon?: string): void {
    results.empty();
    const clear = addChoice('', query);
    const matches = matchingIcons(iconIds, selected, query, segment);
    if (matches.length === 0)
      results.createDiv({ cls: 'abyss-status-icon-empty', text: uiText('noIconsFound') });
    for (const id of matches) {
      const cell = addChoice(id, query);
      if (id === focusIcon) cell.focus({ preventScroll: true });
    }
    if (focusIcon === '') clear.focus({ preventScroll: true });
  }

  render('');
  const localKey = (event: KeyboardEvent): void => {
    handleLocalSearchKey(event, { input, owner: wrap }, Platform.isMacOS ? 'meta' : 'ctrl');
  };
  wrap.addEventListener('keydown', localKey);
  return () => {
    wrap.removeEventListener('keydown', localKey);
  };
}
