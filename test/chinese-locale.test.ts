// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { commandMessage, configureCommandLocale } from '../src/ai/commandMessages';
import { inspectTaskInput } from '../src/tasks/domain/taskInputInspection';
import { projectTaskInput } from '../src/tasks/domain/taskInputProjection';
import { createTaskInputState } from '../src/tasks/domain/taskInputState';
import { localDate, localTime } from '../src/tasks/domain/validation';
import { ChronoTaskInputRecognizer } from '../src/tasks/infrastructure/input/ChronoTaskInputRecognizer';
import { RecurrenceTextInputParser } from '../src/tasks/infrastructure/input/RecurrenceTextInputParser';

afterEach(() => {
  configureCommandLocale('en');
});

it('translates Command Mode chrome for Chinese host locales', () => {
  configureCommandLocale('zh');
  expect(commandMessage('What would you like to do?')).toBe('你想做什么？');
  expect(commandMessage('Add task')).toBe('添加任务');
});

it('parses common Chinese recurrence phrases into English rules', () => {
  const parser = new RecurrenceTextInputParser();
  expect(parser.parse('每天')).toMatchObject({ type: 'valid', canonical: 'every day' });
  expect(parser.parse('每周一')).toMatchObject({
    type: 'valid',
    canonical: 'every week on Monday',
  });
  expect(parser.parse('每月5号')).toMatchObject({
    type: 'valid',
    canonical: 'every month on the 5th',
  });
  expect(parser.parse('每两天完成后')).toMatchObject({
    type: 'valid',
    canonical: 'every 2 days',
    whenDone: true,
  });
});

it('recognizes Chinese casual dates in smart capture', () => {
  const recognizer = new ChronoTaskInputRecognizer();
  const reference = {
    epochMs: Date.parse('2026-10-13T12:00:00+08:00'),
    localDate: localDate('2026-10-13'),
    localTime: localTime('12:00'),
    second: 0,
    offsetMinutes: 480,
  };
  const raw = '打电话给妈妈 明天 上午10点';
  const inspection = inspectTaskInput(raw);
  const result = projectTaskInput({
    state: createTaskInputState(raw),
    reference,
    inspection,
    sourcePlanning: {},
    candidates: recognizer.recognize({
      text: raw,
      reference,
      protectedRanges: inspection.protectedRanges,
    }),
  });
  expect(result.initial.due).toEqual({ type: 'set', value: '2026-10-14' });
  expect(result.initial.time).toEqual({ type: 'set', value: '10:00' });
  expect(result.markdownBody).toBe('打电话给妈妈');
});
