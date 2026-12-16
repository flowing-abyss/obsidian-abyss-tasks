import { Menu, setIcon } from 'obsidian';
import { uiText } from '../../languages/messages';
import {
  findProjectFieldById,
  isGroupableProjectField,
  type ProjectDateDisplay,
  type ProjectFieldCatalogItem,
  type ProjectTableProgressDisplay,
  type ProjectTableSettings,
} from '../../projects/projectFields';
import type {
  ProjectKanbanSettings,
  ProjectOverviewMode,
} from '../../projects/projectKanbanSettings';
import { sameProjectPropertyName } from '../../projects/projectPropertyNames';
import {
  applyProjectTableDateDisplay,
  buildDefaultProjectTableSettings,
  effectiveProjectTableDateDisplay,
  setProjectTableColumnDateDisplay,
} from '../../projects/projectTableSettings';
import type { ProjectTimelineSettings } from '../../projects/projectTimelineSettings';
import type { StatusGroup } from '../../projects/status';
import { moveProjectColumn, setProjectColumnVisibility } from '../../settings/projectTableSettings';
import { isRealmHTMLElement } from '../../ui/domRealm';
import type { LocalSearchFocusTarget } from '../../ui/localSearchKeys';
import { showMenuAtMouseEventWithFocus } from '../../ui/nativeMenuFocus';
import { ViewModeSwitcher } from '../../ui/ViewModeSwitcher';
import {
  openViewOptionsPopover,
  type ViewOption,
  type ViewOptionAction,
  type ViewOptionsRow,
} from '../../ui/ViewOptionsPopover';
import { configureProjectDateDisplayMenu, projectDateDisplayLabel } from './projectColumnMenu';
import { projectFieldLabelById } from './projectFieldLabel';
import { isProjectKanbanCustomized, projectKanbanOptionsRows } from './ProjectKanbanOptions';
import { applyProjectStatusPresentation } from './projectStatusPresentation';
import { isProjectTimelineCustomized, projectTimelineOptionsRows } from './ProjectTimelineOptions';

type ProjectViewSettings = ProjectTableSettings | ProjectKanbanSettings | ProjectTimelineSettings;

export interface ProjectsTableToolbarOptions {
  readonly host: HTMLElement;
  readonly settings: () => ProjectViewSettings;
  readonly effectiveSettings: () => ProjectViewSettings;
  readonly tableSettings: () => ProjectTableSettings;
  readonly effectiveTableSettings: () => ProjectTableSettings;
  readonly mode: () => ProjectOverviewMode;
  readonly fields: () => readonly ProjectFieldCatalogItem[];
  readonly onSearch: (query: string) => void;
  readonly onStatusToggle: (key: string) => void;
  readonly onGroupBy: (field: string) => Promise<boolean>;
  readonly onSortBy: (field: string) => Promise<boolean>;
  readonly onReset: () => void;
  readonly onOverviewMode: (mode: ProjectOverviewMode) => void;
  readonly onViewOptionChange: (mutation: () => void) => Promise<boolean>;
  readonly onTimelineScaleChange: (scale: ProjectTimelineSettings['scale']) => Promise<boolean>;
}

function fieldLabel(
  fields: readonly ProjectFieldCatalogItem[],
  settings: ProjectTableSettings,
  id: string,
): string {
  if (id === 'none') return uiText('none');
  return (
    settings.columns.find((column) => sameProjectPropertyName(column.id, id))?.label ??
    projectFieldLabelById(fields, id)
  );
}

function isTableSettings(
  settings: ProjectTableSettings | ProjectKanbanSettings | ProjectTimelineSettings,
): settings is ProjectTableSettings {
  return 'columns' in settings;
}

function isTimelineSettings(
  settings: ProjectKanbanSettings | ProjectTimelineSettings,
): settings is ProjectTimelineSettings {
  return 'scale' in settings;
}

function hasCollapsedGroups(settings: ProjectTableSettings): boolean {
  return (settings.collapsedGroups?.length ?? 0) > 0;
}

function isCustomized(settings: ProjectTableSettings): boolean {
  const defaults = buildDefaultProjectTableSettings();
  return (
    settings.groupBy !== defaults.groupBy ||
    settings.sortBy.field !== defaults.sortBy.field ||
    settings.sortBy.dir !== defaults.sortBy.dir ||
    settings.showDescription !== defaults.showDescription ||
    settings.hiddenStatuses.length > 0 ||
    hasCollapsedGroups(settings) ||
    (settings.progress ?? 'full') !== 'full' ||
    settings.dateDisplay !== undefined ||
    settings.columns.some(({ dateDisplay }) => dateDisplay !== undefined)
  );
}

function tableProgressLabel(display: ProjectTableProgressDisplay): string {
  return display === 'bar' ? uiText('bars') : uiText('barsAndNumbers');
}

function tableDateDisplayLabel(display: ProjectDateDisplay | undefined): string {
  return display === undefined ? uiText('custom') : projectDateDisplayLabel(display);
}

function searchOwnerIsVisible(owner: HTMLElement): boolean {
  const win = owner.ownerDocument.defaultView;
  let ancestor: HTMLElement | null = owner;
  while (ancestor !== null) {
    if (ancestor.hidden === true || ancestor.getAttribute('aria-hidden') === 'true') return false;
    const style = win?.getComputedStyle(ancestor);
    if (style?.display === 'none' || style?.visibility === 'hidden') return false;
    ancestor = ancestor.parentElement;
  }
  return true;
}

export class ProjectsTableToolbar {
  readonly searchInput: HTMLInputElement;
  private readonly badges_abyssPrivate: HTMLElement;
  private readonly viewButton_abyssPrivate: HTMLButtonElement;
  private readonly modeSwitcher_abyssPrivate: ViewModeSwitcher<ProjectOverviewMode>;
  private readonly statusButtons_abyssPrivate = new Map<string, HTMLButtonElement>();
  private popoverCleanup_abyssPrivate: (() => void) | undefined;

  constructor(private readonly options_abyssPrivate: ProjectsTableToolbarOptions) {
    const toolbar = options_abyssPrivate.host.createDiv({
      cls: 'abyss-projects-toolbar abyss-center-header',
    });
    toolbar.createEl('h2', {
      cls: 'abyss-projects-title abyss-center-title',
      text: uiText('projects'),
    });
    toolbar.createSpan({ cls: 'abyss-projects-toolbar-spacer' });
    this.badges_abyssPrivate = toolbar.createDiv({
      cls: 'abyss-scroll-hidden abyss-project-status-filters',
      attr: { role: 'group', 'aria-label': uiText('projectStatusFilters') },
    });
    const controls = toolbar.createDiv({
      cls: 'abyss-center-controls abyss-project-table-controls',
    });
    this.viewButton_abyssPrivate = controls.createEl('button', {
      cls: 'abyss-view-state-btn',
      attr: { type: 'button', 'aria-label': uiText('sortGroupOptions') },
    });
    setIcon(this.viewButton_abyssPrivate, 'arrow-up-down');
    this.viewButton_abyssPrivate.addEventListener('click', () => {
      this.togglePopover_abyssPrivate();
    });
    this.modeSwitcher_abyssPrivate = new ViewModeSwitcher(
      controls,
      uiText('projectView'),
      [
        { value: 'table', label: uiText('tableView'), icon: 'table-2' },
        { value: 'kanban', label: uiText('kanbanView'), icon: 'columns-3' },
        { value: 'timeline', label: uiText('timelineView'), icon: 'gantt-chart' },
      ],
      {
        onSelect: (mode) => {
          options_abyssPrivate.onOverviewMode(mode);
        },
        family: 'abyss-project-overview',
      },
    );
    this.viewButton_abyssPrivate.before(this.modeSwitcher_abyssPrivate.element);
    this.searchInput = controls.createEl('input', {
      cls: 'abyss-center-search',
      attr: { type: 'text', placeholder: uiText('filter'), 'aria-label': uiText('filterProjects') },
    });
    this.searchInput.addEventListener('input', () => {
      options_abyssPrivate.onSearch(this.searchInput.value);
    });
    this.sync();
  }

  localSearchTarget(): LocalSearchFocusTarget | undefined {
    const owner = this.options_abyssPrivate.host;
    if (!owner.isConnected || !this.searchInput.isConnected) return undefined;
    if (!searchOwnerIsVisible(owner)) return undefined;
    owner.tabIndex = -1;
    return { input: this.searchInput, owner };
  }

  update(statuses: readonly StatusGroup[]): void {
    const hidden = new Set(this.options_abyssPrivate.settings().hiddenStatuses);
    const retained = new Set<string>();
    const desiredButtons: HTMLButtonElement[] = [];
    const focused = this.badges_abyssPrivate.ownerDocument.activeElement;
    for (const status of statuses) {
      retained.add(status.key);
      const button = this.statusButton_abyssPrivate(status.key);
      this.patchStatusButton_abyssPrivate(button, status, hidden.has(status.key));
      desiredButtons.push(button);
    }
    this.removeMissingStatusButtons_abyssPrivate(retained);
    this.reconcileStatusButtonOrder_abyssPrivate(desiredButtons);
    this.restoreStatusButtonFocus_abyssPrivate(focused);
    this.sync();
  }

  private statusButton_abyssPrivate(key: string): HTMLButtonElement {
    const existing = this.statusButtons_abyssPrivate.get(key);
    if (existing !== undefined) return existing;
    const button = this.badges_abyssPrivate.createEl('button', {
      cls: 'abyss-project-status-filter',
      attr: { type: 'button', 'data-status-key': key },
    });
    button.addEventListener('click', () => {
      this.options_abyssPrivate.onStatusToggle(key);
    });
    this.statusButtons_abyssPrivate.set(key, button);
    return button;
  }

  private patchStatusButton_abyssPrivate(
    button: HTMLButtonElement,
    status: StatusGroup,
    disabled: boolean,
  ): void {
    button.setText(status.label);
    button.toggleClass('is-disabled', disabled);
    button.setAttribute('aria-pressed', String(!disabled));
    applyProjectStatusPresentation(button, status);
  }

  private removeMissingStatusButtons_abyssPrivate(retained: ReadonlySet<string>): void {
    for (const [key, button] of this.statusButtons_abyssPrivate) {
      if (retained.has(key)) continue;
      button.remove();
      this.statusButtons_abyssPrivate.delete(key);
    }
  }

  private reconcileStatusButtonOrder_abyssPrivate(buttons: readonly HTMLButtonElement[]): void {
    let cursor = this.badges_abyssPrivate.firstChild;
    for (const button of buttons) {
      if (button === cursor) cursor = cursor.nextSibling;
      else this.badges_abyssPrivate.insertBefore(button, cursor);
    }
  }

  private restoreStatusButtonFocus_abyssPrivate(focused: Element | null): void {
    if (
      isRealmHTMLElement(focused) &&
      focused.isConnected &&
      this.badges_abyssPrivate.contains(focused) &&
      this.badges_abyssPrivate.ownerDocument.activeElement !== focused
    ) {
      focused.focus({ preventScroll: true });
    }
  }

  setSearchValue(value: string): void {
    if (this.searchInput.value !== value) this.searchInput.value = value;
  }

  destroy(): void {
    this.popoverCleanup_abyssPrivate?.();
    this.popoverCleanup_abyssPrivate = undefined;
  }

  private sync(): void {
    const mode = this.options_abyssPrivate.mode();
    this.modeSwitcher_abyssPrivate.update(mode);
    this.viewButton_abyssPrivate.classList.toggle(
      'abyss-view-state-btn--active',
      this.isCustomized_abyssPrivate(),
    );
  }

  private isCustomized_abyssPrivate(): boolean {
    const settings = this.options_abyssPrivate.settings();
    if (isTableSettings(settings)) return isCustomized(settings);
    if (isTimelineSettings(settings)) {
      return isProjectTimelineCustomized(settings, this.options_abyssPrivate.tableSettings());
    }
    return isProjectKanbanCustomized(settings, this.options_abyssPrivate.tableSettings());
  }

  private togglePopover_abyssPrivate(): void {
    if (this.popoverCleanup_abyssPrivate !== undefined) {
      this.popoverCleanup_abyssPrivate();
      return;
    }
    this.openPopover_abyssPrivate(this.viewButton_abyssPrivate);
  }

  private openPopover_abyssPrivate(anchor: HTMLElement): void {
    const settings = this.options_abyssPrivate.settings();
    const fields = this.options_abyssPrivate.fields();
    let rows: ViewOptionsRow[];
    if (isTableSettings(settings)) rows = this.tableRows_abyssPrivate(fields);
    else if (isTimelineSettings(settings)) {
      rows = projectTimelineOptionsRows({
        settings: () => {
          const current = this.options_abyssPrivate.settings();
          return !isTableSettings(current) && isTimelineSettings(current) ? current : settings;
        },
        effectiveSettings: () => {
          const current = this.options_abyssPrivate.effectiveSettings();
          return !isTableSettings(current) && isTimelineSettings(current) ? current : settings;
        },
        tableSettings: this.options_abyssPrivate.tableSettings,
        fields: this.options_abyssPrivate.fields,
        onChange: this.options_abyssPrivate.onViewOptionChange,
        onScaleChange: this.options_abyssPrivate.onTimelineScaleChange,
      });
    } else {
      rows = projectKanbanOptionsRows({
        settings: () => {
          const current = this.options_abyssPrivate.settings();
          return !isTableSettings(current) && !isTimelineSettings(current) ? current : settings;
        },
        effectiveSettings: () => {
          const current = this.options_abyssPrivate.effectiveSettings();
          return !isTableSettings(current) && !isTimelineSettings(current) ? current : settings;
        },
        tableSettings: this.options_abyssPrivate.tableSettings,
        fields: this.options_abyssPrivate.fields,
        onChange: this.options_abyssPrivate.onViewOptionChange,
      });
    }
    const close = openViewOptionsPopover({
      host: this.options_abyssPrivate.host,
      anchor,
      rows,
      showReset: () =>
        this.options_abyssPrivate.mode() === 'kanban' || this.isCustomized_abyssPrivate(),
      onReset: this.options_abyssPrivate.onReset,
      onClose: () => {
        if (this.popoverCleanup_abyssPrivate === close) {
          this.popoverCleanup_abyssPrivate = undefined;
        }
      },
    });
    this.popoverCleanup_abyssPrivate = close;
  }

  private tableRows_abyssPrivate(fields: readonly ProjectFieldCatalogItem[]): ViewOptionsRow[] {
    const current = this.options_abyssPrivate.tableSettings;
    const effective = this.options_abyssPrivate.effectiveTableSettings;
    const currentFields = this.options_abyssPrivate.fields;
    const selectable = fields;
    const groupable = selectable.filter((field) => isGroupableProjectField(field));
    const optionFieldId = (id: string): string =>
      findProjectFieldById(currentFields(), id)?.id ?? id;
    const sortArrow = (): string => (effective().sortBy.dir === 'asc' ? '↑' : '↓');
    const sortDisplay = (): string =>
      effective().sortBy.field === 'none'
        ? uiText('none')
        : `${fieldLabel(currentFields(), current(), effective().sortBy.field)} ${sortArrow()}`;
    const defaultSortField = buildDefaultProjectTableSettings().sortBy.field;
    return [
      {
        kind: 'single',
        icon: 'layout-list',
        label: uiText('groupBy'),
        displayValue: () => fieldLabel(currentFields(), current(), effective().groupBy),
        activeValue: () => optionFieldId(effective().groupBy),
        options: [
          { value: 'none', label: uiText('none') },
          ...groupable.map((field) => ({
            value: field.id,
            label: () => fieldLabel(currentFields(), current(), field.id),
            isDefault: field.id === 'status',
          })),
        ],
        onSelect: (value) => this.options_abyssPrivate.onGroupBy(value).then(() => undefined),
      },
      {
        kind: 'single',
        icon: 'arrow-up-down',
        label: uiText('sortBy'),
        displayValue: sortDisplay,
        activeValue: () => optionFieldId(effective().sortBy.field),
        options: [
          { value: 'none', label: uiText('none') },
          ...selectable.map((field) => ({
            value: field.id,
            label: () =>
              `${fieldLabel(currentFields(), current(), field.id)} ${optionFieldId(effective().sortBy.field) === field.id ? sortArrow() : ''}`.trim(),
            isDefault: field.id === defaultSortField,
          })),
        ],
        onSelect: (value) => this.options_abyssPrivate.onSortBy(value).then(() => undefined),
      },
      {
        kind: 'group',
        icon: 'table-2',
        label: uiText('table'),
        displayValue: uiText('fourOptions'),
        rows: [
          this.tableColumnsRow_abyssPrivate(fields),
          this.tableDescriptionRow_abyssPrivate(),
          this.tableProgressRow_abyssPrivate(),
          this.tableDateDisplayRow_abyssPrivate(),
        ],
      },
    ];
  }

  private tableColumnsRow_abyssPrivate(fields: readonly ProjectFieldCatalogItem[]): ViewOptionsRow {
    const selected = (): string[] =>
      this.options_abyssPrivate
        .tableSettings()
        .columns.filter(({ visible }) => visible)
        .flatMap(({ id }) => {
          const field = findProjectFieldById(this.options_abyssPrivate.fields(), id);
          return field === undefined ? [] : [field.id];
        });
    const columns = this.options_abyssPrivate.tableSettings().columns;
    const ordered = [
      ...columns.flatMap(({ id }) =>
        fields.filter((field) => sameProjectPropertyName(field.id, id)),
      ),
      ...fields.filter((field) => !columns.some(({ id }) => sameProjectPropertyName(id, field.id))),
    ].filter(({ id }) => id !== 'description');
    const options: ViewOption[] = ordered.map((column) => {
      const label = (): string =>
        fieldLabel(
          this.options_abyssPrivate.fields(),
          this.options_abyssPrivate.tableSettings(),
          column.id,
        );
      const field = fields.find(({ id }) => id === column.id);
      const action =
        field === undefined
          ? undefined
          : this.tableDateAction_abyssPrivate(column.id, field, label());
      return {
        value: column.id,
        label,
        ...(column.id === 'name' ? { disabled: true, required: true } : {}),
        ...(action === undefined ? {} : { action }),
      };
    });
    return {
      kind: 'multi',
      icon: 'columns-3',
      label: uiText('columns'),
      displayValue: () => uiText('valueShown', { value: selected().length }),
      selected,
      options,
      onToggle: (columnId) =>
        this.applyViewMutation_abyssPrivate(() => {
          const current = this.options_abyssPrivate.tableSettings();
          const column = current.columns.find(({ id }) => sameProjectPropertyName(id, columnId));
          if (column !== undefined) {
            setProjectColumnVisibility(current, column.id, !column.visible);
          } else {
            current.columns.push({ id: columnId, visible: true });
          }
        }),
      onMove: (columnId, _direction, targetColumnId) =>
        this.applyViewMutation_abyssPrivate(() => {
          const table = this.options_abyssPrivate.tableSettings();
          const source = table.columns.find(({ id }) => sameProjectPropertyName(id, columnId));
          const target = table.columns.find(({ id }) =>
            sameProjectPropertyName(id, targetColumnId),
          );
          if (source !== undefined && target !== undefined)
            moveProjectColumn(table, source.id, target.id);
        }),
    };
  }

  private tableDescriptionRow_abyssPrivate(): ViewOptionsRow {
    return {
      kind: 'single',
      icon: 'text',
      label: uiText('description'),
      displayValue: () =>
        this.options_abyssPrivate.tableSettings().showDescription ? uiText('show') : uiText('hide'),
      activeValue: () =>
        this.options_abyssPrivate.tableSettings().showDescription ? 'show' : 'hide',
      options: [
        { value: 'hide', label: uiText('hide') },
        { value: 'show', label: uiText('show'), isDefault: true },
      ],
      onSelect: (value) =>
        this.applyViewMutation_abyssPrivate(() => {
          this.options_abyssPrivate.tableSettings().showDescription = value === 'show';
        }),
    };
  }

  private tableProgressRow_abyssPrivate(): ViewOptionsRow {
    const active = (): ProjectTableProgressDisplay =>
      this.options_abyssPrivate.tableSettings().progress ?? 'full';
    return {
      kind: 'single',
      icon: 'percent',
      label: uiText('progress'),
      displayValue: () => tableProgressLabel(active()),
      activeValue: active,
      options: [
        { value: 'bar', label: uiText('bars') },
        { value: 'full', label: uiText('barsAndNumbers'), isDefault: true },
      ],
      onSelect: (value) =>
        this.applyViewMutation_abyssPrivate(() => {
          this.options_abyssPrivate.tableSettings().progress = value === 'bar' ? 'bar' : 'full';
        }),
    };
  }

  private tableDateDisplayRow_abyssPrivate(): ViewOptionsRow {
    const active = (): ProjectDateDisplay | undefined =>
      this.options_abyssPrivate.tableSettings().dateDisplay;
    return {
      kind: 'single',
      icon: 'calendar',
      label: uiText('dateDisplay'),
      displayValue: () => tableDateDisplayLabel(active()),
      activeValue: () => active() ?? 'custom',
      options: [
        { value: 'custom', label: uiText('custom'), isDefault: true },
        { value: 'pretty', label: uiText('pretty') },
        { value: 'raw', label: uiText('raw') },
        { value: 'relative', label: uiText('relative') },
      ],
      onSelect: (value) =>
        this.applyViewMutation_abyssPrivate(() => {
          applyProjectTableDateDisplay(
            this.options_abyssPrivate.tableSettings(),
            this.options_abyssPrivate.fields(),
            value === 'custom' ? undefined : (value as ProjectDateDisplay),
          );
        }),
    };
  }

  private tableDateAction_abyssPrivate(
    columnId: string,
    field: ProjectFieldCatalogItem,
    label: string,
  ): ViewOptionAction | undefined {
    if (field.type !== 'date' && field.type !== 'datetime') return undefined;
    const active = (): ProjectDateDisplay =>
      effectiveProjectTableDateDisplay(
        this.options_abyssPrivate.tableSettings(),
        this.options_abyssPrivate
          .tableSettings()
          .columns.find(({ id }) => sameProjectPropertyName(id, columnId)),
      );
    return {
      label: () => projectDateDisplayLabel(active()),
      ariaLabel: uiText('dateDisplayForValue', { label }),
      onSelect: (event, run, ownChild) => {
        const trigger = event.currentTarget;
        const menu = new Menu();
        configureProjectDateDisplayMenu(menu, {
          active: active(),
          onSelect: (display) => {
            run(() => this.setTableDateDisplay_abyssPrivate(columnId, display));
          },
        });
        let releaseChild = (): void => undefined;
        menu.onHide(() => {
          releaseChild();
          if (isRealmHTMLElement(trigger) && trigger.isConnected) {
            trigger.focus({ preventScroll: true });
          }
        });
        const surface = showMenuAtMouseEventWithFocus(menu, event);
        if (surface !== undefined) {
          releaseChild = ownChild(surface, () => {
            menu.hide();
          });
        }
      },
    };
  }

  private async applyViewMutation_abyssPrivate(mutation: () => void): Promise<void> {
    await this.options_abyssPrivate.onViewOptionChange(mutation);
  }

  private setTableDateDisplay_abyssPrivate(
    columnId: string,
    display: ProjectDateDisplay,
  ): Promise<void> {
    return this.applyViewMutation_abyssPrivate(() => {
      const table = this.options_abyssPrivate.tableSettings();
      let column = table.columns.find(({ id }) => sameProjectPropertyName(id, columnId));
      if (column === undefined) {
        column = { id: columnId, visible: false };
        table.columns.push(column);
      }
      setProjectTableColumnDateDisplay(
        table,
        this.options_abyssPrivate.fields(),
        column.id,
        display,
      );
    });
  }
}
