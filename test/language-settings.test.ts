import { afterEach, expect, it, vi } from 'vitest';
import ru from '../i18n/ru.json';
import zh from '../i18n/zh.json';
import { LanguageController } from '../src/languages/LanguageController';
import { setMessages, uiText } from '../src/languages/messages';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';
import { renderLanguageSettings } from '../src/settings/sections/LanguageSettings';
import { RecurrenceTextInputParser } from '../src/tasks/infrastructure/input/RecurrenceTextInputParser';
import { expectDefined } from './helpers';

afterEach(() => {
  setMessages(undefined);
});

function harness(host: string) {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.recognitionLanguages = ['en'];
  const save = vi.fn(async () => {});
  const refresh = vi.fn();
  const files = new Map<string, string>();
  const download = vi.fn(async (id: string) => ({
    status: 200,
    text: JSON.stringify(id === 'ru' ? ru : zh),
  }));
  const controller = new LanguageController({
    host,
    settings,
    save,
    version: '1.0.0',
    refresh,
    notice: vi.fn(),
    storage: {
      download,
      read: async (id) => files.get(id) ?? null,
      remove: async (id) => {
        files.delete(id);
      },
      replace: async (id, _, text) => {
        files.set(id, text);
      },
    },
  });
  return { controller, settings, download, files, save, refresh };
}

it('refreshes date labels between an unsupported host locale and explicit English', async () => {
  const { controller, refresh, download } = harness('de');
  await controller.start();
  for (const language of ['en', 'auto'] as const) {
    refresh.mockClear();
    await controller.select(language);
    expect(refresh).toHaveBeenCalledWith(true);
  }
  expect(download).not.toHaveBeenCalled();
  controller.dispose();
});

it('follows Obsidian, keeps previous languages and removes only optional packs', async () => {
  const { controller, settings, download, files } = harness('zh-CN');
  await controller.start();
  await vi.waitFor(() => {
    expect(uiText('today')).toBe('今天');
  });
  expect(settings.recognitionLanguages).toEqual(['en', 'zh']);
  await controller.select('ru');
  expect(uiText('today')).toBe('Сегодня');
  expect(settings.recognitionLanguages).toContain('zh');
  await controller.select('auto');
  expect(download).toHaveBeenCalledTimes(2);
  await controller.remove('zh');
  expect(files.has('zh')).toBe(true);
  await controller.remove('ru');
  expect(files.has('ru')).toBe(false);
  expect(settings.recognitionLanguages).toEqual(['en', 'zh']);
  controller.dispose();
});

it('provides local controls for language overrides and recognition', async () => {
  const { controller, settings, download } = harness('zh-TW');
  await controller.start();
  const parent = document.createElement('div');
  renderLanguageSettings(parent, controller);
  const select = expectDefined(parent.querySelector('select'));
  expect(select.value).toBe('auto');
  expect(download).not.toHaveBeenCalled();
  select.value = 'ru';
  select.dispatchEvent(new Event('change'));
  await vi.waitFor(() => {
    expect(settings.interfaceLanguage).toBe('ru');
  });
  await controller.add('zh');
  expect(settings.recognitionLanguages).toContain('zh');
  expect(settings.interfaceLanguage).toBe('ru');
  controller.dispose();
});

it('keeps mixed-language capture local and honors removal without changing the UI', async () => {
  const { controller, download } = harness('en');
  await controller.start();
  await controller.add('zh');
  await controller.add('ru');
  const parser = new RecurrenceTextInputParser(controller.inputLanguages());
  expect(parser.parse('每周一')).toMatchObject({ canonical: 'every week on Monday' });
  expect(parser.parse('каждый день')).toMatchObject({ canonical: 'every day' });
  await controller.remove('zh');
  const next = new RecurrenceTextInputParser(controller.inputLanguages());
  expect(next.parse('每周一')).toMatchObject({ type: 'invalid' });
  expect(parser.parse('每周一')).toMatchObject({ canonical: 'every week on Monday' });
  expect(uiText('today')).toBe('Today');
  expect(download).toHaveBeenCalledTimes(2);
  controller.dispose();
});
