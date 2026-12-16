import type {
  TaskInputCandidate,
  TaskInputRange,
  TaskInputReference,
} from '../domain/taskInputTypes';
import type { RecurrenceInputParser } from './RecurrenceInputParser';

/** Optional finite vocabulary only. Language packs cannot supply parser code or patterns. */
export type InputVocabulary = Readonly<Record<string, readonly string[]>>;
export interface TaskInputLanguages {
  readonly languages: ReadonlyArray<{
    readonly locale: 'en' | 'ru' | 'zh';
    readonly dates?: InputVocabulary;
    readonly recurrence?: InputVocabulary;
  }>;
}

export interface TaskInputRecognizerRequest {
  readonly pairingTransparentRanges?: readonly TaskInputRange[];
  readonly text: string;
  readonly reference: TaskInputReference;
  readonly protectedRanges: readonly TaskInputRange[];
}
export interface TaskInputRecognizer {
  recognize(request: TaskInputRecognizerRequest): readonly TaskInputCandidate[];
}
export interface TaskInputServices {
  readonly recurrence?: RecurrenceInputParser;
  readonly recognizer: TaskInputRecognizer;
  readonly readReference: () => TaskInputReference;
}
