import {
  MarkdownRenderChild,
  Menu,
  type MarkdownPostProcessorContext,
  type MarkdownSectionInformation,
  type TFile,
} from 'obsidian';
import { readTaskLinePrefix } from '../../tasks';
import { isRealmHTMLElement } from '../domRealm';
import type { NoteActions } from './actions';
import { noteCheckbox } from './checkbox';
import { noteNodeAt, plainText, type NoteHit, type NoteSource } from './target';

const foreign = '.internal-embed,.markdown-embed,pre,code,[class*="block-language-"]';

export function readingInputs(el: HTMLElement): HTMLInputElement[] {
  const byLine = new Map<number, HTMLInputElement | null>();
  for (const input of el.querySelectorAll<HTMLInputElement>(
    ':is(li.task-list-item, li.task-list-item > p) > input.task-list-item-checkbox[data-line]',
  )) {
    const value = input.dataset['line'] ?? '';
    if (
      input.closest(foreign) !== null ||
      !/^\d+$/u.test(value) ||
      input.closest<HTMLElement>('li')?.dataset['line'] !== value
    )
      continue;
    const line = Number(value);
    byLine.set(line, byLine.has(line) ? null : input);
  }
  return [...byLine.values()].filter((item) => item !== null);
}

interface Row {
  readonly hit: NoteHit;
  readonly original: HTMLInputElement;
  readonly root: HTMLElement;
}

export class NoteSection extends MarkdownRenderChild {
  private readonly rows_abyssPrivate = new Map<Element, Row>();
  private dependent_abyssPrivate = false;
  constructor(
    el: HTMLElement,
    private readonly context_abyssPrivate: MarkdownPostProcessorContext,
    private readonly file_abyssPrivate: TFile,
    private readonly actions_abyssPrivate: NoteActions,
  ) {
    super(el);
  }

  override onload(): void {
    this.registerDomEvent(this.containerEl, 'contextmenu', (ev) => {
      this.menu_abyssPrivate(ev);
    });
    this.register(() => {
      this.reset();
    });
    this.render();
  }

  reset(): void {
    for (const { original, root } of this.rows_abyssPrivate.values()) root.replaceWith(original);
    this.rows_abyssPrivate.clear();
  }

  private menu_abyssPrivate(ev: MouseEvent): void {
    if (
      ev.defaultPrevented ||
      !isRealmHTMLElement(ev.target) ||
      ev.target.closest(`a,button,input,${foreign}`) !== null
    )
      return;
    const li = ev.target.closest('li.task-list-item');
    const hit = li === null ? undefined : this.rows_abyssPrivate.get(li)?.hit;
    if (hit === undefined || !this.actions_abyssPrivate.active(hit)) return;
    if (ev.target.win.getSelection()?.isCollapsed === false) return;
    ev.preventDefault();
    ev.stopPropagation();
    const menu = new Menu();
    this.actions_abyssPrivate.addEdit(menu, hit);
    menu.showAtMouseEvent(ev);
  }

  refresh(paths: ReadonlySet<string>): void {
    if (
      this.dependent_abyssPrivate ||
      this.rows_abyssPrivate.size === 0 ||
      paths.has(this.file_abyssPrivate.path)
    )
      this.render();
  }

  render(): void {
    this.reset();
    if (!this.actions_abyssPrivate.enabled(this.file_abyssPrivate)) return;
    const el = this.containerEl;
    const source = this.actions_abyssPrivate.source(this.file_abyssPrivate);
    const section = this.context_abyssPrivate.getSectionInfo(el);
    if (section === null || source === undefined) return;
    const content = plainText(source.content);
    const text = section.text;
    const lines = content.split('\n');
    if (
      content !== text &&
      lines.slice(section.lineStart, section.lineEnd + 1).join('\n') !== text.trimEnd()
    )
      return;
    this.install_abyssPrivate(source, section, lines, content);
  }

  private install_abyssPrivate(
    source: NoteSource,
    section: MarkdownSectionInformation,
    lines: string[],
    content: string,
  ): void {
    const el = this.containerEl;
    this.dependent_abyssPrivate = false;
    for (const original of readingInputs(el)) {
      const offset = Number(original.dataset['line']);
      const line = section.lineStart + offset;
      const item = original.closest('li');
      if (item === null || line > section.lineEnd) continue;
      const value = lines[line];
      if (value === undefined || readTaskLinePrefix(value) === null) continue;
      const entry = noteNodeAt(source.roots, line);
      if (entry === undefined) continue;
      this.dependent_abyssPrivate ||= entry.node.dependsOn.length > 0;
      const hit: NoteHit = {
        file: this.file_abyssPrivate,
        line,
        content,
        current: () => {
          const active = this.rows_abyssPrivate.get(item)?.hit;
          return (
            item.isConnected &&
            active?.content === content &&
            active.line === line &&
            this.context_abyssPrivate.sourcePath === this.file_abyssPrivate.path
          );
        },
      };
      const actions = this.actions_abyssPrivate;
      const root = noteCheckbox(
        el,
        actions,
        { task: entry.node, blocked: actions.blocked(entry) },
        () => hit,
      );
      this.rows_abyssPrivate.set(item, { hit, original, root });
      original.replaceWith(root);
    }
  }
}
