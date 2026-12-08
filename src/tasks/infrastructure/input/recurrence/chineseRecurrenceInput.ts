import {
  englishOrdinal,
  normalizeRecurrencePhrase,
  recurrenceHead,
  recurrenceStarts,
  type RecurrenceInputLocale,
} from './RecurrenceInputLocale';

const UNITS: Readonly<Record<string, string>> = {
  天: 'day',
  日: 'day',
  周: 'week',
  星期: 'week',
  月: 'month',
  年: 'year',
};
const DAYS: Readonly<Record<string, string>> = {
  周一: 'Monday',
  星期二: 'Tuesday',
  周二: 'Tuesday',
  星期一: 'Monday',
  周三: 'Wednesday',
  星期三: 'Wednesday',
  周四: 'Thursday',
  星期四: 'Thursday',
  周五: 'Friday',
  星期五: 'Friday',
  周六: 'Saturday',
  星期六: 'Saturday',
  周日: 'Sunday',
  星期日: 'Sunday',
  星期天: 'Sunday',
};
const MONTHS: Readonly<Record<string, string>> = {
  '1月': 'January',
  一月: 'January',
  '2月': 'February',
  二月: 'February',
  '3月': 'March',
  三月: 'March',
  '4月': 'April',
  四月: 'April',
  '5月': 'May',
  五月: 'May',
  '6月': 'June',
  六月: 'June',
  '7月': 'July',
  七月: 'July',
  '8月': 'August',
  八月: 'August',
  '9月': 'September',
  九月: 'September',
  '10月': 'October',
  十月: 'October',
  '11月': 'November',
  十一月: 'November',
  '12月': 'December',
  十二月: 'December',
};
const ORDINALS: Readonly<Record<string, string>> = {
  第一: '1st',
  第二: '2nd',
  第三: '3rd',
  第四: '4th',
  第五: '5th',
  最后: 'last',
  最后一个: 'last',
};
const ALIASES: Readonly<Record<string, string>> = {
  每天: 'every day',
  每日: 'every day',
  每周: 'every week',
  每星期: 'every week',
  每月: 'every month',
  每年: 'every year',
  每个工作日: 'every weekday',
  每个工作天: 'every weekday',
  每个周末: 'every week on Saturday, Sunday',
  每隔一天: 'every 2 days',
  每两天: 'every 2 days',
};
const CONTINUATIONS = new Set([
  '在',
  '从',
  '到',
  '至',
  '除了',
  '不包括',
  '仅',
  '只',
  '不',
  '和',
  '或',
  '与',
  '及',
  '后',
  '前',
  '号',
  '日',
  '完成',
  '完成后',
  '完成时',
  ...Object.keys(DAYS),
  ...Object.keys(MONTHS),
  ...Object.keys(ORDINALS),
  '每',
  '每天',
  '每日',
  '每周',
  '每星期',
  '每月',
  '每年',
  '个',
]);

function translatedList(
  text: string,
  item: (value: string) => string | undefined,
): string | undefined {
  const values = text.split(/[,，、]\s*|和|与|及/u).map((part) => item(part.trim()));
  return values.length > 0 && values.every((value) => value !== undefined)
    ? values.join(', ')
    : undefined;
}

function dayToken(value: string): string | undefined {
  return DAYS[value] ?? DAYS[`周${value}`] ?? DAYS[`星期${value}`];
}

function weekdayList(text: string): string | undefined {
  return translatedList(text, dayToken);
}

function monthlyDay(text: string): string | undefined {
  const match = /^(\d+)[号日]?$/u.exec(text.trim());
  if (match === null) return undefined;
  const ordinal = englishOrdinal(match[1] ?? '');
  return ordinal === undefined ? undefined : `the ${ordinal}`;
}

function annualSelector(text: string): string | undefined {
  const match =
    /^(?:(\d+)月|(一月|二月|三月|四月|五月|六月|七月|八月|九月|十月|十一月|十二月))(\d+)[号日]?$/u.exec(
      text.trim(),
    );
  if (match === null) return undefined;
  const month = MONTHS[match[1] !== undefined ? `${match[1]}月` : (match[2] ?? '')];
  const day = englishOrdinal(match[3] ?? '');
  return month === undefined || day === undefined ? undefined : `${month} ${day}`;
}

function spacedWeekdaySelector(text: string): string | undefined {
  const parts = text.trim().split(/\s+/u);
  if (parts.length !== 2) return undefined;
  const ordinal = ORDINALS[parts[0] ?? ''];
  const day = DAYS[parts[1] ?? ''];
  return ordinal === undefined || day === undefined ? undefined : `the ${ordinal} ${day}`;
}

function compactWeekdaySelector(text: string): string | undefined {
  const compact =
    /^(第[一二三四五]|最后(?:一个)?)(周[一二三四五六日]|星期[一二三四五六日天])$/u.exec(
      text.trim(),
    );
  if (compact === null) return undefined;
  const ordinal = ORDINALS[compact[1] ?? ''];
  const day = DAYS[compact[2] ?? ''];
  return ordinal === undefined || day === undefined ? undefined : `the ${ordinal} ${day}`;
}

function weekdaySelector(text: string): string | undefined {
  return spacedWeekdaySelector(text) ?? compactWeekdaySelector(text);
}

function unitSelector(unit: string, tail: string): string | undefined {
  if (unit === 'week') return weekdayList(tail);
  if (unit === 'month') return monthlyDay(tail) ?? weekdaySelector(tail);
  if (unit === 'year') return annualSelector(tail);
  return undefined;
}

function unitCount(match: RegExpExecArray): string | undefined {
  const countedTwo = match[0].startsWith('每两') || match[0].startsWith('每隔两');
  const rawCount = match[1] ?? (countedTwo ? '2' : '1');
  const count = Number(rawCount);
  return Number.isSafeInteger(count) && count >= 1 ? rawCount : undefined;
}

function unitPhrase(text: string): string | undefined {
  const match = /^每(?:隔)?(?:(\d+)|两)?(天|日|周|星期|月|年)(?:的?(.+))?$/u.exec(text);
  if (match === null) return undefined;
  const unit = UNITS[match[2] ?? ''];
  const rawCount = unitCount(match);
  if (unit === undefined || rawCount === undefined) return undefined;
  const rule = rawCount === '1' ? `every ${unit}` : `every ${rawCount} ${unit}s`;
  const tail = match[3]?.trim();
  if (tail === undefined || tail === '') return rule;
  const selector = unitSelector(unit, tail);
  return selector === undefined ? undefined : `${rule} on ${selector}`;
}

function weekdayPhrase(text: string): string | undefined {
  const match = /^每(?:个)?(.+)$/u.exec(text);
  if (match === null) return undefined;
  const list = weekdayList(match[1] ?? '');
  return list === undefined ? undefined : `every week on ${list}`;
}

function chinesePhrase(text: string): string | undefined {
  const alias = ALIASES[text];
  if (alias !== undefined) return alias;
  return unitPhrase(text) ?? weekdayPhrase(text);
}

export const chineseRecurrenceInput: RecurrenceInputLocale = {
  id: 'zh',
  starts: (text) => recurrenceStarts(text, /每/gu),
  toEnglish: (phrase) => {
    const text = normalizeRecurrencePhrase(phrase);
    const whenDone = /(?:完成后|完成时)$/u.test(text);
    const body = whenDone ? text.replace(/(?:完成后|完成时)$/u, '').trim() : text;
    const translated = chinesePhrase(body);
    if (translated === undefined) return undefined;
    return `${translated}${whenDone ? ' when done' : ''}`;
  },
  isContinuation: (tail) =>
    CONTINUATIONS.has(recurrenceHead(tail)) || /^\d/u.test(tail) || /^[号日月]/u.test(tail),
  hasLeadingRestriction: (prefix) => /不|仅|只|除了|到|至/u.test(prefix),
  clockCues: ['在'],
  weekdayAbbreviations: ['周一', '周二', '周三', '周四', '周五', '周六', '周日'],
};
