import { getListViewDefaults } from '../settings/defaults';
import type { ListViewState } from '../settings/types';
import {
  cloneTaskSnapshot,
  sameTaskNodeRef,
  type DependencyDirection,
  type LocalDate,
  type TaskCommand,
  type TaskDateRole,
  type TaskNodeSnapshot,
  type TaskRef,
  type TaskSnapshot,
} from '../tasks';
import { taskNodeRef, type TaskSelectionNode } from '../ui/taskSelection';
import type { ActiveTaskContext, TaskChoice } from './ActiveTaskContext';

export type ViewMode = 'tasks' | 'calendar' | 'search' | 'projects' | 'rules' | 'statistics';

export type ListSelection =
  | 'inbox'
  | 'today'
  | 'upcoming'
  | { type: 'tag'; tag: string }
  | { type: 'group'; groupId: string }
  | { type: 'project'; path: string };

type ProjectsPanelState = { view: 'table' } | { view: 'dashboard'; path: string };

export interface InspectorHistoryFrame {
  readonly taskStack: readonly TaskSelectionNode[];
}

export type TaskNodeDragPayload = { readonly task: TaskNodeSnapshot } & (
  | {
      readonly source: 'center-card';
      readonly rowKey?: string;
      readonly calendar?: {
        readonly nativePayload: string;
        readonly occupied:
          | { readonly kind: 'interval'; readonly start: LocalDate; readonly due: LocalDate }
          | {
              readonly kind: 'point';
              readonly date: LocalDate;
              readonly roles: readonly TaskDateRole[];
            };
      };
    }
  | { readonly source: 'inspector-subtask' }
  | {
      readonly source: 'inspector-relation';
      readonly relation: Omit<Extract<TaskCommand, { type: 'reverse-dependency' }>, 'type'> & {
        readonly direction: DependencyDirection;
      };
    }
);

export interface AppStateData {
  mode: ViewMode;
  selectedList: ListSelection;
  taskStack: TaskSelectionNode[];
  readonly inspectorBackStack: readonly InspectorHistoryFrame[];
  centerFilter: string;
  searchQuery: string;
  readonly draggingTaskNode: TaskNodeDragPayload | null;
  draggingTag: string | null;
  draggingProject: string | null;
  centerListViewState: ListViewState;
  projectsPanel: ProjectsPanelState;
}

const TASK_DRAG_CONTEXT_KEYS: ReadonlySet<keyof AppStateData> = new Set([
  'taskStack',
  'mode',
  'projectsPanel',
  'selectedList',
  'centerListViewState',
  'centerFilter',
]);

type Listener<T> = (value: T, prev: T) => void;
type CommitListener = (changed: ReadonlySet<keyof AppStateData>) => void;
type SelectionBegunListener = (stack: readonly TaskSelectionNode[]) => void;

interface PendingChange {
  prev: unknown;
  value: unknown;
}

class AppStateReentrantMutationError extends Error {
  constructor(readonly key: keyof AppStateData) {
    super(`Cannot set AppState.${String(key)} during notification delivery`);
    this.name = 'AppStateReentrantMutationError';
  }
}

function immutableChangedSet(
  values: Iterable<keyof AppStateData>,
): ReadonlySet<keyof AppStateData> {
  const changed = new Set(values);
  const rejectMutation = (): never => {
    throw new TypeError('AppState commit changes are immutable');
  };
  Object.defineProperties(changed, {
    add: { value: rejectMutation },
    delete: { value: rejectMutation },
    clear: { value: rejectMutation },
  });
  return Object.freeze(changed);
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

/** Accept only a complete exact path; never repair an invalid history into another task. */
function inspectorFrame(stack: readonly TaskSelectionNode[]): InspectorHistoryFrame | undefined {
  const first = stack[0];
  if (first === undefined || !('source' in first)) return undefined;
  const detached: TaskSelectionNode[] = [cloneTaskSnapshot(first)];
  for (const node of stack.slice(1)) {
    const children = detached[detached.length - 1]?.subtasks.filter((candidate) =>
      sameTaskNodeRef(taskNodeRef(candidate), taskNodeRef(node)),
    );
    if (children?.length !== 1 || children[0] === undefined) return undefined;
    detached.push(children[0]);
  }
  return freeze({ taskStack: detached });
}

function sameInspectorFrame(left: InspectorHistoryFrame, right: InspectorHistoryFrame): boolean {
  return (
    left.taskStack.length === right.taskStack.length &&
    left.taskStack.every((node, index) => {
      const other = right.taskStack[index];
      return other !== undefined && sameTaskNodeRef(taskNodeRef(node), taskNodeRef(other));
    })
  );
}

function detachedDragPayload(payload: TaskNodeDragPayload | null): TaskNodeDragPayload | null {
  if (payload === null) return null;
  const frame = inspectorFrame([payload.task.root, ...payload.task.path]);
  const root = frame?.taskStack[0];
  const node = frame?.taskStack[frame.taskStack.length - 1];
  if (
    frame === undefined ||
    root === undefined ||
    !('source' in root) ||
    node === undefined ||
    !sameTaskNodeRef(taskNodeRef(node), payload.task.target) ||
    !sameTaskNodeRef(taskNodeRef(node), taskNodeRef(payload.task.node))
  )
    return null;
  const path = frame.taskStack.filter(
    (item): item is Exclude<TaskSelectionNode, TaskSnapshot> => !('source' in item),
  );
  return freeze({
    ...structuredClone(payload),
    task: { root, path, node, target: taskNodeRef(node) },
  });
}

function taskRemovalKey(ref: TaskRef): string {
  return JSON.stringify([ref.filePath, ref.line, ref.revision]);
}

export class AppState {
  private selectionOwner: object | undefined = {};
  private pendingChoice: readonly TaskSelectionNode[] | undefined;

  constructor(readonly activeTaskContext?: ActiveTaskContext) {}

  selectTaskRows(choice: TaskChoice | undefined): void {
    if (this.selectionOwner !== undefined)
      this.activeTaskContext?.select(this.selectionOwner, choice, true);
  }

  clearTaskRows(): void {
    if (this.selectionOwner !== undefined)
      this.activeTaskContext?.release(this.selectionOwner, true);
  }

  releaseActiveTask(): void {
    if (this.selectionOwner !== undefined) this.activeTaskContext?.release(this.selectionOwner);
    this.selectionOwner = undefined;
  }

  private data: AppStateData = {
    mode: 'tasks',
    selectedList: 'today',
    taskStack: [],
    inspectorBackStack: Object.freeze([]),
    centerFilter: '',
    searchQuery: '',
    draggingTaskNode: null,
    draggingTag: null,
    draggingProject: null,
    centerListViewState: getListViewDefaults('today'),
    projectsPanel: { view: 'table' },
  };

  private readonly listeners = new Map<keyof AppStateData, Set<Listener<unknown>>>();
  private readonly commitListeners = new Set<CommitListener>();
  private pendingChanges = new Map<keyof AppStateData, PendingChange>();
  private batchDepth = 0;
  private delivering = false;
  /** Root tasks this state's own commands are removing; never published or persisted. */
  private readonly taskRemovals = new Set<{ readonly key: string }>();
  private readonly selectionBegunListeners = new Set<SelectionBegunListener>();
  /** A `set` of the selection changed it; its listeners hear of it once the change is delivered. */
  private selectionBegun = false;
  private selectionIntentGeneration = 0;

  /** A delayed reveal must also respect newer choices in other panels and dialogs. */
  get taskActivationGeneration(): number {
    return this.selectionIntentGeneration + (this.activeTaskContext?.intent ?? 0);
  }

  get taskSelectionIntentGeneration(): number {
    return this.selectionIntentGeneration;
  }

  get<K extends keyof AppStateData>(key: K): AppStateData[K] {
    return this.data[key];
  }

  set<K extends keyof AppStateData>(key: K, value: AppStateData[K]): void {
    if (key === 'taskStack' || (key === 'mode' && value !== this.data.mode)) {
      this.beginSelectionIntent(key);
    }
    if (key === 'draggingTaskNode') {
      this.setValue(
        'draggingTaskNode',
        detachedDragPayload(value as AppStateData['draggingTaskNode']),
      );
      return;
    }
    if (key === 'taskStack') {
      const stack = value as AppStateData['taskStack'];
      this.recordChoice(stack);
      this.assignTaskSelection(stack, true);
      return;
    }
    if (key === 'inspectorBackStack') {
      const frames = (value as AppStateData['inspectorBackStack']).flatMap((frame) => {
        const detached = inspectorFrame(frame.taskStack);
        return detached === undefined ? [] : [detached];
      });
      this.setValue('inspectorBackStack', Object.freeze(frames));
      return;
    }
    this.setValue(key, value, key === 'taskStack');
  }

  /**
   * Tells the listener, once the change is delivered, that `set('taskStack')` began a selection,
   * even of the task already selected. A refresh through `updateInspectorSelection` or the
   * dependency history never does.
   */
  onTaskSelectionBegun(listener: SelectionBegunListener): () => void {
    this.selectionBegunListeners.add(listener);
    return () => {
      this.selectionBegunListeners.delete(listener);
    };
  }

  private beginSelectionIntent(key: keyof AppStateData): void {
    if (this.delivering) throw new AppStateReentrantMutationError(key);
    this.selectionIntentGeneration++;
  }

  private assignTaskSelection(stack: TaskSelectionNode[], beginsSelection: boolean): void {
    if (this.data.inspectorBackStack.length > 0) {
      this.batch(() => {
        this.setValue('inspectorBackStack', Object.freeze([]));
        this.setValue('taskStack', stack, beginsSelection);
      });
    } else this.setValue('taskStack', stack, beginsSelection);
  }

  /** Explicit navigation within the current inspector frame, retaining dependency history. */
  navigateInspectorSelection(stack: TaskSelectionNode[]): void {
    this.beginSelectionIntent('taskStack');
    this.recordChoice(stack);
    this.updateInspectorSelection(stack);
  }

  /** An unavailable query result clears selection/history without revoking a pending handoff. */
  clearReconciledTaskSelection(): void {
    this.assignTaskSelection([], true);
  }

  /** Refresh the current frame without beginning a new selection or navigation intent. */
  updateInspectorSelection(stack: TaskSelectionNode[]): void {
    this.setValue('taskStack', stack);
  }

  /** Refresh proven frame successors without adding, popping, or selecting a frame. */
  updateInspectorHistoryFrames(frames: readonly InspectorHistoryFrame[]): void {
    const previous = this.data.inspectorBackStack;
    if (frames.length !== previous.length) return;
    const next = previous.map((frame, index) => {
      const candidate = frames[index];
      if (candidate === undefined || sameInspectorFrame(candidate, frame)) return frame;
      return inspectorFrame(candidate.taskStack) ?? frame;
    });
    if (next.every((frame, index) => frame === previous[index])) return;
    this.setValue('inspectorBackStack', Object.freeze(next));
  }

  openInspectorDependency(task: TaskNodeSnapshot): void {
    const destination = inspectorFrame([task.root, ...task.path]);
    if (destination === undefined) return;
    const selected = destination.taskStack[destination.taskStack.length - 1];
    const current = this.data.taskStack[this.data.taskStack.length - 1];
    if (selected === undefined || !sameTaskNodeRef(taskNodeRef(selected), task.target)) return;
    if (current !== undefined && sameTaskNodeRef(taskNodeRef(current), task.target)) {
      this.recordChoice(this.data.taskStack);
      return;
    }
    const previous = inspectorFrame(this.data.taskStack);
    this.batch(() => {
      if (previous !== undefined) {
        this.setValue(
          'inspectorBackStack',
          Object.freeze([...this.data.inspectorBackStack, previous]),
        );
      }
      this.navigateInspectorSelection(freeze([...destination.taskStack]));
    });
  }

  /** A presentation owner may supply a query-validated live successor before the atomic pop. */
  backInspectorDependency(resolvedStack?: readonly TaskSelectionNode[]): boolean {
    const frames = this.data.inspectorBackStack;
    const previous = frames[frames.length - 1];
    if (previous === undefined) return false;
    const destination = resolvedStack === undefined ? previous : inspectorFrame(resolvedStack);
    if (destination === undefined) return false;
    this.batch(() => {
      this.setValue('inspectorBackStack', Object.freeze(frames.slice(0, -1)));
      this.navigateInspectorSelection(freeze([...destination.taskStack]));
    });
    return true;
  }

  /**
   * Marks a root task as being removed (deleted, archived, or moved) by one of this state's own
   * commands until the returned release runs. The release is idempotent; two begins for one
   * reference need two releases.
   */
  beginTaskRemoval(ref: TaskRef): () => void {
    const removal = { key: taskRemovalKey(ref) };
    this.taskRemovals.add(removal);
    return () => {
      this.taskRemovals.delete(removal);
    };
  }

  /** Whether one of this state's own commands is removing the root with this exact reference. */
  isTaskRemovalPending(ref: TaskRef): boolean {
    const key = taskRemovalKey(ref);
    return [...this.taskRemovals].some((removal) => removal.key === key);
  }

  private setValue<K extends keyof AppStateData>(
    key: K,
    value: AppStateData[K],
    beginsSelection = false,
  ): void {
    const prev = this.data[key];
    if (prev === value) return;
    if (this.delivering) throw new AppStateReentrantMutationError(key);
    if (TASK_DRAG_CONTEXT_KEYS.has(key) && this.data.draggingTaskNode !== null) {
      this.batch(() => {
        this.setValue('draggingTaskNode', null);
        this.setValue(key, value, beginsSelection);
      });
      return;
    }
    this.data[key] = value;
    if (beginsSelection) this.selectionBegun = true;
    if (this.batchDepth > 0) {
      const pending = this.pendingChanges.get(key);
      if (pending != null) pending.value = value;
      else this.pendingChanges.set(key, { prev, value });
      return;
    }
    this.publishStandaloneChange(key, value, prev);
  }

  batch(run: () => void): void {
    this.batchDepth += 1;
    try {
      run();
    } finally {
      this.batchDepth -= 1;
      if (this.batchDepth === 0 && !this.delivering) this.flushPendingChanges(true);
    }
  }

  onCommit(listener: CommitListener): () => void {
    this.commitListeners.add(listener);
    return () => {
      this.commitListeners.delete(listener);
    };
  }

  private flushPendingChanges(forceCommit = false): void {
    if (this.delivering || (!forceCommit && this.pendingChanges.size === 0)) return;
    const changes = new Map(
      [...this.pendingChanges].filter(([, change]) => change.prev !== change.value),
    );
    this.pendingChanges = new Map();
    this.delivering = true;
    const errors: unknown[] = [];
    try {
      for (const [key, change] of changes) {
        this.notifyBatchKey(key, change.value, change.prev, errors);
      }
      this.notifyCommit(immutableChangedSet(changes.keys()), errors);
      this.notifySelectionBegun(errors);
    } finally {
      this.delivering = false;
    }
    this.throwDeliveryErrors(errors);
  }

  private notifyBatchKey(
    key: keyof AppStateData,
    value: unknown,
    prev: unknown,
    errors: unknown[],
  ): void {
    const bucket = this.listeners.get(key);
    if (bucket == null) return;
    for (const cb of [...bucket]) {
      try {
        cb(value, prev);
      } catch (error) {
        errors.push(error);
      }
    }
  }

  private publishStandaloneChange(key: keyof AppStateData, value: unknown, prev: unknown): void {
    const errors: unknown[] = [];
    this.delivering = true;
    try {
      this.notifyBatchKey(key, value, prev, errors);
      this.notifyCommit(immutableChangedSet([key]), errors);
      this.notifySelectionBegun(errors);
    } finally {
      this.delivering = false;
    }
    this.throwDeliveryErrors(errors);
  }

  private notifyCommit(changed: ReadonlySet<keyof AppStateData>, errors: unknown[]): void {
    for (const listener of [...this.commitListeners]) {
      try {
        listener(changed);
      } catch (error) {
        errors.push(error);
      }
    }
  }

  private recordChoice(stack: readonly TaskSelectionNode[]): void {
    // An identical stack skips normal state notifications but can reclaim a selection.
    this.pendingChoice = stack;
    if (this.batchDepth === 0 && stack === this.data.taskStack) this.publishChoice();
  }

  private publishChoice(): void {
    // Publish only explicit navigation after the batch. A reconciled inspector may
    // show a parent or a visual replacement when the chosen occurrence is gone.
    const choice = this.pendingChoice;
    this.pendingChoice = undefined;
    if (
      choice !== undefined &&
      choice === this.data.taskStack &&
      this.selectionOwner !== undefined
    ) {
      const current = choice[choice.length - 1];
      this.activeTaskContext?.select(
        this.selectionOwner,
        current === undefined ? undefined : taskNodeRef(current),
      );
    }
  }

  private notifySelectionBegun(errors: unknown[]): void {
    this.publishChoice();
    if (!this.selectionBegun) return;
    this.selectionBegun = false;
    for (const listener of [...this.selectionBegunListeners]) {
      try {
        listener(this.data.taskStack);
      } catch (error) {
        errors.push(error);
      }
    }
  }

  private throwDeliveryErrors(errors: readonly unknown[]): void {
    if (errors.length === 0) return;
    if (errors.length === 1) throw errors[0];
    const error = new Error(`${errors.length} AppState listeners failed`) as Error & {
      errors: readonly unknown[];
    };
    Object.defineProperty(error, 'errors', {
      value: Object.freeze([...errors]),
      enumerable: true,
    });
    throw error;
  }

  on<K extends keyof AppStateData>(key: K, listener: Listener<AppStateData[K]>): () => void {
    let bucket = this.listeners.get(key);
    if (bucket === undefined) {
      bucket = new Set();
      this.listeners.set(key, bucket);
    }
    bucket.add(listener as Listener<unknown>);
    return () => {
      bucket.delete(listener as Listener<unknown>);
    };
  }
}
