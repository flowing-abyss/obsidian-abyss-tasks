import type {
  TaskInputCandidate,
  TaskInputRange,
  TaskInputReference,
} from '../domain/taskInputTypes';
import type { RecurrenceInputParser } from './RecurrenceInputParser';

/** Optional finite vocabulary only. Language packs cannot supply parser code or patterns. */
export type InputVocabulary = Readonly<Record<string, readonly string[]>>;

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

/** Repeats protect their own words, but a clock may pair with a day across a repeat. */
export function recognizeTaskInput(
  services: TaskInputServices,
  request: TaskInputRecognizerRequest,
): {
  candidates: readonly TaskInputCandidate[];
  recurrences: ReturnType<RecurrenceInputParser['extract']>['candidates'];
  protectedRanges: readonly TaskInputRange[];
} {
  const { text, protectedRanges } = request;
  const recurring = services.recurrence?.extract({ text, protectedRanges }) ?? {
    candidates: [],
    protectedRanges: [],
  };
  const candidates = services.recognizer.recognize({
    ...request,
    protectedRanges: [...protectedRanges, ...recurring.protectedRanges],
    pairingTransparentRanges: recurring.candidates.flatMap((candidate) => candidate.ranges),
  });
  return {
    candidates,
    recurrences: recurring.candidates,
    protectedRanges: recurring.protectedRanges,
  };
}
