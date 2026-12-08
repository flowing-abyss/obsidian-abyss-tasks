import { afterEach, expect, it } from 'vitest';
import { commandMessage, configureCommandLocale } from '../src/ai/commandMessages';
import { ProviderFailure } from '../src/ai/providers/providerFailure';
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
it('uses the host-selected Chinese vocabulary', () => {
  configureCommandLocale('zh-CN');
  expect(commandMessage('Saved.')).toBe('已保存。');
  expect(
    commandMessage('Project “{name}” remains pending. {detail}', {
      name: '首页',
      detail: '请检查。',
    }),
  ).toBe('项目「首页」仍待处理。请检查。');
  expect(new ProviderFailure('missing-key')).toMatchObject({
    code: 'missing-key',
    message: '请为所选提供商保存 API 密钥。',
  });
  configureCommandLocale('zh-TW');
  expect(commandMessage('Send')).toBe('发送');
});
