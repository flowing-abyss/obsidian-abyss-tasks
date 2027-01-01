import { history, undo } from '@codemirror/commands';
import { defaultHighlightStyle, StreamLanguage } from '@codemirror/language';
import { EditorState, StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import {
  editorInfoField,
  editorLivePreviewField,
  MarkdownView,
  Notice,
  type WorkspaceLeaf,
} from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';
import { TaskSearchError } from '../src/tasks';
import { NoteActions, type NoteOptions } from '../src/ui/noteTasks/actions';
import { NoteEditors } from '../src/ui/noteTasks/editor';
import { editorChange, editorHit, noteNodeAt, type NoteSource } from '../src/ui/noteTasks/target';
import {
  appWithFiles,
  deferred,
  expectDefined,
  flushMicrotasks,
  makeStubStore,
  metadataChangedEmitter,
  setVaultSource,
  subtask,
  task,
} from './helpers';
import { publicApiHarness } from './support/publicApiHarness';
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
  input(el, 3);
  const wrapped = expectDefined(el.lastElementChild?.querySelector('input') ?? undefined);
  const paragraph = document.createElement('p');
  wrapped.replaceWith(paragraph);
  paragraph.append(wrapped);
  expect(readingInputs(el)).toEqual([el.querySelector('input'), wrapped]);
  wrapped.dataset['line'] = '4';
  expect(readingInputs(el)).toEqual([el.querySelector('input')]);
});

function savedSource(read: () => NoteSource | undefined): NoteOptions['sources'] {
  const identity = {};
  return {
    get: (path) => {
      const note = read();
      if (note === undefined) return { type: 'error', reason: 'incomplete' };
      return {
        type: 'ok',
        value: {
          ...note,
          path,
          identity,
          version: 1,
          metadata: { tags: [], frontmatter: {} },
          tracked: { closedMs: 0, openStartsMs: [] },
        },
        observation: {
          revision: 1,
          generation: 1,
          scopeRevision: 0,
          semanticsRevision: 0,
          lifecycle: 'ready',
        },
      };
    },
    matchesFile: () => true,
    acquire: async () => ({ type: 'error', reason: 'incomplete' }),
    reconcile: async () => false,
  };
}

describe('note command ownership', () => {
  function notices() {
    return vi.spyOn(
      Notice.prototype as unknown as { constructor__(message: unknown): void },
      'constructor__',
    );
  }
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
      sources: savedSource(() => ({ content, roots: [root] })),
      modal: () => {
        throw new Error('unexpected modal');
      },
    });
    const hit = { file, line: 0, content, current: () => true };
    return { actions, hit, root, execute };
  }
  it('refreshes reading sections when the first exact read verifies unchanged task metadata', async () => {
    const h = await publicApiHarness({ 'f.md': '' });
    try {
      await h.external('f.md', '- [ ] New task');
      const refresh = vi.fn();
      const changed = vi.fn();
      h.index.subscribeReconciled(refresh);
      h.index.subscribe(changed);
      const sources = h.index.projectSources();
      expect(sources.get('f.md').type).toBe('error');
      await sources.acquire('f.md');
      await flushMicrotasks();
      expect(refresh).toHaveBeenCalledExactlyOnceWith(['f.md']);
      expect(changed).not.toHaveBeenCalled();
      expect(sources.get('f.md').type).toBe('ok');
    } finally {
      h.dispose();
    }
  });
  it.each([
    'unverified',
    'before metadata',
    'CRLF',
    'BOM',
    'concurrent metadata',
    'external edit',
  ] as const)('handles the first status choice on a new task with %s source', async (state) => {
    const { actions, hit } = setup();
    const h = await publicApiHarness({ 'f.md': '' });
    const file = expectDefined(h.app.vault.getFileByPath('f.md'));
    const content = '- [x] New task\nBody\n';
    if (state === 'unverified') await h.external(file.path, content);
    else if (state === 'BOM') setVaultSource(h.app, file.path, `\uFEFF${content}`);
    else if (state === 'CRLF') setVaultSource(h.app, file.path, content.replaceAll('\n', '\r\n'));
    else setVaultSource(h.app, file.path, state === 'external edit' ? '- [x] Another' : content);
    const sources = h.index.projectSources();
    const reconcile = vi.spyOn(sources, 'reconcile');
    const metadata = deferred<void>();
    if (state === 'concurrent metadata') {
      const read = h.app.vault.read.bind(h.app.vault);
      const sync = h.index.projectSources();
      reconcile.mockImplementationOnce(async (path, native, expected) => {
        const pendingRead = sync.reconcile(path, native, expected);
        vi.spyOn(h.app.vault, 'read').mockImplementationOnce(async (target) => {
          await metadata.promise;
          return read(target);
        });
        metadataChangedEmitter(h.app)(file, content, {});
        return pendingRead;
      });
    }
    const execute = vi.spyOn(h.service, 'execute');
    const pending = new NoteActions({
      ...actions.options,
      app: h.app,
      tasks: h.service,
      sources,
    });
    try {
      pending.act({ ...hit, file, content, save: async () => Promise.resolve() }, { symbol: ' ' });
      await flushMicrotasks();
      if (state === 'external edit') {
        expect(execute).not.toHaveBeenCalled();
        expect(await h.read(file.path)).toBe('- [x] Another');
      } else {
        expect(execute).toHaveBeenCalledOnce();
        const lineBreak = state === 'CRLF' ? '\r\n' : '\n';
        const bom = state === 'BOM' ? '\uFEFF' : '';
        expect(await h.read(file.path)).toBe(`${bom}- [ ] New task${lineBreak}Body${lineBreak}`);
        if (state === 'unverified') expect(reconcile).not.toHaveBeenCalled();
        else expect(reconcile).toHaveBeenCalled();
      }
    } finally {
      metadata.resolve();
      pending.dispose();
      actions.dispose();
      h.dispose();
    }
  });
  it('opens the first subtask menu synchronously and resolves only the chosen action after save', async () => {
    const { actions, hit, execute } = setup();
    const child = subtask({ title: 'Child', priority: 'B' });
    const content = `${hit.content}\n  - [ ] Child ⏫`;
    const root = task({ title: 'Copy', subtasks: [child], source: { originalBlock: content } });
    const wait = deferred<void>();
    let indexed = false;
    const source = vi.fn(() => (indexed ? { content, roots: [root] } : undefined));
    const save = vi.fn(async () => {
      await wait.promise;
      indexed = true;
    });
    const pending = new NoteActions({ ...actions.options, sources: savedSource(source) });
    try {
      pending.menu(
        { ...hit, content, line: 1, save },
        new MouseEvent('contextmenu', { button: 2 }),
        child,
      );
      const menu = expectDefined(document.querySelector('.abyss-status-popover') ?? undefined);
      expect(menu.querySelector('.is-active')?.getAttribute('data-abyss-priority')).toBe('B');
      expect(source).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
      expectDefined(
        menu.querySelector<HTMLElement>('[data-abyss-priority="A"]') ?? undefined,
      ).click();
      expect(save).toHaveBeenCalledOnce();
      expect(execute).not.toHaveBeenCalled();
      expect(menu.isConnected).toBe(false);
      wait.resolve();
      await flushMicrotasks();
      expect(execute).toHaveBeenCalledOnce();
      expect(execute.mock.calls[0]?.[0]).toMatchObject({
        type: 'patch',
        target: { type: 'subtask', ref: { relativeLine: 1 } },
        patch: { priority: { type: 'set', value: 'A' } },
      });
    } finally {
      pending.dispose();
      actions.dispose();
    }
  });
  it('does not apply a menu choice after the original line has changed', async () => {
    const notice = notices();
    const { actions, hit, root, execute } = setup();
    let current = true;
    const save = vi.fn(async () => Promise.resolve());
    actions.menu({ ...hit, current: () => current, save }, new MouseEvent('contextmenu'), root);
    current = false;
    expectDefined(
      document.querySelector<HTMLElement>('.abyss-status-popover-row') ?? undefined,
    ).click();
    await flushMicrotasks();
    expect(save).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(notice).not.toHaveBeenCalled();
    actions.dispose();
  });
  it('closes the priority menu without flushing the editor for an unchanged choice', () => {
    const { actions, hit, root, execute } = setup();
    const save = vi.fn(async () => Promise.resolve());
    actions.menu({ ...hit, content: 'unsaved', save }, new MouseEvent('contextmenu'), root);
    expectDefined(
      document.querySelector<HTMLElement>(
        '.abyss-status-popover .is-active[data-abyss-priority]',
      ) ?? undefined,
    ).click();
    expect(save).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(document.querySelector('.abyss-status-popover')).toBeNull();
    actions.dispose();
  });
  it('does not turn a blocked or obsolete command into a notice, but reports a failed save after dispatch', async () => {
    const { actions, hit, root, execute } = setup();
    const notice = notices();
    const target = { type: 'task' as const, ref: root.ref };
    execute.mockResolvedValueOnce({ type: 'blocked', target, blockers: [] });
    actions.act(hit, 'toggle');
    await flushMicrotasks();
    execute.mockResolvedValueOnce({ type: 'not-found', target });
    actions.act(hit, 'toggle');
    await flushMicrotasks();
    expect(notice).not.toHaveBeenCalled();
    execute.mockResolvedValueOnce({
      type: 'io-error',
      cause: 'process-error',
      contentState: 'unknown',
    });
    actions.act(hit, 'toggle');
    actions.cancel();
    await flushMicrotasks();
    expect(notice).toHaveBeenCalledOnce();
    actions.dispose();
  });
  it('dismisses the destructive confirmation when the original gesture expires', async () => {
    const { actions, hit, root, execute } = setup();
    const pending = new NoteActions({
      ...actions.options,
      sources: savedSource(() => ({
        content: hit.content,
        roots: [{ ...root, recurrence: 'invalid rule', onCompletion: 'delete' }],
      })),
    });
    try {
      pending.act(hit, 'toggle');
      const dialog = expectDefined(
        document.querySelector('.abyss-recurrence-delete-confirm') ?? undefined,
      );
      pending.cancel();
      await flushMicrotasks();
      expect(dialog.isConnected).toBe(false);
      expect(execute).not.toHaveBeenCalled();
    } finally {
      pending.dispose();
      actions.dispose();
    }
  });
  function taskLanguage(token: string) {
    return StreamLanguage.define({
      tokenTable: { [token]: expectDefined(defaultHighlightStyle.specs[0]).tag },
      token(stream) {
        stream.skipToEnd();
        return token;
      },
    });
  }
  it.each(['same', 'diverged', 'BOM'] as const)(
    'clicks the live marker through the application and verifies one undo step (%s)',
    async (state) => {
      const { actions } = setup();
      const notice = notices();
      const doc = '- [x] New task';
      const bom = state === 'BOM' ? '\uFEFF' : '';
      const h = await publicApiHarness({ 'f.md': `${bom}${doc}` });
      const file = expectDefined(h.app.vault.getFileByPath('f.md'));
      const pending = new NoteActions({
        ...actions.options,
        app: h.app,
        tasks: h.service,
        sources: h.index.projectSources(),
      });
      const editors = new NoteEditors(pending);
      const getValue = vi.fn((): string => editor.state.doc.toString());
      const save = vi.fn(async () => h.app.vault.modify(file, editor.state.doc.toString()));
      const pane = (value: () => string) =>
        Object.assign(
          Object.create(MarkdownView.prototype, {
            editor: { value: { getValue: value } },
          }) as MarkdownView,
          { app: h.app, file, save, getMode: () => 'source' },
        );
      const host = pane(getValue);
      const second = pane(() => (state === 'diverged' ? '- [ ] Other' : doc));
      const panes: Array<Pick<WorkspaceLeaf, 'view'>> = [{ view: host }, { view: second }];
      vi.spyOn(h.app.workspace, 'getLeavesOfType').mockReturnValue(panes as WorkspaceLeaf[]);
      const editor: EditorView = new EditorView({
        doc,
        parent: document.body,
        extensions: [
          history(),
          taskLanguage('hmd-task'),
          editorInfoField.init(() => host),
          editorLivePreviewField.init(() => true),
          editors.extensions,
        ],
      });
      try {
        expectDefined(
          editor.dom.querySelector<HTMLElement>('.abyss-note-checkbox [role="checkbox"]') ??
            undefined,
        ).click();
        await flushMicrotasks();
        const changed = state !== 'diverged';
        expect(save).toHaveBeenCalledTimes(changed ? 1 : 0);
        expect(await h.read(file.path)).toBe(changed ? `${bom}- [ ] New task` : doc);
        expect(undo(editor)).toBe(changed);
        expect(editor.state.doc.toString()).toBe(doc);
        expect(notice).not.toHaveBeenCalled();
        expect(getValue).not.toHaveBeenCalled();
      } finally {
        editor.destroy();
        pending.dispose();
        actions.dispose();
        h.dispose();
      }
    },
  );
  it.each(['hmd-task', 'formatting_task_list', 'TaskMarker', 'FencedCode', 'notask'])(
    'handles %s in live preview and hands excluded files back to the host',
    (token) => {
      const { actions, hit } = setup();
      let excluded = false;
      const pending = new NoteActions({ ...actions.options, excluded: () => excluded });
      const editors = new NoteEditors(pending);
      const host = Object.assign(Object.create(MarkdownView.prototype) as MarkdownView, {
        file: hit.file,
        getMode: () => 'source',
      });
      const editor = new EditorView({
        doc: hit.content,
        parent: document.body,
        extensions: [
          taskLanguage(token),
          editorInfoField.init(() => host),
          editorLivePreviewField.init(() => true),
          editors.extensions,
        ],
      });
      try {
        const marker = () => editor.dom.querySelector('.abyss-note-checkbox');
        const original = marker();
        if (token === 'FencedCode' || token === 'notask') {
          expect(original).toBeNull();
          return;
        }
        expect(original).not.toBeNull();
        const dispatch = vi.spyOn(editor, 'dispatch');
        const changed = new Set([hit.file.path]);
        editors.refresh(false, changed);
        excluded = true;
        editors.refresh(false, new Set(['other.md']));
        expect(dispatch).not.toHaveBeenCalled();
        expect(marker()).toBe(original);
        editors.refresh(false, changed);
        expect(marker()).toBeNull();
        excluded = false;
        editors.refresh(false, changed);
        expect(marker()).not.toBeNull();
      } finally {
        editor.destroy();
        pending.dispose();
        actions.dispose();
      }
    },
  );
  it('restores a paragraph-wrapped reading checkbox on exclusion or lost section coordinates', async () => {
    const { NoteSection } = await import('../src/ui/noteTasks/reading');
    const { actions, hit, root, execute } = setup();
    let excluded = false;
    const source = `Heading\n${hit.content}`;
    const pending = new NoteActions({
      ...actions.options,
      excluded: () => excluded,
      sources: savedSource(() => ({
        content: source,
        roots: [task({ title: root.title, source: { line: 1 } })],
      })),
    });
    const el = document.createElement('ul');
    document.body.append(el);
    const item = el.createEl('li', { cls: 'task-list-item', attr: { 'data-line': '0' } });
    const input = item.createEl('p').createEl('input', {
      cls: 'task-list-item-checkbox',
      attr: { 'data-line': '0', type: 'checkbox' },
    });
    let text = hit.content;
    const section = new NoteSection(
      el,
      {
        docId: 'reading',
        sourcePath: hit.file.path,
        frontmatter: null,
        addChild: vi.fn(),
        getSectionInfo: () => ({ text, lineStart: 1, lineEnd: 1 }),
      },
      hit.file,
      pending,
    );
    try {
      section.render();
      const marker = expectDefined(el.querySelector<HTMLElement>('[role="checkbox"]') ?? undefined);
      marker.click();
      await flushMicrotasks();
      expect(execute).toHaveBeenCalledOnce();
      excluded = true;
      section.refresh(new Set([hit.file.path]));
      expect(el.querySelector('input')).toBe(input);
      excluded = false;
      section.render();
      expect(el.querySelector('input')).toBeNull();
      text = '- [ ] Another';
      section.render();
      expect(el.querySelector('input')).toBe(input);
      marker.click();
      await flushMicrotasks();
      expect(execute).toHaveBeenCalledOnce();
    } finally {
      section.reset();
      el.remove();
      pending.dispose();
      actions.dispose();
    }
  });
  it('removes disabled editor features without rebuilding the other one', () => {
    const { actions } = setup();
    const editors = new NoteEditors(actions);
    const settings = actions.options.settings;
    settings.noteTaskCheckboxes = false;
    settings.noteTaskSuggestions = false;
    editors.configure();
    const registered = editors.extensions;
    expect(registered).toHaveLength(0);
    settings.noteTaskSuggestions = true;
    expect(editors.configure()).toBe(true);
    const suggestions = expectDefined(registered[0]);
    expect(editors.configure()).toBe(false);
    settings.noteTaskCheckboxes = true;
    expect(editors.configure()).toBe(true);
    expect(registered).toHaveLength(2);
    expect(registered).toContain(suggestions);
    settings.noteTaskSuggestions = false;
    editors.configure();
    expect(registered).toHaveLength(1);
    expect(registered).not.toContain(suggestions);
    actions.dispose();
  });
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
    const notice = notices();
    const { actions, hit, root, execute } = setup();
    const pending = new NoteActions({
      ...actions.options,
      ready: () => false,
      sources: savedSource(() => ({
        content: hit.content,
        roots: [{ ...root, dependsOn: ['other'] }],
      })),
    });
    pending.act(hit, 'toggle');
    await flushMicrotasks();
    expect(execute).not.toHaveBeenCalled();
    expect(notice).not.toHaveBeenCalled();
    pending.dispose();
    actions.dispose();
  });
  it.each(['open', 'cancelled'] as const)(
    'waits for the initial dependency graph before toggling %s, without repeating the write',
    async (status) => {
      const { actions, hit, root, execute } = setup();
      const notice = notices();
      let ready = false;
      const prepare = vi
        .fn()
        .mockRejectedValueOnce(new TaskSearchError('stale', 'index changed'))
        .mockImplementationOnce(async () => {
          ready = true;
        });
      const pending = new NoteActions({
        ...actions.options,
        prepare,
        ready: () => ready,
        sources: savedSource(() => ({
          content: hit.content,
          roots: [{ ...root, status, dependsOn: ['other'] }],
        })),
      });
      pending.act(hit, 'toggle');
      await flushMicrotasks();
      expect(prepare).toHaveBeenCalledTimes(2);
      expect(execute).toHaveBeenCalledOnce();
      expect(notice).not.toHaveBeenCalled();
      pending.dispose();
      actions.dispose();
    },
  );
  it.each([false, true])(
    'only flushes a local draft based on unchanged vault text (external edit %s)',
    async (changed) => {
      const { actions, hit } = setup();
      const app = actions.options.app;
      const save = vi.fn(async () => Promise.resolve());
      const editor = new EditorView({ doc: hit.content, parent: document.body });
      try {
        const host = Object.assign(Object.create(MarkdownView.prototype) as MarkdownView, {
          file: hit.file,
          getMode: () => 'source',
          save,
          app,
        });
        const base = editor.state.doc;
        editor.dispatch({
          changes: { from: base.length, insert: ' changed' },
          userEvent: 'input.type',
        });
        const snapshot = editorHit(editor, host, hit.file, { line: 0, draftBase: base });
        if (changed) setVaultSource(app, 'f.md', 'an external edit');
        await snapshot.save?.(snapshot.current);
        expect(save).toHaveBeenCalledTimes(changed ? 0 : 1);
      } finally {
        editor.destroy();
        actions.dispose();
      }
    },
  );
  it('keeps the saved base through list creation and indent, but requires local input to flush it', async () => {
    const { actions, hit } = setup();
    const editors = new NoteEditors(actions);
    const save = vi.fn(async () => Promise.resolve());
    const host = Object.assign(Object.create(MarkdownView.prototype) as MarkdownView, {
      app: actions.options.app,
      getMode: () => 'source',
      file: hit.file,
      save,
    });
    const editor = new EditorView({
      doc: hit.content,
      parent: document.body,
      extensions: [editorInfoField.init(() => host), editors.extensions],
    });
    try {
      editor.focus();
      const viewport = expectDefined([...editors.views][0]);
      const snapshot = () => viewport.hit(host, hit.file, editor.state.doc.line(2));
      // List extensions can dispatch Enter and Tab without a userEvent annotation.
      editor.dispatch({ changes: { from: hit.content.length, insert: '\n- [ ] ' } });
      editor.dispatch({ changes: { from: hit.content.length + 1, insert: '\t' } });
      await snapshot().save?.(() => true);
      expect(save).not.toHaveBeenCalled();
      editor.dispatch({
        changes: { from: editor.state.doc.length, insert: 'Child' },
        userEvent: 'input.type',
      });
      await snapshot().save?.(() => true);
      expect(save).toHaveBeenCalledOnce();
      setVaultSource(actions.options.app, 'f.md', 'external');
      await snapshot().save?.(() => true);
      expect(save).toHaveBeenCalledOnce();
    } finally {
      editor.destroy();
      actions.dispose();
    }
  });
  it('rechecks editor permissions before a queued checkbox write', async () => {
    const { actions, hit } = setup();
    const editor = new EditorView({ doc: hit.content, parent: document.body });
    try {
      let mode = 'source';
      const host = Object.assign(Object.create(MarkdownView.prototype) as MarkdownView, {
        file: hit.file,
        getMode: () => mode,
      });
      const snapshot = editorHit(editor, host, hit.file, { line: 0 });
      expect(snapshot.current()).toBe(true);
      mode = 'preview';
      expect(snapshot.current()).toBe(false);
      mode = 'source';
      editor.dispatch({ effects: StateEffect.appendConfig.of(EditorState.readOnly.of(true)) });
      expect(snapshot.current()).toBe(false);
      await expect(snapshot.write?.('changed')).rejects.toThrow('Editor changed');
      expect(editor.state.doc.toString()).toBe(hit.content);
    } finally {
      editor.destroy();
      actions.dispose();
    }
  });
  it('waits for pending dependency preparation and then rejects an obsolete click', async () => {
    const { actions, hit, root, execute } = setup();
    const ready = deferred<void>();
    const prepare = vi.fn((_signal: AbortSignal) => ready.promise);
    const lookup = vi.spyOn(actions.options.tasks.queries, 'dependencies');
    const pending = new NoteActions({
      ...actions.options,
      prepare,
      sources: savedSource(() => ({
        content: hit.content,
        roots: [{ ...root, dependsOn: ['other'] }],
      })),
    });
    pending.act(hit, 'toggle');
    await flushMicrotasks();
    expect(prepare).toHaveBeenCalledOnce();
    expect(lookup).not.toHaveBeenCalled();
    pending.cancel();
    expect(prepare.mock.calls[0]?.[0].aborted).toBe(true);
    ready.resolve();
    await flushMicrotasks();
    expect(execute).not.toHaveBeenCalled();
    pending.dispose();
    actions.dispose();
  });
  it('leaves the selected command valid when merely opening another menu', async () => {
    const { actions, hit, root, execute } = setup();
    try {
      actions.act(hit, 'toggle');
      await flushMicrotasks();
      const edit = expectDefined(execute.mock.calls[0]?.[1]?.noteEdit);
      actions.menu(hit, new MouseEvent('contextmenu'), root);
      expect(edit.current(hit.file, hit.content)).toBe(true);
    } finally {
      actions.dispose();
    }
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
