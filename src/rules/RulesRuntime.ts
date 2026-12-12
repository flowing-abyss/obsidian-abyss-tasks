import type { TaskAcceptedOccurrenceChange, TaskNodeRef, TaskSnapshot } from '../tasks';
import { RuleArchiveSources, type ArchiveWitness } from './RuleArchiveSources';
import type { RuleCompute } from './RuleComputer';
import { RuleFactIndex } from './RuleFactIndex';
import { RuleRunOccurrences } from './RuleRunOccurrences';
import type { RulesStore } from './RuleStore';
import type { RuleArchiveJournal, RuleTaskWriter, RuleWriteOutcome } from './RuleTaskWriter';
import type { RuleFact, RuleLinkResolver } from './ruleFacts';
import { copyRuleDraft, type PendingRuleArchive, type StoredRule } from './ruleFile';
import { localLinkTargets, resolveLocalLinks } from './ruleLinks';
import { fieldChanges, selectChanges } from './rulePlanChanges';
import { planWithRecovery } from './rulePlanRecovery';
import type { RulePlan, RulePlanInput } from './ruleReconciliation';
import { RuleIssueRevisions, RuleRunIssues, type RuleRunIssue } from './ruleRunIssues';
import { RuleRunChanges, type RuleNoticeContext, type RuleRunNotice } from './ruleRunNotice';
import type { RuleCondition, RuleDefinition, RuleIntent, RuleStatusCatalog } from './ruleSchema';
import { factAfterIntent } from './ruleSimulation';
import { rulePredicates, ruleUsesToday, validateRule } from './ruleValidation';
import { inspectVaultRule, type RuleVaultPreview } from './ruleVaultPreview';
export type { RuleRunIssue } from './ruleRunIssues';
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
  report(message: string, delivery?: 'notice' | 'log'): void;
  applied?(notice: RuleRunNotice): void;
  observe?(): void;
}
export interface RuleRunReport {
  readonly changed: number;
  readonly issues: readonly RuleRunIssue[];
}
const emptyReport: RuleRunReport = { changed: 0, issues: [] };
type Wave = {
  notice: RuleRunChanges;
  counts: Map<string, Set<string>>;
  recorded: Map<string, number>;
  writeCounts: (increments: ReadonlyMap<string, number>) => Promise<void>;
  issues: RuleRunIssues;
  writeIssues: Map<string, { targetId: string; issue: RuleRunIssue }>;
  planIssues: Map<string, RuleRunIssue[]>;
  statusesChanged: boolean;
  revisions: RuleIssueRevisions;
  failed: Map<string, string>;
  interrupted: Array<{ issue: RuleRunIssue; pending: () => boolean }>;
  attempts: Map<string, number>;
  occurrences: RuleRunOccurrences;
};
interface WriteContext {
  signal: AbortSignal;
  epoch: number;
  stamp: number;
  reviewed: Map<string, RuleFact>;
  rejected: Set<string>;
  resolveIntent(intent: RuleIntent): RuleIntent | undefined;
}
interface WriteGroup {
  changed: boolean;
  applied: boolean;
  evidence: RuleFact[];
  expected: Map<string, number>;
  committed: Map<string, () => boolean>;
}
type WriteResult = 'confirmed' | 'unconfirmed' | 'replan' | 'replanAfterWrite' | 'reading';
function sameMatch(left: RuleIntent | undefined, right: RuleIntent): boolean {
  return left?.ruleId === right.ruleId && left.sourceId === right.sourceId;
}
function linksRetained(fact: RuleFact, resolve: RuleLinkResolver): boolean {
  const targets = localLinkTargets(fact.title, fact.description, fact.comments);
  return (
    JSON.stringify(resolveLocalLinks(targets, fact.filePath, resolve)) ===
    JSON.stringify(fact.linkedNotes)
  );
}
function actionIssue(
  wave: Wave,
  intent: RuleIntent,
  entry: StoredRule,
  message: string,
): RuleRunIssue {
  return wave.revisions.bind({ ruleId: intent.ruleId, nodeId: intent.actionId, message }, entry);
}
function trackWriteIssue(
  wave: Wave,
  intent: RuleIntent,
  { occurrence, entry }: WriteObservation,
  outcome: RuleWriteOutcome,
): void {
  if (
    outcome.message === undefined &&
    (wave.writeIssues.size === 0 || confirmation(outcome) !== 'confirmed')
  )
    return;
  const key = JSON.stringify([
    intent.ruleId,
    intent.actionId,
    occurrence,
    intent.field === 'comment' ? intent.commentId : undefined,
  ]);
  if (outcome.message === undefined) wave.writeIssues.delete(key);
  else
    wave.writeIssues.set(key, {
      targetId: intent.targetId,
      issue: actionIssue(wave, intent, entry, outcome.message),
    });
}
function canAttempt(
  wave: Wave,
  intent: RuleIntent,
  occurrence: string,
  entry: StoredRule,
): boolean {
  const key = JSON.stringify([
    intent.ruleId,
    occurrence,
    intent.field,
    intent.field === 'comment' ? intent.commentId : undefined,
    intent.before,
    intent.after,
  ]);
  const attempts = (wave.attempts.get(key) ?? 0) + 1;
  wave.attempts.set(key, attempts);
  if (attempts <= 3) return true;
  wave.issues.add(
    actionIssue(
      wave,
      intent,
      entry,
      'The source kept changing during reconciliation. Run the rule again after edits finish.',
    ),
  );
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
  return keys.every((key) => {
    if (key === 'linkResolutionPending') return (actual[key] === true) === (expected[key] === true);
    if (key === 'comments')
      return (
        actual.comments.length === expected.comments.length &&
        actual.comments.every((comment, index) => comment.text === expected.comments[index]?.text)
      );
    return JSON.stringify(actual[key]) === JSON.stringify(expected[key]);
  });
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
interface WriteObservation extends WriteContext {
  entry: StoredRule;
  notice: RuleNoticeContext | undefined;
  target: RuleFact;
  ref: TaskNodeRef;
  group: WriteGroup;
  occurrence: string;
}
type WriteJournal = RuleArchiveJournal & { destination?: string; close(): void };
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
function tally(wave: Wave, intent: RuleIntent, observation: WriteObservation): void {
  const { occurrence, notice } = observation;
  const keys = wave.counts.get(intent.ruleId) ?? new Set<string>();
  keys.add(occurrence);
  wave.counts.set(intent.ruleId, keys);
  if (notice !== undefined) wave.notice.record(occurrence, intent, notice);
}
function atRevision(wave: Wave, issue: RuleRunIssue, entries: readonly StoredRule[]): RuleRunIssue {
  const entry = entries.find((r) => r.definition.id === issue.ruleId);
  return wave.revisions.bind(issue, entry);
}
function discardOutdatedIssues(wave: Wave): void {
  if (!wave.statusesChanged) return;
  for (const issue of wave.issues.values()) {
    if (issue.ruleId !== '') wave.issues.remove(issue);
  }
  wave.interrupted.length = 0;
  wave.writeIssues.clear();
  wave.planIssues.clear();
  wave.statusesChanged = false;
}
function rememberIssue(wave: Wave, id: string, issue: RuleRunIssue): void {
  const current = wave.planIssues.get(id) ?? [];
  current.push(issue);
  wave.planIssues.set(id, current);
}
function updatePlanIssues(
  wave: Wave,
  plan: RulePlan,
  entries: readonly StoredRule[],
  reviewed: readonly string[],
): void {
  if (wave.planIssues.size > 0) for (const id of reviewed) wave.planIssues.delete(id);
  for (const { subjects, ...issue } of plan.issues) {
    const bound = atRevision(wave, issue, entries);
    if (subjects === undefined) {
      wave.issues.add(bound);
      continue;
    }
    for (const id of subjects) rememberIssue(wave, id, bound);
  }
}
function finalizeIssues(wave: Wave, index: RuleFactIndex, rules: readonly StoredRule[]): void {
  discardOutdatedIssues(wave);
  for (const { targetId, issue } of wave.writeIssues.values()) {
    const [current] = wave.revisions.refresh([issue], rules);
    if (current !== undefined) rememberIssue(wave, targetId, current);
  }
  for (const [id, issues] of wave.planIssues) {
    if (index.get(id) === undefined) wave.planIssues.delete(id);
    else for (const issue of issues) wave.issues.add(issue);
  }
  reportInterrupted(wave);
}
function reportInterrupted(wave: Wave): void {
  if (wave.interrupted.length === 0) return;
  const reported = [...wave.issues.values()];
  for (const { issue, pending } of wave.interrupted)
    if (
      !reported.some(
        (i) =>
          i.ruleId === issue.ruleId && i.nodeId === issue.nodeId && i.revision === issue.revision,
      ) &&
      pending()
    )
      wave.issues.add(issue);
}

type RuntimeEvent = 'status' | 'semantics';
type RuntimeListener = (event: RuntimeEvent) => void;

/** Coalesces accepted Markdown changes. No parsing, worker or traversal runs in an index callback. */
export class RulesRuntime {
  private readonly issueRevisions_abyssPrivate = new RuleIssueRevisions();
  private retainedIssues: Wave['planIssues'] = new Map();
  private readonly index_abyssPrivate: RuleFactIndex;
  private readonly archiveSources_abyssPrivate: RuleArchiveSources;
  private readonly dirty_abyssPrivate = new Map<string, boolean>();
  private readonly archiveTokens_abyssPrivate = new Set<string>();
  private globalReads_abyssPrivate = new Set<string>();
  private localRules_abyssPrivate = false;
  private readsLinks_abyssPrivate = false;
  private readonly reading_abyssPrivate = new Set<string>();
  private awaitingCoverage_abyssPrivate = false;
  private readonly retryPaths_abyssPrivate = new Set<string>();
  private readonly versions_abyssPrivate = new Map<string, number>();
  private readonly listeners_abyssPrivate = new Set<RuntimeListener>();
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
  private storageIssue_abyssPrivate: RuleRunIssue | undefined;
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
  subscribe(listener: RuntimeListener): () => void {
    this.listeners_abyssPrivate.add(listener);
    return () => this.listeners_abyssPrivate.delete(listener);
  }
  private notify(event: RuntimeEvent = 'status'): void {
    for (const listener of this.listeners_abyssPrivate) listener(event);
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
    this.refreshReport_abyssPrivate(s.rules);
    // Archive interlocks change eligibility for future passes, without cancelling their own write.
    const signature = JSON.stringify(
      s.rules
        .filter((r) => r.enabled)
        .map((r) => [r.definition.id, r.definition.when, r.definition.then]),
    );
    if (signature !== this.signature_abyssPrivate) {
      this.retainedIssues.clear();
      this.signature_abyssPrivate = signature;
      this.epoch++;
      this.controller_abyssPrivate?.abort();
      this.active_abyssPrivate = activeEntries(this.ports);
      this.globalReads_abyssPrivate = new Set(
        this.active_abyssPrivate
          .filter((r) => needsCompleteRead(r.definition))
          .map((r) => r.definition.id),
      );
      this.readsLinks_abyssPrivate = this.active_abyssPrivate.some(({ definition }) =>
        rulePredicates(definition.when).some((predicate) => predicate.field === 'linkedNote'),
      );
      this.localRules_abyssPrivate =
        !this.readsLinks_abyssPrivate &&
        this.globalReads_abyssPrivate.size === 0 &&
        !this.active_abyssPrivate.some(({ definition }) =>
          definition.then.some((action) => action.kind === 'archive'),
        );
      this.full_abyssPrivate = this.active_abyssPrivate.length > 0;
      if (!this.full_abyssPrivate) {
        this.index_abyssPrivate.clear();
        this.dirty_abyssPrivate.clear();
        this.retryPaths_abyssPrivate.clear();
        this.retrySubjects_abyssPrivate.clear();
        this.versions_abyssPrivate.clear();
        this.reading_abyssPrivate.clear();
      }
    }
    if (s.saved && s.error === undefined) this.schedule_abyssPrivate();
  }
  private refreshReport_abyssPrivate(entries: readonly StoredRule[]): void {
    const previous = this.previous_abyssPrivate;
    let issues = this.issueRevisions_abyssPrivate.refresh(previous.issues, entries);
    const storage = this.storageIssue_abyssPrivate;
    if (storage !== undefined && this.ports.store.state.error !== storage.message) {
      issues = issues.filter((issue) => issue !== storage);
      this.storageIssue_abyssPrivate = undefined;
    }
    if (issues === previous.issues) return;
    this.previous_abyssPrivate = { ...previous, issues };
    this.notify();
  }
  indexReady(): void {
    this.invalidatePreview();
    this.schedule_abyssPrivate();
  }
  semanticsChanged(): void {
    this.invalidatePreview();
    this.refreshReport_abyssPrivate([]);
    if (this.currentWave_abyssPrivate !== undefined)
      this.currentWave_abyssPrivate.statusesChanged = true;
    this.signature_abyssPrivate = '';
    this.configure_abyssPrivate();
    this.notify('semantics');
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
    if (phase === 'pending' && this.currentWave_abyssPrivate !== undefined)
      this.reading_abyssPrivate.add(path);
    else this.reading_abyssPrivate.delete(path);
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
    for (const [ruleId, message] of wave.failed) wave.issues.remove({ ruleId, message });
    wave.failed.clear();
    wave.attempts.clear();
  }
  private recordFailure(wave: Wave, error: unknown): void {
    const message = error instanceof Error ? error.message : 'Could not reconcile task rules.';
    const combined =
      wave.counts.size > 0 && this.ports.applied !== undefined && !this.disposed_abyssPrivate;
    this.ports.report(message, combined ? 'log' : 'notice');
    wave.issues.add({ ruleId: '', message });
  }
  private async drain(writeCounts: Wave['writeCounts']): Promise<RuleRunReport> {
    const wave: Wave = {
      notice: new RuleRunChanges(() => this.ports.statuses()),
      counts: new Map(),
      recorded: new Map(),
      writeCounts,
      issues: new RuleRunIssues(),
      writeIssues: new Map(),
      planIssues: new Map(),
      statusesChanged: false,
      revisions: this.issueRevisions_abyssPrivate,
      attempts: new Map(),
      occurrences: new RuleRunOccurrences(),
      failed: new Map(),
      interrupted: [],
    };
    this.currentWave_abyssPrivate = wave;
    try {
      // Keep the same occurrence witnesses until every overlapping request and its writes settle.
      while (this.available_abyssPrivate() && this.pending_abyssPrivate()) {
        if (!this.ports.store.state.saved) {
          await this.ports.store.whenSettled();
          continue;
        }
        discardOutdatedIssues(wave);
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
    const { error: storageError, rules } = this.ports.store.state;
    finalizeIssues(wave, this.index_abyssPrivate, rules);
    this.storageIssue_abyssPrivate =
      storageError === undefined ? undefined : { ruleId: '', message: storageError };
    if (this.storageIssue_abyssPrivate !== undefined)
      wave.issues.add(this.storageIssue_abyssPrivate);
    this.currentWave_abyssPrivate = undefined;
    this.reading_abyssPrivate.clear();
    this.work_abyssPrivate = undefined;
    this.controller_abyssPrivate = undefined;
    const report = {
      changed: [...wave.counts.values()].reduce((s, t) => s + t.size, 0),
      issues: wave.revisions.refresh([...wave.issues.values()], rules),
    };
    this.previous_abyssPrivate = this.panelReport(wave, report, rules);
    this.notify();
    this.presentChanges_abyssPrivate(wave, report);
    return report;
  }
  /** Keep diagnostics for untouched tasks in the panel, outside the current run's notice. */
  private panelReport(
    wave: Wave,
    report: RuleRunReport,
    rules: readonly StoredRule[],
  ): RuleRunReport {
    const previous = this.retainedIssues;
    this.retainedIssues = wave.planIssues;
    if (previous.size === 0) return report;
    for (const [id, issues] of previous) {
      if (this.index_abyssPrivate.get(id) === undefined) continue;
      this.retainedIssues.set(id, issues);
      for (const issue of issues) wave.issues.add(issue);
    }
    return { ...report, issues: wave.revisions.refresh([...wave.issues.values()], rules) };
  }
  private presentChanges_abyssPrivate(wave: Wave, report: RuleRunReport): void {
    if (this.disposed_abyssPrivate || this.ports.applied === undefined) return;
    const notice = wave.notice.notice(
      wave.counts,
      this.ports.store.state.error ??
        report.issues.find((issue) => issue.ruleId === '')?.message ??
        report.issues[0]?.message,
    );
    if (notice !== undefined) this.ports.applied(notice);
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
    if (full) this.retainedIssues.clear();
    if (facts.length === 0) return;
    if (stamp !== this.clock_abyssPrivate) {
      this.requeue_abyssPrivate(facts);
      return;
    }
    this.day = this.ports.today();
    const entries = activeEntries(this.ports);
    const rules = entries
      .map((r) => r.definition)
      .filter((r) => this.canRead_abyssPrivate(r.id, wave));
    if (rules.length === 0) return;
    const input: RulePlanInput = {
      trackIssueSubjects: true,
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
    for (const [ruleId, message] of wave.failed)
      wave.issues.add(atRevision(wave, { ruleId, message }, entries));
    if (stamp !== this.clock_abyssPrivate) {
      this.requeue_abyssPrivate(facts);
      return;
    }
    if (this.retainedIssues.size > 0)
      for (const id of input.subjects) this.retainedIssues.delete(id);
    updatePlanIssues(wave, plan, entries, input.subjects);
    await this.apply(plan, facts, wave, signal);
  }
  private requeue_abyssPrivate(facts: readonly RuleFact[]): void {
    // Force reevaluation even when a plan was displaced by an accepted change in another component.
    for (const f of facts) this.retrySubjects_abyssPrivate.add(f.id);
  }
  private canRead_abyssPrivate(ruleId: string, wave: Wave): boolean {
    if (!this.globalReads_abyssPrivate.has(ruleId)) return true;
    const message = 'Waiting for a complete vault read.';
    if (this.ports.complete()) {
      wave.issues.remove({ ruleId, message });
      return true;
    }
    // A previously empty source may contain a new blocker ID.
    this.awaitingCoverage_abyssPrivate = true;
    wave.issues.add(atRevision(wave, { ruleId, message }, this.active_abyssPrivate));
    return false;
  }
  private readonly retrySubjects_abyssPrivate = new Set<string>();
  private group(
    intent: RuleIntent,
    original: ReadonlyMap<string, RuleFact>,
    initial: ReadonlyMap<string, number>,
    resolveIntent: WriteContext['resolveIntent'],
  ): WriteGroup | undefined {
    const bound = resolveIntent(intent);
    if (bound?.sourceId !== intent.sourceId || bound.targetId !== intent.targetId) return undefined;
    const evidence = this.index_abyssPrivate.connected([intent.sourceId]);
    const changed = evidence.some(
      (f) =>
        initial.get(f.filePath) !== this.versions_abyssPrivate.get(f.filePath) &&
        JSON.stringify(original.get(f.id)) !== JSON.stringify(f),
    );
    if (changed) this.requeue_abyssPrivate(evidence);
    return {
      changed,
      applied: false,
      evidence,
      committed: new Map(),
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
    const resolveIntent = wave.occurrences.bind(plan.intents, this.index_abyssPrivate);
    let previous: RuleIntent | undefined, group: WriteGroup | undefined;
    for (const [position, intent] of plan.intents.entries()) {
      signal.throwIfAborted();
      if (!sameMatch(previous, intent)) {
        previous = intent;
        group = this.group(intent, original, initial, resolveIntent);
      }
      if (group === undefined) {
        this.requeue_abyssPrivate(facts);
        return;
      }
      const candidate = reviewedIntent(intent, group, conditional.has(position), {
        reviewed: original,
        rejected,
      });
      if (candidate === undefined) continue;
      const ctx = {
        signal,
        epoch,
        stamp: this.clock_abyssPrivate,
        reviewed: original,
        rejected,
        resolveIntent,
      };
      const outcome = await this.applyWhenReady_abyssPrivate(candidate, group, wave, ctx);
      if (this.interrupted_abyssPrivate(outcome, group, wave, { ctx, plan, position, intent })) {
        this.requeue_abyssPrivate(facts);
        return;
      }
    }
  }
  private interrupted_abyssPrivate(
    result: WriteResult,
    group: WriteGroup,
    wave: Wave,
    action: { ctx: WriteContext; plan: RulePlan; position: number; intent: RuleIntent },
  ): boolean {
    const { ctx, plan, position, intent } = action;
    const replan = result === 'replan' || result === 'replanAfterWrite';
    if (!group.applied || result === 'confirmed') return replan;
    const first = result === 'replanAfterWrite' ? position + 1 : position;
    const end = replan ? plan.intents.length : position + 1;
    for (let at = first; at < end; at++) {
      const next = plan.intents[at];
      if (next === undefined || !sameMatch(next, intent)) break;
      wave.interrupted.push({
        issue: atRevision(
          wave,
          {
            ruleId: next.ruleId,
            nodeId: next.actionId,
            message:
              'The task or its dependencies changed after part of this rule ran. Review the remaining actions.',
          },
          this.ports.store.state.rules,
        ),
        pending: () =>
          ctx.epoch === this.epoch && this.missing_abyssPrivate(ctx.resolveIntent(next)),
      });
    }
    return replan;
  }
  private missing_abyssPrivate(intent: RuleIntent | undefined): boolean {
    if (intent === undefined) return true;
    const fact = this.index_abyssPrivate.get(intent.targetId);
    return fact === undefined || selectChanges(intent, fact, fieldChanges(intent)) !== undefined;
  }
  private async applyWhenReady_abyssPrivate(
    intent: RuleIntent,
    group: WriteGroup,
    wave: Wave,
    ctx: WriteContext,
  ): Promise<WriteResult> {
    for (;;) {
      const current = ctx.resolveIntent(intent);
      if (current === undefined) return 'replan';
      const result = await this.writeIntent_abyssPrivate(current, group, wave, ctx);
      if (result === 'unconfirmed') ctx.rejected.add(intent.targetId);
      if (result !== 'reading') return result;
      await this.waitForReads_abyssPrivate(group.committed.keys(), ctx.signal);
      ctx.signal.throwIfAborted();
    }
  }
  private pendingRead_abyssPrivate(paths: Iterable<string>): boolean {
    for (const path of paths)
      if (this.reading_abyssPrivate.has(path) && !this.ports.settled(path)) return true;
    return false;
  }
  private async waitForReads_abyssPrivate(
    paths: Iterable<string>,
    signal: AbortSignal,
  ): Promise<void> {
    const sources = [...paths];
    if (!this.pendingRead_abyssPrivate(sources) || signal.aborted) return;
    await new Promise<void>((done) => {
      const wake = (): void => {
        if (!signal.aborted && this.pendingRead_abyssPrivate(sources)) return;
        this.vaultListeners_abyssPrivate.delete(wake);
        signal.removeEventListener('abort', wake);
        done();
      };
      this.vaultListeners_abyssPrivate.add(wake);
      signal.addEventListener('abort', wake, { once: true });
    });
  }
  private retains_abyssPrivate(group: WriteGroup, path: string): boolean {
    if (!group.expected.has(path)) return this.localRules_abyssPrivate && group.committed.size > 0;
    if (group.committed.get(path)?.() !== true) return false;
    if (!this.readsLinks_abyssPrivate || this.dirty_abyssPrivate.get(path) !== true) return true;
    return this.index_abyssPrivate.inFile(path).every((f) => linksRetained(f, this.ports.resolve));
  }
  private changedOutside_abyssPrivate(
    stamp: number,
    group: WriteGroup,
    path?: string,
    other?: string,
  ): boolean {
    if (stamp === this.clock_abyssPrivate) return false;
    for (const [name, time] of this.versions_abyssPrivate)
      if (
        time > stamp &&
        name !== path &&
        name !== other &&
        !this.retains_abyssPrivate(group, name)
      )
        return true;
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
    if (this.changedOutside_abyssPrivate(context.stamp, group, destination)) return false;
    return [...group.expected].every(
      ([path, version]) =>
        this.ports.settled(path) &&
        ((this.versions_abyssPrivate.get(path) ?? 0) === version ||
          this.retains_abyssPrivate(group, path)),
    );
  }
  private archiveJournal_abyssPrivate(
    entry: StoredRule,
    target: RuleFact,
    witness: ArchiveWitness | undefined,
  ): WriteJournal {
    let token: string | undefined;
    const journal: WriteJournal = {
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
  ): Promise<WriteResult> {
    const entry = this.ports.store.state.rules.find(
      (r) => r.definition.id === intent.ruleId && r.enabled && r.pendingArchive === undefined,
    );
    const target = this.index_abyssPrivate.get(intent.targetId);
    if (entry === undefined || target === undefined) return 'unconfirmed';
    const ref = this.index_abyssPrivate.ref(target);
    if (ref === undefined) return 'unconfirmed';
    if (!this.current_abyssPrivate(ctx, group))
      return this.pendingRead_abyssPrivate(group.committed.keys()) ? 'reading' : 'unconfirmed';
    let witness: ArchiveWitness | undefined;
    if (intent.field === 'archive') {
      witness = await this.archiveWitness_abyssPrivate(intent, entry, ref, wave);
      if (witness === undefined) return 'unconfirmed';
    }
    const occurrence = wave.occurrences.token(ref);
    if (!canAttempt(wave, intent, occurrence, entry)) return 'unconfirmed';
    const journal = this.archiveJournal_abyssPrivate(entry, target, witness);
    return await this.checkedWrite_abyssPrivate(intent, journal, wave, {
      ...ctx,
      entry,
      notice: this.noticeContext_abyssPrivate(wave, intent, target, {
        name: entry.definition.name,
        occurrence,
      }),
      ref,
      target,
      group,
      occurrence,
    });
  }
  private async checkedWrite_abyssPrivate(
    intent: RuleIntent,
    journal: WriteJournal,
    wave: Wave,
    observation: WriteObservation,
  ): Promise<WriteResult> {
    const { target, group, ref } = observation;
    const hold = { reading: false };
    const guard = (): boolean => {
      const valid =
        this.canRead_abyssPrivate(intent.ruleId, wave) &&
        this.current_abyssPrivate(observation, group, journal.destination) &&
        target.filePath !== journal.destination;
      if (!valid && this.pendingRead_abyssPrivate(group.committed.keys())) hold.reading = true;
      return valid;
    };
    const comment =
      intent.field === 'comment'
        ? this.index_abyssPrivate.commentAt(target, intent.commentId)
        : undefined;
    const stamp = this.clock_abyssPrivate;
    const outcome = await this.ports.write(intent, ref, comment, guard, journal).finally(() => {
      journal.close();
    });
    if (outcome.state === 'stale' && hold.reading) return 'reading';
    if (outcome.state === 'retryable' && this.retryNativeRead_abyssPrivate(stamp, observation))
      return 'reading';
    const replan = await this.accept(outcome, intent, wave, observation);
    if (
      replan ||
      this.changedOutside_abyssPrivate(
        observation.stamp,
        group,
        target.filePath,
        journal.destination,
      )
    )
      return confirmation(outcome) === 'confirmed' ? 'replanAfterWrite' : 'replan';
    return confirmation(outcome);
  }
  private retryNativeRead_abyssPrivate(stamp: number, observation: WriteObservation): boolean {
    const { group } = observation;
    if (group.committed.size === 0 || stamp === this.clock_abyssPrivate) return false;
    return (
      this.pendingRead_abyssPrivate(group.committed.keys()) ||
      (this.ports.complete() && this.current_abyssPrivate(observation, group))
    );
  }
  private async archiveWitness_abyssPrivate(
    intent: RuleIntent,
    entry: StoredRule,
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
      wave.issues.add(actionIssue(wave, intent, entry, held));
      return undefined;
    }
    return witness;
  }
  private async accept(
    outcome: RuleWriteOutcome,
    intent: RuleIntent,
    wave: Wave,
    observation: WriteObservation,
  ): Promise<boolean> {
    const { target, group, stamp, signal } = observation;
    trackWriteIssue(wave, intent, observation, outcome);
    if (outcome.state === 'changed') {
      group.applied = true;
      tally(wave, intent, observation);
      if (this.reading_abyssPrivate.has(target.filePath))
        await this.waitForReads_abyssPrivate([target.filePath], signal);
      if (signal.aborted) return true;
      const linksChanged = this.linksChanged_abyssPrivate(observation);
      this.requeue_abyssPrivate(
        this.index_abyssPrivate.replace(target.filePath, this.ports.roots(target.filePath)),
      );
      group.expected.set(target.filePath, this.versions_abyssPrivate.get(target.filePath) ?? 0);
      return linksChanged || this.continueWrite(outcome, intent, wave, observation);
    }
    if (
      (outcome.state === 'stale' || outcome.state === 'retryable') &&
      this.clock_abyssPrivate !== stamp
    )
      this.requeue_abyssPrivate(group.evidence);
    return false;
  }
  private noticeContext_abyssPrivate(
    wave: Wave,
    intent: RuleIntent,
    target: RuleFact,
    focus: { name: string; occurrence: string },
  ): RuleNoticeContext | undefined {
    if (this.ports.applied === undefined || !wave.notice.needsContext(focus.occurrence)) return;
    const info = { title: target.title, rule: focus.name };
    if (!wave.notice.tracksGroup) return info;
    const parent =
      target.parentId === undefined ? undefined : this.index_abyssPrivate.get(target.parentId);
    const group = this.noticeGroup_abyssPrivate(target, parent, intent);
    const token =
      group.id === target.id ? focus.occurrence : this.noticeGroupToken_abyssPrivate(wave, group);
    return {
      ...info,
      ...(parent !== undefined && { parent: parent.title }),
      ...(token !== undefined && {
        group: {
          occurrence: token,
          title: group.id === target.id && intent.field === 'title' ? intent.after : group.title,
        },
      }),
    };
  }
  private noticeGroupToken_abyssPrivate(wave: Wave, group: RuleFact): string | undefined {
    const ref = this.index_abyssPrivate.ref(group);
    return ref === undefined ? undefined : wave.occurrences.token(ref);
  }
  private noticeGroup_abyssPrivate(
    target: RuleFact,
    parent: RuleFact | undefined,
    intent: RuleIntent,
  ): RuleFact {
    let ancestor = target.id === intent.sourceId ? undefined : parent;
    while (ancestor?.parentId !== undefined && ancestor.id !== intent.sourceId)
      ancestor = this.index_abyssPrivate.get(ancestor.parentId);
    return ancestor?.id === intent.sourceId ? ancestor : (parent ?? target);
  }
  private linksChanged_abyssPrivate(observation: WriteObservation): boolean {
    return (
      this.readsLinks_abyssPrivate &&
      observation.group.evidence.some(
        (f) =>
          this.dirty_abyssPrivate.get(f.filePath) === true &&
          !linksRetained(observation.reviewed.get(f.id) ?? f, this.ports.resolve),
      )
    );
  }
  private continueWrite(
    outcome: RuleWriteOutcome,
    intent: RuleIntent,
    wave: Wave,
    observation: WriteObservation,
  ): boolean {
    const { target } = observation;
    // The next action needs both the native candidate and the same physical occurrence.
    const retains = (): boolean =>
      outcome.retainsSource?.() === true &&
      wave.occurrences.retains(this.index_abyssPrivate.ref(target), observation.occurrence);
    observation.group.committed.delete(target.filePath);
    if (!retains()) return true;
    const observed = this.index_abyssPrivate.get(target.id);
    if (observed === undefined) return true;
    if (matchesProjection(target, observed, intent, this.ports.resolve))
      observation.reviewed.set(target.id, observed);
    // Completing a task can also stamp today's date. A later rule must review that native change.
    else if (intent.field !== 'status' || observed.status !== intent.after) return true;
    observation.group.committed.set(target.filePath, retains);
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
    this.retainedIssues.clear();
    this.index_abyssPrivate.clear();
    this.dirty_abyssPrivate.clear();
    this.versions_abyssPrivate.clear();
    this.reading_abyssPrivate.clear();
    this.retrySubjects_abyssPrivate.clear();
  }
}
