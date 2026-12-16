import { Modal, Notice, type App } from 'obsidian';
import { uiText } from '../languages/messages';
import type { MoveRecovery, TaskApplicationApi, TaskRef, TaskSnapshot } from '../tasks';
import { runAsyncAction } from './runAsyncAction';

export class TaskMoveRecoveryModal extends Modal {
  constructor(
    app: App,
    private readonly tasks_abyssPrivate: TaskApplicationApi,
    private readonly recovery_abyssPrivate: MoveRecovery,
  ) {
    super(app);
    this.modalEl.addClass('abyss-task-move-recovery', 'abyss-scroll-root');
  }

  override onOpen(): void {
    this.renderChoices_abyssPrivate();
  }

  override onClose(): void {
    this.contentEl.empty();
  }

  private renderChoices_abyssPrivate(): void {
    this.contentEl.empty();
    this.contentEl.createEl('h3', { text: uiText('taskMoveNeedsAttention') });
    this.contentEl.createEl('p', {
      text: uiText('theTaskWasCopiedToValueBut', {
        targetPath: this.recovery_abyssPrivate.targetPath,
        filePath: this.recovery_abyssPrivate.source.filePath,
      }),
    });
    const actions = this.contentEl.createDiv({ cls: 'abyss-task-move-recovery-actions' });
    const keep = actions.createEl('button', { text: uiText('keepBoth') });
    keep.addEventListener('click', () => {
      this.close();
    });
    const remove = actions.createEl('button', { text: uiText('removeOriginal') });
    remove.addEventListener('click', () => {
      runAsyncAction(this.resolveOriginal_abyssPrivate(), uiText('couldNotResolveOriginalTask'));
    });
  }

  private async resolveOriginal_abyssPrivate(): Promise<void> {
    const resolution = this.tasks_abyssPrivate.queries.resolve(this.recovery_abyssPrivate.source);
    switch (resolution.type) {
      case 'exact':
        await this.removeOriginal_abyssPrivate(resolution.task.ref);
        break;
      case 'rebased':
        this.renderConflict_abyssPrivate(resolution.current);
        break;
      case 'uncertain':
      case 'visual':
        this.renderStopped_abyssPrivate(uiText('theOriginalTaskCouldNotBeIdentified'));
        break;
      case 'not-found':
        this.renderStopped_abyssPrivate(uiText('theOriginalTaskCouldNotBeFound'));
        break;
      case 'ambiguous':
        this.renderStopped_abyssPrivate(uiText('multiplePossibleOriginalsWereFoundNothingWas'));
        break;
    }
  }

  private renderConflict_abyssPrivate(current: TaskSnapshot): void {
    this.contentEl.empty();
    this.contentEl.createEl('h3', { text: uiText('originalTaskChanged') });
    this.contentEl.createEl('p', {
      text: uiText('theOriginalChangedSinceTheMoveReview'),
    });
    this.contentEl.createEl('pre', {
      text: current.source.originalBlock,
    });
    const actions = this.contentEl.createDiv({ cls: 'abyss-task-move-recovery-actions' });
    const keep = actions.createEl('button', { text: uiText('keepBoth') });
    keep.addEventListener('click', () => {
      this.close();
    });
    const remove = actions.createEl('button', { text: uiText('removeChangedOriginal') });
    remove.addEventListener('click', () => {
      runAsyncAction(
        this.removeOriginal_abyssPrivate(current.ref),
        uiText('couldNotRemoveOriginalTask'),
      );
    });
  }

  private renderStopped_abyssPrivate(message: string): void {
    this.contentEl.empty();
    this.contentEl.createEl('h3', { text: uiText('originalWasNotRemoved') });
    this.contentEl.createEl('p', { text: message });
    const close = this.contentEl.createEl('button', { text: uiText('close') });
    close.addEventListener('click', () => {
      this.close();
    });
  }

  private renderRemovalUnknown_abyssPrivate(path: string): void {
    this.contentEl.empty();
    this.contentEl.createEl('h3', { text: uiText('originalRemovalStateIsUnknown') });
    this.contentEl.createEl('p', {
      text: uiText('couldNotConfirmWhetherTheOriginalIn', {
        path,
        path2: path,
        targetPath: this.recovery_abyssPrivate.targetPath,
      }),
    });
    const close = this.contentEl.createEl('button', { text: uiText('close') });
    close.addEventListener('click', () => {
      this.close();
    });
  }

  private async removeOriginal_abyssPrivate(ref: TaskRef): Promise<void> {
    const result = await this.tasks_abyssPrivate.execute({ type: 'delete', ref });
    if (result.type === 'ok') {
      new Notice(uiText('originalTaskRemoved'));
      this.close();
      return;
    }
    if (result.type === 'conflict') {
      this.renderConflict_abyssPrivate(result.current);
      return;
    }
    if (result.type === 'not-found') {
      this.renderStopped_abyssPrivate(uiText('theOriginalTaskCouldNotBeFound'));
      return;
    }
    if (result.type === 'ambiguous') {
      this.renderStopped_abyssPrivate(uiText('multiplePossibleOriginalsWereFoundNothingWas'));
      return;
    }
    if (result.type === 'io-error' && result.contentState === 'unknown') {
      this.renderRemovalUnknown_abyssPrivate(
        result.path ?? this.recovery_abyssPrivate.source.filePath,
      );
      return;
    }
    this.renderStopped_abyssPrivate(uiText('theOriginalCouldNotBeRemovedSafely'));
  }
}
