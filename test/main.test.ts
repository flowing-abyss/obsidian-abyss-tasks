import { App, Notice } from 'obsidian';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import ru from '../i18n/ru.json';
import type { CommandSessionStoragePort } from '../src/ai/CommandSessionStore';
import type { AppState } from '../src/app/AppState';
import TaskCalendarPlugin from '../src/main';
import { buildDefaultProjectKanbanSettings } from '../src/projects/projectKanbanSettings';
import { DEFAULT_SETTINGS, buildDefaultProjectsSettings } from '../src/settings/defaults';
import {
  SAVED_VIEW_STATE_SCHEMA_VERSION,
  STATIC_SAVED_VIEW_STATE_MARKER,
  ViewStateWritesSuspendedError,
} from '../src/settings/persistence';
import { latestSettingsSaveRevision } from '../src/settings/settingsSaveRevision';
import { CalendarSettingsTab } from '../src/settings/SettingsTab';
import type { TaskStorageSettings } from '../src/settings/taskStorageSettings';
import type { CalendarSettings } from '../src/settings/types';
import * as browserSearch from '../src/tasks/infrastructure/search/BrowserTaskSearchBackend';
import type { TaskIndex } from '../src/tasks/infrastructure/TaskIndex';
import type { PanelNavigator } from '../src/views/panelNavigation';
import { PANEL_VIEW_TYPE, PanelView } from '../src/views/PanelView';
import {
  createAppWithFiles,
  deferred,
  editSettingControl,
  expectDefined,
  flushMicrotasks,
  objectMatching,
  useRealMoment,
} from './helpers';
import { ConnectedNoticeFixture } from './support/connectedNoticeFixture';

useRealMoment();

const MANIFEST = {
  id: 'abyss-tasks',
  name: 'Abyss Tasks',
  version: '1.0.0',
} as ConstructorParameters<typeof TaskCalendarPlugin>[1];

const STATE_PATH = '.test-config/plugins/abyss-tasks/state.json';

interface StateAdapterLike {
  readonly exists: Mock<(path: string) => Promise<boolean>>;
  readonly read: Mock<(path: string) => Promise<string>>;
  readonly readBinary: Mock<(path: string) => Promise<ArrayBuffer>>;
  readonly write: Mock<(path: string, value: string) => Promise<void>>;
  readonly trashSystem: Mock<(path: string) => Promise<boolean>>;
  readonly rename: Mock<(from: string, to: string) => Promise<void>>;
}

function spyOnNotices() {
  return vi.spyOn(
    Notice.prototype as unknown as { constructor__(message: unknown, duration?: number): void },
    'constructor__',
  );
}

function noticeMessages(notices: ReturnType<typeof spyOnNotices>): unknown[] {
  return notices.mock.calls.map(([message]) => message);
}

interface WorkspaceLike {
  layoutReady: boolean;
  setLayoutReady__: () => void;
  getLeavesOfType: (type: string) => unknown[];
  getLeaf: (mode: unknown) => { setViewState: (state: unknown) => Promise<void> };
  revealLeaf: (leaf: unknown) => Promise<void> | void;
}

interface PluginLike {
  readonly languages: TaskCalendarPlugin['languages'];
  readonly providerConnections: TaskCalendarPlugin['providerConnections'];
  readonly rulesStore: TaskCalendarPlugin['rulesStore'];
  readonly ruleStatuses: TaskCalendarPlugin['ruleStatuses'];
  readonly search: TaskCalendarPlugin['search'];
  app: {
    workspace: WorkspaceLike;
    metadataCache: { trigger: (event: string, ...args: unknown[]) => void };
    vault: App['vault'];
    fileManager: App['fileManager'];
  };
  taskIndex: {
    initialize: () => Promise<void>;
    destroy: () => void;
    constructor: { name: string };
  };
  settings: CalendarSettings;
  data__: unknown;
  stateFiles__: Map<string, string>;
  stateAdapter__: StateAdapterLike;
  commands__: Map<string, { id: string; name: string }>;
  ribbonActions__: HTMLElement[];
  views__: Map<string, (...args: unknown[]) => unknown>;
  markdownCodeBlockProcessors__: Map<string, (...args: unknown[]) => unknown>;
  settingTabs__: unknown[];
  loadData: () => Promise<unknown>;
  saveData: (data: unknown) => Promise<void>;
  onload: () => Promise<void>;
  registerView: (type: string, factory: unknown) => void;
  onunload: () => void;
  loadSettings: () => Promise<void>;
  saveSettings: () => Promise<void>;
  saveTaskStorageSettings: (draft: TaskStorageSettings) => Promise<void>;
  saveViewState: () => Promise<void>;
  saveViewStateWithNotice: () => Promise<void>;
  refreshProjectTableSettings: () => void;
  refreshProjectSettings: () => void;
  openPanel: () => Promise<void>;
}

function makePlugin(data: Record<string, unknown> | null = null): PluginLike {
  const app = new App();
  const workspace = app.workspace as unknown as WorkspaceLike;
  // Keep layout NOT ready so onLayoutReady queues callbacks (lets onload finish before initialize fires)
  workspace.layoutReady = false;
  const stateFiles = new Map<string, string>();
  const directories = new Set<string>();
  const adapter = {
    mkdir: vi.fn(async (path: string) => {
      directories.add(path);
    }),
    list: vi.fn(async (path: string) => ({
      files: [...stateFiles.keys()].filter(
        (name) => name.startsWith(`${path}/`) && !name.slice(path.length + 1).includes('/'),
      ),
      folders: [],
    })),
    remove: vi.fn(async (path: string) => {
      stateFiles.delete(path);
    }),
    process: vi.fn(async (path: string, transform: (value: string) => string) => {
      const previous = stateFiles.get(path);
      if (previous === undefined) throw new Error('Missing file');
      const next = transform(previous);
      stateFiles.set(path, next);
      return next;
    }),
    exists: vi.fn(async (path: string) => stateFiles.has(path) || directories.has(path)),
    read: vi.fn(async (path: string) => {
      const value = stateFiles.get(path);
      if (value === undefined) throw new Error(`Missing ${path}`);
      return value;
    }),
    readBinary: vi.fn(async (path: string) => {
      const value = stateFiles.get(path);
      if (value === undefined) throw new Error(`Missing ${path}`);
      return new TextEncoder().encode(value).buffer;
    }),
    write: vi.fn(async (path: string, value: string) => {
      stateFiles.set(path, value);
    }),
    trashSystem: vi.fn(async (path: string) => stateFiles.delete(path)),
    rename: vi.fn(async (from: string, to: string) => {
      const value = stateFiles.get(from);
      if (value === undefined) throw new Error(`Missing ${from}`);
      stateFiles.delete(from);
      stateFiles.set(to, value);
    }),
  };
  Object.assign(app.vault, { adapter, configDir: '.test-config' });
  // This state-store adapter bypasses the package's in-memory stat implementation.
  Object.assign(app.vault, {
    refreshStat__(file: { path: string; stat: { size: number } }) {
      const content = stateFiles.get(file.path);
      if (content !== undefined) file.stat.size = new TextEncoder().encode(content).byteLength;
    },
  });

  const plugin = new TaskCalendarPlugin(app, MANIFEST) as unknown as PluginLike;
  // loadData() returns this.data__; seed it so loadSettings merges persisted values.
  plugin.data__ = data ?? {};
  plugin.stateFiles__ = stateFiles;
  plugin.stateAdapter__ = adapter;
  return plugin;
}

afterEach(() => {
  delete (window as unknown as Record<string, unknown>)['renderCalendar'];
});

describe('TaskCalendarPlugin loadSettings', () => {
  it('merges DEFAULT_SETTINGS with persisted data (persisted overrides)', async () => {
    const plugin = makePlugin({ taskPrefix: '#custom' });
    await plugin.loadSettings();
    expect(plugin.settings.taskPrefix).toBe('#custom');
    expect(plugin.settings.taskFilePath).toBe(DEFAULT_SETTINGS.taskFilePath);
  });

  it('loadData returns empty object -> settings equal DEFAULT_SETTINGS', async () => {
    const plugin = makePlugin();
    await plugin.loadSettings();
    // With deterministic status ids, no reset needed
    const expectedDefaults: CalendarSettings = {
      ...DEFAULT_SETTINGS,
      recognitionLanguages: ['en'],
      projects: buildDefaultProjectsSettings(),
    };
    expect(plugin.settings).toEqual(expectedDefaults);
  });

  it('preserves a saved project default and custom colors through load and save', async () => {
    const projects = buildDefaultProjectsSettings();
    projects.defaultStatusId = 'status-1';
    expectDefined(projects.statuses[0]).color = '#123456';
    expectDefined(projects.statuses[2]).color = 'blue';
    const plugin = makePlugin({ projects });
    await plugin.onload();
    try {
      await plugin.saveSettings();
      const saved = plugin.data__ as { projects: typeof projects };
      expect(saved.projects.defaultStatusId).toBe('status-1');
      expect(saved.projects.statuses[0]?.color).toBe('#123456');
      expect(saved.projects.statuses[2]?.color).toBe('blue');
    } finally {
      plugin.onunload();
    }
  });

  it('reads initial settings and confirms migration, then reads recognized state only once', async () => {
    const plugin = makePlugin();
    const spy = vi.spyOn(plugin, 'loadData');
    await plugin.loadSettings();
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockClear();
    await plugin.loadSettings();
    expect(spy).toHaveBeenCalledOnce();
  });

  it('loadSettings migrates old inboxMode/inboxTag to inbox object', async () => {
    const plugin = makePlugin({ inboxMode: 'tag', inboxTag: '#my/inbox' });
    await plugin.loadSettings();
    expect(plugin.settings.inbox.mode).toBe('tag');
    expect(plugin.settings.inbox.tag).toBe('#my/inbox');
    expect(plugin.settings).not.toHaveProperty('inboxMode');
    expect(plugin.settings).not.toHaveProperty('inboxTag');
  });

  it('migrates shortcuts before the shallow defaults merge and preserves extensions', async () => {
    const plugin = makePlugin({
      shortcuts: { openQuickCapture: '', openTasks: 42, unknownAction: 'Q' },
    });

    await plugin.loadSettings();

    expect(plugin.settings.shortcuts).toEqual({
      ...DEFAULT_SETTINGS.shortcuts,
      openQuickCapture: '',
      openTasks: 'L',
      unknownAction: 'Q',
    });
  });

  it('stores state beside the plugin using the configured vault directory fallback', async () => {
    const plugin = makePlugin();

    await plugin.loadSettings();

    expect(plugin.stateFiles__.has('.test-config/plugins/abyss-tasks/state.json')).toBe(true);
  });
});

describe('TaskCalendarPlugin saveSettings', () => {
  it('writes static settings without saved view fields', async () => {
    const plugin = makePlugin();
    await plugin.loadSettings();
    const spy = vi.spyOn(plugin, 'saveData');
    plugin.settings.taskPrefix = '#changed';
    await plugin.saveSettings();
    expect(spy).toHaveBeenCalledOnce();
    const saved = spy.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(saved['taskPrefix']).toBe(plugin.settings.taskPrefix);
    expect(saved['listViewStates']).toBeUndefined();
    expect(saved['sectionCollapse']).toBeUndefined();
    expect((saved['projects'] as Record<string, unknown>)['table']).toBeUndefined();
    expect(saved[STATIC_SAVED_VIEW_STATE_MARKER]).toBe(3);
  });

  it('rejects an acknowledged write with stale bytes and keeps the same draft retryable', async () => {
    const plugin = makePlugin();
    await plugin.loadSettings();
    plugin.settings.taskPrefix = '#retained-draft';
    const writer = vi.spyOn(plugin, 'saveData').mockResolvedValueOnce(undefined);
    await expect(plugin.saveSettings()).rejects.toThrow('Saved settings could not be confirmed.');
    expect(plugin.settings.taskPrefix).toBe('#retained-draft');
    await plugin.saveSettings();
    expect(writer).toHaveBeenCalledTimes(2);
    expect((plugin.data__ as Record<string, unknown>)['taskPrefix']).toBe('#retained-draft');
    await plugin.saveSettings();
    expect(writer).toHaveBeenCalledTimes(2);
  });

  it.each([
    { name: 'null', readback: null },
    { name: 'undefined', readback: undefined },
    { name: 'different JSON', readback: { taskPrefix: '#other' } },
  ])('rejects $name readback without advancing deduplication', async ({ readback }) => {
    const plugin = makePlugin();
    await plugin.loadSettings();
    plugin.settings.taskPrefix = '#retained';
    const writer = vi.spyOn(plugin, 'saveData');
    const reader = vi.spyOn(plugin, 'loadData').mockResolvedValueOnce(readback);
    await expect(plugin.saveSettings()).rejects.toThrow('Saved settings could not be confirmed.');
    expect(writer).toHaveBeenCalledOnce();
    expect(reader).toHaveBeenCalledOnce();
    await plugin.saveSettings();
    expect(writer).toHaveBeenCalledTimes(2);
    expect(reader).toHaveBeenCalledTimes(2);
  });

  it('propagates the original read failure and allows the next queued save', async () => {
    const plugin = makePlugin();
    await plugin.loadSettings();
    const failure = new Error('read unavailable');
    const reader = vi.spyOn(plugin, 'loadData').mockRejectedValueOnce(failure);
    const writer = vi.spyOn(plugin, 'saveData');
    plugin.settings.taskPrefix = '#first';
    const first = expect(plugin.saveSettings()).rejects.toBe(failure);
    plugin.settings.taskPrefix = '#second';
    const second = plugin.saveSettings();
    await first;
    await second;
    expect(reader).toHaveBeenCalledTimes(2);
    expect(writer).toHaveBeenCalledTimes(2);
    expect(plugin.data__).toMatchObject({ taskPrefix: '#second' });
  });

  it('does not read back a genuinely rejected write', async () => {
    const plugin = makePlugin();
    await plugin.loadSettings();
    const failure = new Error('write unavailable');
    vi.spyOn(plugin, 'saveData').mockRejectedValueOnce(failure);
    const reader = vi.spyOn(plugin, 'loadData');
    plugin.settings.taskPrefix = '#changed';
    await expect(plugin.saveSettings()).rejects.toBe(failure);
    expect(reader).not.toHaveBeenCalled();
  });

  it('holds the queue through confirmation of the detached first snapshot', async () => {
    const plugin = makePlugin();
    await plugin.loadSettings();
    const readStarted = deferred<void>();
    const readback = deferred<unknown>();
    const writer = vi.spyOn(plugin, 'saveData');
    const reader = vi.spyOn(plugin, 'loadData').mockImplementationOnce(() => {
      readStarted.resolve();
      return readback.promise;
    });
    plugin.settings.taskPrefix = '#first';
    let firstSettled = false;
    const first = plugin.saveSettings().then(() => {
      firstSettled = true;
    });
    await readStarted.promise;
    const firstPayload = structuredClone(plugin.data__);
    plugin.settings.taskPrefix = '#second';
    const second = plugin.saveSettings();
    await Promise.resolve();
    expect(firstSettled).toBe(false);
    expect(writer).toHaveBeenCalledOnce();
    readback.resolve(firstPayload);
    await first;
    await second;
    expect(
      writer.mock.calls.map(([data]) => (data as Record<string, unknown>)['taskPrefix']),
    ).toEqual(['#first', '#second']);
    expect(plugin.settings.taskPrefix).toBe('#second');
    expect(plugin.data__).toMatchObject({ taskPrefix: '#second' });
    await plugin.saveSettings();
    expect(writer).toHaveBeenCalledTimes(2);
    expect(reader).toHaveBeenCalledTimes(2);
  });

  it('confirms JSON roundtrips with unknown nested extensions quietly and deduplicates before I/O', async () => {
    const plugin = makePlugin({
      extension: {
        nested: { text: 'Задача', absent: undefined },
        values: [undefined, Number.NaN, -0, Number.POSITIVE_INFINITY, null, 2],
      },
    });
    await plugin.loadSettings();
    const notices = spyOnNotices();
    const log = vi.spyOn(console, 'error');
    const writer = vi.spyOn(plugin, 'saveData').mockImplementation(async (data) => {
      plugin.data__ = JSON.parse(JSON.stringify(data)) as unknown;
    });
    const reader = vi.spyOn(plugin, 'loadData');
    plugin.settings.taskPrefix = '#changed';
    await plugin.saveSettings();
    expect(plugin.data__).toMatchObject({
      extension: { nested: { text: 'Задача' }, values: [null, null, 0, null, null, 2] },
    });
    expect(writer.mock.calls[0]?.[0]).toHaveProperty('extension.nested.absent', undefined);
    expect(plugin.data__).not.toHaveProperty('extension.nested.absent');
    await plugin.saveSettings();
    expect(writer).toHaveBeenCalledOnce();
    expect(reader).toHaveBeenCalledOnce();
    expect(notices).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it('retains verified legacy recovery when initial static cleanup cannot be confirmed', async () => {
    const legacy = {
      taskPrefix: '#legacy',
      sectionCollapse: { tags: true },
      extension: { kept: 3 },
    };
    const plugin = makePlugin(legacy);
    const writer = vi.spyOn(plugin, 'saveData').mockResolvedValueOnce(undefined);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(plugin.loadSettings()).rejects.toThrow('Saved settings could not be confirmed.');
    const verifiedState = expectDefined(plugin.stateFiles__.get(STATE_PATH));
    expect(JSON.parse(verifiedState)).toMatchObject({
      schemaVersion: 3,
      recovery: { preSplitData: legacy },
    });
    expect(plugin.data__).toEqual(legacy);
    expect(writer).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledOnce();
    await plugin.loadSettings();
    expect(writer).toHaveBeenCalledTimes(2);
    expect(plugin.stateFiles__.get(STATE_PATH)).toBe(verifiedState);
    expect(plugin.settings.sectionCollapse.tags).toBe(true);
    expect(plugin.data__).toMatchObject({ savedViewStateSchemaVersion: 3, extension: { kept: 3 } });
    expect(plugin.data__).not.toHaveProperty('sectionCollapse');
  });

  it('retains the schema-1 legacy guard after unconfirmed upgrade cleanup until explicit retry', async () => {
    const plugin = makePlugin({ savedViewStateSchemaVersion: 1, extension: { kept: 3 } });
    plugin.stateFiles__.set(
      STATE_PATH,
      JSON.stringify({
        schemaVersion: 1,
        views: { sectionCollapse: { tags: true } },
        recovery: { older: { kept: 5 } },
      }),
    );
    await plugin.loadSettings();
    const writer = vi.spyOn(plugin, 'saveData').mockResolvedValueOnce(undefined);
    await expect(plugin.saveViewState()).rejects.toThrow('Saved settings could not be confirmed.');
    const verifiedState = expectDefined(plugin.stateFiles__.get(STATE_PATH));
    expect(JSON.parse(verifiedState)).toMatchObject({
      schemaVersion: 3,
      recovery: { older: { kept: 5 } },
    });
    expect(plugin.data__).toMatchObject({ savedViewStateSchemaVersion: 1 });
    plugin.settings.taskPrefix = '#guarded';
    await plugin.saveSettings();
    expect(plugin.data__).toMatchObject({ savedViewStateSchemaVersion: 1, taskPrefix: '#guarded' });
    await plugin.saveViewState();
    expect(writer).toHaveBeenCalledTimes(3);
    expect(plugin.data__).toMatchObject({ savedViewStateSchemaVersion: 3, extension: { kept: 3 } });
    expect(plugin.stateFiles__.get(STATE_PATH)).toBe(verifiedState);
  });

  it('retains Create folder drafts and one Retry through two unconfirmed saves, then confirms the latest', async () => {
    const plugin = makePlugin();
    await plugin.onload();
    const noticeFixtures: ConnectedNoticeFixture[] = [];
    const noticesByOwner = new WeakMap<object, ConnectedNoticeFixture>();
    const notices = spyOnNotices().mockImplementation(function (this: object, message: unknown) {
      if (typeof message !== 'string' && !(message instanceof DocumentFragment)) {
        throw new Error('Expected a settings Notice message');
      }
      const fixture = new ConnectedNoticeFixture(message);
      noticeFixtures.push(fixture);
      noticesByOwner.set(this, fixture);
    });
    vi.spyOn(Notice.prototype, 'hide').mockImplementation(function (this: object) {
      noticesByOwner.get(this)?.hide();
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const writer = vi
      .spyOn(plugin, 'saveData')
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined);
    const tab = new CalendarSettingsTab(
      plugin.app as unknown as App,
      plugin as unknown as TaskCalendarPlugin,
    );
    document.body.append(tab.containerEl);
    try {
      (tab as unknown as { display(): void }).display();
      expectDefined(
        tab.containerEl.querySelectorAll<HTMLElement>('.abyss-settings-section-header')[3],
      ).click();
      const row = expectDefined(
        [...tab.containerEl.querySelectorAll<HTMLElement>('.setting-item')].find(
          (entry) => entry.querySelector('.setting-item-name')?.textContent === 'Create folder',
        ),
      );
      const input = expectDefined(row.querySelector('input'));
      editSettingControl(input, 'Projects/A');
      await flushMicrotasks();
      expect(plugin.settings.projects.createFolder).toBe('Projects/A');
      const retry = expectDefined(
        document.querySelector<HTMLButtonElement>('.settings-test-notice button'),
      );
      editSettingControl(input, 'Projects/B');
      await flushMicrotasks();
      expect(plugin.settings.projects.createFolder).toBe('Projects/B');
      expect(input.value).toBe('Projects/B');
      expect(document.querySelectorAll('.settings-test-notice button')).toHaveLength(1);
      expect(document.querySelector('.settings-test-notice button')).toBe(retry);
      expect(notices).toHaveBeenCalledOnce();
      expect(writer).toHaveBeenCalledTimes(2);
      expect(log.mock.calls).toEqual(
        [1, 2].map(() => [
          '[abyss-tasks] Could not save project create folder',
          { cause: objectMatching<Error>({ message: 'Saved settings could not be confirmed.' }) },
        ]),
      );
      retry.click();
      await flushMicrotasks();
      expect(writer).toHaveBeenCalledTimes(3);
      expect(plugin.data__).toMatchObject({ projects: { createFolder: 'Projects/B' } });
      expect(document.querySelector('.settings-test-notice')).toBeNull();
      expect(notices).toHaveBeenCalledOnce();
      expect(log).toHaveBeenCalledTimes(2);
    } finally {
      tab.hide();
      tab.containerEl.remove();
      for (const fixture of noticeFixtures) fixture.hide();
      plugin.onunload();
    }
  });

  it('saves one validated storage draft and rebuilds source exclusion after durability', async () => {
    const plugin = makePlugin();
    await plugin.onload();
    const refresh = vi.spyOn(
      plugin.taskIndex as unknown as {
        refreshSourceExclusion(predicate: unknown): Promise<void>;
      },
      'refreshSourceExclusion',
    );

    await plugin.saveTaskStorageSettings({
      taskArchivePath: 'archive/{{YYYY}}.md',
      taskIgnoreQuery: '#private',
    });

    expect(plugin.settings.taskArchivePath).toBe('archive/{{YYYY}}.md');
    expect(plugin.settings.taskIgnoreQuery).toBe('(#private) OR ("tasks/archive.md")');
    expect(refresh).toHaveBeenCalledOnce();
  });

  it.each([true, false])(
    'wires path-only integration coverage through storage policy, excluded at startup=%s',
    async (excludedAtStartup) => {
      const plugin = makePlugin({
        taskArchivePath: excludedAtStartup ? 'hidden.md' : 'archive.md',
      });
      await plugin.app.vault.create('tasks.md', '- [ ] Allowed');
      await plugin.app.vault.create('hidden.md', '- [ ] Secret');
      const read = plugin.app.vault.cachedRead.bind(plugin.app.vault);
      vi.spyOn(plugin.app.vault, 'cachedRead').mockImplementation(async (file) => {
        if (file.path === 'hidden.md') throw new Error('unreadable');
        return read(file);
      });
      try {
        await plugin.onload();
        const index = plugin.taskIndex as TaskIndex;
        await index.initialize();
        if (!excludedAtStartup) {
          expect(index.integrationReads().coverage()).toMatchObject({ reason: 'incomplete' });
          await plugin.saveTaskStorageSettings({
            taskArchivePath: 'archive.md',
            taskIgnoreQuery: '"hidden.md"',
          });
        }
        expect(index.integrationReads().page({}, 10)).toMatchObject({
          type: 'ok',
          value: { nodes: [{ value: { node: { title: 'Allowed' } } }] },
        });
      } finally {
        plugin.onunload();
      }
    },
  );

  it('retains ordinary and Statistics policy when the real settings write rejects', async () => {
    const plugin = makePlugin({ taskArchivePath: 'old.md', taskIgnoreQuery: '#old-ignore' });
    try {
      await plugin.onload();
      const index = plugin.taskIndex as TaskIndex;
      await index.initialize();
      const contents = new Map([
        ['old.md', '- [ ] Old archive'],
        ['new.md', '- [ ] New live'],
        ['ignored.md', '- [ ] Old ignored #old-ignore'],
        ['private.md', '- [ ] Private visible #private'],
      ]);
      const install = () => index.installCommittedBatch(contents, () => {});
      install();
      const release = index.subscribeStatistics(() => {});
      await index.whenStatisticsSettled();
      const before = index.readStatistics();
      vi.spyOn(plugin, 'saveData').mockRejectedValueOnce(new Error('disk full'));

      await expect(
        plugin.saveTaskStorageSettings({ taskArchivePath: 'new.md', taskIgnoreQuery: '#private' }),
      ).rejects.toThrow('disk full');

      expect(plugin.settings.taskArchivePath).toBe('old.md');
      expect(plugin.settings.taskIgnoreQuery).toBe('#old-ignore');
      install();
      await index.whenStatisticsSettled();
      expect(
        index
          .list()
          .map((task) => task.title)
          .sort((left, right) => left.localeCompare(right)),
      ).toEqual(['New live', 'Private visible']);
      expect(index.readStatistics().files.map(({ path, kind }) => ({ path, kind }))).toEqual([
        { path: 'new.md', kind: 'live' },
        { path: 'old.md', kind: 'archive' },
        { path: 'private.md', kind: 'live' },
      ]);
      expect(index.readStatistics().files).toEqual(before.files);
      await plugin.saveTaskStorageSettings({
        taskArchivePath: 'new.md',
        taskIgnoreQuery: '#private',
      });
      install();
      await index.whenStatisticsSettled();
      expect(index.list().map((task) => task.title)).toEqual(['Old ignored']);
      expect(index.readStatistics().files.map(({ path, kind }) => ({ path, kind }))).toEqual([
        { path: 'ignored.md', kind: 'live' },
        { path: 'new.md', kind: 'archive' },
      ]);
      release();
    } finally {
      plugin.onunload();
    }
  });

  it('refreshes project stores and table settings in open panel views after persistence', async () => {
    const plugin = makePlugin();
    await plugin.loadSettings();
    const refreshProjectSettings = vi.fn();
    const view = Object.create(PanelView.prototype) as PanelView;
    view.refreshProjectSettings = refreshProjectSettings;
    plugin.app.workspace.getLeavesOfType = vi.fn(() => [{ view }]);

    await plugin.saveSettings();

    expect(plugin.app.workspace.getLeavesOfType).toHaveBeenCalledWith(PANEL_VIEW_TYPE);
    expect(refreshProjectSettings).toHaveBeenCalledOnce();
  });

  it('leaves open panels to the caller when a static save fails', async () => {
    const plugin = makePlugin();
    await plugin.loadSettings();
    const refreshProjectSettings = vi.fn();
    const view = Object.create(PanelView.prototype) as PanelView;
    view.refreshProjectSettings = refreshProjectSettings;
    plugin.app.workspace.getLeavesOfType = vi.fn(() => [{ view }]);
    const error = new Error('disk full');
    vi.spyOn(plugin, 'saveData').mockRejectedValue(error);
    plugin.settings.taskPrefix = '#changed';

    await expect(plugin.saveSettings()).rejects.toBe(error);

    expect(refreshProjectSettings).not.toHaveBeenCalled();
  });

  it('saves view state without advancing static revision or refreshing every project panel', async () => {
    const plugin = makePlugin();
    await plugin.loadSettings();
    const staticBefore = structuredClone(plugin.data__);
    const revisionBefore = latestSettingsSaveRevision(plugin.settings);
    const refreshProjectSettings = vi.fn();
    const view = Object.create(PanelView.prototype) as PanelView;
    view.refreshProjectSettings = refreshProjectSettings;
    plugin.app.workspace.getLeavesOfType = vi.fn(() => [{ view }]);

    plugin.settings.sectionCollapse.tags = true;
    await plugin.saveViewState();

    expect(plugin.data__).toEqual(staticBefore);
    expect(latestSettingsSaveRevision(plugin.settings)).toBe(revisionBefore);
    expect(plugin.app.workspace.getLeavesOfType).not.toHaveBeenCalled();
    expect(refreshProjectSettings).not.toHaveBeenCalled();
  });

  it('keeps the plain view-state save silent and presents a failed panel write once', async () => {
    const plugin = makePlugin();
    await plugin.loadSettings();
    const error = new Error('disk full');
    plugin.stateAdapter__.write.mockRejectedValue(error);
    const notices = spyOnNotices();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    plugin.settings.sectionCollapse.tags = true;

    await expect(plugin.saveViewState()).rejects.toBe(error);
    expect(notices).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();

    await expect(plugin.saveViewStateWithNotice()).rejects.toBe(error);
    expect(noticeMessages(notices)).toEqual([
      'Could not save view preferences. Your current session is unchanged.',
    ]);
    expect(log).toHaveBeenCalledExactlyOnceWith(
      '[abyss-tasks] saved view state write failed',
      error,
    );
  });

  it('keeps the panel route silent after a suspended load and refuses plain writes by type', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const notices = spyOnNotices();
    const plugin = makePlugin({
      [STATIC_SAVED_VIEW_STATE_MARKER]: SAVED_VIEW_STATE_SCHEMA_VERSION,
    });
    plugin.stateFiles__.set(STATE_PATH, JSON.stringify({ schemaVersion: 99, views: {} }));
    await plugin.loadSettings();
    expect(noticeMessages(notices)).toEqual([
      'Saved view state could not be loaded. View preferences are using temporary defaults; view preference writes are suspended to preserve the existing file.',
    ]);
    notices.mockClear();
    plugin.settings.sectionCollapse.tags = true;

    await expect(plugin.saveViewStateWithNotice()).resolves.toBeUndefined();
    expect(notices).not.toHaveBeenCalled();
    await expect(plugin.saveViewState()).rejects.toBeInstanceOf(ViewStateWritesSuspendedError);
    // Only the suspended load logs; neither write route adds a line.
    const unsupported = 'Saved view state uses unsupported future schema 99.';
    expect(log).toHaveBeenCalledExactlyOnceWith('[abyss-tasks] saved view state is unavailable', {
      message: unsupported,
      cause: objectMatching<Error>({ name: 'Error', message: unsupported }),
    });
  });

  it('refreshes only mounted project-table projections when settings request it', async () => {
    const plugin = makePlugin();
    await plugin.loadSettings();
    const refreshProjectTableSettings = vi.fn();
    const refreshProjectSettings = vi.fn();
    const view = Object.create(PanelView.prototype) as PanelView;
    view.refreshProjectTableSettings = refreshProjectTableSettings;
    view.refreshProjectSettings = refreshProjectSettings;
    plugin.app.workspace.getLeavesOfType = vi.fn(() => [{ view }]);

    plugin.refreshProjectTableSettings();

    expect(plugin.app.workspace.getLeavesOfType).toHaveBeenCalledWith(PANEL_VIEW_TYPE);
    expect(refreshProjectTableSettings).toHaveBeenCalledOnce();
    expect(refreshProjectSettings).not.toHaveBeenCalled();
  });

  it('refreshes project settings in every open panel on request', async () => {
    const plugin = makePlugin();
    await plugin.loadSettings();
    const refreshProjectTableSettings = vi.fn();
    const refreshProjectSettings = vi.fn();
    const view = Object.create(PanelView.prototype) as PanelView;
    view.refreshProjectTableSettings = refreshProjectTableSettings;
    view.refreshProjectSettings = refreshProjectSettings;
    plugin.app.workspace.getLeavesOfType = vi.fn(() => [{ view }]);

    plugin.refreshProjectSettings();

    expect(plugin.app.workspace.getLeavesOfType).toHaveBeenCalledWith(PANEL_VIEW_TYPE);
    expect(refreshProjectSettings).toHaveBeenCalledOnce();
    expect(refreshProjectTableSettings).not.toHaveBeenCalled();
  });
});

describe('TaskCalendarPlugin onload', () => {
  it('captures configured custom column types before registering the panel', async () => {
    const projects = buildDefaultProjectsSettings();
    const table = structuredClone(projects.table);
    table.columns.push({ id: 'property:Effort', visible: true });
    delete (projects as unknown as Record<string, unknown>)['table'];
    const plugin = makePlugin({
      projects,
      [STATIC_SAVED_VIEW_STATE_MARKER]: SAVED_VIEW_STATE_SCHEMA_VERSION,
    });
    plugin.stateFiles__.set(
      '.test-config/plugins/abyss-tasks/state.json',
      JSON.stringify({
        schemaVersion: SAVED_VIEW_STATE_SCHEMA_VERSION,
        views: {
          sectionCollapse: DEFAULT_SETTINGS.sectionCollapse,
          projects: { table },
        },
      }),
    );
    Object.defineProperty(plugin.app, 'metadataTypeManager', {
      configurable: true,
      value: {
        getAllProperties: () => ({ effort: { name: 'Effort' } }),
        getTypeInfo: () => ({ expected: { type: 'text' } }),
        getAssignedWidget: () => null,
        on: () => ({ id: 'property-capture' }),
        offref: () => {},
      },
    });
    const save = vi.spyOn(plugin, 'saveData').mockImplementation(async (data: unknown) => {
      const savedProjects = (data as { projects: Record<string, unknown> }).projects;
      if ('propertyDefinitions' in savedProjects) {
        expect(plugin.views__.has(PANEL_VIEW_TYPE)).toBe(false);
      }
      plugin.data__ = data;
    });

    await plugin.onload();

    expect(plugin.settings.projects.propertyDefinitions).toEqual({
      'property:Effort': { type: 'text' },
    });
    expect(save).toHaveBeenCalledOnce();
    expect(plugin.views__.has(PANEL_VIEW_TYPE)).toBe(true);
  });

  it('keeps a failed capture draft and retries the then-current settings', async () => {
    const projects = buildDefaultProjectsSettings();
    const table = structuredClone(projects.table);
    table.columns.push({ id: 'property:Effort', visible: true });
    delete (projects as unknown as Record<string, unknown>)['table'];
    const plugin = makePlugin({
      projects,
      [STATIC_SAVED_VIEW_STATE_MARKER]: SAVED_VIEW_STATE_SCHEMA_VERSION,
    });
    plugin.stateFiles__.set(
      '.test-config/plugins/abyss-tasks/state.json',
      JSON.stringify({
        schemaVersion: SAVED_VIEW_STATE_SCHEMA_VERSION,
        views: {
          sectionCollapse: DEFAULT_SETTINGS.sectionCollapse,
          projects: { table },
        },
      }),
    );
    Object.defineProperty(plugin.app, 'metadataTypeManager', {
      configurable: true,
      value: {
        getAllProperties: () => ({ effort: { name: 'Effort' } }),
        getTypeInfo: () => ({ expected: { type: 'text' } }),
        getAssignedWidget: () => null,
        on: () => ({ id: 'property-capture' }),
        offref: () => {},
      },
    });
    const error = new Error('disk full');
    const save = vi
      .spyOn(plugin, 'saveData')
      .mockRejectedValueOnce(error)
      .mockImplementation(async (data: unknown) => {
        plugin.data__ = data;
      });
    let noticeContent: unknown;
    const notice = vi.spyOn(
      Notice.prototype as unknown as { constructor__(message: unknown, duration?: number): void },
      'constructor__',
    );
    notice.mockImplementation((message: unknown) => {
      noticeContent = message;
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await plugin.onload();

    expect(plugin.settings.projects.propertyDefinitions).toEqual({
      'property:Effort': { type: 'text' },
    });
    expect(notice).toHaveBeenCalledOnce();
    plugin.settings.projects.propertyDefinitions['property:Effort'] = { type: 'number' };
    const retry = (noticeContent as DocumentFragment).querySelector<HTMLButtonElement>('button');
    expect(retry?.textContent).toBe('Retry');
    retry?.click();
    await flushMicrotasks();

    const saved = plugin.data__ as { projects: { propertyDefinitions: unknown } };
    expect(saved.projects.propertyDefinitions).toEqual({
      'property:Effort': { type: 'number' },
    });
    expect(save).toHaveBeenCalledTimes(2);
    // The successful retry adds no second log.
    expect(log).toHaveBeenCalledExactlyOnceWith(
      '[abyss-tasks] Could not save captured project property types',
      { cause: error },
    );
  });

  it.each(['startup', 'layout', 'resolved'] as const)(
    'finalizes capture at available %s discovery and ignores later callbacks',
    async (phase) => {
      const projects = buildDefaultProjectsSettings();
      const table = structuredClone(projects.table);
      table.columns.push(
        { id: 'property:First', visible: false },
        { id: 'property:Second', visible: false },
      );
      delete (projects as unknown as Record<string, unknown>)['table'];
      const plugin = makePlugin({
        projects,
        [STATIC_SAVED_VIEW_STATE_MARKER]: SAVED_VIEW_STATE_SCHEMA_VERSION,
      });
      plugin.stateFiles__.set(
        '.test-config/plugins/abyss-tasks/state.json',
        JSON.stringify({
          schemaVersion: SAVED_VIEW_STATE_SCHEMA_VERSION,
          views: {
            sectionCollapse: DEFAULT_SETTINGS.sectionCollapse,
            projects: { table },
          },
        }),
      );
      let names: string[] | null = phase === 'startup' ? [] : null;
      Object.defineProperty(plugin.app, 'metadataTypeManager', {
        configurable: true,
        value: {
          getAllProperties: () =>
            names === null
              ? null
              : Object.fromEntries(names.map((name) => [name.toLocaleLowerCase(), { name }])),
          getTypeInfo: (name: string) => ({
            expected: { type: name === 'First' ? 'text' : 'number' },
          }),
          getAssignedWidget: () => null,
          on: () => ({ id: 'property-capture' }),
          offref: () => {},
        },
      });

      await plugin.onload();
      expect(plugin.settings.projects.propertyDefinitionsVersion).toBe(
        phase === 'startup' ? 1 : undefined,
      );
      names = phase === 'resolved' ? null : ['First'];
      plugin.app.workspace.setLayoutReady__();
      await flushMicrotasks();
      expect(plugin.settings.projects.propertyDefinitions).toEqual(
        phase === 'layout' ? { 'property:First': { type: 'text' } } : {},
      );

      names = ['First', 'Second'];
      plugin.app.metadataCache.trigger('resolved');
      await flushMicrotasks();
      const captured = {
        startup: {},
        layout: { 'property:First': { type: 'text' } },
        resolved: { 'property:First': { type: 'text' }, 'property:Second': { type: 'number' } },
      }[phase];
      expect(plugin.settings.projects.propertyDefinitions).toEqual(captured);
      expect(plugin.settings.projects.propertyDefinitionsVersion).toBe(1);
      delete plugin.settings.projects.propertyDefinitions['property:First'];
      plugin.app.metadataCache.trigger('resolved');
      await flushMicrotasks();
      expect(plugin.settings.projects.propertyDefinitions['property:First']).toBeUndefined();
      expect(plugin.settings.projects.propertyDefinitionsVersion).toBe(1);
    },
  );

  it('constructs the shared TaskIndex', async () => {
    const plugin = makePlugin();
    await plugin.onload();
    expect(plugin.taskIndex).toBeDefined();
    expect(plugin.taskIndex.constructor.name).toBe('TaskIndex');
  });

  it('registers the panel view with PANEL_VIEW_TYPE', async () => {
    const plugin = makePlugin();
    await plugin.onload();
    expect(plugin.views__.get(PANEL_VIEW_TYPE)).toBeTypeOf('function');
  });

  it('does not register an embedded calendar processor', async () => {
    const plugin = makePlugin();
    await plugin.onload();
    expect(plugin.markdownCodeBlockProcessors__.size).toBe(0);
  });

  it('registers Open view without a global time tracking toggle', async () => {
    const plugin = makePlugin();
    await plugin.onload();
    const cmd = plugin.commands__.get('open-panel');
    expect(cmd).toBeDefined();
    expect(cmd?.id).toBe('open-panel');
    expect(cmd?.name).toBe('Open view');
    expect(cmd).toHaveProperty('icon', 'list-checks');
    expect(plugin.commands__.has('toggle-time-tracking')).toBe(false);
  });

  it('registers Quick capture without assigning a hotkey or opening a panel', async () => {
    const plugin = makePlugin();
    await plugin.onload();
    try {
      const cmd = plugin.commands__.get('quick-capture');
      expect(cmd?.name).toBe('Quick capture');
      expect(cmd).toHaveProperty('icon', 'check');
      expect(cmd).not.toHaveProperty('hotkeys');
      expect(plugin.app.workspace.getLeavesOfType(PANEL_VIEW_TYPE)).toHaveLength(0);
    } finally {
      plugin.onunload();
    }
  });

  function withRussianCache(interfaceLanguage: 'en' | 'ru'): PluginLike {
    const plugin = makePlugin({ interfaceLanguage, recognitionLanguages: ['en', 'ru'] });
    plugin.stateFiles__.set(
      '.test-config/plugins/abyss-tasks/locales/ru.json',
      JSON.stringify({
        schemaVersion: 1,
        locale: 'ru',
        attemptVersion: MANIFEST.version,
        failed: false,
        pack: ru,
      }),
    );
    return plugin;
  }

  it('keeps the original ribbon identity on localized startup and changes only the tooltip', async () => {
    const plugin = withRussianCache('ru');
    const registration = vi.spyOn(TaskCalendarPlugin.prototype, 'addRibbonIcon');
    await plugin.onload();
    try {
      expect(registration.mock.calls[0]?.slice(0, 2)).toEqual(['list-checks', 'Open task view']);
      const ribbon = expectDefined(plugin.ribbonActions__[0]);
      expect(ribbon.getAttribute('aria-label')).toBe(ru.ui.openTaskView);
      await plugin.languages.select('en');
      expect(ribbon.getAttribute('aria-label')).toBe('Open task view');
      expect(registration).toHaveBeenCalledOnce();
    } finally {
      plugin.onunload();
    }
  });

  it('relabels registered commands when switching to a cached language without registering again', async () => {
    const plugin = withRussianCache('en');
    await plugin.onload();
    try {
      const capture = expectDefined(plugin.commands__.get('quick-capture'));
      expect(capture.name).toBe('Quick capture');
      await plugin.languages.select('ru');
      expect(plugin.commands__.get('quick-capture')).toBe(capture);
      expect(capture.name).toBe(ru.ui.quickCapture);
      expect(plugin.commands__.get('open-panel')?.name).toBe(ru.ui.openView);
      await plugin.languages.select('en');
      expect(capture.name).toBe('Quick capture');
    } finally {
      plugin.onunload();
    }
  });

  it('adds exactly one settings tab', async () => {
    const plugin = makePlugin();
    await plugin.onload();
    expect(plugin.settingTabs__).toHaveLength(1);
  });

  it('open-panel command callback invokes openPanel', async () => {
    const plugin = makePlugin();
    await plugin.onload();
    const spy = vi.spyOn(plugin, 'openPanel').mockResolvedValue(undefined);
    const cmd = plugin.commands__.get('open-panel');
    expect(cmd).toBeDefined();
    (cmd as unknown as { callback: () => void }).callback();
    expect(spy).toHaveBeenCalledOnce();
  });

  it('keeps rule file operations out of startup and loads saved rules at layout readiness', async () => {
    const plugin = makePlugin();
    const path = '.test-config/plugins/abyss-tasks/rules.json';
    plugin.stateFiles__.set(path, JSON.stringify({ version: 1, groups: [], rules: [] }));
    await plugin.onload();
    try {
      await flushMicrotasks();
      expect(plugin.stateAdapter__.exists).not.toHaveBeenCalledWith(
        expect.stringMatching(/(?:automation|rules)\.json/iu),
      );
      expect(plugin.stateAdapter__.read).not.toHaveBeenCalledWith(path);
      plugin.app.workspace.setLayoutReady__();
      await vi.waitFor(() => {
        expect(plugin.rulesStore?.state.ready).toBe(true);
      });
      expect(plugin.stateAdapter__.read.mock.calls.filter(([file]) => file === path)).toHaveLength(
        1,
      );
    } finally {
      plugin.onunload();
    }
  });

  it.each([true, false])(
    'reports a delayed rules failure only while loaded (unload %s)',
    async (unload) => {
      const plugin = makePlugin();
      const path = '.test-config/plugins/abyss-tasks/rules.json';
      plugin.stateFiles__.set(path, 'unreadable');
      const read = expectDefined(plugin.stateAdapter__.read.getMockImplementation());
      const started = deferred<void>();
      const pending = deferred<void>();
      plugin.stateAdapter__.read.mockImplementation(async (file) => {
        if (file !== path) return read(file);
        started.resolve();
        await pending.promise;
        throw new Error('Rules read failed');
      });
      const notices = spyOnNotices();
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      await plugin.onload();
      try {
        plugin.app.workspace.setLayoutReady__();
        await started.promise;
        if (unload) plugin.onunload();
        pending.resolve();
        await flushMicrotasks();
        if (unload) expect(noticeMessages(notices)).not.toContain('Rules read failed');
        else expect(noticeMessages(notices)).toContain('Rules read failed');
      } finally {
        log.mockRestore();
        notices.mockRestore();
        if (!unload) plugin.onunload();
      }
    },
  );

  it('does not start the index or rule migration after unload before layout readiness', async () => {
    const plugin = makePlugin();
    await plugin.onload();
    const initialize = vi.spyOn(plugin.taskIndex, 'initialize').mockResolvedValue(undefined);
    plugin.onunload();
    plugin.stateAdapter__.exists.mockClear();
    plugin.app.workspace.setLayoutReady__();
    await flushMicrotasks();
    expect(initialize).not.toHaveBeenCalled();
    expect(plugin.stateAdapter__.exists).not.toHaveBeenCalled();
  });

  it('invokes taskIndex.initialize via onLayoutReady', async () => {
    const plugin = makePlugin();
    await plugin.onload();
    const spy = vi.spyOn(plugin.taskIndex, 'initialize').mockResolvedValue(undefined);
    plugin.app.workspace.setLayoutReady__();
    expect(spy).toHaveBeenCalledOnce();
  });

  it('does not install window.renderCalendar shim', async () => {
    const plugin = makePlugin();
    await plugin.onload();
    expect((window as unknown as Record<string, unknown>)['renderCalendar']).toBeUndefined();
  });

  it('follows a note rename during the property capture before any panel exists', async () => {
    const projects = buildDefaultProjectsSettings();
    const table = structuredClone(projects.table);
    table.columns.push({ id: 'property:Effort', visible: true });
    delete (projects as unknown as Record<string, unknown>)['table'];
    const plugin = makePlugin({
      projects,
      [STATIC_SAVED_VIEW_STATE_MARKER]: SAVED_VIEW_STATE_SCHEMA_VERSION,
    });
    plugin.stateFiles__.set(
      STATE_PATH,
      JSON.stringify({
        schemaVersion: SAVED_VIEW_STATE_SCHEMA_VERSION,
        views: {
          sectionCollapse: DEFAULT_SETTINGS.sectionCollapse,
          projects: {
            table,
            kanban: {
              ...buildDefaultProjectKanbanSettings(table),
              manualOrder: { 'raw:active': ['Projects/A.md'] },
            },
          },
        },
      }),
    );
    Object.defineProperty(plugin.app, 'metadataTypeManager', {
      configurable: true,
      value: {
        getAllProperties: () => ({ effort: { name: 'Effort' } }),
        getTypeInfo: () => ({ expected: { type: 'text' } }),
        getAssignedWidget: () => null,
        on: () => ({ id: 'property-capture' }),
        offref: () => {},
      },
    });
    const note = await plugin.app.vault.create('Projects/A.md', '---\nstatus: active\n---\n');
    const on = vi.spyOn(
      plugin.app.vault as unknown as {
        on(name: string, callback: (...args: unknown[]) => unknown): unknown;
      },
      'on',
    );
    const registerView = vi.spyOn(plugin, 'registerView');
    vi.spyOn(plugin, 'saveData').mockImplementation(async (data: unknown) => {
      plugin.data__ = data;
      await plugin.app.vault.rename(note, 'Projects/B.md');
    });

    try {
      await plugin.onload();

      expect(plugin.settings.projects.kanban?.manualOrder).toEqual({
        'raw:active': ['Projects/B.md'],
      });
      const listenerOrder = on.mock.calls
        .map(([name], index) => ({ name, order: on.mock.invocationCallOrder[index] ?? 0 }))
        .filter(({ name }) => name === 'delete' || name === 'rename')
        .map(({ order }) => order);
      expect(listenerOrder).toHaveLength(2);
      expect(Math.max(...listenerOrder)).toBeLessThan(
        expectDefined(registerView.mock.invocationCallOrder[0]),
      );
    } finally {
      plugin.onunload();
    }
  });

  it('writes a pending note change once through a view-state save', async () => {
    const plugin = makePlugin();
    await plugin.onload();
    const note = await plugin.app.vault.create('Projects/A.md', '');
    const kanban = {
      ...buildDefaultProjectKanbanSettings(plugin.settings.projects.table),
      manualOrder: { 'raw:active': ['Projects/A.md'] },
    };
    plugin.settings.projects.kanban = kanban;
    vi.useFakeTimers();
    try {
      const save = vi.spyOn(plugin, 'saveViewState');
      const stateWrites = (): number =>
        plugin.stateAdapter__.write.mock.calls.filter(([path]) => path === STATE_PATH).length;
      const writesBefore = stateWrites();

      await plugin.app.fileManager.trashFile(note);
      expect(kanban.manualOrder).toEqual({});
      await plugin.saveViewState();
      expect(stateWrites()).toBe(writesBefore + 1);
      await vi.advanceTimersByTimeAsync(150);

      expect(save).toHaveBeenCalledOnce();
      expect(stateWrites()).toBe(writesBefore + 1);
    } finally {
      vi.useRealTimers();
      plugin.onunload();
    }
  });

  it('starts a pending note change write at unload and leaves no timer behind', async () => {
    const plugin = makePlugin();
    await plugin.onload();
    const note = await plugin.app.vault.create('Projects/A.md', '');
    plugin.settings.projects.kanban = {
      ...buildDefaultProjectKanbanSettings(plugin.settings.projects.table),
      manualOrder: { 'raw:active': ['Projects/A.md'] },
    };
    vi.useFakeTimers();
    try {
      const save = vi.spyOn(plugin, 'saveViewState');
      await plugin.app.fileManager.trashFile(note);

      plugin.onunload();
      expect(save).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(150);
      expect(save).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('TaskCalendarPlugin onunload', () => {
  it('calls taskIndex.destroy exactly once', async () => {
    const plugin = makePlugin();
    await plugin.onload();
    const spy = vi.spyOn(plugin.taskIndex, 'destroy');
    plugin.onunload();
    expect(spy).toHaveBeenCalledOnce();
  });
});

describe('TaskCalendarPlugin openPanel', () => {
  it.each(['command', 'ribbon'] as const)(
    '%s opens and reuses the panel and releases it on replacement',
    async (entryPoint) => {
      const app = await createAppWithFiles({});
      // Obsidian installs the plugin directory before loading its entry point.
      await app.vault.adapter.mkdir(`${app.vault.configDir}/plugins/${MANIFEST.id}`);
      const errors = vi.spyOn(console, 'error');
      const warnings = vi.spyOn(console, 'warn');
      const plugin = new TaskCalendarPlugin(app, MANIFEST);
      const registerCommand = vi.spyOn(plugin, 'addCommand');
      const registerRibbon = vi.spyOn(plugin, 'addRibbonIcon');
      await plugin.onload();
      const command = expectDefined(
        registerCommand.mock.calls.find(([entry]) => entry.id === 'open-panel')?.[0],
      );
      const openPanel =
        entryPoint === 'command'
          ? expectDefined(command.callback)
          : async (): Promise<void> => {
              await expectDefined(registerRibbon.mock.calls[0])[2](new MouseEvent('click'));
            };
      try {
        await openPanel();
        const leaf = expectDefined(app.workspace.getLeavesOfType(PANEL_VIEW_TYPE)[0]);
        const view = leaf.view;
        expect(view).toBeInstanceOf(PanelView);
        expect(
          view.containerEl.querySelector('.abyss-panel-view')?.childElementCount,
        ).toBeGreaterThan(0);
        await openPanel();
        expect(app.workspace.getLeavesOfType(PANEL_VIEW_TYPE)).toEqual([leaf]);
        await leaf.setViewState({ type: 'empty' });
        expect(view.containerEl.querySelector('.abyss-panel-view')?.childElementCount).toBe(0);
        leaf.detach();
        await flushMicrotasks();
        expect(app.workspace.getLeavesOfType(PANEL_VIEW_TYPE)).toEqual([]);
        expect(app.workspace.getLeavesOfType('empty')).not.toContain(leaf);
        expect(errors).not.toHaveBeenCalled();
        expect(warnings).not.toHaveBeenCalled();
      } finally {
        plugin.onunload();
      }
    },
  );

  it.each(['command', 'ribbon'] as const)(
    '%s reports a failed view activation without rejecting',
    async (entryPoint) => {
      const app = await createAppWithFiles({});
      await app.vault.adapter.mkdir(`${app.vault.configDir}/plugins/${MANIFEST.id}`);
      const plugin = new TaskCalendarPlugin(app, MANIFEST);
      const registerCommand = vi.spyOn(plugin, 'addCommand');
      const registerRibbon = vi.spyOn(plugin, 'addRibbonIcon');
      await plugin.onload();
      const failure = new Error('Workspace unavailable');
      vi.spyOn(app.workspace, 'revealLeaf').mockRejectedValue(failure);
      const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const notices = spyOnNotices();
      const open =
        entryPoint === 'command'
          ? expectDefined(
              registerCommand.mock.calls.find(([command]) => command.id === 'open-panel')?.[0]
                .callback,
            )
          : async (): Promise<void> => {
              await expectDefined(registerRibbon.mock.calls[0])[2](new MouseEvent('click'));
            };
      try {
        await expect(Promise.resolve().then(open)).resolves.toBeUndefined();
        expect(noticeMessages(notices)).toEqual([
          'Could not open task view. Workspace unavailable',
        ]);
        expect(errors).toHaveBeenCalledExactlyOnceWith(
          '[abyss-tasks] Could not open view',
          failure,
        );
      } finally {
        plugin.onunload();
      }
    },
  );

  it('reveals existing leaf without creating a new one', async () => {
    const plugin = makePlugin();
    await plugin.onload();
    const fakeLeaf = {};
    const workspace = plugin.app.workspace;
    workspace.getLeavesOfType = vi.fn(() => [fakeLeaf]);
    const revealSpy = vi.fn();
    workspace.revealLeaf = revealSpy;
    const getLeafSpy = vi.fn();
    workspace.getLeaf = getLeafSpy;
    await plugin.openPanel();
    expect(revealSpy).toHaveBeenCalledWith(fakeLeaf);
    expect(getLeafSpy).not.toHaveBeenCalled();
  });

  it('creates a new tab leaf and applies view state when none exists', async () => {
    const plugin = makePlugin();
    await plugin.onload();
    const setViewState = vi.fn().mockResolvedValue(undefined);
    const fakeLeaf = { setViewState };
    const workspace = plugin.app.workspace;
    workspace.getLeavesOfType = vi.fn(() => []);
    workspace.getLeaf = vi.fn(() => fakeLeaf);
    const revealSpy = vi.fn();
    workspace.revealLeaf = revealSpy;
    await plugin.openPanel();
    expect(workspace.getLeaf).toHaveBeenCalledWith('tab');
    expect(setViewState).toHaveBeenCalledWith({ type: PANEL_VIEW_TYPE, active: true });
    expect(revealSpy).toHaveBeenCalledWith(fakeLeaf);
  });
});

const LIFECYCLE_NOTES = {
  'projects/A.md': '---\nstatus: wip\n---\n- [ ] Alpha\n',
  'projects/B.md': '---\nstatus: wip\n---\n- [ ] Beta\n',
  'projects/C.md': '---\nstatus: wip\n---\n',
  'projects/D.md': '---\nstatus: todo\n---\n- [ ] Delta\n',
};
const TODO = `id:${expectDefined(DEFAULT_SETTINGS.projects.statuses[1]).id}`;
const WIP = `id:${expectDefined(DEFAULT_SETTINGS.projects.statuses[2]).id}`;
/** Past ProjectStore's 150 ms flush and the note-path owner's 150 ms trailing save. */
const PAST_TRAILING_WORK_MS = 300;
/** A step well short of both debounces that lets reads, index deliveries, and saves settle. */
const SETTLE_STEP_MS = 10;

/** The plugin's own owner, index, and panel over the lifecycle notes, with the panel open. */
async function pluginWithOpenPanel() {
  const app = await createAppWithFiles(LIFECYCLE_NOTES);
  // Obsidian installs the plugin directory before loading its entry point.
  await app.vault.adapter.mkdir(`${app.vault.configDir}/plugins/${MANIFEST.id}`);
  const plugin = new TaskCalendarPlugin(app, MANIFEST);
  const registerCommand = vi.spyOn(plugin, 'addCommand');
  await plugin.onload();
  (app.workspace as unknown as WorkspaceLike).setLayoutReady__();
  await flushMicrotasks();
  const command = expectDefined(
    registerCommand.mock.calls.find(([entry]) => entry.id === 'open-panel')?.[0],
  );
  const openPanel = expectDefined(command.callback);
  await openPanel();
  const leaf = expectDefined(app.workspace.getLeavesOfType(PANEL_VIEW_TYPE)[0]);
  const view = leaf.view;
  if (!(view instanceof PanelView)) throw new Error('The panel did not open');
  const internals = view as unknown as {
    state_abyssPrivate: AppState;
    panelNavigation_abyssPrivate: PanelNavigator;
  };
  return {
    app,
    plugin,
    leaf,
    state: internals.state_abyssPrivate,
    navigation: internals.panelNavigation_abyssPrivate,
    statePath: `${app.vault.configDir}/plugins/${MANIFEST.id}/state.json`,
    note: (path: string) => expectDefined(app.vault.getFileByPath(path)),
  };
}

/** The same harness with the Projects overview in Kanban mode and every note ranked. */
async function kanbanOverview() {
  const harness = await pluginWithOpenPanel();
  harness.plugin.settings.projects.overviewView = 'kanban';
  harness.navigation.openProjects();
  await flushMicrotasks();
  expect(harness.plugin.settings.projects.kanban?.manualOrder).toEqual({
    [WIP]: ['projects/A.md', 'projects/B.md', 'projects/C.md'],
    [TODO]: ['projects/D.md'],
  });
  return harness;
}

/** The cards of one Kanban status column, in screen order. */
function kanbanCards(panel: HTMLElement, statusKey: string): HTMLElement[] {
  const column = panel.querySelector(
    `.abyss-project-kanban-column[data-status-key="${statusKey}"]`,
  );
  return Array.from(column?.querySelectorAll<HTMLElement>('.abyss-project-kanban-card') ?? []);
}

describe('TaskCalendarPlugin note path lifecycle', () => {
  it('writes once and raises one Notice when the selected project leaves its status empty', async () => {
    const { app, plugin, leaf, navigation, state, statePath, note } = await kanbanOverview();
    vi.useFakeTimers();
    const failure = new Error('disk full');
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      navigation.openList({ type: 'project', path: 'projects/D.md' });
      navigation.openProjects();
      await vi.advanceTimersByTimeAsync(SETTLE_STEP_MS);
      const adapter = app.vault.adapter;
      const write = adapter.write.bind(adapter);
      const writes = vi.spyOn(adapter, 'write').mockImplementation(async (path, data, options) => {
        if (path === statePath) throw failure;
        await write(path, data, options);
      });
      const notices = spyOnNotices();

      await app.fileManager.trashFile(note('projects/D.md'));
      await vi.advanceTimersByTimeAsync(PAST_TRAILING_WORK_MS);

      expect(writes.mock.calls.filter(([path]) => path === statePath)).toHaveLength(1);
      expect(noticeMessages(notices)).toEqual([
        'Could not save view preferences. Your current session is unchanged.',
      ]);
      expect(state.get('selectedList')).toBe('today');
      expect(state.get('mode')).toBe('projects');
      expect(plugin.settings.listViewStates).not.toHaveProperty(['project:projects/D.md']);
      expect(plugin.settings.projects.kanban?.manualOrder).toEqual({
        [WIP]: ['projects/A.md', 'projects/B.md', 'projects/C.md'],
      });
    } finally {
      vi.useRealTimers();
      await leaf.setViewState({ type: 'empty' });
      leaf.detach();
      plugin.onunload();
    }
    // Main's panel route logs the write it presents, and the navigator logs the rejection.
    expect(log).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenNthCalledWith(1, '[abyss-tasks] saved view state write failed', failure);
    expect(log).toHaveBeenNthCalledWith(
      2,
      '[abyss-tasks] failed to persist list view settings',
      failure,
    );
  });

  it('keeps the list on screen under a renamed selected project and drops the old key', async () => {
    const { app, plugin, leaf, navigation, state, note } = await pluginWithOpenPanel();
    vi.useFakeTimers();
    const errors = vi.spyOn(console, 'error');
    try {
      navigation.openList({ type: 'project', path: 'projects/A.md' });
      const onScreen = { ...state.get('centerListViewState'), groupBy: 'priority' as const };
      state.set('centerListViewState', onScreen);

      await app.vault.rename(note('projects/A.md'), 'projects/A2.md');

      expect(state.get('selectedList')).toEqual({ type: 'project', path: 'projects/A2.md' });
      expect(plugin.settings.listViewStates?.['project:projects/A2.md']).toBe(onScreen);
      expect(plugin.settings.listViewStates).not.toHaveProperty(['project:projects/A.md']);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      await leaf.setViewState({ type: 'empty' });
      leaf.detach();
      plugin.onunload();
    }
  });

  it('forgets a deleted ranked note with tasks and saves the state without it', async () => {
    const { app, plugin, leaf, statePath, note } = await kanbanOverview();
    vi.useFakeTimers();
    const errors = vi.spyOn(console, 'error');
    try {
      await app.fileManager.trashFile(note('projects/A.md'));
      await vi.advanceTimersByTimeAsync(PAST_TRAILING_WORK_MS);

      const expected = { [WIP]: ['projects/B.md', 'projects/C.md'], [TODO]: ['projects/D.md'] };
      expect(plugin.settings.projects.kanban?.manualOrder).toEqual(expected);
      const saved = JSON.parse(await app.vault.adapter.read(statePath)) as {
        views: { projects: { kanban: { manualOrder: unknown } } };
      };
      expect(saved.views.projects.kanban.manualOrder).toEqual(expected);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      await leaf.setViewState({ type: 'empty' });
      leaf.detach();
      plugin.onunload();
    }
  });

  it('keeps a renamed ranked note with tasks at its rank', async () => {
    const { app, plugin, leaf, note } = await kanbanOverview();
    vi.useFakeTimers();
    const errors = vi.spyOn(console, 'error');
    try {
      const renamed = note('projects/B.md');
      await app.vault.rename(renamed, 'projects/B2.md');
      // The mock metadata cache does not follow a rename; a same-content write re-indexes it.
      await app.vault.modify(renamed, LIFECYCLE_NOTES['projects/B.md']);
      await vi.advanceTimersByTimeAsync(PAST_TRAILING_WORK_MS);

      expect(plugin.settings.projects.kanban?.manualOrder).toEqual({
        [WIP]: ['projects/A.md', 'projects/B2.md', 'projects/C.md'],
        [TODO]: ['projects/D.md'],
      });
      expect(errors).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      await leaf.setViewState({ type: 'empty' });
      leaf.detach();
      plugin.onunload();
    }
  });

  it("keeps a renamed ranked card in its column slot before and after the store's flush", async () => {
    const { app, plugin, leaf, note } = await kanbanOverview();
    vi.useFakeTimers();
    const errors = vi.spyOn(console, 'error');
    try {
      // Ranks order the cards only while the board is in manual order.
      expectDefined(plugin.settings.projects.kanban).sortBy = { field: 'none', dir: 'asc' };
      plugin.refreshProjectTableSettings();
      const renamed = note('projects/B.md');
      const wipPaths = (): Array<string | undefined> =>
        kanbanCards(leaf.view.containerEl, WIP).map((card) => card.dataset['projectPath']);

      await app.vault.rename(renamed, 'projects/B2.md');
      // Well short of the store's flush: the index has read the note and published `renamed`.
      await vi.advanceTimersByTimeAsync(SETTLE_STEP_MS);

      expect(wipPaths()).toEqual(['projects/A.md', 'projects/B2.md', 'projects/C.md']);
      const card = kanbanCards(leaf.view.containerEl, WIP).find(
        (candidate) => candidate.dataset['projectPath'] === 'projects/B2.md',
      );
      expect(card?.querySelector('.abyss-project-kanban-title')?.textContent).toBe('B2');

      // The mock metadata cache does not follow a rename; a same-content write re-indexes it.
      await app.vault.modify(renamed, LIFECYCLE_NOTES['projects/B.md']);
      await vi.advanceTimersByTimeAsync(PAST_TRAILING_WORK_MS);
      expect(wipPaths()).toEqual(['projects/A.md', 'projects/B2.md', 'projects/C.md']);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      await leaf.setViewState({ type: 'empty' });
      leaf.detach();
      plugin.onunload();
    }
  });

  it("shows a renamed project on its open dashboard before the store's flush", async () => {
    const { app, plugin, leaf, state, note } = await kanbanOverview();
    vi.useFakeTimers();
    const errors = vi.spyOn(console, 'error');
    try {
      state.set('projectsPanel', { view: 'dashboard', path: 'projects/B.md' });

      await app.vault.rename(note('projects/B.md'), 'projects/B2.md');

      expect(state.get('projectsPanel')).toEqual({ view: 'dashboard', path: 'projects/B2.md' });
      const panel = leaf.view.containerEl;
      expect(panel.querySelector('.abyss-projects-empty')).toBeNull();
      expect(panel.querySelector('.abyss-project-dashboard-title')?.textContent).toBe('B2');
      expect(errors).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      await leaf.setViewState({ type: 'empty' });
      leaf.detach();
      plugin.onunload();
    }
  });

  it('forgets a deleted note without tasks while its dashboard is open', async () => {
    const { app, plugin, leaf, state, note } = await kanbanOverview();
    vi.useFakeTimers();
    const errors = vi.spyOn(console, 'error');
    try {
      state.set('projectsPanel', { view: 'dashboard', path: 'projects/C.md' });

      await app.fileManager.trashFile(note('projects/C.md'));

      expect(state.get('projectsPanel')).toEqual({ view: 'table' });
      await vi.advanceTimersByTimeAsync(PAST_TRAILING_WORK_MS);
      expect(plugin.settings.projects.kanban?.manualOrder).toEqual({
        [WIP]: ['projects/A.md', 'projects/B.md'],
        [TODO]: ['projects/D.md'],
      });
      expect(errors).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      await leaf.setViewState({ type: 'empty' });
      leaf.detach();
      plugin.onunload();
    }
  });

  it('leaves no bucket for the only ranked project of a status and no overview save', async () => {
    const { app, plugin, leaf, statePath, note } = await kanbanOverview();
    vi.useFakeTimers();
    const panelRoute = vi.spyOn(
      plugin as unknown as { saveViewStateWithNotice: () => Promise<void> },
      'saveViewStateWithNotice',
    );
    const writes = vi.spyOn(app.vault.adapter, 'write');
    const errors = vi.spyOn(console, 'error');
    try {
      await app.fileManager.trashFile(note('projects/D.md'));
      await vi.advanceTimersByTimeAsync(PAST_TRAILING_WORK_MS);

      expect(plugin.settings.projects.kanban?.manualOrder).toEqual({
        [WIP]: ['projects/A.md', 'projects/B.md', 'projects/C.md'],
      });
      expect(panelRoute).not.toHaveBeenCalled();
      expect(writes.mock.calls.filter(([path]) => path === statePath)).toHaveLength(1);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      await leaf.setViewState({ type: 'empty' });
      leaf.detach();
      plugin.onunload();
    }
  });
});

it('composes the browser task scheduler into bounded canonical organization reads', async () => {
  const yieldTask = vi.fn(async (_signal: AbortSignal) => {});
  const scheduler = vi.spyOn(browserSearch, 'createBrowserSearchScheduler').mockReturnValue({
    now: () => 0,
    yield: yieldTask,
    delay: async () => {},
  });
  const plugin = makePlugin();
  try {
    await plugin.onload();
    const index = plugin.taskIndex as TaskIndex;
    await index.initialize();
    index.installCommittedContent(
      'organization.md',
      Array.from({ length: 201 }, (_, i) => `- [ ] item ${i}`).join('\n'),
    );
    const source = index.searchSource().subscribe(() => {});
    const sizes: number[] = [];
    const signal = new AbortController().signal;
    for await (const batch of index.organization(
      { expectedGeneration: source.state.generation },
      signal,
    ))
      sizes.push(batch.items.length);
    expect(sizes).toEqual([200, 1]);
    expect(yieldTask).toHaveBeenCalledExactlyOnceWith(signal);
    source.unsubscribe();
  } finally {
    plugin.onunload();
    scheduler.mockRestore();
  }
});

it('unload cancels startup through the real composed browser backend', async () => {
  const constructed = deferred<void>();
  let terminated = false;
  const revoked: string[] = [];
  vi.stubGlobal(
    'Worker',
    class {
      constructor() {
        constructed.resolve();
      }
      postMessage(): void {}
      terminate(): void {
        terminated = true;
      }
    },
  );
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL(): string {
        return 'blob:composed-startup';
      }
      static override revokeObjectURL(url: string): void {
        revoked.push(url);
      }
    },
  );
  const plugin = makePlugin();
  try {
    await plugin.onload();
    const index = plugin.taskIndex as TaskIndex;
    await index.initialize();
    const outcome = plugin.search
      .open({ kind: 'nodes', query: 'needle' }, new AbortController().signal)
      .catch((error: unknown) => error);
    await constructed.promise;
    plugin.onunload();
    expect(terminated).toBe(true);
    expect(revoked).toEqual(['blob:composed-startup']);
    expect(await outcome).toMatchObject({ code: 'disposed' });
  } finally {
    plugin.onunload();
    vi.unstubAllGlobals();
  }
});

it('plugin load and canonical workspace bootstrap alone leave search backend cold', async () => {
  const factory = vi.spyOn(browserSearch.BrowserTaskSearchBackend, 'create');
  const constructed: unknown[] = [];
  vi.stubGlobal(
    'Worker',
    class {
      constructor() {
        constructed.push(this);
      }
    },
  );
  const plugin = makePlugin();
  try {
    await plugin.onload();
    plugin.app.workspace.setLayoutReady__();
    await plugin.taskIndex.initialize();
    await flushMicrotasks();
    expect(constructed).toHaveLength(0);
    expect(factory).not.toHaveBeenCalled();
  } finally {
    plugin.onunload();
    vi.unstubAllGlobals();
  }
});

it('discovers the public API before initialization, replaces epochs on reload and retires old clients', async () => {
  const plugin = makePlugin() as unknown as TaskCalendarPlugin;
  expect(plugin.getApi(1, { consumerId: 'test' })).toMatchObject({
    ok: false,
    error: { code: 'NOT_READY' },
  });
  await plugin.onload();
  const result = plugin.getApi(1, { consumerId: 'test' });
  if (!result.ok) throw new Error('Missing API');
  expect(await result.value.tasks.list()).toMatchObject({ error: { code: 'NOT_READY' } });
  plugin.onunload();
  expect(await result.value.ready()).toMatchObject({ error: { code: 'DISPOSED' } });
  const reloaded = makePlugin() as unknown as TaskCalendarPlugin;
  await reloaded.onload();
  try {
    const replacement = reloaded.getApi(1, { consumerId: 'test' });
    if (!replacement.ok) throw new Error('Missing replacement');
    expect(replacement.value.info.providerEpoch).not.toBe(result.value.info.providerEpoch);
  } finally {
    reloaded.onunload();
  }
});

it('advances effective public semantics synchronously before settings persistence', async () => {
  const plugin = makePlugin() as unknown as TaskCalendarPlugin;
  await plugin.onload();
  try {
    const result = plugin.getApi(1, { consumerId: 'test' });
    if (!result.ok) throw new Error('Missing API');
    const revisions: number[] = [];
    result.value.subscribe((event) => {
      revisions.push(event.semanticsRevision);
    });
    const before = revisions[revisions.length - 1];
    plugin.settings.recurrence.newOccurrencePlacement =
      plugin.settings.recurrence.newOccurrencePlacement === 'before' ? 'after' : 'before';
    const saved = plugin.saveSettings();
    expect(revisions[revisions.length - 1]).toBeGreaterThan(before ?? -1);
    await saved;
    const after = revisions[revisions.length - 1];
    plugin.settings.recurrence = {
      removeScheduledDate: plugin.settings.recurrence.removeScheduledDate,
      newOccurrencePlacement: plugin.settings.recurrence.newOccurrencePlacement,
    };
    plugin.settings.taskLifecycle = {
      addCompletionDate: plugin.settings.taskLifecycle.addCompletionDate,
      addCreatedDate: plugin.settings.taskLifecycle.addCreatedDate,
    };
    await plugin.saveSettings();
    expect(revisions[revisions.length - 1]).toBe(after);
    plugin.settings.taskPrefix = '#unrelated';
    await plugin.saveSettings();
    expect(revisions[revisions.length - 1]).toBe(after);
  } finally {
    plugin.onunload();
  }
});

it.each(['keep', 'delete'] as const)(
  'settles accepted recurring %s work truthfully after real plugin unload',
  async (mode) => {
    const plugin = makePlugin() as unknown as TaskCalendarPlugin;
    await plugin.onload();
    const entered = deferred<void>();
    const resume = deferred<void>();
    const index = (plugin as unknown as { taskIndex: TaskIndex }).taskIndex;
    try {
      await plugin.app.vault.create(
        'repeat.md',
        `- [ ] Repeat 🔁 every day 📅 2026-08-01 🏁 ${mode}\n`,
      );
      await index.initialize();
      const api = plugin.getApi(1, { consumerId: 'unload' });
      if (!api.ok) throw new Error('Missing API');
      const found = await api.value.tasks.resolve({ source: { path: 'repeat.md', line: 0 } });
      if (!found.ok || found.value.type !== 'found') throw new Error('Missing repeat task');
      const changed = vi.fn();
      api.value.subscribe(changed);
      vi.spyOn(plugin.app.vault, 'process').mockImplementation(async (file, transform) => {
        const candidate = transform(await plugin.app.vault.read(file));
        entered.resolve();
        await resume.promise;
        await plugin.app.vault.modify(file, candidate);
        return candidate;
      });
      const pending = api.value.tasks.complete({
        target: found.value.task.target,
        expectedRevision: found.value.task.revision,
        requestId: 'unload:1',
        expiresAt: Date.now() + 300_000,
      });
      await entered.promise;
      plugin.onunload();
      const callbacks = changed.mock.calls.length;
      resume.resolve();
      const result = await pending;
      expect(result).toMatchObject({
        ok: true,
        receipt: {
          effects: 'committed',
          original: { state: mode === 'delete' ? 'removed' : 'retained' },
          snapshots: 'unavailable',
        },
      });
      expect(result.receipt?.next?.target).toBeTypeOf('string');
      expect(result.receipt?.original.task).toBeUndefined();
      expect(result.receipt?.next?.task).toBeUndefined();
      expect(changed).toHaveBeenCalledTimes(callbacks);
    } finally {
      resume.resolve();
      plugin.onunload();
      vi.restoreAllMocks();
    }
  },
);

it('exposes index initialization failure through the production provider', async () => {
  const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => {});
  const plugin = makePlugin() as unknown as TaskCalendarPlugin;
  await plugin.onload();
  const failed = vi.spyOn(plugin.app.vault, 'getMarkdownFiles').mockImplementationOnce(() => {
    throw new Error('startup');
  });
  try {
    const api = plugin.getApi(1, { consumerId: 'startup' });
    if (!api.ok) throw new Error('Missing API');
    const waiting = api.value.ready();
    const index = (plugin as unknown as { taskIndex: TaskIndex }).taskIndex;
    await expect(index.initialize()).rejects.toThrow('startup');
    expect(await waiting).toMatchObject({ ok: false, error: { code: 'INITIALIZATION_FAILED' } });
    expect(diagnostic).toHaveBeenCalled();
  } finally {
    diagnostic.mockRestore();
    failed.mockRestore();
    plugin.onunload();
  }
});

it('publishes project semantics on save while ignoring preset presentation changes', async () => {
  const plugin = makePlugin() as unknown as TaskCalendarPlugin;
  await plugin.onload();
  try {
    plugin.settings.projects.propertyDefinitionsVersion = 1;
    plugin.settings.projects.propertyDefinitions = {
      'property:color': { type: 'text', presets: [{ value: 'red', color: '#fff' }] },
    };
    await plugin.saveSettings();
    const result = plugin.getApi(1, { consumerId: 'project-settings-test' });
    if (!result.ok) throw new Error('Missing API');
    const events: Array<{ generation: number; semanticsRevision: number }> = [];
    result.value.subscribe((event) => events.push(event));
    const before = events.length;
    plugin.settings.projects.propertyDefinitions['property:color'] = {
      type: 'text',
      presets: [{ value: 'red', color: '#000', display: 'dot' }],
    };
    Reflect.set(
      plugin.settings.projects.propertyDefinitions['property:color'] ?? {},
      'presetsEnabled',
      false,
    );
    await plugin.saveSettings();
    expect(events).toHaveLength(before);
    plugin.settings.projects.taskInsertionSection = 'New section';
    await plugin.saveSettings();
    expect(events).toHaveLength(before + 1);
    expect(events[events.length - 1]?.generation).toBeGreaterThan(events[0]?.generation ?? -1);
    expect(events[events.length - 1]?.semanticsRevision).toBe(events[0]?.semanticsRevision);
  } finally {
    plugin.onunload();
  }
});

it('starts ordinary task services and settings with unsupported provider preferences intact', async () => {
  const commandMode = {
    provider: 'gateway',
    model: '',
    search: 'future',
    voice: 'future',
    extra: { keep: true },
  };
  const plugin = makePlugin({ commandMode, taskPrefix: '#existing' });
  await plugin.onload();
  try {
    expect(plugin.settings.commandMode).toEqual(commandMode);
    const { parseProviderSettings } = await import('../src/ai/providers/providerSettings');
    expect(() =>
      plugin.providerConnections.model(parseProviderSettings(plugin.settings.commandMode)),
    ).toThrow(expect.objectContaining({ code: 'invalid-request' }));
    expect(plugin.settingTabs__).toHaveLength(1);
    expect(plugin.views__.has(PANEL_VIEW_TYPE)).toBe(true);
    plugin.settings.taskPrefix = '#changed';
    await plugin.saveSettings();
    expect(plugin.data__).toMatchObject({ commandMode, taskPrefix: '#changed' });
  } finally {
    plugin.onunload();
  }
});

it('shares one lazy command owner and persists input in scoped JSON outside settings', async () => {
  const plugin = makePlugin() as unknown as TaskCalendarPlugin;
  let raw: unknown = null;
  const written: string[] = [];
  vi.spyOn(plugin.app, 'loadLocalStorage').mockImplementation((key) => {
    if (key === 'abyss-tasks-mcp') return null;
    expect(key).toBe('abyss-tasks:command-sessions:v1');
    return structuredClone(raw);
  });
  vi.spyOn(plugin.app, 'saveLocalStorage').mockImplementation((key, value) => {
    written.push(key);
    raw = structuredClone(value);
  });
  await plugin.onload();
  try {
    plugin.settings.commandMode = { provider: 'unsupported' };
    const first = await plugin.getCommandSessionOwner();
    expect(plugin.getCommandSessionOwner()).toBe(first);
    expect(first.snapshot().voiceMode).toBe('manual');
    plugin.settings.commandMode = { provider: 'unsupported', voiceInputMode: 'continuous' };
    expect(first.snapshot().voiceMode).toBe('manual');
    first.open();
    first.setInput('Retained locally');
    await first.flush();
    expect(written).toEqual([]);
    const files = (plugin as unknown as PluginLike).stateFiles__;
    const sessionFiles = [...files].filter(([path]) => path.includes('/sessions/'));
    expect(sessionFiles).toHaveLength(1);
    expect(JSON.parse(expectDefined(sessionFiles[0])[1])).toMatchObject({
      version: 1,
      snapshot: { input: 'Retained locally' },
    });
    expect(files.has('.test-config/plugins/abyss-tasks/command-session-state.json')).toBe(true);
    expect(plugin.settings).not.toHaveProperty('commandSessions');
    await first.newSession();
    expect(first.snapshot().voiceMode).toBe('continuous');
    first.dispose();
  } finally {
    plugin.onunload();
    vi.restoreAllMocks();
  }
});

it('lets an already-open command owner use research after settings are corrected without startup requests', async () => {
  const { MockLanguageModelV4 } = await import('ai/test');
  const plugin = makePlugin() as unknown as TaskCalendarPlugin;
  await plugin.onload();
  try {
    plugin.settings.commandMode = { provider: 'unsupported' };
    const search = vi.spyOn(plugin.commandResearch, 'search').mockResolvedValue({
      query: 'Compare two choices',
      summary: 'Finding',
      sources: [
        {
          url: 'https://example.org/source',
          title: null,
          snippet: null,
          content: null,
          evidence: 'citation',
        },
      ],
      truncated: false,
    });
    const calls = [
      { toolName: 'interpret', input: { intent: 'plan', research: true } },
      { toolName: 'expand', input: { capabilities: ['research'] } },
      { toolName: 'research', input: { query: 'Compare two choices' } },
      {
        toolName: 'assess_research',
        input: { authorized: true, requiresTaskPreparation: false },
      },
      { toolName: 'finish', input: { state: 'ready', message: 'Compared.' } },
    ];
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        const call = expectDefined(calls.shift());
        return {
          content: [
            {
              type: 'tool-call',
              toolCallId: String(calls.length),
              toolName: call.toolName,
              input: JSON.stringify(call.input),
            },
          ],
          finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
          warnings: [],
        };
      },
    });
    const connection = vi.spyOn(plugin.providerConnections, 'model').mockReturnValue(model);
    const owner = await plugin.getCommandSessionOwner();
    owner.open();
    expect(search).not.toHaveBeenCalled();
    expect(connection).not.toHaveBeenCalled();
    await owner.submit('Compare choices');
    expect(owner.snapshot().status.kind).toBe('error');
    expect(search).not.toHaveBeenCalled();
    plugin.settings.commandMode = { provider: 'openrouter', search: 'agent' };
    expect(plugin.getCommandSessionOwner()).toBe(owner);
    await owner.submit('Compare choices');
    expect(search).toHaveBeenCalledTimes(1);
    expect(owner.snapshot().status).toEqual({
      kind: 'ready',
      message: 'Ready.',
      ref: { key: 'ready' },
    });
    owner.dispose();
  } finally {
    plugin.onunload();
    vi.restoreAllMocks();
  }
});

it('leaves the calendar usable with malformed JSON history and never recreates an owner after unload', async () => {
  const plugin = makePlugin();
  const historyPath = '.test-config/plugins/abyss-tasks/command-session-state.json';
  plugin.stateFiles__.set(historyPath, '{"version":99}');
  await plugin.onload();
  const concrete = plugin as unknown as TaskCalendarPlugin;
  expect(plugin.views__.has(PANEL_VIEW_TYPE)).toBe(true);
  const owner = await concrete.getCommandSessionOwner();
  expect(owner.persistenceFailure()?.code).toBe('UNREADABLE_HISTORY');
  owner.setInput('Retain in memory');
  expect(await owner.flush()).toBe(false);
  expect(plugin.stateFiles__.get(historyPath)).toBe('{"version":99}');
  plugin.onunload();
  await owner.drained();
  expect(() => concrete.getCommandSessionOwner()).toThrow(
    expect.objectContaining({ code: 'CLOSED' }),
  );
});
it('scopes native history paths to the actual plugin directory and rejects unsafe file IDs', async () => {
  const plugin = makePlugin() as unknown as TaskCalendarPlugin;
  plugin.manifest = { ...plugin.manifest, dir: 'custom-config/plugins/actual-plugin' };
  const port = (
    plugin as unknown as {
      commandSessionStorage(): CommandSessionStoragePort;
    }
  ).commandSessionStorage();
  await expect(port.write({ kind: 'session', fileId: '../../note' }, '{}', null)).rejects.toThrow(
    'Invalid history file ID',
  );
  const key = { kind: 'session' as const, fileId: '00000000-0000-4000-8000-000000000001' };
  await port.write(key, 'original', null);
  expect(
    (plugin as unknown as PluginLike).stateFiles__.get(
      'custom-config/plugins/actual-plugin/sessions/00000000-0000-4000-8000-000000000001.json',
    ),
  ).toBe('original');
  await expect(port.write(key, 'overwrite', null)).rejects.toThrow('already exists');
  await expect(port.write(key, 'overwrite', 'stale')).rejects.toThrow('changed outside');
  expect(await port.read(key)).toBe('original');
  await port.write(key, 'verified', 'original');
  expect(await port.read(key)).toBe('verified');
  await expect(port.remove(key.fileId, 'original')).rejects.toThrow('changed outside');
  expect(await port.read(key)).toBe('verified');
  await port.remove(key.fileId, 'verified');
  expect(await port.read(key)).toBeNull();
  await port.write(key, '\uFFFD', null);
  (plugin as unknown as PluginLike).stateAdapter__.readBinary.mockResolvedValueOnce(
    new Uint8Array([0xff]).buffer,
  );
  await expect(port.remove(key.fileId, '\uFFFD')).rejects.toThrow();
  expect(await port.read(key)).toBe('\uFFFD');
});

it('registers the calendar without reading command history and retires an in-flight first open on unload', async () => {
  const plugin = makePlugin();
  const control = '.test-config/plugins/abyss-tasks/command-session-state.json';
  const fileId = '00000000-0000-4000-8000-000000000001';
  const tombstone = `.test-config/plugins/abyss-tasks/sessions/${fileId}.json`;
  plugin.stateFiles__.set(tombstone, 'Pending cleanup');
  const raw = JSON.stringify({
    version: 3,
    activeSessionId: null,
    legacyImported: true,
    deletedFiles: [fileId],
    deletedSessions: { [fileId]: 'old session' },
    deletedFileDigests: {
      [fileId]: '3aeb3283ab7a7ea688816c651c5024e24cdf89af4e120f57502ffef503f7a242',
    },
  });
  plugin.stateFiles__.set(control, raw);
  const started = deferred<void>(),
    release = deferred<void>();
  const read = plugin.stateAdapter__.read.getMockImplementation();
  plugin.stateAdapter__.read.mockImplementation(async (path) => {
    if (path === control) {
      started.resolve();
      await release.promise;
    }
    return expectDefined(read)(path);
  });
  const concrete = plugin as unknown as TaskCalendarPlugin;
  const startup = plugin.onload();
  const first = await Promise.race([
    startup.then(() => 'calendar'),
    started.promise.then(() => 'history'),
  ]);
  if (first === 'history') release.resolve();
  await startup;
  expect(first).toBe('calendar');
  expect(plugin.views__.has(PANEL_VIEW_TYPE)).toBe(true);
  expect(plugin.stateAdapter__.read).not.toHaveBeenCalledWith(control);
  const opening = concrete.getCommandSessionOwner();
  expect(concrete.getCommandSessionOwner()).toBe(opening);
  await started.promise;
  expect(plugin.stateAdapter__.read.mock.calls.filter(([path]) => path === control)).toHaveLength(
    1,
  );
  plugin.onunload();
  release.resolve();
  await expect(opening).rejects.toMatchObject({ code: 'CLOSED' });
  expect(plugin.stateFiles__.get(tombstone)).toBe('Pending cleanup');
  expect(plugin.stateAdapter__.exists).not.toHaveBeenCalledWith(tombstone);
  expect(() => (plugin as unknown as TaskCalendarPlugin).getCommandSessionOwner()).toThrow(
    expect.objectContaining({ code: 'CLOSED' }),
  );
  const next = makePlugin() as unknown as TaskCalendarPlugin;
  Object.assign(next.app.vault, { adapter: concrete.app.vault.adapter });
  try {
    await next.onload();
    await next.getCommandSessionOwner();
    expect(plugin.stateFiles__.has(tombstone)).toBe(false);
  } finally {
    next.onunload();
  }
});

it.each(['before', 'after'] as const)(
  'finishes legacy import once when reloaded %s its first native write becomes visible',
  async (when) => {
    const host = makePlugin();
    const first = host as unknown as TaskCalendarPlugin;
    await first.onload();
    const session = first.createCommandSession({ save: async () => {} });
    session.setInput('First draft');
    const saved = session.snapshot();
    session.dispose();
    let legacy: unknown = {
      version: 1,
      activeSessionId: saved.id,
      sessions: [saved, { ...saved, id: 'another', input: 'Second draft' }].map((snapshot) => ({
        handles: 'historical',
        updatedAt: 1,
        snapshot,
      })),
    };
    const readLegacy = (key: string): unknown => {
      if (key === 'abyss-tasks-mcp') return null;
      expect(key).toBe('abyss-tasks:command-sessions:v1');
      return structuredClone(legacy);
    };
    vi.spyOn(first.app, 'loadLocalStorage').mockImplementation(readLegacy);
    const clear = vi.spyOn(first.app, 'saveLocalStorage').mockImplementation((_key, value) => {
      legacy = value;
    });
    const started = deferred<{ path: string; data: string }>(),
      release = deferred<void>();
    const write = expectDefined(host.stateAdapter__.write.getMockImplementation());
    let hold = true;
    host.stateAdapter__.write.mockImplementation(async (path, value) => {
      if (hold && path.includes('/sessions/')) {
        hold = false;
        if (when === 'after') await write(path, value);
        started.resolve({ path, data: value });
        await release.promise;
        if (when === 'after') return;
      }
      await write(path, value);
    });
    const retired = expect(first.getCommandSessionOwner()).rejects.toMatchObject({
      code: 'CLOSED',
    });
    const original = await started.promise;
    first.onunload();
    const next = makePlugin() as unknown as TaskCalendarPlugin;
    Object.assign(next.app.vault, { adapter: first.app.vault.adapter });
    vi.spyOn(next.app, 'loadLocalStorage').mockImplementation(readLegacy);
    vi.spyOn(next.app, 'saveLocalStorage').mockImplementation((key, value) => {
      first.app.saveLocalStorage(key, value);
    });
    try {
      await next.onload();
      const reopened = next.getCommandSessionOwner();
      await flushMicrotasks(0);
      release.resolve();
      const owner = await reopened;
      await retired;
      expect(owner.snapshot().input).toBe('First draft');
      expect(new Set(owner.recent().map((row) => row.snapshot.input))).toEqual(
        new Set(['First draft', 'Second draft']),
      );
      expect(host.stateFiles__.get(original.path)).toBe(original.data);
      expect(
        [...host.stateFiles__.keys()].filter((file) => file.includes('/sessions/')),
      ).toHaveLength(2);
      expect(clear).toHaveBeenCalledOnce();
    } finally {
      release.resolve();
      next.onunload();
    }
  },
);

it('finishes an already admitted history write when its plugin unloads', async () => {
  const host = makePlugin();
  const plugin = host as unknown as TaskCalendarPlugin;
  await plugin.onload();
  const owner = await plugin.getCommandSessionOwner();
  const started = deferred<void>(),
    release = deferred<void>();
  const write = expectDefined(host.stateAdapter__.write.getMockImplementation());
  host.stateAdapter__.write.mockImplementation(async (path, data) => {
    if (path.includes('/sessions/')) {
      started.resolve();
      await release.promise;
    }
    await write(path, data);
  });
  owner.setInput('Keep my journal');
  const saving = owner.flush();
  await started.promise;
  plugin.onunload();
  release.resolve();
  await Promise.all([saving, owner.drained()]);
  const entry = expectDefined([...host.stateFiles__].find(([path]) => path.includes('/sessions/')));
  expect(JSON.parse(entry[1])).toMatchObject({
    snapshot: { id: owner.snapshot().id, input: 'Keep my journal' },
  });
  expect(
    JSON.parse(
      expectDefined(
        host.stateFiles__.get('.test-config/plugins/abyss-tasks/command-session-state.json'),
      ),
    ),
  ).toMatchObject({ activeSessionId: owner.snapshot().id });
});

it('lists Rules statuses in Settings group and drag order, including numeric checkbox symbols', async () => {
  const custom = (symbol: string, type: 'todo' | 'done') => ({
    id: `number-${symbol}`,
    symbol,
    type,
    name: `Custom ${symbol}`,
    icon: '',
    core: false,
  });
  const taskStatuses = [
    ...DEFAULT_SETTINGS.taskStatuses,
    custom('5', 'done'),
    custom('9', 'todo'),
    custom('2', 'todo'),
  ];
  const plugin = makePlugin({ taskStatuses });
  try {
    await plugin.onload();
    const statuses = plugin.ruleStatuses();
    expect(statuses.map((s) => s.symbol)).toEqual([' ', '9', '2', '/', 'x', '5', '-']);
    expect(statuses.find((s) => s.symbol === '9')).toMatchObject({
      name: 'Custom 9',
      defaultForType: false,
    });
    expect(statuses.find((s) => s.symbol === 'x')?.defaultForType).toBe(true);
  } finally {
    plugin.onunload();
  }
});
