import { Notice, type App } from 'obsidian';
import { uiFragment, uiText } from '../languages/messages';
import type { StatusRegistry } from '../status/StatusRegistry';
import {
  parseRecurrenceRule,
  type TaskApplicationApi,
  type TaskCommandResult,
  type TaskHierarchyRecovery,
  type TaskSnapshot,
} from '../tasks';
import { noInteractionOwnership, type InteractionOwnershipPort } from './interactionOwnership';
import { TaskArchiveRecoveryModal } from './TaskArchiveRecoveryModal';
import { TaskMoveRecoveryModal } from './TaskMoveRecoveryModal';
import type { TaskSelectionNode } from './taskSelection';

interface CompletionConfirmationTask {
  readonly status: string;
  readonly recurrence?: string;
  readonly onCompletion: 'keep' | 'delete';
}

let dismissActiveCompletionConfirmation: (() => void) | undefined;

interface CompletionConfirmationUi {
  readonly surface: HTMLElement;
  readonly cancel: HTMLButtonElement;
  readonly confirm: HTMLButtonElement;
}

function createCompletionConfirmationUi(ownerDocument: Document): CompletionConfirmationUi {
  const surface = ownerDocument.body.createDiv({
    cls: 'abyss-recurrence-delete-confirm',
    attr: {
      role: 'alertdialog',
      'aria-modal': 'true',
      'aria-labelledby': 'abyss-recurrence-delete-confirm-title',
      'aria-describedby': 'abyss-recurrence-delete-confirm-description',
    },
  });
  const dialog = surface.createDiv({ cls: 'abyss-recurrence-delete-confirm-dialog' });
  dialog.createEl('h3', {
    cls: 'abyss-recurrence-delete-confirm-title',
    text: uiText('deleteCompletedTaskLabel'),
    attr: { id: 'abyss-recurrence-delete-confirm-title' },
  });
  dialog.createEl('p', {
    cls: 'abyss-recurrence-delete-confirm-description',
    text: uiText('theCompleteTaskAndItsSubTasks'),
    attr: { id: 'abyss-recurrence-delete-confirm-description' },
  });
  const actions = dialog.createDiv({ cls: 'abyss-recurrence-delete-confirm-actions' });
  const cancel = actions.createEl('button', { text: uiText('cancel'), attr: { type: 'button' } });
  const confirm = actions.createEl('button', {
    cls: 'mod-warning abyss-recurrence-delete-confirm-button',
    text: uiText('deleteCompletedTask'),
    attr: { type: 'button' },
  });
  return { surface, cancel, confirm };
}

export function requestTaskCompletion(
  task: CompletionConfirmationTask,
  onConfirm: () => void | Promise<unknown>,
  interactionOwnership: InteractionOwnershipPort = noInteractionOwnership,
  teardownSignal?: AbortSignal,
): Promise<void> {
  if (!requiresCompletionConfirmation(task)) {
    try {
      return Promise.resolve(onConfirm()).then(() => undefined);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }
  if (teardownSignal?.aborted ?? false) return Promise.resolve();

  return showCompletionConfirmation(
    onConfirm,
    interactionOwnership,
    teardownSignal,
    activeDocument,
  );
}

export function requestTaskStatusChange(
  ...[task, symbol, registry, commit, ownership, teardownSignal]: [
    TaskSelectionNode,
    string | undefined,
    StatusRegistry,
    () => Promise<void>,
    InteractionOwnershipPort,
    AbortSignal,
  ]
): Promise<void> {
  return symbol === undefined || registry.bySymbol(symbol)?.type === 'done'
    ? requestTaskCompletion(task, commit, ownership, teardownSignal)
    : commit();
}

function requiresCompletionConfirmation(task: CompletionConfirmationTask): boolean {
  const recurrence = task.recurrence;
  return (
    task.status !== 'done' &&
    task.onCompletion === 'delete' &&
    recurrence !== undefined &&
    parseRecurrenceRule(recurrence).type !== 'valid'
  );
}

function focusTrapTarget(
  event: KeyboardEvent,
  active: Element | null,
  ui: CompletionConfirmationUi,
): HTMLButtonElement | undefined {
  if (event.shiftKey && active === ui.cancel) return ui.confirm;
  if ((!event.shiftKey && active === ui.confirm) || !ui.surface.contains(active)) return ui.cancel;
  return undefined;
}

function showCompletionConfirmation(
  onConfirm: () => void | Promise<unknown>,
  interactionOwnership: InteractionOwnershipPort,
  teardownSignal: AbortSignal | undefined,
  ownerDocument: Document,
): Promise<void> {
  const ownerWindow = ownerDocument.defaultView;
  const isOwnerHTMLElement = (element: Element | null): element is HTMLElement =>
    ownerWindow !== null && element instanceof ownerWindow.HTMLElement;

  return new Promise<void>((resolve, reject) => {
    dismissActiveCompletionConfirmation?.();
    const previousFocus = ownerDocument.activeElement;
    const ownershipToken = interactionOwnership.acquire({ blocksShortcuts: true });
    const ui = createCompletionConfirmationUi(ownerDocument);
    const { surface, cancel, confirm } = ui;

    let removed = false;
    const remove = (): boolean => {
      if (removed) return false;
      removed = true;
      surface.remove();
      ownerDocument.removeEventListener('keydown', onKeyDown, true);
      teardownSignal?.removeEventListener('abort', onTeardown);
      ownershipToken.release();
      if (dismissActiveCompletionConfirmation === dismiss) {
        dismissActiveCompletionConfirmation = undefined;
      }
      return true;
    };
    const cancelCompletion = (restoreFocus: boolean): void => {
      if (!remove()) return;
      if (restoreFocus && isOwnerHTMLElement(previousFocus) && previousFocus.isConnected) {
        previousFocus.focus();
      }
      resolve();
    };
    const confirmCompletion = (): void => {
      if (!remove()) return;
      if (isOwnerHTMLElement(previousFocus) && previousFocus.isConnected) previousFocus.focus();
      Promise.resolve()
        .then(onConfirm)
        .then(() => {
          resolve();
        }, reject);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Tab') {
        const target = focusTrapTarget(event, ownerDocument.activeElement, ui);
        if (target != null) {
          event.preventDefault();
          target.focus();
        }
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        cancelCompletion(true);
      }
    };
    const dismiss = (): void => {
      cancelCompletion(false);
    };
    const onTeardown = (): void => {
      dismiss();
    };
    cancel.addEventListener('click', () => {
      cancelCompletion(true);
    });
    confirm.addEventListener('click', confirmCompletion);
    surface.addEventListener('click', (event) => {
      if (event.target === surface) cancelCompletion(true);
    });
    ownerDocument.addEventListener('keydown', onKeyDown, true);
    teardownSignal?.addEventListener('abort', onTeardown, { once: true });
    dismissActiveCompletionConfirmation = dismiss;
    cancel.focus();
  });
}

/** The one word a successful command still owes the reader, shared with the tracking surfaces. */
export const shortEntryNotice = (): string => uiText('trackingUnderAMinuteWasNotSaved');

function droppedShortSession(result: TaskCommandResult): boolean {
  if (result.type !== 'ok') return false;
  const outcome = result.outcome;
  return (
    (outcome.type === 'task' || outcome.type === 'stopped') && outcome.discardedShortEntry === true
  );
}

export function presentTaskCommandResult(result: TaskCommandResult): void {
  if (result.type === 'ok') {
    if (droppedShortSession(result)) new Notice(shortEntryNotice());
    if (result.outcome.type === 'deleted' && result.outcome.noteCleanupWarning !== undefined) {
      const { cause, path } = result.outcome.noteCleanupWarning;
      new Notice(
        cause === 'read-failed'
          ? uiText('taskDeletedButTheEmptyNoteCould', { path })
          : uiText('taskDeletedButNoteCleanupCouldNot', { path }),
      );
    }
    return;
  }
  new Notice(describeCommandError(result).message);
}

interface CommandErrorDescription {
  readonly message: string;
  readonly requiresRecovery: boolean;
}

const PENDING_TASK_EDIT_CAUSE = 'pending-task-edit';

/** A write refused because another change to the same task is still being saved. */
export const PENDING_TASK_EDIT_RESULT: TaskCommandResult = {
  type: 'io-error',
  cause: PENDING_TASK_EDIT_CAUSE,
  contentState: 'unchanged',
};

function describeIoError(cause: string): CommandErrorDescription {
  if (cause === PENDING_TASK_EDIT_CAUSE)
    return {
      message: uiText('anotherChangeToThisTaskIsStill'),
      requiresRecovery: false,
    };
  return { message: uiText('failedToUpdateTaskPleaseTryAgain'), requiresRecovery: true };
}

function describeBlocked(result: Extract<TaskCommandResult, { readonly type: 'blocked' }>): string {
  const first = result.blockers[0];
  if (first === undefined) return uiText('completeThePrerequisitesOrRemoveTheDependencies');
  const action =
    first.type === 'resolved'
      ? uiText('completeValue', { title: first.task.node.title })
      : uiText('resolveDuplicateDependencyIdValue', { dependencyId: first.dependencyId });
  const remaining = result.blockers.length - 1;
  const suffix = remaining > 0 ? uiText('valueMore', { value: remaining }) : '';
  return uiText('valueOrRemoveTheDependencyFirstValue', { action, suffix });
}

function describeHierarchyPartial(recovery: TaskHierarchyRecovery): CommandErrorDescription {
  return {
    message:
      recovery.state === 'unknown'
        ? uiText('theHierarchyTransferSFinalStateIs', {
            sourcePath: recovery.sourcePath,
            destinationPath: recovery.destinationPath,
          })
        : uiText('theTaskWasCopiedToValueButTheOriginalRemainsInValue', {
            destinationPath: recovery.destinationPath,
            sourcePath: recovery.sourcePath,
          }),
    requiresRecovery: true,
  };
}

function describeCommandError(
  result: Exclude<TaskCommandResult, { readonly type: 'ok' }>,
): CommandErrorDescription {
  switch (result.type) {
    case 'blocked':
      return {
        message: describeBlocked(result),
        requiresRecovery: false,
      };
    case 'conflict':
      return {
        message: uiText('thisTaskChangedBeforeTheUpdateCould'),
        requiresRecovery: true,
      };
    case 'ambiguous':
      return {
        message: uiText('multipleMatchingTasksWereFoundReopenThe'),
        requiresRecovery: true,
      };
    case 'not-found':
      return { message: uiText('thisTaskNoLongerExists'), requiresRecovery: true };
    case 'invalid':
      return {
        message: result.issues.some((issue) => issue.code === 'unsafe-comment-continuation')
          ? uiText('couldNotSaveCommentAStructuralMarker')
          : uiText('theTaskUpdateIsInvalidAndWas'),
        requiresRecovery: false,
      };
    case 'io-error':
      return describeIoError(result.cause);
    case 'partial':
      if (result.operation === 'hierarchy') return describeHierarchyPartial(result.recovery);
      return {
        message: uiText('theTaskWasCopiedButTheOriginal'),
        requiresRecovery: true,
      };
  }
}

export function presentTaskMoveResult(
  app: App,
  tasks: TaskApplicationApi,
  result: TaskCommandResult,
): void {
  if (result.type === 'partial' && result.operation === 'move') {
    new TaskMoveRecoveryModal(app, tasks, result.recovery).open();
    return;
  }
  if (result.type === 'io-error' && result.contentState === 'unknown') {
    const target = result.path ?? uiFragment('theTargetFile');
    new Notice(uiText('couldNotConfirmWhetherTheMoveTo', { target }));
    return;
  }
  presentTaskCommandResult(result);
}

export function presentTaskArchiveResult(
  app: App,
  tasks: TaskApplicationApi,
  result: TaskCommandResult,
): void {
  if (result.type === 'partial' && result.operation === 'archive') {
    new TaskArchiveRecoveryModal(app, tasks, result.recovery).open();
    return;
  }
  if (result.type === 'io-error' && result.contentState === 'unknown') {
    const target = result.path ?? uiFragment('theArchiveFile');
    new Notice(uiText('couldNotConfirmWhetherTheArchiveWrite', { target }));
    return;
  }
  presentTaskCommandResult(result);
}

export function presentTaskCreationResult(
  result: TaskCommandResult,
  options: { readonly announceSuccess: boolean } = { announceSuccess: true },
): void {
  const description = describeTaskCreationResult(result);
  if (description.kind === 'success') {
    if (!options.announceSuccess || description.task === undefined) return;
    new Notice(description.message);
    return;
  }
  new Notice(description.message);
}

export interface CreationResultDescription {
  readonly kind: 'success' | 'error';
  readonly message: string;
  readonly ariaLive: 'polite' | 'assertive';
  readonly task?: TaskSnapshot;
  readonly requiresRecovery: boolean;
}

export function describeTaskCreationResult(result: TaskCommandResult): CreationResultDescription {
  if (result.type === 'ok') {
    if (result.outcome.type !== 'task') {
      return {
        kind: 'success',
        message: '',
        ariaLive: 'polite',
        requiresRecovery: false,
      };
    }
    const path = result.outcome.task.source.filePath;
    return {
      kind: 'success',
      message: uiText('taskAddedToValue', { value: path.split('/').pop() ?? path }),
      ariaLive: 'polite',
      task: result.outcome.task,
      requiresRecovery: false,
    };
  }

  if (result.type === 'invalid') {
    const unavailable = result.issues.some((issue) => issue.code === 'destination-unavailable');
    return {
      kind: 'error',
      message: unavailable
        ? uiText('noTargetFileFoundForTask')
        : uiText('theNewTaskIsInvalidAndWas'),
      ariaLive: 'assertive',
      requiresRecovery: unavailable,
    };
  }

  if (result.type === 'io-error') {
    return {
      kind: 'error',
      message: uiText('failedToCreateTaskPleaseTryAgain'),
      ariaLive: 'assertive',
      requiresRecovery: true,
    };
  }

  const error = describeCommandError(result);
  return {
    kind: 'error',
    message: error.message,
    ariaLive: 'assertive',
    requiresRecovery: error.requiresRecovery,
  };
}
