import { collapseLinks } from '../markdown/links';
import { PRIORITY_LEVELS } from '../priority';
import { durationMinutes, formatDurationMinutes, type TaskPriority } from '../tasks';
import { fieldChanges } from './rulePlanChanges';
import type { RuleIntent, RuleStatusCatalog } from './ruleSchema';

interface RuleNoticeRow {
  readonly name: string;
  readonly results: readonly string[];
  readonly more: boolean;
}
export interface RuleRunNotice {
  readonly title: string;
  readonly parent?: string;
  readonly focus?: string;
  readonly rules: readonly RuleNoticeRow[];
  readonly tasks: number;
  readonly subtasks: boolean;
  readonly otherRules: number;
  readonly issue?: string;
}
export interface RuleNoticeContext {
  readonly title: string;
  readonly parent?: string;
  readonly rule: string;
  readonly group?: { occurrence: string; title: string };
}

function tagResult(intent: Extract<RuleIntent, { field: 'tags' }>): string {
  const changes = fieldChanges(intent);
  const first = changes[0];
  if (changes.length === 1 && first?.tag !== undefined)
    return first.after === 'true' ? `Added ${first.tag}` : `Removed ${first.tag}`;
  return `Updated ${changes.length} tags`;
}

function result(intent: RuleIntent, statuses: RuleStatusCatalog): string {
  if (intent.field === 'status') {
    const name = statuses.find((item) => item.symbol === intent.after)?.name ?? `[${intent.after}]`;
    return `Status set to ${name}`;
  }
  if (intent.field === 'priority') return priorityResult(intent.after);
  if (intent.field === 'tags') return tagResult(intent);
  if (intent.field === 'running') return intent.after ? 'Started timer' : 'Stopped timer';
  return contentResult(intent.field, intent.after);
}
function priorityResult(value: TaskPriority): string {
  if (value === 'D') return 'Cleared priority';
  return `Priority set to ${PRIORITY_LEVELS.find((level) => level.value === value)?.label ?? value}`;
}

function contentResult(
  field: Exclude<RuleIntent['field'], 'status' | 'priority' | 'tags' | 'running'>,
  value: string | number | boolean | null,
): string {
  if (field === 'title') return 'Renamed task';
  if (field === 'comment') return 'Updated comment';
  if (field === 'archive') return 'Archived task';
  if (field === 'description')
    return value === null ? 'Cleared description' : 'Updated description';
  if (field === 'duration')
    return typeof value === 'number'
      ? `Duration set to ${formatDurationMinutes(durationMinutes(value))}`
      : 'Cleared duration';
  const labels = {
    start: 'Start date',
    due: 'Due date',
    scheduled: 'Scheduled date',
    time: 'Time',
  } as const;
  const label = labels[field];
  return value === null ? `Cleared ${label.toLowerCase()}` : `${label} set to ${value}`;
}

function distinctTargets(counts: ReadonlyMap<string, ReadonlySet<string>>): number {
  if (counts.size === 1) return counts.values().next().value?.size ?? 0;
  const all = new Set<string>();
  for (const targets of counts.values()) for (const target of targets) all.add(target);
  return all.size;
}

/** A sweep keeps one task heading and a bounded sample of confirmed effects across its rules. */
export class RuleRunChanges {
  constructor(private readonly statuses: () => RuleStatusCatalog) {}
  private catalog: RuleStatusCatalog | undefined;
  private task: string | undefined;
  private title = '';
  private parent: string | undefined;
  private group: RuleNoticeContext['group'] | undefined;
  private readonly rows = new Map<string, { name: string; results: string[]; more: boolean }>();

  get tracksGroup(): boolean {
    return this.task === undefined || this.group !== undefined;
  }
  needsContext(occurrence: string): boolean {
    return this.tracksGroup || this.task === occurrence;
  }
  record(occurrence: string, intent: RuleIntent, info: RuleNoticeContext): void {
    if (this.task === undefined) {
      this.task = occurrence;
      this.group = info.group;
    }
    if (this.task === occurrence) {
      this.title = intent.field === 'title' ? intent.after : info.title;
      this.parent = info.parent;
      this.addResult(intent, info);
    }
    if (this.group?.occurrence !== info.group?.occurrence) this.group = undefined;
    else this.group = info.group;
  }
  private addResult(intent: RuleIntent, info: RuleNoticeContext): void {
    let row = this.rows.get(intent.ruleId);
    if (row === undefined) {
      if (this.rows.size >= 2) return;
      row = { name: info.rule, results: [], more: false };
      this.rows.set(intent.ruleId, row);
    }
    if (row.more) return;
    if (intent.field === 'status') this.catalog ??= this.statuses();
    const label = result(intent, this.catalog ?? []);
    if (row.results.includes(label)) return;
    if (row.results.length < 2) row.results.push(label);
    else row.more = true;
  }

  notice(
    counts: ReadonlyMap<string, ReadonlySet<string>>,
    issue?: string,
  ): RuleRunNotice | undefined {
    if (this.task === undefined) return undefined;
    const tasks = distinctTargets(counts);
    const group = tasks > 1 ? this.group : undefined;
    const parent = tasks === 1 ? this.parent : undefined;
    return {
      title: collapseLinks(group?.title ?? this.title),
      ...(parent === undefined ? {} : { parent: collapseLinks(parent) }),
      ...(group === undefined ? {} : { focus: collapseLinks(this.title) }),
      rules: [...this.rows.values()],
      tasks,
      subtasks:
        group !== undefined &&
        ![...counts.values()].some((targets) => targets.has(group.occurrence)),
      otherRules: counts.size - this.rows.size,
      ...(issue === undefined ? {} : { issue }),
    };
  }
}
