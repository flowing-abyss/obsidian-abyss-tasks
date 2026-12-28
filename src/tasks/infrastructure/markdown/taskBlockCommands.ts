import {
  subtaskRestorationGapIsCurrent,
  type TaskEditCommand,
} from '../../application/TaskRepository';
import { taskNodeChain } from '../../domain/taskCommandTargets';
import type {
  CommentRef,
  SubtaskRef,
  SubtaskSnapshot,
  TaskNodeRef,
  TaskSnapshot,
  TimeEntryRef,
} from '../../domain/types';
import type { TaskBlockEdit, TaskBlockTarget, TaskRootBlock } from './TaskBlockEditor';

export type StructuralTaskEditCommand = Extract<
  TaskEditCommand,
  { readonly type: TaskBlockEdit['type'] }
>;

const timeEntryCommands = {
  'add-time-entry': true,
  'close-time-entry': true,
  'delete-time-entry': true,
  'update-time-entry-note': true,
  'restore-time-entry': true,
} satisfies Partial<Record<StructuralTaskEditCommand['type'], true>>;

type TimeEntryTaskEditCommand = Extract<
  StructuralTaskEditCommand,
  { readonly type: keyof typeof timeEntryCommands }
>;

// Keep the dispatch exhaustive when the Markdown editor gains a block operation.
const blockCommands = {
  'set-description': true,
  'add-subtask': true,
  'restore-subtask': true,
  'delete-subtask': true,
  'reorder-subtask': true,
  'add-comment': true,
  'update-comment': true,
  'delete-comment': true,
  ...timeEntryCommands,
} satisfies Record<TaskBlockEdit['type'], true>;

export function isStructuralCommand(
  command: TaskEditCommand,
): command is StructuralTaskEditCommand {
  return Object.prototype.hasOwnProperty.call(blockCommands, command.type);
}

function isTimeEntryCommand(
  command: StructuralTaskEditCommand,
): command is TimeEntryTaskEditCommand {
  return Object.prototype.hasOwnProperty.call(timeEntryCommands, command.type);
}

export function blockTarget(
  node: TaskSnapshot | SubtaskSnapshot,
  rootBlock: TaskRootBlock,
  relativeLine: number,
): TaskBlockTarget {
  const lineCount =
    'source' in node
      ? rootBlock.toLine - rootBlock.line + 1
      : node.ref.originalBlock.split(/\r?\n/u).length;
  return {
    relativeLine,
    lineCount,
    childRanges: node.subtasks.map((child) => ({
      from: child.ref.relativeLine,
      to: child.ref.relativeLine + child.ref.originalBlock.split(/\r?\n/u).length - 1,
    })),
    ...(node.description !== undefined && { description: node.description }),
  };
}

function legacyLine(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

export function confirmedTargetRelativeLine(
  target: TaskNodeRef,
  rootBlock: TaskRootBlock,
): number | undefined {
  if (target.type === 'task') return 0;
  const rootLines = rootBlock.source.split(/\r?\n/u);
  let line = 0;
  for (const child of taskNodeChain(target)) {
    line += child.relativeLine;
    const expected = child.originalBlock.split(/\r?\n/u).map(legacyLine);
    const current = rootLines.slice(line, line + expected.length);
    if (
      current.length !== expected.length ||
      current.some((value, index) => value !== expected[index])
    ) {
      return undefined;
    }
  }
  return line;
}

function ownsComment(node: TaskSnapshot | SubtaskSnapshot, comment: CommentRef): boolean {
  return node.comments.some(
    (candidate) =>
      candidate.ref.relativeLine === comment.relativeLine &&
      legacyLine(candidate.ref.originalMarkdown) === legacyLine(comment.originalMarkdown),
  );
}

function ownsTimeEntry(node: TaskSnapshot | SubtaskSnapshot, entry: TimeEntryRef): boolean {
  return node.timeEntries.some(
    (candidate) =>
      candidate.relativeLine === entry.relativeLine &&
      legacyLine(candidate.originalMarkdown) === legacyLine(entry.originalMarkdown),
  );
}

function ownsSubtask(node: TaskSnapshot | SubtaskSnapshot, subtask: SubtaskRef): boolean {
  return node.subtasks.some(
    (candidate) =>
      candidate.ref.relativeLine === subtask.relativeLine &&
      candidate.ref.originalBlock === subtask.originalBlock,
  );
}

export function structuralOwnershipConflict(
  command: StructuralTaskEditCommand,
  node: TaskSnapshot | SubtaskSnapshot,
): boolean {
  if (command.type === 'restore-subtask') return !subtaskRestorationGapIsCurrent(command, node);
  if (command.type === 'update-comment' || command.type === 'delete-comment') {
    return !ownsComment(node, command.comment);
  }
  if ('entry' in command) {
    return !ownsTimeEntry(node, command.entry);
  }
  if (command.type === 'delete-subtask') return !ownsSubtask(node, command.subtask);
  if (command.type === 'reorder-subtask') {
    return !ownsSubtask(node, command.subtask) || !ownsSubtask(node, command.target);
  }
  return false;
}

export function structuralEdit(command: StructuralTaskEditCommand): TaskBlockEdit {
  return isTimeEntryCommand(command) ? timeEntryEdit(command) : taskContentEdit(command);
}

function timeEntryEdit(command: TimeEntryTaskEditCommand): TaskBlockEdit {
  switch (command.type) {
    case 'add-time-entry':
      return { type: command.type, stamp: command.stamp };
    case 'close-time-entry':
      return {
        type: command.type,
        relativeLine: command.entry.relativeLine,
        originalMarkdown: command.entry.originalMarkdown,
        stamp: command.stamp,
        endMs: command.endMs,
        minimumMs: command.minimumMs,
      };
    case 'update-time-entry-note':
      return {
        type: command.type,
        text: command.text,
        relativeLine: command.entry.relativeLine,
        originalMarkdown: command.entry.originalMarkdown,
      };
    case 'delete-time-entry':
      return {
        type: command.type,
        relativeLine: command.entry.relativeLine,
        originalMarkdown: command.entry.originalMarkdown,
      };
    case 'restore-time-entry':
      return {
        type: command.type,
        markdown: command.markdown,
        relativeLine: command.relativeLine,
      };
  }
}

function taskContentEdit(
  command: Exclude<StructuralTaskEditCommand, TimeEntryTaskEditCommand>,
): TaskBlockEdit {
  switch (command.type) {
    case 'set-description':
      return { type: command.type, text: command.text };
    case 'add-subtask':
      return { type: command.type, text: command.text };
    case 'restore-subtask':
      return { type: command.type, markdown: command.markdown, placement: command.placement };
    case 'delete-subtask':
      return {
        type: command.type,
        relativeLine: command.subtask.relativeLine,
        originalBlock: command.subtask.originalBlock,
      };
    case 'reorder-subtask':
      return {
        type: command.type,
        source: {
          relativeLine: command.subtask.relativeLine,
          originalBlock: command.subtask.originalBlock,
        },
        target: {
          relativeLine: command.target.relativeLine,
          originalBlock: command.target.originalBlock,
        },
        placement: command.placement,
      };
    case 'add-comment':
      return { type: command.type, text: command.text, stamp: command.stamp };
    case 'update-comment':
      return {
        type: command.type,
        relativeLine: command.comment.relativeLine,
        originalMarkdown: command.comment.originalMarkdown,
        text: command.text,
      };
    case 'delete-comment':
      return {
        type: command.type,
        relativeLine: command.comment.relativeLine,
        originalMarkdown: command.comment.originalMarkdown,
      };
  }
}
