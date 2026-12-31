import type { TFile } from 'obsidian';
import { DEFAULT_SETTINGS } from '../../src/settings/defaults';
import {
  sameTaskNodeRef,
  type TaskCommand,
  type TaskQueryApi,
  type TaskSearchApi,
  type TaskSearchHydratedHit,
  type TaskSearchState,
  type TaskSnapshot,
} from '../../src/tasks';
import {
  calendarEvidence,
  click,
  element,
  frames,
  plugin,
  scrollRange,
  taskBoardEvidence,
  waitFor,
} from './native-helpers.ts';
import { rapidScroll, verifyProject, verifyTask, type RecordScroll } from './native-scroll.ts';
import type { Host, NativeOptions } from './native-types.ts';
import { ANALYSIS, FIXTURE_FOLDER, type Sample } from './types.ts';
export { scenarioIds } from './types.ts';

export type Measure = (
  id: string,
  action: () => Promise<Sample['facts']>,
  prepare?: () => Promise<void>,
  checkpoints?: ReadonlyMap<string, number>,
) => Promise<void>;

export async function taskTextTyping(input: HTMLInputElement | HTMLTextAreaElement): Promise<void> {
  const original = input.value;
  const cancel = (): void => {
    input.value = original;
    for (let i = 0; i < 2; i++) {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    }
  };
  input.focus();
  try {
    for (const value of ['Check [', 'Check [[', 'Check [[P', 'Check [[Pro', 'Check [[Project']) {
      input.value = value;
      input.setSelectionRange(value.length, value.length);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      if (value.includes('[[')) {
        const query = value.split('[[')[1] ?? '';
        await waitFor(() => {
          const titles = [
            ...activeDocument.querySelectorAll('.abyss-link-suggest .abyss-suggest-title'),
          ];
          return (
            titles.length > 0 &&
            titles.every((title) => title.textContent.trim().length > 0) &&
            (query === '' ||
              titles.some((title) => {
                const highlighted = [...title.querySelectorAll('.suggestion-highlight')]
                  .map((part) => part.textContent)
                  .join('');
                return highlighted.toLowerCase() === query.toLowerCase();
              }))
          );
        }, 'updated wiki-link results');
      }
      await frames();
    }
  } finally {
    cancel();
    await frames();
  }
}
async function multilingualInput(host: Host, measure: Measure): Promise<void> {
  await measure('input.multilingual', () => {
    const { recognizer, recurrence, readReference } = plugin(host).taskInputServices;
    const reference = readReference();
    const samples = ['Call завтра at 12:00', 'Встреча tomorrow в 12:00'];
    for (const text of samples) {
      const points = recognizer.recognize({ text, reference, protectedRanges: [] });
      if (
        points.length !== 1 ||
        points[0]?.date === undefined ||
        String(points[0].time) !== '12:00'
      )
        throw new Error('Mixed-language date or time lost');
    }
    const repeats = recurrence?.extract({ text: 'Call каждый день at 12:00', protectedRanges: [] });
    if (repeats?.candidates[0]?.rule !== 'every day')
      throw new Error('Mixed-language recurrence lost');
    return Promise.resolve({ dates: samples.length, recurrences: repeats.candidates.length });
  });
}

export async function queryScenarios(
  host: Host,
  options: NativeOptions,
  measure: Measure,
): Promise<void> {
  const q = plugin(host).queries;
  await measure('query.roots', () => {
    const roots = q.list().length;
    if (roots !== options.expectedRoots)
      throw new Error(`Fixture roots: expected ${options.expectedRoots}, received ${roots}`);
    return Promise.resolve({ roots });
  });
  await measure('query.nodes', () => {
    const nodes = q.listNodes().length;
    if (nodes !== options.expectedNodes)
      throw new Error(`Fixture nodes: expected ${options.expectedNodes}, received ${nodes}`);
    return Promise.resolve({ nodes });
  });
  const first = q.list()[0];
  if (first === undefined) throw new Error('Dependency fixture missing');
  await measure('query.dependencies', () => {
    q.dependencies({ type: 'task', ref: first.ref });
    return Promise.resolve({ targets: 1 });
  });
  await measure('query.time', () => {
    const from = Date.parse(`${options.anchor}T00:00:00Z`) - 180 * 86400000;
    return Promise.resolve({ entries: q.entriesOverlapping(from, from + 365 * 86400000).length });
  });
  for (const [id, query, expected] of [
    ['query.project', { filePath: `${options.fixtureFolder}/projects/Project-000.md` }, 40],
    ['query.tag', { tag: '#profile/group0' }, 500],
    [
      'query.project-tag',
      { filePath: `${options.fixtureFolder}/projects/Project-000.md`, tag: '#profile/group0' },
      5,
    ],
  ] as const) {
    await measure(id, () => {
      const roots = q.list(query);
      if (roots.length !== expected || roots.some((root) => root.source.originalBlock.length === 0))
        throw new Error(`Incomplete filtered query: ${id}`);
      return Promise.resolve({ roots: roots.length });
    });
  }
  await measure('query.nodes-no-tag', () => {
    const nodes = q.listNodes({ tag: '#profile/no-such-tag' }).length;
    if (nodes !== 0) throw new Error('Unexpected nodes for an absent tag');
    return Promise.resolve({ nodes });
  });
  await multilingualInput(host, measure);
  await measure('search.cold', async () => {
    await plugin(host).search.prepare(new AbortController().signal);
    return { prepared: true };
  });
  for (const [id, query, matchScope] of [
    ['search.warm', 'database', 'node'],
    ['search.no-results', 'zzzznonexistentzzzz', 'node'],
    ['search.subtree', 'child', 'subtree'],
  ] as const) {
    await measure(id, async () => {
      const search = plugin(host).search;
      const signal = new AbortController().signal;
      const cursor = await search.open({ kind: 'nodes', query, matchScope }, signal);
      try {
        const batch = await search.read(cursor, 0, 40, signal);
        const rows = await search.resolveHits(batch.hits, signal);
        return { results: cursor.total, hydrated: rows.length };
      } finally {
        search.release(cursor);
      }
    });
  }
}

type SearchCursor = Awaited<ReturnType<TaskSearchApi['open']>>;
interface SearchEdits {
  readonly signal: AbortSignal;
  check(): void;
  generation(): number;
  matchingGeneration(cursor: SearchCursor, after: number): boolean;
  select(path: string, title: string): void;
  canonical(): Promise<TaskSnapshot>;
  publication(after: number): Promise<number>;
  start(): void;
  close(): void;
}

function observeSearchEdits(queries: TaskQueryApi, search: TaskSearchApi): SearchEdits {
  const controller = new AbortController();
  let latest: TaskSearchState | undefined;
  let invalid: Error | undefined;
  let wanted: { path: string; title: string } | undefined;
  let accepted: TaskSnapshot | undefined;
  let offQuery = (): void => {};
  let offSearch = (): void => {};
  const check = (): void => {
    if (invalid !== undefined) throw invalid;
    controller.signal.throwIfAborted();
  };
  const ready = (after: number): Extract<TaskSearchState, { phase: 'ready' }> | undefined => {
    check();
    return latest?.phase === 'ready' && latest.compatibility === false && latest.generation > after
      ? latest
      : undefined;
  };
  return {
    signal: controller.signal,
    check,
    generation: () => latest?.generation ?? -1,
    matchingGeneration: (cursor: SearchCursor, after: number) =>
      ready(after)?.generation === cursor.generation,
    select: (path: string, title: string) => {
      wanted = { path, title };
      accepted = undefined;
    },
    canonical: () =>
      waitFor(() => {
        check();
        return accepted;
      }, 'exact accepted search edit'),
    publication: async (after: number): Promise<number> => {
      await search.prepare(controller.signal);
      return (await waitFor(() => ready(after), 'Worker search publication')).generation;
    },
    start: () => {
      offQuery = queries.subscribe((event) => {
        if (event.type !== 'changed' || wanted === undefined || !event.files.includes(wanted.path))
          return;
        accepted = queries
          .list({ filePath: wanted.path })
          .find((task) => task.title === wanted?.title);
      });
      offSearch = search.subscribe((state) => {
        latest = state;
        if (
          (state.phase === 'ready' && state.compatibility !== false) ||
          ['recovering', 'failed', 'disposed'].includes(state.phase)
        ) {
          invalid ??= new Error(
            `Worker search workload invalidated: ${state.phase}${state.phase === 'ready' ? ' inline' : ''}`,
          );
          controller.abort(invalid);
        }
      });
    },
    close: () => {
      offQuery();
      offSearch();
      controller.abort();
    },
  };
}

interface SearchEditMatches {
  exactTitle: boolean;
  exactPath: boolean;
  currentTarget: boolean;
}
function searchEditMatches(
  row: TaskSearchHydratedHit | undefined,
  current: TaskSnapshot | undefined,
  path: string,
  title: string,
): SearchEditMatches {
  const missing = { exactTitle: false, exactPath: false, currentTarget: false };
  if (row === undefined || current === undefined || row.task.path.length !== 0) return missing;
  const ref = row.task.node.ref;
  if (!('filePath' in ref)) return missing;
  const target = { type: 'task' as const, ref: current.ref };
  const exactTitle = row.task.node.title === title && row.task.root.title === title;
  const exactPath = row.task.root.ref.filePath === path && ref.filePath === path;
  const currentTarget = [
    row.task.target,
    { type: 'task' as const, ref: row.task.root.ref },
    { type: 'task' as const, ref },
  ].every((candidate) => sameTaskNodeRef(candidate, target));
  return { exactTitle, exactPath, currentTarget };
}

function validateSearchEditBatch(
  cursor: SearchCursor,
  batch: Awaited<ReturnType<TaskSearchApi['read']>>,
): void {
  if (
    batch.cursor.id !== cursor.id ||
    batch.cursor.generation !== cursor.generation ||
    batch.offset !== 0 ||
    !batch.done ||
    batch.hits.length !== 1
  )
    throw new Error('Search edit incomplete or stale batch');
}

interface SearchEditWorkload {
  host: Host;
  options: NativeOptions;
  observed: SearchEdits;
  primingGeneration: number;
  path: string;
  title: string;
}

async function readSearchEdit(workload: SearchEditWorkload): Promise<Sample['facts']> {
  const { host, options, observed, primingGeneration, path, title } = workload;
  const { queries, search } = plugin(host);
  const cursor = await search.open(
    { kind: 'nodes', query: 'abysssearchlatency', matchScope: 'node' },
    observed.signal,
  );
  try {
    if (!observed.matchingGeneration(cursor, primingGeneration))
      throw new Error('Search cursor publication generation mismatch');
    if (cursor.total !== 1)
      throw new Error(`Search edit expected one result, received ${cursor.total}`);
    const batch = await search.read(cursor, 0, 1, observed.signal);
    validateSearchEditBatch(cursor, batch);
    const rows = await search.resolveHits(batch.hits, observed.signal);
    const current = queries.list({ filePath: path }).find((task) => task.title === title);
    const matches = searchEditMatches(rows[0], current, path, title);
    const matchingGeneration = observed.matchingGeneration(cursor, primingGeneration);
    if (
      rows.length !== 1 ||
      !matches.exactTitle ||
      !matches.exactPath ||
      !matches.currentTarget ||
      !matchingGeneration
    )
      throw new Error('Search edit hydration is not the exact current inbox task/publication');
    const roots = queries.list().length;
    const nodes = queries.listNodes().length;
    if (roots !== options.expectedRoots + 1 || nodes !== options.expectedNodes + 1)
      throw new Error(`Search edit population mismatch: ${roots} roots, ${nodes} nodes`);
    return {
      primingEdits: 1,
      edits: 1,
      roots,
      nodes,
      results: cursor.total,
      hydrated: rows.length,
      ...matches,
      matchingGeneration,
      backend: 'worker',
    };
  } finally {
    search.release(cursor);
    observed.check();
  }
}

/** Public publication and current hydrated data define this end-to-end endpoint. */
export async function searchEditScenario(
  host: Host,
  options: NativeOptions,
  measure: Measure,
): Promise<void> {
  const { queries, search } = plugin(host);
  const project = host.vault.getFileByPath(`${options.fixtureFolder}/projects/Project-000.md`);
  const inbox = host.vault.getFileByPath(`${options.fixtureFolder}/inbox.md`);
  if (project === null || inbox === null) throw new Error('Search edit fixture missing');
  const projectSource = await host.vault.read(project);
  const inboxSource = await host.vault.read(inbox);
  const originalTitle = 'Profile task 0 database';
  const primedTitle = `${originalTitle} abysssearchprime`;
  const measuredTitle = 'abysssearchlatency sandbox';
  const original = queries
    .list({ filePath: project.path })
    .find((task) => task.dependencyId === 'profile-0' && task.title === originalTitle);
  if (original === undefined || projectSource.split(originalTitle).length !== 2)
    throw new Error('Search priming root missing or ambiguous');
  const observed = observeSearchEdits(queries, search);
  let primingGeneration = -1;
  try {
    observed.start();
    await measure(
      'search.edit-to-query',
      async () => {
        observed.check();
        observed.select(inbox.path, measuredTitle);
        await host.vault.modify(inbox, `${inboxSource}\n- [ ] ${measuredTitle}\n`);
        await observed.canonical();
        await observed.publication(primingGeneration);
        return readSearchEdit({
          host,
          options,
          observed,
          primingGeneration,
          path: inbox.path,
          title: measuredTitle,
        });
      },
      async () => {
        observed.check();
        const before = observed.generation();
        observed.select(project.path, primedTitle);
        await host.vault.modify(project, projectSource.replace(originalTitle, primedTitle));
        const primed = await observed.canonical();
        if (
          primed.ref.line !== original.ref.line ||
          primed.dependencyId !== original.dependencyId ||
          primed.ref.revision === original.ref.revision
        )
          throw new Error('Search priming task identity mismatch');
        primingGeneration = await observed.publication(before);
      },
    );
    observed.check();
  } finally {
    observed.close();
  }
}

async function searchReady(expected?: number): Promise<void> {
  await waitFor(() => {
    const node = activeDocument.querySelector<HTMLElement>('[data-search-phase="complete"]');
    return (
      node !== null &&
      (expected === undefined || Number(node.dataset['searchLogicalResults']) === expected)
    );
  }, 'applied search render receipt');
  await frames();
}

export async function panelScenarios(host: Host, measure: Measure): Promise<void> {
  await measure('panel.first-open', async () => {
    if (!host.commands.executeCommandById('abyss-tasks:open-panel'))
      throw new Error('Open panel command missing');
    await waitFor(() => activeDocument.querySelector('.abyss-rail-btn'), 'panel rail');
    await frames();
    return { panels: host.workspace.getLeavesOfType('task-calendar-panel').length };
  });
  await click('.abyss-rail-btn[aria-label="Search"]');
  await searchReady();
  await measure('ui.search', async () => {
    const input = element<HTMLInputElement>('input.abyss-search-global');
    input.value = 'database';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await searchReady(2000);
    const total = Number(element('[data-search-logical-results]').dataset['searchLogicalResults']);
    if (total <= 0) throw new Error('Expected nonempty database results');
    return { results: total };
  });
  await measure('ui.scroll', async () => {
    const scroller = [...element('.abyss-center').querySelectorAll<HTMLElement>('*')].find(
      (node) =>
        node.scrollHeight > node.clientHeight + 100 &&
        ['auto', 'scroll'].includes(getComputedStyle(node).overflowY),
    );
    if (scroller === undefined) throw new Error('Search scroll surface missing');
    for (const fraction of [0.5, 1, 0]) {
      await scrollRange(scroller, fraction);
    }
    return { scrolls: 3 };
  });
  await measure('ui.inspector', async () => {
    element('.abyss-center .abyss-task-card').click();
    await waitFor(
      () => activeDocument.querySelector('.abyss-right .abyss-right-title-view'),
      'task inspector',
    );
    await frames();
    return { opened: true };
  });
  await measure('ui.inspector.link-input', async () => {
    await click('.abyss-right .abyss-right-title-view');
    await taskTextTyping(element<HTMLTextAreaElement>('.abyss-right-title-edit'));
    return { inputs: 5 };
  });
}

export async function calendarScenarios(measure: Measure): Promise<void> {
  for (const [id, label] of [
    ['day', 'Day'],
    ['week', 'Week'],
    ['month', 'Month'],
  ] as const) {
    await measure(`ui.calendar.${id}`, async () => {
      if (id === 'day') await click('.abyss-rail-btn[aria-label="Calendar"]');
      const button = [...activeDocument.querySelectorAll<HTMLElement>('.abyss-cal-view-btn')].find(
        (b) => b.textContent === label,
      );
      if (button === undefined) throw new Error(`Missing calendar view ${label}`);
      button.click();
      await waitFor(
        () =>
          [...activeDocument.querySelectorAll('.abyss-cal-view-btn.is-active')].some(
            (b) => b.textContent === label,
          ),
        `calendar ${id}`,
      );
      await frames();
      const evidence = calendarEvidence(element('.abyss-cal-body'), 1);
      const expectedDays = { day: 1, week: 7, month: 42 }[id];
      if (
        evidence.dates.length !== expectedDays ||
        evidence.dates.some(
          (date, index) =>
            index > 0 &&
            Date.parse(`${date}T12:00:00Z`) -
              Date.parse(`${evidence.dates[index - 1]}T12:00:00Z`) !==
              86400000,
        )
      )
        throw new Error(`Incomplete calendar ${id} range`);
      return { view: id, visibleDates: evidence.dates.join(',') };
    });
  }
}

export async function prepareProfileTasks(): Promise<void> {
  await click('.abyss-rail-btn[aria-label="Tasks"]');
  const group = [...activeDocument.querySelectorAll<HTMLElement>('.abyss-tag-group-header')].find(
    (node) => node.querySelector('.abyss-left-label')?.textContent.toLowerCase() === 'profile',
  );
  if (group === undefined) throw new Error('Profile task group missing');
  group.click();
  await click('.abyss-task-collection-switcher [aria-label="List view"]');
  // An unsearched List uses the ordinary collection path, without a Search receipt.
  await waitFor(
    () => activeDocument.querySelector('.abyss-center .abyss-task-card'),
    'task list preparation',
  );
  await frames();
}

async function scrollBeforeMenu(list: HTMLElement): Promise<HTMLElement[]> {
  const step = Math.max(180, Math.round(list.clientHeight * 0.6));
  for (let i = 0; i < 7; i++) {
    const top = list.scrollTop;
    list.scrollTop += step;
    await frames();
    if (list.scrollTop <= top) throw new Error('Task list did not advance before selection');
  }
  const viewport = list.getBoundingClientRect();
  const cards = [...list.querySelectorAll<HTMLElement>('.abyss-task-card')];
  const index = cards.findIndex((card) => {
    const bounds = card.getBoundingClientRect();
    return bounds.top >= viewport.top && bounds.top < viewport.bottom && bounds.height > 0;
  });
  if (index < 0) throw new Error('Missing visible card for scrolled menu');
  return cards.slice(index, index + 5);
}

async function taskListBulkMenu(
  measure: Measure,
  scenario: 'ui.tasks.list-bulk-menu' | 'ui.tasks.list-scrolled-bulk-menu',
): Promise<void> {
  const scrolled = scenario === 'ui.tasks.list-scrolled-bulk-menu';
  const list = element('.abyss-center .abyss-task-list-surface');
  const cards = scrolled
    ? await scrollBeforeMenu(list)
    : [...list.querySelectorAll<HTMLElement>('.abyss-task-card')].slice(0, 5);
  const first = cards[0];
  if (first === undefined || cards.length !== 5 || activeDocument.querySelector('.menu') !== null)
    throw new Error('Expected five tasks and no open menu');
  const escape = (target: Element): void => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
  };
  try {
    for (const card of cards)
      card.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }));
    if (!cards.every((card) => card.hasClass('abyss-multi-selected')))
      throw new Error('Task selection missing');
    await measure(scenario, async () => {
      if (!scrolled) {
        // Trigger the same reserve as the delayed warmup without racing its 350 ms timer.
        // Queue the menu behind the first frame of work. Synthetic wheel input does not scroll.
        list.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 1 }));
        await new Promise<void>((resolve) => {
          window.requestAnimationFrame(() => {
            resolve();
          });
        });
      }
      const bounds = first.getBoundingClientRect();
      first.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          view: window,
          button: 2,
          clientX: bounds.left + 12,
          clientY: bounds.top + 12,
        }),
      );
      await frames();
      const menu = element('.menu');
      if (
        menu.clientHeight === 0 ||
        menu.querySelector('.menu-item')?.textContent.trim() !== '5 tasks selected' ||
        !menu.contains(activeDocument.activeElement)
      )
        throw new Error('Five-task context menu did not open with focus');
      return { selected: cards.length, menuFocused: true };
    });
  } finally {
    const focused = activeDocument.querySelector('.menu .menu-item:focus');
    if (focused !== null) escape(focused);
    await frames();
    escape(first);
    await frames();
  }
  if (activeDocument.querySelector('.menu, .abyss-multi-selected') !== null)
    throw new Error('Task menu or selection still active');
}

function uncoveredTaskListHeight(scroller: HTMLElement, top: number, bottom: number): number {
  let cursor = top;
  let covered = 0;
  for (const row of scroller.querySelectorAll(':scope > .abyss-virtual-row-frame')) {
    const rect = row.getBoundingClientRect();
    const start = Math.max(cursor, rect.top);
    const end = Math.min(bottom, rect.bottom);
    if (end <= start) continue;
    const label = row.querySelector('.abyss-task-title, .abyss-group-header');
    if (
      label === null ||
      label.textContent.trim() === '' ||
      label.getBoundingClientRect().height === 0
    )
      continue;
    covered += end - start;
    cursor = end;
  }
  return bottom - top - covered;
}

/** Inspect the exposed strip immediately after each input, before the next paint opportunity. */
async function scrollTaskList(): Promise<number[]> {
  const scroller = element('.abyss-center .abyss-virtual-row-frame').parentElement;
  if (
    scroller === null ||
    scroller.clientHeight <= 0 ||
    scroller.clientWidth <= 0 ||
    scroller.scrollHeight - scroller.clientHeight < 4000
  )
    throw new Error('Populated task list missing');
  const top = scroller.getBoundingClientRect().top + scroller.clientTop;
  const bottom = top + scroller.clientHeight;
  const padding = Number.parseFloat(getComputedStyle(scroller).paddingTop);
  const uncovered: number[] = [];
  for (const direction of [1, -1]) {
    for (let step = 0; step < 12; step++) {
      await new Promise<void>((resolve) =>
        window.requestAnimationFrame(() => {
          resolve();
        }),
      );
      const previous = scroller.scrollTop;
      scroller.scrollTop += direction * 280;
      if ((scroller.scrollTop - previous) * direction <= 0)
        throw new Error('Task list did not advance in the requested direction');
      const contentTop = top + Math.max(0, padding - scroller.scrollTop);
      uncovered.push(uncoveredTaskListHeight(scroller, contentTop, bottom));
    }
  }
  await frames();
  if (scroller.querySelector('.abyss-task-card') === null)
    throw new Error('Task list did not mount cards after the scroll');
  return uncovered;
}

async function prepareScrolledCard(): Promise<HTMLElement> {
  const list = element('.abyss-center .abyss-task-list-surface');
  for (const top of [650, 1450, 2350, 3350, 4350, 5350, 4350, 3350, 2350, 1450, 650, 0]) {
    list.scrollTop = top;
    await new Promise<void>((resolve) => {
      window.requestAnimationFrame(() => {
        resolve();
      });
    });
  }
  const viewport = list.getBoundingClientRect();
  const card = [...list.querySelectorAll<HTMLElement>('.abyss-task-card')].find((row) => {
    const bounds = row.getBoundingClientRect();
    return bounds.top >= viewport.top && bounds.bottom <= viewport.bottom;
  });
  if (card === undefined) throw new Error('Visible task missing after rapid scroll');
  return card;
}

async function groupOptions(measure: Measure): Promise<void> {
  await measure('ui.tasks.group-options', async () => {
    element('.abyss-center .abyss-view-state-btn').click();
    const menu = element('.abyss-center .abyss-view-state-popover');
    const header = element('.abyss-center .abyss-view-state-row-main');
    header.click();
    await frames();
    const labels = [...menu.querySelectorAll('.abyss-view-state-option-label')];
    const tag = labels.find((label) => label.textContent.trim() === 'Tag');
    if (
      header.getAttribute('aria-expanded') !== 'true' ||
      tag === undefined ||
      tag.getClientRects().length === 0
    )
      throw new Error('Tag grouping option missing');
    return { expanded: true, tag: true };
  });
  element('.abyss-center .abyss-view-state-btn').click();
  await frames();
}

export async function taskBoardScenarios(
  host: Host,
  measure: Measure,
  recordScroll: (uncovered: number[]) => void,
  record: RecordScroll,
): Promise<void> {
  const expected = new Map(
    DEFAULT_SETTINGS.taskStatuses.map((status) => [`status:${status.id}`, 0]),
  );
  const keys = new Map(
    DEFAULT_SETTINGS.taskStatuses.map((status) => [status.symbol, `status:${status.id}`]),
  );
  for (const task of plugin(host).queries.listNodes()) {
    const key = keys.get(task.node.statusSymbol);
    if (key === undefined) throw new Error('Task board fixture contains an unknown status');
    expected.set(key, (expected.get(key) ?? 0) + 1);
  }
  await prepareProfileTasks();
  await groupOptions(measure);
  await taskListBulkMenu(measure, 'ui.tasks.list-bulk-menu');
  await click('.abyss-rail-btn[aria-label="Calendar"]');
  await prepareProfileTasks();
  let uncovered: number[] = [];
  await measure('ui.tasks.list-scroll', async () => {
    uncovered = await scrollTaskList();
    return { steps: uncovered.length };
  });
  recordScroll(uncovered);
  await taskListBulkMenu(measure, 'ui.tasks.list-scrolled-bulk-menu');
  let target: HTMLElement | undefined;
  await measure(
    'ui.tasks.list-scroll-inspector',
    async () => {
      const title = target?.querySelector('.abyss-task-title')?.textContent.trim();
      const rowKey = target?.dataset['rowKey'];
      if (
        target?.isConnected !== true ||
        title === undefined ||
        title === '' ||
        rowKey === undefined ||
        rowKey === ''
      )
        throw new Error('Scrolled task unavailable');
      target.focus({ preventScroll: true });
      target.click();
      await waitFor(() => {
        const inspector = activeDocument.querySelector<HTMLElement>('.abyss-right-title-view');
        return (
          inspector !== null && inspector.clientHeight > 0 && inspector.textContent.trim() === title
        );
      }, 'clicked task visible in inspector');
      await frames();
      return { openedClickedTask: true, rowKey };
    },
    async () => {
      target = await prepareScrolledCard();
    },
  );
  await dependencyScroll(host, measure, record);
  await measure('ui.tasks.kanban', async () => {
    await click('.abyss-task-collection-switcher [aria-label="Kanban view"]');
    await searchReady();
    const { tasks, columns } = taskBoardEvidence(element('.abyss-task-kanban'), expected);
    return { tasks, columns };
  });
  await measure('ui.tasks.kanban-scroll', async () => {
    const board = element('.abyss-task-kanban');
    const scroller = [
      ...board.querySelectorAll<HTMLElement>('.abyss-task-kanban-column-body'),
    ].find((node) => node.scrollHeight > node.clientHeight + 100 && node.clientHeight > 0);
    if (scroller === undefined) throw new Error('Populated task board scroll column missing');
    for (const fraction of [0.5, 1, 0]) await scrollRange(scroller, fraction);
    const { tasks, columns } = taskBoardEvidence(board, expected);
    return { tasks, columns, scrolls: 3 };
  });
  await rapidScroll('tasks.kanban', measure, record, verifyTask);
}

async function dependencyScroll(host: Host, measure: Measure, record: RecordScroll): Promise<void> {
  const queries = plugin(host).queries;
  const title = element('.abyss-right-title-view').textContent.trim();
  const source = queries.list().find((task) => task.title === title);
  if (source === undefined) throw new Error('Selected fixture dependency owner missing');
  const file = host.vault.getFileByPath(source.ref.filePath);
  if (file?.path.startsWith(`${FIXTURE_FOLDER}/`) !== true)
    throw new Error('Dependency owner outside fixture');
  const original = await host.vault.read(file);
  try {
    await measure('ui.inspector.dependencies', async () => {
      if (activeDocument.querySelector('.abyss-inspector-tabs') === null)
        await click('.abyss-dep-badge-body');
      else {
        element<HTMLElement>('[data-inspector-tab="blocked-by"]').click();
        await click('.abyss-inspector-tools .abyss-dep-add');
      }
      const input = element<HTMLInputElement>('.abyss-dep-search input');
      for (const query of ['Profile', 'database']) {
        input.value = query;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      await waitFor(() => {
        const titles = [...activeDocument.querySelectorAll('.abyss-dep-search-title')];
        return titles.length > 0 && titles.every((label) => label.textContent.includes('database'));
      }, 'hydrated replacement dependency query');
      return { query: 'database' };
    });
    await rapidScroll('inspector.dependencies', measure, record, async (_key, name) => {
      const blocker = queries.list().find((task) => task.title === name);
      if (blocker === undefined) throw new Error('Selected blocker missing from fixture');
      const id = /^Profile task (\d+) database$/u.exec(name)?.[1];
      if (id === undefined) throw new Error(`Unexpected blocker title: ${name}`);
      await waitFor(() => {
        const current = queries
          .list({ filePath: file.path })
          .find((task) => task.ref.line === source.ref.line);
        return (
          current !== undefined &&
          queries
            .dependencies({ type: 'task', ref: current.ref })
            .blockedBy.some(
              (relation) =>
                relation.type === 'resolved' &&
                relation.dependencyId === `profile-${id}` &&
                relation.task.root.ref.filePath === blocker.ref.filePath &&
                relation.task.root.ref.line === blocker.ref.line,
            ) &&
          [...activeDocument.querySelectorAll('.abyss-dep-title')].some(
            (label) => label.textContent === name,
          )
        );
      }, `persisted dependency for ${name}`);
    });
  } finally {
    if ((await host.vault.read(file)) !== original) {
      await host.vault.modify(file, original);
      await waitFor(
        () =>
          queries
            .list({ filePath: file.path })
            .some((task) => task.source.originalBlock === source.source.originalBlock),
        'restored fixture dependency',
      );
    }
  }
}

function timelineReady(scroller: HTMLElement, rowSelector: string): boolean {
  const rows = [...scroller.querySelectorAll<HTMLElement>(rowSelector)];
  if (rows.length > 80) throw new Error('Timeline row mounts are not bounded');
  const rect = scroller.getBoundingClientRect();
  const dates = [
    ...scroller.querySelectorAll<HTMLElement>('.abyss-project-timeline-axis [data-start-day]'),
  ];
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    scroller.clientWidth > 0 &&
    scroller.clientHeight > 0 &&
    rows.length > 0 &&
    rows.every(
      (row) =>
        !row.inert &&
        row.getAttribute('aria-busy') !== 'true' &&
        row.querySelector('[inert], [aria-busy="true"]') === null &&
        row.textContent.trim() !== '' &&
        (!row.matches('.abyss-task-timeline-row') ||
          (row.querySelector('.abyss-task-card')?.textContent.trim() ?? '') !== ''),
    ) &&
    dates.length > 0 &&
    dates.every((cell) => cell.textContent.trim() !== '')
  );
}

function timelineOrdinal(day: string): number {
  const ordinal = Date.parse(`${day}T00:00:00Z`) / 86400000;
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(day) || !Number.isInteger(ordinal))
    throw new Error('Timeline axis date is invalid');
  return ordinal;
}

function timelinePercent(value: string): number {
  const percent = Number.parseFloat(value);
  if (!value.endsWith('%') || !Number.isFinite(percent))
    throw new Error('Timeline axis percentage is invalid');
  return percent;
}

function timelineAxisWindow(cell: HTMLElement): { start: number; days: number } {
  const first = timelineOrdinal(cell.dataset['startDay'] ?? '');
  const last = timelineOrdinal(cell.dataset['endDay'] ?? '');
  const width = timelinePercent(cell.style.width);
  const left = timelinePercent(cell.style.left);
  if (last < first || width <= 0) throw new Error('Timeline axis interval is invalid');
  const days = Math.round((last - first + 1) / (width / 100));
  if (days < 1) throw new Error('Timeline axis window is invalid');
  return { start: first - Math.round((left / 100) * days), days };
}

function timelineGeometry(scroller: HTMLElement): {
  windowStart: number;
  dayWidth: number;
  trackStart: number;
  summaryEdge: number;
} {
  const cell = scroller.querySelector<HTMLElement>(
    '.abyss-project-timeline-axis-cells [data-start-day][data-end-day]',
  );
  const track = scroller.querySelector<HTMLElement>('.abyss-project-timeline-axis-dates');
  const summary = scroller.querySelector<HTMLElement>('.abyss-project-timeline-axis-summary');
  if (cell === null || track === null || summary === null)
    throw new Error('Timeline axis geometry missing');
  const window = timelineAxisWindow(cell);
  const trackBounds = track.getBoundingClientRect();
  if (trackBounds.width <= 0) throw new Error('Timeline date track width is invalid');
  const origin = scroller.getBoundingClientRect().left + scroller.clientLeft;
  return {
    windowStart: window.start,
    dayWidth: trackBounds.width / window.days,
    trackStart: trackBounds.left - origin + scroller.scrollLeft,
    summaryEdge: summary.getBoundingClientRect().right - origin,
  };
}

function timelineLogicalLeft(scroller: HTMLElement): { ordinal: number; dayWidth: number } {
  const geometry = timelineGeometry(scroller);
  return {
    ordinal:
      geometry.windowStart +
      (scroller.scrollLeft + geometry.summaryEdge - geometry.trackStart) / geometry.dayWidth,
    dayWidth: geometry.dayWidth,
  };
}

async function moveTimeline(
  scroller: HTMLElement,
  rowSelector: string,
  targetDay: string,
  requireMovement: boolean,
): Promise<void> {
  await waitFor(() => timelineReady(scroller, rowSelector), 'ready Timeline rows and dates');
  const maximum = scroller.scrollWidth - scroller.clientWidth;
  if (maximum <= 0) throw new Error('Timeline has no horizontal range');
  const geometry = timelineGeometry(scroller);
  const target = timelineOrdinal(targetDay);
  const previous = scroller.scrollLeft;
  const requested =
    geometry.trackStart -
    geometry.summaryEdge +
    (target - geometry.windowStart) * geometry.dayWidth;
  if (requested < -1 || requested > maximum + 1)
    throw new Error(`Timeline cannot expose logical target ${targetDay}`);
  if (requireMovement && Math.abs(requested - previous) < 0.5)
    throw new Error('Timeline logical target did not change');
  scroller.scrollLeft = requested;
  await frames();
  if (requireMovement && Math.abs(scroller.scrollLeft - previous) < 0.5)
    throw new Error('Timeline native offset did not change');
  await waitFor(() => {
    if (!timelineReady(scroller, rowSelector)) return false;
    const current = timelineLogicalLeft(scroller);
    return Math.abs(current.ordinal - target) * current.dayWidth <= 1;
  }, 'timeline logical target and ready rows');
}

function timelineWorkload(): { startDay: string; targetDays: string[] } {
  const year = new Date().getFullYear();
  return {
    startDay: `${year}-01-01`,
    targetDays: [`${year}-01-08`, `${year}-01-29`, `${year}-01-15`],
  };
}

async function prepareTimelineScroll(
  scroller: HTMLElement,
  rowSelector: string,
  startDay: string,
): Promise<void> {
  const month = [
    ...scroller.querySelectorAll<HTMLButtonElement>(
      '.abyss-project-timeline-scale-control .abyss-cal-view-btn',
    ),
  ].find((button) => button.textContent === 'Month');
  const today = scroller.querySelector<HTMLButtonElement>('.abyss-cal-nav-today');
  if (month === undefined) throw new Error('Timeline navigation controls missing');
  month.click();
  await frames();
  await waitFor(() => month.getAttribute('aria-pressed') === 'true', 'Timeline Month scale');
  (today ?? month).click();
  await frames();
  await moveTimeline(scroller, rowSelector, startDay, false);
}

async function timelineScrolls(
  scroller: HTMLElement,
  rowSelector: string,
  workload: ReturnType<typeof timelineWorkload>,
): Promise<Sample['facts']> {
  const initial = timelineLogicalLeft(scroller);
  if (Math.abs(initial.ordinal - timelineOrdinal(workload.startDay)) * initial.dayWidth > 1)
    throw new Error('Timeline starting logical date changed');
  for (const day of workload.targetDays) {
    await moveTimeline(scroller, rowSelector, day, true);
  }
  return {
    scrolls: 3,
    view: 'timeline',
    scale: 'month',
    startDay: workload.startDay,
    targetDays: workload.targetDays.join(','),
  };
}

export async function taskTimelineScenarios(
  host: Host,
  measure: Measure,
  record: RecordScroll,
): Promise<void> {
  const tasks = plugin(host).queries.listNodes().length;
  if (tasks === 0) throw new Error('Profile task Timeline population missing');
  await prepareProfileTasks();
  await measure('ui.tasks.timeline', async () => {
    await click('.abyss-task-collection-switcher [aria-label="Timeline view"]');
    await searchReady(tasks);
    await waitFor(() => {
      const scroller = activeDocument.querySelector<HTMLElement>(
        '.abyss-center .abyss-task-timeline',
      );
      return scroller !== null && timelineReady(scroller, '.abyss-task-timeline-row');
    }, 'ready task Timeline rows and dates');
    return { tasks, view: 'timeline' };
  });
  const scroller = element('.abyss-center .abyss-task-timeline');
  const workload = timelineWorkload();
  await measure(
    'ui.tasks.timeline-scroll',
    async () => {
      const facts = await timelineScrolls(scroller, '.abyss-task-timeline-row', workload);
      await searchReady(tasks);
      return { tasks, ...facts };
    },
    () => prepareTimelineScroll(scroller, '.abyss-task-timeline-row', workload.startDay),
  );
  await rapidScroll('tasks.timeline', measure, record, verifyTask);
}

export async function projectScenarios(measure: Measure, record: RecordScroll): Promise<void> {
  for (const [id, label, selector] of [
    ['table', 'Table view', '.abyss-project-table-row'],
    ['kanban', 'Kanban view', '.abyss-project-kanban-card'],
    ['timeline', 'Timeline view', '.abyss-project-timeline-row'],
  ] as const) {
    await measure(`ui.projects.${id}`, async () => {
      if (id === 'table') await click('.abyss-rail-btn[aria-label="Projects"]');
      await click(`.abyss-project-overview-switcher [aria-label="${label}"]`);
      await waitFor(() => activeDocument.querySelector(selector), `project ${id} rows`);
      await frames();
      if (id === 'timeline')
        await waitFor(
          () => timelineReady(element('.abyss-center .abyss-project-timeline-scroll'), selector),
          'ready project Timeline rows and dates',
        );
      return { projects: 100, view: id };
    });
    if (id !== 'timeline') {
      await rapidScroll(`projects.${id}`, measure, record, verifyProject);
      await click('.abyss-project-back');
    }
  }
  const scroller = element('.abyss-center .abyss-project-timeline-scroll');
  const workload = timelineWorkload();
  await measure(
    'ui.projects.timeline-scroll',
    async () => ({
      projects: 100,
      ...(await timelineScrolls(scroller, '.abyss-project-timeline-row', workload)),
    }),
    () => prepareTimelineScroll(scroller, '.abyss-project-timeline-row', workload.startDay),
  );
  await rapidScroll('projects.timeline', measure, record, verifyProject);
}

export async function statisticsScenarios(host: Host, measure: Measure): Promise<void> {
  const source = plugin(host).taskStatistics;
  let off = (): void => {};
  try {
    await measure('statistics.acquire', async () => {
      off = source.subscribeStatistics(() => {});
      await source.whenStatisticsSettled();
      const snapshot = source.readStatistics();
      if (!snapshot.ready || snapshot.issues.length > 0)
        throw new Error('Incomplete statistics acquisition');
      return {
        files: snapshot.files.length,
        archive: snapshot.files.filter((f) => f.kind === 'archive').length,
      };
    });
    for (const id of ANALYSIS) {
      await measure(`ui.analysis.${id}`, async () => {
        if (id === 'rhythm') element('.abyss-rail-btn[aria-label="Analysis"]').click();
        else element(`[data-statistics-view="${id}"]`).click();
        await waitFor(() => {
          const content = activeDocument.querySelector('.abyss-statistics-content');
          return (
            content !== null &&
            content.getAttribute('aria-busy') !== 'true' &&
            content.children.length > 0
          );
        }, `statistics ${id} render complete`);
        await frames();
        return { view: id };
      });
    }
  } finally {
    off();
  }
}

async function command(host: Host, input: TaskCommand): Promise<TaskSnapshot | undefined> {
  const result = await plugin(host).tasks.execute(input);
  if (result.type !== 'ok') throw new Error(`Command ${input.type} did not commit: ${result.type}`);
  return result.outcome.type === 'task' ? result.outcome.task : undefined;
}

export async function commandScenarios(
  host: Host,
  options: NativeOptions,
  measure: Measure,
): Promise<void> {
  const tasks = new Map<string, TaskSnapshot | undefined>();
  await measure('command.create', async () => {
    const created = await command(host, {
      type: 'create',
      markdownBody: 'Profile command sandbox',
      destination: { type: 'configured-default' },
    });
    tasks.set('current', created);
    return { writes: 1 };
  });
  for (const [id, edit] of [
    ['command.edit', 'edit'],
    ['command.complete', 'complete'],
    ['command.comment', 'comment'],
  ] as const) {
    await measure(id, async () => {
      const task = tasks.get('current');
      if (task === undefined) throw new Error('Created task receipt missing');
      const target = { type: 'task' as const, ref: task.ref };
      const inputs: Record<typeof edit, TaskCommand> = {
        edit: { type: 'append-title', target, markdown: ' edited' },
        complete: { type: 'toggle-completion', target },
        comment: { type: 'add-comment', parent: target, text: 'Profile evidence' },
      };
      const input = inputs[edit];
      const receipt = await command(host, input);
      tasks.set('current', receipt);
      return { writes: 1 };
    });
  }
  const recurring = plugin(host)
    .queries.list({ filePath: `${options.fixtureFolder}/projects/Project-000.md` })
    .find((t) => t.recurrence !== undefined);
  if (recurring === undefined) throw new Error('Recurring fixture missing');
  await measure('command.tracking', async () => {
    await command(host, { type: 'start-tracking', parent: { type: 'task', ref: recurring.ref } });
    await command(host, { type: 'stop-tracking' });
    return { commands: 2 };
  });
  const fresh = plugin(host)
    .queries.list({ filePath: recurring.ref.filePath })
    .find((t) => t.recurrence !== undefined);
  if (fresh === undefined) throw new Error('Recurring task missing after tracking');
  await measure('command.recurrence', async () => {
    await command(host, { type: 'toggle-completion', target: { type: 'task', ref: fresh.ref } });
    return { occurrences: 1 };
  });
  await measure('index.external-edit', async () => {
    const file = host.vault.getFileByPath(`${options.fixtureFolder}/inbox.md`);
    if (file === null) throw new Error('External edit sandbox missing');
    let unsubscribe = (): void => {};
    const changed = new Promise<void>((resolve) => {
      unsubscribe = plugin(host).queries.subscribe((event) => {
        if (event.type === 'changed' && event.files.includes(file.path)) resolve();
      });
    });
    try {
      await host.vault.modify(
        file,
        `${await host.vault.read(file)}\n- [ ] External profile edit\n`,
      );
      await changed;
    } finally {
      unsubscribe();
    }
    return { edits: 1 };
  });
}

function indexPopulation(host: Host, options: NativeOptions): { roots: number; nodes: number } {
  const q = plugin(host).queries;
  const roots = q.list().length;
  const nodes = q.listNodes().length;
  if (roots !== options.expectedRoots || nodes !== options.expectedNodes)
    throw new Error(`Wide population changed: ${roots} roots, ${nodes} nodes`);
  return { roots, nodes };
}

/** Wide scenarios precede commands so their counts describe the unchanged fixture population. */
export async function indexScenarios(
  host: Host,
  options: NativeOptions,
  measure: Measure,
): Promise<void> {
  if (options.fixtureKind !== 'wide-tree') return;
  const q = plugin(host).queries;
  const file = host.vault.getFileByPath(`${options.fixtureFolder}/projects/Project-000.md`);
  if (file === null) throw new Error('Wide project missing');
  await measure('index.wide-child-edit', async () => {
    const source = await host.vault.read(file);
    const lines = source.split('\n');
    const line = lines.findIndex((value) => value.startsWith('  - [ ] Wide child 999 '));
    const original = lines[line];
    if (original?.includes(' #profile/child') !== true)
      throw new Error('Final wide child source missing');
    const title = `${original.slice('  - [ ] '.length, original.indexOf(' #profile/child'))} edited`;
    lines[line] = original.replace(' #profile/child', ' edited #profile/child');
    await host.vault.modify(file, lines.join('\n'));
    const root = await waitFor(
      () =>
        q
          .list({ filePath: file.path })
          .find(
            (task) =>
              task.dependencyId === 'profile-0' &&
              task.subtasks.length === 1000 &&
              task.subtasks[999]?.title === title,
          ),
      'final wide descendant edit',
    );
    const last = root.subtasks[999];
    if (
      last?.ref.parent.type !== 'task' ||
      last.ref.parent.ref.revision !== root.ref.revision ||
      last.ref.parent.ref.filePath !== file.path ||
      last.ref.parent.ref.line !== root.ref.line
    )
      throw new Error('Wide descendant ancestry missing');
    return { ...indexPopulation(host, options), children: root.subtasks.length, edits: 1 };
  });
  await metadataOnly(host, file, options, measure);
}

async function metadataOnly(
  host: Host,
  file: TFile,
  options: NativeOptions,
  measure: Measure,
): Promise<void> {
  const q = plugin(host).queries;
  const statistics = plugin(host).taskStatistics;
  const offStatistics = statistics.subscribeStatistics(() => {});
  try {
    await statistics.whenStatisticsSettled();
    await measure('index.metadata-only', async () => {
      const source = await host.vault.read(file);
      if (!source.startsWith('---\n') || !source.includes('\nbudget: 1000\n'))
        throw new Error('Metadata fixture missing');
      const next = source.replace('\nbudget: 1000\n', '\nbudget: 1001\n');
      const prior = statistics
        .readStatistics()
        .files.find((entry) => entry.path === file.path)?.revision;
      if (prior === undefined) throw new Error('Statistics fixture missing');
      let accepted = false;
      const offChanged = q.subscribe((event) => {
        if (event.type === 'changed' && event.files.includes(file.path)) accepted = true;
      });
      const offReconciled = q.subscribeReconciled((files) => {
        if (files.includes(file.path)) accepted = true;
      });
      try {
        await host.vault.modify(file, next);
        await waitFor(async () => {
          await statistics.whenStatisticsSettled();
          const snapshot = statistics.readStatistics();
          return (
            accepted &&
            snapshot.ready &&
            snapshot.issues.length === 0 &&
            snapshot.files.some((entry) => entry.path === file.path && entry.revision > prior) &&
            host.metadataCache.getFileCache(file)?.frontmatter?.['budget'] === 1001
          );
        }, 'accepted metadata and Statistics');
        const actual = await host.vault.read(file);
        const taskBytesUnchanged =
          actual.slice(actual.indexOf('\n---\n') + 5) ===
          source.slice(source.indexOf('\n---\n') + 5);
        if (actual !== next || !taskBytesUnchanged)
          throw new Error('Metadata scenario changed task bytes');
        return { ...indexPopulation(host, options), accepted, taskBytesUnchanged };
      } finally {
        offChanged();
        offReconciled();
      }
    });
  } finally {
    offStatistics();
  }
}
