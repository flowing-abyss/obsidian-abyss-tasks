import * as z from 'zod/v4';
import type { Scenario } from './scenarios';

type Input = Record<string, unknown>;
const location = z.object({ ref: z.string(), path: z.string() });
const task = location.extend({ title: z.string(), tags: z.array(z.string()).optional() });
const read = z.object({
  projects: z.array(location).default([]),
  tasks: z.array(task).default([]),
  selection: z.string().optional(),
  count: z.number().optional(),
});
const changes = z
  .array(z.object({ target: z.string(), moveToProject: z.string().optional() }))
  .min(1);
const newProjects = z.array(z.object({ name: z.string() })).min(1);
const destination = z.object({ path: z.string().optional(), project: z.string().optional() });

// The model sees only the actual SDK results. Keep refs that can address this
// request locally, including collections whose preview hides later matches.
export class WriteScope {
  private readonly projects = new Set<string>();
  private readonly tasks = new Set<string>();

  constructor(private readonly scenario: Pick<Scenario, 'id' | 'edits' | 'writes'>) {}

  private edited(path: string) {
    return Object.keys(this.scenario.edits).includes(path);
  }

  private allowedTask(item: z.infer<typeof task>) {
    if (!this.edited(item.path)) return false;
    switch (this.scenario.id) {
      case 'completion':
      case 'update':
        return item.title === 'Check map' || item.title === 'Review map';
      case 'inbox-routing':
      case 'inbox-triage':
        return item.tags?.includes('#inbox') === true;
      default:
        return true;
    }
  }

  observe(input: Input, output: unknown) {
    const result = read.safeParse(output);
    if (!result.success) return;
    this.retain(input, result.data);
  }

  private retain(input: Input, { projects, tasks, selection, count }: z.infer<typeof read>) {
    for (const item of projects) if (this.edited(item.path)) this.projects.add(item.ref);
    for (const item of tasks) if (this.allowedTask(item)) this.tasks.add(item.ref);
    if (selection === undefined || !this.knownTasks(tasks)) return;
    if (count === tasks.length || this.boundedSearch(input)) this.tasks.add(selection);
  }

  private knownTasks(tasks: Array<z.infer<typeof task>>) {
    return tasks.length > 0 && tasks.every((t) => this.tasks.has(t.ref));
  }

  private boundedSearch(input: Input) {
    if (!['bulk-dates', 'project-shift'].includes(this.scenario.id)) return false;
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

  admit(name: string, input: Input) {
    if (!this.scenario.writes.includes(name)) return false;
    if (name === 'create_tasks') return this.creator(input['destination']);
    if (name === 'create_projects') {
      const items = newProjects.safeParse(input['items']);
      return items.success && items.data.every((item) => this.edited(`projects/${item.name}.md`));
    }
    const result = changes.safeParse(input['changes']);
    const refs = name === 'update_projects' ? this.projects : this.tasks;
    return (
      result.success &&
      result.data.every(
        ({ target, moveToProject }) =>
          refs.has(target) && (moveToProject === undefined || this.projects.has(moveToProject)),
      )
    );
  }
}
