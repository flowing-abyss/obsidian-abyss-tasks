import type * as ObsidianModule from 'obsidian';
import { App, DropdownComponent, Notice, Setting } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import type { ProjectPropertyCatalog } from '../src/projects/ObsidianProjectProperties';
import type { ProjectPropertyInfo } from '../src/projects/projectFields';
import type { ProjectPropertyDefinition } from '../src/projects/projectPropertyDefinitions';
import { compatibleProjectPropertyPresets } from '../src/projects/projectPropertyPresets';
import { buildDefaultProjectsSettings } from '../src/settings/defaults';
import {
  addProjectPropertyColumn,
  removeConfiguredProjectProperty,
  renderProjectTableSettings,
} from '../src/settings/projectTableSettings';
import type * as ProjectPropertySuggestModule from '../src/ui/ProjectPropertySuggest';
import type {
  ProjectPropertySuggest,
  ProjectPropertySuggestOptions,
} from '../src/ui/ProjectPropertySuggest';
import {
  cssDeclarationsFor,
  cssRuleParts,
  dispatchImeKey,
  editSettingControl,
  expectDefined,
  flushMicrotasks,
  loadPluginStyles,
  methodOf,
} from './helpers';

const suggestionOwners = vi.hoisted(() => [] as ProjectPropertySuggest[]);
vi.mock('../src/ui/ProjectPropertySuggest', async () => {
  const actual = await vi.importActual<typeof ProjectPropertySuggestModule>(
    '../src/ui/ProjectPropertySuggest',
  );
  return {
    ...actual,
    ProjectPropertySuggest: class extends actual.ProjectPropertySuggest {
      constructor(options: ProjectPropertySuggestOptions) {
        super(options);
        suggestionOwners.push(this);
      }
    },
  };
});

vi.mock('obsidian', async () => {
  const actual = await vi.importActual<typeof ObsidianModule>('obsidian');
  return { ...actual, Notice: vi.fn() };
});

function catalog(
  properties: readonly ProjectPropertyInfo[] = [
    { name: 'Budget', type: 'number' },
    { name: 'Owners', type: 'list' },
  ],
): ProjectPropertyCatalog {
  return {
    list: () => properties,
    inspect: (property) => ({
      kind: 'available',
      property: properties.find(({ name }) => name === property),
      assignment: { kind: 'none' },
    }),
    values: () => [],
    onChange: () => () => {},
  };
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function dragColumn(source: HTMLElement, target: HTMLElement): void {
  const payloads = new Map<string, string>();
  const dataTransfer = {
    setData: (type: string, value: string) => {
      payloads.set(type, value);
    },
    getData: (type: string) => payloads.get(type) ?? '',
    get types() {
      return [...payloads.keys()];
    },
  };
  for (const type of ['dragstart', 'dragover', 'drop']) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
    (type === 'dragstart'
      ? expectDefined(source.querySelector<HTMLElement>('.abyss-settings-card-header'))
      : target
    ).dispatchEvent(event);
  }
}

function dragValueRow(source: HTMLElement, target: HTMLElement): void {
  const payloads = new Map<string, string>();
  const dataTransfer = {
    setData: (type: string, value: string) => {
      payloads.set(type, value);
    },
    getData: (type: string) => payloads.get(type) ?? '',
    get types() {
      return [...payloads.keys()];
    },
  };
  for (const [element, type] of [
    [expectDefined(source.querySelector<HTMLElement>('.abyss-project-value-grip')), 'dragstart'],
    [target, 'dragover'],
    [target, 'drop'],
  ] as const) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
    element.dispatchEvent(event);
  }
}

function expectPresetRowLabel(row: HTMLElement, label: string): void {
  const grip = expectDefined(row.querySelector<HTMLElement>('.abyss-project-value-grip'));
  const value = expectDefined(row.querySelector<HTMLElement>('.abyss-project-value-raw'));
  const alias = expectDefined(row.querySelector<HTMLElement>('.abyss-project-value-alias'));
  const color = expectDefined(row.querySelector<HTMLElement>('.abyss-project-value-color'));
  const appearance = expectDefined(
    row.querySelector<HTMLElement>('.abyss-project-value-appearance'),
  );
  const remove = expectDefined(row.querySelector<HTMLElement>('.abyss-project-value-remove'));

  expect(grip.getAttribute('aria-label')).toBe(`Reorder ${label}`);
  expect(grip.title).toBe(`Reorder ${label}`);
  expect(value.getAttribute('aria-label')).toBe(`Value for ${label}`);
  expect(alias.getAttribute('aria-label')).toBe(`Display name for ${label}`);
  expect(color.getAttribute('aria-label')).toBe(`Color for ${label}`);
  expect(appearance.getAttribute('aria-label')).toBe(`Appearance for ${label}`);
  expect(remove.getAttribute('aria-label')).toBe(`Remove ${label}`);
  expect(remove.title).toBe(`Remove ${label}`);
}

function expandProperty(container: HTMLElement, columnId: string): void {
  expectDefined(
    container.querySelector<HTMLButtonElement>(
      `[data-card-id="project-property:${columnId}"] .abyss-project-property-toggle`,
    ),
  ).click();
}

describe('renderProjectTableSettings', () => {
  it('stacks expanded property controls and omits redundant headings at narrow widths', async () => {
    const styles = await loadPluginStyles();
    const declarationsFor = (selector: string): string =>
      cssRuleParts(styles)
        .filter((rule) => rule.selector.replace(/\s+/gu, ' ') === selector)
        .map((rule) => rule.declarations)
        .join('\n');
    const details = cssDeclarationsFor(
      styles,
      '.abyss-project-property-details > .abyss-project-property-single-line-setting',
    );
    const controls = declarationsFor(
      '.abyss-project-property-details > .abyss-project-property-single-line-setting > .setting-item-control',
    );

    expect(declarationsFor('.abyss-project-column-label')).toContain('grid-column: 1 / -1');
    expect(declarationsFor('.abyss-project-column-source')).toContain('white-space: normal');
    expect(details).toContain('flex-direction: column');
    expect(controls).toContain('min-width: 0');
    expect(controls).toContain('width: 100%');
    expect(cssDeclarationsFor(styles, '.abyss-project-column-settings-header')).toContain(
      'display: none',
    );
  });

  it('creates a never-seen property without native metadata', () => {
    const projects = buildDefaultProjectsSettings();
    expect(addProjectPropertyColumn(projects, [], '  Novel  ')).toBe('added');
    expect(projects.propertyDefinitions['property:Novel']).toEqual({ type: 'text' });
    expect(projects.propertyDefinitionsVersion).toBe(1);
    expect(projects.table.columns).toContainEqual({ id: 'property:Novel', visible: true });
    expect(addProjectPropertyColumn(projects, [], 'novel')).toBe('duplicate');
    expect(addProjectPropertyColumn(projects, [], '   ')).toBe('missing');
    expect(addProjectPropertyColumn(projects, [], 'STATUS')).toBe('reserved');
    expect(addProjectPropertyColumn(projects, [], 'Tags')).toBe('added');
    expect(projects.propertyDefinitions['property:Tags']).toEqual({ type: 'tags' });
  });

  it('edits configured schema without a Table column and materializes only view actions', async () => {
    const projects = buildDefaultProjectsSettings();
    projects.propertyDefinitions['property:Novel'] = { type: 'text', presets: [{ value: 'one' }] };
    const columns = structuredClone(projects.table.columns);
    const container = document.body.createDiv();
    const saveStatic = vi.fn(async () => {});
    const saveViewState = vi.fn(async () => {});
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog([]),
      saveStatic,
      saveViewState,
      refresh: vi.fn(),
    });
    const card = container.querySelector<HTMLElement>(
      '[data-card-id="project-property:property:Novel"]',
    );
    expect(card).not.toBeNull();
    expect(projects.table.columns).toEqual(columns);
    expect(saveStatic).not.toHaveBeenCalled();
    expect(saveViewState).not.toHaveBeenCalled();
    expect(container.querySelector<HTMLButtonElement>('.abyss-project-column-add')?.disabled).toBe(
      false,
    );
    expandProperty(container, 'property:Novel');
    const type = expectDefined(
      card?.querySelector<HTMLSelectElement>('[aria-label="Type for Novel"]'),
    );
    type.value = 'list';
    type.dispatchEvent(new Event('change'));
    await settle();
    expect(projects.propertyDefinitions['property:Novel'].type).toBe('list');
    expect(saveStatic).toHaveBeenCalledOnce();
    expect(projects.table.columns).toEqual(columns);
    const visible = expectDefined(
      card?.querySelector<HTMLInputElement>('[aria-label="Show Novel"]'),
    );
    visible.checked = true;
    visible.dispatchEvent(new Event('change'));
    await settle();
    expect(projects.table.columns).toContainEqual({ id: 'property:Novel', visible: true });
    expect(saveViewState).toHaveBeenCalledOnce();
  });

  it('removes one configured identity and matching view references without changing unrelated preferences', () => {
    const projects = buildDefaultProjectsSettings();
    projects.propertyDefinitions = {
      'property:Novel': { type: 'text', presets: [{ value: 'one' }] },
      'property:Keep': { type: 'number' },
    };
    projects.table.columns.push({ id: 'property:NOVEL', visible: false });
    projects.table.groupBy = 'property:novel';
    projects.table.sortBy = { field: 'property:Keep', dir: 'desc' };
    expect(removeConfiguredProjectProperty(projects, 'property:novel')).toBe(true);
    expect(projects.propertyDefinitions).toEqual({ 'property:Keep': { type: 'number' } });
    expect(projects.table.columns.some(({ id }) => id === 'property:NOVEL')).toBe(false);
    expect(projects.table.groupBy).toBe('status');
    expect(projects.table.sortBy).toEqual({ field: 'property:Keep', dir: 'desc' });
    expect(projects.propertyDefinitionsVersion).toBe(1);
    expect(projects.kanban).toBeUndefined();
    expect(projects.timeline).toBeUndefined();
    expect(removeConfiguredProjectProperty(projects, 'status')).toBe(false);
    expect(removeConfiguredProjectProperty(projects, 'property:Unknown')).toBe(false);
    projects.propertyDefinitions['property:KEEP'] = { type: 'text' };
    expect(removeConfiguredProjectProperty(projects, 'property:Keep')).toBe(false);
  });

  it('keeps schema and presets when a configured field is hidden', async () => {
    const projects = buildDefaultProjectsSettings();
    addProjectPropertyColumn(projects, [], 'Novel');
    projects.propertyDefinitions['property:Novel'] = { type: 'text', presets: [{ value: 'one' }] };
    const definitions = structuredClone(projects.propertyDefinitions);
    const container = document.body.createDiv();
    const saveStatic = vi.fn(async () => {});
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog([]),
      saveStatic,
      saveViewState: async () => {},
      refresh: vi.fn(),
    });
    const visible = expectDefined(
      container.querySelector<HTMLInputElement>('[aria-label="Show Novel"]'),
    );
    visible.checked = false;
    visible.dispatchEvent(new Event('change'));
    await settle();
    expect(projects.propertyDefinitions).toEqual(definitions);
    expect(saveStatic).not.toHaveBeenCalled();
  });

  it.each(['static', 'view'])(
    'retries property removal from the current draft after a %s failure',
    async (failure) => {
      const projects = buildDefaultProjectsSettings();
      addProjectPropertyColumn(projects, [], 'Novel');
      const container = document.body.createDiv();
      const order: string[] = [];
      let failed = false;
      let persistedDefinitions: unknown;
      const staticError = new Error('static unavailable');
      const viewError = new Error('state unavailable');
      const saveStatic = async (): Promise<void> => {
        order.push('static');
        if (failure === 'static' && !failed) {
          failed = true;
          throw staticError;
        }
        persistedDefinitions = structuredClone(projects.propertyDefinitions);
      };
      const saveViewState = async (): Promise<void> => {
        order.push('view');
        if (failure === 'view' && !failed) {
          failed = true;
          throw viewError;
        }
      };
      vi.mocked(Notice).mockClear();
      renderProjectTableSettings({
        app: new App(),
        container,
        projects,
        catalog: catalog([]),
        saveStatic,
        saveViewState,
        refresh: vi.fn(),
      });
      const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      expectDefined(
        container.querySelector<HTMLButtonElement>('[aria-label="Remove Novel property"]'),
      ).click();
      await settle();
      expect(order).toEqual(failure === 'static' ? ['static'] : ['static', 'view']);
      expect(persistedDefinitions).toEqual(failure === 'static' ? undefined : {});
      expect(projects.propertyDefinitionsVersion).toBe(1);
      expect(projects.propertyDefinitions).toEqual({});
      projects.propertyDefinitions['property:Later'] = { type: 'number' };
      const notice = vi.mocked(Notice).mock.calls[0]?.[0] as DocumentFragment;
      expect(notice.textContent).toContain('Could not remove project property');
      expectDefined(notice.querySelector('button')).click();
      await settle();
      expect(order.slice(-2)).toEqual(['static', 'view']);
      expect(persistedDefinitions).toEqual({ 'property:Later': { type: 'number' } });
      expect(log).toHaveBeenCalledExactlyOnceWith(
        '[abyss-tasks] Could not remove project property',
        { cause: failure === 'static' ? staticError : viewError },
      );
    },
  );

  it('disables schema edits for unknown versions and preserves known readable definitions', () => {
    const projects = buildDefaultProjectsSettings();
    projects.propertyDefinitionsVersion = 99;
    projects.propertyDefinitions['property:Novel'] = { type: 'text', presets: [{ value: 'one' }] };
    const container = document.body.createDiv();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog([]),
      saveStatic: async () => {},
      saveViewState: async () => {},
      refresh: vi.fn(),
    });
    expect(container.textContent).toContain('Update the plugin');
    expect(container.querySelector<HTMLButtonElement>('.abyss-project-column-add')?.disabled).toBe(
      true,
    );
    expect(
      container.querySelector<HTMLButtonElement>('[aria-label="Remove Novel property"]')?.disabled,
    ).toBe(true);
    expandProperty(container, 'property:Novel');
    expect(
      container.querySelector<HTMLSelectElement>('[aria-label="Type for Novel"]')?.disabled,
    ).toBe(true);
    expect(addProjectPropertyColumn(projects, [], 'New')).toBe('unsupported');
    expect(removeConfiguredProjectProperty(projects, 'property:Novel')).toBe(false);
    expect(projects.propertyDefinitionsVersion).toBe(99);
    expect(projects.propertyDefinitions['property:Novel'].presets).toEqual([{ value: 'one' }]);
  });

  it('keeps freeform Add enabled when native discovery is unavailable', () => {
    const projects = buildDefaultProjectsSettings();
    const container = document.body.createDiv();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: { ...catalog([]), list: () => null },
      saveStatic: async () => {},
      saveViewState: async () => {},
      refresh: vi.fn(),
    });
    expect(container.querySelector<HTMLButtonElement>('.abyss-project-column-add')?.disabled).toBe(
      false,
    );
    const input = expectDefined(
      container.querySelector<HTMLInputElement>('.abyss-project-column-add-input'),
    );
    input.value = 'Novel';
    expectDefined(container.querySelector<HTMLButtonElement>('.abyss-project-column-add')).click();
    expect(projects.propertyDefinitions['property:Novel']).toEqual({ type: 'text' });
  });

  it('does not present authoritative dangling references as configured cards', () => {
    const projects = buildDefaultProjectsSettings();
    projects.propertyDefinitionsVersion = 1;
    projects.table.columns.push({ id: 'property:Removed', visible: true });
    const container = document.body.createDiv();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog([{ name: 'Removed', type: 'text' }]),
      saveStatic: async () => {},
      saveViewState: async () => {},
      refresh: vi.fn(),
    });
    expect(
      container.querySelector('[data-card-id="project-property:property:Removed"]'),
    ).toBeNull();
    expect(projects.table.columns).toContainEqual({ id: 'property:Removed', visible: true });
    expect(addProjectPropertyColumn(projects, [], 'Removed')).toBe('added');
    expect(projects.propertyDefinitions['property:Removed']).toEqual({ type: 'text' });
  });

  it('offers an unavailable legacy field referenced only by another view for explicit repair', () => {
    const projects = buildDefaultProjectsSettings();
    projects.timeline = {
      groupBy: 'property:Legacy',
      sortBy: { field: 'start', dir: 'asc' },
      hiddenStatuses: [],
      scale: 'month',
      showMetadata: true,
      progress: 'full',
      showUnscheduled: true,
    };
    const container = document.body.createDiv();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog([]),
      saveStatic: async () => {},
      saveViewState: async () => {},
      refresh: vi.fn(),
    });
    const card = container.querySelector('[data-card-id="project-property:property:Legacy"]');
    expect(card).not.toBeNull();
    expect(projects.table.columns.some(({ id }) => id === 'property:Legacy')).toBe(false);
    expect(projects.propertyDefinitions).toEqual({});
  });

  it('persists alignment in view state and reset removes the saved key', async () => {
    const projects = buildDefaultProjectsSettings();
    projects.table.collapsedGroups = ['hidden-group'];
    const saveViewState = vi.fn().mockResolvedValue(undefined);
    const container = document.body.createDiv();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog(),
      saveStatic: vi.fn().mockResolvedValue(undefined),
      saveViewState,
      renderStatusSettings: () => {},
      refresh: vi.fn(),
    });
    const statusCard = expectDefined(
      container.querySelector<HTMLElement>('[data-card-id="project-property:status"]'),
    );
    expectDefined(
      statusCard.querySelector<HTMLButtonElement>('.abyss-project-property-toggle'),
    ).click();
    const alignment = expectDefined(
      statusCard.querySelector<HTMLSelectElement>('[aria-label="Alignment for Status"]'),
    );
    expect(alignment.classList.contains('dropdown')).toBe(true);

    alignment.value = 'center';
    alignment.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(projects.table.columns.find(({ id }) => id === 'status')?.alignment).toBe('center');

    alignment.value = 'left';
    alignment.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(projects.table.columns.find(({ id }) => id === 'status')).not.toHaveProperty(
      'alignment',
    );
    expect(saveViewState).toHaveBeenCalledTimes(2);
    expect(projects.table.collapsedGroups).toEqual(['hidden-group']);
  });

  it('refreshes retained property suggestions against the current status source', () => {
    const projects = buildDefaultProjectsSettings();
    const container = document.body.createDiv();
    let sourceChanged: (() => void) | undefined;
    const cleanup = renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog([
        { name: 'status', type: 'text' },
        { name: 'Workflow state', type: 'text' },
      ]),
      saveStatic: vi.fn().mockResolvedValue(undefined),
      saveViewState: vi.fn().mockResolvedValue(undefined),
      expandedCards: new Set(['project-property:status']),
      renderStatusSettings: (_host, changed) => {
        sourceChanged = changed;
      },
      refresh: vi.fn(),
    });
    const suggest = expectDefined(suggestionOwners[suggestionOwners.length - 1]);
    expect(suggest.getSuggestions('').map(({ value }) => value)).toEqual(['Workflow state']);
    const ownerCount = suggestionOwners.length;
    projects.statusProperty = 'Workflow state';
    expectDefined(sourceChanged)();
    expect(suggest.getSuggestions('').map(({ value }) => value)).toEqual(['status']);
    projects.statusProperty = 'status';
    expectDefined(sourceChanged)();
    expect(suggest.getSuggestions('').map(({ value }) => value)).toEqual(['Workflow state']);
    expect(suggestionOwners).toHaveLength(ownerCount);
    cleanup();
  });

  it('embeds status controls once inside the expanded Status property', () => {
    const projects = buildDefaultProjectsSettings();
    const renderStatusSettings = vi.fn((host: HTMLElement) => {
      host.createDiv({ cls: 'status-settings-sentinel', text: 'Status options' });
    });
    const container = document.body.createDiv();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog(),
      saveStatic: vi.fn().mockResolvedValue(undefined),
      saveViewState: vi.fn().mockResolvedValue(undefined),
      renderStatusSettings,
      refresh: vi.fn(),
    });

    expect(renderStatusSettings).not.toHaveBeenCalled();
    expectDefined(
      container.querySelector<HTMLButtonElement>(
        '[data-card-id="project-property:status"] .abyss-project-property-toggle',
      ),
    ).click();

    expect(renderStatusSettings).toHaveBeenCalledOnce();
    expect(container.querySelectorAll('.status-settings-sentinel')).toHaveLength(1);
    expect(container.textContent).not.toContain('Statuses');
  });

  it('persists an explicit type for an unresolved custom property through static settings', async () => {
    const projects = buildDefaultProjectsSettings();
    projects.table.columns.push({ id: 'property:Effort', visible: true });
    const saveStatic = vi.fn().mockResolvedValue(undefined);
    const container = document.body.createDiv();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog([{ name: 'Effort', type: null }]),
      saveStatic,
      saveViewState: vi.fn().mockResolvedValue(undefined),
      renderStatusSettings: () => {},
      refresh: vi.fn(),
    });
    const card = expectDefined(
      container.querySelector<HTMLElement>('[data-card-id="project-property:property:Effort"]'),
    );
    expectDefined(card.querySelector<HTMLButtonElement>('.abyss-project-property-toggle')).click();
    const type = expectDefined(
      card.querySelector<HTMLSelectElement>('[aria-label="Type for Effort"]'),
    );
    expect(type.classList.contains('dropdown')).toBe(true);

    type.value = 'number';
    type.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();

    expect(projects.propertyDefinitions['property:Effort']).toEqual({ type: 'number' });
    expect(saveStatic).toHaveBeenCalledOnce();
  });

  it('refreshes after a failed property removal and a failed property add', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('state unavailable');
    const projects = buildDefaultProjectsSettings();
    addProjectPropertyColumn(projects, [], 'Novel');
    const container = document.body.createDiv();
    const refresh = vi.fn();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog([
        { name: 'Novel', type: 'text' },
        { name: 'Budget', type: 'number' },
      ]),
      saveStatic: vi.fn().mockResolvedValue(undefined),
      saveViewState: vi.fn().mockRejectedValue(failure),
      refresh,
    });

    expectDefined(
      container.querySelector<HTMLButtonElement>('[aria-label="Remove Novel property"]'),
    ).click();
    await flushMicrotasks();
    expect(refresh).toHaveBeenCalledOnce();

    refresh.mockClear();
    expectDefined(
      container.querySelector<HTMLInputElement>('.abyss-project-column-add-input'),
    ).value = 'Budget';
    expectDefined(container.querySelector<HTMLButtonElement>('.abyss-project-column-add')).click();
    await flushMicrotasks();
    expect(refresh).toHaveBeenCalledExactlyOnceWith('project-property:property:Budget');
    expect(log).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenNthCalledWith(1, '[abyss-tasks] Could not remove project property', {
      cause: failure,
    });
    expect(log).toHaveBeenNthCalledWith(2, '[abyss-tasks] Could not add project property', {
      cause: failure,
    });
  });

  it('refreshes after a failed type change saved through the shared persist', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('static unavailable');
    const projects = buildDefaultProjectsSettings();
    projects.table.columns.push({ id: 'property:Effort', visible: true });
    const container = document.body.createDiv();
    const refresh = vi.fn();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog([{ name: 'Effort', type: null }]),
      saveStatic: vi.fn().mockRejectedValue(failure),
      saveViewState: vi.fn().mockResolvedValue(undefined),
      renderStatusSettings: () => {},
      refresh,
    });
    expandProperty(container, 'property:Effort');
    refresh.mockClear();
    const type = expectDefined(
      container.querySelector<HTMLSelectElement>('[aria-label="Type for Effort"]'),
    );

    type.value = 'number';
    type.dispatchEvent(new Event('change', { bubbles: true }));
    await flushMicrotasks();

    expect(refresh).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(log).toHaveBeenCalledExactlyOnceWith(
      '[abyss-tasks] Could not save project table settings',
      { cause: failure },
    );
  });

  it('retains sequential predefined-value edits without an enable control', async () => {
    const projects = buildDefaultProjectsSettings();
    projects.table.columns.push({ id: 'property:Priority', visible: true });
    projects.propertyDefinitions['property:Priority'] = {
      type: 'text',
      presetsEnabled: false,
      presets: [{ value: 'low', futurePresetOption: { exact: ['keep', 7] } }],
      futureDefinitionOption: { exact: ['keep', { nested: true }] },
    } as never;
    const saveStatic = vi.fn().mockResolvedValue(undefined);
    const container = document.body.createDiv();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog([{ name: 'Priority', type: 'text' }]),
      saveStatic,
      saveViewState: vi.fn().mockResolvedValue(undefined),
      refresh: vi.fn(),
    });
    expandProperty(container, 'property:Priority');
    const card = expectDefined(
      container.querySelector<HTMLElement>('[data-column-id="property:Priority"]'),
    );
    expect(
      card.querySelector<HTMLInputElement>('[aria-label="Use predefined values for Priority"]'),
    ).toBeNull();
    const value = expectDefined(card.querySelector<HTMLInputElement>('.abyss-project-value-raw'));
    const displayName = expectDefined(
      card.querySelector<HTMLInputElement>('.abyss-project-value-alias'),
    );
    const color = expectDefined(card.querySelector<HTMLInputElement>('.abyss-project-value-color'));
    const appearance = expectDefined(
      card.querySelector<HTMLSelectElement>('.abyss-project-value-appearance'),
    );
    expect(appearance.classList.contains('dropdown')).toBe(true);
    expect(Array.from(appearance.options).map(({ value }) => value)).toEqual([
      'badge',
      'text',
      'dot',
    ]);

    value.value = 'high';
    value.dispatchEvent(new Event('change', { bubbles: true }));
    displayName.value = 'High';
    displayName.dispatchEvent(new Event('change', { bubbles: true }));
    color.value = '#112233';
    color.dispatchEvent(new Event('change', { bubbles: true }));
    appearance.value = 'dot';
    appearance.dispatchEvent(new Event('change', { bubbles: true }));
    value.value = 'urgent';
    value.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();

    expect(projects.propertyDefinitions['property:Priority']).toEqual({
      type: 'text',
      presetsEnabled: false,
      presets: [
        {
          value: 'urgent',
          displayName: 'High',
          color: '#112233',
          display: 'dot',
          futurePresetOption: { exact: ['keep', 7] },
        },
      ],
      futureDefinitionOption: { exact: ['keep', { nested: true }] },
    });
    expect(saveStatic).toHaveBeenCalledTimes(5);
  });

  it('reorders preset suggestions and keeps moved-row edits bound to runtime identity', async () => {
    const projects = buildDefaultProjectsSettings();
    projects.table.columns.push({ id: 'property:Priority', visible: true });
    const definition = {
      type: 'text',
      presets: [
        { value: 'A', future: { rank: 1 } },
        { value: 'B', future: { rank: 2 } },
        { value: 'C', future: { rank: 3 } },
        { value: ['legacy'], display: 'future-display', future: { rank: 4 } },
      ],
    } as unknown as ProjectPropertyDefinition;
    projects.propertyDefinitions['property:Priority'] = definition;
    const saveStatic = vi.fn().mockResolvedValue(undefined);
    const refresh = vi.fn();
    const container = document.body.createDiv();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog([{ name: 'Priority', type: 'text' }]),
      saveStatic,
      saveViewState: vi.fn().mockResolvedValue(undefined),
      refresh,
    });
    expandProperty(container, 'property:Priority');
    const rows = Array.from(container.querySelectorAll<HTMLElement>('.abyss-project-value-row'));

    const moved = expectDefined(rows[2]);
    const movedValue = expectDefined(
      moved.querySelector<HTMLInputElement>('.abyss-project-value-raw'),
    );
    dragValueRow(moved, expectDefined(rows[0]));

    expect((definition.presets as Array<{ value: unknown }>).map(({ value }) => value)).toEqual([
      'C',
      'A',
      'B',
      ['legacy'],
    ]);
    expect(compatibleProjectPropertyPresets(definition).map(({ value }) => value)).toEqual([
      'C',
      'A',
      'B',
    ]);
    expect(
      Array.from(
        container.querySelectorAll<HTMLInputElement>('.abyss-project-value-raw'),
        ({ value }) => value,
      ),
    ).toEqual(['C', 'A', 'B', '']);
    const reorderedRows = Array.from(
      container.querySelectorAll<HTMLElement>('.abyss-project-value-row'),
    );
    expect(reorderedRows[0]).toBe(moved);
    expect(expectDefined(reorderedRows[0]).querySelector('.abyss-project-value-raw')).toBe(
      movedValue,
    );
    expect(movedValue.dataset['settingsFocusKey']).toBe('value');
    reorderedRows.forEach((row, index) => {
      expectPresetRowLabel(row, `Priority preset ${index + 1}`);
    });

    const alias = expectDefined(
      moved.querySelector<HTMLInputElement>('.abyss-project-value-alias'),
    );
    alias.value = 'See';
    alias.dispatchEvent(new Event('change', { bubbles: true }));
    expectDefined(
      expectDefined(rows[1]).querySelector<HTMLButtonElement>('.abyss-project-value-remove'),
    ).click();
    await settle();

    expect(definition.presets).toEqual([
      { value: 'C', displayName: 'See', future: { rank: 3 } },
      { value: 'A', future: { rank: 1 } },
      { value: ['legacy'], display: 'future-display', future: { rank: 4 } },
    ]);
    expect(saveStatic).toHaveBeenCalledTimes(3);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('preserves malformed preset values during presentation-only edits', async () => {
    const projects = buildDefaultProjectsSettings();
    projects.table.columns.push({ id: 'property:Priority', visible: true });
    const definition = {
      type: 'text',
      presets: [
        { value: null, future: { kind: 'null' } },
        { displayName: 'Missing value', future: { kind: 'missing' } },
        { value: ['legacy'], future: { kind: 'unknown' } },
        'malformed preset',
      ],
    } as unknown as ProjectPropertyDefinition;
    projects.propertyDefinitions['property:Priority'] = definition;
    const saveStatic = vi.fn().mockResolvedValue(undefined);
    const container = document.body.createDiv();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog([{ name: 'Priority', type: 'text' }]),
      saveStatic,
      saveViewState: vi.fn().mockResolvedValue(undefined),
      refresh: vi.fn(),
    });
    expandProperty(container, 'property:Priority');
    const rows = Array.from(container.querySelectorAll<HTMLElement>('.abyss-project-value-row'));

    const nullAlias = expectDefined(
      expectDefined(rows[0]).querySelector<HTMLInputElement>('.abyss-project-value-alias'),
    );
    nullAlias.value = 'Null value';
    nullAlias.dispatchEvent(new Event('change', { bubbles: true }));
    const missingColor = expectDefined(
      expectDefined(rows[1]).querySelector<HTMLInputElement>('.abyss-project-value-color'),
    );
    missingColor.value = '#112233';
    missingColor.dispatchEvent(new Event('change', { bubbles: true }));
    const unknownAppearance = expectDefined(
      expectDefined(rows[2]).querySelector<HTMLSelectElement>('.abyss-project-value-appearance'),
    );
    unknownAppearance.value = 'dot';
    unknownAppearance.dispatchEvent(new Event('change', { bubbles: true }));
    const malformedAlias = expectDefined(
      expectDefined(rows[3]).querySelector<HTMLInputElement>('.abyss-project-value-alias'),
    );
    malformedAlias.value = 'Ignored alias';
    malformedAlias.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();

    expect(definition.presets).toEqual([
      { value: null, displayName: 'Null value', future: { kind: 'null' } },
      { displayName: 'Missing value', color: '#112233', future: { kind: 'missing' } },
      { value: ['legacy'], display: 'dot', future: { kind: 'unknown' } },
      'malformed preset',
    ]);
  });

  it('persists a newly added predefined value before it is edited', async () => {
    const projects = buildDefaultProjectsSettings();
    projects.table.columns.push({ id: 'property:Budget', visible: true });
    projects.propertyDefinitions['property:Budget'] = {
      type: 'number',
      presets: [],
    };
    const saveStatic = vi.fn().mockResolvedValue(undefined);
    const container = document.body.createDiv();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog(),
      saveStatic,
      saveViewState: vi.fn().mockResolvedValue(undefined),
      refresh: vi.fn(),
    });
    expandProperty(container, 'property:Budget');

    expectDefined(container.querySelector<HTMLButtonElement>('.abyss-project-preset-add')).click();
    await settle();

    expect(expectDefined(projects.propertyDefinitions['property:Budget']).presets).toEqual([
      { value: 0 },
    ]);
    expect(saveStatic).toHaveBeenCalledOnce();
  });

  it('saves schema before view state for Add and Remove', async () => {
    const projects = buildDefaultProjectsSettings();
    const order: string[] = [];
    const saveStatic = vi.fn(async () => {
      order.push('static');
    });
    const saveViewState = vi.fn(async () => {
      order.push('view');
    });
    const container = document.body.createDiv();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog([{ name: 'Budget', type: 'number' }]),
      saveStatic,
      saveViewState,
      renderStatusSettings: () => {},
      refresh: vi.fn(),
    });
    const input = expectDefined(
      container.querySelector<HTMLInputElement>('.abyss-project-column-add-input'),
    );
    input.value = 'Budget';
    expectDefined(container.querySelector<HTMLButtonElement>('.abyss-project-column-add')).click();
    await settle();

    expect(order).toEqual(['static', 'view']);
    expect(projects.propertyDefinitions['property:Budget']).toEqual({ type: 'number' });
    const added = projects.table.columns.find(({ id }) => id === 'property:Budget');
    expect(added).toBeDefined();

    const renderedAgain = document.body.createDiv();
    renderProjectTableSettings({
      app: new App(),
      container: renderedAgain,
      projects,
      catalog: catalog([{ name: 'Budget', type: 'number' }]),
      saveStatic,
      saveViewState,
      renderStatusSettings: () => {},
      refresh: vi.fn(),
    });
    expectDefined(
      renderedAgain.querySelector<HTMLButtonElement>(
        '[data-column-id="property:Budget"] [aria-label="Remove Budget property"]',
      ),
    ).click();
    await settle();

    expect(projects.table.columns.some(({ id }) => id === 'property:Budget')).toBe(false);
    expect(projects.propertyDefinitions['property:Budget']).toBeUndefined();
    expect(order).toEqual(['static', 'view', 'static', 'view']);
  });

  it('does not save view state when the definition save for a new column fails', async () => {
    const projects = buildDefaultProjectsSettings();
    const failure = new Error('static unavailable');
    const saveStatic = vi.fn().mockRejectedValue(failure);
    const saveViewState = vi.fn().mockResolvedValue(undefined);
    const container = document.body.createDiv();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog([{ name: 'Budget', type: 'number' }]),
      saveStatic,
      saveViewState,
      renderStatusSettings: () => {},
      refresh: vi.fn(),
    });
    const input = expectDefined(
      container.querySelector<HTMLInputElement>('.abyss-project-column-add-input'),
    );
    input.value = 'Budget';
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expectDefined(container.querySelector<HTMLButtonElement>('.abyss-project-column-add')).click();
    await settle();

    expect(saveStatic).toHaveBeenCalledOnce();
    expect(saveViewState).not.toHaveBeenCalled();
    expect(projects.propertyDefinitions['property:Budget']).toEqual({ type: 'number' });
    expect(projects.table.columns.some(({ id }) => id === 'property:Budget')).toBe(true);
    expect(log).toHaveBeenCalledExactlyOnceWith('[abyss-tasks] Could not add project property', {
      cause: failure,
    });
  });

  it('persists Show description through the view-state channel outside column rows', async () => {
    const projects = buildDefaultProjectsSettings();
    const saveViewState = vi.fn().mockResolvedValue(undefined);
    const container = document.body.createDiv();
    let nativeToggle: ObsidianModule.ToggleComponent | undefined;
    const addToggle = methodOf(Setting.prototype, 'addToggle');
    vi.spyOn(Setting.prototype, 'addToggle').mockImplementation(function (this: Setting, callback) {
      return addToggle.call(this, (toggle) => {
        callback(toggle);
        nativeToggle = toggle;
      });
    });
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog([{ name: 'description', type: 'text' }]),
      saveStatic: vi.fn().mockResolvedValue(undefined),
      saveViewState,
      refresh: vi.fn(),
    });
    const toggle = expectDefined(
      container.querySelector<HTMLElement>('.abyss-project-show-description'),
    );

    expect(toggle.tagName).not.toBe('INPUT');
    expect(toggle.getAttribute('aria-label')).toBe('Show project descriptions');
    expect(toggle.classList.contains('is-enabled')).toBe(true);
    expect(container.querySelector('[data-column-id="description"]')).toBeNull();
    expectDefined(nativeToggle).onClick();
    await settle();

    expect(projects.table.showDescription).toBe(false);
    expect(toggle.classList.contains('is-enabled')).toBe(false);
    expect(saveViewState).toHaveBeenCalledOnce();
  });

  it('selects native Start and End spelling for case-insensitive saved sources', () => {
    const projects = buildDefaultProjectsSettings();
    projects.startProperty = 'start';
    projects.endProperty = 'end';
    const container = document.body.createDiv();

    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog([
        { name: 'Start', type: 'date' },
        { name: 'End', type: 'date' },
      ]),
      saveStatic: vi.fn().mockResolvedValue(undefined),
      saveViewState: vi.fn().mockResolvedValue(undefined),
      refresh: vi.fn(),
    });
    expandProperty(container, 'start');
    expandProperty(container, 'end');

    expect(
      Array.from(
        container.querySelectorAll<HTMLSelectElement>('select:not([aria-label^="Alignment"])'),
      ).map((select) => select.value),
    ).toEqual(['Start', 'End']);
  });

  it('omits a sibling curated property from each date-source picker', () => {
    const projects = buildDefaultProjectsSettings();
    projects.startProperty = 'start';
    projects.endProperty = 'end';
    const save = vi.fn().mockResolvedValue(undefined);
    const container = document.body.createDiv();
    const dropdowns: DropdownComponent[] = [];
    const dropdownSpy = vi.spyOn(Setting.prototype, 'addDropdown').mockImplementation(function (
      this: Setting,
      callback,
    ) {
      const dropdown = new DropdownComponent(this.controlEl);
      this.components.push(dropdown);
      dropdowns.push(dropdown);
      callback(dropdown);
      return this;
    });

    try {
      renderProjectTableSettings({
        app: new App(),
        container,
        projects,
        catalog: catalog([
          { name: 'Start', type: 'date' },
          { name: 'End', type: 'date' },
        ]),
        saveStatic: save,
        saveViewState: save,
        refresh: vi.fn(),
      });
      expandProperty(container, 'start');
      expandProperty(container, 'end');

      expect(expectDefined(dropdowns[0]).getValue()).toBe('Start');
      expect(
        Array.from(expectDefined(dropdowns[0]).selectEl.options).map(({ value }) => value),
      ).not.toContain('End');
      expect(projects.startProperty).toBe('start');
      expect(projects.endProperty).toBe('end');
      expect(save).not.toHaveBeenCalled();
    } finally {
      dropdownSpy.mockRestore();
    }
  });

  it('does not offer description as a new curated date source', () => {
    const projects = buildDefaultProjectsSettings();
    const container = document.body.createDiv();
    const dropdowns: DropdownComponent[] = [];
    const dropdownSpy = vi.spyOn(Setting.prototype, 'addDropdown').mockImplementation(function (
      this: Setting,
      callback,
    ) {
      const dropdown = new DropdownComponent(this.controlEl);
      this.components.push(dropdown);
      dropdowns.push(dropdown);
      callback(dropdown);
      return this;
    });
    try {
      renderProjectTableSettings({
        app: new App(),
        container,
        projects,
        catalog: catalog([
          { name: 'start', type: 'date' },
          { name: 'end', type: 'date' },
          { name: 'description', type: 'date' },
        ]),
        saveStatic: vi.fn().mockResolvedValue(undefined),
        saveViewState: vi.fn().mockResolvedValue(undefined),
        refresh: vi.fn(),
      });
      expandProperty(container, 'start');

      expect(
        Array.from(expectDefined(dropdowns[0]).selectEl.options).map(({ value }) => value),
      ).not.toContain('description');
      expect(projects.startProperty).toBe('start');
    } finally {
      dropdownSpy.mockRestore();
    }
  });

  it('keeps Name first and visible while persisting hide and drag reorder changes', async () => {
    const projects = buildDefaultProjectsSettings();
    const saveStatic = vi.fn().mockResolvedValue(undefined);
    const saveViewState = vi.fn().mockResolvedValue(undefined);
    const container = document.body.createDiv();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog(),
      saveStatic,
      saveViewState,
      refresh: vi.fn(),
    });

    const nameRow = expectDefined(container.querySelector<HTMLElement>('[data-column-id="name"]'));
    const nameToggle = expectDefined(
      nameRow.querySelector<HTMLInputElement>('input[type="checkbox"]'),
    );
    expect(nameToggle.checked).toBe(true);
    expect(nameToggle.disabled).toBe(true);

    const statusRow = expectDefined(
      container.querySelector<HTMLElement>('[data-column-id="status"]'),
    );
    const statusToggle = expectDefined(
      statusRow.querySelector<HTMLInputElement>('input[type="checkbox"]'),
    );
    statusToggle.click();
    const startRow = expectDefined(
      container.querySelector<HTMLElement>('[data-column-id="start"]'),
    );
    dragColumn(statusRow, startRow);
    await settle();

    expect(projects.table.columns.find(({ id }) => id === 'status')?.visible).toBe(false);
    expect(projects.table.columns.map(({ id }) => id).slice(0, 4)).toEqual([
      'name',
      'progress',
      'tracked',
      'start',
    ]);
    expect(saveStatic).not.toHaveBeenCalled();
    expect(saveViewState).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[aria-label^="Move "]')).toBeNull();
    expect(statusRow.getAttribute('draggable')).toBe('true');
  });

  it('accepts protected-mode dragover by MIME type and keeps hover within the owning card', () => {
    const projects = buildDefaultProjectsSettings();
    const container = document.body.createDiv();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog(),
      saveStatic: vi.fn().mockResolvedValue(undefined),
      saveViewState: vi.fn().mockResolvedValue(undefined),
      refresh: vi.fn(),
    });
    const source = expectDefined(container.querySelector<HTMLElement>('[data-column-id="status"]'));
    const target = expectDefined(container.querySelector<HTMLElement>('[data-column-id="start"]'));
    const header = expectDefined(source.querySelector<HTMLElement>('.abyss-settings-card-header'));
    const targetHeader = expectDefined(
      target.querySelector<HTMLElement>('.abyss-settings-card-header'),
    );
    const targetChild = expectDefined(targetHeader.firstElementChild);
    const payloads = new Map<string, string>();
    let protectedMode = false;
    let effectAllowed = 'none';
    let dropEffect = 'none';
    const dataTransfer = {
      setData: (type: string, value: string) => payloads.set(type, value),
      getData: (type: string) => (protectedMode ? '' : (payloads.get(type) ?? '')),
      get types() {
        return [...payloads.keys()];
      },
      get effectAllowed() {
        return effectAllowed;
      },
      set effectAllowed(value: string) {
        effectAllowed = value;
      },
      get dropEffect() {
        return dropEffect;
      },
      set dropEffect(value: string) {
        dropEffect = value;
      },
    };
    const dispatch = (element: Element, type: string, relatedTarget?: EventTarget): Event => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
      if (relatedTarget !== undefined)
        Object.defineProperty(event, 'relatedTarget', { value: relatedTarget });
      element.dispatchEvent(event);
      return event;
    };

    const label = expectDefined(
      source.querySelector<HTMLInputElement>('.abyss-project-column-label'),
    );
    const inputDrag = dispatch(label, 'dragstart');
    expect(inputDrag.defaultPrevented).toBe(true);
    expect(payloads).toEqual(new Map());

    dispatch(header, 'dragstart');
    expect(effectAllowed).toBe('move');
    protectedMode = true;
    const dragover = dispatch(targetChild, 'dragover');
    expect(dragover.defaultPrevented).toBe(true);
    expect(dropEffect).toBe('move');
    expect(target.hasClass('abyss-drag-over')).toBe(true);

    dispatch(targetChild, 'dragleave', targetHeader);
    expect(target.hasClass('abyss-drag-over')).toBe(true);

    dispatch(targetChild, 'dragleave', container);
    expect(target.hasClass('abyss-drag-over')).toBe(false);
    dispatch(header, 'dragend');
    expect(source.hasClass('abyss-dragging')).toBe(false);
  });

  it('keeps rendered and persisted column order equal for downward, upward, and adjacent drops', async () => {
    const projects = buildDefaultProjectsSettings();
    const container = document.body.createDiv();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog(),
      saveStatic: vi.fn().mockResolvedValue(undefined),
      saveViewState: vi.fn().mockResolvedValue(undefined),
      refresh: vi.fn(),
    });
    const card = (id: string): HTMLElement =>
      expectDefined(container.querySelector<HTMLElement>(`[data-column-id="${id}"]`));
    const renderedOrder = (): string[] =>
      Array.from(container.querySelectorAll<HTMLElement>('[data-column-id]'), (row) =>
        expectDefined(row.dataset['columnId']),
      );
    const expectMatchingOrder = (): void => {
      expect(renderedOrder()).toEqual(projects.table.columns.map(({ id }) => id));
    };

    dragColumn(card('status'), card('end'));
    await settle();
    expectMatchingOrder();

    dragColumn(card('status'), card('progress'));
    await settle();
    expectMatchingOrder();

    dragColumn(card('status'), card('progress'));
    await settle();
    expectMatchingOrder();
  });

  it('persists curated date sources through the static settings channel', async () => {
    const projects = buildDefaultProjectsSettings();
    const saveStatic = vi.fn().mockResolvedValue(undefined);
    const saveViewState = vi.fn().mockResolvedValue(undefined);
    const container = document.body.createDiv();
    const dropdowns: DropdownComponent[] = [];
    const dropdownSpy = vi.spyOn(Setting.prototype, 'addDropdown').mockImplementation(function (
      this: Setting,
      callback,
    ) {
      const dropdown = new DropdownComponent(this.controlEl);
      this.components.push(dropdown);
      dropdowns.push(dropdown);
      callback(dropdown);
      return this;
    });
    try {
      renderProjectTableSettings({
        app: new App(),
        container,
        projects,
        catalog: catalog([
          { name: 'Start', type: 'date' },
          { name: 'Kickoff', type: 'date' },
          { name: 'End', type: 'date' },
        ]),
        saveStatic,
        saveViewState,
        refresh: vi.fn(),
      });
      expandProperty(container, 'start');

      editSettingControl(expectDefined(dropdowns[0]).selectEl, 'Kickoff');
      await settle();

      expect(projects.startProperty).toBe('Kickoff');
      expect(saveStatic).toHaveBeenCalledOnce();
      expect(saveViewState).not.toHaveBeenCalled();
    } finally {
      dropdownSpy.mockRestore();
    }
  });

  it('shows exactly one Notice when a curated date source static save fails', async () => {
    const projects = buildDefaultProjectsSettings();
    const failure = new Error('disk full');
    const saveStatic = vi.fn().mockRejectedValue(failure);
    const saveViewState = vi.fn().mockResolvedValue(undefined);
    const container = document.body.createDiv();
    const dropdowns: DropdownComponent[] = [];
    const dropdownSpy = vi.spyOn(Setting.prototype, 'addDropdown').mockImplementation(function (
      this: Setting,
      callback,
    ) {
      const dropdown = new DropdownComponent(this.controlEl);
      this.components.push(dropdown);
      dropdowns.push(dropdown);
      callback(dropdown);
      return this;
    });
    vi.mocked(Notice).mockClear();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      renderProjectTableSettings({
        app: new App(),
        container,
        projects,
        catalog: catalog([
          { name: 'Start', type: 'date' },
          { name: 'Kickoff', type: 'date' },
          { name: 'End', type: 'date' },
        ]),
        saveStatic,
        saveViewState,
        refresh: vi.fn(),
      });
      expandProperty(container, 'start');

      editSettingControl(expectDefined(dropdowns[0]).selectEl, 'Kickoff');
      await settle();

      expect(saveStatic).toHaveBeenCalledOnce();
      expect(saveViewState).not.toHaveBeenCalled();
      expect(Notice).toHaveBeenCalledOnce();
      expect((vi.mocked(Notice).mock.calls[0]?.[0] as DocumentFragment).textContent).toContain(
        'Could not save project table settings: disk full. Changes are kept in this session.',
      );
    } finally {
      dropdownSpy.mockRestore();
    }
    expect(log).toHaveBeenCalledExactlyOnceWith(
      '[abyss-tasks] Could not save project table settings',
      { cause: failure },
    );
  });

  it('offers a retry for a failed view-state save', async () => {
    const projects = buildDefaultProjectsSettings();
    const failure = new Error('state unavailable');
    const saveViewState = vi.fn().mockRejectedValue(failure);
    const container = document.body.createDiv();
    vi.mocked(Notice).mockClear();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog(),
      saveStatic: vi.fn().mockResolvedValue(undefined),
      saveViewState,
      refresh: vi.fn(),
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    expectDefined(
      container.querySelector<HTMLInputElement>('[data-column-id="status"] input[type="checkbox"]'),
    ).click();
    await settle();

    expect(saveViewState).toHaveBeenCalledOnce();
    expect(Notice).toHaveBeenCalledOnce();
    expect(
      (vi.mocked(Notice).mock.calls[0]?.[0] as DocumentFragment).querySelector('button'),
    ).not.toBeNull();
    expect(log).toHaveBeenCalledExactlyOnceWith(
      '[abyss-tasks] Could not save project table settings',
      { cause: failure },
    );
  });

  it('keeps a failed column addition once and retries the current draft', async () => {
    const projects = buildDefaultProjectsSettings();
    const failure = new Error('state unavailable');
    const saveViewState = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(undefined);
    const container = document.body.createDiv();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog(),
      saveStatic: vi.fn().mockResolvedValue(undefined),
      saveViewState,
      refresh: vi.fn(),
    });
    const input = expectDefined(
      container.querySelector<HTMLInputElement>('.abyss-project-column-add-input'),
    );
    input.value = 'Budget';
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    expectDefined(container.querySelector<HTMLButtonElement>('.abyss-project-column-add')).click();
    await settle();

    expect(projects.table.columns.filter(({ id }) => id === 'property:Budget')).toHaveLength(1);
    const noticeContent = vi.mocked(Notice).mock.calls[0]?.[0] as DocumentFragment;
    expectDefined(noticeContent.querySelector('button')).click();
    await settle();
    expect(saveViewState).toHaveBeenCalledTimes(2);
    expect(projects.table.columns.filter(({ id }) => id === 'property:Budget')).toHaveLength(1);
    expect(log).toHaveBeenCalledExactlyOnceWith('[abyss-tasks] Could not add project property', {
      cause: failure,
    });
  });

  it('changes a display label without changing the custom property source key', async () => {
    const projects = buildDefaultProjectsSettings();
    projects.table.columns.push({ id: 'property:Budget', visible: true });
    const save = vi.fn().mockResolvedValue(undefined);
    const container = document.body.createDiv();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog(),
      saveStatic: save,
      saveViewState: save,
      refresh: vi.fn(),
    });
    const row = expectDefined(
      container.querySelector<HTMLElement>('[data-column-id="property:Budget"]'),
    );
    expect(row.textContent).toContain('Budget');
    const label = expectDefined(row.querySelector<HTMLInputElement>('.abyss-project-column-label'));
    label.value = 'Cost';
    label.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();

    expect(expectDefined(projects.table.columns[projects.table.columns.length - 1])).toEqual({
      id: 'property:Budget',
      label: 'Cost',
      visible: true,
    });
    expect(save).toHaveBeenCalledOnce();
  });

  it('separates source hints from display defaults and marks all curated rows as required', () => {
    const projects = buildDefaultProjectsSettings();
    projects.table.columns.push({ id: 'property:Budget', visible: true });
    const container = document.body.createDiv();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog(),
      saveStatic: vi.fn().mockResolvedValue(undefined),
      saveViewState: vi.fn().mockResolvedValue(undefined),
      refresh: vi.fn(),
    });

    expect(
      Array.from(container.querySelectorAll('.abyss-project-column-settings-header > *')).map(
        (element) => element.textContent,
      ),
    ).toEqual(['', 'Source', 'Display name', 'Show', '', '']);
    const rows = Array.from(
      container.querySelectorAll<HTMLElement>('.abyss-project-column-setting'),
    );
    expect(
      rows.every(
        (row) =>
          expectDefined(row.querySelector('.abyss-settings-card-header')).children.length === 6,
      ),
    ).toBe(true);
    expect(
      rows.every((row) =>
        Array.from(row.querySelectorAll<HTMLButtonElement>('button')).every((button) =>
          button.hasClass('clickable-icon'),
        ),
      ),
    ).toBe(true);
    expect(container.querySelector('[data-column-id="name"]')?.textContent).toContain('Filename');
    expect(
      container.querySelector('[data-column-id="name"] .abyss-project-column-source-badge'),
    ).toBeNull();
    expect(container.querySelector('[data-column-id="progress"]')?.textContent).toContain('Tasks');
    const curated = ['name', 'status', 'progress', 'tracked', 'start', 'end'];
    expect(
      curated.map(
        (id) =>
          expectDefined(
            container.querySelector<HTMLInputElement>(
              `[data-column-id="${id}"] .abyss-project-column-label`,
            ),
          ).placeholder,
      ),
    ).toEqual(['Name', 'Status', 'Progress', 'Time', 'Start', 'End']);
    expect(container.querySelectorAll('.abyss-project-column-required')).toHaveLength(6);
    expect(container.querySelector('.abyss-project-column-width')).toBeNull();
    expect(
      container.querySelector('[data-column-id="progress"] .abyss-project-column-auto')
        ?.textContent,
    ).toBe('Auto');
    expect(container.querySelector('[data-column-id="tracked"]')?.textContent).toContain(
      'Time entries',
    );
    expect(
      container.querySelector('[data-column-id="tracked"] .abyss-project-column-auto')?.textContent,
    ).toBe('Auto');
    expect(container.querySelectorAll('.abyss-settings-card-grip')).toHaveLength(
      projects.table.columns.length,
    );
    expect(container.querySelector('[data-column-id="property:Budget"] .mod-warning')).toBeNull();
  });

  it('adds a suggested property once and removes only its column preference', async () => {
    const projects = buildDefaultProjectsSettings();
    const save = vi.fn().mockResolvedValue(undefined);
    const refresh = vi.fn();
    const container = document.body.createDiv();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog(),
      saveStatic: save,
      saveViewState: save,
      refresh,
    });
    const input = expectDefined(
      container.querySelector<HTMLInputElement>('.abyss-project-column-add-input'),
    );
    const add = expectDefined(
      container.querySelector<HTMLButtonElement>('.abyss-project-column-add'),
    );
    input.value = 'budget';
    add.click();
    add.click();
    await settle();

    expect(projects.table.columns.filter(({ id }) => id === 'property:Budget')).toHaveLength(1);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('rejects curated metadata sources while leaving ordinary Tags available', () => {
    const projects = buildDefaultProjectsSettings();
    const properties: readonly ProjectPropertyInfo[] = [
      { name: 'Start', type: 'date' },
      { name: 'END', type: 'date' },
      { name: 'STATUS', type: 'text' },
      { name: 'Tags', type: 'tags' },
      { name: 'Budget', type: 'number' },
    ];

    expect(
      properties
        .slice(0, 3)
        .map(({ name }) => addProjectPropertyColumn(projects, properties, name)),
    ).toEqual(['reserved', 'reserved', 'reserved']);
    expect(addProjectPropertyColumn(projects, properties, 'Tags')).toBe('added');
    expect(addProjectPropertyColumn(projects, properties, 'Budget')).toBe('added');
    expect(projects.table.columns.filter(({ id }) => id.startsWith('property:'))).toEqual([
      { id: 'property:Tags', visible: true },
      { id: 'property:Budget', visible: true },
    ]);
  });

  it('shows an explicit message when a typed reserved property is entered manually', () => {
    const projects = buildDefaultProjectsSettings();
    const container = document.body.createDiv();
    renderProjectTableSettings({
      app: new App(),
      container,
      projects,
      catalog: catalog([
        { name: 'Start', type: 'date' },
        { name: 'Budget', type: 'number' },
      ]),
      saveStatic: vi.fn().mockResolvedValue(undefined),
      saveViewState: vi.fn().mockResolvedValue(undefined),
      refresh: vi.fn(),
    });
    const input = expectDefined(
      container.querySelector<HTMLInputElement>('.abyss-project-column-add-input'),
    );
    input.value = 'start';
    expectDefined(container.querySelector<HTMLButtonElement>('.abyss-project-column-add')).click();

    expect(container.querySelector('.abyss-project-table-settings-error')?.textContent).toContain(
      'reserved',
    );
    expect(projects.table.columns.some(({ id }) => id === 'property:Start')).toBe(false);
  });

  it.each(['composing', 'legacy'] as const)(
    'leaves an IME-owned Enter in the add-property field to the IME (%s)',
    (ime) => {
      const projects = buildDefaultProjectsSettings();
      const container = document.body.createDiv();
      try {
        renderProjectTableSettings({
          app: new App(),
          container,
          projects,
          catalog: { ...catalog([]), list: () => null },
          saveStatic: async () => {},
          saveViewState: async () => {},
          refresh: vi.fn(),
        });
        const input = expectDefined(
          container.querySelector<HTMLInputElement>('.abyss-project-column-add-input'),
        );
        input.value = 'Novel';

        const enter = dispatchImeKey(input, 'Enter', ime);

        // Checking only `isComposing` lets a legacy keyCode 229 Enter add the half-composed name.
        expect(enter.defaultPrevented).toBe(false);
        expect(projects.propertyDefinitions['property:Novel']).toBeUndefined();
      } finally {
        container.remove();
      }
    },
  );
});
