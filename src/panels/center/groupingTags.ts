import { setIcon } from 'obsidian';
import { uiText } from '../../languages/messages';
import { sameTag, tagComparisonKey, tagHasPrefix } from '../../markdown/tagSyntax';
import { addGroupingPrefix } from '../../settings/tagFilters';
import { isImeOwnedEvent } from '../../ui/ime';
import { createViewOptionButton, type ViewOptionAction } from '../../ui/ViewOptionsPopover';

interface TagOptions {
  observed(): readonly string[];
  read(): readonly string[];
  write(prefixes: string[]): void;
}
interface Branch {
  readonly tag: string;
  readonly key: string;
  readonly parent: string;
  children: boolean;
}

/** Include virtual parents even when every note uses a leaf like #project/a. */
function indexTag(paths: Map<string, Branch>, tag: string): void {
  let parent = '';
  for (let end = tag.indexOf('/'); ; end = tag.indexOf('/', end + 1)) {
    const path = end < 0 ? tag : tag.slice(0, end);
    const key = tagComparisonKey(path);
    const existing = paths.get(key);
    if (existing === undefined) paths.set(key, { tag: path, key, parent, children: end >= 0 });
    else if (end >= 0) existing.children = true;
    if (end < 0) break;
    parent = key;
  }
}

function branches(tags: readonly string[]): Branch[] {
  const paths = new Map<string, Branch>();
  for (const tag of tags) indexTag(paths, tag);
  const children = new Map<string, Branch[]>();
  for (const branch of paths.values()) {
    const siblings = children.get(branch.parent) ?? [];
    siblings.push(branch);
    children.set(branch.parent, siblings);
  }
  for (const siblings of children.values()) siblings.sort((a, b) => b.key.localeCompare(a.key));
  const result: Branch[] = [];
  const stack = children.get('') ?? [];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    result.push(next);
    for (const child of children.get(next.key) ?? []) stack.push(child);
  }
  return result;
}

function visibleBranches(paths: Branch[], expanded: Set<string>, query: string): Branch[] {
  if (query !== '') return paths.filter((p) => p.key.includes(query));
  const visible = new Set(['']);
  return paths.filter((p) => {
    if (!visible.has(p.parent)) return false;
    if (expanded.has(p.key)) visible.add(p.key);
    return true;
  });
}

function selectionState(
  path: string,
  selected: readonly string[],
): 'explicit' | 'included' | 'partial' | 'none' {
  if (selected.some((tag) => sameTag(tag, path))) return 'explicit';
  if (selected.some((tag) => tagHasPrefix(path, tag))) return 'included';
  if (selected.some((tag) => tagHasPrefix(tag, path))) return 'partial';
  return 'none';
}

function mark(button: HTMLButtonElement, state: ReturnType<typeof selectionState>): void {
  const pressed = state === 'partial' ? 'mixed' : String(state !== 'none');
  button.disabled = state === 'included';
  if (button.getAttribute('aria-pressed') === pressed) return;
  button.setAttribute('aria-pressed', pressed);
  const check = button.querySelector<HTMLElement>('.abyss-view-state-option-check');
  if (check === null) return;
  check.empty();
  if (state !== 'none') setIcon(check, state === 'partial' ? 'minus' : 'check');
}

function disclosure(
  host: HTMLElement,
  branch: Branch,
  expanded: Set<string>,
  refresh: () => void,
): void {
  const button = host.createEl('button', {
    cls: 'abyss-view-state-option-move',
    attr: { type: 'button' },
  });
  const update = (): void => {
    const open = expanded.has(branch.key);
    button.setAttribute('aria-expanded', String(open));
    button.setAttribute('aria-label', `${uiText(open ? 'collapse' : 'expand')} ${branch.tag}`);
    setIcon(button, open ? 'chevron-down' : 'chevron-right');
  };
  button.addEventListener('click', () => {
    if (expanded.has(branch.key)) expanded.delete(branch.key);
    else expanded.add(branch.key);
    refresh();
  });
  update();
}

function togglePrefix(current: readonly string[], tag: string): string[] {
  const remaining = current.filter((t) => !sameTag(t, tag));
  return remaining.length === current.length ? addGroupingPrefix(current, tag) : remaining;
}

function mountGroupingTags(host: HTMLElement, options: TagOptions, sync: () => void): HTMLElement {
  const search = host.createEl('input', {
    cls: 'abyss-tag-picker-search',
    attr: {
      type: 'text',
      placeholder: uiText('searchTagsLabel'),
      'aria-label': uiText('searchTags'),
    },
  });
  const all = createViewOptionButton(host, uiText('allTags'), false);
  host.createDiv({ cls: 'abyss-view-state-sublist-divider' });
  const list = host.createDiv({ cls: 'abyss-prefixes' });
  const initial = options.read();
  const paths = branches([...options.observed(), ...initial]);
  const expanded = new Set(
    paths.filter((p) => selectionState(p.tag, initial) === 'partial').map((p) => p.key),
  );
  const rows = new Map<Branch, HTMLButtonElement>();
  const update = (): void => {
    const selected = options.read();
    mark(all, selected.length === 0 ? 'explicit' : 'none');
    for (const [branch, btn] of rows) mark(btn, selectionState(branch.tag, selected));
  };
  const write = (values: string[]): void => {
    if (!host.isConnected) return;
    options.write(values);
    sync();
    update();
  };
  const refresh = (focusKey?: string): void => {
    const scroll = focusKey === undefined ? 0 : list.scrollTop;
    rows.clear();
    list.empty();
    const q = tagComparisonKey(search.value.trim().replace(/^#/u, ''));
    for (const p of visibleBranches(paths, expanded, q)) {
      const row = list.createDiv({ cls: 'abyss-view-state-option-row' });
      row.toggleClass('is-child', q === '' && p.parent !== '');
      const button = createViewOptionButton(row, p.tag, false);
      rows.set(p, button);
      button.addEventListener('click', () => {
        write(togglePrefix(options.read(), p.tag));
      });
      if (p.children && q === '')
        disclosure(row, p, expanded, () => {
          refresh(p.key);
        });
      if (p.key === focusKey)
        row.querySelector<HTMLButtonElement>('[aria-expanded]')?.focus({ preventScroll: true });
    }
    update();
    if (rows.size === 0) list.createDiv({ cls: 'abyss-rule-hint', text: uiText('noTagsFound') });
    list.scrollTop = scroll;
  };
  all.addEventListener('click', () => {
    search.value = '';
    expanded.clear();
    write([]);
    refresh();
  });
  search.addEventListener('input', () => {
    refresh();
  });
  search.addEventListener('keydown', (event) => {
    if (isImeOwnedEvent(event) || event.key !== 'Enter') return;
    event.preventDefault();
    list.querySelector<HTMLButtonElement>('.abyss-view-state-option:not(:disabled)')?.click();
  });
  refresh();
  return search;
}

export function groupingTagsAction(options: TagOptions): ViewOptionAction {
  const title = uiText('groupingTags');
  const count = (): number => options.read().length;
  return {
    ariaLabel: title,
    label: () => {
      const tags = options.read();
      if (tags.length === 0) return uiText('allTags');
      return tags.length === 1
        ? (tags[0] ?? '')
        : uiText('groupingPrefixCount', { value: tags.length });
    },
    active: () => count() > 0,
    page: {
      title,
      summary: () =>
        count() === 0 ? uiText('allTags') : uiText('valueSelected', { value: count() }),
      render: (host, sync) => mountGroupingTags(host, options, sync),
    },
  };
}
