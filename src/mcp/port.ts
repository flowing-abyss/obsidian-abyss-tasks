import type { createServer } from 'node:http';
import { listenMcp, type Endpoint, type McpListener } from './http';

const firstDelay = 1000;
const maxDelay = 60000;

/** Owns one configured port. Only the HTTP socket is replaced on failure.
 * The service keeps the protocol handler, credentials, references and write queue. */
export class McpPort {
  private readonly life = new AbortController();
  private socket: McpListener | undefined;
  private timer: number | undefined;
  private delay = firstDelay;
  private boundAt = 0;
  constructor(
    private readonly runtime: { createServer: typeof createServer },
    private readonly port: number,
    private readonly endpoint: Endpoint,
    private readonly status: (interruption?: unknown) => void,
  ) {}

  get url(): string | undefined {
    return this.socket?.url;
  }

  async start(restore: boolean): Promise<void> {
    try {
      await this.bind();
    } catch (error) {
      if (!restore && !this.life.signal.aborted) throw error;
      this.retry(error);
    }
  }

  private async bind(): Promise<void> {
    const signal = this.life.signal;
    const socket = await listenMcp(
      this.runtime,
      this.port,
      {
        ...this.endpoint,
        onLost: (error) => {
          if (performance.now() - this.boundAt >= maxDelay) this.delay = firstDelay;
          this.socket = undefined;
          this.retry(error);
        },
      },
      signal,
    );
    if (signal.aborted || this.timer !== undefined) socket.close();
    else {
      this.socket = socket;
      this.boundAt = performance.now();
      if (this.delay !== firstDelay) this.status();
    }
  }

  private retry(error: unknown): void {
    if (this.life.signal.aborted || this.timer !== undefined || this.socket !== undefined) return;
    const delay = this.delay;
    this.delay = Math.min(delay * 2, maxDelay);
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      void this.bind().catch((cause: unknown) => {
        this.retry(cause);
      });
    }, delay);
    this.status(delay === firstDelay ? error : undefined);
  }

  close(): void {
    this.life.abort();
    window.clearTimeout(this.timer);
    this.timer = undefined;
    this.socket?.close();
    this.socket = undefined;
  }
}
