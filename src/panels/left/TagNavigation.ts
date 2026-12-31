import { Menu, Notice, setIcon, type App } from 'obsidian';
import type { AppState, ListSelection } from '../../app/AppState';
import { resolveListViewStateKey } from '../../app/listViewState';
import { uiFragment, uiText } from '../../languages/messages';
import { sameTag, tagComparisonKey, tagHasPrefix } from '../../markdown/tagSyntax';
import type { CalendarSettings } from '../../settings/types';
import { RenameTagModal } from '../../tags/RenameTagModal';
import type { TagManager } from '../../tags/TagManager';
import {
  isTagNavigationArchived,
  resolveEffectiveTagGroups,
  tagNavigationGroupTags,
  type EffectiveTagGroup,
} from '../../tags/effectiveTagGroups';
import { tagAppearanceFor, tagAppearanceOwner } from '../../tags/tagColor';
import { tagSettingsFailureNotice } from '../../tags/tagSettingsFailure';
import { collectTaskNodeTags } from '../../tags/taskTagCatalog';
import type { TaskDependencyQueryApi, TaskNodeSnapshot } from '../../tasks';
import {
  TagGroupAppearanceModal,
  type TagGroupAppearanceResult,
} from '../../ui/TagGroupAppearanceModal';
import { showMenuAtMouseEventWithFocus } from '../../ui/nativeMenuFocus';
import { runAsyncAction } from '../../ui/runAsyncAction';
import type { PanelNavigationActions } from '../../views/panelNavigation';

export interface TagNavigationHost {
  render(): void;
  appendListLabel(parent: HTMLElement, text: string, selection: ListSelection): void;
  draggedCenterNode(): TaskNodeSnapshot | undefined;
  assignTagFromInbox(task: TaskNodeSnapshot, tag: string): Promise<void>;
}

export interface TagNavigationOptions {
  readonly state: AppState;
  readonly settings: CalendarSettings;
  readonly tagManager: TagManager;
  readonly app: App;
  readonly navigation: PanelNavigationActions;
  readonly queries: Pick<TaskDependencyQueryApi, 'listNodes'>;
  readonly host: TagNavigationHost;
  readonly onTaskNavigate?: (() => void) | undefined;
}

type NodeCounter = (selection: ListSelection) => number;

interface TagGroupRenderContext {
  readonly countNodes: NodeCounter;
  readonly group: EffectiveTagGroup;
  readonly tags: readonly string[];
  readonly isExpanded: boolean;
  readonly isGroupActive: boolean;
}

interface TagLabel {
  readonly tag: string;
  readonly fallbackName: string;
}

function advanceTagBranch(
  tag: string,
  group: EffectiveTagGroup,
  branch: string[],
): { fallbackName: string; depth: number } {
  if (group.mode !== 'prefix' || group.prefix === undefined) return { fallbackName: tag, depth: 0 };
  // Locale order can put a-foo between a and a/b. Only the current branch can supply a parent.
  const divergence = branch.findIndex((parent) => !tagHasPrefix(tag, parent));
  if (divergence >= 0) branch.splice(divergence);
  const depth = branch.length;
  const start = (branch[depth - 1] ?? group.prefix).split('/').length;
  const parts = tag.split('/');
  if (start >= parts.length) return { fallbackName: tag, depth };
  if (depth < 3) branch.push(tag);
  return { fallbackName: parts.slice(start).join('/'), depth };
}

function appendTagMarker(
  parent: HTMLElement,
  appearance: ReturnType<typeof tagAppearanceFor>,
): void {
  const marker = parent.createSpan({ cls: 'abyss-group-dot', attr: { 'aria-hidden': 'true' } });
  if (appearance.ownColor !== undefined) marker.style.background = appearance.ownColor;
  else if (appearance.color !== undefined) {
    marker.addClass('is-inherited');
    marker.style.color = appearance.color;
  }
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/** Tag rows, navigation origins, menus and drag; settings authority remains TagManager. */
export class TagNavigation {
  readonly #state: AppState;
  readonly #settings: CalendarSettings;
  readonly #tagManager: TagManager;
  readonly #app: App;
  readonly #navigation: PanelNavigationActions;
  readonly #queries: Pick<TaskDependencyQueryApi, 'listNodes'>;
  readonly #host: TagNavigationHost;
  readonly #onTaskNavigate: (() => void) | undefined;
  readonly #expandedGroups = new Set<string>();
  readonly #explicitlyCollapsed = new Set<string>();
  // When a tag is opened from the Pinned section, don't auto-expand the group
  // that contains it in the Tags tree — the pin exists precisely to avoid that.
  #tagSelectedFromPinned = false;
  #pinnedReorderPreview: HTMLElement | null = null;
  static readonly #GROUP_DND = 'application/x-abyss-taggroup';
  static readonly #PIN_DND = 'application/x-abyss-pinned-tag';

  constructor(options: TagNavigationOptions) {
    this.#state = options.state;
    this.#settings = options.settings;
    this.#tagManager = options.tagManager;
    this.#app = options.app;
    this.#navigation = options.navigation;
    this.#queries = options.queries;
    this.#host = options.host;
    this.#onTaskNavigate = options.onTaskNavigate;
  }

  renderPinnedTag(parent: HTMLElement, tag: string, countNodes: NodeCounter): void {
    const sel = this.#state.get('selectedList');
    const isActive = typeof sel === 'object' && sel.type === 'tag' && sameTag(sel.tag, tag);
    const count = countNodes({ type: 'tag', tag });

    const row = parent.createDiv({
      cls: `abyss-left-item abyss-pinned-tag${isActive ? ' is-active' : ''}`,
    });
    this.#appendTagLabel(row, { tag, fallbackName: tag }, 0);
    if (count > 0) row.createSpan({ cls: 'abyss-left-count', text: String(count) });

    row.addEventListener('click', () => {
      this.#tagSelectedFromPinned = true;
      this.#navigation.openList({ type: 'tag', tag }, undefined, this.#onTaskNavigate);
    });

    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.#showPinnedTagMenu(e, tag);
    });

    this.#attachTagDragSource(row, tag, true);
    this.#attachPinnedReorder(row, tag);
    this.#attachDropZone(row, tag);
  }

  #appendTagLabel(row: HTMLElement, { tag, fallbackName }: TagLabel, depth: number): void {
    const appearance = tagAppearanceFor(tag, this.#settings.tagGroups);
    row.title = tag;
    const left = row.createDiv({ cls: 'abyss-left-item-left' });
    for (let level = 0; level < depth; level++) left.createSpan({ cls: 'abyss-tag-indent' });
    appendTagMarker(left, appearance);
    this.#host.appendListLabel(left, appearance.displayName ?? fallbackName, { type: 'tag', tag });
  }

  #hasOverride(group: EffectiveTagGroup, tag: string): boolean {
    const key = tagComparisonKey(tag);
    return (
      group.tagOverrides?.[key] !== undefined &&
      tagAppearanceOwner(key, this.#settings.tagGroups)?.id === group.id
    );
  }

  /** A flat, non-expandable tag row (used for manual single-tag groups). */
  #renderTagLeaf(
    parent: HTMLElement,
    group: EffectiveTagGroup,
    tag: string,
    countNodes: NodeCounter,
  ): void {
    const sel = this.#state.get('selectedList');
    const isActive = typeof sel === 'object' && sel.type === 'tag' && sameTag(sel.tag, tag);
    const count = countNodes({ type: 'tag', tag });

    const row = parent.createDiv({
      cls: `abyss-left-item abyss-tag-leaf${isActive ? ' is-active' : ''}`,
    });
    const label = this.#hasOverride(group, tag) ? { tag, fallbackName: group.name } : undefined;
    if (label !== undefined) this.#appendTagLabel(row, label, 0);
    else
      row.createDiv({ cls: 'abyss-left-item-left' }, (l) => {
        // Match group rows: a color dot + the group name (no leading '#').
        if (group.color !== undefined && group.color !== '') {
          const dot = l.createSpan({ cls: 'abyss-group-dot' });
          dot.style.background = group.color;
        }
        this.#host.appendListLabel(l, group.name, { type: 'tag', tag });
      });
    if (count > 0) row.createSpan({ cls: 'abyss-left-count', text: String(count) });

    row.addEventListener('click', () => {
      this.#tagSelectedFromPinned = false;
      this.#navigation.openList({ type: 'tag', tag }, undefined, this.#onTaskNavigate);
    });
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.#showTagGroupMenu(e, group, tag, label);
    });
    this.#attachTagDragSource(row, tag);
    this.#attachDropZone(row, tag);
    this.#attachGroupReorder(row, group.id);
  }

  renderTagGroup(
    parent: HTMLElement,
    group: EffectiveTagGroup,
    allNodes: readonly TaskNodeSnapshot[],
    countNodes: NodeCounter,
  ): void {
    if (this.#renderSingleTagGroup(parent, group, countNodes)) return;
    const sel = this.#state.get('selectedList');
    const isGroupActive =
      typeof sel === 'object' && sel.type === 'group' && this.#selectionMatchesGroup(sel, group);
    const tags = this.#resolveGroupTags(group, allNodes).filter(
      (tag) => !isTagNavigationArchived(this.#settings, tag),
    );
    const hasActiveChild = tags.some(
      (t) => typeof sel === 'object' && sel.type === 'tag' && sameTag(sel.tag, t),
    );
    this.#expandActiveTagGroup(group.id, hasActiveChild);
    const isExpanded = this.#expandedGroups.has(group.id);
    const container = parent.createDiv({ cls: 'abyss-tag-group' });
    const context = { group, tags, isExpanded, isGroupActive, countNodes };
    this.#renderTagGroupHeader(container, context);
    if (isExpanded) this.#renderTagGroupChildren(container, context);
  }

  #renderSingleTagGroup(
    parent: HTMLElement,
    group: EffectiveTagGroup,
    countNodes: NodeCounter,
  ): boolean {
    const soleTag = group.mode === 'manual' && group.tags?.length === 1 ? group.tags[0] : undefined;
    if (soleTag === undefined) return false;
    if (!this.#settings.archivedTags.some((candidate) => sameTag(candidate, soleTag))) {
      this.#renderTagLeaf(parent, group, soleTag, countNodes);
    }
    return true;
  }

  #expandActiveTagGroup(groupId: string, hasActiveChild: boolean): void {
    if (!hasActiveChild || this.#explicitlyCollapsed.has(groupId) || this.#tagSelectedFromPinned) {
      return;
    }
    this.#expandedGroups.add(groupId);
  }

  #renderTagGroupHeader(container: HTMLElement, context: TagGroupRenderContext): void {
    const { group, countNodes, isExpanded, isGroupActive } = context;
    const header = container.createDiv({
      cls: `abyss-tag-group-header${isGroupActive ? ' is-active' : ''}`,
    });
    this.#attachGroupReorder(header, group.id);
    const chevron = header.createSpan({
      cls: `abyss-left-icon abyss-group-arrow${isExpanded ? ' is-open' : ''}`,
    });
    setIcon(chevron, isExpanded ? 'chevron-down' : 'chevron-right');
    chevron.addEventListener('click', (e) => {
      e.stopPropagation();
      this.#toggleTagGroup(group.id);
      this.#host.render();
    });
    if (group.color !== undefined && group.color !== '') {
      const dot = header.createSpan({ cls: 'abyss-group-dot' });
      dot.style.background = group.color;
    }
    this.#host.appendListLabel(header, group.name, { type: 'group', groupId: group.id });

    const groupCount = countNodes({ type: 'group', groupId: group.id });
    if (groupCount > 0) {
      header.createSpan({ cls: 'abyss-left-count', text: String(groupCount) });
    }
    header.addEventListener('click', () => {
      this.#navigation.openList(
        { type: 'group', groupId: group.id },
        undefined,
        this.#onTaskNavigate,
      );
    });
    header.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.#showTagGroupMenu(e, group);
    });
  }

  #toggleTagGroup(groupId: string): void {
    if (this.#expandedGroups.has(groupId)) {
      this.#expandedGroups.delete(groupId);
      this.#explicitlyCollapsed.add(groupId);
    } else {
      this.#expandedGroups.add(groupId);
      this.#explicitlyCollapsed.delete(groupId);
    }
  }

  #renderTagGroupChildren(container: HTMLElement, context: TagGroupRenderContext): void {
    const children = container.createDiv({ cls: 'abyss-tag-group-children' });
    const branch: string[] = [];
    for (const tag of context.tags) {
      this.#renderTagGroupChild(children, context, tag, branch);
    }
  }

  #renderTagGroupChild(
    parent: HTMLElement,
    { group, countNodes }: TagGroupRenderContext,
    tag: string,
    branch: string[],
  ): void {
    const { fallbackName, depth } = advanceTagBranch(tag, group, branch);
    const label = { tag, fallbackName };
    const selected = this.#state.get('selectedList');
    const isActive =
      typeof selected === 'object' && selected.type === 'tag' && sameTag(selected.tag, tag);
    const count = countNodes({ type: 'tag', tag });
    const child = parent.createDiv({
      cls: `abyss-left-item abyss-tag-child${isActive ? ' is-active' : ''}`,
    });
    this.#appendTagLabel(child, label, depth);
    if (count > 0) child.createSpan({ cls: 'abyss-left-count', text: String(count) });
    child.addEventListener('click', (event) => {
      event.stopPropagation();
      this.#tagSelectedFromPinned = false;
      this.#navigation.openList({ type: 'tag', tag }, undefined, this.#onTaskNavigate);
    });
    child.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      this.#showChildTagMenu(event, group, label);
    });
    this.#attachTagDragSource(child, tag);
    this.#attachDropZone(child, tag);
  }

  #showPinnedTagMenu(e: MouseEvent, tag: string): void {
    const menu = new Menu();
    menu.addItem((item) =>
      item
        .setTitle(uiText('unpin'))
        .setIcon('pin-off')
        .onClick(this.#makeTagOp(() => this.#setTagPinned(tag, false))),
    );
    menu.addItem((item) =>
      item
        .setTitle(uiText('archive'))
        .setIcon('archive')
        .onClick(this.#makeTagOp(() => this.#archiveTagNavigation(tag))),
    );
    menu.addItem((item) =>
      item
        .setTitle(uiText('renameTagAcrossVault'))
        .setIcon('pencil')
        .onClick(() => {
          new RenameTagModal(this.#app, this.#tagManager, tag, () => {
            this.#host.render();
          }).open();
        }),
    );
    showMenuAtMouseEventWithFocus(menu, e);
  }

  #showChildTagMenu(e: MouseEvent, group: EffectiveTagGroup, label: TagLabel): void {
    const { tag } = label;
    const isPinned = this.#settings.pinnedTags.some((candidate) => sameTag(candidate, tag));
    const menu = new Menu();
    if (group.mode === 'prefix' || this.#hasOverride(group, tag)) {
      this.#addAppearanceItems(menu, group, label);
    }
    menu.addItem((item) =>
      item
        .setTitle(isPinned ? uiText('unpin') : uiText('pin'))
        .setIcon(isPinned ? 'pin-off' : 'pin')
        .onClick(this.#makeTagOp(() => this.#setTagPinned(tag, !isPinned))),
    );
    menu.addItem((item) =>
      item
        .setTitle(uiText('archive'))
        .setIcon('archive')
        .onClick(this.#makeTagOp(() => this.#archiveTagNavigation(tag))),
    );
    menu.addItem((item) =>
      item
        .setTitle(uiText('renameTagAcrossVault'))
        .setIcon('pencil')
        .onClick(() => {
          new RenameTagModal(this.#app, this.#tagManager, tag, () => {
            this.#host.render();
          }).open();
        }),
    );
    showMenuAtMouseEventWithFocus(menu, e);
  }

  #addAppearanceItems(menu: Menu, group: EffectiveTagGroup, label?: TagLabel): void {
    menu.addItem((item) =>
      item
        .setTitle(uiText('renameDisplayName'))
        .setIcon('pencil')
        .onClick(() => {
          this.#openTagGroupAppearance(group, 'name', label);
        }),
    );
    menu.addItem((item) =>
      item
        .setTitle(uiText('changeColor'))
        .setIcon('palette')
        .onClick(() => {
          this.#openTagGroupAppearance(group, 'color', label);
        }),
    );
  }

  #showTagGroupMenu(
    e: MouseEvent,
    group: EffectiveTagGroup,
    flattenedTag?: string,
    label?: TagLabel,
  ): void {
    const menu = new Menu();
    this.#addAppearanceItems(menu, group, label);

    if (group.mode === 'prefix' && group.prefix !== undefined && group.prefix !== '') {
      const prefix = `#${group.prefix}`;
      menu.addItem((item) =>
        item
          .setTitle(uiText('renamePrefixAcrossVault'))
          .setIcon('replace')
          .onClick(() => {
            this.#openTagGroupPrefixRename(prefix);
          }),
      );
    } else {
      const tags = uniqueStrings(
        flattenedTag !== undefined && flattenedTag !== '' ? [flattenedTag] : (group.tags ?? []),
      );
      for (const tag of tags) {
        menu.addItem((item) =>
          item
            .setTitle(uiText('renameValueAcrossVault', { tag }))
            .setIcon('replace')
            .onClick(() => {
              new RenameTagModal(this.#app, this.#tagManager, tag, () => {
                this.#host.render();
              }).open();
            }),
        );
      }
    }

    if (flattenedTag !== undefined && flattenedTag !== '') {
      const isPinned = this.#settings.pinnedTags.some((candidate) =>
        sameTag(candidate, flattenedTag),
      );
      menu.addItem((item) =>
        item
          .setTitle(isPinned ? uiText('unpin') : uiText('pin'))
          .setIcon(isPinned ? 'pin-off' : 'pin')
          .onClick(this.#makeTagOp(() => this.#setTagPinned(flattenedTag, !isPinned))),
      );
    }
    menu.addItem((item) =>
      item
        .setTitle(uiText('archive'))
        .setIcon('archive')
        .onClick(this.#makeTagOp(() => this.#archiveGroupNavigation(group))),
    );
    showMenuAtMouseEventWithFocus(menu, e);
  }

  /**
   * Pin and Unpin share the tag settings failure policy. `pinTag` and `unpinTag` restore exactly
   * the array they replaced, and only when no newer save started, so the array read just before
   * the change means the rollback ran; any other array means a newer save kept the change.
   */
  async #setTagPinned(tag: string, pinned: boolean): Promise<void> {
    const before = this.#settings.pinnedTags;
    await this.#runTagSettingsAction(
      pinned ? this.#tagManager.pinTag(tag) : this.#tagManager.unpinTag(tag),
      pinned ? uiFragment('pinTag') : uiFragment('unpinTag'),
      () => this.#settings.pinnedTags === before,
    );
  }

  async #archiveTagNavigation(tag: string): Promise<void> {
    const saved = await this.#runTagSettingsAction(
      this.#tagManager.archiveTag(tag),
      uiFragment('archiveTag'),
      () => !this.#settings.archivedTags.some((candidate) => sameTag(candidate, tag)),
    );
    if (!saved) return;
    const selected = this.#state.get('selectedList');
    if (typeof selected === 'object' && selected.type === 'tag' && sameTag(selected.tag, tag)) {
      this.#navigation.openList('today');
    }
  }

  async #archiveGroupNavigation(group: EffectiveTagGroup): Promise<void> {
    const saved = await this.#runTagSettingsAction(
      this.#tagManager.archiveGroup(group),
      uiFragment('archiveTagGroup'),
      () => !this.#isEffectiveGroupArchived(group.id),
    );
    if (!saved) return;
    const selected = this.#state.get('selectedList');
    if (this.#selectionMatchesGroup(selected, group)) {
      this.#navigation.openList('today');
    }
  }

  async #runTagSettingsAction(
    operation: Promise<void>,
    description: string,
    rolledBack: () => boolean,
  ): Promise<boolean> {
    try {
      await operation;
      return true;
    } catch (error) {
      console.error(`[abyss-tasks] Could not ${description}`, error);
      new Notice(tagSettingsFailureNotice(description, rolledBack()));
      return false;
    }
  }

  #isEffectiveGroupArchived(groupId: string): boolean {
    return (
      resolveEffectiveTagGroups(
        this.#settings,
        collectTaskNodeTags(this.#queries.listNodes()),
      ).find((group) => group.id === groupId)?.archived === true
    );
  }

  #selectionMatchesGroup(selected: ListSelection, group: EffectiveTagGroup): boolean {
    if (typeof selected !== 'object') return false;
    if (selected.type === 'group') {
      const ids = new Set(this.#settings.tagGroups.map((candidate) => candidate.id));
      return (
        resolveListViewStateKey(selected, undefined, ids) ===
        resolveListViewStateKey({ type: 'group', groupId: group.id }, undefined, ids)
      );
    }
    return (
      selected.type === 'tag' &&
      group.mode === 'manual' &&
      group.tags?.length === 1 &&
      sameTag(selected.tag, group.tags[0] ?? '')
    );
  }

  #openTagGroupPrefixRename(prefix: string): void {
    new RenameTagModal(
      this.#app,
      this.#tagManager,
      prefix,
      () => {
        this.#host.render();
      },
      'prefix',
    ).open();
  }

  #openTagGroupAppearance(
    group: EffectiveTagGroup,
    field: 'name' | 'color',
    label?: TagLabel,
  ): void {
    if (label !== undefined) {
      const { displayName, ownColor, inheritedColor } = tagAppearanceFor(
        label.tag,
        this.#settings.tagGroups,
      );
      new TagGroupAppearanceModal(
        this.#app,
        {
          ...label,
          name: displayName ?? '',
          ...(ownColor !== undefined && { color: ownColor }),
          ...(inheritedColor !== undefined && { inheritedColor }),
        },
        (result) => {
          this.#applyTagAppearance(group, label.tag, result);
        },
        field,
      ).open();
      return;
    }
    new TagGroupAppearanceModal(
      this.#app,
      { name: group.name, ...(group.color !== undefined && { color: group.color }) },
      (result) => {
        this.#applyTagGroupAppearance(group, result);
      },
      field,
    ).open();
  }

  #applyTagAppearance(
    group: EffectiveTagGroup,
    tag: string,
    result: TagGroupAppearanceResult,
  ): void {
    if (result.name === undefined && result.color === undefined) return;
    const previous = this.#settings.tagGroups;
    const update = {
      ...(result.name !== undefined && { displayName: result.name === '' ? null : result.name }),
      ...(result.color !== undefined && { color: result.color }),
    };
    runAsyncAction(
      this.#runTagSettingsAction(
        this.#tagManager.updateTagAppearance(group, tag, update),
        uiFragment('updateTagAppearance'),
        () => this.#settings.tagGroups === previous,
      ).then(() => {
        this.#host.render();
      }),
    );
  }

  #applyTagGroupAppearance(group: EffectiveTagGroup, result: TagGroupAppearanceResult): void {
    if (result.name === undefined && result.color === undefined) return;
    const previous = { name: group.name, color: group.color };
    const update = {
      ...(result.name === undefined ? {} : { name: result.name }),
      ...(result.color === undefined ? {} : { color: result.color ?? undefined }),
    };
    runAsyncAction(
      this.#runTagSettingsAction(
        this.#tagManager.updateGroup(group, update),
        uiFragment('updateTagGroup'),
        () => {
          const current = this.#settings.tagGroups.find((candidate) => candidate.id === group.id);
          return (
            current === undefined ||
            (current.name === previous.name && current.color === previous.color)
          );
        },
      ).then(() => {
        this.#host.render();
      }),
    );
  }

  #makeTagOp(op: () => Promise<void>): () => void {
    return () => {
      runAsyncAction(
        op().then(() => {
          this.#host.render();
        }),
      );
    };
  }

  /**
   * Makes a tag-group row a drag source AND drop target for reordering groups on
   * the left panel, persisting the new order. Uses a dedicated dataTransfer type
   * so it never collides with the tag→task assignment drag (`draggingTag`).
   */
  #attachGroupReorder(el: HTMLElement, groupId: string): void {
    el.setAttribute('draggable', 'true');
    el.addEventListener('dragstart', (e) => {
      e.stopPropagation();
      e.dataTransfer?.setData(TagNavigation.#GROUP_DND, groupId);
      el.classList.add('abyss-dragging');
    });
    el.addEventListener('dragend', () => {
      el.classList.remove('abyss-dragging');
    });
    el.addEventListener('dragover', (e) => {
      if (!(e.dataTransfer?.types.includes(TagNavigation.#GROUP_DND) ?? false)) return;
      e.preventDefault();
      el.classList.add('abyss-reorder-target');
    });
    el.addEventListener('dragleave', () => {
      el.classList.remove('abyss-reorder-target');
    });
    el.addEventListener('drop', (e) => {
      const draggedId = e.dataTransfer?.getData(TagNavigation.#GROUP_DND);
      el.classList.remove('abyss-reorder-target');
      if (draggedId === undefined || draggedId === '' || draggedId === groupId) return;
      e.preventDefault();
      e.stopPropagation();
      runAsyncAction(this.#reorderTagGroups(draggedId, groupId));
    });
  }

  async #reorderTagGroups(draggedId: string, targetId: string): Promise<void> {
    const groups = resolveEffectiveTagGroups(
      this.#settings,
      collectTaskNodeTags(this.#queries.listNodes()),
    ).filter((group) => !group.archived);
    const previousOrder = this.#settings.tagGroups.map(({ id }) => id).join('\0');
    await this.#runTagSettingsAction(
      this.#tagManager.reorderGroups(draggedId, targetId, groups),
      uiFragment('reorderTagGroups'),
      () => this.#settings.tagGroups.map(({ id }) => id).join('\0') === previousOrder,
    );
    this.#host.render();
  }

  #attachTagDragSource(el: HTMLElement, tag: string, pinned = false): void {
    el.setAttribute('draggable', 'true');
    el.addEventListener('dragstart', (e) => {
      e.stopPropagation();
      this.#state.set('draggingTag', tag);
      if (pinned) e.dataTransfer?.setData(TagNavigation.#PIN_DND, tag);
      el.classList.add('abyss-dragging');
    });
    el.addEventListener('dragend', () => {
      this.#state.set('draggingTag', null);
      el.classList.remove('abyss-dragging');
      if (pinned) this.#clearPinnedReorderPreview();
    });
  }

  #clearPinnedReorderPreview(): void {
    this.#pinnedReorderPreview?.classList.remove('abyss-reorder-before', 'abyss-reorder-after');
    this.#pinnedReorderPreview = null;
  }

  #attachPinnedReorder(el: HTMLElement, targetTag: string): void {
    const placement = (e: DragEvent): 'before' | 'after' => {
      const { top, height } = el.getBoundingClientRect();
      return e.clientY < top + height / 2 ? 'before' : 'after';
    };
    el.addEventListener('dragover', (e) => {
      if (!(e.dataTransfer?.types.includes(TagNavigation.#PIN_DND) ?? false)) return;
      const dragged = this.#state.get('draggingTag');
      if (
        dragged === null ||
        sameTag(dragged, targetTag) ||
        !this.#settings.pinnedTags.some((tag) => sameTag(tag, dragged)) ||
        !this.#settings.pinnedTags.some((tag) => sameTag(tag, targetTag))
      )
        return;
      e.preventDefault();
      this.#clearPinnedReorderPreview();
      el.classList.add(placement(e) === 'before' ? 'abyss-reorder-before' : 'abyss-reorder-after');
      this.#pinnedReorderPreview = el;
    });
    el.addEventListener('dragleave', () => {
      if (this.#pinnedReorderPreview === el) this.#clearPinnedReorderPreview();
    });
    el.addEventListener('drop', (e) => {
      this.#clearPinnedReorderPreview();
      const dragged = e.dataTransfer?.getData(TagNavigation.#PIN_DND);
      if (
        dragged === undefined ||
        dragged === '' ||
        !this.#settings.pinnedTags.some((tag) => sameTag(tag, dragged)) ||
        !this.#settings.pinnedTags.some((tag) => sameTag(tag, targetTag)) ||
        sameTag(dragged, targetTag)
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      this.#state.set('draggingTag', null);
      runAsyncAction(this.#reorderPinnedTags(dragged, targetTag, placement(e)));
    });
  }

  async #reorderPinnedTags(
    dragged: string,
    target: string,
    placement: 'before' | 'after',
  ): Promise<void> {
    const before = this.#settings.pinnedTags;
    await this.#runTagSettingsAction(
      this.#tagManager.reorderPinnedTags(dragged, target, placement),
      uiFragment('reorderPinnedTags'),
      () => this.#settings.pinnedTags === before,
    );
    this.#host.render();
  }

  #attachDropZone(el: HTMLElement, tag: string): void {
    el.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types.includes(TagNavigation.#PIN_DND) ?? false) return;
      if (this.#host.draggedCenterNode() == null) return;
      e.preventDefault();
      el.classList.add('abyss-drop-target');
    });
    el.addEventListener('dragleave', () => {
      el.classList.remove('abyss-drop-target');
    });
    el.addEventListener('drop', (e) => {
      el.classList.remove('abyss-drop-target');
      if (e.dataTransfer?.types.includes(TagNavigation.#PIN_DND) ?? false) return;
      const dragging = this.#host.draggedCenterNode();
      if (dragging == null) return;
      e.preventDefault();
      runAsyncAction(this.#host.assignTagFromInbox(dragging, tag));
    });
  }

  #resolveGroupTags(group: EffectiveTagGroup, allNodes: readonly TaskNodeSnapshot[]): string[] {
    return tagNavigationGroupTags(
      group,
      allNodes.flatMap(({ node }) => node.tags),
      this.#settings.tagGroups,
    );
  }
}
