import { describe, expect, it } from 'vitest';
import {
  canvasFocus,
  canvasLayout,
  canvasMove,
  canvasTail,
  type CanvasEdge,
} from '../src/task-lists/taskCanvasModel';

// Each pair gives a prerequisite followed by its dependent.
function graph(...pairs: string[]): CanvasEdge[] {
  return pairs.map((pair) => [pair.charAt(0), pair.charAt(1)]);
}

function routes(edges: CanvasEdge[] | null) {
  return edges?.map(([a, b]) => `${a}${b}`).sort();
}

describe('Moving tasks between dependency chains', () => {
  const chains = graph('AB', 'BC', 'XY');
  const insert = { kind: 'edge', a: 'X', b: 'Y' } as const;

  it('bridges the gap and can restore the chain by inserting back into that gap', () => {
    const moved = canvasMove(chains, 'B', insert, false);
    expect(routes(moved)).toEqual(['AC', 'BY', 'XB']);
    expect(routes(canvasMove(moved ?? [], 'B', { kind: 'edge', a: 'A', b: 'C' }, false))).toEqual([
      'AB',
      'BC',
      'XY',
    ]);
    expect(chains).toEqual(graph('AB', 'BC', 'XY'));
  });

  it.each(['free', 'shelf', 'kid'] as const)('bridges all neighbors once on %s', (kind) => {
    const join = graph('AB', 'XB', 'BC', 'BD', 'AC', 'XY');
    expect(routes(canvasMove(join, 'B', { kind }, false))).toEqual(['AC', 'AD', 'XC', 'XD', 'XY']);
  });

  it('moves a whole chain or just its suffix with Shift', () => {
    expect(routes(canvasMove(chains, 'A', insert, true))).toEqual(['AB', 'BC', 'CY', 'XA']);
    expect(routes(canvasMove(chains, 'B', insert, true))).toEqual(['BC', 'CY', 'XB']);
    expect(routes(canvasMove(chains, 'B', { kind: 'free' }, true))).toEqual(['BC', 'XY']);
    expect(routes(canvasMove(chains, 'A', { kind: 'free' }, true))).toEqual(['AB', 'BC', 'XY']);
  });

  it('keeps external inputs to shared successors and joins every moved leaf', () => {
    const branched = graph('AB', 'BC', 'BD', 'ZC', 'XY');
    expect(canvasTail(branched, 'B')).toEqual(new Set(['B', 'C', 'D']));
    expect(routes(canvasMove(branched, 'B', insert, true))).toEqual([
      'BC',
      'BD',
      'CY',
      'DY',
      'XB',
      'ZC',
    ]);
  });

  it('rejects a drop inside a moving suffix or a destination for one task only', () => {
    expect(canvasMove(chains, 'A', { kind: 'before', key: 'C' }, true)).toBeNull();
    expect(canvasMove(chains, 'B', { kind: 'parallel', key: 'C' }, true)).toBeNull();
    expect(canvasMove(chains, 'B', { kind: 'shelf' }, true)).toBeNull();
    expect(canvasMove(chains, 'B', { kind: 'kid' }, true)).toBeNull();
    expect(canvasMove(chains, 'B', { kind: 'edge', a: 'A', b: 'B' }, false)).toBeNull();
    expect(canvasMove(chains, 'B', { kind: 'edge', a: 'Y', b: 'X' }, false)).toBeNull();
  });

  it('rejects a cycle through another predecessor of a shared leaf', () => {
    expect(canvasMove(graph('AB', 'BC', 'YC', 'XY'), 'B', insert, true)).toBeNull();
  });

  it('does not cut the target edge if a cyclic suffix has no leaf to reconnect', () => {
    expect(canvasMove(graph('AB', 'BC', 'CB', 'XY'), 'A', insert, true)).toBeNull();
  });

  it('removes a direct shortcut even when extracting the middle task would recreate it', () => {
    const shortcut = graph('AB', 'BC', 'AC');
    const moved = canvasMove(shortcut, 'B', { kind: 'edge', a: 'A', b: 'C' }, false);
    expect(routes(moved)).toEqual(['AB', 'BC']);
  });

  it('attaches directly before or after a task without replacing its other links', () => {
    expect(routes(canvasMove(chains, 'Z', { kind: 'after', key: 'B' }, false))).toEqual([
      'AB',
      'BC',
      'BZ',
      'XY',
    ]);
    expect(routes(canvasMove(chains, 'B', { kind: 'before', key: 'Y' }, true))).toEqual([
      'BC',
      'CY',
      'XY',
    ]);
  });

  it('adds parallel prerequisites for roots and shares the inputs of non-roots', () => {
    const parallel = { kind: 'parallel', key: 'B' } as const;
    expect(routes(canvasMove(graph('BC', 'BD'), 'A', parallel, false))).toEqual([
      'AC',
      'AD',
      'BC',
      'BD',
    ]);
    expect(routes(canvasMove(graph('AB', 'XB', 'BC'), 'Z', parallel, false))).toEqual([
      'AB',
      'AZ',
      'BC',
      'XB',
      'XZ',
    ]);
    expect(routes(canvasMove([], 'A', parallel, false))).toEqual(['BA']);
  });

  it('splits the middle card from its continuation on its own parallel target', () => {
    const parallel = { kind: 'parallel', key: 'B' } as const;
    expect(routes(canvasMove(chains, 'B', parallel, false))).toEqual(['AB', 'AC', 'XY']);
    expect(canvasMove(chains, 'B', parallel, true)).toBeNull();
    expect(canvasMove(graph('AB'), 'B', parallel, false)).toBeNull();
  });
});

describe('Editing individual dependency links', () => {
  it('adds a link without extracting either endpoint', () => {
    const add = { kind: 'link', a: 'A', b: 'C' } as const;
    expect(routes(canvasMove(graph('AB', 'BC'), 'A', add, false))).toEqual(['AB', 'AC', 'BC']);
    expect(canvasMove(graph('AC'), 'A', add, false)).toBeNull();
    expect(canvasMove(graph('CB', 'BA'), 'A', add, false)).toBeNull();
    expect(canvasMove([], 'A', { kind: 'link', a: 'A', b: 'A' }, false)).toBeNull();
  });

  it('cuts only the requested edge and lets users repair existing cycles', () => {
    const cut = { kind: 'cut', a: 'A', b: 'B' } as const;
    expect(routes(canvasMove(graph('AB', 'BA', 'BC', 'CB'), 'A', cut, false))).toEqual([
      'BA',
      'BC',
      'CB',
    ]);
    expect(canvasMove(graph('BA'), 'A', cut, false)).toBeNull();
  });

  it('traverses a cycle once and still accepts valid edits elsewhere', () => {
    const cycle = graph('AB', 'BA', 'BC', 'XY');
    expect(canvasTail(cycle, 'A')).toEqual(new Set(['A', 'B', 'C']));
    expect(routes(canvasMove(cycle, 'Z', { kind: 'edge', a: 'X', b: 'Y' }, false))).toEqual([
      'AB',
      'BA',
      'BC',
      'XZ',
      'ZY',
    ]);
    expect(canvasMove(cycle, 'A', { kind: 'free' }, false)).toBeNull();
  });

  it('keeps opaque occurrence keys distinct even when they contain separators', () => {
    const links: CanvasEdge[] = [['a/b', 'c']];
    expect(canvasMove(links, 'a', { kind: 'link', a: 'a', b: 'b/c' }, false)).toEqual([
      ['a/b', 'c'],
      ['a', 'b/c'],
    ]);
  });
});

describe('Dependency columns and stable rows', () => {
  it('keeps the two continuations of a join together above the other branch', () => {
    const keys = [...'ABCDEFGHI'];
    const edges = graph('AB', 'BC', 'BD', 'CE', 'DE', 'DF', 'EG', 'FH', 'EI');
    const initial = canvasLayout(keys, edges.slice(0, -1), new Map());
    const layout = canvasLayout(keys, edges, initial);
    expect(['G', 'I', 'H'].map((key) => layout.get(key)?.row)).toEqual([0, 1, 2]);
    expect(canvasLayout(keys, edges, layout)).toEqual(layout);
    expect(layout.get('F')?.row).toBe(layout.get('H')?.row);
  });
  it('packs two interleaved splits and joins into adjacent independent bands', () => {
    const keys = [...'AXBYCZDW'];
    const edges = graph('AB', 'AC', 'BD', 'CD', 'XY', 'XZ', 'YW', 'ZW');
    const layout = canvasLayout(keys, edges, new Map());
    expect(['B', 'C', 'Y', 'Z'].map((key) => layout.get(key)?.row)).toEqual([0, 1, 2, 3]);
    expect(['A', 'D', 'X', 'W'].map((key) => layout.get(key)?.row)).toEqual([0, 0, 2, 2]);
  });
  it('orders a shuffled fan-in from the join and preserves sibling order on ties', () => {
    const keys = [...'ABCDEF'];
    const edges = graph('AE', 'BF', 'CE', 'DF');
    const layout = canvasLayout(keys, edges, new Map());
    expect(['A', 'C', 'B', 'D'].map((key) => layout.get(key)?.row)).toEqual([0, 1, 2, 3]);
    expect(new Set([...layout.values()].map(({ col, row }) => `${col}-${row}`)).size).toBe(
      keys.length,
    );
  });
  it('keeps the same rows on refresh for uneven branches with and without a field order', () => {
    const keys = [...'ABCDEFGHIJKLMNOPQRST'];
    const edges = graph(
      'AB',
      'BC',
      'BD',
      'CE',
      'BF',
      'BG',
      'BH',
      'CI',
      'FJ',
      'JK',
      'FL',
      'LM',
      'KN',
      'GO',
      'CP',
      'NQ',
      'LR',
      'NS',
      'IT',
    );
    const order = (a: string, b: string) => (a.charCodeAt(0) % 4) - (b.charCodeAt(0) % 4);
    for (const options of [{}, { order }]) {
      const initial = canvasLayout(keys, edges, new Map(), options);
      expect(canvasLayout(keys, edges, initial, options)).toEqual(initial);
    }
  });
  it('uses the longest visible path, collapses duplicate appearances and keeps isolated cards', () => {
    const layout = canvasLayout(
      ['D', 'C', 'A', 'B', 'D', 'X'],
      graph('AD', 'BC', 'CD', 'AB', 'YA', 'DZ'),
      new Map(),
    );
    expect(Object.fromEntries(layout)).toEqual({
      A: { col: 0, row: 0 },
      B: { col: 1, row: 0 },
      C: { col: 2, row: 0 },
      D: { col: 3, row: 0 },
      X: { col: 0, row: 1 },
    });
  });

  it('keeps independent chains on separate rows even if their input order differs', () => {
    const chains = graph('AB', 'BC', 'XY', 'YZ');
    const keys = ['A', 'X', 'Y', 'B', 'Z', 'C'];
    const layout = canvasLayout(keys, chains, new Map());
    expect(keys.map((key) => layout.get(key)?.row)).toEqual([0, 1, 1, 0, 1, 0]);
    expect(canvasLayout([...keys].reverse(), chains, layout)).toEqual(layout);
    const inserted = canvasLayout([...keys, 'K'], graph('AK', 'KB', 'BC', 'XY', 'YZ'), layout);
    expect(inserted.get('K')).toEqual({ col: 1, row: 0 });
    expect(inserted.get('C')).toEqual({ col: 3, row: 0 });
    expect(inserted.get('Z')).toEqual({ col: 2, row: 1 });
  });

  it('keeps the neighboring chain straight when a new branch takes its middle cell', () => {
    const keys = ['A', 'B', 'C', 'X', 'Y', 'Z'];
    const edges = graph('AB', 'BC', 'XY', 'YZ');
    const initial = canvasLayout(keys, edges, new Map());
    const next = canvasLayout([...keys, 'P'], [...edges, ...graph('AP')], initial, {
      preferred: new Map([['P', 1]]),
    });
    expect(next.get('P')).toEqual({ col: 1, row: 1 });
    expect(keys.map((key) => next.get(key)?.row)).toEqual([0, 0, 0, 2, 2, 2]);
    expect(initial.get('X')?.row).toBe(1);
  });

  it('reserves the preferred row for a moving group without overwriting stationary cards', () => {
    const keys = ['A', 'B', 'X', 'Y', 'Z'];
    const chains = graph('AB', 'XY');
    const previous = canvasLayout(keys, chains, new Map());
    const moved = canvasLayout(keys, chains, previous, {
      preferred: new Map([
        ['X', 0],
        ['Y', 0],
      ]),
    });
    expect(moved.get('X')).toEqual({ col: 0, row: 0 });
    expect(moved.get('Y')).toEqual({ col: 1, row: 0 });
    expect(moved.get('Z')).toEqual({ col: 0, row: 2 });
    expect(moved.get('A')).toEqual({ col: 0, row: 1 });
    expect(moved.get('B')).toEqual({ col: 1, row: 1 });
    expect(previous.get('X')?.row).toBe(1);
    const above = canvasLayout(keys, chains, moved, { preferred: new Map([['Z', -1]]) });
    expect(above.get('Z')).toEqual({ col: 0, row: -1 });
  });

  it('groups a pre-existing cycle at one depth and ranks its downstream tasks normally', () => {
    const keys = ['A', 'B', 'C', 'D', 'E', 'F'];
    const result = canvasLayout(keys, graph('AB', 'BC', 'CB', 'CD', 'DE', 'FF'), new Map());
    expect(keys.map((key) => result.get(key)?.col)).toEqual([0, 1, 1, 2, 3, 0]);
    expect(result.get('B')?.row).not.toBe(result.get('C')?.row);
  });

  it('uses the vacated top row when moving the first branch down a row', () => {
    const keys = ['A', 'B', 'X', 'Y', 'Z'];
    const chains = graph('AB', 'XY');
    const previous = canvasLayout(keys, chains, new Map());
    const moved = canvasLayout(keys, chains, previous, {
      preferred: new Map([
        ['A', 1],
        ['B', 1],
      ]),
    });
    expect(keys.map((key) => moved.get(key)?.row)).toEqual([1, 1, 0, 0, 2]);
  });

  it('packs shuffled independent graphs to their peak widths without crossings', () => {
    const ids = Array.from({ length: 200 }, (_, i) => String(i));
    const keys = [...'abcdefghij'].flatMap((letter) => ids.map((id) => `${letter}${id}`));
    const edges: CanvasEdge[] = ids.flatMap((id) =>
      graph('ab', 'ac', 'ad', 'ae', 'bf', 'cg', 'dh', 'ei', 'fj', 'gj', 'hj', 'ij').map(
        ([a, b]) => [`${a}${id}`, `${b}${id}`] as const,
      ),
    );
    const slots = canvasLayout(keys, edges, new Map());
    const row = (key: string) => slots.get(key)?.row;
    const bands = ids.map((id) => [
      row(`a${id}`),
      row(`j${id}`),
      row(`b${id}`),
      row(`f${id}`),
      row(`e${id}`),
      row(`i${id}`),
    ]);
    expect(bands).toEqual(ids.map((_, i) => [4 * i, 4 * i, 4 * i, 4 * i, 4 * i + 3, 4 * i + 3]));
    expect(new Set([...slots.values()].map(({ row, col }) => `${row},${col}`)).size).toBe(2000);
  });

  it('handles deep dependency chains without recursive traversal', () => {
    const keys = Array.from({ length: 10_001 }, (_, i) => String(i));
    const edges: CanvasEdge[] = keys.slice(1).map((key, i) => [String(i), key]);
    expect(canvasTail(edges, '0').size).toBe(10_001);
    expect(canvasLayout(keys, edges, new Map()).get('10000')).toEqual({ col: 10000, row: 0 });
  });
});

describe('Initial canvas focus', () => {
  const slots = new Map([
    ['completed', { col: 0, row: 0 }],
    ['right', { col: 2, row: -1 }],
    ['blocked', { col: 0, row: 1 }],
    ['lower', { col: 1, row: 2 }],
    ['upper', { col: 1, row: 0 }],
  ]);
  const unfinished = (key: string) => key !== 'completed';

  it('prefers the leftmost actionable column and then its topmost task', () => {
    expect(canvasFocus(slots, unfinished, (key) => key === 'blocked')).toBe('upper');
  });

  it('falls back to the first unfinished task only when every one is blocked', () => {
    expect(canvasFocus(slots, unfinished, () => true)).toBe('blocked');
    expect(
      canvasFocus(
        slots,
        () => false,
        () => false,
      ),
    ).toBeUndefined();
    expect(canvasFocus(new Map(), unfinished, () => false)).toBeUndefined();
  });
});
