import { Modal, Notice, type App } from 'obsidian';
import { uiText } from '../languages/messages';
import type { ArchiveRecovery, TaskApplicationApi } from '../tasks';
import { runAsyncAction } from './runAsyncAction';

export class TaskArchiveRecoveryModal extends Modal {
  constructor(
    app: App,
    private readonly tasks_abyssPrivate: TaskApplicationApi,
    private readonly recovery_abyssPrivate: ArchiveRecovery,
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
    this.contentEl.createEl('h3', { text: uiText('taskArchiveNeedsAttention') });
    this.contentEl.createEl('p', {
      text:
        this.recovery_abyssPrivate.state === 'source-removal-unknown'
          ? uiText('theTaskWasWrittenToValueBut', {
              targetPath: this.recovery_abyssPrivate.targetPath,
              filePath: this.recovery_abyssPrivate.source.filePath,
            })
          : uiText('theArchiveWriteToValueNeedsVerification', {
              targetPath: this.recovery_abyssPrivate.targetPath,
              filePath: this.recovery_abyssPrivate.source.filePath,
            }),
    });
    const actions = this.contentEl.createDiv({ cls: 'abyss-task-move-recovery-actions' });
    const close = actions.createEl('button', { text: uiText('close') });
    close.addEventListener('click', () => {
      this.close();
    });
    const retry = actions.createEl('button', { text: uiText('verifyAndRetry') });
    retry.addEventListener('click', () => {
      runAsyncAction(this.retry_abyssPrivate(), uiText('couldNotRetryTaskArchive'));
    });
  }

  private async retry_abyssPrivate(): Promise<void> {
    const result = await this.tasks_abyssPrivate.execute({
      type: 'archive',
      ref: this.recovery_abyssPrivate.source,
    });
    if (result.type === 'ok' && result.outcome.type === 'archived') {
      new Notice(uiText('taskArchived'));
      this.close();
      return;
    }
    if (result.type === 'partial' && result.operation === 'archive') {
      this.renderStopped_abyssPrivate(
        uiText('theArchiveOrOriginalChangedInspectValue', {
          targetPath: result.recovery.targetPath,
          filePath: result.recovery.source.filePath,
        }),
      );
      return;
    }
    this.renderStopped_abyssPrivate(
      uiText('theTaskCouldNotBeArchivedSafely', {
        targetPath: this.recovery_abyssPrivate.targetPath,
        filePath: this.recovery_abyssPrivate.source.filePath,
      }),
    );
  }

  private renderStopped_abyssPrivate(message: string): void {
    this.contentEl.empty();
    this.contentEl.createEl('h3', { text: uiText('taskWasNotArchived') });
    this.contentEl.createEl('p', { text: message });
    const close = this.contentEl.createEl('button', { text: uiText('close') });
    close.addEventListener('click', () => {
      this.close();
    });
  }
}
