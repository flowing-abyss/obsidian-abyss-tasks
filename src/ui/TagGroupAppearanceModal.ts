import { Modal, Setting, type App } from 'obsidian';
import { uiText } from '../languages/messages';
import { isImeOwnedEvent } from './ime';

export interface TagGroupAppearanceResult {
  readonly name?: string;
  readonly color?: string | null;
}

export interface TagGroupAppearance {
  readonly name: string;
  readonly color?: string;
  readonly tag?: string;
  readonly fallbackName?: string;
  readonly inheritedColor?: string;
}

type AppearanceField = 'name' | 'color';

function pickerValue(value = '#888888'): string {
  // Native color inputs require six digits, including for a saved shorthand color.
  return value.length === 4
    ? `#${[...value.slice(1)].map((digit) => digit + digit).join('')}`
    : value;
}

export class TagGroupAppearanceModal extends Modal {
  private color_abyssPrivate: string | null;
  private cancelFocus_abyssPrivate: (() => void) | undefined;

  constructor(
    app: App,
    private readonly current_abyssPrivate: TagGroupAppearance,
    private readonly onSubmit_abyssPrivate: (result: TagGroupAppearanceResult) => void,
    private readonly initialField_abyssPrivate: AppearanceField = 'name',
  ) {
    super(app);
    this.containerEl.addClass('abyss-tag-dialog');
    this.modalEl.addClass('abyss-scroll-surface', 'abyss-scroll-root');
    this.color_abyssPrivate = current_abyssPrivate.color ?? null;
  }

  override onOpen(): void {
    const { contentEl, current_abyssPrivate: current } = this;
    contentEl.addClass('abyss-tag-group-appearance-modal');
    contentEl.createEl('h3', {
      text: current.tag === undefined ? uiText('tagGroupAppearance') : uiText('tagAppearance'),
    });
    if (current.tag !== undefined) {
      contentEl.createDiv({ cls: 'abyss-tag-path', text: current.tag });
    }

    let nameInput!: HTMLInputElement;
    new Setting(contentEl).setName(uiText('displayName')).addText((text) => {
      nameInput = text.inputEl;
      nameInput.setAttribute('type', 'text');
      nameInput.setAttribute('aria-label', uiText('displayName'));
      text.setValue(current.name).setPlaceholder(current.fallbackName ?? '');
    });

    const colorInput = this.renderColor_abyssPrivate();
    const buttonRow = contentEl.createDiv({ cls: 'abyss-tag-actions' });
    const cancelButton = buttonRow.createEl('button', { text: uiText('cancel') });
    const saveButton = buttonRow.createEl('button', { text: uiText('save'), cls: 'mod-cta' });
    nameInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || isImeOwnedEvent(event)) return;
      event.preventDefault();
      event.stopPropagation();
      saveButton.click();
    });
    cancelButton.addEventListener('click', () => {
      this.close();
    });
    saveButton.addEventListener('click', () => {
      const result: { name?: string; color?: string | null } = {};
      const name = nameInput.value.trim();
      if (name !== current.name) result.name = name;
      if (this.color_abyssPrivate !== (current.color ?? null))
        result.color = this.color_abyssPrivate;
      this.onSubmit_abyssPrivate(result);
      this.close();
    });

    const target = this.initialField_abyssPrivate === 'color' ? colorInput : nameInput;
    const owner = contentEl.ownerDocument.defaultView;
    if (owner !== null) {
      const timer = owner.setTimeout(() => {
        if (target.isConnected) target.focus();
      }, 0);
      this.cancelFocus_abyssPrivate = () => {
        owner.clearTimeout(timer);
      };
    }
  }

  private renderColor_abyssPrivate(): HTMLInputElement {
    const { inheritedColor, tag } = this.current_abyssPrivate;
    const setting = new Setting(this.contentEl).setName(uiText('color'));
    const update = (color: string | null): void => {
      this.color_abyssPrivate = color;
      if (tag !== undefined) {
        const fallback =
          inheritedColor === undefined ? uiText('noTagColor') : uiText('inheritedTagColor');
        setting.setDesc(color === null ? fallback : uiText('customTagColor'));
      }
      reset.disabled = color === null;
    };
    setting.addColorPicker((picker) => {
      picker.setValue(pickerValue(this.color_abyssPrivate ?? inheritedColor)).onChange(update);
    });
    const input = setting.controlEl.querySelector<HTMLInputElement>('input[type="color"]');
    if (input === null) throw new Error('Obsidian did not render the color input');
    input.setAttribute('aria-label', uiText('color'));
    input.addEventListener('input', () => {
      update(input.value);
    });
    const reset = setting.controlEl.createEl('button', { text: uiText('reset') });
    reset.setAttribute('aria-label', uiText('resetTagColor'));
    reset.addEventListener('click', () => {
      input.value = pickerValue(inheritedColor);
      update(null);
    });
    update(this.color_abyssPrivate);
    return input;
  }

  override onClose(): void {
    this.cancelFocus_abyssPrivate?.();
    this.contentEl.empty();
  }
}
