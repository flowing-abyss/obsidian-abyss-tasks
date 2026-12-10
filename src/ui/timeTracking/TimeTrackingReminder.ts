import type { TimeTrackingReminderInterval } from '../../settings/timeTrackingReminderSettings';
import type { TaskQueryApi, TimeTrackingQueryApi, TrackedEntry } from '../../tasks';

export interface ReminderSound {
  prepare(): Promise<void>;
  play(): Promise<void>;
  destroy(): void;
}

interface ReminderDependencies {
  readonly queries: Pick<TimeTrackingQueryApi, 'activeEntries'> & Pick<TaskQueryApi, 'subscribe'>;
  readonly win: Window;
  readonly now: () => number;
  readonly createSound: () => ReminderSound;
  readonly notify: (tracked: TrackedEntry, minutes: number) => void;
  readonly reportFailure: (error: unknown) => void;
}

const MINUTE_MS = 60_000;
// Allow normal scheduling jitter, but skip reminders held through sleep or a long stall.
const MAX_REMINDER_DELAY_MS = 5_000;

interface ReminderSession {
  readonly entry: TrackedEntry;
  readonly start: number;
  nextAt: number;
}

function reminderStart(entry: TrackedEntry, now: number): number | undefined {
  const start = entry.entry.startMs;
  if (entry.entry.state !== 'running' || entry.status === 'done' || entry.status === 'cancelled')
    return undefined;
  return start !== undefined && Number.isFinite(start) && start <= now ? start : undefined;
}

function nextBoundary(start: number, now: number, interval: number): number {
  const intervalMs = interval * MINUTE_MS;
  return start + (Math.floor((now - start) / intervalMs) + 1) * intervalMs;
}

/** One plugin-owned schedule, independent of the number of mounted tracking surfaces. */
export class TimeTrackingReminder {
  private interval: TimeTrackingReminderInterval = 0;
  private sessions = new Map<string, ReminderSession>();
  private timeout: number | undefined;
  private sound: ReminderSound | undefined;
  private audioFailed = false;
  private disposed = false;
  private readonly unsubscribe: () => void;

  constructor(private readonly deps: ReminderDependencies) {
    this.unsubscribe = deps.queries.subscribe(() => {
      this.refresh();
    });
    deps.win.document.addEventListener('visibilitychange', this.onVisibility);
    deps.win.document.addEventListener('pointerup', this.onInteraction, true);
    deps.win.document.addEventListener('keydown', this.onInteraction, true);
  }

  setInterval(minutes: TimeTrackingReminderInterval): void {
    if (this.disposed || this.interval === minutes) return;
    this.interval = minutes;
    this.sessions.clear();
    if (minutes === 0) this.releaseSound();
    this.refresh();
  }

  preview(): void {
    if (!this.disposed && this.interval > 0) this.play();
  }

  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.sessions.clear();
    this.cancelTimeout();
    this.releaseSound();
    this.unsubscribe();
    const doc = this.deps.win.document;
    doc.removeEventListener('visibilitychange', this.onVisibility);
    doc.removeEventListener('pointerup', this.onInteraction, true);
    doc.removeEventListener('keydown', this.onInteraction, true);
  }

  private readonly onInteraction = (event: Event): void => {
    if (event.isTrusted && this.interval > 0 && !this.disposed) this.useSound('prepare');
  };

  private readonly onVisibility = (): void => {
    this.sessions.clear();
    if (this.deps.win.document.visibilityState === 'hidden') this.releaseSound();
    this.refresh();
  };

  private refresh(): void {
    this.cancelTimeout();
    if (this.disposed || this.interval === 0) return;
    const now = this.deps.now();
    const next = new Map<string, ReminderSession>();
    for (const entry of this.deps.queries.activeEntries()) {
      const start = reminderStart(entry, now);
      if (start === undefined) continue;
      // Imported notes can contain several open lines for one owner. It gets one reminder.
      const owner = entry.address;
      if ((next.get(owner)?.start ?? -Infinity) >= start) continue;
      const previous = this.sessions.get(owner);
      next.set(owner, {
        entry,
        start,
        nextAt:
          previous?.start === start ? previous.nextAt : nextBoundary(start, now, this.interval),
      });
    }
    this.sessions = next;
    this.schedule();
  }

  private schedule(): void {
    if (this.deps.win.document.visibilityState === 'hidden' || this.sessions.size === 0) return;
    let nextAt = Infinity;
    for (const session of this.sessions.values()) nextAt = Math.min(nextAt, session.nextAt);
    this.timeout = this.deps.win.setTimeout(
      () => {
        this.deliver();
      },
      Math.max(1, nextAt - this.deps.now()),
    );
  }

  private deliver(): void {
    this.timeout = undefined;
    if (this.disposed || this.interval === 0 || this.deps.win.document.visibilityState === 'hidden')
      return;
    const now = this.deps.now();
    let notified = false;
    for (const session of this.sessions.values()) {
      if (session.nextAt > now) continue;
      if (now - session.nextAt <= MAX_REMINDER_DELAY_MS) {
        this.deps.notify(session.entry, Math.floor((now - session.start) / MINUTE_MS));
        notified = true;
      }
      session.nextAt = nextBoundary(session.start, now, this.interval);
    }
    if (notified) this.play();
    this.schedule();
  }

  private play(): void {
    this.useSound('play');
  }

  private useSound(operation: 'prepare' | 'play'): void {
    this.sound ??= this.deps.createSound();
    const sound = this.sound;
    void sound[operation]().then(
      () => {
        if (sound === this.sound) this.audioFailed = false;
      },
      (error: unknown) => {
        if (this.disposed || sound !== this.sound || this.audioFailed) return;
        this.audioFailed = true;
        this.deps.reportFailure(error);
      },
    );
  }

  private releaseSound(): void {
    this.sound?.destroy();
    this.sound = undefined;
    this.audioFailed = false;
  }

  private cancelTimeout(): void {
    if (this.timeout !== undefined) this.deps.win.clearTimeout(this.timeout);
    this.timeout = undefined;
  }
}
