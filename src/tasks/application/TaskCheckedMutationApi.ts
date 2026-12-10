import type { TaskCommandResult } from '../domain/commands';
import type { TaskNodeRef, TaskSnapshot } from '../domain/types';
import type { TaskArchiveSession, TaskQueryApi } from './TaskApplicationApi';
import type { TaskEditPreparationApi } from './TaskEditPreparationApi';
import type { TaskStatusMutationOutcome } from './TaskStatusMutationApi';

export interface TaskCheckedMutationApi extends TaskEditPreparationApi {
  readonly queries: Pick<TaskQueryApi, 'resolve'>;
  setCheckedStatus(
    root: TaskSnapshot,
    target: TaskNodeRef,
    symbol: string,
    current: () => boolean,
  ): Promise<TaskStatusMutationOutcome>;
  setOwnedTracking(
    target: TaskNodeRef,
    running: boolean,
    current: () => boolean,
  ): Promise<TaskCommandResult>;
  planArchive(): Promise<TaskArchiveSession>;
}
