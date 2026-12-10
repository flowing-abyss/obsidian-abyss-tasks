import { TFile, type App, type CachedMetadata, type EventRef, type TAbstractFile } from 'obsidian';
import { exactSourceMetadata } from '../../markdown/exactSourceMetadata';
import { sameNoteFileStamp, type NoteFileStamp } from '../../markdown/noteFileStamp';
import { NoteSourceChangedError, readVaultText } from '../../markdown/readVaultText';
import { sameTag } from '../../markdown/tagSyntax';
import type { AcceptedNoteSource } from '../../notes/NoteSourceApi';
import type {
  CalendarProjectionSources,
  CalendarTaskSource,
  TaskDependencyQueryApi,
  TaskIndexEvent,
  TaskQuery,
  TaskQueryApi,
  TaskSearchEligibilityBatch,
  TaskSearchEligibilityRequest,
  TimeTrackingQueryApi,
} from '../application/TaskApplicationApi';
import type {
  ProjectSourceReadApi,
  TaskAcceptedSourceEvidence,
  TaskIntegrationReadApi,
  TaskReadObservation,
  TaskReadScope,
} from '../application/TaskIntegrationReadApi';
import { searchHydrationLimits, type TaskReadProjectionApi } from '../application/TaskSearchApi';
import type {
  TaskSearchDocument,
  TaskSearchFileVersion,
  TaskSearchSource,
  TaskSearchSourceEvent,
  TaskSearchSourceNode,
  TaskSearchSourceState,
} from '../application/TaskSearchSource';
import type {
  TaskStatisticsSnapshot,
  TaskStatisticsSource,
  TaskStatisticsSourceIssue,
} from '../application/TaskStatisticsSource';
import type { TaskStatusReadBasisApi } from '../application/TaskStatusMutationApi';
import { cloneTaskSnapshot, taskSnapshotWithStatuses } from '../domain/cloneTaskSnapshot';
import type { TaskResolutionCandidate } from '../domain/commands';
import type { StatusCatalog } from '../domain/StatusCatalog';
import {
  assembleTaskDependencyGraphSteps,
  enumerateTaskNodes,
  type TaskDependencyEligibility,
  type TaskDependencyGraph,
  type TaskDependencyProjection,
  type TaskNodeSnapshot,
} from '../domain/taskDependencies';
import type { TaskOccurrenceAddress, TaskOccurrenceWitness } from '../domain/taskOccurrence';
import { reconcileOccurrenceWitnesses } from '../domain/taskOccurrence';
import {
  reconcileRootTransitions,
  taskReconciliationKey,
  type ProvenRootRevisionOverride,
  type ProvenRootTransition,
  type RootReconciliationBasis,
  type TaskResolution,
  type VisualEvidence,
} from '../domain/taskReconciliation';
import {
  nodeAtSearchAddress,
  observedTaskTags,
  rootTaskNodeSnapshot,
  taskNodeSourceLine,
  taskOrganizationRecord,
  taskTreeNodes,
} from '../domain/taskSearchProjection';
import {
  TaskSearchError,
  type TaskDependencySummary,
  type TaskOrganizationBatch,
  type TaskOrganizationRecord,
  type TaskOrganizationRequest,
  type TaskSearchAddress,
  type TaskSearchHit,
  type TaskSearchHydratedHit,
} from '../domain/taskSearchTypes';
import type { OffsetAt } from '../domain/timeEntry';
import type { TrackedEntry, TrackedTotal } from '../domain/timeTracking';
import {
  sameTaskNodeRef,
  type LocalDate,
  type SubtaskSnapshot,
  type TaskNodeRef,
  type TaskRef,
  type TaskSnapshot,
} from '../domain/types';
import { TaskBlockEditor, type TaskRootBlock } from './markdown/TaskBlockEditor';
import { parseMarkdownFrontmatter } from './markdown/taskBlockSyntax';
import { TaskLocator } from './markdown/TaskLocator';
import { TaskMarkdownCodec } from './markdown/TaskMarkdownCodec';
import {
  projectTaskSnapshot,
  projectTaskSnapshotSteps,
  type TaskSnapshotProjection,
} from './markdown/TaskSnapshotProjector';
import { fallbackListItems, hasTaskAncestor } from './markdown/taskSourceListItems';
import { taskSearchDocument } from './search/taskSearchDocuments';
import { calendarDatesForPlanning, calendarRangeForPlanning, TaskDateIndex } from './TaskDateIndex';
import { taskIntegrationProjection } from './taskIntegrationProjection';
import { TaskIntegrationReadState } from './TaskIntegrationReadState';
import { editedOccurrenceWitnesses } from './taskOccurrenceEdits';
import {
  type RootRevisionOverride,
  type TaskRefAuthority,
  type TaskRefAuthorityObservation,
  type TaskSnapshotState,
} from './TaskRefAuthority';
import { sameTaskSnapshots } from './taskSnapshotEquality';
import { inspectTaskSourceMetadata, type TaskSourceMetadata } from './taskSourceMetadata';
import {
  TaskStatisticsProjection,
  type StatisticsProjectionInput,
} from './TaskStatisticsProjection';
import { TaskStatusReadLeaseOwner } from './TaskStatusReadLease';
import { TimeEntryIndex } from './TimeEntryIndex';
export type { TaskSourceMetadata } from './taskSourceMetadata';

export interface TaskIndexOptions {
  readonly readYield?: (signal: AbortSignal) => Promise<void>;
  readonly statusCatalog: StatusCatalog;
  readonly refAuthority?: TaskRefAuthority;
  readonly excludeSource?: (source: TaskSourceMetadata) => boolean;
  /** Current policy proof independent of authored metadata; never inferred from excludeSource. */
  readonly excludePath?: (path: string) => boolean;
  readonly statisticsFileKind?: (
    path: string,
    tags: readonly string[],
    frontmatter: Readonly<Record<string, unknown>>,
  ) => 'live' | 'archive' | undefined;
  /**
   * Resolves a written time entry stamp that carries no offset of its own. Runtime uses the
   * device, so this is here for the tests that project a fixed zone across a daylight saving jump.
   */
  readonly timeZoneOffsetAt?: OffsetAt;
}

interface PreparedObservation {
  readonly structureVerified?: boolean;
  readonly projectVerified: boolean;
  readonly stamp: NoteFileStamp | undefined;
  readonly cache: CachedMetadata;
  readonly metadata: TaskSourceMetadata;
  readonly validFrontmatter: boolean;
}
interface CurrentRootLookup {
  readonly sources: ReadonlyMap<string, readonly TaskSnapshot[]>;
  readonly lines: ReadonlyMap<number, TaskSnapshot>;
}

/** Use the host random source already used by TaskRefAuthority, including mobile runtimes. */
function searchEpoch(): string {
  const values = new Uint32Array(4);
  window.crypto.getRandomValues(values);
  return [...values].map((value) => value.toString(36)).join('-');
}

function immutableSearchEvent(event: TaskSearchSourceEvent): TaskSearchSourceEvent {
  if (event.type === 'files')
    return Object.freeze({
      ...event,
      files: Object.freeze(event.files.map((file) => Object.freeze({ ...file }))),
    });
  if (event.type === 'state')
    return Object.freeze({ ...event, state: Object.freeze({ ...event.state }) });
  return Object.freeze({ ...event });
}

function freezeDetached<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeDetached(child);
    Object.freeze(value);
  }
  return value;
}

const deviceOffsetAt: OffsetAt = (epochMs) => -new Date(epochMs).getTimezoneOffset();

type Listener = (event: TaskIndexEvent) => void;

interface FileLifecycle {
  path: string | undefined;
  generation: number;
}

interface FileObservation {
  readonly stamp: NoteFileStamp;
  readonly file: TFile;
  readonly path: string;
  readonly generation: number;
  readonly attempt: object;
}

interface FileRenameObservation {
  readonly occurrenceRename?: PendingOccurrenceRename;
  readonly file: TFile;
  readonly oldPath: string;
  readonly newPath: string;
  readonly tasks: readonly TaskSnapshot[];
  readonly wasMarkdown: boolean;
  readonly isMarkdown: boolean;
}

interface InitialInstallQueue {
  readonly controller: AbortController;
  readonly reads: Set<Promise<boolean>>;
  tail: Promise<void>;
  sliceStart: number;
  /** Files accepted in the current slice. */
  count: number;
  failure?: { readonly cause: unknown };
}

interface WritableReconciliationTransition {
  readonly previous: TaskSnapshot;
  readonly current: TaskSnapshot;
  readonly evidence: ProvenRootTransition['evidence'];
  readonly basis: RootReconciliationBasis;
}

interface VisualReconciliationTransition {
  readonly stale: TaskRef;
  readonly current: TaskSnapshot;
  readonly evidence: VisualEvidence;
}

interface ReconciliationSourceBasis {
  readonly file: TFile;
  readonly content: string;
}

interface FileReconciliationTransition {
  readonly source?: ReconciliationSourceBasis;
  readonly fromGeneration: number;
  readonly toGeneration: number;
  readonly writable: ReadonlyMap<string, WritableReconciliationTransition>;
  readonly visual: ReadonlyMap<string, VisualReconciliationTransition>;
}

function cloneCandidate(task: TaskSnapshot): TaskResolutionCandidate {
  const root = cloneTaskSnapshot(task);
  return {
    root,
    target: { type: 'task', ref: { ...root.ref } },
  };
}

function stableTaskOrder(left: TaskSnapshot, right: TaskSnapshot): number {
  const pathOrder = left.source.filePath.localeCompare(right.source.filePath);
  return pathOrder !== 0 ? pathOrder : left.source.line - right.source.line;
}

function targetPath(target: TaskNodeRef): readonly number[] {
  const path: number[] = [];
  let current = target;
  while (current.type === 'subtask') {
    path.push(current.ref.relativeLine);
    current = current.ref.parent;
  }
  path.reverse();
  return path;
}

function stableCalendarSourceOrder(left: CalendarTaskSource, right: CalendarTaskSource): number {
  const rootOrder = stableTaskOrder(left.root, right.root);
  if (rootOrder !== 0) return rootOrder;
  const leftPath = targetPath(left.target);
  const rightPath = targetPath(right.target);
  const shared = Math.min(leftPath.length, rightPath.length);
  for (let index = 0; index < shared; index++) {
    const leftPart = leftPath[index];
    const rightPart = rightPath[index];
    if (leftPart === undefined || rightPart === undefined) continue;
    const order = leftPart - rightPart;
    if (order !== 0) return order;
  }
  return leftPath.length - rightPath.length;
}

function calendarSources(tasks: readonly TaskSnapshot[]): readonly CalendarTaskSource[] {
  const sources: CalendarTaskSource[] = [];
  const visit = (root: TaskSnapshot, subtasks: readonly SubtaskSnapshot[]): void => {
    for (const node of subtasks) {
      const target: TaskNodeRef = { type: 'subtask', ref: node.ref };
      sources.push({ root, target, node });
      visit(root, node.subtasks);
    }
  };
  for (const root of tasks) {
    sources.push({ root, target: { type: 'task', ref: root.ref }, node: root });
    visit(root, root.subtasks);
  }
  return sources;
}

interface ClonedCalendarRoot {
  readonly root: TaskSnapshot;
  readonly nodes: ReadonlyMap<TaskSnapshot | SubtaskSnapshot, TaskSnapshot | SubtaskSnapshot>;
}

function cloneCalendarRoot(original: TaskSnapshot): ClonedCalendarRoot {
  const root = cloneTaskSnapshot(original);
  const nodes = new Map<TaskSnapshot | SubtaskSnapshot, TaskSnapshot | SubtaskSnapshot>([
    [original, root],
  ]);
  const pending: Array<{
    readonly originals: readonly SubtaskSnapshot[];
    readonly clones: readonly SubtaskSnapshot[];
  }> = [{ originals: original.subtasks, clones: root.subtasks }];
  while (pending.length > 0) {
    const pair = pending.pop();
    if (pair === undefined) break;
    if (pair.originals.length !== pair.clones.length) {
      throw new Error('calendar-source-clone-shape-mismatch');
    }
    for (let index = 0; index < pair.originals.length; index++) {
      const sourceNode = pair.originals[index];
      const clonedNode = pair.clones[index];
      if (sourceNode === undefined || clonedNode === undefined) {
        throw new Error('calendar-source-clone-shape-mismatch');
      }
      nodes.set(sourceNode, clonedNode);
      pending.push({ originals: sourceNode.subtasks, clones: clonedNode.subtasks });
    }
  }
  return { root, nodes };
}

function cloneCalendarTaskSource(
  source: CalendarTaskSource,
  roots: Map<TaskSnapshot, ClonedCalendarRoot>,
): CalendarTaskSource {
  let graph = roots.get(source.root);
  if (graph === undefined) {
    graph = cloneCalendarRoot(source.root);
    roots.set(source.root, graph);
  }
  const node = graph.nodes.get(source.node);
  if (node === undefined) throw new Error('calendar-source-node-missing');
  const target: TaskNodeRef =
    source.target.type === 'task'
      ? { type: 'task', ref: graph.root.ref }
      : { type: 'subtask', ref: (node as SubtaskSnapshot).ref };
  return { root: graph.root, target, node };
}

function immutableEvent(event: TaskIndexEvent): TaskIndexEvent {
  if (event.type === 'changed') {
    return Object.freeze({ type: 'changed', files: Object.freeze([...event.files]) });
  }
  return Object.freeze({ ...event });
}

/** Runs one subscriber; a throw is reported and does not stop delivery to the others. */
function deliverIsolated<T>(
  event: TaskIndexEvent['type'] | 'reconciled',
  listener: (value: T) => void,
  value: T,
): void {
  try {
    listener(value);
  } catch (error) {
    console.error('[abyss-tasks] task index listener failed', { event, error });
  }
}

function cacheWithContentFallback(
  data: string,
  cache: CachedMetadata | null | undefined,
): CachedMetadata {
  const fallbackItems = fallbackListItems(data);
  const cachedByLine = metadataItemsByLine(cache?.listItems ?? []);
  const listItems = fallbackItems.map((item) => ({
    ...cachedByLine.get(item.position.start.line),
    ...item,
  }));
  return { ...(cache ?? {}), listItems };
}

function frontmatterFromContent(data: string): Record<string, unknown> | undefined {
  const frontmatter = parseMarkdownFrontmatter(data);
  return frontmatter.type === 'valid' ? frontmatter.value : undefined;
}

function extensionOf(path: string): string {
  const name = path.replace(/^.*\//u, '');
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1) : '';
}

type MetadataListItem = NonNullable<CachedMetadata['listItems']>[number];

interface ParseFileInput {
  readonly filePath: string;
  readonly content: string;
  readonly cache: CachedMetadata;
  readonly allocateSuccessor?: boolean;
  readonly captureAuthorityTransitions?: (observation: TaskRefAuthorityObservation) => void;
  readonly observedFile?: boolean;
  readonly noAuthority?: boolean;
}

interface ReconciledRevisionContext {
  readonly overrides: ReadonlyMap<number, RootRevisionOverride>;
  readonly priorByLine: ReadonlyMap<number, TaskSnapshot>;
  readonly priorBySource: ReadonlyMap<string, readonly TaskSnapshot[]>;
  readonly currentSourceCounts: ReadonlyMap<string, number>;
  readonly currentByLine: ReadonlyMap<number, { readonly source: string }>;
  readonly allocateSuccessor: boolean;
  readonly observedFile: boolean;
}

interface ReconciledRevisionInput extends ReconciledRevisionContext {
  readonly line: number;
  readonly source: string;
  readonly sourceCount: number;
}

interface FileParseContext {
  readonly filePath: string;
  readonly lines: readonly string[];
  readonly blockByLine: ReadonlyMap<number, { readonly source: string }>;
  readonly sourceCounts: ReadonlyMap<string, number>;
  readonly codec: TaskMarkdownCodec;
  readonly presentation: TaskSnapshot['presentation'];
  readonly itemByLine: ReadonlyMap<number, MetadataListItem>;
  readonly revision: ReconciledRevisionContext;
  readonly offsetAt: OffsetAt;
  readonly noAuthority: boolean;
}

interface OccurrenceRenameProof {
  readonly oldPath: string;
  readonly newPath: string;
  readonly file: TFile;
  readonly content: string;
}

interface PendingOccurrenceRename {
  readonly proof: OccurrenceRenameProof;
  readonly before: readonly TaskSnapshot[];
  settled: boolean;
}

interface OccurrenceInstallation {
  readonly rename?: OccurrenceRenameProof;
  readonly before?: readonly TaskSnapshot[];
  readonly defer?: boolean;
}

function sameAcceptedContent(
  source: AcceptedStatisticsSource | undefined,
  file: TFile,
  content: string,
): boolean {
  return source?.content === content && sameAcceptedFile(source, file, file.stat, true);
}

function sameAcceptedObservation(
  source: AcceptedStatisticsSource,
  file: TFile | undefined,
  prepared: PreparedObservation,
  scopeRevision: number,
): boolean {
  return (
    sameAcceptedFile(source, file, prepared.stamp, prepared.projectVerified) &&
    source.integrationScopeRevision === scopeRevision &&
    source.structureVerified === (prepared.structureVerified === true) &&
    source.cache === prepared.cache
  );
}

function sameAcceptedFile(
  source: AcceptedStatisticsSource,
  file: TFile | undefined,
  stamp: NoteFileStamp | undefined,
  projectVerified: boolean,
): boolean {
  return (
    source.projectVerified === projectVerified &&
    source.fileIdentity === file &&
    sameNoteFileStamp(source.stamp, stamp)
  );
}

interface AcceptedStatisticsSource {
  readonly structureVerified: boolean;
  projectVerified: boolean;
  readonly stamp: NoteFileStamp | undefined;
  readonly fileIdentity: TFile | undefined;
  readonly integrationScopeRevision: number;
  readonly content: string;
  readonly cache: CachedMetadata;
  readonly tasks: readonly TaskSnapshot[];
  readonly frontmatterSignature: string;
  readonly revision: number;
  readonly metadata: TaskSourceMetadata;
  readonly validFrontmatter: boolean;
}

function reusablePriorRevision(input: ReconciledRevisionInput): string | undefined {
  const hinted = input.priorByLine.get(input.line);
  const prior = input.priorBySource.get(input.source) ?? [];
  const duplicateRevision = unchangedDuplicateRevision(input, hinted, prior);
  if (duplicateRevision !== undefined) return duplicateRevision;
  const uniqueCurrentSource = input.sourceCount === 1;
  const uniquePriorSource = prior.length === 1;
  if (hinted?.source.originalBlock === input.source && uniqueCurrentSource && uniquePriorSource) {
    return hinted.ref.revision;
  }
  const priorTask = prior[0];
  return uniqueCurrentSource && uniquePriorSource ? priorTask?.ref.revision : undefined;
}

function unchangedDuplicateRevision(
  input: ReconciledRevisionInput,
  hinted: TaskSnapshot | undefined,
  prior: readonly TaskSnapshot[],
): string | undefined {
  if (hinted === undefined || input.sourceCount < 2) return undefined;
  return prior.length === input.sourceCount &&
    hinted.source.originalBlock === input.source &&
    prior.every((task) => input.currentByLine.get(task.ref.line)?.source === input.source)
    ? hinted.ref.revision
    : undefined;
}

function hintedSourceWasRelocated(input: ReconciledRevisionInput, hinted: TaskSnapshot): boolean {
  const source = hinted.source.originalBlock;
  const uniqueCurrentSource = (input.currentSourceCounts.get(source) ?? 0) === 1;
  const uniquePriorSource = (input.priorBySource.get(source)?.length ?? 0) === 1;
  return uniqueCurrentSource && uniquePriorSource;
}

function shouldAllocateSuccessor(
  input: ReconciledRevisionInput,
  hinted: TaskSnapshot | undefined,
): hinted is TaskSnapshot {
  return (
    hinted !== undefined && input.allocateSuccessor && !hintedSourceWasRelocated(input, hinted)
  );
}

function shouldMintAuthorityRevision(input: ReconciledRevisionInput): boolean {
  return (input.observedFile || input.sourceCount > 1) && input.allocateSuccessor;
}

function mismatchedDuplicatePopulation(
  sourceMatches: readonly TaskSnapshot[],
  sourceLines: readonly number[] | undefined,
): boolean {
  if (sourceLines === undefined || Math.max(sourceMatches.length, sourceLines.length) < 2)
    return false;
  return (
    sourceMatches.length !== sourceLines.length ||
    sourceMatches.some((task, index) => task.ref.line !== sourceLines[index])
  );
}

function countBlockSources(
  blocks: Iterable<{ readonly source: string }>,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const block of blocks) counts.set(block.source, (counts.get(block.source) ?? 0) + 1);
  return counts;
}

function priorTasksBySource(
  tasks: readonly TaskSnapshot[],
): ReadonlyMap<string, readonly TaskSnapshot[]> {
  const tasksBySource = new Map<string, TaskSnapshot[]>();
  for (const task of tasks) {
    const matches = tasksBySource.get(task.source.originalBlock) ?? [];
    matches.push(task);
    tasksBySource.set(task.source.originalBlock, matches);
  }
  return tasksBySource;
}

function frontmatterText(
  frontmatter: CachedMetadata['frontmatter'],
  key: string,
): string | undefined {
  if (frontmatter == null) return undefined;
  const value: unknown = (frontmatter as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : undefined;
}

function taskPresentation(
  frontmatter: CachedMetadata['frontmatter'],
): TaskSnapshot['presentation'] {
  const noteColor = frontmatterText(frontmatter, 'color');
  const noteTextColor = frontmatterText(frontmatter, 'textColor');
  const noteIcon = frontmatterText(frontmatter, 'icon');
  const presentation: {
    linkCount: number;
    noteColor?: string;
    noteTextColor?: string;
    noteIcon?: string;
  } = { linkCount: 0 };
  if (nonEmpty(noteColor)) presentation.noteColor = noteColor;
  if (nonEmpty(noteTextColor)) presentation.noteTextColor = noteTextColor;
  if (nonEmpty(noteIcon)) presentation.noteIcon = noteIcon;
  return presentation;
}

function metadataItemsByLine(
  items: readonly MetadataListItem[],
): ReadonlyMap<number, MetadataListItem> {
  return new Map(items.map((item) => [item.position.start.line, item] as const));
}

function relocateSubtask(task: SubtaskSnapshot, parent: TaskNodeRef): SubtaskSnapshot {
  const ref = { ...task.ref, parent };
  const node: TaskNodeRef = { type: 'subtask', ref };
  return {
    ...task,
    ref,
    subtasks: task.subtasks.map((child) => relocateSubtask(child, node)),
    comments: task.comments.map((comment) => ({
      ...comment,
      ref: { ...comment.ref, parent: node },
    })),
  };
}

function relocateSnapshot(task: TaskSnapshot, filePath: string): TaskSnapshot {
  const ref = { ...task.ref, filePath };
  const node: TaskNodeRef = { type: 'task', ref };
  const { linkCount, noteColor, noteTextColor, noteIcon } = task.presentation;
  return {
    ...task,
    ref,
    source: { ...task.source, filePath },
    subtasks: task.subtasks.map((child) => relocateSubtask(child, node)),
    comments: task.comments.map((comment) => ({
      ...comment,
      ref: { ...comment.ref, parent: node },
    })),
    presentation: {
      linkCount,
      ...(Boolean(noteColor) && { noteColor }),
      ...(Boolean(noteTextColor) && { noteTextColor }),
      ...(Boolean(noteIcon) && { noteIcon }),
    },
  };
}

function nonEmpty(value: string | undefined): value is string {
  return value !== undefined && value.length > 0;
}

function initialQueryTasks(
  taskMap: ReadonlyMap<string, readonly TaskSnapshot[]>,
  query: TaskQuery | undefined,
): readonly TaskSnapshot[] {
  if (nonEmpty(query?.filePath)) return taskMap.get(query.filePath) ?? [];
  return [...taskMap.values()].flat();
}

function filterTasksByFolder(
  tasks: readonly TaskSnapshot[],
  folder: string | undefined,
): readonly TaskSnapshot[] {
  return nonEmpty(folder) ? tasks.filter((task) => task.source.filePath.startsWith(folder)) : tasks;
}

function filterTasksByTag(
  tasks: readonly TaskSnapshot[],
  tag: string | undefined,
): readonly TaskSnapshot[] {
  return nonEmpty(tag)
    ? tasks.filter((task) => task.tags.some((candidate) => sameTag(candidate, tag)))
    : tasks;
}

function filterTasksByStatus(
  tasks: readonly TaskSnapshot[],
  statuses: TaskQuery['statuses'],
  statusForSymbol?: (symbol: string) => TaskSnapshot['status'],
): readonly TaskSnapshot[] {
  return statuses !== undefined && statuses.length > 0
    ? tasks.filter((task) => statuses.includes(statusForSymbol?.(task.statusSymbol) ?? task.status))
    : tasks;
}

function filterTasksByDate(
  tasks: readonly TaskSnapshot[],
  dateRange: TaskQuery['dateRange'],
): readonly TaskSnapshot[] {
  if (dateRange == null) return tasks;
  const { from, to } = dateRange;
  return tasks.filter((task) => {
    const date = task.planning.due ?? task.planning.scheduled ?? task.planning.start;
    return date !== undefined && date >= from && date <= to;
  });
}

function filterQueryTasks(
  tasks: readonly TaskSnapshot[],
  query: TaskQuery | undefined,
  statusForSymbol?: (symbol: string) => TaskSnapshot['status'],
): readonly TaskSnapshot[] {
  if (query === undefined) return tasks;
  const inFolder = filterTasksByFolder(tasks, query.folder);
  const withTag = filterTasksByTag(inFolder, query.tag);
  const withStatus = filterTasksByStatus(withTag, query.statuses, statusForSymbol);
  return filterTasksByDate(withStatus, query.dateRange);
}

function ambiguousResolution(tasks: readonly TaskSnapshot[]): TaskResolution {
  return { type: 'ambiguous', candidates: tasks.map(cloneCandidate) };
}

function clonedReconciliationBasis(basis: RootReconciliationBasis): RootReconciliationBasis {
  return {
    observed: cloneTaskSnapshot(basis.observed),
    ...(basis.previousRootAnchor != null && {
      previousRootAnchor: { ...basis.previousRootAnchor },
    }),
    ...(basis.nextRootAnchor != null && { nextRootAnchor: { ...basis.nextRootAnchor } }),
    ...(basis.authorityTransition != null && {
      authorityTransition: structuredClone(basis.authorityTransition),
    }),
  };
}

function transitionResolution(transition: WritableReconciliationTransition): TaskResolution {
  return {
    type: 'rebased',
    previous: cloneTaskSnapshot(transition.previous),
    current: cloneTaskSnapshot(transition.current),
    evidence: transition.evidence,
    basis: clonedReconciliationBasis(transition.basis),
  };
}

function provenAuthorityResolution(
  ref: TaskRef,
  tasks: readonly TaskSnapshot[],
  transitions: FileReconciliationTransition | undefined,
  authority: TaskRefAuthority | undefined,
): TaskResolution | undefined {
  const direct = transitions?.writable.get(taskReconciliationKey(ref));
  return direct?.basis.authorityTransition !== undefined
    ? transitionResolution(direct)
    : retainedAuthorityResolution(ref, tasks, transitions, authority);
}

/** Positive native generations are unique in this authority epoch and never recycled. */
function retainedAuthorityResolution(
  ref: TaskRef,
  tasks: readonly TaskSnapshot[],
  transitions: FileReconciliationTransition | undefined,
  authority: TaskRefAuthority | undefined,
): TaskResolution | undefined {
  const evidence = authority?.evidence(ref.revision);
  if (evidence === undefined || evidence.generation === '0' || transitions === undefined)
    return undefined;
  const roots = tasks.filter((root) => root.ref.revision === ref.revision);
  if (roots.length !== 1 || roots[0]?.source.originalBlock !== evidence.source) return undefined;
  const candidates = [...transitions.writable.values()].filter(
    (transition) =>
      transition.basis.authorityTransition !== undefined &&
      transition.previous.ref.revision === ref.revision &&
      transition.current.ref.revision === ref.revision &&
      transition.current.source.originalBlock === evidence.source &&
      transition.current.ref.line === roots[0]?.ref.line,
  );
  const candidate = candidates[0];
  return candidates.length === 1 && candidate !== undefined
    ? transitionResolution(candidate)
    : undefined;
}

function legacyRelocationResolution(ref: TaskRef, match: TaskSnapshot): TaskResolution {
  const current = cloneTaskSnapshot(match);
  const observedSnapshot = cloneTaskSnapshot(current);
  const observed: TaskSnapshot = {
    ...observedSnapshot,
    ref: { ...ref },
    source: { ...observedSnapshot.source, line: ref.line },
  };
  return {
    type: 'rebased',
    previous: observed,
    current,
    evidence: 'byte-identical-relocation',
    basis: { observed },
  };
}

function visualResolution(
  ref: TaskRef,
  current: TaskSnapshot,
  evidence: VisualEvidence,
): TaskResolution {
  return {
    type: 'visual',
    stale: { ...ref },
    current: cloneTaskSnapshot(current),
    evidence,
  };
}

function authorityAmbiguityResolution(
  authority: TaskRefAuthority | undefined,
  sourceMatches: readonly TaskSnapshot[],
): TaskResolution | undefined {
  return authority != null && sourceMatches.length > 1
    ? ambiguousResolution(sourceMatches)
    : undefined;
}

function directRevisionResolution(
  ref: TaskRef,
  current: TaskSnapshot | undefined,
  matches: readonly TaskSnapshot[],
  authority: TaskRefAuthority | undefined,
): TaskResolution | undefined {
  if (matches.length > 1 && (authority === undefined || current?.ref.revision !== ref.revision))
    return ambiguousResolution(matches);
  if (current?.ref.revision !== ref.revision) return undefined;
  const task = cloneTaskSnapshot(current);
  return { type: 'exact', task, basis: { observed: cloneTaskSnapshot(task) } };
}

function writableRebaseResolution(
  authority: TaskRefAuthority | undefined,
  ref: TaskRef,
  matches: readonly TaskSnapshot[],
  transition: WritableReconciliationTransition | undefined,
): TaskResolution | undefined {
  if (transition != null) return transitionResolution(transition);
  if (authority != null || matches.length !== 1) return undefined;
  const match = matches[0];
  return match === undefined ? { type: 'not-found', ref } : legacyRelocationResolution(ref, match);
}

interface FallbackResolutionInput {
  readonly ref: TaskRef;
  readonly tasks: readonly TaskSnapshot[];
  readonly current: TaskSnapshot | undefined;
  readonly sourceMatches: readonly TaskSnapshot[];
  readonly visual: VisualReconciliationTransition | undefined;
}

function fallbackTaskResolution(input: FallbackResolutionInput): TaskResolution {
  const { ref, tasks, current, sourceMatches, visual } = input;
  if (sourceMatches.length > 1) return ambiguousResolution(sourceMatches);
  if (visual != null) return visualResolution(ref, visual.current, visual.evidence);
  if (current != null) return visualResolution(ref, current, 'same-line');
  if (sourceMatches.length === 1 || tasks.length > 0) {
    return { type: 'uncertain', ref: { ...ref } };
  }
  return { type: 'not-found', ref: { ...ref } };
}

function sameReconciliationSource(
  left: ReconciliationSourceBasis | undefined,
  right: ReconciliationSourceBasis | undefined,
): boolean {
  return left !== undefined && left.file === right?.file && left.content === right.content;
}

function shouldRecordReplacement(
  changed: boolean,
  advance: boolean | undefined,
  source: ReconciliationSourceBasis | undefined,
  transition: FileReconciliationTransition | undefined,
): boolean {
  return (
    changed ||
    advance === true ||
    (source !== undefined &&
      transition !== undefined &&
      !sameReconciliationSource(source, transition.source))
  );
}

function currentAuthorityTransition(
  changed: boolean,
  source: ReconciliationSourceBasis | undefined,
  transition: FileReconciliationTransition | undefined,
  queued: boolean,
): FileReconciliationTransition | undefined {
  if (changed || transition === undefined || !sameReconciliationSource(source, transition.source))
    return undefined;
  const writable = new Map(
    [...transition.writable].filter(
      ([, candidate]) =>
        candidate.basis.authorityTransition !== undefined &&
        (queued || candidate.previous.ref.revision === candidate.current.ref.revision),
    ),
  );
  return writable.size > 0 ? { ...transition, writable } : undefined;
}

function reconciliationSource(
  observation: FileObservation | undefined,
  content: string,
): ReconciliationSourceBasis | undefined {
  return observation === undefined ? undefined : { file: observation.file, content };
}

function activeRecurringSources(
  sources: readonly CalendarTaskSource[],
): readonly CalendarTaskSource[] {
  return sources.filter(
    ({ node }) =>
      node.recurrence !== undefined && (node.status === 'open' || node.status === 'in-progress'),
  );
}

type DependencyAssembly = Generator<void | 'boundary', TaskDependencyGraph | undefined>;
function drainDependencyAssembly(iterator: DependencyAssembly): TaskDependencyGraph {
  let step = iterator.next();
  while (step.done !== true) step = iterator.next();
  if (step.value === undefined)
    throw new TaskSearchError('unavailable', 'Dependency graph unavailable');
  return step.value;
}

interface DependencyPreparation {
  readonly generation: number;
  iterator: DependencyAssembly | undefined;
  readonly controller: AbortController;
  readonly waiters: Set<(error?: TaskSearchError) => void>;
  settled: boolean;
}

function projectSourceScopeMatches(path: string, scope?: TaskReadScope): boolean {
  if (scope?.path !== undefined && path !== scope.path) return false;
  const folder = scope?.folder;
  return folder === undefined || folder === '' || path.startsWith(`${folder.replace(/\/$/u, '')}/`);
}

export class TaskIndex
  implements
    TaskQueryApi,
    TaskDependencyQueryApi,
    TimeTrackingQueryApi,
    TaskSnapshotState,
    TaskStatisticsSource,
    TaskReadProjectionApi
{
  private readonly acceptedStatisticsSources_abyssPrivate = new Map<
    string,
    AcceptedStatisticsSource
  >();
  private readonly priorMetadataDeferrals_abyssPrivate = new Map<
    string,
    (file: TFile, content: string) => boolean
  >();
  private readonly statisticsReadFailures_abyssPrivate = new Map<
    string,
    { readonly reason: TaskStatisticsSourceIssue['reason']; readonly error: unknown }
  >();
  private statisticsSourceRevision_abyssPrivate = 0;
  private statisticsCatalogRevision_abyssPrivate = 0;
  private statisticsPolicyRevision_abyssPrivate = 0;
  private readonly statistics_abyssPrivate = new TaskStatisticsProjection({
    paths: () =>
      new Set([
        ...this.acceptedStatisticsSources_abyssPrivate.keys(),
        ...this.statisticsReadFailures_abyssPrivate.keys(),
      ]),
    source: (path) => this.statisticsSource_abyssPrivate(path),
    ready: () => this.initialized_abyssPrivate,
    current: (input) => input.generationKey === this.statisticsKey_abyssPrivate(input.path),
  });
  private readonly searchEpoch_abyssPrivate = searchEpoch();
  private searchGeneration_abyssPrivate = 0;
  private searchSemanticsRevision_abyssPrivate = 0;
  private nextSearchId_abyssPrivate = 1;
  private searchFailure_abyssPrivate: { readonly cause: unknown } | undefined;
  private readonly searchListeners_abyssPrivate = new Set<(event: TaskSearchSourceEvent) => void>();
  private readonly searchFiles_abyssPrivate = new Map<string, number>();
  private readonly searchTags_abyssPrivate = new Map<string, readonly string[]>();
  private readonly searchIdsByFile_abyssPrivate = new Map<string, number[]>();
  private readonly searchCoordinates_abyssPrivate = new Map<
    number,
    TaskSearchSourceNode & { readonly version: number; readonly rootOrdinal: number }
  >();
  private readonly taskMap_abyssPrivate = new Map<string, readonly TaskSnapshot[]>();
  private readonly currentRootLookups_abyssPrivate = new Map<string, CurrentRootLookup>();
  private readonly timeEntryIndex_abyssPrivate = new TimeEntryIndex();
  private readonly calendarDateIndex_abyssPrivate = new TaskDateIndex<CalendarTaskSource>(
    (source) => calendarDatesForPlanning(source.node.planning),
    (source) => calendarRangeForPlanning(source.node.planning),
  );
  private readonly recurringSourcesByFile_abyssPrivate = new Map<
    string,
    readonly CalendarTaskSource[]
  >();
  private readonly fileGenerations_abyssPrivate = new Map<string, number>();
  private readonly committedContents_abyssPrivate = new Map<string, string>();
  private readonly reconciliationTransitions_abyssPrivate = new Map<
    string,
    FileReconciliationTransition
  >();
  private listeners_abyssPrivate: Listener[] = [];
  private reconciledListeners_abyssPrivate: Array<(files: readonly string[]) => void> = [];
  private readonly pendingFiles_abyssPrivate = new Set<string>();
  private readonly pendingReconciledFiles_abyssPrivate = new Set<string>();
  private fileLifecycles_abyssPrivate = new WeakMap<TFile, FileLifecycle>();
  private readonly pendingReads_abyssPrivate = new Set<Promise<void>>();
  private flushScheduled_abyssPrivate = false;
  private metadataCacheRefs_abyssPrivate: EventRef[] = [];
  private vaultRefs_abyssPrivate: EventRef[] = [];
  private initialization_abyssPrivate: Promise<void> | undefined;
  private initialInstallQueue_abyssPrivate: InitialInstallQueue | undefined;
  private initialized_abyssPrivate = false;
  private destroyed_abyssPrivate = false;
  private statusCatalog_abyssPrivate: StatusCatalog;
  private dependencyGraph_abyssPrivate: TaskDependencyGraph | undefined;
  private dependencyPreparation_abyssPrivate: DependencyPreparation | undefined;
  private readonly blockEditor_abyssPrivate = new TaskBlockEditor();
  private readonly locator_abyssPrivate: TaskLocator;
  private excludeSource_abyssPrivate: TaskIndexOptions['excludeSource'];
  private excludePath_abyssPrivate: TaskIndexOptions['excludePath'];

  private integrationAttempt_abyssPrivate: object = {};
  private readonly integrationCurrentObservations_abyssPrivate = new WeakMap<
    TFile,
    FileObservation
  >();
  private readonly integrationAcquisitions_abyssPrivate = new WeakMap<FileObservation, object>();
  private readonly integrationReadState_abyssPrivate = new TaskIntegrationReadState(
    (path) => this.excludePath_abyssPrivate?.(path) === true,
  );
  private occurrencesActive_abyssPrivate = false;
  private acceptedInstallDepth_abyssPrivate = 0;
  private readonly acceptedPublications_abyssPrivate: Array<() => void> = [];
  private integrationSemanticsKey_abyssPrivate: string | undefined;
  private projectIntegrationSemanticsKey_abyssPrivate: string | undefined;
  private readonly integrationPaths_abyssPrivate: string[] = [];
  private readonly pendingProjectProofs_abyssPrivate = new WeakMap<
    FileObservation,
    Promise<void>
  >();
  private readonly coverageProofPaths_abyssPrivate = new Set<string>();
  private provingCoverage_abyssPrivate = false;
  private directProjectProof_abyssPrivate = Promise.resolve();
  private readonly projectFileIdentities_abyssPrivate = new WeakMap<TFile, object>();
  private readonly projectReadFiles_abyssPrivate = new WeakSet<TFile>();
  private readonly integrationProjection_abyssPrivate = taskIntegrationProjection({
    state: this.integrationReadState_abyssPrivate,
    activateOccurrences: () => {
      this.occurrencesActive_abyssPrivate = true;
      this.options_abyssPrivate.refAuthority?.activateOccurrences();
    },
    paths: () => this.integrationPaths_abyssPrivate,
    roots: (path) => this.taskMap_abyssPrivate.get(path) ?? [],
    sourceCurrent: (path) => this.integrationSourceCurrent_abyssPrivate(path),
    excludedPath: (path) => this.excludePath_abyssPrivate?.(path) === true,
    permitted: (path) =>
      this.excludePath_abyssPrivate?.(path) !== true &&
      this.integrationSourceCurrent_abyssPrivate(path) &&
      this.excludeSource_abyssPrivate?.(
        this.acceptedStatisticsSources_abyssPrivate.get(path)?.metadata ?? {
          filePath: path,
          tags: [],
          frontmatter: {},
        },
      ) !== true,
    catalog: () => this.statusCatalog_abyssPrivate,
    status: (value) => {
      const markdown =
        value.target.type === 'task'
          ? value.root.source.originalMarkdown
          : (value.target.ref.originalBlock.split(/\r?\n/u)[0] ?? '');
      const parsed = this.integrationCodec_abyssPrivate.parseLine(markdown, {
        filePath: value.root.source.filePath,
        line: 0,
      });
      return parsed?.planning.cancelled !== undefined && parsed.planning.cancelled.length > 0
        ? 'cancelled'
        : this.statusCatalog_abyssPrivate.statusForSymbol(value.node.statusSymbol);
    },
  });
  private integrationCodec_abyssPrivate: TaskMarkdownCodec;
  private integrationStatusKey_abyssPrivate: string | undefined;

  constructor(
    private readonly app_abyssPrivate: App,
    private readonly options_abyssPrivate: TaskIndexOptions,
  ) {
    this.statusCatalog_abyssPrivate = options_abyssPrivate.statusCatalog;
    this.integrationCodec_abyssPrivate = new TaskMarkdownCodec(this.statusCatalog_abyssPrivate);
    this.locator_abyssPrivate = new TaskLocator(options_abyssPrivate.refAuthority);
    this.excludeSource_abyssPrivate = options_abyssPrivate.excludeSource;
    this.excludePath_abyssPrivate = options_abyssPrivate.excludePath;
    this.integrationStatusKey_abyssPrivate = JSON.stringify(this.statusCatalog_abyssPrivate.all());
  }

  private clearIntegrationSources_abyssPrivate(): void {
    this.currentRootLookups_abyssPrivate.clear();
    this.priorMetadataDeferrals_abyssPrivate.clear();
    this.coverageProofPaths_abyssPrivate.clear();
    this.acceptedStatisticsSources_abyssPrivate.clear();
    this.integrationPaths_abyssPrivate.length = 0;
  }

  /** Immutable accepted roots for a rule pass; callers never enumerate or parse the vault. */
  ruleSources(): {
    paths: () => Iterable<string>;
    roots: (path: string) => readonly TaskSnapshot[];
  } {
    return {
      paths: () => this.taskMap_abyssPrivate.keys(),
      roots: (path) => this.taskMap_abyssPrivate.get(path) ?? [],
    };
  }

  integrationReads(): TaskIntegrationReadApi {
    return this.integrationProjection_abyssPrivate;
  }

  /** Opening evidence requires the same occurrence and native note bytes that supplied it. */
  async fileForOccurrence(address: TaskOccurrenceAddress): Promise<TFile | undefined> {
    const source = this.acceptedStatisticsSources_abyssPrivate.get(address.filePath);
    if (source?.fileIdentity === undefined || this.integrationReads().node(address).type !== 'ok')
      return undefined;
    const file = source.fileIdentity;
    const live = await readVaultText(this.app_abyssPrivate.vault, file);
    return live === source.content &&
      this.acceptedStatisticsSources_abyssPrivate.get(address.filePath) === source &&
      this.integrationReads().node(address).type === 'ok'
      ? file
      : undefined;
  }

  /** Host structure is available only from an exact metadata event for this accepted version. */
  noteStructure(proof: {
    readonly path: string;
    readonly identity: object;
    readonly version: number;
  }): CachedMetadata | undefined {
    const current = this.projectSources().get(proof.path);
    const source = this.acceptedStatisticsSources_abyssPrivate.get(proof.path);
    return current.type === 'ok' &&
      current.value?.identity === proof.identity &&
      current.value.version === proof.version &&
      source?.structureVerified === true
      ? source.cache
      : undefined;
  }

  projectSources(): ProjectSourceReadApi {
    const get: ProjectSourceReadApi['get'] = (path) => {
      const health = this.integrationReadState_abyssPrivate.coverage({ path });
      if (health.type === 'error') return health;
      const source = this.acceptedStatisticsSources_abyssPrivate.get(path);
      if (source === undefined || this.excludePath_abyssPrivate?.(path) === true)
        return { type: 'ok', value: undefined, observation: health.observation };
      if (source.fileIdentity === undefined) return { type: 'error', reason: 'incomplete' };
      this.projectReadFiles_abyssPrivate.add(source.fileIdentity);
      if (!this.projectSourceReady_abyssPrivate(path, source))
        return { type: 'error', reason: 'incomplete' };
      if (this.excludeSource_abyssPrivate?.(source.metadata) === true)
        return { type: 'ok', value: undefined, observation: health.observation };
      return {
        type: 'ok',
        value: {
          path,
          identity: this.projectIdentity_abyssPrivate(source.fileIdentity),
          version: source.revision,
          content: source.content,
          metadata: source.metadata,
          roots: source.tasks,
          tracked: this.fileTotal(path),
        },
        observation: health.observation,
      };
    };
    return {
      prospective: (path, content) => this.prospectiveProjectSource_abyssPrivate(path, content),
      reconcile: (path, file, content) => this.reconcileCommittedSource(path, file, content),
      paths: () => this.integrationPaths_abyssPrivate,
      get,
      acquire: (path) => this.acquireProjectSource_abyssPrivate(path, get),
      matchesFile: (proof, file) => {
        const source = get(proof.path);
        return (
          source.type === 'ok' &&
          source.value?.identity === proof.identity &&
          source.value.version === proof.version &&
          file instanceof TFile &&
          this.acceptedStatisticsSources_abyssPrivate.get(proof.path)?.fileIdentity === file
        );
      },
      candidate: ({ path, identity, version }, live, content) => {
        const current = get(path);
        if (current.type === 'error') return current;
        if (
          current.value?.identity !== identity ||
          current.value.version !== version ||
          current.value.content !== live
        )
          return { type: 'error', reason: 'stale' };
        return this.prospectiveProjectSource_abyssPrivate(path, content);
      },
      coverage: (scope) => this.projectCoverage_abyssPrivate(scope),
    };
  }

  private async acquireProjectSource_abyssPrivate(
    path: string,
    get: ProjectSourceReadApi['get'],
  ): ReturnType<ProjectSourceReadApi['acquire']> {
    const result = get(path);
    if (result.type === 'ok') return result;
    const source = this.acceptedStatisticsSources_abyssPrivate.get(path);
    if (source?.fileIdentity === undefined) return result;
    const observation = this.integrationCurrentObservations_abyssPrivate.get(source.fileIdentity);
    if (observation === undefined) return result;
    const proof = this.pendingProjectProofs_abyssPrivate.get(observation);
    if (proof === undefined) return result;
    await proof;
    if (!this.isCurrent_abyssPrivate(observation)) return { type: 'error', reason: 'stale' };
    return source.projectVerified ? get(path) : result;
  }

  private projectCoverage_abyssPrivate(
    scope?: TaskReadScope,
  ): ReturnType<ProjectSourceReadApi['coverage']> {
    const health = this.integrationReadState_abyssPrivate.coverage(scope);
    if (health.type === 'error') return health;
    let complete = true;
    for (const [path, source] of this.acceptedStatisticsSources_abyssPrivate) {
      if (!projectSourceScopeMatches(path, scope) || this.excludePath_abyssPrivate?.(path) === true)
        continue;
      if (!this.projectSourceReady_abyssPrivate(path, source, 'coverage')) complete = false;
    }
    if (!this.provingCoverage_abyssPrivate && this.coverageProofPaths_abyssPrivate.size > 0)
      this.trackRead_abyssPrivate(this.proveProjectCoverage_abyssPrivate());
    return complete ? health : { type: 'error', reason: 'incomplete' };
  }

  private projectSourceReady_abyssPrivate(
    path: string,
    source: AcceptedStatisticsSource,
    request: 'direct' | 'coverage' = 'direct',
  ): boolean {
    if (!this.integrationSourceCurrent_abyssPrivate(path)) return false;
    if (source.projectVerified) return source.validFrontmatter;
    if (request === 'coverage') this.coverageProofPaths_abyssPrivate.add(path);
    else {
      const proof = this.requestProjectProof_abyssPrivate(source, 'direct');
      if (proof !== undefined && !this.pendingReads_abyssPrivate.has(proof))
        this.trackRead_abyssPrivate(proof);
    }
    return false;
  }

  private async proveProjectCoverage_abyssPrivate(): Promise<void> {
    this.provingCoverage_abyssPrivate = true;
    try {
      for (const path of this.coverageProofPaths_abyssPrivate) {
        this.coverageProofPaths_abyssPrivate.delete(path);
        const source = this.acceptedStatisticsSources_abyssPrivate.get(path);
        if (source !== undefined && !source.projectVerified)
          await this.requestProjectProof_abyssPrivate(source, 'coverage');
      }
    } finally {
      this.provingCoverage_abyssPrivate = false;
    }
  }

  private requestProjectProof_abyssPrivate(
    source: AcceptedStatisticsSource,
    request: 'direct' | 'coverage',
  ): Promise<void> | undefined {
    const file = source.fileIdentity;
    if (file === undefined) return undefined;
    const observation = this.integrationCurrentObservations_abyssPrivate.get(file);
    if (observation === undefined) return undefined;
    const pending = this.pendingProjectProofs_abyssPrivate.get(observation);
    if (pending !== undefined) return pending;
    // A blocked bulk read leaves a separate slot for exact reads and captured moves.
    const previous =
      request === 'direct' ? this.directProjectProof_abyssPrivate : Promise.resolve();
    const proof = previous.then(() =>
      this.verifyProjectSource_abyssPrivate(observation, source, request),
    );
    if (request === 'direct') this.directProjectProof_abyssPrivate = proof;
    this.pendingProjectProofs_abyssPrivate.set(observation, proof);
    return proof;
  }

  private async verifyProjectSource_abyssPrivate(
    observation: FileObservation,
    source: AcceptedStatisticsSource,
    request: 'direct' | 'coverage',
  ): Promise<void> {
    const current = (): boolean =>
      this.isCurrent_abyssPrivate(observation) &&
      sameNoteFileStamp(observation.stamp, observation.file.stat) &&
      this.acceptedStatisticsSources_abyssPrivate.get(observation.path) === source &&
      this.excludePath_abyssPrivate?.(observation.path) !== true;
    try {
      if (!current()) return;
      const content = await readVaultText(this.app_abyssPrivate.vault, observation.file);
      if (!current()) return;
      if (content !== source.content) {
        // Parse the native bytes without the older callback's metadata cache.
        const fresh = this.observe_abyssPrivate(observation.file, observation.path);
        if (fresh === undefined) return;
        this.beginIntegrationObservation_abyssPrivate(fresh);
        this.applyMetadataChanged_abyssPrivate(
          fresh,
          content,
          {},
          { projectVerified: true, structureVerified: false },
        );
      } else {
        source.projectVerified = true;
        this.integrationReadState_abyssPrivate.advanceProjectObservation();
      }
    } catch {
      // Keep the source incomplete. The next project read can retry.
    } finally {
      this.pendingProjectProofs_abyssPrivate.delete(observation);
      if (
        request === 'coverage' &&
        !this.destroyed_abyssPrivate &&
        this.integrationCurrentObservations_abyssPrivate.get(observation.file) !== observation
      )
        this.coverageProofPaths_abyssPrivate.add(observation.path);
    }
  }

  async reconcileCommittedSource(
    path: string,
    file: object,
    content: string,
    install?: () => void,
  ): Promise<boolean> {
    if (!(file instanceof TFile)) return false;
    const basis = this.observe_abyssPrivate(file, path);
    if (basis === undefined) return false;
    this.projectReadFiles_abyssPrivate.add(file);
    const acquisition = this.integrationCurrentObservations_abyssPrivate.get(file);
    const meaning = this.integrationReadState_abyssPrivate.capture();
    const prior = this.acceptedStatisticsSources_abyssPrivate.get(path);
    const observed = await this.readReconciliationSource_abyssPrivate(file);
    if (observed !== content || !this.reconciliationReadCurrent_abyssPrivate(basis, meaning))
      return false;
    const current = this.acceptedStatisticsSources_abyssPrivate.get(path);
    if (install === undefined && this.retainsCommittedSource(path, file, content)) return true;
    if (
      current !== prior ||
      !this.reconciliationAcquisitionCurrent_abyssPrivate(
        file,
        acquisition,
        content,
        install !== undefined,
      )
    )
      return false;
    if (install === undefined) this.installCommittedContent(path, content);
    else install();
    return true;
  }

  /** A staged prose writer may defer an unchanged prewrite echo, never accept new source bytes. */
  deferOwnedPriorMetadata(
    proof: AcceptedNoteSource,
    file: TFile,
    owns: () => boolean,
  ): (() => void) | undefined {
    const source = this.acceptedStatisticsSources_abyssPrivate.get(proof.path);
    const basis = this.observe_abyssPrivate(file, proof.path);
    if (
      source?.fileIdentity !== file ||
      source.revision !== proof.version ||
      source.content !== proof.content ||
      this.projectIdentity_abyssPrivate(file) !== proof.identity ||
      !source.projectVerified ||
      basis === undefined
    )
      return undefined;
    const meaning = this.integrationReadState_abyssPrivate.capture();
    const current = (): boolean =>
      source.stamp !== undefined &&
      sameNoteFileStamp(source.stamp, file.stat) &&
      this.integrationReadState_abyssPrivate.capture().lifecycle === 'ready' &&
      this.reconciliationReadCurrent_abyssPrivate(basis, meaning) &&
      this.acceptedStatisticsSources_abyssPrivate.get(proof.path) === source &&
      owns();
    if (!current()) return undefined;
    const release = (): void => {
      if (this.priorMetadataDeferrals_abyssPrivate.get(proof.path) === defer)
        this.priorMetadataDeferrals_abyssPrivate.delete(proof.path);
    };
    const defer = (observedFile: TFile, content: string): boolean => {
      if (observedFile === file && content === source.content && current()) return true;
      release();
      return false;
    };
    this.priorMetadataDeferrals_abyssPrivate.set(proof.path, defer);
    return release;
  }

  private async readReconciliationSource_abyssPrivate(file: TFile): Promise<string | undefined> {
    try {
      return await readVaultText(this.app_abyssPrivate.vault, file);
    } catch (error) {
      if (error instanceof NoteSourceChangedError) return undefined;
      throw error;
    }
  }

  private reconciliationAcquisitionCurrent_abyssPrivate(
    file: TFile,
    prior: FileObservation | undefined,
    content: string,
    owned: boolean,
  ): boolean {
    return (
      this.integrationCurrentObservations_abyssPrivate.get(file) === prior ||
      (owned &&
        this.options_abyssPrivate.refAuthority?.ownsForwardedSource(file.path, content) === true)
    );
  }

  private reconciliationReadCurrent_abyssPrivate(
    basis: FileObservation,
    meaning: TaskReadObservation,
  ): boolean {
    const current = this.integrationReadState_abyssPrivate.capture();
    return (
      this.observedFileCurrent_abyssPrivate(basis) &&
      basis.attempt === this.integrationAttempt_abyssPrivate &&
      current.scopeRevision === meaning.scopeRevision &&
      current.semanticsRevision === meaning.semanticsRevision
    );
  }

  private prospectiveProjectSource_abyssPrivate(
    path: string,
    content: string,
  ): ReturnType<ProjectSourceReadApi['prospective']> {
    const health = this.integrationReadState_abyssPrivate.coverage({ path });
    if (health.type === 'error') return health;
    if (this.excludePath_abyssPrivate?.(path) === true)
      return { type: 'error', reason: 'unavailable' };
    const staged = inspectTaskSourceMetadata(path, content);
    if (!staged.validFrontmatter) return { type: 'error', reason: 'incomplete' };
    if (this.excludeSource_abyssPrivate?.(staged.metadata) === true)
      return { type: 'error', reason: 'unavailable' };
    return { type: 'ok', value: staged.metadata, observation: health.observation };
  }

  private projectIdentity_abyssPrivate(file: TFile): object {
    let identity = this.projectFileIdentities_abyssPrivate.get(file);
    if (identity === undefined) {
      identity = {};
      this.projectFileIdentities_abyssPrivate.set(file, identity);
    }
    return identity;
  }

  statusReadBasis(): TaskStatusReadBasisApi {
    return {
      capture: () => this.integrationReadState_abyssPrivate.capture(),
      lease: (root, target, observation, candidate) =>
        TaskStatusReadLeaseOwner.create(
          {
            state: this.integrationReadState_abyssPrivate,
            candidate: (current, content) => {
              candidate?.(() =>
                this.retainsCommittedSource(current.filePath, current.fileIdentity, content),
              );
            },
            source: (path) => this.acceptedStatisticsSources_abyssPrivate.get(path),
            permitted: (metadata) => this.excludeSource_abyssPrivate?.(metadata) !== true,
            current: (root) =>
              this.integrationSourceCurrent_abyssPrivate(root.ref.filePath) &&
              this.taskMap_abyssPrivate
                .get(root.ref.filePath)
                ?.some(
                  (current) =>
                    current.ref.revision === root.ref.revision &&
                    current.ref.line === root.ref.line &&
                    current.source.originalBlock === root.source.originalBlock,
                ) === true,
            activate: () => {
              this.integrationProjection_abyssPrivate.activateOccurrences();
            },
          },
          root,
          target,
          observation,
        ),
    };
  }

  updateIntegrationSemantics(key: string): void {
    if (key === this.integrationSemanticsKey_abyssPrivate) return;
    this.integrationSemanticsKey_abyssPrivate = key;
    this.integrationReadState_abyssPrivate.advanceSemantics();
  }

  updateProjectIntegrationSemantics(key: string): void {
    if (key === this.projectIntegrationSemanticsKey_abyssPrivate) return;
    this.projectIntegrationSemanticsKey_abyssPrivate = key;
    this.integrationReadState_abyssPrivate.advanceProjectObservation();
  }

  private integrationSourceCurrent_abyssPrivate(path: string): boolean {
    const accepted = this.acceptedStatisticsSources_abyssPrivate.get(path);
    const file = accepted?.fileIdentity;
    return (
      file !== undefined &&
      sameNoteFileStamp(accepted?.stamp, file.stat) &&
      this.isFileAt_abyssPrivate(file, path)
    );
  }

  private observedFileCurrent_abyssPrivate(observation: FileObservation): boolean {
    return (
      sameNoteFileStamp(observation.stamp, observation.file.stat) &&
      this.isFileAt_abyssPrivate(observation.file, observation.path)
    );
  }

  setStatusCatalog(statusCatalog: StatusCatalog): void {
    const key = JSON.stringify(statusCatalog.all());
    const changed = key !== this.integrationStatusKey_abyssPrivate;
    this.integrationStatusKey_abyssPrivate = key;
    this.statusCatalog_abyssPrivate = statusCatalog;
    this.integrationCodec_abyssPrivate = new TaskMarkdownCodec(statusCatalog);
    if (changed) this.integrationReadState_abyssPrivate.advanceSemantics();
    this.invalidateDependencies_abyssPrivate();
    this.publishSearch_abyssPrivate({
      type: 'semantics',
      generation: ++this.searchGeneration_abyssPrivate,
      semanticsRevision: ++this.searchSemanticsRevision_abyssPrivate,
    });
    this.statisticsCatalogRevision_abyssPrivate += 1;
    this.statistics_abyssPrivate.invalidateAll();
  }

  readStatistics(): TaskStatisticsSnapshot {
    return this.statistics_abyssPrivate.read();
  }

  subscribeStatistics(listener: () => void): () => void {
    return this.destroyed_abyssPrivate
      ? () => undefined
      : this.statistics_abyssPrivate.subscribe(listener);
  }

  whenStatisticsSettled(): Promise<void> {
    return this.statistics_abyssPrivate.whenSettled();
  }

  isStatisticsCurrent(snapshot: TaskStatisticsSnapshot): boolean {
    return this.statistics_abyssPrivate.isCurrent(snapshot);
  }

  async refreshStatistics(): Promise<void> {
    if (!this.statistics_abyssPrivate.active || this.destroyed_abyssPrivate) return;
    await this.initialize();
    const release = this.statistics_abyssPrivate.hold();
    try {
      await this.retryStatisticsAcquisitions_abyssPrivate();
      this.statistics_abyssPrivate.invalidateAll();
      await this.statistics_abyssPrivate.settled();
    } finally {
      release();
    }
  }

  private async retryStatisticsAcquisitions_abyssPrivate(): Promise<void> {
    for (const path of this.statisticsReadFailures_abyssPrivate.keys()) {
      if (!this.statisticsIsActive_abyssPrivate()) return;
      if (this.statisticsSource_abyssPrivate(path) !== undefined)
        await this.retryStatisticsSource_abyssPrivate(path);
    }
  }

  private async retryStatisticsSource_abyssPrivate(path: string): Promise<void> {
    const file = this.app_abyssPrivate.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    const prior = this.taskMap_abyssPrivate.get(path);
    if (!(await this.loadFile_abyssPrivate(file, path, true))) return;
    if (prior !== this.taskMap_abyssPrivate.get(path)) this.queueChanged_abyssPrivate(path);
    else this.queueReconciled_abyssPrivate(path);
  }

  private statisticsIsActive_abyssPrivate(): boolean {
    return this.statistics_abyssPrivate.active;
  }

  holdStatisticsPublication(): () => void {
    return this.statistics_abyssPrivate.hold();
  }

  async refreshSourceExclusion(
    excludeSource: TaskIndexOptions['excludeSource'],
    excludePath?: TaskIndexOptions['excludePath'],
  ): Promise<void> {
    this.excludeSource_abyssPrivate = excludeSource;
    this.excludePath_abyssPrivate = excludePath;
    this.integrationReadState_abyssPrivate.advanceScope();
    this.statisticsPolicyRevision_abyssPrivate += 1;
    this.statistics_abyssPrivate.prune();
    const files = [...this.app_abyssPrivate.vault.getMarkdownFiles()];
    await Promise.all(
      files.map(async (file) => {
        const changed = await this.loadFile_abyssPrivate(file, file.path, true);
        if (changed) this.queueChanged_abyssPrivate(file.path);
      }),
    );
    await this.drainPendingReads_abyssPrivate();
    this.pruneMissingFiles_abyssPrivate();
    this.statistics_abyssPrivate.invalidateAll();
    await this.statistics_abyssPrivate.settled();
  }

  async initialize(): Promise<void> {
    if (this.initialized_abyssPrivate || this.destroyed_abyssPrivate) return;
    if (this.initialization_abyssPrivate === undefined) {
      this.integrationAttempt_abyssPrivate = {};
      this.integrationReadState_abyssPrivate.setLifecycle('initializing');
      this.initialization_abyssPrivate = Promise.resolve()
        .then(() => this.performInitialization_abyssPrivate())
        .catch((cause: unknown) => {
          if (!this.destroyed_abyssPrivate) {
            this.integrationReadState_abyssPrivate.setLifecycle('failed');
            this.searchFailure_abyssPrivate = { cause };
            this.invalidateDependencies_abyssPrivate(
              new TaskSearchError('unavailable', 'Task index unavailable'),
            );
            this.publishSearch_abyssPrivate({
              type: 'state',
              state: this.searchState_abyssPrivate(),
            });
          }
          throw cause;
        })
        .finally(() => {
          this.initialization_abyssPrivate = undefined;
        });
      this.searchFailure_abyssPrivate = undefined;
      this.publishSearch_abyssPrivate({ type: 'state', state: this.searchState_abyssPrivate() });
    }
    await this.initialization_abyssPrivate;
  }

  private initializationActive_abyssPrivate(): boolean {
    return !this.destroyed_abyssPrivate;
  }

  private async performInitialization_abyssPrivate(): Promise<void> {
    if (!this.initializationActive_abyssPrivate()) return;
    const queue: InitialInstallQueue = {
      controller: new AbortController(),
      reads: new Set(),
      tail: Promise.resolve(),
      sliceStart: performance.now(),
      count: 0,
    };
    this.initialInstallQueue_abyssPrivate = queue;
    try {
      this.registerEvents_abyssPrivate();
      const files = [...this.app_abyssPrivate.vault.getMarkdownFiles()]
        .map((file) => ({ file, path: file.path }))
        .sort((left, right) => left.path.localeCompare(right.path));
      const chunkSize = 50;
      for (let index = 0; index < files.length; index += chunkSize) {
        if (!this.initializationActive_abyssPrivate()) return;
        const settled = await Promise.allSettled(
          files
            .slice(index, index + chunkSize)
            .map(({ file, path }) => this.loadInitialFile_abyssPrivate(file, path)),
        );
        const rejected = settled.find((result) => result.status === 'rejected');
        if (rejected !== undefined) throw rejected.reason;
      }
      await this.drainInitialReads_abyssPrivate(queue);
      if (this.destroyed_abyssPrivate) return;
      this.pruneMissingFiles_abyssPrivate();
      this.initialized_abyssPrivate = true;
      this.integrationReadState_abyssPrivate.setLifecycle('ready');
      this.statistics_abyssPrivate.invalidateAll();
      this.publishSearch_abyssPrivate({ type: 'state', state: this.searchState_abyssPrivate() });
      this.publish_abyssPrivate({ type: 'initialized' });
    } finally {
      if (this.initialInstallQueue_abyssPrivate === queue)
        this.initialInstallQueue_abyssPrivate = undefined;
      queue.controller.abort();
    }
  }

  private async drainInitialReads_abyssPrivate(queue: InitialInstallQueue): Promise<void> {
    for (;;) {
      await this.drainPendingReads_abyssPrivate();
      // Every queued acceptance is owned by a tracked read through its settlement.
      await Promise.all(queue.reads);
      if (queue.failure !== undefined) throw queue.failure.cause;
      if (queue.reads.size === 0 && this.pendingReads_abyssPrivate.size === 0) {
        // Retire in the same continuation as the empty check. A newly admitted read must
        // not capture this queue between drain completion and the readiness publication.
        if (this.initialInstallQueue_abyssPrivate === queue)
          this.initialInstallQueue_abyssPrivate = undefined;
        return;
      }
    }
  }

  private initialQueueActive_abyssPrivate(queue: InitialInstallQueue): boolean {
    // Cancellation follows either retirement of this queue or destruction of the index.
    return !this.destroyed_abyssPrivate && this.initialInstallQueue_abyssPrivate === queue;
  }

  private queueInitialAcceptance_abyssPrivate(
    queue: InitialInstallQueue,
    accept: () => boolean,
  ): Promise<boolean> {
    const accepted = queue.tail.then(async () => {
      if (!this.initialQueueActive_abyssPrivate(queue)) return false;
      if (queue.failure !== undefined) throw queue.failure.cause;
      if (queue.count >= 8 || performance.now() - queue.sliceStart >= 6) {
        try {
          await this.yieldDependencies_abyssPrivate(queue.controller.signal);
        } catch (error) {
          if (!this.initialQueueActive_abyssPrivate(queue)) return false;
          throw error;
        }
        this.resetInitialSlice_abyssPrivate(queue);
      }
      if (!this.initialQueueActive_abyssPrivate(queue)) return false;
      queue.count += 1;
      // Parsing, reference authority and publication for one file remain atomic.
      return accept();
    });
    queue.tail = accepted.then(
      () => undefined,
      (cause: unknown) => {
        queue.failure ??= { cause };
      },
    );
    return accepted;
  }

  private resetInitialSlice_abyssPrivate(queue: InitialInstallQueue): void {
    queue.sliceStart = performance.now();
    queue.count = 0;
  }

  private async loadInitialFile_abyssPrivate(file: TFile, path: string): Promise<boolean> {
    const priorPath = this.fileLifecycles_abyssPrivate.get(file)?.path;
    if (
      priorPath !== undefined &&
      priorPath !== path &&
      this.app_abyssPrivate.vault.getAbstractFileByPath(path) === file
    ) {
      // Registration may have failed before the rename listener was acquired. Reuse its owner,
      // retaining accepted-command verification while the fresh bootstrap read reconciles content.
      const committed = this.committedContents_abyssPrivate.get(priorPath);
      this.handleVaultRename_abyssPrivate(file, priorPath);
      if (committed !== undefined && !this.committedContents_abyssPrivate.has(path))
        this.committedContents_abyssPrivate.set(path, committed);
    }
    return this.loadFile_abyssPrivate(file, path);
  }

  private pruneMissingFiles_abyssPrivate(): void {
    // A partial listener registration may have missed a deletion before the next attempt.
    const health = new Map(
      this.integrationReadState_abyssPrivate
        .sources()
        .map((source) => [source.path, source.fileIdentity]),
    );
    for (const path of new Set([
      ...this.taskMap_abyssPrivate.keys(),
      ...this.acceptedStatisticsSources_abyssPrivate.keys(),
      ...this.statisticsReadFailures_abyssPrivate.keys(),
      ...health.keys(),
    ])) {
      const file = this.app_abyssPrivate.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile) || file.extension !== 'md') {
        this.removeFile_abyssPrivate(path);
        const owner = health.get(path);
        if (owner !== undefined) this.integrationReadState_abyssPrivate.remove(path, owner);
      }
    }
  }

  searchSource(): TaskSearchSource {
    return {
      ensureReady: () => this.initialize(),
      subscribe: (listener) => {
        this.searchListeners_abyssPrivate.add(listener);
        return {
          state: this.searchState_abyssPrivate(),
          unsubscribe: () => {
            this.searchListeners_abyssPrivate.delete(listener);
          },
        };
      },
      files: () => {
        this.checkSearchReady_abyssPrivate();
        return [...this.searchFiles_abyssPrivate]
          .map(([path, version]) => ({ path, version }))
          .sort((a, b) => a.path.localeCompare(b.path));
      },
      nodes: (file) => this.searchNodes_abyssPrivate(file),
      documents: (file) => this.searchDocuments_abyssPrivate(file),
      address: (id) => this.searchAddress_abyssPrivate(id),
    };
  }

  observedTags(): readonly string[] {
    return observedTaskTags(
      [...this.searchTags_abyssPrivate.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .flatMap(([, tags]) => tags),
    );
  }

  private searchState_abyssPrivate(): TaskSearchSourceState {
    const generation = this.searchGeneration_abyssPrivate;
    const semanticsRevision = this.searchSemanticsRevision_abyssPrivate;
    if (this.destroyed_abyssPrivate) return { type: 'disposed', generation, semanticsRevision };
    if (this.searchFailure_abyssPrivate !== undefined)
      return {
        type: 'failed',
        generation,
        semanticsRevision,
        cause: this.searchFailure_abyssPrivate.cause,
      };
    return {
      type: this.initialized_abyssPrivate ? 'ready' : 'initializing',
      generation,
      semanticsRevision,
    };
  }

  private publishSearch_abyssPrivate(event: TaskSearchSourceEvent): void {
    if (this.acceptedInstallDepth_abyssPrivate > 0) {
      this.acceptedPublications_abyssPrivate.push(() => {
        this.publishSearch_abyssPrivate(event);
      });
      return;
    }
    const detached = immutableSearchEvent(event);
    for (const listener of [...this.searchListeners_abyssPrivate]) {
      try {
        listener(detached);
      } catch {
        console.error('[abyss-tasks] task search source listener failed', {
          phase: 'source-publication',
          backend: 'canonical',
          generation: this.searchGeneration_abyssPrivate,
          pathCount: event.type === 'files' ? event.files.length : 0,
        });
      }
    }
  }

  private checkSearchReady_abyssPrivate(signal?: AbortSignal): void {
    if (signal?.aborted === true) throw new TaskSearchError('aborted', 'Search cancelled');
    const state = this.searchState_abyssPrivate();
    if (state.type === 'disposed') throw new TaskSearchError('disposed', 'Task index disposed');
    if (state.type !== 'ready') throw new TaskSearchError('unavailable', 'Task index unavailable');
  }

  private async awaitSearchReady_abyssPrivate(signal: AbortSignal): Promise<void> {
    if (this.searchState_abyssPrivate().type === 'initializing' && !signal.aborted) {
      await new Promise<void>((resolve, reject) => {
        const cleanup = (): void => {
          this.searchListeners_abyssPrivate.delete(listener);
          signal.removeEventListener('abort', abort);
        };
        const abort = (): void => {
          cleanup();
          reject(new TaskSearchError('aborted', 'Search cancelled'));
        };
        const listener = (): void => {
          if (this.searchState_abyssPrivate().type === 'initializing') return;
          cleanup();
          resolve();
        };
        this.searchListeners_abyssPrivate.add(listener);
        signal.addEventListener('abort', abort, { once: true });
      });
    }
    this.checkSearchReady_abyssPrivate(signal);
  }

  private checkSearchFile_abyssPrivate(file: TaskSearchFileVersion): void {
    this.checkSearchReady_abyssPrivate();
    if (this.searchFiles_abyssPrivate.get(file.path) !== file.version)
      throw new TaskSearchError('stale', 'Task file changed');
  }

  private *searchNodes_abyssPrivate(file: TaskSearchFileVersion): Iterable<TaskSearchSourceNode> {
    yield* this.projectSearchNodes_abyssPrivate(file, (coordinate) => coordinate);
  }

  private *projectSearchNodes_abyssPrivate<T>(
    file: TaskSearchFileVersion,
    project: (coordinate: TaskSearchSourceNode, node: TaskSnapshot | SubtaskSnapshot) => T,
  ): Iterable<T> {
    this.checkSearchFile_abyssPrivate(file);
    // A prefix is shared across partial/overlapping iterators; only the next requested node allocates.
    const ids = this.searchIdsByFile_abyssPrivate.get(file.path) ?? [];
    this.searchIdsByFile_abyssPrivate.set(file.path, ids);
    let offset = 0;
    for (const [rootOrdinal, root] of (this.taskMap_abyssPrivate.get(file.path) ?? []).entries()) {
      const rootId = ids[offset] ?? this.nextSearchId_abyssPrivate;
      for (const task of taskTreeNodes(root)) {
        this.checkSearchFile_abyssPrivate(file);
        let id = ids[offset++];
        if (id === undefined) {
          id = this.nextSearchId_abyssPrivate++;
          this.searchCoordinates_abyssPrivate.set(id, {
            id,
            rootId,
            version: file.version,
            rootOrdinal,
            order: {
              filePath: file.path,
              line: root.source.line,
              childLines: task.path.map((child) => child.ref.relativeLine),
            },
          });
          ids.push(id);
        }
        const coordinate = this.searchCoordinates_abyssPrivate.get(id);
        if (coordinate === undefined) throw new TaskSearchError('stale', 'Task changed');
        yield project(
          {
            id,
            rootId: coordinate.rootId,
            order: { ...coordinate.order, childLines: [...coordinate.order.childLines] },
          },
          task.node,
        );
      }
    }
    this.checkSearchFile_abyssPrivate(file);
  }

  private searchAddress_abyssPrivate(id: number): TaskSearchAddress | undefined {
    if (this.destroyed_abyssPrivate) return undefined;
    const coordinate = this.searchCoordinates_abyssPrivate.get(id);
    if (
      coordinate === undefined ||
      this.searchFiles_abyssPrivate.get(coordinate.order.filePath) !== coordinate.version
    )
      return undefined;
    return {
      epoch: this.searchEpoch_abyssPrivate,
      version: coordinate.version,
      rootId: coordinate.rootId,
      childLines: [...coordinate.order.childLines],
    };
  }

  private currentSearchRoot_abyssPrivate(address: TaskSearchAddress): TaskSnapshot | undefined {
    if (address.epoch !== this.searchEpoch_abyssPrivate) return undefined;
    const root = this.searchCoordinates_abyssPrivate.get(address.rootId);
    if (
      root === undefined ||
      root.rootId !== root.id ||
      root.order.childLines.length !== 0 ||
      root.version !== address.version ||
      this.searchFiles_abyssPrivate.get(root.order.filePath) !== address.version
    )
      return undefined;
    return this.taskMap_abyssPrivate.get(root.order.filePath)?.[root.rootOrdinal];
  }

  private *searchDocuments_abyssPrivate(file: TaskSearchFileVersion): Iterable<TaskSearchDocument> {
    yield* this.projectSearchNodes_abyssPrivate(file, (coordinate, node) =>
      taskSearchDocument(coordinate, node),
    );
  }

  matchesSearchAddress(
    address: TaskSearchAddress,
    target: TaskNodeRef,
    expectedGeneration: number,
  ): boolean {
    const state = this.searchState_abyssPrivate();
    if (state.type !== 'ready' || state.generation !== expectedGeneration) return false;
    const root = this.currentSearchRoot_abyssPrivate(address);
    if (root === undefined) return false;
    try {
      return sameTaskNodeRef(nodeAtSearchAddress(root, address).target, target);
    } catch (error) {
      if (error instanceof TaskSearchError && error.code === 'stale') return false;
      throw error;
    }
  }

  async resolveSearchHits(
    hits: readonly TaskSearchHit[],
    signal: AbortSignal,
  ): Promise<readonly TaskSearchHydratedHit[]> {
    await this.awaitSearchReady_abyssPrivate(signal);
    if (
      hits.length > searchHydrationLimits.hits ||
      new Set(hits.map((hit) => hit.address.rootId)).size > searchHydrationLimits.roots
    )
      throw new TaskSearchError('invalid-request', 'Search batch too large');
    const roots = new Map<number, TaskSnapshot>();
    const output: TaskSearchHydratedHit[] = [];
    for (const hit of hits) {
      this.checkSearchReady_abyssPrivate(signal);
      const canonical = this.currentSearchRoot_abyssPrivate(hit.address);
      if (canonical === undefined) throw new TaskSearchError('stale', 'Task changed');
      let detached = roots.get(hit.address.rootId);
      if (detached === undefined) {
        detached = taskSnapshotWithStatuses(canonical, (symbol) =>
          this.statusCatalog_abyssPrivate.statusForSymbol(symbol),
        );
        roots.set(hit.address.rootId, detached);
      }
      output.push({
        hit: {
          score: hit.score,
          address: { ...hit.address, childLines: [...hit.address.childLines] },
        },
        task: nodeAtSearchAddress(detached, hit.address),
      });
    }
    return output;
  }

  private checkSearchGeneration_abyssPrivate(generation: number, signal: AbortSignal): void {
    this.checkSearchReady_abyssPrivate(signal);
    if (generation !== this.searchGeneration_abyssPrivate)
      throw new TaskSearchError('stale', 'Task generation changed');
  }

  private *allOrganizationAddresses_abyssPrivate(
    filePath: string | undefined,
  ): Iterable<TaskSearchAddress> {
    for (const file of this.searchSource().files()) {
      if (filePath !== undefined && file.path !== filePath) continue;
      for (const node of this.searchNodes_abyssPrivate(file)) {
        if (node.id !== node.rootId) continue;
        yield {
          epoch: this.searchEpoch_abyssPrivate,
          version: file.version,
          rootId: node.id,
          childLines: [],
        };
      }
    }
  }

  private *organizationRoots_abyssPrivate(
    request: TaskOrganizationRequest,
  ): Iterable<{ address: TaskSearchAddress; root: TaskSnapshot }> {
    const addresses = request.roots ?? this.allOrganizationAddresses_abyssPrivate(request.filePath);
    const seen = new Set<number>();
    for (const address of addresses) {
      if (address.childLines.length !== 0)
        throw new TaskSearchError('invalid-request', 'Expected root address');
      const root = this.currentSearchRoot_abyssPrivate(address);
      if (root === undefined) throw new TaskSearchError('stale', 'Task changed');
      if (seen.has(address.rootId)) continue;
      seen.add(address.rootId);
      if (request.filePath !== undefined && root.source.filePath !== request.filePath) continue;
      yield { address, root };
    }
  }

  async *organization(
    request: TaskOrganizationRequest,
    signal: AbortSignal,
  ): AsyncIterable<TaskOrganizationBatch> {
    await this.awaitSearchReady_abyssPrivate(signal);
    const generation = request.expectedGeneration;
    this.checkSearchGeneration_abyssPrivate(generation, signal);
    let items: TaskOrganizationRecord[] = [];
    let needsFinalBatch = true;
    for (const { address, root } of this.organizationRoots_abyssPrivate(request)) {
      const nodes = request.scope === 'nodes' ? taskTreeNodes(root) : [rootTaskNodeSnapshot(root)];
      for (const task of nodes) {
        this.checkSearchGeneration_abyssPrivate(generation, signal);
        items.push(
          taskOrganizationRecord(
            task,
            { ...address, childLines: task.path.map((child) => child.ref.relativeLine) },
            this.statusCatalog_abyssPrivate.statusForSymbol(task.node.statusSymbol),
          ),
        );
        needsFinalBatch = true;
        if (items.length < 200) continue;
        this.checkSearchGeneration_abyssPrivate(generation, signal);
        yield { generation, items };
        needsFinalBatch = false;
        items = [];
        await (this.options_abyssPrivate.readYield?.(signal) ??
          new Promise<void>((resolve) => window.setTimeout(resolve, 0)));
        this.checkSearchGeneration_abyssPrivate(generation, signal);
      }
    }
    this.checkSearchGeneration_abyssPrivate(generation, signal);
    if (needsFinalBatch) yield { generation, items };
    this.checkSearchGeneration_abyssPrivate(generation, signal);
  }

  private updateSearchFile_abyssPrivate(path: string, tasks: readonly TaskSnapshot[]): void {
    for (const id of this.searchIdsByFile_abyssPrivate.get(path) ?? [])
      this.searchCoordinates_abyssPrivate.delete(id);
    this.searchIdsByFile_abyssPrivate.delete(path);
    const generation = ++this.searchGeneration_abyssPrivate;
    const version = tasks.length > 0 ? generation : null;
    if (version === null) {
      this.searchFiles_abyssPrivate.delete(path);
      this.searchTags_abyssPrivate.delete(path);
    } else {
      this.searchFiles_abyssPrivate.set(path, version);
      this.searchTags_abyssPrivate.set(
        path,
        observedTaskTags(
          tasks.flatMap((root) => [...taskTreeNodes(root)].flatMap(({ node }) => node.tags)),
        ),
      );
    }
    this.publishSearch_abyssPrivate({
      type: 'files',
      generation,
      semanticsRevision: this.searchSemanticsRevision_abyssPrivate,
      files: [{ path, version }],
    });
  }

  private *dependencyAssembly_abyssPrivate(
    catalog: StatusCatalog,
    without?: Parameters<TaskDependencyQueryApi['dependencyEligibility']>[2],
  ): DependencyAssembly {
    const roots: TaskSnapshot[] = [];
    for (const file of this.taskMap_abyssPrivate.values()) {
      for (const root of file) {
        roots.push(root);
        yield;
      }
    }
    // Native stable sort is a measured synchronous limitation, isolated from adjacent batches.
    yield 'boundary';
    roots.sort(stableTaskOrder);
    yield 'boundary';
    function* nodes(): Iterable<TaskNodeSnapshot> {
      for (const root of roots) yield* taskTreeNodes(root);
    }
    return yield* assembleTaskDependencyGraphSteps(
      nodes(),
      (symbol) => catalog.statusForSymbol(symbol),
      without?.without,
    );
  }

  /** Inward readiness operation; callers must recheck generation before using synchronous reads. */
  async prepareDependencies(expectedGeneration: number, signal: AbortSignal): Promise<void> {
    await this.awaitSearchReady_abyssPrivate(signal);
    this.checkSearchGeneration_abyssPrivate(expectedGeneration, signal);
    if (this.dependencyGraph_abyssPrivate !== undefined) return;
    let record = this.dependencyPreparation_abyssPrivate;
    const start = record === undefined;
    if (record === undefined) {
      record = {
        generation: expectedGeneration,
        iterator: this.dependencyAssembly_abyssPrivate(this.statusCatalog_abyssPrivate),
        controller: new AbortController(),
        waiters: new Set(),
        settled: false,
      };
      this.dependencyPreparation_abyssPrivate = record;
    }
    const preparation = record;
    const waiting = new Promise<void>((resolve, reject) => {
      const settle = (error?: TaskSearchError): void => {
        signal.removeEventListener('abort', abort);
        preparation.waiters.delete(settle);
        if (error === undefined) resolve();
        else reject(error);
      };
      const abort = (): void => {
        settle(new TaskSearchError('aborted', 'Dependency preparation cancelled'));
        if (!preparation.settled && preparation.waiters.size === 0)
          this.settleDependencyPreparation_abyssPrivate(preparation);
      };
      preparation.waiters.add(settle);
      signal.addEventListener('abort', abort, { once: true });
    });
    if (start)
      this.driveDependencyPreparation_abyssPrivate(preparation).catch((cause: unknown) => {
        this.failDependencyPreparation_abyssPrivate(preparation, cause);
      });
    await waiting;
  }

  private invalidateDependencies_abyssPrivate(
    error = new TaskSearchError('stale', 'Task generation changed'),
  ): void {
    this.dependencyGraph_abyssPrivate = undefined;
    const record = this.dependencyPreparation_abyssPrivate;
    if (record !== undefined) this.settleDependencyPreparation_abyssPrivate(record, error);
  }

  private settleDependencyPreparation_abyssPrivate(
    record: DependencyPreparation,
    error?: TaskSearchError,
  ): void {
    if (record.settled) return;
    record.settled = true;
    if (this.dependencyPreparation_abyssPrivate === record)
      this.dependencyPreparation_abyssPrivate = undefined;
    const iterator = record.iterator;
    record.iterator = undefined;
    iterator?.return(undefined);
    for (const settle of record.waiters) settle(error);
    // Success and waiter settlement precede cancellation of a suspended scheduler continuation.
    record.controller.abort();
  }

  private advanceDependencyPreparation_abyssPrivate(
    record: DependencyPreparation,
  ): IteratorResult<void | 'boundary', TaskDependencyGraph | undefined> {
    this.checkSearchGeneration_abyssPrivate(record.generation, record.controller.signal);
    if (
      record.settled ||
      this.dependencyPreparation_abyssPrivate !== record ||
      record.iterator === undefined
    )
      throw new TaskSearchError('stale', 'Dependency preparation superseded');
    const step = record.iterator.next();
    if (step.done === true) {
      this.checkSearchGeneration_abyssPrivate(record.generation, record.controller.signal);
      if (step.value === undefined || this.dependencyPreparation_abyssPrivate !== record)
        throw new TaskSearchError('stale', 'Dependency preparation superseded');
      this.dependencyGraph_abyssPrivate = step.value;
      this.settleDependencyPreparation_abyssPrivate(record);
    }
    return step;
  }

  private async driveDependencyPreparation_abyssPrivate(
    record: DependencyPreparation,
  ): Promise<void> {
    while (!record.settled) {
      this.checkSearchGeneration_abyssPrivate(record.generation, record.controller.signal);
      await this.yieldDependencies_abyssPrivate(record.controller.signal);
      if (this.dependencyPreparation_abyssPrivate !== record) return;
      for (let unit = 0; unit < 128; unit++) {
        const step = this.advanceDependencyPreparation_abyssPrivate(record);
        if (step.done === true || step.value === 'boundary') break;
      }
    }
  }

  private yieldDependencies_abyssPrivate(signal: AbortSignal): Promise<void> {
    if (this.options_abyssPrivate.readYield !== undefined)
      return this.options_abyssPrivate.readYield(signal);
    return new Promise<void>((resolve, reject) => {
      const finish = (): void => {
        signal.removeEventListener('abort', abort);
        resolve();
      };
      const timer = window.setTimeout(finish, 0);
      const abort = (): void => {
        window.clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        reject(new TaskSearchError('aborted', 'Dependency preparation cancelled'));
      };
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  private failDependencyPreparation_abyssPrivate(
    record: DependencyPreparation,
    cause: unknown,
  ): TaskSearchError {
    const error =
      cause instanceof TaskSearchError
        ? cause
        : new TaskSearchError('unavailable', 'Dependency preparation failed');
    if (!record.settled) {
      if (error.code === 'unavailable')
        console.error('[abyss-tasks] dependency preparation failed', {
          phase: 'dependency-preparation',
          backend: 'canonical',
          generation: record.generation,
          pathCount: this.taskMap_abyssPrivate.size,
        });
      this.settleDependencyPreparation_abyssPrivate(record, error);
    }
    return error;
  }

  dependencySummary(target: TaskNodeRef): TaskDependencySummary {
    const { activeBlockedByCount, activeBlocksCount } =
      this.currentDependencyGraph_abyssPrivate().dependencies(target);
    return { activeBlockedByCount, activeBlocksCount };
  }

  list(query?: TaskQuery): readonly TaskSnapshot[] {
    const tasks = initialQueryTasks(this.taskMap_abyssPrivate, query);
    const filtered = filterQueryTasks(tasks, query);
    return filtered.map(cloneTaskSnapshot).sort(stableTaskOrder);
  }

  listNodes(query?: TaskQuery): readonly TaskNodeSnapshot[] {
    const statusForSymbol = (symbol: string): TaskSnapshot['status'] =>
      this.statusCatalog_abyssPrivate.statusForSymbol(symbol);
    const roots = filterQueryTasks(
      initialQueryTasks(this.taskMap_abyssPrivate, query),
      query,
      statusForSymbol,
    );
    return enumerateTaskNodes(roots, statusForSymbol);
  }

  dependencies(target: TaskNodeRef): TaskDependencyProjection {
    const projection = this.currentDependencyGraph_abyssPrivate().dependencies(target);
    const roots = new Map<TaskSnapshot, TaskSnapshot>();
    const detach = (task: TaskNodeSnapshot): TaskNodeSnapshot => {
      let root = roots.get(task.root);
      if (root === undefined) {
        root = taskSnapshotWithStatuses(task.root, (symbol) =>
          this.statusCatalog_abyssPrivate.statusForSymbol(symbol),
        );
        roots.set(task.root, root);
      }
      return nodeAtSearchAddress(root, {
        epoch: '',
        version: 0,
        rootId: 0,
        childLines: task.path.map((child) => child.ref.relativeLine),
      });
    };
    return freezeDetached({
      ...projection,
      blockedBy: projection.blockedBy.map((row) => {
        if (row.type === 'resolved') return { ...row, task: detach(row.task) };
        if (row.type === 'ambiguous') return { ...row, candidates: row.candidates.map(detach) };
        return { ...row };
      }),
      blocks: projection.blocks.map((row) => ({ ...row, task: detach(row.task) })),
    });
  }

  async searchEligibility(
    request: TaskSearchEligibilityRequest,
    signal: AbortSignal,
  ): Promise<TaskSearchEligibilityBatch> {
    if (request.addresses.length > 200)
      throw new TaskSearchError('invalid-request', 'Dependency candidate batch too large');
    if (request.addresses.length === 0) {
      this.checkSearchGeneration_abyssPrivate(request.expectedGeneration, signal);
      this.checkSearchCurrent_abyssPrivate(request.current);
      return { generation: request.expectedGeneration, items: [] };
    }
    await this.prepareDependencies(request.expectedGeneration, signal);
    this.checkSearchGeneration_abyssPrivate(request.expectedGeneration, signal);
    this.checkSearchCurrent_abyssPrivate(request.current);
    const items: Array<TaskSearchEligibilityBatch['items'][number]> = [];
    for (const address of request.addresses) {
      this.checkSearchGeneration_abyssPrivate(request.expectedGeneration, signal);
      const root = this.currentSearchRoot_abyssPrivate(address);
      if (root === undefined) throw new TaskSearchError('stale', 'Task changed');
      const candidate = nodeAtSearchAddress(root, address).target;
      const eligibility =
        request.direction === 'blocks'
          ? this.dependencyEligibility(request.current, candidate)
          : this.dependencyEligibility(candidate, request.current);
      items.push({ address: { ...address, childLines: [...address.childLines] }, eligibility });
      await this.yieldDependencies_abyssPrivate(signal);
    }
    this.checkSearchGeneration_abyssPrivate(request.expectedGeneration, signal);
    return { generation: request.expectedGeneration, items };
  }

  private checkSearchCurrent_abyssPrivate(current: TaskNodeRef): void {
    const childLines: number[] = [];
    let target = current;
    while (target.type === 'subtask') {
      childLines.unshift(target.ref.relativeLine);
      target = target.ref.parent;
    }
    const ref = target.ref;
    const root = this.taskMap_abyssPrivate
      .get(ref.filePath)
      ?.find((task) => task.ref.line === ref.line);
    if (root === undefined) throw new TaskSearchError('stale', 'Task changed');
    const borrowed = nodeAtSearchAddress(root, { epoch: '', version: 0, rootId: 0, childLines });
    if (!sameTaskNodeRef(borrowed.target, current))
      throw new TaskSearchError('stale', 'Task changed');
  }

  dependencyEligibility(
    blocker: TaskNodeRef,
    dependent: TaskNodeRef,
    options?: Parameters<TaskDependencyQueryApi['dependencyEligibility']>[2],
  ): TaskDependencyEligibility {
    if (options === undefined)
      return this.currentDependencyGraph_abyssPrivate().eligibility(blocker, dependent);
    const original = options.without;
    const relation = this.currentDependencyGraph_abyssPrivate()
      .dependencies(original.dependent)
      .blockedBy.find((row) => row.dependencyId === original.dependencyId);
    if (
      relation?.type !== 'resolved' ||
      !sameTaskNodeRef(relation.task.target, original.blocker) ||
      !sameTaskNodeRef(blocker, original.dependent) ||
      !sameTaskNodeRef(dependent, original.blocker)
    )
      return { type: 'rejected', reason: 'unavailable' };
    return drainDependencyAssembly(
      this.dependencyAssembly_abyssPrivate(this.statusCatalog_abyssPrivate, options),
    ).eligibility(blocker, dependent);
  }

  private currentDependencyGraph_abyssPrivate(): TaskDependencyGraph {
    if (this.dependencyGraph_abyssPrivate !== undefined) return this.dependencyGraph_abyssPrivate;
    const pending = this.dependencyPreparation_abyssPrivate;
    if (pending !== undefined) {
      try {
        let step = this.advanceDependencyPreparation_abyssPrivate(pending);
        while (step.done !== true) step = this.advanceDependencyPreparation_abyssPrivate(pending);
        if (step.value !== undefined) return step.value;
      } catch (cause) {
        throw this.failDependencyPreparation_abyssPrivate(pending, cause);
      }
    }
    const graph = drainDependencyAssembly(
      this.dependencyAssembly_abyssPrivate(this.statusCatalog_abyssPrivate),
    );
    if (!this.destroyed_abyssPrivate && this.searchFailure_abyssPrivate === undefined)
      this.dependencyGraph_abyssPrivate = graph;
    return graph;
  }

  /** Frozen projections shared by reference; consumers read them and must not mutate them. */
  activeEntries(): readonly TrackedEntry[] {
    return this.timeEntryIndex_abyssPrivate.activeEntries();
  }

  entriesOverlapping(fromMs: number, toMs: number): readonly TrackedEntry[] {
    return this.timeEntryIndex_abyssPrivate.entriesOverlapping(fromMs, toMs);
  }

  fileTotal(filePath: string): TrackedTotal {
    return this.timeEntryIndex_abyssPrivate.fileTotal(filePath);
  }

  forCalendarProjection(dates: readonly LocalDate[]): CalendarProjectionSources {
    const seen = new Set<CalendarTaskSource>();
    for (const date of dates) {
      for (const source of this.calendarDateIndex_abyssPrivate.get(date)) seen.add(source);
    }
    const clonedRoots = new Map<TaskSnapshot, ClonedCalendarRoot>();
    const cloneSource = (source: CalendarTaskSource): CalendarTaskSource =>
      cloneCalendarTaskSource(source, clonedRoots);
    return {
      materialized: [...seen].sort(stableCalendarSourceOrder).map(cloneSource),
      recurringSources: [...this.recurringSourcesByFile_abyssPrivate.values()]
        .flat()
        .sort(stableCalendarSourceOrder)
        .map(cloneSource),
    };
  }

  resolve(ref: TaskRef): TaskResolution {
    const tasks = this.taskMap_abyssPrivate.get(ref.filePath) ?? [];
    const current = tasks.find((task) => task.source.line === ref.line);
    const expectedSource = this.locator_abyssPrivate.exactSource(ref.revision);
    const sourceMatches =
      expectedSource === undefined
        ? []
        : tasks.filter((task) => task.source.originalBlock === expectedSource);
    const matches = tasks.filter((task) => task.ref.revision === ref.revision);
    const directResolution = directRevisionResolution(
      ref,
      current,
      matches,
      this.options_abyssPrivate.refAuthority,
    );
    if (directResolution !== undefined) return directResolution;
    const fileTransition = this.reconciliationTransitions_abyssPrivate.get(ref.filePath);
    const transition = fileTransition?.writable.get(taskReconciliationKey(ref));
    const retained = provenAuthorityResolution(
      ref,
      tasks,
      fileTransition,
      this.options_abyssPrivate.refAuthority,
    );
    if (retained !== undefined) return retained;
    const authorityResolution = authorityAmbiguityResolution(
      this.options_abyssPrivate.refAuthority,
      sourceMatches,
    );
    if (authorityResolution !== undefined) return authorityResolution;
    const rebaseResolution = writableRebaseResolution(
      this.options_abyssPrivate.refAuthority,
      ref,
      matches,
      transition,
    );
    if (rebaseResolution !== undefined) return rebaseResolution;
    const visual = fileTransition?.visual.get(taskReconciliationKey(ref));
    return fallbackTaskResolution({ ref, tasks, current, sourceMatches, visual });
  }

  subscribe(listener: Listener): () => void {
    this.listeners_abyssPrivate.push(listener);
    return () => {
      this.listeners_abyssPrivate = this.listeners_abyssPrivate.filter(
        (candidate) => candidate !== listener,
      );
    };
  }

  subscribeReconciled(listener: (files: readonly string[]) => void): () => void {
    this.reconciledListeners_abyssPrivate.push(listener);
    return () => {
      this.reconciledListeners_abyssPrivate = this.reconciledListeners_abyssPrivate.filter(
        (candidate) => candidate !== listener,
      );
    };
  }

  destroy(): void {
    if (this.destroyed_abyssPrivate) return;
    this.destroyed_abyssPrivate = true;
    this.statistics_abyssPrivate.dispose();
    this.clearIntegrationSources_abyssPrivate();
    this.statisticsReadFailures_abyssPrivate.clear();
    this.taskMap_abyssPrivate.clear();
    this.disposeReadPreparation_abyssPrivate();
    this.publishSearch_abyssPrivate({ type: 'state', state: this.searchState_abyssPrivate() });
    this.searchListeners_abyssPrivate.clear();
    this.searchFiles_abyssPrivate.clear();
    this.searchTags_abyssPrivate.clear();
    this.searchCoordinates_abyssPrivate.clear();
    this.searchIdsByFile_abyssPrivate.clear();
    for (const ref of this.metadataCacheRefs_abyssPrivate)
      this.app_abyssPrivate.metadataCache.offref(ref);
    for (const ref of this.vaultRefs_abyssPrivate) this.app_abyssPrivate.vault.offref(ref);
    this.metadataCacheRefs_abyssPrivate = [];
    this.vaultRefs_abyssPrivate = [];
    this.listeners_abyssPrivate = [];
    this.reconciledListeners_abyssPrivate = [];
    this.pendingFiles_abyssPrivate.clear();
    this.pendingReconciledFiles_abyssPrivate.clear();
    this.fileLifecycles_abyssPrivate = new WeakMap();
    this.pendingReads_abyssPrivate.clear();
    this.fileGenerations_abyssPrivate.clear();
    this.committedContents_abyssPrivate.clear();
    this.reconciliationTransitions_abyssPrivate.clear();
    this.options_abyssPrivate.refAuthority?.clear();
    this.calendarDateIndex_abyssPrivate.clear();
    this.timeEntryIndex_abyssPrivate.clear();
    this.recurringSourcesByFile_abyssPrivate.clear();
  }

  private disposeReadPreparation_abyssPrivate(): void {
    this.integrationReadState_abyssPrivate.dispose();
    this.initialInstallQueue_abyssPrivate?.controller.abort();
    this.invalidateDependencies_abyssPrivate(
      new TaskSearchError('disposed', 'Task index disposed'),
    );
  }

  private async loadFile_abyssPrivate(
    file: TFile,
    path: string,
    observedFile = false,
    rename?: PendingOccurrenceRename,
  ): Promise<boolean> {
    const observation = this.observe_abyssPrivate(file, path);
    if (observation == null) return false;
    this.beginIntegrationObservation_abyssPrivate(observation);
    let cache: CachedMetadata | null;
    try {
      cache = this.app_abyssPrivate.metadataCache.getFileCache(file);
    } catch (error) {
      this.settleIntegrationObservation_abyssPrivate(observation, false);
      throw error;
    }
    const queue = this.initialInstallQueue_abyssPrivate;
    const read = this.loadParsedFile_abyssPrivate(
      observation,
      cache,
      { observedFile, rename },
      queue,
    );
    if (queue !== undefined) {
      // Keep acquisition ownership separate from event-read barriers: a policy refresh
      // must not wait for unrelated bootstrap I/O, but readiness must join its queued reads.
      queue.reads.add(read);
      const release = (): void => {
        queue.reads.delete(read);
      };
      read.then(release, release);
    }
    return read;
  }

  private commitEmptyObservation_abyssPrivate(observation: FileObservation): boolean {
    if (!this.isCurrent_abyssPrivate(observation)) return false;
    this.replaceFile_abyssPrivate(observation.path, [], [], { advanceGenerationOnUnchanged: true });
    return true;
  }

  private async loadParsedFile_abyssPrivate(
    observation: FileObservation,
    cache: CachedMetadata | null,
    options: {
      readonly observedFile: boolean;
      readonly rename: PendingOccurrenceRename | undefined;
    },
    queue: InitialInstallQueue | undefined,
  ): Promise<boolean> {
    const committed = {
      content: this.committedContents_abyssPrivate.get(observation.path),
      source: this.acceptedStatisticsSources_abyssPrivate.get(observation.path),
      meaning: this.integrationReadState_abyssPrivate.capture(),
    };
    let accept: () => boolean;
    try {
      const content = await readVaultText(this.app_abyssPrivate.vault, observation.file, 'cached');
      if (
        !this.isCurrent_abyssPrivate(observation) ||
        !sameNoteFileStamp(observation.stamp, observation.file.stat)
      )
        return false;
      const verified = this.observationNeedsVerification_abyssPrivate(observation, content);
      if (verified && !(await this.observationMatchesVault_abyssPrivate(observation, content)))
        return false;
      if (!this.isCurrent_abyssPrivate(observation)) return false;
      accept = () => {
        if (
          !this.isCurrent_abyssPrivate(observation) ||
          !sameNoteFileStamp(observation.stamp, observation.file.stat)
        )
          return false;
        try {
          const prior = this.acceptedStatisticsSources_abyssPrivate.get(observation.path);
          return this.installLoadedObservation_abyssPrivate(observation, content, cache, {
            ...options,
            projectVerified: verified || prior?.projectVerified !== false,
          });
        } catch (error) {
          return this.failedStatisticsObservation_abyssPrivate(
            observation,
            'projection-failed',
            error,
          );
        }
      };
    } catch (error) {
      accept =
        (await this.recoverCachedCommit_abyssPrivate(observation, error, committed)) ??
        (() => this.failedStatisticsObservation_abyssPrivate(observation, 'read-failed', error));
    }
    // Scheduler errors belong to initialization, never to an accepted empty source observation.
    return queue === undefined ? accept() : this.queueInitialAcceptance_abyssPrivate(queue, accept);
  }

  private async recoverCachedCommit_abyssPrivate(
    observation: FileObservation,
    error: unknown,
    basis: {
      readonly content: string | undefined;
      readonly source: AcceptedStatisticsSource | undefined;
      readonly meaning: TaskReadObservation;
    },
  ): Promise<(() => boolean) | undefined> {
    if (
      !(error instanceof NoteSourceChangedError) ||
      error.reason !== 'contrary-text' ||
      basis.content === undefined ||
      basis.source === undefined
    )
      return undefined;
    const current = (): boolean =>
      this.isCurrent_abyssPrivate(observation) &&
      this.reconciliationReadCurrent_abyssPrivate(observation, basis.meaning) &&
      this.committedContents_abyssPrivate.get(observation.path) === basis.content &&
      this.acceptedStatisticsSources_abyssPrivate.get(observation.path) === basis.source;
    if (!current()) return undefined;
    const verified = await this.verifyCommittedContent_abyssPrivate(observation, basis.content);
    if (verified !== 'observed' || !current()) return undefined;
    return () => {
      if (current())
        this.settleIntegrationObservation_abyssPrivate(
          observation,
          this.hasCommittedCoverage_abyssPrivate(observation.path),
        );
      return false;
    };
  }

  private installLoadedObservation_abyssPrivate(
    observation: FileObservation,
    content: string,
    cache: CachedMetadata | null,
    options: {
      readonly observedFile: boolean;
      readonly rename: PendingOccurrenceRename | undefined;
      readonly projectVerified: boolean;
    },
  ): boolean {
    const { observedFile, rename, projectVerified } = options;
    if (
      this.options_abyssPrivate.refAuthority?.deferObservation(observation.path, content) === true
    )
      return false;
    const prepared = this.prepareObservation_abyssPrivate(observation.path, content, cache, {
      stamp: observation.stamp,
      projectVerified,
    });
    let authority: TaskRefAuthorityObservation | undefined;
    const excluded = this.excludeSource_abyssPrivate?.(prepared.metadata) === true;
    if (excluded) this.options_abyssPrivate.refAuthority?.discard(observation.path);
    const tasks = excluded
      ? []
      : this.parseFile_abyssPrivate({
          filePath: observation.path,
          content,
          cache: prepared.cache,
          allocateSuccessor: true,
          observedFile,
          captureAuthorityTransitions: (value) => {
            authority = value;
          },
        });
    this.acceptInstallation_abyssPrivate(
      this.renameAcceptancePaths_abyssPrivate(observation.path, rename),
      () => {
        this.replaceFile_abyssPrivate(observation.path, tasks, authority?.transitions, {
          advanceGenerationOnUnchanged: true,
          source: { file: observation.file, content },
        });
        if (authority?.restored === true || (authority?.revokedRevisions?.length ?? 0) > 0)
          this.reconciliationTransitions_abyssPrivate.delete(observation.path);
        this.acceptStatisticsSource_abyssPrivate(observation.path, content, prepared, tasks);
        this.settleIntegrationObservation_abyssPrivate(observation, true);
      },
      () => [authority],
      this.confirmedRenameInstallation_abyssPrivate(content, rename),
    );
    if (rename !== undefined) rename.settled = true;
    return true;
  }

  private renameAcceptancePaths_abyssPrivate(
    path: string,
    rename: PendingOccurrenceRename | undefined,
  ): readonly string[] {
    return rename === undefined ? [path] : [rename.proof.oldPath, path];
  }

  private confirmedRenameInstallation_abyssPrivate(
    content: string,
    rename: PendingOccurrenceRename | undefined,
  ): OccurrenceInstallation | undefined {
    return rename === undefined
      ? undefined
      : {
          before: rename.before,
          ...(content === rename.proof.content ? { rename: rename.proof } : {}),
        };
  }

  private failedStatisticsObservation_abyssPrivate(
    observation: FileObservation,
    reason: TaskStatisticsSourceIssue['reason'],
    error: unknown,
  ): boolean {
    if (!this.isCurrent_abyssPrivate(observation)) return false;
    this.settleIntegrationObservation_abyssPrivate(observation, false);
    this.recordStatisticsFailure_abyssPrivate(observation.path, reason, error);
    return this.commitEmptyObservation_abyssPrivate(observation);
  }

  private recordStatisticsFailure_abyssPrivate(
    path: string,
    reason: TaskStatisticsSourceIssue['reason'],
    error: unknown,
  ): void {
    this.statisticsReadFailures_abyssPrivate.set(path, { reason, error });
    this.statistics_abyssPrivate.update(path);
    if (
      this.statistics_abyssPrivate.active &&
      this.statisticsSource_abyssPrivate(path) !== undefined
    )
      console.error('[abyss-tasks] statistics source acquisition failed', { path, reason, error });
  }

  private cacheWithFrontmatter_abyssPrivate(
    content: string,
    cache: CachedMetadata | null | undefined,
    authoredFrontmatter: Record<string, unknown> | undefined,
  ): CachedMetadata {
    const selected = cacheWithContentFallback(content, cache);
    const frontmatter = selected.frontmatter ?? authoredFrontmatter;
    return frontmatter === undefined ? selected : { ...selected, frontmatter };
  }

  private prepareObservation_abyssPrivate(
    filePath: string,
    content: string,
    cache: CachedMetadata | null | undefined,
    proof: Pick<PreparedObservation, 'stamp' | 'projectVerified' | 'structureVerified'>,
  ): PreparedObservation {
    const source = inspectTaskSourceMetadata(filePath, content);
    return {
      ...proof,
      cache: this.cacheWithFrontmatter_abyssPrivate(
        content,
        cache,
        frontmatterFromContent(content),
      ),
      ...source,
    };
  }

  private statisticsKey_abyssPrivate(path: string): string {
    return `${this.acceptedStatisticsSources_abyssPrivate.get(path)?.revision ?? 0}:${this.statisticsCatalogRevision_abyssPrivate}:${this.statisticsPolicyRevision_abyssPrivate}`;
  }

  private statisticsKind_abyssPrivate(
    metadata: TaskSourceMetadata,
  ): 'live' | 'archive' | undefined {
    const policy = this.options_abyssPrivate.statisticsFileKind;
    if (policy !== undefined) return policy(metadata.filePath, metadata.tags, metadata.frontmatter);
    return this.excludeSource_abyssPrivate?.(metadata) === true ? undefined : 'live';
  }

  private statisticsSource_abyssPrivate(path: string): StatisticsProjectionInput | undefined {
    const accepted = this.acceptedStatisticsSources_abyssPrivate.get(path);
    const metadata = accepted?.metadata ?? { filePath: path, tags: [], frontmatter: {} };
    const kind = this.statisticsKind_abyssPrivate(metadata);
    if (kind === undefined) return undefined;
    return {
      path,
      kind,
      key: `${accepted?.revision ?? 0}:${this.statisticsCatalogRevision_abyssPrivate}:${kind}`,
      generationKey: this.statisticsKey_abyssPrivate(path),
      content: accepted?.content,
      roots:
        accepted === undefined
          ? undefined
          : (current) => this.statisticsRoots_abyssPrivate(path, kind, accepted, current),
      sourceIssue: this.statisticsReadFailures_abyssPrivate.get(path)?.reason,
      statusCatalog: this.statusCatalog_abyssPrivate,
    };
  }

  private statisticsRoots_abyssPrivate(
    path: string,
    kind: 'live' | 'archive',
    accepted: AcceptedStatisticsSource,
    current: () => boolean,
  ): readonly TaskSnapshot[] | Promise<readonly TaskSnapshot[]> {
    if (kind === 'live') return accepted.tasks;
    return this.parseStatisticsArchive_abyssPrivate(path, accepted, current);
  }

  private async parseStatisticsArchive_abyssPrivate(
    path: string,
    accepted: AcceptedStatisticsSource,
    current: () => boolean,
  ): Promise<readonly TaskSnapshot[]> {
    const context = await this.createStatisticsParseContext_abyssPrivate(path, accepted, current);
    if (context === undefined) return [];
    const snapshots: TaskSnapshot[] = [];
    const steps = this.statisticsSnapshotSteps_abyssPrivate(accepted, context, snapshots);
    let work = 0;
    const iterator = steps[Symbol.iterator]();
    while (current()) {
      if (iterator.next().done === true) break;
      work += 1;
      if (work >= 1000) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
        work = 0;
      }
    }
    return current() ? snapshots.sort(stableTaskOrder) : [];
  }

  private *statisticsSnapshotSteps_abyssPrivate(
    accepted: AcceptedStatisticsSource,
    context: FileParseContext,
    snapshots: TaskSnapshot[],
  ): Generator<void> {
    for (const item of accepted.cache.listItems ?? []) {
      const projection = this.rootSnapshotProjection_abyssPrivate(item, context);
      if (projection !== undefined) {
        const snapshot = yield* projectTaskSnapshotSteps(projection);
        if (snapshot !== undefined) snapshots.push(snapshot);
      }
      yield;
    }
  }

  private acceptStatisticsSource_abyssPrivate(
    path: string,
    content: string,
    prepared: PreparedObservation,
    tasks: readonly TaskSnapshot[],
  ): void {
    const { cache, metadata, projectVerified } = prepared;
    const frontmatterSignature = JSON.stringify([cache.frontmatter]);
    const prior = this.acceptedStatisticsSources_abyssPrivate.get(path);
    const currentFile = this.app_abyssPrivate.vault.getAbstractFileByPath(path);
    const fileIdentity = currentFile instanceof TFile ? currentFile : undefined;
    if (prior === undefined) {
      this.integrationPaths_abyssPrivate.push(path);
      this.integrationPaths_abyssPrivate.sort((left, right) => {
        if (left === right) return 0;
        return left < right ? -1 : 1;
      });
    }
    const changed =
      prior?.content !== content ||
      prior.frontmatterSignature !== frontmatterSignature ||
      !sameTaskSnapshots(prior.tasks, tasks);
    const integrationScopeRevision = this.integrationReadState_abyssPrivate.capture().scopeRevision;
    if (
      changed ||
      !sameAcceptedObservation(prior, fileIdentity, prepared, integrationScopeRevision)
    ) {
      this.acceptedStatisticsSources_abyssPrivate.set(path, {
        structureVerified: prepared.structureVerified === true,
        projectVerified,
        stamp: prepared.stamp,
        fileIdentity,
        integrationScopeRevision,
        content,
        cache,
        tasks,
        frontmatterSignature,
        revision: changed ? ++this.statisticsSourceRevision_abyssPrivate : prior.revision,
        metadata,
        validFrontmatter: prepared.validFrontmatter,
      });
    }
    this.statisticsReadFailures_abyssPrivate.delete(path);
    this.statistics_abyssPrivate.update(path);
  }

  private parseFile_abyssPrivate(input: ParseFileInput): readonly TaskSnapshot[] {
    const { cache } = input;
    const overrides =
      input.noAuthority === true ? [] : this.observeAuthorityTransition_abyssPrivate(input);
    if (cache.listItems == null) return [];
    const context = this.createParseContext_abyssPrivate(input, overrides);
    const snapshots: TaskSnapshot[] = [];
    for (const item of cache.listItems) {
      const snapshot = this.parseRootItem_abyssPrivate(item, context);
      if (snapshot != null) snapshots.push(snapshot);
    }
    return snapshots.sort(stableTaskOrder);
  }

  private observeAuthorityTransition_abyssPrivate(
    input: ParseFileInput,
  ): readonly RootRevisionOverride[] {
    const authorityObservation = this.options_abyssPrivate.refAuthority?.observeTransition(
      input.filePath,
      input.content,
    );
    const overrides = authorityObservation?.roots ?? [];
    if (authorityObservation != null) {
      input.captureAuthorityTransitions?.(authorityObservation);
    }
    return overrides;
  }

  private createParseContext_abyssPrivate(
    input: ParseFileInput,
    overrides: readonly RootRevisionOverride[],
  ): FileParseContext {
    const blocks = new Map(
      this.blockEditor_abyssPrivate
        .rootBlocks(input.content)
        .map((block) => [block.line, block] as const),
    );
    return this.assembleParseContext_abyssPrivate(
      input,
      overrides,
      blocks,
      metadataItemsByLine(input.cache.listItems ?? []),
    );
  }

  private assembleParseContext_abyssPrivate(
    input: ParseFileInput,
    overrides: readonly RootRevisionOverride[],
    blockByLine: ReadonlyMap<number, TaskRootBlock>,
    itemByLine: ReadonlyMap<number, MetadataListItem>,
  ): FileParseContext {
    const { filePath, content, cache } = input;
    // Preserve raw CRLF lines for legacy consumers; the block editor owns exact revision bytes.
    const lines = content.split('\n');
    const sourceCounts =
      input.noAuthority === true
        ? new Map<string, number>()
        : countBlockSources(blockByLine.values());
    const priorTasks =
      input.noAuthority === true ? [] : (this.taskMap_abyssPrivate.get(filePath) ?? []);
    return {
      filePath,
      lines,
      blockByLine,
      sourceCounts,
      codec: new TaskMarkdownCodec(this.statusCatalog_abyssPrivate),
      presentation: taskPresentation(cache.frontmatter),
      itemByLine,
      offsetAt: this.options_abyssPrivate.timeZoneOffsetAt ?? deviceOffsetAt,
      noAuthority: input.noAuthority === true,
      revision: {
        overrides: new Map(overrides.map((override) => [override.line, override] as const)),
        priorByLine: new Map(priorTasks.map((task) => [task.source.line, task] as const)),
        priorBySource: priorTasksBySource(priorTasks),
        currentSourceCounts: sourceCounts,
        currentByLine: blockByLine,
        allocateSuccessor: input.allocateSuccessor ?? false,
        observedFile: input.observedFile ?? false,
      },
    };
  }

  private async createStatisticsParseContext_abyssPrivate(
    path: string,
    accepted: AcceptedStatisticsSource,
    current: () => boolean,
  ): Promise<FileParseContext | undefined> {
    const blockByLine = new Map<number, TaskRootBlock>();
    const itemByLine = new Map<number, MetadataListItem>();
    const steps = this.statisticsContextSteps_abyssPrivate(accepted, blockByLine, itemByLine);
    let work = 0;
    const iterator = steps[Symbol.iterator]();
    while (iterator.next().done !== true) {
      if (!current()) return undefined;
      work += 1;
      if (work >= 1000) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
        work = 0;
      }
    }
    if (!current()) return undefined;
    return this.assembleParseContext_abyssPrivate(
      { filePath: path, content: accepted.content, cache: accepted.cache, noAuthority: true },
      [],
      blockByLine,
      itemByLine,
    );
  }

  private *statisticsContextSteps_abyssPrivate(
    accepted: AcceptedStatisticsSource,
    blocks: Map<number, TaskRootBlock>,
    items: Map<number, MetadataListItem>,
  ): Generator<void> {
    for (const block of this.blockEditor_abyssPrivate.rootBlockSteps(accepted.content)) {
      if (block !== undefined) blocks.set(block.line, block);
      yield;
    }
    for (const item of accepted.cache.listItems ?? []) {
      items.set(item.position.start.line, item);
      yield;
    }
  }

  private parseRootItem_abyssPrivate(
    item: MetadataListItem,
    context: FileParseContext,
  ): TaskSnapshot | undefined {
    const projection = this.rootSnapshotProjection_abyssPrivate(item, context);
    return projection === undefined ? undefined : projectTaskSnapshot(projection);
  }

  private rootSnapshotProjection_abyssPrivate(
    item: MetadataListItem,
    context: FileParseContext,
  ): TaskSnapshotProjection | undefined {
    if (item.task === undefined || hasTaskAncestor(item, context.itemByLine)) return undefined;
    const line = item.position.start.line;
    const originalMarkdown = context.lines[line] ?? '';
    const parsedRoot = context.codec.parseLine(originalMarkdown, {
      filePath: context.filePath,
      line,
    });
    if (parsedRoot == null) return undefined;
    const exactBlock = context.blockByLine.get(line)?.source ?? originalMarkdown;
    const ref: TaskRef = {
      filePath: context.filePath,
      line,
      revision: context.noAuthority
        ? `statistics:${exactBlock}`
        : this.reconciledRevision_abyssPrivate({
            ...context.revision,
            line,
            source: exactBlock,
            sourceCount: context.sourceCounts.get(exactBlock) ?? 1,
          }),
    };
    return {
      codec: context.codec,
      parsedRoot,
      statusCatalog: this.statusCatalog_abyssPrivate,
      filePath: context.filePath,
      lines: context.lines,
      line,
      exactBlock,
      ref,
      presentation: context.presentation,
      offsetAt: context.offsetAt,
    };
  }

  /** Pure infrastructure collaborator used by the repository for immediate command outcomes. */
  snapshotsFromContent(filePath: string, content: string): readonly TaskSnapshot[] {
    return this.previewContent(filePath, content);
  }

  currentRoots(filePath: string): readonly RootRevisionOverride[] {
    return (this.taskMap_abyssPrivate.get(filePath) ?? []).map((root) => ({
      line: root.source.line,
      source: root.source.originalBlock,
      revision: root.ref.revision,
    }));
  }

  currentRoot(
    filePath: string,
    line: number,
    source: string,
    sourceLines?: readonly number[],
  ): TaskRef | undefined {
    const lookup = this.currentRootLookup_abyssPrivate(filePath);
    const sourceMatches = lookup.sources.get(source) ?? [];
    if (mismatchedDuplicatePopulation(sourceMatches, sourceLines)) return undefined;
    const hinted = lookup.lines.get(line);
    if (hinted?.source.originalBlock === source) return { ...hinted.ref };
    if (sourceMatches.length > 1) return undefined;
    const current = sourceMatches[0] ?? hinted;
    return current != null ? { ...current.ref } : undefined;
  }

  private currentRootLookup_abyssPrivate(path: string): CurrentRootLookup {
    // Keyed source/ref fields are readonly; installation, removal and disposal retire this view.
    const cached = this.currentRootLookups_abyssPrivate.get(path);
    if (cached !== undefined) return cached;
    const tasks = this.taskMap_abyssPrivate.get(path) ?? [];
    const sources = priorTasksBySource(tasks),
      lines = new Map<number, TaskSnapshot>();
    for (const root of tasks) {
      if (!lines.has(root.source.line)) lines.set(root.source.line, root);
    }
    const lookup = { sources, lines };
    if (this.taskMap_abyssPrivate.has(path)) this.currentRootLookups_abyssPrivate.set(path, lookup);
    return lookup;
  }

  retainsCommittedSource(path: string, file: object, content: string): boolean {
    return (
      file instanceof TFile &&
      this.isFileAt_abyssPrivate(file, path) &&
      !this.integrationReadState_abyssPrivate.isUnsettled(path, file) &&
      sameAcceptedContent(this.acceptedStatisticsSources_abyssPrivate.get(path), file, content)
    );
  }

  captureRejectedSourceInvalidation(
    filePath: string,
    file: object,
    expectedContent?: string,
  ): () => void {
    if (!(file instanceof TFile)) return () => undefined;
    const observation = this.integrationCurrentObservations_abyssPrivate.get(file);
    const source = this.acceptedStatisticsSources_abyssPrivate.get(filePath);
    if (expectedContent !== undefined && source?.content !== expectedContent)
      return () => undefined;
    return () => {
      if (
        observation === undefined ||
        source?.fileIdentity !== file ||
        !this.isCurrent_abyssPrivate(observation) ||
        this.acceptedStatisticsSources_abyssPrivate.get(filePath) !== source
      )
        return;
      this.invalidateRejectedSource_abyssPrivate(filePath, observation);
    };
  }

  private invalidateRejectedSource_abyssPrivate(path: string, observation: FileObservation): void {
    const before = this.taskMap_abyssPrivate.get(path) ?? [];
    const source = this.acceptedStatisticsSources_abyssPrivate.get(path);
    if (source !== undefined) source.projectVerified = false;
    // Remove speculative revision reuse, but never publish these bytes as an accepted empty note.
    this.installFileTasks_abyssPrivate(path, []);
    this.reconciliationTransitions_abyssPrivate.delete(path);
    this.beginIntegrationObservation_abyssPrivate(observation);
    this.settleIntegrationObservation_abyssPrivate(observation, false);
    if (this.occurrencesActive_abyssPrivate)
      this.integrationReadState_abyssPrivate.accepted({
        sources: [],
        paths: [path],
        before,
        after: [],
        witnesses: [],
        restored: false,
        invalidated: reconcileOccurrenceWitnesses(before, [], [], new Set()).invalidated,
      });
    this.queueChanged_abyssPrivate(path);
  }

  authoritySuccessor(consumed: TaskRef): TaskRef | undefined {
    const transition = this.reconciliationTransitions_abyssPrivate
      .get(consumed.filePath)
      ?.writable.get(taskReconciliationKey(consumed));
    return transition?.evidence === 'authority-transition'
      ? { ...transition.current.ref }
      : undefined;
  }

  discardAuthoritySuccessor(consumed: TaskRef): void {
    const transitions = this.reconciliationTransitions_abyssPrivate.get(consumed.filePath);
    const key = taskReconciliationKey(consumed);
    if (transitions?.writable.get(key)?.evidence !== 'authority-transition') return;
    const writable = new Map(transitions.writable);
    writable.delete(key);
    this.reconciliationTransitions_abyssPrivate.set(consumed.filePath, {
      ...transitions,
      writable,
    });
  }

  previewContent(filePath: string, content: string): readonly TaskSnapshot[] {
    const cache = this.cacheWithFrontmatter_abyssPrivate(
      content,
      null,
      frontmatterFromContent(content),
    );
    return this.parseFile_abyssPrivate({
      filePath,
      content,
      cache,
    });
  }

  /** Installs authoritative content after an atomic repository transition. */
  installCommittedContent(filePath: string, content: string): readonly TaskSnapshot[] {
    return this.installCommittedBatch(new Map([[filePath, content]]), () => undefined);
  }

  installCommittedBatch(
    contents: ReadonlyMap<string, string>,
    prove: (roots: readonly TaskSnapshot[]) => void,
  ): readonly TaskSnapshot[] {
    const roots: TaskSnapshot[] = [];
    const authorities: Array<TaskRefAuthorityObservation | undefined> = [];
    this.acceptInstallation_abyssPrivate(
      [...contents.keys()],
      () => {
        const acquisitions = new Map<string, FileObservation>();
        for (const filePath of contents.keys()) {
          this.invalidatePendingRead_abyssPrivate(filePath);
          const file = this.app_abyssPrivate.vault.getAbstractFileByPath(filePath);
          const observation =
            file instanceof TFile ? this.observe_abyssPrivate(file, filePath) : undefined;
          if (observation !== undefined) {
            this.beginIntegrationObservation_abyssPrivate(observation);
            acquisitions.set(filePath, observation);
          }
        }
        const prepared = [...contents].map(([filePath, content]) => {
          let authority: TaskRefAuthorityObservation | undefined;
          const observation = this.prepareObservation_abyssPrivate(filePath, content, null, {
            stamp: acquisitions.get(filePath)?.stamp,
            projectVerified: true,
          });
          const rawTasks = this.parseFile_abyssPrivate({
            filePath,
            content,
            cache: observation.cache,
            allocateSuccessor: true,
            captureAuthorityTransitions: (value) => {
              authority = value;
            },
            observedFile: this.fileGenerations_abyssPrivate.has(filePath),
          });
          const tasks =
            this.excludeSource_abyssPrivate?.(observation.metadata) === true ? [] : rawTasks;
          authorities.push(authority);
          roots.push(...tasks);
          return () => {
            this.committedContents_abyssPrivate.set(filePath, content);
            const acquisition = acquisitions.get(filePath);
            if (
              this.replaceFile_abyssPrivate(filePath, tasks, authority?.transitions, {
                source: reconciliationSource(acquisition, content),
              })
            )
              this.queueChanged_abyssPrivate(filePath);
            if (authority?.restored === true || (authority?.revokedRevisions?.length ?? 0) > 0)
              this.reconciliationTransitions_abyssPrivate.delete(filePath);
            this.acceptStatisticsSource_abyssPrivate(filePath, content, observation, tasks);
            if (acquisition !== undefined)
              this.settleIntegrationObservation_abyssPrivate(acquisition, true);
          };
        });
        prove(roots);
        for (const install of prepared) install();
      },
      () => authorities,
    );
    return roots.map(cloneTaskSnapshot);
  }

  /** One synchronous boundary for installed roots, semantic evidence, and source settlement. */
  private acceptInstallation_abyssPrivate(
    paths: readonly string[],
    install: () => void,
    observations: () => ReadonlyArray<TaskRefAuthorityObservation | undefined> = () => [],
    occurrence?: OccurrenceInstallation,
  ): void {
    const active = this.occurrencesActive_abyssPrivate;
    const before = this.occurrencePredecessors_abyssPrivate(paths, occurrence);
    const priorAcquisitions = this.acceptedAcquisitions_abyssPrivate(active ? paths : []);
    const priorOwners = new Map(
      (active ? paths : []).map((path) => [
        path,
        this.acceptedStatisticsSources_abyssPrivate.get(path)?.fileIdentity,
      ]),
    );
    if (occurrence?.rename !== undefined)
      priorOwners.set(occurrence.rename.oldPath, occurrence.rename.file);
    const release = this.statistics_abyssPrivate.hold();
    let installed = false;
    this.acceptedInstallDepth_abyssPrivate += 1;
    try {
      this.integrationReadState_abyssPrivate.batch(
        () => {
          install();
          installed = true;
        },
        () => {
          if (!active || !installed || occurrence?.defer === true) return;
          this.publishAcceptedInstallation_abyssPrivate(paths, before, observations(), {
            acquisitions: priorAcquisitions,
            owners: priorOwners,
            ...(occurrence?.rename === undefined ? {} : { rename: occurrence.rename }),
          });
        },
      );
    } finally {
      this.acceptedInstallDepth_abyssPrivate -= 1;
      release();
      if (this.acceptedInstallDepth_abyssPrivate === 0) {
        for (const publish of this.acceptedPublications_abyssPrivate.splice(0)) publish();
      }
    }
  }

  private occurrencePredecessors_abyssPrivate(
    paths: readonly string[],
    occurrence?: OccurrenceInstallation,
  ): readonly TaskSnapshot[] {
    if (!this.occurrencesActive_abyssPrivate) return [];
    return [
      ...(occurrence?.before ?? []),
      ...paths.flatMap((path) => this.taskMap_abyssPrivate.get(path) ?? []),
    ];
  }

  private acceptedAcquisitions_abyssPrivate(paths: readonly string[]): ReadonlyMap<string, object> {
    const acquisitions = new Map<string, object>();
    for (const path of paths) {
      const file = this.app_abyssPrivate.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) continue;
      const acquisition = this.integrationReadState_abyssPrivate.currentAcquisition(path, file);
      if (acquisition !== undefined) acquisitions.set(path, acquisition);
    }
    return acquisitions;
  }

  private acceptedSources_abyssPrivate(
    paths: readonly string[],
    priorAcquisitions: ReadonlyMap<string, object>,
  ): readonly TaskAcceptedSourceEvidence[] {
    const sources: TaskAcceptedSourceEvidence[] = [];
    for (const path of paths) {
      const source = this.acceptedStatisticsSources_abyssPrivate.get(path);
      if (source?.fileIdentity === undefined || !this.integrationSourceCurrent_abyssPrivate(path))
        continue;
      const current = this.integrationReadState_abyssPrivate.currentAcquisition(
        path,
        source.fileIdentity,
      );
      const settled = !this.integrationReadState_abyssPrivate.isUnsettled(
        path,
        source.fileIdentity,
      );
      const acquisitions = [priorAcquisitions.get(path), current].filter(
        (value): value is object => value !== undefined,
      );
      sources.push(
        Object.freeze({
          filePath: path,
          fileIdentity: source.fileIdentity,
          content: source.content,
          settledAcquisitions: Object.freeze(
            settled
              ? [
                  ...new Set([
                    ...acquisitions,
                    ...this.integrationReadState_abyssPrivate.takeSettledAcquisitions(
                      path,
                      source.fileIdentity,
                    ),
                  ]),
                ]
              : [],
          ),
        }),
      );
    }
    return Object.freeze(sources);
  }

  private publishAcceptedInstallation_abyssPrivate(
    paths: readonly string[],
    before: readonly TaskSnapshot[],
    evidence: ReadonlyArray<TaskRefAuthorityObservation | undefined>,
    prior: {
      readonly acquisitions: ReadonlyMap<string, object>;
      readonly owners: ReadonlyMap<string, object | undefined>;
      readonly rename?: OccurrenceRenameProof;
    },
  ): void {
    const after = paths.flatMap((path) => this.taskMap_abyssPrivate.get(path) ?? []);
    const restored = evidence.some((value) => value?.restored === true);
    const operation = evidence[0]?.operation;
    const sameOperation = evidence.every((value) => value?.operation === operation);
    const candidates: TaskOccurrenceWitness[] =
      !restored && sameOperation ? evidence.flatMap((value) => value?.occurrences ?? []) : [];
    const replacedPaths = new Set(
      paths.filter(
        (path) =>
          prior.owners.get(path) !==
          this.acceptedStatisticsSources_abyssPrivate.get(path)?.fileIdentity,
      ),
    );
    if (!restored) {
      candidates.push(
        ...this.relocatedOccurrences_abyssPrivate(before, after, evidence, replacedPaths),
      );
      const rename = prior.rename;
      if (rename !== undefined && this.confirmedRenameOwner_abyssPrivate(rename, prior.owners)) {
        replacedPaths.delete(rename.oldPath);
        candidates.push(...this.renamedOccurrences_abyssPrivate(before, after, rename));
      }
    }
    const revoked = new Set(evidence.flatMap((value) => value?.revokedRevisions ?? []));
    const semantics = reconcileOccurrenceWitnesses(
      before,
      after,
      candidates.filter(
        (witness) => witness.kind === 'created' || !revoked.has(witness.before.rootRevision),
      ),
      replacedPaths,
    );
    this.integrationReadState_abyssPrivate.accepted(
      Object.freeze({
        sources: this.acceptedSources_abyssPrivate(paths, prior.acquisitions),
        paths: Object.freeze([...paths]),
        before: Object.freeze(before),
        after: Object.freeze(after),
        ...semantics,
        restored,
        ...(sameOperation && operation !== undefined ? { operation } : {}),
      }),
    );
  }

  private confirmedRenameOwner_abyssPrivate(
    rename: OccurrenceRenameProof,
    owners: ReadonlyMap<string, object | undefined>,
  ): boolean {
    const source = this.acceptedStatisticsSources_abyssPrivate.get(rename.newPath);
    return (
      owners.get(rename.oldPath) === rename.file &&
      source?.fileIdentity === rename.file &&
      source.content === rename.content
    );
  }

  private renamedOccurrences_abyssPrivate(
    before: readonly TaskSnapshot[],
    after: readonly TaskSnapshot[],
    rename: OccurrenceRenameProof,
  ): readonly TaskOccurrenceWitness[] {
    return before
      .filter((root) => root.source.filePath === rename.oldPath)
      .flatMap((old) => {
        const current = after.find(
          (root) =>
            root.source.filePath === rename.newPath &&
            root.source.line === old.source.line &&
            root.source.originalBlock === old.source.originalBlock,
        );
        return current === undefined
          ? []
          : this.unchangedRootOccurrences_abyssPrivate(old, current);
      });
  }

  private unchangedRootOccurrences_abyssPrivate(
    before: TaskSnapshot,
    after: TaskSnapshot,
  ): readonly TaskOccurrenceWitness[] {
    return editedOccurrenceWitnesses(
      before.ref,
      after.ref,
      [...taskTreeNodes(before)].map((node) => {
        const offset = taskNodeSourceLine(node.target) - before.source.line;
        return { beforeOffset: offset, afterOffset: offset };
      }),
    );
  }

  private relocatedOccurrences_abyssPrivate(
    before: readonly TaskSnapshot[],
    after: readonly TaskSnapshot[],
    evidence: ReadonlyArray<TaskRefAuthorityObservation | undefined>,
    replacedPaths: ReadonlySet<string>,
  ): readonly TaskOccurrenceWitness[] {
    const witnesses: TaskOccurrenceWitness[] = [];
    const staged = new Set(
      evidence.flatMap(
        (value) => value?.transitions.map((transition) => transition.previousRevision) ?? [],
      ),
    );
    for (const path of new Set(before.map((root) => root.source.filePath))) {
      if (replacedPaths.has(path)) continue;
      const transitions = reconcileRootTransitions(
        before.filter((root) => root.source.filePath === path),
        after.filter((root) => root.source.filePath === path),
      );
      witnesses.push(
        ...[...transitions.writable.values()]
          .filter(
            (transition) =>
              transition.evidence === 'byte-identical-relocation' &&
              !staged.has(transition.previous.ref.revision) &&
              (transition.previous.ref.line !== transition.current.ref.line ||
                transition.previous.ref.revision !== transition.current.ref.revision),
          )
          .flatMap((transition) =>
            this.unchangedRootOccurrences_abyssPrivate(transition.previous, transition.current),
          ),
      );
    }
    return witnesses;
  }

  private invalidatePendingRead_abyssPrivate(filePath: string): void {
    const file = this.app_abyssPrivate.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile) || file.extension !== 'md') return;
    this.advance_abyssPrivate(file, filePath);
  }

  private reconciledRevision_abyssPrivate(input: ReconciledRevisionInput): string {
    const override = input.overrides.get(input.line);
    if (override?.source === input.source) return override.revision;
    const authority = this.options_abyssPrivate.refAuthority;
    if (authority == null) return this.locator_abyssPrivate.revision(input.source);
    const reusableRevision = reusablePriorRevision(input);
    if (reusableRevision !== undefined) return reusableRevision;
    const hinted = input.priorByLine.get(input.line);
    if (shouldAllocateSuccessor(input, hinted)) {
      return (
        authority.successor(hinted.ref.revision, input.source) ??
        this.locator_abyssPrivate.revision(input.source)
      );
    }
    if (shouldMintAuthorityRevision(input)) return authority.mintRevision(input.source);
    return this.locator_abyssPrivate.revision(input.source);
  }

  private replaceFile_abyssPrivate(
    filePath: string,
    tasks: readonly TaskSnapshot[],
    authorityTransitions: readonly ProvenRootRevisionOverride[] = [],
    options: {
      readonly advanceGenerationOnUnchanged?: boolean;
      readonly source?: ReconciliationSourceBasis | undefined;
    } = {},
  ): boolean {
    const { source, advanceGenerationOnUnchanged } = options;
    const current = this.taskMap_abyssPrivate.get(filePath) ?? [];
    const changed = !sameTaskSnapshots(current, tasks);
    const transition = this.reconciliationTransitions_abyssPrivate.get(filePath);
    if (!shouldRecordReplacement(changed, advanceGenerationOnUnchanged, source, transition))
      return false;
    // A matching host echo must not erase a still-current native insertion/edit proof.
    // Equal task projections alone cannot prove an unchanged source or file incarnation.
    const retained = currentAuthorityTransition(
      changed,
      source,
      transition,
      this.pendingFiles_abyssPrivate.has(filePath),
    );
    if (retained !== undefined) {
      this.reconciliationTransitions_abyssPrivate.set(filePath, retained);
      return false;
    }
    this.recordReconciliation_abyssPrivate(filePath, current, tasks, {
      authorityTransitions,
      source,
    });
    if (!changed) return false;
    this.installFileTasks_abyssPrivate(filePath, tasks);
    return true;
  }

  private recordReconciliation_abyssPrivate(
    filePath: string,
    current: readonly TaskSnapshot[],
    tasks: readonly TaskSnapshot[],
    evidence: {
      readonly authorityTransitions: readonly ProvenRootRevisionOverride[];
      readonly source: ReconciliationSourceBasis | undefined;
    },
  ): void {
    const { authorityTransitions, source } = evidence;
    const fromGeneration = this.fileGenerations_abyssPrivate.get(filePath) ?? 0;
    const toGeneration = fromGeneration + 1;
    this.fileGenerations_abyssPrivate.set(filePath, toGeneration);
    const transitions = reconcileRootTransitions(current, tasks, authorityTransitions);
    this.reconciliationTransitions_abyssPrivate.set(filePath, {
      ...(source === undefined ? {} : { source }),
      fromGeneration,
      toGeneration,
      writable: transitions.writable,
      visual: transitions.visual,
    });
  }

  private installFileTasks_abyssPrivate(filePath: string, tasks: readonly TaskSnapshot[]): void {
    this.currentRootLookups_abyssPrivate.delete(filePath);
    if (tasks.length > 0) this.taskMap_abyssPrivate.set(filePath, tasks);
    else this.taskMap_abyssPrivate.delete(filePath);
    this.invalidateDependencies_abyssPrivate();
    this.updateSearchFile_abyssPrivate(filePath, tasks);
    const sources = calendarSources(tasks);
    this.calendarDateIndex_abyssPrivate.updateFile(filePath, sources);
    this.timeEntryIndex_abyssPrivate.updateFile(filePath, tasks);
    const recurringSources = activeRecurringSources(sources);
    if (recurringSources.length > 0)
      this.recurringSourcesByFile_abyssPrivate.set(filePath, recurringSources);
    else this.recurringSourcesByFile_abyssPrivate.delete(filePath);
  }

  private registerEvents_abyssPrivate(): void {
    if (this.metadataCacheRefs_abyssPrivate.length === 0)
      this.metadataCacheRefs_abyssPrivate.push(
        this.app_abyssPrivate.metadataCache.on(
          'changed',
          (file: TFile, data: string, cache: CachedMetadata) => {
            this.handleMetadataChanged_abyssPrivate(file, data, cache);
          },
        ),
      );
    // Keep each ref immediately: a later registration can throw without forfeiting ownership.
    if (this.vaultRefs_abyssPrivate.length === 0)
      this.vaultRefs_abyssPrivate.push(
        this.app_abyssPrivate.vault.on('create', (file: TAbstractFile) => {
          this.handleVaultCreate_abyssPrivate(file);
        }),
      );
    if (this.vaultRefs_abyssPrivate.length === 1)
      this.vaultRefs_abyssPrivate.push(
        this.app_abyssPrivate.vault.on('rename', (file: TAbstractFile, oldPath: string) => {
          this.handleVaultRename_abyssPrivate(file, oldPath);
        }),
      );
    if (this.vaultRefs_abyssPrivate.length === 2)
      this.vaultRefs_abyssPrivate.push(
        this.app_abyssPrivate.vault.on('delete', (file: TAbstractFile) => {
          this.handleVaultDelete_abyssPrivate(file);
        }),
      );
  }

  private handleMetadataChanged_abyssPrivate(
    file: TFile,
    data: string,
    cache: CachedMetadata,
  ): void {
    const path = file.path;
    if (this.priorMetadataDeferrals_abyssPrivate.get(path)?.(file, data) === true) return;
    if (
      file.extension !== 'md' ||
      this.destroyed_abyssPrivate ||
      this.app_abyssPrivate.vault.getAbstractFileByPath(path) !== file
    ) {
      return;
    }
    this.advance_abyssPrivate(file, path);
    const observation = this.observe_abyssPrivate(file, path);
    if (observation === undefined) return;
    this.beginIntegrationObservation_abyssPrivate(observation);
    if (new TextEncoder().encode(data).byteLength !== observation.stamp.size) {
      this.trackRead_abyssPrivate(this.acceptExactMetadata_abyssPrivate(observation, data, cache));
      return;
    }
    if (this.observationNeedsVerification_abyssPrivate(observation, data)) {
      const read = this.observationMatchesVault_abyssPrivate(observation, data).then((matches) => {
        if (matches && this.isCurrent_abyssPrivate(observation)) {
          this.applyMetadataChanged_abyssPrivate(observation, data, cache, true);
        }
      });
      this.trackRead_abyssPrivate(read);
      return;
    }
    // For a project-read file the predicate above already checked its prior proof, bytes and stamp.
    this.applyMetadataChanged_abyssPrivate(
      observation,
      data,
      cache,
      this.projectReadFiles_abyssPrivate.has(file),
    );
  }

  private async acceptExactMetadata_abyssPrivate(
    observation: FileObservation,
    data: string,
    cache: CachedMetadata,
  ): Promise<void> {
    try {
      const raw = await readVaultText(this.app_abyssPrivate.vault, observation.file);
      if (
        !this.isCurrent_abyssPrivate(observation) ||
        !sameNoteFileStamp(observation.stamp, observation.file.stat)
      )
        return;
      const projected = exactSourceMetadata(data, raw, cache);
      if (projected === undefined) {
        // A delayed cache echo may describe pre-commit bytes. Keep only the
        // existing committed coverage whose exact native readback still agrees.
        this.settleIntegrationObservation_abyssPrivate(
          observation,
          raw === this.committedContents_abyssPrivate.get(observation.path) &&
            this.hasCommittedCoverage_abyssPrivate(observation.path),
        );
        return;
      }
      if (
        this.observationNeedsVerification_abyssPrivate(observation, raw) &&
        !(await this.observationMatchesVault_abyssPrivate(observation, raw))
      )
        return;
      if (
        !this.isCurrent_abyssPrivate(observation) ||
        !sameNoteFileStamp(observation.stamp, observation.file.stat)
      )
        return;
      this.applyMetadataChanged_abyssPrivate(observation, raw, projected, true);
    } catch {
      this.settleIntegrationObservation_abyssPrivate(observation, false);
    }
  }

  private applyMetadataChanged_abyssPrivate(
    observation: FileObservation,
    data: string,
    cache: CachedMetadata,
    proof: boolean | { readonly projectVerified: boolean; readonly structureVerified: boolean },
  ): void {
    if (!this.isCurrent_abyssPrivate(observation)) return;
    try {
      if (
        this.installMetadataObservation_abyssPrivate(
          observation,
          data,
          cache,
          typeof proof === 'boolean' ? { projectVerified: proof, structureVerified: true } : proof,
        )
      )
        this.settleIntegrationObservation_abyssPrivate(observation, true);
    } catch (error) {
      if (this.isCurrent_abyssPrivate(observation)) {
        this.settleIntegrationObservation_abyssPrivate(observation, false);
        this.recordStatisticsFailure_abyssPrivate(observation.path, 'projection-failed', error);
      }
    }
  }

  private installMetadataObservation_abyssPrivate(
    observation: FileObservation,
    data: string,
    cache: CachedMetadata,
    proof: { readonly projectVerified: boolean; readonly structureVerified: boolean },
  ): boolean {
    const path = observation.path;
    if (this.options_abyssPrivate.refAuthority?.deferObservation(path, data) === true) return false;
    const prepared = this.prepareObservation_abyssPrivate(path, data, cache, {
      ...proof,
      stamp: observation.stamp,
    });
    let authority: TaskRefAuthorityObservation | undefined;
    const excluded = this.excludeSource_abyssPrivate?.(prepared.metadata) === true;
    if (excluded) this.options_abyssPrivate.refAuthority?.discard(path);
    const tasks = excluded
      ? []
      : this.parseFile_abyssPrivate({
          filePath: path,
          content: data,
          cache: prepared.cache,
          allocateSuccessor: true,
          captureAuthorityTransitions: (value) => {
            authority = value;
          },
          observedFile: this.fileGenerations_abyssPrivate.has(path),
        });
    this.acceptInstallation_abyssPrivate(
      [path],
      () => {
        const changed = this.replaceFile_abyssPrivate(path, tasks, authority?.transitions, {
          advanceGenerationOnUnchanged: true,
          source: { file: observation.file, content: data },
        });
        if (authority?.restored === true || (authority?.revokedRevisions?.length ?? 0) > 0)
          this.reconciliationTransitions_abyssPrivate.delete(path);
        this.acceptStatisticsSource_abyssPrivate(path, data, prepared, tasks);
        this.settleIntegrationObservation_abyssPrivate(observation, true);
        if (changed) this.queueChanged_abyssPrivate(path);
        else this.queueReconciled_abyssPrivate(path);
      },
      () => [authority],
    );
    return true;
  }

  private handleVaultCreate_abyssPrivate(file: TAbstractFile): void {
    if (!(file instanceof TFile) || file.extension !== 'md' || this.destroyed_abyssPrivate) return;
    const path = file.path;
    if (this.app_abyssPrivate.vault.getAbstractFileByPath(path) !== file) return;
    this.advance_abyssPrivate(file, path);
    const read = this.loadFile_abyssPrivate(file, path, true).then((committed) => {
      if (committed) this.queueChanged_abyssPrivate(path);
    });
    this.trackRead_abyssPrivate(read);
  }

  private handleVaultRename_abyssPrivate(file: TAbstractFile, oldPath: string): void {
    if (!(file instanceof TFile) || this.destroyed_abyssPrivate) return;
    const newPath = file.path;
    const wasMarkdown = extensionOf(oldPath) === 'md';
    const isMarkdown = file.extension === 'md';
    if (!wasMarkdown && !isMarkdown) return;
    if (this.app_abyssPrivate.vault.getAbstractFileByPath(newPath) !== file) return;
    const tasks = this.taskMap_abyssPrivate.get(oldPath) ?? [];
    const input: FileRenameObservation = { file, oldPath, newPath, tasks, wasMarkdown, isMarkdown };
    const occurrence = this.prepareRenameOccurrences_abyssPrivate(input);
    this.acceptInstallation_abyssPrivate(
      [oldPath, newPath],
      () => {
        try {
          this.relocateFile_abyssPrivate({
            file,
            oldPath,
            newPath,
            tasks,
            wasMarkdown,
            isMarkdown,
            ...(occurrence.pending === undefined ? {} : { occurrenceRename: occurrence.pending }),
          });
        } catch (error) {
          const token = this.integrationReadState_abyssPrivate.begin(newPath, file, {});
          this.integrationReadState_abyssPrivate.fail(token);
          throw error;
        }
      },
      () => [],
      occurrence.installation,
    );
  }

  private prepareRenameOccurrences_abyssPrivate(input: FileRenameObservation): {
    readonly installation?: OccurrenceInstallation;
    readonly pending?: PendingOccurrenceRename;
  } {
    const { file, oldPath, newPath, tasks, wasMarkdown, isMarkdown } = input;
    const accepted = this.acceptedStatisticsSources_abyssPrivate.get(oldPath);
    if (
      !this.occurrencesActive_abyssPrivate ||
      accepted?.fileIdentity !== file ||
      !wasMarkdown ||
      !isMarkdown ||
      this.integrationReadState_abyssPrivate.isUnsettled(oldPath, file)
    )
      return {};
    const rename: OccurrenceRenameProof = { oldPath, newPath, file, content: accepted.content };
    const permitted =
      this.excludeSource_abyssPrivate?.({ ...accepted.metadata, filePath: newPath }) !== true;
    if (!permitted || !this.markdownRenameNeedsLoad_abyssPrivate(file, oldPath, tasks))
      return { installation: { rename } };
    return {
      installation: { defer: true },
      pending: { proof: rename, before: tasks, settled: false },
    };
  }

  private markdownRenameNeedsLoad_abyssPrivate(
    file: TFile,
    path: string,
    tasks: readonly TaskSnapshot[],
  ): boolean {
    return (
      tasks.length === 0 ||
      this.integrationReadState_abyssPrivate.isUnsettled(path, file) ||
      this.excludeSource_abyssPrivate !== undefined ||
      this.statistics_abyssPrivate.active ||
      this.options_abyssPrivate.statisticsFileKind !== undefined
    );
  }

  private relocateFile_abyssPrivate(input: FileRenameObservation): void {
    const { file, oldPath, newPath, tasks, isMarkdown } = input;
    const accepted = this.acceptedStatisticsSources_abyssPrivate.get(oldPath);
    this.advance_abyssPrivate(file, isMarkdown ? newPath : undefined);
    if (isMarkdown) this.integrationReadState_abyssPrivate.rename(oldPath, newPath, file);
    else this.integrationReadState_abyssPrivate.remove(oldPath, file);
    this.removeFile_abyssPrivate(oldPath);
    if (newPath !== oldPath) this.removeFile_abyssPrivate(newPath);
    if (isMarkdown && accepted?.fileIdentity === file)
      this.relocateStatisticsSource_abyssPrivate(newPath, accepted, tasks);
    this.finishVaultRename_abyssPrivate(input);
  }

  private relocateStatisticsSource_abyssPrivate(
    path: string,
    accepted: AcceptedStatisticsSource | undefined,
    tasks: readonly TaskSnapshot[],
  ): void {
    if (accepted === undefined) return;
    this.acceptStatisticsSource_abyssPrivate(
      path,
      accepted.content,
      {
        cache: accepted.cache,
        metadata: { ...accepted.metadata, filePath: path },
        stamp: accepted.stamp,
        projectVerified: accepted.projectVerified,
        validFrontmatter: accepted.validFrontmatter,
      },
      tasks.map((task) => relocateSnapshot(task, path)),
    );
  }

  private finishVaultRename_abyssPrivate(input: FileRenameObservation): void {
    if (input.wasMarkdown && input.isMarkdown) {
      this.handleMarkdownRename_abyssPrivate(input);
      return;
    }
    if (input.wasMarkdown) {
      this.publish_abyssPrivate({
        type: 'renamed',
        oldPath: input.oldPath,
        newPath: input.newPath,
      });
      return;
    }
    this.scheduleRenameLoad_abyssPrivate(input.file, input.oldPath, input.newPath);
  }

  private handleMarkdownRename_abyssPrivate(input: FileRenameObservation): void {
    const { file, oldPath, newPath, tasks, occurrenceRename: rename } = input;
    if (this.markdownRenameNeedsLoad_abyssPrivate(file, newPath, tasks)) {
      this.scheduleRenameLoad_abyssPrivate(file, oldPath, newPath, rename);
      return;
    }
    this.replaceFile_abyssPrivate(
      newPath,
      tasks.map((task) => this.relocateRenamedTask_abyssPrivate(task, newPath)),
    );
    const accepted = this.acceptedStatisticsSources_abyssPrivate.get(newPath);
    if (accepted !== undefined) {
      this.acceptStatisticsSource_abyssPrivate(
        newPath,
        accepted.content,
        {
          cache: accepted.cache,
          metadata: accepted.metadata,
          stamp: accepted.stamp,
          projectVerified: accepted.projectVerified,
          validFrontmatter: accepted.validFrontmatter,
        },
        this.taskMap_abyssPrivate.get(newPath) ?? [],
      );
    }
    this.publish_abyssPrivate({ type: 'renamed', oldPath, newPath });
  }

  private relocateRenamedTask_abyssPrivate(task: TaskSnapshot, newPath: string): TaskSnapshot {
    const relocated = relocateSnapshot(task, newPath);
    const revision = this.options_abyssPrivate.refAuthority?.mintRevision(
      relocated.source.originalBlock,
    );
    if (!nonEmpty(revision)) return relocated;
    const revised = { ...relocated, ref: { ...relocated.ref, revision } };
    return relocateSnapshot(revised, newPath);
  }

  private scheduleRenameLoad_abyssPrivate(
    file: TFile,
    oldPath: string,
    newPath: string,
    rename?: PendingOccurrenceRename,
  ): void {
    const release = this.statistics_abyssPrivate.hold();
    const read = this.loadFile_abyssPrivate(file, newPath, true, rename)
      .then((committed) => {
        this.retireRenameOccurrences_abyssPrivate(rename);
        if (committed || this.isFileAt_abyssPrivate(file, newPath)) {
          this.publish_abyssPrivate({ type: 'renamed', oldPath, newPath });
        }
      })
      .finally(() => {
        this.retireRenameOccurrences_abyssPrivate(rename);
        release();
      });
    this.trackRead_abyssPrivate(read);
  }

  private retireRenameOccurrences_abyssPrivate(rename: PendingOccurrenceRename | undefined): void {
    if (rename === undefined || rename.settled || this.destroyed_abyssPrivate) return;
    rename.settled = true;
    this.acceptInstallation_abyssPrivate(
      [rename.proof.oldPath, rename.proof.newPath],
      () => {},
      () => [],
      { before: rename.before },
    );
  }

  private handleVaultDelete_abyssPrivate(file: TAbstractFile): void {
    if (!(file instanceof TFile) || file.extension !== 'md' || this.destroyed_abyssPrivate) return;
    const path = file.path;
    const current = this.app_abyssPrivate.vault.getAbstractFileByPath(path);
    if (current !== null && current !== file) return;
    const existed = this.taskMap_abyssPrivate.has(path);
    this.acceptInstallation_abyssPrivate([path], () => {
      this.advance_abyssPrivate(file, undefined);
      this.removeFile_abyssPrivate(path);
      this.integrationReadState_abyssPrivate.remove(path, file);
      if (existed) this.publish_abyssPrivate({ type: 'deleted', path });
    });
  }

  private removeFile_abyssPrivate(filePath: string): void {
    this.currentRootLookups_abyssPrivate.delete(filePath);
    this.acceptedStatisticsSources_abyssPrivate.delete(filePath);
    const integrationPath = this.integrationPaths_abyssPrivate.indexOf(filePath);
    if (integrationPath >= 0) this.integrationPaths_abyssPrivate.splice(integrationPath, 1);
    this.statisticsReadFailures_abyssPrivate.delete(filePath);
    this.statistics_abyssPrivate.remove(filePath);
    this.taskMap_abyssPrivate.delete(filePath);
    this.invalidateDependencies_abyssPrivate();
    if (this.searchFiles_abyssPrivate.has(filePath))
      this.updateSearchFile_abyssPrivate(filePath, []);
    this.calendarDateIndex_abyssPrivate.updateFile(filePath, []);
    this.timeEntryIndex_abyssPrivate.removeFile(filePath);
    this.recurringSourcesByFile_abyssPrivate.delete(filePath);
    this.fileGenerations_abyssPrivate.delete(filePath);
    this.committedContents_abyssPrivate.delete(filePath);
    this.reconciliationTransitions_abyssPrivate.delete(filePath);
    this.pendingFiles_abyssPrivate.delete(filePath);
    this.pendingReconciledFiles_abyssPrivate.delete(filePath);
    this.options_abyssPrivate.refAuthority?.discard(filePath);
  }

  private observe_abyssPrivate(file: TFile, path: string): FileObservation | undefined {
    if (
      this.destroyed_abyssPrivate ||
      this.app_abyssPrivate.vault.getAbstractFileByPath(path) !== file
    )
      return undefined;
    const existing = this.fileLifecycles_abyssPrivate.get(file);
    if (existing != null && existing.path !== path) return undefined;
    const lifecycle = existing ?? { path, generation: 0 };
    if (existing == null) this.fileLifecycles_abyssPrivate.set(file, lifecycle);
    return {
      file,
      path,
      generation: lifecycle.generation,
      stamp: { ...file.stat },
      attempt: this.integrationAttempt_abyssPrivate,
    };
  }

  private advance_abyssPrivate(file: TFile, path: string | undefined): void {
    const lifecycle = this.fileLifecycles_abyssPrivate.get(file);
    this.fileLifecycles_abyssPrivate.set(file, {
      path,
      generation: (lifecycle?.generation ?? 0) + 1,
    });
  }

  private isCurrent_abyssPrivate(observation: FileObservation): boolean {
    const lifecycle = this.fileLifecycles_abyssPrivate.get(observation.file);
    return (
      !this.destroyed_abyssPrivate &&
      observation.attempt === this.integrationAttempt_abyssPrivate &&
      this.integrationCurrentObservations_abyssPrivate.get(observation.file) === observation &&
      lifecycle?.path === observation.path &&
      lifecycle.generation === observation.generation &&
      observation.file.extension === 'md' &&
      this.app_abyssPrivate.vault.getAbstractFileByPath(observation.path) === observation.file
    );
  }

  private isFileAt_abyssPrivate(file: TFile, path: string): boolean {
    const lifecycle = this.fileLifecycles_abyssPrivate.get(file);
    return (
      !this.destroyed_abyssPrivate &&
      lifecycle?.path === path &&
      file.extension === 'md' &&
      this.app_abyssPrivate.vault.getAbstractFileByPath(path) === file
    );
  }

  private observationNeedsVerification_abyssPrivate(
    observation: FileObservation,
    content: string,
  ): boolean {
    const committed = this.committedContents_abyssPrivate.get(observation.path);
    return (
      (committed !== undefined && committed !== content) ||
      this.projectObservationNeedsRead_abyssPrivate(observation, content)
    );
  }

  private projectObservationNeedsRead_abyssPrivate(
    observation: FileObservation,
    content: string,
  ): boolean {
    if (!this.projectReadFiles_abyssPrivate.has(observation.file)) return false;
    const accepted = this.acceptedStatisticsSources_abyssPrivate.get(observation.path);
    return (
      accepted?.projectVerified !== true ||
      accepted.content !== content ||
      !sameNoteFileStamp(accepted.stamp, observation.stamp)
    );
  }

  private beginIntegrationObservation_abyssPrivate(observation: FileObservation): void {
    this.integrationCurrentObservations_abyssPrivate.set(observation.file, observation);
    this.integrationAcquisitions_abyssPrivate.set(
      observation,
      this.integrationReadState_abyssPrivate.begin(observation.path, observation.file, observation),
    );
  }

  private settleIntegrationObservation_abyssPrivate(
    observation: FileObservation,
    accepted: boolean,
  ): void {
    if (!this.isCurrent_abyssPrivate(observation)) return;
    const token = this.integrationAcquisitions_abyssPrivate.get(observation);
    if (token === undefined) return;
    if (accepted) this.integrationReadState_abyssPrivate.accept(token);
    else this.integrationReadState_abyssPrivate.fail(token);
  }

  private async verifyCommittedContent_abyssPrivate(
    observation: FileObservation,
    content: string,
  ): Promise<'observed' | 'committed' | 'superseded' | 'unconfirmed' | 'failed'> {
    const committed = this.committedContents_abyssPrivate.get(observation.path);
    try {
      const current = await readVaultText(this.app_abyssPrivate.vault, observation.file);
      if (!this.isCurrent_abyssPrivate(observation)) return 'superseded';
      if (!sameNoteFileStamp(observation.stamp, observation.file.stat)) return 'unconfirmed';
      if (current === committed && current !== content) return 'committed';
      if (current !== content) return 'unconfirmed';
      if (current !== committed) this.committedContents_abyssPrivate.delete(observation.path);
      return 'observed';
    } catch {
      return this.isCurrent_abyssPrivate(observation) ? 'failed' : 'superseded';
    }
  }

  private hasCommittedCoverage_abyssPrivate(path: string): boolean {
    const accepted = this.acceptedStatisticsSources_abyssPrivate.get(path);
    if (accepted === undefined || this.statisticsReadFailures_abyssPrivate.has(path)) return false;
    if (
      accepted.content !== this.committedContents_abyssPrivate.get(path) ||
      accepted.integrationScopeRevision !==
        this.integrationReadState_abyssPrivate.capture().scopeRevision
    )
      return false;
    const roots =
      this.excludeSource_abyssPrivate?.(accepted.metadata) === true ? [] : accepted.tasks;
    return sameTaskSnapshots(roots, this.taskMap_abyssPrivate.get(path) ?? []);
  }

  private async observationMatchesVault_abyssPrivate(
    observation: FileObservation,
    content: string,
  ): Promise<boolean> {
    const result = await this.verifyCommittedContent_abyssPrivate(observation, content);
    if (result === 'committed')
      this.settleIntegrationObservation_abyssPrivate(
        observation,
        this.hasCommittedCoverage_abyssPrivate(observation.path),
      );
    else if (result === 'failed' || result === 'unconfirmed')
      this.settleIntegrationObservation_abyssPrivate(observation, false);
    return result === 'observed';
  }

  private trackRead_abyssPrivate(read: Promise<void>): void {
    this.pendingReads_abyssPrivate.add(read);
    read.finally(() => this.pendingReads_abyssPrivate.delete(read)).catch(() => undefined);
  }

  private async drainPendingReads_abyssPrivate(): Promise<void> {
    while (!this.destroyed_abyssPrivate && this.pendingReads_abyssPrivate.size > 0) {
      await Promise.all([...this.pendingReads_abyssPrivate]);
    }
  }

  private queueChanged_abyssPrivate(filePath: string): void {
    if (this.destroyed_abyssPrivate || !this.initialized_abyssPrivate) return;
    this.pendingFiles_abyssPrivate.add(filePath);
    this.pendingReconciledFiles_abyssPrivate.delete(filePath);
    this.scheduleFileEvents_abyssPrivate();
  }

  private queueReconciled_abyssPrivate(filePath: string): void {
    if (
      this.destroyed_abyssPrivate ||
      !this.initialized_abyssPrivate ||
      this.pendingFiles_abyssPrivate.has(filePath)
    )
      return;
    this.pendingReconciledFiles_abyssPrivate.add(filePath);
    this.scheduleFileEvents_abyssPrivate();
  }

  private scheduleFileEvents_abyssPrivate(): void {
    if (this.flushScheduled_abyssPrivate) return;
    this.flushScheduled_abyssPrivate = true;
    Promise.resolve()
      .then(() => {
        this.flushScheduled_abyssPrivate = false;
        if (this.destroyed_abyssPrivate) return;
        const files = [...this.pendingFiles_abyssPrivate].sort((left, right) =>
          left.localeCompare(right),
        );
        const reconciledFiles = [...this.pendingReconciledFiles_abyssPrivate]
          .filter((path) => !this.pendingFiles_abyssPrivate.has(path))
          .sort((left, right) => left.localeCompare(right));
        this.pendingFiles_abyssPrivate.clear();
        this.pendingReconciledFiles_abyssPrivate.clear();
        if (files.length > 0) this.publish_abyssPrivate({ type: 'changed', files });
        if (reconciledFiles.length > 0) this.publishReconciled_abyssPrivate(reconciledFiles);
      })
      .catch((error: unknown) => {
        console.error('[abyss-tasks] task index publication failed', error);
      });
  }

  private publish_abyssPrivate(event: TaskIndexEvent): void {
    if (this.acceptedInstallDepth_abyssPrivate > 0) {
      this.acceptedPublications_abyssPrivate.push(() => {
        this.publish_abyssPrivate(event);
      });
      return;
    }
    if (
      this.destroyed_abyssPrivate ||
      (!this.initialized_abyssPrivate && event.type !== 'initialized')
    )
      return;
    const detached = immutableEvent(event);
    for (const listener of [...this.listeners_abyssPrivate]) {
      deliverIsolated(event.type, listener, detached);
    }
  }

  private publishReconciled_abyssPrivate(files: readonly string[]): void {
    if (this.destroyed_abyssPrivate || !this.initialized_abyssPrivate) return;
    const detached = Object.freeze([...files]);
    for (const listener of [...this.reconciledListeners_abyssPrivate]) {
      deliverIsolated('reconciled', listener, detached);
    }
  }
}
