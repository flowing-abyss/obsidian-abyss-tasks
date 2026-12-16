import { Menu } from 'obsidian';
import { afterEach, expect, it, vi } from 'vitest';
import ru from '../i18n/ru.json';
import zh from '../i18n/zh.json';
import { LanguageController } from '../src/languages/LanguageController';
import { languageRegistry, localeIds } from '../src/languages/LocaleService';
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
    text: JSON.stringify(id === 'ru' ? ru : { ...zh, locale: id }),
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
  expect([...select.options].map((option) => option.value)).toEqual(['auto', ...localeIds]);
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

function languageControls(controller: LanguageController) {
  const host = document.createElement('div');
  renderLanguageSettings(host, controller);
  const row = expectDefined(host.lastElementChild);
  const control = expectDefined(row.querySelector<HTMLElement>(':scope > .setting-item-control'));
  const chips = [...control.querySelectorAll<HTMLElement>('.abyss-language-chip')];
  return {
    row,
    control,
    chips,
    add: control.querySelector<HTMLElement>('[aria-haspopup="menu"]'),
  };
}

it('lists only active languages and offers only remaining choices through one add menu', async () => {
  const { controller, settings, download } = harness('en');
  await controller.start();
  const show = vi.spyOn(Menu.prototype, 'showAtPosition');
  function openMenu() {
    const { control, add } = languageControls(controller);
    expect(control.querySelectorAll('[aria-haspopup="menu"]')).toHaveLength(1);
    expectDefined(add).click();
    expect(show).toHaveBeenLastCalledWith(expect.anything(), control.ownerDocument);
    const menu = expectDefined(show.mock.instances[show.mock.instances.length - 1]) as {
      menuItems__: Array<{ title__: string; onClick__: () => Promise<void> }>;
    };
    return menu.menuItems__;
  }
  const initial = languageControls(controller);
  expect(initial.control.textContent).toBe('English');
  expect(initial.chips[0]?.querySelector('.extra-setting-button')).toBeNull();
  const available = localeIds.filter((id) => id !== 'en');
  for (const [index, id] of available.entries()) {
    const choices = openMenu();
    expect(choices.map((item) => item.title__)).toEqual(
      available.slice(index).map((key) => languageRegistry[key].name),
    );
    expect(download).toHaveBeenCalledTimes(index);
    await expectDefined(choices[0]).onClick__();
    expect(download).toHaveBeenCalledWith(id);
    expect(settings.interfaceLanguage).toBe('auto');
    expect(languageControls(controller).chips.map((chip) => chip.textContent)).toEqual([
      'English',
      ...available.slice(0, index + 1).map((key) => languageRegistry[key].name),
    ]);
  }
  const full = languageControls(controller);
  expect(full.add).toBeNull();
  expectDefined(full.control.querySelector<HTMLElement>('[aria-label="Remove Русский"]')).click();
  await vi.waitFor(() => {
    expect(controller.service.pending.size).toBe(0);
  });
  expect(settings.recognitionLanguages).not.toContain('ru');
  expect(openMenu().map((item) => item.title__)).toEqual(['Русский']);
  for (const id of [...settings.recognitionLanguages]) {
    if (id !== 'en' && id !== 'zh') await controller.remove(id);
  }
  expect(settings.recognitionLanguages).toEqual(['en', 'zh']);
  await controller.select('zh');
  expect(
    languageControls(controller).control.querySelectorAll(
      '.multi-select-pill .extra-setting-button',
    ),
  ).toHaveLength(0);
  controller.dispose();
});

it('keeps an unavailable input pack out of the active languages and allows retry', async () => {
  const { controller, download } = harness('en');
  await controller.start();
  download.mockResolvedValueOnce({ status: 404, text: '' });
  await controller.add('zh');
  const { row, chips } = languageControls(controller);
  expect(chips.map((chip) => chip.textContent)).toEqual(['English']);
  expectDefined(row.querySelector<HTMLElement>('[aria-label="Retry 简体中文"]')).click();
  await vi.waitFor(() => {
    expect(controller.service.packs.has('zh')).toBe(true);
  });
  expect(languageControls(controller).chips.map((chip) => chip.textContent)).toEqual([
    'English',
    '简体中文',
  ]);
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
