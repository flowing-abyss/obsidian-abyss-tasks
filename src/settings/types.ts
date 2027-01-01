import type { InterfaceLanguage, LocaleId } from '../languages/LocaleService';
import type { ProjectTableSettings } from '../projects/projectFields';
import type { ProjectKanbanSettings, ProjectOverviewMode } from '../projects/projectKanbanSettings';
import type {
  ProjectPropertyDefinition,
  ProjectValuePresentation,
} from '../projects/projectPropertyDefinitions';
import type { ProjectTimelineSettings } from '../projects/projectTimelineSettings';
import type { CanvasViewport, TaskCanvasSettings } from '../task-lists/taskCanvasSettings';
import type { TaskKanbanSettings } from '../task-lists/taskKanbanSettings';
import type { TaskTimelineSettings } from '../task-lists/taskTimelineSettings';
import type { TaskPriority, TaskStatusType } from '../tasks/domain/types';
import type { ShortcutSettings } from './shortcuts';

export interface TaskStatusDef {
  id: string;
  symbol: string; // exactly one character written inside [ ]
  name: string;
  type: TaskStatusType;
  icon: string; // Lucide icon id; '' = empty chip
  core: boolean; // symbol+type locked, not deletable
}

export interface ResolvedConfig {
  firstDayOfWeek: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  startPosition: string;
}

export interface TagAppearanceOverride {
  displayName?: string;
  color?: string;
}

export interface TagGroup {
  tagOverrides?: Record<string, TagAppearanceOverride>;
  id: string;
  name: string;
  color?: string;
  archived?: boolean;
  mode: 'prefix' | 'manual';
  prefix?: string; // prefix mode: 'work' matches #work and #work/*
  tags?: string[]; // manual mode: explicit tag list
}

interface InboxSettings {
  mode: 'tag' | 'untagged' | 'both';
  tag: string;
  removeTagOnAssign: boolean;
}

export interface ProjectStatus extends ProjectValuePresentation {
  id: string;
  name: string;
  color?: string;
  onLeftPanel: boolean;
}

interface ProjectStatusMigration {
  issue: 'conflicting-properties' | 'invalid-statuses';
  legacyStatuses: unknown[];
  propertyCandidates: string[];
}

export interface ProjectsSettings {
  membershipQuery: string;
  createFolder: string;
  templatePath: string;
  statusProperty: string;
  startProperty: string;
  endProperty: string;
  propertyDefinitions: Record<string, ProjectPropertyDefinition>;
  /** Version 1 makes configured definitions authoritative over saved views. */
  propertyDefinitionsVersion?: number;
  statuses: ProjectStatus[];
  statusMigration?: ProjectStatusMigration;
  defaultStatusId: string;
  // Where a task lands inside a project note when it is created there or moved
  // in (drag-and-drop). Independent of the global task-insertion setting so
  // project notes can keep tasks under a dedicated heading.
  taskInsertionMode: 'append' | 'prepend' | 'section';
  taskInsertionSection: string;
  taskInsertionSectionPosition: 'top' | 'bottom';
  table: ProjectTableSettings;
  kanban?: ProjectKanbanSettings;
  timeline?: ProjectTimelineSettings;
  overviewView?: ProjectOverviewMode;
}

import type { TimeTrackingReminderInterval } from './timeTrackingReminderSettings';

export interface InspectorPreferences {
  tab?: 'metadata' | 'subtasks' | 'comments' | 'blocked-by' | 'blocks';
  planningOpen?: boolean;
  trackedOpen?: boolean;
  tagsOpen?: boolean;
}

export interface CalendarSettings {
  interfaceLanguage: InterfaceLanguage;
  recognitionLanguages: LocaleId[];
  /** Preserved verbatim; each provider validates the preferences it uses before execution. */
  commandMode: unknown;
  firstDayOfWeek: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  timeTrackingReminderMinutes: TimeTrackingReminderInterval;
  taskPrefix: string;
  applyTaskPrefixToSubtasks: boolean;
  parseDatesInQuickCapture: boolean;
  noteTaskCheckboxes: boolean;
  noteTaskSuggestions: boolean;
  taskFilePath: string;
  taskArchivePath: string;
  taskIgnoreQuery: string;
  taskTemplatePath: string;
  inbox: InboxSettings;
  pinnedTags: string[];
  archivedTags: string[];
  archivedTagPrefixes: string[];
  tagGroups: TagGroup[];
  taskInsertionMode: 'append' | 'prepend' | 'section';
  taskInsertionSection: string;
  taskInsertionSectionPosition: 'top' | 'bottom';
  sourceNoteDisplay: 'never' | 'always' | 'non-default';
  inspector?: InspectorPreferences;
  listViewStates?: Record<string, ListViewState>;
  projects: ProjectsSettings;
  sectionCollapse: { pinned: boolean; projects: boolean; tags: boolean };
  taskStatuses: TaskStatusDef[];
  taskLifecycle: {
    addCreatedDate: boolean;
    addCompletionDate: boolean;
  };
  recurrence: {
    newOccurrencePlacement: 'before' | 'after';
    removeScheduledDate: boolean;
  };
  shortcuts: ShortcutSettings;
}

/** Saved view preferences composed into CalendarSettings at runtime. */
export interface SavedViewState {
  inspector?: InspectorPreferences;
  listViewStates?: Record<string, ListViewState>;
  sectionCollapse: CalendarSettings['sectionCollapse'];
  projects: {
    table: ProjectTableSettings;
    kanban?: ProjectKanbanSettings;
    timeline?: ProjectTimelineSettings;
    overviewView?: ProjectOverviewMode;
  };
}

export interface SavedViewStateRecovery {
  /** Exact data.json value captured once before the settings/state split. */
  preSplitData?: unknown;
  /** Invalid nested values omitted from the active runtime representation. */
  malformedViews?: {
    inspector?: unknown;
    listViewStates?: Record<string, unknown>;
    sectionCollapse?: unknown;
    projectTable?: unknown;
    projectTableColumns?: unknown[];
    projectKanban?: unknown;
    projectTimeline?: unknown;
    projectOverviewView?: unknown;
  };
}

export type PropertyFilter =
  | { type: 'tag'; value: string }
  | { type: 'tag-exclude'; value: string }
  | { type: 'file'; filePath: string }
  | { type: 'file-exclude'; filePath: string }
  | { type: 'time'; value: string }
  | { type: 'priority'; value: TaskPriority }
  | { type: 'status'; value: string }
  | { type: 'date'; value: string };

export type TagPropertyFilter = Extract<PropertyFilter, { type: 'tag' | 'tag-exclude' }>;

export type DependencyFilter = 'all' | 'blocked' | 'unblocked';
export interface TaskViewTab {
  id: string;
  name?: string;
  icon?: string;
  /** Present only while this tab is inactive. */
  state?: ListViewPreferences;
}
export interface TaskViewTabs {
  activeId: string;
  items: TaskViewTab[];
}
export interface ListViewState extends ListViewPreferences {
  tabs?: TaskViewTabs;
}
interface ListViewPreferences {
  tagGroupPrefixes?: string[];
  dependencyFilter?: DependencyFilter;
  view?: 'list' | 'kanban' | 'timeline' | 'canvas';
  canvas?: TaskCanvasSettings;
  canvasViewport?: CanvasViewport;
  timeline?: TaskTimelineSettings;
  kanban?: TaskKanbanSettings;
  groupBy: 'none' | 'date' | 'priority' | 'tag' | 'status' | 'source-note' | 'outgoing-link';
  sortBy: {
    field:
      | 'date'
      | 'priority'
      | 'title'
      | 'tag'
      | 'status'
      | 'tracked'
      | 'source-note'
      | 'outgoing-link';
    dir: 'asc' | 'desc';
  };
  filters: PropertyFilter[];
  // The single "Show" status filter. undefined, or all 4 groups present, means
  // "no filtering" (show all groups). A real subset (1-3 groups) restricts
  // tasks to those status groups.
  statusGroups?: TaskStatusType[];
}
