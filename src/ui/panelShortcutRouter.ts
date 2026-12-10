import type {
  ParsedShortcutAlternative,
  ShortcutActionId,
  ShortcutPlatform,
  ShortcutSettings,
} from '../settings/shortcuts';
import { validateShortcuts } from '../settings/shortcuts';
import type { PanelNavigationActions } from '../views/panelNavigation';
import { isImeOwnedEvent } from './ime';
import type { InteractionRegistry } from './interactionOwnership';
import {
  handleLocalSearchKey,
  localSearchEditorOwnsEvent,
  localSearchEventIsOwned,
  localSearchSurfaceIsVisible,
  type LocalSearchFocusTarget,
} from './localSearchKeys';

const PANEL_SHORTCUT_BLOCKING_SELECTOR = [
  'input',
  'textarea',
  'select',
  'button',
  'a',
  '[contenteditable]:not([contenteditable="false"])',
  '[role="textbox"]',
  '.cm-editor',
  '.CodeMirror',
].join(', ');

function closestBlockingInteraction(target: EventTarget | null): Element | null {
  if (target === null || typeof (target as Element).closest !== 'function') return null;
  return (target as Element).closest(PANEL_SHORTCUT_BLOCKING_SELECTOR);
}

function interactionPathBlocks(event: KeyboardEvent, ownerDocument: Document): boolean {
  if (closestBlockingInteraction(ownerDocument.activeElement) != null) return true;
  return event.composedPath().some((target) => closestBlockingInteraction(target) !== null);
}

function exactShortcutMatch(event: KeyboardEvent, shortcut: ParsedShortcutAlternative): boolean {
  const modifiers = shortcut.modifiers;
  return (
    event.code === shortcut.code &&
    event.altKey === modifiers.alt &&
    event.ctrlKey === modifiers.ctrl &&
    event.metaKey === modifiers.meta &&
    event.shiftKey === modifiers.shift
  );
}

function dispatchAction(actions: PanelNavigationActions, action: ShortcutActionId): void {
  const dispatchers: Record<ShortcutActionId, () => void> = {
    openQuickCapture: () => {
      actions.openQuickCapture();
    },
    openTasks: () => {
      actions.openTasks();
    },
    openInbox: () => {
      actions.openList('inbox');
    },
    openToday: () => {
      actions.openList('today');
    },
    openUpcoming: () => {
      actions.openList('upcoming');
    },
    openCalendar: () => {
      actions.openCalendar();
    },
    openCalendarToday: () => {
      actions.openCalendarView('today');
    },
    openCalendarWeek: () => {
      actions.openCalendarView('week');
    },
    openCalendarMonth: () => {
      actions.openCalendarView('month');
    },
    openProjects: () => {
      actions.openProjects();
    },
    openRules: () => {
      actions.openRules();
    },
    openStatistics: () => {
      actions.openStatistics();
    },
    openSearch: () => {
      actions.openSearch();
    },
  };
  dispatchers[action]();
}

export class PanelShortcutRouter {
  private destroyed = false;
  private readonly onKeyDown: (event: KeyboardEvent) => void;
  private readonly onNativeBack = (event: Event): void => {
    if (
      event.defaultPrevented ||
      !this.options.isActive() ||
      this.options.nativeHostBlocks() ||
      this.options.dismissNativeBack?.() !== true
    )
      return;
    if (event.cancelable) event.preventDefault();
    // Android dispatches a non-bubbling, non-cancelable backbutton on the document.
    event.stopImmediatePropagation();
  };

  constructor(
    private readonly options: {
      readonly ownerDocument: Document;
      readonly ownerElement?: HTMLElement;
      readonly isActive: () => boolean;
      readonly isActionAvailable?: (action: ShortcutActionId) => boolean;
      readonly settings: () => ShortcutSettings;
      readonly platform: ShortcutPlatform;
      readonly actions: PanelNavigationActions;
      readonly registry: InteractionRegistry<ShortcutActionId>;
      readonly localSearchTarget?: () => LocalSearchFocusTarget | undefined;
      readonly nativeHostBlocks: () => boolean;
      readonly dismissNativeBack?: () => boolean;
    },
  ) {
    this.onKeyDown = (event) => {
      this.route(event);
    };
    options.ownerDocument.addEventListener('keydown', this.onKeyDown, true);
    if (options.dismissNativeBack !== undefined)
      options.ownerDocument.defaultView?.addEventListener('backbutton', this.onNativeBack, true);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.options.ownerDocument.removeEventListener('keydown', this.onKeyDown, true);
    if (this.options.dismissNativeBack !== undefined)
      this.options.ownerDocument.defaultView?.removeEventListener(
        'backbutton',
        this.onNativeBack,
        true,
      );
  }

  private route(event: KeyboardEvent): void {
    if (this.destroyed || !this.options.isActive()) return;
    if (this.routeLocalSearch(event)) return;
    const current = this.currentShortcuts();
    if (current === undefined) return;
    if (this.eventIsBlocked(event)) return;

    const match = [...current.bindings.entries()].find(([, bindings]) =>
      bindings.some((binding) => exactShortcutMatch(event, binding)),
    );
    if (match == null || !this.options.registry.allows(match[0])) return;
    if (this.options.isActionAvailable?.(match[0]) === false) return;

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    dispatchAction(this.options.actions, match[0]);
  }

  routeLocalSearch(event: KeyboardEvent, origin: 'dom' | 'scope' = 'dom'): boolean {
    if (this.localSearchIsBlocked(event)) return false;
    const owner = this.options.ownerElement;
    if (
      owner === undefined ||
      !localSearchSurfaceIsVisible(owner) ||
      !localSearchEventIsOwned(event, owner, origin, true)
    )
      return false;
    const doc = owner.ownerDocument;
    const target = this.options.localSearchTarget?.();
    if (target?.owner.ownerDocument !== doc) return false;
    if (localSearchEditorOwnsEvent(event, doc, target.input)) return false;
    return handleLocalSearchKey(event, target, this.options.platform.mod);
  }

  private localSearchIsBlocked(event: KeyboardEvent): boolean {
    return (
      this.destroyed ||
      !this.options.isActive() ||
      event.defaultPrevented ||
      event.repeat ||
      isImeOwnedEvent(event) ||
      this.options.nativeHostBlocks() ||
      !this.options.registry.allows('openSearch')
    );
  }

  private currentShortcuts(): ReturnType<typeof validateShortcuts> | undefined {
    try {
      return validateShortcuts(this.options.settings(), this.options.platform);
    } catch {
      return undefined;
    }
  }

  private eventIsBlocked(event: KeyboardEvent): boolean {
    return (
      event.defaultPrevented ||
      event.repeat ||
      isImeOwnedEvent(event) ||
      interactionPathBlocks(event, this.options.ownerDocument) ||
      this.options.nativeHostBlocks()
    );
  }
}
