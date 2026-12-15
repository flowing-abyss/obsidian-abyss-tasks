import type { CanvasSlot } from './taskCanvasModel';

type Neighbors = ReadonlyMap<string, ReadonlySet<string>>;
interface Links {
  before: Neighbors;
  after: Neighbors;
}
type Order = (a: string, b: string) => number;
type Slots = Map<string, CanvasSlot>;

interface Card {
  key: string;
  col: number;
  row: number;
  center: number;
  anchor: number;
  input: number;
}

// Walk in both directions. Two roots leading to the same join must share a band.
function band(root: string, remaining: Set<string>, slots: Slots, links: Links): Card[][] {
  const keys = new Set([root]);
  const columns: Card[][] = [];
  for (const key of keys) {
    remaining.delete(key);
    const slot = slots.get(key);
    if (slot === undefined) continue;
    const column = (columns[slot.col] ??= []);
    column.push({ key, ...slot, center: 0, anchor: 0, input: 0 });
    for (const parent of links.before.get(key) ?? []) keys.add(parent);
    for (const child of links.after.get(key) ?? []) keys.add(child);
  }
  return columns;
}

// Ignore shortcuts and cycles when ordering adjacent ranks. Keep the uppermost
// arm straight and use the mean to order joins with several incoming arms.
function measure(card: Card, slots: Slots, links: Neighbors, delta: number): void {
  let total = 0,
    count = 0,
    first = Infinity;
  for (const key of links.get(card.key) ?? []) {
    const neighbor = slots.get(key);
    if (neighbor?.col !== card.col + delta) continue;
    total += neighbor.row;
    first = Math.min(first, neighbor.row);
    count++;
  }
  card.center = count > 0 ? total / count : card.row;
  card.anchor = count > 0 ? first : card.row;
}

// Preserve the original placement as a tie breaker. Feeding the result of a
// backward sweep or metadata sort back into the next pass can move a join again.
function move(slots: Slots, card: Card, row: number): void {
  const prev = slots.get(card.key);
  if (prev === undefined || prev.row === row) return;
  const hint = prev.hint ?? prev.row;
  slots.set(card.key, hint === row ? { col: card.col, row } : { col: card.col, row, hint });
}
function pack(cards: Card[], slots: Slots, top: number, height: number): void {
  let next = top;
  for (const [index, card] of cards.entries()) {
    const last = top + height - cards.length + index;
    card.row = Math.min(last, Math.max(next, card.anchor));
    move(slots, card, card.row);
    next = card.row + 1;
  }
}

function align(columns: Card[][], slots: Slots, links: Links, top: number): number {
  const height = prepareColumns(columns);
  if (height === 1) return straight(columns, slots, top);
  forward(columns, slots, links.before, { top, height });
  // Work back from the leaves, so an extra sibling can push a neighboring
  // continuation down as a unit. Only reorder cards with the same input rank.
  for (const column of columns.reverse()) reverse(column, slots, links.after, { top, height });
  return top + height;
}
function prepareColumns(columns: Card[][]): number {
  let height = 1;
  for (const column of columns) {
    height = Math.max(height, column.length);
    column.sort((a, b) => a.row - b.row);
  }
  return height;
}
function straight(columns: Card[][], slots: Slots, top: number): number {
  for (const column of columns) for (const card of column) move(slots, card, top);
  return top + 1;
}
function forward(
  columns: Card[][],
  slots: Slots,
  before: Neighbors,
  { top, height }: { top: number; height: number },
): void {
  for (const [i, column] of columns.entries()) {
    for (const card of column) {
      if (i === 0) card.anchor = top;
      else measure(card, slots, before, -1);
    }
    column.sort((a, b) => a.center - b.center);
    pack(column, slots, top, height);
  }
}
function reverse(
  column: Card[],
  slots: Slots,
  after: Neighbors,
  { top, height }: { top: number; height: number },
): void {
  for (const card of column) {
    card.input = card.center;
    measure(card, slots, after, 1);
  }
  const parents = column.filter((card) => after.has(card.key));
  parents.sort((a, b) => (a.input !== b.input ? a.input - b.input : a.center - b.center));
  let index = 0;
  for (const [i, card] of column.entries())
    if (after.has(card.key)) column[i] = parents[index++] ?? card;
  pack(column, slots, top, height);
}

function byField(slots: Slots, before: Neighbors, order: Order): void {
  const columns: Card[][] = [];
  for (const [key, slot] of slots) {
    const column = (columns[slot.col] ??= []);
    column.push({ key, ...slot, center: 0, anchor: 0, input: 0 });
  }
  for (const column of columns) {
    if (column.length < 2) continue;
    column.sort((a, b) => a.row - b.row);
    const rows = column.map((card) => card.row);
    for (const card of column) measure(card, slots, before, -1);
    column.sort((a, b) => {
      const by = order(a.key, b.key);
      return by === 0 ? a.center - b.center : by;
    });
    for (const [i, card] of column.entries()) move(slots, card, rows[i] ?? card.row);
  }
}

export function arrangeBranches(slots: Slots, links: Links, order?: Order): void {
  const roots: string[] = [];
  for (const [key, slot] of slots) if (slot.col === 0) roots.push(key);
  roots.sort((a, b) => (slots.get(a)?.row ?? 0) - (slots.get(b)?.row ?? 0));
  const remaining = new Set(roots);
  let top = Math.min(0, slots.get(roots[0] ?? '')?.row ?? 0);
  for (const root of remaining) {
    const columns = band(root, remaining, slots, links);
    top = align(columns, slots, links, top);
  }
  if (order !== undefined) byField(slots, links.before, order);
}
