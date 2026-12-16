import { afterEach, expect, it } from 'vitest';
import { setMessages, t, uiText } from '../src/languages/messages';

afterEach(() => {
  setMessages(undefined);
});

it('falls back per UI message and interpolates parameters as plain text', () => {
  expect(uiText('today')).toBe('Today');
  setMessages({
    ui: { today: '今天', tomorrow: ' ', removeLanguage: '删除 {wrong}' },
    command: {},
  });
  expect(uiText('today')).toBe('今天');
  expect(uiText('tomorrow')).toBe('Tomorrow');
  expect(uiText('inbox')).toBe('Inbox');
  expect(uiText('removeLanguage', { language: '$& {language}' })).toBe('Remove $& {language}');
});

it('uses the same placeholder and missing-key fallback for command messages', () => {
  setMessages({ locale: 'ru', ui: {}, command: { searchIncomplete: 'Bad {parameters}' } });
  expect(t('command.saved')).toBe('Saved.');
  expect(t('command.searchIncomplete', { entity: 'task', query: '$& {entity}' })).toBe(
    'The task search for “$& {entity}” is incomplete. Continue?',
  );
});
