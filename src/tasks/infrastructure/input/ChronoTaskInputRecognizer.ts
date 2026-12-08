import * as en from 'chrono-node/en';
import * as ru from 'chrono-node/ru';
import * as zh from 'chrono-node/zh';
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

const CLOCK = /\d{1,2}(?::\d{2}(?::\d{2})?(?:[^\S\r\n]*[ap]m)?|\s?[ap]m)/giu;
const CHINESE_CLOCK =
  /(?:上午|下午|早上|晚上|傍晚|凌晨|中午)?\d{1,2}(?::\d{2})?点(?:\d{1,2}分)?/giu;
const CUED_DOTTED_CLOCK = /(?:^|\s)(?:at|в|在)[^\S\r\n]+\d{1,2}\.\d{2}(?!\d|\.[\p{L}\p{N}_])/giu;
const MERIDIEM = /^[^\S\r\n]*[ap](?:m|\.m\.?)/iu;
const RUSSIAN_CLOCK_PERIOD =
  /^[^\S\r\n]+(?:утра|утром|дня|дн[её]м|вечера|вечером|ночи|ночью)(?!\p{L})/iu;
const CHINESE_CLOCK_PERIOD = /^(?:上午|下午|早上|晚上|傍晚|凌晨|中午|午夜)(?!\p{L})/u;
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
  ...'元 块 角 分 美元 欧元 英镑 日元 港币 台币 百分 百分之 毫米 厘米 公里 米 毫克 千克 公斤 克 毫升 升 英寸 英尺'.split(
    ' ',
  ),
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
  const cue = /(?:^|\s)(?:(?:on|на|к|до) |(?:at|в|在)[^\S\r\n]+)$/iu.exec(preceding);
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
type LocaleResult = ReturnType<typeof en.parse>[number];
interface Recognition {
  readonly text: string;
  readonly reference: TaskInputReference;
  readonly barriers: TaskInputRange[];
  readonly excluded: TaskInputCandidate[];
  readonly pairingTransparent: readonly TaskInputRange[];
}
function parseLocales(
  text: string,
  reference: TaskInputReference,
  fragments?: readonly TaskInputRange[],
): LocaleResult[] {
  const ref = { instant: new Date(reference.epochMs), timezone: reference.offsetMinutes };
  // Chrono's offset refiner accepts numeric prefixes (e.g. -1234 in -123456).
  // Mask non-token fragments without making ordinary title IDs into join barriers.
  const excludedFragments = fragments ?? namedDateSafeFragments(text, reference);
  const masked = maskInputRanges(text, excludedFragments);
  return [
    ...ru.parse(masked, ref, { forwardDate: false }),
    ...zh.parse(masked, ref, { forwardDate: false }),
    ...en.parse(masked, ref, { forwardDate: false }),
  ].filter((result) => {
    const range = {
      from: result.index + result.text.length - result.text.trimStart().length,
      to: result.index + result.text.trimEnd().length,
    };
    return excludedFragments.every((fragment) => !inputRangesOverlap(fragment, range));
  });
}
function namedDateSafeFragments(text: string, reference: TaskInputReference): TaskInputRange[] {
  const fragments = nonTimezoneNumericRanges(text);
  const attached = (range: TaskInputRange): boolean => /\p{L}/u.test(text[range.from - 1] ?? '');
  if (!fragments.some(attached)) return fragments;
  // Calendar certainty alone also admits relative dates with signed title values appended as offsets.
  // Only a point without an extracted offset can prove that the hyphen belongs to its named date.
  // Supplying fragments makes this bounded call skip the classification pass.
  const points = parseLocales(
    text,
    reference,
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
  if (
    /(?:about|around|approximately|примерно|около|大约|大概)\s*(?:(?:at|в|在)\s*)?\d/iu.test(text)
  )
    return 'vague-time';
  if (
    /\b(?:in|within)\s+\d+\s+(?:hours?|minutes?)\b/iu.test(text) ||
    /через\s+\d+\s+(?:час\p{L}*|минут\p{L}*)/iu.test(text)
  )
    return 'vague-time';
  if (
    /\d{1,2}:\d{2}\s*(?:до|to|until|-|–|到|至)\s*\d/iu.test(text) ||
    /(?:from|с|从)\s+\d{1,2}(?::\d{2})?\s+(?:до|to|到|至)/iu.test(text)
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
function exclusion(text: string): TaskInputCandidate['reason'] | undefined {
  if (
    matchesUnlessPreceded(/(?:кажд|every\b|daily\b|weekly\b|每)/giu, text, (previous) =>
      /[\p{L}\p{N}_./#-]/u.test(previous),
    ).length > 0
  )
    return 'recurrence';
  if (
    /(?:^|\s)(?:не|not|never|no)\s+(?:завтра|сегодня|послезавтра|tomorrow|today|next|on|at|в\s+\d{1,2}:\d{2})/iu.test(
      text,
    ) ||
    /(?:^|[^\p{L}\p{N}_])(?:不|不要|别)(?:明天|今天|后天|下周|这周|在\s*\d{1,2}[:：]\d{2})/u.test(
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
      if (
        /^(?:[-–—]|to|until|до|or|или|and|и|到|至|或|和|与|及)(?:\s*(?:at|в|在))?$/iu.test(
          connector,
        )
      )
        return true;
    }
    previous = clock;
  }
  return false;
}
function excludeExpressions(context: Recognition): void {
  const masked = maskInputRanges(context.text, context.barriers);
  for (const match of masked.matchAll(/[^!?;\n]+/gu)) {
    const reason = exclusion(match[0]);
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
    context.reference,
    nonTimezoneNumericRanges(masked, RANGE_NUMERIC_OFFSET),
  )) {
    if (result.end == null) continue;
    const range = { from: result.index, to: result.index + result.text.length };
    context.excluded.push(candidate(range, { status: 'range', reason: 'range' }));
    context.barriers.push(range);
  }
}
function clockPeriodLength(tail: string): number {
  return (
    (MERIDIEM.exec(tail) ?? RUSSIAN_CLOCK_PERIOD.exec(tail) ?? CHINESE_CLOCK_PERIOD.exec(tail))?.[0]
      .length ?? 0
  );
}
function exactClock(source: string): boolean {
  const withoutCue = source.replace(/^(?:at|в|在)\s+/iu, '');
  if (
    /^(?:上午|下午|早上|晚上|傍晚|凌晨|中午)?\d{1,2}(?::\d{2})?点(?:\d{1,2}分)?$/u.test(withoutCue)
  )
    return true;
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
function recognizedClock(context: Recognition, range: TaskInputRange): TaskInputCandidate {
  if (clockWordEdge(context.text, range))
    return candidate(range, { status: 'unsupported', reason: 'content' });
  const source = context.text.slice(range.from, range.to);
  const value = parseLocales(source, context.reference).find(
    (result) =>
      result.start.isCertain('hour') && result.index + result.text.length === source.length,
  );
  const hour = value?.start.get('hour'),
    minute = value?.start.get('minute');
  if (!exactClock(source) || hour == null || minute == null)
    return candidate(range, { status: 'unsupported', reason: 'invalid-time' });
  const time = localTime(`${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`);
  return candidate(range, { time, timeRanges: [range] });
}
function pushClock(
  context: Recognition,
  clocks: TaskInputCandidate[],
  range: TaskInputRange,
): void {
  if (context.barriers.some((barrier) => inputRangesOverlap(range, barrier))) return;
  if (clocks.some((clock) => clock.ranges.some((existing) => inputRangesOverlap(existing, range))))
    return;
  const result = recognizedClock(context, range);
  if (result.status === 'point') clocks.push(result);
  else {
    context.excluded.push(result);
    context.barriers.push(range);
  }
}
function recognizeClocks(context: Recognition): TaskInputCandidate[] {
  const masked = maskInputRanges(context.text, [
      ...context.barriers,
      ...nonTimezoneNumericRanges(context.text),
    ]),
    clocks: TaskInputCandidate[] = [];
  for (const match of masked.matchAll(CLOCK)) {
    const numericEnd = match.index + match[0].length;
    const end = /\d$/u.test(match[0])
      ? numericEnd + clockPeriodLength(masked.slice(numericEnd))
      : numericEnd;
    // Capture unsupported identifier/path suffixes before validating the whole clock atom.
    const extension = /^[\p{L}\p{N}_/+-]+(?:[.:][\p{L}\p{N}_/+-]+)*/u.exec(context.text.slice(end));
    pushClock(
      context,
      clocks,
      ownedCue(context.text, {
        from: match.index,
        to: end + (extension?.[0].length ?? 0),
      }),
    );
  }
  for (const match of masked.matchAll(CHINESE_CLOCK)) {
    pushClock(
      context,
      clocks,
      ownedCue(context.text, {
        from: match.index,
        to: match.index + match[0].length,
      }),
    );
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
  if (!/(?:^|\s)(?:на|к|до) $/iu.test(context.text.slice(0, range.from)))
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
function leapResults(text: string, reference: TaskInputReference): LocaleResult[] {
  // Chrono drops an annual February 29 in non-leap reference years. Only an uncertain-year
  // February 29 can use this second locale pass; all actual values use the frozen civil reference.
  const leapReference = {
    ...reference,
    epochMs: Date.UTC(2028, 1, 29) - reference.offsetMinutes * 60_000,
  };
  return parseLocales(text, leapReference).filter(
    (result) =>
      !result.start.isCertain('year') &&
      result.start.get('month') === 2 &&
      result.start.get('day') === 29 &&
      result.end == null,
  );
}
function dateResults(text: string, reference: TaskInputReference): LocaleResult[] {
  const results = parseLocales(text, reference);
  for (const result of leapResults(text, reference))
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
  if (/next|следующ|下/iu.test(slice)) return 7 - today + target;
  if (/last|прошл|上/iu.test(slice)) {
    const delta = target - today;
    return delta < 0 ? delta : delta - 7;
  }
  return (target - today + 7) % 7;
}
function weekdayDate(
  slice: string,
  weekday: number,
  reference: TaskInputReference,
): LocalDate | undefined {
  if (/[а-яё]/iu.test(slice) && !/(?:^|\s)(?:в|к|до|следующ\p{L}*|прошл\p{L}*)\s/iu.test(slice))
    return undefined;
  if (/[一周二四五六日天]/u.test(slice) && !/(?:下|上|这|本|周|星期)/u.test(slice))
    return undefined;
  const today = (((epochDayForLocalDate(reference.localDate) + 3) % 7) + 7) % 7,
    target = (weekday + 6) % 7;
  return shiftLocalDate(reference.localDate, weekdayDelta(slice, today, target));
}
function dateValue(
  result: LocaleResult,
  slice: string,
  reference: TaskInputReference,
): { date?: LocalDate | undefined; origin: NonNullable<TaskInputCandidate['dateOrigin']> } {
  const start = result.start,
    weekday = start.get('weekday');
  if (start.isCertain('weekday') && !start.isCertain('day') && weekday !== null)
    return { date: weekdayDate(slice, weekday, reference), origin: 'weekday' };
  const year = start.get('year'),
    month = start.get('month'),
    day = start.get('day');
  if (year === null || month === null || day === null) return { origin: 'named' };
  const relative =
    /tomorrow|today|yesterday|ago|from now|завтра|сегодня|вчера|через|назад|明天|今天|昨天|后天/iu.test(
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
  const tail =
    /^\s+(?:утром|вечером|днём|ночью|morning|evening|afternoon|night|上午|下午|早上|晚上|傍晚|凌晨|中午)(?:\s|$)/iu.exec(
      context.text.slice(range.to),
    );
  const vague =
    tail !== null ||
    /(?:утром|вечером|днём|ночью|morning|evening|afternoon|night|上午|下午|早上|晚上|傍晚|凌晨|中午)/iu.test(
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
  const numbers = slice.match(/\d+/gu) ?? [];
  return (
    result.start.isCertain('year') &&
    numbers.length > 1 &&
    numbers[numbers.length - 1]?.length === 2
  );
}
function recognizedDay(context: Recognition, result: LocaleResult): TaskInputCandidate | undefined {
  if (!result.start.isCertain('day') && !result.start.isCertain('weekday')) return undefined;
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
function recognizeDays(
  context: Recognition,
  clocks: readonly TaskInputCandidate[],
): TaskInputCandidate[] {
  const text = maskInputRanges(context.text, [
      ...context.barriers,
      ...clocks.flatMap((clock) => clock.ranges),
    ]),
    dates: TaskInputCandidate[] = [];
  for (const result of dateResults(text, context.reference)) {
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
    /[.!?;\n]/u.test(
      maskInputRanges(context.text, context.pairingTransparent).slice(left.to, right.from),
    )
  )
    return undefined;
  if (/(?:^|[^\p{L}\p{N}_])(?:or|или|或)(?=$|[^\p{L}\p{N}_])/iu.test(gap)) return undefined;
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
  recognize(request: TaskInputRecognizerRequest): readonly TaskInputCandidate[] {
    const barriers = inputTextBarriers(request.text, request.protectedRanges);
    const context: Recognition = {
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
