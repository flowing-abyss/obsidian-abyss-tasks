import {
  MarkdownRenderChild,
  Menu,
  type MarkdownPostProcessorContext,
  type MarkdownSectionInformation,
  type TFile,
} from 'obsidian';
import { readTaskLinePrefix } from '../../tasks';
import { isRealmHTMLElement } from '../domRealm';
import { renderStatusMarker } from '../StatusMarker';
import type { NoteActions } from './actions';
import { noteNodeAt, plainText, type NoteHit, type NoteSource } from './target';

const foreign = '.internal-embed,.markdown-embed,pre,code,[class*="block-language-"]';

export function readingInputs(el: HTMLElement): HTMLInputElement[] {
  const byLine = new Map<number, HTMLInputElement | null>();
  for (const input of el.querySelectorAll<HTMLInputElement>(
    'li.task-list-item > input.task-list-item-checkbox[data-line]',
  )) {
    const value = input.dataset['line'] ?? '';
    if (
      input.closest(foreign) !== null ||
      !/^\d+$/u.test(value) ||
      input.parentElement?.dataset['line'] !== value
    )
      continue;
    const line = Number(value);
    byLine.set(line, byLine.has(line) ? null : input);
  }
  return [...byLine.values()].filter((item) => item !== null);
}

interface Row {
  readonly original: HTMLInputElement;
  readonly root: HTMLElement;
}

export class NoteSection extends MarkdownRenderChild {
  private readonly rows: Row[] = [];
  private dependent = false;
  private readonly hits = new WeakMap<Element, NoteHit>();
  constructor(
    el: HTMLElement,
    private readonly context: MarkdownPostProcessorContext,
    private readonly file: TFile,
    private readonly actions: NoteActions,
  ) {
    super(el);
  }

  override onload(): void {
    this.registerDomEvent(this.containerEl, 'contextmenu', (ev) => {
      this.menu(ev);
    });
    this.register(() => {
      this.reset();
    });
    this.render();
  }

  reset(): void {
    for (const { original, root } of this.rows) root.replaceWith(original);
    this.rows.length = 0;
  }

  private menu(ev: MouseEvent): void {
    if (
      ev.defaultPrevented ||
      !isRealmHTMLElement(ev.target) ||
      ev.target.closest(`a,button,input,${foreign}`) !== null
    )
      return;
    const li = ev.target.closest('li.task-list-item');
    const hit = li === null ? undefined : this.hits.get(li);
    if (hit === undefined || !hit.current() || !this.actions.enabled(hit.file)) return;
    if (hit.win.getSelection()?.isCollapsed === false) return;
    ev.preventDefault();
    ev.stopPropagation();
    const menu = new Menu();
    this.actions.addEdit(menu, hit);
    menu.showAtMouseEvent(ev);
  }

  refresh(paths: ReadonlySet<string>): void {
    if (this.dependent || this.rows.length === 0 || paths.has(this.file.path)) this.render();
  }

  render(): void {
    this.reset();
    if (!this.actions.enabled(this.file)) return;
    const el = this.containerEl;
    const source = this.actions.options.source(this.file);
    const section = this.context.getSectionInfo(el);
    if (section === null || source === undefined) return;
    const content = plainText(source.content);
    const lines = section.text.split('\n');
    const text = lines.join('\n');
    if (
      content !== text &&
      content
        .split('\n')
        .slice(section.lineStart, section.lineEnd + 1)
        .join('\n') !== text.trimEnd()
    )
      return;
    this.install(source, section, lines, content);
  }

  private install(
    source: NoteSource,
    section: MarkdownSectionInformation,
    lines: string[],
    content: string,
  ): void {
    const el = this.containerEl;
    this.dependent = false;
    const text = section.text;
    for (const original of readingInputs(el)) {
      const offset = Number(original.dataset['line']);
      const line = section.lineStart + offset;
      const item = original.parentElement;
      if (item === null || line > section.lineEnd) continue;
      const value = lines[content === text ? line : offset];
      if (value === undefined || readTaskLinePrefix(value) === null) continue;
      const entry = noteNodeAt(source.roots, line);
      if (entry === undefined) continue;
      this.dependent ||= entry.node.dependsOn.length > 0;
      const root = el.ownerDocument.adoptNode(createFragment()).createSpan();
      root.className = 'abyss-note-checkbox';
      const hit: NoteHit = {
        file: this.file,
        line,
        content,
        win: el.win,
        current: () => root.isConnected && this.context.sourcePath === this.file.path,
      };
      renderStatusMarker(root, {
        task: entry.node,
        registry: this.actions.options.registry,
        completionBlocked: this.actions.blocked(entry),
        onBlockedClick: () => {
          this.actions.act(hit, 'toggle');
        },
        onLeftClick: () => {
          this.actions.act(hit, 'toggle');
        },
        onContextMenu: (ev) => {
          this.actions.act(hit, ev);
        },
      });
      this.hits.set(item, hit);
      this.rows.push({ original, root });
      original.replaceWith(root);
    }
  }
}
