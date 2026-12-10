import type { TaskAcceptedOccurrenceChange, TaskNodeRef, TaskSnapshot } from '../tasks';
import { RuleArchiveSources, type ArchiveWitness } from './RuleArchiveSources';
import type { RuleCompute } from './RuleComputer';
import { RuleFactIndex } from './RuleFactIndex';
import { RuleRunOccurrences } from './RuleRunOccurrences';
import type { RulesStore } from './RuleStore';
import type { RuleArchiveJournal, RuleTaskWriter, RuleWriteOutcome } from './RuleTaskWriter';
import type { RuleFact, RuleLinkResolver } from './ruleFacts';
import { copyRuleDraft, type PendingRuleArchive, type StoredRule } from './ruleFile';
import { fieldChanges, selectChanges } from './rulePlanChanges';
import { planWithRecovery } from './rulePlanRecovery';
import type { RulePlan, RulePlanInput } from './ruleReconciliation';
import type { RuleCondition, RuleDefinition, RuleIntent, RuleStatusCatalog } from './ruleSchema';
import { factAfterIntent } from './ruleSimulation';
import { ruleUsesToday, validateRule } from './ruleValidation';
import { inspectVaultRule, type RuleVaultPreview } from './ruleVaultPreview';
export type { RuleVaultPreview, RuleVaultTask } from './ruleVaultPreview';

interface RuntimePorts {
  store: RulesStore;
  paths(): Iterable<string>;
  roots(path: string): readonly TaskSnapshot[];
  settled(path: string): boolean;
  ready(): boolean;
  complete(): boolean;
  resolve: RuleLinkResolver;
  statuses(): RuleStatusCatalog;
  today(): string;
  yield(signal: AbortSignal): Promise<void>;
  compute: RuleCompute;
  write: RuleTaskWriter;
  id(): string;
  report(message: string): void;
  observe?(): void;
}
export interface RuleRunReport {
  readonly changed: number;
  readonly issues: ReadonlyArray<{ ruleId: string; message: string }>;
}
const emptyReport: RuleRunReport = { changed: 0, issues: [] };
type Wave = {
  counts: Map<string, Set<string>>;
  recorded: Map<string, number>;
  writeCounts: (increments: ReadonlyMap<string, number>) => Promise<void>;
  issues: Map<string, string>;
  failed: Map<string, string>;
  attempts: Map<string, number>;
  occurrences: RuleRunOccurrences;
};
interface WriteContext {
  signal: AbortSignal;
  epoch: number;
  stamp: number;
  reviewed: Map<string, RuleFact>;
}
interface WriteGroup {
  changed: boolean;
  evidence: RuleFact[];
  expected: Map<string, number>;
}
function canAttempt(wave: Wave, intent: RuleIntent, occurrence: string): boolean {
  const key = JSON.stringify([
    intent.ruleId,
    occurrence,
    intent.field,
    intent.before,
    intent.after,
  ]);
  const attempts = (wave.attempts.get(key) ?? 0) + 1;
  wave.attempts.set(key, attempts);
  if (attempts <= 3) return true;
  wave.issues.set(intent.ruleId, 'The source kept changing during reconciliation.');
  return false;
}
/** A later rule can continue across our own exact transaction. Replan on any native collateral change. */
function matchesProjection(
  before: RuleFact,
  actual: RuleFact,
  intent: RuleIntent,
  resolve: RuleLinkResolver,
): boolean {
  const expected = factAfterIntent(before, intent, resolve);
  if (expected === undefined) return false;
  const keys = Object.keys({ ...actual, ...expected }) as Array<keyof RuleFact>;
  return keys.every((key) =>
    key === 'linkResolutionPending'
      ? (actual[key] === true) === (expected[key] === true)
      : JSON.stringify(actual[key]) === JSON.stringify(expected[key]),
  );
}
function confirmation(outcome: RuleWriteOutcome): 'confirmed' | 'unconfirmed' {
  return outcome.state === 'changed' || outcome.state === 'unchanged' ? 'confirmed' : 'unconfirmed';
}
function reviewedIntent(
  intent: RuleIntent,
  group: WriteGroup,
  dependent: boolean,
  pass: {
    reviewed: ReadonlyMap<string, RuleFact>;
    rejected: Set<string>;
  },
): RuleIntent | undefined {
  if (group.changed || (dependent && group.evidence.some((f) => pass.rejected.has(f.id)))) {
    pass.rejected.add(intent.targetId);
    return undefined;
  }
  return intent.field === 'tags'
    ? selectChanges(intent, pass.reviewed.get(intent.targetId), fieldChanges(intent))
    : intent;
}
interface WriteObservation {
  target: RuleFact;
  group: WriteGroup;
  stamp: number;
  occurrence: string;
  reviewed: Map<string, RuleFact>;
}
function activeEntries(ports: RuntimePorts): StoredRule[] {
  const statuses = ports.statuses();
  return ports.store.state.rules.filter(
    (r) =>
      r.enabled &&
      r.pendingArchive === undefined &&
      validateRule(r.definition, statuses).length === 0,
  );
}
function usesVaultCondition(node: RuleCondition): boolean {
  if (node.kind === 'group') return node.children.some(usesVaultCondition);
  if (node.kind === 'predicate') return node.field === 'blocking';
  return (
    node.relation === 'blockers' ||
    node.relation === 'dependents' ||
    (node.where !== undefined && usesVaultCondition(node.where))
  );
}
function needsCompleteRead(rule: RuleDefinition): boolean {
  return (
    usesVaultCondition(rule.when) ||
    rule.then.some(
      (a) =>
        a.kind === 'setStatus' || (a.kind === 'setDate' && a.source.source === 'latestBlockerDue'),
    )
  );
}
function tally(wave: Wave, intent: RuleIntent, occurrence: string): void {
  const keys = wave.counts.get(intent.ruleId) ?? new Set<string>();
  keys.add(occurrence);
  wave.counts.set(intent.ruleId, keys);
}

/** Coalesces accepted Markdown changes. No parsing, worker or traversal runs in an index callback. */
export class RulesRuntime {
  private readonly index_abyssPrivate: RuleFactIndex;
  private readonly archiveSources_abyssPrivate: RuleArchiveSources;
  private readonly dirty_abyssPrivate = new Map<string, boolean>();
  private readonly archiveTokens_abyssPrivate = new Set<string>();
  private globalReads_abyssPrivate = new Set<string>();
  private awaitingCoverage_abyssPrivate = false;
  private readonly retryPaths_abyssPrivate = new Set<string>();
  private readonly versions_abyssPrivate = new Map<string, number>();
  private readonly listeners_abyssPrivate = new Set<() => void>();
  private readonly unsubscribe_abyssPrivate: () => void;
  private active_abyssPrivate: StoredRule[] = [];
  private signature_abyssPrivate = '';
  private day = '';
  private vaultDay_abyssPrivate = '';
  private vaultRevision_abyssPrivate = 0;
  private readonly vaultListeners_abyssPrivate = new Set<() => void>();
  private full_abyssPrivate = false;
  private disposed_abyssPrivate = false;
  private observed_abyssPrivate = false;
  private epoch = 0;
  private clock_abyssPrivate = 0;
  private work_abyssPrivate: Promise<RuleRunReport> | undefined;
  private controller_abyssPrivate: AbortController | undefined;
  private currentWave_abyssPrivate: Wave | undefined;
  private previous_abyssPrivate: RuleRunReport = emptyReport;
  // The native lifecycle harness observes the injected clock and writer through this property.
  constructor(private readonly ports: RuntimePorts) {
    this.index_abyssPrivate = new RuleFactIndex(ports.resolve);
    this.archiveSources_abyssPrivate = new RuleArchiveSources(ports);
    this.unsubscribe_abyssPrivate = ports.store.subscribe((event) => {
      if (event === 'rules') this.invalidatePreview();
      if (event === 'rules' || event === 'storage') this.configure_abyssPrivate();
      if (event === 'archive') this.invalidatePreview();
      if (event === 'archive' && this.work_abyssPrivate === undefined) {
        this.signature_abyssPrivate = '';
        this.configure_abyssPrivate();
      }
    });
    this.configure_abyssPrivate();
  }
  get status(): { running: boolean; report: RuleRunReport } {
    return { running: this.work_abyssPrivate !== undefined, report: this.previous_abyssPrivate };
  }
  subscribe(listener: () => void): () => void {
    this.listeners_abyssPrivate.add(listener);
    return () => this.listeners_abyssPrivate.delete(listener);
  }
  private notify(): void {
    for (const listener of this.listeners_abyssPrivate) listener();
  }
  private observeSources(): void {
    if (this.observed_abyssPrivate || this.disposed_abyssPrivate) return;
    this.observed_abyssPrivate = true;
    this.vaultDay_abyssPrivate = this.ports.today();
    this.ports.observe?.();
  }
  private invalidatePreview(): void {
    this.vaultRevision_abyssPrivate++;
    for (const listener of this.vaultListeners_abyssPrivate) listener();
  }
  subscribeVault(listener: () => void): () => void {
    this.observeSources();
    this.vaultListeners_abyssPrivate.add(listener);
    return () => this.vaultListeners_abyssPrivate.delete(listener);
  }
  private pendingArchives(): PendingRuleArchive[] {
    return this.ports.store.state.rules.flatMap((entry) => entry.pendingArchive ?? []);
  }
  private previewRules(draft: RuleDefinition): RuleDefinition[] {
    const enabled = new Set(activeEntries(this.ports).map((entry) => entry.definition.id));
    const rules = this.ports.store.state.rules.flatMap(({ definition }) => {
      if (definition.id === draft.id) return [draft];
      return enabled.has(definition.id) ? [definition] : [];
    });
    if (!rules.includes(draft)) rules.push(draft);
    return rules;
  }
  async previewVault(rule: RuleDefinition, signal: AbortSignal): Promise<RuleVaultPreview> {
    this.observeSources();
    const revision = this.vaultRevision_abyssPrivate;
    const today = this.ports.today();
    const current = (): void => {
      signal.throwIfAborted();
      if (this.disposed_abyssPrivate || !this.ports.ready() || !this.ports.store.state.ready)
        throw Error('The vault task index is not ready.');
      if (!this.ports.complete()) throw Error('The vault task index is incomplete.');
      if (revision !== this.vaultRevision_abyssPrivate || today !== this.ports.today())
        throw Error('The vault changed during preview.');
    };
    current();
    const statuses = this.ports.statuses();
    const issue = validateRule(rule, statuses)[0];
    if (issue !== undefined) throw Error(issue.message);
    return await inspectVaultRule(this.ports, {
      signal,
      current,
      statuses,
      today,
      rules: this.previewRules(copyRuleDraft(rule)),
      pendingArchives: this.pendingArchives(),
      ruleId: rule.id,
    });
  }
  private configure_abyssPrivate(): void {
    const s = this.ports.store.state;
    if (this.disposed_abyssPrivate || !s.ready) return;
    // Archive interlocks change eligibility for future passes, without cancelling their own write.
    const signature = JSON.stringify(
      s.rules
        .filter((r) => r.enabled)
        .map((r) => [r.definition.id, r.definition.when, r.definition.then]),
    );
    if (signature !== this.signature_abyssPrivate) {
      this.signature_abyssPrivate = signature;
      this.epoch++;
      this.controller_abyssPrivate?.abort();
      this.active_abyssPrivate = activeEntries(this.ports);
      this.globalReads_abyssPrivate = new Set(
        this.active_abyssPrivate
          .filter((r) => needsCompleteRead(r.definition))
          .map((r) => r.definition.id),
      );
      this.full_abyssPrivate = this.active_abyssPrivate.length > 0;
      if (!this.full_abyssPrivate) {
        this.index_abyssPrivate.clear();
        this.dirty_abyssPrivate.clear();
        this.retryPaths_abyssPrivate.clear();
        this.retrySubjects_abyssPrivate.clear();
        this.versions_abyssPrivate.clear();
      }
    }
    if (s.saved && s.error === undefined) this.schedule_abyssPrivate();
  }
  indexReady(): void {
    this.invalidatePreview();
    this.schedule_abyssPrivate();
  }
  semanticsChanged(): void {
    this.invalidatePreview();
    this.signature_abyssPrivate = '';
    this.configure_abyssPrivate();
  }
  dayChanged(): void {
    const today = this.ports.today();
    if (this.vaultDay_abyssPrivate !== today) {
      this.vaultDay_abyssPrivate = today;
      this.invalidatePreview();
    }
    if (this.active_abyssPrivate.some((r) => ruleUsesToday(r.definition)) && this.day !== today) {
      this.full_abyssPrivate = true;
      this.controller_abyssPrivate?.abort();
      this.schedule_abyssPrivate();
    }
  }
  accepted(change: TaskAcceptedOccurrenceChange): void {
    this.currentWave_abyssPrivate?.occurrences.accept(change);
    this.changed(change.paths);
  }
  changed(paths: readonly string[], links = false): void {
    this.invalidatePreview();
    if (this.disposed_abyssPrivate || this.active_abyssPrivate.length === 0 || !this.ports.ready())
      return;
    for (const path of paths) {
      this.versions_abyssPrivate.set(path, ++this.clock_abyssPrivate);
      this.dirty_abyssPrivate.set(path, links || this.dirty_abyssPrivate.get(path) === true);
    }
    this.schedule_abyssPrivate();
  }
  sourceHealth(path: string, phase: 'pending' | 'failed' | 'settled'): void {
    this.invalidatePreview();
    if (this.disposed_abyssPrivate || this.active_abyssPrivate.length === 0) return;
    if (phase === 'settled') {
      this.retryPaths_abyssPrivate.add(path);
      this.changed([path]);
    } else this.versions_abyssPrivate.set(path, ++this.clock_abyssPrivate);
  }
  linkResolved(path: string): void {
    const paths = this.index_abyssPrivate.linkedFrom(path);
    if (this.index_abyssPrivate.hasLinks(path)) paths.push(path);
    this.changed(paths, true);
  }
  linkChanged(path: string): void {
    this.changed(this.index_abyssPrivate.linkedFrom(path), true);
  }
  async resumeArchive(ruleId: string, token: string, revision: number): Promise<void> {
    if (this.archiveTokens_abyssPrivate.has(token))
      throw Error('The archive operation is still running.');
    await this.ports.store.resumeArchive(ruleId, token, revision);
    this.semanticsChanged();
  }
  idle(): Promise<RuleRunReport> {
    return this.work_abyssPrivate ?? Promise.resolve(emptyReport);
  }
  runAll(): Promise<RuleRunReport> {
    const state = this.ports.store.state;
    if (!state.ready || state.error !== undefined)
      return Promise.reject(Error(state.error ?? 'Rules are still loading.'));
    if (this.active_abyssPrivate.length > 0 && !this.ports.ready())
      return Promise.reject(Error('The vault task index is still loading.'));
    this.full_abyssPrivate = true;
    this.schedule_abyssPrivate();
    return this.idle();
  }
  private available_abyssPrivate(): boolean {
    const s = this.ports.store.state;
    return (
      !this.disposed_abyssPrivate &&
      this.active_abyssPrivate.length > 0 &&
      s.ready &&
      s.error === undefined &&
      this.ports.ready()
    );
  }
  private pending_abyssPrivate(): boolean {
    return (
      this.full_abyssPrivate ||
      this.dirty_abyssPrivate.size > 0 ||
      this.retrySubjects_abyssPrivate.size > 0
    );
  }
  private schedule_abyssPrivate(): void {
    if (
      this.awaitingCoverage_abyssPrivate &&
      !this.disposed_abyssPrivate &&
      this.ports.complete()
    ) {
      this.full_abyssPrivate = true;
      this.awaitingCoverage_abyssPrivate = false;
    }
    if (
      this.work_abyssPrivate !== undefined ||
      !this.available_abyssPrivate() ||
      !this.pending_abyssPrivate()
    )
      return;
    const writeCounts = this.ports.store.counterWriter();
    this.work_abyssPrivate = Promise.resolve().then(() => this.drain(writeCounts));
    this.notify();
  }
  private async hydrate(signal: AbortSignal): Promise<RuleFact[]> {
    this.index_abyssPrivate.clear();
    let count = 0;
    for (const path of this.ports.paths()) {
      signal.throwIfAborted();
      this.index_abyssPrivate.replace(path, this.ports.roots(path), false, false);
      if (++count % 24 === 0) await this.ports.yield(signal);
    }
    return this.index_abyssPrivate.all();
  }
  private async collect(full: boolean, signal: AbortSignal): Promise<RuleFact[]> {
    const dirty = new Map(this.dirty_abyssPrivate);
    this.dirty_abyssPrivate.clear();
    const retry = [...this.retrySubjects_abyssPrivate];
    this.retrySubjects_abyssPrivate.clear();
    const retryPaths = [...this.retryPaths_abyssPrivate];
    this.retryPaths_abyssPrivate.clear();
    if (full) return await this.hydrate(signal);
    const ids = new Set<string>(retry);
    for (const [path, links] of dirty) {
      for (const f of this.index_abyssPrivate.replace(path, this.ports.roots(path), links))
        ids.add(f.id);
    }
    for (const path of retryPaths)
      for (const f of this.index_abyssPrivate.inFile(path)) ids.add(f.id);
    return this.index_abyssPrivate.connected(ids);
  }
  private async runPasses(wave: Wave, signal: AbortSignal): Promise<void> {
    try {
      await this.ports.yield(signal);
      if (!signal.aborted) this.observeSources();
      while (this.hasWork(signal)) {
        await this.pass(wave, signal);
        if (this.dirty_abyssPrivate.size > 0) await this.ports.yield(signal);
      }
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }
  private resetInterruptedAttempts(wave: Wave): void {
    if (this.controller_abyssPrivate?.signal.aborted !== true) return;
    for (const [id, message] of wave.failed)
      if (wave.issues.get(id) === message) wave.issues.delete(id);
    wave.failed.clear();
    wave.attempts.clear();
  }
  private recordFailure(wave: Wave, error: unknown): void {
    const message = error instanceof Error ? error.message : 'Could not reconcile task rules.';
    this.ports.report(message);
    wave.issues.set('', message);
  }
  private async drain(writeCounts: Wave['writeCounts']): Promise<RuleRunReport> {
    const wave: Wave = {
      counts: new Map(),
      recorded: new Map(),
      writeCounts,
      issues: new Map(),
      attempts: new Map(),
      occurrences: new RuleRunOccurrences(),
      failed: new Map(),
    };
    this.currentWave_abyssPrivate = wave;
    try {
      // Keep the same occurrence witnesses until every overlapping request and its writes settle.
      while (this.available_abyssPrivate() && this.pending_abyssPrivate()) {
        if (!this.ports.store.state.saved) {
          await this.ports.store.whenSettled();
          continue;
        }
        this.resetInterruptedAttempts(wave);
        const controller = new AbortController();
        this.controller_abyssPrivate = controller;
        try {
          await this.runPasses(wave, controller.signal);
        } finally {
          await this.flushCounts_abyssPrivate();
        }
      }
    } catch (error) {
      this.recordFailure(wave, error);
    }
    const storageError = this.ports.store.state.error;
    if (storageError !== undefined) wave.issues.set('', storageError);
    this.currentWave_abyssPrivate = undefined;
    this.work_abyssPrivate = undefined;
    this.controller_abyssPrivate = undefined;
    const report = {
      changed: [...wave.counts.values()].reduce((s, t) => s + t.size, 0),
      issues: [...wave.issues].map(([ruleId, message]) => ({ ruleId, message })),
    };
    this.previous_abyssPrivate = report;
    this.notify();
    return report;
  }
  private flushCounts_abyssPrivate(): Promise<void> {
    const wave = this.currentWave_abyssPrivate;
    if (wave === undefined) return Promise.resolve();
    const increments = new Map<string, number>();
    for (const [id, targets] of wave.counts) {
      const difference = targets.size - (wave.recorded.get(id) ?? 0);
      if (difference > 0) {
        increments.set(id, difference);
        wave.recorded.set(id, targets.size);
      }
    }
    return increments.size > 0 ? wave.writeCounts(increments) : Promise.resolve();
  }
  private hasWork(signal: AbortSignal): boolean {
    return (
      !signal.aborted &&
      this.available_abyssPrivate() &&
      this.ports.store.state.saved &&
      this.pending_abyssPrivate()
    );
  }
  private async pass(wave: Wave, signal: AbortSignal): Promise<void> {
    const full = this.full_abyssPrivate,
      stamp = this.clock_abyssPrivate;
    this.full_abyssPrivate = false;
    const facts = await this.collect(full, signal);
    if (facts.length === 0) return;
    if (stamp !== this.clock_abyssPrivate) {
      this.requeue_abyssPrivate(facts);
      return;
    }
    this.day = this.ports.today();
    const rules = activeEntries(this.ports)
      .map((r) => r.definition)
      .filter((r) => this.canRead_abyssPrivate(r.id, wave));
    if (rules.length === 0) return;
    const input: RulePlanInput = {
      facts,
      subjects: facts.map((f) => f.id),
      rules,
      statuses: this.ports.statuses(),
      today: this.day,
    };
    const plan = await planWithRecovery(input, {
      compute: this.ports.compute,
      resolve: this.ports.resolve,
      yield: (active) => this.ports.yield(active),
      full,
      signal,
      failed: wave.failed,
    });
    signal.throwIfAborted();
    for (const [id, message] of wave.failed) wave.issues.set(id, message);
    if (stamp !== this.clock_abyssPrivate) {
      this.requeue_abyssPrivate(facts);
      return;
    }
    for (const issue of plan.issues) wave.issues.set(issue.ruleId, issue.message);
    await this.apply(plan, facts, wave, signal);
  }
  private requeue_abyssPrivate(facts: readonly RuleFact[]): void {
    // Force reevaluation even when a plan was displaced by an accepted change in another component.
    for (const f of facts) this.retrySubjects_abyssPrivate.add(f.id);
  }
  private canRead_abyssPrivate(ruleId: string, wave: Wave): boolean {
    if (!this.globalReads_abyssPrivate.has(ruleId) || this.ports.complete()) return true;
    // A previously empty source may contain a new blocker ID.
    this.awaitingCoverage_abyssPrivate = true;
    wave.issues.set(ruleId, 'Waiting for a complete vault read.');
    return false;
  }
  private readonly retrySubjects_abyssPrivate = new Set<string>();
  private group(
    sourceId: string,
    original: ReadonlyMap<string, RuleFact>,
    initial: ReadonlyMap<string, number>,
  ): WriteGroup {
    const evidence = this.index_abyssPrivate.connected([sourceId]);
    const changed = evidence.some(
      (f) =>
        initial.get(f.filePath) !== this.versions_abyssPrivate.get(f.filePath) &&
        JSON.stringify(original.get(f.id)) !== JSON.stringify(f),
    );
    if (changed) this.requeue_abyssPrivate(evidence);
    return {
      changed,
      evidence,
      expected: new Map(
        evidence.map((f) => [f.filePath, this.versions_abyssPrivate.get(f.filePath) ?? 0]),
      ),
    };
  }
  private async apply(
    plan: RulePlan,
    facts: readonly RuleFact[],
    wave: Wave,
    signal: AbortSignal,
  ): Promise<void> {
    if (plan.intents.length === 0) return;
    const conditional = new Set(plan.afterAcceptance),
      rejected = new Set<string>();
    const original = new Map(facts.map((f) => [f.id, f])),
      initial = new Map(this.versions_abyssPrivate),
      epoch = this.epoch;
    let key = '',
      group: WriteGroup | undefined;
    for (const [position, intent] of plan.intents.entries()) {
      signal.throwIfAborted();
      const next = JSON.stringify([intent.ruleId, intent.sourceId]);
      if (group === undefined || key !== next) {
        key = next;
        group = this.group(intent.sourceId, original, initial);
      }
      const candidate = reviewedIntent(intent, group, conditional.has(position), {
        reviewed: original,
        rejected,
      });
      if (candidate === undefined) continue;
      const outcome = await this.writeIntent_abyssPrivate(candidate, group, wave, {
        signal,
        epoch,
        stamp: this.clock_abyssPrivate,
        reviewed: original,
      });
      if (outcome === 'unconfirmed') rejected.add(intent.targetId);
      if (outcome === 'replan') {
        this.requeue_abyssPrivate(facts);
        return;
      }
    }
  }
  private changedOutside_abyssPrivate(stamp: number, path?: string, other?: string): boolean {
    if (stamp === this.clock_abyssPrivate) return false;
    for (const [name, time] of this.versions_abyssPrivate)
      if (time > stamp && name !== path && name !== other) return true;
    return false;
  }
  private current_abyssPrivate(
    context: WriteContext,
    group: WriteGroup,
    destination?: string,
  ): boolean {
    if (
      this.disposed_abyssPrivate ||
      context.signal.aborted ||
      context.epoch !== this.epoch ||
      this.ports.store.state.error !== undefined
    )
      return false;
    if (this.changedOutside_abyssPrivate(context.stamp, destination)) return false;
    return [...group.expected].every(
      ([path, version]) =>
        (this.versions_abyssPrivate.get(path) ?? 0) === version && this.ports.settled(path),
    );
  }
  private archiveJournal_abyssPrivate(
    entry: StoredRule,
    target: RuleFact,
    witness: ArchiveWitness | undefined,
  ): RuleArchiveJournal & { destination?: string; close(): void } {
    let token: string | undefined;
    const journal: RuleArchiveJournal & { destination?: string; close(): void } = {
      before: async (path) => {
        if (witness === undefined) throw Error('The archive source could not be identified.');
        token = this.ports.id();
        this.archiveTokens_abyssPrivate.add(token);
        journal.destination = path;
        await this.ports.store.beginArchive(entry.definition.id, entry.revision, {
          token,
          source: target.filePath,
          ...witness,
          line: target.line,
          destination: path,
        });
      },
      settled: async () => {
        if (token !== undefined) await this.ports.store.resumeArchive(entry.definition.id, token);
      },
      close: () => {
        if (token !== undefined) this.archiveTokens_abyssPrivate.delete(token);
      },
    };
    return journal;
  }
  private async writeIntent_abyssPrivate(
    intent: RuleIntent,
    group: WriteGroup,
    wave: Wave,
    ctx: WriteContext,
  ): Promise<'confirmed' | 'unconfirmed' | 'replan'> {
    const entry = this.ports.store.state.rules.find(
      (r) => r.definition.id === intent.ruleId && r.enabled && r.pendingArchive === undefined,
    );
    const target = this.index_abyssPrivate.get(intent.targetId);
    if (entry === undefined || target === undefined) return 'unconfirmed';
    const ref = this.index_abyssPrivate.ref(target);
    if (ref === undefined || !this.current_abyssPrivate(ctx, group)) return 'unconfirmed';
    let witness: ArchiveWitness | undefined;
    if (intent.field === 'archive') {
      witness = await this.archiveWitness_abyssPrivate(intent.ruleId, ref, wave);
      if (witness === undefined) return 'unconfirmed';
    }
    const occurrence = wave.occurrences.token(ref);
    if (!canAttempt(wave, intent, occurrence)) return 'unconfirmed';
    const journal = this.archiveJournal_abyssPrivate(entry, target, witness);
    const guard = (): boolean =>
      this.canRead_abyssPrivate(intent.ruleId, wave) &&
      this.current_abyssPrivate(ctx, group, journal.destination) &&
      target.filePath !== journal.destination;
    const comment = this.index_abyssPrivate.commentFor(target, intent);
    const outcome = await this.ports.write(intent, ref, comment, guard, journal).finally(() => {
      journal.close();
    });
    const replan = this.accept(outcome, intent, wave, {
      target,
      group,
      stamp: ctx.stamp,
      occurrence,
      reviewed: ctx.reviewed,
    });
    if (replan || this.changedOutside_abyssPrivate(ctx.stamp, target.filePath, journal.destination))
      return 'replan';
    return confirmation(outcome);
  }
  private async archiveWitness_abyssPrivate(
    ruleId: string,
    ref: TaskNodeRef,
    wave: Wave,
  ): Promise<ArchiveWitness | undefined> {
    if (ref.type !== 'task') return undefined;
    const witness = await this.archiveSources_abyssPrivate.capture(ref.ref);
    if (witness === undefined) return undefined;
    const held = await this.archiveSources_abyssPrivate.interlock(
      this.pendingArchives(),
      ref.ref.filePath,
      witness,
      this.clock_abyssPrivate,
    );
    if (held !== undefined) {
      wave.issues.set(ruleId, held);
      return undefined;
    }
    return witness;
  }
  private accept(
    outcome: RuleWriteOutcome,
    intent: RuleIntent,
    wave: Wave,
    observation: WriteObservation,
  ): boolean {
    const { target, group, stamp } = observation;
    if (outcome.message !== undefined) wave.issues.set(intent.ruleId, outcome.message);
    if (outcome.state === 'changed') {
      tally(wave, intent, observation.occurrence);
      if (this.disposed_abyssPrivate) return true;
      this.requeue_abyssPrivate(
        this.index_abyssPrivate.replace(target.filePath, this.ports.roots(target.filePath)),
      );
      group.expected.set(target.filePath, this.versions_abyssPrivate.get(target.filePath) ?? 0);
      return this.continueWrite(outcome, intent, wave, observation);
    }
    if (outcome.state === 'stale' && this.clock_abyssPrivate !== stamp)
      this.requeue_abyssPrivate(group.evidence);
    return false;
  }
  private continueWrite(
    outcome: RuleWriteOutcome,
    intent: RuleIntent,
    wave: Wave,
    observation: WriteObservation,
  ): boolean {
    const { target } = observation;
    // The next action needs both the native candidate and the same physical occurrence.
    if (
      outcome.retainsSource?.() !== true ||
      !wave.occurrences.retains(this.index_abyssPrivate.ref(target), observation.occurrence)
    )
      return true;
    const observed = this.index_abyssPrivate.get(target.id);
    if (observed !== undefined && matchesProjection(target, observed, intent, this.ports.resolve))
      observation.reviewed.set(target.id, observed);
    return false;
  }
  dispose(): void {
    this.disposed_abyssPrivate = true;
    void this.flushCounts_abyssPrivate().catch((cause: unknown) => {
      this.ports.report(cause instanceof Error ? cause.message : 'Could not save rule counters.');
    });
    this.controller_abyssPrivate?.abort();
    this.unsubscribe_abyssPrivate();
    this.listeners_abyssPrivate.clear();
    this.invalidatePreview();
    this.vaultListeners_abyssPrivate.clear();
    this.index_abyssPrivate.clear();
    this.dirty_abyssPrivate.clear();
    this.versions_abyssPrivate.clear();
    this.retrySubjects_abyssPrivate.clear();
  }
}
