import { TFile } from 'obsidian';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { editTaskDependencies } from '../../src/tasks';
import { TaskApplicationService } from '../../src/tasks/application/TaskApplicationService';
import { TaskDependencyService } from '../../src/tasks/application/TaskDependencyService';
import { clockFrom } from '../../src/tasks/domain/clock';
import { canonicalStatusCatalog, deferred, expectDefined, flushMicrotasks } from '../helpers';
import { makeRepositoryHarness } from '../support/taskRepositoryHarness';

async function harness(source: string, extraFiles: Record<string, string> = {}) {
  const h = await makeRepositoryHarness('obsidian', source, { extraFiles });
  onTestFinished(() => {
    h.index.destroy();
  });
  const tasks = new TaskApplicationService(
    h.index,
    h.repository,
    canonicalStatusCatalog(),
    clockFrom(Date.UTC(2026, 9, 3), 0),
  );
  const target = (title: string) =>
    expectDefined(
      h.index.listNodes().find(({ node }) => node.title === title),
      title,
    ).target;
  const edge = (from: string, to: string) => ({ blocker: target(from), dependent: target(to) });
  const file = (path: string) => {
    const entry = h.app.vault.getAbstractFileByPath(path);
    if (!(entry instanceof TFile)) throw new Error(path);
    return entry;
  };
  return { ...h, tasks, target, edge, file };
}

describe('compound dependency edits', () => {
  it('replays a cut after restoring a hand-written dependency list byte for byte', async () => {
    const original = '- [ ] A 🆔 a\n- [ ] B 🆔 b\n- [ ] C ⛔ a,b\n';
    const h = await harness(original);
    const cut = await editTaskDependencies(h.tasks, { remove: [h.edge('A', 'C')], add: [] });
    expect(cut.type).toBe('ok');
    if (cut.type !== 'ok') return;
    const after = await h.read();
    const restored = await editTaskDependencies(h.tasks, cut.undo);
    expect(restored.type).toBe('ok');
    if (restored.type !== 'ok') return;
    expect(await h.read()).toBe(original);
    expect(await editTaskDependencies(h.tasks, restored.undo)).toMatchObject({ type: 'ok' });
    expect(await h.read()).toBe(after);
  });

  it('inserts a nested task in one write and returns fresh refs for the whole edited root', async () => {
    const source =
      '- [ ] A 🆔 a\r\n  - [ ] X\r\n  - [ ] Sibling\r\n- [ ] B ⛔ a, spare, spare\r\n\r\nProse';
    const h = await harness(source);
    const old = ['A', 'X', 'Sibling', 'B'].map(h.target);
    const process = vi.spyOn(h.app.vault, 'process');
    const result = await editTaskDependencies(h.tasks, {
      remove: [h.edge('A', 'B')],
      add: [h.edge('A', 'X'), h.edge('X', 'B')],
    });
    expect(result).toMatchObject({ type: 'ok', changed: true });
    if (result.type !== 'ok') return;
    expect(await h.read()).toBe(
      '- [ ] A 🆔 a\r\n  - [ ] X 🆔 00000000 ⛔ a\r\n  - [ ] Sibling\r\n- [ ] B ⛔ spare, spare, 00000000\r\n\r\nProse',
    );
    expect(process).toHaveBeenCalledOnce();
    expect(old.map(result.current)).toEqual(['A', 'X', 'Sibling', 'B'].map(h.target));
    const restored = await editTaskDependencies(h.tasks, result.undo);
    expect(restored).toMatchObject({ type: 'ok' });
    expect(await h.read()).toBe(source);
  });

  it('bridges every predecessor and successor exactly once, including existing links', async () => {
    const h = await harness(
      '- [ ] A 🆔 a\n- [ ] B 🆔 b\n- [ ] X 🆔 x ⛔ a, b\n- [ ] C ⛔ a, x\n- [ ] D ⛔ x, other\n',
    );
    const result = await editTaskDependencies(h.tasks, {
      remove: [h.edge('A', 'X'), h.edge('B', 'X'), h.edge('X', 'C'), h.edge('X', 'D')],
      add: [h.edge('A', 'C'), h.edge('A', 'D'), h.edge('B', 'C'), h.edge('B', 'D')],
    });
    expect(result.type).toBe('ok');
    if (result.type !== 'ok') return;
    expect(await h.read()).toBe(
      '- [ ] A 🆔 a\n- [ ] B 🆔 b\n- [ ] X 🆔 x\n- [ ] C ⛔ a, b\n- [ ] D ⛔ other, a, b\n',
    );
    expect(result.undo.remove).toHaveLength(3);
  });

  it('checks cycles after removing old edges so a chain can change direction', async () => {
    const h = await harness('- [ ] A 🆔 a\n- [ ] B 🆔 b ⛔ a\n- [ ] C 🆔 c ⛔ b\n');
    const result = await editTaskDependencies(h.tasks, {
      remove: [h.edge('A', 'B'), h.edge('B', 'C')],
      add: [h.edge('B', 'A'), h.edge('A', 'C')],
    });
    expect(result.type).toBe('ok');
    expect(await h.read()).toBe('- [ ] A 🆔 a ⛔ b\n- [ ] B 🆔 b\n- [ ] C 🆔 c ⛔ a\n');
  });

  it.each([
    ['new cycle', '- [ ] A 🆔 a ⛔ c\n- [ ] B\n- [ ] C 🆔 c\n'],
    ['ambiguous blocker', '- [ ] A 🆔 a\n- [ ] B\n- [ ] C 🆔 a\n'],
  ])('rejects %s before the first write', async (_, source) => {
    const h = await harness(source);
    const process = vi.spyOn(h.app.vault, 'process');
    expect(
      await editTaskDependencies(h.tasks, {
        remove: [],
        add: [h.edge('A', 'B'), h.edge('B', 'C')],
      }),
    ).toMatchObject({ type: 'failed' });
    expect(process).not.toHaveBeenCalled();
    expect(await h.read()).toBe(source);
  });

  it('does not rewrite a duplicate edge or remove a missing one', async () => {
    const source = '- [ ] A 🆔 a\n- [ ] B 🆔 b ⛔ a\n';
    const h = await harness(source);
    const process = vi.spyOn(h.app.vault, 'process');
    expect(
      await editTaskDependencies(h.tasks, {
        remove: [],
        add: [h.edge('A', 'B')],
      }),
    ).toMatchObject({ type: 'ok', changed: false });
    expect(
      await editTaskDependencies(h.tasks, {
        remove: [h.edge('B', 'A')],
        add: [],
      }),
    ).toMatchObject({ type: 'failed' });
    expect(process).not.toHaveBeenCalled();
    expect(await h.read()).toBe(source);
  });

  it('refuses to sequence single commands when the application or repository cannot batch', async () => {
    const source = '- [ ] A 🆔 a\n- [ ] B\n';
    const h = await harness(source);
    const single = { queries: h.index, execute: h.tasks.execute.bind(h.tasks) };
    const change = { remove: [], add: [h.edge('A', 'B')] };
    expect(await editTaskDependencies(single, change)).toMatchObject({ type: 'failed' });
    Object.defineProperty(h.repository, 'editDependencies', { value: undefined });
    expect(await editTaskDependencies(h.tasks, change)).toMatchObject({ type: 'failed' });
    expect(await h.read()).toBe(source);
  });

  it('stops before editing when the chosen task was deleted or cannot be resolved', async () => {
    const h = await harness('- [ ] A 🆔 a\n- [ ] B\n');
    const change = { remove: [], add: [h.edge('A', 'B')] };
    vi.spyOn(h.index, 'resolve').mockImplementationOnce((ref) => ({ type: 'uncertain', ref }));
    expect(await editTaskDependencies(h.tasks, change)).toMatchObject({
      type: 'failed',
      result: { type: 'conflict' },
    });
    const source = '- [ ] A 🆔 a\n';
    await h.app.vault.modify(h.file('tasks.md'), source);
    h.index.installCommittedContent('tasks.md', source);
    expect(await editTaskDependencies(h.tasks, change)).toMatchObject({
      type: 'failed',
      result: { type: 'not-found' },
    });
    expect(await h.read()).toBe(source);
  });

  it('keeps the original edge when all candidate IDs are already reserved', async () => {
    const source = '- [ ] A 🆔 12345678\n- [ ] X\n- [ ] B ⛔ 12345678\n';
    const h = await harness(source);
    const service = new TaskDependencyService(
      h.index,
      h.repository,
      () => '12345678',
      () => {},
    );
    const result = await service.edit({
      remove: [h.edge('A', 'B')],
      add: [h.edge('A', 'X'), h.edge('X', 'B')],
    });
    expect(result.type).toBe('failed');
    expect(await h.read()).toBe(source);
  });

  it('only continues the captured revision, including an untouched parent used by a follow-up move', async () => {
    const h = await harness('- [ ] A 🆔 a\n- [ ] B\n- [ ] Parent\n');
    const old = h.target('B');
    const parent = h.target('Parent');
    const result = await editTaskDependencies(h.tasks, { remove: [], add: [h.edge('A', 'B')] });
    expect(result.type).toBe('ok');
    if (result.type !== 'ok') return;
    expect(result.current(h.target('B'))).toBeUndefined();
    const move = await h.tasks.execute({
      type: 'reparent-task',
      source: expectDefined(result.current(old)),
      parent: expectDefined(result.current(parent)),
    });
    expect(move.type).toBe('ok');
    expect(await h.read()).toMatch(/- \[ \] Parent\n\s+- \[ \] B ⛔ a/u);
    expect(result.current(parent)).toBeUndefined();
  });

  it('does not treat an ambiguous declaration as a safe existing bridge', async () => {
    const source = '- [ ] A 🆔 a\n- [ ] Other 🆔 a\n- [ ] B 🆔 b ⛔ a\n- [ ] X ⛔ b\n';
    const h = await harness(source);
    const result = await editTaskDependencies(h.tasks, {
      remove: [h.edge('B', 'X')],
      add: [h.edge('A', 'B')],
    });
    expect(result.type).toBe('failed');
    expect(await h.read()).toBe(source);
  });

  it('keeps a generated ID if another task started using it before undo', async () => {
    const h = await harness('- [ ] A\n- [ ] B\n', { 'other.md': '- [ ] Other\n' });
    const result = await editTaskDependencies(h.tasks, { remove: [], add: [h.edge('A', 'B')] });
    expect(result.type).toBe('ok');
    if (result.type !== 'ok') return;
    const source = '- [ ] Other ⛔ 00000000\n';
    await h.app.vault.modify(h.file('other.md'), source);
    h.index.installCommittedContent('other.md', source);
    expect(await editTaskDependencies(h.tasks, result.undo)).toMatchObject({ type: 'ok' });
    expect(await h.read()).toBe('- [ ] A 🆔 00000000\n- [ ] B\n');
    expect(h.index.dependencies(h.target('Other')).blockedBy).toMatchObject([{ type: 'resolved' }]);
  });

  it('can reapply an undone insertion without allocating a different ID', async () => {
    const h = await harness('- [ ] A 🆔 a\n- [ ] X\n- [ ] B ⛔ a\n');
    let id = 0;
    const service = new TaskDependencyService(
      h.index,
      h.repository,
      () => String(++id).padStart(8, '0'),
      () => {},
    );
    const result = await service.edit({
      remove: [h.edge('A', 'B')],
      add: [h.edge('A', 'X'), h.edge('X', 'B')],
    });
    expect(result.type).toBe('ok');
    if (result.type !== 'ok') return;
    const inserted = await h.read();
    const restored = await service.edit(result.undo);
    expect(restored.type).toBe('ok');
    if (restored.type !== 'ok') return;
    expect(await service.edit(restored.undo)).toMatchObject({ type: 'ok' });
    expect(await h.read()).toBe(inserted);
  });

  it('refuses stale targets, including manual edits after a successful write before undo', async () => {
    const h = await harness('- [ ] A 🆔 a\n- [ ] B\n');
    const original = h.edge('A', 'B');
    const result = await editTaskDependencies(h.tasks, { remove: [], add: [original] });
    expect(result.type).toBe('ok');
    if (result.type !== 'ok') return;
    const source = '- [ ] A 🆔 a\n- [ ] Edited ⛔ a\n';
    await h.app.vault.modify(h.file('tasks.md'), source);
    h.index.installCommittedContent('tasks.md', source);
    const process = vi.spyOn(h.app.vault, 'process');
    for (const change of [result.undo, { remove: [original], add: [] }])
      expect(await editTaskDependencies(h.tasks, change)).toMatchObject({ type: 'failed' });
    expect(process).not.toHaveBeenCalled();
    expect(await h.read()).toBe(source);
  });
});

describe('guarded dependency neighborhoods', () => {
  const chain = '- [ ] A 🆔 a\n- [ ] B 🆔 b ⛔ a\n- [ ] C ⛔ b\n';
  const external = '- [ ] D ⛔ b\n';
  async function extraction() {
    const h = await harness(chain, { 'd.md': '- [ ] D\n' });
    const change = {
      remove: [h.edge('A', 'B'), h.edge('B', 'C')],
      add: [h.edge('A', 'C')],
      guard: [{ target: h.target('B'), blockers: [h.target('A')], dependents: [h.target('C')] }],
    };
    const addDependent = async () => {
      await h.app.vault.modify(h.file('d.md'), external);
      h.index.installCommittedContent('d.md', external);
    };
    return { ...h, change, addDependent };
  }

  it('refuses extraction if a new dependent arrived while waiting for the mutation queue', async () => {
    const h = await extraction();
    const gate = deferred<void>();
    const service = new TaskDependencyService(
      h.index,
      h.repository,
      () => '12345678',
      () => {},
    );
    const prior = service.serializeMutation(() => gate.promise);
    const process = vi.spyOn(h.app.vault, 'process');
    const result = editTaskDependencies(h.tasks, h.change);
    await h.addDependent();
    gate.resolve();
    await prior;
    expect(await result).toMatchObject({ type: 'failed' });
    expect(process).not.toHaveBeenCalled();
    expect(await h.read()).toBe(chain);
  });

  it('restores the original chain if a new dependent arrives before publication', async () => {
    const h = await extraction();
    const process = h.app.vault.process.bind(h.app.vault);
    vi.spyOn(h.app.vault, 'process').mockImplementationOnce(async (file, transform, options) => {
      const saved = await process(file, transform, options);
      await h.addDependent();
      return saved;
    });
    expect(await editTaskDependencies(h.tasks, h.change)).toMatchObject({
      type: 'failed',
      result: { type: 'io-error', contentState: 'unchanged' },
    });
    expect(await h.read()).toBe(chain);
    expect(await h.app.vault.read(h.file('d.md'))).toBe(external);
    expect(h.index.dependencies(h.target('B')).blocks).toHaveLength(2);
  });

  it.each([
    ['a replaced dependent', chain.replace('C ⛔', 'New ⛔')],
    ['a changed anchor', chain.replace('B 🆔', 'Edited 🆔')],
    ['an ambiguous anchor', `${chain}- [ ] Other 🆔 b\n`],
    ['an ambiguous blocker', `${chain}- [ ] Other 🆔 a\n`],
  ])('refuses %s even when the guarded task is never edited', async (_, updated) => {
    const h = await extraction();
    const change = {
      add: [h.edge('D', 'A')],
      remove: [],
      guard: h.change.guard,
    };
    await h.app.vault.modify(h.file('tasks.md'), updated);
    h.index.installCommittedContent('tasks.md', updated);
    expect(await editTaskDependencies(h.tasks, change)).toMatchObject({ type: 'failed' });
    expect(await h.app.vault.read(h.file('d.md'))).toBe('- [ ] D\n');
  });

  it('allows the captured extraction through unrelated changes', async () => {
    const h = await extraction();
    const unrelated = '- [ ] D ⛔ a\n';
    await h.app.vault.modify(h.file('d.md'), unrelated);
    h.index.installCommittedContent('d.md', unrelated);
    expect(await editTaskDependencies(h.tasks, h.change)).toMatchObject({ type: 'ok' });
    expect(await h.read()).toBe('- [ ] A 🆔 a\n- [ ] B 🆔 b\n- [ ] C ⛔ a\n');
    expect(await h.app.vault.read(h.file('d.md'))).toBe(unrelated);
  });
});

describe('dependency edit history', () => {
  const initial = '- [ ] A\n- [ ] B\n- [ ] C\n';
  type Edit = Parameters<typeof editTaskDependencies>[1];
  async function history() {
    const h = await harness(initial);
    const apply = async (change: Edit) => {
      const result = await editTaskDependencies(h.tasks, change);
      if (result.type !== 'ok') throw new Error(result.result.type);
      return result;
    };
    const link = async (from: string, to: string) => apply({ add: [h.edge(from, to)], remove: [] });
    return { ...h, apply, link };
  }

  it('undoes and redoes two overlapping edits without losing the source or allocated IDs', async () => {
    const h = await history();
    const first = await h.link('A', 'B');
    const one = '- [ ] A 🆔 00000000\n- [ ] B ⛔ 00000000\n- [ ] C\n';
    const second = await h.link('B', 'C');
    const both = '- [ ] A 🆔 00000000\n- [ ] B 🆔 00000001 ⛔ 00000000\n- [ ] C ⛔ 00000001\n';
    expect(await h.read()).toBe(both);
    const previous = second.rebase(first.undo);
    const undoSecond = await h.apply(second.undo);
    expect(await h.read()).toBe(one);
    const undoFirst = await h.apply(undoSecond.rebase(previous));
    expect(await h.read()).toBe(initial);
    const next = undoFirst.rebase(undoSecond.undo);
    const redoFirst = await h.apply(undoFirst.undo);
    expect(await h.read()).toBe(one);
    await h.apply(redoFirst.rebase(next));
    expect(await h.read()).toBe(both);
  });

  it('does not rebase earlier history across a manual change to the same occurrence', async () => {
    const h = await history();
    const first = await h.link('A', 'B');
    const external = '- [ ] A 🆔 00000000\n- [ ] B ⛔ 00000000, manual\n- [ ] C\n';
    await h.app.vault.modify(h.file('tasks.md'), external);
    h.index.installCommittedContent('tasks.md', external);
    const second = await h.link('B', 'C');
    const previous = second.rebase(first.undo);
    const undoSecond = await h.apply(second.undo);
    const stale = undoSecond.rebase(previous);
    const process = vi.spyOn(h.app.vault, 'process');
    expect(await editTaskDependencies(h.tasks, stale)).toMatchObject({
      type: 'failed',
      result: { type: 'conflict' },
    });
    expect(process).not.toHaveBeenCalled();
    expect(await h.read()).toBe(external);
  });
});

describe('cross-note dependency edits', () => {
  const a = '- [ ] A\n',
    b = '- [ ] B\n',
    c = '- [ ] C ⛔ 00000000\n';
  const setup = async () => {
    const h = await harness(c, { 'a.md': a, 'b.md': b });
    const change = { remove: [], add: [h.edge('A', 'B'), h.edge('B', 'C')] };
    return { ...h, change, readNote: async (path: string) => h.app.vault.read(h.file(path)) };
  };
  it('keeps the affected note list after an unexpected interruption with unknown content', async () => {
    const h = await setup();
    const edit = expectDefined(h.repository.editDependencies?.bind(h.repository));
    vi.spyOn(h.repository, 'editDependencies').mockImplementationOnce(async (request) => {
      await edit(request);
      throw new Error('lost receipt');
    });
    const result = await editTaskDependencies(h.tasks, h.change);
    expect(result).toMatchObject({
      type: 'partial',
      result: { type: 'io-error', contentState: 'unknown' },
    });
    if (result.type === 'partial')
      expect(new Set(result.files)).toEqual(new Set(['a.md', 'b.md', 'tasks.md']));
    expect(await h.read()).toBe('- [ ] C ⛔ 00000000, 00000002\n');
  });

  it('reports an unconfirmed commit when an adapter omits the occurrence proof', async () => {
    const h = await setup();
    const edit = expectDefined(h.repository.editDependencies?.bind(h.repository));
    vi.spyOn(h.repository, 'editDependencies').mockImplementationOnce((request) =>
      edit({
        ...request,
        prove: (roots) => ({ type: 'task', task: expectDefined(roots[0]) }),
      }),
    );
    expect(await editTaskDependencies(h.tasks, h.change)).toMatchObject({
      type: 'partial',
      result: { type: 'io-error', contentState: 'unknown' },
    });
    expect(await h.read()).toBe('- [ ] C ⛔ 00000000, 00000002\n');
  });

  it.each(['metadata', 'title'])(
    'rejects a candidate with unexpected %s changes before publication',
    async (fault) => {
      const h = await setup();
      const edit = expectDefined(h.repository.editDependencies?.bind(h.repository));
      vi.spyOn(h.repository, 'editDependencies').mockImplementationOnce((request) =>
        edit({
          ...request,
          prove: (roots) =>
            request.prove(
              roots.map((root) => {
                if (root.title !== 'B') return root;
                return fault === 'metadata'
                  ? { ...root, dependsOn: [] }
                  : { ...root, title: 'External' };
              }),
            ),
        }),
      );
      expect(await editTaskDependencies(h.tasks, h.change)).toMatchObject({
        type: 'failed',
        result: { type: 'io-error', contentState: 'unchanged' },
      });
      expect(await h.readNote('a.md')).toBe(a);
      expect(await h.readNote('b.md')).toBe(b);
      expect(await h.read()).toBe(c);
    },
  );
  it('writes the inserted node before replacing the link and leaves a checked blocker untouched', async () => {
    const h = await harness('- [ ] B ⛔ a\n', {
      'a.md': '- [ ] A 🆔 a\n',
      'x.md': '- [ ] X\n',
    });
    const aBefore = h.target('A');
    const process = vi.spyOn(h.app.vault, 'process');
    const result = await editTaskDependencies(h.tasks, {
      remove: [h.edge('A', 'B')],
      add: [h.edge('A', 'X'), h.edge('X', 'B')],
    });
    expect(result.type).toBe('ok');
    expect(process.mock.calls.map(([file]) => file.path)).toEqual(['x.md', 'tasks.md']);
    expect(h.target('A')).toEqual(aBefore);
    expect(await h.read()).toBe('- [ ] B ⛔ 00000000\n');
    expect(await h.app.vault.read(h.file('x.md'))).toBe('- [ ] X 🆔 00000000 ⛔ a\n');
  });
  it('keeps the previous link when a blocker changed on disk before the index was notified', async () => {
    const source = '- [ ] B ⛔ a\n- [ ] X\n';
    const h = await harness(source, { 'a.md': '- [ ] A 🆔 a\n' });
    const change = { remove: [h.edge('A', 'B')], add: [h.edge('A', 'X'), h.edge('X', 'B')] };
    await h.app.vault.modify(h.file('a.md'), '- [ ] Changed 🆔 different\n');
    expect(await editTaskDependencies(h.tasks, change)).toMatchObject({ type: 'failed' });
    expect(await h.read()).toBe(source);
    expect(await h.app.vault.read(h.file('a.md'))).toBe('- [ ] Changed 🆔 different\n');
  });
  it('rolls back when a concurrent declaration claims a reserved ID before publication', async () => {
    const source = '- [ ] A\n- [ ] B\n';
    const h = await harness(source, { 'other.md': '- [ ] Other\n' });
    const process = h.app.vault.process.bind(h.app.vault);
    vi.spyOn(h.app.vault, 'process').mockImplementationOnce(async (file, transform, options) => {
      const written = await process(file, transform, options);
      const changed = '- [ ] Other ⛔ 00000000\n';
      await h.app.vault.modify(h.file('other.md'), changed);
      h.index.installCommittedContent('other.md', changed);
      return written;
    });
    const result = await editTaskDependencies(h.tasks, { remove: [], add: [h.edge('A', 'B')] });
    expect(result.type).toBe('failed');
    expect(await h.read()).toBe(source);
    expect(await h.app.vault.read(h.file('other.md'))).toBe('- [ ] Other ⛔ 00000000\n');
  });
  it('reserves missing references and new IDs across all files and publishes only the final graph', async () => {
    const h = await setup();
    const publications: string[][][] = [];
    h.index.subscribe(() => publications.push(h.index.list().map((node) => [...node.dependsOn])));
    const result = await editTaskDependencies(h.tasks, h.change);
    expect(result.type).toBe('ok');
    expect(await h.readNote('a.md')).toBe('- [ ] A 🆔 00000001\n');
    expect(await h.readNote('b.md')).toBe('- [ ] B 🆔 00000002 ⛔ 00000001\n');
    expect(await h.read()).toBe('- [ ] C ⛔ 00000000, 00000002\n');
    await flushMicrotasks();
    expect(publications).toEqual([[[], ['00000001'], ['00000000', '00000002']]]);
  });

  it.each([false, true])(
    'compensates a third-note failure with independent edit %s',
    async (external) => {
      const h = await setup();
      const process = h.app.vault.process.bind(h.app.vault);
      let writes = 0;
      vi.spyOn(h.app.vault, 'process').mockImplementation(async (file, transform, options) => {
        if (++writes === 3) {
          if (external) await h.app.vault.modify(h.file('a.md'), '- [ ] External\n');
          throw new Error('injected failure');
        }
        return process(file, transform, options);
      });
      const result = await editTaskDependencies(h.tasks, h.change);
      expect(result).toMatchObject({
        type: external ? 'partial' : 'failed',
        result: { type: 'io-error', contentState: external ? 'unknown' : 'unchanged' },
      });
      if (result.type === 'partial')
        expect(new Set(result.files)).toEqual(new Set(['a.md', 'b.md', 'tasks.md']));
      expect(await h.readNote('a.md')).toBe(external ? '- [ ] External\n' : a);
      expect(await h.readNote('b.md')).toBe(b);
      expect(await h.read()).toBe(c);
    },
  );
});
