import { Notice, type App, type Menu, type TFile } from 'obsidian';
import { uiText } from '../../languages/messages';
import {
  NoteSourceChangedError,
  readVaultText,
  reconcileOwnedNote,
} from '../../markdown/readVaultText';
import type { CalendarSettings } from '../../settings/types';
import type { StatusRegistry } from '../../status/StatusRegistry';
import {
  sameTaskNodeRef,
  TaskSearchError,
  type ProjectSourceReadApi,
  type TaskApplicationApi,
  type TaskCommand,
  type TaskCommandResult,
  type TaskInputServices,
  type TaskNodeSnapshot,
  type TaskPriority,
} from '../../tasks';
import { noInteractionOwnership } from '../interactionOwnership';
import { showStatusMenuAt, type StatusMenuHandle, type StatusMenuOpts } from '../statusMenu';
import { presentTaskCommandResult, requestTaskStatusChange } from '../taskCommandResult';
import type { TaskModal } from '../TaskModal';
import { buffersMatch, noteNodeAt, plainText, type NoteHit, type NoteSource } from './target';

export interface NoteOptions {
  readonly app: App;
  readonly ready: () => boolean;
  readonly prepare: (signal: AbortSignal) => Promise<void> | undefined;
  readonly settings: CalendarSettings;
  readonly registry: StatusRegistry;
  readonly tasks: TaskApplicationApi;
  readonly services: TaskInputServices;
  readonly modal: () => TaskModal;
  readonly sources: Pick<ProjectSourceReadApi, 'get' | 'matchesFile' | 'acquire' | 'reconcile'>;
  readonly excluded: (file: TFile) => boolean;
}

type NoteAction = 'toggle' | 'edit' | { symbol: string } | { priority: TaskPriority };
type NoteIntent = NoteHit & { readonly signal: AbortSignal };
interface Target {
  readonly hit: NoteIntent;
  readonly entry: TaskNodeSnapshot;
  readonly source: NoteSource;
}

// Obsidian may omit the encoding signature. The write guard still compares the raw source.
function matchesNote(raw: string, text: string): boolean {
  const saved = plainText(raw);
  return saved === text || saved === `\uFEFF${text}`;
}

function priorityCommand(target: TaskNodeSnapshot['target'], value: TaskPriority): TaskCommand {
  const patch = { priority: { type: 'set' as const, value } };
  if (target.type === 'task') return { type: 'patch', target, patch };
  return { type: 'patch', target, patch };
}

function cancelledSearch(error: unknown): error is TaskSearchError {
  return (
    error instanceof TaskSearchError &&
    (error.code === 'aborted' || error.code === 'disposed' || error.code === 'stale')
  );
}

export class NoteActions {
  private menu_abyssPrivate: StatusMenuHandle | undefined;
  private modal_abyssPrivate?: TaskModal;
  private readonly lifetime_abyssPrivate = new AbortController();
  private intent_abyssPrivate?: AbortController;

  private preparing_abyssPrivate = false;
  constructor(
    readonly options: NoteOptions,
    private readonly redraw_abyssPrivate?: () => void,
  ) {}

  source(file: TFile): NoteSource | undefined {
    const { sources } = this.options;
    const source = sources.get(file.path);
    return source.type === 'ok' &&
      source.value !== undefined &&
      sources.matchesFile(source.value, file)
      ? source.value
      : undefined;
  }

  blocked(entry: TaskNodeSnapshot): boolean {
    if (entry.node.dependsOn.length === 0 || this.preparing_abyssPrivate) return false;
    const signal = this.lifetime_abyssPrivate.signal;
    const pending = this.options.prepare(signal);
    if (pending === undefined)
      return this.options.tasks.queries.dependencySummary(entry.target).activeBlockedByCount > 0;
    this.preparing_abyssPrivate = true;
    void this.finishPreparation_abyssPrivate(pending).catch((error: unknown) => {
      console.error('[abyss-tasks] Note dependencies', error);
    });
    return false;
  }

  private async finishPreparation_abyssPrivate(pending: Promise<void>): Promise<void> {
    try {
      await pending;
    } catch (error) {
      if (!cancelledSearch(error)) throw error;
      if (error.code !== 'stale') return;
    } finally {
      this.preparing_abyssPrivate = false;
    }
    if (!this.lifetime_abyssPrivate.signal.aborted) this.redraw_abyssPrivate?.();
  }

  dispose(): void {
    this.lifetime_abyssPrivate.abort();
    this.cancel();
    this.modal_abyssPrivate?.close();
  }

  enabled(file: TFile): boolean {
    return (
      !this.lifetime_abyssPrivate.signal.aborted &&
      this.options.settings.noteTaskCheckboxes &&
      !this.options.excluded(file)
    );
  }

  addEdit(menu: Menu, hit: NoteHit): void {
    menu.addItem((item) =>
      item
        .setIcon('pencil')
        .setTitle(uiText('editNoteTask'))
        .onClick(() => {
          this.act(hit, 'edit');
        }),
    );
  }

  cancel(): void {
    this.intent_abyssPrivate?.abort();
    this.closeMenu();
  }

  closeMenu(): void {
    this.menu_abyssPrivate?.close();
  }

  // The marker is already current, even before a new child reaches the index.
  // Only a choice needs the exact saved task and its write guards.
  menu(hit: NoteHit, event: MouseEvent, task: StatusMenuOpts['task']): void {
    if (!this.active(hit)) return;
    this.closeMenu();
    this.menu_abyssPrivate = showStatusMenuAt(event, {
      task,
      registry: this.options.registry,
      onPickStatus: (symbol) => {
        if (symbol !== task.statusSymbol) this.act(hit, { symbol });
      },
      onPickPriority: (priority) => {
        if (priority !== task.priority) this.act(hit, { priority });
      },
      onClose: () => {
        this.menu_abyssPrivate = undefined;
      },
    });
  }

  act(hit: NoteHit, action: NoteAction): void {
    this.cancel();
    this.intent_abyssPrivate = new AbortController();
    const { signal } = this.intent_abyssPrivate;
    const scoped = { ...hit, signal, current: () => !signal.aborted && hit.current() };
    void this.open_abyssPrivate(scoped, action).catch((error: unknown) => {
      if (signal.aborted || error instanceof NoteSourceChangedError || cancelledSearch(error))
        return;
      console.error('[abyss-tasks] Note action failed', error);
      new Notice(uiText('failedToUpdateTaskPleaseTryAgain'));
    });
  }

  private resolve_abyssPrivate(hit: NoteIntent): Target | undefined {
    const source = this.source(hit.file);
    if (source === undefined || !matchesNote(source.content, hit.content)) return undefined;
    const entry = noteNodeAt(source.roots, hit.line);
    return entry === undefined ? undefined : { entry, hit, source };
  }

  active(hit: NoteHit): boolean {
    return hit.current() && this.enabled(hit.file);
  }

  private current_abyssPrivate(hit: NoteHit): boolean {
    return this.active(hit) && buffersMatch(this.options.app, hit);
  }

  private async open_abyssPrivate(hit: NoteIntent, action: NoteAction): Promise<void> {
    if (!this.current_abyssPrivate(hit)) return;
    let target = this.resolve_abyssPrivate(hit);
    if (target === undefined && hit.save !== undefined) {
      await hit.save(() => this.current_abyssPrivate(hit));
      target = await this.afterSave_abyssPrivate(hit);
    }
    if (target === undefined || !this.current_abyssPrivate(hit)) return;
    await this.apply_abyssPrivate(target, action);
  }

  private async apply_abyssPrivate(target: Target, action: NoteAction): Promise<void> {
    if (action === 'edit') {
      this.modal_abyssPrivate?.close();
      this.modal_abyssPrivate = this.options.modal();
      this.modal_abyssPrivate.open(target.entry.root, undefined, target.entry.target);
    } else if (action === 'toggle' || 'symbol' in action) {
      await this.status_abyssPrivate(target, action === 'toggle' ? undefined : action.symbol);
    } else {
      await this.execute_abyssPrivate(
        target,
        priorityCommand(target.entry.target, action.priority),
      );
    }
  }

  private async afterSave_abyssPrivate(hit: NoteIntent): Promise<Target | undefined> {
    if (!this.current_abyssPrivate(hit)) return undefined;
    const { file } = hit;
    const path = file.path;
    // Join the exact read directly, independently of UI refresh events.
    await this.options.sources.acquire(path);
    const ready = this.resolve_abyssPrivate(hit);
    if (ready !== undefined || !this.current_abyssPrivate(hit)) return ready;
    // The editor can finish saving before Obsidian publishes metadata. The
    // index checks the file and its exact bytes before accepting the source.
    const vault = this.options.app.vault;
    const raw = await readVaultText(vault, file);
    if (!matchesNote(raw, hit.content)) return undefined;
    await reconcileOwnedNote(vault, path, file, {
      current: () => this.current_abyssPrivate(hit),
      reconcile: () => this.options.sources.reconcile(path, file, raw),
    });
    return this.resolve_abyssPrivate(hit);
  }

  private closing_abyssPrivate(entry: TaskNodeSnapshot, command: TaskCommand): boolean {
    if (entry.node.dependsOn.length === 0) return false;
    if (command.type === 'toggle-completion') return entry.node.status !== 'done';
    if (command.type !== 'set-status') return false;
    const status = this.options.registry.bySymbol(command.symbol)?.type;
    return status === 'done' || status === 'cancelled';
  }

  private status_abyssPrivate(target: Target, symbol?: string): Promise<void> {
    return requestTaskStatusChange(
      target.entry.node,
      symbol,
      this.options.registry,
      () =>
        this.execute_abyssPrivate(
          target,
          symbol === undefined
            ? { type: 'toggle-completion', target: target.entry.target }
            : { type: 'set-status', symbol, target: target.entry.target },
        ),
      noInteractionOwnership,
      target.hit.signal,
    );
  }

  private async prepareCompletion_abyssPrivate(hit: NoteIntent): Promise<boolean> {
    try {
      await this.options.prepare(hit.signal);
    } catch (error) {
      // Finishing the initial scan can replace the graph we were waiting for.
      // Only restart the read, never the command.
      if (!(error instanceof TaskSearchError && error.code === 'stale')) throw error;
      if (!this.current_abyssPrivate(hit)) return false;
      await this.options.prepare(hit.signal);
    }
    return this.options.ready();
  }

  private async execute_abyssPrivate(
    { hit, entry, source }: Target,
    command: TaskCommand,
  ): Promise<void> {
    const check = this.closing_abyssPrivate(entry, command);
    if (check && !(await this.prepareCompletion_abyssPrivate(hit))) return;
    const latest = this.resolve_abyssPrivate(hit);
    if (
      latest === undefined ||
      !this.current_abyssPrivate(hit) ||
      !sameTaskNodeRef(entry.target, latest.entry.target)
    )
      return;
    const result = await this.options.tasks.execute(command, {
      noteEdit: {
        current: (file, content) =>
          file === hit.file &&
          source.content === content &&
          this.current_abyssPrivate(hit) &&
          (!check || this.options.ready()),
        ...(hit.write === undefined ? {} : { write: hit.write }),
      },
    });
    if (!this.lifetime_abyssPrivate.signal.aborted) this.present_abyssPrivate(result);
  }

  private present_abyssPrivate(result: TaskCommandResult): void {
    if (result.type === 'blocked') this.redraw_abyssPrivate?.();
    else if (result.type === 'io-error' || result.type === 'partial' || result.type === 'ok')
      presentTaskCommandResult(result);
  }
}
