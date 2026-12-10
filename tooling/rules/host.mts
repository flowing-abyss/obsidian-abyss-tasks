import type { App, Vault, Workspace } from 'obsidian';
import type { RuleStatusCatalog } from '../../src/rules/ruleSchema';
import type { RulesRuntime } from '../../src/rules/RulesRuntime';
import type { RulesStore } from '../../src/rules/RuleStore';
import type { TaskApplicationApi, TaskQueryApi } from '../../src/tasks';
import type { TaskIndex } from '../../src/tasks/infrastructure/TaskIndex';

export interface Config {
  vault: string;
  profile: string;
  out: string;
  temp: string;
  scope: string;
  namespace: string;
  filter?: string;
  maximizeWindow?: boolean;
  bundle: string;
  protocol: string;
  css?: string;
}
export interface NativePlugin {
  rulesStore: RulesStore;
  rulesRuntime: RulesRuntime;
  taskIndex: TaskIndex;
  tasks: TaskApplicationApi;
  queries: TaskQueryApi;
  ruleStatuses(): RuleStatusCatalog;
  commandRuntimes: ReadonlyMap<unknown, unknown>;
  providerConnections: object;
  settings: { taskIgnoreQuery: string; commandMode: { provider: string } };
}
interface NativeApplication extends App {
  vault: Vault & { adapter: { getBasePath(): string } };
  workspace: Workspace & {
    recentFileTracker: { serialize(): unknown; load(data: unknown): void };
    requestSaveLayout: { cancel(): void };
    saveLayout(): Promise<void>;
  };
  commands: { executeCommandById(id: string): boolean };
  plugins: {
    plugins: { 'abyss-tasks': NativePlugin };
    enablePlugin(id: string): Promise<void>;
    disablePlugin(id: string): Promise<void>;
  };
}
interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface HostWindowState {
  bounds: Bounds;
  normal: Bounds;
  maximized: boolean;
  focused: boolean;
  visible: boolean;
  theme: string;
  viewport: number[];
}
interface ElectronRemote {
  app: {
    getPath(key: string): string;
    getVersion(): string;
    getAppMetrics(): { type: string; pid: number }[];
    quit(): void;
    focus(options: { steal: boolean }): void;
  };
  process: { execPath: string };
  getCurrentWindow(): {
    getBounds(): Bounds;
    getNormalBounds(): Bounds;
    isMaximized(): boolean;
    isFocused(): boolean;
    isVisible(): boolean;
    maximize(): void;
    unmaximize(): void;
    setBounds(bounds: Bounds, animate: boolean): void;
    show(): void;
    focus(): void;
    blur(): void;
    hide(): void;
  };
  getCurrentWebContents(): {
    debugger: {
      isAttached(): boolean;
      sendCommand(method: string, params?: Record<string, unknown>): Promise<{ data: string }>;
    };
  };
}
interface NativeBindings {
  application: NativeApplication;
  fs: typeof import('node:fs');
  path: typeof import('node:path');
  hashes: typeof import('node:crypto');
  remote: ElectronRemote;
  document: Document;
  window: Window;
}
export let application: NativeApplication,
  fs: NativeBindings['fs'],
  path: NativeBindings['path'],
  hashes: NativeBindings['hashes'],
  remote: ElectronRemote,
  ownerDocument: Document,
  ownerWindow: Window;
/** Obsidian's CLI supplies the actual dedicated window and process bridges. */
export function bind(bindings: NativeBindings): void {
  ({
    application,
    fs,
    path,
    hashes,
    remote,
    document: ownerDocument,
    window: ownerWindow,
  } = bindings);
}
export function requireValue<T>(value: T | null | undefined, detail: string): T {
  if (value === null || value === undefined) throw Error(detail);
  return value;
}
export function diagnostic(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}

export interface HostState {
  window: HostWindowState;
  process: { pid: number; executable: string; profile: string; vault: string };
  layout: unknown;
  recent: unknown;
  enabled: boolean;
  debugger: boolean;
  today: string;
  version: string;
  viewport: readonly number[];
  configDir: string;
}
/** Records are written by this test process and guarded by its exclusive temporary directory. */
export function readRecord<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}
export function hostState(cfg: Config): HostState {
  return readRecord<HostState>(path.join(cfg.temp, 'host.json'));
}
