import type {
  CommentRef,
  LocalDate,
  SubtaskSnapshot,
  TaskNodeRef,
  TaskPriority,
  TaskSnapshot,
} from '../tasks';
import { taskNodeAddress } from '../tasks/domain/timeTracking';
import { localDate } from '../tasks/domain/valueObjects';
import { localLinkTargets, resolveLocalLinks, type RuleLinkResolver } from './ruleLinks';
import {
  exampleRuleStatuses,
  type RuleDateField,
  type RuleStatus,
  type RuleStatusCatalog,
} from './ruleSchema';

export interface RuleFact extends Partial<Readonly<Record<RuleDateField, string>>> {
  readonly id: string;
  readonly filePath: string;
  readonly line: number;
  readonly parentId?: string;
  readonly title: string;
  readonly description?: string;
  readonly comments: ReadonlyArray<{ readonly id: string; readonly text: string }>;
  readonly status: string;
  readonly priority: TaskPriority;
  readonly recurrence?: string;
  readonly onCompletion: 'keep' | 'delete';
  readonly tags: readonly string[];
  readonly dependencyId?: string;
  readonly dependsOn: readonly string[];
  readonly linkedNotes: readonly string[];
  /** An offline simulation edited a link that needs host resolution. */
  readonly linkResolutionPending?: boolean;
  readonly time?: string;
  readonly duration?: number;
  readonly running: boolean;
  /** Source evidence that prevents this projected root from being archived. */
  readonly archiveIssue?: string;
}
export interface RuleWorld {
  readonly facts: ReadonlyMap<string, RuleFact>;
  readonly today: LocalDate;
  readonly statuses: RuleStatusCatalog;
  readonly children: ReadonlyMap<string, readonly RuleFact[]>;
  readonly dependencies: ReadonlyMap<string, readonly RuleFact[]>;
  readonly consumers: ReadonlyMap<string, readonly RuleFact[]>;
}
function append(map: Map<string, RuleFact[]>, key: string | undefined, fact: RuleFact): void {
  if (key === undefined) return;
  const list = map.get(key);
  if (list === undefined) map.set(key, [fact]);
  else list.push(fact);
}
export function createRuleWorld(
  facts: readonly RuleFact[],
  today: string,
  statuses: RuleStatusCatalog = exampleRuleStatuses,
): RuleWorld {
  const nodes = new Map<string, RuleFact>(),
    children = new Map<string, RuleFact[]>(),
    dependencies = new Map<string, RuleFact[]>(),
    consumers = new Map<string, RuleFact[]>();
  for (const f of facts) {
    if (nodes.has(f.id)) throw new Error('Duplicate rule occurrence ID');
    nodes.set(f.id, f);
    append(children, f.parentId, f);
    append(dependencies, f.dependencyId, f);
    for (const id of new Set(f.dependsOn)) append(consumers, id, f);
  }
  return {
    facts: nodes,
    children,
    dependencies,
    consumers,
    today: localDate(today),
    statuses,
  };
}
export function ruleStatus(world: RuleWorld, symbol: string): RuleStatus | undefined {
  return world.statuses.find((item) => item.symbol === (symbol === 'X' ? 'x' : symbol));
}
export type { RuleLinkResolver } from './ruleLinks';
export interface RuleProjection {
  readonly facts: readonly RuleFact[];
  readonly refs: ReadonlyMap<string, TaskNodeRef>;
  readonly commentRefs: ReadonlyMap<string, CommentRef>;
}
export function projectRuleFacts(
  roots: readonly TaskSnapshot[],
  resolve: RuleLinkResolver,
): RuleProjection {
  const facts: RuleFact[] = [];
  const refs = new Map<string, TaskNodeRef>(),
    commentRefs = new Map<string, CommentRef>();
  for (const root of roots) {
    const visit = (
      node: TaskSnapshot | SubtaskSnapshot,
      target: TaskNodeRef,
      parent?: RuleFact,
    ): void => {
      const id = taskNodeAddress(target),
        filePath = root.ref.filePath;
      refs.set(id, target);
      const comments = node.comments.map((comment) => {
        const commentId = JSON.stringify([id, comment.ref.relativeLine]);
        commentRefs.set(commentId, comment.ref);
        return { id: commentId, text: comment.text };
      });
      const line =
        target.type === 'task'
          ? target.ref.line
          : (parent?.line ?? root.ref.line) + target.ref.relativeLine;
      const fact: RuleFact = {
        id,
        filePath,
        line,
        ...(parent !== undefined && { parentId: parent.id }),
        title: node.markdownTitle,
        ...(node.description !== undefined && { description: node.description }),
        comments,
        status: node.statusSymbol,
        priority: node.priority,
        ...(node.recurrence !== undefined && { recurrence: node.recurrence }),
        onCompletion: node.onCompletion,
        tags: node.tags,
        ...(node.dependencyId !== undefined && { dependencyId: node.dependencyId }),
        dependsOn: node.dependsOn,
        linkedNotes: resolveLocalLinks(
          localLinkTargets(node.markdownTitle, node.description, node.comments),
          filePath,
          resolve,
        ),
        ...node.planning,
        running: node.timeEntries.some((entry) => entry.state === 'running'),
      };
      facts.push(fact);
      for (const child of node.subtasks) visit(child, { type: 'subtask', ref: child.ref }, fact);
    };
    visit(root, { type: 'task', ref: root.ref });
  }
  return { facts, refs, commentRefs };
}
