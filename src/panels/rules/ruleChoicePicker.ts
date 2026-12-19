import { DropdownComponent, Platform } from 'obsidian';
import { uiText } from '../../languages/messages';
import type { RuleDefinition } from '../../rules/ruleSchema';
import type { TaskPriority } from '../../tasks';
import { openAnchoredPopover, type AnchoredPopover } from '../../ui/anchoredPopover';
import { createControlName, writeIcon } from '../../ui/guardedDomWrites';
import { renderIconPicker } from '../../ui/iconPicker';
import type { InteractionOwnershipPort } from '../../ui/interactionOwnership';
import { renderPriorityFlag } from '../../ui/priorityFlag';
import { createViewOptionButton } from '../../ui/ViewOptionsPopover';

export interface Choice<V extends string = string> {
  value: V;
  label: string;
  section?: string;
  priority?: TaskPriority;
}
interface ChoiceSpec<V extends string> {
  value: string;
  fallbackLabel?: string;
  options: ReadonlyArray<Choice<V>>;
  change(value: V): void;
}
export interface RuleGroupChoice {
  element: HTMLButtonElement | HTMLSelectElement;
  configure(spec: ChoiceSpec<string> & { unavailable?: boolean }): void;
}
interface PickerPage<V extends string> extends ChoiceSpec<V> {
  label: string;
  search?: { label: string; query?: string };
  controls?(row: HTMLElement, search: HTMLInputElement | undefined): void;
}
export function nameRuleControl(
  control: HTMLElement,
  label: string,
  owner: HTMLElement,
): HTMLElement {
  const name = createControlName(control, owner);
  name.setText(label);
  control.dataset['ruleControl'] = label;
  return name;
}
export function choiceButton(host: HTMLElement, label: string): HTMLButtonElement {
  const button = host.createEl('button', {
    cls: 'dropdown abyss-rule-choice',
    attr: { type: 'button' },
  });
  const { id } = nameRuleControl(button, label, host);
  const caption = button.createSpan({
    cls: 'abyss-rule-choice-value',
    attr: { id: `${id}-value` },
  });
  button.setAttribute('aria-labelledby', `${id} ${caption.id}`);
  return button;
}
export function displayChoice(button: HTMLButtonElement, value: string, label: string): void {
  button.value = value;
  button.querySelector('.abyss-rule-choice-value')?.setText(label);
}
export function writeRuleIcon(host: HTMLElement, rule: RuleDefinition | undefined): void {
  writeIcon(host, rule?.icon ?? 'workflow');
}
function decorateChoice(caption: HTMLElement | null, choice: Choice | undefined): void {
  if (caption === null || choice?.priority === undefined) return;
  const flag = renderPriorityFlag(caption, choice.priority);
  flag.addClass('abyss-rule-choice-icon');
  caption.prepend(flag);
}
function selectChoice(
  button: HTMLButtonElement,
  value: string,
  items: readonly Choice[],
  fallbackLabel = value,
): void {
  const selected = items.find((item) => item.value === value);
  displayChoice(button, value, selected?.label ?? fallbackLabel);
  decorateChoice(button.querySelector('.abyss-rule-choice-value'), selected);
}
export class RulePickerPage {
  constructor(private readonly popup: AnchoredPopover) {}
  close(): void {
    this.popup.close(true);
  }
  chooseIcon(current: string, change: (icon: string) => void): () => void {
    const host = this.popup.element;
    host.addClass('abyss-rule-icon-picker');
    createControlName(host, host).setText(uiText('ruleIcon'));
    const dispose = renderIconPicker(host, uiText('searchIcons'), current, (icon) => {
      this.close();
      change(icon);
    });
    this.popup.reposition();
    host.querySelector('input')?.focus({ preventScroll: true });
    return dispose;
  }
  show<V extends string>(spec: PickerPage<V>): void {
    const host = this.popup.element;
    host.empty();
    createControlName(host, host).setText(spec.label);
    let input: HTMLInputElement | undefined;
    if (spec.search !== undefined || spec.controls !== undefined) {
      const head = host.createDiv({ cls: 'abyss-popover-input-row' });
      if (spec.search !== undefined) {
        input = head.createEl('input', {
          cls: 'abyss-command-history-search',
          type: 'search',
          placeholder: `${spec.search.label}…`,
        });
        nameRuleControl(input, spec.search.label, head);
        input.value = spec.search.query ?? '';
      }
      spec.controls?.(head, input);
    }
    const list = host.createDiv({ cls: 'abyss-command-history-list' });
    const render = (): void => {
      list.empty();
      const query = input?.value.trim().toLocaleLowerCase() ?? '';
      let section: string | undefined;
      for (const option of spec.options) {
        if (!`${option.section ?? ''} ${option.label}`.toLocaleLowerCase().includes(query))
          continue;
        if (option.section !== undefined && section !== option.section) {
          section = option.section;
          list.createDiv({ cls: 'abyss-rule-hint', text: section });
        }
        const button = createViewOptionButton(list, option.label, option.value === spec.value);
        decorateChoice(button.querySelector('.abyss-view-state-option-label'), option);
        button.addClass('clickable-icon');
        button.value = option.value;
        button.onclick = () => {
          spec.change(option.value);
        };
      }
      if (!list.hasChildNodes())
        list.createDiv({ cls: 'abyss-rule-hint', text: uiText('noMatches') });
      this.popup.reposition();
    };
    render();
    list.onkeydown = (event) => {
      const buttons = [...list.querySelectorAll('button')];
      const at = buttons.findIndex((b) => b === event.target);
      if (at < 0) return;
      const targets: Record<string, HTMLElement | undefined> = {
        ArrowDown: buttons[Math.min(at + 1, buttons.length - 1)],
        ArrowUp: at > 0 ? buttons[at - 1] : (input ?? buttons[0]),
        Home: buttons[0],
        End: buttons[buttons.length - 1],
      };
      const next = targets[event.key];
      if (next !== undefined && Object.prototype.hasOwnProperty.call(targets, event.key)) {
        event.preventDefault();
        next.focus();
      }
    };
    if (input !== undefined) {
      input.oninput = render;
      input.onkeydown = (e) => {
        if (e.isComposing || (e.key !== 'Enter' && e.key !== 'ArrowDown')) return;
        e.preventDefault();
        const first = list.querySelector('button');
        if (e.key === 'Enter') first?.click();
        else first?.focus();
      };
    }
    const target =
      input ??
      list.querySelector<HTMLButtonElement>('[aria-pressed="true"]') ??
      list.querySelector('button');
    target?.focus({ preventScroll: true });
  }
}

/** Custom rule choices share one owner-bound popover and its dismissal/focus behavior. */
export class RuleChoicePicker {
  private active: AnchoredPopover | undefined;
  private disposePage: void | (() => void) = undefined;
  constructor(private readonly ownership?: InteractionOwnershipPort) {}
  close(): void {
    this.active?.close(false);
  }
  group(host: HTMLElement, label: string): RuleGroupChoice {
    if (!Platform.isMobile) {
      const element = choiceButton(host, label);
      return {
        element,
        configure: (spec) => {
          this.configure(element, label, spec);
        },
      };
    }
    const dropdown = new DropdownComponent(host);
    const element = dropdown.selectEl;
    element.addClass('abyss-rule-choice');
    element.setAttribute('aria-label', label);
    // Keep a single native change handler when the editor updates its group options.
    let current: ChoiceSpec<string> | undefined;
    dropdown.onChange((value) => {
      if (element.isConnected) current?.change(value);
    });
    return {
      element,
      configure(spec) {
        current = spec;
        element.empty();
        for (const { value, label } of spec.options) dropdown.addOption(value, label);
        if (spec.unavailable === true) {
          // Reselecting an already-selected Ungrouped would not emit a native change.
          const missing = element.createEl('option', { text: uiText('unavailable') });
          missing.disabled = true;
          missing.selected = true;
        } else dropdown.setValue(spec.value);
      },
    };
  }
  bind(button: HTMLButtonElement, show: (page: RulePickerPage) => void | (() => void)): void {
    button.setAttrs({ 'aria-haspopup': 'dialog', 'aria-expanded': 'false' });
    button.onclick = () => {
      if (button.getAttribute('aria-expanded') === 'true') {
        this.active?.close(true);
        return;
      }
      this.close();
      const owner = button.closest<HTMLElement>('.abyss-panel-view') ?? button.ownerDocument.body;
      this.active = openAnchoredPopover({
        owner,
        boundary: button.closest<HTMLElement>('.abyss-rule-surface') ?? owner,
        ownership: this.ownership,
        anchor: button,
        preferred: 'below-start',
        cls: 'abyss-rule-picker',
        attr: { role: 'dialog' },
        onClose: (focus) => {
          this.disposePage?.();
          this.disposePage = undefined;
          this.active = undefined;
          button.setAttribute('aria-expanded', 'false');
          if (focus && button.isConnected) button.focus({ preventScroll: true });
        },
      });
      button.setAttribute('aria-expanded', 'true');
      this.disposePage = show(new RulePickerPage(this.active));
    };
    button.onkeydown = (e) => {
      if (e.key !== 'ArrowDown') return;
      e.preventDefault();
      button.click();
    };
  }
  configure<V extends string>(button: HTMLButtonElement, label: string, spec: ChoiceSpec<V>): void {
    if (button.getAttribute('aria-expanded') === 'true') this.active?.close(true);
    selectChoice(button, spec.value, spec.options, spec.fallbackLabel);
    this.bind(button, (page) => {
      const options = spec.options;
      page.show({
        options,
        label,
        ...(options.length > 10 && { search: { label: uiText('searchOptions') } }),
        value: button.value,
        change: (value) => {
          page.close();
          selectChoice(button, value, options);
          spec.change(value);
        },
      });
    });
  }
  select<V extends string>(host: HTMLElement, label: string, spec: ChoiceSpec<V>): void {
    this.configure(choiceButton(host, label), label, spec);
  }
}
