import { Notice, type App, type Menu, type TFile } from 'obsidian';
import { uiText } from '../../languages/messages';
import type { CalendarSettings } from '../../settings/types';
import type { StatusRegistry } from '../../status/StatusRegistry';
import {
  sameTaskNodeRef,
  TaskSearchError,
  type TaskApplicationApi,
  type TaskCommand,
  type TaskInputServices,
  type TaskNodeSnapshot,
} from '../../tasks';
import { noInteractionOwnership } from '../interactionOwnership';
import { showStatusMenuAt, type StatusMenuHandle } from '../statusMenu';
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
  readonly source: (file: TFile) => NoteSource | undefined;
  readonly excluded: (file: TFile) => boolean;
}

export type NoteAction = 'toggle' | 'edit' | MouseEvent;
interface Target {
  readonly hit: NoteHit;
  readonly entry: TaskNodeSnapshot;
  readonly source: NoteSource;
}

export class NoteActions {
  private menu?: StatusMenuHandle;
  private modal?: TaskModal;
  private readonly lifetime = new AbortController();
  private intent = 0;

  private preparing = false;
  constructor(
    readonly options: NoteOptions,
    private readonly redraw?: () => void,
  ) {}

  blocked(entry: TaskNodeSnapshot): boolean {
    if (entry.node.dependsOn.length === 0 || this.preparing) return false;
    const signal = this.lifetime.signal;
    const pending = this.options.prepare(signal);
    if (pending === undefined)
      return this.options.tasks.queries.dependencySummary(entry.target).activeBlockedByCount > 0;
    this.preparing = true;
    void this.finishPreparation(pending).catch(() => {
      console.error('[abyss-tasks] Could not refresh note dependency markers');
    });
    return false;
  }

  private async finishPreparation(pending: Promise<void>): Promise<void> {
    try {
      await pending;
    } catch (error) {
      if (!(error instanceof TaskSearchError) || error.code !== 'stale') return;
    } finally {
      this.preparing = false;
    }
    if (!this.lifetime.signal.aborted) this.redraw?.();
  }

  dispose(): void {
    this.lifetime.abort();
    this.menu?.close({ restoreFocus: false });
    this.modal?.close();
  }

  enabled(file: TFile): boolean {
    return (
      !this.lifetime.signal.aborted &&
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
    this.intent++;
    this.menu?.close({ restoreFocus: false });
  }

  act(hit: NoteHit, action: NoteAction): void {
    this.cancel();
    const generation = this.intent;
    const scoped = { ...hit, current: () => this.intent === generation && hit.current() };
    void this.open(scoped, action, generation).catch(() => {
      this.failed();
    });
  }

  private failed(): void {
    if (!this.lifetime.signal.aborted) new Notice(uiText('couldNotChangeTaskStatusTryAgain'));
  }

  private stale(): void {
    if (!this.lifetime.signal.aborted) new Notice(uiText('taskChangedSelectAgainOrEditText'));
  }

  private resolve(hit: NoteHit): Target | undefined {
    const source = this.options.source(hit.file);
    if (source === undefined || plainText(source.content) !== hit.content) return undefined;
    const entry = noteNodeAt(source.roots, hit.line);
    return entry === undefined ? undefined : { entry, hit, source };
  }

  private current(hit: NoteHit): boolean {
    return this.enabled(hit.file) && hit.current() && buffersMatch(this.options.app, hit);
  }

  private async open(hit: NoteHit, action: NoteAction, intent: number): Promise<void> {
    if (!this.current(hit)) {
      this.stale();
      return;
    }
    let target = this.resolve(hit);
    if (target === undefined && hit.save !== undefined) {
      await hit.save();
      target = await this.afterSave(hit);
    }
    if (this.intent !== intent) return;
    if (target === undefined || !this.current(hit)) {
      this.stale();
      return;
    }
    if (action === 'edit') {
      this.modal?.close();
      this.modal = this.options.modal();
      this.modal.open(target.entry.root, undefined, target.entry.target);
    } else if (action === 'toggle') {
      await this.status(target);
    } else this.showMenu(target, action);
  }

  private async afterSave(hit: NoteHit): Promise<Target | undefined> {
    const ready = this.resolve(hit);
    if (ready !== undefined || !this.current(hit)) return ready;
    return new Promise((resolve) => {
      const signal = this.lifetime.signal;
      const finish = (): void => {
        hit.win.clearTimeout(timer);
        unsubscribe();
        stop();
        signal.removeEventListener('abort', finish);
        resolve(this.resolve(hit));
      };
      const timer = hit.win.setTimeout(finish, 1500);
      const unsubscribe = this.options.tasks.queries.subscribeReconciled((files) => {
        if (files.includes(hit.file.path) && this.resolve(hit) !== undefined) finish();
      });
      const stop = this.options.tasks.queries.subscribe((event) => {
        if (event.type === 'changed' && event.files.includes(hit.file.path))
          queueMicrotask(() => {
            if (this.resolve(hit) !== undefined) finish();
          });
      });
      signal.addEventListener('abort', finish, { once: true });
    });
  }

  private showMenu(target: Target, ev: MouseEvent): void {
    this.menu = showStatusMenuAt(ev, {
      task: target.entry.node,
      registry: this.options.registry,
      onPickStatus: (symbol) => {
        void this.status(target, symbol).catch(() => {
          this.failed();
        });
      },
      onPickPriority: (value) => {
        const node = target.entry.target;
        const patch = { priority: { type: 'set' as const, value } };
        const command: TaskCommand =
          node.type === 'task'
            ? { type: 'patch', target: { type: 'task', ref: node.ref }, patch }
            : { type: 'patch', target: { type: 'subtask', ref: node.ref }, patch };
        void this.execute(target, command).catch(() => {
          this.failed();
        });
      },
    });
  }

  private explainBlock({ hit, entry }: Target): boolean {
    const links = this.options.tasks.queries.dependencies(entry.target);
    if (links.activeBlockedByCount === 0) return false;
    const blocker = links.blockedBy.find(
      (link) => link.type === 'resolved' && link.state === 'active',
    );
    const fragment = hit.win.document.adoptNode(createFragment());
    fragment.append(uiText('completePrerequisiteTasksOrRemoveTheDependency'));
    if (blocker?.type === 'resolved') {
      fragment.append(' ');
      const button = fragment.createEl('button', { text: blocker.task.node.title });
      button.onclick = () => {
        if (!this.current(hit)) {
          this.stale();
          return;
        }
        this.modal?.close();
        this.modal = this.options.modal();
        this.modal.open(blocker.task.root, undefined, blocker.task.target);
      };
    }
    new Notice(fragment);
    return true;
  }

  private closing(entry: TaskNodeSnapshot, command: TaskCommand): boolean {
    if (entry.node.dependsOn.length === 0) return false;
    if (command.type === 'toggle-completion')
      return entry.node.status !== 'done' && entry.node.status !== 'cancelled';
    if (command.type !== 'set-status') return false;
    const status = this.options.registry.bySymbol(command.symbol)?.type;
    return status === 'done' || status === 'cancelled';
  }

  private status(target: Target, symbol?: string): Promise<void> {
    return requestTaskStatusChange(
      target.entry.node,
      symbol,
      this.options.registry,
      () =>
        this.execute(
          target,
          symbol === undefined
            ? { type: 'toggle-completion', target: target.entry.target }
            : { type: 'set-status', symbol, target: target.entry.target },
        ),
      noInteractionOwnership,
      this.lifetime.signal,
    );
  }

  private async execute({ hit, entry, source }: Target, command: TaskCommand): Promise<void> {
    const latest = this.resolve(hit);
    if (
      latest === undefined ||
      !this.current(hit) ||
      !sameTaskNodeRef(entry.target, latest.entry.target)
    ) {
      this.stale();
      return;
    }
    const check = this.closing(entry, command);
    if (check && !this.options.ready()) {
      new Notice(uiText('theTaskIndexIsStillLoadingThis'));
      return;
    }
    if (check && this.explainBlock({ hit, entry, source })) return;
    const result = await this.options.tasks.execute(command, {
      noteEdit: {
        current: (file, content) =>
          file === hit.file &&
          source.content === content &&
          this.current(hit) &&
          (!check || this.options.ready()),
        ...(hit.write === undefined ? {} : { write: hit.write }),
      },
    });
    if (!this.lifetime.signal.aborted) presentTaskCommandResult(result);
  }
}
