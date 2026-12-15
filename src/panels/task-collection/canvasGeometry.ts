import type { CanvasEdge, CanvasSlot } from '../../task-lists/taskCanvasModel';
import { isActiveTaskNode } from '../../task-lists/taskNodeMembership';
import type { CanvasGraph } from './canvasProjection';

export const WIDTH = 242,
  STEP = 304,
  GAP = 32;
export interface WindowBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
export interface Connector {
  edge: CanvasEdge;
  from: CanvasSlot;
  to: CanvasSlot;
  blocked: boolean;
  offset: number;
  bridge: boolean;
  join: boolean;
  below?: boolean;
  stagger?: number;
  tipOffset?: 13 | 25;
  insertX?: number;
}
interface Lane {
  start: number;
  end: number;
  index: number;
  links: Connector[];
}

function laneKey(link: Connector): string {
  const side = link.join ? 1 : 0;
  return `${side}:${link.edge[side]}:${Math.sign(link.to.row - link.from.row)}:${Number(link.blocked)}`;
}

// Only concurrent vertical runs compete for space. A fork of one color
// can share its stem, as can the inputs into a common destination.
function lanes(links: Connector[]): Lane[] {
  const groups = new Map<string, Lane>();
  for (const link of links) {
    const key = laneKey(link);
    const group = groups.get(key) ?? { start: Infinity, end: -Infinity, index: 0, links: [] };
    group.start = Math.min(group.start, link.from.row, link.to.row);
    group.end = Math.max(group.end, link.from.row, link.to.row);
    group.links.push(link);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => a.start - b.start);
}

function spread(group: Lane[], count: number): void {
  if (count < 2) return;
  for (const lane of group) {
    const sign = lane.index % 2 === 0 ? -1 : 1;
    for (const link of lane.links) {
      link.offset = (lane.index * 28) / (count - 1) - 14;
      link.bridge = true;
      if (count >= 3) link.stagger = sign * 14;
    }
  }
}

function separate(links: Connector[]): void {
  let group: Lane[] = [];
  let ends: number[] = [];
  for (const lane of lanes(links)) {
    if (ends.every((end) => end <= lane.start)) {
      spread(group, ends.length);
      group = [];
      ends = [];
    }
    // A six-pixel pitch leaves room for the line and a clear halo.
    let index = ends.findIndex((end) => end <= lane.start);
    if (index === -1) index = ends.length < 5 ? ends.length : ends.indexOf(Math.min(...ends));
    ends[index] = Math.max(ends[index] ?? -Infinity, lane.end);
    lane.index = index;
    group.push(lane);
  }
  spread(group, ends.length);
}

function inView(link: Connector, view: WindowBounds): boolean {
  const { from, to } = link;
  return (
    Math.max(from.col, to.col) >= view.left &&
    Math.min(from.col, to.col) <= view.right &&
    Math.max(from.row, to.row) >= view.top &&
    Math.min(from.row, to.row) <= view.bottom
  );
}

// Past the viewport a fork (or a join in reverse) is a single shared stem.
// Keep one continuation per lane until its individual turns come into view.
function sharedStem(link: Connector, view: WindowBounds): string | undefined {
  if (link.to.col !== link.from.col + 1) return;
  const end = link.join ? link.from : link.to;
  if (end.row >= view.top - 1 && end.row <= view.bottom + 1) return;
  return `${laneKey(link)}:${link.offset}`;
}

function bucket<K, T>(map: Map<K, T[]>, key: K, item: T): void {
  const group = map.get(key);
  if (group === undefined) map.set(key, [item]);
  else group.push(item);
}

// Two colors on the same side of a join need separate arrowheads. The lane
// nearest the card turns first, leaving the inner tip for the other color.
function spreadTips(group: Connector[]): void {
  const red = group.find((link) => link.blocked);
  const green = group.find((link) => !link.blocked);
  if (red === undefined || green === undefined) return;
  const outerBlocked = red.offset > green.offset;
  for (const link of group) link.tipOffset = link.blocked === outerBlocked ? 25 : 13;
}

function separateTips(links: Connector[], incoming: Set<string>): void {
  const above = new Map<CanvasSlot, Connector[]>(),
    below = new Map<CanvasSlot, Connector[]>();
  for (const link of links) {
    if (!incoming.has(link.edge[1])) continue;
    const { from, to } = link;
    if (from.row === to.row && from.col + 1 === to.col) continue;
    const lower = from.row === to.row ? link.below : from.row > to.row;
    bucket(lower === true ? below : above, to, link);
  }
  above.forEach(spreadTips);
  below.forEach(spreadTips);
}

function active(graph: CanvasGraph, key: string): boolean {
  const task = graph.nodes.get(key);
  // The pending creation has a slot and edges before it has a snapshot.
  return task === undefined || isActiveTaskNode(task.node);
}

// One index per layout, independent of the camera. Ordinary links live in
// one or two row buckets. Shortcuts never allocate a bucket per skipped cell.
const ROWS = 16;
export class CanvasGeometry {
  readonly connectors: Connector[] = [];
  readonly before = new Set<string>();
  readonly after = new Set<string>();
  readonly cells = new Map<number, Map<number, string>>();
  readonly #links = new Map<number, Map<number, Connector[]>>();
  readonly #long: Connector[] = [];
  constructor(
    readonly slots: ReadonlyMap<string, CanvasSlot>,
    graph: CanvasGraph,
  ) {
    for (const [key, p] of slots) {
      const column = this.cells.get(p.col) ?? new Map<number, string>();
      column.set(p.row, key);
      this.cells.set(p.col, column);
    }
    const { incoming, joins } = this.#scanInputs(graph.edges);
    const gaps = this.#connectors(graph, joins);
    this.#splitShortcuts();
    for (const gap of gaps.values()) if (gap.length > 1) separate(gap);
    separateTips(this.connectors, incoming);
  }
  #scanInputs(edges: readonly CanvasEdge[]): { incoming: Set<string>; joins: Set<string> } {
    const slots = this.slots;
    const incoming = new Set<string>();
    const adjacent = new Set<string>();
    const joins = new Set<string>();
    for (const [a, b] of edges) {
      if (this.before.has(b)) incoming.add(b);
      this.before.add(b);
      // Shortcuts have their own route. Only connectors in this gutter
      // share the incoming stem and place their buttons near the source.
      const from = slots.get(a);
      if (from !== undefined && from.col + 1 === slots.get(b)?.col) {
        if (adjacent.has(b)) joins.add(b);
        adjacent.add(b);
      }
    }
    return { incoming, joins };
  }
  #connectors(graph: CanvasGraph, joins: Set<string>): Map<number, Connector[]> {
    const slots = this.slots;
    const gaps = new Map<number, Connector[]>();
    for (const edge of graph.edges) {
      const [a, b] = edge;
      this.after.add(a);
      const from = slots.get(a),
        to = slots.get(b);
      if (from === undefined || to === undefined) continue;
      const link = {
        edge,
        from,
        to,
        offset: 0,
        // A join can still be blocked after one of its inputs is satisfied.
        blocked: active(graph, a) && active(graph, b),
        bridge: Math.abs(from.row - to.row) > 1 || to.col !== from.col + 1,
        join: joins.has(b),
      };
      this.connectors.push(link);
      this.#index(link);
      if (from.col + 1 === to.col && from.row !== to.row) bucket(gaps, from.col, link);
    }
    return gaps;
  }

  // Put opposite states on opposite sides of a horizontal chain. Otherwise
  // a longer blocked route can hide the entire stem of a ready one.
  #splitShortcuts(): void {
    const above = new Set<number>();
    const buttons = new Map<string, number>();
    for (const { from, to, blocked } of this.#long)
      if (blocked && from.row === to.row) above.add(from.row);
    for (const link of this.#long) {
      if (link.from.row === link.to.row && !link.blocked && above.has(link.from.row))
        link.below = true;
      placeShortcutButton(link, buttons);
    }
  }

  #index(link: Connector): void {
    const { from, to } = link;
    const top = Math.floor(Math.min(from.row, to.row) / ROWS);
    const bottom = Math.floor(Math.max(from.row, to.row) / ROWS);
    if (to.col !== from.col + 1 || bottom - top > 1) {
      this.#long.push(link);
      return;
    }
    const column = this.#links.get(from.col) ?? new Map<number, Connector[]>();
    this.#links.set(from.col, column);
    bucket(column, top, link);
    if (top !== bottom) bucket(column, bottom, link);
  }

  cards(view: WindowBounds): Set<string> {
    const keys = new Set<string>();
    for (let i = view.left; i <= view.right; i++) {
      const column = this.cells.get(i);
      if (column === undefined) continue;
      for (let j = view.top; j <= view.bottom; j++) {
        const key = column.get(j);
        if (key !== undefined) keys.add(key);
      }
    }
    return keys;
  }

  links(view: WindowBounds): Set<Connector> {
    const result = new Set<Connector>();
    const stems = new Set<string>();
    const include = (items: Connector[]): void => {
      for (const link of items) {
        if (!inView(link, view)) continue;
        const stem = sharedStem(link, view);
        if (stem !== undefined) {
          if (stems.has(stem)) continue;
          stems.add(stem);
        }
        result.add(link);
      }
    };
    for (let i = view.left - 1; i <= view.right; i++) {
      const column = this.#links.get(i);
      if (column === undefined) continue;
      for (let j = Math.floor(view.top / ROWS); j <= Math.floor(view.bottom / ROWS); j++) {
        include(column.get(j) ?? []);
      }
    }
    include(this.#long);
    return result;
  }
}

interface Route {
  d: string;
  arrow: string;
  cx: number;
  cy: number;
}

function placeShortcutButton(link: Connector, buttons: Map<string, number>): void {
  if (link.to.col <= link.from.col + 1) return;
  const gap = link.from.row + (below(link) ? 1 : 0);
  const key = `${gap}:${link.to.col}`;
  const index = buttons.get(key) ?? 0;
  buttons.set(key, index + 1);
  // Leave the middle clear for Add parallel task. Distribute buttons
  // on either side, also when the routes arrive from opposite rows.
  const fraction = [0.75, 0.25, 0.94, 0.06][index];
  if (fraction !== undefined) link.insertX = (link.to.col - 1) * STEP + WIDTH * fraction - 3;
}

function below(link: Connector): boolean {
  return link.to.row > link.from.row || link.below === true;
}

function shortcut(link: Connector, height: number, step: number): Route {
  const { from, to } = link;
  const x = from.col * STEP + WIDTH,
    r = to.col * STEP - 3;
  const dir = below(link) ? 1 : -1;
  const y = from.row * step + height / 2 + dir * 22;
  const lane = from.row * step + height / 2 + dir * (step / 2 - 9);
  const f =
    to.row * step +
    height / 2 +
    Math.sign(lane - (to.row * step + height / 2)) * (link.tipOffset ?? 22);
  const turn = Math.sign(f - lane);
  const h = Math.sign(r - x);
  const loopOffset = dir > 0 ? 0.25 : 0.75;
  const approach = r - (link.tipOffset === 13 ? 42 : 18);
  // After the shared horizontal lane fills, use each branch's final turn.
  const nearTip = h > 0 && link.insertX === undefined;
  const d = `M${x} ${y} h12 q6 0 6 ${6 * dir} V${lane - 6 * dir} q0 ${6 * dir} ${6 * h} ${6 * dir} H${approach - 6 * h} q${6 * h} 0 ${6 * h} ${6 * turn} V${f - 6 * turn} q0 ${6 * turn} 6 ${6 * turn} H${r}`;
  return {
    d,
    arrow: `M${r - 6} ${f - 4} l6 4 -6 4`,
    cx: link.insertX ?? (nearTip ? approach : x - WIDTH * loopOffset),
    cy: nearTip ? f - turn * 14 : lane,
  };
}

export function connectorRoute(link: Connector, height: number): Route {
  const { from, to, offset } = link;
  const step = height + GAP;
  if (to.col !== from.col + 1) return shortcut(link, height, step);
  const dir = Math.sign(to.row - from.row);
  const x = from.col * STEP + WIDTH,
    r = to.col * STEP - 3;
  const y = from.row * step + height / 2 + dir * 13;
  // At an unavoidable inversion, separate the departing and arriving arms
  // on the same row. The wider background stroke cuts a break in the lower path.
  const f = to.row * step + height / 2 - dir * (link.tipOffset ?? (offset === 0 ? 13 : 25));
  const cx = (x + r) / 2 + offset;
  // Stay off intermediate rows, including the straight-through link of a sibling.
  const cy =
    (link.join ? from.row + dir / 2 : to.row - dir / 2) * step + height / 2 + (link.stagger ?? 0);
  const d =
    dir === 0
      ? `M${x} ${y} H${r}`
      : `M${x} ${y} H${cx - 8} q8 0 8 ${dir * 8} V${f - dir * 8} q0 ${dir * 8} 8 ${dir * 8} H${r}`;
  return { d, arrow: `M${r - 6} ${f - 4} l6 4 -6 4`, cx, cy };
}
