import { afterEach, expect, it } from 'vitest';
import {
  commandDiagnostic,
  commandMessage,
  matchesStoredCommandMessage,
} from '../src/ai/commandMessages';
import { ProviderFailure } from '../src/ai/providers/providerFailure';
import { configureCommandLocale } from './support/configureCommandLocale';
afterEach(() => {
  configureCommandLocale('en');
});
it('uses the host-selected Russian vocabulary and explicit English fallback', () => {
  configureCommandLocale('ru-RU');
  expect(commandMessage('Saved.')).toBe('Сохранено.');
  expect(new ProviderFailure('missing-key')).toMatchObject({
    code: 'missing-key',
    message: 'Сохраните API-ключ выбранного провайдера.',
  });
  configureCommandLocale('de');
  expect(commandMessage('Saved.')).toBe('Saved.');
  expect(new ProviderFailure('missing-key').code).toBe('missing-key');
});

it('recognizes localized history across language changes and preserves diagnostic placeholders', () => {
  const pattern = 'The {entity} search for “{query}” is incomplete. Continue?';
  configureCommandLocale('ru');
  expect(commandMessage(pattern, { entity: 'задачи', query: 'релиз' })).toBe(
    'Поиск «релиз» (задачи) ещё не завершён. Продолжить?',
  );
  expect(commandDiagnostic(pattern)).toContain('{entity}');
  expect(commandDiagnostic('Unknown host message')).toBe('Unknown host message');
  configureCommandLocale('en');
  expect(matchesStoredCommandMessage('Сохранено.', 'Saved.')).toBe(true);
  expect(matchesStoredCommandMessage('Saved.', 'Saved.')).toBe(true);
  expect(commandDiagnostic(pattern)).toBe(pattern);
});
