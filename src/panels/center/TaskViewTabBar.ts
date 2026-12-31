import { Platform, setIcon } from 'obsidian';
import { messagesVersion, uiText } from '../../languages/messages';
import {
  activeTaskViewId,
  taskViewTabs,
  type TaskViewChange,
  type TaskViewKind,
} from '../../settings/taskViewTabs';
import type { ListViewState, TaskViewTab } from '../../settings/types';
import { openAnchoredPopover, type AnchoredPopover } from '../../ui/anchoredPopover';
import {
  createControlName,
  labelWithElement,
  writeAttribute,
  writeClass,
  writeIcon,
  writeOptionalAttribute,
  writeText,
} from '../../ui/guardedDomWrites';
import { renderIconPicker } from '../../ui/iconPicker';
import { isImeOwnedEvent } from '../../ui/ime';
import type { InteractionOwnershipPort } from '../../ui/interactionOwnership';
import { createViewOptionButton } from '../../ui/ViewOptionsPopover';

const layouts = {
  list: { key: 'listView', icon: 'list' },
  kanban: { key: 'kanbanView', icon: 'columns-3' },
  timeline: { key: 'timelineView', icon: 'gantt-chart' },
  canvas: { key: 'canvasView', icon: 'network' },
} as const;

interface TabButton {
  button: HTMLButtonElement;
  icon: HTMLElement;
  ordinal: HTMLElement;
  caption: HTMLElement;
  tab: TaskViewTab;
  kind: TaskViewKind;
  label: string;
}

function occurrence(counts: Map<string, number>, key: string): number {
  const count = (counts.get(key) ?? 0) + 1;
  counts.set(key, count);
  return count;
}

function action(
  host: HTMLElement,
  label: string,
  icon: string,
  run: () => void,
): HTMLButtonElement {
  const button = createViewOptionButton(host, label, false);
  const marker = button.firstElementChild;
  if (marker !== null) setIcon(marker as HTMLElement, icon);
  button.onclick = run;
  return button;
}

function moveFocus(event: KeyboardEvent, host: HTMLElement): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  if (isImeOwnedEvent(event)) return;
  const buttons = [...host.querySelectorAll('button')].filter((button) => !button.disabled);
  const index = buttons.findIndex((button) => button === event.target);
  if (index < 0) return;
  const step = event.key === 'ArrowDown' ? 1 : -1;
  event.preventDefault();
  event.stopPropagation();
  buttons[(index + step + buttons.length) % buttons.length]?.focus();
}

/** Keep the active button and its opener mounted while cards and filter chips refresh. */
export class TaskViewTabBar {
  private readonly element_abyssPrivate: HTMLElement;
  private readonly strip_abyssPrivate: HTMLElement;
  private readonly add_abyssPrivate: HTMLButtonElement;
  private readonly buttons_abyssPrivate = new Map<string, TabButton>();
  private menu_abyssPrivate: AnchoredPopover | undefined;
  private anchor_abyssPrivate: HTMLElement | undefined;
  private cleanup_abyssPrivate: (() => void) | undefined;
  private dragging_abyssPrivate: string | undefined;
  private observer_abyssPrivate: ResizeObserver | undefined;
  private active_abyssPrivate = '';
  private order_abyssPrivate: string[] = [];
  private tabs_abyssPrivate: ListViewState['tabs'];
  private language_abyssPrivate = -1;

  constructor(
    host: HTMLElement,
    private readonly root_abyssPrivate: HTMLElement,
    private readonly ownership_abyssPrivate: InteractionOwnershipPort,
    private readonly actions_abyssPrivate: {
      beforeOpen(): void;
      change(change: TaskViewChange): void;
    },
  ) {
    this.element_abyssPrivate = host.createDiv({
      cls: 'abyss-view-switcher abyss-task-collection-switcher',
      attr: { role: 'group' },
    });
    this.strip_abyssPrivate = this.element_abyssPrivate.createDiv({
      cls: 'abyss-view-tabs abyss-scroll-hidden',
    });
    this.watchSize();
    this.add_abyssPrivate = this.element_abyssPrivate.createEl('button', {
      cls: 'abyss-view-mode abyss-task-view-add',
      attr: { type: 'button', 'aria-haspopup': 'dialog' },
    });
    setIcon(this.add_abyssPrivate, 'plus');
    this.add_abyssPrivate.onclick = () => {
      this.open_abyssPrivate(this.add_abyssPrivate, uiText('addTaskView'), (popup) => {
        for (const kind of Object.keys(layouts) as TaskViewKind[]) {
          const { key, icon } = layouts[kind];
          action(popup.element, uiText(key), icon, () => {
            this.commit_abyssPrivate({ type: 'add', view: kind, newId: this.newId_abyssPrivate() });
          });
        }
      });
    };
  }

  private newId_abyssPrivate(): string {
    return this.element_abyssPrivate.win.crypto.randomUUID();
  }

  update(state: ListViewState): void {
    const language = messagesVersion();
    if (
      this.language_abyssPrivate === language &&
      this.tabs_abyssPrivate === state.tabs &&
      this.active_abyssPrivate === activeTaskViewId(state)
    )
      return;
    this.language_abyssPrivate = language;
    this.tabs_abyssPrivate = state.tabs;
    this.reconcile_abyssPrivate(state);
  }

  private reconcile_abyssPrivate(state: ListViewState): void {
    const { activeId, items } = taskViewTabs(state);
    writeAttribute(this.add_abyssPrivate, 'aria-label', uiText('addTaskView'));
    writeAttribute(this.element_abyssPrivate, 'aria-label', uiText('taskView'));
    const order = items.map((tab) => tab.id);
    const changed =
      this.active_abyssPrivate !== activeId ||
      order.length !== this.order_abyssPrivate.length ||
      order.some((id, i) => id !== this.order_abyssPrivate[i]);
    const focused = changed ? this.focused_abyssPrivate() : undefined;
    if (changed) {
      this.close_abyssPrivate();
      this.active_abyssPrivate = activeId;
      this.order_abyssPrivate = order;
      this.prune_abyssPrivate(new Set(order));
    }
    this.syncButtons_abyssPrivate(state, items);
    this.reveal_abyssPrivate();
    if (focused !== undefined) {
      const target =
        this.buttons_abyssPrivate.get(focused) ?? this.buttons_abyssPrivate.get(activeId);
      target?.button.focus({ preventScroll: true });
    }
  }

  private focused_abyssPrivate(): string | undefined {
    const focused = this.strip_abyssPrivate.ownerDocument.activeElement;
    for (const [id, entry] of this.buttons_abyssPrivate) if (entry.button === focused) return id;
    return undefined;
  }

  private prune_abyssPrivate(ids: ReadonlySet<string>): void {
    for (const [id, entry] of this.buttons_abyssPrivate) {
      if (ids.has(id)) continue;
      entry.button.remove();
      this.buttons_abyssPrivate.delete(id);
    }
  }

  private syncButtons_abyssPrivate(state: ListViewState, items: readonly TaskViewTab[]): void {
    const counts = new Map<string, number>();
    const icons = new Map<string, number>();
    items.forEach((tab, index) => {
      const kind = (tab.state ?? state).view ?? 'list';
      const name = tab.name ?? uiText(layouts[kind].key);
      const n = occurrence(counts, name);
      const ordinal = occurrence(icons, tab.icon ?? layouts[kind].icon);
      const entry =
        this.buttons_abyssPrivate.get(tab.id) ?? this.makeButton_abyssPrivate(tab, kind);
      writeText(entry.ordinal, ordinal === 1 ? '' : String(ordinal));
      writeOptionalAttribute(entry.button, 'data-copy', n === 1 ? undefined : String(n));
      entry.tab = tab;
      entry.kind = kind;
      entry.label = n === 1 ? name : `${name} ${String(n)}`;
      this.syncButton_abyssPrivate(entry, index);
    });
  }

  private syncButton_abyssPrivate(entry: TabButton, index: number): void {
    const { tab, button, caption, icon, kind, label } = entry;
    const active = this.active_abyssPrivate === tab.id;
    writeAttribute(button, 'aria-label', label);
    writeAttribute(button, 'aria-pressed', String(active));
    writeOptionalAttribute(button, 'data-named', tab.name === undefined ? undefined : '');
    writeClass(button, 'is-active', active);
    writeIcon(icon, tab.icon ?? layouts[kind].icon);
    writeText(caption, tab.name ?? '');
    const current = this.strip_abyssPrivate.children.item(index);
    if (current !== button) this.strip_abyssPrivate.insertBefore(button, current);
  }

  private reveal_abyssPrivate(): void {
    if (
      !this.strip_abyssPrivate.isConnected ||
      this.strip_abyssPrivate.scrollWidth <= this.strip_abyssPrivate.clientWidth
    )
      return;
    const button = this.buttons_abyssPrivate.get(this.active_abyssPrivate)?.button;
    if (button === undefined) return;
    const rect = button.getBoundingClientRect();
    const strip = this.strip_abyssPrivate.getBoundingClientRect();
    if (rect.right > strip.right) this.strip_abyssPrivate.scrollLeft += rect.right - strip.right;
    else if (rect.left < strip.left) this.strip_abyssPrivate.scrollLeft -= strip.left - rect.left;
  }

  private makeButton_abyssPrivate(tab: TaskViewTab, kind: TaskViewKind): TabButton {
    const { id } = tab;
    const button = this.strip_abyssPrivate.createEl('button', {
      cls: 'abyss-view-mode abyss-task-collection-mode',
      attr: { type: 'button' },
    });
    const entry = {
      button,
      icon: button.createSpan(),
      ordinal: button.createEl('small'),
      caption: button.createSpan({ cls: 'abyss-tab-name' }),
      tab,
      kind,
      label: '',
    };
    this.buttons_abyssPrivate.set(id, entry);
    button.onclick = () => {
      if (this.active_abyssPrivate === id) this.manage_abyssPrivate(entry);
      else this.commit_abyssPrivate({ type: 'select', id });
    };
    button.oncontextmenu = (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.manage_abyssPrivate(entry);
    };
    if (!Platform.isMobile) this.drag_abyssPrivate(button, id);
    return entry;
  }

  private drag_abyssPrivate(button: HTMLButtonElement, id: string): void {
    button.draggable = true;
    button.ondragstart = (event) => {
      this.close_abyssPrivate();
      this.dragging_abyssPrivate = id;
      if (event.dataTransfer !== null) event.dataTransfer.effectAllowed = 'move';
    };
    button.ondragend = () => {
      this.dragging_abyssPrivate = undefined;
    };
    button.ondragover = (event) => {
      if (this.dragging_abyssPrivate !== undefined) event.preventDefault();
    };
    button.ondrop = (event) => {
      const from = this.dragging_abyssPrivate;
      this.dragging_abyssPrivate = undefined;
      if (from === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      this.commit_abyssPrivate({
        type: 'move',
        id: from,
        index: this.order_abyssPrivate.indexOf(id),
      });
    };
  }

  private open_abyssPrivate(
    anchor: HTMLElement,
    label: string,
    render: (popup: AnchoredPopover) => void,
  ): void {
    if (this.anchor_abyssPrivate === anchor) {
      this.menu_abyssPrivate?.close(true);
      return;
    }
    this.close_abyssPrivate();
    this.actions_abyssPrivate.beforeOpen();
    this.anchor_abyssPrivate = anchor;
    anchor.setAttribute('aria-expanded', 'true');
    const popup = openAnchoredPopover({
      owner: this.root_abyssPrivate,
      anchor,
      boundary: this.root_abyssPrivate,
      preferred: 'below-start',
      cls: 'abyss-task-view-menu abyss-rule-picker',
      ownership: this.ownership_abyssPrivate,
      dismissOnOutsideClick: true,
      attr: { role: 'dialog' },
      onClose: (restore) => {
        this.cleanup_abyssPrivate?.();
        this.cleanup_abyssPrivate = undefined;
        this.anchor_abyssPrivate = undefined;
        this.menu_abyssPrivate = undefined;
        anchor.removeAttribute('aria-expanded');
        if (restore && anchor.isConnected) anchor.focus({ preventScroll: true });
      },
    });
    this.menu_abyssPrivate = popup;
    const host = popup.element;
    const name =
      anchor === this.add_abyssPrivate
        ? createControlName(host, host)
        : host.createDiv({ cls: 'abyss-rule-hint' });
    name.setText(label);
    labelWithElement(host, name);
    host.onkeydown = (event) => {
      moveFocus(event, host);
    };
    render(popup);
    popup.reposition();
    host.querySelector('button')?.focus({ preventScroll: true });
  }

  private manage_abyssPrivate(entry: TabButton): void {
    this.open_abyssPrivate(entry.button, entry.label, (popup) => {
      const host = popup.element;
      const { id } = entry.tab;
      const index = this.order_abyssPrivate.indexOf(id);
      action(host, uiText('editTaskViewName'), 'pencil', () => {
        this.rename_abyssPrivate(popup, entry);
      });
      action(host, uiText('editTaskViewIcon'), 'shapes', () => {
        this.icons_abyssPrivate(popup, entry.tab);
      });
      action(host, uiText('copyTaskView'), 'copy', () => {
        this.commit_abyssPrivate({ type: 'duplicate', id, newId: this.newId_abyssPrivate() });
      });
      if (index > 0)
        action(host, uiText('moveViewLeft'), 'arrow-left', () => {
          this.commit_abyssPrivate({ type: 'move', id, index: index - 1 });
        });
      if (index < this.order_abyssPrivate.length - 1)
        action(host, uiText('moveViewRight'), 'arrow-right', () => {
          this.commit_abyssPrivate({ type: 'move', id, index: index + 1 });
        });
      if (this.order_abyssPrivate.length > 1)
        action(host, uiText('removeTaskView'), 'trash-2', () => {
          this.confirm_abyssPrivate(popup, entry);
        });
    });
  }

  private rename_abyssPrivate(popup: AnchoredPopover, entry: TabButton): void {
    const host = popup.element;
    host.empty();
    createControlName(host, host).setText(uiText('editTaskViewName'));
    const input = host.createEl('input', {
      type: 'text',
      placeholder: uiText(layouts[entry.kind].key),
      attr: { 'aria-label': uiText('editTaskViewName') },
    });
    input.value = entry.tab.name ?? '';
    const save = (): void => {
      this.commit_abyssPrivate({ type: 'edit', id: entry.tab.id, name: input.value });
    };
    input.onkeydown = (event) => {
      if (event.key === 'Enter' && !isImeOwnedEvent(event)) {
        event.preventDefault();
        event.stopPropagation();
        save();
      }
    };
    action(host, uiText('save'), 'check', save);
    popup.reposition();
    input.focus({ preventScroll: true });
    input.select();
  }

  private icons_abyssPrivate(popup: AnchoredPopover, tab: TaskViewTab): void {
    const host = popup.element;
    host.empty();
    host.addClass('abyss-rule-icon-picker');
    createControlName(host, host).setText(uiText('editTaskViewIcon'));
    this.cleanup_abyssPrivate = renderIconPicker(
      host,
      uiText('searchIcons'),
      tab.icon ?? '',
      (icon) => {
        this.commit_abyssPrivate({ type: 'edit', id: tab.id, icon });
      },
    );
    popup.reposition();
    host.querySelector('input')?.focus({ preventScroll: true });
  }

  private confirm_abyssPrivate(popup: AnchoredPopover, entry: TabButton): void {
    const host = popup.element;
    host.empty();
    const prompt = host.createDiv({
      cls: 'abyss-rule-hint',
      text: uiText('removeTaskViewPrompt', { name: entry.label }),
    });
    labelWithElement(host, prompt);
    action(host, uiText('delete'), 'trash-2', () => {
      this.commit_abyssPrivate({ type: 'delete', id: entry.tab.id });
    });
    const cancel = action(host, uiText('cancel'), 'x', () => {
      popup.close(true);
    });
    popup.reposition();
    cancel.focus({ preventScroll: true });
  }

  private commit_abyssPrivate(change: TaskViewChange): void {
    this.menu_abyssPrivate?.close(true);
    this.actions_abyssPrivate.change(change);
  }

  private close_abyssPrivate(): void {
    this.menu_abyssPrivate?.close(false);
    this.dragging_abyssPrivate = undefined;
  }

  /** The header can mount before it has a width, including after reloading a mobile workspace. */
  watchSize(): void {
    this.dispose();
    const owner = this.strip_abyssPrivate.ownerDocument.defaultView;
    if (typeof owner?.ResizeObserver !== 'function') return;
    this.observer_abyssPrivate = new owner.ResizeObserver(() => {
      this.reveal_abyssPrivate();
    });
    this.observer_abyssPrivate.observe(this.strip_abyssPrivate);
  }

  dispose(): void {
    this.close_abyssPrivate();
    this.observer_abyssPrivate?.disconnect();
    this.observer_abyssPrivate = undefined;
  }
}
