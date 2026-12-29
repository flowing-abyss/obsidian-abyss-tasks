import { Scope, type App } from 'obsidian';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppState } from '../src/app/AppState';
import type { RightPanel } from '../src/panels/RightPanel';
import type {
  SubtaskSnapshot,
  TaskIndexEvent,
  TaskNodeRef,
  TaskQueryApi,
  TaskResolution,
  TaskSnapshot,
} from '../src/tasks';
import type { TaskRef } from '../src/tasks/domain/types';
import {
  createRightPanelDraftRebaseContext,
  rebaseRightPanelDraft,
  unfocusedDraft,
  type RecurrenceEditorDraft,
  type RightPanelDraftState,
} from '../src/ui/taskDraftContinuity';
import {
  isCurrentTaskSelectionSnapshot,
  rebuildTaskSelection,
  taskNodeLine,
} from '../src/ui/taskSelection';
import { expectDefined, taskQueryApi, testStatusRegistry } from './helpers';

const captured = vi.hoisted(() => ({
  state: null as AppState | null,
  acknowledgeOwnWrite: undefined as ((ref?: TaskRef) => void) | undefined,
  captureDraftState: vi.fn<RightPanel['captureDraftState']>(),
  hasUnsavedSessionNote: vi.fn<RightPanel['hasUnsavedSessionNote']>(() => false),
  restoreDraftState: vi.fn(),
  detachDraftState: vi.fn(),
}));

vi.mock('../src/panels/RightPanel', () => ({
  RightPanel: class RightPanelMock {
    constructor({
      state,
      onSuccessfulMutation: acknowledgeOwnWrite,
    }: ConstructorParameters<typeof RightPanel>[0]) {
      captured.state = state;
      captured.acknowledgeOwnWrite = acknowledgeOwnWrite;
    }

    mount(el: HTMLElement): void {
      el.createDiv({ cls: 'abyss-right-header-actions' });
    }

    destroy(): void {}

    hasUnsavedSessionNote = captured.hasUnsavedSessionNote;
    captureDraftHandoff(): ReturnType<RightPanel['captureDraftHandoff']> {
      return { live: this.captureDraftState(), detached: [] };
    }

    captureDraftState = captured.captureDraftState;
    restoreDraftState = captured.restoreDraftState;
    detachDraftState = captured.detachDraftState;
  },
}));

import { TaskModal } from '../src/ui/TaskModal';

function snapshot(revision: string, title = revision): TaskSnapshot {
  return {
    ref: { filePath: 'tasks.md', line: 4, revision },
    title,
    markdownTitle: title,
    status: 'open',
    statusSymbol: ' ',
    priority: 'F',
    onCompletion: 'keep' as const,
    onCompletionExplicit: false,
    planning: {},
    tags: [],
    dependsOn: [],
    subtasks: [],
    comments: [],
    timeEntries: [],
    source: {
      filePath: 'tasks.md',
      line: 4,
      originalMarkdown: `- [ ] ${title}`,
      originalBlock: `- [ ] ${title}`,
    },
    presentation: { linkCount: 0 },
  };
}

function queryHarness(initial: TaskResolution) {
  let result = initial;
  let listener: ((event: TaskIndexEvent) => void) | undefined;
  const unsubscribe = vi.fn();
  const queries: TaskQueryApi = taskQueryApi({
    resolve: vi.fn(() => result),
    subscribe: (next) => {
      listener = next;
      return unsubscribe;
    },
  });
  return {
    queries,
    set: (next: TaskResolution) => {
      result = next;
    },
    changed: () => listener?.({ type: 'changed', files: ['tasks.md'] }),
    unsubscribe,
  };
}

describe('revision-aware TaskModal refresh', () => {
  beforeEach(() => {
    captured.state = null;
    captured.acknowledgeOwnWrite = undefined;
    captured.captureDraftState.mockReset();
    captured.restoreDraftState.mockReset();
    captured.detachDraftState.mockReset();
    activeDocument.body.empty();
  });

  it('retains the ref and replaces the selection only on exact resolution', () => {
    const observed = snapshot('old');
    const fresh = { ...observed, presentation: { linkCount: 0, noteColor: '#fff' } };
    const h = queryHarness({ type: 'exact', task: fresh, basis: { observed } });
    const modal = new TaskModal({
      app: {
        scope: new Scope(),
        keymap: { pushScope: vi.fn(), popScope: vi.fn() },
      } as unknown as App,
      statusRegistry: testStatusRegistry(),
      queries: h.queries,
    });
    modal.open(observed);
    h.changed();
    expect(captured.state?.get('taskStack')[0]).toMatchObject({
      title: 'old',
      ref: fresh.ref,
      presentation: { noteColor: '#fff' },
    });
    modal.close();
    expect(h.unsubscribe).toHaveBeenCalledOnce();
  });

  it('silently follows a proven external edit without rendering stale actions', () => {
    const observed = snapshot('old', 'Observed');
    const current = snapshot('new', 'Current');
    const h = queryHarness({
      type: 'rebased',
      previous: observed,
      current,
      evidence: 'authority-transition',
      basis: { observed },
    });
    const modal = new TaskModal({
      app: {
        scope: new Scope(),
        keymap: { pushScope: vi.fn(), popScope: vi.fn() },
      } as unknown as App,
      statusRegistry: testStatusRegistry(),
      queries: h.queries,
    });
    modal.open(observed);
    h.changed();
    expect(captured.state?.get('taskStack')[0]).toMatchObject({
      title: 'Current',
      ref: current.ref,
    });
    expect(activeDocument.body.querySelector('.abyss-task-selection-message')).toBeNull();
    modal.close();
  });

  it('shows a visual candidate with its fresh ref and detaches stale drafts without a message', () => {
    const observed = snapshot('old', 'Observed');
    const current = snapshot('new', 'Current visual');
    const bundle = {
      entries: [
        {
          kind: 'new-comment',
          parent: { type: 'task', ref: observed.ref },
          value: 'Draft',
          dirty: true,
          hadFocus: true,
          selectionStart: 0,
          selectionEnd: 5,
        },
      ],
    } as const;
    captured.captureDraftState.mockReturnValue(bundle);
    const h = queryHarness({
      type: 'visual',
      stale: observed.ref,
      current,
      evidence: 'same-line',
    });
    const modal = new TaskModal({
      app: {
        scope: new Scope(),
        keymap: { pushScope: vi.fn(), popScope: vi.fn() },
      } as unknown as App,
      statusRegistry: testStatusRegistry(),
      queries: h.queries,
    });
    modal.open(observed);
    h.changed();

    expect(captured.state?.get('taskStack')[0]).toMatchObject({
      title: 'Current visual',
      ref: current.ref,
    });
    expect(captured.detachDraftState).toHaveBeenCalledWith(bundle);
    expect(captured.restoreDraftState).not.toHaveBeenCalled();
    expect(activeDocument.body.querySelector('.abyss-task-selection-message')).toBeNull();
    modal.close();
  });

  it('rejects a late write acknowledgement after selection switched away from its root', () => {
    const first = snapshot('first', 'First');
    const second = snapshot('second', 'Second');
    const external = snapshot('external', 'External');
    const h = queryHarness({ type: 'uncertain', ref: external.ref });
    const modal = new TaskModal({
      app: {
        scope: new Scope(),
        keymap: { pushScope: vi.fn(), popScope: vi.fn() },
      } as unknown as App,
      statusRegistry: testStatusRegistry(),
      queries: h.queries,
    });
    modal.open(first);
    captured.state?.set('taskStack', [second]);
    captured.acknowledgeOwnWrite?.(first.ref);
    captured.state?.set('taskStack', [first]);
    h.changed();
    expect(captured.state?.get('taskStack')).toEqual([]);
    expect(activeDocument.body.querySelector('.abyss-task-selection-message')).toBeNull();
    modal.close();
  });

  it('silently clears an uncertain selection without exposing actions', () => {
    const observed = snapshot('old', 'Observed');
    const h = queryHarness({ type: 'uncertain', ref: observed.ref });
    const modal = new TaskModal({
      app: {
        scope: new Scope(),
        keymap: { pushScope: vi.fn(), popScope: vi.fn() },
      } as unknown as App,
      statusRegistry: testStatusRegistry(),
      queries: h.queries,
    });
    modal.open(observed);
    h.changed();
    expect(captured.state?.get('taskStack')).toEqual([]);
    expect(activeDocument.body.querySelector('.abyss-task-selection-message')).toBeNull();
    modal.close();
  });

  it.each([false, true])(
    'keeps a missing selection open only for an unsaved session note (dirty=%s)',
    (dirty) => {
      captured.hasUnsavedSessionNote.mockReturnValue(dirty);
      const observed = snapshot('old');
      const h = queryHarness({ type: 'not-found', ref: observed.ref });
      const modal = new TaskModal({
        app: {
          scope: new Scope(),
          keymap: { pushScope: vi.fn(), popScope: vi.fn() },
        } as unknown as App,
        statusRegistry: testStatusRegistry(),
        queries: h.queries,
      });
      modal.open(observed);
      h.changed();
      const backdrop = activeDocument.body.querySelector('.abyss-modal-backdrop');
      if (dirty) expect(backdrop).not.toBeNull();
      else expect(backdrop).toBeNull();
      modal.close();
    },
  );

  it('silently clears an ambiguous resolution instead of rendering a chooser', () => {
    const observed = snapshot('old', 'Observed');
    const first = snapshot('a', 'First');
    const second = snapshot('b', 'Second');
    const h = queryHarness({
      type: 'ambiguous',
      candidates: [
        { root: first, target: { type: 'task', ref: first.ref } },
        { root: second, target: { type: 'task', ref: second.ref } },
      ],
    });
    const modal = new TaskModal({
      app: {
        scope: new Scope(),
        keymap: { pushScope: vi.fn(), popScope: vi.fn() },
      } as unknown as App,
      statusRegistry: testStatusRegistry(),
      queries: h.queries,
    });
    modal.open(observed);
    h.changed();
    expect(captured.state?.get('taskStack')).toEqual([]);
    expect(activeDocument.body.querySelector('.abyss-task-selection-message')).toBeNull();
    modal.close();
  });
});

describe('revision-aware nested selection rebuild', () => {
  function withChild(root: TaskSnapshot, originalBlock: string): TaskSnapshot {
    return {
      ...root,
      subtasks: [
        {
          ref: {
            parent: { type: 'task', ref: root.ref },
            relativeLine: 1,
            originalBlock,
          },
          title: originalBlock.replace(/^\s*- \[ \] /u, ''),
          markdownTitle: originalBlock.replace(/^\s*- \[ \] /u, ''),
          status: 'open',
          statusSymbol: ' ',
          priority: 'F',
          onCompletion: 'keep' as const,
          onCompletionExplicit: false,
          planning: {},
          tags: [],
          dependsOn: [],
          subtasks: [],
          comments: [],
          timeEntries: [],
        },
      ],
    };
  }

  it('keeps canonical root and nested tags in detached snapshots', () => {
    const root = withChild(
      { ...snapshot('same', 'Root'), tags: ['#root'] },
      '  - [ ] Child `#inline` #child',
    );
    const child = expectDefined(root.subtasks[0]);
    const tagged = { ...root, subtasks: [{ ...child, tags: ['#child'] }] };

    expect(tagged).toMatchObject({
      tags: ['#root'],
      subtasks: [{ tags: ['#child'] }],
    });
  });

  it('keeps an exact duplicate child before trying unique source fallback', () => {
    const root = withChild(snapshot('live', 'Root'), '  - [ ] Child');
    const child = expectDefined(root.subtasks[0]);
    const selected = { ...child, ref: { ...child.ref, relativeLine: 2 } };
    const current = { ...root, subtasks: [child, selected] };

    expect(rebuildTaskSelection(current, [current, selected])).toEqual([current, selected]);
  });

  it('keeps a selected child by retained relative ref when an exact root moves', () => {
    const staleRoot = withChild(snapshot('same', 'Root'), '  - [ ] Child');
    const movedRoot = withChild(
      {
        ...staleRoot,
        ref: { ...staleRoot.ref, line: 9 },
        source: { ...staleRoot.source, line: 9 },
        subtasks: [],
      },
      '  - [ ] Child',
    );
    const rebuilt = rebuildTaskSelection(movedRoot, [
      staleRoot,
      expectDefined(staleRoot.subtasks[0]),
    ]);
    expect(rebuilt).toHaveLength(2);
    expect(rebuilt[1]).toMatchObject({ title: 'Child' });
    expect(taskNodeLine(movedRoot, expectDefined(rebuilt[1]))).toBe(10);
  });

  it('does not adopt a different child at the same relative line after reload', () => {
    const staleRoot = withChild(snapshot('old', 'Root'), '  - [ ] Original');
    const changedRoot = withChild(snapshot('new', 'Root changed'), '  - [ ] Replacement');
    const rebuilt = rebuildTaskSelection(changedRoot, [
      staleRoot,
      expectDefined(staleRoot.subtasks[0]),
    ]);
    expect(rebuilt).toHaveLength(1);
  });

  it('recognizes only an unchanged complete root and exact selected ancestor path', () => {
    const root = withChild(snapshot('same', 'Root'), '  - [ ] Child');
    const child = expectDefined(root.subtasks[0]);
    const nested = withChild(root, '  - [ ] Child');
    const grandchild = {
      ...child,
      ref: {
        parent: { type: 'subtask' as const, ref: child.ref },
        relativeLine: 1,
        originalBlock: '    - [ ] Grandchild',
      },
    };
    const branch = { ...expectDefined(nested.subtasks[0]), subtasks: [grandchild] };
    const tree = { ...nested, subtasks: [branch] };
    expect(isCurrentTaskSelectionSnapshot(root, [root, child])).toBe(true);
    expect(
      isCurrentTaskSelectionSnapshot(structuredClone(root), [root, structuredClone(child)]),
    ).toBe(true);
    expect(isCurrentTaskSelectionSnapshot(tree, [tree, branch, grandchild])).toBe(true);
    expect(isCurrentTaskSelectionSnapshot(root, [])).toBe(false);
    expect(isCurrentTaskSelectionSnapshot(root, [child])).toBe(false);
    expect(isCurrentTaskSelectionSnapshot(root, [root, child, child])).toBe(false);
    expect(isCurrentTaskSelectionSnapshot(tree, [tree, grandchild])).toBe(false);
    expect(isCurrentTaskSelectionSnapshot(root, [root, { ...child, status: 'done' }])).toBe(false);
    expect(
      isCurrentTaskSelectionSnapshot(tree, [
        tree,
        { ...branch, description: 'Changed' },
        grandchild,
      ]),
    ).toBe(false);
  });

  it.each([
    { status: 'in-progress' as const },
    { statusSymbol: '?' },
    { presentation: { linkCount: 0, noteColor: '#fff' } },
    { tags: ['changed'] },
    { ref: { filePath: 'tasks.md', line: 4, revision: 'successor' } },
    { source: { ...snapshot('same', 'Root').source, originalBlock: '- [ ] Changed' } },
  ])('refreshes an exact ref when the full snapshot changes: %j', (change) => {
    const root = snapshot('same', 'Root');
    expect(isCurrentTaskSelectionSnapshot({ ...root, ...change }, [root])).toBe(false);
  });

  it('does not hide a descendant status-semantic change behind an unchanged root ref', () => {
    const root = withChild(snapshot('same', 'Root'), '  - [ ] Child');
    const child = expectDefined(root.subtasks[0]);
    const changed = { ...root, subtasks: [{ ...child, status: 'cancelled' as const }] };
    expect(isCurrentTaskSelectionSnapshot(changed, [root])).toBe(false);
  });

  it.each(['title', 'priority', 'status', 'description', 'child-structure', 'ambiguous-position'])(
    'does not retain a %s change as a dependency-only authority transition',
    (change) => {
      const staleRoot = withChild(snapshot('old', 'Root'), '  - [ ] Child');
      const stale = expectDefined(staleRoot.subtasks[0]);
      const candidate = {
        ...stale,
        dependsOn: ['new-id'],
        ref: { ...stale.ref, originalBlock: '  - [ ] Child ⛔ new-id' },
        ...(change === 'title' ? { title: 'Other', markdownTitle: 'Other' } : {}),
        ...(change === 'priority' ? { priority: 'A' as const } : {}),
        ...(change === 'status' ? { status: 'done' as const, statusSymbol: 'x' } : {}),
        ...(change === 'description' ? { description: 'Changed description' } : {}),
        ...(change === 'child-structure' ? { subtasks: [stale] } : {}),
      };
      const root = {
        ...staleRoot,
        subtasks: change === 'ambiguous-position' ? [candidate, candidate] : [candidate],
      };
      expect(
        rebuildTaskSelection(root, [staleRoot, stale], { preserveDependencyChanges: true }),
      ).toEqual([root]);
    },
  );

  it('keeps dependency metadata fallback disabled for ordinary reloads', () => {
    const staleRoot = withChild(snapshot('old', 'Root'), '  - [ ] Child');
    const stale = expectDefined(staleRoot.subtasks[0]);
    const changed = {
      ...stale,
      dependsOn: ['id'],
      ref: { ...stale.ref, originalBlock: '  - [ ] Child ⛔ id' },
    };
    const root = { ...staleRoot, subtasks: [changed] };
    expect(rebuildTaskSelection(root, [staleRoot, stale])).toEqual([root]);
  });

  it('follows a uniquely matching child block after a sibling changes its relative line', () => {
    const staleRoot = withChild(snapshot('same', 'Root'), '  - [ ] Child');
    const originalRoot = withChild(snapshot('same', 'Root'), '  - [ ] Child');
    const child = expectDefined(originalRoot.subtasks[0]);
    const movedChildRoot = {
      ...originalRoot,
      subtasks: [{ ...child, ref: { ...child.ref, relativeLine: 2 } }],
    };
    const rebuilt = rebuildTaskSelection(movedChildRoot, [
      staleRoot,
      expectDefined(staleRoot.subtasks[0]),
    ]);
    expect(rebuilt).toHaveLength(2);
    expect(rebuilt[1]).toMatchObject({ title: 'Child' });
    expect(taskNodeLine(movedChildRoot, expectDefined(rebuilt[1]))).toBe(6);
  });

  it('does not guess between duplicate child blocks after relative-line drift', () => {
    const staleRoot = withChild(snapshot('same', 'Root'), '  - [ ] Child');
    const originalRoot = withChild(snapshot('same', 'Root'), '  - [ ] Child');
    const child = expectDefined(originalRoot.subtasks[0]);
    const candidateRoot = {
      ...originalRoot,
      subtasks: [
        { ...child, ref: { ...child.ref, relativeLine: 2 } },
        { ...child, ref: { ...child.ref, relativeLine: 3 } },
      ],
    };
    expect(
      rebuildTaskSelection(candidateRoot, [staleRoot, expectDefined(staleRoot.subtasks[0])]),
    ).toHaveLength(1);
  });

  /** Writing an entry under the selected child rewrites its block, so text can no longer match. */
  function withEntry(root: TaskSnapshot, atom: string): TaskSnapshot {
    const child = expectDefined(root.subtasks[0]);
    return {
      ...root,
      subtasks: [
        {
          ...child,
          ref: { ...child.ref, originalBlock: `${child.ref.originalBlock}\n    - ${atom}` },
          timeEntries: [
            {
              relativeLine: 1,
              originalMarkdown: `    - ${atom}`,
              state: 'running' as const,
              startMs: 0,
            },
          ],
        },
      ],
    };
  }

  it('keeps a selected child whose block only gained a tracked entry', () => {
    const staleRoot = withChild(snapshot('same', 'Root'), '  - [ ] Child');
    const stale = expectDefined(staleRoot.subtasks[0]);
    const tracked = withEntry(staleRoot, '2026-09-18T14:05:32+03:00 \u2192');

    const rebuilt = rebuildTaskSelection(tracked, [staleRoot, stale]);

    expect(rebuilt).toHaveLength(2);
    expect(rebuilt[1]).toBe(tracked.subtasks[0]);
  });

  it('keeps a selected child whose block only lost a tracked entry', () => {
    const staleRoot = withChild(snapshot('same', 'Root'), '  - [ ] Child');
    const tracked = withEntry(staleRoot, '2026-09-18T14:05:32+03:00 \u2192');
    const stale = expectDefined(tracked.subtasks[0]);

    const rebuilt = rebuildTaskSelection(staleRoot, [tracked, stale]);

    expect(rebuilt).toHaveLength(2);
    expect(rebuilt[1]).toBe(staleRoot.subtasks[0]);
  });

  it('does not keep a selected child when the entry write came with another change', () => {
    const staleRoot = withChild(snapshot('same', 'Root'), '  - [ ] Child');
    const stale = expectDefined(staleRoot.subtasks[0]);
    const tracked = withEntry(staleRoot, '2026-09-18T14:05:32+03:00 \u2192');
    const renamed = {
      ...tracked,
      subtasks: [{ ...expectDefined(tracked.subtasks[0]), title: 'Renamed' }],
    };

    expect(rebuildTaskSelection(renamed, [staleRoot, stale])).toEqual([renamed]);
  });

  it('does not let a tracked entry pair two duplicate children by position', () => {
    const staleRoot = withChild(snapshot('same', 'Root'), '  - [ ] Child');
    const child = expectDefined(staleRoot.subtasks[0]);
    const twins = { ...staleRoot, subtasks: [child, child] };
    const started = expectDefined(withEntry(twins, '2026-09-18T14:05:32+03:00 \u2192').subtasks[0]);
    const tracked = { ...twins, subtasks: [started, started] };

    expect(rebuildTaskSelection(tracked, [twins, child])).toHaveLength(1);
  });

  it('does not let a duplicate child at the stale line capture the selection', () => {
    const staleRoot = withChild(snapshot('same', 'Root'), '  - [ ] Child');
    const child = expectDefined(staleRoot.subtasks[0]);
    const freshRoot = withChild(snapshot('fresh', 'Root'), '  - [ ] Child');
    const freshChild = expectDefined(freshRoot.subtasks[0]);
    const candidateRoot = {
      ...freshRoot,
      subtasks: [freshChild, { ...freshChild, ref: { ...freshChild.ref, relativeLine: 3 } }],
    };

    expect(rebuildTaskSelection(candidateRoot, [staleRoot, child])).toHaveLength(1);
  });

  it('indexes 1000 direct siblings once while rebasing a draft bundle', () => {
    const root = snapshot('fresh', 'Root');
    let sourceReads = 0;
    const subtasks = Array.from({ length: 1000 }, (_, index) => {
      const originalBlock = `  - [ ] sibling ${index}`;
      return {
        ref: {
          parent: { type: 'task' as const, ref: root.ref },
          relativeLine: index + 1,
          get originalBlock() {
            sourceReads += 1;
            return originalBlock;
          },
        },
        title: `sibling ${index}`,
        markdownTitle: `sibling ${index}`,
        status: 'open' as const,
        statusSymbol: ' ',
        priority: 'F' as const,
        onCompletion: 'keep' as const,
        onCompletionExplicit: false,
        planning: {},
        tags: [],
        dependsOn: [],
        subtasks: [],
        comments: [],
        timeEntries: [],
      };
    });
    const current = { ...root, subtasks };
    const context = createRightPanelDraftRebaseContext();
    const drafts: RightPanelDraftState[] = subtasks.map((subtask) => ({
      kind: 'new-comment',
      parent: { type: 'subtask', ref: subtask.ref },
      value: `draft ${subtask.title}`,
      selectionStart: 0,
      selectionEnd: 0,
      hadFocus: false,
      dirty: true,
    }));

    for (const draft of drafts)
      expect(rebaseRightPanelDraft(draft, current, context)).toBeDefined();

    expect(sourceReads).toBeLessThan(5000);
  });

  it('memoizes one deep stale child path across a large draft bundle', () => {
    const depth = 40;
    const current = snapshot('fresh', 'Root');
    let currentNode = current as unknown as { subtasks: SubtaskSnapshot[] };
    let currentParent: TaskNodeRef = { type: 'task', ref: current.ref };
    for (let index = 0; index < depth; index += 1) {
      const originalBlock = `${'  '.repeat(index + 1)}- [ ] child ${index}`;
      const child: SubtaskSnapshot = {
        ref: { parent: currentParent, relativeLine: index + 1, originalBlock },
        title: `child ${index}`,
        markdownTitle: `child ${index}`,
        status: 'open',
        statusSymbol: ' ',
        priority: 'F',
        onCompletion: 'keep',
        onCompletionExplicit: false,
        planning: {},
        tags: [],
        dependsOn: [],
        subtasks: [],
        comments: [],
        timeEntries: [],
      };
      currentNode.subtasks = [child];
      currentNode = child as unknown as { subtasks: SubtaskSnapshot[] };
      currentParent = { type: 'subtask', ref: child.ref };
    }

    let pathReads = 0;
    let staleParent: TaskNodeRef = { type: 'task', ref: snapshot('stale', 'Root').ref };
    for (let index = 0; index < depth; index += 1) {
      const parent: TaskNodeRef = staleParent;
      const originalBlock = `${'  '.repeat(index + 1)}- [ ] child ${index}`;
      staleParent = {
        type: 'subtask',
        ref: {
          get parent(): TaskNodeRef {
            pathReads += 1;
            return parent;
          },
          relativeLine: index + 1,
          originalBlock,
        },
      };
    }
    const draft: RightPanelDraftState = {
      kind: 'new-comment',
      parent: staleParent,
      value: 'shared deep draft',
      selectionStart: 0,
      selectionEnd: 0,
      hadFocus: false,
      dirty: true,
    };
    const context = createRightPanelDraftRebaseContext();

    for (let index = 0; index < 1000; index += 1) {
      expect(rebaseRightPanelDraft(draft, current, context)).toBeDefined();
    }

    expect(pathReads).toBeLessThan(depth * 2);
  });
});

describe('draft focus transforms', () => {
  it('drops the focus of a recovered draft and keeps the rest of it', () => {
    const target: TaskNodeRef = { type: 'task', ref: snapshot('fresh').ref };
    const editor: RecurrenceEditorDraft = {
      mode: 'structured',
      preset: 'weekly',
      intervalText: '2',
      unit: 'weeks',
      weekdays: ['Monday', 'Thursday'],
      monthly: { type: 'day', day: 12 },
      yearly: { type: 'date', month: 9, day: 24 },
      whenDone: true,
      onCompletion: 'delete',
      customDraft: 'every 2 weeks',
      focusedControl: 'interval',
      selectionStart: 0,
      selectionEnd: 1,
      dirty: true,
    };
    const title: RightPanelDraftState = {
      kind: 'title',
      target: { type: 'title', target },
      value: 'Draft title',
      selectionStart: 2,
      selectionEnd: 5,
      hadFocus: true,
      dirty: true,
    };

    // A transform that keeps a focus field reopens a recovered draft on the control the user left.
    expect(
      unfocusedDraft({ kind: 'recurrence-editor', target, editor, hadFocus: true }),
    ).toStrictEqual({
      kind: 'recurrence-editor',
      target,
      editor: {
        mode: 'structured',
        preset: 'weekly',
        intervalText: '2',
        unit: 'weeks',
        weekdays: ['Monday', 'Thursday'],
        monthly: { type: 'day', day: 12 },
        yearly: { type: 'date', month: 9, day: 24 },
        whenDone: true,
        onCompletion: 'delete',
        customDraft: 'every 2 weeks',
        dirty: true,
      },
      hadFocus: false,
    });
    expect(unfocusedDraft(title)).toStrictEqual({ ...title, hadFocus: false });
  });
});
