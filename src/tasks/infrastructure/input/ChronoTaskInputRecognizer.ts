import type {
  TaskInputRecognizer,
  TaskInputRecognizerRequest,
} from '../../application/TaskInputRecognizer';
import { epochDayForLocalDate } from '../../domain/commentTimestamp';
import { shiftLocalDate } from '../../domain/localDateMath';
import { matchesUnlessPreceded } from '../../domain/precedingCodePoint';
import {
  inputRangesOverlap,
  inputTextBarriers,
  maskInputRanges,
  validInputRange,
} from '../../domain/taskInputGuards';
import { inspectTaskInput } from '../../domain/taskInputInspection';
import type {
  TaskInputCandidate,
  TaskInputRange,
  TaskInputReference,
} from '../../domain/taskInputTypes';
import type { LocalDate } from '../../domain/types';
import { localDate, localTime } from '../../domain/validation';
import {
  activeInputLocales,
  languageRegistry,
  type LocaleId,
  type TaskInputLanguages,
} from './languageRegistry';

const CLOCK = /\d{1,2}(?::\d{2}(?::\d{2})?(?:[^\S\r\n]*[ap]m)?|\s?[ap]m)/giu;
const CUED_DOTTED_CLOCK = /(?:^|\s)(?:at|в)[^\S\r\n]+\d{1,2}\.\d{2}(?!\d|\.[\p{L}\p{N}_])/giu;
const MERIDIEM = /^[^\S\r\n]*[ap](?:m|\.m\.?)/iu;
const RUSSIAN_CLOCK_PERIOD =
  /^[^\S\r\n]+(?:утра|утром|дня|дн[её]м|вечера|вечером|ночи|ночью)(?!\p{L})/iu;
const CURRENCY_NAMES = new Intl.DisplayNames('en', { type: 'currency', fallback: 'none' });
const AMOUNT_UNITS = new Set([
  ...'usd eur gbp rub cad aud dollar dollars euro euros pound pounds percent each apiece per'.split(
    ' ',
  ),
  ...'руб рубль рубля рублей евро доллар доллара долларов фунт фунта фунтов процент процента процентов'.split(
    ' ',
  ),
  ...'mm cm km m mg kg g ml cl dl l oz lb lbs ft mph kmh psi hz khz mhz v mv kv w kw'.split(' '),
  ...'мм см км м мг кг г мл л дюйм дюйма дюймов фут фута футов гц кгц мгц квт вт'.split(' '),
]);
// Range detection preserves short hyphenated endpoints before signed title masking.
const RANGE_NUMERIC_OFFSET = /[+-]\d{2}:?\d{2}\d*/gu;
const NUMERIC_OFFSET = /[+-]\d+(?::\d+|[.,]\d+)?/gu;
const NUMERIC = /\d{4}-\d{2}-\d{2}|\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?/gu;

function hasAmountUnit(tail: string): boolean {
  const unit = /^[^\S\r\n]*([\p{Sc}%‰°]|\p{L}+)/u.exec(tail)?.[1];
  if (unit === undefined) return false;
  return (
    /^[\p{Sc}%‰°]$/u.test(unit) ||
    AMOUNT_UNITS.has(unit.toLowerCase()) ||
    (/^[A-Z]{3}$/u.test(unit) && CURRENCY_NAMES.of(unit) !== undefined)
  );
}

function normalizeDottedClocks(text: string, barriers: readonly TaskInputRange[]): string {
  if (!text.includes('.')) return text;
  // Change only the separator in Chrono's input so every range still indexes the authored text.
  return text.replace(CUED_DOTTED_CLOCK, (match, offset: number) => {
    const to = offset + match.length;
    const range = { from: to - match.trimStart().length, to };
    if (
      barriers.some((barrier) => inputRangesOverlap(range, barrier)) ||
      hasAmountUnit(text.slice(to))
    )
      return match;
    return match.replace('.', ':');
  });
}
function validatedDate(year: number, month: number, day: number): LocalDate | undefined {
  try {
    return localDate(
      `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    );
  } catch {
    return undefined;
  }
}
function nearestDate(
  month: number,
  day: number,
  reference: TaskInputReference,
): LocalDate | undefined {
  const first = Number(reference.localDate.slice(0, 4));
  for (let year = first; year <= first + 8; year++) {
    const date = validatedDate(year, month, day);
    if (date !== undefined && date >= reference.localDate) return date;
  }
  return undefined;
}
function ownedCue(text: string, range: TaskInputRange): TaskInputRange {
  const preceding = text.slice(0, range.from);
  const cue = /(?:^|\s)(?:(?:on|на|к|до) |(?:at|в)[^\S\r\n]+)$/iu.exec(preceding);
  return cue === null ? range : { from: range.from - cue[0].trimStart().length, to: range.to };
}
function sameRanges(a: readonly TaskInputRange[], b: readonly TaskInputRange[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
function candidate(range: TaskInputRange, fields: Partial<TaskInputCandidate>): TaskInputCandidate {
  return {
    kind: 'date-time',
    status: 'point',
    ranges: [range],
    dateRanges: [],
    timeRanges: [],
    ...fields,
  };
}
type ChronoResult = ReturnType<typeof languageRegistry.en.parse>[number];
interface LocaleResult extends Pick<ChronoResult, 'index' | 'text' | 'start'> {
  readonly end: ChronoResult['end'];
  readonly locale: LocaleId;
}
interface RelativeAlias {
  readonly word: string;
  readonly offset: number;
  readonly chinese: boolean;
}
interface DateLanguages {
  readonly ids: readonly LocaleId[];
  readonly aliases: readonly RelativeAlias[];
}
function dateLanguages(input?: TaskInputLanguages): DateLanguages {
  const aliases: RelativeAlias[] = [];
  const offsets = { yesterday: -1, today: 0, tomorrow: 1, dayAfterTomorrow: 2 };
  for (const language of input?.languages ?? []) {
    for (const [key, offset] of Object.entries(offsets)) {
      for (const word of language.dates?.[key] ?? []) {
        if (word.length === 0) continue;
        aliases.push({ word: word.toLowerCase(), offset, chinese: language.locale === 'zh' });
      }
    }
  }
  aliases.sort((a, b) => b.word.length - a.word.length);
  // Keep the original Russian-first tie breaking independent of the settings order.
  const ids = [...activeInputLocales(input)].sort(
    (a, b) => (languageRegistry[a].datePriority ?? 0) - (languageRegistry[b].datePriority ?? 0),
  );
  return { ids, aliases };
}
interface Recognition {
  readonly languages: DateLanguages;
  readonly text: string;
  readonly reference: TaskInputReference;
  readonly barriers: TaskInputRange[];
  readonly excluded: TaskInputCandidate[];
  readonly pairingTransparent: readonly TaskInputRange[];
}
function parseLocales(
  text: string,
  context: Recognition,
  fragments?: readonly TaskInputRange[],
): LocaleResult[] {
  const { reference, languages } = context;
  const ref = { instant: new Date(reference.epochMs), timezone: reference.offsetMinutes };
  // Chrono's offset refiner accepts numeric prefixes (e.g. -1234 in -123456).
  // Mask non-token fragments without making ordinary title IDs into join barriers.
  const excludedFragments = fragments ?? namedDateSafeFragments(text, context);
  const masked = maskInputRanges(text, excludedFragments);
  const parsed: LocaleResult[] = [];
  for (const locale of languages.ids) {
    if (locale === 'zh' && !/\p{Script=Han}/u.test(masked)) continue;
    const results =
      locale === 'zh'
        ? parseChinese(masked, reference)
        : languageRegistry[locale].parse(masked, ref, { forwardDate: false });
    for (const { index, text: match, start, end } of results)
      parsed.push({ locale, index, text: match, start, end });
  }
  return parsed.filter((result) => {
    const range = {
      from: result.index + result.text.length - result.text.trimStart().length,
      to: result.index + result.text.trimEnd().length,
    };
    return excludedFragments.every((fragment) => !inputRangesOverlap(fragment, range));
  });
}
function parseChinese(text: string, reference: TaskInputReference): ChronoResult[] {
  // The Hans parser reads host-local date fields and treats tomorrow differently before 2am.
  // Anchor civil days at noon, leaving exact clock interpretation to the clock pass.
  const day = new Date(`${reference.localDate}T12:00:00`);
  return languageRegistry.zh
    .parse(text, day)
    .filter((result) => /\p{Script=Han}/u.test(result.text));
}
function namedDateSafeFragments(text: string, context: Recognition): TaskInputRange[] {
  const fragments = nonTimezoneNumericRanges(text);
  const attached = (range: TaskInputRange): boolean => /\p{L}/u.test(text[range.from - 1] ?? '');
  if (!fragments.some(attached)) return fragments;
  // Calendar certainty alone also admits relative dates with signed title values appended as offsets.
  // Only a point without an extracted offset can prove that the hyphen belongs to its named date.
  // Supplying fragments makes this bounded call skip the classification pass.
  const points = parseLocales(
    text,
    context,
    nonTimezoneNumericRanges(text, RANGE_NUMERIC_OFFSET),
  ).filter(
    (result) =>
      result.end == null &&
      result.start.isCertain('month') &&
      result.start.isCertain('day') &&
      !result.start.isCertain('timezoneOffset'),
  );
  return fragments.filter(
    (fragment) =>
      !(
        attached(fragment) &&
        points.some(
          (point) => point.index <= fragment.from && fragment.to <= point.index + point.text.length,
        )
      ),
  );
}
function clockTitleColon(text: string, from: number, clock: string): boolean {
  if (!exactClock(clock) || text[from + clock.length] !== ':') return false;
  const tail = text.slice(from + clock.length + 1);
  return /^[^\S\r\n]*(?:[^\d:\s]|$)/u.test(tail);
}
function invalidClockToken(text: string): boolean {
  return [...text.matchAll(/[0-9:]+/gu)].some((match) => {
    const source = match[0];
    if (!source.includes(':') || !/\d/u.test(source) || exactClock(source)) return false;
    return !source.endsWith(':') || !clockTitleColon(text, match.index, source.slice(0, -1));
  });
}
function timeExclusion(text: string): TaskInputCandidate['reason'] | undefined {
  if (invalidClockToken(text)) return 'invalid-time';
  if (/\d{1,2}:\d{2}\s+(?:in the (?:morning|afternoon|evening)|at night)\b/iu.test(text))
    return 'vague-time';
  if (/(?:about|around|approximately|примерно|около)\s+(?:(?:at|в)\s+)?\d/iu.test(text))
    return 'vague-time';
  if (
    /\b(?:in|within)\s+\d+\s+(?:hours?|minutes?)\b/iu.test(text) ||
    /через\s+\d+\s+(?:час\p{L}*|минут\p{L}*)/iu.test(text)
  )
    return 'vague-time';
  if (
    /\d{1,2}:\d{2}\s*(?:до|to|until|-|–)\s*\d/iu.test(text) ||
    /(?:from|с)\s+\d{1,2}(?::\d{2})?\s+(?:до|to)/iu.test(text)
  )
    return 'range';
  return undefined;
}
function isNumericTimezone(text: string, from: number, token: string): boolean {
  if (!/^[+-]\d{2}:?\d{2}$/u.test(token)) return false;
  const end = from + token.length;
  if (/^(?:[\p{L}\p{N}_:+/-]|\.\d)/u.test(text.slice(end, end + 2))) return false;
  if (!/[\p{L}\p{N}_:./+-]/u.test(text[from - 1] ?? '')) return true;
  // An attached offset may follow a real clock, but never an identifier/year fragment.
  const clock = /(?:^|[^\p{L}\p{N}_:./+-])(\d{1,2}:\d{2}(?:\s?[ap]m)?|\d{1,2}\s?[ap]m)$/iu.exec(
    text.slice(Math.max(0, from - 12), from),
  );
  return clock !== null && exactClock(clock[1] ?? '');
}
function nonTimezoneNumericRanges(text: string, pattern = NUMERIC_OFFSET): TaskInputRange[] {
  return [...text.matchAll(pattern)]
    .filter((match) => !isNumericTimezone(text, match.index, match[0]))
    .map((match) => ({ from: match.index, to: match.index + match[0].length }));
}
function hasNumericTimezone(text: string): boolean {
  return [...text.matchAll(NUMERIC_OFFSET)].some((match) =>
    isNumericTimezone(text, match.index, match[0]),
  );
}
function negatedAlias(text: string, aliases: readonly RelativeAlias[]): boolean {
  const match = /(?:^|\s)(?:не|not|never|no)\s+(.+)/iu.exec(text);
  if (match === null) return false;
  const tail = match[1]?.toLowerCase() ?? '';
  return aliases.some((alias) => tail.startsWith(alias.word));
}
// Chrono gives AM/PM precedence over a Chinese period. Preserve both on disagreement.
function conflictingClockCues(text: string): boolean {
  for (const clock of text.matchAll(/\d{1,2}[:：]\d{2}/gu)) {
    const suffix = MERIDIEM.exec(text.slice(clock.index + clock[0].length));
    if (suffix === null) continue;
    const prefix = text.slice(0, clock.index).trimEnd();
    const conflict = /^p/iu.test(suffix[0].trimStart())
      ? /(?:上午|早上|凌晨|[今明昨后前]早)$/u
      : /(?:下午|晚上|夜晚|[今明昨后前]晚)$/u;
    if (conflict.test(prefix)) return true;
  }
  return false;
}
function languageExclusion(
  text: string,
  languages: DateLanguages,
): TaskInputCandidate['reason'] | undefined {
  if (negatedAlias(text, languages.aliases)) return 'negation';
  if (!languages.ids.includes('zh')) return undefined;
  if (conflictingClockCues(text)) return 'invalid-time';
  if (/(?:不是|并非|不要|别在|不在|不去|从不)/u.test(text)) return 'negation';
  if (/(?:2[4-9]|[3-9]\d|\d{3})[点时]|[点时][6-9]\d分/u.test(text)) return 'invalid-time';
  return undefined;
}
function exclusion(
  text: string,
  languages: DateLanguages,
): TaskInputCandidate['reason'] | undefined {
  if (
    matchesUnlessPreceded(/(?:кажд|every\b|daily\b|weekly\b)/giu, text, (previous) =>
      /[\p{L}\p{N}_./#-]/u.test(previous),
    ).length > 0
  )
    return 'recurrence';
  if (
    /(?:^|\s)(?:не|not|never|no)\s+(?:завтра|сегодня|послезавтра|tomorrow|today|next|on|at|в\s+\d{1,2}:\d{2})/iu.test(
      text,
    )
  )
    return 'negation';
  if (
    /\b(?:UTC|GMT|CET|CEST|PST|PDT|EST|EDT|JST|MSK)\b/iu.test(text) ||
    /(?:^|\s)мск(?!\p{L})/iu.test(text) ||
    hasMoscowClockZone(text) ||
    hasNumericTimezone(text)
  )
    return 'timezone';
  const excluded = languageExclusion(text, languages);
  if (excluded !== undefined) return excluded;
  if (hasLinkedClocks(text)) return 'range';
  return timeExclusion(maskInputRanges(text, nonTimezoneNumericRanges(text)));
}

function hasMoscowClockZone(text: string): boolean {
  if (!/моск/iu.test(text)) return false;
  for (const clock of text.matchAll(CLOCK)) {
    const tail = text.slice(clock.index + clock[0].length);
    if (
      /^\s+по\s+(?:москве|московскому\s+времени)(?!\p{L})/iu.test(
        tail.slice(clockPeriodLength(tail)),
      )
    )
      return true;
  }
  return false;
}

// A connector can give the second clock its meaning even when it has no cue of its own.
function hasLinkedClocks(text: string): boolean {
  if (!text.includes(':')) return false;
  let previous: RegExpExecArray | undefined;
  for (const clock of text.matchAll(/\d{1,2}[:.]\d{2}/gu)) {
    if (previous !== undefined && (previous[0].includes(':') || clock[0].includes(':'))) {
      const gap = text.slice(previous.index + previous[0].length, clock.index);
      const connector = gap.slice(clockPeriodLength(gap)).trim();
      if (/^(?:[-–—]|to|until|до|or|или|and|и)(?:\s*(?:at|в))?$/iu.test(connector)) return true;
    }
    previous = clock;
  }
  return false;
}
function excludeExpressions(context: Recognition): void {
  const masked = maskInputRanges(context.text, context.barriers);
  for (const match of masked.matchAll(/[^!?;\n]+/gu)) {
    const reason = exclusion(match[0], context.languages);
    if (reason === undefined) continue;
    const range = { from: match.index, to: match.index + match[0].length };
    context.excluded.push(
      candidate(range, { status: reason === 'range' ? 'range' : 'unsupported', reason }),
    );
    context.barriers.push(range);
  }
}
function excludeRanges(context: Recognition): void {
  const masked = maskInputRanges(context.text, context.barriers);
  for (const result of parseLocales(
    masked,
    context,
    nonTimezoneNumericRanges(masked, RANGE_NUMERIC_OFFSET),
  )) {
    if (result.end == null) continue;
    const range = { from: result.index, to: result.index + result.text.length };
    context.excluded.push(candidate(range, { status: 'range', reason: 'range' }));
    context.barriers.push(range);
  }
}
function clockPeriodLength(tail: string): number {
  return (MERIDIEM.exec(tail) ?? RUSSIAN_CLOCK_PERIOD.exec(tail))?.[0].length ?? 0;
}
function exactClock(source: string): boolean {
  const withoutCue = source.replace(/^(?:at|в)\s+/iu, '');
  if (/^(?:[01]?\d|2[0-3]):[0-5]\d$/u.test(withoutCue)) return true;
  const clock = /^(?:1[0-2]|0?[1-9])(?::[0-5]\d)?/u.exec(withoutCue);
  if (clock === null) return false;
  const tail = withoutCue.slice(clock[0].length);
  return tail.length > 0 && clockPeriodLength(tail) === tail.length;
}
function clockWordEdge(text: string, range: TaskInputRange): boolean {
  return (
    /[\p{L}\p{N}_:]/u.test(text[range.from - 1] ?? '') ||
    (/[\p{L}\p{N}_:]/u.test(text[range.to] ?? '') &&
      !clockTitleColon(text, range.from, text.slice(range.from, range.to)))
  );
}
function clockWithCue(context: Recognition, range: TaskInputRange): TaskInputRange {
  // Only extend a bare clock. A cue already owned by the date grammar stays intact.
  if (!/\d/u.test(context.text[range.from] ?? '')) return range;
  const head = /(?:^|\s)(\p{L}+)[^\S\r\n]+$/u.exec(context.text.slice(0, range.from));
  const cue = head?.[1]?.toLowerCase();
  if (head === null || cue === undefined) return range;
  if (!context.languages.ids.some((id) => languageRegistry[id].recurrence.clockCues.includes(cue)))
    return range;
  const owned = { from: range.from - head[0].trimStart().length, to: range.to };
  return context.barriers.some((barrier) => inputRangesOverlap(owned, barrier)) ? range : owned;
}
function recognizedClock(context: Recognition, range: TaskInputRange): TaskInputCandidate {
  if (clockWordEdge(context.text, range))
    return candidate(range, { status: 'unsupported', reason: 'content' });
  const source = context.text.slice(range.from, range.to);
  if (!context.languages.ids.includes('ru') && /\p{Script=Cyrillic}/u.test(source))
    return candidate(range, { status: 'unsupported', reason: 'content' });
  const value = parseLocales(source, context).find(
    (result) =>
      result.start.isCertain('hour') && result.index + result.text.length === source.length,
  );
  if (value === undefined || !exactClock(source)) return clockCandidate(range);
  return clockCandidate(clockWithCue(context, range), value);
}
function clockCandidate(
  range: TaskInputRange,
  value?: Pick<ChronoResult, 'start'>,
): TaskInputCandidate {
  const hour = value?.start.get('hour'),
    minute = value?.start.get('minute');
  if (hour == null || hour >= 24 || minute == null)
    return candidate(range, { status: 'unsupported', reason: 'invalid-time' });
  const time = localTime(`${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`);
  return candidate(range, { time, timeRanges: [range] });
}
const CHINESE_CLOCK = /[零〇一二两三四五六七八九十\d]{1,3}[点时]|\d{1,2}[:：]\d{2}/gu;
const CHINESE_MINUTES = /^(?:[半整]|[零〇一二三四五六七八九十\d]{1,3}分?)/u;
const CHINESE_PERIOD = /(?:上午|下午|早上|晚上|中午|凌晨|夜晚)$/u;

function chineseClockSuffix(text: string, match: RegExpExecArray): string {
  const pattern = /[点时]$/u.test(match[0]) ? CHINESE_MINUTES : MERIDIEM;
  return pattern.exec(text.slice(match.index + match[0].length))?.[0] ?? '';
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
function chineseClock(
  text: string,
  match: RegExpExecArray,
  context: Recognition,
): TaskInputCandidate | undefined {
  const preceding = text.slice(Math.max(0, match.index - 2), match.index);
  const period = CHINESE_PERIOD.exec(preceding)?.[0] ?? '';
  const end = match.index + match[0].length;
  const suffix = chineseClockSuffix(text, match);
  const range = { from: match.index - period.length, to: end + suffix.length };
  if (!/\p{Script=Han}/u.test(context.text.slice(Math.max(0, range.from - 1), range.to + 1)))
    return undefined;
  // 明晚 carries both a day and PM. Keep it in the date pass, but read it for the clock too.
  const cue = /[今明昨后前][早晚]$/u.test(preceding) ? preceding : period;
  const source = cue + match[0] + suffix;
  if (ambiguousChineseNumber(text, match, source)) return undefined;
  if (/[a-z_]/iu.test(text[range.to] ?? '')) return undefined;
  const result = languageRegistry.zh.parse(source, new Date(context.reference.epochMs))[0];
  return clockCandidate(range, result?.text === source ? result : undefined);
}
function chineseClocks(context: Recognition, text: string): TaskInputCandidate[] {
  const clocks: TaskInputCandidate[] = [];
  if (!context.languages.ids.includes('zh') || !/\p{Script=Han}/u.test(context.text)) return clocks;
  // In 周一九点 the first numeral belongs to the weekday, not the clock.
  const source = text.replace(/(?:周|星期|礼拜)[一二三四五六]/gu, (word) =>
    ' '.repeat(word.length),
  );
  for (const match of source.matchAll(CHINESE_CLOCK)) {
    const clock = chineseClock(text, match, context);
    if (clock === undefined) continue;
    if (clock.status === 'point') clocks.push(clock);
    else {
      context.excluded.push(clock);
      context.barriers.push(...clock.ranges);
    }
  }
  return clocks;
}
function recognizeClocks(context: Recognition): TaskInputCandidate[] {
  const source = maskInputRanges(context.text, [
      ...context.barriers,
      ...nonTimezoneNumericRanges(context.text),
    ]),
    clocks = chineseClocks(context, source);
  const masked =
    clocks.length === 0
      ? source
      : maskInputRanges(
          source,
          clocks.flatMap((clock) => clock.ranges),
        );
  for (const match of masked.matchAll(CLOCK)) {
    const numericEnd = match.index + match[0].length;
    const end = /\d$/u.test(match[0])
      ? numericEnd + clockPeriodLength(masked.slice(numericEnd))
      : numericEnd;
    // Capture unsupported identifier/path suffixes before validating the whole clock atom.
    const extension = /^[\p{L}\p{N}_/+-]+(?:[.:][\p{L}\p{N}_/+-]+)*/u.exec(context.text.slice(end));
    const range = ownedCue(context.text, {
      from: match.index,
      to: end + (extension?.[0].length ?? 0),
    });
    if (context.barriers.some((barrier) => inputRangesOverlap(range, barrier))) continue;
    const result = recognizedClock(context, range);
    if (result.status === 'point') clocks.push(result);
    else {
      context.excluded.push(result);
      context.barriers.push(range);
    }
  }
  return clocks;
}
function numericDate(
  context: Recognition,
  range: TaskInputRange,
): { date?: LocalDate | undefined; yearExplicit: boolean } {
  const raw = context.text.slice(range.from, range.to),
    iso = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(raw),
    dot = /^(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?$/u.exec(raw);
  if (iso !== null)
    return {
      date: validatedDate(Number(iso[1]), Number(iso[2]), Number(iso[3])),
      yearExplicit: true,
    };
  if (dot === null) return { yearExplicit: false };
  if (dot[3] !== undefined)
    return {
      date: validatedDate(Number(dot[3]), Number(dot[2]), Number(dot[1])),
      yearExplicit: true,
    };
  if (
    !context.languages.ids.includes('ru') ||
    !/(?:^|\s)(?:на|к|до) $/iu.test(context.text.slice(0, range.from))
  )
    return { yearExplicit: false };
  return {
    date: nearestDate(Number(dot[2]), Number(dot[1]), context.reference),
    yearExplicit: false,
  };
}
function recognizedNumeric(context: Recognition, range: TaskInputRange): TaskInputCandidate {
  const { date, yearExplicit } = numericDate(context, range);
  const badEdge =
    /[\p{L}\p{N}./-]/u.test(context.text[range.from - 1] ?? '') ||
    /[\p{L}\p{N}./-]/u.test(context.text[range.to] ?? '');
  if (date === undefined || badEdge)
    return candidate(range, { status: 'unsupported', reason: 'numeric' });
  const owned = ownedCue(context.text, range);
  if (contentDate(context.text, owned))
    return candidate(owned, { status: 'unsupported', reason: 'content' });
  return candidate(owned, { date, dateRanges: [owned], yearExplicit, dateOrigin: 'named' });
}
function recognizeNumeric(context: Recognition): TaskInputCandidate[] {
  const masked = maskInputRanges(context.text, context.barriers),
    fragments = nonTimezoneNumericRanges(context.text),
    numeric: TaskInputCandidate[] = [];
  for (const match of masked.matchAll(NUMERIC)) {
    const range = { from: match.index, to: match.index + match[0].length };
    // ISO date hyphens belong to the canonical numeric-date grammar, not signed title tokens.
    if (
      !/^\d{4}-\d{2}-\d{2}$/u.test(match[0]) &&
      fragments.some((fragment) => inputRangesOverlap(fragment, range))
    )
      continue;
    const result = recognizedNumeric(context, range);
    if (result.status === 'point') numeric.push(result);
    else context.excluded.push(result);
    context.barriers.push(...result.ranges);
  }
  return numeric;
}
function leapResults(text: string, context: Recognition): LocaleResult[] {
  // Chrono drops an annual February 29 in non-leap reference years. Only an uncertain-year
  // February 29 can use this second locale pass; all actual values use the frozen civil reference.
  const leapReference = {
    ...context.reference,
    epochMs: Date.UTC(2028, 1, 29) - context.reference.offsetMinutes * 60_000,
    localDate: localDate('2028-02-29'),
  };
  return parseLocales(text, { ...context, reference: leapReference }).filter(
    (result) =>
      !result.start.isCertain('year') &&
      result.start.get('month') === 2 &&
      result.start.get('day') === 29 &&
      result.end == null,
  );
}
function dateResults(text: string, context: Recognition): LocaleResult[] {
  const results = parseLocales(text, context);
  for (const result of leapResults(text, context))
    if (!results.some((old) => old.index === result.index && old.text === result.text))
      results.push(result);
  return results;
}
function contentDate(text: string, range: TaskInputRange): boolean {
  return (
    /(?:за|от|report for|dated)\s*$/iu.test(text.slice(0, range.from)) ||
    /^today['’]s\b/iu.test(text.slice(range.from, range.to)) ||
    /^['’]s\s+report\b/iu.test(text.slice(range.to))
  );
}
function weekdayDelta(slice: string, today: number, target: number): number {
  if (/^上/u.test(slice)) return target - today - 7;
  if (/^这/u.test(slice)) return target - today;
  if (/next|следующ|^下/iu.test(slice)) return 7 - today + target;
  if (/last|прошл/iu.test(slice)) {
    const delta = target - today;
    return delta < 0 ? delta : delta - 7;
  }
  return (target - today + 7) % 7;
}
function weekdayDate(
  result: LocaleResult,
  slice: string,
  weekday: number,
  reference: TaskInputReference,
): LocalDate | undefined {
  if (languageRegistry[result.locale].calendarWeekdays !== true) {
    const year = result.start.get('year'),
      month = result.start.get('month'),
      day = result.start.get('day');
    if (year === null || month === null || day === null) return undefined;
    return validatedDate(year, month, day);
  }
  if (/[а-яё]/iu.test(slice) && !/(?:^|\s)(?:в|к|до|следующ\p{L}*|прошл\p{L}*)\s/iu.test(slice))
    return undefined;
  const today = (((epochDayForLocalDate(reference.localDate) + 3) % 7) + 7) % 7,
    target = (weekday + 6) % 7;
  return shiftLocalDate(reference.localDate, weekdayDelta(slice, today, target));
}
function isWeekday(result: LocaleResult, slice: string): boolean {
  return (
    result.start.isCertain('weekday') &&
    (!result.start.isCertain('day') || /周|星期|礼拜/u.test(slice))
  );
}
function dateValue(
  result: LocaleResult,
  slice: string,
  reference: TaskInputReference,
): { date?: LocalDate | undefined; origin: NonNullable<TaskInputCandidate['dateOrigin']> } {
  const start = result.start,
    weekday = start.get('weekday');
  if (weekday !== null && isWeekday(result, slice))
    return { date: weekdayDate(result, slice, weekday, reference), origin: 'weekday' };
  const year = start.get('year'),
    month = start.get('month'),
    day = start.get('day');
  if (year === null || month === null || day === null) return { origin: 'named' };
  const relative =
    /tomorrow|today|yesterday|ago|from now|завтра|сегодня|вчера|через|назад|[昨今明后前][日天早晚]|天[前后]/iu.test(
      slice,
    );
  return {
    date:
      relative || start.isCertain('year')
        ? validatedDate(year, month, day)
        : nearestDate(month, day, reference),
    origin: relative ? 'relative' : 'named',
  };
}
function vagueDay(
  context: Recognition,
  result: LocaleResult,
  range: TaskInputRange,
  value: { date: LocalDate; origin: NonNullable<TaskInputCandidate['dateOrigin']> },
): TaskInputCandidate {
  const tail = /^\s+(?:утром|вечером|днём|ночью|morning|evening|afternoon|night)(?:\s|$)/iu.exec(
    context.text.slice(range.to),
  );
  const vague =
    tail !== null ||
    CHINESE_PERIOD.test(context.text.slice(range.from, range.to)) ||
    /(?:утром|вечером|днём|ночью|morning|evening|afternoon|night)/iu.test(
      context.text.slice(range.from, range.to),
    );
  const owned =
    tail === null ? range : { from: range.from, to: range.to + tail[0].trimEnd().length };
  return candidate(owned, {
    date: value.date,
    dateRanges: [owned],
    dateOrigin: value.origin,
    yearExplicit: value.origin === 'named' && result.start.isCertain('year'),
    status: vague ? 'partial' : 'point',
    ...(vague ? { reason: 'vague-time' as const } : {}),
  });
}
function unsupportedShortYear(result: LocaleResult, slice: string): boolean {
  if (/\d{4}年/u.test(slice)) return false;
  const numbers = slice.match(/\d+/gu) ?? [];
  return (
    result.start.isCertain('year') &&
    numbers.length > 1 &&
    numbers[numbers.length - 1]?.length === 2
  );
}
function recognizedDay(context: Recognition, result: LocaleResult): TaskInputCandidate | undefined {
  if (!result.start.isCertain('day') && !result.start.isCertain('weekday')) return undefined;
  if (/^(?:上午|下午|早上|晚上|中午|凌晨|夜晚?|现在|立刻|立即|即刻)$/u.test(result.text.trim()))
    return undefined;
  const leading = result.text.length - result.text.trimStart().length,
    trailing = result.text.length - result.text.trimEnd().length;
  const range = ownedCue(context.text, {
    from: result.index + leading,
    to: result.index + result.text.length - trailing,
  });
  if (context.barriers.some((barrier) => inputRangesOverlap(range, barrier))) return undefined;
  if (unsupportedShortYear(result, context.text.slice(range.from, range.to)))
    return candidate(range, { status: 'unsupported', reason: 'numeric' });
  if (contentDate(context.text, range))
    return candidate(range, { status: 'unsupported', reason: 'content' });
  const { date, origin } = dateValue(
    result,
    context.text.slice(range.from, range.to),
    context.reference,
  );
  return date === undefined ? undefined : vagueDay(context, result, range, { date, origin });
}
function aliasBoundary(text: string, range: TaskInputRange, chinese: boolean): boolean {
  const edges = (text[range.from - 1] ?? '') + (text[range.to] ?? '');
  return chinese ? !/[_/#-]/u.test(edges) : !/[\p{L}\p{M}\p{N}_/#-]/u.test(edges);
}
function aliasDay(
  context: Recognition,
  alias: RelativeAlias,
  range: TaskInputRange,
): TaskInputCandidate | undefined {
  const owned = ownedCue(context.text, range);
  if (!aliasBoundary(context.text, range, alias.chinese) || contentDate(context.text, owned))
    return undefined;
  if (context.barriers.some((barrier) => inputRangesOverlap(barrier, owned))) return undefined;
  const date = shiftLocalDate(context.reference.localDate, alias.offset);
  if (date === undefined) return undefined;
  return candidate(owned, {
    date,
    dateOrigin: 'relative',
    dateRanges: [owned],
    yearExplicit: false,
  });
}
function relativeDates(context: Recognition, text: string, dates: TaskInputCandidate[]): void {
  if (context.languages.aliases.length === 0) return;
  const lower = text.toLowerCase();
  // Case conversion must never shift the source ranges.
  if (lower.length !== text.length) return;
  for (const alias of context.languages.aliases) {
    const { word } = alias;
    for (
      let from = lower.indexOf(word);
      from >= 0;
      from = lower.indexOf(word, from + word.length)
    ) {
      const day = aliasDay(context, alias, { from, to: from + word.length });
      if (day !== undefined) addAliasDay(dates, day);
    }
  }
}
function containsDate(outer: TaskInputRange, inner: TaskInputRange): boolean {
  return outer.from <= inner.from && outer.to >= inner.to && !sameRange(outer, inner);
}
function addAliasDay(dates: TaskInputCandidate[], day: TaskInputCandidate): void {
  const range = day.ranges[0];
  if (range === undefined) return;
  const covered = dates.some((other) => {
    const existing = other.ranges[0];
    if (existing === undefined) return false;
    // Keep different values for the same source so projection can report ambiguity.
    if (sameRange(existing, range)) return other.date === day.date;
    return inputRangesOverlap(existing, range) && !containsDate(range, existing);
  });
  if (covered) return;
  // Chrono may recognize only “tomorrow” inside the complete alias “day after tomorrow”.
  for (let index = dates.length - 1; index >= 0; index--) {
    const existing = dates[index]?.ranges[0];
    if (existing !== undefined && containsDate(range, existing)) dates.splice(index, 1);
  }
  dates.push(day);
}
function recognizeDays(
  context: Recognition,
  clocks: readonly TaskInputCandidate[],
): TaskInputCandidate[] {
  const text = maskInputRanges(context.text, [
      ...context.barriers,
      ...clocks.flatMap((clock) => clock.ranges),
    ]),
    dates: TaskInputCandidate[] = [];
  for (const result of dateResults(text, context)) {
    const day = recognizedDay(context, result);
    if (day === undefined) continue;
    if (day.status === 'unsupported') {
      context.excluded.push(day);
      continue;
    }
    if (
      !dates.some(
        (existing) => sameRanges(existing.ranges, day.ranges) && existing.date === day.date,
      )
    )
      dates.push(day);
  }
  relativeDates(context, text, dates);
  return dates;
}
function mergePair(
  context: Recognition,
  day: TaskInputCandidate,
  clock: TaskInputCandidate,
): TaskInputCandidate | undefined {
  const spans = [...day.ranges, ...clock.ranges].sort((a, b) => a.from - b.from),
    left = spans[0],
    right = spans[spans.length - 1];
  if (left === undefined || right === undefined || clock.time === undefined) return undefined;
  const tags = inspectTaskInput(context.text).tags.map((tag) => tag.range);
  const gap = maskInputRanges(context.text, [...tags, ...context.pairingTransparent]).slice(
    left.to,
    right.from,
  );
  if (
    /[.!?;。！？；\n]/u.test(
      maskInputRanges(context.text, context.pairingTransparent).slice(left.to, right.from),
    )
  )
    return undefined;
  if (context.languages.ids.includes('zh') && /或/u.test(gap)) return undefined;
  if (/(?:^|[^\p{L}\p{N}_])(?:or|или)(?=$|[^\p{L}\p{N}_])/iu.test(gap)) return undefined;
  const isTag = (range: TaskInputRange): boolean =>
    tags.some((tag) => tag.from === range.from && tag.to === range.to);
  if (
    context.barriers.some(
      (range) =>
        !isTag(range) &&
        !context.pairingTransparent.some((other) => sameRange(range, other)) &&
        range.from < right.from &&
        range.to > left.to,
    )
  )
    return undefined;
  return { ...day, time: clock.time, ranges: spans, timeRanges: clock.timeRanges };
}
function mergedCandidates(
  context: Recognition,
  days: readonly TaskInputCandidate[],
  clocks: readonly TaskInputCandidate[],
): TaskInputCandidate[] {
  const day = days[0],
    clock = clocks[0];
  if (days.length !== 1 || clocks.length !== 1 || day === undefined || clock === undefined)
    return [...days, ...clocks, ...context.excluded];
  const joined = mergePair(context, day, clock);
  if (joined !== undefined) return [joined, ...context.excluded];
  return [
    ...[...days, ...clocks].map((point) => ({ ...point, reason: 'multiple' as const })),
    ...context.excluded,
  ];
}
function sameRange(a: TaskInputRange, b: TaskInputRange): boolean {
  return a.from === b.from && a.to === b.to;
}
function pairingTransparent(request: TaskInputRecognizerRequest): readonly TaskInputRange[] {
  const hard = inputTextBarriers(request.text, inspectTaskInput(request.text).protectedRanges);
  return (request.pairingTransparentRanges ?? []).filter(
    (range) =>
      validInputRange(request.text, range) &&
      request.protectedRanges.some((other) => sameRange(range, other)) &&
      !hard.some((other) => inputRangesOverlap(range, other)) &&
      !request.protectedRanges.some(
        (other) => !sameRange(range, other) && inputRangesOverlap(range, other),
      ),
  );
}
/** Offline locale adapter. Library objects never cross the application port. */
export class ChronoTaskInputRecognizer implements TaskInputRecognizer {
  private readonly languages: DateLanguages;

  constructor(input?: TaskInputLanguages) {
    this.languages = dateLanguages(input);
  }
  recognize(request: TaskInputRecognizerRequest): readonly TaskInputCandidate[] {
    const barriers = inputTextBarriers(request.text, request.protectedRanges);
    const context: Recognition = {
      languages: this.languages,
      text: normalizeDottedClocks(request.text, barriers),
      reference: request.reference,
      barriers,
      excluded: [],
      pairingTransparent: pairingTransparent(request),
    };
    excludeExpressions(context);
    excludeRanges(context);
    const clocks = recognizeClocks(context),
      numeric = recognizeNumeric(context);
    const days = [...recognizeDays(context, clocks), ...numeric];
    return mergedCandidates(context, days, clocks).sort(
      (a, b) => (a.ranges[0]?.from ?? 0) - (b.ranges[0]?.from ?? 0),
    );
  }
}
