import type { CommentRef, TaskNodeRef, TaskSnapshot } from '../tasks';
import {
  projectRuleFacts,
  type RuleFact,
  type RuleLinkResolver,
  type RuleProjection,
} from './ruleFacts';

type LinkMap = Map<string, Set<string>>;
function membership(map: LinkMap, key: string, value: string, add: boolean): void {
  const entries = map.get(key);
  if (add) {
    if (entries === undefined) map.set(key, new Set([value]));
    else entries.add(value);
  } else if (entries?.delete(value) === true && entries.size === 0) map.delete(key);
}

function linkName(path: string): string {
  return (path.split('#')[0]?.split('/').pop() ?? '').replace(/\.md$/iu, '').toLowerCase();
}

interface ProjectedRoot {
  readonly projection: RuleProjection;
  readonly names: ReadonlySet<string>;
}

interface FileFacts {
  readonly facts: readonly RuleFact[];
  readonly refs: ReadonlyMap<string, TaskNodeRef>;
  readonly commentRefs: ReadonlyMap<string, CommentRef>;
  readonly names: ReadonlySet<string>;
}

/** Stores only accepted data. Removing a dependency also dirties the consumers of its old ID. */
export class RuleFactIndex {
  private readonly files = new Map<string, FileFacts>();
  private readonly nodes = new Map<string, RuleFact>();
  private readonly children: LinkMap = new Map();
  private readonly authored: LinkMap = new Map();
  private readonly consumers: LinkMap = new Map();
  private readonly mentions: LinkMap = new Map();
  private cached = new WeakMap<TaskSnapshot, ProjectedRoot>();
  private running = 0;
  constructor(private readonly resolve: RuleLinkResolver) {}

  get runningCount(): number {
    return this.running;
  }
  inFile(path: string): readonly RuleFact[] {
    return this.files.get(path)?.facts ?? [];
  }
  all(): RuleFact[] {
    return [...this.nodes.values()];
  }
  get(id: string): RuleFact | undefined {
    return this.nodes.get(id);
  }
  ref(fact: RuleFact): TaskNodeRef | undefined {
    return this.files.get(fact.filePath)?.refs.get(fact.id);
  }
  comment(fact: RuleFact, id: string): CommentRef | undefined {
    return this.files.get(fact.filePath)?.commentRefs.get(id);
  }
  hasLinks(path: string): boolean {
    return (this.files.get(path)?.names.size ?? 0) > 0;
  }
  linkedFrom(path: string): string[] {
    return [...(this.mentions.get(linkName(path)) ?? [])];
  }
  clear(): void {
    this.files.clear();
    this.nodes.clear();
    this.children.clear();
    this.authored.clear();
    this.consumers.clear();
    this.mentions.clear();
    this.running = 0;
    this.cached = new WeakMap();
  }

  private *neighbors(fact: RuleFact): Iterable<string> {
    if (fact.parentId !== undefined) yield fact.parentId;
    yield* this.children.get(fact.id) ?? [];
    for (const dependency of fact.dependsOn) yield* this.authored.get(dependency) ?? [];
    if (fact.dependencyId !== undefined) yield* this.consumers.get(fact.dependencyId) ?? [];
  }

  connected(ids: Iterable<string>): RuleFact[] {
    const visited = new Set(ids);
    for (const id of visited) {
      const f = this.nodes.get(id);
      if (f === undefined) continue;
      for (const neighbor of this.neighbors(f)) visited.add(neighbor);
    }
    return [...visited]
      .map((id) => this.nodes.get(id))
      .filter((fact): fact is RuleFact => fact !== undefined);
  }

  private register(f: RuleFact, add: boolean): void {
    if (add) this.nodes.set(f.id, f);
    else this.nodes.delete(f.id);
    if (f.parentId !== undefined) membership(this.children, f.parentId, f.id, add);
    if (f.dependencyId !== undefined) membership(this.authored, f.dependencyId, f.id, add);
    for (const dependency of f.dependsOn) membership(this.consumers, dependency, f.id, add);
    if (f.running) this.running += add ? 1 : -1;
  }

  private project(root: TaskSnapshot, force: boolean): ProjectedRoot {
    const prior = force ? undefined : this.cached.get(root);
    if (prior !== undefined) return prior;
    const names = new Set<string>();
    const projection = projectRuleFacts([root], (target, from) => {
      names.add(linkName(target));
      const path = this.resolve(target, from);
      if (path !== undefined) names.add(linkName(path));
      return path;
    });
    const result = { projection, names };
    this.cached.set(root, result);
    return result;
  }

  private projectFile(roots: readonly TaskSnapshot[], forceLinks: boolean): FileFacts {
    const names = new Set<string>();
    const facts: RuleFact[] = [];
    const refs = new Map<string, TaskNodeRef>();
    const commentRefs = new Map<string, CommentRef>();
    for (const root of roots) {
      const part = this.project(root, forceLinks);
      for (const name of part.names) names.add(name);
      for (const f of part.projection.facts) facts.push(f);
      for (const [id, ref] of part.projection.refs) refs.set(id, ref);
      for (const [id, ref] of part.projection.commentRefs) commentRefs.set(id, ref);
    }
    return { facts, refs, commentRefs, names };
  }

  private changedIds(previous: readonly RuleFact[], next: readonly RuleFact[]): Set<string> {
    const changed = new Set<string>();
    const newIds = new Set(next.map((f) => f.id));
    for (const f of previous) if (!newIds.has(f.id)) changed.add(f.id);
    for (const f of next) {
      const old = this.nodes.get(f.id);
      if (old !== f && JSON.stringify(old) !== JSON.stringify(f)) changed.add(f.id);
    }
    return changed;
  }

  private registerFile(path: string, file: FileFacts, add: boolean): void {
    for (const f of file.facts) this.register(f, add);
    for (const name of file.names) membership(this.mentions, name, path, add);
  }

  replace(
    path: string,
    roots: readonly TaskSnapshot[],
    forceLinks = false,
    collectChanges = true,
  ): RuleFact[] {
    const old = this.files.get(path);
    const next = this.projectFile(roots, forceLinks);
    const changed = collectChanges
      ? this.changedIds(old?.facts ?? [], next.facts)
      : new Set<string>();
    const affected = new Set(this.connected(changed).map((f) => f.id));
    if (old !== undefined) this.registerFile(path, old, false);
    this.registerFile(path, next, true);
    if (roots.length === 0) this.files.delete(path);
    else this.files.set(path, next);
    for (const id of changed) affected.add(id);
    return this.connected(affected);
  }
}
