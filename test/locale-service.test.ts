import type { RequestUrlParam } from 'obsidian';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LocaleService,
  resolveLocale,
  type LocaleFailure,
  type LocaleId,
  type LocalePack,
} from '../src/languages/LocaleService';
import { ObsidianLocaleStorage } from '../src/languages/ObsidianLocaleStorage';
import { isLocaleId } from '../src/tasks/infrastructure/input/languageRegistry';

const url = 'https://raw.githubusercontent.com/flowing-abyss/obsidian-abyss-tasks/master/i18n/';
const dir = '.custom/plugins/installed-as-alias';
const ru = `${dir}/locales/ru.json`;
const zh = `${dir}/locales/zh.json`;
const id = 'abyss-tasks';
const russian: LocalePack = {
  schemaVersion: 1,
  locale: 'ru',
  ui: { 'calendar.today': 'Сегодня' },
  command: { 'Add dependency': 'Добавить зависимость' },
  dates: { today: ['сегодня'] },
  recurrence: { daily: ['ежедневно'] },
};
const chinese: LocalePack = {
  schemaVersion: 1,
  locale: 'zh',
  ui: { 'calendar.today': '今天' },
  command: { 'Add dependency': '添加依赖' },
  dates: { today: ['今天'] },
  recurrence: { daily: ['每天'] },
};
const ok = (payload: unknown) => ({ status: 200, text: JSON.stringify(payload) });
const offline = () => Promise.reject(new Error('Sensitive vault path'));
function deferred<T = ReturnType<typeof ok>>() {
  let finish: (value: T) => void = () => {
    throw Error('Deferred response missing');
  };
  const response = new Promise<T>((resolve) => {
    finish = resolve;
  });
  return { finish, response };
}
function memoryVault() {
  const files = new Map<string, string>();
  const folders = new Set<string>();
  const adapter = {
    exists: (path: string) => Promise.resolve(files.has(path) || folders.has(path)),
    read: (path: string) => Promise.resolve(files.get(path) ?? ''),
    write(path: string, text: string) {
      files.set(path, text);
      return Promise.resolve();
    },
    mkdir(path: string) {
      folders.add(path);
      return Promise.resolve();
    },
    remove(path: string) {
      files.delete(path);
      return Promise.resolve();
    },
    process(path: string, update: (value: string) => string) {
      const result = update(files.get(path) ?? '');
      files.set(path, result);
      return Promise.resolve(result);
    },
  };
  return { files, folders, adapter, configDir: '.custom' };
}

function fixture() {
  const vault = memoryVault();
  const requests: RequestUrlParam[] = [];
  const download = vi.fn((request: RequestUrlParam) =>
    Promise.resolve(ok(request.url.endsWith('/zh.json') ? chinese : russian)),
  );
  const failures: Array<{ error: LocaleFailure; explicit: boolean }> = [];
  const changes = vi.fn<() => void>();
  const storage = new ObsidianLocaleStorage(vault, { id, dir }, (request) => {
    requests.push(request);
    return download(request);
  });
  const create = (version = '2.4.4') =>
    new LocaleService({
      version,
      storage,
      onFailure: (error, explicit) => {
        failures.push({ error, explicit });
      },
      onChange: changes,
    });
  return { create, vault, requests, download, failures, changes, storage };
}
const settle = async () => {
  await vi.advanceTimersByTimeAsync(0);
};
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('language selection', () => {
  it.each([
    ['en-US', 'en'],
    ['ru', 'ru'],
    ['RU_ru', 'ru'],
    ['ru-KZ', 'ru'],
    ['zh', 'zh'],
    ['zh-CN', 'zh'],
    ['zh-hans-SG', 'zh'],
    ['zh_Hans', 'zh'],
    ['zh-SG', 'zh'],
    ['zh-TW', 'en'],
    ['zh-Hant-CN', 'en'],
    ['zh-HK', 'en'],
    ['tr', 'en'],
    ['rus', 'en'],
    ['ru-../zh', 'en'],
  ])('resolves %s to %s', (host, expected) => {
    expect(resolveLocale(host)).toBe(expected);
  });

  it('keeps inherited Russian recognition and English local until a pack is selected', async () => {
    const { create, requests, vault } = fixture();
    const service = create();
    await service.start('en', ['en', 'ru']);
    await service.change('en');
    await service.add('en');
    await service.retry('en');
    expect(requests).toEqual([]);
    expect(vault.files.size).toBe(0);
    await service.change('ru');
    expect(service.current).toEqual(russian);
    expect(requests).toEqual([{ url: `${url}ru.json`, throw: false }]);
    expect(vault.folders).toEqual(new Set([`${dir}/locales`]));
    expect([...vault.files.keys()]).toEqual([ru]);
    await service.change('en');
    expect(service.current).toBeUndefined();
    await service.change('ru');
    await service.remove('ru');
    expect(service.current).toEqual(russian);
    expect(requests).toHaveLength(1);
    service.dispose();
    const restarted = create();
    await restarted.start('ru', ['ru']);
    await settle();
    expect(restarted.current).toEqual(russian);
    expect(requests).toHaveLength(1);
  });

  it('adds and removes a recognition pack separately from the active interface', async () => {
    const { create, requests, vault } = fixture();
    const service = create();
    await service.start('ru', ['ru', 'en']);
    await settle();
    await service.add('zh');
    expect(service.packs.get('zh')).toEqual(chinese);
    expect(service.current).toEqual(russian);
    await service.remove('en');
    await service.remove('zh');
    expect(service.packs.has('zh')).toBe(false);
    expect([...vault.files.keys()]).toEqual([ru]);
    await service.add('zh');
    expect(requests.map((request) => request.url)).toEqual([
      `${url}ru.json`,
      `${url}zh.json`,
      `${url}zh.json`,
    ]);
  });

  it('refreshes cached packs once on a real upgrade and skips downgrades', async () => {
    const { create, requests, download } = fixture();
    const first = create('2.9.9');
    await first.start('en', ['en']);
    await first.add('ru');
    await first.add('zh');
    first.dispose();
    const upgraded = create('2.10.0');
    const next = { ...russian, ui: { 'calendar.today': 'Обновлено' } };
    download.mockImplementation((request) =>
      Promise.resolve(ok(request.url.endsWith('/ru.json') ? next : chinese)),
    );
    await upgraded.start('ru', ['en', 'ru', 'zh']);
    await settle();
    expect(upgraded.current).toEqual(next);
    expect(upgraded.packs.get('zh')).toEqual(chinese);
    upgraded.dispose();
    const rollback = create('2.9.9');
    await rollback.start('ru', ['ru', 'zh']);
    await settle();
    expect(rollback.current).toEqual(next);
    expect(requests.map((request) => request.url).sort((a, b) => a.localeCompare(b))).toEqual([
      `${url}ru.json`,
      `${url}ru.json`,
      `${url}zh.json`,
      `${url}zh.json`,
    ]);
  });
});

describe('durable failures', () => {
  it('reloads a full 1 MiB UTF-8 upgrade with its cache envelope and rejects one extra byte', async () => {
    const { create, download, requests } = fixture();
    const first = create();
    await first.add('ru');
    first.dispose();
    const ui: Record<string, string> = { last: '' };
    for (let i = 0; i < 255; i++) ui[String(i)] = 'x'.repeat(4096);
    const pack = { ...russian, ui };
    const bytes = () => new TextEncoder().encode(JSON.stringify(pack)).byteLength;
    ui['last'] = 'y'.repeat(1_048_576 - bytes());
    expect(bytes()).toBe(1_048_576);
    download.mockResolvedValue(ok(pack));
    const upgrade = create('2.5.0');
    await upgrade.start('ru', []);
    await settle();
    expect(upgrade.current?.ui['last']).toBe(ui['last']);
    upgrade.dispose();
    const reload = create('2.5.0');
    await reload.start('ru', []);
    await settle();
    expect(reload.current?.ui['last']).toBe(ui['last']);
    expect(requests).toHaveLength(2);
    download.mockResolvedValue({ status: 200, text: `${JSON.stringify(pack)} ` });
    await reload.retry('ru');
    expect(reload.errors.get('ru')?.reason).toBe('invalid');
    expect(reload.current?.ui['last']).toBe(ui['last']);
  });

  it.each(['marker', 'pack'])(
    'recovers a committed %s after its first readback fails',
    async (step) => {
      const { create, vault, download, failures } = fixture();
      const service = create();
      const failRead = () => {
        vi.spyOn(vault.adapter, 'read').mockRejectedValueOnce(Error('read interrupted'));
      };
      if (step === 'marker') failRead();
      else
        download.mockImplementationOnce(() => {
          failRead();
          return Promise.resolve(ok(russian));
        });
      await service.change('ru');
      expect(service.current).toBeUndefined();
      expect(failures).toEqual([{ error: { locale: 'ru', reason: 'storage' }, explicit: true }]);
      await service.retry('ru');
      expect(service.current).toEqual(russian);
      expect(service.errors.size).toBe(0);
      expect(failures).toHaveLength(1);
    },
  );

  it('refuses unrelated content after an ambiguous write', async () => {
    const { create, vault } = fixture();
    const service = create();
    vi.spyOn(vault.adapter, 'read').mockRejectedValueOnce(Error('read interrupted'));
    await service.change('ru');
    vault.files.set(ru, 'unrelated data');
    await service.retry('ru');
    expect(service.errors.get('ru')?.reason).toBe('storage');
    expect(vault.files.get(ru)).toBe('unrelated data');
    expect(service.current).toBeUndefined();
  });

  it('caps retries, reports one sanitized explicit failure and waits for manual retry after reload', async () => {
    const { create, requests, download, failures } = fixture();
    download.mockImplementation(offline);
    const service = create();
    await service.start('en', ['en']);
    const work = service.add('ru');
    await settle();
    expect(requests).toHaveLength(1);
    await vi.runAllTimersAsync();
    await work;
    expect(requests).toHaveLength(3);
    expect(service.packs.size).toBe(0);
    expect(failures).toEqual([{ error: { locale: 'ru', reason: 'network' }, explicit: true }]);
    service.dispose();
    const restart = create();
    await restart.start('ru', ['ru', 'en']);
    await vi.runAllTimersAsync();
    expect(requests).toHaveLength(3);
    expect(restart.current).toBeUndefined();
    expect(restart.errors.has('ru')).toBe(true);
    download.mockResolvedValue(ok(russian));
    await restart.retry('ru');
    expect(restart.current).toEqual(russian);
    expect(restart.errors.size).toBe(0);
    expect(requests).toHaveLength(4);
  });

  it('keeps an explicitly requested input language available for retry after a failed addition', async () => {
    const { create, requests, download } = fixture();
    download.mockResolvedValueOnce({ status: 404, text: 'Not yet published' });
    const service = create();
    await service.add('zh');
    service.dispose();
    const restored = create();
    await restored.start('en', ['en', 'zh']);
    await settle();
    expect(restored.errors.has('zh')).toBe(true);
    expect(requests).toHaveLength(1);
    await restored.retry('zh');
    expect(restored.packs.get('zh')).toEqual(chinese);
    expect(restored.current).toBeUndefined();
    expect(restored.errors.size).toBe(0);
  });

  it('offers retry for a synced recognition preference without its local pack', async () => {
    const { create, requests } = fixture();
    const service = create();
    await service.start('en', ['en', 'ru', 'zh']);
    await settle();
    expect(requests).toEqual([]);
    expect(service.errors.has('ru')).toBe(false);
    expect(service.errors.get('zh')?.reason).toBe('unavailable');
    await service.retry('zh');
    expect(service.packs.get('zh')).toEqual(chinese);
    expect(service.errors.size).toBe(0);
    expect(requests).toHaveLength(1);
  });

  it('recovers after a transient server error without a notice', async () => {
    const { create, requests, download, failures } = fixture();
    download.mockResolvedValueOnce({ status: 503, text: 'temporarily unavailable' });
    const service = create();
    const work = service.change('zh');
    await vi.runAllTimersAsync();
    await work;
    expect(service.current).toEqual(chinese);
    expect(requests).toHaveLength(2);
    expect(failures).toEqual([]);
  });

  it('keeps the previous data and failed upgrade marker through restart', async () => {
    const { create, requests, download, failures } = fixture();
    const first = create();
    await first.start('ru', []);
    await settle();
    first.dispose();
    download.mockResolvedValue({ status: 503, text: 'error' });
    const upgraded = create('2.4.5');
    await upgraded.start('ru', []);
    await vi.runAllTimersAsync();
    expect(upgraded.current).toEqual(russian);
    expect(failures).toEqual([{ error: { locale: 'ru', reason: 'network' }, explicit: false }]);
    upgraded.dispose();
    const reload = create('2.4.5');
    await reload.start('ru', []);
    await vi.runAllTimersAsync();
    expect(requests).toHaveLength(4);
    expect(reload.current).toEqual(russian);
    expect(reload.errors.has('ru')).toBe(true);
  });

  it.each([
    { status: 404, text: 'Not found' },
    { status: 200, text: '{' },
    ok({ ...russian, schemaVersion: 2 }),
    ok(chinese),
    ok({ ...russian, ui: { key: '<script>run()</script>' } }),
    ok({ ...russian, ui: { constructor: 'unknown' } }),
    ok({ ...russian, ui: { key: 42 } }),
    ok({ ...russian, recurrence: { daily: 'invalid' } }),
    ok({ ...russian, dates: { tomorrow: ['(.*)*'] } }),
    ok({ ...russian, command: [] }),
    ok({ ...russian, script: 'unsafe' }),
    ok({ ...russian, ui: { key: 'x'.repeat(1_100_000) } }),
  ])('rejects invalid response %# once and keeps the last known good data', async (response) => {
    const { create, requests, download, failures } = fixture();
    const service = create();
    await service.start('ru', []);
    await settle();
    download.mockResolvedValue(response);
    await service.retry('ru');
    expect(service.current).toEqual(russian);
    expect(requests).toHaveLength(2);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.explicit).toBe(true);
    service.dispose();
    const reload = create();
    await reload.start('ru', []);
    expect(reload.current).toEqual(russian);
  });

  it('does not overwrite or delete unrecognized local files', async () => {
    const { vault, create, requests } = fixture();
    vault.files.set(ru, 'unrelated data');
    const service = create();
    await service.start('ru', ['ru']);
    expect(service.errors.get('ru')?.reason).toBe('storage');
    await service.retry('ru');
    await service.change('en');
    await service.remove('ru');
    expect(vault.files.get(ru)).toBe('unrelated data');
    expect(requests).toHaveLength(0);
  });

  it('refuses changed contents inside the adapter transaction', async () => {
    const { vault, create, failures } = fixture();
    const service = create();
    await service.start('en', []);
    await service.change('ru');
    const original = vault.adapter.process.bind(vault.adapter);
    vault.adapter.process = (path, update) => {
      vault.files.set(path, 'changed externally');
      return original(path, update);
    };
    await service.retry('ru');
    expect(service.current).toEqual(russian);
    expect(vault.files.get(ru)).toBe('changed externally');
    expect(failures).toEqual([{ error: { locale: 'ru', reason: 'storage' }, explicit: true }]);
  });

  it('keeps valid local data on failed replacement and never publishes unconfirmed content', async () => {
    const { vault, create, download, failures } = fixture();
    const first = create();
    await first.start('ru', []);
    await settle();
    first.dispose();
    download.mockImplementation(() => {
      vault.adapter.process = () => Promise.reject(Error('not writable'));
      return Promise.resolve(ok({ ...russian, ui: { 'calendar.today': 'Обновлено' } }));
    });
    const upgrade = create('3.0.0');
    await upgrade.start('ru', []);
    await settle();
    expect(upgrade.current).toEqual(russian);
    expect(failures).toEqual([{ error: { locale: 'ru', reason: 'storage' }, explicit: false }]);
    const reload = create('3.0.0');
    await reload.start('ru', []);
    expect(reload.current).toEqual(russian);
  });
});

describe('download lifetime', () => {
  it('supports hosts without AbortSignal.throwIfAborted', async () => {
    vi.spyOn(AbortSignal.prototype, 'throwIfAborted').mockImplementation(() => {
      throw Error('unsupported');
    });
    const { create } = fixture();
    const service = create();
    await service.change('ru');
    expect(service.current).toEqual(russian);
  });

  it.each(['add', 'remove'] as const)(
    'ignores a delayed startup failure after a successful %s',
    async (action) => {
      const { storage, create, failures } = fixture();
      const delayed = deferred<void>();
      vi.spyOn(storage, 'read').mockImplementationOnce(async () => {
        await delayed.response;
        throw Error('stale read');
      });
      const service = create();
      const startup = service.start('en', ['ru']);
      await service[action]('ru');
      delayed.finish();
      await startup;
      expect(service.packs.has('ru')).toBe(action === 'add');
      expect(service.errors.has('ru')).toBe(false);
      expect(failures).toEqual([]);
    },
  );

  it('returns from startup before network, joins an in-flight request and never replaces the later selection', async () => {
    const { create, download, requests } = fixture();
    const waiting = deferred();
    download.mockReturnValueOnce(waiting.response);
    const service = create();
    await service.start('ru', ['en']);
    await settle();
    expect(service.pending.has('ru')).toBe(true);
    expect(service.current).toBeUndefined();
    const joined = service.change('ru');
    await service.change('zh');
    expect(service.current).toEqual(chinese);
    waiting.finish(ok(russian));
    await joined;
    expect(service.locale).toBe('zh');
    expect(service.current).toEqual(chinese);
    expect(requests).toHaveLength(2);
    expect(service.pending.size).toBe(0);
  });

  it('keeps stale startup reads from undoing a later removal', async () => {
    const { create, vault, storage, requests } = fixture();
    const first = create();
    await first.add('ru');
    first.dispose();
    const cached = vault.files.get(ru);
    const delayed = deferred<string | null>();
    vi.spyOn(storage, 'read').mockReturnValueOnce(delayed.response);
    const service = create('2.5.0');
    const startup = service.start('en', ['en', 'ru']);
    const removal = service.remove('ru');
    await settle();
    delayed.finish(cached ?? null);
    await Promise.all([startup, removal]);
    await settle();
    expect(service.packs.size).toBe(0);
    expect(vault.files.has(ru)).toBe(false);
    expect(requests).toHaveLength(1);
  });

  it('accepts concurrent first installs sharing the same new directory', async () => {
    const { create, vault, failures } = fixture();
    const mkdir = vault.adapter.mkdir.bind(vault.adapter);
    vault.adapter.mkdir = (path) =>
      vault.folders.has(path) ? Promise.reject(Error('Directory exists')) : mkdir(path);
    const service = create();
    await Promise.all([service.add('ru'), service.add('zh')]);
    expect(service.packs.size).toBe(2);
    expect(failures).toEqual([]);
  });

  it('does not expose a cached language as a pending install', async () => {
    const { create } = fixture();
    const service = create();
    await service.add('ru');
    const selected = service.change('ru');
    expect(service.current).toEqual(russian);
    expect(service.pending.size).toBe(0);
    await selected;
  });

  it('prevents a removed language from being reinstalled by a stale request', async () => {
    const { create, download, vault, failures } = fixture();
    const waiting = deferred();
    download.mockReturnValueOnce(waiting.response);
    const service = create();
    await service.start('en', []);
    const work = service.add('zh');
    await settle();
    await service.remove('zh');
    waiting.finish(ok(chinese));
    await work;
    expect(vault.files.has(zh)).toBe(false);
    expect(service.packs.has('zh')).toBe(false);
    expect(service.pending.size).toBe(0);
    expect(failures).toEqual([]);
  });

  it('times out at most three times without blocking the next operation', async () => {
    const { create, download, requests, failures } = fixture();
    download.mockReturnValue(deferred().response);
    const service = create();
    await service.start('zh', []);
    await vi.runAllTimersAsync();
    expect(requests).toHaveLength(3);
    expect(service.pending.size).toBe(0);
    expect(failures).toEqual([{ error: { locale: 'zh', reason: 'network' }, explicit: false }]);
  });

  it.each(['download', 'backoff'])('retires %s timers and subscribers on unload', async (stage) => {
    const { create, download, requests, failures, changes } = fixture();
    const waiting = deferred();
    if (stage === 'download') download.mockReturnValue(waiting.response);
    else download.mockImplementation(offline);
    const service = create();
    await service.start('ru', []);
    await settle();
    expect(vi.getTimerCount()).toBe(1);
    service.dispose();
    const before = changes.mock.calls.length;
    expect(vi.getTimerCount()).toBe(0);
    waiting.finish(ok(russian));
    await vi.runAllTimersAsync();
    expect(requests).toHaveLength(1);
    expect(failures).toEqual([]);
    expect(changes).toHaveBeenCalledTimes(before);
    expect(service.current).toBeUndefined();
  });
});

describe('Obsidian locale paths', () => {
  it('uses the vault configuration directory when manifest.dir is missing', async () => {
    const vault = memoryVault();
    const storage = new ObsidianLocaleStorage(vault, { id }, () => Promise.resolve(ok(russian)));
    const service = new LocaleService({ storage, version: '2.4.4' });
    await service.start('ru', []);
    await settle();
    expect([...vault.files.keys()]).toEqual(['.custom/plugins/abyss-tasks/locales/ru.json']);
  });

  it('refuses unlisted IDs before making a request or using the vault', async () => {
    const { storage, requests, vault } = fixture();
    for (const bad of ['en', '../data', 'ru/../zh', 'ru.json'] as LocaleId[]) {
      await expect(storage.download(bad)).rejects.toThrow();
      await expect(storage.read(bad)).rejects.toThrow();
    }
    expect(requests).toEqual([]);
    expect(vault.files.size).toBe(0);
  });
  it.each(['/vault', '../notes', './test', 'D:\\path', 'plugins/../notes', ''])(
    'refuses unsafe plugin paths %s',
    async (path) => {
      const storage = new ObsidianLocaleStorage(memoryVault(), { dir: path, id });
      await expect(storage.read('ru')).rejects.toThrow();
    },
  );
});

it('rejects unsafe and unknown keys at the registry boundary', () => {
  for (const value of [
    'constructor',
    '__proto__',
    '../ru',
    'ru.json',
    'auto',
    'zh-TW',
    ['ru'],
    null,
  ])
    expect(isLocaleId(value)).toBe(false);
  expect(isLocaleId('en')).toBe(true);
});
