import { syntaxTree } from '@codemirror/language';
import { Prec, StateEffect, type Extension, type Line, type Range } from '@codemirror/state';
import {
  Decoration,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type EditorView,
  type ViewUpdate,
} from '@codemirror/view';
import {
  editorInfoField,
  editorLivePreviewField,
  MarkdownView,
  type Editor,
  type Menu,
  type TFile,
} from 'obsidian';
import { noteTaskMarker, readTaskLinePrefix, type TaskPriority } from '../../tasks';
import { renderStatusMarker } from '../StatusMarker';
import type { NoteAction, NoteActions } from './actions';
import { finishNoteInput, noteSuggestionExtension } from './suggestions';
import { editorHit, noteNodeAt } from './target';

function hostView(view: EditorView): MarkdownView | undefined {
  const host = view.state.field(editorInfoField, false);
  return host instanceof MarkdownView && host.file !== null ? host : undefined;
}

function isNoteTask(view: EditorView, line: Line): boolean {
  const prefix = readTaskLinePrefix(line.text);
  if (prefix === null) return false;
  const token = syntaxTree(view.state).resolveInner(line.from + prefix.prefixEnd - 1, -1);
  return /(?:^|[_-])task(?:$|[_-])/.test(token.name);
}

interface Marker {
  readonly statusSymbol: string;
  readonly priority: TaskPriority;
  readonly blocked: boolean;
}

const refresh = StateEffect.define<null>();

class Checkbox extends WidgetType {
  constructor(
    private readonly actions: NoteActions,
    private readonly marker: Marker,
    private readonly revision: number,
  ) {
    super();
  }
  override eq(other: Checkbox): boolean {
    return (
      this.actions === other.actions &&
      this.revision === other.revision &&
      this.marker.statusSymbol === other.marker.statusSymbol &&
      this.marker.priority === other.marker.priority &&
      this.marker.blocked === other.marker.blocked
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const el = view.dom.ownerDocument.adoptNode(createFragment()).createSpan();
    el.className = 'abyss-note-checkbox';
    const invoke = (action: NoteAction): void => {
      const host = hostView(view);
      if (!el.isConnected || host?.file == null) return;
      const line = view.state.doc.lineAt(view.posAtDOM(el));
      if (!isNoteTask(view, line)) return;
      finishNoteInput(view);
      this.actions.act(editorHit(view, host, host.file, line.number - 1), action);
    };
    renderStatusMarker(el, {
      task: this.marker,
      registry: this.actions.options.registry,
      completionBlocked: this.marker.blocked,
      onLeftClick: () => {
        invoke('toggle');
      },
      onBlockedClick: () => {
        invoke('toggle');
      },
      onContextMenu: invoke,
    });
    el.onmousedown = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    };
    return el;
  }
}

class NoteViewport {
  decorations: DecorationSet = Decoration.none;
  private readonly cache = new Map<string, ReturnType<typeof noteTaskMarker>>();
  private context:
    | {
        readonly line: Line;
        readonly doc: EditorView['state']['doc'];
        readonly time: number;
      }
    | null
    | undefined = undefined;
  private revision = -1;
  dependencies = false;

  constructor(
    readonly view: EditorView,
    private readonly owner: NoteEditors,
  ) {
    this.render();
    this.owner.views.add(this);
    view.dom.addEventListener('contextmenu', this.capture, true);
  }

  destroy(): void {
    this.view.dom.removeEventListener('contextmenu', this.capture, true);
    this.owner.views.delete(this);
  }

  private readonly capture = (event: MouseEvent): void => {
    this.context = null;
    const pos = this.view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (pos === null) return;
    const doc = this.view.state.doc;
    this.context = { doc, line: doc.lineAt(pos), time: Date.now() };
  };

  menu(menu: Menu, editor: Editor): void {
    const host = hostView(this.view);
    if (host?.file == null || host.editor !== editor || !this.owner.actions.enabled(host.file))
      return;
    const context = this.context;
    this.context = undefined;
    if (context === null) return;
    const { doc, selection } = this.view.state;
    const line =
      context?.doc === doc && Date.now() - context.time < 1000
        ? context.line
        : doc.lineAt(selection.main.head);
    if (!isNoteTask(this.view, line)) return;
    finishNoteInput(this.view);
    this.owner.actions.addEdit(menu, editorHit(this.view, host, host.file, line.number - 1));
  }

  update(update: ViewUpdate): void {
    if (
      update.viewportChanged ||
      update.docChanged ||
      this.revision !== this.owner.revision ||
      update.startState.field(editorLivePreviewField, false) !==
        update.state.field(editorLivePreviewField, false) ||
      syntaxTree(update.startState) !== syntaxTree(update.state) ||
      update.transactions.some((t) => t.effects.some((e) => e.is(refresh)))
    )
      this.render();
  }

  private render(): void {
    const file = hostView(this.view)?.file;
    this.revision = this.owner.revision;
    if (
      file == null ||
      this.view.state.field(editorLivePreviewField, false) !== true ||
      !this.owner.actions.enabled(file)
    ) {
      this.decorations = Decoration.none;
      return;
    }
    this.dependencies = false;
    const widgets = [];
    let last = 0;
    for (const { from, to } of this.view.visibleRanges) {
      const doc = this.view.state.doc;
      const end = doc.lineAt(to).number;
      for (let i = Math.max(last + 1, doc.lineAt(from).number); i <= end; i++) {
        const line = doc.line(i);
        const widget = this.checkbox(file, line);
        if (widget !== undefined)
          widgets.push(Decoration.line({ class: 'abyss-note-line' }).range(line.from), widget);
      }
      last = end;
    }
    this.decorations = Decoration.set(widgets);
  }

  private checkbox(file: TFile, line: Line): Range<Decoration> | undefined {
    if (!isNoteTask(this.view, line)) return undefined;
    const task = this.cache.get(line.text) ?? noteTaskMarker(line.text);
    if (task === undefined) return undefined;
    if (this.cache.size >= 256) this.cache.clear();
    this.cache.set(line.text, task);
    const dependent = line.text.includes('⛔');
    this.dependencies ||= dependent;
    const blocked = dependent && this.owner.blocked(file, line.number - 1);
    const start = line.from + line.text.indexOf('[');
    const widget = new Checkbox(this.owner.actions, { ...task, blocked }, this.revision);
    return Decoration.widget({ widget, side: 1 }).range(start + 2 + task.statusSymbol.length);
  }
}

export class NoteEditors {
  readonly views = new Set<NoteViewport>();
  revision = 0;
  constructor(readonly actions: NoteActions) {}

  extension(): Extension {
    const { options } = this.actions;
    return [
      Prec.highest(
        ViewPlugin.define((view) => new NoteViewport(view, this), {
          decorations: (item) => item.decorations,
        }),
      ),
      noteSuggestionExtension({
        services: options.services,
        task: isNoteTask,
        enabled: (view) => {
          const file = hostView(view)?.file;
          return options.settings.noteTaskSuggestions && file != null && !options.excluded(file);
        },
      }),
    ];
  }

  blocked(file: TFile, line: number): boolean {
    const { source } = this.actions.options;
    const note = source(file);
    const entry = note === undefined ? undefined : noteNodeAt(note.roots, line);
    return entry !== undefined && this.actions.blocked(entry);
  }

  refresh(settings: boolean): void {
    if (settings) this.revision++;
    for (const { view, dependencies } of this.views) {
      if ((settings || dependencies) && view.dom.isConnected)
        view.dispatch({ effects: refresh.of(null) });
    }
  }
}
