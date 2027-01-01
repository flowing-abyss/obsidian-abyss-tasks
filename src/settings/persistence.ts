import { isLocaleId, legacyRecognition, localeIds } from '../languages/LocaleService';
import { normalizeTag, type TagRenameChange } from '../markdown/tagSyntax';
import {
  isMalformedProjectKanbanSettings,
  normalizeProjectKanbanSettings,
} from '../projects/projectKanbanSettings';
import {
  buildDefaultConfiguredProjectTableSettings,
  normalizeProjectTableSettings,
} from '../projects/projectTableSettings';
import {
  isMalformedProjectTimelineSettings,
  normalizeProjectTimelineSettings,
} from '../projects/projectTimelineSettings';
import { ACTIVE_STATUS_GROUPS, TYPE_ORDER } from '../status/statusConstants';
import {
  isMalformedTaskCanvasSettings,
  normalizeTaskCanvasSettings,
  readCanvasViewport,
} from '../task-lists/taskCanvasSettings';
import {
  dependencyPreference,
  invalidDependencyFilter,
  isMalformedTaskKanbanSettings,
  normalizeTaskKanbanSettings,
} from '../task-lists/taskKanbanSettings';
import {
  isMalformedTaskTimelineSettings,
  normalizeTaskTimelineSettings,
} from '../task-lists/taskTimelineSettings';
import type { TaskStatusType } from '../tasks/domain/types';
import { getListViewDefaults } from './defaults';
import {
  mcpPreferencesSchema,
  type McpPreferences,
  type McpPreferencesStore,
} from './mcpPreferences';
import { legacyTabSource, migrateTaskViewTabs } from './migrateTaskViewTabs';
import { migrateSettings } from './migration';
import { invalidTagGroupPrefixes, normalizeTagFilters, tagGroupPreference } from './tagFilters';
import { prepareTagViewStateRename } from './tagViewState';
import { normalizeTimeTrackingReminderInterval } from './timeTrackingReminderSettings';
import type {
  CalendarSettings,
  ListViewState,
  SavedViewState,
  SavedViewStateRecovery,
  TaskViewTabs,
} from './types';
import { rebaseProjectListKey, rebaseSavedNotePath, type NotePathChange } from './viewStatePaths';

export const SAVED_VIEW_STATE_SCHEMA_VERSION = 3 as const;
export const STATIC_SAVED_VIEW_STATE_MARKER = 'savedViewStateSchemaVersion' as const;

interface SavedViewStatePort {
  readonly path: string;
  exists: (path: string) => Promise<boolean>;
  read: (path: string) => Promise<string>;
  write: (path: string, data: string) => Promise<void>;
}

export interface SettingsPersistencePort {
  loadStatic: () => Promise<unknown>;
  saveStatic: (data: unknown) => Promise<void>;
  readonly state: SavedViewStatePort;
}

interface SettingsPersistenceIssue {
  readonly message: string;
  readonly cause: unknown;
}

export interface SettingsLoadResult {
  readonly settings: CalendarSettings;
  readonly notices: readonly string[];
  readonly issues: readonly SettingsPersistenceIssue[];
}

interface DecodedViews {
  readonly views: SavedViewState;
  readonly recovery: SavedViewStateRecovery | undefined;
}

interface LoadedState {
  readonly envelope: Record<string, unknown>;
  readonly decoded: DecodedViews;
}

type StateLoadOutcome =
  | { kind: 'missing' }
  | { kind: 'valid'; loaded: LoadedState }
  | { kind: 'unavailable'; issue: SettingsPersistenceIssue };

const GROUP_BY_VALUES = new Set<ListViewState['groupBy']>([
  'none',
  'date',
  'priority',
  'tag',
  'status',
  'source-note',
  'outgoing-link',
]);
const SORT_FIELD_VALUES = new Set<ListViewState['sortBy']['field']>([
  'date',
  'priority',
  'title',
  'tag',
  'status',
  'tracked',
  'source-note',
  'outgoing-link',
]);
const STATUS_VALUES = new Set(TYPE_ORDER);
const MALFORMED_VIEW_NOTICE =
  'Saved view preferences contained invalid values. Safe defaults were used and the original values were retained for recovery.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function detached<T>(value: T): T {
  return structuredClone(value);
}

function migratedStatusGroups(show: unknown): ListViewState['statusGroups'] {
  if (show === 'active') return [...ACTIVE_STATUS_GROUPS];
  if (show === 'completed') {
    return TYPE_ORDER.filter((status) => !ACTIVE_STATUS_GROUPS.includes(status));
  }
  return undefined;
}

function isTaskCollectionView(value: unknown): value is NonNullable<ListViewState['view']> {
  return value === 'list' || value === 'kanban' || value === 'timeline' || value === 'canvas';
}

function normalizeTaskCollectionPreferences(
  value: Record<string, unknown>,
): Pick<ListViewState, 'view' | 'kanban' | 'timeline' | 'canvas' | 'canvasViewport'> {
  const canvasViewport = readCanvasViewport(value['canvasViewport']);
  return {
    ...(canvasViewport !== undefined && { canvasViewport }),
    ...(isTaskCollectionView(value['view']) ? { view: value['view'] } : {}),
    ...(value['canvas'] === undefined
      ? {}
      : { canvas: normalizeTaskCanvasSettings(value['canvas']) }),
    ...(value['timeline'] === undefined
      ? {}
      : { timeline: normalizeTaskTimelineSettings(value['timeline']) }),
    ...(value['kanban'] === undefined
      ? {}
      : { kanban: normalizeTaskKanbanSettings(value['kanban']) }),
  };
}

function normalizeListViewState(value: Record<string, unknown>, key: string): ListViewState {
  const defaults = getListViewDefaults(key);
  const sortBy = isRecord(value['sortBy']) ? value['sortBy'] : {};
  const groupBy = GROUP_BY_VALUES.has(value['groupBy'] as ListViewState['groupBy'])
    ? (value['groupBy'] as ListViewState['groupBy'])
    : defaults.groupBy;
  const field = SORT_FIELD_VALUES.has(sortBy['field'] as ListViewState['sortBy']['field'])
    ? (sortBy['field'] as ListViewState['sortBy']['field'])
    : defaults.sortBy.field;
  const dir = sortBy['dir'] === 'desc' ? 'desc' : 'asc';
  const statusGroups = Array.isArray(value['statusGroups'])
    ? value['statusGroups'].filter(
        (status): status is TaskStatusType =>
          typeof status === 'string' && STATUS_VALUES.has(status as TaskStatusType),
      )
    : migratedStatusGroups(value['show']);
  return {
    ...normalizeTaskCollectionPreferences(value),
    ...tagGroupPreference(value['tagGroupPrefixes']),
    ...dependencyPreference(value['dependencyFilter']),
    groupBy,
    sortBy: { field, dir },
    filters: Array.isArray(value['filters'])
      ? normalizeTagFilters(detached(value['filters']) as ListViewState['filters'])
      : [],
    ...(statusGroups === undefined ? {} : { statusGroups }),
  };
}

function isValidPropertyFilter(value: unknown): boolean {
  if (!isRecord(value) || typeof value['type'] !== 'string') return false;
  if (value['type'] === 'tag' || value['type'] === 'tag-exclude') {
    return typeof value['value'] === 'string' && normalizeTag(value['value']) === value['value'];
  }
  if (['file', 'file-exclude'].includes(value['type']))
    return typeof value['filePath'] === 'string';
  if (value['type'] === 'priority') {
    return (
      typeof value['value'] === 'string' && ['A', 'B', 'C', 'D', 'E', 'F'].includes(value['value'])
    );
  }
  return ['time', 'status', 'date'].includes(value['type']) && typeof value['value'] === 'string';
}

function isMalformedSort(value: unknown): boolean {
  if (value === undefined) return false;
  if (!isRecord(value)) return true;
  return (
    !SORT_FIELD_VALUES.has(value['field'] as ListViewState['sortBy']['field']) ||
    (value['dir'] !== 'asc' && value['dir'] !== 'desc')
  );
}

function isMalformedStatusGroups(value: unknown): boolean {
  return (
    value !== undefined &&
    (!Array.isArray(value) ||
      value.some(
        (status) => typeof status !== 'string' || !STATUS_VALUES.has(status as TaskStatusType),
      ))
  );
}

function isMalformedListViewState(value: Record<string, unknown>): boolean {
  return (
    (value['groupBy'] !== undefined &&
      !GROUP_BY_VALUES.has(value['groupBy'] as ListViewState['groupBy'])) ||
    isMalformedSort(value['sortBy']) ||
    (value['filters'] !== undefined &&
      (!Array.isArray(value['filters']) ||
        value['filters'].some((filter) => !isValidPropertyFilter(filter)))) ||
    isMalformedStatusGroups(value['statusGroups'])
  );
}

function malformedTaskCollectionPreferences(entry: Record<string, unknown>): boolean {
  return (
    invalidTagGroupPrefixes(entry['tagGroupPrefixes']) ||
    invalidDependencyFilter(entry['dependencyFilter']) ||
    (entry['canvasViewport'] !== undefined &&
      readCanvasViewport(entry['canvasViewport']) === undefined) ||
    isMalformedTaskCanvasSettings(entry['canvas']) ||
    isMalformedTaskKanbanSettings(entry['kanban']) ||
    isMalformedTaskTimelineSettings(entry['timeline'])
  );
}

function tabMetadata(entry: Record<string, unknown>): TaskViewTabs['items'][number] | undefined {
  const { id, icon, name } = entry;
  if (
    typeof id !== 'string' ||
    id === '' ||
    (icon !== undefined && typeof icon !== 'string') ||
    (name !== undefined && typeof name !== 'string')
  )
    return undefined;
  return { id, ...(icon !== undefined && { icon }), ...(name !== undefined && { name }) };
}

function decodeTab(
  entry: unknown,
  key: string,
  activeId: string,
): TaskViewTabs['items'][number] | undefined {
  if (!isRecord(entry)) return undefined;
  const tab = tabMetadata(entry);
  if (tab === undefined) return undefined;
  const state = entry['state'];
  if (tab.id === activeId) return state === undefined ? tab : undefined;
  if (
    !isRecord(state) ||
    isMalformedListViewState(state) ||
    malformedTaskCollectionPreferences(state)
  )
    return undefined;
  return { ...tab, state: normalizeListViewState(state, key) };
}

function decodeTaskTabs(raw: unknown, key: string): TaskViewTabs | undefined {
  if (!isRecord(raw) || !Array.isArray(raw['items']) || typeof raw['activeId'] !== 'string')
    return undefined;
  const activeId = raw['activeId'];
  const ids = new Set<string>();
  const items: TaskViewTabs['items'] = [];
  for (const entry of raw['items']) {
    const tab = decodeTab(entry, key, activeId);
    if (tab === undefined || ids.has(tab.id)) return undefined;
    ids.add(tab.id);
    items.push(tab);
  }
  return ids.has(activeId) ? { activeId, items } : undefined;
}

function readViewTabs(
  entry: Record<string, unknown>,
  view: ListViewState,
  key: string,
): TaskViewTabs | undefined {
  if (entry['tabs'] !== undefined) return decodeTaskTabs(entry['tabs'], key);
  if (
    (view.view === undefined || view.view === 'list') &&
    view.kanban === undefined &&
    view.timeline === undefined &&
    view.canvas === undefined &&
    view.canvasViewport === undefined
  )
    return undefined;
  return migrateTaskViewTabs(view);
}

function malformedView(entry: Record<string, unknown>, tabs: TaskViewTabs | undefined): boolean {
  return (
    malformedTaskCollectionPreferences(entry) || (entry['tabs'] !== undefined && tabs === undefined)
  );
}

function decodeListViewStates(value: unknown): {
  readonly states: Record<string, ListViewState> | undefined;
  readonly malformed: Record<string, unknown> | undefined;
} {
  if (value === undefined) return { states: undefined, malformed: undefined };
  if (!isRecord(value)) return { states: {}, malformed: { $root: detached(value) } };
  const states: Record<string, ListViewState> = {};
  const malformed: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!isRecord(entry) || isMalformedListViewState(entry)) {
      malformed[key] = detached(entry);
      continue;
    }
    const view = normalizeListViewState(entry, key);
    const tabs = readViewTabs(entry, view, key);
    if (tabs !== undefined) view.tabs = tabs;
    if (malformedView(entry, tabs)) malformed[key] = detached(entry);
    states[key] = view;
  }
  return {
    states,
    malformed: Object.keys(malformed).length === 0 ? undefined : malformed,
  };
}

function decodeSectionCollapse(
  value: unknown,
  defaults: CalendarSettings['sectionCollapse'],
): CalendarSettings['sectionCollapse'] {
  const record = isRecord(value) ? value : {};
  return {
    pinned: typeof record['pinned'] === 'boolean' ? record['pinned'] : defaults.pinned,
    projects: typeof record['projects'] === 'boolean' ? record['projects'] : defaults.projects,
    tags: typeof record['tags'] === 'boolean' ? record['tags'] : defaults.tags,
  };
}

const COLUMN_ALIGNMENTS = new Set<unknown>(['left', 'center', 'right']);
const PROJECT_DATE_DISPLAYS = new Set<unknown>(['raw', 'relative', 'pretty']);
const PROJECT_TABLE_PROGRESS_DISPLAYS = new Set<unknown>(['bar', 'full']);

function malformedOptional(value: unknown, type: 'boolean' | 'string'): boolean {
  return value !== undefined && typeof value !== type;
}

function malformedColumnWidth(width: unknown): boolean {
  if (width === undefined) return false;
  return typeof width !== 'number' || !Number.isFinite(width) || width <= 0;
}

function hasMalformedColumnPresentation(value: Record<string, unknown>): boolean {
  const alignment = value['alignment'];
  const validAlignment = alignment === undefined || COLUMN_ALIGNMENTS.has(alignment);
  return (
    malformedOptional(value['visible'], 'boolean') ||
    malformedOptional(value['label'], 'string') ||
    (value['dateDisplay'] !== undefined && !PROJECT_DATE_DISPLAYS.has(value['dateDisplay'])) ||
    !validAlignment ||
    malformedColumnWidth(value['width'])
  );
}

function isMalformedColumn(value: unknown): boolean {
  if (!isRecord(value)) return true;
  if (typeof value['id'] !== 'string' || value['id'].length === 0) return true;
  return hasMalformedColumnPresentation(value);
}

function malformedColumns(value: unknown): unknown[] | undefined {
  if (!Array.isArray(value)) return value === undefined ? undefined : [detached(value)];
  const malformed = value.filter(isMalformedColumn);
  return malformed.length === 0 ? undefined : detached(malformed);
}

function isMalformedSectionCollapse(value: unknown): boolean {
  if (!isRecord(value)) return value !== undefined;
  return ['pinned', 'projects', 'tags'].some(
    (key) => value[key] !== undefined && typeof value[key] !== 'boolean',
  );
}

function isMalformedProjectTableSort(value: unknown): boolean {
  if (value === undefined) return false;
  if (!isRecord(value)) return true;
  return typeof value['field'] !== 'string' || (value['dir'] !== 'asc' && value['dir'] !== 'desc');
}

function isMalformedHiddenStatuses(value: unknown): boolean {
  return (
    value !== undefined &&
    (!Array.isArray(value) || value.some((status) => typeof status !== 'string'))
  );
}

function hasMalformedProjectTablePresentation(value: Record<string, unknown>): boolean {
  return (
    (value['progress'] !== undefined && !PROJECT_TABLE_PROGRESS_DISPLAYS.has(value['progress'])) ||
    (value['dateDisplay'] !== undefined && !PROJECT_DATE_DISPLAYS.has(value['dateDisplay']))
  );
}

function isMalformedProjectTable(value: unknown): boolean {
  if (!isRecord(value)) return value !== undefined;
  return (
    (value['columns'] !== undefined && !Array.isArray(value['columns'])) ||
    (value['showDescription'] !== undefined && typeof value['showDescription'] !== 'boolean') ||
    hasMalformedProjectTablePresentation(value) ||
    (value['groupBy'] !== undefined && typeof value['groupBy'] !== 'string') ||
    isMalformedProjectTableSort(value['sortBy']) ||
    ['hiddenStatuses', 'collapsedGroups'].some((key) => isMalformedHiddenStatuses(value[key]))
  );
}

function mergeMalformedViews(
  current: unknown,
  additions: NonNullable<SavedViewStateRecovery['malformedViews']>,
): Record<string, unknown> {
  const existing = isRecord(current) ? current : {};
  const merged = { ...existing, ...detached(additions) };
  if (additions.listViewStates !== undefined) {
    merged.listViewStates = {
      ...(isRecord(existing['listViewStates']) ? existing['listViewStates'] : {}),
      ...detached(additions.listViewStates),
    };
  }
  return merged;
}

function mergeRecovery(
  current: unknown,
  additions: SavedViewStateRecovery | undefined,
): Record<string, unknown> | undefined {
  const recovery = isRecord(current) ? detached(current) : {};
  if (additions?.preSplitData !== undefined) recovery['preSplitData'] = additions.preSplitData;
  if (additions?.malformedViews !== undefined) {
    recovery['malformedViews'] = mergeMalformedViews(
      recovery['malformedViews'],
      additions.malformedViews,
    );
  }
  return Object.keys(recovery).length === 0 ? undefined : recovery;
}

const inspectorFolds = ['planningOpen', 'trackedOpen', 'tagsOpen'] as const;
function decodeInspector(raw: unknown): NonNullable<CalendarSettings['inspector']> | undefined {
  if (!isRecord(raw)) return undefined;
  const prefs: NonNullable<CalendarSettings['inspector']> = {};
  const tab = raw['tab'];
  if (
    tab === 'metadata' ||
    tab === 'comments' ||
    tab === 'subtasks' ||
    tab === 'blocks' ||
    tab === 'blocked-by'
  )
    prefs.tab = tab;
  for (const key of inspectorFolds) if (typeof raw[key] === 'boolean') prefs[key] = raw[key];
  return prefs;
}
function malformedInspector(raw: unknown): boolean {
  if (raw === undefined) return false;
  const prefs = decodeInspector(raw);
  return (
    prefs === undefined ||
    !isRecord(raw) ||
    (['tab', ...inspectorFolds] as const).some((key) => raw[key] !== prefs[key])
  );
}

function collectMalformedViews(
  views: Record<string, unknown>,
  projects: Record<string, unknown>,
  listViewStates: Record<string, unknown> | undefined,
  badColumns: unknown[] | undefined,
): NonNullable<SavedViewStateRecovery['malformedViews']> | undefined {
  const malformed: NonNullable<SavedViewStateRecovery['malformedViews']> = {};
  if (listViewStates !== undefined) malformed.listViewStates = listViewStates;
  if (malformedInspector(views['inspector'])) malformed.inspector = detached(views['inspector']);
  if (isMalformedSectionCollapse(views['sectionCollapse'])) {
    malformed.sectionCollapse = detached(views['sectionCollapse']);
  }
  if (isMalformedProjectTable(projects['table'])) {
    malformed.projectTable = detached(projects['table']);
  }
  if (badColumns !== undefined) malformed.projectTableColumns = badColumns;
  Object.assign(malformed, collectMalformedProjectViews(projects));
  return Object.keys(malformed).length === 0 ? undefined : malformed;
}

function collectMalformedProjectViews(
  projects: Record<string, unknown>,
): Pick<
  NonNullable<SavedViewStateRecovery['malformedViews']>,
  'projectKanban' | 'projectTimeline' | 'projectOverviewView'
> {
  const malformed: Pick<
    NonNullable<SavedViewStateRecovery['malformedViews']>,
    'projectKanban' | 'projectTimeline' | 'projectOverviewView'
  > = {};
  if (hasOwn(projects, 'kanban') && isMalformedProjectKanbanSettings(projects['kanban'])) {
    malformed.projectKanban = detached(projects['kanban']);
  }
  if (hasOwn(projects, 'timeline') && isMalformedProjectTimelineSettings(projects['timeline'])) {
    malformed.projectTimeline = detached(projects['timeline']);
  }
  if (
    hasOwn(projects, 'overviewView') &&
    projects['overviewView'] !== 'table' &&
    projects['overviewView'] !== 'kanban' &&
    projects['overviewView'] !== 'timeline'
  ) {
    malformed.projectOverviewView = detached(projects['overviewView']);
  }
  return malformed;
}

function decodeProjectViews(projects: Record<string, unknown>): SavedViewState['projects'] {
  const table: Record<string, unknown> = isRecord(projects['table']) ? projects['table'] : {};
  const normalizedTable = normalizeProjectTableSettings(table);
  const kanban = hasOwn(projects, 'kanban')
    ? normalizeProjectKanbanSettings(projects['kanban'], normalizedTable)
    : undefined;
  const timeline = hasOwn(projects, 'timeline')
    ? normalizeProjectTimelineSettings(projects['timeline'], normalizedTable)
    : undefined;
  const overviewView =
    projects['overviewView'] === 'table' ||
    projects['overviewView'] === 'kanban' ||
    projects['overviewView'] === 'timeline'
      ? projects['overviewView']
      : undefined;
  return {
    table: normalizedTable,
    ...(kanban === undefined ? {} : { kanban }),
    ...(timeline === undefined ? {} : { timeline }),
    ...(overviewView === undefined ? {} : { overviewView }),
  };
}

function decodeViews(raw: unknown, defaults: CalendarSettings): DecodedViews {
  const views: Record<string, unknown> = isRecord(raw) ? raw : {};
  const inspector = decodeInspector(views['inspector']);
  const list = decodeListViewStates(views['listViewStates']);
  const projects: Record<string, unknown> = isRecord(views['projects']) ? views['projects'] : {};
  const table: Record<string, unknown> = isRecord(projects['table']) ? projects['table'] : {};
  const badColumns = malformedColumns(table['columns']);
  const malformedViews = collectMalformedViews(views, projects, list.malformed, badColumns);
  return {
    views: {
      ...(inspector === undefined ? {} : { inspector }),
      ...(list.states === undefined ? {} : { listViewStates: list.states }),
      sectionCollapse: decodeSectionCollapse(views['sectionCollapse'], defaults.sectionCollapse),
      projects: decodeProjectViews(projects),
    },
    recovery: malformedViews === undefined ? undefined : { malformedViews },
  };
}

function movedViewSource(raw: Record<string, unknown>): Record<string, unknown> {
  const projects = isRecord(raw['projects']) ? raw['projects'] : {};
  return {
    ...(raw['listViewStates'] === undefined
      ? {}
      : { listViewStates: detached(raw['listViewStates']) }),
    ...(raw['inspector'] === undefined ? {} : { inspector: detached(raw['inspector']) }),
    ...(raw['sectionCollapse'] === undefined
      ? {}
      : { sectionCollapse: detached(raw['sectionCollapse']) }),
    projects: {
      ...(projects['table'] === undefined ? {} : { table: detached(projects['table']) }),
      ...(hasOwn(projects, 'kanban') ? { kanban: detached(projects['kanban']) } : {}),
      ...(hasOwn(projects, 'timeline') ? { timeline: detached(projects['timeline']) } : {}),
      ...(hasOwn(projects, 'overviewView')
        ? { overviewView: detached(projects['overviewView']) }
        : {}),
    },
  };
}

function stripMovedFields(raw: Record<string, unknown>): void {
  delete raw['listViewStates'];
  delete raw['sectionCollapse'];
  delete raw['inspector'];
  if (!isRecord(raw['projects'])) return;
  delete raw['projects']['table'];
  delete raw['projects']['kanban'];
  delete raw['projects']['timeline'];
  delete raw['projects']['overviewView'];
}

function hasMovedFields(raw: Record<string, unknown>): boolean {
  return (
    'listViewStates' in raw ||
    'sectionCollapse' in raw ||
    'inspector' in raw ||
    (isRecord(raw['projects']) &&
      (hasOwn(raw['projects'], 'table') ||
        hasOwn(raw['projects'], 'kanban') ||
        hasOwn(raw['projects'], 'timeline') ||
        hasOwn(raw['projects'], 'overviewView')))
  );
}

function normalizeFirstDayOfWeek(
  value: unknown,
  fallback: CalendarSettings['firstDayOfWeek'],
): CalendarSettings['firstDayOfWeek'] {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 6
    ? (value as CalendarSettings['firstDayOfWeek'])
    : fallback;
}

function languagePreferences(
  data: Record<string, unknown>,
): Pick<CalendarSettings, 'interfaceLanguage' | 'recognitionLanguages'> {
  const selected = data['interfaceLanguage'];
  const saved = data['recognitionLanguages'];
  const inherited = Object.keys(data).length > 0 ? legacyRecognition : [];
  const previous: readonly unknown[] = Array.isArray(saved) ? saved : inherited;
  return {
    interfaceLanguage: isLocaleId(selected) ? selected : 'auto',
    recognitionLanguages: localeIds.filter((id) => id === 'en' || previous.includes(id)),
  };
}

function applyListAndInspectorPreferences(settings: CalendarSettings, views: SavedViewState): void {
  if (views.listViewStates === undefined) delete settings.listViewStates;
  else settings.listViewStates = views.listViewStates;
  settings.sectionCollapse = views.sectionCollapse;
  if (views.inspector === undefined) delete settings.inspector;
  else settings.inspector = views.inspector;
}

function notePreferences(settings: CalendarSettings, rawStatic: Record<string, unknown>): void {
  // Existing vaults may already use a plugin that owns Markdown checkbox clicks.
  for (const key of ['noteTaskCheckboxes', 'noteTaskSuggestions'] as const) {
    const saved = rawStatic[key];
    settings[key] = typeof saved === 'boolean' ? saved : Object.keys(rawStatic).length === 0;
  }
}

function composeSettings(
  rawStatic: Record<string, unknown>,
  decoded: DecodedViews,
  defaults: CalendarSettings,
): { readonly settings: CalendarSettings; readonly notices: readonly string[] } {
  const staticData = detached(rawStatic);
  stripMovedFields(staticData);
  const migration = migrateSettings(staticData);
  const settings = Object.assign(
    detached(defaults),
    staticData,
    languagePreferences(rawStatic),
  ) as CalendarSettings;
  settings.firstDayOfWeek = normalizeFirstDayOfWeek(
    staticData['firstDayOfWeek'],
    defaults.firstDayOfWeek,
  );
  settings.timeTrackingReminderMinutes = normalizeTimeTrackingReminderInterval(
    staticData['timeTrackingReminderMinutes'],
  );
  settings.parseDatesInQuickCapture =
    typeof staticData['parseDatesInQuickCapture'] === 'boolean'
      ? staticData['parseDatesInQuickCapture']
      : true;
  notePreferences(settings, rawStatic);
  applyListAndInspectorPreferences(settings, decoded.views);
  settings.projects.table = decoded.views.projects.table;
  if (decoded.views.projects.kanban === undefined) delete settings.projects.kanban;
  else settings.projects.kanban = decoded.views.projects.kanban;
  if (decoded.views.projects.timeline === undefined) delete settings.projects.timeline;
  else settings.projects.timeline = decoded.views.projects.timeline;
  if (decoded.views.projects.overviewView === undefined) delete settings.projects.overviewView;
  else settings.projects.overviewView = decoded.views.projects.overviewView;
  const notices =
    decoded.recovery?.malformedViews === undefined
      ? migration.notices
      : [...migration.notices, MALFORMED_VIEW_NOTICE];
  return { settings, notices };
}

function layoutBase(
  raw: unknown,
  layout: 'kanban' | 'timeline' | 'canvas',
): Record<string, unknown> {
  const previous = isRecord(raw) ? detached(raw) : {};
  if (layout !== 'canvas') {
    delete previous['tagGroupPrefixes'];
    delete previous['dependencyFilter'];
  } else delete previous['branchOrder'];
  return previous;
}
function mergeCanvasViewport(entry: Record<string, unknown>, value: ListViewState): void {
  const previousViewport = entry['canvasViewport'];
  if (value.canvasViewport !== undefined)
    entry['canvasViewport'] = {
      ...(isRecord(previousViewport) ? previousViewport : {}),
      ...value.canvasViewport,
    };
  else delete entry['canvasViewport'];
}
function mergeTaskCollectionPreferences(
  entry: Record<string, unknown>,
  value: ListViewState,
): void {
  delete entry['tagGroupPrefixes'];
  Object.assign(entry, tagGroupPreference(value.tagGroupPrefixes));
  delete entry['dependencyFilter'];
  Object.assign(entry, dependencyPreference(value.dependencyFilter));
  mergeCanvasViewport(entry, value);
  if (value.view !== undefined) entry['view'] = value.view;
  else if (isTaskCollectionView(entry['view'])) delete entry['view'];
  for (const layout of ['kanban', 'timeline', 'canvas'] as const) {
    const current = value[layout];
    if (current === undefined) continue;
    const previous = layoutBase(entry[layout], layout);
    entry[layout] = {
      ...previous,
      ...detached(current),
      sortBy: {
        ...(isRecord(previous['sortBy']) ? previous['sortBy'] : {}),
        ...detached(current.sortBy),
      },
    };
  }
}

function mergePreferences(raw: unknown, value: ListViewState): Record<string, unknown> {
  const entry = isRecord(raw) ? { ...raw } : {};
  delete entry['tabs'];
  delete entry['show'];
  mergeTaskCollectionPreferences(entry, value);
  entry['groupBy'] = value.groupBy;
  entry['sortBy'] = {
    ...(isRecord(entry['sortBy']) ? detached(entry['sortBy']) : {}),
    ...detached(value.sortBy),
  };
  entry['filters'] = normalizeTagFilters(detached(value.filters));
  if (value.statusGroups === undefined) delete entry['statusGroups'];
  else entry['statusGroups'] = detached(value.statusGroups);
  return entry;
}

/** Preserve extensions on the same tab even when its options move into or out of the flat active slot. */
function mergeTaskTabs(
  base: Record<string, unknown>,
  value: ListViewState,
  tabs: TaskViewTabs,
): Record<string, unknown> {
  const old = isRecord(base['tabs']) ? base['tabs'] : {};
  const previous = new Map<string, Record<string, unknown>>();
  if (Array.isArray(old['items'])) {
    for (const item of old['items'])
      if (isRecord(item) && typeof item['id'] === 'string') previous.set(item['id'], item);
  }
  const last = old['activeId'] ?? (isTaskCollectionView(base['view']) ? base['view'] : 'list');
  function source(id: string): unknown {
    if (id === last) return base;
    const saved = previous.get(id);
    if (saved !== undefined) return saved['state'];
    return base['tabs'] === undefined ? legacyTabSource(base, id) : undefined;
  }
  const items = tabs.items.map((tab) => {
    const item: Record<string, unknown> = { ...previous.get(tab.id) };
    delete item['icon'];
    delete item['name'];
    delete item['state'];
    Object.assign(item, tab);
    if (tab.state !== undefined) item['state'] = mergePreferences(source(tab.id), tab.state);
    return item;
  });
  const active = mergePreferences(source(tabs.activeId), value);
  return { ...active, tabs: { ...old, activeId: tabs.activeId, items } };
}

function mergeListViewStates(
  raw: unknown,
  current: CalendarSettings['listViewStates'],
): Record<string, unknown> | undefined {
  if (current === undefined) return undefined;
  const base = isRecord(raw) ? raw : {};
  const merged: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(current)) {
    const entry = isRecord(base[key]) ? base[key] : {};
    merged[key] =
      value.tabs !== undefined
        ? mergeTaskTabs(entry, value, value.tabs)
        : mergePreferences(entry, value);
  }
  return merged;
}

function mergeColumns(
  raw: unknown,
  current: CalendarSettings['projects']['table']['columns'],
): unknown[] {
  const saved: readonly unknown[] = Array.isArray(raw) ? raw : [];
  return current.map((column) => {
    const base: unknown = saved.find(
      (candidate) => isRecord(candidate) && candidate['id'] === column.id,
    );
    const merged = isRecord(base) ? detached(base) : {};
    merged['id'] = column.id;
    merged['visible'] = column.visible;
    if (column.label === undefined) delete merged['label'];
    else merged['label'] = column.label;
    if (column.width === undefined) delete merged['width'];
    else merged['width'] = column.width;
    if (column.alignment === undefined) delete merged['alignment'];
    else merged['alignment'] = column.alignment;
    if (column.dateDisplay === undefined) delete merged['dateDisplay'];
    else merged['dateDisplay'] = column.dateDisplay;
    return merged;
  });
}

function mergeProjectKanban(
  raw: unknown,
  current: NonNullable<CalendarSettings['projects']['kanban']>,
): Record<string, unknown> {
  const base = isRecord(raw) ? detached(raw) : {};
  base['fields'] = mergeColumns(base['fields'], current.fields);
  base['showEmptyFields'] = current.showEmptyFields;
  base['descriptionLines'] = current.descriptionLines;
  base['progress'] = current.progress;
  base['showEmptyProgress'] = current.showEmptyProgress;
  base['emptyColumns'] = current.emptyColumns;
  base['groupBy'] = current.groupBy;
  const rawSort = isRecord(base['sortBy']) ? detached(base['sortBy']) : {};
  rawSort['field'] = current.sortBy.field;
  rawSort['dir'] = current.sortBy.dir;
  base['sortBy'] = rawSort;
  base['hiddenStatuses'] = detached(current.hiddenStatuses);
  base['collapsedColumns'] = detached(current.collapsedColumns);
  base['manualOrder'] = detached(current.manualOrder);
  return base;
}

function mergeProjectTimeline(
  raw: unknown,
  current: NonNullable<CalendarSettings['projects']['timeline']>,
): Record<string, unknown> {
  const base = isRecord(raw) ? detached(raw) : {};
  base['groupBy'] = current.groupBy;
  const rawSort = isRecord(base['sortBy']) ? detached(base['sortBy']) : {};
  rawSort['field'] = current.sortBy.field;
  rawSort['dir'] = current.sortBy.dir;
  base['sortBy'] = rawSort;
  base['hiddenStatuses'] = detached(current.hiddenStatuses);
  if (current.collapsedGroups === undefined) delete base['collapsedGroups'];
  else base['collapsedGroups'] = detached(current.collapsedGroups);
  base['scale'] = current.scale;
  if (current.fields === undefined) delete base['fields'];
  else base['fields'] = mergeColumns(base['fields'], current.fields);
  if (current.showEmptyFields === undefined) delete base['showEmptyFields'];
  else base['showEmptyFields'] = current.showEmptyFields;
  if (current.descriptionLines === undefined) delete base['descriptionLines'];
  else base['descriptionLines'] = current.descriptionLines;
  base['showMetadata'] = current.showMetadata;
  base['progress'] = current.progress;
  base['showUnscheduled'] = current.showUnscheduled;
  return base;
}

function mergeProjectTable(
  raw: Record<string, unknown>,
  current: CalendarSettings['projects']['table'],
): Record<string, unknown> {
  const table = detached(raw);
  table['columns'] = mergeColumns(raw['columns'], current.columns);
  table['showDescription'] = current.showDescription;
  if (current.progress === undefined) delete table['progress'];
  else table['progress'] = current.progress;
  if (current.dateDisplay === undefined) delete table['dateDisplay'];
  else table['dateDisplay'] = current.dateDisplay;
  table['groupBy'] = current.groupBy;
  table['sortBy'] = detached(current.sortBy);
  table['hiddenStatuses'] = detached(current.hiddenStatuses);
  if (current.collapsedGroups === undefined) delete table['collapsedGroups'];
  else table['collapsedGroups'] = detached(current.collapsedGroups);
  return table;
}

function mergeProjectViews(
  raw: Record<string, unknown>,
  current: CalendarSettings['projects'],
): Record<string, unknown> {
  const projects = detached(raw);
  const rawTable = isRecord(raw['table']) ? raw['table'] : {};
  projects['table'] = mergeProjectTable(rawTable, current.table);
  if (current.kanban === undefined) delete projects['kanban'];
  else projects['kanban'] = mergeProjectKanban(raw['kanban'], current.kanban);
  if (current.timeline === undefined) delete projects['timeline'];
  else projects['timeline'] = mergeProjectTimeline(raw['timeline'], current.timeline);
  if (current.overviewView === undefined) delete projects['overviewView'];
  else projects['overviewView'] = current.overviewView;
  return projects;
}

function mergeViews(
  raw: Record<string, unknown>,
  settings: CalendarSettings,
): Record<string, unknown> {
  const views = detached(raw);
  const listViewStates = mergeListViewStates(raw['listViewStates'], settings.listViewStates);
  if (listViewStates === undefined) delete views['listViewStates'];
  else views['listViewStates'] = listViewStates;
  const inspector = isRecord(raw['inspector']) ? detached(raw['inspector']) : {};
  for (const key of ['tab', ...inspectorFolds]) delete inspector[key];
  if (settings.inspector !== undefined || Object.keys(inspector).length > 0)
    views['inspector'] = { ...inspector, ...settings.inspector };
  else delete views['inspector'];
  views['sectionCollapse'] = {
    ...(isRecord(raw['sectionCollapse']) ? detached(raw['sectionCollapse']) : {}),
    ...detached(settings.sectionCollapse),
  };
  const rawProjects = isRecord(raw['projects']) ? raw['projects'] : {};
  views['projects'] = mergeProjectViews(rawProjects, settings.projects);
  return views;
}

function createStateEnvelope(
  settings: CalendarSettings,
  rawBase: Record<string, unknown> | undefined,
  recoveryAdditions?: SavedViewStateRecovery,
): Record<string, unknown> {
  const envelope = rawBase === undefined ? {} : detached(rawBase);
  const rawViews = isRecord(envelope['views']) ? envelope['views'] : {};
  envelope['schemaVersion'] = SAVED_VIEW_STATE_SCHEMA_VERSION;
  envelope['views'] = mergeViews(rawViews, settings);
  const recovery = mergeRecovery(envelope['recovery'], recoveryAdditions);
  if (recovery === undefined) delete envelope['recovery'];
  else envelope['recovery'] = recovery;
  return envelope;
}

function createStaticDocument(settings: CalendarSettings): Record<string, unknown> {
  const data = detached(settings) as unknown as Record<string, unknown>;
  stripMovedFields(data);
  data[STATIC_SAVED_VIEW_STATE_MARKER] = SAVED_VIEW_STATE_SCHEMA_VERSION;
  return data;
}

function restoreLegacyProjectViews(
  data: Record<string, unknown>,
  legacy: Record<string, unknown>,
): void {
  const legacyProjects = isRecord(legacy['projects']) ? legacy['projects'] : undefined;
  if (legacyProjects === undefined) return;
  const keys = ['table', 'kanban', 'timeline', 'overviewView'] as const;
  if (!keys.some((key) => hasOwn(legacyProjects, key))) return;
  const projects = isRecord(data['projects']) ? data['projects'] : {};
  for (const key of keys) {
    if (hasOwn(legacyProjects, key)) projects[key] = detached(legacyProjects[key]);
  }
  data['projects'] = projects;
}

function restoreLegacyViewFields(
  data: Record<string, unknown>,
  legacy: Record<string, unknown>,
): Record<string, unknown> {
  for (const key of ['listViewStates', 'sectionCollapse', 'inspector'] as const) {
    if (key in legacy) data[key] = detached(legacy[key]);
  }
  restoreLegacyProjectViews(data, legacy);
  if (STATIC_SAVED_VIEW_STATE_MARKER in legacy) {
    data[STATIC_SAVED_VIEW_STATE_MARKER] = detached(legacy[STATIC_SAVED_VIEW_STATE_MARKER]);
  } else {
    delete data[STATIC_SAVED_VIEW_STATE_MARKER];
  }
  return data;
}

function serialize(value: unknown): string {
  return JSON.stringify(value);
}

function errorWithCause(message: string, cause: unknown): Error {
  const error = new Error(message) as Error & { cause?: unknown };
  error.cause = cause;
  return error;
}

function isRecognizedViewSchema(version: unknown): boolean {
  return version === 1 || version === 2 || version === SAVED_VIEW_STATE_SCHEMA_VERSION;
}

function parseEnvelope(text: string): Record<string, unknown> & { views: Record<string, unknown> } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (cause) {
    throw errorWithCause('Could not parse saved view state.', cause);
  }
  if (!isRecord(parsed)) throw new Error('Saved view state is not a JSON object.');
  if (!isRecognizedViewSchema(parsed['schemaVersion'])) {
    const version = parsed['schemaVersion'];
    if (typeof version === 'number' && version > SAVED_VIEW_STATE_SCHEMA_VERSION) {
      throw new Error(`Saved view state uses unsupported future schema ${String(version)}.`);
    }
    throw new Error('Saved view state schema is missing or invalid.');
  }
  if (!isRecord(parsed['views'])) throw new Error('Saved view state views are missing or invalid.');
  return { ...parsed, views: parsed['views'] };
}

function parseState(text: string, defaults: CalendarSettings): LoadedState {
  const envelope = parseEnvelope(text);
  return { envelope, decoded: decodeViews(envelope.views, defaults) };
}

function desktopPreferences(mcp: unknown): McpPreferences | undefined {
  if (mcp === undefined) return undefined;
  if (!isRecord(mcp)) throw new Error('Invalid MCP preferences in state.json.');
  if (!hasOwn(mcp, 'desktop')) return undefined;
  const parsed = mcpPreferencesSchema.safeParse(mcp['desktop']);
  if (!parsed.success) throw new Error('Invalid desktop MCP preferences in state.json.');
  return parsed.data;
}

function staticRecord(value: unknown): Record<string, unknown> {
  if (value === null || value === undefined) return {};
  if (!isRecord(value)) throw new Error('Static plugin settings are not a JSON object.');
  return detached(value);
}

/** A saved view state write refused because the load suspended writes for this session. */
export class ViewStateWritesSuspendedError extends Error {
  constructor() {
    super('Saved view state writes are suspended.');
    this.name = 'ViewStateWritesSuspendedError';
  }
}

/** True for the refusal of a view state write while writes are suspended. */
export function isViewStateWritesSuspended(error: unknown): error is ViewStateWritesSuspendedError {
  return error instanceof ViewStateWritesSuspendedError;
}

/** Owns the two settings documents and serializes every durable write. */
export class SettingsPersistenceCoordinator implements McpPreferencesStore {
  private queue_abyssPrivate: Promise<void> = Promise.resolve();
  private lastStaticSerialized_abyssPrivate: string | undefined;
  private lastStateSerialized_abyssPrivate: string | undefined;
  private stateWriteUnconfirmed_abyssPrivate = false;
  private mcpRollback_abyssPrivate: { attempted: string; previous: string } | undefined;
  private rawStateEnvelope_abyssPrivate: Record<string, unknown> | undefined;
  private stateRecovery_abyssPrivate: SavedViewStateRecovery | undefined;
  private guardedLegacyStatic_abyssPrivate: Record<string, unknown> | undefined;
  private stateWritesSuspended_abyssPrivate = false;

  constructor(private readonly port_abyssPrivate: SettingsPersistencePort) {}

  async loadSettings(defaults: CalendarSettings): Promise<SettingsLoadResult> {
    let rawStatic: Record<string, unknown>;
    try {
      rawStatic = staticRecord(await this.port_abyssPrivate.loadStatic());
    } catch (cause) {
      throw errorWithCause('Could not read static plugin settings.', cause);
    }
    const marked = isRecognizedViewSchema(rawStatic[STATIC_SAVED_VIEW_STATE_MARKER]);
    const state = await this.loadState_abyssPrivate(defaults, marked);
    if (state.kind === 'valid')
      return this.installRecognizedState_abyssPrivate(rawStatic, state.loaded, defaults);
    if (state.kind === 'missing' && !marked)
      return this.migrateLegacyState_abyssPrivate(rawStatic, defaults);

    if (state.kind === 'unavailable') this.stateWritesSuspended_abyssPrivate = true;
    // Keep legacy fields until replacement state has been written and verified.
    this.guardedLegacyStatic_abyssPrivate = detached(rawStatic);
    const composed = composeSettings(rawStatic, decodeViews({}, defaults), defaults);
    composed.settings.projects.table = buildDefaultConfiguredProjectTableSettings(
      composed.settings.projects,
    );
    this.lastStaticSerialized_abyssPrivate = serialize(
      this.staticDocument_abyssPrivate(composed.settings),
    );
    return { ...composed, issues: state.kind === 'unavailable' ? [state.issue] : [] };
  }

  saveSettings(settings: CalendarSettings): Promise<void> {
    const snapshot = detached(settings);
    return this.enqueue_abyssPrivate(async () => {
      // A preceding view upgrade may have released the legacy guard while this snapshot waited.
      const payload = this.staticDocument_abyssPrivate(snapshot);
      const serialized = serialize(payload);
      if (serialized === this.lastStaticSerialized_abyssPrivate) return;
      await this.port_abyssPrivate.saveStatic(payload);
      this.lastStaticSerialized_abyssPrivate = serialized;
    });
  }

  saveViewState(settings: CalendarSettings): Promise<void> {
    if (this.stateWritesSuspended_abyssPrivate)
      return Promise.reject(new ViewStateWritesSuspendedError());
    const payload = createStateEnvelope(
      settings,
      this.rawStateEnvelope_abyssPrivate,
      this.stateRecovery_abyssPrivate,
    );
    // Later snapshots merge against the latest queued intent, including deletions. Completion
    // must never replace newer staged extensions; a failed write remains retryable from this draft.
    this.rawStateEnvelope_abyssPrivate = payload;
    const upgradeStatic =
      this.guardedLegacyStatic_abyssPrivate === undefined
        ? undefined
        : createStaticDocument(settings);
    return this.enqueue_abyssPrivate(async () => {
      await this.writeViews_abyssPrivate(payload, upgradeStatic !== undefined);
      if (upgradeStatic !== undefined) {
        await this.port_abyssPrivate.saveStatic(upgradeStatic);
        this.lastStaticSerialized_abyssPrivate = serialize(upgradeStatic);
        this.guardedLegacyStatic_abyssPrivate = undefined;
      }
    });
  }

  private async currentState_abyssPrivate(): Promise<string | undefined> {
    const { state } = this.port_abyssPrivate;
    if (this.lastStateSerialized_abyssPrivate === undefined && !(await state.exists(state.path))) {
      this.mcpRollback_abyssPrivate = undefined;
      return undefined;
    }
    const text = await state.read(state.path);
    // Keep an uncertain policy out of later view saves, even if the first
    // rollback read also failed. Never restore over different bytes from sync.
    const rollback = this.mcpRollback_abyssPrivate;
    if (rollback?.attempted === text) {
      await this.writeState_abyssPrivate(
        rollback.previous,
        'restored MCP preferences in state.json',
      );
      this.mcpRollback_abyssPrivate = undefined;
      return rollback.previous;
    }
    this.mcpRollback_abyssPrivate = undefined;
    if (text !== this.lastStateSerialized_abyssPrivate)
      this.stateWriteUnconfirmed_abyssPrivate = true;
    return text;
  }

  private async writeViews_abyssPrivate(
    payload: Record<string, unknown>,
    upgrade: boolean,
  ): Promise<void> {
    let serialized = serialize(payload);
    if (
      !this.stateWriteUnconfirmed_abyssPrivate &&
      serialized === this.lastStateSerialized_abyssPrivate
    )
      return;
    const current = await this.currentState_abyssPrivate();
    // Sync and previous queued MCP jobs may have replaced the policy. Only the
    // view fields belong to this save. Don't revive a removed desktop record.
    if (current !== undefined) {
      const envelope = parseEnvelope(current);
      serialized = serialize({
        ...envelope,
        schemaVersion: payload['schemaVersion'],
        views: payload['views'],
        recovery: payload['recovery'] ?? envelope['recovery'],
      });
    }
    await this.writeState_abyssPrivate(
      serialized,
      upgrade ? 'saved view state upgrade' : undefined,
    );
  }

  private async writeState_abyssPrivate(serialized: string, verify?: string): Promise<void> {
    if (
      !this.stateWriteUnconfirmed_abyssPrivate &&
      serialized === this.lastStateSerialized_abyssPrivate
    )
      return;
    // A failed write or readback may still have changed the file. The next queued save
    // must write even if its desired bytes match the last confirmed state.
    this.stateWriteUnconfirmed_abyssPrivate = true;
    await this.port_abyssPrivate.state.write(this.port_abyssPrivate.state.path, serialized);
    if (
      verify !== undefined &&
      (await this.port_abyssPrivate.state.read(this.port_abyssPrivate.state.path)) !== serialized
    )
      throw new Error(`Could not verify ${verify}.`);
    this.lastStateSerialized_abyssPrivate = serialized;
    this.stateWriteUnconfirmed_abyssPrivate = false;
  }

  readDesktopMcp(): McpPreferences | undefined {
    if (this.stateWritesSuspended_abyssPrivate) throw new ViewStateWritesSuspendedError();
    return desktopPreferences(this.rawStateEnvelope_abyssPrivate?.['mcp']);
  }

  async saveDesktopMcp(value: McpPreferences): Promise<void> {
    this.readDesktopMcp();
    const snapshot = mcpPreferencesSchema.parse(value);
    await this.enqueue_abyssPrivate(async () => {
      // A view change may be staged, failed or awaiting a schema upgrade. Patch only the
      // last committed document, preserving its schema, extensions and recovery data.
      const previous =
        (await this.currentState_abyssPrivate()) ??
        serialize({ schemaVersion: SAVED_VIEW_STATE_SCHEMA_VERSION, views: {} });
      const envelope = parseEnvelope(previous);
      if (
        JSON.stringify(desktopPreferences(envelope['mcp'])) !==
        JSON.stringify(this.readDesktopMcp())
      )
        throw new Error(
          'MCP settings changed on another device. Reload the plugin before editing them.',
        );
      const mcp = isRecord(envelope['mcp']) ? envelope['mcp'] : {};
      const desktop = isRecord(mcp['desktop']) ? mcp['desktop'] : {};
      mcp['desktop'] = { ...desktop, ...snapshot };
      envelope['mcp'] = mcp;
      const attempted = serialize(envelope);
      try {
        await this.writeState_abyssPrivate(attempted, 'desktop MCP preferences in state.json');
      } catch (cause) {
        this.mcpRollback_abyssPrivate = { attempted, previous };
        await this.currentState_abyssPrivate();
        throw cause;
      }
      this.rawStateEnvelope_abyssPrivate ??= envelope;
      this.rawStateEnvelope_abyssPrivate['mcp'] = mcp;
    });
  }

  rebaseNotePath(settings: CalendarSettings, change: NotePathChange): boolean {
    const changed = rebaseSavedNotePath(settings, change);
    const raw = detached(this.rawStateEnvelope_abyssPrivate);
    const views = raw?.['views'];
    const states = isRecord(views) ? views['listViewStates'] : undefined;
    if (!isRecord(states) || !rebaseProjectListKey(states, change)) return changed;
    this.rawStateEnvelope_abyssPrivate = raw;
    return true;
  }

  checkTagRename(
    settings: CalendarSettings,
    change: TagRenameChange,
  ): 'ready' | 'conflict' | 'unavailable' {
    if (this.stateWritesSuspended_abyssPrivate) return 'unavailable';
    return prepareTagViewStateRename(settings, this.rawStateEnvelope_abyssPrivate, change).type;
  }

  renameTagViewState(settings: CalendarSettings, change: TagRenameChange): Promise<void> {
    if (this.stateWritesSuspended_abyssPrivate) throw new ViewStateWritesSuspendedError();
    const staged = prepareTagViewStateRename(settings, this.rawStateEnvelope_abyssPrivate, change);
    if (staged.type === 'conflict') throw new Error('Saved tag view preferences conflict.');
    settings.listViewStates = staged.states ?? {};
    this.rawStateEnvelope_abyssPrivate = staged.rawEnvelope;
    return this.saveViewState(settings);
  }

  private async loadState_abyssPrivate(
    defaults: CalendarSettings,
    marked: boolean,
  ): Promise<StateLoadOutcome> {
    const { state } = this.port_abyssPrivate;
    let text: string;
    try {
      // Only unmarked settings can trigger migration. For an existing installation,
      // avoid a second trip through the mobile adapter unless the read fails.
      if (!marked && !(await state.exists(state.path))) return { kind: 'missing' };
      try {
        text = await state.read(state.path);
      } catch (cause) {
        if (marked && !(await state.exists(state.path))) return { kind: 'missing' };
        return {
          kind: 'unavailable',
          issue: { message: 'Could not read saved view state.', cause },
        };
      }
    } catch (cause) {
      return {
        kind: 'unavailable',
        issue: { message: 'Could not check for saved view state.', cause },
      };
    }
    try {
      return { kind: 'valid', loaded: parseState(text, defaults) };
    } catch (cause) {
      return {
        kind: 'unavailable',
        issue: {
          message: cause instanceof Error ? cause.message : 'Could not decode saved view state.',
          cause,
        },
      };
    }
  }

  private staticDocument_abyssPrivate(settings: CalendarSettings): Record<string, unknown> {
    const data = createStaticDocument(settings);
    return this.guardedLegacyStatic_abyssPrivate === undefined
      ? data
      : restoreLegacyViewFields(data, this.guardedLegacyStatic_abyssPrivate);
  }

  private async installRecognizedState_abyssPrivate(
    rawStatic: Record<string, unknown>,
    loaded: LoadedState,
    defaults: CalendarSettings,
  ): Promise<SettingsLoadResult> {
    const composed = composeSettings(rawStatic, loaded.decoded, defaults);
    this.stateRecovery_abyssPrivate = mergeRecovery(
      loaded.envelope['recovery'],
      loaded.decoded.recovery,
    );
    this.rawStateEnvelope_abyssPrivate = createStateEnvelope(
      composed.settings,
      loaded.envelope,
      this.stateRecovery_abyssPrivate,
    );
    this.lastStateSerialized_abyssPrivate = serialize(loaded.envelope);
    if (loaded.envelope['schemaVersion'] !== SAVED_VIEW_STATE_SCHEMA_VERSION) {
      // Retain the previous marker and legacy fields until the upgraded envelope is verified.
      this.guardedLegacyStatic_abyssPrivate = detached(rawStatic);
      this.lastStaticSerialized_abyssPrivate = serialize(
        this.staticDocument_abyssPrivate(composed.settings),
      );
      if (hasMovedFields(rawStatic)) await this.saveViewState(composed.settings);
    } else {
      const staticPayload = createStaticDocument(composed.settings);
      this.lastStaticSerialized_abyssPrivate = serialize(staticPayload);
      if (
        rawStatic[STATIC_SAVED_VIEW_STATE_MARKER] !== SAVED_VIEW_STATE_SCHEMA_VERSION ||
        hasMovedFields(rawStatic)
      ) {
        this.lastStaticSerialized_abyssPrivate = undefined;
        await this.saveSettings(composed.settings);
      }
    }
    return { ...composed, issues: [] };
  }

  private async migrateLegacyState_abyssPrivate(
    rawStatic: Record<string, unknown>,
    defaults: CalendarSettings,
  ): Promise<SettingsLoadResult> {
    const originalRawData = detached(rawStatic);
    const legacyViews = movedViewSource(originalRawData);
    const decoded = decodeViews(legacyViews, defaults);
    const composed = composeSettings(rawStatic, decoded, defaults);
    this.stateRecovery_abyssPrivate = mergeRecovery(decoded.recovery, {
      preSplitData: originalRawData,
    });
    const statePayload = createStateEnvelope(
      composed.settings,
      { schemaVersion: SAVED_VIEW_STATE_SCHEMA_VERSION, views: legacyViews },
      this.stateRecovery_abyssPrivate,
    );
    const stateSerialized = serialize(statePayload);
    await this.port_abyssPrivate.state.write(this.port_abyssPrivate.state.path, stateSerialized);
    const verified = await this.port_abyssPrivate.state.read(this.port_abyssPrivate.state.path);
    if (verified !== stateSerialized)
      throw new Error('Could not verify initial saved view state write.');
    this.rawStateEnvelope_abyssPrivate = statePayload;
    this.lastStateSerialized_abyssPrivate = stateSerialized;
    const staticPayload = createStaticDocument(composed.settings);
    await this.port_abyssPrivate.saveStatic(staticPayload);
    this.lastStaticSerialized_abyssPrivate = serialize(staticPayload);
    return { ...composed, issues: [] };
  }

  private enqueue_abyssPrivate(operation: () => Promise<void>): Promise<void> {
    const result = this.queue_abyssPrivate.then(operation, operation);
    this.queue_abyssPrivate = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
