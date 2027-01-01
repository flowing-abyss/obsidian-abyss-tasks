import { parseProviderSettings } from '../src/ai/providers/providerSettings';
// @vitest-environment jsdom
import type * as ObsidianModule from 'obsidian';
import { Notice, Platform, SecretComponent } from 'obsidian';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppState } from '../src/app/AppState';
import * as historicalTagSyntax from '../src/markdown/tagSyntax';
import { initializeProjectPropertyDefinitions } from '../src/projects/initializeProjectPropertyDefinitions';
import { buildConfiguredProjectFieldCatalog } from '../src/projects/projectFields';
import * as historicalKanban from '../src/projects/projectKanbanSettings';
import { buildDefaultProjectKanbanSettings } from '../src/projects/projectKanbanSettings';
import * as historicalTable from '../src/projects/projectTableSettings';
import * as historicalTimeline from '../src/projects/projectTimelineSettings';
import { buildDefaultProjectTimelineSettings } from '../src/projects/projectTimelineSettings';
import * as historicalDefaults from '../src/settings/defaults';
import { DEFAULT_SETTINGS, getListViewDefaults } from '../src/settings/defaults';
import * as historicalMigration from '../src/settings/migration';
import type * as PersistenceModule from '../src/settings/persistence';
import {
  SAVED_VIEW_STATE_SCHEMA_VERSION,
  STATIC_SAVED_VIEW_STATE_MARKER,
  SettingsPersistenceCoordinator,
  ViewStateWritesSuspendedError,
  type SettingsPersistencePort,
} from '../src/settings/persistence';
import { removeConfiguredProjectProperty } from '../src/settings/projectTableSettings';
import { saveSettingsDraft } from '../src/settings/settingsSaveFailure';
import {
  removeProjectStatusViewState,
  removeTaskStatusViewState,
} from '../src/settings/statusViewState';
import * as historicalTagFilters from '../src/settings/tagFilters';
import * as historicalTagViews from '../src/settings/tagViewState';
import { changeTaskView } from '../src/settings/taskViewTabs';
import * as historicalReminderSettings from '../src/settings/timeTrackingReminderSettings';
import { ViewStatePathOwner } from '../src/settings/ViewStatePathOwner';
import * as historicalViewPaths from '../src/settings/viewStatePaths';
import { rebaseSavedNotePath } from '../src/settings/viewStatePaths';
import * as historicalStatuses from '../src/status/statusConstants';
import { resolveEffectiveTagGroups } from '../src/tags/effectiveTagGroups';
import { TagManager } from '../src/tags/TagManager';
import * as historicalTaskKanban from '../src/task-lists/taskKanbanSettings';
import { defaultTaskKanbanSettings } from '../src/task-lists/taskKanbanSettings';
import * as historicalTaskTimeline from '../src/task-lists/taskTimelineSettings';
import { defaultTaskTimelineSettings } from '../src/task-lists/taskTimelineSettings';
import { PanelNavigator } from '../src/views/panelNavigation';
import {
  CALENDAR_SETTINGS_OWNERS,
  PROJECT_SETTINGS_OWNERS,
} from './architecture/settingsOwnership';
import schema1Provenance from './fixtures/settings-persistence/06dee47-schema1-provenance.json';
import priorSerializerFixture from './fixtures/settings-persistence/cc84b5d-property-definitions-roundtrip.json';
import { createAppWithFiles, deferred, expectDefined, flushMicrotasks } from './helpers';
import { TYPESCRIPT_PROGRAM_TIMEOUT_MS } from './support/timeouts';

import type { ConnectedNoticeFixture } from './support/connectedNoticeFixture';

vi.mock('obsidian', async () => {
  const actual = await vi.importActual<typeof ObsidianModule>('obsidian');
  const { ConnectedNoticeFixture } = await import('./support/connectedNoticeFixture');
  return { ...actual, Notice: vi.fn(ConnectedNoticeFixture) };
});

afterEach(() => {
  document.querySelectorAll('.settings-test-notice').forEach((element) => {
    element.remove();
  });
});

const loadHistoricalNodeTools = async () => {
  if (!Platform.isDesktop)
    throw new Error('Historical persistence tests require a desktop runtime');
  return Promise.all([import('node:crypto'), import('node:fs'), import('node:vm')]);
};
const [{ createHash }, { readFileSync }, { compileFunction }] = await loadHistoricalNodeTools();

const STATE_PATH = '.test-config/plugins/abyss-tasks/state.json';

function legacySettings(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return Object.assign(
    structuredClone(DEFAULT_SETTINGS) as unknown as Record<string, unknown>,
    overrides,
  );
}

interface MemoryPort extends SettingsPersistencePort {
  staticData: unknown;
  stateText: string | undefined;
  writes: string[];
}

function memoryPort(staticData: unknown, state: unknown): MemoryPort {
  const port: MemoryPort = {
    staticData: structuredClone(staticData),
    stateText: state === undefined ? undefined : JSON.stringify(state),
    writes: [],
    loadStatic: vi.fn(async () => structuredClone(port.staticData)),
    saveStatic: vi.fn(async (data: unknown) => {
      port.writes.push('data.json');
      port.staticData = structuredClone(data);
    }),
    state: {
      path: STATE_PATH,
      exists: vi.fn(async () => port.stateText !== undefined),
      read: vi.fn(async () => {
        if (port.stateText === undefined) throw new Error('missing state');
        return port.stateText;
      }),
      write: vi.fn(async (_path: string, data: string) => {
        port.writes.push(STATE_PATH);
        port.stateText = data;
      }),
    },
  };
  return port;
}

function markedStatic(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const data = legacySettings(overrides);
  delete data['listViewStates'];
  delete data['sectionCollapse'];
  const projects = data['projects'] as Record<string, unknown>;
  delete projects['table'];
  data[STATIC_SAVED_VIEW_STATE_MARKER] = SAVED_VIEW_STATE_SCHEMA_VERSION;
  return data;
}

function stateEnvelope(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: SAVED_VIEW_STATE_SCHEMA_VERSION,
    views: {
      listViewStates: {},
      sectionCollapse: { pinned: false, projects: false, tags: false },
      projects: { table: structuredClone(DEFAULT_SETTINGS.projects.table) },
      ...overrides,
    },
  };
}

describe('SettingsPersistenceCoordinator migration', () => {
  it('roundtrips deleted status references without resurrecting known keys or losing extensions', async () => {
    const custom = {
      id: 'status-1',
      name: 'Review',
      symbol: '?',
      type: 'todo',
      icon: '',
      core: false,
    };
    const table = structuredClone(DEFAULT_SETTINGS.projects.table);
    const kanban = buildDefaultProjectKanbanSettings(table);
    kanban.hiddenStatuses = ['id:status-1'];
    kanban.collapsedColumns = ['id:status-1'];
    kanban.manualOrder = { 'id:status-1': ['Projects/A.md'], none: ['Projects/B.md'] };
    const timeline = buildDefaultProjectTimelineSettings(table);
    timeline.hiddenStatuses = ['id:status-1'];
    const port = memoryPort(
      markedStatic({ taskStatuses: [...DEFAULT_SETTINGS.taskStatuses, custom] }),
      stateEnvelope({
        futureView: { keep: true },
        listViewStates: {
          all: {
            groupBy: 'none',
            sortBy: { field: 'date', dir: 'asc' },
            filters: [{ type: 'status', value: '?' }],
            futureList: 'kept',
            kanban: {
              ...defaultTaskKanbanSettings(),
              hiddenStatuses: ['status-1'],
              collapsedColumns: ['status:status-1'],
              futureBoard: true,
            },
            timeline: { ...defaultTaskTimelineSettings(), hiddenStatuses: ['status-1'] },
            canvas: { hiddenStatuses: ['status-1', 'status-2'] },
          },
        },
        projects: { table, kanban, timeline, futureProject: 'kept' },
      }),
    );
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    removeTaskStatusViewState(settings, custom);
    settings.taskStatuses = settings.taskStatuses.filter(({ id }) => id !== custom.id);
    removeProjectStatusViewState(settings.projects, custom.id);
    await coordinator.saveSettings(settings);
    await coordinator.saveViewState(settings);
    const loaded = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);
    expect(loaded.settings.listViewStates?.['all']).toMatchObject({
      filters: [],
      kanban: { hiddenStatuses: [], collapsedColumns: [] },
      timeline: { hiddenStatuses: [] },
      canvas: { hiddenStatuses: ['status-2'] },
    });
    expect(loaded.settings.projects.kanban).toMatchObject({
      hiddenStatuses: [],
      collapsedColumns: [],
      manualOrder: { none: ['Projects/B.md'] },
    });
    expect(loaded.settings.projects.kanban?.manualOrder['id:status-1']).toBeUndefined();
    expect(JSON.parse(expectDefined(port.stateText))).toMatchObject({
      views: {
        futureView: { keep: true },
        listViewStates: { all: { futureList: 'kept', kanban: { futureBoard: true } } },
        projects: { futureProject: 'kept' },
      },
    });
  });
  it('saves reordered pins as static settings and reloads their order without changing view state', async () => {
    const port = memoryPort(
      markedStatic({ pinnedTags: ['#one', '#two', '#three'], futureStatic: { keep: true } }),
      stateEnvelope({ futureView: { keep: true } }),
    );
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    const originalView = port.stateText;
    const manager = new TagManager(
      null as never,
      settings,
      () => coordinator.saveSettings(settings),
      {
        check: () => 'ready',
        apply: async (_change, applyLive) => {
          applyLive();
        },
      },
    );

    await manager.reorderPinnedTags('#three', '#one', 'before');

    expect(port.writes).toEqual(['data.json']);
    expect(port.stateText).toBe(originalView);
    expect(port.staticData).toMatchObject({
      pinnedTags: ['#three', '#one', '#two'],
      futureStatic: { keep: true },
    });
    const reloaded = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);
    expect(reloaded.settings.pinnedTags).toEqual(['#three', '#one', '#two']);
  });

  it.each([
    [undefined, 'A'],
    [7, 'A'],
    ['', ''],
    ['Alt 8 | shift a', 'Alt 8 | shift a'],
  ])(
    'round-trips Analysis %j as static settings while retaining shortcut extensions',
    async (value, expected) => {
      const port = memoryPort(
        markedStatic({
          shortcuts: {
            openTasks: 'Shift L',
            ...(value === undefined ? {} : { openStatistics: value }),
            futureAction: 'A',
            futureOptions: { retained: 7 },
          },
          futureStatic: { retained: 9 },
        }),
        stateEnvelope({ futureView: { retained: 11 } }),
      );
      const coordinator = new SettingsPersistenceCoordinator(port);
      const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
      expect(settings.shortcuts).toMatchObject({
        openTasks: 'Shift L',
        openStatistics: expected,
        futureAction: 'A',
        futureOptions: { retained: 7 },
      });
      const staticBefore = structuredClone(port.staticData);
      port.writes.length = 0;
      settings.shortcuts.openStatistics = 'Alt 9';
      await coordinator.saveViewState({
        ...settings,
        sectionCollapse: { ...settings.sectionCollapse, tags: true },
      });
      expect(port.writes).toEqual([STATE_PATH]);
      expect(port.staticData).toEqual(staticBefore);
      expect(port.stateText).not.toContain('shortcuts');
      expect(port.stateText).not.toContain('openStatistics');
      expect(JSON.parse(port.stateText ?? '')).toMatchObject({
        views: { futureView: { retained: 11 } },
      });
      const stateBefore = port.stateText;
      port.writes.length = 0;
      await coordinator.saveSettings(settings);
      expect(port.writes).toEqual(['data.json']);
      expect(port.stateText).toBe(stateBefore);
      expect(port.staticData).toMatchObject({
        shortcuts: {
          openTasks: 'Shift L',
          openStatistics: 'Alt 9',
          futureAction: 'A',
          futureOptions: { retained: 7 },
        },
        futureStatic: { retained: 9 },
      });
      const reloaded = await new SettingsPersistenceCoordinator(port).loadSettings(
        DEFAULT_SETTINGS,
      );
      expect(reloaded.settings.shortcuts.openStatistics).toBe('Alt 9');
      reloaded.settings.shortcuts.openStatistics = '';
      await coordinator.saveSettings(reloaded.settings);
      expect(
        (await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS)).settings
          .shortcuts,
      ).toMatchObject({
        openStatistics: '',
        futureOptions: { retained: 7 },
      });
    },
  );

  it.each([
    [undefined, false],
    [false, false],
    [true, true],
    ['true', false],
    [1, false],
    [null, false],
  ])(
    'loads subtask prefix opt-in %j and keeps static and view saves separate',
    async (value, expected) => {
      const staticData = markedStatic({ futureStatic: { retained: 7 } });
      delete staticData['applyTaskPrefixToSubtasks'];
      if (value !== undefined) staticData['applyTaskPrefixToSubtasks'] = value;
      const port = memoryPort(staticData, stateEnvelope({ futureView: { retained: 9 } }));
      const coordinator = new SettingsPersistenceCoordinator(port);
      const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
      expect(settings.applyTaskPrefixToSubtasks).toBe(expected);
      const before = structuredClone(port.staticData);
      settings.applyTaskPrefixToSubtasks = true;
      settings.sectionCollapse.tags = true;
      port.writes.length = 0;
      await coordinator.saveViewState(settings);
      expect(port.writes).toEqual([STATE_PATH]);
      expect(port.staticData).toEqual(before);
      expect(JSON.parse(port.stateText ?? '')).toMatchObject({
        views: { futureView: { retained: 9 } },
      });
      expect(port.stateText).not.toContain('applyTaskPrefixToSubtasks');
      await coordinator.saveSettings(settings);
      expect(port.staticData).toMatchObject({
        applyTaskPrefixToSubtasks: true,
        futureStatic: { retained: 7 },
      });
      const reloaded = await new SettingsPersistenceCoordinator(port).loadSettings(
        DEFAULT_SETTINGS,
      );
      expect(reloaded.settings.applyTaskPrefixToSubtasks).toBe(true);
      reloaded.settings.applyTaskPrefixToSubtasks = false;
      await coordinator.saveSettings(reloaded.settings);
      expect(
        (await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS)).settings
          .applyTaskPrefixToSubtasks,
      ).toBe(false);
    },
  );

  it('saves independent group collapse through state only and reloads it', async () => {
    const port = memoryPort(legacySettings(), undefined);
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    settings.projects.table.collapsedGroups = ['["status","id:open"]'];
    settings.projects.timeline = buildDefaultProjectTimelineSettings(settings.projects.table);
    expect(settings.projects.timeline.collapsedGroups).toEqual([]);
    settings.projects.timeline.collapsedGroups = ['["property:Owner","link:alice.md"]'];
    port.writes.length = 0;
    await coordinator.saveViewState(settings);
    expect(port.writes).toEqual([STATE_PATH]);
    const loaded = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);
    expect(loaded.settings.projects.table.collapsedGroups).toEqual(['["status","id:open"]']);
    expect(loaded.settings.projects.timeline?.collapsedGroups).toEqual([
      '["property:Owner","link:alice.md"]',
    ]);
  });

  it.each([undefined, 'invalid', [7, 'saved', 'saved']])(
    'normalizes collapse %j and retains malformed recovery and future siblings',
    async (collapsedGroups) => {
      const table = {
        ...DEFAULT_SETTINGS.projects.table,
        collapsedGroups,
        futureTable: { keep: 7 },
      };
      const timeline = {
        ...buildDefaultProjectTimelineSettings(DEFAULT_SETTINGS.projects.table),
        collapsedGroups,
        futureTimeline: { keep: 9 },
      };
      const port = memoryPort(markedStatic(), stateEnvelope({ projects: { table, timeline } }));
      const coordinator = new SettingsPersistenceCoordinator(port);
      const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
      const expected = Array.isArray(collapsedGroups) ? ['saved'] : [];
      expect(settings.projects.table.collapsedGroups).toEqual(expected);
      expect(settings.projects.timeline?.collapsedGroups).toEqual(expected);
      await coordinator.saveViewState(settings);
      const saved = JSON.parse(port.stateText ?? '') as {
        views: { projects: { table: unknown; timeline: unknown } };
        recovery?: { malformedViews?: { projectTable?: unknown; projectTimeline?: unknown } };
      };
      expect(saved.views.projects.table).toMatchObject({
        collapsedGroups: expected,
        futureTable: { keep: 7 },
      });
      expect(saved.views.projects.timeline).toMatchObject({
        collapsedGroups: expected,
        futureTimeline: { keep: 9 },
      });
      if (collapsedGroups !== undefined) {
        expect(saved.recovery?.malformedViews?.projectTable).toEqual(table);
        expect(saved.recovery?.malformedViews?.projectTimeline).toEqual(timeline);
      }
    },
  );

  it('retries a rejected collapse save without losing either view or unknown state', async () => {
    const port = memoryPort(
      markedStatic(),
      stateEnvelope({
        projects: { table: { ...DEFAULT_SETTINGS.projects.table, futureTable: true } },
      }),
    );
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    settings.projects.table.collapsedGroups = ['["status","id:open"]'];
    const before = port.stateText;
    const write = port.state.write;
    port.state.write = async () => {
      throw new Error('disk full');
    };
    await expect(coordinator.saveViewState(settings)).rejects.toThrow('disk full');
    expect(port.stateText).toBe(before);
    port.state.write = write;
    await coordinator.saveViewState(settings);
    const loaded = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);
    expect(loaded.settings.projects.table.collapsedGroups).toEqual(['["status","id:open"]']);
    const saved = JSON.parse(port.stateText ?? '') as {
      views: { projects: { table: { futureTable: unknown } } };
    };
    expect(saved.views.projects.table.futureTable).toBe(true);
    expect(port.writes).toEqual([STATE_PATH]);
  });

  it('rebuilds missing view defaults from static configured properties without discovery', async () => {
    const data = markedStatic();
    const projects = data['projects'] as Record<string, unknown>;
    const definitions = {
      'property:Novel': { type: 'text', presets: [{ value: 'one', displayName: 'First' }] },
    };
    projects['propertyDefinitions'] = definitions;
    projects['propertyDefinitionsVersion'] = 1;
    const port = memoryPort(data, undefined);
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(settings.projects.propertyDefinitions).toEqual(definitions);
    expect(settings.projects.table.columns).toContainEqual({ id: 'property:Novel', visible: true });
    expect(port.writes).toEqual([]);
    await coordinator.saveViewState(settings);
    expect(port.staticData).toEqual(data);
    const reloaded = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);
    expect(reloaded.settings.projects.propertyDefinitions).toEqual(definitions);
  });

  it('retains recognized column order and visibility without appending configured properties', async () => {
    const data = markedStatic();
    (data['projects'] as Record<string, unknown>)['propertyDefinitions'] = {
      'property:Novel': { type: 'text' },
      'property:Absent': { type: 'number' },
    };
    const columns = [
      { id: 'name', visible: true },
      { id: 'property:Novel', visible: false },
      { id: 'end', visible: false },
      { id: 'status', visible: true },
      { id: 'progress', visible: true },
      { id: 'tracked', visible: false },
      { id: 'start', visible: true },
    ];
    const port = memoryPort(data, stateEnvelope({ projects: { table: { columns } } }));
    const { settings } = await new SettingsPersistenceCoordinator(port).loadSettings(
      DEFAULT_SETTINGS,
    );
    expect(settings.projects.table.columns).toEqual(columns);
    expect(port.writes).toEqual([]);
  });

  it.each(['{bad json', JSON.stringify({ schemaVersion: 99, views: {} })])(
    'uses configured temporary defaults without replacing unavailable state %s',
    async (raw) => {
      const data = markedStatic();
      (data['projects'] as Record<string, unknown>)['propertyDefinitions'] = {
        'property:Novel': { type: 'text' },
      };
      const port = memoryPort(data, undefined);
      port.stateText = raw;
      const coordinator = new SettingsPersistenceCoordinator(port);
      const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
      expect(settings.projects.table.columns).toContainEqual({
        id: 'property:Novel',
        visible: true,
      });
      const refusal = coordinator.saveViewState(settings);
      await expect(refusal).rejects.toThrow('suspended');
      await expect(refusal).rejects.toBeInstanceOf(ViewStateWritesSuspendedError);
      expect(port.stateText).toBe(raw);
      expect(port.writes).toEqual([]);
    },
  );

  it('keeps static deletion authoritative when view cleanup fails and retries after reload', async () => {
    const data = markedStatic();
    const rawProjects = data['projects'] as Record<string, unknown>;
    rawProjects['propertyDefinitions'] = {
      'property:Removed': { type: 'text', presets: [{ value: 'one' }] },
    };
    const table = structuredClone(DEFAULT_SETTINGS.projects.table);
    table.columns.push({ id: 'property:REMOVED', visible: true });
    table.groupBy = 'property:Removed';
    table.sortBy = { field: 'property:removed', dir: 'desc' };
    const kanban = buildDefaultProjectKanbanSettings(table);
    kanban.fields.push({ id: 'property:Removed', visible: true });
    const timeline = buildDefaultProjectTimelineSettings(table);
    timeline.fields?.push({ id: 'property:removed', visible: true });
    const port = memoryPort(
      data,
      stateEnvelope({ projects: { table, kanban, timeline, future: { keep: true } } }),
    );
    const rawState = port.stateText;
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(removeConfiguredProjectProperty(settings.projects, 'property:removed')).toBe(true);
    expect(settings.projects.kanban?.groupBy).toBe('status');
    expect(settings.projects.timeline?.sortBy).toEqual({ field: 'start', dir: 'asc' });
    await coordinator.saveSettings(settings);
    const write = port.state.write;
    port.state.write = vi.fn().mockRejectedValue(new Error('disk full'));
    await expect(coordinator.saveViewState(settings)).rejects.toThrow('disk full');
    expect(port.stateText).toBe(rawState);
    const reloader = new SettingsPersistenceCoordinator(port);
    const { settings: reloaded } = await reloader.loadSettings(DEFAULT_SETTINGS);
    await initializeProjectPropertyDefinitions({
      projects: reloaded.projects,
      catalog: {
        list: () => [{ name: 'Removed', type: 'text' }],
        inspect: () => ({ kind: 'unavailable' }),
        values: () => [],
        onChange: () => () => {},
      },
      save: () => reloader.saveSettings(reloaded),
    });
    expect(reloaded.projects.propertyDefinitions).toEqual({});
    expect(reloaded.projects.propertyDefinitionsVersion).toBe(1);
    expect(
      buildConfiguredProjectFieldCatalog(reloaded.projects).some(
        ({ id }) => id === 'property:Removed',
      ),
    ).toBe(false);
    expect(port.stateText).toBe(rawState);
    port.state.write = write;
    await coordinator.saveViewState(settings);
    const saved = JSON.parse(port.stateText ?? '') as {
      views: { projects: { table: { columns: Array<{ id: string }> }; future: unknown } };
    };
    expect(saved.views.projects.table.columns.some(({ id }) => id === 'property:REMOVED')).toBe(
      false,
    );
    expect(saved.views.projects.future).toEqual({ keep: true });
  });

  it('loads a legacy version-1 envelope without initializing Kanban preferences', async () => {
    const port = memoryPort(markedStatic(), { ...stateEnvelope(), schemaVersion: 1 });
    const coordinator = new SettingsPersistenceCoordinator(port);

    const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);
    await coordinator.saveViewState(loaded.settings);

    expect(loaded.settings.projects.kanban).toBeUndefined();
    expect(loaded.settings.projects.timeline).toBeUndefined();
    expect(loaded.settings.projects.overviewView).toBeUndefined();
    const saved = JSON.parse(port.stateText ?? '') as {
      schemaVersion: number;
      views: { projects: Record<string, unknown> };
    };
    expect(saved.schemaVersion).toBe(3);
    expect(saved.views.projects).not.toHaveProperty('kanban');
    expect(saved.views.projects).not.toHaveProperty('timeline');
    expect(saved.views.projects).not.toHaveProperty('overviewView');
  });

  it('roundtrips independent Timeline preferences and unknown nested keys', async () => {
    const timeline = buildDefaultProjectTimelineSettings(DEFAULT_SETTINGS.projects.table);
    timeline.fields = [
      { id: 'property:Priority', label: 'Urgency', visible: true, dateDisplay: 'relative' },
      { id: 'start', visible: false },
    ];
    timeline.showEmptyFields = false;
    timeline.descriptionLines = 2;
    const state = stateEnvelope({
      projects: {
        table: structuredClone(DEFAULT_SETTINGS.projects.table),
        overviewView: 'timeline',
        timeline: {
          ...timeline,
          scale: 'quarter',
          fields: timeline.fields.map((field, index) => ({
            ...field,
            ...(index === 0 ? { futureFieldOption: 'keep' } : {}),
          })),
          futureTimelineOption: { retained: true },
          sortBy: { ...timeline.sortBy, futureSortOption: 9 },
        },
      },
    });
    const port = memoryPort(markedStatic(), state);
    const coordinator = new SettingsPersistenceCoordinator(port);

    const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(loaded.settings.projects.overviewView).toBe('timeline');
    expect(loaded.settings.projects.timeline).toEqual({ ...timeline, scale: 'quarter' });
    if (loaded.settings.projects.timeline === undefined)
      throw new Error('Expected Timeline state.');
    loaded.settings.projects.timeline.progress = 'bar';
    await coordinator.saveViewState(loaded.settings);

    const saved = JSON.parse(port.stateText ?? '') as {
      views: { projects: { timeline: Record<string, unknown>; table: Record<string, unknown> } };
    };
    expect(saved.views.projects.timeline).toMatchObject({
      scale: 'quarter',
      progress: 'bar',
      fields: [
        {
          id: 'property:Priority',
          label: 'Urgency',
          visible: true,
          dateDisplay: 'relative',
          futureFieldOption: 'keep',
        },
        { id: 'start', visible: false },
      ],
      showEmptyFields: false,
      descriptionLines: 2,
      futureTimelineOption: { retained: true },
      sortBy: { field: 'start', dir: 'asc', futureSortOption: 9 },
    });
    expect(saved.views.projects.table).toEqual(DEFAULT_SETTINGS.projects.table);
  });

  it('retains malformed Timeline state for recovery while using safe values', async () => {
    const malformedTimeline = {
      scale: 'century',
      fields: [{ id: '', visible: true }],
      showEmptyFields: 'sometimes',
      descriptionLines: 3,
      showMetadata: 'sometimes',
      progress: 'circle',
      showUnscheduled: null,
      groupBy: 42,
      sortBy: { field: 42, dir: 'sideways' },
      hiddenStatuses: ['id:done', 9],
    };
    const state = stateEnvelope({
      projects: {
        table: structuredClone(DEFAULT_SETTINGS.projects.table),
        overviewView: 'timeline',
        timeline: malformedTimeline,
      },
    });
    const port = memoryPort(markedStatic(), state);
    const coordinator = new SettingsPersistenceCoordinator(port);

    const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);
    await coordinator.saveViewState(loaded.settings);

    expect(loaded.settings.projects.timeline).toEqual({
      ...buildDefaultProjectTimelineSettings(DEFAULT_SETTINGS.projects.table),
      hiddenStatuses: ['id:done'],
    });
    const saved = JSON.parse(port.stateText ?? '') as {
      recovery: { malformedViews: { projectTimeline: unknown } };
    };
    expect(saved.recovery.malformedViews.projectTimeline).toEqual(malformedTimeline);
  });

  it('roundtrips initialized Kanban preferences and unknown nested keys', async () => {
    const kanban = buildDefaultProjectKanbanSettings(DEFAULT_SETTINGS.projects.table);
    kanban.fields = [{ id: 'start', visible: true }];
    const state = stateEnvelope({
      projects: {
        table: structuredClone(DEFAULT_SETTINGS.projects.table),
        overviewView: 'kanban',
        kanban: {
          ...kanban,
          futureBoardOption: { retained: true },
          fields: [{ ...kanban.fields[0], futureFieldOption: 'keep' }],
          sortBy: { ...kanban.sortBy, futureSortOption: 7 },
        },
      },
    });
    const port = memoryPort(markedStatic(), state);
    const coordinator = new SettingsPersistenceCoordinator(port);

    const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(loaded.settings.projects.overviewView).toBe('kanban');
    expect(loaded.settings.projects.kanban).toEqual(kanban);
    if (loaded.settings.projects.kanban === undefined) throw new Error('Expected Kanban state.');
    loaded.settings.projects.kanban.descriptionLines = 'full';
    await coordinator.saveViewState(loaded.settings);

    const saved = JSON.parse(port.stateText ?? '') as {
      views: {
        projects: {
          overviewView: string;
          kanban: Record<string, unknown> & {
            fields: Array<Record<string, unknown>>;
            sortBy: Record<string, unknown>;
          };
        };
      };
    };
    expect(saved.views.projects.overviewView).toBe('kanban');
    expect(saved.views.projects.kanban).toMatchObject({
      descriptionLines: 'full',
      futureBoardOption: { retained: true },
    });
    expect(saved.views.projects.kanban.fields[0]).toEqual({
      id: 'start',
      visible: true,
      futureFieldOption: 'keep',
    });
    expect(saved.views.projects.kanban.sortBy).toEqual({
      field: 'start',
      dir: 'asc',
      futureSortOption: 7,
    });

    const reloaded = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);
    expect(reloaded.settings.projects.kanban?.descriptionLines).toBe('full');
  });

  it('moves legacy static Kanban preferences into version-2 view state', async () => {
    const raw = legacySettings();
    const projects = raw['projects'] as Record<string, unknown>;
    projects['overviewView'] = 'kanban';
    projects['kanban'] = buildDefaultProjectKanbanSettings(DEFAULT_SETTINGS.projects.table);
    const port = memoryPort(raw, undefined);

    const loaded = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);

    expect(loaded.settings.projects.overviewView).toBe('kanban');
    expect(loaded.settings.projects.kanban).toEqual(
      buildDefaultProjectKanbanSettings(DEFAULT_SETTINGS.projects.table),
    );
    expect((port.staticData as { projects: Record<string, unknown> }).projects).not.toHaveProperty(
      'kanban',
    );
    const saved = JSON.parse(port.stateText ?? '') as {
      schemaVersion: number;
      views: { projects: Record<string, unknown> };
    };
    expect(saved.schemaVersion).toBe(3);
    expect(saved.views.projects).toMatchObject({ overviewView: 'kanban', kanban: {} });
  });

  it('retains malformed Kanban payloads in recovery while using safe runtime values', async () => {
    const malformedKanban = {
      fields: [null, { id: 'start', visible: 'yes', future: 'keep' }],
      showEmptyFields: 'sometimes',
      descriptionLines: 7,
      progress: 'circle',
      showEmptyProgress: null,
      emptyColumns: 'hidden',
      groupBy: 42,
      sortBy: { field: 42, dir: 'sideways' },
      hiddenStatuses: ['id:done', 9],
      collapsedColumns: 'planned',
      manualOrder: { 'id:planned': 'not paths' },
    };
    const state = stateEnvelope({
      projects: {
        table: structuredClone(DEFAULT_SETTINGS.projects.table),
        overviewView: 'cards',
        kanban: malformedKanban,
      },
    });
    const port = memoryPort(markedStatic(), state);
    const coordinator = new SettingsPersistenceCoordinator(port);

    const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);
    await coordinator.saveViewState(loaded.settings);

    expect(loaded.notices).toContain(
      'Saved view preferences contained invalid values. Safe defaults were used and the original values were retained for recovery.',
    );
    expect(loaded.settings.projects.overviewView).toBeUndefined();
    expect(loaded.settings.projects.kanban).toEqual({
      ...buildDefaultProjectKanbanSettings(DEFAULT_SETTINGS.projects.table),
      fields: [{ id: 'start', visible: true }],
      hiddenStatuses: ['id:done'],
    });
    const saved = JSON.parse(port.stateText ?? '') as {
      recovery: {
        malformedViews: {
          projectKanban: unknown;
          projectOverviewView: unknown;
        };
      };
    };
    expect(saved.recovery.malformedViews.projectKanban).toEqual(malformedKanban);
    expect(saved.recovery.malformedViews.projectOverviewView).toBe('cards');
  });

  it('loads column alignment and removes its saved key when reset to left', async () => {
    const state = stateEnvelope();
    const views = state['views'] as Record<string, unknown>;
    const projects = views['projects'] as Record<string, unknown>;
    const table = projects['table'] as Record<string, unknown>;
    const columns = table['columns'] as Array<Record<string, unknown>>;
    const status = expectDefined(columns.find(({ id }) => id === 'status'));
    status['alignment'] = 'center';
    status['futureColumnOption'] = 'keep';
    const port = memoryPort(markedStatic(), state);
    const coordinator = new SettingsPersistenceCoordinator(port);

    const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);
    const loadedStatus = expectDefined(
      loaded.settings.projects.table.columns.find(({ id }) => id === 'status'),
    );
    expect(loadedStatus.alignment).toBe('center');
    delete loadedStatus.alignment;
    await coordinator.saveViewState(loaded.settings);

    const saved = JSON.parse(port.stateText ?? '') as {
      views: { projects: { table: { columns: Array<Record<string, unknown>> } } };
    };
    expect(
      expectDefined(saved.views.projects.table.columns.find(({ id }) => id === 'status')),
    ).toEqual({ id: 'status', visible: true, futureColumnOption: 'keep' });
  });

  it('roundtrips the old relative date display and preserves a missing Pretty default', async () => {
    const state = stateEnvelope();
    const views = state['views'] as Record<string, unknown>;
    const projects = views['projects'] as Record<string, unknown>;
    const table = projects['table'] as Record<string, unknown>;
    const columns = table['columns'] as Array<Record<string, unknown>>;
    const start = expectDefined(columns.find(({ id }) => id === 'start'));
    start['dateDisplay'] = 'relative';
    start['futureColumnOption'] = 'keep';
    const port = memoryPort(markedStatic(), state);
    const coordinator = new SettingsPersistenceCoordinator(port);

    const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);
    const loadedStart = expectDefined(
      loaded.settings.projects.table.columns.find(({ id }) => id === 'start'),
    );
    expect(loadedStart.dateDisplay).toBe('relative');
    delete loadedStart.dateDisplay;
    await coordinator.saveViewState(loaded.settings);

    const saved = JSON.parse(port.stateText ?? '') as {
      views: { projects: { table: { columns: Array<Record<string, unknown>> } } };
    };
    expect(
      expectDefined(saved.views.projects.table.columns.find(({ id }) => id === 'start')),
    ).toEqual({ id: 'start', visible: true, futureColumnOption: 'keep' });
  });

  it('roundtrips explicit Pretty and Raw modes for table columns and Kanban fields', async () => {
    const table = structuredClone(DEFAULT_SETTINGS.projects.table) as unknown as Record<
      string,
      unknown
    >;
    const columns = table['columns'] as Array<Record<string, unknown>>;
    expectDefined(columns.find(({ id }) => id === 'start'))['dateDisplay'] = 'pretty';
    expectDefined(columns.find(({ id }) => id === 'end'))['dateDisplay'] = 'raw';
    const kanban = buildDefaultProjectKanbanSettings(DEFAULT_SETTINGS.projects.table);
    const state = stateEnvelope({
      projects: {
        table,
        kanban: {
          ...kanban,
          fields: [
            { id: 'start', visible: true, dateDisplay: 'raw' },
            { id: 'end', visible: true, dateDisplay: 'pretty' },
          ],
        },
      },
    });
    const port = memoryPort(markedStatic(), state);
    const coordinator = new SettingsPersistenceCoordinator(port);

    const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);

    expect(loaded.settings.projects.table.columns.find(({ id }) => id === 'start')).toMatchObject({
      dateDisplay: 'pretty',
    });
    expect(loaded.settings.projects.table.columns.find(({ id }) => id === 'end')).toMatchObject({
      dateDisplay: 'raw',
    });
    expect(loaded.settings.projects.kanban?.fields).toEqual([
      { id: 'start', visible: true, dateDisplay: 'raw' },
      { id: 'end', visible: true, dateDisplay: 'pretty' },
    ]);
    await coordinator.saveViewState(loaded.settings);

    const saved = JSON.parse(port.stateText ?? '') as {
      views: {
        projects: {
          table: { columns: Array<Record<string, unknown>> };
          kanban: { fields: Array<Record<string, unknown>> };
        };
      };
    };
    expect(saved.views.projects.table.columns.find(({ id }) => id === 'start')).toMatchObject({
      dateDisplay: 'pretty',
    });
    expect(saved.views.projects.table.columns.find(({ id }) => id === 'end')).toMatchObject({
      dateDisplay: 'raw',
    });
    expect(saved.views.projects.kanban.fields).toEqual([
      { id: 'start', visible: true, dateDisplay: 'raw' },
      { id: 'end', visible: true, dateDisplay: 'pretty' },
    ]);
  });

  it('roundtrips table presentation and removes cleared optional keys without losing extensions', async () => {
    const table = structuredClone(DEFAULT_SETTINGS.projects.table) as unknown as Record<
      string,
      unknown
    >;
    table['progress'] = 'bar';
    table['dateDisplay'] = 'relative';
    table['futurePresentation'] = { retained: true };
    const port = memoryPort(markedStatic(), stateEnvelope({ projects: { table } }));
    const coordinator = new SettingsPersistenceCoordinator(port);

    const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);

    expect(loaded.settings.projects.table.progress).toBe('bar');
    expect(loaded.settings.projects.table.dateDisplay).toBe('relative');
    delete loaded.settings.projects.table.progress;
    delete loaded.settings.projects.table.dateDisplay;
    await coordinator.saveViewState(loaded.settings);

    const saved = JSON.parse(port.stateText ?? '') as {
      views: { projects: { table: Record<string, unknown> } };
    };
    expect(saved.views.projects.table).not.toHaveProperty('progress');
    expect(saved.views.projects.table).not.toHaveProperty('dateDisplay');
    expect(saved.views.projects.table['futurePresentation']).toEqual({ retained: true });
  });

  it('recovers malformed table presentation while loading safe defaults', async () => {
    const malformedTable = {
      ...structuredClone(DEFAULT_SETTINGS.projects.table),
      progress: 'hidden',
      dateDisplay: 'timezone',
      futurePresentation: 'keep',
    };
    const port = memoryPort(markedStatic(), stateEnvelope({ projects: { table: malformedTable } }));
    const coordinator = new SettingsPersistenceCoordinator(port);

    const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);
    await coordinator.saveViewState(loaded.settings);

    expect(loaded.notices).toContain(
      'Saved view preferences contained invalid values. Safe defaults were used and the original values were retained for recovery.',
    );
    expect(loaded.settings.projects.table.progress).toBeUndefined();
    expect(loaded.settings.projects.table.dateDisplay).toBeUndefined();
    const saved = JSON.parse(port.stateText ?? '') as {
      views: { projects: { table: Record<string, unknown> } };
      recovery: { malformedViews: { projectTable: unknown } };
    };
    expect(saved.views.projects.table).not.toHaveProperty('progress');
    expect(saved.views.projects.table).not.toHaveProperty('dateDisplay');
    expect(saved.views.projects.table['futurePresentation']).toBe('keep');
    expect(saved.recovery.malformedViews.projectTable).toEqual(malformedTable);
  });

  it('loads extensions roundtripped by the cc84b5d serializer without losing raw values', async () => {
    expect(priorSerializerFixture.provenance.serializerCommit).toBe(
      'cc84b5d879d6085c505e12313ed5b073f43a5eb2',
    );
    const port = memoryPort(
      priorSerializerFixture.staticData,
      JSON.parse(priorSerializerFixture.stateText) as unknown,
    );
    const coordinator = new SettingsPersistenceCoordinator(port);

    const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);
    const loadedProjects = loaded.settings.projects as unknown as Record<string, unknown>;
    expect(loadedProjects['propertyDefinitions']).toEqual({
      'property:Effort': {
        type: 'text',
        presetsEnabled: true,
        presets: [
          {
            value: 'raw/value',
            displayName: 'Shown value',
            display: 'badge',
            color: '#123456',
            futurePresetOption: { exact: ['nested', 7] },
          },
        ],
        futureDefinitionOption: { exact: ['keep', { nested: true }] },
      },
    });
    expect(loadedProjects['statuses']).toEqual([
      {
        id: 'status-active-raw-01',
        name: 'in progress / raw',
        color: '#654321',
        onLeftPanel: true,
        displayName: 'In progress',
        display: 'text',
        futureStatusOption: { exact: ['keep', 9] },
      },
    ]);

    loaded.settings.taskPrefix = '#current-roundtrip';
    await coordinator.saveSettings(loaded.settings);

    const savedProjects = (port.staticData as Record<string, unknown>)['projects'] as Record<
      string,
      unknown
    >;
    expect(savedProjects['propertyDefinitions']).toEqual(loadedProjects['propertyDefinitions']);
    expect(savedProjects['statuses']).toEqual(loadedProjects['statuses']);
  });

  it('loads and saves dot presentations without changing status or preset order', async () => {
    const staticData = markedStatic();
    const projects = staticData['projects'] as Record<string, unknown>;
    const statuses = [
      { id: 'planned', name: 'planned', display: 'dot', onLeftPanel: true },
      { id: 'active', name: 'active', display: 'badge', onLeftPanel: false },
    ];
    const definitions = {
      'property:Priority': {
        type: 'text',
        presets: [
          { value: 'medium', display: 'dot' },
          { value: 'high', display: 'text' },
        ],
      },
    };
    projects['statuses'] = structuredClone(statuses);
    projects['defaultStatusId'] = 'planned';
    projects['propertyDefinitions'] = structuredClone(definitions);
    const port = memoryPort(staticData, stateEnvelope());
    const coordinator = new SettingsPersistenceCoordinator(port);

    const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);

    expect(loaded.notices).toEqual([]);
    expect(loaded.settings.projects.statuses).toEqual(statuses);
    expect(loaded.settings.projects.propertyDefinitions).toEqual(definitions);
    await coordinator.saveSettings(loaded.settings);
    const savedProjects = (port.staticData as Record<string, unknown>)['projects'] as Record<
      string,
      unknown
    >;
    expect(savedProjects['statuses']).toEqual(statuses);
    expect(savedProjects['propertyDefinitions']).toEqual(definitions);
  });

  it('partitions populated legacy view state, verifies it, then removes it from static data', async () => {
    const originalRawData = legacySettings({
      taskPrefix: '#custom',
      listViewStates: {
        today: {
          groupBy: 'priority',
          sortBy: { field: 'title', dir: 'desc' },
          filters: [],
          show: 'completed',
          pluginExtra: { retained: true },
        },
      },
      sectionCollapse: { pinned: true, projects: false, tags: true },
      unknownStatic: { retained: true },
    });
    const projects = originalRawData['projects'] as Record<string, unknown>;
    projects['staticExtra'] = 'keep';
    projects['statusMigration'] = { issue: 'retained-evidence' };
    const table = projects['table'] as Record<string, unknown>;
    table['futureTableOption'] = 7;
    const columns = table['columns'] as Array<Record<string, unknown>>;
    const firstColumn = columns[0];
    if (firstColumn === undefined) throw new Error('Expected the default Name column.');
    firstColumn['label'] = 'Project title';
    firstColumn['width'] = 222;
    firstColumn['futureColumnOption'] = 'keep';
    const endColumn = columns.find((column) => column['id'] === 'end');
    if (endColumn === undefined) throw new Error('Expected the default End column.');
    table['columns'] = [
      firstColumn,
      endColumn,
      ...columns.slice(1).filter((column) => column !== endColumn),
    ];
    const port = memoryPort(originalRawData, undefined);
    const coordinator = new SettingsPersistenceCoordinator(port);

    const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);

    expect(loaded.settings.taskPrefix).toBe('#custom');
    expect(loaded.settings.listViewStates?.['today']?.statusGroups).toEqual(['done', 'cancelled']);
    expect(loaded.settings.sectionCollapse).toEqual({ pinned: true, projects: false, tags: true });
    expect(loaded.settings.projects.table.columns.slice(0, 2)).toMatchObject([
      { id: 'name', label: 'Project title', width: 222 },
      { id: 'end' },
    ]);
    expect(port.writes).toEqual([STATE_PATH, 'data.json']);
    const stateRead = port.state.read;
    expect(stateRead).toHaveBeenCalledWith(STATE_PATH);
    const savedState = JSON.parse(port.stateText ?? '') as Record<string, unknown>;
    expect(savedState['recovery']).toEqual({ preSplitData: originalRawData });
    expect(savedState).toMatchObject({
      schemaVersion: 3,
      views: {
        listViewStates: { today: { pluginExtra: { retained: true } } },
        projects: {
          table: {
            futureTableOption: 7,
          },
        },
      },
    });
    const savedColumns = (
      ((savedState['views'] as Record<string, unknown>)['projects'] as Record<string, unknown>)[
        'table'
      ] as Record<string, unknown>
    )['columns'] as Array<Record<string, unknown>>;
    expect(savedColumns[0]).toMatchObject({ id: 'name', futureColumnOption: 'keep' });
    const staticData = port.staticData as Record<string, unknown>;
    expect(staticData['listViewStates']).toBeUndefined();
    expect(staticData['sectionCollapse']).toBeUndefined();
    expect((staticData['projects'] as Record<string, unknown>)['table']).toBeUndefined();
    expect(staticData['unknownStatic']).toEqual({ retained: true });
    expect((staticData['projects'] as Record<string, unknown>)['staticExtra']).toBe('keep');
    expect((staticData['projects'] as Record<string, unknown>)['statusMigration']).toEqual({
      issue: 'retained-evidence',
    });
    expect(staticData[STATIC_SAVED_VIEW_STATE_MARKER]).toBe(3);
  });

  it('uses recognized state instead of stale legacy fields and retries static cleanup', async () => {
    const raw = legacySettings({
      listViewStates: {
        today: {
          groupBy: 'tag',
          sortBy: { field: 'tag', dir: 'asc' },
          filters: [],
        },
      },
      sectionCollapse: { pinned: true, projects: true, tags: true },
    });
    const port = memoryPort(
      raw,
      stateEnvelope({
        listViewStates: {
          today: {
            groupBy: 'status',
            sortBy: { field: 'status', dir: 'desc' },
            filters: [],
          },
        },
        sectionCollapse: { pinned: false, projects: false, tags: false },
      }),
    );

    const loaded = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);

    expect(loaded.settings.listViewStates?.['today']?.groupBy).toBe('status');
    expect(loaded.settings.sectionCollapse).toEqual({
      pinned: false,
      projects: false,
      tags: false,
    });
    expect(port.writes).toEqual(['data.json']);
  });

  it('uses fresh view defaults when state is missing after the static marker', async () => {
    const staleLegacy = markedStatic({
      listViewStates: {
        today: {
          groupBy: 'tag',
          sortBy: { field: 'tag', dir: 'asc' },
          filters: [],
        },
      },
      sectionCollapse: { pinned: true, projects: true, tags: true },
    });
    const port = memoryPort(staleLegacy, undefined);

    const loaded = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);

    expect(loaded.settings.listViewStates).toBeUndefined();
    expect(loaded.settings.sectionCollapse).toEqual(DEFAULT_SETTINGS.sectionCollapse);
    expect(loaded.settings.projects.table).toEqual(DEFAULT_SETTINGS.projects.table);
    expect(port.writes).toEqual([]);
  });

  it.each([
    ['corrupt', '{bad json'],
    ['future', JSON.stringify({ schemaVersion: 99, views: {} })],
  ])('preserves %s state bytes and suspends state writes', async (_label, stateText) => {
    const port = memoryPort(markedStatic(), undefined);
    port.stateText = stateText;
    const coordinator = new SettingsPersistenceCoordinator(port);

    const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);
    loaded.settings.sectionCollapse.tags = true;

    expect(loaded.issues).toHaveLength(1);
    const refusal = coordinator.saveViewState(loaded.settings);
    await expect(refusal).rejects.toThrow(/suspended/u);
    await expect(refusal).rejects.toBeInstanceOf(ViewStateWritesSuspendedError);
    loaded.settings.taskPrefix = '#static-still-writable';
    await expect(coordinator.saveSettings(loaded.settings)).resolves.toBeUndefined();
    expect(port.stateText).toBe(stateText);
    expect((port.staticData as Record<string, unknown>)['taskPrefix']).toBe(
      '#static-still-writable',
    );
    expect(port.writes).toEqual(['data.json']);
  });

  it('loads marked views with one adapter read and no existence probe', async () => {
    const port = memoryPort(
      markedStatic(),
      stateEnvelope({
        sectionCollapse: { pinned: true, projects: false, tags: true },
      }),
    );
    const loaded = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);
    expect(loaded.settings.sectionCollapse.tags).toBe(true);
    expect(port.state.read).toHaveBeenCalledExactlyOnceWith(STATE_PATH);
    expect(port.state.exists).not.toHaveBeenCalled();
    expect(port.writes).toEqual([]);
  });

  it('suspends writes if the host cannot establish whether marked state is missing', async () => {
    const port = memoryPort(markedStatic(), undefined);
    vi.mocked(port.state.exists).mockRejectedValue(new Error('offline'));
    const coordinator = new SettingsPersistenceCoordinator(port);
    const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(loaded.issues).toHaveLength(1);
    await expect(coordinator.saveViewState(loaded.settings)).rejects.toBeInstanceOf(
      ViewStateWritesSuspendedError,
    );
    expect(port.writes).toEqual([]);
  });

  it('treats an adapter read failure as unreadable state rather than absence', async () => {
    const port = memoryPort(markedStatic(), stateEnvelope());
    port.state.read = vi.fn().mockRejectedValue(new Error('permission denied'));
    const coordinator = new SettingsPersistenceCoordinator(port);

    const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);

    expect(loaded.issues[0]?.message).toMatch(/read saved view state/u);
    const refusal = coordinator.saveViewState(loaded.settings);
    await expect(refusal).rejects.toThrow(/suspended/u);
    await expect(refusal).rejects.toBeInstanceOf(ViewStateWritesSuspendedError);
    expect(port.writes).toEqual([]);
  });

  it.each(['corrupt', 'future', 'read'] as const)(
    'preserves unmarked legacy views when %s state is unavailable during a later static save',
    async (failure) => {
      const legacy = legacySettings({
        taskPrefix: '#before',
        listViewStates: {
          today: {
            groupBy: 'tag',
            sortBy: { field: 'title', dir: 'desc' },
            filters: [],
            futureListOption: 'retain',
          },
        },
        sectionCollapse: { pinned: true, projects: false, tags: true },
      });
      const legacyProjects = legacy['projects'] as Record<string, unknown>;
      const legacyTable = legacyProjects['table'] as Record<string, unknown>;
      legacyTable['futureTableOption'] = { retain: true };
      const original = structuredClone(legacy);
      const port = memoryPort(legacy, stateEnvelope());
      if (failure === 'corrupt') port.stateText = '{bad json';
      if (failure === 'future') {
        port.stateText = JSON.stringify({ schemaVersion: 99, views: {} });
      }
      if (failure === 'read') {
        port.state.read = vi.fn().mockRejectedValue(new Error('permission denied'));
      }
      const originalStateText = port.stateText;
      const coordinator = new SettingsPersistenceCoordinator(port);

      const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);
      loaded.settings.taskPrefix = '#after';
      await coordinator.saveSettings(loaded.settings);

      const saved = port.staticData as Record<string, unknown>;
      expect(saved['taskPrefix']).toBe('#after');
      expect(saved['listViewStates']).toEqual(original['listViewStates']);
      expect(saved['sectionCollapse']).toEqual(original['sectionCollapse']);
      expect((saved['projects'] as Record<string, unknown>)['table']).toEqual(
        (original['projects'] as Record<string, unknown>)['table'],
      );
      expect(saved).not.toHaveProperty(STATIC_SAVED_VIEW_STATE_MARKER);
      expect(port.stateText).toBe(originalStateText);
      expect(port.writes).toEqual(['data.json']);
    },
  );

  it('does not overwrite unreadable static settings with defaults', async () => {
    const port = memoryPort(undefined, undefined);
    port.loadStatic = vi.fn().mockRejectedValue(new Error('invalid data.json'));

    await expect(
      new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS),
    ).rejects.toThrow(/read static plugin settings/u);

    const saveStatic = port.saveStatic;
    const stateWrite = port.state.write;
    expect(saveStatic).not.toHaveBeenCalled();
    expect(stateWrite).not.toHaveBeenCalled();
  });

  it.each(['write', 'verify'] as const)(
    'leaves legacy static data untouched when the initial state %s fails',
    async (failure) => {
      const originalRawData = legacySettings({
        listViewStates: {
          inbox: {
            groupBy: 'none',
            sortBy: { field: 'date', dir: 'asc' },
            filters: [],
          },
        },
      });
      const port = memoryPort(originalRawData, undefined);
      if (failure === 'write') {
        port.state.write = vi.fn().mockRejectedValue(new Error('disk full'));
      } else {
        port.state.read = vi.fn(async () => '{"different":true}');
      }

      await expect(
        new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS),
      ).rejects.toThrow(failure === 'write' ? /disk full/u : /verify/u);

      expect(port.staticData).toEqual(originalRawData);
      const saveStatic = port.saveStatic;
      expect(saveStatic).not.toHaveBeenCalled();
    },
  );

  it('carries the tracked sort field through a load and save round trip', async () => {
    const port = memoryPort(
      markedStatic(),
      stateEnvelope({
        listViewStates: {
          today: { groupBy: 'none', sortBy: { field: 'tracked', dir: 'desc' }, filters: [] },
        },
      }),
    );
    const coordinator = new SettingsPersistenceCoordinator(port);

    const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);

    expect(loaded.notices).toEqual([]);
    expect(loaded.settings.listViewStates?.['today']?.sortBy).toEqual({
      field: 'tracked',
      dir: 'desc',
    });

    await coordinator.saveViewState(loaded.settings);

    expect(JSON.parse(port.stateText ?? '')).toMatchObject({
      views: {
        listViewStates: { today: { sortBy: { field: 'tracked', dir: 'desc' } } },
      },
    });
  });

  it('keeps malformed nested entries in recovery while loading safe defaults', async () => {
    const malformedState = stateEnvelope({
      listViewStates: {
        today: 'broken',
        upcoming: {
          groupBy: 42,
          sortBy: { field: 'when', dir: 'sideways' },
          filters: 'broken filters',
        },
      },
      sectionCollapse: 'broken collapse',
      projects: {
        table: {
          ...structuredClone(DEFAULT_SETTINGS.projects.table),
          showDescription: 'sometimes',
          sortBy: { field: 42, dir: 'sideways' },
          columns: [null, { id: 'name', visible: 'yes', width: -5, future: 'keep' }],
        },
      },
    });
    const port = memoryPort(markedStatic(), malformedState);
    const coordinator = new SettingsPersistenceCoordinator(port);

    const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);
    await coordinator.saveViewState(loaded.settings);

    expect(loaded.notices).toContain(
      'Saved view preferences contained invalid values. Safe defaults were used and the original values were retained for recovery.',
    );
    expect(loaded.settings.listViewStates).toEqual({});
    expect(loaded.settings.projects.table.columns[0]?.id).toBe('name');
    expect(loaded.settings.projects.table.showDescription).toBe(true);
    const saved = JSON.parse(port.stateText ?? '') as {
      recovery: unknown;
      views: { projects: { table: { columns: unknown[] } } };
    };
    expect(saved).toMatchObject({
      recovery: {
        malformedViews: {
          listViewStates: {
            today: 'broken',
            upcoming: {
              groupBy: 42,
              sortBy: { field: 'when', dir: 'sideways' },
              filters: 'broken filters',
            },
          },
          sectionCollapse: 'broken collapse',
          projectTableColumns: [null, { id: 'name', visible: 'yes', width: -5, future: 'keep' }],
        },
      },
    });
    const recovery = saved.recovery as {
      malformedViews: { projectTable: Record<string, unknown> };
    };
    expect(recovery.malformedViews.projectTable).toMatchObject({
      showDescription: 'sometimes',
      sortBy: { field: 42, dir: 'sideways' },
    });
    expect(
      (
        JSON.parse(port.stateText ?? '') as {
          views: { projects: { table: { showDescription: unknown } } };
        }
      ).views.projects.table.showDescription,
    ).toBe(true);
    expect(saved.views.projects.table.columns).not.toContain(null);
    expect(saved.views.projects.table.columns[0]).toMatchObject({ id: 'name', future: 'keep' });
  });
});

describe('portable desktop MCP preferences', () => {
  const enabled = { enabled: true, port: 27124, authorization: true };
  const disabled = { enabled: false, port: 29000, authorization: false };

  it('keeps a synced desktop policy on a phone view save and rejects stale policy edits', async () => {
    const port = memoryPort(markedStatic(), {
      ...stateEnvelope(),
      mcp: { desktop: { ...enabled, authorization: false }, extra: 2 },
    });
    const phone = new SettingsPersistenceCoordinator(port);
    const desktop = new SettingsPersistenceCoordinator(port);
    const { settings } = await phone.loadSettings(DEFAULT_SETTINGS);
    await desktop.loadSettings(DEFAULT_SETTINGS);
    await desktop.saveDesktopMcp(disabled);
    settings.sectionCollapse.tags = true;
    await phone.saveViewState(settings);
    expect(JSON.parse(expectDefined(port.stateText))).toMatchObject({
      mcp: { desktop: disabled, extra: 2 },
      views: { sectionCollapse: { tags: true } },
    });
    await expect(phone.saveDesktopMcp({ ...enabled, port: 31111 })).rejects.toThrow(/reload/iu);
    await desktop.saveDesktopMcp(enabled);
    expect(JSON.parse(expectDefined(port.stateText))).toMatchObject({
      mcp: { desktop: enabled },
      views: { sectionCollapse: { tags: true } },
    });
  });

  it('honors deletion of synced preferences and stops on a newly incompatible envelope', async () => {
    const port = memoryPort(markedStatic(), { ...stateEnvelope(), mcp: { desktop: enabled } });
    const local = new SettingsPersistenceCoordinator(port);
    const { settings } = await local.loadSettings(DEFAULT_SETTINGS);
    port.stateText = JSON.stringify({ ...stateEnvelope(), remote: 3 });
    settings.sectionCollapse.tags = true;
    await local.saveViewState(settings);
    expect(JSON.parse(expectDefined(port.stateText))).not.toHaveProperty('mcp');
    expect(JSON.parse(expectDefined(port.stateText))).toHaveProperty('remote', 3);
    const newer = JSON.stringify({ schemaVersion: 99, views: {} });
    port.stateText = newer;
    settings.sectionCollapse.tags = false;
    await expect(local.saveViewState(settings)).rejects.toThrow();
    await expect(local.saveDesktopMcp(disabled)).rejects.toThrow();
    expect(port.stateText).toBe(newer);
  });

  it('keeps preferences in state.json and preserves other platforms, extensions and views', async () => {
    const stored = {
      ...stateEnvelope({ futureView: { keep: true } }),
      mcp: { desktop: { ...disabled, extension: 4 }, mobile: { enabled: false }, future: 5 },
      recovery: { original: 6 },
    };
    const port = memoryPort(markedStatic(), stored);
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(coordinator.readDesktopMcp()).toEqual(disabled);
    const submitted = { ...enabled, token: 'private', journal: ['device-only'] };
    const saving = coordinator.saveDesktopMcp(submitted);
    submitted.port = 12345;
    await saving;
    expect(JSON.parse(expectDefined(port.stateText))).toEqual({
      ...stored,
      mcp: { ...stored.mcp, desktop: { ...enabled, extension: 4 } },
    });
    settings.taskPrefix = '#test';
    await coordinator.saveSettings(settings);
    expect(port.staticData).not.toHaveProperty('mcp');
    const reloaded = new SettingsPersistenceCoordinator(port);
    await reloaded.loadSettings(DEFAULT_SETTINGS);
    expect(reloaded.readDesktopMcp()).toEqual(enabled);
  });

  it.each([1, 2])('does not upgrade schema %i with a desktop-only write', async (schemaVersion) => {
    const original = { schemaVersion, views: { future: 8 } };
    const port = memoryPort(
      { ...markedStatic(), savedViewStateSchemaVersion: schemaVersion },
      original,
    );
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(coordinator.readDesktopMcp()).toBeUndefined();
    await coordinator.saveDesktopMcp(enabled);
    expect(JSON.parse(expectDefined(port.stateText))).toEqual({
      ...original,
      mcp: { desktop: enabled },
    });
    expect(port.staticData).toMatchObject({ savedViewStateSchemaVersion: schemaVersion });
    await coordinator.saveViewState(settings);
    expect(JSON.parse(expectDefined(port.stateText))).toMatchObject({
      schemaVersion: 3,
      views: { future: 8 },
      mcp: { desktop: enabled },
    });
    expect(port.staticData).toMatchObject({ savedViewStateSchemaVersion: 3 });
  });

  it('keeps queued views and desktop writes in order when recreating missing state', async () => {
    const port = memoryPort(markedStatic(), undefined);
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(coordinator.readDesktopMcp()).toBeUndefined();
    const first = coordinator.saveDesktopMcp(enabled);
    settings.sectionCollapse.tags = true;
    const view = coordinator.saveViewState(settings);
    const last = coordinator.saveDesktopMcp(disabled);
    await Promise.all([first, view, last]);
    const reloaded = new SettingsPersistenceCoordinator(port);
    const loaded = await reloaded.loadSettings(DEFAULT_SETTINGS);
    expect(loaded.settings.sectionCollapse.tags).toBe(true);
    expect(reloaded.readDesktopMcp()).toEqual(disabled);
  });

  it.each(['write', 'verify', 'success'])(
    'merges only confirmed desktop changes into a queued view save (%s)',
    async (mode) => {
      const port = memoryPort(markedStatic(), { ...stateEnvelope(), mcp: { desktop: disabled } });
      const coordinator = new SettingsPersistenceCoordinator(port);
      const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
      if (mode === 'write') vi.mocked(port.state.write).mockRejectedValueOnce(new Error('disk'));
      if (mode === 'verify')
        vi.mocked(port.state.read)
          .mockResolvedValueOnce(expectDefined(port.stateText))
          .mockResolvedValueOnce('unexpected');
      const saving = coordinator.saveDesktopMcp(enabled);
      settings.sectionCollapse.pinned = true;
      const view = coordinator.saveViewState(settings);
      if (mode === 'success') await saving;
      else await expect(saving).rejects.toThrow();
      await view;
      const expected = mode === 'success' ? enabled : disabled;
      expect(coordinator.readDesktopMcp()).toEqual(expected);
      expect(JSON.parse(expectDefined(port.stateText))).toMatchObject({
        mcp: { desktop: expected },
        views: { sectionCollapse: { pinned: true } },
      });
    },
  );

  it('does not commit an earlier failed view draft while saving a desktop preference', async () => {
    const port = memoryPort(markedStatic(), stateEnvelope());
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    settings.sectionCollapse.tags = true;
    vi.mocked(port.state.write).mockRejectedValueOnce(new Error('disk'));
    const view = coordinator.saveViewState(settings);
    const saving = coordinator.saveDesktopMcp(enabled);
    await expect(view).rejects.toThrow('disk');
    await saving;
    expect(JSON.parse(expectDefined(port.stateText))).toMatchObject({
      mcp: { desktop: enabled },
      views: { sectionCollapse: { tags: false } },
    });
  });

  it('does not deduplicate against unverified state bytes after a failed enable', async () => {
    const port = memoryPort(markedStatic(), { ...stateEnvelope(), mcp: { desktop: disabled } });
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    vi.mocked(port.state.read)
      .mockResolvedValueOnce(expectDefined(port.stateText))
      .mockRejectedValueOnce(new Error('readback unavailable'));
    const saving = coordinator.saveDesktopMcp(enabled);
    const sameView = coordinator.saveViewState(settings);
    await expect(saving).rejects.toThrow('readback unavailable');
    await sameView;
    const reloaded = new SettingsPersistenceCoordinator(port);
    await reloaded.loadSettings(DEFAULT_SETTINGS);
    expect(reloaded.readDesktopMcp()).toEqual(disabled);
  });

  it.each([true, false])(
    'recovers after both verification reads fail, respecting sync (%s)',
    async (sync) => {
      const port = memoryPort(markedStatic(), { ...stateEnvelope(), mcp: { desktop: disabled } });
      const coordinator = new SettingsPersistenceCoordinator(port);
      const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
      vi.mocked(port.state.read)
        .mockResolvedValueOnce(expectDefined(port.stateText))
        .mockRejectedValueOnce(new Error('offline'))
        .mockRejectedValueOnce(new Error('offline'));
      await expect(
        coordinator.saveDesktopMcp({ ...enabled, authorization: false }),
      ).rejects.toThrow('offline');
      expect(coordinator.readDesktopMcp()).toEqual(disabled);
      if (sync) port.stateText = JSON.stringify({ ...stateEnvelope(), mcp: { desktop: enabled } });
      settings.sectionCollapse.tags = true;
      await coordinator.saveViewState(settings);
      expect(JSON.parse(expectDefined(port.stateText))).toMatchObject({
        mcp: { desktop: sync ? enabled : disabled },
        views: { sectionCollapse: { tags: true } },
      });
    },
  );

  it('restores the prior authorization policy after a lost write acknowledgement', async () => {
    const port = memoryPort(markedStatic(), { ...stateEnvelope(), mcp: { desktop: enabled } });
    const coordinator = new SettingsPersistenceCoordinator(port);
    await coordinator.loadSettings(DEFAULT_SETTINGS);
    const original = port.stateText;
    vi.mocked(port.state.write).mockImplementationOnce(async (_path, data) => {
      port.stateText = data;
      throw new Error('lost acknowledgement');
    });
    await expect(coordinator.saveDesktopMcp({ ...enabled, authorization: false })).rejects.toThrow(
      'lost acknowledgement',
    );
    expect(port.stateText).toBe(original);
    const reloaded = new SettingsPersistenceCoordinator(port);
    await reloaded.loadSettings(DEFAULT_SETTINGS);
    expect(reloaded.readDesktopMcp()).toEqual(enabled);
  });

  it('leaves different bytes intact if verification finds an external update', async () => {
    const port = memoryPort(markedStatic(), stateEnvelope());
    const coordinator = new SettingsPersistenceCoordinator(port);
    await coordinator.loadSettings(DEFAULT_SETTINGS);
    const external = JSON.stringify({ ...stateEnvelope(), remote: true });
    vi.mocked(port.state.write).mockImplementationOnce(async () => {
      port.stateText = external;
    });
    await expect(coordinator.saveDesktopMcp(enabled)).rejects.toThrow(/verify/u);
    expect(port.stateText).toBe(external);
    expect(coordinator.readDesktopMcp()).toBeUndefined();
  });

  it.each([80, 27124.5, 65536])(
    'rejects invalid ports without touching state (%s)',
    async (portNumber) => {
      const port = memoryPort(markedStatic(), stateEnvelope());
      const coordinator = new SettingsPersistenceCoordinator(port);
      await coordinator.loadSettings(DEFAULT_SETTINGS);
      await expect(coordinator.saveDesktopMcp({ ...enabled, port: portNumber })).rejects.toThrow();
      expect(coordinator.readDesktopMcp()).toBeUndefined();
      expect(port.writes).toEqual([]);
    },
  );

  it.each([
    null,
    'bad',
    { desktop: null },
    { desktop: { enabled: true, port: 5555 } },
    { desktop: { ...enabled, port: 80 } },
  ])('refuses a malformed MCP section without clobbering it on a view write (%j)', async (mcp) => {
    const port = memoryPort(markedStatic(), { ...stateEnvelope(), mcp });
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(() => coordinator.readDesktopMcp()).toThrow(/MCP/u);
    await expect(coordinator.saveDesktopMcp(enabled)).rejects.toThrow(/MCP/u);
    settings.sectionCollapse.tags = true;
    await coordinator.saveViewState(settings);
    expect(JSON.parse(expectDefined(port.stateText))).toHaveProperty('mcp', mcp);
  });

  it.each(['{bad', '{"schemaVersion":4,"views":{}}'])(
    'blocks desktop fallback and updates when state is unavailable (%s)',
    async (text) => {
      const port = memoryPort(markedStatic(), undefined);
      port.stateText = text;
      const coordinator = new SettingsPersistenceCoordinator(port);
      await coordinator.loadSettings(DEFAULT_SETTINGS);
      expect(() => coordinator.readDesktopMcp()).toThrow(ViewStateWritesSuspendedError);
      await expect(coordinator.saveDesktopMcp(enabled)).rejects.toThrow(
        ViewStateWritesSuspendedError,
      );
      expect(port.stateText).toBe(text);
    },
  );
});

describe('SettingsPersistenceCoordinator write queue', () => {
  it('captures detached state snapshots and writes concurrent revisions in order', async () => {
    const port = memoryPort(markedStatic(), stateEnvelope());
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    const written: string[] = [];
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    Object.assign(port.state, {
      write: vi.fn(async (_path: string, data: string) => {
        written.push(data);
        if (written.length === 1) await firstGate;
        port.stateText = data;
      }),
    });

    settings.projects.table.groupBy = 'start';
    const first = coordinator.saveViewState(settings);
    settings.projects.table.groupBy = 'end';
    const second = coordinator.saveViewState(settings);
    await vi.waitFor(() => {
      expect(written).toHaveLength(1);
    });
    releaseFirst?.();
    await Promise.all([first, second]);
    expect(
      written.map(
        (text) =>
          (JSON.parse(text) as { views: { projects: { table: { groupBy: string } } } }).views
            .projects.table.groupBy,
      ),
    ).toEqual(['start', 'end']);
  });

  it('deduplicates unchanged documents and lets a later write run after rejection', async () => {
    const port = memoryPort(markedStatic(), stateEnvelope());
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);

    await coordinator.saveViewState(settings);
    const initialStateWrite = port.state.write;
    expect(initialStateWrite).not.toHaveBeenCalled();

    port.state.write = vi
      .fn()
      .mockRejectedValueOnce(new Error('transient'))
      .mockImplementation(async (_path: string, data: string) => {
        port.stateText = data;
      });
    settings.sectionCollapse.tags = true;
    await expect(coordinator.saveViewState(settings)).rejects.toThrow('transient');
    settings.sectionCollapse.projects = true;
    await expect(coordinator.saveViewState(settings)).resolves.toBeUndefined();
    const retryingStateWrite = port.state.write;
    expect(retryingStateWrite).toHaveBeenCalledTimes(2);
  });

  it('keeps static bytes unchanged for state-only saves and omits view fields from static saves', async () => {
    const port = memoryPort(markedStatic({ taskPrefix: '#before' }), stateEnvelope());
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    const staticBeforeViewChange = structuredClone(port.staticData);

    settings.projects.table.hiddenStatuses.push('done');
    await coordinator.saveViewState(settings);
    const staticAfterViewChange = structuredClone(port.staticData);

    expect(staticAfterViewChange).toEqual(staticBeforeViewChange);
    const saveStatic = port.saveStatic;
    expect(saveStatic).not.toHaveBeenCalled();

    settings.taskPrefix = '#after';
    await coordinator.saveSettings(settings);
    const savedStatic = port.staticData as Record<string, unknown>;
    expect(savedStatic['taskPrefix']).toBe('#after');
    expect(savedStatic['listViewStates']).toBeUndefined();
    expect(savedStatic['sectionCollapse']).toBeUndefined();
    expect((savedStatic['projects'] as Record<string, unknown>)['table']).toBeUndefined();
  });
});

describe('shared week preference', () => {
  it.each([-1, 7, 1.5, '6', null])(
    'defaults invalid week preference %s to Monday',
    async (firstDayOfWeek) => {
      const coordinator = new SettingsPersistenceCoordinator(
        memoryPort(markedStatic({ firstDayOfWeek }), undefined),
      );
      const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);
      expect(loaded.settings.firstDayOfWeek).toBe(1);
    },
  );
  it('uses the shared value without consulting obsolete platform settings', async () => {
    const coordinator = new SettingsPersistenceCoordinator(
      memoryPort(
        markedStatic({
          firstDayOfWeek: 6,
          desktop: { firstDayOfWeek: 0 },
          mobile: { firstDayOfWeek: 3 },
        }),
        undefined,
      ),
    );
    const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(loaded.settings.firstDayOfWeek).toBe(6);
  });
});

describe('complete known settings ownership', () => {
  const root = ts.sys.resolvePath(`${import.meta.dirname}/..`);
  const ownershipPath = `${root}/test/architecture/settingsOwnership.ts`;
  const typesPath = `${root}/src/settings/types.ts`;
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2021,
    // The public search policy feature-detects Intl segmentation; include its declaration while
    // retaining the minimum target and the exact accepting/rejecting settings check below.
    lib: ['lib.es2021.d.ts', 'lib.dom.d.ts', 'lib.es2022.intl.d.ts'],
    module: ts.ModuleKind.ESNext,
    // Match tsconfig when the locale registry is also loaded by Node's architecture check.
    noEmit: true,
    allowImportingTsExtensions: true,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    skipLibCheck: true,
    types: ['node'],
  };
  // Every program here has the same options, so the files on disk are parsed once and shared: a
  // syntax tree is a pure function of its text and options, and each program still type-checks
  // on its own checker. Only the mutated types file is new in each row, and it is never kept.
  const parsed = new Map<string, ts.SourceFile | undefined>();
  const host = ts.createCompilerHost(options);
  const readSourceFile = host.getSourceFile.bind(host);
  let appended: string | undefined;
  host.getSourceFile = (fileName, languageVersion, onError, shouldCreateNewSourceFile) => {
    if (!parsed.has(fileName)) {
      parsed.set(
        fileName,
        readSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile),
      );
    }
    const source = parsed.get(fileName);
    return fileName === typesPath && source !== undefined && appended !== undefined
      ? ts.createSourceFile(fileName, `${source.text}\n${appended}`, languageVersion, true)
      : source;
  };
  let baselineDiagnostics: readonly ts.Diagnostic[] | undefined;
  function baseline(): readonly ts.Diagnostic[] {
    appended = undefined;
    baselineDiagnostics ??= ts.getPreEmitDiagnostics(
      ts.createProgram([ownershipPath], options, host),
    );
    return baselineDiagnostics;
  }

  it.each(['CalendarSettings', 'ProjectsSettings'] as const)(
    'requires classification when a known %s key is added',
    (interfaceName) => {
      expect(baseline()).toEqual([]);
      appended = `export interface ${interfaceName} { futurePreference: boolean }`;
      const mutated = ts.createProgram([ownershipPath], options, host);
      const diagnostics = ts.getPreEmitDiagnostics(mutated);
      appended = undefined;
      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0]?.code).toBe(1360);
      expect(diagnostics[0]?.file?.fileName).toBe(ownershipPath);
      const message = ts.flattenDiagnosticMessageText(
        expectDefined(diagnostics[0]).messageText,
        '\n',
      );
      expect(message).toContain("Property 'futurePreference' is missing");
      expect(message).toContain(`Record<keyof ${interfaceName}, SettingsOwner>`);
    },
    TYPESCRIPT_PROGRAM_TIMEOUT_MS,
  );

  it('moves an unmarked inspector with its unknown fields to the view state', async () => {
    const inspector = { tab: 'comments', planningOpen: false, future: 'keep' };
    const port = memoryPort(legacySettings({ inspector }), undefined);
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(settings.inspector).toEqual({ tab: 'comments', planningOpen: false });
    expect(JSON.parse(port.stateText ?? '')).toMatchObject({ views: { inspector } });
    expect(port.staticData).not.toHaveProperty('inspector');
  });

  it('ignores obsolete title and description folds and preserves them for older builds', async () => {
    const inspector = { titleOpen: false, descriptionOpen: false, tagsOpen: false };
    const port = memoryPort(markedStatic({}), stateEnvelope({ inspector }));
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(settings.inspector).toEqual({ tagsOpen: false });
    settings.inspector = { ...settings.inspector, planningOpen: false };
    await coordinator.saveViewState(settings);
    expect(JSON.parse(port.stateText ?? '')).toMatchObject({
      views: { inspector: { ...inspector, planningOpen: false } },
    });
  });

  it('recovers invalid inspector preferences while keeping extensions', async () => {
    const inspector = { tab: 'ghost', tagsOpen: 'no', planningOpen: true, extension: 123 };
    const port = memoryPort(markedStatic({}), stateEnvelope({ inspector }));
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(settings.inspector).toEqual({ planningOpen: true });
    await coordinator.saveViewState(settings);
    expect(JSON.parse(port.stateText ?? '')).toMatchObject({
      recovery: { malformedViews: { inspector } },
      views: { inspector: { extension: 123, planningOpen: true } },
    });
  });
  it('routes every populated known view root to state and preserves extensions across independent saves', async () => {
    // Deliberately literal expectations: adding/changing a classified view root
    // requires enrolling a populated fixture here, independently of stripMovedFields.
    expect(
      Object.entries(CALENDAR_SETTINGS_OWNERS)
        .filter(([, owner]) => owner === 'view')
        .map(([key]) => key),
    ).toEqual(['listViewStates', 'sectionCollapse', 'inspector']);
    expect(
      Object.entries(CALENDAR_SETTINGS_OWNERS)
        .filter(([, owner]) => owner === 'partitioned')
        .map(([key]) => key),
    ).toEqual(['projects']);
    expect(
      Object.entries(PROJECT_SETTINGS_OWNERS)
        .filter(([, owner]) => owner === 'view')
        .map(([key]) => key),
    ).toEqual(['table', 'kanban', 'timeline', 'overviewView']);

    const staticInput = markedStatic({ taskPrefix: '#before', futureStatic: { retained: true } });
    const projectStatic = staticInput['projects'] as Record<string, unknown>;
    projectStatic['futureProjectStatic'] = 42;
    const port = memoryPort(staticInput, {
      ...stateEnvelope(),
      futureEnvelope: 'keep',
      views: {
        futureViews: 'keep',
        listViewStates: {
          today: {
            groupBy: 'tag',
            sortBy: { field: 'title', dir: 'desc' },
            filters: [],
            futureList: 8,
          },
        },
        inspector: { tab: 'subtasks', trackedOpen: true, planningOpen: false, future: 'keep' },
        sectionCollapse: { pinned: true, projects: false, tags: true },
        projects: {
          futureProjects: 'keep',
          table: {
            ...structuredClone(DEFAULT_SETTINGS.projects.table),
            groupBy: 'status',
            futureTable: 1,
          },
          kanban: {
            ...buildDefaultProjectKanbanSettings(DEFAULT_SETTINGS.projects.table),
            descriptionLines: 2,
            futureKanban: 2,
          },
          timeline: {
            ...buildDefaultProjectTimelineSettings(DEFAULT_SETTINGS.projects.table),
            scale: 'quarter',
            futureTimeline: 3,
          },
          overviewView: 'timeline',
        },
      },
    });
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    const staticBefore = structuredClone(port.staticData);
    expect(settings.inspector).toEqual({ tab: 'subtasks', trackedOpen: true, planningOpen: false });
    settings.inspector = { ...settings.inspector, tab: 'comments', tagsOpen: false };
    settings.sectionCollapse.projects = true;
    await coordinator.saveViewState(settings);
    expect(port.staticData).toEqual(staticBefore);
    expect(port.writes).toEqual([STATE_PATH]);
    expect(JSON.parse(port.stateText ?? '')).toMatchObject({
      schemaVersion: 3,
      futureEnvelope: 'keep',
      views: {
        futureViews: 'keep',
        listViewStates: {
          today: {
            groupBy: 'tag',
            sortBy: { field: 'title', dir: 'desc' },
            filters: [],
            futureList: 8,
          },
        },
        inspector: {
          tab: 'comments',
          trackedOpen: true,
          planningOpen: false,
          tagsOpen: false,
          future: 'keep',
        },
        sectionCollapse: { pinned: true, projects: true, tags: true },
        projects: {
          futureProjects: 'keep',
          table: { groupBy: 'status', futureTable: 1 },
          kanban: { descriptionLines: 2, futureKanban: 2 },
          timeline: { scale: 'quarter', futureTimeline: 3 },
          overviewView: 'timeline',
        },
      },
    });
    const stateBefore = port.stateText;
    settings.taskPrefix = '#after';
    await coordinator.saveSettings(settings);
    expect(port.stateText).toBe(stateBefore);
    expect(port.writes).toEqual([STATE_PATH, 'data.json']);
    expect(port.staticData).toMatchObject({
      taskPrefix: '#after',
      futureStatic: { retained: true },
      projects: { futureProjectStatic: 42 },
    });
    const staticOutput = port.staticData as Record<string, unknown>;
    for (const key of ['listViewStates', 'sectionCollapse', 'inspector'])
      expect(staticOutput).not.toHaveProperty(key);
    for (const key of ['table', 'kanban', 'timeline', 'overviewView'])
      expect(staticOutput['projects']).not.toHaveProperty(key);
  });
});

describe('explicit tag rename view continuity', () => {
  it('preserves active/inactive preferences, filters and raw extensions through real rename and away/back', async () => {
    const old = '#work',
      next = '#работа',
      other = 'tag:#other';
    const port = memoryPort(
      markedStatic({ tagGroups: [{ id: 'work', name: 'Work', mode: 'manual', tags: [old] }] }),
      stateEnvelope({
        listViewStates: {
          [`tag:${old}`]: {
            groupBy: 'date',
            sortBy: { field: 'title', dir: 'asc' },
            filters: [],
            qaSp1iUnknown: { keep: 'source' },
          },
          'group:discovered:tag:%23work': {
            groupBy: 'priority',
            sortBy: { field: 'title', dir: 'desc' },
            filters: [],
          },
          [other]: {
            groupBy: 'none',
            sortBy: { field: 'title', dir: 'asc' },
            filters: [{ type: 'tag', value: old }],
            qaSp1iUnknown: { keep: 'other' },
          },
        },
      }),
    );
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    const app = await createAppWithFiles({
      'a.md': '- [ ] A #work #work/child\n',
      'b.md': 'body #work sentinel\n',
    });
    const state = new AppState();
    state.set('selectedList', { type: 'tag', tag: old });
    const navigator = new PanelNavigator(
      state,
      settings,
      { calendarView: () => 'month', setCalendarView: () => {}, openQuickCapture: () => {} },
      () => coordinator.saveViewState(settings),
    );
    navigator.openList({ type: 'tag', tag: old });
    const manager = new TagManager(app, settings, () => coordinator.saveSettings(settings), {
      check: (change) => coordinator.checkTagRename(settings, change),
      apply: async (change, applyLive) => {
        const pending = coordinator.renameTagViewState(settings, change);
        try {
          applyLive();
        } finally {
          await pending;
        }
      },
    });
    const otherState = new AppState();
    const otherNavigator = new PanelNavigator(
      otherState,
      settings,
      { calendarView: () => 'month', setCalendarView: () => {}, openQuickCapture: () => {} },
      () => coordinator.saveViewState(settings),
    );
    otherNavigator.openList({ type: 'tag', tag: '#other' });
    manager.registerSelectedListState({
      applyTagRename: (change) => {
        navigator.followTagRename(change);
      },
    });
    manager.registerSelectedListState({
      applyTagRename: (change) => {
        otherNavigator.followTagRename(change);
      },
    });
    expect(await manager.renameTagExact(old, next)).toMatchObject({ type: 'ok' });
    await coordinator.saveViewState(settings);
    const views = savedTagViews(port);
    expect(views[`tag:${next}`]).toMatchObject({ qaSp1iUnknown: { keep: 'source' } });
    expect(views[`tag:${old}`]).toBeUndefined();
    expect(views[`group:discovered:tag:${encodeURIComponent(next)}`]).toMatchObject({
      groupBy: 'priority',
    });
    expect(views[other]).toMatchObject({
      filters: [{ type: 'tag', value: next }],
      qaSp1iUnknown: { keep: 'other' },
    });
    expect(otherState.get('selectedList')).toEqual({ type: 'tag', tag: '#other' });
    expect(otherState.get('centerListViewState').filters).toEqual([{ type: 'tag', value: next }]);
    expect(await app.vault.read(app.vault.getAbstractFileByPath('a.md') as never)).toBe(
      '- [ ] A #работа #work/child\n',
    );
    expect(await app.vault.read(app.vault.getAbstractFileByPath('b.md') as never)).toBe(
      'body #работа sentinel\n',
    );
    navigator.openList('today');
    navigator.openList({ type: 'tag', tag: next });
    expect(state.get('centerListViewState').groupBy).toBe('date');
  });
});

describe('tag view rename refusal and queue guards', () => {
  async function fixture(entries: Record<string, unknown>, unavailable = false) {
    const port = memoryPort(markedStatic(), stateEnvelope({ listViewStates: entries }));
    if (unavailable)
      port.state.read = async () => {
        throw new Error('unavailable');
      };
    const coordinator = new SettingsPersistenceCoordinator(port),
      { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    const app = await createAppWithFiles({ 'rename.md': '- [ ] A #work\n' });
    const manager = new TagManager(app, settings, () => coordinator.saveSettings(settings), {
      check: (change) => coordinator.checkTagRename(settings, change),
      apply: async (change, applyLive) => {
        const pending = coordinator.renameTagViewState(settings, change);
        try {
          applyLive();
        } finally {
          await pending;
        }
      },
    });
    return { port, coordinator, settings, app, manager };
  }
  const entry = {
    groupBy: 'date',
    sortBy: { field: 'title', dir: 'asc' },
    filters: [],
    extension: { keep: true },
  };
  it('refuses an occupied destination before vault/static/state writes', async () => {
    const { port, manager, app } = await fixture({ 'tag:#work': entry, 'tag:#new': entry });
    const before = port.stateText;
    const process = vi.spyOn(app.vault, 'process');
    port.writes = [];
    expect(await manager.renameTagExact('#work', '#new')).toEqual({
      type: 'invalid',
      reason: 'view-state-conflict',
    });
    expect(process).not.toHaveBeenCalled();
    expect(port.writes).toEqual([]);
    expect(port.stateText).toBe(before);
  });
  it('refuses two physical case aliases in preflight and synchronous staging, even equal preferences', async () => {
    const { port, manager, coordinator, settings, app } = await fixture({
      'tag:#Work': entry,
      'tag:#work': entry,
    });
    const before = port.stateText,
      decoded = structuredClone(settings.listViewStates),
      process = vi.spyOn(app.vault, 'process');
    port.writes = [];
    expect(await manager.renameTagExact('#work', '#WORK')).toEqual({
      type: 'invalid',
      reason: 'view-state-conflict',
    });
    expect(() =>
      coordinator.renameTagViewState(settings, {
        oldTag: '#work',
        newTag: '#WORK',
        scope: 'exact',
      }),
    ).toThrow();
    expect(process).not.toHaveBeenCalled();
    expect(settings.listViewStates).toEqual(decoded);
    expect(port.writes).toEqual([]);
    expect(port.stateText).toBe(before);
  });
  it('refuses destination-spelled child aliases for a case-only prefix before all writes', async () => {
    const { port, manager, coordinator, settings, app } = await fixture({
      'tag:#work/child': entry,
      'tag:#WORK/child': { ...entry, groupBy: 'priority' },
    });
    const before = port.stateText,
      decoded = structuredClone(settings.listViewStates),
      process = vi.spyOn(app.vault, 'process'),
      selection = { type: 'tag' as const, tag: '#work/child' };
    const state = new AppState();
    state.set('selectedList', selection);
    const navigator = new PanelNavigator(
      state,
      settings,
      {
        calendarView: () => 'month',
        setCalendarView: () => {},
        openQuickCapture: () => {},
      },
      () => coordinator.saveViewState(settings),
    );
    manager.registerSelectedListState({
      applyTagRename: (change) => {
        navigator.followTagRename(change);
      },
    });
    port.writes = [];
    expect(await manager.renameTagPrefix('#work', '#WORK')).toEqual({
      type: 'invalid',
      reason: 'view-state-conflict',
    });
    expect(() =>
      coordinator.renameTagViewState(settings, {
        oldTag: '#work',
        newTag: '#WORK',
        scope: 'prefix',
      }),
    ).toThrow();
    expect(process).not.toHaveBeenCalled();
    expect(settings.listViewStates).toEqual(decoded);
    expect(port.stateText).toBe(before);
    expect(port.writes).toEqual([]);
    expect(state.get('selectedList')).toBe(selection);
  });
  it('keeps a single case-only physical alias with its complete extension', async () => {
    const { port, manager } = await fixture({ 'tag:#Work': entry });
    expect(await manager.renameTagExact('#work', '#WORK')).toMatchObject({ type: 'ok' });
    const states = savedTagViews(port);
    expect(states['tag:#Work']).toEqual(entry);
    expect(states['tag:#WORK']).toBeUndefined();
  });
  it('refuses suspended state before any vault write', async () => {
    const { manager, app, port } = await fixture({}, true);
    const process = vi.spyOn(app.vault, 'process');
    port.writes = [];
    expect(await manager.renameTagExact('#work', '#new')).toEqual({
      type: 'invalid',
      reason: 'view-state-unavailable',
    });
    expect(process).not.toHaveBeenCalled();
    expect(port.writes).toEqual([]);
  });
  it('retains staged extensions after state-write failure and persists them on ordinary save retry', async () => {
    const { port, coordinator, settings, manager } = await fixture({ 'tag:#work': entry });
    const write = port.state.write;
    port.state.write = vi.fn().mockRejectedValueOnce(new Error('disk')).mockImplementation(write);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await manager.renameTagExact('#work', '#new')).toMatchObject({ type: 'settings-error' });
    expect(settings.listViewStates?.['tag:#new']?.groupBy).toBe('date');
    await coordinator.saveViewState(settings);
    expect(savedTagViews(port)['tag:#new']).toMatchObject({ extension: { keep: true } });
    expect(logged).toHaveBeenCalledTimes(1);
  });
  it('does not let a queued older normal save erase staged raw extensions', async () => {
    const { port, coordinator, settings } = await fixture({ 'tag:#work': entry });
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
        release = resolve;
      }),
      write = port.state.write;
    port.state.write = async (path, data) => {
      await wait;
      await write(path, data);
    };
    settings.sectionCollapse.tags = true;
    const older = coordinator.saveViewState(settings);
    const renamed = coordinator.renameTagViewState(settings, {
      oldTag: '#work',
      newTag: '#new',
      scope: 'exact',
    });
    release();
    await older;
    await renamed;
    await coordinator.saveViewState(settings);
    expect(savedTagViews(port)['tag:#new']).toMatchObject({ extension: { keep: true } });
    expect(savedTagViews(port)['tag:#work']).toBeUndefined();
  });
});

function savedTagViews(port: MemoryPort): Record<string, Record<string, unknown>> {
  const state = JSON.parse(expectDefined(port.stateText)) as {
    views: { listViewStates: Record<string, Record<string, unknown>> };
  };
  return state.views.listViewStates;
}

describe('note list organization persistence', () => {
  it.each(['source-note', 'outgoing-link'])(
    'roundtrips %s with nested unknown extensions',
    async (field) => {
      const port = memoryPort(
        markedStatic(),
        stateEnvelope({
          listViewStates: {
            inbox: {
              groupBy: field,
              sortBy: { field, dir: 'desc', futureSort: 7 },
              filters: [],
              futureList: true,
            },
          },
        }),
      );
      const coordinator = new SettingsPersistenceCoordinator(port);
      const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);
      expect(loaded.settings.listViewStates?.['inbox']?.groupBy).toBe(field);
      expect(loaded.settings.listViewStates?.['inbox']?.sortBy.field).toBe(field);
      await coordinator.saveViewState(loaded.settings);
      const saved = JSON.parse(expectDefined(port.stateText)) as {
        views: {
          listViewStates: { inbox: { sortBy: Record<string, unknown>; futureList: boolean } };
        };
      };
      expect(saved.views.listViewStates.inbox.sortBy['futureSort']).toBe(7);
      expect(saved.views.listViewStates.inbox.futureList).toBe(true);
    },
  );
});

it('loads a saved file exclusion with its extensions and saves it alongside an included file', async () => {
  const exclusion = { type: 'file-exclude', filePath: 'archive/Plan.md', extension: 7 };
  const port = memoryPort(
    markedStatic(),
    stateEnvelope({
      listViewStates: {
        inbox: { groupBy: 'none', sortBy: { field: 'date', dir: 'asc' }, filters: [exclusion] },
      },
    }),
  );
  const coordinator = new SettingsPersistenceCoordinator(port);
  const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);
  const state = expectDefined(loaded.settings.listViewStates?.['inbox']);
  expect(state.filters).toEqual([exclusion]);
  const inclusion = { type: 'file' as const, filePath: 'active/Plan.md' };
  state.filters.push(inclusion);
  await coordinator.saveViewState(loaded.settings);
  const reloaded = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);
  expect(reloaded.settings.listViewStates?.['inbox']?.filters).toEqual([exclusion, inclusion]);
});

describe('saved filter compatibility', () => {
  const view = {
    groupBy: 'priority',
    sortBy: { field: 'title', dir: 'desc', sortExtension: 3 },
    filters: [{ type: 'tag', value: '#Work', clauseExtension: 7 }],
    viewExtension: 9,
  };
  it.each([1, 2, 3])(
    'reads literal schema 1 with marker %s without eager writes, then emits schema 3',
    async (marker) => {
      const port = memoryPort(
        { ...markedStatic(), savedViewStateSchemaVersion: marker },
        {
          schemaVersion: 1,
          envelopeExtension: { retained: true },
          views: { listViewStates: { inbox: view }, viewsExtension: 8 },
        },
      );
      const coordinator = new SettingsPersistenceCoordinator(port);
      const before = port.stateText;
      const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);
      expect(port.writes).toEqual([]);
      loaded.settings.taskPrefix = '#changed';
      await coordinator.saveSettings(loaded.settings);
      expect(port.stateText).toBe(before);
      expect(port.staticData).toMatchObject({ savedViewStateSchemaVersion: marker });
      expectDefined(expectDefined(loaded.settings.listViewStates)['inbox']).filters.push({
        type: 'tag-exclude',
        value: '#private',
      });
      await coordinator.saveViewState(loaded.settings);
      expect(JSON.parse(expectDefined(port.stateText))).toMatchObject({
        schemaVersion: 3,
        envelopeExtension: { retained: true },
        views: {
          viewsExtension: 8,
          listViewStates: {
            inbox: {
              ...view,
              filters: [...view.filters, { type: 'tag-exclude', value: '#private' }],
            },
          },
        },
      });
      expect(port.staticData).toMatchObject({ savedViewStateSchemaVersion: 3 });
      const reloaded = await new SettingsPersistenceCoordinator(port).loadSettings(
        DEFAULT_SETTINGS,
      );
      expect(reloaded.settings.listViewStates).toEqual(loaded.settings.listViewStates);
    },
  );
  it.each([1, 2, 3])(
    'never recaptures stale static views when state is missing with marker %s',
    async (marker) => {
      const port = memoryPort(
        { ...markedStatic(), savedViewStateSchemaVersion: marker, listViewStates: { inbox: view } },
        undefined,
      );
      const coordinator = new SettingsPersistenceCoordinator(port);
      const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);
      expect(loaded.settings.listViewStates).toBeUndefined();
      expect(port.writes).toEqual([]);
      const events: string[] = [];
      const write = port.state.write,
        read = port.state.read,
        saveStatic = port.saveStatic;
      port.state.write = async (path, data) => {
        events.push('state');
        await write(path, data);
      };
      port.state.read = async (path) => {
        events.push('verify');
        return read(path);
      };
      port.saveStatic = async (data) => {
        events.push('static');
        await saveStatic(data);
      };
      await coordinator.saveViewState(loaded.settings);
      const saved = JSON.parse(expectDefined(port.stateText)) as Record<string, unknown>;
      expect(saved).not.toHaveProperty('recovery.preSplitData');
      expect(saved).toMatchObject({ schemaVersion: 3 });
      expect(saved).not.toHaveProperty('views.listViewStates.inbox');
      expect(port.staticData).toHaveProperty('savedViewStateSchemaVersion', 3);
      expect(port.staticData).not.toHaveProperty('listViewStates');
      expect(events).toEqual(['state', 'verify', 'static']);
      await coordinator.saveSettings(loaded.settings);
      expect(events).toEqual(['state', 'verify', 'static']);
    },
  );
  it.each([
    { type: 'tag-exclude', value: 7 },
    { type: 'tag-exclude', value: '#two #tags' },
    { type: 'tag-exclude', value: '' },
    { type: 'tag-exclude', value: '#123' },
    { type: 'tag', value: '#bad/' },
  ])('recovers the complete view for malformed known clause %j', async (clause) => {
    const original = { ...view, filters: [view.filters[0], clause] };
    const port = memoryPort(markedStatic(), {
      schemaVersion: 2,
      views: { listViewStates: { inbox: original } },
      recovery: { extension: 1, malformedViews: { listViewStates: { older: { retained: 2 } } } },
    });
    const coordinator = new SettingsPersistenceCoordinator(port);
    const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(loaded.notices).toContain(
      'Saved view preferences contained invalid values. Safe defaults were used and the original values were retained for recovery.',
    );
    expect(loaded.settings.listViewStates?.['inbox']).toBeUndefined();
    await coordinator.saveViewState(loaded.settings);
    expect(JSON.parse(expectDefined(port.stateText))).toMatchObject({
      recovery: {
        extension: 1,
        malformedViews: { listViewStates: { inbox: original, older: { retained: 2 } } },
      },
    });
  });
  it.each(['write', 'verify', 'static'] as const)(
    'preserves schema-1 authority through %s upgrade failure and retry',
    async (failure) => {
      const port = memoryPort(legacySettings({ listViewStates: { stale: view } }), {
        schemaVersion: 1,
        envelopeExtension: 4,
        recovery: { original: 5 },
        views: { listViewStates: { inbox: view } },
      });
      const before = port.stateText;
      const write = port.state.write,
        read = port.state.read,
        saveStatic = port.saveStatic;
      if (failure === 'write')
        port.state.write = vi
          .fn()
          .mockRejectedValueOnce(new Error('disk'))
          .mockImplementation(write);
      if (failure === 'verify')
        port.state.read = vi
          .fn()
          .mockImplementationOnce(read)
          .mockImplementationOnce(read)
          .mockResolvedValueOnce('mismatch')
          .mockImplementation(read);
      if (failure === 'static')
        port.saveStatic = vi
          .fn()
          .mockRejectedValueOnce(new Error('disk'))
          .mockImplementation(saveStatic);
      await expect(
        new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS),
      ).rejects.toThrow();
      expect(port.staticData).toHaveProperty('listViewStates.stale');
      if (failure === 'write') expect(port.stateText).toBe(before);
      else
        expect(JSON.parse(expectDefined(port.stateText))).toMatchObject({
          schemaVersion: 3,
          envelopeExtension: 4,
          recovery: { original: 5 },
        });
      const coordinator = new SettingsPersistenceCoordinator(port);
      const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);
      expect(loaded.settings.listViewStates?.['inbox']?.groupBy).toBe('priority');
      expect(loaded.settings.listViewStates?.['stale']).toBeUndefined();
      await coordinator.saveViewState(loaded.settings);
      expect(JSON.parse(expectDefined(port.stateText))).toMatchObject({
        schemaVersion: 3,
        envelopeExtension: 4,
        recovery: { original: 5 },
      });
      expect(port.staticData).not.toHaveProperty('listViewStates');
    },
  );
  it('folds renamed polarities and extensions in runtime and raw state through a failed queued save', async () => {
    const port = memoryPort(markedStatic(), {
      schemaVersion: 2,
      views: {
        listViewStates: {
          inbox: {
            ...view,
            filters: [
              { type: 'tag', value: '#old', first: 1 },
              { type: 'priority', value: 'A' },
              { type: 'tag-exclude', value: '#NEW', last: 2 },
              { type: 'tag', value: '#old/deep', nested: 3 },
            ],
          },
        },
      },
    });
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    const write = port.state.write;
    port.state.write = vi.fn().mockRejectedValueOnce(new Error('disk')).mockImplementation(write);
    await expect(
      coordinator.renameTagViewState(settings, { oldTag: '#old', newTag: '#new', scope: 'prefix' }),
    ).rejects.toThrow('disk');
    const expected = [
      { type: 'tag-exclude', value: '#NEW', first: 1, last: 2 },
      { type: 'priority', value: 'A' },
      { type: 'tag', value: '#new/deep', nested: 3 },
    ];
    expect(settings.listViewStates?.['inbox']?.filters).toEqual(expected);
    await coordinator.saveViewState(settings);
    expect(savedTagViews(port)['inbox']).toMatchObject({ filters: expected, viewExtension: 9 });
  });
});

function frozenCoordinator(schema: 1 | 2): typeof PersistenceModule {
  expect(schema1Provenance).toMatchObject({
    commit: '06dee47f35302d5a7e60ed3c00120f4767d62122',
    originPath: 'src/settings/persistence.ts',
  });
  const snapshot =
    schema === 1
      ? { filename: '06dee47-persistence-schema1.ts.txt', ...schema1Provenance }
      : {
          filename: 'aebc835-persistence-schema2.ts.txt',
          // Released 2.4.3, aebc8350a5ecf2b21a56aa40c79e2c4d36d56cf3:src/settings/persistence.ts.
          sha256: 'e64368ad03f0b62a3e50d0d11364030d5999f04f2108a1e82ca9562acdc67067',
        };
  const source = readFileSync(
    `${import.meta.dirname}/fixtures/settings-persistence/${snapshot.filename}`,
    'utf8',
  );
  expect(createHash('sha256').update(source).digest('hex')).toBe(snapshot.sha256);
  const bindings: Record<string, unknown> = {
    '../markdown/tagSyntax': historicalTagSyntax,
    '../task-lists/taskKanbanSettings': historicalTaskKanban,
    '../task-lists/taskTimelineSettings': historicalTaskTimeline,
    './tagFilters': historicalTagFilters,
    './timeTrackingReminderSettings': historicalReminderSettings,
    './viewStatePaths': historicalViewPaths,
    '../projects/projectKanbanSettings': historicalKanban,
    '../projects/projectTableSettings': historicalTable,
    '../projects/projectTimelineSettings': historicalTimeline,
    '../status/statusConstants': historicalStatuses,
    './defaults': historicalDefaults,
    './migration': historicalMigration,
    './tagViewState': historicalTagViews,
  };
  const exports: Record<string, unknown> = {};
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
  });
  const execute = compileFunction(compiled.outputText, [
    'exports',
    'require',
    'structuredClone',
  ]) as (
    exports: Record<string, unknown>,
    require: (name: string) => unknown,
    clone: typeof structuredClone,
  ) => void;
  execute(
    exports,
    (name) => {
      if (!(name in bindings)) throw new Error(`Unbound historical dependency: ${name}`);
      return bindings[name];
    },
    structuredClone,
  );
  expect(exports['SAVED_VIEW_STATE_SCHEMA_VERSION']).toBe(schema);
  return exports as typeof PersistenceModule;
}

it.each([
  { schema: 1, partial: false },
  { schema: 1, partial: true },
  { schema: 2, partial: false },
  { schema: 2, partial: true },
] as const)(
  'schema-$schema coordinator preserves schema-3 bytes during rollback (partial static failure: $partial)',
  async ({ schema, partial }) => {
    const old = frozenCoordinator(schema);
    const port = memoryPort(
      { ...markedStatic(), savedViewStateSchemaVersion: schema },
      {
        schemaVersion: schema,
        envelopeExtension: { exact: [1, 2] },
        recovery: { retained: { value: 7 } },
        views: {
          listViewStates: {
            inbox: {
              groupBy: 'priority',
              sortBy: { field: 'title', dir: 'desc', extension: 'sort' },
              filters: [{ type: 'tag', value: '#Work', clauseExtension: 3 }],
              viewExtension: 'view',
            },
          },
        },
      },
    );
    const current = new SettingsPersistenceCoordinator(port);
    const original = port.stateText;
    const { settings } = await current.loadSettings(DEFAULT_SETTINGS);
    expect(port.writes).toEqual([]);
    settings.taskPrefix = '#first-static-edit';
    await current.saveSettings(settings);
    expect(port.stateText).toBe(original);
    expect(port.staticData).toMatchObject({ savedViewStateSchemaVersion: schema });
    expectDefined(settings.listViewStates?.['inbox']).filters.push({
      type: 'tag-exclude',
      value: '#private',
    });
    expectDefined(settings.listViewStates?.['inbox']).filters.push({
      type: 'file-exclude',
      filePath: 'Notes/Archive.md',
    });
    if (partial)
      port.saveStatic = vi
        .fn()
        .mockRejectedValueOnce(new Error('static failed'))
        .mockImplementation(port.saveStatic);
    const pending = current.saveViewState(settings);
    if (partial) await expect(pending).rejects.toThrow('static failed');
    else await pending;
    const before = expectDefined(port.stateText);
    expect(JSON.parse(before)).toMatchObject({ schemaVersion: 3 });
    const historical = new old.SettingsPersistenceCoordinator(port);
    const loaded = await historical.loadSettings(DEFAULT_SETTINGS);
    expect(loaded.issues.map(({ message }) => message)).toEqual([
      'Saved view state uses unsupported future schema 3.',
    ]);
    expect(loaded.settings.listViewStates).toBeUndefined();
    expect(loaded.settings.sectionCollapse).toEqual(DEFAULT_SETTINGS.sectionCollapse);
    expect(port.stateText).toBe(before);
    await expect(historical.saveViewState(loaded.settings)).rejects.toThrow(
      'Saved view state writes are suspended.',
    );
    expect(port.stateText).toBe(before);
    loaded.settings.taskPrefix = '#old-binary-static-edit';
    await historical.saveSettings(loaded.settings);
    expect(port.stateText).toBe(before);
    const upgraded = new SettingsPersistenceCoordinator(port);
    const restored = await upgraded.loadSettings(DEFAULT_SETTINGS);
    expect(restored.settings.listViewStates).toEqual(settings.listViewStates);
    await upgraded.saveViewState(restored.settings);
    expect(JSON.parse(expectDefined(port.stateText))).toMatchObject({
      schemaVersion: 3,
      envelopeExtension: { exact: [1, 2] },
      recovery: { retained: { value: 7 } },
      views: {
        listViewStates: {
          inbox: {
            groupBy: 'priority',
            sortBy: { field: 'title', dir: 'desc', extension: 'sort' },
            filters: [
              { type: 'tag', value: '#Work', clauseExtension: 3 },
              { type: 'tag-exclude', value: '#private' },
              { type: 'file-exclude', filePath: 'Notes/Archive.md' },
            ],
            viewExtension: 'view',
          },
        },
      },
    });
  },
  TYPESCRIPT_PROGRAM_TIMEOUT_MS,
);

it.each([1, 2, 3])(
  'preserves guarded static legacy extensions with corrupt/future schema and marker %s',
  async (marker) => {
    for (const text of ['{broken', '{"schemaVersion":4,"views":{},"future":7}']) {
      const raw = {
        ...markedStatic(),
        savedViewStateSchemaVersion: marker,
        listViewStates: { legacy: { opaque: true } },
        inspector: { tab: 'comments', opaque: true },
      };
      const port = memoryPort(raw, undefined);
      port.stateText = text;
      const coordinator = new SettingsPersistenceCoordinator(port);
      const loaded = await coordinator.loadSettings(DEFAULT_SETTINGS);
      expect(loaded.issues).toHaveLength(1);
      expect(loaded.settings.listViewStates).toBeUndefined();
      await expect(coordinator.saveViewState(loaded.settings)).rejects.toThrow('suspended');
      loaded.settings.taskPrefix = '#changed';
      await coordinator.saveSettings(loaded.settings);
      expect(port.stateText).toBe(text);
      expect(port.staticData).toMatchObject({
        savedViewStateSchemaVersion: marker,
        listViewStates: raw.listViewStates,
        inspector: raw.inspector,
      });
    }
  },
);

it('migrates literal unmarked legacy inclusions in order and retains their original recovery', async () => {
  const raw = {
    listViewStates: {
      inbox: {
        groupBy: 'tag',
        sortBy: { field: 'title', dir: 'desc' },
        filters: [
          { type: 'tag', value: '#Work', extension: 7 },
          { type: 'priority', value: 'A' },
          { type: 'tag', value: '#WORK', second: 8 },
        ],
        viewExtension: true,
      },
    },
    staticExtension: { preserved: 3 },
  };
  const port = memoryPort(raw, undefined);
  const loaded = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);
  expect(port.writes).toEqual([STATE_PATH, 'data.json']);
  expect(loaded.settings.listViewStates?.['inbox']?.filters).toEqual([
    { type: 'tag', value: '#WORK', extension: 7, second: 8 },
    { type: 'priority', value: 'A' },
  ]);
  expect(JSON.parse(expectDefined(port.stateText))).toMatchObject({
    schemaVersion: 3,
    recovery: { preSplitData: raw },
  });
  expect(port.staticData).toMatchObject({
    savedViewStateSchemaVersion: 3,
    staticExtension: { preserved: 3 },
  });
});

it('renames active exclusion clauses with case-only collision folding and retained extensions', () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  const state = new AppState();
  const navigator = new PanelNavigator(state, settings, {
    calendarView: () => 'month',
    setCalendarView: () => {},
    openQuickCapture: () => {},
  });
  const first = { type: 'tag' as const, value: '#Work', first: 1 };
  const last = { type: 'tag-exclude' as const, value: '#work', last: 2 };
  state.set('centerListViewState', {
    groupBy: 'priority',
    sortBy: { field: 'title', dir: 'desc' },
    filters: [first, { type: 'priority', value: 'A' }, last],
  });
  navigator.followTagRename({ oldTag: '#work', newTag: '#WORK', scope: 'exact' });
  expect(state.get('centerListViewState').filters).toEqual([
    { type: 'tag-exclude', value: '#WORK', first: 1, last: 2 },
    { type: 'priority', value: 'A' },
  ]);
});

it('keeps marker advancement when a detached static save queues behind the schema-3 upgrade', async () => {
  const port = memoryPort(
    { ...markedStatic(), savedViewStateSchemaVersion: 1 },
    {
      schemaVersion: 1,
      views: { listViewStates: {} },
    },
  );
  const coordinator = new SettingsPersistenceCoordinator(port);
  const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
  const upgrade = coordinator.saveViewState(settings);
  settings.taskPrefix = '#queued';
  const staticSave = coordinator.saveSettings(settings);
  await upgrade;
  await staticSave;
  expect(port.staticData).toMatchObject({ savedViewStateSchemaVersion: 3, taskPrefix: '#queued' });
  expect(JSON.parse(expectDefined(port.stateText))).toMatchObject({ schemaVersion: 3 });
});

it.each(
  [1, 2, 3].flatMap((marker) =>
    ['write', 'verify', 'static'].map((failure) => ({ marker, failure })),
  ),
)(
  'retries missing-state recreation after $failure failure with marker $marker without recapturing stale views',
  async ({ marker, failure }) => {
    const stale = {
      inbox: {
        groupBy: 'priority',
        sortBy: { field: 'title', dir: 'desc' },
        filters: [{ type: 'tag', value: '#stale' }],
        extension: 7,
      },
    };
    const port = memoryPort(
      { ...markedStatic(), savedViewStateSchemaVersion: marker, listViewStates: stale },
      undefined,
    );
    const originalStatic = structuredClone(port.staticData);
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(settings.listViewStates).toBeUndefined();
    expect(port.writes).toEqual([]);
    await coordinator.saveSettings(settings);
    expect(port.staticData).toEqual(originalStatic);
    const write = port.state.write,
      read = port.state.read,
      saveStatic = port.saveStatic;
    if (failure === 'write')
      port.state.write = vi.fn().mockRejectedValueOnce(new Error('disk')).mockImplementation(write);
    if (failure === 'verify')
      port.state.read = vi.fn().mockResolvedValueOnce('mismatch').mockImplementation(read);
    if (failure === 'static')
      port.saveStatic = vi
        .fn()
        .mockRejectedValueOnce(new Error('disk'))
        .mockImplementation(saveStatic);
    await expect(coordinator.saveViewState(settings)).rejects.toThrow();
    expect(port.staticData).toEqual(originalStatic);
    const afterFailure = port.stateText;
    if (failure === 'write') expect(afterFailure).toBeUndefined();
    else {
      expect(JSON.parse(expectDefined(afterFailure))).toMatchObject({ schemaVersion: 3 });
      expect(JSON.parse(expectDefined(afterFailure))).not.toHaveProperty('recovery.preSplitData');
      expect(JSON.parse(expectDefined(afterFailure))).not.toHaveProperty(
        'views.listViewStates.inbox',
      );
    }
    port.writes = [];
    const retry = coordinator.saveViewState(settings);
    settings.taskPrefix = '#queued';
    const queuedStatic = coordinator.saveSettings(settings);
    settings.taskPrefix = '#not-in-snapshot';
    await retry;
    await queuedStatic;
    expect(port.writes).toEqual(
      failure === 'static' ? ['data.json', 'data.json'] : [STATE_PATH, 'data.json', 'data.json'],
    );
    expect(port.staticData).toMatchObject({
      savedViewStateSchemaVersion: 3,
      taskPrefix: '#queued',
    });
    expect(port.staticData).not.toHaveProperty('listViewStates');
    if (afterFailure !== undefined) expect(port.stateText).toBe(afterFailure);
    const reload = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);
    expect(reload.settings.listViewStates).toBeUndefined();
    expect(reload.settings.taskPrefix).toBe('#queued');
  },
);

describe('smart Q static setting', () => {
  it.each([undefined, 'false', null, {}, true, false])(
    'normalizes %j and keeps unknown extensions through real coordinator',
    async (value) => {
      const oldDocument = markedStatic({
        parseDatesInQuickCapture: value,
        futureStatic: { nested: { preserved: 8 } },
      });
      if (value === undefined) delete oldDocument['parseDatesInQuickCapture'];
      const port = memoryPort(oldDocument, stateEnvelope({ futureView: { preserved: 9 } }));
      const coordinator = new SettingsPersistenceCoordinator(port);
      const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
      expect(settings.parseDatesInQuickCapture).toBe(value !== false);
      const before = structuredClone(port.staticData);
      port.writes.length = 0;
      settings.parseDatesInQuickCapture = false;
      await coordinator.saveViewState(settings);
      expect(port.staticData).toEqual(before);
      expect(port.stateText).not.toContain('parseDatesInQuickCapture');
      await coordinator.saveSettings(settings);
      expect(port.staticData).toMatchObject({
        parseDatesInQuickCapture: false,
        futureStatic: { nested: { preserved: 8 } },
      });
      expect(
        (await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS)).settings
          .parseDatesInQuickCapture,
      ).toBe(false);
    },
  );
});

describe('time tracking reminder static preference', () => {
  it.each([undefined, {}])('defaults fresh or older settings to 30 minutes', async (stored) => {
    const port = memoryPort(stored, undefined);
    const { settings } = await new SettingsPersistenceCoordinator(port).loadSettings(
      DEFAULT_SETTINGS,
    );
    expect(settings.timeTrackingReminderMinutes).toBe(30);
  });

  it('preserves an explicit Off selection after saving and reloading', async () => {
    const port = memoryPort(undefined, undefined);
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(settings.timeTrackingReminderMinutes).toBe(30);
    settings.timeTrackingReminderMinutes = 0;
    await coordinator.saveSettings(settings);
    expect(
      (await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS)).settings
        .timeTrackingReminderMinutes,
    ).toBe(0);
  });

  it.each([
    [undefined, 30],
    [null, 30],
    ['30', 30],
    [-5, 30],
    [15, 30],
    [0, 0],
    [5, 5],
    [10, 10],
    [20, 20],
    [30, 30],
    [40, 40],
    [50, 50],
    [60, 60],
  ])('loads %j as %j and keeps it out of saved view state', async (input, expected) => {
    const port = memoryPort(
      markedStatic({ timeTrackingReminderMinutes: input, futureStatic: { keep: true } }),
      stateEnvelope({ futureView: { keep: true } }),
    );
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(settings.timeTrackingReminderMinutes).toBe(expected);
    const staticBefore = structuredClone(port.staticData);
    settings.timeTrackingReminderMinutes = 10;
    await coordinator.saveViewState(settings);
    expect(port.staticData).toEqual(staticBefore);
    expect(port.stateText).not.toContain('timeTrackingReminderMinutes');
    await coordinator.saveSettings(settings);
    expect(port.staticData).toMatchObject({
      timeTrackingReminderMinutes: 10,
      futureStatic: { keep: true },
    });
    expect(
      (await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS)).settings
        .timeTrackingReminderMinutes,
    ).toBe(10);
  });
});

describe('Tasks Kanban saved view compatibility', () => {
  it('keeps Kanban view preferences out of static settings and preserves unknown nested extensions', async () => {
    const port = memoryPort(
      markedStatic(),
      stateEnvelope({
        listViewStates: {
          today: {
            groupBy: 'date',
            sortBy: { field: 'title', dir: 'desc' },
            filters: [],
            statusGroups: ['todo'],
            view: 'kanban',
            kanban: {
              groupBy: 'priority',
              sortBy: { field: 'priority', dir: 'asc', futureSort: 7 },
              futureBoard: { keep: true },
            },
          },
        },
      }),
    );
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(settings.listViewStates?.['today']).toMatchObject({
      view: 'kanban',
      groupBy: 'date',
      sortBy: { field: 'title', dir: 'desc' },
      kanban: { groupBy: 'priority', sortBy: { field: 'priority', dir: 'asc' } },
    });
    await coordinator.saveViewState(settings);
    expect(JSON.parse(port.stateText ?? '{}')).toMatchObject({
      views: {
        listViewStates: {
          today: { kanban: { futureBoard: { keep: true }, sortBy: { futureSort: 7 } } },
        },
      },
    });
    expect(port.staticData).not.toHaveProperty('listViewStates');
  });
  it('recovers malformed board values while keeping valid List preferences and the original for recovery', async () => {
    const port = memoryPort(
      markedStatic(),
      stateEnvelope({
        listViewStates: {
          today: {
            groupBy: 'priority',
            sortBy: { field: 'title', dir: 'desc' },
            filters: [],
            view: 'kanban',
            kanban: { sortBy: 42, descriptionLines: 99 },
          },
        },
      }),
    );
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(settings.listViewStates?.['today']).toMatchObject({
      groupBy: 'priority',
      sortBy: { field: 'title', dir: 'desc' },
      kanban: { sortBy: { field: 'priority', dir: 'asc' }, descriptionLines: 1 },
    });
    await coordinator.saveViewState(settings);
    expect(JSON.parse(port.stateText ?? '{}')).toMatchObject({
      recovery: {
        malformedViews: {
          listViewStates: { today: { kanban: { sortBy: 42, descriptionLines: 99 } } },
        },
      },
    });
  });
});

describe('Tasks Canvas saved view compatibility', () => {
  it('round trips the viewport through view saves and recovers bad coordinates independently', async () => {
    const invalid = { centerX: 30, centerY: -10, scale: 0 };
    const port = memoryPort(
      markedStatic(),
      stateEnvelope({
        listViewStates: {
          today: { view: 'canvas', canvasViewport: { ...invalid, scale: 1, future: 'keep' } },
          inbox: { view: 'canvas', canvasViewport: invalid },
          upcoming: { view: 'list' },
        },
      }),
    );
    const owner = new SettingsPersistenceCoordinator(port);
    const { settings } = await owner.loadSettings(DEFAULT_SETTINGS);
    const views = expectDefined(settings.listViewStates);
    const today = expectDefined(views['today']);
    expect(today.canvasViewport).toEqual({ ...invalid, scale: 1 });
    expect(views['inbox']?.canvasViewport).toBeUndefined();
    expect(views['inbox']?.view).toBe('canvas');
    expect(views['upcoming']?.canvasViewport).toBeUndefined();
    const position = { centerX: -26.5, centerY: 302, scale: 1.2 };
    today.canvasViewport = position;
    const original = port.stateText;
    await owner.saveSettings(settings);
    expect(port.stateText).toBe(original);
    await owner.saveViewState(settings);
    expect(savedTagViews(port)['today']).toMatchObject({
      canvasViewport: { ...position, future: 'keep' },
    });
    expect(JSON.parse(expectDefined(port.stateText))).toMatchObject({
      recovery: { malformedViews: { listViewStates: { inbox: { canvasViewport: invalid } } } },
    });
    const loaded = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);
    expect(loaded.settings.listViewStates?.['today']?.canvasViewport).toEqual(position);
  });
  it('loads legacy tray visibility and round-trips the per-view tray filter and height', async () => {
    const port = memoryPort(
      markedStatic(),
      stateEnvelope({
        listViewStates: {
          today: { view: 'canvas', canvas: { showUnlinked: true, future: 'keep' } },
          inbox: { view: 'canvas', canvas: { showUnlinked: false } },
        },
      }),
    );
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings, notices } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(notices).toEqual([]);
    const canvas = expectDefined(settings.listViewStates?.['today']?.canvas);
    expect(canvas).toMatchObject({ showUnlinked: true, unlinkedFilter: 'active', unlinkedRows: 1 });
    for (const [unlinkedFilter, unlinkedRows] of [
      ['all', 2],
      ['active', 1],
    ] as const) {
      Object.assign(canvas, { unlinkedFilter, unlinkedRows });
      await coordinator.saveViewState(settings);
      const { settings: loaded } = await new SettingsPersistenceCoordinator(port).loadSettings(
        DEFAULT_SETTINGS,
      );
      expect(loaded.listViewStates?.['today']?.canvas).toMatchObject({
        unlinkedFilter,
        unlinkedRows,
      });
      expect(loaded.listViewStates?.['inbox']?.canvas?.showUnlinked).toBe(false);
      expect(savedTagViews(port)['today']).toMatchObject({
        canvas: { future: 'keep', showUnlinked: true },
      });
    }
  });
  it('saves Canvas changes only with the view and preserves inactive layouts and extensions', async () => {
    const port = memoryPort(
      markedStatic(),
      stateEnvelope({
        listViewStates: {
          today: {
            groupBy: 'tag',
            sortBy: { field: 'title', dir: 'desc' },
            view: 'canvas',
            kanban: { descriptionLines: 0 },
            timeline: { scale: 'week' },
            canvas: {
              hiddenStatuses: ['status-3'],
              descriptionLines: 'full',
              showMetadata: false,
              showGrid: false,
              sortBy: { field: 'date', dir: 'asc', futureSort: 7 },
              futureCanvas: { keep: true },
            },
          },
          inbox: { view: 'list' },
        },
      }),
    );
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings, notices } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(notices).toEqual([]);
    const today = expectDefined(settings.listViewStates?.['today']);
    expect(today.canvas).toEqual({
      hiddenStatuses: ['status-3'],
      descriptionLines: 'full',
      showMetadata: false,
      showGrid: false,
      showUnlinked: true,
      unlinkedFilter: 'active',
      unlinkedRows: 1,
      sortBy: { field: 'date', dir: 'asc' },
    });
    const canvas = expectDefined(today.canvas);
    canvas.showUnlinked = false;
    canvas.sortBy = { field: 'tracked', dir: 'desc' };
    const initial = port.stateText;
    await coordinator.saveSettings(settings);
    expect(port.stateText).toBe(initial);
    expect(port.staticData).not.toHaveProperty('listViewStates');
    await coordinator.saveViewState(settings);
    const saved = savedTagViews(port);
    expect(saved['today']).toMatchObject({
      view: 'canvas',
      canvas: { sortBy: { futureSort: 7 }, futureCanvas: { keep: true } },
    });
    expect(saved['inbox']).not.toHaveProperty('canvas');
    const loaded = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);
    expect(loaded.settings.listViewStates?.['today']).toMatchObject({
      view: 'canvas',
      groupBy: 'tag',
      sortBy: { field: 'title', dir: 'desc' },
      kanban: { descriptionLines: 0 },
      timeline: { scale: 'week' },
      canvas: { showUnlinked: false, sortBy: { field: 'tracked', dir: 'desc' } },
    });
  });

  it('remembers branch order independently of legacy field sorting', async () => {
    const port = memoryPort(
      markedStatic(),
      stateEnvelope({
        listViewStates: { today: { view: 'canvas', canvas: { showGrid: false, future: 'keep' } } },
      }),
    );
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    const canvas = expectDefined(settings.listViewStates?.['today']?.canvas);
    expect(canvas.branchOrder).toBe(true);
    for (const branchOrder of [false, true]) {
      canvas.branchOrder = branchOrder;
      await coordinator.saveViewState(settings);
      expect(savedTagViews(port)['today']).toMatchObject({
        canvas: { branchOrder, future: 'keep' },
      });
      const loaded = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);
      expect(loaded.settings.listViewStates?.['today']?.canvas?.branchOrder).toBe(branchOrder);
    }
  });

  it('keeps malformed Canvas values for recovery and defaults only the invalid fields', async () => {
    const canvas = {
      unlinkedFilter: 'none',
      unlinkedRows: 99,
      showGrid: 1,
      showUnlinked: false,
      hiddenStatuses: [false, 'status-2', 'status-2'],
      descriptionLines: 8,
      sortBy: { field: 'unknown', dir: 'up' },
    };
    const port = memoryPort(
      markedStatic(),
      stateEnvelope({ listViewStates: { today: { view: 'canvas', groupBy: 'tag', canvas } } }),
    );
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    const today = expectDefined(settings.listViewStates?.['today']);
    expect(today).toMatchObject({
      view: 'canvas',
      groupBy: 'tag',
      canvas: {
        showGrid: true,
        showUnlinked: false,
        unlinkedFilter: 'active',
        unlinkedRows: 1,
        hiddenStatuses: ['status-2'],
        descriptionLines: 1,
        sortBy: { field: 'date', dir: 'asc' },
      },
    });
    delete today.view;
    await coordinator.saveViewState(settings);
    expect(savedTagViews(port)['today']).not.toHaveProperty('view');
    expect(JSON.parse(expectDefined(port.stateText))).toMatchObject({
      recovery: { malformedViews: { listViewStates: { today: { canvas } } } },
    });
  });
});

describe('Tasks Timeline saved view compatibility', () => {
  it('round-trips independent Timeline preferences and unknown nested extensions through the real coordinator', async () => {
    const port = memoryPort(
      markedStatic(),
      stateEnvelope({
        listViewStates: {
          'project:Alpha.md': {
            groupBy: 'tag',
            sortBy: { field: 'title', dir: 'desc' },
            filters: [],
            view: 'timeline',
            timeline: {
              groupBy: 'status',
              scale: 'week',
              showScheduled: false,
              sortBy: { field: 'date', dir: 'asc', futureSort: 7 },
              futureTimeline: { keep: true },
            },
          },
        },
      }),
    );
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(settings.listViewStates?.['project:Alpha.md']).toMatchObject({
      view: 'timeline',
      groupBy: 'tag',
      sortBy: { field: 'title', dir: 'desc' },
      timeline: {
        groupBy: 'status',
        scale: 'week',
        showScheduled: false,
        sortBy: { field: 'date', dir: 'asc' },
      },
    });
    await coordinator.saveViewState(settings);
    expect(JSON.parse(port.stateText ?? '{}')).toMatchObject({
      views: {
        listViewStates: {
          'project:Alpha.md': {
            timeline: { futureTimeline: { keep: true }, sortBy: { futureSort: 7 } },
          },
        },
      },
    });
    expect(port.staticData).not.toHaveProperty('listViewStates');
  });
  it('recovers malformed Timeline values and retains the original for recovery', async () => {
    const port = memoryPort(
      markedStatic(),
      stateEnvelope({
        listViewStates: {
          today: {
            groupBy: 'none',
            sortBy: { field: 'title', dir: 'desc' },
            filters: [],
            view: 'timeline',
            timeline: { scale: 'unknown', showScheduled: 42 },
          },
        },
      }),
    );
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(settings.listViewStates?.['today']).toMatchObject({
      view: 'timeline',
      timeline: { scale: 'month', showScheduled: true },
    });
    await coordinator.saveViewState(settings);
    expect(JSON.parse(port.stateText ?? '{}')).toMatchObject({
      recovery: {
        malformedViews: {
          listViewStates: { today: { timeline: { scale: 'unknown', showScheduled: 42 } } },
        },
      },
    });
  });
});

describe('queued note view persistence', () => {
  it.each([false, true])(
    'does not revive deleted preferences when recreation is queued=%s',
    async (queued) => {
      const key = 'project:Projects/Reused.md';
      const port = memoryPort(
        markedStatic(),
        stateEnvelope({
          listViewStates: {
            [key]: {
              ...getListViewDefaults(key),
              timeline: { ...defaultTaskTimelineSettings(), scale: 'year' },
              futureList: 7,
            },
          },
        }),
      );
      const coordinator = new SettingsPersistenceCoordinator(port);
      const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
      const gate = deferred<void>();
      const write = port.state.write;
      port.state.write = async (path, text) => {
        await gate.promise;
        await write(path, text);
      };
      settings.sectionCollapse.tags = true;
      const first = coordinator.saveViewState(settings);
      expect(rebaseSavedNotePath(settings, { type: 'deleted', path: 'Projects/Reused.md' })).toBe(
        true,
      );
      const deletion = coordinator.saveViewState(settings);
      const recreate = () => {
        expectDefined(settings.listViewStates)[key] = {
          ...getListViewDefaults(key),
          filters: [{ type: 'tag', value: '#fresh' }],
        };
        return coordinator.saveViewState(settings);
      };
      const pending = queued ? recreate() : undefined;
      gate.resolve();
      await Promise.all([first, deletion]);
      if (pending === undefined) await recreate();
      else await pending;
      expect(savedTagViews(port)[key]).toEqual({
        ...getListViewDefaults(key),
        filters: [{ type: 'tag', value: '#fresh' }],
      });
      const reloaded = await new SettingsPersistenceCoordinator(port).loadSettings(
        DEFAULT_SETTINGS,
      );
      expect(reloaded.settings.listViewStates?.[key]?.timeline).toBeUndefined();
    },
  );

  it('moves source extensions instead of reviving stale destination settings on a vault rename', async () => {
    const oldKey = 'project:Projects/Old.md',
      newKey = 'project:Projects/New.md';
    const port = memoryPort(
      markedStatic(),
      stateEnvelope({
        listViewStates: {
          [oldKey]: {
            ...getListViewDefaults(oldKey),
            futureList: { owner: 'old' },
            sortBy: { field: 'title', dir: 'desc', futureSort: 7 },
          },
          [newKey]: {
            ...getListViewDefaults(newKey),
            timeline: { ...defaultTaskTimelineSettings(), scale: 'year' },
            futureList: { owner: 'stale' },
          },
        },
      }),
    );
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    const app = await createAppWithFiles({ 'Projects/Old.md': '' });
    const saved = deferred<void>();
    const owner = new ViewStatePathOwner(
      (change) => coordinator.rebaseNotePath(settings, change),
      async () => {
        await coordinator.saveViewState(settings);
        saved.resolve();
      },
    );
    owner.listen(app.vault);
    await app.vault.rename(
      expectDefined(app.vault.getFileByPath('Projects/Old.md')),
      'Projects/New.md',
    );
    owner.flushPendingSave();
    await saved.promise;
    expect(savedTagViews(port)[oldKey]).toBeUndefined();
    expect(savedTagViews(port)[newKey]).toMatchObject({
      futureList: { owner: 'old' },
      sortBy: { field: 'title', dir: 'desc', futureSort: 7 },
    });
    expect(savedTagViews(port)[newKey]).not.toHaveProperty('timeline');
  });
});

describe('settings draft Retry through the persistence coordinator', () => {
  function retryDraft(): void {
    const fragment = (vi.mocked(Notice).mock.results[0]?.value as ConnectedNoticeFixture).messageEl;
    expectDefined(fragment.querySelector('button')).click();
  }

  it('retries a rejected static write with current project settings and unknown static extensions', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const port = memoryPort(markedStatic({ futureStatic: { keep: 'static' } }), stateEnvelope());
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    const durableBefore = structuredClone(port.staticData);
    const failure = new Error('static unavailable');
    vi.mocked(port.saveStatic).mockRejectedValueOnce(failure);
    settings.projects.membershipQuery = 'Projects/ and #first';
    saveSettingsDraft({
      owner: coordinator,
      action: 'save project membership query',
      save: () => coordinator.saveSettings(settings),
    });
    await flushMicrotasks();
    expect(port.staticData).toEqual(durableBefore);
    settings.projects.membershipQuery = 'Projects/ and #latest';
    retryDraft();
    await flushMicrotasks();
    expect(port.staticData).toMatchObject({
      futureStatic: { keep: 'static' },
      projects: { membershipQuery: 'Projects/ and #latest' },
    });
    const reloaded = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);
    expect(reloaded.settings.projects.membershipQuery).toBe('Projects/ and #latest');
    expect(Notice).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledExactlyOnceWith(
      '[abyss-tasks] Could not save project membership query',
      { cause: failure },
    );
  });

  it('retries current static then view drafts after the view write fails and retains nested extensions', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const port = memoryPort(
      markedStatic({ futureStatic: { keep: true } }),
      stateEnvelope({
        futureView: { keep: true },
        projects: {
          futureProject: { keep: 'project' },
          table: {
            ...structuredClone(DEFAULT_SETTINGS.projects.table),
            futureTable: { keep: 'table' },
          },
        },
      }),
    );
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    const durableView = port.stateText;
    const failure = new Error('state unavailable');
    vi.mocked(port.state.write).mockRejectedValueOnce(failure);
    settings.projects.createFolder = 'Projects/First';
    settings.projects.table.groupBy = 'start';
    const save = async (): Promise<void> => {
      await coordinator.saveSettings(settings);
      await coordinator.saveViewState(settings);
    };
    port.writes.length = 0;
    saveSettingsDraft({ owner: coordinator, action: 'save project settings', save });
    await flushMicrotasks();
    expect(port.staticData).toMatchObject({ projects: { createFolder: 'Projects/First' } });
    expect(port.stateText).toBe(durableView);
    settings.projects.createFolder = 'Projects/Latest';
    settings.projects.table.groupBy = 'end';
    retryDraft();
    await flushMicrotasks();
    expect(port.writes).toEqual(['data.json', 'data.json', STATE_PATH]);
    expect(port.staticData).toMatchObject({
      futureStatic: { keep: true },
      projects: { createFolder: 'Projects/Latest' },
    });
    expect(JSON.parse(expectDefined(port.stateText))).toMatchObject({
      views: {
        futureView: { keep: true },
        projects: {
          futureProject: { keep: 'project' },
          table: { groupBy: 'end', futureTable: { keep: 'table' } },
        },
      },
    });
    const reloaded = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);
    expect(reloaded.settings.projects.createFolder).toBe('Projects/Latest');
    expect(reloaded.settings.projects.table.groupBy).toBe('end');
    expect(Notice).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledExactlyOnceWith('[abyss-tasks] Could not save project settings', {
      cause: failure,
    });
  });

  it.each(['phase', 'status'] as const)(
    'keeps durable legacy evidence after a failed resolution and retries the live %s source',
    async (source) => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const projects = structuredClone(DEFAULT_SETTINGS.projects);
      projects.statusProperty = '';
      projects.statusMigration = {
        issue: source === 'phase' ? 'conflicting-properties' : 'invalid-statuses',
        legacyStatuses: [
          { id: 'legacy', match: { kind: 'property', property: 'status', value: 'active' } },
        ],
        propertyCandidates: source === 'phase' ? ['status', 'phase'] : [],
      };
      const durableMigration = structuredClone(projects.statusMigration);
      const port = memoryPort(
        markedStatic({ projects, futureStatic: { keep: true } }),
        stateEnvelope(),
      );
      const coordinator = new SettingsPersistenceCoordinator(port);
      const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
      const failure = new Error('migration write unavailable');
      vi.mocked(port.saveStatic).mockRejectedValueOnce(failure);
      settings.projects.statusProperty = source;
      delete settings.projects.statusMigration;
      saveSettingsDraft({
        owner: coordinator,
        action: 'resolve project status migration',
        save: () => coordinator.saveSettings(settings),
      });
      await flushMicrotasks();
      const recovered = await new SettingsPersistenceCoordinator(port).loadSettings(
        DEFAULT_SETTINGS,
      );
      expect(recovered.settings.projects.statusMigration).toEqual(durableMigration);
      expect(recovered.settings.projects.statusProperty).toBe('');
      Object.assign(settings.projects, {
        statusProperty: source === 'phase' ? 'Latest phase' : 'Latest status',
      });
      retryDraft();
      await flushMicrotasks();
      const reloaded = await new SettingsPersistenceCoordinator(port).loadSettings(
        DEFAULT_SETTINGS,
      );
      expect(reloaded.settings.projects.statusProperty).toBe(
        source === 'phase' ? 'Latest phase' : 'Latest status',
      );
      expect(reloaded.settings.projects.statusMigration).toBeUndefined();
      expect(port.staticData).toMatchObject({ futureStatic: { keep: true } });
      expect(Notice).toHaveBeenCalledOnce();
      expect(log).toHaveBeenCalledExactlyOnceWith(
        '[abyss-tasks] Could not resolve project status migration',
        { cause: failure },
      );
    },
  );
});

describe('provider settings ownership', () => {
  it('restores the three role pickers, their secret bindings, and a rotated compatible endpoint', async () => {
    const { ProviderSettingsSection } =
      await import('../src/settings/sections/ProviderSettingsSection');
    const { ProviderSecrets } = await import('../src/ai/providers/ProviderSecrets');
    const { providerSecretBindings } = await import('../src/ai/providers/providerSettings');
    const app = await createAppWithFiles({});
    const port = memoryPort(markedStatic({}), stateEnvelope());
    const secrets = new Map(
      ['llm-key', 'speech-key', 'search-key', 'local-key'].map((id) => [
        id,
        `synthetic-private-${id}`,
      ]),
    );
    const chooseKey = vi.spyOn(SecretComponent.prototype, 'onChange');
    const pickLastKey = (id: string) => expectDefined(chooseKey.mock.lastCall?.[0])(id);
    async function open() {
      const coordinator = new SettingsPersistenceCoordinator(port);
      const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
      const bindings = new ProviderSecrets(
        {
          getSecret: (id) => secrets.get(id) ?? null,
          setSecret: () => undefined,
        },
        () => providerSecretBindings(settings.commandMode),
      );
      const writes: Array<Promise<void>> = [];
      const section = new ProviderSettingsSection({
        app,
        settings: () => settings.commandMode,
        setSettings: (value) => {
          settings.commandMode = value;
        },
        secrets: bindings,
        models: {
          list: async () => [
            { id: 'fixture-llm', name: 'Synthetic LLM' },
            { id: 'whisper-large-v3', name: 'Speech' },
          ],
        },
        save: () => {
          const pending = coordinator.saveSettings(settings);
          writes.push(pending);
          return pending;
        },
      });
      const container = createDiv();
      section.render(container);
      const get = (label: string) =>
        expectDefined(
          container.querySelector<HTMLInputElement | HTMLSelectElement>(`[aria-label="${label}"]`),
        );
      const change = (label: string, value: string) => {
        const input = get(label);
        input.value = value;
        input.dispatchEvent(
          new Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }),
        );
      };
      return {
        get,
        change,
        bindings,
        close: async () => {
          section.dispose();
          await Promise.all(writes);
        },
      };
    }
    const first = await open();
    first.change('Agent provider', 'groq');
    await pickLastKey('llm-key');
    first.change('Voice provider', 'groq');
    await pickLastKey('speech-key');
    first.change('Search provider', 'brave');
    await pickLastKey('search-key');
    await flushMicrotasks(0);
    first.change('Agent model', 'fixture-llm');
    first.change('Voice model', 'whisper-large-v3');
    await first.close();
    const second = await open();
    expect(second.get('Agent model').value).toBe('fixture-llm');
    expect(second.get('Voice model').value).toBe('whisper-large-v3');
    expect(second.get('Search provider').value).toBe('brave');
    expect(second.bindings.resolve('groq')).toBe('synthetic-private-llm-key');
    expect(second.bindings.resolve('groq', 'voice')).toBe('synthetic-private-speech-key');
    expect(second.bindings.resolve('brave')).toBe('synthetic-private-search-key');
    second.change('Agent provider', 'openai-compatible');
    second.change('Agent API base URL', 'http://localhost:11434/v1');
    second.change('Agent model', 'local-llm');
    await pickLastKey('local-key');
    await second.close();
    expect(port.staticData).toMatchObject({
      commandMode: {
        compatibleAgent: { secret: { id: 'local-key', baseURL: 'http://localhost:11434/v1' } },
      },
    });
    const third = await open();
    expect(third.get('Agent model').value).toBe('local-llm');
    third.change('Agent API base URL', 'https://other.example/v1');
    await third.close();
    const restored = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);
    expect(parseProviderSettings(restored.settings.commandMode)).toMatchObject({
      provider: 'openai-compatible',
      model: 'local-llm',
      voice: 'groq',
      voiceModel: 'whisper-large-v3',
      search: 'brave',
      secrets: { groq: 'llm-key', voice: { groq: 'speech-key' }, brave: 'search-key' },
    });
    expect(parseProviderSettings(restored.settings.commandMode).compatibleAgent).toEqual({
      baseURL: 'https://other.example/v1',
      model: 'local-llm',
    });
    expect(JSON.stringify(port.staticData)).not.toContain('synthetic-private-');
    expect(port.stateText).not.toContain('synthetic-private-');
    expect(JSON.parse(expectDefined(port.stateText))).not.toHaveProperty('views.commandMode');
  });
  it('loads defaults for old data and keeps provider choices and unknown extensions in static settings', async () => {
    const port = memoryPort(markedStatic({ futureExtension: { keep: true } }), stateEnvelope());
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(settings.commandMode).toMatchObject({
      provider: 'disabled',
      search: 'agent',
      voice: 'disabled',
      voiceInputMode: 'manual',
    });
    settings.commandMode = {
      ...parseProviderSettings(settings.commandMode),
      voiceInputMode: 'continuous',
      search: 'tavily',
      provider: 'groq',
      model: 'qwen/qwen3.8-27b',
      futureProviderOption: { keep: true },
    };
    await coordinator.saveSettings(settings);
    expect(port.staticData).toMatchObject({
      commandMode: {
        provider: 'groq',
        model: 'qwen/qwen3.8-27b',
        search: 'tavily',
        futureProviderOption: { keep: true },
      },
      futureExtension: { keep: true },
    });
    const writes = port.writes.length;
    settings.sectionCollapse.tags = !settings.sectionCollapse.tags;
    await coordinator.saveViewState(settings);
    expect(port.writes.slice(writes)).toEqual([STATE_PATH]);
    expect(JSON.parse(port.stateText ?? '{}')).not.toHaveProperty('views.commandMode');
    const loaded = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);
    expect(loaded.settings.commandMode).toMatchObject({
      voiceInputMode: 'continuous',
      search: 'tavily',
      futureProviderOption: { keep: true },
    });
  });
  it('keeps older explicit LLM and speech choices and their shared native secret without rewriting them', async () => {
    const { ProviderConnections } = await import('../src/ai/providers/ProviderConnections');
    const { ProviderSecrets } = await import('../src/ai/providers/ProviderSecrets');
    const { NativeProviderTransport } = await import('../src/ai/providers/NativeProviderTransport');
    const legacy = {
      provider: 'groq',
      model: 'legacy-llm',
      voice: 'groq',
      voiceModel: 'whisper-large-v3',
      secrets: { groq: 'legacy-key' },
      voiceInputMode: 'continuous',
      future: { keep: true },
    };
    const port = memoryPort(markedStatic({ commandMode: legacy }), stateEnvelope());
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    const transport = new NativeProviderTransport(
      async () => {
        throw new Error('Unexpected request');
      },
      () => () => {},
    );
    const connections = new ProviderConnections(
      new ProviderSecrets(
        {
          getSecret: (id) => (id === 'legacy-key' ? 'synthetic-shared' : null),
          setSecret: () => {},
        },
        () => legacy.secrets,
      ),
      transport,
    );
    try {
      expect(connections.availability(settings.commandMode)).toEqual({ agent: true, voice: true });
      expect(parseProviderSettings(settings.commandMode)).toMatchObject(legacy);
      await coordinator.saveSettings(settings);
      expect(port.staticData).toMatchObject({ commandMode: legacy });
      expect((await coordinator.loadSettings(DEFAULT_SETTINGS)).settings.commandMode).toEqual(
        legacy,
      );
    } finally {
      transport.dispose();
    }
  });
});

describe('unsupported provider configuration recovery', () => {
  it.each(
    [
      { provider: 'gateway', extension: { keep: true } },
      { provider: 'openai', model: '', extension: { keep: true } },
      { provider: 'openai', search: 'future-search', extension: { keep: true } },
      { provider: 'openrouter', voice: 'future-voice', extension: { keep: true } },
      ['future-configuration'],
      null,
      42,
      true,
      'future-configuration',
    ].map((commandMode) => ({ commandMode })),
  )(
    'preserves unsupported %j through ordinary static and view saves while execution stays blocked',
    async ({ commandMode }) => {
      const { ProviderConnections } = await import('../src/ai/providers/ProviderConnections');
      const { ProviderSecrets } = await import('../src/ai/providers/ProviderSecrets');
      const { NativeProviderTransport } =
        await import('../src/ai/providers/NativeProviderTransport');
      const getSecret = vi.fn(() => 'synthetic-key');
      const request = vi.fn(async () => {
        throw new Error('No request expected');
      });
      const transport = new NativeProviderTransport(request, () => () => undefined);
      const connections = new ProviderConnections(
        new ProviderSecrets({ getSecret, setSecret: () => undefined }),
        transport,
      );
      const port = memoryPort(
        markedStatic({ commandMode, taskPrefix: '#existing' }),
        stateEnvelope(),
      );
      const coordinator = new SettingsPersistenceCoordinator(port);
      const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
      expect(settings.taskPrefix).toBe('#existing');
      expect(settings.commandMode).toEqual(commandMode);
      expect(() => connections.model(parseProviderSettings(settings.commandMode))).toThrow(
        expect.objectContaining({ code: 'invalid-request' }),
      );
      expect(getSecret).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
      transport.dispose();
      settings.taskPrefix = '#changed';
      await coordinator.saveSettings(settings);
      await coordinator.saveViewState({
        ...settings,
        sectionCollapse: { ...settings.sectionCollapse, tags: true },
      });
      expect(port.staticData).toMatchObject({ commandMode, taskPrefix: '#changed' });
      expect(
        (await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS)).settings
          .commandMode,
      ).toEqual(commandMode);
    },
  );
});

it('repairs only explicitly selected provider fields and retains unsupported siblings and extensions', async () => {
  const { ProviderSettingsSection } =
    await import('../src/settings/sections/ProviderSettingsSection');
  const { ProviderSecrets } = await import('../src/ai/providers/ProviderSecrets');
  const commandMode = {
    provider: 'gateway',
    model: '',
    search: 'future-search',
    voice: 'future-voice',
    future: { keep: true },
  };
  const port = memoryPort(markedStatic({ commandMode }), stateEnvelope());
  const coordinator = new SettingsPersistenceCoordinator(port);
  const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
  const section = new ProviderSettingsSection({
    app: await createAppWithFiles({}),
    settings: () => settings.commandMode,
    setSettings: (value) => {
      settings.commandMode = value;
    },
    save: () => coordinator.saveSettings(settings),
    secrets: new ProviderSecrets({ getSecret: () => null, setSecret: () => undefined }),
  });
  const container = createDiv();
  section.render(container);
  const change = (label: string, value: string): void => {
    const select = expectDefined(
      container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`),
    );
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  };
  expect(container.textContent).toContain('Provider settings need attention.');
  expect(
    container.querySelector<HTMLSelectElement>('select[aria-label="Agent provider"]')?.value,
  ).toBe('');
  expect(container.querySelector('input[type=password]')).toBeNull();
  change('Agent provider', 'openai');
  expect(settings.commandMode).toEqual({ ...commandMode, provider: 'openai', model: 'gpt-6-luna' });
  expect(() => parseProviderSettings(settings.commandMode)).toThrow();
  change('Search provider', 'openai');
  expect(() => parseProviderSettings(settings.commandMode)).toThrow();
  change('Voice provider', 'disabled');
  expect(parseProviderSettings(settings.commandMode)).toMatchObject({
    provider: 'openai',
    model: 'gpt-6-luna',
    search: 'openai',
    voice: 'disabled',
    future: { keep: true },
  });
  await coordinator.saveSettings(settings);
  expect(
    (await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS)).settings
      .commandMode,
  ).toEqual(settings.commandMode);
  expect(container.textContent).not.toContain('Provider settings need attention.');
  section.dispose();
});

it.each([
  {
    label: 'Agent provider',
    selected: 'anthropic',
    expected: { provider: 'anthropic', model: 'claude-haiku-5-5' },
    stored: { provider: 'anthropic' },
  },
  {
    label: 'Voice provider',
    selected: 'groq',
    expected: { provider: 'disabled', voice: 'groq', voiceModel: 'whisper-large-v3-turbo' },
    stored: { voice: 'groq' },
  },
])(
  'keeps malformed provider data until an explicit $label selection replaces it',
  async ({ label, selected, expected, stored }) => {
    const { ProviderSettingsSection } =
      await import('../src/settings/sections/ProviderSettingsSection');
    const { ProviderSecrets } = await import('../src/ai/providers/ProviderSecrets');
    const port = memoryPort(markedStatic({ commandMode: null }), stateEnvelope());
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    const section = new ProviderSettingsSection({
      app: await createAppWithFiles({}),
      settings: () => settings.commandMode,
      setSettings: (value) => {
        settings.commandMode = value;
      },
      save: () => coordinator.saveSettings(settings),
      secrets: new ProviderSecrets({ getSecret: () => null, setSecret: () => undefined }),
    });
    const container = createDiv();
    section.render(container);
    expect(settings.commandMode).toBeNull();
    expect(
      container.querySelector<HTMLInputElement>('select[aria-label="Agent model"]')?.disabled,
    ).toBe(true);
    const select = expectDefined(
      container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`),
    );
    expect(select.disabled).toBe(false);
    select.value = selected;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(parseProviderSettings(settings.commandMode)).toMatchObject(expected);
    await coordinator.saveSettings(settings);
    expect(port.staticData).toMatchObject({ commandMode: stored });
    section.dispose();
  },
);

it('corrects an invalid model without replacing the selected billing provider or extensions', async () => {
  const { ProviderSettingsSection } =
    await import('../src/settings/sections/ProviderSettingsSection');
  const { ProviderSecrets } = await import('../src/ai/providers/ProviderSecrets');
  const port = memoryPort(
    markedStatic({
      commandMode: { provider: 'openai', model: '', search: 'agent', voice: 'disabled', future: 7 },
    }),
    stateEnvelope(),
  );
  const coordinator = new SettingsPersistenceCoordinator(port);
  const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
  const section = new ProviderSettingsSection({
    app: await createAppWithFiles({}),
    settings: () => settings.commandMode,
    setSettings: (value) => {
      settings.commandMode = value;
    },
    save: () => coordinator.saveSettings(settings),
    secrets: new ProviderSecrets({ getSecret: () => null, setSecret: () => undefined }),
  });
  const container = createDiv();
  section.render(container);
  const model = expectDefined(
    container.querySelector<HTMLInputElement>('select[aria-label="Agent model"]'),
  );
  model.value = 'gpt-6-luna';
  model.dispatchEvent(new Event('change'));
  expect(parseProviderSettings(settings.commandMode)).toMatchObject({
    provider: 'openai',
    model: 'gpt-6-luna',
    future: 7,
  });
  expect(container.textContent).not.toContain('Provider settings need attention.');
  section.dispose();
});

it('round trips, renames and clears independent grouping prefixes without touching static or unknown settings', async () => {
  const port = memoryPort(
    markedStatic(),
    stateEnvelope({
      listViewStates: { today: { groupBy: 'tag', kanban: { future: 1 }, timeline: { future: 2 } } },
    }),
  );
  const owner = new SettingsPersistenceCoordinator(port);
  const { settings } = await owner.loadSettings(DEFAULT_SETTINGS);
  const today = expectDefined(settings.listViewStates?.['today']);
  expect(today.tagGroupPrefixes).toBeUndefined();
  today.tagGroupPrefixes = ['#Project', '#2026'];
  expectDefined(today.kanban).tagGroupPrefixes = ['#project/dev', '#2026'];
  expectDefined(today.timeline).tagGroupPrefixes = ['#effort', '#2026'];
  const initial = port.stateText;
  await owner.saveSettings(settings);
  expect(port.stateText).toBe(initial);
  expect(port.staticData).not.toHaveProperty('listViewStates');
  await owner.saveViewState(settings);
  const reader = new SettingsPersistenceCoordinator(port);
  const loaded = await reader.loadSettings(DEFAULT_SETTINGS);
  expect(loaded.settings.listViewStates?.['today']).toMatchObject({
    tagGroupPrefixes: ['#Project', '#2026'],
    kanban: { tagGroupPrefixes: ['#project/dev', '#2026'] },
    timeline: { tagGroupPrefixes: ['#effort', '#2026'] },
  });
  await reader.renameTagViewState(loaded.settings, {
    oldTag: '#project',
    newTag: '#work',
    scope: 'prefix',
  });
  const renamed = expectDefined(loaded.settings.listViewStates?.['today']);
  expect(renamed.tagGroupPrefixes).toEqual(['#work', '#2026']);
  expect(renamed.kanban?.tagGroupPrefixes).toEqual(['#work/dev', '#2026']);
  delete renamed.tagGroupPrefixes;
  delete expectDefined(renamed.kanban).tagGroupPrefixes;
  delete expectDefined(renamed.timeline).tagGroupPrefixes;
  await reader.saveViewState(loaded.settings);
  const saved = savedTagViews(port)['today'];
  expect(saved).toMatchObject({ kanban: { future: 1 }, timeline: { future: 2 } });
  for (const layout of ['', 'kanban.', 'timeline.'])
    expect(saved).not.toHaveProperty(`${layout}tagGroupPrefixes`);
});

it('keeps malformed grouping preferences in recovery and falls back to all tags', async () => {
  const bad = ['#abc', false];
  const port = memoryPort(
    markedStatic(),
    stateEnvelope({
      listViewStates: {
        today: { groupBy: 'tag', tagGroupPrefixes: bad, kanban: { tagGroupPrefixes: 'wrong' } },
      },
    }),
  );
  const owner = new SettingsPersistenceCoordinator(port);
  const { settings } = await owner.loadSettings(DEFAULT_SETTINGS);
  const today = expectDefined(settings.listViewStates?.['today']);
  expect(today.tagGroupPrefixes).toBeUndefined();
  expect(today.kanban?.tagGroupPrefixes).toBeUndefined();
  await owner.saveViewState(settings);
  expect(JSON.parse(expectDefined(port.stateText))).toMatchObject({
    recovery: { malformedViews: { listViewStates: { today: { tagGroupPrefixes: bad } } } },
  });
});

it('keeps blocking options independent per layout, with all tasks visible in old views', async () => {
  const port = memoryPort(
    markedStatic(),
    stateEnvelope({
      listViewStates: {
        today: { view: 'list', kanban: { future: 'ok' }, timeline: { scale: 'week' } },
      },
    }),
  );
  const owner = new SettingsPersistenceCoordinator(port);
  const { settings } = await owner.loadSettings(DEFAULT_SETTINGS);
  const today = expectDefined(settings.listViewStates?.['today']);
  expect(today.dependencyFilter ?? 'all').toBe('all');
  today.dependencyFilter = 'blocked';
  expectDefined(today.kanban).dependencyFilter = 'unblocked';
  expectDefined(today.timeline).dependencyFilter = 'blocked';
  const initial = port.stateText;
  await owner.saveSettings(settings);
  expect(port.stateText).toBe(initial);
  await owner.saveViewState(settings);
  expect(savedTagViews(port)['today']).toMatchObject({ kanban: { future: 'ok' } });
  const loaded = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);
  expect(loaded.settings.listViewStates?.['today']).toMatchObject({
    dependencyFilter: 'blocked',
    kanban: { dependencyFilter: 'unblocked' },
    timeline: { dependencyFilter: 'blocked' },
  });
});

it('keeps interface and recognition language choices in data.json across upgrades', async () => {
  const fresh = await new SettingsPersistenceCoordinator(memoryPort(null, undefined)).loadSettings(
    DEFAULT_SETTINGS,
  );
  expect(fresh.settings).toMatchObject({ interfaceLanguage: 'auto', recognitionLanguages: ['en'] });
  const port = memoryPort({ firstDayOfWeek: 2, extension: 123 }, undefined);
  const owner = new SettingsPersistenceCoordinator(port);
  const { settings } = await owner.loadSettings(DEFAULT_SETTINGS);
  expect(settings.recognitionLanguages).toEqual(['en', 'ru']);
  settings.interfaceLanguage = 'zh';
  settings.recognitionLanguages = ['en', 'zh'];
  await owner.saveSettings(settings);
  expect(port.staticData).toMatchObject({
    extension: 123,
    interfaceLanguage: 'zh',
    recognitionLanguages: ['en', 'zh'],
  });
  expect(port.stateText ?? '').not.toContain('recognitionLanguages');
  const again = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);
  expect(again.settings.interfaceLanguage).toBe('zh');
  expect(again.settings.recognitionLanguages).toEqual(['en', 'zh']);
});

it('normalizes duplicate language choices and ignores unknown persisted ids', async () => {
  const port = memoryPort(
    {
      interfaceLanguage: 'constructor',
      recognitionLanguages: ['zh', 'zh', '../outside', 'ru', 'auto', '__proto__', null],
    },
    undefined,
  );
  const { settings } = await new SettingsPersistenceCoordinator(port).loadSettings(
    DEFAULT_SETTINGS,
  );
  expect(settings.interfaceLanguage).toBe('auto');
  expect(settings.recognitionLanguages).toEqual(['en', 'ru', 'zh']);
});

it('restores both badges when overlapping appearance saves from two panels fail', async () => {
  const tagOverrides = {
    '#task/idea': { displayName: 'Idea' },
    '#task/work': { color: '#41ae81' },
  };
  const tagGroups = [{ id: 'tasks', name: 'Tasks', mode: 'prefix', prefix: 'task', tagOverrides }];
  const port = memoryPort(markedStatic({ tagGroups }), stateEnvelope());
  const coordinator = new SettingsPersistenceCoordinator(port);
  const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
  const manager = new TagManager(
    null as never,
    settings,
    () => coordinator.saveSettings(settings),
    {
      check: () => 'ready',
      apply: async (_change, applyLive) => {
        applyLive();
      },
    },
  );
  const parent = expectDefined(resolveEffectiveTagGroups(settings, [])[0]);
  const failed = new Error('storage unavailable');
  vi.mocked(port.saveStatic).mockRejectedValueOnce(failed).mockRejectedValueOnce(failed);
  const results = await Promise.allSettled([
    manager.updateTagAppearance(parent, '#task/idea', { displayName: null }),
    manager.updateTagAppearance(parent, '#task/work', { color: null }),
  ]);
  expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected']);
  expect(settings.tagGroups).toEqual(tagGroups);
  settings.interfaceLanguage = 'zh';
  await coordinator.saveSettings(settings);
  expect(port.staticData).toMatchObject({ tagGroups });
});

it('roundtrips tag appearances in data.json without rewriting view state or extensions', async () => {
  const port = memoryPort(
    markedStatic({
      tagGroups: [
        { id: 'tasks', name: 'Tasks', mode: 'prefix', prefix: 'task', extension: 'kept' },
      ],
    }),
    stateEnvelope({ futureView: { keep: true } }),
  );
  const coordinator = new SettingsPersistenceCoordinator(port);
  const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
  const before = port.stateText;
  const manager = new TagManager(
    null as never,
    settings,
    () => coordinator.saveSettings(settings),
    {
      check: () => 'ready',
      apply: async (_change, applyLive) => {
        applyLive();
      },
    },
  );
  const parent = expectDefined(resolveEffectiveTagGroups(settings, ['#task/Idea'])[0]);
  await manager.updateTagAppearance(parent, '#task/Idea', {
    displayName: 'Idea',
    color: '#eabf45',
  });
  expect(port.writes).toEqual(['data.json']);
  expect(port.stateText).toBe(before);
  const reload = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);
  expect(reload.settings.tagGroups).toEqual([
    {
      id: 'tasks',
      name: 'Tasks',
      mode: 'prefix',
      prefix: 'task',
      extension: 'kept',
      tagOverrides: { '#task/idea': { displayName: 'Idea', color: '#eabf45' } },
    },
  ]);
});

describe('saved task tabs', () => {
  it('keeps an unknown layout and its extensions when adopting an older entry', async () => {
    const port = memoryPort(
      markedStatic(),
      stateEnvelope({
        listViewStates: {
          inbox: {
            view: 'future-layout',
            future: { keep: true },
            kanban: {},
          },
        },
      }),
    );
    const owner = new SettingsPersistenceCoordinator(port);
    const { settings } = await owner.loadSettings(DEFAULT_SETTINGS);
    await owner.saveViewState(settings);
    expect(savedTagViews(port)['inbox']).toMatchObject({
      view: 'future-layout',
      future: { keep: true },
    });
    const states = expectDefined(settings.listViewStates);
    states['inbox'] = changeTaskView(expectDefined(states['inbox']), 'inbox', {
      type: 'select',
      id: 'kanban',
    });
    await owner.saveViewState(settings);
    const next = new SettingsPersistenceCoordinator(port);
    const reloaded = await next.loadSettings(DEFAULT_SETTINGS);
    const restored = expectDefined(reloaded.settings.listViewStates);
    expect(restored['inbox']?.tabs?.items.map((t) => t.id)).toEqual(['list', 'kanban']);
    restored['inbox'] = changeTaskView(expectDefined(restored['inbox']), 'inbox', {
      type: 'select',
      id: 'list',
    });
    await next.saveViewState(reloaded.settings);
    expect(savedTagViews(port)['inbox']).toMatchObject({
      view: 'future-layout',
      future: { keep: true },
    });
  });

  it('renames a migrated grouping prefix once before the first reload', async () => {
    const port = memoryPort(
      markedStatic(),
      stateEnvelope({ listViewStates: { inbox: { kanban: { tagGroupPrefixes: ['#work'] } } } }),
    );
    const owner = new SettingsPersistenceCoordinator(port);
    const { settings } = await owner.loadSettings(DEFAULT_SETTINGS);
    await owner.renameTagViewState(settings, {
      oldTag: '#work',
      newTag: '#work/team',
      scope: 'prefix',
    });
    const board = changeTaskView(expectDefined(settings.listViewStates?.['inbox']), 'inbox', {
      type: 'select',
      id: 'kanban',
    });
    expect(board.kanban?.tagGroupPrefixes).toEqual(['#work/team']);
  });

  it('keeps extension fields on the same ID through switching, reordering and a reload', async () => {
    const port = memoryPort(
      markedStatic(),
      stateEnvelope({
        listViewStates: {
          inbox: {
            future: 'A',
            filters: [{ type: 'tag', value: '#alpha' }],
            tabs: {
              activeId: 'a',
              extra: 1,
              items: [
                { id: 'a', meta: 'first' },
                { id: 'b', meta: 'second', state: { future: 'B', filters: [], groupBy: 'tag' } },
              ],
            },
          },
        },
      }),
    );
    const owner = new SettingsPersistenceCoordinator(port);
    const { settings } = await owner.loadSettings(DEFAULT_SETTINGS);
    const states = expectDefined(settings.listViewStates);
    const first = expectDefined(states['inbox']);
    const second = changeTaskView(first, 'inbox', { type: 'select', id: 'b' });
    states['inbox'] = changeTaskView(second, 'inbox', { type: 'move', id: 'b', index: 0 });
    await owner.saveViewState(settings);
    expect(savedTagViews(port)['inbox']).toMatchObject({
      future: 'B',
      groupBy: 'tag',
      filters: [],
      tabs: {
        activeId: 'b',
        extra: 1,
        items: [
          { id: 'b', meta: 'second' },
          { id: 'a', meta: 'first', state: { future: 'A' } },
        ],
      },
    });
    const reloaded = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);
    const restored = expectDefined(reloaded.settings.listViewStates?.['inbox']);
    expect(restored.tabs?.items.map((tab) => tab.id)).toEqual(['b', 'a']);
    expect(changeTaskView(restored, 'inbox', { type: 'select', id: 'a' }).filters).toEqual([
      { type: 'tag', value: '#alpha' },
    ]);
  });

  it('adopts configured layouts on the next save, preserving filters, camera and the active view', async () => {
    const port = memoryPort(
      markedStatic(),
      stateEnvelope({
        listViewStates: {
          today: {
            view: 'kanban',
            groupBy: 'tag',
            filters: [{ type: 'tag', value: '#work' }],
            kanban: { groupBy: 'priority' },
            canvasViewport: { centerX: 11, centerY: 12, scale: 1 },
          },
        },
      }),
    );
    const owner = new SettingsPersistenceCoordinator(port);
    const { settings } = await owner.loadSettings(DEFAULT_SETTINGS);
    const view = expectDefined(settings.listViewStates?.['today']);
    expect(view.tabs?.items.map((t) => t.id)).toEqual(['list', 'kanban', 'canvas']);
    expect(view.tabs?.activeId).toBe('kanban');
    expect(port.writes).toEqual([]);
    view.filters.length = 0;
    await owner.saveViewState(settings);
    const loaded = await new SettingsPersistenceCoordinator(port).loadSettings(DEFAULT_SETTINGS);
    const tabs = expectDefined(loaded.settings.listViewStates?.['today']?.tabs);
    expect(tabs.items[0]?.state).toMatchObject({
      groupBy: 'tag',
      filters: [{ type: 'tag', value: '#work' }],
    });
    expect(tabs.items[2]?.state?.canvasViewport).toEqual({ centerX: 11, centerY: 12, scale: 1 });
    expect(tabs.items).toHaveLength(3);
    expect(port.writes).toEqual([STATE_PATH]);
  });
  it('moves inactive filters through note and tag renames and cleans up deleted statuses', async () => {
    const port = memoryPort(
      markedStatic(),
      stateEnvelope({
        listViewStates: {
          inbox: {
            tabs: {
              activeId: 'a',
              items: [
                { id: 'a' },
                {
                  id: 'b',
                  name: 'Plan',
                  icon: 'star',
                  extra: 1,
                  state: {
                    groupBy: 'tag',
                    filters: [
                      { type: 'tag', value: '#old' },
                      { type: 'file', filePath: 'A.md' },
                      { type: 'status', value: '?' },
                    ],
                    sortBy: { field: 'date', dir: 'asc', future: 7 },
                    tagGroupPrefixes: ['#old'],
                  },
                },
              ],
            },
          },
        },
      }),
    );
    const owner = new SettingsPersistenceCoordinator(port);
    const { settings } = await owner.loadSettings(DEFAULT_SETTINGS);
    owner.rebaseNotePath(settings, { type: 'renamed', oldPath: 'A.md', path: 'B.md' });
    removeTaskStatusViewState(settings, { id: 'old', symbol: '?' });
    await owner.renameTagViewState(settings, { oldTag: '#old', newTag: '#new', scope: 'prefix' });
    const saved = savedTagViews(port)['inbox'];
    expect(saved).toMatchObject({
      tabs: {
        items: [
          { id: 'a' },
          {
            id: 'b',
            name: 'Plan',
            icon: 'star',
            extra: 1,
            state: {
              tagGroupPrefixes: ['#new'],
              sortBy: { future: 7 },
              filters: [
                { type: 'tag', value: '#new' },
                { type: 'file', filePath: 'B.md' },
              ],
            },
          },
        ],
      },
    });
  });
  it('keeps damaged tab records for recovery without dropping the active filters', async () => {
    const tabs = { activeId: 'a', items: [{ id: 'a' }, { id: 'a' }] };
    const port = memoryPort(
      markedStatic(),
      stateEnvelope({
        listViewStates: { today: { filters: [{ type: 'tag', value: '#read' }], tabs } },
      }),
    );
    const owner = new SettingsPersistenceCoordinator(port);
    const { settings, notices } = await owner.loadSettings(DEFAULT_SETTINGS);
    expect(notices.length).toBeGreaterThan(0);
    expect(settings.listViewStates?.['today']?.filters).toEqual([{ type: 'tag', value: '#read' }]);
    await owner.saveViewState(settings);
    expect(JSON.parse(expectDefined(port.stateText))).toMatchObject({
      recovery: { malformedViews: { listViewStates: { today: { tabs } } } },
    });
  });
});

describe('note interactions', () => {
  it('starts on for a new vault and leaves existing checkboxes alone until enabled', async () => {
    const fresh = new SettingsPersistenceCoordinator(memoryPort(undefined, undefined));
    expect((await fresh.loadSettings(DEFAULT_SETTINGS)).settings).toMatchObject({
      noteTaskCheckboxes: true,
      noteTaskSuggestions: true,
    });
    const previous = markedStatic({ futureStatic: 42 });
    delete previous['noteTaskCheckboxes'];
    delete previous['noteTaskSuggestions'];
    const port = memoryPort(previous, stateEnvelope({}));
    const coordinator = new SettingsPersistenceCoordinator(port);
    const { settings } = await coordinator.loadSettings(DEFAULT_SETTINGS);
    expect(settings).toMatchObject({ noteTaskCheckboxes: false, noteTaskSuggestions: false });
    const original = structuredClone(port.staticData);
    settings.noteTaskCheckboxes = true;
    await coordinator.saveViewState(settings);
    expect(port.staticData).toEqual(original);
    expect(port.stateText).not.toContain('noteTask');
    await coordinator.saveSettings(settings);
    expect(port.staticData).toMatchObject({
      noteTaskCheckboxes: true,
      noteTaskSuggestions: false,
      futureStatic: 42,
    });
  });
});
