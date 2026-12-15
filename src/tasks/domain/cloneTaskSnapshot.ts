import type {
  SubtaskSnapshot,
  TaskCommentSnapshot,
  TaskNodeRef,
  TaskSnapshot,
  TaskStatus,
} from './types';

export function cloneNodeRef(ref: TaskNodeRef): TaskNodeRef {
  if (ref.type === 'task') return { type: 'task', ref: { ...ref.ref } };
  return {
    type: 'subtask',
    ref: {
      ...ref.ref,
      parent: cloneNodeRef(ref.ref.parent),
    },
  };
}

function cloneComment(comment: TaskCommentSnapshot): TaskCommentSnapshot {
  return {
    ...comment,
    ...(comment.timestamp === undefined ? {} : { timestamp: { ...comment.timestamp } }),
    ref: { ...comment.ref, parent: cloneNodeRef(comment.ref.parent) },
  };
}

type NodeCopies = Map<TaskSnapshot | SubtaskSnapshot, TaskSnapshot | SubtaskSnapshot>;

function cloneSubtask(
  task: SubtaskSnapshot,
  statusForSymbol?: (symbol: string) => TaskStatus,
  copies?: NodeCopies,
): SubtaskSnapshot {
  const copy = {
    ...task,
    status: statusForSymbol?.(task.statusSymbol) ?? task.status,
    ref: { ...task.ref, parent: cloneNodeRef(task.ref.parent) },
    planning: { ...task.planning },
    tags: [...task.tags],
    dependsOn: [...task.dependsOn],
    subtasks: task.subtasks.map((child) => cloneSubtask(child, statusForSymbol, copies)),
    comments: task.comments.map(cloneComment),
  };
  copies?.set(task, copy);
  return copy;
}

/**
 * Reclassify a detached aggregate without changing persisted identity or source bytes.
 * Callers that retain individual occurrences can collect their copies in the same pass.
 */
export function taskSnapshotWithStatuses(
  task: TaskSnapshot,
  statusForSymbol?: (symbol: string) => TaskStatus,
  copies?: NodeCopies,
): TaskSnapshot {
  const copy = {
    ...task,
    status: statusForSymbol?.(task.statusSymbol) ?? task.status,
    ref: { ...task.ref },
    planning: { ...task.planning },
    tags: [...task.tags],
    dependsOn: [...task.dependsOn],
    subtasks: task.subtasks.map((child) => cloneSubtask(child, statusForSymbol, copies)),
    comments: task.comments.map(cloneComment),
    source: { ...task.source },
    presentation: { ...task.presentation },
  };
  copies?.set(task, copy);
  return copy;
}

export function cloneTaskSnapshot(task: TaskSnapshot): TaskSnapshot {
  return taskSnapshotWithStatuses(task);
}
