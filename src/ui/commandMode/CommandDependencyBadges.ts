import { setIcon, setTooltip } from 'obsidian';
import type {
  TaskDependenciesV1,
  TaskDependencyPreviewV1,
  TaskDependencyRelationV1,
  TaskDtoV1,
  TaskTreeV1,
} from '../../../api';
import { commandMessage } from '../../ai/commandMessages';
import type { CommandSessionOwner } from '../../ai/CommandSessionOwner';
import { CommandFailure, type CommandSessionSnapshot } from '../../ai/commandTypes';
import { uiText } from '../../languages/messages';
import type { StatusRegistry } from '../../status/StatusRegistry';
import { isActiveTaskNode } from '../../task-lists/taskNodeMembership';
import { runAsyncAction } from '../runAsyncAction';
import { setStatusMarkerCompletionBlocked } from '../StatusMarker';
import {
  dependencyCompletionBlocked,
  renderDependencyIndicator,
} from '../taskDependencyPresentation';
import type { CommandTaskBinding } from './CommandTreeHeader';

type Direction = 'blockedBy' | 'blocks';
interface Change {
  direction: Direction;
  other: TaskDtoV1;
  remove: boolean;
}
interface Row {
  tree: TaskTreeV1;
  changes: Change[];
  pending: ReadonlyMap<string, boolean>;
  reviewing: boolean;
  saved?: TaskDependenciesV1;
  confirmed?: Summary;
  paint?: () => void;
  blocked?: boolean;
}

function heading(direction: Direction, removed: boolean): string {
  if (direction === 'blockedBy')
    return commandMessage(removed ? 'No longer blocked by' : 'Blocked by');
  return commandMessage(removed ? 'No longer blocks' : 'Blocks');
}

interface Summary {
  activeBlockedByCount: number;
  activeBlocksCount: number;
  hint: string;
}

function changeHint({ direction, remove }: Change, active: boolean, name: string): string {
  const suffix = active || remove ? '' : ` · ${commandMessage('Satisfied')}`;
  return `${remove ? '−' : '+'} ${heading(direction, remove)} · ${name}${suffix}`;
}

function projection(row: Row, label: (task: TaskDtoV1) => string, committed = false): Summary {
  const hints: string[] = [];
  const counts = { blockedBy: row.saved?.activeBlockedByCount ?? 0, blocks: 0 };
  const active = (task: TaskTreeV1 | TaskDtoV1): boolean =>
    row.pending.get(task.target) ?? isActiveTaskNode(task);
  const removed = row.changes.filter((c) => c.remove);
  function savedLink(direction: Direction, link: TaskDependencyRelationV1): void {
    if (link.type === 'ambiguous') {
      hints.push(`${heading(direction, false)} · ${commandMessage('Multiple tasks use this ID')}`);
      return;
    }
    if (link.type !== 'resolved') return;
    // Keep the API's count for ambiguous IDs. Recompute only the resolved edges.
    if (direction === 'blockedBy' && link.state === 'active') counts.blockedBy--;
    if (
      !active(row.tree) ||
      !active(link.task) ||
      removed.some((c) => c.direction === direction && c.other.target === link.task.target)
    )
      return;
    counts[direction]++;
    hints.push(`${heading(direction, false)} · ${label(link.task)}`);
  }
  if (row.saved !== undefined) {
    row.saved.blockedBy.forEach((link) => {
      savedLink('blockedBy', link);
    });
    row.saved.blocks.forEach((link) => {
      savedLink('blocks', link);
    });
  }
  function applyChange(change: Change): void {
    const { direction, other, remove } = change;
    const enabled = active(row.tree) && active(other);
    if (!remove && enabled) {
      counts[direction]++;
      if (committed) hints.push(`${heading(direction, false)} · ${label(other)}`);
    }
    if (!committed) hints.push(changeHint(change, enabled, label(other)));
  }
  row.changes.forEach(applyChange);
  return {
    activeBlockedByCount: counts.blockedBy,
    activeBlocksCount: counts.blocks,
    hint: hints.join('\n'),
  };
}

function paintBadge(
  host: HTMLElement,
  marker: HTMLElement,
  row: Row,
  label: (task: TaskDtoV1) => string,
): void {
  const title = host.querySelector<HTMLElement>('.abyss-task-title-row, .abyss-subtask-title-row');
  if (title === null) return;
  const summary = row.confirmed ?? projection(row, label);
  const blocked = dependencyCompletionBlocked(summary);
  setStatusMarkerCompletionBlocked(marker, blocked);
  row.blocked = blocked;
  if (row.reviewing && !blocked) {
    row.blocked = true;
    const hint = commandMessage('Save or discard the preview before changing task status.');
    marker.setAttribute('aria-disabled', 'true');
    marker.setAttribute('aria-description', hint);
    setTooltip(marker, hint);
  } else marker.removeAttribute('aria-description');
  title.querySelector('.abyss-task-badges')?.remove();
  if (summary.hint === '') return;
  const badges = title.createSpan({ cls: 'abyss-task-badges' });
  title.prepend(badges);
  let indicator = renderDependencyIndicator(badges, summary);
  if (indicator === undefined) {
    // Removing the final edge or adding a satisfied one still needs visible review evidence.
    indicator = badges.createSpan({ cls: 'abyss-dep-indicator', attr: { role: 'img' } });
    setIcon(
      indicator.createSpan({ cls: 'abyss-dep-lock', attr: { 'aria-hidden': 'true' } }),
      row.changes.some((c) => c.remove) ? 'unlink' : 'lock-open',
    );
  }
  indicator.setAttribute('aria-label', summary.hint);
  setTooltip(indicator, summary.hint);
  if (row.changes.length > 0) {
    indicator.dataset['change'] = 'changed';
    host.dataset['sessionChanged'] = 'true';
  }
}

/** Separate from the agent's reads. Retain only the current tree, never saved history or drafts. */
export class CommandDependencyBadges {
  readonly visible = new Map<string, string>();
  private rows = new Map<string, Row>();
  private readonly names = new Map<string, Set<string>>();
  private session = '';
  private generation: number | undefined;
  private controller = new AbortController();
  constructor(
    private readonly owner: CommandSessionOwner,
    private readonly registry: StatusRegistry,
  ) {}
  update(
    state: CommandSessionSnapshot,
    bindings: Iterable<CommandTaskBinding>,
    live: boolean,
  ): void {
    const preview = state.proposal.changes.find(
      (change) => change.kind === 'dependencies',
    )?.preview;
    const previous = live && this.session === state.id ? this.rows : new Map<string, Row>();
    this.session = state.id;
    this.generation = preview?.generation ?? state.dependencyReads?.[0]?.generation;
    this.rows = new Map();
    this.visible.clear();
    this.names.clear();
    this.controller.abort();
    this.controller = new AbortController();
    this.collect(bindings, previous, state, preview !== undefined);
    if (preview !== undefined) this.apply(preview);
    if (live)
      runAsyncAction(this.load(this.controller.signal), uiText('couldNotRenderDependencyBadges'));
  }
  private collect(
    bindings: Iterable<CommandTaskBinding>,
    previous: ReadonlyMap<string, Row>,
    state: CommandSessionSnapshot,
    reviewing: boolean,
  ): void {
    const pending = new Map<string, boolean>();
    for (const change of state.proposal.changes)
      if (change.kind === 'status')
        pending.set(
          change.target,
          isActiveTaskNode({ status: this.registry.typeForSymbol(change.symbol) }),
        );
    // A write in another file can change a lock without changing this task's revision.
    const generation = Math.max(0, ...state.entities.tasks.map((page) => page.generation));
    const reads = new Map(state.dependencyReads?.map((read) => [read.task.target, read]));
    for (const binding of bindings) {
      const target = binding.tree.target;
      const cached = previous.get(target)?.saved;
      this.bind(
        binding,
        pending,
        reviewing,
        reads.get(target) ??
          (cached !== undefined && cached.generation >= generation ? cached : undefined),
      );
    }
    if (state.status.kind === 'saved') this.retainConfirmed(previous);
  }
  private retainConfirmed(previous: ReadonlyMap<string, Row>): void {
    // Saving a link can leave the blocker's Markdown revision unchanged. Show the
    // verified result while refreshing both endpoints, never their pre-save counts.
    for (const [target, row] of this.rows) {
      const old = previous.get(target);
      if (old === undefined || old.changes.length === 0) continue;
      delete row.saved;
      row.confirmed = projection(old, (task) => this.label(task), true);
    }
  }
  private matches(tree: TaskTreeV1, saved: TaskDependenciesV1): boolean {
    return (
      saved.task.target === tree.target &&
      saved.task.revision === tree.revision &&
      (this.generation === undefined || this.generation === saved.generation)
    );
  }
  private bind(
    { tree, removed, displayOnly, plan }: CommandTaskBinding,
    pending: ReadonlyMap<string, boolean>,
    reviewing: boolean,
    saved?: TaskDependenciesV1,
  ): void {
    if (removed || displayOnly || plan !== undefined || tree.source === undefined) return;
    const row: Row = { tree, changes: [], pending, reviewing };
    this.rows.set(tree.target, row);
    this.visible.set(tree.target, tree.revision);
    this.remember(tree);
    if (saved !== undefined && this.matches(tree, saved)) this.attach(row, saved);
  }
  private apply(preview: TaskDependencyPreviewV1): void {
    for (const action of ['remove', 'add'] as const) {
      for (const { blocker, dependent } of preview[action]) {
        this.change(blocker, {
          other: dependent,
          remove: action === 'remove',
          direction: 'blocks',
        });
        this.change(dependent, {
          other: blocker,
          remove: action === 'remove',
          direction: 'blockedBy',
        });
      }
    }
  }
  private change(task: TaskDtoV1, change: Change): void {
    const row = this.rows.get(task.target);
    if (row?.tree.revision !== task.revision) return;
    this.remember(change.other);
    row.changes.push(change);
  }
  private remember(task: TaskTreeV1 | TaskDtoV1): void {
    const targets = this.names.get(task.title) ?? new Set<string>();
    targets.add(task.target);
    this.names.set(task.title, targets);
  }
  private unique(title: string): boolean {
    return title !== '' && this.names.get(title)?.size === 1;
  }
  private label(task: TaskDtoV1): string {
    if (this.unique(task.title)) return task.title;
    const name = task.title === '' ? task.markdownTitle : task.title;
    const parent =
      task.parentTarget === undefined ? undefined : this.rows.get(task.parentTarget)?.tree;
    if (
      parent !== undefined &&
      this.unique(parent.title) &&
      parent.children.filter((child) => child.title === task.title).length === 1
    )
      return `${parent.title} › ${name}`;
    return `${name} (${task.source.path}:${String(task.source.line + 1)})`;
  }
  private attach(row: Row, saved: TaskDependenciesV1): void {
    delete row.confirmed;
    row.saved = saved;
    // A staged completion may unlock this row visually before the write is allowed.
    if (row.pending.size > 0 && saved.activeBlockedByCount > 0) row.reviewing = true;
    for (const link of [...saved.blockedBy, ...saved.blocks])
      if (link.type === 'resolved') this.remember(link.task);
  }
  // Serialize optional reads to avoid exhausting the public client's listener budget on deep trees.
  private async load(signal: AbortSignal): Promise<void> {
    for (const row of this.rows.values()) {
      if (row.saved !== undefined) continue;
      const { target, revision } = row.tree;
      const saved = await this.owner
        .readDependencyBadge({ target, expectedRevision: revision }, signal)
        .catch((error: unknown) => {
          // A stale or inaccessible neighbor must never replace the reviewed proposal.
          if (signal.aborted || error instanceof CommandFailure) return undefined;
          throw error;
        });
      if (signal.aborted) return;
      if (saved === undefined || !this.matches(row.tree, saved)) continue;
      this.attach(row, saved);
      row.paint?.();
    }
  }
  blocked(target: string): boolean {
    // The final selection may still be pending while the previous rows are on screen.
    return (
      this.rows.get(target)?.blocked === true ||
      this.owner.snapshot().proposal.changes.some((change) => change.kind === 'dependencies')
    );
  }
  render(tree: TaskTreeV1, host: HTMLElement, marker: HTMLElement): void {
    const row = this.rows.get(tree.target);
    if (row?.tree !== tree) {
      marker.removeAttribute('aria-description');
      host.querySelector('.abyss-task-badges')?.remove();
      return;
    }
    row.paint = () => {
      paintBadge(host, marker, row, (task) => this.label(task));
    };
    row.paint();
  }
  destroy(): void {
    this.controller.abort();
    this.rows.clear();
  }
}
