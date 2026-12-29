import { setIcon } from 'obsidian';
import { uiText } from '../../languages/messages';
import { DEFAULT_SETTINGS } from '../../settings/defaults';
import type { CalendarSettings, InspectorPreferences } from '../../settings/types';
import type { StatusRegistry } from '../../status/StatusRegistry';
import { sameTaskNodeRef, type DependencyDirection } from '../../tasks';
import { commentPreview } from '../../ui/commentPreview';
import { runAsyncAction } from '../../ui/runAsyncAction';
import { renderDraftStatusMarker } from '../../ui/StatusMarker';
import { taskNodeRef } from '../../ui/taskSelection';
import type { TaskLike } from './inspectorTypes';

let inspectorSequence = 0;
const tabs = ['metadata', 'subtasks', 'comments', 'blocked-by', 'blocks'] as const;
type Tab = (typeof tabs)[number];
type Filter = 'active' | 'closed' | 'all';
type ListTab = Exclude<Tab, 'metadata'>;
const labels = (): Record<Tab, string> => ({
  metadata: uiText('inspectorInfo'),
  subtasks: uiText('subTasks'),
  comments: uiText('comments'),
  'blocked-by': uiText('blockedBy'),
  blocks: uiText('blocks'),
});
const sections: Record<Tab, string> = {
  metadata: '.abyss-inspector-meta',
  subtasks: '.abyss-subtask-section',
  comments: '.abyss-inspector-comments',
  'blocked-by': '.abyss-dep-section[data-dependency-direction="blocked-by"]',
  blocks: '.abyss-dep-section[data-dependency-direction="blocks"]',
};
interface View {
  tab: Tab;
  filters: Record<Exclude<ListTab, 'comments'>, Filter>;
  latest: boolean;
  searches: Map<ListTab, string>;
  folded: Set<Fold>;
  scroll: Map<string, number>;
}
interface Choice {
  id: string;
  text: string;
  selected: boolean;
  choose: () => void;
  count?: number;
}
const folds = ['planning', 'tags'] as const;
type Fold = (typeof folds)[number];
function freshView(prefs?: InspectorPreferences, child = false): View {
  return {
    tab: child ? 'metadata' : (prefs?.tab ?? 'metadata'),
    filters: { subtasks: 'active', 'blocked-by': 'all', blocks: 'all' },
    latest: true,
    searches: new Map(),
    folded: new Set(folds.filter((key) => prefs?.[`${key}Open`] === false)),
    scroll: new Map(),
  };
}
const below: Partial<Record<Tab, Tab>> = { subtasks: 'blocked-by', comments: 'blocks' };
const above: Partial<Record<Tab, Tab>> = { 'blocked-by': 'subtasks', blocks: 'comments' };
function adjacent(tab: Tab, key: string): Tab | undefined {
  const pos = tabs.indexOf(tab);
  switch (key) {
    case 'Home':
      return tabs[0];
    case 'End':
      return tabs[tabs.length - 1];
    case 'ArrowDown':
      return below[tab];
    case 'ArrowUp':
      return above[tab];
    case 'ArrowRight':
      return tabs[(pos + 1) % tabs.length];
    case 'ArrowLeft':
      return tabs[(pos + tabs.length - 1) % tabs.length];
    default:
      return undefined;
  }
}
function choices(view: View, key: ListTab, task: TaskLike, pane: HTMLElement | null): Choice[] {
  if (key === 'comments') {
    return [
      {
        id: 'newest',
        text: uiText('inspectorNewest'),
        selected: view.latest,
        choose: () => {
          view.latest = true;
        },
      },
      {
        id: 'oldest',
        text: uiText('inspectorOldest'),
        selected: !view.latest,
        choose: () => {
          view.latest = false;
        },
      },
    ];
  }
  const rows = pane?.querySelectorAll<HTMLElement>('.abyss-dep-row');
  const all = key === 'subtasks' ? task.subtasks.length : (rows?.length ?? 0);
  const closed =
    key === 'subtasks'
      ? task.subtasks.filter(isClosed).length
      : Array.from(rows ?? []).filter((row) => row.dataset['state'] === 'satisfied').length;
  const names = { active: uiText('active'), closed: uiText('inspectorClosed'), all: uiText('all') };
  const counts = { active: all - closed, closed, all };
  return (['active', 'closed', 'all'] as const).map((id) => ({
    id,
    text: names[id],
    count: counts[id],
    selected: view.filters[key] === id,
    choose: () => {
      view.filters[key] = id;
    },
  }));
}
function total(task: TaskLike, key: ListTab, pane: HTMLElement | null): number {
  if (key === 'subtasks') return task.subtasks.length;
  if (key === 'comments') return task.comments.length;
  return pane?.querySelectorAll('.abyss-dep-row').length ?? 0;
}
function updateTab(button: HTMLButtonElement, key: Tab, task: TaskLike, active: boolean): void {
  const pane = button.closest('.abyss-inspector')?.querySelector<HTMLElement>(sections[key]);
  if (pane != null) {
    pane.classList.toggle('is-inactive-pane', !active);
    pane.setAttribute('role', 'tabpanel');
    pane.setAttribute('aria-labelledby', button.id);
  }
  button.setAttribute('aria-selected', String(active));
  button.tabIndex = active ? 0 : -1;
  if (key === 'metadata') return;
  const n = total(task, key, pane ?? null);
  const count = button.querySelector<HTMLElement>('.abyss-inspector-total');
  if (count !== null && count.textContent !== String(n)) {
    count.setText(String(n));
    count.hidden = n === 0;
  }
}
interface Host {
  readonly root: HTMLElement;
  readonly commentText: (row: HTMLElement) => string | undefined;
  readonly orderComments: (latest: boolean) => void;
  readonly bindDrop: (target: HTMLElement, tab: DependencyDirection | 'subtasks') => void;
  readonly reveal: () => void;
  readonly dismiss: () => void;
}

function section(root: HTMLElement, key: Tab): HTMLElement | null {
  return root.querySelector<HTMLElement>(sections[key]);
}
function scrollport(root: HTMLElement, key: Tab): HTMLElement | null | undefined {
  const pane = section(root, key);
  return key === 'metadata'
    ? pane
    : pane?.querySelector<HTMLElement>('.abyss-comment-list, .abyss-subtask-list');
}
function place(view: View): string {
  const key = view.tab;
  if (key === 'metadata') return key;
  return [key, key === 'comments' ? view.latest : view.filters[key], view.searches.has(key)].join(
    '/',
  );
}

function isClosed(node: TaskLike): boolean {
  return node.status === 'done' || node.status === 'cancelled';
}

interface EntryPreview {
  finish(changed: boolean): void;
}

function renderPreview(
  list: HTMLElement,
  key: 'comments' | 'subtasks',
  text: string,
  registry: StatusRegistry,
): HTMLElement {
  if (key === 'comments') {
    const row = list.createDiv({ cls: 'abyss-comment-row', attr: { 'aria-busy': 'true' } });
    row.createDiv({ cls: 'abyss-comment-date', text: uiText('inspectorJustNow') });
    const multiline = /[\r\n]/u.test(text);
    row.createDiv({
      cls: 'abyss-comment-text',
      text: multiline ? commentPreview(text).markdown : text,
    });
    if (multiline)
      row.createSpan({
        cls: 'abyss-comment-disclosure',
        text: uiText('showMore'),
        attr: { 'aria-hidden': 'true' },
      });
    return row;
  }
  const row = list.createDiv({ cls: 'abyss-subtask-row', attr: { 'aria-busy': 'true' } });
  renderDraftStatusMarker(row, registry);
  const title = row
    .createDiv({ cls: 'abyss-subtask-content' })
    .createDiv({ cls: 'abyss-subtask-title-row' });
  title.createDiv({ cls: 'abyss-subtask-label', text });
  title.createSpan({ cls: 'abyss-subtask-remove', attr: { 'aria-hidden': 'true' } });
  return row;
}
export class InspectorTabs {
  readonly #prefix = `abyss-inspector-${++inspectorSequence}`;
  #view = freshView();
  #frames: Array<{ node: TaskLike; view: View }> = [];
  #host: Host | undefined;
  #task: TaskLike | undefined;
  #selectionIntent = -1;
  readonly #settings: CalendarSettings | undefined;
  readonly #save: (() => Promise<void>) | undefined;
  readonly #expand = new WeakMap<HTMLElement, () => void>();
  constructor(settings?: CalendarSettings, save?: () => Promise<void>) {
    this.#settings = settings;
    this.#save = save;
  }
  save(patch: InspectorPreferences): void {
    if (
      this.#settings === undefined ||
      this.#settings === DEFAULT_SETTINGS ||
      this.#save === undefined
    )
      return;
    this.#settings.inspector = { ...this.#settings.inspector, ...patch };
    runAsyncAction(this.#save(), uiText('couldNotSaveSectionState'));
  }

  // Stay with the proven selection through owned writes and index-only updates (including timers).
  // Explicit navigation keeps only the common ancestry of the two paths.
  select(stack: readonly TaskLike[], intent: number, continues: boolean): void {
    this.remember();
    const samePath = continues || intent === this.#selectionIntent;
    this.#selectionIntent = intent;
    let shared = true;
    this.#frames = stack.map((node, index) => {
      const previous = this.#frames[index];
      shared =
        shared &&
        previous !== undefined &&
        (samePath || sameTaskNodeRef(taskNodeRef(previous.node), taskNodeRef(node)));
      return {
        node,
        view:
          shared && previous !== undefined
            ? previous.view
            : freshView(this.#settings?.inspector, index > 0),
      };
    });
    this.#view = this.#frames[this.#frames.length - 1]?.view ?? freshView();
    this.#task = stack[stack.length - 1];
  }
  remember(): void {
    if (this.#host === undefined) return;
    const scroller = scrollport(this.#host.root, this.#view.tab);
    if (scroller != null && scroller.clientHeight > 0)
      this.#view.scroll.set(place(this.#view), scroller.scrollTop);
  }
  detach(): void {
    this.#host?.root.classList.remove('abyss-inspector');
    this.#host = undefined;
  }
  mount(host: Host, task: TaskLike): void {
    this.#host = host;
    host.root.classList.add('abyss-inspector');
    this.#task = task;
    const bar = host.root.createDiv({ cls: 'abyss-inspector-tabs', attr: { role: 'tablist' } });
    // The parent navigation belongs below the fixed toolbar, even in a nested task.
    host.root.prepend(bar);
    for (const key of tabs) {
      const tab = bar.createEl('button', {
        attr: {
          type: 'button',
          role: 'tab',
          'data-inspector-tab': key,
          id: `${this.#prefix}-${key}`,
        },
      });
      if (key === 'metadata') setIcon(tab, 'sliders-horizontal');
      tab.createSpan({ cls: 'abyss-inspector-caption', text: labels()[key] });
      if (key !== 'metadata') tab.createSpan({ cls: 'abyss-inspector-total' });
      if (key !== 'metadata' && key !== 'comments') host.bindDrop(tab, key);
      tab.addEventListener('click', () => {
        this.show(key, true);
      });
      tab.addEventListener('keydown', (e) => {
        const next = adjacent(key, e.key);
        if (next === undefined) return;
        e.preventDefault();
        e.stopPropagation();
        this.show(next, true);
        this.#button(next)?.focus({ preventScroll: true });
      });
    }
    const tools = host.root.createDiv({ cls: 'abyss-inspector-tools' });
    tools.addEventListener(
      'click',
      (event) => {
        const key = this.#view.tab;
        if (
          (key !== 'comments' && key !== 'subtasks') ||
          tools.querySelector('.abyss-inspector-add')?.contains(event.target as Node) !== true
        )
          return;
        // A new child is open and the draft may not match the previous query.
        if (key === 'subtasks' && this.#view.filters.subtasks === 'closed')
          this.#view.filters.subtasks = 'active';
        if (this.#view.searches.has(key))
          tools.querySelector<HTMLButtonElement>('.abyss-inspector-find')?.click();
        else this.refresh();
      },
      true,
    );
  }
  revealEditor(editor: HTMLElement): void {
    if (this.#host === undefined) return;
    const root = this.#host.root;
    const key = tabs.find((k) => section(root, k)?.contains(editor) === true);
    if (key === undefined) return;
    if (this.#view.tab !== key) this.show(key);
    this.#unfoldEditor(editor);
    if (key === 'metadata' || editor.closest('.is-filtered-out') === null) return;
    this.#view.searches.delete(key);
    if (key !== 'comments') this.#view.filters[key] = 'all';
    const tools = root.querySelector<HTMLElement>('.abyss-inspector-tools');
    if (tools !== null) this.#returnAdd(root, tools);
    this.refresh();
  }
  #unfoldEditor(editor: HTMLElement): void {
    const group = editor.closest<HTMLElement>('.abyss-inspector-fields');
    if (group?.hidden === true) this.#expand.get(group)?.();
  }
  #button(key: Tab): HTMLButtonElement | null | undefined {
    return this.#host?.root.querySelector<HTMLButtonElement>(`[data-inspector-tab="${key}"]`);
  }
  show(key: Tab, persist = false): void {
    if (this.#view.tab === key || this.#host === undefined) return;
    this.remember();
    this.#host.dismiss();
    this.#view.tab = key;
    if (persist) this.save({ tab: key });
    this.refresh();
    this.restore();
  }
  restore(): void {
    const root = this.#host?.root;
    if (root === undefined) return;
    const scroller = scrollport(root, this.#view.tab);
    if (scroller != null) scroller.scrollTop = this.#view.scroll.get(place(this.#view)) ?? 0;
  }
  refresh(): void {
    const host = this.#host,
      task = this.#task;
    if (host === undefined || task === undefined) return;
    const root = host.root,
      active = this.#view.tab;
    if ((active === 'blocks' || active === 'blocked-by') && section(root, active) === null)
      host.reveal();
    tabs.forEach((key) => {
      const button = this.#button(key);
      if (button != null) updateTab(button, key, task, key === active);
    });
    const tools = root.querySelector<HTMLElement>('.abyss-inspector-tools');
    if (tools === null) return;
    if (active === 'comments') host.orderComments(this.#view.latest);
    this.#refreshTools(root, tools, active, task);
    if (active !== 'metadata') this.#filter(active, task);
  }

  #returnAdd(root: HTMLElement, tools: HTMLElement): void {
    const previous = tabs.find((key) => key === tools.dataset['tab']);
    const add = tools.querySelector('.abyss-inspector-add');
    if (previous !== undefined && add !== null) section(root, previous)?.append(add);
    tools.removeAttribute('data-tab');
  }

  #refreshTools(root: HTMLElement, tools: HTMLElement, active: Tab, task: TaskLike): void {
    if (active === 'metadata' && tools.hidden === true) return;
    const rebuild = tools.dataset['tab'] !== active || tools.childElementCount === 0;
    if (rebuild) this.#returnAdd(root, tools);
    tools.hidden = active === 'metadata';
    if (active === 'metadata') {
      tools.empty();
      return;
    }
    const pane = section(root, active);
    this.#tools(tools, active, choices(this.#view, active, task, pane), rebuild);
    // Dependency sections can be replaced while their tab stays active.
    const add = pane?.querySelector('.abyss-inspector-add');
    if (add != null) {
      tools.querySelector('.abyss-inspector-add')?.remove();
      tools.querySelector('.abyss-inspector-find')?.after(add);
    }
  }

  #tools(tools: HTMLElement, key: ListTab, options: Choice[], rebuild: boolean): void {
    if (rebuild) {
      tools.empty();
      tools.dataset['tab'] = key;
      const group = tools.createDiv({
        cls: 'abyss-inspector-switch',
        attr: { role: 'group', 'aria-labelledby': `${this.#prefix}-${key}` },
      });
      for (const option of options) this.#option(group, option);
      this.#search(tools, key);
      return;
    }
    options.forEach((option) => {
      const button = tools.querySelector<HTMLButtonElement>(
        `[data-inspector-filter="${option.id}"]`,
      );
      button?.setAttribute('aria-pressed', String(option.selected));
      const label = button?.firstChild;
      if (label != null && label.textContent !== option.text) label.textContent = option.text;
      if (option.count !== undefined) button?.querySelector('span')?.setText(String(option.count));
    });
  }

  #option(group: HTMLElement, option: Choice): void {
    const button = group.createEl('button', {
      text: option.text,
      attr: {
        type: 'button',
        'data-inspector-filter': option.id,
        'aria-pressed': String(option.selected),
      },
    });
    if (option.count !== undefined) button.createSpan({ text: String(option.count) });
    button.addEventListener('click', () => {
      this.remember();
      option.choose();
      this.refresh();
      this.restore();
      if (this.#view.tab === 'comments') {
        const input = this.#host?.root.querySelector('.abyss-comment-input:not(.is-collapsed)');
        if (input?.parentElement != null)
          input.parentElement.scrollTop = this.#view.latest ? 0 : input.parentElement.scrollHeight;
      }
    });
  }

  #search(tools: HTMLElement, key: ListTab): void {
    const view = this.#view;
    const query = view.searches.get(key);
    tools.classList.toggle('is-searching', query !== undefined);
    const toggle = tools.createEl('button', {
      cls: 'clickable-icon abyss-inspector-find',
      attr: {
        type: 'button',
        'aria-label': query === undefined ? uiText('search') : uiText('close'),
        'aria-expanded': String(query !== undefined),
      },
    });
    tools.querySelector('.abyss-inspector-switch')?.after(toggle);
    setIcon(toggle, query === undefined ? 'search' : 'x');
    toggle.addEventListener('click', () => {
      this.remember();
      if (query === undefined) view.searches.set(key, '');
      else view.searches.delete(key);
      toggle.remove();
      tools.querySelector('input')?.remove();
      this.#search(tools, key);
      this.refresh();
      this.restore();
      tools
        .querySelector<HTMLElement>(query === undefined ? 'input' : '.abyss-inspector-find')
        ?.focus({ preventScroll: true });
    });
    if (query === undefined) return;
    const search = tools.createEl('input', {
      type: 'search',
      placeholder: uiText('filter'),
      attr: { 'data-search-tab': key, 'aria-labelledby': `${this.#prefix}-${key}` },
    });
    search.value = query;
    search.addEventListener('input', () => {
      view.searches.set(key, search.value);
      view.scroll.delete(place(view));
      if (this.#task !== undefined) this.#filter(key, this.#task);
      this.restore();
    });
    search.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      event.preventDefault();
      toggle.click();
    });
  }

  #canPreview(input: HTMLElement, list: HTMLElement | null): list is HTMLElement {
    return (
      list !== null &&
      input.parentElement === list &&
      input.ownerDocument.activeElement === input &&
      this.#host?.root.contains(input) === true
    );
  }

  #revealPreview(key: 'comments' | 'subtasks', list: HTMLElement, latest: boolean): void {
    if (
      this.#task !== undefined &&
      (this.#view.searches.has(key) ||
        (key === 'subtasks' && this.#view.filters.subtasks === 'closed'))
    )
      this.#filter(key, this.#task);
    else this.#empty(list, false);
    list.scrollTop = latest ? 0 : list.scrollHeight;
  }

  previewEntry(
    command: { type: 'add-comment' | 'add-subtask'; text: string },
    input: HTMLInputElement | HTMLTextAreaElement,
    registry: StatusRegistry,
    list = input.parentElement,
  ): EntryPreview | undefined {
    if (!this.#canPreview(input, list)) return undefined;
    const key = command.type === 'add-comment' ? 'comments' : 'subtasks';
    const value = input.value;
    if ((key === 'comments' ? value : value.trim()) !== command.text) return undefined;
    const start = input.selectionStart,
      end = input.selectionEnd;
    const row = renderPreview(list, key, command.text, registry);
    const latest = key === 'comments' && this.#view.latest;
    input.value = '';
    if (latest) input.after(row);
    else input.before(row);
    this.#revealPreview(key, list, latest);
    let done = false;
    return {
      finish: (changed) => {
        if (done) return;
        done = true;
        row.remove();
        if (!input.isConnected) return;
        if (!changed && input.value === '') {
          input.value = value;
          input.setSelectionRange(start, end);
        }
        if (!changed && this.#view.tab === key && this.#task !== undefined)
          this.#filter(key, this.#task);
      },
    };
  }
  #filter(key: ListTab, task: TaskLike): void {
    const host = this.#host;
    if (host === undefined) return;
    const list = scrollport(host.root, key);
    if (list == null) return;
    const view = this.#view,
      query = view.searches.get(key)?.trim().toLocaleLowerCase() ?? '';
    const rows = Array.from(
      list.querySelectorAll<HTMLElement>(
        key === 'comments' ? '.abyss-comment-row' : '.abyss-subtask-row:not(.abyss-undo-row)',
      ),
    );
    const filter = key === 'comments' ? 'all' : view.filters[key];
    let matches = 0;
    rows.forEach((row, index) => {
      const child = key === 'subtasks' ? task.subtasks[index] : undefined;
      const closed = child !== undefined ? isClosed(child) : row.dataset['state'] === 'satisfied';
      const text =
        key === 'comments'
          ? (host.commentText(row) ?? row.textContent)
          : (child?.title ?? row.textContent);
      const hidden =
        (filter !== 'all' && (filter === 'closed') !== closed) ||
        !text.toLocaleLowerCase().includes(query);
      row.classList.toggle('is-filtered-out', hidden);
      if (!hidden) matches++;
    });
    this.#empty(list, matches === 0 && rows.length > 0);
  }
  #empty(list: HTMLElement, show: boolean): void {
    const empty = list.querySelector<HTMLElement>('.abyss-inspector-empty');
    if (show) {
      (empty ?? list.createDiv({ cls: 'abyss-inspector-empty' })).setText(uiText('noResults'));
    } else empty?.remove();
  }
  fold(section: HTMLElement, key: Fold, label: string): HTMLElement {
    const head = section.createDiv({ cls: 'abyss-inspector-fold' });
    const button = head.createEl('button', {
      attr: { type: 'button', 'data-inspector-fold': key },
    });
    const icon = button.createSpan();
    button.createSpan({ cls: 'abyss-right-section-label', text: label });
    const body = section.createDiv({ cls: 'abyss-inspector-fields' });
    const update = (): void => {
      body.hidden = this.#view.folded.has(key);
      button.setAttribute('aria-expanded', String(!body.hidden));
      setIcon(icon, body.hidden ? 'chevron-right' : 'chevron-down');
    };
    this.#expand.set(body, () => {
      this.#view.folded.delete(key);
      update();
    });
    button.addEventListener('click', () => {
      if (body.hidden === true) this.#view.folded.delete(key);
      else this.#view.folded.add(key);
      update();
      this.save({ [`${key}Open`]: body.hidden === false });
    });
    update();
    return body;
  }
}
