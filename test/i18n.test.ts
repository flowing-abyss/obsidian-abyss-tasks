import { afterEach, expect, it } from 'vitest';
import { matchesStoredCommandMessage } from '../src/ai/commandMessages';
import { setMessages, uiText } from '../src/languages/messages';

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

it('keeps task metadata and history independent of translations', () => {
  setMessages({ locale: 'ru', ui: {}, command: { 'Draft discarded.': 'Arbitrary text' } });
  expect(matchesStoredCommandMessage('Arbitrary text', 'Draft discarded.')).toBe(false);
  expect(matchesStoredCommandMessage('Черновик удалён.', 'Draft discarded.')).toBe(true);
});
