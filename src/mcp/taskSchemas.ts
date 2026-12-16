import * as z from 'zod/v4';
import {
  isValidTaskDescription,
  normalizeCommentText,
  normalizeTaskTagInput,
  parseRecurrenceRule,
} from '../tasks';

const text = z.string().min(1);
const projectRef = text.describe(
  'Project ref returned by find_projects (p_...), never a name or path.',
);
const title = text.max(16384).refine((t) => t.trim().length > 0 && !/[\n\r]/u.test(t));
const status = z.enum(['open', 'in-progress', 'done', 'cancelled']);
const date = z.iso.date();
const time = z.iso.time({ precision: -1 });
const priority = z.enum(['A', 'B', 'C', 'D', 'E', 'F']);
const duration = z.int().positive();
const tags = z
  .array(text.max(512).refine((tag) => normalizeTaskTagInput(tag)?.length === 1))
  .min(1)
  .max(500);
const comment = text.refine(
  (value) => normalizeCommentText(value).type === 'ready',
  'Use valid comment text.',
);
const recurrence = text.refine(
  (value) => parseRecurrenceRule(value).type !== 'invalid',
  'Use an English recurrence rule such as every week.',
);
const comments = z.array(comment).min(1).max(500);
const planning = z.enum(['start', 'scheduled', 'due']);
const page = { limit: z.int().min(1).max(500).optional(), cursor: text.optional() };
const write = { key: text.max(128), dryRun: z.boolean().optional() };
export const findTasksInput = z.strictObject({
  query: text.optional(),
  project: projectRef.optional(),
  path: text.optional(),
  folder: z.string().optional(),
  inbox: z.boolean().optional(),
  statuses: z.array(status).min(1).optional(),
  tagsAll: tags.optional(),
  dates: z
    .array(
      z.strictObject({
        field: z.enum(['created', 'start', 'scheduled', 'due', 'completion', 'cancelled']),
        from: date.optional(),
        to: date.optional(),
      }),
    )
    .min(1)
    .optional(),
  fields: z
    .enum(['title', 'body', 'all'])
    .describe('Requires query. Selects where to search text (default all). Omit for filters alone.')
    .optional(),
  matchScope: z
    .enum(['node', 'subtree'])
    .describe(
      'Requires query. Use node for bulk updates. Subtree search can return parents through child matches and cannot create a selection.',
    )
    .optional(),
  scope: z.enum(['roots', 'subtasks', 'all']).optional(),
  authoredId: text.optional(),
  line: z.int().positive().describe('One-based line in path').optional(),
  collect: z
    .boolean()
    .describe('Collect all matches into a selection for update_tasks. Use a structural filter.')
    .optional(),
  ...page,
});
export const getTasksInput = z.strictObject({
  refs: z.array(text).min(1),
  include: z
    .array(
      z.enum([
        'description',
        'comments',
        'children',
        'activity',
        'timeEntries',
        'statuses',
        'dependencies',
      ]),
    )
    .optional(),
  ...page,
});

const item = z.strictObject({
  title,
  description: text.refine(isValidTaskDescription).optional(),
  start: date.optional(),
  scheduled: date.optional(),
  due: date.optional(),
  time: time.optional(),
  durationMinutes: duration.optional(),
  priority: priority.optional(),
  tags: tags.optional(),
  recurrence: recurrence.optional(),
  comments: comments.optional(),
});
type Item = z.infer<typeof item> & { children?: Item[] | undefined };
const nodeSchema: z.ZodType<Item> = item
  .extend({
    children: z.lazy(() => z.array(nodeSchema).min(1).max(500)).optional(),
  })
  .refine(
    (value) => value.start == null || value.due == null || value.start <= value.due,
    'A task cannot start after its due date.',
  );
function treeSize(node: Item): number {
  return 1 + (node.children ?? []).reduce((sum, child) => sum + treeSize(child), 0);
}
export const taskItemSchema = nodeSchema.refine(
  (node) => treeSize(node) <= 500,
  'A single creation tree can include 500 tasks and subtasks.',
);
export const createTasksInput = z.strictObject({
  ...write,
  destination: z
    .union([
      z.literal('inbox'),
      z.strictObject({ inbox: z.literal(true) }),
      z.strictObject({ project: projectRef }),
      z.strictObject({
        path: text,
        heading: title
          .describe('Exact section line including Markdown heading markers, for example ## Plan.')
          .optional(),
        position: z.enum(['top', 'bottom']).optional(),
      }),
    ])
    .optional(),
  items: z.array(taskItemSchema).min(1),
});
const change = z.strictObject({
  target: text.describe('Task ref or collected selection'),
  set: z
    .strictObject({
      title: title.optional(),
      description: text.nullish(),
      start: date.nullish(),
      scheduled: date.nullish(),
      due: date.nullish(),
      time: time.nullish(),
      durationMinutes: duration.nullish(),
      priority: priority.nullish(),
      recurrence: recurrence.nullish(),
      status: status.optional(),
      statusSymbol: z.string().length(1).optional(),
    })
    .optional(),
  shift: z.strictObject({ days: z.int(), fields: z.array(planning).min(1).max(3) }).optional(),
  addTags: tags
    .describe(
      'Adds tags. If inboxPolicy.removeTagOnAssign is true, adding a different tag removes the configured Inbox serviceTag even without a move. Use dryRun to preview tags.',
    )
    .optional(),
  removeTags: tags.optional(),
  addComment: comment.optional(),
  editComment: z.strictObject({ ref: text, text: comment }).optional(),
  addChildren: z.array(title).min(1).optional(),
  moveToProject: projectRef.optional(),
});
const taskRef = text.max(128).describe('Saved task ref from find_tasks or get_tasks');
const edge = z.strictObject({ blocker: taskRef, dependent: taskRef });
const edges = z.array(edge).max(100).optional();
const dependencies = z.strictObject({ add: edges, remove: edges }).refine(({ add, remove }) => {
  const count = (add?.length ?? 0) + (remove?.length ?? 0);
  return count > 0 && count <= 100;
}, 'Supply 1–100 pairs across add and remove.');
export const updateTasksInput = z
  .strictObject({
    ...write,
    changes: z.array(change).min(1).optional(),
    dependencies: dependencies
      .describe('1–100 pairs in total. The dependent waits for the blocker. Omit changes.')
      .optional(),
    expectedGeneration: z
      .int()
      .nonnegative()
      .describe('For dependencies only. Pass the generation from the reviewed preview.')
      .optional(),
  })
  .refine(
    (input) =>
      input.dependencies === undefined
        ? input.changes !== undefined && input.expectedGeneration === undefined
        : input.changes === undefined,
    'Supply either changes or dependencies. Use expectedGeneration only with dependencies.',
  );
export type DependencyPair = z.infer<typeof edge>;
export type TaskChange = z.infer<typeof change>;
export type FindInput = z.infer<typeof findTasksInput>;
export type GetInput = z.infer<typeof getTasksInput>;
export type CreateInput = z.infer<typeof createTasksInput>;
export type UpdateInput = z.infer<typeof updateTasksInput>;
