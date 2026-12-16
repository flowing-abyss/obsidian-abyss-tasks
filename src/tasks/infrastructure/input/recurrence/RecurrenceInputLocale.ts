import type { InputVocabulary } from '../../../application/TaskInputRecognizer';

export interface RecurrenceInputLocale {
  readonly id: string;
  starts(text: string): readonly number[];
  toEnglish(completePhrase: string): string | undefined;
  isContinuation(tail: string): boolean;
  hasLeadingRestriction(clausePrefix: string): boolean;
  readonly clockCues: readonly string[];
  clockPrefix?(source: string): number | undefined;
  /** Bare finite weekday tokens whose dots do not end unsupported source protection. */
  readonly weekdayAbbreviations?: readonly string[];
}

export function normalizeRecurrencePhrase(text: string): string {
  return text
    .trim()
    .replace(/[^\S\r\n]+/gu, ' ')
    .toLowerCase();
}

/** Cue patterns are finite locale vocabulary, with Unicode source boundaries. */
export function recurrenceStarts(text: string, cue: RegExp): readonly number[] {
  return [...text.matchAll(cue)]
    .filter(
      (match) =>
        !/(?:\p{L}|\p{N}|[_./#-])$/u.test(text.slice(Math.max(0, match.index - 2), match.index)),
    )
    .map((match) => match.index);
}

export function recurrenceHead(text: string): string {
  return /^[\p{L}\p{N}_]+/u.exec(text)?.[0] ?? '';
}

export function englishOrdinal(value: string): string | undefined {
  const day = Number(value);
  if (!Number.isSafeInteger(day) || day < 1 || day > 31) return undefined;
  const teen = day % 100;
  const suffix =
    teen >= 11 && teen <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[day % 10] ?? 'th');
  return `${String(day)}${suffix}`;
}

const RULES = {
  daily: 'every day',
  weekly: 'every week',
  monthly: 'every month',
  yearly: 'every year',
  weekdays: 'every weekday',
  weekend: 'every week on Saturday, Sunday',
  everyOtherDay: 'every 2 days',
  monday: 'every week on Monday',
  tuesday: 'every week on Tuesday',
  wednesday: 'every week on Wednesday',
  thursday: 'every week on Thursday',
  friday: 'every week on Friday',
  saturday: 'every week on Saturday',
  sunday: 'every week on Sunday',
};

function vocabularyRules(vocabulary: InputVocabulary): Map<string, string | undefined> {
  const aliases = new Map<string, string | undefined>();
  for (const [key, rule] of Object.entries(RULES)) {
    for (const word of vocabulary[key] ?? []) {
      const phrase = normalizeRecurrencePhrase(word);
      aliases.set(phrase, aliases.has(phrase) && aliases.get(phrase) !== rule ? undefined : rule);
    }
  }
  return aliases;
}
export function withRecurrenceVocabulary(
  locale: RecurrenceInputLocale,
  vocabulary?: InputVocabulary,
): RecurrenceInputLocale {
  if (vocabulary === undefined) return locale;
  const aliases = vocabularyRules(vocabulary);
  const phrases = [...aliases.keys()];
  const chinese = locale.id === 'zh';
  const heads = new Set(
    phrases.map((phrase) => (chinese ? phrase.charAt(0) : recurrenceHead(phrase))),
  );
  return {
    ...locale,
    starts(text) {
      const starts = new Set(locale.starts(text));
      const words = chinese ? /\p{L}/gu : /[\p{L}\p{N}_]+/gu;
      for (const match of text.matchAll(words)) {
        if (!heads.has(match[0].toLowerCase()) || starts.has(match.index)) continue;
        if (!chinese && /[\p{L}\p{N}_./#-]/u.test(text[match.index - 1] ?? '')) continue;
        const tail = normalizeRecurrencePhrase(text.slice(match.index, match.index + 65));
        if (phrases.some((alias) => tail.startsWith(alias))) starts.add(match.index);
      }
      return [...starts];
    },
    toEnglish: (phrase) => (aliases.has(phrase) ? aliases.get(phrase) : locale.toEnglish(phrase)),
  };
}
