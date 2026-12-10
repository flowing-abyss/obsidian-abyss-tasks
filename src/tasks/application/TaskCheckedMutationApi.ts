import type { TaskCommandResult } from '../domain/commands';
import type { TaskNodeRef, TaskSnapshot } from '../domain/types';
import type { TaskArchiveSession, TaskQueryApi } from './TaskApplicationApi';
import type { TaskEditPreparationApi } from './TaskEditPreparationApi';
import type { TaskStatusMutationOutcome } from './TaskStatusMutationApi';
import type { TaskWriteCheck } from './TaskWriteCheck';

export interface TaskCheckedMutationApi extends TaskEditPreparationApi {
  readonly queries: Pick<TaskQueryApi, 'resolve'>;
  setCheckedStatus(
    root: TaskSnapshot,
    target: TaskNodeRef,
    symbol: string,
    current: TaskWriteCheck,
  ): Promise<TaskStatusMutationOutcome>;
  setOwnedTracking(
    target: TaskNodeRef,
    running: boolean,
    current: TaskWriteCheck,
  ): Promise<TaskCommandResult>;
  planArchive(): Promise<TaskArchiveSession>;
}
