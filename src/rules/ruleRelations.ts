import { shiftLocalDate } from '../tasks/domain/localDateMath';
import { localDate } from '../tasks/domain/valueObjects';
import { ruleStatus, type RuleFact, type RuleWorld } from './ruleFacts';
import type { RuleDateSource, RuleRelation } from './ruleSchema';

interface Relations {
  nodes: RuleFact[];
  unknown: boolean;
}
type ChangedFacts = ReadonlyMap<string, RuleFact>;
export function related(
  world: RuleWorld,
  f: RuleFact,
  relation: RuleRelation,
  updated?: ChangedFacts,
): Relations {
  const result = sourceRelations(world, f, relation);
  if (updated === undefined || updated.size === 0) return result;
  return { ...result, nodes: result.nodes.map((n) => updated.get(n.id) ?? n) };
}
function sourceRelations(world: RuleWorld, f: RuleFact, relation: RuleRelation): Relations {
  switch (relation) {
    case 'children':
      return { nodes: [...(world.children.get(f.id) ?? [])], unknown: false };
    case 'parent':
      return parent(world, f);
    case 'ancestors':
    case 'descendants':
      return hierarchy(world, f, relation);
    case 'blockers':
      return blockers(world, f);
    case 'dependents':
      return dependents(world, f);
  }
}
function dependents(world: RuleWorld, f: RuleFact): Relations {
  const id = f.dependencyId;
  if (id === undefined) return { nodes: [], unknown: false };
  const consumers = world.consumers.get(id) ?? [];
  if (consumers.length > 0 && world.dependencies.get(id)?.length !== 1)
    return { nodes: [], unknown: true };
  return { nodes: [...consumers], unknown: false };
}
function parent(world: RuleWorld, f: RuleFact): Relations {
  if (f.parentId === undefined) return { nodes: [], unknown: false };
  const node = world.facts.get(f.parentId);
  return { nodes: node !== undefined ? [node] : [], unknown: node === undefined };
}
function hierarchy(
  world: RuleWorld,
  f: RuleFact,
  relation: 'ancestors' | 'descendants',
): Relations {
  const result: Relations = { nodes: [], unknown: false },
    seen = new Set([f.id]),
    queue = [f];
  for (const node of queue) {
    const next =
      relation === 'ancestors' ? parent(world, node) : sourceRelations(world, node, 'children');
    if (next.unknown) result.unknown = true;
    for (const item of next.nodes) {
      if (seen.has(item.id)) {
        result.unknown = true;
        continue;
      }
      seen.add(item.id);
      result.nodes.push(item);
      queue.push(item);
    }
  }
  return result;
}
function blockers(world: RuleWorld, f: RuleFact): Relations {
  const result: Relations = { nodes: [], unknown: false };
  for (const id of new Set(f.dependsOn)) {
    const matches = world.dependencies.get(id) ?? [];
    const first = matches[0];
    if (first !== undefined && matches.length === 1) result.nodes.push(first);
    else result.unknown = true;
  }
  return result;
}
function active(world: RuleWorld, f: RuleFact): boolean | null {
  const s = ruleStatus(world, f.status);
  return s === undefined ? null : s.type === 'todo' || s.type === 'in-progress';
}
/** Native completion rejects an active candidate even if an authored blocker ID is ambiguous. */
export function blocksCompletion(world: RuleWorld, f: RuleFact, updated: ChangedFacts): boolean {
  if (active(world, f) === false) return false;
  return f.dependsOn.some(
    (id) =>
      world.dependencies
        .get(id)
        ?.some((other) => active(world, updated.get(other.id) ?? other) !== false) === true,
  );
}
export function blockage(world: RuleWorld, f: RuleFact): 'blocked' | 'clear' | 'unresolved' {
  const edges = blockers(world, f),
    self = active(world, f);
  if (self === false) return 'clear';
  const states = edges.nodes.map((n) => active(world, n));
  if (self === true && states.includes(true)) return 'blocked';
  if (edges.unknown || states.includes(null) || (self === null && states.includes(true)))
    return 'unresolved';
  return 'clear';
}
function latestBlocker(world: RuleWorld, f: RuleFact, updated?: ChangedFacts): string | undefined {
  const edges = related(world, f, 'blockers', updated);
  if (edges.unknown || active(world, f) !== true) return undefined;
  let latest: string | undefined;
  for (const node of edges.nodes) {
    const state = active(world, node);
    if (state === false) continue;
    if (state === null || node.due === undefined) return undefined;
    if (latest === undefined || node.due > latest) latest = node.due;
  }
  return latest;
}
export function resolveRuleDate(
  source: RuleDateSource,
  world: RuleWorld,
  f: RuleFact,
  updated?: ChangedFacts,
): string | undefined {
  let base: string | undefined;
  switch (source.source) {
    case 'today':
      base = world.today;
      break;
    case 'fixed':
      base = source.day;
      break;
    case 'task':
      base = f[source.field];
      break;
    case 'parent':
      base = related(world, f, 'parent', updated).nodes[0]?.[source.field];
      break;
    case 'latestBlockerDue':
      base = latestBlocker(world, f, updated);
      break;
  }
  return base === undefined ? undefined : shiftLocalDate(localDate(base), source.offset ?? 0);
}
