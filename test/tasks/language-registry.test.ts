// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { ChronoTaskInputRecognizer } from '../../src/tasks/infrastructure/input/ChronoTaskInputRecognizer';
import type * as Registry from '../../src/tasks/infrastructure/input/languageRegistry';
import { reference } from '../support/taskInputHarness';

// Exercise an extra parser without registering or bundling French in the plugin.
vi.mock('../../src/tasks/infrastructure/input/languageRegistry', async (load) => {
  const actual = await load<typeof Registry>();
  const { parse } = await import('chrono-node/fr');
  const fr = {
    name: 'Français',
    parse,
    recurrence: { ...actual.languageRegistry.en.recurrence, id: 'fr', clockCues: ['à'] },
  };
  return {
    ...actual,
    languageRegistry: { ...actual.languageRegistry, fr },
    activeInputLocales: (input?: Registry.TaskInputLanguages) =>
      input === undefined ? ['en', 'fr'] : actual.activeInputLocales(input),
  };
});

const recognizer = new ChronoTaskInputRecognizer();
function recognize(text: string) {
  return recognizer.recognize({ text, reference, protectedRanges: [] });
}

it.each([
  ['vendredi dernier', '2026-10-09'],
  ['vendredi prochain', '2026-10-23'],
  ['next Friday', '2026-10-23'],
])('respects each parser’s weekday rule for %s', (text, date) => {
  expect(recognize(text)).toMatchObject([{ date, dateOrigin: 'weekday' }]);
});

it('includes the active grammar’s clock cue but leaves the title intact', () => {
  const text = 'Réunion demain à 14:00';
  const [result] = recognize(text);
  expect(result).toMatchObject({ date: '2026-10-14', time: '14:00' });
  expect(result?.ranges.map(({ from, to }) => text.slice(from, to))).toEqual(['demain', 'à 14:00']);
});

it('leaves a disabled or protected clock cue in the title', () => {
  const text = 'Réunion à 14:00';
  const english = new ChronoTaskInputRecognizer({ languages: [{ locale: 'en' }] });
  const clock = { from: text.indexOf('14'), to: text.length };
  const cue = { from: text.indexOf('à'), to: text.indexOf('à') + 1 };
  expect(english.recognize({ text, reference, protectedRanges: [] })[0]?.ranges).toEqual([clock]);
  expect(recognizer.recognize({ text, reference, protectedRanges: [cue] })[0]?.ranges).toEqual([
    clock,
  ]);
});
