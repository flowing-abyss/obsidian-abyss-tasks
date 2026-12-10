import { ruleCatalog, type RuleField, type RuleRelation } from '../../rules/ruleSchema';
import { openAnchoredPopover, type AnchoredPopover } from '../../ui/anchoredPopover';
import { choices, ruleLabel, select } from './ruleFormControls';

type Entry = RuleField | 'related' | 'group';
const sections: ReadonlyArray<readonly [string, readonly Entry[]]> = [
  ['Task', ['title', 'status', 'category', 'priority', 'tags', 'kind', 'onCompletion']],
  ['Text and links', ['description', 'comment', 'commentCount', 'filePath', 'linkedNote']],
  ['Dates', ruleCatalog.dates],
  ['Time and recurrence', ['time', 'duration', 'running', 'recurrence']],
  ['Relationships', ['blocking', 'childCount', 'related', 'group']],
];
function label(entry: Entry): string {
  if (entry === 'related') return 'Related tasks';
  if (entry === 'group') return 'Group of conditions';
  return ruleLabel(entry);
}

interface FieldPickerOptions {
  field: RuleField | undefined;
  source: RuleRelation | 'self';
  canGroup: boolean;
  canScope: boolean;
  choose(entry: Entry, scope: RuleRelation | 'self'): void;
}

function navigateFields(list: HTMLElement, search: HTMLInputElement): void {
  list.onkeydown = (event) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    const buttons = [...list.querySelectorAll('button')];
    const current = buttons.findIndex((button) => button === event.target);
    if (current < 0) return;
    event.preventDefault();
    const next = current + (event.key === 'ArrowUp' ? -1 : 1);
    (next < 0 ? search : buttons[Math.min(next, buttons.length - 1)])?.focus();
  };
}

export function openFieldPicker(anchor: HTMLElement, options: FieldPickerOptions): AnchoredPopover {
  const owner = anchor.closest<HTMLElement>('.abyss-panel-view') ?? anchor.ownerDocument.body;
  const popup = openAnchoredPopover({
    owner,
    boundary: owner,
    anchor,
    preferred: 'below-start',
    cls: 'abyss-rule-picker',
    attr: { role: 'dialog', 'aria-label': 'Choose a field' },
    onClose: (focus) => {
      anchor.setAttribute('aria-expanded', 'false');
      if (focus && anchor.isConnected) anchor.focus({ preventScroll: true });
    },
  });
  anchor.setAttribute('aria-expanded', 'true');
  const controls = popup.element.createDiv({ cls: 'abyss-popover-input-row' });
  const search = controls.createEl('input', {
    type: 'search',
    attr: { 'aria-label': 'Search fields', placeholder: 'Search fields…' },
  });
  let scope = options.source;
  if (options.canScope)
    select(controls, 'Task source', {
      value: scope,
      options: choices(['self', ...ruleCatalog.relations] as const),
      change: (value) => {
        scope = value;
        render();
      },
    });
  const list = popup.element.createDiv({ cls: 'abyss-project-value-picker-results' });
  function render(): void {
    list.empty();
    const query = search.value.trim().toLocaleLowerCase();
    for (const [section, entries] of sections) {
      const shown = entries.filter((entry) => {
        if (
          (entry === 'related' || entry === 'group') &&
          (scope !== 'self' || options.field !== undefined)
        )
          return false;
        if (entry === 'group' && !options.canGroup) return false;
        return `${section} ${label(entry)}`.toLocaleLowerCase().includes(query);
      });
      if (shown.length === 0) continue;
      list.createDiv({ cls: 'abyss-rule-hint', text: section });
      for (const entry of shown) {
        const name = label(entry);
        const button = list.createEl('button', {
          cls: 'clickable-icon',
          text: name,
          attr: { type: 'button', 'aria-label': name },
        });
        if (scope === options.source && entry === options.field)
          button.setAttribute('aria-current', 'true');
        button.onclick = () => {
          popup.close(true);
          options.choose(entry, scope);
        };
      }
    }
    if (!list.hasChildNodes())
      list.createDiv({ cls: 'abyss-rule-hint', text: 'No matching fields' });
    popup.reposition();
  }
  navigateFields(list, search);
  search.oninput = render;
  search.onkeydown = (event) => {
    if (event.isComposing || (event.key !== 'Enter' && event.key !== 'ArrowDown')) return;
    event.preventDefault();
    const first = list.querySelector('button');
    if (event.key === 'Enter') first?.click();
    else first?.focus();
  };
  render();
  search.focus({ preventScroll: true });
  return popup;
}
