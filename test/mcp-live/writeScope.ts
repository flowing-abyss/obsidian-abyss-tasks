import * as z from 'zod/v4';
import type { Scenario } from './scenarios';
import { allowedItems, projectChange, taskChange } from './writePolicy';

type Input = Record<string, unknown>;
const location = z.object({ ref: z.string(), path: z.string() });
const task = location.extend({ title: z.string(), tags: z.array(z.string()).optional() });
type Task = z.infer<typeof task> & { children?: Task[] | undefined };
const taskTree: z.ZodType<Task> = task.extend({
  children: z.lazy(() => z.array(taskTree)).optional(),
});
const dependencyRows = z.object({
  tasks: z.array(
    z.object({
      dependencies: z.object({ blocks: z.array(z.unknown()), blockedBy: z.array(z.unknown()) }),
    }),
  ),
});
const read = z.object({
  projects: z.array(location).default([]),
  tasks: z.array(taskTree).default([]),
  selection: z.string().optional(),
  count: z.number().optional(),
});
const changes = z.array(z.looseObject({ target: z.string() })).min(1);
const destination = z.object({ path: z.string().optional(), project: z.string().optional() });

// The model sees only the actual SDK results. Keep refs that can address this
// request locally, including collections whose preview hides later matches.
export class WriteScope {
  private readonly projects = new Map<string, string>();
  private readonly tasks = new Map<string, string[]>();

  constructor(private readonly scenario: Pick<Scenario, 'id' | 'edits' | 'writes'>) {}

  private edited(path: string) {
    return Object.keys(this.scenario.edits).includes(path);
  }

  private allowedTask(item: Task) {
    if (!this.edited(item.path)) return false;
    switch (this.scenario.id) {
      case 'completion':
      case 'update':
        return item.title === 'Check map' || item.title === 'Review map';
      case 'inbox-tags':
      case 'inbox-routing':
      case 'inbox-triage':
        return (
          item.tags?.includes('#inbox') === true ||
          [...this.tasks.values()].some((titles) => titles.includes(item.title))
        );
      default:
        return true;
    }
  }

  observe(input: Input, output: unknown) {
    const result = read.safeParse(output);
    if (!result.success) return;
    this.retain(input, result.data);
    if (!this.scenario.id.startsWith('dependency-')) return;
    const links = dependencyRows.safeParse(output);
    if (!links.success) return;
    for (const { dependencies: row } of links.data.tasks) {
      for (const neighbor of [...row.blocks, ...row.blockedBy]) {
        const related = task.safeParse(neighbor);
        if (related.success) this.retainTask(related.data);
      }
    }
  }

  private retain(input: Input, { projects, tasks, selection, count }: z.infer<typeof read>) {
    for (const item of projects) if (this.edited(item.path)) this.projects.set(item.ref, item.path);
    for (const item of tasks) this.retainTask(item);
    if (selection === undefined || !this.knownTasks(tasks)) return;
    if (count === tasks.length)
      this.tasks.set(
        selection,
        tasks.map((t) => t.title),
      );
    else if (this.boundedSearch(input)) this.tasks.set(selection, ['']);
  }

  private retainTask(item: Task) {
    if (!this.allowedTask(item)) return;
    this.tasks.set(item.ref, [item.title]);
    if (!this.includesSubtasks()) return;
    for (const child of item.children ?? []) {
      if (child.path === item.path) this.retainTask(child);
    }
  }

  private knownTasks(tasks: Task[]) {
    return tasks.length > 0 && tasks.every((t) => this.tasks.has(t.ref));
  }

  private includesSubtasks() {
    return ['bulk-dates', 'project-shift'].includes(this.scenario.id);
  }

  private boundedSearch(input: Input) {
    if (!this.includesSubtasks()) return false;
    return this.boundedDestination(destination.parse(input));
  }

  private creator(value: unknown) {
    if (this.scenario.id === 'inbox-capture') {
      return value === 'inbox' || z.object({ inbox: z.literal(true) }).safeParse(value).success;
    }
    const result = destination.safeParse(value);
    return result.success && this.boundedDestination(result.data);
  }

  private boundedDestination({ path, project }: z.infer<typeof destination>) {
    return (
      (path !== undefined && this.edited(path)) ||
      (project !== undefined && this.projects.has(project))
    );
  }

  private allowedChange(name: string, change: z.infer<typeof changes>[number]) {
    const { id } = this.scenario;
    if (name === 'update_projects')
      return this.projects.has(change.target) && projectChange(id, change, this.tasks);
    const titles = this.tasks.get(change.target);
    return titles?.every((t) => taskChange(id, t, change, this.projects)) === true;
  }

  private dependencies(input: Input) {
    if (input['changes'] !== undefined) return false;
    const links = z
      .strictObject({ add: z.unknown(), remove: z.unknown() })
      .safeParse(input['dependencies']);
    if (!links.success) return false;
    const edges = z.array(z.strictObject({ blocker: z.string(), dependent: z.string() }));
    const pairs = (raw: unknown) => {
      const checked = edges.safeParse(raw);
      if (!checked.success) return undefined;
      const title = (ref: string) =>
        this.tasks.get(ref)?.length === 1 ? this.tasks.get(ref)?.[0] : undefined;
      return checked.data
        .map((e) => [title(e.blocker), title(e.dependent)].join('→'))
        .sort((a, b) => a.localeCompare(b))
        .join(',');
    };
    const expected =
      this.scenario.id === 'dependency-insert' ? 'Draft→Review,Review→Publish' : 'Publish→Draft';
    return pairs(links.data.remove) === 'Draft→Publish' && pairs(links.data.add) === expected;
  }

  admit(name: string, input: Input) {
    if (!this.scenario.writes.includes(name)) return false;
    if (this.scenario.id.startsWith('dependency-')) return this.dependencies(input);
    if (input['dependencies'] !== undefined) return false;
    if (name === 'create_tasks' && !this.creator(input['destination'])) return false;
    if (name.startsWith('create_')) return allowedItems(this.scenario.id, name, input['items']);
    const result = changes.safeParse(input['changes']);
    return result.success && result.data.every((change) => this.allowedChange(name, change));
  }
}
