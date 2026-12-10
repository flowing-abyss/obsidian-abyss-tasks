import { createRuleWorld, type RuleFact, type RuleWorld } from './ruleFacts';
import type { RuleIntent } from './ruleSchema';

export function factAfterIntent(f: RuleFact, i: RuleIntent): RuleFact | undefined {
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
export function applyRuleIntents(world: RuleWorld, intents: readonly RuleIntent[]): RuleWorld {
  if (intents.length === 0) return world;
  const facts = new Map(world.facts);
  for (const intent of intents) {
    const before = facts.get(intent.targetId);
    if (before === undefined) continue;
    const after = factAfterIntent(before, intent);
    if (after !== undefined) facts.set(after.id, after);
    else removeFamily(before, facts, world);
  }
  return createRuleWorld([...facts.values()], world.today, world.statuses);
}
