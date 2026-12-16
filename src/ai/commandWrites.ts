import type {
  ApiResultV1,
  ContentPlanV1,
  MutationReceiptV1,
  MutationResultV1,
  NoteMutationReceiptV1,
  NoteMutationResultV1,
  ProjectDtoV1,
  ProjectMutationReceiptV1,
  ProjectMutationResultV1,
  TaskContentMutationResultV1,
  TaskContentOperationV1,
  TaskContentReceiptV1,
  TaskCreateTreeV1,
  TaskDependencyMutationResultV1,
  TaskDtoV1,
  TasksApiV1,
  TaskTreePageV1,
  TaskTreeV1,
} from '../../api';
import { sameProjectSchema } from '../apiClient/projects';
import { sameReviewedContent } from '../apiClient/taskContent';
import { matchesDependencyPreview } from '../apiClient/taskDependencies';
import { treeTargets } from '../apiClient/taskTree';
import { dependencyTasks, reviewedDependencies } from './commandDependencies';
import { validateCommandLinks } from './commandLinks';
import {
  changedNoteSectionReadbackMessage,
  changedProjectSettingsMessage,
  commandDiagnostic,
  commandMessage,
  completeWriteReadbackMessage,
  mergeAssessmentReviewMessage,
  partialWriteReviewMessage,
  projectMoveFocusMessage,
  relatedContentReviewMessage,
  unavailableWrittenTaskMessage,
  unidentifiedWrittenTasksMessage,
  unverifiedWrittenLinkMessage,
} from './commandMessages';
import {
  projectMoveWithDescendantFocus,
  validateCommandProject,
  validateProjectTaskStatuses,
} from './commandProjects';
import { canonicalCommandPlan, canonicalCommandTree, commandRead } from './commandReads';
import {
  dependencyReceipt,
  dependencyRequestMatches,
  hasUnknownCommandResourceEffects,
  unchangedProjectRejection,
} from './commandRecovery';
import { checkedWriteResult, commandPlanViews } from './commandSchemas';
import {
  CommandFailure,
  required,
  type CommandChange,
  type CommandFocus,
  type CommandFocusContinuations,
  type CommandJournalEntry,
  type CommandNoteRead,
  type CommandProposal,
} from './commandTypes';
type WriteResult =
  | MutationResultV1
  | NoteMutationResultV1
  | ProjectMutationResultV1
  | TaskContentMutationResultV1
  | TaskDependencyMutationResultV1;
interface WriteContext {
  readonly api: TasksApiV1;
  readonly proposal: CommandProposal;
  readonly fullProposal: boolean;
  readonly now: () => number;
  readonly id: () => string;
  readonly cancelled: () => boolean;
  readonly record: (entry: CommandJournalEntry) => Promise<void>;
  readonly actual: (trees: readonly TaskTreeV1[]) => void;
  readonly invalidateTaskReads: (path: string) => void;
  readonly observeTree: (page: TaskTreePageV1) => void;
  readonly projects: readonly ProjectDtoV1[];
  readonly focus: () => readonly CommandFocus[];
  readonly focusChanges: (changes: CommandFocusContinuations) => void;
  readonly observeProject: (project: ProjectDtoV1) => void;
  readonly createdProject: (project: ProjectDtoV1) => void;
  readonly observeNote: (note: CommandNoteRead) => void;
}
function planPath(plan: ContentPlanV1): string | undefined {
  return plan.destination?.path ?? plan.before?.source?.path;
}
function insertsAtTop(plan: ContentPlanV1 | undefined): boolean {
  const insertion = plan?.destination?.insertion;
  return (
    insertion?.type === 'prepend' ||
    (insertion?.type === 'section' && insertion.position !== 'bottom')
  );
}
function matchesProjectCreation(
  change: Extract<CommandChange, { kind: 'project-create' }>,
  receipt: NonNullable<WriteResult['receipt']>,
  ok: boolean,
): boolean {
  return (
    receipt.providerEpoch === change.schema.providerEpoch &&
    !('plan' in receipt) &&
    !('original' in receipt) &&
    (!ok || (receipt.outcome === 'changed' && receipt.effects === 'committed'))
  );
}
function matchesDependencyReceipt(
  entry: CommandJournalEntry,
  receipt: NonNullable<WriteResult['receipt']>,
  result: WriteResult,
): boolean {
  return (
    dependencyReceipt.safeParse(receipt).success &&
    dependencyRequestMatches(entry, receipt) &&
    (result.ok
      ? receipt.outcome === 'changed' && receipt.effects === 'committed'
      : receipt.outcome === 'failed' &&
        receipt.effects === result.effects &&
        receipt.recovery === result.recovery)
  );
}
function receiptMatches(
  entry: CommandJournalEntry,
  receipt: NonNullable<WriteResult['receipt']>,
  result: WriteResult,
): boolean {
  if (receipt.requestId !== entry.request.requestId) return false;
  const change = entry.change;
  if (change.kind === 'dependencies') return matchesDependencyReceipt(entry, receipt, result);
  if (change.kind === 'project-create') return matchesProjectCreation(change, receipt, result.ok);
  if (change.kind === 'task' || change.kind === 'cleanup' || change.kind === 'note')
    return (
      'plan' in receipt &&
      receipt.plan === change.plan.target &&
      receipt.planRevision === change.plan.revision &&
      receipt.providerEpoch === change.plan.providerEpoch
    );
  return true;
}
function journalError(
  change: CommandChange,
  result: WriteResult,
): Pick<CommandJournalEntry, 'error' | 'errorMessage'> {
  if (result.ok) return {};
  return change.kind === 'project-create'
    ? { error: result.error.code, errorMessage: commandDiagnostic(result.error.message) }
    : { error: result.error.code };
}
function unchangedFailure(
  change: CommandChange,
  result: Extract<WriteResult, { ok: false }>,
): CommandFailure {
  return new CommandFailure(
    change.kind === 'dependencies' && result.recovery === 'reread'
      ? 'DEPENDENCY_REVIEW_REQUIRED'
      : 'WRITE_STOPPED',
    commandMessage('This change was not saved. {detail} Your proposal is retained.', {
      detail: commandDiagnostic(result.error.message),
    }),
  );
}
function writeSucceeded(result: WriteResult): boolean {
  return (
    result.ok &&
    result.receipt.effects !== 'partial' &&
    result.receipt.effects !== 'unknown' &&
    result.receipt.recovery === 'none' &&
    !hasUnknownCommandResourceEffects(result.receipt)
  );
}
const order = (change: CommandChange): number =>
  ({
    dependencies: 0,
    project: 0,
    'project-create': 0,
    'project-move': 3,
    note: 1,
    link: 2,
    task: 3,
    status: 4,
    cleanup: 5,
  })[change.kind];
type UnsavedProject = {
  change: Extract<CommandChange, { kind: 'project-create' }>;
  detail: string;
};
function independentProjectTasks(changes: readonly CommandChange[]): boolean {
  const existingProjectTask = (change: CommandChange): boolean =>
    change.kind === 'task' &&
    change.plan.kind === 'create' &&
    change.plan.destination?.type === 'project' &&
    change.plan.destination.projectTarget !== undefined &&
    change.plan.destination.projectRevision !== undefined;
  return (
    changes.some(existingProjectTask) &&
    changes.every((change) => change.kind === 'project-create' || existingProjectTask(change))
  );
}
export interface CommandWriteRemainder {
  readonly changes: readonly CommandChange[];
  readonly message?: string;
}
/** Application sequencing of guarded public commands. No native writer, rollback, or blind replay. */
export async function executeCommandWrites(
  ctx: WriteContext,
): Promise<CommandWriteRemainder | undefined> {
  const unsaved = await new CommandWriteRun(ctx).run();
  if (unsaved.length === 0) return undefined;
  const diagnostics = unsaved.map(({ change, detail }) =>
    commandMessage('Project “{name}” remains pending. {detail}', { name: change.name, detail }),
  );
  return {
    changes: unsaved.map(({ change }) => change),
    message: [commandMessage('Other changes saved.'), ...diagnostics].join(' '),
  };
}
class CommandWriteRun {
  private readonly accepted = new Map<string, Map<string, { target: string; revision: string }>>();
  private readonly verified = new Set<string>();
  private readonly notes = new Map<string, { target: string; revision: string }>();
  private readonly materialized = new Map<string, ContentPlanV1>();
  private readonly actual = new Map<string, TaskTreeV1>();
  private readonly statusRoots = new Map<string, TaskDtoV1>();
  private readonly statusFocus = new Map<string, readonly string[]>();
  private readonly changedPaths = new Set<string>();
  private readonly creationReceipts = new Map<string, string>();
  private readonly createdProjects = new Map<string, ProjectDtoV1>();
  private readonly projects = new Map<string, ProjectDtoV1>();
  private readonly unsavedProjects: UnsavedProject[] = [];
  private readonly allowProjectFailure: boolean;
  private readonly signal = new AbortController().signal;
  constructor(private readonly ctx: WriteContext) {
    this.allowProjectFailure = ctx.fullProposal && independentProjectTasks(ctx.proposal.changes);
    for (const project of ctx.projects) this.projects.set(project.target, project);
  }
  private read<T>(work: () => Promise<ApiResultV1<T>>): Promise<T> {
    return commandRead(this.ctx.api, work, this.signal, {
      deadline: this.ctx.now() + 5000,
      now: this.ctx.now,
    });
  }
  async run(): Promise<readonly UnsavedProject[]> {
    validateCommandLinks(this.ctx.proposal, this.ctx.now());
    this.requireProjectMoveFocus(this.ctx.proposal.changes);
    for (const change of [...this.ctx.proposal.changes].sort((a, b) => order(a) - order(b))) {
      if (this.ctx.cancelled())
        throw new CommandFailure(
          'CANCELLED',
          commandMessage(
            'Stopped after the last admitted write. Review the result before continuing.',
          ),
        );
      await this.processRelatedChange(change);
    }
    for (const root of [...this.actual.keys()]) await this.readTree(root);
    await this.refreshSelectedTasks();
    for (const project of this.projects.values()) {
      if (!this.changedPaths.has(project.path)) continue;
      const current = await this.read(() => required(this.ctx.api.projects).get(project.target));
      this.ctx.observeProject(current);
    }
    return this.unsavedProjects;
  }
  private requireProjectMoveFocus(changes: readonly CommandChange[]): void {
    if (projectMoveWithDescendantFocus(changes, this.ctx.focus()) !== undefined)
      throw new CommandFailure('PROJECT_MOVE_FOCUS', projectMoveFocusMessage);
  }
  private async refreshSelectedTasks(): Promise<void> {
    for (const selection of this.ctx.focus()) {
      if (selection.kind !== 'task' || selection.plan !== undefined) continue;
      try {
        await this.readTree(selection.target);
        const current = await this.read(() => this.ctx.api.tasks.get(selection.target));
        this.ctx.focusChanges(
          new Map([[selection.target, { target: current.target, revision: current.revision }]]),
        );
      } catch {
        // Historical entity evidence remains; an unverified continuation is not current focus.
        this.ctx.focusChanges(new Map([[selection.target, null]]));
        throw new CommandFailure('READBACK', commandMessage(unavailableWrittenTaskMessage));
      }
    }
  }
  private async processRelatedChange(change: CommandChange): Promise<void> {
    try {
      await this.processChange(change);
    } catch (cause) {
      if (this.notes.size > 0 && this.ctx.proposal.changes.some((entry) => entry.kind === 'link'))
        throw new CommandFailure('NOTE_LINK_PARTIAL', commandMessage(unverifiedWrittenLinkMessage));
      throw cause;
    }
  }
  private async processChange(change: CommandChange): Promise<void> {
    if (change.kind === 'link') return this.materializeLink(change);
    const prepared = await this.refreshAfterKnownWrite(change);
    if (!(await this.write(prepared))) return;
    if (prepared.kind === 'project-create') return this.createProjectTasks(prepared);
    if (prepared.kind === 'project') this.changedPaths.add(prepared.before.path);
    if (prepared.kind === 'task') {
      const path = planPath(prepared.plan);
      if (path !== undefined) this.changedPaths.add(path);
    }
  }
  private async createProjectTasks(
    change: Extract<CommandChange, { kind: 'project-create' }>,
  ): Promise<void> {
    if (change.tasks === undefined || change.tasks.length === 0) return;
    const project = required(this.createdProjects.get(change.id));
    try {
      const plans: ContentPlanV1[] = [];
      for (const tree of change.tasks) plans.push(await this.prepareProjectTask(project, tree));
      if (insertsAtTop(plans[0])) plans.reverse();
      for (const plan of plans) await this.processChange({ kind: 'task', plan });
    } catch (cause) {
      if (!(cause instanceof CommandFailure)) throw cause;
      throw new CommandFailure(
        cause.code,
        commandMessage('Project “{name}” was created. Review its tasks. {detail}', {
          name: project.name,
          detail: cause.message,
        }),
      );
    }
  }
  private async prepareProjectTask(
    project: ProjectDtoV1,
    tree: TaskCreateTreeV1,
  ): Promise<ContentPlanV1> {
    const first = await this.read(() =>
      required(this.ctx.api.tasks.prepare)({
        kind: 'create',
        destination: {
          type: 'project',
          target: project.target,
          expectedRevision: project.revision,
        },
        tree,
      }),
    );
    const plan = await canonicalCommandPlan(this.ctx.api, first, this.signal, {
      now: this.ctx.now,
      deadline: this.ctx.now() + 5000,
    });
    const destination = plan.destination;
    if (
      plan.kind !== 'create' ||
      plan.before !== null ||
      plan.after?.complete !== true ||
      destination?.type !== 'project' ||
      destination.projectTarget !== project.target ||
      destination.projectRevision !== project.revision ||
      destination.path !== project.path
    )
      throw new CommandFailure(
        'READBACK',
        commandMessage('The new project’s task destination could not be verified.'),
      );
    return plan;
  }
  private async refreshAfterKnownWrite(
    change: Exclude<CommandChange, { kind: 'link' }>,
  ): Promise<Exclude<CommandChange, { kind: 'link' }>> {
    if (change.kind !== 'task' && change.kind !== 'cleanup') return change;
    const plan = this.materialized.get(change.plan.target) ?? change.plan;
    const path = planPath(plan);
    if (path === undefined || !this.changedPaths.has(path)) return { ...change, plan };
    const refreshedPage = await this.read(() =>
      required(this.ctx.api.tasks.prepare)({
        kind: 'refresh',
        plan: plan.target,
        expectedPlanRevision: plan.revision,
        ...(plan.kind === 'create' && this.creationReceipts.has(path)
          ? { afterRequestId: required(this.creationReceipts.get(path)) }
          : {}),
      }),
    );
    const refreshed = await canonicalCommandPlan(this.ctx.api, refreshedPage, this.signal, {
      now: this.ctx.now,
      deadline: this.ctx.now() + 5000,
    });
    if (!sameReviewedContent(plan, refreshed))
      throw new CommandFailure('REVIEW_REQUIRED', commandMessage(relatedContentReviewMessage));
    if (
      change.kind === 'task' &&
      this.ctx.proposal.changes.some(
        (c) => c.kind === 'cleanup' && c.destinationPlan === plan.target,
      )
    )
      throw new CommandFailure(
        'PRESERVATION_EXPIRED',
        commandMessage(mergeAssessmentReviewMessage),
      );
    return { ...change, plan: refreshed };
  }
  private async materializeLink(change: Extract<CommandChange, { kind: 'link' }>): Promise<void> {
    const note = this.notes.get(change.notePlan);
    const task = this.ctx.proposal.changes.find(
      (c) => c.kind === 'task' && c.plan.target === change.plan.target,
    );
    if (note === undefined || task?.kind !== 'task' || task.plan.revision !== change.plan.revision)
      throw new CommandFailure(
        'LINK_DEPENDENCY',
        commandMessage('The note was saved, but the reviewed task link no longer matches.'),
      );
    const page = await this.read(() =>
      required(this.ctx.api.notes).read({
        selector: { target: note.target, expectedRevision: note.revision },
        linkFor: { fromPath: change.sourcePath, alias: change.alias },
      }),
    );
    if (page.markdownLink === undefined)
      throw new CommandFailure(
        'LINK_READBACK',
        commandMessage('The note was saved, but its link could not be verified.'),
      );
    const text = change.template.replace('{{link}}', page.markdownLink);
    const plan = await this.read(() =>
      required(this.ctx.api.tasks.prepare)({
        kind: 'append',
        plan: change.plan.target,
        expectedPlanRevision: change.plan.revision,
        operation: materializedLinkOperation(change, text),
      }),
    );
    const canonical = await canonicalCommandPlan(this.ctx.api, plan, this.signal, {
      now: this.ctx.now,
      deadline: this.ctx.now() + 5000,
    });
    this.materialized.set(plan.target, canonical);
  }
  private checkCleanup(change: Extract<CommandChange, { kind: 'cleanup' }>): void {
    if (
      !this.verified.has(change.destinationPlan) ||
      this.ctx.proposal.changes.some(
        (c) => c.kind === 'status' && c.plan === change.destinationPlan,
      )
    )
      throw new CommandFailure(
        'CLEANUP_HELD',
        commandMessage('The copied content needs review before removing its source.'),
      );
    const destination = this.ctx.proposal.changes.find(
      (c) => c.kind === 'task' && c.plan.target === change.destinationPlan,
    );
    if (destination?.kind !== 'task')
      throw new CommandFailure(
        'CLEANUP_HELD',
        commandMessage('The reviewed destination is unavailable.'),
      );
    this.checkAssessment(destination.plan, change);
  }
  private checkAssessment(
    destination: ContentPlanV1,
    change: Extract<CommandChange, { kind: 'cleanup' }>,
  ): void {
    const assessment = destination.mergePreservation,
      source = change.plan.before;
    if (
      destination.revision !== change.destinationRevision ||
      assessment?.state !== 'covered' ||
      assessment.planRevision !== change.destinationRevision ||
      assessment.sourceRoot.target !== source?.target ||
      assessment.sourceRoot.revision !== source.revision
    )
      throw new CommandFailure(
        'CLEANUP_HELD',
        commandMessage('The source preservation check no longer matches this proposal.'),
      );
  }
  private async write(change: Exclude<CommandChange, { kind: 'link' }>): Promise<boolean> {
    if (change.kind === 'cleanup') this.checkCleanup(change);
    const entry: CommandJournalEntry = {
      id: this.ctx.id(),
      proposalRevision: this.ctx.proposal.revision,
      change,
      request: { requestId: this.ctx.id(), expiresAt: this.ctx.now() + 60000 },
      state: 'admitted',
    };
    const execute = await this.operation(change, entry.request);
    this.requireProjectMoveFocus([change]);
    await this.ctx.record(entry);
    if (this.ctx.cancelled()) {
      await this.ctx.record({
        ...entry,
        state: 'settled',
        effects: 'unchanged',
        error: 'CANCELLED_BEFORE_ADMISSION',
      });
      throw new CommandFailure(
        'CANCELLED',
        commandMessage('Stopped before the write was admitted. Your draft is retained.'),
      );
    }
    let result: WriteResult;
    try {
      // Dispatched commands settle independently; cancellation still stops unissued operations.
      result = checkedWriteResult(await execute());
    } catch {
      this.clearAffectedFocus(entry.change);
      await this.ctx.record({
        ...entry,
        state: 'settled',
        effects: 'unknown',
        error: 'WRITE_RESULT_UNAVAILABLE',
      });
      throw new CommandFailure(
        'UNKNOWN_WRITE',
        commandMessage('The write result is unknown. Check the actual note before retrying.'),
      );
    }
    return this.settle(entry, result);
  }
  private async settle(entry: CommandJournalEntry, result: WriteResult): Promise<boolean> {
    const receipt = result.receipt,
      effects = result.ok ? result.receipt.effects : result.effects;
    if (receipt !== undefined && !receiptMatches(entry, receipt, result)) {
      this.clearAffectedFocus(entry.change);
      await this.ctx.record({
        ...entry,
        state: 'settled',
        effects: 'unknown',
        error: 'INVALID_RECEIPT',
      });
      throw new CommandFailure(
        'INVALID_RECEIPT',
        commandMessage('The write receipt could not be verified. Do not repeat the write.'),
      );
    }
    try {
      // A failed receipt save must not skip readback of an already admitted effect.
      try {
        await this.ctx.record({
          ...entry,
          state: 'settled',
          effects,
          ...(receipt === undefined ? {} : { receipt }),
          ...journalError(entry.change, result),
        });
      } finally {
        await this.readResult(entry, result);
      }
    } catch (cause) {
      this.clearAffectedFocus(entry.change);
      throw cause;
    }
    if (!writeSucceeded(result)) return this.failedResult(entry.change, result);
    this.retainCreationReceipt(entry, receipt);
    return true;
  }
  private failedResult(change: CommandChange, result: WriteResult): false {
    if (!result.ok && result.effects === 'unchanged') {
      if (
        this.allowProjectFailure &&
        change.kind === 'project-create' &&
        this.canRetainProject(result)
      ) {
        this.unsavedProjects.push({ change, detail: commandDiagnostic(result.error.message) });
        return false;
      }
      throw unchangedFailure(change, result);
    }
    if (!result.ok && change.kind === 'project-create') {
      const detail = commandDiagnostic(result.error.message);
      throw new CommandFailure(
        'WRITE_STOPPED',
        result.error.code === 'PROJECT_TEMPLATE_FAILED'
          ? detail
          : `${detail} ${commandMessage(partialWriteReviewMessage)}`,
      );
    }
    throw new CommandFailure('WRITE_STOPPED', commandMessage(partialWriteReviewMessage));
  }
  private canRetainProject(result: Extract<WriteResult, { ok: false }>): boolean {
    if (result.recovery !== 'none' && result.recovery !== 'reread') return false;
    return (
      result.receipt === undefined ||
      (result.receipt.recovery === result.recovery && unchangedProjectRejection(result.receipt))
    );
  }
  private retainCreationReceipt(entry: CommandJournalEntry, receipt: WriteResult['receipt']): void {
    if (
      entry.change.kind === 'task' &&
      entry.change.plan.kind === 'create' &&
      receipt !== undefined
    ) {
      const path = planPath(entry.change.plan);
      // The facade verifies this same-consumer receipt's sealed destination basis and live anchor.
      // Retain the latest read-back creation so a third root continues the current source version.
      if (path !== undefined) this.creationReceipts.set(path, receipt.requestId);
    }
  }
  private async readDependencies(
    change: Extract<CommandChange, { kind: 'dependencies' }>,
    result: WriteResult,
  ): Promise<void> {
    if (!result.ok && result.effects === 'unchanged') return;
    const preview = change.preview;
    for (const path of new Set(dependencyTasks(preview).map((node) => node.source.path))) {
      this.ctx.invalidateTaskReads(path);
      this.changedPaths.add(path);
    }
    this.ctx.actual([]);
    if (!result.ok) this.clearAffectedFocus(change);
    const verified = await matchesDependencyPreview(preview, (target) =>
      this.read(() => required(this.ctx.api.tasks.dependencies)({ target })),
    );
    if (!verified)
      throw new CommandFailure('READBACK', commandMessage(completeWriteReadbackMessage));
  }
  private async readResult(entry: CommandJournalEntry, result: WriteResult): Promise<void> {
    const receipt = result.receipt,
      effects = result.ok ? result.receipt.effects : result.effects;
    if (entry.change.kind === 'dependencies') return this.readDependencies(entry.change, result);
    if (receipt === undefined) {
      if (effects !== 'unchanged') {
        this.clearAffectedFocus(entry.change);
        await this.observeUncertain(entry.change);
      }
      return;
    }
    if (!result.ok && effects === 'unchanged') return;
    // A failed create may have written a note without issuing a project handle.
    // There is no target to read in that case. Report the provider's original failure.
    if (!result.ok && entry.change.kind === 'project-create' && !('project' in receipt)) return;
    this.invalidateTaskReads(entry.change, receipt);
    await this.readback(receipt, entry.change);
  }
  private invalidateTaskReads(
    change: Exclude<CommandChange, { kind: 'dependencies' }>,
    receipt: NonNullable<WriteResult['receipt']>,
  ): void {
    const paths = this.changedTaskPaths(change);
    if ('original' in receipt)
      paths.push(this.statusRoots.get(receipt.original.target)?.source.path);
    for (const path of new Set(paths)) if (path !== undefined) this.ctx.invalidateTaskReads(path);
  }
  private changedTaskPaths(
    change: Exclude<CommandChange, { kind: 'dependencies' }>,
  ): Array<string | undefined> {
    switch (change.kind) {
      case 'project-move':
        return [change.before.source?.path, change.destination.path];
      case 'project':
        return [change.before.path];
      case 'note':
        return [change.plan.path];
      case 'task':
      case 'cleanup':
        return [
          planPath(change.plan),
          ...commandPlanViews(change.plan).flatMap((v) => [
            v.before?.source?.path,
            v.after?.source?.path,
          ]),
        ];
      case 'link':
      case 'project-create':
      case 'status':
        return [];
    }
  }
  private async observeUncertain(change: CommandChange): Promise<void> {
    if (change.kind !== 'task' && change.kind !== 'cleanup') return;
    const path = planPath(change.plan);
    if (path === undefined) return;
    try {
      const page = await this.read(() => this.ctx.api.tasks.list({ path, limit: 50 }));
      for (const node of page.items.filter((t) => t.parentTarget === undefined).slice(0, 5))
        await this.readTree(node.target, node.revision);
    } catch {
      // The durable unknown receipt remains authoritative; read failure never permits replay.
      this.ctx.actual([...this.actual.values()]);
    }
  }
  private async readback(
    receipt: NonNullable<WriteResult['receipt']>,
    change: CommandChange,
  ): Promise<void> {
    if ('contentContinuity' in receipt) {
      await this.readContent(receipt, change);
      return;
    }
    if ('original' in receipt) {
      await this.readStatus(receipt);
      return;
    }
    if ('noteEffects' in receipt) return this.readNote(receipt, change);
    const project = 'project' in receipt ? receipt.project : undefined;
    if (project === undefined)
      throw new CommandFailure(
        'READBACK',
        commandMessage('The project write finished without a verified result.'),
      );
    const current = await this.read(() => required(this.ctx.api.projects).get(project.target));
    if (current.target !== project.target || current.revision !== project.revision)
      throw new CommandFailure(
        'READBACK',
        commandMessage('The project changed again before it could be verified.'),
      );
    this.projects.set(current.target, current);
    this.ctx.observeProject(current);
    if (change.kind === 'project-create') {
      this.createdProjects.set(change.id, current);
      this.ctx.createdProject(current);
    }
    if (change.kind === 'project-move') await this.readProjectMove(receipt, change, current);
  }
  private async readProjectMove(
    receipt: ProjectMutationReceiptV1,
    change: Extract<CommandChange, { kind: 'project-move' }>,
    current: ProjectDtoV1,
  ): Promise<void> {
    if (receipt.task === undefined)
      throw new CommandFailure(
        'READBACK',
        commandMessage(
          'The moved task could not be identified. Review the source and destination.',
        ),
      );
    const moved = required(receipt.task);
    const task = await this.read(() => this.ctx.api.tasks.get(moved.target));
    if (task.revision !== receipt.task.revision || task.source.path !== current.path)
      throw new CommandFailure(
        'READBACK',
        commandMessage('The moved task changed before it could be verified.'),
      );
    await this.readTree(task.target, task.revision);
    this.ctx.focusChanges(
      new Map([[change.before.target, { target: task.target, revision: task.revision }]]),
    );
  }
  private async readNote(receipt: NoteMutationReceiptV1, change: CommandChange): Promise<void> {
    const note = receipt.note;
    if (note === undefined)
      throw new CommandFailure(
        'READBACK',
        commandMessage('The note write finished without a verified result.'),
      );
    this.notes.set(receipt.plan, note);
    if (change.kind === 'note' && change.plan.kind === 'edit' && receipt.section === undefined)
      throw new CommandFailure('READBACK', commandMessage(changedNoteSectionReadbackMessage));
    const request = {
      selector:
        receipt.section === undefined
          ? { target: note.target, expectedRevision: note.revision }
          : { section: receipt.section },
      limitCharacters: 12000,
    };
    const current = await this.read(() => required(this.ctx.api.notes).read(request));
    if (current.note.target !== note.target || current.note.revision !== note.revision)
      throw new CommandFailure(
        'READBACK',
        commandMessage('The note changed before its edited section could be verified.'),
      );
    this.ctx.observeNote({ ...current, request });
    this.changedPaths.add(current.note.path);
  }
  private async readContent(receipt: TaskContentReceiptV1, change: CommandChange): Promise<void> {
    const correspondence = receipt.contentContinuity.correspondence;
    if (correspondence.state !== 'complete')
      throw new CommandFailure('READBACK', commandMessage(unidentifiedWrittenTasksMessage));
    this.accepted.set(
      receipt.plan,
      new Map(
        correspondence.tasks.map((t) => [
          t.preparedTarget,
          { target: t.committedTarget, revision: t.committedRevision },
        ]),
      ),
    );
    const root = correspondence.root;
    if (root !== null) await this.readTree(root.target, root.revision);
    else this.ctx.actual([...this.actual.values()]);
    await this.readAffectedRoots(receipt.plan, change, root?.target);
    const affected = this.affectedFocus(change);
    const continuations = new Map<string, { target: string; revision: string } | null>();
    for (const selected of affected) {
      const next = this.accepted.get(receipt.plan)?.get(selected.target);
      if (next === undefined) continuations.set(selected.target, null);
      else {
        const current = await this.read(() => this.ctx.api.tasks.get(next.target));
        if (current.revision !== next.revision)
          throw new CommandFailure(
            'READBACK',
            commandMessage('The selected task changed before it could be verified.'),
          );
        continuations.set(selected.target, next);
      }
    }
    this.ctx.focusChanges(continuations);
    this.verified.add(receipt.plan);
  }
  private async readAffectedRoots(
    plan: string,
    change: CommandChange,
    root: string | undefined,
  ): Promise<void> {
    if (change.kind !== 'task' || change.plan.affected === undefined) return;
    for (const after of change.plan.affected.after) {
      const next = this.accepted.get(plan)?.get(after.target);
      if (next === undefined)
        throw new CommandFailure(
          'READBACK',
          commandMessage('An affected hierarchy root could not be verified.'),
        );
      if (next.target !== root) await this.readTree(next.target, next.revision);
    }
  }
  private affectedFocus(change: CommandChange): readonly CommandFocus[] {
    const targets = new Set<string>();
    if (change.kind === 'status') targets.add(change.target);
    if (change.kind === 'dependencies')
      for (const node of dependencyTasks(change.preview)) targets.add(node.target);
    if (change.kind === 'project-move') targets.add(change.before.target);
    if (change.kind === 'task' || change.kind === 'cleanup') {
      for (const view of commandPlanViews(change.plan)) {
        treeTargets(view.before, targets);
        treeTargets(view.after, targets);
      }
    }
    return this.ctx
      .focus()
      .filter(
        (entry) =>
          entry.kind === 'task' &&
          (targets.has(entry.target) ||
            ((change.kind === 'task' || change.kind === 'cleanup') &&
              entry.plan === change.plan.target)),
      );
  }
  private clearAffectedFocus(change: CommandChange): void {
    this.ctx.focusChanges(new Map(this.affectedFocus(change).map((entry) => [entry.target, null])));
  }
  private async readStatus(receipt: MutationReceiptV1): Promise<void> {
    const root = required(this.statusRoots.get(receipt.original.target)).target;
    this.actual.delete(root);
    this.ctx.actual([...this.actual.values()]);
    if (receipt.original.state !== 'retained')
      this.ctx.focusChanges(
        new Map(
          [receipt.original.target, ...(this.statusFocus.get(receipt.original.target) ?? [])].map(
            (target) => [target, null],
          ),
        ),
      );
    if (receipt.original.state === 'unproven')
      throw new CommandFailure(
        'READBACK',
        commandMessage('The task changed, but its final state could not be verified.'),
      );
    if (receipt.original.state === 'retained') {
      await this.readTree(receipt.original.target);
      const current = await this.read(() => this.ctx.api.tasks.get(receipt.original.target));
      this.ctx.focusChanges(
        new Map([
          [receipt.original.target, { target: current.target, revision: current.revision }],
        ]),
      );
    } else {
      this.ctx.focusChanges(new Map([[receipt.original.target, null]]));
      if (root !== receipt.original.target) await this.readTree(root);
    }
    if (receipt.next !== undefined) await this.readTree(receipt.next.target);
    this.ctx.actual([...this.actual.values()]);
  }
  private async taskAncestry(
    target: string,
    expectedRevision?: string,
  ): Promise<readonly TaskDtoV1[]> {
    const timing = { now: this.ctx.now, deadline: this.ctx.now() + 5000 };
    const get = (handle: string): Promise<TaskDtoV1> =>
      commandRead(this.ctx.api, () => this.ctx.api.tasks.get(handle), this.signal, timing);
    let node = await get(target);
    if (expectedRevision !== undefined && node.revision !== expectedRevision)
      throw new CommandFailure(
        'READBACK',
        commandMessage('The task changed before its current tree could be verified.'),
      );
    const seen = new Set<string>();
    const ancestry = [node];
    while (node.parentTarget !== undefined) {
      if (seen.has(node.target) || seen.size >= 4000)
        throw new CommandFailure(
          'READBACK',
          commandMessage('The task ancestry could not be verified within its limit.'),
        );
      seen.add(node.target);
      node = await get(node.parentTarget);
      ancestry.push(node);
    }
    return ancestry;
  }
  private async rootReference(target: string, expectedRevision?: string): Promise<TaskDtoV1> {
    const ancestry = await this.taskAncestry(target, expectedRevision);
    return required(ancestry[ancestry.length - 1]);
  }
  private async readTree(target: string, expectedRevision?: string): Promise<void> {
    const root = await this.rootReference(target, expectedRevision);
    const initial = await this.read(() =>
      required(this.ctx.api.tasks.tree)({
        target: root.target,
        expectedRevision: root.revision,
        limit: 500,
      }),
    );
    const page = await this.completeReadback(initial);
    if (page.tree.source !== undefined) this.changedPaths.add(page.tree.source.path);
    this.actual.set(page.tree.target, page.tree);
    this.ctx.observeTree(page);
    this.ctx.actual([...this.actual.values()]);
  }
  private async completeReadback(initial: TaskTreePageV1): Promise<TaskTreePageV1> {
    try {
      return await canonicalCommandTree(this.ctx.api, initial, this.signal, {
        now: this.ctx.now,
        deadline: this.ctx.now() + 5000,
      });
    } catch (cause) {
      if (cause instanceof CommandFailure && cause.code === 'CANCELLED') throw cause;
      throw new CommandFailure('READBACK', commandMessage(completeWriteReadbackMessage));
    }
  }
  private dependencyOperation(
    change: Extract<CommandChange, { kind: 'dependencies' }>,
    request: CommandJournalEntry['request'],
  ): () => Promise<WriteResult> {
    if (change.providerEpoch !== this.ctx.api.info.providerEpoch)
      throw new CommandFailure('REVIEW_REQUIRED', commandMessage('Review this preview again.'));
    required(this.ctx.api.tasks.dependencies);
    const edit = required(this.ctx.api.tasks.editDependencies);
    const input = {
      ...reviewedDependencies(change.preview),
      expectedGeneration: change.preview.generation,
      ...request,
    };
    return () => edit(input, { signal: this.signal });
  }
  private async operation(
    change: Exclude<CommandChange, { kind: 'link' }>,
    request: { requestId: string; expiresAt: number },
  ): Promise<() => Promise<WriteResult>> {
    if (change.kind === 'dependencies') return this.dependencyOperation(change, request);
    if (change.kind === 'task' || change.kind === 'cleanup' || change.kind === 'note')
      return this.contentOperation(change, request);
    if (change.kind === 'project-create') {
      try {
        const schema = await this.read(() => required(this.ctx.api.projects).schema());
        if (!sameProjectSchema(change.schema, schema))
          throw new CommandFailure('PROJECT_SCHEMA', commandMessage(changedProjectSettingsMessage));
        validateCommandProject(schema, change);
        await validateProjectTaskStatuses(change.tasks, () =>
          this.read(() => this.ctx.api.tasks.statuses()),
        );
      } catch (cause) {
        return async () => ({
          ok: false,
          effects: 'unchanged',
          recovery: 'reread',
          error: {
            code: 'REVISION_CONFLICT',
            category: 'conflict',
            message:
              cause instanceof Error
                ? cause.message
                : commandMessage('Project settings could not be checked.'),
          },
        });
      }
      return () =>
        required(this.ctx.api.projects).create(
          {
            name: change.name,
            ...(change.fields === undefined ? {} : { fields: change.fields }),
            ...(change.statusId === undefined ? {} : { statusId: change.statusId }),
            ...request,
          },
          { signal: this.signal },
        );
    }
    if (change.kind === 'project-move')
      return () =>
        required(this.ctx.api.projects).moveTask(
          {
            target: change.destination.target,
            expectedRevision: change.destination.revision,
            taskTarget: change.before.target,
            expectedTaskRevision: change.before.revision,
            ...request,
          },
          { signal: this.signal },
        );
    if (change.kind === 'project')
      return () =>
        required(this.ctx.api.projects).update(
          {
            target: change.before.target,
            expectedRevision: change.before.revision,
            ...(change.fields === undefined ? {} : { fields: change.fields }),
            ...(change.statusId === undefined ? {} : { statusId: change.statusId }),
            ...request,
          },
          { signal: this.signal },
        );
    return this.statusOperation(change, request);
  }
  private async statusOperation(
    change: Extract<CommandChange, { kind: 'status' }>,
    request: { requestId: string; expiresAt: number },
  ): Promise<() => Promise<WriteResult>> {
    const target =
      change.plan === undefined
        ? { target: change.target, revision: change.revision }
        : this.accepted.get(change.plan)?.get(change.target);
    if (target === undefined)
      throw new CommandFailure(
        'CORRESPONDENCE',
        commandMessage('The saved task has no exact correspondence. Review its status separately.'),
      );
    const root = await this.rootReference(target.target, target.revision);
    this.statusRoots.set(target.target, root);
    const affectedFocus: string[] = [];
    for (const selection of this.ctx.focus()) {
      if (selection.kind !== 'task' || selection.plan !== undefined) continue;
      if ((await this.taskAncestry(selection.target)).some((node) => node.target === target.target))
        affectedFocus.push(selection.target);
    }
    this.statusFocus.set(target.target, affectedFocus);
    return () =>
      this.ctx.api.tasks.setStatus(
        {
          target: target.target,
          expectedRevision: target.revision,
          symbol: change.symbol,
          ...request,
        },
        { signal: this.signal },
      );
  }
  private contentOperation(
    change: Extract<CommandChange, { kind: 'task' | 'cleanup' | 'note' }>,
    request: { requestId: string; expiresAt: number },
  ): () => Promise<WriteResult> {
    const plan = change.plan;
    if (plan.expiresAt <= this.ctx.now())
      throw new CommandFailure(
        'EXPIRED',
        commandMessage('This preview expired. Review a refreshed proposal before saving.'),
      );
    const input = { plan: plan.target, expectedPlanRevision: plan.revision, ...request };
    if (change.kind === 'note')
      return () =>
        required(this.ctx.api.notes)[plan.kind === 'create' ? 'create' : 'apply'](input, {
          signal: this.signal,
        });
    return () =>
      required(plan.kind === 'create' ? this.ctx.api.tasks.create : this.ctx.api.tasks.apply)(
        input,
        { signal: this.signal },
      );
  }
}

function materializedLinkOperation(
  change: Extract<CommandChange, { kind: 'link' }>,
  text: string,
): TaskContentOperationV1 {
  if (change.field === 'comment')
    return { type: 'update-comment', target: required(change.comment), text };
  if (change.field === 'description') return { type: 'description', target: change.target, text };
  return {
    type: 'patch',
    target: change.target,
    patch: { markdownTitle: { type: 'set', value: text } },
  };
}
