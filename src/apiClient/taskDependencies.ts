import type { TaskDependenciesV1, TaskDependencyPreviewV1 } from '../../api';
import { observationKey } from './reads';

/** Verify each waiting task once against a single post-write graph. */
export async function matchesDependencyPreview(
  preview: TaskDependencyPreviewV1,
  read: (target: string) => Promise<TaskDependenciesV1>,
): Promise<boolean> {
  const results = new Map<string, TaskDependenciesV1>();
  let basis: string | undefined;
  for (const action of ['add', 'remove'] as const) {
    for (const { blocker, dependent } of preview[action]) {
      const current = results.get(dependent.target) ?? (await read(dependent.target));
      results.set(dependent.target, current);
      basis ??= observationKey(current);
      if (basis !== observationKey(current) || current.task.target !== dependent.target)
        return false;
      const linked = current.blockedBy.some(
        (link) => link.type === 'resolved' && link.task.target === blocker.target,
      );
      if (
        linked !== (action === 'add') ||
        current.blockedBy.some((link) => link.type !== 'resolved')
      )
        return false;
    }
  }
  return true;
}
