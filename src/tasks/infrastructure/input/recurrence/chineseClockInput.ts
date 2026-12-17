import {
  type ClockInput,
  type ClockToken,
  type ClockTokens,
  hasAmountUnit,
  MERIDIEM,
} from '../../../domain/taskInputClock.ts';
import { isCalendarDay } from '../../../domain/valueObjects.ts';

const CHINESE_CLOCK = /[零〇一二两三四五六七八九十\d]{1,3}[点时]|\d{1,2}[:：]\d{2}/gu;
const CHINESE_MINUTES = /^(?:[半整]|[零〇一二三四五六七八九十\d]{1,3}分?)/u;
export const CHINESE_PERIOD = /(?:上午|下午|早上|晚上|中午|凌晨|夜晚)$/u;

function chineseClockSuffix(clock: string, tail: string): string {
  const pattern = /[点时]$/u.test(clock) ? CHINESE_MINUTES : MERIDIEM;
  return pattern.exec(tail)?.[0] ?? '';
}

const CALENDAR_DATE = /(?:(\d{4})年)?(\d{1,2})月(\d{1,2})[日号]/gu;

function validDate(date: RegExpExecArray): boolean {
  const year = date[1] === undefined ? undefined : Number(date[1]);
  return isCalendarDay(year, Number(date[2]), Number(date[3]));
}

// Do not let an invalid date donate its month to the preceding clock.
export function invalidChineseDate(text: string): boolean {
  return [...text.matchAll(CALENDAR_DATE)].some((date) => !validDate(date));
}

// Recurrence only skips a leading schedule to inspect its continuation.
// An invalid calendar token must stay visible to the numeric continuation guard.
function calendarSuffix(tail: string): number | undefined {
  const trimmed = tail.trimStart();
  const date = trimmed.matchAll(CALENDAR_DATE).next().value;
  if (date?.index !== 0) return undefined;
  return validDate(date) ? tail.length - trimmed.length + date[0].length : 0;
}

export function chineseClockPrefix(source: string): number | undefined {
  const period = /^(?:[上下中]午|早上|晚上|凌晨|夜晚)/u.exec(source)?.[0] ?? '';
  const clock = source.slice(period.length).matchAll(CHINESE_CLOCK).next().value;
  if (clock?.index !== 0) return undefined;
  const end = period.length + clock[0].length;
  const tail = source.slice(end);
  const date = calendarSuffix(tail);
  if (date !== undefined) return end + date;
  const minutes = chineseClockSuffix(clock[0], tail);
  return end + minutes.length + (calendarSuffix(tail.slice(minutes.length)) ?? 0);
}
// 点 is also a decimal separator. A trailing unit distinguishes 二点五公斤 from 二点五分.
function decimalQuantity(text: string, match: RegExpExecArray, source: string): boolean {
  if (!match[0].endsWith('点') || !source.startsWith(match[0])) return false;
  if (source.length === match[0].length || /[分半整]$/u.test(source)) return false;
  const tail = text.slice(match.index + source.length).trimStart();
  return (
    /^(?:[斤克吨升米度元块]|公斤|公里|公升|千克|毫升|[千厘毫]米|小时)/u.test(tail) ||
    hasAmountUnit(tail.split(/\p{Script=Han}/u, 1)[0] ?? '')
  );
}
// A bare numeral followed by 点 inside prose can count items, as in 总结三点建议.
// Keep it literal unless a calendar expression or a time cue gives it a clock reading.
function ambiguousChineseNumber(text: string, match: RegExpExecArray, source: string): boolean {
  if (decimalQuantity(text, match, source)) return true;
  if (source !== match[0] || !source.endsWith('点')) return false;
  const before = text.slice(0, match.index);
  if (/(?:[天日号在于]|(?:周|星期|礼拜)[一二三四五六])$/u.test(before)) return false;
  const after = text[match.index + source.length] ?? '';
  return source === '一点' || (/\p{Script=Han}$/u.test(before) && /\p{Script=Han}/u.test(after));
}
function chineseClock(input: ClockInput, match: RegExpExecArray): ClockToken | undefined {
  const { masked: text, original, startsDate } = input;
  const preceding = text.slice(Math.max(0, match.index - 2), match.index);
  const period = CHINESE_PERIOD.exec(preceding)?.[0] ?? '';
  const end = match.index + match[0].length;
  const minutes = chineseClockSuffix(match[0], text.slice(end));
  // An unmarked minute can be the start of the next date, as in 下午3点8月12日.
  const suffix = minutes.length > 0 && startsDate(text.slice(end)) ? '' : minutes;
  const range = { from: match.index - period.length, to: end + suffix.length };
  if (!/\p{Script=Han}/u.test(original.slice(Math.max(0, range.from - 1), range.to + 1)))
    return undefined;
  // 明晚 carries both a day and PM. Keep it in the date pass, but read it for the clock too.
  const cue = /[今明昨后前][早晚]$/u.test(preceding) ? preceding : period;
  const source = cue + match[0] + suffix;
  if (ambiguousChineseNumber(text, match, source)) return undefined;
  if (/[a-z_]/iu.test(text[range.to] ?? '')) return undefined;
  return { range, source };
}

export const chineseClockTokens: ClockTokens = (input) => {
  if (!/\p{Script=Han}/u.test(input.original)) return [];
  // In 周一九点 the first numeral belongs to the weekday, not the clock.
  const source = input.masked.replace(/(?:周|星期|礼拜)[一二三四五六]/gu, (word) =>
    ' '.repeat(word.length),
  );
  const tokens: ClockToken[] = [];
  for (const match of source.matchAll(CHINESE_CLOCK)) {
    const token = chineseClock(input, match);
    if (token !== undefined) tokens.push(token);
  }
  return tokens;
};
