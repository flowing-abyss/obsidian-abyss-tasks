import { completionStatus } from '@codemirror/autocomplete';
import { isolateHistory } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import {
  Prec,
  StateEffect,
  StateField,
  type ChangeDesc,
  type Extension,
  type Line,
  type Transaction,
} from '@codemirror/state';
import {
  EditorView,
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
import { isImeOwnedEvent } from '../ime';
import { isPresentedNativeSurface } from '../nativeInteractionBlocker';
import {
  QUICK_CAPTURE_RECOGNITION_DELAY_MS,
  renderCaptureSuggestion,
} from '../taskCapture/CaptureMetadataRow';
import { editableNote, editorChange } from './target';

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

// A preview always describes the current line. Only direct edits allow
// normalization on leave. Clicking a task is sufficient to preview it.
interface Session {
  readonly line: Line;
  readonly dirty?: boolean;
  readonly dismissed?: string | undefined;
}

function isTyping(tr: Transaction): boolean {
  return tr.isUserEvent('input') || tr.isUserEvent('delete');
}

function localEdit(changes: ChangeDesc, previous: Line, line: Line): boolean {
  const bounds = { local: true };
  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    if (fromA < previous.from || toA > previous.to || fromB < line.from || toB > line.to)
      bounds.local = false;
  });
  return bounds.local;
}

function track(old: Session | undefined, update: ViewUpdate, line: Line): Session | undefined {
  const { startState, state, transactions } = update;
  if (state.selection.ranges.length !== 1 || startState.selection.ranges.length !== 1)
    return undefined;
  if (!update.docChanged) return old;
  if (
    transactions.some(
      (tr) => tr.isUserEvent('undo') || tr.isUserEvent('redo') || tr.isUserEvent('input.abyss'),
    )
  )
    return undefined;
  const previous = startState.doc.lineAt(startState.selection.main.head);
  if (!localEdit(update.changes, previous, line)) return undefined;
  return {
    line,
    dirty: old?.dirty === true || transactions.some(isTyping),
    dismissed: old?.dismissed,
  };
}

function phrase(line: Line, result: NoteTaskSuggestion): string {
  return result.ranges.map(({ from, to }) => line.text.slice(from, to)).join(' ');
}

function taskRow(target: EventTarget | null): Element | null {
  if (
    !isRealmHTMLElement(target) ||
    target.closest('a,button,input,.abyss-note-checkbox,.cm-tooltip') !== null
  )
    return null;
  return target.closest('.cm-line');
}

function nativePopup(view: EditorView): HTMLElement | undefined {
  for (const el of view.dom.ownerDocument.querySelectorAll<HTMLElement>('.suggestion-container')) {
    const owner = el.closest('.cm-editor');
    if ((owner === null || owner === view.dom) && isPresentedNativeSurface(el)) return el;
  }
  return undefined;
}

function current(view: EditorView, line: Line): boolean {
  if (line.to > view.state.doc.length) return false;
  const live = view.state.doc.lineAt(line.from);
  return live.from === line.from && live.text === line.text;
}

function canEdit(view: EditorView, options: Options): boolean {
  return editableNote(view.state) && options.enabled(view);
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
  private session_abyssPrivate: Session | undefined;
  private timer_abyssPrivate: number | undefined;
  private visible_abyssPrivate:
    { result: NoteTaskSuggestion; dom: HTMLElement; hover?: Session } | undefined;
  private hoverTimer_abyssPrivate: number | undefined;
  private hovering_abyssPrivate: Element | null = null;
  private reported_abyssPrivate = false;
  private observer_abyssPrivate: MutationObserver | undefined;
  private awaitingSyntax_abyssPrivate = false;
  constructor(
    private readonly view_abyssPrivate: EditorView,
    private readonly options_abyssPrivate: Options,
  ) {
    sessions.set(view_abyssPrivate, this);
  }

  destroy(): void {
    sessions.delete(this.view_abyssPrivate);
    this.cancel_abyssPrivate();
    this.visible_abyssPrivate = undefined;
    this.session_abyssPrivate = undefined;
  }

  private get ownerWindow_abyssPrivate(): Window | null {
    return this.view_abyssPrivate.dom.ownerDocument.defaultView;
  }

  private cancelHover_abyssPrivate(): void {
    this.ownerWindow_abyssPrivate?.clearTimeout(this.hoverTimer_abyssPrivate);
    this.hoverTimer_abyssPrivate = undefined;
  }
  private cancel_abyssPrivate(): void {
    this.observer_abyssPrivate?.disconnect();
    this.observer_abyssPrivate = undefined;
    this.awaitingSyntax_abyssPrivate = false;
    this.cancelHover_abyssPrivate();
    this.hovering_abyssPrivate = null;
    this.ownerWindow_abyssPrivate?.clearTimeout(this.timer_abyssPrivate);
    this.timer_abyssPrivate = undefined;
  }
  private availabilityChanged_abyssPrivate({ startState, state }: ViewUpdate): boolean {
    return (
      (completionStatus(startState) === 'active') !== (completionStatus(state) === 'active') ||
      (this.awaitingSyntax_abyssPrivate && syntaxTree(startState) !== syntaxTree(state))
    );
  }

  changed(update: ViewUpdate): void {
    const { state } = update;
    // A listener before us can already have committed a newer transaction.
    if (state !== this.view_abyssPrivate.state) return;
    if (!update.docChanged && !update.selectionSet) {
      if (this.session_abyssPrivate !== undefined && this.availabilityChanged_abyssPrivate(update))
        this.schedule();
      return;
    }
    this.updateLine_abyssPrivate(update);
  }

  private updateLine_abyssPrivate(update: ViewUpdate): void {
    const { state } = update;
    this.cancel_abyssPrivate();
    const previous = this.session_abyssPrivate;
    const line = state.doc.lineAt(state.selection.main.head);
    this.session_abyssPrivate = undefined;
    if (previous !== undefined && line.from !== previous.line.from) {
      this.hide();
      if (previous.dirty === true) this.leave_abyssPrivate(update, previous.line);
      return;
    }
    if (this.visible_abyssPrivate?.hover !== undefined) this.hide();
    if (readTaskLinePrefix(line.text) !== null)
      this.session_abyssPrivate = track(previous, update, line);
    this.schedule();
  }

  schedule(): void {
    const session = this.session_abyssPrivate;
    const { selection } = this.view_abyssPrivate.state;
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
    const win = this.ownerWindow_abyssPrivate;
    win?.clearTimeout(this.timer_abyssPrivate);
    this.timer_abyssPrivate = win?.setTimeout(() => {
      this.timer_abyssPrivate = undefined;
      if (this.session_abyssPrivate === session)
        this.suggest_abyssPrivate(session, this.view_abyssPrivate.state.selection.main.head, false);
    }, QUICK_CAPTURE_RECOGNITION_DELAY_MS);
  }
  private canHover_abyssPrivate(): boolean {
    return (
      this.timer_abyssPrivate === undefined &&
      (this.visible_abyssPrivate === undefined || this.visible_abyssPrivate.hover !== undefined)
    );
  }

  click(event: MouseEvent): void {
    const row = taskRow(event.target);
    if (event.button !== 0 || row === null || this.session_abyssPrivate?.dismissed !== undefined)
      return;
    const { state } = this.view_abyssPrivate;
    const line = state.doc.lineAt(state.selection.main.head);
    if (
      readTaskLinePrefix(line.text) === null ||
      this.view_abyssPrivate.posAtDOM(row) !== line.from
    )
      return;
    this.cancel_abyssPrivate();
    this.session_abyssPrivate = { ...this.session_abyssPrivate, line };
    this.schedule();
  }

  hover(event: MouseEvent): void {
    if (event.buttons !== 0 || !this.canHover_abyssPrivate()) return;
    const row = taskRow(event.target);
    if (this.hovering_abyssPrivate === row && this.hoverTimer_abyssPrivate === undefined) return;
    if (this.visible_abyssPrivate?.hover !== undefined) this.hide();
    this.cancelHover_abyssPrivate();
    this.hovering_abyssPrivate = row;
    if (row === null) return;
    const { clientX: x, clientY: y } = event;
    this.hoverTimer_abyssPrivate = this.ownerWindow_abyssPrivate?.setTimeout(() => {
      this.hoverTimer_abyssPrivate = undefined;
      if (!canEdit(this.view_abyssPrivate, this.options_abyssPrivate)) return;
      const pos = this.view_abyssPrivate.posAtCoords({ x, y });
      if (pos === null || !this.view_abyssPrivate.state.selection.main.empty) return;
      const line = this.view_abyssPrivate.state.doc.lineAt(pos);
      if (readTaskLinePrefix(line.text) === null) return;
      if (
        this.session_abyssPrivate?.line.from === line.from &&
        this.session_abyssPrivate.dismissed !== undefined
      )
        return;
      this.suggest_abyssPrivate({ line }, pos, true);
    }, 320);
  }
  leaveHover(): void {
    this.cancelHover_abyssPrivate();
    this.hovering_abyssPrivate = null;
    if (this.visible_abyssPrivate?.hover !== undefined)
      this.hoverTimer_abyssPrivate = this.ownerWindow_abyssPrivate?.setTimeout(() => {
        this.hide();
      }, 170);
  }

  private leave_abyssPrivate(update: ViewUpdate, line: Line): void {
    if (update.docChanged && !update.transactions.every(isTyping)) return;
    this.normalize_abyssPrivate(line);
  }

  private normalize_abyssPrivate(line: Line): void {
    if (
      !current(this.view_abyssPrivate, line) ||
      !canEdit(this.view_abyssPrivate, this.options_abyssPrivate) ||
      !this.options_abyssPrivate.task(this.view_abyssPrivate, line)
    )
      return;
    const next = normalizeNoteTaskLine(line.text);
    if (next !== line.text) change(this.view_abyssPrivate, line, next);
  }

  blur(): void {
    const previous = this.session_abyssPrivate;
    this.hide();
    if (previous?.dirty === true) this.normalize_abyssPrivate(previous.line);
  }

  hide(): void {
    this.cancel_abyssPrivate();
    this.visible_abyssPrivate = undefined;
    if (this.view_abyssPrivate.state.field(hint) !== null)
      this.view_abyssPrivate.dispatch({ effects: show.of(null) });
  }

  private blocked_abyssPrivate(): boolean {
    return (
      completionStatus(this.view_abyssPrivate.state) === 'active' ||
      nativePopup(this.view_abyssPrivate) !== undefined
    );
  }

  private recognize_abyssPrivate(session: Session, hover: boolean): NoteTaskSuggestion | undefined {
    const { line, dismissed } = session;
    const view = this.view_abyssPrivate;
    if (
      (!hover && !view.hasFocus) ||
      view.compositionStarted ||
      !current(view, line) ||
      !canEdit(view, this.options_abyssPrivate) ||
      this.blocked_abyssPrivate()
    )
      return undefined;
    this.awaitingSyntax_abyssPrivate = !this.options_abyssPrivate.task(view, line);
    if (this.awaitingSyntax_abyssPrivate) return undefined;
    const result = noteTaskSuggestion(line.text, this.options_abyssPrivate.services);
    return result !== undefined && phrase(line, result) !== dismissed ? result : undefined;
  }

  private read_abyssPrivate(session: Session, hover: boolean): NoteTaskSuggestion | undefined {
    try {
      return this.recognize_abyssPrivate(session, hover);
    } catch {
      if (!this.reported_abyssPrivate)
        console.error('[abyss-tasks] Markdown task recognition failed');
      this.reported_abyssPrivate = true;
      return undefined;
    }
  }

  private suggest_abyssPrivate(session: Session, pos: number, hover: boolean): void {
    const result = this.read_abyssPrivate(session, hover);
    if (result === undefined) {
      this.clearIncomplete_abyssPrivate();
      return;
    }
    const current = this.visible_abyssPrivate;
    if (current !== undefined && !hover && current.hover === undefined) {
      if (!matches(current.result, result)) {
        renderHint(current.dom, result, false);
        repositionTooltips(this.view_abyssPrivate);
      }
      current.result = result;
      return;
    }
    const doc = this.view_abyssPrivate.dom.ownerDocument;
    const dom = doc.adoptNode(createFragment()).createDiv();
    dom.className = 'abyss-note-suggestion abyss-capture-metadata';
    renderHint(dom, result, hover);
    dom.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || this.visible_abyssPrivate?.dom !== dom) return;
      event.preventDefault();
      event.stopPropagation();
      this.accept(true);
    });
    if (hover) {
      dom.onmouseenter = () => {
        this.cancelHover_abyssPrivate();
      };
      dom.onmouseleave = () => {
        this.leaveHover();
      };
    }
    this.visible_abyssPrivate = { dom, result, ...(hover ? { hover: session } : {}) };
    this.view_abyssPrivate.dispatch({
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

  private clearIncomplete_abyssPrivate(): void {
    if (
      !this.view_abyssPrivate.hasFocus ||
      this.view_abyssPrivate.compositionStarted ||
      completionStatus(this.view_abyssPrivate.state) === 'active'
    ) {
      this.hide();
      return;
    }
    const popup = nativePopup(this.view_abyssPrivate);
    if (popup !== undefined) {
      this.hide();
      const win = popup.ownerDocument.defaultView;
      if (this.session_abyssPrivate === undefined || popup.parentNode === null || win === null)
        return;
      // Obsidian may close its own suggestion without a CodeMirror update.
      this.observer_abyssPrivate = new win.MutationObserver(() => {
        if (popup.isConnected && isPresentedNativeSurface(popup)) return;
        this.observer_abyssPrivate?.disconnect();
        this.schedule();
      });
      this.observer_abyssPrivate.observe(popup.parentNode, { childList: true });
      this.observer_abyssPrivate.observe(popup, { attributes: true });
      return;
    }
    if (this.visible_abyssPrivate !== undefined)
      this.timer_abyssPrivate = this.ownerWindow_abyssPrivate?.setTimeout(() => {
        this.hide();
      }, 180);
  }

  dismiss(): boolean {
    if (
      this.visible_abyssPrivate === undefined ||
      !isPresentedNativeSurface(this.visible_abyssPrivate.dom) ||
      this.blocked_abyssPrivate()
    )
      return false;
    if (this.visible_abyssPrivate.hover !== undefined) {
      const row = this.hovering_abyssPrivate;
      this.hide();
      this.hovering_abyssPrivate = row;
      return true;
    }
    if (this.session_abyssPrivate === undefined) return false;
    this.session_abyssPrivate = {
      ...this.session_abyssPrivate,
      dismissed: phrase(this.session_abyssPrivate.line, this.visible_abyssPrivate.result),
    };
    this.hide();
    return true;
  }

  accept(pointer = false): boolean {
    const visible = this.visible_abyssPrivate;
    if (visible === undefined) return false;
    const session = visible.hover ?? this.session_abyssPrivate;
    const hover = visible.hover !== undefined;
    if (session === undefined || (hover && !pointer)) return false;
    const current = isPresentedNativeSurface(visible.dom)
      ? this.read_abyssPrivate(session, hover)
      : undefined;
    if (current === undefined || !matches(current, visible.result)) {
      this.hide();
      return false;
    }
    change(this.view_abyssPrivate, session.line, current.line);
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
    // Earlier list keymaps can consume Tab even when there is nothing to indent.
    // Let CodeMirror run its normal bindings unless we acted on a visible hint.
    Prec.highest(
      EditorView.domEventHandlers({
        keydown(event, view) {
          if (event.key !== 'Tab' && event.key !== 'Escape') return false;
          if (
            event.shiftKey ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            isImeOwnedEvent(event)
          )
            return false;
          const suggestions = view.plugin(plugin);
          if (suggestions === null) return false;
          return event.key === 'Tab' ? suggestions.accept() : suggestions.dismiss();
        },
      }),
    ),
  ];
}
