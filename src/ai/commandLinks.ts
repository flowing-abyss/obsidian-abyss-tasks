import * as z from 'zod';
import type { ContentPlanV1, TaskCommentV1, TaskContentOperationV1, TaskTreeV1 } from '../../api';
import { preserveAuthoredAnnotations } from '../apiClient/taskContent';
import { findTaskNode } from '../apiClient/taskTree';
import { buildLinkRaw } from '../markdown/links';
import {
  CommandFailure,
  required,
  type CommandChange,
  type CommandPreparation,
  type CommandProposal,
} from './commandTypes';

const linkFields = {
  notePlan: z.string(),
  target: z.string(),
  field: z.enum(['description', 'markdownTitle', 'comment']),
  comment: z
    .string()
    .optional()
    .describe(
      'For field=comment only: omit to add a new comment; otherwise the exact current comment handle belonging to target, never text or a title.',
    ),
  template: z.string().max(16000),
  alias: z.string().min(1).max(500),
};
export const linkSchema = z.union([
  z.strictObject({ ...linkFields, taskPlan: z.string(), taskRevision: z.string() }),
  z.strictObject({ ...linkFields, expectedRevision: z.string() }),
]);

function preparedLinkComment(
  before: TaskTreeV1,
  after: TaskTreeV1,
  selected: string | undefined,
  text: string,
): TaskCommentV1 {
  const index =
    selected === undefined
      ? before.comments.length
      : before.comments.findIndex((comment) => comment.target === selected);
  const comment = after.comments[index];
  const unchanged = (node: TaskTreeV1): unknown =>
    node.comments
      .filter((_comment, at) => at !== index)
      .map((entry) => [entry.text, entry.timestamp]);
  if (
    !completeCommentOwners(before, after) ||
    index < 0 ||
    comment?.parentTarget !== after.target ||
    comment.text !== text ||
    after.comments.length !== before.comments.length + (selected === undefined ? 1 : 0) ||
    JSON.stringify(unchanged(before)) !== JSON.stringify(unchanged(after))
  )
    throw new CommandFailure(
      'COMMENT_OWNER',
      'The prepared comment lacks exact owner continuation.',
    );
  return comment;
}

function completeCommentOwners(before: TaskTreeV1, after: TaskTreeV1): boolean {
  return before.complete && after.complete && before.target === after.target;
}
export function linkOperation(
  input: z.infer<typeof linkSchema>,
  node: TaskTreeV1,
  text: string,
): TaskContentOperationV1 {
  if (
    input.comment !== undefined &&
    (input.field !== 'comment' ||
      !node.comments.some(
        (comment) => comment.target === input.comment && comment.parentTarget === node.target,
      ))
  )
    throw new CommandFailure('COMMENT_OWNER', 'Select an exact current comment under this task.');
  if (input.field === 'comment')
    return {
      type: input.comment === undefined ? 'add-comment' : 'update-comment',
      target: input.comment ?? input.target,
      text,
    };
  if (input.field === 'description') return { type: 'description', target: input.target, text };
  return {
    type: 'patch',
    target: input.target,
    patch: {
      markdownTitle: { type: 'set', value: preserveAuthoredAnnotations(node.markdownTitle, text) },
    },
  };
}
export function linkBinding(
  input: z.infer<typeof linkSchema>,
  before: TaskTreeV1,
  after: TaskTreeV1,
  text: string,
): { template: string; comment?: string } {
  if (input.field !== 'comment') return { template: required(after[input.field]) };
  const comment = preparedLinkComment(before, after, input.comment, text);
  return { template: comment.text, comment: comment.target };
}

type CommandLink = Extract<CommandChange, { kind: 'link' }>;
function sameLinkPlan(link: CommandLink, plan: ContentPlanV1): boolean {
  return (
    plan.target === link.plan.target &&
    plan.providerEpoch === link.plan.providerEpoch &&
    plan.before?.target === link.plan.before?.target
  );
}
function linkedText(link: CommandLink, plan: ContentPlanV1): string {
  const node = findTaskNode(plan.after, link.target);
  const text = commandLinkText(link, node);
  if (
    node === undefined ||
    typeof text !== 'string' ||
    !sameLinkPlan(link, plan) ||
    linkSourcePath(plan, node) !== link.sourcePath
  )
    throw new CommandFailure(
      'LINK_DEPENDENCY',
      'The linked task destination or identity changed. Review the note link before saving.',
    );
  return text;
}
/** Only carry the already reviewed fixed link through a proven same-plan refinement. */
export function reconcileCommandLink(
  link: CommandLink,
  plan: ContentPlanV1,
  preparations: ReadonlyArray<Extract<CommandPreparation, { kind: 'task' }>> = [],
): CommandLink {
  validateCommandLink(link, link.plan);
  const continued =
    link.field === 'comment' && link.plan.revision !== plan.revision
      ? continueLinkedComment(link, plan, preparations)
      : link;
  const text = linkedText(continued, plan);
  if (text.split(link.placeholder).length !== 2 || text.includes('{{link}}'))
    throw new CommandFailure(
      'LINK_DEPENDENCY',
      'The linked field changed. Review its note link before preparing this refinement.',
    );
  return { ...continued, plan, template: text.replace(link.placeholder, '{{link}}') };
}
function validateCommandLink(link: CommandLink, plan: ContentPlanV1): void {
  if (
    link.plan.revision !== plan.revision ||
    link.placeholder.length === 0 ||
    link.template.split('{{link}}').length !== 2 ||
    linkedText(link, plan) !== link.template.replace('{{link}}', link.placeholder)
  )
    throw new CommandFailure(
      'LINK_DEPENDENCY',
      'The note link no longer matches the reviewed task. Review it before saving.',
    );
}
/** Deterministic proposal dependency checks run before the first effect is admitted. */
export function validateCommandLinks(proposal: CommandProposal, now: number): void {
  for (const link of proposal.changes) {
    if (link.kind !== 'link') continue;
    const task = proposal.changes.find(
      (change) => change.kind === 'task' && change.plan.target === link.plan.target,
    );
    const note = proposal.changes.find(
      (change) => change.kind === 'note' && change.plan.target === link.notePlan,
    );
    if (
      task?.kind !== 'task' ||
      note?.kind !== 'note' ||
      task.plan.expiresAt <= now ||
      note.plan.expiresAt <= now ||
      link.placeholder !== buildLinkRaw('wiki', note.plan.path, link.alias, '|')
    )
      throw new CommandFailure(
        'LINK_DEPENDENCY',
        'The linked note and task previews need renewed review before saving.',
      );
    validateCommandLink(link, task.plan);
  }
}

function continueLinkedComment(
  link: CommandLink,
  plan: ContentPlanV1,
  preparations: ReadonlyArray<Extract<CommandPreparation, { kind: 'task' }>>,
): CommandLink {
  const before = findTaskNode(link.plan.after, link.target),
    after = findTaskNode(plan.after, link.target);
  const index = linkedCommentIndex(link, before);
  const supported = commentSafePreparations(link, plan, preparations);
  const sequence = (node: TaskTreeV1): string =>
    JSON.stringify(node.comments.map((comment) => [comment.text, comment.timestamp]));
  const comment = after?.comments[index];
  if (
    !supported ||
    before?.complete !== true ||
    after?.complete !== true ||
    comment?.parentTarget !== link.target ||
    sequence(before) !== sequence(after)
  )
    throw new CommandFailure(
      'LINK_DEPENDENCY',
      'The linked comment changed. Review its exact owner and note link before saving.',
    );
  return { ...link, comment: comment.target };
}

function commandLinkText(link: CommandLink, node: TaskTreeV1 | undefined): string | undefined {
  if (node === undefined) return undefined;
  if (link.field !== 'comment') return node[link.field];
  return node.comments.find(
    (comment) => comment.target === link.comment && comment.parentTarget === node.target,
  )?.text;
}
export function linkSourcePath(plan: ContentPlanV1, node: TaskTreeV1): string | undefined {
  return plan.destination?.path ?? plan.before?.source?.path ?? node.source?.path;
}
function commentSafePreparations(
  link: CommandLink,
  plan: ContentPlanV1,
  preparations: ReadonlyArray<Extract<CommandPreparation, { kind: 'task' }>>,
): boolean {
  const first = preparations[0]?.input;
  return (
    first?.kind === 'append' &&
    first.expectedPlanRevision === link.plan.revision &&
    preparations.every(
      ({ input }) =>
        input.kind === 'append' &&
        input.plan === plan.target &&
        (['patch', 'description', 'set-initial-status', 'add-child'].includes(
          input.operation.type,
        ) ||
          (preparations.length === 1 && unrelatedCommentRemoval(link, input.operation))),
    )
  );
}
function unrelatedCommentRemoval(
  link: CommandLink,
  operation: Pick<TaskContentOperationV1, 'type' | 'target'>,
): boolean {
  if (operation.type !== 'remove-comment' || link.plan.after === null) return false;
  const owners = removalOwners(link.plan.after, operation.target);
  return owners?.length === 1 && owners[0]?.target !== link.target;
}
function removalOwners(root: TaskTreeV1, target: string): TaskTreeV1[] | undefined {
  const pending = [root],
    owners: TaskTreeV1[] = [];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node === undefined) break;
    const matches = node.comments.filter((comment) => comment.target === target);
    if (
      matches.some((comment) => comment.parentTarget !== node.target) ||
      (matches.length > 0 && !node.complete)
    )
      return undefined;
    owners.push(...matches.map(() => node));
    pending.push(...node.children);
  }
  return owners;
}

function linkedCommentIndex(link: CommandLink, tree: TaskTreeV1 | undefined): number {
  return (
    tree?.comments.findIndex(
      (comment) => comment.target === link.comment && comment.parentTarget === link.target,
    ) ?? -1
  );
}
