import * as http from 'node:http';
import { expect, it } from 'vitest';
import { listenMcp } from '../src/mcp/http';

it('serves only native clients on the exact loopback endpoint and can rotate authorization', async () => {
  let auth: string | undefined;
  const server = await listenMcp(http, 0, {
    secret: () => auth,
    handler: async (request) => new Response(await request.text()),
    onError: () => {
      throw new Error('unexpected network error');
    },
  });
  try {
    const url = server.url;
    const post = (headers: Record<string, string>) =>
      globalThis.fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: '{}',
      });
    expect((await post({ Origin: 'null' })).status).toBe(403);
    expect((await post({ Origin: 'https://example.org' })).status).toBe(403);
    expect((await post({ 'Content-Type': 'text/plain' })).status).toBe(415);
    expect(await (await post({})).text()).toBe('{}');
    auth = 'abc';
    expect((await post({})).status).toBe(401);
    expect((await post({ Authorization: 'Bearer abc' })).status).toBe(200);
    auth = 'xyz';
    expect((await post({ Authorization: 'Bearer abc' })).status).toBe(401);
    await expect(
      listenMcp(http, Number(new URL(url).port), {
        secret: () => auth,
        handler: async () => new Response(),
        onError: () => {},
      }),
    ).rejects.toMatchObject({ code: 'EADDRINUSE' });
    const status = await new Promise<number | undefined>((resolve, reject) => {
      http
        .get(url, { headers: { Host: 'example.org' } }, (res) => {
          res.resume();
          resolve(res.statusCode);
        })
        .on('error', reject);
    });
    expect(status).toBe(403);
  } finally {
    server.close();
  }
  await expect(globalThis.fetch(server.url)).rejects.toThrow();
});

it('rechecks credentials after reading a request body', async () => {
  let count = 0;
  let handled = false;
  const server = await listenMcp(http, 0, {
    secret: () => (++count === 1 ? 'first' : 'rotated'),
    handler: async () => {
      handled = true;
      return new Response();
    },
    onError: () => {
      throw new Error('unexpected network error');
    },
  });
  try {
    const response = await globalThis.fetch(server.url, {
      method: 'POST',
      headers: { Authorization: 'Bearer first', 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(response.status).toBe(401);
    expect(handled).toBe(false);
  } finally {
    server.close();
  }
});
