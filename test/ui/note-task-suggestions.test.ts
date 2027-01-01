import {
  autocompletion,
  closeCompletion,
  completionStatus,
  startCompletion,
} from '@codemirror/autocomplete';
import { history, redo, undo } from '@codemirror/commands';
import { EditorSelection, EditorState, Prec, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localDate } from '../../src/tasks';
import { RecurrenceTextInputParser } from '../../src/tasks/infrastructure/input/RecurrenceTextInputParser';
import { finishNoteInput, noteSuggestionExtension } from '../../src/ui/noteTasks/suggestions';
import { formatDateForCapture } from '../../src/ui/taskCapture/captureDates';
import { expectDefined, useRealMoment } from '../helpers';
import { recognizer, reference } from '../support/taskInputHarness';

useRealMoment();

const title = '- [ ] Call';
const dated = `${title} 📅 2026-10-14`;
let view: EditorView;
let enabled = true;
let now = reference;
function open(doc = title, extra: Extension = []): void {
  view = new EditorView({
    parent: document.body,
    doc,
    selection: { anchor: doc.length },
    extensions: [
      history(),
      extra,
      EditorState.allowMultipleSelections.of(true),
      noteSuggestionExtension({
        enabled: () => enabled,
        task: (_, line) => line.text.startsWith('- [ ]'),
        services: {
          recognizer,
          recurrence: new RecurrenceTextInputParser(),
          readReference: () => now,
        },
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
function press(key: 'Tab' | 'Escape' = 'Tab', options: KeyboardEventInit = {}): boolean {
  const event = new KeyboardEvent('keydown', {
    key,
    code: key,
    ...options,
    cancelable: true,
    bubbles: true,
  });
  // CodeMirror uses these codes for temporary Tab focus mode after Escape.
  if (!('keyCode' in options))
    Object.defineProperty(event, 'keyCode', { value: key === 'Tab' ? 9 : 27 });
  return !view.contentDOM.dispatchEvent(event);
}
function hint(): HTMLElement | null {
  return view.dom.querySelector('.abyss-note-suggestion');
}
function pause(): void {
  vi.advanceTimersByTime(350);
  // jsdom does not lay out CM's floating tooltips.
  const tooltip = hint();
  if (tooltip !== null) mockVisible(tooltip);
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

function nativePopup(): HTMLElement {
  const element = document.body.createDiv('suggestion-container');
  mockVisible(element);
  return element;
}

function mockVisible(element: HTMLElement): void {
  const box = new DOMRect(30, 40, 120, 30);
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(box);
  vi.spyOn(element, 'getClientRects').mockReturnValue(Object.assign([box], { item: () => box }));
}

describe('Markdown task input', () => {
  it('accepts a visible proposal before an earlier highest-priority list binding on the first item', () => {
    const listTab = vi.fn(() => true);
    open('- [ ] ', Prec.highest(keymap.of([{ key: 'Tab', run: listTab }])));
    type('завтра боулинг');
    pause();
    expect(hint()?.querySelector('kbd')?.textContent).toBe('Tab');
    expect(press()).toBe(true);
    expect(view.state.doc.toString()).toBe('- [ ] боулинг 📅 2026-10-14');
    expect(hint()).toBeNull();
    expect(listTab).not.toHaveBeenCalled();
    expect(press()).toBe(true);
    expect(listTab).toHaveBeenCalledTimes(1);
  });
  it('hands Tab directly to the list binding after Escape, including an immediate keypress', () => {
    const listTab = vi.fn((editor: EditorView) => {
      editor.dispatch({ changes: { from: editor.state.doc.line(2).from, insert: '\t' } });
      return true;
    });
    open('- [ ] Parent\n- [ ] ', Prec.highest(keymap.of([{ key: 'Tab', run: listTab }])));
    type('завтра боулинг');
    pause();
    expect(press('Escape')).toBe(true);
    expect(hint()).toBeNull();
    expect(press()).toBe(true);
    expect(listTab).toHaveBeenCalledTimes(1);
    expect(view.state.doc.toString()).toBe('- [ ] Parent\n\t- [ ] завтра боулинг');
    pause();
    expect(hint()).toBeNull();
  });
  it('keeps modified keys and IME key events out of the suggestion handler', () => {
    open();
    type(' tomorrow');
    pause();
    for (const modifier of [
      { shiftKey: true },
      { ctrlKey: true },
      { altKey: true },
      { metaKey: true },
      { keyCode: 229 },
    ]) {
      expect(press('Tab', modifier)).toBe(false);
      expect(press('Escape', modifier)).toBe(false);
    }
    expect(hint()).not.toBeNull();
    expect(view.state.doc.toString()).toBe(`${title} tomorrow`);
  });
  it.each(['завтра боулинг', 'завтра в боулинг'])(
    'reads the complete task on paste: %s',
    (body) => {
      open('Other\n');
      view.dispatch({ ...view.state.replaceSelection(`- [ ] ${body}`), userEvent: 'input.paste' });
      pause();
      expect(hint()?.querySelector('.abyss-task-date.is-tomorrow')).toBeTruthy();
      expect(press()).toBe(true);
      expect(view.state.doc.line(2).text).toBe(`- [ ] ${body.slice(7)} 📅 2026-10-14`);
    },
  );
  it('handles a partially typed task after a host replacement, without tracking insert spans', () => {
    open('- [ ] завтра бо');
    view.dispatch({ ...view.state.replaceSelection('улинг') });
    pause();
    expect(hint()?.querySelector('kbd')).toBeTruthy();
    expect(press()).toBe(true);
    expect(view.state.doc.toString()).toBe('- [ ] боулинг 📅 2026-10-14');
  });
  it('handles input completion and IME even when input is split into transactions', () => {
    open('- [ ] завтра в');
    view.dispatch({ ...view.state.replaceSelection(' боу'), userEvent: 'input.complete' });
    pause();
    expect(hint()).toBeTruthy();
    view.dispatch({ ...view.state.replaceSelection('линг'), userEvent: 'input.type.compose' });
    pause();
    expect(press()).toBe(true);
    expect(view.state.doc.toString()).toBe('- [ ] в боулинг 📅 2026-10-14');
  });
  it('does not drop the only update while an empty CodeMirror source is pending', async () => {
    open('- [ ] ', autocompletion({ override: [() => null] }));
    type('завтра боулинг');
    expect(completionStatus(view.state)).toBe('pending');
    await vi.advanceTimersByTimeAsync(450);
    expect(completionStatus(view.state)).toBeNull();
    pause();
    expect(hint()?.querySelector('kbd')).toBeTruthy();
    expect(press()).toBe(true);
  });
  it('lets an open CM completion own the keyboard and resumes after it closes', async () => {
    open(
      '- [ ] ',
      autocompletion({
        activateOnTyping: false,
        override: [(ctx) => ({ from: ctx.pos, options: [{ label: 'x' }] })],
      }),
    );
    type('завтра боулинг');
    startCompletion(view);
    await vi.advanceTimersByTimeAsync(450);
    expect(completionStatus(view.state)).toBe('active');
    expect(hint()).toBeNull();
    closeCompletion(view);
    pause();
    expect(hint()?.querySelector('kbd')).toBeTruthy();
  });
  it('ignores a hidden host popup and recovers when a real one closes without another edit', async () => {
    open();
    const popup = nativePopup();
    try {
      popup.hidden = true;
      type(' tomorrow');
      pause();
      expect(hint()).toBeTruthy();
      popup.hidden = false;
      type(' ');
      pause();
      expect(hint()).toBeNull();
      popup.remove();
      await vi.advanceTimersByTimeAsync(500);
      expect(hint()).toBeTruthy();
    } finally {
      popup.remove();
    }
  });
  it('does not let an obscured hint steal Tab or Escape', () => {
    open();
    type(' tomorrow');
    pause();
    expectDefined(hint() ?? undefined).style.visibility = 'hidden';
    expect(press('Escape')).toBe(false);
    expect(press()).toBe(false);
    expect(view.state.doc.toString()).toBe('- [ ] Call tomorrow');
  });
  it('dismisses the recognized words even when the title between them changes', () => {
    open('- [ ] ');
    type('завтра боулинг в 15:00');
    pause();
    expect(press('Escape')).toBe(true);
    move(13);
    type('ещё ');
    pause();
    expect(hint()).toBeNull();
  });
  it('preserves a nested update before accepting or leaving the line', () => {
    let append = true;
    open(
      title,
      EditorView.updateListener.of(({ docChanged, view: editor }) => {
        if (!append || !docChanged) return;
        append = false;
        editor.dispatch({ changes: { from: 6, insert: 'New ' } });
      }),
    );
    type(' tomorrow');
    pause();
    press();
    expect(view.state.doc.toString()).toContain('New Call');
  });

  it.each([
    ['завтра', ' игра в боулинг', 'игра в боулинг 📅 2026-10-14'],
    ['завтра ', 'игра в боулинг в 18:30', 'игра в боулинг ⏰ 18:30 📅 2026-10-14'],
    ['tomorrow at 10:00', ' call', 'call ⏰ 10:00 📅 2026-10-14'],
  ])(
    'offers the date when resuming an unfinished task starting with %s',
    (start, rest, expected) => {
      open(`Other\n- [ ] ${start}`);
      pause();
      expect(hint()).toBeNull();
      for (const letter of rest) {
        type(letter);
        vi.advanceTimersByTime(35);
      }
      pause();
      expect(hint()?.querySelector('.abyss-task-date.is-tomorrow')).toBeTruthy();
      expect(press()).toBe(true);
      expect(view.state.doc.toString()).toBe(`Other\n- [ ] ${expected}`);
      expect(press()).toBe(false);
    },
  );
  it('can resume a date after leaving the line, and respects Escape on the resumed draft', () => {
    open('Other\n- [ ] ');
    type('завтра');
    move(0);
    move(view.state.doc.length);
    type(' игра');
    pause();
    expect(press('Escape')).toBe(true);
    type(' в боулинг');
    pause();
    expect(hint()).toBeNull();
    expect(press()).toBe(false);
    expect(view.state.doc.toString()).toBe('Other\n- [ ] завтра игра в боулинг');
  });
  it('previews the complete existing line but never silently attaches an old date', () => {
    open('- [ ] завтра игра');
    type(' в боулинг');
    pause();
    expect(hint()?.querySelector('.abyss-task-date.is-tomorrow')).toBeTruthy();
    type(' в 16:00');
    pause();
    expect(hint()?.textContent).toContain('16:00');
    expect(press('Escape')).toBe(true);
    expect(press()).toBe(false);
    view.contentDOM.blur();
    expect(view.state.doc.toString()).toBe('- [ ] завтра игра в боулинг в 16:00');
  });
  it('offers the whole task on a deliberate click without marking an untouched line dirty', () => {
    open('- [ ] завтра игра в боулинг');
    const clickLine = (): void => {
      view.contentDOM
        .querySelector('.cm-line')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      pause();
    };
    clickLine();
    expect(hint()?.querySelector('.abyss-task-date.is-tomorrow')).toBeTruthy();
    expect(press()).toBe(true);
    expect(view.state.doc.toString()).toBe('- [ ] игра в боулинг 📅 2026-10-14');
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: `${dated} extra` } });
    clickLine();
    view.contentDOM.blur();
    expect(view.state.doc.toString()).toBe(`${dated} extra`);
  });
  it('keeps the existing date visible while adding a time after a click', () => {
    open('- [ ] завтра игра в боулинг');
    view.contentDOM
      .querySelector('.cm-line')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    pause();
    const first = expectDefined(hint() ?? undefined);
    type(' с друзьями');
    pause();
    expect(hint()).toBe(first);
    type(' в 16:00');
    pause();
    expect(hint()).toBe(first);
    expect(hint()?.textContent).toContain('16:00');
    expect(press()).toBe(true);
    expect(view.state.doc.toString()).toBe(
      '- [ ] игра в боулинг с друзьями ⏰ 16:00 📅 2026-10-14',
    );
  });
  it('does not blink as a Russian date grows into a date and time', () => {
    open();
    type(' завтра');
    pause();
    const first = expectDefined(hint() ?? undefined);
    for (const letter of ' в 18:30') {
      type(letter);
      vi.advanceTimersByTime(65);
      expect(hint(), letter).toBe(first);
    }
    expect(hint()?.textContent).toContain('18:30');
    expect(press()).toBe(true);
    expect(view.state.doc.toString()).toBe('- [ ] Call ⏰ 18:30 📅 2026-10-14');
  });
  it('never applies stale values during an incomplete clock or after a competing completion', () => {
    open();
    type(' tomorrow');
    pause();
    type(' at 9:');
    vi.advanceTimersByTime(30);
    expect(press()).toBe(false);
    expect(view.state.doc.toString()).toBe('- [ ] Call tomorrow at 9:');
    type('00');
    pause();
    const completion = nativePopup();
    type(' ');
    vi.advanceTimersByTime(30);
    expect(hint()).toBeNull();
    completion.remove();
  });
  it('keeps one tooltip and the same chips mounted as the title grows', () => {
    open('- [ ] ');
    type('завтра игра');
    pause();
    const first = expectDefined(hint() ?? undefined);
    const chip = first.querySelector('.abyss-capture-chip');
    for (const letter of ' в боулинг') {
      type(letter);
      expect(hint()).toBe(first);
      vi.advanceTimersByTime(35);
      expect(hint()).toBe(first);
      expect(hint()?.querySelector('.abyss-capture-chip')).toBe(chip);
    }
    expect(press()).toBe(true);
    expect(view.state.doc.toString()).toBe('- [ ] игра в боулинг 📅 2026-10-14');
  });
  it('previews rescheduling and leaves the old date intact until accepted', () => {
    open(dated);
    type(' today');
    pause();
    expect(hint()?.querySelector('s')?.textContent).toBe(
      formatDateForCapture('2026-10-14', reference.localDate),
    );
    expect(hint()?.textContent).toContain(formatDateForCapture('2026-10-13', reference.localDate));
    expect(view.state.doc.toString()).toBe(`${dated} today`);
    expect(press()).toBe(true);
    expect(view.state.doc.toString()).toBe(`${title} 📅 2026-10-13`);
    expect(press()).toBe(false);
  });
  it('offers an existing task on deliberate hover without taking Tab from another line', () => {
    open('- [ ] завтра игра в боулинг\nOther');
    vi.spyOn(view, 'posAtCoords').mockReturnValue(11);
    expectDefined(view.contentDOM.querySelector('.cm-line') ?? undefined).dispatchEvent(
      new MouseEvent('mousemove', { bubbles: true, clientX: 21, clientY: 8 }),
    );
    vi.advanceTimersByTime(100);
    expect(hint()).toBeNull();
    pause();
    const node = expectDefined(hint() ?? undefined);
    expect(node.querySelector('.abyss-task-date.is-tomorrow')).toBeTruthy();
    expect(press()).toBe(false);
    node.dispatchEvent(new MouseEvent('pointerdown', { cancelable: true }));
    expect(view.state.doc.toString()).toBe('- [ ] игра в боулинг 📅 2026-10-14\nOther');
  });
  it('uses the Quick Capture row while typing the bowling example, including a leading date', () => {
    open('- [ ] ');
    for (const letter of 'завтра игра в боулинг') type(letter);
    vi.advanceTimersByTime(25);
    const body = hint()?.querySelector(
      '.abyss-capture-metadata .abyss-capture-chip-body .abyss-task-date.is-tomorrow',
    );
    expect(body?.textContent).toBe(formatDateForCapture('2026-10-14', reference.localDate));
    expect(body?.querySelector('.abyss-date-icon')).not.toBeNull();
    expect(hint()?.textContent).not.toContain('📅');
    pause();
    expect(press()).toBe(true);
    expect(view.state.doc.toString()).toBe('- [ ] игра в боулинг 📅 2026-10-14');
    expect(press()).toBe(false);
  });
  it('offers the date next to the caret even with title text after the caret', () => {
    open('- [ ] игра в боулинг');
    move(6);
    type('завтра ');
    pause();
    expect(hint()?.querySelector('.abyss-task-date.is-tomorrow')).toBeTruthy();
    expect(press()).toBe(true);
    expect(view.state.doc.toString()).toBe('- [ ] игра в боулинг 📅 2026-10-14');
  });
  it('shows date, time and repeat in capture order with shared separators', () => {
    open();
    type(' tomorrow every day at 10:00');
    pause();
    const row = hint()?.closest('.abyss-capture-metadata');
    const chips = Array.from(row?.querySelectorAll('.abyss-capture-chip-body') ?? []);
    expect(chips).toHaveLength(3);
    expect(chips[0]?.textContent).toBe(formatDateForCapture('2026-10-14', reference.localDate));
    expect(chips[1]?.textContent).toBe('10:00');
    expect(chips[2]?.querySelector('[data-icon="repeat-2"]')).toBeTruthy();
    expect(row?.querySelectorAll('.abyss-capture-separator:not([hidden])')).toHaveLength(2);
    expect(press()).toBe(true);
    expect(view.state.doc.toString()).toBe('- [ ] Call ⏰ 10:00 🔁 every day 📅 2026-10-14');
  });
  it('restores a pending suggestion on refocus, but never resurrects an escaped one', () => {
    open();
    type(' tomorrow');
    pause();
    view.contentDOM.blur();
    expect(hint()).toBeNull();
    view.focus();
    pause();
    expect(hint()).not.toBeNull();
    expect(press('Escape')).toBe(true);
    view.contentDOM.blur();
    view.focus();
    pause();
    expect(press()).toBe(false);
  });
  it('only takes Tab after a hint appears and restores the entire input and caret on Undo', () => {
    open();
    type(' tomorrow');
    expect(press()).toBe(false);
    pause();
    expect(hint()?.textContent).toContain(formatDateForCapture('2026-10-14', reference.localDate));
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
  it('clears the preview on undo and redo and reads the whole line on the next input', () => {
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
    expect(hint()?.textContent).toContain('10:00');
    expect(press()).toBe(true);
    expect(view.state.doc.toString()).toBe('- [ ] Call ⏰ 10:00 📅 2026-10-14');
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
  it('replaces an existing relative date in the preview when the phrase changes', () => {
    open(`${title} tomorrow`);
    move(7);
    type('a');
    move(view.state.doc.length);
    pause();
    expect(hint()?.querySelector('.abyss-task-date.is-tomorrow')).toBeTruthy();
    type(' at 10:00');
    pause();
    expect(hint()?.textContent).toContain('10:00');
    expect(view.state.doc.toString()).toBe('- [ ] Caall tomorrow at 10:00');
    move(12, 20);
    type('today');
    move(view.state.doc.length);
    pause();
    expect(hint()?.textContent).toContain(formatDateForCapture('2026-10-13', reference.localDate));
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
    const competing = nativePopup();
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
