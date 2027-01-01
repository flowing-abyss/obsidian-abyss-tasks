// @vitest-environment node
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { taskPrefixForSubtask } from '../../src/tasks';
import { TaskApplicationService } from '../../src/tasks/application/TaskApplicationService';
import type { TaskBehaviorSettingsProvider } from '../../src/tasks/application/TaskBehaviorSettings';
import type {
  TaskEditCommand,
  TaskRepository,
  TaskRepositoryResult,
} from '../../src/tasks/application/TaskRepository';
import { StatusCatalog } from '../../src/tasks/domain/StatusCatalog';
import { clockFrom } from '../../src/tasks/domain/clock';
import type { TaskResolution } from '../../src/tasks/domain/taskReconciliation';
import type {
  LocalDate,
  SubtaskSnapshot,
  TaskNodeRef,
  TaskRef,
  TaskSnapshot,
} from '../../src/tasks/domain/types';
import { durationMinutes, localDate, localTime } from '../../src/tasks/domain/validation';
import { taskQueryApi, type TestTaskQueries } from '../helpers';
import { expectDefined } from './../helpers';

const ref: TaskRef = { filePath: 'tasks.md', line: 0, revision: 'block:test' };

function snapshot(): TaskSnapshot {
  return {
    ref,
    title: 'task',
    markdownTitle: 'task',
    status: 'open',
    statusSymbol: ' ',
    priority: 'D',
    onCompletion: 'keep' as const,
    onCompletionExplicit: false,
    planning: { due: localDate('2026-07-20') },
    tags: [],
    dependsOn: [],
    subtasks: [],
    comments: [],
    timeEntries: [],
    source: {
      filePath: 'tasks.md',
      line: 0,
      originalMarkdown: '- [ ] task 📅 2026-07-20',
      originalBlock: '- [ ] task 📅 2026-07-20',
    },
    presentation: { linkCount: 0 },
  };
}

function queries(): TestTaskQueries {
  return { ...taskQueryApi(), resolve: () => exactResolution(snapshot()) };
}

function exactQueries(task: TaskSnapshot): TestTaskQueries {
  return { ...queries(), resolve: () => exactResolution(task) };
}

function exactResolution(task: TaskSnapshot): TaskResolution {
  return { type: 'exact', task, basis: { observed: task } };
}

function uncertainResolution(task: TaskSnapshot = snapshot()): TaskResolution {
  return { type: 'uncertain', ref: task.ref };
}

const statuses = new StatusCatalog([
  { id: 'todo', symbol: ' ', type: 'todo', defaultForType: true },
  { id: 'doing', symbol: '/', type: 'in-progress', defaultForType: true },
  { id: 'done', symbol: 'x', type: 'done', defaultForType: true },
  { id: 'done-alt', symbol: 'd', type: 'done', defaultForType: false },
  { id: 'cancelled', symbol: '-', type: 'cancelled', defaultForType: true },
  { id: 'cancelled-alt', symbol: 'k', type: 'cancelled', defaultForType: false },
]);

const clock = { today: vi.fn(() => localDate('2026-07-14')) };

function behaviorSettings(
  overrides: Partial<ReturnType<TaskBehaviorSettingsProvider>> = {},
): ReturnType<TaskBehaviorSettingsProvider> {
  return {
    taskPrefix: '',
    applyTaskPrefixToSubtasks: false,
    inbox: { mode: 'untagged', tag: '', removeTagOnAssign: true },
    taskLifecycle: { addCreatedDate: true, addCompletionDate: true },
    recurrence: { newOccurrencePlacement: 'before', removeScheduledDate: false },
    ...overrides,
  };
}

function unwrapEdit(request: Parameters<TaskRepository['edit']>[0]): TaskEditCommand {
  return 'command' in request ? request.command : request;
}

function service(
  repository: Pick<TaskRepository, 'edit'> &
    Partial<Pick<TaskRepository, 'create' | 'completeRecurrence'>>,
  taskQueries: TestTaskQueries = queries(),
  behaviorSettings?: TaskBehaviorSettingsProvider,
) {
  const originalEdit = repository.edit;
  const edit = vi.fn<TaskRepository['edit']>(async (request) => originalEdit(unwrapEdit(request)));
  const completeRecurrence =
    repository.completeRecurrence != null
      ? vi.fn<TaskRepository['completeRecurrence']>(
          async (request) =>
            repository.completeRecurrence?.('command' in request ? request.command : request) ?? {
              type: 'io-error',
              cause: 'missing-repository',
              contentState: 'unchanged',
            },
        )
      : vi.fn<TaskRepository['completeRecurrence']>();
  return new TaskApplicationService(
    taskQueries,
    {
      hierarchy: vi.fn(),
      editBatch: vi.fn(),
      createDependencySubtask: vi.fn(),
      completeRecurrence,
      create: vi.fn(),
      move: vi.fn(),
      ...repository,
      edit,
    },
    statuses,
    clock,
    undefined,
    behaviorSettings,
  );
}

describe('TaskApplicationService planning commands', () => {
  it('declines checked mutations when the adapter lacks status evidence or a clock instant', async () => {
    const root = snapshot();
    const target: TaskNodeRef = { type: 'task', ref: root.ref };
    const edit = vi.fn<TaskRepository['edit']>();
    const application = service({ edit }, exactQueries(root));
    await expect(application.setCheckedStatus(root, target, 'x', () => true)).resolves.toEqual({
      type: 'rejected',
      reason: 'unsupported-precondition',
    });
    await expect(application.setOwnedTracking(target, true, () => true)).resolves.toEqual({
      type: 'invalid',
      issues: [{ code: 'invalid-target', field: 'time-entry' }],
    });
    expect(edit).not.toHaveBeenCalled();
  });

  it('observes the detached effective tag patch before dispatch with captured policy', async () => {
    let removeTagOnAssign = true;
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: snapshot() },
      changed: true,
    });
    const application = service({ edit }, exactQueries(snapshot()), () =>
      behaviorSettings({ inbox: { mode: 'tag', tag: '#inbox', removeTagOnAssign } }),
    );
    const observer = vi.fn(
      (command: Extract<Parameters<typeof application.execute>[0], { type: 'patch' }>) => {
        expect(edit).not.toHaveBeenCalled();
        expect(command.patch.tags).toEqual({ add: ['#work'], remove: ['#inbox'] });
        removeTagOnAssign = false;
        (command.patch.tags?.remove as string[]).push('#unowned');
      },
    );
    const result = await application.execute(
      { type: 'patch', target: { type: 'task', ref }, patch: { tags: { add: ['work'] } } },
      { onPreparedPatch: observer },
    );
    expect(result.type).toBe('ok');
    expect(observer).toHaveBeenCalledOnce();
    expect(unwrapEdit(expectDefined(edit.mock.calls[0])[0])).toMatchObject({
      patch: { tags: { add: ['#work'], remove: ['#inbox'] } },
    });
  });

  it('observes each retried effective patch with the original policy snapshot', async () => {
    const previous = snapshot();
    const current = { ...previous, ref: { ...previous.ref, revision: 'relocated' } };
    let removeTagOnAssign = true;
    const edit = vi
      .fn<TaskRepository['edit']>()
      .mockResolvedValueOnce({
        type: 'rebased',
        previous,
        current,
        evidence: 'byte-identical-relocation',
      })
      .mockResolvedValueOnce({
        type: 'committed',
        outcome: { type: 'task', task: current },
        changed: true,
      });
    const application = service({ edit }, exactQueries(previous), () =>
      behaviorSettings({ inbox: { mode: 'tag', tag: '#inbox', removeTagOnAssign } }),
    );
    const observed: Array<Extract<Parameters<typeof application.execute>[0], { type: 'patch' }>> =
      [];
    const result = await application.execute(
      {
        type: 'patch',
        target: { type: 'task', ref: previous.ref },
        patch: { tags: { add: ['work'] } },
      },
      {
        onPreparedPatch: (command) => {
          observed.push(command);
          removeTagOnAssign = false;
        },
      },
    );
    expect(result.type).toBe('ok');
    expect(observed.map((command) => command.target.ref)).toEqual([previous.ref, current.ref]);
    expect(observed.map((command) => command.patch.tags)).toEqual(
      Array.from({ length: 2 }, () => ({ add: ['#work'], remove: ['#inbox'] })),
    );
    expect(edit).toHaveBeenCalledTimes(2);
  });

  it('does not replay an ordered tag patch after a concurrent reorder', async () => {
    const previous = { ...snapshot(), tags: ['#a', '#b'] };
    const current = { ...previous, ref: { ...ref, revision: 'external' }, tags: ['#b', '#a'] };
    const edit = vi
      .fn<TaskRepository['edit']>()
      .mockResolvedValueOnce({
        type: 'rebased',
        previous,
        current,
        evidence: 'authority-transition',
      })
      .mockResolvedValueOnce({
        type: 'committed',
        outcome: { type: 'task', task: current },
        changed: true,
      });
    const application = service({ edit }, exactQueries(previous));
    await expect(
      application.execute({
        type: 'patch',
        target: { type: 'task', ref },
        patch: { tags: { add: ['#new'], first: ['#new', '#a'] } },
      }),
    ).resolves.toEqual({ type: 'conflict', current });
    expect(edit).toHaveBeenCalledOnce();
  });

  it('does not write when a prepared-patch observer fails', async () => {
    const edit = vi.fn<TaskRepository['edit']>();
    const application = service({ edit }, exactQueries(snapshot()));
    await expect(
      application.execute(
        {
          type: 'patch',
          target: { type: 'task', ref },
          patch: { priority: { type: 'set', value: 'A' } },
        },
        {
          onPreparedPatch: () => {
            throw new Error('Observer failure');
          },
        },
      ),
    ).resolves.toMatchObject({ type: 'io-error', cause: 'repository-error' });
    expect(edit).not.toHaveBeenCalled();
  });

  it('always forwards the captured day for an unstamped subtask request', async () => {
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: snapshot() },
      changed: true,
    });
    const application = new TaskApplicationService(
      queries(),
      {
        edit,
        hierarchy: vi.fn(),
        editBatch: vi.fn(),
        createDependencySubtask: vi.fn(),
        completeRecurrence: vi.fn(),
        create: vi.fn(),
        move: vi.fn(),
      },
      statuses,
      clock,
      undefined,
      () => ({
        taskPrefix: '',
        applyTaskPrefixToSubtasks: false,
        inbox: { mode: 'untagged', tag: '', removeTagOnAssign: true },
        taskLifecycle: { addCreatedDate: false, addCompletionDate: false },
        recurrence: { newOccurrencePlacement: 'before', removeScheduledDate: false },
      }),
    );

    await application.execute({
      type: 'add-subtask',
      parent: { type: 'task', ref },
      text: 'child',
    });

    expect(edit).toHaveBeenCalledWith({
      type: 'add-subtask',
      parent: { type: 'task', ref },
      text: 'child',
      today: localDate('2026-07-14'),
      addCreatedDate: false,
    });
  });

  it('does not permit an enabled subtask stamp without its explicit day', () => {
    // The stamped shape without its day is not a command.
    expectTypeOf<{
      type: 'add-subtask';
      parent: { type: 'task'; ref: TaskRef };
      text: string;
      addCreatedDate: true;
    }>().not.toExtend<TaskEditCommand>();
    // The same shape with its day is an add-subtask command.
    expectTypeOf<{
      type: 'add-subtask';
      parent: { type: 'task'; ref: TaskRef };
      text: string;
      today: LocalDate;
      addCreatedDate: true;
    }>().toExtend<Extract<TaskEditCommand, { type: 'add-subtask' }>>();
  });

  it.each([
    ['zero shift', { type: 'shift-schedule' as const, ref, days: 0 }],
    ['unsafe shift', { type: 'shift-schedule' as const, ref, days: Number.MAX_SAFE_INTEGER + 1 }],
    [
      'fractional timed move',
      { type: 'move-time-slot' as const, ref, days: 1.5, time: localTime('09:15') },
    ],
    [
      'unsafe timed move',
      {
        type: 'move-time-slot' as const,
        ref,
        days: Number.MAX_SAFE_INTEGER + 1,
        time: localTime('09:15'),
      },
    ],
    ['fractional all-day move', { type: 'move-to-all-day' as const, ref, days: -0.5 }],
  ])('rejects a $name day delta before repository access', async (_name, command) => {
    const edit = vi.fn<TaskRepository['edit']>();

    await expect(service({ edit }).execute(command)).resolves.toEqual({
      type: 'invalid',
      issues: [{ code: 'invalid-target', field: 'days' }],
    });
    expect(edit).not.toHaveBeenCalled();
  });

  it.each([
    {
      command: {
        type: 'move-time-slot' as const,
        ref,
        days: -1,
        time: localTime('10:15'),
      },
      planning: { start: localDate('0000-01-01'), due: localDate('0000-01-03') },
    },
    {
      command: { type: 'move-to-all-day' as const, ref, days: 1 },
      planning: { start: localDate('9999-12-29'), due: localDate('9999-12-31') },
    },
  ])(
    'rejects an out-of-range $command.type before repository access',
    async ({ command, planning }) => {
      const edit = vi.fn<TaskRepository['edit']>();
      const current = { ...snapshot(), planning };

      await expect(service({ edit }, exactQueries(current)).execute(command)).resolves.toEqual({
        type: 'invalid',
        issues: [{ code: 'invalid-date', field: 'schedule' }],
      });
      expect(edit).not.toHaveBeenCalled();
    },
  );

  it.each<Extract<TaskRepositoryResult, { readonly type: 'conflict' | 'not-found' | 'ambiguous' }>>(
    [
      { type: 'conflict', current: snapshot() },
      { type: 'not-found', target: { type: 'task', ref } },
      { type: 'ambiguous', candidates: [{ root: snapshot(), target: { type: 'task', ref } }] },
    ],
  )('rejects a non-exact move reference without a repository write: $type', async (result) => {
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue(result);
    const nonExactQueries: TestTaskQueries = {
      ...queries(),
      resolve: () => {
        if (result.type === 'not-found') return { type: 'not-found', ref };
        if (result.type === 'ambiguous') return result;
        return { type: 'uncertain', ref };
      },
    };

    await expect(
      service({ edit }, nonExactQueries).execute({
        type: 'move-to-all-day',
        ref,
        days: 1,
      }),
    ).resolves.toEqual(
      result.type === 'ambiguous' ? result : { type: 'not-found', target: { type: 'task', ref } },
    );
    expect(edit).not.toHaveBeenCalled();
  });

  it.each([
    { type: 'shift-schedule' as const, ref, days: -2 },
    { type: 'move-time-slot' as const, ref, days: 0, time: localTime('14:45') },
    { type: 'move-to-all-day' as const, ref, days: 0 },
  ])('delegates one atomic arbitrary-day $type command unchanged', async (command) => {
    const committed: TaskRepositoryResult = {
      type: 'committed',
      outcome: { type: 'task', task: snapshot() },
      changed: true,
    };
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue(committed);

    await expect(service({ edit }).execute(command)).resolves.toEqual({
      type: 'ok',
      outcome: committed.outcome,
      changed: true,
    });
    expect(edit).toHaveBeenCalledOnce();
    expect(edit).toHaveBeenCalledWith(command);
  });

  it('rejects an empty create body before destination resolution or repository access', async () => {
    const edit = vi.fn<TaskRepository['edit']>();
    const create = vi.fn<TaskRepository['create']>();

    await expect(
      service({ edit, create }).execute({
        type: 'create',
        markdownBody: '   ',
        destination: {
          type: 'explicit',
          destination: { filePath: 'tasks.md', insertion: { type: 'append' } },
        },
      }),
    ).resolves.toEqual({
      type: 'invalid',
      issues: [{ code: 'invalid-title', field: 'title' }],
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('applies the frozen Markdown prefix once to explicit root creation', async () => {
    const created = snapshot();
    const create = vi.fn<TaskRepository['create']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: created },
      changed: true,
    });
    const application = service({ edit: vi.fn(), create }, queries(), () =>
      behaviorSettings({ taskPrefix: 'Plan `#code` #work' }),
    );

    await application.execute({
      type: 'create',
      markdownBody: 'new root #work',
      destination: {
        type: 'explicit',
        destination: { filePath: 'tasks.md', insertion: { type: 'append' } },
      },
    });

    expect(create).toHaveBeenCalledWith(
      { filePath: 'tasks.md', insertion: { type: 'append' } },
      {
        markdownBody: 'Plan `#code` new root #work',
        today: localDate('2026-07-14'),
        addCreatedDate: true,
        addCompletionDate: true,
      },
    );
  });

  it('removes a visible Inbox tag during root creation when another visible tag is added', async () => {
    const create = vi.fn<TaskRepository['create']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: snapshot() },
      changed: true,
    });
    const application = service({ edit: vi.fn(), create }, queries(), () =>
      behaviorSettings({
        taskPrefix: 'Plan `#inbox` #inbox',
        inbox: { mode: 'tag', tag: '#inbox', removeTagOnAssign: true },
      }),
    );

    await application.execute({
      type: 'create',
      markdownBody: 'new root #work',
      destination: {
        type: 'explicit',
        destination: { filePath: 'tasks.md', insertion: { type: 'append' } },
      },
    });

    expect(create).toHaveBeenCalledWith(
      { filePath: 'tasks.md', insertion: { type: 'append' } },
      expect.objectContaining({ markdownBody: 'Plan `#inbox` new root #work' }),
    );
  });

  it.each([
    [
      'before a duplicate assigned tag',
      'Task #inbox #work #work final text',
      'Task #work final text',
    ],
    [
      'between duplicate assigned tags',
      'Task #work #inbox #work final [docs](https://example.com/#fragment)',
      'Task #work final [docs](https://example.com/#fragment)',
    ],
    [
      'after a duplicate assigned tag',
      'Task #work #work #inbox final text',
      'Task #work final text',
    ],
    [
      'when Inbox is also duplicated',
      'Task #inbox #inbox #work trailing prose',
      'Task #work trailing prose',
    ],
  ])('preserves exact Markdown when Inbox appears %s', async (_name, markdownBody, expected) => {
    const create = vi.fn<TaskRepository['create']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: snapshot() },
      changed: true,
    });
    const application = service({ edit: vi.fn(), create }, queries(), () =>
      behaviorSettings({
        inbox: { mode: 'tag', tag: '#inbox', removeTagOnAssign: true },
      }),
    );

    await application.execute({
      type: 'create',
      markdownBody,
      destination: {
        type: 'explicit',
        destination: { filePath: 'tasks.md', insertion: { type: 'append' } },
      },
    });

    expect(create).toHaveBeenCalledWith(
      { filePath: 'tasks.md', insertion: { type: 'append' } },
      expect.objectContaining({ markdownBody: expected }),
    );
  });

  it('preserves Markdown link destinations while deduplicating visible creation tags', async () => {
    const create = vi.fn<TaskRepository['create']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: snapshot() },
      changed: true,
    });
    const application = service({ edit: vi.fn(), create }, queries(), () =>
      behaviorSettings({ taskPrefix: '#work' }),
    );

    await application.execute({
      type: 'create',
      markdownBody: 'Read [docs](https://example.com/#work) and preserve #worké',
      destination: {
        type: 'explicit',
        destination: { filePath: 'tasks.md', insertion: { type: 'append' } },
      },
    });

    expect(create).toHaveBeenCalledWith(
      { filePath: 'tasks.md', insertion: { type: 'append' } },
      expect.objectContaining({
        markdownBody: 'Read [docs](https://example.com/#work) and preserve #worké',
      }),
    );
  });

  it('scopes creation deduplication and Inbox removal to each task line', async () => {
    const create = vi.fn<TaskRepository['create']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: snapshot() },
      changed: true,
    });
    const application = service({ edit: vi.fn(), create }, queries(), () =>
      behaviorSettings({
        inbox: { mode: 'tag', tag: '#inbox', removeTagOnAssign: true },
      }),
    );

    await application.execute({
      type: 'create',
      markdownBody:
        'Root #work\n  - [ ] Child #work\n  - > Description #work\n  - [ ] Other #inbox\n    - [ ] Grandchild #home',
      destination: {
        type: 'explicit',
        destination: { filePath: 'tasks.md', insertion: { type: 'append' } },
      },
    });

    expect(create).toHaveBeenCalledWith(
      { filePath: 'tasks.md', insertion: { type: 'append' } },
      expect.objectContaining({
        markdownBody:
          'Root #work\n  - [ ] Child #work\n  - > Description #work\n  - [ ] Other #inbox\n    - [ ] Grandchild #home',
      }),
    );

    create.mockClear();
    await application.execute({
      type: 'create',
      markdownBody: 'Inbox root #inbox\n  - [ ] Tagged child #work',
      destination: {
        type: 'explicit',
        destination: { filePath: 'tasks.md', insertion: { type: 'append' } },
      },
    });
    expect(create).toHaveBeenCalledWith(
      { filePath: 'tasks.md', insertion: { type: 'append' } },
      expect.objectContaining({
        markdownBody: 'Inbox root #inbox\n  - [ ] Tagged child #work',
      }),
    );
  });

  it.each([
    {
      name: 'tagged prefix',
      taskPrefix: '#work',
      markdownBody: 'Captured',
      expectedMarkdown: 'Captured',
      expectedTags: ['#inbox'],
    },
    {
      name: 'tagged body',
      taskPrefix: '',
      markdownBody: 'Captured #work',
      expectedMarkdown: 'Captured #work',
      expectedTags: [],
    },
  ])(
    'composes an initial Inbox addition with a $name before applying creation policy',
    async ({ taskPrefix, markdownBody, expectedMarkdown, expectedTags }) => {
      const create = vi.fn<TaskRepository['create']>().mockResolvedValue({
        type: 'committed',
        outcome: { type: 'task', task: snapshot() },
        changed: true,
      });
      const application = service({ edit: vi.fn(), create }, queries(), () =>
        behaviorSettings({
          taskPrefix,
          inbox: { mode: 'tag', tag: '#inbox', removeTagOnAssign: true },
        }),
      );

      await application.execute({
        type: 'create',
        markdownBody,
        initial: { tags: { add: ['#inbox'] } },
        destination: {
          type: 'explicit',
          destination: { filePath: 'tasks.md', insertion: { type: 'append' } },
        },
      });

      expect(create).toHaveBeenCalledWith(
        { filePath: 'tasks.md', insertion: { type: 'append' } },
        expect.objectContaining({
          markdownBody: expectedMarkdown,
          initial: { tags: { add: expectedTags } },
        }),
      );
    },
  );

  it.each([
    { text: 'new child', expected: 'Plan #work new child' },
    { text: 'new child #specific', expected: 'Plan new child #specific' },
  ])('applies fallback prefix tags to ordinary subtasks: $text', async ({ text, expected }) => {
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: snapshot() },
      changed: true,
    });

    await service({ edit }, queries(), () =>
      behaviorSettings({
        taskPrefix: 'Plan #work',
        applyTaskPrefixToSubtasks: true,
        inbox: { mode: 'tag', tag: '#inbox', removeTagOnAssign: true },
      }),
    ).execute({
      type: 'add-subtask',
      parent: { type: 'task', ref },
      text,
    });

    expect(edit).toHaveBeenCalledWith({
      type: 'add-subtask',
      parent: { type: 'task', ref },
      text: expected,
      today: localDate('2026-07-14'),
      addCreatedDate: true,
    });
  });

  it('applies Inbox removal to tags authored while creating an ordinary subtask', async () => {
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: snapshot() },
      changed: true,
    });

    await service({ edit }, exactQueries({ ...snapshot(), tags: ['#project'] }), () =>
      behaviorSettings({
        taskPrefix: 'Plan `#inbox` #inbox',
        applyTaskPrefixToSubtasks: true,
        inbox: { mode: 'both', tag: '#inbox', removeTagOnAssign: true },
      }),
    ).execute({
      type: 'add-subtask',
      parent: { type: 'task', ref },
      text: 'new child #work',
    });

    expect(edit).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Plan `#inbox` new child #work' }),
    );
  });

  it('rejects a bare carriage return in description text before repository access', async () => {
    const edit = vi.fn<TaskRepository['edit']>();

    await expect(
      service({ edit }).execute({
        type: 'set-description',
        target: { type: 'task', ref },
        text: 'first\rsecond',
      }),
    ).resolves.toEqual({
      type: 'invalid',
      issues: [{ code: 'invalid-target', field: 'description' }],
    });
    expect(edit).not.toHaveBeenCalled();
  });

  it('stamps add-comment with the injected atomic instant before repository delegation', async () => {
    const committed: TaskRepositoryResult = {
      type: 'committed',
      outcome: { type: 'task', task: snapshot() },
      changed: true,
    };
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue(committed);
    const preciseClock = {
      read: vi.fn(() => clockFrom(Date.parse('2026-07-14T05:04:03Z'), 420).read()),
    };
    const application = new TaskApplicationService(
      queries(),
      {
        edit,
        hierarchy: vi.fn(),
        editBatch: vi.fn(),
        createDependencySubtask: vi.fn(),
        completeRecurrence: vi.fn(),
        create: vi.fn(),
        move: vi.fn(),
      },
      statuses,
      preciseClock,
    );

    await expect(
      application.execute({
        type: 'add-comment',
        parent: { type: 'task', ref },
        text: 'from the injected clock\r\n \t\r- literal',
      }),
    ).resolves.toEqual({ type: 'ok', outcome: committed.outcome, changed: true });

    expect(preciseClock.read).toHaveBeenCalledOnce();
    expect(edit).toHaveBeenCalledWith({
      type: 'add-comment',
      parent: { type: 'task', ref },
      text: 'from the injected clock\n\\- literal',
      stamp: '2026-07-14T12:04:03+07:00',
    });
  });

  it('rejects unsafe multiline code before repository or clock access', async () => {
    const edit = vi.fn<TaskRepository['edit']>();
    clock.today.mockClear();
    await expect(
      service({ edit }).execute({
        type: 'add-comment',
        parent: { type: 'task', ref },
        text: '`code\n2. literal`',
      }),
    ).resolves.toEqual({
      type: 'invalid',
      issues: [{ code: 'unsafe-comment-continuation', field: 'comment' }],
    });
    expect(edit).not.toHaveBeenCalled();
    expect(clock.today).not.toHaveBeenCalled();
  });

  it('rejects add-comment when a legacy date-only clock cannot supply a real instant', async () => {
    const edit = vi.fn<TaskRepository['edit']>();

    await expect(
      service({ edit }).execute({
        type: 'add-comment',
        parent: { type: 'task', ref },
        text: 'must not receive an invented timestamp',
      }),
    ).resolves.toEqual({
      type: 'invalid',
      issues: [{ code: 'invalid-target', field: 'comment' }],
    });
    expect(edit).not.toHaveBeenCalled();
  });

  it('normalizes an empty description to the explicit clear command', async () => {
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: snapshot() },
      changed: true,
    });

    await service({ edit }).execute({
      type: 'set-description',
      target: { type: 'task', ref },
      text: ' \t ',
    });

    expect(edit).toHaveBeenCalledWith({
      type: 'set-description',
      target: { type: 'task', ref },
      text: null,
    });
  });

  it('delegates nested structural commands without weakening their references', async () => {
    const parent = { type: 'task' as const, ref };
    const first = { parent, relativeLine: 1, originalBlock: '  - [ ] first' };
    const second = { parent, relativeLine: 2, originalBlock: '  - [ ] second' };
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: snapshot() },
      changed: true,
    });
    const application = service({ edit });

    await application.execute({ type: 'add-subtask', parent, text: 'new child' });
    await application.execute({ type: 'delete-subtask', subtask: first });
    await application.execute({
      type: 'reorder-subtask',
      subtask: first,
      target: second,
      placement: 'after',
    });

    expect(edit.mock.calls.map(([command]) => command)).toEqual([
      {
        type: 'add-subtask',
        parent,
        text: 'new child',
        today: localDate('2026-07-14'),
        addCreatedDate: true,
      },
      { type: 'delete-subtask', subtask: first },
      {
        type: 'reorder-subtask',
        subtask: first,
        target: second,
        placement: 'after',
      },
    ]);
  });

  it.each(['', '   ', 'line one\nline two', 'line one\rline two'])(
    'rejects invalid add-subtask text %j before the repository',
    async (text) => {
      const edit = vi.fn<TaskRepository['edit']>();

      await expect(
        service({ edit }).execute({ type: 'add-subtask', parent: { type: 'task', ref }, text }),
      ).resolves.toEqual({
        type: 'invalid',
        issues: [{ code: 'invalid-target', field: 'subtask' }],
      });
      expect(edit).not.toHaveBeenCalled();
    },
  );

  it.each([
    { type: 'add-comment' as const, parent: { type: 'task' as const, ref }, text: '' },
    {
      type: 'update-comment' as const,
      comment: {
        parent: { type: 'task' as const, ref },
        relativeLine: 1,
        originalMarkdown: '  - old',
      },
      text: ' \t\n',
    },
  ])('rejects invalid $type text before the repository or Clock', async (command) => {
    const edit = vi.fn<TaskRepository['edit']>();
    clock.today.mockClear();

    await expect(service({ edit }).execute(command)).resolves.toEqual({
      type: 'invalid',
      issues: [{ code: 'invalid-target', field: 'comment' }],
    });
    expect(edit).not.toHaveBeenCalled();
    expect(clock.today).not.toHaveBeenCalled();
  });

  it.each([
    {
      type: 'patch' as const,
      target: { type: 'task' as const, ref },
      patch: { markdownTitle: { type: 'set' as const, value: 'New [[Title]]' } },
    },
    {
      type: 'append-title' as const,
      target: { type: 'task' as const, ref },
      markdown: '[[Attachment.png|image]]',
    },
    {
      type: 'edit-link' as const,
      target: { type: 'title' as const, target: { type: 'task' as const, ref } },
      occurrence: 0,
      replacement: '[[Changed]]',
    },
  ])('delegates the source-aware $type command unchanged', async (command) => {
    const committed: TaskRepositoryResult = {
      type: 'committed',
      outcome: { type: 'task', task: snapshot() },
      changed: true,
    };
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue(committed);

    await expect(service({ edit }).execute(command)).resolves.toEqual({
      type: 'ok',
      outcome: committed.outcome,
      changed: true,
    });
    expect(edit).toHaveBeenCalledWith(command);
  });

  it.each([
    {
      command: {
        type: 'patch' as const,
        target: { type: 'task' as const, ref },
        patch: { markdownTitle: { type: 'set' as const, value: 'changed\n- [ ] injected' } },
      },
      field: 'title',
    },
    {
      command: {
        type: 'append-title' as const,
        target: { type: 'task' as const, ref },
        markdown: 'later\rinjected',
      },
      field: 'title',
    },
    {
      command: {
        type: 'edit-link' as const,
        target: { type: 'title' as const, target: { type: 'task' as const, ref } },
        occurrence: 0,
        replacement: '[[Changed]]\n- [ ] injected',
      },
      field: 'link',
    },
  ])(
    'rejects multiline $command.type input before touching the repository',
    async ({ command, field }) => {
      const edit = vi.fn<TaskRepository['edit']>();

      await expect(service({ edit }).execute(command)).resolves.toEqual({
        type: 'invalid',
        issues: [{ code: 'invalid-target', field }],
      });
      expect(edit).not.toHaveBeenCalled();
    },
  );

  it('normalizes task tag patches once at the application boundary with removal winning', async () => {
    const committed: TaskRepositoryResult = {
      type: 'committed',
      outcome: { type: 'task', task: snapshot() },
      changed: true,
    };
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue(committed);

    await service({ edit }).execute({
      type: 'patch',
      target: { type: 'task', ref },
      patch: {
        tags: {
          add: ['work', '#deep/nested', '#work', 'later', '#deep/nested'],
          remove: ['#old', 'work', '#old', 'later'],
        },
      },
    });

    expect(edit).toHaveBeenCalledWith({
      type: 'patch',
      target: { type: 'task', ref },
      patch: {
        tags: {
          add: ['#deep/nested'],
          remove: ['#old', '#work', '#later'],
        },
      },
    });
  });

  it('normalizes multiple command-array tokens and rejects a mixed invalid array atomically', async () => {
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: snapshot() },
      changed: true,
    });
    const application = service({ edit });

    await application.execute({
      type: 'patch',
      target: { type: 'task', ref },
      patch: { tags: { add: ['##work #home work'] } },
    });
    await expect(
      application.execute({
        type: 'patch',
        target: { type: 'task', ref },
        patch: { tags: { add: ['#valid #bad!'] } },
      }),
    ).resolves.toEqual({
      type: 'invalid',
      issues: [{ code: 'invalid-target', field: 'tags' }],
    });

    expect(edit).toHaveBeenCalledOnce();
    expect(edit).toHaveBeenCalledWith({
      type: 'patch',
      target: { type: 'task', ref },
      patch: { tags: { add: ['#work', '#home'] } },
    });
  });

  it('owns inbox removal policy for assignment while preserving self-assignment and removal-only patches', async () => {
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: snapshot() },
      changed: true,
    });
    const application = service({ edit }, queries(), () => ({
      taskLifecycle: { addCreatedDate: true, addCompletionDate: true },
      recurrence: { newOccurrencePlacement: 'before', removeScheduledDate: false },
      taskPrefix: '',
      applyTaskPrefixToSubtasks: false,
      inbox: { mode: 'both', tag: '#inbox', removeTagOnAssign: true },
    }));

    await application.execute({
      type: 'patch',
      target: { type: 'task', ref },
      patch: { tags: { add: ['work'] } },
    });
    await application.execute({
      type: 'patch',
      target: { type: 'task', ref },
      patch: { tags: { add: ['inbox'] } },
    });
    await application.execute({
      type: 'patch',
      target: { type: 'task', ref },
      patch: { tags: { remove: ['old'] } },
    });

    expect(edit.mock.calls.map(([request]) => unwrapEdit(request))).toEqual([
      {
        type: 'patch',
        target: { type: 'task', ref },
        patch: { tags: { add: ['#work'], remove: ['#inbox'] } },
      },
      {
        type: 'patch',
        target: { type: 'task', ref },
        patch: { tags: { add: ['#inbox'] } },
      },
      {
        type: 'patch',
        target: { type: 'task', ref },
        patch: { tags: { remove: ['#old'] } },
      },
    ]);
  });

  it('uses case identity for command deduplication, Inbox policy and removal precedence', async () => {
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: snapshot() },
      changed: true,
    });
    const application = service({ edit }, queries(), () => ({
      taskLifecycle: { addCreatedDate: true, addCompletionDate: true },
      recurrence: { newOccurrencePlacement: 'before', removeScheduledDate: false },
      taskPrefix: '',
      applyTaskPrefixToSubtasks: false,
      inbox: { mode: 'tag', tag: '#Inbox', removeTagOnAssign: true },
    }));
    for (const tags of [
      { add: ['#Work', '#work'] },
      { add: ['#inbox', '#work'] },
      { add: ['#Work'], remove: ['#work'] },
      { add: ['#Inbox'], remove: ['#inbox'] },
    ])
      await application.execute({ type: 'patch', target: { type: 'task', ref }, patch: { tags } });
    expect(edit.mock.calls.map(([request]) => unwrapEdit(request))).toEqual([
      {
        type: 'patch',
        target: { type: 'task', ref },
        patch: { tags: { add: ['#Work'], remove: ['#Inbox'] } },
      },
      {
        type: 'patch',
        target: { type: 'task', ref },
        patch: { tags: { add: ['#work'], remove: ['#Inbox'] } },
      },
      {
        type: 'patch',
        target: { type: 'task', ref },
        patch: { tags: { add: [], remove: ['#work', '#Inbox'] } },
      },
      {
        type: 'patch',
        target: { type: 'task', ref },
        patch: { tags: { add: [], remove: ['#inbox'] } },
      },
    ]);
  });
  it('normalizes nested-task tag patches without changing the target reference', async () => {
    const childRef = {
      parent: { type: 'task' as const, ref },
      relativeLine: 1,
      originalBlock: '  - [ ] child',
    };
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: snapshot() },
      changed: true,
    });

    await service({ edit }).execute({
      type: 'patch',
      target: { type: 'subtask', ref: childRef },
      patch: { tags: { add: ['child/next'], remove: [] } },
    });

    expect(edit).toHaveBeenCalledWith({
      type: 'patch',
      target: { type: 'subtask', ref: childRef },
      patch: { tags: { add: ['#child/next'], remove: [] } },
    });
  });

  it.each(['#bad!', '#bad\\tag', '#broken/'])(
    'rejects invalid tag %j before touching the repository',
    async (tag) => {
      const edit = vi.fn<TaskRepository['edit']>();

      await expect(
        service({ edit }).execute({
          type: 'patch',
          target: { type: 'task', ref },
          patch: { tags: { add: [tag] } },
        }),
      ).resolves.toEqual({
        type: 'invalid',
        issues: [{ code: 'invalid-target', field: 'tags' }],
      });
      expect(edit).not.toHaveBeenCalled();
    },
  );

  it('delegates a typed planning patch and maps a committed result', async () => {
    const committed: TaskRepositoryResult = {
      type: 'committed',
      outcome: { type: 'task', task: snapshot() },
      changed: true,
    };
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue(committed);
    const service = new TaskApplicationService(
      queries(),
      {
        edit,
        hierarchy: vi.fn(),
        editBatch: vi.fn(),
        createDependencySubtask: vi.fn(),
        completeRecurrence: vi.fn(),
        create: vi.fn(),
        move: vi.fn(),
      },
      statuses,
      clock,
    );
    const command = {
      type: 'patch' as const,
      target: { type: 'task' as const, ref },
      patch: { due: { type: 'set' as const, value: localDate('2026-07-20') } },
    };

    await expect(service.execute(command)).resolves.toEqual({
      type: 'ok',
      outcome: committed.outcome,
      changed: true,
    });
    expect(edit).toHaveBeenCalledWith(command);
  });

  it.each<TaskRepositoryResult>([
    { type: 'conflict', current: snapshot() },
    { type: 'not-found', target: { type: 'task', ref } },
    { type: 'ambiguous', candidates: [{ root: snapshot(), target: { type: 'task', ref } }] },
    { type: 'invalid', issues: [{ code: 'inverted-span', field: 'start,due' }] },
    {
      type: 'io-error',
      cause: 'disk unavailable',
      path: 'tasks.md',
      contentState: 'unknown',
    },
  ])('preserves the structured repository result $type', async (result) => {
    const repository: TaskRepository = {
      edit: vi.fn().mockResolvedValue(result),
      hierarchy: vi.fn(),
      editBatch: vi.fn(),
      createDependencySubtask: vi.fn(),
      completeRecurrence: vi.fn(),
      create: vi.fn(),
      move: vi.fn(),
    };
    const service = new TaskApplicationService(queries(), repository, statuses, clock);

    await expect(
      service.execute({ type: 'reschedule', ref, date: localDate('2026-07-21') }),
    ).resolves.toEqual(result);
  });

  it('maps an unexpected adapter rejection without leaking task Markdown', async () => {
    const repository: TaskRepository = {
      edit: vi.fn().mockRejectedValue(new Error('- [ ] secret task')),
      hierarchy: vi.fn(),
      editBatch: vi.fn(),
      createDependencySubtask: vi.fn(),
      completeRecurrence: vi.fn(),
      create: vi.fn(),
      move: vi.fn(),
    };
    const service = new TaskApplicationService(queries(), repository, statuses, clock);

    await expect(
      service.execute({ type: 'reschedule', ref, date: localDate('2026-07-21') }),
    ).resolves.toEqual({
      type: 'io-error',
      cause: 'repository-error',
      contentState: 'unknown',
    });
  });

  it.each([
    {
      type: 'set-time-slot' as const,
      ref,
      date: localDate('2026-07-21'),
      time: localTime('09:30'),
      duration: durationMinutes(90),
    },
    { type: 'convert-to-all-day' as const, ref, date: localDate('2026-07-21') },
    {
      type: 'set-span-boundary' as const,
      ref,
      boundary: 'start' as const,
      date: localDate('2026-07-19'),
    },
    { type: 'extend-span' as const, ref, due: localDate('2026-07-22') },
  ])('delegates the semantic $type command unchanged', async (command) => {
    const committed: TaskRepositoryResult = {
      type: 'committed',
      outcome: { type: 'task', task: snapshot() },
      changed: true,
    };
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue(committed);
    const service = new TaskApplicationService(
      queries(),
      {
        edit,
        hierarchy: vi.fn(),
        editBatch: vi.fn(),
        createDependencySubtask: vi.fn(),
        completeRecurrence: vi.fn(),
        create: vi.fn(),
        move: vi.fn(),
      },
      statuses,
      clock,
    );

    await expect(service.execute(command)).resolves.toEqual({
      type: 'ok',
      outcome: committed.outcome,
      changed: true,
    });
    expect(edit).toHaveBeenCalledOnce();
    expect(edit).toHaveBeenCalledWith(command);
  });

  it('delegates one atomic span shift and returns its updated snapshot', async () => {
    const updated = {
      ...snapshot(),
      ref: { ...ref, revision: 'shifted' },
      planning: { start: localDate('2026-07-19'), due: localDate('2026-07-21') },
    };
    const committed: TaskRepositoryResult = {
      type: 'committed',
      outcome: { type: 'task', task: updated },
      changed: true,
    };
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue(committed);
    const command = { type: 'shift-schedule' as const, ref, days: 1 as const };

    await expect(service({ edit }).execute(command)).resolves.toEqual({
      type: 'ok',
      outcome: committed.outcome,
      changed: true,
    });
    expect(edit).toHaveBeenCalledOnce();
    expect(edit).toHaveBeenCalledWith(command);
  });

  it.each<TaskRepositoryResult>([
    { type: 'conflict', current: snapshot() },
    { type: 'not-found', target: { type: 'task', ref } },
    { type: 'ambiguous', candidates: [{ root: snapshot(), target: { type: 'task', ref } }] },
    { type: 'invalid', issues: [{ code: 'invalid-date', field: 'schedule' }] },
  ])('preserves the $type result of a schedule shift', async (result) => {
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue(result);

    await expect(
      service({ edit }).execute({ type: 'shift-schedule', ref, days: 1 }),
    ).resolves.toEqual(result);
    expect(edit).toHaveBeenCalledOnce();
  });

  it('maps a schedule-shift repository rejection to a structured io error', async () => {
    const edit = vi.fn<TaskRepository['edit']>().mockRejectedValue(new Error('disk unavailable'));

    await expect(
      service({ edit }).execute({ type: 'shift-schedule', ref, days: 1 }),
    ).resolves.toEqual({
      type: 'io-error',
      cause: 'repository-error',
      contentState: 'unknown',
    });
    expect(edit).toHaveBeenCalledOnce();
  });

  it('normalizes uppercase X and stamps a genuine transition with the injected local day', async () => {
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: snapshot() },
      changed: true,
    });
    const exactQueries: TestTaskQueries = {
      ...queries(),
      resolve: () => exactResolution(snapshot()),
    };
    clock.today.mockClear();

    await service({ edit }, exactQueries).execute({
      type: 'set-status',
      target: { type: 'task', ref },
      symbol: 'X',
    });

    expect(clock.today).toHaveBeenCalledOnce();
    expect(edit).toHaveBeenCalledWith({
      type: 'set-status',
      target: { type: 'task', ref },
      symbol: 'x',
      stamp: localDate('2026-07-14'),
      addCompletionDate: true,
    });
  });

  it('rejects unknown status symbols after one immutable Clock capture', async () => {
    const edit = vi.fn<TaskRepository['edit']>();
    clock.today.mockClear();

    await expect(
      service({ edit }).execute({
        type: 'set-status',
        target: { type: 'task', ref },
        symbol: '?',
      }),
    ).resolves.toEqual({
      type: 'invalid',
      issues: [{ code: 'invalid-status', field: 'status' }],
    });
    expect(edit).not.toHaveBeenCalled();
    expect(clock.today).toHaveBeenCalledOnce();
  });

  it('toggles done to the configured todo with one immutable Clock capture', async () => {
    const done = { ...snapshot(), status: 'done' as const, statusSymbol: 'x' };
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: snapshot() },
      changed: true,
    });
    const exactQueries: TestTaskQueries = {
      ...queries(),
      resolve: () => exactResolution(done),
    };
    clock.today.mockClear();

    await service({ edit }, exactQueries).execute({
      type: 'toggle-completion',
      target: { type: 'task', ref },
    });

    expect(clock.today).toHaveBeenCalledOnce();
    expect(edit).toHaveBeenCalledWith({
      type: 'set-status',
      target: { type: 'task', ref },
      symbol: ' ',
    });
  });

  it('treats an existing uppercase X as the normalized done status without restamping', async () => {
    const uppercaseDone = { ...snapshot(), status: 'done' as const, statusSymbol: 'X' };
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: uppercaseDone },
      changed: false,
    });
    const exactQueries: TestTaskQueries = {
      ...queries(),
      resolve: () => exactResolution(uppercaseDone),
    };
    clock.today.mockClear();

    await service({ edit }, exactQueries).execute({
      type: 'set-status',
      target: { type: 'task', ref },
      symbol: 'X',
    });

    expect(clock.today).toHaveBeenCalledOnce();
    expect(edit).toHaveBeenCalledWith({
      type: 'set-status',
      target: { type: 'task', ref },
      symbol: 'X',
      addCompletionDate: true,
    });
  });

  it('changes between configured done symbols without reading Clock or restamping', async () => {
    const done = {
      ...snapshot(),
      status: 'done' as const,
      statusSymbol: 'x',
      planning: { ...snapshot().planning, completion: localDate('2026-07-01') },
    };
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: done },
      changed: true,
    });
    const exactQueries: TestTaskQueries = {
      ...queries(),
      resolve: () => exactResolution(done),
    };
    clock.today.mockClear();

    await service({ edit }, exactQueries).execute({
      type: 'set-status',
      target: { type: 'task', ref },
      symbol: 'd',
    });

    expect(clock.today).toHaveBeenCalledOnce();
    expect(edit).toHaveBeenCalledWith({
      type: 'set-status',
      target: { type: 'task', ref },
      symbol: 'd',
      addCompletionDate: true,
    });
  });

  it('changes between configured cancelled symbols without reading Clock or restamping', async () => {
    const cancelled = {
      ...snapshot(),
      status: 'cancelled' as const,
      statusSymbol: '-',
      planning: { ...snapshot().planning, cancelled: localDate('2026-07-01') },
    };
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: cancelled },
      changed: true,
    });
    const exactQueries: TestTaskQueries = {
      ...queries(),
      resolve: () => exactResolution(cancelled),
    };
    clock.today.mockClear();

    await service({ edit }, exactQueries).execute({
      type: 'set-status',
      target: { type: 'task', ref },
      symbol: 'k',
    });

    expect(clock.today).toHaveBeenCalledOnce();
    expect(edit).toHaveBeenCalledWith({
      type: 'set-status',
      target: { type: 'task', ref },
      symbol: 'k',
    });
  });

  it('accepts an immediately returned fresh ref before the query index catches up', async () => {
    const fresh = { ...snapshot(), ref: { ...ref, revision: 'fresh' } };
    const afterToggle = {
      ...fresh,
      ref: { ...ref, revision: 'after-toggle' },
      status: 'done' as const,
      statusSymbol: 'x',
    };
    const edit = vi
      .fn<TaskRepository['edit']>()
      .mockResolvedValueOnce({
        type: 'committed',
        outcome: { type: 'task', task: fresh },
        changed: true,
      })
      .mockResolvedValueOnce({
        type: 'committed',
        outcome: { type: 'task', task: afterToggle },
        changed: true,
      });
    const laggingQueries: TestTaskQueries = {
      ...queries(),
      resolve: (target) =>
        target.revision === ref.revision ? exactResolution(snapshot()) : uncertainResolution(),
    };
    const application = service({ edit }, laggingQueries);
    const first = await application.execute({
      type: 'patch',
      target: { type: 'task', ref },
      patch: { priority: { type: 'set', value: 'A' } },
    });
    if (first.type !== 'ok' || first.outcome.type !== 'task') throw new Error('missing outcome');
    const mutableOutcome = first.outcome.task as { status: 'done'; statusSymbol: string };
    mutableOutcome.status = 'done';
    mutableOutcome.statusSymbol = 'x';

    await expect(
      application.execute({
        type: 'toggle-completion',
        target: { type: 'task', ref: first.outcome.task.ref },
      }),
    ).resolves.toMatchObject({ type: 'ok', outcome: { task: { ref: afterToggle.ref } } });
    expect(edit).toHaveBeenLastCalledWith({
      type: 'set-status',
      target: { type: 'task', ref: fresh.ref },
      symbol: 'x',
      stamp: localDate('2026-07-14'),
      addCompletionDate: true,
    });
  });

  it('accepts an immediately returned fresh nested ref before the query index catches up', async () => {
    const initialRoot = snapshot();
    const initialNode = { type: 'task' as const, ref: initialRoot.ref };
    const initialChild = {
      ref: {
        parent: initialNode,
        relativeLine: 1,
        originalBlock: '  - [ ] child',
      },
      title: 'child',
      markdownTitle: 'child',
      status: 'open' as const,
      statusSymbol: ' ',
      priority: 'D' as const,
      onCompletion: 'keep' as const,
      onCompletionExplicit: false,
      planning: {},
      tags: [],
      dependsOn: [],
      subtasks: [],
      comments: [],
      timeEntries: [],
    };
    const rootWithChild = { ...initialRoot, subtasks: [initialChild] };
    const freshRef = { ...ref, revision: 'fresh-nested' };
    const freshNode = { type: 'task' as const, ref: freshRef };
    const freshChild = {
      ...initialChild,
      ref: {
        ...initialChild.ref,
        parent: freshNode,
        originalBlock: '  - [ ] child ⏫',
      },
      priority: 'A' as const,
    };
    const freshRoot = { ...rootWithChild, ref: freshRef, subtasks: [freshChild] };
    const doneRef = { ...ref, revision: 'done-nested' };
    const doneRoot = {
      ...freshRoot,
      ref: doneRef,
      subtasks: [
        {
          ...freshChild,
          ref: {
            ...freshChild.ref,
            parent: { type: 'task' as const, ref: doneRef },
            originalBlock: '  - [x] child ⏫ ✅ 2026-07-14',
          },
          status: 'done' as const,
          statusSymbol: 'x',
        },
      ],
    };
    const edit = vi
      .fn<TaskRepository['edit']>()
      .mockResolvedValueOnce({
        type: 'committed',
        outcome: { type: 'task', task: freshRoot },
        changed: true,
      })
      .mockResolvedValueOnce({
        type: 'committed',
        outcome: { type: 'task', task: doneRoot },
        changed: true,
      });
    const laggingQueries: TestTaskQueries = {
      ...queries(),
      resolve: (target) =>
        target.revision === ref.revision
          ? exactResolution(rootWithChild)
          : uncertainResolution(rootWithChild),
    };
    const application = service({ edit }, laggingQueries);
    const first = await application.execute({
      type: 'patch',
      target: { type: 'subtask', ref: initialChild.ref },
      patch: { priority: { type: 'set', value: 'A' } },
    });
    if (first.type !== 'ok' || first.outcome.type !== 'task') throw new Error('missing outcome');
    const returnedChild = expectDefined(first.outcome.task.subtasks[0]);
    const mutableChild = returnedChild as { status: 'done'; statusSymbol: string };
    mutableChild.status = 'done';
    mutableChild.statusSymbol = 'x';

    await expect(
      application.execute({
        type: 'toggle-completion',
        target: { type: 'subtask', ref: returnedChild.ref },
      }),
    ).resolves.toMatchObject({ type: 'ok', outcome: { task: { ref: doneRef } } });
    expect(edit).toHaveBeenLastCalledWith({
      type: 'set-status',
      target: { type: 'subtask', ref: freshChild.ref },
      symbol: 'x',
      stamp: localDate('2026-07-14'),
      addCompletionDate: true,
    });
  });

  it('lets the repository reject an externally stale ref even when its prior outcome is cached', async () => {
    const fresh = { ...snapshot(), ref: { ...ref, revision: 'fresh-before-external-edit' } };
    const external = { ...snapshot(), ref: { ...ref, revision: 'external-edit' } };
    const edit = vi
      .fn<TaskRepository['edit']>()
      .mockResolvedValueOnce({
        type: 'committed',
        outcome: { type: 'task', task: fresh },
        changed: true,
      })
      .mockResolvedValueOnce({ type: 'conflict', current: external });
    const exactQueries: TestTaskQueries = {
      ...queries(),
      resolve: () => exactResolution(snapshot()),
    };
    const application = service({ edit }, exactQueries);
    const first = await application.execute({
      type: 'patch',
      target: { type: 'task', ref },
      patch: { priority: { type: 'set', value: 'A' } },
    });
    if (first.type !== 'ok' || first.outcome.type !== 'task') throw new Error('missing outcome');

    await expect(
      application.execute({
        type: 'toggle-completion',
        target: { type: 'task', ref: first.outcome.task.ref },
      }),
    ).resolves.toEqual({ type: 'conflict', current: external });
    expect(edit).toHaveBeenCalledTimes(2);
  });

  it('bounds recent outcome refs and falls back to query resolution after eviction', async () => {
    let revision = 0;
    const edit = vi.fn<TaskRepository['edit']>().mockImplementation(async () => ({
      type: 'committed' as const,
      outcome: {
        type: 'task' as const,
        task: { ...snapshot(), ref: { ...ref, revision: `outcome-${revision++}` } },
      },
      changed: true,
    }));
    const current = { ...snapshot(), ref: { ...ref, revision: 'current-index-revision' } };
    const laggingQueries: TestTaskQueries = {
      ...queries(),
      resolve: (target) =>
        target.revision.startsWith('input-')
          ? exactResolution({ ...snapshot(), ref: target })
          : uncertainResolution(current),
    };
    const application = service({ edit }, laggingQueries);
    let firstReturned: TaskSnapshot | undefined;
    for (let index = 0; index < 65; index++) {
      const result = await application.execute({
        type: 'patch',
        target: { type: 'task', ref: { ...ref, revision: `input-${index}` } },
        patch: { priority: { type: 'set', value: 'A' } },
      });
      if (result.type !== 'ok' || result.outcome.type !== 'task')
        throw new Error('missing outcome');
      firstReturned ??= result.outcome.task;
    }
    if (firstReturned == null) throw new Error('missing first outcome');

    await expect(
      application.execute({
        type: 'toggle-completion',
        target: { type: 'task', ref: firstReturned.ref },
      }),
    ).resolves.toEqual({ type: 'not-found', target: { type: 'task', ref: firstReturned.ref } });
    expect(edit).toHaveBeenCalledTimes(65);
  });

  it('returns not-found after one Clock capture and before any repository write', async () => {
    const current = { ...snapshot(), ref: { ...ref, revision: 'new' } };
    const edit = vi.fn<TaskRepository['edit']>();
    const staleQueries: TestTaskQueries = {
      ...queries(),
      resolve: () => uncertainResolution(current),
    };
    clock.today.mockClear();

    await expect(
      service({ edit }, staleQueries).execute({
        type: 'toggle-completion',
        target: { type: 'task', ref },
      }),
    ).resolves.toEqual({ type: 'not-found', target: { type: 'task', ref } });
    expect(edit).not.toHaveBeenCalled();
    expect(clock.today).toHaveBeenCalledOnce();
  });

  it('rejects a visual-only stale selection before toggling and never writes its fresh candidate', async () => {
    const current = { ...snapshot(), ref: { ...ref, revision: 'visual-current' } };
    const edit = vi.fn<TaskRepository['edit']>();
    const visualQueries: TestTaskQueries = {
      ...queries(),
      resolve: () => ({
        type: 'visual',
        stale: ref,
        current,
        evidence: 'same-line',
      }),
    };

    await expect(
      service({ edit }, visualQueries).execute({
        type: 'toggle-completion',
        target: { type: 'task', ref },
      }),
    ).resolves.toEqual({ type: 'not-found', target: { type: 'task', ref } });
    expect(edit).not.toHaveBeenCalled();
  });

  it('toggles an unknown checkbox through the configured custom done default', async () => {
    const custom = new StatusCatalog([
      { id: 'todo', symbol: 'o', type: 'todo', defaultForType: true },
      { id: 'done', symbol: 'd', type: 'done', defaultForType: true },
    ]);
    const unknown = { ...snapshot(), status: 'open' as const, statusSymbol: '?' };
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: unknown },
      changed: true,
    });
    const exactQueries: TestTaskQueries = {
      ...queries(),
      resolve: () => exactResolution(unknown),
    };
    clock.today.mockClear();
    const application = new TaskApplicationService(
      exactQueries,
      {
        edit,
        hierarchy: vi.fn(),
        editBatch: vi.fn(),
        createDependencySubtask: vi.fn(),
        completeRecurrence: vi.fn(),
        create: vi.fn(),
        move: vi.fn(),
      },
      custom,
      clock,
    );

    await application.execute({
      type: 'toggle-completion',
      target: { type: 'task', ref },
    });

    expect(edit).toHaveBeenCalledWith({
      type: 'set-status',
      target: { type: 'task', ref },
      symbol: 'd',
      stamp: localDate('2026-07-14'),
      addCompletionDate: true,
    });
  });

  it('rebases an ambiguous nested target onto every current candidate root', async () => {
    const childRef = {
      parent: { type: 'task' as const, ref },
      relativeLine: 1,
      originalBlock: '  - [ ] child',
    };
    const candidate = {
      ...snapshot(),
      ref: { ...ref, line: 4, revision: 'candidate' },
      source: { ...snapshot().source, line: 4 },
    };
    const ambiguousQueries: TestTaskQueries = {
      ...queries(),
      resolve: () => ({
        type: 'ambiguous',
        candidates: [{ root: candidate, target: { type: 'task', ref: candidate.ref } }],
      }),
    };
    const edit = vi.fn<TaskRepository['edit']>();

    await expect(
      service({ edit }, ambiguousQueries).execute({
        type: 'set-status',
        target: { type: 'subtask', ref: childRef },
        symbol: '/',
      }),
    ).resolves.toEqual({
      type: 'ambiguous',
      candidates: [
        {
          root: candidate,
          target: {
            type: 'subtask',
            ref: {
              ...childRef,
              parent: { type: 'task', ref: candidate.ref },
            },
          },
        },
      ],
    });
    expect(edit).not.toHaveBeenCalled();
  });
});

describe('TaskApplicationService recurrence completion routing', () => {
  function recurringSnapshot(overrides: Partial<TaskSnapshot> = {}): TaskSnapshot {
    return {
      ...snapshot(),
      recurrence: 'every day',
      onCompletion: 'keep',
      onCompletionExplicit: false,
      ...overrides,
    };
  }

  it('snapshots behavior and Clock once and intercepts only first semantic entry into Done', async () => {
    const current = recurringSnapshot();
    const active = recurringSnapshot({
      ref: { ...ref, revision: 'active' },
      planning: { due: localDate('2026-07-21') },
    });
    const completed = recurringSnapshot({
      ref: { ...ref, line: 1, revision: 'completed' },
      status: 'done',
      statusSymbol: 'x',
      planning: { due: localDate('2026-07-20'), completion: localDate('2026-07-14') },
    });
    const outcome = {
      type: 'recurrence' as const,
      active: { root: active, target: { type: 'task' as const, ref: active.ref } },
      completed: {
        root: completed,
        target: { type: 'task' as const, ref: completed.ref },
      },
    };
    const completeRecurrence = vi.fn<TaskRepository['completeRecurrence']>().mockResolvedValue({
      type: 'committed',
      outcome,
      changed: true,
    });
    const edit = vi.fn<TaskRepository['edit']>();
    const today = vi.fn(() => localDate('2026-07-14'));
    const behavior = vi.fn(() => ({
      taskPrefix: '',
      applyTaskPrefixToSubtasks: false,
      inbox: { mode: 'untagged' as const, tag: '', removeTagOnAssign: true },
      taskLifecycle: { addCreatedDate: false, addCompletionDate: true },
      recurrence: { newOccurrencePlacement: 'after' as const, removeScheduledDate: true },
    }));
    const application = new TaskApplicationService(
      exactQueries(current),
      {
        edit,
        hierarchy: vi.fn(),
        editBatch: vi.fn(),
        createDependencySubtask: vi.fn(),
        completeRecurrence,
        create: vi.fn(),
        move: vi.fn(),
      },
      statuses,
      { today },
      undefined,
      behavior,
    );

    await expect(
      application.execute({
        type: 'set-status',
        target: { type: 'task', ref },
        symbol: 'x',
      }),
    ).resolves.toEqual({ type: 'ok', outcome, changed: true });
    expect(behavior).toHaveBeenCalledOnce();
    expect(today).toHaveBeenCalledOnce();
    expect(edit).not.toHaveBeenCalled();
    expect(completeRecurrence).toHaveBeenCalledWith({
      target: { type: 'task', ref },
      doneSymbol: 'x',
      today: localDate('2026-07-14'),
      todoSymbol: ' ',
      addCreatedDate: false,
      addCompletionDate: true,
      placement: 'after',
      policy: { removeScheduledDate: true },
    });
  });

  it('routes invalid recurrence with Delete through ordinary destructive completion', async () => {
    const current = recurringSnapshot({ recurrence: 'tomorrow', onCompletion: 'delete' });
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'deleted', ref },
      changed: true,
    });
    const completeRecurrence = vi.fn<TaskRepository['completeRecurrence']>();

    await expect(
      service({ edit, completeRecurrence }, exactQueries(current)).execute({
        type: 'set-status',
        target: { type: 'task', ref },
        symbol: 'x',
      }),
    ).resolves.toEqual({ type: 'ok', outcome: { type: 'deleted', ref }, changed: true });

    expect(completeRecurrence).not.toHaveBeenCalled();
    expect(edit).toHaveBeenCalledWith({
      type: 'set-status',
      target: { type: 'task', ref },
      symbol: 'x',
      stamp: localDate('2026-07-14'),
      addCompletionDate: true,
    });
  });

  it('does not iterate a valid recurrence for Done-to-Done status changes', async () => {
    const current = recurringSnapshot({ status: 'done', statusSymbol: 'x' });
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: current },
      changed: false,
    });
    const completeRecurrence = vi.fn<TaskRepository['completeRecurrence']>();
    clock.today.mockClear();

    await service({ edit, completeRecurrence }, exactQueries(current)).execute({
      type: 'set-status',
      target: { type: 'task', ref },
      symbol: 'd',
    });

    expect(completeRecurrence).not.toHaveBeenCalled();
    expect(clock.today).toHaveBeenCalledOnce();
    expect(edit).toHaveBeenCalledWith({
      type: 'set-status',
      target: { type: 'task', ref },
      symbol: 'd',
      addCompletionDate: true,
    });
  });

  it('rejects a recurring completion when no default To-do status exists', async () => {
    const catalog = new StatusCatalog([
      { id: 'done', symbol: 'x', type: 'done', defaultForType: true },
    ]);
    const edit = vi.fn<TaskRepository['edit']>();
    const completeRecurrence = vi.fn<TaskRepository['completeRecurrence']>();
    const today = vi.fn(() => localDate('2026-07-14'));
    const application = new TaskApplicationService(
      exactQueries(recurringSnapshot()),
      {
        edit,
        hierarchy: vi.fn(),
        editBatch: vi.fn(),
        createDependencySubtask: vi.fn(),
        completeRecurrence,
        create: vi.fn(),
        move: vi.fn(),
      },
      catalog,
      { today },
    );

    await expect(
      application.execute({
        type: 'set-status',
        target: { type: 'task', ref },
        symbol: 'x',
      }),
    ).resolves.toEqual({
      type: 'invalid',
      issues: [{ code: 'invalid-status', field: 'status' }],
    });
    expect(edit).not.toHaveBeenCalled();
    expect(completeRecurrence).not.toHaveBeenCalled();
    expect(today).toHaveBeenCalledOnce();
  });

  it('bridges index lag only through the active occurrence and never caches completed history', async () => {
    const current = recurringSnapshot();
    const active = recurringSnapshot({ ref: { ...ref, revision: 'active' } });
    const completed = recurringSnapshot({
      ref: { ...ref, line: 1, revision: 'completed' },
      status: 'done',
      statusSymbol: 'x',
    });
    const recurrenceOutcome = {
      type: 'recurrence' as const,
      active: { root: active, target: { type: 'task' as const, ref: active.ref } },
      completed: {
        root: completed,
        target: { type: 'task' as const, ref: completed.ref },
      },
    };
    const completeRecurrence = vi.fn<TaskRepository['completeRecurrence']>().mockResolvedValue({
      type: 'committed',
      outcome: recurrenceOutcome,
      changed: true,
    });
    const inProgress = { ...active, status: 'in-progress' as const, statusSymbol: '/' };
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: inProgress },
      changed: true,
    });
    const laggingQueries: TestTaskQueries = {
      ...queries(),
      resolve: (target) =>
        target.revision === ref.revision ? exactResolution(current) : uncertainResolution(current),
    };
    const application = new TaskApplicationService(
      laggingQueries,
      {
        edit,
        hierarchy: vi.fn(),
        editBatch: vi.fn(),
        createDependencySubtask: vi.fn(),
        completeRecurrence,
        create: vi.fn(),
        move: vi.fn(),
      },
      statuses,
      clock,
    );

    const first = await application.execute({
      type: 'set-status',
      target: { type: 'task', ref },
      symbol: 'x',
    });
    if (first.type !== 'ok' || first.outcome.type !== 'recurrence') {
      throw new Error('missing recurrence outcome');
    }
    await expect(
      application.execute({
        type: 'set-status',
        target: first.outcome.active.target,
        symbol: '/',
      }),
    ).resolves.toMatchObject({ type: 'ok', outcome: { type: 'task' } });
    expect(edit).toHaveBeenCalledWith({
      type: 'set-status',
      target: first.outcome.active.target,
      symbol: '/',
    });

    await expect(
      application.execute({
        type: 'set-status',
        target: expectDefined(first.outcome.completed).target,
        symbol: 'x',
      }),
    ).resolves.toEqual({
      type: 'not-found',
      target: expectDefined(first.outcome.completed).target,
    });
    expect(edit).toHaveBeenCalledOnce();
    expect(completeRecurrence).toHaveBeenCalledOnce();
  });

  it('authorizes only the active nested occurrence when completed history shares its root ref', async () => {
    const nested = (
      parent: TaskNodeRef,
      relativeLine: number,
      title: string,
      status: 'open' | 'done',
    ): SubtaskSnapshot => ({
      ref: {
        parent,
        relativeLine,
        originalBlock: `  - [${status === 'done' ? 'x' : ' '}] ${title}`,
      },
      title,
      markdownTitle: title,
      status,
      statusSymbol: status === 'done' ? 'x' : ' ',
      priority: 'D',
      planning: {},
      tags: [],
      dependsOn: [],
      recurrence: 'every day',
      onCompletion: 'keep',
      onCompletionExplicit: false,
      subtasks: [],
      comments: [],
      timeEntries: [],
    });
    const consumedRoot = recurringSnapshot();
    Reflect.deleteProperty(consumedRoot, 'recurrence');
    const consumedParent: TaskNodeRef = { type: 'task', ref: consumedRoot.ref };
    const current = {
      ...consumedRoot,
      subtasks: [nested(consumedParent, 1, 'Owner', 'open')],
    };
    const activeRootRef = { ...ref, revision: 'shared-active-root' };
    const activeParent: TaskNodeRef = { type: 'task', ref: activeRootRef };
    const activeChild = nested(activeParent, 1, 'Owner', 'open');
    const completedChild = nested(activeParent, 2, 'Owner', 'done');
    const activeRootWithoutRecurrence = recurringSnapshot({ ref: activeRootRef });
    Reflect.deleteProperty(activeRootWithoutRecurrence, 'recurrence');
    const activeRoot = {
      ...activeRootWithoutRecurrence,
      subtasks: [activeChild, completedChild],
    };
    const outcome = {
      type: 'recurrence' as const,
      active: {
        root: activeRoot,
        target: { type: 'subtask' as const, ref: activeChild.ref },
      },
      completed: {
        root: activeRoot,
        target: { type: 'subtask' as const, ref: completedChild.ref },
      },
    };
    const completeRecurrence = vi.fn<TaskRepository['completeRecurrence']>().mockResolvedValue({
      type: 'committed',
      outcome,
      changed: true,
    });
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: activeRoot },
      changed: true,
    });
    const laggingQueries: TestTaskQueries = {
      ...queries(),
      resolve: (target) =>
        target.revision === ref.revision ? exactResolution(current) : uncertainResolution(current),
    };
    const application = new TaskApplicationService(
      laggingQueries,
      {
        edit,
        hierarchy: vi.fn(),
        editBatch: vi.fn(),
        createDependencySubtask: vi.fn(),
        completeRecurrence,
        create: vi.fn(),
        move: vi.fn(),
      },
      statuses,
      clock,
    );

    await application.execute({
      type: 'set-status',
      target: { type: 'subtask', ref: expectDefined(current.subtasks[0]).ref },
      symbol: 'x',
    });

    await expect(
      application.execute({
        type: 'set-status',
        target: outcome.completed.target,
        symbol: '/',
      }),
    ).resolves.toEqual({ type: 'not-found', target: outcome.completed.target });
    expect(edit).not.toHaveBeenCalled();

    await expect(
      application.execute({
        type: 'set-status',
        target: outcome.active.target,
        symbol: '/',
      }),
    ).resolves.toMatchObject({ type: 'ok', outcome: { type: 'task' } });
    expect(edit).toHaveBeenCalledOnce();
  });

  it('evicts a primed consumed-ref alias before caching the active recurrence during index lag', async () => {
    const current = recurringSnapshot();
    const active = recurringSnapshot({ ref: { ...ref, revision: 'active' } });
    const outcome = {
      type: 'recurrence' as const,
      active: { root: active, target: { type: 'task' as const, ref: active.ref } },
    };
    const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: current },
      changed: false,
    });
    const completeRecurrence = vi.fn<TaskRepository['completeRecurrence']>().mockResolvedValue({
      type: 'committed',
      outcome,
      changed: true,
    });
    let initialResolution = true;
    const laggingQueries: TestTaskQueries = {
      ...queries(),
      resolve: (target) => {
        if (target.revision !== ref.revision) return exactResolution(active);
        if (initialResolution) {
          initialResolution = false;
          return exactResolution(current);
        }
        return uncertainResolution(current);
      },
    };
    const application = new TaskApplicationService(
      laggingQueries,
      {
        edit,
        hierarchy: vi.fn(),
        editBatch: vi.fn(),
        createDependencySubtask: vi.fn(),
        completeRecurrence,
        create: vi.fn(),
        move: vi.fn(),
      },
      statuses,
      clock,
    );

    await application.execute({
      type: 'patch',
      target: { type: 'task', ref },
      patch: { priority: { type: 'set', value: 'A' } },
    });
    await application.execute({
      type: 'set-status',
      target: { type: 'task', ref },
      symbol: 'x',
    });

    await expect(
      application.execute({
        type: 'set-status',
        target: { type: 'task', ref },
        symbol: 'x',
      }),
    ).resolves.toEqual({ type: 'not-found', target: { type: 'task', ref } });
    expect(completeRecurrence).toHaveBeenCalledOnce();
  });
});

it('reports a conflict without replaying a time edit over a concurrently changed companion duration', async () => {
  const previous = {
    ...snapshot(),
    planning: { time: localTime('20:30'), duration: durationMinutes(5940) },
  };
  const current = {
    ...previous,
    ref: { ...previous.ref, revision: 'external' },
    planning: { time: localTime('20:30'), duration: durationMinutes(60) },
  };
  const edit = vi
    .fn<TaskRepository['edit']>()
    .mockResolvedValueOnce({ type: 'rebased', previous, current, evidence: 'authority-transition' })
    .mockResolvedValueOnce({
      type: 'committed',
      outcome: { type: 'task', task: current },
      changed: true,
    });
  const application = new TaskApplicationService(
    exactQueries(previous),
    {
      supportsRevisionPreconditions: true,
      edit,
      hierarchy: vi.fn(),
      editBatch: vi.fn(),
      createDependencySubtask: vi.fn(),
      completeRecurrence: vi.fn(),
      create: vi.fn(),
      move: vi.fn(),
    },
    statuses,
    clock,
  );
  await expect(
    application.execute({
      type: 'patch',
      target: { type: 'task', ref: previous.ref },
      patch: { time: { type: 'set', value: localTime('21:00') } },
    }),
  ).resolves.toEqual({ type: 'conflict', current });
  expect(edit).toHaveBeenCalledOnce();
});

describe('subtask prefix root membership policy', () => {
  it.each(
    (
      [
        [false, ['#work'], 'both', '#task/inbox', ''],
        [true, ['#work'], 'both', '#task/inbox', '#task/one-off'],
        [true, [], 'both', '#task/inbox', ''],
        [true, ['#TASK/INBOX'], 'both', '#task/inbox', ''],
        [true, [], 'tag', '#task/inbox', '#task/one-off'],
        [true, ['#TASK/INBOX'], 'untagged', '#task/inbox', '#task/one-off'],
        [true, ['#task/inbox/child'], 'tag', '#task/inbox', '#task/one-off'],
        [true, ['#task/inbox'], 'tag', 'task/inbox', ''],
        [true, ['#task/inbox'], 'tag', '#task/inbox #other', '#task/one-off'],
        [true, ['#task/inbox'], 'tag', '#bad//tag', '#task/one-off'],
      ] as const
    ).map(([enabled, rootTags, mode, tag, expected]) => ({
      enabled,
      rootTags,
      mode,
      tag,
      expected,
    })),
  )(
    'uses enabled=$enabled root=$rootTags mode=$mode tag=$tag',
    ({ enabled, rootTags, mode, tag, expected }) => {
      expect(taskPrefixForSubtask).toBeTypeOf('function');
      expect(
        taskPrefixForSubtask('#task/one-off', enabled, rootTags, {
          mode,
          tag,
          removeTagOnAssign: false,
        }),
      ).toBe(expected);
    },
  );
});

it('keeps the cleanup warning on successful explicit deletion', async () => {
  const outcome = {
    type: 'deleted' as const,
    ref,
    noteCleanupWarning: { cause: 'read-failed' as const, path: ref.filePath },
  };
  const application = service({
    edit: vi.fn().mockResolvedValue({ type: 'committed', changed: true, outcome }),
  });
  expect(await application.execute({ type: 'delete', ref })).toEqual({
    type: 'ok',
    changed: true,
    outcome,
  });
});

it('keeps defensive strict repository rejection in the legacy invalid-target shape', async () => {
  const application = service({
    edit: async () => ({ type: 'strict-rejected', reason: 'unsupported-precondition' }),
  });
  expect(
    await application.execute({ type: 'set-status', target: { type: 'task', ref }, symbol: '/' }),
  ).toEqual({ type: 'invalid', issues: [{ code: 'invalid-target', field: 'target' }] });
});

it('carries the note guard into the repository and refuses a relocated task even if its text is identical', async () => {
  const previous = snapshot();
  const current = { ...previous, ref: { ...previous.ref, line: previous.ref.line + 2 } };
  const noteEdit = { current: () => true };
  const edit = vi.fn<TaskRepository['edit']>().mockResolvedValue({
    type: 'rebased',
    previous,
    current,
    evidence: 'byte-identical-relocation',
  });
  const source = exactQueries(previous);
  const list = vi.spyOn(source, 'listNodes');
  const application = new TaskApplicationService(
    source,
    {
      supportsRevisionPreconditions: true,
      edit,
      hierarchy: vi.fn(),
      editBatch: vi.fn(),
      createDependencySubtask: vi.fn(),
      completeRecurrence: vi.fn(),
      create: vi.fn(),
      move: vi.fn(),
    },
    statuses,
    clock,
  );
  const target = { type: 'task' as const, ref: previous.ref };
  await expect(
    application.execute({ type: 'toggle-completion', target }, { noteEdit }),
  ).resolves.toEqual({ type: 'conflict', current });
  expect(list).toHaveBeenCalledExactlyOnceWith({ filePath: previous.ref.filePath });
  expect(edit).toHaveBeenCalledOnce();
  expect(edit.mock.calls[0]?.[0]).toMatchObject({ noteEdit, baseTarget: target });
});
