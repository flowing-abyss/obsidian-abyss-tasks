import { readTaskLinePrefix } from '../domain/taskLineSourceModel';
import {
  freezeOccurrenceWitnesses,
  validOccurrenceWitnesses,
  type TaskOccurrenceAddress,
  type TaskOccurrenceWitness,
} from '../domain/taskOccurrence';
import type {
  ProvenRootRevisionOverride,
  RootRevisionOverride,
} from '../domain/taskReconciliation';
import { sameTaskNodeRef, type TaskRef, type TaskSnapshot } from '../domain/types';
import { TaskBlockEditor } from './markdown/TaskBlockEditor';

export type { RootRevisionOverride } from '../domain/taskReconciliation';

export interface TaskRefEvidence {
  readonly source: string;
  readonly session: string;
  readonly generation: string;
}

export interface TaskRefTransition {
  /** Native single-root edits retain these untouched accepted roots by physical position. */
  readonly retainedRoots?: readonly RootRevisionOverride[];
  readonly occurrences?: readonly TaskOccurrenceWitness[];
  readonly operation?: object;
  readonly filePath: string;
  readonly candidateFingerprint: string;
  readonly candidateLength: number;
  readonly expectedRevision: string;
  readonly roots: readonly RootRevisionOverride[];
}

export interface TaskRefAuthorityObservation {
  readonly revokedRevisions?: readonly string[];
  readonly occurrences?: readonly TaskOccurrenceWitness[];
  readonly operation?: object;
  readonly roots: readonly RootRevisionOverride[];
  readonly transitions: readonly ProvenRootRevisionOverride[];
  readonly restored?: true;
}

export interface TaskRefBatchTransition {
  readonly occurrences?: readonly TaskOccurrenceWitness[];
  readonly operation?: object;
  readonly filePath: string;
  readonly candidateFingerprint: string;
  readonly candidateLength: number;
  readonly roots: readonly ProvenRootRevisionOverride[];
}

export interface ExactSourceMutation {
  readonly occurrences?: readonly TaskOccurrenceWitness[];
  readonly filePath: string;
  readonly before: string;
  readonly after: string;
  readonly predecessors: readonly RootRevisionOverride[];
  readonly roots: readonly ProvenRootRevisionOverride[];
}

export interface StructuralSourceMutation extends Omit<ExactSourceMutation, 'roots'> {
  readonly occurrences?: readonly TaskOccurrenceWitness[];
  readonly operation?: object;
  readonly roots: readonly RootRevisionOverride[];
  readonly transitions: readonly ProvenRootRevisionOverride[];
}

export interface OwnedSourceMutation {
  forward(path: string, current: string): string | undefined;
  ownsForwardedSource(path: string, content: string): boolean;
  restore(path: string, current: string): string | undefined;
  complete(contents: ReadonlyMap<string, string>): boolean;
  completeRestoration(contents: ReadonlyMap<string, string>): boolean;
  rejectSource(path: string, authoritativeContent?: string): void;
  release(): void;
}

export type TaskRefStageResult =
  { readonly type: 'staged'; readonly token: object } | { readonly type: 'conflict' };

export interface TaskSnapshotState {
  /** Confirm a known copy before deleting its source, including in an excluded archive note. */
  retainsCommittedSource?(path: string, file: object, content: string): boolean;
  /** Capture a generation-guarded source invalidation for unreadable rejected staged writes. */
  captureRejectedSourceInvalidation?(
    filePath: string,
    file: object,
    expectedContent?: string,
  ): () => void;
  /** Defers only evidence publication across a transfer and its recovery awaits. */
  holdStatisticsPublication?(): () => void;
  currentRoots?(filePath: string): readonly RootRevisionOverride[];
  /** Install an owned candidate only while the native readback and accepted acquisition agree. */
  reconcileCommittedSource?(
    path: string,
    file: object,
    content: string,
    install?: () => void,
  ): Promise<boolean>;
  /** For duplicate sources, supplied transaction occurrence lines must match the indexed population. */
  currentRoot(
    filePath: string,
    line: number,
    source: string,
    sourceLines?: readonly number[],
  ): TaskRef | undefined;
  authoritySuccessor?(consumed: TaskRef): TaskRef | undefined;
  discardAuthoritySuccessor?(consumed: TaskRef): void;
  previewContent(filePath: string, content: string): readonly TaskSnapshot[];
  installCommittedContent(filePath: string, content: string): readonly TaskSnapshot[];
  /** Prepare and prove every file before publishing any of their snapshots. */
  installCommittedBatch?(
    contents: ReadonlyMap<string, string>,
    prove: (roots: readonly TaskSnapshot[]) => void,
  ): readonly TaskSnapshot[];
}

/** Failed duplicate-population proof must precede any unique-source relocation retry. */
export function hasUnconfirmedCurrentRoot(
  state: TaskSnapshotState | undefined,
  ref: TaskRef,
  evidence: TaskRefEvidence | undefined,
  confirmed: TaskRef | undefined,
): boolean {
  if (confirmed !== undefined || state === undefined || evidence === undefined) return false;
  const current = state.currentRoot(ref.filePath, ref.line, evidence.source);
  return (
    current !== undefined && sameTaskNodeRef({ type: 'task', ref: current }, { type: 'task', ref })
  );
}

const REVISION_PREFIX = 'task-ref:1:';

interface PendingTransition {
  readonly revokedRevisions?: readonly string[];
  readonly occurrences?: readonly TaskOccurrenceWitness[];
  readonly operation?: object;
  readonly token: object;
  readonly filePath: string;
  readonly candidateFingerprint: string;
  readonly candidateLength: number;
  readonly roots: readonly RootRevisionOverride[];
  readonly transitions: readonly ProvenRootRevisionOverride[];
  phase: 'staged' | 'committed';
  observed: boolean;
  readonly restored: boolean;
  exactSource?: {
    readonly before: string;
    readonly after: string;
    forwarded: boolean;
    invalid: boolean;
  };
  restoration?: {
    readonly content: string;
    readonly fingerprint: string;
    readonly length: number;
    readonly roots: readonly RootRevisionOverride[];
  };
}

interface OwnedSource {
  readonly source: Omit<ExactSourceMutation, 'roots'>;
  token: object;
}

function randomSession(): string {
  const values = new Uint32Array(2);
  window.crypto.getRandomValues(values);
  return [...values].map((value) => value.toString(36)).join('');
}

function fingerprint(source: string, reverse: boolean): number {
  let hash = 0x811c9dc5;
  for (let offset = 0; offset < source.length; offset++) {
    const index = reverse ? source.length - offset - 1 : offset;
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function taskRefContentFingerprint(source: string): string {
  return `${fingerprint(source, false).toString(36)}:${fingerprint(source, true).toString(36)}`;
}

function matches(transition: PendingTransition, content: string): boolean {
  return (
    transition.candidateLength === content.length &&
    transition.candidateFingerprint === taskRefContentFingerprint(content)
  );
}

function hasForwardOwnership(pending: PendingTransition | undefined): boolean {
  return (
    pending?.restored === false &&
    pending.revokedRevisions === undefined &&
    pending.exactSource?.invalid !== true
  );
}

function hasRestorationOwnership(pending: PendingTransition | undefined): boolean {
  return pending?.restored === true && pending.exactSource?.invalid === false;
}

function sourceLineage(
  before: string,
  after: string,
  forwarded: boolean,
): NonNullable<PendingTransition['exactSource']> {
  return { before, after, forwarded, invalid: false };
}

function occurrenceEvidence(
  value: Pick<TaskRefAuthorityObservation, 'occurrences' | 'operation' | 'revokedRevisions'>,
): Pick<TaskRefAuthorityObservation, 'occurrences' | 'operation' | 'revokedRevisions'> {
  return {
    ...(value.occurrences === undefined ? {} : { occurrences: value.occurrences }),
    ...(value.operation === undefined ? {} : { operation: value.operation }),
    ...(value.revokedRevisions === undefined ? {} : { revokedRevisions: value.revokedRevisions }),
  };
}

export class TaskRefAuthority {
  private generation = 0;
  private readonly transitions = new Map<string, PendingTransition>();
  private readonly tokens = new WeakMap<object, PendingTransition>();

  private collectingOccurrences = false;

  activateOccurrences(): void {
    this.collectingOccurrences = true;
  }

  collectsOccurrences(): boolean {
    return this.collectingOccurrences;
  }

  constructor(private readonly session = randomSession()) {}

  revision(source: string): string {
    return this.encode(source, '0');
  }

  mintRevision(source: string): string {
    this.generation += 1;
    return this.encode(source, this.generation.toString(36));
  }

  successor(consumedRevision: string, source: string): string | undefined {
    const consumed = this.evidence(consumedRevision);
    if (consumed == null) return undefined;
    const numericGeneration = Number.parseInt(consumed.generation, 36);
    if (Number.isSafeInteger(numericGeneration)) {
      this.generation = Math.max(this.generation, numericGeneration);
    }
    this.generation += 1;
    return this.encode(source, this.generation.toString(36));
  }

  evidence(revision: string): TaskRefEvidence | undefined {
    if (!revision.startsWith(REVISION_PREFIX)) return undefined;
    try {
      const parsed = JSON.parse(revision.slice(REVISION_PREFIX.length)) as unknown;
      if (
        !Array.isArray(parsed) ||
        parsed.length !== 3 ||
        parsed.some((value) => typeof value !== 'string')
      ) {
        return undefined;
      }
      const [session, generation, source] = parsed as [string, string, string];
      if (session !== this.session || !/^[0-9a-z]+$/u.test(generation)) return undefined;
      return { source, session, generation };
    } catch {
      return undefined;
    }
  }

  stage(transition: TaskRefTransition, currentRevision: string): TaskRefStageResult {
    if (
      currentRevision !== transition.expectedRevision ||
      this.evidence(transition.expectedRevision) == null
    ) {
      return { type: 'conflict' };
    }
    const retained = transition.retainedRoots ?? [];
    if (
      retained.some(
        (root) =>
          root.revision === transition.expectedRevision ||
          this.evidence(root.revision)?.source !== root.source,
      ) ||
      new Set(retained.map((root) => root.revision)).size !== retained.length
    )
      return { type: 'conflict' };
    return this.stageTransition(
      {
        ...transition,
        roots: [
          ...transition.roots.map((root) => ({
            ...root,
            previousRevision: transition.expectedRevision,
          })),
          ...retained.map((root) => ({ ...root, previousRevision: root.revision })),
        ],
      },
      [transition.expectedRevision, ...retained.map((root) => root.revision)],
    );
  }

  stageBatch(
    transition: TaskRefBatchTransition,
    currentRevisions: readonly string[],
  ): TaskRefStageResult {
    if (
      transition.roots.length === 0 ||
      transition.roots.length !== currentRevisions.length ||
      transition.roots.some(
        (root, index) =>
          root.previousRevision !== currentRevisions[index] ||
          this.evidence(root.previousRevision) == null,
      )
    )
      return { type: 'conflict' };
    return this.stageTransition(transition);
  }

  reserveStructuralMutation(
    sources: readonly StructuralSourceMutation[],
    currentPopulation: (path: string) => readonly RootRevisionOverride[],
  ): OwnedSourceMutation | undefined {
    if (
      sources.length === 0 ||
      new Set(sources.map(({ filePath }) => filePath)).size !== sources.length ||
      sources.some(
        (source) => !this.validStructuralSource(source, currentPopulation(source.filePath)),
      )
    )
      return undefined;
    return this.reserveSources(sources, (source) =>
      this.stageContent(
        {
          filePath: source.filePath,
          candidateFingerprint: taskRefContentFingerprint(source.after),
          candidateLength: source.after.length,
          roots: source.roots,
          ...(source.occurrences === undefined ? {} : { occurrences: source.occurrences }),
          ...(source.operation === undefined ? {} : { operation: source.operation }),
        },
        source.transitions,
        false,
        source.predecessors.map(({ revision }) => revision),
      ),
    );
  }

  private validStructuralSource(
    source: StructuralSourceMutation,
    current: readonly RootRevisionOverride[],
  ): boolean {
    const same = (a: RootRevisionOverride, b: RootRevisionOverride | undefined): boolean =>
      a.line === b?.line && a.source === b.source && a.revision === b.revision;
    if (
      current.length !== source.predecessors.length ||
      !current.every((root, index) => same(root, source.predecessors[index]))
    )
      return false;
    if (
      !this.exactPopulation(source.before, source.predecessors) ||
      !this.exactPopulation(source.after, source.roots) ||
      !this.newStructuralRootsAreFresh(source) ||
      !this.validOccurrences(
        source.filePath,
        source.occurrences ?? [],
        source.predecessors,
        source.roots,
      )
    )
      return false;
    return (
      new Set(source.transitions.map(({ previousRevision }) => previousRevision)).size ===
        source.transitions.length &&
      new Set(source.transitions.map(({ revision }) => revision)).size ===
        source.transitions.length &&
      source.transitions.every(
        (root) =>
          source.predecessors.some(({ revision }) => revision === root.previousRevision) &&
          source.roots.some((candidate) => same(root, candidate)),
      )
    );
  }

  private newStructuralRootsAreFresh(source: StructuralSourceMutation): boolean {
    return source.roots.every(
      (root) =>
        source.transitions.some(({ revision }) => revision === root.revision) ||
        (this.evidence(root.revision)?.generation !== '0' &&
          !source.predecessors.some(({ revision }) => revision === root.revision)),
    );
  }

  private exactPopulation(content: string, roots: readonly RootRevisionOverride[]): boolean {
    const blocks = new TaskBlockEditor().rootBlocks(content);
    return (
      blocks.length === roots.length &&
      new Set(roots.map(({ revision }) => revision)).size === roots.length &&
      roots.every(
        (root, index) =>
          root.line === blocks[index]?.line &&
          root.source === blocks[index].source &&
          this.evidence(root.revision)?.source === root.source,
      )
    );
  }

  /** All-or-none reservation; only this owner can publish its exact candidates or originals. */
  reserveMutation(sources: readonly ExactSourceMutation[]): OwnedSourceMutation | undefined {
    return this.reserveSources(sources, (source) =>
      this.stageBatch(
        {
          filePath: source.filePath,
          candidateFingerprint: taskRefContentFingerprint(source.after),
          candidateLength: source.after.length,
          roots: source.roots,
          ...(source.occurrences === undefined ? {} : { occurrences: source.occurrences }),
        },
        source.roots.map(({ previousRevision }) => previousRevision),
      ),
    );
  }

  private reserveSources<T extends Omit<ExactSourceMutation, 'roots'>>(
    sources: readonly T[],
    stage: (source: T) => TaskRefStageResult,
  ): OwnedSourceMutation | undefined {
    const owned = new Map<string, OwnedSource>();
    const release = (): void => {
      for (const { token } of owned.values()) this.abort(token);
      owned.clear();
    };
    try {
      if (!this.stageMutationSources(sources, owned, stage)) {
        release();
        return undefined;
      }
    } catch (error) {
      release();
      throw error;
    }
    const forwardOwned = (): boolean =>
      owned.size > 0 &&
      [...owned.values()].every(({ token }) => hasForwardOwnership(this.activeStaged(token)));
    return {
      ownsForwardedSource: (path, content) =>
        forwardOwned() && this.ownsForwardedMutation(owned.get(path), content),
      forward: (path, current) => {
        const entry = owned.get(path);
        if (
          !forwardOwned() ||
          !this.confirmMutationSource(entry, current, false) ||
          entry === undefined
        )
          return undefined;
        const evidence = this.activeStaged(entry.token)?.exactSource;
        if (evidence === undefined) return undefined;
        evidence.forwarded = true;
        return entry.source.after;
      },
      restore: (path, current) => this.restoreMutationSource(owned.get(path), current),
      complete: (contents) => {
        if (
          !forwardOwned() ||
          [...owned.values()].some(({ source }) => contents.get(source.filePath) !== source.after)
        )
          return false;
        for (const { source, token } of owned.values()) {
          this.commit(token);
          this.acknowledge(source.filePath, source.after);
        }
        owned.clear();
        return true;
      },
      completeRestoration: (contents) => {
        if (
          owned.size === 0 ||
          [...owned.values()].some(
            ({ token, source }) =>
              !hasRestorationOwnership(this.activeStaged(token)) ||
              contents.get(source.filePath) !== source.before,
          )
        )
          return false;
        release();
        return true;
      },
      rejectSource: (path, authoritativeContent) => {
        const entry = owned.get(path);
        if (entry === undefined) return;
        if (authoritativeContent === undefined) {
          this.abort(entry.token);
          return;
        }
        const rejected = this.stageRestoration(entry.token, authoritativeContent);
        if (rejected.type === 'staged') entry.token = rejected.token;
      },
      release,
    };
  }

  private ownsForwardedMutation(entry: OwnedSource | undefined, content: string): boolean {
    const pending = entry === undefined ? undefined : this.activeStaged(entry.token);
    return pending?.exactSource?.forwarded === true && pending.exactSource.after === content;
  }

  private stageMutationSources<T extends Omit<ExactSourceMutation, 'roots'>>(
    sources: readonly T[],
    owned: Map<string, OwnedSource>,
    stage: (source: T) => TaskRefStageResult,
  ): boolean {
    for (const source of sources) {
      const staged = stage(source);
      if (staged.type !== 'staged') return false;
      owned.set(source.filePath, { source: { ...source }, token: staged.token });
      if (!this.retainPredecessors(staged.token, source.before, source.predecessors)) return false;
      const pending = this.activeStaged(staged.token);
      if (pending === undefined) return false;
      pending.exactSource = sourceLineage(source.before, source.after, false);
    }
    return true;
  }

  private restoreMutationSource(
    entry: OwnedSource | undefined,
    current: string,
  ): string | undefined {
    if (
      entry === undefined ||
      !this.confirmMutationSource(entry, current, true) ||
      this.activeStaged(entry.token)?.exactSource?.invalid === true
    )
      return undefined;
    const restored = this.stageRestoration(entry.token, entry.source.before);
    if (restored.type !== 'staged') return undefined;
    entry.token = restored.token;
    const pending = this.activeStaged(entry.token);
    if (pending === undefined) return undefined;
    pending.exactSource = sourceLineage(entry.source.before, entry.source.before, true);
    return entry.source.before;
  }

  private confirmMutationSource(
    entry: OwnedSource | undefined,
    current: string,
    allowAfter: boolean,
  ): boolean {
    if (entry === undefined) return false;
    if (current === entry.source.before || (allowAfter && current === entry.source.after))
      return true;
    this.abort(entry.token);
    return false;
  }

  /** Attach the repository's live, population-proven predecessors before publishing a candidate. */
  retainPredecessors(
    token: object,
    content: string,
    roots: readonly RootRevisionOverride[],
  ): boolean {
    const pending = this.activeStaged(token);
    if (
      pending === undefined ||
      pending.observed ||
      pending.restored ||
      pending.restoration !== undefined
    )
      return false;
    const blocks = new TaskBlockEditor().rootBlocks(content);
    if (
      blocks.length !== roots.length ||
      roots.some(
        (root, index) =>
          root.line !== blocks[index]?.line ||
          root.source !== blocks[index].source ||
          this.evidence(root.revision)?.source !== root.source,
      ) ||
      new Set(roots.map(({ revision }) => revision)).size !== roots.length
    )
      return false;
    if (
      pending.transitions.some(
        ({ previousRevision }) => !roots.some(({ revision }) => revision === previousRevision),
      )
    )
      return false;
    pending.restoration = Object.freeze({
      content,
      fingerprint: taskRefContentFingerprint(content),
      length: content.length,
      roots: Object.freeze(roots.map((root) => Object.freeze(structuredClone(root)))),
    });
    return true;
  }

  /** Consumes only the original live transaction; restoration grants no successor evidence. */
  stageRestoration(token: object, content: string): TaskRefStageResult {
    const pending = this.activeStaged(token);
    if (pending === undefined) return { type: 'conflict' };
    const restoration = pending.restoration;
    this.abort(token);
    if (
      restoration?.content !== content ||
      restoration.length !== content.length ||
      restoration.fingerprint !== taskRefContentFingerprint(content)
    )
      return this.stageRejectedRetained(pending, content);
    return this.stageContent(
      {
        filePath: pending.filePath,
        candidateFingerprint: restoration.fingerprint,
        candidateLength: restoration.length,
        roots: restoration.roots,
        ...(pending.occurrences === undefined ? {} : { occurrences: [] }),
        ...(pending.operation === undefined ? {} : { operation: pending.operation }),
      },
      [],
      true,
    );
  }

  /** Revoke retained siblings and newly inserted roots after exact rejected-candidate readback. */
  private stageRejectedRetained(pending: PendingTransition, content: string): TaskRefStageResult {
    const retained = pending.roots.filter((root) => {
      const transition = pending.transitions.find((t) => t.revision === root.revision);
      return transition === undefined || transition.previousRevision === root.revision;
    });
    if (
      retained.length === 0 ||
      !matches(pending, content) ||
      (pending.exactSource !== undefined && pending.exactSource.after !== content)
    )
      return { type: 'conflict' };
    return this.stageContent(
      {
        filePath: pending.filePath,
        candidateFingerprint: pending.candidateFingerprint,
        candidateLength: pending.candidateLength,
        roots: retained.map((root) => ({
          line: root.line,
          source: root.source,
          revision: this.mintRevision(root.source),
        })),
        revokedRevisions: retained.map((root) => root.revision),
        occurrences: [],
      },
      [],
    );
  }

  hasRetainedRoots(token: object): boolean {
    return (
      this.activeStaged(token)?.transitions.some(
        (root) => root.previousRevision === root.revision,
      ) === true
    );
  }

  private activeStaged(token: object): PendingTransition | undefined {
    const pending = this.tokens.get(token);
    return pending?.phase === 'staged' && this.transitions.get(pending.filePath) === pending
      ? pending
      : undefined;
  }

  private stageTransition(
    transition: TaskRefBatchTransition,
    predecessors = transition.roots.map(({ previousRevision }) => previousRevision),
  ): TaskRefStageResult {
    return this.stageContent(transition, transition.roots, false, predecessors);
  }

  private stageContent(
    transition: Omit<TaskRefBatchTransition, 'roots'> & {
      readonly roots: readonly RootRevisionOverride[];
      readonly revokedRevisions?: readonly string[];
    },
    transitions: readonly ProvenRootRevisionOverride[],
    restored = false,
    predecessors: readonly string[] = [],
  ): TaskRefStageResult {
    if (
      !this.validOccurrences(
        transition.filePath,
        transition.occurrences ?? [],
        predecessors.map((revision) => ({ revision })),
        transition.roots,
      )
    )
      return { type: 'conflict' };
    if (this.transitions.has(transition.filePath)) return { type: 'conflict' };
    const token = Object.freeze({});
    const pending: PendingTransition = {
      token,
      filePath: transition.filePath,
      candidateFingerprint: transition.candidateFingerprint,
      candidateLength: transition.candidateLength,
      roots: Object.freeze(
        transition.roots.map(({ line, source, revision }) =>
          Object.freeze({ line, source, revision }),
        ),
      ),
      transitions: Object.freeze(transitions.map((root) => Object.freeze(structuredClone(root)))),
      phase: 'staged',
      observed: false,
      restored,
      ...(transition.revokedRevisions === undefined
        ? {}
        : { revokedRevisions: Object.freeze([...transition.revokedRevisions]) }),
      ...(transition.occurrences === undefined
        ? {}
        : { occurrences: freezeOccurrenceWitnesses(transition.occurrences) }),
      ...(transition.operation === undefined ? {} : { operation: transition.operation }),
    };
    this.transitions.set(transition.filePath, pending);
    this.tokens.set(token, pending);
    return { type: 'staged', token };
  }

  private validOccurrences(
    path: string,
    witnesses: readonly TaskOccurrenceWitness[],
    before: ReadonlyArray<{ readonly revision: string; readonly line?: number }>,
    after: readonly RootRevisionOverride[],
  ): boolean {
    const endpoint = (
      address: TaskOccurrenceAddress,
      roots: ReadonlyArray<{ readonly revision: string; readonly line?: number }>,
    ): boolean => {
      if (address.filePath !== path) return false;
      const root = roots.find(
        (candidate) =>
          candidate.revision === address.rootRevision &&
          (candidate.line === undefined || candidate.line === address.rootLine),
      );
      if (root === undefined) return false;
      const source = this.evidence(root.revision)?.source;
      const line = source?.split(/\r?\n/u)[address.nodeOffset];
      return line !== undefined && readTaskLinePrefix(line) !== null;
    };
    return validOccurrenceWitnesses(
      witnesses,
      (address) => endpoint(address, before),
      (address) =>
        endpoint(address, after) &&
        after.some(
          (root) =>
            root.revision === address.rootRevision &&
            this.evidence(root.revision)?.source === root.source,
        ),
    );
  }

  /** Positive current write ownership, never inferred from an equal metadata echo. */
  ownsForwardedSource(filePath: string, content: string): boolean {
    const pending = this.transitions.get(filePath);
    const exact = pending?.exactSource;
    return hasForwardOwnership(pending) && exact?.forwarded === true && exact.after === content;
  }

  /** Watchers defer owned transaction bytes; contrary observations still revoke ownership. */
  deferObservation(filePath: string, content: string): boolean {
    const exact = this.transitions.get(filePath)?.exactSource;
    if (exact !== undefined && !exact.forwarded && content !== exact.before) exact.invalid = true;
    this.observeTransition(filePath, content);
    return exact?.invalid === false;
  }

  observeTransition(filePath: string, content: string): TaskRefAuthorityObservation | undefined {
    const transition = this.transitions.get(filePath);
    const exact = transition?.exactSource;
    if (
      exact !== undefined &&
      (exact.invalid || (content !== exact.after && (exact.forwarded || content !== exact.before)))
    ) {
      exact.invalid = true;
      return undefined;
    }
    if (transition == null || !matches(transition, content)) return undefined;
    transition.observed = true;
    return {
      roots: transition.roots,
      transitions: structuredClone(transition.transitions),
      ...occurrenceEvidence(transition),
      ...(transition.restored && { restored: true }),
    };
  }

  commit(token: object): void {
    const transition = this.activeStaged(token);
    if (
      transition === undefined ||
      transition.restored ||
      transition.revokedRevisions !== undefined
    )
      return;
    transition.phase = 'committed';
    delete transition.restoration;
  }

  abort(token: object): void {
    const transition = this.activeStaged(token);
    if (transition === undefined) return;
    this.transitions.delete(transition.filePath);
    this.tokens.delete(token);
  }

  acknowledge(filePath: string, content: string): void {
    const transition = this.transitions.get(filePath);
    if (transition?.phase === 'committed' && matches(transition, content)) {
      this.transitions.delete(filePath);
      this.tokens.delete(transition.token);
    }
  }

  discard(filePath: string): void {
    const transition = this.transitions.get(filePath);
    if (transition !== undefined) this.tokens.delete(transition.token);
    this.transitions.delete(filePath);
  }

  clear(): void {
    for (const transition of this.transitions.values()) this.tokens.delete(transition.token);
    this.transitions.clear();
  }

  private encode(source: string, generation: string): string {
    return `${REVISION_PREFIX}${JSON.stringify([this.session, generation, source])}`;
  }
}
