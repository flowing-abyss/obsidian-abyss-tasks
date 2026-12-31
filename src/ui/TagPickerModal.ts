import { Modal, Platform, setIcon, type App } from 'obsidian';
import { uiText } from '../languages/messages';
import { sameTag } from '../markdown/tagSyntax';
import { isRealmHTMLElement } from './domRealm';
import { isImeOwnedEvent } from './ime';
import { noInteractionOwnership, type InteractionOwnershipPort } from './interactionOwnership';
import { handleLocalSearchKey } from './localSearchKeys';
import { TagChoices } from './tagDropdown';
import type { TagAppearanceLookup } from './taskMetadataContent';

type TagState = 'checked' | 'partial' | 'removing' | 'unchecked';
const TAG_STATE_ICONS: Partial<Record<TagState, string>> = {
  checked: 'check',
  partial: 'minus',
  removing: 'x',
};

function pressedState(state: TagState): string {
  if (state === 'partial') return 'mixed';
  return state === 'checked' ? 'true' : 'false';
}

function tagNavigationDirection(event: KeyboardEvent): -1 | 1 | undefined {
  if (
    isImeOwnedEvent(event) ||
    event.defaultPrevented ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey
  )
    return undefined;
  if (event.key === 'ArrowDown') return 1;
  if (event.key === 'ArrowUp') return -1;
  return undefined;
}

export class TagPickerModal extends Modal {
  private readonly bulk_abyssPrivate: boolean;
  private readonly getTagAppearance_abyssPrivate: TagAppearanceLookup;
  private readonly currentTags_abyssPrivate: Set<string>;
  private readonly partialTags_abyssPrivate: Set<string>;
  private readonly candidates_abyssPrivate: readonly string[];
  private readonly onCommit_abyssPrivate: (toAdd: string[], toRemove: string[]) => void;
  private readonly interactionOwnership_abyssPrivate: InteractionOwnershipPort;
  private choices_abyssPrivate!: TagChoices;
  private readonly pending_abyssPrivate = new Map<string, boolean>(); // true=add, false=remove
  private searchEl_abyssPrivate!: HTMLInputElement;
  private listEl_abyssPrivate!: HTMLElement;
  private allTags_abyssPrivate: string[] = [];
  private cancelScheduledFocus_abyssPrivate: (() => void) | undefined = undefined;
  private stopWatchingFocus_abyssPrivate: (() => void) | undefined = undefined;
  private ownershipToken_abyssPrivate: { release(): void } | null = null;

  constructor(
    ...args: [
      App,
      TagAppearanceLookup,
      Set<string>,
      Set<string>,
      readonly string[],
      (toAdd: string[], toRemove: string[]) => void,
      InteractionOwnershipPort?,
      boolean?,
    ]
  ) {
    const [
      app,
      getTagAppearance,
      currentTags,
      partialTags,
      candidates,
      onCommit,
      ownership,
      bulk = false,
    ] = args;
    super(app);
    this.bulk_abyssPrivate = bulk;
    this.getTagAppearance_abyssPrivate = getTagAppearance;
    this.currentTags_abyssPrivate = currentTags;
    this.partialTags_abyssPrivate = partialTags;
    this.candidates_abyssPrivate = candidates;
    this.onCommit_abyssPrivate = onCommit;
    this.interactionOwnership_abyssPrivate = ownership ?? noInteractionOwnership;
    this.modalEl.addClass('abyss-tag-picker-modal', 'abyss-scroll-root');
    this.setTitle(uiText('selectTags'));
    this.contentEl.addEventListener('keydown', (event) => {
      if (!this.findLocalSearch_abyssPrivate(event)) this.navigateTags_abyssPrivate(event);
    });
  }

  override onOpen(): void {
    this.ownershipToken_abyssPrivate?.release();
    this.ownershipToken_abyssPrivate = this.interactionOwnership_abyssPrivate.acquire({
      blocksShortcuts: true,
    });
    this.choices_abyssPrivate = new TagChoices(this.getTagAppearance_abyssPrivate);
    const selected = [...this.currentTags_abyssPrivate, ...this.partialTags_abyssPrivate];
    const selectedSet = new Set(selected);
    this.allTags_abyssPrivate = [
      ...selected,
      ...[...new Set(this.candidates_abyssPrivate)]
        .filter((tag) => !selectedSet.has(tag))
        .sort((a, b) => {
          const [ac, bc] = [a.slice(1), b.slice(1)];
          const [ar, br] = [ac.split('/')[0] ?? '', bc.split('/')[0] ?? ''];
          if (ar !== br) return ar.localeCompare(br);
          return ac.localeCompare(bc);
        }),
    ];

    const { contentEl } = this;
    contentEl.empty();

    this.searchEl_abyssPrivate = contentEl.createEl('input', {
      cls: 'abyss-tag-picker-search',
      attr: { type: 'text', placeholder: uiText('searchTagsLabel') },
    });
    this.searchEl_abyssPrivate.addEventListener('input', () => {
      this.renderList_abyssPrivate(this.searchEl_abyssPrivate.value);
    });

    this.listEl_abyssPrivate = contentEl.createDiv({ cls: 'abyss-tag-picker-list' });
    this.renderList_abyssPrivate('');
    this.cancelScheduledFocus_abyssPrivate?.();
    this.stopWatchingFocus_abyssPrivate?.();
    const ownerWindow = contentEl.ownerDocument.defaultView;
    if (ownerWindow !== null) {
      const refresh = (): void => {
        this.refreshAppearances_abyssPrivate();
      };
      ownerWindow.addEventListener('focus', refresh);
      this.stopWatchingFocus_abyssPrivate = () => {
        ownerWindow.removeEventListener('focus', refresh);
      };
      const timer = ownerWindow.setTimeout(() => {
        this.cancelScheduledFocus_abyssPrivate = undefined;
        this.searchEl_abyssPrivate.focus();
      }, 10);
      this.cancelScheduledFocus_abyssPrivate = () => {
        ownerWindow.clearTimeout(timer);
      };
    }
  }

  private refreshAppearances_abyssPrivate(): void {
    const list = this.listEl_abyssPrivate;
    const focused = list.ownerDocument.activeElement;
    const active = list.contains(focused) ? focused : null;
    this.choices_abyssPrivate = new TagChoices(this.getTagAppearance_abyssPrivate);
    this.renderList_abyssPrivate(this.searchEl_abyssPrivate.value);
    if (active === null) return;
    const attr = active.hasAttribute('data-remove-tag') ? 'data-remove-tag' : 'data-tag';
    this.focusTag_abyssPrivate(active.getAttribute(attr) ?? undefined, attr);
  }

  private findLocalSearch_abyssPrivate(event: KeyboardEvent): boolean {
    if (
      this.ownershipToken_abyssPrivate !== null &&
      event.code === 'KeyF' &&
      handleLocalSearchKey(
        event,
        { input: this.searchEl_abyssPrivate, owner: this.contentEl },
        Platform.isMacOS ? 'meta' : 'ctrl',
      )
    ) {
      this.cancelScheduledFocus_abyssPrivate?.();
      this.cancelScheduledFocus_abyssPrivate = undefined;
      return true;
    }
    return false;
  }

  private navigateTags_abyssPrivate(event: KeyboardEvent): void {
    const direction = tagNavigationDirection(event);
    if (direction === undefined) return;
    const target = event.target;
    if (!isRealmHTMLElement(target)) return;
    const buttons = Array.from(
      this.listEl_abyssPrivate.querySelectorAll<HTMLButtonElement>('[data-tag]'),
    );
    const origin = target.closest<HTMLButtonElement>('[data-tag]');
    let index = origin === null ? -1 : buttons.indexOf(origin);
    if (target === this.searchEl_abyssPrivate) index = direction === 1 ? -1 : buttons.length;
    else if (index < 0) return;
    else if (index === 0 && direction === -1) {
      event.preventDefault();
      this.searchEl_abyssPrivate.focus({ preventScroll: true });
      return;
    }
    const next = buttons[Math.min(buttons.length - 1, Math.max(0, index + direction))];
    if (next === undefined) return;
    event.preventDefault();
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: 'nearest' });
  }

  private effectiveState_abyssPrivate(tag: string): TagState {
    if (this.pending_abyssPrivate.has(tag)) {
      if (this.pending_abyssPrivate.get(tag) ?? false) return 'checked';
      return [...this.partialTags_abyssPrivate].some((candidate) => sameTag(candidate, tag))
        ? 'removing'
        : 'unchecked';
    }
    if ([...this.currentTags_abyssPrivate].some((candidate) => sameTag(candidate, tag)))
      return 'checked';
    if ([...this.partialTags_abyssPrivate].some((candidate) => sameTag(candidate, tag)))
      return 'partial';
    return 'unchecked';
  }

  private toggle_abyssPrivate(tag: string): void {
    const state = this.effectiveState_abyssPrivate(tag);
    if ([...this.currentTags_abyssPrivate].some((candidate) => sameTag(candidate, tag))) {
      this.toggleCurrentTag_abyssPrivate(tag, state);
    } else if ([...this.partialTags_abyssPrivate].some((candidate) => sameTag(candidate, tag))) {
      this.togglePartialTag_abyssPrivate(tag, state);
    } else {
      if (state === 'unchecked') this.pending_abyssPrivate.set(tag, true);
      else this.pending_abyssPrivate.delete(tag);
    }
    this.renderList_abyssPrivate(this.searchEl_abyssPrivate.value, tag);
  }

  private removeFromAll_abyssPrivate(tag: string): void {
    this.pending_abyssPrivate.set(tag, false);
    this.renderList_abyssPrivate(this.searchEl_abyssPrivate.value, tag);
  }

  private toggleCurrentTag_abyssPrivate(tag: string, state: TagState): void {
    if (state === 'checked') this.pending_abyssPrivate.set(tag, false);
    else {
      this.pending_abyssPrivate.delete(tag);
      if (this.bulk_abyssPrivate) this.pending_abyssPrivate.set(tag, true);
    }
  }

  private togglePartialTag_abyssPrivate(tag: string, state: TagState): void {
    if (state === 'partial') this.pending_abyssPrivate.set(tag, true);
    else if (state === 'checked') this.pending_abyssPrivate.set(tag, false);
    else this.pending_abyssPrivate.delete(tag);
  }

  private renderList_abyssPrivate(query: string, focusTag?: string): void {
    this.listEl_abyssPrivate.empty();
    const filtered = this.choices_abyssPrivate.matching(this.allTags_abyssPrivate, query);
    const selected = filtered.filter(
      (tag) =>
        [...this.currentTags_abyssPrivate].some((candidate) => sameTag(candidate, tag)) ||
        [...this.partialTags_abyssPrivate].some((candidate) => sameTag(candidate, tag)),
    );
    this.renderSelected_abyssPrivate(selected);
    this.renderHierarchy_abyssPrivate(filtered.filter((tag) => !selected.includes(tag)));
    if (filtered.length === 0) {
      this.listEl_abyssPrivate.createDiv({
        cls: 'abyss-tag-picker-empty',
        text: uiText('noTagsFound'),
      });
    }
    this.focusTag_abyssPrivate(focusTag);
  }

  private renderSelected_abyssPrivate(selected: readonly string[]): void {
    if (selected.length > 0) {
      this.listEl_abyssPrivate.createDiv({
        cls: 'abyss-tag-picker-section-label',
        text: uiText('selected'),
      });
      for (const tag of selected) this.renderItem_abyssPrivate(tag);
    }
  }

  private renderHierarchy_abyssPrivate(available: readonly string[]): void {
    const assignable = new Set(this.allTags_abyssPrivate);
    const renderedHeadings = new Set<string>();
    for (const tag of available) {
      const segments = tag.slice(1).split('/');
      for (let depth = 1; depth < segments.length; depth += 1) {
        const ancestor = `#${segments.slice(0, depth).join('/')}`;
        if (!assignable.has(ancestor) && !renderedHeadings.has(ancestor)) {
          renderedHeadings.add(ancestor);
          const heading = this.listEl_abyssPrivate.createDiv({
            cls: 'abyss-tag-picker-heading',
            text: this.choices_abyssPrivate.label(ancestor),
            attr: { 'data-depth': String(depth - 1) },
          });
          heading.setCssProps({ '--abyss-tag-indent': `${(depth - 1) * 14}px` });
        }
      }
      this.renderItem_abyssPrivate(tag, segments.length - 1);
    }
  }

  private focusTag_abyssPrivate(
    focusTag: string | undefined,
    attr: 'data-tag' | 'data-remove-tag' = 'data-tag',
  ): void {
    if (focusTag === undefined || focusTag.length === 0) return;
    const item = Array.from(
      this.listEl_abyssPrivate.querySelectorAll<HTMLButtonElement>(`[${attr}]`),
    ).find((button) => button.getAttribute(attr) === focusTag);
    (item ?? this.searchEl_abyssPrivate).focus({ preventScroll: true });
  }

  private renderItem_abyssPrivate(tag: string, depth = 0): void {
    const state = this.effectiveState_abyssPrivate(tag);
    const row = this.listEl_abyssPrivate.createDiv({ cls: 'abyss-tag-picker-row' });
    const item = row.createEl('button', {
      cls: `abyss-tag-picker-item abyss-tag-picker-item--${state}`,
      attr: {
        type: 'button',
        'data-tag': tag,
        'data-depth': String(depth),
        'aria-pressed': pressedState(state),
      },
    });
    item.setCssProps({ '--abyss-tag-indent': `${depth * 14}px` });

    this.renderStateIcon_abyssPrivate(item, state);

    const labelEl = item.createSpan({
      cls: 'abyss-tag-picker-label',
      text: this.choices_abyssPrivate.label(tag),
    });
    const { color } = this.choices_abyssPrivate.appearance(tag);
    if (color !== undefined && color.length > 0) {
      labelEl.setCssProps({ '--abyss-tag-picker-color': color });
    }

    item.addEventListener('click', () => {
      this.toggle_abyssPrivate(tag);
    });
    if (
      [...this.currentTags_abyssPrivate].some((candidate) => sameTag(candidate, tag)) ||
      [...this.partialTags_abyssPrivate].some((candidate) => sameTag(candidate, tag))
    )
      this.renderRemoveButton_abyssPrivate(row, tag);
  }

  private renderStateIcon_abyssPrivate(item: HTMLElement, state: TagState): void {
    const icon = item.createSpan({ cls: 'abyss-tag-picker-icon' });
    const iconName = TAG_STATE_ICONS[state];
    if (iconName !== undefined) setIcon(icon, iconName);
  }

  private renderRemoveButton_abyssPrivate(row: HTMLElement, tag: string): void {
    const remove = row.createEl('button', {
      cls: 'clickable-icon abyss-tag-picker-remove',
      attr: {
        type: 'button',
        'data-remove-tag': tag,
        'aria-label': uiText('removeValueFromAllSelectedTasks', { tag }),
      },
    });
    setIcon(remove, 'x');
    remove.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.removeFromAll_abyssPrivate(tag);
    });
  }

  override onClose(): void {
    this.stopWatchingFocus_abyssPrivate?.();
    this.stopWatchingFocus_abyssPrivate = undefined;
    this.cancelScheduledFocus_abyssPrivate?.();
    this.cancelScheduledFocus_abyssPrivate = undefined;
    const ownershipToken = this.ownershipToken_abyssPrivate;
    this.ownershipToken_abyssPrivate = null;
    ownershipToken?.release();
    const toAdd = [...this.pending_abyssPrivate.entries()].filter(([, v]) => v).map(([k]) => k);
    const toRemove = [...this.pending_abyssPrivate.entries()].filter(([, v]) => !v).map(([k]) => k);
    this.pending_abyssPrivate.clear();
    if (toAdd.length > 0 || toRemove.length > 0) this.onCommit_abyssPrivate(toAdd, toRemove);
    this.contentEl.empty();
  }
}
