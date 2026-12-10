import type { ClockReading } from '../domain/clock';
import type { TaskCommandResult } from '../domain/commands';
import { rebaseTaskNode, taskNodeChain, taskNodeRootRef } from '../domain/taskCommandTargets';
import {
  reconcileTaskNodeRef,
  sameTaskTreeExceptTimeEntries,
  type TaskResolution,
} from '../domain/taskReconciliation';
import {
  MINIMUM_TRACKED_MS,
  isTrackingComplete,
  ownTimerRunning,
  timeEntryRef,
  type TimeEntrySnapshot,
} from '../domain/timeTracking';
import type {
  SubtaskSnapshot,
  TaskNodeRef,
  TaskRef,
  TaskSnapshot,
  TaskStatus,
} from '../domain/types';
import { sameTaskNodeRef } from '../domain/types';
import { invalidTaskTarget } from '../domain/validation';
import type {
  TaskDependencyQueryApi,
  TaskQueryApi,
  TimeTrackingQueryApi,
} from './TaskApplicationApi';
import type { TaskDiagnosticSink } from './TaskDependencyService';
import type { TaskEditCommand, TaskPreparedRootEdit } from './TaskRepository';
import type { TaskWriteCheck } from './TaskWriteCheck';

/** A session shorter than this leaves no trace, so a mistaken start costs the note nothing. */
export { MINIMUM_TRACKED_MS } from '../domain/timeTracking';

export interface TimeTrackingDependencies {
  readonly queries: TaskQueryApi & TaskDependencyQueryApi & TimeTrackingQueryApi;
  /** Resolves a root exactly as every rooted command does, including the index-lag bridge. */
  readonly resolveRoot: (ref: TaskRef, node: TaskNodeRef) => TaskResolution;
  /** Resolves, validates and writes one internal edit through the normal existing-command path. */
  readonly edit: (command: TaskEditCommand) => Promise<TaskCommandResult>;
  readonly statusOf: (symbol: string) => TaskStatus;
  /** The mutation queue every multi-step task operation shares. */
  readonly serialize: <T>(operation: () => Promise<T>) => Promise<T>;
  readonly diagnostics: TaskDiagnosticSink;
}

type NodePath = readonly number[];
interface OwnedTrackingPorts {
  readonly current: TaskWriteCheck;
  prepare(root: TaskSnapshot): Promise<TaskPreparedRootEdit | undefined>;
  finish(plan: TaskPreparedRootEdit, current: TaskWriteCheck): Promise<TaskCommandResult>;
}
function closeOwnedEntries(
  initial: TaskPreparedRootEdit,
  path: NodePath,
  entries: readonly TimeEntrySnapshot[],
  reading: ClockReading,
): TaskPreparedRootEdit {
  let plan = initial;
  // Work upwards so that discarding a short entry cannot shift the next original entry.
  for (const entry of entries.slice().reverse()) {
    if (plan.type !== 'ready') break;
    const candidate = plan.after === null ? undefined : nodeAtIndexPath(plan.after, path);
    if (candidate === undefined) return { type: 'invalid', result: invalidTaskTarget('target') };
    plan = plan.append({
      type: 'close-time-entry',
      entry: timeEntryRef(candidate.target, entry),
      stamp: reading.atom,
      endMs: reading.epochMs,
      minimumMs: MINIMUM_TRACKED_MS,
    });
  }
  return plan;
}

/** One running entry with the child indices that lead from its root down to its node. */
interface RunningEntry {
  readonly path: NodePath;
  readonly target: TaskNodeRef;
  readonly entry: TimeEntrySnapshot;
}

interface LocatedNode {
  readonly node: TaskSnapshot | SubtaskSnapshot;
  readonly target: TaskNodeRef;
}

type StopPhase = 'close-others' | 'stop-tracking';
type RootClose =
  | { readonly type: 'closed'; readonly closed: number; readonly discarded: boolean }
  | { readonly type: 'failed'; readonly result: TaskCommandResult };

type TrackingTarget =
  | { readonly root: TaskSnapshot; readonly path: NodePath; readonly located: LocatedNode }
  | { readonly result: TaskCommandResult };

type LocatedTrackingTarget = Extract<TrackingTarget, { readonly located: LocatedNode }>;

function locateTrackingTarget(
  root: TaskSnapshot,
  parent: TaskNodeRef,
): LocatedTrackingTarget | undefined {
  const path = childIndexPath(root, parent);
  if (path === undefined) return undefined;
  const located = nodeAtIndexPath(root, path);
  if (located === undefined || !sameTaskNodeRef(parent, located.target)) return undefined;
  return { root, path, located };
}

function rebaseTrackingTarget(
  resolution: Extract<TaskResolution, { type: 'rebased' }>,
  parent: TaskNodeRef,
): LocatedTrackingTarget | undefined {
  const { previous, current } = resolution;
  const original = locateTrackingTarget(previous, parent);
  if (original === undefined) return undefined;
  const proven = reconcileTaskNodeRef(previous, current, parent);
  if (proven !== undefined) return locateTrackingTarget(current, proven);

  // Closing or starting a timer changes the nested source blocks and shifts rows below it.
  // An authoritative, tracking-only change retains the positions of all task nodes.
  if (
    resolution.evidence !== 'authority-transition' ||
    !sameTaskTreeExceptTimeEntries(previous, current)
  )
    return undefined;
  const located = nodeAtIndexPath(current, original.path);
  return located === undefined ? undefined : { root: current, path: original.path, located };
}

function ambiguousTrackingTarget(
  resolution: Extract<TaskResolution, { readonly type: 'ambiguous' }>,
  parent: TaskNodeRef,
): TaskCommandResult {
  return {
    type: 'ambiguous',
    candidates: resolution.candidates.map((candidate) => ({
      root: candidate.root,
      target: rebaseTaskNode(parent, candidate.root.ref),
    })),
  };
}

function stopped(closed: number, discarded: boolean): TaskCommandResult {
  return {
    type: 'ok',
    changed: closed > 0,
    outcome: { type: 'stopped', ...(discarded ? { discardedShortEntry: true } : {}) },
  };
}

function rootKey(ref: TaskRef): string {
  return `${ref.filePath}\0${ref.line}`;
}

/** Identifies one entry line inside a root generation that a failed close leaves exactly as it was. */
function entryKey(entry: RunningEntry): string {
  return JSON.stringify([entry.path, entry.entry.originalMarkdown]);
}

function samePath(left: NodePath, right: NodePath): boolean {
  return left.length === right.length && left.every((index, at) => index === right[at]);
}

/**
 * An entry write preserves child order. Discarding a short session changes the line numbers
 * below it, so subsequent writes in the same pause use the child indices to find the owner.
 */
function childIndexPath(root: TaskSnapshot, target: TaskNodeRef): NodePath | undefined {
  const path: number[] = [];
  let parent: TaskSnapshot | SubtaskSnapshot = root;
  for (const ref of taskNodeChain(target)) {
    const index: number = parent.subtasks.findIndex(
      (candidate) => candidate.ref.relativeLine === ref.relativeLine,
    );
    const child: SubtaskSnapshot | undefined = parent.subtasks[index];
    if (child === undefined) return undefined;
    path.push(index);
    parent = child;
  }
  return path;
}

function nodeAtIndexPath(root: TaskSnapshot, path: NodePath): LocatedNode | undefined {
  let node: TaskSnapshot | SubtaskSnapshot = root;
  let target: TaskNodeRef = { type: 'task', ref: root.ref };
  for (const index of path) {
    const child: SubtaskSnapshot | undefined = node.subtasks[index];
    if (child === undefined) return undefined;
    node = child;
    target = { type: 'subtask', ref: child.ref };
  }
  return { node, target };
}

/** Every still running entry of one root generation, in depth-first source order. */
function runningEntries(root: TaskSnapshot): readonly RunningEntry[] {
  const found: RunningEntry[] = [];
  const visit = (
    node: TaskSnapshot | SubtaskSnapshot,
    target: TaskNodeRef,
    path: NodePath,
  ): void => {
    for (const entry of node.timeEntries) {
      if (entry.state === 'running') found.push({ path, target, entry });
    }
    node.subtasks.forEach((child, index) => {
      visit(child, { type: 'subtask', ref: child.ref }, [...path, index]);
    });
  };
  visit(root, { type: 'task', ref: root.ref }, []);
  return found;
}

/** Serializes timer writes with other task mutations. Each entry belongs to its Markdown node. */
export class TimeTrackingService {
  private readonly queries_abyssPrivate: TimeTrackingDependencies['queries'];
  private readonly resolveRoot_abyssPrivate: TimeTrackingDependencies['resolveRoot'];
  private readonly edit_abyssPrivate: TimeTrackingDependencies['edit'];
  private readonly statusOf_abyssPrivate: TimeTrackingDependencies['statusOf'];
  private readonly serialize_abyssPrivate: TimeTrackingDependencies['serialize'];
  private readonly diagnostics_abyssPrivate: TaskDiagnosticSink;

  constructor(dependencies: TimeTrackingDependencies) {
    this.queries_abyssPrivate = dependencies.queries;
    this.resolveRoot_abyssPrivate = dependencies.resolveRoot;
    this.edit_abyssPrivate = dependencies.edit;
    this.statusOf_abyssPrivate = dependencies.statusOf;
    this.serialize_abyssPrivate = dependencies.serialize;
    this.diagnostics_abyssPrivate = dependencies.diagnostics;
  }

  start(parent: TaskNodeRef, reading: ClockReading): Promise<TaskCommandResult> {
    return this.serialize_abyssPrivate(async () => {
      const resolved = this.trackingTarget_abyssPrivate(parent);
      if ('result' in resolved) return resolved.result;
      const { root, located } = resolved;
      if (this.isCompleted_abyssPrivate(located.node)) return invalidTaskTarget('time-entry');
      if (ownTimerRunning(located.node))
        return { type: 'ok', changed: false, outcome: { type: 'task', task: root } };
      return await this.edit_abyssPrivate({
        type: 'add-time-entry',
        parent: located.target,
        stamp: reading.atom,
      });
    });
  }

  stop(parent: TaskNodeRef, reading: ClockReading): Promise<TaskCommandResult> {
    return this.serialize_abyssPrivate(async () => {
      const resolved = this.trackingTarget_abyssPrivate(parent);
      if ('result' in resolved) return resolved.result;
      const pass = await this.closeInRoot_abyssPrivate(
        resolved.root,
        reading,
        (path) => samePath(path, resolved.path),
        'stop-tracking',
      );
      return pass.type === 'failed' ? pass.result : stopped(pass.closed, pass.discarded);
    });
  }

  /** Apply a rule to the exact matched node and check its source again at commit. */
  setOwned(
    parent: TaskNodeRef,
    running: boolean,
    reading: ClockReading,
    ports: OwnedTrackingPorts,
  ): Promise<TaskCommandResult> {
    return this.serialize_abyssPrivate(async () => {
      const resolved = this.queries_abyssPrivate.resolve(taskNodeRootRef(parent));
      if (resolved.type !== 'exact' || !ports.current())
        return { type: 'not-found', target: parent };
      const owner = locateTrackingTarget(resolved.task, parent);
      if (owner === undefined) return { type: 'conflict', current: resolved.task };
      const { root, located, path } = owner;
      const entries = located.node.timeEntries.filter((e) => e.state === 'running');
      const alreadyRunning = entries.length > 0;
      if (running === alreadyRunning)
        return { type: 'ok', changed: false, outcome: { type: 'task', task: root } };
      if (running && this.isCompleted_abyssPrivate(located.node))
        return invalidTaskTarget('time-entry');
      let plan = await ports.prepare(root);
      if (plan === undefined) return invalidTaskTarget('target');
      if (plan.type === 'ready') {
        plan = running
          ? plan.append({ type: 'add-time-entry', parent, stamp: reading.atom })
          : closeOwnedEntries(plan, path, entries, reading);
      }
      return await ports.finish(plan, ports.current);
    });
  }

  stopAll(reading: ClockReading): Promise<TaskCommandResult> {
    return this.serialize_abyssPrivate(async () => await this.stopNow_abyssPrivate(reading));
  }

  private trackingTarget_abyssPrivate(parent: TaskNodeRef): TrackingTarget {
    const resolution = this.resolveRoot_abyssPrivate(taskNodeRootRef(parent), parent);
    if (resolution.type === 'ambiguous')
      return { result: ambiguousTrackingTarget(resolution, parent) };
    if (resolution.type !== 'exact' && resolution.type !== 'rebased') {
      return { result: { type: 'not-found', target: parent } };
    }
    if (resolution.type === 'exact')
      return (
        locateTrackingTarget(resolution.task, parent) ?? {
          result: { type: 'conflict', current: resolution.task },
        }
      );
    return (
      rebaseTrackingTarget(resolution, parent) ?? {
        result: { type: 'conflict', current: resolution.current },
      }
    );
  }

  private async stopNow_abyssPrivate(reading: ClockReading): Promise<TaskCommandResult> {
    const seen = new Set<string>();
    let closed = 0;
    let discarded = false;
    for (const entry of this.queries_abyssPrivate.activeEntries()) {
      const key = rootKey(entry.root);
      if (seen.has(key)) continue;
      seen.add(key);
      const root = this.rootSnapshot_abyssPrivate(entry.root, entry.target);
      if (root === undefined) {
        this.setAside_abyssPrivate({ type: 'not-found', target: entry.target }, 'close-others');
        continue;
      }
      const pass = await this.closeInRoot_abyssPrivate(root, reading, () => true, 'close-others');
      if (pass.type === 'failed') return pass.result;
      closed += pass.closed;
      discarded ||= pass.discarded;
    }
    return stopped(closed, discarded);
  }

  /**
   * Closes accepted entries of one root in source order, re-reading the next entry from the root
   * the previous write returned. Each iteration either writes one running line away or sets it
   * aside, so the accepted set shrinks and this ends.
   *
   * A hand-written entry the plugin cannot write, such as one whose start lies ahead of the clock,
   * is reported under the phase the caller is in and left alone rather than holding back the timers
   * this pass really ends. Only an I/O failure aborts, because then the content state is unknown.
   */
  private async closeInRoot_abyssPrivate(
    root: TaskSnapshot,
    reading: ClockReading,
    accepts: (path: NodePath) => boolean,
    phase: StopPhase,
  ): Promise<RootClose> {
    let current = root;
    let closed = 0;
    let discarded = false;
    const setAside = new Set<string>();
    for (;;) {
      const running = runningEntries(current).filter((candidate) => accepts(candidate.path));
      const next = running.find((candidate) => !setAside.has(entryKey(candidate)));
      if (next === undefined) return { type: 'closed', closed, discarded };
      const result = await this.edit_abyssPrivate({
        type: 'close-time-entry',
        entry: timeEntryRef(next.target, next.entry),
        stamp: reading.atom,
        endMs: reading.epochMs,
        minimumMs: MINIMUM_TRACKED_MS,
      }).catch((error: unknown) => {
        throw error instanceof Error ? error : new Error('Time entry edit failed');
      });
      // A committed close always answers with its fresh root; without one nothing can be re-read.
      if (result.type === 'ok' && result.changed && result.outcome.type === 'task') {
        closed += 1;
        discarded = discarded || result.outcome.discardedShortEntry === true;
        current = result.outcome.task;
        continue;
      }
      if (phase === 'stop-tracking' || !this.setAside_abyssPrivate(result, phase)) {
        return { type: 'failed', result };
      }
      setAside.add(entryKey(next));
    }
  }

  /** True when a foreign entry the plugin cannot write may be left alone instead of aborting. */
  private setAside_abyssPrivate(result: TaskCommandResult, phase: StopPhase): boolean {
    if (result.type === 'ok' || result.type === 'io-error') return false;
    this.diagnostics_abyssPrivate({ operation: 'close-time-entry', phase, cause: result.type });
    return true;
  }

  private rootSnapshot_abyssPrivate(ref: TaskRef, node: TaskNodeRef): TaskSnapshot | undefined {
    const resolution = this.resolveRoot_abyssPrivate(ref, node);
    if (resolution.type === 'exact') return resolution.task;
    return resolution.type === 'rebased' ? resolution.current : undefined;
  }

  private isCompleted_abyssPrivate(node: TaskSnapshot | SubtaskSnapshot): boolean {
    const status = this.statusOf_abyssPrivate(node.statusSymbol);
    return isTrackingComplete(status);
  }
}
