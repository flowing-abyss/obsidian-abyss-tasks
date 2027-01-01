import type { TaskCommand, TaskCommandResult } from '../domain/commands';
import type {
  DependencyDirection,
  TaskDependencyEligibility,
  TaskDependencyProjection,
  TaskNodeSnapshot,
} from '../domain/taskDependencies';
import type {
  TaskCreateContextPreview,
  TaskCreatePreview,
  TaskInputSourceProtection,
} from '../domain/taskInputTypes';
import type { TaskResolution } from '../domain/taskReconciliation';
import type { TaskDependencySummary, TaskSearchAddress } from '../domain/taskSearchTypes';
import type { TrackedEntry, TrackedTotal } from '../domain/timeTracking';
import type {
  DateRange,
  LocalDate,
  SubtaskSnapshot,
  TaskDestination,
  TaskNodeRef,
  TaskRef,
  TaskSnapshot,
  TaskStatus,
} from '../domain/types';
import type { NoteTaskEdit } from './TaskRepository';
import type { TaskReadProjectionApi } from './TaskSearchApi';
import type { TaskDependencyEdit, TaskDependencyEditResult } from './taskDependencyEdits';

export interface TaskQuery {
  readonly filePath?: string;
  readonly folder?: string;
  readonly tag?: string;
  readonly statuses?: readonly TaskStatus[];
  readonly dateRange?: DateRange;
}

export type TaskIndexEvent =
  | { readonly type: 'initialized' }
  /** Affected files have a different indexed task projection. */
  | { readonly type: 'changed'; readonly files: readonly string[] }
  | { readonly type: 'renamed'; readonly oldPath: string; readonly newPath: string }
  | { readonly type: 'deleted'; readonly path: string };

export interface CalendarTaskSource {
  readonly root: TaskSnapshot;
  readonly target: TaskNodeRef;
  readonly node: TaskSnapshot | SubtaskSnapshot;
}

export interface CalendarProjectionSources {
  readonly materialized: readonly CalendarTaskSource[];
  readonly recurringSources: readonly CalendarTaskSource[];
}

export interface TaskQueryApi {
  observedTags(): readonly string[];
  list(query?: TaskQuery): readonly TaskSnapshot[];
  forCalendarProjection(dates: readonly LocalDate[]): CalendarProjectionSources;
  resolve(ref: TaskRef): TaskResolution;
  subscribe(listener: (event: TaskIndexEvent) => void): () => void;
  /** Synchronization barrier for accepted metadata whose indexed task projection is unchanged. */
  subscribeReconciled(listener: (files: readonly string[]) => void): () => void;
}

export interface TimeTrackingQueryApi {
  activeEntries(): readonly TrackedEntry[];
  /** Closed entries overlapping [fromMs, toMs) plus every running entry whose start is before toMs. Broken entries are never returned. */
  entriesOverlapping(fromMs: number, toMs: number): readonly TrackedEntry[];
  fileTotal(filePath: string): TrackedTotal;
}

export interface TaskApplicationApi {
  readonly queries: TaskQueryApi &
    TaskDependencyQueryApi &
    TimeTrackingQueryApi &
    TaskReadProjectionApi;
  /** Includes atomic linked-child creation; presentation never sequences repository edits. */
  execute(
    command: TaskCommand,
    options?: {
      readonly noteEdit?: NoteTaskEdit;
      readonly onPreparedPatch?: (command: Extract<TaskCommand, { type: 'patch' }>) => void;
    },
  ): Promise<TaskCommandResult>;
  /** Freezes the archive destination (including its date) for one single- or multi-root action. */
  planArchive?(): Promise<TaskArchiveSession>;
  /** One checked graph change, including insertions that replace several edges. */
  editDependencies?(change: TaskDependencyEdit): Promise<TaskDependencyEditResult>;
}

export type TaskArchiveSession =
  | {
      readonly type: 'ready';
      readonly filePath: string;
      execute(ref: TaskRef, current?: () => boolean): Promise<TaskCommandResult>;
    }
  | {
      readonly type: 'unavailable';
      execute(ref: TaskRef): Promise<TaskCommandResult>;
    };

export interface TaskSearchEligibilityRequest {
  readonly expectedGeneration: number;
  readonly current: TaskNodeRef;
  readonly direction: DependencyDirection;
  readonly addresses: readonly TaskSearchAddress[];
}

export interface TaskSearchEligibilityBatch {
  readonly generation: number;
  readonly items: ReadonlyArray<{
    readonly address: TaskSearchAddress;
    readonly eligibility: TaskDependencyEligibility;
  }>;
}

export interface TaskDependencyQueryApi {
  /** Exact compact candidate checks, at most 200 addresses; no hydration. */
  searchEligibility(
    request: TaskSearchEligibilityRequest,
    signal: AbortSignal,
  ): Promise<TaskSearchEligibilityBatch>;
  prepareDependencies(expectedGeneration: number, signal: AbortSignal): Promise<void>;
  listNodes(query?: TaskQuery): readonly TaskNodeSnapshot[];
  dependencies(target: TaskNodeRef): TaskDependencyProjection;
  /** Detached predecessor identities. A missing or ambiguous ID occupies one undefined slot. */
  dependencyLinks(target: TaskNodeRef): {
    readonly blockedBy: ReadonlyArray<TaskNodeRef | undefined>;
    readonly blocksCount: number;
    readonly activeBlockedByCount: number;
  };
  dependencySummary(target: TaskNodeRef): TaskDependencySummary;
  dependencyEligibility(
    blocker: TaskNodeRef,
    dependent: TaskNodeRef,
    options?: {
      readonly without: Omit<Extract<TaskCommand, { type: 'reverse-dependency' }>, 'type'>;
    },
  ): TaskDependencyEligibility;
}

export type CreateTaskCommand = Extract<TaskCommand, { readonly type: 'create' }>;
export type CreateTaskCommandDestination = CreateTaskCommand['destination'];
export type CreateTaskCommandInitial = NonNullable<CreateTaskCommand['initial']>;

export interface TaskCreateRequest {
  readonly markdownBody: string;
  readonly initial?: CreateTaskCommandInitial;
}

export interface TaskCreatePlanOptions {
  readonly intent?: 'inbox';
}

export type TaskCreateSession =
  | {
      readonly type: 'ready';
      readonly destination: TaskDestination;
      inspectInputProtection?(request: TaskCreateRequest): TaskInputSourceProtection;
      preview(request: TaskCreateRequest): TaskCreatePreview;
      previewContext?(request?: TaskCreateRequest): TaskCreateContextPreview;
      execute(request: TaskCreateRequest): Promise<TaskCommandResult>;
    }
  | {
      readonly type: 'unavailable';
      inspectInputProtection?(request: TaskCreateRequest): TaskInputSourceProtection;
      preview(request: TaskCreateRequest): TaskCreatePreview;
      previewContext?(request?: TaskCreateRequest): TaskCreateContextPreview;
      execute(request: TaskCreateRequest): Promise<TaskCommandResult>;
    };

export interface TaskCaptureApplicationApi {
  planCreate(
    destination: CreateTaskCommandDestination,
    options?: TaskCreatePlanOptions,
  ): Promise<TaskCreateSession>;
}
