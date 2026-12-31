import { setIcon } from 'obsidian';
import { uiText } from '../../languages/messages';
import { matchesTagPath, sameTag, tagComparisonKey } from '../../markdown/tagSyntax';
import { addGroupingPrefix } from '../../settings/tagFilters';
import { createControlName } from '../../ui/guardedDomWrites';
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
  if (query !== '') {
    const matches = paths.filter((p) => p.key.includes(query));
    const exact = matches.findIndex((p) => p.key === `#${query}`);
    if (exact > 0) matches.unshift(...matches.splice(exact, 1));
    return matches;
  }
  const visible = new Set(['']);
  return paths.filter((p) => {
    if (!visible.has(p.parent)) return false;
    if (expanded.has(p.key)) visible.add(p.key);
    return true;
  });
}

type SelectionState = 'explicit' | 'included' | 'partial' | 'none';

function selectedBranches(tags: readonly string[]): {
  parents: ReadonlySet<string>;
  state(key: string): SelectionState;
} {
  const keys = new Set(tags.map(tagComparisonKey));
  const parents = new Set<string>();
  for (const key of keys) {
    for (let i = key.indexOf('/'); i > 0; i = key.indexOf('/', i + 1)) {
      parents.add(key.slice(0, i));
    }
  }
  return {
    parents,
    state(key: string): SelectionState {
      if (keys.has(key)) return 'explicit';
      if (matchesTagPath(key, keys)) return 'included';
      return parents.has(key) ? 'partial' : 'none';
    },
  };
}

/** Mount enough rows to fill the menu and append ahead of scrolling or keyboard focus. */
function pagedRows(
  list: HTMLElement,
  render: (branch: Branch) => void,
): (items: Branch[], preserve: boolean) => void {
  const batch = 60;
  let visible: Branch[] = [];
  let mounted = 0;
  const append = (count: number): void => {
    const next = visible.slice(mounted, mounted + count);
    mounted += next.length;
    for (const branch of next) render(branch);
  };
  list.addEventListener('scroll', () => {
    if (list.scrollTop + list.clientHeight >= list.scrollHeight - 160) append(batch);
  });
  list.addEventListener('focusin', (event) => {
    if (list.lastElementChild?.contains(event.target as Node) === true) append(batch);
  });
  return (items: Branch[], preserve: boolean): void => {
    const count = preserve ? Math.max(mounted, batch) : batch;
    visible = items;
    mounted = 0;
    list.empty();
    append(count);
  };
}

function mark(button: HTMLButtonElement, state: SelectionState): void {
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
    createControlName(button, host).setText(
      `${uiText(open ? 'collapse' : 'expand')} ${branch.tag}`,
    );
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
    },
  });
  createControlName(search, host).setText(uiText('searchTags'));
  const all = createViewOptionButton(host, uiText('allTags'), false);
  host.createDiv({ cls: 'abyss-view-state-sublist-divider' });
  const list = host.createDiv({ cls: 'abyss-prefixes' });
  const initial = options.read();
  const paths = branches([...options.observed(), ...initial]);
  let selection = selectedBranches(initial);
  const expanded = new Set(selection.parents);
  const rows = new Map<Branch, HTMLButtonElement>();
  mark(all, initial.length === 0 ? 'explicit' : 'none');
  const write = (values: string[]): void => {
    if (!host.isConnected) return;
    options.write(values);
    sync();
    selection = selectedBranches(values);
    mark(all, values.length === 0 ? 'explicit' : 'none');
    for (const [branch, btn] of rows) mark(btn, selection.state(branch.key));
  };
  let query = '';
  const populate = pagedRows(list, (branch) => {
    const row = list.createDiv({ cls: 'abyss-view-state-option-row' });
    row.toggleClass('is-child', query === '' && branch.parent !== '');
    const button = createViewOptionButton(row, branch.tag, false);
    rows.set(branch, button);
    mark(button, selection.state(branch.key));
    button.addEventListener('click', () => {
      write(togglePrefix(options.read(), branch.tag));
    });
    if (branch.children && query === '')
      disclosure(row, branch, expanded, () => {
        refresh(branch);
      });
  });
  function refresh(focus?: Branch): void {
    const scroll = focus === undefined ? 0 : list.scrollTop;
    rows.clear();
    query = tagComparisonKey(search.value.trim().replace(/^#/u, ''));
    populate(visibleBranches(paths, expanded, query), focus !== undefined);
    if (rows.size === 0) list.createDiv({ cls: 'abyss-rule-hint', text: uiText('noTagsFound') });
    list.scrollTop = scroll;
    if (focus !== undefined)
      rows
        .get(focus)
        ?.parentElement?.querySelector<HTMLButtonElement>('[aria-expanded]')
        ?.focus({ preventScroll: true });
  }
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
    // A disabled first match already belongs to a selected branch.
    list.querySelector<HTMLButtonElement>('.abyss-view-state-option')?.click();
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
      if (tags.length === 0) return uiText('all');
      return tags.length === 1 ? (tags[0] ?? '') : uiText('valueSelected', { value: tags.length });
    },
    active: () => count() > 0,
    page: {
      title,
      summary: () => uiText('valueSelected', { value: count() }),
      render: (host, sync) => mountGroupingTags(host, options, sync),
    },
  };
}
