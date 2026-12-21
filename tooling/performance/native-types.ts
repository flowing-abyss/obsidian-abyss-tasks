import type { App } from 'obsidian';
import type { CommandSession } from '../../src/ai/CommandSession';
import type { CommandJournalPort } from '../../src/ai/commandTypes';
import type {
  ProjectSourceReadApi,
  TaskApplicationApi,
  TaskCaptureApplicationApi,
  TaskDependencyQueryApi,
  TaskInputServices,
  TaskQueryApi,
  TaskSearchApi,
  TaskStatisticsSource,
  TimeTrackingQueryApi,
} from '../../src/tasks';
import type { CommandProfile, FixtureKind } from './types.ts';

export interface ProfilePlugin {
  readonly taskInputServices: TaskInputServices;
  createCommandSession(journal: CommandJournalPort): CommandSession;
  queries: TaskQueryApi &
    TaskDependencyQueryApi &
    TimeTrackingQueryApi & {
      projectSources(): ProjectSourceReadApi;
    };
  tasks: TaskApplicationApi & TaskCaptureApplicationApi;
  search: TaskSearchApi;
  taskStatistics: TaskStatisticsSource;
}

export interface Host extends App {
  plugins: {
    plugins: Record<string, ProfilePlugin | undefined>;
    enablePlugin(id: string): Promise<void>;
    disablePlugin(id: string): Promise<void>;
  };
  commands: { executeCommandById(id: string): boolean };
}

export type CdpListener = (
  event: unknown,
  method: string,
  params: Record<string, unknown>,
  sessionId?: string,
) => void;
interface DebuggerBridge {
  isAttached(): boolean;
  sendCommand(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ): Promise<unknown>;
  on(event: 'message', listener: CdpListener): void;
  removeListener(event: 'message', listener: CdpListener): void;
}
export interface NativeBridge {
  debugger: DebuggerBridge;
  save(name: string, data: unknown): void;
  saveImage(name: string, base64: string): void;
  matchesWorkerSource(source: string): boolean;
  mainSource(): { text: string; sha256: string };
  window?: NativeWindow;
}
export interface NativeWindowState {
  id: number;
  visible: boolean;
  focused: boolean;
  minimized: boolean;
}
export interface NativeWindow {
  state(): NativeWindowState;
  hide(): void;
  show(): void;
}
export interface RendererScript {
  scriptId: string;
  url: string;
  debuggerUrl: string;
  hash: string;
  scriptStartLine: number;
  scriptStartColumn: number;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  prefixCharacters: number;
  suffixCharacters: number;
  mainSha256: string;
}
export interface NativeOptions {
  vault: string;
  fixtureFolder: string;
  anchor: string;
  fixtureKind: FixtureKind;
  expectedRoots: number;
  expectedNodes: number;
  startup: boolean;
  readonly api?: boolean;
  readonly command?: CommandProfile;
  readonly sourceSizes?: Record<string, { characters: number; bytes: number }>;
  viewport: string;
}
