import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';
import { NoteActions } from '../src/ui/noteTasks/actions';
import { editorChange, noteNodeAt } from '../src/ui/noteTasks/target';
import {
  appWithFiles,
  expectDefined,
  flushMicrotasks,
  makeStubStore,
  subtask,
  task,
} from './helpers';
import { recognizer, reference } from './support/taskInputHarness';

describe('Markdown task targets', () => {
  it('distinguishes identical children and never redirects a non-task line', () => {
    const first = subtask({ title: 'Copy' });
    const second = subtask({ title: 'Copy', ref: { relativeLine: 3 } });
    const root = task({ subtasks: [first, second] });
    const roots = [root, task({ source: { line: 4 } })];
    expect(noteNodeAt(roots, 3)?.node).toBe(second);
    expect(noteNodeAt(roots, 1)?.node).toBe(first);
    expect(noteNodeAt(roots, 0)?.node).toBe(root);
    expect(noteNodeAt(roots, 2)).toBeUndefined();
    expect(noteNodeAt(roots, 5)).toBeUndefined();
  });
  it('preserves the rest of the buffer on a multi-line recurrence edit', () => {
    const before = 'p\n- [ ] Task\n  - [ ] Child\npost';
    const after = 'p\n- [x] Task ✅ 2027-01-01\n- [ ] Task\n  - [ ] Child\npost';
    const change = editorChange(before, after);
    expect(before.slice(0, change.from) + change.insert + before.slice(change.to)).toBe(after);
    expect(change.from).toBeGreaterThan(1);
    expect(change.to).toBeLessThan(before.indexOf('Child'));
  });
});

it('ignores embedded, generated and ambiguous Reading view locations', async () => {
  const { readingInputs } = await import('../src/ui/noteTasks/reading');
  const el = document.createElement('div');
  const input = (parent: HTMLElement, index: number): void => {
    const item = document.createElement('li');
    item.className = 'task-list-item';
    const box = document.createElement('input');
    box.className = 'task-list-item-checkbox';
    item.dataset['line'] = box.dataset['line'] = String(index);
    item.append(box);
    parent.append(item);
  };
  for (const index of [0, -1, 2, 2]) input(el, index);
  for (const name of ['internal-embed', 'block-language-tasks']) {
    const child = document.createElement('div');
    child.className = name;
    el.append(child);
    input(child, 0);
  }
  expect(readingInputs(el)).toEqual([el.querySelector('input')]);
});

describe('note command ownership', () => {
  function setup() {
    const root = task({ title: 'Copy' });
    const content = root.source.originalMarkdown;
    const app = appWithFiles({ 'f.md': content });
    const file = expectDefined(app.vault.getFileByPath('f.md'));
    const tasks = makeStubStore([root]);
    const execute = vi.spyOn(tasks, 'execute');
    const actions = new NoteActions({
      app,
      tasks,
      registry: tasks.statusRegistry,
      ready: () => true,
      prepare: () => undefined,
      settings: { ...DEFAULT_SETTINGS, noteTaskCheckboxes: true },
      excluded: () => false,
      services: { recognizer, readReference: () => reference },
      source: () => ({ content, roots: [root] }),
      modal: () => {
        throw new Error('unexpected modal');
      },
    });
    const hit = { file, line: 0, content, win: window, current: () => true };
    return { actions, hit, root, execute };
  }
  it('shares one asynchronous dependency lookup across visible rows and ignores completion after disposal', async () => {
    const { actions, root } = setup();
    const prepare = vi.fn(() => Promise.resolve());
    const redraw = vi.fn();
    const pending = new NoteActions({ ...actions.options, prepare }, redraw);
    const entry = expectDefined(noteNodeAt([{ ...root, dependsOn: ['other'] }], 0));
    expect(pending.blocked(entry)).toBe(false);
    expect(pending.blocked(entry)).toBe(false);
    expect(prepare).toHaveBeenCalledOnce();
    pending.dispose();
    await flushMicrotasks();
    expect(redraw).not.toHaveBeenCalled();
    actions.dispose();
  });
  it('leaves a dependent task unchanged while the prerequisite index is incomplete', async () => {
    const { actions, hit, root, execute } = setup();
    const pending = new NoteActions({
      ...actions.options,
      ready: () => false,
      source: () => ({
        content: hit.content,
        roots: [{ ...root, dependsOn: ['other'] }],
      }),
    });
    pending.act(hit, 'toggle');
    await flushMicrotasks();
    expect(execute).not.toHaveBeenCalled();
    pending.dispose();
    actions.dispose();
  });
  it('cancels the guard on view replacement, including commands already queued', async () => {
    const { actions, hit, root, execute } = setup();
    actions.act(hit, 'toggle');
    await flushMicrotasks();
    expect(execute).toHaveBeenCalledOnce();
    expect(execute.mock.calls[0]?.[0]).toEqual({
      type: 'toggle-completion',
      target: { type: 'task', ref: root.ref },
    });
    const edit = expectDefined(execute.mock.calls[0]?.[1]?.noteEdit);
    expect(edit.current(hit.file, hit.content)).toBe(true);
    expect(edit.current(hit.file, 'other')).toBe(false);
    expect(edit.current({}, hit.content)).toBe(false);
    actions.cancel();
    expect(edit.current(hit.file, hit.content)).toBe(false);
    actions.dispose();
  });
  it('never applies an edit to stale content or a disposed view', async () => {
    const { actions, hit, execute } = setup();
    actions.act({ ...hit, content: 'different' }, 'toggle');
    actions.dispose();
    actions.act(hit, 'toggle');
    await flushMicrotasks();
    expect(execute).not.toHaveBeenCalled();
  });
});
