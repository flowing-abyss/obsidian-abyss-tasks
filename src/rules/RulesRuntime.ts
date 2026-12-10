import type { TaskAcceptedOccurrenceChange, TaskNodeRef, TaskSnapshot } from '../tasks';
import { RuleArchiveSources, type ArchiveWitness } from './RuleArchiveSources';
import type { RuleCompute } from './RuleComputer';
import { RuleFactIndex } from './RuleFactIndex';
import { RuleRunOccurrences } from './RuleRunOccurrences';
import type { RulesStore } from './RuleStore';
import type { RuleArchiveJournal, RuleTaskWriter, RuleWriteOutcome } from './RuleTaskWriter';
import type { RuleFact, RuleLinkResolver } from './ruleFacts';
import type { StoredRule } from './ruleFile';
import { planWithRecovery } from './rulePlanRecovery';
import type { RulePlanInput } from './ruleReconciliation';
import type { RuleCondition, RuleDefinition, RuleIntent, RuleStatusCatalog } from './ruleSchema';
import { ruleUsesToday, validateRule } from './ruleValidation';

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
        a.kind === 'startTimer' ||
        a.kind === 'setStatus' ||
        (a.kind === 'setDate' && a.source.source === 'latestBlockerDue'),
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
  private readonly index: RuleFactIndex;
  private readonly archiveSources: RuleArchiveSources;
  private readonly dirty = new Map<string, boolean>();
  private readonly archiveTokens = new Set<string>();
  private globalReads = new Set<string>();
  private awaitingCoverage = false;
  private readonly retryPaths = new Set<string>();
  private readonly versions = new Map<string, number>();
  private readonly listeners = new Set<() => void>();
  private readonly unsubscribe: () => void;
  private active: StoredRule[] = [];
  private signature = '';
  private day = '';
  private full = false;
  private disposed = false;
  private observed = false;
  private epoch = 0;
  private clock = 0;
  private work: Promise<RuleRunReport> | undefined;
  private controller: AbortController | undefined;
  private currentWave: Wave | undefined;
  private previous: RuleRunReport = emptyReport;
  constructor(private readonly ports: RuntimePorts) {
    this.index = new RuleFactIndex(ports.resolve);
    this.archiveSources = new RuleArchiveSources(ports);
    this.unsubscribe = ports.store.subscribe((event) => {
      if (event === 'rules' || event === 'storage') this.configure();
      if (event === 'archive' && this.work === undefined) {
        this.signature = '';
        this.configure();
      }
    });
    this.configure();
  }
  get status(): { running: boolean; report: RuleRunReport } {
    return { running: this.work !== undefined, report: this.previous };
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private notify(): void {
    for (const listener of this.listeners) listener();
  }
  private configure(): void {
    const s = this.ports.store.state;
    if (this.disposed || !s.ready) return;
    // Archive interlocks change eligibility for future passes, without cancelling their own write.
    const signature = JSON.stringify(
      s.rules
        .filter((r) => r.enabled)
        .map((r) => [r.definition.id, r.definition.when, r.definition.then]),
    );
    if (signature !== this.signature) {
      this.signature = signature;
      this.epoch++;
      this.controller?.abort();
      this.active = activeEntries(this.ports);
      this.globalReads = new Set(
        this.active.filter((r) => needsCompleteRead(r.definition)).map((r) => r.definition.id),
      );
      this.full = this.active.length > 0;
      if (!this.full) {
        this.index.clear();
        this.dirty.clear();
        this.retryPaths.clear();
        this.retrySubjects.clear();
        this.versions.clear();
      }
    }
    if (s.saved && s.error === undefined) this.schedule();
  }
  indexReady(): void {
    this.schedule();
  }
  semanticsChanged(): void {
    this.signature = '';
    this.configure();
  }
  dayChanged(): void {
    if (this.active.some((r) => ruleUsesToday(r.definition)) && this.day !== this.ports.today()) {
      this.full = true;
      this.controller?.abort();
      this.schedule();
    }
  }
  accepted(change: TaskAcceptedOccurrenceChange): void {
    this.currentWave?.occurrences.accept(change);
    this.changed(change.paths);
  }
  changed(paths: readonly string[], links = false): void {
    if (this.disposed || this.active.length === 0 || !this.ports.ready()) return;
    for (const path of paths) {
      this.versions.set(path, ++this.clock);
      this.dirty.set(path, links || this.dirty.get(path) === true);
    }
    this.schedule();
  }
  sourceHealth(path: string, phase: 'pending' | 'failed' | 'settled'): void {
    if (this.disposed || this.active.length === 0) return;
    if (phase === 'settled') {
      this.retryPaths.add(path);
      this.changed([path]);
    } else this.versions.set(path, ++this.clock);
  }
  linkResolved(path: string): void {
    const paths = this.index.linkedFrom(path);
    if (this.index.hasLinks(path)) paths.push(path);
    this.changed(paths, true);
  }
  linkChanged(path: string): void {
    this.changed(this.index.linkedFrom(path), true);
  }
  async resumeArchive(ruleId: string, token: string, revision: number): Promise<void> {
    if (this.archiveTokens.has(token)) throw Error('The archive operation is still running.');
    await this.ports.store.resumeArchive(ruleId, token, revision);
    this.semanticsChanged();
  }
  idle(): Promise<RuleRunReport> {
    return this.work ?? Promise.resolve(emptyReport);
  }
  runAll(): Promise<RuleRunReport> {
    this.full = true;
    this.schedule();
    return this.idle();
  }
  private eligible(): boolean {
    const s = this.ports.store.state;
    return (
      !this.disposed &&
      this.active.length > 0 &&
      s.ready &&
      s.saved &&
      s.error === undefined &&
      this.ports.ready()
    );
  }
  private schedule(): void {
    if (this.awaitingCoverage && !this.disposed && this.ports.complete()) {
      this.full = true;
      this.awaitingCoverage = false;
    }
    if (
      this.work !== undefined ||
      !this.eligible() ||
      (!this.full && this.dirty.size === 0 && this.retrySubjects.size === 0)
    )
      return;
    const controller = new AbortController();
    this.controller = controller;
    this.work = Promise.resolve()
      .then(() => this.drain(controller.signal))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return emptyReport;
        const message = error instanceof Error ? error.message : 'Could not reconcile task rules.';
        this.ports.report(message);
        this.previous = { changed: 0, issues: [{ ruleId: '', message }] };
        return this.previous;
      })
      .finally(() => {
        this.work = undefined;
        this.controller = undefined;
        this.notify();
        this.schedule();
      });
    this.notify();
  }
  private async hydrate(signal: AbortSignal): Promise<RuleFact[]> {
    this.index.clear();
    let count = 0;
    for (const path of this.ports.paths()) {
      signal.throwIfAborted();
      this.index.replace(path, this.ports.roots(path), false, false);
      if (++count % 24 === 0) await this.ports.yield(signal);
    }
    return this.index.all();
  }
  private async collect(full: boolean, signal: AbortSignal): Promise<RuleFact[]> {
    const dirty = new Map(this.dirty);
    this.dirty.clear();
    const retry = [...this.retrySubjects];
    this.retrySubjects.clear();
    const retryPaths = [...this.retryPaths];
    this.retryPaths.clear();
    if (full) return await this.hydrate(signal);
    const ids = new Set<string>(retry);
    for (const [path, links] of dirty) {
      for (const f of this.index.replace(path, this.ports.roots(path), links)) ids.add(f.id);
    }
    for (const path of retryPaths) for (const f of this.index.inFile(path)) ids.add(f.id);
    return this.index.connected(ids);
  }
  private async drain(signal: AbortSignal): Promise<RuleRunReport> {
    const wave: Wave = {
      counts: new Map(),
      recorded: new Map(),
      writeCounts: this.ports.store.counterWriter(),
      issues: new Map(),
      attempts: new Map(),
      occurrences: new RuleRunOccurrences(),
      failed: new Map(),
    };
    this.currentWave = wave;
    try {
      await this.ports.yield(signal);
      if (!this.observed && !signal.aborted) {
        this.observed = true;
        this.ports.observe?.();
      }
      while (this.hasWork(signal)) {
        await this.pass(wave, signal);
        if (this.dirty.size > 0) await this.ports.yield(signal);
      }
    } finally {
      await this.flushCounts();
      this.currentWave = undefined;
    }
    const report = {
      changed: [...wave.counts.values()].reduce((s, t) => s + t.size, 0),
      issues: [...wave.issues].map(([ruleId, message]) => ({ ruleId, message })),
    };
    this.previous = report;
    return report;
  }
  private flushCounts(): Promise<void> {
    const wave = this.currentWave;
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
  private timerBecameAvailable(previousRunning: number): boolean {
    return (
      previousRunning > 0 &&
      this.index.runningCount === 0 &&
      this.active.some((r) => r.definition.then.some((action) => action.kind === 'startTimer'))
    );
  }
  private hasWork(signal: AbortSignal): boolean {
    return (
      !signal.aborted &&
      this.eligible() &&
      (this.full || this.dirty.size > 0 || this.retrySubjects.size > 0)
    );
  }
  private async pass(wave: Wave, signal: AbortSignal): Promise<void> {
    const full = this.full,
      stamp = this.clock;
    this.full = false;
    const previousRunning = this.index.runningCount;
    const facts = await this.collect(full, signal);
    if (!full && this.timerBecameAvailable(previousRunning)) {
      this.full = true;
      return;
    }
    if (facts.length === 0) return;
    if (stamp !== this.clock) {
      this.requeue(facts);
      return;
    }
    this.day = this.ports.today();
    const rules = activeEntries(this.ports)
      .map((r) => r.definition)
      .filter((r) => this.canRead(r.id));
    if (rules.length === 0) return;
    const input: RulePlanInput = {
      facts,
      subjects: facts.map((f) => f.id),
      rules,
      statuses: this.ports.statuses(),
      today: this.day,
      runningCount: this.index.runningCount,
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
    if (stamp !== this.clock) {
      this.requeue(facts);
      return;
    }
    for (const issue of plan.issues) wave.issues.set(issue.ruleId, issue.message);
    await this.apply(plan.intents, facts, wave, signal);
  }
  private requeue(facts: readonly RuleFact[]): void {
    // Force reevaluation even when a plan was displaced by an accepted change in another component.
    for (const f of facts) this.retrySubjects.add(f.id);
  }
  private canRead(ruleId: string): boolean {
    if (!this.globalReads.has(ruleId) || this.ports.complete()) return true;
    // A previously empty source may contain a new blocker ID or an open timer.
    this.awaitingCoverage = true;
    return false;
  }
  private readonly retrySubjects = new Set<string>();
  private group(
    sourceId: string,
    original: ReadonlyMap<string, RuleFact>,
    initial: ReadonlyMap<string, number>,
  ): WriteGroup {
    const evidence = this.index.connected([sourceId]);
    const changed = evidence.some(
      (f) =>
        initial.get(f.filePath) !== this.versions.get(f.filePath) &&
        JSON.stringify(original.get(f.id)) !== JSON.stringify(f),
    );
    if (changed) this.requeue(evidence);
    return {
      changed,
      evidence,
      expected: new Map(evidence.map((f) => [f.filePath, this.versions.get(f.filePath) ?? 0])),
    };
  }
  private async apply(
    intents: readonly RuleIntent[],
    facts: readonly RuleFact[],
    wave: Wave,
    signal: AbortSignal,
  ): Promise<void> {
    if (intents.length === 0) return;
    const original = new Map(facts.map((f) => [f.id, f])),
      initial = new Map(this.versions),
      epoch = this.epoch;
    let key = '',
      group: WriteGroup | undefined;
    for (const intent of intents) {
      signal.throwIfAborted();
      const next = JSON.stringify([intent.ruleId, intent.sourceId]);
      if (group === undefined || key !== next) {
        key = next;
        group = this.group(intent.sourceId, original, initial);
      }
      if (group.changed) continue;
      if (await this.writeIntent(intent, group, wave, { signal, epoch, stamp: this.clock })) {
        this.requeue(facts);
        return;
      }
    }
  }
  private changedOutside(stamp: number, path?: string, other?: string): boolean {
    if (stamp === this.clock) return false;
    for (const [name, time] of this.versions)
      if (time > stamp && name !== path && name !== other) return true;
    return false;
  }
  private current(context: WriteContext, group: WriteGroup, destination?: string): boolean {
    if (
      this.disposed ||
      context.signal.aborted ||
      context.epoch !== this.epoch ||
      this.ports.store.state.error !== undefined
    )
      return false;
    if (this.changedOutside(context.stamp, destination)) return false;
    return [...group.expected].every(
      ([path, version]) => (this.versions.get(path) ?? 0) === version && this.ports.settled(path),
    );
  }
  private archiveJournal(
    entry: StoredRule,
    target: RuleFact,
    witness: ArchiveWitness | undefined,
  ): RuleArchiveJournal & { destination?: string; close(): void } {
    let token: string | undefined;
    const journal: RuleArchiveJournal & { destination?: string; close(): void } = {
      before: async (path) => {
        if (witness === undefined) throw Error('The archive source could not be identified.');
        token = this.ports.id();
        this.archiveTokens.add(token);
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
        if (token !== undefined) this.archiveTokens.delete(token);
      },
    };
    return journal;
  }
  private async writeIntent(
    intent: RuleIntent,
    group: WriteGroup,
    wave: Wave,
    ctx: WriteContext,
  ): Promise<boolean> {
    const entry = this.ports.store.state.rules.find(
      (r) => r.definition.id === intent.ruleId && r.enabled && r.pendingArchive === undefined,
    );
    const target = this.index.get(intent.targetId);
    if (entry === undefined || target === undefined) return false;
    const ref = this.index.ref(target);
    if (ref === undefined || !this.current(ctx, group)) return false;
    let witness: ArchiveWitness | undefined;
    if (intent.field === 'archive') {
      witness = await this.archiveWitness(intent.ruleId, ref, wave);
      if (witness === undefined) return false;
    }
    const occurrence = wave.occurrences.token(ref);
    if (!canAttempt(wave, intent, occurrence)) return false;
    const journal = this.archiveJournal(entry, target, witness);
    const guard = (): boolean =>
      this.canRead(intent.ruleId) &&
      this.current(ctx, group, journal.destination) &&
      target.filePath !== journal.destination;
    const comment =
      intent.field === 'comment' ? this.index.comment(target, intent.commentId) : undefined;
    const outcome = await this.ports.write(intent, ref, comment, guard, journal).finally(() => {
      journal.close();
    });
    const replan = this.accept(outcome, intent, wave, {
      target,
      group,
      stamp: ctx.stamp,
      occurrence,
    });
    if (replan) return true;
    return this.changedOutside(ctx.stamp, target.filePath, journal.destination);
  }
  private async archiveWitness(
    ruleId: string,
    ref: TaskNodeRef,
    wave: Wave,
  ): Promise<ArchiveWitness | undefined> {
    if (ref.type !== 'task') return undefined;
    const witness = await this.archiveSources.capture(ref.ref);
    if (witness === undefined) return undefined;
    for (const rule of this.ports.store.state.rules) {
      const marker = rule.pendingArchive;
      if (
        marker === undefined ||
        !(await this.archiveSources.holds(marker, ref.ref.filePath, witness, this.clock))
      )
        continue;
      wave.issues.set(
        ruleId,
        `Inspect the pending archive from ${marker.source} before archiving this task.`,
      );
      return undefined;
    }
    return witness;
  }
  private accept(
    outcome: RuleWriteOutcome,
    intent: RuleIntent,
    wave: Wave,
    observation: { target: RuleFact; group: WriteGroup; stamp: number; occurrence: string },
  ): boolean {
    const { target, group, stamp } = observation;
    if (outcome.message !== undefined) wave.issues.set(intent.ruleId, outcome.message);
    if (outcome.state === 'changed') {
      tally(wave, intent, observation.occurrence);
      if (this.disposed) return true;
      const previousRunning = this.index.runningCount;
      this.requeue(this.index.replace(target.filePath, this.ports.roots(target.filePath)));
      if (this.timerBecameAvailable(previousRunning)) this.full = true;
      group.expected.set(target.filePath, this.versions.get(target.filePath) ?? 0);
      // The next action needs both the native candidate and the same physical occurrence.
      return (
        outcome.retainsSource?.() !== true ||
        !wave.occurrences.retains(this.index.ref(target), observation.occurrence)
      );
    }
    if (outcome.state === 'stale' && this.clock !== stamp) this.requeue(group.evidence);
    return false;
  }
  dispose(): void {
    this.disposed = true;
    void this.flushCounts().catch((cause: unknown) => {
      this.ports.report(cause instanceof Error ? cause.message : 'Could not save rule counters.');
    });
    this.controller?.abort();
    this.unsubscribe();
    this.listeners.clear();
    this.index.clear();
    this.dirty.clear();
    this.versions.clear();
    this.retrySubjects.clear();
  }
}
