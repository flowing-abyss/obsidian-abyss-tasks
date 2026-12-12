import * as http from 'node:http';
import { expect, it } from 'vitest';
import { McpService, configFor } from '../src/mcp/settings';
import { useRealMoment } from './helpers';
import { mcpHarness } from './support/mcpHarness';
useRealMoment();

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
  const create = () => new McpService(app, http, open, 'test');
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
  } finally {
    await first.close();
    plugin.onunload();
  }
});
