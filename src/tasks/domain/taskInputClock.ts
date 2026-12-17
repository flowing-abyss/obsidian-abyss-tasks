import type { TaskInputRange } from './taskInputTypes';

export interface ClockToken {
  readonly range: TaskInputRange;
  readonly source: string;
}

export interface ClockInput {
  readonly masked: string;
  readonly original: string;
  readonly startsDate: (tail: string) => boolean;
}

export type ClockTokens = (input: ClockInput) => readonly ClockToken[];

export const MERIDIEM = /^[^\S\r\n]*[ap](?:m|\.m\.?)/iu;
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

export function hasAmountUnit(tail: string): boolean {
  const unit = /^[^\S\r\n]*([\p{Sc}%‰°]|\p{L}+)/u.exec(tail)?.[1];
  if (unit === undefined) return false;
  return (
    /^[\p{Sc}%‰°]$/u.test(unit) ||
    AMOUNT_UNITS.has(unit.toLowerCase()) ||
    (/^[A-Z]{3}$/u.test(unit) && CURRENCY_NAMES.of(unit) !== undefined)
  );
}
