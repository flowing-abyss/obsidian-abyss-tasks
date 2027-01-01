import { syntaxTree } from '@codemirror/language';
import {
  Prec,
  StateEffect,
  type Extension,
  type Line,
  type Range,
  type Text,
} from '@codemirror/state';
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
import type { NoteActions } from './actions';
import { noteCheckbox } from './checkbox';
import { finishNoteInput, noteSuggestionExtension } from './suggestions';
import { editableNote, editorHit, noteNodeAt, type NoteHit } from './target';

function hostView(view: EditorView): MarkdownView | undefined {
  const host = view.state.field(editorInfoField, false);
  return host instanceof MarkdownView && host.file !== null ? host : undefined;
}

function isNoteTask(view: EditorView, line: Line): boolean {
  const prefix = readTaskLinePrefix(line.text);
  if (prefix === null) return false;
  const token = syntaxTree(view.state).resolveInner(line.from + prefix.prefixEnd - 1, -1);
  return token.name === 'TaskMarker' || /(?:^|[_-])task(?:$|[_-])/.test(token.name);
}

interface Marker {
  readonly statusSymbol: string;
  readonly priority: TaskPriority;
  readonly blocked: boolean;
}

const refresh = StateEffect.define<null>();

class Checkbox extends WidgetType {
  constructor(
    private readonly viewport_abyssPrivate: NoteViewport,
    private readonly marker_abyssPrivate: Marker,
    private readonly revision_abyssPrivate: number,
  ) {
    super();
  }
  override eq(other: Checkbox): boolean {
    return (
      this.viewport_abyssPrivate === other.viewport_abyssPrivate &&
      this.revision_abyssPrivate === other.revision_abyssPrivate &&
      this.marker_abyssPrivate.statusSymbol === other.marker_abyssPrivate.statusSymbol &&
      this.marker_abyssPrivate.priority === other.marker_abyssPrivate.priority &&
      this.marker_abyssPrivate.blocked === other.marker_abyssPrivate.blocked
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const viewport = this.viewport_abyssPrivate;
    const marker = this.marker_abyssPrivate;
    const el = noteCheckbox(
      view.dom,
      viewport.actions,
      { task: marker, blocked: marker.blocked },
      (root) => {
        const host = hostView(view);
        if (host?.file == null || !editableNote(view.state)) return undefined;
        const line = view.state.doc.lineAt(view.posAtDOM(root));
        if (!isNoteTask(view, line)) return undefined;
        finishNoteInput(view);
        return viewport.hit(host, host.file, line);
      },
    );
    el.onmousedown = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    };
    return el;
  }
}

class NoteViewport {
  decorations: DecorationSet = Decoration.none;
  private readonly cache_abyssPrivate = new Map<string, ReturnType<typeof noteTaskMarker>>();
  private context_abyssPrivate:
    | {
        readonly line: Line;
        readonly doc: EditorView['state']['doc'];
        readonly time: number;
      }
    | null
    | undefined = undefined;
  private revision_abyssPrivate = -1;
  private draft_abyssPrivate:
    | { readonly doc: Text; readonly file: TFile; readonly mtime: number; typed: boolean }
    | undefined;
  dependencies = false;
  enabled = false;

  constructor(
    readonly view: EditorView,
    private readonly owner_abyssPrivate: NoteEditors,
  ) {
    this.render_abyssPrivate();
    this.owner_abyssPrivate.views.add(this);
    view.dom.addEventListener('contextmenu', this.capture_abyssPrivate, true);
  }

  get actions(): NoteActions {
    return this.owner_abyssPrivate.actions;
  }

  hit(host: MarkdownView, file: TFile, line: Line): NoteHit {
    const draft = this.draft_abyssPrivate;
    return editorHit(this.view, host, file, {
      line: line.number - 1,
      draftBase: draft?.file === file && draft.typed ? draft.doc : undefined,
    });
  }

  destroy(): void {
    this.view.dom.removeEventListener('contextmenu', this.capture_abyssPrivate, true);
    this.owner_abyssPrivate.views.delete(this);
  }

  private readonly capture_abyssPrivate = (event: MouseEvent): void => {
    this.context_abyssPrivate = null;
    const pos = this.view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (pos === null) return;
    const doc = this.view.state.doc;
    this.context_abyssPrivate = { doc, line: doc.lineAt(pos), time: Date.now() };
  };

  menu(menu: Menu, editor: Editor): void {
    const host = hostView(this.view);
    if (
      host?.file == null ||
      !editableNote(this.view.state) ||
      host.editor !== editor ||
      !this.owner_abyssPrivate.actions.enabled(host.file)
    )
      return;
    const line = this.contextLine_abyssPrivate();
    if (line === undefined || !isNoteTask(this.view, line)) return;
    finishNoteInput(this.view);
    this.actions.addEdit(menu, this.hit(host, host.file, line));
  }

  private contextLine_abyssPrivate(): Line | undefined {
    const context = this.context_abyssPrivate;
    this.context_abyssPrivate = undefined;
    const { doc, selection } = this.view.state;
    if (context === undefined || (context !== null && Date.now() - context.time >= 1000))
      return doc.lineAt(selection.main.head);
    return context?.doc === doc ? context.line : undefined;
  }

  // List commands may create and indent a child without an input annotation.
  // Keep the original CM text but only authorize a flush after actual input.
  private trackDraft_abyssPrivate(update: ViewUpdate): void {
    const file = hostView(this.view)?.file;
    const typed = update.transactions.some(
      (tr) => tr.isUserEvent('input') || tr.isUserEvent('delete'),
    );
    const draft = this.draft_abyssPrivate;
    if (file == null || (!typed && !this.view.hasFocus)) this.draft_abyssPrivate = undefined;
    else if (draft?.file !== file || draft.mtime !== file.stat.mtime)
      this.draft_abyssPrivate = { doc: update.startState.doc, file, mtime: file.stat.mtime, typed };
    else if (typed) draft.typed = true;
  }

  update(update: ViewUpdate): void {
    if (update.docChanged) this.trackDraft_abyssPrivate(update);
    if (
      update.viewportChanged ||
      editableNote(update.startState) !== editableNote(update.state) ||
      update.docChanged ||
      this.revision_abyssPrivate !== this.owner_abyssPrivate.revision ||
      update.startState.field(editorLivePreviewField, false) !==
        update.state.field(editorLivePreviewField, false) ||
      syntaxTree(update.startState) !== syntaxTree(update.state) ||
      update.transactions.some((t) => t.effects.some((e) => e.is(refresh)))
    )
      this.render_abyssPrivate();
  }

  private render_abyssPrivate(): void {
    const file = hostView(this.view)?.file;
    this.revision_abyssPrivate = this.owner_abyssPrivate.revision;
    this.dependencies = false;
    this.enabled =
      file != null &&
      editableNote(this.view.state) &&
      this.view.state.field(editorLivePreviewField, false) === true &&
      this.actions.enabled(file);
    if (file == null || !this.enabled) {
      this.decorations = Decoration.none;
      return;
    }
    const widgets = [];
    let last = 0;
    for (const { from, to } of this.view.visibleRanges) {
      const doc = this.view.state.doc;
      const end = doc.lineAt(to).number;
      for (let i = Math.max(last + 1, doc.lineAt(from).number); i <= end; i++) {
        const line = doc.line(i);
        const widget = this.checkbox_abyssPrivate(file, line);
        if (widget !== undefined)
          widgets.push(Decoration.line({ class: 'abyss-note-line' }).range(line.from), widget);
      }
      last = end;
    }
    this.decorations = Decoration.set(widgets);
  }

  private checkbox_abyssPrivate(file: TFile, line: Line): Range<Decoration> | undefined {
    if (!isNoteTask(this.view, line)) return undefined;
    const task = this.cache_abyssPrivate.get(line.text) ?? noteTaskMarker(line.text);
    if (task === undefined) return undefined;
    if (this.cache_abyssPrivate.size >= 256) this.cache_abyssPrivate.clear();
    this.cache_abyssPrivate.set(line.text, task);
    const dependent = line.text.includes('⛔');
    this.dependencies ||= dependent;
    const blocked = dependent && this.owner_abyssPrivate.blocked(file, line.number - 1);
    const start = line.from + line.text.indexOf('[');
    const widget = new Checkbox(this, { ...task, blocked }, this.revision_abyssPrivate);
    return Decoration.widget({ widget, side: 1 }).range(start + 2 + task.statusSymbol.length);
  }
}

export class NoteEditors {
  readonly views = new Set<NoteViewport>();
  revision = 0;
  readonly extensions: Extension[] = [];
  private readonly checkboxes_abyssPrivate = Prec.highest(
    ViewPlugin.define((view) => new NoteViewport(view, this), {
      decorations: (item) => item.decorations,
    }),
  );
  private readonly suggestions_abyssPrivate: Extension;
  constructor(readonly actions: NoteActions) {
    const { options } = actions;
    this.suggestions_abyssPrivate = noteSuggestionExtension({
      services: options.services,
      task: isNoteTask,
      enabled: (view) => {
        const file = hostView(view)?.file;
        return options.settings.noteTaskSuggestions && file != null && !options.excluded(file);
      },
    });
    this.configure();
  }

  /** Obsidian retains the registered array and reloads its contents on updateOptions. */
  configure(): boolean {
    const { noteTaskCheckboxes, noteTaskSuggestions } = this.actions.options.settings;
    if (
      this.extensions.includes(this.checkboxes_abyssPrivate) === noteTaskCheckboxes &&
      this.extensions.includes(this.suggestions_abyssPrivate) === noteTaskSuggestions
    )
      return false;
    this.extensions.length = 0;
    if (noteTaskCheckboxes) this.extensions.push(this.checkboxes_abyssPrivate);
    if (noteTaskSuggestions) this.extensions.push(this.suggestions_abyssPrivate);
    return true;
  }

  blocked(file: TFile, line: number): boolean {
    const note = this.actions.source(file);
    const entry = note === undefined ? undefined : noteNodeAt(note.roots, line);
    return entry !== undefined && this.actions.blocked(entry);
  }

  refresh(settings: boolean, paths: ReadonlySet<string>): void {
    if (settings) this.revision++;
    for (const { view, dependencies, enabled } of this.views) {
      if (!view.dom.isConnected) continue;
      if (!settings && !dependencies) {
        const file = hostView(view)?.file;
        if (file == null || !paths.has(file.path) || enabled === this.actions.enabled(file))
          continue;
      }
      view.dispatch({ effects: refresh.of(null) });
    }
  }
}
