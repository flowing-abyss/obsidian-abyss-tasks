import english from '../../i18n/en.json';
import type { LocalePack } from './LocaleService';

export type UiKey = keyof typeof english.ui;
export type CommandKey = keyof typeof english.command;
type MessageId = `ui.${UiKey}` | `command.${CommandKey}`;
type Parameters = Readonly<Record<string, string | number>>;
type Messages = Pick<LocalePack, 'ui' | 'command'> & { locale?: string };
let active: Messages | undefined;
let revision = 0;
const listeners = new Set<() => void>();

export function onMessagesChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function messagesVersion(): number {
  return revision;
}
let explicitEnglish = false;
let pluralRules = new Intl.PluralRules('en');

export function setMessages(messages: Messages | undefined, englishSelected = false): void {
  if (active === messages && explicitEnglish === englishSelected) return;
  revision++;
  explicitEnglish = englishSelected;
  active = messages;
  pluralRules = new Intl.PluralRules(messages?.locale ?? 'en');
  for (const listener of listeners) listener();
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

export function t(id: MessageId, values?: Parameters): string {
  const section = id.startsWith('ui.') ? 'ui' : 'command';
  const key = id.slice(section.length + 1);
  const defaults: Readonly<Record<string, string>> = english[section];
  return render(defaults[key] ?? id, active?.[section][key], values);
}

export function commandFallback(key: CommandKey, values?: Parameters): string {
  return render(english.command[key], undefined, values);
}

export function hasCommandArguments(key: CommandKey, values?: object): boolean {
  return (english.command[key].match(slot) ?? []).every((token) =>
    Object.prototype.hasOwnProperty.call(values ?? {}, token.slice(1, -1)),
  );
}

export function isCommandKey(key: string): key is CommandKey {
  return Object.prototype.hasOwnProperty.call(english.command, key);
}

export function uiText(key: UiKey, values?: Parameters): string {
  return t(`ui.${key}`, values);
}

/** Use a sentence-case label inside a phrase, preserving leading spaces in units. */
export function uiFragment(key: UiKey): string {
  return uiText(key).replace(/^(\s*)(\p{Lu})/u, (initial) => initial.toLowerCase());
}

type CountWord =
  'project' | 'task' | 'subtask' | 'match' | 'record' | 'file' | 'rule' | 'minute' | 'remains';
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
