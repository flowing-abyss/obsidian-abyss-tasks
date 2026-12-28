import type { ActiveBlockingRelation, DependencyDirection } from './taskDependencies';
import type {
  TaskHierarchyCommand,
  TaskHierarchyOutcome,
  TaskHierarchyRecovery,
} from './taskHierarchy';
import type {
  CommentRef,
  DurationMinutes,
  LocalDate,
  LocalTime,
  OnCompletion,
  SubtaskRef,
  TaskDestination,
  TaskMutationTarget,
  TaskNodeRef,
  TaskPriority,
  TaskRef,
  TaskSnapshot,
  TaskStatusRule,
  TaskTextTarget,
  TimeEntryRef,
} from './types';
import type { TaskIssue } from './validation';

export type FieldUpdate<T> =
  { readonly type: 'set'; readonly value: T } | { readonly type: 'clear' };

export interface TaskPatch {
  readonly markdownTitle?: FieldUpdate<string>;
  readonly priority?: FieldUpdate<TaskPriority>;
  readonly due?: FieldUpdate<LocalDate>;
  readonly scheduled?: FieldUpdate<LocalDate>;
  readonly start?: FieldUpdate<LocalDate>;
  readonly time?: FieldUpdate<LocalTime>;
  readonly duration?: FieldUpdate<DurationMinutes>;
  readonly recurrence?: FieldUpdate<string>;
  readonly onCompletion?: FieldUpdate<OnCompletion>;
  readonly tags?: {
    readonly add?: readonly string[];
    readonly remove?: readonly string[];
  };
}

export type SubtaskPatch = TaskPatch;

type TaskInitialFields = Omit<TaskPatch, 'markdownTitle'> & {
  readonly status?: Pick<TaskStatusRule, 'id' | 'symbol' | 'type'>;
};

type TaskCreationDestination =
  | { readonly type: 'configured-default' }
  | {
      readonly type: 'explicit';
      readonly destination: TaskDestination;
      readonly provision?: 'if-missing';
    };

export type PlanningTarget =
  | { readonly type: 'task'; readonly ref: TaskRef }
  | { readonly type: 'subtask'; readonly ref: SubtaskRef };

export type TaskStatusTarget = TaskNodeRef;

export interface CreateDependencySubtaskCommand {
  readonly type: 'create-dependency-subtask';
  readonly current: TaskNodeRef;
  readonly direction: DependencyDirection;
  readonly text: string;
}

export type TaskCommand =
  | TaskHierarchyCommand
  | CreateDependencySubtaskCommand
  | {
      readonly type: 'create';
      readonly markdownBody: string;
      readonly destination: TaskCreationDestination;
      readonly initial?: TaskInitialFields;
    }
  | {
      readonly type: 'patch';
      readonly target: { readonly type: 'task'; readonly ref: TaskRef };
      readonly patch: TaskPatch;
    }
  | {
      readonly type: 'patch';
      readonly target: { readonly type: 'subtask'; readonly ref: SubtaskRef };
      readonly patch: SubtaskPatch;
    }
  | {
      readonly type: 'reorder-tags';
      readonly target: TaskNodeRef;
      readonly tags: readonly string[];
    }
  | { readonly type: 'update-time-entry-note'; readonly entry: TimeEntryRef; readonly text: string }
  | { readonly type: 'append-title'; readonly target: TaskNodeRef; readonly markdown: string }
  | { readonly type: 'set-status'; readonly target: TaskStatusTarget; readonly symbol: string }
  | { readonly type: 'toggle-completion'; readonly target: TaskStatusTarget }
  | {
      readonly type: 'add-dependency';
      readonly blocker: TaskNodeRef;
      readonly dependent: TaskNodeRef;
    }
  | ReverseDependencyCommand
  | {
      readonly type: 'remove-dependency';
      readonly dependent: TaskNodeRef;
      readonly dependencyId: string;
    }
  | {
      readonly type: 'restore-dependency';
      readonly dependent: TaskNodeRef;
      readonly recovery: DependencyRemovalRecovery;
    }
  | { readonly type: 'reschedule'; readonly ref: TaskRef; readonly date: LocalDate }
  | { readonly type: 'shift-schedule'; readonly ref: TaskRef; readonly days: number }
  | {
      readonly type: 'move-time-slot';
      readonly ref: TaskRef;
      readonly days: number;
      readonly time: LocalTime;
    }
  | { readonly type: 'move-to-all-day'; readonly ref: TaskRef; readonly days: number }
  | {
      readonly type: 'set-time-slot';
      readonly ref: TaskRef;
      readonly date: LocalDate;
      readonly time: LocalTime;
      readonly duration?: DurationMinutes;
    }
  | { readonly type: 'convert-to-all-day'; readonly ref: TaskRef; readonly date: LocalDate }
  | {
      readonly type: 'set-span-boundary';
      readonly ref: TaskRef;
      readonly boundary: 'start' | 'due';
      readonly date: LocalDate;
    }
  | { readonly type: 'extend-span'; readonly ref: TaskRef; readonly due: LocalDate }
  | { readonly type: 'set-description'; readonly target: TaskNodeRef; readonly text: string | null }
  | { readonly type: 'add-subtask'; readonly parent: TaskNodeRef; readonly text: string }
  | { readonly type: 'delete-subtask'; readonly subtask: SubtaskRef }
  | ({ readonly type: 'restore-subtask' } & SubtaskRemovalRecovery)
  | {
      readonly type: 'reorder-subtask';
      readonly subtask: SubtaskRef;
      readonly target: SubtaskRef;
      readonly placement: 'before' | 'after';
    }
  | { readonly type: 'start-tracking'; readonly parent: TaskNodeRef }
  | { readonly type: 'stop-tracking'; readonly parent?: TaskNodeRef }
  | { readonly type: 'add-comment'; readonly parent: TaskNodeRef; readonly text: string }
  | {
      readonly type: 'update-comment';
      readonly comment: CommentRef;
      readonly text: string;
    }
  | { readonly type: 'delete-comment'; readonly comment: CommentRef }
  | { readonly type: 'delete-time-entry'; readonly entry: TimeEntryRef }
  | ({ readonly type: 'restore-time-entry' } & TimeEntryRemovalRecovery)
  | {
      readonly type: 'edit-link';
      readonly target: TaskTextTarget;
      readonly occurrence: number;
      readonly replacement: string;
    }
  | { readonly type: 'delete'; readonly ref: TaskRef }
  | { readonly type: 'archive'; readonly ref: TaskRef }
  | { readonly type: 'move'; readonly ref: TaskRef; readonly destination: TaskDestination };

export interface TaskOccurrenceResult {
  readonly root: TaskSnapshot;
  readonly target: TaskNodeRef;
}

export interface DependencyRemovalRecovery {
  readonly dependencyId: string;
  readonly beforeIds: readonly string[];
  readonly afterIds: readonly string[];
  /** Exact task-line bytes around the committed removal; transient Undo evidence only. */
  readonly source?: {
    readonly before: string;
    readonly after: string;
  };
}

export interface ReverseDependencyCommand {
  readonly type: 'reverse-dependency';
  readonly blocker: TaskNodeRef;
  readonly dependent: TaskNodeRef;
  readonly dependencyId: string;
}

export interface DependencyCommandOutcome {
  readonly type: 'dependency';
  readonly change: 'added' | 'removed' | 'restored' | 'reversed';
  readonly dependencyId: string;
  readonly dependent: TaskOccurrenceResult;
  readonly blocker?: TaskOccurrenceResult;
  readonly removalRecovery?: DependencyRemovalRecovery;
}

export interface DependencySubtaskCreationOutcome {
  readonly type: 'dependency-subtask';
  readonly change: 'created';
  readonly direction: DependencyDirection;
  readonly dependencyId: string;
  readonly current: TaskOccurrenceResult;
  readonly child: TaskOccurrenceResult;
}

export interface SubtaskRemovalRecovery {
  readonly parent: TaskNodeRef;
  readonly markdown: string;
  readonly placement: {
    readonly relativeLine: number;
    readonly before?: SubtaskRef;
    readonly after?: SubtaskRef;
    /** Separator consumed when deleting a final subtree without a trailing newline. */
    readonly lineEnding?: '\n' | '\r\n';
  };
}

/** Everything `restore-time-entry` needs to put one removed entry line back where it was. */
export interface TimeEntryRemovalRecovery {
  readonly parent: TaskNodeRef;
  readonly markdown: string;
  readonly relativeLine: number;
}

export type TaskCommandOutcome =
  | TaskHierarchyOutcome
  | DependencyCommandOutcome
  | DependencySubtaskCreationOutcome
  | {
      readonly type: 'task';
      readonly task: TaskSnapshot;
      readonly subtaskRemovalRecovery?: SubtaskRemovalRecovery;
      readonly timeEntryRemovalRecovery?: TimeEntryRemovalRecovery;
      /** The closed session was too short to record, so the note keeps no trace of it. */
      readonly discardedShortEntry?: true;
    }
  /** Every `stop-tracking` result carries this one shape, whether or not anything was running. */
  | { readonly type: 'stopped'; readonly discardedShortEntry?: true }
  | {
      readonly type: 'deleted';
      readonly ref: TaskRef;
      readonly noteCleanupWarning?: {
        readonly cause: 'read-failed' | 'removal-unconfirmed';
        readonly path: string;
      };
    }
  | { readonly type: 'archived'; readonly ref: TaskRef; readonly filePath: string }
  | {
      readonly type: 'recurrence';
      readonly active: TaskOccurrenceResult;
      readonly completed?: TaskOccurrenceResult;
    };

export interface TaskResolutionCandidate {
  readonly root: TaskSnapshot;
  readonly target: TaskMutationTarget;
}

export interface MoveRecovery {
  readonly source: TaskRef;
  readonly targetPath: string;
  readonly copiedTask: TaskSnapshot;
  readonly state: 'target-copied-source-remains';
  readonly cause: 'conflict' | 'not-found' | 'ambiguous' | 'io-error';
}

export interface ArchiveRecovery {
  readonly source: TaskRef;
  readonly targetPath: string;
  readonly state: 'target-copied-source-remains' | 'source-removal-unknown';
  readonly cause: 'conflict' | 'not-found' | 'ambiguous' | 'io-error';
}

export type TaskCommandResult =
  | {
      readonly type: 'blocked';
      readonly target: TaskNodeRef;
      readonly blockers: readonly ActiveBlockingRelation[];
    }
  | { readonly type: 'ok'; readonly outcome: TaskCommandOutcome; readonly changed: boolean }
  | { readonly type: 'conflict'; readonly current: TaskSnapshot }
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
