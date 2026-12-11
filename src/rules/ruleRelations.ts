import { shiftLocalDate } from '../tasks/domain/localDateMath';
import { localDate } from '../tasks/domain/valueObjects';
import { ruleStatus, type RuleFact, type RuleWorld } from './ruleFacts';
import type { RuleDateSource, RuleRelation } from './ruleSchema';

interface Relations {
  nodes: RuleFact[];
  issue?: string;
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
      return { nodes: [...(world.children.get(f.id) ?? [])] };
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
  if (id === undefined) return { nodes: [] };
  const consumers = world.consumers.get(id) ?? [];
  if (consumers.length > 0 && world.dependencies.get(id)?.length !== 1)
    return {
      nodes: [],
      issue:
        'Multiple tasks have this blocker ID. Give each blocker a unique ID and update its dependents.',
    };
  return { nodes: [...consumers] };
}
function parent(world: RuleWorld, f: RuleFact): Relations {
  if (f.parentId === undefined) return { nodes: [] };
  const node = world.facts.get(f.parentId);
  return node === undefined
    ? {
        nodes: [],
        issue: 'The parent task is unavailable. Check the task nesting in the source note.',
      }
    : { nodes: [node] };
}
function hierarchy(
  world: RuleWorld,
  f: RuleFact,
  relation: 'ancestors' | 'descendants',
): Relations {
  const result: Relations = { nodes: [] },
    seen = new Set([f.id]),
    queue = [f];
  for (const node of queue) {
    const next =
      relation === 'ancestors' ? parent(world, node) : sourceRelations(world, node, 'children');
    if (next.issue !== undefined) result.issue ??= next.issue;
    for (const item of next.nodes) {
      if (seen.has(item.id)) {
        result.issue ??=
          'The task hierarchy contains a cycle. Check the task nesting in the source note.';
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
  const result: Relations = { nodes: [] };
  for (const id of new Set(f.dependsOn)) {
    const matches = world.dependencies.get(id) ?? [];
    const first = matches[0];
    if (first !== undefined && matches.length === 1) result.nodes.push(first);
    else
      result.issue ??=
        matches.length === 0
          ? 'A blocker ID matches no task. Correct the dependency or give its blocker the missing ID.'
          : 'A blocker ID matches multiple tasks. Give each blocker a unique ID and update its dependents.';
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
type Blockage =
  | { readonly value: 'blocked' | 'clear' }
  | { readonly value: 'unresolved'; readonly issue?: string };
export function blockage(world: RuleWorld, f: RuleFact): Blockage {
  const edges = blockers(world, f),
    self = active(world, f);
  if (self === false) return { value: 'clear' };
  const states = edges.nodes.map((n) => active(world, n));
  if (self === true && states.includes(true)) return { value: 'blocked' };
  if (edges.issue !== undefined) return { value: 'unresolved', issue: edges.issue };
  if (states.includes(null) || (self === null && states.includes(true)))
    return { value: 'unresolved' };
  return { value: 'clear' };
}
/** An absent source is ordinary task state. A message identifies a problem that can be repaired. */
type DateResolution = { readonly value: string | undefined } | { readonly message: string };
function latestBlocker(world: RuleWorld, f: RuleFact, updated?: ChangedFacts): DateResolution {
  if (active(world, f) !== true) return { value: undefined };
  const edges = related(world, f, 'blockers', updated);
  if (edges.issue !== undefined) return { message: edges.issue };
  let latest: string | undefined;
  for (const node of edges.nodes) {
    const state = active(world, node);
    if (state === false) continue;
    if (state === null || node.due === undefined) return { value: undefined };
    if (latest === undefined || node.due > latest) latest = node.due;
  }
  return { value: latest };
}
function baseDate(
  source: RuleDateSource,
  world: RuleWorld,
  f: RuleFact,
  updated?: ChangedFacts,
): DateResolution {
  switch (source.source) {
    case 'today':
      return { value: world.today };
    case 'fixed':
      return { value: source.day };
    case 'task':
      return { value: f[source.field] };
    case 'parent': {
      const family = related(world, f, 'parent', updated);
      return family.issue === undefined
        ? { value: family.nodes[0]?.[source.field] }
        : { message: family.issue };
    }
    case 'latestBlockerDue':
      return latestBlocker(world, f, updated);
  }
}
export function resolveRuleDate(
  source: RuleDateSource,
  world: RuleWorld,
  f: RuleFact,
  updated?: ChangedFacts,
): DateResolution {
  const base = baseDate(source, world, f, updated);
  if (
    'message' in base ||
    base.value === undefined ||
    source.offset === undefined ||
    source.offset === 0
  )
    return base;
  const value = shiftLocalDate(localDate(base.value), source.offset);
  return value === undefined
    ? {
        message:
          'Adjust the day offset or source date to keep the result between 0000-01-01 and 9999-12-31.',
      }
    : { value };
}
