import * as http from 'node:http';
import { setImmediate } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { McpService } from '../src/mcp/settings';
import { expectDefined, useRealMoment } from './helpers';
import { mcpHarness, mcpStore } from './support/mcpHarness';

useRealMoment();
afterEach(() => {
  vi.useRealTimers();
});

async function reserve() {
  const socket = http.createServer();
  await new Promise<void>((resolve) => {
    socket.listen(0, '127.0.0.1', resolve);
  });
  const address = socket.address();
  if (address === null || typeof address === 'string') throw new Error('test port');
  return { socket, port: address.port };
}

async function setup() {
  const { app, plugin, open } = await mcpHarness({});
  const local = new Map<string, unknown>();
  let secret: string | null = null;
  Object.defineProperties(app, {
    loadLocalStorage: { value: (key: string) => local.get(key) },
    saveLocalStorage: { value: (key: string, value: unknown) => local.set(key, value) },
    secretStorage: {
      value: {
        getSecret: () => secret,
        setSecret: (_key: string, value: string) => {
          secret = value;
        },
      },
    },
  });
  const servers: http.Server[] = [];
  const disposed = vi.fn();
  const acquire = vi.fn(() => {
    const api = open();
    return {
      ...api,
      dispose: () => {
        disposed();
        api.dispose();
      },
    };
  });
  const createServer = (...args: Parameters<typeof http.createServer>) => {
    const server = http.createServer(...args);
    servers.push(server);
    return server;
  };
  const preferences = mcpStore();
  const service = new McpService(
    app,
    { createServer: createServer as typeof http.createServer },
    acquire,
    { version: 'test', preferences },
  );
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { socket, port } = await reserve();
  const config = { enabled: true, port, authorization: false };
  const cleanup = async () => {
    await service.close();
    socket.close();
    plugin.onunload();
  };
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  return { service, servers, preferences, acquire, disposed, config, socket, cleanup, warn };
}
async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await setImmediate();
}

it('rebinds after a listener error and close, retaining the same authenticated handler', async () => {
  const { service, servers, acquire, config, socket, cleanup, warn } = await setup();
  socket.close();
  try {
    await service.configure({ ...config, authorization: true });
    const token = service.token();
    const first = expectDefined(servers[0]);
    first.emit('error', new Error('lost listener'));
    first.close();
    await advance(999);
    expect(servers).toHaveLength(1);
    await advance(1);
    expect(servers).toHaveLength(2);
    expect(servers.filter((s) => s.listening)).toHaveLength(1);
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(service.token()).toBe(token);
    expect((await globalThis.fetch(`http://127.0.0.1:${String(config.port)}/mcp`)).status).toBe(
      401,
    );
    expect(warn).toHaveBeenCalledTimes(1);
    await advance(120000);
    expect(servers).toHaveLength(2);
  } finally {
    await cleanup();
  }
});

it('backs off on an occupied startup port and recovers when the port becomes free', async () => {
  const { service, servers, preferences, config, socket, cleanup, warn, acquire } = await setup();
  await preferences.saveDesktopMcp(config);
  try {
    await service.start();
    const section = document.createElement('div');
    service.render(section);
    expect(section.textContent).toContain('Reconnecting');
    const configButtons = [...section.querySelectorAll('button')].filter((b) =>
      ['Codex', 'Claude Code'].includes(b.textContent),
    );
    expect(configButtons.map((b) => b.disabled)).toEqual([true, true]);
    for (const delay of [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]) {
      const count = servers.length;
      await advance(delay - 1);
      expect(servers).toHaveLength(count);
      await advance(1);
      expect(servers).toHaveLength(count + 1);
    }
    expect(warn).toHaveBeenCalledTimes(1);
    socket.close();
    await advance(60000);
    expect(servers.filter((s) => s.listening)).toHaveLength(1);
    expect(section.textContent).not.toContain('Reconnecting');
    expect(configButtons.map((b) => b.disabled)).toEqual([false, false]);
    expect(section.textContent).toContain(`http://127.0.0.1:${String(config.port)}/mcp`);
    expect(acquire).toHaveBeenCalledTimes(1);
  } finally {
    await cleanup();
  }
});

it('keeps only one active socket and no background timer after repeated losses', async () => {
  const { service, servers, config, socket, acquire, cleanup, warn } = await setup();
  socket.close();
  try {
    await service.configure(config);
    const idle = vi.getTimerCount();
    for (let i = 0; i < 50; i++) {
      expectDefined(servers[servers.length - 1]).close();
      await setImmediate();
      expect(vi.getTimerCount()).toBe(idle + 1);
      await advance(60000);
      expect(servers.filter((s) => s.listening)).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(idle);
    }
    expect(servers).toHaveLength(51);
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    await cleanup();
  }
});

it('allows unload in the middle of startup without opening a late socket or reporting a failure', async () => {
  const { service, servers, preferences, config, socket, cleanup, acquire } = await setup();
  socket.close();
  await preferences.saveDesktopMcp(config);
  try {
    const startup = service.start();
    await service.close();
    await startup;
    await advance(120000);
    expect(servers).toHaveLength(0);
    for (const result of acquire.mock.results) {
      if (result.type === 'return') expect((await result.value.ready()).ok).toBe(false);
    }
  } finally {
    await cleanup();
  }
});

it('releases the shared API client once on unload during a port change', async () => {
  const { service, socket, config, cleanup, disposed, servers } = await setup();
  const other = await reserve();
  socket.close();
  other.socket.close();
  try {
    await service.configure(config);
    const applying = service.configure({ ...config, port: other.port });
    await Promise.all([applying, service.close()]);
    await advance(120000);
    expect(servers.some((s) => s.listening)).toBe(false);
    expect(disposed).toHaveBeenCalledTimes(1);
  } finally {
    await cleanup();
  }
});

it.each(['disable', 'unload', 'change port'])('cancels a pending restart on %s', async (action) => {
  const { service, servers, config, socket, cleanup } = await setup();
  const other = await reserve();
  other.socket.close();
  socket.close();
  try {
    await service.configure(config);
    expectDefined(servers[0]).close();
    await setImmediate();
    await advance(1000);
    expect(servers).toHaveLength(2);
    expectDefined(servers[1]).close();
    await setImmediate();
    if (action === 'unload') await service.close();
    else await service.configure({ ...config, enabled: action !== 'disable', port: other.port });
    await advance(180000);
    expect(servers).toHaveLength(action === 'change port' ? 3 : 2);
    expect(servers.filter((s) => s.listening)).toHaveLength(action === 'change port' ? 1 : 0);
  } finally {
    await cleanup();
  }
});

it('keeps the active endpoint and settings on a failed portable save', async () => {
  const { service, socket, config, cleanup, preferences, servers } = await setup();
  const other = await reserve();
  socket.close();
  other.socket.close();
  try {
    await service.configure(config);
    vi.spyOn(preferences, 'saveDesktopMcp').mockRejectedValueOnce(new Error('Read only'));
    await expect(service.configure({ ...config, port: other.port })).rejects.toThrow('Read only');
    expect(service.settings).toEqual(config);
    expect(servers.map((s) => s.listening)).toEqual([true, false]);
    expect(preferences.readDesktopMcp()).toEqual(config);
  } finally {
    await cleanup();
  }
});

it('does not reattach the candidate when unloaded while saving the new port', async () => {
  const { service, socket, config, cleanup, preferences, servers, disposed } = await setup();
  socket.close();
  try {
    vi.spyOn(preferences, 'saveDesktopMcp').mockImplementation(async () => {
      await service.close();
    });
    await service.configure(config);
    await advance(120000);
    expect(servers.map((s) => s.listening)).toEqual([false]);
    expect(disposed).toHaveBeenCalledTimes(1);
    expect(service.settings.enabled).toBe(false);
  } finally {
    await cleanup();
  }
});
