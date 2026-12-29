import type { App } from 'obsidian';
import { Menu, Platform, setIcon, setTooltip, type Component } from 'obsidian';
import { priorityLabel, uiText } from '../../languages/messages';
import { formatDurationFromMinutes, parseDurationInputMinutes } from '../../parser/TaskParser';
import { PRIORITY_LEVELS } from '../../priority';
import { DEFAULT_SETTINGS } from '../../settings/defaults';
import type { CalendarSettings } from '../../settings/types';
import type { StatusRegistry } from '../../status/StatusRegistry';
import { colorForTag } from '../../tags/tagColor';
import { collectTaskTags } from '../../tags/taskTagCatalog';
import type { TaskQueryApi } from '../../tasks';
import {
  durationMinutes,
  localDate,
  localTime,
  normalizeTaskTagInput,
  ownTimerRunning,
  recurrenceLabel,
  sameTag,
  sameTaskNodeRef,
  type LocalDate,
  type PlanningTarget,
  type RecurrenceInputParser,
  type TaskCommandResult,
  type TaskNodeRef,
  type TaskPatch,
  type TaskPriority,
  type TaskRef,
  type TaskSnapshot,
} from '../../tasks';
import { anchoredPlacement, type AnchoredPlacementInput } from '../../ui/anchoredPlacement';
import { isImeOwnedEvent } from '../../ui/ime';
import { type InteractionOwnershipPort } from '../../ui/interactionOwnership';
import { focusOpeningDateInput } from '../../ui/nativeDateInput';
import { showMenuAtMouseEventWithFocus } from '../../ui/nativeMenuFocus';
import type { OwnedTaskSelectionProof } from '../../ui/ownedTaskSelection';
import { renderPriorityFlag } from '../../ui/priorityFlag';
import {
  mountRecurrenceEditor,
  type RecurrenceEditorHandle,
} from '../../ui/recurrence/RecurrenceEditor';
import {
  recurrenceBadgeInput,
  renderRecurrenceBadge,
} from '../../ui/recurrence/renderRecurrenceBadge';
import { runAsyncAction } from '../../ui/runAsyncAction';
import { bindSegmentedInputCommit, isUsableDateInputValue } from '../../ui/segmentedInputCommit';
import { setStatusMarkerCompletionBlocked, updateStatusMarker } from '../../ui/StatusMarker';
import { showStatusMenuAt, type StatusMenuHandle } from '../../ui/statusMenu';
import { showTagDropdown } from '../../ui/tagDropdown';
import { TagPickerModal } from '../../ui/TagPickerModal';
import { getDateClassForCapture } from '../../ui/taskCapture/captureDates';
import {
  aiContextLabel,
  createTaskContextMenu,
  type TaskContextAction,
} from '../../ui/taskContextMenu';
import { type RightPanelDraftState } from '../../ui/taskDraftContinuity';
import { openInFile } from '../../ui/taskNavigation';
import { taskNodeLine, taskNodeRef } from '../../ui/taskSelection';
import { textFieldViewport } from '../../ui/textFieldAnchor';
import {
  type TimeBadgeHandle,
  type TrackedNode,
  type TrackingSurface,
} from '../../ui/timeTracking/TimeBadge';
import type {
  AddDateField,
  InspectorTaskOwner,
  PlanningControlKey,
  SchedulingDateField,
  TaskLike,
} from './inspectorTypes';
const DURATION_INPUT_EXAMPLE = '1h30m';

interface PlanningPickerElements {
  readonly pop: HTMLElement;
  readonly anchor: HTMLElement;
  readonly inputRow: HTMLElement;
  readonly input: HTMLInputElement;
}

type SubmitPickerEdit = (write: (task: TaskLike) => void) => void;

function renderPickerApply(container: HTMLElement, label: string, apply: () => void): void {
  container
    .createEl('button', {
      text: uiText('apply'),
      attr: { type: 'button', 'aria-label': label },
    })
    .addEventListener('click', apply);
}

function pickerFieldEdited(input: HTMLInputElement, clearRequested: boolean): boolean {
  return input.value !== input.defaultValue || (clearRequested && input.value === '');
}

function durationPatch(input: HTMLInputElement, clearRequested: boolean): TaskPatch | undefined {
  if (!pickerFieldEdited(input, clearRequested)) return {};
  const minutes = parseDurationInputMinutes(input.value);
  if (minutes === undefined || !Number.isSafeInteger(minutes)) {
    input.setCustomValidity(uiText('enterADurationSuchAsValue', { value: DURATION_INPUT_EXAMPLE }));
    input.reportValidity();
    return undefined;
  }
  return {
    duration: minutes === 0 ? { type: 'clear' } : { type: 'set', value: durationMinutes(minutes) },
  };
}

interface InspectorPlanningHost {
  readonly aiContext?: TaskContextAction | undefined;
  readonly showInTaskList?: ((task: TaskLike) => void) | undefined;
  readonly root: () => HTMLElement;
  readonly mounted: () => boolean;
  readonly component: () => Component;
  readonly taskOwner: (task: TaskLike) => InspectorTaskOwner;
  readonly stack: () => readonly TaskLike[];
  readonly rebuildPlanningTargetStack: (
    root: TaskSnapshot,
    target: PlanningTarget,
  ) => readonly TaskLike[];
  readonly dependencyTask: (stack?: readonly TaskLike[]) => TaskLike | undefined;
  readonly trackingNode: () => TrackedNode | undefined;
  readonly timeBadge: () => TimeBadgeHandle | undefined;
  readonly formatDate: (d: string) => string;
  readonly onTypedInputReleased: () => void;
  readonly closeAttachedSearch: () => void;
  readonly closeSearchSurface: (surface: HTMLElement) => void;
}
interface InspectorPlanningCommands {
  readonly setStatus: (task: TaskLike, symbol: string) => Promise<void>;
  readonly updatePriority: (task: TaskLike, priority: TaskPriority) => Promise<TaskCommandResult>;
  readonly updateDate: (
    task: TaskLike,
    field: SchedulingDateField,
    date: LocalDate,
  ) => Promise<void>;
  readonly clearDate: (task: TaskLike) => Promise<void>;
  readonly clearPlanningDate: (task: TaskLike, field: AddDateField) => Promise<void>;
  readonly updateTime: (task: TaskLike, time: string) => Promise<void>;
  readonly updateDuration: (task: TaskSnapshot, minutes: number) => Promise<void>;
  readonly clearDuration: (task: TaskSnapshot) => Promise<void>;
  readonly orderTags: (task: TaskLike, tags: readonly string[]) => Promise<boolean>;
  readonly removeTag: (task: TaskLike, tag: string) => Promise<void>;
  readonly addTags: (task: TaskLike, tags: readonly string[]) => Promise<'committed' | 'failed'>;
  readonly executePlanningPatch: (task: TaskLike, patch: TaskPatch) => Promise<TaskCommandResult>;
  readonly archiveRootTask: (ref: TaskRef) => Promise<void>;
  readonly deleteTask: (task: TaskLike) => Promise<void>;
  readonly promoteSubtask: (task: TaskLike) => Promise<void>;
}
interface InspectorPlanningSurfacesOptions {
  readonly recurrenceInput?: RecurrenceInputParser | undefined;
  readonly app: App;
  readonly settings: CalendarSettings | undefined;
  readonly statusRegistry: StatusRegistry;
  readonly queries: Pick<TaskQueryApi, 'observedTags'> | undefined;
  readonly interactionOwnership: InteractionOwnershipPort;
  readonly timeTracking: TrackingSurface | undefined;
  readonly host: InspectorPlanningHost;
  readonly commands: InspectorPlanningCommands;
}

function dimensionOrFallback(primary: number, secondary: number, fallback: number): number {
  return finiteNonzeroOr(primary, finiteNonzeroOr(secondary, fallback));
}

function finiteNonzeroOr(value: number, fallback: number): number {
  return Number.isFinite(value) && value !== 0 ? value : fallback;
}

function scrollportBoundary(root: HTMLElement): DOMRect {
  const rect = root.getBoundingClientRect();
  const width = root.clientWidth;
  const height = root.clientHeight;
  return new DOMRect(
    rect.left + (width > 0 ? root.clientLeft : 0),
    rect.top + (height > 0 ? root.clientTop : 0),
    finiteNonzeroOr(width, rect.width),
    finiteNonzeroOr(height, rect.height),
  );
}

function visiblePickerBoundary(panel: DOMRect, overlay: DOMRect, window: Window | null): DOMRect {
  const left = Math.max(0, panel.left, overlay.left);
  const top = Math.max(0, panel.top, overlay.top);
  const right = Math.min(window?.innerWidth ?? Infinity, panel.right, overlay.right);
  const bottom = Math.min(window?.innerHeight ?? Infinity, panel.bottom, overlay.bottom);
  return new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
}

function setPopoverLength(popover: HTMLElement, property: string, value: number): void {
  popover.style.setProperty(`--abyss-pop-${property}`, `${value}px`);
}

function constrainDependencyPicker(
  popover: HTMLElement,
  input: Pick<AnchoredPlacementInput, 'anchor' | 'boundary' | 'gap' | 'edgeGap'>,
): DOMRect {
  const { anchor, gap, edgeGap } = input;
  const boundary = visiblePickerBoundary(
    input.boundary,
    popover.closest('.abyss-modal')?.getBoundingClientRect() ?? input.boundary,
    popover.ownerDocument.defaultView,
  );
  setPopoverLength(popover, 'width', Math.max(0, boundary.width - 2 * edgeGap));
  const chrome =
    popover.scrollHeight -
    (popover.querySelector<HTMLElement>('[role="listbox"]')?.offsetHeight ?? 0);
  setPopoverLength(
    popover,
    'height',
    Math.max(
      0,
      Math.min(
        boundary.height - 2 * edgeGap,
        Math.max(
          chrome,
          anchor.top - boundary.top - edgeGap - gap,
          boundary.bottom - edgeGap - anchor.bottom - gap,
        ),
      ),
    ),
  );
  return boundary;
}

const tagMoves = new WeakMap<HTMLElement, (destination: number) => void>();

function bindTagOrder(
  chip: HTMLElement,
  index: number,
  size: number,
  move: (destination: number) => Promise<void>,
): void {
  chip.draggable = true;
  chip.tabIndex = 0;
  chip.setAttribute('aria-keyshortcuts', 'Alt+ArrowLeft Alt+ArrowRight');
  const shift = (delta: number): void => {
    const destination = index + delta;
    if (destination >= 0 && destination < size && destination !== index)
      runAsyncAction(move(destination));
  };
  chip.addEventListener('keydown', (event) => {
    if (event.target !== chip || !event.altKey || !['ArrowLeft', 'ArrowRight'].includes(event.key))
      return;
    event.preventDefault();
    event.stopPropagation();
    shift(event.key === 'ArrowLeft' ? -1 : 1);
  });
  chip.addEventListener('dragstart', (event) => {
    event.stopPropagation();
    chip.addClass('is-reordering-tag');
    event.dataTransfer?.setData('text/plain', String(index));
  });
  chip.addEventListener('dragend', () => {
    chip.removeClass('is-reordering-tag');
  });
  const dragged = (): HTMLElement | null =>
    chip.parentElement?.querySelector<HTMLElement>('.is-reordering-tag') ?? null;
  chip.addEventListener('dragover', (event) => {
    if (dragged() === null) return;
    event.preventDefault();
    event.stopPropagation();
  });
  chip.addEventListener('drop', (event) => {
    const source = dragged();
    if (source === null || source === chip) return;
    event.preventDefault();
    event.stopPropagation();
    tagMoves.get(source)?.(index);
  });
  tagMoves.set(chip, (destination) => {
    shift(destination - index);
  });
  chip.addEventListener('click', (event) => {
    event.stopPropagation();
    const menu = new Menu();
    if (index > 0)
      menu.addItem((item) =>
        item
          .setTitle(uiText('inspectorMoveLeft'))
          .setIcon('arrow-left')
          .onClick(() => {
            shift(-1);
          }),
      );
    if (index < size - 1)
      menu.addItem((item) =>
        item
          .setTitle(uiText('inspectorMoveRight'))
          .setIcon('arrow-right')
          .onClick(() => {
            shift(1);
          }),
      );
    menu.showAtMouseEvent(event);
  });
}

function datePopoverValue(task: TaskLike, field: SchedulingDateField): string | undefined {
  if (field === 'due') return task.planning.due;
  return field === 'scheduled' ? task.planning.scheduled : task.planning.start;
}

function restorePopupRole(anchor: HTMLElement, previous: string | null): void {
  if (previous !== null && previous !== '') anchor.setAttribute('aria-haspopup', previous);
  else anchor.removeAttribute('aria-haspopup');
}

/** The controls to focus after a rebuild, in order, for focus that was on (or opened from) `key`. */
function planningReturnKeys(key: PlanningControlKey): readonly PlanningControlKey[] {
  if (key === 'duration') return ['duration', 'time'];
  if (key === 'tracking-toggle') return ['tracking-toggle', 'tracking-sessions'];
  return [key];
}

/** The control that opened a repeat editor: one object per open, which a restore carries on. */
interface RecurrenceIntent {
  readonly key: PlanningControlKey;
}

const PRIORITY_CHIP_LABELS: Readonly<Record<string, string>> = {
  get A() {
    return uiText('highest');
  },
  get B() {
    return uiText('high');
  },
  get C() {
    return uiText('medium');
  },
  get D() {
    return uiText('priority');
  },
  get E() {
    return uiText('low');
  },
  get F() {
    return uiText('lowest');
  },
};

/** The priority chip's label, `data-priority`, and classes, for a render and a pending change. */
function applyPriorityChipPresentation(chip: HTMLElement, priority: string): void {
  chip.textContent =
    chip.closest('.abyss-inspector-fields') === null
      ? (PRIORITY_CHIP_LABELS[priority] ?? uiText('priority'))
      : priorityLabel(PRIORITY_LEVELS.find((option) => option.value === priority)?.value ?? 'D');
  chip.setAttribute('data-priority', priority);
  chip.className = `abyss-chip abyss-priority-chip abyss-priority-chip--${priority}${priority === 'D' ? ' abyss-chip-empty' : ''}`;
}

/**
 * The priority the chip shows, including a choice whose write is still pending. A popover marks it,
 * and a failed or refused choice rolls the chip back to the priority shown at its click.
 */
function shownPriority(chip: HTMLElement, task: TaskLike): string {
  return chip.getAttribute('data-priority') ?? task.priority;
}
function markPriorityOptions(popover: HTMLElement, priority: string): void {
  popover.querySelectorAll<HTMLElement>('.abyss-priority-option').forEach((option) => {
    const active = option.getAttribute('data-priority') === priority;
    option.toggleClass('is-active', active);
    option.setAttribute('aria-selected', String(active));
    const check = option.querySelector<HTMLElement>('.abyss-priority-option-check');
    if (check === null) return;
    if (active) setIcon(check, 'check');
    else check.empty();
  });
}

function clearOptionalTimer(ownerWindow: Window | null, timer: number | undefined): void {
  if (timer !== undefined) ownerWindow?.clearTimeout(timer);
}

export class InspectorPlanningSurfaces {
  readonly #recurrenceInput: RecurrenceInputParser | undefined;
  readonly #app: InspectorPlanningSurfacesOptions['app'];
  readonly #settings: InspectorPlanningSurfacesOptions['settings'];
  readonly #statusRegistry: InspectorPlanningSurfacesOptions['statusRegistry'];
  readonly #queries: InspectorPlanningSurfacesOptions['queries'];
  readonly #interactionOwnership: InspectorPlanningSurfacesOptions['interactionOwnership'];
  readonly #timeTracking: InspectorPlanningSurfacesOptions['timeTracking'];
  readonly #host: InspectorPlanningSurfacesOptions['host'];
  readonly #commands: InspectorPlanningCommands;
  constructor(options: InspectorPlanningSurfacesOptions) {
    this.#recurrenceInput = options.recurrenceInput;
    this.#app = options.app;
    this.#settings = options.settings;
    this.#statusRegistry = options.statusRegistry;
    this.#queries = options.queries;
    this.#interactionOwnership = options.interactionOwnership;
    this.#timeTracking = options.timeTracking;
    this.#host = options.host;
    this.#commands = options.commands;
  }

  readonly #anchoredSurfaceCleanups = new Map<HTMLElement, () => void>();

  #typedInput:
    | {
        readonly surface: HTMLElement;
        readonly input: HTMLInputElement;
        target: TaskNodeRef;
        readonly opener: HTMLElement;
        readonly pickerOwner?: InspectorTaskOwner;
        openingFocusPending: boolean;
        submitted: boolean;
      }
    | undefined;

  hasFocusedTypedInputFor(target: TaskNodeRef): boolean {
    const entry = this.#typedInput;
    return (
      entry !== undefined &&
      !entry.submitted &&
      entry.surface.isConnected &&
      entry.input.isConnected &&
      (entry.pickerOwner !== undefined ||
        entry.input.ownerDocument.activeElement === entry.input ||
        (entry.openingFocusPending && this.#canFocusOpeningInput(entry.input, entry.opener))) &&
      sameTaskNodeRef(entry.target, target)
    );
  }

  #canFocusOpeningInput(input: HTMLInputElement, opener: HTMLElement): boolean {
    const active = input.ownerDocument.activeElement;
    return (
      active === input ||
      active === opener ||
      active === input.ownerDocument.body ||
      active === this.#host.root() ||
      active === null
    );
  }

  #resumeTypedInput(surface: HTMLElement): void {
    if (this.#typedInput?.surface === surface && surface.isConnected) {
      this.#typedInput.submitted = false;
    }
  }

  #releaseTypedInput(surface: HTMLElement): void {
    if (this.#typedInput?.surface !== surface) return;
    this.#typedInput = undefined;
    this.#host.onTypedInputReleased();
  }

  #recurrenceDraftEditor:
    | {
        readonly target: TaskNodeRef;
        readonly handle: RecurrenceEditorHandle;
        readonly surface: HTMLElement;
      }
    | undefined;

  captureRecurrenceDraft(active: Element | null): RightPanelDraftState | undefined {
    const recurrence = this.#recurrenceDraftEditor;
    if (recurrence == null) return undefined;
    const editor = recurrence.handle.captureDraftState();
    const hadFocus = active !== null && recurrence.surface.contains(active);
    if (!editor.dirty && !hadFocus) return undefined;
    return { kind: 'recurrence-editor', target: recurrence.target, editor, hadFocus };
  }

  readonly #dependencyStatusMarkers = new Map<
    HTMLElement,
    {
      owner: InspectorTaskOwner;
      symbol: string;
      priority: TaskLike['priority'];
      definition: ReturnType<StatusRegistry['bySymbol']>;
    }
  >();

  #dependencyStatusMenu: StatusMenuHandle | undefined;

  /**
   * The planning controls of the current render, so a rebuild can refocus one. A control that
   * `registerPlanningControl` records maps both ways, key to control and control to
   * key. A tag's × maps one way, control to `add-tag`, through
   * `#registerTagRemoveControl`.
   */
  readonly #planningControls = new Map<PlanningControlKey, HTMLElement>();

  readonly #planningControlKeys = new Map<Element, PlanningControlKey>();

  /** Each open anchored surface's opener and retained selection callback. */
  readonly #surfaceOpeners = new Map<
    HTMLElement,
    {
      anchor: HTMLElement;
      onReorder: ((proof: OwnedTaskSelectionProof) => void) | undefined;
    }
  >();

  /**
   * The control that opened the latest repeat editor. It is kept until the next open, a selection
   * change that does not continue the owned selection, or destroy. A restore continues it.
   */
  #recurrenceIntent: RecurrenceIntent | undefined;

  registerPlanningControl(key: PlanningControlKey, control: HTMLElement): void {
    this.#planningControls.set(key, control);
    this.#planningControlKeys.set(control, key);
  }

  /** A tag's × hands focus to + tag after the rebuild; it is not a return target itself. */
  #registerTagRemoveControl(remove: HTMLElement): void {
    this.#planningControlKeys.set(remove, 'add-tag');
  }

  /** The badge keeps its buttons across renders, so each render registers the same elements. */
  registerTrackingControls(): void {
    const controls = this.#host.timeBadge()?.controls();
    if (controls === undefined) return;
    this.registerPlanningControl('tracking-toggle', controls.toggle);
    this.registerPlanningControl('tracking-sessions', controls.body);
  }

  resetMetadataControls(): void {
    for (const [element, key] of this.#planningControlKeys) {
      if (key === 'more-actions') continue;
      this.#planningControlKeys.delete(element);
      this.#planningControls.delete(key);
    }
  }

  resetRenderedControls(): void {
    this.#rowMenuCleanup?.();
    this.#dependencyStatusMarkers.clear();
    this.#planningControls.clear();
    this.#planningControlKeys.clear();
  }

  // Get the current control again after capture replaces the draft's presentation.
  creationAction(
    target: Element,
    reveal: (control: HTMLElement) => void,
  ): (() => void) | undefined {
    for (const [key, control] of this.#planningControls) {
      if (control.contains(target) && key !== 'tracking-toggle')
        return () => {
          const current = this.#planningControls.get(key);
          if (current === undefined) return;
          reveal(current);
          current.focus({ preventScroll: true });
          current.click();
        };
    }
    return undefined;
  }

  /** The control the current render registered for `key`. */
  #planningControl(key: PlanningControlKey): HTMLElement | undefined {
    return this.#planningControls.get(key);
  }

  /** The planning control that holds focus, or that opened the surface holding it. */
  #focusedPlanningKey(): PlanningControlKey | undefined {
    const focused = this.#host.root().ownerDocument.activeElement;
    if (focused === null) return undefined;
    const direct = this.#planningControlKeys.get(focused);
    if (direct !== undefined) return direct;
    for (const [surface, { anchor: opener }] of this.#surfaceOpeners) {
      if (surface.contains(focused)) return this.#planningControlKeys.get(opener);
    }
    return undefined;
  }

  planningFocusKeys(): readonly PlanningControlKey[] | undefined {
    const key = this.#focusedPlanningKey();
    return key === undefined ? undefined : planningReturnKeys(key);
  }

  #hasRetainedFocus(retainedFocus?: Element | null): boolean {
    const focused = this.#host.root().ownerDocument.activeElement;
    const entry = this.#typedInput;
    return (
      (entry?.pickerOwner !== undefined && entry.surface.contains(focused)) ||
      (retainedFocus?.isConnected === true && focused === retainedFocus)
    );
  }

  /** Refocuses the status marker that held focus, or else the first rebuilt control still usable. */
  restoreRenderFocus(
    statusFocus: TaskNodeRef | undefined,
    controls: readonly PlanningControlKey[] | undefined,
    retainedFocus?: Element | null,
  ): void {
    if (this.#hasRetainedFocus(retainedFocus)) return;
    if (statusFocus !== undefined) {
      this.#restoreStatusFocus(statusFocus);
      return;
    }
    for (const key of controls ?? []) {
      const control = this.#planningControls.get(key);
      if (control?.isConnected !== true || control.matches(':disabled')) continue;
      control.focus({ preventScroll: true });
      return;
    }
  }

  /**
   * Records which control opened the repeat editor, or carries on the live intent a restore passes,
   * and resolves its rebuilt twin at close time.
   */
  #beginRecurrenceIntent(
    anchor: HTMLElement,
    live?: RecurrenceIntent,
  ): () => HTMLElement | undefined {
    const intent: RecurrenceIntent = live ?? {
      key: this.#planningControlKeys.get(anchor) ?? 'repeat',
    };
    this.#recurrenceIntent = intent;
    return () =>
      this.#host.mounted() && this.#recurrenceIntent === intent
        ? this.#planningControls.get(intent.key)
        : undefined;
  }

  /**
   * An outside click or Escape closes the repeat editor. After an outside click, focus goes back to
   * its opener only when the click left focus on the body, on the inspector container, or inside
   * the editor. Escape's anchor focus follows either branch.
   */
  #dismissRecurrencePopover(popover: HTMLElement, handle: RecurrenceEditorHandle): void {
    if (this.focusIsNeutral() || popover.contains(this.#host.root().ownerDocument.activeElement)) {
      handle.dismiss();
      return;
    }
    this.#removeAnchoredSurface(popover);
  }

  /** Whether focus is nowhere, on the body, or on the inspector container: no control holds it. */
  focusIsNeutral(): boolean {
    const ownerDocument = this.#host.root().ownerDocument;
    const active = ownerDocument.activeElement;
    return active === null || active === ownerDocument.body || active === this.#host.root();
  }

  statusFocusTarget(
    stack: readonly TaskLike[],
    resolve: (stack: readonly TaskLike[]) => TaskLike | undefined = this.#host.dependencyTask,
  ): TaskNodeRef | undefined {
    const focused = this.#host.root().ownerDocument.activeElement;
    if (focused === null) return undefined;
    for (const [marker, { owner }] of this.#dependencyStatusMarkers) {
      const task = owner.current;
      if (task === undefined) continue;
      if (!(marker === focused || marker.closest('.abyss-status-control') === focused)) continue;
      const current = resolve(task === stack[stack.length - 1] ? stack : [...stack, task]);
      return current === undefined ? undefined : taskNodeRef(current);
    }
    return undefined;
  }

  #restoreStatusFocus(target: TaskNodeRef): void {
    for (const [marker, { owner }] of this.#dependencyStatusMarkers) {
      const task = owner.current;
      if (task === undefined) continue;
      if (!sameTaskNodeRef(taskNodeRef(task), target)) continue;
      (marker.closest<HTMLElement>('.abyss-status-control') ?? marker).focus({
        preventScroll: true,
      });
      return;
    }
  }

  renderTimeChip(container: HTMLElement, task: TaskLike, field = false): void {
    const owner = this.#host.taskOwner(task);
    const time = task.planning.time;
    const compact = time == null ? uiText('timeLabel') : `⏰ ${time}`;
    const chip = container.createEl('button', {
      cls: `abyss-chip abyss-chip-time${time == null ? ' abyss-chip-empty' : ''}`,
      text: field ? (time ?? uiText('setTime')) : compact,
      attr: {
        'aria-haspopup': 'dialog',
        'aria-expanded': 'false',
      },
    });
    this.registerPlanningControl('time', chip);
    chip.addEventListener('click', (event) => {
      event.stopPropagation();
      const current = owner.current;
      if (current === undefined) return;
      this.#showTimePopover(chip, current);
    });
  }

  renderDuration(container: HTMLElement, task: TaskLike): void {
    if (!('source' in task)) return;
    const owner = this.#host.taskOwner(task);
    const value = task.planning.duration;
    const chip = container.createEl('button', {
      cls: 'abyss-chip abyss-inspector-duration',
      text: value == null ? uiText('setDuration') : formatDurationFromMinutes(value),
      attr: { type: 'button', 'aria-haspopup': 'dialog' },
    });
    this.registerPlanningControl('duration', chip);
    chip.addEventListener('click', (event) => {
      event.stopPropagation();
      const current = owner.current;
      if (current !== undefined && 'source' in current) this.#showDurationPopover(chip, current);
    });
  }

  #dateTone(chip: HTMLElement, value: string | undefined): void {
    if (value === undefined) return;
    const tone = getDateClassForCapture(value);
    if (tone !== '') chip.addClass(tone);
  }

  #dateText(
    container: HTMLElement,
    value: TaskLike['planning']['due'],
    icon: string,
    empty: string,
  ): string {
    const field = container.hasClass('abyss-inspector-fields');
    if (value == null) return field ? uiText('setDateLabel') : empty;
    const date = this.#host.formatDate(value);
    return field ? date : `${icon} ${date}`;
  }

  renderDateChip(container: HTMLElement, task: TaskLike): void {
    const owner = this.#host.taskOwner(task);
    const d = task.planning.due;
    const chip = container.createEl('button', {
      cls: `abyss-chip abyss-chip-due${d != null ? '' : ' abyss-chip-empty'}`,
      text: this.#dateText(container, d, '📅', uiText('dateLabel')),
    });
    this.#dateTone(chip, d);
    this.registerPlanningControl('date', chip);
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      const current = owner.current;
      if (current === undefined) return;
      this.#showDatePopover(chip, current, 'due');
    });
  }

  /** "Plan" (⏳/`scheduled`) chip — same round-pill/popover pattern as the due-date chip. */
  renderScheduledChip(container: HTMLElement, task: TaskLike): void {
    const owner = this.#host.taskOwner(task);
    const value = task.planning.scheduled;
    const chip = container.createEl('button', {
      cls: `abyss-chip abyss-chip-scheduled${value != null ? '' : ' abyss-chip-empty'}`,
      text: this.#dateText(container, value, '⏳', uiText('plan')),
    });
    setTooltip(chip, uiText('setPlanDate'));
    this.#dateTone(chip, value);
    this.registerPlanningControl('scheduled', chip);
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      const current = owner.current;
      if (current === undefined) return;
      this.#showDatePopover(chip, current, 'scheduled');
    });
  }

  /** "Start" (🛫/`start`) chip — same round-pill/popover pattern as the due-date chip. */
  renderStartChip(container: HTMLElement, task: TaskLike): void {
    const owner = this.#host.taskOwner(task);
    const value = task.planning.start;
    const chip = container.createEl('button', {
      cls: `abyss-chip abyss-chip-start${value != null ? '' : ' abyss-chip-empty'}`,
      text: this.#dateText(container, value, '🛫', uiText('startLabel')),
    });
    setTooltip(chip, uiText('setStartDate'));
    this.#dateTone(chip, value);
    this.registerPlanningControl('start', chip);
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      const current = owner.current;
      if (current === undefined) return;
      this.#showDatePopover(chip, current, 'start');
    });
  }

  #createContextMenuItem(
    menu: HTMLElement,
    className: string,
    text: string,
    action: () => void,
  ): HTMLElement {
    const item = menu.createDiv({
      cls: className,
      text,
      attr: { role: 'menuitem', tabindex: '0' },
    });
    item.addEventListener('click', (event) => {
      event.stopPropagation();
      action();
    });
    item.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      event.stopPropagation();
      action();
    });
    return item;
  }

  #createContextMenuSeparator(menu: HTMLElement): void {
    menu.createDiv({
      cls: 'abyss-context-separator',
      attr: { role: 'separator' },
    });
  }

  renderPriorityChip(container: HTMLElement, task: TaskLike): void {
    const owner = this.#host.taskOwner(task);
    const chip = container.createEl('button', {
      attr: { 'aria-haspopup': 'listbox', 'aria-expanded': 'false' },
    });
    applyPriorityChipPresentation(chip, task.priority);
    this.registerPlanningControl('priority', chip);
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      const current = owner.current;
      if (current === undefined) return;
      this.#showPriorityPopover(chip, current);
    });
  }

  renderRecurrenceChip(container: HTMLElement, task: TaskLike): void {
    const owner = this.#host.taskOwner(task);
    const recurrence = task.recurrence;
    const hasRecurrence = recurrence !== undefined && recurrence !== '';
    const chip = container.createEl('button', {
      cls: `abyss-chip abyss-repeat-chip${hasRecurrence ? '' : ' abyss-chip-add abyss-chip-empty'}`,
    });
    setTooltip(chip, hasRecurrence ? uiText('editRepeat') : uiText('addRepeat'));
    this.registerPlanningControl('repeat', chip);
    if (hasRecurrence) {
      renderRecurrenceBadge(chip, recurrenceBadgeInput(recurrence));
      chip.createSpan({ cls: 'abyss-repeat-chip-label', text: recurrenceLabel(recurrence) });
    } else {
      chip.setText(
        container.hasClass('abyss-inspector-fields') ? uiText('none') : uiText('repeat'),
      );
    }
    chip.addEventListener('click', (event) => {
      event.stopPropagation();
      const current = owner.current;
      if (current === undefined) return;
      this.#showRecurrencePopover(chip, current, this.#host.stack());
    });
  }

  #showRecurrencePopover(
    anchor: HTMLElement,
    task: TaskLike,
    stack: readonly TaskLike[],
    restoring?: { readonly intent: RecurrenceIntent | undefined },
  ): void {
    let currentTask = task;
    const existing = this.#host.root().querySelector<HTMLElement>('.abyss-recurrence-popover');
    this.clearPopovers();
    if (existing != null) return;
    // A restore leaves focus where it is; a restored draft that held focus refocuses its control.
    if (restoring === undefined) anchor.focus();
    const root = stack[0];
    const target = taskNodeRef(task);
    if (root == null || !('source' in root)) return;

    const { popover, inline } = this.#createRecurrencePopover();
    const dismissalFocus = this.#beginRecurrenceIntent(anchor, restoring?.intent);
    const handle = mountRecurrenceEditor({
      recurrenceInput: this.#recurrenceInput,
      container: popover,
      source: { root, target },
      policy: {
        removeScheduledDate: this.#settings?.recurrence.removeScheduledDate === true,
      },
      ownershipConflict: this.#hasRecurrenceOwnershipConflict(task, stack),
      onSubmit: (patch) => this.#commands.executePlanningPatch(currentTask, patch),
      onClose: () => {
        this.#removeAnchoredSurface(popover);
      },
      dismissalFocus,
    });
    const entry = { target, handle, surface: popover };
    this.#recurrenceDraftEditor = entry;
    const title = popover.querySelector<HTMLElement>('.abyss-recurrence-title');
    if (title !== null && title.id !== '') popover.setAttribute('aria-labelledby', title.id);
    this.#placeRecurrencePopover(popover, anchor, inline);
    const placementCleanup = this.#anchoredSurfaceCleanups.get(popover);
    const editorCleanup = (): void => {
      handle.destroy();
      if (this.#recurrenceDraftEditor?.surface === popover) this.#recurrenceDraftEditor = undefined;
      placementCleanup?.();
      if (this.#anchoredSurfaceCleanups.get(popover) === editorCleanup) {
        this.#anchoredSurfaceCleanups.delete(popover);
      }
    };
    this.#anchoredSurfaceCleanups.set(popover, editorCleanup);
    this.#dismissMenuOnOutsideClick(
      popover,
      anchor,
      () => {
        this.#dismissRecurrencePopover(popover, handle);
      },
      {
        onReorder: (proof) => {
          currentTask = proof.successor(currentTask) ?? currentTask;
          entry.target = taskNodeRef(currentTask);
        },
      },
    );
    if (restoring === undefined) this.#deferRecurrenceFocus(handle);
  }

  #placeRecurrencePopover(popover: HTMLElement, anchor: HTMLElement, inline: boolean): void {
    if (!inline) this.positionAnchoredSurface(popover, anchor, 'below-start');
  }

  #createRecurrencePopover(): { popover: HTMLElement; inline: boolean } {
    const surfaceRoot = this.#host.root();
    const chips = surfaceRoot.querySelector<HTMLElement>('.abyss-chips-row');
    const inline =
      surfaceRoot.closest('.abyss-modal') !== null &&
      chips?.closest('.is-inactive-pane, [hidden]') === null;
    const popover = surfaceRoot.createDiv({
      cls: `abyss-scroll-root abyss-popover abyss-recurrence-popover ${inline ? 'abyss-recurrence-popover-inline' : 'abyss-popover-anchored'}`,
      attr: { role: 'dialog', 'aria-modal': 'false' },
    });
    if (inline) chips.after(popover);
    return { popover, inline };
  }

  #deferRecurrenceFocus(handle: RecurrenceEditorHandle): void {
    this.#host.root().ownerDocument.defaultView?.setTimeout(() => {
      handle.focus();
    }, 0);
  }

  #hasRecurrenceOwnershipConflict(task: TaskLike, stack: readonly TaskLike[]): boolean {
    if (stack.slice(0, -1).some((ancestor) => ancestor.recurrence !== undefined)) return true;
    const queue = [...task.subtasks];
    for (let index = 0; index < queue.length; index++) {
      const descendant = queue[index];
      if (descendant === undefined) break;
      if (descendant.recurrence !== undefined) return true;
      queue.push(...descendant.subtasks);
    }
    return false;
  }

  #tagLabel(container: HTMLElement, tag: string): HTMLElement {
    const chip = container.createSpan({ cls: 'abyss-chip abyss-chip-tag' });
    const color = this.#getTagColor(tag);
    if (color !== undefined && color !== '') {
      chip.setCssProps({ '--abyss-chip-tag-color': color });
    }
    chip.createSpan({ text: tag });
    return chip;
  }

  #removedTags(patch: NonNullable<TaskPatch['tags']>): string[] {
    const removed = [...(patch.remove ?? [])];
    const inbox = this.#settings?.inbox;
    if (inbox?.removeTagOnAssign === true && inbox.mode !== 'untagged') {
      const tag = normalizeTaskTagInput(inbox.tag)?.[0];
      if (tag !== undefined && patch.add?.some((value) => !sameTag(tag, value)) === true)
        removed.push(tag);
    }
    return removed;
  }

  previewTags(task: TaskLike, patch: NonNullable<TaskPatch['tags']>): (() => void) | undefined {
    if (!this.#host.mounted()) return;
    const group = this.#host.root().querySelector<HTMLElement>('.abyss-inspector-tags');
    const add = group?.querySelector<HTMLElement>('.abyss-chip-add');
    const count = group?.querySelector<HTMLElement>('.abyss-inspector-total');
    if (group === null || add == null || count == null) return;
    const removed = this.#removedTags(patch);
    const additions = patch.add ?? [];
    const hidden = [...group.querySelectorAll<HTMLElement>('.abyss-chip-tag')].filter((chip) =>
      removed.some((tag) => sameTag(tag, chip.firstElementChild?.textContent ?? '')),
    );
    for (const chip of hidden) chip.addClass('is-pending-removal');
    const pending = additions
      .filter((tag) => ![...task.tags, ...removed].some((value) => sameTag(tag, value)))
      .map((tag) => {
        const chip = this.#tagLabel(group, tag);
        chip.setAttribute('aria-busy', 'true');
        chip.createSpan({ cls: 'abyss-chip-remove', attr: { 'aria-hidden': 'true' } });
        add.before(chip);
        return chip;
      });
    count.setText(String(task.tags.length + pending.length - hidden.length));
    return () => {
      for (const chip of hidden) chip.removeClass('is-pending-removal');
      for (const chip of pending) chip.remove();
      count.setText(String(task.tags.length));
    };
  }

  renderTagChip(container: HTMLElement, task: TaskLike, tag: string): void {
    const owner = this.#host.taskOwner(task);
    const chip = this.#tagLabel(container, tag);
    if (task.tags.length > 1 && container.hasClass('abyss-inspector-fields')) {
      const index = container.childElementCount - 1;
      bindTagOrder(chip, index, task.tags.length, async (destination) => {
        const current = owner.current;
        if (current?.tags[index] !== tag) return;
        const reordered = [...current.tags];
        reordered.splice(index, 1);
        reordered.splice(destination, 0, tag);
        const doc = chip.ownerDocument;
        const restore = doc.activeElement === chip;
        if (
          (await this.#commands.orderTags(current, reordered)) &&
          restore &&
          owner.current !== undefined &&
          (doc.activeElement === chip || doc.activeElement === doc.body)
        ) {
          const chips = this.#host
            .root()
            .querySelectorAll<HTMLElement>('.abyss-inspector-tags .abyss-chip-tag');
          chips[destination]?.focus({ preventScroll: true });
        }
      });
    }
    const x = chip.createEl('button', { cls: 'abyss-chip-remove', text: '×' });
    x.setAttribute('aria-label', `${uiText('removeTag')} ${tag}`);
    this.#registerTagRemoveControl(x);
    x.addEventListener('click', (e) => {
      e.stopPropagation();
      const current = owner.current;
      if (current === undefined) return;
      runAsyncAction(this.#commands.removeTag(current, tag));
    });
  }

  #getTagColor(tag: string): string | undefined {
    if (this.#settings == null) return undefined;
    return colorForTag(tag, this.#settings.tagGroups);
  }

  clearPopovers(): void {
    this.#host
      .root()
      .querySelectorAll<HTMLElement>('.abyss-popover')
      .forEach((element) => {
        this.#removeAnchoredSurface(element);
      });
  }

  #removeAnchoredSurface(surface: HTMLElement): void {
    // Read before the cleanup: the recurrence cleanup empties the editor and drops focus to body.
    const heldFocus = surface.contains(surface.ownerDocument.activeElement);
    const opener = this.#surfaceOpeners.get(surface)?.anchor;
    this.#host.closeSearchSurface(surface);
    this.#anchoredSurfaceCleanups.get(surface)?.();
    if (heldFocus && opener?.isConnected === true) opener.focus({ preventScroll: true });
    surface.remove();
  }

  clearAnchoredSurfaces(): void {
    this.#host.closeAttachedSearch();
    for (const [surface, cleanup] of this.#anchoredSurfaceCleanups) {
      cleanup();
      surface.remove();
    }
    this.#anchoredSurfaceCleanups.clear();
    this.#recurrenceDraftEditor = undefined;
  }

  closeDependencyStatusMenu(): void {
    const menu = this.#dependencyStatusMenu;
    this.#dependencyStatusMenu = undefined;
    menu?.close();
  }

  openStatusMenu(
    event: MouseEvent,
    task: TaskLike,
    mode: 'status' | 'combined' = 'combined',
  ): StatusMenuHandle {
    this.clearAnchoredSurfaces();
    return showStatusMenuAt(event, {
      task,
      registry: this.#statusRegistry,
      owner: this.#host.component(),
      onPickStatus: (symbol) => {
        runAsyncAction(this.#commands.setStatus(task, symbol));
      },
      onPickPriority:
        mode === 'status'
          ? undefined
          : (priority) => {
              runAsyncAction(this.#commands.updatePriority(task, priority));
            },
      interactionOwnership: this.#interactionOwnership,
    });
  }

  /**
   * Small date-picker popover shared by the due/plan/start chips. `field` selects which
   * metadata date is being edited — the popover markup, positioning, and clear-button
   * behavior are identical for all three; only the read/write pair differs.
   */
  #showDatePopover(
    anchor: HTMLElement,
    task: TaskLike,
    field: SchedulingDateField,
    suggestion?: string,
  ): void {
    const already = this.#host.root().querySelector('.abyss-date-popover');
    this.clearPopovers();
    if (already != null) return;

    const previousPopupRole = anchor.getAttribute('aria-haspopup');
    anchor.setAttribute('aria-haspopup', 'dialog');
    const pop = this.#host.root().createDiv({
      cls: 'abyss-scroll-root abyss-popover abyss-date-popover abyss-popover-anchored',
      attr: {
        role: 'dialog',
        'aria-label': uiText('setValueDate', {
          value: uiText(field === 'scheduled' ? 'plannedRole' : field).toLowerCase(),
        }),
      },
    });

    const inputRow = pop.createDiv({ cls: 'abyss-popover-input-row' });
    const input = inputRow.createEl('input', {
      cls: 'abyss-date-input',
      attr: { type: 'date', value: datePopoverValue(task, field) ?? suggestion ?? '' },
    });
    if (Platform.isIosApp) {
      const clearField = field;
      this.#bindIosPicker(
        { pop, anchor, inputRow, input },
        task,
        (submit) => {
          const clear = (): void => {
            submit((current) => {
              runAsyncAction(
                this.#commands.executePlanningPatch(current, { [clearField]: { type: 'clear' } }),
              );
            });
          };
          this.#renderPopoverClear(inputRow, uiText('clearDate'), clear);
          renderPickerApply(inputRow, uiText('applyDate'), () => {
            if (input.validity.badInput) return;
            const value = input.value;
            if (value === '') clear();
            else if (isUsableDateInputValue(value))
              submit((current) => {
                this.#commitDateChoice(current, field, value);
              });
          });
        },
        () => {
          restorePopupRole(anchor, previousPopupRole);
        },
      );
      return;
    }
    this.#bindSegmentedDatePicker({ pop, anchor, inputRow, input }, task, field, previousPopupRole);
  }

  #bindSegmentedDatePicker(
    { pop, anchor, inputRow, input }: PlanningPickerElements,
    task: TaskLike,
    field: SchedulingDateField,
    previousPopupRole: string | null,
  ): void {
    let currentTask = task;
    const owner = this.#host.taskOwner(task);
    const ownerWindow = input.ownerDocument.defaultView;
    const entry = {
      surface: pop,
      input,
      target: taskNodeRef(task),
      opener: anchor,
      openingFocusPending: ownerWindow !== null,
      submitted: false,
    };
    this.#typedInput = entry;
    const commitDate = (value: string): void => {
      entry.submitted = true;
      draft.cancel();
      this.#commitDateChoice(currentTask, field, value);
      this.#removeAnchoredSurface(pop);
    };
    const draft = bindSegmentedInputCommit({
      input,
      boundary: pop,
      commit: () => {
        if (input.validity.badInput) return;
        if (input.value === '' || isUsableDateInputValue(input.value)) commitDate(input.value);
      },
    });
    const focusTimer = ownerWindow?.setTimeout(() => {
      if (this.#typedInput !== entry) return;
      try {
        const current = owner.current;
        if (
          this.#host.mounted() &&
          anchor.isConnected &&
          current !== undefined &&
          this.hasFocusedTypedInputFor(taskNodeRef(current)) &&
          this.#canFocusOpeningInput(input, anchor)
        )
          focusOpeningDateInput(input);
      } finally {
        if (this.#typedInput === entry) {
          entry.openingFocusPending = false;
          this.#host.onTypedInputReleased();
        }
      }
    }, 0);

    this.#renderPopoverClear(inputRow, uiText('clearDate'), () => {
      commitDate('');
    });
    this.positionAnchoredSurface(pop, anchor, 'below-start');
    this.#dismissMenuOnOutsideClick(pop, anchor, undefined, {
      focusLeaveDelay: 200,
      onReorder: (proof) => {
        currentTask = proof.successor(currentTask) ?? currentTask;
        entry.target = taskNodeRef(currentTask);
      },
      onCleanup: () => {
        clearOptionalTimer(ownerWindow, focusTimer);
        entry.openingFocusPending = false;
        draft.cancel();
        restorePopupRole(anchor, previousPopupRole);
        this.#releaseTypedInput(pop);
      },
    });
  }

  #commitDateChoice(task: TaskLike, field: SchedulingDateField, value: string): void {
    if (value !== '') runAsyncAction(this.#commands.updateDate(task, field, localDate(value)));
    else if (field === 'due') {
      if (task.planning.due != null) runAsyncAction(this.#commands.clearDate(task));
    } else runAsyncAction(this.#commands.clearPlanningDate(task, field));
  }

  #showPriorityPopover(anchor: HTMLElement, task: TaskLike): void {
    let currentTask = task;
    const already = this.#host.root().querySelector('.abyss-priority-popover');
    this.clearPopovers();
    if (already != null) return;

    const pop = this.#host.root().createDiv({
      cls: 'abyss-scroll-root abyss-popover abyss-priority-popover abyss-popover-anchored',
      attr: { role: 'listbox', 'aria-label': uiText('priority') },
    });

    for (const opt of PRIORITY_LEVELS) {
      const btn = pop.createEl('button', {
        cls: 'abyss-priority-option',
        attr: { 'data-priority': opt.value, role: 'option' },
      });
      btn.createSpan({ cls: 'abyss-priority-option-check' });
      renderPriorityFlag(btn, opt.value);
      btn.createSpan({ cls: 'abyss-priority-option-label', text: priorityLabel(opt.value) });
      btn.addEventListener('click', () => {
        const previous = shownPriority(anchor, currentTask);
        applyPriorityChipPresentation(anchor, opt.value);
        this.#removeAnchoredSurface(pop);
        runAsyncAction(this.#commitPriorityChoice(anchor, currentTask, opt.value, previous));
      });
    }
    markPriorityOptions(pop, shownPriority(anchor, task));
    this.positionAnchoredSurface(pop, anchor, 'below-start');
    this.#dismissMenuOnOutsideClick(pop, anchor, undefined, {
      onReorder: (proof) => {
        currentTask = proof.successor(currentTask) ?? currentTask;
      },
    });
    pop
      .querySelector<HTMLElement>('.abyss-priority-option.is-active')
      ?.focus({ preventScroll: true });
  }

  /**
   * Writes a chosen priority; a failure or a refusal puts back the priority the chip showed. A
   * popover opened again while the write was pending marks that priority again, and focus stays.
   */
  async #commitPriorityChoice(
    chip: HTMLElement,
    task: TaskLike,
    priority: TaskPriority,
    previous: string,
  ): Promise<void> {
    const result = await this.#commands.updatePriority(task, priority);
    if (result.type === 'ok' || !chip.isConnected) return;
    applyPriorityChipPresentation(chip, previous);
    const popover = this.#host.root().querySelector<HTMLElement>('.abyss-priority-popover');
    if (popover !== null) markPriorityOptions(popover, previous);
  }

  positionAnchoredSurface(
    popover: HTMLElement,
    anchor: HTMLElement,
    preferred: 'below-start' | 'below-end' | 'replace',
  ): void {
    this.#anchoredSurfaceCleanups.get(popover)?.();
    const ownerDocument = this.#host.root().ownerDocument;
    const ownerWindow = ownerDocument.defaultView;
    const overlay = anchor.closest('.abyss-modal');
    let disposed = false;
    const position = (): void => {
      if (disposed) return;
      if (preferred === 'replace') this.#placeTagSurface(popover, anchor);
      else this.#placeAnchoredSurface(popover, anchor, preferred);
    };
    position();
    const listen = (method: 'addEventListener' | 'removeEventListener'): void => {
      ownerWindow?.[method]('resize', position);
      ownerWindow?.[method]('scroll', position);
      ownerDocument[method]('scroll', position, true);
      if (preferred === 'replace') {
        ownerWindow?.[method]('keyboardWillShow', position);
        ownerWindow?.[method]('keyboardDidShow', position);
        ownerWindow?.visualViewport?.[method]('resize', position);
        ownerWindow?.visualViewport?.[method]('scroll', position);
      }
    };
    listen('addEventListener');
    // A surface changes size once it is placed (the inspector's scrollbar goes, its content
    // wraps), so every anchored surface is placed again when it or its surroundings resize. The
    // observer places it on the next frame: a placement inside its callback resizes what it
    // observes again, which the browser reports as a ResizeObserver loop.
    let frame: number | undefined;
    const schedule = (): void => {
      if (disposed || frame !== undefined || ownerWindow === null) return;
      frame = ownerWindow.requestAnimationFrame(() => {
        frame = undefined;
        position();
      });
    };
    const ResizeObserver = ownerWindow?.ResizeObserver;
    const observer =
      typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : undefined;
    for (const element of new Set([
      popover,
      anchor,
      this.#host.root(),
      overlay,
      popover.offsetParent,
      ...popover.children,
    ])) {
      if (element !== null) observer?.observe(element);
    }
    const cleanup = (): void => {
      if (disposed) return;
      disposed = true;
      if (frame !== undefined) ownerWindow?.cancelAnimationFrame(frame);
      observer?.disconnect();
      listen('removeEventListener');
      if (this.#anchoredSurfaceCleanups.get(popover) === cleanup) {
        this.#anchoredSurfaceCleanups.delete(popover);
      }
    };
    this.#anchoredSurfaceCleanups.set(popover, cleanup);
  }

  #placeAnchoredSurface(
    popover: HTMLElement,
    anchor: HTMLElement,
    preferred: 'below-start' | 'below-end',
  ): void {
    const computed = popover.ownerDocument.defaultView?.getComputedStyle(popover);
    const geometry = {
      boundary: scrollportBoundary(this.#host.root()),
      anchor: anchor.getBoundingClientRect(),
      edgeGap: this.#cssLengthToPx(
        computed?.getPropertyValue('--abyss-popover-edge-gap') ?? '',
        popover,
        8,
      ),
      gap: this.#cssLengthToPx(
        computed?.getPropertyValue('--abyss-popover-anchor-gap') ?? '',
        popover,
        4,
      ),
    };
    if (popover.matches('.abyss-dep-search'))
      geometry.boundary = constrainDependencyPicker(popover, geometry);
    const floating = popover.getBoundingClientRect();
    const placement = anchoredPlacement({
      ...geometry,
      preferred,
      floating: {
        width: dimensionOrFallback(
          floating.width,
          popover.offsetWidth,
          finiteNonzeroOr(parseFloat(computed?.minWidth ?? ''), 160),
        ),
        height: dimensionOrFallback(floating.height, popover.offsetHeight, 0),
      },
    });
    this.#setSurfacePosition(popover, placement.top, placement.left);
    popover.dataset['side'] = placement.side;
  }

  #placeTagSurface(popover: HTMLElement, anchor: HTMLElement): void {
    const boundary = scrollportBoundary(this.#host.root());
    const rect = anchor.getBoundingClientRect();
    const computed = popover.ownerDocument.defaultView?.getComputedStyle(popover);
    const edgeGap = this.#cssLengthToPx(
      computed?.getPropertyValue('--abyss-popover-edge-gap') ?? '',
      popover,
      8,
    );
    const rtl = computed?.direction === 'rtl';
    // The floating tag editor must fit both the scrollport and the visible keyboard viewport.
    const viewport = textFieldViewport(popover, [
      anchor.closest('.abyss-inspector-meta') ?? this.#host.root(),
    ]);
    const start = Math.max(boundary.left, viewport.left) + edgeGap;
    const end = Math.min(boundary.right, viewport.right) - edgeGap;
    const available = Math.max(0, end - start);
    const inputWidth = Math.min(available, Math.max(rect.width, 160));
    const left = Math.max(
      start,
      Math.min(end - inputWidth, rtl ? rect.right - inputWidth : rect.left),
    );
    setPopoverLength(popover, 'width', inputWidth);
    const height = popover.offsetHeight;
    const top = Math.max(
      viewport.top + edgeGap,
      Math.min(rect.top, viewport.bottom - height - edgeGap),
    );
    this.#setSurfacePosition(popover, top, left);
    const dropdown = popover.querySelector<HTMLElement>('.abyss-tag-dropdown');
    if (dropdown === null) return;
    const above = top - viewport.top;
    const below = viewport.bottom - top - height;
    popover.dataset['side'] = above > below ? 'above' : 'below';
    setPopoverLength(dropdown, 'height', Math.max(0, Math.max(above, below) - 2 * edgeGap));
    const width = Math.min(
      Math.max(160, dropdown.scrollWidth + dropdown.offsetWidth - dropdown.clientWidth),
      available,
      240,
    );
    setPopoverLength(dropdown, 'width', width);
    const preferredLeft = rtl ? left + inputWidth - width : left;
    setPopoverLength(
      dropdown,
      'left',
      Math.max(start, Math.min(preferredLeft, end - width)) - left,
    );
  }

  #setSurfacePosition(popover: HTMLElement, top: number, left: number): void {
    // Convert viewport placement into the actual offset parent's padding box.
    const block = popover.offsetParent ?? this.#host.root();
    const rect = block.getBoundingClientRect();
    setPopoverLength(popover, 'top', top - rect.top - block.clientTop + block.scrollTop);
    setPopoverLength(popover, 'left', left - rect.left - block.clientLeft + block.scrollLeft);
  }

  #cssLengthToPx(value: string, relativeTo: HTMLElement, fallback: number): number {
    const trimmed = value.trim();
    if (trimmed === '') return fallback;
    if (trimmed.endsWith('px')) return parseFloat(trimmed);
    if (trimmed.endsWith('em')) {
      const parsedFontSize = parseFloat(
        relativeTo.ownerDocument.defaultView?.getComputedStyle(
          trimmed.endsWith('rem') ? relativeTo.ownerDocument.documentElement : relativeTo,
        ).fontSize ?? '',
      );
      const fontSize = finiteNonzeroOr(parsedFontSize, 16);
      return parseFloat(trimmed) * fontSize;
    }
    const numeric = parseFloat(trimmed);
    return Number.isFinite(numeric) ? numeric : fallback;
  }

  showTagInput(container: HTMLElement, task: TaskLike, anchor: HTMLElement): void {
    let currentTask = task;
    const existing = this.#host.root().querySelector<HTMLElement>('.abyss-tag-dropdown-wrap');
    if (existing != null) {
      this.#removeAnchoredSurface(existing);
      return;
    }
    const surface = showTagDropdown(
      container,
      collectTaskTags(
        this.#queries?.observedTags() ?? [],
        this.#settings ?? DEFAULT_SETTINGS,
        task.tags,
      ),
      (tag) => this.#getTagColor(tag),
      async (tags) => {
        const entry = this.#typedInput;
        if (entry?.surface === surface) entry.submitted = true;
        surface.addClass('is-submitting');
        try {
          const result = await this.#commands.addTags(currentTask, tags);
          if (result === 'failed') this.#resumeTypedInput(surface);
          return result;
        } catch (error) {
          this.#resumeTypedInput(surface);
          throw error;
        } finally {
          surface.removeClass('is-submitting');
        }
      },
      () => {
        this.#removeAnchoredSurface(surface);
      },
      { focus: false },
    );
    surface.addClass('abyss-tag-dropdown-anchored');
    anchor.addClass('abyss-chip-add--hidden');
    this.positionAnchoredSurface(surface, anchor, 'replace');
    const input = surface.querySelector<HTMLInputElement>('.abyss-tag-input');
    if (input !== null) {
      this.#typedInput = {
        surface,
        input,
        target: taskNodeRef(task),
        opener: anchor,
        openingFocusPending: false,
        submitted: false,
      };
    }
    this.#dismissMenuOnOutsideClick(
      surface,
      anchor,
      () => {
        this.#removeAnchoredSurface(surface);
      },
      {
        focusLeaveDelay: 200,
        onReorder: (proof) => {
          currentTask = proof.successor(currentTask) ?? currentTask;
          if (this.#typedInput?.surface === surface)
            this.#typedInput = { ...this.#typedInput, target: taskNodeRef(currentTask) };
        },
        onCleanup: () => {
          anchor.removeClass('abyss-chip-add--hidden');
          this.#releaseTypedInput(surface);
        },
      },
    );
    input?.focus();
  }

  #showTimePopover(anchor: HTMLElement, task: TaskLike): void {
    let currentTask = task;
    const already = this.#host.root().querySelector('.abyss-time-input');
    this.clearPopovers();
    if (already != null) return;

    const pop = this.#host.root().createDiv({
      cls: 'abyss-scroll-root abyss-popover abyss-time-popover abyss-popover-anchored',
      attr: { role: 'dialog', 'aria-label': uiText('setTime') },
    });

    const inputRow = pop.createDiv({ cls: 'abyss-popover-input-row' });
    const input = inputRow.createEl('input', {
      cls: 'abyss-time-input',
      attr: { type: 'time', value: task.planning.time ?? '' },
    });
    if (Platform.isIosApp) {
      const picker = { pop, anchor, inputRow, input };
      this.#bindIosPicker(picker, task, (submit) => {
        this.#renderIosTimeActions(picker, submit);
      });
      return;
    }
    this.#host.root().ownerDocument.defaultView?.setTimeout(() => {
      if (pop.isConnected) input.focus();
    }, 0);
    // The popover stays open while its write runs, so one keyboard value is written once.
    let written = false;
    const draft = bindSegmentedInputCommit({
      input,
      boundary: inputRow,
      commit: () => {
        if (written || input.validity.badInput) return;
        written = true;
        this.#finishPopoverUpdate(pop, this.#commands.updateTime(currentTask, input.value));
      },
    });

    this.#renderPopoverClear(inputRow, uiText('clearTime'), () => {
      draft.cancel();
      this.#finishPopoverUpdate(pop, this.#commands.updateTime(currentTask, ''));
    });

    this.positionAnchoredSurface(pop, anchor, 'below-start');
    this.#dismissMenuOnOutsideClick(pop, anchor, undefined, {
      focusLeaveDelay: 200,
      onReorder: (proof) => {
        currentTask = proof.successor(currentTask) ?? currentTask;
      },
      onCleanup: () => {
        draft.cancel();
      },
    });
  }

  // WebKit can fill an empty input on opening and change it after each wheel movement.
  // The native input holds the draft until Apply. Focus may leave the document for the picker.
  #bindIosPicker(
    { pop, anchor, input }: PlanningPickerElements,
    task: TaskLike,
    renderActions: (submit: SubmitPickerEdit) => void,
    onCleanup?: () => void,
  ): void {
    // A subtask row menu can edit a child while the inspector still displays its parent.
    const stack = this.#host.stack();
    const inspected = this.#host.taskOwner(stack[stack.length - 1] ?? task);
    const edited = this.#host.taskOwner(task);
    const entry = {
      surface: pop,
      opener: anchor,
      input,
      target: taskNodeRef(inspected.current ?? task),
      pickerOwner: inspected,
      openingFocusPending: false,
      submitted: false,
    };
    this.#typedInput = entry;
    const label = input.type === 'text' ? uiText('duration') : uiText('setDateLabel');
    input.setAttribute('aria-label', input.type === 'time' ? uiText('setTime') : label);
    renderActions((write) => {
      if (this.#typedInput !== entry || entry.submitted || !pop.isConnected) return;
      entry.submitted = true;
      if (this.focusIsNeutral() && anchor.isConnected) anchor.focus({ preventScroll: true });
      if (edited.current !== undefined) write(edited.current);
      this.#removeAnchoredSurface(pop);
    });
    const doc = pop.ownerDocument;
    const onFocusIn = (event: FocusEvent): void => {
      const target = event.target as Node;
      if (
        target !== doc.body &&
        target !== doc.documentElement &&
        target !== anchor &&
        !pop.contains(target)
      )
        this.#removeAnchoredSurface(pop);
    };
    doc.addEventListener('focusin', onFocusIn);
    this.positionAnchoredSurface(pop, anchor, 'below-start');
    this.#dismissMenuOnOutsideClick(pop, anchor, undefined, {
      onCleanup: () => {
        doc.removeEventListener('focusin', onFocusIn);
        this.#releaseTypedInput(pop);
        onCleanup?.();
      },
    });
    pop.tabIndex = -1;
    pop.focus({ preventScroll: true });
  }

  #renderIosTimeActions(
    { inputRow, input }: PlanningPickerElements,
    submit: SubmitPickerEdit,
  ): void {
    const apply = (clear: boolean): void => {
      const time = input.value;
      if (!clear && (!input.validity.valid || (time !== '' && time.length !== 5))) return;
      submit((current) => {
        if (clear || pickerFieldEdited(input, clear))
          runAsyncAction(
            this.#commands.executePlanningPatch(current, {
              time:
                clear || time === '' ? { type: 'clear' } : { type: 'set', value: localTime(time) },
            }),
          );
      });
    };
    this.#renderPopoverClear(inputRow, uiText('clearTime'), () => {
      apply(true);
    });
    renderPickerApply(inputRow, uiText('applyTime'), () => {
      apply(false);
    });
  }

  #createDurationInput(
    popover: HTMLElement,
    task: TaskSnapshot,
  ): { row: HTMLElement; input: HTMLInputElement } {
    const row = popover.createDiv({ cls: 'abyss-popover-input-row' });
    const input = row.createEl('input', {
      cls: 'abyss-duration-input',
      attr: {
        type: 'text',
        placeholder: DURATION_INPUT_EXAMPLE,
        'aria-label': uiText('duration'),
        value:
          task.planning.duration == null ? '' : formatDurationFromMinutes(task.planning.duration),
      },
    });
    return { row, input };
  }

  #showDurationPopover(anchor: HTMLElement, task: TaskSnapshot): void {
    const already = this.#host.root().querySelector('.abyss-duration-input');
    this.clearPopovers();
    if (already !== null) return;
    const pop = this.#host.root().createDiv({
      cls: 'abyss-scroll-root abyss-popover abyss-time-popover abyss-popover-anchored',
      attr: { role: 'dialog', 'aria-label': uiText('duration') },
    });
    const { row: inputRow, input } = this.#createDurationInput(pop, task);
    input.addEventListener('input', () => {
      input.setCustomValidity('');
    });
    if (Platform.isIosApp) {
      this.#bindIosPicker({ pop, anchor, inputRow, input }, task, (submit) => {
        const apply = (clear: boolean): void => {
          if (clear) input.value = '';
          const patch = durationPatch(input, clear);
          if (patch === undefined) return;
          submit((current) => {
            if (patch.duration !== undefined)
              runAsyncAction(this.#commands.executePlanningPatch(current, patch));
          });
        };
        this.#renderPopoverClear(inputRow, uiText('clearDuration'), () => {
          apply(true);
        });
        renderPickerApply(inputRow, uiText('apply'), () => {
          apply(false);
        });
      });
      return;
    }
    const owner = this.#host.taskOwner(task);
    let armed = true;
    const save = (clear: boolean): void => {
      const current = owner.current;
      if (!armed || current === undefined || !('source' in current)) return;
      if (clear) input.value = '';
      const patch = durationPatch(input, clear);
      if (patch === undefined) return;
      armed = false;
      const duration = patch.duration;
      if (duration === undefined) {
        this.#removeAnchoredSurface(pop);
        return;
      }
      this.#finishPopoverUpdate(
        pop,
        duration.type === 'clear'
          ? this.#commands.clearDuration(current)
          : this.#commands.updateDuration(current, duration.value),
      );
    };
    input.addEventListener('change', () => {
      save(false);
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        save(false);
      }
    });
    this.#renderPopoverClear(inputRow, uiText('clearDuration'), () => {
      save(true);
    });
    this.positionAnchoredSurface(pop, anchor, 'below-start');
    this.#dismissMenuOnOutsideClick(pop, anchor, undefined, {
      focusLeaveDelay: 200,
      onCleanup: () => {
        armed = false;
      },
    });
    input.focus();
  }

  #finishPopoverUpdate(popover: HTMLElement, update: Promise<void>): void {
    runAsyncAction(
      update.then(() => {
        this.#removeAnchoredSurface(popover);
      }),
    );
  }

  #renderPopoverClear(row: HTMLElement, label: string, action: () => void): void {
    const button = row.createEl('button', {
      cls: 'abyss-popover-clear-icon-btn',
      attr: { 'aria-label': label },
    });
    setIcon(button, 'x');
    button.addEventListener('mousedown', (event) => {
      event.preventDefault();
    });
    button.addEventListener('click', action);
  }

  #rowMenuCleanup: (() => void) | undefined;

  renderRowContextMenu(event: MouseEvent, task: TaskLike, anchor: HTMLElement): () => void {
    this.#rowMenuCleanup?.();
    const target = taskNodeRef(task);
    const menu = createTaskContextMenu({
      aiContext: this.#host.aiContext,
      node: task,
      target,
      anchor,
      statusRegistry: this.#statusRegistry,
      pinnedTags: this.#settings?.pinnedTags ?? [],
      timeTracking: this.#timeTracking,
      actions: {
        toggleDue: async (date) => {
          await this.#commands.executePlanningPatch(task, {
            due: task.planning.due === date ? { type: 'clear' } : { type: 'set', value: date },
          });
        },
        patchTags: async (add, remove) => {
          await this.#commands.executePlanningPatch(task, { tags: { add, remove } });
        },
        setStatus: (symbol) => this.#commands.setStatus(task, symbol),
        setPriority: (priority) => this.#commands.updatePriority(task, priority),
        openDatePicker: (opener) => {
          this.#showDatePopover(opener, task, 'due', task.planning.scheduled);
        },
        openTagPicker: () => {
          new TagPickerModal(
            this.#app,
            (tag) => this.#getTagColor(tag),
            new Set(task.tags),
            new Set(),
            collectTaskTags(
              this.#queries?.observedTags() ?? [],
              this.#settings ?? DEFAULT_SETTINGS,
              task.tags,
            ),
            (add, remove) => {
              runAsyncAction(this.#commands.executePlanningPatch(task, { tags: { add, remove } }));
            },
            this.#interactionOwnership,
          ).open();
        },
        openRecurrenceEditor: (opener) => {
          this.#showRecurrencePopover(opener, task, this.#recurrenceStackFor(task));
        },
        openInNote: () => {
          const root = this.#host.stack()[0];
          if (root !== undefined && 'source' in root)
            runAsyncAction(openInFile(this.#app, root, taskNodeLine(root, task)));
        },
        promote: () => this.#commands.promoteSubtask(task),
        archive: async () => {
          if (target.type === 'task') await this.#commands.archiveRootTask(target.ref);
        },
        delete: () => this.#commands.deleteTask(task),
      },
    });
    const token = this.#interactionOwnership.acquire({ blocksShortcuts: true });
    const close = (): void => {
      menu.hide();
      token.release();
      if (this.#rowMenuCleanup === close) this.#rowMenuCleanup = undefined;
    };
    this.#rowMenuCleanup = close;
    menu.onHide(() => {
      token.release();
      if (this.#rowMenuCleanup === close) this.#rowMenuCleanup = undefined;
    });
    showMenuAtMouseEventWithFocus(menu, event);
    return close;
  }

  #addAiContextMenuItem(menu: HTMLElement, contextTarget: TaskNodeRef): void {
    const add = this.#host.aiContext?.();
    if (add !== undefined) {
      this.#createContextMenuItem(menu, 'abyss-context-item', aiContextLabel(), () => {
        this.#removeAnchoredSurface(menu);
        add([contextTarget]);
      });
      this.#createContextMenuSeparator(menu);
    }
  }

  renderContextMenu(task: TaskLike, anchor: HTMLElement): void {
    const existing = this.#host.root().querySelector<HTMLElement>('.abyss-task-context-menu');
    if (existing != null) {
      this.#removeAnchoredSurface(existing);
      return;
    }
    // Close any other open context menus
    this.#host
      .root()
      .querySelectorAll<HTMLElement>('.abyss-context-menu')
      .forEach((element) => {
        this.#removeAnchoredSurface(element);
      });

    const menu = this.#host.root().createDiv({
      cls: 'abyss-scroll-root abyss-context-menu abyss-task-context-menu abyss-popover-anchored',
      attr: { role: 'menu', 'aria-label': uiText('taskActions') },
    });

    const editRepeat = this.#createContextMenuItem(
      menu,
      'abyss-context-item',
      uiText('editRepeatLabel'),
      () => {
        this.#removeAnchoredSurface(menu);
        this.#showRecurrencePopover(anchor, task, this.#recurrenceStackFor(task));
      },
    );

    this.#addTrackingMenuItem(menu, task);
    const contextTarget = taskNodeRef(task);
    const contextOwner = this.#host.taskOwner(task);
    this.#createContextMenuSeparator(menu);
    this.#addAiContextMenuItem(menu, contextTarget);
    this.#createContextMenuItem(menu, 'abyss-context-item', uiText('openInNote'), () => {
      this.#removeAnchoredSurface(menu);
      const root = this.#host.stack()[0];
      if (root != null && 'source' in root)
        runAsyncAction(openInFile(this.#app, root, taskNodeLine(root, task)));
    });
    if (this.#host.showInTaskList !== undefined)
      this.#createContextMenuItem(menu, 'abyss-context-item', uiText('showInTaskList'), () => {
        this.#removeAnchoredSurface(menu);
        if (
          contextOwner.current !== undefined &&
          sameTaskNodeRef(taskNodeRef(contextOwner.current), contextTarget)
        )
          this.#host.showInTaskList?.(contextOwner.current);
      });
    this.#createContextMenuSeparator(menu);
    if (contextTarget.type === 'task') {
      this.#createContextMenuItem(menu, 'abyss-context-item', uiText('archive'), () => {
        this.#removeAnchoredSurface(menu);
        runAsyncAction(this.#commands.archiveRootTask(contextTarget.ref));
      });
    }
    if (contextTarget.type === 'subtask') {
      this.#createContextMenuItem(menu, 'abyss-context-item', uiText('makeIndependentTask'), () => {
        this.#removeAnchoredSurface(menu);
        runAsyncAction(this.#commands.promoteSubtask(task));
      });
    }
    this.#createContextMenuItem(
      menu,
      'abyss-context-item abyss-context-danger',
      taskNodeRef(task).type === 'subtask' ? uiText('deleteSubTask') : uiText('deleteTask'),
      () => {
        this.#removeAnchoredSurface(menu);
        runAsyncAction(this.#commands.deleteTask(task));
      },
    );

    this.positionAnchoredSurface(menu, anchor, 'below-end');
    this.#dismissMenuOnOutsideClick(menu, anchor, undefined, {
      onReorder: () => {
        this.#removeAnchoredSurface(menu);
      },
    });
    editRepeat.focus({ preventScroll: true });
  }

  /**
   * Start or pause the timer on the node the menu belongs to, which is the task or the sub-task
   * the inspector is showing. A finished node can still pause an entry it already owns.
   *
   * There is no forecast guard here, unlike the card menus: the inspector selection is a node the
   * index holds, never a projected calendar occurrence, so every node reaching this menu has a
   * line to write to.
   */
  #addTrackingMenuItem(menu: HTMLElement, task: TaskLike): void {
    const tracking = this.#timeTracking;
    if (tracking === undefined) return;
    const running = ownTimerRunning(task);
    if (!running && (task.status === 'done' || task.status === 'cancelled')) return;
    const target = this.#host.trackingNode()?.ref ?? taskNodeRef(task);
    this.#createContextMenuItem(
      menu,
      'abyss-context-item',
      running ? uiText('pauseTracking') : uiText('startTracking'),
      () => {
        this.#removeAnchoredSurface(menu);
        runAsyncAction(
          running ? tracking.actions.pause(target) : tracking.actions.start(target),
          uiText('couldNotChangeTimeTracking'),
        );
      },
    );
  }

  #recurrenceStackFor(task: TaskLike): readonly TaskLike[] {
    const root = this.#host.stack()[0];
    const target = taskNodeRef(task);
    if (root == null || !('source' in root)) return [];
    return this.#host.rebuildPlanningTargetStack(root, target);
  }

  /**
   * Registers an anchored surface's dismissal (outside click, Escape, focus departure) and records
   * its opener, so a close or a rebuild can return focus to it.
   */
  #dismissMenuOnOutsideClick(
    menu: HTMLElement,
    anchor: HTMLElement,
    dismissSurface: () => void = () => {
      this.#removeAnchoredSurface(menu);
    },
    options: {
      focusLeaveDelay?: number;
      onCleanup?: () => void;
      onReorder?: (proof: OwnedTaskSelectionProof) => void;
    } = {},
  ): void {
    const ownerDocument = this.#host.root().ownerDocument;
    const ownerWindow = ownerDocument.defaultView;
    const placementCleanup = this.#anchoredSurfaceCleanups.get(menu);
    let listening = false;
    let cleaned = false;
    let focusLeaveTimer: number | undefined;
    anchor.setAttribute('aria-expanded', 'true');
    const dismissOnOutsideClick = (e: MouseEvent): void => {
      if (!menu.contains(e.target as Node) && e.target !== anchor) {
        dismissSurface();
      }
    };
    const dismiss = (): void => {
      dismissSurface();
      if (anchor.isConnected && anchor.ownerDocument === ownerDocument)
        anchor.focus({ preventScroll: true });
    };
    const ownershipToken = this.#interactionOwnership.acquire({
      blocksShortcuts: true,
      dismiss: { element: menu, close: dismiss },
    });
    const dismissOnEscape = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || isImeOwnedEvent(e)) return;
      e.preventDefault();
      e.stopPropagation();
      dismiss();
    };
    const dismissAfterFocusLeaves = (): void => {
      if (options.focusLeaveDelay === undefined) return;
      if (focusLeaveTimer !== undefined) ownerWindow?.clearTimeout(focusLeaveTimer);
      focusLeaveTimer = ownerWindow?.setTimeout(() => {
        focusLeaveTimer = undefined;
        const activeElement = ownerDocument.activeElement;
        if (!menu.contains(activeElement) && activeElement !== anchor) dismissSurface();
      }, options.focusLeaveDelay);
    };
    ownerDocument.addEventListener('keydown', dismissOnEscape, true);
    if (options.focusLeaveDelay !== undefined) {
      menu.addEventListener('focusout', dismissAfterFocusLeaves);
    }
    let registrationTimer = ownerWindow?.setTimeout(() => {
      registrationTimer = undefined;
      ownerDocument.addEventListener('click', dismissOnOutsideClick, true);
      listening = true;
    }, 0);
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      placementCleanup?.();
      clearOptionalTimer(ownerWindow, registrationTimer);
      clearOptionalTimer(ownerWindow, focusLeaveTimer);
      if (listening) ownerDocument.removeEventListener('click', dismissOnOutsideClick, true);
      ownerDocument.removeEventListener('keydown', dismissOnEscape, true);
      if (options.focusLeaveDelay !== undefined) {
        menu.removeEventListener('focusout', dismissAfterFocusLeaves);
      }
      anchor.setAttribute('aria-expanded', 'false');
      ownershipToken.release();
      options.onCleanup?.();
      if (this.#anchoredSurfaceCleanups.get(menu) === cleanup) {
        this.#anchoredSurfaceCleanups.delete(menu);
        this.#surfaceOpeners.delete(menu);
      }
    };
    this.#anchoredSurfaceCleanups.set(menu, cleanup);
    this.#surfaceOpeners.set(menu, { anchor, onReorder: options.onReorder });
  }

  registerStatusMarker(marker: HTMLElement, task: TaskLike): void {
    this.#dependencyStatusMarkers.set(marker, {
      owner: this.#host.taskOwner(task),
      symbol: task.statusSymbol,
      priority: task.priority,
      definition: this.#statusRegistry.bySymbol(task.statusSymbol),
    });
  }
  #refreshPickerTarget(): void {
    // Metadata rendering checks the previous revision first. Adopt the new revision once that render finishes.
    const entry = this.#typedInput;
    if (entry?.pickerOwner?.current !== undefined)
      entry.target = taskNodeRef(entry.pickerOwner.current);
  }

  updateTaskOwners(proof?: OwnedTaskSelectionProof): void {
    this.#refreshPickerTarget();
    if (proof?.reordersSubtasks === true)
      for (const { onReorder } of this.#surfaceOpeners.values()) onReorder?.(proof);
    this.#refreshMarkerIcons();
  }
  #refreshMarkerIcons(): void {
    for (const [marker, state] of this.#dependencyStatusMarkers) {
      const task = state.owner.current;
      if (task === undefined || !marker.isConnected) {
        this.#dependencyStatusMarkers.delete(marker);
        continue;
      }
      const definition = this.#statusRegistry.bySymbol(task.statusSymbol);
      if (
        state.definition === definition &&
        state.symbol === task.statusSymbol &&
        state.priority === task.priority
      )
        continue;
      state.definition = definition;
      state.symbol = task.statusSymbol;
      state.priority = task.priority;
      updateStatusMarker(marker, { task, registry: this.#statusRegistry });
    }
  }

  refreshStatusMarkers(isBlocked: (task: TaskLike) => boolean): void {
    for (const [marker, { owner }] of this.#dependencyStatusMarkers) {
      const current = owner.current;
      if (current !== undefined) setStatusMarkerCompletionBlocked(marker, isBlocked(current));
    }
  }
  openDependencyStatusMenu(event: MouseEvent, task: TaskLike): void {
    this.closeDependencyStatusMenu();
    this.#dependencyStatusMenu = this.openStatusMenu(event, task);
  }
  clearRecurrenceIntent(): void {
    this.#recurrenceIntent = undefined;
  }
  releasePlacement(surface: HTMLElement): void {
    this.#anchoredSurfaceCleanups.get(surface)?.();
  }
  consumeRecurrenceDraft(): void {
    const editor = this.#recurrenceDraftEditor;
    if (editor !== undefined) this.#removeAnchoredSurface(editor.surface);
  }

  #hasRecurrenceDraftFor(target: TaskNodeRef): boolean {
    const editor = this.#recurrenceDraftEditor;
    return (
      editor !== undefined && editor.surface.isConnected && sameTaskNodeRef(editor.target, target)
    );
  }

  restoreRecurrenceDraft(
    draft: Extract<RightPanelDraftState, { kind: 'recurrence-editor' }>,
    task: TaskLike,
    stack: readonly TaskLike[],
  ): { anchorFound: boolean; focus: HTMLElement | undefined } {
    const intent = this.#recurrenceIntent;
    const anchor = this.#planningControl(intent?.key ?? 'repeat');
    if (anchor === undefined) return { anchorFound: false, focus: undefined };
    let editor = this.#recurrenceDraftEditor;
    if (!this.#hasRecurrenceDraftFor(draft.target)) {
      this.#showRecurrencePopover(anchor, task, stack, { intent });
      editor = this.#recurrenceDraftEditor;
    }
    if (editor == null) return { anchorFound: true, focus: undefined };
    if (JSON.stringify(editor.handle.captureDraftState()) !== JSON.stringify(draft.editor))
      editor.handle.restoreDraftState(draft.editor);
    return {
      anchorFound: true,
      focus: draft.hadFocus
        ? (editor.surface.querySelector<HTMLElement>(':focus') ?? undefined)
        : undefined,
    };
  }
}
