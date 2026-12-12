import type * as Http from 'node:http';
import { Notice, Platform, Setting, type App } from 'obsidian';
import * as z from 'zod/v4';
import type { TasksApiV1 } from '../../api';

import { listenMcp, type McpListener } from './http';
import { createAbyssMcp } from './server';

const settingsKey = 'abyss-tasks-mcp';
const journalKey = 'abyss-tasks-mcp-writes';
const secretKey = 'abyss-tasks-mcp-token';
const config = z.object({
  enabled: z.boolean(),
  port: z.int().min(1024).max(65535),
  authorization: z.boolean(),
});
type Config = z.infer<typeof config>;
type Client = 'Codex' | 'Claude Code';
type Handler = Awaited<ReturnType<typeof createAbyssMcp>>;
type Runtime = Pick<typeof Http, 'createServer'>;
const defaults = { enabled: false, port: 27124, authorization: false };

export function configFor(client: Client, url: string, token?: string): string {
  const header = token !== undefined ? `Bearer ${token}` : undefined;
  if (client === 'Codex') {
    const auth = header === undefined ? '' : `\nhttp_headers = { Authorization = "${header}" }`;
    return `[mcp_servers.abyss_tasks]\nurl = "${url}"${auth}`;
  }
  return JSON.stringify(
    {
      mcpServers: {
        abyss_tasks: {
          type: 'http',
          url,
          ...(header !== undefined && { headers: { Authorization: header } }),
        },
      },
    },
    null,
    2,
  );
}
export function desktopMcp(
  app: App,
  open: () => TasksApiV1,
  version: string,
): McpService | undefined {
  if (!Platform.isDesktop || typeof window === 'undefined') return undefined;
  const host: Window & { process?: { getBuiltinModule?: (name: 'http') => Runtime } } = window;
  const runtime = host.process?.getBuiltinModule?.('http');
  if (runtime === undefined) return undefined;
  return new McpService(app, runtime, open, version);
}
function report(error: unknown): string {
  if (error instanceof Error && 'code' in error && error.code === 'EADDRINUSE')
    return 'Port is already in use. Choose another port.';
  if (error instanceof z.ZodError) return 'Choose a whole port number from 1024 to 65535.';
  return error instanceof Error ? error.message : 'Check local storage and the selected port.';
}

/** Settings and recovery fingerprints are local to the vault on this device.
 * Secrets never pass through plugin settings, sync, logs, or tool results. */
export class McpService {
  settings: Config = defaults;
  private listener: McpListener | undefined;
  private handler: Handler | undefined;
  private credential: string | undefined;
  private disposed = false;
  private changing = false;
  private attempted = false;
  private failure = '';
  constructor(
    private readonly app: App,
    private readonly runtime: Runtime,
    private readonly open: () => TasksApiV1,
    private readonly version: string,
  ) {}
  async start(): Promise<void> {
    this.settings = config.parse(this.app.loadLocalStorage(settingsKey) ?? defaults);
    if (this.settings.enabled) await this.configure(this.settings);
  }
  private readToken(): string {
    const token = this.app.secretStorage.getSecret(secretKey);
    if (token === null || !/^[a-f0-9]{64}$/u.test(token))
      throw new Error('MCP token missing. Regenerate it to reconnect.');
    return token;
  }
  token(): string {
    if (!this.settings.authorization || this.credential === undefined)
      throw new Error('MCP authorization is unavailable.');
    return this.credential;
  }
  private issue(): string {
    const value = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('');
    this.app.secretStorage.setSecret(secretKey, value);
    if (this.readToken() !== value) throw new Error('Cannot store the MCP token.');
    return value;
  }
  private storeHistory(value: unknown): void {
    this.app.saveLocalStorage(journalKey, value);
  }
  private persist(value: Config): void {
    this.app.saveLocalStorage(settingsKey, value);
    if (JSON.stringify(this.app.loadLocalStorage(settingsKey)) !== JSON.stringify(value))
      throw new Error('Cannot save MCP settings.');
  }
  private listen(port: number): Promise<McpListener> {
    return listenMcp(this.runtime, port, {
      secret: () => this.credential,
      handler: (request) => {
        if (this.handler === undefined || this.changing)
          return Promise.resolve(new Response(null, { status: 503 }));
        return this.handler.fetch(request);
      },
      onError: (error) => {
        this.failed(error);
      },
    });
  }
  private newHandler(): Promise<Handler> {
    return createAbyssMcp(
      this.open,
      {
        load: () => this.app.loadLocalStorage(journalKey) as unknown,
        store: (data) => {
          this.storeHistory(data);
        },
      },
      this.version,
    );
  }
  private activate(next: Config, rotate: boolean): void {
    if (this.disposed) throw new Error('MCP stopped.');
    let credential: string | undefined;
    if (next.enabled && next.authorization) credential = rotate ? this.issue() : this.readToken();
    this.persist(next);
    this.credential = credential;
    this.settings = next;
  }
  private async replace(
    listener: McpListener | undefined,
    handler: Handler | undefined,
  ): Promise<void> {
    if (this.listener !== listener) this.listener?.close();
    this.listener = listener;
    const previous = this.handler;
    this.handler = handler;
    if (previous !== handler) await previous?.close();
  }
  async configure(value: Config, rotate = false): Promise<void> {
    if (this.changing || this.disposed) throw new Error('MCP is restarting or stopped.');
    this.attempted = value.enabled;
    const next = config.parse(value);
    this.changing = true;
    const changedAuth = rotate || next.authorization !== this.settings.authorization;
    let candidate: McpListener | undefined;
    let handler: Handler | undefined;
    try {
      if (next.enabled) {
        handler =
          this.handler === undefined || changedAuth ? await this.newHandler() : this.handler;
        candidate =
          this.listener === undefined || this.settings.port !== next.port
            ? await this.listen(next.port)
            : this.listener;
      }
      this.activate(next, changedAuth);
      await this.replace(candidate, handler);
      this.failure = '';
    } finally {
      this.changing = false;
      await this.discard(candidate, handler);
    }
  }
  private async discard(
    candidate: McpListener | undefined,
    handler: Handler | undefined,
  ): Promise<void> {
    if (candidate !== this.listener) candidate?.close();
    if (handler !== this.handler) await handler?.close();
  }
  async close(): Promise<void> {
    this.disposed = true;
    this.listener?.close();
    this.listener = undefined;
    this.credential = undefined;
    const previous = this.handler;
    this.handler = undefined;
    await previous?.close();
  }
  failed(error: unknown): void {
    this.failure = report(error);
    console.error('[abyss-tasks] MCP server error', this.settings.port, this.failure);
    new Notice(`MCP server error. ${this.failure}`);
  }
  render(parent: HTMLElement): void {
    const container = parent.createDiv();
    const draw = (): void => {
      container.empty();
      const { enabled, port } = this.settings;
      const run = (action: () => Promise<void>): void => {
        void Promise.resolve()
          .then(action)
          .catch((error: unknown) => {
            this.failure = report(error);
            console.error(
              '[abyss-tasks] MCP settings action failed',
              this.settings.port,
              error instanceof Error ? error.name : 'unknown',
            );
            new Notice(`Could not update MCP. ${this.failure}`);
          })
          .finally(() => {
            if (container.isConnected) draw();
          });
      };

      new Setting(container)
        .setName('Enable MCP')
        .setDesc(
          'Allow local apps to read and change tasks and projects in this vault. Applies to this device only.',
        )
        .addToggle((toggle) =>
          toggle.setValue(enabled).onChange((on) => {
            run(() => this.configure({ ...this.settings, enabled: on }));
          }),
        );
      if (!enabled && !this.attempted) return;
      let draft = String(port);
      const url = this.listener?.url;
      new Setting(container)
        .setName('Port')
        .setDesc([url ?? 'Server stopped.', this.failure].filter(Boolean).join(' '))
        .addText((text) => {
          text.setValue(draft).onChange((v) => {
            draft = v;
          });
          text.inputEl.inputMode = 'numeric';
          text.inputEl.size = 6;
        })
        .addButton((b) =>
          b.setButtonText('Apply').onClick(() => {
            run(() => this.configure({ ...this.settings, enabled: true, port: Number(draft) }));
          }),
        );
      if (enabled) this.renderAccess(container, run);
    };
    draw();
  }
  private renderAccess(container: HTMLElement, run: (action: () => Promise<void>) => void): void {
    const { authorization } = this.settings;
    const url = this.listener?.url;
    const copy = async (value: string): Promise<void> => {
      await container.win.navigator.clipboard.writeText(value);
      new Notice('Copied to clipboard.');
    };
    new Setting(container)
      .setName('Enable authorization')
      .setDesc(
        authorization
          ? 'Clients need a token to connect.'
          : 'Any process on this computer can connect without a token.',
      )
      .addToggle((t) =>
        t.setValue(authorization).onChange((on) => {
          run(() => this.configure({ ...this.settings, authorization: on }));
        }),
      );
    if (authorization) {
      new Setting(container)
        .setName('Access token')
        .setDesc('Regenerating disconnects clients using the old token.')
        .addButton((b) =>
          b
            .setButtonText('Copy token')
            .setDisabled(url === undefined)
            .onClick(() => {
              run(() => copy(this.token()));
            }),
        )
        .addButton((b) =>
          b.setButtonText('Regenerate').onClick(() => {
            run(() => this.configure(this.settings, true));
          }),
        );
    }
    if (url !== undefined) {
      const row = new Setting(container)
        .setName('Copy config')
        .setDesc(
          authorization
            ? 'Includes your private token. Save only in local configuration files.'
            : 'Choose your client to copy its connection settings.',
        );
      for (const client of ['Codex', 'Claude Code'] as const)
        row.addButton((b) =>
          b.setButtonText(client).onClick(() => {
            run(() => copy(configFor(client, url, authorization ? this.token() : undefined)));
          }),
        );
    }
  }
}
