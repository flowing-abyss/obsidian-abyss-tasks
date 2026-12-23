import * as http from 'node:http';
import { Platform } from 'obsidian';
import { expect, it, vi } from 'vitest';
import { McpService, configFor, desktopMcp } from '../src/mcp/settings';
import { CalendarSettingsTab } from '../src/settings/SettingsTab';
import { expectDefined, useRealMoment } from './helpers';
import { mcpHarness, mcpStore } from './support/mcpHarness';
useRealMoment();

it('only acquires the HTTP listener on desktop, even with synced MCP enabled', async () => {
  const { app, open, plugin } = await mcpHarness({});
  const preferences = mcpStore();
  await preferences.saveDesktopMcp({ enabled: true, port: 27124, authorization: true });
  const desktop = vi.spyOn(Platform, 'isDesktop', 'get').mockReturnValue(false);
  const getBuiltinModule = vi.fn(() => http);
  try {
    vi.stubGlobal('window', { process: { getBuiltinModule } });
    expect(desktopMcp(app, open, { version: 'test', preferences })).toBeUndefined();
    expect(getBuiltinModule).not.toHaveBeenCalled();
    desktop.mockReturnValue(true);
    const service = desktopMcp(app, open, { version: 'test', preferences });
    expect(service).toBeInstanceOf(McpService);
    expect(getBuiltinModule).toHaveBeenCalledExactlyOnceWith('http');
    await service?.close();
  } finally {
    vi.unstubAllGlobals();
    desktop.mockRestore();
    plugin.onunload();
  }
});

it('uses minimal working config for each client and keeps authorized config explicit', () => {
  const url = 'http://127.0.0.1:27124/mcp';
  expect(configFor('Codex', url)).toBe(`[mcp_servers.abyss_tasks]\nurl = "${url}"`);
  expect(JSON.parse(configFor('Claude Code', url))).toEqual({
    mcpServers: { abyss_tasks: { type: 'http', url } },
  });
  expect(configFor('Codex', url, 'secret')).toContain('Bearer secret');
  expect(configFor('Claude Code', url, 'secret')).toContain('Bearer secret');
});
it('rotates a local credential without leaking it to settings, restores auth on startup and refuses a missing credential', async () => {
  const { plugin, app, open } = await mcpHarness({});
  const local = new Map<string, unknown>();
  let secret: string | null = null;
  Object.defineProperties(app, {
    loadLocalStorage: { value: (k: string) => local.get(k) },
    saveLocalStorage: { value: (k: string, v: unknown) => local.set(k, v) },
    secretStorage: {
      value: {
        getSecret: () => secret,
        setSecret: (_k: string, v: string) => {
          secret = v;
        },
      },
    },
  });
  const preferences = mcpStore();
  const create = () => new McpService(app, http, open, { version: 'test', preferences });
  const first = create();
  const socket = http.createServer();
  await new Promise<void>((resolve) => {
    socket.listen(0, '127.0.0.1', resolve);
  });
  const address = socket.address();
  if (address === null || typeof address === 'string') throw new Error('test port');
  const port = address.port;
  const attempted = { enabled: true, port, authorization: false };
  await expect(first.configure(attempted)).rejects.toMatchObject({ code: 'EADDRINUSE' });
  const section = document.createElement('div');
  first.render(section);
  expect(section.textContent).toContain('Port');
  await new Promise<void>((resolve) => {
    socket.close(() => {
      resolve();
    });
  });
  try {
    expect(first.settings.enabled).toBe(false);
    await first.configure({ enabled: true, port, authorization: false });
    expect(secret).toBeNull();
    const url = `http://127.0.0.1:${String(port)}/mcp`;
    expect((await globalThis.fetch(url)).status).not.toBe(401);
    await first.configure({ ...first.settings, authorization: true });
    const old = first.token();
    expect(preferences.readDesktopMcp()).toEqual({ enabled: true, port, authorization: true });
    expect(local.has('abyss-tasks-mcp')).toBe(false);
    expect((await globalThis.fetch(url)).status).toBe(401);
    expect(JSON.stringify([...local])).not.toContain(old);
    await first.configure(first.settings, true);
    expect(first.token()).not.toBe(old);
    expect(
      (await globalThis.fetch(url, { headers: { Authorization: `Bearer ${old}` } })).status,
    ).toBe(401);
    await first.close();
    const next = create();
    await next.start();
    expect((await globalThis.fetch(url)).status).toBe(401);
    await next.close();
    app.secretStorage.setSecret('abyss-tasks-mcp-token', '');
    await expect(create().start()).rejects.toThrow();
    await expect(globalThis.fetch(url)).rejects.toThrow();
    await preferences.saveDesktopMcp({ enabled: false, port, authorization: true });
    const synced = create();
    try {
      await synced.start();
      await synced.configure({ ...synced.settings, enabled: true });
      expect(synced.token()).toHaveLength(64);
      expect((await globalThis.fetch(url)).status).toBe(401);
      const issued = synced.token();
      await synced.configure({ ...synced.settings, enabled: false });
      await synced.configure({ ...synced.settings, enabled: true });
      expect(synced.token()).toBe(issued);
    } finally {
      await synced.close();
    }
  } finally {
    await first.close();
    plugin.onunload();
  }
});

it('migrates disabled legacy preferences once and prefers the synced desktop record', async () => {
  const { plugin, app, open } = await mcpHarness({});
  const preferences = mcpStore();
  const legacy = { enabled: false, port: 35281, authorization: true };
  const local = new Map<string, unknown>([['abyss-tasks-mcp', legacy]]);
  vi.spyOn(app, 'loadLocalStorage').mockImplementation((key) => local.get(key));
  vi.spyOn(app, 'saveLocalStorage').mockImplementation((key, value) => {
    local.set(key, value);
  });
  const make = () => new McpService(app, http, open, { version: 'test', preferences });
  const first = make(),
    second = make();
  try {
    const save = vi
      .spyOn(preferences, 'saveDesktopMcp')
      .mockRejectedValueOnce(new Error('Read only'));
    await expect(first.start()).rejects.toThrow('Read only');
    expect(local.get('abyss-tasks-mcp')).toEqual(legacy);
    await first.start();
    expect(preferences.readDesktopMcp()).toEqual(legacy);
    expect(local.get('abyss-tasks-mcp')).toBeNull();
    local.set('abyss-tasks-mcp', { ...legacy, port: 35282, enabled: true, authorization: false });
    await second.start();
    expect(second.settings).toEqual(legacy);
    expect(local.get('abyss-tasks-mcp')).toBeNull();
    expect(save).toHaveBeenCalledTimes(2);
  } finally {
    await first.close();
    await second.close();
    plugin.onunload();
  }
});

it('does not reject a confirmed policy when retiring the device copy fails', async () => {
  const { plugin, app, open } = await mcpHarness({});
  const preferences = mcpStore();
  const legacy = { enabled: false, port: 35281, authorization: false };
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(app, 'loadLocalStorage').mockReturnValue(legacy);
  vi.spyOn(app, 'saveLocalStorage').mockImplementationOnce(() => {
    throw new Error('device storage unavailable');
  });
  const service = new McpService(app, http, open, { version: 'test', preferences });
  try {
    await service.start();
    expect(preferences.readDesktopMcp()).toEqual(legacy);
    expect(service.settings).toEqual(legacy);
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
    await service.close();
    plugin.onunload();
  }
});

it('keeps the MCP controls when the provider changes and preserves the port draft on redraw', async () => {
  const { app, open, plugin } = await mcpHarness({});
  const service = new McpService(app, http, open, { version: 'test', preferences: mcpStore() });
  plugin.mcp = service;
  const tab = new CalendarSettingsTab(app, plugin);
  document.body.appendChild(tab.containerEl);
  tab.containerEl.addClass('vertical-tab-content');
  try {
    service.settings = { enabled: true, port: 32141, authorization: false };
    tab.display();
    const settings = expectDefined(
      tab.containerEl.querySelector<HTMLElement>('[data-section-title="Command mode"]'),
    );
    expect(settings.textContent).toContain('Enable MCP');
    expectDefined(
      settings.querySelector<HTMLButtonElement>('.abyss-settings-section-header'),
    ).click();
    const provider = expectDefined(
      settings.querySelector<HTMLSelectElement>('.abyss-provider-picker select'),
    );
    provider.value = 'openai';
    provider.dispatchEvent(new Event('change'));
    await vi.waitFor(() => {
      expect(settings.textContent).toContain('OpenAI API key');
    });
    expect(settings.textContent).toContain('Enable MCP');
    expect(settings.querySelectorAll('.abyss-mcp-settings')).toHaveLength(1);
    const group = expectDefined(settings.querySelector<HTMLElement>('.abyss-mcp-settings'));
    const port = expectDefined(group.querySelector<HTMLInputElement>('input'));
    port.value = '32142';
    port.dispatchEvent(new Event('input'));
    const button = expectDefined(group.querySelector<HTMLButtonElement>('button'));
    button.focus();
    expect(document.activeElement).toBe(button);
    const scroller = tab.containerEl;
    scroller.scrollTop = 742;
    const empty = group.empty.bind(group);
    vi.spyOn(group, 'empty').mockImplementation(() => {
      empty();
      scroller.scrollTop = 0;
    });
    const save = vi.spyOn(service, 'configure').mockResolvedValue(undefined);
    button.click();
    await vi.waitFor(() => {
      expect(button.isConnected).toBe(false);
    });
    expect(save).toHaveBeenCalledWith({ ...service.settings, port: 32142 });
    expect(scroller.scrollTop).toBe(742);
    expect(document.activeElement?.textContent).toBe('Apply');
    expect(group.querySelector('input')?.value).toBe('32142');
  } finally {
    tab.hide();
    tab.containerEl.remove();
    plugin.onunload();
  }
});
