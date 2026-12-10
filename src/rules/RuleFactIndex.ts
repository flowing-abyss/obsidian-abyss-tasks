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
  return (path.split('/').pop() ?? '').replace(/\.md$/iu, '').toLowerCase();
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
  private readonly files_abyssPrivate = new Map<string, FileFacts>();
  private readonly nodes_abyssPrivate = new Map<string, RuleFact>();
  private readonly children_abyssPrivate: LinkMap = new Map();
  private readonly authored_abyssPrivate: LinkMap = new Map();
  private readonly consumers_abyssPrivate: LinkMap = new Map();
  private readonly mentions_abyssPrivate: LinkMap = new Map();
  private cached_abyssPrivate = new WeakMap<TaskSnapshot, ProjectedRoot>();
  private running_abyssPrivate = 0;
  constructor(private readonly resolve: RuleLinkResolver) {}

  get runningCount(): number {
    return this.running_abyssPrivate;
  }
  inFile(path: string): readonly RuleFact[] {
    return this.files_abyssPrivate.get(path)?.facts ?? [];
  }
  all(): RuleFact[] {
    return [...this.nodes_abyssPrivate.values()];
  }
  get(id: string): RuleFact | undefined {
    return this.nodes_abyssPrivate.get(id);
  }
  ref(fact: RuleFact): TaskNodeRef | undefined {
    return this.files_abyssPrivate.get(fact.filePath)?.refs.get(fact.id);
  }
  comment(fact: RuleFact, id: string): CommentRef | undefined {
    return this.files_abyssPrivate.get(fact.filePath)?.commentRefs.get(id);
  }
  hasLinks(path: string): boolean {
    return (this.files_abyssPrivate.get(path)?.names.size ?? 0) > 0;
  }
  linkedFrom(path: string): string[] {
    return [...(this.mentions_abyssPrivate.get(linkName(path)) ?? [])];
  }
  clear(): void {
    this.files_abyssPrivate.clear();
    this.nodes_abyssPrivate.clear();
    this.children_abyssPrivate.clear();
    this.authored_abyssPrivate.clear();
    this.consumers_abyssPrivate.clear();
    this.mentions_abyssPrivate.clear();
    this.running_abyssPrivate = 0;
    this.cached_abyssPrivate = new WeakMap();
  }

  private *neighbors(fact: RuleFact): Iterable<string> {
    if (fact.parentId !== undefined) yield fact.parentId;
    yield* this.children_abyssPrivate.get(fact.id) ?? [];
    for (const dependency of fact.dependsOn)
      yield* this.authored_abyssPrivate.get(dependency) ?? [];
    if (fact.dependencyId !== undefined)
      yield* this.consumers_abyssPrivate.get(fact.dependencyId) ?? [];
  }

  connected(ids: Iterable<string>): RuleFact[] {
    const visited = new Set(ids);
    for (const id of visited) {
      const f = this.nodes_abyssPrivate.get(id);
      if (f === undefined) continue;
      for (const neighbor of this.neighbors(f)) visited.add(neighbor);
    }
    return [...visited]
      .map((id) => this.nodes_abyssPrivate.get(id))
      .filter((fact): fact is RuleFact => fact !== undefined);
  }

  private register(f: RuleFact, add: boolean): void {
    if (add) this.nodes_abyssPrivate.set(f.id, f);
    else this.nodes_abyssPrivate.delete(f.id);
    if (f.parentId !== undefined) membership(this.children_abyssPrivate, f.parentId, f.id, add);
    if (f.dependencyId !== undefined)
      membership(this.authored_abyssPrivate, f.dependencyId, f.id, add);
    for (const dependency of f.dependsOn)
      membership(this.consumers_abyssPrivate, dependency, f.id, add);
    if (f.running) this.running_abyssPrivate += add ? 1 : -1;
  }

  private project(root: TaskSnapshot, force: boolean): ProjectedRoot {
    const prior = force ? undefined : this.cached_abyssPrivate.get(root);
    if (prior !== undefined) return prior;
    const names = new Set<string>();
    const projection = projectRuleFacts([root], (target, from) => {
      names.add(linkName(target));
      const path = this.resolve(target, from);
      if (path !== undefined) names.add(linkName(path));
      return path;
    });
    const result = { projection, names };
    this.cached_abyssPrivate.set(root, result);
    return result;
  }

  private projectFile_abyssPrivate(roots: readonly TaskSnapshot[], forceLinks: boolean): FileFacts {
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

  private changedIds_abyssPrivate(
    previous: readonly RuleFact[],
    next: readonly RuleFact[],
  ): Set<string> {
    const changed = new Set<string>();
    const newIds = new Set(next.map((f) => f.id));
    for (const f of previous) if (!newIds.has(f.id)) changed.add(f.id);
    for (const f of next) {
      const old = this.nodes_abyssPrivate.get(f.id);
      if (old !== f && JSON.stringify(old) !== JSON.stringify(f)) changed.add(f.id);
    }
    return changed;
  }

  private registerFile_abyssPrivate(path: string, file: FileFacts, add: boolean): void {
    for (const f of file.facts) this.register(f, add);
    for (const name of file.names) membership(this.mentions_abyssPrivate, name, path, add);
  }

  replace(
    path: string,
    roots: readonly TaskSnapshot[],
    forceLinks = false,
    collectChanges = true,
  ): RuleFact[] {
    const old = this.files_abyssPrivate.get(path);
    const next = this.projectFile_abyssPrivate(roots, forceLinks);
    const changed = collectChanges
      ? this.changedIds_abyssPrivate(old?.facts ?? [], next.facts)
      : new Set<string>();
    const affected = new Set(this.connected(changed).map((f) => f.id));
    if (old !== undefined) this.registerFile_abyssPrivate(path, old, false);
    this.registerFile_abyssPrivate(path, next, true);
    if (roots.length === 0) this.files_abyssPrivate.delete(path);
    else this.files_abyssPrivate.set(path, next);
    for (const id of changed) affected.add(id);
    return this.connected(affected);
  }
}
