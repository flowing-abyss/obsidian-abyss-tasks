import { DropdownComponent, SuggestModal, type App } from 'obsidian';
import { messagesVersion, uiFragment, uiText } from '../../languages/messages';
import type { StatusGroup } from '../../projects/status';
import {
  STATISTICS_VIEWS,
  type StatisticsAction,
  type StatisticsDataset,
  type StatisticsPeriod,
  type StatisticsRequest,
  type StatisticsScope,
  type StatisticsWork,
} from '../../statistics';
import { WorkBudget } from '../../statistics/statisticsWork';
export type StatisticsChoices = Pick<
  StatisticsRequest,
  | 'view'
  | 'period'
  | 'scope'
  | 'group'
  | 'page'
  | 'weekStart'
  | 'focusKey'
  | 'cohortsExpanded'
  | 'projectStatus'
>;
const periods = (): ReadonlyArray<readonly [StatisticsPeriod, string]> => [
  ['today', uiText('today')],
  ['week', uiText('thisWeek')],
  ['7d', uiText('last7Days')],
  ['month', uiText('thisMonth')],
  ['30d', uiText('last30Days')],
  ['90d', uiText('last90Days')],
  ['year', uiText('thisYear')],
  ['6m', uiText('last6Months')],
  ['12m', uiText('last12Months')],
  ['all', uiText('allTime')],
];
export function statisticsButton(
  host: HTMLElement,
  label: string,
  action: () => void,
): HTMLButtonElement {
  const button = host.createEl('button', { text: label, attr: { type: 'button' } });
  button.addEventListener('click', action);
  return button;
}
export function restoreStatisticsControlFocus(host: HTMLElement, focused: Element | null): void {
  if (focused === null) return;
  for (const attribute of ['data-statistics-family', 'data-statistics-view', 'aria-label']) {
    const value = focused.getAttribute(attribute);
    if (value === null) continue;
    [...host.querySelectorAll<HTMLElement>('button, select')]
      .find((element) => element.getAttribute(attribute) === value)
      ?.focus({ preventScroll: true });
    return;
  }
}
export class StatisticsControls {
  private document_abyssPrivate: Document | undefined;
  private closing_abyssPrivate = false;
  private languageVersion_abyssPrivate = -1;
  private period_abyssPrivate: { dropdown: DropdownComponent; language: number } | undefined;
  private dataset_abyssPrivate: StatisticsDataset | undefined;
  private inventory_abyssPrivate: Array<readonly [StatisticsScope, string, string]> = [];
  private picker_abyssPrivate: ScopePicker | undefined;
  private groupPicker_abyssPrivate: GroupPicker | undefined;
  private groups_abyssPrivate: readonly FocusAction[] = [];
  private labels_abyssPrivate = new Map<string, string>();
  constructor(
    private readonly app_abyssPrivate: App,
    private readonly change_abyssPrivate: (next: Partial<StatisticsChoices>) => void,
  ) {}
  render(host: HTMLElement, choices: StatisticsChoices): void {
    this.document_abyssPrivate = host.ownerDocument;
    this.closing_abyssPrivate = false;
    if (choices.view === 'aging' || choices.view === 'dependencies') {
      this.period_abyssPrivate = undefined;
      host.empty();
      return;
    }
    // Replacing a focused select dismisses Android's open picker, even if focus is restored.
    const current = this.period_abyssPrivate;
    const language = messagesVersion();
    if (current?.language === language && host.contains(current.dropdown.selectEl)) {
      if (current.dropdown.selectEl.value !== choices.period)
        current.dropdown.setValue(choices.period);
      return;
    }
    const focused = host.querySelector(':focus') !== null;
    host.empty();
    const dropdown = this.select_abyssPrivate(host, uiText('period'), periods(), {
      value: choices.period,
      change: (value) => {
        const period = periods().find(([key]) => key === value)?.[0];
        if (period !== undefined)
          this.change_abyssPrivate({ period, page: undefined, weekStart: undefined });
      },
    });
    this.period_abyssPrivate = { dropdown, language };
    if (focused) dropdown.selectEl.focus({ preventScroll: true });
  }
  renderProjectStatus(
    host: HTMLElement,
    choices: StatisticsChoices,
    groups: readonly StatusGroup[],
  ): void {
    if (STATISTICS_VIEWS.find((view) => view.id === choices.view)?.family !== 'Projects') return;
    const options: Array<readonly [string, string]> = [
      ['', uiText('allProjectStatuses')],
      ...groups.map(({ key, label }) => [key, label] as const),
    ];
    const selected = choices.projectStatus;
    if (selected !== undefined && !groups.some(({ key }) => key === selected))
      options.push([selected, uiText('selectedStatusUnavailable')]);
    this.select_abyssPrivate(host, uiText('projectStatus'), options, {
      value: selected ?? '',
      change: (value) => {
        this.change_abyssPrivate({
          projectStatus: value === '' ? undefined : value,
          page: undefined,
          focusKey: undefined,
        });
      },
    });
  }
  private select_abyssPrivate(
    host: HTMLElement,
    label: string,
    options: ReadonlyArray<readonly [string, string]>,
    selected: { value: string; change: (value: string) => void },
  ): DropdownComponent {
    const wrapper = host.createEl('label');
    const dropdown = new DropdownComponent(wrapper);
    dropdown.selectEl.setAttribute('aria-label', label);
    for (const [key, title] of options) dropdown.addOption(key, title);
    dropdown.setValue(selected.value).onChange(selected.change);
    return dropdown;
  }
  async prepare(dataset: StatisticsDataset, work: StatisticsWork): Promise<void> {
    const version = messagesVersion();
    if (this.dataset_abyssPrivate === dataset && this.languageVersion_abyssPrivate === version)
      return;
    const budget = new WorkBudget(work);
    const scopes: Array<readonly [StatisticsScope, string, string]> = [
      [{ type: 'all' }, uiText('entireVault'), uiFragment('entireVaultLabel')],
    ];
    await this.projects_abyssPrivate(scopes, dataset, budget);
    const tags = new Set<string>();
    for (const task of dataset.tasks) {
      for (const tag of task.tags) {
        tags.add(tag);
        await budget.step();
      }
      await budget.step();
    }
    for (const tag of tags) {
      scopes.push([{ type: 'tag', tag }, `#${tag}`, tag.toLowerCase()]);
      await budget.step();
    }
    for (const priority of ['A', 'B', 'C', 'D', 'E', 'F'] as const)
      scopes.push([
        { type: 'priority', priority },
        uiText('priorityValue', { priority }),
        uiText('priorityValue', { priority }).toLowerCase(),
      ]);
    scopes.push(
      [{ type: 'unassigned' }, uiText('noProject'), uiFragment('noProjectLabel')],
      [
        { type: 'archive' },
        uiText('unknownProjectArchive'),
        uiFragment('unknownProjectArchiveLabel'),
      ],
    );
    const labels = new Map<string, string>();
    for (const [scope, label] of scopes) {
      labels.set(JSON.stringify(scope), label);
      await budget.step();
    }
    budget.check();
    this.labels_abyssPrivate = labels;
    this.languageVersion_abyssPrivate = version;
    this.dataset_abyssPrivate = dataset;
    this.inventory_abyssPrivate = scopes;
    this.picker_abyssPrivate?.updateInventory(scopes);
  }
  private async projects_abyssPrivate(
    scopes: ScopeOption[],
    dataset: StatisticsDataset,
    budget: WorkBudget,
  ): Promise<void> {
    const names = new Map<string, number>();
    for (const project of dataset.projects) {
      names.set(project.name, (names.get(project.name) ?? 0) + 1);
      await budget.step();
    }
    for (const project of dataset.projects) {
      const label =
        (names.get(project.name) ?? 0) > 1 ? `${project.name} · ${project.path}` : project.name;
      scopes.push([
        { type: 'project', path: project.path },
        label,
        `${project.name} ${project.path}`.toLowerCase(),
      ]);
      await budget.step();
    }
  }
  scopeLabel(scope: StatisticsScope): string {
    const label = this.labels_abyssPrivate.get(JSON.stringify(scope));
    if (label !== undefined) return label;
    switch (scope.type) {
      case 'project':
        return uiText('valueUnavailable', { path: scope.path });
      case 'tag':
        return uiText('valueNoMatches', { tag: scope.tag });
      case 'priority':
        return uiText('priorityValue', { priority: scope.priority });
      case 'unassigned':
        return uiText('noProject');
      case 'archive':
        return uiText('unknownProjectArchive');
      case 'all':
        return uiText('entireVault');
    }
  }
  openScope(scope: StatisticsScope): void {
    const previous = this.picker_abyssPrivate;
    this.picker_abyssPrivate = undefined;
    previous?.close();
    // The caller establishes a visible return target before the native modal captures focus.
    const returnTarget = this.document_abyssPrivate?.activeElement as HTMLElement | null;
    const sidebar = returnTarget?.closest('.abyss-left');
    const restore = (): void => {
      const current =
        sidebar?.querySelector<HTMLElement>('[data-statistics-scope]') ?? returnTarget;
      if (!this.closing_abyssPrivate && current?.isConnected === true)
        current.focus({ preventScroll: true });
    };
    const picker: ScopePicker = new ScopePicker(
      this.app_abyssPrivate,
      this.inventory_abyssPrivate,
      {
        choose: (scope) => {
          this.change_abyssPrivate({ scope, page: undefined, focusKey: undefined });
        },
        closed: () => {
          if (this.picker_abyssPrivate !== picker) return;
          this.picker_abyssPrivate = undefined;
          restore();
        },
      },
      scopeCategory(scope),
    );
    this.picker_abyssPrivate = picker;
    picker.open();
  }
  prepareGroups(groups: readonly FocusAction[]): void {
    this.groups_abyssPrivate = groups;
    this.groupPicker_abyssPrivate?.updateInventory(groups);
  }
  openGroup(): void {
    this.groupPicker_abyssPrivate?.close();
    const target = this.document_abyssPrivate?.activeElement as HTMLElement | null;
    const root = target?.closest('.abyss-statistics');
    const picker: GroupPicker = new GroupPicker(
      this.app_abyssPrivate,
      this.groups_abyssPrivate,
      (action) => {
        this.change_abyssPrivate({ focusKey: action.focusKey });
      },
      () => {
        if (this.groupPicker_abyssPrivate !== picker) return;
        this.groupPicker_abyssPrivate = undefined;
        const current = root?.querySelector<HTMLElement>('[data-find-group]') ?? target;
        if (!this.closing_abyssPrivate && current?.isConnected === true)
          current.focus({ preventScroll: true });
      },
    );
    this.groupPicker_abyssPrivate = picker;
    picker.open();
  }
  destroy(): void {
    this.closing_abyssPrivate = true;
    this.period_abyssPrivate = undefined;
    this.picker_abyssPrivate?.close();
    this.picker_abyssPrivate = undefined;
    this.groupPicker_abyssPrivate?.close();
    this.groupPicker_abyssPrivate = undefined;
    this.groups_abyssPrivate = [];
  }
}
type ScopeOption = readonly [StatisticsScope, string, string];
type ScopeCategory = 'all' | 'project' | 'tag' | 'priority';
function scopeCategory(scope: StatisticsScope): ScopeCategory {
  if (scope.type === 'tag' || scope.type === 'priority') return scope.type;
  if (scope.type === 'project' || scope.type === 'unassigned' || scope.type === 'archive')
    return 'project';
  return 'all';
}
/** Native searchable picker bounds suggestion DOM while every exact path/tag stays searchable. */
class ScopePicker extends SuggestModal<ScopeOption> {
  constructor(
    app: App,
    private inventory_abyssPrivate: readonly ScopeOption[],
    private readonly callbacks_abyssPrivate: {
      choose(scope: StatisticsScope): void;
      closed(): void;
    },
    private category_abyssPrivate: ScopeCategory = 'all',
  ) {
    super(app);
    this.modalEl.addClass('abyss-scroll-surface', 'abyss-scroll-root');
    this.limit = 50;
    const categories = this.modalEl.createDiv({
      cls: 'abyss-statistics-scope-tabs',
      attr: { role: 'group', 'aria-label': uiText('scopeType') },
    });
    this.modalEl.prepend(categories);
    for (const [key, label] of [
      ['all', uiText('all')],
      ['project', uiText('projects')],
      ['tag', uiText('tags')],
      ['priority', uiText('priority')],
    ] as const) {
      const button = statisticsButton(categories, label, () => {
        this.category_abyssPrivate = key;
        this.updateCategory_abyssPrivate(categories);
        this.inputEl.trigger('input');
        this.inputEl.focus({ preventScroll: true });
      });
      button.dataset['scopeCategory'] = key;
    }
    this.updateCategory_abyssPrivate(categories);
  }
  private updateCategory_abyssPrivate(categories: HTMLElement): void {
    const category = this.category_abyssPrivate;
    const placeholders = {
      all: uiText('searchProjectsTagsOrPriority'),
      project: uiText('searchProjects'),
      tag: uiText('searchTags'),
      priority: uiText('searchPriority'),
    };
    this.setPlaceholder(placeholders[category]);
    for (const button of categories.querySelectorAll('button'))
      button.setAttribute('aria-pressed', String(button.dataset['scopeCategory'] === category));
  }
  updateInventory(inventory: readonly ScopeOption[]): void {
    this.inventory_abyssPrivate = inventory;
    this.inputEl.trigger('input');
  }
  private matchesCategory_abyssPrivate(scope: StatisticsScope): boolean {
    return (
      this.category_abyssPrivate === 'all' || scopeCategory(scope) === this.category_abyssPrivate
    );
  }
  override getSuggestions(query: string): ScopeOption[] {
    const normalized = query.trim().toLowerCase(),
      result: ScopeOption[] = [];
    for (const option of this.inventory_abyssPrivate) {
      if (!this.matchesCategory_abyssPrivate(option[0])) continue;
      const exact = exactScopeText(option[0]);
      if (exact?.toLowerCase() === normalized) {
        result.unshift(option);
        if (result.length > this.limit) result.pop();
      } else if (result.length < this.limit && option[2].includes(normalized)) result.push(option);
    }
    return result;
  }
  override renderSuggestion(option: ScopeOption, element: HTMLElement): void {
    element.setText(option[1]);
  }
  override onClose(): void {
    super.onClose();
    this.callbacks_abyssPrivate.closed();
  }
  override onChooseSuggestion(option: ScopeOption): void {
    this.callbacks_abyssPrivate.choose(option[0]);
  }
}

function exactScopeText(scope: StatisticsScope): string | undefined {
  if (scope.type === 'project') return scope.path;
  if (scope.type === 'tag') return scope.tag;
  return undefined;
}

type FocusAction = Extract<StatisticsAction, { type: 'focus' }>;
class GroupPicker extends SuggestModal<FocusAction> {
  constructor(
    app: App,
    private groups_abyssPrivate: readonly FocusAction[],
    private readonly choose_abyssPrivate: (action: FocusAction) => void,
    private readonly closed_abyssPrivate: () => void,
  ) {
    super(app);
    this.modalEl.addClass('abyss-scroll-surface', 'abyss-scroll-root');
    this.limit = 50;
    this.setPlaceholder(uiText('findGroupByNamePathTagOr'));
  }
  updateInventory(groups: readonly FocusAction[]): void {
    this.groups_abyssPrivate = groups;
    this.inputEl.trigger('input');
  }
  override getSuggestions(query: string): FocusAction[] {
    const normalized = query.trim().toLowerCase(),
      result: FocusAction[] = [];
    for (const group of this.groups_abyssPrivate) {
      const key = group.focusKey ?? '';
      const identity = key.slice(key.indexOf(':') + 1).toLowerCase();
      if (identity === normalized) {
        result.unshift(group);
        if (result.length > this.limit) result.pop();
      } else if (
        result.length < this.limit &&
        `${group.label} ${identity}`.toLowerCase().includes(normalized)
      )
        result.push(group);
    }
    return result;
  }
  override renderSuggestion(action: FocusAction, element: HTMLElement): void {
    element.setText(action.label);
  }
  override onChooseSuggestion(action: FocusAction): void {
    this.choose_abyssPrivate(action);
  }
  override onClose(): void {
    super.onClose();
    this.closed_abyssPrivate();
  }
}
