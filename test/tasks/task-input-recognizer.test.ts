// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { clockFrom } from '../../src/tasks/domain/clock';
import { inspectTaskInput } from '../../src/tasks/domain/taskInputInspection';
import { projectTaskInput } from '../../src/tasks/domain/taskInputProjection';
import { createTaskInputState } from '../../src/tasks/domain/taskInputState';
import { taskInputReference } from '../../src/tasks/domain/taskInputTypes';
import { corpus } from '../fixtures/task-input-corpus';
import { codec, project, recognizer, reference } from '../support/taskInputHarness';

describe('task input literal corpus', () => {
  it('uses a hand-verified civil reference', () => {
    expect(new Date(reference.epochMs).toISOString()).toBe('2026-10-13T05:00:00.000Z');
  });
  it.each(corpus)('$raw', ({ raw, due, time, title, tags }) => {
    const result = project(createTaskInputState(raw));
    expect(result.initial.due).toEqual(due === null ? undefined : { type: 'set', value: due });
    expect(result.initial.time).toEqual(time === null ? undefined : { type: 'set', value: time });
    const parsed = codec.parseLine(`- [ ] ${result.markdownBody}`, { filePath: '', line: 0 });
    expect(parsed?.markdownTitle).toBe(title);
    expect(parsed?.tags).toEqual(tags);
  });
  it.each([
    ['Call on October 15', 'Call'],
    ['Завтра напомнить маме про билеты в 14:00 #семья', 'напомнить маме про билеты #семья'],
  ])('conserves raw source in %s', (raw, body) => {
    expect(project(createTaskInputState(raw)).markdownBody).toBe(body);
  });
});

describe('named days next to masked input', () => {
  it.each([
    ['в среду завтра игра', '2026-10-14', undefined, 'игра'],
    ['Wednesday tomorrow game', '2026-10-14', undefined, 'game'],
    ['во вторник в 12:00 10 игр', '2026-10-13', '12:00', '10 игр'],
    ['во вторник в 12:0 игра', '2026-10-13', undefined, 'в 12:0 игра'],
    ['12 августа в 12:00 игра', '2027-08-12', '12:00', 'игра'],
    ['в 12:00 игра 12 августа', '2027-08-12', '12:00', 'игра'],
    ['в 9:05 12 августа    2029 игра', '2029-08-12', '09:05', 'игра'],
    ['в 9:05 первого мая    2028 игра', '2028-05-01', '09:05', 'игра'],
    ['в 9:05 12 августа игра', '2027-08-12', '09:05', 'игра'],
    ['🎮9:05 12 августа', '2027-08-12', '09:05', '🎮'],
    ['🎮9:05 12 August', '2027-08-12', '09:05', '🎮'],
    ['игра,9:05 12 августа', '2027-08-12', '09:05', 'игра,'],
    ['9:05 29 февраля игра', '2028-02-29', '09:05', 'игра'],
    ['игра 14:30 1 мая', '2027-05-01', '14:30', 'игра'],
    ['игра 14:30 первого мая', '2027-05-01', '14:30', 'игра'],
    ['игра 12 августа 12:00', '2027-08-12', '12:00', 'игра'],
    ['12 августа 2029 в 12:00 игра', '2029-08-12', '12:00', 'игра'],
    ['12 августа   2029 в 12:00 игра', '2029-08-12', '12:00', 'игра'],
    ['12 августа       2029 в 12:00 игра', '2029-08-12', '12:00', 'игра'],
    ['12 августа, в 12:00 игра', '2027-08-12', '12:00', ', игра'],
    ['12 августа    игра', '2027-08-12', undefined, '   игра'],
    ['игра 12 августа    ', '2027-08-12', undefined, 'игра    '],
    ['первого мая в 9:00 игра', '2027-05-01', '09:00', 'игра'],
    ['12 августа в 12:00', '2027-08-12', '12:00', ''],
    ['1 мая в 9:00 игра', '2027-05-01', '09:00', 'игра'],
    ['🎮 игра 12 авг в 12.00 #дом', '2027-08-12', '12:00', '🎮 игра #дом'],
    ['29 февраля в 18:30 встреча', '2028-02-29', '18:30', 'встреча'],
    ['игра 31 декабря #дом в 23:59', '2026-12-31', '23:59', 'игра #дом'],
    ['12 August at 12:00 game', '2027-08-12', '12:00', 'game'],
    ['1 May at 2pm Run', '2027-05-01', '14:00', 'Run'],
    ['Play on 12th August at 9:00', '2027-08-12', '09:00', 'Play'],
    ['12 августа 12:0 игра', '2027-08-12', undefined, '12:0 игра'],
    ['игра 12 августа `в 12:00`', '2027-08-12', undefined, 'игра `в 12:00`'],
    ['12 августа в 12:00 10 игр', '2027-08-12', '12:00', '10 игр'],
    ['12 августа -12345 игра', '2027-08-12', undefined, '-12345 игра'],
    ['12 August at 12:00 10 games', '2027-08-12', '12:00', '10 games'],
    ['12 августа 2029 в 9:05 10 игр', '2029-08-12', '09:05', '10 игр'],
    ['October 15 at 9:05 10 games', '2026-10-15', '09:05', '10 games'],
    ['October 15 at 9:05 2028 game', '2028-10-15', '09:05', 'game'],
    ['12 августа в 12:00 - игра', '2027-08-12', '12:00', 'игра'],
    ['12 августа в 12:00, игра', '2027-08-12', '12:00', ', игра'],
    ['12 августа в 12:00 2029 год', '2027-08-12', '12:00', '2029 год'],
  ])('preserves the date and source ranges for %s', (raw, due, time, body) => {
    const result = project(createTaskInputState(raw));
    expect(result.initial.due).toEqual({ type: 'set', value: due });
    expect(result.initial.time).toEqual(
      time === undefined ? undefined : { type: 'set', value: time },
    );
    expect(result.markdownBody).toBe(body);
  });

  it('maps compacted calendar text back to exact spans after protected markup', () => {
    const raw = '🎮 `не трогать` 12      августа в 9:05 игра';
    const result = project(createTaskInputState(raw));
    const [day] = result.candidates;
    expect(day?.dateRanges.map(({ from, to }) => raw.slice(from, to))).toEqual(['12      августа']);
    expect(day?.timeRanges.map(({ from, to }) => raw.slice(from, to))).toEqual(['в 9:05']);
    expect(result.markdownBody).toBe('🎮 `не трогать` игра');
  });

  it.each([
    '12 августа в 12:00 игра 15 сентября',
    'игра с 12 по 15 августа в 12:00',
    'игра в 9:05 с 12 по 15 августа',
    'Call tomorrow 9am-11am',
    'завтра в 9:05-11 игра',
    'tomorrow 9:05-11:0',
    'в 9:05 12 августа-15 августа игра',
    'в 9:00 12 августа-15 сентября игра',
    '12 августа-15 сентября в 9:0 игра',
    '12 августа - 15 сентября в 9:0 игра',
    '12 августа до 15 сентября в 9:0 игра',
    '12 August - 15 August at 9:0 game',
    'August 12-August 15 at 9:05 game',
    'August 12-September 1 at 9:05 game',
    'Plan August 1-September 2 at 9:00',
    'не 12 августа в 12:0 игра',
    'не 12 августа в 12:00 игра',
    'Not 12 August at 12:00 game',
    'во вторник завтра игра',
    'во вторник в 12:00 завтра игра',
    'во вторник в 12:0 завтра игра',
    'Tuesday at 12:0 tomorrow game',
    'Tuesday tomorrow game',
    'Sunday August 12 game',
    'игра 9:05 12-15 августа',
    'игра 9:05 12 августа - 15 августа',
    'игра 9:05 12 августа до 15 августа',
    'с 12 по 15 августа #совещание в 12:00 игра',
    'игра 9:05 до 12 августа',
    'игра 9:05 по 12 августа',
    'игра 9:05 - 12 августа',
    'игра 9:05 12 августа или 13 августа',
    'игра 9:05 12 августа в 18:00',
    '12 августа в 12:00 UTC игра',
    'игра `12 августа в 12:00`',
    'игра [[12 августа]]',
    'данные за 12 августа       отчёт',
    'август       игра',
    'August 2027       review',
    '31 июня       игра',
    'October 15 -123456 2028',
    'через 2 дня -123456 10 игр',
  ])('leaves ambiguous, unsupported and protected input intact for %s', (raw) => {
    const result = project(createTaskInputState(raw));
    expect(result.initial.due).toBeUndefined();
    expect(result.initial.time).toBeUndefined();
    expect(result.markdownBody).toBe(raw);
  });
});

describe('minimized property regressions: null library end is a point', () => {
  // Seeds 2026101301 path 0:0:0:0:0; 1302 path 0:0:0:0; 1304 path 0:0:0.
  it.each([
    ['alpha\t  details tomorrow notes  alpha', '2026-10-14', 'alpha\t  details notes  alpha'],
    ['Call tomorrow at 14:00', '2026-10-14', 'Call'],
    ['Call "alpha tomorrow at 2pm" tomorrow', '2026-10-14', 'Call "alpha tomorrow at 2pm"'],
    ['alpha Позвонить вчера', '2026-10-12', 'alpha Позвонить'],
    ['👩‍💻 Call tomorrow', '2026-10-14', '👩‍💻 Call'],
  ])('%s', (raw, due, body) => {
    const result = project(createTaskInputState(raw));
    expect(result.initial.due).toEqual({ type: 'set', value: due });
    expect(result.markdownBody).toBe(body);
  });
});

describe('finite recognition policies', () => {
  it.each([
    'Call 15.10',
    'Call 2.10.3',
    'Call 10/15/2026',
    'Call 15.10.26',
    'Call 2026-02-30',
    'Call at 25:00',
    'Call в 12',
    'Call in 2 hours',
    'Call tomorrow UTC+07:00',
    'Call tomorrow GMT',
    'Call not tomorrow',
    'Позвонить не завтра',
    'Every Friday call',
    'Каждый вторник поливать цветы',
    'Call tomorrow from 10:00 to 11:00',
    'Call October 2026',
    'Call February',
    "today's report",
    'report for October 15',
    'dated October 15',
    'данные за 15 октября',
    'версия от 15 октября',
    'Call "tomorrow at 14:00"',
    'Call «tomorrow»',
    'Call “tomorrow”',
    "Call 'tomorrow'",
    'Call "tomorrow',
    'Call `tomorrow',
    'Call https://example.com/tomorrow',
    'Call [tomorrow](note)',
    'Call [[tomorrow]]',
    'Call <https://example.com/tomorrow>',
    'Call <!-- tomorrow -->',
    'Call #tomorrow',
    'Call about 14:00 tomorrow',
    'Call tomorrow around 2pm',
    'Позвонить в прошлое воскресенье',
  ])('keeps excluded source literal: %s', (raw) => {
    const result = project(createTaskInputState(raw));
    expect(result.initial.due).toBeUndefined();
    expect(result.initial.time).toBeUndefined();
    expect(result.markdownBody).toBe(raw);
  });
  it('keeps an apostrophe in ordinary prose', () => {
    const result = project(createTaskInputState("I'll call tomorrow"));
    expect(result.initial.due).toEqual({ type: 'set', value: '2026-10-14' });
    expect(result.markdownBody).toBe("I'll call");
  });
  it.each([
    ['Call tomorrow `note` at 14:00'],
    ['Call tomorrow `#tag` at 14:00'],
    ['Call tomorrow [#tag](note) at 14:00'],
    ['Call tomorrow. at 14:00'],
  ])('does not link through a merge barrier: %s', (raw) => {
    const result = project(createTaskInputState(raw));
    expect(result.markdownBody).toBe(raw);
    expect(result.initial.due).toBeUndefined();
    expect(result.initial.time).toBeUndefined();
  });
  it('finds the next valid leap date without inferred noon', () => {
    const result = project(createTaskInputState('Call February 29'));
    expect(result.initial.due).toEqual({ type: 'set', value: '2028-02-29' });
    expect(result.initial.time).toBeUndefined();
  });
  it('uses current weekday even with a past hour', () => {
    const result = project(createTaskInputState('Call в вторник at 10:00'));
    expect(result.initial.due).toEqual({ type: 'set', value: '2026-10-13' });
    expect(result.initial.time).toEqual({ type: 'set', value: '10:00' });
  });
});

describe('canonical tags between natural components', () => {
  it.each([
    ['Call tomorrow #work at 14:00', 'Call #work'],
    ['Call at 14:00 #work tomorrow', 'Call #work'],
    ['Позвонить завтра #дом в 14:00', 'Позвонить #дом'],
  ])('%s', (raw, body) => {
    const result = project(createTaskInputState(raw));
    expect(result.initial.due).toEqual({ type: 'set', value: '2026-10-14' });
    expect(result.initial.time).toEqual({ type: 'set', value: '14:00' });
    expect(result.markdownBody).toBe(body);
  });
});

describe('frozen civil reference and supported calendar boundaries', () => {
  it('derives exact local minute/second/offset from the application clock', () => {
    const reading = clockFrom(1791867605000, 420).read();
    expect(taskInputReference(reading)).toEqual({
      epochMs: 1791867605000,
      localDate: '2026-10-13',
      localTime: '12:00',
      second: 5,
      offsetMinutes: 420,
    });
  });
  it('crosses the year boundary by civil day rather than UTC slicing', () => {
    const state = createTaskInputState('Call January 1');
    const inspection = inspectTaskInput(state.raw);
    const ref = taskInputReference(clockFrom(1798693200000, 420).read());
    expect(ref.localDate).toBe('2026-12-31');
    const result = projectTaskInput({
      state,
      reference: ref,
      inspection,
      sourcePlanning: {},
      candidates: recognizer.recognize({
        text: state.raw,
        reference: ref,
        protectedRanges: inspection.protectedRanges,
      }),
    });
    expect(result.initial.due).toEqual({ type: 'set', value: '2027-01-01' });
    expect(result.initial.time).toBeUndefined();
  });
  it.each([
    'Call at 25:00 tomorrow',
    'Call 29 February 2027',
    'Call October 15 26',
    'Call on 15.10.2026 yesterday',
  ])('preserves invalid or competing calendar source: %s', (raw) => {
    const result = project(createTaskInputState(raw));
    expect(result.initial.due).toBeUndefined();
    expect(result.initial.time).toBeUndefined();
    expect(result.markdownBody).toBe(raw);
  });
});

describe('library certainty and exact clock ownership', () => {
  it('does not describe an inferred relative year as authored', () => {
    const result = project(createTaskInputState('Call tomorrow'));
    expect(result.candidates[0]?.yearExplicit).toBe(false);
  });
  it.each(['Call 114:00 tomorrow', 'Call at 14:99 tomorrow', 'Call about at 2pm tomorrow'])(
    'rejects an unsupported clock expression before nested date rescue: %s',
    (raw) => {
      const result = project(createTaskInputState(raw));
      expect(result.initial.due).toBeUndefined();
      expect(result.initial.time).toBeUndefined();
      expect(result.markdownBody).toBe(raw);
    },
  );
});

describe('dates during clock entry', () => {
  it.each([
    ['в пятницу в 12:0, title', 'в 12:0, title', '2026-10-16'],
    ['Monday at 12:, title', 'at 12:, title', '2026-10-19'],
    ['в 12:0 12 августа игра', 'в 12:0 игра', '2027-08-12'],
    ['в 12: 12 августа игра', 'в 12: игра', '2027-08-12'],
    ['at 9:0 12 August game', 'at 9:0 game', '2027-08-12'],
    ['12 августа в 12:0 10 игр', 'в 12:0 10 игр', '2027-08-12'],
    ['завтра игра с 2 друзьями в 12:0', 'игра с 2 друзьями в 12:0', '2026-10-14'],
    ['завтра игра в 12:', 'игра в 12:', '2026-10-14'],
    ['завтра игра в 12:0', 'игра в 12:0', '2026-10-14'],
    ['послезавтра в 9:5', 'в 9:5', '2026-10-15'],
    ['в 9:5 игра завтра', 'в 9:5 игра', '2026-10-14'],
    ['игра сегодня 0:0 #дом', 'игра 0:0 #дом', '2026-10-13'],
    ['игра завтра в 12:0, дома', 'игра в 12:0, дома', '2026-10-14'],
    ['игра завтра (12:0)', 'игра (12:0)', '2026-10-14'],
    ['Завтра в 10:0 прогулка по Москве', 'в 10:0 прогулка по Москве', '2026-10-14'],
    ['Call tomorrow at 9:0 pm', 'Call at 9:0 pm', '2026-10-14'],
    ['Call tomorrow #or at 9:0', 'Call #or at 9:0', '2026-10-14'],
    ['Call tomorrow build+07:00 at 12:0', 'Call build+07:00 at 12:0', '2026-10-14'],
    ['Звонок! завтра игра в 12:0', 'Звонок! игра в 12:0', '2026-10-14'],
    ['завтра игра в 12.0', 'игра в 12.0', '2026-10-14'],
    ['👩‍💻 завтра #work в 08:4', '👩‍💻 #work в 08:4', '2026-10-14'],
    ['Tomorrow at 12:0', 'at 12:0', '2026-10-14'],
    ['Call at 9: tomorrow', 'Call at 9:', '2026-10-14'],
    ['Call on October 15 at 23:5', 'Call at 23:5', '2026-10-15'],
    ['Call on 2026-10-16 at 12:3', 'Call at 12:3', '2026-10-16'],
    ['Call Friday at 12:0', 'Call at 12:0', '2026-10-16'],
    ['Call tomorrow at 12:0 #work', 'Call at 12:0 #work', '2026-10-14'],
  ])('keeps the incomplete clock literal in %s', (raw, body, due) => {
    const result = project(createTaskInputState(raw));
    expect(result.initial.due).toEqual({ type: 'set', value: due });
    expect(result.initial.time).toBeUndefined();
    expect(result.markdownBody).toBe(body);
  });

  it.each(Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, '0')))(
    'keeps the day through each minute prefix for hour %s',
    (hour) => {
      for (const minute of ['', '0', '1', '2', '3', '4', '5']) {
        const clock = `${hour}:${minute}`;
        const result = project(createTaskInputState(`завтра игра в ${clock}`));
        expect(result.initial.due, clock).toEqual({ type: 'set', value: '2026-10-14' });
        expect(result.initial.time).toBeUndefined();
        expect(result.markdownBody).toBe(`игра в ${clock}`);
      }
    },
  );

  it.each([
    'игра в 12:0',
    'не завтра игра в 12:0',
    'завтра игра не в 12:0',
    'завтра игра в 24:0',
    'завтра игра в 12:6',
    'завтра игра в 12:9',
    'завтра игра в 12:60',
    'завтра игра в 12::0',
    'завтра игра в 12:00:0',
    'завтра игра в 12:0 МСК',
    'завтра игра в 12:0 по Москве',
    'завтра игра в 12: по московскому времени',
    'завтра игра с 12:0 до 14',
    'завтра игра в 12:0 или 11.30',
    'Call tomorrow at 12:0 in the afternoon',
    'Call tomorrow from 12:0 to 14',
    'завтра игра с 12:00 до 13:0',
    'Call tomorrow at 12:0 or 14:00',
    'Call tomorrow at 12:0 or 14:3',
    'Call tomorrow at 12:0-13:0',
    'Call tomorrow at 12:0 UTC',
    'Call tomorrow around 12:0',
    'Call "tomorrow" at 12:0',
  ])('does not infer a date or time for %s', (raw) => {
    const result = project(createTaskInputState(raw));
    expect(result.initial.due).toBeUndefined();
    expect(result.initial.time).toBeUndefined();
    expect(result.markdownBody).toBe(raw);
  });
});

describe('clock lexical boundaries', () => {
  it.each(['Call model2pm tomorrow', 'Call at 2pmish tomorrow'])(
    'does not consume a clock nested in an authored word: %s',
    (raw) => {
      const result = project(createTaskInputState(raw));
      expect(result.initial.due).toEqual({ type: 'set', value: '2026-10-14' });
      expect(result.initial.time).toBeUndefined();
      expect(result.markdownBody).toBe(raw.slice(0, raw.length - ' tomorrow'.length));
    },
  );
});

describe('review regressions: alternatives and numeric content dates', () => {
  it.each([
    'Call tomorrow or at 14:00',
    'Позвонить завтра или в 14:00',
    'Call tomorrow or at 14:0',
    'Позвонить завтра или в 14:',
  ])('keeps alternatives neutral and literal: %s', (raw) => {
    const result = project(createTaskInputState(raw));
    expect(result.initial.due).toBeUndefined();
    expect(result.initial.time).toBeUndefined();
    expect(result.ambiguity).toBe(true);
    expect(result.markdownBody).toBe(raw);
  });
  it.each(['report for 2026-10-15', 'Подготовить отчёт за 15.10.2026'])(
    'keeps numeric report dates literal: %s',
    (raw) => {
      const result = project(createTaskInputState(raw));
      expect(result.initial.due).toBeUndefined();
      expect(result.initial.time).toBeUndefined();
      expect(result.markdownBody).toBe(raw);
      expect(result.candidates).toEqual([
        expect.objectContaining({ status: 'unsupported', reason: 'content' }),
      ]);
    },
  );
});

describe('alternative guard preserves canonical tag joins', () => {
  it.each([
    ['Call tomorrow #or at 14:00', 'Call #or'],
    ['Позвонить завтра #или в 14:00', 'Позвонить #или'],
  ])('%s', (raw, body) => {
    const result = project(createTaskInputState(raw));
    expect(result.initial.due).toEqual({ type: 'set', value: '2026-10-14' });
    expect(result.initial.time).toEqual({ type: 'set', value: '14:00' });
    expect(result.ambiguity).toBe(false);
    expect(result.markdownBody).toBe(body);
  });
});

describe('numeric identifiers beside natural dates and clocks', () => {
  it.each([
    [
      'SMART-CAPTURE-SMOKE-20261013-01 Набрать другу в 12:00 послезавтра #new/tag',
      'SMART-CAPTURE-SMOKE-20261013-01 Набрать другу #new/tag',
      '2026-10-15',
    ],
    ['ISSUE-2026 Call tomorrow at 12:00', 'ISSUE-2026 Call', '2026-10-14'],
    ['Call at 12:00 tomorrow ISSUE-0700', 'Call ISSUE-0700', '2026-10-14'],
    ['ЗАДАЧА-2026 Позвонить завтра в 12:00', 'ЗАДАЧА-2026 Позвонить', '2026-10-14'],
    ['Позвонить в 12:00 завтра ЗАДАЧА-0700', 'Позвонить ЗАДАЧА-0700', '2026-10-14'],
    ['Compare 2025-2026 tomorrow at 12:00', 'Compare 2025-2026', '2026-10-14'],
    ['Сравнить в 12:00 завтра 2025-2026', 'Сравнить 2025-2026', '2026-10-14'],
    ['Call build+0700 tomorrow at 12:00', 'Call build+0700', '2026-10-14'],
    ['Call +123456 tomorrow at 12:00', 'Call +123456', '2026-10-14'],
    ['Call at 12:00 tomorrow -123456', 'Call -123456', '2026-10-14'],
    ['Call ref-0700x tomorrow at 12:00', 'Call ref-0700x', '2026-10-14'],
    ['Позвонить в 12:00 завтра -123456', 'Позвонить -123456', '2026-10-14'],
    ['Call tomorrow ISSUE-2026 at 12:00', 'Call ISSUE-2026', '2026-10-14'],
    ['Позвонить в 12:00 ЗАДАЧА-2026 завтра', 'Позвонить ЗАДАЧА-2026', '2026-10-14'],
    ['Call tomorrow -123456 at 12:00', 'Call -123456', '2026-10-14'],
    ['Call  tomorrow +123456 at 12:00  notes', 'Call  +123456  notes', '2026-10-14'],
  ])(
    'preserves identifier text and consumes only accepted temporal ranges: %s',
    (raw, body, due) => {
      const result = project(createTaskInputState(raw));
      expect(result.initial.due).toEqual({ type: 'set', value: due });
      expect(result.initial.time).toEqual({ type: 'set', value: '12:00' });
      expect(result.markdownBody).toBe(body);
      expect(result.candidates.some((candidate) => candidate.reason === 'timezone')).toBe(false);
    },
  );

  it.each([
    'Call tomorrow at 12:00+07:00',
    'Call tomorrow at 12:00-07:00',
    'Call tomorrow at 12:00+0700',
    'Call tomorrow at 12:00-0700',
    'Call tomorrow at 12:00 +07:00',
    'Call tomorrow at 12:00 -07:00',
    'Call tomorrow at 12:00 +0700',
    'Call tomorrow at 12:00 -0700',
    'Позвонить в 12:00+0700 завтра',
    'Позвонить в 12:00-0700 завтра',
    'Позвонить в 12:00 +07:00 завтра',
    'Позвонить в 12:00 -07:00 завтра',
    'Call tomorrow at 2pm+0700',
    'Call tomorrow at 2pm-0700',
    'Call tomorrow at 2pm+07:00',
    'Call tomorrow at 2pm-07:00',
    'Call tomorrow at 12:00 (+0700)',
    'Call tomorrow at 12:00 (-07:00)',
    'Call tomorrow at 12:00 +0700.',
    'Call tomorrow at 12:00 -07:00, please',
    'Call tomorrow at 12:00 UTC',
    'Call tomorrow at 12:00 GMT',
    'Call tomorrow at 12:00 CET',
    'Позвонить в 12:00 MSK завтра',
    'Call tomorrow -2026',
  ])('keeps genuine or conservatively ambiguous timezone tokens literal: %s', (raw) => {
    const result = project(createTaskInputState(raw));
    expect(result.initial.due).toBeUndefined();
    expect(result.initial.time).toBeUndefined();
    expect(result.markdownBody).toBe(raw);
    expect(result.candidates).toEqual([
      expect.objectContaining({ status: 'unsupported', reason: 'timezone' }),
    ]);
  });
});

describe('colon-form numeric identifiers never become clocks', () => {
  it.each<[string, string, string | undefined]>([
    ['Call build+07:00 tomorrow', 'Call build+07:00', undefined],
    ['Call build+07:00 tomorrow at 12:00', 'Call build+07:00', '12:00'],
    ['Позвонить завтра ЗАДАЧА-07:00', 'Позвонить ЗАДАЧА-07:00', undefined],
    ['Позвонить завтра ЗАДАЧА-07:00 в 12:00', 'Позвонить ЗАДАЧА-07:00', '12:00'],
    ['Позвонить в 12:00 ЗАДАЧА-07:00 завтра', 'Позвонить ЗАДАЧА-07:00', '12:00'],
    ['Call at 12:00 build+07:00 tomorrow', 'Call build+07:00', '12:00'],
    ['Call tomorrow build-07:00 at 12:00', 'Call build-07:00', '12:00'],
    ['Call build+25:00 tomorrow', 'Call build+25:00', undefined],
    ['Call build+25:00 tomorrow at 12:00', 'Call build+25:00', '12:00'],
    ['Позвонить в 12:00 ЗАДАЧА-25:00 завтра', 'Позвонить ЗАДАЧА-25:00', '12:00'],
  ])(
    'preserves the exact identifier with independently authored planning: %s',
    (raw, body, time) => {
      const result = project(createTaskInputState(raw));
      expect(result.initial.due).toEqual({ type: 'set', value: '2026-10-14' });
      expect(result.initial.time).toEqual(
        time === undefined ? undefined : { type: 'set', value: time },
      );
      expect(result.markdownBody).toBe(body);
      expect(result.ambiguity).toBe(false);
    },
  );
  it.each([
    'Call tomorrow at 12:00+07:00',
    'Call tomorrow at 12:00-07:00',
    'Call tomorrow at 25:00',
    'Позвонить завтра в 25:00',
    'Call build+07:00 tomorrow at 25:00',
    'Call build+25:00 tomorrow at 25:00',
  ])('preserves genuine timezone and invalid-clock refusals: %s', (raw) => {
    const result = project(createTaskInputState(raw));
    expect(result.initial.due).toBeUndefined();
    expect(result.initial.time).toBeUndefined();
    expect(result.markdownBody).toBe(raw);
  });
});

describe('timezone alias case refusal', () => {
  it.each([
    'Call tomorrow at 14:00 PST',
    'Call tomorrow at 14:00 pst',
    'Call tomorrow at 14:00 PsT',
    'Позвонить завтра в 14:00 MSK',
    'Позвонить завтра в 14:00 msk',
    'Позвонить завтра в 14:00 MsK',
  ])('preserves the entire timezone-qualified clause: %s', (raw) => {
    const result = project(createTaskInputState(raw));
    expect(result.candidates).toEqual([
      expect.objectContaining({ status: 'unsupported', reason: 'timezone' }),
    ]);
    expect(result.initial.due).toBeUndefined();
    expect(result.initial.time).toBeUndefined();
    expect(result.markdownBody).toBe(raw);
  });
});

describe('nearest strictly past weekdays', () => {
  it.each([
    ['2026-10-15', 'last Friday', 'в прошлую пятницу', '2026-10-09'],
    ['2026-10-16', 'last Friday', 'в прошлую пятницу', '2026-10-09'],
    ['2026-10-17', 'last Friday', 'в прошлую пятницу', '2026-10-16'],
    ['2026-10-18', 'last Monday', 'в прошлый понедельник', '2026-10-12'],
    ['2026-10-19', 'last Sunday', 'в воскресенье на прошлой неделе', '2026-10-18'],
    ['2026-10-18', 'last Sunday', 'в воскресенье на прошлой неделе', '2026-10-11'],
    ['2026-10-17', 'Friday', 'в пятницу', '2026-10-23'],
    ['2026-10-15', 'next Friday', 'в следующую пятницу', '2026-10-23'],
    ['2026-10-18', 'next Monday', 'в следующий понедельник', '2026-10-19'],
  ])('%s: %s / %s → %s', (day, english, russian, due) => {
    const ref = taskInputReference(clockFrom(Date.parse(`${day}T12:00:00+07:00`), 420).read());
    for (const raw of [`Call ${english}`, `Позвонить ${russian}`]) {
      const inspection = inspectTaskInput(raw);
      const result = projectTaskInput({
        state: createTaskInputState(raw),
        reference: ref,
        inspection,
        sourcePlanning: {},
        candidates: recognizer.recognize({
          text: raw,
          reference: ref,
          protectedRanges: inspection.protectedRanges,
        }),
      });
      expect(result.initial.due).toEqual({ type: 'set', value: due });
      expect(result.markdownBody).toBe(raw.startsWith('Call') ? 'Call' : 'Позвонить');
    }
  });
});

describe('clock colon delimiters and signed title fragments', () => {
  it.each([
    'Сегодня в 10:00: приём',
    'Сегодня в 10:00:приём',
    'Сегодня в 10:00: `приём`',
    'Сегодня в 10:00: ',
  ])('owns only the complete clock before title colon: %s', (raw) => {
    const result = project(createTaskInputState(raw));
    expect(result.initial.due).toEqual({ type: 'set', value: '2026-10-13' });
    expect(result.initial.time).toEqual({ type: 'set', value: '10:00' });
    expect(
      result.candidates
        .flatMap((candidate) => candidate.ranges)
        .map((range) => raw.slice(range.from, range.to)),
    ).toEqual(['Сегодня', 'в 10:00']);
  });
  it.each([
    '10:00:30',
    '10:00:3',
    ['10', '', '00'].join(':'),
    '25:00',
    ['10', '00', '', ''].join(':'),
    '10:00: 3',
    '10:00 +0700',
    '10:00-11:00',
  ])('retains unsupported clock: %s', (clock) => {
    const raw = `Сегодня в ${clock} — приём`;
    const result = project(createTaskInputState(raw));
    expect(result.markdownBody).toBe(raw);
    expect(result.initial.due).toBeUndefined();
    expect(result.initial.time).toBeUndefined();
  });
  it.each(['-5 градусов', '+5 градусов', '-5.5 градусов', '+5,5 градусов', '-0.25 units'])(
    'preserves signed non-timezone fragment: %s',
    (title) => {
      const raw = `Завтра ${title}`;
      const result = project(createTaskInputState(raw));
      expect(result.initial.due).toEqual({ type: 'set', value: '2026-10-14' });
      expect(result.markdownBody).toBe(title);
      expect(
        result.candidates
          .flatMap((candidate) => candidate.ranges)
          .map((range) => raw.slice(range.from, range.to)),
      ).toEqual(['Завтра']);
    },
  );
});

describe('review round one: date ranges precede signed title masking', () => {
  it.each(['June 5-7 conference', '5-7 June conference', '5-7 июня конференция'])(
    'retains the real range decision: %s',
    (raw) => {
      const result = project(createTaskInputState(raw));
      expect(result.markdownBody).toBe(raw);
      expect(result.initial.due).toBeUndefined();
      expect(result.initial.time).toBeUndefined();
      expect(result.candidates).toContainEqual(
        expect.objectContaining({ status: 'range', reason: 'range' }),
      );
    },
  );
  it('still masks a signed number following a relative point', () => {
    const result = project(createTaskInputState('Tomorrow -5 degrees'));
    expect(result.markdownBody).toBe('-5 degrees');
    expect(result.initial.due).toEqual({ type: 'set', value: '2026-10-14' });
  });
});

describe('final review: hyphenated named point dates', () => {
  it.each(['June-5 conference', '5-June conference'])(
    'retains accepted named-date planning: %s',
    (raw) => {
      const result = project(createTaskInputState(raw));
      expect(result.markdownBody).toBe('conference');
      expect(result.initial.due).toEqual({ type: 'set', value: '2027-06-05' });
      expect(result.initial.time).toBeUndefined();
      expect(result.candidates).toContainEqual(
        expect.objectContaining({ status: 'point', dateOrigin: 'named', date: '2027-06-05' }),
      );
    },
  );
});

describe('signed suffix ownership at resolved date boundaries', () => {
  it.each([
    ['Tomorrow-5 degrees', 'Tomorrow', '-5 degrees', '2026-10-14'],
    ['Завтра-5 градусов', 'Завтра', '-5 градусов', '2026-10-14'],
    ['Tomorrow+5 degrees', 'Tomorrow', '+5 degrees', '2026-10-14'],
    ['Завтра+5 градусов', 'Завтра', '+5 градусов', '2026-10-14'],
    ['Today-0 units', 'Today', '-0 units', '2026-10-13'],
    ['Yesterday+14 units', 'Yesterday', '+14 units', '2026-10-12'],
    ['Tomorrow-5.5 degrees', 'Tomorrow', '-5.5 degrees', '2026-10-14'],
    ['Завтра+5,5 градусов', 'Завтра', '+5,5 градусов', '2026-10-14'],
    ['5 June-5 degrees', '5 June', '-5 degrees', '2027-06-05'],
    ['5 июня+5 units', '5 июня', '+5 units', '2027-06-05'],
  ])('consumes only the date before its signed title: %s', (raw, date, title, due) => {
    const result = project(createTaskInputState(raw));
    expect(result.markdownBody).toBe(title);
    expect(result.initial.due).toEqual({ type: 'set', value: due });
    expect(result.initial.time).toBeUndefined();
    expect(
      result.candidates
        .flatMap((candidate) => candidate.ranges)
        .map((range) => raw.slice(range.from, range.to)),
    ).toEqual([date]);
  });

  it.each(['June+5 units', 'June-5.5 units', 'June-5,5 units'])(
    'does not turn a signed value into a named date: %s',
    (raw) => {
      const result = project(createTaskInputState(raw));
      expect(result.markdownBody).toBe(raw);
      expect(result.initial.due).toBeUndefined();
    },
  );
});

describe('recurrence exclusion respects identifier boundaries', () => {
  it.each([
    'wiki/daily',
    'release-weekly',
    'hooks/every',
    'шаблон-каждый',
    '𝕒daily',
    '𐐀weekly',
    '𝕒каждый',
    'x_every',
    'note.daily',
    '5daily',
  ])('keeps ordinary identifier %s while recognizing an independent date', (detail) => {
    const raw = `Call tomorrow ${detail}`;
    const result = project(createTaskInputState(raw));
    expect(result.markdownBody).toBe(`Call ${detail}`);
    expect(result.initial.due).toEqual({ type: 'set', value: '2026-10-14' });
    expect(result.initial.time).toBeUndefined();
    expect(result.candidates).not.toContainEqual(expect.objectContaining({ reason: 'recurrence' }));
    expect(
      result.candidates
        .flatMap((candidate) => candidate.ranges)
        .map((range) => raw.slice(range.from, range.to)),
    ).toEqual(['tomorrow']);
  });
  it.each([
    'Call every hour tomorrow',
    'Call every 2 hours tomorrow',
    'Call каждый час завтра',
    'Call (every hour) tomorrow',
    'Call wiki/daily every hour tomorrow',
    'Call 𝕒daily every hour tomorrow',
    'Call 𐐀 weekly tomorrow',
  ])('retains the real unsupported recurrence cue in %s', (raw) => {
    const result = project(createTaskInputState(raw));
    expect(result.markdownBody).toBe(raw);
    expect(result.initial.due).toBeUndefined();
    expect(result.initial.time).toBeUndefined();
    expect(result.candidates).toContainEqual(
      expect.objectContaining({
        status: 'unsupported',
        reason: 'recurrence',
        ranges: [{ from: 0, to: raw.length }],
      }),
    );
  });
  it('keeps a later date clause independent after ignoring an identifier match', () => {
    const raw = 'Call wiki/daily every hour; call tomorrow';
    const result = project(createTaskInputState(raw));
    expect(result.markdownBody).toBe('Call wiki/daily every hour; call');
    expect(result.initial.due).toEqual({ type: 'set', value: '2026-10-14' });
    expect(result.candidates).toContainEqual(
      expect.objectContaining({
        status: 'unsupported',
        reason: 'recurrence',
        ranges: [{ from: 0, to: 26 }],
      }),
    );
  });
  it('preserves a long attached Russian-stem identifier beside a date', () => {
    const detail = `x${'кажд'.repeat(2000)}`;
    const result = project(createTaskInputState(`Call tomorrow ${detail}`));
    expect(result.markdownBody).toBe(`Call ${detail}`);
    expect(result.initial.due).toEqual({ type: 'set', value: '2026-10-14' });
    expect(result.candidates).not.toContainEqual(expect.objectContaining({ reason: 'recurrence' }));
  });
  it('finds a bare Russian recurrence cue after a long attached-stem identifier', () => {
    const raw = `Call x${'кажд'.repeat(2000)} каждый час завтра`;
    const result = project(createTaskInputState(raw));
    expect(result.markdownBody).toBe(raw);
    expect(result.initial.due).toBeUndefined();
    expect(result.candidates).toContainEqual(
      expect.objectContaining({
        status: 'unsupported',
        reason: 'recurrence',
        ranges: [{ from: 0, to: raw.length }],
      }),
    );
  });
});

describe('dotted clocks in ordinary task input', () => {
  it.each([
    ['Завтра в 10.00 спортивный зал.', 'в 10.00', '10:00', 'спортивный зал.'],
    ['👟 Gym tomorrow at 9.30 pm', 'at 9.30 pm', '21:30', '👟 Gym'],
    ['Call tomorrow at 9.30 p.m.', 'at 9.30 p.m.', '21:30', 'Call'],
    ['Завтра в 9.30 вечера позвонить', 'в 9.30 вечера', '21:30', 'позвонить'],
    ['Завтра в 9.30 вечером позвонить', 'в 9.30 вечером', '21:30', 'позвонить'],
    ['Gym tomorrow at\u00a08.05AM', 'at\u00a08.05AM', '08:05', 'Gym'],
    ['В 00.05 завтра отправить отчёт', 'В 00.05', '00:05', 'отправить отчёт'],
    ['Tomorrow at 23.59 call', 'at 23.59', '23:59', 'call'],
    ['Завтра в 10:00 прогулка по Москве', 'в 10:00', '10:00', 'прогулка по Москве'],
  ])('extracts the original time span in %s', (raw, span, time, title) => {
    const result = project(createTaskInputState(raw));
    expect(result.initial.due).toEqual({ type: 'set', value: '2026-10-14' });
    expect(result.initial.time).toEqual({ type: 'set', value: time });
    expect(result.markdownBody).toBe(title);
    const clock = result.candidates.find((item) => item.time !== undefined);
    expect(clock?.timeRanges.map(({ from, to }) => raw.slice(from, to))).toEqual([span]);
  });
  it.each([
    'Обновить версию до 2.10.3',
    'Buy at 10.00 USD',
    'Buy at 10.00 dollars',
    'Записать цену в 10.50 евро',
    'Объявить цену в 5.50 долларов',
    'Price tickets at 10.50 each',
    'Buy at 10.50 CHF',
    'Поставить размер в 10.50 мм',
    'Hold at 2.50 kg',
    'Keep it at 10.00%',
    'Цена в 10.00 рублей',
    'Купить за 10.00 ₽',
    'Check format 10.00',
    'Call at 10.001',
    'Call at 10.00.1',
    'Call at 25.00',
    'Позвонить в 10.61',
    'Call at 10.00–11.30',
    'Call at 10.00 — 11.30',
    'Позвонить завтра в 10.00 или 11.30',
    'Call tomorrow at 9.30 pm or 10.00 pm',
    'Call at 10.00 and 11.30',
    'Позвонить не в 10.00',
    'Созвон примерно в 10.00',
    'Созвон в 10.00 МСК',
    'Позвонить в 10.00 по Москве',
    'Позвонить в 12.30 ночи',
    'Call at 9.30 in the evening',
    'Call at 10.00 UTC',
    'Заметка `в 10.00`',
  ])('preserves numeric content and unsupported expressions in %s', (raw) => {
    const result = project(createTaskInputState(raw));
    expect(result.initial.time).toBeUndefined();
    expect(result.markdownBody).toBe(raw);
  });
  it('respects a protected time cue even when the digits are outside it', () => {
    const text = 'Call at 10.00';
    const candidates = recognizer.recognize({
      text,
      reference,
      protectedRanges: [{ from: 5, to: 7 }],
    });
    expect(candidates.every((item) => item.time === undefined)).toBe(true);
  });
  it('keeps the city in a task with only a date', () => {
    const result = project(createTaskInputState('Завтра прогулка по Москве'));
    expect(result.initial.due).toEqual({ type: 'set', value: '2026-10-14' });
    expect(result.markdownBody).toBe('прогулка по Москве');
  });
  it.each([
    ['Встреча на 10.12', '2026-12-10'],
    ['Встреча в 10.12.2026', '2026-12-10'],
  ])('retains dotted dates in %s', (raw, date) => {
    const result = project(createTaskInputState(raw));
    expect(result.initial.due).toEqual({ type: 'set', value: date });
    expect(result.initial.time).toBeUndefined();
    expect(result.markdownBody).toBe('Встреча');
  });
});

describe('atomic minute-plus-meridiem clocks', () => {
  it('keeps words after an explicit meridiem', () => {
    const result = project(createTaskInputState('Meet 10:00 pm among friends'));
    expect(result.initial.time).toEqual({ type: 'set', value: '22:00' });
    expect(result.markdownBody).toBe('Meet among friends');
  });
  it.each([
    ['10:00 pm', '22:00'],
    ['10:00PM', '22:00'],
    ['12:00 am', '00:00'],
    ['12:00 pm', '12:00'],
    ['2pm', '14:00'],
    ['14:00', '14:00'],
  ])('owns the complete UTF-16 clock %s', (clock, time) => {
    const raw = `👩‍💻 Call tomorrow at ${clock}`;
    const inspection = inspectTaskInput(raw);
    const candidates = recognizer.recognize({
      text: raw,
      reference,
      protectedRanges: inspection.protectedRanges,
    });
    const point = candidates.find((candidate) => candidate.time !== undefined);
    expect(point?.time).toBe(time);
    expect(point?.timeRanges.map(({ from, to }) => raw.slice(from, to))).toEqual([`at ${clock}`]);
    const result = project(createTaskInputState(raw));
    expect(result.markdownBody).toBe('👩‍💻 Call');
    expect(result.initial.due).toEqual({ type: 'set', value: '2026-10-14' });
  });
  it.each([
    '13:00 pm',
    '00:00 am',
    '10:61 pm',
    '10:00:00 pm',
    '10:00 PMish',
    '10:00pm_build',
    '10:00pm-project',
    '2pm/path',
    '10:00 pm+07:00',
    '10:00   pm+07:00',
    '10:00\tpm+07:00',
  ])('never salvages a time prefix from %s', (clock) => {
    const raw = `Call tomorrow at ${clock}`;
    const result = project(createTaskInputState(raw));
    expect(result.initial.time).toBeUndefined();
    expect(result.markdownBody).toContain(`at ${clock}`);
  });
  it.each(['`10:00 pm`', '[10:00 pm](note.md)', '[[10:00 pm]]'])(
    'keeps protected %s literal',
    (clock) => {
      const raw = `Call tomorrow ${clock}`;
      const result = project(createTaskInputState(raw));
      expect(result.initial.time).toBeUndefined();
      expect(result.markdownBody).toBe(`Call ${clock}`);
    },
  );
});

describe('extended clock atoms cannot supply an inner clock', () => {
  it.each([
    'Call at 10:00pm/3pm',
    'Call at 2pm/path/3pm',
    'Call ⏳ 2026-10-14 at 10:00pm/3pm',
    'Call ⏳ 2026-10-14 at 2pm/path/3pm',
  ])('preserves the full invalid atom without a separate natural date: %s', (raw) => {
    const inspection = inspectTaskInput(raw);
    const candidates = recognizer.recognize({
      text: raw,
      reference,
      protectedRanges: inspection.protectedRanges,
    });
    expect(candidates.filter((candidate) => candidate.time !== undefined)).toEqual([]);
    const result = project(createTaskInputState(raw));
    expect(result.markdownBody).toBe(raw);
    expect(result.initial.time).toBeUndefined();
    expect(result.initial.due).toBeUndefined();
  });

  it('still recognizes an independent clock beyond a rejected atom', () => {
    const raw = 'Call at 2pm/path/3pm; meet at 4pm';
    const result = project(createTaskInputState(raw));
    expect(result.markdownBody).toBe('Call at 2pm/path/3pm; meet');
    expect(result.initial.time).toEqual({ type: 'set', value: '16:00' });
    expect(result.initial.due).toEqual({ type: 'set', value: '2026-10-13' });
  });
});
