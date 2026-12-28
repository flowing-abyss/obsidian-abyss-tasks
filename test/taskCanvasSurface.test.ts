import { Platform } from 'obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CanvasGraph } from '../src/panels/task-collection/canvasProjection';
import { TaskCanvasSurface } from '../src/panels/task-collection/TaskCanvasSurface';
import { indexedRows } from '../src/panels/task-list/taskListRows';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';
import { StatusRegistry } from '../src/status/StatusRegistry';
import type { CanvasViewport } from '../src/task-lists/taskCanvasSettings';
import { defaultTaskCanvasSettings } from '../src/task-lists/taskCanvasSettings';
import { taskNodeSortComparison } from '../src/task-lists/TaskListSelector';
import { localDate, rootTaskNodeSnapshot, type TaskNodeSnapshot } from '../src/tasks';
import { expectDefined, task } from './helpers';
import { inspectorCleanups, inspectorHarness } from './support/inspectorHarness';
import { prepareTaskPanelViewport } from './support/taskPanelViewport';
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean();
  for (const cleanup of inspectorCleanups.splice(0)) cleanup();
  // Removing the focused stage queues a focus repair in the document.
  if (vi.isFakeTimers()) vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
function harness(
  panel?: Awaited<ReturnType<typeof inspectorHarness>>,
  refresh?: () => void,
  camera?: { viewport: CanvasViewport | undefined; width: number },
) {
  const host = document.body.createDiv({ cls: 'abyss-center-scroll' });
  prepareTaskPanelViewport(host);
  const inspector = panel?.el ?? document.body.createDiv();
  const clear = vi.fn();
  const resizeTray = vi.fn();
  const save = vi.fn<(position: CanvasViewport) => void>();
  const select = vi.fn(),
    resolve = vi.fn(),
    undo = vi.fn(),
    create = vi.fn(),
    commit = vi.fn().mockResolvedValue(undefined);
  const surface = new TaskCanvasSurface<TaskNodeSnapshot>(
    {
      host,
      scroll: host,
      mountedChanged: () => {},
      reportFailure(error) {
        throw error;
      },
      mount(parent, row) {
        const element = parent.createDiv({ cls: 'abyss-task-card', text: row.key });
        element.dataset['rowKey'] = row.key;
        return {
          element,
          update() {},
          destroy() {
            element.remove();
          },
        };
      },
    },
    {
      create,
      commit,
      select,
      resolve,
      undo,
      clear,
      search: document.createElement('input'),
      resizeTray,
      camera: {
        viewport: camera?.viewport,
        save,
        lastTask: camera !== undefined ? '1' : undefined,
      },
      ...(panel === undefined
        ? {}
        : {
            inspector: async (dependencies) => ({
              ...panel.panel.beginCreation({
                filePath: 'tasks.md',
                metadata: { tags: ['#work'], priority: 'D', planning: {} },
                dependencies,
              }),
              create,
            }),
          }),
      ...(refresh === undefined ? {} : { refresh }),
      registry: new StatusRegistry(DEFAULT_SETTINGS.taskStatuses),
    },
  );
  const get = (q: string) =>
    expectDefined(host.querySelector<HTMLElement>(q) ?? inspector.querySelector<HTMLElement>(q));
  const graph = (extra = false) => {
    const tasks = ['A', 'B', 'C', 'D'].map((title, line) =>
      rootTaskNodeSnapshot(task({ title, source: { line }, status: line === 0 ? 'done' : 'open' })),
    );
    const rows = indexedRows(
      tasks.map((t, i) => ({ kind: 'task' as const, key: String(i), taskKey: String(i), task: t })),
    );
    surface.setModel(
      {
        nodes: new Map(tasks.map((t, i) => [String(i), t])),
        edges: extra
          ? [
              ['0', '1'],
              ['1', '3'],
              ['3', '2'],
            ]
          : [
              ['0', '1'],
              ['1', '2'],
            ],
        issues: new Set(),
        blocked: new Set(['2']),
        children: new Map(),
      },
      defaultTaskCanvasSettings(),
    );
    surface.update(rows, {
      revision: '',
      preserveAnchor: true,
      estimate: () => 90,
      measurementRevision: () => '',
    });
  };
  cleanups.push(() => {
    surface.destroy();
    host.remove();
    inspector.remove();
  });
  if (camera !== undefined)
    Object.defineProperties(get('.abyss-canvas-stage'), {
      clientWidth: { configurable: true, value: camera.width },
      // The unlinked strip takes its height from the mounted card.
      clientHeight: {
        configurable: true,
        get: () =>
          host.querySelector('.abyss-canvas-rail .abyss-canvas-node') === null ? 520 : 500,
      },
    });
  graph();
  const render = (
    model: CanvasGraph,
    dir: 'asc' | 'desc' = 'asc',
    patch: Partial<ReturnType<typeof defaultTaskCanvasSettings>> = {},
  ) => {
    const settings = { ...defaultTaskCanvasSettings(), ...patch };
    settings.sortBy = { field: 'priority', dir };
    const compare = taskNodeSortComparison({
      tasks: [...model.nodes.values()],
      selection: null,
      viewState: { groupBy: 'none', sortBy: settings.sortBy, filters: [] },
      settings: DEFAULT_SETTINGS,
      today: localDate('2026-12-14'),
      nowMs: 0,
    });
    surface.setModel(model, settings, compare);
    const rows = indexedRows(
      [...model.nodes].map(([key, node]) => ({
        kind: 'task' as const,
        key,
        taskKey: key,
        task: node,
      })),
    );
    surface.update(surface.selectable(rows), {
      revision: '',
      preserveAnchor: true,
      estimate: () => 90,
      measurementRevision: () => '',
    });
  };
  return {
    surface,
    get,
    graph,
    host,
    create,
    commit,
    select,
    resolve,
    undo,
    inspector,
    render,
    resizeTray,
    clear,
    save,
  };
}
function sizedCanvas(viewport?: CanvasViewport, width = 900) {
  const setup = harness(undefined, undefined, { viewport, width });
  const stage = setup.get('.abyss-canvas-stage');
  return { ...setup, stage, plane: setup.get('.abyss-canvas-plane') };
}
function pinGesture(end: 'out' | 'in', key: string, destination: string) {
  const setup = harness();
  const from = setup.get(`[data-key="${key}"] [data-pin="${end}"]`);
  const to = setup.get(`[data-key="${destination}"] .abyss-task-card`);
  const previous = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => to });
  cleanups.push(() => {
    if (previous === undefined) Reflect.deleteProperty(document, 'elementFromPoint');
    else Object.defineProperty(document, 'elementFromPoint', previous);
  });
  const fire = (type: string, x: number) =>
    from.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        button: 0,
        pointerId: 7,
        clientX: x,
        clientY: 45,
      }),
    );
  fire('pointerdown', 20);
  fire('pointermove', 150);
  return { ...setup, finish: (event = 'pointerup') => fire(event, 150) };
}
function shiftBranch(source: HTMLElement, destination: HTMLElement, x = 180, y = 80): void {
  const previous = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    value: () => destination,
  });
  try {
    for (const type of ['pointerdown', 'pointermove', 'pointerup']) {
      source.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          button: 0,
          pointerId: 8,
          shiftKey: true,
          clientX: type === 'pointerdown' ? 60 : x,
          clientY: y,
        }),
      );
    }
  } finally {
    if (previous === undefined) Reflect.deleteProperty(document, 'elementFromPoint');
    else Object.defineProperty(document, 'elementFromPoint', previous);
  }
}
function longBranches(): CanvasGraph {
  const keys = ['a', 'b', 'c', 'd', 'e', 'f', ...Array.from({ length: 48 }, (_, i) => `tail${i}`)];
  const nodes = new Map(
    keys.map((key, line) => [key, rootTaskNodeSnapshot(task({ title: key, source: { line } }))]),
  );
  const tail = keys
    .slice(6)
    .map((key, i) => [i === 0 ? 'e' : expectDefined(keys[i + 5]), key] as const);
  return {
    nodes,
    edges: [['a', 'c'], ['a', 'd'], ['b', 'e'], ['b', 'f'], ...tail],
    blocked: new Set(),
    issues: new Set(),
    children: new Map(),
  };
}
function clickBackground(stage: HTMLElement): void {
  for (const type of ['pointerdown', 'pointerup'])
    stage.dispatchEvent(
      new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: 16, clientY: 16 }),
    );
}
function touch(node: HTMLElement, type: string, x: number, y: number): void {
  finger(node, type, { x, y }, 1);
}
function finger(
  node: HTMLElement,
  type: string,
  { x, y }: { x: number; y: number },
  id: number,
): void {
  node.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerType: 'touch',
      pointerId: id,
      isPrimary: id === 1,
      button: 0,
      clientX: x,
      clientY: y,
    }),
  );
}
function touchCanvas() {
  vi.useFakeTimers();
  const setup = sizedCanvas();
  const card = (key: string) => setup.get(`[data-key="${key}"] .abyss-task-card`);
  const prior = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
  let destination: Element = setup.stage;
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    value: () => destination,
  });
  cleanups.push(() => {
    if (prior === undefined) Reflect.deleteProperty(document, 'elementFromPoint');
    else Object.defineProperty(document, 'elementFromPoint', prior);
  });
  return {
    ...setup,
    card,
    over: (el: Element) => {
      destination = el;
    },
  };
}
describe('Canvas touch gestures', () => {
  it('pans from a search control created in another window', () => {
    const { stage, plane } = touchCanvas();
    const frame = document.body.createEl('iframe');
    cleanups.push(() => {
      frame.remove();
    });
    const popout = frame.contentDocument?.defaultView;
    if (popout == null) throw new Error('Missing popout');
    Object.defineProperty(popout.Node.prototype, 'constructorWin', { value: popout });
    const button = popout.document.createElementNS('http://www.w3.org/1999/xhtml', 'button');
    stage.append(button);
    const before = plane.style.transform;
    touch(button, 'pointerdown', 210, 230);
    touch(button, 'pointermove', 140, 180);
    vi.advanceTimersByTime(40);
    touch(button, 'pointerup', 140, 180);
    expect(plane.style.transform).not.toBe(before);
  });

  it('reads an oversized card with a swipe or wheel without moving the graph or disabling zoom', () => {
    const { card, plane, commit } = touchCanvas();
    const source = card('1').createDiv({ cls: 'abyss-task-title-row' });
    const camera = plane.style.transform;
    Object.defineProperties(source, { clientHeight: { value: 228 }, scrollHeight: { value: 400 } });
    touch(source, 'pointerdown', 210, 230);
    touch(source, 'pointermove', 212, 150);
    touch(source, 'pointerup', 212, 150);
    vi.advanceTimersByTime(450);
    expect(source.scrollTop).toBe(80);
    expect(plane.style.transform).toBe(camera);
    expect(commit).not.toHaveBeenCalled();
    const wheel = (ctrlKey: boolean) =>
      source.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          deltaY: 35,
          ctrlKey,
        }),
      );
    expect(wheel(false)).toBe(true);
    expect(wheel(true)).toBe(false);
  });

  it('cancels a held drag if a second finger lands outside the graph', () => {
    const { card, get, over, host, commit } = touchCanvas();
    const source = card('3');
    over(get('.abyss-canvas-edge-add'));
    touch(source, 'pointerdown', 160, 480);
    vi.advanceTimersByTime(450);
    touch(source, 'pointermove', 350, 248);
    finger(document.body, 'pointerdown', { x: 500, y: 20 }, 2);
    touch(source, 'pointerup', 350, 248);
    expect(host.querySelector('.abyss-canvas-ghost')).toBeNull();
    expect(commit).not.toHaveBeenCalled();
  });

  it('keeps the graph center when rotating a phone and does not drift on return', () => {
    vi.spyOn(Platform, 'isMobile', 'get').mockReturnValue(true);
    const { plane, stage, graph, save } = sizedCanvas(undefined, 360);
    const rotate = (width: number, height: number) => {
      Object.defineProperties(stage, {
        clientWidth: { value: width },
        clientHeight: { value: height },
      });
      graph();
    };
    const initial = plane.style.transform;
    rotate(320, 164);
    expect(plane.style.transform).toBe('translate(-265px, 8px) scale(1)');
    rotate(360, 500);
    expect(plane.style.transform).toBe(initial);
    expect(save).not.toHaveBeenCalled();
  });

  it('reserves horizontal swipes on the graph and tray for Canvas instead of the host drawers', () => {
    const { card } = touchCanvas();
    for (const key of ['1', '3']) {
      expect(card(key).closest('[data-ignore-swipe="true"]')).not.toBeNull();
    }
  });

  it('pans from a card without detaching it or activating it after a swipe', () => {
    const { card, plane, host, commit } = touchCanvas();
    const source = card('1');
    const clicked = vi.fn();
    source.addEventListener('click', clicked);
    touch(source, 'pointerdown', 250, 150);
    touch(source, 'pointermove', 200, 210);
    vi.advanceTimersByTime(600);
    expect(plane.style.transform).toBe('translate(-25px, 236px) scale(1)');
    expect(host.querySelector('.abyss-canvas-ghost')).toBeNull();
    touch(source, 'pointerup', 200, 210);
    vi.advanceTimersByTime(20);
    source.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(clicked).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
    touch(source, 'pointerdown', 220, 180);
    touch(source, 'pointerup', 220, 180);
    source.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(clicked).toHaveBeenCalledOnce();
  });
  it('leaves a quick horizontal swipe to the unlinked strip', () => {
    const { card, plane, host, commit } = touchCanvas();
    const camera = plane.style.transform;
    const source = card('3');
    touch(source, 'pointerdown', 280, 480);
    touch(source, 'pointermove', 120, 485);
    vi.advanceTimersByTime(550);
    expect(host.querySelector('.abyss-canvas-ghost')).toBeNull();
    touch(source, 'pointerup', 120, 485);
    expect(commit).not.toHaveBeenCalled();
    expect(plane.style.transform).toBe(camera);
  });
  it('lifts on hold and inserts the unlinked task only on release', () => {
    const { card, over, get, host, commit } = touchCanvas();
    const source = card('3');
    const insert = get('.abyss-canvas-edge-add');
    touch(source, 'pointerdown', 160, 480);
    touch(source, 'pointermove', 162, 479);
    vi.advanceTimersByTime(450);
    expect(get('.abyss-canvas-ghost').textContent).toBe('D');
    over(insert);
    touch(source, 'pointermove', 330, 230);
    expect(insert.hasClass('is-target')).toBe(true);
    expect(commit).not.toHaveBeenCalled();
    touch(source, 'pointerup', 330, 230);
    expect(commit).toHaveBeenCalledOnce();
    expect(commit.mock.calls[0]?.[0]).toMatchObject({
      key: '3',
      site: { kind: 'edge', a: '0', b: '1' },
    });
    expect(host.querySelector('.abyss-canvas-ghost')).toBeNull();
  });
  it('lights the insertion button when a finger is on the link next to it', () => {
    const { card, get, over, commit } = touchCanvas();
    const source = card('3');
    const add = get('.abyss-canvas-edge-add');
    over(get('.abyss-canvas-hit'));
    touch(source, 'pointerdown', 240, 460);
    vi.advanceTimersByTime(450);
    touch(source, 'pointermove', 350, 248);
    expect(add.hasClass('is-target')).toBe(true);
    touch(source, 'pointercancel', 350, 248);
    expect(add.hasClass('is-target')).toBe(false);
    expect(commit).not.toHaveBeenCalled();
  });
  it('does not open the inspector or clear selection beneath a tapped insertion button', () => {
    const { get, clear, commit, create } = touchCanvas();
    const add = get('.abyss-canvas-edge-add');
    touch(add, 'pointerdown', 350, 240);
    touch(add, 'pointerup', 350, 240);
    add.click();
    const input = get('.abyss-canvas-draft input') as HTMLInputElement;
    input.value = 'Touch draft';
    input.dispatchEvent(
      new InputEvent('beforeinput', { inputType: 'insertLineBreak', cancelable: true }),
    );
    expect(create).toHaveBeenCalledOnce();
    expect(clear).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
  });
  it('cancels a held card on a second finger and zooms about the moving midpoint', () => {
    const { card, stage, plane, host, commit, clear } = touchCanvas();
    const source = card('1');
    touch(source, 'pointerdown', 200, 200);
    vi.advanceTimersByTime(500);
    finger(stage, 'pointerdown', { x: 300, y: 200 }, 2);
    finger(stage, 'pointermove', { x: 400, y: 200 }, 2);
    vi.advanceTimersByTime(40);
    expect(plane.style.transform).toBe('translate(-150px, 152px) scale(2)');
    expect(host.querySelector('.abyss-canvas-ghost')).toBeNull();
    finger(stage, 'pointerup', { x: 400, y: 200 }, 2);
    touch(source, 'pointerup', 200, 200);
    expect(commit).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });
  it('reveals offscreen columns at the edge, stopping when the finger returns or cancels', () => {
    const { card, stage, plane, commit } = touchCanvas();
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 360, 480));
    const source = card('3');
    const camera = plane.style.transform;
    touch(source, 'pointerdown', 120, 490);
    vi.advanceTimersByTime(450);
    touch(source, 'pointermove', 355, 210);
    vi.advanceTimersByTime(550);
    const moved = plane.style.transform;
    expect(moved).not.toBe(camera);
    touch(source, 'pointermove', 155, 210);
    vi.advanceTimersByTime(300);
    expect(plane.style.transform).toBe(moved);
    touch(source, 'pointermove', 355, 210);
    touch(source, 'pointercancel', 355, 210);
    vi.advanceTimersByTime(500);
    expect(plane.style.transform).toBe(moved);
    expect(commit).not.toHaveBeenCalled();
  });
  it('does not drop a stationary hold, a cancelled gesture or a touch after disposal', () => {
    const { card, host, surface, commit } = touchCanvas();
    const source = card('1');
    touch(source, 'pointerdown', 160, 200);
    vi.advanceTimersByTime(500);
    touch(source, 'pointerup', 163, 201);
    touch(source, 'pointerdown', 160, 200);
    vi.advanceTimersByTime(500);
    touch(source, 'pointermove', 350, 300);
    touch(source, 'pointercancel', 350, 300);
    touch(source, 'pointerdown', 160, 200);
    surface.destroy();
    vi.advanceTimersByTime(600);
    expect(host.querySelector('.abyss-canvas-ghost')).toBeNull();
    expect(commit).not.toHaveBeenCalled();
  });
});
function branching(priority: 'A' | 'E' = 'E', done = 'a'): CanvasGraph {
  const nodes = new Map(
    ['a', 'b', 'c', 'd', 'e'].map((title, line) => [
      title,
      rootTaskNodeSnapshot(
        task({
          title,
          source: { line },
          priority: title === 'd' ? priority : 'C',
          status: done.includes(title) ? 'done' : 'open',
        }),
      ),
    ]),
  );
  return {
    nodes,
    edges: [
      ['a', 'b'],
      ['a', 'c'],
      ['a', 'd'],
      ['b', 'e'],
      ['c', 'e'],
    ],
    issues: new Set(),
    blocked: new Set(['e']),
    children: new Map(),
  };
}
describe('Canvas native surface', () => {
  it('shows the complete title on hover only when the text overflows, including the tray', () => {
    const { get } = sizedCanvas();
    for (const key of ['1', '3']) {
      const row = get(`[data-key="${key}"] .abyss-task-card`).createDiv({
        cls: 'abyss-task-title-row',
      });
      const title = row.createSpan({
        cls: 'abyss-task-title',
        text: 'Полный текст длинной задачи',
      });
      const hover = () =>
        title.dispatchEvent(
          new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }),
        );
      Object.defineProperties(row, {
        clientHeight: { value: 78 },
        scrollHeight: { configurable: true, value: 152 },
      });
      hover();
      expect(title.getAttribute('aria-label')).toBe(title.textContent);
      Object.defineProperty(row, 'scrollHeight', { value: 78 });
      hover();
      expect(title.getAttribute('aria-label')).toBeFalsy();
    }
  });

  it('keeps the grid, connectors, controls and camera fixed when a task grows to many lines', () => {
    const { get, render, plane, host } = sizedCanvas();
    const model = branching();
    render(model);
    const geometry = () => ({
      cards: [...host.querySelectorAll<HTMLElement>('.abyss-canvas-node')].map((n) => [
        n.dataset['key'],
        n.style.left,
        n.style.top,
      ]),
      buttons: [...host.querySelectorAll<HTMLElement>('.abyss-canvas-add')].map((n) => [
        n.style.left,
        n.style.top,
      ]),
      links: [...host.querySelectorAll('.abyss-canvas-hit')].map((path) => path.getAttribute('d')),
      grid: get('.abyss-canvas-stage').style.backgroundSize,
      camera: plane.style.transform,
    });
    const before = geometry();
    const nodes = new Map(model.nodes);
    nodes.set(
      'b',
      rootTaskNodeSnapshot(
        task({
          source: { line: 1 },
          priority: 'C',
          title: 'Согласовать порядок запуска и сроки выполнения работ '.repeat(7),
        }),
      ),
    );
    render({ ...model, nodes });
    expect(geometry()).toEqual(before);
    const rows = ['b', 'c', 'd']
      .map((key) => parseFloat(get(`[data-key="${key}"]`).style.top))
      .sort((a, b) => a - b);
    expect(expectDefined(rows[1]) - expectDefined(rows[0])).toBe(180);
    expect(expectDefined(rows[2]) - expectDefined(rows[1])).toBe(180);
    render(model);
    expect(geometry()).toEqual(before);
  });

  it('centers the last opened task once and restores the graph center across pane widths', () => {
    const first = sizedCanvas();
    expect(first.plane.style.transform).toBe('translate(25px, 176px) scale(1)');
    first.stage.dispatchEvent(new WheelEvent('wheel', { deltaX: 35, deltaY: 20 }));
    first.get('[data-camera=zoom]').click();
    const moved = first.plane.style.transform;
    first.graph(true);
    expect(first.plane.style.transform).toBe(moved);
    first.surface.destroy();
    expect(first.save).toHaveBeenCalledOnce();
    const saved = expectDefined(first.save.mock.calls[0]?.[0]);
    expect(saved).toMatchObject({ centerX: 460, scale: 1.2 });
    expect(saved.centerY).toBeCloseTo(94, 8);
    const next = sizedCanvas(saved, 640);
    expect(next.plane.style.transform).toBe('translate(-232px, 137.2px) scale(1.2)');
    expect(next.save).not.toHaveBeenCalled();
  });
  it('does not strand the camera on a removed part of a graph', () => {
    const { plane } = sizedCanvas({ centerX: 9000, centerY: 10000, scale: 1 });
    expect(plane.style.transform).toBe('translate(25px, 176px) scale(1)');
  });
  it.each(['out', 'in'] as const)(
    'drags a live arrow from the %s port without dragging the card',
    (end) => {
      const { host, get, finish, commit, select } = pinGesture(
        end,
        end === 'out' ? '0' : '2',
        end === 'out' ? '2' : '0',
      );
      expect(host.querySelector('.abyss-canvas-ghost,.abyss-canvas-node.is-moving')).toBeNull();
      expect(get('.abyss-canvas-link-preview').getAttribute('d')).toContain('M');
      expect(get('.abyss-canvas-node.is-target')).toBeDefined();
      finish();
      expect(host.querySelector('.abyss-canvas-link-preview')).toBeNull();
      expect(select).not.toHaveBeenCalled();
      expect(commit).toHaveBeenCalledWith(
        expect.objectContaining({
          site: { kind: 'link', a: '0', b: '2' },
          next: [
            ['0', '1'],
            ['1', '2'],
            ['0', '2'],
          ],
        }),
      );
    },
  );
  it('rejects duplicate links and cycles and cancels previews cleanly', () => {
    for (const [from, to] of [
      ['1', '2'],
      ['2', '0'],
    ] as const) {
      const { host, finish, commit } = pinGesture('out', from, to);
      expect(host.querySelector('.abyss-canvas-node.is-target')).toBeNull();
      finish();
      expect(commit).not.toHaveBeenCalled();
    }
    const { host, finish, commit } = pinGesture('out', '0', '2');
    finish('pointercancel');
    expect(host.querySelector('.abyss-canvas-link-preview,.is-target')).toBeNull();
    expect(commit).not.toHaveBeenCalled();
  });
  it('hides the empty tray and keeps children in the inspector', () => {
    const { get, host, render } = harness();
    const model = branching();
    const child = rootTaskNodeSnapshot(task({ title: 'Child' }));
    render({
      ...model,
      nodes: new Map([...model.nodes, ['f', child]]),
      children: new Map([['b', ['f']]]),
    });
    expect(get('.abyss-canvas-tray').hidden).toBe(true);
    expect(host.querySelector('.abyss-canvas-child')).toBeNull();
  });
  it('repaints the completed branch even when the join is still blocked', () => {
    const { host, render } = harness();
    render(branching());
    expect(host.querySelectorAll('.abyss-canvas-lines .is-blocked')).toHaveLength(2);
    expect(host.querySelectorAll('.abyss-canvas-lines .is-ready')).toHaveLength(3);
    render(branching('E', 'ab'));
    expect(host.querySelectorAll('.abyss-canvas-lines .is-blocked')).toHaveLength(1);
    expect(host.querySelectorAll('.abyss-canvas-lines .is-ready')).toHaveLength(4);
    render({ ...branching('E', 'abc'), blocked: new Set() });
    expect(host.querySelectorAll('.abyss-canvas-lines .is-ready')).toHaveLength(5);
  });
  it.each([false, true])(
    'keeps red and green arrowheads distinct on one side (shortcuts: %s)',
    (long) => {
      const { host, render } = harness();
      const model = branching('E', 'ac');
      const nodes = new Map(model.nodes);
      if (long) nodes.set('f', rootTaskNodeSnapshot(task({ title: 'f', source: { line: 5 } })));
      render({
        ...model,
        nodes,
        edges: long
          ? [...model.edges, ['d', 'e'], ['b', 'f'], ['f', 'e']]
          : [...model.edges, ['d', 'e']],
      });
      const tips = (state: string) =>
        [...host.querySelectorAll(`.abyss-canvas-lines .${state}`)].map((path) =>
          expectDefined(path.getAttribute('d')?.split(' M')[1]),
        );
      const blocked = tips('is-blocked');
      expect(blocked).toHaveLength(long ? 4 : 2);
      const ready = tips('is-ready');
      expect(ready).toHaveLength(4);
      for (const tip of ready) expect(blocked).not.toContain(tip);
    },
  );
  it('sorts existing siblings by priority and direction without changing depth, ties or camera', () => {
    const { render, get } = harness();
    const node = (key: string) => get(`[data-key="${key}"]`);
    const order = () =>
      ['b', 'c', 'd'].sort((a, b) => parseFloat(node(a).style.top) - parseFloat(node(b).style.top));
    render(branching());
    const camera = get('.abyss-canvas-plane').style.transform;
    expect(order()).toEqual(['b', 'c', 'd']);
    const left = ['a', 'b', 'c', 'd', 'e'].map((key) => node(key).style.left);
    render(branching('A'));
    expect(order()).toEqual(['d', 'b', 'c']);
    expect(['a', 'b', 'c', 'd', 'e'].map((key) => node(key).style.left)).toEqual(left);
    render(branching('A'), 'desc');
    expect(order()).toEqual(['b', 'c', 'd']);
    expect(get('.abyss-canvas-plane').style.transform).toBe(camera);
  });
  it('routes a shortcut around the intervening cards and retains it in overview', () => {
    const { host, render, get } = harness();
    const model = branching();
    render({ ...model, edges: [...model.edges, ['a', 'e']] });
    const shortcut = [...host.querySelectorAll('.abyss-canvas-hit')].find(
      (el) => el.getAttribute('d')?.includes('h12 q6') === true,
    );
    const path = expectDefined(shortcut?.getAttribute('d') ?? undefined);
    expect(path).toContain('V-');
    Object.defineProperty(get('.abyss-canvas-stage'), 'clientWidth', { value: 180 });
    get('[data-camera=fit]').click();
    expect(get('.abyss-canvas-overview-links.is-ready').getAttribute('d')).toContain(path);
    expect(get('.abyss-canvas-overview-links.is-blocked').getAttribute('d')).not.toContain(path);
    expect(get('.abyss-canvas-overview.is-blocked')).toBeDefined();
  });
  it('keeps insertion buttons distinct along multiple shortcuts from the same task', () => {
    const { host, render } = harness();
    const model = branching('E', 'cd');
    render({
      ...model,
      blocked: new Set(['b', 'e']),
      edges: [
        ['a', 'b'],
        ['b', 'c'],
        ['c', 'd'],
        ['d', 'e'],
        ['a', 'c'],
        ['a', 'd'],
        ['a', 'e'],
      ],
    });
    const buttons = [...host.querySelectorAll<HTMLElement>('.abyss-canvas-edge-add')];
    expect(buttons).toHaveLength(7);
    expect(new Set(buttons.map((b) => b.style.cssText)).size).toBe(7);
    const long = buttons.slice(-3);
    expect(new Set(long.map((b) => b.style.top)).size).toBe(2);
  });
  it('keeps shortcut insertions separate when many branches skip a column', () => {
    const { host, render } = harness();
    const nodes = new Map(
      Array.from(
        { length: 12 },
        (_, line) =>
          [
            String(line),
            rootTaskNodeSnapshot(task({ title: String(line), source: { line } })),
          ] as const,
      ),
    );
    const edges = [
      ['0', '1'] as const,
      ...[...nodes.keys()].slice(2).flatMap(
        (key) =>
          [
            ['0', key],
            ['1', key],
          ] as const,
      ),
    ];
    render({ ...branching(), nodes, edges });
    const controls = [...host.querySelectorAll<HTMLElement>('.abyss-canvas-edge-add')];
    expect(controls.length).toBeGreaterThan(12);
    expect(new Set(controls.map((b) => [b.style.left, b.style.top].join('/'))).size).toBe(
      controls.length,
    );
  });
  it('separates insertion targets for shortcuts into a common column', () => {
    const { host, render } = harness();
    for (const edges of [
      [
        ['a', 'b'],
        ['b', 'c'],
        ['c', 'd'],
        ['a', 'd'],
        ['b', 'd'],
      ],
      [
        ['a', 'b'],
        ['b', 'c'],
        ['b', 'd'],
        ['b', 'e'],
        ['a', 'c'],
        ['a', 'd'],
        ['a', 'e'],
      ],
    ] as const) {
      render({ ...branching(), edges });
      const buttons = [...host.querySelectorAll<HTMLElement>('.abyss-canvas-edge-add')];
      expect(buttons).toHaveLength(edges.length);
      const coords = buttons.map(
        (b) => [parseFloat(b.style.left), parseFloat(b.style.top)] as const,
      );
      coords.forEach(([x, y], i) => {
        for (const [u, v] of coords.slice(i + 1))
          expect(Math.hypot(x - u, y - v)).toBeGreaterThanOrEqual(26);
      });
    }
  });
  it('keeps visible links and their buttons mounted across a pan', async () => {
    const { stage, get, plane } = sizedCanvas();
    const initial = plane.style.transform;
    const button = get('.abyss-canvas-edge-add');
    const hit = get('.abyss-canvas-hit');
    stage.dispatchEvent(new WheelEvent('wheel', { deltaX: 70, bubbles: true, cancelable: true }));
    await vi.waitFor(() => {
      expect(plane.style.transform).not.toBe(initial);
    });
    expect(get('.abyss-canvas-edge-add')).toBe(button);
    expect(get('.abyss-canvas-hit')).toBe(hit);
  });
  it('keeps a fork insertion clear of the straight continuation in the next row', () => {
    const { host, render } = harness();
    render(branching());
    const plus = [...host.querySelectorAll<HTMLElement>('.abyss-canvas-edge-add')];
    const y = (index: number) => parseFloat(expectDefined(plus[index]).style.top);
    expect(Math.abs(y(2) - y(0) - 180)).toBeGreaterThan(26);
  });
  it('routes opposing dependencies in separate lanes after priority sorting', () => {
    const { host, render } = harness();
    const last = rootTaskNodeSnapshot(task({ title: 'f', source: { line: 5 }, priority: 'D' }));
    const show = (priority: 'A' | 'E') => {
      const model = branching(priority);
      render({
        ...model,
        nodes: new Map([...model.nodes, ['f', last] as const]),
        edges: [...model.edges, ['d', 'f']],
        blocked: new Set(['f']),
      });
      return [...host.querySelectorAll<HTMLElement>('.abyss-canvas-edge-add')].map(
        (button) => button.style.left,
      );
    };
    const original = show('E');
    const sorted = show('A');
    expect(original[3]).toBe(original[5]);
    expect(sorted[3]).not.toBe(sorted[5]);
    expect(host.querySelector('.abyss-canvas-bridge')).not.toBeNull();
  });
  it.each(['blocked-by', 'blocks'])(
    'resumes the %s picker for a linked Canvas draft',
    async (tab) => {
      const h = await inspectorHarness('- [ ] Current ⛔ blocker\n- [ ] Other 🆔 blocker');
      const preview = h.panel.beginCreation({
        filePath: 'tasks.md',
        metadata: { tags: [], priority: 'D', planning: {} },
        dependencies: h.index.dependencies(h.node('Current').target),
      });
      preview.input.value = 'Current';
      preview.onSubmit(() => {
        preview.remove();
        preview.onCreated();
      });
      expectDefined(
        h.el.querySelector<HTMLElement>(`[data-dependency-direction="${tab}"] .abyss-dep-add`),
      ).click();
      expect(h.el.querySelector(`[data-inspector-tab=${tab}]`)?.getAttribute('aria-selected')).toBe(
        'true',
      );
      expect(h.el.querySelector('.abyss-dep-search input')).not.toBeNull();
      expect(h.el.querySelector('.abyss-subtask-new-input')).toBeNull();
    },
  );
  it.each([
    ['comments', '.abyss-comment-input', '.abyss-comment-input'],
    ['subtasks', '.abyss-subtask-add-row', '.abyss-subtask-new-input'],
  ])(
    'reveals %s when resuming the requested action after creation',
    async (tab, selector, editor) => {
      const h = await inspectorHarness('- [ ] Current');
      expectDefined(h.el.querySelector<HTMLElement>(`[data-inspector-tab=${tab}]`)).click();
      const preview = h.panel.beginCreation({
        filePath: 'tasks.md',
        metadata: { tags: [], priority: 'D', planning: {} },
        dependencies: { blockedBy: [], blocks: [], activeBlockedByCount: 0, activeBlocksCount: 0 },
      });
      preview.input.value = 'Current';
      preview.onSubmit(() => {
        preview.remove();
        preview.onCreated();
      });
      expectDefined(h.el.querySelector<HTMLElement>(selector)).click();
      expect(h.el.querySelector(`[data-inspector-tab=${tab}]`)?.getAttribute('aria-selected')).toBe(
        'true',
      );
      const input = expectDefined(h.el.querySelector(editor));
      expect(input.closest('.is-inactive-pane, .is-collapsed, [hidden]')).toBeNull();
      expect(document.activeElement).toBe(input);
    },
  );

  it('uses the normal card, status marker and inspector title above dependency sections for drafts', async () => {
    const panel = await inspectorHarness('- [ ] Current');
    const before = await panel.read();
    const { get, commit, inspector } = harness(panel);
    inspector.scrollTop = 300;
    get('.abyss-canvas-edge-add').click();
    await vi.waitFor(() => {
      expect(inspector.querySelector('.abyss-right-title-edit')).not.toBeNull();
    });
    expect(panel.panel.captureDraftState()).toBeUndefined();
    const field = get('.abyss-right-header textarea.abyss-right-title-edit');
    expect(document.activeElement).toBe(field);
    expect(inspector.scrollTop).toBe(0);
    expect(inspector.firstElementChild).toBe(field.parentElement);
    expect(get('.abyss-canvas-draft').closest('.is-creating')).not.toBeNull();
    expect(inspector.querySelector('.abyss-canvas-editor')).toBeNull();
    expect(field.getAttribute('placeholder')).toBeNull();
    expect(get('.abyss-chips-row').textContent).toContain('#work');
    expect(get('.abyss-subtask-section')).toBeDefined();
    expect(inspector.textContent).toContain('Description');
    expect(inspector.textContent).toContain('Comments');
    expect(get('.abyss-right-header .abyss-status-marker')).toBeDefined();
    expect(get('.abyss-dep-section .abyss-dep-row .abyss-dep-title').textContent).toBe('A');
    expect(get('.abyss-canvas-draft .abyss-task-card-main-row .abyss-status-marker')).toBeDefined();
    expect(get('.abyss-canvas-draft .abyss-task-title').textContent).toBe('New task');
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(commit).not.toHaveBeenCalled();
    expect(await panel.read()).toBe(before);
    expect(get('.abyss-right-title-view').textContent).toContain('Current');
    expect(document.querySelector('.abyss-canvas.is-creating')).toBeNull();
  });
  it.each([true, false])(
    'hands a priority click to the saved task when visible is %s',
    async (visible) => {
      const panel = await inspectorHarness('- [ ] Current');
      const { get, create, commit, select, inspector, resolve } = harness(panel);
      const added = rootTaskNodeSnapshot(task({ title: 'D', source: { line: visible ? 3 : 21 } }));
      resolve.mockReturnValue(added);
      create.mockResolvedValue(added);
      commit.mockResolvedValue({ key: visible ? '3' : '21', target: added.target });
      const opened = vi.fn();
      select.mockImplementation(() => {
        get('.abyss-priority-chip').addEventListener('click', opened);
      });
      get('.abyss-canvas-edge-add').click();
      await vi.waitFor(() => {
        expect(inspector.querySelector('.abyss-right-title-edit')).not.toBeNull();
      });
      const field = expectDefined(
        inspector.querySelector<HTMLTextAreaElement>('.abyss-right-title-edit'),
      );
      get('.abyss-priority-chip').click();
      expect(create).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(field);
      field.value = 'D';
      vi.spyOn(field, 'blur').mockImplementation(() => {});
      get('.abyss-priority-chip').click();
      await vi.waitFor(() => {
        expect(select).toHaveBeenCalledOnce();
      });
      expect(create).toHaveBeenCalledOnce();
      expect(opened).toHaveBeenCalledOnce();
      expect(resolve).toHaveBeenCalledTimes(visible ? 0 : 1);
    },
  );
  it('clears task selection on empty canvas clicks, not on camera drags', () => {
    const { get, clear } = harness();
    const stage = get('.abyss-canvas-stage');
    const fire = (type: string, x: number) =>
      stage.dispatchEvent(
        new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: x, clientY: 75 }),
      );
    fire('pointerdown', 30);
    fire('pointermove', 72);
    fire('pointerup', 72);
    expect(clear).not.toHaveBeenCalled();
    clickBackground(stage);
    expect(clear).toHaveBeenCalledOnce();
  });
  it('clears the previous selection when a blank click dismisses an unnamed task', async () => {
    const panel = await inspectorHarness('- [ ] Current');
    const { get, clear, create, host, inspector } = harness(panel);
    get('.abyss-canvas-edge-add').click();
    await vi.waitFor(() => {
      expect(inspector.querySelector('.abyss-right-title-edit')).toBe(document.activeElement);
    });
    // A background Obsidian window can move focus without delivering blur.
    const stage = get('.abyss-canvas-stage');
    vi.spyOn(stage, 'focus').mockImplementation(() => {});
    clickBackground(stage);
    expect(clear).toHaveBeenCalledOnce();
    expect(host.querySelector('.abyss-canvas-draft')).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });
  it('shows a green input and a red output for a draft after a completed task', () => {
    const { render, get, host } = harness();
    render(branching());
    get('.abyss-canvas-edge-add').click();
    expect(host.querySelectorAll('.abyss-canvas-lines .is-ready')).toHaveLength(3);
    expect(host.querySelectorAll('.abyss-canvas-lines .is-blocked')).toHaveLength(3);
  });
  it('filters only unlinked cards, using active statuses for both the tray and selection', () => {
    const { surface, host, render, get } = harness();
    const model = branching('A', 'ab');
    const nodes = new Map(model.nodes);
    nodes.set('d', rootTaskNodeSnapshot(task({ title: 'd', status: 'cancelled' })));
    nodes.set('e', rootTaskNodeSnapshot(task({ title: 'e', status: 'in-progress' })));
    const mixed = { ...model, nodes, edges: [['a', 'c'] as const] };
    render(mixed);
    expect(get('.abyss-canvas-plane [data-key="a"]')).toBeDefined();
    expect(get('.abyss-canvas-bar').textContent).toContain('Unlinked tasks · 1');
    expect(get('.abyss-canvas-tray > [role=separator]').hidden).toBe(true);
    expect(get('.abyss-canvas-rail [data-key="e"]')).toBeDefined();
    expect(surface.rows.task('b')).toBeUndefined();
    expect(surface.rows.task('d')).toBeUndefined();
    render(mixed, 'asc', { unlinkedFilter: 'all' });
    expect(host.querySelectorAll('.abyss-canvas-rail .abyss-canvas-node')).toHaveLength(3);
    render({ ...mixed, edges: [...mixed.edges, ['c', 'e']] });
    expect(get('.abyss-canvas-tray').hidden).toBe(true);
    expect(host.querySelectorAll('.abyss-canvas-plane .abyss-canvas-node')).toHaveLength(3);
  });
  it('drags the tray between one and two rows without moving the graph or losing a column', () => {
    const { surface, get, render, resizeTray, commit } = harness();
    render({ ...branching(), edges: [['a', 'b']] });
    const plane = get('.abyss-canvas-plane'),
      start = plane.style.transform;
    const grip = get('.abyss-canvas-tray > [role=separator]');
    expect(grip.hidden).toBe(false);
    expect(grip.childElementCount).toBe(0);
    expect(get('.abyss-canvas-bar').childElementCount).toBe(1);
    const label = get('.abyss-canvas-bar button:first-child');
    expect(label.id).not.toBe('');
    expect(grip.getAttribute('aria-labelledby')).toBe(label.id);
    expect(grip.hasAttribute('aria-label')).toBe(false);
    const fire = (type: string, clientY: number) =>
      grip.dispatchEvent(
        new PointerEvent(type, { bubbles: true, clientY, button: 0, pointerId: 22 }),
      );
    fire('pointerdown', 400);
    fire('pointermove', 300);
    fire('pointerup', 300);
    expect(resizeTray).toHaveBeenCalledExactlyOnceWith(2);
    expect(grip.getAttribute('aria-valuetext')).toBe('2 rows');
    const cards = [
      ...get('.abyss-canvas-rail').querySelectorAll<HTMLElement>('.abyss-canvas-node'),
    ];
    expect(cards.map((b) => b.style.gridRow)).toEqual(['1', '2', '1']);
    expect(cards.map((b) => b.style.left)).toEqual(['0px', '0px', '250px']);
    const third = expectDefined(cards[2]?.dataset['key']);
    surface.revealSearchResult(third);
    expect(get('.abyss-canvas-strip').scrollLeft).toBe(250);
    fire('pointerdown', 300);
    fire('pointermove', 400);
    fire('pointercancel', 400);
    expect(resizeTray).toHaveBeenCalledTimes(1);
    expect(grip.getAttribute('aria-valuenow')).toBe('2');
    grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(resizeTray).toHaveBeenLastCalledWith(1);
    expect(plane.style.transform).toBe(start);
    expect(commit).not.toHaveBeenCalled();
  });
  it('keeps only the expand control in the tray header and restores cards on expand', () => {
    const refresh = vi.fn<() => void>();
    const { get, host, render } = harness(undefined, refresh);
    const model = branching();
    refresh.mockImplementation(() => {
      render({ ...model, edges: model.edges.filter(([, b]) => b !== 'd') });
    });
    refresh();
    const toggle = get('.abyss-canvas-bar button[aria-label="Unlinked tasks"]');
    expect(host.querySelector('.abyss-canvas-tray [aria-label="Add task"]')).toBeNull();
    toggle.click();
    expect(get('.abyss-canvas-tray > [role=separator]').hidden).toBe(true);
    expect(host.querySelector('.abyss-canvas-rail .abyss-canvas-node')).toBeNull();
    toggle.click();
    expect(get('.abyss-canvas-strip').hidden).toBe(false);
    expect(get('.abyss-canvas-rail .abyss-canvas-node').dataset['key']).toBe('d');
    expect(host.querySelector('.abyss-canvas-draft')).toBeNull();
  });
  it('mounts connection handles only on the graph as a retained card moves in and out', () => {
    const { get, graph } = harness();
    const card = get('.abyss-canvas-rail [data-key="3"]');
    expect(card.querySelector('[data-pin]')).toBeNull();
    graph(true);
    expect(get('.abyss-canvas-plane [data-key="3"]')).toBe(card);
    expect(get('[data-key="3"] .abyss-task-card').style.maxHeight).toBe('148px');
    expect(card.querySelectorAll('[data-pin]')).toHaveLength(2);
    graph();
    expect(get('.abyss-canvas-rail [data-key="3"]')).toBe(card);
    expect(get('[data-key="3"] .abyss-task-card').style.maxHeight).toBe('');
    expect(card.querySelector('.abyss-canvas-extra')).toBeNull();
  });
  it('retains the camera and existing card mount over an insertion', () => {
    const { get, graph, surface } = harness();
    const card = surface.element('1');
    expect(card).toBeDefined();
    expect(get('.abyss-canvas-tray').textContent).toContain('3');
    get('[data-camera=zoom]').click();
    const plane = get('.abyss-canvas-plane'),
      before = plane.style.transform;
    expect(before).not.toBe('');
    graph(true);
    expect(plane.style.transform).toBe(before);
    expect(surface.element('1')).toBe(card);
    expect(get('.abyss-canvas-plane').querySelectorAll('.abyss-canvas-node')).toHaveLength(4);
  });
  it('lays out a moved 49-card branch exactly like a fresh Canvas before the next gesture', async () => {
    const refresh = vi.fn<() => void>();
    const canvas = harness(undefined, refresh);
    const model = longBranches();
    const moved = {
      ...model,
      edges: model.edges.map(([a, b]) => [b === 'e' ? 'a' : a, b] as const),
    };
    const row = (view: ReturnType<typeof harness>, key: string) =>
      view.get(`[data-key="${key}"]`).style.top;
    canvas.render(model);
    refresh.mockImplementation(() => {
      canvas.render(moved);
    });
    canvas.commit.mockResolvedValue({ key: 'e' });
    const target = canvas.get('[data-key="a"]');
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 90));
    const camera = canvas.get('.abyss-canvas-plane').style.transform;
    shiftBranch(canvas.get('[data-key="e"] .abyss-task-card'), target);
    await vi.waitFor(() => {
      expect(refresh).toHaveBeenCalledOnce();
    });
    expect(canvas.commit).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'e', shift: true, site: { kind: 'after', key: 'a' } }),
    );
    const fresh = harness();
    fresh.render(moved);
    for (const key of ['a', 'b', 'c', 'd', 'e', 'f', 'tail0'])
      expect(row(canvas, key)).toBe(row(fresh, key));
    expect(canvas.get('.abyss-canvas-plane').style.transform).toBe(camera);
    expect(canvas.get('[data-key="a"]')).toBe(target);
  });
  it('rearranges local row moves without changing zoom, selection or dependencies', async () => {
    const { get, host, render, commit, save, select, clear } = harness();
    const model = longBranches();
    render(model);
    const a = get('[data-key="a"]'),
      b = get('[data-key="b"]');
    const before = [a.style.top, b.style.top];
    commit.mockResolvedValue({ key: 'b' });
    shiftBranch(get('[data-key="b"] .abyss-task-card'), get('.abyss-canvas-stage'), 140, 88);
    await vi.waitFor(() => {
      expect(parseFloat(b.style.top)).toBeLessThan(parseFloat(a.style.top));
    });
    const moved = b.style.top;
    render(model);
    expect(b.style.top).toBe(moved);
    get('[data-camera=zoom]').click();
    const plane = get('.abyss-canvas-plane'),
      camera = plane.style.transform;
    expect(host.querySelector('[data-camera=reset]')).toBeNull();
    get('[aria-label="Rearrange graph"]').click();
    expect([a.style.top, b.style.top]).toEqual(before);
    expect(plane.style.transform).toBe(camera);
    expect(commit).toHaveBeenCalledOnce();
    expect(select).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });
  it('keeps focus distinct from fit and releases events on destruction', () => {
    const { get, surface, host } = harness();
    get('[data-camera=fit]').click();
    const plane = get('.abyss-canvas-plane');
    const fit = plane.style.transform;
    get('[data-camera=focus]').click();
    expect(plane.style.transform).not.toBe(fit);
    expect(get('.abyss-canvas-node.is-focused').dataset['key']).toBe('1');
    surface.destroy();
    expect(host.children).toHaveLength(0);
  });
  it('applies the newest deferred model when closing a draft', () => {
    const { get, graph, host } = harness();
    get('.abyss-canvas-edge-add').click();
    graph();
    graph(true);
    expect(host.querySelector('.abyss-canvas-rail [data-key="3"]')).not.toBeNull();
    get('.abyss-canvas-draft input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(host.querySelector('.abyss-canvas-plane [data-key="3"]')).not.toBeNull();
    expect(host.querySelector('.abyss-canvas-draft')).toBeNull();
  });
  it('preserves the entered title on validation failure after an index refresh and retries once', async () => {
    const { get, create, commit, host, graph } = harness();
    const added = rootTaskNodeSnapshot(task({ title: 'Added' }));
    create.mockResolvedValueOnce(null).mockResolvedValueOnce(added);
    get('.abyss-canvas-edge-add').click();
    const field = expectDefined(host.querySelector<HTMLInputElement>('.abyss-canvas-draft input'));
    const confirm = () =>
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    field.value = 'Untitled';
    graph();
    expect(host.querySelectorAll('.abyss-canvas-edge-add')).toHaveLength(3);
    confirm();
    await vi.waitFor(() => {
      expect(field.disabled).toBe(false);
    });
    expect(field.isConnected).toBe(true);
    expect(field.value).toBe('Untitled');
    expect(commit).not.toHaveBeenCalled();
    field.value = 'Added';
    confirm();
    await vi.waitFor(() => {
      expect(field.isConnected).toBe(false);
    });
    expect(commit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ created: added, site: { kind: 'edge', a: '0', b: '1' } }),
    );
    expect(create).toHaveBeenCalledTimes(2);
  });
  it('does not attach a new task after the canvas has been closed', async () => {
    const { surface, get, create, commit, host } = harness();
    create.mockResolvedValue(rootTaskNodeSnapshot(task({ title: 'Added' })));
    get('.abyss-canvas-edge-add').click();
    const field = expectDefined(host.querySelector<HTMLInputElement>('.abyss-canvas-draft input'));
    field.value = 'Added';
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    surface.destroy();
    await Promise.resolve();
    await Promise.resolve();
    expect(create).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();
    expect(host.children).toHaveLength(0);
  });
  it('keeps the title input inside a narrow pane without panning to the draft', () => {
    const { get, host } = harness();
    const stage = get('.abyss-canvas-stage');
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this === stage) return new DOMRect(30, 60, 370, 320);
      if (this.classList.contains('abyss-canvas-draft')) return new DOMRect(360, 190, 242, 98);
      return new DOMRect();
    });
    const plane = get('.abyss-canvas-plane');
    const camera = plane.style.transform;
    get('.abyss-canvas-edge-add').click();
    const prompt = get('.abyss-canvas-prompt');
    expect(
      Number.parseFloat(prompt.style.left) + Number.parseFloat(prompt.style.width),
    ).toBeLessThanOrEqual(370);
    expect(document.activeElement).toBe(prompt.querySelector('input'));
    expect(plane.style.transform).toBe(camera);
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(host.querySelector('.abyss-canvas-prompt')).toBeNull();
  });
  it('keeps the mounted edge controls bounded at a large fan-out', () => {
    const { host, render } = sizedCanvas();
    const nodes = new Map(
      Array.from(
        { length: 1200 },
        (_, line) =>
          [
            String(line),
            rootTaskNodeSnapshot(task({ title: String(line), source: { line } })),
          ] as const,
      ),
    );
    const edges = [...nodes.keys()].slice(1).map((key) => ['0', key] as const);
    render({ ...branching(), nodes, edges });
    expect(host.querySelectorAll('.abyss-canvas-edge-add').length).toBeLessThan(14);
    expect(host.querySelectorAll('.abyss-canvas-hit').length).toBeGreaterThan(0);
  });
  it('skips a permanently rejected undo without losing older actions', async () => {
    const { get, commit, undo } = harness();
    const first = { add: [], remove: [] };
    const last = { add: [], remove: [] };
    for (const change of [first, last]) {
      commit.mockResolvedValueOnce({ key: '0', undo: change });
      get('[data-key="0"] .abyss-canvas-remove').click();
      await Promise.resolve();
      await Promise.resolve();
    }
    undo.mockResolvedValueOnce(null).mockResolvedValueOnce(undefined);
    for (let i = 0; i < 2; i++) {
      get('.abyss-canvas-stage').dispatchEvent(
        new KeyboardEvent('keydown', { code: 'KeyZ', ctrlKey: true, bubbles: true }),
      );
      await Promise.resolve();
      await Promise.resolve();
    }
    expect(undo.mock.calls[0]?.[0]).toBe(last);
    expect(undo.mock.calls[1]?.[0]).toBe(first);
  });
  it('fits a long graph into the pane without mounting thousands of miniature cards', () => {
    const { surface, get, host, clear } = harness();
    const stage = get('.abyss-canvas-stage');
    Object.defineProperties(stage, { clientWidth: { value: 850 }, clientHeight: { value: 570 } });
    const nodes = new Map(
      Array.from(
        { length: 2000 },
        (_, line) =>
          [
            String(line),
            rootTaskNodeSnapshot(task({ title: String(line), source: { line } })),
          ] as const,
      ),
    );
    const edges = Array.from({ length: 1999 }, (_, i) => [String(i), String(i + 1)] as const);
    surface.setModel(
      { nodes, edges, blocked: new Set(), issues: new Set(), children: new Map() },
      defaultTaskCanvasSettings(),
    );
    surface.update(
      indexedRows(
        [...nodes].map(([key, node]) => ({ kind: 'task' as const, key, taskKey: key, task: node })),
      ),
      {
        revision: 'large',
        preserveAnchor: true,
        estimate: () => 90,
        measurementRevision: () => '',
      },
    );
    get('[data-camera=fit]').click();
    const scale = Number(
      get('.abyss-canvas-plane').style.transform.split('scale(')[1]?.split(')')[0],
    );
    expect(scale * 2000 * 304).toBeLessThan(850);
    expect(host.querySelectorAll('.abyss-canvas-node')).toHaveLength(0);
    expect(get('.abyss-canvas-overview').getAttribute('d')).toContain('M607696 ');
    surface.search('1999');
    expect(get('.abyss-canvas-overview.is-match').getAttribute('d')).toContain('M607696 ');
    expect(host.querySelectorAll('.abyss-canvas-node')).toHaveLength(0);
    surface.search('');
    expect(host.querySelector('.abyss-canvas-overview.is-match')).toBeNull();
    clickBackground(stage);
    expect(clear).toHaveBeenCalledOnce();
    const stroke = Number(get('.abyss-canvas-overview').getAttribute('stroke-width'));
    expect((stroke + 148) * scale).toBeGreaterThanOrEqual(2);
    for (const type of ['pointerdown', 'pointerup']) {
      stage.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          button: 0,
          pointerId: 2,
          clientX: 425,
          clientY: 287,
        }),
      );
    }
    expect(get('.abyss-canvas-plane').style.transform).toContain('scale(1)');
    expect(surface.mountedKeys().some((key) => Math.abs(Number(key) - 1000) < 2)).toBe(true);
    expect(surface.reveal('1999')).toBeDefined();
    expect(surface.mountedKeys().length).toBeLessThan(10);
  });
  it('opens an inline insertion without a menu and cancels without writing', () => {
    const { get, commit, host } = harness();
    get('.abyss-canvas-edge-add').click();
    const field = get('.abyss-canvas-draft input');
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(host.querySelector('.abyss-canvas-draft')).toBeNull();
    expect(commit).not.toHaveBeenCalled();
  });
});
