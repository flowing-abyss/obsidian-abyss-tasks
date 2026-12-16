import { setIcon } from 'obsidian';
import { uiText } from '../../languages/messages';
import {
  groupTrackedDays,
  localDayStartMs,
  openTimersExtraMs,
  recentTrackingWindow,
  resumeTarget,
  shiftLocalDayStartMs,
  type TaskNodeRef,
  type TaskQueryApi,
  type TimeTrackingQueryApi,
  type TrackedDay,
  type TrackedDayRow,
  type TrackedEntry,
} from '../../tasks';
import {
  createControlName,
  writeAttribute,
  writeClass,
  writeText,
  writeTooltip,
} from '../guardedDomWrites';
import type { InteractionOwnershipPort } from '../interactionOwnership';
import { runAsyncAction } from '../runAsyncAction';
import {
  formatTrackedDuration,
  staleTrackingQuestion,
  type TrackedTimeContext,
} from './formatTracked';
import { showTrackedTasksPopover, type TrackedTasksPopoverHandle } from './TrackedTasksPopover';
import type { TrackingActions } from './trackingActions';
import type { TrackingTicker } from './TrackingTicker';

export interface RailTrackingWidgetOptions {
  /** The element the rail keeps alive across its own renders, which the widget fills. */
  readonly host: HTMLElement;
  readonly popoverOwner: HTMLElement;
  readonly boundary: HTMLElement;
  readonly queries: TimeTrackingQueryApi & Pick<TaskQueryApi, 'subscribe'>;
  readonly ticker: TrackingTicker;
  readonly actions: TrackingActions;
  readonly openTask: (target: TaskNodeRef) => void;
  readonly context: () => TrackedTimeContext;
  readonly win: Window;
  /** Passed to the tracked tasks list, which holds the panel shortcuts while it is open. */
  readonly ownership?: InteractionOwnershipPort | undefined;
}

export interface RailTrackingWidgetHandle {
  destroy(): void;
}

const noResumeTitle = (): string => uiText('theLastTrackedTaskIsAlreadyFinished');
const taskTitle = (): string => uiText('trackedOnThisTaskToday');
const NO_OPEN_STARTS: readonly number[] = Object.freeze([]);

/**
 * The rail is 48px wide and the number has to hold `23h 59m` inside it, so the units are bound with
 * a thin space here and nowhere else. The accessible name keeps the ordinary space, because that is
 * the label a reader hears rather than the one the rail has room for.
 */
function railNumber(label: string): string {
  return label.replace(' ', '\u2009');
}

interface WidgetElements {
  readonly toggle: HTMLButtonElement;
  readonly task: HTMLButtonElement;
  readonly toggleName: HTMLElement;
  readonly taskName: HTMLElement;
}

/**
 * Everything a tick repaints from, so a second never asks the index anything. The totals are read
 * at the instant `anchorMs` names, and the open timer is the only thing that can have moved since.
 */
interface WidgetModel {
  readonly anchorMs: number;
  /** The local day the totals belong to, which is what a rollover changes. */
  readonly dayStartMs: number;
  /** The window as the index handed it over, kept so an unrelated change can be recognised. */
  readonly entries: readonly TrackedEntry[];
  readonly days: readonly TrackedDay[];
  /** The node the widget speaks for: the running one, else the one tracked most recently. */
  readonly current: TrackedEntry | undefined;
  readonly runningCount: number;
  readonly taskBaseMs: number;
  /** Every timer still open on the current node, so the number adds all of them. */
  readonly taskOpenStartsMs: readonly number[];
  /** When the open timer began counting towards today, absent while nothing runs. */
  readonly openSinceMs: number | undefined;
  readonly empty: boolean;
}

/** One mounted widget: its elements, the totals it paints from, and the popover it owns. */
interface WidgetSession {
  readonly options: RailTrackingWidgetOptions;
  elements: WidgetElements | undefined;
  popover: TrackedTasksPopoverHandle | undefined;
  model: WidgetModel | undefined;
  icon: 'play' | 'pause' | undefined;
  /** The local day the pending rollover was scheduled for, with the timer that will announce it. */
  midnight: { readonly dayStartMs: number; readonly id: number } | undefined;
  /**
   * The active entries of the last tick, so an emit carrying a new set is recognised as the shared
   * ticker's own index notification and left to `refresh`, which is repainting anyway.
   */
  active: readonly TrackedEntry[] | undefined;
  unsubscribeIndex: () => void;
  unsubscribeTick: () => void;
  destroyed: boolean;
}

/** A finished task cannot be picked up again, so it is no resume target at all. */
function resumable(entry: TrackedEntry | undefined): boolean {
  return entry !== undefined && entry.status !== 'done' && entry.status !== 'cancelled';
}

/** Today's grouping, which the newest day is only while the window actually ends on it. */
function todayOf(days: readonly TrackedDay[], todayStartMs: number): TrackedDay | undefined {
  const newest = days[0];
  return newest?.dayStartMs === todayStartMs ? newest : undefined;
}

/** The current node's row of today, which it does not have until it has tracked something. */
function currentTodayRow(
  today: TrackedDay | undefined,
  current: TrackedEntry | undefined,
): TrackedDayRow | undefined {
  if (today === undefined || current === undefined) return undefined;
  return today.rows.find((row) => row.key === current.address);
}

/** When the open timer began counting towards today, absent while nothing runs. */
function openTimerSinceMs(
  current: TrackedEntry | undefined,
  todayStartMs: number,
): number | undefined {
  const { entry } = current ?? {};
  if (entry?.state !== 'running' || entry.startMs === undefined) return undefined;
  return Math.max(entry.startMs, todayStartMs);
}

/** The span the index is asked for, the day count it is grouped into, and the day it ends on. */
interface TrackingWindow {
  readonly fromMs: number;
  readonly toMs: number;
  readonly days: number;
  readonly todayStartMs: number;
}

/** One reading of the clock as the span, the grouping and the day every refresh works against. */
function trackingWindow(context: TrackedTimeContext): TrackingWindow {
  const { nowMs, offsetAt } = context;
  return {
    ...recentTrackingWindow(nowMs, offsetAt),
    todayStartMs: localDayStartMs(nowMs, offsetAt),
  };
}

/**
 * Whether the index handed back the very same entries. Every `TrackedEntry` is rebuilt only when
 * its own file is reindexed, so identity across the window is exactly the question "did anything
 * that shows here actually change", answered without regrouping a single day.
 */
function sameEntries(left: readonly TrackedEntry[], right: readonly TrackedEntry[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((entry, index) => entry === right[index]);
}

/** The seven-day window of entries, grouped into days and reduced to the one number on the rail. */
function readModel(
  context: TrackedTimeContext,
  entries: readonly TrackedEntry[],
  window: TrackingWindow,
): WidgetModel {
  const { nowMs, offsetAt } = context;
  const { todayStartMs } = window;
  const days = groupTrackedDays(entries, { nowMs, offsetAt, days: window.days });
  const today = todayOf(days, todayStartMs);
  const current = resumeTarget(entries);
  const currentRow = currentTodayRow(today, current);
  return {
    anchorMs: nowMs,
    dayStartMs: todayStartMs,
    entries,
    days,
    current,
    runningCount: today?.rows.filter((row) => row.running).length ?? 0,
    taskBaseMs: currentRow?.trackedMs ?? 0,
    taskOpenStartsMs: currentRow?.openStartsMs ?? NO_OPEN_STARTS,
    openSinceMs: openTimerSinceMs(current, todayStartMs),
    empty: entries.length === 0,
  };
}

/** What the open timers have added since the totals were read, which is all a second can change. */
function extraSince(model: WidgetModel, openStartsMs: readonly number[], nowMs: number): number {
  return openTimersExtraMs(openStartsMs, model.anchorMs, nowMs);
}

/** What the toggle will do next, or why there is nothing left for it to pick up. */
function toggleLabel(model: WidgetModel, running: boolean, blocked: boolean): string {
  if (blocked || model.current === undefined) return noResumeTitle();
  return `${running ? uiText('pause') : uiText('resume')} ${model.current.title}`;
}

/** The question a timer left running half a day earns, asked on the control that would stop it. */
function toggleQuestion(model: WidgetModel, context: TrackedTimeContext): string | undefined {
  const startMs = model.current?.entry.startMs;
  if (model.openSinceMs === undefined || startMs === undefined) return undefined;
  return staleTrackingQuestion(startMs, context);
}

function paintToggle(
  session: WidgetSession,
  view: WidgetElements,
  model: WidgetModel,
  context: TrackedTimeContext,
): void {
  const running = model.openSinceMs !== undefined;
  const wanted = running ? 'pause' : 'play';
  if (session.icon !== wanted) {
    setIcon(view.toggle, wanted);
    session.icon = wanted;
  }
  const blocked = !running && !resumable(model.current);
  const label = toggleLabel(model, running, blocked);
  const question = toggleQuestion(model, context);
  writeText(view.toggleName, label);
  // The question replaces the tooltip but never the accessible name, so a reader still hears which
  // task the control acts on.
  writeTooltip(view.toggle, question ?? label);
  writeClass(session.options.host, 'is-stale', question !== undefined);
  if (view.toggle.disabled !== blocked) view.toggle.disabled = blocked;
}

/** One frame from one reading of the clock, so the number and the toggle cannot disagree. */
function paint(session: WidgetSession, context: TrackedTimeContext): void {
  const view = session.elements;
  const model = session.model;
  if (view === undefined || model === undefined) return;
  const task = formatTrackedDuration(
    model.taskBaseMs + extraSince(model, model.taskOpenStartsMs, context.nowMs),
  );
  const multiple = model.runningCount > 1;
  const title = multiple
    ? uiText('showValueRunningTasks', { runningCount: model.runningCount })
    : taskTitle();
  writeText(
    view.task,
    multiple ? uiText('valueActive', { runningCount: model.runningCount }) : railNumber(task),
  );
  writeTooltip(view.task, title);
  writeText(view.taskName, multiple ? title : `${title}, ${task}`);
  writeClass(session.options.host, 'is-tracking', model.openSinceMs !== undefined);
  paintToggle(session, view, model, context);
}

function toggleTracking(session: WidgetSession): void {
  const model = session.model;
  if (model === undefined) return;
  const { actions } = session.options;
  const { current } = model;
  if (current === undefined) return;
  if (model.openSinceMs !== undefined) {
    runAsyncAction(actions.pause(current.target), uiText('couldNotChangeTimeTracking'));
    return;
  }
  if (!resumable(current)) return;
  runAsyncAction(actions.start(current.target), uiText('couldNotChangeTimeTracking'));
}

function openDays(session: WidgetSession, view: WidgetElements): void {
  if (session.popover !== undefined) {
    session.popover.close();
    return;
  }
  session.popover = showTrackedTasksPopover({
    owner: session.options.popoverOwner,
    anchor: view.task,
    boundary: session.options.boundary,
    days: () => session.model?.days ?? [],
    openExtraMs: (openStartsMs) =>
      session.model === undefined
        ? 0
        : extraSince(session.model, openStartsMs, session.options.context().nowMs),
    context: session.options.context,
    actions: session.options.actions,
    openTask: session.options.openTask,
    ownership: session.options.ownership,
    onClose: (restoreFocus) => {
      session.popover = undefined;
      writeAttribute(view.task, 'aria-expanded', 'false');
      if (restoreFocus && view.task.isConnected) view.task.focus({ preventScroll: true });
    },
  });
  writeAttribute(view.task, 'aria-expanded', 'true');
}

/**
 * A control and a number, with a hairline under them so nothing of the widget touches Settings.
 *
 * The toggle is not a rail button: a mode button is the heaviest thing on the rail and this one
 * speaks for a single task, so it carries only its own quiet class and never the filled active
 * style. The number is the way into the tracked list, which is where a task is opened from.
 */
function createElements(session: WidgetSession): WidgetElements {
  const { host } = session.options;
  const toggle = host.createEl('button', {
    cls: 'abyss-rail-tracking-toggle',
    attr: { type: 'button' },
  });
  const task = host.createEl('button', {
    cls: 'abyss-rail-tracking-task',
    attr: {
      type: 'button',
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
    },
  });
  host.createSpan({ cls: 'abyss-rail-tracking-rule', attr: { 'aria-hidden': 'true' } });
  const view: WidgetElements = {
    toggle,
    task,
    toggleName: createControlName(toggle, host),
    taskName: createControlName(task, host),
  };
  toggle.addEventListener('click', (event) => {
    event.stopPropagation();
    toggleTracking(session);
  });
  task.addEventListener('click', (event) => {
    event.stopPropagation();
    openDays(session, view);
  });
  return view;
}

/** A rail with nothing to report looks exactly as it did before time tracking existed. */
function clearWidget(session: WidgetSession): void {
  session.popover?.close(false);
  session.elements = undefined;
  session.icon = undefined;
  session.options.host.empty();
  session.options.host.hidden = true;
  writeClass(session.options.host, 'is-tracking', false);
  writeClass(session.options.host, 'is-stale', false);
}

/** One timer per local day, which is the only thing that moves a total without an index event. */
function scheduleMidnight(session: WidgetSession, context: TrackedTimeContext): void {
  const { nowMs, offsetAt } = context;
  const dayStartMs = localDayStartMs(nowMs, offsetAt);
  if (session.midnight?.dayStartMs === dayStartMs) return;
  const { win } = session.options;
  if (session.midnight !== undefined) win.clearTimeout(session.midnight.id);
  const nextMs = shiftLocalDayStartMs(dayStartMs, 1, offsetAt);
  const id = win.setTimeout(
    () => {
      session.midnight = undefined;
      refresh(session);
    },
    Math.max(0, nextMs - nowMs),
  );
  session.midnight = { dayStartMs, id };
}

function refresh(session: WidgetSession): void {
  if (session.destroyed) return;
  const context = session.options.context();
  const window = trackingWindow(context);
  const entries = session.options.queries.entriesOverlapping(window.fromMs, window.toMs);
  const previous = session.model;
  // Most index events come from a file this window never shows. Reading it back identical is the
  // whole answer, so the days are not regrouped and the open list is not rebuilt under the reader.
  if (previous?.dayStartMs === window.todayStartMs && sameEntries(previous.entries, entries)) {
    scheduleMidnight(session, context);
    return;
  }
  const model = readModel(context, entries, window);
  session.model = model;
  if (model.empty) {
    clearWidget(session);
    scheduleMidnight(session, context);
    return;
  }
  session.options.host.hidden = false;
  session.elements ??= createElements(session);
  paint(session, context);
  session.popover?.update();
  scheduleMidnight(session, context);
}

/**
 * The always-visible face of time tracking: what is running and how long today's task has taken.
 * The day's own total lives in the heading of the list the number opens.
 *
 * The seven-day window is regrouped only when the index reports a change or the local day rolls
 * over. A second adds the open timer's own elapsed time to the total already in hand and writes to
 * the DOM only when the displayed minute turns over, so an idle rail costs nothing.
 */
export function mountRailTrackingWidget(
  options: RailTrackingWidgetOptions,
): RailTrackingWidgetHandle {
  const session: WidgetSession = {
    options,
    elements: undefined,
    popover: undefined,
    model: undefined,
    icon: undefined,
    midnight: undefined,
    active: undefined,
    unsubscribeIndex: () => {},
    unsubscribeTick: () => {},
    destroyed: false,
  };
  refresh(session);
  session.unsubscribeIndex = options.queries.subscribe(() => {
    refresh(session);
  });
  session.unsubscribeTick = options.ticker.subscribe((state) => {
    // The shared ticker emits on index changes too, and it emits first. Those frames belong to
    // `refresh`, which reads the new window; painting them here as well would show the stale model
    // for an instant and write the DOM twice for one change.
    const sameActive = session.active === state.active;
    session.active = state.active;
    if (!sameActive) return;
    paint(session, session.options.context());
    session.popover?.tick();
  });
  return {
    destroy(): void {
      if (session.destroyed) return;
      session.destroyed = true;
      session.unsubscribeIndex();
      session.unsubscribeTick();
      if (session.midnight !== undefined) options.win.clearTimeout(session.midnight.id);
      session.midnight = undefined;
      session.popover?.close(false);
      session.elements = undefined;
      options.host.empty();
    },
  };
}
