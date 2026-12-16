import * as z from 'zod';
import type {
  TaskDependenciesV1,
  TaskDependencyChangeV1,
  TaskDependencyEdgeV1,
  TaskDependencyEndpointV1,
  TaskDependencyPairV1,
  TaskDependencyPreviewV1,
  TaskDependencyRelationV1,
  TaskDtoV1,
} from '../../api';
import type { CommandReferenceBook } from './CommandReferenceBook';
import { required } from './commandTypes';

const target = z.string().min(1).max(512).describe('Issued saved task target (t handle).');
const pair = z.strictObject({ blocker: target, dependent: target });
export const dependencyReadSchema = z.strictObject({
  target,
  offset: z.number().int().nonnegative().optional(),
});
export const dependencyChangeLimit = 100;
export const dependencyChangeSchema = z.strictObject({
  add: z.array(pair).max(dependencyChangeLimit),
  remove: z.array(pair).max(dependencyChangeLimit),
});

export function requestedDependencies(
  input: z.infer<typeof dependencyChangeSchema>,
  references: CommandReferenceBook,
): TaskDependencyChangeV1 {
  const edge = ({ blocker, dependent }: z.infer<typeof pair>): TaskDependencyEdgeV1 => ({
    blocker: references.dependencyEndpoint(blocker),
    dependent: references.dependencyEndpoint(dependent),
  });
  return { add: input.add.map(edge), remove: input.remove.map(edge) };
}
export function dependencyTasks(preview: TaskDependencyPreviewV1): TaskDtoV1[] {
  return [...preview.remove, ...preview.add].flatMap(({ blocker, dependent }) => [
    blocker,
    dependent,
  ]);
}
export function reviewedDependencies(preview: TaskDependencyPreviewV1): TaskDependencyChangeV1 {
  const endpoint = ({ target, revision }: TaskDtoV1): TaskDependencyEndpointV1 => ({
    target,
    expectedRevision: revision,
  });
  const edge = ({ blocker, dependent }: TaskDependencyPairV1): TaskDependencyEdgeV1 => ({
    blocker: endpoint(blocker),
    dependent: endpoint(dependent),
  });
  return { add: preview.add.map(edge), remove: preview.remove.map(edge) };
}
/** Keep every edge, but send each saved task to the model only once. */
export function compactDependencyPreview(
  preview: TaskDependencyPreviewV1,
  describe: (task: TaskDtoV1) => object = (task) => task,
): object {
  const tasks = [...new Map(dependencyTasks(preview).map((task) => [task.target, task])).values()];
  const indexes = new Map(tasks.map((task, index) => [task.target, index]));
  const pair = ({ blocker, dependent }: TaskDependencyPairV1): object => ({
    blockerIndex: required(indexes.get(blocker.target)),
    dependentIndex: required(indexes.get(dependent.target)),
  });
  return {
    generation: preview.generation,
    tasks: tasks.map((task, index) => ({ index, ...describe(task) })),
    remove: preview.remove.map(pair),
    add: preview.add.map(pair),
  };
}
export function dependencySubjects(preview: TaskDependencyPreviewV1): object {
  return compactDependencyPreview(preview, ({ title, source }) => ({
    title,
    path: source.path,
    line: source.line + 1,
  }));
}
export function dependencyResult(
  value: TaskDependenciesV1,
  offset: number,
): {
  task: object;
  activeBlockedByCount: number;
  blockedBy: object[];
  blocks: object[];
  complete: boolean;
  nextOffset?: number;
} {
  const task = ({ title, markdownTitle, status, source, target, revision }: TaskDtoV1): object => ({
    title,
    markdownTitle,
    status,
    source,
    target,
    revision,
  });
  const relation = (item: TaskDependencyRelationV1): object =>
    item.type === 'resolved' ? { ...item, task: task(item.task) } : item;
  const owner = task(value.task);
  const blockedBy: object[] = [],
    blocks: object[] = [];
  // Page both directions together. Leave room for the tool envelope and projected references.
  let size = JSON.stringify(owner).length;
  let next = offset;
  const total = value.blockedBy.length + value.blocks.length;
  while (next < total && next - offset < 100) {
    const inbound = next < value.blockedBy.length;
    const link = inbound ? value.blockedBy[next] : value.blocks[next - value.blockedBy.length];
    const item = relation(required(link));
    size += JSON.stringify(item).length + 1;
    if (next > offset && size > 60000) break;
    (inbound ? blockedBy : blocks).push(item);
    next++;
  }
  return {
    task: owner,
    activeBlockedByCount: value.activeBlockedByCount,
    blockedBy,
    blocks,
    complete: next === total,
    ...(next < total ? { nextOffset: next } : {}),
  };
}
