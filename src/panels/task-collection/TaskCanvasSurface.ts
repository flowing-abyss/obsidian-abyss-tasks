import { Menu, Notice, Platform, setIcon } from 'obsidian';
import { uiText } from '../../languages/messages';
import type { StatusRegistry } from '../../status/StatusRegistry';
import {
  canvasFocus,
  canvasLayout,
  canvasMove,
  canvasTail,
  type CanvasEdge,
  type CanvasSite,
  type CanvasSlot,
} from '../../task-lists/taskCanvasModel';
import {
  CANVAS_MAX_SCALE,
  CANVAS_MIN_SCALE,
  defaultTaskCanvasSettings,
  type CanvasViewport,
  type TaskCanvasSettings,
} from '../../task-lists/taskCanvasSettings';
import { sameTaskNodeRef, type TaskDependencyProjection, type TaskNodeSnapshot } from '../../tasks';
import { isRealmHTMLElement } from '../../ui/domRealm';
import { writeTooltip } from '../../ui/guardedDomWrites';
import type { CreationEditor } from '../../ui/inspectorCreation';
import { indexedRows, type TaskListRows } from '../task-list/taskListRows';
import type {
  TaskListPresentation,
  TaskListSurfaceOptions,
  TaskRowMount,
} from '../task-list/TaskListSurface';
import type { CanvasEdit, CanvasResult, CanvasUndo } from './canvasCommands';
import { draftCard, draftRelations, previewLinks, type DraftRelations } from './canvasDraft';
import {
  CanvasGeometry,
  connectorRoute,
  GAP,
  STEP,
  WIDTH,
  type Connector,
  type WindowBounds,
} from './canvasGeometry';
import { CanvasLinkPreview } from './canvasLinkPreview';
import { canvasKey, showInCanvasTray, type CanvasGraph } from './canvasProjection';
import { CanvasSearch } from './canvasSearch';
import { CanvasTouch } from './canvasTouch';
import { trayDivider } from './canvasTray';
import type { TaskCollectionSurface } from './TaskCollectionSurface';
type NodeComparison = (left: TaskNodeSnapshot, right: TaskNodeSnapshot) => number;
interface CanvasActions {
  registry: StatusRegistry;
  search?: HTMLInputElement;
  resizeTray?(rows: 1 | 2): void;
  camera?: {
    viewport: CanvasViewport | undefined;
    lastTask: string | undefined;
    save(position: CanvasViewport): void;
  };
  draggedChild?(): TaskNodeSnapshot | undefined;
  create(
    this: void,
    title: string,
    signal: AbortSignal,
  ): Promise<TaskNodeSnapshot | null | undefined>;
  captureSelection?(): () => boolean;
  resolve?(target: TaskNodeSnapshot['target']): TaskNodeSnapshot | undefined;
  select(task: TaskNodeSnapshot): void;
  commit(edit: CanvasEdit): Promise<CanvasResult | undefined>;
  refresh?(): void;
  undo?(
    change: CanvasUndo,
  ): Promise<{ undo: CanvasUndo; rebase: (edit: CanvasUndo) => CanvasUndo } | undefined | null>;
  clear?(): void;
  inspector?(
    dependencies: TaskDependencyProjection,
    signal: AbortSignal,
  ): Promise<CanvasEditor | undefined>;
}
interface CanvasEditor extends CreationEditor {
  create: CanvasActions['create'];
}
interface DraftEdit {
  onCreated: (() => void) | undefined;
  create: CanvasActions['create'];
  title: string;
  graph: CanvasGraph;
  finish: () => void;
  retry: () => void;
}
interface Mounted<T> {
  box: HTMLElement;
  mount: TaskRowMount<T>;
  tray: boolean;
}
interface HistoryEntry {
  change: CanvasUndo;
  slots: Map<string, CanvasSlot>;
  edges: readonly CanvasEdge[];
  isolated: Set<string>;
}
interface Camera {
  x: number;
  y: number;
  scale: number;
}
interface Drop {
  site: CanvasSite;
  parent?: string;
  row?: number;
}
interface Gesture {
  x: number;
  y: number;
  pointer: number;
  camera: Camera;
  key?: string;
  pin?: 'in' | 'out';
  shift: boolean;
  live: boolean;
  block: Set<string>;
  target?: Drop | undefined;
  preview?: HTMLElement;
  wire?: CanvasLinkPreview;
  finger?: PointerEvent;
  scroll?: { region: HTMLElement; top: number };
  control?: boolean;
  dragged: boolean;
  bounds?: WindowBounds;
}
type DragSource = Pick<Gesture, 'key' | 'pin' | 'shift' | 'block'>;
const DRAFT = 'canvas-new';
const DETAIL_SCALE = 0.22;
const px = (n: number): string => `${n}px`;
function canScroll(region: HTMLElement, delta: number): boolean {
  return delta < 0
    ? region.scrollTop > 0
    : region.scrollHeight > region.clientHeight + region.scrollTop + 1;
}
function scrollableText(
  title: HTMLElement | null,
  card: HTMLElement,
  dy: number,
): HTMLElement | undefined {
  if (title !== null && canScroll(title, dy)) return title;
  return canScroll(card, dy) ? card : undefined;
}
function iconButton(
  parent: HTMLElement,
  cls: string,
  icon: string,
  label: string,
): HTMLButtonElement {
  const button = parent.createEl('button', {
    cls: `clickable-icon ${cls}`,
    attr: { type: 'button', 'aria-label': label },
  });
  setIcon(button, icon);
  return button;
}
function place(el: HTMLElement, x: number, y: number): void {
  el.setCssProps({ left: px(x), top: px(y) });
}
function inConnectorGap(offset: number): boolean {
  return (offset >= WIDTH - STEP && offset < 0) || (offset > WIDTH && offset <= STEP);
}
function bound(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
function dragStep(delta: number, start: number, end: number, size: number): number {
  if (delta < 0) return Math.max(delta, Math.min(0, size - 42 - end));
  return Math.min(delta, Math.max(0, 42 - start));
}
function keyOf(site: CanvasSite): string | undefined {
  if ('key' in site) return site.key;
  return 'a' in site ? site.a : undefined;
}
function neighbors(edges: readonly CanvasEdge[], key: string, before: boolean): CanvasEdge[] {
  return edges.filter((edge) => edge[before ? 1 : 0] === key);
}
function side(edges: readonly CanvasEdge[], key: string, before: boolean): CanvasSite {
  const choices = neighbors(edges, key, before),
    edge = choices[0];
  return choices.length === 1 && edge !== undefined
    ? { kind: 'edge', a: edge[0], b: edge[1] }
    : { kind: before ? 'before' : 'after', key };
}
function svgPath(parent: SVGElement, d: string, cls: string): SVGPathElement {
  const path = parent.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', d);
  path.setAttribute('class', cls);
  parent.append(path);
  return path;
}
function taskFinished(task: TaskNodeSnapshot | undefined): boolean {
  return task === undefined || task.node.status === 'done' || task.node.status === 'cancelled';
}
function draftGraph(before: CanvasGraph, edges: CanvasEdge[], links: DraftRelations): CanvasGraph {
  // A new task can block its successors, but cannot clear any existing blocker.
  const blocked = new Set(before.blocked);
  if (links.before.some((task) => !taskFinished(task))) blocked.add(DRAFT);
  for (const [a, b] of edges) if (a === DRAFT) blocked.add(b);
  return { ...before, edges, blocked };
}
/** The camera belongs to the mounted collection. Only a deliberate navigation gesture moves it. */
export class TaskCanvasSurface<T> implements TaskCollectionSurface<T> {
  readonly #stage: HTMLElement;
  readonly #plane: HTMLElement;
  readonly #lines: SVGSVGElement;
  readonly #controls: HTMLElement;
  readonly #tray: HTMLElement;
  readonly #search: CanvasSearch | undefined;
  readonly #divider: HTMLElement;
  #trayRows: 1 | 2 = 1;
  readonly #strip: HTMLElement;
  readonly #rail: HTMLElement;
  readonly #toggle: HTMLButtonElement;
  readonly #owner: Window & typeof globalThis;
  readonly #touch: CanvasTouch;
  readonly #abort: AbortController;
  readonly #observer: ResizeObserver | undefined;
  readonly #mounted = new Map<string, Mounted<T>>();
  readonly #pins = new Map<string, Set<() => void>>();
  readonly #sites = new WeakMap<Element, CanvasSite>();
  readonly #edgeButtons = new WeakMap<Element, HTMLButtonElement>();
  readonly #isolated = new Set<string>();
  readonly #undo: HistoryEntry[] = [];
  readonly #redo: HistoryEntry[] = [];
  #graph: CanvasGraph = {
    nodes: new Map(),
    edges: [],
    issues: new Set(),
    blocked: new Set(),
    children: new Map(),
  };
  #settings = defaultTaskCanvasSettings();
  #rows: TaskListRows<T> = indexedRows([]);
  #slots = new Map<string, CanvasSlot>();
  #layoutEdges: readonly CanvasEdge[] = [];
  #unlinked: string[] = [];
  #pendingMove: { key: string; drop: Drop; shift: boolean } | undefined;
  #camera: Camera = { x: 44, y: 42, scale: 1 };
  #stageSize: { width: number; height: number } | undefined;
  #pendingViewport: CanvasViewport | undefined;
  #cameraTimer: number | undefined;
  #initial = true;
  #height = 148;
  #collapsed = false;
  #gesture: Gesture | undefined;
  #busy = false;
  #compare: NodeComparison | undefined;
  #dirty = false;
  #disposed = false;
  #suspended = false;
  #ignoreClick = false;
  #frame: number | undefined;
  #clickTimer: number | undefined;
  #draftEditor: { remove(): void; submit(): void } | undefined;
  #selectAfter:
    | {
        key: string;
        target: TaskNodeSnapshot['target'];
        onCreated: (() => void) | undefined;
        maySelect?: () => boolean;
      }
    | undefined;
  #menu: Menu | undefined;
  #cancelDraft: (() => void) | undefined;
  #pendingModel:
    | { graph: CanvasGraph; settings: TaskCanvasSettings; compare: NodeComparison | undefined }
    | undefined;
  #painted = '';
  #index: CanvasGeometry | undefined;
  readonly #drawn = new Map<string | Connector, Element[]>();
  get #geometry(): CanvasGeometry {
    if (this.#index?.slots !== this.#slots) {
      this.#index = new CanvasGeometry(this.#slots, this.#graph);
    }
    return this.#index;
  }
  #target: HTMLElement | undefined;
  #focused: string | undefined;
  constructor(
    readonly options: TaskListSurfaceOptions<T>,
    readonly actions: CanvasActions,
  ) {
    const host = options.host,
      owner = host.ownerDocument.defaultView;
    if (owner === null) throw new Error('Canvas requires a window');
    this.#owner = owner;
    this.#touch = new CanvasTouch(host, owner);
    this.#abort = new owner.AbortController();
    host.addClass('abyss-canvas');
    this.#stage = host.createDiv({
      cls: 'abyss-canvas-stage',
      attr: {
        tabindex: '0',
        'aria-description': uiText('taskDependencies'),
        'data-ignore-swipe': 'true',
      },
    });
    this.#plane = this.#stage.createDiv({ cls: 'abyss-canvas-plane' });
    this.#lines = host.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.#lines.setAttribute('width', '1');
    this.#lines.setAttribute('height', '1');
    this.#lines.setAttribute('class', 'abyss-canvas-lines');
    this.#plane.append(this.#lines);
    this.#controls = this.#plane.createDiv({ cls: 'abyss-canvas-inserts' });
    this.#cameraButtons();
    if (actions.search !== undefined)
      this.#search = new CanvasSearch(actions.search, this.#stage, this.#abort.signal, (key) => {
        this.revealSearchResult(key);
        this.#highlightMatches();
      });
    this.#tray = host.createDiv({
      cls: 'abyss-canvas-tray',
      attr: { 'data-ignore-swipe': 'true' },
    });
    this.#divider = trayDivider(
      this.#tray,
      () => this.#trayRows,
      (rows) => {
        this.#resizeTray(rows);
      },
      (rows) => {
        this.actions.resizeTray?.(rows);
      },
    );
    const bar = this.#tray.createDiv({ cls: 'abyss-canvas-bar' });
    this.#toggle = iconButton(bar, '', 'chevron-down', uiText('unlinkedTasks'));
    // Obsidian turns an aria-label on the edge into a tooltip over the tray controls.
    this.#toggle.id = `abyss-canvas-tray-${owner.crypto.randomUUID()}`;
    this.#divider.setAttribute('aria-labelledby', this.#toggle.id);
    this.#toggle.onclick = () => {
      this.#setCollapsed(!this.#collapsed);
    };
    this.#strip = this.#tray.createDiv({ cls: 'abyss-canvas-strip' });
    this.#rail = this.#strip.createDiv({ cls: 'abyss-canvas-rail' });
    this.#listen();
    if (typeof owner.ResizeObserver === 'function') {
      this.#observer = new owner.ResizeObserver(() => {
        this.#queue();
      });
      this.#observer.observe(this.#stage);
    }
  }
  refreshLanguage(): void {
    this.#stage.setAttribute('aria-description', uiText('taskDependencies'));
    this.#stage.querySelector('.abyss-canvas-camera')?.remove();
    this.#cameraButtons();
  }
  #cameraButtons(): void {
    const camera = this.#stage.createDiv({ cls: 'abyss-canvas-camera' });
    for (const [name, icon, label] of [
      ['zoom', 'plus', uiText('zoomIn')],
      ['arrange', 'rotate-cw', uiText('rearrangeGraph')],
      ['fit', 'scan', uiText('fitGraph')],
      ['focus', 'scan-eye', uiText('focusOnNextTask')],
      ['out', 'minus', uiText('zoomOut')],
    ] as const) {
      const b = iconButton(camera, '', icon, label);
      b.dataset['camera'] = name;
      b.onclick = () => {
        this.#navigate(name);
      };
    }
  }
  get rows(): TaskListRows<T> {
    return this.#rows;
  }
  element(key: string): HTMLElement | undefined {
    return this.#mounted.get(key)?.mount.element;
  }
  *cards(): Iterable<readonly [string, HTMLElement]> {
    for (const [key, entry] of this.#mounted) yield [key, entry.mount.element];
  }
  mountedKeys(): readonly string[] {
    return [...this.#mounted.keys()];
  }
  refreshMeasurements(): void {
    this.#queue();
  }
  pin(key: string, invalidate: () => void = () => {}): () => void {
    const pins = this.#pins.get(key) ?? new Set();
    pins.add(invalidate);
    this.#pins.set(key, pins);
    return () => {
      pins.delete(invalidate);
      if (pins.size === 0) this.#pins.delete(key);
      this.#queue();
    };
  }
  observeNativeWrites(_observer: unknown, invalidate: () => void): () => void {
    return this.pin('', invalidate);
  }
  suspend(release = false): void {
    this.#suspended = true;
    this.#cancel();
    if (release) this.#clear();
  }
  resume(): void {
    this.#suspended = false;
    this.#paint();
  }
  destroy(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#flushCamera();
    this.#cancelDraft?.();
    this.#cancel();
    this.#touch.dispose();
    this.#draftEditor?.remove();
    this.#draftEditor = undefined;
    this.options.host.removeClass('is-creating');
    this.#menu?.hide();
    if (this.#clickTimer !== undefined) this.#owner.clearTimeout(this.#clickTimer);
    this.#observer?.disconnect();
    this.#abort.abort();
    if (this.#frame !== undefined) this.#owner.cancelAnimationFrame(this.#frame);
    for (const pins of this.#pins.values()) for (const invalid of pins) invalid();
    this.#pins.clear();
    this.#clear();
    this.#stage.remove();
    this.#tray.remove();
    this.options.host.removeClass('abyss-canvas', 'abyss-canvas-quiet', 'abyss-canvas-grid');
    delete this.options.host.dataset['descriptionLines'];
  }
  #clear(): void {
    for (const entry of this.#mounted.values()) {
      entry.mount.destroy();
      entry.box.remove();
    }
    this.#mounted.clear();
    this.#painted = '';
  }
  setModel(graph: CanvasGraph, settings: TaskCanvasSettings, compare?: NodeComparison): void {
    this.#cancel();
    this.#menu?.hide();
    this.#menu = undefined;
    // Keep the draft and its two preview links on the same snapshot until
    // the editor closes. The write still checks the original endpoints.
    if (this.#cancelDraft !== undefined || this.#draftEditor !== undefined) {
      this.#pendingModel = { graph, settings, compare };
      return;
    }
    this.#compare = compare;
    this.#graph = graph;
    this.#settings = settings;
    this.#trayRows = settings.unlinkedRows;
  }
  selectable<U>(rows: TaskListRows<U>): TaskListRows<U> {
    const graph = this.#pendingModel?.graph ?? this.#graph;
    const folded = new Set([...graph.children.values()].flat());
    const related = new Set(graph.edges.flat());
    const settings = this.#pendingModel?.settings ?? this.#settings;
    return indexedRows(
      Array.from(rows.slice(0, rows.rowCount)).filter(
        (row) =>
          !folded.has(row.key) &&
          ((!this.#collapsed && showInCanvasTray(settings, graph.nodes.get(row.key))) ||
            related.has(row.key) ||
            this.#isolated.has(row.key) ||
            graph.reveal === row.key ||
            graph.issues.has(row.key)),
      ),
    );
  }
  update(
    rows: TaskListRows<T>,
    _presentation: TaskListPresentation<T>,
    failure: 'report' | 'throw' = 'report',
  ): void {
    this.#rows = rows;
    this.#dirty = true;
    if (this.#busy || this.#pendingModel !== undefined) return;
    try {
      this.#rebuild();
    } catch (error) {
      if (failure === 'throw') throw error;
      this.options.reportFailure(error);
    }
  }
  #cleanKeys(nodes: CanvasGraph['nodes'], linked: Set<string>): void {
    for (const [key, pins] of this.#pins)
      if (key !== '' && !nodes.has(key)) {
        for (const invalid of pins) invalid();
        this.#pins.delete(key);
      }
    for (const key of this.#isolated)
      if (!nodes.has(key) || linked.has(key)) this.#isolated.delete(key);
  }
  #splitCards(): string[] {
    const { edges, nodes, issues, children } = this.#graph;
    const linked = new Set(edges.flat()),
      kids = new Set([...children.values()].flat());
    const keys: string[] = [];
    this.#unlinked = [];
    this.#cleanKeys(nodes, linked);
    for (const key of nodes.keys()) {
      if (kids.has(key)) continue;
      if (
        linked.has(key) ||
        issues.has(key) ||
        this.#isolated.has(key) ||
        this.#graph.reveal === key
      )
        keys.push(key);
      else if (showInCanvasTray(this.#settings, nodes.get(key))) this.#unlinked.push(key);
    }
    return keys;
  }
  #rebuild(arrange = false): void {
    this.#layout(this.#splitCards(), arrange);
    this.#search?.update(this.#graph.nodes, this.#slots.keys(), this.#unlinked);
    const host = this.options.host;
    host.toggleClass('abyss-canvas-quiet', !this.#settings.showMetadata);
    host.toggleClass('abyss-canvas-grid', this.#settings.showGrid);
    host.dataset['descriptionLines'] = String(this.#settings.descriptionLines);
    // A single pitch across the graph keeps title edits out of the layout.
    // Budget four title lines and the same description/metadata rows on every card.
    this.#height =
      (this.#settings.showMetadata ? 148 : 128) +
      { 0: 0, 1: 0, 2: 18, full: 42 }[this.#settings.descriptionLines];
    this.#syncTray();
    this.#painted = '';
    this.#paint(true);
    this.#selectCreated();
  }
  #layout(keys: string[], arrange: boolean): void {
    const { edges } = this.#graph;
    const order = this.#fieldOrder();
    if (order !== undefined) this.#unlinked.sort(order);
    // Row hints are local to one graph. A new dependency must get the same
    // packing as a fresh mount, even if a dragged tail occupied many rows.
    const keep = !arrange && this.#sameGraph(keys, edges);
    this.#slots = keep
      ? canvasLayout(keys, edges, this.#slots, { preferred: this.#preferredRows(), order })
      : canvasLayout(keys, edges, new Map(), { order });
    this.#layoutEdges = edges;
    this.#pendingMove = undefined;
  }
  #sameGraph(keys: string[], edges: readonly CanvasEdge[]): boolean {
    if (keys.length !== this.#slots.size || edges.length !== this.#layoutEdges.length) return false;
    return (
      keys.every((key) => this.#slots.has(key)) &&
      edges.every(([a, b], i) => {
        const previous = this.#layoutEdges[i];
        return previous?.[0] === a && previous[1] === b;
      })
    );
  }
  #fieldOrder(): ((a: string, b: string) => number) | undefined {
    const compare = this.#compare;
    if (compare === undefined) return;
    const { nodes } = this.#graph;
    return (a, b) => {
      const left = nodes.get(a),
        right = nodes.get(b);
      return left === undefined || right === undefined ? 0 : compare(left, right);
    };
  }
  #selectCreated(): void {
    if (this.#selectAfter === undefined) return;
    const { key, target, maySelect, onCreated } = this.#selectAfter;
    this.#selectAfter = undefined;
    const task = this.#graph.nodes.get(key) ?? this.actions.resolve?.(target);
    if (task !== undefined && sameTaskNodeRef(task.target, target) && maySelect?.() !== false) {
      this.actions.select(task);
      onCreated?.();
    }
  }
  #setCollapsed(collapsed: boolean): void {
    if (this.#collapsed === collapsed) return;
    this.#collapsed = collapsed;
    if (this.actions.refresh !== undefined) this.actions.refresh();
    else {
      this.#syncTray();
      this.#paint();
    }
  }
  #syncTray(): void {
    this.#tray.hidden = this.#unlinked.length === 0;
    this.#divider.hidden = this.#collapsed || this.#unlinked.length < 2;
    this.#divider.setAttribute('aria-valuenow', String(this.#trayRows));
    this.#divider.setAttribute(
      'aria-valuetext',
      this.#trayRows === 1 ? uiText('oneRow') : uiText('twoRows'),
    );
    this.#strip.hidden = this.#collapsed;
    this.#toggle.empty();
    setIcon(this.#toggle, this.#collapsed ? 'chevron-right' : 'chevron-down');
    this.#toggle.createSpan({
      text: uiText('unlinkedTasksValue', { value: String(this.#unlinked.length) }),
    });
    this.#toggle.setAttribute('aria-expanded', String(!this.#collapsed));
    this.#rail.setCssProps({
      width: px(Math.ceil(this.#unlinked.length / this.#trayRows) * (WIDTH + 8)),
    });
  }
  #resizeTray(rows: 1 | 2): void {
    if (this.#trayRows === rows || this.#disposed) return;
    const first = Math.floor(this.#strip.scrollLeft / (WIDTH + 8)) * this.#trayRows;
    this.#trayRows = rows;
    this.#syncTray();
    for (const [key, entry] of this.#mounted)
      if (entry.tray) this.#positionTray(entry.box, this.#unlinked.indexOf(key));
    this.#strip.scrollLeft = Math.floor(first / rows) * (WIDTH + 8);
    this.#paint();
  }
  #positionTray(box: HTMLElement, index: number): void {
    box.setCssProps({ 'grid-row': String((index % this.#trayRows) + 1) });
    place(box, Math.floor(index / this.#trayRows) * (WIDTH + 8), 0);
  }
  get #step(): number {
    return this.#height + GAP;
  }
  #center(key: string, scale = this.#camera.scale): void {
    const p = this.#slots.get(key);
    if (p === undefined) return;
    this.#camera = {
      scale,
      x: this.#stage.clientWidth / 2 - (p.col * STEP + WIDTH / 2) * scale,
      y: this.#stage.clientHeight / 2 - (p.row * this.#step + this.#height / 2) * scale,
    };
  }
  #bounds(): WindowBounds {
    let left = Infinity,
      top = Infinity,
      right = -Infinity,
      bottom = -Infinity;
    for (const { row, col } of this.#slots.values()) {
      left = Math.min(left, col * STEP);
      top = Math.min(top, row * this.#step);
      right = Math.max(right, col * STEP + WIDTH);
      bottom = Math.max(bottom, row * this.#step + this.#height);
    }
    return { left, top, right, bottom };
  }
  #fit(open = false): void {
    if (this.#slots.size === 0) return;
    const { left, top, right, bottom } = this.#bounds();
    const readingScale = Platform.isMobile ? 0.9 : 0.68;
    const w = this.#stage.clientWidth,
      h = this.#stage.clientHeight;
    const scale = bound(
      Math.min((w - 94) / (right - left), (h - 74) / (bottom - top)),
      open ? readingScale : CANVAS_MIN_SCALE,
      open ? 1 : 1.15,
    );
    this.#camera = {
      scale,
      x: Math.max(42, (w - (right - left) * scale) / 2) - left * scale,
      y: Math.max(26, (h - (bottom - top) * scale) / 2) - top * scale,
    };
  }
  #zoom(scale: number, x = this.#stage.clientWidth / 2, y = this.#stage.clientHeight / 2): void {
    const c = this.#camera,
      z = bound(scale, Math.min(0.04, c.scale), CANVAS_MAX_SCALE);
    this.#camera = { x: x - ((x - c.x) * z) / c.scale, y: y - ((y - c.y) * z) / c.scale, scale: z };
  }
  #navigate(action: string): void {
    if (this.#gesture !== undefined || this.#touch.pinching) return;
    if (action === 'arrange') {
      if (!this.#busy && this.#cancelDraft === undefined && !this.#disposed) this.#rebuild(true);
      return;
    }
    if (action === 'fit') this.#fit();
    else if (action === 'focus') this.#focusNext();
    else {
      const factor = action === 'zoom' ? 1.2 : 1 / 1.2;
      this.#zoom(this.#camera.scale * factor);
    }
    this.#paint();
    this.#rememberCamera();
  }
  #focusNext(): void {
    const key = canvasFocus(
      this.#slots,
      (k) => !taskFinished(this.#graph.nodes.get(k)),
      (k) => this.#graph.blocked.has(k),
    );
    if (key === undefined) {
      new Notice(uiText('noUnfinishedTasksOnTheCanvas'));
      return;
    }
    this.#focused = key;
    this.#center(key, 1);
  }
  reveal(key: string): HTMLElement | undefined {
    const previous = this.#camera;
    const element = this.revealSearchResult(key);
    if (previous !== this.#camera) this.#rememberCamera();
    return element;
  }
  revealSearchResult(key: string): HTMLElement | undefined {
    const p = this.#slots.get(key);
    if (p !== undefined) {
      const { x, y, scale } = this.#camera,
        dx = x + p.col * STEP * scale,
        dy = y + p.row * this.#step * scale;
      if (scale < DETAIL_SCALE) this.#center(key, 1);
      else if (
        dx < 0 ||
        dy < 0 ||
        dx + WIDTH * scale > this.#stage.clientWidth ||
        dy + this.#height * scale > this.#stage.clientHeight
      )
        this.#center(key);
    } else {
      const i = this.#unlinked.indexOf(key);
      if (i < 0) return;
      this.#setCollapsed(false);
      this.#strip.scrollLeft = Math.floor(i / this.#trayRows) * (WIDTH + 8);
    }
    this.#paint();
    return this.element(key);
  }
  #queue(): void {
    if (this.#disposed || this.#suspended || this.#frame !== undefined) return;
    this.#frame = this.#owner.requestAnimationFrame(() => {
      this.#frame = undefined;
      try {
        this.#paint();
      } catch (error) {
        this.options.reportFailure(error);
      }
    });
  }
  #visible(w: number, h: number): Set<string> {
    const { x, y, scale: z } = this.#camera;
    this.#plane.setCssProps({
      transform: `translate(${px(x)},${px(y)}) scale(${z})`,
    });
    const origin = `${px(x - ((STEP - WIDTH) * z) / 2)} ${px(y - (GAP * z) / 2)}`;
    const cell = `${px(STEP * z)} ${px(this.#step * z)}`;
    this.#stage.setCssProps({
      'background-position': `${origin},${origin},${px(x)} ${px(y)}`,
      'background-size': `${cell},${cell},${px(Math.max(6, 16 * z))} ${px(Math.max(6, 16 * z))}`,
    });
    if (z < DETAIL_SCALE) return new Set();
    return this.#geometry.cards({
      left: Math.ceil(((-90 - x) / z - WIDTH) / STEP),
      right: Math.floor((w + 90 - x) / z / STEP),
      top: Math.ceil(((-90 - y) / z - this.#height) / this.#step),
      bottom: Math.floor((h + 90 - y) / z / this.#step),
    });
  }
  // Below reading scale the graph needs a constant number of SVG paths, even
  // when fitting a collection with thousands of cards. Click to return to detail.
  #overview(): void {
    if (this.#painted === 'overview') return;
    this.#painted = 'overview';
    this.#drawn.clear();
    this.#controls.empty();
    this.#lines.replaceChildren();
    this.#overviewLinks();
    this.#overviewCards();
  }
  #overviewLinks(): void {
    const ready: string[] = [],
      blocked: string[] = [];
    for (const link of this.#geometry.connectors) {
      const route = connectorRoute(link, this.#height);
      (link.blocked ? blocked : ready).push(route.d);
    }
    if (ready.length > 0)
      svgPath(this.#lines, ready.join(' '), 'abyss-canvas-overview-links is-ready');
    if (blocked.length > 0)
      svgPath(this.#lines, blocked.join(' '), 'abyss-canvas-overview-links is-blocked');
  }
  #overviewCards(): void {
    const cards = new Map<string, string[]>();
    for (const [key, p] of this.#slots) {
      const style = this.#miniStyle(key);
      const group = cards.get(style) ?? [];
      group.push(`M${p.col * STEP} ${p.row * this.#step}h${WIDTH}v${this.#height}h-${WIDTH}Z`);
      cards.set(style, group);
    }
    for (const [style, d] of cards)
      svgPath(this.#lines, d.join(' '), `abyss-canvas-overview ${style}`);
  }
  #miniStyle(key: string): string {
    if (this.#search?.matches(key) === true) return 'is-match';
    if (this.#isolated.has(key)) return 'is-orphan';
    if (taskFinished(this.#graph.nodes.get(key))) return 'is-done';
    return this.#graph.blocked.has(key) ? 'is-blocked' : '';
  }
  #highlightMatches(): void {
    const search = this.#search;
    if (search === undefined) return;
    for (const [key, entry] of this.#mounted) search.highlight(entry.box, key);
  }
  search(query: string): void {
    const search = this.#search;
    if (search === undefined) return;
    if (search.input.value !== query) search.input.value = query;
    search.update(this.#graph.nodes, this.#slots.keys(), this.#unlinked);
    this.#highlightMatches();
    if (this.#painted === 'overview') {
      for (const path of this.#lines.querySelectorAll('.abyss-canvas-overview')) path.remove();
      this.#overviewCards();
      this.#paint();
    }
  }
  #paint(update = false): void {
    if (this.#disposed || this.#suspended || this.#busy) return;
    // The tallest tray card sets the remaining height available to the graph.
    const w = Math.max(this.#stage.clientWidth, 1);
    const tray = new Set<string>();
    this.#visibleTray(tray, w);
    for (const key of tray) this.#show(key, update);
    const h = Math.max(this.#stage.clientHeight, 1);
    this.#openCamera(w, h);
    const visible = this.#visible(w, h);
    const overview = this.#camera.scale < DETAIL_SCALE;
    this.#stage.toggleClass('is-overview', overview);
    if (overview) {
      this.#overview();
      const stroke = Math.max(0, 2.4 / this.#camera.scale - this.#height);
      for (const path of this.#lines.querySelectorAll('.abyss-canvas-overview')) {
        path.setAttribute('stroke-width', String(stroke));
      }
    } else this.#detail(visible, w, h);
    this.#syncCards(visible, tray, update);
    if (this.#dirty || update) {
      this.#dirty = false;
      this.options.mountedChanged();
    }
  }
  #syncCards(visible: Set<string>, tray: ReadonlySet<string>, update: boolean): void {
    for (const key of tray) visible.add(key);
    this.#prune(visible);
    for (const key of visible) if (!tray.has(key)) this.#show(key, update);
  }
  #detail(visible: Set<string>, w: number, h: number): void {
    const { x, y, scale } = this.#camera;
    const view = {
      left: Math.floor(-x / (STEP * scale)),
      top: Math.floor(-y / (this.#step * scale)),
      right: Math.ceil((w - x) / (STEP * scale)),
      bottom: Math.ceil((h - y) / (this.#step * scale)),
    };
    const geometry = JSON.stringify([view, ...visible]);
    if (geometry !== this.#painted) {
      if (this.#painted === '' || this.#painted === 'overview') {
        this.#drawn.clear();
        this.#controls.empty();
        this.#lines.replaceChildren();
      }
      this.#painted = geometry;
      this.#draw(visible, view);
    }
  }
  #flushCamera(): void {
    if (this.#cameraTimer !== undefined) this.#owner.clearTimeout(this.#cameraTimer);
    this.#cameraTimer = undefined;
    const pending = this.#pendingViewport;
    this.#pendingViewport = undefined;
    if (pending !== undefined) this.actions.camera?.save(pending);
  }
  #rememberCamera(): void {
    if (this.#initial || this.actions.camera === undefined || this.#slots.size === 0) return;
    const { x, y, scale } = this.#camera;
    this.#pendingViewport = {
      centerX: (this.#stage.clientWidth / 2 - x) / scale,
      centerY: (this.#stage.clientHeight / 2 - y) / scale,
      scale,
    };
    if (this.#cameraTimer !== undefined) this.#owner.clearTimeout(this.#cameraTimer);
    this.#cameraTimer = this.#owner.setTimeout(() => {
      this.#flushCamera();
    }, 250);
  }
  #restoreCamera({ centerX, centerY, scale }: CanvasViewport): boolean {
    const w = this.#stage.clientWidth,
      h = this.#stage.clientHeight;
    const x = w / 2 - centerX * scale,
      y = h / 2 - centerY * scale;
    for (const { col, row } of this.#slots.values()) {
      const dx = x + col * STEP * scale,
        dy = y + row * this.#step * scale;
      if (dx + WIDTH * scale <= 0 || dy + this.#height * scale <= 0 || dx >= w || dy >= h) continue;
      this.#camera = { x, y, scale };
      return true;
    }
    return false;
  }
  #resizeMobile(width: number, height: number): void {
    // Rotation moves the tray to the side. Height changes alone can come
    // from mounting taller tray cards and should leave the graph still.
    const previous = this.#stageSize;
    if (previous !== undefined && previous.width !== width) {
      this.#camera.x += (width - previous.width) / 2;
      this.#camera.y += (height - previous.height) / 2;
    }
    if (previous?.width !== width || previous.height !== height)
      this.#stageSize = { width, height };
  }
  #openCamera(width: number, height: number): void {
    if (Math.min(width, height) <= 1 || this.#slots.size === 0) return;
    if (Platform.isMobile) this.#resizeMobile(width, height);
    if (!this.#initial) return;
    this.#initial = false;
    const { viewport, lastTask } = this.actions.camera ?? {};
    if (viewport !== undefined && this.#restoreCamera(viewport)) return;
    if (lastTask !== undefined && this.#slots.has(lastTask)) {
      this.#center(lastTask, 1);
      this.#rememberCamera();
    } else this.#fit(true);
  }
  #visibleTray(visible: Set<string>, w: number): void {
    if (this.#tray.hidden !== false || this.#collapsed) return;
    const step = WIDTH + 8,
      start = Math.max(0, Math.floor(this.#strip.scrollLeft / step) - 1);
    for (const key of this.#unlinked.slice(
      start * this.#trayRows,
      (start + Math.ceil(Math.max(this.#strip.clientWidth, w) / step) + 3) * this.#trayRows,
    ))
      visible.add(key);
  }
  #prune(visible: Set<string>): void {
    for (const [key, entry] of this.#mounted) {
      if (this.#gesture?.block.has(key) === true) continue;
      if (
        !visible.has(key) &&
        (this.#pins.has(key) || entry.box.contains(this.#owner.document.activeElement)) &&
        this.#rows.task(key) !== undefined
      )
        visible.add(key);
      if (!visible.has(key)) {
        entry.mount.destroy();
        entry.box.remove();
        this.#mounted.delete(key);
      }
    }
  }
  #show(key: string, update: boolean): void {
    const slot = this.#slots.get(key),
      tray = slot === undefined;
    const row = this.#rows.rowAt(this.#rows.rowIndexOf(key));
    if (row?.kind !== 'task') return;
    let entry = this.#mounted.get(key);
    const parent = tray ? this.#rail : this.#plane;
    const created = entry === undefined;
    if (entry === undefined) {
      const box = parent.createDiv({ cls: 'abyss-canvas-node', attr: { 'data-key': key } });
      entry = { box, mount: this.options.mount(box, row), tray };
      this.#mounted.set(key, entry);
      this.#dirty = true;
    } else if (update) {
      entry.mount.update(row);
    }
    const { box } = entry;
    box.toggleClass('is-focused', key === this.#focused);
    if (!created && !update) return;
    this.#search?.highlight(box, key);
    if (tray !== entry.tray) {
      parent.append(box);
      entry.tray = tray;
    }
    this.#decorate(entry, key, slot);
  }
  #decorate({ box, mount }: Mounted<T>, key: string, slot: CanvasSlot | undefined): void {
    mount.element.setCssProps({
      'max-height': slot === undefined ? '' : px(this.#height),
    });
    const orphan = this.#isolated.has(key);
    const hasWarning = orphan || this.#graph.issues.has(key);
    box.toggleClass('is-orphan', orphan);
    box.toggleClass('has-warning', hasWarning);
    box.toggleClass(
      'has-description',
      this.#settings.descriptionLines !== 0 &&
        Boolean(this.#graph.nodes.get(key)?.node.description),
    );
    box.setCssProps({ width: px(WIDTH) });
    if (slot === undefined) this.#positionTray(box, this.#unlinked.indexOf(key));
    else {
      box.setCssProps({ 'grid-row': '' });
      place(box, slot.col * STEP, slot.row * this.#step + this.#height / 2);
    }
    box.querySelector('.abyss-canvas-extra')?.remove();
    if (slot === undefined) return;
    const extra = box.createDiv({ cls: 'abyss-canvas-extra' });
    if (hasWarning) {
      const warning = extra.createSpan({
        cls: 'abyss-canvas-warning',
        attr: {
          'aria-label': orphan
            ? uiText('noLinksTemporaryPosition')
            : uiText('unresolvedOrFilteredDependency'),
        },
      });
      setIcon(warning, 'alert-triangle');
    }
    this.#ports(extra, key);
  }
  #ports(extra: HTMLElement, key: string): void {
    if (this.#graph.outside?.has(key) === true)
      setIcon(
        extra.createSpan({
          cls: 'abyss-canvas-outside',
          attr: { 'aria-label': uiText('prerequisiteOutsideTheCurrentFilter') },
        }),
        'filter-x',
      );
    const remove = iconButton(extra, 'abyss-canvas-remove', 'x', uiText('removeFromCanvas'));
    remove.onclick = () => {
      this.#perform(key, { site: { kind: 'shelf' } }, false);
    };
    this.#pinsForCard(extra);
  }
  #pinsForCard(extra: HTMLElement): void {
    for (const end of ['in', 'out'] as const) {
      const pin = iconButton(
        extra,
        'abyss-canvas-pin',
        'circle',
        end === 'in' ? uiText('blockedBy') : uiText('blocks'),
      );
      pin.dataset['pin'] = end;
    }
  }
  #plus(site: CanvasSite, x: number, y: number, cls = ''): HTMLButtonElement {
    const b = iconButton(this.#controls, `abyss-canvas-add ${cls}`, 'plus', uiText('addTask'));
    place(b, x, y);
    this.#sites.set(b, site);
    b.onclick = () => {
      this.#newTask(site);
    };
    return b;
  }
  #draw(visible: Set<string>, view: WindowBounds): void {
    const geometry = this.#geometry;
    const links = geometry.links(view);
    this.#pruneDrawing(visible, links);
    for (const link of links)
      if (!this.#drawn.has(link)) this.#drawn.set(link, this.#drawLink(link));
    this.#drawButtons(visible, geometry);
  }
  #pruneDrawing(visible: Set<string>, links: Set<Connector>): void {
    for (const [key, nodes] of this.#drawn) {
      if (typeof key === 'string' ? visible.has(key) : links.has(key)) continue;
      for (const node of nodes) node.remove();
      this.#drawn.delete(key);
    }
  }
  #drawButtons(visible: Set<string>, geometry: CanvasGeometry): void {
    for (const key of visible) {
      if (this.#drawn.has(key)) continue;
      const p = this.#slots.get(key);
      if (p === undefined) continue;
      const x = p.col * STEP,
        y = p.row * this.#step;
      const buttons = [
        this.#plus({ kind: 'parallel', key }, x + WIDTH / 2, y + this.#height + GAP / 2),
      ];
      if (!geometry.before.has(key))
        buttons.push(this.#plus({ kind: 'before', key }, x - 26, y + this.#height / 2));
      if (!geometry.after.has(key))
        buttons.push(this.#plus({ kind: 'after', key }, x + WIDTH + 26, y + this.#height / 2));
      this.#drawn.set(key, buttons);
    }
  }
  #drawLink(link: Connector): Element[] {
    const [a, b] = link.edge;
    const { d, arrow, cx, cy } = connectorRoute(link, this.#height);
    const nodes: Element[] = [];
    if (link.bridge) nodes.push(svgPath(this.#lines, d, 'abyss-canvas-bridge'));
    const path = svgPath(this.#lines, `${d} ${arrow}`, link.blocked ? 'is-blocked' : 'is-ready');
    const hit = svgPath(this.#lines, d, 'abyss-canvas-hit');
    const site: CanvasSite = { kind: 'edge', a, b };
    this.#sites.set(hit, site);
    hit.onmouseenter = () => {
      path.addClass('is-hot');
    };
    hit.onmouseleave = () => {
      path.removeClass('is-hot');
    };
    hit.onclick = (e) => {
      this.#edgeMenu(e, a, b);
    };
    hit.oncontextmenu = hit.onclick;
    const add = this.#plus(site, cx, cy, 'abyss-canvas-edge-add');
    this.#edgeButtons.set(hit, add);
    nodes.push(path, hit, add);
    return nodes;
  }
  #edgeMenu(e: MouseEvent, a: string, b: string): void {
    e.preventDefault();
    e.stopPropagation();
    const graph = this.#graph;
    const menu = new Menu();
    this.#menu = menu;
    menu.addItem((item) =>
      item
        .setTitle(uiText('removeDependency'))
        .setIcon('unlink')
        .onClick(() => {
          if (this.#graph === graph) this.#perform(a, { site: { kind: 'cut', a, b } }, false);
        }),
    );
    menu.showAtMouseEvent(e);
  }
  #scrollCard(e: WheelEvent): boolean {
    if (e.ctrlKey || e.metaKey || !isRealmHTMLElement(e.target)) return false;
    const region = e.target.closest<HTMLElement>('.abyss-task-desc, .abyss-task-meta-right');
    if (
      region !== null &&
      region.scrollHeight > region.clientHeight &&
      (region.hasClass('abyss-task-meta-right') || this.#settings.descriptionLines === 'full')
    )
      return true;
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return false;
    const card = e.target.closest<HTMLElement>('.abyss-task-card');
    return (
      card !== null &&
      scrollableText(e.target.closest('.abyss-task-title-row'), card, e.deltaY) !== undefined
    );
  }
  #listen(): void {
    const { signal } = this.#abort,
      host = this.options.host;
    host.addEventListener(
      'pointerover',
      (e) => {
        if (e.pointerType === 'touch' || e.buttons !== 0 || !isRealmHTMLElement(e.target)) return;
        const title = e.target.closest<HTMLElement>('.abyss-task-title');
        const row = title?.closest<HTMLElement>('.abyss-task-title-row');
        if (title === null || row == null) return;
        writeTooltip(title, row.scrollHeight > row.clientHeight + 1 ? title.textContent : '');
      },
      { signal },
    );
    this.#strip.addEventListener(
      'scroll',
      () => {
        this.#queue();
      },
      { signal },
    );
    this.#stage.addEventListener(
      'wheel',
      (e) => {
        if (this.#disposed || this.#gesture !== undefined || this.#busy) return;
        if (this.#scrollCard(e)) return;
        e.preventDefault();
        const r = this.#stage.getBoundingClientRect();
        if (e.ctrlKey || e.metaKey)
          this.#zoom(
            this.#camera.scale * Math.exp(-e.deltaY * 0.01),
            e.clientX - r.left,
            e.clientY - r.top,
          );
        else {
          this.#camera.x -= e.deltaX;
          this.#camera.y -= e.deltaY;
        }
        this.#rememberCamera();
        this.#queue();
      },
      { signal, passive: false },
    );
    host.addEventListener(
      'click',
      (e) => {
        if (this.#ignoreClick) {
          e.preventDefault();
          e.stopImmediatePropagation();
          this.#ignoreClick = false;
        }
      },
      { signal, capture: true },
    );
    host.addEventListener(
      'contextmenu',
      (e) => {
        if (e.target instanceof this.#owner.Element) {
          const site = this.#sites.get(e.target.closest('button') ?? e.target);
          if (site?.kind === 'edge') this.#edgeMenu(e, site.a, site.b);
        }
      },
      { signal },
    );
    this.#listenPointers(host, signal);
    this.#listenInspector(host, signal);
  }
  #clearTarget(): void {
    this.#target?.removeClass('is-target', 'is-inside', 'is-before', 'is-after');
    this.#target = undefined;
  }
  #inspectorChild(): string | undefined {
    const task = this.actions.draggedChild?.();
    if (task === undefined) return;
    const key = canvasKey(task);
    const current = this.#graph.nodes.get(key);
    return current !== undefined && sameTaskNodeRef(current.target, task.target) ? key : undefined;
  }
  #listenInspector(host: HTMLElement, signal: AbortSignal): void {
    const clear = (): void => {
      if (this.#gesture === undefined) this.#clearTarget();
    };
    const transfer = (e: DragEvent): void => {
      if (this.#busy || this.#gesture !== undefined || this.#cancelDraft !== undefined) return;
      const key = this.#inspectorChild();
      if (key === undefined) return;
      clear();
      const drop = this.#locate(e, { key, block: new Set([key]), shift: false });
      if (drop === undefined) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer !== null) e.dataTransfer.dropEffect = 'move';
      if (e.type === 'drop') {
        clear();
        this.#perform(key, drop, false);
      }
    };
    host.addEventListener('dragover', transfer, { signal, capture: true });
    host.addEventListener('drop', transfer, { signal, capture: true });
    host.addEventListener(
      'dragleave',
      (e) => {
        if (!(e.relatedTarget instanceof this.#owner.Node) || !host.contains(e.relatedTarget))
          clear();
      },
      { signal },
    );
    host.ownerDocument.addEventListener('dragend', clear, { signal, capture: true });
  }
  #listenPointers(host: HTMLElement, signal: AbortSignal): void {
    const doc = host.ownerDocument;
    doc.addEventListener(
      'pointerdown',
      (e) => {
        if (e.composedPath().includes(host)) this.#down(e);
        else if (e.pointerType === 'touch' && this.#gesture?.finger !== undefined) this.#cancel();
      },
      { signal, capture: true },
    );
    doc.addEventListener(
      'pointermove',
      (e) => {
        this.#move(e);
      },
      { signal, capture: true },
    );
    doc.addEventListener(
      'pointerup',
      (e) => {
        this.#up(e);
      },
      { signal, capture: true },
    );
    doc.addEventListener(
      'pointercancel',
      () => {
        this.#cancel();
      },
      { signal },
    );
    this.#owner.addEventListener(
      'blur',
      () => {
        this.#cancel();
      },
      { signal },
    );
    doc.addEventListener(
      'keydown',
      (e) => {
        this.#keydown(e);
      },
      { signal, capture: true },
    );
  }
  #keydown(e: KeyboardEvent): void {
    const host = this.options.host;
    if (e.key === 'Escape' && this.#gesture !== undefined) {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.#cancel();
      return;
    }
    if (
      !isRealmHTMLElement(e.target) ||
      !host.contains(e.target) ||
      e.target.closest('input,textarea,[contenteditable=true]') !== null
    )
      return;
    this.#shortcut(e, e.target);
  }
  #shortcut(e: KeyboardEvent, target: HTMLElement): void {
    if ((e.metaKey || e.ctrlKey) && e.code === 'KeyZ') {
      if ((e.shiftKey ? this.#redo.length : this.#undo.length) > 0) {
        e.preventDefault();
        e.stopImmediatePropagation();
        this.#restore(e.shiftKey);
      }
    } else if (['Delete', 'Backspace'].includes(e.key)) {
      const key = target.closest<HTMLElement>('.abyss-canvas-node')?.dataset['key'];
      if (key !== undefined && this.#slots.has(key)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        this.#perform(key, { site: { kind: 'shelf' } }, false);
      }
    }
  }
  #additionalTouch(e: PointerEvent): boolean {
    if (this.#touch.pinching) return true;
    const first = this.#gesture?.finger;
    if (first === undefined || e.pointerType !== 'touch' || first.pointerId === e.pointerId)
      return false;
    this.#cancel();
    this.#touch.pinch(first, e);
    return true;
  }
  #down(e: PointerEvent): void {
    if (
      this.#additionalTouch(e) ||
      this.#gesture !== undefined ||
      e.button !== 0 ||
      ((this.#busy || this.#cancelDraft !== undefined) &&
        e.target !== this.#stage &&
        e.target !== this.#plane) ||
      !(e.target instanceof this.#owner.Element)
    )
      return;
    this.#start(e, e.target);
  }
  #start(e: PointerEvent, target: Element): void {
    const button = target.closest<HTMLElement>('[data-pin]'),
      pin = button?.dataset['pin'];
    if (button !== null) {
      e.preventDefault();
      e.stopPropagation();
      if (e.isTrusted) button.setPointerCapture(e.pointerId);
    }
    if (
      button === null &&
      target.closest(
        'button,a,input,textarea,.abyss-status-marker,[contenteditable=true],.abyss-canvas-hit',
      ) !== null
    ) {
      if (e.pointerType === 'touch' && this.#stage.contains(target))
        this.#arm(e, this.#stage, undefined, true);
      return;
    }
    this.#arm(e, target, pin);
  }
  #clearFocus(key: string | undefined): void {
    if (key !== this.#focused && this.#focused !== undefined) {
      this.#mounted.get(this.#focused)?.box.removeClass('is-focused');
      this.#focused = undefined;
    }
  }
  #arm(e: PointerEvent, target: Element, pin: string | undefined, control = false): void {
    const key = target.closest<HTMLElement>('.abyss-canvas-node')?.dataset['key'];
    if (key === undefined && !this.#stage.contains(target)) return;

    const gesture: Gesture = {
      x: e.clientX,
      y: e.clientY,
      pointer: e.pointerId,
      camera: { ...this.#camera },
      ...(key !== undefined ? { key } : {}),
      ...(pin === 'in' || pin === 'out' ? { pin } : {}),
      shift: e.shiftKey,
      live: false,
      dragged: false,
      block: new Set(),
      ...(e.pointerType === 'touch' ? { finger: e, control } : {}),
    };
    this.#gesture = gesture;
    this.#pressCard(e, gesture);
  }
  #pressCard(e: PointerEvent, gesture: Gesture): void {
    if (gesture.key === undefined || gesture.pin !== undefined) return;
    if (gesture.finger === undefined) {
      this.#clearFocus(gesture.key);
      return;
    }
    this.#touch.arm(e, () => {
      if (this.#gesture !== gesture || gesture.live) return;
      this.#begin(e, gesture);
      this.#preview(e, gesture);
    });
  }
  #beginLink(d: Gesture): void {
    if (d.key === undefined || d.pin === undefined) return;
    const source = this.#mounted.get(d.key);
    if (source === undefined) return;
    d.wire = new CanvasLinkPreview(this.options.host, source.box, d.pin);
    d.block.add(d.key);
    d.shift = false;
  }
  #begin(e: PointerEvent, d: Gesture): void {
    d.live = true;
    if (d.pin !== undefined) {
      this.#beginLink(d);
      return;
    }
    this.#stage.focus({ preventScroll: true });
    this.#stage.addClass('is-moving');
    if (d.key !== undefined) {
      d.shift = (d.shift || e.shiftKey) && this.#slots.has(d.key);
      d.block = d.shift ? canvasTail(this.#graph.edges, d.key) : new Set([d.key]);
      for (const key of d.block) this.#mounted.get(key)?.box.addClass('is-moving');
      const label = this.#title(d.key);
      d.preview = this.options.host.createDiv({
        cls: 'abyss-canvas-ghost',
        text: d.block.size > 1 ? `${label} +${String(d.block.size - 1)}` : label,
      });
    }
  }
  #title(key: string): string {
    return this.#graph.nodes.get(key)?.node.title ?? '';
  }
  #pinch(e: PointerEvent): void {
    const delta = this.#touch.move(e);
    if (delta === undefined) return;
    e.preventDefault();
    const rect = this.#stage.getBoundingClientRect();
    this.#zoom(this.#camera.scale * delta.factor, delta.x - rect.left, delta.y - rect.top);
    this.#camera.x += delta.dx;
    this.#camera.y += delta.dy;
    this.#queue();
  }
  #swipe(d: Gesture): boolean {
    if (d.finger === undefined) return true;
    if (d.key !== undefined && !this.#slots.has(d.key) && d.pin === undefined) {
      this.#cancel();
      return false;
    }
    this.#touch.claim();
    if (d.pin === undefined) {
      this.#startScroll(d, d.finger);
      delete d.key;
    }
    return true;
  }
  #startScroll(d: Gesture, e: PointerEvent): void {
    const dy = d.y - e.clientY;
    if (d.key === undefined || Math.abs(dy) <= Math.abs(d.x - e.clientX)) return;
    const card = this.#mounted.get(d.key)?.mount.element;
    if (card === undefined) return;
    const region = scrollableText(card.querySelector('.abyss-task-title-row'), card, dy);
    if (region !== undefined) d.scroll = { region, top: region.scrollTop };
  }
  #advance(e: PointerEvent, d: Gesture): boolean {
    if (d.finger !== undefined) d.finger = e;
    if (d.dragged) return true;
    const distance = Math.hypot(e.clientX - d.x, e.clientY - d.y);
    if (distance < (d.finger === undefined ? 5 : 8)) return false;
    d.dragged = true;
    if (d.live) return true;
    if (!this.#swipe(d)) return false;
    this.#begin(e, d);
    return true;
  }
  #move(e: PointerEvent): void {
    if (this.#touch.pinching) {
      this.#pinch(e);
      return;
    }
    const d = this.#gesture;
    if (e.pointerId !== d?.pointer || !this.#advance(e, d)) return;
    const dx = e.clientX - d.x,
      dy = e.clientY - d.y;
    e.preventDefault();
    if (d.scroll !== undefined) {
      d.scroll.region.scrollTop = d.scroll.top - dy / d.camera.scale;
      return;
    }
    if (d.key === undefined) {
      this.#camera = { ...d.camera, x: d.camera.x + dx, y: d.camera.y + dy };
      this.#queue();
      return;
    }
    this.#aim(e, d);
    if (d.finger !== undefined && this.#slots.size > 0) {
      const rect = this.#stage.getBoundingClientRect();
      this.#touch.follow(e, rect, (x, y) => this.#panDrag(d, rect, x, y));
    }
  }
  #panDrag(d: Gesture, rect: DOMRect, dx: number, dy: number): boolean {
    if (this.#gesture !== d || d.finger === undefined) return false;
    const { scale, x, y } = this.#camera;
    const bounds = (d.bounds ??= this.#bounds());
    const horizontal = dragStep(dx, x + bounds.left * scale, x + bounds.right * scale, rect.width);
    const vertical = dragStep(dy, y + bounds.top * scale, y + bounds.bottom * scale, rect.height);
    if (horizontal === 0 && vertical === 0) return false;
    this.#camera = { scale, x: x + horizontal, y: y + vertical };
    this.#paint();
    this.#aim(d.finger, d);
    return true;
  }
  #aim(e: PointerEvent, d: Gesture): void {
    this.#clearTarget();
    d.target = this.#locate(e, d);
    d.wire?.move(e, this.#target);
    this.#preview(e, d);
  }
  #preview(e: PointerEvent, d: Gesture): void {
    if (d.preview !== undefined) {
      const r = this.options.host.getBoundingClientRect();
      place(
        d.preview,
        bound(e.clientX - r.left - 80, 4, Math.max(4, r.width - 190)),
        Math.max(4, e.clientY - r.top - (d.finger === undefined ? 48 : 68)),
      );
      d.preview.toggleClass('is-invalid', d.dragged && d.target === undefined);
      d.preview.toggleClass('is-orphan', d.target?.site.kind === 'free' && d.block.size === 1);
    }
  }
  #mark(d: DragSource, node: Element | null, drop: Drop, cls?: string): Drop | undefined {
    if (!this.#accepts(d, drop.site)) return;

    if (isRealmHTMLElement(node)) {
      node.addClass('is-target');
      if (cls !== undefined) node.addClass(cls);
      this.#target = node;
    }
    return drop;
  }
  #accepts(d: DragSource, site: CanvasSite): boolean {
    if ('key' in site && d.block.has(site.key)) return site.kind === 'parallel' && !d.shift;
    if (site.kind === 'edge') return !d.block.has(site.a) && !d.block.has(site.b);
    return d.block.size === 1 || !['kid', 'shelf'].includes(site.kind);
  }
  #onCard(e: MouseEvent, d: DragSource, box: HTMLElement, key: string): Drop | undefined {
    if (d.block.has(key) || d.key === undefined) return;
    if (d.pin !== undefined) {
      const site: CanvasSite =
        d.pin === 'in' ? { kind: 'link', a: key, b: d.key } : { kind: 'link', a: d.key, b: key };
      if (canvasMove(this.#graph.edges, d.key, site, false) === null) return;
      return this.#mark(d, box, { site });
    }
    const rect = box.getBoundingClientRect(),
      ratio = (e.clientX - rect.left) / rect.width;
    if (ratio > 0.28 && ratio < 0.68 && !d.shift)
      return this.#mark(d, box, { site: { kind: 'kid' }, parent: key }, 'is-inside');
    return this.#mark(
      d,
      box,
      { site: side(this.#graph.edges, key, ratio <= 0.28) },
      ratio <= 0.28 ? 'is-before' : 'is-after',
    );
  }
  #locate(e: MouseEvent, d: DragSource): Drop | undefined {
    const el = this.#owner.document.elementFromPoint(e.clientX, e.clientY);
    if (el === null || !this.options.host.contains(el)) return;
    if (this.#tray.contains(el))
      return d.pin !== undefined
        ? this.#overStage(d, e, el)
        : this.#mark(d, this.#tray, { site: { kind: 'shelf' } });
    if (
      !this.#stage.contains(el) ||
      el.closest('.abyss-canvas-camera,.abyss-canvas-matches') !== null
    )
      return;
    if (this.#camera.scale < DETAIL_SCALE) return;
    return this.#overStage(d, e, el);
  }
  #overStage(d: DragSource, e: MouseEvent, el: Element): Drop | undefined {
    const hit = el.closest('button,.abyss-canvas-hit'),
      button = hit === null ? null : (this.#edgeButtons.get(hit) ?? hit),
      site = button !== null ? this.#sites.get(button) : undefined;
    if (site !== undefined && d.pin === undefined) return this.#mark(d, button, { site });
    const box = el.closest<HTMLElement>('.abyss-canvas-node'),
      key = box?.dataset['key'];
    if (box !== null && key !== undefined) return this.#onCard(e, d, box, key);
    if (d.pin !== undefined) return;
    return this.#inSpace(e, d);
  }
  #inSpace(e: MouseEvent, d: DragSource): Drop | undefined {
    const rect = this.#stage.getBoundingClientRect();
    const row = Math.round(
      ((e.clientY - rect.top - this.#camera.y) / this.#camera.scale - this.#height / 2) /
        this.#step,
    );
    const x = (e.clientX - rect.left - this.#camera.x) / this.#camera.scale;
    const y = (e.clientY - rect.top - this.#camera.y) / this.#camera.scale;
    for (const [id, p] of this.#slots) {
      if (
        d.block.has(id) ||
        p.row !== row ||
        Math.abs(y - p.row * this.#step - this.#height / 2) > this.#height / 2
      )
        continue;
      const delta = x - p.col * STEP;
      if (!inConnectorGap(delta)) continue;
      const before = delta < 0;
      return this.#mark(
        d,
        this.#mounted.get(id)?.box ?? null,
        { site: side(this.#graph.edges, id, before) },
        before ? 'is-before' : 'is-after',
      );
    }
    return { site: { kind: 'free' }, row };
  }
  #cancel(tap = false): void {
    this.#touch.finish(tap);
    const d = this.#gesture;
    if (d === undefined) return;
    this.#gesture = undefined;
    this.#stage.removeClass('is-moving');
    d.preview?.remove();
    d.wire?.remove();
    for (const key of d.block) this.#mounted.get(key)?.box.removeClass('is-moving');
    this.#clearTarget();
  }
  #overviewTarget(dx: number, dy: number, scale: number): string | undefined {
    const col = Math.floor(dx / STEP),
      row = Math.floor(dy / this.#step);
    if (dx - col * STEP <= WIDTH && dy - row * this.#step <= this.#height) {
      const exact = this.#geometry.cells.get(col)?.get(row);
      if (exact !== undefined) return exact;
    }
    // A chain with thousands of cards can be less than one pixel tall.
    // Accept a click near its centerline without expanding the whole graph.
    if (scale * this.#height >= 8) return;
    let nearest: string | undefined;
    let best = (4 / scale) ** 2;
    for (const [key, p] of this.#slots) {
      const distance =
        (p.col * STEP + WIDTH / 2 - dx) ** 2 + (p.row * this.#step + this.#height / 2 - dy) ** 2;
      if (distance < best) {
        best = distance;
        nearest = key;
      }
    }
    return nearest;
  }
  #openDetail(e: PointerEvent): boolean {
    const rect = this.#stage.getBoundingClientRect();
    const { x, y, scale } = this.#camera;
    const dx = (e.clientX - rect.left - x) / scale;
    const dy = (e.clientY - rect.top - y) / scale;
    const key = this.#overviewTarget(dx, dy, scale);
    if (key === undefined) return false;
    this.#center(key, 1);
    this.#paint();
    this.#rememberCamera();
    return true;
  }
  #backgroundClick(e: PointerEvent): void {
    if (this.#camera.scale < DETAIL_SCALE && this.#openDetail(e)) return;
    if (this.#draftEditor === undefined) this.#cancelDraft?.();
    else this.#draftEditor.submit();
    this.#clearFocus(undefined);
    this.actions.clear?.();
    this.#stage.focus({ preventScroll: true });
  }
  #tap(e: PointerEvent, d: Gesture): void {
    if (d.control === true) return;
    if (d.key === undefined) this.#backgroundClick(e);
    else if (d.pin === undefined) this.#clearFocus(d.key);
  }
  #up(e: PointerEvent): void {
    if (this.#touch.pinching) {
      this.#cancel();
      this.#rememberCamera();
      return;
    }
    const d = this.#gesture;
    if (d?.pointer !== e.pointerId) return;
    if (d.dragged && d.key !== undefined) d.target = this.#locate(e, d);
    this.#cancel(!d.live);
    if (!d.live) {
      this.#tap(e, d);
      return;
    }
    this.#release(d);
  }
  #release(d: Gesture): void {
    if (d.key === undefined || d.bounds !== undefined) this.#rememberCamera();
    this.#ignoreClick = true;
    this.#clickTimer = this.#owner.setTimeout(() => {
      this.#ignoreClick = false;
    }, 0);
    if (d.key !== undefined && d.target !== undefined) this.#perform(d.key, d.target, d.shift);
  }
  #mountDraft(): HTMLElement {
    const card = this.#plane.createDiv({ cls: 'abyss-canvas-draft' });
    this.options.host.addClass('is-creating');
    card.setCssProps({ width: px(WIDTH) });
    return card;
  }
  #removeDraft(
    card: HTMLElement,
    before: CanvasGraph,
    oldSlots: Map<string, CanvasSlot>,
    repaint = true,
  ): void {
    card.remove();
    this.#cancelDraft = undefined;
    this.#draftEditor = undefined;
    this.options.host.removeClass('is-creating');
    const pending = this.#pendingModel;
    this.#pendingModel = undefined;
    if (this.#disposed) return;
    this.#graph = before;
    this.#slots = oldSlots;
    this.#painted = '';
    if (pending !== undefined) {
      this.setModel(pending.graph, pending.settings, pending.compare);
      if (repaint) this.#rebuild();
    } else if (repaint) this.#paint(true);
  }
  #newTask(site: CanvasSite): void {
    if (this.#disposed || this.#busy) return;
    this.#cancelDraft?.();
    const before = this.#graph,
      oldSlots = this.#slots;
    const next = canvasMove(before.edges, DRAFT, site, false);
    if (next === null) return;
    const row = this.#targetRow(site, 0);
    const slots = canvasLayout([...oldSlots.keys(), DRAFT], next, oldSlots, {
      preferred: new Map([[DRAFT, row]]),
      order: this.#fieldOrder(),
    });
    const p = slots.get(DRAFT);
    if (p === undefined) return;
    const card = this.#mountDraft();
    const links = draftRelations(DRAFT, next, before.nodes);
    const label = draftCard(card, this.actions.registry, links);
    this.#graph = draftGraph(before, next, links);
    this.#slots = slots;
    card
      .querySelector<HTMLElement>('.abyss-task-card')
      ?.setCssProps({ 'max-height': px(this.#height) });
    place(card, p.col * STEP, p.row * this.#step + this.#height / 2);
    this.#painted = '';
    this.#paint(true);
    const enter = (inspector?: CanvasEditor): void => {
      this.#editDraft({ card, label, inspector, site, row, before, oldSlots });
    };
    if (this.actions.inspector === undefined) {
      enter();
      return;
    }
    const pending = new this.#owner.AbortController();
    const cancel = (): void => {
      pending.abort();
      this.#removeDraft(card, before, oldSlots);
    };
    this.#cancelDraft = cancel;
    void this.actions
      .inspector(previewLinks(links), pending.signal)
      .then((editor) => {
        if (pending.signal.aborted) editor?.remove();
        else if (editor === undefined) cancel();
        else enter(editor);
      })
      .catch((error: unknown) => {
        if (pending.signal.aborted) return;
        cancel();
        this.options.reportFailure(error);
      });
  }
  #draftInput(
    input: HTMLInputElement | HTMLTextAreaElement,
    save: () => void,
    close: () => void,
  ): void {
    input.enterKeyHint = 'done';
    // Some mobile keyboards submit a line break without a physical Enter key.
    input.onbeforeinput = (e) => {
      if (e.isComposing || (e.inputType !== 'insertLineBreak' && e.inputType !== 'insertParagraph'))
        return;
      e.preventDefault();
      save();
    };
    input.onkeydown = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        save();
      }
    };
    input.onblur = save;
    input.focus({ preventScroll: true });
  }
  #fitsEditor(rect: DOMRect, stage: DOMRect): boolean {
    return (
      rect.left >= stage.left &&
      rect.right <= stage.right &&
      rect.top >= stage.top &&
      rect.top + 40 <= stage.bottom &&
      this.#camera.scale >= 0.85
    );
  }
  #titleEditor(card: HTMLElement): HTMLElement {
    const rect = card.getBoundingClientRect(),
      stage = this.#stage.getBoundingClientRect();
    if (stage.width === 0 || this.#fitsEditor(rect, stage)) return card;
    // Keep the editor at reading size and inside the visible pane at every zoom.
    const prompt = this.#stage.createDiv({ cls: 'abyss-canvas-prompt' });
    const width = Math.min(WIDTH, Math.max(0, stage.width - 16));
    prompt.setCssProps({ width: px(width) });
    place(
      prompt,
      bound(rect.left - stage.left, 8, stage.width - width - 8),
      bound(rect.top - stage.top, 8, stage.height - 54),
    );
    return prompt;
  }
  #inputField(editor: HTMLElement, card: HTMLElement, label: HTMLElement): HTMLInputElement {
    const input = editor.createEl('input', {
      attr: { 'aria-label': uiText('taskTitle'), placeholder: uiText('newTask') },
    });
    if (editor === card) {
      label.after(input);
      label.hide();
    }
    return input;
  }
  #editDraft({
    card,
    label,
    inspector,
    site,
    row,
    before,
    oldSlots,
  }: {
    card: HTMLElement;
    label: HTMLElement;
    inspector: CanvasEditor | undefined;
    site: CanvasSite;
    row: number;
    before: CanvasGraph;
    oldSlots: Map<string, CanvasSlot>;
  }): void {
    const editor = inspector ?? this.#titleEditor(card);
    const input = 'input' in editor ? editor.input : this.#inputField(editor, card, label);
    const close = (): void => {
      if (this.#cancelDraft === undefined) return;
      this.#cancelDraft = undefined;
      input.onblur = null;
      this.#removeDraft(card, before, oldSlots);
      editor.remove();
      inspector?.cancel?.();
    };
    this.#cancelDraft = close;
    const save = (): void => {
      if (this.#cancelDraft === undefined) return;
      const title = input.value.trim();
      if (title === '') {
        close();
        return;
      }
      this.#cancelDraft = undefined;
      input.onblur = null;
      input.disabled = true;
      this.#perform(DRAFT, { site, row }, false, {
        title,
        create: inspector?.create ?? this.actions.create,
        onCreated: inspector?.onCreated,
        graph: before,
        retry: () => {
          if (!input.isConnected) return;
          this.#cancelDraft = close;
          input.disabled = false;
          input.onblur = save;
          input.focus({ preventScroll: true });
        },
        finish: () => {
          this.#removeDraft(card, before, oldSlots, false);
          editor.remove();
        },
      });
    };
    input.oninput = () => {
      label.setText(input.value !== '' ? input.value : uiText('newTask'));
    };
    this.#draftEditor = {
      remove: () => {
        editor.remove();
      },
      submit: save,
    };
    inspector?.onSubmit(save);
    this.#draftInput(input, save, close);
  }
  #targetRow(site: CanvasSite, start: number): number {
    return (this.#slots.get(keyOf(site) ?? '')?.row ?? start) + (site.kind === 'parallel' ? 1 : 0);
  }
  #perform(key: string, drop: Drop, shift: boolean, draft?: DraftEdit): void {
    const { site } = drop,
      graph = draft?.graph ?? this.#graph,
      finish = draft?.finish;
    const next = canvasMove(graph.edges, key, site, shift);
    if (next === null || this.#busy || this.#disposed) {
      finish?.();
      return;
    }
    const maySelect = this.actions.captureSelection?.();
    this.#write(async () => {
      const created = draft === undefined ? undefined : await this.#create(draft);
      if (this.#disposed || (draft !== undefined && created === undefined)) return;
      const result = await this.actions.commit({
        graph,
        key,
        site,
        shift,
        next,
        ...(drop.parent !== undefined ? { parent: drop.parent } : {}),
        ...(created !== undefined ? { created } : {}),
      });
      if (result === undefined || this.#abort.signal.aborted) return;
      this.#afterWrite(result, { site, key, graph, next });
      this.#queueSelection(result, created, maySelect, draft?.onCreated);
      this.#pendingMove = { key: result.key, drop, shift };
    }, finish);
  }
  async #create(draft: DraftEdit): Promise<TaskNodeSnapshot | undefined> {
    const created = await draft.create(draft.title, this.#abort.signal);
    if (created === null) draft.retry();
    return created ?? undefined;
  }
  #queueSelection(
    result: CanvasResult,
    created: TaskNodeSnapshot | undefined,
    maySelect: (() => boolean) | undefined,
    onCreated: (() => void) | undefined,
  ): void {
    if (created !== undefined && result.target !== undefined)
      this.#selectAfter = {
        key: result.key,
        target: result.target,
        onCreated,
        ...(maySelect !== undefined ? { maySelect } : {}),
      };
  }
  #preferredRows(): Map<string, number> {
    const rows = new Map<string, number>();
    if (this.#pendingMove === undefined) return rows;
    const { key, drop, shift } = this.#pendingMove;
    if (drop.site.kind === 'link' || drop.site.kind === 'cut') return rows;
    const rowOf = (id: string, fallback: number): number => this.#slots.get(id)?.row ?? fallback;
    const start = rowOf(key, 0);
    const row = drop.row ?? this.#targetRow(drop.site, start);
    const moved = shift ? canvasTail(this.#graph.edges, key) : [key];
    for (const id of moved) rows.set(id, row + rowOf(id, start) - start);
    return rows;
  }
  #afterWrite(
    result: CanvasResult,
    { graph, key, site, next }: Pick<CanvasEdit, 'graph' | 'key' | 'site' | 'next'>,
  ): void {
    if (result.undo !== undefined) {
      this.#rebase(result.rebase);
      this.#undo.push(this.#entry(result.undo));
      if (this.#undo.length > 48) this.#undo.shift();
    }
    this.#redo.length = 0;
    const connected = new Set(next.flat());
    for (const id of graph.edges.flat())
      if (!connected.has(id) && id !== key) this.#isolated.add(id);
    if (site.kind === 'shelf' || site.kind === 'kid') this.#isolated.delete(key);
    else if (!connected.has(key)) this.#isolated.add(result.key);
    this.#focused = undefined;
    if (site.kind === 'shelf') this.#collapsed = false;
  }
  #entry(change: CanvasUndo): HistoryEntry {
    return {
      change,
      slots: new Map(this.#slots),
      edges: this.#layoutEdges,
      isolated: new Set(this.#isolated),
    };
  }
  #rebase(rebase: CanvasResult['rebase']): void {
    if (rebase === undefined) return;
    for (const frame of [...this.#undo, ...this.#redo]) frame.change = rebase(frame.change);
  }
  #restore(redo: boolean): void {
    const source = redo ? this.#redo : this.#undo,
      entry = source[source.length - 1];
    if (entry === undefined || this.actions.undo === undefined || this.#busy) return;
    this.#write(async () => {
      const inverse = await this.actions.undo?.(entry.change);
      if (inverse === undefined) return;
      source.pop();
      if (inverse === null) return;
      this.#rebase(inverse.rebase);
      (redo ? this.#undo : this.#redo).push(this.#entry(inverse.undo));
      this.#slots = entry.slots;
      this.#layoutEdges = entry.edges;
      this.#isolated.clear();
      for (const id of entry.isolated) this.#isolated.add(id);
      this.#focused = undefined;
    });
  }
  #write(run: () => Promise<void>, finish?: () => void): void {
    this.#busy = true;
    const execute = async (): Promise<void> => {
      try {
        await run();
      } catch (error) {
        console.error('[abyss-tasks] Canvas edit failed', error);
        new Notice(uiText('couldNotUpdateTheTaskGraphCheck'));
      } finally {
        this.#busy = false;
        if (this.#cancelDraft === undefined) this.#finish(finish);
      }
    };
    void execute().catch((error) => {
      this.options.reportFailure(error);
    });
  }
  #finish(finish?: () => void): void {
    finish?.();
    if (!this.#disposed) {
      if (this.actions.refresh !== undefined) this.actions.refresh();
      else this.#rebuild();
    }
  }
}
