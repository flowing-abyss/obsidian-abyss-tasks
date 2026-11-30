import { Component } from 'obsidian';
import type { ProjectDtoV1, ProjectFieldValueV1, ProjectStatusV1 } from '../../../api';
import { commandMessage } from '../../ai/commandMessages';
import { checkedWriteResult } from '../../ai/commandSchemas';
import type { CommandChange, CommandSessionSnapshot } from '../../ai/commandTypes';
import { formatProjectPrettyDate } from '../../panels/projects/projectDatePresentation';
import { applyProjectStatusPresentation } from '../../panels/projects/projectStatusPresentation';
import {
  buildConfiguredProjectFieldCatalog,
  findProjectFieldById,
} from '../../projects/projectFields';
import { projectStatusDisplayName } from '../../projects/status';
import type { ProjectStatus } from '../../settings/types';
import { createProjectDateParts } from '../projectDateParts';
import { projectMetadataText } from '../projectPropertyValuePresentation';
import { RetainedTaskText, type PreparedTaskTextUpdate } from '../retainedTaskText';
import { decorateTaskTextDifference } from '../taskTextDifference';
import type { CommandModeOptions } from './CommandModeSurface';
type ProjectChange = Extract<CommandChange, { kind: 'project' | 'project-create' }>;
interface ProjectPresentation {
  readonly key: string;
  readonly basis: string;
  readonly name: string;
  readonly sourcePath?: string;
  readonly status: ProjectStatusV1;
  readonly fields: ProjectDtoV1['fields'];
  readonly change?: ProjectChange;
  readonly label?: string;
}
function savedProject(project: ProjectDtoV1, change?: ProjectChange): ProjectPresentation {
  return {
    key: project.target,
    basis: project.revision,
    name: project.name,
    sourcePath: project.path,
    status: project.status,
    fields: project.fields,
    ...(change === undefined ? {} : { change }),
  };
}
function projectProposal(change: CommandChange): ProjectPresentation | undefined {
  if (change.kind === 'project') return savedProject(change.before, change);
  if (change.kind === 'project-move')
    return { ...savedProject(change.destination), label: commandMessage('Move to') };
  if (change.kind !== 'project-create') return undefined;
  return {
    key: change.id,
    basis: change.id,
    name: change.name,
    label: commandMessage('New project'),
    fields: [],
    change,
    status:
      change.schema.defaultStatusId === undefined
        ? { state: 'absent' }
        : { state: 'configured', id: change.schema.defaultStatusId },
  };
}
interface PaintedValue {
  readonly value: string | undefined;
  readonly markdown: string;
  readonly status?: ProjectStatusV1;
}
export interface CommandProjectFields {
  readonly revision: string;
  readonly iteration: number;
  readonly current: ReadonlyMap<string, PaintedValue>;
  readonly comparison: ReadonlyMap<string, PaintedValue>;
  readonly changed: ReadonlySet<string>;
}
interface ProjectDate {
  readonly element: HTMLElement;
  readonly label: HTMLElement;
}
interface PropertyRow {
  readonly owner: Component;
  readonly host: HTMLElement;
  readonly value: HTMLElement;
  readonly label: HTMLElement;
  readonly text: RetainedTaskText;
  pending?: PreparedTaskTextUpdate;
}
interface ProjectRow {
  readonly owner: Component;
  readonly properties: Map<string, PropertyRow>;

  readonly host: HTMLElement;
  readonly title: HTMLElement;
  tasks?: HTMLElement;
  readonly status: HTMLElement;
  readonly dates: Map<string, ProjectDate>;
}
function displayedStatus(
  project: ProjectPresentation,
  change: ProjectChange | undefined,
): ProjectStatusV1 {
  if (change?.statusId === undefined) return project.status;
  return change.statusId === null
    ? { state: 'absent' }
    : { state: 'configured', id: change.statusId };
}
function statusLabel(value: ProjectStatusV1, configured: ProjectStatus | undefined): string {
  if (configured !== undefined) return projectStatusDisplayName(configured);
  if (value.state === 'unrecognized') return value.value;
  return value.state === 'unsupported'
    ? commandMessage('Unsupported status')
    : commandMessage('No status');
}
function fieldValue(project: ProjectPresentation, id: string): ProjectFieldValueV1 | undefined {
  const field = project.fields.find((field) => field.fieldId === id);
  return field?.state === 'value' ? field.value : undefined;
}
function values(
  project: ProjectPresentation,
  change?: ProjectChange,
): ReadonlyMap<string, PaintedValue> {
  const fields = new Map<string, PaintedValue>();
  for (const id of new Set([
    ...project.fields.map((field) => field.fieldId),
    ...(change?.fields ?? []).map((field) => field.fieldId),
  ])) {
    const assignment = change?.fields?.find((field) => field.fieldId === id);
    const value = assignment === undefined ? fieldValue(project, id) : assignment.value;
    fields.set(id, { value: JSON.stringify(value), markdown: projectMetadataText(value) });
  }
  const status = displayedStatus(project, change);
  fields.set('status', { value: JSON.stringify(status), markdown: '', status });
  return fields;
}
function changedFields(
  current: ReadonlyMap<string, PaintedValue>,
  previous: ReadonlyMap<string, PaintedValue>,
): ReadonlySet<string> {
  return new Set(
    [...current].flatMap(([id, field]) => (field.value === previous.get(id)?.value ? [] : [id])),
  );
}
function projectFields(
  project: ProjectPresentation,
  change: ProjectChange,
  iteration: number,
  prior: CommandProjectFields | undefined,
): CommandProjectFields {
  const current = values(project, change);
  const before = values(project);
  const sameIteration = prior?.iteration === iteration;
  const comparison = sameIteration ? prior.comparison : (prior?.current ?? before);
  const changed = new Set(sameIteration ? prior.changed : []);
  for (const id of changedFields(current, prior?.current ?? before)) changed.add(id);
  return { revision: project.basis, iteration, current, comparison, changed };
}
export class CommandProjects {
  private readonly rows = new Map<string, ProjectRow>();
  private sessionId = '';
  private previous: ReadonlyMap<string, CommandProjectFields> = new Map();
  private changed: ReadonlySet<string> = new Set();
  private comparison: ReadonlyMap<string, PaintedValue> = new Map();
  private touched = new Set<string>();
  constructor(
    private readonly host: HTMLElement,
    private readonly options: CommandModeOptions,
    private readonly component: Component,
    private readonly callbacks: { allowLink(href: string, path: string): boolean; changed(): void },
  ) {}
  get settled(): Promise<boolean> {
    const pending = [...this.rows.values()].flatMap((row) =>
      [...row.properties.values()].flatMap((field) =>
        field.pending === undefined ? [] : [field.pending],
      ),
    );
    return Promise.all(pending.map((field) => field.ready)).then(
      (outcomes) =>
        outcomes.every((outcome) => outcome.type === 'ready') &&
        pending.every((field) => field.canCommit()),
    );
  }
  update(state: CommandSessionSnapshot): void {
    this.restorePresentation(state);
    this.retainCreatedProjects(state);
    const iteration = state.exchanges.filter((exchange) => exchange.role === 'user').length;
    const next = new Map<string, CommandProjectFields>();
    const projects = this.selected(state);
    for (const [key, row] of this.rows)
      if (!projects.has(key)) {
        this.release(row);
        this.rows.delete(key);
      }
    for (const [key, project] of projects) {
      const row = this.row(key);
      row.title.textContent =
        project.label === undefined ? project.name : `${project.label}: ${project.name}`;
      const change = project.change;
      this.projectChanges(state, project, change, { iteration, next });
      if (change !== undefined) this.touched.add(key);
      row.host.dataset['sessionChanged'] = String(this.touched.has(key));
      this.status(row, project, change);
      for (const id of ['start', 'end']) this.date(row, project, id, change);
      this.properties(row, project, change);
    }
    this.retainPresentation(state, next);
    this.host.hidden = projects.size === 0;
  }
  private retainCreatedProjects(state: CommandSessionSnapshot): void {
    for (const entry of state.journal) {
      if (
        entry.change.kind !== 'project-create' ||
        entry.state !== 'settled' ||
        entry.effects !== 'committed' ||
        entry.receipt === undefined
      )
        continue;
      const result = checkedWriteResult({ ok: true, receipt: entry.receipt });
      if (!result.ok || !('project' in result.receipt)) continue;
      const saved = result.receipt.project;
      if (
        state.entities.projects.some(
          (project) => project.target === saved.target && project.revision === saved.revision,
        )
      )
        this.touched.add(saved.target);
    }
  }
  private restorePresentation(state: CommandSessionSnapshot): void {
    if (this.sessionId === state.id) return;
    const retained = this.options.memory.presentation?.get(state.id);
    this.touched = new Set(retained?.touched);
    this.previous =
      retained?.proposalRevision === state.proposal.revision
        ? (retained.projects ?? new Map())
        : new Map();
    this.sessionId = state.id;
  }
  private retainPresentation(
    state: CommandSessionSnapshot,
    next: ReadonlyMap<string, CommandProjectFields>,
  ): void {
    this.previous = next;
    const memory = (this.options.memory.presentation ??= new Map());
    memory.set(state.id, {
      ...memory.get(state.id),
      proposalRevision: state.proposal.revision,
      owners: memory.get(state.id)?.owners ?? new Map(),
      projects: next,
      touched: new Set([...(memory.get(state.id)?.touched ?? []), ...this.touched]),
    });
  }
  private projectChanges(
    state: CommandSessionSnapshot,
    project: ProjectPresentation,
    change: ProjectChange | undefined,
    context: { iteration: number; next: Map<string, CommandProjectFields> },
  ): void {
    this.changed = new Set();
    this.comparison = values(project);
    if (change === undefined) return;
    const previous = this.previous.get(project.key);
    const paint = projectFields(
      project,
      change,
      context.iteration,
      previous?.revision === project.basis ? previous : undefined,
    );
    context.next.set(project.key, paint);
    if (state.presentation?.changes === 'cumulative')
      this.changed = changedFields(paint.current, this.comparison);
    else {
      this.changed = paint.changed;
      this.comparison = paint.comparison;
    }
  }
  private selected(state: CommandSessionSnapshot): ReadonlyMap<string, ProjectPresentation> {
    const projects = new Map<string, ProjectPresentation>();
    for (const project of state.entities.projects)
      if (state.focus.some((focus) => focus.kind === 'project' && focus.target === project.target))
        projects.set(project.target, savedProject(project));
    for (const change of state.proposal.changes) {
      const presentation = projectProposal(change);
      if (presentation !== undefined) projects.set(presentation.key, presentation);
    }
    return projects;
  }
  taskHost(project: string): HTMLElement | undefined {
    const row = this.rows.get(project);
    if (row === undefined) return;
    row.tasks ??= row.host.createDiv({
      cls: 'abyss-command-tree abyss-command-project-tasks',
      attr: { 'aria-label': commandMessage('New tasks') },
    });
    return row.tasks;
  }
  private row(key: string): ProjectRow {
    const existing = this.rows.get(key);
    if (existing !== undefined) return existing;
    const host = this.host.createDiv({ cls: 'abyss-project-dashboard-header' });
    const status = host.createSpan({ cls: 'abyss-status-pill abyss-project-dashboard-status' });
    const title = host.createSpan({ cls: 'abyss-project-dashboard-title' });
    const owner = this.component.addChild(new Component());
    const row = {
      host,
      status,
      title,
      owner,
      properties: new Map<string, PropertyRow>(),
      dates: new Map<string, ProjectDate>(),
    };
    this.rows.set(key, row);
    return row;
  }
  private properties(
    row: ProjectRow,
    project: ProjectPresentation,
    change: ProjectChange | undefined,
  ): void {
    const ids = new Set(['description', ...(change?.fields ?? []).map((field) => field.fieldId)]);
    for (const id of ['start', 'end']) ids.delete(id);
    for (const id of row.properties.keys()) if (!ids.has(id)) this.removeProperty(row, id);
    for (const id of ids) this.property(row, project, id, change);
  }
  private property(
    row: ProjectRow,
    project: ProjectPresentation,
    id: string,
    change: ProjectChange | undefined,
  ): void {
    const { assignment, value } = displayField(project, id, change);
    const previousMarkdown = this.previousMarkdown(id);
    if (value == null && (previousMarkdown === undefined || previousMarkdown === '')) {
      this.removeProperty(row, id);
      return;
    }
    const catalog = buildConfiguredProjectFieldCatalog(this.options.projectSettings());
    const field = this.propertyRow(row, id);
    field.label.textContent =
      findProjectFieldById(catalog, id)?.label ?? commandMessage('Unavailable property');
    this.dateChange(field.host, assignment?.value, id);
    field.host.inert = field.host.dataset['change'] === 'removed';
    field.value.dataset['taskSourcePath'] = project.sourcePath ?? '';
    this.prepareProperty(field, {
      row,
      project,
      id,
      value,
      previousMarkdown,
    });
  }
  private previousMarkdown(id: string): string | undefined {
    return this.changed.has(id) ? this.comparison.get(id)?.markdown : undefined;
  }
  private prepareProperty(
    field: PropertyRow,
    input: {
      row: ProjectRow;
      project: ProjectPresentation;
      id: string;
      value: ProjectFieldValueV1 | null | undefined;
      previousMarkdown: string | undefined;
    },
  ): void {
    const { row, project, id, value, previousMarkdown } = input;
    field.pending = field.text.prepare({
      source: {
        target: { type: 'display', key: `${project.key}:${id}` },
        markdown: value == null ? (previousMarkdown ?? '') : projectMetadataText(value),
        path: project.sourcePath ?? '',
        presentation: id === 'description' ? 'description' : 'markdown',
      },
      decoration: {
        kind: 'complete',
        removed: value === null,
        ...(previousMarkdown === undefined || value === null ? {} : { previousMarkdown }),
      },
      callbacks: {
        app: this.options.app,
        isCurrent: () => this.rows.get(project.key) === row,
        beforeOpenLink: async ({ href, sourcePath }) =>
          project.sourcePath !== undefined && this.callbacks.allowLink(href, sourcePath),
        onRenderFailure: () => {
          field.value.textContent = commandMessage('Could not display property.');
        },
      },
    });
    const pending = field.pending;
    void pending.ready.then(
      () => {
        if (field.pending === pending) pending.commit();
      },
      () => {
        if (field.pending === pending)
          field.value.textContent = commandMessage('Could not display property.');
      },
    );
  }
  private propertyRow(row: ProjectRow, id: string): PropertyRow {
    const previous = row.properties.get(id);
    if (previous !== undefined) return previous;
    const host = row.host.createDiv({ cls: 'abyss-project-dashboard-property' });
    host.dataset['projectField'] = id;
    const label = host.createSpan({ cls: 'abyss-project-dashboard-property-label' });
    const value = host.createDiv({ cls: id === 'description' ? 'abyss-project-description' : '' });
    const owner = row.owner.addChild(new Component());
    const field: PropertyRow = {
      host,
      label,
      value,
      owner,
      text: new RetainedTaskText(value, owner),
    };
    owner.registerDomEvent(value, 'focusout', () => {
      value.win.queueMicrotask(() => {
        if (field.pending?.commit() === true) this.callbacks.changed();
      });
    });
    row.properties.set(id, field);
    return field;
  }
  private removeProperty(row: ProjectRow, id: string): void {
    const field = row.properties.get(id);
    if (field === undefined) return;
    field.pending?.cancel();
    delete field.pending;
    field.text.destroy();
    row.owner.removeChild(field.owner);
    field.host.remove();
    row.properties.delete(id);
  }
  private release(row: ProjectRow): void {
    for (const field of row.properties.values()) field.text.destroy();
    this.component.removeChild(row.owner);
    row.host.remove();
  }
  private status(
    row: ProjectRow,
    project: ProjectPresentation,
    change: ProjectChange | undefined,
  ): void {
    const value = displayedStatus(project, change);
    const configured = this.configuredStatus(value);
    applyProjectStatusPresentation(row.status, configured);
    row.status.textContent = projectStatusLabel(value, configured, change);
    row.status.dataset['change'] =
      change?.statusId === undefined || !this.changed.has('status') ? '' : 'changed';
    const previous = this.comparison.get('status')?.status;
    if (previous !== undefined && this.changed.has('status')) {
      decorateTaskTextDifference(
        row.status,
        statusLabel(previous, this.configuredStatus(previous)),
      );
    }
  }
  private configuredStatus(value: ProjectStatusV1): ProjectStatus | undefined {
    return value.state === 'configured'
      ? this.options.projectSettings().statuses.find((status) => status.id === value.id)
      : undefined;
  }
  private date(
    row: ProjectRow,
    project: ProjectPresentation,
    id: string,
    change: ProjectChange | undefined,
  ): void {
    const { assignment, value } = displayField(project, id, change);
    const previous = this.changed.has(id) ? this.comparison.get(id)?.markdown : undefined;
    const displayed = value ?? previous;
    if (displayed == null || displayed === '') {
      this.removeDate(row, id);
      return;
    }
    const date = row.dates.get(id) ?? this.createDate(row, id);
    const text = this.dateText(displayed);
    date.label.textContent = text;
    date.element.setAttribute(
      'aria-label',
      `${id === 'start' ? commandMessage('Start') : commandMessage('End')}: ${text}`,
    );
    this.dateChange(date.element, assignment?.value, id);
    if (this.changed.has(id)) this.dateDifference(date.label, previous, value === null);
  }
  private dateDifference(label: HTMLElement, previous: string | undefined, removed: boolean): void {
    decorateTaskTextDifference(
      label,
      previous === undefined || previous === '' ? '' : this.dateText(previous),
      undefined,
      removed,
    );
  }
  private removeDate(row: ProjectRow, id: string): void {
    row.dates.get(id)?.element.remove();
    row.dates.delete(id);
  }
  private createDate(row: ProjectRow, id: string): ProjectDate {
    const element = row.host.createSpan({ cls: 'abyss-project-dashboard-date' });
    const followingDate = id === 'start' ? row.dates.get('end')?.element : undefined;
    const property = row.properties.values().next().value;
    row.host.insertBefore(element, followingDate ?? property?.host ?? null);
    const date = { element, label: createProjectDateParts(element, id) };
    row.dates.set(id, date);
    return date;
  }
  private dateText(value: ProjectFieldValueV1): string {
    return (
      formatProjectPrettyDate(
        value,
        this.host.ownerDocument.defaultView?.navigator.language ?? 'en',
      ) ?? String(value)
    );
  }
  private dateChange(
    element: HTMLElement,
    value: ProjectFieldValueV1 | null | undefined,
    id: string,
  ): void {
    let change = '';
    if (value === null && this.changed.has(id)) change = 'removed';
    else if (value !== undefined && this.changed.has(id)) change = 'changed';
    element.dataset['change'] = change;
  }
  destroy(): void {
    for (const row of this.rows.values()) this.release(row);
    this.rows.clear();
  }
}

function displayField(
  project: ProjectPresentation,
  id: string,
  change: ProjectChange | undefined,
): {
  assignment: { readonly value: ProjectFieldValueV1 | null } | undefined;
  original: ProjectFieldValueV1 | undefined;
  value: ProjectFieldValueV1 | null | undefined;
} {
  const assignment = change?.fields?.find((field) => field.fieldId === id);
  const original = fieldValue(project, id);
  return { assignment, original, value: assignment === undefined ? original : assignment.value };
}
function projectStatusLabel(
  value: ProjectStatusV1,
  configured: ProjectStatus | undefined,
  change: ProjectChange | undefined,
): string {
  if (
    change?.kind === 'project-create' &&
    change.statusId === undefined &&
    change.schema.defaultStatusId === undefined
  )
    return commandMessage('Default status');
  return statusLabel(value, configured);
}
