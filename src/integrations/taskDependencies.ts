import type {
  ApiResultV1,
  EditTaskDependenciesV1,
  TaskDependenciesV1,
  TaskDependencyChangeV1,
  TaskDependencyEdgeV1,
  TaskDependencyEndpointV1,
  TaskDependencyMutationResultV1,
  TaskDependencyPairV1,
  TaskDependencyPreviewV1,
  TaskDependencyRelationV1,
  TaskDtoV1,
  TasksApiV1,
} from '../../api';
import {
  sameTaskNodeRef,
  taskNodeSourceLine,
  type TaskDependencyEdit,
  type TaskDependencyEditResult,
  type TaskDependencyQueryApi,
  type TaskDependencyRelation,
  type TaskNodeRef,
  type TaskNodeSnapshot,
  type TaskReadNode,
} from '../tasks';
import type { TaskApiContext } from './TaskApiProvider';
import type { createTaskApiMutations } from './taskApiMutations';
import { lifecycleError, readError, readFailure, readTaskNode, taskReader } from './taskApiReads';
import { toTaskDto } from './taskDto';
import {
  boundedArray,
  integer,
  invalid,
  namespace,
  record,
  text,
  validated,
  validateReadOptions,
} from './validation';
import { apiError, freezeValue } from './values';

export interface DependencyPorts {
  readonly queries: Pick<TaskDependencyQueryApi, 'dependencies'>;
  canEditDependencies(change: TaskDependencyEdit): boolean;
  editDependencies(change: TaskDependencyEdit): Promise<TaskDependencyEditResult>;
}
type Client = Omit<Parameters<typeof createTaskApiMutations>[0], 'mutations'>;
type Snapshot = { node: TaskReadNode; dto: TaskDtoV1 };
type Prepared = { preview: TaskDependencyPreviewV1; edit: TaskDependencyEdit };
type GraphApi = Required<
  Pick<TasksApiV1['tasks'], 'dependencies' | 'previewDependencies' | 'editDependencies'>
>;

const MAX_RELATIONS = 500;

function tooManyRelations(): ReturnType<typeof readError> {
  return readError(
    'resource',
    'RESOURCE_LIMIT',
    `A task cannot have more than ${MAX_RELATIONS} direct connections in a dependency request.`,
  );
}
function connectionDeltas(change: TaskDependencyChangeV1): Map<string, number> {
  const counts = new Map<string, number>();
  for (const action of ['add', 'remove'] as const) {
    const delta = action === 'add' ? 1 : -1;
    for (const { blocker, dependent } of change[action]) {
      for (const { target } of [blocker, dependent])
        counts.set(target, (counts.get(target) ?? 0) + delta);
    }
  }
  return counts;
}
function parseEndpoint(raw: unknown): TaskDependencyEndpointV1 {
  const fields = record(raw, ['target', 'expectedRevision']);
  return {
    target: text(fields['target'], 512),
    expectedRevision: text(fields['expectedRevision'], 512),
  };
}
function parseChange(fields: Record<string, unknown>): TaskDependencyChangeV1 {
  const pairs = new Set<string>();
  const parse = (v: unknown): TaskDependencyEdgeV1 => {
    const e = record(v, ['blocker', 'dependent']);
    const blocker = parseEndpoint(e['blocker']),
      dependent = parseEndpoint(e['dependent']);
    const key = JSON.stringify([blocker.target, dependent.target]);
    if (blocker.target === dependent.target || pairs.has(key)) return invalid();
    pairs.add(key);
    return { blocker, dependent };
  };
  const add = boundedArray(fields['add'], 100, 0).map(parse);
  const remove = boundedArray(fields['remove'], 100 - add.length, 0).map(parse);
  if (pairs.size === 0) return invalid();
  return { add, remove };
}
function parseWrite(raw: unknown): EditTaskDependenciesV1 {
  const fields = record(raw, ['add', 'remove', 'requestId', 'expiresAt', 'expectedGeneration']);
  return {
    ...parseChange(fields),
    expectedGeneration: integer(fields['expectedGeneration'], 0),
    requestId: namespace(fields['requestId']),
    expiresAt: integer(fields['expiresAt']),
  };
}
function parseQuery(raw: unknown): Parameters<GraphApi['dependencies']>[0] {
  const fields = record(raw, ['target', 'expectedRevision']);
  return {
    target: text(fields['target'], 512),
    ...(fields['expectedRevision'] === undefined
      ? {}
      : { expectedRevision: text(fields['expectedRevision'], 512) }),
  };
}
function stale(): ReturnType<typeof readError> {
  return readError(
    'conflict',
    'REVISION_CONFLICT',
    'The dependency graph or a task changed. Read the tasks and preview again.',
  );
}
function invalidGraph(): ReturnType<typeof readError> {
  return readError(
    'validation',
    'INVALID_DEPENDENCY',
    'Check for cycles, duplicate or missing links, and invalid or ambiguous task IDs and dependency fields.',
  );
}
function addressOf({ root, target }: TaskNodeSnapshot): TaskReadNode['address'] {
  return {
    filePath: root.ref.filePath,
    rootLine: root.ref.line,
    rootRevision: root.ref.revision,
    nodeOffset: taskNodeSourceLine(target) - root.ref.line,
  };
}
function relatedTask(
  api: TaskApiContext,
  link: Extract<TaskDependencyRelation, { type: 'resolved' }>,
): ApiResultV1<TaskDtoV1> {
  const { target } = link.task;
  const read = api.reads.node(addressOf(link.task));
  if (read.type === 'error') return readFailure(read.reason);
  if (!sameTaskNodeRef(target, read.value.value.target)) return stale();
  if (!api.reads.canDisclose(read.value.address)) return readFailure('unavailable');
  const id = api.identities.project(read.value, read.observation.semanticsRevision);
  if (!id.ok) return id;
  return { ok: true, value: toTaskDto(read.value, id.value) };
}
function relations(
  api: TaskApiContext,
  links: readonly TaskDependencyRelation[],
): ApiResultV1<TaskDependencyRelationV1[]> {
  const result: TaskDependencyRelationV1[] = [];
  for (const link of links) {
    const { dependencyId } = link;
    if (link.type !== 'resolved') {
      result.push({ type: link.type === 'unavailable' ? 'missing' : 'ambiguous', dependencyId });
      continue;
    }
    const dto = relatedTask(api, link);
    if (!dto.ok) return dto;
    result.push({ type: 'resolved', dependencyId, state: link.state, task: dto.value });
  }
  return { ok: true, value: result };
}
function outgoing(
  api: TaskApiContext,
  links: readonly TaskDependencyRelation[],
  task: TaskDtoV1,
): ApiResultV1<TaskDependencyRelationV1[]> {
  if (task.authoredId !== undefined && links.length > 0) {
    const owner = api.reads.resolve({ authoredId: task.authoredId });
    if (owner.type === 'error') return readFailure(owner.reason);
    if (owner.value.ambiguous || owner.value.truncated)
      return { ok: true, value: [{ type: 'ambiguous', dependencyId: task.authoredId }] };
  }
  return relations(api, links);
}
function visibleCandidates(api: TaskApiContext, links: readonly TaskDependencyRelation[]): boolean {
  // During a scope refresh even an ambiguous link or a count can reveal an excluded neighbor.
  for (const link of links) {
    if (link.type === 'resolved' && !api.reads.canDisclose(addressOf(link.task))) return false;
    if (
      link.type === 'ambiguous' &&
      link.candidates.some((task) => !api.reads.canDisclose(addressOf(task)))
    )
      return false;
  }
  return true;
}
function neighbors(
  api: TaskApiContext,
  ports: DependencyPorts,
  query: ReturnType<typeof parseQuery>,
): ApiResultV1<TaskDependenciesV1> {
  const coverage = api.reads.coverage();
  if (coverage.type === 'error') return readFailure(coverage.reason);
  const source = readTaskNode(api, query.target);
  if (!source.ok) return source;
  const { dto: task, node } = source.value;
  if (query.expectedRevision !== undefined && query.expectedRevision !== task.revision)
    return stale();
  const links = ports.queries.dependencies(node.value.target);
  if (!visibleCandidates(api, links.blockedBy) || !visibleCandidates(api, links.blocks))
    return readFailure('unavailable');
  if (links.blocks.length + links.blockedBy.length > MAX_RELATIONS) return tooManyRelations();
  const blockedBy = relations(api, links.blockedBy);
  if (!blockedBy.ok) return blockedBy;
  const blocks = outgoing(api, links.blocks, task);
  if (!blocks.ok) return blocks;
  return freezeValue({
    ok: true,
    value: {
      ...api.observation(coverage.observation),
      task,
      activeBlockedByCount: links.activeBlockedByCount,
      blockedBy: blockedBy.value,
      blocks: blocks.value,
    },
  });
}
function endpoints(
  api: TaskApiContext,
  change: TaskDependencyChangeV1,
): ApiResultV1<Map<string, Snapshot>> {
  const nodes = new Map<string, Snapshot>();
  for (const { target, expectedRevision } of [...change.add, ...change.remove].flatMap((e) => [
    e.blocker,
    e.dependent,
  ])) {
    let node = nodes.get(target);
    if (node === undefined) {
      const read = readTaskNode(api, target);
      if (!read.ok) return read;
      node = read.value;
      nodes.set(target, node);
    }
    if (node.dto.revision !== expectedRevision) return stale();
  }
  return { ok: true, value: nodes };
}
function incident(
  ports: DependencyPorts,
  target: TaskNodeRef,
): NonNullable<TaskDependencyEdit['guard']>[number] | undefined {
  const graph = ports.queries.dependencies(target);
  const blockers: TaskNodeRef[] = [];
  for (const link of graph.blockedBy) {
    if (link.type !== 'resolved') return undefined;
    blockers.push(link.task.target);
  }
  return { target, blockers, dependents: graph.blocks.map((link) => link.task.target) };
}
function dependencyGuard(
  ports: DependencyPorts,
  all: readonly Snapshot[],
  change: TaskDependencyChangeV1,
): ApiResultV1<NonNullable<TaskDependencyEdit['guard']>> {
  const deltas = connectionDeltas(change);
  const guard = [];
  for (const node of all) {
    const links = incident(ports, node.node.value.target);
    if (links === undefined) return invalidGraph();
    const degree =
      links.blockers.length + links.dependents.length + (deltas.get(node.dto.target) ?? 0);
    if (degree > MAX_RELATIONS) return tooManyRelations();
    guard.push(links);
  }
  return { ok: true, value: guard };
}
function prepare(
  api: TaskApiContext,
  ports: DependencyPorts,
  change: TaskDependencyChangeV1,
  expected?: number,
): ApiResultV1<Prepared> {
  const coverage = api.reads.coverage();
  if (coverage.type === 'error') return readFailure(coverage.reason);
  const { generation, scopeRevision, semanticsRevision } = coverage.observation;
  if (expected !== undefined && generation !== expected) return stale();
  const read = endpoints(api, change);
  if (!read.ok) return read;
  const all = [...read.value.values()];
  const paths = all.map((s) => s.dto.source.path);
  const busy = api.checkWritePath(...paths);
  if (busy !== undefined) return busy;
  const currentLinks = dependencyGuard(ports, all, change);
  if (!currentLinks.ok) return currentLinks;
  const guard = currentLinks.value;
  const lookup = ({ target }: TaskDependencyEndpointV1): Snapshot =>
    read.value.get(target) ?? invalid();
  const edge = ({
    blocker,
    dependent,
  }: TaskDependencyEdgeV1): TaskDependencyEdit['add'][number] => ({
    blocker: lookup(blocker).node.value.target,
    dependent: lookup(dependent).node.value.target,
  });
  const pair = ({ blocker, dependent }: TaskDependencyEdgeV1): TaskDependencyPairV1 => ({
    blocker: lookup(blocker).dto,
    dependent: lookup(dependent).dto,
  });
  const checkBasis = (): boolean => {
    const current = api.reads.coverage();
    return (
      current.type === 'ok' &&
      current.observation.generation === generation &&
      current.observation.scopeRevision === scopeRevision &&
      current.observation.semanticsRevision === semanticsRevision &&
      api.checkWritePath(...paths) === undefined &&
      all.every((s) => api.reads.canDisclose(s.node.address))
    );
  };
  const edit = { guard, checkBasis, add: change.add.map(edge), remove: change.remove.map(edge) };
  if (!ports.canEditDependencies(edit)) return invalidGraph();
  return {
    ok: true,
    value: {
      edit,
      preview: { generation, add: change.add.map(pair), remove: change.remove.map(pair) },
    },
  };
}
function resultFor(
  client: Client,
  input: EditTaskDependenciesV1,
  acceptedAt: number,
  result: TaskDependencyEditResult,
): TaskDependencyMutationResultV1 {
  const base = {
    providerEpoch: client.epoch,
    requestId: input.requestId,
    expiresAt: input.expiresAt,
    acceptedAt,
  };
  if (result.type === 'ok' && result.changed)
    return freezeValue<TaskDependencyMutationResultV1>({
      ok: true,
      receipt: { ...base, outcome: 'changed', effects: 'committed', recovery: 'none' },
    });
  const uncertain = result.type === 'partial';
  const effects = uncertain ? 'unknown' : 'unchanged';
  const recovery = uncertain ? 'reconcile' : 'reread';
  const error =
    uncertain || (result.type === 'failed' && result.result.type === 'io-error')
      ? apiError(
          'io',
          'IO_ERROR',
          'The dependency edit failed. Check the affected tasks before retrying.',
        )
      : stale().error;
  return freezeValue<TaskDependencyMutationResultV1>({
    ok: false,
    error,
    effects,
    recovery,
    receipt: { ...base, outcome: 'failed', effects, recovery },
  });
}
export function createDependencyApi(client: Client, ports: DependencyPorts): GraphApi {
  const { api } = client;
  const run = taskReader(api);
  return {
    dependencies: (raw, options) =>
      run(
        'tasks.dependencies',
        validated(() => parseQuery(raw)),
        options,
        (q) => neighbors(api, ports, q),
      ),
    previewDependencies: (raw, options) =>
      run(
        'tasks.previewDependencies',
        validated(() => parseChange(record(raw, ['add', 'remove']))),
        options,
        (q) => {
          const proposal = prepare(api, ports, q);
          return proposal.ok ? freezeValue({ ok: true, value: proposal.value.preview }) : proposal;
        },
      ),
    editDependencies: async (raw, options) => {
      const request = validated(() => parseWrite(raw));
      const opts = validateReadOptions(options);
      if (!request.ok)
        return freezeValue<TaskDependencyMutationResultV1>({
          ok: false,
          error: request.error,
          effects: 'unchanged',
          recovery: 'none',
        });
      if (!opts.ok)
        return freezeValue<TaskDependencyMutationResultV1>({
          ok: false,
          error: opts.error,
          effects: 'unchanged',
          recovery: 'none',
        });
      const input = request.value;
      return client.requests.executeDependencies(client.consumerId, input, {
        ...opts.value,
        isDisposed: client.isDisposed,
        admit: () => {
          const issue = api.check() ?? lifecycleError(api.reads.capture());
          if (issue !== undefined) return issue;
          const proposal = prepare(api, ports, input, input.expectedGeneration);
          if (!proposal.ok) return proposal;
          return {
            ok: true,
            value: {
              release: () => {},
              execute: async (acceptedAt) =>
                resultFor(
                  client,
                  input,
                  acceptedAt,
                  await ports.editDependencies(proposal.value.edit),
                ),
            },
          };
        },
      });
    },
  };
}
