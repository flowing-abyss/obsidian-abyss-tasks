import { DropdownComponent, setIcon } from 'obsidian';
import { uiText } from '../languages/messages';
import { registerSettingsDragHandlers } from './settingsCard';

export interface ProjectValueRowOptions {
  readonly container: HTMLElement;
  readonly id: string;
  readonly listKey: string;
  readonly label: string;
  readonly value: string;
  readonly valueType: 'text' | 'number';
  readonly displayName?: string;
  readonly color?: string;
  readonly display?: 'badge' | 'text' | 'dot';
  readonly onLeftPanel?: boolean;
  readonly removeDisabled?: boolean;
  readonly onReorder: (draggedId: string, targetId: string) => boolean;
}

export interface ProjectValueRowControls {
  readonly row: HTMLElement;
  readonly value: HTMLInputElement;
  readonly displayName: HTMLInputElement;
  readonly color: HTMLInputElement;
  readonly appearance: HTMLSelectElement;
  readonly onLeftPanel?: HTMLInputElement;
  readonly remove: HTMLButtonElement;
  readonly updateLabel: (label: string) => void;
}

const SHIPPED_PROJECT_COLOR_HEX: Readonly<Record<string, string>> = {
  orange: '#ffa500',
  red: '#ff0000',
  blue: '#0000ff',
  green: '#008000',
};

function renderGrip(row: HTMLElement, options: ProjectValueRowOptions): HTMLElement {
  const grip = row.createSpan({
    cls: 'abyss-settings-card-grip abyss-project-value-grip',
    attr: {
      draggable: 'true',
      'aria-label': uiText('reorderValue', { label: options.label }),
      'data-settings-focus-key': 'reorder',
      title: uiText('reorderValue', { label: options.label }),
    },
  });
  setIcon(grip, 'grip-vertical');
  registerSettingsDragHandlers(row, grip, options.id, {
    listKey: options.listKey,
    onReorder: options.onReorder,
  });
  return grip;
}

function renderTextControl(
  row: HTMLElement,
  options: {
    readonly className: string;
    readonly type: 'text' | 'number';
    readonly label: string;
    readonly focusKey: string;
    readonly placeholder: string;
    readonly value: string;
  },
): HTMLInputElement {
  const input = row.createEl('input', {
    cls: options.className,
    attr: {
      type: options.type,
      'aria-label': options.label,
      'data-settings-focus-key': options.focusKey,
      placeholder: options.placeholder,
    },
  });
  input.value = options.value;
  return input;
}

function renderColor(row: HTMLElement, options: ProjectValueRowOptions): HTMLInputElement {
  const color = row.createEl('input', {
    cls: 'abyss-project-value-color',
    attr: {
      type: 'color',
      'aria-label': uiText('colorForValue', { label: options.label }),
      'data-settings-focus-key': 'color',
    },
  });
  color.value =
    options.color !== undefined && /^#[\da-f]{6}$/iu.test(options.color)
      ? options.color
      : (SHIPPED_PROJECT_COLOR_HEX[options.color ?? ''] ?? '#888888');
  return color;
}

function renderAppearance(row: HTMLElement, options: ProjectValueRowOptions): HTMLSelectElement {
  const appearance = new DropdownComponent(row)
    .addOptions({ badge: uiText('badge'), text: uiText('text'), dot: uiText('dot') })
    .setValue(options.display ?? 'badge').selectEl;
  appearance.addClasses(['dropdown', 'abyss-project-value-appearance']);
  appearance.setAttribute('aria-label', uiText('appearanceForValue', { label: options.label }));
  appearance.dataset['settingsFocusKey'] = 'appearance';
  return appearance;
}

function renderLeftPanel(
  row: HTMLElement,
  options: ProjectValueRowOptions,
): { input: HTMLInputElement; label: HTMLLabelElement } | undefined {
  if (options.onLeftPanel === undefined) return undefined;
  const label = row.createEl('label', {
    cls: 'abyss-project-value-left-panel-label',
    attr: { title: uiText('showValueOnLeftPanel', { label: options.label }) },
  });
  const input = label.createEl('input', {
    cls: 'abyss-project-value-left-panel',
    attr: {
      type: 'checkbox',
      'aria-label': uiText('showValueOnLeftPanel', { label: options.label }),
      'data-settings-focus-key': 'left-panel',
    },
  });
  input.checked = options.onLeftPanel;
  label.createSpan({ text: uiText('leftPanel') });
  return { input, label };
}

function renderRemove(row: HTMLElement, options: ProjectValueRowOptions): HTMLButtonElement {
  const remove = row.createEl('button', {
    cls: 'clickable-icon abyss-project-value-remove',
    attr: {
      type: 'button',
      'aria-label': uiText('removeValue', { displayed: options.label }),
      'data-settings-focus-key': 'remove',
      title: uiText('removeValue', { displayed: options.label }),
    },
  });
  remove.disabled = options.removeDisabled ?? false;
  setIcon(remove, 'x');
  return remove;
}

/** Shared compact controls for ordered project statuses and property presets. */
export function renderProjectValueRow(options: ProjectValueRowOptions): ProjectValueRowControls {
  const row = options.container.createDiv({
    cls: `abyss-project-value-row${options.onLeftPanel === undefined ? '' : ' has-left-panel'}`,
    attr: {
      'data-card-id': options.id,
      'data-settings-item-id': options.id,
    },
  });
  const grip = renderGrip(row, options);
  const value = renderTextControl(row, {
    className: 'abyss-project-value-raw',
    type: options.valueType,
    label: uiText('valueForValueLabel', { label: options.label }),
    focusKey: 'value',
    placeholder: uiText('value'),
    value: options.value,
  });
  const displayName = renderTextControl(row, {
    className: 'abyss-project-value-alias',
    type: 'text',
    label: uiText('displayNameForValue', { display: options.label }),
    focusKey: 'display-name',
    placeholder: uiText('displayName'),
    value: options.displayName ?? '',
  });
  const color = renderColor(row, options);
  const appearance = renderAppearance(row, options);
  const leftPanel = renderLeftPanel(row, options);
  const remove = renderRemove(row, options);
  const updateLabel = (label: string): void => {
    grip.setAttrs({
      'aria-label': uiText('reorderValue', { label }),
      title: uiText('reorderValue', { label }),
    });
    value.setAttribute('aria-label', uiText('valueForValueLabel', { label }));
    displayName.setAttribute('aria-label', uiText('displayNameForValue', { display: label }));
    color.setAttribute('aria-label', uiText('colorForValue', { label }));
    appearance.setAttribute('aria-label', uiText('appearanceForValue', { label }));
    if (leftPanel !== undefined) {
      leftPanel.label.title = uiText('showValueOnLeftPanel', { label });
      leftPanel.input.setAttribute('aria-label', uiText('showValueOnLeftPanel', { label }));
    }
    remove.setAttrs({
      'aria-label': uiText('removeValue', { displayed: label }),
      title: uiText('removeValue', { displayed: label }),
    });
  };
  return {
    row,
    value,
    displayName,
    color,
    appearance,
    ...(leftPanel === undefined ? {} : { onLeftPanel: leftPanel.input }),
    remove,
    updateLabel,
  };
}
