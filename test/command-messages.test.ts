import { afterEach, expect, it } from 'vitest';
import chinese from '../i18n/zh.json';
import { commandRef, commandStatus, displayCommand } from '../src/ai/commandMessages';
import { ProviderFailure } from '../src/ai/providers/providerFailure';
import { setMessages, t } from '../src/languages/messages';
import { configureCommandLocale } from './support/configureCommandLocale';
afterEach(() => {
  configureCommandLocale('en');
});
it('uses semantic keys for UI and command translations with English fallback', () => {
  configureCommandLocale('ru-RU');
  expect(t('ui.today')).toBe('Сегодня');
  expect(t('command.saved')).toBe('Сохранено.');
  const failure = new ProviderFailure('missing-key');
  expect(failure).toMatchObject({
    code: 'missing-key',
    message: 'Save an API key for the selected provider.',
    ref: { key: 'missingKey' },
    displayMessage: 'Сохраните API-ключ выбранного провайдера.',
  });
  setMessages(chinese);
  expect(failure.displayMessage).toBe('请为所选服务商保存 API 密钥。');
  expect(failure.message).toBe('Save an API key for the selected provider.');
  configureCommandLocale('de');
  expect(t('command.saved')).toBe('Saved.');
  expect(failure.displayMessage).toBe(failure.message);
});

it('renders structured history in the selected language without translating arbitrary text', () => {
  const values = { entity: commandRef('searchTask'), query: 'релиз' };
  const status = commandStatus('question', commandRef('searchIncomplete', values));
  configureCommandLocale('ru');
  expect(displayCommand(status.message, status.ref)).toBe(
    'Поиск «релиз» (задачи) ещё не завершён. Продолжить?',
  );
  expect(status.message).toBe('The task search for “релиз” is incomplete. Continue?');
  expect(displayCommand('Saved.')).toBe('Saved.');
  expect(displayCommand('saved')).toBe('saved');
  setMessages(chinese);
  expect(displayCommand('Saved.', commandRef('saved'))).toBe('已保存。');
});
