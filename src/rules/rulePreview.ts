import { prefixedTag, sameTag } from '../markdown/tagSyntax';
import { shiftLocalDate } from '../tasks/domain/localDateMath';
import { localDate } from '../tasks/domain/valueObjects';
import type { RuleCompute } from './RuleComputer';
import type { RuleFact } from './ruleFacts';
import { localLinkTargets, resolveLocalLinks, sampleLinkResolver } from './ruleLinks';
import {
  ruleCatalog,
  type RuleAction,
  type RuleCondition,
  type RuleDateField,
  type RuleDateSource,
  type RuleDefinition,
  type RulePredicate,
  type RuleRelation,
  type RuleStatusCatalog,
} from './ruleSchema';
import { ruleRequiresWorker } from './ruleValidation';
import type { RulePreview } from './ruleWork';

export type PreviewEdits = Readonly<
  Record<string, { title?: string; description?: string; comment?: string }>
>;
interface PreviewOptions {
  today: string;
  statuses: RuleStatusCatalog;
  compute: RuleCompute;
}
type Sample = { -readonly [K in keyof RuleFact]: RuleFact[K] };
const titles: Record<string, string> = {
  task: 'Prepare release notes',
  parent: 'Publish release',
  child: 'Check the draft',
  blocker: 'Approve copy',
  dependent: 'Publish the update',
};
function textSample(pattern: string): string {
  // Common literal/capture patterns get a readable witness. The worker decides whether it matches.
  return (
    pattern
      .replace(/\\[dD]/gu, '17')
      .replace(/\\[wW]/gu, 'notes')
      .replace(/\\s/gu, ' ')
      .replace(/\(\?:/gu, '(')
      .replace(/\[a-z\]/giu, 'a')
      .replace(/\[0-9\]/gu, '7')
      .replace(/[\^$+?*()]/gu, '')
      .replace(/\\([.:-])/gu, '$1')
      .split('|')[0]
      ?.trim() ?? 'Draft'
  );
}
type TextTest = Extract<
  RulePredicate,
  { field: 'title' | 'description' | 'comment' | 'recurrence' | 'filePath' }
>;
type DayTest = Extract<RulePredicate, { field: RuleDateField }>;
type EnumTest = Extract<
  RulePredicate,
  { field: 'status' | 'category' | 'priority' | 'kind' | 'blocking' | 'onCompletion' | 'running' }
>;
function isText(p: RulePredicate): p is TextTest {
  return ['title', 'description', 'comment', 'recurrence', 'filePath'].includes(p.field);
}
function isDay(p: RulePredicate): p is DayTest {
  return ruleCatalog.dates.some((d) => d === p.field);
}
function isEnum(p: RulePredicate): p is EnumTest {
  return ['status', 'category', 'priority', 'kind', 'blocking', 'onCompletion', 'running'].includes(
    p.field,
  );
}
function textWitness(p: TextTest): string {
  if (p.op === 'empty') return '';
  if (p.op === 'present') return p.field === 'recurrence' ? 'every week' : 'Draft ready for review';
  return p.op === 'regex' ? textSample(p.value) : p.value;
}
function beforeText(p: TextTest, f: Sample): string {
  const value = textWitness(p);
  const old = p.field === 'comment' ? f.comments[0]?.text : f[p.field];
  if (old === undefined || old === '' || (p.op !== 'contains' && p.op !== 'present')) return value;
  if (p.op === 'present' || old.includes(value)) return old;
  if (p.field === 'filePath') return `${value.replace(/\/$/u, '')}/${old}`;
  return `${old} ${value}`;
}
function shifted(day: string, by: number): string {
  return shiftLocalDate(localDate(day), by) ?? day;
}
function count(value: number, op: string): number {
  return Math.max(0, Math.min(12, value + (op === 'greater' ? 1 : 0) - (op === 'less' ? 1 : 0)));
}
function linkBlocker(blocker: Sample, dependent: Sample): void {
  blocker.dependencyId = blocker.id;
  if (!dependent.dependsOn.includes(blocker.id))
    dependent.dependsOn = [...dependent.dependsOn, blocker.id];
}
class RuleSampleBuilder {
  readonly nodes = new Map<string, Sample>();
  readonly subject: Sample;
  constructor(private readonly options_abyssPrivate: PreviewOptions) {
    this.subject = this.node('task');
  }
  private node(id: string, label = id): Sample {
    const previous = this.nodes.get(id);
    if (previous !== undefined) return previous;
    const value: Sample = {
      id,
      title: titles[label] ?? 'Review changes',
      filePath: 'Projects/Release.md',
      line: this.nodes.size,
      tags: [],
      dependsOn: [],
      linkedNotes: [],
      comments: [],
      status: this.options_abyssPrivate.statuses.find((s) => s.type === 'todo')?.symbol ?? ' ',
      priority: 'D',
      running: false,
      onCompletion: 'keep',
    };
    this.nodes.set(id, value);
    return value;
  }
  private relation_abyssPrivate(task: Sample, relation: RuleRelation, n = 0): Sample {
    const labels: Record<RuleRelation, string> = {
      parent: 'parent',
      ancestors: 'parent',
      children: 'child',
      descendants: 'child',
      blockers: 'blocker',
      dependents: 'dependent',
    };
    const label = labels[relation];
    const id = (task.id === 'task' ? '' : `${task.id}-`) + label + (n === 0 ? '' : String(n + 1));
    const other = this.node(id, label);
    if (label === 'parent') {
      task.parentId = other.id;
      if (other.tags.length === 0) other.tags = ['#release'];
    }
    if (label === 'child') other.parentId = task.id;
    if (label === 'blocker') {
      linkBlocker(other, task);
      other.due ??= this.options_abyssPrivate.today;
    }
    if (label === 'dependent') linkBlocker(task, other);
    return other;
  }
  condition(c: RuleCondition, f: Sample): void {
    if (c.kind === 'predicate') {
      this.predicate(c, f);
      return;
    }
    if (c.kind === 'group') {
      if (c.match === 'none') return;
      for (const child of c.match === 'any' ? c.children.slice(0, 1) : c.children)
        this.condition(child, f);
      return;
    }
    if (c.quantifier === 'none') return;
    const related = this.relation_abyssPrivate(f, c.relation);
    if (c.where !== undefined) this.condition(c.where, related);
  }
  private text(
    p: Extract<
      RulePredicate,
      { field: 'title' | 'description' | 'comment' | 'recurrence' | 'filePath' }
    >,
    f: Sample,
  ): void {
    const value = beforeText(p, f);
    if (p.field === 'comment') {
      f.comments = value === '' ? [] : [{ id: `${f.id}-comment`, text: value }];
      return;
    }
    if (p.field === 'description' || p.field === 'recurrence') {
      if (value === '') {
        delete f[p.field];
      } else {
        f[p.field] = value;
      }
      return;
    }
    f[p.field] = value;
  }
  private status(p: Extract<RulePredicate, { field: 'category' | 'status' }>, f: Sample): void {
    const catalog = this.options_abyssPrivate.statuses;
    const s = catalog.find(
      (s) => ((p.field === 'category' ? s.type : s.symbol) === p.value) === (p.op === 'equals'),
    );
    if (s !== undefined) f.status = s.symbol;
  }
  private dates(
    p: Extract<
      RulePredicate,
      { field: 'due' | 'start' | 'scheduled' | 'created' | 'completion' | 'cancelled' }
    >,
    f: Sample,
  ): void {
    if (p.op === 'empty') {
      delete f[p.field];
      return;
    }
    const reference = typeof p.value === 'object' ? p.value : undefined;
    const day = reference?.source === 'fixed' ? reference.day : this.options_abyssPrivate.today;
    const offset = (reference?.offset ?? 0) + Number(p.op === 'after') - Number(p.op === 'before');
    f[p.field] = shifted(day, offset);
  }
  private predicate(p: RulePredicate, f: Sample): void {
    if (isText(p)) {
      this.text(p, f);
      return;
    }
    if (isDay(p)) {
      this.dates(p, f);
      return;
    }
    if (isEnum(p)) {
      this.enumValue(p, f);
      return;
    }
    this.scalar(p, f);
  }
  private enumValue(p: EnumTest, f: Sample): void {
    if (p.field === 'status' || p.field === 'category') {
      this.status(p, f);
      return;
    }
    if (p.field === 'blocking') {
      this.blocking(p, f);
      return;
    }
    this.simpleEnum_abyssPrivate(p, f);
  }
  private blocking(p: Extract<EnumTest, { field: 'blocking' }>, f: Sample): void {
    const alternative = p.value === 'clear' ? 'blocked' : 'clear';
    const state = p.op === 'equals' ? p.value : alternative;
    if (state === 'blocked') this.relation_abyssPrivate(f, 'blockers');
    else f.dependsOn = state === 'unresolved' ? ['missing'] : [];
  }
  private simpleEnum_abyssPrivate(
    p: Exclude<EnumTest, { field: 'status' | 'category' | 'blocking' }>,
    f: Sample,
  ): void {
    switch (p.field) {
      case 'priority':
        f.priority =
          p.op === 'equals' ? p.value : (ruleCatalog.priorities.find((v) => v !== p.value) ?? 'D');
        break;
      case 'onCompletion':
        f.onCompletion = (p.value === 'delete') === (p.op === 'equals') ? 'delete' : 'keep';
        break;
      case 'running':
        f.running = p.value === (p.op === 'equals');
        break;
      case 'kind':
        if ((p.value === 'subtask') === (p.op === 'equals'))
          this.relation_abyssPrivate(f, 'parent');
        break;
    }
  }
  private scalar(p: Exclude<RulePredicate, TextTest | DayTest | EnumTest>, f: Sample): void {
    switch (p.field) {
      case 'tags':
        if (p.op !== 'lacks') f.tags = [...new Set([...f.tags, prefixedTag(p.value)])];
        else f.tags = f.tags.filter((t) => !sameTag(t, prefixedTag(p.value)));
        break;
      case 'linkedNote': {
        const path = `${p.value.replace(/\/$/u, '')}/Release brief.md`;
        f.linkedNotes = [...new Set([...f.linkedNotes, path])];
        f.title += ` [[${path.replace(/\.md$/u, '')}]]`;
        break;
      }
      case 'childCount':
        for (let i = 0; i < count(p.value, p.op); i++) this.relation_abyssPrivate(f, 'children', i);
        break;
      case 'commentCount':
        f.comments = Array.from(
          { length: count(p.value, p.op) },
          (_, i) =>
            f.comments[i] ?? {
              id: `${f.id}-comment${i}`,
              text: 'Draft ready for review',
            },
        );
        break;
      case 'duration':
        this.duration(p, f);
        break;
      case 'time':
        this.time(p, f);
        break;
    }
  }
  private duration(p: Extract<RulePredicate, { field: 'duration' }>, f: Sample): void {
    if (p.op === 'empty') {
      delete f.duration;
      return;
    }
    f.duration =
      p.op === 'present'
        ? 30
        : Math.max(1, p.value + Number(p.op === 'greater') - Number(p.op === 'less'));
  }
  private time(p: Extract<RulePredicate, { field: 'time' }>, f: Sample): void {
    if (p.op === 'empty') {
      delete f.time;
      return;
    }
    if (p.op === 'less') {
      f.time = '00:00';
      return;
    }
    f.time = p.op === 'greater' ? '23:59' : (p.value ?? '09:00');
  }
  private source(s: RuleDateSource, f: Sample): void {
    if (s.source === 'latestBlockerDue') this.relation_abyssPrivate(f, 'blockers');
    if (s.source === 'parent')
      this.relation_abyssPrivate(f, 'parent')[s.field] ??= this.options_abyssPrivate.today;
    if (s.source === 'task') f[s.field] ??= this.options_abyssPrivate.today;
  }
  private seedClear(a: Extract<RuleAction, { kind: 'clear' }>, f: Sample): void {
    const values: Pick<Required<Sample>, typeof a.field> = {
      priority: 'B',
      duration: 30,
      time: '09:00',
      description: 'Draft ready for review',
      due: this.options_abyssPrivate.today,
      start: this.options_abyssPrivate.today,
      scheduled: this.options_abyssPrivate.today,
    };
    Object.assign(f, { [a.field]: values[a.field] });
  }
  private action(a: RuleAction, f: Sample): void {
    if (a.kind === 'clear') this.seedClear(a, f);
    if (a.kind === 'setPriority' && a.value === f.priority) f.priority = 'B';
    if (a.kind === 'setStatus' && a.target !== 'self') this.relation_abyssPrivate(f, a.target);
    if (a.kind === 'copyParentTags') this.relation_abyssPrivate(f, 'parent');
    if (a.kind === 'stopTimer') f.running = true;
    if (a.kind === 'removeTag') f.tags = [...new Set([...f.tags, prefixedTag(a.value)])];
    if (a.kind === 'setDate') this.source(a.source, f);
  }
  actions(rule: RuleDefinition): void {
    for (const action of rule.then) this.action(action, this.subject);
  }
  edits(values: PreviewEdits): void {
    for (const [id, value] of Object.entries(values)) {
      const f = this.nodes.get(id);
      if (f === undefined) continue;
      if (value.title !== undefined) f.title = value.title;
      if (value.description !== undefined) f.description = value.description;
      if (value.comment !== undefined)
        f.comments = [
          { id: f.comments[0]?.id ?? `${id}-comment`, text: value.comment },
          ...f.comments.slice(1),
        ];
    }
  }
}
export async function previewRule(
  rule: RuleDefinition,
  options: PreviewOptions,
  signal: AbortSignal,
  edits: PreviewEdits = {},
): Promise<RulePreview> {
  const builder = new RuleSampleBuilder(options);
  builder.actions(rule);
  builder.condition(rule.when, builder.subject);
  builder.edits(edits);
  const facts = [...builder.nodes.values()];
  const previewNotes = [...new Set(facts.flatMap((f) => f.linkedNotes))];
  const resolve = sampleLinkResolver(previewNotes);
  for (const fact of facts)
    fact.linkedNotes = resolveLocalLinks(
      localLinkTargets(fact.title, fact.description, fact.comments),
      fact.filePath,
      resolve,
    );
  const result = await options.compute(
    'preview',
    {
      rules: [rule],
      facts,
      previewNotes,
      subjects: [builder.subject.id],
      today: options.today,
      statuses: options.statuses,
    },
    ruleRequiresWorker(rule),
    signal,
  );
  if (result.mode !== 'preview')
    throw Error(result.mode === 'error' ? result.message : 'Could not preview this rule.');
  return result.preview;
}
