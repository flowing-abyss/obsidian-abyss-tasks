import { createRuleWorld, type RuleFact, type RuleLinkResolver, type RuleWorld } from './ruleFacts';
import { localLinkTargets, resolveLocalLinks } from './ruleLinks';
import type { RuleIntent } from './ruleSchema';

function updatedRuleLinks(before: RuleFact, after: RuleFact, resolve?: RuleLinkResolver): RuleFact {
  const targets = localLinkTargets(after.title, after.description, after.comments);
  if (resolve !== undefined)
    return {
      ...after,
      linkedNotes: resolveLocalLinks(targets, after.filePath, resolve),
      linkResolutionPending: false,
    };
  const original = localLinkTargets(before.title, before.description, before.comments);
  if (original.length === targets.length && original.every((v, i) => v === targets[i]))
    return after;
  return { ...after, linkedNotes: [], linkResolutionPending: targets.length > 0 };
}

export function factAfterIntent(
  f: RuleFact,
  i: RuleIntent,
  resolve?: RuleLinkResolver,
): RuleFact | undefined {
  const after = changedFields(f, i);
  if (after === undefined) return undefined;
  if (i.field === 'title' || i.field === 'description' || i.field === 'comment')
    return updatedRuleLinks(f, after, resolve);
  return after;
}
function changedFields(f: RuleFact, i: RuleIntent): RuleFact | undefined {
  if (i.field === 'archive') return undefined;
  if (i.field === 'comment')
    return {
      ...f,
      comments: f.comments.map((c) => (c.id === i.commentId ? { ...c, text: i.after } : c)),
    };
  if (i.after === null) {
    const result = { ...f };
    delete result[i.field];
    return result;
  }
  return { ...f, [i.field]: i.after };
}
function removeFamily(f: RuleFact, facts: Map<string, RuleFact>, world: RuleWorld): void {
  const pending = [f];
  for (let i = 0; i < pending.length; i++) {
    const n = pending[i];
    if (n !== undefined && facts.delete(n.id))
      for (const child of world.children.get(n.id) ?? []) pending.push(child);
  }
}
function changesFact(before: RuleFact, intent: RuleIntent): boolean {
  if (intent.field === 'archive') return true;
  if (intent.field === 'comment')
    return before.comments.find((c) => c.id === intent.commentId)?.text !== intent.after;
  return JSON.stringify(before[intent.field] ?? null) !== JSON.stringify(intent.after);
}
export function applyRuleIntents(
  world: RuleWorld,
  intents: readonly RuleIntent[],
  resolve?: RuleLinkResolver,
  onChange?: (intent: RuleIntent) => void,
): RuleWorld {
  if (intents.length === 0) return world;
  const facts = new Map(world.facts);
  for (const intent of intents) {
    const before = facts.get(intent.targetId);
    if (before === undefined) continue;
    if (onChange !== undefined && changesFact(before, intent)) onChange(intent);
    const after = factAfterIntent(before, intent, resolve);
    if (after !== undefined) facts.set(after.id, after);
    else removeFamily(before, facts, world);
  }
  return createRuleWorld([...facts.values()], world.today, world.statuses);
}
