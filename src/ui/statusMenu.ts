import { Component, setIcon, type Menu } from 'obsidian';
import { priorityLabel, uiText } from '../languages/messages';
import { PRIORITY_LEVELS } from '../priority';
import type { StatusRegistry } from '../status/StatusRegistry';
import type { TaskPriority, TaskSnapshot } from '../tasks';
import { anchoredPlacement } from './anchoredPlacement';
import { isRealmHTMLElement } from './domRealm';
import { createControlName } from './guardedDomWrites';
import { noInteractionOwnership, type InteractionOwnershipPort } from './interactionOwnership';
import { renderStatusMarker } from './StatusMarker';

export interface StatusMenuOpts {
  task: Pick<TaskSnapshot, 'statusSymbol' | 'priority'>;
  registry: StatusRegistry;
  onPickStatus: (char: string) => void;
  onPickPriority?: ((p: TaskPriority) => void) | undefined;
  /** Consumer lifetime that owns this body-mounted surface. */
  owner?: Component;
  /** Notifies a retaining consumer after this handle has fully closed, exactly once. */
  onClose?: () => void;
  /** Panel-owned shortcut blocker; standalone consumers may omit it. */
  interactionOwnership?: InteractionOwnershipPort;
}

export interface StatusMenuHandle {
  readonly element: HTMLElement;
  close(options?: { restoreFocus?: boolean }): void;
}

const PRIORITY_OPTIONS: Array<{ p: TaskPriority; label: string }> = PRIORITY_LEVELS.map((l) => ({
  p: l.value,
  get label() {
    return priorityLabel(l.value);
  },
}));
const statusPopoverClose = new WeakMap<HTMLElement, () => void>();

export function registerStatusPopoverClose(element: HTMLElement, close: () => void): () => void {
  statusPopoverClose.set(element, close);
  let registered = true;
  return (): void => {
    if (!registered) return;
    registered = false;
    if (statusPopoverClose.get(element) === close) statusPopoverClose.delete(element);
  };
}

export function closeStatusPopovers(ownerDocument: Document): void {
  ownerDocument.querySelectorAll<HTMLElement>('.abyss-status-popover').forEach((element) => {
    const closeExisting = statusPopoverClose.get(element);
    if (closeExisting != null) closeExisting();
    else element.remove();
  });
}

/**
 * Adds the status items (grouped by open/in-progress/done/cancelled) to `sub`,
 * one `setSection(group.type)` group per status type, current status checked.
 * Relies on Obsidian's native section dividers (no text group-header items —
 * those read as redundant noise next to the divider Obsidian already draws).
 */
export function buildStatusSubmenu(
  sub: Menu,
  task: Pick<TaskSnapshot, 'statusSymbol'>,
  registry: StatusRegistry,
  onPickStatus: (char: string) => void,
): void {
  for (const group of registry.grouped()) {
    for (const def of group.statuses) {
      sub.addItem((i) => {
        i.setTitle(def.name)
          .setSection(group.type)
          .setChecked(task.statusSymbol === def.symbol)
          .onClick(() => {
            onPickStatus(def.symbol);
          });

        // Match the popover's visual language: a shape-marker (not a bare
        // setIcon check/x) in the item's icon slot. Reach the native item's
        // undocumented `.dom` the same way applyPriorityFlagColor does for
        // priority flags.
        const dom = (i as unknown as { dom?: HTMLElement }).dom;
        if (dom != null) {
          const iconEl = dom.querySelector('.menu-item-icon');
          if (isRealmHTMLElement(iconEl)) {
            iconEl.empty();
            renderStatusMarker(iconEl, {
              task: { statusSymbol: def.symbol, priority: 'D' },
              registry,
              interactive: false,
              onLeftClick: () => {},
              onContextMenu: () => {},
            });
          }
        }
        return i;
      });
    }
  }
}

/**
 * Clamps a popover positioned at the mouse event's viewport coordinates so it
 * never overflows the window, then applies it as `position: fixed` coords.
 */
function positionPopoverAt(pop: HTMLElement, ev: MouseEvent): void {
  const ownerWindow = pop.ownerDocument.defaultView ?? window;
  const margin = 8;
  // Measure after appending (offsetWidth/Height are 0 before layout).
  const width = pop.offsetWidth;
  const height = pop.offsetHeight;
  const maxLeft = Math.max(margin, ownerWindow.innerWidth - width - margin);
  const maxTop = Math.max(margin, ownerWindow.innerHeight - height - margin);
  const left = Math.min(Math.max(ev.clientX, margin), maxLeft);
  const top = Math.min(Math.max(ev.clientY, margin), maxTop);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
}

interface StatusPopoverLifecycleOptions {
  readonly popover: HTMLElement;
  readonly trigger: HTMLElement | null;
  readonly owner: Component | undefined;
  readonly onClose: (() => void) | undefined;
  readonly ownershipToken: { release(): void };
}

class StatusPopoverLifecycle {
  private readonly ownerDocument_abyssPrivate: Document;
  private readonly ownerWindow_abyssPrivate: Window;
  private dismissTimer_abyssPrivate: number | undefined;
  private dismissListening_abyssPrivate = false;
  private closed_abyssPrivate = false;
  private ownerLifetime_abyssPrivate: Component | null = null;
  private unregisterPopover_abyssPrivate = (): void => undefined;

  constructor(private readonly options_abyssPrivate: StatusPopoverLifecycleOptions) {
    this.ownerDocument_abyssPrivate = options_abyssPrivate.popover.ownerDocument;
    this.ownerWindow_abyssPrivate = this.ownerDocument_abyssPrivate.defaultView ?? window;
  }

  initialize(): void {
    this.unregisterPopover_abyssPrivate = registerStatusPopoverClose(
      this.options_abyssPrivate.popover,
      this.close,
    );
    const { owner } = this.options_abyssPrivate;
    if (owner == null) return;
    const lifetime = new Component();
    lifetime.register(() => {
      if (this.ownerLifetime_abyssPrivate === lifetime) this.ownerLifetime_abyssPrivate = null;
      this.close();
    });
    this.ownerLifetime_abyssPrivate = owner.addChild(lifetime);
  }

  armDismissal(): void {
    this.dismissTimer_abyssPrivate = this.ownerWindow_abyssPrivate.setTimeout(() => {
      this.dismissTimer_abyssPrivate = undefined;
      if (this.closed_abyssPrivate || !this.options_abyssPrivate.popover.isConnected) return;
      this.ownerDocument_abyssPrivate.addEventListener(
        'mousedown',
        this.onOutside_abyssPrivate,
        true,
      );
      this.ownerDocument_abyssPrivate.addEventListener('keydown', this.onKey_abyssPrivate, true);
      this.dismissListening_abyssPrivate = true;
    }, 0);
  }

  readonly close = (restoreFocus = false): void => {
    if (this.closed_abyssPrivate) return;
    this.closed_abyssPrivate = true;
    this.clearDismissal_abyssPrivate();
    this.options_abyssPrivate.popover.remove();
    this.unregisterPopover_abyssPrivate();
    const lifetime = this.ownerLifetime_abyssPrivate;
    this.ownerLifetime_abyssPrivate = null;
    if (lifetime != null) this.options_abyssPrivate.owner?.removeChild(lifetime);
    const { trigger } = this.options_abyssPrivate;
    if (restoreFocus && trigger?.isConnected === true) trigger.focus({ preventScroll: true });
    this.options_abyssPrivate.ownershipToken.release();
    this.options_abyssPrivate.onClose?.();
  };

  private clearDismissal_abyssPrivate(): void {
    if (this.dismissTimer_abyssPrivate !== undefined)
      this.ownerWindow_abyssPrivate.clearTimeout(this.dismissTimer_abyssPrivate);
    if (!this.dismissListening_abyssPrivate) return;
    this.ownerDocument_abyssPrivate.removeEventListener(
      'mousedown',
      this.onOutside_abyssPrivate,
      true,
    );
    this.ownerDocument_abyssPrivate.removeEventListener('keydown', this.onKey_abyssPrivate, true);
  }

  private readonly onOutside_abyssPrivate = (event: MouseEvent): void => {
    if (!this.options_abyssPrivate.popover.contains(event.target as Node)) this.close();
  };

  private readonly onKey_abyssPrivate = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    this.close(true);
  };
}

function eventDocumentAndTrigger(event: MouseEvent): {
  readonly document: Document;
  readonly trigger: HTMLElement | null;
} {
  const target = event.currentTarget ?? event.target;
  const document =
    (target != null && 'ownerDocument' in target ? (target as Node).ownerDocument : null) ??
    activeDocument;
  const trigger =
    target != null && typeof (target as HTMLElement).focus === 'function' && 'isConnected' in target
      ? (target as HTMLElement)
      : null;
  return { document, trigger };
}

function renderPriorityRow(
  popover: HTMLElement,
  task: StatusMenuOpts['task'],
  onPickPriority: (priority: TaskPriority) => void,
  close: () => void,
): HTMLElement {
  const row = popover.createDiv({
    cls: 'abyss-status-popover-priority-row',
    attr: { role: 'group' },
  });
  createControlName(row, row).setText(uiText('priority'));
  for (const option of PRIORITY_OPTIONS) {
    const active = task.priority === option.p;
    const button = row.createEl('button', {
      cls: `abyss-status-popover-flag${active ? ' is-active' : ''}`,
      attr: {
        'data-abyss-priority': option.p,
        'aria-label': option.label,
        role: 'menuitemradio',
        'aria-checked': String(active),
      },
    });
    setIcon(button, 'flag');
    button.addEventListener('click', () => {
      onPickPriority(option.p);
      close();
    });
  }
  return row;
}

interface StatusRowOptions {
  readonly list: HTMLElement;
  readonly task: StatusMenuOpts['task'];
  readonly registry: StatusRegistry;
  readonly definition: ReturnType<StatusRegistry['grouped']>[number]['statuses'][number];
  readonly onPickStatus: (symbol: string) => void;
  readonly close: () => void;
}

function renderStatusRow(options: StatusRowOptions): void {
  const row = options.list.createDiv({ cls: 'abyss-status-popover-row' });
  const current = options.task.statusSymbol === options.definition.symbol;
  row.setAttrs({ role: 'menuitemradio', tabindex: '0', 'aria-checked': String(current) });
  renderStatusMarker(row, {
    task: { statusSymbol: options.definition.symbol, priority: 'D' },
    registry: options.registry,
    interactive: false,
    onLeftClick: () => {},
    onContextMenu: () => {},
  });
  row.createSpan({
    cls: 'abyss-status-popover-name',
    text: options.definition.name,
  });
  if (current) {
    row.addClass('is-current');
    setIcon(row.createSpan({ cls: 'abyss-status-popover-check' }), 'check');
  }
  const pickStatus = (): void => {
    options.onPickStatus(options.definition.symbol);
    options.close();
  };
  row.addEventListener('click', pickStatus);
  row.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    pickStatus();
  });
}

function renderStatusList(popover: HTMLElement, options: StatusMenuOpts, close: () => void): void {
  const list = popover.createDiv({ cls: 'abyss-status-popover-list' });
  const groups = options.registry.grouped();
  groups.forEach((group, groupIndex) => {
    for (const definition of group.statuses) {
      renderStatusRow({
        list,
        task: options.task,
        registry: options.registry,
        definition,
        onPickStatus: options.onPickStatus,
        close,
      });
    }
    if (groupIndex < groups.length - 1) {
      list.createDiv({ cls: 'abyss-status-popover-divider' });
    }
  });
}

function positionStatusList(popover: HTMLElement, trigger: HTMLElement): void {
  const win = trigger.ownerDocument.defaultView;
  if (win === null) return;
  const anchor = trigger.getBoundingClientRect();
  const panel = trigger.closest('.abyss-right');
  // The host can reserve the bottom of the inspector for floating mobile navigation.
  const inset = panel === null ? 0 : parseFloat(win.getComputedStyle(panel).paddingBottom);
  const height = win.innerHeight - (Number.isFinite(inset) ? inset : 0);
  const { left, top } = anchoredPlacement({
    anchor,
    floating: popover.getBoundingClientRect(),
    boundary: new win.DOMRect(0, 0, win.innerWidth, height),
    gap: 4,
    edgeGap: 8,
    preferred: 'below-start',
  });
  popover.setCssStyles({ left: `${left}px`, top: `${top}px` });
}

/** The planning field anchors a status-only list. Context menus also offer priorities. */
export function showStatusMenuAt(ev: MouseEvent, opts: StatusMenuOpts): StatusMenuHandle {
  const { document, trigger } = eventDocumentAndTrigger(ev);
  closeStatusPopovers(document);
  const popover = document.body.createDiv({ cls: 'abyss-scroll-root abyss-status-popover' });
  const lifecycle = new StatusPopoverLifecycle({
    popover,
    trigger,
    owner: opts.owner,
    onClose: opts.onClose,
    ownershipToken: (opts.interactionOwnership ?? noInteractionOwnership).acquire({
      blocksShortcuts: true,
    }),
  });
  lifecycle.initialize();
  popover.setAttribute('role', 'menu');
  const name = createControlName(popover, popover);
  if (opts.onPickPriority !== undefined) {
    name.setText(uiText('taskStatusAndPriority'));
    renderPriorityRow(popover, opts.task, opts.onPickPriority, lifecycle.close);
    popover.createDiv({ cls: 'abyss-status-popover-divider' });
  } else {
    name.setText(uiText('status'));
    popover.addClass('is-status-only');
  }
  renderStatusList(popover, opts, lifecycle.close);
  if (opts.onPickPriority === undefined && trigger !== null) positionStatusList(popover, trigger);
  else positionPopoverAt(popover, ev);
  // A pointer-opened menu owns focus without highlighting an arbitrary flag.
  popover.tabIndex = -1;
  const initial =
    ev.button === 2 ? null : popover.querySelector<HTMLElement>('[aria-checked="true"]');
  (initial ?? popover).focus({ preventScroll: true });
  lifecycle.armDismissal();
  return {
    element: popover,
    close: (options) => {
      lifecycle.close(options?.restoreFocus === true);
    },
  };
}
