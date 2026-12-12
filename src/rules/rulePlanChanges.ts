import { tagComparisonKey } from '../markdown/tagSyntax';
import type { RuleFact } from './ruleFacts';
import type { RuleIntent } from './ruleSchema';

export interface FieldChange {
  key: string;
  before: string;
  after: string;
  tag?: string;
}

function cell(intent: RuleIntent): string {
  return JSON.stringify([
    intent.targetId,
    intent.field,
    intent.field === 'comment' ? intent.commentId : '',
  ]);
}

/** Each tag membership has its own author. Other fields, including individual comments, have one value. */
export function fieldChanges(intent: RuleIntent): FieldChange[] {
  const key = cell(intent);
  if (intent.field !== 'tags')
    return [{ key, before: JSON.stringify(intent.before), after: JSON.stringify(intent.after) }];
  const before = new Map(intent.before.map((tag) => [tagComparisonKey(tag), tag]));
  const after = new Map(intent.after.map((tag) => [tagComparisonKey(tag), tag]));
  const changes: FieldChange[] = [];
  for (const [id, tag] of before)
    if (!after.has(id)) changes.push({ key: key + id, tag, before: 'true', after: 'false' });
  for (const [id, tag] of after)
    if (!before.has(id)) changes.push({ key: key + id, tag, before: 'false', after: 'true' });
  return changes;
}

export function invertedDates(start: string | null, due: string | null): boolean {
  return start !== null && due !== null && start > due;
}

/** The native writer validates each endpoint separately, even for a single rule match. */
function orderDateWrites(changes: RuleIntent[]): void {
  const start = changes.findIndex((i) => i.field === 'start');
  const due = changes.findIndex((i) => i.field === 'due');
  const a = changes[start],
    b = changes[due];
  if (a?.field !== 'start' || b?.field !== 'due' || a.targetId !== b.targetId) return;
  if (invertedDates(a.after, b.after)) return;
  if (start < due ? invertedDates(a.after, b.before) : invertedDates(a.before, b.after)) {
    changes[start] = b;
    changes[due] = a;
  }
}

/** Compute values in authored order before choosing a safe write order for the final changes. */
export function netActions(intents: readonly RuleIntent[]): RuleIntent[] {
  const cells = new Map<string, RuleIntent>();
  for (const intent of intents) {
    const key = cell(intent),
      previous = cells.get(key);
    cells.set(
      key,
      previous === undefined ? intent : ({ ...intent, before: previous.before } as RuleIntent),
    );
  }
  const changes = [...cells.values()].filter(
    (i) => JSON.stringify(i.before) !== JSON.stringify(i.after),
  );
  if (changes.length > 1) orderDateWrites(changes);
  return changes;
}

function tagsAfter(before: readonly string[], changes: readonly FieldChange[]): string[] {
  const tags = new Map(before.map((tag) => [tagComparisonKey(tag), tag]));
  for (const { tag, after } of changes) {
    if (tag === undefined) continue;
    const id = tagComparisonKey(tag);
    if (after === 'false') tags.delete(id);
    else if (!tags.has(id)) tags.set(id, tag);
  }
  return [...tags.values()];
}
function selectTags(
  intent: Extract<RuleIntent, { field: 'tags' }>,
  fact: RuleFact,
  changes: readonly FieldChange[],
): RuleIntent | undefined {
  const after = tagsAfter(fact.tags, changes);
  return JSON.stringify(after) === JSON.stringify(fact.tags)
    ? undefined
    : { ...intent, before: fact.tags, after };
}
/** Rebase a selected part of a projected intent onto the exact facts used by the native guard. */
export function selectChanges(
  intent: RuleIntent,
  fact: RuleFact | undefined,
  changes: readonly FieldChange[],
): RuleIntent | undefined {
  if (fact === undefined || changes.length === 0) return undefined;
  if (intent.field === 'tags') return selectTags(intent, fact, changes);
  if (intent.field === 'archive') return intent;
  const before =
    intent.field === 'comment'
      ? fact.comments.find((c) => c.id === intent.commentId)?.text
      : (fact[intent.field] ?? null);
  if (before === undefined || before === intent.after) return undefined;
  return { ...intent, before } as RuleIntent;
}
