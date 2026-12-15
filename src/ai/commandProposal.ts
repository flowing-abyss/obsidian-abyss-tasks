import type { TaskTreeV1 } from '../../api';
import { findTaskNode, taskNodes, treeTargets } from '../apiClient/taskTree';
import { reconcileCommandLink } from './commandLinks';
import {
  commandMessage,
  noteMoveConflictMessage,
  pendingProjectConflictMessage,
} from './commandMessages';
import { projectTaskNodes } from './commandProjects';
import { commandPlanViews, projectTasksSchema, validatePlanOutput } from './commandSchemas';
import {
  CommandFailure,
  required,
  type CommandChange,
  type CommandFocus,
  type CommandPreparation,
  type CommandSessionSnapshot,
} from './commandTypes';

function nodeValues(tree: TaskTreeV1 | null, result: Map<string, string>): void {
  for (const node of taskNodes(tree))
    result.set(
      node.target,
      JSON.stringify(node, (key, value: unknown) =>
        ['children', 'source', 'target', 'revision', 'parentTarget', 'activity'].includes(key)
          ? undefined
          : value,
      ),
    );
}
export function changeOperations(change: CommandChange): number {
  return 1 + (change.kind === 'project-create' ? projectTaskNodes(change.tasks).length : 0);
}
function affectedNodes(changes: readonly CommandChange[]): number {
  const keys = new Set<string>(),
    plans = new Map<string, Extract<CommandChange, { kind: 'task' }>['plan']>();
  for (const change of changes) {
    if (change.kind === 'task' || change.kind === 'cleanup')
      plans.set(change.plan.target, change.plan);
    else collectSimpleChanges(change, keys);
  }
  for (const change of changes)
    if (change.kind === 'link' && !plans.has(change.plan.target))
      plans.set(change.plan.target, change.plan);
  for (const plan of plans.values()) collectChangedNodes(plan, keys);
  return keys.size;
}
function collectSimpleChanges(change: CommandChange, keys: Set<string>): void {
  if (change.kind === 'status') keys.add(`task:${change.target}`);
  if (change.kind === 'project') keys.add(`project:${change.before.target}`);
  if (change.kind === 'project-create') {
    keys.add(`project:${change.id}`);
    projectTaskNodes(change.tasks).forEach((_, index) =>
      keys.add(`project-task:${change.id}:${index}`),
    );
  }
  if (change.kind === 'project-move')
    for (const node of taskNodes(change.before)) keys.add(`task:${node.target}`);
}
export function changeViews(change: CommandChange): CommandSessionSnapshot['trees'] {
  if (change.kind === 'task') return commandPlanViews(change.plan);
  if (change.kind === 'project-move') return [{ before: change.before, after: change.before }];
  return [];
}
function changePaths(change: CommandChange): ReadonlyArray<string | undefined> {
  if ('plan' in change && change.kind !== 'status') {
    if (change.kind === 'note') return [change.plan.path];
    return [
      change.plan.destination?.path,
      ...commandPlanViews(change.plan).flatMap((v) => [
        v.before?.source?.path,
        v.after?.source?.path,
      ]),
    ];
  }
  if (change.kind === 'project-move') return [change.before.source?.path, change.destination.path];
  if (change.kind === 'project') return [change.before.path];
  return [];
}
function structuralConflict(structural: CommandChange, other: CommandChange): boolean {
  if (
    structural.kind !== 'project-move' &&
    !(structural.kind === 'task' && structural.plan.kind === 'hierarchy')
  )
    return false;
  const paths = new Set(changePaths(structural));
  if (changePaths(other).some((path) => path !== undefined && paths.has(path))) return true;
  return (
    other.kind === 'status' &&
    changeViews(structural).some(
      (view) =>
        findTaskNode(view.before, other.target) !== undefined ||
        findTaskNode(view.after, other.target) !== undefined,
    )
  );
}
function requireComposable(change: CommandChange, changes: readonly CommandChange[]): void {
  if (
    changes.length > 0 &&
    (change.kind === 'dependencies' || changes.some((c) => c.kind === 'dependencies'))
  )
    throw new CommandFailure(
      'DEPENDENCY_CONFLICT',
      commandMessage('Save or discard this preview before preparing a separate dependency change.'),
    );
  if (
    changes.some(
      (pending) => structuralConflict(change, pending) || structuralConflict(pending, change),
    )
  )
    throw new CommandFailure('STRUCTURAL_CONFLICT', commandMessage(noteMoveConflictMessage));
}
function planFocus(focus: readonly CommandFocus[], change: CommandChange): readonly CommandFocus[] {
  if (change.kind !== 'task') return focus;
  if (focus.length === 0) return focus;
  const before = new Set<string>(),
    after = new Set<string>();
  for (const view of changeViews(change)) {
    treeTargets(view.before, before);
    treeTargets(view.after, after);
  }
  return focus.flatMap((entry): CommandFocus[] => {
    if (entry.kind !== 'task') return [entry];
    if (after.has(entry.target))
      return [
        {
          kind: 'task',
          target: entry.target,
          plan: change.plan.target,
          expectedPlanRevision: change.plan.revision,
        },
      ];
    if (entry.plan !== change.plan.target) return [entry];
    return before.has(entry.target) ? [{ kind: 'task', target: entry.target }] : [];
  });
}
function collectChangedNodes(
  plan: Extract<CommandChange, { kind: 'task' }>['plan'],
  keys: Set<string>,
): void {
  const before = new Map<string, string>(),
    after = new Map<string, string>();
  for (const view of commandPlanViews(plan)) {
    nodeValues(view.before, before);
    nodeValues(view.after, after);
  }
  if (plan.kind === 'hierarchy' && plan.after !== null) keys.add(`task:${plan.after.target}`);
  for (const target of new Set([...before.keys(), ...after.keys()]))
    if (before.get(target) !== after.get(target)) keys.add(`task:${target}`);
}
function validateChange(change: CommandChange): void {
  if (
    change.kind === 'project-create' &&
    change.tasks !== undefined &&
    !projectTasksSchema.safeParse(change.tasks).success
  )
    throw new CommandFailure(
      'PROJECT_TASKS',
      commandMessage('Review the task fields and keep each project draft within 19 task nodes.'),
    );
  if (change.kind === 'task' || change.kind === 'cleanup' || change.kind === 'link') {
    validatePlanOutput(change.plan);
    if (
      commandPlanViews(change.plan).some(
        (view) => view.before?.complete === false || view.after?.complete === false,
      )
    )
      throw new CommandFailure(
        'INCOMPLETE_PLAN',
        commandMessage('Read the complete task plan before staging it.'),
      );
  }
}
function validOperationBudget(total: number, increment: number): boolean {
  return (
    Number.isInteger(increment) && increment >= 1 && increment <= 20 && total + increment <= 100
  );
}
function changeKey(c: CommandChange): string {
  switch (c.kind) {
    case 'dependencies':
      return c.kind;
    case 'project-create':
      return c.id;
    case 'project-move':
      return `move:${c.before.target}`;
    case 'project':
      return `project:${c.before.target}`;
    case 'status':
      return `status:${c.target}`;
    case 'note':
      return noteChangeKey(c.plan);
    case 'task':
      return taskChangeKey(c.plan);
    case 'link':
    case 'cleanup':
      return `${c.kind}:${c.plan.target}`;
  }
}
function noteChangeKey(plan: Extract<CommandChange, { kind: 'note' }>['plan']): string {
  return `note:${plan.note?.target ?? plan.target}`;
}
function taskChangeKey(plan: Extract<CommandChange, { kind: 'task' }>['plan']): string {
  return plan.kind === 'hierarchy'
    ? `hierarchy:${plan.target}`
    : `task:${plan.before?.target ?? plan.target}`;
}
function composeChange(previous: CommandChange, next: CommandChange): CommandChange {
  if (previous.kind === 'note' && next.kind === 'note' && previous.plan.target !== next.plan.target)
    throw new CommandFailure(
      'NOTE_REFINEMENT',
      commandMessage('Refine the current note proposal to retain its pending sections.'),
    );
  return composeProjectChange(previous, next);
}
function composeProjectChange(previous: CommandChange, next: CommandChange): CommandChange {
  if (previous.kind !== 'project' || next.kind !== 'project') return next;
  if (
    previous.before.revision !== next.before.revision ||
    previous.before.target !== next.before.target
  )
    throw new CommandFailure('REVISION_CONFLICT', commandMessage(pendingProjectConflictMessage));
  const fields = new Map((previous.fields ?? []).map((field) => [field.fieldId, field]));
  for (const field of next.fields ?? []) fields.set(field.fieldId, field);
  return {
    ...previous,
    ...next,
    before: previous.before,
    ...(previous.fields === undefined && next.fields === undefined
      ? {}
      : { fields: [...fields.values()] }),
  };
}

/** Build the whole patch before the session publishes any part of a refinement. */
export function stageChange(
  state: CommandSessionSnapshot,
  change: CommandChange,
  operations: number,
  preparations: ReadonlyArray<Extract<CommandPreparation, { kind: 'task' }>>,
): Pick<
  CommandSessionSnapshot,
  'preparations' | 'focus' | 'proposal' | 'trees' | 'activeQuestion' | 'status'
> {
  validateChange(change);
  const changes = [...state.proposal.changes];
  requireComposable(change, changes);
  const key = changeKey(change);
  const index = changes.findIndex((c) => changeKey(c) === key);
  if (index < 0) changes.push(change);
  else changes[index] = composeChange(required(changes[index]), change);
  const retained = changes
    .filter((c) => !(c.kind === 'task' && c.plan.before === null && c.plan.after === null))
    .map((entry) =>
      entry.kind === 'link' && change.kind === 'task' && entry.plan.target === change.plan.target
        ? reconcileCommandLink(entry, change.plan, preparations)
        : entry,
    );
  const count = affectedNodes(retained);
  if (count > 50 || !validOperationBudget(state.proposal.operations, operations))
    throw new CommandFailure(
      'BUDGET',
      commandMessage('This proposal is too large. Save or split it first.'),
    );
  return {
    preparations: [...(state.preparations ?? []), ...preparations],
    focus: planFocus(state.focus, change),
    proposal: {
      revision: state.proposal.revision + 1,
      operations: state.proposal.operations + operations,
      changes: retained,
    },
    trees: retained.flatMap(changeViews),
    activeQuestion: null,
    status: { kind: 'ready', message: commandMessage('Ready for review.') },
  };
}
