import type * as ObsidianModule from 'obsidian';
import { App, Notice, Setting } from 'obsidian';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { ProjectPropertyCatalog } from '../src/projects/ObsidianProjectProperties';
import { buildDefaultProjectKanbanSettings } from '../src/projects/projectKanbanSettings';
import { buildDefaultProjectTimelineSettings } from '../src/projects/projectTimelineSettings';
import { buildDefaultProjectsSettings, DEFAULT_SETTINGS } from '../src/settings/defaults';
import { addProjectPropertyColumn } from '../src/settings/projectTableSettings';
import { CalendarSettingsTab } from '../src/settings/SettingsTab';
import { SHORTCUT_ACTION_IDS } from '../src/settings/shortcuts';
import type { CalendarSettings } from '../src/settings/types';
import { discoveredPrefixGroupId, discoveredTagGroupId } from '../src/tags/effectiveTagGroups';
import { TagManager } from '../src/tags/TagManager';
import type { TaskSnapshot } from '../src/tasks';
import {
  cssDeclarationsFor,
  DataTransferStub,
  deferred,
  editSettingControl,
  expectDefined,
  flushMicrotasks,
  loadPluginStyles,
  methodOf,
  queryApiForTasks,
  task,
  useRealMoment,
} from './helpers';

import type { ConnectedNoticeFixture } from './support/connectedNoticeFixture';

vi.mock('obsidian', async () => {
  const actual = await vi.importActual<typeof ObsidianModule>('obsidian');
  const { ConnectedNoticeFixture } = await import('./support/connectedNoticeFixture');
  return { ...actual, Notice: vi.fn(ConnectedNoticeFixture) };
});

useRealMoment();

// A displayed tab commits its drafts on a window blur until it is hidden, and most rows never hide
// theirs. When a focused element is removed, jsdom keeps the Document focused and fires a blur at
// the window on the next focus anywhere, so an earlier row's tab could commit during a later row.
// After each row its tabs are hidden, as closing Obsidian's settings does (a second hide does
// nothing), and a temporary button takes the pending blur.
const displayedTabs: CalendarSettingsTab[] = [];

afterEach(() => {
  for (const tab of displayedTabs.splice(0)) tab.hide();
  const settle = document.body.createEl('button');
  settle.focus();
  settle.blur();
  settle.remove();
  document.querySelectorAll('.settings-test-notice').forEach((element) => {
    element.remove();
  });
});

const css = await loadPluginStyles();

function declarationsFor(selector: string): string {
  return cssDeclarationsFor(css, selector);
}

interface StubPlugin {
  app: App;
  settings: CalendarSettings;
  saveSettings: Mock<() => Promise<void>>;
  saveViewState: Mock<() => Promise<void>>;
  refreshProjectTableSettings: Mock<() => void>;
  refreshProjectSettings: Mock<() => void>;
  renameProjectStatus: Mock<(id: string, name: string, expectedName: string) => Promise<void>>;
  rebuildTaskStatusSemantics: Mock<() => void>;
  tagManager?: TagManager;
  queries?: ReturnType<typeof queryApiForTasks>;
  previewTimeTrackingReminder?: () => void;
}

function expandAllSettingsCards(settings: CalendarSettings, expanded: Set<string>): void {
  for (const group of settings.tagGroups) expanded.add(group.id);
  for (const status of settings.projects.statuses) expanded.add(status.id);
  for (const status of settings.taskStatuses) expanded.add(status.id);
  for (const column of settings.projects.table.columns) {
    expanded.add(`project-property:${column.id}`);
  }
}

type CapturedComp =
  | { type: 'text'; name: string; comp: ObsidianModule.TextComponent }
  | { type: 'dropdown'; name: string; comp: ObsidianModule.DropdownComponent }
  | { type: 'toggle'; name: string; comp: ObsidianModule.ToggleComponent }
  | { type: 'button'; name: string; comp: ObsidianModule.ButtonComponent }
  | { type: 'color'; name: string; comp: ObsidianModule.ColorComponent };

function patchSetting(captured: CapturedComp[]): () => void {
  const originalAddText = methodOf(Setting.prototype, 'addText');
  const textSpy = vi.spyOn(Setting.prototype, 'addText').mockImplementation(function (
    this: Setting,
    callback,
  ) {
    return originalAddText.call(this, (component) => {
      callback(component);
      captured.push({ type: 'text', name: this.nameEl.textContent, comp: component });
    });
  });
  const originalAddDropdown = methodOf(Setting.prototype, 'addDropdown');
  const dropdownSpy = vi.spyOn(Setting.prototype, 'addDropdown').mockImplementation(function (
    this: Setting,
    callback,
  ) {
    return originalAddDropdown.call(this, (component) => {
      callback(component);
      captured.push({ type: 'dropdown', name: this.nameEl.textContent, comp: component });
    });
  });
  const originalAddToggle = methodOf(Setting.prototype, 'addToggle');
  const toggleSpy = vi.spyOn(Setting.prototype, 'addToggle').mockImplementation(function (
    this: Setting,
    callback,
  ) {
    return originalAddToggle.call(this, (component) => {
      callback(component);
      captured.push({ type: 'toggle', name: this.nameEl.textContent, comp: component });
    });
  });
  const originalAddButton = methodOf(Setting.prototype, 'addButton');
  const buttonSpy = vi.spyOn(Setting.prototype, 'addButton').mockImplementation(function (
    this: Setting,
    callback,
  ) {
    return originalAddButton.call(this, (component) => {
      callback(component);
      captured.push({ type: 'button', name: this.nameEl.textContent, comp: component });
    });
  });
  const originalAddColorPicker = methodOf(Setting.prototype, 'addColorPicker');
  const colorSpy = vi.spyOn(Setting.prototype, 'addColorPicker').mockImplementation(function (
    this: Setting,
    callback,
  ) {
    return originalAddColorPicker.call(this, (component) => {
      callback(component);
      captured.push({ type: 'color', name: this.nameEl.textContent, comp: component });
    });
  });
  return () => {
    textSpy.mockRestore();
    dropdownSpy.mockRestore();
    toggleSpy.mockRestore();
    buttonSpy.mockRestore();
    colorSpy.mockRestore();
  };
}

function makeTab(
  settingsOverrides: Partial<CalendarSettings> = {},
  opts: {
    expand?: boolean;
    saveSettings?: StubPlugin['saveSettings'];
    saveViewState?: StubPlugin['saveViewState'];
    projectProperties?: ProjectPropertyCatalog;
    tasks?: readonly TaskSnapshot[];
    expandedTagGroupIds?: readonly string[];
  } = {},
): {
  tab: CalendarSettingsTab;
  plugin: StubPlugin;
  app: App;
  captured: CapturedComp[];
} {
  const expandCards = opts.expand ?? true;
  const app = new App();
  // Settings tests do not need plugin integrations.
  (app as unknown as Record<string, unknown>)['plugins'] = { getPlugin: () => null };
  (app as unknown as Record<string, unknown>)['internalPlugins'] = {
    getPluginById: () => null,
  };
  const settings = { ...structuredClone(DEFAULT_SETTINGS), ...settingsOverrides };
  const saveSettings =
    opts.saveSettings ?? vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const saveViewState =
    opts.saveViewState ?? vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const refreshProjectTableSettings = vi.fn<() => void>();
  const refreshProjectSettings = vi.fn<() => void>();
  const renameProjectStatus = vi.fn<
    (id: string, name: string, expectedName: string) => Promise<void>
  >(async (id: string, name: string, expectedName: string): Promise<void> => {
    const status = settings.projects.statuses.find((candidate) => candidate.id === id);
    if (status?.name !== expectedName) throw new Error('status changed externally');
    status.name = name.trim();
    await saveSettings();
  });
  const plugin: StubPlugin = {
    app,
    settings,
    saveSettings,
    saveViewState,
    refreshProjectTableSettings,
    refreshProjectSettings,
    renameProjectStatus,
    rebuildTaskStatusSemantics: vi.fn<() => void>(),
  };
  if (opts.tasks !== undefined) {
    plugin.queries = queryApiForTasks(() => opts.tasks ?? []);
    plugin.tagManager = new TagManager(app, settings, saveSettings, {
      check: () => 'ready',
      apply: async (_change, applyLive) => {
        applyLive();
      },
    });
  }
  const captured: CapturedComp[] = [];
  const restore = patchSetting(captured);
  const tab = new CalendarSettingsTab(
    app,
    plugin as unknown as ConstructorParameters<typeof CalendarSettingsTab>[1],
    opts.projectProperties,
  );
  displayedTabs.push(tab);
  // Cards (tag groups / statuses) are collapsed by default; expand them all so
  // their body Settings render and are captured for inspection.
  if (expandCards) {
    const expanded = (tab as unknown as { expandedCards_abyssPrivate: Set<string> })
      .expandedCards_abyssPrivate;
    expandAllSettingsCards(settings, expanded);
    for (const id of opts.expandedTagGroupIds ?? []) expanded.add(id);
  }
  (tab as unknown as { display(): void }).display();
  restore();
  return { tab, plugin, app, captured };
}

function openSection(tab: CalendarSettingsTab, index: number): HTMLElement {
  const headers = tab.containerEl.querySelectorAll<HTMLElement>('.abyss-settings-section-header');
  expectDefined(headers[index]).click();
  return expectDefined(
    expectDefined(
      tab.containerEl.querySelectorAll<HTMLElement>('.abyss-settings-section')[index],
    ).querySelector<HTMLElement>('.abyss-settings-section-body'),
  );
}

it('places the reminder interval last in General and previews only an explicit change', async () => {
  const { plugin, captured } = makeTab();
  const preview = vi.fn();
  plugin.previewTimeTrackingReminder = preview;
  const select = expectDefined(findComp(captured, 'Time tracking reminder', 'dropdown')).comp
    .selectEl;
  expect(Array.from(select.options, (option) => option.value)).toEqual([
    '0',
    '5',
    '10',
    '20',
    '30',
    '40',
    '50',
    '60',
  ]);
  expect(select.value).toBe('30');
  expect(select.closest('.setting-item')?.parentElement?.lastElementChild?.contains(select)).toBe(
    true,
  );
  expect(preview).not.toHaveBeenCalled();
  select.value = '10';
  select.dispatchEvent(new Event('change', { bubbles: true }));
  expect(preview).toHaveBeenCalledOnce();
  expect(plugin.settings.timeTrackingReminderMinutes).toBe(10);
  await flushMicrotasks();
  expect(plugin.saveSettings).toHaveBeenCalled();
  expect(plugin.saveViewState).not.toHaveBeenCalled();
});

/** Find a Setting's root element within a section body by its nameEl text.
 * Searches recursively so Settings nested inside tag-group cards are found. */
function findSettingEl(body: HTMLElement, name: string): HTMLElement | null {
  const allDivs = body.querySelectorAll('div');
  for (const d of allDivs) {
    if (d.textContent === name && d.children.length === 0) {
      // nameEl is child of infoEl; infoEl is child of settingEl.
      // Walk up: nameEl -> infoEl -> settingEl
      return d.parentElement?.parentElement ?? null;
    }
  }
  return null;
}

function findInput(body: HTMLElement, name: string): HTMLInputElement | null {
  const el = findSettingEl(body, name);
  if (el == null) return null;
  // TextComponent creates a plain <input> (no type attr); exclude color inputs.
  const inputs = Array.from(el.querySelectorAll<HTMLInputElement>('input'));
  return inputs.find((i) => i.type !== 'color') ?? null;
}

function findDropdown(body: HTMLElement, name: string): HTMLSelectElement | null {
  return findSettingEl(body, name)?.querySelector<HTMLSelectElement>('select') ?? null;
}

function findColorInput(body: HTMLElement, name: string): HTMLInputElement | null {
  const el = findSettingEl(body, name);
  if (el == null) return null;
  return (
    Array.from(el.querySelectorAll<HTMLInputElement>('input')).find((i) => i.type === 'color') ??
    null
  );
}

function findComp<T extends CapturedComp['type']>(
  captured: CapturedComp[],
  name: string,
  type: T,
): Extract<CapturedComp, { type: T }> | undefined {
  return captured.find(
    (c): c is Extract<CapturedComp, { type: T }> => c.name === name && c.type === type,
  );
}

function attachSettingsScroller(tab: CalendarSettingsTab, scrollTop: number): HTMLElement {
  document.body.createDiv({ cls: 'vertical-tab-content-container' }).append(tab.containerEl);
  tab.containerEl.addClass('vertical-tab-content');
  tab.containerEl.scrollTop = scrollTop;
  return tab.containerEl;
}

function cardNamed(container: HTMLElement, title: string): HTMLElement {
  return expectDefined(
    Array.from(container.querySelectorAll<HTMLElement>('.abyss-settings-card')).find(
      (card) =>
        card.querySelector(':scope > .abyss-settings-card-header > .abyss-settings-card-title')
          ?.textContent === title,
    ),
  );
}

function projectStatusRows(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      '[data-column-id="status"] .abyss-project-value-list > .abyss-project-value-row',
    ),
  );
}

function projectStatusRowNamed(container: HTMLElement, value: string): HTMLElement {
  return expectDefined(
    projectStatusRows(container).find(
      (row) => row.querySelector<HTMLInputElement>('.abyss-project-value-raw')?.value === value,
    ),
  );
}

function projectStatusRow(container: HTMLElement, id: string): HTMLElement {
  return expectDefined(
    projectStatusRows(container).find((row) => row.dataset['settingsItemId'] === id),
  );
}

function capturedButton(
  captured: CapturedComp[],
  text: string,
  sectionTitle: string,
): HTMLButtonElement {
  return expectDefined(
    captured
      .flatMap((candidate) => (candidate.type === 'button' ? [candidate.comp.buttonEl] : []))
      .find(
        (button) =>
          button.textContent === text &&
          button.closest<HTMLElement>('[data-section-title]')?.dataset['sectionTitle'] ===
            sectionTitle,
      ),
  );
}

function dragCard(source: HTMLElement, target: HTMLElement): void {
  const dataTransfer = new DataTransferStub();
  for (const [element, type] of [
    [expectDefined(source.querySelector<HTMLElement>('.abyss-settings-card-header')), 'dragstart'],
    [target, 'drop'],
  ] as const) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
    element.dispatchEvent(event);
  }
}

function dragProjectValueRow(source: HTMLElement, target: HTMLElement): void {
  const dataTransfer = new DataTransferStub();
  for (const [element, type] of [
    [expectDefined(source.querySelector<HTMLElement>('.abyss-project-value-grip')), 'dragstart'],
    [target, 'drop'],
  ] as const) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
    element.dispatchEvent(event);
  }
}

function dispatchProjectValueDragStart(source: HTMLElement): Event {
  const event = new MouseEvent('dragstart', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: new DataTransferStub() });
  expectDefined(source.querySelector<HTMLElement>('.abyss-project-value-grip')).dispatchEvent(
    event,
  );
  return event;
}

function projectStatusOrder(tab: CalendarSettingsTab): string[] {
  const projects = expectDefined(
    Array.from(tab.containerEl.querySelectorAll<HTMLElement>('.abyss-settings-section')).find(
      (section) =>
        section.querySelector('.abyss-settings-section-label')?.textContent === 'Projects',
    ),
  );
  const statusProperty = expectDefined(
    projects.querySelector<HTMLElement>('[data-card-id="project-property:status"]'),
  );
  return Array.from(
    statusProperty.querySelectorAll<HTMLElement>(
      ':scope > .abyss-settings-card-body .abyss-project-value-list > .abyss-project-value-row',
    ),
    (row) => row.dataset['settingsItemId'] ?? '',
  );
}

describe('CalendarSettingsTab project value commits', () => {
  it('commits a focused status alias when its owner window deactivates and deduplicates later boundaries', async () => {
    const projects = structuredClone(DEFAULT_SETTINGS.projects);
    projects.defaultStatusId = expectDefined(projects.statuses[0]).id;
    const { tab, plugin } = makeTab({ projects });
    document.body.append(tab.containerEl);
    try {
      const body = openSection(tab, 3);
      const status = expectDefined(plugin.settings.projects.statuses[0]);
      const row = projectStatusRowNamed(body, status.name);
      const alias = expectDefined(
        row.querySelector<HTMLInputElement>('.abyss-project-value-alias'),
      );
      const defaultStatus = expectDefined(findDropdown(body, 'Default status'));
      const savedSettings: CalendarSettings[] = [];
      plugin.saveSettings.mockImplementation(async () => {
        savedSettings.push(structuredClone(plugin.settings));
      });

      alias.focus();
      alias.value = 'Current work';
      alias.dispatchEvent(new Event('input', { bubbles: true }));
      const ownerWindow = expectDefined(tab.containerEl.ownerDocument.defaultView);
      ownerWindow.dispatchEvent(new Event('blur'));
      await flushMicrotasks();

      expect(tab.containerEl.ownerDocument.activeElement).toBe(alias);
      expect(status.displayName).toBe('Current work');
      expect(savedSettings).toHaveLength(1);
      expect(savedSettings[0]?.projects.statuses[0]?.displayName).toBe('Current work');
      expect(defaultStatus.selectedOptions[0]?.textContent).toBe('Current work');

      alias.dispatchEvent(new Event('change', { bubbles: true }));
      alias.dispatchEvent(new FocusEvent('blur'));
      ownerWindow.dispatchEvent(new Event('blur'));
      await flushMicrotasks();

      expect(plugin.saveSettings).toHaveBeenCalledOnce();
    } finally {
      tab.hide();
      tab.containerEl.remove();
    }
  });

  it('commits the first and subsequent preset raw drafts on owner-window deactivation', async () => {
    const projects = structuredClone(DEFAULT_SETTINGS.projects);
    projects.table.columns.push({ id: 'property:Priority', visible: true });
    projects.propertyDefinitions['property:Priority'] = {
      type: 'text',
      presets: [{ value: 'low' }],
    };
    const { tab, plugin } = makeTab(
      { projects },
      {
        projectProperties: {
          list: () => [{ name: 'Priority', type: 'text' }],
          inspect: () => ({
            kind: 'available',
            property: { name: 'Priority', type: 'text' },
            assignment: { kind: 'none' },
          }),
          values: () => [],
          onChange: () => () => {},
        },
      },
    );
    document.body.append(tab.containerEl);
    try {
      const body = openSection(tab, 3);
      const raw = expectDefined(
        body.querySelector<HTMLInputElement>(
          '[data-column-id="property:Priority"] .abyss-project-value-raw',
        ),
      );
      const definition = expectDefined(
        plugin.settings.projects.propertyDefinitions['property:Priority'],
      );
      const ownerWindow = expectDefined(tab.containerEl.ownerDocument.defaultView);

      raw.focus();
      raw.value = 'high';
      raw.dispatchEvent(new Event('input', { bubbles: true }));
      ownerWindow.dispatchEvent(new Event('blur'));
      await flushMicrotasks();
      expect(definition.presets).toEqual([{ value: 'high' }]);

      raw.value = 'urgent';
      raw.dispatchEvent(new Event('input', { bubbles: true }));
      ownerWindow.dispatchEvent(new Event('blur'));
      await flushMicrotasks();

      expect(definition.presets).toEqual([{ value: 'urgent' }]);
      expect(plugin.saveSettings).toHaveBeenCalledTimes(2);
    } finally {
      tab.hide();
      tab.containerEl.remove();
    }
  });

  it('retries an unchanged rejected preset after its duplicate conflict is removed', async () => {
    const projects = structuredClone(DEFAULT_SETTINGS.projects);
    projects.table.columns.push({ id: 'property:Priority', visible: true });
    projects.propertyDefinitions['property:Priority'] = {
      type: 'text',
      presets: [{ value: '🔺' }, { value: '⏫' }],
    };
    const { tab, plugin } = makeTab(
      { projects },
      {
        projectProperties: {
          list: () => [{ name: 'Priority', type: 'text' }],
          inspect: () => ({
            kind: 'available',
            property: { name: 'Priority', type: 'text' },
            assignment: { kind: 'none' },
          }),
          values: () => [],
          onChange: () => () => {},
        },
      },
    );
    document.body.append(tab.containerEl);
    try {
      const body = openSection(tab, 3);
      const rows = Array.from(
        body.querySelectorAll<HTMLElement>(
          '[data-column-id="property:Priority"] .abyss-project-value-row',
        ),
      );
      const first = expectDefined(
        expectDefined(rows[0]).querySelector<HTMLInputElement>('.abyss-project-value-raw'),
      );
      const second = expectDefined(
        expectDefined(rows[1]).querySelector<HTMLInputElement>('.abyss-project-value-raw'),
      );
      const definition = expectDefined(
        plugin.settings.projects.propertyDefinitions['property:Priority'],
      );

      first.value = '⏫';
      first.dispatchEvent(new Event('input', { bubbles: true }));
      first.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
      await flushMicrotasks();

      expect(definition.presets).toEqual([{ value: '🔺' }, { value: '⏫' }]);
      expect(plugin.saveSettings).not.toHaveBeenCalled();
      expect(expectDefined(rows[0]).querySelector('[role="status"]')?.textContent).not.toBe('');

      second.value = 'QA freed';
      second.dispatchEvent(new Event('input', { bubbles: true }));
      second.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
      await flushMicrotasks();
      expect(definition.presets).toEqual([{ value: '🔺' }, { value: 'QA freed' }]);

      first.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
      await flushMicrotasks();

      expect(definition.presets).toEqual([{ value: '⏫' }, { value: 'QA freed' }]);
      expect(plugin.saveSettings).toHaveBeenCalledTimes(2);
      expect(expectDefined(rows[0]).querySelector('[role="status"]')?.textContent).toBe('');
    } finally {
      tab.hide();
      tab.containerEl.remove();
    }
  });

  it('clears a rejected preset error when its draft returns to the accepted value', async () => {
    const projects = structuredClone(DEFAULT_SETTINGS.projects);
    projects.table.columns.push({ id: 'property:Priority', visible: true });
    projects.propertyDefinitions['property:Priority'] = {
      type: 'text',
      presets: [{ value: '🔺' }, { value: '⏫' }],
    };
    const { tab, plugin } = makeTab(
      { projects },
      {
        projectProperties: {
          list: () => [{ name: 'Priority', type: 'text' }],
          inspect: () => ({
            kind: 'available',
            property: { name: 'Priority', type: 'text' },
            assignment: { kind: 'none' },
          }),
          values: () => [],
          onChange: () => () => {},
        },
      },
    );
    document.body.append(tab.containerEl);
    try {
      const body = openSection(tab, 3);
      const firstRow = expectDefined(
        body.querySelector<HTMLElement>(
          '[data-column-id="property:Priority"] .abyss-project-value-row',
        ),
      );
      const first = expectDefined(
        firstRow.querySelector<HTMLInputElement>('.abyss-project-value-raw'),
      );
      const error = expectDefined(firstRow.querySelector<HTMLElement>('[role="status"]'));
      const definition = expectDefined(
        plugin.settings.projects.propertyDefinitions['property:Priority'],
      );

      first.value = '⏫';
      first.dispatchEvent(new Event('input', { bubbles: true }));
      first.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
      await flushMicrotasks();
      expect(error.textContent).not.toBe('');

      first.value = '🔺';
      first.dispatchEvent(new Event('input', { bubbles: true }));
      first.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
      await flushMicrotasks();

      expect(error.textContent).toBe('');
      expect(definition.presets).toEqual([{ value: '🔺' }, { value: '⏫' }]);
      expect(plugin.saveSettings).not.toHaveBeenCalled();

      first.dispatchEvent(new Event('change', { bubbles: true }));
      first.dispatchEvent(new FocusEvent('blur'));
      expectDefined(tab.containerEl.ownerDocument.defaultView).dispatchEvent(new Event('blur'));
      await flushMicrotasks();
      expect(plugin.saveSettings).not.toHaveBeenCalled();
    } finally {
      tab.hide();
      tab.containerEl.remove();
    }
  });

  it('commits the first added preset through raw, alias, and appearance controls without another add', async () => {
    const projects = structuredClone(DEFAULT_SETTINGS.projects);
    projects.table.columns.push({ id: 'property:Priority', visible: true });
    projects.propertyDefinitions['property:Priority'] = { type: 'text', presets: [] };
    const { tab, plugin } = makeTab(
      { projects },
      {
        projectProperties: {
          list: () => [{ name: 'Priority', type: 'text' }],
          inspect: () => ({
            kind: 'available',
            property: { name: 'Priority', type: 'text' },
            assignment: { kind: 'none' },
          }),
          values: () => [],
          onChange: () => () => {},
        },
      },
    );
    document.body.append(tab.containerEl);
    try {
      let body = openSection(tab, 3);
      expectDefined(
        body.querySelector<HTMLButtonElement>(
          '[data-column-id="property:Priority"] .abyss-project-preset-add',
        ),
      ).click();
      await flushMicrotasks();

      body = expectDefined(
        Array.from(tab.containerEl.querySelectorAll<HTMLElement>('.abyss-settings-section'))
          .find((section) => section.dataset['sectionTitle'] === 'Projects')
          ?.querySelector<HTMLElement>('.abyss-settings-section-body'),
      );
      const row = expectDefined(
        body.querySelector<HTMLElement>(
          '[data-column-id="property:Priority"] .abyss-project-value-row',
        ),
      );
      const raw = expectDefined(row.querySelector<HTMLInputElement>('.abyss-project-value-raw'));
      const alias = expectDefined(
        row.querySelector<HTMLInputElement>('.abyss-project-value-alias'),
      );
      const appearance = expectDefined(
        row.querySelector<HTMLSelectElement>('.abyss-project-value-appearance'),
      );
      const ownerWindow = expectDefined(tab.containerEl.ownerDocument.defaultView);

      raw.focus();
      raw.value = 'urgent';
      raw.dispatchEvent(new Event('input', { bubbles: true }));
      ownerWindow.dispatchEvent(new Event('blur'));
      alias.focus();
      alias.value = 'Urgent';
      alias.dispatchEvent(new Event('input', { bubbles: true }));
      ownerWindow.dispatchEvent(new Event('blur'));
      appearance.value = 'dot';
      appearance.dispatchEvent(new Event('change', { bubbles: true }));
      await flushMicrotasks();

      (tab as unknown as { display(): void }).display();
      expect(plugin.settings.projects.propertyDefinitions['property:Priority']?.presets).toEqual([
        { value: 'urgent', displayName: 'Urgent', display: 'dot' },
      ]);
      expect(
        tab.containerEl.querySelectorAll(
          '[data-column-id="property:Priority"] .abyss-project-value-row',
        ),
      ).toHaveLength(1);
      expect(plugin.saveSettings).toHaveBeenCalledTimes(4);
    } finally {
      tab.hide();
      tab.containerEl.remove();
    }
  });

  it('keeps invalid and duplicate number drafts visible until a valid owner-window commit', async () => {
    const projects = structuredClone(DEFAULT_SETTINGS.projects);
    projects.table.columns.push({ id: 'property:Budget', visible: true });
    projects.propertyDefinitions['property:Budget'] = {
      type: 'number',
      presets: [{ value: 1 }, { value: 2 }],
    };
    const { tab, plugin } = makeTab({ projects });
    document.body.append(tab.containerEl);
    try {
      const body = openSection(tab, 3);
      const input = expectDefined(
        body.querySelector<HTMLInputElement>(
          '[data-column-id="property:Budget"] .abyss-project-value-raw',
        ),
      );
      const definition = expectDefined(
        plugin.settings.projects.propertyDefinitions['property:Budget'],
      );
      const ownerWindow = expectDefined(tab.containerEl.ownerDocument.defaultView);

      input.focus();
      input.value = '2';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      ownerWindow.dispatchEvent(new Event('blur'));
      await flushMicrotasks();
      expect(definition.presets).toEqual([{ value: 1 }, { value: 2 }]);
      expect(input.value).toBe('2');
      expect(plugin.saveSettings).not.toHaveBeenCalled();

      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      ownerWindow.dispatchEvent(new Event('blur'));
      await flushMicrotasks();
      expect(definition.presets).toEqual([{ value: 1 }, { value: 2 }]);
      expect(input.value).toBe('');
      expect(plugin.saveSettings).not.toHaveBeenCalled();

      input.value = '3';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      ownerWindow.dispatchEvent(new Event('blur'));
      await flushMicrotasks();
      expect(definition.presets).toEqual([{ value: 3 }, { value: 2 }]);
      expect(plugin.saveSettings).toHaveBeenCalledOnce();
    } finally {
      tab.hide();
      tab.containerEl.remove();
    }
  });

  it('flushes a pending preset alias on hide and removes its owner-window listener', async () => {
    const projects = structuredClone(DEFAULT_SETTINGS.projects);
    projects.table.columns.push({ id: 'property:Priority', visible: true });
    projects.propertyDefinitions['property:Priority'] = {
      type: 'text',
      presets: [{ value: 'high' }],
    };
    const { tab, plugin } = makeTab(
      { projects },
      {
        projectProperties: {
          list: () => [{ name: 'Priority', type: 'text' }],
          inspect: () => ({
            kind: 'available',
            property: { name: 'Priority', type: 'text' },
            assignment: { kind: 'none' },
          }),
          values: () => [],
          onChange: () => () => {},
        },
      },
    );
    document.body.append(tab.containerEl);
    let hidden = false;
    try {
      const alias = expectDefined(
        tab.containerEl.querySelector<HTMLInputElement>(
          '[data-column-id="property:Priority"] .abyss-project-value-alias',
        ),
      );
      const ownerWindow = expectDefined(tab.containerEl.ownerDocument.defaultView);
      alias.value = 'High priority';
      alias.dispatchEvent(new Event('input', { bubbles: true }));

      tab.hide();
      hidden = true;
      await flushMicrotasks();

      expect(plugin.settings.projects.propertyDefinitions['property:Priority']?.presets).toEqual([
        { value: 'high', displayName: 'High priority' },
      ]);
      expect(plugin.saveSettings).toHaveBeenCalledOnce();

      alias.value = 'Detached draft';
      alias.dispatchEvent(new Event('input', { bubbles: true }));
      ownerWindow.dispatchEvent(new Event('blur'));
      await flushMicrotasks();
      expect(plugin.saveSettings).toHaveBeenCalledOnce();
    } finally {
      if (!hidden) tab.hide();
      tab.containerEl.remove();
    }
  });

  it('commits native preset color input once and deduplicates its following change event', async () => {
    const projects = structuredClone(DEFAULT_SETTINGS.projects);
    projects.table.columns.push({ id: 'property:Priority', visible: true });
    projects.propertyDefinitions['property:Priority'] = {
      type: 'text',
      presets: [{ value: 'high', color: '#c74848' }],
    };
    const { tab, plugin } = makeTab(
      { projects },
      {
        projectProperties: {
          list: () => [{ name: 'Priority', type: 'text' }],
          inspect: () => ({
            kind: 'available',
            property: { name: 'Priority', type: 'text' },
            assignment: { kind: 'none' },
          }),
          values: () => [],
          onChange: () => () => {},
        },
      },
    );
    try {
      const body = openSection(tab, 3);
      const color = expectDefined(
        body.querySelector<HTMLInputElement>(
          '[data-column-id="property:Priority"] .abyss-project-value-color',
        ),
      );

      color.value = '#28b8a5';
      color.dispatchEvent(new Event('input', { bubbles: true }));
      await flushMicrotasks();

      expect(plugin.settings.projects.propertyDefinitions['property:Priority']?.presets).toEqual([
        { value: 'high', color: '#28b8a5' },
      ]);
      expect(plugin.saveSettings).toHaveBeenCalledOnce();

      color.dispatchEvent(new Event('change', { bubbles: true }));
      await flushMicrotasks();
      expect(plugin.saveSettings).toHaveBeenCalledOnce();
    } finally {
      tab.hide();
    }
  });

  it('runs a status rename once when the owner window deactivates with its raw input focused', async () => {
    const { tab, plugin } = makeTab();
    document.body.append(tab.containerEl);
    try {
      const body = openSection(tab, 3);
      const input = expectDefined(
        projectStatusRowNamed(body, 'inbox').querySelector<HTMLInputElement>(
          '.abyss-project-value-raw',
        ),
      );
      input.focus();
      input.value = 'running';
      input.dispatchEvent(new Event('input', { bubbles: true }));

      expectDefined(tab.containerEl.ownerDocument.defaultView).dispatchEvent(new Event('blur'));
      await flushMicrotasks();

      expect(plugin.renameProjectStatus).toHaveBeenCalledWith('status-1', 'running', 'inbox');
      expect(plugin.renameProjectStatus).toHaveBeenCalledOnce();

      input.dispatchEvent(new Event('change', { bubbles: true }));
      input.dispatchEvent(new FocusEvent('blur'));
      await flushMicrotasks();
      expect(plugin.renameProjectStatus).toHaveBeenCalledOnce();
    } finally {
      tab.hide();
      tab.containerEl.remove();
    }
  });

  it('does not recreate a settings window listener when a raw status rename settles after hide', async () => {
    const { tab, plugin } = makeTab();
    document.body.append(tab.containerEl);
    const ownerWindow = expectDefined(tab.containerEl.ownerDocument.defaultView);
    const addWindowListener = vi.spyOn(ownerWindow, 'addEventListener');
    const pendingRename = deferred<void>();
    plugin.renameProjectStatus.mockImplementation(() => pendingRename.promise);
    let hidden = false;
    try {
      const body = openSection(tab, 3);
      const input = expectDefined(
        projectStatusRowNamed(body, 'inbox').querySelector<HTMLInputElement>(
          '.abyss-project-value-raw',
        ),
      );
      input.value = 'running';
      input.dispatchEvent(new Event('input', { bubbles: true }));

      tab.hide();
      hidden = true;
      expect(plugin.renameProjectStatus).toHaveBeenCalledOnce();
      addWindowListener.mockClear();

      pendingRename.resolve();
      await flushMicrotasks();

      expect(addWindowListener).not.toHaveBeenCalled();
    } finally {
      if (!hidden) tab.hide();
      addWindowListener.mockRestore();
      tab.containerEl.remove();
    }
  });

  it('does not repeat a pending raw status rename after an intervening settings rebuild', async () => {
    const { tab, plugin } = makeTab();
    document.body.append(tab.containerEl);
    const status = expectDefined(plugin.settings.projects.statuses[0]);
    const pendingRename = deferred<void>();
    plugin.renameProjectStatus.mockImplementation(async (_id, name) => {
      await pendingRename.promise;
      status.name = name;
    });
    try {
      const body = openSection(tab, 3);
      const input = expectDefined(
        projectStatusRowNamed(body, 'inbox').querySelector<HTMLInputElement>(
          '.abyss-project-value-raw',
        ),
      );
      input.focus();
      input.value = 'running';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      expectDefined(tab.containerEl.ownerDocument.defaultView).dispatchEvent(new Event('blur'));
      expect(plugin.renameProjectStatus).toHaveBeenCalledOnce();

      (tab as unknown as { display(): void }).display();
      pendingRename.resolve();
      await flushMicrotasks();

      expect(plugin.renameProjectStatus).toHaveBeenCalledOnce();
    } finally {
      tab.hide();
      tab.containerEl.remove();
    }
  });

  it('restores the current raw status control when a pending rename fails after a rebuild', async () => {
    let rejectRename!: (error: Error) => void;
    const pendingRename = new Promise<void>((_resolve, reject) => {
      rejectRename = reject;
    });
    const failure = new Error('status changed externally');
    const { tab, plugin } = makeTab();
    document.body.append(tab.containerEl);
    plugin.renameProjectStatus.mockImplementation(() => pendingRename);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const body = openSection(tab, 3);
      const input = expectDefined(
        projectStatusRowNamed(body, 'inbox').querySelector<HTMLInputElement>(
          '.abyss-project-value-raw',
        ),
      );
      input.focus();
      input.value = 'running';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      expectDefined(tab.containerEl.ownerDocument.defaultView).dispatchEvent(new Event('blur'));
      (tab as unknown as { display(): void }).display();

      rejectRename(failure);
      await flushMicrotasks();

      const current = expectDefined(
        projectStatusRow(tab.containerEl, 'status-1').querySelector<HTMLInputElement>(
          '.abyss-project-value-raw',
        ),
      );
      expect(current.value).toBe('inbox');
      expect(current.disabled).toBe(false);
      expect(plugin.renameProjectStatus).toHaveBeenCalledOnce();
    } finally {
      tab.hide();
      tab.containerEl.remove();
    }
    expect(log).toHaveBeenCalledExactlyOnceWith('[abyss-tasks] Could not rename project status', {
      statusId: 'status-1',
      expectedName: 'inbox',
      requestedName: 'running',
      cause: failure,
    });
  });
});

describe('CalendarSettingsTab renderGeneralSettings', () => {
  it('task prefix input reflects setting and saves on change', () => {
    const { tab, plugin, captured } = makeTab({ taskPrefix: '#task' });
    const body = openSection(tab, 0);
    const input = findInput(body, 'Task prefix');
    expect(input).not.toBeNull();
    expect(expectDefined(input).value).toBe('#task');
    expect(plugin.saveSettings).not.toHaveBeenCalled();
    editSettingControl(
      expectDefined(findComp(captured, 'Task prefix', 'text')).comp.inputEl,
      '#todo',
    );
    expect(plugin.saveSettings).toHaveBeenCalledOnce();
    expect(plugin.settings.taskPrefix).toBe('#todo');
  });

  it('explains that a tagged prefix keeps tasks created elsewhere out of an untagged inbox', () => {
    const { tab } = makeTab({
      taskPrefix: 'Plan #work',
      inbox: { mode: 'untagged', tag: '', removeTagOnAssign: true },
    });
    const body = openSection(tab, 0);

    expect(body.textContent).toContain(
      'Tasks created elsewhere with this prefix do not appear in an untagged inbox.',
    );
  });

  it('refreshes the task-prefix explanation after adding and removing the last tag', async () => {
    const { tab, captured } = makeTab({
      taskPrefix: '',
      inbox: { mode: 'untagged', tag: '', removeTagOnAssign: true },
    });
    activeDocument.body.append(tab.containerEl);
    const body = openSection(tab, 0);
    const input = expectDefined(findInput(body, 'Task prefix'));
    const component = expectDefined(findComp(captured, 'Task prefix', 'text')).comp;
    input.focus();
    expect(body.textContent).not.toContain(
      'Tasks created elsewhere with this prefix do not appear in an untagged inbox.',
    );

    editSettingControl(component.inputEl, '#work');
    await flushMicrotasks();
    expect(body.textContent).toContain(
      'Tasks created elsewhere with this prefix do not appear in an untagged inbox.',
    );
    expect(activeDocument.activeElement).toBe(input);

    editSettingControl(component.inputEl, 'plain text');
    await flushMicrotasks();
    expect(body.textContent).not.toContain(
      'Tasks created elsewhere with this prefix do not appear in an untagged inbox.',
    );
    expect(activeDocument.activeElement).toBe(input);
  });

  it('does not reclaim focus when a delayed task-prefix save settles', async () => {
    const pending = deferred<void>();
    const saveSettings = vi.fn(() => pending.promise);
    const { tab, captured } = makeTab(
      { taskPrefix: '', inbox: { mode: 'untagged', tag: '', removeTagOnAssign: true } },
      { saveSettings },
    );
    activeDocument.body.append(tab.containerEl);
    const body = openSection(tab, 0);
    const input = expectDefined(findInput(body, 'Task prefix'));
    const other = activeDocument.body.createEl('button');
    input.focus();

    editSettingControl(
      expectDefined(findComp(captured, 'Task prefix', 'text')).comp.inputEl,
      '#work',
    );
    other.focus();
    pending.resolve();
    await flushMicrotasks();

    expect(body.textContent).toContain(
      'Tasks created elsewhere with this prefix do not appear in an untagged inbox.',
    );
    expect(activeDocument.activeElement).toBe(other);
    other.remove();
  });

  it('task file input reflects setting and saves on change', () => {
    const { tab, plugin, captured } = makeTab({ taskFilePath: 'inbox.md' });
    const body = openSection(tab, 0);
    const input = findInput(body, 'Task file');
    expect(input).not.toBeNull();
    expect(expectDefined(input).value).toBe('inbox.md');
    editSettingControl(
      expectDefined(findComp(captured, 'Task file', 'text')).comp.inputEl,
      'new.md',
    );
    expect(plugin.saveSettings).toHaveBeenCalled();
    expect(plugin.settings.taskFilePath).toBe('new.md');
  });

  it('commits archive and ignore inputs as completed drafts and keeps generated exclusions in sync', async () => {
    const { tab, plugin } = makeTab();
    const body = openSection(tab, 0);
    const archive = expectDefined(findInput(body, 'Archive file'));
    const ignore = expectDefined(findInput(body, 'Ignored task sources'));

    archive.value = 'tasks/archive-2.md';
    archive.dispatchEvent(new Event('input', { bubbles: true }));
    expect(plugin.saveSettings).not.toHaveBeenCalled();
    archive.dispatchEvent(new FocusEvent('blur'));
    await flushMicrotasks();

    expect(plugin.settings.taskArchivePath).toBe('tasks/archive-2.md');
    expect(plugin.settings.taskIgnoreQuery).toBe('"tasks/archive.md"');
    expect(ignore.value).toBe('"tasks/archive.md"');

    ignore.value = `${ignore.value} OR #private`;
    ignore.dispatchEvent(new Event('input', { bubbles: true }));
    ignore.dispatchEvent(new FocusEvent('blur'));
    await flushMicrotasks();

    expect(plugin.settings.taskIgnoreQuery).toBe('"tasks/archive.md" OR #private');
    expect(plugin.saveSettings).toHaveBeenCalledTimes(2);
  });

  it('note template input reflects setting and saves on change', () => {
    const { tab, plugin, captured } = makeTab({ taskTemplatePath: 'templates/task.md' });
    const body = openSection(tab, 0);
    expect(expectDefined(findInput(body, 'Note template')).value).toBe('templates/task.md');
    editSettingControl(
      expectDefined(findComp(captured, 'Note template', 'text')).comp.inputEl,
      'templates/new.md',
    );
    expect(plugin.settings.taskTemplatePath).toBe('templates/new.md');
  });

  it('shows and persists section placement only while section insertion is selected', () => {
    const { tab, plugin, captured } = makeTab({
      taskInsertionMode: 'section',
      taskInsertionSectionPosition: 'bottom',
    });
    openSection(tab, 0);

    const position = expectDefined(findComp(captured, 'Section position', 'dropdown'));
    expect(position.comp.getValue()).toBe('bottom');
    editSettingControl(position.comp.selectEl, 'top');

    expect(plugin.settings.taskInsertionSectionPosition).toBe('top');
    expect(plugin.saveSettings).toHaveBeenCalled();
  });

  it('shows and persists project section placement while project section insertion is selected', () => {
    const projects = structuredClone(DEFAULT_SETTINGS.projects);
    projects.taskInsertionMode = 'section';
    projects.taskInsertionSectionPosition = 'bottom';
    const { tab, plugin, captured } = makeTab({ projects });
    openSection(tab, 3);

    const position = expectDefined(findComp(captured, 'Task section position', 'dropdown'));
    expect(position.comp.getValue()).toBe('bottom');
    editSettingControl(position.comp.selectEl, 'top');

    expect(plugin.settings.projects.taskInsertionSectionPosition).toBe('top');
    expect(plugin.saveSettings).toHaveBeenCalled();
  });
});

describe('CalendarSettingsTab Hotkeys', () => {
  function hotkeysBody(tab: CalendarSettingsTab): HTMLElement {
    return openSection(tab, 6);
  }

  function shortcutInput(body: HTMLElement, action: string): HTMLInputElement {
    return expectDefined(
      body.querySelector<HTMLInputElement>(`[data-shortcut-action="${action}"]`),
    );
  }

  it('renders Analysis before Search and persists customized and disabled Hotkeys values', async () => {
    const { tab, plugin } = makeTab();
    const body = hotkeysBody(tab);
    const inputs = [...body.querySelectorAll<HTMLInputElement>('[data-shortcut-action]')];
    const input = shortcutInput(body, 'openStatistics');
    expect(inputs[inputs.length - 2]).toBe(input);
    expect(inputs[inputs.length - 1]?.dataset['shortcutAction']).toBe('openSearch');
    expect(body.querySelector(`label[for="${input.id}"]`)?.textContent).toBe('Analysis');
    expect(input.value).toBe('A');
    input.value = 'Alt 8 | shift a';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flushMicrotasks();
    expect(plugin.settings.shortcuts.openStatistics).toBe('Alt 8 | shift a');
    expect(plugin.saveSettings).toHaveBeenCalledOnce();
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flushMicrotasks();
    expect(plugin.settings.shortcuts.openStatistics).toBe('');
    expect(plugin.saveSettings).toHaveBeenCalledTimes(2);
    expect(input.getAttribute('aria-invalid')).toBeNull();
  });

  it('persists raw invalid values and announces the row-level issue', () => {
    const { tab, plugin } = makeTab();
    const input = shortcutInput(hotkeysBody(tab), 'openQuickCapture');

    input.value = 'Ctrl+Q';
    input.dispatchEvent(new Event('input', { bubbles: true }));

    expect(plugin.settings.shortcuts.openQuickCapture).toBe('Ctrl+Q');
    expect(plugin.saveSettings).toHaveBeenCalledOnce();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    const describedBy = input.getAttribute('aria-describedby');
    expect(describedBy).not.toBeNull();
    expect(tab.containerEl.querySelector(`#${describedBy}`)?.textContent).toContain('valid');
    expect(tab.containerEl.querySelector(`#${describedBy}`)?.getAttribute('role')).toBeNull();
    expect(tab.containerEl.querySelectorAll('[role="alert"]')).toHaveLength(0);
  });

  it('keeps collapsed Hotkeys inputs out of sequential focus and exposes disclosure state', () => {
    const { tab } = makeTab();
    const section = expectDefined(
      tab.containerEl.querySelectorAll<HTMLElement>('.abyss-settings-section')[6],
    );
    const header = expectDefined(
      section.querySelector<HTMLButtonElement>('.abyss-settings-section-header'),
    );
    const body = expectDefined(section.querySelector<HTMLElement>('.abyss-settings-section-body'));

    expect(header.tagName).toBe('BUTTON');
    expect(header.getAttribute('aria-expanded')).toBe('false');
    expect(header.getAttribute('aria-controls')).toBe(body.id);
    expect(body.hidden).toBe(true);
    expect(body.querySelectorAll('input')).toHaveLength(SHORTCUT_ACTION_IDS.length);

    header.click();
    expect(header.getAttribute('aria-expanded')).toBe('true');
    expect(body.hidden).toBe(false);
  });

  it('uses one atomic polite status for settled validation instead of duplicate alerts', () => {
    const { tab } = makeTab();
    const body = hotkeysBody(tab);
    const tasks = shortcutInput(body, 'openTasks');
    const status = expectDefined(
      body.querySelector<HTMLElement>('.abyss-shortcut-validation-status'),
    );

    for (const value of ['C', 'Ct', 'Ctr', 'Ctrl', 'Q']) {
      tasks.value = value;
      tasks.dispatchEvent(new Event('input', { bubbles: true }));
    }
    expect(status.textContent).toBe('');
    tasks.dispatchEvent(new FocusEvent('blur'));

    expect(status.getAttribute('role')).toBe('status');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.getAttribute('aria-atomic')).toBe('true');
    expect(status.classList).toContain('abyss-sr-only');
    expect(status.textContent).toBe(
      'Q conflicts with Quick capture and is disabled. No alternatives remain active.',
    );
    expect(body.querySelectorAll('[role="alert"]')).toHaveLength(0);

    tasks.value = '';
    tasks.dispatchEvent(new Event('input', { bubbles: true }));
    expect(tasks.getAttribute('aria-invalid')).toBeNull();
    expect(status.textContent).toBe('');
  });

  it('keeps the active input and its caret while conflict feedback updates every affected row', () => {
    const { tab, plugin } = makeTab();
    const body = hotkeysBody(tab);
    const quickCapture = shortcutInput(body, 'openQuickCapture');
    const tasks = shortcutInput(body, 'openTasks');
    document.body.appendChild(tab.containerEl);
    tasks.focus();
    tasks.setSelectionRange(1, 1);

    tasks.value = 'Q';
    tasks.dispatchEvent(new Event('input', { bubbles: true }));

    expect(plugin.settings.shortcuts.openTasks).toBe('Q');
    expect(plugin.saveSettings).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(tasks);
    expect(tasks.selectionStart).toBe(1);
    expect(tasks.getAttribute('aria-invalid')).toBe('true');
    expect(quickCapture.getAttribute('aria-invalid')).toBe('true');
    expect(tasks.isConnected).toBe(true);
    tab.containerEl.remove();
  });

  it('keeps blank shortcut values as disabled without an issue', () => {
    const { tab, plugin } = makeTab();
    const input = shortcutInput(hotkeysBody(tab), 'openQuickCapture');

    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));

    expect(plugin.settings.shortcuts.openQuickCapture).toBe('');
    expect(input.getAttribute('aria-invalid')).not.toBe('true');
    expect(input.getAttribute('aria-describedby')).toBeNull();
  });

  it('explains partial conflicts with an accessible row warning', () => {
    const { tab, plugin } = makeTab();
    plugin.settings.shortcuts.openQuickCapture = 'Q | shift 7';
    plugin.settings.shortcuts.openSearch = 'Q | S';
    (tab as unknown as { display(): void }).display();
    const body = hotkeysBody(tab);
    const quickCapture = shortcutInput(body, 'openQuickCapture');
    const issueId = quickCapture.getAttribute('aria-describedby');
    const issue = expectDefined(body.querySelector<HTMLElement>(`#${issueId}`));

    expect(quickCapture.getAttribute('aria-invalid')).toBe('true');
    expect(issue.textContent).toContain(
      'Q conflicts with Search and is disabled. shift 7 remains active.',
    );
    const warning = expectDefined(issue.querySelector<HTMLElement>('.abyss-shortcut-warning-icon'));
    const status = expectDefined(
      body.querySelector<HTMLElement>('.abyss-shortcut-validation-status'),
    );
    expect(warning.getAttribute('aria-hidden')).toBe('true');
    expect(issue.classList).not.toContain('abyss-sr-only');
    expect(declarationsFor('.abyss-shortcut-issue')).toContain('display: flex');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.classList).toContain('abyss-sr-only');
  });

  it('resets the margin of the empty validation status only', () => {
    expect(declarationsFor('.abyss-shortcut-validation-status:empty').trim()).toBe('margin: 0;');
    expect(declarationsFor('.abyss-shortcut-save-feedback')).not.toContain('margin');
  });

  it.each([
    ['empty', 'Q | ', 'Alternative 2 is empty and is disabled. Q remains active.'],
    ['invalid', 'Q | nope', 'nope is invalid and is disabled. Q remains active.'],
    ['duplicate', 'Q | q', 'q duplicates Q and is disabled. Q remains active.'],
    [
      'duplicate plus conflict',
      'Q | q | shift 7',
      'q duplicates Q and is disabled. Q conflicts with Search and is disabled. shift 7 remains active.',
    ],
    [
      'no remaining alternatives',
      'nope',
      'nope is invalid and is disabled. No alternatives remain active.',
    ],
  ])('formats %s shortcut issues with surviving alternatives', (_name, value, message) => {
    const { tab, plugin } = makeTab();
    plugin.settings.shortcuts.openQuickCapture = value;
    if (_name === 'duplicate plus conflict') plugin.settings.shortcuts.openSearch = 'Q';
    (tab as unknown as { display(): void }).display();
    const body = hotkeysBody(tab);
    const input = shortcutInput(body, 'openQuickCapture');
    const issue = expectDefined(
      body.querySelector<HTMLElement>(`#${input.getAttribute('aria-describedby')}`),
    );

    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(issue.textContent).toContain(message);
  });

  it('coalesces rapid hotkey saves so out-of-order persistence cannot regress the final value', async () => {
    const settings = { current: undefined as CalendarSettings | undefined };
    const persisted: string[] = [];
    const saves: Array<{ value: string; completion: ReturnType<typeof deferred<void>> }> = [];
    const saveSettings = vi.fn(() => {
      const completion = deferred<void>();
      const value = expectDefined(settings.current).shortcuts.openQuickCapture;
      saves.push({ value, completion });
      void completion.promise
        .then(() => persisted.push(value))
        .catch((error: unknown) => {
          throw error;
        });
      return completion.promise;
    });
    const { tab, plugin } = makeTab({}, { saveSettings });
    settings.current = plugin.settings;
    const input = shortcutInput(hotkeysBody(tab), 'openQuickCapture');
    document.body.appendChild(tab.containerEl);
    input.focus();

    for (const value of ['Q', 'W', 'E']) {
      input.value = value;
      input.setSelectionRange(1, 1);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }

    expect(saveSettings).toHaveBeenCalledOnce();
    expect(saves.map((save) => save.value)).toEqual(['Q']);
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(1);

    expectDefined(saves[0]).completion.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(saves.map((save) => save.value)).toEqual(['Q', 'E']);
    expectDefined(saves[1]).completion.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(persisted).toEqual(['Q', 'E']);
    expect(plugin.settings.shortcuts.openQuickCapture).toBe('E');
    tab.containerEl.remove();
  });

  it('contains a failed hotkey save after the tab is hidden', async () => {
    let rejectSave!: (reason: Error) => void;
    const saveSettings = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectSave = reject;
        }),
    );
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('storage failed');
    const { tab } = makeTab({}, { saveSettings });
    const input = shortcutInput(hotkeysBody(tab), 'openQuickCapture');

    input.value = 'W';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    tab.hide();
    rejectSave(failure);
    await Promise.resolve();
    await Promise.resolve();

    expect(error).toHaveBeenCalledExactlyOnceWith(
      '[abyss-tasks] Could not save shortcut settings',
      failure,
    );
  });

  it('retains a failed save and exposes a retry that clears the unsaved state on success', async () => {
    let rejectFirst!: (reason: Error) => void;
    const first = new Promise<void>((_resolve, reject) => {
      rejectFirst = reject;
    });
    const saveSettings = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(() => first)
      .mockResolvedValueOnce(undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('storage failed');
    const { tab } = makeTab({}, { saveSettings });
    const body = hotkeysBody(tab);
    const input = shortcutInput(body, 'openQuickCapture');
    input.value = 'Q | shift 7';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    rejectFirst(failure);
    await Promise.resolve();
    await Promise.resolve();

    const status = expectDefined(body.querySelector<HTMLElement>('.abyss-shortcut-save-status'));
    const retry = expectDefined(
      body.querySelector<HTMLButtonElement>('.abyss-shortcut-save-retry'),
    );
    expect(status.textContent).toContain('not saved');
    expect(retry.hidden).toBe(false);
    expect(input.value).toBe('Q | shift 7');

    retry.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(saveSettings).toHaveBeenCalledTimes(2);
    expect(status.textContent).toBe('');
    expect(retry.hidden).toBe(true);
    expect(error).toHaveBeenCalledExactlyOnceWith(
      '[abyss-tasks] Could not save shortcut settings',
      failure,
    );
  });
});

describe('Tag appearance badges', () => {
  function tagCard() {
    const group = {
      id: 'tasks',
      name: 'Tasks',
      mode: 'prefix' as const,
      prefix: 'task',
      color: '#5487e8',
      tagOverrides: {
        '#task/idea': { displayName: 'Ideas', color: '#ff6600' },
        '#task/other/read': { color: '#ffee33' },
      },
    };
    const { tab, plugin } = makeTab({ tagGroups: [group] }, { tasks: [] });
    openSection(tab, 2);
    const badges = () => [
      ...tab.containerEl.querySelectorAll<HTMLElement>('[data-card-id="tasks"] .multi-select-pill'),
    ];
    return { plugin, badges };
  }

  it('ignores a null override map and keeps the next card usable', async () => {
    const { tab, plugin } = makeTab(
      {
        tagGroups: [
          {
            id: 'legacy',
            name: 'Legacy',
            mode: 'prefix',
            prefix: 'old',
            tagOverrides: null as never,
          },
          {
            id: 'tasks',
            name: 'Tasks',
            mode: 'prefix',
            prefix: 'task',
            tagOverrides: { '#task/idea': { displayName: 'Idea' } },
          },
        ],
      },
      { tasks: [] },
    );
    const body = openSection(tab, 2);
    const legacy = expectDefined(body.querySelector('[data-card-id="legacy"]'));
    expect(legacy.querySelector('.abyss-tag-customizations')).toBeNull();
    expectDefined(
      body.querySelector<HTMLButtonElement>('[data-card-id="tasks"] .multi-select-pill button'),
    ).click();
    await flushMicrotasks();
    expect(plugin.settings.tagGroups[1]?.tagOverrides).toBeUndefined();
  });

  it('clears only the selected entry and removes the empty section after the last reset', async () => {
    const { plugin, badges } = tagCard();
    expect(badges().map((badge) => badge.textContent)).toEqual(['Ideas', 'other/read']);
    const first = expectDefined(badges()[0]);
    expect(first.title).toBe('#task/idea');
    expect(first.querySelector<HTMLElement>('.abyss-group-dot')?.style.background).toBe(
      'rgb(255, 102, 0)',
    );
    const reset = expectDefined(first.querySelector('button'));
    expect(reset.getAttribute('aria-label')).toContain('#task/idea');
    reset.click();
    await flushMicrotasks();
    expect(plugin.settings.tagGroups[0]?.tagOverrides).toEqual({
      '#task/other/read': { color: '#ffee33' },
    });
    expect(badges().map((badge) => badge.title)).toEqual(['#task/other/read']);
    expectDefined(badges()[0]?.querySelector('button')).click();
    await flushMicrotasks();
    expect(plugin.settings.tagGroups[0]?.tagOverrides).toBeUndefined();
    expect(badges()).toEqual([]);
  });

  it('restores the badge and reports one error on a rejected reset', async () => {
    vi.mocked(Notice).mockClear();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { plugin, badges } = tagCard();
    const failure = new Error('disk unavailable');
    plugin.saveSettings.mockRejectedValueOnce(failure);
    expectDefined(badges()[0]?.querySelector('button')).click();
    await flushMicrotasks();
    expect(plugin.settings.tagGroups[0]?.tagOverrides?.['#task/idea']).toEqual({
      displayName: 'Ideas',
      color: '#ff6600',
    });
    expect(badges().map((badge) => badge.title)).toEqual(['#task/idea', '#task/other/read']);
    expect(Notice).toHaveBeenCalledExactlyOnceWith(
      'Could not reset tag appearance. Your changes were rolled back.',
    );
    expect(error).toHaveBeenCalledExactlyOnceWith(
      '[abyss-tasks] Could not reset tag appearance',
      failure,
    );
    error.mockRestore();
  });

  it('shows only active owners and never lets a stale selector reset another card’s override', async () => {
    const { tab, plugin, captured } = makeTab(
      {
        tagGroups: [
          {
            id: 'first',
            name: 'First',
            mode: 'prefix',
            prefix: 'task',
            tagOverrides: {
              '#task/idea': { displayName: 'First alias' },
              '#else/idea': { displayName: 'Dormant' },
            },
          },
          {
            id: 'second',
            name: 'Second',
            mode: 'prefix',
            prefix: 'task',
            tagOverrides: {
              '#task/idea': { displayName: 'Second alias' },
            },
          },
          {
            id: 'manual',
            name: 'Moved',
            mode: 'manual',
            tags: ['#Moved'],
            tagOverrides: {
              '#moved': { displayName: 'Moved alias' },
            },
          },
        ],
      },
      { tasks: [] },
    );
    const body = openSection(tab, 2);
    const aliases = () =>
      [...tab.containerEl.querySelectorAll('[data-card-id] .multi-select-pill')].map(
        (badge) => badge.textContent,
      );
    expect(aliases()).toEqual(['First alias', 'Moved alias']);
    const reset = expectDefined(
      body.querySelector<HTMLButtonElement>('[data-card-id="first"] .multi-select-pill button'),
    );
    editSettingControl(expectDefined(findComp(captured, 'Prefix', 'text')).comp.inputEl, 'another');
    await flushMicrotasks();
    reset.click();
    await flushMicrotasks();
    expect(aliases()).toEqual(['Second alias', 'Moved alias']);
    expect(plugin.settings.tagGroups[1]?.tagOverrides?.['#task/idea']?.displayName).toBe(
      'Second alias',
    );
    expect(plugin.settings.tagGroups[0]?.tagOverrides?.['#task/idea']?.displayName).toBe(
      'First alias',
    );
  });
});

describe('CalendarSettingsTab renderTagGroupSettings', () => {
  it('inbox source dropdown has tag/untagged options', () => {
    const { tab } = makeTab({
      inbox: { mode: 'untagged', tag: '', removeTagOnAssign: true },
    });
    const body = openSection(tab, 1);
    const dd = findDropdown(body, 'Inbox source');
    expect(dd).not.toBeNull();
    const options = Array.from(expectDefined(dd).options).map((o) => o.value);
    expect(options).toContain('tag');
    expect(options).toContain('untagged');
  });

  it('inbox source switch to tag atomically initializes the tag and re-renders dependent rows', async () => {
    const { tab, plugin, captured } = makeTab({
      inbox: { mode: 'untagged', tag: '', removeTagOnAssign: true },
    });
    openSection(tab, 1);
    expect(tab.containerEl.textContent).not.toContain(
      'Remove inbox tag when assigning another tag',
    );

    editSettingControl(
      expectDefined(findComp(captured, 'Inbox source', 'dropdown')).comp.selectEl,
      'tag',
    );
    await flushMicrotasks();

    expect(plugin.saveSettings).toHaveBeenCalledOnce();
    expect(plugin.settings.inbox.mode).toBe('tag');
    expect(plugin.settings.inbox.tag).toBe('#inbox');
    expect(tab.containerEl.textContent).toContain('Inbox tag');
    expect(tab.containerEl.textContent).toContain('Remove inbox tag when assigning another tag');
  });

  it('retains a valid saved Inbox tag and hidden removal preference when enabling both sources', async () => {
    const { tab, plugin, captured } = makeTab({
      inbox: { mode: 'untagged', tag: '#saved/inbox', removeTagOnAssign: false },
    });
    openSection(tab, 1);
    expect(tab.containerEl.textContent).not.toContain(
      'Remove inbox tag when assigning another tag',
    );

    editSettingControl(
      expectDefined(findComp(captured, 'Inbox source', 'dropdown')).comp.selectEl,
      'both',
    );
    await flushMicrotasks();

    expect(plugin.settings.inbox).toEqual({
      mode: 'both',
      tag: '#saved/inbox',
      removeTagOnAssign: false,
    });
    expect(plugin.saveSettings).toHaveBeenCalledOnce();
  });

  it('inbox tag field visible when inboxMode is tag', () => {
    const { tab } = makeTab({
      inbox: { mode: 'tag', tag: '#inbox', removeTagOnAssign: true },
    });
    const body = openSection(tab, 1);
    const input = findInput(body, 'Inbox tag');
    expect(input).not.toBeNull();
    expect(expectDefined(input).value).toBe('#inbox');
  });

  it('inbox tag field hidden when inboxMode is untagged', () => {
    const { tab, plugin } = makeTab({
      inbox: { mode: 'untagged', tag: '#saved', removeTagOnAssign: false },
    });
    const body = openSection(tab, 1);
    const input = findInput(body, 'Inbox tag');
    expect(input).toBeNull();
    expect(findSettingEl(body, 'Remove inbox tag when assigning another tag')).toBeNull();
    expect(plugin.settings.inbox).toEqual({
      mode: 'untagged',
      tag: '#saved',
      removeTagOnAssign: false,
    });
  });

  it('inbox tag change saves (trimmed)', () => {
    const { tab, plugin, captured } = makeTab({
      inbox: { mode: 'tag', tag: '#old', removeTagOnAssign: true },
    });
    openSection(tab, 1);
    editSettingControl(
      expectDefined(findComp(captured, 'Inbox tag', 'text')).comp.inputEl,
      '  #new  ',
    );
    expect(plugin.saveSettings).toHaveBeenCalled();
    expect(plugin.settings.inbox.tag).toBe('#new');
  });

  it('normalizes one inbox tag and retains an invalid multi-tag draft locally', () => {
    const { tab, plugin, captured } = makeTab({
      inbox: { mode: 'tag', tag: '#old', removeTagOnAssign: true },
    });
    const body = openSection(tab, 1);
    const component = expectDefined(findComp(captured, 'Inbox tag', 'text')).comp;
    const input = expectDefined(findInput(body, 'Inbox tag'));

    editSettingControl(component.inputEl, '##work');
    expect(plugin.settings.inbox.tag).toBe('#work');
    expect(input.getAttribute('aria-invalid')).toBeNull();

    editSettingControl(component.inputEl, '#work #home');
    expect(plugin.settings.inbox.tag).toBe('#work');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(body.textContent).toContain('Enter one inbox tag.');
  });

  it('describes automatic Inbox removal for every tag assignment path', () => {
    const { tab } = makeTab({
      inbox: { mode: 'tag', tag: '#inbox', removeTagOnAssign: true },
    });
    const body = openSection(tab, 1);
    const setting = expectDefined(
      findSettingEl(body, 'Remove inbox tag when assigning another tag'),
    );
    expect(setting.textContent).toContain('When another tag is assigned');
  });

  it('explains that Inbox capture skips the general task prefix', () => {
    const { tab } = makeTab({
      taskPrefix: '#task',
      inbox: { mode: 'tag', tag: '#inbox', removeTagOnAssign: true },
    });
    const general = openSection(tab, 0);
    const inbox = openSection(tab, 1);

    expect(expectDefined(findSettingEl(general, 'Task prefix')).textContent).toContain(
      'Tasks added from Inbox skip this prefix.',
    );
    expect(expectDefined(findSettingEl(inbox, 'Inbox source')).textContent).toContain(
      'Tasks added from inbox follow this rule.',
    );
  });

  it('add group button appends new group with timestamp id', () => {
    const { tab, plugin, captured } = makeTab({ tagGroups: [] });
    openSection(tab, 2);
    // Add group button is the only button with empty name (no setName called)
    const addBtn = findComp(captured, '', 'button');
    expect(addBtn).toBeDefined();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-25T10:00:00Z'));
    const addButton = expectDefined(addBtn).comp;
    addButton.buttonEl.click();
    vi.useRealTimers();
    expect(plugin.settings.tagGroups).toHaveLength(1);
    expect(expectDefined(plugin.settings.tagGroups[0]).id).toMatch(/^group-\d+$/);
    expect(plugin.saveSettings).toHaveBeenCalled();
  });

  it('shows automatic groups and restores zero-task archives in the same Tags section', async () => {
    const { tab, plugin, captured } = makeTab(
      {
        archivedTags: ['#gone'],
        archivedTagPrefixes: ['zero'],
        tagGroups: [
          { id: 'configured', name: 'Configured', mode: 'manual', tags: ['#configured'] },
          { id: 'sleeping', name: 'Sleeping', mode: 'manual', tags: ['#sleep'], archived: true },
        ],
      },
      { tasks: [task({ tags: ['#auto', '#work/client'] })] },
    );

    const body = openSection(tab, 2);
    expect(body.textContent).toContain('Configured');
    expect(body.textContent).toContain('auto');
    expect(body.textContent).toContain('work');
    expect(body.textContent).toContain('Sleeping');
    expect(body.textContent).toContain('zero');
    expect(body.textContent).toContain('#gone');

    expectDefined(findComp(captured, 'zero', 'button')).comp.buttonEl.click();
    await flushMicrotasks();
    expect(plugin.settings.archivedTagPrefixes).toEqual([]);
  });

  it('promotes an automatic group under its stable id when appearance changes', () => {
    const id = discoveredTagGroupId('#auto');
    const { tab, plugin, captured } = makeTab(
      { tagGroups: [] },
      { tasks: [task({ tags: ['#auto'] })], expandedTagGroupIds: [id] },
    );
    openSection(tab, 2);

    editSettingControl(
      expectDefined(findComp(captured, 'Group name', 'text')).comp.inputEl,
      'Automatic renamed',
    );

    expect(plugin.settings.tagGroups).toEqual([
      expect.objectContaining({ id, name: 'Automatic renamed', tags: ['#auto'] }),
    ]);
  });

  it('archives and restores a promoted group through its stale discovered settings card', async () => {
    const id = discoveredPrefixGroupId('work');
    const { tab, plugin, captured } = makeTab(
      { tagGroups: [] },
      { tasks: [task({ tags: ['#work/client'] })], expandedTagGroupIds: [id] },
    );
    openSection(tab, 2);

    editSettingControl(
      expectDefined(findComp(captured, 'Group name', 'text')).comp.inputEl,
      'Focused work',
    );
    await flushMicrotasks();
    const restore = patchSetting(captured);
    capturedButton(captured, 'Archive', 'Tags').click();
    await flushMicrotasks();
    restore();

    expect(plugin.settings.tagGroups).toEqual([
      expect.objectContaining({ id, name: 'Focused work', archived: true }),
    ]);
    expect(plugin.settings.archivedTagPrefixes).toEqual([]);
    capturedButton(captured, 'Unarchive', 'Tags').click();
    await flushMicrotasks();

    expect(plugin.settings.tagGroups).toEqual([
      expect.objectContaining({ id, name: 'Focused work', archived: false }),
    ]);
    expect(tab.containerEl.textContent).toContain('Focused work');
  });

  it('reports a failed automatic-group promotion once and renders the rolled-back state', async () => {
    vi.mocked(Notice).mockClear();
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('disk unavailable');
    const id = discoveredTagGroupId('#auto');
    const { tab, plugin, captured } = makeTab(
      { tagGroups: [] },
      {
        tasks: [task({ tags: ['#auto'] })],
        expandedTagGroupIds: [id],
        saveSettings: vi.fn().mockRejectedValue(failure),
      },
    );
    openSection(tab, 2);

    editSettingControl(
      expectDefined(findComp(captured, 'Group name', 'text')).comp.inputEl,
      'Unsaved name',
    );
    await flushMicrotasks();

    expect(plugin.settings.tagGroups).toEqual([]);
    expect(Notice).toHaveBeenCalledOnce();
    expect(vi.mocked(Notice).mock.calls[0]?.[0]).toContain('rolled back');
    expect(errorLog).toHaveBeenCalledExactlyOnceWith(
      '[abyss-tasks] Could not update tag group',
      failure,
    );
  });
});

describe('CalendarSettingsTab renderTagGroupCard', () => {
  const baseGroup = { id: 'g1', name: 'Work', mode: 'prefix' as const, prefix: 'work' };

  it('group name input saves on change', () => {
    const { tab, plugin, captured } = makeTab({ tagGroups: [{ ...baseGroup }] });
    openSection(tab, 2);
    editSettingControl(
      expectDefined(findComp(captured, 'Group name', 'text')).comp.inputEl,
      'Personal',
    );
    expect(plugin.saveSettings).toHaveBeenCalled();
    expect(expectDefined(plugin.settings.tagGroups[0]).name).toBe('Personal');
  });

  it('mode dropdown has prefix/manual options', () => {
    const { tab } = makeTab({ tagGroups: [{ ...baseGroup }] });
    const body = openSection(tab, 2);
    const dd = findDropdown(body, 'Mode');
    expect(dd).not.toBeNull();
    const options = Array.from(expectDefined(dd).options).map((o) => o.value);
    expect(options).toEqual(['prefix', 'manual']);
  });

  it('prefix mode shows Prefix input', () => {
    const { tab } = makeTab({ tagGroups: [{ ...baseGroup, mode: 'prefix', prefix: 'work' }] });
    const body = openSection(tab, 2);
    expect(findInput(body, 'Prefix')).not.toBeNull();
    expect(findInput(body, 'Tags')).toBeNull();
  });

  it('manual mode shows Tags input', () => {
    const { tab } = makeTab({ tagGroups: [{ ...baseGroup, mode: 'manual', tags: ['#a', '#b'] }] });
    const body = openSection(tab, 2);
    expect(findInput(body, 'Tags')).not.toBeNull();
    expect(findInput(body, 'Prefix')).toBeNull();
  });

  it('prefix input normalizes one tag before saving', () => {
    const { tab, plugin, captured } = makeTab({ tagGroups: [{ ...baseGroup, prefix: '' }] });
    openSection(tab, 2);
    editSettingControl(
      expectDefined(findComp(captured, 'Prefix', 'text')).comp.inputEl,
      '  ##work  ',
    );
    expect(plugin.saveSettings).toHaveBeenCalled();
    expect(expectDefined(plugin.settings.tagGroups[0]).prefix).toBe('work');
  });

  it('tags CSV input normalizes and deduplicates every comma-separated segment', () => {
    const { tab, plugin, captured } = makeTab({
      tagGroups: [{ ...baseGroup, mode: 'manual', tags: [] }],
    });
    openSection(tab, 2);
    editSettingControl(
      expectDefined(findComp(captured, 'Tags', 'text')).comp.inputEl,
      'a, ##b, #a #c, c',
    );
    expect(plugin.saveSettings).toHaveBeenCalled();
    expect(expectDefined(plugin.settings.tagGroups[0]).tags).toEqual(['#a', '#b', '#c']);
  });

  it('tags CSV input filters out empty values', () => {
    const { tab, plugin, captured } = makeTab({
      tagGroups: [{ ...baseGroup, mode: 'manual', tags: [] }],
    });
    openSection(tab, 2);
    editSettingControl(expectDefined(findComp(captured, 'Tags', 'text')).comp.inputEl, 'a,, ,b');
    expect(expectDefined(plugin.settings.tagGroups[0]).tags).toEqual(['#a', '#b']);
  });

  it.each([
    { field: 'Tags', value: '#work #bad!', message: 'Enter comma-separated task tags.' },
    { field: 'Prefix', value: '#work #home', message: 'Enter one tag prefix.' },
  ])('keeps an invalid $field draft local without saving', ({ field, value, message }) => {
    const group =
      field === 'Tags'
        ? { ...baseGroup, mode: 'manual' as const, tags: ['#old'] }
        : { ...baseGroup, mode: 'prefix' as const, prefix: 'old' };
    const { tab, plugin, captured } = makeTab({ tagGroups: [group] });
    const body = openSection(tab, 2);
    const input = expectDefined(findInput(body, field));
    vi.mocked(plugin.saveSettings).mockClear();

    editSettingControl(expectDefined(findComp(captured, field, 'text')).comp.inputEl, value);

    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(body.textContent).toContain(message);
    expect(plugin.saveSettings).not.toHaveBeenCalled();
    expect(plugin.settings.tagGroups[0]).toEqual(group);
  });

  it('color picker saves on change', () => {
    const { tab, plugin, captured } = makeTab({ tagGroups: [{ ...baseGroup, color: '#ff0000' }] });
    const body = openSection(tab, 2);
    const colorInput = findColorInput(body, 'Color');
    expect(colorInput).not.toBeNull();
    expectDefined(findComp(captured, 'Color', 'color')).comp.setValue('#00ff00');
    expect(plugin.saveSettings).toHaveBeenCalled();
    expect(expectDefined(plugin.settings.tagGroups[0]).color).toBe('#00ff00');
  });

  it('delete button splices group and saves', () => {
    const { tab, plugin, captured } = makeTab({
      tagGroups: [{ ...baseGroup }, { ...baseGroup, id: 'g2', name: 'Other' }],
    });
    const body = openSection(tab, 2);
    const cards = body.querySelectorAll('.abyss-settings-card');
    expect(cards).toHaveLength(2);
    // Each card has its own "Delete group" warning button.
    const delBtns = captured.flatMap((c) =>
      c.type === 'button' && c.comp.buttonEl.textContent === 'Delete group'
        ? [c.comp.buttonEl]
        : [],
    );
    expect(delBtns).toHaveLength(2);
    expectDefined(delBtns[0]).click();
    expect(plugin.saveSettings).toHaveBeenCalled();
    expect(plugin.settings.tagGroups).toHaveLength(1);
    expect(expectDefined(plugin.settings.tagGroups[0]).id).toBe('g2');
  });
});

describe('shared calendar preference', () => {
  it('offers one shared first day setting and saves its value', () => {
    const { tab, plugin, captured } = makeTab();
    const body = openSection(tab, 0);
    const names = Array.from(tab.containerEl.querySelectorAll('div'))
      .filter((el) => el.children.length === 0)
      .map((el) => el.textContent);
    expect(names.filter((name) => name === 'First day of week')).toHaveLength(1);
    expect(findDropdown(body, 'First day of week')?.value).toBe('1');
    editSettingControl(
      expectDefined(findComp(captured, 'First day of week', 'dropdown')).comp.selectEl,
      '6',
    );
    expect(plugin.settings.firstDayOfWeek).toBe(6);
    expect(plugin.saveSettings).toHaveBeenCalled();
  });
  it('omits obsolete controls and platform sections', () => {
    const { tab } = makeTab();
    const names = Array.from(tab.containerEl.querySelectorAll('div'))
      .filter((el) => el.children.length === 0)
      .map((el) => el.textContent);
    for (const name of [
      'Default view',
      'Daily note folder',
      'Daily note format',
      'Global task filter',
      'Upcoming days',
    ])
      expect(names).not.toContain(name);
    const sections = tab.containerEl.querySelectorAll('.abyss-settings-section-header');
    expect(
      Array.from(sections)
        .map((el) => el.textContent)
        .join(' '),
    ).not.toMatch(/Desktop|Mobile/);
  });
});

describe('sourceNoteDisplay setting', () => {
  it('renders a source-note-display dropdown in the General section', () => {
    const { tab } = makeTab();
    // Open the General section (index 0) to make its body visible
    const headers = Array.from(
      tab.containerEl.querySelectorAll<HTMLElement>('.abyss-settings-section-header'),
    );
    expectDefined(headers[0]).click();
    const selects = tab.containerEl.querySelectorAll<HTMLSelectElement>('select');
    const values = Array.from(selects).map((s) => s.value);
    expect(values).toContain('non-default');
  });

  it('dropdown has three options: never, always, non-default', () => {
    const { tab } = makeTab();
    const headers = Array.from(
      tab.containerEl.querySelectorAll<HTMLElement>('.abyss-settings-section-header'),
    );
    expectDefined(headers[0]).click();
    const selects = Array.from(tab.containerEl.querySelectorAll<HTMLSelectElement>('select'));
    const sourceSelect = selects.find((s) =>
      Array.from(s.options).some((o) => o.value === 'non-default'),
    );
    expect(sourceSelect).not.toBeUndefined();
    const optionValues = Array.from(expectDefined(sourceSelect).options).map((o) => o.value);
    expect(optionValues).toContain('never');
    expect(optionValues).toContain('always');
    expect(optionValues).toContain('non-default');
  });

  it('dropdown reflects current settings value', () => {
    const { tab, plugin } = makeTab();
    plugin.settings.sourceNoteDisplay = 'always';
    (tab as unknown as { display(): void }).display();
    const headers = Array.from(
      tab.containerEl.querySelectorAll<HTMLElement>('.abyss-settings-section-header'),
    );
    expectDefined(headers[0]).click();
    const selects = Array.from(tab.containerEl.querySelectorAll<HTMLSelectElement>('select'));
    const sourceSelect = selects.find((s) =>
      Array.from(s.options).some((o) => o.value === 'non-default'),
    );
    expect(sourceSelect?.value).toBe('always');
  });
});

describe('CalendarSettingsTab collapsible cards + default status', () => {
  it('rejects a tag-group card payload dropped on the project-status list', () => {
    const tagGroups = [{ id: 'group-work', name: 'Work', mode: 'prefix' as const, prefix: 'work' }];
    const { tab, plugin } = makeTab({ tagGroups });
    const tagBody = openSection(tab, 2);
    const projectBody = openSection(tab, 3);
    const beforeStatuses = plugin.settings.projects.statuses.map(({ id }) => id);

    dragCard(
      cardNamed(tagBody, 'Work'),
      projectStatusRowNamed(projectBody, expectDefined(plugin.settings.projects.statuses[1]).name),
    );

    expect(plugin.settings.projects.statuses.map(({ id }) => id)).toEqual(beforeStatuses);
    expect(plugin.settings.tagGroups.map(({ id }) => id)).toEqual(['group-work']);
    expect(plugin.saveSettings).not.toHaveBeenCalled();
  });

  it('keeps the focused draft and current identities through repeated project-status drops', () => {
    const { tab, plugin } = makeTab();
    const body = openSection(tab, 3);
    const scroller = attachSettingsScroller(tab, 513);
    const [first, second, third] = plugin.settings.projects.statuses;
    const firstStatus = expectDefined(first);
    const secondStatus = expectDefined(second);
    const thirdStatus = expectDefined(third);
    const firstRow = projectStatusRowNamed(body, firstStatus.name);
    const secondRow = projectStatusRowNamed(body, secondStatus.name);
    const thirdRow = projectStatusRowNamed(body, thirdStatus.name);
    const draft = expectDefined(
      firstRow.querySelector<HTMLInputElement>('.abyss-project-value-raw'),
    );
    draft.focus();
    draft.value = 'unfinished status draft';
    draft.setSelectionRange(10, 10);

    dragProjectValueRow(secondRow, firstRow);
    dragProjectValueRow(secondRow, thirdRow);
    dragProjectValueRow(thirdRow, secondRow);

    expect(plugin.settings.projects.statuses.slice(0, 3).map(({ id }) => id)).toEqual([
      firstStatus.id,
      secondStatus.id,
      thirdStatus.id,
    ]);
    expect(projectStatusOrder(tab)).toEqual(plugin.settings.projects.statuses.map(({ id }) => id));
    expect(scroller.scrollTop).toBe(513);
    expect(activeDocument.activeElement).toBe(draft);
    expect(draft.isConnected).toBe(true);
    expect(draft.value).toBe('unfinished status draft');
    expect(draft.selectionStart).toBe(10);
    expect(plugin.renameProjectStatus).not.toHaveBeenCalled();
  });

  it('restores a focused moved-preset draft by stable runtime identity after refresh', () => {
    const projects = structuredClone(DEFAULT_SETTINGS.projects);
    projects.table.columns.push({ id: 'property:Priority', visible: true });
    projects.propertyDefinitions['property:Priority'] = {
      type: 'text',
      presets: [{ value: 'A' }, { value: 'B' }, { value: 'C' }],
    };
    const projectProperties: ProjectPropertyCatalog = {
      list: () => [{ name: 'Priority', type: 'text' }],
      inspect: () => ({ kind: 'available', property: undefined, assignment: { kind: 'none' } }),
      values: () => [],
      onChange: () => () => {},
    };
    const { tab } = makeTab({ projects }, { projectProperties });
    const body = openSection(tab, 3);
    attachSettingsScroller(tab, 513);
    const rows = Array.from(
      body.querySelectorAll<HTMLElement>(
        '[data-column-id="property:Priority"] .abyss-project-value-row',
      ),
    );
    const moved = expectDefined(rows[2]);
    dragProjectValueRow(moved, expectDefined(rows[0]));
    const movedId = expectDefined(moved.dataset['settingsItemId']);
    const draft = expectDefined(moved.querySelector<HTMLInputElement>('.abyss-project-value-raw'));
    draft.value = 'unfinished preset draft';
    draft.focus();
    draft.setSelectionRange(4, 13, 'backward');

    (tab as unknown as { display(): void }).display();

    const restoredRow = expectDefined(
      Array.from(
        tab.containerEl.querySelectorAll<HTMLElement>(
          '[data-column-id="property:Priority"] .abyss-project-value-row',
        ),
      ).find((row) => row.dataset['settingsItemId'] === movedId),
    );
    const restored = expectDefined(
      restoredRow.querySelector<HTMLInputElement>('.abyss-project-value-raw'),
    );
    expect(restored.value).toBe('unfinished preset draft');
    expect(activeDocument.activeElement).toBe(restored);
    expect(restored.selectionStart).toBe(4);
    expect(restored.selectionEnd).toBe(13);
    expect(restored.selectionDirection).toBe('backward');
  });

  it('owns a nested project-status drag without bubbling it into the property card', () => {
    const { tab, plugin } = makeTab();
    const body = openSection(tab, 3);
    const statusProperty = expectDefined(
      body.querySelector<HTMLElement>('[data-card-id="project-property:status"]'),
    );
    const nestedStatus = projectStatusRowNamed(
      body,
      expectDefined(plugin.settings.projects.statuses[0]).name,
    );
    const outerDragStart = vi.fn();
    statusProperty.addEventListener('dragstart', outerDragStart);

    dispatchProjectValueDragStart(nestedStatus);

    expect(outerDragStart).not.toHaveBeenCalled();
    expect(nestedStatus.hasClass('abyss-dragging')).toBe(true);
    expect(statusProperty.hasClass('abyss-dragging')).toBe(false);
  });

  it('preserves focused draft context when display rebuilds an open settings tab', () => {
    const { tab, plugin } = makeTab();
    const body = openSection(tab, 3);
    const scroller = attachSettingsScroller(tab, 513);
    const status = expectDefined(plugin.settings.projects.statuses[0]);
    const before = expectDefined(
      projectStatusRowNamed(body, status.name).querySelector<HTMLInputElement>(
        '.abyss-project-value-raw',
      ),
    );
    before.value = 'display draft';
    before.focus();
    before.setSelectionRange(4, 9, 'backward');

    (tab as unknown as { display(): void }).display();

    const after = expectDefined(
      projectStatusRow(tab.containerEl, status.id).querySelector<HTMLInputElement>(
        '.abyss-project-value-raw',
      ),
    );
    expect(after).not.toBe(before);
    expect(scroller.scrollTop).toBe(513);
    expect(activeDocument.activeElement).toBe(after);
    expect(after.value).toBe('display draft');
    expect(after.selectionStart).toBe(4);
    expect(after.selectionEnd).toBe(9);
    expect(after.selectionDirection).toBe('backward');
  });

  it('updates status labels in place and restores a draft after the display name changes', () => {
    const { tab, plugin } = makeTab();
    const body = openSection(tab, 3);
    attachSettingsScroller(tab, 513);
    const status = expectDefined(plugin.settings.projects.statuses[0]);
    const row = projectStatusRowNamed(body, status.name);
    const displayName = expectDefined(
      row.querySelector<HTMLInputElement>('.abyss-project-value-alias'),
    );
    const grip = expectDefined(row.querySelector<HTMLElement>('.abyss-project-value-grip'));
    const value = expectDefined(row.querySelector<HTMLInputElement>('.abyss-project-value-raw'));
    const color = expectDefined(row.querySelector<HTMLInputElement>('.abyss-project-value-color'));
    const appearance = expectDefined(
      row.querySelector<HTMLSelectElement>('.abyss-project-value-appearance'),
    );
    const leftPanel = expectDefined(
      row.querySelector<HTMLInputElement>('.abyss-project-value-left-panel'),
    );
    const leftPanelLabel = expectDefined(leftPanel.closest<HTMLLabelElement>('label'));
    const remove = expectDefined(
      row.querySelector<HTMLButtonElement>('.abyss-project-value-remove'),
    );
    displayName.value = 'Current work';
    displayName.dispatchEvent(new Event('change', { bubbles: true }));

    expect(grip.getAttribute('aria-label')).toBe('Reorder Current work');
    expect(grip.title).toBe('Reorder Current work');
    expect(value.getAttribute('aria-label')).toBe('Value for Current work');
    expect(displayName.getAttribute('aria-label')).toBe('Display name for Current work');
    expect(color.getAttribute('aria-label')).toBe('Color for Current work');
    expect(appearance.getAttribute('aria-label')).toBe('Appearance for Current work');
    expect(leftPanel.getAttribute('aria-label')).toBe('Show Current work on left panel');
    expect(leftPanelLabel.title).toBe('Show Current work on left panel');
    expect(remove.getAttribute('aria-label')).toBe('Remove Current work');
    expect(remove.title).toBe('Remove Current work');
    expect(value.dataset['settingsFocusKey']).toBe('value');
    value.value = 'unfinished status draft';
    value.focus();
    value.setSelectionRange(5, 11);

    (tab as unknown as { display(): void }).display();

    const restored = expectDefined(
      projectStatusRow(tab.containerEl, status.id).querySelector<HTMLInputElement>(
        '.abyss-project-value-raw',
      ),
    );
    expect(restored.getAttribute('aria-label')).toBe('Value for Current work');
    expect(restored.value).toBe('unfinished status draft');
    expect(activeDocument.activeElement).toBe(restored);
    expect(restored.selectionStart).toBe(5);
    expect(restored.selectionEnd).toBe(11);
  });

  it('omits project-column width inputs while retaining saved widths', () => {
    const { tab, plugin } = makeTab();
    expectDefined(
      plugin.settings.projects.table.columns.find(({ id }) => id === 'progress'),
    ).width = 260;
    openSection(tab, 3);

    (tab as unknown as { display(): void }).display();

    expect(tab.containerEl.querySelector('.abyss-project-column-width')).toBeNull();
    expect(plugin.settings.projects.table.columns.find(({ id }) => id === 'progress')?.width).toBe(
      260,
    );
  });

  it('expands one card without replacing an unrelated focused settings control', () => {
    const { tab } = makeTab({}, { expand: false });
    const general = openSection(tab, 0);
    const projects = openSection(tab, 3);
    attachSettingsScroller(tab, 513);
    const taskPrefix = expectDefined(findInput(general, 'Task prefix'));
    taskPrefix.value = '#unfinished';
    taskPrefix.focus();
    taskPrefix.setSelectionRange(5, 5);
    expect(activeDocument.activeElement).toBe(taskPrefix);

    expectDefined(projects.querySelector<HTMLElement>('.abyss-settings-card-header')).click();

    expect(activeDocument.activeElement).toBe(taskPrefix);
    expect(taskPrefix.isConnected).toBe(true);
    expect(taskPrefix.value).toBe('#unfinished');
    expect(taskPrefix.selectionStart).toBe(5);
    expect(projects.querySelector('.abyss-settings-card.is-open')).not.toBeNull();
  });

  it('ignores unchanged catalog events and preserves draft context for a changed catalog', () => {
    let properties = [{ name: 'status', type: 'text' as const }];
    let publish: () => void = () => {};
    const projectProperties: ProjectPropertyCatalog = {
      list: () => properties,
      inspect: () => ({ kind: 'available', property: undefined, assignment: { kind: 'none' } }),
      values: () => [],
      onChange: (callback) => {
        publish = callback;
        return () => {};
      },
    };
    const { tab, plugin } = makeTab({}, { projectProperties });
    const body = openSection(tab, 3);
    const scroller = attachSettingsScroller(tab, 513);
    const status = expectDefined(plugin.settings.projects.statuses[0]);
    const input = expectDefined(
      projectStatusRowNamed(body, status.name).querySelector<HTMLInputElement>(
        '.abyss-project-value-raw',
      ),
    );
    input.value = 'catalog draft';
    input.focus();
    input.setSelectionRange(7, 7);

    publish();
    expect(activeDocument.activeElement).toBe(input);
    expect(input.isConnected).toBe(true);

    properties = [...properties, { name: 'Phase', type: 'text' }];
    publish();

    const replacement = expectDefined(
      projectStatusRow(tab.containerEl, status.id).querySelector<HTMLInputElement>(
        '.abyss-project-value-raw',
      ),
    );
    const statusSource = expectDefined(findInput(tab.containerEl, 'Status property'));
    expect(statusSource.value).toBe('status');
    expect(scroller.scrollTop).toBe(513);
    expect(activeDocument.activeElement).toBe(replacement);
    expect(replacement.value).toBe('catalog draft');
    expect(replacement.selectionStart).toBe(7);
  });

  it('keeps the reordered draft and offers a current-state retry after save failure', async () => {
    vi.mocked(Notice).mockClear();
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('disk unavailable');
    const saveSettings = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(undefined);
    const { tab, plugin } = makeTab({}, { saveSettings });
    const body = openSection(tab, 3);
    const before = plugin.settings.projects.statuses.map(({ id }) => id);
    const first = projectStatusRowNamed(
      body,
      expectDefined(plugin.settings.projects.statuses[0]).name,
    );
    const second = projectStatusRowNamed(
      body,
      expectDefined(plugin.settings.projects.statuses[1]).name,
    );

    dragProjectValueRow(second, first);
    await Promise.resolve();
    await Promise.resolve();

    expect(plugin.settings.projects.statuses.map(({ id }) => id)).toEqual([
      expectDefined(before[1]),
      expectDefined(before[0]),
      ...before.slice(2),
    ]);
    expect(projectStatusOrder(tab)).toEqual(plugin.settings.projects.statuses.map(({ id }) => id));
    expect(Notice).toHaveBeenCalledOnce();
    const noticeContent = (vi.mocked(Notice).mock.results[0]?.value as ConnectedNoticeFixture)
      .messageEl;
    expect(vi.mocked(Notice).mock.calls[0]?.[0]).toBeInstanceOf(DocumentFragment);
    expect(noticeContent.textContent).toContain(
      'Could not reorder project statuses: disk unavailable. Changes are kept in this session.',
    );
    expectDefined(noticeContent.querySelector('button')).click();
    await Promise.resolve();
    expect(saveSettings).toHaveBeenCalledTimes(2);
    expect(errorLog).toHaveBeenCalledExactlyOnceWith(
      '[abyss-tasks] Could not reorder project statuses',
      { cause: failure },
    );
  });

  it('does not let an older failed reorder overwrite a newer project-status order', async () => {
    let rejectFirst!: (error: Error) => void;
    const firstSave = new Promise<void>((_resolve, reject) => {
      rejectFirst = reject;
    });
    const failure = new Error('older write failed');
    const saveSettings = vi
      .fn()
      .mockImplementationOnce(() => firstSave)
      .mockResolvedValue(undefined);
    const { tab, plugin } = makeTab({}, { saveSettings });
    const body = openSection(tab, 3);
    const [first, second, third] = plugin.settings.projects.statuses;
    const firstStatus = expectDefined(first);
    const secondStatus = expectDefined(second);
    const thirdStatus = expectDefined(third);
    const secondRow = projectStatusRowNamed(body, secondStatus.name);

    dragProjectValueRow(secondRow, projectStatusRowNamed(body, firstStatus.name));
    dragProjectValueRow(secondRow, projectStatusRowNamed(body, thirdStatus.name));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    rejectFirst(failure);
    await Promise.resolve();
    await Promise.resolve();

    expect(plugin.settings.projects.statuses.slice(0, 3).map(({ id }) => id)).toEqual([
      firstStatus.id,
      thirdStatus.id,
      secondStatus.id,
    ]);
    expect(projectStatusOrder(tab)).toEqual(plugin.settings.projects.statuses.map(({ id }) => id));
    expect(log).toHaveBeenCalledExactlyOnceWith(
      '[abyss-tasks] Could not reorder project statuses',
      { cause: failure },
    );
  });

  it('renders a tag-group addition immediately and rolls back the latest failed save', async () => {
    vi.mocked(Notice).mockClear();
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('disk unavailable');
    const { tab, plugin, captured } = makeTab(
      { tagGroups: [] },
      { tasks: [], saveSettings: vi.fn().mockRejectedValue(failure) },
    );
    openSection(tab, 2);
    attachSettingsScroller(tab, 513);

    capturedButton(captured, '+ add group', 'Tags').click();

    expect(plugin.settings.tagGroups).toHaveLength(1);
    expect(cardNamed(tab.containerEl, 'New group').isConnected).toBe(true);
    await flushMicrotasks();
    expect(plugin.settings.tagGroups).toEqual([]);
    expect(tab.containerEl.textContent).not.toContain('New group');
    expect(vi.mocked(Notice).mock.calls[0]?.[0]).toContain('rolled back');
    expect(errorLog).toHaveBeenCalledExactlyOnceWith(
      '[abyss-tasks] Could not add tag group',
      failure,
    );
  });

  it('renders a tag-group deletion immediately and rolls back the latest failed save', async () => {
    vi.mocked(Notice).mockClear();
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('disk unavailable');
    const { tab, plugin, captured } = makeTab(
      { tagGroups: [{ id: 'g1', name: 'Work', mode: 'prefix', prefix: 'work' }] },
      { tasks: [], saveSettings: vi.fn().mockRejectedValue(failure) },
    );
    openSection(tab, 2);
    attachSettingsScroller(tab, 513);

    capturedButton(captured, 'Delete group', 'Tags').click();

    expect(plugin.settings.tagGroups).toHaveLength(0);
    expect(tab.containerEl.textContent).not.toContain('Work');
    await flushMicrotasks();
    expect(plugin.settings.tagGroups).toEqual([
      { id: 'g1', name: 'Work', mode: 'prefix', prefix: 'work' },
    ]);
    expect(tab.containerEl.textContent).toContain('Work');
    expect(vi.mocked(Notice).mock.calls[0]?.[0]).toContain('rolled back');
    expect(errorLog).toHaveBeenCalledExactlyOnceWith(
      '[abyss-tasks] Could not delete tag group',
      failure,
    );
  });

  it.each(['static', 'view'] as const)(
    'retries project status deletion after a %s failure without restoring removed references',
    async (phase) => {
      vi.mocked(Notice).mockClear();
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { tab, plugin } = makeTab();
      const removed = expectDefined(plugin.settings.projects.statuses[0]);
      plugin.settings.projects.table.hiddenStatuses = [`id:${removed.id}`];
      const failed = phase === 'static' ? plugin.saveSettings : plugin.saveViewState;
      vi.mocked(failed).mockRejectedValueOnce(new Error('disk full')).mockResolvedValue(undefined);
      const body = openSection(tab, 3);
      expectDefined(
        projectStatusRowNamed(body, removed.name).querySelector<HTMLButtonElement>(
          '.abyss-project-value-remove',
        ),
      ).click();
      await vi.waitFor(() => {
        expect(Notice).toHaveBeenCalledOnce();
      });
      expect(plugin.settings.projects.table.hiddenStatuses).toEqual([]);
      if (phase === 'static') {
        expect(plugin.saveViewState).not.toHaveBeenCalled();
        expect(plugin.refreshProjectSettings).toHaveBeenCalled();
      }
      const content = (vi.mocked(Notice).mock.results[0]?.value as ConnectedNoticeFixture)
        .messageEl;
      expectDefined(content.querySelector('button')).click();
      await vi.waitFor(() => {
        expect(plugin.saveViewState).toHaveBeenCalledTimes(phase === 'static' ? 1 : 2);
      });
      expect(plugin.settings.projects.statuses.some(({ id }) => id === removed.id)).toBe(false);
      expect(plugin.settings.projects.table.hiddenStatuses).toEqual([]);
      tab.hide();
    },
  );

  it('renders project-status add and delete drafts before persistence settles', async () => {
    const pending = deferred<void>();
    const { tab, plugin } = makeTab({}, { saveSettings: vi.fn(() => pending.promise) });
    openSection(tab, 3);
    attachSettingsScroller(tab, 513);

    expectDefined(
      tab.containerEl.querySelector<HTMLButtonElement>('[aria-label="Add project status"]'),
    ).click();
    expect(projectStatusRowNamed(tab.containerEl, 'status 5').isConnected).toBe(true);
    expect(activeDocument.activeElement).toBe(
      projectStatusRowNamed(tab.containerEl, 'status 5').querySelector('.abyss-project-value-raw'),
    );

    const deleteStatus = expectDefined(plugin.settings.projects.statuses[0]);
    expectDefined(
      projectStatusRowNamed(tab.containerEl, deleteStatus.name).querySelector<HTMLButtonElement>(
        '.abyss-project-value-remove',
      ),
    ).click();
    expect(plugin.settings.projects.statuses.some(({ id }) => id === deleteStatus.id)).toBe(false);
    expect(
      projectStatusRows(tab.containerEl).find(
        (row) => row.dataset['settingsItemId'] === deleteStatus.id,
      ),
    ).toBeUndefined();
    pending.resolve();
    await pending.promise;
  });

  it('keeps task-status add and delete drafts coherent when saves fail', async () => {
    vi.mocked(Notice).mockClear();
    const custom = {
      id: 'status-custom',
      symbol: '!',
      name: 'Important',
      type: 'todo' as const,
      icon: 'alert-triangle',
      core: false,
    };
    const failure = new Error('disk unavailable');
    const { tab, plugin, captured } = makeTab(
      { taskStatuses: [...structuredClone(DEFAULT_SETTINGS.taskStatuses), custom] },
      { saveSettings: vi.fn().mockRejectedValue(failure) },
    );
    openSection(tab, 4);
    attachSettingsScroller(tab, 513);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    capturedButton(captured, '+ add status', 'Custom statuses').click();
    expect(cardNamed(tab.containerEl, 'New status').isConnected).toBe(true);
    expect(plugin.rebuildTaskStatusSemantics).toHaveBeenCalled();
    await Promise.resolve();
    await Promise.resolve();

    const deleteButton = capturedButton(captured, 'Delete status', 'Custom statuses');
    deleteButton.click();
    deleteButton.click();
    expect(plugin.settings.taskStatuses.some(({ id }) => id === custom.id)).toBe(false);
    expect(tab.containerEl.querySelector(`[data-card-id="${custom.id}"]`)).toBeNull();
    await Promise.resolve();
    await Promise.resolve();
    expect(Notice).toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(log).toHaveBeenCalledTimes(2);
    });
    expect(log).toHaveBeenNthCalledWith(1, '[abyss-tasks] Could not add task status', {
      cause: failure,
    });
    expect(log).toHaveBeenNthCalledWith(2, '[abyss-tasks] Could not delete task status', {
      cause: failure,
    });
  });

  it('refreshes a mounted project table after description and column view saves', async () => {
    const { tab, plugin, captured } = makeTab();
    const projectsHeader = Array.from(
      tab.containerEl.querySelectorAll<HTMLElement>('.abyss-settings-section-header'),
    ).find((header) => header.textContent.includes('Projects'));
    expectDefined(projectsHeader).click();
    const description = expectDefined(findComp(captured, 'Show description', 'toggle'));

    description.comp.onClick();
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    expect(plugin.saveViewState).toHaveBeenCalledOnce();
    expect(plugin.refreshProjectTableSettings).toHaveBeenCalledOnce();

    const column = expectDefined(
      Array.from(
        tab.containerEl.querySelectorAll<HTMLInputElement>('.abyss-project-column-visible'),
      ).find((input) => !input.disabled),
    );
    column.checked = !column.checked;
    column.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    expect(plugin.saveViewState).toHaveBeenCalledTimes(2);
    expect(plugin.refreshProjectTableSettings).toHaveBeenCalledTimes(2);
  });

  it('refreshes a mounted project table after a failed description save', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('disk unavailable');
    const { tab, plugin, captured } = makeTab(
      {},
      { saveViewState: vi.fn<() => Promise<void>>().mockRejectedValue(failure) },
    );
    const projectsHeader = Array.from(
      tab.containerEl.querySelectorAll<HTMLElement>('.abyss-settings-section-header'),
    ).find((header) => header.textContent.includes('Projects'));
    expectDefined(projectsHeader).click();

    expectDefined(findComp(captured, 'Show description', 'toggle')).comp.onClick();
    await flushMicrotasks();

    expect(plugin.saveViewState).toHaveBeenCalledOnce();
    expect(plugin.refreshProjectTableSettings).toHaveBeenCalledOnce();
    expect(Notice).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledExactlyOnceWith(
      '[abyss-tasks] Could not save project table settings',
      { cause: failure },
    );
  });

  it('refreshes open panels once after a failed project property removal', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('disk unavailable');
    const projects = buildDefaultProjectsSettings();
    addProjectPropertyColumn(projects, [], 'Novel');
    const { tab, plugin } = makeTab(
      { projects },
      { saveSettings: vi.fn<() => Promise<void>>().mockRejectedValue(failure) },
    );
    const projectsHeader = Array.from(
      tab.containerEl.querySelectorAll<HTMLElement>('.abyss-settings-section-header'),
    ).find((header) => header.textContent.includes('Projects'));
    expectDefined(projectsHeader).click();

    expectDefined(
      tab.containerEl.querySelector<HTMLButtonElement>('[aria-label="Remove Novel property"]'),
    ).click();
    await flushMicrotasks();

    expect(plugin.saveSettings).toHaveBeenCalledOnce();
    expect(plugin.saveViewState).not.toHaveBeenCalled();
    expect(plugin.refreshProjectSettings).toHaveBeenCalledOnce();
    expect(plugin.refreshProjectTableSettings).not.toHaveBeenCalled();
    expect(Notice).toHaveBeenCalledOnce();
    expect(
      tab.containerEl.querySelector('[data-card-id="project-property:property:Novel"]'),
    ).toBeNull();
    expect(log).toHaveBeenCalledExactlyOnceWith('[abyss-tasks] Could not remove project property', {
      cause: failure,
    });
  });

  it('leaves the open panel refresh to a successful project property save', async () => {
    const projects = buildDefaultProjectsSettings();
    addProjectPropertyColumn(projects, [], 'Novel');
    const { tab, plugin } = makeTab({ projects });
    const projectsHeader = Array.from(
      tab.containerEl.querySelectorAll<HTMLElement>('.abyss-settings-section-header'),
    ).find((header) => header.textContent.includes('Projects'));
    expectDefined(projectsHeader).click();

    expectDefined(
      tab.containerEl.querySelector<HTMLButtonElement>('[aria-label="Remove Novel property"]'),
    ).click();
    await flushMicrotasks();

    expect(plugin.saveSettings).toHaveBeenCalledOnce();
    expect(plugin.saveViewState).toHaveBeenCalledOnce();
    expect(plugin.refreshProjectSettings).not.toHaveBeenCalled();
    expect(plugin.refreshProjectTableSettings).toHaveBeenCalledOnce();
    expect(Notice).not.toHaveBeenCalled();
  });

  it('keeps the project toolbar contained at constrained panel widths', () => {
    expect(css).toContain('--abyss-center-toolbar-height: var(--size-4-12)');
    expect(css).toMatch(
      /\.abyss-center-header,\s*\.abyss-cal-nav\s*\{[^}]*min-height: var\(--abyss-center-toolbar-height\)/u,
    );
    expect(css).toMatch(
      /@container abyss-panel-layout \(max-width: 45rem\)[\s\S]*?\.abyss-projects-toolbar\s*\{(?=[^}]*display: grid)(?=[^}]*grid-template-columns: minmax\(0, 1fr\))/u,
    );
    expect(css).toMatch(
      /@container abyss-panel-layout \(max-width: 45rem\)[\s\S]*?\.abyss-project-status-filters\s*\{(?=[^}]*grid-row: 2)(?=[^}]*max-width: none)/u,
    );
    const calendarNav = cssDeclarationsFor(css, '.abyss-cal-nav');
    expect(calendarNav).toContain('flex-wrap: wrap');
    expect(calendarNav).not.toMatch(/overflow(?:-x|-y)?:\s*(?:hidden|clip)/u);
    expect(cssDeclarationsFor(css, '.abyss-cal-nav-left')).toContain('min-inline-size: 0');
    expect(css).toContain('min(var(--abyss-shell-top-inset), 5px)');
  });

  it('isolates compact table descriptions from dashboard spacing', () => {
    const declarations = declarationsFor('.abyss-projects-table .abyss-project-description');
    expect(declarations).toContain('margin: 0');
    expect(declarations).toContain('white-space: nowrap');
    expect(declarationsFor('.abyss-projects-table .abyss-project-description.is-empty')).toBe('');
  });

  it('lets the sorted drop marker override the group perimeter', () => {
    const allowedEnd = '.abyss-project-table-row.is-drop-target.is-drop-end > td';
    const refusedEnd = '.abyss-project-table-row.is-drop-disabled.is-drop-end > td';
    for (const runEnd of [allowedEnd, refusedEnd]) {
      expect(cssDeclarationsFor(css, runEnd).trim()).toBe(
        'box-shadow: inset 0 -1px var(--abyss-project-drop-color, var(--interactive-accent));',
      );
    }
    expect(
      declarationsFor('.abyss-project-table-row.is-drop-target.is-drop-before > td'),
    ).toContain('inset 0 2px');
    expect(declarationsFor('.abyss-project-table-row.is-drop-target.is-drop-after > td')).toContain(
      'inset 0 -2px',
    );
    // The markers have the run end's specificity, so they come after it.
    expect(css.indexOf(refusedEnd)).toBeLessThan(
      css.indexOf('.abyss-project-table-row.is-drop-target.is-drop-before > td'),
    );
  });

  it('preserves the real settings scroller and focuses a newly added project status', async () => {
    const { tab } = makeTab();
    openSection(tab, 3);
    const scroller = attachSettingsScroller(tab, 720.5);
    const add = expectDefined(
      tab.containerEl.querySelector<HTMLButtonElement>('[aria-label="Add project status"]'),
    );

    add.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(scroller.scrollTop).toBe(720.5);
    expect(activeDocument.activeElement).toBe(
      projectStatusRowNamed(tab.containerEl, 'status 5').querySelector('.abyss-project-value-raw'),
    );
  });

  it('preserves the real settings scroller and focuses the newly added property card', async () => {
    const projectProperties: ProjectPropertyCatalog = {
      list: () => [{ name: 'Budget', type: 'number' }],
      inspect: () => ({ kind: 'available', property: undefined, assignment: { kind: 'none' } }),
      values: () => [],
      onChange: () => () => {},
    };
    const { tab } = makeTab({}, { projectProperties });
    openSection(tab, 3);
    const scroller = attachSettingsScroller(tab, 1855);
    const input = expectDefined(
      tab.containerEl.querySelector<HTMLInputElement>('.abyss-project-column-add-input'),
    );
    input.value = 'Budget';
    expectDefined(
      tab.containerEl.querySelector<HTMLButtonElement>('.abyss-project-column-add'),
    ).click();
    await flushMicrotasks();

    expect(scroller.scrollTop).toBe(1855);
    expect(activeDocument.activeElement).toBe(
      tab.containerEl.querySelector(
        '[data-card-id="project-property:property:Budget"] .abyss-project-property-toggle',
      ),
    );
  });

  it('renders project statuses as always-visible shared compact rows', () => {
    const { tab } = makeTab({}, { expand: false });
    const body = openSection(tab, 3); // Projects
    const statusProperty = expectDefined(
      body.querySelector<HTMLElement>('[data-card-id="project-property:status"]'),
    );
    expectDefined(statusProperty.querySelector<HTMLElement>('.abyss-settings-card-header')).click();
    const rows = projectStatusRows(statusProperty);
    expect(rows).toHaveLength(DEFAULT_SETTINGS.projects.statuses.length);
    expect(expectDefined(rows[0]).querySelector('.abyss-project-value-raw')).not.toBeNull();
    expect(expectDefined(rows[0]).querySelector('.abyss-project-value-alias')).not.toBeNull();
    expect(expectDefined(rows[0]).querySelector('.abyss-project-value-color')).not.toBeNull();
    expect(expectDefined(rows[0]).querySelector('.abyss-project-value-appearance')).not.toBeNull();
    expect(expectDefined(rows[0]).querySelector('.abyss-project-value-left-panel')).not.toBeNull();
    expect(expectDefined(rows[0]).querySelector('.abyss-project-value-remove')).not.toBeNull();
    expect(
      statusProperty.querySelector(
        '.abyss-project-value-list > .abyss-settings-card, .abyss-project-value-row .setting-item',
      ),
    ).toBeNull();
  });

  it('renders default hex and custom named project status colors without saving', () => {
    const projects = structuredClone(DEFAULT_SETTINGS.projects);
    projects.statuses.push({
      ...expectDefined(projects.statuses[0]),
      id: 'status-custom',
      name: 'custom',
      color: 'orange',
    });
    const storedColors = projects.statuses.map(({ color }) => color);
    const { tab, plugin } = makeTab({ projects }, { expand: false });
    const body = openSection(tab, 3);
    const statusProperty = expectDefined(
      body.querySelector<HTMLElement>('[data-card-id="project-property:status"]'),
    );
    expectDefined(statusProperty.querySelector<HTMLElement>('.abyss-settings-card-header')).click();

    const renderedColors = projectStatusRows(statusProperty).map(
      (row) =>
        expectDefined(row.querySelector<HTMLInputElement>('.abyss-project-value-color')).value,
    );

    expect(renderedColors).toEqual(['#d99345', '#d96c75', '#6b9cdb', '#77ad7b', '#ffa500']);
    expect(plugin.settings.projects.statuses.map(({ color }) => color)).toEqual(storedColors);
    expect(plugin.saveSettings).not.toHaveBeenCalled();
  });

  it('labels the status checkbox and prevents removing the final status', () => {
    const projects = structuredClone(DEFAULT_SETTINGS.projects);
    projects.statuses = [expectDefined(projects.statuses[0])];
    projects.defaultStatusId = expectDefined(projects.statuses[0]).id;
    const { tab, plugin } = makeTab({ projects });
    const body = openSection(tab, 3);
    const row = projectStatusRowNamed(body, expectDefined(projects.statuses[0]).name);
    const leftPanel = expectDefined(
      row.querySelector<HTMLInputElement>('.abyss-project-value-left-panel'),
    );
    const remove = expectDefined(
      row.querySelector<HTMLButtonElement>('.abyss-project-value-remove'),
    );

    expect(leftPanel.getAttribute('aria-label')).toBe('Show inbox on left panel');
    leftPanel.checked = true;
    leftPanel.dispatchEvent(new Event('change', { bubbles: true }));
    expect(plugin.settings.projects.statuses[0]?.onLeftPanel).toBe(true);
    expect(remove.disabled).toBe(true);
    remove.click();
    expect(plugin.settings.projects.statuses).toHaveLength(1);
  });

  it('a single Default status dropdown lists all statuses and sets defaultStatusId', () => {
    const { tab, plugin, captured } = makeTab();
    openSection(tab, 3);
    const dd = findComp(captured, 'Default status', 'dropdown');
    expect(dd).toBeTruthy();
    const plannedId = expectDefined(plugin.settings.projects.statuses[1]).id;
    editSettingControl(expectDefined(dd).comp.selectEl, plannedId);
    expect(plugin.settings.projects.defaultStatusId).toBe(plannedId);
    // No per-status "Default for new projects" toggle remains.
    expect(captured.some((c) => c.name === 'Default for new projects')).toBe(false);
  });

  it('renders project status appearance with native dropdown presentation', () => {
    const { tab, plugin } = makeTab();
    const body = openSection(tab, 3);
    const appearance = expectDefined(
      projectStatusRowNamed(body, 'inbox').querySelector<HTMLSelectElement>(
        '.abyss-project-value-appearance',
      ),
    );

    expect(appearance.classList.contains('dropdown')).toBe(true);
    expect(appearance.getAttribute('aria-label')).toBe('Appearance for inbox');
    expect(appearance.value).toBe('badge');
    expect(Array.from(appearance.options).map(({ value }) => value)).toEqual([
      'badge',
      'text',
      'dot',
    ]);
    appearance.value = 'dot';
    appearance.dispatchEvent(new Event('change', { bubbles: true }));
    expect(plugin.settings.projects.statuses[0]?.display).toBe('dot');
  });

  it('deleting the default status repoints defaultStatusId to the first remaining', () => {
    const { tab, plugin } = makeTab();
    // Make the first status the default, then delete it.
    plugin.settings.projects.defaultStatusId = expectDefined(
      plugin.settings.projects.statuses[0],
    ).id;
    const body = openSection(tab, 3);
    const survivorId = expectDefined(plugin.settings.projects.statuses[1]).id;
    expectDefined(
      projectStatusRowNamed(body, 'inbox').querySelector<HTMLButtonElement>(
        '.abyss-project-value-remove',
      ),
    ).click();
    expect(plugin.settings.projects.defaultStatusId).toBe(survivorId);
  });

  it('cleans only the deleted project status from every saved layout', async () => {
    const { tab, plugin } = makeTab();
    const projects = plugin.settings.projects;
    const id = expectDefined(projects.statuses[0]).id;
    const key = `id:${id}`;
    const group = JSON.stringify(['status', key]);
    projects.table.hiddenStatuses = [key, 'raw:inbox', 'none'];
    projects.table.collapsedGroups = [group, JSON.stringify(['property:Owner', key])];
    projects.kanban = {
      ...buildDefaultProjectKanbanSettings(projects.table),
      collapsedColumns: [key, 'none'],
      manualOrder: { [key]: ['A.md'], none: ['B.md'] },
    };
    projects.timeline = buildDefaultProjectTimelineSettings(projects.table);
    projects.timeline.collapsedGroups = [group, 'other'];
    const writes: string[] = [];
    vi.mocked(plugin.saveSettings).mockImplementation(async () => {
      writes.push('static');
    });
    vi.mocked(plugin.saveViewState).mockImplementation(async () => {
      writes.push('view');
    });
    const body = openSection(tab, 3);
    expectDefined(
      projectStatusRowNamed(body, 'inbox').querySelector<HTMLButtonElement>(
        '.abyss-project-value-remove',
      ),
    ).click();
    await flushMicrotasks();
    expect(writes).toEqual(['static', 'view']);
    for (const layout of [projects.table, projects.kanban, projects.timeline])
      expect(layout.hiddenStatuses).toEqual(['raw:inbox', 'none']);
    expect(projects.table.collapsedGroups).toEqual([JSON.stringify(['property:Owner', key])]);
    expect(projects.timeline.collapsedGroups).toEqual(['other']);
    expect(projects.kanban.collapsedColumns).toEqual(['none']);
    expect(projects.kanban.manualOrder).toEqual({ none: ['B.md'] });
    tab.hide();
  });
});

describe('CalendarSettingsTab card badges and project status metadata', () => {
  it('tag-group card headers show a mode badge distinguishing manual vs prefix', () => {
    const { tab } = makeTab({
      tagGroups: [
        { id: 'p', name: 'Pre', mode: 'prefix', prefix: 'work' },
        { id: 'm', name: 'Man', mode: 'manual', tags: ['#x'] },
      ],
    });
    const body = openSection(tab, 2);
    const badges = Array.from(body.querySelectorAll('.abyss-settings-card-badge')).map(
      (b) => b.textContent,
    );
    expect(badges).toContain('prefix');
    expect(badges).toContain('manual');
  });

  it('status rows have one shared property source and no per-status source badge', () => {
    const { tab } = makeTab();
    const body = openSection(tab, 3);
    const badges = Array.from(body.querySelectorAll('.abyss-settings-card-badge')).map(
      (b) => b.textContent,
    );
    expect(badges).toEqual([]);
    const statusProperty = expectDefined(findInput(body, 'Status property'));
    expect(statusProperty.value).toBe('status');
    expect(statusProperty.getAttribute('aria-label')).toBe('Status property');
    expect(findDropdown(body, 'Status property')).toBeNull();
    expect(body.textContent).not.toContain('Defined by');
    expect(projectStatusRowNamed(body, 'inbox')).toBeDefined();
  });

  it('preserves status source focus when handing off to the add destination', async () => {
    const pending = deferred<void>();
    const { tab, plugin } = makeTab({}, { saveSettings: vi.fn(() => pending.promise) });
    openSection(tab, 3);
    attachSettingsScroller(tab, 513);
    const input = expectDefined(findInput(tab.containerEl, 'Status property'));
    const destination = expectDefined(
      tab.containerEl.querySelector<HTMLButtonElement>('[aria-label="Add project status"]'),
    );
    input.focus();
    input.value = 'Workflow state';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    destination.focus();
    expect(document.activeElement).toBe(destination);
    expect(destination.isConnected).toBe(true);
    expect(findInput(tab.containerEl, 'Status property')).toBe(input);
    expect(plugin.settings.projects.statusProperty).toBe('Workflow state');
    expect(plugin.saveSettings).toHaveBeenCalledOnce();
    pending.resolve();
    await flushMicrotasks();
  });

  it('preserves the actionable status Show destination during a pointer handoff', async () => {
    const pending = deferred<void>();
    const { tab, plugin } = makeTab({}, { saveSettings: vi.fn(() => pending.promise) });
    openSection(tab, 3);
    attachSettingsScroller(tab, 513);
    const input = expectDefined(findInput(tab.containerEl, 'Status property'));
    const destination = expectDefined(
      tab.containerEl.querySelector<HTMLInputElement>(
        '[data-column-id="status"] .abyss-project-column-visible',
      ),
    );
    const visible = destination.checked;
    input.focus();
    input.value = 'Workflow state';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    destination.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    destination.focus();
    expect(destination.isConnected).toBe(true);
    expect(document.activeElement).toBe(destination);
    destination.dispatchEvent(new Event('pointerup', { bubbles: true }));
    destination.click();
    expect(plugin.settings.projects.table.columns.find(({ id }) => id === 'status')?.visible).toBe(
      !visible,
    );
    expect(plugin.saveViewState).toHaveBeenCalledOnce();
    expect(plugin.saveSettings).toHaveBeenCalledOnce();
    expect(destination.isConnected).toBe(true);
    pending.resolve();
    await flushMicrotasks();
  });

  it('retains status source controls and derived displays across repeated pending commits', async () => {
    const pending = deferred<void>();
    const projects = structuredClone(DEFAULT_SETTINGS.projects);
    addProjectPropertyColumn(projects, [], 'Workflow state');
    const projectProperties: ProjectPropertyCatalog = {
      list: () => [
        { name: 'status', type: 'text' },
        { name: 'Workflow state', type: 'text' },
        { name: 'start', type: 'date' },
        { name: 'end', type: 'date' },
      ],
      inspect: () => ({ kind: 'available', property: undefined, assignment: { kind: 'none' } }),
      values: () => [],
      onChange: () => () => {},
    };
    const { tab, plugin } = makeTab(
      { projects },
      {
        projectProperties,
        saveSettings: vi.fn(() => pending.promise),
      },
    );
    openSection(tab, 3);
    attachSettingsScroller(tab, 513);
    const input = expectDefined(findInput(tab.containerEl, 'Status property'));
    const destination = expectDefined(
      tab.containerEl.querySelector<HTMLButtonElement>('[aria-label="Add project status"]'),
    );
    const show = expectDefined(
      tab.containerEl.querySelector<HTMLInputElement>(
        '[data-column-id="status"] .abyss-project-column-visible',
      ),
    );
    const summary = expectDefined(
      tab.containerEl.querySelector<HTMLElement>(
        '[data-column-id="status"] .abyss-project-column-source > span',
      ),
    );
    const start = expectDefined(findDropdown(tab.containerEl, 'Start property'));
    const end = expectDefined(findDropdown(tab.containerEl, 'End property'));
    const custom = expectDefined(
      tab.containerEl.querySelector<HTMLElement>('[data-column-id="property:Workflow state"]'),
    );
    const customControls = [...custom.querySelectorAll('input, select, button')];
    input.focus();
    input.value = '  Workflow state  ';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    destination.focus();
    expect(input.value).toBe('Workflow state');
    expect(summary.textContent).toBe('Workflow state');
    expect(show.getAttribute('aria-label')).toBe('Show Workflow state');
    expect(Array.from(start.options, ({ value }) => value)).toEqual(['status', 'start']);
    expect(Array.from(end.options, ({ value }) => value)).toEqual(['status', 'end']);
    expect(start.value).toBe('start');
    expect(end.value).toBe('end');
    const reserved = expectDefined(
      custom.querySelector<HTMLElement>('.abyss-project-property-inactive'),
    );
    expect(reserved.hidden).toBe(false);
    expect(reserved.textContent).toBe(
      'Used by Status. This custom column is inactive; its type and predefined values remain saved.',
    );
    expect(plugin.saveSettings).toHaveBeenCalledOnce();
    input.focus();
    input.value = 'status';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    destination.focus();
    expect(plugin.settings.projects.statusProperty).toBe('status');
    expect(plugin.saveSettings).toHaveBeenCalledTimes(2);
    expect(summary.textContent).toBe('status');
    expect(show.getAttribute('aria-label')).toBe('Show status');
    expect(Array.from(start.options, ({ value }) => value)).toEqual(['Workflow state', 'start']);
    expect(reserved.hidden).toBe(true);
    expect([...custom.querySelectorAll('input, select, button')]).toEqual(customControls);
    expect(findInput(tab.containerEl, 'Status property')).toBe(input);
    expect(findDropdown(tab.containerEl, 'Start property')).toBe(start);
    expect(findDropdown(tab.containerEl, 'End property')).toBe(end);
    expect(show.isConnected).toBe(true);
    expect(destination.isConnected).toBe(true);
    expect(document.activeElement).toBe(destination);
    pending.resolve();
    await flushMicrotasks();
    expect(document.activeElement).toBe(destination);
    expect(Notice).not.toHaveBeenCalled();
  });

  it('retries the latest retained status source draft after a rejected save', async () => {
    const first = deferred<Error>();
    const firstSave = first.promise.then((error) => {
      throw error;
    });
    const second = deferred<Error>();
    const secondSave = second.promise.then((error) => {
      throw error;
    });
    const failure = new Error('project disk unavailable');
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const saved: string[] = [];
    const saveSettings = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(() => firstSave)
      .mockImplementationOnce(() => secondSave);
    const { tab, plugin } = makeTab({}, { saveSettings });
    saveSettings.mockImplementation(async () => {
      saved.push(plugin.settings.projects.statusProperty);
    });
    openSection(tab, 3);
    attachSettingsScroller(tab, 513);
    const input = expectDefined(findInput(tab.containerEl, 'Status property'));
    const destination = expectDefined(
      tab.containerEl.querySelector<HTMLButtonElement>('[aria-label="Add project status"]'),
    );
    input.focus();
    input.value = 'Workflow state';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    destination.focus();
    first.resolve(failure);
    await flushMicrotasks();
    expect(log).toHaveBeenCalledExactlyOnceWith('[abyss-tasks] Could not save status property', {
      cause: failure,
    });
    expect(Notice).toHaveBeenCalledOnce();
    const notice = (vi.mocked(Notice).mock.results[0]?.value as ConnectedNoticeFixture).messageEl;
    expect(notice.textContent).toBe(
      'Could not save status property: project disk unavailable. Changes are kept in this session. Retry',
    );
    const retry = expectDefined(notice.querySelector<HTMLButtonElement>('button'));
    input.focus();
    input.value = 'Latest workflow';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    retry.focus();
    second.resolve(failure);
    await flushMicrotasks();
    retry.click();
    await flushMicrotasks();
    expect(saved).toEqual(['Latest workflow']);
    expect(plugin.saveSettings).toHaveBeenCalledTimes(3);
    expect(plugin.settings.projects.statusProperty).toBe('Latest workflow');
    expect(findInput(tab.containerEl, 'Status property')).toBe(input);
    expect(Notice).toHaveBeenCalledOnce();
  });

  it.each(['resolve', 'reject'] as const)(
    'settles a hidden status source save without a late render or write: %s',
    async (outcome) => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const gate = deferred<Error | undefined>();
      const pending = gate.promise.then((error) => {
        if (error !== undefined) throw error;
      });
      const { tab, plugin } = makeTab({}, { saveSettings: vi.fn(() => pending) });
      openSection(tab, 3);
      attachSettingsScroller(tab, 513);
      const input = expectDefined(findInput(tab.containerEl, 'Status property'));
      input.focus();
      input.value = 'Workflow state';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      tab.hide();
      const hiddenContents = [...tab.containerEl.childNodes];
      const focus = document.body.createEl('button');
      focus.focus();
      const failure = new Error('late status failure');
      gate.resolve(outcome === 'reject' ? failure : undefined);
      await flushMicrotasks();
      expect([...tab.containerEl.childNodes]).toEqual(hiddenContents);
      expect(document.activeElement).toBe(focus);
      (tab as unknown as { display(): void }).display();
      await flushMicrotasks();
      expect(plugin.saveSettings).toHaveBeenCalledOnce();
      expect(plugin.settings.projects.statusProperty).toBe('Workflow state');
      expect(findInput(tab.containerEl, 'Status property')?.value).toBe('Workflow state');
      if (outcome === 'reject')
        expect(log).toHaveBeenCalledExactlyOnceWith(
          '[abyss-tasks] Could not save status property',
          { cause: failure },
        );
      else expect(log).not.toHaveBeenCalled();
      focus.remove();
    },
  );

  it('commits a status rename on blur rather than on each input event', async () => {
    const { tab, plugin } = makeTab();
    const body = openSection(tab, 3);
    const input = expectDefined(
      projectStatusRowNamed(body, 'inbox').querySelector<HTMLInputElement>(
        '.abyss-project-value-raw',
      ),
    );
    input.value = 'running';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(plugin.renameProjectStatus).not.toHaveBeenCalled();

    input.dispatchEvent(new Event('blur'));
    await Promise.resolve();
    await Promise.resolve();

    expect(plugin.renameProjectStatus).toHaveBeenCalledWith('status-1', 'running', 'inbox');
  });

  it('nests status and curated date controls inside their property cards', () => {
    const { tab } = makeTab();
    const body = openSection(tab, 3);
    const text = body.textContent;
    expect(text).not.toContain('Statuses');
    expect(text.indexOf('Status property')).toBeGreaterThan(text.indexOf('Table columns'));
    expect(text.indexOf('Start property')).toBeGreaterThan(text.indexOf('Table columns'));
    expect(text.indexOf('End property')).toBeGreaterThan(text.indexOf('Table columns'));
  });

  it('keeps the status text source independent of curated date-source choices', () => {
    const projects = structuredClone(DEFAULT_SETTINGS.projects);
    projects.statusProperty = 'Статус';
    projects.startProperty = 'Начало';
    projects.endProperty = 'Конец';
    const projectProperties: ProjectPropertyCatalog = {
      list: () => [
        { name: 'Статус', type: 'text' },
        { name: 'Фаза', type: 'text' },
        { name: 'description', type: 'text' },
        { name: 'Начало', type: 'date' },
        { name: 'Конец', type: 'date' },
        { name: 'Wrong type', type: 'number' },
      ],
      inspect: () => ({
        kind: 'available',
        property: undefined,
        assignment: { kind: 'none' },
      }),
      values: () => [],
      onChange: () => () => {},
    };
    const { tab, plugin } = makeTab({ projects }, { projectProperties });
    const body = openSection(tab, 3);
    const status = expectDefined(findInput(body, 'Status property'));
    const start = expectDefined(findDropdown(body, 'Start property'));
    expect(status.value).toBe('Статус');
    expect(Array.from(start.options).map(({ value }) => value)).toEqual([
      'Фаза',
      'Начало',
      'Wrong type',
    ]);

    expect(plugin.settings.projects.startProperty).toBe('Начало');
    expect(plugin.saveSettings).not.toHaveBeenCalled();
  });

  it.each(['blur', 'Enter'] as const)(
    'commits a trimmed status property absent from the vault only on %s',
    async (commitEvent) => {
      const projects = structuredClone(DEFAULT_SETTINGS.projects);
      projects.statusProperty = 'status';
      const projectProperties: ProjectPropertyCatalog = {
        list: () => [{ name: 'Status', type: 'text' }],
        inspect: () => ({
          kind: 'available',
          property: { name: 'Status', type: 'text' },
          assignment: { kind: 'none' },
        }),
        values: () => [],
        onChange: () => () => {},
      };

      const { tab, plugin } = makeTab({ projects }, { projectProperties });
      const body = openSection(tab, 3);
      if (commitEvent === 'Enter') attachSettingsScroller(tab, 513);
      const input = expectDefined(findInput(body, 'Status property'));

      input.value = '  Workflow state  ';
      input.dispatchEvent(new Event('input', { bubbles: true }));

      expect(plugin.settings.projects.statusProperty).toBe('status');
      expect(plugin.saveSettings).not.toHaveBeenCalled();

      if (commitEvent === 'blur') {
        input.dispatchEvent(new Event('blur'));
      } else {
        input.focus();
        input.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
        );
      }
      await Promise.resolve();
      await Promise.resolve();

      expect(plugin.settings.projects.statusProperty).toBe('Workflow state');
      expect(plugin.saveSettings).toHaveBeenCalledOnce();
    },
  );

  it.each([
    { draft: '   ', label: 'blank' },
    { draft: 'TaGs', label: 'reserved tags' },
    { draft: 'DESCRIPTION', label: 'reserved description' },
    { draft: 'START', label: 'start-property conflict' },
    { draft: 'EnD', label: 'end-property conflict' },
  ])('rejects a $label status property and resets the draft', ({ draft }) => {
    vi.mocked(Notice).mockClear();
    const { tab, plugin } = makeTab();
    const body = openSection(tab, 3);
    const input = expectDefined(findInput(body, 'Status property'));

    input.value = draft;
    input.dispatchEvent(new Event('blur'));

    expect(plugin.settings.projects.statusProperty).toBe('status');
    expect(plugin.saveSettings).not.toHaveBeenCalled();
    expect(findInput(tab.containerEl, 'Status property')).toBe(input);
    expect(input.value).toBe('status');
    expect(Notice).toHaveBeenCalledOnce();
  });

  it('does not save the existing trimmed status property on Enter', async () => {
    const { tab, plugin } = makeTab();
    const body = openSection(tab, 3);
    const scroller = attachSettingsScroller(tab, 513);
    const input = expectDefined(findInput(body, 'Status property'));
    input.value = '  STATUS  ';
    input.focus();

    const enter = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(enter);
    await Promise.resolve();
    await Promise.resolve();

    expect(enter.defaultPrevented).toBe(true);
    expect(input.value).toBe('status');
    expect(plugin.settings.projects.statusProperty).toBe('status');
    expect(plugin.saveSettings).not.toHaveBeenCalled();
    expect(scroller.scrollTop).toBe(513);
  });

  it('shows recoverable legacy binding evidence until a source is selected', async () => {
    const projects = structuredClone(DEFAULT_SETTINGS.projects);
    projects.statusProperty = '';
    projects.statusMigration = {
      issue: 'conflicting-properties',
      legacyStatuses: [
        { id: 'a', match: { kind: 'property', property: 'status', value: 'active' } },
      ],
      propertyCandidates: ['status', 'phase'],
    };
    const { tab, plugin, captured } = makeTab({ projects });
    const body = openSection(tab, 3);
    expect(findDropdown(body, 'Status migration needs attention')).not.toBeNull();
    const resolution = expectDefined(
      findComp(captured, 'Status migration needs attention', 'dropdown'),
    );

    editSettingControl(resolution.comp.selectEl, 'phase');
    await Promise.resolve();
    await Promise.resolve();

    expect(plugin.settings.projects.statusProperty).toBe('phase');
    expect(plugin.settings.projects.statusMigration).toBeUndefined();
    expect(plugin.saveSettings).toHaveBeenCalledOnce();
  });
});

const projectSaveCases = [
  ['Membership query', 'Projects/ and #work'],
  ['Create folder', 'Projects/New'],
  ['Template path', 'Templates/New Project.md'],
  ['Task insert position', 'section'],
  ['Task section heading', '## Work'],
  ['Task section position', 'top'],
] as const;
const projectSaveKeys = {
  'Membership query': ['membershipQuery', 'save project membership query'],
  'Create folder': ['createFolder', 'save project create folder'],
  'Template path': ['templatePath', 'save project template path'],
  'Task insert position': ['taskInsertionMode', 'save project task insert position'],
  'Task section heading': ['taskInsertionSection', 'save project task section heading'],
  'Task section position': ['taskInsertionSectionPosition', 'save project task section position'],
} as const;

function projectDraftControl(component: CapturedComp): HTMLInputElement | HTMLSelectElement {
  if (component.type === 'text') return component.comp.inputEl;
  if (component.type === 'dropdown') return component.comp.selectEl;
  throw new Error('Expected a text or dropdown project control');
}

const projectSourceSaveCases = [
  {
    name: 'Status property',
    key: 'statusProperty',
    value: 'Workflow state',
    action: 'save status property',
  },
  {
    name: 'Default status',
    key: 'defaultStatusId',
    value: 'status-2',
    action: 'save default project status',
  },
  {
    name: 'Choose source',
    key: 'statusProperty',
    value: 'phase',
    action: 'resolve project status migration',
  },
  {
    name: 'Discard invalid entries',
    key: 'statusProperty',
    value: 'status',
    action: 'resolve project status migration',
  },
] as const;

function editProjectSourceControl(
  tab: CalendarSettingsTab,
  captured: CapturedComp[],
  name: (typeof projectSourceSaveCases)[number]['name'],
): void {
  if (name === 'Status property') {
    const input = expectDefined(findInput(tab.containerEl, name));
    editSettingControl(input, 'Workflow state');
    input.dispatchEvent(new Event('blur'));
  } else if (name === 'Default status' || name === 'Choose source') {
    const dropdown = expectDefined(
      findComp(
        captured,
        name === 'Choose source' ? 'Status migration needs attention' : name,
        'dropdown',
      ),
    );
    editSettingControl(dropdown.comp.selectEl, name === 'Choose source' ? 'phase' : 'status-2');
  } else {
    expectDefined(
      findComp(captured, 'Status migration needs attention', 'button'),
    ).comp.buttonEl.click();
  }
}

describe('project settings draft failures through real controls', () => {
  it.each(projectSaveCases)(
    'retains failed %s and retries the latest draft',
    async (name, value) => {
      const failure = new Error('project disk unavailable');
      const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const projects = structuredClone(DEFAULT_SETTINGS.projects);
      if (name === 'Task section heading' || name === 'Task section position')
        projects.taskInsertionMode = 'section';
      const { tab, plugin, captured } = makeTab(
        { projects },
        {
          saveSettings: vi.fn<() => Promise<void>>().mockRejectedValue(failure),
        },
      );
      openSection(tab, 3);
      const component = expectDefined(captured.find((entry) => entry.name === name));
      editSettingControl(projectDraftControl(component), value);
      await flushMicrotasks();
      const [key, action] = projectSaveKeys[name];
      expect(plugin.settings.projects[key]).toBe(value);
      expect(plugin.refreshProjectSettings).toHaveBeenCalledOnce();
      expect(Notice).toHaveBeenCalledOnce();
      expect(log).toHaveBeenCalledExactlyOnceWith(`[abyss-tasks] Could not ${action}`, {
        cause: failure,
      });
      const fragment = (vi.mocked(Notice).mock.results[0]?.value as ConnectedNoticeFixture)
        .messageEl;
      const retry = expectDefined(fragment.querySelector('button'));
      vi.mocked(plugin.saveSettings).mockResolvedValue(undefined);
      retry.click();
      await flushMicrotasks();
      expect(plugin.saveSettings).toHaveBeenCalledTimes(2);
      expect(Notice).toHaveBeenCalledOnce();
      expect(plugin.settings.projects[key]).toBe(value);
    },
  );

  it.each(projectSaveCases)('saves %s silently', async (name, value) => {
    const projects = structuredClone(DEFAULT_SETTINGS.projects);
    if (name === 'Task section heading' || name === 'Task section position')
      projects.taskInsertionMode = 'section';
    const { tab, plugin, captured } = makeTab({ projects });
    openSection(tab, 3);
    const component = expectDefined(captured.find((entry) => entry.name === name));
    editSettingControl(projectDraftControl(component), value);
    await flushMicrotasks();
    expect(plugin.settings.projects[projectSaveKeys[name][0]]).toBe(value);
    expect(plugin.saveSettings).toHaveBeenCalledOnce();
    expect(Notice).not.toHaveBeenCalled();
  });

  it.each(
    projectSourceSaveCases.flatMap((testCase) => [
      { ...testCase, failing: true },
      { ...testCase, failing: false },
    ]),
  )(
    'keeps the $name draft with failing save: $failing',
    async ({ name, key, value, action, failing }) => {
      const failure = new Error('project disk unavailable');
      const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const projects = structuredClone(DEFAULT_SETTINGS.projects);
      const migration = name === 'Choose source' || name === 'Discard invalid entries';
      if (migration) {
        projects.statusProperty = '';
        projects.statusMigration = {
          issue: name === 'Choose source' ? 'conflicting-properties' : 'invalid-statuses',
          legacyStatuses: [
            { id: 'a', match: { kind: 'property', property: 'status', value: 'active' } },
          ],
          propertyCandidates: name === 'Choose source' ? ['status', 'phase'] : [],
        };
      }
      const { tab, plugin, captured } = makeTab(
        { projects },
        {
          saveSettings: failing
            ? vi
                .fn<() => Promise<void>>()
                .mockRejectedValueOnce(failure)
                .mockResolvedValue(undefined)
            : vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
        },
      );
      openSection(tab, 3);
      editProjectSourceControl(tab, captured, name);
      await flushMicrotasks();
      expect(plugin.settings.projects[key]).toBe(value);
      if (migration) expect(plugin.settings.projects.statusMigration).toBeUndefined();
      if (failing) {
        expect(plugin.refreshProjectSettings).toHaveBeenCalledOnce();
        expect(log).toHaveBeenCalledExactlyOnceWith(`[abyss-tasks] Could not ${action}`, {
          cause: failure,
        });
        expect(Notice).toHaveBeenCalledOnce();
        const fragment = (vi.mocked(Notice).mock.results[0]?.value as ConnectedNoticeFixture)
          .messageEl;
        expectDefined(fragment.querySelector('button')).click();
        await flushMicrotasks();
        expect(plugin.saveSettings).toHaveBeenCalledTimes(2);
        expect(Notice).toHaveBeenCalledOnce();
      } else {
        expect(plugin.saveSettings).toHaveBeenCalledOnce();
        expect(plugin.refreshProjectSettings).not.toHaveBeenCalled();
        expect(Notice).not.toHaveBeenCalled();
        expect(log).not.toHaveBeenCalled();
      }
    },
  );

  it.each(['resolve', 'reject'] as const)(
    'does not rerender a hidden tab when a submitted mode save settles: %s',
    async (outcome) => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const gate = deferred<Error | undefined>();
      const pending = gate.promise.then((error) => {
        if (error !== undefined) throw error;
      });
      const caught = pending.catch(() => undefined);
      const projects = structuredClone(DEFAULT_SETTINGS.projects);
      projects.taskInsertionMode = 'append';
      const { tab, plugin, captured } = makeTab(
        { projects },
        { saveSettings: vi.fn(() => pending) },
      );
      openSection(tab, 3);
      const mode = expectDefined(findComp(captured, 'Task insert position', 'dropdown'));
      editSettingControl(mode.comp.selectEl, 'section');
      expect(findInput(tab.containerEl, 'Task section heading')).not.toBeNull();
      tab.hide();
      const hiddenContents = [...tab.containerEl.childNodes];
      const focus = document.body.createEl('button');
      focus.focus();
      const failure = new Error('late disk failure');
      gate.resolve(outcome === 'reject' ? failure : undefined);
      await caught;
      await flushMicrotasks();
      expect([...tab.containerEl.childNodes]).toEqual(hiddenContents);
      expect(activeDocument.activeElement).toBe(focus);
      (tab as unknown as { display(): void }).display();
      await flushMicrotasks();
      expect(plugin.saveSettings).toHaveBeenCalledOnce();
      expect(plugin.settings.projects.taskInsertionMode).toBe('section');
      if (outcome === 'reject')
        expect(log).toHaveBeenCalledExactlyOnceWith(
          '[abyss-tasks] Could not save project task insert position',
          { cause: failure },
        );
      else expect(log).not.toHaveBeenCalled();
      focus.remove();
    },
  );
});

it('keeps the latest membership control draft and failure when an older Retry settles', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const retry = deferred<void>();
  const failure = new Error('first failure');
  const latestFailure = new Error('new draft failed');
  const saved: string[] = [];
  const { tab, plugin } = makeTab(
    {},
    {
      saveSettings: vi
        .fn<() => Promise<void>>()
        .mockRejectedValueOnce(failure)
        .mockReturnValueOnce(retry.promise)
        .mockRejectedValueOnce(latestFailure),
    },
  );
  openSection(tab, 3);
  const input = expectDefined(findInput(tab.containerEl, 'Membership query'));
  editSettingControl(input, 'Projects/ and #first');
  await flushMicrotasks();
  const fragment = (vi.mocked(Notice).mock.results[0]?.value as ConnectedNoticeFixture).messageEl;
  const button = expectDefined(fragment.querySelector('button'));
  button.click();
  editSettingControl(input, 'Projects/ and #latest');
  await flushMicrotasks();
  expect(Notice).toHaveBeenCalledOnce();
  retry.resolve();
  await flushMicrotasks();
  expect(
    (vi.mocked(Notice).mock.results[0]?.value as ConnectedNoticeFixture).messageEl.isConnected,
  ).toBe(true);
  expect(plugin.settings.projects.membershipQuery).toBe('Projects/ and #latest');
  expect(button.disabled).toBe(false);
  expect(fragment.textContent).toContain('new draft failed');
  vi.mocked(plugin.saveSettings).mockImplementation(async () => {
    saved.push(plugin.settings.projects.membershipQuery);
  });
  button.click();
  await flushMicrotasks();
  expect(saved).toEqual(['Projects/ and #latest']);
  expect(
    (vi.mocked(Notice).mock.results[0]?.value as ConnectedNoticeFixture).messageEl.isConnected,
  ).toBe(false);
  expect(plugin.refreshProjectSettings).toHaveBeenCalledTimes(2);
  expect(log).toHaveBeenCalledTimes(2);
  expect(log).toHaveBeenLastCalledWith('[abyss-tasks] Could not save project membership query', {
    cause: latestFailure,
  });
});

it('preserves insertion choices and rerenders section controls only for mode changes', async () => {
  const projects = structuredClone(DEFAULT_SETTINGS.projects);
  projects.taskInsertionMode = 'append';
  const { tab, plugin } = makeTab({ projects });
  openSection(tab, 3);
  const mode = expectDefined(findDropdown(tab.containerEl, 'Task insert position'));
  expect(Array.from(mode.options).map(({ value, text }) => [value, text])).toEqual([
    ['append', 'End of note'],
    ['prepend', 'Start of note'],
    ['section', 'In section'],
  ]);
  expect(findInput(tab.containerEl, 'Task section heading')).toBeNull();
  editSettingControl(mode, 'section');
  const heading = expectDefined(findInput(tab.containerEl, 'Task section heading'));
  const position = expectDefined(findDropdown(tab.containerEl, 'Task section position'));
  expect(tab.containerEl.contains(mode)).toBe(false);
  expect(Array.from(position.options).map(({ value, text }) => [value, text])).toEqual([
    ['top', 'Top of section'],
    ['bottom', 'Bottom of section'],
  ]);
  editSettingControl(position, 'bottom');
  expect(findInput(tab.containerEl, 'Task section heading')).toBe(heading);
  expect(findDropdown(tab.containerEl, 'Task section position')).toBe(position);
  expect(plugin.settings.projects.taskInsertionSectionPosition).toBe('bottom');
  editSettingControl(
    expectDefined(findDropdown(tab.containerEl, 'Task insert position')),
    'prepend',
  );
  expect(findInput(tab.containerEl, 'Task section heading')).toBeNull();
  expect(findDropdown(tab.containerEl, 'Task section position')).toBeNull();
  expect(plugin.settings.projects.taskInsertionMode).toBe('prepend');
  editSettingControl(
    expectDefined(findDropdown(tab.containerEl, 'Task insert position')),
    'section',
  );
  expect(findDropdown(tab.containerEl, 'Task section position')?.value).toBe('bottom');
  await flushMicrotasks();
  expect(plugin.saveSettings).toHaveBeenCalledTimes(4);
  expect(Notice).not.toHaveBeenCalled();
});
