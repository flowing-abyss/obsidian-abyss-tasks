import { Modal, Notice, type App } from 'obsidian';
import { countWord, uiText } from '../languages/messages';
import { isImeOwnedEvent } from '../ui/ime';
import type { TagManager, VaultTagRenameResult } from './TagManager';

type RenameScope = 'exact' | 'prefix';
type RenameTagModalDependencies = [
  app: App,
  tagManager: TagManager,
  currentTag: string,
  onRenamed: () => void,
  renameScope?: RenameScope,
];

function displayTag(value: string): string {
  const trimmed = value.trim();
  return trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
}

function fileLabel(count: number): string {
  return uiText('valueFileValue', { count, value2: countWord('file', count) });
}

function presentResult(result: VaultTagRenameResult): boolean {
  if (result.type === 'invalid') {
    const messages = {
      'tag-appearance-conflict': uiText('tagAppearanceConflict'),
      'view-state-conflict': uiText('chooseAnotherTagSavedViewPreferencesWould'),
      'view-state-unavailable': uiText('savedViewStateIsUnavailableTagRename'),
      'same-tag': uiText('chooseADifferentTag'),
      'invalid-tag': uiText('enterAValidTagWithoutSpacesEmpty'),
    };
    new Notice(messages[result.reason]);
    return false;
  }
  if (result.type === 'settings-error') {
    new Notice(
      uiText('warningVaultTagsChangedInValueBut', {
        value: fileLabel(result.changedFiles.length),
        value2: fileLabel(result.failedFiles.length),
      }),
      8000,
    );
    return true;
  }
  if (result.type === 'partial') {
    new Notice(
      uiText('warningTagRenameIncompleteValueChangedValue', {
        value: fileLabel(result.changedFiles.length),
        value2: fileLabel(result.failedFiles.length),
      }),
      8000,
    );
    return true;
  }
  new Notice(uiText('tagRenamedAcrossValue', { value: fileLabel(result.changedFiles.length) }));
  return true;
}

export class RenameTagModal extends Modal {
  private input!: HTMLInputElement;
  private readonly tagManager: TagManager;
  private readonly currentTag: string;
  private readonly onRenamed: () => void;
  private readonly renameScope: RenameScope;

  constructor(...dependencies: RenameTagModalDependencies) {
    const [app, tagManager, currentTag, onRenamed, renameScope = 'exact'] = dependencies;
    super(app);
    this.modalEl.addClass('abyss-scroll-surface', 'abyss-scroll-root');
    this.tagManager = tagManager;
    this.currentTag = currentTag;
    this.onRenamed = onRenamed;
    this.renameScope = renameScope;
  }

  override onOpen(): void {
    const { contentEl } = this;
    contentEl.addClass('abyss-rename-tag-modal');
    contentEl.createEl('h3', {
      text:
        this.renameScope === 'prefix'
          ? uiText('renameTagPrefixAcrossVault')
          : uiText('renameTagAcrossVaultLabel'),
    });
    const confirmation = contentEl.createEl('p');

    this.input = contentEl.createEl('input', {
      cls: 'abyss-rename-input',
      attr: { type: 'text', value: this.currentTag, enterkeyhint: 'enter' },
    });
    this.input.select();

    const btnRow = contentEl.createDiv({ cls: 'abyss-rename-btn-row' });
    const okBtn = btnRow.createEl('button', { text: uiText('renameAcrossVault'), cls: 'mod-cta' });
    const cancelBtn = btnRow.createEl('button', { text: uiText('cancel') });
    let pending = false;

    const setPending = (value: boolean): void => {
      pending = value;
      this.input.disabled = value;
      okBtn.disabled = value;
      cancelBtn.disabled = value;
    };

    const updateConfirmation = (): void => {
      const oldTag = displayTag(this.currentTag);
      const newTag = displayTag(this.input.value);
      confirmation.setText(
        this.renameScope === 'prefix'
          ? uiText('renameValueAndItsSubtagsValueAnd', { oldTag, newTag })
          : uiText('renameTheExactTagValueValueAcross', { oldTag, newTag }),
      );
    };

    const doRename = (): void => {
      if (pending) return;
      setPending(true);
      const newTag = this.input.value.trim();
      const operation =
        this.renameScope === 'prefix'
          ? this.tagManager.renameTagPrefix(this.currentTag, newTag)
          : this.tagManager.renameTagExact(this.currentTag, newTag);
      void operation
        .then((result) => {
          if (!presentResult(result)) {
            setPending(false);
            return;
          }
          this.onRenamed();
          this.close();
        })
        .catch(() => {
          new Notice(uiText('tagRenameFailedUnexpectedlyNoSuccessWas'), 8000);
          setPending(false);
        });
    };

    okBtn.addEventListener('click', doRename);
    cancelBtn.addEventListener('click', () => {
      if (!pending) this.close();
    });
    this.input.addEventListener('input', updateConfirmation);
    this.input.addEventListener('keydown', (e) => {
      if (isImeOwnedEvent(e)) return;
      if (e.key === 'Enter') doRename();
      if (e.key === 'Escape' && !pending) this.close();
    });

    updateConfirmation();
    contentEl.ownerDocument.defaultView?.setTimeout(() => {
      this.input.focus();
    }, 0);
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}
