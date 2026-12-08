import { afterEach, expect, it } from 'vitest';
import { configureUiLocale, uiMessage, uiText } from '../src/i18n/uiMessages';
import { listSelectionTitle, panelTitle } from '../src/views/panelTitle';

afterEach(() => {
  configureUiLocale('en');
});

it('translates host UI chrome for Chinese locales', () => {
  configureUiLocale('zh-CN');
  expect(uiMessage('Inbox')).toBe('收集箱');
  expect(uiMessage('Settings')).toBe('设置');
  expect(uiText('Group by')).toBe('分组方式');
  expect(uiText('{count} selected', { count: '2' })).toBe('已选 2 项');
  expect(listSelectionTitle('today', [])).toBe('今天');
  expect(panelTitle('search', () => 'unused')).toBe('搜索');
  configureUiLocale('de');
  expect(uiMessage('Inbox')).toBe('Inbox');
});
