// @vitest-environment node
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { chronoLocales } from '../src/tasks/infrastructure/input/languageRegistry';
import { SOURCE_WALK_TIMEOUT_MS } from './support/timeouts';

const ROOT = ts.sys.resolvePath(`${import.meta.dirname}/..`);
const SRC_ROOT = ts.sys.resolvePath(`${ROOT}/src`);
const TASK_PUBLIC_ENTRY = 'src/tasks';
const RECURRENCE_ENGINE = 'src/tasks/domain/recurrence.ts';

const LEGACY_BRIDGE_FILES = [
  'src/mutation/TaskLocator.ts',
  'src/mutation/TaskMutationService.ts',
  'src/mutation/insertTaskBlock.ts',
  'src/mutation/validateMutatedLine.ts',
] as const;

// Calendar modules outside `src/panels/calendar/` and `src/views/`, which `calendarModules`
// scans whole; `CenterPanel` hosts calendar mode from the panel shell.
const CALENDAR_HOST_MODULES = ['src/panels/CenterPanel.ts', 'src/panels/RightPanel.ts'] as const;

const RECURRENCE_EDITOR_WRITE_CONSUMERS = [
  'src/panels/CenterPanel.ts',
  'src/panels/right/InspectorPlanningSurfaces.ts',
] as const;

interface AllowedWriter {
  readonly mutation:
    | 'note prose mutation'
    | 'single-task transaction'
    | 'destination provisioning'
    | 'project creation scaffold'
    | 'project metadata'
    | 'vault-wide tag rename'
    | 'command history persistence'
    | 'locale cache persistence'
    | 'rule definition persistence';
  readonly reason: string;
}

const ALLOWED_WRITER_CALLS: Record<string, AllowedWriter> = {
  'src/languages/ObsidianLocaleStorage.ts#ObsidianLocaleStorage.replace#process#1': {
    mutation: 'locale cache persistence',
    reason:
      'Compare the previous locale cache before replacing a validated pack or attempt marker.',
  },
  'src/rules/ObsidianRuleStorage.ts#ObsidianRuleStorage.replace#process#1': {
    mutation: 'rule definition persistence',
    reason: 'Compares previous bytes inside one transaction on the plugin-owned rules.json only.',
  },
  'src/main.ts#TaskCalendarPlugin.commandSessionStorage#process#1': {
    mutation: 'command history persistence',
    reason:
      'Composition-root history port compares exact previous bytes before replacing a scoped session or control file.',
  },
  'src/notes/NoteApplicationService.ts#NoteApplicationService.commitPreparedSection#process#1': {
    mutation: 'note prose mutation',
    reason:
      'Changes one sealed prose section after exact file, accepted bytes, scope and canonical frontmatter/task ownership validation.',
  },
  'src/projects/ProjectManager.ts#ProjectManager.updateIntegrationProject#process#1': {
    mutation: 'project metadata',
    reason: 'Rechecks a pinned project and all proposed metadata in one note transaction.',
  },
  'src/notes/NoteTemplateService.ts#NoteTemplateService.commitStaticNote#vault.create#1': {
    mutation: 'destination provisioning',
    reason:
      'Creates final static note bytes only after checking the original template, settings and candidate scope.',
  },
  'src/projects/ProjectManager.ts#ProjectManager.applyEditsGuarded#process#1': {
    mutation: 'project metadata',
    reason:
      'One guarded project-note transaction validates fresh expected metadata and applies the prepared batch for that file.',
  },
  'src/projects/ProjectManager.ts#ProjectManager.createProjectFile#process#1': {
    mutation: 'project creation scaffold',
    reason: 'Adds the configured task section only to the newly owned, template-free project note.',
  },
  'src/projects/ProjectManager.ts#ProjectManager.writeStatusRename#process#1': {
    mutation: 'project metadata',
    reason:
      'A guarded status-definition rename updates only fresh qualifying project notes still carrying the expected literal.',
  },
  'src/projects/ProjectManager.ts#ProjectManager.restoreStatusRename#process#1': {
    mutation: 'project metadata',
    reason:
      'Rename recovery compensates only note values that still match the value written by the failed operation.',
  },
  'src/notes/NoteTemplateService.ts#NoteTemplateService.createPreparedNote#vault.create#1': {
    mutation: 'destination provisioning',
    reason: 'Creates the owned destination before applying an optional template.',
  },
  'src/notes/NoteTemplateService.ts#NoteTemplateService.applyTemplate#process#1': {
    mutation: 'destination provisioning',
    reason:
      'Applies template output only while the destination still contains the service-owned preparation snapshot.',
  },
  'src/tags/TagManager.ts#TagManager.applyVaultRenames#process#1': {
    mutation: 'vault-wide tag rename',
    reason: 'A global tag rename intentionally updates task and non-task text across the vault.',
  },
  'src/tasks/infrastructure/obsidian/ObsidianTaskRepository.ts#ObsidianTaskRepository.processFile_abyssPrivate#process#1':
    {
      mutation: 'single-task transaction',
      reason: 'The sole revision-confirming transaction boundary for task commands.',
    },
};

const PUBLIC_TASK_EXPORT_CONSUMERS: Record<string, readonly string[]> = {
  editTaskDependencies: ['src/panels/task-collection/canvasCommands.ts'],
  taskNodeAtSourcePath: ['src/rules/RuleTaskWriter.ts'],
  TaskCheckedMutationApi: ['src/rules/RuleTaskWriter.ts'],
  taskNodeRootRef: ['src/integrations/taskContentCopies.ts'],
  TaskSourceCopy: ['src/integrations/taskContentApi.ts'],
  TaskSourceCopyEvidence: ['src/integrations/taskContentCopies.ts'],
  TaskAcceptedOccurrenceChange: ['src/integrations/TaskIdentityRegistry.ts'],
  TaskNodeReadQuery: ['src/integrations/taskSearchApi.ts'],
  TaskIntegrationReadApi: [
    'src/integrations/TaskApiProvider.ts',
    'src/integrations/taskApiMutations.ts',
  ],
  TaskStatusMutationApi: [
    'src/integrations/TaskApiProvider.ts',
    'src/integrations/taskApiMutations.ts',
  ],
  TaskStatusMutationRequest: ['src/integrations/taskApiMutations.ts'],
  TaskStatusMutationOutcome: ['src/integrations/taskApiMutations.ts'],
  ProjectSourceReadApi: ['src/projects/projectIntegration.ts'],
  ProjectTaskDestination: ['src/projects/projectTaskCommands.ts'],
  ProjectTaskExecution: ['src/projects/projectTaskCommands.ts'],
  TaskProjectCommands: ['src/projects/projectTaskCommands.ts'],
  projectTaskFailure: ['src/projects/projectTaskCommands.ts'],
  TaskReadResult: [
    'src/integrations/taskApiReads.ts',
    'src/projects/projectApi.ts',
    'src/projects/projectIntegration.ts',
  ],
  TaskReadNode: [
    'src/integrations/taskApiMutations.ts',
    'src/integrations/TaskIdentityRegistry.ts',
    'src/integrations/taskApiReads.ts',
    'src/integrations/taskDto.ts',
  ],
  TaskReadObservation: [
    'src/integrations/taskApiMutations.ts',
    'src/integrations/TaskCursorRegistry.ts',
    'src/integrations/TaskApiProvider.ts',
    'src/integrations/taskApiReads.ts',
    'src/integrations/projectApiReads.ts',
    'src/integrations/ProjectReadRegistry.ts',
  ],
  TaskOccurrenceAddress: ['src/integrations/TaskIdentityRegistry.ts'],
  TaskStatusOccurrenceContinuation: [
    'src/integrations/TaskIdentityRegistry.ts',
    'src/integrations/taskApiMutations.ts',
  ],
  TaskCreateRequest: ['src/ui/taskCapture/TaskCaptureController.ts'],
  TaskCreatePreview: ['src/ui/taskCapture/TaskCaptureController.ts'],
  TaskCreateContextPreview: [
    'src/ui/taskCapture/TaskCaptureController.ts',
    'src/ui/taskCapture/CaptureMetadataRow.ts',
  ],
  RecurrenceInputParser: [
    'src/panels/CenterPanel.ts',
    'src/panels/RightPanel.ts',
    'src/panels/right/InspectorPlanningSurfaces.ts',
    'src/ui/TaskModal.ts',
    'src/ui/recurrence/RecurrenceEditor.ts',
  ],
  recurrenceLabel: [
    'src/panels/right/InspectorPlanningSurfaces.ts',
    'src/ui/recurrence/RecurrenceEditor.ts',
    'src/ui/recurrence/renderRecurrenceBadge.ts',
    'src/ui/taskCapture/CaptureMetadataRow.ts',
  ],
  TaskInputRecurrenceCandidate: ['src/ui/taskCapture/TaskCaptureController.ts'],
  TaskInputReference: ['src/ui/taskCapture/TaskCaptureController.ts'],
  inspectTaskInput: ['src/ui/taskCapture/TaskCaptureController.ts'],
  projectTaskInput: ['src/ui/taskCapture/TaskCaptureController.ts'],
  projectTaskInputContext: ['src/ui/taskCapture/TaskCaptureController.ts'],
  taskInputPreflightInitial: ['src/ui/taskCapture/TaskCaptureController.ts'],
  taskInputPreflightBody: ['src/ui/taskCapture/TaskCaptureController.ts'],
  TaskInputProjection: ['src/ui/taskCapture/TaskCaptureController.ts'],
  createTaskInputState: ['src/ui/taskCapture/TaskCaptureController.ts'],
  editTaskInput: ['src/ui/taskCapture/TaskCaptureController.ts'],
  applyTaskInputAction: ['src/ui/taskCapture/TaskCaptureController.ts'],
  TaskInputAction: [
    'src/ui/taskCapture/CaptureMetadataRow.ts',
    'src/ui/taskCapture/TaskCaptureController.ts',
  ],
  TaskInputState: ['src/ui/taskCapture/TaskCaptureController.ts'],
  recognizeTaskInput: ['src/ui/taskCapture/TaskCaptureController.ts'],
  taskInputReference: ['src/main.ts'],
  TaskInputLanguages: ['src/main.ts'],
  TaskInputServices: [
    'src/main.ts',
    'src/views/PanelView.ts',
    'src/ui/taskCapture/TaskCaptureController.ts',
  ],

  noteTaskMarker: ['src/ui/noteTasks/editor.ts'],
  readTaskLinePrefix: [
    'src/ui/noteTasks/editor.ts',
    'src/ui/noteTasks/reading.ts',
    'src/ui/noteTasks/suggestions.ts',
  ],
  normalizeNoteTaskLine: ['src/ui/noteTasks/suggestions.ts'],
  noteTaskSuggestion: ['src/ui/noteTasks/suggestions.ts'],
  NoteTaskSuggestion: ['src/ui/noteTasks/suggestions.ts'],
  normalizeCommentText: ['src/ui/ownedTaskSelection.ts'],
  TaskSearchEligibilityRequest: ['src/ui/TaskDependencySearchProvider.ts'],
  TaskSearchEligibilityBatch: ['src/ui/TaskDependencySearchProvider.ts'],
  createSearchWordSegmenter: [
    'src/ui/dependencySearch.ts',
    'src/panels/center/TaskSearch.ts',
    'src/ui/NoteSuggest.ts',
    'src/ui/ProjectPropertySuggest.ts',
    'src/ui/tagDropdown.ts',
    'src/ui/TagPickerModal.ts',
    'src/panels/projects/projectCellValuePicker.ts',
    'src/ui/iconPicker.ts',
    'src/panels/projects/ProjectsTableView.ts',
  ],
  matchSearchText: ['src/ui/markSearchText.ts'],
  matchesSearchText: [
    'src/ui/NoteSuggest.ts',
    'src/ui/ProjectPropertySuggest.ts',
    'src/ui/tagDropdown.ts',
    'src/ui/TagPickerModal.ts',
    'src/panels/projects/projectCellValuePicker.ts',
    'src/ui/iconPicker.ts',
    'src/projects/projectTableModel.ts',
  ],
  prepareSearchQuery: [
    'src/ui/dependencySearch.ts',
    'src/panels/center/TaskSearch.ts',
    'src/ui/NoteSuggest.ts',
    'src/ui/ProjectPropertySuggest.ts',
    'src/ui/tagDropdown.ts',
    'src/ui/TagPickerModal.ts',
    'src/panels/projects/projectCellValuePicker.ts',
    'src/ui/iconPicker.ts',
    'src/projects/projectTableModel.ts',
  ],
  PreparedSearchQuery: [
    'src/ui/dependencySearch.ts',
    'src/ui/markSearchText.ts',
    'src/panels/projects/projectCellValuePicker.ts',
    'src/projects/projectTableModel.ts',
  ],
  SearchWordSegmenter: [
    'src/ui/markSearchText.ts',
    'src/ui/tagDropdown.ts',
    'src/panels/projects/projectCellValuePicker.ts',
    'src/projects/projectTableModel.ts',
  ],
  taskSearchContext: ['src/panels/center/TaskSearch.ts'],
  TaskSearchContext: ['src/panels/center/TaskCardRenderer.ts'],
  TaskSearchEvidence: ['src/panels/center/TaskSearchTree.ts'],
  TaskSearchTreeNode: ['src/panels/center/TaskSearchTree.ts'],
  TaskSearchApi: [
    'src/ui/dependencySearch.ts',
    'src/ui/TaskModal.ts',
    'src/panels/RightPanel.ts',
    'src/panels/right/InspectorDependencies.ts',
    'src/ui/TaskDependencySearchProvider.ts',
    'src/panels/center/TaskSearch.ts',
    'src/panels/task-list/TaskSearchRows.ts',
    'src/views/PanelView.ts',
  ],
  searchHydrationLimits: [
    'src/panels/task-list/TaskSearchRows.ts',
    'src/ui/TaskDependencySearchProvider.ts',
    'src/integrations/taskSearchApi.ts',
  ],
  TaskReadProjectionApi: ['src/panels/center/TaskSearch.ts'],
  TaskSearchState: [
    'src/panels/center/TaskSearch.ts',
    'src/ui/TaskDependencySearchProvider.ts',
    'src/ui/dependencySearch.ts',
  ],
  TaskSearchError: [
    'src/ui/searchStatus.ts',
    'src/ui/TaskDependencySearchProvider.ts',
    'src/ui/dependencySearch.ts',
  ],
  TaskSearchAddress: [
    'src/panels/task-list/TaskSearchRows.ts',
    'src/task-lists/taskSearchOrganization.ts',
    'src/ui/TaskDependencySearchProvider.ts',
  ],
  TaskSearchHit: [
    'src/task-lists/taskSearchOrganization.ts',
    'src/ui/TaskDependencySearchProvider.ts',
  ],
  TaskSearchHydratedHit: ['src/panels/task-list/TaskSearchRows.ts'],
  TaskOrganizationRecord: [
    'src/task-lists/taskSearchOrganization.ts',
    'src/panels/task-list/taskDailyRows.ts',
  ],
  ArchiveRecovery: ['src/ui/TaskArchiveRecoveryModal.ts'],
  CalendarProjectionSources: ['src/views/calendarOccurrences.ts'],
  CalendarTaskSource: ['src/views/calendarOccurrences.ts'],
  CommentRef: ['src/panels/RightPanel.ts'],
  CommentTimeContext: ['src/panels/RightPanel.ts', 'src/panels/right/InspectorSections.ts'],
  CommentTimeContextProvider: ['src/views/PanelView.ts', 'src/panels/RightPanel.ts'],
  CreateTaskCommandInitial: ['src/ui/taskCapture/CaptureTargetResolver.ts'],
  CreateDependencySubtaskCommand: ['src/panels/RightPanel.ts'],
  DateRange: ['src/views/calendarOccurrences.ts'],
  FieldUpdate: ['src/views/calendarOccurrences.ts'],
  LocalTime: ['src/views/calendarOccurrences.ts'],
  taskOccurrenceCompletion: ['src/views/calendarDayModel.ts'],
  taskOccupiedDates: [
    'src/views/calendarOccurrences.ts',
    'src/panels/task-list/taskDailyRows.ts',
    'src/panels/center/TaskCardRenderer.ts',
  ],
  DependencyDirection: ['src/panels/RightPanel.ts', 'src/panels/right/InspectorDependencies.ts'],
  LocalDate: [
    'src/statistics/types.ts',
    'src/statistics/statisticsCalendar.ts',
    'src/panels/CenterPanel.ts',
    'src/panels/RightPanel.ts',
    'src/panels/right/InspectorPlanningSurfaces.ts',
  ],
  MoveRecovery: ['src/ui/TaskMoveRecoveryModal.ts'],
  TaskHierarchyRecovery: ['src/ui/taskCommandResult.ts'],
  TaskHierarchyPreparation: ['src/integrations/taskContentApi.ts'],
  TaskHierarchyPreparationApi: ['src/integrations/taskContentApi.ts'],
  hierarchyWouldCycle: ['src/ui/taskHierarchyActions.ts'],
  taskPrefixForSubtask: ['src/panels/RightPanel.ts'],
  taskTagsAfterPatch: ['src/ui/ownedTaskSelection.ts'],
  isTaskInboxMember: ['src/task-lists/taskNodeMembership.ts'],
  matchesInboxPolicy: ['src/integrations/taskSearchApi.ts'],
  resolveInboxCreationPolicy: ['src/ui/taskCapture/CaptureTargetResolver.ts'],
  sameTag: ['src/ui/taskCapture/CaptureMetadataRow.ts', 'src/integrations/validation.ts'],
  isSingleLineText: ['src/apiClient/projects.ts'],
  isValidTaskDescription: ['src/apiClient/projects.ts'],
  normalizeTaskTagInput: [
    'src/integrations/validation.ts',
    'src/settings/SettingsTab.ts',
    'src/task-lists/taskNodeMembership.ts',
    'src/ui/tagDropdown.ts',
    'src/ui/taskCapture/CaptureTargetResolver.ts',
  ],
  OffsetAt: [
    'src/statistics/types.ts',
    'src/statistics/statisticsCalendar.ts',
    'src/ui/timeTracking/formatTracked.ts',
  ],
  PlanningTarget: ['src/panels/RightPanel.ts', 'src/panels/right/InspectorPlanningSurfaces.ts'],
  RecurrenceParseResult: ['src/ui/recurrence/RecurrenceEditor.ts'],
  RecurrencePolicy: ['src/ui/recurrence/RecurrenceEditor.ts'],
  SubtaskPatch: ['src/panels/RightPanel.ts'],
  SubtaskRef: ['src/panels/RightPanel.ts'],
  SubtaskSnapshot: [
    'src/statistics/statisticsDataset.ts',
    'src/panels/RightPanel.ts',
    'src/panels/right/inspectorTypes.ts',
    'src/panels/right/InspectorSections.ts',
  ],
  TaskApplicationApi: ['src/main.ts', 'src/panels/RightPanel.ts'],
  TaskArchiveSession: ['src/panels/center/TaskCommands.ts'],
  TaskCaptureApplicationApi: ['src/main.ts'],
  PreparedTaskEditCommand: ['src/integrations/taskContentApi.ts'],
  TaskEditPreparation: ['src/integrations/taskContentApi.ts'],
  TaskEditPartition: ['src/integrations/TaskRequestRegistry.ts'],
  TaskFieldSelection: ['src/integrations/taskContentApi.ts'],
  TaskCreatePreparation: ['src/integrations/taskContentApi.ts'],
  TaskCreatePreparationDestination: ['src/integrations/taskContentApi.ts'],
  TaskCreateTreeNode: ['src/integrations/taskContentApi.ts'],
  TaskSearchCursor: ['src/integrations/taskSearchApi.ts'],
  observedTaskTags: ['src/integrations/taskSearchApi.ts'],
  TaskStatusRule: ['src/integrations/taskContentApi.ts'],
  addEntryToTotal: ['src/integrations/taskTreeApi.ts'],
  TaskEditPreparationApi: ['src/main.ts', 'src/integrations/taskContentApi.ts'],
  TaskCreatePreparationApi: ['src/main.ts', 'src/integrations/taskContentApi.ts'],
  TaskCommand: ['src/panels/RightPanel.ts', 'src/panels/right/InspectorDependencies.ts'],
  TaskCommandResult: [
    'src/projects/ProjectManager.ts',
    'src/panels/RightPanel.ts',
    'src/panels/right/InspectorPlanningSurfaces.ts',
  ],
  TaskCommentSnapshot: ['src/panels/RightPanel.ts', 'src/panels/right/InspectorSections.ts'],
  TaskCreateSession: ['src/ui/taskCapture/CaptureTargetResolver.ts'],
  TaskIndexEvent: ['src/projects/ProjectStore.ts'],
  TaskInsertionPolicy: ['src/main.ts'],
  TaskNodeRef: [
    'src/statistics/types.ts',
    'src/statistics/statisticsDataset.ts',
    'src/panels/RightPanel.ts',
    'src/panels/right/InspectorPlanningSurfaces.ts',
    'src/panels/right/InspectorDependencies.ts',
    'src/panels/right/InspectorSections.ts',
  ],
  TaskPlanning: ['src/views/calendarOccurrences.ts', 'src/task-lists/taskNodeMembership.ts'],
  DurationMinutes: ['src/ui/taskMetadataDisplay.ts'],
  formatDurationMinutes: ['src/ui/taskMetadataDisplay.ts'],
  TaskStatus: ['src/task-lists/taskNodeMembership.ts'],
  taskNodeSourceLine: [
    'src/ui/timedBlockKeyboardQueue.ts',
    'src/panels/calendar/timedBlockFocusRetention.ts',
    'src/views/timegrid/renderTimedBlocks.ts',
    'src/task-lists/taskNodeMembership.ts',
    'src/panels/center/TaskCardRenderer.ts',
  ],
  taskTreeNodes: ['src/panels/CenterPanel.ts'],
  taskSearchAddressKey: [
    'src/panels/CenterPanel.ts',
    'src/panels/task-list/TaskSearchRows.ts',
    'src/task-lists/taskSearchOrganization.ts',
  ],
  nodeAtSearchAddress: ['src/panels/task-list/TaskSearchRows.ts'],
  TaskDateRole: [
    'src/app/AppState.ts',
    'src/task-lists/taskOccurrencePresentation.ts',
    'src/views/calendarOccurrences.ts',
  ],
  taskHasFutureDate: ['src/task-lists/taskNodeMembership.ts'],
  taskTodayOccurrence: [
    'src/panels/CenterPanel.ts',
    'src/task-lists/taskNodeMembership.ts',
    'src/task-lists/todayTaskCategory.ts',
  ],
  TaskOccurrenceCompletion: [
    'src/ui/StatusMarker.ts',
    'src/panels/center/TaskCardRenderer.ts',
    'src/panels/CenterPanel.ts',
    'src/task-lists/taskOccurrencePresentation.ts',
    'src/panels/center/taskNodeBatch.ts',
    'src/panels/center/TaskCommands.ts',
    'src/panels/center/TaskMenus.ts',
  ],
  rootTaskNodeSnapshot: [
    'src/panels/CenterPanel.ts',
    'src/panels/center/TaskCommands.ts',
    'src/panels/center/TaskCardRenderer.ts',
  ],
  TaskOccurrenceResult: ['src/ui/recurrence/RecurrenceEditor.ts'],
  TaskPatch: ['src/panels/RightPanel.ts', 'src/panels/right/InspectorPlanningSurfaces.ts'],
  TaskPriority: [
    'src/statistics/types.ts',
    'src/panels/CenterPanel.ts',
    'src/panels/center/TaskMenus.ts',
    'src/panels/RightPanel.ts',
    'src/panels/right/InspectorPlanningSurfaces.ts',
  ],
  TaskQueryApi: ['src/main.ts', 'src/panels/right/InspectorPlanningSurfaces.ts'],
  TaskStatisticsSource: [
    'src/main.ts',
    'src/views/PanelView.ts',
    'src/panels/CenterPanel.ts',
    'src/panels/statistics/StatisticsMode.ts',
    'src/panels/statistics/StatisticsEvidence.ts',
  ],
  TaskStatisticsSnapshot: [
    'src/statistics/types.ts',
    'src/statistics/statisticsDataset.ts',
    'src/panels/statistics/StatisticsMode.ts',
  ],
  TaskDependencyEdit: ['src/integrations/taskDependencies.ts'],
  TaskDependencyEditResult: ['src/integrations/taskDependencies.ts'],
  TaskDependencyQueryApi: [
    'src/integrations/taskDependencies.ts',
    'src/main.ts',
    'src/panels/right/InspectorDependencies.ts',
    'src/ui/TaskDependencySearchProvider.ts',
  ],
  TaskDependencySummary: ['src/ui/taskDependencyPresentation.ts'],
  TaskDependencyEligibility: ['src/ui/dependencySearch.ts'],
  TaskDependencyProjection: ['src/panels/right/InspectorDependencies.ts'],
  TaskDependencyRelation: ['src/panels/right/InspectorDependencies.ts'],
  TaskNodeSnapshot: ['src/ui/dependencySearch.ts'],
  TaskRef: [
    'src/projects/ProjectManager.ts',
    'src/panels/RightPanel.ts',
    'src/panels/right/InspectorPlanningSurfaces.ts',
  ],
  TaskResolution: ['src/views/PanelView.ts'],
  TaskSnapshot: [
    'src/statistics/types.ts',
    'src/statistics/statisticsDataset.ts',
    'src/panels/CenterPanel.ts',
    'src/panels/RightPanel.ts',
    'src/panels/right/InspectorPlanningSurfaces.ts',
    'src/panels/right/inspectorTypes.ts',
  ],
  TaskStatusType: ['src/settings/sections/TaskStatusSettings.ts'],
  TaskTextTarget: ['src/panels/RightPanel.ts', 'src/panels/right/InspectorSections.ts'],
  TimeEntryRef: ['src/statistics/types.ts', 'src/ui/timeTracking/trackingActions.ts'],
  TimeEntryRemovalRecovery: ['src/ui/timeTracking/trackingActions.ts'],
  TimeEntrySnapshot: ['src/views/calendarOccurrences.ts'],
  TimeTrackingQueryApi: ['src/main.ts'],
  TrackedDay: [
    'src/ui/timeTracking/RailTrackingWidget.ts',
    'src/ui/timeTracking/TrackedTasksPopover.ts',
  ],
  TrackedDayRow: ['src/ui/timeTracking/TrackedTasksPopover.ts'],
  TrackedEntry: [
    'src/ui/timeTracking/TrackingTicker.ts',
    'src/ui/timeTracking/RailTrackingWidget.ts',
  ],
  TrackedTotal: ['src/ui/timeTracking/TimeBadge.ts', 'src/panels/center/TaskCardRenderer.ts'],
  daysBetweenLocalDates: [
    'src/panels/calendar/calendarCommands.ts',
    'src/views/timegrid/dragGeometry.ts',
  ],
  clampDurationToDay: ['src/views/timegrid/timedInteractions.ts'],
  cloneTaskSnapshot: ['src/app/AppState.ts', 'src/panels/RightPanel.ts'],
  durationMinutes: ['src/panels/calendar/calendarCommands.ts', 'src/panels/RightPanel.ts'],
  entryDurationMs: ['src/ui/timeTracking/TimeEntriesPopover.ts'],
  expandRecurrenceReferences: ['src/views/calendarOccurrences.ts'],
  formatCommentTimeLabel: ['src/panels/right/InspectorSections.ts'],
  formatTrackedDuration: ['src/projects/projectTableModel.ts'],
  formatTrackedDurationWithSeconds: ['src/ui/timeTracking/TimeEntriesPopover.ts'],
  groupTrackedDays: ['src/ui/timeTracking/RailTrackingWidget.ts'],
  localDate: [
    'src/integrations/validation.ts',
    'src/ui/taskCapture/CaptureMetadataRow.ts',
    'src/statistics/statisticsCalendar.ts',
    'src/statistics/statisticsDataset.ts',
    'src/main.ts',
    'src/panels/right/InspectorPlanningSurfaces.ts',
  ],
  localDayStartMs: [
    'src/statistics/statisticsCalendar.ts',
    'src/views/PanelView.ts',
    'src/ui/timeTracking/formatTracked.ts',
    'src/ui/timeTracking/RailTrackingWidget.ts',
    'src/ui/timeTracking/TrackedTasksPopover.ts',
  ],
  localTime: [
    'src/panels/calendar/calendarCommands.ts',
    'src/panels/calendar/calendarCapturePlacement.ts',
    'src/panels/RightPanel.ts',
  ],
  parseRecurrenceRule: ['src/ui/recurrence/RecurrenceEditor.ts', 'src/views/PanelView.ts'],
  recentTrackingWindow: ['src/ui/timeTracking/RailTrackingWidget.ts'],
  resumeTarget: ['src/ui/timeTracking/RailTrackingWidget.ts'],
  sameTaskTreeExceptDependencies: ['src/ui/taskSelection.ts'],
  sameTaskTreeExceptTimeEntries: ['src/ui/taskSelection.ts'],
  dependencySubtaskChild: ['src/ui/ownedTaskSelection.ts'],
  sameTaskTreeWithOwnedChanges: ['src/ui/ownedTaskSelection.ts'],
  openTimersExtraMs: ['src/ui/timeTracking/RailTrackingWidget.ts'],
  taskCommandRootRef: ['src/views/PanelView.ts'],
  taskNodeAddress: [
    'src/ui/timeTracking/TimeBadge.ts',
    'src/ui/timeTracking/TimeEntriesPopover.ts',
    'src/panels/CenterPanel.ts',
    'src/views/PanelView.ts',
  ],
  sameTaskNodeRef: [
    'src/panels/RightPanel.ts',
    'src/panels/right/InspectorPlanningSurfaces.ts',
    'src/panels/right/InspectorDependencies.ts',
  ],
  shiftLocalDate: ['src/ui/timedBlockKeyboardQueue.ts'],
  shiftLocalDayStartMs: [
    'src/statistics/statisticsCalendar.ts',
    'src/views/PanelView.ts',
    'src/ui/timeTracking/formatTracked.ts',
    'src/ui/timeTracking/RailTrackingWidget.ts',
  ],
  ownTimerRunning: [
    'src/ui/taskContextMenu.ts',
    'src/panels/right/InspectorPlanningSurfaces.ts',
    'src/ui/timeTracking/TimeBadge.ts',
  ],
  subtreeRunning: ['src/views/timegrid/renderTaskMeta.ts'],
  subtreeTotal: ['src/ui/timeTracking/TimeBadge.ts', 'src/panels/center/TaskCardRenderer.ts'],
  taskReconciliationKey: ['src/ui/taskPresentationIdentity.ts'],
  timeEntryRef: ['src/ui/timeTracking/TimeEntriesPopover.ts'],
  totalMs: ['src/ui/timeTracking/TimeBadge.ts', 'src/panels/center/TaskCardRenderer.ts'],
};

const PUBLIC_INTERFACE_MEMBER_CONSUMERS: Record<string, string | readonly string[]> = {
  'TaskApplicationApi.execute': [
    'src/panels/CenterPanel.ts',
    'src/panels/calendar/calendarCommands.ts',
  ],
  'TaskApplicationApi.editDependencies': 'src/views/PanelView.ts',
  'TaskApplicationApi.planArchive': 'src/panels/center/TaskCommands.ts',
  'TaskApplicationApi.queries': 'src/ui/TaskMoveRecoveryModal.ts',
  'TaskQueryApi.forCalendarProjection': 'src/panels/calendar/calendarContent.ts',
  'TaskQueryApi.list': ['src/panels/CenterPanel.ts', 'src/panels/calendar/calendarCommands.ts'],
  'TaskQueryApi.observedTags': [
    'src/panels/CenterPanel.ts',
    'src/panels/center/TaskSearch.ts',
    'src/panels/right/InspectorPlanningSurfaces.ts',
  ],
  'TaskQueryApi.resolve': 'src/views/PanelView.ts',
  'TaskQueryApi.subscribe': 'src/projects/ProjectStore.ts',
  'TaskQueryApi.subscribeReconciled': 'src/projects/ProjectStore.ts',
  'TaskSearchApi.prepare': ['src/views/PanelView.ts', 'src/panels/center/TaskSearch.ts'],
  'TaskSearchApi.open': [
    'src/panels/center/TaskSearch.ts',
    'src/ui/TaskDependencySearchProvider.ts',
  ],
  'TaskSearchApi.read': [
    'src/panels/center/TaskSearch.ts',
    'src/ui/TaskDependencySearchProvider.ts',
  ],
  'TaskSearchApi.release': [
    'src/panels/center/TaskSearch.ts',
    'src/ui/TaskDependencySearchProvider.ts',
  ],
  'TaskSearchApi.resolveHits': [
    'src/ui/TaskDependencySearchProvider.ts',
    'src/panels/task-list/TaskSearchRows.ts',
    'src/panels/center/TaskSearch.ts',
  ],
  'TaskSearchApi.subscribe': [
    'src/panels/center/TaskSearch.ts',
    'src/ui/TaskDependencySearchProvider.ts',
    'src/ui/dependencySearch.ts',
  ],
  'TaskReadProjectionApi.matchesSearchAddress': 'src/panels/CenterPanel.ts',
  'TaskReadProjectionApi.organization': 'src/panels/center/TaskSearch.ts',
  'TaskReadProjectionApi.resolveSearchHits': 'src/tasks/infrastructure/search/TaskSearchService.ts',
  'TaskDependencyQueryApi.searchEligibility': 'src/ui/TaskDependencySearchProvider.ts',
  'TaskDependencyQueryApi.prepareDependencies': 'src/panels/CenterPanel.ts',
  'TaskDependencyQueryApi.listNodes': ['src/panels/left/TagNavigation.ts'],
  'TaskDependencyQueryApi.dependencies': [
    'src/panels/RightPanel.ts',
    'src/panels/right/InspectorDependencies.ts',
  ],
  'TaskDependencyQueryApi.dependencyLinks': 'src/panels/task-collection/canvasProjection.ts',
  'TaskDependencyQueryApi.dependencySummary': 'src/panels/CenterPanel.ts',
  'TaskDependencyQueryApi.dependencyEligibility': 'src/panels/right/InspectorDependencies.ts',
};

function source(path: string): string {
  const content = ts.sys.readFile(ts.sys.resolvePath(`${ROOT}/${path}`));
  if (content === undefined) throw new Error(`Unable to read ${path}`);
  return content;
}

function sourceFiles(directory = SRC_ROOT): string[] {
  return ts.sys.readDirectory(directory, ['.ts'], undefined, ['**/*.ts']);
}

function typeScriptFiles(directory: string): string[] {
  return sourceFiles(directory);
}

function retiredNamespaceSites(): string[] {
  const retiredPrefix = ['t', 'c', '-'].join('');
  const files = [
    ...typeScriptFiles(SRC_ROOT),
    ...typeScriptFiles(ts.sys.resolvePath(`${ROOT}/test`)),
    ts.sys.resolvePath(`${ROOT}/styles.css`),
  ];
  return files.flatMap((absolute) => {
    const path = repoPath(absolute);
    const matches = [...source(path).matchAll(new RegExp(retiredPrefix, 'gu'))];
    return matches.map(() => path);
  });
}

function calendarModules(): string[] {
  return [
    ...CALENDAR_HOST_MODULES,
    ...sourceFiles(ts.sys.resolvePath(`${SRC_ROOT}/panels/calendar`)).map(repoPath),
    ...sourceFiles(ts.sys.resolvePath(`${SRC_ROOT}/panels/center`)).map(repoPath),
    ...sourceFiles(ts.sys.resolvePath(`${SRC_ROOT}/panels/left`)).map(repoPath),
    ...sourceFiles(ts.sys.resolvePath(`${SRC_ROOT}/panels/right`)).map(repoPath),
    ...sourceFiles(ts.sys.resolvePath(`${SRC_ROOT}/views`)).map(repoPath),
  ];
}

function repoPath(path: string): string {
  const normalizedRoot = ROOT.replace(/\\/gu, '/');
  const normalizedPath = path.replace(/\\/gu, '/');
  const prefix = `${normalizedRoot}/`;
  return normalizedPath.startsWith(prefix) ? normalizedPath.slice(prefix.length) : normalizedPath;
}

const parsedSources = new Map<string, { readonly text: string; readonly file: ts.SourceFile }>();

/**
 * One syntax tree per repository file and text: several rows walk every source file, and a tree is
 * a pure function of its text that the walks only read.
 */
function syntax(path: string): ts.SourceFile {
  const text = source(path);
  const parsed = parsedSources.get(path);
  if (parsed?.text === text) return parsed.file;
  const file = syntaxFromText(path, text);
  parsedSources.set(path, { text, file });
  return file;
}

function syntaxFromText(path: string, text: string): ts.SourceFile {
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function moduleStem(path: string): string {
  return path.replace(/\.[cm]?[jt]sx?$/u, '').replace(/\/index$/u, '');
}

function resolvedImport(path: string, specifier: string): string | undefined {
  if (!specifier.startsWith('.')) return undefined;
  const absolute = ts.sys.resolvePath(`${ROOT}/${path}`);
  const separator = absolute.lastIndexOf('/');
  const directory = separator < 0 ? ROOT : absolute.slice(0, separator);
  return moduleStem(repoPath(ts.sys.resolvePath(`${directory}/${specifier}`)));
}

interface ImportRecord {
  readonly specifier: string;
  readonly names: readonly string[];
}

function imports(path: string): ImportRecord[] {
  return importsFromSyntax(syntax(path));
}

function importBindingNames(clause: ts.ImportClause | undefined): string[] {
  const names: string[] = [];
  if (clause?.name != null) names.push(clause.name.text);
  if (clause?.namedBindings != null && ts.isNamedImports(clause.namedBindings)) {
    names.push(...clause.namedBindings.elements.map((item) => item.name.text));
  }
  if (clause?.namedBindings != null && ts.isNamespaceImport(clause.namedBindings)) names.push('*');
  return names;
}

function importDeclarationRecord(node: ts.Node): ImportRecord | undefined {
  if (!ts.isImportDeclaration(node) || !ts.isStringLiteralLike(node.moduleSpecifier)) {
    return undefined;
  }
  return { specifier: node.moduleSpecifier.text, names: importBindingNames(node.importClause) };
}

function exportDeclarationRecord(node: ts.Node): ImportRecord | undefined {
  if (
    ts.isExportDeclaration(node) &&
    node.moduleSpecifier != null &&
    ts.isStringLiteralLike(node.moduleSpecifier)
  ) {
    return { specifier: node.moduleSpecifier.text, names: [] };
  }
  return undefined;
}

function typedImportRecord(node: ts.Node): ImportRecord | undefined {
  if (
    ts.isImportEqualsDeclaration(node) &&
    ts.isExternalModuleReference(node.moduleReference) &&
    ts.isStringLiteralLike(node.moduleReference.expression)
  ) {
    return { specifier: node.moduleReference.expression.text, names: [node.name.text] };
  }
  if (
    ts.isImportTypeNode(node) &&
    ts.isLiteralTypeNode(node.argument) &&
    ts.isStringLiteralLike(node.argument.literal)
  ) {
    return {
      specifier: node.argument.literal.text,
      names: node.qualifier != null ? [node.qualifier.getText()] : ['*'],
    };
  }
  return undefined;
}

function dynamicImportRecord(node: ts.Node): ImportRecord | undefined {
  if (!ts.isCallExpression(node)) return undefined;
  const firstArgument = node.arguments[0];
  if (firstArgument === undefined || !ts.isStringLiteralLike(firstArgument)) return undefined;
  const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
  const isRequire =
    node.arguments.length === 1 &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'require';
  return isDynamicImport || isRequire ? { specifier: firstArgument.text, names: ['*'] } : undefined;
}

function importRecord(node: ts.Node): ImportRecord | undefined {
  return (
    importDeclarationRecord(node) ??
    exportDeclarationRecord(node) ??
    typedImportRecord(node) ??
    dynamicImportRecord(node)
  );
}

function importsFromSyntax(module: ts.SourceFile): ImportRecord[] {
  const result: ImportRecord[] = [];
  const visit = (node: ts.Node): void => {
    const record = importRecord(node);
    if (record !== undefined) result.push(record);
    ts.forEachChild(node, visit);
  };
  visit(module);
  return result;
}

const CHRONO_INPUT_ADAPTER = 'src/tasks/infrastructure/input/languageRegistry.ts';
const chronoImports = chronoLocales.map((id) => `chrono-node/${id}`);
function chronoImportViolationsFor(path: string, records: readonly ImportRecord[]): string[] {
  return records
    .filter(
      ({ specifier }) =>
        (specifier === 'chrono-node' || specifier.startsWith('chrono-node/')) &&
        !(path === CHRONO_INPUT_ADAPTER && chronoImports.includes(specifier)),
    )
    .map(({ specifier }) => `${path} -> ${specifier}`);
}
function rruleImportViolationsFor(path: string, records: readonly ImportRecord[]): string[] {
  return records
    .filter(({ specifier }) => {
      const isRrulePackage = specifier === 'rrule' || specifier.startsWith('rrule/');
      const isExactAllowedPair = path === RECURRENCE_ENGINE && specifier === 'rrule';
      return isRrulePackage && !isExactAllowedPair;
    })
    .map(({ specifier }) => `${path} -> ${specifier}`);
}

function infrastructureNoticeImportViolationsFor(
  path: string,
  records: readonly ImportRecord[],
): string[] {
  if (!path.startsWith('src/tasks/infrastructure/')) return [];
  return records
    .filter(
      ({ specifier, names }) =>
        specifier === 'obsidian' && (names.includes('Notice') || names.includes('*')),
    )
    .map(({ names }) => `${path} -> obsidian:${names.join(',')}`);
}

function rruleImportViolations(): string[] {
  return sourceFiles(ts.sys.resolvePath(`${SRC_ROOT}/tasks/domain`)).flatMap((absolute) => {
    const path = repoPath(absolute);
    return rruleImportViolationsFor(path, imports(path));
  });
}

function infrastructureNoticeImportViolations(): string[] {
  return sourceFiles(ts.sys.resolvePath(`${SRC_ROOT}/tasks/infrastructure`)).flatMap((absolute) => {
    const path = repoPath(absolute);
    return infrastructureNoticeImportViolationsFor(path, imports(path));
  });
}

function constructedDateBoundarySite(path: string, node: ts.Node): string | undefined {
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
    const explicitRecurrenceDate = path === RECURRENCE_ENGINE && node.arguments?.length === 1;
    if (node.expression.text === 'Date' && !explicitRecurrenceDate) return `${path}:new Date`;
  }
  return undefined;
}

function calledDateBoundarySite(path: string, node: ts.Node): string | undefined {
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
    if (node.expression.text === 'Date') return `${path}:Date()`;
  }
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) {
    return undefined;
  }
  const receiver = node.expression.expression;
  return ts.isIdentifier(receiver) &&
    receiver.text === 'Date' &&
    node.expression.name.text === 'now'
    ? `${path}:Date.now`
    : undefined;
}

function globalBoundarySite(path: string, node: ts.Node): string | undefined {
  if (!ts.isIdentifier(node)) return undefined;
  return node.text === 'window' || node.text === 'document' ? `${path}:${node.text}` : undefined;
}

function ambientBoundarySitesFor(path: string, module: ts.SourceFile): string[] {
  const sites: string[] = [];
  const visit = (node: ts.Node): void => {
    const site =
      constructedDateBoundarySite(path, node) ??
      calledDateBoundarySite(path, node) ??
      globalBoundarySite(path, node);
    if (site !== undefined) sites.push(site);
    ts.forEachChild(node, visit);
  };
  visit(module);
  return sites;
}

function ambientBoundarySites(): string[] {
  return ['tasks/domain', 'tasks/application'].flatMap((layer) =>
    sourceFiles(ts.sys.resolvePath(`${SRC_ROOT}/${layer}`)).flatMap((absolute) => {
      const path = repoPath(absolute);
      return ambientBoundarySitesFor(path, syntax(path));
    }),
  );
}

function memberName(node: ts.Node): string | undefined {
  if (ts.isConstructorDeclaration(node)) return 'constructor';
  if (ts.isMethodDeclaration(node)) return node.name.getText();
  if (ts.isFunctionDeclaration(node)) return node.name?.text;
  return undefined;
}

function ownerName(node: ts.Node): string {
  let current = node.parent;
  while (!ts.isSourceFile(current)) {
    const member = memberName(current);
    if (member !== undefined) {
      const parent = current.parent;
      const className = ts.isClassDeclaration(parent) ? parent.name?.text : undefined;
      return className !== undefined ? `${className}.${member}` : member;
    }
    current = current.parent;
  }
  return '<module>';
}

function unwrapCallTarget(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isPartiallyEmittedExpression(current) ||
    ts.isAwaitExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function callOperation(target: ts.Expression): string | undefined {
  if (ts.isPropertyAccessExpression(target)) return target.name.text;
  if (ts.isElementAccessExpression(target) && ts.isStringLiteralLike(target.argumentExpression)) {
    return target.argumentExpression.text;
  }
  return undefined;
}

function directVaultReceiver(target: ts.Expression): boolean {
  if (!ts.isPropertyAccessExpression(target) && !ts.isElementAccessExpression(target)) return false;
  const receiver = target.expression;
  return (
    (ts.isPropertyAccessExpression(receiver) && receiver.name.text === 'vault') ||
    (ts.isIdentifier(receiver) && receiver.text === 'vault')
  );
}

function writerSiteBase(path: string, node: ts.CallExpression): string | undefined {
  const target = unwrapCallTarget(node.expression);
  const operation = callOperation(target);
  const isWriter =
    operation === 'process' || (operation === 'create' && directVaultReceiver(target));
  if (!isWriter) return undefined;
  const label = operation === 'process' ? 'process' : 'vault.create';
  return `${path}#${ownerName(node)}#${label}`;
}

function writerSitesFor(path: string, module: ts.SourceFile): string[] {
  const sites: string[] = [];
  const occurrenceByOwner = new Map<string, number>();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const base = writerSiteBase(path, node);
      if (base !== undefined) {
        const ordinal = (occurrenceByOwner.get(base) ?? 0) + 1;
        occurrenceByOwner.set(base, ordinal);
        sites.push(`${base}#${ordinal}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(module);
  return sites;
}

function writerSites(): string[] {
  const sites = sourceFiles().flatMap((absolute) => {
    const path = repoPath(absolute);
    return writerSitesFor(path, syntax(path));
  });
  return sites.sort((left, right) => left.localeCompare(right));
}

function calendarWriteSite(
  path: string,
  module: ts.SourceFile,
  node: ts.CallExpression,
): string | undefined {
  const target = unwrapCallTarget(node.expression);
  if (!ts.isPropertyAccessExpression(target) && !ts.isElementAccessExpression(target)) {
    return undefined;
  }
  const operation = callOperation(target);
  if (operation === undefined) return undefined;
  const receiver = target.expression.getText(module);
  const isVaultWrite =
    /(?:^|\.)vault(?:\.|$)/u.test(receiver) &&
    ['process', 'modify', 'create', 'delete', 'rename', 'write', 'append'].includes(operation);
  const isRepositoryWrite =
    /(?:^|\.)repository(?:\.|$)/u.test(receiver) &&
    ['edit', 'create', 'move', 'completeRecurrence'].includes(operation);
  return isVaultWrite || isRepositoryWrite ? `${path}:${receiver}.${operation}` : undefined;
}

function calendarWriteSitesFor(path: string, module: ts.SourceFile): string[] {
  const sites: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const site = calendarWriteSite(path, module, node);
      if (site !== undefined) sites.push(site);
    }
    ts.forEachChild(node, visit);
  };
  visit(module);
  return sites;
}

function callName(target: ts.Expression): string | undefined {
  if (ts.isIdentifier(target)) return target.text;
  return ts.isPropertyAccessExpression(target) ? target.name.text : undefined;
}

function unsafeForecastSnapshotCastsFor(path: string, module: ts.SourceFile): string[] {
  const sites: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
      const target = node.type.getText(module).replace(/\s+/gu, '');
      const expression = node.expression.getText(module);
      if (
        /^(?:readonly)?TaskSnapshot(?:\[\]|Array<TaskSnapshot>)?$/u.test(target) &&
        /forecast|occurrence|projection/iu.test(expression)
      ) {
        sites.push(`${path}:${expression} as ${target}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(module);
  return sites;
}

function namedType(node: ts.TypeNode | undefined, name: string): boolean {
  return node !== undefined && ts.isTypeReferenceNode(node) && node.typeName.getText() === name;
}

function interfaceProperty(
  module: ts.SourceFile,
  name: string,
  property: string,
): ts.PropertySignature | undefined {
  const contract = module.statements.find(
    (node): node is ts.InterfaceDeclaration =>
      ts.isInterfaceDeclaration(node) && node.name.text === name,
  );
  return contract?.members.find(
    (member): member is ts.PropertySignature =>
      ts.isPropertySignature(member) && member.name.getText(module) === property,
  );
}

function enclosingClass(node: ts.Node): ts.ClassDeclaration | undefined {
  if (ts.isClassDeclaration(node)) return node;
  return ts.isSourceFile(node) ? undefined : enclosingClass(node.parent);
}

function hasPlanningConstructorBinding(owner: ts.ClassDeclaration, module: ts.SourceFile): boolean {
  const constructor = owner.members.find(ts.isConstructorDeclaration);
  const parameter = constructor?.parameters[0];
  if (parameter === undefined || !namedType(parameter.type, 'InspectorPlanningSurfacesOptions'))
    return false;
  return (
    constructor?.body?.statements.some((statement) => {
      if (!ts.isExpressionStatement(statement) || !ts.isBinaryExpression(statement.expression))
        return false;
      const assignment = statement.expression;
      return (
        assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        assignment.left.getText(module) === 'this.#commands' &&
        assignment.right.getText(module) === `${parameter.name.getText(module)}.commands`
      );
    }) === true
  );
}

function hasDeclaredPlanningCommands(owner: ts.ClassDeclaration, module: ts.SourceFile): boolean {
  const commands = owner.members.find(
    (member): member is ts.PropertyDeclaration =>
      ts.isPropertyDeclaration(member) && member.name.getText(module) === '#commands',
  );
  if (!namedType(commands?.type, 'InspectorPlanningCommands')) return false;
  if (
    commands?.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ReadonlyKeyword) !==
    true
  )
    return false;
  return true;
}

function declaredPlanningCommandsOwner(module: ts.SourceFile): ts.ClassDeclaration | undefined {
  const owner = module.statements.find(
    (node): node is ts.ClassDeclaration =>
      ts.isClassDeclaration(node) && node.name?.text === 'InspectorPlanningSurfaces',
  );
  if (owner === undefined) return undefined;
  if (!hasDeclaredPlanningCommands(owner, module)) return undefined;
  const submit = interfaceProperty(module, 'InspectorPlanningCommands', 'executePlanningPatch');
  if (submit?.type === undefined || !ts.isFunctionTypeNode(submit.type)) return undefined;
  const optionsPort = interfaceProperty(module, 'InspectorPlanningSurfacesOptions', 'commands');
  if (!namedType(optionsPort?.type, 'InspectorPlanningCommands')) return undefined;
  return hasPlanningConstructorBinding(owner, module) ? owner : undefined;
}

function recurrenceSubmitRoutesFor(path: string, module: ts.SourceFile): string[] {
  const routes: string[] = [];
  const planningOwner =
    path === 'src/panels/right/InspectorPlanningSurfaces.ts'
      ? declaredPlanningCommandsOwner(module)
      : undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const target = unwrapCallTarget(node.expression);
      const name = callName(target);
      if (name === 'mountRecurrenceEditor' || name === 'mountAnchoredRecurrenceEditor') {
        const options = node.arguments[0];
        if (options == null || !ts.isObjectLiteralExpression(options)) return;
        const submit = options.properties.find(
          (property): property is ts.PropertyAssignment =>
            ts.isPropertyAssignment(property) && property.name.getText(module) === 'onSubmit',
        );
        if (submit == null) {
          routes.push(`${path}:missing-onSubmit`);
          return;
        }
        let route = 'missing-application-route';
        const inspect = (candidate: ts.Node): void => {
          if (!ts.isCallExpression(candidate)) {
            ts.forEachChild(candidate, inspect);
            return;
          }
          const callTarget = unwrapCallTarget(candidate.expression);
          if (ts.isPropertyAccessExpression(callTarget)) {
            if (
              callTarget.name.text === 'execute' &&
              /(?:^|\.)tasks_abyssPrivate!?$/u.test(callTarget.expression.getText(module))
            ) {
              route = 'TaskApplicationApi.execute';
            } else if (
              planningOwner !== undefined &&
              callTarget.name.text === 'executePlanningPatch' &&
              callTarget.expression.getText(module) === 'this.#commands'
            ) {
              if (enclosingClass(candidate) === planningOwner)
                route = 'commands.executePlanningPatch';
            } else if (callTarget.name.text === 'executePlanningPatch_abyssPrivate') {
              route = 'executePlanningPatch';
            }
          }
          ts.forEachChild(candidate, inspect);
        };
        inspect(submit.initializer);
        routes.push(`${path}:${route}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(module);
  return routes;
}

function memberApplicationExecuteCount(module: ts.SourceFile, member: string): number {
  let count = 0;
  const visit = (node: ts.Node): void => {
    if (
      ts.isMethodDeclaration(node) &&
      node.name.getText(module) === member &&
      node.body !== undefined
    ) {
      const inspect = (candidate: ts.Node): void => {
        if (ts.isCallExpression(candidate)) {
          const target = unwrapCallTarget(candidate.expression);
          if (
            ts.isPropertyAccessExpression(target) &&
            target.name.text === 'execute' &&
            /(?:^|\.)tasks_abyssPrivate!?$/u.test(target.expression.getText(module))
          ) {
            count++;
          }
        }
        ts.forEachChild(candidate, inspect);
      };
      inspect(node.body);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(module);
  return count;
}

function barrelExports(): string[] {
  const names: string[] = [];
  for (const statement of syntax('src/tasks/index.ts').statements) {
    if (
      !ts.isExportDeclaration(statement) ||
      statement.exportClause == null ||
      !ts.isNamedExports(statement.exportClause)
    )
      continue;
    names.push(...statement.exportClause.elements.map((item) => item.name.text));
  }
  return names.sort((left, right) => left.localeCompare(right));
}

function publicTaskImports(path: string): ReadonlySet<string> {
  const names = imports(path)
    .filter((record) => resolvedImport(path, record.specifier) === TASK_PUBLIC_ENTRY)
    .flatMap((record) => record.names);
  return new Set(names);
}

function publicInterfaceMembers(): string[] {
  const result: string[] = [];
  const files = [
    'src/tasks/application/TaskApplicationApi.ts',
    'src/tasks/application/TaskSearchApi.ts',
  ];
  const names = new Set([
    'TaskApplicationApi',
    'TaskQueryApi',
    'TaskDependencyQueryApi',
    'TaskSearchApi',
    'TaskReadProjectionApi',
  ]);
  for (const file of files)
    for (const statement of syntax(file).statements) {
      if (!ts.isInterfaceDeclaration(statement) || !names.has(statement.name.text)) continue;
      for (const member of statement.members)
        if (member.name != null && ts.isIdentifier(member.name))
          result.push(`${statement.name.text}.${member.name.text}`);
    }
  return result.sort((left, right) => left.localeCompare(right));
}

function propertyAccesses(path: string): ReadonlySet<string> {
  return propertyAccessesIn(syntax(path));
}

function propertyAccessesIn(module: ts.SourceFile): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node)) names.add(node.name.text);
    ts.forEachChild(node, visit);
  };
  visit(module);
  return names;
}

function compactEligibilityConsumerViolations(path: string, module: ts.SourceFile): string[] {
  const consumers = PUBLIC_INTERFACE_MEMBER_CONSUMERS['TaskDependencyQueryApi.searchEligibility'];
  return propertyAccessesIn(module).has('searchEligibility') && consumers !== path
    ? [`${path}:searchEligibility`]
    : [];
}

function searchConstructionSites(path: string, module: ts.SourceFile): string[] {
  const sites: string[] = [];
  function visit(node: ts.Node): void {
    if (ts.isNewExpression(node) && node.expression.getText(module) === 'TaskSearchService')
      sites.push(path);
    ts.forEachChild(node, visit);
  }
  visit(module);
  return sites;
}

function captureReadImportViolations(path: string, records: readonly ImportRecord[]): string[] {
  if (
    !/^src\/(?:code-block|panels|ui|views)\//u.test(path) &&
    path !== 'src/settings/SettingsTab.ts'
  )
    return [];
  return records.flatMap((record) => {
    const target = resolvedImport(path, record.specifier);
    return target?.startsWith('src/tasks/') === true && target !== 'src/tasks/index'
      ? [`${path} -> ${target}`]
      : [];
  });
}

describe('task architecture boundaries', () => {
  it(
    'keeps capture read consumers on the public task capability',
    () => {
      const path = 'src/ui/taskCapture/probe.ts';
      const records = (source: string) => importsFromSyntax(syntaxFromText(path, source));
      expect(
        captureReadImportViolations(
          path,
          records("import type { TaskCreateSession } from '../../tasks';"),
        ),
      ).toEqual([]);
      expect(
        captureReadImportViolations(
          path,
          records(
            "import { MarkdownTaskCreatePreview } from '../../tasks/infrastructure/markdown/MarkdownTaskCreatePreview';",
          ),
        ),
      ).toEqual([`${path} -> src/tasks/infrastructure/markdown/MarkdownTaskCreatePreview`]);
      expect(
        captureReadImportViolations(
          path,
          records(
            "import { TaskMarkdownCodec } from '../../tasks/infrastructure/markdown/TaskMarkdownCodec';",
          ),
        ),
      ).toEqual([`${path} -> src/tasks/infrastructure/markdown/TaskMarkdownCodec`]);
      expect(
        captureReadImportViolations(
          'src/main.ts',
          importsFromSyntax(
            syntaxFromText(
              'src/main.ts',
              "import { MarkdownTaskCreatePreview } from './tasks/infrastructure/markdown/MarkdownTaskCreatePreview';",
            ),
          ),
        ),
      ).toEqual([]);
      expect(
        sourceFiles().flatMap((absolute) => {
          const sourcePath = repoPath(absolute);
          return captureReadImportViolations(sourcePath, imports(sourcePath));
        }),
      ).toEqual([]);
    },
    SOURCE_WALK_TIMEOUT_MS,
  );

  it(
    'owns the shared search service only in the composition root',
    () => {
      const sites = sourceFiles().flatMap((absolute) => {
        const path = repoPath(absolute);
        return searchConstructionSites(path, syntax(path));
      });
      expect(sites).toEqual(['src/main.ts']);
      expect(
        searchConstructionSites(
          'src/panels/probe.ts',
          syntaxFromText('src/panels/probe.ts', 'new TaskSearchService(options)'),
        ),
      ).toEqual(['src/panels/probe.ts']);
      expect(
        searchConstructionSites(
          'src/panels/probe.ts',
          syntaxFromText('src/panels/probe.ts', 'search.open(request, signal)'),
        ),
      ).toEqual([]);
    },
    SOURCE_WALK_TIMEOUT_MS,
  );

  it(
    'keeps task domain and application free of ambient time and DOM access',
    () => {
      expect(ambientBoundarySites()).toEqual([]);
    },
    SOURCE_WALK_TIMEOUT_MS,
  );

  it(
    'confines Chrono acquisition to the exact locale adapter',
    () => {
      expect(
        sourceFiles(SRC_ROOT).flatMap((absolute) => {
          const path = repoPath(absolute);
          return chronoImportViolationsFor(path, imports(path));
        }),
      ).toEqual([]);
      expect(
        imports(CHRONO_INPUT_ADAPTER)
          .map(({ specifier }) => specifier)
          .filter((value) => value.startsWith('chrono-node/'))
          .sort((a, b) => a.localeCompare(b)),
      ).toEqual([...chronoImports].sort((a, b) => a.localeCompare(b)));
      for (const locale of chronoImports) {
        const records = importsFromSyntax(
          syntaxFromText(CHRONO_INPUT_ADAPTER, `import * as locale from '${locale}';`),
        );
        expect(chronoImportViolationsFor(CHRONO_INPUT_ADAPTER, records)).toEqual([]);
        expect(chronoImportViolationsFor('src/tasks/domain/taskInputState.ts', records)).toEqual([
          `src/tasks/domain/taskInputState.ts -> ${locale}`,
        ]);
      }
      for (const specifier of [
        'chrono-node',
        'chrono-node/unsupported',
        ...['chrono-node/ja', 'chrono-node/zh', 'chrono-node/zh/hant'].filter(
          (path) => !chronoImports.includes(path),
        ),
        'chrono-node/en/parsers',
      ]) {
        const records = importsFromSyntax(
          syntaxFromText(CHRONO_INPUT_ADAPTER, `import * as locale from '${specifier}';`),
        );
        expect(chronoImportViolationsFor(CHRONO_INPUT_ADAPTER, records)).toEqual([
          `${CHRONO_INPUT_ADAPTER} -> ${specifier}`,
        ]);
      }
    },
    SOURCE_WALK_TIMEOUT_MS,
  );

  it(
    'allows only the recurrence engine to import the deterministic rrule boundary',
    () => {
      expect(rruleImportViolations()).toEqual([]);
      const rruleImport = importsFromSyntax(
        syntaxFromText('src/tasks/domain/recurrence.ts', "import { RRule } from 'rrule';"),
      );
      expect(rruleImportViolationsFor('src/tasks/domain/recurrence.ts', rruleImport)).toEqual([]);
      expect(rruleImportViolationsFor('src/tasks/domain/validation.ts', rruleImport)).toEqual([
        'src/tasks/domain/validation.ts -> rrule',
      ]);

      const deepRruleImport = importsFromSyntax(
        syntaxFromText(
          'src/tasks/domain/recurrence.ts',
          "import { RRule } from 'rrule/dist/es5/rrule';",
        ),
      );
      expect(rruleImportViolationsFor('src/tasks/domain/recurrence.ts', deepRruleImport)).toEqual([
        'src/tasks/domain/recurrence.ts -> rrule/dist/es5/rrule',
      ]);
    },
    SOURCE_WALK_TIMEOUT_MS,
  );

  it(
    'keeps Obsidian Notice in presentation while allowing infrastructure types',
    () => {
      expect(infrastructureNoticeImportViolations()).toEqual([]);
      const namedNotice = importsFromSyntax(
        syntaxFromText('src/tasks/infrastructure/probe.ts', "import { Notice } from 'obsidian';"),
      );
      expect(
        infrastructureNoticeImportViolationsFor('src/tasks/infrastructure/probe.ts', namedNotice),
      ).toEqual(['src/tasks/infrastructure/probe.ts -> obsidian:Notice']);

      const namespace = importsFromSyntax(
        syntaxFromText(
          'src/tasks/infrastructure/probe.ts',
          "import * as Obsidian from 'obsidian';",
        ),
      );
      expect(
        infrastructureNoticeImportViolationsFor('src/tasks/infrastructure/probe.ts', namespace),
      ).toEqual(['src/tasks/infrastructure/probe.ts -> obsidian:*']);

      const namedType = importsFromSyntax(
        syntaxFromText(
          'src/tasks/infrastructure/probe.ts',
          "import type { TFile } from 'obsidian';",
        ),
      );
      expect(
        infrastructureNoticeImportViolationsFor('src/tasks/infrastructure/probe.ts', namedType),
      ).toEqual([]);
    },
    SOURCE_WALK_TIMEOUT_MS,
  );

  it('allows only explicit Date construction in the recurrence engine', () => {
    const safe = syntaxFromText(
      'src/tasks/domain/recurrence.ts',
      'new Date(Date.UTC(2026, 7, 1)); new Date(explicitValue);',
    );
    expect(ambientBoundarySitesFor('src/tasks/domain/recurrence.ts', safe)).toEqual([]);
    expect(ambientBoundarySitesFor('src/tasks/domain/validation.ts', safe)).toEqual([
      'src/tasks/domain/validation.ts:new Date',
      'src/tasks/domain/validation.ts:new Date',
    ]);

    const unsafe = syntaxFromText(
      'src/tasks/domain/recurrence.ts',
      'new Date(); new Date(2026, 7, 1); Date(); Date.now(); window.location; document.title;',
    );
    expect(ambientBoundarySitesFor('src/tasks/domain/recurrence.ts', unsafe)).toEqual([
      'src/tasks/domain/recurrence.ts:new Date',
      'src/tasks/domain/recurrence.ts:new Date',
      'src/tasks/domain/recurrence.ts:Date()',
      'src/tasks/domain/recurrence.ts:Date.now',
      'src/tasks/domain/recurrence.ts:window',
      'src/tasks/domain/recurrence.ts:document',
    ]);
  });

  it('enumerates aliased and computed process calls and every forbidden ambient global', () => {
    const module = syntaxFromText(
      'src/ui/probe.ts',
      'const writer = app.vault; writer.process(value); writer["process"](value);',
    );
    expect(writerSitesFor('src/ui/probe.ts', module)).toEqual([
      'src/ui/probe.ts#<module>#process#1',
      'src/ui/probe.ts#<module>#process#2',
    ]);

    expect(
      ambientBoundarySitesFor(
        'src/tasks/application/probe.ts',
        syntaxFromText(
          'src/tasks/application/probe.ts',
          'new Date(); Date(); Date.now(); window.location; document.title;',
        ),
      ),
    ).toEqual([
      'src/tasks/application/probe.ts:new Date',
      'src/tasks/application/probe.ts:Date()',
      'src/tasks/application/probe.ts:Date.now',
      'src/tasks/application/probe.ts:window',
      'src/tasks/application/probe.ts:document',
    ]);
  });

  it('unwraps safe TypeScript call-target wrappers before enumerating process calls', () => {
    const path = 'src/ui/probe.ts';
    const module = syntaxFromText(
      path,
      [
        'type Fn = (value: unknown) => void;',
        '(writer.process)(value);',
        'writer.process!(value);',
        '(writer.process as Fn)(value);',
        '(<Fn>writer.process)(value);',
        '(writer.process satisfies Fn)(value);',
        '(writer["process"])(value);',
        'writer["process"]!(value);',
        '(writer["process"] as Fn)(value);',
        '(<Fn>writer["process"])(value);',
        '(writer["process"] satisfies Fn)(value);',
        'writer?.process?.(value);',
      ].join('\n'),
    );

    expect(writerSitesFor(path, module)).toEqual(
      Array.from({ length: 11 }, (_, index) => `${path}#<module>#process#${index + 1}`),
    );
  });

  it('removes every temporary mutation bridge and bridge marker', () => {
    const existing = LEGACY_BRIDGE_FILES.filter((path) =>
      ts.sys.fileExists(ts.sys.resolvePath(`${ROOT}/${path}`)),
    );
    const markers = sourceFiles()
      .map(repoPath)
      .filter((path) => source(path).includes('TASK-ARCH-BRIDGE'));

    expect({ existing, markers }).toEqual({ existing: [], markers: [] });
  });

  it(
    'keeps every process or vault-create call on one exact, reasoned allowlist',
    () => {
      expect(writerSites()).toEqual(
        Object.keys(ALLOWED_WRITER_CALLS).sort((left, right) => left.localeCompare(right)),
      );
      expect(
        Object.values(ALLOWED_WRITER_CALLS).every(
          (entry) => entry.mutation.length > 0 && entry.reason.trim().length > 0,
        ),
      ).toBe(true);
    },
    SOURCE_WALK_TIMEOUT_MS,
  );

  it('keeps exactly one single-task transaction boundary', () => {
    expect(
      Object.entries(ALLOWED_WRITER_CALLS)
        .filter(([, entry]) => entry.mutation === 'single-task transaction')
        .map(([site]) => site),
    ).toEqual([
      'src/tasks/infrastructure/obsidian/ObsidianTaskRepository.ts#ObsidianTaskRepository.processFile_abyssPrivate#process#1',
    ]);
  });

  it(
    'keeps calendar modules free of repository and Vault writes',
    () => {
      const safe = syntaxFromText(
        'src/views/probe.ts',
        'tasks.execute(command); app.vault.cachedRead(file); taskSnapshotForCalendarOccurrence(occurrence);',
      );
      const unsafe = syntaxFromText(
        'src/views/probe.ts',
        'app.vault.process(file, update); app.vault.modify(file, text); repository.completeRecurrence(request);',
      );
      expect(calendarWriteSitesFor('src/views/probe.ts', safe)).toEqual([]);
      expect(calendarWriteSitesFor('src/views/probe.ts', unsafe)).toEqual([
        'src/views/probe.ts:app.vault.process',
        'src/views/probe.ts:app.vault.modify',
        'src/views/probe.ts:repository.completeRecurrence',
      ]);
      expect(
        calendarModules().flatMap((path) => calendarWriteSitesFor(path, syntax(path))),
      ).toEqual([]);
    },
    SOURCE_WALK_TIMEOUT_MS,
  );

  it(
    'forbids forecast-to-snapshot casts while allowing the calendar occurrence adapter',
    () => {
      const probe = syntaxFromText(
        'src/views/probe.ts',
        [
          'const safe: TaskSnapshot = taskSnapshotForCalendarOccurrence(occurrence);',
          'const first = forecast as TaskSnapshot;',
          'const second = projectedOccurrence as unknown as TaskSnapshot;',
          'const third = <TaskSnapshot[]>forecastProjection;',
        ].join('\n'),
      );
      expect(unsafeForecastSnapshotCastsFor('src/views/probe.ts', probe)).toEqual([
        'src/views/probe.ts:forecast as TaskSnapshot',
        'src/views/probe.ts:projectedOccurrence as unknown as TaskSnapshot',
        'src/views/probe.ts:forecastProjection as TaskSnapshot[]',
      ]);
      expect(
        calendarModules().flatMap((path) => unsafeForecastSnapshotCastsFor(path, syntax(path))),
      ).toEqual([]);
    },
    SOURCE_WALK_TIMEOUT_MS,
  );

  it('recognizes only the planning owner declared command port for recurrence submits', () => {
    const path = 'src/panels/right/InspectorPlanningSurfaces.ts';
    const text = source(path);
    const parse = (input: string) =>
      ts.createSourceFile(path, input, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    expect(recurrenceSubmitRoutesFor(path, parse(text))).toEqual([
      `${path}:commands.executePlanningPatch`,
    ]);
    expect(recurrenceSubmitRoutesFor(path, parse(text.replace('onSubmit:', 'onCancel:')))).toEqual([
      `${path}:missing-onSubmit`,
    ]);
    const unrelated = text.replace(
      'onSubmit: (patch) => this.#commands.executePlanningPatch(currentTask, patch)',
      'onSubmit: (patch) => unrelated.executePlanningPatch(currentTask, patch)',
    );
    expect(unrelated).not.toBe(text);
    expect(recurrenceSubmitRoutesFor(path, parse(unrelated))).toEqual([
      `${path}:missing-application-route`,
    ]);
    expect(
      recurrenceSubmitRoutesFor(
        path,
        parse(text.replace('#commands: InspectorPlanningCommands', '#commands: UnrelatedCommands')),
      ),
    ).toEqual([`${path}:missing-application-route`]);
  });

  it('routes every mounted recurrence editor write through TaskApplicationApi', () => {
    expect(
      RECURRENCE_EDITOR_WRITE_CONSUMERS.flatMap((path) =>
        recurrenceSubmitRoutesFor(path, syntax(path)),
      ),
    ).toEqual([
      'src/panels/CenterPanel.ts:TaskApplicationApi.execute',
      'src/panels/CenterPanel.ts:TaskApplicationApi.execute',
      'src/panels/right/InspectorPlanningSurfaces.ts:commands.executePlanningPatch',
    ]);
    expect(
      memberApplicationExecuteCount(
        syntax('src/panels/RightPanel.ts'),
        'executePlanningPatch_abyssPrivate',
      ),
    ).toBe(2);
  });

  it('keeps the public task barrel exact and backed by named production consumers', () => {
    expect(barrelExports()).toEqual(
      Object.keys(PUBLIC_TASK_EXPORT_CONSUMERS).sort((left, right) => left.localeCompare(right)),
    );
    const importsByConsumer = new Map(
      [...new Set(Object.values(PUBLIC_TASK_EXPORT_CONSUMERS).flat())].map((path) => [
        path,
        publicTaskImports(path),
      ]),
    );
    for (const [exportName, consumers] of Object.entries(PUBLIC_TASK_EXPORT_CONSUMERS)) {
      expect(
        consumers.some((path) => importsByConsumer.get(path)?.has(exportName) === true),
        `${exportName} must have a named production import from src/tasks/index.ts`,
      ).toBe(true);
    }
  });

  it(
    'confines compact eligibility consumption to the real dependency provider',
    () => {
      const provider = 'src/ui/TaskDependencySearchProvider.ts';
      const allowed = syntaxFromText(provider, 'queries.searchEligibility(request, signal)');
      expect(compactEligibilityConsumerViolations(provider, allowed)).toEqual([]);
      const unrelated = 'src/panels/probe.ts';
      expect(compactEligibilityConsumerViolations(unrelated, allowed)).toEqual([
        'src/panels/probe.ts:searchEligibility',
      ]);
      expect(
        compactEligibilityConsumerViolations(
          unrelated,
          syntaxFromText(unrelated, 'queries.dependencyEligibility(blocker, dependent)'),
        ),
      ).toEqual([]);
      expect(
        sourceFiles().flatMap((absolute) => {
          const path = repoPath(absolute);
          return compactEligibilityConsumerViolations(path, syntax(path));
        }),
      ).toEqual([]);
    },
    SOURCE_WALK_TIMEOUT_MS,
  );

  it('keeps every public application/query member exercised by a named production consumer', () => {
    expect(publicInterfaceMembers()).toEqual(
      Object.keys(PUBLIC_INTERFACE_MEMBER_CONSUMERS).sort((left, right) =>
        left.localeCompare(right),
      ),
    );
    for (const [member, consumers] of Object.entries(PUBLIC_INTERFACE_MEMBER_CONSUMERS)) {
      const name = member.slice(member.indexOf('.') + 1);
      for (const path of typeof consumers === 'string' ? [consumers] : consumers) {
        expect(propertyAccesses(path).has(name), `${path} must consume ${member}`).toBe(true);
      }
    }
  });

  it('rejects the retired tc UI namespace', () => {
    expect(retiredNamespaceSites()).toEqual([]);
  });
});
