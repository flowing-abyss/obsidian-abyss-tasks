import { history, redo, undo } from '@codemirror/commands';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localDate } from '../../src/tasks';
import { finishNoteInput, noteSuggestionExtension } from '../../src/ui/noteTasks/suggestions';
import { expectDefined, useRealMoment } from '../helpers';
import { recognizer, reference } from '../support/taskInputHarness';

useRealMoment();

const title = '- [ ] Call';
const dated = `${title} 📅 2026-10-14`;
let view: EditorView;
let enabled = true;
let now = reference;
function open(doc = title): void {
  view = new EditorView({
    parent: document.body,
    doc,
    selection: { anchor: doc.length },
    extensions: [
      history(),
      EditorState.allowMultipleSelections.of(true),
      noteSuggestionExtension({
        enabled: () => enabled,
        task: (_, line) => line.text.startsWith('- [ ]'),
        services: { recognizer, readReference: () => now },
      }),
    ],
  });
  view.focus();
}

function type(text: string): void {
  view.dispatch({ ...view.state.replaceSelection(text), userEvent: 'input.type' });
}
function move(anchor: number, head = anchor): void {
  view.dispatch({ selection: { anchor, head } });
}
function press(key = 'Tab', options: KeyboardEventInit = {}): boolean {
  return !view.contentDOM.dispatchEvent(
    new KeyboardEvent('keydown', { key, ...options, cancelable: true, bubbles: true }),
  );
}
function hint(): HTMLElement | null {
  return view.dom.querySelector('.abyss-note-suggestion');
}
function pause(): void {
  vi.advanceTimersByTime(350);
  // jsdom does not lay out CM's floating tooltips.
  const tooltip = hint();
  if (tooltip !== null)
    vi.spyOn(tooltip, 'getBoundingClientRect').mockReturnValue(new DOMRect(30, 40, 120, 30));
}
beforeEach(() => {
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(0);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  enabled = true;
  now = reference;
});
afterEach(() => {
  view.destroy();
  vi.useRealTimers();
});

describe('Markdown task input', () => {
  it('only takes Tab after a hint appears and restores the entire input and caret on Undo', () => {
    open();
    type(' tomorrow');
    expect(press()).toBe(false);
    pause();
    expect(hint()?.textContent).toContain('2026-10-14');
    expect(hint()?.querySelector('kbd')?.textContent).toBe('Tab');
    expect(press('Tab', { shiftKey: true })).toBe(false);
    expect(press()).toBe(true);
    expect(view.state.doc.toString()).toBe(dated);
    expect(press()).toBe(false);
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(`${title} tomorrow`);
    expect(view.state.selection.main.head).toBe(19);
    pause();
    expect(hint()).toBeNull();
    expect(redo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(dated);
  });
  it('ignores a tooltip that CM has moved offscreen', () => {
    open();
    type(' tomorrow');
    pause();
    const tooltip = expectDefined(hint() ?? undefined);
    vi.spyOn(tooltip, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, -10000, 120, 30));
    expect(press()).toBe(false);
    expect(view.state.doc.toString()).toContain('tomorrow');
  });
  it('ignores composing key events and nonempty selections', () => {
    open();
    type(' tomorrow');
    pause();
    expect(press('Tab', { isComposing: true })).toBe(false);
    move(1, view.state.doc.length);
    pause();
    expect(hint()).toBeNull();
  });
  it('forgets all touched ranges on undo and redo', () => {
    open();
    type(' tomorrow');
    pause();
    expect(hint()).not.toBeNull();
    expect(undo(view)).toBe(true);
    expect(redo(view)).toBe(true);
    pause();
    expect(hint()).toBeNull();
    type(' at 10:00');
    pause();
    expect(hint()).toBeNull();
  });
  it('leaves normal paragraphs alone', () => {
    open('Call 📅 2026-10-14');
    type(' tomorrow');
    pause();
    expect(hint()).toBeNull();
    view.contentDOM.blur();
    expect(view.state.doc.toString()).toBe('Call 📅 2026-10-14 tomorrow');
  });
  it('allows touch acceptance', () => {
    open();
    type(' tomorrow');
    pause();
    expectDefined(hint() ?? undefined).dispatchEvent(
      new MouseEvent('pointerdown', { cancelable: true }),
    );
    expect(view.state.doc.toString()).toBe(dated);
  });
  it('does not reinterpret an old relative date after editing the name or adding a new time', () => {
    open(`${title} tomorrow`);
    move(7);
    type('a');
    move(view.state.doc.length);
    pause();
    expect(hint()).toBeNull();
    type(' at 10:00');
    pause();
    expect(hint()).toBeNull();
    move(12, 20);
    type('today');
    move(view.state.doc.length);
    pause();
    expect(hint()?.textContent).toContain('2026-10-13');
  });
  it('keeps Escape dismissed until the phrase changes', () => {
    open();
    type(' tomorrow');
    pause();
    expect(press('Escape')).toBe(true);
    expect(press()).toBe(false);
    type(' ');
    pause();
    expect(hint()).toBeNull();
    type('at 10:00');
    pause();
    expect(hint()?.textContent).toContain('10:00');
  });
  it('yields to other completions and rejects stale dates, disabled settings and IME', () => {
    open();
    type(' tomorrow');
    pause();
    const competing = document.body.createDiv('suggestion-container');
    expect(press()).toBe(false);
    competing.remove();
    type(' ');
    pause();
    now = {
      ...reference,
      localDate: localDate('2026-10-14'),
      epochMs: reference.epochMs + 86400000,
    };
    expect(press()).toBe(false);
    type(' ');
    pause();
    enabled = false;
    expect(press()).toBe(false);
    enabled = true;
    type(' ');
    pause();
    view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart'));
    expect(press()).toBe(false);
    expect(view.state.doc.toString()).toContain('tomorrow');
  });
  it('forgets input on leaving a task, selecting multiple cursors or pasting several lines', () => {
    open(`Other\n${title}`);
    type(' tomorrow');
    move(0);
    move(view.state.doc.length);
    pause();
    expect(hint()).toBeNull();
    type(`\n${title} tomorrow`);
    pause();
    expect(hint()).toBeNull();
    type(' at 10:00');
    view.dispatch({
      selection: EditorSelection.create([
        EditorSelection.cursor(1),
        EditorSelection.cursor(view.state.doc.length),
      ]),
    });
    pause();
    expect(hint()).toBeNull();
  });
  it.each(['leave', 'blur', 'close', 'enter'])(
    'moves explicit fields on %s and never converts natural language implicitly',
    (action) => {
      open(`${dated} stale\n${dated}`);
      type(' more tomorrow');
      if (action === 'leave') move(0);
      if (action === 'blur') view.contentDOM.blur();
      if (action === 'close') view.destroy();
      if (action === 'enter') type('\n');
      expect(view.state.doc.toString()).toBe(
        `${dated} stale\n${title} more tomorrow 📅 2026-10-14${action === 'enter' ? '\n' : ''}`,
      );
    },
  );
  it('does not normalize multiline paste, programmatic changes, or untouched lines', () => {
    open(`${dated} unchanged`);
    type(`\n${dated} pasted`);
    move(0);
    view.dispatch({ changes: { from: 0, insert: `${dated} synced\n` } });
    view.contentDOM.blur();
    expect(view.state.doc.toString()).toBe(`${dated} synced\n${dated} unchanged\n${dated} pasted`);
  });
});

it('finishes pending task text before the checkbox menu takes its snapshot', () => {
  open(dated);
  type(' after');
  finishNoteInput(view);
  const captured = view.state.doc;
  expect(captured.toString()).toBe('- [ ] Call after 📅 2026-10-14');
  view.contentDOM.blur();
  expect(view.state.doc).toBe(captured);
});
