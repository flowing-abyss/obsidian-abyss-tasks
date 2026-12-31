import { Platform, setIcon } from 'obsidian';
import { uiText } from '../languages/messages';
import { anchoredPlacement } from './anchoredPlacement';
import { isRealmHTMLElement } from './domRealm';
import { createControlName, labelWithElement } from './guardedDomWrites';
import { isImeOwnedEvent } from './ime';
import { noInteractionOwnership, type InteractionOwnershipPort } from './interactionOwnership';

interface ViewOptionsPage {
  readonly title: string;
  readonly summary: () => string;
  readonly render: (host: HTMLElement, sync: () => void) => HTMLElement;
}
export type ViewOptionAction = {
  readonly label: string | (() => string);
  readonly ariaLabel: string;
} & (
  | { readonly page: ViewOptionsPage; readonly active?: () => boolean }
  | {
      readonly onSelect: (
        event: MouseEvent,
        run: (action: () => void | Promise<void>) => void,
        ownChild: (element: HTMLElement, close: () => void) => () => void,
      ) => void | Promise<void>;
    }
);

export interface ViewOption {
  readonly label: string | (() => string);
  readonly value: string;
  readonly description?: string;
  readonly isDefault?: boolean;
  readonly disabled?: boolean;
  readonly required?: boolean;
  readonly action?: ViewOptionAction;
}

interface ViewOptionsRowBase {
  readonly icon: string;
  readonly label: string;
  readonly displayValue: string | (() => string);
  readonly initiallyOpen?: boolean;
}

export interface ViewOptionsSingleRow extends ViewOptionsRowBase {
  readonly kind: 'single';
  readonly activeValue: string | (() => string);
  readonly options: readonly ViewOption[];
  readonly onSelect: (value: string) => void | Promise<void>;
}

export interface ViewOptionsMultiRow extends ViewOptionsRowBase {
  readonly kind: 'multi';
  readonly preserveOrder?: boolean;
  readonly selected: readonly string[] | (() => readonly string[]);
  readonly options: readonly ViewOption[];
  readonly presets?: ReadonlyArray<{
    label: string;
    active?: boolean | (() => boolean);
    onSelect: () => void | Promise<void>;
  }>;
  readonly onToggle: (value: string) => void | Promise<void>;
  readonly onMove?: (
    value: string,
    direction: 'up' | 'down',
    targetValue: string,
  ) => void | Promise<void>;
}

interface ViewOptionsGroupRow extends ViewOptionsRowBase {
  readonly kind: 'group';
  readonly rows: readonly ViewOptionsRow[];
}

export type ViewOptionsRow = ViewOptionsSingleRow | ViewOptionsMultiRow | ViewOptionsGroupRow;

export interface OpenViewOptionsPopoverOptions {
  readonly host: HTMLElement;
  readonly anchor: HTMLElement;
  readonly rows: readonly ViewOptionsRow[];
  readonly showReset?: boolean | (() => boolean);
  readonly onReset?: () => void;
  readonly interactionOwnership?: InteractionOwnershipPort;
  readonly onClose?: () => void;
}

function closeRow(row: HTMLElement): void {
  row.querySelectorAll<HTMLElement>('.abyss-view-state-sublist').forEach((element) => {
    element.addClass('abyss-hidden');
  });
  row.querySelectorAll<HTMLElement>('.abyss-view-state-row-main').forEach((element) => {
    element.removeClass('is-open');
    element.setAttribute('aria-expanded', 'false');
  });
}

function closeSiblingRows(host: HTMLElement, retained: HTMLElement): void {
  for (const child of host.children) {
    if (child !== retained && isRealmHTMLElement(child) && child.hasClass('abyss-view-state-row')) {
      closeRow(child);
    }
  }
}

export function createViewOptionButton(
  host: HTMLElement,
  label: string,
  active: boolean,
): HTMLButtonElement {
  const button = host.createEl('button', {
    cls: 'abyss-view-state-option',
    attr: { type: 'button', 'aria-pressed': String(active) },
  });
  const check = button.createSpan({ cls: 'abyss-view-state-option-check' });
  if (active) setIcon(check, 'check');
  button.createSpan({ cls: 'abyss-view-state-option-label', text: label });
  return button;
}

interface RenderedMultiOption {
  readonly option: ViewOption;
  readonly row: HTMLElement;
  readonly button: HTMLButtonElement;
  readonly check: HTMLElement;
  readonly label: HTMLElement;
  readonly moveButtons: ReadonlyArray<{
    readonly button: HTMLButtonElement;
    readonly direction: 'up' | 'down';
  }>;
  readonly actionButton?: HTMLButtonElement;
}

interface RenderedSingleOption {
  readonly actionButton: HTMLButtonElement | undefined;
  readonly option: ViewOption;
  readonly button: HTMLButtonElement;
  readonly check: HTMLElement;
  readonly label: HTMLElement;
}

type OwnChild = (element: HTMLElement, close: () => void) => () => void;

interface ViewOptionsRuntime {
  readonly openPage: (trigger: HTMLButtonElement, page: ViewOptionsPage) => void;
  readonly ownChild: OwnChild;
  readonly syncRows: Array<() => void>;
  readonly syncAll: () => void;
}

interface ScrollPosition {
  readonly element: HTMLElement;
  readonly top: number;
}

function visibleHostBoundary(host: HTMLElement, ownerWindow: Window | null): DOMRect {
  const hostRect = host.getBoundingClientRect();
  const left = Math.max(0, hostRect.left);
  const top = Math.max(0, hostRect.top);
  const right = Math.min(ownerWindow?.innerWidth ?? Infinity, hostRect.right);
  const bottom = Math.min(ownerWindow?.innerHeight ?? Infinity, hostRect.bottom);
  return new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
}

function setPopoverVariable(popover: HTMLElement, name: string, value: number): void {
  popover.style.setProperty(name, `${value}px`);
}

type ResizeObserverConstructor = new (callback: ResizeObserverCallback) => ResizeObserver;

function isResizeObserverConstructor(value: unknown): value is ResizeObserverConstructor {
  return typeof value === 'function';
}

function placeViewOptionsPopover(
  popover: HTMLElement,
  options: Pick<OpenViewOptionsPopoverOptions, 'anchor' | 'host'>,
  ownerWindow: Window | null,
): void {
  const boundary = visibleHostBoundary(options.host, ownerWindow);
  setPopoverVariable(popover, '--abyss-view-state-max-width', Math.max(0, boundary.width - 16));
  setPopoverVariable(popover, '--abyss-view-state-max-height', Math.max(0, boundary.height - 16));
  const floating = popover.getBoundingClientRect();
  const placement = anchoredPlacement({
    anchor: options.anchor.getBoundingClientRect(),
    floating: {
      width: floating.width !== 0 ? floating.width : popover.offsetWidth,
      height: floating.height !== 0 ? floating.height : popover.offsetHeight,
    },
    boundary,
    gap: 4,
    edgeGap: 8,
    preferred: 'below-end',
  });
  const offsetParent = popover.offsetParent ?? options.host;
  const offsetParentRect = offsetParent.getBoundingClientRect();
  setPopoverVariable(
    popover,
    '--abyss-pop-top',
    placement.top - offsetParentRect.top - offsetParent.clientTop + offsetParent.scrollTop,
  );
  setPopoverVariable(
    popover,
    '--abyss-pop-left',
    placement.left - offsetParentRect.left - offsetParent.clientLeft + offsetParent.scrollLeft,
  );
  popover.dataset['side'] = placement.side;
}

class ViewOptionsPositioner {
  private readonly ownerDocument_abyssPrivate: Document;
  private readonly ownerWindow_abyssPrivate: Window | null;
  private observer_abyssPrivate: ResizeObserver | undefined;
  private listening_abyssPrivate = false;
  private disposed_abyssPrivate = false;

  constructor(
    private readonly popover_abyssPrivate: HTMLElement,
    private readonly options_abyssPrivate: Pick<OpenViewOptionsPopoverOptions, 'anchor' | 'host'>,
  ) {
    this.ownerDocument_abyssPrivate = popover_abyssPrivate.ownerDocument;
    this.ownerWindow_abyssPrivate = this.ownerDocument_abyssPrivate.defaultView;
  }

  mount(): void {
    this.position_abyssPrivate();
    this.listen_abyssPrivate('addEventListener');
    this.listening_abyssPrivate = true;
    const candidate: unknown =
      this.ownerWindow_abyssPrivate === null
        ? undefined
        : Reflect.get(this.ownerWindow_abyssPrivate, 'ResizeObserver');
    this.observer_abyssPrivate = isResizeObserverConstructor(candidate)
      ? new candidate(this.position_abyssPrivate)
      : undefined;
    for (const element of new Set([
      this.popover_abyssPrivate,
      this.options_abyssPrivate.anchor,
      this.options_abyssPrivate.host,
      this.popover_abyssPrivate.offsetParent,
      ...this.popover_abyssPrivate.children,
    ])) {
      if (element !== null) this.observer_abyssPrivate?.observe(element);
    }
  }

  readonly cleanup = (): void => {
    if (this.disposed_abyssPrivate) return;
    this.disposed_abyssPrivate = true;
    this.observer_abyssPrivate?.disconnect();
    if (this.listening_abyssPrivate) this.listen_abyssPrivate('removeEventListener');
  };

  private readonly position_abyssPrivate = (): void => {
    if (this.disposed_abyssPrivate || !this.popover_abyssPrivate.isConnected) return;
    placeViewOptionsPopover(
      this.popover_abyssPrivate,
      this.options_abyssPrivate,
      this.ownerWindow_abyssPrivate,
    );
  };

  private listen_abyssPrivate(method: 'addEventListener' | 'removeEventListener'): void {
    this.ownerWindow_abyssPrivate?.[method]('resize', this.position_abyssPrivate);
    this.ownerWindow_abyssPrivate?.[method]('scroll', this.position_abyssPrivate);
    this.ownerDocument_abyssPrivate[method]('scroll', this.position_abyssPrivate, true);
  }
}

function selectedValues(spec: ViewOptionsMultiRow): readonly string[] {
  return typeof spec.selected === 'function' ? spec.selected() : spec.selected;
}

function currentDisplayValue(spec: ViewOptionsRow): string {
  return typeof spec.displayValue === 'function' ? spec.displayValue() : spec.displayValue;
}

function currentOptionLabel(option: ViewOption): string {
  return typeof option.label === 'function' ? option.label() : option.label;
}

function currentActiveValue(spec: ViewOptionsSingleRow): string {
  return typeof spec.activeValue === 'function' ? spec.activeValue() : spec.activeValue;
}

function currentActionLabel(action: ViewOptionAction): string {
  return typeof action.label === 'function' ? action.label() : action.label;
}

function compareMultiOptions(
  left: RenderedMultiOption,
  right: RenderedMultiOption,
  rank: ReadonlyMap<string, number>,
  rows: readonly RenderedMultiOption[],
): number {
  const leftRank = rank.get(left.option.value);
  const rightRank = rank.get(right.option.value);
  if (leftRank !== undefined && rightRank !== undefined) return leftRank - rightRank;
  if (leftRank !== undefined) return -1;
  if (rightRank !== undefined) return 1;
  return rows.indexOf(left) - rows.indexOf(right);
}

function syncMultiOption(rendered: RenderedMultiOption, active: boolean): void {
  const label = currentOptionLabel(rendered.option);
  rendered.button.setAttribute('aria-pressed', String(active));
  rendered.check.empty();
  rendered.label.setText(label);
  if (active) setIcon(rendered.check, 'check');
  for (const move of rendered.moveButtons) {
    move.button.hidden = !active;
    move.button.setAttribute(
      'aria-label',
      uiText('moveValueValue', { label, direction: move.direction }),
    );
  }
  if (rendered.actionButton !== undefined && rendered.option.action !== undefined) {
    syncOptionAction(rendered.actionButton, rendered.option.action);
  }
}

function reportOptionError(error: unknown): void {
  console.error('[abyss-tasks] Could not update view options', error);
}

function runOptionAction(action: () => void | Promise<void>, onSettled?: () => void): void {
  let result: void | Promise<void>;
  try {
    result = action();
  } catch (error) {
    reportOptionError(error);
    return;
  }
  Promise.resolve(result).then(onSettled).catch(reportOptionError);
}

function captureScrollPositions(host: HTMLElement): ScrollPosition[] {
  const positions: ScrollPosition[] = [];
  for (let element: HTMLElement | null = host; element !== null; element = element.parentElement) {
    positions.push({ element, top: element.scrollTop });
  }
  return positions;
}

function reconcileMultiOptionOrder(
  host: HTMLElement,
  ordered: readonly RenderedMultiOption[],
): void {
  let cursor = host.firstElementChild;
  for (const rendered of ordered) {
    if (rendered.row === cursor) cursor = cursor.nextElementSibling;
    else host.insertBefore(rendered.row, cursor);
  }
}

function restoreContainedFocus(host: HTMLElement, focused: Element | null): void {
  if (!isRealmHTMLElement(focused) || !focused.isConnected) return;
  if (!host.contains(focused) || host.ownerDocument.activeElement === focused) return;
  focused.focus({ preventScroll: true });
}

function syncMultiOptions(
  host: HTMLElement,
  spec: ViewOptionsMultiRow,
  rows: RenderedMultiOption[],
  summary: HTMLElement,
): void {
  const selected = selectedValues(spec);
  const rank = new Map(selected.map((value, index) => [value, index]));
  const focused = host.ownerDocument.activeElement;
  const scrollPositions = captureScrollPositions(host);
  const ordered =
    spec.preserveOrder === true
      ? rows
      : [...rows].sort((left, right) => compareMultiOptions(left, right, rank, rows));
  reconcileMultiOptionOrder(host, ordered);
  for (const rendered of rows) {
    syncMultiOption(rendered, rank.has(rendered.option.value));
  }
  summary.setText(currentDisplayValue(spec));
  restoreContainedFocus(host, focused);
  for (const position of scrollPositions) position.element.scrollTop = position.top;
}

function renderMultiPresets(
  sublist: HTMLElement,
  spec: ViewOptionsMultiRow,
  syncAll: () => void,
  syncRows: Array<() => void>,
): void {
  for (const preset of spec.presets ?? []) {
    const button = createViewOptionButton(
      sublist,
      preset.label,
      typeof preset.active === 'function' ? preset.active() : preset.active === true,
    );
    const check = button.querySelector<HTMLElement>('.abyss-view-state-option-check');
    if (check === null) throw new Error('View option check marker was not rendered.');
    const sync = (): void => {
      const active = typeof preset.active === 'function' ? preset.active() : preset.active === true;
      button.setAttribute('aria-pressed', String(active));
      check.empty();
      if (active) setIcon(check, 'check');
    };
    syncRows.push(sync);
    button.addEventListener('click', () => {
      runOptionAction(preset.onSelect, syncAll);
    });
    sync();
  }
  if ((spec.presets?.length ?? 0) > 0) {
    sublist.createDiv({ cls: 'abyss-view-state-sublist-divider' });
  }
}

function syncOptionAction(button: HTMLButtonElement, action: ViewOptionAction): void {
  const label = currentActionLabel(action);
  if (!('page' in action)) {
    button.setText(label);
    return;
  }
  if (button.firstElementChild === null) {
    button.addClass('abyss-page-link');
    button.createSpan({ text: label });
    setIcon(button.createSpan({ cls: 'abyss-view-state-row-icon' }), 'chevron-right');
  } else button.firstElementChild.textContent = label;
  button.toggleClass('is-active', action.active?.() === true);
}

function renderOptionAction(
  row: HTMLElement,
  option: ViewOption,
  runtime: ViewOptionsRuntime,
): HTMLButtonElement | undefined {
  const action = option.action;
  if (action === undefined) return undefined;
  const button = row.createEl('button', {
    cls: 'abyss-view-state-option-action',
    attr: { type: 'button' },
  });
  button.setAttribute('page' in action ? 'aria-description' : 'aria-label', action.ariaLabel);
  button.disabled = option.disabled === true;
  button.addEventListener('click', (event) => {
    if ('page' in action) {
      runtime.openPage(button, action.page);
      return;
    }
    runOptionAction(() =>
      action.onSelect(
        event,
        (callback) => {
          runOptionAction(callback, runtime.syncAll);
        },
        runtime.ownChild,
      ),
    );
  });
  return button;
}

function renderMoveButtons(
  row: HTMLElement,
  option: ViewOption,
  spec: ViewOptionsMultiRow,
  sync: () => void,
): Array<{ readonly button: HTMLButtonElement; readonly direction: 'up' | 'down' }> {
  const onMove = spec.onMove;
  if (onMove === undefined || option.disabled === true || option.required === true) return [];
  return (['up', 'down'] as const).map((direction) => {
    const label = currentOptionLabel(option);
    const button = row.createEl('button', {
      cls: 'abyss-view-state-option-move',
      attr: { type: 'button', 'aria-label': uiText('moveValueValue', { label, direction }) },
    });
    setIcon(button, direction === 'up' ? 'chevron-up' : 'chevron-down');
    button.addEventListener('click', () => {
      const selected = selectedValues(spec);
      const index = selected.indexOf(option.value);
      const targetValue = selected[index + (direction === 'up' ? -1 : 1)];
      if (targetValue !== undefined) {
        runOptionAction(() => onMove(option.value, direction, targetValue), sync);
      }
    });
    return { button, direction };
  });
}

function renderMultiOption(
  host: HTMLElement,
  option: ViewOption,
  spec: ViewOptionsMultiRow,
  runtime: ViewOptionsRuntime,
): RenderedMultiOption {
  const row = host.createDiv({ cls: 'abyss-view-state-option-row' });
  const button = createViewOptionButton(row, currentOptionLabel(option), false);
  button.disabled = option.disabled === true;
  if (option.required === true) {
    button.createSpan({ cls: 'abyss-view-state-option-required', text: uiText('required') });
  }
  const check = button.querySelector<HTMLElement>('.abyss-view-state-option-check');
  const label = button.querySelector<HTMLElement>('.abyss-view-state-option-label');
  if (check === null) throw new Error('View option check marker was not rendered.');
  if (label === null) throw new Error('View option label was not rendered.');
  button.addEventListener('click', () => {
    runOptionAction(() => spec.onToggle(option.value), runtime.syncAll);
  });
  const actionButton = renderOptionAction(row, option, runtime);
  return {
    option,
    row,
    button,
    check,
    label,
    moveButtons: renderMoveButtons(row, option, spec, runtime.syncAll),
    ...(actionButton === undefined ? {} : { actionButton }),
  };
}

function renderMultiOptions(
  sublist: HTMLElement,
  spec: ViewOptionsMultiRow,
  summary: HTMLElement,
  runtime: ViewOptionsRuntime,
): void {
  renderMultiPresets(sublist, spec, runtime.syncAll, runtime.syncRows);
  const optionsHost = sublist.createDiv({ cls: 'abyss-view-state-options' });
  const renderedRows: RenderedMultiOption[] = [];
  const sync = (): void => {
    syncMultiOptions(optionsHost, spec, renderedRows, summary);
  };
  runtime.syncRows.push(sync);
  for (const option of spec.options) {
    renderedRows.push(renderMultiOption(optionsHost, option, spec, runtime));
  }
  sync();
}

function renderSingleOptions(
  sublist: HTMLElement,
  spec: ViewOptionsSingleRow,
  summary: HTMLElement,
  runtime: ViewOptionsRuntime,
): void {
  const rendered: RenderedSingleOption[] = [];
  const sync = (): void => {
    const activeValue = currentActiveValue(spec);
    summary.setText(currentDisplayValue(spec));
    for (const item of rendered) {
      const active = item.option.value === activeValue;
      item.button.setAttribute('aria-pressed', String(active));
      item.check.empty();
      item.label.setText(currentOptionLabel(item.option));
      if (active) setIcon(item.check, 'check');
      if (item.actionButton !== undefined && item.option.action !== undefined) {
        item.actionButton.hidden = !active;
        if (active) syncOptionAction(item.actionButton, item.option.action);
      }
    }
  };
  runtime.syncRows.push(sync);
  for (const option of spec.options) {
    const row =
      option.action === undefined
        ? sublist
        : sublist.createDiv({ cls: 'abyss-view-state-option-row' });
    const button = createViewOptionButton(
      row,
      currentOptionLabel(option),
      option.value === currentActiveValue(spec),
    );
    button.disabled = option.disabled === true;
    if (option.description !== undefined) button.setAttribute('aria-label', option.description);
    if (option.isDefault === true) {
      button.createSpan({ cls: 'abyss-view-state-option-default', text: uiText('default') });
    }
    const check = button.querySelector<HTMLElement>('.abyss-view-state-option-check');
    const label = button.querySelector<HTMLElement>('.abyss-view-state-option-label');
    if (check === null || label === null) throw new Error('View option content was not rendered.');
    const actionButton = renderOptionAction(row, option, runtime);
    rendered.push({ option, button, check, label, actionButton });
    button.addEventListener('click', () => {
      runOptionAction(() => spec.onSelect(option.value), runtime.syncAll);
    });
  }
  sync();
}

function renderRow(host: HTMLElement, spec: ViewOptionsRow, runtime: ViewOptionsRuntime): void {
  const row = host.createDiv({ cls: 'abyss-view-state-row' });
  const initiallyOpen = spec.initiallyOpen === true;
  const main = row.createEl('button', {
    cls: `abyss-view-state-row-main${initiallyOpen ? ' is-open' : ''}`,
    attr: { type: 'button', 'aria-expanded': String(initiallyOpen) },
  });
  const icon = main.createSpan({ cls: 'abyss-view-state-row-icon' });
  setIcon(icon, spec.icon);
  main.createSpan({ cls: 'abyss-view-state-row-label', text: spec.label });
  const summary = main.createSpan({
    cls: 'abyss-view-state-row-value',
    text: currentDisplayValue(spec),
  });
  const chevron = main.createSpan({ cls: 'abyss-view-state-row-chevron' });
  setIcon(chevron, 'chevron-right');
  const sublist = row.createDiv({
    cls: `abyss-view-state-sublist${initiallyOpen ? '' : ' abyss-hidden'}`,
  });
  const toggle = (): void => {
    const open = sublist.hasClass('abyss-hidden');
    closeSiblingRows(host, row);
    if (open) {
      sublist.removeClass('abyss-hidden');
      main.addClass('is-open');
      main.setAttribute('aria-expanded', 'true');
    } else {
      closeRow(row);
    }
  };
  main.addEventListener('click', toggle);

  if (spec.kind === 'multi') {
    renderMultiOptions(sublist, spec, summary, runtime);
  } else if (spec.kind === 'single') {
    renderSingleOptions(sublist, spec, summary, runtime);
  } else {
    runtime.syncRows.push(() => {
      summary.setText(currentDisplayValue(spec));
    });
    for (const child of spec.rows) renderRow(sublist, child, runtime);
  }
}

function resetControlSync(
  popover: HTMLElement,
  options: Pick<OpenViewOptionsPopoverOptions, 'showReset' | 'onReset'>,
  close: () => void,
): () => void {
  let reset: HTMLElement | undefined;
  return (): void => {
    const visible =
      typeof options.showReset === 'function' ? options.showReset() : options.showReset === true;
    if (!visible || options.onReset === undefined) {
      reset?.remove();
      reset = undefined;
      return;
    }
    if (reset !== undefined) return;
    reset = popover.createDiv({ cls: 'abyss-view-state-reset' });
    const button = reset.createEl('button', {
      cls: 'abyss-view-state-reset-btn',
      text: uiText('resetToDefaults'),
      attr: { type: 'button' },
    });
    button.addEventListener('click', () => {
      close();
      options.onReset?.();
    });
  };
}

/** Keep the expanded menu in layout, so the anchor and its bounds stay fixed. */
function viewOptionsPages(
  popover: HTMLElement,
  syncAll: () => void,
): { open: ViewOptionsRuntime['openPage']; back: () => boolean } {
  let restore: (() => void) | undefined;
  return {
    open: (trigger, spec) => {
      if (restore !== undefined || !trigger.isConnected) return;
      const scrollTop = popover.scrollTop;
      popover.addClass('abyss-options-open');
      const page = popover.createDiv({ cls: 'abyss-options-page' });
      const back = page.createEl('button', {
        cls: 'abyss-view-state-row-main',
        attr: { type: 'button' },
      });
      createControlName(back, page).setText(uiText('back'));
      setIcon(back.createSpan({ cls: 'abyss-view-state-row-icon' }), 'chevron-left');
      back.createSpan({ cls: 'abyss-view-state-row-label', text: spec.title });
      const summary = back.createSpan({ cls: 'abyss-view-state-row-value', text: spec.summary() });
      const sync = (): void => {
        if (!page.isConnected) return;
        summary.setText(spec.summary());
        syncAll();
      };
      popover.scrollTop = 0;
      restore = () => {
        restore = undefined;
        page.remove();
        popover.removeClass('abyss-options-open');
        popover.scrollTop = scrollTop;
        trigger.focus({ preventScroll: true });
      };
      back.addEventListener('click', () => restore?.());
      const target = spec.render(page, sync);
      (Platform.isMobile ? back : target).focus({ preventScroll: true });
    },
    back: () => {
      if (restore === undefined) return false;
      restore();
      return true;
    },
  };
}

/** Obsidian treats aria-label anywhere under the pointer as a tooltip. */
function nameOpenMenu(dialog: HTMLElement, anchor: HTMLElement): () => void {
  const name = createControlName(dialog, dialog);
  name.setText(uiText('sortAndGroupOptions'));
  const tooltip = anchor.getAttribute('aria-label');
  anchor.setAttribute('aria-expanded', 'true');
  const needsName = !anchor.hasAttribute('aria-labelledby');
  if (needsName) labelWithElement(anchor, name);
  anchor.removeAttribute('aria-label');
  return () => {
    anchor.setAttribute('aria-expanded', 'false');
    if (needsName) anchor.removeAttribute('aria-labelledby');
    if (tooltip !== null) anchor.setAttribute('aria-label', tooltip);
  };
}

/** Opens the shared task/project sort and grouping surface and returns idempotent cleanup. */
export function openViewOptionsPopover(options: OpenViewOptionsPopoverOptions): () => void {
  const popover = options.host.createDiv({
    cls: 'abyss-scroll-root abyss-view-state-popover abyss-popover abyss-popover-anchored',
    attr: { role: 'dialog' },
  });
  const restoreTooltip = nameOpenMenu(popover, options.anchor);
  const ownerDocument = popover.ownerDocument;
  const timerWindow = ownerDocument.defaultView ?? window;
  let timer: number | undefined;
  let listening = false;
  let closed = false;
  const positioner = new ViewOptionsPositioner(popover, options);
  const ownedChildren = new Map<HTMLElement, () => void>();
  const syncRows: Array<() => void> = [];
  const syncAll = (): void => {
    for (const sync of syncRows) sync();
  };
  const close = (restoreFocus = false): void => {
    if (closed) return;
    closed = true;
    if (timer !== undefined) timerWindow.clearTimeout(timer);
    if (listening) ownerDocument.removeEventListener('click', dismiss, true);
    positioner.cleanup();
    restoreTooltip();
    popover.remove();
    const childCleanups = [...ownedChildren.values()];
    ownedChildren.clear();
    for (const cleanup of childCleanups) cleanup();
    ownership.release();
    options.onClose?.();
    if (restoreFocus && options.anchor.isConnected) options.anchor.focus();
  };
  const dismiss = (event: MouseEvent): void => {
    const target = event.target as Node;
    if (popover.contains(target) || event.target === options.anchor) return;
    for (const child of ownedChildren.keys()) {
      if (child.contains(target)) return;
    }
    close();
  };
  const ownChild = (element: HTMLElement, closeChild: () => void): (() => void) => {
    ownedChildren.set(element, closeChild);
    return (): void => {
      if (ownedChildren.get(element) === closeChild) ownedChildren.delete(element);
    };
  };
  const pages = viewOptionsPages(popover, syncAll);
  const back = (): void => {
    if (!pages.back()) close(true);
  };
  const ownership = (options.interactionOwnership ?? noInteractionOwnership).acquire({
    blocksShortcuts: true,
    dismiss: { element: popover, close: back },
  });
  const runtime: ViewOptionsRuntime = { ownChild, syncRows, syncAll, openPage: pages.open };
  popover.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || isImeOwnedEvent(event)) return;
    event.preventDefault();
    event.stopPropagation();
    back();
  });
  for (const row of options.rows) renderRow(popover, row, runtime);
  if (options.showReset !== undefined) {
    const syncReset = resetControlSync(popover, options, close);
    syncRows.push(syncReset);
    syncReset();
  }
  options.anchor.after(popover);
  positioner.mount();
  popover.querySelector<HTMLElement>('.abyss-view-state-row-main')?.focus();
  timer = timerWindow.setTimeout(() => {
    timer = undefined;
    if (!popover.isConnected) return;
    ownerDocument.addEventListener('click', dismiss, true);
    listening = true;
  }, 0);
  return close;
}
