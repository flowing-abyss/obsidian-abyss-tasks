import { TaskSearchError, type TaskNodeRef, type TaskSearchAddress } from '../tasks';

export type TaskChoice = TaskNodeRef | TaskSearchAddress | 'ambiguous';
export type ReadActiveTask = (
  signal: AbortSignal,
) => Promise<
  | { status: 'none' | 'ambiguous' | 'stale' }
  | { status: 'active'; target: string; isCurrent(): boolean }
>;

interface Selection {
  owner: object;
  rows: boolean;
  choice: TaskChoice;
  target: string | undefined;
}

/** One explicit choice per vault. Retain neither the window nor an inspector draft. */
export class ActiveTaskContext {
  private selection: Selection | undefined;
  private generation = 0;

  get intent(): number {
    return this.generation;
  }

  constructor(
    private readonly project: (ref: TaskNodeRef) => string | undefined,
    private readonly hydrate: (
      address: TaskSearchAddress,
      signal: AbortSignal,
    ) => Promise<TaskNodeRef | undefined>,
    private readonly enabled: () => boolean,
  ) {}

  select(owner: object, choice: TaskChoice | undefined, rows = false): void {
    this.generation++;
    if (choice === undefined) {
      this.release(owner);
      return;
    }
    // Bind before a subsequent edit so v1 can follow proven occurrence transitions.
    // Avoid activating the public read machinery while the listener is off.
    const target =
      choice !== 'ambiguous' && 'type' in choice && this.enabled()
        ? this.project(choice)
        : undefined;
    this.selection = { owner, rows, choice, target };
  }

  release(owner: object, rowsOnly = false): void {
    if (this.selection?.owner === owner && (!rowsOnly || this.selection.rows))
      this.selection = undefined;
  }

  private async resolve(
    choice: TaskNodeRef | TaskSearchAddress,
    signal: AbortSignal,
  ): Promise<TaskNodeRef | undefined> {
    if ('type' in choice) return choice;
    try {
      return await this.hydrate(choice, signal);
    } catch (error) {
      if (error instanceof TaskSearchError && error.code === 'stale') return undefined;
      throw error;
    }
  }

  private bind(selection: Selection, ref: TaskNodeRef | undefined): string | undefined {
    if (ref === undefined || this.selection !== selection) return undefined;
    selection.target ??= this.project(ref);
    return selection.target;
  }

  readonly read: ReadActiveTask = async (signal) => {
    const selection = this.selection;
    if (selection === undefined) return { status: 'none' };
    const { choice } = selection;
    if (choice === 'ambiguous') return { status: 'ambiguous' };
    const target = selection.target ?? this.bind(selection, await this.resolve(choice, signal));
    if (target === undefined) return { status: 'stale' };
    return { status: 'active', target, isCurrent: () => this.selection === selection };
  };
}
