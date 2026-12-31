import type { Component } from 'obsidian';
import type { ContentPlanV1, TaskInitialV1, TaskTreeV1 } from '../../../api';
import { discardedHistoryPreview } from '../../ai/commandHistoryMetadata';
import type { CommandSessionSnapshot } from '../../ai/commandTypes';
import { t, uiFragment, uiText, type UiKey } from '../../languages/messages';
import {
  durationMinutes,
  formatDurationMinutes,
  localDate,
  localTime,
  recurrenceLabel,
  type TaskPlanning,
} from '../../tasks';
import { renderStatusMarker, updateStatusMarker } from '../StatusMarker';
import { runAsyncAction } from '../runAsyncAction';
import {
  mountTaskMetadataDisplay,
  type TaskMetadataDisplay,
  type TaskMetadataDisplayMount,
  type TaskMetadataDisplayOptions,
} from '../taskMetadataDisplay';
import { decorateTaskTextDifference } from '../taskTextDifference';
import type { CommandDependencyBadges } from './CommandDependencyBadges';
import type { CommandTreeOptions } from './CommandTree';
export interface CommandTaskBinding {
  readonly displayOnly: boolean;
  readonly requestedInitial?: TaskInitialV1;
  readonly tree: TaskTreeV1;
  readonly plan?: ContentPlanV1;
  readonly removed: boolean;
}
interface Header {
  readonly marker: HTMLElement;
  readonly metadata: TaskMetadataDisplayMount;
  readonly removed: TaskMetadataDisplayMount;
  instructions?: HTMLElement;
}
function planning(tree: TaskTreeV1): TaskPlanning {
  return {
    ...(tree.dates.start === undefined ? {} : { start: localDate(tree.dates.start) }),
    ...(tree.dates.scheduled === undefined ? {} : { scheduled: localDate(tree.dates.scheduled) }),
    ...(tree.dates.due === undefined ? {} : { due: localDate(tree.dates.due) }),
    ...(tree.time === undefined ? {} : { time: localTime(tree.time) }),
    ...(tree.durationMinutes === undefined
      ? {}
      : { duration: durationMinutes(tree.durationMinutes) }),
  };
}
function changedMetadata(name: string, before: TaskTreeV1 | undefined, tree: TaskTreeV1): boolean {
  if (before === undefined) return false;
  const role = name.split(':')[0];
  if (role === 'recurrence') return before.recurrence !== tree.recurrence;
  if (role === 'time') return before.time !== tree.time;
  if (role === 'duration') return before.durationMinutes !== tree.durationMinutes;
  if (role === 'tag') return !before.tags.includes(name.slice(4));
  return (
    (role === 'start' || role === 'due' || role === 'scheduled') &&
    before.dates[role] !== tree.dates[role]
  );
}
function removedMetadata(
  binding: CommandTaskBinding,
  before: TaskTreeV1 | undefined,
): TaskMetadataDisplay {
  if (before === undefined || binding.plan === undefined) return { planning: {}, tags: [] };
  const current = planning(binding.tree);
  return {
    planning: Object.fromEntries(
      Object.entries(planning(before)).filter(
        ([role]) => current[role as keyof TaskPlanning] === undefined,
      ),
    ),
    ...(before.recurrence !== undefined && binding.tree.recurrence === undefined
      ? { recurrence: before.recurrence }
      : {}),
    tags: before.tags.filter((tag) => !binding.tree.tags.includes(tag)),
  };
}
const clearLabels = {
  priority: 'priority',
  due: 'due',
  scheduled: 'scheduled',
  start: 'start',
  time: 'time',
  durationMinutes: 'duration',
  recurrence: 'recurrence',
  onCompletion: 'onCompletion',
} as const satisfies Record<Exclude<keyof TaskInitialV1, 'tags' | 'statusSymbol'>, UiKey>;
function creationInstructions(binding: CommandTaskBinding): string[] {
  const labels: string[] = [];
  const initial = binding.requestedInitial;
  if (binding.tree.onCompletionExplicit)
    labels.push(
      binding.tree.onCompletion === 'delete'
        ? t('command.deleteOnCompletion')
        : t('command.keepOnCompletion'),
    );
  if (initial === undefined) return labels;
  const removed = initial.tags?.remove ?? [];
  if (removed.length > 0) labels.push(t('command.removeTags', { tags: removed.join(', ') }));
  const cleared = (Object.keys(clearLabels) as Array<keyof typeof clearLabels>)
    .filter((field) => initial[field]?.type === 'clear')
    .map((field) => uiFragment(clearLabels[field]));
  if (cleared.length > 0) labels.push(t('command.clearFields', { fields: cleared.join(', ') }));
  return labels;
}
export class CommandTreeHeader {
  private readonly headers = new WeakMap<HTMLElement, Header>();
  constructor(
    private readonly options: CommandTreeOptions,
    private readonly binding: (key: string) => CommandTaskBinding | undefined,
  ) {}
  render(
    host: HTMLElement,
    owner: Component,
    input: {
      readonly key: string;
      readonly depth: number;
      readonly before: TaskTreeV1 | undefined;
      readonly comparison: TaskTreeV1 | undefined;
      readonly state: CommandSessionSnapshot;
      readonly dependencies: CommandDependencyBadges;
      readonly sessionChanged: boolean;
      readonly added: boolean;
    },
  ): void {
    const binding = this.binding(input.key);
    if (binding === undefined) return;
    this.selection(host, binding.tree.target, input.state);
    host.dataset['sessionChanged'] = String(input.sessionChanged);
    host.style.setProperty('--abyss-command-task-depth', String(input.depth));
    const pending = input.state.proposal.changes.find(
      (change) => change.kind === 'status' && change.target === binding.tree.target,
    );
    const task = {
      statusSymbol: pending?.kind === 'status' ? pending.symbol : binding.tree.statusSymbol,
      priority: binding.tree.priority,
    };
    const metadataOptions = this.metadataOptions(owner);
    const value = this.metadataValue(binding.tree);
    let header = this.headers.get(host);
    if (header === undefined) {
      const marker = renderStatusMarker(host, {
        task,
        registry: this.options.registry,
        interactive: !binding.displayOnly && discardedHistoryPreview(input.state) === undefined,
        onLeftClick: () => {
          this.status(input.key, input.dependencies);
        },
        onContextMenu: () => {},
      });
      host.prepend(marker.closest<HTMLElement>('.abyss-status-control') ?? marker);
      header = {
        marker,
        metadata: mountTaskMetadataDisplay(host, value, metadataOptions),
        removed: mountTaskMetadataDisplay(host, { planning: {}, tags: [] }, metadataOptions),
      };
      header.metadata.host.append(header.removed.host);
      this.headers.set(host, header);
    } else {
      updateStatusMarker(header.marker, { task, registry: this.options.registry });
      header.metadata.update(value, metadataOptions);
    }
    header.removed.update(removedMetadata(binding, input.comparison), metadataOptions);
    header.metadata.host.hidden = ![header.metadata.host, header.removed.host].some(
      (element) => element.hidden === false,
    );
    header.removed.host.inert = true;
    header.marker.dataset['change'] =
      pending !== undefined ||
      (input.comparison !== undefined && input.comparison.statusSymbol !== task.statusSymbol)
        ? 'changed'
        : '';
    input.dependencies.render(binding.tree, host, header.marker);
    this.instructions(host, header, binding);
    this.markChanges(header, input, binding.tree);
  }
  private instructions(host: HTMLElement, header: Header, binding: CommandTaskBinding): void {
    const text = creationInstructions(binding).join(' · ');
    if (text.length === 0) {
      header.instructions?.remove();
      delete header.instructions;
      return;
    }
    header.instructions ??= host.createSpan({ cls: 'abyss-command-scope-label' });
    header.instructions.textContent = text;
  }
  private metadataValue(tree: TaskTreeV1): TaskMetadataDisplay {
    return {
      planning: planning(tree),
      tags: tree.tags,
      ...(tree.recurrence === undefined ? {} : { recurrence: tree.recurrence }),
      ...(tree.source === undefined ? {} : { sourcePath: tree.source.path }),
    };
  }
  private markChanges(
    header: Header,
    input: { comparison: TaskTreeV1 | undefined; added: boolean },
    tree: TaskTreeV1,
  ): void {
    for (const element of header.removed.values.values()) element.dataset['change'] = 'removed';
    for (const [name, element] of header.metadata.values) {
      const changed = input.added || changedMetadata(name, input.comparison, tree);
      element.dataset['change'] = changed ? 'changed' : '';
      decorateTaskTextDifference(
        element,
        changed ? this.previousMetadata(name, input.comparison) : undefined,
      );
    }
  }
  private previousMetadata(name: string, tree: TaskTreeV1 | undefined): string {
    if (tree === undefined) return '';
    const role = name.split(':')[0];
    if (role === 'recurrence')
      return tree.recurrence === undefined ? '' : recurrenceLabel(tree.recurrence);
    if (role === 'time') return tree.time ?? '';
    if (role === 'duration')
      return tree.durationMinutes === undefined
        ? ''
        : formatDurationMinutes(durationMinutes(tree.durationMinutes));
    return this.previousDate(role, tree);
  }
  private previousDate(role: string | undefined, tree: TaskTreeV1): string {
    if (role !== 'start' && role !== 'scheduled' && role !== 'due') return '';
    const date = tree.dates[role];
    return date === undefined ? '' : (this.options.formatDate?.(date) ?? date);
  }
  private selection(host: HTMLElement, target: string, state: CommandSessionSnapshot): void {
    const selected = state.focus.some((focus) => focus.kind === 'task' && focus.target === target);
    if (selected) host.setAttribute('aria-current', 'true');
    else host.removeAttribute('aria-current');
  }
  private metadataOptions(owner: Component): TaskMetadataDisplayOptions {
    return {
      owner,
      suppressToday: false,
      completePlanning: true,
      formatDate: this.options.formatDate ?? ((date) => date),
      getDateClass: this.options.getDateClass ?? (() => ''),
      getTagAppearance: this.options.getTagAppearance ?? (() => undefined),
      showSource: this.options.showSource ?? (() => true),
    };
  }
  private currentStatus(tree: TaskTreeV1): TaskTreeV1['status'] {
    const pending = this.options.owner
      .snapshot()
      .proposal.changes.find((change) => change.kind === 'status' && change.target === tree.target);
    return pending?.kind === 'status'
      ? this.options.registry.typeForSymbol(pending.symbol)
      : tree.status;
  }
  private status(key: string, dependencies: CommandDependencyBadges): void {
    const binding = this.binding(key);
    if (
      binding === undefined ||
      binding.removed ||
      binding.displayOnly ||
      dependencies.blocked(binding.tree.target) ||
      !this.options.isCurrent() ||
      discardedHistoryPreview(this.options.owner.snapshot()) !== undefined
    )
      return;
    const symbol =
      this.currentStatus(binding.tree) === 'done'
        ? this.options.registry.defaultTodo().symbol
        : this.options.registry.defaultDone().symbol;
    const input = { target: binding.tree.target, revision: binding.tree.revision, symbol };
    const work =
      binding.plan === undefined
        ? this.options.owner.applyStatus(input)
        : this.options.owner.stageStatus({
            ...input,
            plan: binding.plan.target,
            expectedPlanRevision: binding.plan.revision,
          });
    runAsyncAction(work, uiText('couldNotChangeTaskStatus'));
  }
}
