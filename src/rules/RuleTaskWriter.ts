import {
  durationMinutes,
  localDate,
  localTime,
  sameTag,
  sameTaskNodeRef,
  taskNodeAtSourcePath,
  taskNodeRootRef,
  type CommentRef,
  type FieldUpdate,
  type PreparedTaskEditCommand,
  type SubtaskSnapshot,
  type TaskCheckedMutationApi,
  type TaskCommandResult,
  type TaskNodeRef,
  type TaskPatch,
  type TaskSnapshot,
  type TaskStatusMutationOutcome,
} from '../tasks';
import type { RuleIntent } from './ruleSchema';

export interface RuleArchiveJournal {
  before(destination: string): Promise<void>;
  settled(): Promise<void>;
}
export interface RuleWriteOutcome {
  readonly state:
    'changed' | 'unchanged' | 'stale' | 'retryable' | 'skipped' | 'partial' | 'failed';
  readonly message?: string;
  readonly retainsSource?: () => boolean;
}
type WriterArguments = [
  intent: RuleIntent,
  target: TaskNodeRef,
  comment: CommentRef | undefined,
  current: () => boolean,
  journal: RuleArchiveJournal,
];
export type RuleTaskWriter = (...args: WriterArguments) => Promise<RuleWriteOutcome>;

function invalidOutcome(result: Extract<TaskCommandResult, { type: 'invalid' }>): RuleWriteOutcome {
  if (result.issues.some((issue) => issue.code === 'invalid-target' && issue.field === 'target'))
    return { state: 'stale' };
  const code = result.issues[0]?.code;
  if (code === 'invalid-title')
    return { state: 'skipped', message: 'Keep a nonempty task title on a single line.' };
  if (code === 'inverted-span')
    return { state: 'skipped', message: 'The start date must be on or before the due date.' };
  if (code === 'unsafe-comment-continuation')
    return { state: 'skipped', message: 'Use a separate inline-code span on each comment line.' };
  return {
    state: 'skipped',
    message:
      'Check the source task and this action. The requested change would produce invalid task Markdown.',
  };
}
function outcome(result: TaskCommandResult): RuleWriteOutcome {
  if (result.type === 'ok') return { state: result.changed ? 'changed' : 'unchanged' };
  if (result.type === 'blocked')
    return { state: 'skipped', message: 'An active dependency blocks completion.' };
  if (result.type === 'partial')
    return {
      state: 'partial',
      message: 'Inspect the source and destination before resuming the rule.',
    };
  if (result.type === 'io-error')
    return {
      state: 'failed',
      message:
        result.contentState === 'unknown'
          ? 'The task write could not be confirmed.'
          : 'The task write failed.',
    };
  return result.type === 'invalid' ? invalidOutcome(result) : { state: 'stale' };
}
function statusOutcome(
  status: TaskStatusMutationOutcome,
  current: () => boolean,
): RuleWriteOutcome {
  if (status.type === 'rejected') {
    switch (status.reason) {
      case 'revision-changed':
        return { state: current() ? 'retryable' : 'stale' };
      case 'semantics-changed':
        return { state: 'stale' };
      case 'missing-default-status':
        return {
          state: 'skipped',
          message: 'Choose a default status for this status type in Settings.',
        };
      case 'unsupported-status':
        return { state: 'skipped', message: 'Choose a status that exists in this vault.' };
      case 'source-unavailable':
        return { state: 'skipped', message: 'The task’s source note is unavailable.' };
      case 'incomplete-read':
        return {
          state: 'retryable',
          message: 'Waiting for the task index to finish reading the vault.',
        };
      case 'unsupported-precondition':
        return {
          state: 'skipped',
          message: 'The task’s status could not be verified before the change.',
        };
    }
  }
  return outcome(status.result);
}

function field<T, V>(after: T | null, parse: (value: T) => V): FieldUpdate<V> {
  return after === null ? { type: 'clear' } : { type: 'set', value: parse(after) };
}
function difference(left: readonly string[], right: readonly string[]): string[] {
  return left.filter((tag) => !right.some((other) => sameTag(tag, other)));
}
function fieldPatch(intent: RuleIntent): TaskPatch | undefined {
  if (intent.field === 'title') return { markdownTitle: { type: 'set', value: intent.after } };
  if (intent.field === 'tags')
    return {
      tags: {
        add: difference(intent.after, intent.before),
        remove: difference(intent.before, intent.after),
      },
    };
  if (intent.field === 'priority') return { priority: { type: 'set', value: intent.after } };
  if (intent.field === 'time') return { time: field(intent.after, localTime) };
  if (intent.field === 'duration') return { duration: field(intent.after, durationMinutes) };
  if (intent.field === 'due' || intent.field === 'scheduled' || intent.field === 'start')
    return { [intent.field]: field(intent.after, localDate) };
  return undefined;
}
function commandFor(
  intent: RuleIntent,
  target: TaskNodeRef,
  comment: CommentRef | undefined,
): PreparedTaskEditCommand | undefined {
  if (intent.field === 'description')
    return { type: 'set-description', target, text: intent.after };
  if (intent.field === 'comment')
    return comment === undefined
      ? undefined
      : { type: 'update-comment', comment, text: intent.after };
  const patch = fieldPatch(intent);
  if (patch === undefined) return undefined;
  if (target.type === 'task') return { type: 'patch', target, patch };
  return { type: 'patch', target, patch };
}

type Node = TaskSnapshot | SubtaskSnapshot;
const readField: Record<RuleIntent['field'], (node: Node, comment?: CommentRef) => unknown> = {
  title: (n) => n.markdownTitle,
  status: (n) => n.statusSymbol,
  description: (n) => n.description ?? null,
  running: (n) => n.timeEntries.some((e) => e.state === 'running'),
  archive: () => false,
  priority: (n) => n.priority,
  tags: (n) => n.tags,
  start: (n) => n.planning.start ?? null,
  due: (n) => n.planning.due ?? null,
  scheduled: (n) => n.planning.scheduled ?? null,
  duration: (n) => n.planning.duration ?? null,
  time: (n) => n.planning.time ?? null,
  comment: (node, comment) =>
    node.comments.find(
      (c) =>
        c.ref.relativeLine === comment?.relativeLine &&
        c.ref.originalMarkdown === comment.originalMarkdown,
    )?.text,
};
function reviewedValue(
  intent: RuleIntent,
  node: Node,
  target: TaskNodeRef,
  comment?: CommentRef,
): RuleWriteOutcome | undefined {
  if (
    intent.field === 'comment' &&
    (comment === undefined || !sameTaskNodeRef(comment.parent, target))
  )
    return { state: 'stale' };
  const value = JSON.stringify(readField[intent.field](node, comment));
  if (value === JSON.stringify(intent.after)) return { state: 'unchanged' };
  return value === JSON.stringify(intent.before) ? undefined : { state: 'stale' };
}
async function archive(
  service: TaskCheckedMutationApi,
  target: TaskNodeRef,
  current: () => boolean,
  journal: RuleArchiveJournal,
): Promise<RuleWriteOutcome> {
  if (target.type !== 'task')
    return { state: 'skipped', message: 'Only root tasks can be archived.' };
  const plan = await service.planArchive();
  if (plan.type !== 'ready')
    return { state: 'failed', message: 'The archive destination is unavailable.' };
  if (!current()) return { state: 'stale' };
  await journal.before(plan.filePath);
  const result = await plan.execute(target.ref, current);
  if (
    result.type !== 'partial' &&
    !(result.type === 'io-error' && result.contentState === 'unknown')
  )
    await journal.settled();
  return outcome(result);
}

/** Translate a planned field change only while its original occurrence and observed value agree. */
async function writeReviewed(
  service: TaskCheckedMutationApi,
  root: TaskSnapshot,
  args: WriterArguments,
): Promise<RuleWriteOutcome> {
  const [intent, target, comment, current, journal] = args;
  const node = taskNodeAtSourcePath(root, target);
  if (node === undefined) return { state: 'stale' };
  const mismatch = reviewedValue(intent, node, target, comment);
  if (mismatch !== undefined) return mismatch;
  if (intent.field === 'archive') return await archive(service, target, current, journal);
  if (intent.field === 'running')
    return outcome(await service.setOwnedTracking(target, intent.after, current));
  if (intent.field === 'status')
    return statusOutcome(
      await service.setCheckedStatus(root, target, intent.after, current),
      current,
    );
  const command = commandFor(intent, target, comment);
  if (command === undefined) return { state: 'stale' };
  const plan = await service.prepare(root, [command]);
  return outcome(plan.type === 'ready' ? await plan.commit(current) : plan.result);
}
export function createRuleTaskWriter(service: TaskCheckedMutationApi): RuleTaskWriter {
  return async (...args) => {
    try {
      const [intent, target, comment, current, journal] = args;
      if (!current()) return { state: 'stale' };
      const resolution = service.queries.resolve(taskNodeRootRef(target));
      if (resolution.type !== 'exact') return { state: 'stale' };
      let retainsSource: (() => boolean) | undefined;
      const guard = Object.assign(() => current(), {
        candidate: (check: () => boolean) => {
          retainsSource = check;
        },
      });
      const result = await writeReviewed(service, resolution.task, [
        intent,
        target,
        comment,
        guard,
        journal,
      ]);
      return result.state === 'changed' &&
        result.message === undefined &&
        retainsSource !== undefined
        ? { ...result, retainsSource }
        : result;
    } catch {
      return { state: 'failed', message: 'The rule action could not be confirmed.' };
    }
  };
}
