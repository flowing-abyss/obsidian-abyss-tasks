import { Notice, Platform, Setting, type App, type ButtonComponent } from 'obsidian';
import * as z from 'zod/v4';
import type { TasksApiV1 } from '../../api';
import type { ReadActiveTask } from '../app/ActiveTaskContext';
import { uiText } from '../languages/messages';
import {
  mcpPreferencesSchema as config,
  type McpPreferences as Config,
  type McpPreferencesStore,
} from '../settings/mcpPreferences';
import {
  captureSettingsRenderContext,
  restoreSettingsRenderContext,
} from '../settings/settingsRenderState';

import type { McpHttpRuntime } from './http';
import { McpPort } from './port';
import { createAbyssMcp } from './server';

const legacyKey = 'abyss-tasks-mcp';
const journalKey = 'abyss-tasks-mcp-writes';
const secretKey = 'abyss-tasks-mcp-token';
type Client = 'Codex' | 'Claude Code';
type Handler = Awaited<ReturnType<typeof createAbyssMcp>>;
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
interface McpOptions {
  version: string;
  preferences: McpPreferencesStore;
  activeTask?: ReadActiveTask;
}

export function desktopMcp(
  app: App,
  open: () => TasksApiV1,
  options: McpOptions,
): McpService | undefined {
  if (!Platform.isDesktop || typeof window === 'undefined') return undefined;
  const host: Window & { process?: { getBuiltinModule?: (name: 'http') => McpHttpRuntime } } =
    window;
  const runtime = host.process?.getBuiltinModule?.('http');
  if (runtime === undefined) return undefined;
  return new McpService(app, runtime, open, options);
}
function report(error: unknown): string {
  if (error instanceof Error && 'code' in error && error.code === 'EADDRINUSE')
    return uiText('portIsAlreadyInUseChooseAnother');
  if (error instanceof z.ZodError) return uiText('chooseAWholePortNumberFrom1024');
  return error instanceof Error ? error.message : uiText('checkLocalStorageAndTheSelectedPort');
}

/** The desktop listener policy travels with the vault. Its secret and write
 * fingerprints stay on the device. Mobile never acquires the HTTP runtime. */
export class McpService {
  settings: Config = defaults;
  private listener: McpPort | undefined;
  private opening: McpPort | undefined;
  private portDescription: WeakRef<HTMLElement> | undefined;
  private readonly copies: Array<WeakRef<HTMLButtonElement>> = [];
  private handler: Handler | undefined;
  private credential: string | undefined;
  private disposed = false;
  private changing = false;
  private attempted = false;
  private failure = '';
  constructor(
    private readonly app: App,
    private readonly runtime: McpHttpRuntime,
    private readonly open: () => TasksApiV1,
    private readonly options: McpOptions,
  ) {}
  async start(): Promise<void> {
    const stored = this.options.preferences.readDesktopMcp();
    if (stored === undefined) {
      const legacy: unknown = this.app.loadLocalStorage(legacyKey);
      if (legacy == null) return;
      const parsed = config.safeParse(legacy);
      if (!parsed.success)
        throw new Error('Invalid local MCP preferences. Check the MCP settings.');
      this.settings = parsed.data;
      await this.configure(this.settings);
      return;
    }
    this.settings = stored;
    this.retireLegacy();
    if (stored.enabled) await this.configure(stored);
  }
  private readToken(): string | undefined {
    const token = this.app.secretStorage.getSecret(secretKey);
    return token !== null && /^[a-f0-9]{64}$/u.test(token) ? token : undefined;
  }
  private credentialFor(rotate: boolean): string {
    if (rotate) return this.issue();
    const saved = this.readToken();
    if (saved !== undefined) return saved;
    // Enabling a previously disabled, synced policy is an explicit local opt-in.
    // Automatic startup must never replace a missing credential.
    if (!this.settings.enabled) return this.issue();
    throw new Error('MCP token missing. Regenerate it to reconnect.');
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
  private retireLegacy(): void {
    try {
      if (this.app.loadLocalStorage(legacyKey) != null) this.app.saveLocalStorage(legacyKey, null);
    } catch (error) {
      // The vault policy is already durable. Cleanup can be retried on next load.
      console.warn(
        '[abyss-tasks] Could not clear legacy MCP settings',
        error instanceof Error ? error.name : 'unknown',
      );
      new Notice(uiText('mcpSettingsAreSavedCouldNotClear'));
    }
  }
  private async listen(port: number): Promise<McpPort | undefined> {
    if (this.disposed) return undefined;
    if (this.listener !== undefined && this.settings.port === port) return this.listener;
    const candidate = new McpPort(
      this.runtime,
      port,
      {
        secret: () => this.credential,
        handler: (request) => {
          if (this.handler === undefined || this.changing)
            return Promise.resolve(new Response(null, { status: 503 }));
          return this.handler.fetch(request);
        },
        onError: (error) => {
          this.failed(error);
        },
      },
      (error) => {
        this.refreshStatus();
        if (error === undefined) return;
        console.warn('[abyss-tasks] MCP listener interrupted, retrying', port, report(error));
        new Notice(
          uiText('mcpDisconnectedRetryingPortValueAutomatically', { value: String(port) }),
        );
      },
    );
    this.opening = candidate;
    await candidate.start(this.settings.enabled && this.settings.port === port);
    return candidate;
  }
  private refreshStatus(): void {
    this.portDescription?.deref()?.setText(this.describePort());
    for (const ref of this.copies) {
      const button = ref.deref();
      if (button !== undefined) button.disabled = this.listener?.url === undefined;
    }
  }
  private describePort(): string {
    const state =
      this.listener === undefined
        ? uiText('serverStopped')
        : (this.listener.url ?? uiText('reconnectingAutomatically'));
    return [state, this.failure].filter(Boolean).join(' ');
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
      this.options.version,
      this.options.activeTask,
    );
  }
  private async prepareActivation(next: Config, rotate: boolean): Promise<string | undefined> {
    if (this.disposed) return undefined;
    let credential: string | undefined;
    if (next.enabled && next.authorization) credential = this.credentialFor(rotate);
    const { preferences } = this.options;
    const saved = preferences.readDesktopMcp();
    if (
      saved?.enabled !== next.enabled ||
      saved.port !== next.port ||
      saved.authorization !== next.authorization
    )
      await preferences.saveDesktopMcp(next);
    if (saved === undefined) this.retireLegacy();
    return credential;
  }
  private async replace(listener: McpPort | undefined, fresh: Handler | undefined): Promise<void> {
    const handler = listener === undefined ? undefined : (fresh ?? this.handler);
    if (this.listener !== listener) this.listener?.close();
    this.listener = listener;
    const previous = this.handler;
    this.handler = handler;
    if (previous !== handler) await previous?.close();
  }
  private checkAvailable(): void {
    if (this.changing || this.disposed) throw new Error('MCP is restarting or stopped.');
  }
  async configure(value: Config, rotate = false): Promise<void> {
    this.checkAvailable();
    this.attempted = value.enabled;
    const next = config.parse(value);
    this.changing = true;
    const changedAuth = rotate || next.authorization !== this.settings.authorization;
    let candidate: McpPort | undefined;
    let fresh: Handler | undefined;
    try {
      if (next.enabled) {
        if (this.handler === undefined || changedAuth) fresh = await this.newHandler();
        candidate = await this.listen(next.port);
      }
      const credential = await this.prepareActivation(next, changedAuth);
      if (this.disposed) return;
      this.credential = credential;
      this.settings = next;
      const replacement = this.replace(candidate, fresh);
      // The service now owns the new handler, even while the old one drains.
      fresh = undefined;
      await replacement;
      this.failure = '';
    } finally {
      await this.discard(fresh);
    }
  }
  private async discard(fresh: Handler | undefined): Promise<void> {
    const opening = this.opening;
    this.opening = undefined;
    this.changing = false;
    if (opening !== this.listener) opening?.close();
    await fresh?.close();
  }
  async close(): Promise<void> {
    this.disposed = true;
    this.opening?.close();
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
    new Notice(uiText('mcpServerErrorValue', { failure: this.failure }));
  }
  render(parent: HTMLElement): void {
    const container = parent.createDiv({ cls: 'abyss-mcp-settings' });
    let draft = String(this.settings.port);
    const draw = (): void => {
      const context = captureSettingsRenderContext(container);
      container.empty();
      this.copies.length = 0;
      this.portDescription = undefined;
      const { enabled } = this.settings;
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
            new Notice(uiText('couldNotUpdateMcpValue', { failure: this.failure }));
          })
          .finally(() => {
            if (container.isConnected) draw();
          });
      };

      new Setting(container).setName('MCP').setHeading();
      new Setting(container)
        .setName(uiText('enableMcp'))
        .setDesc(uiText('allowLocalAppsToReadAndChange'))
        .addToggle((toggle) =>
          toggle.setValue(enabled).onChange((on) => {
            run(() => this.configure({ ...this.settings, enabled: on }));
          }),
        );
      if (!enabled && !this.attempted) {
        restoreSettingsRenderContext(container, context);
        return;
      }
      const portSetting = new Setting(container)
        .setName(uiText('port'))
        .setDesc(this.describePort())
        .addText((text) => {
          text.setValue(draft).onChange((v) => {
            draft = v;
          });
          text.inputEl.inputMode = 'numeric';
          text.inputEl.size = 6;
        })
        .addButton((b) =>
          b.setButtonText(uiText('apply')).onClick(() => {
            run(() => this.configure({ ...this.settings, enabled: true, port: Number(draft) }));
          }),
        );
      this.portDescription = new WeakRef(portSetting.descEl);
      if (enabled) this.renderAccess(container, run);
      restoreSettingsRenderContext(container, context);
    };
    draw();
  }
  private renderAccess(container: HTMLElement, run: (action: () => Promise<void>) => void): void {
    const { authorization } = this.settings;
    const copy = (button: ButtonComponent, label: string, value: (url: string) => string): void => {
      this.copies.push(new WeakRef(button.buttonEl));
      button
        .setButtonText(label)
        .setDisabled(this.listener?.url === undefined)
        .onClick(() => {
          run(async () => {
            const url = this.listener?.url;
            if (url === undefined) throw new Error('Wait for MCP to reconnect.');
            await container.win.navigator.clipboard.writeText(value(url));
            new Notice(uiText('copiedToClipboard'));
          });
        });
    };
    new Setting(container)
      .setName(uiText('enableAuthorization'))
      .setDesc(
        authorization
          ? uiText('clientsNeedATokenToConnect')
          : uiText('anyProcessOnThisComputerCanConnect'),
      )
      .addToggle((t) =>
        t.setValue(authorization).onChange((on) => {
          run(() => this.configure({ ...this.settings, authorization: on }));
        }),
      );
    if (authorization) {
      new Setting(container)
        .setName(uiText('accessToken'))
        .setDesc(uiText('regeneratingDisconnectsClientsUsingTheOldToken'))
        .addButton((b) => {
          copy(b, uiText('copyToken'), () => this.token());
        })
        .addButton((b) =>
          b.setButtonText(uiText('regenerate')).onClick(() => {
            run(() => this.configure(this.settings, true));
          }),
        );
    }
    if (this.listener !== undefined) {
      const row = new Setting(container)
        .setName(uiText('copyConfig'))
        .setDesc(
          authorization
            ? uiText('includesYourPrivateTokenSaveOnlyIn')
            : uiText('chooseYourClientToCopyItsConnection'),
        );
      for (const client of ['Codex', 'Claude Code'] as const)
        row.addButton((b) => {
          copy(b, client, (url) =>
            configFor(client, url, authorization ? this.token() : undefined),
          );
        });
    }
  }
}
