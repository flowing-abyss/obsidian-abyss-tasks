import { MarkdownRenderer, MarkdownView, Platform, TFile, type App } from 'obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppState } from '../src/app/AppState';
import { RightPanel } from '../src/panels/RightPanel';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';
import { toStatusRules } from '../src/settings/statusCatalogAdapter';
import type { StatusRegistry } from '../src/status/StatusRegistry';
import type {
  SubtaskSnapshot,
  TaskApplicationApi,
  TaskCommandResult,
  TaskSnapshot,
} from '../src/tasks';
import { TaskApplicationService } from '../src/tasks/application/TaskApplicationService';
import { StatusCatalog } from '../src/tasks/domain/StatusCatalog';
import type { CommentTimeContextProvider } from '../src/tasks/domain/commentTimeLabel';
import { atomDateTime } from '../src/tasks/domain/commentTimestamp';
import type { TaskRef } from '../src/tasks/domain/types';
import { localDate } from '../src/tasks/domain/validation';
import { TaskIndex } from '../src/tasks/infrastructure/TaskIndex';
import { TaskBlockEditor } from '../src/tasks/infrastructure/markdown/TaskBlockEditor';
import { TaskLocator } from '../src/tasks/infrastructure/markdown/TaskLocator';
import { TaskMarkdownCodec } from '../src/tasks/infrastructure/markdown/TaskMarkdownCodec';
import { ObsidianTaskRepository } from '../src/tasks/infrastructure/obsidian/ObsidianTaskRepository';
import { InteractionRegistry, type InteractionOwnershipPort } from '../src/ui/interactionOwnership';
import * as taskText from '../src/ui/renderTaskText';
import { rootTaskRef, taskNodeLine } from '../src/ui/taskSelection';
import {
  createAppWithFiles,
  deferred,
  expectDefined,
  flushMicrotasks,
  freshContainer,
  loseFocusOnRemoval,
  methodOf,
  queryApiForTasks,
  subtask,
  task,
  taskComment,
  taskQueryApi,
  testStatusRegistry,
  useRealMoment,
} from './helpers';

useRealMoment();

// A panel keeps its document listeners, such as the keys of an open priority menu, until it is
// destroyed, and many rows leave theirs mounted, so an earlier row's menu could take a later
// row's Escape. Each row's panels are destroyed when the row ends.
const mountedPanels: RightPanel[] = [];

afterEach(() => {
  try {
    for (const panel of mountedPanels.splice(0)) panel.destroy();
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

async function stylesCss(): Promise<string> {
  if (!Platform.isDesktop) throw new Error('CSS fixture requires the desktop test runtime');
  const fileSystem = await import('node:fs');
  const nodePath = await import('node:path');
  return fileSystem.readFileSync(nodePath.resolve(import.meta.dirname, '..', 'styles.css'), 'utf8');
}

function appendElement<K extends keyof HTMLElementTagNameMap>(
  ownerDocument: Document,
  tag: K,
): HTMLElementTagNameMap[K] {
  const element = freshContainer().createEl(tag);
  ownerDocument.body.append(ownerDocument.adoptNode(element));
  return element;
}

describe('RightPanel recurrence editor integration', () => {
  it('keeps repeat editing in explicit RightPanel controls', async () => {
    const { state, el } = await makePanel();
    activeDocument.body.append(el);
    state.set('taskStack', [task({ title: 'Repeat me', planning: { due: '2026-08-09' } })]);

    const chip = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-repeat-chip'));
    expect(chip.textContent).toBe('None');
    const kebab = expectDefined(el.querySelector<HTMLButtonElement>('[aria-label="More actions"]'));
    click(kebab);
    expect(
      Array.from(
        el.querySelectorAll<HTMLElement>('.abyss-task-context-menu .abyss-context-item'),
      ).some((item) => item.textContent === 'Edit repeat…'),
    ).toBe(true);

    click(chip);

    expect(el.querySelectorAll('.abyss-recurrence-popover')).toHaveLength(1);
    expect(el.querySelectorAll('.abyss-recurrence-editor')).toHaveLength(1);
    expect(el.querySelector('.abyss-recurrence-popover')?.classList).toContain(
      'abyss-popover-anchored',
    );

    expectDefined(el.querySelector<HTMLElement>('.abyss-recurrence-editor')).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(el.querySelector('.abyss-recurrence-popover')).toBeNull();
    expect(activeDocument.activeElement).toBe(chip);
    el.remove();
  });

  it('labels its anchored editor host and dismisses outside through the focus-restoring handle', async () => {
    const { state, el } = await makePanel();
    activeDocument.body.append(el);
    state.set('taskStack', [task({ title: 'Repeat me', planning: { due: '2026-08-09' } })]);
    const outside = activeDocument.body.createEl('button', { text: 'Outside' });
    const chip = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-repeat-chip'));

    click(chip);
    await tick();
    const popover = expectDefined(el.querySelector<HTMLElement>('.abyss-recurrence-popover'));
    const title = expectDefined(popover.querySelector<HTMLElement>('.abyss-recurrence-title'));
    expect(popover.getAttribute('role')).toBe('dialog');
    expect(popover.getAttribute('aria-modal')).toBe('false');
    expect(popover.getAttribute('aria-labelledby')).toBe(title.id);
    expect(popover.querySelector('[aria-modal="true"]')).toBeNull();

    click(outside);

    expect(el.querySelector('.abyss-recurrence-popover')).toBeNull();
    expect(activeDocument.activeElement).toBe(chip);
    el.remove();
    outside.remove();
  });

  it('renders the current repeat value and detects recurrence ownership conflicts', async () => {
    const { state, el } = await makePanel();
    const child = subtask({ title: 'Child', recurrence: 'every day' });
    const root = task({
      title: 'Root',
      planning: { due: '2026-08-09' },
      recurrence: 'every week',
      subtasks: [child],
    });
    state.set('taskStack', [root]);

    const chip = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-repeat-chip'));
    expect(chip.textContent).toBe('every week');
    expect(chip.querySelector('.abyss-recurrence-badge')?.getAttribute('aria-label')).toBe(
      'Repeats: every week',
    );
    expect(chip.querySelectorAll('.abyss-recurrence-badge-icon')).toHaveLength(1);
    click(chip);

    expect(el.querySelector('.abyss-recurrence-status')?.textContent).toBe(
      'Remove the nested repeat conflict first.',
    );
    expect(el.querySelector<HTMLButtonElement>('.abyss-recurrence-save')?.disabled).toBe(true);
  });

  it('opens the shared editor for the exact selected sub-task from its context menu', async () => {
    const child = subtask({
      title: 'Child',
      recurrence: 'every weekday',
      planning: { due: '2026-08-10' },
    });
    const root = task({ title: 'Root', subtasks: [child] });
    const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
      type: 'io-error',
      cause: 'test',
      contentState: 'unchanged',
    });
    const { state, el } = await makePanel({}, { queries: queryApiForTasks(() => [root]), execute });
    state.set('taskStack', [root, child]);

    const more = expectDefined(
      Array.from(el.querySelectorAll<HTMLButtonElement>('.abyss-right-action-btn')).find(
        (button) => button.getAttribute('aria-label') === 'More actions',
      ),
    );
    click(more);
    const edit = Array.from(
      el.querySelectorAll<HTMLElement>('.abyss-task-context-menu .abyss-context-item'),
    ).find((item) => item.textContent === 'Edit repeat…');
    expect(edit).not.toBeUndefined();
    click(expectDefined(edit));

    expect(el.querySelectorAll('.abyss-recurrence-popover .abyss-recurrence-editor')).toHaveLength(
      1,
    );
    expect(el.querySelector<HTMLInputElement>('.abyss-recurrence-raw')?.value).toBe(
      'every weekday',
    );
    const raw = expectDefined(el.querySelector<HTMLInputElement>('.abyss-recurrence-raw'));
    raw.value = 'every month';
    raw.dispatchEvent(new Event('input', { bubbles: true }));
    click(expectDefined(el.querySelector<HTMLButtonElement>('.abyss-recurrence-save')));
    await flushMicrotasks();

    expect(execute).toHaveBeenCalledWith({
      type: 'patch',
      target: { type: 'subtask', ref: child.ref },
      patch: {
        recurrence: { type: 'set', value: 'every month' },
      },
    });
  });

  it('moves focus into the right-panel overflow menu when it opens', async () => {
    const root = task({ title: 'Focused menu task' });
    const { state, el, panel } = await makePanel(
      {},
      {
        queries: queryApiForTasks(() => [root]),
        execute: vi.fn<TaskApplicationApi['execute']>(),
      },
    );
    activeDocument.body.append(el);
    state.set('taskStack', [root]);
    const more = expectDefined(
      Array.from(el.querySelectorAll<HTMLButtonElement>('.abyss-right-action-btn')).find(
        (button) => button.getAttribute('aria-label') === 'More actions',
      ),
    );

    try {
      more.focus();
      click(more);
      const menu = expectDefined(el.querySelector<HTMLElement>('.abyss-task-context-menu'));
      const firstItem = expectDefined(menu.querySelector<HTMLElement>('.abyss-context-item'));

      expect(menu.getAttribute('role')).toBe('menu');
      expect(firstItem.getAttribute('role')).toBe('menuitem');
      expect(activeDocument.activeElement).toBe(firstItem);
      expect(menu.contains(activeDocument.activeElement)).toBe(true);
      expect(firstItem.tabIndex).toBe(0);

      firstItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(el.querySelector('.abyss-task-context-menu')).toBeNull();
      expect(activeDocument.activeElement).toBe(more);

      click(more);
      expectDefined(
        el.querySelector<HTMLElement>('.abyss-task-context-menu .abyss-context-item'),
      ).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
      expect(el.querySelector('.abyss-task-context-menu')).toBeNull();
      expect(el.querySelector('.abyss-recurrence-popover')).not.toBeNull();
    } finally {
      panel.destroy();
      el.remove();
    }
  });

  it('owns overflow-menu listeners in its mounted document and removes them on rerender', async () => {
    const originalActiveDocument = activeDocument;
    const frame = originalActiveDocument.body.createEl('iframe');
    const ownerDocument = expectDefined(frame.contentDocument);
    const replacementDocument = originalActiveDocument.implementation.createHTMLDocument('next');
    const ownerAdd = vi.spyOn(ownerDocument, 'addEventListener');
    const ownerRemove = vi.spyOn(ownerDocument, 'removeEventListener');
    const replacementAdd = vi.spyOn(replacementDocument, 'addEventListener');
    const first = task({ title: 'First menu task' });
    const second = task({ title: 'Replacement task' });
    const { state, el, panel } = await makePanel(
      {},
      {
        queries: queryApiForTasks(() => [first, second]),
        execute: vi.fn<TaskApplicationApi['execute']>(),
      },
    );
    ownerDocument.body.append(ownerDocument.adoptNode(el));
    state.set('taskStack', [first]);

    try {
      const more = expectDefined(
        Array.from(el.querySelectorAll<HTMLButtonElement>('.abyss-right-action-btn')).find(
          (button) => button.getAttribute('aria-label') === 'More actions',
        ),
      );
      click(more);
      vi.stubGlobal('activeDocument', replacementDocument);
      await tick();

      const keyRegistration = expectDefined(
        ownerAdd.mock.calls.find(([type]) => type === 'keydown'),
      );
      const clickRegistration = expectDefined(
        ownerAdd.mock.calls.find(([type]) => type === 'click'),
      );
      expect(keyRegistration).toBeDefined();
      expect(clickRegistration).toBeDefined();
      expect(
        replacementAdd.mock.calls.some(([type]) => type === 'keydown' || type === 'click'),
      ).toBe(false);

      state.set('taskStack', [second]);

      expect(el.querySelector('.abyss-task-context-menu')).toBeNull();
      expect(ownerRemove).toHaveBeenCalledWith('keydown', keyRegistration[1], true);
      expect(ownerRemove).toHaveBeenCalledWith('click', clickRegistration[1], true);
    } finally {
      vi.unstubAllGlobals();
      panel.destroy();
      el.remove();
      frame.remove();
      ownerAdd.mockRestore();
      ownerRemove.mockRestore();
      replacementAdd.mockRestore();
    }
  });

  it('leaves focus on the control an outside click focused while the editor was open', async () => {
    const { panel, state, el } = await makePanel();
    activeDocument.body.append(el);
    state.set('taskStack', [task({ title: 'Repeat me', planning: { due: '2026-08-09' } })]);
    const outside = activeDocument.body.createEl('button', { text: 'Outside' });
    const chip = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-repeat-chip'));

    try {
      click(chip);
      await tick();
      outside.focus();
      click(outside);

      expect(el.querySelector('.abyss-recurrence-popover')).toBeNull();
      expect(activeDocument.activeElement).toBe(outside);
    } finally {
      panel.destroy();
      el.remove();
      outside.remove();
    }
  });

  it('returns focus to the repeat chip after a click on blank inspector space', async () => {
    const { panel, state, el } = await makePanel();
    activeDocument.body.append(el);
    state.set('taskStack', [task({ title: 'Repeat me', planning: { due: '2026-08-09' } })]);
    const chip = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-repeat-chip'));

    try {
      click(chip);
      await tick();
      // The sidebar inspector region takes focus on a click on its blank space.
      el.tabIndex = -1;
      el.focus();
      click(el);

      expect(el.querySelector('.abyss-recurrence-popover')).toBeNull();
      // Treating the inspector container as another control would strand focus on the panel.
      expect(activeDocument.activeElement).toBe(chip);
    } finally {
      panel.destroy();
      el.remove();
    }
  });

  it('returns focus to the repeat chip after a click that left focus on the body', async () => {
    const { panel, state, el } = await makePanel();
    activeDocument.body.append(el);
    state.set('taskStack', [task({ title: 'Repeat me', planning: { due: '2026-08-09' } })]);
    const rail = activeDocument.body.createDiv();
    const chip = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-repeat-chip'));

    try {
      click(chip);
      await tick();
      rail.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      // Chromium moves focus to body after a press on a non-focusable target.
      (activeDocument.activeElement as HTMLElement | null)?.blur();
      click(rail);

      expect(el.querySelector('.abyss-recurrence-popover')).toBeNull();
      // Removing the editor without the restore whenever focus left it would strand focus here.
      expect(activeDocument.activeElement).toBe(chip);
    } finally {
      panel.destroy();
      el.remove();
      rail.remove();
    }
  });
});

/** Read a markdown file's current content via the vault. */
async function readMd(app: App, path: string): Promise<string> {
  const f = app.vault.getAbstractFileByPath(path);
  if (!(f instanceof TFile)) throw new Error(`${path} is not a TFile`);
  return app.vault.cachedRead(f);
}

/** Resolve after a real setTimeout so popover `setTimeout(0)` listeners attach. */
function tick(ms = 5): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/** Dispatch a click event on an element. */
function click(el: HTMLElement): void {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
}

function measuredHeight(element: HTMLElement, fallback: number): number {
  const height = Number.parseFloat(element.style.height);
  return Number.isFinite(height) && height > 0 ? height : fallback;
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string): void {
  textarea.value = value;
}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return new DOMRect(left, top, width, height);
}

/** Read the textContent of the first element matching `sel` inside `el`, or '' if absent. */
function el2Text(el: HTMLElement, sel: string): string {
  return el.querySelector(sel)?.textContent ?? '';
}

function absoluteFixtureLine(taskLike: TaskSnapshot | SubtaskSnapshot): number {
  if ('source' in taskLike) return taskLike.source.line;
  const line = rootTaskRef(taskLike).line;
  let ref = taskLike.ref;
  const offsets: number[] = [];
  while ('parent' in ref) {
    offsets.unshift(ref.relativeLine);
    if (ref.parent.type === 'task') break;
    ref = ref.parent.ref;
  }
  return offsets.reduce((sum, offset) => sum + offset, line);
}

function attachCurrentRef(panel: RightPanel, taskLike: TaskSnapshot | SubtaskSnapshot): void {
  const roots = (
    panel as unknown as { tasks_abyssPrivate: TaskApplicationApi }
  ).tasks_abyssPrivate.queries.list();
  for (const root of roots) {
    const queue: Array<TaskSnapshot | SubtaskSnapshot> = [root];
    while (queue.length > 0) {
      const current = expectDefined(queue.shift());
      if (
        root.source.filePath === rootTaskRef(taskLike).filePath &&
        taskNodeLine(root, current) === absoluteFixtureLine(taskLike)
      ) {
        Object.assign(taskLike, { ref: current.ref });
        return;
      }
      queue.push(...current.subtasks);
    }
  }
}

/**
 * Wire up a real RightPanel + AppState with a vault file. `fileContent` is
 * seeded at `f.md` so vault-write tests can assert on the resulting content.
 */
async function makePanel(
  ...[
    files = {},
    tasks,
    statusRegistry = testStatusRegistry(),
    onSuccessfulMutation,
    commentTimeContext,
    interactionOwnership,
    onShowInTaskList,
  ]: readonly [
    files?: Record<string, string>,
    tasks?: TaskApplicationApi,
    statusRegistry?: StatusRegistry,
    onSuccessfulMutation?: (ref?: TaskRef) => void,
    commentTimeContext?: CommentTimeContextProvider,
    interactionOwnership?: InteractionOwnershipPort,
    onShowInTaskList?: ConstructorParameters<typeof RightPanel>[0]['onShowInTaskList'],
  ]
): Promise<{ panel: RightPanel; state: AppState; app: App; el: HTMLElement; index: TaskIndex }> {
  const app = await createAppWithFiles(files);
  const state = new AppState();
  const statusCatalog = new StatusCatalog(toStatusRules(DEFAULT_SETTINGS.taskStatuses));
  const index = new TaskIndex(app, {
    statusCatalog,
  });
  const defaultTasks = new TaskApplicationService(
    index,
    new ObsidianTaskRepository(app, {
      codec: new TaskMarkdownCodec(statusCatalog),
      editor: new TaskBlockEditor(),
      locator: new TaskLocator(),
      snapshotsFromContent: (path, content) => index.snapshotsFromContent(path, content),
    }),
    statusCatalog,
    { today: () => '2026-07-14' as never },
  );
  await index.initialize();
  const panel = new RightPanel({
    state,
    app,
    statusRegistry,
    settings: DEFAULT_SETTINGS,
    onSuccessfulMutation,
    onShowInTaskList,
    tasks: tasks ?? defaultTasks,
    commentTimeContext,
    interactionOwnership,
  });
  mountedPanels.push(panel);
  const el = freshContainer();
  panel.mount(el);
  return { panel, state, app, el, index };
}

describe('RightPanel interaction ownership', () => {
  it('keeps the tab strip first as detached drafts accumulate and clear', async () => {
    const { panel, state, el } = await makePanel();
    for (const title of ['First', 'Second']) {
      state.set('taskStack', [task({ title, source: { filePath: `${title}.md` } })]);
      expectDefined(el.querySelector<HTMLTextAreaElement>('.abyss-comment-input')).value = title;
      panel.detachDraftState(panel.captureDraftState());
    }
    expect(el.querySelectorAll('.abyss-detached-draft')).toHaveLength(2);
    expect(el.firstElementChild?.getAttribute('role')).toBe('tablist');
    click(expectDefined(el.querySelector<HTMLElement>('.abyss-detached-draft-discard')));
    expect(el.firstElementChild?.getAttribute('role')).toBe('tablist');
    expect(el.querySelector('.abyss-detached-draft pre')?.textContent).toBe('Second');
    state.set('taskStack', []);
    expect(el.querySelector('.abyss-detached-draft pre')?.textContent).toBe('Second');
  });

  it('limits the task actions to the visible modal height after a resize', async () => {
    const { state, el } = await makePanel();
    const modal = el.ownerDocument.body.createDiv({ cls: 'abyss-modal' });
    modal.append(el);
    try {
      state.set('taskStack', [task({ title: 'Short pane' })]);
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(rect(20, 50, 320, 400));
      const bounds = vi.spyOn(modal, 'getBoundingClientRect');
      bounds.mockReturnValue(rect(20, 50, 320, 160));
      click(expectDefined(el.querySelector<HTMLElement>('[aria-label="More actions"]')));
      const menu = expectDefined(el.querySelector<HTMLElement>('.abyss-task-context-menu'));
      // The visible portion of the inspector leaves an 8px gap at both edges.
      expect(menu.style.getPropertyValue('--abyss-pop-height')).toBe('144px');
      bounds.mockReturnValue(rect(20, 50, 320, 260));
      el.ownerDocument.defaultView?.dispatchEvent(new Event('resize'));
      expect(menu.style.getPropertyValue('--abyss-pop-height')).toBe('244px');
    } finally {
      modal.remove();
    }
  });

  const cases = [
    {
      category: 'action',
      open: (el: HTMLElement) => {
        click(expectDefined(el.querySelector<HTMLElement>('[aria-label="More actions"]')));
      },
      focus: '.abyss-task-context-menu [role="menuitem"]',
    },
    {
      category: 'date',
      open: (el: HTMLElement) => {
        click(expectDefined(el.querySelector<HTMLElement>('.abyss-chip-due')));
      },
      focus: '.abyss-date-popover [aria-label="Clear date"]',
    },
    {
      category: 'priority',
      open: (el: HTMLElement) => {
        click(expectDefined(el.querySelector<HTMLElement>('.abyss-priority-chip')));
      },
      focus: '.abyss-priority-popover [role="option"]',
    },
    {
      category: 'time/duration',
      open: (el: HTMLElement) => {
        click(expectDefined(el.querySelector<HTMLElement>('.abyss-chip-time')));
      },
      focus: '.abyss-time-popover [aria-label="Clear time"]',
    },
    {
      category: 'status',
      open: (el: HTMLElement) =>
        expectDefined(el.querySelector<HTMLElement>('.abyss-status-marker')).dispatchEvent(
          new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
        ),
      focus: '.abyss-status-popover [role="menuitemradio"]',
    },
  ] as const;

  it.each(cases)(
    'blocks semantic navigation in the $category surface and releases on rerender',
    async ({ open, focus }) => {
      const registry = new InteractionRegistry<'navigate'>();
      const { panel, state, el } = await makePanel(
        {},
        undefined,
        testStatusRegistry(),
        undefined,
        undefined,
        registry,
      );
      activeDocument.body.append(el);
      const navigate = vi.fn();
      const onKeydown = (event: KeyboardEvent): void => {
        if (event.key === 'n' && registry.allows('navigate')) navigate();
      };
      activeDocument.addEventListener('keydown', onKeydown);
      state.set('taskStack', [
        task({
          title: 'Owned surface',
          priority: 'B',
          planning: { due: '2026-08-11', time: '09:15', duration: 45 },
        }),
      ]);

      try {
        open(el);
        const focused =
          el.querySelector<HTMLElement>(focus) ?? activeDocument.querySelector<HTMLElement>(focus);
        expect(focused).not.toBeNull();
        expectDefined(focused).focus();
        expectDefined(focused).dispatchEvent(
          new KeyboardEvent('keydown', { key: 'n', bubbles: true }),
        );
        expect(navigate).not.toHaveBeenCalled();

        state.set('taskStack', [task({ title: 'Replacement' })]);
        activeDocument.body.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'n', bubbles: true }),
        );
        expect(navigate).toHaveBeenCalledOnce();
      } finally {
        activeDocument.removeEventListener('keydown', onKeydown);
        panel.destroy();
        registry.destroy();
        el.remove();
      }
    },
  );

  const statusReplacementCases = [
    {
      category: 'action',
      open: (el: HTMLElement) => {
        click(expectDefined(el.querySelector<HTMLElement>('[aria-label="More actions"]')));
      },
      surface: '.abyss-task-context-menu',
    },
    {
      category: 'date',
      open: (el: HTMLElement) => {
        click(expectDefined(el.querySelector<HTMLElement>('.abyss-chip-due')));
      },
      surface: '.abyss-date-popover',
    },
    {
      category: 'priority',
      open: (el: HTMLElement) => {
        click(expectDefined(el.querySelector<HTMLElement>('.abyss-priority-chip')));
      },
      surface: '.abyss-priority-popover',
    },
    {
      category: 'time/duration',
      open: (el: HTMLElement) => {
        click(expectDefined(el.querySelector<HTMLElement>('.abyss-chip-time')));
      },
      surface: '.abyss-time-popover',
    },
    {
      category: 'recurrence',
      open: (el: HTMLElement) => {
        click(expectDefined(el.querySelector<HTMLElement>('.abyss-repeat-chip')));
      },
      surface: '.abyss-recurrence-popover',
    },
    {
      category: 'tag input',
      open: (el: HTMLElement) => {
        click(expectDefined(el.querySelector<HTMLElement>('[aria-label="Add tag"]')));
      },
      surface: '.abyss-tag-dropdown-wrap',
    },
  ] as const;

  it.each(statusReplacementCases)(
    'releases and removes the $category surface before opening a status menu',
    async ({ open, surface }) => {
      const releases = [vi.fn(), vi.fn()];
      const acquire = vi
        .fn()
        .mockReturnValueOnce({ release: releases[0] })
        .mockReturnValueOnce({ release: releases[1] });
      const { panel, state, app, el } = await makePanel(
        {},
        undefined,
        testStatusRegistry(),
        undefined,
        undefined,
        { acquire },
      );
      (app.metadataCache as unknown as { getTags(): Record<string, number> }).getTags = () => ({
        '#owned': 1,
      });
      activeDocument.body.append(el);
      state.set('taskStack', [
        task({
          title: 'Replace owned surface',
          priority: 'B',
          recurrence: 'every day',
          planning: { due: '2026-08-11', time: '09:15', duration: 45 },
        }),
      ]);

      try {
        open(el);
        expect(el.querySelector(surface)).not.toBeNull();

        const statusMarker = expectDefined(
          el.querySelector<HTMLElement>('.abyss-inspector-status .abyss-status-marker'),
        );
        statusMarker.focus();
        statusMarker.dispatchEvent(
          new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
        );

        expect(el.querySelector(surface)).toBeNull();
        expect(
          activeDocument
            .querySelector<HTMLElement>('.abyss-status-popover')
            ?.contains(activeDocument.activeElement),
        ).toBe(true);
        expect(releases[0]).toHaveBeenCalledOnce();
        expect(releases[1]).not.toHaveBeenCalled();
        expect(activeDocument.querySelector('.abyss-status-popover')).not.toBeNull();
        expect(expectDefined(releases[0]).mock.invocationCallOrder[0]).toBeLessThan(
          expectDefined(acquire.mock.invocationCallOrder[1]),
        );

        panel.destroy();
        expect(releases[0]).toHaveBeenCalledOnce();
        expect(releases[1]).toHaveBeenCalledOnce();
      } finally {
        panel.destroy();
        el.remove();
      }
    },
  );

  it('uses the same replacement path for a sub-task status marker', async () => {
    const releases = [vi.fn(), vi.fn()];
    const acquire = vi
      .fn()
      .mockReturnValueOnce({ release: releases[0] })
      .mockReturnValueOnce({ release: releases[1] });
    const child = subtask({ title: 'Owned child' });
    const root = task({ title: 'Owned root', priority: 'B', subtasks: [child] });
    const { panel, state, el } = await makePanel(
      {},
      undefined,
      testStatusRegistry(),
      undefined,
      undefined,
      { acquire },
    );
    activeDocument.body.append(el);
    state.set('taskStack', [root]);

    try {
      click(expectDefined(el.querySelector<HTMLElement>('.abyss-priority-chip')));
      expect(el.querySelector('.abyss-priority-popover')).not.toBeNull();

      const statusMarker = expectDefined(
        el.querySelector<HTMLElement>('.abyss-subtask-row .abyss-status-marker'),
      );
      statusMarker.focus();
      statusMarker.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
      );

      expect(el.querySelector('.abyss-priority-popover')).toBeNull();
      expect(
        activeDocument
          .querySelector<HTMLElement>('.abyss-status-popover')
          ?.contains(activeDocument.activeElement),
      ).toBe(true);
      expect(releases[0]).toHaveBeenCalledOnce();
      expect(releases[1]).not.toHaveBeenCalled();
      expect(expectDefined(releases[0]).mock.invocationCallOrder[0]).toBeLessThan(
        expectDefined(acquire.mock.invocationCallOrder[1]),
      );
    } finally {
      panel.destroy();
      el.remove();
    }
  });
});

describe('RightPanel render lifecycle', () => {
  it('mount subscribes to taskStack → re-renders when stack changes', async () => {
    const { state, el } = await makePanel();
    expect(el.querySelector('.abyss-right-title-view')).toBeNull();
    state.set('taskStack', [task({ title: 'Hello' })]);
    const view = el.querySelector('.abyss-right-title-view');
    expect(view).not.toBeNull();
  });

  it('destroy removes the taskStack listener (no re-render after destroy)', async () => {
    const { panel, state, el } = await makePanel();
    panel.destroy();
    state.set('taskStack', [task({ title: 'After destroy' })]);
    expect(el.querySelector('.abyss-right-title-view')).toBeNull();
    expect(el.children).toHaveLength(0);
  });

  it('empty taskStack renders the empty-state message', async () => {
    const { el } = await makePanel();
    expect(el.querySelector('.abyss-right-empty')).not.toBeNull();
    expect(el.querySelector('.abyss-right-empty-title')?.textContent).toBe('No task selected');
  });
});

describe('RightPanel.renderTask', () => {
  it('keeps semantic section headings without a decorative divider element', async () => {
    const { state, el } = await makePanel();
    state.set('taskStack', [task({ title: 'Task' })]);
    const headings = Array.from(
      el.querySelectorAll<HTMLElement>('.abyss-right-section-label'),
      (element) => element.textContent,
    );

    expect(headings).toEqual(['Planning', 'Tags', 'Sub-tasks', 'Comments']);
    expect(el.querySelector('.abyss-right-divider')).toBeNull();
  });

  it.each(['root', 'subtask'] as const)(
    'renders one shared %s header status control and rebases its successful commands',
    async (selection) => {
      const registry = testStatusRegistry();
      registry.replace([
        ...registry.all(),
        {
          id: 'status-waiting',
          symbol: 'w',
          name: 'Waiting',
          type: 'in-progress',
          icon: 'pause',
          core: false,
        },
      ]);
      const rootRef: TaskRef = { filePath: 'f.md', line: 0, revision: 'old' };
      const childRef = {
        parent: { type: 'task' as const, ref: rootRef },
        relativeLine: 1,
        originalBlock: '  - [w] Child',
      };
      const child = subtask({
        title: 'Child',
        status: 'in-progress',
        statusSymbol: 'w',
        priority: 'F',
        ref: childRef,
      });
      const root = task({
        title: 'Root',
        status: 'in-progress',
        statusSymbol: 'w',
        priority: 'F',
        ref: rootRef,
        subtasks: [child],
      });
      const freshRootRef: TaskRef = { ...rootRef, revision: 'fresh' };
      const freshChild = subtask({
        ...child,
        ref: { ...childRef, parent: { type: 'task', ref: freshRootRef } },
      });
      const freshRoot = task({
        ...root,
        ref: freshRootRef,
        subtasks: [freshChild],
      });
      const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
        type: 'ok',
        changed: true,
        outcome: { type: 'task', task: freshRoot },
      });
      const tasks: TaskApplicationApi = {
        queries: queryApiForTasks(() => []),
        execute,
      };
      const acknowledge = vi.fn<(ref?: TaskRef) => void>();
      const { state, el } = await makePanel({}, tasks, registry, acknowledge);
      state.set('taskStack', selection === 'root' ? [root] : [root, child]);

      const header = expectDefined(el.querySelector<HTMLElement>('.abyss-right-header'));
      const marker = expectDefined(
        el.querySelector<HTMLElement>('.abyss-inspector-status .abyss-status-marker'),
      );
      const title = expectDefined(header.querySelector<HTMLElement>('.abyss-right-title'));
      expect(el.querySelectorAll('.abyss-inspector-status .abyss-status-marker')).toHaveLength(1);
      expect(marker).not.toBeNull();
      expect(marker.nextElementSibling?.textContent).toBe(
        registry.bySymbol(child.statusSymbol)?.name,
      );
      expect(title.parentElement).toBe(header);
      expect(marker.getAttribute('data-status')).toBe('status-waiting');
      expect(marker.getAttribute('data-priority')).toBe('F');

      click(marker);
      await flushMicrotasks();

      const expectedInitialTarget =
        selection === 'root'
          ? { type: 'task' as const, ref: rootRef }
          : { type: 'subtask' as const, ref: childRef };
      expect(execute).toHaveBeenNthCalledWith(1, {
        type: 'toggle-completion',
        target: expectedInitialTarget,
      });
      expect(state.get('taskStack')).toEqual(
        selection === 'root' ? [freshRoot] : [freshRoot, freshChild],
      );

      const currentMarker = expectDefined(
        el.querySelector<HTMLElement>('.abyss-inspector-status .abyss-status-marker'),
      );
      click(expectDefined(el.querySelector<HTMLButtonElement>('.abyss-inspector-status button')));
      const picker = expectDefined(
        activeDocument.body.querySelector<HTMLElement>('.abyss-status-popover'),
      );
      expect(picker.querySelectorAll('.abyss-status-popover-row')).toHaveLength(
        registry.all().length,
      );
      expect(picker.querySelector('.abyss-status-popover-priority-row')).toBeNull();
      expect(picker.contains(activeDocument.activeElement)).toBe(true);
      currentMarker.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
      );
      const popover = expectDefined(
        activeDocument.body.querySelector<HTMLElement>('.abyss-status-popover'),
      );
      expect(
        popover.querySelectorAll('.abyss-status-popover-list .abyss-status-popover-row'),
      ).toHaveLength(registry.all().length);
      expect(popover.querySelectorAll('.abyss-status-popover-flag')).toHaveLength(6);
      const waiting = expectDefined(
        Array.from(popover.querySelectorAll<HTMLElement>('.abyss-status-popover-row')).find((row) =>
          row.textContent.includes('Waiting'),
        ),
      );
      click(waiting);
      await flushMicrotasks();

      const expectedFreshTarget =
        selection === 'root'
          ? { type: 'task' as const, ref: freshRootRef }
          : { type: 'subtask' as const, ref: freshChild.ref };
      expect(execute).toHaveBeenNthCalledWith(2, {
        type: 'set-status',
        target: expectedFreshTarget,
        symbol: 'w',
      });

      expectDefined(
        el.querySelector<HTMLElement>('.abyss-inspector-status .abyss-status-marker'),
      ).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      click(
        expectDefined(
          activeDocument.body.querySelector<HTMLElement>(
            ".abyss-status-popover-flag[data-abyss-priority='A']",
          ),
        ),
      );
      await flushMicrotasks();

      expect(execute).toHaveBeenNthCalledWith(3, {
        type: 'patch',
        target: expectedFreshTarget,
        patch: { priority: { type: 'set', value: 'A' } },
      });
      expect(acknowledge).toHaveBeenCalledTimes(3);
      expect(acknowledge).toHaveBeenLastCalledWith(freshRootRef);
    },
  );

  it('keeps the tab bar first and puts the parent directly below it for nested tasks', async () => {
    const { state, el } = await makePanel();
    const child = subtask({ title: 'Child' });
    const parent = task({ title: 'Parent', markdownTitle: '**Parent**', subtasks: [child] });
    const render = vi.spyOn(taskText, 'renderTaskText');

    state.set('taskStack', [parent]);
    expect(el.firstElementChild?.classList.contains('abyss-inspector-tabs')).toBe(true);
    expect(el.querySelector('.abyss-breadcrumb')).toBeNull();

    state.set('taskStack', [parent, child]);
    expect(el.firstElementChild?.classList.contains('abyss-inspector-tabs')).toBe(true);
    const breadcrumb = el.firstElementChild?.nextElementSibling;
    expect(breadcrumb?.classList.contains('abyss-breadcrumb')).toBe(true);
    // Crumb text renders via MarkdownRenderer (mocked as a noop in tests), so we
    // assert on the crumb item element's presence rather than its textContent.
    const crumb = expectDefined(breadcrumb?.querySelector<HTMLElement>('.abyss-breadcrumb-item'));
    const call = expectDefined(render.mock.calls.find(([el]) => crumb.contains(el)));
    expect(call[1]).toBe('**Parent**');
    expect(call[2]).toMatchObject({
      presentation: 'title',
      sourcePath: parent.ref.filePath,
    });
    expect(typeof call[2].onEditLink).toBe('function');
    const headerCall = expectDefined(
      [...render.mock.calls]
        .reverse()
        .find(([el]) => el.classList.contains('abyss-right-title-view')),
    );
    const unloadHeader = vi.spyOn(headerCall[2].component, 'unload');
    click(crumb);
    expect(unloadHeader).toHaveBeenCalledOnce();
    expect(state.get('taskStack')).toEqual([parent]);
  });

  it('avoids a duplicate title tooltip without shortening the Markdown edit source', async () => {
    const title =
      'A long title that should remain complete even when its read mode spans many lines '.repeat(
        5,
      );
    const markdownTitle = `**${title}** [[Target|open note]]`;
    const { state, el } = await makePanel();
    state.set('taskStack', [task({ title, markdownTitle })]);
    const view = expectDefined(el.querySelector<HTMLElement>('.abyss-right-title-view'));
    expect(view.hasAttribute('aria-label')).toBe(false);
    expect(view.hasAttribute('title')).toBe(false);
    click(view);
    expect(el.querySelector<HTMLTextAreaElement>('.abyss-right-title-edit')?.value).toBe(
      markdownTitle,
    );
  });

  it('updates the visible title without attaching a tooltip on selection changes', async () => {
    const { state, el } = await makePanel();
    const render = vi.spyOn(taskText, 'renderTaskText');
    const shown = () =>
      [...render.mock.calls]
        .reverse()
        .find(([el]) => el.classList.contains('abyss-right-title-view'))?.[1];
    const first = 'First full title beyond a truncated inspector preview '.repeat(6);
    const second = 'Second full title with a different selected task '.repeat(5);
    state.set('taskStack', [task({ title: first, markdownTitle: `**${first}**` })]);
    expect(shown()).toBe(`**${first}**`);
    expect(el.querySelector('.abyss-right-title-view[aria-label]')).toBeNull();
    state.set('taskStack', [
      task({
        title: second,
        markdownTitle: `**${second}**`,
        ref: { filePath: 'f.md', line: 1, revision: 'second' },
      }),
    ]);
    expect(shown()).toBe(`**${second}**`);
    expect(el.querySelector('.abyss-right-title-view[aria-label]')).toBeNull();
  });

  it('keeps title links navigating through the shared Markdown renderer without entering edit mode', async () => {
    vi.useFakeTimers();
    vi.spyOn(MarkdownRenderer, 'render').mockImplementation(async (_app, _markdown, target) => {
      const paragraph = target.createEl('p');
      paragraph.createEl('a', {
        text: 'Open note',
        cls: 'internal-link',
        attr: { 'data-href': 'Target' },
      });
    });
    const { app, state, el } = await makePanel();
    activeDocument.body.append(el);
    const openLink = vi.spyOn(app.workspace, 'openLinkText').mockResolvedValue();
    state.set('taskStack', [task({ title: 'Open note', markdownTitle: '[[Target|Open note]]' })]);
    await vi.runOnlyPendingTimersAsync();
    const title = expectDefined(el.querySelector<HTMLElement>('.abyss-right-title-view'));
    const anchor = expectDefined(title.querySelector<HTMLAnchorElement>('.abyss-md > a'));
    click(anchor);
    await vi.runOnlyPendingTimersAsync();
    expect(openLink).toHaveBeenCalledWith('Target', 'f.md', false);
    expect(el.querySelector('.abyss-right-title-edit')).toBeNull();
    el.remove();
  });

  it('title view renders idle; clicking it enters edit mode with markdownText', async () => {
    const { state, el } = await makePanel();
    state.set('taskStack', [task({ title: 'My task' })]);
    const view = expectDefined(el.querySelector<HTMLElement>('.abyss-right-title-view'));
    expect(view).not.toBeNull();
    expect(el.querySelector('.abyss-right-title-edit')).toBeNull();

    click(view);
    const ta = el.querySelector<HTMLTextAreaElement>('.abyss-right-title-edit');
    expect(ta).not.toBeNull();
    expect(expectDefined(ta).value).toBe('My task');
  });

  it.each([
    ['.abyss-right-title-view', '.abyss-right-title-edit', 31.8],
    ['.abyss-right-desc-view', '.abyss-right-desc-edit', 31.5],
    ['.abyss-right-desc-view', '.abyss-right-desc-edit', 71.25],
    ['.abyss-subtask-add-row', '.abyss-subtask-new-input', 26.9],
    ['.abyss-comment-text', '.abyss-comment-edit-input', 18.2],
  ] as const)(
    'preserves the measured slot when opening %s',
    async (viewSelector, editorSelector, height) => {
      vi.useFakeTimers();
      const { state, el } = await makePanel();
      activeDocument.body.append(el);
      state.set('taskStack', [
        task({
          title: 'Short title',
          description: 'Short description',
          comments: [taskComment({ text: 'Short comment' })],
        }),
      ]);
      const view = expectDefined(el.querySelector<HTMLElement>(viewSelector));
      vi.spyOn(view, 'getBoundingClientRect').mockReturnValue(rect(0, 0, 200, height));
      click(view);
      await vi.runOnlyPendingTimersAsync();
      const editor = expectDefined(el.querySelector<HTMLElement>(editorSelector));
      if (editorSelector === '.abyss-right-title-edit') {
        Object.defineProperty(editor, 'scrollHeight', { value: Math.round(height) });
        Object.defineProperty(editor, 'clientHeight', { value: Math.round(height) });
        editor.dispatchEvent(new Event('input'));
        expect(editor.style.height).toBe(`${height}px`);
      }
      expect(editor.style.height).toBe(`${height}px`);
      if (editor.matches('.abyss-right-title-edit, .abyss-right-desc-edit')) {
        const name = expectDefined(editor.getAttribute('aria-labelledby'));
        expect(editor.ownerDocument.getElementById(name)?.textContent).toBe(
          editor.matches('.abyss-right-title-edit') ? 'Title' : 'Description',
        );
        expect(editor.hasAttribute('aria-label')).toBe(false);
      }
      expect(activeDocument.activeElement).toBe(editor);
      el.remove();
    },
  );

  it('editing the title and blurring writes back via updateTaskTitle', async () => {
    const fileContent = '- [ ] My task\n';
    const { panel, state, el, app } = await makePanel({ 'f.md': fileContent });
    activeDocument.body.append(el);
    try {
      const current = task({
        title: 'My task',
        source: { originalMarkdown: '- [ ] My task', originalBlock: '- [ ] My task' },
      });
      attachCurrentRef(panel, current);
      state.set('taskStack', [current]);
      const view = expectDefined(el.querySelector<HTMLElement>('.abyss-right-title-view'));
      click(view);
      const ta = expectDefined(el.querySelector<HTMLTextAreaElement>('.abyss-right-title-edit'));
      ta.value = 'Updated task';
      ta.dispatchEvent(new Event('blur', { bubbles: true }));
      await flushMicrotasks();

      const written = await readMd(app, 'f.md');
      expect(written).toContain('Updated task');
      expect(el.querySelector('.abyss-right-title-edit')).toBeNull();
      expect(el.querySelector('.abyss-right-title-view')).not.toBeNull();
    } finally {
      el.remove();
    }
  });

  it.each(['blur', 'Escape'] as const)(
    'keeps the title slot on entry and grows only after input, restoring display height on %s',
    async (finish) => {
      vi.useFakeTimers();
      const markdownTitle = `[Short link label](https://example.test/${'long-url-segment/'.repeat(25)})`;
      const { panel, state, el } = await makePanel();
      activeDocument.body.append(el);
      state.set('taskStack', [task({ title: 'Short link label', markdownTitle })]);
      const view = expectDefined(el.querySelector<HTMLElement>('.abyss-right-title-view'));
      Object.defineProperty(view, 'offsetHeight', {
        configurable: true,
        get: () => measuredHeight(view, 48),
      });

      try {
        click(view);
        const editor = expectDefined(
          el.querySelector<HTMLTextAreaElement>('.abyss-right-title-edit'),
        );
        Object.defineProperty(editor, 'scrollHeight', { configurable: true, get: () => 420 });
        Object.defineProperty(editor, 'offsetHeight', {
          configurable: true,
          get: () => measuredHeight(editor, 420),
        });
        await vi.runOnlyPendingTimersAsync();
        expect(editor.style.height).toBe('48px');
        editor.dispatchEvent(new Event('input', { bubbles: true }));
        expect(editor.style.height).toBe('420px');

        if (finish === 'blur') editor.dispatchEvent(new FocusEvent('blur'));
        else
          editor.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
          );
        await vi.runOnlyPendingTimersAsync();

        expect(el.querySelector('.abyss-right-title-edit')).toBeNull();
        expect(view.style.height).toBe('');

        click(view);
        const shortenedEditor = expectDefined(
          el.querySelector<HTMLTextAreaElement>('.abyss-right-title-edit'),
        );
        let shortenedScrollHeight = 420;
        Object.defineProperty(shortenedEditor, 'scrollHeight', {
          configurable: true,
          get: () => shortenedScrollHeight,
        });
        Object.defineProperty(shortenedEditor, 'offsetHeight', {
          configurable: true,
          get: () => measuredHeight(shortenedEditor, shortenedScrollHeight),
        });
        await vi.runOnlyPendingTimersAsync();
        setTextareaValue(shortenedEditor, 'Shortened title');
        shortenedScrollHeight = 48;
        shortenedEditor.dispatchEvent(new Event('input', { bubbles: true }));
        expect(shortenedEditor.style.height).toBe('48px');
        shortenedEditor.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
        await vi.runOnlyPendingTimersAsync();
        expect(view.style.height).toBe('');
      } finally {
        panel.destroy();
        el.remove();
      }
    },
  );

  it.each(['blur', 'Enter'] as const)(
    'does not retain raw-editor auto-height after a successful title save through %s',
    async (finish) => {
      vi.useFakeTimers();
      const current = task({ title: 'Short link label' });
      const updated = task({ ...current, title: 'Updated title', markdownTitle: 'Updated title' });
      const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
        type: 'ok',
        changed: true,
        outcome: { type: 'task', task: updated },
      });
      const { panel, state, el } = await makePanel(
        {},
        { queries: taskQueryApi({ list: () => [updated] }), execute },
      );
      activeDocument.body.append(el);
      state.set('taskStack', [current]);
      const view = expectDefined(el.querySelector<HTMLElement>('.abyss-right-title-view'));
      Object.defineProperty(view, 'offsetHeight', { configurable: true, get: () => 48 });

      try {
        click(view);
        const editor = expectDefined(
          el.querySelector<HTMLTextAreaElement>('.abyss-right-title-edit'),
        );
        Object.defineProperty(editor, 'scrollHeight', { configurable: true, get: () => 420 });
        Object.defineProperty(editor, 'offsetHeight', {
          configurable: true,
          get: () => measuredHeight(editor, 420),
        });
        await vi.runOnlyPendingTimersAsync();
        setTextareaValue(editor, 'Updated title');
        editor.dispatchEvent(new Event('input', { bubbles: true }));

        if (finish === 'blur') editor.dispatchEvent(new FocusEvent('blur'));
        else
          editor.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
          );
        await vi.runOnlyPendingTimersAsync();

        expect(execute).toHaveBeenCalledTimes(1);
        expect(view.style.height).toBe('');
      } finally {
        panel.destroy();
        el.remove();
      }
    },
  );

  it('allows manual editor resizing and returns the title to its compact natural height on close', async () => {
    vi.useFakeTimers();
    const markdownTitle = `[Short link label](https://example.test/${'long-url-segment/'.repeat(25)})`;
    const { panel, state, el } = await makePanel();
    activeDocument.body.append(el);
    state.set('taskStack', [task({ title: 'Short link label', markdownTitle })]);
    const view = expectDefined(el.querySelector<HTMLElement>('.abyss-right-title-view'));
    view.setCssStyles({ height: '88px' });
    Object.defineProperty(view, 'offsetHeight', {
      configurable: true,
      get: () => measuredHeight(view, 48),
    });

    try {
      click(view);
      const editor = expectDefined(
        el.querySelector<HTMLTextAreaElement>('.abyss-right-title-edit'),
      );
      Object.defineProperty(editor, 'scrollHeight', { configurable: true, get: () => 420 });
      Object.defineProperty(editor, 'offsetHeight', {
        configurable: true,
        get: () => measuredHeight(editor, 420),
      });
      await vi.runOnlyPendingTimersAsync();
      expect(editor.style.height).toBe('88px');
      editor.dispatchEvent(new FocusEvent('blur'));
      await vi.runOnlyPendingTimersAsync();
      expect(view.style.height).toBe('');

      click(view);
      const resizedEditor = expectDefined(
        el.querySelector<HTMLTextAreaElement>('.abyss-right-title-edit'),
      );
      Object.defineProperty(resizedEditor, 'scrollHeight', {
        configurable: true,
        get: () => 420,
      });
      Object.defineProperty(resizedEditor, 'offsetHeight', {
        configurable: true,
        get: () => measuredHeight(resizedEditor, 420),
      });
      await vi.runOnlyPendingTimersAsync();
      resizedEditor.setCssStyles({ height: '275px' });
      expect(resizedEditor.style.height).toBe('275px');
      resizedEditor.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      await vi.runOnlyPendingTimersAsync();

      expect(view.style.height).toBe('');
    } finally {
      panel.destroy();
      el.remove();
    }
  });

  it('keeps a failed title-save draft focused and leaves the hidden display height unchanged', async () => {
    vi.useFakeTimers();
    const current = task({ title: 'Short link label' });
    const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
      type: 'conflict',
      current,
    });
    const { panel, state, el } = await makePanel(
      {},
      { queries: taskQueryApi({ list: () => [current] }), execute },
    );
    activeDocument.body.append(el);
    state.set('taskStack', [current]);
    const view = expectDefined(el.querySelector<HTMLElement>('.abyss-right-title-view'));
    Object.defineProperty(view, 'offsetHeight', { configurable: true, get: () => 48 });

    try {
      click(view);
      const editor = expectDefined(
        el.querySelector<HTMLTextAreaElement>('.abyss-right-title-edit'),
      );
      Object.defineProperty(editor, 'scrollHeight', { configurable: true, get: () => 420 });
      Object.defineProperty(editor, 'offsetHeight', {
        configurable: true,
        get: () => measuredHeight(editor, 420),
      });
      await vi.runOnlyPendingTimersAsync();
      setTextareaValue(editor, 'Changed title');
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      editor.focus();
      editor.setSelectionRange(2, 7);
      editor.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
      await vi.runOnlyPendingTimersAsync();

      const retained = expectDefined(
        el.querySelector<HTMLTextAreaElement>('.abyss-right-title-edit'),
      );
      expect(retained.value).toBe('Changed title');
      expect(retained.style.height).toBe('420px');
      expect(retained.selectionStart).toBe(2);
      expect(retained.selectionEnd).toBe(7);
      expect(activeDocument.activeElement).toBe(retained);
      expect(view.style.height).toBe('');

      retained.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      await vi.runOnlyPendingTimersAsync();
      expect(el.querySelector('.abyss-right-title-edit')).toBeNull();
      expect(view.style.height).toBe('');
    } finally {
      panel.destroy();
      el.remove();
    }
  });

  it('date chip renders (non-empty) when task.due is present', async () => {
    const { state, el } = await makePanel();
    state.set('taskStack', [
      task({
        title: 'Dated',
        planning: { due: '2026-06-25' },
        source: {
          originalMarkdown: '- [ ] Dated 📅 2026-06-25',
          originalBlock: '- [ ] Dated 📅 2026-06-25',
        },
      }),
    ]);
    const dateChip = expectDefined(el.querySelector<HTMLElement>('.abyss-chip-due'));
    expect(dateChip).toBeDefined();
    expect(dateChip.classList.contains('abyss-chip-empty')).toBe(false);
  });

  it('priority chip renders (non-empty) when task.priority !== "D"', async () => {
    const { state, el } = await makePanel();
    state.set('taskStack', [task({ title: 'P', priority: 'A' })]);
    const chip = el.querySelector('.abyss-priority-chip');
    expect(chip).not.toBeNull();
    expect(chip?.classList.contains('abyss-chip-empty')).toBe(false);
    expect(chip?.getAttribute('data-priority')).toBe('A');
  });

  it('keeps dates in separate planning fields without a duplicate dependency picker', async () => {
    const selected = task({
      title: 'Ordered metadata',
      planning: { due: '2026-06-25', time: '09:30' },
      priority: 'B',
    });
    const tasks: TaskApplicationApi = {
      queries: queryApiForTasks(() => [selected]),
      execute: vi.fn<TaskApplicationApi['execute']>(),
    };
    const { state, el } = await makePanel({}, tasks);
    state.set('taskStack', [selected]);

    const group = expectDefined(el.querySelector<HTMLElement>('.abyss-inspector-planning'));
    const names = [...group.querySelectorAll('.abyss-inspector-name')];
    expect(names.map((name) => name.lastElementChild?.textContent)).toEqual([
      'Status',
      'Priority',
      'Start',
      'Plan',
      'Due',
      'Time',
      'Duration',
      'Repeat',
    ]);
    expect(names.map((name) => name.firstElementChild?.textContent)).toEqual([
      '☑️',
      '⏫',
      '🛫',
      '⏳',
      '📅',
      '⏰',
      '⏱️',
      '🔁',
    ]);
    for (const name of names) {
      expect(name.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
      expect(name.lastElementChild?.getAttribute('aria-hidden')).toBeNull();
    }
    expect(group.querySelector('.abyss-dep-badge')).toBeNull();
  });

  it.each(['A', 'B', 'C', 'D', 'E', 'F'] as const)(
    'keeps the same priority field emoji with the color-coded chip for %s',
    async (priority) => {
      const { state, el } = await makePanel();
      state.set('taskStack', [task({ title: 'P', priority })]);
      const chip = el.querySelector('.abyss-priority-chip');
      expect(chip?.getAttribute('data-priority')).toBe(priority);
      expect(chip?.previousElementSibling?.firstElementChild?.textContent).toBe('⏫');
    },
  );

  // Round 4 Task 41: the priority chip's color rule (styles.css) reads
  // `--abyss-priority-*`, which is only defined under `.abyss-panel-view` (see
  // PanelView.ts). TaskModal mounts RightPanel at document.body OUTSIDE that
  // class, so without a hardcoded fallback the chip rendered colorless in the
  // task detail modal even though the correct data-priority attribute was
  // always present. Guard the fallback so this can't silently regress.
  it('priority chip color rule in styles.css falls back to a global color var (works outside .abyss-panel-view)', async () => {
    const css = await stylesCss();
    const rule =
      /:is\(\.abyss-priority-chip,\s*\.abyss-priority-option-flag\)\[data-priority='A'\]\s*\{([^}]*)\}/u.exec(
        css,
      )?.[1] ?? '';
    expect(rule).toMatch(/var\(--abyss-priority-a,\s*var\(--color-red\)\)/);
  });

  it('tag chips render for each #tag in rawText', async () => {
    const { state, el } = await makePanel();
    state.set('taskStack', [
      task({
        title: 'Tagged',
        tags: ['#work', '#home/kitchen'],
        source: {
          originalMarkdown: '- [ ] Tagged #work #home/kitchen',
          originalBlock: '- [ ] Tagged #work #home/kitchen',
        },
      }),
    ]);
    const tagChips = el.querySelectorAll('.abyss-chip-tag');
    expect(tagChips).toHaveLength(2);
    expect(tagChips[0]?.textContent).toContain('#work');
    expect(tagChips[1]?.textContent).toContain('#home/kitchen');
  });

  it('keeps the two dependency actions on tabs above metadata and tags', async () => {
    const selected = task({ title: 'Tagged', tags: ['#work'] });
    const tasks: TaskApplicationApi = {
      queries: queryApiForTasks(() => [selected]),
      execute: vi.fn<TaskApplicationApi['execute']>(),
    };
    const { state, el } = await makePanel({}, tasks);
    state.set('taskStack', [selected]);
    const tag = expectDefined(el.querySelector<HTMLElement>('.abyss-chip-tag'));
    const row = expectDefined(el.querySelector<HTMLElement>('.abyss-chips-row'));
    expect(row.querySelector('.abyss-dep-badge')).toBeNull();
    const addTag = expectDefined(row.querySelector<HTMLElement>('[aria-label="Add tag"]'));
    for (const direction of ['blocked-by', 'blocks']) {
      const dependency = expectDefined(
        el.querySelector<HTMLElement>(`[data-inspector-tab="${direction}"]`),
      );
      expect(dependency.compareDocumentPosition(tag)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(dependency.compareDocumentPosition(addTag)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
  });

  it('does not render a removable chip for a tag lookalike inside inline code', async () => {
    const { state, el } = await makePanel();
    const inlineOnly = Object.assign(
      task({
        title: 'Tagged',
        source: { originalMarkdown: '- [ ] Tagged `#work`', originalBlock: '- [ ] Tagged `#work`' },
      }),
      {
        tags: [],
      },
    );

    state.set('taskStack', [inlineOnly]);

    expect(el.querySelectorAll('.abyss-chip-tag')).toHaveLength(0);
  });

  it('renders one canonical chip for mixed inline and real occurrences', async () => {
    const { state, el } = await makePanel();
    const mixed = Object.assign(
      task({
        title: 'Tagged',
        source: {
          originalMarkdown: '- [ ] Tagged `#work` #work',
          originalBlock: '- [ ] Tagged `#work` #work',
        },
      }),
      {
        tags: ['#work'],
      },
    );

    state.set('taskStack', [mixed]);

    expect(el.querySelectorAll('.abyss-chip-tag')).toHaveLength(1);
    expect(el.querySelector('.abyss-chip-tag')?.textContent).toContain('#work');
  });
});

describe('RightPanel.renderSubTask', () => {
  it('reads status choices from the injected live registry without replacing the selection', async () => {
    const registry = testStatusRegistry();
    const { panel, state, el } = await makePanel({}, undefined, registry);
    const root = task({
      title: 'Parent',
      subtasks: [subtask({ title: 'Child', ref: { originalBlock: '  - [ ] Child' } })],
    });
    state.set('taskStack', [root]);
    const observedStack = state.get('taskStack');

    try {
      registry.replace([
        ...registry.all(),
        {
          id: 'status-waiting',
          symbol: 'w',
          name: 'Waiting',
          type: 'in-progress',
          icon: 'pause',
          core: false,
        },
      ]);
      expectDefined(
        el.querySelector<HTMLElement>('.abyss-subtask-row .abyss-status-marker'),
      ).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));

      expect(activeDocument.body.querySelector('.abyss-status-popover')?.textContent).toContain(
        'Waiting',
      );
      expect(state.get('taskStack')).toBe(observedStack);
    } finally {
      panel.destroy();
    }
  });

  it('subtask row renders status marker + label text', async () => {
    const { state, el } = await makePanel();
    const sub = subtask({ title: 'sub one', ref: { originalBlock: '  - [ ] sub one' } });
    state.set('taskStack', [task({ title: 'Parent', subtasks: [sub] })]);
    const row = el.querySelector('.abyss-subtask-row');
    expect(row).not.toBeNull();
    const marker = row?.querySelector<HTMLElement>('.abyss-status-marker');
    expect(marker).not.toBeNull();
    expect(marker?.getAttribute('data-status-type')).toBe('todo');
    // Label text renders via MarkdownRenderer (mocked as a noop in tests), so we
    // assert on the label element's presence rather than its textContent.
    expect(row?.querySelector('.abyss-subtask-label')).not.toBeNull();
  });

  it('clicking the status marker → toggleSubTask writes [x] to file', async () => {
    const { panel, state, el, app } = await makePanel({
      'f.md': '- [ ] parent\n  - [ ] sub one',
    });
    const sub = subtask({ title: 'sub one', ref: { originalBlock: '  - [ ] sub one' } });
    attachCurrentRef(panel, sub);
    state.set('taskStack', [
      task({ title: 'parent', subtasks: [sub], source: { filePath: 'f.md', line: 0 } }),
    ]);
    const marker = expectDefined(
      el.querySelector<HTMLElement>('.abyss-subtask-row .abyss-status-marker'),
    );
    marker.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await flushMicrotasks(20);
    const content = await readMd(app, 'f.md');
    expect(content).toContain('  - [x] sub one');
  });

  // Same bug class as the priority chip fix (Round 4 Task 41): the subtask row's
  // status marker (styles.css `.abyss-status-marker[data-priority='X']`) also reads
  // bare `--abyss-priority-*`, which is only defined under `.abyss-panel-view`. Subtask
  // rows render here in RightPanel, which TaskModal mounts at document.body
  // OUTSIDE that class — so without a hardcoded fallback the marker's
  // priority-colored border/color was lost in the task detail modal. Guard the
  // fallback so this can't silently regress.
  it.each([
    ['A', 'red'],
    ['B', 'orange'],
    ['C', 'yellow'],
    ['E', 'blue'],
    ['F', 'purple'],
  ] as const)(
    "status marker priority='%s' rule in styles.css falls back to var(--color-%s) (works outside .abyss-panel-view)",
    async (priority, colorName) => {
      const css = await stylesCss();
      const rule =
        new RegExp(
          `\\.abyss-status-marker\\[data-priority='${priority}'\\]\\s*\\{([^}]*)\\}`,
          'u',
        ).exec(css)?.[1] ?? '';
      const priorityVar = priority.toLowerCase();
      expect(rule).toMatch(
        new RegExp(
          `border-color:\\s*var\\(--abyss-priority-${priorityVar},\\s*var\\(--color-${colorName}\\)\\)`,
        ),
      );
      expect(rule).toMatch(
        new RegExp(
          `color:\\s*var\\(--abyss-priority-${priorityVar},\\s*var\\(--color-${colorName}\\)\\)`,
        ),
      );
    },
  );
});

describe('RightPanel.renderComment', () => {
  it('renders a legacy day-only comment as Today without inventing hour precision', async () => {
    const context = vi.fn(() => ({
      nowEpochMs: Date.parse('2026-06-20T20:00:00Z'),
      today: localDate('2026-06-20'),
      locale: 'en-US',
      timeZone: 'UTC',
    }));
    const { state, el } = await makePanel({}, undefined, testStatusRegistry(), undefined, context);
    const comment = taskComment({ text: 'hello world', date: '2026-06-20' });
    state.set('taskStack', [task({ title: 'T', comments: [comment] })]);
    const row = el.querySelector('.abyss-comment-row');
    expect(row).not.toBeNull();
    expect(row?.querySelector('.abyss-comment-date')?.textContent).toBe('Today');
    expect(context).toHaveBeenCalledOnce();
    // Comment text renders through MarkdownRenderer (a no-op mock in tests), so assert the
    // element exists rather than its async-populated textContent.
    expect(row?.querySelector('.abyss-comment-text')).not.toBeNull();
  });

  it('renders an Atom comment using elapsed hour-and-minute precision', async () => {
    const nowEpochMs = Date.parse('2026-06-20T20:00:00Z');
    const context = () => ({
      nowEpochMs,
      today: localDate('2026-06-21'),
      locale: 'en-US',
      timeZone: 'Asia/Novosibirsk',
    });
    const { state, el } = await makePanel({}, undefined, testStatusRegistry(), undefined, context);
    const raw = '2026-06-21T01:40:00+07:00';
    const comment = taskComment({
      text: 'precise',
      timestamp: {
        precision: 'instant',
        atom: atomDateTime(raw),
        raw,
        epochMs: nowEpochMs - 80 * 60_000,
      },
    });

    state.set('taskStack', [task({ title: 'T', comments: [comment] })]);

    expect(el.querySelector('.abyss-comment-date')?.textContent).toBe('1 hour 20 minutes ago');
    const day = taskComment({ text: 'day only', date: '2026-06-21' });
    state.set('taskStack', [task({ title: 'Mixed', comments: [day, comment] })]);
    expectDefined(el.querySelector<HTMLElement>('[data-inspector-tab=comments]')).click();
    expect(el.querySelector('.abyss-comment-date')?.textContent).toBe('1 hour 20 minutes ago');
    expectDefined(el.querySelector<HTMLElement>('[data-inspector-filter=oldest]')).click();
    expect(el.querySelector('.abyss-comment-date')?.textContent).toBe('Today');
  });

  it('click on comment text → edit-mode textarea appears', async () => {
    const { state, el } = await makePanel();
    const comment = taskComment({ text: 'editable', date: '2026-06-20' });
    state.set('taskStack', [task({ title: 'T', comments: [comment] })]);
    const textEl = expectDefined(el.querySelector<HTMLElement>('.abyss-comment-text'));
    click(textEl);
    expect(el.querySelector('.abyss-comment-edit-input')).not.toBeNull();
    expect(el.querySelector('.abyss-comment-text')).toBeNull();
  });
});

/** Opens the time popover from the focused chip and types into the field without committing. */
async function openTimeDraft(key = '1', value = '01:30') {
  const selected = task({ title: 'Keyboard time', planning: { time: '09:30' } });
  const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
    type: 'ok',
    changed: false,
    outcome: { type: 'task', task: selected },
  });
  const { panel, state, el } = await makePanel(
    {},
    { queries: queryApiForTasks(() => [selected]), execute },
  );
  activeDocument.body.append(el);
  state.set('taskStack', [selected]);
  const chip = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-chip-time'));
  chip.focus();
  click(chip);
  await tick();
  const popover = expectDefined(el.querySelector<HTMLElement>('.abyss-time-popover'));
  const input = expectDefined(popover.querySelector<HTMLInputElement>('.abyss-time-input'));
  input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  input.value = value;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return { selected, execute, panel, state, el, chip, popover, input };
}

describe('RightPanel popovers', () => {
  it('opens a selected nested task at its absolute source line', async () => {
    const { state, el, app } = await makePanel({
      'f.md': ['zero', 'one', 'two', 'three', '- [ ] Parent', 'five', 'six', '  - [ ] Child'].join(
        '\n',
      ),
    });
    const root = task({
      title: 'Parent',
      subtasks: [
        subtask({
          title: 'Child',
          root: { filePath: 'f.md', line: 4 },
          ref: { relativeLine: 3, originalBlock: '  - [ ] Child' },
        }),
      ],
      source: {
        filePath: 'f.md',
        line: 4,
        originalMarkdown: '- [ ] Parent',
        originalBlock: '- [ ] Parent',
      },
    });
    const child = expectDefined(root.subtasks[0]);
    state.set('taskStack', [root, child]);

    click(expectDefined(el.querySelector<HTMLElement>('[aria-label="More actions"]')));
    const openItem = Array.from(el.querySelectorAll<HTMLElement>('.abyss-context-item')).find(
      (item) => item.textContent === 'Open in note',
    );
    click(expectDefined(openItem));
    await flushMicrotasks();

    const leaf = expectDefined(app.workspace.getLeavesOfType('markdown')[0]);
    const view = leaf.view;
    if (!(view instanceof MarkdownView)) throw new Error('Expected a Markdown view');
    expect(view.file?.path).toBe('f.md');
    expect(view.editor.getCursor()).toEqual({ line: 7, ch: 0 });
    leaf.detach();
  });

  it('date chip click → date popover appears', async () => {
    const { panel, state, el } = await makePanel();
    state.set('taskStack', [
      task({
        title: 'D',
        planning: { due: '2026-06-25' },
        source: {
          originalMarkdown: '- [ ] D 📅 2026-06-25',
          originalBlock: '- [ ] D 📅 2026-06-25',
        },
      }),
    ]);
    const dateChip = expectDefined(el.querySelector<HTMLElement>('.abyss-chip-due'));
    expect(dateChip).toBeDefined();
    click(dateChip);
    expect(el.querySelector('.abyss-date-popover')).not.toBeNull();
    expect(el.querySelector('.abyss-date-input')).not.toBeNull();
    panel.destroy();
  });

  it('keeps a segmented keyboard date draft open until Enter commits it once', async () => {
    const parent = task({ title: 'Parent' });
    const child = subtask({ title: 'Child', root: parent.ref });
    const selected = { ...parent, subtasks: [child] };
    const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
      type: 'io-error',
      cause: 'test',
      contentState: 'unchanged',
    });
    const tasks: TaskApplicationApi = {
      queries: queryApiForTasks(() => [selected]),
      execute,
    };
    const { panel, state, el } = await makePanel({}, tasks);
    state.set('taskStack', [selected, child]);
    const chip = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-chip-due'));
    click(chip);
    await tick();
    const input = expectDefined(
      el.querySelector<HTMLInputElement>('.abyss-date-popover .abyss-date-input'),
    );

    input.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }));
    // The day segment after its first digit: a usable date, which a change during a draft writes.
    input.value = '2026-09-02';
    input.dispatchEvent(new Event('change', { bubbles: true }));

    expect(execute).not.toHaveBeenCalled();
    expect(el.querySelector('.abyss-date-popover')).not.toBeNull();
    expect(input.value).toBe('2026-09-02');

    input.value = '2026-09-21';
    const enter = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(enter);
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await flushMicrotasks();

    expect(enter.defaultPrevented).toBe(true);
    expect(execute).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledWith({
      type: 'patch',
      target: { type: 'subtask', ref: child.ref },
      patch: { due: { type: 'set', value: '2026-09-21' } },
    });
    expect(el.querySelector('.abyss-date-popover')).toBeNull();
    panel.destroy();
  });

  it('cancels a keyboard date draft on Escape before focused removal can persist it', async () => {
    const selected = task({
      title: 'Escape date',
      planning: { due: '2026-09-21' },
    });
    const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
      type: 'io-error',
      cause: 'test',
      contentState: 'unchanged',
    });
    const { panel, state, el } = await makePanel(
      {},
      { queries: queryApiForTasks(() => [selected]), execute },
    );
    const frame = activeDocument.body.createEl('iframe');
    const ownerDocument = expectDefined(frame.contentDocument);
    const KeyboardEvent = expectDefined(ownerDocument.defaultView).KeyboardEvent;
    ownerDocument.body.append(ownerDocument.adoptNode(el));
    state.set('taskStack', [selected]);
    const chip = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-chip-due'));
    click(chip);
    await tick();
    const popover = expectDefined(el.querySelector<HTMLElement>('.abyss-date-popover'));
    const input = expectDefined(popover.querySelector<HTMLInputElement>('.abyss-date-input'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }));
    input.value = '2026-09-22';
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.focus();
    const remove = popover.remove.bind(popover);
    let removeCalls = 0;
    vi.spyOn(popover, 'remove').mockImplementation(() => {
      removeCalls += 1;
      if (removeCalls === 1) {
        input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: chip }));
      }
      if (popover.isConnected) remove();
    });

    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    await flushMicrotasks();

    expect(execute).not.toHaveBeenCalled();
    expect(removeCalls).toBe(1);
    expect(el.querySelector('.abyss-date-popover')).toBeNull();
    panel.destroy();
    el.remove();
    frame.remove();
  });

  it('clears once without committing a valid keyboard draft during focused removal', async () => {
    const selected = task({
      title: 'Clear date',
      planning: { due: '2026-09-21' },
    });
    const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
      type: 'io-error',
      cause: 'test',
      contentState: 'unchanged',
    });
    const { panel, state, el } = await makePanel(
      {},
      { queries: queryApiForTasks(() => [selected]), execute },
    );
    const frame = activeDocument.body.createEl('iframe');
    const ownerDocument = expectDefined(frame.contentDocument);
    ownerDocument.body.append(ownerDocument.adoptNode(el));
    state.set('taskStack', [selected]);
    const chip = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-chip-due'));
    click(chip);
    await tick();
    const popover = expectDefined(el.querySelector<HTMLElement>('.abyss-date-popover'));
    const input = expectDefined(popover.querySelector<HTMLInputElement>('.abyss-date-input'));
    const clear = expectDefined(
      popover.querySelector<HTMLButtonElement>('[aria-label="Clear date"]'),
    );
    input.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }));
    input.value = '2026-09-22';
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.focus();
    const remove = popover.remove.bind(popover);
    let removeCalls = 0;
    vi.spyOn(popover, 'remove').mockImplementation(() => {
      removeCalls += 1;
      if (removeCalls === 1) {
        input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: chip }));
      }
      if (popover.isConnected) remove();
    });

    click(clear);
    await flushMicrotasks();

    expect(execute).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledWith({
      type: 'patch',
      target: { type: 'task', ref: selected.ref },
      patch: { due: { type: 'clear' } },
    });
    expect(removeCalls).toBe(1);
    expect(el.querySelector('.abyss-date-popover')).toBeNull();
    panel.destroy();
    el.remove();
    frame.remove();
  });

  it('commits a keyboard date draft on focus departure and a native picker change immediately', async () => {
    const selected = task({ title: 'Commit date' });
    const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
      type: 'io-error',
      cause: 'test',
      contentState: 'unchanged',
    });
    const { panel, state, el } = await makePanel(
      {},
      { queries: queryApiForTasks(() => [selected]), execute },
    );
    activeDocument.body.append(el);
    state.set('taskStack', [selected]);
    const chip = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-chip-due'));

    click(chip);
    const keyboardInput = expectDefined(
      el.querySelector<HTMLInputElement>('.abyss-date-popover .abyss-date-input'),
    );
    keyboardInput.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }));
    keyboardInput.value = '2026-09-22';
    keyboardInput.dispatchEvent(new Event('change', { bubbles: true }));
    const clear = expectDefined(
      el.querySelector<HTMLButtonElement>('.abyss-date-popover [aria-label="Clear date"]'),
    );
    const outside = activeDocument.body.createEl('button');
    keyboardInput.focus();
    clear.focus();
    expect(execute).not.toHaveBeenCalled();
    expect(el.querySelector('.abyss-date-popover')).not.toBeNull();
    outside.focus();
    await flushMicrotasks();

    expect(execute).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenLastCalledWith({
      type: 'patch',
      target: { type: 'task', ref: selected.ref },
      patch: { due: { type: 'set', value: '2026-09-22' } },
    });

    execute.mockClear();
    click(chip);
    const pickerInput = expectDefined(
      el.querySelector<HTMLInputElement>('.abyss-date-popover .abyss-date-input'),
    );
    pickerInput.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    pickerInput.value = '2026-09-23';
    pickerInput.dispatchEvent(new Event('change', { bubbles: true }));
    await flushMicrotasks();

    expect(execute).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenLastCalledWith({
      type: 'patch',
      target: { type: 'task', ref: selected.ref },
      patch: { due: { type: 'set', value: '2026-09-23' } },
    });
    expect(el.querySelector('.abyss-date-popover')).toBeNull();
    panel.destroy();
    el.remove();
    outside.remove();
  });

  it('keeps an incomplete keyboard date editable on Enter without dispatching an error', async () => {
    const selected = task({ title: 'Incomplete date', planning: { due: '2026-09-20' } });
    const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
      type: 'io-error',
      cause: 'test',
      contentState: 'unchanged',
    });
    const consoleError = vi.spyOn(console, 'error');
    const { panel, state, el } = await makePanel(
      {},
      { queries: queryApiForTasks(() => [selected]), execute },
    );
    state.set('taskStack', [selected]);
    const chip = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-chip-due'));
    click(chip);
    await tick();
    const input = expectDefined(
      el.querySelector<HTMLInputElement>('.abyss-date-popover .abyss-date-input'),
    );
    vi.spyOn(input, 'validity', 'get').mockReturnValue({ badInput: true } as ValidityState);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }));
    input.value = '';

    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    await flushMicrotasks();

    expect(execute).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
    expect(el.querySelector('.abyss-date-popover')).not.toBeNull();
    expect(input.value).toBe('');
    panel.destroy();
  });

  it('keeps a keyboard date past year 9999 open as an unusable draft on Enter', async () => {
    const selected = task({ title: 'Five-digit year', planning: { due: '2026-09-20' } });
    const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
      type: 'io-error',
      cause: 'test',
      contentState: 'unchanged',
    });
    const consoleError = vi.spyOn(console, 'error');
    const { panel, state, el } = await makePanel(
      {},
      { queries: queryApiForTasks(() => [selected]), execute },
    );
    activeDocument.body.append(el);
    // An error thrown out of a key handler reaches the window as an `error` event.
    const uncaught = vi.fn();
    activeWindow.addEventListener('error', uncaught);
    try {
      state.set('taskStack', [selected]);
      const chip = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-chip-due'));
      click(chip);
      await tick();
      const input = expectDefined(
        el.querySelector<HTMLInputElement>('.abyss-date-popover .abyss-date-input'),
      );
      input.focus();
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: '4', bubbles: true, cancelable: true }),
      );
      input.value = '42026-09-24';
      input.dispatchEvent(new Event('change', { bubbles: true }));
      // jsdom keeps a five-digit year as a valid date string, as Chromium does.
      expect(input.value).toBe('42026-09-24');

      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
      await flushMicrotasks();

      // A commit that refuses only bad input logs `invalid-date` as it closes, or throws it on Enter.
      expect(el.querySelector('.abyss-date-popover')).not.toBeNull();
      expect(consoleError).not.toHaveBeenCalled();
      expect(uncaught).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
      expect(input.value).toBe('42026-09-24');
      expect(activeDocument.activeElement).toBe(input);
      // A field with `min` or `max` moves Chromium's arrow-key year to the edge of the range.
      expect(input.hasAttribute('min')).toBe(false);
      expect(input.hasAttribute('max')).toBe(false);
    } finally {
      activeWindow.removeEventListener('error', uncaught);
      panel.destroy();
      el.remove();
    }
  });

  it('keeps a keyboard date before year 1000 open as an unusable draft on Enter', async () => {
    const selected = task({ title: 'Shifted year', planning: { due: '2026-09-20' } });
    const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
      type: 'io-error',
      cause: 'test',
      contentState: 'unchanged',
    });
    const consoleError = vi.spyOn(console, 'error');
    const { panel, state, el } = await makePanel(
      {},
      { queries: queryApiForTasks(() => [selected]), execute },
    );
    activeDocument.body.append(el);
    try {
      state.set('taskStack', [selected]);
      const chip = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-chip-due'));
      click(chip);
      await tick();
      const input = expectDefined(
        el.querySelector<HTMLInputElement>('.abyss-date-popover .abyss-date-input'),
      );
      input.focus();
      // A year still being typed: after `2 6 6` the year segment shows `0266`.
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: '6', bubbles: true, cancelable: true }),
      );
      input.value = '0266-09-24';
      input.dispatchEvent(new Event('change', { bubbles: true }));
      // jsdom keeps a year before 1000 as a valid date string, as Chromium does.
      expect(input.value).toBe('0266-09-24');

      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
      await flushMicrotasks();

      // A commit that takes any four-digit year writes `0266-09-24` and closes the popover.
      expect(execute).not.toHaveBeenCalled();
      expect(el.querySelector('.abyss-date-popover')).not.toBeNull();
      expect(input.value).toBe('0266-09-24');
      expect(activeDocument.activeElement).toBe(input);
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      panel.destroy();
      el.remove();
    }
  });

  it('cancels an incomplete keyboard date after focus leaves the whole popover', async () => {
    const selected = task({ title: 'Cancel incomplete', planning: { due: '2026-09-20' } });
    const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
      type: 'io-error',
      cause: 'test',
      contentState: 'unchanged',
    });
    const consoleError = vi.spyOn(console, 'error');
    const { panel, state, el } = await makePanel(
      {},
      { queries: queryApiForTasks(() => [selected]), execute },
    );
    const frame = activeDocument.body.createEl('iframe');
    const ownerDocument = expectDefined(frame.contentDocument);
    ownerDocument.body.append(ownerDocument.adoptNode(el));
    const outside = appendElement(ownerDocument, 'button');
    vi.useFakeTimers();
    state.set('taskStack', [selected]);
    const chip = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-chip-due'));
    click(chip);
    vi.runOnlyPendingTimers();
    const input = expectDefined(
      el.querySelector<HTMLInputElement>('.abyss-date-popover .abyss-date-input'),
    );
    const clear = expectDefined(
      el.querySelector<HTMLButtonElement>('.abyss-date-popover [aria-label="Clear date"]'),
    );
    vi.spyOn(input, 'validity', 'get').mockReturnValue({ badInput: true } as ValidityState);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }));
    input.value = '';

    input.focus();
    clear.focus();
    vi.advanceTimersByTime(201);
    expect(el.querySelector('.abyss-date-popover')).not.toBeNull();
    outside.focus();
    vi.advanceTimersByTime(201);
    await Promise.resolve();
    await Promise.resolve();

    expect(execute).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
    expect(selected.planning.due).toBe('2026-09-20');
    expect(el.querySelector('.abyss-date-popover')).toBeNull();
    panel.destroy();
    el.remove();
    outside.remove();
    frame.remove();
  });

  it('owns Escape in the mounted document and restores focus from the date popover', async () => {
    const { panel, state, el } = await makePanel();
    const frame = activeDocument.body.createEl('iframe');
    const ownerDocument = expectDefined(frame.contentDocument);
    ownerDocument.body.append(ownerDocument.adoptNode(el));
    state.set('taskStack', [
      task({
        title: 'Keyboard date',
        planning: { due: '2026-08-11' },
        source: {
          originalMarkdown: '- [ ] Keyboard date 📅 2026-08-11',
          originalBlock: '- [ ] Keyboard date 📅 2026-08-11',
        },
      }),
    ]);
    const chip = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-chip-due'));
    const escapedToDocument = vi.fn();
    ownerDocument.addEventListener('keydown', escapedToDocument);

    try {
      chip.focus();
      click(chip);
      await tick();
      const popover = expectDefined(el.querySelector<HTMLElement>('.abyss-date-popover'));
      const input = expectDefined(popover.querySelector<HTMLInputElement>('.abyss-date-input'));
      expect(ownerDocument.activeElement).toBe(input);

      const escape = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      input.dispatchEvent(escape);

      expect(escape.defaultPrevented).toBe(true);
      expect(escapedToDocument).not.toHaveBeenCalled();
      expect(el.querySelector('.abyss-date-popover')).toBeNull();
      expect(ownerDocument.activeElement).toBe(chip);
    } finally {
      ownerDocument.removeEventListener('keydown', escapedToDocument);
      panel.destroy();
      el.remove();
      frame.remove();
    }
  });

  it('keeps the date popover open while focus traverses to Clear beyond the blur delay', async () => {
    const { panel, state, el } = await makePanel();
    const frame = activeDocument.body.createEl('iframe');
    const ownerDocument = expectDefined(frame.contentDocument);
    ownerDocument.body.append(ownerDocument.adoptNode(el));
    const outside = appendElement(ownerDocument, 'button');
    outside.textContent = 'Outside';
    state.set('taskStack', [task({ title: 'Date traversal', planning: { due: '2026-08-11' } })]);
    const chip = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-chip-due'));
    vi.useFakeTimers();

    try {
      click(chip);
      vi.runOnlyPendingTimers();
      const popover = expectDefined(el.querySelector<HTMLElement>('.abyss-date-popover'));
      const input = expectDefined(popover.querySelector<HTMLInputElement>('.abyss-date-input'));
      const clear = expectDefined(
        popover.querySelector<HTMLButtonElement>('[aria-label="Clear date"]'),
      );
      expect(ownerDocument.activeElement).toBe(input);

      clear.focus();
      vi.advanceTimersByTime(250);
      expect(el.querySelector('.abyss-date-popover')).toBe(popover);
      expect(ownerDocument.activeElement).toBe(clear);

      outside.focus();
      vi.advanceTimersByTime(250);
      expect(el.querySelector('.abyss-date-popover')).toBeNull();
    } finally {
      panel.destroy();
      el.remove();
      frame.remove();
    }
  });

  it('cancels pending date focus-leave cleanup when the panel is destroyed', async () => {
    const { panel, state, el } = await makePanel();
    const frame = activeDocument.body.createEl('iframe');
    const ownerDocument = expectDefined(frame.contentDocument);
    ownerDocument.body.append(ownerDocument.adoptNode(el));
    const outside = appendElement(ownerDocument, 'button');
    state.set('taskStack', [task({ title: 'Date cleanup', planning: { due: '2026-08-11' } })]);
    const chip = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-chip-due'));
    vi.useFakeTimers();
    const clearTimeout = vi.spyOn(expectDefined(ownerDocument.defaultView), 'clearTimeout');

    try {
      click(chip);
      vi.runOnlyPendingTimers();
      outside.focus();
      clearTimeout.mockClear();

      panel.destroy();

      expect(clearTimeout).toHaveBeenCalledWith(expect.any(Number));
      vi.advanceTimersByTime(250);
      expect(el.querySelector('.abyss-date-popover')).toBeNull();
    } finally {
      panel.destroy();
      el.remove();
      frame.remove();
    }
  });

  it('clears a scheduled-only task through the Plan field and refreshes the UI', async () => {
    const ref: TaskRef = { filePath: 'f.md', line: 0, revision: 'old' };
    const freshRef: TaskRef = { ...ref, revision: 'fresh' };
    const fresh: TaskSnapshot = {
      ref: freshRef,
      title: 'Scheduled',
      markdownTitle: 'Scheduled',
      status: 'open',
      statusSymbol: ' ',
      priority: 'D',
      onCompletion: 'keep' as const,
      onCompletionExplicit: false,
      planning: {},
      tags: [],
      dependsOn: [],
      subtasks: [],
      comments: [],
      timeEntries: [],
      source: {
        filePath: 'f.md',
        line: 0,
        originalMarkdown: '- [ ] Scheduled',
        originalBlock: '- [ ] Scheduled',
      },
      presentation: { linkCount: 0 },
    };
    const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
      type: 'ok',
      changed: true,
      outcome: { type: 'task', task: fresh },
    });
    const tasks: TaskApplicationApi = {
      queries: taskQueryApi(),
      execute,
    };
    const { state, el } = await makePanel({ 'f.md': '- [ ] Scheduled ⏳ 2026-07-05\n' }, tasks);
    state.set('taskStack', [
      Object.assign(
        task({
          title: 'Scheduled',
          planning: { scheduled: '2026-07-05' },
          source: {
            filePath: 'f.md',
            originalMarkdown: '- [ ] Scheduled ⏳ 2026-07-05',
            originalBlock: '- [ ] Scheduled ⏳ 2026-07-05',
          },
        }),
        { ref },
      ),
    ]);

    const dateChip = el.querySelector<HTMLElement>('.abyss-chip-scheduled');
    expect(dateChip).toBeDefined();
    click(expectDefined(dateChip));
    click(expectDefined(el.querySelector<HTMLElement>('.abyss-popover-clear-icon-btn')));
    await flushMicrotasks();

    expect(execute).toHaveBeenCalledWith({
      type: 'patch',
      target: { type: 'task', ref },
      patch: { scheduled: { type: 'clear' } },
    });
    expect(el2Text(el, '.abyss-chip-due')).toBe('Set date');
    expect(el.querySelector('.abyss-chip-scheduled.abyss-chip-empty')).not.toBeNull();
  });

  it('opens independent time and duration editors', async () => {
    const { panel, state, el } = await makePanel();
    state.set('taskStack', [
      task({
        title: 'T',
        planning: { time: '15:00', duration: 90 },
        source: {
          originalMarkdown: '- [ ] T ⏰ 15:00 ⏱️ 1h30m',
          originalBlock: '- [ ] T ⏰ 15:00 ⏱️ 1h30m',
        },
      }),
    ]);
    const chip = expectDefined(el.querySelector<HTMLElement>('.abyss-chip-time'));
    click(chip);
    expect(el.querySelector('.abyss-time-popover')).not.toBeNull();
    const timeInput = expectDefined(el.querySelector<HTMLInputElement>('.abyss-time-input'));
    expect(timeInput.value).toBe('15:00');
    expect(el.querySelector('.abyss-duration-input')).toBeNull();
    timeInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    click(expectDefined(el.querySelector<HTMLElement>('.abyss-inspector-duration')));
    expect(el.querySelector('.abyss-time-input')).toBeNull();
    const durationInput = expectDefined(
      el.querySelector<HTMLInputElement>('.abyss-duration-input'),
    );
    expect(durationInput).not.toBeNull();
    expect(durationInput.value).toBe('1h30m');
    panel.destroy();
  });

  it('owns Escape in the mounted document and restores focus from the time popover', async () => {
    const { panel, state, el } = await makePanel();
    const frame = activeDocument.body.createEl('iframe');
    const ownerDocument = expectDefined(frame.contentDocument);
    ownerDocument.body.append(ownerDocument.adoptNode(el));
    state.set('taskStack', [task({ title: 'Keyboard time', planning: { time: '09:15' } })]);
    const chip = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-chip-time'));
    const escapedToDocument = vi.fn();
    ownerDocument.addEventListener('keydown', escapedToDocument);

    try {
      chip.focus();
      click(chip);
      await tick();
      const popover = expectDefined(el.querySelector<HTMLElement>('.abyss-time-popover'));
      const input = expectDefined(popover.querySelector<HTMLInputElement>('.abyss-time-input'));
      expect(ownerDocument.activeElement).toBe(input);

      const escape = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      input.dispatchEvent(escape);

      expect(escape.defaultPrevented).toBe(true);
      expect(escapedToDocument).not.toHaveBeenCalled();
      expect(el.querySelector('.abyss-time-popover')).toBeNull();
      expect(ownerDocument.activeElement).toBe(chip);
    } finally {
      ownerDocument.removeEventListener('keydown', escapedToDocument);
      panel.destroy();
      el.remove();
      frame.remove();
    }
  });

  it('keeps the time popover open while focus traverses its controls beyond the blur delay', async () => {
    const { panel, state, el } = await makePanel();
    const frame = activeDocument.body.createEl('iframe');
    const ownerDocument = expectDefined(frame.contentDocument);
    ownerDocument.body.append(ownerDocument.adoptNode(el));
    const outside = appendElement(ownerDocument, 'button');
    outside.textContent = 'Outside';
    state.set('taskStack', [
      task({ title: 'Keyboard traversal', planning: { time: '09:15', duration: 45 } }),
    ]);
    const chip = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-chip-time'));
    vi.useFakeTimers();

    try {
      click(chip);
      vi.runOnlyPendingTimers();
      const popover = expectDefined(el.querySelector<HTMLElement>('.abyss-time-popover'));
      const timeInput = expectDefined(popover.querySelector<HTMLInputElement>('.abyss-time-input'));
      const clearTime = expectDefined(
        popover.querySelector<HTMLButtonElement>('[aria-label="Clear time"]'),
      );

      expect(ownerDocument.activeElement).toBe(timeInput);
      for (const control of [clearTime, timeInput, clearTime]) {
        control.focus();
        vi.advanceTimersByTime(250);
        expect(el.querySelector('.abyss-time-popover')).toBe(popover);
        expect(ownerDocument.activeElement).toBe(control);
      }

      outside.focus();
      vi.advanceTimersByTime(250);
      expect(el.querySelector('.abyss-time-popover')).toBeNull();
    } finally {
      panel.destroy();
      el.remove();
      frame.remove();
    }
  });

  it('writes a keyboard time draft once, on Enter', async () => {
    const { selected, execute, panel, el, input } = await openTimeDraft();

    try {
      // Chromium fires change after every typed segment, so the change alone must not write.
      expect(execute).not.toHaveBeenCalled();
      const enter = new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      });
      input.dispatchEvent(enter);
      await flushMicrotasks();

      expect(enter.defaultPrevented).toBe(true);
      expect(execute).toHaveBeenCalledOnce();
      expect(execute).toHaveBeenCalledWith({
        type: 'patch',
        target: { type: 'task', ref: selected.ref },
        patch: { time: { type: 'set', value: '01:30' } },
      });
    } finally {
      panel.destroy();
      el.remove();
    }
  });

  it('writes nothing when Escape cancels a keyboard time draft', async () => {
    const { execute, panel, el, chip, popover, input } = await openTimeDraft();

    try {
      loseFocusOnRemoval(popover, input, chip);
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      await flushMicrotasks();

      // Committing on the focusout that the removal fires would write the partial time.
      expect(execute).not.toHaveBeenCalled();
      expect(el.querySelector('.abyss-time-popover')).toBeNull();
      expect(activeDocument.activeElement).toBe(chip);
    } finally {
      panel.destroy();
      el.remove();
    }
  });

  it('clears the time once when Clear time ends a keyboard draft', async () => {
    const { selected, execute, panel, el, popover, input } = await openTimeDraft();
    const held = deferred<TaskCommandResult>();
    execute.mockReturnValueOnce(held.promise);

    try {
      click(expectDefined(popover.querySelector<HTMLButtonElement>('[aria-label="Clear time"]')));
      // The clear is still being written, so the field keeps focus and the popover stays open.
      const enter = new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      });
      input.dispatchEvent(enter);
      held.resolve({ type: 'ok', changed: false, outcome: { type: 'task', task: selected } });
      await flushMicrotasks();

      // A draft still armed after Clear would take this Enter and try to write the partial time.
      expect(enter.defaultPrevented).toBe(false);
      expect(execute).toHaveBeenCalledOnce();
      expect(execute).toHaveBeenCalledWith({
        type: 'patch',
        target: { type: 'task', ref: selected.ref },
        patch: { time: { type: 'clear' } },
      });
    } finally {
      panel.destroy();
      el.remove();
    }
  });

  it('writes nothing when a re-render removes a keyboard time draft', async () => {
    const { selected, execute, panel, state, el, chip, popover, input } = await openTimeDraft();

    try {
      loseFocusOnRemoval(popover, input, chip);
      state.set('taskStack', [{ ...selected }]);
      await flushMicrotasks();

      // Committing on the focusout that the rebuild's removal fires would write the partial time.
      expect(execute).not.toHaveBeenCalled();
      expect(popover.isConnected).toBe(false);
    } finally {
      panel.destroy();
      el.remove();
    }
  });

  it('writes nothing when destroy removes a keyboard time draft', async () => {
    const { execute, panel, el, chip, popover, input } = await openTimeDraft();

    try {
      loseFocusOnRemoval(popover, input, chip);
      panel.destroy();
      await flushMicrotasks();

      // Committing on the focusout that the teardown's removal fires would write the partial time.
      expect(execute).not.toHaveBeenCalled();
    } finally {
      el.remove();
    }
  });

  it('keeps a keyboard time draft open when the window loses focus', async () => {
    const { execute, panel, el, popover, input } = await openTimeDraft();

    try {
      // A window switch fires focusout without a related target and keeps the field active.
      input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
      expect(activeDocument.activeElement).toBe(input);
      await tick(250);

      // Treating every focusout without a related target as a departure would write the time.
      expect(execute).not.toHaveBeenCalled();
      expect(el.querySelector('.abyss-time-popover')).toBe(popover);
      expect(input.value).toBe('01:30');
    } finally {
      panel.destroy();
      el.remove();
    }
  });

  it('writes nothing when Escape follows an edited duration', async () => {
    const selected = task({
      title: 'Keyboard duration',
      planning: { time: '09:30', duration: 45 },
    });
    const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
      type: 'ok',
      changed: false,
      outcome: { type: 'task', task: selected },
    });
    const { panel, state, el } = await makePanel(
      {},
      { queries: queryApiForTasks(() => [selected]), execute },
    );
    activeDocument.body.append(el);
    state.set('taskStack', [selected]);
    const chip = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-inspector-duration'));

    try {
      chip.focus();
      click(chip);
      await tick();
      const popover = expectDefined(el.querySelector<HTMLElement>('.abyss-time-popover'));
      const duration = expectDefined(
        popover.querySelector<HTMLInputElement>('.abyss-duration-input'),
      );
      duration.focus();
      duration.value = 'x';
      // Chromium fires change for an edited text field when it loses focus.
      duration.addEventListener('blur', () => {
        duration.dispatchEvent(new Event('change', { bubbles: true }));
      });
      loseFocusOnRemoval(popover, duration, chip);

      duration.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      await flushMicrotasks();

      // A duration field still listening after the close would clear the duration.
      expect(execute).not.toHaveBeenCalled();
      expect(el.querySelector('.abyss-time-popover')).toBeNull();
    } finally {
      panel.destroy();
      el.remove();
    }
  });

  it('clears the time on Enter after every segment is cleared', async () => {
    const { selected, execute, panel, el, input } = await openTimeDraft('Backspace', '');

    try {
      expect(execute).not.toHaveBeenCalled();
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
      await flushMicrotasks();

      // Refusing an empty value, as the date commit does, would never write the cleared time.
      expect(execute).toHaveBeenCalledOnce();
      expect(execute).toHaveBeenCalledWith({
        type: 'patch',
        target: { type: 'task', ref: selected.ref },
        patch: { time: { type: 'clear' } },
      });
    } finally {
      panel.destroy();
      el.remove();
    }
  });

  it('exposes truthful popup roles and expanded state on every RightPanel overlay trigger', async () => {
    const { panel, state, el, app } = await makePanel();
    activeDocument.body.append(el);
    Object.defineProperty(app.metadataCache, 'getTags', {
      configurable: true,
      value: () => ({ '#alpha': 1 }),
    });
    state.set('taskStack', [task({ title: 'Overlay roles' })]);

    const inlineTagTrigger = expectDefined(
      Array.from(el.querySelectorAll<HTMLButtonElement>('.abyss-chip-add')).find(
        (candidate) => candidate.textContent === '+ tag',
      ),
    );
    const cases = [
      [
        expectDefined(el.querySelector<HTMLButtonElement>('[aria-label="More actions"]')),
        '.abyss-task-context-menu',
        'menu',
      ],
      [
        expectDefined(el.querySelector<HTMLButtonElement>('.abyss-chip-time')),
        '.abyss-time-popover',
        'dialog',
      ],
      [inlineTagTrigger, '.abyss-tag-dropdown', 'listbox'],
      [
        expectDefined(el.querySelector<HTMLButtonElement>('.abyss-priority-chip')),
        '.abyss-priority-popover',
        'listbox',
      ],
    ] as const;

    try {
      for (const [trigger, popupSelector, popupRole] of cases) {
        expect(trigger.getAttribute('aria-haspopup')).toBe(popupRole);
        expect(trigger.getAttribute('aria-expanded')).toBe('false');

        click(trigger);
        const popup = expectDefined(el.querySelector<HTMLElement>(popupSelector));
        expect(popup.getAttribute('role')).toBe(popupRole);
        expect(trigger.getAttribute('aria-expanded')).toBe('true');

        click(trigger);
        expect(el.querySelector(popupSelector)).toBeNull();
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
      }
    } finally {
      panel.destroy();
      el.remove();
    }
  });

  it('owns inline-tag Escape/outside/toggle/rerender/destroy cleanup in its mounted document', async () => {
    const { panel, state, el, app } = await makePanel();
    const frame = activeDocument.body.createEl('iframe');
    const ownerDocument = expectDefined(frame.contentDocument);
    ownerDocument.body.append(ownerDocument.adoptNode(el));
    const outside = appendElement(ownerDocument, 'button');
    outside.textContent = 'Outside';
    Object.defineProperty(app.metadataCache, 'getTags', {
      configurable: true,
      value: () => ({ '#alpha': 1, '#beta': 1 }),
    });
    const escapedToDocument = vi.fn();
    ownerDocument.addEventListener('keydown', escapedToDocument);
    state.set('taskStack', [task({ title: 'Tag lifecycle' })]);

    const trigger = (): HTMLButtonElement =>
      expectDefined(
        Array.from(el.querySelectorAll<HTMLButtonElement>('.abyss-chip-add')).find(
          (candidate) => candidate.textContent === '+ tag',
        ),
      );

    try {
      const escapeTrigger = trigger();
      escapeTrigger.focus();
      click(escapeTrigger);
      const input = expectDefined(el.querySelector<HTMLInputElement>('.abyss-tag-input'));
      expect(ownerDocument.activeElement).toBe(input);
      const escape = new (expectDefined(ownerDocument.defaultView).KeyboardEvent)('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      input.dispatchEvent(escape);
      expect(escape.defaultPrevented).toBe(true);
      expect(escapedToDocument).not.toHaveBeenCalled();
      expect(el.querySelector('.abyss-tag-dropdown-wrap')).toBeNull();
      expect(escapeTrigger.getAttribute('aria-expanded')).toBe('false');
      expect(ownerDocument.activeElement).toBe(escapeTrigger);

      click(escapeTrigger);
      await tick();
      click(outside);
      expect(el.querySelector('.abyss-tag-dropdown-wrap')).toBeNull();
      expect(escapeTrigger.getAttribute('aria-expanded')).toBe('false');

      click(escapeTrigger);
      click(escapeTrigger);
      expect(el.querySelector('.abyss-tag-dropdown-wrap')).toBeNull();
      expect(escapeTrigger.getAttribute('aria-expanded')).toBe('false');
      expect(escapeTrigger.classList.contains('abyss-chip-add--hidden')).toBe(false);

      click(escapeTrigger);
      const rerenderedSurface = expectDefined(
        el.querySelector<HTMLElement>('.abyss-tag-dropdown-wrap'),
      );
      state.set('taskStack', [task({ title: 'Rerendered tag lifecycle' })]);
      expect(rerenderedSurface.isConnected).toBe(false);
      expect(escapeTrigger.getAttribute('aria-expanded')).toBe('false');

      const destroyTrigger = trigger();
      click(destroyTrigger);
      const destroyedSurface = expectDefined(
        el.querySelector<HTMLElement>('.abyss-tag-dropdown-wrap'),
      );
      panel.destroy();
      expect(destroyedSurface.isConnected).toBe(false);
      expect(destroyTrigger.getAttribute('aria-expanded')).toBe('false');
    } finally {
      ownerDocument.removeEventListener('keydown', escapedToDocument);
      panel.destroy();
      el.remove();
      frame.remove();
    }
  });

  it('previews tag additions immediately, restoring the input and count on rejection', async () => {
    const root = task({ title: 'Tags', tags: ['#existing'] });
    const held = deferred<TaskCommandResult>();
    const { panel, state, el } = await makePanel(
      {},
      { queries: queryApiForTasks(() => [root]), execute: () => held.promise },
    );
    activeDocument.body.append(el);
    state.set('taskStack', [root]);
    click(expectDefined(el.querySelector<HTMLElement>('[aria-label="Add tag"]')));
    const input = expectDefined(el.querySelector<HTMLInputElement>('.abyss-tag-input'));
    input.value = 'work home';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(el.querySelector('.abyss-inspector-tags .abyss-inspector-total')?.textContent).toBe('3');
    expect(
      el.querySelector('.abyss-inspector-tags .abyss-inspector-fields')?.textContent,
    ).toContain('#work');
    held.resolve({ type: 'io-error', cause: 'repository-error', contentState: 'unchanged' });
    await flushMicrotasks();
    expect(el.querySelectorAll('.abyss-chip-tag')).toHaveLength(1);
    expect(el.querySelector('.abyss-inspector-tags .abyss-inspector-total')?.textContent).toBe('1');
    expect(input.value).toBe('work home');
    panel.destroy();
    el.remove();
  });
  it('keeps the inline tag draft after a command failure and closes it after retry succeeds', async () => {
    const root = task({ title: 'Tag retry', tags: ['#existing'] });
    const execute = vi
      .fn<TaskApplicationApi['execute']>()
      .mockResolvedValueOnce({
        type: 'io-error',
        cause: 'test-failure',
        contentState: 'unchanged',
      })
      .mockResolvedValueOnce({
        type: 'ok',
        outcome: { type: 'task', task: root },
        changed: false,
      });
    const { panel, state, el } = await makePanel(
      {},
      { queries: queryApiForTasks(() => [root]), execute },
    );
    activeDocument.body.append(el);
    state.set('taskStack', [root]);
    click(
      expectDefined(
        Array.from(el.querySelectorAll<HTMLButtonElement>('.abyss-chip-add')).find(
          (candidate) => candidate.textContent === '+ tag',
        ),
      ),
    );
    const input = expectDefined(el.querySelector<HTMLInputElement>('.abyss-tag-input'));
    input.value = '##work #home work';

    try {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
      await flushMicrotasks();
      expect(execute).toHaveBeenCalledWith({
        type: 'patch',
        target: { type: 'task', ref: root.ref },
        patch: { tags: { add: ['#work', '#home'] } },
      });
      expect(input.isConnected).toBe(true);
      expect(input.value).toBe('##work #home work');

      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
      await flushMicrotasks();
      expect(execute).toHaveBeenCalledTimes(2);
      expect(el.querySelector('.abyss-tag-dropdown-wrap')).toBeNull();
    } finally {
      panel.destroy();
      el.remove();
    }
  });

  it('editing the duration input sends one validated duration patch', async () => {
    const app = await createAppWithFiles({ 'f.md': '- [ ] T ⏰ 15:00' });
    const state = new AppState();
    const ref: TaskRef = { filePath: 'f.md', line: 0, revision: 'r' };
    const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
      type: 'not-found',
      target: { type: 'task', ref },
    });
    const tasks: TaskApplicationApi = {
      queries: taskQueryApi(),
      execute,
    };
    const panel = new RightPanel({
      state,
      app,
      statusRegistry: testStatusRegistry(),
      settings: DEFAULT_SETTINGS,
      tasks,
    });
    mountedPanels.push(panel);
    const el = freshContainer();
    panel.mount(el);
    state.set('taskStack', [
      Object.assign(
        task({
          title: 'T',
          planning: { time: '15:00' },
          source: {
            filePath: 'f.md',
            line: 0,
            originalMarkdown: '- [ ] T ⏰ 15:00',
            originalBlock: '- [ ] T ⏰ 15:00',
          },
        }),
        { ref },
      ),
    ]);
    const chip = expectDefined(el.querySelector<HTMLElement>('.abyss-inspector-duration'));
    click(chip);
    const durationInput = expectDefined(
      el.querySelector<HTMLInputElement>('.abyss-duration-input'),
    );
    durationInput.value = '2h';
    durationInput.dispatchEvent(new Event('change', { bubbles: true }));
    await flushMicrotasks();
    expect(execute).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledWith({
      type: 'patch',
      target: { type: 'task', ref },
      patch: { duration: { type: 'set', value: 120 } },
    });
  });

  it('the duration input does not render for a SubTask (no duration field)', async () => {
    const { state, el } = await makePanel();
    const sub = subtask({
      title: 'sub',
      planning: { time: '09:00' },
      ref: { originalBlock: '  - [ ] sub ⏰ 09:00' },
    });
    const parent = task({ title: 'Parent', subtasks: [sub] });
    state.set('taskStack', [parent, expectDefined(parent.subtasks[0])]);
    const chip = expectDefined(el.querySelector<HTMLElement>('.abyss-chip-time'));
    click(chip);
    expect(el.querySelector('.abyss-time-popover')).not.toBeNull();
    expect(el.querySelector('.abyss-duration-input')).toBeNull();
  });

  it('priority chip click → priority popover appears with options', async () => {
    const { panel, state, el } = await makePanel();
    state.set('taskStack', [task({ title: 'P', priority: 'B' })]);
    const chip = expectDefined(el.querySelector<HTMLElement>('.abyss-priority-chip'));
    click(chip);
    const pop = el.querySelector('.abyss-priority-popover');
    expect(pop).not.toBeNull();
    expect(pop?.querySelectorAll('.abyss-priority-option').length).toBe(6);
    panel.destroy();
  });

  it('priority popover options use the shared menu option structure', async () => {
    const { panel, state, el } = await makePanel();
    state.set('taskStack', [task({ title: 'P', priority: 'F' })]);
    const chip = expectDefined(el.querySelector<HTMLElement>('.abyss-priority-chip'));
    click(chip);

    const active = el.querySelector<HTMLElement>('.abyss-priority-option.is-active');

    const children = Array.from(active?.children ?? []).map((el) => el.className);

    expect(children).toEqual([
      'abyss-priority-option-check',
      'abyss-priority-option-flag',
      'abyss-priority-option-label',
    ]);
    expect(active?.querySelector('.abyss-priority-option-flag')).not.toBeNull();
    expect(active?.querySelector('.abyss-priority-option-label')?.textContent).toBe('Lowest');
    expect(active?.querySelector('.abyss-priority-option-check')).not.toBeNull();
    panel.destroy();
  });

  it('moves focus into the selected priority option and owns Escape dismissal', async () => {
    const { panel, state, el } = await makePanel();
    const frame = activeDocument.body.createEl('iframe');
    const ownerDocument = expectDefined(frame.contentDocument);
    ownerDocument.body.append(ownerDocument.adoptNode(el));
    state.set('taskStack', [task({ title: 'Keyboard priority', priority: 'F' })]);
    const chip = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-priority-chip'));
    const escapedToDocument = vi.fn();
    ownerDocument.addEventListener('keydown', escapedToDocument);

    try {
      chip.focus();
      click(chip);
      const popover = expectDefined(el.querySelector<HTMLElement>('.abyss-priority-popover'));
      const selected = expectDefined(
        popover.querySelector<HTMLButtonElement>('.abyss-priority-option.is-active'),
      );

      expect(popover.contains(ownerDocument.activeElement)).toBe(true);
      expect(ownerDocument.activeElement).toBe(selected);

      const escape = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      selected.dispatchEvent(escape);

      expect(escape.defaultPrevented).toBe(true);
      expect(escapedToDocument).not.toHaveBeenCalled();
      expect(el.querySelector('.abyss-priority-popover')).toBeNull();
      expect(ownerDocument.activeElement).toBe(chip);

      click(chip);
      const highest = expectDefined(
        el.querySelector<HTMLButtonElement>('.abyss-priority-option[data-priority="A"]'),
      );
      click(highest);
      expect(el.querySelector('.abyss-priority-popover')).toBeNull();
      expect(ownerDocument.activeElement).toBe(chip);
    } finally {
      ownerDocument.removeEventListener('keydown', escapedToDocument);
      panel.destroy();
      el.remove();
      frame.remove();
    }
  });

  it('places the tag editor before focus can scroll to a temporary flex row', async () => {
    const { panel, state, el } = await makePanel();
    activeDocument.body.append(el);
    state.set('taskStack', [task({ title: 'Short inspector' })]);
    const trigger = expectDefined(el.querySelector<HTMLElement>('[aria-label="Add tag"]'));
    const atFocus: Array<{ top: string; anchored: boolean }> = [];
    const focus = methodOf(HTMLElement.prototype, 'focus');
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement) {
      if (this.matches('.abyss-tag-input')) {
        const surface = expectDefined(this.parentElement);
        atFocus.push({
          top: surface.style.getPropertyValue('--abyss-pop-top'),
          anchored: surface.matches('.abyss-tag-dropdown-anchored'),
        });
      }
      focus.call(this);
    });

    click(trigger);

    expect(atFocus).toHaveLength(1);
    expect(expectDefined(atFocus[0]).anchored).toBe(true);
    expect(Number.isFinite(Number.parseFloat(expectDefined(atFocus[0]).top))).toBe(true);
    expect(activeDocument.activeElement).toBe(el.querySelector('.abyss-tag-input'));
    panel.destroy();
    el.remove();
  });

  it('keeps the active tag and suggestions visible as the keyboard changes the viewport', async () => {
    const viewport = Object.assign(new EventTarget(), {
      offsetLeft: 0,
      offsetTop: 0,
      width: 400,
      height: 900,
    });
    vi.stubGlobal('visualViewport', viewport);
    const { panel, state, el } = await makePanel();
    activeDocument.body.append(el);
    try {
      state.set('taskStack', [task({ title: 'Tag near keyboard' })]);
      const trigger = expectDefined(el.querySelector<HTMLElement>('[aria-label="Add tag"]'));
      const meta = expectDefined(trigger.closest('.abyss-inspector-meta'));
      let bottom = 860;
      vi.spyOn(el, 'getBoundingClientRect').mockImplementation(() =>
        rect(50, 100, 320, bottom - 100),
      );
      vi.spyOn(meta, 'getBoundingClientRect').mockImplementation(() =>
        rect(50, 150, 320, bottom - 150),
      );
      vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(rect(200, 580, 50, 44));
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(44);
      click(trigger);
      const wrap = expectDefined(el.querySelector<HTMLElement>('.abyss-tag-dropdown-wrap'));
      const list = expectDefined(wrap.querySelector<HTMLElement>('.abyss-tag-dropdown'));
      const input = expectDefined(wrap.querySelector<HTMLInputElement>('.abyss-tag-input'));
      const top = (): number =>
        100 + Number.parseFloat(wrap.style.getPropertyValue('--abyss-pop-top'));
      input.value = 'draft';
      expect(top()).toBe(580);
      // Some Android WebViews publish keyboard events without resizing the window.
      viewport.height = 480;
      const owner = expectDefined(el.ownerDocument.defaultView);
      owner.dispatchEvent(new Event('keyboardDidShow'));
      expect(top()).toBe(428);
      viewport.offsetLeft = 85;
      viewport.width = 145;
      viewport.height = 410;
      viewport.dispatchEvent(new Event('resize'));
      expect(wrap.style.getPropertyValue('--abyss-pop-left')).toBe('43px');
      for (const surface of [wrap, list])
        expect(surface.style.getPropertyValue('--abyss-pop-width')).toBe('129px');
      expect(top()).toBe(358);
      expect(wrap.dataset['side']).toBe('above');
      expect(
        Number.parseFloat(list.style.getPropertyValue('--abyss-pop-height')),
      ).toBeLessThanOrEqual(208);
      expect(activeDocument.activeElement).toBe(input);
      expect(input.value).toBe('draft');
      viewport.height = 900;
      viewport.offsetLeft = 0;
      viewport.width = 400;
      bottom = 360;
      expectDefined(el.ownerDocument.defaultView).dispatchEvent(new Event('resize'));
      expect(top()).toBe(308);
      bottom = 860;
      viewport.dispatchEvent(new Event('scroll'));
      expect(top()).toBe(580);
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(el.querySelector('.abyss-tag-input')).toBeNull();
      viewport.height = 300;
      viewport.dispatchEvent(new Event('resize'));
      owner.dispatchEvent(new Event('keyboardDidShow'));
      expect(top()).toBe(580);
    } finally {
      panel.destroy();
      el.remove();
      vi.unstubAllGlobals();
    }
  });

  it.each(['ltr', 'rtl'] as const)(
    'expands the tag editor away from preceding chips in %s layout',
    async (direction) => {
      const { panel, state, el } = await makePanel();
      activeDocument.body.append(el);
      el.style.direction = direction;
      state.set('taskStack', [task({ title: 'Directional tags' })]);
      const trigger = expectDefined(el.querySelector<HTMLElement>('[aria-label="Add tag"]'));
      Object.defineProperties(el, {
        getBoundingClientRect: { configurable: true, value: () => rect(100, 50, 300, 720) },
        clientLeft: { configurable: true, value: 0 },
        clientWidth: { configurable: true, value: 300 },
        clientHeight: { configurable: true, value: 720 },
      });
      Object.defineProperty(trigger, 'getBoundingClientRect', {
        configurable: true,
        value: () => rect(200, 80, 50, 24),
      });
      vi.spyOn(
        expectDefined(trigger.closest('.abyss-inspector-meta')),
        'getBoundingClientRect',
      ).mockReturnValue(rect(100, 50, 300, 720));

      click(trigger);

      const wrap = expectDefined(el.querySelector<HTMLElement>('.abyss-tag-dropdown-wrap'));
      const width = Number.parseFloat(wrap.style.getPropertyValue('--abyss-pop-width'));
      const left = 100 + Number.parseFloat(wrap.style.getPropertyValue('--abyss-pop-left'));
      expect(width).toBe(160);
      expect(left).toBe(direction === 'rtl' ? 108 : 200);
      panel.destroy();
      el.remove();
    },
  );

  it('keeps tag suggestions inside the inspector scrollport when a scrollbar takes space', async () => {
    const { panel, state, el, app } = await makePanel();
    Object.defineProperty(app.metadataCache, 'getTags', {
      configurable: true,
      value: () => ({ '#alpha': 1 }),
    });
    state.set('taskStack', [task({ title: 'Narrow tags' })]);
    const trigger = expectDefined(
      Array.from(el.querySelectorAll<HTMLButtonElement>('.abyss-chip-add')).find(
        (candidate) => candidate.textContent === '+ tag',
      ),
    );
    Object.defineProperties(el, {
      getBoundingClientRect: { configurable: true, value: () => rect(100, 50, 272, 720) },
      clientLeft: { configurable: true, value: 1 },
      clientWidth: { configurable: true, value: 256 },
      clientHeight: { configurable: true, value: 720 },
    });
    Object.defineProperty(trigger, 'getBoundingClientRect', {
      configurable: true,
      value: () => rect(300, 80, 50, 24),
    });
    vi.spyOn(
      expectDefined(trigger.closest('.abyss-inspector-meta')),
      'getBoundingClientRect',
    ).mockReturnValue(rect(100, 50, 272, 720));
    // The suggestion list itself also has a classic vertical scrollbar.
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(160);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(143);
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(150);

    click(trigger);

    const wrap = expectDefined(el.querySelector<HTMLElement>('.abyss-tag-dropdown-wrap'));
    const dropdown = expectDefined(wrap.querySelector<HTMLElement>('.abyss-tag-dropdown'));
    const viewportLeft =
      100 +
      el.clientLeft +
      Number.parseFloat(wrap.style.getPropertyValue('--abyss-pop-left')) +
      Number.parseFloat(dropdown.style.getPropertyValue('--abyss-pop-left'));
    const width = Number.parseFloat(dropdown.style.getPropertyValue('--abyss-pop-width'));
    expect(width).toBeGreaterThanOrEqual(167);
    expect(viewportLeft).toBeGreaterThanOrEqual(100 + el.clientLeft + 8);
    expect(viewportLeft + width).toBeLessThanOrEqual(100 + el.clientLeft + el.clientWidth - 8);
    panel.destroy();
  });

  it('keeps a priority popover inside the inspector scrollport rather than its outer border', async () => {
    const { panel, state, el } = await makePanel();
    state.set('taskStack', [task({ title: 'Narrow priority', priority: 'B' })]);
    const chip = expectDefined(el.querySelector<HTMLElement>('.abyss-priority-chip'));
    Object.defineProperties(el, {
      getBoundingClientRect: { configurable: true, value: () => rect(100, 50, 272, 240) },
      clientLeft: { configurable: true, value: 1 },
      clientWidth: { configurable: true, value: 256 },
      clientHeight: { configurable: true, value: 240 },
    });
    Object.defineProperty(chip, 'getBoundingClientRect', {
      configurable: true,
      value: () => rect(330, 80, 20, 20),
    });
    const real = methodOf(HTMLElement.prototype, 'getBoundingClientRect');
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.matches('.abyss-priority-popover') ? rect(0, 0, 120, 80) : real.call(this);
    });

    click(chip);

    const popover = expectDefined(el.querySelector<HTMLElement>('.abyss-priority-popover'));
    const viewportLeft =
      100 + el.clientLeft + Number.parseFloat(popover.style.getPropertyValue('--abyss-pop-left'));
    expect(viewportLeft + 120).toBeLessThanOrEqual(100 + el.clientLeft + el.clientWidth - 8);
    panel.destroy();
  });

  it('converts viewport placement to a bordered and scrolled panel padding box', async () => {
    const { panel, state, el } = await makePanel();
    state.set('taskStack', [task({ title: 'P', priority: 'B' })]);
    const chip = expectDefined(el.querySelector<HTMLElement>('.abyss-priority-chip'));
    Object.defineProperty(el, 'getBoundingClientRect', {
      configurable: true,
      value: () => rect(100, 50, 300, 240),
    });
    Object.defineProperties(el, {
      clientLeft: { configurable: true, value: 3 },
      clientTop: { configurable: true, value: 5 },
      scrollLeft: { configurable: true, value: 11 },
      scrollTop: { configurable: true, value: 13 },
    });
    Object.defineProperty(chip, 'getBoundingClientRect', {
      configurable: true,
      value: () => rect(370, 80, 20, 20),
    });
    const real = methodOf(HTMLElement.prototype, 'getBoundingClientRect');
    const measure = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains('abyss-priority-popover')) return rect(0, 0, 120, 80);
        return real.call(this);
      });

    click(chip);

    const popover = expectDefined(el.querySelector<HTMLElement>('.abyss-priority-popover'));
    expect(popover.parentElement).toBe(el);
    expect(popover.style.getPropertyValue('--abyss-pop-left')).toBe('180px');
    expect(popover.style.getPropertyValue('--abyss-pop-top')).toBe('62px');
    panel.destroy();
    measure.mockRestore();
  });

  it.each([
    ['date', '.abyss-chip-due', '.abyss-date-popover', 180],
    ['time and duration', '.abyss-chip-time', '.abyss-time-popover', 180],
    ['priority', '.abyss-priority-chip', '.abyss-priority-popover', 180],
    ['task actions', '[aria-label="More actions"]', '.abyss-task-context-menu', 88],
  ] as const)(
    'anchors every floating task surface to its actual containing block: %s',
    async (_surface, triggerSelector, popoverSelector, expectedLeft) => {
      const { panel, state, el } = await makePanel();
      const containingBlock = appendElement(el.ownerDocument, 'div');
      containingBlock.append(el);
      state.set('taskStack', [
        task({
          title: 'Anchored',
          priority: 'B',
          planning: { due: '2026-07-14', time: '09:15', duration: 45 },
        }),
      ]);
      Object.defineProperties(el, {
        clientLeft: { configurable: true, value: 3 },
        clientTop: { configurable: true, value: 5 },
        scrollLeft: { configurable: true, value: 11 },
        scrollTop: { configurable: true, value: 13 },
      });
      Object.defineProperty(el, 'getBoundingClientRect', {
        configurable: true,
        value: () => rect(100, 50, 300, 240),
      });
      Object.defineProperties(containingBlock, {
        clientLeft: { configurable: true, value: 7 },
        clientTop: { configurable: true, value: 4 },
        scrollLeft: { configurable: true, value: 17 },
        scrollTop: { configurable: true, value: 19 },
      });
      Object.defineProperty(containingBlock, 'getBoundingClientRect', {
        configurable: true,
        value: () => rect(30, 20, 500, 400),
      });
      const trigger = expectDefined(el.querySelector<HTMLElement>(triggerSelector));
      Object.defineProperty(trigger, 'getBoundingClientRect', {
        configurable: true,
        value: () => rect(200, 100, 20, 20),
      });
      const realRect = methodOf(HTMLElement.prototype, 'getBoundingClientRect');
      const measure = vi
        .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
        .mockImplementation(function (this: HTMLElement) {
          if (this.matches(popoverSelector)) return rect(0, 0, 120, 80);
          return realRect.call(this);
        });
      const offsetParent = vi
        .spyOn(HTMLElement.prototype, 'offsetParent', 'get')
        .mockImplementation(function (this: HTMLElement) {
          if (this.matches('.abyss-popover-anchored')) return containingBlock;
          return null;
        });

      try {
        click(trigger);

        const popover = expectDefined(el.querySelector<HTMLElement>(popoverSelector));
        expect(popover.offsetParent).toBe(containingBlock);
        expect(popover.offsetParent).not.toBe(el);
        expect(popover.style.getPropertyValue('--abyss-pop-left')).toBe(`${expectedLeft}px`);
        expect(popover.style.getPropertyValue('--abyss-pop-top')).toBe('119px');

        // `--abyss-popover-anchor-gap: 0.25rem` resolves to the configured 4px gap.
        const viewportTop =
          Number.parseFloat(popover.style.getPropertyValue('--abyss-pop-top')) + 20 + 4 - 19;
        expect(viewportTop - 120).toBe(4);
      } finally {
        offsetParent.mockRestore();
        measure.mockRestore();
        panel.destroy();
        containingBlock.remove();
      }
    },
  );

  it('places the repeat popover again inside the inspector on the frame after its width grows', async () => {
    const observers: Array<{ place: () => void; targets: Element[]; disconnect: () => void }> = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        readonly record;
        constructor(callback: () => void) {
          this.record = { place: callback, targets: [] as Element[], disconnect: vi.fn() };
          observers.push(this.record);
        }
        observe(target: Element) {
          this.record.targets.push(target);
        }
        disconnect() {
          this.record.disconnect();
        }
      },
    );
    const { panel, state, el } = await makePanel();
    const ownerWindow = expectDefined(el.ownerDocument.defaultView);
    const frames = new Map<number, FrameRequestCallback>();
    let lastFrame = 0;
    vi.spyOn(ownerWindow, 'requestAnimationFrame').mockImplementation((callback) => {
      lastFrame += 1;
      frames.set(lastFrame, callback);
      return lastFrame;
    });
    vi.spyOn(ownerWindow, 'cancelAnimationFrame').mockImplementation((handle) => {
      frames.delete(handle);
    });
    try {
      state.set('taskStack', [task({ title: 'Repeat me', planning: { due: '2026-08-09' } })]);
      const chip = expectDefined(el.querySelector<HTMLElement>('.abyss-repeat-chip'));
      Object.defineProperty(el, 'getBoundingClientRect', {
        configurable: true,
        value: () => rect(100, 50, 300, 400),
      });
      Object.defineProperty(chip, 'getBoundingClientRect', {
        configurable: true,
        value: () => rect(300, 80, 20, 20),
      });
      let width = 90;
      let measured = 0;
      const real = methodOf(HTMLElement.prototype, 'getBoundingClientRect');
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: HTMLElement,
      ) {
        if (!this.classList.contains('abyss-recurrence-popover')) return real.call(this);
        measured += 1;
        return rect(0, 0, width, 120);
      });

      click(chip);
      const popover = expectDefined(el.querySelector<HTMLElement>('.abyss-recurrence-popover'));
      const left = (): string => popover.style.getPropertyValue('--abyss-pop-left');
      // Measured at its first size, the popover fits where the repeat chip starts.
      expect(left()).toBe('200px');
      const watching = observers.filter(({ targets }) => targets.includes(popover));
      expect(watching).toHaveLength(1);
      const observer = expectDefined(watching[0]);
      expect(observer.targets).toEqual(expect.arrayContaining([popover, chip, el]));
      // Placed, the popover widens. Its observer places nothing inside the callback, where a
      // placement would resize what it observes again, and asks for one frame however often
      // it is told.
      width = 150;
      const placed = measured;
      observer.place();
      observer.place();
      expect(left()).toBe('200px');
      expect(measured).toBe(placed);
      expect(frames.size).toBe(1);
      // The frame places it once: its right edge keeps the inspector's edge gap,
      // 100 + 142 + 150 = 400 - 8.
      const due = [...frames.values()];
      frames.clear();
      for (const callback of due) callback(0);
      expect(left()).toBe('142px');
      expect(measured).toBe(placed + 1);
      // Closing the popover cancels a frame still pending and ends the observation.
      observer.place();
      expect(frames.size).toBe(1);
      expectDefined(el.querySelector<HTMLElement>('.abyss-recurrence-editor')).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      expect(el.querySelector('.abyss-recurrence-popover')).toBeNull();
      expect(frames.size).toBe(0);
      expect(observer.disconnect).toHaveBeenCalledTimes(1);
    } finally {
      panel.destroy();
      vi.unstubAllGlobals();
    }
  });

  it('removes anchored-surface resize and scroll listeners when the panel is destroyed', async () => {
    const { panel, state, el } = await makePanel();
    state.set('taskStack', [task({ title: 'P', priority: 'B' })]);
    const ownerDocument = el.ownerDocument;
    const ownerWindow = expectDefined(ownerDocument.defaultView);
    const removeWindowListener = vi.spyOn(ownerWindow, 'removeEventListener');
    const removeDocumentListener = vi.spyOn(ownerDocument, 'removeEventListener');

    click(expectDefined(el.querySelector<HTMLElement>('.abyss-priority-chip')));
    panel.destroy();

    expect(removeWindowListener).toHaveBeenCalledWith('resize', expect.any(Function));
    expect(removeDocumentListener).toHaveBeenCalledWith('scroll', expect.any(Function), true);
  });

  it('cancels deferred priority dismissal when another owned surface replaces it', async () => {
    const { state, el } = await makePanel();
    state.set('taskStack', [task({ title: 'P', priority: 'B' })]);
    vi.useFakeTimers();
    const addListener = vi.spyOn(el.ownerDocument, 'addEventListener');

    click(expectDefined(el.querySelector<HTMLElement>('.abyss-priority-chip')));
    click(expectDefined(el.querySelector<HTMLElement>('.abyss-chip-time')));
    vi.runOnlyPendingTimers();

    const installedDismissals = addListener.mock.calls.filter(
      ([type, , options]) => type === 'click' && options === true,
    );
    expect(installedDismissals).toHaveLength(1);
    expect(el.querySelector('.abyss-priority-popover')).toBeNull();
    expect(el.querySelector('.abyss-time-popover')).not.toBeNull();
  });

  it('does not install priority dismissal after destroy before the timer', async () => {
    const { panel, state, el } = await makePanel();
    state.set('taskStack', [task({ title: 'P', priority: 'B' })]);
    vi.useFakeTimers();
    const addListener = vi.spyOn(el.ownerDocument, 'addEventListener');

    click(expectDefined(el.querySelector<HTMLElement>('.abyss-priority-chip')));
    panel.destroy();
    vi.runOnlyPendingTimers();

    expect(
      addListener.mock.calls.some(([type, , options]) => type === 'click' && options === true),
    ).toBe(false);
  });

  it('removes an installed priority dismissal listener when render replaces the surface', async () => {
    const { state, el } = await makePanel();
    state.set('taskStack', [task({ title: 'P', priority: 'B' })]);
    vi.useFakeTimers();
    const addListener = vi.spyOn(el.ownerDocument, 'addEventListener');
    const removeListener = vi.spyOn(el.ownerDocument, 'removeEventListener');

    click(expectDefined(el.querySelector<HTMLElement>('.abyss-priority-chip')));
    vi.runOnlyPendingTimers();
    const dismissalListener = addListener.mock.calls.find(
      ([type, , options]) => type === 'click' && options === true,
    )?.[1];
    state.set('taskStack', [task({ title: 'Replacement', priority: 'C' })]);

    expect(dismissalListener).toBeDefined();
    expect(removeListener).toHaveBeenCalledWith('click', dismissalListener, true);
  });

  it('outside click dismisses the priority popover', async () => {
    const { panel, state, el } = await makePanel();
    activeDocument.body.append(el);
    state.set('taskStack', [task({ title: 'P', priority: 'B' })]);
    const chip = expectDefined(el.querySelector<HTMLElement>('.abyss-priority-chip'));
    click(chip);
    expect(el.querySelector('.abyss-priority-popover')).not.toBeNull();
    // The outside-click listener is registered via setTimeout(0); wait for it.
    await tick(5);
    // Click on an unrelated element (the title view) — bubbles to el → once:click removes pop.
    const title = expectDefined(el.querySelector<HTMLElement>('.abyss-right-title-view'));
    click(title);
    expect(el.querySelector('.abyss-priority-popover')).toBeNull();
    panel.destroy();
    el.remove();
  });

  it('returns focus to the rebuilt priority chip after an unchanged priority result', async () => {
    const selected = task({ title: 'Unchanged priority', priority: 'B' });
    const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
      type: 'ok',
      changed: false,
      outcome: { type: 'task', task: selected },
    });
    const { panel, state, el } = await makePanel(
      {},
      { queries: queryApiForTasks(() => [selected]), execute },
    );
    activeDocument.body.append(el);
    state.set('taskStack', [selected]);
    const chip = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-priority-chip'));

    try {
      chip.focus();
      click(chip);
      const option = expectDefined(
        el.querySelector<HTMLButtonElement>('.abyss-priority-option[data-priority="B"]'),
      );
      option.focus();
      click(option);
      await flushMicrotasks();

      const rebuilt = expectDefined(el.querySelector<HTMLButtonElement>('.abyss-priority-chip'));
      expect(execute).toHaveBeenCalledOnce();
      expect(rebuilt).not.toBe(chip);
      expect(activeDocument.activeElement).toBe(rebuilt);
    } finally {
      panel.destroy();
      el.remove();
    }
  });
});

describe('RightPanel Start/Plan badges (round-pill, unified with due/time/priority)', () => {
  it('offers Start and Plan once each without an extra date menu', async () => {
    const { state, el } = await makePanel();
    state.set('taskStack', [task({ title: 'Dated', planning: { due: '2026-06-25' } })]);
    expect(el.querySelector('.abyss-chip-start.abyss-chip-empty')).not.toBeNull();
    expect(el.querySelector('.abyss-chip-scheduled.abyss-chip-empty')).not.toBeNull();
    expect(el.querySelector('.abyss-planning-section')).toBeNull();
    expect(el.querySelector('.abyss-chip-add-date')).toBeNull();
    expect(
      el.querySelector(
        '.abyss-inspector-tags .abyss-inspector-fields > .abyss-chip-add:last-child',
      ),
    ).not.toBeNull();
  });

  it('a task with scheduled set shows a value-bearing (non-empty) scheduled badge in the top row', async () => {
    const { state, el } = await makePanel();
    state.set('taskStack', [
      task({
        title: 'Sched',
        planning: { scheduled: '2026-07-05' },
      }),
    ]);
    const chip = el.querySelector('.abyss-chip-scheduled');
    expect(chip?.textContent).toContain('5 Jul');
    expect(chip?.classList.contains('abyss-chip-empty')).toBe(false);
  });

  it('a task with start set shows a value-bearing (non-empty) start badge in the top row', async () => {
    const { state, el } = await makePanel();
    state.set('taskStack', [
      task({
        title: 'Started',
        planning: { start: '2026-07-05' },
      }),
    ]);
    const chip = el.querySelector('.abyss-chip-start');
    expect(chip?.textContent).toContain('5 Jul');
    expect(chip?.classList.contains('abyss-chip-empty')).toBe(false);
  });

  it('the "+" control does not render once both Start and Plan are set', async () => {
    const { state, el } = await makePanel();
    state.set('taskStack', [
      task({
        title: 'Both',
        planning: { start: '2026-07-01', scheduled: '2026-07-05' },
      }),
    ]);
    expect(el.querySelector('.abyss-chip-add-date')).toBeNull();
  });

  it.each(['start', 'scheduled'])('opens %s directly from its empty field', async (field) => {
    const { state, el } = await makePanel();
    state.set('taskStack', [task({ title: 'Blank' })]);
    click(expectDefined(el.querySelector<HTMLElement>(`.abyss-chip-${field}`)));
    expect(el.querySelector('.abyss-date-popover .abyss-date-input')).not.toBeNull();
  });

  it('setting a Start date delegates a typed planning command', async () => {
    const ref: TaskRef = { filePath: 'f.md', line: 0, revision: 'revision' };
    const execute = vi.fn<TaskApplicationApi['execute']>().mockResolvedValue({
      type: 'not-found',
      target: { type: 'task', ref },
    });
    const tasks: TaskApplicationApi = {
      queries: taskQueryApi(),
      execute,
    };
    const { state, app, el } = await makePanel({ 'f.md': '- [ ] Dated 📅 2026-06-25\n' }, tasks);
    state.set('taskStack', [
      Object.assign(
        task({
          title: 'Dated',
          planning: { due: '2026-06-25' },
          source: {
            filePath: 'f.md',
            line: 0,
            originalMarkdown: '- [ ] Dated 📅 2026-06-25',
            originalBlock: '- [ ] Dated 📅 2026-06-25',
          },
        }),
        { ref },
      ),
    ]);
    click(expectDefined(el.querySelector<HTMLElement>('.abyss-chip-start')));
    const input = expectDefined(
      el.querySelector<HTMLInputElement>('.abyss-date-popover .abyss-date-input'),
    );
    input.value = '2026-07-01';
    input.dispatchEvent(new Event('change'));
    await flushMicrotasks();
    expect(execute).toHaveBeenCalledWith({
      type: 'patch',
      target: { type: 'task', ref },
      patch: { start: { type: 'set', value: '2026-07-01' } },
    });
    expect(await readMd(app, 'f.md')).toBe('- [ ] Dated 📅 2026-06-25\n');
  });

  it('offers Start and Plan fields directly for a subtask', async () => {
    const { state, el } = await makePanel();
    const sub = subtask({
      title: 'sub-thing',
      planning: { due: '2026-07-10' }, // a real sub-item can carry its own 📅 date
      ref: { originalBlock: '  - [ ] sub-thing 📅 2026-07-10' },
    });
    // Drill into the sub-task directly, the same way clicking its label would.
    const parent = task({ title: 'Parent', subtasks: [sub] });
    state.set('taskStack', [parent, expectDefined(parent.subtasks[0])]);
    expect(el.querySelector('.abyss-planning-section')).toBeNull();
    expect(el.querySelector('.abyss-chip-start.abyss-chip-empty')).not.toBeNull();
    expect(el.querySelector('.abyss-chip-scheduled.abyss-chip-empty')).not.toBeNull();
    expect(el.querySelector('.abyss-chip-add-date')).toBeNull();
  });

  it('shows a time independently of its optional duration', async () => {
    const emptyPanel = await makePanel();
    emptyPanel.state.set('taskStack', [task({ title: 'Empty time' })]);
    const empty = expectDefined(emptyPanel.el.querySelector<HTMLButtonElement>('.abyss-chip-time'));
    expect(empty.textContent).toBe('Set time');
    expect(empty.hasAttribute('aria-label')).toBe(false);

    const withBothPanel = await makePanel();
    withBothPanel.state.set('taskStack', [
      task({ title: 'TD', planning: { time: '15:00', duration: 90 } }),
    ]);
    const withBoth = expectDefined(
      withBothPanel.el.querySelector<HTMLButtonElement>('.abyss-chip-time'),
    );
    expect(withBoth.textContent).toBe('15:00');
    expect(withBothPanel.el.querySelector('.abyss-inspector-duration')?.textContent).toBe('1h30m');
    expect(withBoth.hasAttribute('aria-label')).toBe(false);

    const timeOnlyPanel = await makePanel();
    timeOnlyPanel.state.set('taskStack', [task({ title: 'T', planning: { time: '15:00' } })]);
    const timeOnly = expectDefined(
      timeOnlyPanel.el.querySelector<HTMLButtonElement>('.abyss-chip-time'),
    );
    expect(timeOnly.textContent).toBe('15:00');
    expect(timeOnly.hasAttribute('aria-label')).toBe(false);
  });
});

describe('case-compatible selected child input', () => {
  it('keeps authored Work spelling, proven child successor and focus after typed work/new', async () => {
    const source = '- [ ] Parent #parent\n  - [ ] Child #Work\n  - [ ] Sibling #sibling\n';
    const { state, app, el, index } = await makePanel({ 'case.md': source });
    activeDocument.body.append(el);
    const root = expectDefined(index.list()[0]),
      child = expectDefined(root.subtasks[0]);
    state.set('taskStack', [root, child]);
    click(
      expectDefined(
        Array.from(el.querySelectorAll<HTMLButtonElement>('.abyss-chip-add')).find(
          (e) => e.textContent === '+ tag',
        ),
      ),
    );
    const input = expectDefined(el.querySelector<HTMLInputElement>('.abyss-tag-input'));
    expect(document.activeElement).toBe(input);
    input.value = '#work #new';
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    await flushMicrotasks();
    await tick();
    expect(await app.vault.read(app.vault.getAbstractFileByPath('case.md') as never)).toBe(
      '- [ ] Parent #parent\n  - [ ] Child #Work #new\n  - [ ] Sibling #sibling\n',
    );
    const stack = state.get('taskStack');
    expect(stack).toHaveLength(2);
    expect(stack[1]?.title).toBe('Child');
    expect(stack[1]?.tags).toEqual(['#Work', '#new']);
    expect(stack[0]?.subtasks[1]?.tags).toEqual(['#sibling']);
    expect(el.querySelector('.abyss-tag-input')).toBeNull();
    expect((document.activeElement as HTMLElement).textContent).toBe('+ tag');
    el.remove();
  });
});

it('renders formatting-only description and comment through the shared Markdown path', async () => {
  vi.spyOn(MarkdownRenderer, 'render').mockImplementation(async (_app, source, holder) => {
    if (source === '**description**') holder.createEl('strong').appendText('description');
    else if (source === '`comment`') holder.createEl('code').appendText('comment');
    else holder.setText(source);
  });
  const { state, el, index } = await makePanel({
    'tasks.md': '- [ ] Current\n  - > **description**\n  - 2026-10-04: `comment`',
  });
  document.body.append(el);
  state.set('taskStack', [expectDefined(index.list()[0])]);
  await flushMicrotasks();
  expect(el.querySelector('.abyss-right-desc-view strong')?.textContent).toBe('description');
  const description = expectDefined(el.querySelector('.abyss-right-desc.abyss-right-desc-view'));
  expect(description.querySelector('.abyss-task-desc')).toBeNull();
  expect(description.querySelector(':scope > .abyss-md')).not.toBeNull();
  expect(el.querySelector('.abyss-comment-text code')?.textContent).toBe('comment');
});

it('offers exact list navigation only with a capability and retains accepted action beyond menu dismissal', async () => {
  const accepted = vi.fn<
    NonNullable<ConstructorParameters<typeof RightPanel>[0]['onShowInTaskList']>
  >(async () => {});
  const h = await makePanel({}, undefined, undefined, undefined, undefined, undefined, accepted);
  document.body.append(h.el);
  const root = task();
  h.state.set('taskStack', [root]);
  click(expectDefined(h.el.querySelector<HTMLElement>('[aria-label="More actions"]')));
  const action = expectDefined(
    [...h.el.querySelectorAll<HTMLElement>('.abyss-context-item')].find(
      (el) => el.textContent === 'Show in task list',
    ),
  );
  click(action);
  expect(h.el.querySelector('.abyss-task-context-menu')).toBeNull();
  expect(accepted.mock.calls[0]?.[0]).toEqual({ type: 'task', ref: root.ref });
  const request = expectDefined(accepted.mock.calls[0]?.[1]);
  expect(request.isCurrent()).toBe(true);
  h.state.set('taskStack', [task({ title: 'later', source: { filePath: 'later.md', line: 0 } })]);
  expect(request.isCurrent()).toBe(false);
  h.el.remove();
});

it('uses normal rendered description whitespace with compact semantic blocks', async () => {
  const css = await stylesCss();
  expect(/\.abyss-right-desc-view\s*\{([^}]+)\}/u.exec(css)?.[1]).toContain('white-space: normal');
});

it('preserves semantic multiline description blocks and the complete editor source', async () => {
  const source = 'First\nSecond\n\nParagraph\n\n1. Outer\n   - Nested\n\n```\n  code\n```';
  vi.spyOn(MarkdownRenderer, 'render').mockImplementation(async (_app, markdown, holder) => {
    expect(markdown).toBe(source);
    const p = holder.createEl('p', { text: 'First' });
    p.createEl('br');
    p.appendText('\nSecond');
    holder.createEl('p', { text: 'Paragraph' });
    const item = holder.createEl('ol').createEl('li', { text: 'Outer' });
    item.createEl('ul').createEl('li', { text: 'Nested' });
    holder.createEl('pre').createEl('code').appendText('  code\n');
  });
  const selected = task({ title: 'Current', description: source });
  const { state, el } = await makePanel(
    {},
    {
      queries: queryApiForTasks(() => [selected]),
      execute: vi.fn(),
    },
  );
  document.body.append(el);
  state.set('taskStack', [selected]);
  await flushMicrotasks();
  const view = expectDefined(el.querySelector<HTMLElement>('.abyss-right-desc-view'));
  expect(view.querySelector('p br')?.nextSibling?.textContent).toBe('\nSecond');
  expect(view.querySelectorAll('p')).toHaveLength(2);
  expect(view.querySelector('ol > li > ul > li')?.textContent).toBe('Nested');
  expect(view.querySelector('pre code')?.textContent).toBe('  code\n');
  view.click();
  expect(el.querySelector<HTMLTextAreaElement>('textarea.abyss-right-desc')?.value).toBe(source);
});
