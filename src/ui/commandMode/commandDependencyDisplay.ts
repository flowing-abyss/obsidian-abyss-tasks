import type {
  TaskDependenciesV1,
  TaskDependencyPairV1,
  TaskDependencyPreviewV1,
  TaskDependencyRelationV1,
  TaskDtoV1,
} from '../../../api';
import { commandMessage } from '../../ai/commandMessages';
import type { CommandSessionSnapshot } from '../../ai/commandTypes';

function location({ source }: TaskDtoV1): string {
  return `${source.path}:${String(source.line + 1)}`;
}

function dependencyPreview(state: CommandSessionSnapshot): TaskDependencyPreviewV1 | undefined {
  return state.proposal.changes.find((entry) => entry.kind === 'dependencies')?.preview;
}

/** Project only the content. The toolbar and status always follow the live session. */
export function dependencyContent(
  state: CommandSessionSnapshot,
  previous: CommandSessionSnapshot | undefined,
  busy: boolean,
): CommandSessionSnapshot {
  if (state.blocked || (!busy && state.status.kind === 'ready')) return state;
  // A turn selects its final rows after staging the links. During save, readback
  // invalidates whole files and restores their task trees one by one.
  if (
    busy &&
    previous?.id === state.id &&
    dependencyPreview(state) !== undefined &&
    (state.status.kind === 'writing' || previous.proposal.revision !== state.proposal.revision)
  )
    return previous;
  // Dependency reads also serve as evidence for edits. Show only a finished answer or recovery.
  const content = { ...state };
  Reflect.deleteProperty(content, 'dependencyReads');
  return content;
}

type Endpoint = TaskDtoV1 | { unavailable: string };
function neighbor(relation: TaskDependencyRelationV1): Endpoint {
  if (relation.type === 'resolved') return relation.task;
  const label = commandMessage(
    relation.type === 'missing' ? 'Task unavailable' : 'Multiple tasks use this ID',
  );
  return { unavailable: `${label} (${relation.dependencyId})` };
}

function duplicateTitles(
  reads: readonly TaskDependenciesV1[],
  preview?: TaskDependencyPreviewV1,
): Set<string> {
  const seen = new Map<string, string>();
  const duplicates = new Set<string>();
  const visit = (task: TaskDtoV1): void => {
    const previous = seen.get(task.title);
    if (previous !== undefined && previous !== task.target) duplicates.add(task.title);
    seen.set(task.title, task.target);
  };
  for (const read of reads) {
    visit(read.task);
    for (const relation of [...read.blockedBy, ...read.blocks])
      if (relation.type === 'resolved') visit(relation.task);
  }
  if (preview !== undefined)
    for (const pair of [...preview.remove, ...preview.add]) {
      visit(pair.blocker);
      visit(pair.dependent);
    }
  return duplicates;
}

function endpoint(host: HTMLElement, task: Endpoint, duplicates: ReadonlySet<string>): void {
  if ('unavailable' in task) {
    host.createSpan({ text: task.unavailable });
    return;
  }
  const source = location(task);
  const title = task.title === '' ? task.markdownTitle : task.title;
  host.createSpan({
    text: duplicates.has(task.title) || title === '' ? `${title} (${source})` : title,
    attr: { title: source },
  });
}

function edge(
  host: HTMLElement,
  from: Endpoint,
  to: Endpoint,
  duplicates: ReadonlySet<string>,
): HTMLElement {
  const row = host.createDiv();
  endpoint(row, from, duplicates);
  row.createSpan({ cls: 'abyss-command-scope-label', text: ' → ' });
  endpoint(row, to, duplicates);
  return row;
}

function showDependencies(
  host: HTMLElement,
  value: TaskDependenciesV1,
  duplicates: ReadonlySet<string>,
): void {
  const summary = host.createDiv({ cls: 'abyss-command-note' });
  const heading = summary.createDiv({ cls: 'abyss-command-scope-label' });
  endpoint(heading, value.task, duplicates);
  heading.createSpan({
    text: ` · ${commandMessage('Active blockers · {count}', {
      count: String(value.activeBlockedByCount),
    })}`,
  });
  for (const direction of ['blockedBy', 'blocks'] as const) {
    for (const relation of value[direction]) {
      const other = neighbor(relation);
      const row =
        direction === 'blockedBy'
          ? edge(summary, other, value.task, duplicates)
          : edge(summary, value.task, other, duplicates);
      if (relation.type === 'resolved' && relation.state === 'satisfied')
        row.createSpan({
          cls: 'abyss-command-scope-label',
          text: ` · ${commandMessage('Satisfied')}`,
        });
    }
  }
}

function showDependencyPreview(
  host: HTMLElement,
  preview: TaskDependencyPreviewV1,
  duplicates: ReadonlySet<string>,
): void {
  for (const action of ['remove', 'add'] as const) {
    const pairs = preview[action];
    if (pairs.length === 0) continue;
    const summary = host.createDiv({
      cls: 'abyss-command-note',
      attr: { 'data-change': action === 'add' ? 'added' : 'removed' },
    });
    summary.createDiv({
      cls: 'abyss-command-scope-label',
      text: commandMessage(action === 'add' ? 'Add dependency' : 'Remove dependency'),
    });
    for (const { blocker, dependent } of pairs) edge(summary, blocker, dependent, duplicates);
  }
}

function renderRemaining(
  host: HTMLElement,
  preview: TaskDependencyPreviewV1,
  visible: ReadonlyMap<string, string>,
  duplicates: ReadonlySet<string>,
): void {
  // A task outside the current tree or at a different revision still needs a reviewable change.
  const shown = (task: TaskDtoV1): boolean => visible.get(task.target) === task.revision;
  const unmatched = ({ blocker, dependent }: TaskDependencyPairV1): boolean =>
    !shown(blocker) || !shown(dependent);
  const add = preview.add.filter(unmatched);
  const remove = preview.remove.filter(unmatched);
  showDependencyPreview(host, { ...preview, add, remove }, duplicates);
}
export function renderCommandDependencies(
  host: HTMLElement,
  state: CommandSessionSnapshot,
  visible: ReadonlyMap<string, string>,
): void {
  const expanded = host.querySelector('details[open]') !== null;
  host.empty();
  const preview = dependencyPreview(state);
  const reads = state.dependencyReads ?? [];

  const duplicates = duplicateTitles(reads, preview);
  if (preview !== undefined) renderRemaining(host, preview, visible, duplicates);
  if (reads.length === 0) return;
  const section =
    preview === undefined ? host : currentDependencies(host, expanded || state.blocked);
  for (const read of reads) showDependencies(section, read, duplicates);
}
function currentDependencies(host: HTMLElement, open: boolean): HTMLElement {
  const details = host.createEl('details', { cls: 'abyss-command-note' });
  details.open = open;
  details.createEl('summary', {
    cls: 'abyss-command-scope-label',
    text: commandMessage('Current dependencies'),
  });
  return details;
}
