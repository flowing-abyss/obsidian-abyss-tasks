import { completionStatus } from '@codemirror/autocomplete';
import { isolateHistory } from '@codemirror/commands';
import {
  Prec,
  StateEffect,
  StateField,
  Transaction,
  type Extension,
  type Line,
} from '@codemirror/state';
import {
  EditorView,
  keymap,
  showTooltip,
  ViewPlugin,
  type Tooltip,
  type ViewUpdate,
} from '@codemirror/view';
import { uiText } from '../../languages/messages';
import {
  normalizeNoteTaskLine,
  noteTaskSuggestion,
  readTaskLinePrefix,
  type NoteTaskSuggestion,
  type TaskInputServices,
} from '../../tasks';
import { editorChange } from './target';

interface Options {
  readonly services: TaskInputServices;
  readonly enabled: (view: EditorView) => boolean;
  readonly task: (view: EditorView, line: Line) => boolean;
}

const show = StateEffect.define<Tooltip | null>();
const hint = StateField.define<Tooltip | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(show)) return effect.value;
    return tr.docChanged || tr.selection !== undefined ? null : value;
  },
  provide: (field) => showTooltip.from(field),
});

interface Span {
  from: number;
  to: number;
}
interface Session {
  readonly line: Line;
  readonly touched: Span[];
  readonly dismissed: string | undefined;
}

function isTyping(tr: Transaction): boolean {
  return (
    tr.isUserEvent('input.type') ||
    tr.isUserEvent('input.paste') ||
    tr.isUserEvent('delete') ||
    tr.annotation(Transaction.userEvent) === 'input'
  );
}

function track(old: Session | undefined, update: ViewUpdate, line: Line): Session | undefined {
  const { startState, state } = update;
  const previous = startState.doc.lineAt(startState.selection.main.head);
  if (
    previous.from !== line.from ||
    state.selection.ranges.length !== 1 ||
    startState.selection.ranges.length !== 1
  )
    return undefined;
  if (!update.docChanged) return old;
  if (!update.transactions.every((tr) => !tr.docChanged || isTyping(tr))) return undefined;

  return edited(old, update, previous, line);
}

// Keep disjoint intervals so an untouched date between two edits stays protected.
function edited(
  old: Session | undefined,
  update: ViewUpdate,
  previous: Line,
  line: Line,
): Session | undefined {
  const { changes } = update;
  const spans: Span[] = [];
  const bounds = { local: true };
  changes.iterChanges((fromA, toA, fromB, toB) => {
    if (fromA < previous.from || toA > previous.to || fromB < line.from || toB > line.to)
      bounds.local = false;
    if (fromB < toB) spans.push({ from: fromB, to: toB });
  });
  if (!bounds.local) return undefined;
  for (const span of old?.touched ?? []) {
    const from = changes.mapPos(span.from, 1),
      to = changes.mapPos(span.to, -1);
    if (from < to) spans.push({ from, to });
  }
  return { line, touched: merge(spans), dismissed: old?.dismissed };
}

function merge(spans: Span[]): Span[] {
  const merged: Span[] = [];
  for (const span of spans.sort((a, b) => a.from - b.from)) {
    const last = merged[merged.length - 1];
    if (last === undefined || last.to < span.from) merged.push(span);
    else last.to = Math.max(last.to, span.to);
  }
  return merged;
}

function phrase(line: Line, result: NoteTaskSuggestion): string {
  return line.text.slice(result.from, result.to);
}

function onScreen(dom: HTMLElement): boolean {
  const win = dom.ownerDocument.defaultView;
  if (!dom.isConnected || win === null) return false;
  const box = dom.getBoundingClientRect();
  return (
    box.width > 0 &&
    box.height > 0 &&
    box.top < win.innerHeight &&
    box.left < win.innerWidth &&
    box.right > 0 &&
    box.bottom > 0
  );
}

function competing(view: EditorView): boolean {
  return (
    completionStatus(view.state) !== null ||
    view.dom.ownerDocument.querySelector('.suggestion-container, .cm-tooltip-autocomplete') !== null
  );
}

function canEdit(view: EditorView, options: Options): boolean {
  return !view.state.readOnly && view.state.facet(EditorView.editable) && options.enabled(view);
}

function change(view: EditorView, line: Line, text: string): void {
  const edit = editorChange(line.text, text);
  view.dispatch({
    changes: { from: line.from + edit.from, to: line.from + edit.to, insert: edit.insert },
    annotations: isolateHistory.of('full'),
    userEvent: 'input.abyss.suggestion',
  });
}

const sessions = new WeakMap<EditorView, Suggestions>();

/** Normalize the dirty line before a gesture captures the document revision. */
export function finishNoteInput(view: EditorView): void {
  sessions.get(view)?.blur();
}

class Suggestions {
  private session: Session | undefined;
  private timer: number | undefined;
  private visible: { result: NoteTaskSuggestion; dom: HTMLElement } | undefined;
  private reported = false;
  constructor(
    private readonly view: EditorView,
    private readonly options: Options,
  ) {
    sessions.set(view, this);
  }

  destroy(): void {
    sessions.delete(this.view);
    this.clear();
    this.session = undefined;
  }

  private clear(): void {
    this.view.dom.ownerDocument.defaultView?.clearTimeout(this.timer);
    this.timer = undefined;
    this.visible = undefined;
  }

  changed(update: ViewUpdate): void {
    if (!update.docChanged && !update.selectionSet) return;
    this.clear();
    const previous = this.session;
    this.session = undefined;
    if (!canEdit(this.view, this.options)) return;
    const { state } = update;
    const line = state.doc.lineAt(state.selection.main.head);
    if (previous !== undefined && line.from !== previous.line.from) {
      this.leave(update, previous.line);
      return;
    }
    if (!this.view.hasFocus || readTaskLinePrefix(line.text) === null) return;
    this.session = track(previous, update, line);
    this.schedule(line);
  }

  private schedule(line: Line): void {
    const { state } = this.view;
    if (
      this.session === undefined ||
      !state.selection.main.empty ||
      line.to !== state.selection.main.head
    )
      return;
    this.timer = this.view.dom.ownerDocument.defaultView?.setTimeout(() => {
      this.suggest();
    }, 210);
  }

  private leave(update: ViewUpdate, line: Line): void {
    if (update.docChanged && !update.transactions.every(isTyping)) return;
    if (line.to > this.view.state.doc.length) return;
    const current = this.view.state.doc.lineAt(line.from);
    if (current.from === line.from && current.text === line.text) this.normalize(current);
  }

  private normalize(line: Line): void {
    if (!this.options.task(this.view, line)) return;
    const next = normalizeNoteTaskLine(line.text);
    if (next !== line.text) change(this.view, line, next);
  }

  blur(): void {
    const previous = this.session;
    this.session = undefined;
    this.hide();
    if (previous !== undefined && canEdit(this.view, this.options)) this.normalize(previous.line);
  }

  hide(): void {
    this.clear();
    if (this.view.state.field(hint) !== null) this.view.dispatch({ effects: show.of(null) });
  }

  private recognize({ line, touched, dismissed }: Session): NoteTaskSuggestion | undefined {
    const view = this.view;
    if (
      !view.hasFocus ||
      view.compositionStarted ||
      !canEdit(view, this.options) ||
      competing(view) ||
      !this.options.task(view, line)
    )
      return undefined;
    const result = noteTaskSuggestion(line.text, this.options.services);
    if (result === undefined || phrase(line, result) === dismissed) return undefined;
    const fresh = result.ranges.every(({ from, to }) =>
      touched.some((span) => span.from < line.from + to && span.to > line.from + from),
    );
    return fresh ? result : undefined;
  }

  private read(session: Session): NoteTaskSuggestion | undefined {
    try {
      return this.recognize(session);
    } catch {
      if (!this.reported) console.error('[abyss-tasks] Markdown task recognition failed');
      this.reported = true;
      return undefined;
    }
  }

  private suggest(): void {
    const session = this.session;
    if (session === undefined) return;
    const result = this.read(session);
    if (result === undefined) return;
    const doc = this.view.dom.ownerDocument;
    const dom = doc.adoptNode(createFragment()).createDiv();
    dom.className = 'abyss-note-suggestion';
    dom.append(result.preview, ' ');
    const key = dom.createEl('kbd');
    key.textContent = uiText('noteAcceptKey');
    dom.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || this.visible?.dom !== dom) return;
      event.preventDefault();
      this.accept();
    });
    this.visible = { dom, result };
    this.view.dispatch({
      effects: show.of({
        pos: session.line.to,
        above: false,
        create: (view) => ({
          dom,
          getCoords: (pos) => {
            const caret = view.coordsAtPos(pos);
            const pane = view.scrollDOM.getBoundingClientRect();
            if (caret === null) return { top: -1, bottom: -1, left: -1, right: -1 };
            const left = Math.max(
              pane.left,
              Math.min(caret.left, pane.right - dom.getBoundingClientRect().width - 8),
            );
            return { left, right: left, top: caret.top, bottom: caret.bottom };
          },
        }),
      }),
    });
  }

  dismiss(): boolean {
    if (this.visible === undefined || this.session === undefined || competing(this.view))
      return false;
    this.session = { ...this.session, dismissed: phrase(this.session.line, this.visible.result) };
    this.hide();
    return true;
  }

  accept(): boolean {
    const visible = this.visible,
      session = this.session;
    if (visible === undefined || session === undefined) return false;
    const current = onScreen(visible.dom) ? this.read(session) : undefined;
    if (current?.line !== visible.result.line || current.preview !== visible.result.preview) {
      this.hide();
      return false;
    }
    change(this.view, session.line, current.line);
    return true;
  }
}

export function noteSuggestionExtension(options: Options): Extension {
  const plugin = ViewPlugin.define((view) => new Suggestions(view, options), {
    eventObservers: {
      blur() {
        this.blur();
      },
      keydown(event) {
        if (event.isComposing) this.hide();
      },
      compositionstart() {
        this.hide();
      },
    },
  });
  return [
    hint,
    plugin,
    EditorView.updateListener.of((update) => update.view.plugin(plugin)?.changed(update)),
    Prec.highest(
      keymap.of([
        { key: 'Tab', run: (view) => view.plugin(plugin)?.accept() ?? false },
        { key: 'Escape', run: (view) => view.plugin(plugin)?.dismiss() ?? false },
      ]),
    ),
  ];
}
