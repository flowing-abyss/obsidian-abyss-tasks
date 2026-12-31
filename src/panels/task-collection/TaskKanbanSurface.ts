import { setIcon } from 'obsidian';
import { uiText } from '../../languages/messages';
import type { TaskStatusDef } from '../../settings/types';
import type { TaskKanbanColumn, TaskKanbanModel } from '../../task-lists/taskKanbanModel';
import {
  defaultTaskKanbanSettings,
  type TaskKanbanSettings,
} from '../../task-lists/taskKanbanSettings';
import { isRealmHTMLElement } from '../../ui/domRealm';
import { indexedRows, type TaskListRows } from '../task-list/taskListRows';
import {
  TaskListSurface,
  type TaskListNativeWriteObserver,
  type TaskListPresentation,
  type TaskListScrollPosition,
  type TaskListSurfaceOptions,
} from '../task-list/TaskListSurface';
import type { TaskOrderSpan } from '../task-list/taskOccurrenceSelection';
import type { TaskCollectionSurface } from './TaskCollectionSurface';

interface Column<T> {
  model: TaskKanbanColumn<T>;
  readonly element: HTMLElement;
  readonly marker: HTMLElement;
  readonly label: HTMLElement;
  readonly count: HTMLElement;
  readonly toggle: HTMLButtonElement;
  readonly create: HTMLButtonElement;
  readonly body: HTMLElement;
  readonly capture: HTMLElement;
  readonly viewport: TaskListSurface<T>;
  pins: number;
  active: boolean;
}
interface KanbanActions {
  toggleColumn(key: string): void;
  createTask?(status: TaskStatusDef, host: HTMLElement, trigger: HTMLElement): void;
}
interface NativeObserver {
  left: number;
  readonly observer: TaskListNativeWriteObserver;
  readonly invalidated: () => void;
  readonly releases: Map<string, () => void>;
}
export interface TaskKanbanScrollPosition {
  readonly left: number;
  readonly columns: ReadonlyMap<string, TaskListScrollPosition>;
}
/** Each visible status column delegates geometry and mounts to the existing task list viewport. */
export class TaskKanbanSurface<T> implements TaskCollectionSurface<T> {
  private readonly columns_abyssPrivate = new Map<string, Column<T>>();
  private readonly owners_abyssPrivate = new Map<string, Column<T>>();
  private readonly expanded_abyssPrivate = new Set<string>();
  private readonly nativeObservers_abyssPrivate = new Set<NativeObserver>();
  private model_abyssPrivate: TaskKanbanModel<T> = {
    rows: indexedRows([]),
    columns: [],
    groupStatuses: false,
  };
  private settings_abyssPrivate = defaultTaskKanbanSettings();
  private owner_abyssPrivate: Window | null = null;
  private resize_abyssPrivate: ResizeObserver | undefined;
  private frame_abyssPrivate: number | undefined;
  private suspended_abyssPrivate = false;
  private destroyed_abyssPrivate = false;
  private pendingScroll_abyssPrivate: TaskKanbanScrollPosition | undefined;
  constructor(
    readonly options: TaskListSurfaceOptions<T>,
    readonly actions: KanbanActions,
  ) {
    options.host.addClass('abyss-task-kanban', 'abyss-task-kanban-scroll');
    this.bind_abyssPrivate();
  }
  get rows(): TaskListRows<T> {
    return this.model_abyssPrivate.rows;
  }
  selectionSpan(target: EventTarget | null, fallback?: string): TaskOrderSpan | undefined {
    const element = isRealmHTMLElement(target)
      ? target.closest<HTMLElement>('.abyss-task-kanban-column')
      : null;
    const key = element?.dataset['columnKey'];
    const column =
      (key === undefined ? undefined : this.columns_abyssPrivate.get(key)) ??
      (fallback === undefined ? undefined : this.owners_abyssPrivate.get(fallback)) ??
      [...this.columns_abyssPrivate.values()].find((candidate) => candidate.active);
    if (column === undefined) return undefined;
    const rows = column.model.rows;
    const first = rows.taskKeyAt(0),
      last = rows.taskKeyAt(rows.taskCount - 1);
    return first === undefined || last === undefined
      ? { from: 0, to: -1 }
      : { from: this.rows.indexOf(first), to: this.rows.indexOf(last) };
  }
  captureScroll(): TaskKanbanScrollPosition {
    return {
      left: this.options.host.scrollLeft,
      columns: new Map(
        [...this.columns_abyssPrivate].map(([key, column]) => [
          key,
          column.viewport.captureScroll(),
        ]),
      ),
    };
  }
  restoreScroll(position: TaskKanbanScrollPosition): void {
    this.pendingScroll_abyssPrivate = position;
  }
  setModel(model: TaskKanbanModel<T>, settings: TaskKanbanSettings): void {
    this.model_abyssPrivate = model;
    this.settings_abyssPrivate = settings;
  }
  update(
    _rows: TaskListRows<T>,
    presentation: TaskListPresentation<T>,
    failure: 'report' | 'throw' = 'report',
  ): void {
    if (this.destroyed_abyssPrivate) return;
    this.bind_abyssPrivate();
    this.removeMissingColumns_abyssPrivate();
    this.owners_abyssPrivate.clear();
    this.options.host.dataset['descriptionLines'] = String(
      this.settings_abyssPrivate.descriptionLines,
    );
    this.options.host.toggleClass(
      'abyss-task-kanban--hide-metadata',
      !this.settings_abyssPrivate.showMetadata,
    );
    this.options.host.toggleClass(
      'abyss-task-kanban--grouped',
      this.model_abyssPrivate.groupStatuses,
    );
    let previous: HTMLElement | undefined;
    for (const model of this.model_abyssPrivate.columns) {
      const column =
        this.columns_abyssPrivate.get(model.key) ?? this.createColumn_abyssPrivate(model);
      this.replaceModel_abyssPrivate(column, model);
      this.columns_abyssPrivate.set(model.key, column);
      column.element.toggleClass('is-group-start', model.startsGroup);
      this.updateHeader_abyssPrivate(column);
      const before =
        previous === undefined ? this.options.host.firstElementChild : previous.nextElementSibling;
      if (column.element !== before) this.options.host.insertBefore(column.element, before);
      previous = column.element;
      this.updateColumn_abyssPrivate(column, presentation, failure);
    }
    if (this.pendingScroll_abyssPrivate !== undefined) {
      this.options.host.scrollLeft = this.pendingScroll_abyssPrivate.left;
      this.pendingScroll_abyssPrivate = undefined;
      this.visibility_abyssPrivate();
    }
    this.options.mountedChanged();
  }
  private replaceModel_abyssPrivate(
    column: Column<T>,
    model: TaskKanbanModel<T>['columns'][number],
  ): void {
    if (column.model.rows.taskCount > 0 && model.rows.taskCount === 0)
      this.expanded_abyssPrivate.delete(model.key);
    column.model = model;
  }
  private updateColumn_abyssPrivate(
    column: Column<T>,
    presentation: TaskListPresentation<T>,
    failure: 'report' | 'throw',
  ): void {
    const model = column.model;
    const scroll = this.pendingScroll_abyssPrivate?.columns.get(model.key);
    if (scroll !== undefined) column.viewport.restoreScroll(scroll);
    for (const row of model.rows.slice(0, model.rows.rowCount))
      this.owners_abyssPrivate.set(row.key, column);
    const visible = this.visible_abyssPrivate(column);
    if (!visible) column.viewport.suspend(true);
    column.viewport.update(model.rows, presentation, failure);
    this.activate_abyssPrivate(column, visible);
  }
  private removeMissingColumns_abyssPrivate(): void {
    const keys = new Set(this.model_abyssPrivate.columns.map((column) => column.key));
    for (const [key, column] of this.columns_abyssPrivate) {
      if (keys.has(key)) continue;
      this.removeColumn_abyssPrivate(column);
      this.columns_abyssPrivate.delete(key);
      this.expanded_abyssPrivate.delete(key);
    }
  }
  private createColumn_abyssPrivate(model: TaskKanbanColumn<T>): Column<T> {
    const element = this.options.host.createDiv({ cls: 'abyss-task-kanban-column' });
    element.dataset['columnKey'] = model.key;
    const header = element.createDiv({ cls: 'abyss-task-kanban-column-header' });
    const marker = header.createSpan({
      cls: 'abyss-status-marker',
      attr: { 'aria-hidden': 'true' },
    });
    const label = header.createSpan({ cls: 'abyss-task-kanban-column-label' });
    label.id = `abyss-kanban-column-${crypto.randomUUID()}`;
    element.setAttribute('aria-labelledby', label.id);
    const count = header.createSpan({ cls: 'abyss-task-kanban-column-count' });
    const create = header.createEl('button', {
      cls: 'clickable-icon abyss-task-kanban-column-create',
      attr: { type: 'button' },
    });
    setIcon(create, 'plus');
    const toggle = header.createEl('button', {
      cls: 'clickable-icon abyss-task-kanban-column-toggle',
      attr: { type: 'button' },
    });
    const body = element.createDiv({ cls: 'abyss-task-kanban-column-body' });
    const capture = body.createDiv({ cls: 'abyss-task-kanban-capture' });
    const content = body.createDiv({ cls: 'abyss-task-kanban-window' });
    const owner = body.ownerDocument.defaultView;
    const coarsePointer =
      typeof owner?.matchMedia === 'function' && owner.matchMedia('(pointer: coarse)').matches;
    // A touch fling can move the column several card heights before its first scroll event.
    const viewport = new TaskListSurface(
      {
        ...this.options,
        host: content,
        scroll: body,
        openingOverscanPx: coarsePointer ? 480 : 170,
      },
      'interactive',
    );
    viewport.suspend();
    const column: Column<T> = {
      model,
      element,
      marker,
      label,
      count,
      create,
      toggle,
      body,
      capture,
      viewport,
      pins: 0,
      active: false,
    };
    toggle.addEventListener('click', () => {
      this.toggle_abyssPrivate(column);
    });
    create.addEventListener('pointerdown', (event) => {
      event.stopPropagation();
    });
    create.addEventListener('dragstart', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    create.addEventListener('click', (event) => {
      event.stopPropagation();
      if (this.destroyed_abyssPrivate || column.model.status === undefined) return;
      this.expanded_abyssPrivate.add(column.model.key);
      this.updateHeader_abyssPrivate(column);
      this.visibility_abyssPrivate();
      this.actions.createTask?.(column.model.status, column.capture, column.create);
    });
    for (const token of this.nativeObservers_abyssPrivate)
      this.observeColumn_abyssPrivate(token, column);
    return column;
  }
  private collapsed_abyssPrivate(column: Column<T>): boolean {
    return (
      column.capture.childElementCount === 0 &&
      !this.expanded_abyssPrivate.has(column.model.key) &&
      (this.settings_abyssPrivate.collapsedColumns.includes(column.model.key) ||
        (column.model.rows.taskCount === 0 &&
          this.settings_abyssPrivate.emptyColumns === 'compact'))
    );
  }
  private updateHeader_abyssPrivate(column: Column<T>): void {
    const { model } = column;
    column.label.setText(model.label);
    column.count.setText(String(model.rows.physicalTaskCount));
    column.marker.dataset['statusType'] = model.status?.type ?? 'todo';
    column.marker.dataset['status'] = model.status?.type === 'done' ? 'done' : 'other';
    column.marker.empty();
    if (model.status !== undefined && model.status.icon.length > 0)
      setIcon(column.marker, model.status.icon);
    const collapsed = this.collapsed_abyssPrivate(column);
    column.element.toggleClass('is-collapsed', collapsed);
    column.toggle.setAttribute(
      'aria-label',
      `${collapsed ? uiText('expand') : uiText('collapse')} ${model.label}`,
    );
    column.toggle.setAttribute('aria-expanded', String(!collapsed));
    setIcon(column.toggle, collapsed ? 'chevron-right' : 'chevron-left');
    column.create.hidden = model.status === undefined || this.actions.createTask === undefined;
    column.create.setAttribute('aria-label', uiText('addTaskInValue', { label: model.label }));
  }
  private toggle_abyssPrivate(column: Column<T>): void {
    if (this.destroyed_abyssPrivate) return;
    const key = column.model.key;
    if (this.expanded_abyssPrivate.delete(key) && this.collapsed_abyssPrivate(column)) {
      this.updateHeader_abyssPrivate(column);
      this.visibility_abyssPrivate();
      return;
    }
    if (
      this.collapsed_abyssPrivate(column) &&
      !this.settings_abyssPrivate.collapsedColumns.includes(key)
    ) {
      this.expanded_abyssPrivate.add(key);
      this.updateHeader_abyssPrivate(column);
      this.visibility_abyssPrivate();
      return;
    }
    this.expanded_abyssPrivate.delete(key);
    this.actions.toggleColumn(key);
  }
  private visible_abyssPrivate(column: Column<T>): boolean {
    if (this.suspended_abyssPrivate || this.collapsed_abyssPrivate(column)) return false;
    if (column.pins > 0 || column.element.contains(this.options.host.ownerDocument.activeElement))
      return true;
    const host = this.options.host.getBoundingClientRect();
    const rect = column.element.getBoundingClientRect();
    return (
      rect.width === 0 || host.width === 0 || (rect.right > host.left && rect.left < host.right)
    );
  }
  private activate_abyssPrivate(column: Column<T>, active: boolean): void {
    if (column.active === active) return;
    column.active = active;
    if (active) column.viewport.resume();
    else column.viewport.suspend(true);
  }
  private visibility_abyssPrivate(): void {
    if (this.destroyed_abyssPrivate) return;
    for (const column of this.columns_abyssPrivate.values())
      this.activate_abyssPrivate(column, this.visible_abyssPrivate(column));
    this.options.mountedChanged();
  }
  private readonly schedule_abyssPrivate = (): void => {
    if (this.destroyed_abyssPrivate || this.suspended_abyssPrivate) return;
    this.bind_abyssPrivate();
    const owner = this.owner_abyssPrivate;
    if (owner === null || this.frame_abyssPrivate !== undefined) return;
    this.frame_abyssPrivate = owner.requestAnimationFrame(() => {
      this.frame_abyssPrivate = undefined;
      if (this.owner_abyssPrivate !== owner || this.options.host.ownerDocument !== owner.document)
        return;
      this.visibility_abyssPrivate();
    });
  };
  private readonly scroll_abyssPrivate = (): void => {
    for (const token of this.nativeObservers_abyssPrivate)
      if (token.left !== this.options.host.scrollLeft) token.invalidated();
    this.schedule_abyssPrivate();
  };
  private bind_abyssPrivate(): void {
    const owner = this.options.host.ownerDocument.defaultView;
    if (owner === this.owner_abyssPrivate) return;
    this.unbind_abyssPrivate();
    this.owner_abyssPrivate = owner;
    if (owner === null) return;
    this.options.host.addEventListener('scroll', this.scroll_abyssPrivate, { passive: true });
    owner.addEventListener('resize', this.schedule_abyssPrivate);
    owner.document.addEventListener('visibilitychange', this.schedule_abyssPrivate);
    this.resize_abyssPrivate = new owner.ResizeObserver(this.schedule_abyssPrivate);
    this.resize_abyssPrivate.observe(this.options.host);
  }
  private unbind_abyssPrivate(): void {
    if (this.frame_abyssPrivate !== undefined)
      this.owner_abyssPrivate?.cancelAnimationFrame(this.frame_abyssPrivate);
    this.frame_abyssPrivate = undefined;
    this.resize_abyssPrivate?.disconnect();
    this.resize_abyssPrivate = undefined;
    this.options.host.removeEventListener('scroll', this.scroll_abyssPrivate);
    this.owner_abyssPrivate?.removeEventListener('resize', this.schedule_abyssPrivate);
    this.owner_abyssPrivate?.document.removeEventListener(
      'visibilitychange',
      this.schedule_abyssPrivate,
    );
    this.owner_abyssPrivate = null;
  }
  element(key: string): HTMLElement | undefined {
    return this.owners_abyssPrivate.get(key)?.viewport.element(key);
  }
  *cards(): Iterable<readonly [string, HTMLElement]> {
    for (const model of this.model_abyssPrivate.columns) {
      const viewport = this.columns_abyssPrivate.get(model.key)?.viewport;
      if (viewport !== undefined) yield* viewport.cards();
    }
  }
  mountedKeys(): readonly string[] {
    return [...this.cards()].map(([key]) => key);
  }
  refreshMeasurements(): void {
    this.bind_abyssPrivate();
    for (const column of this.columns_abyssPrivate.values())
      if (column.active) column.viewport.refreshMeasurements();
    this.schedule_abyssPrivate();
  }
  reveal(key: string): HTMLElement | undefined;
  reveal(
    key: string,
    options: { readonly waitForReady: true },
  ): HTMLElement | 'pending' | undefined;
  reveal(
    key: string,
    options?: { readonly waitForReady: true },
  ): HTMLElement | 'pending' | undefined {
    const column = this.owners_abyssPrivate.get(key);
    if (column === undefined || this.destroyed_abyssPrivate) return undefined;
    this.expanded_abyssPrivate.add(column.model.key);
    this.updateHeader_abyssPrivate(column);
    if (!this.revealColumn_abyssPrivate(column)) return undefined;
    this.activate_abyssPrivate(column, true);
    return options === undefined
      ? column.viewport.reveal(key)
      : column.viewport.reveal(key, options);
  }
  private revealColumn_abyssPrivate(column: Column<T>): boolean {
    const host = this.options.host;
    for (const token of this.nativeObservers_abyssPrivate) {
      if (token.left !== host.scrollLeft) {
        token.invalidated();
        return false;
      }
      if (!token.observer.beforeWrite(this.options.scroll.scrollTop)) return false;
    }
    const viewport = host.getBoundingClientRect();
    const target = column.element.getBoundingClientRect();
    if (target.left < viewport.left) host.scrollLeft += target.left - viewport.left;
    else if (target.right > viewport.right) host.scrollLeft += target.right - viewport.right;
    for (const token of this.nativeObservers_abyssPrivate) {
      token.left = host.scrollLeft;
      token.observer.afterWrite(this.options.scroll.scrollTop);
    }
    return true;
  }
  pin(key: string, invalidated?: () => void, observer?: TaskListNativeWriteObserver): () => void {
    const column = this.owners_abyssPrivate.get(key);
    if (column === undefined) return () => {};
    column.pins++;
    const release = column.viewport.pin(key, invalidated, observer);
    let live = true;
    return () => {
      if (!live) return;
      live = false;
      column.pins--;
      release();
      this.schedule_abyssPrivate();
    };
  }
  private observeColumn_abyssPrivate(token: NativeObserver, column: Column<T>): void {
    let expected = column.body.scrollTop;
    const check = (): void => {
      if (column.body.scrollTop !== expected) token.invalidated();
    };
    const release = column.viewport.observeNativeWrites(
      {
        beforeWrite: (top) => {
          if (top !== expected) {
            token.invalidated();
            return false;
          }
          return token.observer.beforeWrite(this.options.scroll.scrollTop);
        },
        afterWrite: (top) => {
          expected = top;
          token.observer.afterWrite(this.options.scroll.scrollTop);
        },
      },
      token.invalidated,
    );
    column.body.addEventListener('scroll', check, { passive: true });
    token.releases.set(column.model.key, () => {
      release();
      column.body.removeEventListener('scroll', check);
    });
  }
  observeNativeWrites(observer: TaskListNativeWriteObserver, invalidated: () => void): () => void {
    const token: NativeObserver = {
      observer,
      invalidated,
      releases: new Map(),
      left: this.options.host.scrollLeft,
    };
    this.nativeObservers_abyssPrivate.add(token);
    for (const column of this.columns_abyssPrivate.values())
      this.observeColumn_abyssPrivate(token, column);
    return () => {
      this.nativeObservers_abyssPrivate.delete(token);
      for (const release of token.releases.values()) release();
      token.releases.clear();
    };
  }
  suspend(): void {
    this.suspended_abyssPrivate = true;
    this.unbind_abyssPrivate();
    this.visibility_abyssPrivate();
  }
  resume(): void {
    this.suspended_abyssPrivate = false;
    this.bind_abyssPrivate();
    this.visibility_abyssPrivate();
  }
  private removeColumn_abyssPrivate(column: Column<T>): void {
    for (const token of this.nativeObservers_abyssPrivate) {
      token.releases.get(column.model.key)?.();
      token.releases.delete(column.model.key);
    }
    column.viewport.destroy();
    column.element.remove();
  }
  destroy(): void {
    if (this.destroyed_abyssPrivate) return;
    this.destroyed_abyssPrivate = true;
    this.unbind_abyssPrivate();
    for (const column of this.columns_abyssPrivate.values()) this.removeColumn_abyssPrivate(column);
    for (const token of this.nativeObservers_abyssPrivate) token.invalidated();
    this.nativeObservers_abyssPrivate.clear();
    this.columns_abyssPrivate.clear();
    this.owners_abyssPrivate.clear();
    this.options.host.removeClass(
      'abyss-task-kanban',
      'abyss-task-kanban-scroll',
      'abyss-task-kanban--hide-metadata',
      'abyss-task-kanban--grouped',
    );
    delete this.options.host.dataset['descriptionLines'];
  }
}
