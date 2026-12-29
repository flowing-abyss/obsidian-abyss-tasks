import { setIcon } from 'obsidian';
import { uiText } from '../../languages/messages';
import {
  localDayStartMs,
  ownTimerRunning,
  subtreeTotal,
  taskNodeAddress,
  totalMs,
  type OffsetAt,
  type TrackedEntry,
  type TrackedTotal,
} from '../../tasks';
import {
  createControlName,
  writeAttribute,
  writeClass,
  writeText,
  writeTooltip,
} from '../guardedDomWrites';
import { runAsyncAction } from '../runAsyncAction';
import {
  formatTrackedDuration,
  staleTrackingQuestion,
  type TrackedTimeContext,
} from './formatTracked';
import {
  mountTimeEntries,
  trackedNodeKey,
  type TimeEntriesHandle,
  type TimeEntriesOptions,
  type TrackedNode,
} from './TimeEntriesPopover';
import type { TrackingActions } from './trackingActions';
import type { TrackingTicker } from './TrackingTicker';

export type { TrackedNode } from './TimeEntriesPopover';

/** The clock, the writes and the tick one owning surface shares with its tracking controls. */
export interface TrackingSurface {
  readonly ticker: TrackingTicker;
  readonly actions: TrackingActions;
  readonly context: () => TrackedTimeContext;
}

export interface TimeBadgeOptions extends TrackingSurface {
  readonly preserveNote: TimeEntriesOptions['preserveNote'];
  readonly node: () => TrackedNode | undefined;
}

export interface TimeBadgeHandle {
  /** Places the badge in the chips row of a fresh render, retaining expanded sessions. */
  render(host: HTMLElement): void;
  /** Re-reads the selection, which only an index change or a new render can have moved. */
  update(): void;
  hasUnsavedNote(): boolean;
  /** Collapses the session list, for an owner tearing its surfaces down. Idempotent. */
  closeSessions(): void;
  toggleInline(): void;
  /** The badge's buttons, so an owner can return keyboard focus to them; undefined before the first render. */
  controls(): Pick<BadgeElements, 'body' | 'toggle'> | undefined;
  destroy(): void;
}

interface BadgeElements {
  readonly badge: HTMLElement;
  readonly body: HTMLButtonElement;
  readonly toggle: HTMLButtonElement;
  readonly toggleName: HTMLElement;
  readonly bodyName: HTMLElement;
}

/**
 * Everything the badge repaints from, so a tick never asks the index anything. It is keyed by the
 * node's lines and by the local day, which is all that can change what the badge says.
 */
interface BadgeModel {
  readonly key: string;
  readonly dayStartMs: number;
  readonly total: TrackedTotal;
  readonly runningSinceMs: number | undefined;
  readonly finished: boolean;
  readonly ownRunning: boolean;
}

/** One mounted badge: its elements, the total it paints from, and its session list. */
interface BadgeSession {
  readonly options: TimeBadgeOptions;
  // A note write can outlive its list when navigating to a different task in the same modal.
  pendingNotes: number;
  elements: BadgeElements | undefined;
  sessions: TimeEntriesHandle | undefined;
  pending?: { address: string; running: boolean };
  model: BadgeModel | undefined;
  icon: 'play' | 'pause' | undefined;
  openedAt: string | undefined;
  /**
   * The active entries of the last tick, so an emit carrying a new set is recognised as the shared
   * ticker's own index notification and left to the owner, which re-reads the selection anyway.
   */
  active: readonly TrackedEntry[] | undefined;
  destroyed: boolean;
}

const finishedTitle = (): string => uiText('finishedTasksCannotBeTracked');
const DEVICE_OFFSET_AT: OffsetAt = (epochMs) => -new Date(epochMs).getTimezoneOffset();

/** The wall clock a surface on this device reads its tracking labels against. */
export function deviceTrackedTimeContext(): TrackedTimeContext {
  return { nowMs: Date.now(), offsetAt: DEVICE_OFFSET_AT };
}

/**
 * The model of the current selection, walked again only when the node's own lines changed or the
 * local day rolled over. An index change in another file leaves both alone, so it costs one string
 * comparison instead of a walk of the subtree.
 */
function readModel(
  session: BadgeSession,
  node: TrackedNode,
  context: TrackedTimeContext,
): BadgeModel {
  const dayStartMs = localDayStartMs(context.nowMs, context.offsetAt);
  const key = trackedNodeKey(node);
  const cached = session.model;
  if (cached?.key === key && cached.dayStartMs === dayStartMs) return cached;
  const total = subtreeTotal(node.snapshot);
  let runningSinceMs: number | undefined;
  for (const startMs of total.openStartsMs) {
    if (runningSinceMs === undefined || startMs < runningSinceMs) runningSinceMs = startMs;
  }
  const { status } = node.snapshot;
  return {
    key,
    dayStartMs,
    total,
    runningSinceMs,
    ownRunning: ownTimerRunning(node.snapshot),
    finished: status === 'done' || status === 'cancelled',
  };
}

function paintToggle(session: BadgeSession, view: BadgeElements, model: BadgeModel): void {
  const running = session.pending?.running ?? model.ownRunning;
  writeAttribute(view.toggle, 'aria-busy', String(session.pending !== undefined));
  const wanted = running ? 'pause' : 'play';
  if (session.icon !== wanted) {
    setIcon(view.toggle, wanted);
    session.icon = wanted;
  }
  const label = running ? uiText('pauseTracking') : uiText('startTracking');
  writeText(view.toggleName, label);
  const blocked = model.finished && !running;
  if (view.toggle.disabled !== blocked) view.toggle.disabled = blocked;
  writeTooltip(view.toggle, blocked ? finishedTitle() : label);
}

function paint(session: BadgeSession, context = session.options.context()): void {
  const view = session.elements;
  const model = session.model;
  if (view === undefined || model === undefined) return;
  const tracked = formatTrackedDuration(totalMs(model.total, context.nowMs));
  writeText(view.body, tracked);
  const label = uiText('trackedTimeValue', { tracked });
  writeText(view.bodyName, label);
  writeAttribute(view.body, 'aria-expanded', String(session.sessions !== undefined));
  const disclosure = view.badge.parentElement?.querySelector<HTMLElement>(
    '.abyss-inspector-tracked-label',
  );
  if (disclosure != null)
    writeAttribute(disclosure, 'aria-expanded', String(session.sessions !== undefined));
  const question =
    model.runningSinceMs === undefined
      ? undefined
      : staleTrackingQuestion(model.runningSinceMs, context);
  writeClass(
    view.badge,
    'is-tracking',
    session.pending?.running ?? model.runningSinceMs !== undefined,
  );
  writeClass(view.badge, 'is-stale', question !== undefined);
  writeTooltip(view.body, question ?? label);
  paintToggle(session, view, model);
}

function update(session: BadgeSession): void {
  if (session.destroyed) return;
  const node = session.options.node();
  const address = node === undefined ? undefined : taskNodeAddress(node.ref);
  if (session.pending?.address !== address) delete session.pending;
  session.model =
    node === undefined ? undefined : readModel(session, node, session.options.context());
  if (session.openedAt !== undefined && session.openedAt !== address) {
    session.sessions?.close();
  }
  paint(session);
  session.sessions?.update();
}

async function toggleTracking(session: BadgeSession): Promise<void> {
  const node = session.options.node();
  if (node === undefined || session.pending !== undefined || session.destroyed) return;
  const { actions } = session.options;
  const running = readModel(session, node, session.options.context()).ownRunning;
  const pending = { address: taskNodeAddress(node.ref), running: !running };
  session.pending = pending;
  paint(session);
  try {
    if (running) await actions.pause(node.ref);
    else await actions.start(node.ref);
  } finally {
    if (session.pending === pending) {
      delete session.pending;
      update(session);
    }
  }
}

function openSessions(session: BadgeSession, view: BadgeElements): void {
  if (session.sessions !== undefined) {
    if (session.sessions.canCollapse()) session.sessions.close();
    return;
  }
  const node = session.options.node();
  if (node === undefined) return;
  session.openedAt = taskNodeAddress(node.ref);
  session.sessions = mountTimeEntries({
    anchor: view.body,
    preserveNote: session.options.preserveNote,
    onNoteWrite: (delta) => {
      session.pendingNotes += delta;
    },
    node: session.options.node,
    actions: session.options.actions,
    context: session.options.context,
    onClose: () => {
      session.sessions = undefined;
      session.openedAt = undefined;
      paint(session);
    },
  });
  paint(session);
}

function createBadge(session: BadgeSession, host: HTMLElement): BadgeElements {
  const badge = host.createSpan({ cls: 'abyss-chip abyss-time-badge' });
  const body = badge.createEl('button', {
    cls: 'abyss-time-badge-body',
    attr: { type: 'button', 'aria-expanded': 'false' },
  });
  const toggle = badge.createEl('button', {
    cls: 'abyss-time-badge-toggle',
    attr: { type: 'button' },
  });
  const view: BadgeElements = {
    badge,
    body,
    toggle,
    toggleName: createControlName(toggle, badge),
    bodyName: createControlName(body, badge),
  };
  body.addEventListener('click', (event) => {
    event.stopPropagation();
    const disclosure = badge.parentElement?.querySelector<HTMLElement>(
      '.abyss-inspector-tracked-label',
    );
    if (disclosure != null) disclosure.click();
    else openSessions(session, view);
  });
  toggle.addEventListener('click', (event) => {
    event.stopPropagation();
    runAsyncAction(toggleTracking(session), uiText('couldNotChangeTimeTracking'));
  });
  return view;
}

/**
 * The tracked total of one inspector selection, next to the control that starts and pauses it.
 *
 * Keep the badge and its expanded history mounted when possible. A tick repaints from
 * the total read at the last index change, so a
 * second costs one addition and, while the displayed minute holds, no DOM write at all.
 */
export function mountTimeBadge(options: TimeBadgeOptions): TimeBadgeHandle {
  const session: BadgeSession = {
    options,
    pendingNotes: 0,
    elements: undefined,
    sessions: undefined,
    model: undefined,
    icon: undefined,
    openedAt: undefined,
    active: undefined,
    destroyed: false,
  };
  const unsubscribe = options.ticker.subscribe((state) => {
    // The shared ticker emits on index changes too, and it emits first. Those frames belong to the
    // owner, which re-renders the badge from the new selection; painting them here as well would
    // show the model the change replaced for an instant and write the badge twice for one change.
    const sameActive = session.active === state.active;
    session.active = state.active;
    if (!sameActive) return;
    // One read of the clock serves the whole frame, so a second still costs the badge one call.
    const context = session.options.context();
    paint(session, context);
    // The second that crosses local midnight renames every heading the open list shows, and no
    // index event has to arrive for that, so the tick that notices the new day rebuilds the list.
    if (
      session.model !== undefined &&
      localDayStartMs(context.nowMs, context.offsetAt) !== session.model.dayStartMs
    ) {
      update(session);
      return;
    }
    session.sessions?.tick();
  });
  return {
    render(host: HTMLElement): void {
      if (session.destroyed) return;
      if (session.elements === undefined) session.elements = createBadge(session, host);
      else host.appendChild(session.elements.badge);
      update(session);
    },
    update(): void {
      update(session);
    },
    toggleInline(): void {
      if (session.elements !== undefined) openSessions(session, session.elements);
    },
    hasUnsavedNote: () => session.pendingNotes > 0 || session.sessions?.canCollapse() === false,
    closeSessions(): void {
      session.sessions?.close();
    },
    controls(): Pick<BadgeElements, 'body' | 'toggle'> | undefined {
      return session.elements;
    },
    destroy(): void {
      if (session.destroyed) return;
      session.destroyed = true;
      unsubscribe();
      session.sessions?.close();
      session.elements?.badge.remove();
      session.elements = undefined;
    },
  };
}
