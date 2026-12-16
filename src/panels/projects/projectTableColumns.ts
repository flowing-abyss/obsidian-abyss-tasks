import { setIcon } from 'obsidian';
import { uiText } from '../../languages/messages';
import type {
  ProjectColumn,
  ProjectColumnAlignment,
  ProjectDateDisplay,
  ProjectFieldCatalogItem,
  ProjectPropertyType,
} from '../../projects/projectFields';
import { isImeOwnedEvent } from '../../ui/ime';
import { showProjectColumnMenu } from './projectColumnMenu';
import { projectFieldLabel } from './projectFieldLabel';

export interface VisibleProjectColumn {
  readonly column: ProjectColumn;
  readonly field: ProjectFieldCatalogItem;
}

export interface ProjectTableColumnOptions {
  readonly columns: readonly VisibleProjectColumn[];
  readonly sort: { readonly field: string; readonly dir: 'asc' | 'desc' };
  readonly onSort: (field: string) => void;
  readonly onSortExact: (field: string, direction: 'asc' | 'desc' | 'none') => void;
  readonly onRename: (columnId: string, label: string) => void;
  readonly beforeAction: (action: () => void) => void;
  readonly onAlignment: (columnId: string, alignment: ProjectColumnAlignment) => void;
  readonly dateDisplay: (column: ProjectColumn) => ProjectDateDisplay;
  readonly onDateDisplay: (columnId: string, display: ProjectDateDisplay) => void;
  readonly typeChoices: (columnId: string) => readonly ProjectPropertyType[];
  readonly onType: (columnId: string, type: ProjectPropertyType) => void;
  readonly restoreTableFocus: () => boolean;
  readonly onMove: (
    columnId: string,
    targetColumnId: string,
    placement: 'before' | 'after',
  ) => void;
  readonly onResize: (resize: ProjectTableColumnResize) => void;
  /** Reports whether a pointer drag currently owns the live column and table widths. */
  readonly onResizePreview: (active: boolean) => void;
}

export interface ProjectTableColumnResize {
  readonly columnId: string;
  readonly width: number;
  readonly visibleWidths: ReadonlyArray<{ readonly columnId: string; readonly width: number }>;
}

const TYPE_ICONS: Readonly<Record<ProjectFieldCatalogItem['type'] & string, string>> = {
  text: 'text',
  list: 'list',
  number: 'binary',
  checkbox: 'check-square',
  date: 'calendar',
  datetime: 'calendar-clock',
  tags: 'tags',
  name: 'file-text',
  status: 'circle-dot',
  progress: 'percent',
  tracked: 'clock',
};

export function projectTableColumnWidth(
  column: ProjectColumn,
  field: ProjectFieldCatalogItem,
): number {
  if (column.width !== undefined) return column.width;
  if (field.type === 'name') return 260;
  if (field.type === 'progress') return 190;
  if (field.type === 'checkbox') return 100;
  return 150;
}

function beginRename(
  th: HTMLTableCellElement,
  column: VisibleProjectColumn,
  onRename: ProjectTableColumnOptions['onRename'],
): void {
  const existing = th.querySelector<HTMLInputElement>('.abyss-project-column-rename');
  if (existing !== null) {
    existing.focus();
    return;
  }
  const button = th.querySelector<HTMLButtonElement>('.abyss-project-table-column-button');
  if (button === null) return;
  button.hidden = true;
  const input = th.createEl('input', {
    cls: 'abyss-project-column-rename',
    attr: {
      type: 'text',
      enterkeyhint: 'enter',
      'aria-label': uiText('renameValueColumn', { label: projectFieldLabel(column.field) }),
    },
  });
  input.value = column.column.label ?? column.field.label;
  let finished = false;
  const finish = (save: boolean): void => {
    if (finished || !input.isConnected) return;
    finished = true;
    const label = input.value;
    input.remove();
    button.hidden = false;
    if (save) onRename(column.column.id, label);
    else button.focus();
  };
  input.addEventListener('keydown', (event) => {
    if (isImeOwnedEvent(event)) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      finish(true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      finish(false);
    }
  });
  input.addEventListener('blur', () => {
    finish(true);
  });
  input.focus();
  input.select();
}

interface BindResizeOptions {
  readonly handle: HTMLElement;
  readonly th: HTMLTableCellElement;
  readonly columnId: string;
  readonly onResize: ProjectTableColumnOptions['onResize'];
  readonly onResizePreview: ProjectTableColumnOptions['onResizePreview'];
  readonly suppressSort: (value: boolean) => void;
}

function configuredColumnWidths(
  th: HTMLTableCellElement,
): ProjectTableColumnResize['visibleWidths'] {
  return Array.from(
    th.parentElement?.querySelectorAll<HTMLElement>('[data-column-id]') ?? [],
    (header) => {
      const configured = Number(header.dataset['configuredWidth']);
      return {
        columnId: header.dataset['columnId'] ?? '',
        width:
          Number.isFinite(configured) && configured > 0
            ? configured
            : Math.round(initialColumnWidth(header)),
      };
    },
  ).filter(({ columnId }) => columnId !== '');
}

function minimumResizeWidth(
  th: HTMLTableCellElement,
  columnId: string,
  neighbor: ProjectTableColumnResize['visibleWidths'][number] | undefined,
  startWidth: number,
): number {
  if (neighbor !== undefined || columnId !== 'name') return 60;
  const viewportWidth = th.closest<HTMLElement>('.abyss-project-table-scroll')?.clientWidth ?? 0;
  return Math.max(60, viewportWidth > 0 ? viewportWidth : startWidth);
}

function resizeWidths(
  widths: ProjectTableColumnResize['visibleWidths'],
  columnId: string,
  width: number,
  neighbor: { readonly columnId: string; readonly width: number } | undefined,
): ProjectTableColumnResize['visibleWidths'] {
  return widths.map((entry) => {
    if (entry.columnId === columnId) return { columnId, width };
    if (entry.columnId === neighbor?.columnId) {
      return { columnId: entry.columnId, width: neighbor.width };
    }
    return entry;
  });
}

function resizeNeighbor(
  neighbor: ProjectTableColumnResize['visibleWidths'][number] | undefined,
  growth: number,
): ProjectTableColumnResize['visibleWidths'][number] | undefined {
  if (neighbor === undefined) return undefined;
  return { columnId: neighbor.columnId, width: Math.max(60, neighbor.width - growth) };
}

function bindColumnMenu(
  button: HTMLButtonElement,
  th: HTMLTableCellElement,
  entry: VisibleProjectColumn,
  options: ProjectTableColumnOptions,
): void {
  const { column, field } = entry;
  th.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    showProjectColumnMenu({
      event,
      header: th,
      trigger: button,
      column,
      field,
      dateDisplay: options.dateDisplay(column),
      sort: options.sort,
      beforeAction: options.beforeAction,
      onSort: (direction) => {
        options.onSortExact(column.id, direction);
      },
      onAlignment: (alignment) => {
        options.onAlignment(column.id, alignment);
      },
      onDateDisplay: (display) => {
        options.onDateDisplay(column.id, display);
      },
      typeChoices: options.typeChoices(column.id),
      onType: (type) => {
        options.onType(column.id, type);
      },
      onRename: () => {
        beginRename(th, entry, options.onRename);
      },
      restoreTableFocus: options.restoreTableFocus,
    });
  });
}

/** Defers the synthetic click guard on the same window that owns the gesture. */
function sortRelease(
  host: HTMLElement,
  suppressSort: (value: boolean) => void,
): {
  release(): void;
  cancel(): void;
  destroy(): void;
} {
  const ownerWindow = host.ownerDocument.defaultView;
  let timeout: number | undefined;
  let destroyed = false;
  const cancel = (): void => {
    ownerWindow?.clearTimeout(timeout);
    timeout = undefined;
    suppressSort(false);
  };
  return {
    cancel,
    destroy: () => {
      destroyed = true;
      cancel();
    },
    release: () => {
      if (destroyed) return;
      ownerWindow?.clearTimeout(timeout);
      if (ownerWindow === null) cancel();
      else timeout = ownerWindow.setTimeout(cancel, 0);
    },
  };
}

function bindResize(options: BindResizeOptions): () => void {
  const { handle, th, columnId, onResize, onResizePreview, suppressSort } = options;
  let cleanup: (() => void) | undefined;
  const sort = sortRelease(handle, suppressSort);
  const start = (event: PointerEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    sort.cancel();
    suppressSort(true);
    cleanup?.();
    const ownerDocument = handle.ownerDocument;
    const startX = event.clientX;
    const startWidth = initialColumnWidth(th);
    const configuredWidths = configuredColumnWidths(th);
    const renderedWidths = configuredWidths.map(({ columnId, width }) => ({
      columnId,
      width:
        columnId === th.dataset['columnId']
          ? Math.round(startWidth)
          : renderedColumnWidth(th, columnId, width),
    }));
    const targetIndex = configuredWidths.findIndex((entry) => entry.columnId === columnId);
    const neighbor = columnId === 'name' ? configuredWidths[targetIndex + 1] : undefined;
    const minimumWidth = minimumResizeWidth(th, columnId, neighbor, startWidth);
    let width = startWidth;
    let previewWidths: ProjectTableColumnResize['visibleWidths'] = renderedWidths;
    let savedWidths: ProjectTableColumnResize['visibleWidths'] = configuredWidths;
    let changed = false;
    const move = (moveEvent: PointerEvent): void => {
      const requested = Math.round(startWidth + moveEvent.clientX - startX);
      width = Math.max(minimumWidth, requested);
      const resizedNeighbor = resizeNeighbor(neighbor, width - startWidth);
      previewWidths = resizeWidths(renderedWidths, columnId, width, resizedNeighbor);
      savedWidths = resizeWidths(configuredWidths, columnId, width, resizedNeighbor);
      changed = previewWidths.some((entry, index) => entry.width !== renderedWidths[index]?.width);
      applyLiveColumnWidths(th, previewWidths);
    };
    const finish = (): void => {
      cleanup?.();
      cleanup = undefined;
      if (changed) onResize({ columnId, width, visibleWidths: savedWidths });
      sort.release();
    };
    const cancel = (): void => {
      cleanup?.();
      cleanup = undefined;
      applyLiveColumnWidths(th, renderedWidths);
      sort.release();
    };
    const cancelOnEscape = (keyEvent: KeyboardEvent): void => {
      if (keyEvent.key !== 'Escape') return;
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      cancel();
    };
    cleanup = () => {
      onResizePreview(false);
      ownerDocument.removeEventListener('pointermove', move);
      ownerDocument.removeEventListener('pointerup', finish);
      ownerDocument.removeEventListener('pointercancel', cancel);
      ownerDocument.removeEventListener('keydown', cancelOnEscape, true);
    };
    onResizePreview(true);
    ownerDocument.addEventListener('pointermove', move);
    ownerDocument.addEventListener('pointerup', finish);
    ownerDocument.addEventListener('pointercancel', cancel);
    ownerDocument.addEventListener('keydown', cancelOnEscape, true);
  };
  handle.addEventListener('pointerdown', start);
  return () => {
    handle.removeEventListener('pointerdown', start);
    sort.destroy();
    cleanup?.();
  };
}

function applyLiveColumnWidths(
  th: HTMLTableCellElement,
  visibleWidths: ProjectTableColumnResize['visibleWidths'],
): void {
  const table = th.closest<HTMLTableElement>('table');
  if (table === null) return;
  let total = 0;
  for (const visible of visibleWidths) {
    total += visible.width;
    const col = Array.from(table.querySelectorAll<HTMLElement>('col[data-column-id]')).find(
      (candidate) => candidate.dataset['columnId'] === visible.columnId,
    );
    if (col !== undefined) col.style.width = `${visible.width}px`;
  }
  table.style.width = `${total}px`;
  table.style.minWidth = `${total}px`;
}

function renderedColumnWidth(th: HTMLTableCellElement, columnId: string, fallback: number): number {
  const table = th.closest<HTMLTableElement>('table');
  const col = Array.from(table?.querySelectorAll<HTMLElement>('col[data-column-id]') ?? []).find(
    (candidate) => candidate.dataset['columnId'] === columnId,
  );
  const width = Number.parseFloat(col?.style.width ?? '');
  return Number.isFinite(width) && width > 0 ? Math.round(width) : fallback;
}

function initialColumnWidth(th: HTMLElement): number {
  const measuredWidth = th.getBoundingClientRect().width;
  if (measuredWidth > 0) return measuredWidth;
  const savedWidth = Number(th.dataset['width']);
  return Number.isFinite(savedWidth) && savedWidth > 0 ? savedWidth : 150;
}

const PROJECT_COLUMN_DRAG_TYPE = 'text/abyss-project-column';

interface ProjectColumnDragSession {
  readonly movableColumnIds: ReadonlySet<string>;
  sourceId: string | undefined;
}

function clearColumnDropMarkers(row: HTMLTableRowElement): void {
  for (const marker of row.querySelectorAll('.is-drop-before, .is-drop-after')) {
    marker.removeClass('is-drop-before', 'is-drop-after');
  }
}

function columnDropPlacement(th: HTMLTableCellElement, clientX: number): 'before' | 'after' {
  const bounds = th.getBoundingClientRect();
  return clientX >= bounds.left + bounds.width / 2 ? 'after' : 'before';
}

interface BindColumnDragOptions {
  readonly th: HTMLTableCellElement;
  readonly columnId: string;
  readonly session: ProjectColumnDragSession;
  readonly onMove: ProjectTableColumnOptions['onMove'];
  readonly suppressSort: (value: boolean) => void;
}

function bindColumnDrag(options: BindColumnDragOptions): () => void {
  const { th, columnId, session, onMove, suppressSort } = options;
  const row = th.parentElement as HTMLTableRowElement;
  const sort = sortRelease(th, suppressSort);
  const draggedColumn = (event: DragEvent): string | undefined => {
    if (event.dataTransfer?.types.includes(PROJECT_COLUMN_DRAG_TYPE) !== true) return undefined;
    const moved = session.sourceId ?? event.dataTransfer.getData(PROJECT_COLUMN_DRAG_TYPE);
    return session.movableColumnIds.has(moved) ? moved : undefined;
  };
  const start = (event: DragEvent): void => {
    sort.cancel();
    suppressSort(true);
    session.sourceId = columnId;
    event.dataTransfer?.setData(PROJECT_COLUMN_DRAG_TYPE, columnId);
    th.addClass('is-dragging');
  };
  const end = (): void => {
    session.sourceId = undefined;
    clearColumnDropMarkers(row);
    th.removeClass('is-dragging');
    sort.release();
  };
  const over = (event: DragEvent): void => {
    const moved = draggedColumn(event);
    if (moved === undefined || moved === columnId) {
      clearColumnDropMarkers(row);
      return;
    }
    event.preventDefault();
    const placement = columnDropPlacement(th, event.clientX);
    clearColumnDropMarkers(row);
    th.addClass(placement === 'before' ? 'is-drop-before' : 'is-drop-after');
  };
  const leave = (event: DragEvent): void => {
    const related = event.relatedTarget;
    const ownerWindow = th.ownerDocument.defaultView;
    if (ownerWindow !== null && related instanceof ownerWindow.Node && th.contains(related)) return;
    clearColumnDropMarkers(row);
  };
  const drop = (event: DragEvent): void => {
    const moved = draggedColumn(event);
    clearColumnDropMarkers(row);
    if (moved === undefined || moved === columnId) return;
    event.preventDefault();
    const placement = columnDropPlacement(th, event.clientX);
    onMove(moved, columnId, placement);
  };
  th.addEventListener('dragstart', start);
  th.addEventListener('dragend', end);
  th.addEventListener('dragover', over);
  th.addEventListener('dragleave', leave);
  th.addEventListener('drop', drop);
  return () => {
    sort.destroy();
    if (session.sourceId === columnId) session.sourceId = undefined;
    clearColumnDropMarkers(row);
    th.removeClass('is-dragging');
    th.removeEventListener('dragstart', start);
    th.removeEventListener('dragend', end);
    th.removeEventListener('dragover', over);
    th.removeEventListener('dragleave', leave);
    th.removeEventListener('drop', drop);
  };
}

function renderHeaderColumn(
  row: HTMLTableRowElement,
  entry: VisibleProjectColumn,
  options: ProjectTableColumnOptions,
  dragSession: ProjectColumnDragSession,
): () => void {
  const { column, field } = entry;
  let suppressSort = false;
  const width = projectTableColumnWidth(column, field);
  const th = row.createEl('th', {
    cls: `abyss-project-table-header-cell is-align-${column.alignment ?? 'left'}${field.type === 'name' ? ' is-sticky' : ''}`,
    attr: { scope: 'col', 'data-column-id': column.id, draggable: String(field.type !== 'name') },
  });
  th.dataset['width'] = String(width);
  th.dataset['configuredWidth'] = String(width);
  const button = th.createEl('button', {
    cls: 'abyss-project-table-column-button',
    attr: {
      type: 'button',
      'aria-label': uiText('sortByValue', { label: column.label ?? projectFieldLabel(field) }),
    },
  });
  const icon = button.createSpan({ cls: 'abyss-project-table-column-icon' });
  const iconId = field.type === null ? 'circle-help' : TYPE_ICONS[field.type];
  icon.dataset['icon'] = iconId;
  setIcon(icon, iconId);
  button.createSpan({
    cls: 'abyss-project-table-column-label',
    text: column.label ?? projectFieldLabel(field),
  });
  if (options.sort.field === column.id) {
    const indicator = button.createSpan({ cls: 'abyss-project-table-sort-indicator' });
    setIcon(indicator, options.sort.dir === 'asc' ? 'arrow-up' : 'arrow-down');
  }
  button.addEventListener('click', () => {
    if (suppressSort) {
      suppressSort = false;
      return;
    }
    options.onSort(column.id);
  });
  bindColumnMenu(button, th, entry, options);
  const dragCleanup =
    field.type === 'name'
      ? undefined
      : bindColumnDrag({
          th,
          columnId: column.id,
          session: dragSession,
          onMove: options.onMove,
          suppressSort: (value) => {
            suppressSort = value;
          },
        });
  const resize = th.createSpan({
    cls: 'abyss-project-column-resize',
    attr: {
      role: 'separator',
      'aria-label': uiText('resizeValueColumn', {
        label: column.label ?? projectFieldLabel(field),
      }),
    },
  });
  const resizeCleanup = bindResize({
    handle: resize,
    th,
    columnId: column.id,
    onResize: options.onResize,
    onResizePreview: options.onResizePreview,
    suppressSort: (value) => {
      suppressSort = value;
    },
  });
  return () => {
    dragCleanup?.();
    resizeCleanup();
  };
}

export function renderProjectTableColumns(
  table: HTMLTableElement,
  options: ProjectTableColumnOptions,
): () => void {
  const widths = options.columns.map(({ column, field }) => projectTableColumnWidth(column, field));
  if (options.columns.some(({ column }) => column.width !== undefined)) {
    const tableWidth = widths.reduce((total, width) => total + width, 0);
    table.style.width = `${tableWidth}px`;
    table.style.minWidth = `${tableWidth}px`;
  }
  const colgroup = table.createEl('colgroup');
  for (const [index, { column }] of options.columns.entries()) {
    const col = colgroup.createEl('col');
    col.dataset['columnId'] = column.id;
    col.style.width = `${widths[index] ?? 150}px`;
  }

  const row = table.createEl('thead').createEl('tr');
  const dragSession: ProjectColumnDragSession = {
    movableColumnIds: new Set(
      options.columns.filter(({ field }) => field.type !== 'name').map(({ column }) => column.id),
    ),
    sourceId: undefined,
  };
  const cleanups = options.columns.map((entry) =>
    renderHeaderColumn(row, entry, options, dragSession),
  );
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
