import type {
  ProjectDtoV1,
  ProjectFieldAssignmentV1,
  ProjectSchemaV1,
  StatusCatalogV1,
  TaskCreateTreeV1,
} from '../../api';
import {
  invalidProjectField,
  validateProjectDates,
  validateProjectName,
  validProjectStatus,
} from '../apiClient/projects';
import { commandRef } from './commandMessages';
import {
  CommandFailure,
  rethrowClientFailure,
  type CommandChange,
  type CommandFocus,
} from './commandTypes';

export function projectMoveWithDescendantFocus(
  changes: readonly CommandChange[],
  focus: readonly CommandFocus[],
): Extract<CommandChange, { kind: 'project-move' }> | undefined {
  const selected = new Set(
    focus.filter((entry) => entry.kind === 'task').map((entry) => entry.target),
  );
  const contains = (tree: Extract<CommandChange, { kind: 'project-move' }>['before']): boolean =>
    tree.children.some((child) => selected.has(child.target) || contains(child));
  return changes.find(
    (change): change is Extract<CommandChange, { kind: 'project-move' }> =>
      change.kind === 'project-move' && contains(change.before),
  );
}

export function validateCommandProject(
  schema: ProjectSchemaV1,
  input: {
    readonly name?: string;
    readonly fields?: readonly ProjectFieldAssignmentV1[];
    readonly statusId?: string | null;
  },
  before?: ProjectDtoV1,
): void {
  try {
    validateProjectName(input.name);
    if (!validProjectStatus(schema, input.statusId))
      throw new CommandFailure('PROJECT_VALUE', 'Choose a writable configured project status.');
    const fields = input.fields ?? [];
    const fieldId = invalidProjectField(schema, fields);
    if (fieldId !== undefined)
      throw new CommandFailure(
        'PROJECT_VALUE',
        `Use a valid value for writable project field ${fieldId}.`,
      );
    validateProjectDates(fields, before);
  } catch (error) {
    rethrowClientFailure(error);
  }
}

export function projectTaskNodes(trees: readonly TaskCreateTreeV1[] = []): TaskCreateTreeV1[] {
  return trees.flatMap((node) => [node, ...projectTaskNodes(node.children)]);
}

export function projectTaskEdits(
  prior: readonly TaskCreateTreeV1[] | undefined,
  next: readonly TaskCreateTreeV1[] | undefined,
): number {
  if (next === undefined) return 0;
  const before = projectTaskNodes(prior),
    after = projectTaskNodes(next);
  const same = after.filter(
    (node, index) => JSON.stringify(node) === JSON.stringify(before[index]),
  );
  return Math.max(before.length, after.length) - same.length;
}

export async function validateProjectTaskStatuses(
  trees: readonly TaskCreateTreeV1[] | undefined,
  read: () => Promise<StatusCatalogV1>,
): Promise<void> {
  const symbols = projectTaskNodes(trees).flatMap((node) =>
    node.initial?.statusSymbol === undefined ? [] : [node.initial.statusSymbol],
  );
  if (symbols.length === 0) return;
  const catalog = await read();
  if (symbols.some((symbol) => !catalog.items.some((status) => status.symbol === symbol)))
    throw new CommandFailure('UNSUPPORTED_STATUS', commandRef('selectStatus'));
}
