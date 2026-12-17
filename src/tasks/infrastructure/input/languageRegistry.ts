import { parse as parseEnglish } from 'chrono-node/en';
import { parse as parseRussian } from 'chrono-node/ru';
import { parse as parseChinese } from 'chrono-node/zh/hans';
import type { InputVocabulary } from '../../application/TaskInputRecognizer';
import type { ClockTokens } from '../../domain/taskInputClock';
import type { TaskInputReference } from '../../domain/taskInputTypes';
import {
  CHINESE_PERIOD,
  chineseClockTokens,
  invalidChineseDate,
} from './recurrence/chineseClockInput.ts';
import { chineseRecurrenceInput } from './recurrence/chineseRecurrenceInput.ts';
import { englishRecurrenceInput } from './recurrence/englishRecurrenceInput.ts';
import type { RecurrenceInputLocale } from './recurrence/RecurrenceInputLocale';
import { russianRecurrenceInput } from './recurrence/russianRecurrenceInput.ts';

interface Language {
  readonly name: string;
  readonly parse: typeof parseEnglish;
  readonly parseCivil?: (
    text: string,
    reference: TaskInputReference,
  ) => ReturnType<typeof parseEnglish>;
  readonly clockTokens?: ClockTokens;
  readonly vaguePeriod?: RegExp;
  readonly clockPeriod?: RegExp;
  readonly dateCue?: RegExp;
  readonly invalidDate?: (text: string) => boolean;
  readonly negation?: RegExp;
  readonly rangeContinuation?: RegExp;
  readonly adjacentScript?: RegExp;
  readonly linkedHour?: (before: string, after: string) => boolean;
  readonly recurrence: RecurrenceInputLocale;
  readonly chronoLocale?: string;
  readonly hostLocales?: readonly string[];
  readonly legacyOffline?: boolean;
  readonly datePriority?: number;
  /** Opt into the existing calendar-week rules instead of Chrono's inferred day. */
  readonly calendarWeekdays?: boolean;
  readonly weekdayCue?: RegExp;
}

// Declaration order is the order in General. Only these static imports ship as executable code.
const definitions = {
  en: {
    name: 'English',
    parse: parseEnglish,
    dateCue: /(?:^|\s)(?:on |at[^\S\r\n]+)$/iu,
    negation: /(?:^|\s)(?:not|never|no)\s+$/iu,
    linkedHour: (before, after) =>
      /(?:^|\s)(?:at|from|or)\s+\d{1,2}(?:\s*(?:[-–—,]|to|until|or|and))?\s*(?:at\s+)?$/iu.test(
        before,
      ) || /^\s*(?:or|to|until|and|at|from)\s+(?:at\s+)?\d{1,2}(?![\p{L}\p{N}_])/iu.test(after),
    recurrence: englishRecurrenceInput,
    calendarWeekdays: true,
  },
  ru: {
    name: 'Русский',
    parse: parseRussian,
    clockPeriod: /^[^\S\r\n]+(?:утра|утром|дня|дн[её]м|вечера|вечером|ночи|ночью)(?!\p{L})/iu,
    dateCue: /(?:^|\s)(?:(?:на|к|до) |во?[^\S\r\n]+)$/iu,
    weekdayCue: /(?:^|\s)(?:во?|к|до|следующ\p{L}*|прошл\p{L}*)\s/iu,
    negation: /(?:^|\s)не\s+$/iu,
    linkedHour: (before, after) =>
      /(?:^|\s)(?:в|с|или)\s+\d{1,2}(?:\s*(?:[-–—,]|до|по|или|и))?\s*(?:в\s+)?$/iu.test(before) ||
      /^\s*(?:или|до|по|и|в|с)\s+(?:в\s+)?\d{1,2}(?![\p{L}\p{N}_])/iu.test(after),
    recurrence: russianRecurrenceInput,
    legacyOffline: true,
    calendarWeekdays: true,
    datePriority: -1,
  },
  zh: {
    name: '简体中文',
    parse: parseChinese,
    parseCivil(text, reference) {
      if (!/\p{Script=Han}/u.test(text)) return [];
      // The Hans parser reads host-local fields and treats tomorrow differently before 2am.
      const noon = new Date(`${reference.localDate}T12:00:00`);
      return parseChinese(text, noon).filter((result) => /\p{Script=Han}/u.test(result.text));
    },
    clockTokens: chineseClockTokens,
    invalidDate: invalidChineseDate,
    adjacentScript: /\p{Script=Han}/u,
    rangeContinuation:
      /^\s*(?:到|至|[-–—])\s*(?:\d{4}年)?(?:[一二三四五六七八九十〇零\d]{1,2}月)?[一二三四五六七八九十〇零\d]{1,3}[日号]/u,
    vaguePeriod: CHINESE_PERIOD,
    recurrence: chineseRecurrenceInput,
    chronoLocale: 'zh/hans',
    calendarWeekdays: true,
    hostLocales: ['zh', 'zh-hans', 'zh-cn', 'zh-sg', 'zh-hans-cn', 'zh-hans-sg'],
  },
} satisfies Record<string, Language>;

export type LocaleId = keyof typeof definitions;
export const languageRegistry: Readonly<Record<LocaleId, Language>> = definitions;

export function isLocaleId(value: unknown): value is LocaleId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(languageRegistry, value);
}

export const localeIds: readonly LocaleId[] = Object.keys(languageRegistry).filter(isLocaleId);
export const chronoLocales = localeIds.map((id) => languageRegistry[id].chronoLocale ?? id);
export const legacyRecognition: readonly LocaleId[] = localeIds.filter(
  (id) => id === 'en' || languageRegistry[id].legacyOffline === true,
);

export function resolveLocale(host: string): LocaleId {
  const tag = host.toLowerCase().replaceAll('_', '-');
  const base = tag.replace(/-[a-z]{2}$/u, '');
  return (
    localeIds.find(
      (id) => languageRegistry[id].hostLocales?.includes(tag) ?? (tag === id || base === id),
    ) ?? 'en'
  );
}

export interface TaskInputLanguages {
  readonly languages: ReadonlyArray<{
    readonly locale: LocaleId;
    readonly dates?: InputVocabulary;
    readonly recurrence?: InputVocabulary;
  }>;
}

export function activeInputLocales(input?: TaskInputLanguages): readonly LocaleId[] {
  if (input === undefined) return legacyRecognition;
  return localeIds.filter(
    (id) => id === 'en' || input.languages.some((language) => language.locale === id),
  );
}
