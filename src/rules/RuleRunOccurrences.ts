import {
  taskNodeRootRef,
  taskNodeSourceLine,
  type TaskAcceptedOccurrenceChange,
  type TaskNodeRef,
  type TaskOccurrenceAddress,
} from '../tasks';
import type { RuleFactIndex } from './RuleFactIndex';
import type { RuleFact } from './ruleFacts';
import type { RuleIntent } from './ruleSchema';

function key(address: TaskOccurrenceAddress): string {
  return JSON.stringify([
    address.filePath,
    address.rootRevision,
    address.rootLine,
    address.nodeOffset,
  ]);
}

function address(ref: TaskNodeRef): TaskOccurrenceAddress {
  const root = taskNodeRootRef(ref);
  return {
    filePath: root.filePath,
    rootLine: root.line,
    rootRevision: root.revision,
    nodeOffset: taskNodeSourceLine(ref) - root.line,
  };
}

interface Occurrence {
  readonly token: string;
  address: TaskOccurrenceAddress;
}

type CommentIntent = Extract<RuleIntent, { field: 'comment' }>;
interface CommentPosition {
  ordinal: number;
  markdown: string;
}

function rememberComments(
  comments: Map<string, CommentPosition>,
  index: RuleFactIndex,
  intent: CommentIntent,
): void {
  if (comments.has(intent.commentId)) return;
  const fact = index.get(intent.targetId);
  if (fact === undefined) return;
  for (const [ordinal, comment] of fact.comments.entries()) {
    const ref = index.commentAt(fact, comment.id);
    if (ref !== undefined) comments.set(comment.id, { ordinal, markdown: ref.originalMarkdown });
  }
}

/** Rule writes can move a comment's lines but preserve its position amongst its owner's comments. */
function resolveComment(
  index: RuleFactIndex,
  target: RuleFact,
  intent: CommentIntent,
  captured: CommentPosition | undefined,
): RuleIntent | undefined {
  if (captured === undefined) return undefined;
  const match = target.comments[captured.ordinal];
  if (match === undefined) return undefined;
  const resolved = match.id === intent.commentId ? intent : { ...intent, commentId: match.id };
  return index.commentAt(target, match.id)?.originalMarkdown === captured.markdown
    ? resolved
    : undefined;
}

export class RuleRunOccurrences {
  private readonly tokens = new Map<string, Occurrence>();
  private next = 0;

  private track(ref: TaskNodeRef): Occurrence {
    const current = address(ref);
    const id = key(current);
    let known = this.tokens.get(id);
    if (known === undefined) {
      known = { token: String(++this.next), address: current };
      this.tokens.set(id, known);
    }
    return known;
  }

  token(ref: TaskNodeRef): string {
    return this.track(ref).token;
  }

  retains(ref: TaskNodeRef | undefined, token: string): boolean {
    return ref !== undefined && this.tokens.get(key(address(ref)))?.token === token;
  }

  /** Capture all planned recipients before an earlier action can move their Markdown lines. */
  bind(
    intents: readonly RuleIntent[],
    index: RuleFactIndex,
  ): (intent: RuleIntent) => RuleIntent | undefined {
    const planned = new Map<string, Occurrence>();
    const comments = new Map<string, CommentPosition>();
    const capture = (id: string): void => {
      if (planned.has(id)) return;
      const fact = index.get(id);
      const ref = fact === undefined ? undefined : index.ref(fact);
      if (ref !== undefined) planned.set(id, this.track(ref));
    };
    for (const intent of intents) {
      capture(intent.sourceId);
      capture(intent.targetId);
      if (intent.field === 'comment') rememberComments(comments, index, intent);
    }
    const locate = (id: string): RuleFact | undefined => this.locate(index, id, planned.get(id));
    return (intent) => {
      const source = locate(intent.sourceId);
      const target = intent.targetId === intent.sourceId ? source : locate(intent.targetId);
      if (source === undefined || target === undefined) return undefined;
      const current =
        source.id === intent.sourceId && target.id === intent.targetId
          ? intent
          : { ...intent, sourceId: source.id, targetId: target.id };
      return current.field === 'comment'
        ? resolveComment(index, target, current, comments.get(current.commentId))
        : current;
    };
  }

  private locate(
    index: RuleFactIndex,
    id: string,
    known: Occurrence | undefined,
  ): RuleFact | undefined {
    if (known === undefined || this.tokens.get(key(known.address)) !== known) return undefined;
    const { filePath, rootLine, nodeOffset } = known.address;
    const line = rootLine + nodeOffset;
    const initial = index.get(id);
    const current =
      initial?.filePath === filePath && initial.line === line
        ? initial
        : index.inFile(filePath).find((f) => f.line === line);
    return current !== undefined && this.retains(index.ref(current), known.token)
      ? current
      : undefined;
  }

  accept(change: TaskAcceptedOccurrenceChange): void {
    if (this.tokens.size === 0) return;
    const continued = new Map<string, Occurrence>();
    for (const witness of change.witnesses) {
      if (witness.kind === 'created') continue;
      const before = key(witness.before);
      const known = this.tokens.get(before);
      this.tokens.delete(before);
      if (known !== undefined && witness.kind === 'continued') {
        known.address = witness.after;
        continued.set(key(witness.after), known);
      }
    }
    for (const item of change.invalidated) this.tokens.delete(key(item));
    for (const [id, known] of continued) this.tokens.set(id, known);
  }
}
