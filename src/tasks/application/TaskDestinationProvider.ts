import type { TaskDestination, TaskSnapshot } from '../domain/types';

export type TaskDestinationResolution =
  | { readonly type: 'resolved'; readonly destination: TaskDestination }
  | { readonly type: 'unavailable' };

interface TaskDestinationCommitResolution {
  readonly resolution: TaskDestinationResolution;
  readonly effects: 'unchanged' | 'committed' | 'unknown';
}
export interface PreparedTaskNoteGuard {
  current(): boolean;
  readonly acceptsRendered: (content: string) => boolean;
  readonly acceptOwned: (file: object, content: string) => Promise<boolean>;
}
export interface TaskDestinationPlan {
  seal?(templateExecution?: 'configured-templater'): Promise<TaskDestinationPlan>;
  refreshPrepared?(options?: {
    readonly createdDestinationAnchor?: TaskSnapshot;
  }): Promise<TaskDestinationPlan | undefined>;
  sharesPreparedBasis?(other: TaskDestinationPlan): boolean;
  readonly preparedFailure?: 'unsupported-template';
  readonly plannedContent?: string;
  validatePrepared?(): Promise<boolean>;
  checkPrepared?(file: object, live: string): boolean;
  prepareGuarded?(
    validate: () => Promise<boolean>,
    guard: PreparedTaskNoteGuard,
  ): Promise<TaskDestinationCommitResolution>;
  readonly destination: TaskDestination;
  prepare(): Promise<TaskDestinationResolution>;
  validate?(destination: TaskDestination): Promise<boolean>;
}

/** Resolves and, when configured policy requires it, prepares the current default note. */
export interface TaskDestinationProvider {
  planConfiguredDefault(): Promise<TaskDestinationPlan | undefined>;
  planArchive?(): Promise<TaskDestinationPlan | undefined>;
  planExplicit(
    destination: TaskDestination,
    options?: { readonly provision: boolean },
  ): Promise<TaskDestinationPlan>;

  /** Legacy eager adapter retained for existing create callers. */
  resolveConfiguredDefault(): Promise<TaskDestinationResolution>;

  /** Legacy eager adapter retained for existing provision-if-missing callers. */
  prepare(destination: TaskDestination): Promise<TaskDestinationResolution>;
}
