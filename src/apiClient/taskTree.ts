import type { TaskTreeV1 } from '../../api';

/** Walk the issued task occurrences in source order without flattening every subtree. */
export function* taskNodes(tree: TaskTreeV1 | null): Generator<TaskTreeV1> {
  if (tree === null) return;
  yield tree;
  for (const child of tree.children) yield* taskNodes(child);
}

export function findTaskNode(
  tree: TaskTreeV1 | null,
  target: string | undefined,
): TaskTreeV1 | undefined {
  for (const node of taskNodes(tree)) if (node.target === target) return node;
  return undefined;
}

export function treeTargets(tree: TaskTreeV1 | null, targets: Set<string>): void {
  for (const node of taskNodes(tree)) targets.add(node.target);
}

export function taskTreeIndex(tree: TaskTreeV1 | null): Map<string, TaskTreeV1> {
  const result = new Map<string, TaskTreeV1>();
  for (const node of taskNodes(tree)) result.set(node.target, node);
  return result;
}
