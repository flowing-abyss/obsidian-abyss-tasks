import { App } from 'obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { localDate, type CalendarTaskSource, type TaskCommandResult } from '../src/tasks';
import { showDatePickerPopover } from '../src/ui/DatePickerPopover';
import { mountDependencySearch } from '../src/ui/dependencySearch';
import { InteractionRegistry } from '../src/ui/interactionOwnership';
import { LinkEditModal } from '../src/ui/LinkEditModal';
import { mountAnchoredRecurrenceEditor } from '../src/ui/recurrence/RecurrenceEditor';
import { showStatusMenuAt } from '../src/ui/statusMenu';
import { TagPickerModal } from '../src/ui/TagPickerModal';
import { requestTaskCompletion } from '../src/ui/taskCommandResult';
import { TaskModal } from '../src/ui/TaskModal';
import type { CalendarOccurrence } from '../src/views/calendarOccurrences';
import { createForecastContextMenuOwner } from '../src/views/timegrid/renderTaskMeta';
import { expectDefined, methodOf, task, testStatusRegistry } from './helpers';

interface OwnedSurface {
  readonly control: HTMLElement;
  close(): void;
}

const categories: ReadonlyArray<{
  readonly category: string;
  open(registry: InteractionRegistry<'navigate'>): OwnedSurface;
}> = [
  {
    category: 'dependency picker direction selector',
    open: (registry) => {
      const handle = mountDependencySearch(activeDocument.body, {
        direction: 'blocked-by',
        canChangeDirection: true,
        current: () => ({ type: 'task', ref: task().ref }),
        provider: {
          open: async () => {
            throw new Error('Unused picker read');
          },
        },
        search: {
          prepare: async () => {},
          open: async () => {
            throw new Error('Unused');
          },
          read: async () => {
            throw new Error('Unused');
          },
          release: () => {},
          resolveHits: async () => [],
          subscribe: () => () => {},
        },
        selectExisting: async () => ({ type: 'failed' }),
        createNew: async () => ({ type: 'failed' }),
        onClose: () => {},
        ownership: registry,
      });
      return {
        control: expectDefined(handle.element.querySelector<HTMLElement>('[data-direction]')),
        close: () => {
          handle.destroy();
        },
      };
    },
  },
  {
    category: 'recurrence-delete alertdialog',
    open: (registry) => {
      const completion = requestTaskCompletion(
        { status: 'open', recurrence: 'tomorrow', onCompletion: 'delete' },
        vi.fn(),
        registry,
      );
      const surface = expectDefined(
        activeDocument.querySelector<HTMLElement>('.abyss-recurrence-delete-confirm'),
      );
      const cancel = expectDefined(
        Array.from(surface.querySelectorAll<HTMLButtonElement>('button')).find(
          (candidate) => candidate.textContent === 'Cancel',
        ),
      );
      return {
        control: expectDefined(
          surface.querySelector<HTMLElement>('.abyss-recurrence-delete-confirm-dialog'),
        ),
        close: () => {
          cancel.click();
          void completion.catch((error: unknown) => {
            throw error;
          });
        },
      };
    },
  },
  {
    category: 'custom status menu',
    open: (registry) => {
      const handle = showStatusMenuAt(new MouseEvent('contextmenu'), {
        task: task(),
        registry: testStatusRegistry(),
        onPickStatus: () => {},
        onPickPriority: () => {},
        interactionOwnership: registry,
      });
      return {
        control: expectDefined(
          handle.element.querySelector<HTMLElement>('.abyss-status-popover-flag'),
        ),
        close: () => {
          handle.close();
        },
      };
    },
  },
  {
    category: 'date picker popover',
    open: (registry) => {
      const owner = activeDocument.body.createDiv();
      const anchor = owner.createEl('button', { text: 'Pick date' });
      const cleanup = showDatePickerPopover({
        owner,
        anchor,
        boundary: owner,
        onPick: () => {},
        interactionOwnership: registry,
      });
      return {
        control: anchor,
        close: () => {
          cleanup();
          owner.remove();
        },
      };
    },
  },
  {
    category: 'anchored recurrence editor',
    open: (registry) => {
      const anchor = activeDocument.body.createEl('button', { text: 'Repeat' });
      const root = task({ recurrence: 'every day' });
      const handle = mountAnchoredRecurrenceEditor({
        anchor,
        source: { root, target: { type: 'task', ref: root.ref } },
        policy: { removeScheduledDate: false },
        ownershipConflict: false,
        onSubmit: async (): Promise<TaskCommandResult> => ({
          type: 'invalid',
          issues: [{ code: 'invalid-target' }],
        }),
        interactionOwnership: registry,
      });
      return {
        control: expectDefined(
          activeDocument.querySelector<HTMLElement>('.abyss-recurrence-presets button'),
        ),
        close: () => {
          handle.destroy();
          anchor.remove();
        },
      };
    },
  },
  {
    category: 'plugin-owned tag modal',
    open: (registry) => {
      const app = new App();
      (app.metadataCache as unknown as { getTags(): Record<string, number> }).getTags = () => ({
        '#owned': 1,
      });
      const modal = new TagPickerModal(
        app,
        () => undefined,
        new Set(),
        new Set(),
        ['#owned'],
        vi.fn(),
        registry,
      );
      activeDocument.body.append(modal.containerEl);
      modal.onOpen();
      return {
        control: expectDefined(modal.contentEl.querySelector<HTMLElement>('[data-tag="#owned"]')),
        close: () => {
          modal.onClose();
          modal.containerEl.remove();
        },
      };
    },
  },
  {
    category: 'plugin-owned task modal',
    open: (registry) => {
      const modal = new TaskModal({
        app: new App(),
        statusRegistry: testStatusRegistry(),
        interactionOwnership: registry,
      });
      modal.open(task());
      return {
        control: expectDefined(
          activeDocument.querySelector<HTMLElement>(
            '.abyss-modal .abyss-right-header-actions button[aria-label="More actions"]',
          ),
        ),
        close: () => {
          modal.close();
        },
      };
    },
  },
  {
    category: 'plugin-owned link modal',
    open: (registry) => {
      const modal = new LinkEditModal(
        new App(),
        {
          raw: '[Old](https://example.com)',
          type: 'md',
          target: 'https://example.com',
          display: 'Old',
          index: 0,
        },
        vi.fn(),
        '',
        registry,
      );
      activeDocument.body.append(modal.containerEl);
      modal.onOpen();
      return {
        control: expectDefined(
          Array.from(modal.contentEl.querySelectorAll<HTMLElement>('button')).find(
            (button) => button.textContent === 'Save',
          ),
        ),
        close: () => {
          modal.onClose();
          modal.containerEl.remove();
        },
      };
    },
  },
  {
    category: 'forecast context menu',
    open: (registry) => {
      const anchor = activeDocument.body.createEl('button', { text: 'Forecast' });
      const root = task({ recurrence: 'every day', planning: { due: '2026-08-08' } });
      const source: CalendarTaskSource = {
        root,
        node: root,
        target: { type: 'task', ref: root.ref },
      };
      const occurrence: Extract<CalendarOccurrence, { readonly kind: 'forecast' }> = {
        kind: 'forecast',
        key: 'owned-forecast',
        source,
        planning: { due: localDate('2026-08-09') },
        referenceDate: localDate('2026-08-09'),
        ordinal: 1,
      };
      const owner = createForecastContextMenuOwner(activeDocument, registry);
      owner.open(anchor, new MouseEvent('contextmenu'), occurrence, {});
      return {
        control: expectDefined(
          activeDocument.querySelector<HTMLElement>('.abyss-forecast-context-menu-edit-repeat'),
        ),
        close: () => {
          owner.dismiss({ restoreFocus: false });
          anchor.remove();
        },
      };
    },
  },
];

afterEach(() => {
  vi.useRealTimers();
  activeDocument.body.empty();
});

describe('PanelView interaction ownership categories', () => {
  it('only dismisses a scoped popup at the top of the panel’s active owners', () => {
    const panel = new InteractionRegistry<'navigate'>();
    const rules = new InteractionRegistry(panel);
    const inspector = new InteractionRegistry(panel);
    const rulesClose = vi.fn(),
      inspectorClose = vi.fn();
    const own = rules.acquire({
      blocksShortcuts: true,
      dismiss: { element: document.body.createDiv(), close: rulesClose },
    });
    const overlay = inspector.acquire({
      blocksShortcuts: true,
      dismiss: { element: document.body.createDiv(), close: inspectorClose },
    });
    expect(panel.dismissLatest(rules)).toBe(false);
    expect(inspectorClose).not.toHaveBeenCalled();
    overlay.release();
    const editing = panel.acquire({ blocksShortcuts: true });
    expect(panel.dismissLatest(rules)).toBe(false);
    expect(rulesClose).not.toHaveBeenCalled();
    editing.release();
    expect(panel.dismissLatest(rules)).toBe(true);
    expect(rulesClose).toHaveBeenCalledOnce();
    own.release();
    expect(panel.dismissLatest(rules)).toBe(false);
  });

  it.each(categories)(
    'blocks semantic navigation from a non-editable control in the $category',
    (category) => {
      const open = methodOf(category, 'open');
      const registry = new InteractionRegistry<'navigate'>();
      const semanticNavigator = vi.fn();
      const onKeydown = (event: KeyboardEvent): void => {
        if (event.key === 'n' && registry.allows('navigate')) semanticNavigator();
      };
      activeDocument.addEventListener('keydown', onKeydown);
      const surface = open(registry);

      try {
        surface.control.focus();
        surface.control.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true }));
        expect(semanticNavigator).not.toHaveBeenCalled();

        surface.close();
        activeDocument.body.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'n', bubbles: true }),
        );
        expect(semanticNavigator).toHaveBeenCalledOnce();
      } finally {
        activeDocument.removeEventListener('keydown', onKeydown);
        surface.close();
        registry.destroy();
      }
    },
  );
});
