import { setIcon } from 'obsidian';
import { openAnchoredPopover, type AnchoredPopover } from '../../ui/anchoredPopover';
import { createControlName, writeOptionalAttribute, writeText } from '../../ui/guardedDomWrites';

import type { InteractionOwnershipPort } from '../../ui/interactionOwnership';

interface IssueAction {
  label: string;
  run(): void;
}

/** Attaches the explanation to the affected controls without adding a visible text row. */
export class RuleIssueButton {
  private readonly name: HTMLElement;
  private readonly trigger: HTMLButtonElement;
  private readonly description: HTMLElement;
  private popup: AnchoredPopover | undefined;
  private message: HTMLElement | undefined;
  private retry: HTMLButtonElement | undefined;
  private action: IssueAction | undefined;
  private invalid = false;

  constructor(
    host: HTMLElement,
    private readonly label: string,
    private readonly ownership: InteractionOwnershipPort | undefined,
    private readonly controls: readonly HTMLElement[] = [],
  ) {
    const buttonClass = host.hasClass('abyss-center-controls')
      ? 'abyss-view-state-btn'
      : 'clickable-icon';
    this.trigger = host.createEl('button', {
      cls: `abyss-rule-issue-button ${buttonClass}`,
      attr: { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
    });
    this.trigger.hidden = true;
    this.name = createControlName(this.trigger, host);
    this.name.setText(label);
    this.description = host.createSpan({
      cls: 'abyss-sr-only',
      attr: { id: `${this.name.id}-issue` },
    });
    this.trigger.setAttribute('aria-describedby', this.description.id);
    setIcon(this.trigger, 'triangle-alert');
    this.trigger.onclick = () => {
      if (this.popup === undefined) this.open();
      else this.popup.close(true);
    };
  }

  update(messages: readonly string[], action?: IssueAction, invalid = messages.length > 0): void {
    this.action = action;
    const text = messages.join(' ');
    writeText(this.description, text);
    const hidden = text === '';
    if (hidden !== this.trigger.hidden || this.invalid !== invalid) {
      this.trigger.hidden = hidden;
      this.invalid = invalid;
      for (const control of this.controls) this.mark(control, !hidden);
    }
    if (hidden) this.popup?.close(false);
    else this.updatePopup();
  }

  private mark(control: HTMLElement, describe: boolean): void {
    const ids = (control.getAttribute('aria-describedby') ?? '')
      .split(/\s+/u)
      .filter((id) => id !== '' && id !== this.description.id);
    if (describe) ids.push(this.description.id);
    writeOptionalAttribute(control, 'aria-describedby', ids.length > 0 ? ids.join(' ') : undefined);
    writeOptionalAttribute(control, 'aria-invalid', this.invalid ? 'true' : undefined);
  }

  reveal(): void {
    if (this.trigger.hidden === true) return;
    this.trigger.focus();
    if (this.popup === undefined) this.open();
  }

  private open(): void {
    const owner =
      this.trigger.closest<HTMLElement>('.abyss-panel-view') ?? this.trigger.ownerDocument.body;
    const id = `${this.description.id}-popup`;
    this.popup = openAnchoredPopover({
      owner,
      boundary: this.trigger.closest<HTMLElement>('.abyss-rule-surface') ?? owner,
      ownership: this.ownership,
      anchor: this.trigger,
      preferred: 'below-end',
      cls: 'abyss-rule-issue-popover',
      attr: {
        role: 'dialog',
        'aria-label': this.label,
        'aria-describedby': this.description.id,
        id,
      },
      onClose: (focus) => {
        this.popup = undefined;
        this.message = undefined;
        this.retry = undefined;
        this.trigger.setAttribute('aria-expanded', 'false');
        this.trigger.removeAttribute('aria-controls');
        if (focus && this.trigger.isConnected) this.trigger.focus({ preventScroll: true });
      },
    });
    this.trigger.setAttrs({ 'aria-expanded': 'true', 'aria-controls': id });
    this.message = this.popup.element.createDiv();
    this.updatePopup();
  }

  private updatePopup(): void {
    if (this.popup === undefined || this.message === undefined) return;
    writeText(this.message, this.description.textContent);
    if (this.action === undefined) {
      this.retry?.remove();
      this.retry = undefined;
    } else {
      this.retry ??= this.popup.element.createEl('button', { attr: { type: 'button' } });
      writeText(this.retry, this.action.label);
      this.retry.onclick = () => this.action?.run();
    }
    this.popup.reposition();
  }

  dispose(): void {
    this.update([]);
    this.name.remove();
    this.description.remove();
    this.trigger.remove();
  }
}
