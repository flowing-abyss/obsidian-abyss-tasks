import { describe, expect, it } from 'vitest';
import en from '../../i18n/en.json';
import ru from '../../i18n/ru.json';
import zh from '../../i18n/zh.json';
import { localTime } from '../../src/tasks/domain/validation';
import { ChronoTaskInputRecognizer } from '../../src/tasks/infrastructure/input/ChronoTaskInputRecognizer';
import type { TaskInputLanguages } from '../../src/tasks/infrastructure/input/languageRegistry';
import { RecurrenceTextInputParser } from '../../src/tasks/infrastructure/input/RecurrenceTextInputParser';
import { TaskCaptureController } from '../../src/ui/taskCapture/TaskCaptureController';
import { describeTaskCreationResult } from '../../src/ui/taskCommandResult';
import { expectDefined, useRealMoment } from '../helpers';
import { captureHarness, reference } from '../support/taskInputHarness';

useRealMoment();
const enOnly = { languages: [{ ...en, locale: 'en' }] } as const;
const all = {
  languages: [...enOnly.languages, { ...ru, locale: 'ru' }, { ...zh, locale: 'zh' }],
} as const;

async function capture(raw: string, languages: TaskInputLanguages = all) {
  const h = await captureHarness();
  const controller = new TaskCaptureController({
    target: {
      label: 'Inbox',
      context: { type: 'list', selection: 'inbox' },
      session: await h.service.planCreate({ type: 'configured-default' }),
      markdownPrefix: '',
      markdownSuffixes: [],
      initial: {},
    },
    smart: {
      recognizer: new ChronoTaskInputRecognizer(languages),
      recurrence: new RecurrenceTextInputParser(languages),
      readReference: () => reference,
      enabled: () => true,
      onRecognitionFailure: () => {
        throw Error('Recognition failed');
      },
    },
    describe: describeTaskCreationResult,
    onResult: () => {},
    onRequestClose: () => {},
  });
  controller.setDraft(raw);
  expect(controller.snapshot().draft).toBe(raw);
  const projection = expectDefined(controller.snapshot().metadata?.projection);
  await controller.submit('enter');
  const root = h.readCanonicalRoot(expectDefined(h.repositoryWrites[0]));
  return { projection, root };
}

describe('multilingual task capture', () => {
  it('keeps the original UTF-16 offsets of a date and time inside Chinese text', () => {
    const recognizer = new ChronoTaskInputRecognizer(all);
    const candidates = recognizer.recognize({
      text: '📌开会明天下午三点半',
      protectedRanges: [],
      reference,
    });
    expect(candidates).toMatchObject([
      {
        date: '2026-10-14',
        dateOrigin: 'relative',
        time: '15:30',
        dateRanges: [{ from: 4, to: 6 }],
        timeRanges: [{ from: 6, to: 11 }],
      },
    ]);
  });

  it('parses a custom recurrence in the same language as capture', async () => {
    const parser = new RecurrenceTextInputParser(all);
    expect(parser.parse('每周一')).toMatchObject({ canonical: 'every week on Monday' });
    const { projection, root } = await capture('开会每周一');
    expect(projection.markdownBody).toBe('开会');
    expect(root.markdownTitle).toBe('开会');
    expect(root.recurrence).toBe('every week on Monday');
    expect(root.planning.due).toBe('2026-10-19');
  });

  it.each(
    (
      [
        ['Plan day after tomorrow', 'Plan', '2026-10-15'],
        ['Plan day after tomorrow at 14:30', 'Plan', '2026-10-15', '14:30'],
        ['开会明天2:30pm', '开会', '2026-10-14', '14:30'],
        ['开会明天2:30 PM', '开会', '2026-10-14', '14:30'],
        ['明天2:30pm开会', '开会', '2026-10-14', '14:30'],
        ['明天上午2:30 AM开会', '开会', '2026-10-14', '02:30'],
        ['明天下午2:30pm开会', '开会', '2026-10-14', '14:30'],
        ['明天12:30 AM开会', '开会', '2026-10-14', '00:30'],
        ['明天2:30pmish开会', '2:30pmish开会', '2026-10-14'],
        ['每周一2:30 PM开会', '开会', '2026-10-19', '14:30', 'every week on Monday'],
        ['明天买二点五公斤肉', '买二点五公斤肉', '2026-10-14'],
        ['明天下午二点五分开会', '开会', '2026-10-14', '14:05'],
        ['明天开会', '开会', '2026-10-14'],
        ['明天三点开会', '开会', '2026-10-14', '03:00'],
        ['今天总结三点建议', '总结三点建议', '2026-10-13'],
        ['每天三点开会', '开会', '2026-10-14', '03:00', 'every day'],
        ['开会后天', '开会', '2026-10-15'],
        ['明天下午开会', '明天下午开会', '2026-10-14'],
        ['明天下午三点四十五分开会', '开会', '2026-10-14', '15:45'],
        ['开会每周一下午两点', '开会', '2026-10-19', '14:00', 'every week on Monday'],
        ['开会每周一14:00', '开会', '2026-10-19', '14:00', 'every week on Monday'],
        ['录音10月20日', '录音', '2026-10-20'],
        ['开会2026年11月13日', '开会', '2026-11-13'],
        ['下周三开会', '开会', '2026-10-21'],
        ['下周日开会', '开会', '2026-10-25'],
        ['下周一九点开会', '开会', '2026-10-19', '09:00'],
        ['周五10点开会', '开会', '2026-10-16', '10:00'],
        ['明晚八点开会', '开会', '2026-10-14', '20:00'],
        ['明天9:30开会', '开会', '2026-10-14', '09:30'],
        ['每周一9:30开会', '开会', '2026-10-19', '09:30', 'every week on Monday'],
        ['每隔2天喝水', '喝水', '2026-10-13', undefined, 'every 2 days'],
        ['开会每个工作日', '开会', '2026-10-13', undefined, 'every weekday'],
        ['明天下午三点半开会', '开会', '2026-10-14', '15:30'],
        ['开会明天14:00', '开会', '2026-10-14', '14:00'],
        ['Call 明天 at 15:30', 'Call', '2026-10-14', '15:30'],
        ['Позвонить 明天 в 15:30', 'Позвонить', '2026-10-14', '15:30'],
        ['开会 tomorrow 下午三点', '开会', '2026-10-14', '15:00'],
        ['每周一上午十点开会', '开会', '2026-10-19', '10:00', 'every week on Monday'],
        ['每天喝水', '喝水', '2026-10-13', undefined, 'every day'],
        ['每月5号交房租', '交房租', '2026-11-05', undefined, 'every month on the 5th'],
        ['Call tomorrow at 14:00 every day', 'Call', '2026-10-14', '14:00', 'every day'],
        ['Позвонить завтра каждый день в 10:00', 'Позвонить', '2026-10-14', '10:00', 'every day'],
        ['Call tmrw annually', 'Call', '2026-10-14', undefined, 'every year'],
        [
          'Купить молоко каждые выходные',
          'Купить молоко',
          '2026-10-17',
          undefined,
          'every week on Saturday, Sunday',
        ],
        ['明儿开会', '开会', '2026-10-14'],
      ] satisfies Array<[string, string, string, (string | undefined)?, string?]>
    ).map(([raw, title, due, time, rule]) => ({ raw, title, due, time, rule })),
  )(
    'writes canonical metadata and the remaining title for $raw',
    async ({ raw, title, due, time, rule }) => {
      const { root } = await capture(raw);
      expect(root.markdownTitle).toBe(title);
      expect(root.planning.due).toBe(due);
      expect(root.planning.time).toBe(time);
      expect(root.recurrence).toBe(rule);
    },
  );

  it.each([
    '明天上午2:30 PM开会',
    '明天下午2:30 AM开会',
    '明天上午2:30pm开会',
    '明晚2:30am开会',
    '开会明天到后天',
    '开会上午九点到十一点',
    '开会明天或者后天',
    'Call tomorrow 或者 后天',
    'Call tomorrow завтра',
    '开会每周一到周三',
    '开会每天除了周日',
    '开会每月32号',
    '开会不是明天',
    '开会明天25:00',
    '开会明天上午25点',
    '开会每周一上午9点除周末外',
    '开会每周一和周二',
    '开会每周八',
    '我只买一点水果',
    '买二点五公斤肉',
    '跑三点五公里',
    '买2点5千克牛肉',
    '买二点五 kg',
    '买二点五升牛奶',
    '买2点5kg水果',
    '每周一2:30pm除周末外开会',
    'Plan day after tomorrow or Friday',
    'Plan `day after tomorrow`',
    '总结三点建议',
    '总结3点建议',
    '提出六点改进意见',
    '每月最后一天交房租',
    '每月第一个周一开会',
    '每月倒数第二天交房租',
    '每月的第一个星期二开会',
    '每个月底写报告',
    '每周最后一个工作日开会',
    '开会明天或下午三点',
    '开会明天; 后天',
    'Call not tmrw',
    'Call `tmrw` [[annually]]',
    'Call about 14:00 tomorrow',
    'Позвонить не завтра',
    '开会每天; write every Monday',
    '开会 [[明天]] `每天` [后天](https://example.org)',
  ])('keeps ambiguous, unsupported and protected input intact for %s', async (raw) => {
    const { root } = await capture(raw);
    expect(root.markdownTitle).toBe(raw);
    expect(root.planning.due).toBeUndefined();
    expect(root.planning.time).toBeUndefined();
    expect(root.recurrence).toBeUndefined();
  });

  it.each([
    'Позвонить завтра в 10:00',
    'Позвонить на 15.10',
    'Позвонить завтра',
    'Позвонить каждый день',
    '开会明天',
    '每周一开会',
  ])('retains disabled language text in %s', async (raw) => {
    const { root } = await capture(raw, enOnly);
    expect(root.markdownTitle).toBe(raw);
    expect(root.planning.due).toBeUndefined();
    expect(root.recurrence).toBeUndefined();
  });

  it('retains the built-in Russian grammar for upgrades without a downloaded pack', async () => {
    const { root } = await capture('Позвонить послезавтра каждый день в 10:00', {
      languages: [{ locale: 'ru' }],
    });
    expect(root.markdownTitle).toBe('Позвонить');
    expect(root.planning.due).toBe('2026-10-15');
    expect(root.planning.time).toBe('10:00');
    expect(root.recurrence).toBe('every day');
  });

  it('uses the frozen civil day even when tomorrow is typed just after midnight', () => {
    const recognizer = new ChronoTaskInputRecognizer(all);
    const candidates = recognizer.recognize({
      text: '明天开会',
      reference: {
        ...reference,
        epochMs: Date.parse('2026-10-13T00:30:00+07:00'),
        localTime: localTime('00:30'),
      },
      protectedRanges: [],
    });
    expect(candidates).toMatchObject([{ date: '2026-10-14' }]);
  });

  it('keeps competing translations on the full phrase after dropping a contained date', async () => {
    const { root } = await capture('Plan day after tomorrow', {
      languages: [...enOnly.languages, { locale: 'ru', dates: { today: ['day after tomorrow'] } }],
    });
    expect(root.markdownTitle).toBe('Plan day after tomorrow');
    expect(root.planning.due).toBeUndefined();
  });

  it('retains the source if two language packs disagree on the same alias', async () => {
    const { root } = await capture('Call later', {
      languages: [
        { locale: 'en', dates: { tomorrow: ['later'] } },
        { locale: 'ru', dates: { today: ['later'] } },
      ],
    });
    expect(root.markdownTitle).toBe('Call later');
    expect(root.planning.due).toBeUndefined();
  });

  it('keeps competing recurrence aliases literal in capture and the recurrence editor', async () => {
    const input = {
      languages: [
        { locale: 'en', recurrence: { daily: ['regularly'] } },
        { locale: 'ru', recurrence: { weekly: ['regularly'] } },
      ],
    } as const;
    expect(new RecurrenceTextInputParser(input).parse('regularly').type).toBe('invalid');
    const { root } = await capture('Call regularly', input);
    expect(root.markdownTitle).toBe('Call regularly');
    expect(root.recurrence).toBeUndefined();
  });

  it('accepts pack aliases as literal text, without interpreting metacharacters', async () => {
    const custom = {
      languages: [{ locale: 'en', dates: { tomorrow: ['t.m'] }, recurrence: { daily: ['d.y'] } }],
    } as const;
    const { root } = await capture('Write tam day t.m d.y', custom);
    expect(root.markdownTitle).toBe('Write tam day');
    expect(root.planning.due).toBe('2026-10-14');
    expect(root.recurrence).toBe('every day');
  });
});
