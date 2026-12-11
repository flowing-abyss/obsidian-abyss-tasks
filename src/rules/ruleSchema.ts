import type { TaskPriority, TaskStatusType } from '../tasks';

const textOps = ['equals', 'contains', 'regex', 'present', 'empty'] as const;
const enumOps = ['equals', 'notEquals'] as const;
const dayOps = ['present', 'empty', 'before', 'on', 'after'] as const;
const orderOps = ['equals', 'less', 'greater'] as const;
const optionalOrderOps = [...orderOps, 'present', 'empty'] as const;
export const ruleCatalog = {
  fields: {
    title: textOps,
    description: textOps,
    comment: textOps,
    recurrence: textOps,
    filePath: ['equals', 'contains', 'regex'],
    status: enumOps,
    category: enumOps,
    priority: enumOps,
    onCompletion: enumOps,
    tags: ['has', 'lacks', 'subtree'],
    start: dayOps,
    scheduled: dayOps,
    due: [...dayOps, 'withinNext'],
    created: dayOps,
    completion: dayOps,
    cancelled: dayOps,
    time: optionalOrderOps,
    duration: optionalOrderOps,
    childCount: orderOps,
    commentCount: orderOps,
    kind: enumOps,
    blocking: enumOps,
    linkedNote: ['underFolder'],
    running: enumOps,
  },
  dates: ['start', 'scheduled', 'due', 'created', 'completion', 'cancelled'],
  categories: ['todo', 'in-progress', 'done', 'cancelled'],
  priorities: ['A', 'B', 'C', 'D', 'E', 'F'],
  onCompletion: ['keep', 'delete'],
  kinds: ['root', 'subtask'],
  blocking: ['blocked', 'clear', 'unresolved'],
  matches: ['all', 'any', 'none'],
  relations: ['parent', 'children', 'ancestors', 'descendants', 'blockers', 'dependents'],
  quantifiers: ['any', 'all', 'none'],
  writeModes: ['set', 'fill'],
  dateSources: ['fixed', 'today', 'task', 'parent', 'latestBlockerDue'],
  actions: {
    setPriority: { fields: ['priority'] },
    setTime: { fields: ['time'] },
    setDuration: { fields: ['duration'] },
    clear: { fields: ['priority', 'start', 'scheduled', 'due', 'time', 'duration', 'description'] },
    setDate: { fields: ['start', 'scheduled', 'due'] },
    addTag: { fields: ['tags'] },
    removeTag: { fields: ['tags'] },
    copyParentTags: { fields: ['tags'] },
    setStatus: { fields: ['status'], targets: ['self', 'descendants'] },
    setText: { fields: ['title', 'description'] },
    replace: { fields: ['title', 'description', 'comment'] },
    startTimer: { fields: ['running'] },
    stopTimer: { fields: ['running'] },
    archive: { fields: ['archive'] },
  },
  limits: {
    depth: 8,
    nodes: 96,
    actions: 32,
    text: 4096,
    pattern: 512,
    offset: 36500,
    output: 65536,
  },
} as const;

export type RuleField = keyof typeof ruleCatalog.fields;
export type RuleDateField = (typeof ruleCatalog.dates)[number];
export type RuleTextField = 'title' | 'description' | 'comment';
export type RuleRelation = (typeof ruleCatalog.relations)[number];
type RuleDateReference = (
  { readonly source: 'fixed'; readonly day: string } | { readonly source: 'today' }
) & { readonly offset?: number };
export type RuleDateSource =
  | RuleDateReference
  | ((
      | { readonly source: 'task' | 'parent'; readonly field: RuleDateField }
      | { readonly source: 'latestBlockerDue' }
    ) & { readonly offset?: number });
type RuleValues = {
  status: string;
  category: TaskStatusType;
  priority: TaskPriority;
  onCompletion: 'keep' | 'delete';
  kind: 'root' | 'subtask';
  blocking: 'blocked' | 'clear' | 'unresolved';
  running: boolean;
  tags: string;
  linkedNote: string;
  title: string;
  description: string;
  comment: string;
  recurrence: string;
  filePath: string;
  time: string;
  duration: number;
  childCount: number;
  commentCount: number;
};
type PredicateValue<F extends RuleField, O extends string> = O extends 'empty' | 'present'
  ? { readonly value?: never }
  : {
      readonly value: O extends 'withinNext'
        ? number
        : F extends RuleDateField
          ? RuleDateReference
          : F extends keyof RuleValues
            ? RuleValues[F]
            : never;
    };
type Operators<F extends RuleField> = (typeof ruleCatalog.fields)[F][number];
type PredicateFor<F extends RuleField> = {
  [O in Operators<F>]: { readonly field: F; readonly op: O } & PredicateValue<F, O>;
}[Operators<F>];
export type RulePredicate = { readonly id: string; readonly kind: 'predicate' } & {
  [F in RuleField]: PredicateFor<F>;
}[RuleField];
export interface RuleGroup {
  readonly id: string;
  readonly kind: 'group';
  readonly match: 'all' | 'any' | 'none';
  readonly children: readonly RuleCondition[];
}
export interface RuleRelated {
  readonly id: string;
  readonly kind: 'related';
  readonly relation: RuleRelation;
  readonly quantifier: 'all' | 'any' | 'none';
  readonly where?: RuleCondition;
}
export type RuleCondition = RulePredicate | RuleGroup | RuleRelated;
type ActionFields<K extends keyof typeof ruleCatalog.actions> =
  (typeof ruleCatalog.actions)[K]['fields'][number];
export type RuleAction = { readonly id: string } & (
  | { readonly kind: 'setPriority'; readonly value: TaskPriority }
  | { readonly kind: 'setTime'; readonly value: string }
  | { readonly kind: 'setDuration'; readonly value: number }
  | { readonly kind: 'clear'; readonly field: ActionFields<'clear'> }
  | {
      readonly kind: 'setDate';
      readonly field: ActionFields<'setDate'>;
      readonly source: RuleDateSource;
      readonly mode: 'set' | 'fill';
    }
  | { readonly kind: 'addTag'; readonly value: string }
  | { readonly kind: 'removeTag'; readonly value: string }
  | { readonly kind: 'copyParentTags' }
  | { readonly kind: 'startTimer' }
  | { readonly kind: 'stopTimer' }
  | { readonly kind: 'archive' }
  | {
      readonly kind: 'setStatus';
      readonly value: string | { readonly defaultFor: TaskStatusType };
      readonly target: 'self' | 'descendants';
    }
  | { readonly kind: 'setText'; readonly field: ActionFields<'setText'>; readonly value: string }
  | { readonly kind: 'replace'; readonly conditionId: string; readonly value: string }
);
export interface RuleDefinition {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly icon?: string;
  readonly groupId?: string;
  readonly when: RuleGroup;
  readonly then: readonly RuleAction[];
}
export interface RuleStatus {
  readonly symbol: string;
  readonly name: string;
  readonly type: TaskStatusType;
  readonly defaultForType?: boolean;
}
export type RuleStatusCatalog = readonly RuleStatus[];
export const exampleRuleStatuses: RuleStatusCatalog = [
  { symbol: ' ', name: 'To-do', type: 'todo', defaultForType: true },
  { symbol: '/', name: 'In progress', type: 'in-progress', defaultForType: true },
  { symbol: 'x', name: 'Done', type: 'done', defaultForType: true },
  { symbol: '-', name: 'Cancelled', type: 'cancelled', defaultForType: true },
  { symbol: '?', name: 'Waiting', type: 'todo' },
  { symbol: 'r', name: 'Review', type: 'in-progress' },
];
export interface RuleIssue {
  readonly path: string;
  readonly message: string;
}
type RuleTruth = true | false | 'unknown';
export interface RuleEvidence {
  readonly conditionId: string;
  readonly targetId: string;
  readonly field: RuleField;
  readonly commentId?: string;
  readonly from?: number;
  readonly to?: number;
}
type Change<F extends string, T> = { readonly field: F; readonly before: T; readonly after: T };
export interface RuleSubstitution {
  readonly beforeFrom: number;
  readonly beforeTo: number;
  readonly afterFrom: number;
  readonly afterTo: number;
}
export type RuleIntent = {
  /** Exact source and output ranges of substitutions, collected only for the task preview. */
  readonly textSpans?: readonly RuleSubstitution[];
  readonly ruleId: string;
  readonly actionId: string;
  readonly sourceId: string;
  readonly targetId: string;
} & (
  | Change<'title' | 'status', string>
  | (Change<'comment', string> & { readonly commentId: string })
  | Change<'description' | 'due' | 'scheduled' | 'start' | 'time', string | null>
  | Change<'duration', number | null>
  | Change<'priority', TaskPriority>
  | Change<'tags', readonly string[]>
  | Change<'running' | 'archive', boolean>
);
export interface RuleEvaluation {
  readonly matched: RuleTruth;
  readonly evidence: readonly RuleEvidence[];
  readonly intents: readonly RuleIntent[];
  readonly skipped: readonly RuleIssue[];
}
