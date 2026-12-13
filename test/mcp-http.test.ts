import * as http from 'node:http';
import { expect, it, vi } from 'vitest';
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

it('cancels a stalled response stream when the client disappears', async () => {
  let cancelled = 0;
  const server = await listenMcp(http, 0, {
    secret: () => undefined,
    handler: () =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array([1]));
            },
            cancel() {
              cancelled++;
            },
          }),
        ),
      ),
    onError: () => {
      throw new Error('client disconnect is not a server failure');
    },
  });
  try {
    await new Promise<void>((resolve, reject) => {
      http
        .get(server.url, (res) => {
          res.once('data', () => {
            res.destroy();
            resolve();
          });
        })
        .on('error', reject);
    });
    await expect.poll(() => cancelled, { timeout: 500 }).toBe(1);
  } finally {
    server.close();
  }
});

it('isolates a handler exception from loss of the listener', async () => {
  let requests = 0;
  let errors = 0;
  let lost = 0;
  const server = await listenMcp(http, 0, {
    secret: () => undefined,
    handler: () =>
      ++requests === 1
        ? Promise.reject(new Error('one request'))
        : Promise.resolve(new Response('ready')),
    onError: () => {
      errors++;
    },
    onLost: () => {
      lost++;
    },
  });
  try {
    expect((await globalThis.fetch(server.url)).status).toBe(500);
    expect(await (await globalThis.fetch(server.url)).text()).toBe('ready');
  } finally {
    server.close();
  }
  expect(errors).toBe(1);
  expect(lost).toBe(0);
});

it.each(['timeout', 'abort'])(
  'releases a stalled bind on %s and rejects late activation',
  async (action) => {
    const socket = http.createServer();
    const controller = new AbortController();
    const listen = socket.listen.bind(socket);
    const close = vi.spyOn(socket, 'close');
    vi.spyOn(socket, 'listen').mockReturnValue(socket);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const pending = listenMcp(
        { createServer: () => socket },
        0,
        {
          secret: () => undefined,
          handler: () => Promise.resolve(new Response()),
          onError: () => {
            throw new Error('unexpected error');
          },
        },
        controller.signal,
      );
      const rejected = expect(pending).rejects.toThrow(
        action === 'timeout' ? /timed out/u : /stopped/u,
      );
      if (action === 'abort') controller.abort();
      await vi.advanceTimersByTimeAsync(10000);
      await rejected;
      expect(close).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
      await new Promise<void>((resolve) => {
        listen(0, '127.0.0.1', resolve);
      });
      expect(socket.listening).toBe(false);
    } finally {
      socket.close();
      vi.useRealTimers();
    }
  },
);
