import { Component, Notice, setIcon, Setting, type App } from 'obsidian';
import { uiFragment, uiText } from '../languages/messages';
import type { ProjectPropertyCatalog } from '../projects/ObsidianProjectProperties';
import type {
  ProjectColumn,
  ProjectColumnAlignment,
  ProjectPropertyInfo,
  ProjectTableSettings,
} from '../projects/projectFields';
import { buildProjectFieldCatalog, isReservedProjectProperty } from '../projects/projectFields';
import { buildDefaultProjectKanbanSettings } from '../projects/projectKanbanSettings';
import type { ProjectPropertyDefinition } from '../projects/projectPropertyDefinitions';
import {
  hasAuthoritativeProjectPropertyDefinitions,
  isProjectPropertyDefinition,
  PROJECT_PROPERTY_DEFINITIONS_VERSION,
  setProjectPropertyDefinitionType,
} from '../projects/projectPropertyDefinitions';
import { sameProjectPropertyName } from '../projects/projectPropertyNames';
import { buildDefaultProjectTableSettings } from '../projects/projectTableSettings';
import { buildDefaultProjectTimelineSettings } from '../projects/projectTimelineSettings';
import { isImeOwnedEvent } from '../ui/ime';
import { ProjectPropertySuggest } from '../ui/ProjectPropertySuggest';
import { renderProjectPropertyOptions } from './projectPropertyOptions';
import { renderSettingsCard } from './settingsCard';
import { saveSettingsDraft } from './settingsSaveFailure';
import type { SettingsValueCommitRegistrar } from './settingsValueCommit';
import type { ProjectsSettings } from './types';

export interface RenderProjectTableSettingsOptions {
  readonly app: App;
  readonly container: HTMLElement;
  readonly projects: ProjectsSettings;
  readonly catalog: ProjectPropertyCatalog;
  readonly saveStatic: () => Promise<void>;
  readonly saveViewState: () => Promise<void>;
  readonly renderStatusSettings?: (container: HTMLElement, sourceChanged: () => void) => void;
  readonly expandedCards?: Set<string>;
  readonly refresh: (focusCardId?: string) => void;
  readonly valueCommit?: SettingsValueCommitRegistrar;
}

const CURATED_LABELS: Readonly<Record<string, string>> = {
  get name() {
    return uiText('name');
  },
  get status() {
    return uiText('status');
  },
  get progress() {
    return uiText('progress');
  },
  get tracked() {
    return uiText('time');
  },
  get start() {
    return uiText('start');
  },
  get end() {
    return uiText('end');
  },
};

function sourceProperty(column: ProjectColumn): string | undefined {
  return column.id.startsWith('property:') ? column.id.slice('property:'.length) : undefined;
}

function projectColumnDisplayLabel(column: ProjectColumn): string {
  return column.label ?? sourceProperty(column) ?? CURATED_LABELS[column.id] ?? column.id;
}

const expandedPropertyCards = new WeakMap<ProjectsSettings, Set<string>>();

function propertyCardsFor(projects: ProjectsSettings): Set<string> {
  const existing = expandedPropertyCards.get(projects);
  if (existing !== undefined) return existing;
  const created = new Set<string>();
  expandedPropertyCards.set(projects, created);
  return created;
}

function definitionEntry(
  projects: ProjectsSettings,
  fieldId: string,
): { key: string; value: ProjectPropertyDefinition } | undefined {
  const key = Object.keys(projects.propertyDefinitions).find((candidate) =>
    sameProjectPropertyName(candidate, fieldId),
  );
  if (key === undefined) return undefined;
  const value: unknown = projects.propertyDefinitions[key];
  return isProjectPropertyDefinition(value) ? { key, value } : undefined;
}

export function setProjectColumnAlignment(
  settings: ProjectTableSettings,
  columnId: string,
  alignment: ProjectColumnAlignment | undefined,
): boolean {
  const column = settings.columns.find(({ id }) => id === columnId);
  if (column === undefined) return false;
  if (alignment === undefined || alignment === 'left') delete column.alignment;
  else column.alignment = alignment;
  return true;
}

function projectColumnSourceLabel(projects: ProjectsSettings, column: ProjectColumn): string {
  if (column.id === 'name') return uiText('filename');
  if (column.id === 'progress') return uiText('tasks');
  if (column.id === 'tracked') return uiText('timeEntries');
  if (column.id === 'status') return projects.statusProperty;
  if (column.id === 'start') return projects.startProperty;
  if (column.id === 'end') return projects.endProperty;
  return sourceProperty(column) ?? column.id;
}

export function enforceProjectTableColumnInvariants(settings: ProjectTableSettings): void {
  const nameIndex = settings.columns.findIndex(({ id }) => id === 'name');
  if (nameIndex < 0) settings.columns.unshift({ id: 'name', visible: true });
  else {
    const name = settings.columns.splice(nameIndex, 1)[0];
    if (name !== undefined) {
      name.visible = true;
      settings.columns.unshift(name);
    }
  }
}

export function setProjectColumnLabel(
  settings: ProjectTableSettings,
  columnId: string,
  label: string,
): boolean {
  const column = settings.columns.find(({ id }) => id === columnId);
  if (column === undefined) return false;
  const normalized = label.trim();
  if (normalized.length === 0 || normalized === projectColumnDisplayLabel(column))
    delete column.label;
  else column.label = normalized;
  return true;
}

export function setProjectColumnVisibility(
  settings: ProjectTableSettings,
  columnId: string,
  visible: boolean,
): boolean {
  const column = settings.columns.find(({ id }) => id === columnId);
  if (column === undefined) return false;
  column.visible = column.id === 'name' ? true : visible;
  enforceProjectTableColumnInvariants(settings);
  return true;
}

export function setProjectColumnWidth(
  settings: ProjectTableSettings,
  columnId: string,
  width: number | undefined,
): boolean {
  const column = settings.columns.find(({ id }) => id === columnId);
  if (column === undefined || (width !== undefined && (!Number.isFinite(width) || width <= 0))) {
    return false;
  }
  if (width === undefined) delete column.width;
  else column.width = width;
  return true;
}

export function moveProjectColumn(
  settings: ProjectTableSettings,
  columnId: string,
  targetId: string,
): boolean {
  enforceProjectTableColumnInvariants(settings);
  const index = settings.columns.findIndex(({ id }) => id === columnId);
  const target = settings.columns.findIndex(({ id }) => id === targetId);
  if (index <= 0 || target <= 0 || index === target) return false;
  const [column] = settings.columns.splice(index, 1);
  if (column === undefined) return false;
  settings.columns.splice(target, 0, column);
  return true;
}

function schemaEditable(projects: ProjectsSettings): boolean {
  return (
    projects.propertyDefinitionsVersion === undefined ||
    hasAuthoritativeProjectPropertyDefinitions(projects)
  );
}

function showAddedProperty(table: ProjectTableSettings, fieldId: string): void {
  const existing = table.columns.find(({ id }) => sameProjectPropertyName(id, fieldId));
  if (existing === undefined) table.columns.push({ id: fieldId, visible: true });
  else existing.visible = true;
  enforceProjectTableColumnInvariants(table);
}

function suggestedPropertyType(
  name: string,
  info: ProjectPropertyInfo | undefined,
): ProjectPropertyDefinition['type'] {
  return sameProjectPropertyName(name, 'tags') ? 'tags' : (info?.type ?? 'text');
}

export function addProjectPropertyColumn(
  projects: ProjectsSettings,
  properties: readonly ProjectPropertyInfo[],
  property: string,
): 'added' | 'duplicate' | 'reserved' | 'unsupported' | 'missing' {
  if (!schemaEditable(projects)) return 'unsupported';
  const entered = property.trim();
  if (entered.length === 0) return 'missing';
  const info = properties.find(({ name }) => sameProjectPropertyName(name, entered));
  const name = info?.name ?? entered;
  if (isReservedProjectProperty(projects, name)) return 'reserved';
  const fieldId = `property:${name}`;
  if (
    Object.keys(projects.propertyDefinitions).some((key) => sameProjectPropertyName(key, fieldId))
  )
    return 'duplicate';
  const type = suggestedPropertyType(name, info);
  if (type === 'tags' && !sameProjectPropertyName(name, 'tags')) return 'unsupported';
  projects.propertyDefinitions[fieldId] = { type };
  projects.propertyDefinitionsVersion = PROJECT_PROPERTY_DEFINITIONS_VERSION;
  showAddedProperty(projects.table, fieldId);
  return 'added';
}

/** Removes the schema identity and its known presentation references from this draft. */
export function removeConfiguredProjectProperty(
  projects: ProjectsSettings,
  fieldId: string,
): boolean {
  if (!schemaEditable(projects) || !fieldId.startsWith('property:')) return false;
  const matches = Object.keys(projects.propertyDefinitions).filter((key) =>
    sameProjectPropertyName(key, fieldId),
  );
  const key = matches[0];
  if (matches.length !== 1 || key?.startsWith('property:') !== true) return false;
  delete projects.propertyDefinitions[key];
  projects.propertyDefinitionsVersion = PROJECT_PROPERTY_DEFINITIONS_VERSION;
  const matchesId = (id: string): boolean => sameProjectPropertyName(id, key);
  const cleanSortAndGroup = (
    view: Pick<ProjectTableSettings, 'groupBy' | 'sortBy'>,
    defaults: Pick<ProjectTableSettings, 'groupBy' | 'sortBy'>,
  ): void => {
    if (matchesId(view.groupBy)) view.groupBy = defaults.groupBy;
    if (matchesId(view.sortBy.field)) view.sortBy = { ...defaults.sortBy };
  };
  projects.table.columns = projects.table.columns.filter(({ id }) => !matchesId(id));
  cleanSortAndGroup(projects.table, buildDefaultProjectTableSettings());
  if (projects.kanban !== undefined) {
    projects.kanban.fields = projects.kanban.fields.filter(({ id }) => !matchesId(id));
    cleanSortAndGroup(projects.kanban, buildDefaultProjectKanbanSettings(projects.table));
  }
  if (projects.timeline !== undefined) {
    if (projects.timeline.fields !== undefined)
      projects.timeline.fields = projects.timeline.fields.filter(({ id }) => !matchesId(id));
    cleanSortAndGroup(projects.timeline, buildDefaultProjectTimelineSettings(projects.table));
  }
  return true;
}

interface ColumnRowContext {
  readonly host: HTMLElement;
  readonly column: ProjectColumn;
  readonly options: RenderProjectTableSettingsOptions;
  readonly persist: ProjectTablePersist;
  readonly persistStatic: ProjectTablePersist;
  readonly sourceRefreshes: Array<() => void>;
  readonly sourceChanged: () => void;
}

interface ColumnRenderContext extends ColumnRowContext {
  readonly source: string;
  readonly display: string;
  readonly cardId: string;
  readonly expanded: Set<string>;
}

type ProjectTablePersist = (refresh?: boolean) => void;

function createRemoveColumnAction(
  row: HTMLElement,
  label: string,
  onClick: () => void,
  disabled: boolean,
): void {
  const button = row.createEl('button', {
    cls: 'clickable-icon abyss-project-column-action',
    attr: { type: 'button', 'aria-label': label, title: label },
  });
  button.disabled = disabled;
  setIcon(button, 'x');
  button.addEventListener('click', onClick);
}

function materializeColumn(context: ColumnRowContext): void {
  if (!context.options.projects.table.columns.includes(context.column)) {
    context.options.projects.table.columns.push(context.column);
  }
}

/** Saves the schema, then view state, and refreshes the section whatever the outcome. */
function saveSchemaThenRefresh(
  options: RenderProjectTableSettingsOptions,
  refresh: () => void,
): () => Promise<void> {
  return async () => {
    try {
      await options.saveStatic();
      await options.saveViewState();
    } finally {
      refresh();
    }
  };
}

function renderColumnSummary(summary: HTMLElement, context: ColumnRenderContext): void {
  const { column, options, persist, source, display, cardId, expanded } = context;
  const sourceElement = summary.createDiv({ cls: 'abyss-project-column-source' });
  const sourceLabel = sourceElement.createSpan({ text: source });
  if (column.id === 'progress' || column.id === 'tracked') {
    sourceElement.createSpan({
      cls: 'abyss-project-column-source-badge abyss-project-column-auto',
      text: uiText('auto'),
    });
  }
  const label = summary.createEl('input', {
    cls: 'abyss-project-column-label',
    attr: {
      type: 'text',
      'aria-label': uiText('displayNameForValue', { display }),
      placeholder: display,
    },
  });
  label.value = column.label ?? '';
  const commitLabel = (): void => {
    if (label.value === (column.label ?? '')) return;
    materializeColumn(context);
    const previous = column.label;
    if (
      setProjectColumnLabel(options.projects.table, column.id, label.value) &&
      column.label !== previous
    ) {
      persist();
    }
  };
  if (options.valueCommit === undefined) label.addEventListener('change', commitLabel);
  else options.valueCommit.register(label, commitLabel);
  const visible = summary.createEl('input', {
    cls: 'abyss-project-column-visible',
    attr: { type: 'checkbox', 'aria-label': uiText('showValue', { source }) },
  });
  context.sourceRefreshes.push(() => {
    const currentSource = projectColumnSourceLabel(options.projects, column);
    sourceLabel.textContent = currentSource;
    visible.setAttribute('aria-label', uiText('showValue', { source: currentSource }));
  });
  visible.checked = column.visible;
  visible.disabled = column.id === 'name';
  visible.addEventListener('change', () => {
    materializeColumn(context);
    if (setProjectColumnVisibility(options.projects.table, column.id, visible.checked)) persist();
  });
  if (!column.id.startsWith('property:')) {
    summary.createSpan({
      cls: 'abyss-project-column-action-placeholder',
      attr: { 'aria-hidden': 'true' },
    });
    return;
  }
  createRemoveColumnAction(
    summary,
    uiText('removeValueProperty', { source }),
    () => {
      if (!removeConfiguredProjectProperty(options.projects, column.id)) return;
      expanded.delete(cardId);
      saveSettingsDraft({
        action: uiFragment('removeProjectProperty'),
        save: saveSchemaThenRefresh(options, () => {
          options.refresh();
        }),
      });
    },
    !schemaEditable(options.projects),
  );
}

function reservedOwner(projects: ProjectsSettings, property: string): string {
  if (sameProjectPropertyName(property, projects.statusProperty)) return uiText('status');
  if (sameProjectPropertyName(property, projects.startProperty)) return uiText('start');
  if (sameProjectPropertyName(property, projects.endProperty)) return uiText('end');
  return uiText('description');
}

function columnType(
  column: ProjectColumn,
  entry: ReturnType<typeof definitionEntry>,
): ProjectPropertyDefinition['type'] | 'status' | 'name' | 'progress' | 'tracked' | null {
  if (column.id === 'name') return 'name';
  if (column.id === 'status') return 'status';
  if (column.id === 'progress') return 'progress';
  if (column.id === 'tracked') return 'tracked';
  if (column.id === 'start' || column.id === 'end') return 'date';
  return entry?.value.type ?? null;
}

function setDefinitionType(
  context: ColumnRenderContext,
  type: ProjectPropertyDefinition['type'],
): void {
  if (setProjectPropertyDefinitionType(context.options.projects, context.column.id, type)) {
    context.persistStatic(true);
  }
}

function renderCuratedColumnSettings(body: HTMLElement, context: ColumnRenderContext): void {
  const { column, options } = context;
  if (column.id === 'start') renderCuratedDateSource(body, 'startProperty', context);
  if (column.id === 'end') renderCuratedDateSource(body, 'endProperty', context);
  if (column.id === 'status') options.renderStatusSettings?.(body, context.sourceChanged);
}

function renderColumnBody(body: HTMLElement, context: ColumnRenderContext): void {
  const { column, options, persist, persistStatic, display } = context;
  body.addClass('abyss-project-property-details');
  const entry = definitionEntry(options.projects, column.id);
  const native = sourceProperty(column);
  if (native !== undefined) {
    const reservation = body.createDiv({ cls: 'abyss-project-property-inactive' });
    const refreshReservation = (): void => {
      reservation.hidden = !isReservedProjectProperty(options.projects, native);
      reservation.textContent = reservation.hidden
        ? ''
        : uiText('usedByValueThisCustomColumnIs', {
            value: reservedOwner(options.projects, native),
          });
    };
    refreshReservation();
    context.sourceRefreshes.push(refreshReservation);
  }
  renderProjectPropertyOptions({
    container: body,
    label: display,
    ...(native === undefined ? {} : { property: native }),
    type: columnType(column, entry),
    ...(entry === undefined ? {} : { definition: entry.value }),
    ...(column.alignment === undefined ? {} : { alignment: column.alignment }),
    ...(native === undefined
      ? {}
      : {
          onTypeChange: (type) => {
            setDefinitionType(context, type);
          },
        }),
    onAlignmentChange: (alignment) => {
      materializeColumn(context);
      if (setProjectColumnAlignment(options.projects.table, column.id, alignment)) persist();
    },
    onDefinitionChange: () => {
      persistStatic();
    },
    refresh: options.refresh,
    ...(options.valueCommit === undefined ? {} : { valueCommit: options.valueCommit }),
  });
  renderCuratedColumnSettings(body, context);
  if (!schemaEditable(options.projects)) {
    body
      .querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>(
        'input, select, button',
      )
      .forEach((control) => {
        control.disabled = true;
      });
  }
}

function renderColumnRow(base: ColumnRowContext): void {
  const context: ColumnRenderContext = {
    ...base,
    source: projectColumnSourceLabel(base.options.projects, base.column),
    display: projectColumnDisplayLabel(base.column),
    cardId: `project-property:${base.column.id}`,
    expanded: base.options.expandedCards ?? propertyCardsFor(base.options.projects),
  };
  const { host, column, options, persist, display, cardId, expanded } = context;
  const row = renderSettingsCard({
    container: host,
    item: column,
    expandedIds: expanded,
    id: () => cardId,
    listKey: 'project-properties',
    draggable: column.id !== 'name',
    title: () => display,
    cardClass: 'abyss-project-column-setting abyss-project-property-card',
    toggleClass: 'abyss-project-property-toggle',
    renderSummary: (summary) => {
      renderColumnSummary(summary, context);
    },
    renderBody: (body) => {
      renderColumnBody(body, context);
    },
    onReorder: (draggedCardId) => {
      const draggedId = draggedCardId.startsWith('project-property:')
        ? draggedCardId.slice('project-property:'.length)
        : '';
      if (!moveProjectColumn(options.projects.table, draggedId, column.id)) return false;
      persist();
      return true;
    },
  });
  row.setAttribute('data-column-id', column.id);
  row.setAttribute('draggable', String(column.id !== 'name'));
  if (column.id in CURATED_LABELS) {
    const grip = row.querySelector<HTMLElement>('.abyss-settings-card-grip');
    grip?.addClass('abyss-project-column-required');
    grip?.setAttribute('aria-label', uiText('requiredColumn'));
    grip?.setAttribute('title', uiText('requiredColumn'));
  }
}

function renderCuratedDateSource(
  section: HTMLElement,
  key: 'startProperty' | 'endProperty',
  context: ColumnRenderContext,
): void {
  const { options, persistStatic, sourceRefreshes } = context;
  const name = key === 'startProperty' ? uiText('startProperty') : uiText('endProperty');
  new Setting(section)
    .setName(name)
    .setDesc(
      uiText('curatedDateProperty', {
        column: key === 'startProperty' ? uiText('start') : uiText('end'),
      }),
    )
    .addDropdown((dropdown) => {
      const siblingKeys = (['statusProperty', 'startProperty', 'endProperty'] as const).filter(
        (candidate) => candidate !== key,
      );
      let selected: string;
      const refreshOptions = (): void => {
        dropdown.selectEl.empty();
        const current = options.projects[key];
        const properties =
          options.catalog
            .list()
            ?.filter(
              ({ name: property }) =>
                !sameProjectPropertyName(property, 'tags') &&
                !sameProjectPropertyName(property, 'description') &&
                !siblingKeys.some((candidate) =>
                  sameProjectPropertyName(options.projects[candidate], property),
                ),
            )
            .map(({ name: property }) => property) ?? [];
        const matching = properties.find((property) => sameProjectPropertyName(property, current));
        selected = matching ?? current;
        if (matching === undefined) {
          dropdown.addOption(current, `${current} (current)`);
        }
        for (const property of properties) {
          const suspended = definitionEntry(options.projects, `property:${property}`) !== undefined;
          dropdown.addOption(
            property,
            suspended ? uiText('valueSuspendsCustomColumn', { property }) : property,
          );
        }
        dropdown.setValue(selected);
      };
      refreshOptions();
      sourceRefreshes.push(refreshOptions);
      dropdown.onChange((property) => {
        if (
          sameProjectPropertyName(property, 'description') ||
          siblingKeys.some((candidate) =>
            sameProjectPropertyName(options.projects[candidate], property),
          )
        ) {
          dropdown.selectEl.value = selected;
          new Notice(uiText('valueMustUseADifferentPropertyFrom', { value: name }));
          return;
        }
        options.projects[key] = property;
        persistStatic(true);
      });
    });
}

interface AddPropertyContext {
  readonly section: HTMLElement;
  readonly feedback: HTMLElement;
  readonly available: readonly ProjectPropertyInfo[];
  readonly options: RenderProjectTableSettingsOptions;
}

function renderAddPropertyControl(context: AddPropertyContext): () => void {
  const { section, feedback, available, options } = context;
  const addRow = section.createDiv({ cls: 'abyss-project-column-add-row' });
  const input = addRow.createEl('input', {
    cls: 'abyss-project-column-add-input',
    attr: {
      type: 'text',
      placeholder: uiText('addProperty'),
      'aria-label': uiText('addProjectPropertyColumn'),
      autocomplete: 'off',
    },
  });
  const add = addRow.createEl('button', {
    cls: 'abyss-project-column-add mod-cta',
    text: uiText('addProperty'),
    attr: { type: 'button' },
  });
  const choose = (property: string): void => {
    feedback.empty();
    const selected = available.find(({ name }) => sameProjectPropertyName(name, property.trim()));
    const result = addProjectPropertyColumn(options.projects, available, property);
    if (result === 'added') {
      suggest.close();
      input.value = '';
      saveSettingsDraft({
        action: uiFragment('addProjectProperty'),
        save: saveSchemaThenRefresh(options, () => {
          options.refresh(`project-property:property:${selected?.name ?? property.trim()}`);
        }),
      });
    } else if (result === 'duplicate') {
      feedback.setText(uiText('thatPropertyIsAlreadyConfigured'));
    } else if (result === 'reserved') {
      feedback.setText(uiText('thatPropertyIsReservedForACurated'));
    } else {
      feedback.setText(uiText('enterAPropertyNameToAdd'));
    }
  };
  add.addEventListener('click', () => {
    choose(input.value);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || isImeOwnedEvent(event)) return;
    event.preventDefault();
    choose(input.value);
  });
  const suggestionComponent = new Component();
  suggestionComponent.load();
  const suggest = new ProjectPropertySuggest({
    app: options.app,
    input,
    values: available.map(({ name }) => name),
    exclude: (value) => isReservedProjectProperty(options.projects, String(value)),
    onPick: (property) => {
      if (typeof property !== 'string') return;
      input.value = property;
      choose(property);
    },
    renderingContext: {
      app: options.app,
      sourcePath: '',
      component: suggestionComponent,
    },
  });
  if (!schemaEditable(options.projects)) {
    feedback.setText(uiText('thisProjectSchemaUsesAnUnsupportedVersion'));
    input.disabled = true;
    add.disabled = true;
  }
  return () => {
    suggest.close();
    suggestionComponent.unload();
  };
}

function projectPropertySuggestions(
  options: RenderProjectTableSettingsOptions,
): ProjectPropertyInfo[] {
  const catalogProperties = options.catalog.list() ?? [];
  const configuredProperties = Object.entries(options.projects.propertyDefinitions).flatMap(
    ([fieldId, definition]): ProjectPropertyInfo[] => {
      if (!fieldId.startsWith('property:') || !isProjectPropertyDefinition(definition)) return [];
      return [{ name: fieldId.slice('property:'.length), type: definition.type }];
    },
  );
  const available = [...catalogProperties];
  for (const configured of configuredProperties) {
    if (!available.some(({ name }) => sameProjectPropertyName(name, configured.name)))
      available.push(configured);
  }

  return available;
}

function projectPropertyRows(projects: ProjectsSettings): ProjectColumn[] {
  const authoritative = hasAuthoritativeProjectPropertyDefinitions(projects);
  const definitionIds = Object.keys(projects.propertyDefinitions);
  const columns = projects.table.columns.filter(
    ({ id }) =>
      !authoritative ||
      id in CURATED_LABELS ||
      definitionIds.some((key) => sameProjectPropertyName(key, id)),
  );
  const recoveryIds = authoritative
    ? []
    : buildProjectFieldCatalog(projects, null)
        .filter(({ id }) => id.startsWith('property:'))
        .map(({ id }) => id);
  for (const id of [...Object.keys(CURATED_LABELS), ...definitionIds, ...recoveryIds]) {
    if (!columns.some((column) => sameProjectPropertyName(column.id, id)))
      columns.push({ id, visible: false });
  }
  return columns;
}

/** Renders the shared project-column preference editor and returns its suggestion cleanup. */
export function renderProjectTableSettings(options: RenderProjectTableSettingsOptions): () => void {
  const sourceRefreshes: Array<() => void> = [];
  const sourceChanged = (): void => {
    for (const refresh of sourceRefreshes) refresh();
  };
  const section = options.container.createDiv({ cls: 'abyss-project-table-settings' });
  section.createEl('h4', { text: uiText('projectProperties') });
  const feedback = section.createDiv({
    cls: 'abyss-project-table-settings-error',
    attr: { role: 'status', 'aria-live': 'polite' },
  });
  const persist = (save: () => Promise<void>, refresh: boolean | string = false): void => {
    feedback.empty();
    saveSettingsDraft({
      action: uiFragment('saveProjectTableSettings'),
      save: async () => {
        try {
          await save();
        } finally {
          if (refresh !== false) {
            options.refresh(typeof refresh === 'string' ? refresh : undefined);
          }
        }
      },
    });
  };

  const persistStatic: ProjectTablePersist = (refresh = false): void => {
    if (!schemaEditable(options.projects)) return;
    options.projects.propertyDefinitionsVersion = PROJECT_PROPERTY_DEFINITIONS_VERSION;
    persist(options.saveStatic, refresh);
  };
  const persistViewState: ProjectTablePersist = (refresh = false): void => {
    persist(options.saveViewState, refresh);
  };

  new Setting(section)
    .setName(uiText('showDescription'))
    .setDesc(uiText('displayTheDescriptionPropertyBeneathEachProject'))
    .addToggle((toggle) => {
      toggle.toggleEl.addClass('abyss-project-show-description');
      toggle.toggleEl.setAttribute('aria-label', uiText('showProjectDescriptions'));
      toggle.setValue(options.projects.table.showDescription).onChange((value) => {
        options.projects.table.showDescription = value;
        persistViewState();
      });
    });

  const rows = section.createDiv({ cls: 'abyss-project-column-settings' });
  const headings = rows.createDiv({ cls: 'abyss-project-column-settings-header' });
  for (const label of ['', uiText('source'), uiText('displayName'), uiText('show'), '', '']) {
    headings.createSpan({ text: label, attr: label.length === 0 ? { 'aria-hidden': 'true' } : {} });
  }
  projectPropertyRows(options.projects).forEach((column) => {
    renderColumnRow({
      host: rows,
      column,
      options,
      persist: persistViewState,
      persistStatic,
      sourceRefreshes,
      sourceChanged,
    });
  });

  return renderAddPropertyControl({
    section,
    feedback,
    available: projectPropertySuggestions(options),
    options,
  });
}
