import { chineseClockPrefix } from './chineseClockInput.ts';
import { englishOrdinal, type RecurrenceInputLocale } from './RecurrenceInputLocale.ts';

const UNITS: Readonly<Record<string, string>> = {
  天: 'day',
  日: 'day',
  周: 'week',
  星期: 'week',
  月: 'month',
  年: 'year',
};

function chineseRule(text: string): string | undefined {
  const monthly = /^每个?月(\d{1,2})[日号]$/u.exec(text);
  if (monthly !== null) {
    const ordinal = englishOrdinal(monthly[1] ?? '');
    return ordinal === undefined ? undefined : `every month on the ${ordinal}`;
  }
  const interval = /^每隔?([1-9]\d*)个?(天|日|周|星期|月|年)$/u.exec(text);
  if (interval === null) return undefined;
  const unit = UNITS[interval[2] ?? ''];
  if (unit === undefined) return undefined;
  return interval[1] === '1' ? `every ${unit}` : `every ${interval[1]} ${unit}s`;
}

/** Simple phrases and weekday names come from the pack. Only grammar lives here. */
export const chineseRecurrenceInput: RecurrenceInputLocale = {
  id: 'zh',
  starts: (text) =>
    [...text.matchAll(/每(?=隔|\d|个?(?:天|日|周|星期|月|年|工作日))/gu)].map(
      (match) => match.index,
    ),
  toEnglish: chineseRule,
  isContinuation: (tail) =>
    /^(?:[第首末底初的]|最后|最初|倒数|[上中下]旬)/u.test(tail) ||
    /^(?:[到至和或、除不仅只从次周一二三四五六七八九十]|截[至止]|开始|结束|[以之][前后]|星期)/u.test(
      tail,
    ),
  hasLeadingRestriction: (prefix) =>
    /(?:不是|并非|不要|不能|从不|仅限|只在|除了?|截止|直到)$/u.test(prefix),
  clockCues: [],
  clockPrefix: chineseClockPrefix,
};
