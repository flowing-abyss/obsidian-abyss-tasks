import { setIcon } from 'obsidian';
import { createControlName } from './guardedDomWrites';

interface ViewModeChoice<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly icon?: string;
  readonly text?: string;
}
/** Segmented controls share their visual and accessible selected state. */
export class ViewModeSwitcher<T extends string> {
  readonly element: HTMLElement;
  readonly #buttons = new Map<T, HTMLButtonElement>();
  constructor(
    host: HTMLElement,
    label: string,
    choices: ReadonlyArray<ViewModeChoice<T>>,
    options: {
      readonly onSelect: (value: T) => void;
      readonly family?: string;
      /** Obsidian shows an aria-label on hover. Text-labelled Rules controls use a connected name instead. */
      readonly groupTooltip?: boolean;
    },
  ) {
    const family = options.family ?? 'abyss-view';
    this.element = host.createDiv({
      cls: `abyss-view-switcher ${family}-switcher`,
      attr: { role: 'group' },
    });
    if (options.groupTooltip === false)
      createControlName(this.element, this.element).setText(label);
    else this.element.setAttribute('aria-label', label);
    for (const choice of choices) {
      const button = this.element.createEl('button', {
        cls: `abyss-view-mode ${family}-mode ${family}-mode--${choice.value}`,
        attr: {
          type: 'button',
          ...(choice.icon !== undefined && { 'aria-label': choice.label }),
          'aria-pressed': 'false',
        },
      });
      if (choice.icon !== undefined) setIcon(button, choice.icon);
      else {
        const text = choice.text ?? choice.label;
        button.setText(text);
        if (text !== choice.label) createControlName(button, this.element).setText(choice.label);
      }
      button.addEventListener('click', () => {
        options.onSelect(choice.value);
      });
      this.#buttons.set(choice.value, button);
    }
  }
  relabelIcons(label: string, names: Readonly<Record<T, string>>): void {
    this.element.setAttribute('aria-label', label);
    for (const [key, button] of this.#buttons) button.setAttribute('aria-label', names[key]);
  }
  update(value: T): void {
    for (const [mode, button] of this.#buttons) {
      button.toggleClass('is-active', mode === value);
      button.setAttribute('aria-pressed', String(mode === value));
    }
  }
}
