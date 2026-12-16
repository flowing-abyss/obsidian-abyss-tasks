import english from '../../i18n/en.json';
import type { LocalePack } from './LocaleService';

export type UiKey = keyof typeof english.ui;
type Parameters = Readonly<Record<string, string | number>>;
type Messages = Pick<LocalePack, 'ui' | 'command'> & { locale?: string };
let active: Messages | undefined;
let revision = 0;
export function messagesVersion(): number {
  return revision;
}
let explicitEnglish = false;
let pluralRules = new Intl.PluralRules('en');

export function setMessages(messages: Messages | undefined, englishSelected = false): void {
  if (active !== messages || explicitEnglish !== englishSelected) revision++;
  explicitEnglish = englishSelected;
  if (active === messages) return;
  active = messages;
  pluralRules = new Intl.PluralRules(messages?.locale ?? 'en');
}

export function uiEnglish(key: UiKey, values?: Parameters): string {
  return render(english.ui[key], undefined, values);
}

const slot = /\{([a-z]\w*)\}/giu;
function signature(text: string): string {
  return (text.match(slot) ?? []).sort().join('');
}

function render(fallback: string, value: string | undefined, values?: Parameters): string {
  const text =
    value !== undefined && value.trim() !== '' && signature(value) === signature(fallback)
      ? value
      : fallback;
  if (values === undefined) return text;
  return text.replace(slot, (literal: string, key: string) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : literal,
  );
}

export function uiText(key: UiKey, values?: Parameters): string {
  return render(english.ui[key], active?.ui[key], values);
}

/** Use a sentence-case label inside a phrase, preserving leading spaces in units. */
export function uiFragment(key: UiKey): string {
  return uiText(key).replace(/^(\s*)(\p{Lu})/u, (initial) => initial.toLowerCase());
}

const commandDefaults: Readonly<Record<string, string>> = english.command;
export function commandText(message: string, values?: Parameters): string {
  const source = active?.command;
  return render(
    Object.prototype.hasOwnProperty.call(commandDefaults, message)
      ? (commandDefaults[message] ?? message)
      : message,
    source !== undefined && Object.prototype.hasOwnProperty.call(source, message)
      ? source[message]
      : undefined,
    values,
  );
}

type CountWord = 'task' | 'subtask' | 'match' | 'record' | 'file' | 'rule' | 'minute' | 'remains';
export function countWord(word: CountWord, count: number): string {
  const category = pluralRules.select(count);
  if (category === 'one') return uiFragment(`${word}One`);
  if (category === 'few') return uiFragment(`${word}Few`);
  return uiFragment(`${word}Other`);
}

export function priorityLabel(value: 'A' | 'B' | 'C' | 'D' | 'E' | 'F'): string {
  return value === 'D' ? uiText('none') : uiText(`priority${value}`);
}

/** Limit locale changes to display-only Moment instances. Calendar arithmetic keeps the host locale. */
export function displayLocale(host: string): string {
  if (explicitEnglish) return 'en';
  return active?.locale === 'zh' ? 'zh-cn' : (active?.locale ?? host);
}
