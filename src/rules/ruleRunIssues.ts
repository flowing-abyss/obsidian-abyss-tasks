import type { StoredRule } from './ruleFile';
import type { RuleDefinition } from './ruleSchema';

export interface RuleRunIssue {
  readonly ruleId: string;
  readonly nodeId?: string;
  readonly revision?: number;
  readonly message: string;
}

function key({ ruleId, nodeId, message }: RuleRunIssue): string {
  return JSON.stringify([ruleId, nodeId, message]);
}

/** Repeated occurrences of the same clause issue share one entry in a run or preview. */
export class RuleRunIssues {
  private readonly entries = new Map<string, RuleRunIssue>();

  add(issue: RuleRunIssue): void {
    this.entries.set(key(issue), issue);
  }
  remove(issue: RuleRunIssue): void {
    this.entries.delete(key(issue));
  }
  values(): IterableIterator<RuleRunIssue> {
    return this.entries.values();
  }
}
/** Keep the evaluated definition only for the lifetime of an attributed report entry. */
export class RuleIssueRevisions {
  private readonly sources = new WeakMap<RuleRunIssue, RuleDefinition>();

  bind(issue: RuleRunIssue, entry: StoredRule | undefined): RuleRunIssue {
    if (entry === undefined) return issue;
    const bound = { ...issue, revision: entry.revision };
    this.sources.set(bound, entry.definition);
    return bound;
  }
  private current(issue: RuleRunIssue, entries: readonly StoredRule[]): RuleRunIssue | undefined {
    const source = this.sources.get(issue);
    if (source === undefined) return issue;
    const entry = entries.find((r) => r.definition.id === issue.ruleId);
    if (entry?.enabled !== true) return undefined;
    if (entry.definition === source && entry.revision === issue.revision) return issue;
    if (
      JSON.stringify([source.when, source.then]) !==
      JSON.stringify([entry.definition.when, entry.definition.then])
    )
      return undefined;
    return this.bind(issue, entry);
  }
  refresh(
    issues: readonly RuleRunIssue[],
    entries: readonly StoredRule[],
  ): readonly RuleRunIssue[] {
    let updated: RuleRunIssue[] | undefined;
    for (const [index, issue] of issues.entries()) {
      const current = this.current(issue, entries);
      if (current !== issue) updated ??= issues.slice(0, index);
      if (current !== undefined) updated?.push(current);
    }
    return updated ?? issues;
  }
}
