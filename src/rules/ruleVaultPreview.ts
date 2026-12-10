import { taskNodeAddress, type TaskSnapshot } from '../tasks';
import { RuleArchiveSources } from './RuleArchiveSources';
import type { RuleCompute } from './RuleComputer';
import { projectRuleFacts, type RuleFact, type RuleLinkResolver } from './ruleFacts';
import type { PendingRuleArchive } from './ruleFile';
import { planWithRecovery } from './rulePlanRecovery';
import type { RuleDefinition, RuleStatusCatalog } from './ruleSchema';

export type RuleVaultTask = Pick<RuleFact, 'id' | 'title' | 'filePath' | 'line'>;
export interface RuleVaultPreview {
  readonly matches: readonly RuleVaultTask[];
  readonly changes: readonly RuleVaultTask[];
  readonly issues: readonly string[];
}

interface VaultSources {
  paths(): Iterable<string>;
  roots(path: string): readonly TaskSnapshot[];
  settled(path: string): boolean;
  resolve: RuleLinkResolver;
  yield(signal: AbortSignal): Promise<void>;
  compute: RuleCompute;
}
interface Inspection {
  readonly rules: readonly RuleDefinition[];
  readonly ruleId: string;
  readonly pendingArchives: readonly PendingRuleArchive[];
  readonly statuses: RuleStatusCatalog;
  readonly today: string;
  readonly signal: AbortSignal;
  current(): void;
}

function duplicateBlocks(roots: readonly TaskSnapshot[]): Set<string> {
  const sources = new Set<string>(),
    duplicates = new Set<string>();
  for (const root of roots) {
    if (sources.has(root.source.originalBlock)) duplicates.add(root.source.originalBlock);
    sources.add(root.source.originalBlock);
  }
  return duplicates;
}

/** Archive's guarded source removal must be able to identify a unique block in its own file. */
async function archiveIssues(
  roots: readonly TaskSnapshot[],
  archives: RuleArchiveSources,
  inspection: Inspection,
): Promise<Map<string, string>> {
  const duplicates = duplicateBlocks(roots),
    issues = new Map<string, string>();
  for (const root of roots) {
    let issue: string | undefined;
    if (inspection.pendingArchives.length > 0) {
      issue = await archives.interlock(
        inspection.pendingArchives,
        root.ref.filePath,
        await archives.digest(root),
        0,
      );
      inspection.current();
    }
    if (issue === undefined && duplicates.has(root.source.originalBlock))
      issue = 'Identical source blocks prevent this task from being archived.';
    if (issue !== undefined) issues.set(taskNodeAddress({ type: 'task', ref: root.ref }), issue);
  }
  return issues;
}

function appendBatch(
  facts: RuleFact[],
  roots: readonly TaskSnapshot[],
  resolve: RuleLinkResolver,
  held?: ReadonlyMap<string, string>,
): void {
  for (const fact of projectRuleFacts(roots, resolve).facts) {
    const archiveIssue = held?.get(fact.id);
    facts.push(archiveIssue === undefined ? fact : { ...fact, archiveIssue });
  }
}

/** Take a separate projection so an editor and the writer can evaluate concurrently. */
async function snapshot(sources: VaultSources, inspection: Inspection): Promise<RuleFact[]> {
  const facts: RuleFact[] = [];
  let rootsSinceYield = 0;
  const archives = inspection.rules.some((rule) =>
    rule.then.some((action) => action.kind === 'archive'),
  )
    ? new RuleArchiveSources(sources)
    : undefined;
  for (const path of sources.paths()) {
    const roots = sources.roots(path);
    const held =
      archives === undefined ? undefined : await archiveIssues(roots, archives, inspection);
    for (let offset = 0; offset < roots.length; offset += 48) {
      const batch = roots.slice(offset, offset + 48);
      appendBatch(facts, batch, sources.resolve, held);
      rootsSinceYield += batch.length;
      if (rootsSinceYield < 48) continue;
      await sources.yield(inspection.signal);
      inspection.current();
      rootsSinceYield = 0;
    }
  }
  return facts;
}

function tasks(ids: readonly string[], facts: ReadonlyMap<string, RuleFact>): RuleVaultTask[] {
  return ids
    .map((id) => {
      const fact = facts.get(id);
      if (fact === undefined) throw Error('A preview task is no longer available.');
      return { id, title: fact.title, filePath: fact.filePath, line: fact.line };
    })
    .sort((a, b) =>
      a.filePath === b.filePath ? a.line - b.line : a.filePath.localeCompare(b.filePath),
    );
}

export async function inspectVaultRule(
  sources: VaultSources,
  inspection: Inspection,
): Promise<RuleVaultPreview> {
  const facts = await snapshot(sources, inspection);
  inspection.current();
  const failed = new Map<string, string>();
  const plan = await planWithRecovery(
    {
      facts,
      subjects: facts.map((fact) => fact.id),
      rules: inspection.rules,
      inspectRule: inspection.ruleId,
      statuses: inspection.statuses,
      today: inspection.today,
    },
    {
      compute: sources.compute,
      resolve: sources.resolve,
      yield: (signal) => sources.yield(signal),
      full: true,
      signal: inspection.signal,
      failed,
    },
  );
  inspection.current();
  for (const message of failed.values()) throw Error(message);
  if (plan.inspection === undefined) throw Error('Could not complete the vault preview.');
  const byId = new Map(facts.map((fact) => [fact.id, fact]));
  return {
    matches: tasks(plan.inspection.matches, byId),
    changes: tasks(plan.inspection.changes, byId),
    issues: [...new Set(plan.issues.map((issue) => issue.message))],
  };
}
