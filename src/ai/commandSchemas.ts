import * as z from 'zod';
import type {
  ContentPlanV1,
  MutationResultV1,
  NoteMutationResultV1,
  NotePlanV1,
  ProjectMutationResultV1,
  TaskContentMutationResultV1,
  TaskCreateTreeV1,
  TaskTreeV1,
} from '../../api';
import { validProjectTask } from '../apiClient/projects';
import { projectTaskNodes } from './commandProjects';
import {
  CommandFailure,
  type CommandJournalEntry,
  type CommandNoteRead,
  type CommandSaveScope,
  type CommandSessionSnapshot,
} from './commandTypes';
export const creationGrammar =
  '`{"tree":{"markdownTitle":"Read","initial":{"scheduled":{"type":"set","value":"2027-03-18"},"time":{"type":"set","value":"09:30"}}}}`';
export const finishGrammar =
  '`{"state":"ready"}` or `{"state":"question","message":"Which date?","blockingIssue":{"kind":"missing-information","detail":"Date unspecified"}}`. Only not-found, ambiguous matches, incomplete and unsupported need issued blockingIssue.evidence.';
const handle = z.string().min(1).max(512);
const text = z.string().max(16000);
const activityTitle = text
  .min(1)
  .describe(
    'Keep explicit titles; otherwise concise user-language activity. Schedule in metadata; invent no facts.',
  );
const field = (value: z.ZodType): z.ZodType =>
  z.union([
    z.strictObject({ type: z.literal('set'), value }),
    z.strictObject({ type: z.literal('clear') }),
  ]);
const patchSchema = z.strictObject({
  markdownTitle: field(text).optional(),
  priority: field(z.enum(['A', 'B', 'C', 'D', 'E', 'F'])).optional(),
  due: field(z.string()).optional().describe('Deadline, not merely a planned work date.'),
  scheduled: field(z.string()).optional().describe('Planned work date.'),
  start: field(z.string()).optional().describe('Not-before date.'),
  time: field(z.string()).optional(),
  durationMinutes: field(z.number().nonnegative()).optional(),
  recurrence: field(
    z
      .string()
      .describe(
        'English recurrence: "every week on Wednesday", "every 3 days", "every weekday"; "when done" only completion-relative. No localized weekday/time/count/until; keep separate date/time.',
      ),
  ).optional(),
  onCompletion: field(z.enum(['keep', 'delete'])).optional(),
  tags: z
    .strictObject({
      add: z.array(z.string()).max(50).optional(),
      remove: z.array(z.string()).max(50).optional(),
    })
    .optional(),
});
const initial = patchSchema
  .omit({ markdownTitle: true })
  .extend({ statusSymbol: z.string().length(1).optional() })
  .describe(
    'Task metadata only. At every tree node, description, comments, and children belong beside initial, never inside it.',
  );
const seed: z.ZodType<TaskCreateTreeV1> = z.lazy(() =>
  z.strictObject({
    markdownTitle: activityTitle,
    initial: initial.optional(),
    description: text.optional(),
    comments: z.array(z.strictObject({ text })).max(50).optional(),
    children: z.array(seed).max(50).optional(),
  }),
) as z.ZodType<TaskCreateTreeV1>;
const insertion = z.union([
  z.strictObject({ type: z.enum(['append', 'prepend']) }),
  z.strictObject({
    type: z.literal('section'),
    heading: z.string().min(1),
    position: z.enum(['top', 'bottom']).optional(),
  }),
]);
const destination = z.union([
  z.strictObject({ type: z.literal('configured-default') }),
  z.strictObject({
    type: z.literal('note'),
    path: z.string().min(1),
    insertion,
    provision: z.literal('if-missing').optional(),
  }),
  z.strictObject({ type: z.literal('project'), target: handle, expectedRevision: handle }),
]);
const operationVariants = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('reorder'),
    target: handle,
    relativeTo: handle,
    placement: z.enum(['before', 'after']),
  }),
  z.strictObject({ type: z.literal('patch'), target: handle, patch: patchSchema }),
  z.strictObject({ type: z.literal('description'), target: handle, text: text.nullable() }),
  z.strictObject({ type: z.literal('add-child'), target: handle, markdownTitle: activityTitle }),
  z.strictObject({ type: z.literal('remove'), target: handle }),
  z.strictObject({ type: z.literal('add-comment'), target: handle, text }),
  z.strictObject({ type: z.literal('update-comment'), target: handle, text }),
  z.strictObject({ type: z.literal('remove-comment'), target: handle }),
  z.strictObject({
    type: z.literal('set-initial-status'),
    target: handle,
    symbol: z.string().length(1),
  }),
  z.strictObject({ type: z.literal('copy-comment'), source: handle, target: handle }),
  z.strictObject({
    type: z.literal('copy-subtree'),
    source: handle,
    expectedSourceRevision: handle,
    target: handle,
  }),
  z.strictObject({
    type: z.literal('assess-merge'),
    source: handle,
    expectedSourceRevision: handle,
    target: handle,
  }),
]);
const operationSchema = modelSchema(operationVariants);
export const prepareSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('hierarchy'),
    operation: z.discriminatedUnion('type', [
      z.strictObject({
        type: z.literal('reparent'),
        source: handle,
        expectedSourceRevision: handle,
        parent: handle,
        expectedParentRevision: handle,
      }),
      z.strictObject({
        type: z.literal('promote'),
        source: handle,
        expectedSourceRevision: handle,
      }),
    ]),
  }),
  z.strictObject({
    kind: z.literal('create'),
    intent: z.literal('inbox').optional(),
    destination,
    tree: seed,
  }),
  z.strictObject({
    kind: z.literal('edit'),
    target: handle,
    expectedRevision: handle,
    operation: operationSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('append'),
    plan: handle,
    expectedPlanRevision: handle,
    operation: operationSchema,
  }),
  z.strictObject({ kind: z.literal('refresh'), plan: handle, expectedPlanRevision: handle }),
]);
const taskOperationTypes = new Set<unknown>([
  ...operationVariants.options.map((option) => option.shape.type.value),
  ...prepareSchema.options[0].shape.operation.options.map((option) => option.shape.type.value),
]);
/** Unknown discriminator spellings identify no executable operation for repair bookkeeping. */
export function isTaskOperationType(value: unknown): boolean {
  return taskOperationTypes.has(value);
}
const batchOptions = operationVariants.options.filter(
  (option) => !['update-comment', 'remove-comment'].includes(option.shape.type.value),
) as [
  (typeof operationVariants.options)[number],
  ...Array<(typeof operationVariants.options)[number]>,
];
const batchOperationSchema = z.discriminatedUnion('type', batchOptions);
export const batchSchema = z.strictObject({
  kind: z.literal('batch'),
  plan: handle,
  expectedPlanRevision: handle,
  operations: z.array(modelSchema(batchOperationSchema)).min(1).max(20),
});
const taskToolSchema = z.discriminatedUnion('kind', [...prepareSchema.options, batchSchema]);
export const taskArgumentsSchema = z.strictObject({
  input: modelSchema(taskToolSchema).describe(
    'Object, never encoded JSON. Use each target’s own editBasis: saved edit or exact pending append/batch.',
  ),
  removeAnnotations: z.array(z.string()).max(50).optional(),
});
function saveScopeSchema(maxChangeIndex?: number): z.ZodType<CommandSaveScope> {
  const index =
    maxChangeIndex === undefined
      ? z.number().int().nonnegative()
      : z.number().int().nonnegative().max(maxChangeIndex);
  return z.strictObject({
    proposalRevision: z.number().int().nonnegative(),
    changes: z
      .array(
        z.discriminatedUnion('kind', [
          z.strictObject({ kind: z.literal('change'), index }),
          z.strictObject({
            kind: z.literal('task-fields'),
            index,
            plan: handle,
            expectedPlanRevision: handle,
            target: handle,
            fields: z
              .array(
                z.enum([
                  'markdownTitle',
                  'priority',
                  'due',
                  'scheduled',
                  'start',
                  'time',
                  'durationMinutes',
                  'recurrence',
                  'onCompletion',
                  'tags',
                  'description',
                ]),
              )
              .min(1)
              .max(11),
          }),
        ]),
      )
      .min(1)
      .max(50),
  });
}
export const capabilitySchema = z.enum([
  'find',
  'inspect',
  'dependencies',
  'create_task',
  'change_task',
  'task',
  'read',
  'status',
  'note',
  'project',
  'link',
  'cleanup',
  'research',
]);
const completePreview = z
  .boolean()
  .optional()
  .describe('Only when all requested effects and any selection are complete. Does not save.');
export const createTaskSchema = prepareSchema.options[1].omit({ kind: true }).extend({
  destination: destination.optional(),
  retryOf: handle.optional(),
  complete: completePreview,
});
// Flat model-facing metadata compiles to the existing application patch. Omitted fields stay untouched.
const scalarValue = z.string().nullable().optional();
const setMetadata = z.strictObject({
  type: z.literal('set'),
  scheduled: scalarValue,
  due: scalarValue,
  start: scalarValue,
  time: scalarValue,
  durationMinutes: z.number().nonnegative().nullable().optional(),
  recurrence: scalarValue,
  priority: z.enum(['A', 'B', 'C', 'D', 'E', 'F']).nullable().optional(),
});
export const changeTaskSchema = z.strictObject({
  complete: completePreview,
  edit: handle,
  operation: z.discriminatedUnion('type', [
    setMetadata,
    operationVariants.options[1].omit({ target: true }),
    operationVariants.options[2].omit({ target: true }),
    operationVariants.options[3].omit({ target: true }),
    operationVariants.options[4].omit({ target: true }),
    operationVariants.options[5].omit({ target: true }),
    operationVariants.options[6].omit({ target: true }),
    operationVariants.options[7].omit({ target: true }),
  ]),
  removeAnnotations: z.array(z.string()).max(50).optional(),
});
export function flatPatchKeys(operation: Record<string, unknown>): string[] {
  return Object.keys(operation).filter(
    (key) => key !== 'type' && Object.prototype.hasOwnProperty.call(setMetadata.shape, key),
  );
}
type TaskChange = z.infer<typeof changeTaskSchema>['operation'];
export function taskChangeOperation(operation: TaskChange): Exclude<TaskChange, { type: 'set' }> {
  if (operation.type !== 'set') return operation;
  const fields = flatPatchKeys(operation);
  if (fields.length === 0)
    throw new CommandFailure('INVALID_PATCH', 'Specify at least one metadata field.');
  return {
    type: 'patch' as const,
    patch: Object.fromEntries(
      fields.map((key) => {
        const value: unknown = Reflect.get(operation, key);
        return [key, value === null ? { type: 'clear' } : { type: 'set', value }];
      }),
    ),
  };
}
const researchControl = { research: z.boolean().default(false) };
const localControl = { research: z.literal(false).default(false) };
export const transitionDispositionSchema = z.enum(['save', 'keep', 'discard', 'cancel']);
const writeApproval = z
  .string()
  .min(1)
  .describe('Copy the entire current userMessage verbatim. It must grant this write.');
const saveInstruction = z
  .string()
  .min(1)
  .describe(
    'The exact clause in that userMessage expressly authorizing the write. A date, change request, or approval of the other fields does not grant saving.',
  );
const transitionWrite = {
  approval: writeApproval.optional(),
  saveInstruction: saveInstruction.optional(),
};
const planControl = z.strictObject({ intent: z.literal('plan'), ...researchControl });
const sharedControls = [
  z.strictObject({
    intent: z.literal('confirm'),
    ...localControl,
    approval: writeApproval,
    scope: saveScopeSchema().optional(),
  }),
  z.strictObject({
    intent: z.literal('immediate'),
    ...researchControl,
    approval: writeApproval,
    saveInstruction,
    scope: saveScopeSchema().optional(),
  }),
  z.strictObject({
    intent: z.literal('save-then-plan'),
    ...researchControl,
    approval: writeApproval,
    saveInstruction,
  }),
  z.strictObject({ intent: z.literal('review'), ...researchControl }),
  z.strictObject({
    intent: z.literal('new-session'),
    ...localControl,
    disposition: z.enum(['keep', 'discard']).optional(),
  }),
  z.strictObject({ intent: z.literal('acknowledge-uncertainty'), ...localControl }),
  z.strictObject({
    intent: z.literal('voice-mode'),
    ...localControl,
    voiceMode: z.enum(['manual', 'continuous']).optional(),
  }),
] as const;
const ordinaryControlSchema = z.union([planControl, ...sharedControls]);
export const intentSchema = z.union([
  planControl.extend({
    ...transitionWrite,
    transitionDisposition: transitionDispositionSchema.optional(),
  }),
  ...sharedControls,
  z.strictObject({
    intent: z.literal('resolve-transition'),
    ...localControl,
    ...transitionWrite,
    transitionDisposition: transitionDispositionSchema.optional(),
  }),
]);
type RecoveryState = Pick<
  CommandSessionSnapshot,
  'recovery' | 'blocked' | 'uncertaintyAcknowledged'
>;
export function recoveryControlAvailable(intent: string, state: RecoveryState): boolean {
  if (intent === 'acknowledge-uncertainty')
    return state.blocked && state.uncertaintyAcknowledged !== true;
  if (intent === 'review')
    return !state.blocked && (state.recovery === 'historical' || state.recovery === 'reviewing');
  return true;
}
/** Transition and recovery choices follow the current native session state. */
export function controlSchema(
  pending: boolean,
  recovery?: RecoveryState,
  proposalChangeCount?: number,
): z.ZodType<z.output<typeof intentSchema>, z.input<typeof intentSchema>> {
  const schema = pending ? intentSchema : ordinaryControlSchema;
  const options = schema.options
    .filter(
      (branch) =>
        recovery === undefined || recoveryControlAvailable(branch.shape.intent.value, recovery),
    )
    .map((branch) => {
      if (!('scope' in branch.shape) || proposalChangeCount === undefined) return branch;
      if (proposalChangeCount === 0) {
        return (branch as z.ZodObject<z.ZodRawShape>).omit({ scope: true }) as typeof branch;
      }
      return branch.extend({ scope: saveScopeSchema(proposalChangeCount - 1).optional() });
    });
  if (options.length === 0) return z.never();
  if (options.length === 1)
    return options[0] as z.ZodType<z.output<typeof intentSchema>, z.input<typeof intentSchema>>;
  return z.union(options);
}
const selection = z
  .array(
    z.union([
      z.strictObject({ kind: z.literal('task'), target: handle, revision: handle }),
      z.strictObject({
        kind: z.literal('task'),
        target: handle,
        plan: handle,
        expectedPlanRevision: handle,
      }),
      z.strictObject({ kind: z.enum(['project', 'note']), target: handle, revision: handle }),
    ]),
  )
  .max(5)
  .optional();
const finishMessage = z
  .string()
  .min(1)
  .describe(
    'Brief grounded user-language reply. Questions: question state. Unprepared work is never created/saved.',
  );
export const finishSchema = z.union([
  z.strictObject({
    state: z.literal('ready'),
    message: finishMessage.max(160).optional(),
    coverage: z
      .literal('page')
      .optional()
      .describe('Only explicitly requested partial pages; otherwise complete discovery.'),
    selection,
    presentation: z
      .enum(['cumulative'])
      .optional()
      .describe('Only user-requested all unsaved changes: show cumulative diff in existing tree.'),
    reveal: z
      .strictObject({ target: handle, revision: handle })
      .optional()
      .describe(
        'Explicit request only: open one saved task in native inspector. Selection does not reveal. Host verifies target/navigation before completion; never drafts.',
      ),
  }),
  z.strictObject({
    state: z.literal('question'),
    message: finishMessage.max(240),
    selection,
    blockingIssue: z.strictObject({
      kind: z.enum(['missing-information', 'conflict']),
      detail: z
        .string()
        .min(1)
        .max(240)
        .describe(
          'Identify the required user fact or choice that is absent or conflicting in the current instructions and accepted evidence. Unfinished authorized preparation is not missing information; continue it with the available tools.',
        ),
    }),
  }),
  z.strictObject({
    state: z.literal('question'),
    message: z
      .string()
      .max(240)
      .optional()
      .describe('Host renders discovery questions from evidence; omit text.'),
    blockingIssue: z.strictObject({
      kind: z.enum(['not-found', 'ambiguous', 'incomplete', 'unsupported']),
      evidence: handle,
    }),
  }),
]);
const noteSelector = z.union([
  z.strictObject({ target: handle, expectedRevision: handle.exactOptional() }),
  z.strictObject({ path: z.string().min(1) }),
  z.strictObject({ section: handle }),
  z.strictObject({
    link: z.strictObject({
      from: handle,
      expectedFromRevision: handle,
      wikiLink: z.string().min(1).max(8192),
    }),
  }),
]);
export const noteReadRequestSchema = z.strictObject({
  selector: noteSelector,
  limitCharacters: z.number().int().min(2).max(12000).exactOptional(),
  linkFor: z
    .strictObject({
      from: handle,
      expectedFromRevision: handle,
      alias: z.string().max(500).exactOptional(),
    })
    .exactOptional(),
});
export const readSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('tasks'),
    query: z.string().max(2000),
    cursor: handle.optional(),
    path: z
      .string()
      .optional()
      .describe('Actual vault file path, not a task title; child: search parent and use tree.'),
    folder: z
      .string()
      .optional()
      .describe(
        'Literal recursive folder path; retain on empty results; project/section names alone do not imply folders.',
      ),
    inbox: z.boolean().optional(),
    statuses: z
      .array(z.enum(['open', 'in-progress', 'done', 'cancelled']))
      .min(1)
      .max(4)
      .optional(),
    tagsAll: z.array(z.string().min(1)).min(1).max(50).optional(),
    dates: z
      .array(
        z.strictObject({
          field: z.enum(['created', 'start', 'scheduled', 'due', 'completion', 'cancelled']),
          from: z.string().optional(),
          to: z.string().optional(),
        }),
      )
      .max(6)
      .optional(),
    fields: z.enum(['title', 'body', 'all']).optional(),
    matchScope: z.enum(['node', 'subtree']).optional(),
  }),
  z.strictObject({
    kind: z.literal('tree'),
    target: handle.describe('Task node, never plan/project/note/section.'),
    expectedRevision: handle.optional().describe('For a saved search result, use its revision.'),
    side: z
      .enum(['before', 'after'])
      .optional()
      .describe(
        'Pending plans only: requires plan and expectedPlanRevision. Saved task: omit side; use target/expectedRevision.',
      ),
    plan: handle.optional().describe('For a pending task, copy its editBasis.plan.'),
    expectedPlanRevision: handle
      .optional()
      .describe('Copy the same editBasis.expectedPlanRevision.'),
    cursor: handle.optional(),
    limit: z.number().int().min(1).max(500).optional(),
  }),
  z.strictObject({
    kind: z.literal('tags'),
    prefix: z.string().optional(),
    cursor: handle.optional(),
  }),
  z.strictObject({ kind: z.literal('statuses') }),
  z.strictObject({ kind: z.literal('projects'), cursor: handle.optional() }),
  z.strictObject({ kind: z.literal('project'), target: handle }),
  z.strictObject({ kind: z.literal('project-schema') }),
  z.strictObject({
    kind: z.literal('notes'),
    query: z.string().max(2000),
    fields: z
      .enum(['name', 'body', 'all'])
      .optional()
      .describe('name=paths/aliases; body=content/headings; all=both'),
    path: z.string().optional(),
    folder: z.string().optional(),
    cursor: handle.optional(),
  }),
  z.strictObject({
    kind: z.literal('note'),
    ...noteReadRequestSchema.shape,
    cursor: handle.optional(),
  }),
]);
export const notePrepareSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('refine'),
    plan: handle,
    expectedPlanRevision: handle,
    operation: z.discriminatedUnion('type', [
      z.strictObject({ type: z.literal('append'), section: handle, text }),
      z.strictObject({ type: z.literal('replace-section'), section: handle, text }),
      z.strictObject({ type: z.literal('replace-body'), text }),
    ]),
  }),
  z.strictObject({
    kind: z.literal('create'),
    path: z
      .string()
      .min(1)
      .optional()
      .describe('Explicit requested vault path only; omit for Obsidian new-note defaults.'),
    destination: z
      .strictObject({
        type: z.literal('obsidian-default'),
        fileName: z.string().min(1),
        fromPath: z.string().exactOptional(),
      })
      .optional(),
    templateExecution: z
      .strictObject({ type: z.enum(['static', 'configured-templater', 'explicit-templater']) })
      .optional(),
    collision: z
      .enum(['reject', 'suffix'])
      .default('suffix')
      .describe('suffix avoids collisions; reject needs exact requested path.'),
    title: text,
    text,
    template: handle.optional(),
    expectedTemplateRevision: handle.optional(),
  }),
  z.strictObject({
    kind: z.literal('edit'),
    target: handle,
    expectedRevision: handle,
    operation: z.strictObject({
      type: z.enum(['append', 'replace-section']),
      section: handle,
      text,
    }),
  }),
]);
const assignment = z.strictObject({
  fieldId: handle,
  value: z
    .union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))])
    .nullable(),
});
const projectFields = {
  fields: z.array(assignment).min(1).max(50).optional(),
  statusId: z.string().nullable().optional(),
};
// Match the twenty-operation budget for one project and all its requested task nodes.
export const projectTasksSchema = z
  .array(seed)
  .max(19)
  .refine((trees) => {
    const nodes = projectTaskNodes(trees);
    return nodes.length <= 19 && nodes.every(validProjectTask);
  }, 'Use valid task fields and up to 19 task nodes across the project.');
export const projectStageSchema = z.union([
  z.strictObject({
    kind: z.literal('update').optional(),
    target: handle,
    expectedRevision: handle,
    ...projectFields,
  }),
  z.strictObject({
    kind: z.literal('create'),
    name: z.string().trim().min(1).max(1000),
    tasks: projectTasksSchema.optional(),
    ...projectFields,
  }),
  z.strictObject({
    kind: z.literal('refine-create'),
    proposal: handle,
    name: z.string().trim().min(1).max(1000).optional(),
    tasks: projectTasksSchema.optional(),
    ...projectFields,
  }),
  z.strictObject({
    kind: z.literal('move-task'),
    target: handle,
    expectedRevision: handle,
    taskTarget: handle,
    expectedTaskRevision: handle,
  }),
]);
export const statusStageSchema = z.strictObject({
  target: handle,
  revision: handle,
  symbol: z.string().length(1),
  plan: handle.optional(),
});
const researchUrl = z
  .url()
  .max(2000)
  .refine((value) => {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && url.username === '' && url.password === '';
  });
export const pageReadSchema = z.strictObject({ url: researchUrl });
export const researchSchema = z.union([
  z.strictObject({ query: z.string().trim().min(1).max(2000) }),
  pageReadSchema,
]);
export const researchResultSchema = z
  .strictObject({
    outcome: z.literal('empty').optional(),
    query: z.string().max(2000),
    summary: z.string().max(12000),
    page: z
      .strictObject({
        kind: z.literal('page-content'),
        requestedUrl: researchUrl,
        finalUrl: z.null(),
        limitations: z.tuple([
          z.literal('provider-extracted'),
          z.literal('redirect-chain-unverified'),
          z.literal('final-url-unverified'),
          z.literal('freshness-unverified'),
        ]),
      })
      .optional(),
    sources: z
      .array(
        z.strictObject({
          url: z
            .url()
            .refine((v) => new URL(v).protocol === 'https:' || new URL(v).protocol === 'http:'),
          title: z.string().nullable(),
          snippet: z.string().nullable(),
          content: z.string().nullable(),
          evidence: z.enum(['citation', 'retrieved-url', 'provider-excerpt']),
        }),
      )
      .max(5),
    truncated: z.boolean(),
  })
  .refine((r) =>
    r.outcome === 'empty'
      ? r.sources.length === 0 && r.summary === '' && !r.truncated
      : r.sources.length > 0,
  )
  .refine((r) => JSON.stringify(r).length <= 12000);
export function checkedOutput(value: unknown): z.infer<ReturnType<typeof z.json>> {
  const json = z.json().parse(value);
  if (JSON.stringify(json).length > 65536)
    throw new CommandFailure(
      'OUTPUT_LIMIT',
      'This result is too large. Read a smaller page or section.',
    );
  return json;
}
const effects = z.enum(['unchanged', 'committed', 'partial', 'unknown']);
const reference = z.object({ target: z.string().min(1), revision: z.string().min(1) });
const receiptBase = z.object({
  providerEpoch: z.string(),
  requestId: z.string().min(1),
  acceptedAt: z.number(),
  expiresAt: z.number(),
  outcome: z.enum(['changed', 'noop', 'failed']),
  effects,
  recovery: z.enum(['none', 'reread', 'retry-same-request', 'reconcile']),
});
const correspondence = z.discriminatedUnion('state', [
  z
    .object({
      state: z.literal('complete'),
      coverage: z.literal('issued-plan-tasks'),
      root: reference.nullable(),
      tasks: z.array(
        z.object({
          preparedTarget: z.string(),
          committedTarget: z.string(),
          committedRevision: z.string(),
        }),
      ),
    })
    .loose(),
  z.object({ state: z.enum(['unavailable', 'redacted']) }),
]);
const contentReceipt = receiptBase
  .extend({
    plan: z.string(),
    planRevision: z.string(),
    contentContinuity: z.object({ plan: z.string(), planRevision: z.string(), correspondence }),
  })
  .loose();
const statusReceipt = receiptBase
  .extend({
    original: z
      .object({ target: z.string(), state: z.enum(['retained', 'removed', 'unproven']) })
      .loose(),
    next: z.object({ target: z.string() }).loose().optional(),
  })
  .loose();
const noteReceipt = receiptBase
  .extend({
    plan: z.string(),
    planRevision: z.string(),
    completion: z.enum(['complete', 'incomplete']).optional(),
    phase: z.enum(['provision', 'template', 'content', 'readback']).optional(),
    templateEffects: z.enum(['unchanged', 'committed', 'unknown']).optional(),
    contentEffects: z.enum(['unchanged', 'committed', 'unknown']).optional(),
    noteEffects: z.enum(['unchanged', 'committed', 'unknown']),
    destinationEffects: z.enum(['unchanged', 'committed', 'unknown']),
    note: reference.optional(),
    section: z.string().min(1).optional(),
  })
  .loose();
const projectReceipt = receiptBase.extend({ project: reference.optional() }).loose();
const resultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    receipt: z.union([contentReceipt, statusReceipt, noteReceipt, projectReceipt]),
  }),
  z.object({
    ok: z.literal(false),
    error: z.object({ code: z.string(), message: z.string(), category: z.string() }),
    effects,
    recovery: z.enum(['none', 'reread', 'retry-same-request', 'reconcile']),
    receipt: z.union([contentReceipt, statusReceipt, noteReceipt, projectReceipt]).optional(),
  }),
]);
export function checkedWriteResult(
  value: unknown,
): MutationResultV1 | NoteMutationResultV1 | ProjectMutationResultV1 | TaskContentMutationResultV1 {
  checkedOutput(value);
  const parsed = resultSchema.parse(value);
  const receipt = parsed.receipt;
  if (receipt !== undefined) {
    if ('contentContinuity' in receipt) contentReceipt.parse(receipt);
    else if ('original' in receipt) statusReceipt.parse(receipt);
    else if ('noteEffects' in receipt) noteReceipt.parse(receipt);
    else projectReceipt.parse(receipt);
  }
  return value as
    MutationResultV1 | NoteMutationResultV1 | ProjectMutationResultV1 | TaskContentMutationResultV1;
}
/** A saved display needs the accepted note and exact post-write selection, not just its path. */
export function isCommandNoteReadback(
  entry: CommandJournalEntry,
  page: CommandNoteRead,
  scope: 'selection' | 'current' = 'selection',
): boolean {
  if (entry.change.kind !== 'note' || entry.state !== 'settled' || entry.effects !== 'committed')
    return false;
  const parsed = noteReceipt.safeParse(entry.receipt);
  if (!parsed.success) return false;
  const receipt = parsed.data,
    plan = entry.change.plan;
  if (!noteReceiptMatches(entry, plan, receipt)) return false;
  if (!acceptedNoteVersion(receipt, plan, page)) return false;
  if (scope === 'current') return true;
  return changedNoteRead(receipt, page) || completeNoteRead(plan, page);
}
function acceptedNoteVersion(
  receipt: z.infer<typeof noteReceipt>,
  plan: NotePlanV1,
  page: CommandNoteRead,
): boolean {
  const note = receipt.note;
  return (
    note?.target === page.note.target &&
    note.revision === page.note.revision &&
    receipt.providerEpoch === page.providerEpoch &&
    page.note.path === plan.path
  );
}
function noteReceiptMatches(
  entry: CommandJournalEntry,
  plan: NotePlanV1,
  receipt: z.infer<typeof noteReceipt>,
): boolean {
  return (
    receipt.completion !== 'incomplete' &&
    receipt.plan === plan.target &&
    receipt.planRevision === plan.revision &&
    receipt.providerEpoch === plan.providerEpoch &&
    receipt.requestId === entry.request.requestId
  );
}
function changedNoteRead(receipt: z.infer<typeof noteReceipt>, page: CommandNoteRead): boolean {
  const selector = page.request?.selector;
  return (
    receipt.section !== undefined &&
    page.selection === 'section' &&
    selector !== undefined &&
    'section' in selector &&
    selector.section === receipt.section
  );
}
function completeNoteRead(plan: NotePlanV1, page: CommandNoteRead): boolean {
  const selector = page.request?.selector;
  if (page.selection !== 'note' || selector === undefined) return false;
  if (plan.kind === 'edit' && (!page.complete || page.truncated || page.continued === true))
    return false;
  return fullNoteSelector(selector, page);
}
function fullNoteSelector(
  selector: z.infer<typeof noteReadRequestSchema>['selector'],
  page: CommandNoteRead,
): boolean {
  return 'path' in selector
    ? selector.path === page.note.path
    : 'target' in selector &&
        selector.target === page.note.target &&
        selector.expectedRevision === page.note.revision;
}
/** Native refresh owns identity. This comparison refuses any changed reviewed value or order. */
const treeOutput: z.ZodType = z.lazy(() =>
  z.looseObject({
    target: z.string().min(1),
    revision: z.string().min(1),
    title: z.string(),
    markdownTitle: z.string(),
    status: z.enum(['open', 'in-progress', 'done', 'cancelled']),
    statusSymbol: z.string().length(1),
    children: z.array(treeOutput),
    comments: z.array(z.looseObject({ target: z.string(), text: z.string() })),
    entries: z.array(z.json()),
    complete: z.boolean(),
    truncated: z.boolean(),
  }),
);
const planOutput = z.looseObject({
  providerEpoch: z.string(),
  target: z.string().min(1),
  revision: z.string().min(1),
  kind: z.enum(['create', 'edit', 'hierarchy']),
  affected: z.object({ before: z.array(treeOutput), after: z.array(treeOutput) }).optional(),
  expiresAt: z.number(),
  before: treeOutput.nullable(),
  after: treeOutput.nullable(),
});
export function validatePlanOutput(plan: ContentPlanV1): void {
  z.json().parse(plan);
  planOutput.parse(plan);
  if (plan.kind === 'hierarchy' && plan.affected === undefined)
    throw new CommandFailure('INCOMPLETE_PLAN', 'The hierarchy preview lacks its affected roots.');
}

/** Keep full canonical trees in the surface; model context uses explicitly paged summaries. */
export function planToolOutput(
  plan: ContentPlanV1,
  currentOperation = true,
): ReturnType<typeof checkedOutput> {
  const feedback = currentOperation
    ? {
        preparation:
          plan.hasChanges === false
            ? 'No authored differences from saved source; nothing saved. Undo may be complete; other requested changes still need their own operations before finish. Use current issued edit aliases.'
            : 'Preview accepted, not saved. Check all requested effects/counts/content roles. Continue authorized work with current issued edit aliases without further permission. Finish when complete; ask only for missing/conflicting required user facts or choices. Create only another requested task.',
      }
    : {};
  const selection =
    plan.after === null
      ? {}
      : {
          selection: {
            kind: 'task',
            target: plan.after.target,
            plan: plan.target,
            expectedPlanRevision: plan.revision,
          },
        };
  if (JSON.stringify({ ...feedback, ...plan, ...selection }).length <= 65536)
    return checkedOutput({ ...feedback, ...plan, ...selection });
  const page = (tree: TaskTreeV1 | null): unknown =>
    tree === null
      ? null
      : {
          ...tree,
          children: [],
          comments: [],
          timeEntries: [],
          entries: [],
          complete: false,
          truncated: true,
        };
  return checkedOutput({
    ...feedback,
    ...plan,
    ...selection,
    before: page(plan.before),
    after: page(plan.after),
    ...(plan.affected === undefined
      ? {}
      : {
          affected: {
            before: plan.affected.before.map(page),
            after: plan.affected.after.map(page),
          },
        }),
    contextTruncated: true,
    readHint:
      'Use read tree with this plan/revision and returned cursors to expand the canonical tree.',
  });
}

/** Keep canonical union branches intact for validation and provider projection. */
export function modelSchema<T>(schema: z.ZodType<T>): z.ZodType<T> {
  return schema;
}

/** Complete native root views, paired by issued identity rather than display title/order. */
export function commandPlanViews(
  plan: ContentPlanV1,
): ReadonlyArray<{ before: TaskTreeV1 | null; after: TaskTreeV1 | null }> {
  if (plan.affected === undefined) return [{ before: plan.before, after: plan.after }];
  const before = new Map(plan.affected.before.map((root) => [root.target, root]));
  const after = new Map(plan.affected.after.map((root) => [root.target, root]));
  return [...new Set([...before.keys(), ...after.keys()])].map((target) => ({
    before: before.get(target) ?? null,
    after: after.get(target) ?? null,
  }));
}
