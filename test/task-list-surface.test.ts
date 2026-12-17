import { Platform } from 'obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TaskListSurface,
  type TaskListPresentation,
  type TaskRowMount,
} from '../src/panels/task-list/TaskListSurface';
import {
  buildTaskListRows,
  indexedRows,
  type TaskListRow,
} from '../src/panels/task-list/taskListRows';
import { LogicalScrollWindow } from '../src/panels/virtualization/logicalScrollWindow';
import { RowViewport } from '../src/panels/virtualization/rowViewport';
import {
  cssDeclarationsFor,
  deferred,
  expectDefined,
  freshContainer,
  loadPluginStyles,
  task,
} from './helpers';
import { taskViewportOwner } from './support/taskViewportOwner';
import { numericRowSource } from './support/virtualSurfaceAudit';
import { taskKeys } from './task-list-row-assertions';

const presentation: TaskListPresentation = {
  revision: 'layout:1',
  preserveAnchor: true,
  estimate: () => 48,
  measurementRevision: (row) => (row.kind === 'task' ? row.task.title : row.label),
};
function rows(count: number, prefix = 'Task') {
  return buildTaskListRows(
    Array.from({ length: count }, (_, line) =>
      task({ title: `${prefix} ${line}`, source: { filePath: 'n.md', line } }),
    ),
    { by: 'none' },
  );
}
function paneOptions(
  scroll: HTMLElement,
  options: { observePane: boolean; stagedMounts: 'detached' | undefined },
) {
  return {
    ...(options.observePane && { viewportInsetElement: scroll.createDiv() }),
    ...(options.stagedMounts !== undefined && { stagedMounts: options.stagedMounts }),
  };
}
function harness(
  clampWrites = false,
  sameHost = false,
  clampExtent = false,
  {
    viewportInset = 0,
    scrollReservePx = 0,
    stagedMounts,
    observePane = false,
  }: {
    viewportInset?: number;
    scrollReservePx?: number | 'interactive' | 'search' | 'timeline';
    stagedMounts?: 'detached';
    observePane?: boolean;
  } = {},
) {
  const scroll = freshContainer();
  document.body.append(scroll);
  Object.defineProperty(document, 'fonts', { value: new EventTarget(), configurable: true });
  const host = sameHost ? scroll : scroll.createDiv();
  const pane = paneOptions(scroll, { observePane, stagedMounts });
  let inset = viewportInset;
  const readInset = vi.fn(() => inset);
  const frames = new Map<number, FrameRequestCallback>();
  let next = 0;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    frames.set(++next, cb);
    return next;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    frames.delete(id);
  });
  const observed = new Set<Element>();
  let resize: ResizeObserverCallback | undefined;
  class Observer {
    constructor(callback: ResizeObserverCallback) {
      resize = callback;
    }
    observe(element: Element) {
      observed.add(element);
    }
    unobserve(element: Element) {
      observed.delete(element);
    }
    disconnect() {
      observed.clear();
    }
  }
  vi.stubGlobal('ResizeObserver', Observer);
  let height = 480;
  let width = 600;
  let top = 0;
  let origin = 0;
  host.getBoundingClientRect = () => ({ top: origin - top }) as DOMRect;
  scroll.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
  let onMeasure: ((key: string) => void) | undefined;
  let onLayoutRead: (() => void) | undefined;
  const frameRow = (element: HTMLElement): HTMLElement =>
    element.hasClass('abyss-virtual-row-frame')
      ? (expectDefined(element.firstElementChild) as HTMLElement)
      : element;
  const flowHeight = (element: HTMLElement): number => {
    if (element.hasClass('abyss-virtual-row-frame') && element.firstElementChild === null) return 0;
    if (
      element.hasClass('abyss-virtual-row-frame-clipped') ||
      element.hasClass('abyss-virtual-row-spacer')
    )
      return Number.parseFloat(element.style.getPropertyValue('--abyss-virtual-row-height'));
    return heights.get(frameRow(element).dataset['key'] ?? '') ?? 48;
  };
  const writes = vi.fn((value: number) => {
    const style = window.getComputedStyle(host);
    const padding = [style.paddingTop, style.paddingBottom].reduce((sum, value) => {
      const pixels = Number.parseFloat(value);
      return sum + (Number.isFinite(pixels) ? pixels : 0);
    }, 0);
    const extent = Array.from(host.children).reduce((sum, child) => {
      const element = child as HTMLElement;
      return sum + flowHeight(element);
    }, 0);
    top = clampWrites ? Math.max(0, Math.min(value, origin + padding + extent - height)) : value;
  });
  const nativeExtent = (): number =>
    Array.from(host.children).reduce((sum, child) => {
      const row = child as HTMLElement;
      return sum + flowHeight(row);
    }, origin);
  Object.defineProperties(scroll, {
    clientHeight: {
      get: () => {
        onLayoutRead?.();
        return height;
      },
    },
    scrollHeight: { get: nativeExtent, configurable: true },
    scrollTop: {
      get: () => {
        if (clampExtent) top = Math.max(0, Math.min(top, nativeExtent() - height));
        return top;
      },
      set: writes,
      configurable: true,
    },
  });
  Object.defineProperty(host, 'clientWidth', {
    get: () => {
      onLayoutRead?.();
      return width;
    },
  });
  const heights = new Map<string, number>();
  const destroyed: string[] = [];
  const mount = vi.fn((container: HTMLElement, row: TaskListRow) => {
    const element = container.createDiv();
    const label = element.createSpan({ text: row.kind === 'task' ? row.task.title : row.label });
    element.dataset['key'] = row.key;
    element.tabIndex = -1;
    element.getBoundingClientRect = () => {
      onMeasure?.(row.key);
      const padding = Number.parseFloat(window.getComputedStyle(host).paddingTop);
      let y = origin + host.clientTop + (Number.isFinite(padding) ? padding : 0) - top;
      for (const child of host.children) {
        if (child.contains(element)) break;
        const sibling = child as HTMLElement;
        y += flowHeight(sibling);
      }
      const offset = Number.parseFloat(
        element.style.getPropertyValue('--abyss-virtual-row-offset'),
      );
      y += Number.isFinite(offset) ? offset : 0;
      const rowHeight = heights.get(row.key) ?? 48;
      return {
        height: rowHeight,
        width,
        top: y,
        bottom: y + rowHeight,
        left: 0,
        right: width,
        x: 0,
        y,
        toJSON: () => ({}),
      };
    };
    return {
      element,
      update: (nextRow: TaskListRow) => {
        label.textContent = nextRow.kind === 'task' ? nextRow.task.title : nextRow.label;
      },
      destroy: () => {
        destroyed.push(row.key);
        element.remove();
      },
    };
  });
  const reportFailure = vi.fn();
  const mountedChanged = vi.fn();
  const surface = new TaskListSurface(
    {
      viewportInset: readInset,
      ...pane,
      host,
      scroll,
      mount,
      mountedChanged,
      reportFailure,
    },
    scrollReservePx,
  );
  return {
    host,
    axis: pane.viewportInsetElement,
    readInset,
    inset(value: number) {
      inset = value;
    },
    style(
      property:
        | 'paddingTop'
        | 'paddingBottom'
        | 'paddingLeft'
        | 'paddingRight'
        | 'marginLeft'
        | 'marginRight'
        | 'fontWeight'
        | 'fontStyle'
        | 'letterSpacing',
      value: string,
      element = host,
    ) {
      element.style[property] = value;
    },
    scroll,
    surface,
    mount,
    destroyed,
    heights,
    writes,
    observed,
    frames,
    reportFailure,
    mountedChanged,
    onMeasure(callback: ((key: string) => void) | undefined) {
      onMeasure = callback;
    },
    onLayoutRead(callback: () => void) {
      onLayoutRead = callback;
    },
    resizeCallback: () => expectDefined(resize),
    origin(value: number) {
      origin = value;
    },
    scrollTo(value: number) {
      top = value;
      scroll.dispatchEvent(new Event('scroll'));
    },
    size(w: number, h: number) {
      width = w;
      height = h;
    },
    resize() {
      resize?.([], {} as ResizeObserver);
    },
    frame(time = 0) {
      const pending = [...frames.values()];
      frames.clear();
      for (const cb of pending) cb(time);
    },
    pending: () => frames.size,
  };
}
/** The child keeps its natural box; preceding frames determine the visible sibling position. */
function pendingHarness() {
  const h = harness();
  const ready = new Set<string>();
  const live = new Set<string>();
  const actual = new Map<string, number>();
  const original = expectDefined(h.mount.getMockImplementation());
  const rowHeight = (key: string): number =>
    actual.get(key) ?? [40, 96, 152][Number(key.split(':')[1]) % 3] ?? 40;
  h.mount.mockImplementation((host, row) => {
    live.add(row.key);
    h.heights.set(row.key, 16);
    const mount = original(host, row);
    return {
      ...mount,
      measurementReady: () => ready.has(row.key),
      destroy: () => {
        live.delete(row.key);
        ready.delete(row.key);
        mount.destroy();
      },
    };
  });
  const resolve = (key: string): void => {
    ready.add(key);
    h.heights.set(key, rowHeight(key));
  };
  const settle = (): void => {
    for (const key of live) resolve(key);
    h.surface.refreshMeasurements();
    h.frame();
  };
  const warm = (): void => {
    h.surface.update(rows(100), { ...presentation, estimate: () => 64 });
    for (let position = 0; position < 4300; position += 300) {
      h.scrollTo(position);
      h.frame();
      for (let round = 0; round < 3; round++) settle();
    }
    h.scrollTo(1904);
    h.frame();
    for (let round = 0; round < 3; round++) settle();
  };
  return { ...h, ready, live, actual, resolve, settle, warm };
}

function coldTopHarness(count = 100, pinPrefix = false) {
  const h = pendingHarness();
  h.surface.update(rows(count), { ...presentation, estimate: () => 64 });
  for (const key of h.live) {
    h.actual.set(key, 36);
    const index = Number(key.split(':')[1]);
    if (index < 4 || index >= 7) h.resolve(key);
  }
  h.surface.refreshMeasurements();
  h.frame();
  const releasePrefix = pinPrefix ? h.surface.pin('n.md:0') : () => {};
  h.scrollTo(535);
  h.frame();
  for (let round = 0; round < 2; round++) {
    for (const key of h.live) h.actual.set(key, 36);
    h.settle();
  }
  expect(h.surface.element('n.md:4')).toBeUndefined();
  const survivor = expectDefined(h.surface.element('n.md:7'));
  h.scrollTo(175.28125);
  const before = survivor.getBoundingClientRect().top;
  expect(before).toBe(160.71875);
  h.writes.mockClear();
  h.frame();
  expect(survivor.getBoundingClientRect().top).toBe(before);
  expect(h.writes).not.toHaveBeenCalled();
  return { ...h, survivor, before, releasePrefix };
}

describe('pending row physical extent', () => {
  it('keeps an established visible sibling stationary when fresh top rows are synchronously measurable', () => {
    const h = harness();
    for (let index = 0; index < 100; index++) h.heights.set(`n.md:${index}`, 36);
    h.scrollTo(535);
    h.surface.update(rows(100), {
      ...presentation,
      estimate: (row) => {
        const index = Number(row.key.split(':')[1]);
        return index >= 4 && index <= 6 ? 64 : 36;
      },
    });
    expect(h.surface.element('n.md:4')).toBeUndefined();
    const survivor = expectDefined(h.surface.element('n.md:7'));
    h.scrollTo(175.28125);
    const before = survivor.getBoundingClientRect().top;
    expect(before).toBe(160.71875);
    h.writes.mockClear();
    h.frame();
    expect(h.surface.element('n.md:7')).toBe(survivor);
    expect(survivor.getBoundingClientRect().top).toBe(before);
    expect(h.scroll.scrollTop).toBe(91.28125);
    expect(h.reportFailure).not.toHaveBeenCalled();
    h.surface.destroy();
  });

  it.each([
    { first: [4, 5], second: [6], pinPrefix: false },
    { first: [6], second: [4, 5], pinPrefix: false },
    { first: [4, 5], second: [6], pinPrefix: true },
  ])(
    'retains established ink through staggered receipts $first then $second (offscreen pin=$pinPrefix)',
    async ({ first, second, pinPrefix }) => {
      const h = coldTopHarness(100, pinPrefix);
      h.actual.set('n.md:4', 83.171875);
      h.actual.set('n.md:5', 211.6875);
      h.actual.set('n.md:6', 53.09375);
      for (const index of [0, 1, 2, 3, ...first]) h.resolve(`n.md:${index}`);
      h.surface.refreshMeasurements();
      await Promise.resolve();
      expect(h.survivor.getBoundingClientRect().top).toBe(h.before);
      for (const index of second) h.resolve(`n.md:${index}`);
      h.surface.refreshMeasurements();
      // Both receipts complete before another animation callback or browser paint.
      await Promise.resolve();
      expect(h.survivor.getBoundingClientRect().top).toBe(h.before);
      expect(h.scroll.scrollTop).toBe(331.234375);
      expect(h.surface.element('n.md:7')).toBe(h.survivor);
      // With the cohort fully settled, ordinary fractional row-offset policy still wins.
      h.actual.set('n.md:5', 227.6875);
      h.resolve('n.md:5');
      h.writes.mockClear();
      h.surface.refreshMeasurements();
      await Promise.resolve();
      expect(h.scroll.scrollTop).toBe(331.234375);
      expect(h.survivor.getBoundingClientRect().top).toBe(h.before + 16);
      expect(h.writes).not.toHaveBeenCalled();
      expect(h.reportFailure).not.toHaveBeenCalled();
      h.releasePrefix();
      h.surface.destroy();
    },
  );

  it('keeps an explicit visible reveal ahead of the settled-visible fallback', () => {
    const h = coldTopHarness();
    for (const key of h.live) {
      h.actual.set(key, 36);
      h.resolve(key);
    }
    const target = h.surface.element('n.md:8');
    expect(h.surface.reveal('n.md:8')).toBe(target);
    expect(h.scroll.scrollTop).toBe(175.28125);
    expect(h.writes).not.toHaveBeenCalled();
    expect(h.reportFailure).not.toHaveBeenCalled();
    h.surface.destroy();
  });

  it('bounds settled-visible anchor lookup and natural geometry reads to mounted rows', async () => {
    const h = coldTopHarness(10_000);
    const bounds = vi.spyOn(RowViewport.prototype, 'rowBounds');
    const measure = vi.fn();
    h.onMeasure(measure);
    const mounted = h.surface.mountedKeys().length;
    for (const key of h.live) {
      h.actual.set(key, 36);
      h.resolve(key);
    }
    h.surface.refreshMeasurements();
    await Promise.resolve();
    expect(bounds.mock.calls.length).toBeLessThanOrEqual(8 * mounted);
    expect(measure.mock.calls.length).toBeLessThanOrEqual(mounted);
    expect(h.survivor.getBoundingClientRect().top).toBe(h.before);
    expect(h.scroll.scrollTop).toBe(91.28125);
    expect(h.reportFailure).not.toHaveBeenCalled();
    h.surface.destroy();
  });

  it.each(['source', 'adoption', 'destruction'] as const)(
    'retires a selected settled-visible anchor when measurement changes the %s',
    async (change) => {
      const h = coldTopHarness();
      const owner = change === 'adoption' ? taskViewportOwner() : undefined;
      let invalidated = false;
      h.onMeasure(() => {
        if (invalidated) return;
        invalidated = true;
        if (change === 'source') h.surface.update(rows(1), presentation);
        else if (owner !== undefined) owner.doc.body.append(h.scroll);
        else h.surface.destroy();
      });
      for (const key of h.live) {
        h.actual.set(key, 36);
        h.resolve(key);
      }
      h.surface.refreshMeasurements();
      await Promise.resolve();
      expect(invalidated).toBe(true);
      expect(h.writes.mock.calls).not.toContainEqual([91.28125]);
      expect(h.reportFailure).not.toHaveBeenCalled();
      h.surface.destroy();
      owner?.destroy();
    },
  );

  it('keeps the logical anchor when no previously settled visible row is available', async () => {
    const h = pendingHarness();
    h.surface.update(rows(100), { ...presentation, estimate: () => 64 });
    h.scrollTo(175.28125);
    h.frame();
    for (const key of h.live) {
      h.actual.set(key, 36);
      h.resolve(key);
    }
    h.surface.refreshMeasurements();
    await Promise.resolve();
    expect(h.scroll.scrollTop).toBe(119.28125);
    expect(h.reportFailure).not.toHaveBeenCalled();
    h.surface.destroy();
  });

  it('preserves an explicit source-update anchor ahead of the settled-visible fallback', () => {
    const h = coldTopHarness();
    for (const key of h.live) {
      h.actual.set(key, 36);
      h.resolve(key);
    }
    h.surface.update(rows(100), { ...presentation, estimate: () => 64 });
    expect(h.scroll.scrollTop).toBe(175.28125);
    expect(h.survivor.getBoundingClientRect().top).toBe(76.71875);
    expect(h.writes).not.toHaveBeenCalled();
    expect(h.reportFailure).not.toHaveBeenCalled();
    h.surface.destroy();
  });

  it('keeps an established visible sibling stationary when cold pending rows occupy the logical top anchor', async () => {
    const h = coldTopHarness();
    const { survivor, before } = h;
    for (const key of h.live) {
      h.actual.set(key, 36);
      h.resolve(key);
    }
    h.surface.refreshMeasurements();
    await Promise.resolve();
    expect(h.surface.element('n.md:7')).toBe(survivor);
    expect(survivor.getBoundingClientRect().top).toBe(before);
    expect(h.scroll.scrollTop).toBe(91.28125);
    expect(h.writes.mock.calls).toEqual([[91.28125]]);
    expect(h.reportFailure).not.toHaveBeenCalled();
    h.surface.destroy();
  });

  it.each([
    [16, 17],
    [17, 16],
  ])(
    'keeps a retained visible sibling stationary through cached refill receipts %s then %s',
    (first, second) => {
      const h = pendingHarness();
      h.warm();
      const anchor = expectDefined(h.surface.element('n.md:18'));
      h.scrollTo(1727);
      const before = anchor.getBoundingClientRect().top;
      expect(before).toBe(1);
      h.writes.mockClear();
      h.frame();
      expect(anchor.getBoundingClientRect().top).toBe(1);
      expect(h.surface.mountedKeys().filter((key) => !h.ready.has(key))).toEqual([
        'n.md:16',
        'n.md:17',
      ]);
      for (const index of [first, second]) {
        h.resolve(`n.md:${index}`);
        // A receipt alone must not release physical extent ahead of model reconciliation.
        expect(anchor.getBoundingClientRect().top).toBe(1);
        h.surface.refreshMeasurements();
        h.frame();
        expect(anchor.getBoundingClientRect().top).toBe(1);
      }
      expect(h.surface.element('n.md:18')).toBe(anchor);
      expect(h.scroll.scrollTop).toBe(1727);
      expect(h.writes).not.toHaveBeenCalled();
      // Equal cached measurements still release the reservation and restore natural flow.
      h.heights.set('n.md:16', 100);
      expect(anchor.getBoundingClientRect().top).toBe(5);
      expect(h.reportFailure).not.toHaveBeenCalled();
      h.surface.destroy();
    },
  );

  it('commits a changed cached height and its scroll compensation with reservation release', () => {
    const h = pendingHarness();
    h.warm();
    const anchor = expectDefined(h.surface.element('n.md:18'));
    h.scrollTo(1727);
    h.frame();
    expect(anchor.getBoundingClientRect().top).toBe(1);
    h.actual.set('n.md:16', 136);
    h.resolve('n.md:16');
    expect(anchor.getBoundingClientRect().top).toBe(1);
    h.writes.mockClear();
    h.surface.refreshMeasurements();
    h.frame();
    expect(h.scroll.scrollTop).toBe(1767);
    expect(anchor.getBoundingClientRect().top).toBe(1);
    expect(h.writes.mock.calls).toEqual([[1767]]);
    h.resolve('n.md:17');
    h.surface.refreshMeasurements();
    h.frame();
    expect(anchor.getBoundingClientRect().top).toBe(1);
    expect(h.reportFailure).not.toHaveBeenCalled();
    h.surface.destroy();
  });

  it('reserves cold estimates, excludes provisional reads, and measures the natural ready child', () => {
    const h = pendingHarness();
    h.surface.update(rows(100), { ...presentation, estimate: () => 64 });
    h.scrollTo(128);
    h.frame();
    const anchor = expectDefined(h.surface.element('n.md:2'));
    expect(anchor.getBoundingClientRect().top).toBe(0);
    const reads: string[] = [];
    h.onMeasure((key) => {
      reads.push(key);
    });
    h.surface.refreshMeasurements();
    h.frame();
    expect(reads).toEqual([]);
    h.actual.set('n.md:0', 96);
    h.resolve('n.md:0');
    h.surface.refreshMeasurements();
    h.frame();
    expect(reads).toEqual(['n.md:0']);
    expect(h.scroll.scrollTop).toBe(160);
    expect(anchor.getBoundingClientRect().top).toBe(0);
    expect(h.reportFailure).not.toHaveBeenCalled();
    h.surface.destroy();
  });

  it('batches reservation release writes without forcing layout between ready rows', async () => {
    const h = pendingHarness();
    h.surface.update(rows(100), { ...presentation, estimate: () => 64 });
    let dirty = false;
    let flushes = 0;
    let releases = 0;
    // A changed frame class invalidates layout; the next actual host size read forces it.
    for (const frame of h.host.querySelectorAll<HTMLElement>('.abyss-virtual-row-frame')) {
      const remove = frame.classList.remove.bind(frame.classList);
      vi.spyOn(frame.classList, 'remove').mockImplementation((...tokens) => {
        const before = frame.className;
        remove(...tokens);
        if (frame.className !== before && tokens.includes('abyss-virtual-row-frame-clipped')) {
          releases++;
          dirty = true;
        }
      });
    }
    h.onLayoutRead(() => {
      if (dirty) {
        flushes++;
        dirty = false;
      }
    });
    for (const key of h.live) {
      h.actual.set(key, 64);
      h.resolve(key);
    }
    const last = expectDefined(h.surface.element('n.md:10'));
    h.surface.refreshMeasurements();
    await Promise.resolve();
    expect(releases).toBe(11);
    expect(flushes).toBe(1);
    expect(last.getBoundingClientRect().top).toBe(640);
    expect(h.reportFailure).not.toHaveBeenCalled();
    h.surface.destroy();
  });

  it.each(['source', 'hidden', 'adopted', 'destroyed'] as const)(
    'keeps readiness callback admission when batched checks change the %s',
    async (change) => {
      const h = pendingHarness();
      const original = expectDefined(h.mount.getMockImplementation());
      const owner = change === 'adopted' ? taskViewportOwner() : undefined;
      let armed = false;
      let invalidated = false;
      h.mount.mockImplementation((host, row) => {
        const mount: ReturnType<typeof original> & TaskRowMount = original(host, row);
        return {
          ...mount,
          measurementReady: () => {
            if (armed && row.key === 'n.md:2') {
              armed = false;
              invalidated = true;
              if (change === 'source') h.surface.update(rows(1), presentation);
              else if (change === 'hidden') h.size(0, 0);
              else if (owner !== undefined) owner.doc.body.append(h.scroll);
              else h.surface.destroy();
            }
            return mount.measurementReady?.() ?? true;
          },
        };
      });
      h.surface.update(rows(100), { ...presentation, estimate: () => 64 });
      const old = expectDefined(h.surface.element('n.md:1'));
      const oldFrame = expectDefined(old.parentElement);
      for (const key of h.live) h.resolve(key);
      armed = true;
      h.writes.mockClear();
      h.surface.refreshMeasurements();
      await Promise.resolve();
      expect(invalidated).toBe(true);
      if (change === 'source') {
        expect(h.surface.rows.rowCount).toBe(1);
        expect(oldFrame.isConnected).toBe(false);
        expect(h.host.querySelectorAll('.abyss-virtual-row-frame')).toHaveLength(1);
      } else if (change === 'destroyed') expect(oldFrame.isConnected).toBe(false);
      else expect(oldFrame.hasClass('abyss-virtual-row-frame-clipped')).toBe(true);
      expect(h.writes).not.toHaveBeenCalled();
      expect(h.reportFailure).not.toHaveBeenCalled();
      h.surface.destroy();
      owner?.destroy();
    },
  );

  it.each([53.09375, 158.828125])(
    'commits a cold %s px receipt before the first paint without waiting for another frame',
    async (height) => {
      const h = pendingHarness();
      h.surface.update(rows(100), { ...presentation, estimate: () => 64 });
      for (const key of h.live) h.actual.set(key, 64);
      h.settle();
      h.scrollTo(400);
      h.frame();
      const first = expectDefined(h.surface.element('n.md:11'));
      const next = expectDefined(h.surface.element('n.md:12'));
      h.actual.set('n.md:11', height);
      h.actual.set('n.md:12', height);
      h.resolve('n.md:11');
      h.resolve('n.md:12');
      h.surface.refreshMeasurements();
      // Browsers drain receipt microtasks before painting; no next animation frame has run.
      await Promise.resolve();
      expect(first.getBoundingClientRect().top).toBe(304);
      expect(next.getBoundingClientRect().top).toBe(304 + height);
      expect(h.scroll.scrollTop).toBe(400);
      expect(h.reportFailure).not.toHaveBeenCalled();
      h.surface.destroy();
    },
  );

  it('coalesces receipt refreshes and leaves reentrant demand to the next native frame', async () => {
    const h = pendingHarness();
    h.surface.update(rows(100), { ...presentation, estimate: () => 64 });
    for (const key of h.live) h.actual.set(key, 64);
    h.settle();
    // Drain the initial receipt notification before observing the next commit.
    await Promise.resolve();
    h.scrollTo(400);
    h.frame();
    h.actual.set('n.md:11', 53.09375);
    h.resolve('n.md:11');
    const reads: string[] = [];
    h.onMeasure((key) => {
      reads.push(key);
    });
    h.mountedChanged.mockImplementation(() => {
      h.surface.refreshMeasurements();
    });
    h.surface.refreshMeasurements();
    h.surface.refreshMeasurements();
    h.surface.refreshMeasurements();
    await Promise.resolve();
    const committedReads = [...reads];
    expect(reads.length).toBeGreaterThan(0);
    expect(new Set(reads).size).toBe(reads.length);
    expect(h.pending()).toBe(1);
    await Promise.resolve();
    expect(reads).toEqual(committedReads);
    expect(h.reportFailure).not.toHaveBeenCalled();
    h.surface.destroy();
  });

  it.each(['accept', 'veto'] as const)(
    'preserves focus and native ownership for a prepaint measurement %s',
    async (receipt) => {
      const h = pendingHarness();
      h.warm();
      h.scrollTo(1727);
      h.frame();
      const anchor = expectDefined(h.surface.element('n.md:18'));
      const input = anchor.createEl('input');
      input.value = 'retained edit';
      input.focus({ preventScroll: true });
      let expected = 1727;
      const afterWrite = vi.fn((top: number) => {
        expected = top;
      });
      const release = h.surface.pin('n.md:18', undefined, {
        beforeWrite: (top) => top === expected,
        afterWrite,
      });
      h.actual.set('n.md:16', 136);
      h.resolve('n.md:16');
      h.surface.refreshMeasurements();
      if (receipt === 'veto') h.scrollTo(1717);
      h.writes.mockClear();
      await Promise.resolve();
      expect(document.activeElement).toBe(input);
      expect(input.value).toBe('retained edit');
      expect(h.surface.element('n.md:18')).toBe(anchor);
      if (receipt === 'accept') {
        expect(anchor.getBoundingClientRect().top).toBe(1);
        expect(h.scroll.scrollTop).toBe(1767);
        expect(expected).toBe(1767);
        expect(afterWrite).toHaveBeenLastCalledWith(1767);
      } else {
        expect(h.scroll.scrollTop).toBe(1717);
        expect(h.writes).not.toHaveBeenCalled();
        expect(afterWrite).not.toHaveBeenCalled();
      }
      expect(h.reportFailure).not.toHaveBeenCalled();
      release();
      h.surface.destroy();
    },
  );

  it.each(['removed', 'destroyed', 'suspended', 'adopted'] as const)(
    'retires queued measurement authority when its surface is %s before the microtask checkpoint',
    async (change) => {
      const h = pendingHarness();
      h.surface.update(rows(100), { ...presentation, estimate: () => 64 });
      h.resolve('n.md:0');
      h.surface.refreshMeasurements();
      const owner = change === 'adopted' ? taskViewportOwner() : undefined;
      if (change === 'removed') h.surface.update(rows(0), presentation);
      else if (change === 'destroyed') h.surface.destroy();
      else if (change === 'suspended') h.surface.suspend();
      else if (owner !== undefined) {
        owner.doc.body.append(h.scroll);
        h.surface.refreshMeasurements();
      }
      const reads: string[] = [];
      h.onMeasure((key) => {
        reads.push(key);
      });
      h.writes.mockClear();
      await Promise.resolve();
      expect(reads).toEqual([]);
      expect(h.writes).not.toHaveBeenCalled();
      expect(h.reportFailure).not.toHaveBeenCalled();
      h.surface.destroy();
      owner?.destroy();
    },
  );

  it('keeps extent and surviving rows stable during a downward cached refill', () => {
    const h = pendingHarness();
    h.warm();
    const anchor = expectDefined(h.surface.element('n.md:26'));
    const extent = h.scroll.scrollHeight;
    h.scrollTo(2410);
    const before = anchor.getBoundingClientRect().top;
    h.writes.mockClear();
    h.frame();
    expect(anchor.getBoundingClientRect().top).toBe(before);
    expect(h.scroll.scrollHeight).toBe(extent);
    expect(h.surface.mountedKeys().some((key) => !h.ready.has(key))).toBe(true);
    h.settle();
    expect(anchor.getBoundingClientRect().top).toBe(before);
    expect(h.scroll.scrollHeight).toBe(extent);
    expect(h.surface.element('n.md:26')).toBe(anchor);
    expect(h.writes).not.toHaveBeenCalled();
    expect(h.reportFailure).not.toHaveBeenCalled();
    h.surface.destroy();
  });

  it('keeps synchronous variable-height rows in natural flow', () => {
    const h = harness();
    h.heights.set('n.md:0', 40);
    h.heights.set('n.md:1', 96);
    h.heights.set('n.md:2', 152);
    h.surface.update(rows(100), presentation);
    const third = expectDefined(h.surface.element('n.md:2'));
    expect(third.getBoundingClientRect().top).toBe(136);
    h.heights.set('n.md:0', 64);
    expect(third.getBoundingClientRect().top).toBe(160);
    h.surface.refreshMeasurements();
    h.frame();
    expect(third.getBoundingClientRect().top).toBe(160);
    expect(h.reportFailure).not.toHaveBeenCalled();
    h.surface.destroy();
  });

  it('uses new layout estimates while pending and releases a settled reservation after resize', () => {
    const h = pendingHarness();
    const source = rows(100);
    h.surface.update(source, { ...presentation, estimate: () => 64 });
    h.size(300, 480);
    h.surface.update(source, { ...presentation, estimate: () => 80 });
    const second = expectDefined(h.surface.element('n.md:1'));
    expect(second.getBoundingClientRect().top).toBe(80);
    h.actual.set('n.md:0', 104);
    h.resolve('n.md:0');
    expect(second.getBoundingClientRect().top).toBe(80);
    h.resize();
    h.frame();
    expect(second.getBoundingClientRect().top).toBe(104);
    h.heights.set('n.md:0', 120);
    expect(second.getBoundingClientRect().top).toBe(120);
    expect(h.reportFailure).not.toHaveBeenCalled();
    h.surface.destroy();
  });

  it('retires pending frames on eviction and document adoption before remounting current rows', () => {
    const h = pendingHarness();
    h.warm();
    h.scrollTo(1727);
    h.frame();
    const evicted = expectDefined(h.surface.element('n.md:16'));
    const evictedFrame = expectDefined(evicted.parentElement);
    h.scrollTo(4000);
    h.frame();
    expect(evictedFrame.isConnected).toBe(false);
    h.scrollTo(1727);
    h.frame();
    const remounted = expectDefined(h.surface.element('n.md:16'));
    expect(remounted).not.toBe(evicted);
    const owner = taskViewportOwner();
    owner.doc.body.append(h.scroll);
    h.surface.refreshMeasurements();
    owner.flush();
    const adopted = expectDefined(h.surface.element('n.md:16'));
    expect(adopted).not.toBe(remounted);
    expect(adopted.ownerDocument).toBe(owner.doc);
    const next = expectDefined(h.surface.element('n.md:17'));
    expect(next.getBoundingClientRect().top - adopted.getBoundingClientRect().top).toBe(64);
    h.actual.set('n.md:16', 96);
    h.resolve('n.md:16');
    h.surface.refreshMeasurements();
    owner.flush();
    expect(next.getBoundingClientRect().top - adopted.getBoundingClientRect().top).toBe(96);
    expect(h.reportFailure).not.toHaveBeenCalled();
    h.surface.destroy();
    expect(owner.frames.size).toBe(0);
    expect(owner.observers.every(({ elements }) => elements.size === 0)).toBe(true);
    owner.destroy();
  });

  it('composes pending extent with compressed-window clipping and sparse focus parking', () => {
    const h = pendingHarness();
    h.surface.update(hugeRows(), hugePresentation);
    const first = expectDefined(h.surface.element('number:0'));
    const input = first.createEl('input');
    input.focus({ preventScroll: true });
    const release = h.surface.pin('number:0');
    pointer(h.scroll);
    h.scrollTo(999520);
    h.frame();
    const end = expectDefined(h.surface.element('number:9999999'));
    expect(end.getBoundingClientRect().top).toBe(432);
    expect(h.scroll.scrollHeight).toBe(1_000_000);
    expect(first.hasClass('abyss-virtual-row-parked')).toBe(true);
    h.actual.set('number:0', 300_000);
    h.resolve('number:0');
    h.surface.refreshMeasurements();
    h.frame();
    expect(end.getBoundingClientRect().top).toBe(432);
    expect(h.scroll.scrollHeight).toBe(1_000_000);
    expect(first.getBoundingClientRect().height).toBe(300_000);
    expect(document.activeElement).toBe(input);
    expect(h.surface.mountedKeys().length).toBeLessThan(30);
    expect(h.reportFailure).not.toHaveBeenCalled();
    release();
    h.surface.destroy();
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.empty();
});

describe('surface transaction admission', () => {
  it('bounds size reads in a retained 10,000-row window without skipping measurements', () => {
    const h = harness(false, true);
    const counts = { widths: 0, heights: 0, rects: 0, mounts: 0, updates: 0, destroys: 0 };
    // Keep the numeric diagnostic independent of rich card and hydration costs.
    const host = h.host.createDiv();
    Object.defineProperties(host, {
      clientWidth: {
        get: () => {
          counts.widths++;
          return 700;
        },
      },
      clientHeight: {
        get: () => {
          counts.heights++;
          return 900;
        },
      },
      scrollHeight: { get: () => 640000 },
    });
    const surface = new TaskListSurface<number>({
      host,
      scroll: host,
      mount: (container) => {
        counts.mounts++;
        const element = container.createDiv();
        element.getBoundingClientRect = () => {
          counts.rects++;
          return { height: 64 } as DOMRect;
        };
        return {
          element,
          update: () => {
            counts.updates++;
          },
          destroy: () => {
            counts.destroys++;
            element.remove();
          },
        };
      },
      mountedChanged: () => {},
      reportFailure: (error) => {
        throw error;
      },
    });
    const list = indexedRows(
      Array.from({ length: 10000 }, (_, n) => ({
        kind: 'task' as const,
        key: String(n),
        taskKey: String(n),
        task: n,
      })),
    );
    const reset = () => {
      for (const key of Object.keys(counts) as Array<keyof typeof counts>) counts[key] = 0;
    };
    surface.update(list, {
      revision: 'fixed',
      preserveAnchor: true,
      estimate: () => 64,
      measurementRevision: () => '',
    });
    const initial = { ...counts };
    reset();
    host.scrollTop = 5000;
    host.dispatchEvent(new Event('scroll'));
    h.frame();
    const disjoint = { ...counts };
    const priorKeys = surface.mountedKeys();
    const priorElements = priorKeys.map((key) => surface.element(key));
    reset();
    host.scrollTop = 5001;
    host.dispatchEvent(new Event('scroll'));
    h.frame();
    expect(initial.mounts).toBeGreaterThan(0);
    expect(disjoint.mounts).toBeGreaterThan(0);
    expect(disjoint.destroys).toBe(initial.mounts);
    expect(surface.mountedKeys()).toEqual(priorKeys);
    expect(priorKeys.map((key) => surface.element(key))).toEqual(priorElements);
    expect(counts.mounts + counts.updates + counts.destroys).toBe(0);
    expect(counts.rects).toBe(priorKeys.length);
    expect(counts.widths).toBeLessThanOrEqual(40);
    expect(counts.heights).toBeLessThanOrEqual(40);
    surface.destroy();
    h.surface.destroy();
  });

  it.each([false, true])(
    'retires a mount hidden by its callback even if cleanup restores geometry: %s',
    (restore) => {
      const h = harness();
      const mount = expectDefined(h.mount.getMockImplementation());
      h.mount.mockImplementationOnce((host, row) => {
        const result = mount(host, row);
        h.size(0, 0);
        return {
          ...result,
          destroy: () => {
            result.destroy();
            if (restore) h.size(600, 480);
          },
        };
      });
      h.surface.update(rows(100), presentation);
      expect(h.mount).toHaveBeenCalledTimes(1);
      expect(h.surface.mountedKeys()).toEqual([]);
      expect(h.writes).not.toHaveBeenCalled();
      h.size(600, 480);
      h.surface.resume();
      expect(h.surface.element('n.md:0')?.isConnected).toBe(true);
      expect(h.reportFailure).not.toHaveBeenCalled();
      h.surface.destroy();
    },
  );

  it.each([
    ['update', 0],
    ['destroy', 0],
    ['destroy', 400],
  ] as const)(
    'stops row work when a retained mount %s hides the surface with reserve %s',
    (operation, scrollReservePx) => {
      const h = harness(false, false, false, { scrollReservePx });
      h.surface.update(rows(100), presentation);
      const mounts = h.mount.mock.results.map(
        (result) => result.value as ReturnType<typeof h.mount>,
      );
      const calls = mounts.map((mount) => {
        const original = mount[operation];
        return vi.spyOn(mount, operation).mockImplementation((row?: TaskListRow) => {
          if (operation === 'update') original(expectDefined(row));
          else (original as () => void)();
          h.size(0, 0);
        });
      });
      h.writes.mockClear();
      if (operation === 'update') h.surface.update(rows(100), { ...presentation, revision: 'new' });
      else {
        h.scrollTo(3000);
        h.frame();
      }
      expect(calls.reduce((sum, call) => sum + call.mock.calls.length, 0)).toBe(1);
      expect(h.writes).not.toHaveBeenCalled();
      for (const call of calls) call.mockRestore();
      h.size(600, 480);
      h.surface.resume();
      expect(h.surface.reveal('n.md:99')?.textContent).toBe('Task 99');
      expect(h.reportFailure).not.toHaveBeenCalled();
      h.surface.destroy();
    },
  );

  it.each(['update', 'rebind'] as const)(
    'preserves a source installed by %s eviction cleanup',
    (operation) => {
      const h = harness();
      h.surface.update(rows(3), presentation);
      const retiring = expectDefined(
        h.mount.mock.results[operation === 'update' ? 2 : 0]?.value,
      ) as ReturnType<typeof h.mount>;
      const destroy = retiring.destroy;
      let replacement: HTMLElement | undefined;
      vi.spyOn(retiring, 'destroy').mockImplementationOnce(() => {
        destroy();
        h.surface.update(rows(4), presentation);
        replacement = h.surface.element('n.md:3');
        h.mountedChanged.mockClear();
      });
      if (operation === 'update') h.surface.update(rows(2), presentation);
      else {
        h.surface.suspend();
        h.surface.resume();
      }
      expect(replacement?.isConnected).toBe(true);
      expect(h.surface.element('n.md:3')).toBe(replacement);
      expect(h.mountedChanged).not.toHaveBeenCalled();
      expect(h.surface.mountedKeys()).toEqual(['n.md:0', 'n.md:1', 'n.md:2', 'n.md:3']);
      expect(h.reportFailure).not.toHaveBeenCalled();
      h.surface.destroy();
    },
  );

  it.each(['hide', 'replace'] as const)('revalidates mounted settlement after %s', (operation) => {
    const h = harness();
    h.surface.update(rows(100), presentation);
    const measured = vi.fn();
    h.onMeasure(measured);
    let replacement: HTMLElement | undefined;
    h.mountedChanged.mockImplementationOnce(() => {
      if (operation === 'hide') h.size(0, 0);
      else {
        h.surface.update(rows(2), presentation);
        replacement = h.surface.element('n.md:0');
        measured.mockClear();
        h.writes.mockClear();
      }
    });
    h.writes.mockClear();
    expect(h.surface.reveal('n.md:99')).toBeUndefined();
    expect(measured).not.toHaveBeenCalled();
    expect(h.writes).not.toHaveBeenCalled();
    h.size(600, 480);
    h.resize();
    h.frame();
    if (operation === 'replace') expect(h.surface.element('n.md:0')).toBe(replacement);
    else expect(h.surface.reveal('n.md:99')).toBeDefined();
    expect(h.reportFailure).not.toHaveBeenCalled();
    h.surface.destroy();
  });

  it('stops publication after pin invalidation hides the surface', () => {
    const h = harness();
    const list = rows(3);
    h.surface.update(list, presentation);
    h.surface.element('n.md:0')?.focus();
    h.surface.pin('n.md:2', () => {
      h.size(0, 0);
    });
    const reversed = indexedRows([...list.slice(0, list.rowCount)].reverse());
    const updates = h.mount.mock.results.map((result) =>
      vi.spyOn(result.value as ReturnType<typeof h.mount>, 'update'),
    );
    h.writes.mockClear();
    h.surface.update(reversed, presentation);
    expect(updates.every((update) => update.mock.calls.length === 0)).toBe(true);
    expect(h.writes).not.toHaveBeenCalled();
    h.size(600, 480);
    h.surface.resume();
    expect(h.surface.mountedKeys()).toEqual(['n.md:2', 'n.md:1', 'n.md:0']);
    expect(h.reportFailure).not.toHaveBeenCalled();
    h.surface.destroy();
  });

  it.each([false, true])(
    'cancels hidden measurement readiness without reporting success or pending: %s',
    (waitForReady) => {
      const h = harness();
      const original = expectDefined(h.mount.getMockImplementation());
      let hide = false;
      const ready = vi.fn(() => {
        if (hide) h.size(0, 0);
        return !hide;
      });
      h.mount.mockImplementation((host, row) => ({
        ...original(host, row),
        measurementReady: ready,
      }));
      h.surface.update(rows(100), presentation);
      hide = true;
      ready.mockClear();
      h.writes.mockClear();
      expect(
        waitForReady
          ? h.surface.reveal('n.md:99', { waitForReady: true })
          : h.surface.reveal('n.md:99'),
      ).toBeUndefined();
      expect(ready).toHaveBeenCalledTimes(1);
      expect(h.writes).not.toHaveBeenCalled();
      hide = false;
      h.size(600, 480);
      h.surface.resume();
      expect(h.surface.reveal('n.md:99')).toBeDefined();
      expect(h.reportFailure).not.toHaveBeenCalled();
      h.surface.destroy();
    },
  );

  it('stops reveal corrections when destination validation hides the surface', () => {
    const h = harness();
    h.surface.update(rows(100), presentation);
    let reads = 0;
    h.onMeasure((key) => {
      if (key !== 'n.md:99' || ++reads !== 2) return;
      h.size(0, 0);
      h.heights.set(key, 0);
      h.destroyed.length = 0;
      h.writes.mockClear();
    });
    expect(h.surface.reveal('n.md:99')).toBeUndefined();
    expect(reads).toBe(2);
    expect(h.reportFailure).not.toHaveBeenCalled();
    expect(h.destroyed).toEqual([]);
    expect(h.writes).not.toHaveBeenCalled();
    h.onMeasure(undefined);
    h.heights.delete('n.md:99');
    h.size(600, 480);
    h.surface.resume();
    expect(h.surface.reveal('n.md:99')).toBeDefined();
    expect(h.reportFailure).not.toHaveBeenCalled();
    h.surface.destroy();
  });

  it('reports invalid destination geometry while the surface remains active', () => {
    const h = harness();
    h.surface.update(rows(100), presentation);
    h.heights.set('n.md:99', 0);
    h.writes.mockClear();
    expect(h.surface.reveal('n.md:99')).toBeUndefined();
    expect(h.reportFailure).toHaveBeenCalledExactlyOnceWith(
      new Error('Task reveal row has invalid geometry'),
    );
    expect(h.surface.mountedKeys()).toEqual([]);
    expect(h.writes).not.toHaveBeenCalled();
    h.heights.delete('n.md:99');
    h.surface.resume();
    expect(h.surface.reveal('n.md:99')).toBeDefined();
    expect(h.reportFailure).toHaveBeenCalledTimes(1);
    h.surface.destroy();
  });

  it.each(['beforeWrite', 'afterWrite'] as const)(
    'retires native ownership when %s hides without vetoing',
    (phase) => {
      const h = harness();
      h.surface.update(rows(100), presentation);
      const firstAfter = vi.fn(() => {
        if (phase === 'afterWrite') h.size(0, 0);
      });
      const release = h.surface.observeNativeWrites(
        {
          beforeWrite: () => {
            if (phase === 'beforeWrite') h.size(0, 0);
            return true;
          },
          afterWrite: firstAfter,
        },
        () => {},
      );
      const laterBefore = vi.fn(() => true);
      const laterAfter = vi.fn();
      const releaseLater = h.surface.observeNativeWrites(
        { beforeWrite: laterBefore, afterWrite: laterAfter },
        () => {},
      );
      h.writes.mockClear();
      expect(h.surface.reveal('n.md:99')).toBeUndefined();
      expect(h.writes).not.toHaveBeenCalled();
      expect(laterAfter).not.toHaveBeenCalled();
      if (phase === 'beforeWrite') {
        expect(firstAfter).not.toHaveBeenCalled();
        expect(laterBefore).not.toHaveBeenCalled();
      } else {
        expect(firstAfter).toHaveBeenCalledTimes(1);
        expect(h.surface.mountedKeys()).toContain('n.md:99');
        expect([...h.surface.cards()].map(([key]) => key)).toEqual(h.surface.mountedKeys());
      }
      release();
      releaseLater();
      h.size(600, 480);
      h.surface.resume();
      expect(h.surface.reveal('n.md:99')).toBeDefined();
      expect(h.reportFailure).not.toHaveBeenCalled();
      h.surface.destroy();
    },
  );
});

describe('TaskListSurface', () => {
  it('bounds 10,000 rows, reveals synchronously, keeps sparse owner pins, and tears down once', () => {
    const h = harness();
    const list = rows(10000);
    h.surface.update(list, presentation);
    expect([...h.surface.cards()].length).toBeLessThanOrEqual(100);
    const last = expectDefined(list.taskKeyAt(list.taskCount - 1));
    expect(h.surface.element(last)).toBeUndefined();
    expect(h.surface.reveal(last)).toBe(h.surface.element(last));
    const release = h.surface.pin(last);
    const second = h.surface.pin(last);
    h.surface.reveal('n.md:0');
    expect(h.surface.element(last)?.isConnected).toBe(true);
    expect([...h.surface.cards()].slice(-1).map(([key]) => key)).toEqual([last]);
    release();
    release();
    h.frame();
    expect(h.surface.element(last)?.isConnected).toBe(true);
    second();
    h.frame();
    expect(h.surface.element(last)).toBeUndefined();
    expect(
      [...h.host.children]
        .filter((el) => el.hasAttribute('aria-hidden'))
        .every((el) => el.getAttribute('aria-hidden') === 'true'),
    ).toBe(true);
    h.surface.destroy();
    h.surface.destroy();
    expect(h.host.childElementCount).toBe(0);
    expect(h.observed.size).toBe(0);
    expect(h.pending()).toBe(0);
    expect(h.destroyed).toHaveLength(h.mount.mock.calls.length);
  });
  it('restores a retired search holder inside its same frame before mounted settlement', () => {
    const h = harness();
    h.surface.update(rows(1), presentation);
    const mount = expectDefined(h.mount.mock.results[0]?.value) as ReturnType<typeof h.mount>;
    const element = mount.element;
    const frame = element.parentElement;
    vi.spyOn(mount, 'update').mockImplementation(() => {
      element.remove();
    });
    h.surface.update(rows(1), presentation);
    expect(element.isConnected).toBe(true);
    expect(element.parentElement).toBe(frame);
    expect(h.surface.element('n.md:0')).toBe(element);
    expect(h.mount).toHaveBeenCalledTimes(1);
  });
  it('never rewrites fractional, elastic, or unchanged ordinary native scrolling', () => {
    const h = harness();
    h.surface.update(rows(1000), presentation);
    h.writes.mockClear();
    for (const top of [120.5, -12, -12, 120.5, 120.5]) {
      h.scrollTo(top);
      h.frame();
    }
    expect(h.writes).not.toHaveBeenCalled();
    h.surface.reveal('n.md:999');
    expect(h.writes).toHaveBeenCalledTimes(1);
  });
  it('corrects async growth above the anchor once, and ignores invalid or unchanged sizes', () => {
    const h = harness();
    h.surface.update(rows(100), presentation);
    h.scrollTo(120.5);
    h.frame();
    h.writes.mockClear();
    h.heights.set('n.md:0', 96);
    h.heights.set('n.md:1', Number.NaN);
    h.resize();
    h.frame();
    expect(h.writes.mock.calls).toEqual([[168.5]]);
    h.resize();
    h.frame();
    expect(h.writes).toHaveBeenCalledTimes(1);
    expect(h.pending()).toBe(0);
  });
  it('invalidates offscreen measurements for width and presentation changes', () => {
    const h = harness();
    h.heights.set('n.md:0', 96);
    h.surface.update(rows(100), presentation);
    h.surface.reveal('n.md:99');
    h.heights.clear();
    h.writes.mockClear();
    h.size(300, 480);
    h.resize();
    h.frame();
    h.surface.reveal('n.md:0');
    h.surface.reveal('n.md:99');
    expect(h.scroll.scrollTop).toBe(4320);
    h.heights.set('n.md:0', 96);
    h.surface.reveal('n.md:0');
    h.resize();
    h.frame();
    h.surface.reveal('n.md:99');
    h.heights.clear();
    h.surface.update(rows(100), { ...presentation, revision: 'layout:2' });
    h.surface.reveal('n.md:0');
    h.surface.reveal('n.md:99');
    expect(h.scroll.scrollTop).toBe(4320);
  });
  it('keeps focused descendants connected until focus leaves, but revokes removed keys', () => {
    const h = harness();
    h.surface.update(rows(100), presentation);
    const first = expectDefined(h.surface.element('n.md:0'));
    first.focus();
    h.surface.reveal('n.md:99');
    expect(first.isConnected).toBe(true);
    first.blur();
    h.frame();
    expect(first.isConnected).toBe(false);
    const release = h.surface.pin('n.md:99');
    h.surface.update(rows(2), presentation);
    expect(h.surface.element('n.md:99')).toBeUndefined();
    release();
    h.frame();
    expect(h.scroll.scrollTop).toBe(0);
  });
  it('does no work while inactive and revalidates on resume', () => {
    const h = harness();
    h.size(600, 0);
    h.surface.update(rows(100), presentation);
    expect(h.mount).not.toHaveBeenCalled();
    expect(h.surface.reveal('n.md:99')).toBeUndefined();
    h.size(600, 480);
    h.surface.resume();
    expect(h.surface.element('n.md:0')).toBeDefined();
    h.surface.suspend();
    h.scrollTo(1000);
    h.resize();
    h.frame();
    expect(h.pending()).toBe(0);
    h.surface.resume();
    expect(h.surface.element('n.md:20')).toBeDefined();
    h.host.remove();
    h.scrollTo(2000);
    h.frame();
    expect(h.pending()).toBe(0);
  });
  it('reports initial and later frame failures once through its owner and cancels the pass', () => {
    const h = harness();
    const error = new Error('mount failed');
    h.mount.mockImplementationOnce(() => {
      throw error;
    });
    h.surface.update(rows(100), presentation);
    expect(h.reportFailure.mock.calls).toEqual([[error]]);
    h.surface.update(rows(100), presentation);
    h.mount.mockImplementationOnce(() => {
      throw error;
    });
    h.scrollTo(2000);
    h.frame();
    expect(h.reportFailure.mock.calls).toEqual([[error], [error]]);
    expect(h.pending()).toBe(0);
  });
});

it('uses the host content origin for reveal inside a scroller with preceding content', () => {
  const h = harness();
  h.origin(100);
  h.surface.update(rows(100), presentation);
  h.surface.reveal('n.md:99');
  expect(h.scroll.scrollTop).toBe(4420);
});

it('preserves elastic scroll when changed measurements need no anchor correction', () => {
  const h = harness();
  h.surface.update(rows(100), presentation);
  h.scrollTo(-12);
  h.heights.set('n.md:2', 96);
  h.writes.mockClear();
  h.frame();
  expect(h.writes).not.toHaveBeenCalled();
});

it('stops repeated observer failures until an explicit refresh can recover', () => {
  const h = harness();
  h.surface.update(rows(100), presentation);
  const element = expectDefined(h.surface.element('n.md:0'));
  element.getBoundingClientRect = () => {
    throw new Error('measurement failed');
  };
  h.resize();
  h.frame();
  h.resize();
  h.frame();
  expect(h.reportFailure).toHaveBeenCalledTimes(1);
});

it('refreshes snapshots received while hidden before exposing mounts on resume', () => {
  const h = harness();
  h.surface.update(rows(10), presentation);
  h.size(600, 0);
  h.surface.update(
    buildTaskListRows(
      [task({ title: 'Changed while hidden', source: { filePath: 'n.md', line: 0 } })],
      { by: 'none' },
    ),
    presentation,
  );
  h.size(600, 480);
  h.surface.resume();
  expect(h.surface.element('n.md:0')?.textContent).toBe('Changed while hidden');
});

it('restores a fractional anchor after prepend against the new mounted DOM extent', () => {
  const h = harness(true);
  const list = rows(100);
  h.surface.update(list, presentation);
  h.scrollTo(4272.5);
  h.frame();
  const original = h.surface.element('n.md:89');
  const added = Array.from({ length: 100 }, (_, line) =>
    task({ title: `Added ${line}`, source: { filePath: 'added.md', line } }),
  );
  const prior = [...list.slice(0, list.rowCount)].flatMap((row) =>
    row.kind === 'task' ? [row.task] : [],
  );
  h.surface.update(buildTaskListRows([...added, ...prior], { by: 'none' }), presentation);
  expect(h.scroll.scrollTop).toBe(9072.5);
  expect(h.surface.element('n.md:89')).toBe(original);
  h.surface.destroy();
});

it('preserves the actual focused descendant when its row reorders across a sparse pin', () => {
  const h = harness();
  const list = rows(100);
  h.surface.update(list, presentation);
  h.surface.reveal('n.md:99');
  const pinned = h.surface.pin('n.md:99');
  h.surface.reveal('n.md:1');
  const control = h.surface.element('n.md:1')?.createEl('input');
  control?.focus();
  const tasks = [...list.slice(0, list.rowCount)].flatMap((row) =>
    row.kind === 'task' ? [row.task] : [],
  );
  h.surface.update(buildTaskListRows([...tasks].reverse(), { by: 'none' }), presentation);
  expect(document.activeElement).toBe(control);
  expect(h.surface.element('n.md:1')?.contains(control ?? null)).toBe(true);
  expect(h.surface.rows.taskKeyAt(0)).toBe('n.md:99');
  pinned();
  h.surface.destroy();
});

it('invalidates conflicting owners before moving their nodes and keeps snapshots current', () => {
  const h = harness();
  const list = rows(100);
  h.surface.update(list, presentation);
  const first = expectDefined(h.surface.element('n.md:1'));
  const control = first.createEl('input');
  control.focus();
  h.surface.reveal('n.md:99');
  const last = expectDefined(h.surface.element('n.md:99'));
  const canceled = vi.fn(() => {
    expect(first.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.activeElement).toBe(control);
  });
  const release = h.surface.pin('n.md:99', canceled);
  const tasks = [...list.slice(0, list.rowCount)].flatMap((row) =>
    row.kind === 'task' ? [row.task] : [],
  );
  const changed = tasks.map((value) => task({ ...value, title: `Updated ${value.title}` }));
  h.surface.update(buildTaskListRows([...changed].reverse(), { by: 'none' }), presentation);
  expect(canceled).toHaveBeenCalledExactlyOnceWith();
  expect(document.activeElement).toBe(control);
  expect(first.textContent).toBe('Updated Task 1');
  expect([...h.surface.cards()].map(([key]) => key)).toEqual(
    taskKeys(h.surface.rows).filter((key) => h.surface.element(key) !== undefined),
  );
  release();
  h.surface.destroy();
  expect(canceled).toHaveBeenCalledTimes(1);
});

it('revokes removed and disposed acquisitions before eviction, with idempotent release', () => {
  const h = harness();
  h.surface.update(rows(3), presentation);
  const removed = expectDefined(h.surface.element('n.md:2'));
  let release = () => {};
  const canceled = vi.fn(() => {
    expect(removed.isConnected).toBe(true);
    release();
  });
  release = h.surface.pin('n.md:2', canceled);
  h.surface.update(rows(2), presentation);
  expect(canceled).toHaveBeenCalledTimes(1);
  expect(removed.isConnected).toBe(false);
  release();
  const remaining = expectDefined(h.surface.element('n.md:1'));
  const disposed = vi.fn(() => {
    expect(remaining.isConnected).toBe(true);
  });
  h.surface.pin('n.md:1', disposed);
  h.surface.destroy();
  h.surface.destroy();
  expect(disposed).toHaveBeenCalledTimes(1);
});

it('reports a throwing cancellation once after revoking every conflicting acquisition', () => {
  const h = harness();
  const list = rows(3);
  h.surface.update(list, presentation);
  h.surface.element('n.md:0')?.focus();
  const error = new Error('cancel failed');
  const first = vi.fn(() => {
    throw error;
  });
  const second = vi.fn();
  h.surface.pin('n.md:1', first);
  h.surface.pin('n.md:2', second);
  const tasks = [...list.slice(0, list.rowCount)].flatMap((row) =>
    row.kind === 'task' ? [row.task] : [],
  );
  tasks.reverse();
  const reverse = buildTaskListRows(tasks, { by: 'none' });
  h.surface.update(reverse, presentation);
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(1);
  expect(h.reportFailure).toHaveBeenCalledExactlyOnceWith(error);
  h.surface.update(reverse, presentation);
  expect([...h.surface.cards()].map(([key]) => key)).toEqual(taskKeys(reverse));
  expect(first).toHaveBeenCalledTimes(1);
  h.surface.destroy();
});

it('lets a cancellation reenter update without applying the superseded projection', () => {
  const h = harness();
  const list = rows(3);
  h.surface.update(list, presentation);
  h.surface.element('n.md:0')?.focus();
  h.surface.pin('n.md:2', () => {
    h.surface.update(rows(4), presentation);
  });
  const tasks = [...list.slice(0, list.rowCount)].flatMap((row) =>
    row.kind === 'task' ? [row.task] : [],
  );
  tasks.reverse();
  h.surface.update(buildTaskListRows(tasks, { by: 'none' }), presentation);
  expect(taskKeys(h.surface.rows)).toEqual(taskKeys(rows(4)));
  expect([...h.surface.cards()].map(([key]) => key)).toEqual(taskKeys(rows(4)));
  h.surface.destroy();
});

it('establishes a grown layout extent before restoring its fractional anchor', () => {
  const h = harness(true);
  const list = rows(100);
  h.surface.update(list, presentation);
  h.scrollTo(4272.5);
  h.frame();
  for (const key of taskKeys(list)) h.heights.set(key, 96);
  h.surface.update(list, { ...presentation, revision: 'layout:2', estimate: () => 96 });
  expect(h.scroll.scrollTop).toBe(8544.5);
  expect(h.surface.element('n.md:89')).toBeDefined();
  h.surface.destroy();
});

it('keeps a reentrant document-rebind refresh authoritative during owner cancellation', () => {
  const h = harness();
  h.surface.update(rows(3), presentation);
  let replacement: HTMLElement | undefined;
  h.surface.pin('n.md:1', () => {
    h.surface.update(rows(4), presentation);
    replacement = h.surface.element('n.md:3');
  });
  h.surface.suspend();
  h.surface.resume();
  expect(replacement).toBeDefined();
  expect(h.surface.element('n.md:3')).toBe(replacement);
  expect(replacement?.isConnected).toBe(true);
  h.surface.destroy();
});

it('positions a newly mounted offscreen pin above the focused window before protecting it', () => {
  const h = harness();
  h.surface.update(rows(100), presentation);
  h.surface.reveal('n.md:99');
  const control = expectDefined(h.surface.element('n.md:99')).createEl('input');
  control.focus();
  expect(h.surface.element('n.md:0')).toBeUndefined();
  const canceled = vi.fn();
  const release = h.surface.pin('n.md:0', canceled);
  h.frame();
  const pinned = expectDefined(h.surface.element('n.md:0'));
  const assertOrder = () => {
    expect(h.host.firstElementChild).toBe(pinned.parentElement);
    expect(h.host.children[1]?.classList.contains('abyss-virtual-row-spacer')).toBe(true);
    const actual = Array.from(h.host.children).flatMap((element) => {
      const key = (element.firstElementChild as HTMLElement | null)?.dataset['key'];
      return key === undefined ? [] : [key];
    });
    expect(actual).toEqual([...h.surface.cards()].map(([key]) => key));
    expect(document.activeElement).toBe(control);
    expect(canceled).not.toHaveBeenCalled();
  };
  assertOrder();
  h.resize();
  h.frame();
  assertOrder();
  release();
  h.surface.destroy();
});

it('propagates a supplied synchronous mount failure without reporting and recovers on refresh', () => {
  const h = harness();
  const error = new Error('supplied mount');
  h.surface.update(rows(100), presentation);
  h.scrollTo(2000);
  expect(h.pending()).toBe(1);
  h.mount.mockImplementationOnce(() => {
    throw error;
  });
  expect(() => {
    h.surface.update(rows(100), presentation, 'throw');
  }).toThrow(error);
  expect(h.reportFailure).not.toHaveBeenCalled();
  expect(h.pending()).toBe(0);
  h.scrollTo(3000);
  h.resize();
  h.frame();
  expect(h.pending()).toBe(0);
  h.surface.update(rows(100), presentation, 'throw');
  expect(h.surface.element('n.md:65')).toBeDefined();
});

it('contains a later native frame failure after a supplied throw-mode update', () => {
  const h = harness();
  const error = new Error('native mount');
  h.surface.update(rows(100), presentation, 'throw');
  h.mount.mockImplementationOnce(() => {
    throw error;
  });
  h.scrollTo(2000);
  expect(h.pending()).toBe(1);
  expect(() => {
    h.frame();
  }).not.toThrow();
  expect(h.reportFailure).toHaveBeenCalledExactlyOnceWith(error);
  h.scrollTo(3000);
  h.resize();
  h.frame();
  expect(h.reportFailure).toHaveBeenCalledTimes(1);
});

it('invalidates offscreen font measurements through the actual font completion event', () => {
  const h = harness();
  h.heights.set('n.md:0', 96);
  h.surface.update(rows(100), presentation);
  h.surface.reveal('n.md:99');
  h.heights.clear();
  document.fonts.dispatchEvent(new Event('loadingdone'));
  h.frame();
  h.surface.reveal('n.md:99');
  expect(h.scroll.scrollTop).toBe(4320);
});

it.each(['open', 'hidden', 'closed'] as const)(
  'recalibrates unseen rows and preserves their anchor when fonts load while the list is %s',
  (state) => {
    let h = harness(false, true, false, { scrollReservePx: 'timeline' });
    const fonts = document.fonts;
    let ready = Promise.resolve(fonts);
    const readReady = vi.fn(() => ready);
    Object.assign(fonts, { status: 'loaded' });
    Object.defineProperty(fonts, 'ready', { get: readReady, configurable: true });
    const data = rows(300);
    const sampled = {
      ...presentation,
      indexedHeights: { group: 32, task: 48, sampleOpeningTasks: true },
    };
    try {
      h.surface.update(data, sampled);
      readReady.mockClear();
      h.scrollTo(4800.25);
      h.frame();
      expect(readReady).not.toHaveBeenCalled();
      const saved = h.surface.captureScroll();
      expect(saved.anchor).toMatchObject({ key: 'n.md:100', offset: 0.25 });
      if (state === 'closed') h.surface.destroy();
      if (state === 'hidden') h.size(600, 0);

      // A new webfont changes wrapping without changing the computed CSS font family.
      const loading = deferred<FontFaceSet>();
      ready = loading.promise;
      Object.assign(fonts, { status: 'loading' });
      if (state === 'open') {
        h.resize();
        h.frame();
      }
      loading.resolve(fonts);
      Object.assign(fonts, { status: 'loaded' });
      fonts.dispatchEvent(new Event('loadingdone'));
      if (state === 'closed') {
        h = harness(false, true, false, { scrollReservePx: 'timeline' });
        Object.defineProperty(document, 'fonts', { value: fonts, configurable: true });
        h.surface.restoreScroll(saved);
      }
      for (let i = 0; i < 300; i++) h.heights.set(`n.md:${i}`, 64);
      if (state === 'closed') h.surface.update(data, sampled);
      if (state === 'hidden') {
        h.size(600, 480);
        h.resize();
      }
      h.frame();
      expect(h.scroll.scrollHeight).toBe(19200);
      expect(h.scroll.scrollTop).toBe(6400.25);
      expect(h.surface.captureScroll().anchor).toMatchObject({ key: 'n.md:100', offset: 0.25 });
    } finally {
      h.surface.destroy();
    }
  },
);

it('rebinds adopted task rows and cancels old native work before disposing new-owner callbacks', () => {
  const h = harness();
  h.surface.update(rows(100), presentation);
  h.scrollTo(1000);
  const frame = document.body.createEl('iframe');
  const doc = expectDefined(frame.contentDocument);
  const win = expectDefined(frame.contentWindow);
  Object.defineProperty(doc, 'fonts', { value: new EventTarget(), configurable: true });
  Object.defineProperty(win, 'ResizeObserver', {
    value: window.ResizeObserver,
    configurable: true,
  });
  const pending: FrameRequestCallback[] = [];
  vi.spyOn(win, 'requestAnimationFrame').mockImplementation((callback) => {
    pending.push(callback);
    return pending.length;
  });
  const cancel = vi.spyOn(win, 'cancelAnimationFrame').mockImplementation(() => {});
  doc.body.append(h.scroll);
  h.surface.update(rows(100), presentation);
  expect(h.pending()).toBe(0);
  expect(h.surface.element('n.md:20')?.ownerDocument).toBe(doc);
  h.scroll.dispatchEvent(new Event('scroll'));
  expect(pending).toHaveLength(1);
  expectDefined(pending.shift())(0);
  h.scroll.dispatchEvent(new Event('scroll'));
  const late = [...pending];
  h.surface.destroy();
  expect(cancel).toHaveBeenCalled();
  late.forEach((callback) => {
    callback(0);
  });
  expect(h.observed.size).toBe(0);
  expect(h.host.children).toHaveLength(0);
  expect(h.reportFailure).not.toHaveBeenCalled();
});

it('stages incoming and retiring ordinary cards in one connected hidden container per scroll', () => {
  const h = harness(false, false, false, { scrollReservePx: 400 });
  const original = expectDefined(h.mount.getMockImplementation());
  const mounts: HTMLElement[] = [];
  const evictions: HTMLElement[] = [];
  h.mount.mockImplementation((host, row) => {
    mounts.push(expectDefined(host.parentElement));
    const mounted = original(host, row);
    return {
      ...mounted,
      destroy: () => {
        evictions.push(expectDefined(host.parentElement));
        mounted.destroy();
      },
    };
  });
  h.surface.update(rows(1000), presentation);
  mounts.length = 0;
  h.scrollTo(4800);
  h.frame();
  expect(mounts.length).toBeGreaterThan(4);
  expect(evictions.length).toBeGreaterThan(4);
  const stage = expectDefined(mounts[0]);
  expect(new Set([...mounts, ...evictions])).toEqual(new Set([stage]));
  expect(stage.hidden).toBe(true);
  expect(stage.isConnected).toBe(false);
  expect(h.surface.element('n.md:100')?.parentElement?.parentElement).toBe(h.host);
  h.surface.destroy();
});

it.each([false, true])(
  'keeps published spacers and valid keys when a scroll eviction hides the panel (detached=%s)',
  (detached) => {
    const h = harness(true, false, true, {
      scrollReservePx: 400,
      ...(detached && { stagedMounts: 'detached' }),
    });
    h.surface.update(rows(1000), presentation);
    h.scrollTo(24000);
    h.frame();
    const spacers = () =>
      [...h.host.querySelectorAll<HTMLElement>(':scope > .abyss-virtual-row-spacer')].map((node) =>
        node.style.getPropertyValue('--abyss-virtual-row-height'),
      );
    const before = spacers();
    const key = expectDefined(h.surface.mountedKeys()[0]);
    const retiring = h.mount.mock.results
      .map((result) => result.value as ReturnType<typeof h.mount>)
      .find((mount) => mount.element === h.surface.element(key));
    const mounted = expectDefined(retiring);
    const destroy = mounted.destroy;
    vi.spyOn(mounted, 'destroy').mockImplementationOnce(() => {
      destroy();
      h.size(0, 480);
    });
    h.scrollTo(36000);
    h.frame();
    expect(h.scroll.scrollTop).toBe(36000);
    expect(spacers()).toEqual(before);
    expect(
      h.surface.mountedKeys().every((row) => h.surface.element(row)?.isConnected === true),
    ).toBe(true);
    h.size(600, 480);
    h.surface.resume();
    expect(h.surface.element('n.md:750')?.isConnected).toBe(true);
    h.surface.destroy();
  },
);

it('builds compact Timeline rows off-document and publishes them before hydration', () => {
  const h = harness(false, false, false, { scrollReservePx: 'timeline', stagedMounts: 'detached' });
  const original = expectDefined(h.mount.getMockImplementation());
  let dirty = false;
  let forcedReads = 0;
  h.onLayoutRead(() => {
    if (dirty) forcedReads++;
    dirty = false;
  });
  h.mount.mockImplementation((frame, row) => {
    const mount = original(frame, row);
    dirty ||= frame.isConnected;
    return {
      ...mount,
      destroy: () => {
        dirty ||= frame.isConnected;
        mount.destroy();
      },
    };
  });
  try {
    h.surface.update(rows(1000), presentation);
    forcedReads = 0;
    h.mountedChanged.mockClear();
    h.scroll.dispatchEvent(new WheelEvent('wheel', { cancelable: true, deltaY: 14400 }));
    expect(forcedReads).toBe(0);
    expect(h.mountedChanged).toHaveBeenCalled();
    for (const key of h.surface.mountedKeys()) {
      const element = expectDefined(h.surface.element(key));
      expect(element.isConnected).toBe(true);
      expect(element.closest('[hidden]')).toBeNull();
    }
    expect(h.surface.element('n.md:305')?.textContent).toBe('Task 305');
  } finally {
    h.surface.destroy();
  }
});

it('immediately interrupts detached Timeline mounts if the application hides its live host', () => {
  const h = harness(false, false, false, { scrollReservePx: 'timeline', stagedMounts: 'detached' });
  const original = expectDefined(h.mount.getMockImplementation());
  h.mount.mockImplementation((frame, row) => {
    const mount = original(frame, row);
    h.size(0, 0);
    return mount;
  });
  try {
    h.surface.update(rows(100), presentation);
    expect(h.mount).toHaveBeenCalledTimes(1);
    expect(h.surface.mountedKeys()).toEqual([]);
    expect(h.host.querySelector('.abyss-virtual-row-frame')).toBeNull();
    expect(h.reportFailure).not.toHaveBeenCalled();
  } finally {
    h.surface.destroy();
  }
});

it('reuses observed compact Timeline pane dimensions in row admission and receipt scheduling', () => {
  const h = harness(false, false, false, {
    scrollReservePx: 'timeline',
    stagedMounts: 'detached',
    observePane: true,
  });
  try {
    h.surface.update(rows(2000), presentation);
    const reads = vi.fn();
    h.onLayoutRead(reads);
    h.scroll.dispatchEvent(new WheelEvent('wheel', { cancelable: true, deltaY: 14400 }));
    expect(h.surface.element('n.md:305')?.isConnected).toBe(true);
    expect(reads.mock.calls.length).toBeLessThanOrEqual(10);
    reads.mockClear();
    for (let i = 0; i < 50; i++) h.surface.refreshMeasurements();
    expect(reads).not.toHaveBeenCalled();
    h.frame();
    expect(reads.mock.calls.length).toBeLessThanOrEqual(5);
  } finally {
    h.surface.destroy();
  }
});

function observedTimelinePane() {
  return harness(false, false, false, {
    scrollReservePx: 'timeline',
    stagedMounts: 'detached',
    observePane: true,
  });
}

it('retires a compact Timeline mount immediately when an ancestor hides the pane, then wakes on showing it', async () => {
  const h = observedTimelinePane();
  const pane = document.body.createDiv();
  pane.appendChild(h.scroll);
  const original = expectDefined(h.mount.getMockImplementation());
  h.mount.mockImplementationOnce((frame, row) => {
    const mount = original(frame, row);
    h.size(0, 0);
    pane.hidden = true;
    return mount;
  });
  try {
    h.surface.update(rows(1000), presentation);
    expect(h.mount).toHaveBeenCalledTimes(1);
    expect(h.surface.mountedKeys()).toEqual([]);
    h.size(600, 480);
    pane.hidden = false;
    await Promise.resolve();
    h.frame();
    expect(h.surface.element('n.md:5')?.isConnected).toBe(true);
  } finally {
    h.surface.destroy();
    pane.remove();
  }
});

it.each([false, true])(
  'preserves newer native Timeline input after row measurement (pane attribute changed: %s)',
  (attributeChanged) => {
    const h = observedTimelinePane();
    try {
      h.surface.update(rows(1000), presentation);
      h.scrollTo(960);
      h.frame();
      h.frame();
      expect(h.surface.element('n.md:25')?.isConnected).toBe(true);
      expect(h.surface.element('n.md:75')).toBeUndefined();
      h.heights.set('n.md:25', 96);
      h.onMeasure(() => {
        h.onMeasure(undefined);
        // Native input can move the thumb before its scroll event reaches the renderer.
        if (attributeChanged) h.host.setAttribute('aria-busy', 'true');
        h.scroll.scrollTop = 3600;
      });
      h.surface.refreshMeasurements();
      h.frame();
      expect(h.scroll.scrollTop).toBe(3600);
      h.scroll.dispatchEvent(new Event('scroll'));
      h.frame();
      expect(h.surface.element('n.md:75')?.isConnected).toBe(true);
    } finally {
      h.surface.destroy();
    }
  },
);

it('preserves the Timeline anchor when a measured row takes the extent below the native limit', () => {
  const h = observedTimelinePane();
  try {
    h.surface.update(rows(20_834), presentation);
    const middle = new LogicalScrollWindow().place(500_000, 20_834 * 48, 480);
    h.scrollTo(middle.nativeTop);
    h.frame();
    const position = h.surface.captureScroll();
    expect(position.top).toBeGreaterThan(h.scroll.scrollTop);
    const below = Math.floor(position.top / 48) + 5;
    const key = `n.md:${below}`;
    expect(h.surface.element(key)?.isConnected).toBe(true);
    h.heights.set(key, 12);
    h.surface.refreshMeasurements();
    h.frame();
    expect(h.scroll.scrollTop).toBeCloseTo(position.top);
  } finally {
    h.surface.destroy();
  }
});

it('preserves the Timeline anchor when the pane origin changes during row measurement', () => {
  const h = observedTimelinePane();
  try {
    h.surface.update(rows(1000), presentation);
    h.scrollTo(960);
    h.frame();
    h.heights.set('n.md:25', 96);
    h.onMeasure(() => {
      h.onMeasure(undefined);
      h.style('paddingTop', '24px');
    });
    h.surface.refreshMeasurements();
    h.frame();
    expect(h.scroll.scrollTop).toBe(984);
  } finally {
    h.surface.destroy();
  }
});

it('reuses the observed axis height on vertical Timeline scroll until a resize', async () => {
  const h = observedTimelinePane();
  try {
    h.surface.update(rows(1000), presentation);
    h.frame();
    h.frame();
    h.readInset.mockClear();
    h.scrollTo(300);
    await Promise.resolve();
    expect(h.readInset).not.toHaveBeenCalled();
    h.inset(160);
    h.resize();
    h.frame();
    expect(h.readInset).toHaveBeenCalled();
  } finally {
    h.surface.destroy();
  }
});

it('refreshes compact Timeline geometry for the pane, sticky axis, restored width and owner visibility', () => {
  const h = observedTimelinePane();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  try {
    h.surface.update(rows(1000), presentation);
    expect(h.observed).toContain(h.axis);
    const opening = h.surface.mountedKeys().length;
    h.size(600, 960);
    h.resize();
    h.frame();
    const expanded = h.surface.mountedKeys().length;
    expect(expanded).toBeGreaterThan(opening);
    h.inset(480);
    h.resize();
    h.frame();
    expect(h.surface.mountedKeys().length).toBeLessThan(expanded);
    h.size(0, 960);
    h.resize();
    expect(h.surface.reveal('n.md:200')).toBeUndefined();
    h.size(600, 960);
    h.surface.suspend(true);
    hidden.mockReturnValue(true);
    h.surface.resume();
    expect(h.surface.mountedKeys()).toEqual([]);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    h.frame();
    expect(h.surface.reveal('n.md:200')?.isConnected).toBe(true);
  } finally {
    h.surface.destroy();
    hidden.mockRestore();
  }
});

it('rebinds the observed compact Timeline pane on adoption and ignores the previous owner resize', () => {
  const h = observedTimelinePane();
  const owner = taskViewportOwner();
  // The mock installs Obsidian's DOM helpers only on the main realm.
  vi.spyOn(owner.doc, 'createElement').mockImplementation((tag, options) =>
    owner.doc.adoptNode(document.createElement(tag, options)),
  );
  try {
    h.surface.update(rows(1000), presentation);
    const oldResize = h.resizeCallback();
    owner.doc.body.append(h.scroll);
    h.size(650, 720);
    h.surface.refreshMeasurements();
    owner.flush();
    expect(owner.observers.some((o) => o.elements.has(expectDefined(h.axis)))).toBe(true);
    oldResize([], {} as ResizeObserver);
    expect(owner.frames.size).toBe(0);
    expect(h.reportFailure).not.toHaveBeenCalled();
    expect(h.surface.reveal('n.md:250')?.ownerDocument).toBe(owner.doc);
  } finally {
    h.surface.destroy();
    owner.destroy();
  }
});

it.each([false, true])(
  'returns a staged row to its host when a retiring neighbor pins and reveals it (detached=%s)',
  (detached) => {
    const h = harness(false, false, false, {
      scrollReservePx: 400,
      ...(detached && { stagedMounts: 'detached' }),
    });
    h.surface.update(rows(1000), presentation);
    const retained = expectDefined(h.surface.element('n.md:2'));
    const first = expectDefined(h.mount.mock.results[0]).value as ReturnType<typeof h.mount>;
    const destroy = first.destroy;
    let release: (() => void) | undefined;
    vi.spyOn(first, 'destroy').mockImplementationOnce(() => {
      destroy();
      release = h.surface.pin('n.md:2');
      h.surface.reveal('n.md:2');
    });
    h.scrollTo(4800);
    h.frame();
    expect(h.reportFailure).not.toHaveBeenCalled();
    expect(h.surface.element('n.md:2')).toBe(retained);
    expect(retained.parentElement?.parentElement).toBe(h.host);
    expect(h.surface.mountedKeys()).toContain('n.md:2');
    release?.();
    h.surface.destroy();
  },
);

it('keeps the opening window small when the list appears under a stationary pointer', () => {
  const h = harness(false, false, false, { scrollReservePx: 400 });
  h.surface.update(rows(1000), presentation);
  const opening = h.surface.mountedKeys();
  h.scroll.dispatchEvent(new Event('pointerenter'));
  h.frame();
  expect(h.surface.mountedKeys()).toEqual(opening);
  h.surface.destroy();
});

it('keeps the scrolled list intact when a menu pins and releases its visible opener', () => {
  const h = harness(false, true, false, { scrollReservePx: 400 });
  try {
    h.surface.update(rows(500), presentation);
    for (let step = 1; step <= 7; step++) {
      h.scrollTo(step * 288);
      h.frame();
    }
    const before = h.surface.mountedKeys();
    const opener = expectDefined(h.surface.element('n.md:44'));
    expect(before).toContain('n.md:0');
    h.mountedChanged.mockClear();
    h.destroyed.length = 0;
    const hide = h.surface.pin('n.md:44');
    h.frame();
    expect(h.surface.mountedKeys()).toEqual(before);
    hide();
    h.frame();
    expect(h.surface.element('n.md:44')).toBe(opener);
    expect(h.surface.mountedKeys()).toEqual(before);
    expect(h.mountedChanged).not.toHaveBeenCalled();
    expect(h.destroyed).toEqual([]);
    expect(h.scroll.scrollTop).toBe(2016);
    expect(h.reportFailure).not.toHaveBeenCalled();
  } finally {
    h.surface.destroy();
  }
});

it('keeps already visible frames connected as the opening list grows', () => {
  const h = harness(false, true, false, { scrollReservePx: 400 });
  const observer = new MutationObserver(() => {});
  try {
    h.surface.update(rows(100), presentation);
    const original = new Set(h.host.querySelectorAll('.abyss-virtual-row-frame'));
    observer.observe(h.host, { childList: true });
    h.scroll.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 }));
    h.frame();
    expect(h.surface.mountedKeys().length).toBeGreaterThan(original.size);
    for (const record of observer.takeRecords()) {
      // Inserting before even a hidden sibling invalidates positional selectors across the list.
      expect(record.nextSibling).toBeNull();
      for (const el of record.removedNodes)
        if (el instanceof Element) expect(original.has(el)).toBe(false);
    }
  } finally {
    observer.disconnect();
    h.surface.destroy();
  }
});

it('yields between warmup batches and pauses for an open task menu', async () => {
  vi.useFakeTimers();
  const h = harness(false, true, false, { scrollReservePx: 400 });
  try {
    h.surface.update(rows(100), presentation);
    const opener = expectDefined(h.surface.element('n.md:2'));
    opener.focus();
    const opening = h.surface.mountedKeys().length;
    vi.advanceTimersByTime(350);
    h.frame();
    h.surface.refreshMeasurements();
    await Promise.resolve();
    const partial = h.surface.mountedKeys();
    expect(partial.length).toBeGreaterThan(opening);
    expect(partial.length).toBeLessThanOrEqual(opening + 4);
    const hide = h.surface.pin('n.md:2');
    h.frame();
    expect(h.surface.mountedKeys()).toEqual(partial);
    expect(h.pending()).toBe(0);
    hide();
    for (let i = 0; i < 10 && h.pending() > 0; i++) h.frame();
    expect(h.pending()).toBe(0);
    expect(h.surface.element('n.md:29')?.isConnected).toBe(true);
    expect(document.activeElement).toBe(opener);
    expect(h.reportFailure).not.toHaveBeenCalled();
  } finally {
    h.surface.destroy();
    vi.useRealTimers();
  }
});

it('gives a real scroll priority over the next warmup batch', async () => {
  const h = harness(false, true, false, { scrollReservePx: 400 });
  try {
    h.surface.update(rows(1000), presentation);
    h.scroll.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 }));
    h.frame();
    expect(h.pending()).toBeGreaterThan(0);
    h.scrollTo(24000);
    await Promise.resolve();
    h.frame();
    expect(h.surface.element('n.md:500')?.isConnected).toBe(true);
    expect(h.surface.element('n.md:0')).toBeUndefined();
    expect(h.scroll.scrollTop).toBe(24000);
    expect(h.pending()).toBe(0);
    expect(h.reportFailure).not.toHaveBeenCalled();
  } finally {
    h.surface.destroy();
  }
});

it('limits warmup on both sides of a restored list while row heights settle', () => {
  const h = harness(false, true, false, { scrollReservePx: 400 });
  try {
    h.surface.restoreScroll({ top: 4800, anchor: undefined });
    h.surface.update(rows(500), presentation);
    const anchor = expectDefined(h.surface.element('n.md:100'));
    const opening = new Set(h.surface.mountedKeys());
    for (let i = 0; i < 200; i++) {
      const key = `n.md:${i}`;
      if (!opening.has(key)) h.heights.set(key, 46);
    }
    h.scroll.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 }));
    h.frame();
    const added = h.surface.mountedKeys().filter((key) => !opening.has(key));
    expect(added.length).toBeGreaterThan(0);
    expect(added.length).toBeLessThanOrEqual(4);
    expect(anchor.getBoundingClientRect().top).toBe(0);
    h.size(600, 960);
    h.resize();
    h.frame();
    expect(h.surface.element('n.md:119')?.isConnected).toBe(true);
    expect(h.reportFailure).not.toHaveBeenCalled();
  } finally {
    h.surface.destroy();
  }
});

it('warms an idle ordinary list after opening and cancels old-owner work on suspension', () => {
  vi.useFakeTimers();
  const h = harness(false, false, false, { scrollReservePx: 400 });
  try {
    h.surface.update(rows(1000), presentation);
    const initial = h.surface.mountedKeys().length;
    vi.advanceTimersByTime(400);
    h.frame();
    expect(h.surface.mountedKeys().length).toBeGreaterThan(initial);
    h.surface.suspend();
    h.surface.resume();
    h.surface.suspend();
    h.mountedChanged.mockClear();
    vi.advanceTimersByTime(400);
    h.frame();
    expect(h.mountedChanged).not.toHaveBeenCalled();
  } finally {
    h.surface.destroy();
    vi.useRealTimers();
  }
});

it('keeps the mounted list intact while a scroll stays inside its reserve', () => {
  const h = harness(false, false, false, { scrollReservePx: 400 });
  h.surface.update(rows(1000), presentation);
  h.mountedChanged.mockClear();
  h.scrollTo(80);
  h.frame();
  expect(h.mountedChanged).not.toHaveBeenCalled();
  h.scrollTo(1200);
  h.frame();
  expect(h.mountedChanged).toHaveBeenCalled();
  expect(h.surface.element('n.md:25')?.isConnected).toBe(true);
  h.surface.destroy();
});

it('uses the opening task heights for unseen mobile rows and keeps that estimate during travel', () => {
  const h = harness(false, true, false, { scrollReservePx: 400 });
  h.style('paddingTop', '8px');
  const mobile = {
    ...presentation,
    indexedHeights: { group: 32, task: 48, sampleOpeningTasks: true },
  };
  try {
    for (let n = 0; n < 200; n++) h.heights.set(`n.md:${n}`, n % 2 === 0 ? 72 : 120);
    h.surface.update(rows(200), mobile);
    h.frame();
    const openingExtent = h.scroll.scrollHeight;
    // The cold destination should already account for the height of wrapped titles.
    expect(openingExtent).toBeCloseTo(200 * 96, -3);
    h.scrollTo(openingExtent * 0.78);
    h.frame();
    expect(Math.abs(h.scroll.scrollHeight - openingExtent)).toBeLessThan(200);
    // A native scrollbar can appear after seeking. Only the destination rows are unusually tall.
    for (const key of h.surface.mountedKeys()) h.heights.set(key, 220);
    h.size(597, 480);
    h.resize();
    h.frame();
    expect(h.scroll.scrollHeight).toBeLessThan(openingExtent + 6000);
    expect(h.reportFailure).not.toHaveBeenCalled();
  } finally {
    h.surface.destroy();
  }
});

it('publishes a window once when measuring an incoming row only changes its natural height', () => {
  const h = harness(false, true, false, { scrollReservePx: 400 });
  try {
    h.surface.update(rows(600), presentation);
    h.scrollTo(0.25);
    h.frame();
    h.heights.set('n.md:45', 49);
    h.mountedChanged.mockClear();
    h.scrollTo(800);
    h.frame();
    expect(h.surface.element('n.md:45')?.getBoundingClientRect().height).toBe(49);
    expect(h.mountedChanged).toHaveBeenCalledTimes(1);
    expect(h.scroll.scrollHeight).toBe(600 * 48 + 1);
  } finally {
    h.surface.destroy();
  }
});

it('stops Android momentum and leaves swipes native while a card is pinned', async () => {
  vi.spyOn(Platform, 'isAndroidApp', 'get').mockReturnValue(true);
  const h = harness(false, true, false, { scrollReservePx: 400 });
  try {
    h.surface.update(rows(1000), presentation);
    h.scrollTo(860);
    h.frame();
    const row = expectDefined(h.surface.element('n.md:20'));
    const touch = (type: string, y: number, time: number): boolean => {
      const contact = { identifier: 1, clientX: 60, clientY: y } as Touch;
      const event = new TouchEvent(type, {
        bubbles: true,
        cancelable: true,
        touches: type === 'touchend' ? [] : [contact],
        changedTouches: [contact],
      });
      Object.defineProperty(event, 'timeStamp', { value: time });
      row.dispatchEvent(event);
      return event.defaultPrevented;
    };
    touch('touchstart', 350, 0);
    expect(touch('touchmove', 230, 20)).toBe(true);
    touch('touchend', 230, 21);
    await Promise.resolve();
    expect(h.scroll.scrollTop).toBe(980);

    const release = h.surface.pin('n.md:20');
    h.frame(41);
    await Promise.resolve();
    expect(h.scroll.scrollTop).toBe(980);
    touch('touchstart', 350, 50);
    expect(touch('touchmove', 230, 70)).toBe(false);
    touch('touchend', 230, 71);
    h.frame(91);
    expect(h.scroll.scrollTop).toBe(980);
    release();
  } finally {
    h.surface.destroy();
  }
});

it('publishes the destination cards before an Android list swipe is painted', async () => {
  vi.spyOn(Platform, 'isAndroidApp', 'get').mockReturnValue(true);
  const h = harness(false, true, false, { scrollReservePx: 400 });
  try {
    h.surface.update(rows(1000), presentation);
    const row = expectDefined(h.surface.element('n.md:1'));
    const touch = (type: string, y: number) => {
      const contact = { identifier: 1, clientX: 60, clientY: y } as Touch;
      const event = new TouchEvent(type, { bubbles: true, cancelable: true, touches: [contact] });
      row.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(touch('touchstart', 1600)).toBe(false);
    expect(touch('touchmove', 100)).toBe(true);
    h.frame();
    await Promise.resolve();
    expect(h.scroll.scrollTop).toBe(1500);
    expect(h.surface.element('n.md:35')?.isConnected).toBe(true);
  } finally {
    h.surface.destroy();
  }
});

it('restores a sampled list in the middle and recalibrates after its contents change', () => {
  const mobile = {
    ...presentation,
    indexedHeights: { group: 32, task: 48, sampleOpeningTasks: true },
  };
  const data = rows(1000);
  const h = harness(false, true, false, { scrollReservePx: 400 });
  for (let n = 0; n < 1000; n++) h.heights.set(`n.md:${n}`, 96);
  h.surface.update(data, mobile);
  h.scrollTo(48000);
  h.frame();
  const position = h.surface.captureScroll();
  expect(position.anchor?.key).toBeDefined();
  expect(position.anchor).not.toHaveProperty('previousOrder');
  expect(JSON.parse(JSON.stringify(position))).toEqual(position);
  h.surface.destroy();

  const restored = harness(false, true, false, { scrollReservePx: 400 });
  try {
    for (const [key, height] of h.heights) restored.heights.set(key, height);
    restored.surface.restoreScroll(position);
    restored.surface.update(data, mobile);
    restored.frame();
    expect(restored.scroll.scrollHeight).toBe(96000);
    expect(restored.scroll.scrollTop).toBe(48000);
    const replacement = indexedRows(
      Array.from({ length: 1000 }, (_, line) => ({
        kind: 'task' as const,
        key: String(line),
        taskKey: String(line),
        task: task({ title: String(line) }),
      })),
    );
    restored.scrollTo(0);
    restored.surface.update(replacement, mobile);
    restored.frame();
    expect(restored.scroll.scrollHeight).toBe(48000);
  } finally {
    restored.surface.destroy();
  }
});

it.each([400, 'interactive', 'search'] as const)(
  'reuses settled row heights with buffer %s until a resize or range change',
  (scrollReservePx) => {
    const h = harness(false, false, false, { scrollReservePx });
    try {
      h.surface.update(rows(1000), presentation);
      h.scrollTo(1200);
      h.frame();
      const keys = h.surface.mountedKeys();
      const measure = vi.fn();
      h.onMeasure(measure);
      h.scrollTo(1224);
      h.frame();
      expect(h.surface.mountedKeys()).toEqual(keys);
      expect(measure).not.toHaveBeenCalled();
      // WebView sends a native echo after the touch frame published the scrollTop change.
      h.scroll.dispatchEvent(new Event('scroll'));
      h.frame();
      expect(measure).not.toHaveBeenCalled();

      h.heights.set('n.md:20', 72);
      h.resize();
      h.scrollTo(1248);
      h.frame();
      expect(h.scroll.scrollTop).toBe(1272);
      expect(measure).toHaveBeenCalled();

      measure.mockClear();
      h.scrollTo(6000);
      h.frame();
      expect(h.surface.mountedKeys()).not.toEqual(keys);
      expect(measure).toHaveBeenCalled();
    } finally {
      h.surface.destroy();
    }
  },
);

it('reuses settled Timeline geometry on a native scroll and measures coalesced resize or receipt work', async () => {
  const h = observedTimelinePane();
  try {
    h.surface.update(rows(1000), presentation);
    h.frame();
    const keys = h.surface.mountedKeys();
    const measure = vi.fn();
    h.onMeasure(measure);
    h.scrollTo(48);
    h.frame();
    expect(h.surface.mountedKeys()).toEqual(keys);
    expect(measure).not.toHaveBeenCalled();

    h.heights.set('n.md:0', 72);
    h.scrollTo(96);
    h.resize();
    h.frame();
    expect(h.scroll.scrollTop).toBe(120);
    measure.mockClear();
    h.heights.set('n.md:0', 84);
    h.surface.refreshMeasurements();
    h.scrollTo(144);
    await Promise.resolve();
    expect(h.scroll.scrollTop).toBe(156);
    expect(measure).toHaveBeenCalled();

    measure.mockClear();
    h.scrollTo(1200);
    h.frame();
    expect(h.surface.mountedKeys()).not.toEqual(keys);
    expect(measure).toHaveBeenCalled();
  } finally {
    h.surface.destroy();
  }
});

it('keeps taps and horizontal gestures cold, then covers the first vertical reversal', () => {
  vi.useFakeTimers();
  const h = harness(false, false, false, { scrollReservePx: 'interactive' });
  try {
    h.surface.update(rows(1000), presentation);
    const cold = h.surface.mountedKeys();
    vi.advanceTimersByTime(500);
    h.frame();
    expect(h.surface.mountedKeys()).toEqual(cold);
    h.scroll.dispatchEvent(new TouchEvent('touchstart'));
    h.scroll.dispatchEvent(new WheelEvent('wheel', { deltaX: 160 }));
    h.frame();
    expect(h.surface.mountedKeys()).toEqual(cold);
    h.scroll.dispatchEvent(new WheelEvent('wheel', { deltaY: 180 }));
    h.frame();
    expect(h.surface.mountedKeys().length).toBeGreaterThan(cold.length);
    h.scrollTo(1920);
    h.frame();
    const clicked = expectDefined(h.surface.element('n.md:36'));
    h.scrollTo(1680);
    expect(h.surface.reveal('n.md:36')).toBe(clicked);
    expect(h.surface.mountedKeys().length).toBeLessThan(40);
  } finally {
    h.surface.destroy();
    vi.useRealTimers();
  }
});

it('limits newly mounted offscreen rows on a distant list seek and keeps the landing clickable', async () => {
  const h = harness(false, false, false, { scrollReservePx: 600 });
  try {
    h.surface.update(rows(2000), presentation);
    h.frame();
    h.mount.mockClear();
    h.scrollTo(14400);
    await Promise.resolve();
    expect(h.surface.element('n.md:305')?.isConnected).toBe(true);
    expect(h.mount.mock.calls.length).toBeLessThanOrEqual(36);
    h.size(600, 960);
    h.resize();
    h.frame();
    h.scrollTo(48000);
    await Promise.resolve();
    h.scrollTo(47040);
    await Promise.resolve();
    expect(h.surface.element('n.md:980')?.isConnected).toBe(true);
  } finally {
    h.surface.destroy();
  }
});

it('publishes clickable canonical Timeline rows before a large wheel handler returns', () => {
  const h = harness(false, false, false, { scrollReservePx: 'timeline' });
  const selected = vi.fn();
  try {
    h.surface.update(rows(1000), presentation);
    const measure = vi.fn();
    h.onMeasure(measure);
    for (const [dy, key] of [
      [14400, 'n.md:305'],
      [-9600, 'n.md:105'],
    ] as const) {
      expect(h.surface.element(key)).toBeUndefined();
      const event = new WheelEvent('wheel', { cancelable: true, deltaY: dy });
      h.scroll.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      const row = expectDefined(h.surface.element(key));
      expect(row.isConnected).toBe(true);
      expect(row.closest('[hidden]')).toBeNull();
      row.addEventListener('click', () => {
        selected(key);
      });
      row.click();
      expect(selected).toHaveBeenLastCalledWith(key);
    }
    expect(measure).not.toHaveBeenCalled();
    h.frame();
    expect(measure).toHaveBeenCalled();
    expect(h.surface.element('n.md:105')?.isConnected).toBe(true);
  } finally {
    h.surface.destroy();
  }
});

it('restores the full Timeline reserve when the pane was hidden during a native seek refill', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const h = observedTimelinePane();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  try {
    h.surface.update(rows(2000), presentation);
    h.frame();
    h.scrollTo(14400);
    await Promise.resolve();
    expect(h.surface.mountedKeys().length).toBeLessThanOrEqual(15);
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(450);
    h.frame();
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    h.frame();
    expect(h.surface.mountedKeys().length).toBeGreaterThan(25);
    expect(h.surface.element('n.md:305')?.isConnected).toBe(true);
  } finally {
    h.surface.destroy();
    hidden.mockRestore();
    vi.useRealTimers();
  }
});

it('keeps native Timeline landings compact through a reversal, then refills around the same card', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const h = harness(false, false, false, { scrollReservePx: 'timeline', stagedMounts: 'detached' });
  try {
    h.surface.update(rows(2000), presentation);
    h.frame();
    for (const top of [14400, 28800, 9600]) {
      h.mount.mockClear();
      h.scrollTo(top);
      await Promise.resolve();
      for (let index = top / 48; index < (top + 480) / 48; index++)
        expect(h.surface.element(`n.md:${index}`)?.isConnected).toBe(true);
      expect(h.mount.mock.calls.length).toBeLessThanOrEqual(15);
    }
    const landing = expectDefined(h.surface.element('n.md:200'));
    expect(landing.isConnected).toBe(true);
    const position = landing.getBoundingClientRect().top;
    const compactCount = h.surface.mountedKeys().length;
    vi.advanceTimersByTime(399);
    h.frame();
    expect(h.surface.mountedKeys()).toHaveLength(compactCount);
    for (let i = 0; i < 12; i++) {
      vi.advanceTimersByTime(50);
      h.frame();
    }
    expect(h.surface.mountedKeys().length).toBeGreaterThan(compactCount);
    expect(h.surface.element('n.md:200')).toBe(landing);
    expect(landing.getBoundingClientRect().top).toBe(position);
    h.scrollTo(28800);
    await Promise.resolve();
    // Four rows is less than half a viewport but more than the compact landing's margin.
    h.scrollTo(28608);
    await Promise.resolve();
    expect(h.surface.element('n.md:596')?.isConnected).toBe(true);
  } finally {
    h.surface.destroy();
    vi.useRealTimers();
  }
});

it('publishes only the visible destination and a small margin throughout repeated multi-screen Timeline jumps', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const h = harness(false, false, false, { scrollReservePx: 'timeline', stagedMounts: 'detached' });
  try {
    h.surface.update(rows(2000), presentation);
    let visible: HTMLElement | undefined;
    for (const [top, delta] of [
      [14400, 14400],
      [9600, -4800],
    ] as const) {
      h.mount.mockClear();
      h.scroll.dispatchEvent(new WheelEvent('wheel', { cancelable: true, deltaY: delta }));
      expect(h.scroll.scrollTop).toBe(top);
      for (let index = top / 48; index < (top + 480) / 48; index++)
        expect(h.surface.element(`n.md:${index}`)?.isConnected).toBe(true);
      expect(h.mount.mock.calls.length).toBeLessThanOrEqual(15);
      const measure = vi.fn();
      h.onMeasure(measure);
      h.surface.refreshMeasurements();
      h.frame();
      expect(measure).toHaveBeenCalled();
      expect(h.surface.mountedKeys().length).toBeLessThanOrEqual(15);
      vi.advanceTimersByTime(100);
      h.frame();
      expect(h.mount.mock.calls.length).toBeLessThanOrEqual(15);
      visible = h.surface.element(`n.md:${top / 48 + 3}`);
    }
    const current = expectDefined(visible);
    const inspect = vi.fn();
    current.addEventListener('click', inspect);
    current.click();
    expect(inspect).toHaveBeenCalledOnce();
    const top = current.getBoundingClientRect().top;
    h.heights.set('n.md:192', 144);
    vi.advanceTimersByTime(290);
    for (let i = 0; i < 12; i++) {
      h.mount.mockClear();
      vi.advanceTimersByTime(50);
      h.frame();
      expect(h.mount.mock.calls.length).toBeLessThanOrEqual(4);
      expect(current.getBoundingClientRect().top).toBe(top);
    }
    expect(h.surface.mountedKeys().length).toBeGreaterThan(25);
    expect(h.surface.element('n.md:203')).toBe(current);
    expect(current.getBoundingClientRect().top).toBe(top);
  } finally {
    h.surface.destroy();
    vi.useRealTimers();
  }
});

it('keeps a retained Timeline step and its native echo measured until a resize arrives', () => {
  const h = observedTimelinePane();
  const wheel = (deltaY: number): void => {
    const event = new WheelEvent('wheel', { cancelable: true, deltaY });
    h.scroll.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  };
  try {
    h.surface.update(rows(2000), presentation);
    h.scrollTo(48);
    h.frame();
    const keys = h.surface.mountedKeys();
    const measure = vi.fn();
    h.onMeasure(measure);
    wheel(480);
    h.frame();
    expect(h.surface.mountedKeys()).toEqual(keys);
    expect(measure).not.toHaveBeenCalled();
    h.scroll.dispatchEvent(new Event('scroll'));
    h.frame();
    expect(measure).not.toHaveBeenCalled();

    h.heights.set('n.md:0', 72);
    h.resize();
    wheel(-480);
    h.scroll.dispatchEvent(new Event('scroll'));
    h.frame();
    expect(measure).toHaveBeenCalled();
    expect(h.scroll.scrollTop).toBe(72);
  } finally {
    h.surface.destroy();
  }
});

it('keeps a covered 933px wheel step and limits successive 1200px steps after a 6500px jump', () => {
  const h = harness(false, false, false, { scrollReservePx: 'timeline' });
  try {
    h.size(700, 933);
    h.surface.update(rows(2000), presentation);
    const wheel = (deltaY: number) => {
      h.mount.mockClear();
      const event = new WheelEvent('wheel', { cancelable: true, deltaY });
      h.scroll.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    };
    const previous = h.surface.mountedKeys();
    wheel(933);
    expect(h.surface.mountedKeys()).toEqual(previous);
    expect(h.mount).not.toHaveBeenCalled();
    for (const step of [6500, 1200, 1200]) {
      wheel(step);
      const top = h.scroll.scrollTop;
      for (let i = Math.floor(top / 48); i < Math.ceil((top + 933) / 48); i++)
        expect(h.surface.element(`n.md:${i}`)?.isConnected).toBe(true);
      expect(h.surface.mountedKeys().length).toBeLessThanOrEqual(25);
    }
  } finally {
    h.surface.destroy();
  }
});

it.each(['native step', 'source replacement', 'suspension'] as const)(
  'retires the Timeline wheel reserve timeout on %s',
  (action) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const h = harness(false, false, false, { scrollReservePx: 'timeline' });
    try {
      h.surface.update(rows(2000), presentation);
      h.scroll.dispatchEvent(new WheelEvent('wheel', { cancelable: true, deltaY: 14400 }));
      h.frame();
      expect(h.surface.mountedKeys().length).toBeLessThanOrEqual(15);
      if (action === 'suspension') h.surface.suspend(true);
      else {
        if (action === 'native step') h.scrollTo(14500);
        else h.surface.update(rows(2500), presentation);
        h.frame();
        expect(h.surface.mountedKeys().length).toBeGreaterThan(25);
      }
      vi.advanceTimersByTime(900);
      expect(h.pending()).toBe(0);
    } finally {
      h.surface.destroy();
      vi.useRealTimers();
    }
  },
);

it('prepares search results when a measurement observes the first wheel step before its scroll event', () => {
  const h = harness(false, true, false, { scrollReservePx: 'search' });
  try {
    h.size(300, 288);
    h.surface.update(rows(1000), presentation);
    h.scroll.scrollTop = 320;
    h.surface.refreshMeasurements();
    h.frame();
    expect(h.surface.element('n.md:24')?.isConnected).toBe(true);
    h.scroll.dispatchEvent(new Event('scroll'));
    h.frame();
    expect(h.surface.mountedKeys().length).toBeLessThan(52);
  } finally {
    h.surface.destroy();
  }
});

it('starts preparing a touched column only once a single finger moves vertically', () => {
  const h = harness(false, false, false, { scrollReservePx: 'interactive' });
  const touch = (type: string, x: number, y: number): void => {
    h.scroll.dispatchEvent(
      new TouchEvent(type, { touches: [{ clientX: x, clientY: y } as Touch] }),
    );
  };
  try {
    h.surface.update(rows(1000), presentation);
    const cold = h.surface.mountedKeys();
    touch('touchstart', 50, 100);
    touch('touchmove', 150, 101);
    h.frame();
    expect(h.surface.mountedKeys()).toEqual(cold);
    touch('touchstart', 50, 100);
    touch('touchmove', 51, 65);
    h.frame();
    expect(h.surface.mountedKeys().length).toBeGreaterThan(cold.length);
  } finally {
    h.surface.destroy();
  }
});

it('keeps the visited rows when a visible task receives focus and is revealed after fast scrolling', () => {
  const h = harness(false, false, false, { scrollReservePx: 400 });
  h.surface.update(rows(1000), presentation);
  for (const top of [400, 900, 1500, 2100, 2700, 3300, 3900, 3300]) {
    h.scrollTo(top);
    h.frame();
  }
  const visited = h.surface.mountedKeys();
  expect(visited.length).toBeGreaterThan(80);
  h.mountedChanged.mockClear();
  for (const key of ['n.md:72', 'n.md:75']) {
    const clicked = expectDefined(h.surface.element(key));
    clicked.focus({ preventScroll: true });
    expect(h.surface.reveal(key)).toBe(clicked);
    h.frame();
    expect(h.host.ownerDocument.activeElement).toBe(clicked);
    expect(h.surface.mountedKeys()).toEqual(visited);
  }
  expect(h.mountedChanged).not.toHaveBeenCalled();
  h.scrollTo(2700);
  h.frame();
  expect(h.surface.element('n.md:60')?.isConnected).toBe(true);
  expect(h.surface.element('n.md:75')).toBe(h.host.ownerDocument.activeElement);
  h.scrollTo(24000);
  h.frame();
  const focused = expectDefined(h.surface.element('n.md:75'));
  expect(h.host.ownerDocument.activeElement).toBe(focused);
  focused.blur();
  h.frame();
  expect(h.surface.element('n.md:75')).toBeUndefined();
  h.surface.destroy();
});

it('rebuilds a buffered range after failed measurement retires its rows', () => {
  const h = harness(false, false, false, { scrollReservePx: 400 });
  h.surface.update(rows(100), presentation);
  h.onMeasure(() => {
    throw new Error('Measurement failed');
  });
  h.resize();
  h.frame();
  expect(h.surface.mountedKeys()).toHaveLength(0);
  h.onMeasure(undefined);
  h.surface.resume();
  expect(h.surface.element('n.md:0')?.isConnected).toBe(true);
  h.surface.destroy();
});

it('admits an adopted owner before coalescing a pending old-window frame', () => {
  const h = harness();
  h.surface.update(rows(1000), presentation);
  h.scrollTo(480);
  const oldFrame = expectDefined([...h.frames.values()][0]);
  const cancel = vi.spyOn(window, 'cancelAnimationFrame');
  const owner = taskViewportOwner();
  owner.doc.body.append(h.scroll);
  h.scrollTo(47520.5);
  expect(owner.frames.size).toBe(1);
  expect(cancel).toHaveBeenCalled();
  owner.flush();
  expect(h.surface.element('n.md:999')?.isConnected).toBe(true);
  expect([...h.surface.cards()].length).toBeLessThan(30);
  expect(taskKeys(h.surface.rows)).toHaveLength(1000);
  expect(h.scroll.scrollTop).toBe(47520.5);
  h.scrollTo(24000);
  const currentFrame = [...owner.frames.values()][0];
  oldFrame(0);
  expect([...owner.frames.values()]).toEqual([currentFrame]);
  owner.flush();
  expect(h.surface.element('n.md:500')?.isConnected).toBe(true);
  h.surface.destroy();
  owner.destroy();
});

it.each(['same owner', 'adopted owner'] as const)(
  'recovers from transient inactivity on ordinary scroll in the %s without refreshing',
  (destination) => {
    const h = harness();
    h.surface.update(rows(1000), presentation);
    h.scroll.remove();
    h.resize();
    h.frame();
    const mounted = h.mount.mock.calls.length;
    expect(h.pending()).toBe(0);
    const owner = destination === 'adopted owner' ? taskViewportOwner() : undefined;
    (owner?.doc ?? document).body.append(h.scroll);
    h.scrollTo(47520);
    if (owner === undefined) h.frame();
    else owner.flush();
    expect(h.surface.element('n.md:999')?.isConnected).toBe(true);
    expect(h.mount.mock.calls.length).toBeGreaterThan(mounted);
    expect([...h.surface.cards()].length).toBeLessThan(30);
    expect(taskKeys(h.surface.rows)).toHaveLength(1000);
    h.surface.destroy();
    expect(h.observed.size).toBe(0);
    expect(owner?.observers.every(({ elements }) => elements.size === 0) ?? true).toBe(true);
    owner?.destroy();
  },
);

it('keeps resize recovery alive after a zero-sized frame without mounting while hidden', () => {
  const h = harness();
  h.surface.update(rows(1000), presentation);
  h.scrollTo(47520);
  h.size(0, 0);
  h.frame();
  const mounted = h.mount.mock.calls.length;
  h.resize();
  expect(h.pending()).toBe(0);
  expect(h.mount).toHaveBeenCalledTimes(mounted);
  h.size(600, 480);
  if (h.observed.has(h.scroll)) h.resize();
  h.frame();
  expect(h.surface.element('n.md:999')?.isConnected).toBe(true);
  h.surface.destroy();
});

it('retired observer, font and frame callbacks cannot change current work or revive a destroyed surface', () => {
  const h = harness();
  const fontEvents = vi.spyOn(document.fonts, 'addEventListener');
  h.surface.update(rows(1000), presentation);
  const oldResize = h.resizeCallback();
  const oldFont = expectDefined(fontEvents.mock.calls.find(([name]) => name === 'loadingdone'))[1];
  h.scrollTo(480);
  const oldFrame = expectDefined([...h.frames.values()][0]);
  const owner = taskViewportOwner();
  owner.doc.body.append(h.scroll);
  // Explicit update isolates stale-callback safety from admission, tested separately above.
  h.surface.update(rows(1000), presentation);
  const deliverOld = () => {
    oldResize([], {} as ResizeObserver);
    if (typeof oldFont === 'function') oldFont(new Event('loadingdone'));
    else oldFont.handleEvent(new Event('loadingdone'));
    oldFrame(0);
  };
  h.scrollTo(47520);
  const pending = [...owner.frames];
  const mounts = h.mount.mock.calls.length;
  deliverOld();
  expect([...owner.frames]).toEqual(pending);
  expect(h.mount).toHaveBeenCalledTimes(mounts);
  owner.flush();
  expect(h.surface.element('n.md:999')?.isConnected).toBe(true);
  const requests = owner.request.mock.calls.length;
  deliverOld();
  expect(owner.request).toHaveBeenCalledTimes(requests);
  h.surface.destroy();
  deliverOld();
  for (const { callback } of owner.observers) callback([], {} as ResizeObserver);
  h.scroll.dispatchEvent(new owner.win.Event('scroll'));
  owner.flush();
  expect(h.host.children).toHaveLength(0);
  expect(owner.observers.every(({ elements }) => elements.size === 0)).toBe(true);
  expect(h.reportFailure).not.toHaveBeenCalled();
  owner.destroy();
});

it('a cancelled same-owner frame cannot consume a newer frame after temporary inactivity', () => {
  const h = harness();
  h.surface.update(rows(1000), presentation);
  h.scrollTo(480);
  const retired = expectDefined([...h.frames.values()][0]);
  h.size(600, 0);
  h.resize();
  h.size(600, 480);
  h.scrollTo(47520);
  const current = [...h.frames];
  const mounted = h.mount.mock.calls.length;
  retired(0);
  expect([...h.frames]).toEqual(current);
  expect(h.mount).toHaveBeenCalledTimes(mounted);
  h.frame();
  expect(h.surface.element('n.md:999')?.isConnected).toBe(true);
  h.surface.destroy();
});

it.each(['fontWeight', 'fontStyle', 'letterSpacing', 'fontSize'] as const)(
  'invalidates offscreen task heights after a loaded %s change without font loading',
  (property) => {
    const h = harness();
    h.heights.set('n.md:0', 96);
    h.surface.update(rows(100), presentation);
    h.surface.reveal('n.md:99');
    expect(h.scroll.scrollTop).toBe(4368);
    h.heights.clear();
    h.resize();
    h.frame();
    h.scrollTo(4300.25);
    h.frame();
    expect(h.scroll.scrollTop).toBe(4300.25);
    h.surface.reveal('n.md:99');
    expect(h.scroll.scrollTop).toBe(4368);
    h.host.style[property] = {
      fontWeight: '900',
      fontStyle: 'italic',
      letterSpacing: '2px',
      fontSize: '24px',
    }[property];
    h.resize();
    h.frame();
    h.surface.reveal('n.md:99');
    expect(h.scroll.scrollTop).toBe(4320);
    expect([...h.surface.cards()].length).toBeLessThan(30);
    h.surface.destroy();
  },
);

describe('task anchor through replacement estimates', () => {
  const estimated = { ...presentation, estimate: () => 64 };
  it.each(['frame', 'update', 'resume'] as const)(
    'retains a tall keyed anchor and corrects only preceding growth on %s',
    (route) => {
      const h = harness();
      const list = rows(100);
      h.heights.set('n.md:2', 120);
      h.surface.update(list, estimated);
      h.scrollTo(176);
      h.frame();
      const anchor = expectDefined(h.surface.element('n.md:2'));
      expect(anchor.getBoundingClientRect().top).toBe(-80);
      expect(anchor.getBoundingClientRect().bottom).toBe(40);
      h.heights.set('n.md:0', 68);
      h.heights.set('n.md:2', 160);
      h.style('fontWeight', '800');
      h.scrollTo(176.5);
      if (route === 'frame') h.frame();
      else if (route === 'update') h.surface.update(list, estimated);
      else {
        h.surface.suspend();
        h.surface.update(list, estimated);
        h.surface.resume();
      }
      expect(h.reportFailure).not.toHaveBeenCalled();
      const retained = expectDefined(h.surface.element('n.md:2'));
      if (route !== 'resume') expect(retained).toBe(anchor);
      expect(retained.getBoundingClientRect().top).toBe(-80.5);
      expect(h.scroll.scrollTop).toBe(196.5);
    },
  );
  it('keeps an anchor whose offset exceeds replacement overscan mounted for measurement', () => {
    const h = harness();
    h.heights.set('n.md:0', 1000);
    h.surface.update(rows(100), estimated);
    h.scrollTo(800);
    h.frame();
    const anchor = expectDefined(h.surface.element('n.md:0'));
    h.style('fontStyle', 'italic');
    h.heights.set('n.md:0', 1100);
    h.scrollTo(800.5);
    h.frame();
    expect(h.surface.element('n.md:0')).toBe(anchor);
    expect(anchor.getBoundingClientRect().top).toBe(-800.5);
    expect(anchor.getBoundingClientRect().bottom).toBe(299.5);
  });
  it.each([true, false])(
    'anchors the last four visible pixels with padding (same host %s)',
    (sameHost) => {
      const h = harness(false, sameHost);
      h.style('paddingTop', '8px');
      if (!sameHost) h.origin(100);
      h.heights.set('n.md:0', 120);
      h.surface.update(rows(100), estimated);
      h.scrollTo(sameHost ? 124 : 224);
      h.frame();
      const anchor = expectDefined(h.surface.element('n.md:0'));
      expect(anchor.getBoundingClientRect().bottom).toBe(4);
      h.heights.set('n.md:0', 160);
      h.style('letterSpacing', '1px');
      h.scrollTo(sameHost ? 124.5 : 224.5);
      h.frame();
      expect(h.surface.element('n.md:0')).toBe(anchor);
      expect(anchor.getBoundingClientRect().top).toBe(-116.5);
    },
  );
  it.each([true, false])(
    'preserves zero scroll through anchored update and resume (same host %s)',
    (sameHost) => {
      const h = harness(false, sameHost);
      h.style('paddingTop', '8px');
      if (!sameHost) {
        h.origin(100);
        Object.defineProperty(h.host, 'clientTop', { value: 2 });
      }
      const list = rows(100);
      h.surface.update(list, estimated);
      h.writes.mockClear();
      h.surface.update(list, estimated);
      h.surface.suspend();
      h.surface.update(list, estimated);
      h.surface.resume();
      h.surface.resume();
      expect(h.scroll.scrollTop).toBe(0);
      expect(h.writes).not.toHaveBeenCalled();
      expect(h.surface.element('n.md:0')?.getBoundingClientRect().top).toBe(sameHost ? 8 : 110);
    },
  );
  it('gives explicit reveal priority over a layout anchor and preserves ordinary elastic scroll', () => {
    const h = harness(false, true);
    h.style('paddingTop', '8px');
    h.heights.set('n.md:0', 120);
    h.surface.update(rows(100), estimated);
    h.scrollTo(88);
    h.frame();
    h.style('fontWeight', '800');
    h.surface.reveal('n.md:99');
    const target = expectDefined(h.surface.element('n.md:99'));
    expect(target.getBoundingClientRect().bottom).toBeLessThanOrEqual(480);
    expect(target.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
    h.surface.reveal('n.md:0');
    h.writes.mockClear();
    for (const top of [88.5, -12, -12, 88.5]) {
      h.scrollTo(top);
      h.frame();
    }
    expect(h.writes).not.toHaveBeenCalled();
  });
});

describe('explicit task reveal through destination measurement', () => {
  it.each([172, 900])(
    'retains the requested far row with actual height%s through native clamping and observer frames',
    (height) => {
      const h = harness(true);
      h.size(390, 684);
      for (let index = 0; index < 4000; index++) h.heights.set(`n.md:${index}`, height);
      h.surface.update(rows(4000), { ...presentation, estimate: () => 64 });
      h.style('fontWeight', '800');
      const key = 'n.md:3999';
      const requested = expectDefined(h.surface.reveal(key));
      const checkVisible = () => {
        expect(h.reportFailure).not.toHaveBeenCalled();
        expect(h.surface.element(key)).toBe(requested);
        expect(requested.isConnected).toBe(true);
        const rect = requested.getBoundingClientRect();
        expect(rect.bottom).toBeGreaterThan(0);
        expect(rect.top).toBeLessThan(684);
        expect(Number.isFinite(h.scroll.scrollTop)).toBe(true);
        expect(h.scroll.scrollTop).toBeGreaterThan(0);
        expect([...h.surface.cards()].length).toBeLessThan(30);
      };
      checkVisible();
      const initialTop = h.scroll.scrollTop;
      for (let frame = 0; frame < 3; frame++) {
        h.resize();
        h.scrollTo(h.scroll.scrollTop);
        h.frame();
        checkVisible();
      }
      expect(h.scroll.scrollTop).toBe(initialTop);
      // A tall row already intersects: repeating reveal must retain that native viewport.
      h.writes.mockClear();
      expect(h.surface.reveal(key)).toBe(requested);
      expect(h.writes).not.toHaveBeenCalled();
      h.scrollTo(initialTop - 0.5);
      h.frame();
      expect(h.scroll.scrollTop).toBe(initialTop - 0.5);
      expect(h.writes).not.toHaveBeenCalled();
      checkVisible();
    },
  );
});

it('exposes the actual sparse mounted keys and wakes existing measurements', () => {
  const h = harness();
  h.surface.update(rows(1200), presentation);
  expect(h.surface.mountedKeys()).toEqual([...h.surface.cards()].map(([key]) => key));
  const first = expectDefined(h.surface.mountedKeys()[0]);
  h.heights.set(first, 300);
  h.surface.refreshMeasurements();
  expect(h.frames.size).toBeGreaterThan(0);
  h.surface.destroy();
});

it('indexes compact numeric payloads without snapshot fields', () => {
  const compact = indexedRows([{ kind: 'task', key: 'occurrence', taskKey: 'physical', task: 42 }]);
  expect(compact.task('occurrence')).toBe(42);
  expect(compact.physicalKey('occurrence')).toBe('physical');
  expect(compact.firstOccurrenceOf('physical')).toBe('occurrence');
});

describe('synchronous reveal convergence', () => {
  it.each([35.5, 18])('keeps the final short row visible after measurement: %s', (actual) => {
    const h = harness(true);
    h.size(600, 935);
    h.style('paddingTop', '8px');
    h.style('paddingBottom', '8px');
    for (let n = 0; n < 1201; n++) h.heights.set(`n.md:${n}`, actual);
    h.surface.update(rows(1201), { ...presentation, estimate: () => 64 });
    const target = expectDefined(h.surface.reveal('n.md:1200'));
    const visible = () => {
      const rect = target.getBoundingClientRect();
      expect(rect.top).toBeGreaterThanOrEqual(0);
      expect(rect.bottom).toBeLessThanOrEqual(935);
      expect(target.isConnected).toBe(true);
      expect(h.reportFailure).not.toHaveBeenCalled();
      expect([...h.surface.cards()].length).toBeLessThan(120);
    };
    visible();
    const settledTop = h.scroll.scrollTop;
    for (let i = 0; i < 8; i++) {
      h.resize();
      h.frame();
      visible();
    }
    expect(h.scroll.scrollTop).toBe(settledTop);
    h.scrollTo(settledTop - 80.5);
    h.writes.mockClear();
    h.frame();
    expect(h.scroll.scrollTop).toBe(settledTop - 80.5);
    expect(h.writes).not.toHaveBeenCalled();
  });
  it.each([600, 1200])(
    'settles variable grouped rows at %s while retaining the focused input',
    (line) => {
      const h = harness(true);
      h.size(390, 684);
      h.style('paddingTop', '8px');
      h.style('paddingBottom', '8px');
      const list = rows(1201);
      const grouped = indexedRows(
        [...list.slice(0, list.rowCount)].flatMap((row, index): TaskListRow[] =>
          index % 100 === 0
            ? [
                {
                  kind: 'group',
                  key: `group:${index}`,
                  label: 'Group',
                  count: 100,
                  first: index === 0,
                },
                row,
              ]
            : [row],
        ),
      );
      for (let n = 0; n < 1201; n++) h.heights.set(`n.md:${n}`, n % 3 === 0 ? 90 : 18);
      h.surface.update(grouped, { ...presentation, estimate: () => 64 });
      const first = expectDefined(h.surface.element('n.md:0'));
      const input = first.createEl('input');
      input.value = 'capture draft';
      input.focus();
      input.setSelectionRange(4, 4);
      const target = expectDefined(h.surface.reveal(`n.md:${line}`));
      for (let i = 0; i < 8; i++) {
        expect(target.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
        expect(target.getBoundingClientRect().bottom).toBeLessThanOrEqual(684);
        expect(input.isConnected).toBe(true);
        expect(document.activeElement).toBe(input);
        expect(input.selectionStart).toBe(4);
        expect([...h.surface.cards()].length).toBeLessThan(120);
        h.resize();
        h.frame();
      }
      expect(h.reportFailure).not.toHaveBeenCalled();
    },
  );
  it.each([
    'removed',
    'revision',
    'destroyed',
    'owner',
    'detached',
    'suspended',
    'hidden',
    'reentrant reveal',
  ] as const)('cancels old reveal authority when %s during measurement', (change) => {
    const h = harness(true);
    const list = rows(1201);
    h.surface.update(list, presentation);
    const owner = change === 'owner' ? taskViewportOwner() : undefined;
    let latestTop = 0;
    h.onMeasure((key) => {
      if (key !== 'n.md:1200') return;
      h.onMeasure(undefined);
      if (change === 'removed') h.surface.update(rows(2), presentation);
      else if (change === 'revision') h.surface.update(list, { ...presentation, revision: 'new' });
      else if (change === 'destroyed') h.surface.destroy();
      else if (change === 'detached') h.scroll.remove();
      else if (change === 'suspended') h.surface.suspend();
      else if (change === 'hidden') h.size(0, 0);
      else if (owner !== undefined) owner.doc.body.append(h.scroll);
      else h.surface.reveal('n.md:0');
      latestTop = h.scroll.scrollTop;
      h.writes.mockClear();
    });
    expect(h.surface.reveal('n.md:1200')).toBeUndefined();
    expect(h.scroll.scrollTop).toBe(latestTop);
    expect(h.writes).not.toHaveBeenCalled();
    expect(h.reportFailure).not.toHaveBeenCalled();
    h.surface.destroy();
    owner?.destroy();
  });
  it('reports finite nonconvergence without returning a false success or leaking scroll correction', () => {
    const h = harness(true);
    for (let n = 0; n < 1201; n++) h.heights.set(`n.md:${n}`, 1);
    h.surface.update(rows(1201), { ...presentation, estimate: () => 64 });
    h.writes.mockClear();
    let targetReads = 0;
    h.onMeasure((key) => {
      if (key === 'n.md:1200') targetReads++;
    });
    expect(h.surface.reveal('n.md:1200')).toBeUndefined();
    expect(h.reportFailure).toHaveBeenCalledTimes(1);
    expect(targetReads).toBe(16);
    expect([...h.surface.cards()].length).toBeLessThan(500);
    expect(h.writes).not.toHaveBeenCalled();
    h.resize();
    h.frame();
    expect(h.writes).not.toHaveBeenCalled();
    expect(h.pending()).toBe(0);
  });
  it.each([40, -40])('corrects actual row placement by %s pixels before returning', (offset) => {
    const h = harness(true);
    h.surface.update(rows(1201), presentation);
    if (offset < 0) h.scrollTo(40000);
    const original = expectDefined(h.mount.getMockImplementation());
    h.mount.mockImplementation((host, row) => {
      const mounted = original(host, row);
      const read = mounted.element.getBoundingClientRect.bind(mounted.element);
      mounted.element.getBoundingClientRect = () => {
        const rect = read();
        return { ...rect, top: rect.top + offset, bottom: rect.bottom + offset };
      };
      return mounted;
    });
    h.writes.mockClear();
    const target = expectDefined(h.surface.reveal('n.md:600'));
    expect(target.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
    expect(target.getBoundingClientRect().bottom).toBeLessThanOrEqual(480);
    expect(h.writes).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 8; i++) {
      h.resize();
      h.frame();
    }
    expect(target.isConnected).toBe(true);
    expect(target.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
    expect(target.getBoundingClientRect().bottom).toBeLessThanOrEqual(480);
    expect(h.reportFailure).not.toHaveBeenCalled();
  });
  it('reports a native setter that cannot place the target rather than returning an offscreen row', () => {
    const h = harness();
    h.surface.update(rows(1201), presentation);
    Object.defineProperty(h.scroll, 'scrollTop', {
      get: () => 0,
      set: () => undefined,
      configurable: true,
    });
    expect(h.surface.reveal('n.md:1200')).toBeUndefined();
    expect(h.reportFailure).toHaveBeenCalledTimes(1);
    h.resize();
    h.frame();
    expect(h.pending()).toBe(0);
  });
  it('rejects changing geometry within the pass cap without scheduling a correction loop', () => {
    const h = harness(true);
    h.surface.update(rows(1201), presentation);
    let reads = 0;
    h.onMeasure((key) => {
      if (key === 'n.md:1200') h.heights.set(key, ++reads % 2 === 0 ? 49 : 80);
    });
    h.writes.mockClear();
    expect(h.surface.reveal('n.md:1200')).toBeUndefined();
    expect(reads).toBe(16);
    expect(h.reportFailure).toHaveBeenCalledTimes(1);
    expect(h.writes).not.toHaveBeenCalled();
    h.resize();
    h.frame();
    expect(h.pending()).toBe(0);
  });
  it('aligns the header of an initially offscreen tall target and retains an existing intersection', () => {
    const h = harness(true);
    h.style('paddingTop', '8px');
    h.style('paddingBottom', '8px');
    Object.defineProperty(h.scroll, 'clientTop', { value: 3 });
    h.origin(3);
    h.heights.set('n.md:999', 900);
    h.surface.update(rows(1000), { ...presentation, estimate: () => 64 });
    const target = expectDefined(h.surface.reveal('n.md:999'));
    expect(target.getBoundingClientRect().top).toBe(3);
    h.scrollTo(h.scroll.scrollTop + 100.5);
    h.frame();
    const top = h.scroll.scrollTop;
    h.writes.mockClear();
    expect(h.surface.reveal('n.md:999')).toBe(target);
    expect(h.scroll.scrollTop).toBe(top);
    expect(h.writes).not.toHaveBeenCalled();
  });
});

it('yields pending destination holders without replacing settled heights, then converges after hydration', () => {
  const h = harness(true);
  const ready = new Set<string>();
  const mounted = new Set<string>();
  const original = expectDefined(h.mount.getMockImplementation());
  h.mount.mockImplementation((host, row) => {
    mounted.add(row.key);
    h.heights.set(row.key, ready.has(row.key) ? 57 + (Number(row.key.split(':')[1]) % 3) * 90 : 12);
    const mount = original(host, row);
    return {
      ...mount,
      measurementReady: () => ready.has(row.key),
      destroy: () => {
        mounted.delete(row.key);
        mount.destroy();
      },
    };
  });
  const settle = (): void => {
    for (const key of mounted) {
      ready.add(key);
      h.heights.set(key, 57 + (Number(key.split(':')[1]) % 3) * 90);
    }
  };
  h.surface.update(rows(1201), { ...presentation, estimate: () => 64 });
  settle();
  const release = h.surface.pin('n.md:1200');
  settle();
  expect(h.surface.reveal('n.md:1200', { waitForReady: true })).toBe('pending');
  expect(h.reportFailure).not.toHaveBeenCalled();
  let result: ReturnType<TaskListSurface['reveal']>;
  for (let round = 0; round < 8; round++) {
    settle();
    result = h.surface.reveal('n.md:1200', { waitForReady: true });
    if (result !== 'pending') break;
  }
  expect(result).not.toBe('pending');
  const card = expectDefined(typeof result === 'string' ? undefined : result);
  expect(card.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
  expect(card.getBoundingClientRect().bottom).toBeLessThanOrEqual(480);
  expect(mounted.size).toBeLessThan(100);
  expect(h.reportFailure).not.toHaveBeenCalled();
  release();
  h.surface.destroy();
});

it.each(['removed', 'destroyed'] as const)(
  'retires a pending destination when its surface is %s before hydration',
  (change) => {
    const h = harness(true);
    const original = expectDefined(h.mount.getMockImplementation());
    let ready = false;
    h.mount.mockImplementation((host, row) => ({
      ...original(host, row),
      measurementReady: () => ready,
    }));
    h.surface.update(rows(1201), presentation);
    const release = h.surface.pin('n.md:1200');
    expect(h.surface.reveal('n.md:1200', { waitForReady: true })).toBe('pending');
    if (change === 'removed') h.surface.update(rows(2), presentation);
    else h.surface.destroy();
    release();
    ready = true;
    h.frame();
    h.writes.mockClear();
    expect(h.surface.reveal('n.md:1200', { waitForReady: true })).toBeUndefined();
    expect(h.writes).not.toHaveBeenCalled();
    expect(h.reportFailure).not.toHaveBeenCalled();
    h.surface.destroy();
    expect(h.pending()).toBe(0);
  },
);

describe('pinned native-write ownership', () => {
  it('acknowledges actual clamped and coalesced writes, including no-op validation', () => {
    const h = harness(true);
    h.surface.update(rows(100), presentation);
    let expected = h.scroll.scrollTop;
    const beforeWrite = vi.fn((top: number) => top === expected);
    const afterWrite = vi.fn((top: number) => {
      expected = top;
    });
    h.surface.pin('n.md:99', undefined, { beforeWrite, afterWrite });
    expect(h.surface.reveal('n.md:99')).toBeDefined();
    expect(expected).toBe(h.scroll.scrollTop);
    expect(afterWrite).toHaveBeenCalled();
    h.surface.reveal('n.md:98');
    expect(expected).toBe(h.scroll.scrollTop);
    beforeWrite.mockClear();
    h.surface.reveal('n.md:99');
    expect(beforeWrite).toHaveBeenCalled();
    expect(expected).toBe(h.scroll.scrollTop);
  });

  it('vetoes a pending native user move before an owned measurement write', () => {
    const h = harness();
    h.surface.update(rows(100), presentation);
    h.surface.reveal('n.md:80');
    const expected = h.scroll.scrollTop;
    const afterWrite = vi.fn();
    h.surface.pin('n.md:80', undefined, { beforeWrite: (top) => top === expected, afterWrite });
    h.scroll.scrollTop = expected - 17;
    h.heights.set('n.md:69', 96);
    h.surface.refreshMeasurements();
    h.writes.mockClear();
    h.frame();
    expect(h.scroll.scrollTop).toBe(expected - 17);
    expect(h.writes).not.toHaveBeenCalled();
    expect(afterWrite).not.toHaveBeenCalled();
  });

  it.each(['release', 'destroy'] as const)(
    'retires captured acknowledgements on reentrant %s',
    (operation) => {
      const h = harness();
      h.surface.update(rows(100), presentation);
      const afterWrite = vi.fn();
      let release = () => {};
      release = h.surface.pin('n.md:80', undefined, {
        beforeWrite: () => {
          if (operation === 'release') release();
          else h.surface.destroy();
          return true;
        },
        afterWrite,
      });
      h.surface.reveal('n.md:80');
      expect(afterWrite).not.toHaveBeenCalled();
      expect(h.reportFailure).not.toHaveBeenCalled();
    },
  );
});

it.each(['clamp', 'non-clamp'] as const)('validates owned DOM extent changes: %s', (scenario) => {
  const h = harness(true, false, true);
  const initial = rows(100);
  h.surface.update(initial, presentation);
  h.surface.reveal('n.md:99');
  let expected = h.scroll.scrollTop;
  const beforeWrite = vi.fn((top: number) => top === expected);
  const afterWrite = vi.fn((top: number) => {
    expected = top;
  });
  h.surface.pin('n.md:99', undefined, { beforeWrite, afterWrite });
  for (const result of h.mount.mock.results) {
    const mount = result.value as ReturnType<typeof h.mount>;
    vi.spyOn(mount, 'update').mockImplementation((row) => {
      if (scenario === 'clamp') h.heights.set(row.key, 24);
      else h.scroll.scrollTop -= 7;
    });
  }
  const before = expected;
  h.surface.update(initial, { ...presentation, revision: 'layout:2', estimate: () => 24 });
  if (scenario === 'clamp') {
    expect(afterWrite).toHaveBeenCalled();
    expect(afterWrite.mock.calls.some(([top]) => top < before)).toBe(true);
    expect(expected).toBe(h.scroll.scrollTop);
    expect(beforeWrite.mock.results.every((result) => result.value === true)).toBe(true);
  } else {
    expect(afterWrite).not.toHaveBeenCalled();
    expect(beforeWrite.mock.results.some((result) => result.value === false)).toBe(true);
  }
  expect(h.reportFailure).not.toHaveBeenCalled();
});

it('rechecks captured pin membership after an acknowledgement callback releases another owner', () => {
  const h = harness();
  h.surface.update(rows(100), presentation);
  let releaseSecond = () => {};
  h.surface.pin('n.md:80', undefined, {
    beforeWrite: () => true,
    afterWrite: () => {
      releaseSecond();
    },
  });
  const afterWrite = vi.fn();
  releaseSecond = h.surface.pin('n.md:80', undefined, { beforeWrite: () => true, afterWrite });
  h.surface.reveal('n.md:80');
  expect(afterWrite).not.toHaveBeenCalled();
  expect(h.reportFailure).not.toHaveBeenCalled();
});

it('rejects the old reconciliation after a before-write callback replaces rows', () => {
  const h = harness();
  h.surface.update(rows(100), presentation);
  let release = () => {};
  const afterWrite = vi.fn();
  release = h.surface.pin('n.md:80', undefined, {
    beforeWrite: () => {
      release();
      h.surface.update(rows(20), presentation);
      return true;
    },
    afterWrite,
  });
  expect(h.surface.reveal('n.md:80')).toBeUndefined();
  expect(afterWrite).not.toHaveBeenCalled();
  expect(h.reportFailure).not.toHaveBeenCalled();
});

it('acknowledges the actual native clamp of a pending reveal setter', () => {
  const h = harness(true);
  const mount = expectDefined(h.mount.getMockImplementation());
  h.mount.mockImplementation((host, row) => {
    h.heights.set(row.key, 12);
    return { ...mount(host, row), measurementReady: () => false };
  });
  h.surface.update(rows(100), presentation);
  let expected = h.scroll.scrollTop;
  const afterWrite = vi.fn((top: number) => {
    expected = top;
  });
  h.surface.pin('n.md:99', undefined, {
    beforeWrite: (top) => top === expected,
    afterWrite,
  });
  // An independent native cap still has to be acknowledged now that pending rows reserve space.
  const write = expectDefined(h.writes.getMockImplementation());
  h.writes.mockImplementation((value) => {
    write(Math.min(value, 4000));
  });
  h.writes.mockClear();
  expect(h.surface.reveal('n.md:99', { waitForReady: true })).toBe('pending');
  const requested = expectDefined(h.writes.mock.calls[h.writes.mock.calls.length - 1]?.[0]);
  expect(h.scroll.scrollTop).toBeLessThan(requested);
  expect(expected).toBe(h.scroll.scrollTop);
  expect(afterWrite).toHaveBeenLastCalledWith(h.scroll.scrollTop);
});

it('vetoes pending user movement even when a reveal would need no native setter', () => {
  const h = harness();
  h.surface.update(rows(100), presentation);
  h.surface.reveal('n.md:80');
  const expected = h.scroll.scrollTop;
  const afterWrite = vi.fn();
  h.surface.pin('n.md:80', undefined, { beforeWrite: (top) => top === expected, afterWrite });
  h.scroll.scrollTop = expected + 1;
  h.writes.mockClear();
  expect(h.surface.reveal('n.md:80')).toBeUndefined();
  expect(h.writes).not.toHaveBeenCalled();
  expect(afterWrite).not.toHaveBeenCalled();
  expect(h.scroll.scrollTop).toBe(expected + 1);
});

it('preserves ordinary reconciliation without a native-write observer', () => {
  const h = harness();
  h.surface.update(rows(100), presentation);
  const mount = expectDefined(h.mount.getMockImplementation());
  h.mount.mockImplementation((host, row) => {
    h.scroll.scrollTop += 1;
    return mount(host, row);
  });
  expect(h.surface.reveal('n.md:80')).toBeDefined();
  expect(h.reportFailure).not.toHaveBeenCalled();
});

it('prevents intermediate extent clamping before later row callbacks restore some native extent', () => {
  const h = harness(true, false, true);
  const initial = rows(100);
  h.surface.update(initial, presentation);
  h.surface.reveal('n.md:99');
  let expected = h.scroll.scrollTop;
  const before = expected;
  const afterWrite = vi.fn((top: number) => {
    expected = top;
  });
  h.surface.pin('n.md:99', undefined, {
    beforeWrite: (top) => top === expected,
    afterWrite,
  });
  let during: number | undefined;
  for (const result of h.mount.mock.results) {
    const mount = result.value as ReturnType<typeof h.mount>;
    vi.spyOn(mount, 'update').mockImplementation((row) => {
      if (during !== undefined) return;
      // The earlier spacer shrink has forced native layout before this row grows.
      during = h.scroll.scrollTop;
      h.heights.set(row.key, 128);
    });
  }
  h.surface.update(initial, { ...presentation, revision: 'layout:2', estimate: () => 47 });
  expect(during).toBe(before);
  expect(afterWrite).toHaveBeenCalled();
  expect(expected).toBe(h.scroll.scrollTop);
  expect(h.host.querySelector('[data-abyss-scroll-guard]')).toBeNull();
  expect(h.reportFailure).not.toHaveBeenCalled();
});

it('prevents ownerless tail-spacer reuse from clamping before pending frames regain their extent', () => {
  const h = harness(true, true, true);
  h.surface.update(rows(100), presentation);
  const original = expectDefined(h.mount.getMockImplementation());
  h.mount.mockImplementation((host, row) => {
    h.heights.set(row.key, 16);
    return { ...original(host, row), measurementReady: () => false };
  });
  const survivor = expectDefined(h.surface.element('n.md:12'));
  h.scrollTo(550);
  const before = survivor.getBoundingClientRect().top;
  const extent = h.scroll.scrollHeight;
  h.writes.mockClear();
  const nativeReads: number[] = [];
  // Native dimension reads flush layout and clamp a scroll offset to the current DOM extent.
  h.onLayoutRead(() => {
    nativeReads.push(h.scroll.scrollTop);
  });
  h.frame();
  expect(h.scroll.scrollHeight).toBe(extent);
  expect(h.surface.element('n.md:12')).toBe(survivor);
  expect(h.scroll.scrollTop).toBe(550);
  expect(nativeReads.length).toBeGreaterThan(0);
  expect(nativeReads.every((top) => top === 550)).toBe(true);
  expect(survivor.getBoundingClientRect().top).toBe(before);
  expect(h.writes).not.toHaveBeenCalled();
  expect(h.host.querySelector('[data-abyss-scroll-guard]')).toBeNull();
  expect(h.reportFailure).not.toHaveBeenCalled();
  h.surface.destroy();
});

it.each([false, true])(
  'keeps ownerless exact-zero extent refresh free of guard reads and row moves (same host=%s)',
  async (sameHost) => {
    const h = harness(false, sameHost);
    h.surface.update(rows(100), presentation);
    const extent = vi.spyOn(h.scroll, 'scrollHeight', 'get');
    const insert = vi.spyOn(h.host, 'insertBefore');
    const add = vi.spyOn(h.host, 'appendChild');
    const mounted = h.surface.mountedKeys().map((key) => h.surface.element(key));
    h.surface.refreshMeasurements();
    await Promise.resolve();
    expect(extent).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
    expect(h.surface.mountedKeys().map((key) => h.surface.element(key))).toEqual(mounted);
    expect(h.scroll.scrollTop).toBe(0);
    expect(h.reportFailure).not.toHaveBeenCalled();
    h.surface.destroy();
  },
);

it.each(['hidden', 'destroyed', 'replaced'] as const)(
  'retires an ownerless zero-origin callback when the surface is %s',
  (change) => {
    const h = harness();
    h.surface.update(rows(100), presentation);
    let acted = false;
    const guards: boolean[] = [];
    for (const result of h.mount.mock.results) {
      const mount = result.value as ReturnType<typeof h.mount>;
      vi.spyOn(mount, 'update').mockImplementation(() => {
        guards.push(h.host.querySelector('[data-abyss-scroll-guard]') !== null);
        if (acted) return;
        acted = true;
        if (change === 'hidden') h.size(0, 0);
        else if (change === 'destroyed') h.surface.destroy();
        else {
          h.scroll.scrollTop = 96;
          h.surface.update(rows(50), { ...presentation, revision: 'nested positive' });
        }
      });
    }
    h.mountedChanged.mockClear();
    h.surface.update(rows(100), { ...presentation, revision: 'outer zero' });
    expect(acted).toBe(true);
    expect(guards[0]).toBe(false);
    if (change === 'replaced') {
      expect(guards.slice(1).every(Boolean)).toBe(true);
      expect(guards.length).toBeGreaterThan(1);
      expect(h.surface.rows.rowCount).toBe(50);
      expect(h.scroll.scrollTop).toBe(96);
      expect(h.mountedChanged).toHaveBeenCalledTimes(1);
    } else expect(h.mountedChanged).not.toHaveBeenCalled();
    expect(h.host.querySelector('[data-abyss-scroll-guard]')).toBeNull();
    expect(h.reportFailure).not.toHaveBeenCalled();
    h.surface.destroy();
  },
);

it('preserves explicit callback scrolling during an ownerless zero-origin refresh', async () => {
  const h = harness();
  let move = false;
  const original = expectDefined(h.mount.getMockImplementation());
  h.mount.mockImplementation((host, row) => ({
    ...original(host, row),
    measurementReady: () => {
      if (move) {
        move = false;
        expect(h.host.querySelector('[data-abyss-scroll-guard]')).toBeNull();
        h.scroll.scrollTop = 96;
      }
      return true;
    },
  }));
  h.surface.update(rows(100), presentation);
  move = true;
  h.writes.mockClear();
  h.surface.refreshMeasurements();
  await Promise.resolve();
  expect(move).toBe(false);
  expect(h.scroll.scrollTop).toBe(96);
  expect(h.writes.mock.calls).toEqual([[96]]);
  expect(h.reportFailure).not.toHaveBeenCalled();
  h.surface.destroy();
});

it.each([false, true])('retains owned-zero admission, guard and veto (veto=%s)', async (veto) => {
  const h = harness();
  h.surface.update(rows(100), presentation);
  const beforeWrite = vi.fn(() => !veto);
  const afterWrite = vi.fn();
  const release = h.surface.observeNativeWrites({ beforeWrite, afterWrite }, () => {});
  const extent = vi.spyOn(h.scroll, 'scrollHeight', 'get');
  h.surface.refreshMeasurements();
  await Promise.resolve();
  expect(beforeWrite).toHaveBeenCalledWith(0);
  if (veto) {
    expect(extent).not.toHaveBeenCalled();
    expect(afterWrite).not.toHaveBeenCalled();
  } else {
    expect(extent).toHaveBeenCalled();
    expect(afterWrite).toHaveBeenCalledWith(0);
  }
  expect(h.host.querySelector('[data-abyss-scroll-guard]')).toBeNull();
  expect(h.scroll.scrollTop).toBe(0);
  expect(h.reportFailure).not.toHaveBeenCalled();
  release();
  h.surface.destroy();
});

it.each([
  { sameHost: false, owned: false },
  { sameHost: true, owned: false },
  { sameHost: false, owned: true },
  { sameHost: true, owned: true },
])(
  'keeps established DOM in place during unchanged guarded windows (same host=$sameHost, owned=$owned)',
  async ({ sameHost, owned }) => {
    const h = harness(false, sameHost);
    h.surface.update(rows(100), presentation);
    h.scrollTo(48);
    h.frame();
    const release = owned
      ? h.surface.observeNativeWrites({ beforeWrite: () => true, afterWrite: () => {} }, () => {})
      : () => {};
    const mounted = h.surface.mountedKeys().map((key) => h.surface.element(key));
    const insert = vi.spyOn(h.host, 'insertBefore');
    h.surface.refreshMeasurements();
    await Promise.resolve();
    expect(h.surface.mountedKeys().map((key) => h.surface.element(key))).toEqual(mounted);
    expect(insert).not.toHaveBeenCalled();
    release();
    expect(h.host.querySelector('[data-abyss-scroll-guard]')).toBeNull();
    expect(h.reportFailure).not.toHaveBeenCalled();
    h.surface.destroy();
  },
);

it('allows a real final extent shrink to clamp an ownerless surface after the guard retires', () => {
  const h = harness(true, true, true);
  h.surface.update(rows(100), presentation);
  h.surface.reveal('n.md:99');
  expect(h.scroll.scrollTop).toBe(4320);
  h.surface.update(rows(10), presentation);
  expect(h.scroll.scrollHeight).toBe(480);
  expect(h.scroll.scrollTop).toBe(0);
  expect(h.host.querySelector('[data-abyss-scroll-guard]')).toBeNull();
  expect(h.reportFailure).not.toHaveBeenCalled();
  h.surface.destroy();
});

it.each(['focus', 'pin'] as const)(
  'keeps %s ownership while reentrant updates have distinct active extent guards',
  (protection) => {
    const h = harness(false, protection === 'pin');
    h.surface.update(rows(100), presentation);
    h.scrollTo(48);
    const card = expectDefined(h.surface.element('n.md:2'));
    const frame = expectDefined(card.parentElement);
    const input = card.createEl('input');
    const release =
      protection === 'pin'
        ? h.surface.pin('n.md:2', undefined, { beforeWrite: () => true, afterWrite: () => {} })
        : () => {};
    if (protection === 'focus') input.focus();
    let nested = false;
    const guards: Element[] = [];
    for (const result of h.mount.mock.results) {
      const mount = result.value as ReturnType<typeof h.mount>;
      vi.spyOn(mount, 'update').mockImplementation(() => {
        if (!nested) {
          nested = true;
          h.surface.update(rows(100), { ...presentation, revision: 'nested' });
        } else if (guards.length === 0)
          guards.push(...h.host.querySelectorAll('[data-abyss-scroll-guard]'));
      });
    }
    const insert = vi.spyOn(h.host, 'insertBefore');
    h.surface.update(rows(100), { ...presentation, revision: 'outer' });
    expect(guards).toHaveLength(2);
    expect(guards[0]).not.toBe(guards[1]);
    expect(insert.mock.calls.some(([element]) => element === frame)).toBe(false);
    expect(h.surface.element('n.md:2')).toBe(card);
    if (protection === 'focus') expect(document.activeElement).toBe(input);
    expect(h.host.querySelector('[data-abyss-scroll-guard]')).toBeNull();
    expect(h.reportFailure).not.toHaveBeenCalled();
    release();
    h.surface.destroy();
  },
);

it.each([
  ...(['throw', 'destroy', 'replace', 'migrate', 'move'] as const).map((operation) => ({
    operation,
    owned: true,
  })),
  ...(['throw', 'destroy', 'replace', 'migrate'] as const).map((operation) => ({
    operation,
    owned: false,
  })),
])(
  'cleans up the transient extent reservation after a row callback causes $operation (owned=$owned)',
  ({ operation, owned }) => {
    const h = harness();
    const owner = taskViewportOwner();
    h.surface.update(rows(100), presentation);
    h.scrollTo(48);
    let expected = h.scroll.scrollTop;
    const afterWrite = vi.fn((top: number) => {
      expected = top;
    });
    const release = owned
      ? h.surface.pin('n.md:80', undefined, {
          beforeWrite: (top) => top === expected,
          afterWrite,
        })
      : () => {};
    const original = expectDefined(h.mount.getMockImplementation());
    let acted = false;
    h.mount.mockImplementation((host, row) => {
      const mount = original(host, row);
      if (!acted) {
        acted = true;
        expect(h.host.querySelector('[data-abyss-scroll-guard]')).not.toBeNull();
        const actions = {
          throw: () => {
            throw new Error('row failure');
          },
          destroy: () => {
            h.surface.destroy();
          },
          replace: () => {
            release();
            h.surface.update(rows(20), presentation);
          },
          migrate: () => {
            owner.doc.body.append(h.scroll);
          },
          move: () => {
            h.scroll.scrollTop += 17;
          },
        };
        actions[operation]();
      }
      return mount;
    });
    try {
      expect(h.surface.reveal('n.md:80')).toBeUndefined();
      expect(acted).toBe(true);
      expect(h.host.querySelector('[data-abyss-scroll-guard]')).toBeNull();
      expect(afterWrite).not.toHaveBeenCalled();
      expect(h.reportFailure).toHaveBeenCalledTimes(operation === 'throw' ? 1 : 0);
    } finally {
      h.surface.destroy();
      owner.destroy();
    }
  },
);

it('acknowledges a fractional final native clamp without reconstructing it from rounded dimensions', () => {
  const h = harness(true, false, true);
  const initial = rows(100);
  h.surface.update(initial, presentation);
  h.surface.reveal('n.md:99');
  let expected = h.scroll.scrollTop;
  const nativeHeight = expectDefined(Object.getOwnPropertyDescriptor(h.scroll, 'scrollHeight'));
  Object.defineProperty(h.scroll, 'scrollHeight', {
    get: () => Math.round(Number(nativeHeight.get?.call(h.scroll))),
  });
  const afterWrite = vi.fn((top: number) => {
    expected = top;
  });
  h.surface.pin('n.md:99', undefined, { beforeWrite: (top) => top === expected, afterWrite });
  for (const result of h.mount.mock.results) {
    const mount = result.value as ReturnType<typeof h.mount>;
    vi.spyOn(mount, 'update').mockImplementation((row) => {
      h.heights.set(row.key, 24.125);
    });
  }
  h.surface.update(initial, { ...presentation, revision: 'layout:2', estimate: () => 24.125 });
  expect(afterWrite).toHaveBeenCalled();
  expect(expected).toBe(h.scroll.scrollTop);
  expect(expected % 1).not.toBe(0);
  expect(h.host.querySelector('[data-abyss-scroll-guard]')).toBeNull();
});

function hugeRows() {
  const source = numericRowSource(0, 9_999_999);
  const payload = task({ title: 'Synthetic series' });
  return {
    ...indexedRows<typeof payload>([]),
    revision: 'huge',
    rowCount: source.length,
    taskCount: source.length,
    rowAt(index: number): TaskListRow | undefined {
      const row = source.rowAt(index);
      return row === undefined
        ? undefined
        : { kind: 'task', key: row.key, taskKey: row.key, task: payload };
    },
    rowIndexOf: source.indexOf.bind(source),
    indexOf: source.indexOf.bind(source),
    estimatedOffset: (index: number) => index * 48,
    anchorRanges: source.anchorRanges.bind(source),
    survivingNeighbor: source.survivingNeighbor.bind(source),
    slice() {
      throw new Error('Indexed surface must not enumerate the full source');
    },
  };
}
const hugePresentation = { ...presentation, indexedHeights: { group: 48, task: 48 } };
function pointer(scroll: HTMLElement, pointerType = 'mouse') {
  const event = new Event('pointerdown');
  Object.assign(event, { pointerType, button: 0, isPrimary: true });
  scroll.dispatchEvent(event);
}
function rowTop(h: ReturnType<typeof harness>, key: string) {
  return expectDefined(h.surface.element(key)).getBoundingClientRect().top;
}
describe('full-domain native task scrolling', () => {
  it('reaches end, top and fractional thumb positions without reveal and bounds native extent', () => {
    const h = harness(true);
    h.surface.update(hugeRows(), hugePresentation);
    expect(h.reportFailure).not.toHaveBeenCalled();
    expect(h.scroll.scrollHeight).toBe(1_000_000);
    pointer(h.scroll);
    h.scrollTo(h.scroll.scrollHeight - h.scroll.clientHeight);
    h.frame();
    expect(h.surface.element('number:9999999')).toBeDefined();
    expect(rowTop(h, 'number:9999999')).toBe(432);
    pointer(h.scroll);
    h.scrollTo(0);
    h.frame();
    expect(rowTop(h, 'number:0')).toBe(0);
    pointer(h.scroll);
    h.scrollTo(499760);
    h.frame();
    expect(rowTop(h, 'number:5000000')).toBe(240);
    expect(h.scroll.scrollHeight).toBe(1_000_000);
    expect(h.surface.mountedKeys().length).toBeLessThan(100);
  });
  it('keeps the interactive reverse margin after a compressed scrollbar jump', () => {
    const h = harness(true, false, false, { scrollReservePx: 'interactive' });
    try {
      h.surface.update(hugeRows(), hugePresentation);
      pointer(h.scroll);
      h.scrollTo(499760);
      h.frame();
      expect(rowTop(h, 'number:5000000')).toBe(240);
      // Immediately before a reverse wheel step of one viewport.
      expect(h.surface.element('number:4999987')?.isConnected).toBe(true);
      h.scroll.dispatchEvent(new WheelEvent('wheel', { deltaY: -480 }));
      h.scrollTo(h.scroll.scrollTop - 480);
      h.frame();
      expect(rowTop(h, 'number:4999990')).toBeCloseTo(240, 4);
      expect(h.scroll.scrollHeight).toBe(1_000_000);
      expect(h.surface.mountedKeys().length).toBeLessThan(40);
    } finally {
      h.surface.destroy();
    }
  });
  it('attributes wheel and touch inertia locally, resets at pointer, scrollend and quiet timeout', () => {
    vi.useFakeTimers();
    try {
      const h = harness(true);
      h.surface.update(hugeRows(), hugePresentation);
      h.scrollTo(499760);
      h.frame();
      h.scroll.dispatchEvent(new Event('wheel'));
      h.scrollTo(h.scroll.scrollTop + 120);
      h.frame();
      expect(rowTop(h, 'number:5000000')).toBeCloseTo(120, 4);
      h.scroll.dispatchEvent(new Event('scroll'));
      h.frame();
      expect(rowTop(h, 'number:5000000')).toBeCloseTo(120, 4);
      pointer(h.scroll);
      h.scrollTo(499760);
      h.frame();
      expect(rowTop(h, 'number:5000000')).toBeCloseTo(240, 4);
      h.scroll.dispatchEvent(new Event('touchstart'));
      h.scrollTo(h.scroll.scrollTop + 60);
      h.frame();
      h.scrollTo(h.scroll.scrollTop + 60);
      h.frame();
      expect(rowTop(h, 'number:5000000')).toBeCloseTo(120, 4);
      h.scroll.dispatchEvent(new Event('scrollend'));
      h.scrollTo(499760);
      h.frame();
      expect(rowTop(h, 'number:5000000')).toBeCloseTo(240, 4);
      h.scroll.dispatchEvent(new Event('wheel'));
      h.scrollTo(h.scroll.scrollTop + 60);
      h.frame();
      vi.advanceTimersByTime(181);
      h.scrollTo(499760);
      h.frame();
      expect(rowTop(h, 'number:5000000')).toBeCloseTo(240, 4);
      h.surface.destroy();
    } finally {
      vi.useRealTimers();
    }
  });
  it('keeps host offset separate and does not swallow newer native input before owned feedback', () => {
    const h = harness(true);
    h.origin(80);
    h.surface.update(hugeRows(), hugePresentation);
    pointer(h.scroll);
    h.scrollTo(499840);
    h.frame();
    h.scroll.dispatchEvent(new Event('wheel'));
    h.scrollTo(h.scroll.scrollTop + 120);
    h.frame();
    expect(rowTop(h, 'number:5000000')).toBeCloseTo(120, 4);
    h.scrollTo(h.scroll.scrollTop + 60);
    h.frame();
    expect(rowTop(h, 'number:5000000')).toBeCloseTo(60, 4);
    pointer(h.scroll);
    h.scrollTo(h.scroll.scrollHeight - 480);
    h.frame();
    expect(rowTop(h, 'number:9999999')).toBeCloseTo(432, 4);
  });
});

it('retires actionable mounts on a failed indexed refresh and retries on explicit update', () => {
  const h = harness();
  const list = hugeRows();
  h.surface.update(list, hugePresentation);
  const first = expectDefined(h.surface.element('number:0'));
  h.surface.update(
    {
      ...list,
      rowAt() {
        throw new Error('source failed');
      },
    },
    hugePresentation,
  );
  expect(h.reportFailure).toHaveBeenCalledTimes(1);
  expect(first.isConnected).toBe(false);
  expect(h.surface.mountedKeys()).toEqual([]);
  h.surface.update(list, hugePresentation);
  expect(h.surface.element('number:0')?.isConnected).toBe(true);
});

it('keeps logical precision when rounding produces no new native pixel and events coalesce', () => {
  const h = harness(true);
  const descriptor = expectDefined(Object.getOwnPropertyDescriptor(h.scroll, 'scrollTop'));
  Object.defineProperty(h.scroll, 'scrollTop', {
    ...descriptor,
    set(value: number) {
      descriptor.set?.call(h.scroll, Math.round(value));
    },
  });
  h.surface.update(hugeRows(), hugePresentation);
  h.scrollTo(499760);
  h.frame();
  h.scroll.dispatchEvent(new Event('wheel'));
  for (let i = 0; i < 4; i++) {
    h.scrollTo(h.scroll.scrollTop + 120);
    h.frame();
  }
  const placed = rowTop(h, 'number:5000005');
  expect(Math.abs(placed)).toBeLessThanOrEqual(0.5);
  h.scroll.dispatchEvent(new Event('scroll'));
  h.frame();
  expect(rowTop(h, 'number:5000005')).toBe(placed);
  expect(h.reportFailure).not.toHaveBeenCalled();
});

it.each(['blur', 'replace', 'page', 'touch-pointer'] as const)(
  'resolves %s input transitions through the native owner',
  (transition) => {
    const h = harness(true);
    const list = hugeRows();
    h.surface.update(list, hugePresentation);
    h.scrollTo(499760);
    h.frame();
    h.scroll.dispatchEvent(new Event('wheel'));
    h.scrollTo(h.scroll.scrollTop + 120);
    h.frame();
    if (transition === 'blur') window.dispatchEvent(new Event('blur'));
    if (transition === 'replace') h.surface.update(list, hugePresentation);
    if (transition === 'page') {
      pointer(h.scroll);
      h.scroll.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown' }));
    }
    if (transition === 'touch-pointer') {
      pointer(h.scroll);
      pointer(h.scroll, 'touch');
    }
    if (transition === 'blur' || transition === 'replace') {
      h.scrollTo(499760);
      h.frame();
      expect(rowTop(h, 'number:5000000')).toBeCloseTo(240, 4);
    } else {
      h.scrollTo(h.scroll.scrollTop + 120);
      h.frame();
      expect(rowTop(h, 'number:5000000')).toBeCloseTo(0, 4);
    }
  },
);

it('cancels captured-owner input timers and frames across adoption and unload', () => {
  vi.useFakeTimers();
  try {
    const h = harness(true);
    h.surface.update(hugeRows(), hugePresentation);
    h.scrollTo(499760);
    h.frame();
    h.scroll.dispatchEvent(new Event('wheel'));
    h.scrollTo(h.scroll.scrollTop + 120);
    const late = expectDefined([...h.frames.values()][0]);
    const owner = taskViewportOwner();
    owner.doc.body.append(h.scroll);
    h.scrollTo(499760);
    owner.flush();
    expect(rowTop(h, 'number:5000000')).toBeCloseTo(240, 4);
    late(0);
    vi.advanceTimersByTime(181);
    expect(rowTop(h, 'number:5000000')).toBeCloseTo(240, 4);
    h.scroll.dispatchEvent(new owner.win.Event('wheel'));
    h.scrollTo(h.scroll.scrollTop + 120);
    const pending = expectDefined([...owner.frames.values()][0]);
    owner.win.dispatchEvent(new owner.win.Event('unload'));
    h.scroll.dispatchEvent(new owner.win.Event('scroll'));
    expect(owner.frames.size).toBe(0);
    const calls = h.mount.mock.calls.length;
    pending(0);
    vi.advanceTimersByTime(181);
    expect(h.mount.mock.calls).toHaveLength(calls);
    h.surface.destroy();
    owner.destroy();
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  [0, 600_000],
  [9_999_999, 600_000],
  [0, 2_000_000],
  [9_999_999, 2_000_000],
])(
  'locally scrolls inside tall visible row %i with height %i at its exact mapped position',
  (index, height) => {
    const h = harness(true);
    const key = `number:${index}`;
    h.heights.set(key, height);
    h.surface.update(hugeRows(), hugePresentation);
    const element = expectDefined(h.surface.reveal(key));
    const input = element.createEl('input');
    input.value = 'retained tall edit';
    input.focus({ preventScroll: true });
    const frame = expectDefined(element.parentElement);
    const logicalTop = index * 48 + height / 2;
    const mapped = new LogicalScrollWindow().place(logicalTop, 480_000_000 + height - 48, 480);
    pointer(h.scroll);
    h.scrollTo(mapped.nativeTop);
    h.frame();
    expect(h.reportFailure).not.toHaveBeenCalled();
    expect(h.scroll.scrollHeight).toBe(1_000_000);
    expect(element.getBoundingClientRect().top).toBeCloseTo(-height / 2, 4);
    expect(element.getBoundingClientRect().height).toBe(height);
    h.scroll.dispatchEvent(new Event('wheel'));
    h.scrollTo(h.scroll.scrollTop + 120);
    h.frame();
    expect(element.getBoundingClientRect().top).toBeCloseTo(-height / 2 - 120, 4);
    expect(h.scroll.scrollHeight).toBe(1_000_000);
    expect(h.surface.element(key)).toBe(element);
    expect(element.parentElement).toBe(frame);
    expect(
      Number.parseFloat(frame.style.getPropertyValue('--abyss-virtual-row-height')),
    ).toBeLessThanOrEqual(1_000_000);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('retained tall edit');
  },
);

it.each([
  [false, 100, 80],
  [true, 100, 80],
  [false, 40, 20],
  [true, 40, 20],
])(
  'measures strict indexed replacement before native clamp with preserveAnchor=%s and height=%i',
  (preserveAnchor, height, expectedTop) => {
    const h = harness(true);
    h.size(600, 20);
    h.heights.set('n.md:0', 100);
    const source = rows(1);
    h.surface.update(source, { ...presentation, estimate: () => 100 });
    h.scrollTo(80);
    h.frame();
    h.heights.set('n.md:0', height);
    h.surface.update(
      {
        ...source,
        estimatedOffset(index) {
          if (index < 0 || index > 1) throw new Error(`Outside promised boundary: ${index}`);
          return index * 40;
        },
      },
      {
        ...presentation,
        revision: 'shrunken',
        preserveAnchor,
        indexedHeights: { group: 40, task: 40 },
      },
    );
    expect(h.reportFailure).not.toHaveBeenCalled();
    expect(h.scroll.scrollTop).toBe(expectedTop);
    expect(h.surface.element('n.md:0')?.getBoundingClientRect().height).toBe(height);
  },
);

it('keeps the same semantic row and frame through finite/compressed mode switches', () => {
  const h = harness(true);
  const huge = hugeRows();
  const finite = indexedRows([expectDefined(huge.rowAt(0))]);
  h.surface.update(finite, presentation);
  const element = expectDefined(h.surface.element('number:0'));
  const frame = expectDefined(element.parentElement);
  element.id = 'stable-row';
  element.setAttribute('role', 'option');
  const input = element.createEl('input');
  input.value = 'same editor';
  input.focus({ preventScroll: true });
  h.surface.pin('number:0');
  h.surface.update(huge, hugePresentation);
  pointer(h.scroll);
  h.scrollTo(999520);
  h.frame();
  expect(frame.hasClass('abyss-virtual-row-frame-clipped')).toBe(true);
  h.surface.update(finite, presentation);
  expect(h.surface.element('number:0')).toBe(element);
  expect(element.parentElement).toBe(frame);
  expect(frame.parentElement).toBe(h.host);
  expect(frame.hasClass('abyss-virtual-row-frame-clipped')).toBe(false);
  expect(frame.style.getPropertyValue('--abyss-virtual-row-height')).toBe('');
  expect(element.style.getPropertyValue('--abyss-virtual-row-offset')).toBe('');
  expect(element.style.getPropertyValue('--abyss-virtual-row-width')).toBe('');
  expect(element.hasClass('abyss-virtual-row-parked')).toBe(false);
  expect(element.id).toBe('stable-row');
  expect(element.getAttribute('role')).toBe('option');
  for (const attribute of ['role', 'tabindex', 'inert', 'aria-hidden'])
    expect(frame.hasAttribute(attribute)).toBe(false);
  expect(input.value).toBe('same editor');
  expect(document.activeElement).toBe(input);
  h.surface.destroy();
  expect(frame.isConnected).toBe(false);
});

it('parks oversized retained editors without shifting visible geometry, then restores the same input', async () => {
  const selector =
    '.abyss-task-list-surface > .abyss-virtual-row-frame > .abyss-virtual-row-parked';
  const declarations = cssDeclarationsFor(await loadPluginStyles(), selector);
  expect(declarations).toContain('opacity: 0');
  expect(declarations).toContain('pointer-events: none');
  const h = harness(true);
  h.style('paddingLeft', '13px');
  h.style('paddingRight', '27px');
  h.surface.update(hugeRows(), hugePresentation);
  const first = expectDefined(h.surface.element('number:0'));
  h.style('marginLeft', '7px', first);
  h.style('marginRight', '11px', first);
  const input = first.createEl('input');
  input.value = 'unfinished edit';
  input.focus({ preventScroll: true });
  h.heights.set('number:0', 300_000);
  h.heights.set('number:1', 300_000);
  h.surface.pin('number:0');
  h.surface.pin('number:1');
  h.frame();
  pointer(h.scroll);
  h.scrollTo(999520);
  h.frame();
  expect(h.reportFailure).not.toHaveBeenCalled();
  expect(h.scroll.scrollHeight).toBe(1_000_000);
  expect(rowTop(h, 'number:9999999')).toBeCloseTo(432, 4);
  expect(h.surface.element('number:0')).toBe(first);
  expect(first.isConnected).toBe(true);
  expect(first.hasClass('abyss-virtual-row-parked')).toBe(true);
  expect(first.matches(selector)).toBe(true);
  expect(first.style.getPropertyValue('--abyss-virtual-row-width')).toBe('542px');
  expect(first.getBoundingClientRect().height).toBe(300_000);
  expect(document.activeElement).toBe(input);
  h.onMeasure((key) => {
    if (
      key === 'number:0' &&
      Number.parseFloat(first.style.getPropertyValue('--abyss-virtual-row-width')) < 450
    )
      h.heights.set(key, 600_000);
  });
  h.size(500, 480);
  h.resize();
  h.frame();
  expect(first.style.getPropertyValue('--abyss-virtual-row-width')).toBe('442px');
  expect(first.getBoundingClientRect().height).toBe(600_000);
  expect(rowTop(h, 'number:9999999')).toBeCloseTo(432, 4);
  expect(h.scroll.scrollHeight).toBe(1_000_000);
  expect(h.surface.reveal('number:0')).toBe(first);
  expect(first.hasClass('abyss-virtual-row-parked')).toBe(false);
  expect(first.matches(selector)).toBe(false);
  expect(first.style.getPropertyValue('--abyss-virtual-row-width')).toBe('');
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe('unfinished edit');
  h.surface.destroy();
  expect(first.isConnected).toBe(false);
});

it('honors pinned native-write rejection before parking or replacing visible rows', () => {
  const h = harness(true);
  h.surface.update(hugeRows(), hugePresentation);
  const first = expectDefined(h.surface.element('number:0'));
  const frame = expectDefined(first.parentElement);
  const frameHeight = frame.style.getPropertyValue('--abyss-virtual-row-height');
  const offset = first.style.getPropertyValue('--abyss-virtual-row-offset');
  const observed: number[] = [];
  h.surface.pin('number:0', undefined, {
    beforeWrite(top) {
      observed.push(top);
      return false;
    },
    afterWrite() {
      throw new Error('rejected');
    },
  });
  pointer(h.scroll);
  h.scrollTo(999520);
  h.frame();
  expect(observed).toEqual([999520]);
  expect(first.hasClass('abyss-virtual-row-parked')).toBe(false);
  expect(first.parentElement).toBe(frame);
  expect(frame.style.getPropertyValue('--abyss-virtual-row-height')).toBe(frameHeight);
  expect(first.style.getPropertyValue('--abyss-virtual-row-offset')).toBe(offset);
  expect(h.surface.element('number:9999999')).toBeUndefined();
  expect(h.reportFailure).not.toHaveBeenCalled();
});

it('reveals a parked retained control when keyboard focus enters it', () => {
  const h = harness(true);
  h.surface.update(hugeRows(), hugePresentation);
  const first = expectDefined(h.surface.element('number:0'));
  const input = first.createEl('input');
  h.surface.pin('number:0');
  pointer(h.scroll);
  h.scrollTo(999520);
  h.frame();
  expect(first.hasClass('abyss-virtual-row-parked')).toBe(true);
  input.focus({ preventScroll: true });
  h.frame();
  expect(first.hasClass('abyss-virtual-row-parked')).toBe(false);
  expect(rowTop(h, 'number:0')).toBe(0);
  expect(document.activeElement).toBe(input);
});

it('can explicitly replace a failed source whose offset callback also fails', () => {
  const h = harness();
  h.surface.update(hugeRows(), hugePresentation);
  h.surface.update(
    {
      ...hugeRows(),
      estimatedOffset() {
        throw new Error('offset failed');
      },
    },
    hugePresentation,
  );
  expect(h.reportFailure).toHaveBeenCalledTimes(1);
  h.scrollTo(100);
  h.scrollTo(200);
  expect(h.reportFailure).toHaveBeenCalledTimes(1);
  h.surface.update(hugeRows(), hugePresentation);
  expect(h.surface.element('number:0')?.isConnected).toBe(true);
  expect(h.reportFailure).toHaveBeenCalledTimes(1);
});

it('retires an older owned receipt once local native input moves away and back before a frame', () => {
  const h = harness(true);
  h.surface.update(hugeRows(), hugePresentation);
  h.scrollTo(499760);
  h.frame();
  h.scroll.dispatchEvent(new Event('wheel'));
  h.scrollTo(499880);
  h.scrollTo(499760);
  h.frame();
  expect(rowTop(h, 'number:5000000')).toBeCloseTo(240, 4);
});

it('does not retire a replacement installed by a failed-pass pin cancellation', () => {
  const h = harness();
  const list = hugeRows();
  h.surface.update(list, hugePresentation);
  h.surface.pin('number:0', () => {
    h.surface.update(list, hugePresentation);
  });
  h.surface.update(
    {
      ...list,
      rowAt() {
        throw new Error('old source failed');
      },
    },
    hugePresentation,
  );
  expect(h.reportFailure).toHaveBeenCalledTimes(1);
  expect(h.surface.element('number:0')?.isConnected).toBe(true);
  h.resize();
  h.frame();
  expect(h.surface.element('number:0')?.isConnected).toBe(true);
});

it.each(['PageUp', 'PageDown'])(
  'keeps %s from a focused button local while Space remains activation',
  (key) => {
    const h = harness(true);
    h.surface.update(hugeRows(), hugePresentation);
    h.scrollTo(499760);
    h.frame();
    const button = expectDefined(h.surface.element('number:5000000')).createEl('button');
    button.focus({ preventScroll: true });
    button.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    h.scrollTo(h.scroll.scrollTop + 120);
    h.frame();
    expect(rowTop(h, 'number:5000000')).toBeCloseTo(120, 4);
    pointer(h.scroll);
    h.scrollTo(499760);
    h.frame();
    button.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    h.scrollTo(999520);
    h.frame();
    expect(rowTop(h, 'number:9999999')).toBe(432);
  },
);

it('keeps reveal and pin acquisitions closed while an indexed source is failed', () => {
  const h = harness();
  const list = hugeRows();
  h.surface.update(list, hugePresentation);
  h.surface.update(
    {
      ...list,
      rowAt() {
        throw new Error('failed rows');
      },
    },
    hugePresentation,
  );
  expect(() => h.surface.reveal('number:0')).not.toThrow();
  expect(h.surface.reveal('number:0')).toBeUndefined();
  const cancelled = vi.fn();
  expect(() => h.surface.pin('number:0', cancelled)).not.toThrow();
  h.surface.update(list, hugePresentation);
  h.surface.destroy();
  expect(cancelled).not.toHaveBeenCalled();
});

it.each(['reveal', 'pin'] as const)(
  'contains an indexed source failure first encountered by %s',
  (operation) => {
    const h = harness();
    const list = hugeRows();
    h.surface.update(
      {
        ...list,
        rowAt(index) {
          if (index > 100) throw new Error('far source failed');
          return list.rowAt(index);
        },
      },
      hugePresentation,
    );
    expect(h.reportFailure).not.toHaveBeenCalled();
    expect(() => h.surface[operation]('number:9999999')).not.toThrow();
    expect(h.reportFailure).toHaveBeenCalledTimes(1);
    expect(h.surface.mountedKeys()).toEqual([]);
  },
);

it('reveals a row below a sticky Timeline axis instead of underneath it', () => {
  const h = harness(false, false, false, { viewportInset: 80 });
  h.origin(80);
  const source = rows(100);
  h.surface.update(source, presentation);
  h.scrollTo(2000);
  h.frame();
  const element = h.surface.reveal(expectDefined(source.taskKeyAt(0)));
  expect(element?.getBoundingClientRect().top).toBe(80);
  h.surface.destroy();
  h.scroll.remove();
});

it('keeps the mounted row extent during source rehydration until its next measurement is ready', () => {
  const h = pendingHarness();
  const initial = rows(20);
  h.surface.update(initial, { ...presentation, estimate: () => 64 });
  h.actual.set('n.md:0', 118);
  h.settle();
  const first = expectDefined(h.surface.element('n.md:0'));
  const second = expectDefined(h.surface.element('n.md:1'));
  const y = second.getBoundingClientRect().top;
  h.ready.delete('n.md:0');
  h.surface.update(initial, {
    ...presentation,
    measurementRevision: () => 'changed source',
    estimate: () => 64,
  });
  expect(first.isConnected).toBe(true);
  expect(second.getBoundingClientRect().top).toBe(y);
  expect(first.parentElement?.style.getPropertyValue('--abyss-virtual-row-height')).toBe('118px');
  h.actual.set('n.md:0', 136);
  h.resolve('n.md:0');
  h.surface.refreshMeasurements();
  h.frame();
  expect(first.getBoundingClientRect().height).toBe(136);
  // Measurement preserves the settled sibling as the visible anchor.
  expect(second.getBoundingClientRect().top).toBe(y);
  expect(h.scroll.scrollTop).toBe(18);
  expect(first.parentElement?.classList.contains('abyss-virtual-row-frame-clipped')).toBe(false);
  h.surface.destroy();
});

it('keeps settled vertical rows untouched during horizontal-only scrolling', () => {
  const h = harness();
  h.surface.update(rows(100), presentation);
  h.frame();
  h.scrollTo(200);
  h.frame();
  const keys = h.surface.mountedKeys();
  const cards = keys.map((key) => h.surface.element(key));
  const measured = vi.fn();
  h.onMeasure(measured);
  h.mountedChanged.mockClear();
  for (const left of [40, 80, 120]) {
    h.scroll.scrollLeft = left;
    h.scroll.dispatchEvent(new Event('scroll'));
    h.frame();
  }
  expect(measured).not.toHaveBeenCalled();
  expect(h.mountedChanged).not.toHaveBeenCalled();
  expect(h.surface.mountedKeys()).toEqual(keys);
  expect(keys.map((key) => h.surface.element(key))).toEqual(cards);
  h.scrollTo(900);
  h.frame();
  expect(measured).toHaveBeenCalled();
  expect(h.surface.mountedKeys()).not.toEqual(keys);
  h.surface.destroy();
});

it('keeps pending geometry work when horizontal scrolling arrives', () => {
  const h = harness();
  h.surface.update(rows(100), presentation);
  h.frame();
  h.scrollTo(200);
  h.frame();
  const measured = vi.fn();
  h.onMeasure(measured);
  h.size(400, 300);
  h.resize();
  h.scroll.scrollLeft = 80;
  h.scroll.dispatchEvent(new Event('scroll'));
  h.frame();
  expect(measured).toHaveBeenCalled();
  expect(h.reportFailure).not.toHaveBeenCalled();
  measured.mockClear();
  h.scroll.dispatchEvent(new Event('scroll'));
  h.frame();
  expect(measured).toHaveBeenCalled();
  h.surface.destroy();
});

it('accepts vertical input back to the last event position after a programmatic reveal', () => {
  const h = harness();
  const source = rows(100);
  h.surface.update(source, presentation);
  h.frame();
  h.scrollTo(200);
  h.frame();
  const keys = h.surface.mountedKeys();
  h.surface.reveal(expectDefined(taskKeys(source)[90]));
  expect(h.scroll.scrollTop).toBeGreaterThan(200);
  h.scroll.scrollLeft = 80;
  h.scrollTo(200);
  h.frame();
  expect(h.surface.mountedKeys()).toEqual(keys);
  expect(h.reportFailure).not.toHaveBeenCalled();
  h.surface.destroy();
});

it('publishes changed snapshots when a hidden surface becomes visible without an explicit resume', () => {
  const h = harness();
  h.surface.update(rows(10), presentation);
  h.size(0, 0);
  h.surface.update(
    buildTaskListRows(
      [task({ title: 'Reopened while hidden', source: { filePath: 'n.md', line: 0 } })],
      { by: 'none' },
    ),
    presentation,
  );
  expect(h.pending()).toBe(0);
  h.size(600, 480);
  if (h.observed.has(h.scroll)) h.resize();
  h.frame();
  expect(h.surface.element('n.md:0')?.textContent).toBe('Reopened while hidden');
});

it('restores a task removed and added by source updates while its surface is hidden', () => {
  const h = harness();
  h.surface.update(rows(1), presentation);
  h.size(0, 0);
  h.surface.update(rows(0), presentation);
  expect(h.surface.element('n.md:0')).toBeUndefined();
  h.size(600, 480);
  if (h.observed.has(h.scroll)) h.resize();
  h.frame();
  h.size(0, 0);
  h.surface.update(rows(1), presentation);
  expect(h.pending()).toBe(0);
  expect(h.surface.element('n.md:0')).toBeUndefined();
  h.size(600, 480);
  if (h.observed.has(h.scroll)) h.resize();
  h.frame();
  expect(h.surface.element('n.md:0')?.isConnected).toBe(true);
});

it.each(['initial update', 'resume'] as const)(
  'mounts after a hidden %s when geometry returns without another source update',
  (entry) => {
    const h = harness();
    h.size(0, 0);
    if (entry === 'resume') h.surface.suspend();
    h.surface.update(rows(1), presentation);
    if (entry === 'resume') h.surface.resume();
    expect(h.mount).not.toHaveBeenCalled();
    expect(h.pending()).toBe(0);
    h.size(600, 480);
    if (h.observed.has(h.scroll)) h.resize();
    h.frame();
    expect(h.surface.element('n.md:0')?.isConnected).toBe(true);
  },
);

it('keeps explicit suspension in effect through source updates and size recovery', () => {
  const h = harness();
  h.surface.update(rows(1), presentation);
  h.surface.suspend(true);
  h.size(0, 0);
  h.surface.update(rows(2), presentation);
  h.size(600, 480);
  if (h.observed.has(h.scroll)) h.resize();
  window.dispatchEvent(new Event('resize'));
  h.frame();
  expect(h.surface.element('n.md:0')).toBeUndefined();
  expect(h.pending()).toBe(0);
  h.surface.resume();
  expect(h.surface.element('n.md:1')?.isConnected).toBe(true);
});

it('latest hidden publication refreshes every retained mount over three cycles', () => {
  const h = harness();
  h.surface.update(rows(10), presentation);
  const original = h.surface.element('n.md:0');
  for (let cycle = 1; cycle <= 3; cycle++) {
    h.size(0, 0);
    h.surface.update(rows(10, `Discard ${cycle}`), presentation);
    h.surface.update(rows(10, `Latest ${cycle}`), presentation);
    expect(h.pending()).toBe(0);
    h.size(600, 480);
    if (h.observed.has(h.scroll)) h.resize();
    h.frame();
    expect([...h.surface.cards()].map(([, el]) => el.textContent)).toEqual(
      Array.from({ length: 10 }, (_, n) => `Latest ${cycle} ${n}`),
    );
    expect(h.surface.element('n.md:0')).toBe(original);
  }
  h.surface.destroy();
  expect(h.observed.size).toBe(0);
});
it('newer explicit reveal wins over deferred hidden scroll on the next observer frame', () => {
  const h = harness();
  h.surface.update(rows(100), presentation);
  h.size(0, 0);
  h.surface.update(rows(100), presentation);
  h.size(600, 480);
  h.resize();
  expect(h.surface.reveal('n.md:99')).toBeDefined();
  const revealedTop = h.scroll.scrollTop;
  expect(revealedTop).toBe(4320);
  h.frame();
  expect(h.scroll.scrollTop).toBe(revealedTop);
  expect(h.surface.element('n.md:99')?.isConnected).toBe(true);
  h.surface.destroy();
});
it('newer native scroll wins over deferred hidden scroll on the next observer frame', () => {
  const h = harness();
  h.surface.update(rows(100), presentation);
  h.size(0, 0);
  h.surface.update(rows(100), presentation);
  h.size(600, 480);
  h.scrollTo(2400);
  h.frame();
  expect(h.scroll.scrollTop).toBe(2400);
  expect(h.surface.element('n.md:50')?.isConnected).toBe(true);
  h.surface.destroy();
});
it('retains pending publication if a retained update hides during recovery', () => {
  const h = harness();
  h.surface.update(rows(3), presentation);
  const mounts = h.mount.mock.results.map((result) => result.value as TaskRowMount);
  const first = expectDefined(mounts[0]);
  const oldUpdate = first.update.bind(first);
  vi.spyOn(first, 'update').mockImplementationOnce((row) => {
    oldUpdate(row);
    h.size(0, 0);
  });
  h.size(0, 0);
  h.surface.update(rows(3, 'Latest'), presentation);
  h.size(600, 480);
  h.resize();
  h.frame();
  h.size(600, 480);
  h.resize();
  h.frame();
  expect([...h.surface.cards()].map(([, el]) => el.textContent)).toEqual([
    'Latest 0',
    'Latest 1',
    'Latest 2',
  ]);
  h.surface.destroy();
});
it('retains newest source when a recovered retained mount reenters update', () => {
  const h = harness();
  h.surface.update(rows(3), presentation);
  const first = expectDefined(h.mount.mock.results[0]).value as TaskRowMount;
  const oldUpdate = first.update.bind(first);
  vi.spyOn(first, 'update').mockImplementationOnce((row) => {
    oldUpdate(row);
    h.surface.update(rows(3, 'Replacement'), presentation);
  });
  h.size(0, 0);
  h.surface.update(rows(3, 'Stale'), presentation);
  h.size(600, 480);
  h.resize();
  h.frame();
  expect([...h.surface.cards()].map(([, el]) => el.textContent)).toEqual([
    'Replacement 0',
    'Replacement 1',
    'Replacement 2',
  ]);
  h.surface.destroy();
});
it('recovers hidden data after connected adoption with no explicit resume', () => {
  const h = harness();
  h.surface.update(rows(3), presentation);
  h.size(0, 0);
  const owner = taskViewportOwner();
  owner.doc.body.append(h.scroll);
  h.surface.update(rows(3, 'Adopted'), presentation);
  expect(h.observed.size).toBe(0);
  h.size(600, 480);
  for (const { callback, elements } of owner.observers)
    if (elements.has(h.scroll)) callback([], {} as ResizeObserver);
  owner.flush();
  expect([...h.surface.cards()].map(([, el]) => el.textContent)).toEqual([
    'Adopted 0',
    'Adopted 1',
    'Adopted 2',
  ]);
  expect(h.surface.element('n.md:0')?.ownerDocument).toBe(owner.doc);
  h.surface.destroy();
  expect(owner.observers.every(({ elements }) => elements.size === 0)).toBe(true);
  owner.destroy();
});
it('does not discard a hidden publication when native ownership vetoes its first recovery pass', () => {
  const h = harness();
  h.surface.update(rows(3), presentation);
  let release = () => {};
  release = h.surface.observeNativeWrites(
    {
      beforeWrite: () => {
        release();
        return false;
      },
      afterWrite: () => {},
    },
    () => {},
  );
  h.size(0, 0);
  h.surface.update(rows(3, 'Latest'), presentation);
  h.size(600, 480);
  h.resize();
  h.frame();
  expect(h.pending()).toBe(1);
  h.frame();
  expect([...h.surface.cards()].map(([, el]) => el.textContent)).toEqual([
    'Latest 0',
    'Latest 1',
    'Latest 2',
  ]);
  h.surface.destroy();
});
it('reports one failed hidden recovery then accepts a later update', () => {
  const h = harness();
  h.surface.update(rows(3), presentation);
  const first = expectDefined(h.mount.mock.results[0]).value as TaskRowMount;
  vi.spyOn(first, 'update').mockImplementationOnce(() => {
    throw new Error('Render failed');
  });
  h.size(0, 0);
  h.surface.update(rows(3, 'Latest'), presentation);
  h.size(600, 480);
  h.resize();
  h.frame();
  h.resize();
  h.frame();
  expect(h.reportFailure).toHaveBeenCalledTimes(1);
  expect(h.surface.mountedKeys()).toEqual([]);
  h.surface.update(rows(3, 'Recovered'), presentation);
  expect([...h.surface.cards()].map(([, el]) => el.textContent)).toEqual([
    'Recovered 0',
    'Recovered 1',
    'Recovered 2',
  ]);
  h.surface.destroy();
});
it('destroying a hidden publication prevents old callbacks from reviving it', () => {
  const h = harness();
  h.surface.update(rows(3), presentation);
  h.scrollTo(48);
  const oldFrame = expectDefined([...h.frames.values()][0]);
  const oldResize = h.resizeCallback();
  h.size(0, 0);
  h.surface.update(rows(3, 'Latest'), presentation);
  h.surface.destroy();
  h.size(600, 480);
  oldResize([], {} as ResizeObserver);
  oldFrame(0);
  h.frame();
  expect(h.host.childElementCount).toBe(0);
  expect(h.observed.size).toBe(0);
  expect(h.pending()).toBe(0);
  expect(h.reportFailure).not.toHaveBeenCalled();
});

it('reveals a retained row with its latest hidden snapshot before the recovery frame', () => {
  const h = harness();
  h.surface.update(rows(3), presentation);
  const original = h.surface.element('n.md:1');
  h.size(0, 0);
  h.surface.update(rows(3, 'Latest'), presentation);
  h.size(600, 480);
  h.resize();
  expect(h.surface.reveal('n.md:1')).toBe(original);
  expect(original?.textContent).toBe('Latest 1');
  h.frame();
  expect(original?.textContent).toBe('Latest 1');
  h.surface.destroy();
});

it('leaves the first pointer press after a Timeline jump ahead of offscreen card mounts', () => {
  vi.useFakeTimers();
  const h = harness(false, false, false, { scrollReservePx: 'timeline' });
  try {
    h.surface.update(rows(2000), presentation);
    h.scroll.dispatchEvent(new WheelEvent('wheel', { cancelable: true, deltaY: 14500 }));
    h.frame();
    vi.advanceTimersByTime(350);
    h.mount.mockClear();
    h.scroll.dispatchEvent(
      new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true }),
    );
    vi.advanceTimersByTime(100);
    expect(h.mount).not.toHaveBeenCalled();
    vi.advanceTimersByTime(400);
    expect(h.mount).toHaveBeenCalled();
  } finally {
    h.surface.destroy();
    vi.useRealTimers();
  }
});
