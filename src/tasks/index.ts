export type {
  CalendarProjectionSources,
  CalendarTaskSource,
  CreateTaskCommandInitial,
  TaskApplicationApi,
  TaskArchiveSession,
  TaskCaptureApplicationApi,
  TaskCreateSession,
  TaskDependencyQueryApi,
  TaskIndexEvent,
  TaskQueryApi,
  TaskSearchEligibilityBatch,
  TaskSearchEligibilityRequest,
  TimeTrackingQueryApi,
} from './application/TaskApplicationApi';
export {
  editTaskDependencies,
  type TaskDependencyEdit,
  type TaskDependencyEditResult,
} from './application/taskDependencyEdits';
export type {
  TaskStatisticsSnapshot,
  TaskStatisticsSource,
} from './application/TaskStatisticsSource';
export { cloneTaskSnapshot } from './domain/cloneTaskSnapshot';
export type {
  ArchiveRecovery,
  CreateDependencySubtaskCommand,
  FieldUpdate,
  MoveRecovery,
  PlanningTarget,
  SubtaskPatch,
  TaskCommand,
  TaskCommandResult,
  TaskOccurrenceResult,
  TaskPatch,
  TimeEntryRemovalRecovery,
} from './domain/commands';
export {
  formatCommentTimeLabel,
  type CommentTimeContext,
  type CommentTimeContextProvider,
} from './domain/commentTimeLabel';
export { dependencySubtaskChild } from './domain/dependencySubtaskProof';
export { daysBetweenLocalDates, shiftLocalDate } from './domain/localDateMath';
export {
  expandRecurrenceReferences,
  parseRecurrenceRule,
  recurrenceLabel,
  type RecurrenceParseResult,
  type RecurrencePolicy,
} from './domain/recurrence';
export {
  taskCommandRootRef,
  taskNodeAtSourcePath,
  taskNodeRootRef,
} from './domain/taskCommandTargets';
export type {
  DependencyDirection,
  TaskDependencyEligibility,
  TaskDependencyProjection,
  TaskDependencyRelation,
  TaskNodeSnapshot,
} from './domain/taskDependencies';
export {
  sameTaskTreeExceptDependencies,
  sameTaskTreeExceptTimeEntries,
  taskReconciliationKey,
  type TaskResolution,
} from './domain/taskReconciliation';
export {
  isTaskInboxMember,
  matchesInboxPolicy,
  normalizeTaskTagInput,
  resolveInboxCreationPolicy,
  sameTag,
  taskPrefixForSubtask,
  taskTagsAfterPatch,
} from './domain/taskTags';
export { sameTaskTreeWithOwnedChanges } from './domain/taskTreeChangeProof';
export type { OffsetAt } from './domain/timeEntry';
export {
  entryDurationMs,
  formatTrackedDuration,
  formatTrackedDurationWithSeconds,
  groupTrackedDays,
  localDayStartMs,
  openTimersExtraMs,
  ownTimerRunning,
  recentTrackingWindow,
  resumeTarget,
  shiftLocalDayStartMs,
  subtreeRunning,
  subtreeTotal,
  taskNodeAddress,
  timeEntryRef,
  totalMs,
  type TimeEntrySnapshot,
  type TrackedDay,
  type TrackedDayRow,
  type TrackedEntry,
  type TrackedTotal,
} from './domain/timeTracking';
export { sameTaskNodeRef } from './domain/types';
export type {
  CommentRef,
  DateRange,
  DurationMinutes,
  LocalDate,
  LocalTime,
  SubtaskRef,
  SubtaskSnapshot,
  TaskCommentSnapshot,
  TaskInsertionPolicy,
  TaskNodeRef,
  TaskPlanning,
  TaskPriority,
  TaskRef,
  TaskSnapshot,
  TaskStatus,
  TaskStatusType,
  TaskTextTarget,
  TimeEntryRef,
} from './domain/types';
export {
  durationMinutes,
  formatDurationMinutes,
  isSingleLineText,
  isValidTaskDescription,
  localDate,
  localTime,
} from './domain/validation';

export { clampDurationToDay } from './domain/taskDuration';

export type { TaskHierarchyRecovery } from './domain/taskHierarchy';

export { hierarchyWouldCycle } from './domain/taskHierarchy';

export type { TaskDependencySummary } from './domain/taskSearchTypes';

export {
  searchHydrationLimits,
  type TaskReadProjectionApi,
  type TaskSearchApi,
  type TaskSearchCursor,
  type TaskSearchState,
} from './application/TaskSearchApi';
export { TaskSearchError } from './domain/taskSearchTypes';
export type {
  TaskOrganizationRecord,
  TaskSearchAddress,
  TaskSearchHit,
  TaskSearchHydratedHit,
} from './domain/taskSearchTypes';

export {
  matchSearchText,
  matchesSearchText,
  prepareSearchQuery,
  type PreparedSearchQuery,
  type SearchWordSegmenter,
} from './domain/searchMatchPolicy';
export {
  taskSearchContext,
  type TaskSearchContext,
  type TaskSearchEvidence,
  type TaskSearchTreeNode,
} from './infrastructure/search/taskSearchContext';

export { createSearchWordSegmenter } from './infrastructure/search/searchWordSegmenter';

export { normalizeCommentText } from './domain/commentText';

export {
  taskHasFutureDate,
  taskOccupiedDates,
  taskOccurrenceCompletion,
  taskTodayOccurrence,
} from './domain/taskOccupiedDates';
export { observedTaskTags, taskNodeSourceLine } from './domain/taskSearchProjection';

export type { TaskOccurrenceCompletion } from './domain/taskOccupiedDates';
export {
  nodeAtSearchAddress,
  rootTaskNodeSnapshot,
  taskSearchAddressKey,
  taskTreeNodes,
} from './domain/taskSearchProjection';

export type { TaskDateRole } from './domain/taskOccupiedDates';

export type { TaskCreateRequest } from './application/TaskApplicationApi';
export type { TaskCheckedMutationApi } from './application/TaskCheckedMutationApi';
export { recognizeTaskInput, type TaskInputServices } from './application/TaskInputRecognizer';
export { inspectTaskInput } from './domain/taskInputInspection';
export {
  projectTaskInput,
  projectTaskInputContext,
  taskInputPreflightBody,
  taskInputPreflightInitial,
  type TaskInputProjection,
} from './domain/taskInputProjection';
export {
  applyTaskInputAction,
  createTaskInputState,
  editTaskInput,
  type TaskInputAction,
  type TaskInputState,
} from './domain/taskInputState';
export { taskInputReference } from './domain/taskInputTypes';
export type {
  TaskCreateContextPreview,
  TaskCreatePreview,
  TaskInputReference,
} from './domain/taskInputTypes';
export { readTaskLinePrefix } from './domain/taskLineSourceModel';
export type { TaskInputLanguages } from './infrastructure/input/languageRegistry';
export {
  normalizeNoteTaskLine,
  noteTaskMarker,
  noteTaskSuggestion,
  type NoteTaskSuggestion,
} from './infrastructure/markdown/noteTaskText';

export type { TaskInputRecurrenceCandidate } from './domain/recurrenceInputTypes';

export type { RecurrenceInputParser } from './application/RecurrenceInputParser';

export type {
  ProjectSourceReadApi,
  TaskAcceptedOccurrenceChange,
  TaskIntegrationReadApi,
  TaskNodeReadQuery,
  TaskReadNode,
  TaskReadObservation,
  TaskReadResult,
} from './application/TaskIntegrationReadApi';
export { projectTaskFailure } from './application/TaskProjectCommands';
export type {
  ProjectTaskDestination,
  ProjectTaskExecution,
  TaskProjectCommands,
} from './application/TaskProjectCommands';
export type {
  TaskStatusMutationApi,
  TaskStatusMutationOutcome,
  TaskStatusMutationRequest,
  TaskStatusOccurrenceContinuation,
} from './application/TaskStatusMutationApi';
export type { TaskOccurrenceAddress } from './domain/taskOccurrence';

export type {
  PreparedTaskEditCommand,
  TaskEditPartition,
  TaskEditPreparation,
  TaskEditPreparationApi,
  TaskFieldSelection,
  TaskHierarchyPreparation,
  TaskHierarchyPreparationApi,
} from './application/TaskEditPreparationApi';

export type {
  TaskCreatePreparation,
  TaskCreatePreparationApi,
  TaskCreatePreparationDestination,
  TaskCreateTreeNode,
} from './application/TaskCreatePreparationApi';

export { addEntryToTotal } from './domain/timeTracking';

export type { TaskStatusRule } from './domain/types';

export type { TaskSourceCopy, TaskSourceCopyEvidence } from './application/TaskSourceCopyApi';
