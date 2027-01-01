import type {
  ArchiveRecovery,
  DependencyCommandOutcome,
  MoveRecovery,
  TaskCommand,
  TaskCommandOutcome,
  TaskResolutionCandidate,
  TaskStatusTarget,
} from '../domain/commands';
import type { AtomDateTime } from '../domain/commentTimestamp';
import type { RecurrencePolicy } from '../domain/recurrence';
import { taskCommandMutationTarget, taskNodeRootRef } from '../domain/taskCommandTargets';
import type { DependencyDirection } from '../domain/taskDependencies';
import type { TaskHierarchyCommand, TaskHierarchyRecovery } from '../domain/taskHierarchy';
import { isTaskDependencyId } from '../domain/taskLineSourceModel';
import type { RebaseEvidence, RootReconciliationBasis } from '../domain/taskReconciliation';
import type {
  CommentRef,
  LocalDate,
  SubtaskSnapshot,
  TaskDestination,
  TaskMutationTarget,
  TaskNodeRef,
  TaskRef,
  TaskSnapshot,
  TimeEntryRef,
} from '../domain/types';
import { sameTaskNodeRef } from '../domain/types';
import type { TaskIssue } from '../domain/validation';
import type {
  TaskEditRefreshUnavailable,
  TaskFieldSelection,
  TaskHierarchyPreview,
  TaskPreparedNodeContinuation,
} from './TaskEditPreparationApi';
import type {
  ProjectTaskDestination,
  ProjectTaskResult,
  ProjectTaskSource,
} from './TaskProjectCommands';
import type {
  TaskMergePreservation,
  TaskSourceCopy,
  TaskSourceCopyEvidence,
} from './TaskSourceCopyApi';
import type { TaskStrictStatusFailure, TaskStrictStatusGuard } from './TaskStatusMutationApi';
import type { TaskWriteCheck } from './TaskWriteCheck';

type AddSubtaskLifecycle =
  | { readonly today: LocalDate; readonly addCreatedDate: true }
  | { readonly today: LocalDate; readonly addCreatedDate: false };

export type TaskEditCommand =
  | Exclude<
      TaskCommand,
      | TaskHierarchyCommand
      | { readonly type: 'create' }
      | { readonly type: 'move' }
      | { readonly type: 'set-status' | 'toggle-completion' }
      | { readonly type: 'add-comment' }
      | { readonly type: 'add-subtask' }
      | { readonly type: 'create-dependency-subtask' }
      | { readonly type: 'start-tracking' | 'stop-tracking' }
      | {
          readonly type:
            'add-dependency' | 'remove-dependency' | 'restore-dependency' | 'reverse-dependency';
        }
    >
  | {
      readonly type: 'set-status';
      readonly target: TaskStatusTarget;
      readonly symbol: string;
      readonly stamp?: LocalDate;
      readonly addCompletionDate?: boolean;
      readonly semanticTransition?: boolean;
    }
  | {
      readonly type: 'add-comment';
      readonly parent: TaskStatusTarget;
      readonly text: string;
      readonly stamp: AtomDateTime;
    }
  | { readonly type: 'set-dependency-id'; readonly target: TaskNodeRef; readonly id: string }
  | {
      readonly type: 'set-depends-on';
      readonly target: TaskNodeRef;
      readonly ids: readonly string[];
      /** Restore only a source line whose dependency edit reproduces the current line. */
      readonly restoreSource?: string;
    }
  | ({
      readonly type: 'add-subtask';
      readonly parent: TaskStatusTarget;
      readonly text: string;
    } & AddSubtaskLifecycle)
  | {
      readonly type: 'add-time-entry';
      readonly parent: TaskStatusTarget;
      readonly stamp: AtomDateTime;
    }
  | {
      readonly type: 'close-time-entry';
      readonly entry: TimeEntryRef;
      readonly stamp: AtomDateTime;
      readonly endMs: number;
      /** Sessions below this length leave no trace, so the caller states the threshold. */
      readonly minimumMs: number;
    };

export function dependencyMetadataIssues(command: TaskEditCommand): readonly TaskIssue[] {
  if (command.type === 'set-dependency-id') {
    return command.id.length === 0 || isTaskDependencyId(command.id)
      ? []
      : [{ code: 'invalid-target', field: 'dependency-id' }];
  }
  if (command.type === 'set-depends-on' && !command.ids.every(isTaskDependencyId)) {
    return [{ code: 'invalid-target', field: 'depends-on' }];
  }
  return [];
}

/** Storage metadata and tracking commands share the public target contract without exposing edits. */
export function taskEditMutationTarget(command: TaskEditCommand): TaskMutationTarget {
  if (command.type === 'set-dependency-id' || command.type === 'set-depends-on') {
    return command.target;
  }
  if (command.type === 'add-time-entry') return command.parent;
  if (command.type === 'close-time-entry') return { type: 'time-entry', ref: command.entry };
  return taskCommandMutationTarget(command);
}

export function taskEditRootRef(command: TaskEditCommand): TaskRef {
  return taskNodeRootRef(taskEditMutationTarget(command));
}

export function subtaskRestorationIssues(
  command: TaskCommand | TaskEditCommand,
): readonly TaskIssue[] {
  if (command.type !== 'restore-subtask') return [];
  const { relativeLine, lineEnding } = command.placement;
  const invalid =
    !Number.isSafeInteger(relativeLine) ||
    relativeLine <= 0 ||
    !validRestorationEnding(lineEnding) ||
    !restorationAnchorsOwned(command);
  return invalid ? [{ code: 'invalid-target', field: 'subtask' }] : [];
}

export function subtaskRestorationGapIsCurrent(
  command: Extract<TaskCommand, { readonly type: 'restore-subtask' }>,
  current: TaskSnapshot | SubtaskSnapshot,
): boolean {
  const source = 'source' in current ? current.source.originalBlock : current.ref.originalBlock;
  const parent: TaskNodeRef =
    'source' in current
      ? { type: 'task', ref: current.ref }
      : { type: 'subtask', ref: current.ref };
  return (
    command.placement.relativeLine <= source.split(/\r?\n/u).length ||
    sameTaskNodeRef(command.parent, parent)
  );
}

function validRestorationEnding(value: unknown): boolean {
  return value === undefined || value === '\n' || value === '\r\n';
}

function restorationAnchorsOwned(
  command: Extract<TaskCommand, { readonly type: 'restore-subtask' }>,
): boolean {
  return [command.placement.before, command.placement.after].every(
    (anchor) => anchor === undefined || sameTaskNodeRef(anchor.parent, command.parent),
  );
}

export interface TaskDraft {
  readonly markdownBody: string;
  readonly initial?: NonNullable<Extract<TaskCommand, { readonly type: 'create' }>['initial']>;
  readonly today?: LocalDate;
  readonly addCreatedDate?: boolean;
  readonly addCompletionDate?: boolean;
}

export interface RecurrenceCompletionRequest {
  readonly target: TaskStatusTarget;
  readonly doneSymbol: string;
  readonly semanticTransition?: boolean;
  readonly today: LocalDate;
  readonly todoSymbol: string;
  readonly addCreatedDate: boolean;
  readonly addCompletionDate: boolean;
  readonly placement: 'before' | 'after';
  readonly policy: RecurrencePolicy;
}

export interface RevisionPrecondition {
  readonly strictStatus?: TaskStrictStatusGuard;
  readonly baseRoot: TaskSnapshot;
  readonly baseTarget: TaskMutationTarget;
  readonly reconciliation: RootReconciliationBasis;
}

// A transient guard for an action initiated on a particular note revision.
// The editor owns its undo history. Reading view keeps the normal vault writer.
export interface NoteTaskEdit {
  readonly current: (identity: object, content: string) => boolean;
  readonly write?: (next: string) => Promise<void>;
}

export interface TaskEditRequest extends RevisionPrecondition {
  readonly noteEdit?: NoteTaskEdit;
  readonly command: TaskEditCommand;
}

export interface CreateDependencySubtaskRequest extends RevisionPrecondition {
  readonly direction: DependencyDirection;
  readonly text: string;
  readonly currentId?: string;
  readonly childId?: string;
  readonly today: LocalDate;
  readonly addCreatedDate: boolean;
}

export interface TaskEditBatchRequest {
  readonly filePath: string;
  readonly edits: readonly TaskEditRequest[];
  readonly outcomeTarget: TaskNodeRef;
}

export type DependencyReversalPhase =
  | 'reservation'
  | 'first-write'
  | 'second-write'
  | 'postcondition'
  | 'first-rollback'
  | 'second-rollback'
  | 'restoration-proof';

export interface ReverseDependencyRequest {
  readonly batches: readonly TaskEditBatchRequest[];
  /** Must prove both endpoints and final graph before the transaction publishes success. */
  readonly proveReversal: (roots: readonly TaskSnapshot[]) => DependencyCommandOutcome | undefined;
  readonly diagnostic: (phase: DependencyReversalPhase, cause: string) => void;
}

export interface DependencyEditRequest {
  readonly checkBasis?: () => boolean;
  readonly batches: readonly TaskEditBatchRequest[];
  /** Checked before any writes and again against the exact contents before publication. */
  readonly prove: (roots: readonly TaskSnapshot[]) => TaskCommandOutcome | undefined;
  readonly diagnostic: ReverseDependencyRequest['diagnostic'];
}

export type TaskHierarchyPhase =
  | 'preflight'
  | 'reservation'
  | 'destination-write'
  | 'source-write'
  | 'postcondition'
  | 'rollback'
  | 'restoration-proof';
export interface TaskHierarchyRequest {
  readonly diagnostic?: (phase: TaskHierarchyPhase, cause: string, path?: string) => void;
  readonly command: TaskHierarchyCommand;
  readonly source: RevisionPrecondition;
  readonly parent?: RevisionPrecondition;
}

export interface TaskMoveRequest extends RevisionPrecondition {
  readonly archiveCurrent?: () => boolean;
  readonly destination: TaskDestination;
}

export interface RecurrenceCompletionRevisionRequest extends RevisionPrecondition {
  readonly noteEdit?: NoteTaskEdit;
  readonly command: RecurrenceCompletionRequest;
  readonly baseOwnedDescendants: string;
}

export type RepositoryRevisionResult =
  | {
      readonly type: 'rebased';
      readonly previous: TaskSnapshot;
      readonly current: TaskSnapshot;
      readonly evidence: RebaseEvidence;
    }
  | { readonly type: 'uncertain'; readonly target: TaskMutationTarget }
  | { readonly type: 'ambiguous'; readonly candidates: readonly TaskResolutionCandidate[] };

export type TaskRepositoryResult =
  | { readonly type: 'strict-rejected'; readonly reason: TaskStrictStatusFailure }
  | { readonly type: 'committed'; readonly outcome: TaskCommandOutcome; readonly changed: boolean }
  | { readonly type: 'conflict'; readonly current: TaskSnapshot }
  | RepositoryRevisionResult
  | { readonly type: 'not-found'; readonly target: TaskMutationTarget }
  | { readonly type: 'ambiguous'; readonly candidates: readonly TaskResolutionCandidate[] }
  | { readonly type: 'invalid'; readonly issues: readonly TaskIssue[] }
  | {
      readonly type: 'partial';
      readonly operation: 'hierarchy';
      readonly recovery: TaskHierarchyRecovery;
    }
  | { readonly type: 'partial'; readonly operation: 'move'; readonly recovery: MoveRecovery }
  | { readonly type: 'partial'; readonly operation: 'archive'; readonly recovery: ArchiveRecovery }
  | {
      readonly type: 'io-error';
      readonly cause: string;
      readonly path?: string;
      readonly contentState: 'unchanged' | 'unknown';
    };

/** Normalized commands only; content and source authority stay behind the opaque session. */
export type TaskPreparedRootEdit =
  | {
      readonly type: 'ready';
      readonly before: TaskSnapshot;
      readonly continuations: readonly TaskPreparedNodeContinuation[];
      readonly sourceContinuations?: readonly TaskPreparedNodeContinuation[];
      readonly after: TaskSnapshot | null;
      append(command: TaskEditCommand): TaskPreparedRootEdit;
      readonly copies: readonly TaskSourceCopyEvidence[];
      sourceCopiesAvailable(): boolean;
      continueSourceComment(source: CommentRef): CommentRef | undefined;
      assessMerge(source: TaskNodeRef): Promise<TaskMergePreservation | undefined>;
      copySource(input: TaskSourceCopy): Promise<TaskPreparedRootEdit>;
      partitionFields(selections: readonly TaskFieldSelection[]):
        | {
            readonly selected: TaskPreparedRootEdit;
            rebase(
              current: TaskSnapshot,
            ): Promise<TaskPreparedRootEdit | TaskEditRefreshUnavailable>;
          }
        | undefined;
      refresh(current: TaskSnapshot): Promise<TaskPreparedRootEdit | TaskEditRefreshUnavailable>;
      commit(current?: TaskWriteCheck): Promise<TaskRepositoryResult>;
    }
  | { readonly type: 'invalid'; readonly result: TaskRepositoryResult };

export interface PreparedTaskCreateGuard {
  validateBeforeProvision(): Promise<boolean>;
  check(file: object, live: string, candidate: string): boolean;
}
export type TaskPreparedCreateRoot =
  | {
      readonly type: 'ready';
      readonly after: TaskSnapshot;
      readonly continuations: readonly TaskPreparedNodeContinuation[];
      append(command: TaskEditCommand): TaskPreparedCreateRoot;
      readonly copies: readonly TaskSourceCopyEvidence[];
      sourceCopiesAvailable(): boolean;
      continueSourceComment(source: CommentRef): CommentRef | undefined;
      assessMerge(source: TaskNodeRef): Promise<TaskMergePreservation | undefined>;
      copySource(input: TaskSourceCopy): Promise<TaskPreparedCreateRoot>;
      refresh(options?: {
        readonly createdDestinationAnchor?: TaskSnapshot;
      }): Promise<TaskPreparedCreateRoot>;
      acceptsRenderedContent(live: string): boolean;
      templateCurrent(): boolean;
      acceptOwnedNote(file: object, content: string, current: () => boolean): Promise<boolean>;
      validateBeforeProvision(
        check?: PreparedTaskCreateGuard['check'],
        plannedContent?: string,
      ): Promise<boolean>;
      commit(guard: PreparedTaskCreateGuard): Promise<TaskRepositoryResult>;
    }
  | { readonly type: 'invalid'; readonly result: TaskRepositoryResult };

export interface TaskRepository {
  prepareCreateRoot?(
    destination: TaskDestination,
    draft: TaskDraft,
  ): Promise<TaskPreparedCreateRoot>;
  prepareRootEdit?(root: TaskSnapshot): Promise<TaskPreparedRootEdit>;
  createProjectRoot?(
    destination: ProjectTaskDestination,
    draft: TaskDraft,
  ): Promise<ProjectTaskResult>;
  moveProjectRoot?(
    destination: ProjectTaskDestination,
    source: ProjectTaskSource,
  ): Promise<ProjectTaskResult>;
  readonly supportsStrictStatusPreconditions?: true;
  hierarchy(request: TaskHierarchyRequest): Promise<TaskRepositoryResult>;
  prepareHierarchy?(request: TaskHierarchyRequest): Promise<TaskPreparedHierarchy>;
  /** Production adapters opt in to immutable revision preconditions. */
  readonly supportsRevisionPreconditions?: true;
  edit(request: TaskEditRequest | TaskEditCommand): Promise<TaskRepositoryResult>;
  /** Atomically edits dependency metadata and returns the outcome target's fresh root. */
  editBatch(request: TaskEditBatchRequest): Promise<TaskRepositoryResult>;
  /** Owns same-file atomicity or two-file exact-source compensation through final proof. */
  reverseDependency?(request: ReverseDependencyRequest): Promise<TaskRepositoryResult>;
  /** Check the indexed line with the same Markdown edits that a dependency write will apply. */
  canEditDependencyLine?(source: string, edits: readonly TaskEditRequest[]): boolean;
  /** One atomic metadata edit per note, with exact-source compensation across notes. */
  editDependencies?(request: DependencyEditRequest): Promise<TaskRepositoryResult>;
  /** Creates a direct child and its dependency edge in one guarded root edit. */
  createDependencySubtask(request: CreateDependencySubtaskRequest): Promise<TaskRepositoryResult>;
  completeRecurrence(
    request: RecurrenceCompletionRevisionRequest | RecurrenceCompletionRequest,
  ): Promise<TaskRepositoryResult>;
  create(destination: TaskDestination, draft: TaskDraft): Promise<TaskRepositoryResult>;
  move(
    request: TaskMoveRequest | TaskRef,
    legacyDestination?: TaskDestination,
  ): Promise<TaskRepositoryResult>;
  archive?(
    request: TaskMoveRequest | TaskRef,
    legacyDestination?: TaskDestination,
  ): Promise<TaskRepositoryResult>;
}

export type TaskPreparedHierarchy =
  | ({ readonly type: 'ready'; commit(): Promise<TaskRepositoryResult> } & TaskHierarchyPreview)
  | { readonly type: 'invalid'; readonly result: TaskRepositoryResult };
