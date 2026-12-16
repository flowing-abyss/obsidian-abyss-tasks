import { setTooltip, type App, type Component } from 'obsidian';
import { uiText } from '../../languages/messages';
import type {
  ProjectDateDisplay,
  ProjectFieldCatalogItem,
  ProjectTableProgressDisplay,
} from '../../projects/projectFields';
import { isProjectStatusField, projectFieldValue } from '../../projects/projectFields';
import type { ProjectValuePresentation } from '../../projects/projectPropertyDefinitions';
import {
  compiledProjectPropertyPresentation,
  type CompiledProjectPropertyPresets,
} from '../../projects/projectPropertyPresets';
import {
  projectProgress,
  projectTableDisplayValues,
  projectTrackedDisplayValue,
} from '../../projects/projectTableModel';
import type { Project } from '../../projects/types';
import type { ProjectStatus } from '../../settings/types';
import {
  projectPropertyValuePresentation,
  projectTagLabel,
} from '../../ui/projectPropertyValuePresentation';
import { renderTaskText } from '../../ui/renderTaskText';
import { runAsyncAction } from '../../ui/runAsyncAction';
import { formatProjectPrettyDate, formatProjectRelativeDate } from './projectDatePresentation';
import { projectFieldLabel } from './projectFieldLabel';
import { applyProjectStatusPresentation } from './projectStatusPresentation';

function statusFor(
  project: Project,
  statuses: readonly ProjectStatus[],
): ProjectStatus | undefined {
  return project.statusId === null ? undefined : statuses.find(({ id }) => id === project.statusId);
}

function progressBand(percent: number | null): 'empty' | 'low' | 'quarter' | 'half' | 'high' {
  if (percent === null || percent === 0) return 'empty';
  if (percent < 25) return 'low';
  if (percent < 50) return 'quarter';
  if (percent < 75) return 'half';
  return 'high';
}

function renderProgress(
  cell: HTMLElement,
  project: Project,
  display: ProjectTableProgressDisplay,
): void {
  const progress = projectProgress(project.stats);
  const root = cell.createDiv({
    cls: `abyss-project-table-progress is-${progressBand(progress.percent)}`,
    attr: {
      'aria-label':
        progress.percent === null
          ? uiText('noIncludedTasks')
          : `${progress.percent}% (${progress.done}/${progress.total})`,
    },
  });
  const segments = root.createDiv({
    cls: 'abyss-project-progress-segments',
    attr: { 'aria-hidden': 'true' },
  });
  const filled = progress.percent === null ? 0 : Math.round(progress.percent / 10);
  for (let index = 0; index < 10; index += 1) {
    segments.createSpan({
      cls: `abyss-project-progress-segment${index < filled ? ' is-filled' : ''}`,
    });
  }
  if (display === 'bar') return;
  const value = root.createSpan({ cls: 'abyss-project-progress-value' });
  if (progress.percent === null) value.setText('—');
  else {
    value.createSpan({ cls: 'abyss-project-progress-percent', text: `${progress.percent}%` });
    value.createSpan({
      cls: 'abyss-project-progress-count',
      text: ` (${progress.done}/${progress.total})`,
    });
  }
}

/** Tracked time reads as a plain total, and an untracked project leaves the cell empty. */
function renderTracked(cell: HTMLElement, project: Project, nowMs: number): void {
  const label = projectTrackedDisplayValue(project.stats, nowMs);
  if (label === '') return;
  cell.createSpan({ cls: 'abyss-project-table-tracked', text: label });
}

function renderStatus(
  cell: HTMLElement,
  project: Project,
  field: ProjectFieldCatalogItem,
  options: RenderProjectTableCellOptions,
): void {
  const { statuses } = options;
  const status = statusFor(project, statuses);
  const pill = cell.createSpan({
    text:
      projectTableDisplayValues(project, field, statuses, options.trackedNowMs)[0] ??
      uiText('noStatus'),
  });
  applyProjectStatusPresentation(pill, status);
  renderUnavailableType(cell, field);
}

function renderUnavailableType(cell: HTMLElement, field: ProjectFieldCatalogItem): void {
  if (field.type !== null) return;
  const explanation = uiText('valueIsReadOnlyUntilYouChoose', { property: field.property });
  cell.createSpan({
    cls: 'abyss-project-table-unavailable',
    text: uiText('typeUnavailable'),
    attr: { role: 'note', 'aria-label': explanation },
  });
}

interface RenderProjectTableCellOptions {
  readonly field: ProjectFieldCatalogItem;
  readonly statuses: readonly ProjectStatus[];
  readonly compiledPresets?: CompiledProjectPropertyPresets;
  readonly app: App;
  readonly component: Component;
  readonly isCurrent?: () => boolean;
  readonly onRenderFailure?: (error: unknown) => void;
  readonly beforeOpenLink: () => Promise<boolean>;
  readonly openProject: (path: string) => void;
  readonly onRemoveListValue: (index: number) => void;
  readonly onToggleCheckbox: (value: boolean, input: HTMLInputElement) => void;
  readonly dateDisplay?: ProjectDateDisplay;
  readonly progressDisplay?: ProjectTableProgressDisplay;
  readonly now?: Date;
  /** The instant tracked time is measured against, read once per render pass by the owner. */
  readonly trackedNowMs: number;
  readonly locale?: string;
  readonly description?: {
    readonly field: ProjectFieldCatalogItem;
    readonly show: boolean;
    readonly preserveNewlines?: boolean;
  };
}

interface RenderValueTextOptions {
  readonly host: HTMLElement;
  readonly raw: unknown;
  readonly displayed: string;
  readonly sourcePath: string;
  readonly presentation?: ProjectValuePresentation;
}

function displayNameOr(displayName: string | undefined, fallback: string): string {
  const trimmed = displayName?.trim();
  return trimmed === undefined || trimmed === '' ? fallback : trimmed;
}

function applyValuePresentation(host: HTMLElement, configured: ProjectValuePresentation): void {
  host.addClass('abyss-project-property-value');
  host.toggleClass('is-badge', configured.display !== 'text' && configured.display !== 'dot');
  host.toggleClass('is-dot', configured.display === 'dot');
  if (configured.color !== undefined) {
    host.style.setProperty('--abyss-project-property-color', configured.color);
  }
}

function applyConfiguredValuePresentation(
  host: HTMLElement,
  configured: ProjectValuePresentation | undefined,
): void {
  if (configured !== undefined) applyValuePresentation(host, configured);
}

function configuredDisplayName(
  configured: ProjectValuePresentation | undefined,
): string | undefined {
  const alias = configured?.displayName?.trim();
  return alias === undefined || alias === '' ? undefined : alias;
}

function renderValueText(
  valueOptions: RenderValueTextOptions,
  options: RenderProjectTableCellOptions,
): void {
  const { host, raw, displayed, sourcePath, presentation: configured } = valueOptions;
  applyConfiguredValuePresentation(host, configured);
  if (typeof raw !== 'string') {
    host.setText(displayNameOr(configured?.displayName, displayed));
    return;
  }
  const presentation = projectPropertyValuePresentation(raw);
  if (presentation.link !== undefined) host.addClass('is-link');
  const alias = configuredDisplayName(configured);
  if (presentation.link === undefined) {
    if (alias !== undefined) {
      host.setText(displayed);
      return;
    }
  }
  renderTaskText(host, raw, {
    app: options.app,
    sourcePath,
    component: options.component,
    linkEventOwner: options.component,
    ...(options.isCurrent === undefined ? {} : { isCurrent: options.isCurrent }),
    ...(options.onRenderFailure === undefined ? {} : { onRenderFailure: options.onRenderFailure }),
    beforeOpenLink: options.beforeOpenLink,
    ...(presentation.link === undefined
      ? {}
      : { exactLinkLabel: displayNameOr(configured?.displayName, presentation.label) }),
  });
}

function renderEmptyList(cell: HTMLElement): void {
  cell.createSpan({ cls: 'abyss-project-table-empty-value', text: '—' });
}

interface RenderListValuesOptions {
  readonly cell: HTMLElement;
  readonly project: Project;
  readonly field: ProjectFieldCatalogItem;
  readonly values: readonly unknown[];
  readonly displayedValues: readonly string[];
}

interface RenderListValueOptions {
  readonly list: HTMLElement;
  readonly values: RenderListValuesOptions;
  readonly index: number;
  readonly displayed: string;
  readonly nativeTags: boolean;
  readonly cell: RenderProjectTableCellOptions;
}

async function openTagSearch(app: App, raw: string): Promise<void> {
  const tag = raw.startsWith('#') ? raw : `#${raw}`;
  const leaf =
    app.workspace.getLeavesOfType('search')[0] ??
    app.workspace.getLeftLeaf(false) ??
    app.workspace.getLeftLeaf(true);
  if (leaf === null) return;
  const current = leaf.getViewState();
  const state = current.type === 'search' ? current.state : {};
  await leaf.setViewState({
    type: 'search',
    active: true,
    state: { ...state, query: `tag:${tag}` },
  });
  await app.workspace.revealLeaf(leaf);
}

function tagHref(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.startsWith('#') ? raw : `#${raw}`;
}

function activateTag(
  anchor: HTMLAnchorElement,
  raw: string,
  options: RenderProjectTableCellOptions,
): void {
  options.component.registerDomEvent(anchor, 'click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    runAsyncAction(
      (async () => {
        if ((await options.beforeOpenLink()) === false) return;
        await openTagSearch(options.app, raw);
      })(),
      uiText('couldNotOpenProjectTag'),
    );
  });
}

function renderTagValue(
  text: HTMLElement,
  raw: string,
  options: RenderProjectTableCellOptions,
): void {
  const configured = compiledProjectPropertyPresentation(options.compiledPresets, raw);
  const link = text.createEl('a', {
    cls: `tag abyss-project-table-tag-link${configured?.display === 'dot' ? ' is-dot' : ''}`,
    text: displayNameOr(configured?.displayName, projectTagLabel(raw)),
    attr: { href: tagHref(raw) },
  });
  if (configured?.color !== undefined) {
    link.style.setProperty('--abyss-project-property-color', configured.color);
    if (configured.display !== 'dot') link.style.color = configured.color;
  }
  activateTag(link, raw, options);
}

function renderListValue(itemOptions: RenderListValueOptions): void {
  const { list, values, index, displayed, nativeTags, cell } = itemOptions;
  const raw = values.values[index];
  const item = list.createSpan({
    cls: nativeTags ? 'abyss-project-table-tag-value' : 'abyss-project-table-value',
  });
  const text = item.createSpan({
    cls: nativeTags ? 'abyss-project-table-tag-content' : 'abyss-project-table-value-text',
  });
  if (nativeTags && typeof raw === 'string') {
    renderTagValue(text, raw, cell);
  } else {
    const presentation = compiledProjectPropertyPresentation(cell.compiledPresets, raw);
    renderValueText(
      {
        host: text,
        raw,
        displayed: displayNameOr(presentation?.displayName, displayed),
        sourcePath: values.project.path,
        ...(presentation === undefined ? {} : { presentation }),
      },
      cell,
    );
  }
  if (values.field.type === null) return;
  const remove = item.createEl('button', {
    cls: 'abyss-project-table-value-remove',
    text: '×',
    attr: { type: 'button', 'aria-label': uiText('removeValue', { displayed }) },
  });
  cell.component.registerDomEvent(remove, 'click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    cell.onRemoveListValue(index);
  });
}

function renderListValues(
  valueOptions: RenderListValuesOptions,
  options: RenderProjectTableCellOptions,
): void {
  const { cell, field, values, displayedValues } = valueOptions;
  if (values.length === 0) {
    renderEmptyList(cell);
    return;
  }
  const nativeTags = field.type === 'tags';
  const list = cell.createDiv({
    cls: nativeTags
      ? 'abyss-project-table-values metadata-property-value'
      : 'abyss-project-table-values',
    ...(nativeTags ? { attr: { 'data-property-type': 'tags' } } : {}),
  });
  for (const [index, displayed] of displayedValues.entries()) {
    renderListValue({ list, values: valueOptions, index, displayed, nativeTags, cell: options });
  }
}

function renderCheckbox(
  cell: HTMLElement,
  value: unknown,
  options: RenderProjectTableCellOptions,
): void {
  const input = cell.createEl('input', {
    cls: 'metadata-input-checkbox',
    attr: {
      type: 'checkbox',
      'aria-label': projectFieldLabel(options.field),
      'data-indeterminate': String(value !== true && value !== false),
    },
  });
  input.checked = value === true;
  input.indeterminate = false;
  options.component.registerDomEvent(input, 'change', () => {
    options.onToggleCheckbox(input.checked, input);
  });
}

interface RenderScalarValueOptions {
  readonly cell: HTMLElement;
  readonly project: Project;
  readonly value: unknown;
  readonly displayed: string;
}

function isTemporalProjectField(field: ProjectFieldCatalogItem): boolean {
  return field.type === 'date' || field.type === 'datetime';
}

function formattedProjectDate(
  value: unknown,
  display: Exclude<ProjectDateDisplay, 'raw'>,
  now: Date,
  locale: string,
): string | undefined {
  return display === 'relative'
    ? formatProjectRelativeDate(value, now, locale)
    : formatProjectPrettyDate(value, locale);
}

function projectDateClass(display: Exclude<ProjectDateDisplay, 'raw'>): string {
  return display === 'relative' ? 'abyss-project-relative-date' : 'abyss-project-pretty-date';
}

function renderDate(
  valueOptions: RenderScalarValueOptions,
  options: RenderProjectTableCellOptions,
): boolean {
  if (!isTemporalProjectField(options.field)) return false;
  const { cell, value } = valueOptions;
  const display = options.dateDisplay ?? 'pretty';
  if (display === 'raw') return false;
  const locale = options.locale ?? 'en';
  const displayed = formattedProjectDate(value, display, options.now ?? new Date(), locale);
  if (displayed === undefined || typeof value !== 'string') return false;
  const text = cell.createSpan({
    cls: projectDateClass(display),
    text: displayed,
    attr: { 'aria-label': value },
  });
  setTooltip(text, value);
  if (display === 'relative') text.dataset['relativeDateValue'] = value;
  return true;
}

function renderScalarValue(
  valueOptions: RenderScalarValueOptions,
  options: RenderProjectTableCellOptions,
): void {
  const { cell, project, value, displayed } = valueOptions;
  if (renderDate(valueOptions, options)) return;
  const empty = value === null || value === undefined || value === '';
  const text = cell.createSpan({ cls: empty ? 'abyss-project-table-empty-value' : '' });
  const presentation = compiledProjectPropertyPresentation(options.compiledPresets, value);
  renderValueText(
    {
      host: text,
      raw: value,
      displayed: displayNameOr(presentation?.displayName, displayed),
      sourcePath: project.path,
      ...(presentation === undefined ? {} : { presentation }),
    },
    options,
  );
}

function renderPropertyValue(
  cell: HTMLElement,
  project: Project,
  field: ProjectFieldCatalogItem,
  options: RenderProjectTableCellOptions,
): void {
  const value = projectFieldValue(project, field);
  if (field.type === 'checkbox') {
    renderCheckbox(cell, value, options);
    return;
  }
  const displayedValues = projectTableDisplayValues(
    project,
    field,
    options.statuses,
    options.trackedNowMs,
  );
  if (Array.isArray(value) || (field.type === 'tags' && typeof value === 'string')) {
    const values = Array.isArray(value) ? value : [value];
    renderListValues({ cell, project, field, values, displayedValues }, options);
  } else {
    renderScalarValue({ cell, project, value, displayed: displayedValues[0] ?? '—' }, options);
  }
  renderUnavailableType(cell, field);
}

function renderedDescription(raw: unknown, preserveNewlines: boolean): string {
  if (typeof raw !== 'string') return '';
  return preserveNewlines ? raw : (raw.split('\n', 1)[0] ?? '');
}

function renderName(
  cell: HTMLElement,
  project: Project,
  options: RenderProjectTableCellOptions,
): void {
  const button = cell.createEl('button', {
    cls: 'abyss-project-table-name',
    text: project.name,
    attr: { type: 'button' },
  });
  setTooltip(button, project.path);
  options.component.registerDomEvent(button, 'click', () => {
    options.openProject(project.path);
  });
  const description = options.description;
  if (description?.show !== true) return;
  const raw = projectFieldValue(project, description.field);
  const value = renderedDescription(raw, description.preserveNewlines === true);
  if (value.length === 0) return;
  const detail = cell.createDiv({ cls: 'abyss-project-description' });
  if (description.field.type !== 'text') {
    detail.createSpan({ cls: 'abyss-project-description-text', text: value });
    return;
  }
  detail.createSpan({
    cls: 'abyss-project-description-text',
    text: value,
  });
}

export function renderProjectTableCell(
  cell: HTMLElement,
  project: Project,
  options: RenderProjectTableCellOptions,
): void {
  const { field } = options;
  if (field.type === 'name') {
    renderName(cell, project, options);
    return;
  }
  if (isProjectStatusField(field)) {
    renderStatus(cell, project, field, options);
    return;
  }
  if (field.type === 'progress') {
    renderProgress(cell, project, options.progressDisplay ?? 'full');
    return;
  }
  if (field.type === 'tracked') {
    renderTracked(cell, project, options.trackedNowMs);
    return;
  }
  renderPropertyValue(cell, project, field, options);
}
