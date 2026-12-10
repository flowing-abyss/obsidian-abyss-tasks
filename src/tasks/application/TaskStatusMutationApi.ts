import type { TaskCommandResult } from '../domain/commands';
import type { TaskOccurrenceAddress } from '../domain/taskOccurrence';
import type { TaskNodeRef, TaskSnapshot } from '../domain/types';
import type { TaskReadObservation } from './TaskIntegrationReadApi';
import type { TaskWriteCheck } from './TaskWriteCheck';

export type TaskStrictStatusFailure =
  | 'revision-changed'
  | 'semantics-changed'
  | 'source-unavailable'
  | 'incomplete-read'
  | 'unsupported-precondition';
export interface TaskStrictWriteContext {
  readonly fileIdentity: object;
  readonly filePath: string;
  readonly content: string;
  readonly root: TaskSnapshot;
  readonly target: TaskNodeRef;
}
export interface TaskStatusOccurrenceEffects {
  readonly original: {
    readonly before: TaskOccurrenceAddress;
    readonly after?: TaskOccurrenceAddress;
  };
  readonly next?: TaskOccurrenceAddress;
}
export interface TaskStatusOccurrenceContinuation {
  readonly origin: TaskOccurrenceAddress;
  readonly state: 'retained' | 'removed' | 'unproven';
  readonly current?: TaskOccurrenceAddress;
}
export interface TaskStatusOccurrenceContinuations {
  readonly original: TaskStatusOccurrenceContinuation;
  readonly next?: TaskStatusOccurrenceContinuation;
}
export interface TaskStrictStatusGuard {
  readonly operation: object;
  check(current: TaskStrictWriteContext): TaskStrictStatusFailure | undefined;
  expectCommit(
    current: TaskStrictWriteContext,
    nextContent: string,
    effects?: TaskStatusOccurrenceEffects,
  ): () => void;
}
export interface TaskStatusReadLease {
  readonly observation: TaskReadObservation;
  guard(root: TaskSnapshot, target: TaskNodeRef): TaskStrictStatusGuard;
  failure(): TaskStrictStatusFailure | undefined;
  occurrences(): TaskStatusOccurrenceContinuations;
  markMainUnknown(): void;
  dispose(): void;
}
export interface TaskStatusReadBasisApi {
  capture?(): TaskReadObservation;
  lease(
    root: TaskSnapshot,
    target: TaskNodeRef,
    observation: TaskReadObservation,
    candidate?: TaskWriteCheck['candidate'],
  ):
    | { readonly type: 'ready'; readonly lease: TaskStatusReadLease }
    | { readonly type: 'rejected'; readonly reason: TaskStrictStatusFailure };
}

type TaskStatusIntent =
  | { readonly type: 'complete' }
  | { readonly type: 'set-status'; readonly symbol: string }
  | { readonly type: 'toggle-completion' };
export interface TaskStatusMutationRequest {
  readonly current?: TaskWriteCheck;
  readonly root: TaskSnapshot;
  readonly target: TaskNodeRef;
  readonly observation: TaskReadObservation;
  readonly intent: TaskStatusIntent;
}
export type TaskStatusMutationOutcome =
  | {
      readonly type: 'result';
      readonly result: TaskCommandResult;
      readonly occurrences: TaskStatusOccurrenceContinuations;
    }
  | {
      readonly type: 'rejected';
      readonly reason: TaskStrictStatusFailure | 'missing-default-status' | 'unsupported-status';
    };
export interface TaskStatusMutationApi {
  mutateStatus(request: TaskStatusMutationRequest): Promise<TaskStatusMutationOutcome>;
}
