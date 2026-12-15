import { arrangeBranches } from './taskCanvasRows';
/** The prerequisite comes first, followed by the task waiting on it. */
export type CanvasEdge = readonly [string, string];

export interface CanvasSlot {
  readonly col: number;
  readonly row: number;
  /** Stable row before packing branches and applying the optional field order. */
  readonly hint?: number;
}

export type CanvasSite =
  | { kind: 'free' | 'shelf' | 'kid' }
  | { kind: 'before' | 'after' | 'parallel'; key: string }
  | { kind: 'edge'; a: string; b: string }
  | { kind: 'link'; a: string; b: string }
  | { kind: 'cut'; a: string; b: string };

type Neighbors = Map<string, Set<string>>;

function include(map: Neighbors, key: string, value: string): void {
  const values = map.get(key);
  if (values === undefined) map.set(key, new Set([value]));
  else values.add(value);
}

class Graph {
  readonly before: Neighbors = new Map();
  readonly after: Neighbors = new Map();
  readonly edges: CanvasEdge[] = [];

  constructor(edges: readonly CanvasEdge[]) {
    for (const [a, b] of edges) this.link(a, b);
  }

  link(a: string, b: string): void {
    if (this.after.get(a)?.has(b) === true) return;
    include(this.after, a, b);
    include(this.before, b, a);
    this.edges.push([a, b]);
  }

  join(from: Iterable<string>, to: Iterable<string>, skip?: { a: string; b: string }): void {
    for (const a of from) {
      for (const b of to) {
        if (skip?.a !== a || skip.b !== b) this.link(a, b);
      }
    }
  }
}

export function canvasTail(edges: readonly CanvasEdge[], key: string): Set<string> {
  const next: Neighbors = new Map();
  for (const [a, b] of edges) include(next, a, b);
  const tail = new Set([key]);
  for (const a of tail) {
    for (const b of next.get(a) ?? []) tail.add(b);
  }
  return tail;
}

// Iterative Kosaraju traversal. Long chains need no recursion, and a hand-written
// cycle occupies one column while its dependents keep their normal ranks.
function finishOrder(after: Neighbors): string[] {
  const done: string[] = [];
  const seen = new Set<string>();
  const stack: Array<string | { finish: string }> = [...after.keys()];
  while (stack.length > 0) {
    const entry = stack.pop();
    if (entry === undefined) break;
    if (typeof entry !== 'string') {
      done.push(entry.finish);
    } else if (!seen.has(entry)) {
      seen.add(entry);
      stack.push({ finish: entry });
      for (const child of after.get(entry) ?? []) stack.push(child);
    }
  }
  return done.reverse();
}

function rankComponent(root: string, before: Neighbors, ranks: Map<string, number>): void {
  const component = new Set([root]);
  let col = 0;
  for (const key of component) {
    for (const parent of before.get(key) ?? []) {
      const rank = ranks.get(parent);
      if (rank === undefined) component.add(parent);
      else col = Math.max(col, rank + 1);
    }
  }
  for (const key of component) ranks.set(key, col);
}

function columns(graph: Graph): Map<string, number> {
  const result = new Map<string, number>();
  for (const root of finishOrder(graph.after)) {
    if (!result.has(root)) rankComponent(root, graph.before, result);
  }
  return result;
}

interface Moving {
  key: string;
  block: Set<string>;
  ends: string[];
  inputs: string[];
  outputs: string[];
  shift: boolean;
}

function parallel(graph: Graph, moving: Moving, anchor: string): boolean {
  const { key, block, inputs, outputs, shift, ends } = moving;
  if (anchor === key) {
    if (shift || inputs.length === 0 || outputs.length === 0) return false;
    graph.join(inputs, [key]);
    return true;
  }
  if (block.has(anchor)) return false;
  const before = graph.before.get(anchor);
  const after = graph.after.get(anchor);
  if (before !== undefined) graph.join(before, [key]);
  else if (after !== undefined) graph.join(ends, after);
  else graph.link(anchor, key);
  return true;
}

type Drop = Exclude<CanvasSite, { kind: 'link' | 'cut' }>;

function attach(graph: Graph, moving: Moving, site: Drop): boolean {
  const { key, block, ends } = moving;
  if (site.kind === 'edge') {
    if (block.has(site.a) || block.has(site.b)) return false;
    graph.link(site.a, key);
    graph.join(ends, [site.b]);
    return true;
  }
  if (!('key' in site)) return site.kind === 'free' || block.size === 1;
  if (site.kind === 'parallel') return parallel(graph, moving, site.key);
  if (block.has(site.key)) return false;
  if (site.kind === 'before') graph.join(ends, [site.key]);
  else graph.link(site.key, key);
  return true;
}

function cut(edges: readonly CanvasEdge[], site: { a: string; b: string }): CanvasEdge[] | null {
  const kept = edges.filter(([a, b]) => a !== site.a || b !== site.b);
  return kept.length === edges.length ? null : kept;
}

function link(edges: readonly CanvasEdge[], site: { a: string; b: string }): CanvasEdge[] | null {
  if (edges.some(([a, b]) => a === site.a && b === site.b)) return null;
  if (canvasTail(edges, site.b).has(site.a)) return null;
  return [...edges, [site.a, site.b]];
}

function extract(edges: readonly CanvasEdge[], key: string, shift: boolean): Moving {
  const block = shift ? canvasTail(edges, key) : new Set([key]);
  const ends = new Set(block);
  const inputs: string[] = [];
  const outputs: string[] = [];
  for (const [a, b] of edges) {
    if (b === key) inputs.push(a);
    if (a === key) outputs.push(b);
    if (block.has(b)) ends.delete(a);
  }
  return { key, block, ends: [...ends], inputs, outputs, shift };
}

// Only new links can invalidate a move. An unrelated cycle is still editable.
function checkedEdges(draft: Graph, kept: number): CanvasEdge[] | null {
  if (kept === draft.edges.length) return draft.edges;
  const rank = columns(draft);
  if (draft.edges.slice(kept).some(([a, b]) => rank.get(a) === rank.get(b))) return null;
  return draft.edges;
}

/** Return the proposed graph, or null for a stale target or an invalid drop. */
export function canvasMove(
  edges: readonly CanvasEdge[],
  key: string,
  site: CanvasSite,
  shift: boolean,
): CanvasEdge[] | null {
  if (site.kind === 'cut') return cut(edges, site);
  if (site.kind === 'link') return link(edges, site);
  const split = site.kind === 'edge' ? site : undefined;
  const base = split === undefined ? edges : cut(edges, split);
  if (base === null) return null;
  const moving = extract(edges, key, shift);
  if (moving.ends.length === 0) return null;
  const draft = new Graph(base.filter(([a, b]) => b !== key && (shift || a !== key)));
  const kept = draft.edges.length;
  if (!shift) draft.join(moving.inputs, moving.outputs, split);
  if (!attach(draft, moving, site)) return null;
  return checkedEdges(draft, kept);
}

interface Placement {
  key: string;
  row: number | undefined;
  priority: number;
}

function inheritedRow(
  slots: ReadonlyMap<string, CanvasSlot>,
  graph: Graph,
  key: string,
  col: number,
): number {
  let closest: CanvasSlot | undefined;
  for (const parent of graph.before.get(key) ?? []) {
    const slot = slots.get(parent);
    if (slot !== undefined && slot.col < col && slot.col > (closest?.col ?? -1)) closest = slot;
  }
  return closest?.row ?? 0;
}

// Shorten the path to the next vacant row as we go. This avoids scanning
// the same siblings again when many parallel branches fork in one column.
function vacantRow(occupied: Map<number, number>, start: number): number {
  let row = start;
  let next = occupied.get(row);
  while (next !== undefined) {
    const jump = occupied.get(next) ?? next;
    occupied.set(row, jump);
    row = jump;
    next = occupied.get(row);
  }
  return row;
}

function placeColumn(
  slots: Map<string, CanvasSlot>,
  graph: Graph,
  col: number,
  cards: Placement[],
): void {
  const occupied = new Map<number, number>();
  const pending = new Map<string, number>();
  for (const card of cards.sort((a, b) => a.priority - b.priority)) {
    const row = card.row ?? inheritedRow(slots, graph, card.key, col);
    if (occupied.has(row)) pending.set(card.key, row);
    else {
      occupied.set(row, row + 1);
      slots.set(card.key, { col, row });
    }
  }
  for (const [key, start] of pending) {
    const below = vacantRow(occupied, start);
    const row = below >= cards.length ? vacantRow(occupied, 0) : below;
    occupied.set(row, row + 1);
    slots.set(key, { col, row });
  }
}

function placement(key: string, col: number, prev?: CanvasSlot, row?: number): Placement {
  if (row !== undefined) return { key, row, priority: 0 };
  if (prev === undefined) return { key, row: undefined, priority: 3 };
  return { key, row: prev.hint ?? prev.row, priority: prev.col === col ? 1 : 2 };
}

export function canvasLayout(
  keys: readonly string[],
  edges: readonly CanvasEdge[],
  previous: ReadonlyMap<string, CanvasSlot>,
  {
    preferred,
    order,
  }: {
    preferred?: ReadonlyMap<string, number>;
    order?: ((a: string, b: string) => number) | undefined;
  } = {},
): Map<string, CanvasSlot> {
  const visible = new Set(keys);
  const graph = new Graph(edges.filter(([a, b]) => visible.has(a) && visible.has(b)));
  const ranks = columns(graph);
  const groups = new Map<number, Placement[]>();
  for (const key of visible) {
    const col = ranks.get(key) ?? 0;
    const card = placement(key, col, previous.get(key), preferred?.get(key));
    const group = groups.get(col);
    if (group === undefined) groups.set(col, [card]);
    else group.push(card);
  }
  const slots = new Map<string, CanvasSlot>();
  for (const [col, cards] of [...groups].sort(([a], [b]) => a - b)) {
    placeColumn(slots, graph, col, cards);
  }
  arrangeBranches(slots, graph, order);
  return slots;
}

function earlier(a: CanvasSlot, b: CanvasSlot): boolean {
  return a.col === b.col ? a.row < b.row : a.col < b.col;
}

export function canvasFocus(
  slots: ReadonlyMap<string, CanvasSlot>,
  unfinished: (key: string) => boolean,
  blocked: (key: string) => boolean,
): string | undefined {
  let ready: { key: string; slot: CanvasSlot } | undefined;
  let fallback: { key: string; slot: CanvasSlot } | undefined;
  for (const [key, slot] of slots) {
    if (!unfinished(key)) continue;
    if (fallback === undefined || earlier(slot, fallback.slot)) fallback = { key, slot };
    if (!blocked(key) && (ready === undefined || earlier(slot, ready.slot))) ready = { key, slot };
  }
  return (ready ?? fallback)?.key;
}
