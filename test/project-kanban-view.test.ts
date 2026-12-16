import { MarkdownRenderer, Menu, Notice } from 'obsidian';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ru from '../i18n/ru.json';
import { AppState } from '../src/app/AppState';
import { setMessages } from '../src/languages/messages';
import { projectCardFields } from '../src/panels/projects/projectCardFields';
import * as kanbanDrop from '../src/panels/projects/projectKanbanDrop';
import { isProjectKanbanCustomized } from '../src/panels/projects/ProjectKanbanOptions';
import type { RenderedCellContext } from '../src/panels/projects/ProjectsOverviewSurface';
import { ProjectsTableView } from '../src/panels/projects/ProjectsTableView';
import {
  decodeProjectTableClipboard,
  parseProjectTableTsv,
} from '../src/panels/projects/projectTableClipboard';
import type { ProjectTableSelectableCell } from '../src/panels/projects/projectTableSelection';
import {
  isProjectTimelineCustomized,
  projectTimelineOptionsRows,
} from '../src/panels/projects/ProjectTimelineOptions';
import type { ProjectPropertyCatalog } from '../src/projects/ObsidianProjectProperties';
import { ProjectEditValidationError } from '../src/projects/projectEditError';
import { ProjectEditHistory } from '../src/projects/projectEditHistory';
import {
  createOwnedInferredPropertyClear,
  type AppliedProjectCellChange,
  type OwnedInferredPropertyClear,
  type ProjectCellChange,
  type ProjectEditResult,
} from '../src/projects/projectEdits';
import {
  buildCuratedProjectFieldCatalog,
  type ProjectFieldCatalogItem,
} from '../src/projects/projectFields';
import * as kanbanModel from '../src/projects/projectKanbanModel';
import {
  buildDefaultProjectKanbanSettings,
  normalizeProjectKanbanSettings,
  type ProjectKanbanSettings,
} from '../src/projects/projectKanbanSettings';
import { ProjectMutationSession } from '../src/projects/ProjectMutationSession';
import {
  buildDefaultProjectTimelineSettings,
  type ProjectTimelineSettings,
} from '../src/projects/projectTimelineSettings';
import type { Project } from '../src/projects/types';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';
import type { ProjectsSettings } from '../src/settings/types';
import { isRealmHTMLElement } from '../src/ui/domRealm';
import {
  appWithFiles,
  expectDefined,
  flushMicrotasks,
  freshContainer,
  objectMatching,
} from './helpers';
import { useProjectTableViewport } from './support/projectTableViewport';
import { projectTimelineLogicalCenter } from './support/projectTimelineGeometry';
import { projectNativeBindings, projectWindowMigration } from './support/projectWindowMigration';
import { taskViewportOwner } from './support/taskViewportOwner';

useProjectTableViewport();

beforeEach(() => {
  const original = vi.spyOn(Element.prototype, 'clientHeight', 'get').getMockImplementation();
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList.contains('abyss-project-timeline-scroll')
      ? 500
      : Number(original?.call(this) ?? 0);
  });
});

interface TestTransfer {
  readonly types: string[];
  setData(type: string, value: string): void;
  getData(type: string): string;
  dropEffect: string;
  effectAllowed: string;
  setDragImage?(image: Element, x: number, y: number): void;
}

function transfer(): TestTransfer {
  const values = new Map<string, string>();
  return {
    get types() {
      return [...values.keys()];
    },
    setData: (type, value) => values.set(type, value),
    getData: (type) => values.get(type) ?? '',
    dropEffect: 'none',
    effectAllowed: 'uninitialized',
    setDragImage: vi.fn(),
  };
}

function dragEvent(
  type: string,
  data: TestTransfer,
  point: { readonly clientX: number; readonly clientY: number } = { clientX: 0, clientY: 0 },
): Event {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...point });
  Object.defineProperty(event, 'dataTransfer', { value: data });
  return event;
}

const mounted = new Set<ProjectsTableView>();

const mutationSessions = new Map<ProjectsTableView, ProjectMutationSession>();

afterEach(() => {
  for (const session of mutationSessions.values()) session.dispose();
  mutationSessions.clear();
  for (const view of mounted) view.destroy();
  mounted.clear();
  activeDocument.body.empty();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function project(over: Partial<Project> = {}): Project {
  const status = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
  return {
    path: 'Projects/A.md',
    name: 'A planning project',
    frontmatter: {
      start: '2026-09-01',
      end: '2026-09-30',
      description: 'A concise project description',
      Budget: 42,
    },
    tags: [],
    statusId: status.id,
    rawStatus: null,
    stats: {
      total: 10,
      done: 6,
      cancelled: 0,
      inProgress: 0,
      tracked: { closedMs: 0, openStartsMs: [] },
    },
    ...over,
  };
}

function catalog(
  extra: ReadonlyArray<{
    name: string;
    type: 'text' | 'list' | 'number' | 'checkbox' | 'date';
  }> = [],
): ProjectPropertyCatalog {
  const properties = [
    { name: 'start', type: 'date' as const },
    { name: 'end', type: 'date' as const },
    { name: 'description', type: 'text' as const },
    { name: 'Budget', type: 'number' as const },
    { name: 'Flag', type: 'checkbox' as const },
    ...extra,
  ];
  return {
    list: () => properties,
    inspect: (property) => ({
      kind: 'available',
      property: properties.find(({ name }) => name === property),
      assignment: { kind: 'none' },
    }),
    values: () => [],
    onChange: () => () => {},
  };
}

function mountView(
  projects: readonly Project[] = [project()],
  overrides: Partial<ConstructorParameters<typeof ProjectsTableView>[1]> = {},
  host = freshContainer(),
) {
  if (!host.isConnected) host.ownerDocument.body.append(host);
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.projects.propertyDefinitions['property:Budget'] = { type: 'number' };
  settings.projects.propertyDefinitions['property:Flag'] = { type: 'checkbox' };
  const successful = (changes: readonly ProjectCellChange[]): ProjectEditResult => ({
    applied: changes.map((change): AppliedProjectCellChange => ({
      ...change,
      sourceProperty: change.field.property ?? settings.projects.statusProperty,
      sourceKey: change.sourceKey ?? change.field.property ?? settings.projects.statusProperty,
      previousValue: change.expectedValue,
      previousExists: change.expectedExists ?? change.expectedValue !== undefined,
      appliedExists: change.value !== undefined && change.value !== '',
    })),
    failed: [],
  });
  const applyEdits = vi.fn(async (changes: readonly ProjectCellChange[]) => successful(changes));
  // The overview ranks only projects whose notes exist, so the vault holds each project's note.
  const app = appWithFiles(Object.fromEntries(projects.map(({ path }) => [path, ''])));
  const mutationSession = new ProjectMutationSession({
    revalidateSourceObservation: vi.fn().mockResolvedValue(false),
    onChange: (change) => {
      view.onMutationSessionChange(change);
    },
  });
  const view = new ProjectsTableView(host, {
    app,
    state: new AppState(),
    settings,
    catalog: catalog(),
    saveViewState: vi.fn().mockResolvedValue(undefined),
    applyEdits,
    history: new ProjectEditHistory(applyEdits),
    createProject: vi.fn().mockResolvedValue(undefined),
    openProject: vi.fn(),
    mutationSession,
    ...overrides,
  });
  mutationSessions.set(view, mutationSession);
  mounted.add(view);
  view.mount(projects);
  return { host, view, settings, applyEdits, app };
}

function frameColumnRectangle(
  element: HTMLElement,
  activeId: string,
  plannedId: string,
  origin: number,
): DOMRect {
  const column = element.closest<HTMLElement>('.abyss-project-kanban-column');
  const key = column?.dataset['statusKey'];
  const left = key === `id:${activeId}` ? 320 : 20;
  if (element.matches('.abyss-project-kanban-column'))
    return key === `id:${activeId}` || key === `id:${plannedId}`
      ? rectangle(left, 150, left + 240, 650)
      : rectangle(0, 0, 0, 0);
  if (element.matches('.abyss-project-kanban-column-body'))
    return rectangle(left, 200, left + 240, 600);
  if (element.matches('.abyss-project-kanban-window')) {
    const top = frameContentTop(column, origin);
    return rectangle(left, top, left + 240, top + 400);
  }
  return rectangle(0, 0, 0, 0);
}

function frameContentTop(column: HTMLElement | null, origin: number): number {
  return (
    origin -
    (column?.querySelector<HTMLElement>('.abyss-project-kanban-column-body')?.scrollTop ?? 0)
  );
}

function frameBoard(count = 2, collapsed = false, grouped = false) {
  const planned = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
  const active = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
  const names =
    count === 2 ? ['A', 'M'] : Array.from({ length: count }, (_, index) => `Project ${index}`);
  const projects = ['Z', ...names].map((name, index) => {
    const status = name === 'Z' ? planned : active;
    return project({
      path: `Projects/${name}.md`,
      name,
      statusId: status.id,
      frontmatter: { status: status.name, Budget: index },
    });
  });
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    frames.set(++id, callback);
    return id;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((key) => {
    frames.delete(key);
  });
  let origin = 200;
  let height = 128;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.matches('.abyss-project-kanban-window-row')) return rectangle(0, 0, 240, height);
    if (this.matches('.abyss-project-kanban-scroll')) return rectangle(20, 150, 680, 650);
    if (this.matches('.abyss-project-kanban-hover-preview')) return rectangle(570, 150, 680, 650);
    if (this.matches('.abyss-project-kanban-hover-body')) return rectangle(570, 200, 680, 600);
    if (this.matches('.abyss-project-kanban-hover-group')) return rectangle(570, 200, 680, 250);
    return frameColumnRectangle(this, active.id, planned.id, origin);
  });
  const h = mountView(projects);
  h.settings.projects.kanban = buildDefaultProjectKanbanSettings(h.settings.projects.table);
  h.settings.projects.kanban.fields = [];
  h.settings.projects.kanban.groupBy = grouped ? 'property:Budget' : 'none';
  h.settings.projects.kanban.sortBy = { field: 'name', dir: 'asc' };
  h.settings.projects.kanban.collapsedColumns = collapsed ? [`id:${active.id}`] : [];
  clickView(h.host, 'Kanban');
  const frame = () => {
    const work = [...frames.values()];
    frames.clear();
    work.forEach((callback) => {
      callback(0);
    });
  };
  frame();
  const source = expectDefined(
    h.host.querySelector<HTMLElement>(
      '.abyss-project-kanban-card[data-project-path="Projects/Z.md"]',
    ),
  );
  const target = expectDefined(
    h.host.querySelector<HTMLElement>(
      `.abyss-project-kanban-column[data-status-key="id:${active.id}"]`,
    ),
  );
  const body = expectDefined(
    target.querySelector<HTMLElement>('.abyss-project-kanban-column-body'),
  );
  const planner = vi.spyOn(kanbanDrop, 'planProjectKanbanDrop');
  const data = transfer();
  source.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  source.dispatchEvent(dragEvent('dragstart', data));
  target.dispatchEvent(dragEvent('dragover', data, { clientX: 400, clientY: 220 }));
  return {
    ...h,
    projects,
    source,
    target,
    body,
    planner,
    frame,
    setHeight: (value: number) => {
      height = value;
    },
    setOrigin: (value: number) => {
      origin = value;
    },
  };
}

function installObsidianDomExtensions(ownerWindow: Window & typeof window): void {
  const prototypePairs: Array<[object, object]> = [
    [HTMLElement.prototype, ownerWindow.HTMLElement.prototype],
    [Element.prototype, ownerWindow.Element.prototype],
    [Node.prototype, ownerWindow.Node.prototype],
  ];
  for (const [source, target] of prototypePairs) {
    for (const name of Object.getOwnPropertyNames(source)) {
      if (name === 'constructor' || name in target) continue;
      const descriptor = Object.getOwnPropertyDescriptor(source, name);
      if (descriptor !== undefined) Object.defineProperty(target, name, descriptor);
    }
  }
  const prototype = ownerWindow.HTMLElement.prototype;
  const createEl = function (
    this: HTMLElement,
    tag: string,
    options: { cls?: string | string[]; text?: string; attr?: Record<string, string> } = {},
  ): HTMLElement {
    const child = this.ownerDocument.createElementNS('http://www.w3.org/1999/xhtml', tag);
    const classes = Array.isArray(options.cls) ? options.cls : options.cls?.split(' ');
    if (classes !== undefined) child.classList.add(...classes.filter(Boolean));
    if (options.text !== undefined) child.textContent = options.text;
    for (const [name, value] of Object.entries(options.attr ?? {})) child.setAttribute(name, value);
    this.append(child);
    return child;
  };
  Object.defineProperties(prototype, {
    createEl: { configurable: true, value: createEl },
    createDiv: {
      configurable: true,
      value(
        this: HTMLElement,
        value:
          string | { cls?: string | string[]; text?: string; attr?: Record<string, string> } = {},
      ) {
        return createEl.call(this, 'div', typeof value === 'string' ? { cls: value } : value);
      },
    },
    createSpan: {
      configurable: true,
      value(
        this: HTMLElement,
        value:
          string | { cls?: string | string[]; text?: string; attr?: Record<string, string> } = {},
      ) {
        return createEl.call(this, 'span', typeof value === 'string' ? { cls: value } : value);
      },
    },
  });
}

function clickView(host: HTMLElement, mode: 'Table' | 'Kanban' | 'Timeline'): void {
  expectDefined(host.querySelector<HTMLButtonElement>(`[aria-label="${mode} view"]`)).click();
}

function departPendingKanban(
  departure: string,
  host: HTMLElement,
  source: HTMLElement,
  notify: (host: HTMLElement) => void,
) {
  const owner = departure === 'adopt' ? taskViewportOwner() : undefined;
  if (departure.startsWith('blur') || departure === 'fresh-interaction')
    window.dispatchEvent(new Event('blur'));
  if (departure === 'blur-return' || departure === 'blur-focusin')
    window.dispatchEvent(new Event('focus'));
  if (departure === 'blur-focusin')
    source.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  if (departure === 'fresh-interaction')
    source.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true }));
  if (owner !== undefined) {
    owner.doc.body.append(host);
    notify(host);
    document.body.append(host);
    notify(host);
  }
  return owner;
}

function rectangle(left: number, top: number, right: number, bottom: number): DOMRect {
  return { left, top, right, bottom, width: right - left, height: bottom - top } as DOMRect;
}

function appliedResult(changes: readonly ProjectCellChange[]): ProjectEditResult {
  return {
    applied: changes.map((change): AppliedProjectCellChange => ({
      ...change,
      sourceProperty: change.field.property ?? DEFAULT_SETTINGS.projects.statusProperty,
      sourceKey:
        change.sourceKey ?? change.field.property ?? DEFAULT_SETTINGS.projects.statusProperty,
      previousValue: change.expectedValue,
      previousExists: change.expectedExists ?? change.expectedValue !== undefined,
      appliedExists: change.value !== undefined && change.value !== '',
    })),
    failed: [],
  };
}

function prettyDateTextNode(cell: HTMLElement): Text {
  const text = cell.querySelector('.abyss-project-pretty-date')?.firstChild;
  expect(text?.nodeType).toBe(Node.TEXT_NODE);
  return text as Text;
}

function chooseViewOption(host: HTMLElement, rowLabel: string, optionLabel: string): void {
  if (host.querySelector('.abyss-view-state-popover') === null) {
    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
  }
  const row = expectDefined(
    Array.from(host.querySelectorAll<HTMLElement>('.abyss-view-state-row')).find(
      (candidate) =>
        candidate.querySelector('.abyss-view-state-row-label')?.textContent === rowLabel,
    ),
  );
  const parentSublist = row.parentElement;
  if (parentSublist?.classList.contains('abyss-view-state-sublist') === true) {
    const parentRow = expectDefined(parentSublist.parentElement);
    expectDefined(
      parentRow.querySelector<HTMLButtonElement>(':scope > .abyss-view-state-row-main'),
    ).click();
  }
  expectDefined(row.querySelector<HTMLButtonElement>('.abyss-view-state-row-main')).click();
  expectDefined(
    Array.from(row.querySelectorAll<HTMLButtonElement>('.abyss-view-state-option')).find(
      (button) =>
        button.querySelector('.abyss-view-state-option-label')?.textContent === optionLabel,
    ),
  ).click();
}

interface TestMenuItem {
  readonly title__: string;
  readonly checked: boolean | null;
  readonly onClick__: ((event: MouseEvent | KeyboardEvent) => void) | null;
}

interface MenuShowSpy {
  readonly mock: { readonly instances: readonly unknown[] };
}

function menuItems(menu: Menu): readonly TestMenuItem[] {
  return (menu as unknown as { readonly menuItems__: readonly TestMenuItem[] }).menuItems__;
}

function menuDom(menu: Menu): HTMLElement {
  return (menu as unknown as { readonly dom: HTMLElement }).dom;
}

function renderShownMenuInDocument(): MenuShowSpy {
  const spy = vi.spyOn(Menu.prototype, 'showAtMouseEvent').mockImplementation(function (
    this: Menu,
  ) {
    const dom = menuDom(this);
    dom.empty();
    dom.addClass('menu');
    for (const item of menuItems(this)) {
      const button = dom.createEl('button', { cls: 'menu-item', text: item.title__ });
      button.addEventListener('click', (event) => {
        item.onClick__?.(event);
        this.hide();
        dom.remove();
      });
    }
    activeDocument.body.append(dom);
    return this;
  });
  return spy;
}

function clickRenderedMenuItem(menu: Menu, title: string): void {
  expectDefined(
    Array.from(menuDom(menu).querySelectorAll<HTMLButtonElement>('.menu-item')).find(
      ({ textContent }) => textContent === title,
    ),
  ).click();
}

function lastShownMenu(spy: MenuShowSpy): Menu {
  return expectDefined(spy.mock.instances[spy.mock.instances.length - 1]) as Menu;
}

function directViewOptionRows(host: HTMLElement): HTMLElement[] {
  const popover = expectDefined(host.querySelector<HTMLElement>('.abyss-view-state-popover'));
  return Array.from(popover.children).filter(
    (child): child is HTMLElement =>
      isRealmHTMLElement(child) && child.classList.contains('abyss-view-state-row'),
  );
}

function optionRow(row: HTMLElement, label: string): HTMLElement {
  return expectDefined(
    Array.from(row.querySelectorAll<HTMLElement>('.abyss-view-state-option-row')).find(
      (candidate) =>
        candidate.querySelector('.abyss-view-state-option-label')?.textContent === label,
    ),
  );
}

function viewOptionRow(host: HTMLElement, label: string): HTMLElement {
  return expectDefined(
    Array.from(host.querySelectorAll<HTMLElement>('.abyss-view-state-row')).find(
      (row) => row.querySelector('.abyss-view-state-row-label')?.textContent === label,
    ),
  );
}

function organizationSettings(
  projects: ProjectsSettings,
  mode: 'Table' | 'Kanban' | 'Timeline',
): { groupBy: string; sortBy: { field: string; dir: 'asc' | 'desc' } } {
  if (mode === 'Table') return projects.table;
  return mode === 'Kanban' ? expectDefined(projects.kanban) : expectDefined(projects.timeline);
}

describe('project Kanban overview', () => {
  it('names simultaneous Kanban scroll surfaces without native hover labels', () => {
    const first = mountView();
    const second = mountView();
    clickView(first.host, 'Kanban');
    clickView(second.host, 'Kanban');
    const scrolls = [first.host, second.host].map((host) =>
      expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-scroll')),
    );
    const labelIds = scrolls.map((scroll) => expectDefined(scroll.getAttribute('aria-labelledby')));

    expect(new Set(labelIds).size).toBe(2);
    for (const scroll of scrolls) {
      expect(scroll.hasAttribute('aria-label')).toBe(false);
      expect(scroll.hasAttribute('title')).toBe(false);
      expect(
        scroll.ownerDocument.getElementById(expectDefined(scroll.getAttribute('aria-labelledby')))
          ?.textContent,
      ).toBe('Project kanban board');
    }
  });

  it('compares Kanban preferences while ignoring populated manual ranks', () => {
    const table = structuredClone(DEFAULT_SETTINGS.projects.table);
    const defaults = buildDefaultProjectKanbanSettings(table);
    const ranked = {
      ...defaults,
      manualOrder: { 'id:planned': ['Projects/B.md', 'Projects/A.md'] },
    };

    expect(isProjectKanbanCustomized(ranked, table)).toBe(false);
    expect(isProjectKanbanCustomized({ ...ranked, descriptionLines: 2 }, table)).toBe(true);
  });

  it('recognizes normalized Kanban defaults with inherited column presentation', () => {
    const table = structuredClone(DEFAULT_SETTINGS.projects.table);
    table.columns = [{ id: 'start', label: 'Begins', width: 150, visible: true }];
    const defaults = buildDefaultProjectKanbanSettings(table);
    const normalized = normalizeProjectKanbanSettings(defaults, table);
    expect(normalized).toEqual(defaults);
    expect(isProjectKanbanCustomized(normalized, table)).toBe(false);
  });

  it('recognizes Timeline defaults regardless of serialized key order', () => {
    const table = structuredClone(DEFAULT_SETTINGS.projects.table);
    const { scale, ...otherDefaults } = buildDefaultProjectTimelineSettings(table);
    const reordered = { scale, ...otherDefaults };
    expect(isProjectTimelineCustomized(reordered, table)).toBe(false);
    expect(isProjectTimelineCustomized({ ...reordered, scale: 'week' }, table)).toBe(true);
  });

  it('recognizes effective legacy Timeline defaults without adding persisted fields', () => {
    const table = structuredClone(DEFAULT_SETTINGS.projects.table);
    const legacy = buildDefaultProjectTimelineSettings(table);
    delete legacy.fields;
    delete legacy.showEmptyFields;
    delete legacy.descriptionLines;
    const before = structuredClone(legacy);
    expect(isProjectTimelineCustomized(legacy, table)).toBe(false);
    expect(isProjectTimelineCustomized({ ...legacy, fields: [] }, table)).toBe(true);
    expect(isProjectTimelineCustomized({ ...legacy, showEmptyFields: false }, table)).toBe(true);
    expect(isProjectTimelineCustomized({ ...legacy, descriptionLines: 1 }, table)).toBe(true);
    expect(legacy).toEqual(before);
  });

  it('keeps three root rows and closes nested siblings without closing their parent', () => {
    const { host } = mountView();
    clickView(host, 'Kanban');
    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();

    const roots = directViewOptionRows(host);
    expect(
      roots.map((row) =>
        row
          .querySelector(':scope > .abyss-view-state-row-main .abyss-view-state-row-label')
          ?.textContent.trim(),
      ),
    ).toEqual(['Group by', 'Sort by', 'Kanban']);

    const kanban = expectDefined(roots[2]);
    const kanbanButton = expectDefined(
      kanban.querySelector<HTMLButtonElement>(':scope > .abyss-view-state-row-main'),
    );
    kanbanButton.click();
    const fields = viewOptionRow(kanban, 'Card fields');
    const description = viewOptionRow(kanban, 'Description');
    expectDefined(
      fields.querySelector<HTMLButtonElement>(':scope > .abyss-view-state-row-main'),
    ).click();
    expectDefined(
      description.querySelector<HTMLButtonElement>(':scope > .abyss-view-state-row-main'),
    ).click();

    expect(kanbanButton.getAttribute('aria-expanded')).toBe('true');
    expect(
      fields
        .querySelector<HTMLElement>(':scope > .abyss-view-state-row-main')
        ?.getAttribute('aria-expanded'),
    ).toBe('false');
    expect(
      description
        .querySelector<HTMLElement>(':scope > .abyss-view-state-row-main')
        ?.getAttribute('aria-expanded'),
    ).toBe('true');
  });

  it('switches before Sort & group, retains the table node, and keeps independent searches', () => {
    const { host } = mountView();
    const controls = expectDefined(host.querySelector('.abyss-project-table-controls'));
    expect(Array.from(controls.children).map((child) => child.getAttribute('aria-label'))).toEqual([
      'Project view',
      'Sort & group options',
      'Filter projects',
    ]);
    const switcher = expectDefined(
      controls.querySelector<HTMLElement>('.abyss-project-overview-switcher'),
    );
    expect(switcher.getAttribute('role')).toBe('group');
    const modeButtons = Array.from(
      switcher.querySelectorAll<HTMLButtonElement>('.abyss-project-overview-mode'),
    );
    expect(modeButtons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Table view',
      'Kanban view',
      'Timeline view',
    ]);
    expect(modeButtons.filter((button) => button.getAttribute('aria-pressed') === 'true')).toEqual([
      modeButtons[0],
    ]);
    const tableNode = host.querySelector('table');
    const search = expectDefined(host.querySelector<HTMLInputElement>('.abyss-center-search'));
    search.value = 'table query';
    search.dispatchEvent(new Event('input', { bubbles: true }));

    const kanbanButton = expectDefined(modeButtons[1]);
    kanbanButton.focus();
    clickView(host, 'Kanban');
    expect(activeDocument.activeElement).toBe(kanbanButton);
    expect(host.querySelector('[aria-label="Kanban view"]')).toBe(kanbanButton);
    expect(modeButtons.filter((button) => button.getAttribute('aria-pressed') === 'true')).toEqual([
      kanbanButton,
    ]);
    expect(search.value).toBe('');
    expect(host.querySelector('.abyss-project-kanban')).not.toBeNull();
    expect(host.querySelector('.abyss-project-table-scroll')?.hasAttribute('hidden')).toBe(true);

    search.value = 'kanban query';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    clickView(host, 'Table');
    expect(search.value).toBe('table query');
    expect(host.querySelector('table')).toBe(tableNode);
    clickView(host, 'Kanban');
    expect(search.value).toBe('kanban query');
  });

  it('keeps configured status presentation consistent across retained overview modes', () => {
    const { host, view, settings } = mountView();
    const status = expectDefined(settings.projects.statuses[0]);
    status.displayName = 'Current work';
    status.display = 'dot';
    status.color = '#28b8a5';
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.fields = [{ id: 'status', visible: true }];
    settings.projects.timeline = buildDefaultProjectTimelineSettings(settings.projects.table);
    settings.projects.timeline.fields = [{ id: 'status', visible: true }];
    view.refreshFields();

    const button = expectDefined(
      host.querySelector<HTMLButtonElement>(
        `.abyss-project-status-filter[data-status-key="id:${status.id}"]`,
      ),
    );
    const expectDot = (pill: HTMLElement): void => {
      expect(pill.textContent).toBe('Current work');
      expect(pill.classList).toContain('abyss-project-table-status-pill');
      expect(pill.classList).toContain('is-dot');
      expect(pill.style.getPropertyValue('--abyss-project-status-color')).toBe('#28b8a5');
    };
    expectDot(button);
    expectDot(
      expectDefined(
        host.querySelector<HTMLElement>(
          '.abyss-project-table-cell[data-column-id="status"] .abyss-project-table-status-pill',
        ),
      ),
    );

    clickView(host, 'Kanban');
    expect(host.querySelector(`[data-status-key="id:${status.id}"]`)).toBe(button);
    expectDot(
      expectDefined(
        host.querySelector<HTMLElement>(
          '.abyss-project-kanban [data-column-id="status"] .abyss-project-table-status-pill',
        ),
      ),
    );

    clickView(host, 'Timeline');
    expect(host.querySelector(`[data-status-key="id:${status.id}"]`)).toBe(button);
    const timelinePill = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-timeline [data-column-id="status"] .abyss-project-table-status-pill',
      ),
    );
    expectDot(timelinePill);

    status.display = 'text';
    status.color = '#965fd4';
    view.refreshFields();
    expect(button.classList).toContain('is-text');
    expect(button.classList).not.toContain('is-dot');
    expect(button.style.getPropertyValue('--abyss-project-status-color')).toBe('#965fd4');
    const refreshedTimelinePill = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-timeline [data-column-id="status"] .abyss-project-table-status-pill',
      ),
    );
    expect(refreshedTimelinePill.classList).toContain('is-text');
    expect(refreshedTimelinePill.style.getPropertyValue('--abyss-project-status-color')).toBe(
      '#965fd4',
    );

    delete status.display;
    delete status.color;
    view.refreshFields();
    expect(button.classList).not.toContain('is-text');
    expect(button.classList).not.toContain('is-dot');
    expect(button.style.getPropertyValue('--abyss-project-status-color')).toBe('');
    const defaultTimelinePill = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-timeline [data-column-id="status"] .abyss-project-table-status-pill',
      ),
    );
    expect(defaultTimelinePill.classList).not.toContain('is-text');
    expect(defaultTimelinePill.classList).not.toContain('is-dot');
    expect(defaultTimelinePill.style.getPropertyValue('--abyss-project-status-color')).toBe('');
  });

  it('keeps Timeline search and settings independent while options update in place', async () => {
    const base = project();
    const item = project({
      frontmatter: { ...base.frontmatter, start: '2026-09-05', end: '2026-09-10' },
    });
    const { host, settings } = mountView([item]);
    const tableSearch = expectDefined(host.querySelector<HTMLInputElement>('.abyss-center-search'));
    tableSearch.value = 'table query';
    tableSearch.dispatchEvent(new Event('input', { bubbles: true }));

    clickView(host, 'Timeline');
    expect(tableSearch.value).toBe('');
    expect(host.querySelector('.abyss-project-timeline')).not.toBeNull();
    const groupHeader = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-timeline-group-header'),
    );
    expect(
      groupHeader.querySelector<HTMLElement>('.abyss-project-table-group-chevron')?.dataset['icon'],
    ).toBe('chevron-down');
    expect(groupHeader.querySelector<HTMLElement>('.abyss-status-dot')?.hidden).toBe(false);
    expect(settings.projects.timeline).toEqual(
      expect.objectContaining({ scale: 'month', progress: 'full', showUnscheduled: true }),
    );
    const timeline = expectDefined(settings.projects.timeline);
    expect(timeline.hiddenStatuses).not.toBe(settings.projects.table.hiddenStatuses);

    const month = Array.from(
      host.querySelectorAll<HTMLButtonElement>('.abyss-project-timeline-scale-control button'),
    ).find(({ textContent }) => textContent === 'Month');
    const window = host.querySelector('.abyss-project-timeline-axis-range')?.textContent;
    expectDefined(month).click();
    expect(host.querySelector('.abyss-project-timeline-axis-range')?.textContent).toBe(window);
    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
    const popover = expectDefined(host.querySelector<HTMLElement>('.abyss-view-state-popover'));
    chooseViewOption(host, 'Scale', 'Month');
    await flushMicrotasks();
    expect(host.querySelector('.abyss-project-timeline-axis-range')?.textContent).toBe(window);
    chooseViewOption(host, 'Scale', 'Quarter');
    await flushMicrotasks();
    expect(host.querySelector('.abyss-view-state-popover')).toBe(popover);
    expect(
      host.querySelector('.abyss-project-timeline-progress-cell .abyss-project-progress-value'),
    ).not.toBeNull();
    chooseViewOption(host, 'Progress', 'Bars');
    await flushMicrotasks();
    expect(host.querySelector('.abyss-view-state-popover')).toBe(popover);
    expect(timeline.scale).toBe('quarter');
    expect(timeline.progress).toBe('bar');
    expect(
      host.querySelector('.abyss-project-timeline-progress-cell .abyss-project-progress-value'),
    ).toBeNull();
    tableSearch.value = 'timeline query';
    tableSearch.dispatchEvent(new Event('input', { bubbles: true }));

    clickView(host, 'Table');
    expect(tableSearch.value).toBe('table query');
    clickView(host, 'Timeline');
    expect(tableSearch.value).toBe('timeline query');
  });

  it('keeps the selected scale option focused while offering all five scales', async () => {
    const { host, settings } = mountView();
    clickView(host, 'Timeline');
    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
    const scale = viewOptionRow(host, 'Scale');
    expectDefined(scale.querySelector<HTMLButtonElement>('.abyss-view-state-row-main')).click();
    const labels = Array.from(
      scale.querySelectorAll<HTMLButtonElement>('.abyss-view-state-option'),
      (button) => button.querySelector('.abyss-view-state-option-label')?.textContent,
    );
    const year = expectDefined(
      Array.from(scale.querySelectorAll<HTMLButtonElement>('.abyss-view-state-option')).find(
        (button) => button.querySelector('.abyss-view-state-option-label')?.textContent === 'Year',
      ),
    );
    year.focus();

    year.click();
    await flushMicrotasks();

    expect(labels).toEqual(['Day', 'Week', 'Month', 'Quarter', 'Year']);
    expect(settings.projects.timeline?.scale).toBe('year');
    expect(activeDocument.activeElement).toBe(year);
    expect(year.getAttribute('aria-pressed')).toBe('true');
  });

  it('preserves center on an option zoom and centers Today on reselection while retaining the popover', async () => {
    const item = project({
      path: 'Projects/Future.md',
      frontmatter: { start: '2045-06-28', end: '2045-07-04' },
    });
    const saveViewState = vi.fn().mockResolvedValue(undefined);
    const { host, settings, view } = mountView([item], { saveViewState });
    clickView(host, 'Timeline');
    const scroll = expectDefined(host.querySelector<HTMLElement>('.abyss-project-timeline-scroll'));
    Object.defineProperty(scroll, 'clientWidth', { configurable: true, value: 900 });
    view.update([item]);
    const center = () => projectTimelineLogicalCenter(scroll);
    const today = center();
    scroll.scrollLeft += 123.25;
    const remote = center();
    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
    const popover = expectDefined(host.querySelector<HTMLElement>('.abyss-view-state-popover'));
    chooseViewOption(host, 'Scale', 'Year');
    await flushMicrotasks();
    expect(settings.projects.timeline?.scale).toBe('year');
    expect(center()).toBeCloseTo(remote, 8);
    saveViewState.mockClear();
    chooseViewOption(host, 'Scale', 'Year');
    await flushMicrotasks();
    expect(center()).toBeCloseTo(today, 8);
    expect(saveViewState).not.toHaveBeenCalled();
    expect(host.querySelector('.abyss-view-state-popover')).toBe(popover);
  });

  it('leaves the Timeline scale and window unchanged when an editor guard rejects', async () => {
    const rejected: ProjectEditResult = {
      applied: [],
      failed: [{ path: 'Projects/A.md', message: 'Source changed' }],
    };
    const applyEdits = vi.fn().mockResolvedValue(rejected);
    const { host, settings } = mountView(undefined, {
      applyEdits,
      history: new ProjectEditHistory(applyEdits),
    });
    clickView(host, 'Timeline');
    const before = host.querySelector('.abyss-project-timeline-axis-range')?.textContent;
    const start = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-timeline [data-column-id="start"]'),
    );
    start.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const input = expectDefined(start.querySelector<HTMLInputElement>('input[type="date"]'));
    input.value = '2026-10-02';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const day = expectDefined(
      Array.from(
        host.querySelectorAll<HTMLButtonElement>('.abyss-project-timeline-scale-control button'),
      ).find(({ textContent }) => textContent === 'Day'),
    );
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    day.click();
    await flushMicrotasks();

    expect(settings.projects.timeline?.scale).toBe('month');
    expect(host.querySelector('.abyss-project-timeline-axis-range')?.textContent).toBe(before);
    expect(input.isConnected).toBe(true);
    expect(log).toHaveBeenCalledExactlyOnceWith('[abyss-tasks] Could not save project property', {
      property: 'start',
      cause: objectMatching<Error>({ name: 'Error', message: 'Source changed' }),
    });
  });

  it('labels the Timeline option Unscheduled with a supported calendar icon', () => {
    const { host, settings } = mountView();
    clickView(host, 'Timeline');
    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
    const row = viewOptionRow(host, 'Unscheduled');
    const timelineSettings = expectDefined(settings.projects.timeline);
    const timelineGroup = expectDefined(
      projectTimelineOptionsRows({
        settings: () => timelineSettings,
        tableSettings: () => settings.projects.table,
        fields: () => [],
        onChange: async () => true,
        onScaleChange: async () => true,
      }).find(({ label }) => label === 'Timeline'),
    );
    expect(timelineGroup.kind).toBe('group');
    if (timelineGroup.kind !== 'group') throw new Error('Expected Timeline options group');
    const unscheduled = expectDefined(
      timelineGroup.rows.find(({ label }) => label === 'Unscheduled'),
    );

    expect(row.querySelector('.abyss-view-state-row-icon')).not.toBeNull();
    expect(unscheduled.icon).toBe('calendar-days');
    expect(host.textContent).not.toContain('Unscheduled projects');
  });

  it('configures Timeline fields through the shared reorder and date-display menu', async () => {
    const { host, settings } = mountView();
    clickView(host, 'Timeline');
    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
    const timeline = expectDefined(directViewOptionRows(host)[2]);
    expectDefined(
      timeline.querySelector<HTMLButtonElement>(':scope > .abyss-view-state-row-main'),
    ).click();
    const fields = viewOptionRow(timeline, 'Metadata fields');
    expectDefined(fields.querySelector<HTMLButtonElement>('.abyss-view-state-row-main')).click();
    const budget = optionRow(fields, 'Budget');

    expectDefined(budget.querySelector<HTMLButtonElement>('.abyss-view-state-option')).click();
    await flushMicrotasks();
    const moveBudget = expectDefined(
      fields.querySelector<HTMLButtonElement>('[aria-label="Move Budget up"]'),
    );
    moveBudget.click();
    await flushMicrotasks();

    expect(settings.projects.timeline?.fields?.map(({ id, visible }) => ({ id, visible }))).toEqual(
      [
        { id: 'status', visible: true },
        { id: 'start', visible: true },
        { id: 'property:Budget', visible: true },
        { id: 'end', visible: true },
      ],
    );
  });

  it('translates built-in card labels and retains manually named fields', () => {
    const catalog = buildCuratedProjectFieldCatalog(DEFAULT_SETTINGS.projects);
    setMessages(ru);
    try {
      const fields = projectCardFields(
        project({}),
        {
          fields: [
            { id: 'progress', visible: true },
            { id: 'start', visible: true, label: 'Start' },
          ],
        },
        catalog,
      );
      expect(fields.map(({ label }) => label)).toEqual([ru.ui.progress, 'Start']);
    } finally {
      setMessages(undefined);
    }
  });

  it('renders independent ordered Timeline fields with aliases and date display', () => {
    const item = project({ frontmatter: { Priority: '', Deadline: '2026-09-07' } });
    const { host, settings } = mountView([item], {
      catalog: catalog([
        { name: 'Priority', type: 'text' },
        { name: 'Deadline', type: 'date' },
      ]),
    });
    settings.projects.propertyDefinitions['property:Priority'] = { type: 'text' };
    settings.projects.propertyDefinitions['property:Deadline'] = { type: 'date' };
    const timeline = buildDefaultProjectTimelineSettings(settings.projects.table);
    timeline.fields = [
      { id: 'property:Priority', label: 'Urgency', visible: true },
      { id: 'property:Deadline', label: 'Due', visible: true, dateDisplay: 'raw' },
    ];
    timeline.showEmptyFields = true;
    settings.projects.timeline = timeline;

    clickView(host, 'Timeline');

    expect(
      Array.from(host.querySelectorAll('.abyss-project-timeline-field-label'), ({ textContent }) =>
        textContent.trim(),
      ),
    ).toEqual(['Urgency', 'Due']);
    expect(
      host.querySelector('.abyss-project-timeline [data-column-id="property:Priority"]'),
    ).not.toBeNull();
    expect(
      host.querySelector('.abyss-project-timeline [data-column-id="property:Deadline"]')
        ?.textContent,
    ).toContain('2026-09-07');
  });

  it('initializes and refreshes custom preset presentation in a retained Timeline', () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.projects.overviewView = 'timeline';
    settings.projects.timeline = buildDefaultProjectTimelineSettings(settings.projects.table);
    settings.projects.timeline.fields = [{ id: 'property:Budget', visible: true }];
    settings.projects.propertyDefinitions['property:Budget'] = {
      type: 'number',
      presets: [
        {
          value: 42,
          displayName: 'Estimated budget',
          color: '#28b8a5',
          display: 'dot',
        },
      ],
    };
    const { host, view } = mountView([project()], { settings });
    const cell = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-timeline [data-column-id="property:Budget"]'),
    );
    let value = expectDefined(cell.querySelector<HTMLElement>('.abyss-project-property-value'));

    expect(value.textContent).toBe('Estimated budget');
    expect(value.classList).toContain('is-dot');
    expect(value.style.getPropertyValue('--abyss-project-property-color')).toBe('#28b8a5');

    cell.focus();
    settings.projects.propertyDefinitions['property:Budget'] = {
      type: 'number',
      presets: [
        {
          value: 42,
          displayName: 'Approved budget',
          color: '#965fd4',
          display: 'text',
        },
      ],
    };
    view.refreshFields();

    expect(host.querySelector('.abyss-project-timeline [data-column-id="property:Budget"]')).toBe(
      cell,
    );
    expect(activeDocument.activeElement).toBe(cell);
    value = expectDefined(cell.querySelector<HTMLElement>('.abyss-project-property-value'));
    expect(value.textContent).toBe('Approved budget');
    expect(value.classList).not.toContain('is-dot');
    expect(value.style.getPropertyValue('--abyss-project-property-color')).toBe('#965fd4');

    settings.projects.propertyDefinitions['property:Budget'] = { type: 'number' };
    view.refreshFields();

    expect(host.querySelector('.abyss-project-timeline [data-column-id="property:Budget"]')).toBe(
      cell,
    );
    expect(activeDocument.activeElement).toBe(cell);
    expect(cell.textContent).toBe('42');
    expect(cell.querySelector('.abyss-project-property-value')).toBeNull();
  });

  it('keeps a Timeline metadata editor in its single value cell through validation and save', async () => {
    const applyEdits = vi
      .fn<(changes: readonly ProjectCellChange[]) => Promise<ProjectEditResult>>()
      .mockRejectedValueOnce(new ProjectEditValidationError('Start conflicts with End'))
      .mockImplementation(async (changes) => appliedResult(changes));
    const { host, settings } = mountView(undefined, {
      applyEdits,
      history: new ProjectEditHistory(applyEdits),
    });
    settings.projects.timeline = buildDefaultProjectTimelineSettings(settings.projects.table);
    clickView(host, 'Timeline');
    const start = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-timeline [data-column-id="start"]'),
    );
    const field = expectDefined(start.closest<HTMLElement>('.abyss-project-timeline-field'));

    expect(field.querySelectorAll('.abyss-project-timeline-field-value')).toHaveLength(1);
    expect(start.parentElement).toBe(field);

    start.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const input = expectDefined(start.querySelector<HTMLInputElement>('input[type="date"]'));
    expect(start.classList).toContain('is-editing');
    input.value = '2026-10-02';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flushMicrotasks();

    expect(start.querySelector('.abyss-project-editor-error')?.textContent).toBe(
      'Start conflicts with End',
    );
    expect(input.isConnected).toBe(true);

    input.value = '2026-09-02';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flushMicrotasks();

    expect(applyEdits).toHaveBeenCalledTimes(2);
    expect(expectDefined(applyEdits.mock.calls[1])[0][0]).toMatchObject({
      path: 'Projects/A.md',
      value: '2026-09-02',
      expectedValue: '2026-09-01',
    });
    expect(start.classList).not.toContain('is-editing');
    expect(start.querySelector('.abyss-project-cell-editor')).toBeNull();
  });

  it('raises the edited Timeline row and summary until the editor closes', async () => {
    const { host, view, settings } = mountView();
    settings.projects.timeline = buildDefaultProjectTimelineSettings(settings.projects.table);
    clickView(host, 'Timeline');
    const start = (): HTMLElement =>
      expectDefined(
        host.querySelector<HTMLElement>('.abyss-project-timeline [data-column-id="start"]'),
      );
    const edit = (): HTMLInputElement => {
      start().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      return expectDefined(start().querySelector<HTMLInputElement>('input[type="date"]'));
    };
    const raised = (): Element[] => Array.from(host.querySelectorAll('.is-cell-editing'));
    // What the old rules matched: a row or a summary that holds an edited timeline cell.
    const holdersOfTheEdit = (): Element[] =>
      Array.from(
        host.querySelectorAll('.abyss-project-timeline-row, .abyss-project-timeline-summary'),
      ).filter(
        (element) => element.querySelector('.abyss-project-timeline-cell.is-editing') !== null,
      );

    let input = edit();
    const holders = [
      start().closest('.abyss-project-timeline-row'),
      start().closest('.abyss-project-timeline-summary'),
    ];
    expect(raised()).toEqual(holders);
    expect(raised()).toEqual(holdersOfTheEdit());
    view.update([project()]);
    expect(raised()).toEqual(holders);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flushMicrotasks();
    expect(raised()).toEqual([]);

    input = edit();
    input.value = '2026-09-02';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flushMicrotasks();
    expect(raised()).toEqual([]);

    input = edit();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    await flushMicrotasks();
    expect(start().classList).not.toContain('is-editing');
    expect(raised()).toEqual(holdersOfTheEdit());
    expect(raised()).toEqual([]);
  });

  it.each([
    ['Table', '.abyss-project-table-row [data-column-id="start"]'],
    ['Kanban', '.abyss-project-kanban-card [data-column-id="start"]'],
  ] as const)('raises no Timeline row for a %s edit', (mode, cellSelector) => {
    const { host, settings } = mountView();
    settings.projects.timeline = buildDefaultProjectTimelineSettings(settings.projects.table);
    clickView(host, 'Timeline');
    clickView(host, mode);
    const start = expectDefined(host.querySelector<HTMLElement>(cellSelector));

    start.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));

    expect(start.classList).toContain('is-editing');
    expect(host.querySelector('.is-cell-editing')).toBeNull();
  });

  it('edits a visible Timeline description without changing the Table preference', async () => {
    const initial = project({ frontmatter: { description: 'Current description' } });
    const { host, settings, applyEdits } = mountView([initial]);
    settings.projects.table.showDescription = false;
    settings.projects.timeline = buildDefaultProjectTimelineSettings(settings.projects.table);
    settings.projects.timeline.descriptionLines = 2;
    clickView(host, 'Timeline');
    const description = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-timeline .abyss-project-description-text'),
    );

    description.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    const textarea = expectDefined(
      host.querySelector<HTMLTextAreaElement>('.abyss-project-timeline textarea'),
    );
    textarea.value = 'Edited Timeline description';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    await flushMicrotasks();

    expect(applyEdits).toHaveBeenCalledOnce();
    expect(expectDefined(applyEdits.mock.calls[0])[0][0]).toMatchObject({
      path: 'Projects/A.md',
      value: 'Edited Timeline description',
      expectedValue: 'Current description',
    });
    expect(settings.projects.table.showDescription).toBe(false);
    expect(settings.projects.timeline.descriptionLines).toBe(2);
  });

  it('keeps complete multiline Timeline descriptions for two-line and full display', () => {
    const value = 'Timeline QA description\nSecond line\nThird line';
    const initial = project({ frontmatter: { description: value } });
    const { host, view, settings } = mountView([initial]);
    settings.projects.timeline = buildDefaultProjectTimelineSettings(settings.projects.table);
    settings.projects.timeline.descriptionLines = 2;
    clickView(host, 'Timeline');

    const name = expectDefined(host.querySelector<HTMLElement>('.abyss-project-timeline-name'));
    expect(name.style.getPropertyValue('--abyss-project-description-lines')).toBe('2');
    expect(
      host.querySelector<HTMLElement>('.abyss-project-timeline .abyss-project-description-text')
        ?.textContent,
    ).toBe(value);

    settings.projects.timeline.descriptionLines = 'full';
    view.refreshFields();

    expect(name.classList).toContain('is-full-description');
    expect(
      host.querySelector<HTMLElement>('.abyss-project-timeline .abyss-project-description-text')
        ?.textContent,
    ).toBe(value);
  });

  it('initializes independent Kanban filters and omits empty synthetic columns', () => {
    const { host, settings } = mountView();
    const configuredStatus = expectDefined(settings.projects.statuses[0]);
    expectDefined(
      host.querySelector<HTMLButtonElement>(
        `.abyss-project-status-filter[data-status-key="id:${configuredStatus.id}"]`,
      ),
    ).click();
    expect(settings.projects.table.hiddenStatuses).toContain(`id:${configuredStatus.id}`);

    clickView(host, 'Kanban');
    const kanban = expectDefined(settings.projects.kanban);
    expect(kanban).not.toBe(settings.projects.table);
    expect(kanban.hiddenStatuses).toEqual(settings.projects.table.hiddenStatuses);
    const columnKeys = Array.from(
      host.querySelectorAll<HTMLElement>('.abyss-project-kanban-column'),
      (column) => column.dataset['statusKey'],
    );
    expect(columnKeys).not.toContain('none');
    expect(columnKeys.some((key) => key?.startsWith('raw:') === true)).toBe(false);

    const other = expectDefined(settings.projects.statuses[1]);
    expectDefined(
      host.querySelector<HTMLButtonElement>(
        `.abyss-project-status-filter[data-status-key="id:${other.id}"]`,
      ),
    ).click();
    expect(kanban.hiddenStatuses).toContain(`id:${other.id}`);
    expect(settings.projects.table.hiddenStatuses).not.toContain(`id:${other.id}`);
  });

  it.each([false, true])(
    'edits configured date preferences with existing alias=%s',
    async (existing) => {
      const { host, settings, view } = mountView();
      settings.projects.propertyDefinitions['property:Novel'] = { type: 'date' };
      if (existing) settings.projects.table.columns.push({ id: 'property:NOVEL', visible: true });
      view.refreshFields();
      const show = renderShownMenuInDocument();
      expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
      expectDefined(
        viewOptionRow(host, 'Table').querySelector<HTMLButtonElement>('.abyss-view-state-row-main'),
      ).click();
      const columns = viewOptionRow(host, 'Columns');
      expectDefined(columns.querySelector<HTMLButtonElement>('.abyss-view-state-row-main')).click();
      expectDefined(
        optionRow(columns, 'Novel').querySelector<HTMLButtonElement>(
          '.abyss-view-state-option-action',
        ),
      ).click();
      clickRenderedMenuItem(lastShownMenu(show), 'Raw');
      await flushMicrotasks();
      expect(
        settings.projects.table.columns.filter(({ id }) => id.toLowerCase() === 'property:novel'),
      ).toEqual([
        {
          id: existing ? 'property:NOVEL' : 'property:Novel',
          visible: existing,
          dateDisplay: 'raw',
        },
      ]);
      if (existing) {
        expectDefined(
          columns.querySelector<HTMLButtonElement>('[aria-label="Move Novel up"]'),
        ).click();
        await flushMicrotasks();
        const ids = settings.projects.table.columns.map(({ id }) => id);
        expect(ids.indexOf('property:NOVEL')).toBeLessThan(ids.indexOf('end'));
      }
    },
  );

  it.each(['Table', 'Kanban', 'Timeline'] as const)(
    'toggles the existing case-equivalent %s preference instead of duplicating it',
    async (mode) => {
      const { host, settings, view } = mountView();
      settings.projects.propertyDefinitions['property:Novel'] = { type: 'text' };
      settings.projects.table.columns.push({
        id: 'property:NOVEL',
        visible: false,
        label: 'Alias',
      });
      settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
      settings.projects.kanban.fields.push({
        id: 'property:NOVEL',
        visible: false,
        label: 'Alias',
      });
      settings.projects.timeline = buildDefaultProjectTimelineSettings(settings.projects.table);
      settings.projects.timeline.fields?.push({
        id: 'property:NOVEL',
        visible: false,
        label: 'Alias',
      });
      view.refreshFields();
      clickView(host, mode);
      expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
      const row = { Table: 'Columns', Kanban: 'Card fields', Timeline: 'Metadata fields' }[mode];
      chooseViewOption(host, row, 'Alias');
      await flushMicrotasks();
      const columns = {
        Table: settings.projects.table.columns,
        Kanban: settings.projects.kanban.fields,
        Timeline: settings.projects.timeline.fields,
      }[mode];
      expect(columns?.filter(({ id }) => id.toLowerCase() === 'property:novel')).toEqual([
        { id: 'property:NOVEL', visible: true, label: 'Alias' },
      ]);
    },
  );

  it.each(['Table', 'Kanban', 'Timeline'] as const)(
    'keeps authoritative stale references non-operative in %s after restart',
    (mode) => {
      const settings = structuredClone(DEFAULT_SETTINGS);
      settings.projects.propertyDefinitionsVersion = 1;
      settings.projects.table.columns.push({ id: 'property:Removed', visible: true });
      settings.projects.table.groupBy = 'property:Removed';
      settings.projects.table.sortBy = { field: 'property:Removed', dir: 'desc' };
      settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
      settings.projects.kanban.fields.push({ id: 'property:Removed', visible: true });
      settings.projects.timeline = buildDefaultProjectTimelineSettings(settings.projects.table);
      settings.projects.timeline.fields?.push({ id: 'property:Removed', visible: true });
      const stale = structuredClone(settings.projects);
      const { host } = mountView(
        [
          project({
            frontmatter: {
              start: '2026-09-01',
              end: '2026-09-03',
              Removed: 'deleted-schema-value',
            },
          }),
        ],
        { settings, catalog: catalog([{ name: 'Removed', type: 'text' }]) },
      );
      clickView(host, mode);
      const surface = {
        Table: '.abyss-project-table',
        Kanban: '.abyss-project-kanban',
        Timeline: '.abyss-project-timeline',
      }[mode];
      expect(host.querySelector(`${surface} [data-column-id="property:Removed"]`)).toBeNull();
      expect(
        Array.from(
          host.querySelectorAll(`${surface} .abyss-projects-group-label`),
          ({ textContent }) => textContent,
        ).join('|'),
      ).not.toContain('deleted-schema-value');
      expect(settings.projects.table).toEqual(stale.table);
      expect(settings.projects.kanban.fields).toEqual(expectDefined(stale.kanban).fields);
      expect(settings.projects.timeline.fields).toEqual(expectDefined(stale.timeline).fields);
    },
  );

  it.each(['Table', 'Kanban', 'Timeline'] as const)(
    'uses configured schema for %s choices independently of table membership',
    async (mode) => {
      const { host, settings, view } = mountView(undefined, {
        catalog: catalog([{ name: 'VaultOnly', type: 'text' }]),
      });
      settings.projects.propertyDefinitions['property:Novel'] = { type: 'text' };
      settings.projects.table.columns.push(
        { id: 'property:Dangling', visible: false },
        { id: 'property:Budget', visible: false },
      );
      view.refreshFields();
      clickView(host, mode);
      expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
      const labels = (rowLabel: string): string[] => {
        const row = viewOptionRow(host, rowLabel);
        expectDefined(row.querySelector<HTMLButtonElement>('.abyss-view-state-row-main')).click();
        return Array.from(
          row.querySelectorAll<HTMLElement>('.abyss-view-state-option-label'),
          ({ textContent }) => textContent.trim(),
        );
      };
      const group = labels('Group by');
      expect(group).toContain('Novel');
      expect(group).toContain('Budget');
      expect(group).not.toContain('VaultOnly');
      expect(group).not.toContain('Dangling');
      expect(group).not.toContain('Time');
      const sort = labels('Sort by');
      expect(sort).toContain('Novel');
      expect(sort).not.toContain('VaultOnly');
      expect(sort).not.toContain('Dangling');
      expect(sort).toContain('Time');
      if (mode === 'Table') {
        labels('Table');
        expect(labels('Columns')).toContain('Novel');
        expect(settings.projects.table.columns.some(({ id }) => id === 'property:Novel')).toBe(
          false,
        );
        chooseViewOption(host, 'Columns', 'Novel');
        await flushMicrotasks();
        expect(settings.projects.table.columns).toContainEqual({
          id: 'property:Novel',
          visible: true,
        });
      } else {
        labels(mode);
        const cards = labels(mode === 'Kanban' ? 'Card fields' : 'Metadata fields');
        expect(cards).toContain('Novel');
        expect(cards).not.toContain('VaultOnly');
        expect(cards).not.toContain('Dangling');
        for (const reserved of ['Name', 'Description', 'Progress', 'Time'])
          expect(cards).not.toContain(reserved);
      }
    },
  );

  it.each([
    ['case-equivalent', 'Novel', 'NOVEL'],
    ['Unicode-equivalent', 'Café', 'Cafe\u0301'],
  ] as const)(
    'resolves %s saved organization aliases in every overview option surface',
    async (_equivalence, configuredName, savedName) => {
      const settings = structuredClone(DEFAULT_SETTINGS);
      const configuredId = `property:${configuredName}`;
      const savedId = `property:${savedName}`;
      settings.projects.propertyDefinitions[configuredId] = { type: 'text' };
      settings.projects.table.groupBy = savedId;
      settings.projects.table.sortBy = { field: savedId, dir: 'asc' };
      settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
      settings.projects.timeline = buildDefaultProjectTimelineSettings(settings.projects.table);
      const { host } = mountView(undefined, { settings });

      for (const mode of ['Table', 'Kanban', 'Timeline'] as const) {
        clickView(host, mode);
        expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
        const group = viewOptionRow(host, 'Group by');
        const sort = viewOptionRow(host, 'Sort by');
        expect(group.querySelector('.abyss-view-state-row-value')?.textContent).toBe(
          configuredName,
        );
        expect(sort.querySelector('.abyss-view-state-row-value')?.textContent).toBe(
          `${configuredName} ↑`,
        );

        expectDefined(group.querySelector<HTMLButtonElement>('.abyss-view-state-row-main')).click();
        const activeGroup = Array.from(
          group.querySelectorAll<HTMLButtonElement>(
            '.abyss-view-state-option[aria-pressed="true"]',
          ),
        );
        expect(activeGroup).toHaveLength(1);
        expect(activeGroup[0]?.querySelector('.abyss-view-state-option-label')?.textContent).toBe(
          configuredName,
        );

        expectDefined(sort.querySelector<HTMLButtonElement>('.abyss-view-state-row-main')).click();
        const activeSort = Array.from(
          sort.querySelectorAll<HTMLButtonElement>('.abyss-view-state-option[aria-pressed="true"]'),
        );
        expect(activeSort).toHaveLength(1);
        expect(activeSort[0]?.querySelector('.abyss-view-state-option-label')?.textContent).toBe(
          `${configuredName} ↑`,
        );

        const organization = organizationSettings(settings.projects, mode);
        expect(organization.groupBy).toBe(savedId);
        expect(organization.sortBy).toEqual({ field: savedId, dir: 'asc' });
        expectDefined(activeSort[0]).click();
        await flushMicrotasks();
        expect(organization.sortBy).toEqual({ field: configuredId, dir: 'desc' });
        expect(
          viewOptionRow(host, 'Sort by').querySelector('.abyss-view-state-row-value')?.textContent,
        ).toBe(`${configuredName} ↓`);
        expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
      }
    },
  );

  it('offers Time for sorting but never for grouping on any overview surface', () => {
    const { host } = mountView();
    const optionLabels = (rowLabel: string): string[] => {
      if (host.querySelector('.abyss-view-state-popover') === null) {
        expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
      }
      const row = viewOptionRow(host, rowLabel);
      expectDefined(row.querySelector<HTMLButtonElement>('.abyss-view-state-row-main')).click();
      return Array.from(row.querySelectorAll<HTMLElement>('.abyss-view-state-option-label')).map(
        ({ textContent }) => textContent,
      );
    };
    const closePopover = (): void => {
      expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
    };

    for (const mode of ['Table', 'Kanban', 'Timeline'] as const) {
      clickView(host, mode);
      expect(optionLabels('Group by'), `${mode} Group by`).not.toContain('Time');
      expect(optionLabels('Sort by').join('|'), `${mode} Sort by`).toContain('Time');
      closePopover();
    }
  });

  it('updates successive board grouping and sort direction choices in one popover', async () => {
    const { host, settings } = mountView();
    const tableGroup = settings.projects.table.groupBy;
    const tableSort = { ...settings.projects.table.sortBy };
    clickView(host, 'Kanban');

    const trigger = expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn'));
    trigger.click();
    const popover = expectDefined(host.querySelector<HTMLElement>('.abyss-view-state-popover'));
    chooseViewOption(host, 'Group by', 'Budget');
    await flushMicrotasks();
    expect(host.querySelector('.abyss-view-state-popover')).toBe(popover);
    expect(
      viewOptionRow(popover, 'Group by').querySelector('.abyss-view-state-row-value')?.textContent,
    ).toBe('Budget');
    const openedKanban = expectDefined(settings.projects.kanban);
    settings.projects.kanban = structuredClone(openedKanban);
    chooseViewOption(host, 'Sort by', 'End');
    await flushMicrotasks();
    expect(host.querySelector('.abyss-view-state-popover')).toBe(popover);
    expect(
      viewOptionRow(popover, 'Sort by').querySelector('.abyss-view-state-row-value')?.textContent,
    ).toBe('End ↑');
    chooseViewOption(host, 'Sort by', 'End ↑');
    await flushMicrotasks();

    const kanban = expectDefined(settings.projects.kanban);
    expect(kanban.groupBy).toBe('property:Budget');
    expect(kanban.sortBy).toEqual({ field: 'end', dir: 'desc' });
    expect(openedKanban.sortBy).toEqual({ field: 'start', dir: 'asc' });
    expect(
      viewOptionRow(popover, 'Sort by').querySelector('.abyss-view-state-row-value')?.textContent,
    ).toBe('End ↓');
    expect(settings.projects.table.groupBy).toBe(tableGroup);
    expect(settings.projects.table.sortBy).toEqual(tableSort);
  });

  it('offers the table group catalog once while keeping card-field exclusions card-only', () => {
    const { host, settings } = mountView();
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    clickView(host, 'Kanban');
    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
    const group = viewOptionRow(host, 'Group by');
    expectDefined(group.querySelector<HTMLButtonElement>('.abyss-view-state-row-main')).click();
    const labels = Array.from(
      group.querySelectorAll<HTMLElement>('.abyss-view-state-option-label'),
      ({ textContent }) => textContent.trim(),
    );

    expect(labels.filter((label) => label === 'Status columns')).toHaveLength(1);
    expect(labels).toEqual(
      expect.arrayContaining(['Name', 'Progress', 'Description', 'Budget', 'Status columns']),
    );
  });

  it('synchronizes an open table menu from the current replaced view state', async () => {
    const { host, settings } = mountView();
    settings.projects.table.columns.push({ id: 'property:Budget', visible: true });
    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
    const popover = expectDefined(host.querySelector<HTMLElement>('.abyss-view-state-popover'));
    const openedTable = settings.projects.table;
    settings.projects.table = structuredClone(openedTable);

    chooseViewOption(host, 'Group by', 'Budget');
    await flushMicrotasks();

    expect(settings.projects.table.groupBy).toBe('property:Budget');
    expect(openedTable.groupBy).toBe('status');
    expect(host.querySelector('.abyss-view-state-popover')).toBe(popover);
    expect(
      viewOptionRow(popover, 'Group by').querySelector('.abyss-view-state-row-value')?.textContent,
    ).toBe('Budget');
    expect(
      optionRow(viewOptionRow(popover, 'Columns'), 'Budget')
        .querySelector<HTMLButtonElement>('.abyss-view-state-option')
        ?.getAttribute('aria-pressed'),
    ).toBe('true');
    expect(popover.querySelector('.abyss-view-state-reset-btn')).not.toBeNull();
  });

  it('closes the options popover when resetting a customized view', () => {
    const { host, settings } = mountView();
    settings.projects.table.groupBy = 'none';
    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();

    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-reset-btn')).click();

    expect(host.querySelector('.abyss-view-state-popover')).toBeNull();
    expect(settings.projects.table.groupBy).toBe('status');
  });

  it('offers Kanban reset without a customization dot and restores seeded Manual order', () => {
    const planned = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const a = project({ path: 'Projects/A.md', name: 'A' });
    const b = project({ path: 'Projects/B.md', name: 'B' });
    const { host, view, settings } = mountView([a, b]);
    settings.projects.table.sortBy = { field: 'none', dir: 'asc' };
    clickView(host, 'Kanban');
    const kanban = expectDefined(settings.projects.kanban);
    kanban.manualOrder[`id:${planned.id}`] = ['Projects/B.md', 'Projects/A.md'];
    view.refreshFields();
    const viewOptions = expectDefined(
      host.querySelector<HTMLButtonElement>('.abyss-view-state-btn'),
    );

    expect(viewOptions.classList.contains('abyss-view-state-btn--active')).toBe(false);
    viewOptions.click();
    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-reset-btn')).click();

    expect(settings.projects.kanban?.sortBy).toEqual({ field: 'none', dir: 'asc' });
    expect(settings.projects.kanban?.manualOrder[`id:${planned.id}`]).toEqual([
      'Projects/A.md',
      'Projects/B.md',
    ]);
    expect(
      Array.from(
        host.querySelectorAll<HTMLElement>('.abyss-project-kanban-card'),
        (card) => card.dataset['projectPath'],
      ),
    ).toEqual(['Projects/A.md', 'Projects/B.md']);
    expect(viewOptions.classList.contains('abyss-view-state-btn--active')).toBe(false);
  });

  it('drags the full card and title, excludes protected controls, and retains card identity', async () => {
    const planned = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const active = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
    const source = project({
      path: 'Projects/A.md',
      frontmatter: { status: planned.name, start: '2026-09-01', end: '2026-09-30' },
      statusId: planned.id,
    });
    const target = project({
      path: 'Projects/B.md',
      name: 'B',
      frontmatter: { status: active.name, start: '2026-09-01', end: '2026-09-30' },
      statusId: active.id,
    });
    const openProject = vi.fn();
    const { host, settings, applyEdits } = mountView([source, target], { openProject });
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.sortBy = { field: 'none', dir: 'asc' };
    clickView(host, 'Kanban');
    const card = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/A.md"]',
      ),
    );
    const original = card;
    const title = expectDefined(card.querySelector<HTMLButtonElement>('.abyss-project-table-name'));
    const data = transfer();

    const protectedControl = card.createEl('button', { attr: { type: 'button' } });
    const protectedStart = dragEvent('dragstart', data);
    protectedControl.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    card.dispatchEvent(protectedStart);
    expect(protectedStart.defaultPrevented).toBe(true);

    title.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    title.dispatchEvent(dragEvent('dragstart', data));
    expect(card.classList.contains('is-dragging')).toBe(true);
    expect(data.types).toEqual(['application/x-abyss-project-kanban-card']);
    const targetColumn = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${active.id}"]`,
      ),
    );
    targetColumn.dispatchEvent(dragEvent('dragover', data));
    expect(targetColumn.classList.contains('is-drop-target')).toBe(true);
    targetColumn.dispatchEvent(dragEvent('drop', data));
    title.click();
    expect(openProject).not.toHaveBeenCalled();
    await flushMicrotasks();

    expect(applyEdits).toHaveBeenCalledOnce();
    expect(applyEdits.mock.calls[0]?.[0]).toMatchObject([
      { path: 'Projects/A.md', value: active.name, expectedValue: planned.name },
    ]);
    expect(
      host.querySelector('.abyss-project-kanban-card[data-project-path="Projects/A.md"]'),
    ).toBe(original);
    expect(original.closest('.abyss-project-kanban-column')?.getAttribute('data-status-key')).toBe(
      `id:${active.id}`,
    );
    expect(host.querySelector('.is-drop-target, .is-dragging')).toBeNull();
  });

  it('does not suppress a later intentional title click when no post-drag click fired', async () => {
    const sourceStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const targetStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
    const openProject = vi.fn();
    const { host, settings } = mountView(
      [
        project({
          frontmatter: { status: sourceStatus.name },
          statusId: sourceStatus.id,
        }),
      ],
      { openProject },
    );
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    clickView(host, 'Kanban');
    const card = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-card'));
    const data = transfer();
    card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    card.dispatchEvent(dragEvent('dragstart', data));
    expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${targetStatus.id}"]`,
      ),
    ).dispatchEvent(dragEvent('drop', data));
    await flushMicrotasks();
    const title = expectDefined(card.querySelector<HTMLButtonElement>('.abyss-project-table-name'));

    title.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    title.click();

    expect(openProject).toHaveBeenCalledOnce();
  });

  it('arms over an old range and accepts a bubbling text-node dragstart', () => {
    const openProject = vi.fn();
    const { host } = mountView(undefined, { openProject });
    clickView(host, 'Kanban');
    const card = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-card'));
    const start = expectDefined(
      card.querySelector<HTMLElement>('.abyss-project-table-cell[data-column-id="start"]'),
    );
    const text = prettyDateTextNode(start);
    const selection = expectDefined(activeDocument.defaultView?.getSelection());
    start.click();
    expect(start.classList.contains('is-selected')).toBe(true);
    selection.removeAllRanges();
    const range = activeDocument.createRange();
    range.selectNodeContents(start);
    selection.addRange(range);
    expect(selection.toString().length).toBeGreaterThan(0);

    const pointerdown = new PointerEvent('pointerdown', {
      bubbles: true,
      button: 0,
      pointerId: 7,
    });
    start.dispatchEvent(pointerdown);

    expect(pointerdown.defaultPrevented).toBe(false);
    expect(selection.toString()).toBe('');
    expect(start.classList.contains('is-selected')).toBe(true);
    expect(card.classList.contains('is-drag-armed')).toBe(true);
    const thresholdRange = activeDocument.createRange();
    thresholdRange.selectNodeContents(start);
    selection.addRange(thresholdRange);
    expect(selection.toString().length).toBeGreaterThan(0);
    const data = transfer();
    const drag = dragEvent('dragstart', data);
    text.dispatchEvent(drag);

    expect(drag.defaultPrevented).toBe(false);
    expect(data.types).toEqual(['application/x-abyss-project-kanban-card']);
    expect(selection.toString()).toBe('');
    expect(card.querySelector('.is-selected')).toBeNull();
    expect(card.classList.contains('is-drag-armed')).toBe(false);
    expect(card.classList.contains('is-dragging')).toBe(true);
    expect(
      host.querySelector('.abyss-projects-table')?.classList.contains('is-project-dragging'),
    ).toBe(true);
    activeDocument.dispatchEvent(
      new PointerEvent('pointercancel', { bubbles: true, pointerId: 7 }),
    );
    expect(card.classList.contains('is-dragging')).toBe(true);

    activeDocument.defaultView?.dispatchEvent(new Event('blur'));
    expect(card.classList.contains('is-dragging')).toBe(false);
    expect(
      host.querySelector('.abyss-projects-table')?.classList.contains('is-project-dragging'),
    ).toBe(false);
    expect(activeDocument.querySelector('.abyss-project-kanban-drag-image')).toBeNull();
    const title = expectDefined(card.querySelector<HTMLButtonElement>('.abyss-project-table-name'));
    title.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 8 }),
    );
    activeDocument.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 8 }));
    title.click();
    expect(openProject).toHaveBeenCalledOnce();

    card.dispatchEvent(dragEvent('dragend', data));
    expect(host.querySelector('.is-dragging, .is-drop-target')).toBeNull();
  });

  it('disarms a provisional gesture on pointerup, pointercancel, and window blur', () => {
    const { host } = mountView();
    clickView(host, 'Kanban');
    const card = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-card'));
    const start = expectDefined(
      card.querySelector<HTMLElement>('.abyss-project-table-cell[data-column-id="start"]'),
    );
    const text = prettyDateTextNode(start);

    start.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 11 }),
    );
    expect(card.classList.contains('is-drag-armed')).toBe(true);
    activeDocument.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 99 }));
    expect(card.classList.contains('is-drag-armed')).toBe(true);
    activeDocument.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 11 }));
    expect(card.classList.contains('is-drag-armed')).toBe(false);
    const staleAfterUp = dragEvent('dragstart', transfer());
    text.dispatchEvent(staleAfterUp);
    expect(staleAfterUp.defaultPrevented).toBe(true);

    start.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 12 }),
    );
    activeDocument.dispatchEvent(
      new PointerEvent('pointercancel', { bubbles: true, pointerId: 12 }),
    );
    expect(card.classList.contains('is-drag-armed')).toBe(false);
    const staleAfterCancel = dragEvent('dragstart', transfer());
    text.dispatchEvent(staleAfterCancel);
    expect(staleAfterCancel.defaultPrevented).toBe(true);

    start.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 13 }),
    );
    activeDocument.defaultView?.dispatchEvent(new Event('blur'));
    expect(card.classList.contains('is-drag-armed')).toBe(false);
    const staleAfterBlur = dragEvent('dragstart', transfer());
    text.dispatchEvent(staleAfterBlur);
    expect(staleAfterBlur.defaultPrevented).toBe(true);
  });

  it('keeps label and padding gestures from retargeting focus through the card', () => {
    const { host } = mountView();
    clickView(host, 'Kanban');
    const card = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-card'));
    const label = expectDefined(
      card.querySelector<HTMLElement>('.abyss-project-kanban-field-label'),
    );

    expect(card.getAttribute('tabindex')).toBe('0');
    label.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 14 }),
    );
    expect(card.hasAttribute('tabindex')).toBe(false);
    activeDocument.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 14 }));
    expect(card.getAttribute('tabindex')).toBe('0');
    label.click();
    expect(card.classList.contains('is-selected')).toBe(true);

    card.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 15 }),
    );
    expect(card.hasAttribute('tabindex')).toBe(false);
    const data = transfer();
    card.dispatchEvent(dragEvent('dragstart', data));
    expect(card.getAttribute('tabindex')).toBe('0');
    card.dispatchEvent(dragEvent('dragend', data));
  });

  it.each([
    [
      'Table',
      '.abyss-project-table-cell[data-column-id="start"]',
      '.abyss-project-table-scroll',
      '.abyss-project-table-scroll',
    ],
    [
      'Kanban',
      '.abyss-project-kanban-cell[data-column-id="start"]',
      '.abyss-project-kanban-column-body',
      '.abyss-project-kanban-scroll',
    ],
    [
      'Timeline',
      '.abyss-project-timeline-cell[data-column-id="start"]',
      '.abyss-project-timeline-scroll',
      '.abyss-project-timeline-scroll',
    ],
  ] as const)(
    'clears the %s logical and DOM selection when its blank canvas is clicked',
    (mode, cellSelector, backgroundSelector, focusSelector) => {
      const { host, view, applyEdits } = mountView();
      clickView(host, mode);
      const cell = expectDefined(host.querySelector<HTMLElement>(cellSelector));
      const background = expectDefined(host.querySelector<HTMLElement>(backgroundSelector));
      cell.click();

      expect(cell.classList.contains('is-selected')).toBe(true);
      expect(view.selectedProjectPath()).toBe('Projects/A.md');
      background.click();

      expect(host.querySelector('.abyss-project-table-cell.is-selected')).toBeNull();
      expect(host.querySelector('.abyss-project-table-cell.is-selection-focus')).toBeNull();
      expect(host.querySelector('.abyss-project-kanban-card.is-selected')).toBeNull();
      expect(host.querySelector('.abyss-project-timeline-row.is-selected')).toBeNull();
      expect(view.selectedProjectPath()).toBeUndefined();
      expect(activeDocument.activeElement).toBe(
        expectDefined(host.querySelector<HTMLElement>(focusSelector)),
      );
      expect(applyEdits).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      'Table',
      '.abyss-project-table-cell[data-column-id="start"]',
      '.abyss-project-table-scroll',
      '.abyss-project-table-scroll',
    ],
    [
      'Kanban',
      '.abyss-project-kanban-cell[data-column-id="start"]',
      '.abyss-project-kanban-column-body',
      '.abyss-project-kanban-scroll',
    ],
    [
      'Timeline',
      '.abyss-project-timeline-cell[data-column-id="start"]',
      '.abyss-project-timeline-scroll',
      '.abyss-project-timeline-scroll',
    ],
  ] as const)(
    'saves a dirty %s editor before blank canvas clears selection and focuses its visible surface',
    async (mode, cellSelector, backgroundSelector, focusSelector) => {
      const { host, applyEdits } = mountView();
      clickView(host, mode);
      const start = expectDefined(host.querySelector<HTMLElement>(cellSelector));
      const background = expectDefined(host.querySelector<HTMLElement>(backgroundSelector));
      start.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      const input = expectDefined(start.querySelector<HTMLInputElement>('input[type="date"]'));
      input.value = '2026-09-02';
      input.dispatchEvent(new Event('input', { bubbles: true }));

      background.click();
      await flushMicrotasks();

      expect(applyEdits).toHaveBeenCalledOnce();
      expect(host.querySelector('.abyss-project-cell-editor')).toBeNull();
      expect(host.querySelector('.abyss-project-table-cell.is-selected')).toBeNull();
      expect(background.ownerDocument.activeElement).toBe(
        expectDefined(host.querySelector<HTMLElement>(focusSelector)),
      );
    },
  );

  it('clears selection from a project surface mounted in a popout realm', () => {
    const frame = activeDocument.body.createEl('iframe');
    const ownerDocument = expectDefined(frame.contentDocument);
    const ownerWindow = expectDefined(frame.contentWindow) as Window & typeof window;
    installObsidianDomExtensions(ownerWindow);
    const host = ownerDocument.body.createDiv();
    const { view, applyEdits } = mountView(undefined, {}, host);
    clickView(host, 'Kanban');
    const cell = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-kanban-cell[data-column-id="start"]'),
    );
    const background = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-kanban-column-body'),
    );
    const board = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-scroll'));
    const internals = view as unknown as {
      readonly kanbanView_abyssPrivate: {
        renderedCells(): ReadonlyArray<{
          readonly element: HTMLElement;
          readonly field: { readonly id: string };
        }>;
      };
      selectCell_abyssPrivate(cell: unknown, extend: boolean): void;
    };
    const rendered = expectDefined(
      internals.kanbanView_abyssPrivate.renderedCells().find(({ field }) => field.id === 'start'),
    );
    internals.selectCell_abyssPrivate(rendered, false);

    expect(cell).not.toBeInstanceOf(HTMLElement);
    expect(cell.classList.contains('is-selected')).toBe(true);
    background.click();

    expect(view.selectedProjectPath()).toBeUndefined();
    expect(host.querySelector('.abyss-project-table-cell.is-selected')).toBeNull();
    expect(ownerDocument.activeElement).toBe(board);
    expect(applyEdits).not.toHaveBeenCalled();
  });

  it('keeps a failed editor and its selection when blank canvas commit is rejected', async () => {
    const applyEdits = vi.fn().mockRejectedValue(new ProjectEditValidationError('Conflict'));
    const { host } = mountView(undefined, { applyEdits });
    const start = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-table-cell[data-column-id="start"]'),
    );
    const background = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-table-scroll'),
    );
    start.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const input = expectDefined(start.querySelector<HTMLInputElement>('input[type="date"]'));
    input.value = '2026-09-02';
    input.dispatchEvent(new Event('input', { bubbles: true }));

    background.click();
    await flushMicrotasks();

    expect(applyEdits).toHaveBeenCalledOnce();
    expect(host.querySelector('.abyss-project-cell-editor')).not.toBeNull();
    expect(start.classList.contains('is-selected')).toBe(true);
    expect(activeDocument.activeElement).toBe(input);
    expect(host.querySelector('.abyss-project-editor-error')?.textContent).toContain('Conflict');
  });

  it('leaves protected links and editors alone while preserving plain title and metadata clicks', () => {
    const openProject = vi.fn();
    const { host } = mountView(undefined, { openProject });
    clickView(host, 'Kanban');
    const card = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-card'));
    const title = expectDefined(card.querySelector<HTMLButtonElement>('.abyss-project-table-name'));
    const start = expectDefined(
      card.querySelector<HTMLElement>('.abyss-project-table-cell[data-column-id="start"]'),
    );
    const end = expectDefined(
      card.querySelector<HTMLElement>('.abyss-project-table-cell[data-column-id="end"]'),
    );
    const selection = expectDefined(activeDocument.defaultView?.getSelection());
    const range = activeDocument.createRange();
    range.selectNodeContents(start);
    selection.addRange(range);
    const selectedText = selection.toString();
    const anchor = card.createEl('a', { text: 'Reference', href: '#reference' });
    const checkbox = card.createEl('input', { attr: { type: 'checkbox' } });
    const remove = card.createEl('button', { attr: { type: 'button' }, text: 'Remove' });
    const select = card.createEl('select');
    select.createEl('option', { text: 'Option' });
    const textarea = card.createEl('textarea');
    const editor = card.createDiv({ cls: 'abyss-project-cell-editor' });
    const editorSurface = editor.createDiv({ text: 'Editor surface' });

    anchor.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 20 }),
    );
    expect(selection.toString()).toBe(selectedText);
    expect(card.classList.contains('is-drag-armed')).toBe(false);
    const anchorDrag = dragEvent('dragstart', transfer());
    anchor.dispatchEvent(anchorDrag);
    expect(anchorDrag.defaultPrevented).toBe(true);

    selection.removeAllRanges();
    for (const protectedSurface of [checkbox, remove, select, textarea, editorSurface]) {
      protectedSurface.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 21 }),
      );
      expect(card.classList.contains('is-drag-armed')).toBe(false);
      const protectedDrag = dragEvent('dragstart', transfer());
      protectedSurface.dispatchEvent(protectedDrag);
      expect(protectedDrag.defaultPrevented).toBe(true);
    }

    title.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 22 }),
    );
    activeDocument.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 22 }));
    title.click();
    expect(openProject).toHaveBeenCalledOnce();
    expect(card.classList.contains('is-drag-armed')).toBe(false);

    start.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 23 }),
    );
    activeDocument.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 23 }));
    start.click();
    expect(start.classList.contains('is-selected')).toBe(true);
    expect(card.classList.contains('is-selected')).toBe(true);
    end.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    expect(start.classList.contains('is-selected')).toBe(true);
    expect(end.classList.contains('is-selected')).toBe(true);
    expect(checkbox.checked).toBe(false);
    checkbox.click();
    expect(checkbox.checked).toBe(true);
  });

  it('releases provisional state on missing transfer, capture failure, Escape, and destroy', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { host, view } = mountView();
    clickView(host, 'Kanban');
    const card = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-card'));
    const start = expectDefined(
      card.querySelector<HTMLElement>('.abyss-project-table-cell[data-column-id="start"]'),
    );
    const text = prettyDateTextNode(start);

    start.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 31 }),
    );
    const missingTransfer = new MouseEvent('dragstart', { bubbles: true, cancelable: true });
    text.dispatchEvent(missingTransfer);
    expect(missingTransfer.defaultPrevented).toBe(true);
    expect(card.classList.contains('is-drag-armed')).toBe(false);
    expect(card.getAttribute('tabindex')).toBe('0');

    card.dataset['projectPath'] = 'Projects/Stale.md';
    start.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 32 }),
    );
    const captureFailure = dragEvent('dragstart', transfer());
    text.dispatchEvent(captureFailure);
    expect(captureFailure.defaultPrevented).toBe(true);
    expect(card.classList.contains('is-drag-armed')).toBe(false);
    expect(card.classList.contains('is-dragging')).toBe(false);
    expect(activeDocument.querySelector('.abyss-project-kanban-drag-image')).toBeNull();
    expect(card.getAttribute('tabindex')).toBe('0');

    card.dataset['projectPath'] = 'Projects/A.md';
    const setupFailureData = transfer();
    const dragImageFailure = new Error('Could not install drag image');
    setupFailureData.setDragImage = vi.fn(() => {
      throw dragImageFailure;
    });
    start.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 33 }),
    );
    const setupFailure = dragEvent('dragstart', setupFailureData);
    text.dispatchEvent(setupFailure);
    expect(setupFailure.defaultPrevented).toBe(true);
    expect(card.classList.contains('is-drag-armed')).toBe(false);
    expect(card.classList.contains('is-dragging')).toBe(false);
    expect(activeDocument.querySelector('.abyss-project-kanban-drag-image')).toBeNull();
    expect(card.getAttribute('tabindex')).toBe('0');

    start.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 34 }),
    );
    activeDocument.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(card.classList.contains('is-drag-armed')).toBe(false);
    expect(card.getAttribute('tabindex')).toBe('0');

    start.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 35 }),
    );
    expect(card.classList.contains('is-drag-armed')).toBe(true);
    view.destroy();
    mounted.delete(view);
    expect(card.classList.contains('is-drag-armed')).toBe(false);
    expect(card.getAttribute('tabindex')).toBe('0');
    // The capture failure and the setup failure each log once; a missing transfer does not.
    expect(log).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenNthCalledWith(1, '[abyss-tasks] Could not move project card', {
      cause: objectMatching<Error>({
        name: 'Error',
        message: 'Project card is no longer available',
      }),
    });
    expect(log).toHaveBeenNthCalledWith(2, '[abyss-tasks] Could not move project card', {
      cause: dragImageFailure,
    });
  });

  it('keeps a re-entered collapsed target through an ambiguous stale leave and drops there', async () => {
    vi.useFakeTimers();
    const sourceStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const collapsedStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
    const expandedStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[2]);
    const { host, settings, applyEdits } = mountView([
      project({
        statusId: sourceStatus.id,
        frontmatter: { status: sourceStatus.name },
      }),
    ]);
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.collapsedColumns = [`id:${collapsedStatus.id}`];
    clickView(host, 'Kanban');
    const card = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-card'));
    const collapsed = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${collapsedStatus.id}"]`,
      ),
    );
    const expanded = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${expandedStatus.id}"]`,
      ),
    );
    const data = transfer();
    card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    card.dispatchEvent(dragEvent('dragstart', data));
    collapsed.dispatchEvent(dragEvent('dragover', data));
    vi.advanceTimersByTime(450);
    expect(host.querySelector('.abyss-project-kanban-hover-preview')).not.toBeNull();

    expanded.dispatchEvent(dragEvent('dragover', data));
    collapsed.dispatchEvent(dragEvent('dragover', data));
    expect(collapsed.classList.contains('is-drop-target')).toBe(true);
    const staleLeave = dragEvent('dragleave', data);
    Object.defineProperty(staleLeave, 'relatedTarget', { value: null });
    expanded.dispatchEvent(staleLeave);

    expect(collapsed.classList.contains('is-drop-target')).toBe(true);
    vi.advanceTimersByTime(450);
    const overlay = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-kanban-hover-preview'),
    );
    overlay.dispatchEvent(dragEvent('drop', data));
    await vi.runAllTimersAsync();

    expect(applyEdits).toHaveBeenCalledOnce();
    expect(applyEdits.mock.calls[0]?.[0]).toMatchObject([
      { path: 'Projects/A.md', value: collapsedStatus.name, expectedValue: sourceStatus.name },
    ]);
  });

  it('clears an ambiguous leave only after the document proves the drag is outside the board', () => {
    const sourceStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const targetStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
    const { host } = mountView([
      project({ statusId: sourceStatus.id, frontmatter: { status: sourceStatus.name } }),
    ]);
    clickView(host, 'Kanban');
    const card = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-card'));
    const target = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${targetStatus.id}"]`,
      ),
    );
    const data = transfer();
    card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    card.dispatchEvent(dragEvent('dragstart', data));
    target.dispatchEvent(dragEvent('dragover', data));
    const ambiguousLeave = dragEvent('dragleave', data);
    Object.defineProperty(ambiguousLeave, 'relatedTarget', { value: null });
    target.dispatchEvent(ambiguousLeave);
    expect(target.classList.contains('is-drop-target')).toBe(true);

    activeDocument.body.dispatchEvent(dragEvent('dragover', data));

    expect(target.classList.contains('is-drop-target')).toBe(false);
  });

  it.each([
    ['asc', 256, ['Projects/A.md', 'Projects/M.md', 'Projects/Z.md']],
    ['desc', 0, ['Projects/Z.md', 'Projects/M.md', 'Projects/A.md']],
  ] as const)(
    'previews the actual %s sorted landing independently of the hovered gap',
    async (dir, top, order) => {
      const planned = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
      const active = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
      const projects = ['Z', 'A', 'M'].map((name) => {
        const status = name === 'Z' ? planned : active;
        return project({
          path: `Projects/${name}.md`,
          name,
          statusId: status.id,
          frontmatter: { status: status.name },
        });
      });
      const frames: FrameRequestCallback[] = [];
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
        frames.push(callback);
        return frames.length;
      });
      const secondPath = `Projects/${dir === 'asc' ? 'M' : 'A'}.md`;
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: HTMLElement,
      ) {
        const status = this.closest<HTMLElement>('.abyss-project-kanban-column')?.dataset[
          'statusKey'
        ];
        const left = status === `id:${active.id}` ? 320 : 20;
        if (this.matches('.abyss-project-kanban-column'))
          return rectangle(left, 150, left + 240, 650);
        if (this.matches('.abyss-project-kanban-window'))
          return rectangle(left, 200, left + 240, 600);
        if (this.matches('.abyss-project-kanban-column-body'))
          return rectangle(left, 200, left + 240, 600);
        if (this.matches('.abyss-project-kanban-scroll')) return rectangle(20, 150, 600, 650);
        if (this.matches('.abyss-project-kanban-window-row')) return rectangle(0, 0, 240, 128);
        if (this.matches('.abyss-project-kanban-card')) {
          const second = this.dataset['projectPath'] === secondPath;
          const y = 200 + (second ? 128 : 0);
          return rectangle(left, y, left + 240, y + 120);
        }
        return rectangle(0, 0, 0, 0);
      });
      const { host, settings } = mountView(projects);
      settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
      settings.projects.kanban.fields = [];
      settings.projects.kanban.sortBy = { field: 'name', dir };
      clickView(host, 'Kanban');
      frames.splice(0).forEach((callback) => {
        callback(0);
      });
      const card = (name: string) =>
        expectDefined(
          host.querySelector<HTMLElement>(
            `.abyss-project-kanban-card[data-project-path="Projects/${name}.md"]`,
          ),
        );
      const source = card('Z');
      const data = transfer();
      source.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      source.dispatchEvent(dragEvent('dragstart', data));
      const point = { clientX: 400, clientY: dir === 'asc' ? 220 : 350 };
      card('A').dispatchEvent(dragEvent('dragover', data, point));
      const markerTop = () =>
        expectDefined(
          host.querySelector<HTMLElement>('.abyss-project-kanban-insertion-line'),
        ).style.getPropertyValue('--abyss-project-kanban-insertion-top');
      expect(markerTop()).toBe(`${top}px`);
      card('M').dispatchEvent(
        dragEvent('dragover', data, { clientX: 400, clientY: dir === 'asc' ? 430 : 300 }),
      );
      expect(markerTop()).toBe(`${top}px`);
      card('A').dispatchEvent(dragEvent('drop', data, point));
      await flushMicrotasks();
      const column = expectDefined(
        host.querySelector<HTMLElement>(
          `.abyss-project-kanban-column[data-status-key="id:${active.id}"]`,
        ),
      );
      expect(
        Array.from(
          column.querySelectorAll<HTMLElement>('.abyss-project-kanban-card'),
          (element) => element.dataset['projectPath'],
        ),
      ).toEqual(order);
    },
  );

  it.each([1000, 10000])(
    'holds a stationary drag over %s projects without another full plan',
    (count) => {
      const h = frameBoard(count);
      expect(h.planner).toHaveBeenCalledOnce();
      for (let frame = 0; frame < 60; frame++) h.frame();
      expect(h.planner).toHaveBeenCalledOnce();
      expect(h.host.querySelectorAll('.abyss-project-kanban-card').length).toBeLessThan(30);
    },
  );
  it.each(['data', 'settings', 'catalog', 'observation'] as const)(
    'invalidates %s publication while board rendering is deferred by the drag',
    (kind) => {
      const h = frameBoard();
      if (kind === 'data')
        h.view.update(
          h.projects.map((candidate) =>
            candidate.name === 'Z'
              ? { ...candidate, frontmatter: { status: 'changed' } }
              : candidate,
          ),
        );
      if (kind === 'settings') {
        expectDefined(h.settings.projects.kanban).sortBy.dir = 'desc';
        h.view.refreshFields();
      }
      if (kind === 'catalog') h.view.refreshFields();
      if (kind === 'observation')
        expectDefined(mutationSessions.get(h.view)).observe({
          path: 'Projects/Z.md',
          revision: 1,
          project: h.projects[0],
        });
      expect(h.source.isConnected).toBe(true);
      h.frame();
      expect(h.planner).toHaveBeenCalledTimes(2);
      if (kind === 'data' || kind === 'settings')
        expect(h.target.classList.contains('is-drop-disabled')).toBe(true);
      h.frame();
      expect(h.planner).toHaveBeenCalledTimes(2);
      if (kind === 'observation') {
        expectDefined(mutationSessions.get(h.view)).observe({
          path: 'Projects/Z.md',
          revision: 1,
          project: undefined,
        });
        h.frame();
        expect(h.planner).toHaveBeenCalledTimes(2);
      }
    },
  );
  it('refreshes measured marker bounds before replanning only a changed scroll target', () => {
    const h = frameBoard();
    h.setHeight(200);
    h.setOrigin(190);
    h.body.dispatchEvent(new Event('scroll'));
    h.frame();
    h.frame();
    expect(h.planner).toHaveBeenCalledOnce();
    expect(
      h.target
        .querySelector<HTMLElement>('.abyss-project-kanban-insertion-line')
        ?.style.getPropertyValue('--abyss-project-kanban-insertion-top'),
    ).toBe('400px');
    h.body.scrollTop = 200;
    h.body.dispatchEvent(new Event('scroll'));
    h.frame();
    expect(h.planner).toHaveBeenCalledTimes(2);
    h.frame();
    expect(h.planner).toHaveBeenCalledTimes(2);
  });
  it('never opens a known-stale delayed forecast after source invalidation', () => {
    vi.useFakeTimers();
    const h = frameBoard(2, true);
    vi.advanceTimersByTime(300);
    h.view.update(
      h.projects.map((candidate) =>
        candidate.name === 'Z' ? { ...candidate, frontmatter: { status: 'changed' } } : candidate,
      ),
    );
    vi.advanceTimersByTime(150);
    expect(h.host.querySelector('.abyss-project-kanban-hover-preview')).toBeNull();
    h.frame();
    vi.advanceTimersByTime(450);
    expect(h.host.querySelector('.abyss-project-kanban-hover-preview')).toBeNull();
    expect(h.planner).toHaveBeenCalledTimes(2);
  });

  it.each([1000, 10000])(
    'resolves a far-tail semantic hit without scanning %s groups each frame',
    (count) => {
      let reads = 0;
      const build = kanbanModel.buildProjectKanbanModel;
      vi.spyOn(kanbanModel, 'buildProjectKanbanModel').mockImplementation((input) => {
        const model = build(input);
        for (const column of model.columns)
          for (const group of column.groups) {
            const key = group.key;
            Object.defineProperty(group, 'key', {
              get() {
                reads++;
                return key;
              },
            });
          }
        return model;
      });
      const h = frameBoard(count, false, true);
      h.body.scrollTop = 1e9;
      h.frame();
      reads = 0;
      for (let frame = 0; frame < 60; frame++) h.frame();
      expect(h.planner).toHaveBeenCalledTimes(2);
      expect(reads).toBeLessThanOrEqual(60);
    },
  );

  it('replaces logical target groups when a populated group becomes empty-valued', () => {
    const h = frameBoard(2, false, true);
    h.source.dispatchEvent(dragEvent('dragend', transfer()));
    h.view.update(
      h.projects.map((candidate) =>
        candidate.name === 'Z'
          ? candidate
          : { ...candidate, frontmatter: { status: candidate.frontmatter['status'] } },
      ),
    );
    h.frame();
    const source = expectDefined(
      h.host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/Z.md"]',
      ),
    );
    const data = transfer();
    source.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    source.dispatchEvent(dragEvent('dragstart', data));
    h.target.dispatchEvent(dragEvent('dragover', data, { clientX: 400, clientY: 220 }));
    expect(h.planner.mock.lastCall?.[0].target.group).toMatchObject({
      key: 'empty',
      value: undefined,
    });
    expect(h.target.classList.contains('is-drop-target')).toBe(true);
  });

  it('places a lower-half card drop immediately after that card', () => {
    const status = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const projects = ['A', 'B', 'C'].map((name) =>
      project({
        path: `Projects/${name}.md`,
        name,
        statusId: status.id,
        frontmatter: { status: status.name },
      }),
    );
    const { host, settings } = mountView(projects);
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.sortBy = { field: 'none', dir: 'asc' };
    clickView(host, 'Kanban');
    const source = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/A.md"]',
      ),
    );
    const middle = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/B.md"]',
      ),
    );
    const last = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/C.md"]',
      ),
    );
    vi.spyOn(middle, 'getBoundingClientRect').mockReturnValue(rectangle(0, 0, 240, 100));
    const initialRect = middle.getBoundingClientRect();
    const data = transfer();
    source.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    source.dispatchEvent(dragEvent('dragstart', data));

    middle.dispatchEvent(dragEvent('dragover', data, { clientX: 120, clientY: 75 }));

    const line = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-kanban-insertion-line'),
    );
    expect(line.style.getPropertyValue('--abyss-project-kanban-insertion-top')).not.toBe('');
    expect(middle.getBoundingClientRect()).toEqual(initialRect);
    expect(line.parentElement?.classList.contains('abyss-project-kanban-window')).toBe(true);
    expect(line.style.getPropertyValue('--abyss-project-kanban-insertion-top')).toBe('192px');
    expect(last.closest('.abyss-project-kanban-window-row')?.previousElementSibling).toBe(
      middle.closest('.abyss-project-kanban-window-row'),
    );
  });

  it('renders a completed manual-only reorder immediately', async () => {
    const status = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const projects = ['A', 'B', 'C'].map((name) =>
      project({
        path: `Projects/${name}.md`,
        name,
        statusId: status.id,
        frontmatter: { status: status.name },
      }),
    );
    const { host, settings, applyEdits } = mountView(projects);
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.sortBy = { field: 'none', dir: 'asc' };
    clickView(host, 'Kanban');
    const cards = Array.from(host.querySelectorAll<HTMLElement>('.abyss-project-kanban-card'));
    const source = expectDefined(cards[1]);
    const target = expectDefined(cards[0]);
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(rectangle(0, 0, 240, 100));
    const data = transfer();
    source.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    source.dispatchEvent(dragEvent('dragstart', data));

    target.dispatchEvent(dragEvent('drop', data, { clientX: 120, clientY: 10 }));
    await flushMicrotasks();

    expect(settings.projects.kanban.manualOrder[`id:${status.id}`]).toEqual([
      'Projects/B.md',
      'Projects/A.md',
      'Projects/C.md',
    ]);
    expect(applyEdits).not.toHaveBeenCalled();
    expect(
      Array.from(
        host.querySelectorAll<HTMLElement>('.abyss-project-kanban-card'),
        (card) => card.dataset['projectPath'],
      ),
    ).toEqual(['Projects/B.md', 'Projects/A.md', 'Projects/C.md']);
  });

  it.each([
    ['upper', 10],
    ['lower', 90],
  ] as const)(
    'returns a card from its %s half without changing hidden ranks or recording work',
    async (_half, clientY) => {
      const status = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
      const projects = ['A', 'B', 'C'].map((name) =>
        project({
          path: `Projects/${name}.md`,
          name,
          statusId: status.id,
          frontmatter: { status: status.name },
        }),
      );
      const saveViewState = vi.fn().mockResolvedValue(undefined);
      const applyEdits = vi.fn(async (changes: readonly ProjectCellChange[]) =>
        appliedResult(changes),
      );
      const history = new ProjectEditHistory(applyEdits);
      const openProject = vi.fn();
      const { host, settings } = mountView(projects, {
        saveViewState,
        applyEdits,
        history,
        openProject,
      });
      settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
      settings.projects.kanban.sortBy = { field: 'none', dir: 'asc' };
      settings.projects.kanban.manualOrder[`id:${status.id}`] = [
        'Projects/A.md',
        'Projects/B.md',
        'Projects/Hidden.md',
        'Projects/C.md',
      ];
      clickView(host, 'Kanban');
      saveViewState.mockClear();
      const card = expectDefined(
        host.querySelector<HTMLElement>(
          '.abyss-project-kanban-card[data-project-path="Projects/B.md"]',
        ),
      );
      const title = expectDefined(
        card.querySelector<HTMLButtonElement>('.abyss-project-table-name'),
      );
      const nameCell = expectDefined(title.closest<HTMLElement>('[data-column-id="name"]'));
      vi.spyOn(card, 'getBoundingClientRect').mockReturnValue(rectangle(0, 0, 240, 100));
      nameCell.focus();
      const data = transfer();
      card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      card.dispatchEvent(dragEvent('dragstart', data));

      card.dispatchEvent(dragEvent('drop', data, { clientX: 120, clientY }));
      title.click();
      await flushMicrotasks();

      expect(settings.projects.kanban.manualOrder[`id:${status.id}`]).toEqual([
        'Projects/A.md',
        'Projects/B.md',
        'Projects/Hidden.md',
        'Projects/C.md',
      ]);
      expect(applyEdits).not.toHaveBeenCalled();
      expect(history.canUndo).toBe(false);
      expect(saveViewState).not.toHaveBeenCalled();
      expect(openProject).not.toHaveBeenCalled();
      expect(activeDocument.activeElement).toBe(nameCell);
      expect(host.querySelector('.is-dragging, .is-drop-target')).toBeNull();
      expect(activeDocument.querySelector('.abyss-project-kanban-drag-image')).toBeNull();
      title.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      title.click();
      expect(openProject).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ['upper', 'historical', 10, ['Projects/A.md', 'Projects/B.md', 'Projects/C.md']],
    ['lower', 'historical', 90, ['Projects/A.md', 'Projects/B.md', 'Projects/C.md']],
    ['upper', 'unranked', 10, ['Projects/B.md', 'Projects/C.md']],
    ['lower', 'unranked', 90, ['Projects/B.md', 'Projects/C.md']],
  ] as const)(
    'commits the %s half of a collapsed forecast card from a %s destination at its previewed rank',
    async (_half, _rankState, clientY, initialRanks) => {
      vi.useFakeTimers();
      const sourceStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
      const targetStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
      const moving = project({
        path: 'Projects/A.md',
        name: 'A',
        statusId: sourceStatus.id,
        frontmatter: { status: sourceStatus.name },
      });
      const peers = ['B', 'C'].map((name) =>
        project({
          path: `Projects/${name}.md`,
          name,
          statusId: targetStatus.id,
          frontmatter: { status: targetStatus.name },
        }),
      );
      const { host, settings, applyEdits } = mountView([moving, ...peers]);
      settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
      settings.projects.kanban.sortBy = { field: 'none', dir: 'asc' };
      settings.projects.kanban.collapsedColumns = [`id:${targetStatus.id}`];
      settings.projects.kanban.manualOrder[`id:${targetStatus.id}`] = [...initialRanks];
      clickView(host, 'Kanban');
      const source = expectDefined(
        host.querySelector<HTMLElement>(
          '.abyss-project-kanban-card[data-project-path="Projects/A.md"]',
        ),
      );
      const target = expectDefined(
        host.querySelector<HTMLElement>(
          `.abyss-project-kanban-column[data-status-key="id:${targetStatus.id}"]`,
        ),
      );
      const data = transfer();
      source.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      source.dispatchEvent(dragEvent('dragstart', data));
      target.dispatchEvent(dragEvent('dragover', data));
      vi.advanceTimersByTime(450);
      const overlay = expectDefined(
        host.querySelector<HTMLElement>('.abyss-project-kanban-hover-preview'),
      );
      expect(
        Array.from(
          overlay.querySelectorAll<HTMLElement>('.abyss-project-kanban-hover-card'),
          (card) => card.dataset['projectPath'],
        ),
      ).toEqual(['Projects/B.md', 'Projects/C.md', 'Projects/A.md']);
      const forecast = expectDefined(
        overlay.querySelector<HTMLElement>(
          '.abyss-project-kanban-hover-card[data-project-path="Projects/A.md"]',
        ),
      );
      vi.spyOn(forecast, 'getBoundingClientRect').mockReturnValue(rectangle(0, 0, 240, 100));

      forecast.dispatchEvent(dragEvent('drop', data, { clientX: 120, clientY }));
      await vi.runAllTimersAsync();

      expect(applyEdits).toHaveBeenCalledOnce();
      expect(applyEdits.mock.calls[0]?.[0]).toMatchObject([
        { path: 'Projects/A.md', value: targetStatus.name },
      ]);
      expect(settings.projects.kanban.manualOrder[`id:${targetStatus.id}`]).toEqual([
        'Projects/B.md',
        'Projects/C.md',
        'Projects/A.md',
      ]);
    },
  );

  it('captures the first Manual sequence and appends later observations without repeat saves', async () => {
    const status = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const b = project({ path: 'Projects/B.md', name: 'B' });
    const c = project({ path: 'Projects/C.md', name: 'C' });
    const a = project({ path: 'Projects/A.md', name: 'A' });
    const saveViewState = vi.fn().mockResolvedValue(undefined);
    const { host, view, settings, app } = mountView([b, c], { saveViewState });
    settings.projects.table.sortBy = { field: 'none', dir: 'asc' };

    clickView(host, 'Kanban');
    await flushMicrotasks();
    expect(settings.projects.kanban?.manualOrder[`id:${status.id}`]).toEqual([
      'Projects/B.md',
      'Projects/C.md',
    ]);
    saveViewState.mockClear();

    await app.vault.create(a.path, '');
    view.update([a, b, c]);
    await flushMicrotasks();

    expect(settings.projects.kanban?.manualOrder[`id:${status.id}`]).toEqual([
      'Projects/B.md',
      'Projects/C.md',
      'Projects/A.md',
    ]);
    expect(
      Array.from(
        host.querySelectorAll<HTMLElement>('.abyss-project-kanban-card'),
        (card) => card.dataset['projectPath'],
      ),
    ).toEqual(['Projects/B.md', 'Projects/C.md', 'Projects/A.md']);
    expect(saveViewState).toHaveBeenCalledOnce();

    saveViewState.mockClear();
    view.update([a, b, c]);
    await flushMicrotasks();
    expect(saveViewState).not.toHaveBeenCalled();
  });

  it('appends an observed project to Manual order only while its note exists', async () => {
    const first = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const second = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
    const a = project({ path: 'Projects/A.md', name: 'A' });
    const b = project({ path: 'Projects/B.md', name: 'B' });
    const c = project({ path: 'Projects/C.md', name: 'C', statusId: second.id });
    const saveViewState = vi.fn().mockResolvedValue(undefined);
    const { host, view, settings, app } = mountView([a, b, c], { saveViewState });
    settings.projects.table.sortBy = { field: 'none', dir: 'asc' };
    clickView(host, 'Kanban');
    await flushMicrotasks();
    const kanban = expectDefined(settings.projects.kanban);
    await app.fileManager.trashFile(expectDefined(app.vault.getFileByPath(a.path)));
    await app.fileManager.trashFile(expectDefined(app.vault.getFileByPath(c.path)));
    kanban.manualOrder = { [`id:${first.id}`]: ['Projects/B.md'] };
    saveViewState.mockClear();

    view.update([a, b, c]);
    await flushMicrotasks();

    expect(kanban.manualOrder).toEqual({ [`id:${first.id}`]: ['Projects/B.md'] });
    expect(saveViewState).not.toHaveBeenCalled();
  });

  it('keeps the ranks of a project that leaves the list or changes status', () => {
    const first = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const second = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
    const a = project({ path: 'Projects/A.md', name: 'A' });
    const b = project({ path: 'Projects/B.md', name: 'B' });
    const { host, view, settings } = mountView([a, b]);
    settings.projects.table.sortBy = { field: 'none', dir: 'asc' };
    clickView(host, 'Kanban');
    const kanban = expectDefined(settings.projects.kanban);

    view.update([b]);
    expect(kanban.manualOrder[`id:${first.id}`]).toEqual(['Projects/A.md', 'Projects/B.md']);

    view.update([{ ...a, statusId: second.id }, b]);
    expect(kanban.manualOrder[`id:${first.id}`]).toEqual(['Projects/A.md', 'Projects/B.md']);
    expect(kanban.manualOrder[`id:${second.id}`]).toEqual(['Projects/A.md']);
  });

  it('records hidden newcomers during field sorting and preserves their Manual order on reload', async () => {
    const status = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const b = project({ path: 'Projects/B.md', name: 'B' });
    const c = project({ path: 'Projects/C.md', name: 'C' });
    const a = project({ path: 'Projects/A.md', name: 'A' });
    const aa = project({ path: 'Projects/AA.md', name: 'AA' });
    const { host, view, settings, app } = mountView([b, c]);
    settings.projects.table.sortBy = { field: 'name', dir: 'asc' };
    clickView(host, 'Kanban');
    const kanban = expectDefined(settings.projects.kanban);
    kanban.hiddenStatuses = [`id:${status.id}`];
    await app.vault.create(a.path, '');
    await app.vault.create(aa.path, '');

    view.update([a, b, c]);
    view.update([a, aa, b, c]);

    expect(kanban.manualOrder[`id:${status.id}`]).toEqual([
      'Projects/B.md',
      'Projects/C.md',
      'Projects/A.md',
      'Projects/AA.md',
    ]);
    expect(host.querySelectorAll('.abyss-project-kanban-card')).toHaveLength(0);

    kanban.hiddenStatuses = [];
    kanban.sortBy = { field: 'none', dir: 'asc' };
    view.refreshFields();
    expect(
      Array.from(
        host.querySelectorAll<HTMLElement>('.abyss-project-kanban-card'),
        (card) => card.dataset['projectPath'],
      ),
    ).toEqual(['Projects/B.md', 'Projects/C.md', 'Projects/A.md', 'Projects/AA.md']);

    const restored = structuredClone(settings);
    restored.projects.overviewView = 'kanban';
    restored.projects.kanban = normalizeProjectKanbanSettings(
      restored.projects.kanban,
      restored.projects.table,
    );
    const saveViewState = vi.fn().mockResolvedValue(undefined);
    const reloaded = mountView([a, aa, b, c], { settings: restored, saveViewState });
    await flushMicrotasks();

    expect(
      Array.from(
        reloaded.host.querySelectorAll<HTMLElement>('.abyss-project-kanban-card'),
        (card) => card.dataset['projectPath'],
      ),
    ).toEqual(['Projects/B.md', 'Projects/C.md', 'Projects/A.md', 'Projects/AA.md']);
    expect(saveViewState).not.toHaveBeenCalled();
  });

  it('retains an active source through an external grouping edit and reconciles after dragend', () => {
    const initial = project();
    const { host, view, settings } = mountView([initial]);
    settings.projects.table.groupBy = 'property:Budget';
    clickView(host, 'Kanban');
    const card = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-card'));
    const initialGroup = card.closest<HTMLElement>('[data-group-key]');
    const data = transfer();
    card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    card.dispatchEvent(dragEvent('dragstart', data));

    view.update([{ ...initial, frontmatter: { ...initial.frontmatter, Budget: 99 } }]);

    expect(card.isConnected).toBe(true);
    expect(card.closest('[data-group-key]')).toBe(initialGroup);
    card.dispatchEvent(dragEvent('dragend', data));

    const reconciled = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/A.md"]',
      ),
    );
    expect(card.isConnected).toBe(false);
    expect(reconciled.closest<HTMLElement>('[data-group-key]')?.dataset['groupKey']).toBe(
      'value:99',
    );
    expect(activeDocument.querySelectorAll('.abyss-project-kanban-drag-image')).toHaveLength(0);
    expect(
      host.querySelector('.abyss-projects-table')?.classList.contains('is-project-dragging'),
    ).toBe(false);
  });

  it('retains an active source through membership loss and removes it after cancellation', () => {
    const { host, view } = mountView();
    clickView(host, 'Kanban');
    const card = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-card'));
    const data = transfer();
    card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    card.dispatchEvent(dragEvent('dragstart', data));

    view.update([]);

    expect(card.isConnected).toBe(true);
    card.dispatchEvent(dragEvent('dragend', data));
    expect(card.isConnected).toBe(false);
    expect(host.querySelector('.abyss-project-kanban-card')).toBeNull();
    expect(activeDocument.querySelectorAll('.abyss-project-kanban-drag-image')).toHaveLength(0);
    expect(
      host.querySelector('.abyss-projects-table')?.classList.contains('is-project-dragging'),
    ).toBe(false);
  });

  it('rejects a stale drop after a deferred external grouping change', async () => {
    const sourceStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const targetStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
    const initial = project({
      statusId: sourceStatus.id,
      frontmatter: { status: sourceStatus.name, Budget: 42 },
    });
    const { host, view, settings, applyEdits } = mountView([initial]);
    settings.projects.table.groupBy = 'property:Budget';
    clickView(host, 'Kanban');
    const card = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-card'));
    const target = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${targetStatus.id}"]`,
      ),
    );
    const data = transfer();
    card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    card.dispatchEvent(dragEvent('dragstart', data));

    view.update([{ ...initial, frontmatter: { ...initial.frontmatter, Budget: 99 } }]);
    expect(card.isConnected).toBe(true);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    target.dispatchEvent(dragEvent('drop', data));
    await flushMicrotasks();

    expect(applyEdits).not.toHaveBeenCalled();
    expect(host.querySelector('.abyss-project-table-feedback')?.textContent).toContain('changed');
    expect(activeDocument.querySelectorAll('.abyss-project-kanban-drag-image')).toHaveLength(0);
    expect(
      host.querySelector('.abyss-projects-table')?.classList.contains('is-project-dragging'),
    ).toBe(false);
    expect(log).toHaveBeenCalledExactlyOnceWith('[abyss-tasks] Could not move project card', {
      cause: objectMatching<Error>({
        name: 'Error',
        message: 'Project group changed while the card was being dragged',
      }),
    });
  });

  it('revalidates the captured source inside the queued drop', async () => {
    const planned = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const active = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
    const source = project({
      frontmatter: { status: planned.name, start: '2026-09-01', end: '2026-09-30' },
      statusId: planned.id,
    });
    const { host, view, settings, applyEdits } = mountView([source]);
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    clickView(host, 'Kanban');
    const card = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/A.md"]',
      ),
    );
    const data = transfer();
    card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    card.dispatchEvent(dragEvent('dragstart', data));
    view.update([
      project({
        frontmatter: { status: 'Externally changed', start: '2026-09-01', end: '2026-09-30' },
        statusId: null,
        rawStatus: 'Externally changed',
      }),
    ]);
    expect(card.isConnected).toBe(true);
    const target = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${active.id}"]`,
      ),
    );
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    target.dispatchEvent(dragEvent('drop', data));
    await flushMicrotasks();

    expect(applyEdits).not.toHaveBeenCalled();
    expect(host.querySelector('.abyss-project-table-feedback')?.textContent).toContain('changed');
    expect(activeDocument.querySelectorAll('.abyss-project-kanban-drag-image')).toHaveLength(0);
    expect(
      host.querySelector('.abyss-projects-table')?.classList.contains('is-project-dragging'),
    ).toBe(false);
    expect(log).toHaveBeenCalledExactlyOnceWith('[abyss-tasks] Could not move project card', {
      cause: objectMatching<Error>({
        name: 'Error',
        message: 'Project status changed while the project was being dragged',
      }),
    });
  });

  it.each(['settings', 'status field'] as const)(
    'revalidates stale %s for a queued self-drop without recording work',
    async (stale) => {
      let releaseQueue: (() => void) | undefined;
      const queued = new Promise<void>((resolve) => {
        releaseQueue = resolve;
      });
      const saveViewState = vi.fn().mockResolvedValue(undefined);
      const applyEdits = vi.fn(async (changes: readonly ProjectCellChange[]) =>
        appliedResult(changes),
      );
      const history = new ProjectEditHistory(applyEdits);
      const { host, view, settings } = mountView(undefined, {
        saveViewState,
        applyEdits,
        history,
      });
      settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
      settings.projects.kanban.sortBy = { field: 'none', dir: 'asc' };
      view.refreshFields();
      const held = expectDefined(mutationSessions.get(view)).run(async () => queued);
      clickView(host, 'Kanban');
      saveViewState.mockClear();
      const card = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-card'));
      vi.spyOn(card, 'getBoundingClientRect').mockReturnValue(rectangle(0, 0, 240, 100));
      const data = transfer();
      card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      card.dispatchEvent(dragEvent('dragstart', data));
      card.dispatchEvent(dragEvent('drop', data, { clientX: 120, clientY: 10 }));

      if (stale === 'settings') settings.projects.kanban.sortBy = { field: 'name', dir: 'asc' };
      else {
        settings.projects.statusProperty = 'phase';
        view.refreshFields();
      }
      const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      releaseQueue?.();
      await held;
      await flushMicrotasks();

      expect(applyEdits).not.toHaveBeenCalled();
      expect(history.canUndo).toBe(false);
      expect(saveViewState).not.toHaveBeenCalled();
      expect(host.querySelector('.abyss-project-table-feedback')?.textContent).toContain('changed');
      expect(host.querySelector('.is-dragging, .is-drop-target')).toBeNull();
      expect(activeDocument.querySelector('.abyss-project-kanban-drag-image')).toBeNull();
      expect(log).toHaveBeenCalledExactlyOnceWith('[abyss-tasks] Could not move project card', {
        cause: objectMatching<Error>({
          name: 'Error',
          message:
            stale === 'settings'
              ? 'Project board settings changed during drag'
              : 'Status source changed during drag',
        }),
      });
    },
  );

  it('keeps committed manual order and leaves a failed settings save to the injected route', async () => {
    const planned = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const active = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
    const source = project({
      frontmatter: { status: planned.name, start: '2026-09-01', end: '2026-09-30' },
      statusId: planned.id,
    });
    const targetProject = project({
      path: 'Projects/B.md',
      name: 'B',
      frontmatter: { status: active.name, start: '2026-09-01', end: '2026-09-30' },
      statusId: active.id,
    });
    const error = new Error('disk full');
    const saveViewState = vi.fn().mockResolvedValue(undefined);
    const { host, settings, applyEdits } = mountView([source, targetProject], { saveViewState });
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.sortBy = { field: 'none', dir: 'asc' };
    const notices = vi
      .spyOn(
        Notice.prototype as unknown as { constructor__(message: unknown): void },
        'constructor__',
      )
      .mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    clickView(host, 'Kanban');
    const card = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/A.md"]',
      ),
    );
    const data = transfer();
    card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    card.dispatchEvent(dragEvent('dragstart', data));
    // Only the drop's settings save fails; the view switch before it saved.
    saveViewState.mockRejectedValueOnce(error);
    expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${active.id}"]`,
      ),
    ).dispatchEvent(dragEvent('drop', data));
    await flushMicrotasks();

    expect(applyEdits).toHaveBeenCalledOnce();
    expect(settings.projects.kanban.manualOrder[`id:${active.id}`]).toEqual([
      'Projects/B.md',
      'Projects/A.md',
    ]);
    expect(notices).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledExactlyOnceWith(
      '[abyss-tasks] Could not save project view settings',
      error,
    );
  });

  it('opens an out-of-flow actual-card preview for a compact column and cleans it on Escape', () => {
    vi.useFakeTimers();
    const planned = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const active = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
    const source = project({
      frontmatter: { status: planned.name, start: '2026-09-01', end: '2026-09-30' },
      statusId: planned.id,
    });
    const { host, settings } = mountView([source]);
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    clickView(host, 'Kanban');
    const card = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/A.md"]',
      ),
    );
    const target = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${active.id}"]`,
      ),
    );
    const data = transfer();
    card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    card.dispatchEvent(dragEvent('dragstart', data));
    target.dispatchEvent(dragEvent('dragover', data));

    vi.advanceTimersByTime(450);

    const overlay = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-kanban-hover-preview'),
    );
    expect(overlay.textContent).toContain('A planning project');
    expect(card.parentElement?.closest('.abyss-project-kanban-hover-preview')).toBeNull();
    overlay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(host.querySelector('.abyss-project-kanban-hover-preview')).toBeNull();
    expect(host.querySelector('.is-dragging, .is-drop-target')).toBeNull();
  });

  it('opens a bounded preview with its forecast and follows the active vertical scroller', () => {
    vi.useFakeTimers();
    const planned = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const active = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
    const done = expectDefined(DEFAULT_SETTINGS.projects.statuses[2]);
    const source = project({
      path: 'Projects/A.md',
      frontmatter: { status: planned.name },
      statusId: planned.id,
    });
    const resident = project({
      path: 'Projects/B.md',
      name: 'B',
      frontmatter: { status: active.name },
      statusId: active.id,
    });
    const { host, settings } = mountView([source, resident]);
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.sortBy = { field: 'none', dir: 'asc' };
    clickView(host, 'Kanban');
    const boardRoot = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban'));
    const board = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-scroll'));
    const sourceCard = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/A.md"]',
      ),
    );
    const activeColumn = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${active.id}"]`,
      ),
    );
    const activeBody = expectDefined(
      activeColumn.querySelector<HTMLElement>('.abyss-project-kanban-column-body'),
    );
    const doneColumn = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${done.id}"]`,
      ),
    );
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this === boardRoot) return rectangle(20, 50, 340, 350);
      if (this === board) return rectangle(40, 100, 240, 300);
      if (this === activeBody) return rectangle(40, 100, 200, 200);
      if (this === doneColumn) return rectangle(220, 110, 264, 290);
      if (this.classList.contains('abyss-project-kanban-hover-body'))
        return rectangle(40, 120, 240, 200);
      return rectangle(0, 0, 0, 0);
    });
    const flushFrame = (): void => {
      const callback = frames.shift();
      callback?.(0);
    };
    activeBody.scrollTop = 10;
    const data = transfer();
    sourceCard.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    sourceCard.dispatchEvent(dragEvent('dragstart', data));
    activeBody.dispatchEvent(dragEvent('dragover', data, { clientX: 120, clientY: 195 }));
    flushFrame();
    expect(activeBody.scrollTop).toBeGreaterThan(10);

    doneColumn.dispatchEvent(dragEvent('dragover', data, { clientX: 230, clientY: 180 }));
    vi.advanceTimersByTime(450);

    const overlay = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-kanban-hover-preview'),
    );
    expect(overlay.querySelector('.abyss-project-kanban-insertion-line')).not.toBeNull();
    expect(overlay.style.left).toBe('20px');
    expect(overlay.style.top).toBe('60px');
    expect(overlay.style.maxWidth).toBe('200px');
    expect(overlay.style.maxHeight).toBe('190px');
    const overlayBody = expectDefined(
      overlay.querySelector<HTMLElement>('.abyss-project-kanban-hover-body'),
    );
    const activeAfterColumn = activeBody.scrollTop;
    overlayBody.scrollTop = 20;
    overlayBody.dispatchEvent(dragEvent('dragover', data, { clientX: 120, clientY: 195 }));
    flushFrame();
    expect(overlayBody.scrollTop).toBeGreaterThan(20);
    expect(activeBody.scrollTop).toBe(activeAfterColumn);
  });

  it('keeps a proposed group eligible and forecast-marked while hovering an empty rail', () => {
    vi.useFakeTimers();
    const sourceStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const targetStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
    const { host, settings, view } = mountView(
      [
        project({
          statusId: sourceStatus.id,
          frontmatter: { status: sourceStatus.name, Owners: ['Only'] },
        }),
      ],
      { catalog: catalog([{ name: 'Owners', type: 'list' }]) },
    );
    settings.projects.propertyDefinitions['property:Owners'] = { type: 'list' };
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.groupBy = 'property:Owners';
    settings.projects.kanban.sortBy = { field: 'none', dir: 'asc' };
    view.refreshFields();
    clickView(host, 'Kanban');
    const card = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-card'));
    const column = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${targetStatus.id}"]`,
      ),
    );
    const data = transfer();
    card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    card.dispatchEvent(dragEvent('dragstart', data));
    column.dispatchEvent(dragEvent('dragover', data));
    vi.advanceTimersByTime(450);
    const overlay = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-kanban-hover-preview'),
    );
    const target = expectDefined(
      overlay.querySelector<HTMLElement>('.abyss-project-kanban-hover-card'),
    );

    target.dispatchEvent(dragEvent('dragover', data));
    expect(
      target.closest('.abyss-project-kanban-hover-group')?.classList.contains('is-drop-disabled'),
    ).toBe(false);
    column.dispatchEvent(dragEvent('dragover', data));
    expect(overlay.querySelector('.abyss-project-kanban-insertion-line')).not.toBeNull();
  });

  it('retains the sorted rail forecast after an animation frame without another pointer event', () => {
    vi.useFakeTimers();
    const planned = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const active = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
    const projects = ['Z', 'A', 'M'].map((name) => {
      const status = name === 'Z' ? planned : active;
      return project({
        path: `Projects/${name}.md`,
        name,
        statusId: status.id,
        frontmatter: { status: status.name },
      });
    });
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.matches('.abyss-project-kanban-hover-preview')) return rectangle(371, 150, 643, 650);
      if (this.matches('.abyss-project-kanban-hover-body')) return rectangle(371, 200, 643, 600);
      if (this.matches('.abyss-project-kanban-hover-group')) {
        const height = this.querySelector('.abyss-project-kanban-hover-card') === null ? 8 : 50;
        return rectangle(371, 200, 643, 200 + height);
      }
      if (this.matches('.abyss-project-kanban-column')) {
        return this.dataset['statusKey'] === `id:${active.id}`
          ? rectangle(320, 150, 365, 650)
          : rectangle(20, 150, 260, 650);
      }
      if (this.matches('.abyss-project-kanban-scroll')) return rectangle(20, 150, 680, 650);
      return rectangle(0, 0, 0, 0);
    });
    const { host, settings } = mountView(projects);
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.fields = [];
    settings.projects.kanban.sortBy = { field: 'name', dir: 'asc' };
    settings.projects.kanban.collapsedColumns = [`id:${active.id}`];
    clickView(host, 'Kanban');
    const source = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/Z.md"]',
      ),
    );
    const column = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${active.id}"]`,
      ),
    );
    const data = transfer();
    source.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    source.dispatchEvent(dragEvent('dragstart', data));
    column.dispatchEvent(dragEvent('dragover', data, { clientX: 340, clientY: 350 }));
    vi.advanceTimersByTime(450);
    const overlay = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-kanban-hover-preview'),
    );
    const markerTop = () =>
      overlay
        .querySelector<HTMLElement>('.abyss-project-kanban-insertion-line')
        ?.style.getPropertyValue('--abyss-project-kanban-insertion-top');
    expect(markerTop()).toBe('108px');

    frames.splice(0).forEach((callback) => {
      callback(0);
    });

    expect(markerTop()).toBe('108px');
    expect(column.querySelector('.abyss-project-kanban-insertion-line')).toBeNull();
  });

  it('positions initial and sustained rail forecasts in the scrolled destination group', () => {
    vi.useFakeTimers();
    const sourceStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const targetStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
    const moving = project({
      statusId: sourceStatus.id,
      frontmatter: { status: sourceStatus.name, Owners: ['Maria'] },
    });
    const boris = project({
      path: 'Projects/B.md',
      name: 'B',
      statusId: targetStatus.id,
      frontmatter: { status: targetStatus.name, Owners: ['Boris'] },
    });
    const maria = project({
      path: 'Projects/C.md',
      name: 'C',
      statusId: targetStatus.id,
      frontmatter: { status: targetStatus.name, Owners: ['Maria'] },
    });
    const { host, settings, view } = mountView([moving, boris, maria], {
      catalog: catalog([{ name: 'Owners', type: 'list' }]),
    });
    settings.projects.propertyDefinitions['property:Owners'] = { type: 'list' };
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.groupBy = 'property:Owners';
    settings.projects.kanban.sortBy = { field: 'none', dir: 'asc' };
    settings.projects.kanban.collapsedColumns = [`id:${targetStatus.id}`];
    view.refreshFields();
    clickView(host, 'Kanban');
    const forecastRows: Readonly<Record<string, readonly [number, number]>> = {
      'Projects/B.md': [172, 50],
      'Projects/C.md': [254, 90],
      'Projects/A.md': [344, 42],
      'value:boris': [140, 32],
      'value:maria': [222, 32],
    };
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const scrollTop =
        host.querySelector<HTMLElement>('.abyss-project-kanban-hover-body')?.scrollTop ?? 0;
      if (this.matches('.abyss-project-kanban-hover-preview')) return rectangle(0, 100, 272, 500);
      if (this.matches('.abyss-project-kanban-hover-body')) return rectangle(0, 140, 272, 500);
      if (this.matches('.abyss-project-kanban-hover-group')) {
        const path = this.querySelector<HTMLElement>('[data-project-path]')?.dataset['projectPath'];
        const [top, height] = expectDefined(forecastRows[path ?? this.dataset['groupKey'] ?? '']);
        return rectangle(0, top - scrollTop, 272, top + height - scrollTop);
      }
      if (this.matches('[data-project-path="Projects/C.md"].abyss-project-kanban-hover-card'))
        return rectangle(4, 258 - scrollTop, 268, 336 - scrollTop);
      return rectangle(0, 0, 1000, 700);
    });
    const card = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/A.md"]',
      ),
    );
    const column = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${targetStatus.id}"]`,
      ),
    );
    const data = transfer();
    card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    card.dispatchEvent(dragEvent('dragstart', data));
    column.dispatchEvent(dragEvent('dragover', data));
    vi.advanceTimersByTime(450);

    const overlay = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-kanban-hover-preview'),
    );
    expect(
      new Set(
        Array.from(
          overlay.querySelectorAll<HTMLElement>('.abyss-project-kanban-hover-group'),
          (element) => element.dataset['groupKey'],
        ),
      ).size,
    ).toBe(2);
    const body = expectDefined(
      overlay.querySelector<HTMLElement>('.abyss-project-kanban-hover-body'),
    );
    let marker = expectDefined(
      body.querySelector<HTMLElement>('.abyss-project-kanban-insertion-line'),
    );
    expect(marker.parentElement).toBe(body);
    expect(marker.style.getPropertyValue('--abyss-project-kanban-insertion-top')).toBe('204px');

    body.scrollTop = 30;
    column.dispatchEvent(dragEvent('dragover', data));
    marker = expectDefined(body.querySelector<HTMLElement>('.abyss-project-kanban-insertion-line'));
    expect(marker.parentElement).toBe(body);
    expect(marker.style.getPropertyValue('--abyss-project-kanban-insertion-top')).toBe('204px');
  });

  it('restores focus to the exact destination occurrence after a list-group move', async () => {
    const status = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const moving = project({
      path: 'Projects/A.md',
      statusId: status.id,
      frontmatter: { status: status.name, Owners: ['A', 'B'] },
    });
    const targetProject = project({
      path: 'Projects/B.md',
      name: 'B',
      statusId: status.id,
      frontmatter: { status: status.name, Owners: ['C'] },
    });
    const { host, settings, view } = mountView([moving, targetProject], {
      catalog: catalog([{ name: 'Owners', type: 'list' }]),
    });
    settings.projects.propertyDefinitions['property:Owners'] = { type: 'list' };
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.groupBy = 'property:Owners';
    settings.projects.kanban.sortBy = { field: 'none', dir: 'asc' };
    view.refreshFields();
    clickView(host, 'Kanban');
    const source = expectDefined(
      host.querySelector<HTMLElement>('[data-group-key="value:a"] .abyss-project-kanban-card'),
    );
    const target = expectDefined(
      host.querySelector<HTMLElement>('[data-group-key="value:c"] .abyss-project-kanban-card'),
    );
    source.focus();
    const data = transfer();
    source.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    source.dispatchEvent(dragEvent('dragstart', data));

    target.dispatchEvent(dragEvent('drop', data));
    await flushMicrotasks();

    expect(view.selectedProjectPath()).toBe('Projects/A.md');
    expect(
      activeDocument.activeElement?.closest('[data-group-key]')?.getAttribute('data-group-key'),
    ).toBe('value:c');
  });

  it('retains deliberate external focus while a dropped card write is pending', async () => {
    let finishWrite: (() => void) | undefined;
    const applyEdits = vi.fn(
      (changes: readonly ProjectCellChange[]) =>
        new Promise<ProjectEditResult>((resolve) => {
          finishWrite = () => {
            resolve(appliedResult(changes));
          };
        }),
    );
    const sourceStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const targetStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
    const history = new ProjectEditHistory(applyEdits);
    const { host, settings, view } = mountView(
      [
        project({
          name: 'Z moving',
          statusId: sourceStatus.id,
          frontmatter: { status: sourceStatus.name },
        }),
        project({
          path: 'Projects/Neighbor.md',
          name: 'A source neighbor',
          statusId: sourceStatus.id,
          frontmatter: { status: sourceStatus.name },
        }),
        project({
          path: 'Projects/Destination.md',
          name: 'A target neighbor',
          statusId: targetStatus.id,
          frontmatter: { status: targetStatus.name },
        }),
      ],
      { applyEdits, history },
    );
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    view.refreshFields();
    const external = activeDocument.body.createEl('button', { text: 'Outside overview' });
    clickView(host, 'Kanban');
    const source = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/A.md"]',
      ),
    );
    const target = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${targetStatus.id}"]`,
      ),
    );
    source.focus();
    const data = transfer();
    source.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    source.dispatchEvent(dragEvent('dragstart', data));
    target.dispatchEvent(dragEvent('drop', data));
    await flushMicrotasks();
    expect(applyEdits).toHaveBeenCalledOnce();

    external.focus();
    const board = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-scroll'));
    const sourceBody = expectDefined(
      source
        .closest('.abyss-project-kanban-column')
        ?.querySelector<HTMLElement>('.abyss-project-kanban-column-body'),
    );
    const targetBody = expectDefined(
      target.querySelector<HTMLElement>('.abyss-project-kanban-column-body'),
    );
    board.scrollLeft = 19.25;
    sourceBody.scrollTop = 0.25;
    targetBody.scrollTop = 0.75;
    finishWrite?.();
    await flushMicrotasks();

    expect(activeDocument.activeElement).toBe(external);
    expect(board.scrollLeft).toBe(19.25);
    expect(sourceBody.scrollTop).toBe(0.25);
    expect(targetBody.scrollTop).toBe(0.75);
  });

  it('retained Kanban view routes adopted outside focus and releases acquired owners', async () => {
    const migration = projectWindowMigration();
    const oldBindings = projectNativeBindings(document);
    let finishWrite: (() => void) | undefined;
    const applyEdits = vi.fn(
      (changes: readonly ProjectCellChange[]) =>
        new Promise<ProjectEditResult>((resolve) => {
          finishWrite = () => {
            resolve(appliedResult(changes));
          };
        }),
    );
    const sourceStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const targetStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
    const history = new ProjectEditHistory(applyEdits);
    const { host, settings, view } = mountView(
      [
        project({
          name: 'Z moving',
          statusId: sourceStatus.id,
          frontmatter: { status: sourceStatus.name },
        }),
        project({
          path: 'Projects/Neighbor.md',
          name: 'A source neighbor',
          statusId: sourceStatus.id,
          frontmatter: { status: sourceStatus.name },
        }),
        project({
          path: 'Projects/Destination.md',
          name: 'A target neighbor',
          statusId: targetStatus.id,
          frontmatter: { status: targetStatus.name },
        }),
      ],
      { applyEdits, history },
    );
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    view.refreshFields();
    const external = activeDocument.body.createEl('button', { text: 'Outside overview' });
    clickView(host, 'Kanban');
    const source = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/A.md"]',
      ),
    );
    const target = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${targetStatus.id}"]`,
      ),
    );
    const owner = taskViewportOwner();
    installObsidianDomExtensions(owner.win);
    const newBindings = projectNativeBindings(owner.doc);
    owner.doc.body.append(host);
    migration.notify(host);
    source.focus();
    const data = transfer();
    source.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    source.dispatchEvent(dragEvent('dragstart', data));
    target.dispatchEvent(dragEvent('drop', data));
    await flushMicrotasks();
    expect(applyEdits).toHaveBeenCalledOnce();

    const outside = owner.doc.body.createEl('input');
    owner.doc.body.append(outside);
    outside.focus();
    const board = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-scroll'));
    const sourceBody = expectDefined(
      source
        .closest('.abyss-project-kanban-column')
        ?.querySelector<HTMLElement>('.abyss-project-kanban-column-body'),
    );
    const targetBody = expectDefined(
      target.querySelector<HTMLElement>('.abyss-project-kanban-column-body'),
    );
    board.scrollLeft = 19.25;
    sourceBody.scrollTop = 0.25;
    targetBody.scrollTop = 0.75;
    finishWrite?.();
    await flushMicrotasks();

    expect(owner.doc.activeElement).toBe(outside);
    expect(board.scrollLeft).toBe(19.25);
    expect(sourceBody.scrollTop).toBe(0.25);
    expect(targetBody.scrollTop).toBe(0.75);
    expect(history.canUndo).toBe(true);
    view.destroy();
    for (const { add, remove } of [...oldBindings.audits, ...newBindings.audits])
      for (const args of add.mock.calls.filter(
        ([type, , options]) => ['blur', 'focusin'].includes(type) && options === undefined,
      ))
        expect(remove).toHaveBeenCalledWith(...args);
    expect(migration.bindings.size).toBe(0);
    owner.destroy();
    external.remove();
  });

  it.each([
    'blur',
    'blur-return',
    'blur-focusin',
    'fresh-interaction',
    'hide-return',
    'adopt',
    'eligible',
  ] as const)('pending Kanban drop presentation is revoked by %s', async (departure) => {
    const migration = projectWindowMigration();
    let finishWrite: (() => void) | undefined;
    const applyEdits = vi.fn(
      (changes: readonly ProjectCellChange[]) =>
        new Promise<ProjectEditResult>((resolve) => {
          finishWrite = () => {
            resolve(appliedResult(changes));
          };
        }),
    );
    const sourceStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const targetStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
    const history = new ProjectEditHistory(applyEdits);
    const { host, settings, view } = mountView(
      [
        project({
          name: 'Z moving',
          statusId: sourceStatus.id,
          frontmatter: { status: sourceStatus.name },
        }),
        project({
          path: 'Projects/Neighbor.md',
          name: 'A source neighbor',
          statusId: sourceStatus.id,
          frontmatter: { status: sourceStatus.name },
        }),
        project({
          path: 'Projects/Destination.md',
          name: 'A target neighbor',
          statusId: targetStatus.id,
          frontmatter: { status: targetStatus.name },
        }),
      ],
      { applyEdits, history },
    );
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.collapsedColumns = [`id:${targetStatus.id}`];
    view.refreshFields();
    const external = activeDocument.body.createEl('button', { text: 'Outside overview' });
    clickView(host, 'Kanban');
    const source = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/A.md"]',
      ),
    );
    const target = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${targetStatus.id}"]`,
      ),
    );
    source.focus();
    const data = transfer();
    source.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    source.dispatchEvent(dragEvent('dragstart', data));
    target.dispatchEvent(dragEvent('drop', data));
    await flushMicrotasks();
    expect(applyEdits).toHaveBeenCalledOnce();

    const owner = departPendingKanban(departure, host, source, (element) => {
      migration.notify(element);
    });
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    const board = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-scroll'));
    const sourceBody = expectDefined(
      source
        .closest('.abyss-project-kanban-column')
        ?.querySelector<HTMLElement>('.abyss-project-kanban-column-body'),
    );
    const targetBody = expectDefined(
      target.querySelector<HTMLElement>('.abyss-project-kanban-column-body'),
    );
    board.scrollLeft = 19.25;
    sourceBody.scrollTop = 0.25;
    targetBody.scrollTop = 0.75;
    if (departure === 'hide-return') {
      view.captureViewportBeforeHide();
      host.remove();
      document.body.append(host);
    }
    finishWrite?.();
    await flushMicrotasks();

    if (departure === 'eligible') {
      expect(settings.projects.kanban.collapsedColumns).not.toContain(`id:${targetStatus.id}`);
      expect(focus).toHaveBeenCalled();
    } else {
      expect(settings.projects.kanban.collapsedColumns).toContain(`id:${targetStatus.id}`);
      expect(board.scrollLeft).toBe(19.25);
      expect(sourceBody.scrollTop).toBe(0.25);
      expect(targetBody.scrollTop).toBe(0.75);
      if (departure === 'fresh-interaction') expect(focus).toHaveBeenCalled();
      else expect(focus).not.toHaveBeenCalled();
    }
    expect(history.canUndo).toBe(true);
    view.destroy();
    owner?.destroy();
    external.remove();
  });

  it('retains a newer board cell selection while a dropped card write is pending', async () => {
    let finishWrite: (() => void) | undefined;
    const applyEdits = vi.fn(
      (changes: readonly ProjectCellChange[]) =>
        new Promise<ProjectEditResult>((resolve) => {
          finishWrite = () => {
            resolve(appliedResult(changes));
          };
        }),
    );
    const sourceStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const targetStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
    const history = new ProjectEditHistory(applyEdits);
    const { host, settings, view } = mountView(
      [
        project({
          path: 'Projects/A.md',
          statusId: sourceStatus.id,
          frontmatter: { status: sourceStatus.name },
        }),
        project({
          path: 'Projects/B.md',
          name: 'B',
          statusId: sourceStatus.id,
          frontmatter: { status: sourceStatus.name },
        }),
      ],
      { applyEdits, history },
    );
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    view.refreshFields();
    clickView(host, 'Kanban');
    const source = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/A.md"]',
      ),
    );
    const target = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${targetStatus.id}"]`,
      ),
    );
    const newerSelection = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/B.md"] [data-column-id="name"]',
      ),
    );
    source.focus();
    const data = transfer();
    source.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    source.dispatchEvent(dragEvent('dragstart', data));
    target.dispatchEvent(dragEvent('drop', data));
    await flushMicrotasks();
    expect(applyEdits).toHaveBeenCalledOnce();

    newerSelection.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    newerSelection.click();
    expect(activeDocument.activeElement).toBe(newerSelection);
    expect(view.selectedProjectPath()).toBe('Projects/B.md');
    finishWrite?.();
    await flushMicrotasks();

    expect(activeDocument.activeElement).toBe(newerSelection);
    expect(view.selectedProjectPath()).toBe('Projects/B.md');
    expect(newerSelection.getAttribute('aria-selected')).toBe('true');
  });

  it('lets a later drag own focus while an earlier card write is pending', async () => {
    const finishWrites: Array<() => void> = [];
    const applyEdits = vi.fn(
      (changes: readonly ProjectCellChange[]) =>
        new Promise<ProjectEditResult>((resolve) => {
          finishWrites.push(() => {
            resolve(appliedResult(changes));
          });
        }),
    );
    const sourceStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const firstTargetStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
    const secondTargetStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[2]);
    const history = new ProjectEditHistory(applyEdits);
    const { host, settings, view } = mountView(
      [
        project({
          path: 'Projects/A.md',
          statusId: sourceStatus.id,
          frontmatter: { status: sourceStatus.name },
        }),
        project({
          path: 'Projects/B.md',
          name: 'B',
          statusId: sourceStatus.id,
          frontmatter: { status: sourceStatus.name },
        }),
      ],
      { applyEdits, history },
    );
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    view.refreshFields();
    clickView(host, 'Kanban');
    const first = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/A.md"]',
      ),
    );
    const second = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/B.md"]',
      ),
    );
    const firstTarget = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${firstTargetStatus.id}"]`,
      ),
    );
    const secondTarget = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${secondTargetStatus.id}"]`,
      ),
    );

    first.focus();
    const firstData = transfer();
    first.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    first.dispatchEvent(dragEvent('dragstart', firstData));
    firstTarget.dispatchEvent(dragEvent('drop', firstData));
    await flushMicrotasks();
    expect(applyEdits).toHaveBeenCalledOnce();

    second.focus();
    const secondData = transfer();
    second.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    second.dispatchEvent(dragEvent('dragstart', secondData));
    secondTarget.dispatchEvent(dragEvent('drop', secondData));
    expect(
      activeDocument.activeElement?.closest<HTMLElement>('[data-project-path]')?.dataset,
    ).toHaveProperty('projectPath', 'Projects/B.md');

    expectDefined(finishWrites[0])();
    await flushMicrotasks();
    expect(
      activeDocument.activeElement?.closest<HTMLElement>('[data-project-path]')?.dataset,
    ).toHaveProperty('projectPath', 'Projects/B.md');
    expect(applyEdits).toHaveBeenCalledTimes(2);

    expectDefined(finishWrites[1])();
    await flushMicrotasks();
    expect(
      activeDocument.activeElement?.closest<HTMLElement>('[data-project-path]')?.dataset,
    ).toHaveProperty('projectPath', 'Projects/B.md');
    expect(
      activeDocument.activeElement?.closest('[data-status-key]')?.getAttribute('data-status-key'),
    ).toBe(`id:${secondTargetStatus.id}`);
  });

  it('forecasts a new inner group at its actual group boundary', () => {
    const planned = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const active = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
    const source = project({
      path: 'Projects/A.md',
      frontmatter: { status: planned.name, Owners: ['P1'] },
      statusId: planned.id,
    });
    const targetProject = project({
      path: 'Projects/B.md',
      name: 'B',
      frontmatter: { status: active.name, Owners: ['P2'] },
      statusId: active.id,
    });
    const { host, settings } = mountView([source, targetProject], {
      catalog: catalog([{ name: 'Owners', type: 'list' }]),
    });
    settings.projects.propertyDefinitions['property:Owners'] = { type: 'list' };
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.groupBy = 'property:Owners';
    settings.projects.kanban.sortBy = { field: 'none', dir: 'asc' };
    clickView(host, 'Kanban');
    const card = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/A.md"]',
      ),
    );
    const target = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${active.id}"]`,
      ),
    );
    const existingGroup = expectDefined(
      target.querySelector<HTMLElement>('[data-group-key="value:p2"]'),
    );
    const data = transfer();
    card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    card.dispatchEvent(dragEvent('dragstart', data));
    target.dispatchEvent(dragEvent('dragover', data));

    const line = expectDefined(
      target.querySelector<HTMLElement>('.abyss-project-kanban-insertion-line'),
    );
    expect(existingGroup.dataset['groupKey']).toBe('value:p2');
    expect(line.parentElement?.classList.contains('abyss-project-kanban-window')).toBe(true);
    expect(line.style.getPropertyValue('--abyss-project-kanban-insertion-top')).toBe('0px');
  });

  it('mounts the New project input outside the hidden table surface while on the board', () => {
    const { host } = mountView();
    clickView(host, 'Kanban');

    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-projects-new')).click();

    const input = expectDefined(
      host.querySelector<HTMLInputElement>('.abyss-project-creation-name'),
    );
    expect(input.closest('[hidden]')).toBeNull();
    expect(activeDocument.activeElement).toBe(input);
  });

  it('uses the clicked column status when reopening a footer draft on the board', () => {
    const { host, settings } = mountView();
    const columnStatus = settings.projects.defaultStatusId;
    const alternate = expectDefined(
      settings.projects.statuses.find(({ id }) => id !== columnStatus),
    );
    clickView(host, 'Kanban');
    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-projects-new')).click();
    const picker = expectDefined(
      host.querySelector<HTMLSelectElement>('.abyss-project-creation-status'),
    );
    expect(picker.value).toBe(columnStatus);
    picker.value = alternate.id;
    picker.dispatchEvent(new Event('change'));
    expectDefined(host.querySelector<HTMLInputElement>('.abyss-project-creation-name')).value =
      'Retained project';
    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-project-creation-cancel')).click();

    expectDefined(
      host.querySelector<HTMLButtonElement>(
        `.abyss-project-kanban-column[data-status-key="id:${columnStatus}"] .abyss-project-kanban-column-create`,
      ),
    ).click();

    expect(host.querySelector<HTMLSelectElement>('.abyss-project-creation-status')?.value).toBe(
      columnStatus,
    );
    expect(host.querySelector<HTMLInputElement>('.abyss-project-creation-name')?.value).toBe(
      'Retained project',
    );
  });

  it('renders ordered compact card fields with shared progress and edits through the session', async () => {
    const { host, view, settings, applyEdits } = mountView();
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.fields = [
      { id: 'property:Budget', visible: true },
      { id: 'start', visible: true },
    ];
    settings.projects.overviewView = 'kanban';
    view.refreshFields();

    const card = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-card'));
    expect(card.querySelector('.abyss-project-kanban-title')?.textContent).toContain(
      'A planning project',
    );
    expect(card.querySelector('.abyss-project-kanban-description')?.textContent).toContain(
      'A concise project description',
    );
    expect(
      Array.from(card.querySelectorAll('.abyss-project-kanban-field-label'), (label) =>
        label.textContent.trim(),
      ),
    ).toEqual(['Budget', 'Start']);
    expect(card.querySelector('.abyss-project-progress-segments')).not.toBeNull();

    const budget = expectDefined(
      card.querySelector<HTMLElement>('[data-column-id="property:Budget"]'),
    );
    budget.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const input = expectDefined(budget.querySelector<HTMLInputElement>('input[type="number"]'));
    input.value = '84';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flushMicrotasks();

    expect(applyEdits).toHaveBeenCalledOnce();
    expect(expectDefined(applyEdits.mock.calls[0])[0][0]).toMatchObject({
      path: 'Projects/A.md',
      value: 84,
      expectedValue: 42,
    });
    expect(budget.textContent).toContain('84');
  });

  it('refreshes a retained Kanban status cell when its status presentation changes', () => {
    const { host, view, settings } = mountView();
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.fields = [{ id: 'status', visible: true }];
    settings.projects.overviewView = 'kanban';
    view.refreshFields();
    const card = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-card'));
    const statusCell = expectDefined(card.querySelector<HTMLElement>('[data-column-id="status"]'));
    const status = expectDefined(settings.projects.statuses[0]);

    status.displayName = 'Current work';
    status.color = '#28b8a5';
    status.display = 'dot';
    view.refreshFields();

    expect(host.querySelector('.abyss-project-kanban-card')).toBe(card);
    expect(card.querySelector('[data-column-id="status"]')).toBe(statusCell);
    const pill = expectDefined(
      statusCell.querySelector<HTMLElement>('.abyss-project-table-status-pill'),
    );
    expect(pill.textContent).toBe('Current work');
    expect(pill.classList).toContain('is-dot');
    expect(pill.style.getPropertyValue('--abyss-project-status-color')).toBe('#28b8a5');
  });

  it('reuses a hidden description cell with the latest immutable project snapshot', async () => {
    const initial = project({
      frontmatter: {
        start: '2026-09-01',
        end: '2026-09-30',
        description: 'Original description',
      },
    });
    const { host, view, settings, applyEdits } = mountView([initial]);
    const kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban = kanban;
    settings.projects.overviewView = 'kanban';
    view.refreshFields();
    const description = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-kanban-description'),
    );
    const content = expectDefined(
      description.querySelector<HTMLElement>('.abyss-project-kanban-description-content'),
    );

    kanban.descriptionLines = 0;
    view.refreshFields();
    expect(description.hidden).toBe(true);
    expect(content.isConnected).toBe(true);

    const updated = {
      ...initial,
      frontmatter: { ...initial.frontmatter, description: 'Current description' },
    };
    view.update([updated]);
    kanban.descriptionLines = 'full';
    view.refreshFields();
    expect(description.hidden).toBe(false);
    expect(description.querySelector('.abyss-project-kanban-description-content')).toBe(content);
    expect(content.textContent).toContain('Current description');

    const dblclick = new MouseEvent('dblclick', { bubbles: true });
    const preventDefault = vi.spyOn(dblclick, 'preventDefault');
    content.dispatchEvent(dblclick);
    expect(preventDefault).toHaveBeenCalledOnce();
    const textarea = expectDefined(content.querySelector<HTMLTextAreaElement>('textarea'));
    expect(textarea.value).toBe('Current description');
    textarea.value = 'Edited current description';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    await flushMicrotasks();

    expect(applyEdits).toHaveBeenCalledOnce();
    expect(expectDefined(applyEdits.mock.calls[0])[0][0]).toMatchObject({
      path: 'Projects/A.md',
      value: 'Edited current description',
      expectedValue: 'Current description',
    });
  });

  it('positions a bottom-right card editor within the board viewport and sticky header', () => {
    const { host } = mountView();
    clickView(host, 'Kanban');
    const board = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-scroll'));
    const header = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-kanban-column-header'),
    );
    const start = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-kanban [data-column-id="start"]'),
    );
    Object.defineProperties(board, {
      clientHeight: { configurable: true, value: 200 },
      clientWidth: { configurable: true, value: 300 },
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this === board) return rectangle(40, 100, 340, 300);
      if (this === header) return rectangle(40, 100, 312, 140);
      if (this === start) return rectangle(280, 260, 440, 294);
      if (this.classList.contains('abyss-project-cell-editor-host')) {
        return rectangle(0, 0, Number.parseFloat(this.style.width), 34);
      }
      return rectangle(0, 0, 0, 0);
    });

    start.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));

    const editor = expectDefined(
      start.querySelector<HTMLElement>('.abyss-project-cell-editor-host'),
    );
    const positionedLeft = 280 + Number.parseFloat(editor.style.left);
    const positionedTop = 260 + Number.parseFloat(editor.style.top);
    expect(positionedLeft).toBeGreaterThanOrEqual(48);
    expect(positionedLeft + Number.parseFloat(editor.style.width)).toBeLessThanOrEqual(332);
    expect(positionedTop).toBeGreaterThanOrEqual(148);
    expect(positionedTop + 34).toBeLessThanOrEqual(292);
  });

  it('keeps metadata selection on the clicked field and derives capture from keyboard movement', () => {
    const a = project();
    const b = project({ path: 'Projects/B.md', name: 'B project' });
    const { host, view } = mountView([a, b]);
    clickView(host, 'Kanban');
    const aStart = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/A.md"] [data-column-id="start"]',
      ),
    );
    const aName = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/A.md"] [data-column-id="name"]',
      ),
    );

    aStart.click();

    expect(aStart.getAttribute('aria-selected')).toBe('true');
    expect(aName.getAttribute('aria-selected')).toBe('false');

    const board = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-scroll'));
    const body = expectDefined(aStart.closest<HTMLElement>('.abyss-project-kanban-column-body'));
    const header = expectDefined(
      aStart
        .closest<HTMLElement>('.abyss-project-kanban-column')
        ?.querySelector<HTMLElement>('.abyss-project-kanban-column-header'),
    );
    const bStart = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/B.md"] [data-column-id="start"]',
      ),
    );
    Object.defineProperties(board, {
      clientHeight: { configurable: true, value: 200 },
      clientWidth: { configurable: true, value: 300 },
    });
    Object.defineProperties(body, {
      clientHeight: { configurable: true, value: 160 },
      clientWidth: { configurable: true, value: 272 },
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this === board) return rectangle(40, 100, 340, 300);
      if (this === body) return rectangle(40, 140, 312, 300);
      if (this === header) return rectangle(40, 100, 312, 140);
      if (this === aStart) return rectangle(80, 170, 240, 204);
      if (this === bStart) return rectangle(80, 330, 240, 364);
      return rectangle(0, 0, 0, 0);
    });
    board.scrollTop = 7;
    body.scrollTop = 11;
    aStart.focus();

    aStart.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));

    expect(activeDocument.activeElement).toBe(bStart);
    expect(view.selectedProjectPath()).toBe('Projects/B.md');
    expect(bStart.closest('.abyss-project-kanban-card')?.classList.contains('is-selected')).toBe(
      true,
    );
    expect(body.scrollTop).toBeGreaterThan(11);
    expect(board.scrollTop).toBe(7);
  });

  it('uses a selected card as the capture project and restores the table selection separately', () => {
    const { host, view } = mountView([
      project(),
      project({ path: 'Projects/B.md', name: 'B project' }),
    ]);
    const tableCell = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-table-row[data-project-path="Projects/A.md"] .abyss-project-table-cell',
      ),
    );
    tableCell.click();
    expect(view.selectedProjectPath()).toBe('Projects/A.md');

    clickView(host, 'Kanban');
    const card = expectDefined(
      Array.from(host.querySelectorAll<HTMLElement>('.abyss-project-kanban-card')).find(
        (candidate) => candidate.dataset['projectPath'] === 'Projects/B.md',
      ),
    );
    card.click();
    expect(view.selectedProjectPath()).toBe('Projects/B.md');

    clickView(host, 'Table');
    expect(view.selectedProjectPath()).toBe('Projects/A.md');
  });

  it.each([0, 1])(
    'moves a focused card from status column %s without replacing its DOM or Component',
    (sourceIndex) => {
      const initial = project({
        statusId: expectDefined(DEFAULT_SETTINGS.projects.statuses[sourceIndex]).id,
      });
      const { host, view, settings } = mountView([initial]);
      clickView(host, 'Kanban');
      const card = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-card'));
      card.focus();
      const focusedCell = activeDocument.activeElement;
      expect(card.contains(focusedCell)).toBe(true);
      const board = (
        view as unknown as {
          kanbanView_abyssPrivate: {
            renderedCells(): readonly RenderedCellContext[];
          };
        }
      ).kanbanView_abyssPrivate;
      const retainedCell = expectDefined(
        board.renderedCells().find((cell) => cell.element === focusedCell),
      );
      const markdown = retainedCell.markdown;
      const fieldOwner = retainedCell.resources;
      const fieldUnload = vi.spyOn(fieldOwner, 'unload');
      const oldName = expectDefined(retainedCell.element.querySelector('button'));
      const destination = expectDefined(settings.projects.statuses[1 - sourceIndex]);
      const unload = vi.spyOn(markdown, 'unload');
      const start = expectDefined(card.querySelector<HTMLElement>('[data-column-id="start"]'));

      view.update([{ ...initial, statusId: destination.id }]);

      const moved = expectDefined(
        host.querySelector<HTMLElement>(
          `.abyss-project-kanban-column[data-status-key="id:${destination.id}"] .abyss-project-kanban-card`,
        ),
      );
      expect(moved).toBe(card);
      expect(board.renderedCells().find((cell) => cell.element === focusedCell)).toBe(retainedCell);
      expect(retainedCell.resources).toBe(fieldOwner);
      expect(fieldUnload).not.toHaveBeenCalled();
      expect(activeDocument.activeElement).toBe(focusedCell);
      expect(board.renderedCells().find((cell) => cell.element === focusedCell)?.markdown).toBe(
        markdown,
      );
      for (let revision = 2; revision < 5; revision++)
        view.update([
          { ...initial, statusId: destination.id, frontmatter: { start: `2026-09-0${revision}` } },
        ]);
      const select = vi.spyOn(
        view as unknown as {
          selectCell_abyssPrivate(cell: RenderedCellContext, extend: boolean): void;
        },
        'selectCell_abyssPrivate',
      );
      start.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(select).toHaveBeenCalledOnce();
      expect(select.mock.calls[0]?.[0].project.frontmatter['start']).toBe('2026-09-04');
      expect(unload).not.toHaveBeenCalled();
      const currentContent = expectDefined(retainedCell.contentMarkdown);
      const contentUnload = vi.spyOn(currentContent, 'unload');
      const currentName = expectDefined(retainedCell.element.querySelector('button'));
      const open = vi.spyOn(view, 'finishEditorBeforeAction');
      expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban')).focus();
      view.update([]);
      expect(fieldUnload).toHaveBeenCalledOnce();
      expect(contentUnload).toHaveBeenCalledOnce();
      oldName.click();
      currentName.click();
      expect(open).not.toHaveBeenCalled();
      expect(unload).toHaveBeenCalledOnce();
      expect(start.isConnected).toBe(false);
      const calls = select.mock.calls.length;
      for (const type of ['mousedown', 'click', 'focus', 'dblclick', 'contextmenu']) {
        const event =
          type === 'focus'
            ? new FocusEvent(type, { cancelable: true })
            : new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, shiftKey: true });
        start.dispatchEvent(event);
        expect(event.defaultPrevented, type).toBe(false);
      }
      expect(select.mock.calls).toHaveLength(calls);
    },
  );

  it('presents creation after a card drag releases deferred reconciliation', async () => {
    let finishCreate: ((path: string) => void) | undefined;
    const createProject = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finishCreate = resolve;
        }),
    );
    const finalStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const intermediateStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
    const existing = project();
    const intermediate = project({
      path: 'Projects/After drag.md',
      name: 'After drag',
      statusId: intermediateStatus.id,
    });
    const created = { ...intermediate, statusId: finalStatus.id };
    const { host, view, settings } = mountView([existing], { createProject });
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    clickView(host, 'Kanban');
    const create = expectDefined(
      host.querySelector<HTMLButtonElement>(
        `.abyss-project-kanban-column[data-status-key="id:${finalStatus.id}"] .abyss-project-kanban-column-create`,
      ),
    );
    create.click();
    const composer = expectDefined(
      host.querySelector<HTMLInputElement>('.abyss-project-creation-name'),
    );
    composer.value = created.name;
    composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    view.update([existing, intermediate]);
    const card = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/A.md"]',
      ),
    );
    const title = expectDefined(card.querySelector<HTMLButtonElement>('.abyss-project-table-name'));
    const data = transfer();
    title.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    title.dispatchEvent(dragEvent('dragstart', data));
    view.update([existing, created]);
    finishCreate?.(created.path);
    await flushMicrotasks();
    expect(host.querySelector('[data-project-path="Projects/After drag.md"]')).not.toBeNull();
    expect(host.querySelector('.is-just-created')).toBeNull();
    expect(card.classList).toContain('is-dragging');

    card.dispatchEvent(dragEvent('dragend', data));

    expect(host.querySelector('[data-project-path="Projects/After drag.md"]')?.classList).toContain(
      'is-just-created',
    );
    expect(host.querySelector('.abyss-project-table-feedback')?.textContent).toBe('');
  });

  it('settles editor navigation before focusing creation in Kanban', async () => {
    let finishCreate: ((path: string) => void) | undefined;
    const createProject = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finishCreate = resolve;
        }),
    );
    const finalStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const intermediateStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
    const existing = project();
    const intermediate = project({
      path: 'Projects/Kanban editor.md',
      name: 'Kanban editor',
      statusId: intermediateStatus.id,
    });
    const created = { ...intermediate, statusId: finalStatus.id };
    const { host, view, settings } = mountView([existing], { createProject });
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    clickView(host, 'Kanban');
    expectDefined(
      host.querySelector<HTMLButtonElement>(
        `.abyss-project-kanban-column[data-status-key="id:${finalStatus.id}"] .abyss-project-kanban-column-create`,
      ),
    ).click();
    const composer = expectDefined(
      host.querySelector<HTMLInputElement>('.abyss-project-creation-name'),
    );
    composer.value = created.name;
    composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    view.update([existing, intermediate]);
    const start = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/A.md"] [data-column-id="start"]',
      ),
    );
    start.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const editor = expectDefined(
      start.querySelector<HTMLInputElement>('.abyss-project-editor-input'),
    );
    view.update([existing, created]);
    finishCreate?.(created.path);
    await flushMicrotasks();
    expect(host.querySelector('.is-just-created')).toBeNull();

    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(
      activeDocument.activeElement?.closest<HTMLElement>('.abyss-project-kanban-card')?.dataset[
        'projectPath'
      ],
    ).toBe(created.path);
    expect(view.selectedProjectPath()).toBe(created.path);
    expect(
      host.querySelector(
        '.abyss-project-kanban-card[data-project-path="Projects/Kanban editor.md"]',
      )?.classList,
    ).toContain('is-just-created');
  });

  it('reveals an unscheduled Timeline creation inside its collapsed group', async () => {
    let finishCreate: ((path: string) => void) | undefined;
    const createProject = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finishCreate = resolve;
        }),
    );
    const config = structuredClone(DEFAULT_SETTINGS);
    config.projects.defaultStatusId = expectDefined(config.projects.statuses[0]).id;
    config.projects.overviewView = 'timeline';
    config.projects.timeline = buildDefaultProjectTimelineSettings(config.projects.table);
    config.projects.timeline.groupBy = 'status';
    config.projects.timeline.showUnscheduled = false;
    const existing = project();
    const created = project({
      path: 'Projects/Timeline creation.md',
      name: 'Timeline creation',
      frontmatter: {},
    });
    const { host, view } = mountView([existing], { createProject, settings: config });
    const header = expectDefined(
      host.querySelector<HTMLButtonElement>('.abyss-project-timeline-group-header'),
    );
    header.click();
    await flushMicrotasks();
    expect(header.getAttribute('aria-expanded')).toBe('false');
    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-projects-new')).click();
    const composer = expectDefined(
      host.querySelector<HTMLInputElement>('.abyss-project-creation-name'),
    );
    composer.value = created.name;
    composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    view.update([existing, created]);
    finishCreate?.(created.path);
    await flushMicrotasks();

    expect(config.projects.timeline.showUnscheduled).toBe(true);
    expect(header.getAttribute('aria-expanded')).toBe('true');
    expect(
      host.querySelector('[data-project-path="Projects/Timeline creation.md"]')?.classList,
    ).toContain('is-just-created');
    expect(view.selectedProjectPath()).toBe(created.path);
  });

  it('moves board focus to a surviving card and then the board when projects disappear', () => {
    const first = project();
    const second = project({ path: 'Projects/B.md', name: 'B project' });
    const { host, view } = mountView([first, second]);
    clickView(host, 'Kanban');
    const firstCard = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/A.md"]',
      ),
    );
    firstCard.focus();

    view.update([second]);

    expect(
      activeDocument.activeElement?.closest<HTMLElement>('.abyss-project-kanban-card')?.dataset[
        'projectPath'
      ],
    ).toBe('Projects/B.md');

    view.update([]);

    const board = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban'));
    expect(board.contains(activeDocument.activeElement)).toBe(true);
    expect(activeDocument.activeElement).toBe(
      host.querySelector<HTMLElement>('.abyss-project-kanban-scroll'),
    );
  });

  it('returns collapsed card focus to the board without stealing search or external focus', () => {
    const status = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const { host, view, settings } = mountView();
    clickView(host, 'Kanban');
    const start = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-kanban-card [data-column-id="start"]'),
    );
    start.focus();
    const kanban = expectDefined(settings.projects.kanban);
    kanban.collapsedColumns = [`id:${status.id}`];

    view.refreshFields();

    expect(activeDocument.activeElement).toBe(
      host.querySelector<HTMLElement>('.abyss-project-kanban-scroll'),
    );

    const search = expectDefined(host.querySelector<HTMLInputElement>('.abyss-center-search'));
    search.focus();
    view.update([]);
    expect(activeDocument.activeElement).toBe(search);

    const outside = activeDocument.body.createEl('button', { attr: { type: 'button' } });
    outside.focus();
    view.update([project()]);
    expect(activeDocument.activeElement).toBe(outside);
  });

  it('reveals a moved card through its destination column on the first update', () => {
    const sourceStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const destinationStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
    const moving = project({
      path: 'Projects/Z.md',
      name: 'Z project',
      statusId: sourceStatus.id,
      frontmatter: { start: '2026-09-02', end: '2026-09-30' },
    });
    const preceding = project({
      path: 'Projects/B.md',
      name: 'B project',
      statusId: destinationStatus.id,
      frontmatter: { start: '2026-09-01', end: '2026-09-30' },
    });
    const { host, view } = mountView([moving, preceding]);
    clickView(host, 'Kanban');
    const sourceBody = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${sourceStatus.id}"] .abyss-project-kanban-column-body`,
      ),
    );
    const destinationBody = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${destinationStatus.id}"] .abyss-project-kanban-column-body`,
      ),
    );

    view.update([{ ...moving, statusId: destinationStatus.id }, preceding]);

    const precedingStart = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/B.md"] [data-column-id="start"]',
      ),
    );
    const movedStart = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban-card[data-project-path="Projects/Z.md"] [data-column-id="start"]',
      ),
    );
    const board = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-scroll'));
    const destinationHeader = expectDefined(
      destinationBody.parentElement?.querySelector<HTMLElement>(
        '.abyss-project-kanban-column-header',
      ),
    );
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this === board) return rectangle(40, 100, 340, 300);
      if (this === sourceBody) return rectangle(360, 140, 632, 300);
      if (this === destinationBody) return rectangle(40, 140, 312, 300);
      if (this === destinationHeader) return rectangle(40, 100, 312, 140);
      if (this === precedingStart) return rectangle(80, 170, 240, 204);
      if (this === movedStart) return rectangle(80, 330, 240, 364);
      return rectangle(0, 0, 0, 0);
    });
    sourceBody.scrollTop = 13;
    destinationBody.scrollTop = 17;
    precedingStart.focus();

    precedingStart.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));

    expect(activeDocument.activeElement).toBe(movedStart);
    expect(destinationBody.scrollTop).toBeGreaterThan(17);
    expect(sourceBody.scrollTop).toBe(13);
  });

  it('guards group collapse and board option mutations behind a rejected editor', async () => {
    const rejected: ProjectEditResult = {
      applied: [],
      failed: [{ path: 'Projects/A.md', message: 'Source changed' }],
    };
    const applyEdits = vi.fn().mockResolvedValue(rejected);
    const { host, settings } = mountView(undefined, {
      applyEdits,
      history: new ProjectEditHistory(applyEdits),
    });
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.groupBy = 'property:Budget';
    clickView(host, 'Kanban');
    const start = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-kanban [data-column-id="start"]'),
    );
    start.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const input = expectDefined(start.querySelector<HTMLInputElement>('input[type="date"]'));
    input.value = '2026-10-02';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const groupHeader = expectDefined(
      host.querySelector<HTMLButtonElement>('.abyss-project-kanban-group-header'),
    );
    const groupBody = expectDefined(groupHeader.nextElementSibling as HTMLElement | null);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    groupHeader.click();
    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
    const popover = expectDefined(host.querySelector<HTMLElement>('.abyss-view-state-popover'));
    chooseViewOption(host, 'Description', '2 lines');
    await flushMicrotasks();

    expect(groupBody.hidden).toBe(false);
    expect(settings.projects.kanban.descriptionLines).toBe(1);
    expect(input.isConnected).toBe(true);
    expect(host.querySelector('.abyss-view-state-popover')).toBe(popover);
    expect(
      Array.from(
        viewOptionRow(popover, 'Description').querySelectorAll<HTMLButtonElement>(
          '.abyss-view-state-option',
        ),
      )
        .find(
          (button) =>
            button.querySelector('.abyss-view-state-option-label')?.textContent === '1 line',
        )
        ?.getAttribute('aria-pressed'),
    ).toBe('true');
    expect(log).toHaveBeenCalledExactlyOnceWith('[abyss-tasks] Could not save project property', {
      property: 'start',
      cause: objectMatching<Error>({ name: 'Error', message: 'Source changed' }),
    });
  });

  it('excludes collapsed group cells from selection and renders structured group content', async () => {
    vi.spyOn(MarkdownRenderer, 'render').mockImplementation(async (_app, markdown, holder) => {
      const anchor = holder.createEl('a', { cls: 'internal-link', text: markdown });
      anchor.setAttribute('data-href', 'People/Owner');
    });
    const a = project({
      frontmatter: {
        start: '2026-09-01',
        end: '2026-09-30',
        description: 'A concise project description',
        Budget: 42,
        Lead: '[[People/Owner]]',
      },
    });
    const { host, view, settings } = mountView([a], {
      catalog: catalog([{ name: 'Lead', type: 'text' }]),
    });
    settings.projects.propertyDefinitions['property:Lead'] = {
      type: 'text',
      presets: [
        {
          value: '[[People/Owner]]',
          displayName: 'Lead alias',
          display: 'dot',
          color: '#123456',
        },
      ],
    };
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.groupBy = 'property:Lead';
    clickView(host, 'Kanban');
    await flushMicrotasks();
    const header = expectDefined(
      host.querySelector<HTMLButtonElement>('.abyss-project-kanban-group-header'),
    );
    const label = expectDefined(header.querySelector<HTMLElement>('.abyss-projects-group-label'));
    expect(label.querySelector('a.internal-link')?.textContent).toBe('Lead alias');
    expect(header.querySelector('.abyss-projects-group-count')?.textContent).toBe('• 1');
    expect(header.querySelectorAll('.abyss-status-dot')).toHaveLength(1);
    const start = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-kanban [data-column-id="start"]'),
    );
    start.focus();
    expect(view.selectedProjectPath()).toBe('Projects/A.md');

    header.click();
    await flushMicrotasks();

    expect(expectDefined(header.nextElementSibling as HTMLElement | null).hidden).toBe(true);
    expect(view.selectedProjectPath()).toBeUndefined();
  });

  it('evicts collapsed-column cells and excludes them from selection', async () => {
    const { host, view } = mountView();
    clickView(host, 'Kanban');
    const start = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-kanban [data-column-id="start"]'),
    );
    const column = expectDefined(start.closest<HTMLElement>('.abyss-project-kanban-column'));
    start.focus();
    expect(view.selectedProjectPath()).toBe('Projects/A.md');

    expectDefined(
      column.querySelector<HTMLButtonElement>('.abyss-project-kanban-column-toggle'),
    ).click();
    await flushMicrotasks();

    expect(column.classList.contains('is-collapsed')).toBe(true);
    expect(start.isConnected).toBe(false);
    expect(view.selectedProjectPath()).toBeUndefined();
  });

  it('reconciles Timeline selection after collapsing and expanding a group', async () => {
    const { host, view } = mountView();
    clickView(host, 'Timeline');
    const start = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-timeline [data-column-id="start"]'),
    );
    start.click();
    expect(view.selectedProjectPath()).toBe('Projects/A.md');
    const header = expectDefined(
      host.querySelector<HTMLButtonElement>('.abyss-project-timeline-group-header'),
    );

    header.click();
    await flushMicrotasks();
    expect(header.getAttribute('aria-expanded')).toBe('false');
    expect(view.selectedProjectPath()).toBeUndefined();

    header.click();
    await flushMicrotasks();
    expect(start.isConnected).toBe(false);
    start.click();
    expect(view.selectedProjectPath()).toBeUndefined();
    expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-timeline [data-column-id="start"]'),
    ).click();
    expect(header.getAttribute('aria-expanded')).toBe('true');
    expect(view.selectedProjectPath()).toBe('Projects/A.md');
  });

  it('does not offer a Show date range action for an offscreen Timeline row', () => {
    const future = project({
      frontmatter: { start: '2045-06-28', end: '2045-06-29' },
    });
    const showMenu = vi.spyOn(Menu.prototype, 'showAtPosition');
    const { host, settings } = mountView([future]);
    settings.projects.timeline = buildDefaultProjectTimelineSettings(settings.projects.table);
    clickView(host, 'Timeline');
    const name = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-timeline [data-column-id="name"]'),
    );
    name.focus();
    const event = new KeyboardEvent('keydown', {
      key: 'F10',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });

    name.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(showMenu).toHaveBeenCalledOnce();
    const menu = expectDefined(showMenu.mock.instances[0]) as Menu;
    expect(menuItems(menu).some(({ title__ }) => title__ === 'Show date range')).toBe(false);
    expect(host.querySelector('.abyss-project-timeline-boundary-marker')).not.toBeNull();
  });

  it('keeps a rejected Timeline editor visible when group collapse is requested', async () => {
    const rejected: ProjectEditResult = {
      applied: [],
      failed: [{ path: 'Projects/A.md', message: 'Source changed' }],
    };
    const applyEdits = vi.fn().mockResolvedValue(rejected);
    const { host } = mountView(undefined, {
      applyEdits,
      history: new ProjectEditHistory(applyEdits),
    });
    clickView(host, 'Timeline');
    const start = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-timeline [data-column-id="start"]'),
    );
    start.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const input = expectDefined(start.querySelector<HTMLInputElement>('input[type="date"]'));
    input.value = '2026-10-02';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const header = expectDefined(
      host.querySelector<HTMLButtonElement>('.abyss-project-timeline-group-header'),
    );
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    header.click();
    await flushMicrotasks();

    expect(header.getAttribute('aria-expanded')).toBe('true');
    expect(start.contains(input)).toBe(true);
    expect(input.value).toBe('2026-10-02');
    expect(log).toHaveBeenCalledExactlyOnceWith('[abyss-tasks] Could not save project property', {
      property: 'start',
      cause: objectMatching<Error>({ name: 'Error', message: 'Source changed' }),
    });
  });

  it.each(['Kanban', 'Timeline'] as const)(
    'keeps a rejected table editor and blocks a requested %s switch',
    async (mode) => {
      const rejected: ProjectEditResult = {
        applied: [],
        failed: [{ path: 'Projects/A.md', message: 'Source changed' }],
      };
      const applyEdits = vi.fn().mockResolvedValue(rejected);
      const { host, settings } = mountView(undefined, {
        applyEdits,
        history: new ProjectEditHistory(applyEdits),
      });
      const end = expectDefined(
        host.querySelector<HTMLElement>('.abyss-project-table-cell[data-column-id="end"]'),
      );
      end.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      const input = expectDefined(end.querySelector<HTMLInputElement>('input[type="date"]'));
      input.value = '2026-10-02';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      clickView(host, mode);
      await flushMicrotasks();

      expect(settings.projects.overviewView).not.toBe(mode.toLocaleLowerCase());
      expect(host.querySelector(`.abyss-project-${mode.toLocaleLowerCase()}`)).toBeNull();
      expect(end.contains(input)).toBe(true);
      expect(input.value).toBe('2026-10-02');
      expect(log).toHaveBeenCalledExactlyOnceWith('[abyss-tasks] Could not save project property', {
        property: 'end',
        cause: objectMatching<Error>({ name: 'Error', message: 'Source changed' }),
      });
    },
  );

  it('keeps board receipts in the shared projection across a view switch and Undo', async () => {
    const { host, settings, applyEdits } = mountView();
    settings.projects.table.columns.push({ id: 'property:Budget', visible: true });
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.fields = [{ id: 'property:Budget', visible: true }];
    clickView(host, 'Kanban');
    const budget = expectDefined(
      host.querySelector<HTMLElement>('[data-column-id="property:Budget"]'),
    );
    budget.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const input = expectDefined(budget.querySelector<HTMLInputElement>('input[type="number"]'));
    input.value = '84';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flushMicrotasks();

    clickView(host, 'Table');
    const tableBudget = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-table-cell[data-column-id="property:Budget"]',
      ),
    );
    expect(tableBudget.textContent).toContain('84');
    tableBudget.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }),
    );
    await flushMicrotasks();

    expect(applyEdits).toHaveBeenCalledTimes(2);
    expect(expectDefined(applyEdits.mock.calls[1])[0][0]).toMatchObject({
      path: 'Projects/A.md',
      value: 42,
      expectedValue: 84,
    });
    clickView(host, 'Kanban');
    expect(
      host.querySelector('.abyss-project-kanban [data-column-id="property:Budget"]')?.textContent,
    ).toContain('42');
  });

  it('keeps false and zero card values visible and exposes explicit field reordering', () => {
    const { host, settings } = mountView([project({ frontmatter: { Budget: 0, Flag: false } })]);
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.fields = [
      { id: 'property:Budget', visible: true },
      { id: 'property:Flag', visible: true },
    ];
    clickView(host, 'Kanban');

    expect(
      Array.from(host.querySelectorAll('.abyss-project-kanban-field-label'), ({ textContent }) =>
        textContent.trim(),
      ),
    ).toEqual(['Budget', 'Flag']);
    expect(
      host.querySelector('.abyss-project-kanban [data-column-id="property:Budget"]')?.textContent,
    ).toContain('0');
    expect(
      host.querySelector<HTMLInputElement>(
        '.abyss-project-kanban [data-column-id="property:Flag"] input[type="checkbox"]',
      )?.checked,
    ).toBe(false);

    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
    const fieldsRow = expectDefined(
      Array.from(host.querySelectorAll<HTMLElement>('.abyss-view-state-row')).find(
        (row) => row.querySelector('.abyss-view-state-row-label')?.textContent === 'Card fields',
      ),
    );
    expectDefined(fieldsRow.querySelector<HTMLButtonElement>('.abyss-view-state-row-main')).click();
    expectDefined(
      fieldsRow.querySelector<HTMLButtonElement>('[aria-label="Move Flag up"]'),
    ).click();

    expect(settings.projects.kanban.fields.map(({ id }) => id)).toEqual([
      'property:Flag',
      'property:Budget',
    ]);
    expect(
      Array.from(host.querySelectorAll('.abyss-project-kanban-field-label'), ({ textContent }) =>
        textContent.trim(),
      ),
    ).toEqual(['Flag', 'Budget']);
  });

  it('moves table and Kanban fields through adjacent visible rows while retaining hidden fields', async () => {
    const { host, settings } = mountView();
    const hiddenStart = expectDefined(
      settings.projects.table.columns.find(({ id }) => id === 'start'),
    );
    hiddenStart.visible = false;
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);

    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
    const table = expectDefined(directViewOptionRows(host)[2]);
    expectDefined(
      table.querySelector<HTMLButtonElement>(':scope > .abyss-view-state-row-main'),
    ).click();
    const columns = viewOptionRow(table, 'Columns');
    expectDefined(
      columns.querySelector<HTMLButtonElement>(':scope > .abyss-view-state-row-main'),
    ).click();
    expectDefined(
      columns.querySelector<HTMLButtonElement>('[aria-label="Move Progress down"]'),
    ).click();
    await flushMicrotasks();

    expect(
      settings.projects.table.columns.filter(({ visible }) => visible).map(({ id }) => id),
    ).toEqual(['name', 'status', 'end', 'progress']);
    expect(hiddenStart.visible).toBe(false);

    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
    settings.projects.kanban.fields = [
      { id: 'property:Budget', visible: true },
      { id: 'start', visible: false },
      { id: 'property:Flag', visible: true },
    ];
    clickView(host, 'Kanban');
    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
    const kanban = expectDefined(directViewOptionRows(host)[2]);
    expectDefined(
      kanban.querySelector<HTMLButtonElement>(':scope > .abyss-view-state-row-main'),
    ).click();
    const cardFields = viewOptionRow(kanban, 'Card fields');
    expectDefined(
      cardFields.querySelector<HTMLButtonElement>(':scope > .abyss-view-state-row-main'),
    ).click();
    expectDefined(
      cardFields.querySelector<HTMLButtonElement>('[aria-label="Move Budget down"]'),
    ).click();
    await flushMicrotasks();

    expect(
      settings.projects.kanban.fields.filter(({ visible }) => visible).map(({ id }) => id),
    ).toEqual(['property:Flag', 'property:Budget']);
    expect(settings.projects.kanban.fields.find(({ id }) => id === 'start')?.visible).toBe(false);
  });

  it('keeps table Name mandatory while toggling and reordering columns in place', async () => {
    const { host, settings } = mountView();
    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
    const roots = directViewOptionRows(host);
    expect(
      roots.map((row) =>
        row
          .querySelector(':scope > .abyss-view-state-row-main .abyss-view-state-row-label')
          ?.textContent.trim(),
      ),
    ).toEqual(['Group by', 'Sort by', 'Table']);
    const table = expectDefined(roots[2]);
    expectDefined(
      table.querySelector<HTMLButtonElement>(':scope > .abyss-view-state-row-main'),
    ).click();
    const columns = viewOptionRow(table, 'Columns');
    expectDefined(
      columns.querySelector<HTMLButtonElement>(':scope > .abyss-view-state-row-main'),
    ).click();
    const name = optionRow(columns, 'Name');
    const nameToggle = expectDefined(
      name.querySelector<HTMLButtonElement>('.abyss-view-state-option'),
    );

    expect(nameToggle.disabled).toBe(true);
    expect(name.querySelector('.abyss-view-state-option-required')?.textContent).toBe('Required');
    expect(name.querySelector('[aria-label^="Move Name "]')).toBeNull();
    const status = optionRow(columns, 'Status');
    expectDefined(status.querySelector<HTMLButtonElement>('.abyss-view-state-option')).click();
    await flushMicrotasks();
    expect(settings.projects.table.columns.find(({ id }) => id === 'status')?.visible).toBe(false);

    const moveEnd = expectDefined(
      columns.querySelector<HTMLButtonElement>('[aria-label="Move End up"]'),
    );
    const popover = expectDefined(host.querySelector<HTMLElement>('.abyss-view-state-popover'));
    popover.scrollTop = 180;
    const optionsHost = expectDefined(moveEnd.closest<HTMLElement>('.abyss-view-state-options'));
    const nativeAppend = optionsHost.append.bind(optionsHost);
    vi.spyOn(optionsHost, 'append').mockImplementation((...nodes: Array<Node | string>) => {
      if (nodes.some((node) => node instanceof Node && node.isConnected)) popover.scrollTop = 0;
      nativeAppend(...nodes);
    });
    moveEnd.focus();
    moveEnd.click();
    await flushMicrotasks();
    expect(settings.projects.table.columns.map(({ id }) => id)).toEqual([
      'name',
      'status',
      'progress',
      'tracked',
      'end',
      'start',
    ]);
    expect(popover.scrollTop).toBe(180);
    expect(activeDocument.activeElement).toBe(moveEnd);
    expect(activeDocument.activeElement?.getAttribute('aria-label')).toBe('Move End up');
  });

  it('keeps nested date menus owned through DOM selection, cancellation, and dismissal', async () => {
    const { host, settings } = mountView();
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    const show = renderShownMenuInDocument();
    const hideMenus = vi.spyOn(Menu.prototype, 'hide');

    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
    await flushMicrotasks();
    const table = expectDefined(directViewOptionRows(host)[2]);
    expectDefined(
      table.querySelector<HTMLButtonElement>(':scope > .abyss-view-state-row-main'),
    ).click();
    const columns = viewOptionRow(table, 'Columns');
    expectDefined(
      columns.querySelector<HTMLButtonElement>(':scope > .abyss-view-state-row-main'),
    ).click();
    const tableStart = optionRow(columns, 'Start');
    const tableStartToggle = expectDefined(
      tableStart.querySelector<HTMLButtonElement>('.abyss-view-state-option'),
    );
    const tableStartAction = expectDefined(
      tableStart.querySelector<HTMLButtonElement>('.abyss-view-state-option-action'),
    );

    expect(tableStartToggle.getAttribute('aria-pressed')).toBe('true');
    for (const [label, display] of [
      ['Raw', 'raw'],
      ['Relative', 'relative'],
      ['Pretty', 'pretty'],
    ] as const) {
      tableStartAction.click();
      const menu = lastShownMenu(show);
      expect(menuItems(menu).map(({ title__ }) => title__)).toEqual(['Pretty', 'Raw', 'Relative']);
      clickRenderedMenuItem(menu, label);
      await flushMicrotasks();
      expect(settings.projects.table.columns.find(({ id }) => id === 'start')?.dateDisplay).toBe(
        display,
      );
      expect(host.querySelector('.abyss-view-state-popover')).not.toBeNull();
      expect(
        table.querySelector(':scope > .abyss-view-state-row-main')?.getAttribute('aria-expanded'),
      ).toBe('true');
      expect(
        columns.querySelector(':scope > .abyss-view-state-row-main')?.getAttribute('aria-expanded'),
      ).toBe('true');
      expect(activeDocument.activeElement).toBe(tableStartAction);
    }
    expect(
      settings.projects.kanban.fields.find(({ id }) => id === 'start')?.dateDisplay,
    ).toBeUndefined();

    tableStartAction.click();
    let menu = lastShownMenu(show);
    menu.hide();
    menuDom(menu).remove();
    expect(activeDocument.activeElement).toBe(tableStartAction);
    activeDocument.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(host.querySelector('.abyss-view-state-popover')).toBeNull();

    clickView(host, 'Kanban');
    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
    await flushMicrotasks();
    const kanban = expectDefined(directViewOptionRows(host)[2]);
    expectDefined(
      kanban.querySelector<HTMLButtonElement>(':scope > .abyss-view-state-row-main'),
    ).click();
    const cardFields = viewOptionRow(kanban, 'Card fields');
    expectDefined(
      cardFields.querySelector<HTMLButtonElement>(':scope > .abyss-view-state-row-main'),
    ).click();
    const boardStart = optionRow(cardFields, 'Start');
    const boardStartToggle = expectDefined(
      boardStart.querySelector<HTMLButtonElement>('.abyss-view-state-option'),
    );
    const boardStartAction = expectDefined(
      boardStart.querySelector<HTMLButtonElement>('.abyss-view-state-option-action'),
    );
    expect(boardStartToggle.getAttribute('aria-pressed')).toBe('true');
    for (const [label, display] of [
      ['Raw', 'raw'],
      ['Relative', 'relative'],
      ['Pretty', 'pretty'],
    ] as const) {
      boardStartAction.click();
      menu = lastShownMenu(show);
      clickRenderedMenuItem(menu, label);
      await flushMicrotasks();
      expect(settings.projects.kanban.fields.find(({ id }) => id === 'start')?.dateDisplay).toBe(
        display,
      );
      expect(host.querySelector('.abyss-view-state-popover')).not.toBeNull();
      expect(activeDocument.activeElement).toBe(boardStartAction);
    }
    expect(settings.projects.table.columns.find(({ id }) => id === 'start')?.dateDisplay).toBe(
      'pretty',
    );

    boardStartAction.click();
    menu = lastShownMenu(show);
    menu.hide();
    menuDom(menu).remove();
    expect(activeDocument.activeElement).toBe(boardStartAction);
    expectDefined(host.querySelector<HTMLElement>('.abyss-view-state-popover')).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    expect(host.querySelector('.abyss-view-state-popover')).toBeNull();
    expect(activeDocument.activeElement).toBe(
      host.querySelector<HTMLButtonElement>('.abyss-view-state-btn'),
    );

    const viewOptions = expectDefined(
      host.querySelector<HTMLButtonElement>('.abyss-view-state-btn'),
    );
    viewOptions.click();
    const reopenedKanban = expectDefined(directViewOptionRows(host)[2]);
    expectDefined(
      reopenedKanban.querySelector<HTMLButtonElement>(':scope > .abyss-view-state-row-main'),
    ).click();
    const reopenedFields = viewOptionRow(reopenedKanban, 'Card fields');
    expectDefined(
      reopenedFields.querySelector<HTMLButtonElement>(':scope > .abyss-view-state-row-main'),
    ).click();
    expectDefined(
      optionRow(reopenedFields, 'Start').querySelector<HTMLButtonElement>(
        '.abyss-view-state-option-action',
      ),
    ).click();
    const hidesBeforeParentTeardown = hideMenus.mock.calls.length;

    viewOptions.click();

    expect(host.querySelector('.abyss-view-state-popover')).toBeNull();
    expect(hideMenus).toHaveBeenCalledTimes(hidesBeforeParentTeardown + 1);
  });

  it('shows the full description without retaining a line clamp', async () => {
    const description = 'First line\nSecond line\nThird line';
    const { host, settings } = mountView([project({ frontmatter: { description } })]);
    clickView(host, 'Kanban');

    chooseViewOption(host, 'Description', 'Full');
    await flushMicrotasks();

    expect(settings.projects.kanban?.descriptionLines).toBe('full');
    const rendered = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-kanban-description'),
    );
    expect(rendered.hidden).toBe(false);
    expect(rendered.classList.contains('is-full')).toBe(true);
    expect(rendered.style.getPropertyValue('--abyss-project-description-lines')).toBe('');
  });

  it('updates open card-field controls and retains detached presentation while hidden', async () => {
    const { host, settings } = mountView();
    settings.projects.table.columns.push({
      id: 'property:Budget',
      label: 'Table cost',
      visible: false,
    });
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.fields = [
      { id: 'start', visible: true },
      { id: 'end', visible: true },
      { id: 'property:Budget', label: 'Board cost', visible: true },
    ];
    clickView(host, 'Kanban');
    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
    const row = viewOptionRow(host, 'Card fields');
    expectDefined(row.querySelector<HTMLButtonElement>('.abyss-view-state-row-main')).click();
    const budget = expectDefined(
      Array.from(row.querySelectorAll<HTMLButtonElement>('.abyss-view-state-option')).find(
        (button) =>
          button.querySelector('.abyss-view-state-option-label')?.textContent === 'Board cost',
      ),
    );

    budget.click();
    await flushMicrotasks();

    expect(budget.getAttribute('aria-pressed')).toBe('false');
    expect(row.querySelector('.abyss-view-state-row-value')?.textContent).toBe('2 shown');
    const configured = expectDefined(
      settings.projects.kanban.fields.find(({ id }) => id === 'property:Budget'),
    );
    expect(configured).toMatchObject({ label: 'Board cost', visible: false });
    expectDefined(
      settings.projects.table.columns.find(({ id }) => id === 'property:Budget'),
    ).label = 'Updated table cost';

    budget.click();
    await flushMicrotasks();

    expect(budget.getAttribute('aria-pressed')).toBe('true');
    expect(row.querySelector('.abyss-view-state-row-value')?.textContent).toBe('3 shown');
    expect(configured).toMatchObject({ label: 'Board cost', visible: true });
    const moveEnd = expectDefined(
      row.querySelector<HTMLButtonElement>('[aria-label="Move End up"]'),
    );
    moveEnd.focus();
    moveEnd.click();
    await flushMicrotasks();
    const selectedLabels = Array.from(
      row.querySelectorAll<HTMLElement>('.abyss-view-state-option-row'),
    ).flatMap((optionRow) =>
      optionRow.querySelector('.abyss-view-state-option')?.getAttribute('aria-pressed') === 'true'
        ? [optionRow.querySelector('.abyss-view-state-option-label')?.textContent]
        : [],
    );
    expect(selectedLabels.slice(0, 3)).toEqual(['End', 'Start', 'Board cost']);
    expect(activeDocument.activeElement?.getAttribute('aria-label')).toBe('Move End up');
  });

  it('treats an all-cancelled project as empty progress until empty progress is enabled', () => {
    const cancelled = project({
      stats: {
        total: 4,
        done: 0,
        cancelled: 4,
        inProgress: 0,
        tracked: { closedMs: 0, openStartsMs: [] },
      },
    });
    const { host, view, settings } = mountView([cancelled]);
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.showEmptyProgress = false;
    clickView(host, 'Kanban');
    const progress = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-kanban-progress'),
    );
    expect(progress.hidden).toBe(true);

    settings.projects.kanban.showEmptyProgress = true;
    view.refreshFields();

    expect(progress.hidden).toBe(false);
  });

  it.each([
    ['Novel', 'NOVEL'],
    ['Résumé', 'RE\u0301SUME\u0301'],
  ])('renders raw Kanban dates for configured %s with equivalent saved %s', (configured, saved) => {
    const raw = '2026-09-10';
    const { host, settings, view } = mountView([project({ frontmatter: { [configured]: raw } })]);
    settings.projects.propertyDefinitionsVersion = 1;
    settings.projects.propertyDefinitions[`property:${configured}`] = { type: 'date' };
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.fields = [
      {
        id: `property:${saved}`,
        visible: true,
        label: 'Saved date label',
        dateDisplay: 'raw',
      },
    ];
    const savedFields = structuredClone(settings.projects.kanban.fields);
    view.refreshFields();
    clickView(host, 'Kanban');

    const value = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban .abyss-project-kanban-field-value[data-column-id="property:${configured}"]`,
      ),
    );
    expect(value.textContent).toBe(raw);
    expect(value.querySelector('.abyss-project-pretty-date')).toBeNull();
    expect(host.querySelector('.abyss-project-kanban-field-label')?.textContent).toBe(
      'Saved date label',
    );
    expect(settings.projects.kanban.fields).toEqual(savedFields);
  });

  it('renders card dates as Pretty by default and preserves explicit Raw values', () => {
    const startRaw = '2026-09-10';
    const endRaw = '2026-09-11T00:30:00-10:00';
    const { host, settings } = mountView([
      project({ frontmatter: { start: startRaw, end: endRaw } }),
    ]);
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    expectDefined(settings.projects.kanban.fields.find(({ id }) => id === 'end')).dateDisplay =
      'raw';

    clickView(host, 'Kanban');

    const start = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban [data-column-id="start"] .abyss-project-pretty-date',
      ),
    );
    const end = expectDefined(
      host.querySelector<HTMLElement>(
        '.abyss-project-kanban .abyss-project-kanban-field-value[data-column-id="end"]',
      ),
    );
    expect(start.textContent).toBe('Sep 10, 2026');
    expect(start.getAttribute('aria-label')).toBe(startRaw);
    expect(end.textContent).toBe(endRaw);
  });

  it('detaches table aliases and relative dates when initializing board fields', () => {
    const { host, settings } = mountView();
    const start = expectDefined(settings.projects.table.columns.find(({ id }) => id === 'start'));
    start.label = 'Begins';
    start.dateDisplay = 'relative';
    settings.projects.table.columns.push({
      id: 'property:Budget',
      label: 'Cost',
      visible: false,
    });
    settings.projects.table.groupBy = 'property:Budget';

    clickView(host, 'Kanban');
    const kanban = expectDefined(settings.projects.kanban);
    expect(kanban.fields[0]).toMatchObject({
      id: 'start',
      label: 'Begins',
      dateDisplay: 'relative',
    });
    expect(kanban.fields[0]).not.toBe(start);
    expect(
      Array.from(host.querySelectorAll('.abyss-project-kanban-field-label'), ({ textContent }) =>
        textContent.trim(),
      ),
    ).toContain('Begins');
    expect(
      host.querySelector(
        '.abyss-project-kanban [data-column-id="start"] .abyss-project-relative-date',
      ),
    ).not.toBeNull();

    expectDefined(host.querySelector<HTMLButtonElement>('.abyss-view-state-btn')).click();
    const groupRow = expectDefined(
      Array.from(host.querySelectorAll<HTMLElement>('.abyss-view-state-row')).find(
        (row) => row.querySelector('.abyss-view-state-row-label')?.textContent === 'Group by',
      ),
    );
    expect(groupRow.querySelector('.abyss-view-state-row-value')?.textContent).toBe('Cost');
    const fieldsRow = expectDefined(
      Array.from(host.querySelectorAll<HTMLElement>('.abyss-view-state-row')).find(
        (row) => row.querySelector('.abyss-view-state-row-label')?.textContent === 'Card fields',
      ),
    );
    expectDefined(fieldsRow.querySelector<HTMLButtonElement>('.abyss-view-state-row-main')).click();
    const cost = expectDefined(
      Array.from(fieldsRow.querySelectorAll<HTMLButtonElement>('.abyss-view-state-option')).find(
        (button) => button.textContent.includes('Cost'),
      ),
    );
    cost.click();
    expect(expectDefined(kanban.fields.find(({ id }) => id === 'property:Budget')).label).toBe(
      'Cost',
    );
  });

  it('offers a creation plus for every configured status without changing board layout', () => {
    const createProject = vi.fn().mockResolvedValue('Projects/New.md');
    const { host } = mountView([project()], { createProject });
    clickView(host, 'Kanban');
    const scroll = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-scroll'));
    const columns = Array.from(
      scroll.querySelectorAll<HTMLElement>('.abyss-project-kanban-column'),
    );
    const children = Array.from(scroll.children);
    const pluses = Array.from(
      host.querySelectorAll<HTMLButtonElement>('.abyss-project-kanban-column-create'),
    );

    expect(pluses.filter(({ hidden }) => hidden === false)).toHaveLength(
      DEFAULT_SETTINGS.projects.statuses.length,
    );
    pluses[0]?.click();

    expect(Array.from(scroll.children)).toEqual(children);
    expect(
      Array.from(scroll.querySelectorAll<HTMLElement>('.abyss-project-kanban-column')),
    ).toEqual(columns);
    expect(host.querySelector('.abyss-project-creation-composer')).not.toBeNull();
    expect(pluses[0]?.getAttribute('aria-label')).toContain('Create project in');
  });

  it('reveals only the created project column and exact transient group', () => {
    const config = structuredClone(DEFAULT_SETTINGS);
    config.projects.kanban = buildDefaultProjectKanbanSettings(config.projects.table);
    config.projects.kanban.groupBy = 'start';
    config.projects.overviewView = 'kanban';
    const done = expectDefined(config.projects.statuses[2]);
    const activeStatus = expectDefined(config.projects.statuses[0]);
    const target = project({ path: 'Projects/New.md', frontmatter: { start: '2026-09-01' } });
    const otherGroup = project({
      path: 'Projects/Other.md',
      frontmatter: { start: '2026-10-01' },
    });
    const otherColumn = project({
      path: 'Projects/Done.md',
      statusId: done.id,
      frontmatter: { start: '2026-11-01' },
    });
    const { host, view } = mountView([target, otherGroup, otherColumn], { settings: config });
    const targetHeader = expectDefined(
      host.querySelector<HTMLButtonElement>(
        '[data-group-key="value:2026-09-01"] .abyss-project-kanban-group-header',
      ),
    );
    const unrelatedHeader = expectDefined(
      host.querySelector<HTMLButtonElement>(
        '[data-group-key="value:2026-10-01"] .abyss-project-kanban-group-header',
      ),
    );
    targetHeader.click();
    unrelatedHeader.click();
    const activeColumn = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${activeStatus.id}"]`,
      ),
    );
    const doneColumn = expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban-column[data-status-key="id:${done.id}"]`,
      ),
    );
    expectDefined(
      activeColumn.querySelector<HTMLButtonElement>('.abyss-project-kanban-column-toggle'),
    ).click();
    expectDefined(
      doneColumn.querySelector<HTMLButtonElement>('.abyss-project-kanban-column-toggle'),
    ).click();
    const board = (
      view as unknown as {
        kanbanView_abyssPrivate: { revealProject(path: string): void };
      }
    ).kanbanView_abyssPrivate;

    board.revealProject(target.path);

    expect(activeColumn.classList).not.toContain('is-collapsed');
    expect(doneColumn.classList).toContain('is-collapsed');
    expect(
      expectDefined(
        activeColumn.querySelector<HTMLElement>(
          '[data-group-key="value:2026-09-01"] .abyss-project-kanban-group-header',
        ),
      )
        .closest<HTMLElement>('.abyss-project-kanban-group')
        ?.querySelector<HTMLElement>('.abyss-project-kanban-group-body')?.hidden,
    ).toBe(false);
    expect(
      unrelatedHeader
        .closest<HTMLElement>('.abyss-project-kanban-group')
        ?.querySelector<HTMLElement>('.abyss-project-kanban-group-body')?.hidden,
    ).toBe(true);
  });
});

describe('project overview cell lists', () => {
  interface ListedCell {
    readonly identity: ProjectTableSelectableCell;
    readonly project: Project;
    readonly field: ProjectFieldCatalogItem;
    readonly ownedClear: OwnedInferredPropertyClear | undefined;
  }

  interface ListedSurface {
    cells(): { readonly cells: readonly ListedCell[] };
    renderedCells(): readonly ListedCell[];
  }

  interface ListedInternals {
    readonly kanbanView_abyssPrivate?: ListedSurface;
    readonly timelineView_abyssPrivate?: ListedSurface;
  }

  /** What the parity check compares per cell: identity, project, field id and type, owned clear. */
  function listed(cells: readonly ListedCell[]) {
    return cells.map(({ identity, project: owner, field, ownedClear }) => ({
      identity,
      path: owner.path,
      fieldId: field.id,
      fieldType: field.type,
      ownedClear,
    }));
  }

  /** A view's cell list beside the cells it mounted. */
  function surfaceLists(surface: ListedSurface | undefined) {
    const shown = expectDefined(surface);
    return { projected: listed(shown.cells().cells), rendered: listed(shown.renderedCells()) };
  }

  /** The board's cell list beside the cells it mounted. */
  function kanbanLists(view: ProjectsTableView) {
    return surfaceLists((view as unknown as ListedInternals).kanbanView_abyssPrivate);
  }

  /** The Timeline's cell list beside the cells it mounted. */
  function timelineLists(view: ProjectsTableView) {
    return surfaceLists((view as unknown as ListedInternals).timelineView_abyssPrivate);
  }

  /** Each listed cell as `A:name`, its project note's name and its field. */
  function names(cells: ReturnType<typeof listed>): string[] {
    return cells.map(({ path, fieldId }) => `${path.slice('Projects/'.length, -3)}:${fieldId}`);
  }

  const secondStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);

  /** A with every field and a percent, B with a Start only and no tasks, C in the next column. */
  function listedProjects(): Project[] {
    return [
      project(),
      project({
        path: 'Projects/B.md',
        name: 'B project',
        frontmatter: { start: '2026-10-01' },
        stats: {
          total: 0,
          done: 0,
          cancelled: 0,
          inProgress: 0,
          tracked: { closedMs: 0, openStartsMs: [] },
        },
      }),
      project({
        path: 'Projects/C.md',
        name: 'C project',
        statusId: secondStatus.id,
        frontmatter: { start: '2026-09-15', end: '2026-10-01', Budget: 7 },
      }),
    ];
  }

  it.each<{
    readonly name: string;
    readonly configure?: (kanban: ProjectKanbanSettings) => void;
    readonly collapse?: string;
    readonly cells: readonly string[];
  }>([
    {
      name: 'an ungrouped board',
      cells: [
        'A:name',
        'A:description',
        'A:start',
        'A:end',
        'A:progress',
        'B:name',
        'B:start',
        'C:name',
        'C:start',
        'C:end',
        'C:progress',
      ],
    },
    {
      name: 'a board grouped by End',
      configure: (kanban) => {
        kanban.groupBy = 'end';
      },
      cells: [
        'A:name',
        'A:description',
        'A:start',
        'A:end',
        'A:progress',
        'B:name',
        'B:start',
        'C:name',
        'C:start',
        'C:end',
        'C:progress',
      ],
    },
    {
      name: 'a collapsed group',
      configure: (kanban) => {
        kanban.groupBy = 'end';
      },
      collapse: 'value:2026-09-30',
      cells: ['B:name', 'B:start', 'C:name', 'C:start', 'C:end', 'C:progress'],
    },
    {
      name: 'a collapsed column',
      configure: (kanban) => {
        kanban.collapsedColumns = [`id:${secondStatus.id}`];
      },
      cells: ['A:name', 'A:description', 'A:start', 'A:end', 'A:progress', 'B:name', 'B:start'],
    },
    {
      name: 'no description lines',
      configure: (kanban) => {
        kanban.descriptionLines = 0;
      },
      cells: [
        'A:name',
        'A:start',
        'A:end',
        'A:progress',
        'B:name',
        'B:start',
        'C:name',
        'C:start',
        'C:end',
        'C:progress',
      ],
    },
    {
      name: 'two description lines',
      configure: (kanban) => {
        kanban.descriptionLines = 2;
      },
      cells: [
        'A:name',
        'A:description',
        'A:start',
        'A:end',
        'A:progress',
        'B:name',
        'B:start',
        'C:name',
        'C:start',
        'C:end',
        'C:progress',
      ],
    },
    {
      name: 'empty progress shown',
      configure: (kanban) => {
        kanban.showEmptyProgress = true;
      },
      cells: [
        'A:name',
        'A:description',
        'A:start',
        'A:end',
        'A:progress',
        'B:name',
        'B:start',
        'B:progress',
        'C:name',
        'C:start',
        'C:end',
        'C:progress',
      ],
    },
    {
      name: 'empty fields hidden',
      configure: (kanban) => {
        kanban.fields.push({ id: 'property:Budget', visible: true });
        kanban.showEmptyFields = false;
      },
      cells: [
        'A:name',
        'A:description',
        'A:start',
        'A:end',
        'A:property:Budget',
        'A:progress',
        'B:name',
        'B:start',
        'C:name',
        'C:start',
        'C:end',
        'C:property:Budget',
        'C:progress',
      ],
    },
    {
      name: 'empty fields shown',
      configure: (kanban) => {
        kanban.fields.push({ id: 'property:Budget', visible: true });
        kanban.showEmptyFields = true;
      },
      cells: [
        'A:name',
        'A:description',
        'A:start',
        'A:end',
        'A:property:Budget',
        'A:progress',
        'B:name',
        'B:start',
        'B:end',
        'B:property:Budget',
        'C:name',
        'C:start',
        'C:end',
        'C:property:Budget',
        'C:progress',
      ],
    },
  ])('lists the projected Kanban cells for $name as the board mounts them', async (options) => {
    const { host, view, settings } = mountView(listedProjects());
    const kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    options.configure?.(kanban);
    settings.projects.kanban = kanban;
    clickView(host, 'Kanban');
    if (options.collapse !== undefined) {
      expectDefined(
        host.querySelector<HTMLButtonElement>(
          `[data-group-key="${options.collapse}"] .abyss-project-kanban-group-header`,
        ),
      ).click();
      await flushMicrotasks();
    }

    const { projected, rendered } = kanbanLists(view);

    expect(names(rendered)).toEqual(options.cells);
    expect(projected).toEqual(rendered);
  });

  it('lists an owned clear receipt on the Kanban cell it owns', () => {
    const budget = {
      id: 'property:Budget',
      property: 'Budget',
      label: 'Budget',
      type: 'number',
    } as const;
    const ownedClear = createOwnedInferredPropertyClear({
      path: 'Projects/B.md',
      fieldId: budget.id,
      sourceProperty: budget.property,
      sourceKey: budget.property,
      type: budget.type,
    });
    const history = new ProjectEditHistory(vi.fn());
    history.record({
      applied: [
        {
          path: 'Projects/B.md',
          field: budget,
          value: undefined,
          expectedValue: 10,
          previousValue: 10,
          sourceProperty: budget.property,
          sourceKey: budget.property,
          previousExists: true,
          appliedExists: false,
          ownedClear,
        },
      ],
      failed: [],
    });
    const { host, view, settings } = mountView(listedProjects(), { history });
    const kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    kanban.fields = [{ id: 'property:Budget', visible: true }];
    kanban.showEmptyFields = true;
    settings.projects.kanban = kanban;
    clickView(host, 'Kanban');

    const { projected, rendered } = kanbanLists(view);

    expect(names(rendered.filter((cell) => cell.ownedClear !== undefined))).toEqual([
      'B:property:Budget',
    ]);
    expect(projected).toEqual(rendered);
  });

  it.each<{
    readonly name: string;
    readonly configure?: (timeline: ProjectTimelineSettings) => void;
    readonly collapse?: boolean;
    readonly cells: readonly string[];
  }>([
    {
      name: 'a grouped Timeline',
      cells: [
        'A:name',
        'A:status',
        'A:start',
        'A:end',
        'A:progress',
        'B:name',
        'B:status',
        'B:start',
        'B:end',
        'B:progress',
        'C:name',
        'C:status',
        'C:start',
        'C:end',
        'C:progress',
      ],
    },
    {
      name: 'a collapsed group',
      collapse: true,
      cells: ['C:name', 'C:status', 'C:start', 'C:end', 'C:progress'],
    },
    {
      name: 'hidden metadata',
      configure: (timeline) => {
        timeline.showMetadata = false;
      },
      cells: ['A:name', 'A:progress', 'B:name', 'B:progress', 'C:name', 'C:progress'],
    },
    {
      name: 'hidden Progress',
      configure: (timeline) => {
        timeline.progress = 'hidden';
      },
      cells: [
        'A:name',
        'A:status',
        'A:start',
        'A:end',
        'B:name',
        'B:status',
        'B:start',
        'B:end',
        'C:name',
        'C:status',
        'C:start',
        'C:end',
      ],
    },
  ])(
    'lists the projected Timeline cells for $name as the Timeline mounts them',
    async (options) => {
      const { host, view, settings } = mountView(listedProjects());
      const timeline = buildDefaultProjectTimelineSettings(settings.projects.table);
      options.configure?.(timeline);
      settings.projects.timeline = timeline;
      clickView(host, 'Timeline');
      if (options.collapse === true) {
        expectDefined(
          host.querySelector<HTMLButtonElement>('.abyss-project-timeline-group-header'),
        ).click();
        await flushMicrotasks();
      }

      const { projected, rendered } = timelineLists(view);

      expect(names(rendered)).toEqual(options.cells);
      expect(projected).toEqual(rendered);
    },
  );

  it('clears a selected Kanban Start cell in one batch and restores it with Undo', async () => {
    const { host, applyEdits } = mountView();
    clickView(host, 'Kanban');
    const start = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-kanban [data-column-id="start"]'),
    );
    start.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    start.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }),
    );
    await flushMicrotasks();

    expect(applyEdits).toHaveBeenCalledOnce();
    const cleared = expectDefined(applyEdits.mock.calls[0])[0];
    expect(cleared).toHaveLength(1);
    expect(cleared[0]).toMatchObject({
      path: 'Projects/A.md',
      field: { id: 'start' },
      value: undefined,
      expectedValue: '2026-09-01',
    });
    // The board hides empty fields, so the cleared cell leaves and focus stays on its card.
    expect(host.querySelector('.abyss-project-kanban [data-column-id="start"]')).toBeNull();
    const focused = expectDefined(activeDocument.activeElement as HTMLElement | null);
    expect(focused.closest<HTMLElement>('.abyss-project-kanban-card')?.dataset['projectPath']).toBe(
      'Projects/A.md',
    );

    focused.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }),
    );
    await flushMicrotasks();

    expect(applyEdits).toHaveBeenCalledTimes(2);
    const restored = expectDefined(applyEdits.mock.calls[1])[0];
    expect(restored).toHaveLength(1);
    expect(restored[0]).toMatchObject({
      path: 'Projects/A.md',
      field: { id: 'start' },
      value: '2026-09-01',
      expectedValue: undefined,
    });
  });

  it('moves the Timeline selection down between Name cells', () => {
    const later = project({
      path: 'Projects/B.md',
      name: 'B project',
      frontmatter: { start: '2026-09-10', end: '2026-09-20' },
    });
    const { host, view } = mountView([project(), later]);
    clickView(host, 'Timeline');
    const [first, second] = Array.from(
      host.querySelectorAll<HTMLElement>('.abyss-project-timeline [data-column-id="name"]'),
    );
    const firstName = expectDefined(first);
    const secondName = expectDefined(second);
    expect(
      secondName.closest<HTMLElement>('.abyss-project-timeline-row')?.dataset['projectPath'],
    ).toBe('Projects/B.md');
    firstName.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(view.selectedProjectPath()).toBe('Projects/A.md');

    firstName.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    );

    expect(activeDocument.activeElement).toBe(secondName);
    expect(view.selectedProjectPath()).toBe('Projects/B.md');
    expect(secondName.classList).toContain('is-selected');
    expect(firstName.classList).not.toContain('is-selected');
  });

  it('clears a selected Timeline metadata cell in one batch', async () => {
    const { host, applyEdits } = mountView();
    clickView(host, 'Timeline');
    const end = expectDefined(
      host.querySelector<HTMLElement>('.abyss-project-timeline-metadata [data-column-id="end"]'),
    );
    end.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    end.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }),
    );
    await flushMicrotasks();

    expect(applyEdits).toHaveBeenCalledOnce();
    const cleared = expectDefined(applyEdits.mock.calls[0])[0];
    expect(cleared).toHaveLength(1);
    expect(cleared[0]).toMatchObject({
      path: 'Projects/A.md',
      field: { id: 'end' },
      value: undefined,
      expectedValue: '2026-09-30',
    });
  });

  it.each([false, true])(
    'selects a Kanban creation and reveals a fitting card (oversized: %s)',
    async (oversized) => {
      let finishCreate: ((path: string) => void) | undefined;
      const createProject = vi.fn(
        () =>
          new Promise<string>((resolve) => {
            finishCreate = resolve;
          }),
      );
      const status = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
      const existing = project();
      const neighbour = project({
        path: 'Projects/B.md',
        name: 'B project',
        frontmatter: { start: '2026-10-01', end: '2026-10-15' },
      });
      const created = project({
        path: 'Projects/Kanban creation.md',
        name: 'Kanban creation',
        frontmatter: { start: '2026-10-02', end: '2026-10-15' },
      });
      const { host, view, settings } = mountView([existing, neighbour], { createProject });
      settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
      settings.projects.kanban.groupBy = 'end';
      clickView(host, 'Kanban');
      const start = expectDefined(
        host.querySelector<HTMLElement>(
          '.abyss-project-kanban-card[data-project-path="Projects/A.md"] [data-column-id="start"]',
        ),
      );
      start.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      const header = expectDefined(
        host.querySelector<HTMLButtonElement>(
          '[data-group-key="value:2026-10-15"] .abyss-project-kanban-group-header',
        ),
      );
      header.click();
      await flushMicrotasks();
      expect(header.getAttribute('aria-expanded')).toBe('false');
      expect(view.selectedProjectPath()).toBe('Projects/A.md');

      expectDefined(
        host.querySelector<HTMLButtonElement>(
          `.abyss-project-kanban-column[data-status-key="id:${status.id}"] .abyss-project-kanban-column-create`,
        ),
      ).click();
      const body = expectDefined(
        host.querySelector<HTMLElement>('.abyss-project-kanban-column-body'),
      );
      const board = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-scroll'));
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: HTMLElement,
      ) {
        if (this === body) return rectangle(0, 40, 300, 200);
        if (this === board) return rectangle(0, 0, 300, 200);
        if (this.matches('.abyss-project-kanban-column-header')) return rectangle(0, 0, 300, 40);
        if (this.matches('[data-project-path="Projects/Kanban creation.md"]'))
          return rectangle(10, 180 - body.scrollTop, 250, (oversized ? 400 : 227) - body.scrollTop);
        if (
          this.closest('[data-project-path="Projects/Kanban creation.md"]') !== null &&
          this.dataset['columnId'] === 'name'
        )
          return rectangle(20, 181 - body.scrollTop, 240, 198 - body.scrollTop);
        return rectangle(0, 40, 100, 70);
      });
      const composer = expectDefined(
        host.querySelector<HTMLInputElement>('.abyss-project-creation-name'),
      );
      composer.value = created.name;
      composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      view.update([existing, neighbour, created]);
      finishCreate?.(created.path);
      await flushMicrotasks();

      expect(header.getAttribute('aria-expanded')).toBe('true');
      expect(view.selectedProjectPath()).toBe(created.path);
      const card = expectDefined(
        host.querySelector<HTMLElement>(
          '.abyss-project-kanban-card[data-project-path="Projects/Kanban creation.md"]',
        ),
      );
      expect(card.classList).toContain('is-just-created');
      expect(card.querySelector('[data-column-id="name"]')?.classList).toContain('is-selected');
      expect(start.classList).not.toContain('is-selected');
      expect(body.scrollTop).toBe(oversized ? 0 : 27);
      expect(createProject).toHaveBeenCalledOnce();
      const name = expectDefined(card.querySelector<HTMLElement>('[data-column-id="name"]'));
      expect(activeDocument.activeElement).toBe(name);
      // Ordinary field navigation still scrolls the initiating cell, not the whole occurrence.
      body.scrollTop = 0;
      name.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      expect(body.scrollTop).toBe(0);
    },
  );

  it('keeps a card selected when a Delete moves it to another group', async () => {
    const status = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
    const budgeted = (path: string, name: string, budget: number): Project =>
      project({
        path,
        name,
        statusId: status.id,
        frontmatter: { status: status.name, Budget: budget },
      });
    const moving = budgeted('Projects/A.md', 'A', 100);
    const other = budgeted('Projects/B.md', 'B', 200);
    const { host, settings, view } = mountView([moving, other]);
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.fields = [{ id: 'property:Budget', visible: true }];
    settings.projects.kanban.groupBy = 'property:Budget';
    settings.projects.kanban.sortBy = { field: 'none', dir: 'asc' };
    view.refreshFields();
    clickView(host, 'Kanban');
    const budget = expectDefined(
      Array.from(
        host.querySelectorAll<HTMLElement>(
          '.abyss-project-kanban [data-column-id="property:Budget"]',
        ),
      ).find((cell) => cell.textContent === '100'),
    );
    budget.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    budget.focus();
    expect(view.selectedProjectPath()).toBe('Projects/A.md');

    budget.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }),
    );
    await flushMicrotasks();
    view.update([{ ...moving, frontmatter: { status: status.name } }, other]);
    await flushMicrotasks();

    // The cleared Budget moves the card to the empty group, where its Name cell takes focus.
    const focused = expectDefined(activeDocument.activeElement as HTMLElement | null);
    expect(focused.dataset['columnId']).toBe('name');
    expect(focused.closest<HTMLElement>('[data-group-key]')?.dataset['groupKey']).toBe('empty');
    expect(view.selectedProjectPath()).toBe('Projects/A.md');
    const selected = host.querySelectorAll('.abyss-project-kanban-cell.is-selected');
    expect(selected).toHaveLength(1);
    expect(selected[0]).toBe(focused);
  });
});

describe('Kanban native card windows', () => {
  it.each([1000, 10000])(
    'keeps the full %s-card logical projection with bounded live cards',
    (count) => {
      const projects = Array.from({ length: count }, (_, index) =>
        project({
          path: `Projects/${index}.md`,
          name: `Project ${String(index).padStart(5, '0')}`,
        }),
      );
      const { host, view } = mountView(projects);
      clickView(host, 'Kanban');
      expect(host.querySelectorAll('.abyss-project-kanban-card').length).toBeLessThan(30);
      const board = (
        view as unknown as {
          kanbanView_abyssPrivate: {
            cells(): { identities: readonly ProjectTableSelectableCell[] };
            revealCell(identity: ProjectTableSelectableCell): void;
          };
        }
      ).kanbanView_abyssPrivate;
      const identities = board.cells().identities;
      const last = expectDefined(
        identities.find((identity) => identity.projectPath === `Projects/${count - 1}.md`),
      );
      board.revealCell(last);
      expect(
        Array.from(host.querySelectorAll<HTMLElement>('.abyss-project-kanban-card')).some(
          (element) => element.dataset['occurrenceId'] === last.occurrenceId,
        ),
      ).toBe(true);
      expect(host.querySelectorAll('.abyss-project-kanban-card').length).toBeLessThan(30);
    },
  );
});

it('activates visible columns plus one neighbor while retaining a provisional offscreen source', () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  const base = expectDefined(settings.projects.statuses[0]);
  settings.projects.statuses = Array.from({ length: 6 }, (_, index) => ({
    ...base,
    id: `window-${index}`,
    name: `Window ${index}`,
  }));
  const projects = settings.projects.statuses.flatMap((status) =>
    Array.from({ length: 100 }, (_, index) =>
      project({
        path: `Projects/${status.id}-${index}.md`,
        name: `Project ${index}`,
        statusId: status.id,
        frontmatter: { status: status.name },
      }),
    ),
  );
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.matches('.abyss-project-kanban-scroll')) return rectangle(0, 0, 400, 500);
    if (this.matches('.abyss-project-kanban-column')) {
      const index = settings.projects.statuses.findIndex(
        (status) => `id:${status.id}` === this.dataset['statusKey'],
      );
      const left = index * 200 - (this.parentElement?.scrollLeft ?? 0);
      return rectangle(left, 0, left + 200, 500);
    }
    return rectangle(0, 0, 0, 0);
  });
  const { host } = mountView(projects, { settings });
  clickView(host, 'Kanban');
  const columns = Array.from(host.querySelectorAll<HTMLElement>('.abyss-project-kanban-column'));
  const source = expectDefined(
    columns[0]?.querySelector<HTMLElement>('.abyss-project-kanban-card'),
  );
  expect(columns[2]?.querySelector('.abyss-project-kanban-card')).not.toBeNull();
  expect(columns[3]?.querySelector('.abyss-project-kanban-card')).toBeNull();
  source.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  const board = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-scroll'));
  board.scrollLeft = 400;
  board.dispatchEvent(new Event('scroll'));
  expect(source.isConnected).toBe(true);
  expect(columns[0]?.querySelectorAll('.abyss-project-kanban-card')).toHaveLength(1);
  expect(columns[1]?.querySelector('.abyss-project-kanban-card')).toBeNull();
  expect(columns[4]?.querySelector('.abyss-project-kanban-card')).not.toBeNull();
  document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  expect(source.isConnected).toBe(false);
});

it('retains a rejected editor draft while its card scrolls outside the Kanban window', async () => {
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    frames.push(callback);
    return frames.length;
  });
  const applyEdits = vi.fn().mockResolvedValue({
    applied: [],
    failed: [{ path: 'Projects/0.md', message: 'Source changed' }],
  });
  const projects = Array.from({ length: 1000 }, (_, index) =>
    project({ path: `Projects/${index}.md`, name: `Project ${String(index).padStart(4, '0')}` }),
  );
  const { host } = mountView(projects, { applyEdits, history: new ProjectEditHistory(applyEdits) });
  clickView(host, 'Kanban');
  const start = expectDefined(
    host.querySelector<HTMLElement>('.abyss-project-kanban [data-column-id="start"]'),
  );
  start.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  const input = expectDefined(start.querySelector<HTMLInputElement>('input[type="date"]'));
  input.value = '2026-10-02';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await flushMicrotasks();
  const body = expectDefined(start.closest<HTMLElement>('.abyss-project-kanban-column-body'));
  body.scrollTop = 150000;
  body.dispatchEvent(new Event('scroll'));
  frames.splice(0).forEach((callback) => {
    callback(0);
  });
  expect(input.isConnected).toBe(true);
  expect(input.value).toBe('2026-10-02');
  expect(log).toHaveBeenCalledOnce();
  expect(host.querySelectorAll('.abyss-project-kanban-card').length).toBeLessThan(30);
});

it('copies the complete logical Kanban group and patches selection on newly mounted cells', () => {
  const projects = Array.from({ length: 1000 }, (_, index) =>
    project({ path: `Projects/${index}.md`, name: `Project ${String(index).padStart(4, '0')}` }),
  );
  const { host, view } = mountView(projects);
  clickView(host, 'Kanban');
  const first = expectDefined(
    host.querySelector<HTMLElement>('.abyss-project-kanban [data-column-id="name"]'),
  );
  first.focus();
  first.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }));
  first.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }));
  const data = transfer();
  const copy = new Event('copy', { bubbles: true, cancelable: true });
  Object.defineProperty(copy, 'clipboardData', { value: data });
  first.dispatchEvent(copy);
  expect(data.getData('text/plain').split('\n')).toHaveLength(1000);
  expect(data.getData('text/plain')).toContain('Project 0999');
  const board = (
    view as unknown as {
      kanbanView_abyssPrivate: {
        cells(): { identities: readonly ProjectTableSelectableCell[] };
        revealCell(identity: ProjectTableSelectableCell): void;
      };
    }
  ).kanbanView_abyssPrivate;
  board.revealCell(
    expectDefined(
      board
        .cells()
        .identities.find(
          (identity) => identity.projectPath === 'Projects/999.md' && identity.columnId === 'name',
        ),
    ),
  );
  const last = expectDefined(
    host.querySelector<HTMLElement>(
      '.abyss-project-kanban-card[data-project-path="Projects/999.md"] [data-column-id="name"]',
    ),
  );
  expect(last.classList.contains('is-selected')).toBe(true);
  last.click();
  last.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
  expect(
    activeDocument.activeElement?.closest<HTMLElement>('.abyss-project-kanban-card')?.dataset[
      'projectPath'
    ],
  ).toBe('Projects/998.md');
});

it('uses one existing paste command after repeated board remounts and preserves native editing clipboard', async () => {
  const { host, applyEdits } = mountView();
  for (let index = 0; index < 3; index++) {
    clickView(host, 'Kanban');
    clickView(host, 'Table');
  }
  clickView(host, 'Kanban');
  const start = expectDefined(
    host.querySelector<HTMLElement>('.abyss-project-kanban [data-column-id="start"]'),
  );
  start.focus();
  const data = transfer();
  data.setData('text/plain', '2026-10-07');
  const paste = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(paste, 'clipboardData', { value: data });
  start.dispatchEvent(paste);
  await flushMicrotasks();
  expect(applyEdits).toHaveBeenCalledOnce();
  expect(applyEdits.mock.calls[0]?.[0]).toMatchObject([
    {
      path: 'Projects/A.md',
      field: { id: 'start' },
      value: '2026-10-07',
      expectedValue: '2026-09-01',
    },
  ]);
  const board = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban'));
  const input = board.createEl('input');
  const editable = board.createDiv({ attr: { contenteditable: 'true' } });
  for (const target of [input, editable])
    for (const type of ['copy', 'paste']) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: data });
      target.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(data.getData('text/plain')).toBe('2026-10-07');
    }
  await flushMicrotasks();
  expect(applyEdits).toHaveBeenCalledOnce();
});

it('reveals the exact focused drop destination when its status column was collapsed', async () => {
  const sourceStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[0]);
  const destinationStatus = expectDefined(DEFAULT_SETTINGS.projects.statuses[1]);
  const { host, settings } = mountView([project({ frontmatter: { status: sourceStatus.name } })]);
  settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
  settings.projects.kanban.collapsedColumns = [`id:${destinationStatus.id}`];
  clickView(host, 'Kanban');
  const source = expectDefined(host.querySelector<HTMLElement>('.abyss-project-kanban-card'));
  const destination = expectDefined(
    host.querySelector<HTMLElement>(
      `.abyss-project-kanban-column[data-status-key="id:${destinationStatus.id}"]`,
    ),
  );
  source.focus();
  const data = transfer();
  source.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  source.dispatchEvent(dragEvent('dragstart', data));
  destination.dispatchEvent(dragEvent('drop', data));
  await flushMicrotasks();
  expect(destination.classList.contains('is-collapsed')).toBe(false);
  expect(activeDocument.activeElement?.closest<HTMLElement>('.abyss-project-kanban-column')).toBe(
    destination,
  );
});

it.each(['Kanban', 'Timeline'] as const)(
  'copies heterogeneous logical %s cells with rectangular blank padding',
  (mode) => {
    const items = Array.from({ length: 1000 }, (_, index) =>
      project({
        path: `Projects/Sparse${String(index).padStart(4, '0')}.md`,
        name: `Sparse ${String(index).padStart(4, '0')}`,
        frontmatter:
          index === 20
            ? {}
            : {
                start: '2026-09-01',
                end: '2026-09-30',
                ...(index === 700 ? { description: 'Late selected description', Budget: 77 } : {}),
              },
        ...(index === 20
          ? {
              stats: {
                total: 0,
                done: 0,
                cancelled: 0,
                inProgress: 0,
                tracked: { closedMs: 0, openStartsMs: [] },
              },
            }
          : {}),
      }),
    );
    const { host, settings, applyEdits } = mountView(items);
    settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
    settings.projects.kanban.groupBy = 'none';
    settings.projects.kanban.sortBy = { field: 'name', dir: 'asc' };
    settings.projects.kanban.showEmptyFields = false;
    settings.projects.kanban.showEmptyProgress = false;
    settings.projects.kanban.fields = [
      { id: 'start', visible: true },
      { id: 'end', visible: true },
    ];
    settings.projects.timeline = buildDefaultProjectTimelineSettings(settings.projects.table);
    settings.projects.timeline.groupBy = 'none';
    settings.projects.timeline.sortBy = { field: 'name', dir: 'asc' };
    settings.projects.timeline.showEmptyFields = false;
    settings.projects.timeline.fields = [
      { id: 'start', visible: true },
      { id: 'end', visible: true },
      { id: 'property:Budget', visible: true },
    ];
    clickView(host, mode);
    const surface = expectDefined(
      host.querySelector<HTMLElement>(
        mode === 'Kanban' ? '.abyss-project-kanban' : '.abyss-project-timeline',
      ),
    );
    const first = expectDefined(surface.querySelector<HTMLElement>('[data-column-id="name"]'));
    first.click();
    first.focus();
    const copy = () => {
      const data = transfer();
      const event = new Event('copy', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: data });
      first.dispatchEvent(event);
      return { data, event };
    };
    expect(copy().data.getData('text/plain')).toBe('Sparse 0000');
    const mounted = surface.querySelectorAll('[data-column-id="name"]').length;
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }));
    const { data, event } = copy();
    expect(event.defaultPrevented).toBe(true);
    const rows = expectDefined(
      decodeProjectTableClipboard(data.getData('application/x-abyss-project-table')),
    );
    const text = parseProjectTableTsv(data.getData('text/plain'));
    expect(rows).toHaveLength(1000);
    expect(rows[0]).toHaveLength(5);
    expect(rows.every((row) => row.length === 5)).toBe(true);
    expect(text.every((row) => row.length === 5)).toBe(true);
    expect(rows[0]?.[0]).toEqual({
      value: 'Sparse 0000',
      sourcePath: items[0]?.path,
      fieldType: 'name',
    });
    expect(rows[20]?.[1]).toEqual({ value: undefined, sourcePath: '', fieldType: null });
    expect(text[20]?.[1]).toBe('');
    expect(rows[700]?.[4]?.value).toBe(mode === 'Kanban' ? 'Late selected description' : 77);
    expect(text[999]?.[4]).toBe('');
    expect(activeDocument.activeElement).toBe(first);
    expect(surface.querySelectorAll('[data-column-id="name"]')).toHaveLength(mounted);
    expect(mounted).toBeLessThan(100);
    expect(applyEdits).not.toHaveBeenCalled();
  },
);

it('copies only the selected repeated subgroup in projection order across status columns', () => {
  const statuses = DEFAULT_SETTINGS.projects.statuses;
  const statusOne = expectDefined(statuses[0]).name;
  const statusTwo = expectDefined(statuses[1]).name;
  const items = [
    project({
      path: 'Projects/A.md',
      name: 'A',
      frontmatter: { status: statusOne, Owners: ['Shared', 'Other'] },
    }),
    project({
      path: 'Projects/B.md',
      name: 'B',
      frontmatter: { status: statusOne, Owners: ['Other'] },
    }),
    project({
      path: 'Projects/C.md',
      name: 'C',
      frontmatter: { status: statusTwo, Owners: ['Shared'], description: 'Later column' },
    }),
    project({
      path: 'Projects/D.md',
      name: 'D',
      frontmatter: { status: statusTwo, Owners: ['Other'] },
    }),
  ];
  const { host, settings } = mountView(items, {
    catalog: catalog([{ name: 'Owners', type: 'list' }]),
  });
  settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
  settings.projects.kanban.groupBy = 'property:Owners';
  settings.projects.kanban.sortBy = { field: 'name', dir: 'asc' };
  clickView(host, 'Kanban');
  const name = expectDefined(
    host.querySelector<HTMLElement>(
      '[data-group-key="value:shared"] [data-project-path="Projects/A.md"] [data-column-id="name"]',
    ),
  );
  name.click();
  name.focus();
  name.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }));
  const data = transfer();
  const event = new Event('copy', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: data });
  name.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  const rows = expectDefined(
    decodeProjectTableClipboard(data.getData('application/x-abyss-project-table')),
  );
  expect(rows.map((row) => row[0]?.value)).toEqual(['A', 'C']);
  expect(rows.map((row) => row[0]?.sourcePath)).toEqual(['Projects/A.md', 'Projects/C.md']);
  expect(rows[0]?.[expectDefined(rows[0]).length - 1]).toEqual({
    value: undefined,
    sourcePath: '',
    fieldType: null,
  });
  expect(rows[1]?.[expectDefined(rows[1]).length - 1]?.value).toBe('Later column');
});

it('copies a sparse Shift rectangle and clears real destinations while rejecting missing or read-only targets', async () => {
  const items = ['A', 'B', 'C'].map((name) =>
    project({
      path: `Projects/${name}.md`,
      name,
      frontmatter: { start: '2026-09-01', ...(name === 'B' ? {} : { end: '2026-09-30' }) },
    }),
  );
  const { host, view, settings, applyEdits } = mountView(items);
  settings.projects.kanban = buildDefaultProjectKanbanSettings(settings.projects.table);
  settings.projects.kanban.groupBy = 'none';
  settings.projects.kanban.sortBy = { field: 'name', dir: 'asc' };
  settings.projects.kanban.showEmptyFields = false;
  clickView(host, 'Kanban');
  const cell = (path: string, column: string) =>
    expectDefined(
      host.querySelector<HTMLElement>(
        `.abyss-project-kanban [data-project-path="Projects/${path}.md"] [data-column-id="${column}"]`,
      ),
    );
  const first = cell('A', 'start');
  first.click();
  const last = cell('C', 'end');
  last.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
  const data = transfer();
  const dispatch = (target: HTMLElement, type: 'copy' | 'paste') => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: data });
    target.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  };
  dispatch(last, 'copy');
  const rows = expectDefined(
    decodeProjectTableClipboard(data.getData('application/x-abyss-project-table')),
  );
  expect(rows.map((row) => row.map(({ value }) => value))).toEqual([
    ['2026-09-01', '2026-09-30'],
    ['2026-09-01', undefined],
    ['2026-09-01', '2026-09-30'],
  ]);
  expect(parseProjectTableTsv(data.getData('text/plain'))[1]).toEqual(['2026-09-01', '']);
  first.click();
  dispatch(first, 'paste');
  await flushMicrotasks();
  expect(applyEdits).not.toHaveBeenCalled();
  expect(host.querySelector('.abyss-project-table-feedback')?.textContent).toContain(
    'no longer visible',
  );
  const name = cell('A', 'name');
  name.click();
  dispatch(name, 'paste');
  await flushMicrotasks();
  expect(applyEdits).not.toHaveBeenCalled();
  expect(host.querySelector('.abyss-project-table-feedback')?.textContent).toContain('read-only');
  clickView(host, 'Table');
  view.update(
    items.map((item) =>
      item.name === 'B'
        ? { ...item, frontmatter: { ...item.frontmatter, end: '2026-10-10' } }
        : item,
    ),
  );
  const destination = expectDefined(
    host.querySelector<HTMLElement>(
      '.abyss-project-table [data-project-path="Projects/A.md"] [data-column-id="start"]',
    ),
  );
  destination.click();
  dispatch(destination, 'paste');
  await flushMicrotasks();
  expect(applyEdits).toHaveBeenCalledOnce();
  expect(applyEdits.mock.calls[0]?.[0]).toHaveLength(6);
  expect(applyEdits.mock.calls[0]?.[0]).toContainEqual(
    expect.objectContaining({
      path: 'Projects/B.md',
      field: objectMatching({ id: 'end' }),
      value: undefined,
      expectedValue: '2026-10-10',
      expectedExists: true,
    }),
  );
});
