import { describe, expect, it } from 'vitest';
import {
  normalizeNoteTaskLine,
  noteTaskMarker,
  noteTaskSuggestion,
  readTaskLinePrefix,
  type TaskInputLanguages,
  type TaskInputServices,
} from '../../src/tasks';
import { ChronoTaskInputRecognizer } from '../../src/tasks/infrastructure/input/ChronoTaskInputRecognizer';
import { RecurrenceTextInputParser } from '../../src/tasks/infrastructure/input/RecurrenceTextInputParser';
import { expectDefined, useRealMoment } from '../helpers';
import { reference } from '../support/taskInputHarness';

useRealMoment();

function input(languages?: TaskInputLanguages): TaskInputServices {
  return {
    recognizer: new ChronoTaskInputRecognizer(languages),
    recurrence: new RecurrenceTextInputParser(languages),
    readReference: () => reference,
  };
}
const services = input();

describe('Markdown task marker', () => {
  it('uses the canonical prefix, custom status and priority outside literal Markdown', () => {
    const line = '>   12) [?] Test `🔺` [[⏫]] 🔽';
    expect(readTaskLinePrefix(line)).toEqual({ prefixEnd: 11, statusSymbol: '?' });
    expect(noteTaskMarker(line)).toEqual({ statusSymbol: '?', priority: 'E' });
    expect(noteTaskMarker('* [ ] Untouched')).toEqual({ statusSymbol: ' ', priority: 'D' });
    expect(noteTaskMarker('Text - [ ] Not a task')).toBeUndefined();
  });
});

describe('explicit note task suggestions', () => {
  it('returns the original UTF-16 ranges for both parts and keeps the exact authored title', () => {
    const prefix = '>  2. [/]  📌 позвонить  [[Лена|Лене]] #дом ';
    const line = `${prefix}завтра в 10:00`;
    const result = expectDefined(noteTaskSuggestion(line, services));
    expect(line.slice(result.from, result.to)).toBe('завтра в 10:00');
    expect(result.ranges.map(({ from, to }) => line.slice(from, to))).toEqual([
      'завтра',
      'в 10:00',
    ]);
    expect(result.preview).toBe('⏰ 10:00 📅 2026-10-14');
    expect(result.line).toBe(`${prefix}⏰ 10:00 📅 2026-10-14`);
  });

  it.each([
    ['завтра в боулинг', 'в боулинг 📅 2026-10-14', '📅 2026-10-14'],
    ['завтра боулинг', 'боулинг 📅 2026-10-14', '📅 2026-10-14'],
    ['завтра в парк', 'в парк 📅 2026-10-14', '📅 2026-10-14'],
    ['Dinner tomorrow at home', 'Dinner at home 📅 2026-10-14', '📅 2026-10-14'],
    ['Call **Sam** tomorrow', 'Call **Sam** 📅 2026-10-14', '📅 2026-10-14'],
    ['Call at 10:00', 'Call ⏰ 10:00 📅 2026-10-14', '⏰ 10:00 📅 2026-10-14'],
    ['Call at 18:30', 'Call ⏰ 18:30 📅 2026-10-13', '⏰ 18:30 📅 2026-10-13'],
    [
      'Call every Monday',
      'Call 🔁 every week on Monday 📅 2026-10-19',
      '🔁 every week on Monday 📅 2026-10-19',
    ],
    ['Tomorrow — check  mail', 'check  mail 📅 2026-10-14', '📅 2026-10-14'],
    ['#team — call tomorrow', '#team — call 📅 2026-10-14', '📅 2026-10-14'],
    ['Call tomorrow #a - #b', 'Call #a - #b 📅 2026-10-14', '📅 2026-10-14'],
    [
      'Call #tomorrow `today` [[Friday]] [Tomorrow](x) tomorrow ^id',
      'Call #tomorrow `today` [[Friday]] [Tomorrow](x) 📅 2026-10-14 ^id',
      '📅 2026-10-14',
    ],
    ['Call ⏫ 📅2026-10-18 at 10:00', 'Call ⏰ 10:00 ⏫ 📅2026-10-18', '⏰ 10:00'],
    ['Call ⏰09:00 tomorrow', 'Call ⏰09:00 📅 2026-10-14', '📅 2026-10-14'],
    [
      'Call 🆔 tomorrow ⛔ Friday, Saturday next Monday',
      'Call 🆔 tomorrow ⛔ Friday, Saturday 📅 2026-10-19',
      '📅 2026-10-19',
    ],
    ['Check [owner:: Eve] tomorrow  ', 'Check [owner:: Eve] 📅 2026-10-14  ', '📅 2026-10-14'],
  ])('previews exactly the new canonical tokens for %s', (body, expected, preview) => {
    expect(noteTaskSuggestion(`- [?] ${body}`, services)).toMatchObject({
      line: `- [?] ${expected}`,
      preview,
    });
  });

  it('exposes all source ranges of a combined date, recurrence and time', () => {
    const line = '- [ ] call tomorrow every day at 10:00';
    const result = expectDefined(noteTaskSuggestion(line, services));
    expect(result.ranges.map(({ from, to }) => line.slice(from, to))).toEqual([
      'tomorrow',
      'every day',
      'at 10:00',
    ]);
    expect(result.preview).toBe('⏰ 10:00 🔁 every day 📅 2026-10-14');
    expect(result.line).toBe('- [ ] call ⏰ 10:00 🔁 every day 📅 2026-10-14');
  });

  it('reads recognition languages from the supplied services', () => {
    const line = '- [ ] 开会明天下午三点半';
    expect(noteTaskSuggestion(line, services)).toBeUndefined();
    expect(noteTaskSuggestion(line, input({ languages: [{ locale: 'zh' }] }))).toMatchObject({
      line: '- [ ] 开会 ⏰ 15:30 📅 2026-10-14',
      from: 8,
      to: line.length,
    });
  });

  it.each([
    'tomorrow',
    '#tag tomorrow',
    'every Monday at 10:00',
    'Call not tomorrow',
    'Позвонить не завтра',
    'Позвонить завтра или в пятницу',
    'Позвонить завтра в',
    'Call (due:: 2026-10-25)',
    'Call fri@example.com',
    'Call <obsidian://open?file=tomorrow>',
    'Call ^tomorrow at 14:30',
    'Call [x](a(b)/tomorrow)',
    'Call tomorrow at 25',
    'Call *tomorrow*',
    'Call **review tomorrow**',
    'Call _tomorrow_',
    'Call ==tomorrow==',
    'Call ~~tomorrow~~',
    'Call $tomorrow$',
    'Call **tomorrow** at 10:00',
    'tomorrow <!-- comment -->',
    'tomorrow %%private%%',
    'Call tomorrow at',
    'Call tomorrow at 9',
    'Call tomorrow at noon',
    'Позвонить завтра в 9',
    'Call tomorrow at 10 or 11',
    'Call tomorrow or later',
    'Call tomorrow or',
    'Call tomorrow at 9:',
    'Call tomorrow at 25:00',
    'Call tomorrow or Friday',
    'Call every Monday except Friday',
    'Call every week and every month',
    'Call 📅 2026-10-21 tomorrow or Friday',
    'Call 📅 2026-10-21 📅 2026-10-22 tomorrow',
    'Call 📅 2026-02-31 at 10:00',
    'Call ⏰ 08:00 tomorrow at 10:00 or 11:00',
    'Call ⏱️ 2h at 23:30',
    'Call 📅 2026-10-21 📅 2026-10-22 at 10:00',
    'Call [[tomorrow]]',
    'Call [[tomorrow',
    'Call `tomorrow`',
    'Call #tomorrow',
    'Call <em>tomorrow</em>',
    'Call %% tomorrow %%',
    'Call <!-- tomorrow -->',
    'Call [owner:: tomorrow]',
    'Call `tomorrow',
    'Call [draft](tomorrow',
    'Call %% tomorrow',
    'Call [owner:: 📅 2026-10-21 ] at 10:00',
    'Call <em> 📅 2026-10-21 </em> at 10:00',
    'Call 🆔 tomorrow',
    'Call ^tomorrow',
    'Call tomorrow\n- [ ] another task',
  ])('does not partially convert protected, conflicting or ambiguous input in %s', (body) => {
    expect(noteTaskSuggestion(`- [ ] ${body}`, services)).toBeUndefined();
  });
  it('previews replacing the existing clock when both day and time are supplied', () => {
    expect(noteTaskSuggestion('- [ ] Call ⏰ 08:00 tomorrow at 10:00', services)).toMatchObject({
      previous: { time: '08:00' },
      line: '- [ ] Call ⏰ 10:00 📅 2026-10-14',
    });
  });
  it('does not recognize prose outside a task', () => {
    expect(noteTaskSuggestion('Call tomorrow', services)).toBeUndefined();
  });
  it.each([
    ['Call 📅 2026-10-21 tomorrow', 'Call 📅 2026-10-14'],
    ['Call 📅 2026-10-21 tomorrow at 10:00', 'Call ⏰ 10:00 📅 2026-10-14'],
    [
      'игра в боулинг ⏰ 18:00 📅 2026-10-21 завтра в 19:00 ^id',
      'игра в боулинг ⏰ 19:00 📅 2026-10-14 ^id',
    ],
    ['Call #tag ⏰ 10:00 📅 2026-10-21 tomorrow', 'Call #tag ⏰ 10:00 📅 2026-10-14'],
  ])('shows the previous value before rescheduling %s', (body, expected) => {
    const result = expectDefined(noteTaskSuggestion(`- [ ] ${body}`, services));
    expect(result.previous.due).toBe('2026-10-21');
    expect(result.line).toBe(`- [ ] ${expected}`);
    expect(noteTaskSuggestion(result.line, services)).toBeUndefined();
  });
});

describe('leaving a Markdown task line', () => {
  it.each([
    [
      '>   12) [?]  title  #tag 📅2026-11-26 added  [[a|b]] ^ref  ',
      '>   12) [?]  title  #tag added  [[a|b]] 📅2026-11-26 ^ref  ',
    ],
    [
      '- [ ] Title ⏰09:00 \t⏱️ 1h20m ⏫ more 📅 2026-10-21 and more',
      '- [ ] Title more and more ⏰09:00 \t⏱️ 1h20m ⏫ 📅 2026-10-21',
    ],
    [
      '* [x] Title 🔺 🆔 a_1 ⛔ x, y ✅2026-10-13 `📅 1999-02-02` [link](url) ^c',
      '* [x] Title `📅 1999-02-02` [link](url) 🔺 🆔 a_1 ⛔ x, y ✅2026-10-13 ^c',
    ],
    [
      '+ [ ] Title [unknown:: abc] 📅 2026-10-21 💡 value #foo tomorrow',
      '+ [ ] Title [unknown:: abc] 💡 value #foo tomorrow 📅 2026-10-21',
    ],
    [
      '- [ ] Call 🔁 every day 📅 2026-10-21 tomorrow',
      '- [ ] Call tomorrow 🔁 every day 📅 2026-10-21',
    ],
  ])('moves only explicit fields and is idempotent for %s', (line, expected) => {
    const result = normalizeNoteTaskLine(line);
    expect(result).toBe(expected);
    expect(normalizeNoteTaskLine(result)).toBe(expected);
  });

  it.each([
    'Plain 📅 2026-10-21 text',
    '- [ ] Tomorrow at 10:00',
    '- [ ] Test #tag more',
    '- [ ] Call  📅  2026-10-21  🔁 every week   ^b  ',
    '- [ ] `📅 2026-10-21` text [[📅 2026-10-21]] more',
    '- [ ] <span>📅 2026-10-21</span> text',
    '- [ ] %% 📅 2026-10-21 %% text',
    '- [ ] [field:: 📅 2026-10-21 ] more',
    '- [ ] Title 📅 2026-02-30 extra',
    '- [ ] Title ➕ 2026-02-30 extra',
    '- [ ] Title ⏱️ 0m extra',
    '- [ ] Title 📅 2026-10-21suffix',
    '- [ ] Title 📅 2026-10-21 ^id extra',
    '- [ ] Call 🔁 every day кроме выходных 📅 2026-10-15',
    '- [ ] Call 🔁 every day weekends only 🏁 delete',
    '- [ ] Call 🔁 every week more prose',
    '- [ ] Call 🔁  every  week on Monday when done some details 🏁 delete ^b',
    '- [ ] Title $x 📅 2026-10-15 y$ after',
    '- [ ] Title **review 📅 2026-10-15 again** later',
    '- [ ] Call 🔁 every week on',
    '- [ ] Call 🔁 every week Tues, Thurs 🏁 delete',
    '- [ ] Call 🔁 every week on Monday & Wednesday 🏁 delete 📅 2026-10-19',
    '- [ ] Call 🔁 every week on Monday to Friday',
    '- [ ] Call 🔁 every week Mon, Wed',
    '- [ ] Call 🔁 every weekday unless holidays',
    '- [ ] Call 🔁 every week until June',
    '- [ ] Call 🔁 every week on Monday and',
    '- [ ] Call 🔁 weekly details',
    '- [ ] Call 📅 2026-10-21\n- [ ] Other task',
  ])('leaves opaque or already ordered source alone in %s', (line) => {
    expect(normalizeNoteTaskLine(line)).toBe(line);
  });
});

it('keeps metadata inside parenthesized fields opaque', () => {
  const text = '- [ ] Call (owner:: 📅 2026-10-14 ) more';
  expect(normalizeNoteTaskLine(text)).toBe(text);
});
