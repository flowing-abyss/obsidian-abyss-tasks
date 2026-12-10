import type { StoredRule } from '../../rules/ruleFile';
import type { RuleAction, RuleCondition, RuleDefinition } from '../../rules/ruleSchema';

type Part = RuleCondition | RuleAction;
function* parts(condition: RuleCondition): Generator<Part> {
  yield condition;
  if (condition.kind === 'group') {
    for (const child of condition.children) yield* parts(child);
  }
  if (condition.kind === 'related' && condition.where !== undefined) yield* parts(condition.where);
}
function index(rule: RuleDefinition): Part[] {
  return [...parts(rule.when), ...rule.then];
}
function detail(part: Part): unknown {
  if (part.kind === 'group') return { ...part, children: part.children.map((child) => child.id) };
  if (part.kind === 'related') return { ...part, where: part.where?.id };
  return part;
}
export function attachedInfo(rule: RuleDefinition | undefined, id?: string, offset = 0): unknown {
  if (rule === undefined) return { error: 'No attached rule.' };
  const nodes = index(rule);
  if (id === undefined) {
    const page = nodes.slice(offset, offset + 12);
    return {
      name: rule.name.slice(0, 100),
      description: rule.description?.slice(0, 160),
      nodes: page.map((n) => [n.id, n.kind === 'predicate' ? n.field : n.kind]),
      total: nodes.length,
      ...(offset + page.length < nodes.length ? { next: offset + page.length } : {}),
    };
  }
  const part = nodes.find((n) => n.id === id);
  if (part === undefined) return { error: 'Unknown node ID.' };
  const json = JSON.stringify(detail(part));
  const text = json.slice(offset, offset + 2000);
  return { text, ...(offset + text.length < json.length ? { next: offset + text.length } : {}) };
}
export function attachmentPrompt(entry: StoredRule | undefined): string {
  if (entry === undefined) return 'No attached rule.';
  const serialized = JSON.stringify(entry.definition);
  const title = `Attached rule (current revision ${entry.revision})`;
  if (serialized.length <= 3500) return `${title}: ${serialized}`;
  return `${title} outline. Use lookup attached with id or next offset: ${JSON.stringify(
    attachedInfo(entry.definition),
  )}`;
}

export function replaceParts(
  base: RuleDefinition,
  input: unknown,
): { when: unknown; then: unknown } {
  if (input === undefined) return { when: base.when, then: base.then };
  if (!Array.isArray(input)) throw Error('replaceNodes requires an array.');
  const replacements = new Map<string, unknown>();
  for (const node of input as unknown[]) {
    if (
      typeof node !== 'object' ||
      node === null ||
      !('id' in node) ||
      typeof node.id !== 'string' ||
      replacements.has(node.id)
    )
      throw Error('Give each replacement its existing unique ID.');
    replacements.set(node.id, node);
  }
  function replace(node: Part): unknown {
    if (replacements.has(node.id)) {
      const replacement = replacements.get(node.id);
      replacements.delete(node.id);
      return replacement;
    }
    if (node.kind === 'group') return { ...node, children: node.children.map(replace) };
    if (node.kind === 'related' && node.where !== undefined)
      return { ...node, where: replace(node.where) };
    return node;
  }
  const result = { when: replace(base.when), then: base.then.map(replace) };
  if (replacements.size > 0)
    throw Error('A replacement ID is missing or its parent was also replaced.');
  return result;
}
