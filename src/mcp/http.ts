// Only desktopMcp resolves this module at runtime. Keep its socket types local to this adapter.
type DesktopHttp = ReturnType<typeof process.getBuiltinModule<'http'>>;
type IncomingMessage = InstanceType<DesktopHttp['IncomingMessage']>;
type ServerResponse = InstanceType<DesktopHttp['ServerResponse']>;
export type McpHttpRuntime = Pick<DesktopHttp, 'createServer'>;
export interface McpListener {
  url: string;
  close(): void;
}
const maxBody = 4 * 1024 * 1024;

function reject(response: ServerResponse, status: number): void {
  response
    .writeHead(status, {
      'Cache-Control': 'no-store',
      Connection: 'close',
      ...(status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {}),
    })
    .end();
}

function authorized(header: string | undefined, secret: string): boolean {
  const expected = `Bearer ${secret}`;
  if (header?.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= header.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

/** Raw headers are checked here, before the browser Request constructor can
 * coalesce duplicates or discard forbidden headers. No browser CORS access. */
export interface Endpoint {
  secret(): string | undefined;
  handler(request: Request): Promise<Response>;
  onError(error: Error): void;
  onLost?(error: Error): void;
}
function denied(
  request: IncomingMessage,
  host: string,
  token: string | undefined,
): number | undefined {
  const { headersDistinct: raw, headers, method } = request;
  if (
    raw['host']?.length !== 1 ||
    headers.host !== host ||
    raw['origin'] !== undefined ||
    raw['sec-fetch-site'] !== undefined ||
    raw['access-control-request-method'] !== undefined
  )
    return 403;
  if (request.url !== '/mcp') return 404;
  if (!['GET', 'POST', 'DELETE'].includes(method ?? '')) return 405;
  return denyCredentials(request, token);
}
function denyCredentials(request: IncomingMessage, token: string | undefined): number | undefined {
  if (
    token !== undefined &&
    (request.headersDistinct['authorization']?.length !== 1 ||
      !authorized(request.headers.authorization, token))
  )
    return 401;
  return undefined;
}
function forward(request: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [key, values] of Object.entries(request.headersDistinct)) {
    if (
      key === 'accept' ||
      key === 'content-type' ||
      key === 'last-event-id' ||
      key.startsWith('mcp-')
    ) {
      for (const value of values ?? []) headers.append(key, value);
    }
  }
  return headers;
}
async function bodyOf(request: IncomingMessage): Promise<string | number> {
  const { headers } = request;
  if (
    request.headersDistinct['content-type']?.length !== 1 ||
    headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json'
  )
    return 415;
  if (Number(headers['content-length']) > maxBody) return 413;
  request.setEncoding('utf8');
  let body = '';
  for await (const chunk of request as AsyncIterable<string>) {
    body += chunk;
    if (body.length > maxBody) return 413;
  }
  return new TextEncoder().encode(body).length > maxBody ? 413 : body;
}

async function serve(
  request: IncomingMessage,
  response: ServerResponse,
  host: string,
  endpoint: Endpoint,
): Promise<void> {
  const token = endpoint.secret();
  const status = denied(request, host, token);
  if (status !== undefined) {
    reject(response, status);
    return;
  }
  const controller = new AbortController();
  response.on('close', () => {
    if (!response.writableFinished) controller.abort();
  });
  const options: RequestInit = {
    method: request.method ?? 'POST',
    signal: controller.signal,
    headers: forward(request),
  };
  if (request.method === 'POST') {
    const body = await bodyOf(request);
    if (typeof body === 'number') {
      reject(response, body);
      return;
    }
    options.body = body;
  }
  controller.signal.throwIfAborted();
  if (token !== endpoint.secret()) {
    reject(response, 401);
    return;
  }
  const result = await endpoint.handler(new Request(`http://${host}/mcp`, options));
  if (response.destroyed) await result.body?.cancel();
  else await forwardResponse(result, response);
}
async function forwardResponse(result: Response, response: ServerResponse): Promise<void> {
  result.headers.forEach((value, key) => response.setHeader(key, value));
  response.setHeader('Cache-Control', 'no-store');
  response.writeHead(result.status);
  const reader = result.body?.getReader();
  if (reader === undefined) {
    response.end();
    return;
  }
  const cancel = (): void => {
    void reader.cancel().catch(() => {
      console.debug('[abyss-tasks] MCP response stream was already unavailable on disconnect.');
    });
  };
  response.once('close', cancel);
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done || response.destroyed) break;
      if (!response.write(part.value)) await drain(response);
    }
    if (!response.destroyed) response.end();
  } finally {
    response.off('close', cancel);
    reader.releaseLock();
  }
}
function drain(response: ServerResponse): Promise<void> {
  return new Promise<void>((resolve) => {
    const ready = (): void => {
      response.off('close', ready);
      response.off('drain', ready);
      resolve();
    };
    response.once('close', ready).once('drain', ready);
    if (response.destroyed) ready();
  });
}

export function listenMcp(
  runtime: McpHttpRuntime,
  port: number,
  endpoint: Endpoint,
  signal?: AbortSignal,
): Promise<McpListener> {
  return new Promise((resolve, rejectStart) => {
    signal?.throwIfAborted();
    let host = '';
    let stopped = false;
    const server = runtime.createServer(
      { maxHeaderSize: 16384, headersTimeout: 10000, requestTimeout: 30000 },
      (request, response) => {
        void serve(request, response, host, endpoint).catch((error: unknown) => {
          if (response.destroyed) return;
          if (!response.headersSent) reject(response, 500);
          else response.destroy();
          endpoint.onError(error instanceof Error ? error : new Error('MCP request failed.'));
        });
      },
    );
    server.maxConnections = 64;
    const abort = (): void => {
      stop(new Error('MCP stopped.'));
    };
    const timeout = window.setTimeout(() => {
      stop(new Error('MCP port timed out.'));
    }, 10000);
    const clearPending = (): void => {
      window.clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
    };
    function stop(error?: Error): void {
      if (stopped) return;
      stopped = true;
      clearPending();
      server.close();
      server.closeAllConnections();
      if (error === undefined) return;
      if (host.length === 0) rejectStart(error);
      else if (endpoint.onLost !== undefined) endpoint.onLost(error);
      else endpoint.onError(error);
    }
    signal?.addEventListener('abort', abort, { once: true });
    server.on('error', stop);
    server.once('close', () => {
      stop(new Error('MCP listener closed unexpectedly.'));
    });
    const ready = (): void => {
      if (stopped) {
        server.close();
        return;
      }
      const address = server.address();
      if (address === null || typeof address === 'string') {
        stop(new Error('Cannot bind the MCP port.'));
        return;
      }
      clearPending();
      host = `127.0.0.1:${String(address.port)}`;
      resolve({
        url: `http://${host}/mcp`,
        close: () => {
          stop();
        },
      });
    };
    try {
      server.once('listening', ready);
      server.listen(port, '127.0.0.1');
    } catch (error) {
      stop(error instanceof Error ? error : new Error('Cannot bind the MCP port.'));
    }
  });
}
