import { completionStatus } from '@codemirror/autocomplete';
import { isolateHistory } from '@codemirror/commands';
import {
  Prec,
  StateEffect,
  StateField,
  Transaction,
  type ChangeDesc,
  type Extension,
  type Line,
} from '@codemirror/state';
import {
  EditorView,
  keymap,
  repositionTooltips,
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
import { isRealmHTMLElement } from '../domRealm';
import {
  QUICK_CAPTURE_RECOGNITION_DELAY_MS,
  renderCaptureSuggestion,
} from '../taskCapture/CaptureMetadataRow';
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
    // Move the existing tooltip in the edit transaction. Recognition refreshes
    // its content shortly afterwards without unmounting it between keystrokes.
    if (value === null || (!tr.docChanged && tr.selection === undefined)) return value;
    return { ...value, pos: tr.newSelection.main.head };
  },
  provide: (field) => showTooltip.from(field),
});

interface Session {
  readonly line: Line;
  readonly changes?: ChangeDesc;
  readonly inspect?: boolean;
  readonly dismissed?: string | undefined;
}

function isTyping(tr: Transaction): boolean {
  return (
    tr.isUserEvent('input.type') ||
    tr.isUserEvent('input.paste') ||
    tr.isUserEvent('delete') ||
    tr.annotation(Transaction.userEvent) === 'input'
  );
}

function localEdit(changes: ChangeDesc, previous: Line, line: Line): boolean {
  const bounds = { local: true };
  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    if (fromA < previous.from || toA > previous.to || fromB < line.from || toB > line.to)
      bounds.local = false;
  });
  return bounds.local;
}

function editedRanges({
  changes,
  line,
  inspect,
}: Session): NoteTaskSuggestion['ranges'] | undefined {
  if (changes === undefined || inspect === true) return undefined;
  const touched: Array<{ from: number; to: number }> = [];
  changes.iterChangedRanges((_, __, from, to) => {
    if (from < to) touched.push({ from: from - line.from, to: to - line.from });
  });
  return touched;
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

  // Compose offsets only. A resumed draft can have several disjoint edits.
  const { changes } = update;
  if (!localEdit(changes, previous, line)) return undefined;
  const prior = old?.changes;
  return { ...old, line, changes: prior?.composeDesc(changes) ?? changes.desc };
}

function phrase(line: Line, result: NoteTaskSuggestion): string {
  return line.text.slice(result.from, result.to);
}

function taskRow(target: EventTarget | null): Element | null {
  if (
    !isRealmHTMLElement(target) ||
    target.closest('a,button,input,.abyss-note-checkbox,.cm-tooltip') !== null
  )
    return null;
  return target.closest('.cm-line');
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

function renderHint(dom: HTMLElement, result: NoteTaskSuggestion, hover: boolean): void {
  dom.empty();
  renderCaptureSuggestion(dom, result);
  if (!hover) dom.createEl('kbd', { text: uiText('noteAcceptKey') });
}

function matches(a: NoteTaskSuggestion, b: NoteTaskSuggestion): boolean {
  return (
    a.preview === b.preview &&
    a.referenceDate === b.referenceDate &&
    a.previous.due === b.previous.due &&
    a.previous.time === b.previous.time
  );
}
const sessions = new WeakMap<EditorView, Suggestions>();

/** Normalize the dirty line before a gesture captures the document revision. */
export function finishNoteInput(view: EditorView): void {
  sessions.get(view)?.blur();
}

class Suggestions {
  private session: Session | undefined;
  private timer: number | undefined;
  private visible: { result: NoteTaskSuggestion; dom: HTMLElement; hover?: Session } | undefined;
  private hoverTimer: number | undefined;
  private hovering: Element | null = null;
  private reported = false;
  constructor(
    private readonly view: EditorView,
    private readonly options: Options,
  ) {
    sessions.set(view, this);
  }

  destroy(): void {
    sessions.delete(this.view);
    this.cancel();
    this.visible = undefined;
    this.session = undefined;
  }

  private get ownerWindow(): Window | null {
    return this.view.dom.ownerDocument.defaultView;
  }

  private cancelHover(): void {
    this.ownerWindow?.clearTimeout(this.hoverTimer);
    this.hoverTimer = undefined;
  }
  private cancel(): void {
    this.cancelHover();
    this.hovering = null;
    this.ownerWindow?.clearTimeout(this.timer);
    this.timer = undefined;
  }
  changed(update: ViewUpdate): void {
    if (!update.docChanged && !update.selectionSet) return;
    this.cancel();
    const previous = this.session;
    this.session = undefined;
    if (!canEdit(this.view, this.options)) {
      this.hide();
      return;
    }
    const { state } = update;
    const line = state.doc.lineAt(state.selection.main.head);
    if (previous !== undefined && line.from !== previous.line.from) {
      this.hide();
      if (previous.changes !== undefined) this.leave(update, previous.line);
      return;
    }
    if (this.visible?.hover !== undefined) this.hide();
    if (readTaskLinePrefix(line.text) === null) {
      this.hide();
      return;
    }
    this.session = track(previous, update, line);
    this.schedule();
  }

  schedule(): void {
    const session = this.session;
    const { selection } = this.view.state;
    if (
      session === undefined ||
      !selection.main.empty ||
      selection.ranges.length !== 1 ||
      selection.main.head <
        session.line.from + (readTaskLinePrefix(session.line.text)?.prefixEnd ?? 0)
    ) {
      this.hide();
      return;
    }
    const win = this.ownerWindow;
    win?.clearTimeout(this.timer);
    this.timer = win?.setTimeout(() => {
      this.timer = undefined;
      if (this.session === session)
        this.suggest(session, this.view.state.selection.main.head, false);
    }, QUICK_CAPTURE_RECOGNITION_DELAY_MS);
  }
  private canHover(): boolean {
    return (
      this.timer === undefined && (this.visible === undefined || this.visible.hover !== undefined)
    );
  }

  click(event: MouseEvent): void {
    const row = taskRow(event.target);
    if (event.button !== 0 || row === null || this.session?.dismissed !== undefined) return;
    const { state } = this.view;
    const line = state.doc.lineAt(state.selection.main.head);
    if (readTaskLinePrefix(line.text) === null || this.view.posAtDOM(row) !== line.from) return;
    this.cancel();
    this.session = { ...this.session, line, inspect: true };
    this.schedule();
  }

  hover(event: MouseEvent): void {
    if (event.buttons !== 0 || !this.canHover()) return;
    const row = taskRow(event.target);
    if (this.hovering === row && this.hoverTimer === undefined) return;
    if (this.visible?.hover !== undefined) this.hide();
    this.cancelHover();
    this.hovering = row;
    if (row === null) return;
    const { clientX: x, clientY: y } = event;
    this.hoverTimer = this.ownerWindow?.setTimeout(() => {
      this.hoverTimer = undefined;
      if (!canEdit(this.view, this.options)) return;
      const pos = this.view.posAtCoords({ x, y });
      if (pos === null || !this.view.state.selection.main.empty) return;
      const line = this.view.state.doc.lineAt(pos);
      if (readTaskLinePrefix(line.text) === null) return;
      if (this.session?.line.from === line.from && this.session.dismissed !== undefined) return;
      this.suggest({ line }, pos, true);
    }, 320);
  }
  leaveHover(): void {
    this.cancelHover();
    this.hovering = null;
    if (this.visible?.hover !== undefined)
      this.hoverTimer = this.ownerWindow?.setTimeout(() => {
        this.hide();
      }, 170);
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
    this.hide();
    if (previous?.changes !== undefined && canEdit(this.view, this.options))
      this.normalize(previous.line);
  }

  hide(): void {
    this.cancel();
    this.visible = undefined;
    if (this.view.state.field(hint) !== null) this.view.dispatch({ effects: show.of(null) });
  }

  private recognize(session: Session, hover: boolean): NoteTaskSuggestion | undefined {
    const { line, dismissed } = session;
    const view = this.view;
    if (
      (!hover && !view.hasFocus) ||
      view.compositionStarted ||
      !canEdit(view, this.options) ||
      competing(view) ||
      !this.options.task(view, line)
    )
      return undefined;
    const result = noteTaskSuggestion(line.text, this.options.services, editedRanges(session));
    return result !== undefined && phrase(line, result) !== dismissed ? result : undefined;
  }

  private read(session: Session, hover: boolean): NoteTaskSuggestion | undefined {
    try {
      return this.recognize(session, hover);
    } catch {
      if (!this.reported) console.error('[abyss-tasks] Markdown task recognition failed');
      this.reported = true;
      return undefined;
    }
  }

  private suggest(session: Session, pos: number, hover: boolean): void {
    const result = this.read(session, hover);
    if (result === undefined) {
      this.clearIncomplete();
      return;
    }
    const current = this.visible;
    if (current !== undefined && !hover && current.hover === undefined) {
      if (!matches(current.result, result)) {
        renderHint(current.dom, result, false);
        repositionTooltips(this.view);
      }
      current.result = result;
      return;
    }
    const doc = this.view.dom.ownerDocument;
    const dom = doc.adoptNode(createFragment()).createDiv();
    dom.className = 'abyss-note-suggestion abyss-capture-metadata';
    renderHint(dom, result, hover);
    dom.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || this.visible?.dom !== dom) return;
      event.preventDefault();
      event.stopPropagation();
      this.accept(true);
    });
    if (hover) {
      dom.onmouseenter = () => {
        this.cancelHover();
      };
      dom.onmouseleave = () => {
        this.leaveHover();
      };
    }
    this.visible = { dom, result, ...(hover ? { hover: session } : {}) };
    this.view.dispatch({
      effects: show.of({
        pos,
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

  private clearIncomplete(): void {
    // Keep the last reading across intermediate tokens such as “в 18:”.
    // Tab always re-reads the current line, even during this grace period.
    if (this.visible === undefined) return;
    if (competing(this.view) || !this.view.hasFocus || this.view.compositionStarted) {
      this.hide();
      return;
    }
    this.timer = this.ownerWindow?.setTimeout(() => {
      this.hide();
    }, 180);
  }

  dismiss(): boolean {
    if (this.visible?.hover !== undefined) {
      const row = this.hovering;
      this.hide();
      this.hovering = row;
      return true;
    }
    if (this.visible === undefined || this.session === undefined || competing(this.view))
      return false;
    this.session = { ...this.session, dismissed: phrase(this.session.line, this.visible.result) };
    this.hide();
    return true;
  }

  accept(pointer = false): boolean {
    const visible = this.visible;
    if (visible === undefined) return false;
    const session = visible.hover ?? this.session;
    const hover = visible.hover !== undefined;
    if (session === undefined || (hover && !pointer)) return false;
    const current = onScreen(visible.dom) ? this.read(session, hover) : undefined;
    if (current === undefined || !matches(current, visible.result)) {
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
      click(event) {
        this.click(event);
      },
      mousemove(event) {
        this.hover(event);
      },
      mouseleave() {
        this.leaveHover();
      },
      focus() {
        this.schedule();
      },
      compositionend() {
        this.schedule();
      },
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
