import type * as ObsidianModule from 'obsidian';
import { Notice, TFile } from 'obsidian';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  commitCanvasEdit,
  undoCanvasLinks,
  type CanvasEdit,
} from '../src/panels/task-collection/canvasCommands';
import { CanvasGeometry } from '../src/panels/task-collection/canvasGeometry';
import {
  canvasKey,
  projectCanvas,
  type CanvasGraph,
} from '../src/panels/task-collection/canvasProjection';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';
import { canvasLayout, canvasMove, type CanvasSite } from '../src/task-lists/taskCanvasModel';
import { defaultTaskCanvasSettings } from '../src/task-lists/taskCanvasSettings';
import { expectDefined } from './helpers';
import { taskEditPreparationHarness } from './support/taskEditPreparationHarness';

vi.mock('obsidian', async (importOriginal) => ({
  ...(await importOriginal<typeof ObsidianModule>()),
  Notice: vi.fn(),
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

const statuses = DEFAULT_SETTINGS.taskStatuses;
const settings = defaultTaskCanvasSettings();

async function harness(source: string, files?: Record<string, string>) {
  const h = await taskEditPreparationHarness(source, { files: files ?? {} });
  onTestFinished(() => {
    h.index.destroy();
  });
  const task = (title: string) =>
    expectDefined(
      h.index.listNodes().find((entry) => entry.node.title === title),
      title,
    );
  const key = (title: string) => canvasKey(task(title));
  const project = (...names: string[]) =>
    projectCanvas(
      names.length === 0 ? h.index.listNodes() : names.map(task),
      h.service.queries,
      settings,
      { statuses, projectRoots: true },
    );
  const prepend = async () => {
    const result = await h.service.execute({
      type: 'create',
      destination: {
        type: 'explicit',
        destination: { filePath: 'tasks.md', insertion: { type: 'prepend' } },
      },
      markdownBody: 'New',
    });
    expect(result.type).toBe('ok');
    return task('New');
  };
  return { ...h, task, key, project, prepend };
}

function edit(graph: CanvasGraph, key: string, site: CanvasSite, shift = false): CanvasEdit {
  const next = canvasMove(graph.edges, key, site, shift);
  if (next === null) throw new Error('Invalid test drop');
  return { graph, key, site, next, shift };
}

function arrows(graph: CanvasGraph) {
  const slots = canvasLayout([...graph.nodes.keys()], graph.edges, new Map());
  const { connectors } = new CanvasGeometry(slots, graph);
  const title = (key: string) => expectDefined(graph.nodes.get(key)).node.title;
  return connectors.map(({ edge: [a, b], blocked }) => [
    title(a),
    title(b),
    blocked ? 'blocked' : 'ready',
  ]);
}

describe('Canvas projection from the task index', () => {
  it('does not reintroduce filtered pairs of children when the list includes their parent', async () => {
    const h = await harness(
      '- [ ] Parent #work\n  - [ ] Prep #other 🆔 a\n  - [ ] Review #other ⛔ a\n',
    );
    const selected = projectCanvas([h.task('Parent')], h.service.queries, settings, { statuses });
    expect([...selected.nodes.keys()]).toEqual([h.key('Parent')]);
    expect(selected.edges).toEqual([]);
  });

  it('shows unresolved references without inventing an active blocker', async () => {
    const h = await harness('- [x] A 🆔 a\n- [x] B 🆔 a\n- [ ] C ⛔ a\n- [ ] D ⛔ missing\n');
    const graph = h.project();
    for (const title of ['C', 'D']) {
      expect(h.service.queries.dependencySummary(h.task(title).target).activeBlockedByCount).toBe(
        0,
      );
      expect(graph.issues.has(h.key(title))).toBe(true);
      expect(graph.blocked.has(h.key(title))).toBe(false);
    }
  });

  it('updates just the changed prerequisite at a fork and join, including after reopening', async () => {
    const { project, service, task, key } = await harness(
      '- [x] Design 🆔 a\n- [ ] Review 🆔 b\n- [ ] Build ⛔ a\n- [ ] Ship ⛔ a, b\n',
    );
    const toggle = async (name: string) => {
      const result = await service.execute({
        type: 'toggle-completion',
        target: task(name).target,
      });
      expect(result.type).toBe('ok');
    };
    expect(arrows(project())).toEqual([
      ['Design', 'Build', 'ready'],
      ['Design', 'Ship', 'ready'],
      ['Review', 'Ship', 'blocked'],
    ]);
    expect(project().blocked).toEqual(new Set([key('Ship')]));
    await toggle('Review');
    expect(arrows(project())).toEqual([
      ['Design', 'Build', 'ready'],
      ['Design', 'Ship', 'ready'],
      ['Review', 'Ship', 'ready'],
    ]);
    expect(project().blocked.size).toBe(0);
    await toggle('Design');
    expect(arrows(project())).toEqual([
      ['Design', 'Build', 'blocked'],
      ['Design', 'Ship', 'blocked'],
      ['Review', 'Ship', 'ready'],
    ]);
    expect(project().blocked).toEqual(new Set([key('Build'), key('Ship')]));
  });

  it.each([
    [' ', 'blocked'],
    ['/', 'blocked'],
    ['x', 'ready'],
    ['X', 'ready'],
    ['-', 'ready'],
  ])(
    'colors each incoming relation independently for a [%s] target',
    async (symbol, fromActive) => {
      const { project } = await harness(
        '- [ ] Todo 🆔 a\n- [/] Started 🆔 b\n- [x] Done 🆔 c\n- [X] Also done 🆔 d\n- [-] Cancelled 🆔 e\n' +
          `- [${symbol}] Ship ⛔ a, b, c, d, e\n`,
      );
      const expected = [
        ['Todo', 'Ship', fromActive],
        ['Started', 'Ship', fromActive],
        ['Done', 'Ship', 'ready'],
        ['Also done', 'Ship', 'ready'],
        ['Cancelled', 'Ship', 'ready'],
      ];
      expect(arrows(project())).toEqual(expected);
      expect(arrows(project('Ship'))).toEqual(expected);
    },
  );

  it('uses the current meaning of a custom checkbox even if the Markdown has not changed', async () => {
    const { project, catalog, index } = await harness(
      '- [!] Review 🆔 a\n- [ ] Build 🆔 b\n- [ ] Ship ⛔ a, b\n',
    );
    const defaults = catalog.all();
    const configure = (type: 'done' | 'in-progress') => {
      catalog.replace([...defaults, { id: 'custom', symbol: '!', type, defaultForType: false }]);
      index.setStatusCatalog(catalog);
      return arrows(project());
    };
    expect(configure('done')).toEqual([
      ['Review', 'Ship', 'ready'],
      ['Build', 'Ship', 'blocked'],
    ]);
    expect(configure('in-progress')).toEqual([
      ['Review', 'Ship', 'blocked'],
      ['Build', 'Ship', 'blocked'],
    ]);
  });

  it('does not attribute a hidden blocker to the visible completed prerequisite', async () => {
    const { index, service, key } = await harness(
      '- [x] Design 🆔 a\n- [/] Review 🆔 b\n- [ ] Ship ⛔ a, b\n',
    );
    const hidden = expectDefined(statuses.find(({ type }) => type === 'in-progress'));
    const graph = projectCanvas(
      index.listNodes(),
      service.queries,
      { ...settings, hiddenStatuses: [hidden.id] },
      { statuses },
    );
    expect(graph.blocked.has(key('Ship'))).toBe(true);
    expect(graph.issues.has(key('Ship'))).toBe(true);
    expect(arrows(graph)).toEqual([['Design', 'Ship', 'ready']]);
  });

  it('keeps a completed subtask green alongside a missing link and an outside blocker', async () => {
    const { project, key } = await harness(
      '- [ ] Project\n  - [x] Prep 🆔 a\n  - [ ] Ship ⛔ a, b, absent\n',
      { 'other.md': '- [/] Review 🆔 b\n' },
    );
    const graph = project('Project');
    expect(graph.issues.has(key('Ship'))).toBe(true);
    expect(graph.blocked.has(key('Ship'))).toBe(true);
    expect(arrows(graph)).toEqual([
      ['Prep', 'Ship', 'ready'],
      ['Review', 'Ship', 'blocked'],
    ]);
  });

  it('uses detached references for loaded cards and fetches missing prerequisites only once', async () => {
    const { index, project, task, key } = await harness(
      '- [ ] First 🆔 a\n- [ ] Second 🆔 b ⛔ a\n- [ ] Third ⛔ a, b\n',
    );
    const full = vi.spyOn(index, 'dependencies');
    const graph = project();
    expect(graph.edges).toEqual([
      [key('First'), key('Second')],
      [key('First'), key('Third')],
      [key('Second'), key('Third')],
    ]);
    expect(full).not.toHaveBeenCalled();
    const links = index.dependencyLinks(task('Third').target);
    expect(links.blockedBy).toEqual([task('First').target, task('Second').target]);
    expect(Object.isFrozen(links.blockedBy[0]?.ref)).toBe(true);
    expect(project('Third').edges).toHaveLength(3);
    expect(full).toHaveBeenCalledTimes(1);
  });

  it('finds linked descendants in a project root and folds only unlinked children', async () => {
    const { project, key } = await harness(
      '- [ ] Project\n  - [ ] Prep 🆔 a\n    - [ ] Notes\n  - [ ] Other\n    - [ ] Detail\n  - [ ] Ship ⛔ a\n',
    );
    const graph = project('Project', 'Project');
    expect(graph.edges).toEqual([[key('Prep'), key('Ship')]]);
    expect(graph.outside).toEqual(new Set());
    expect(graph.nodes.size).toBe(6);
    expect(graph.children.get(key('Project'))).toEqual([key('Other'), key('Detail')]);
    expect(graph.children.get(key('Prep'))).toEqual([key('Notes')]);
    expect(graph.blocked).toEqual(new Set([key('Ship')]));
    expect(graph.issues.size).toBe(0);
  });

  it('keeps a selected child independent when its parent is outside the collection', async () => {
    const { project, key } = await harness('- [ ] Parent\n  - [ ] Child\n');
    const graph = project('Child');
    expect([...graph.nodes.keys()]).toEqual([key('Child')]);
    expect(graph.children.size).toBe(0);
  });

  it('resolves an outside prerequisite once and warns about a hidden successor', async () => {
    const { project, key } = await harness('- [ ] B 🆔 b ⛔ a, a\n', {
      'other.md': '- [ ] A 🆔 a\n- [ ] C ⛔ b\n',
    });
    const graph = project('B', 'B');
    expect([...graph.nodes.keys()]).toEqual([key('B'), key('A')]);
    expect(graph.outside).toEqual(new Set([key('A')]));
    expect(graph.edges).toEqual([[key('A'), key('B')]]);
    expect(graph.issues).toEqual(new Set([key('B')]));
  });

  it.each(['x', 'X'])(
    'keeps satisfied links visible unless [%s] is explicitly hidden',
    async (symbol) => {
      const { project, key, task, service } = await harness(`- [${symbol}] A 🆔 a\n- [ ] B ⛔ a\n`);
      const visible = project('B');
      expect(visible.edges).toEqual([[key('A'), key('B')]]);
      expect(visible.blocked.size).toBe(0);
      const done = expectDefined(statuses.find(({ symbol }) => symbol === 'x'));
      const filtered = projectCanvas(
        [task('B')],
        service.queries,
        { ...settings, hiddenStatuses: [done.id] },
        { statuses },
      );
      expect(filtered.edges).toEqual([]);
      expect(filtered.issues).toEqual(new Set([key('B')]));
      expect(filtered.blocked.size).toBe(0);
    },
  );

  it('marks duplicate owners, missing references and self references without inventing edges', async () => {
    const { project, key } = await harness(
      '- [ ] A 🆔 id\n- [ ] B 🆔 id\n- [ ] C ⛔ id\n- [ ] D ⛔ absent\n- [ ] E 🆔 e ⛔ e\n',
    );
    const graph = project();
    expect(graph.edges).toEqual([]);
    expect(graph.issues).toEqual(new Set(['A', 'B', 'C', 'D', 'E'].map(key)));
    expect(graph.blocked).toEqual(new Set(['C', 'E'].map(key)));
  });

  it('keeps cyclic edges editable but never repeats the same node', async () => {
    const { project, key } = await harness('- [ ] A 🆔 a ⛔ b\n- [ ] B 🆔 b ⛔ a\n');
    const graph = project('A');
    expect(graph.nodes.size).toBe(2);
    expect(graph.edges).toEqual([
      [key('B'), key('A')],
      [key('A'), key('B')],
    ]);
  });
});

describe('Canvas edits through the task application', () => {
  const chain = '- [ ] A 🆔 a\n- [ ] B 🆔 b ⛔ a\n- [ ] C ⛔ b\n';

  it('cuts a hand-written cycle but rejects undo that would restore it', async () => {
    const h = await harness('- [ ] A 🆔 a ⛔ b\n- [ ] B 🆔 b ⛔ a\n');
    const result = await commitCanvasEdit(
      h.service,
      edit(h.project(), h.key('A'), { kind: 'cut', a: h.key('A'), b: h.key('B') }),
    );
    const fixed = await h.read();
    expect(fixed).toBe('- [ ] A 🆔 a ⛔ b\n- [ ] B 🆔 b\n');
    expect(await undoCanvasLinks(h.service, expectDefined(result?.undo))).toBeNull();
    expect(await h.read()).toBe(fixed);
  });

  it('bridges a gap before nesting, then promotes that child onto the new edge', async () => {
    const h = await harness(`${chain}- [ ] Parent\n`);
    const nested = await commitCanvasEdit(h.service, {
      ...edit(h.project(), h.key('B'), { kind: 'kid' }),
      parent: h.key('Parent'),
    });
    expect(nested?.key).toBe(h.key('B'));
    expect(h.task('B').target.type).toBe('subtask');
    expect(h.task('C').node.dependsOn).toEqual(['a']);
    expect(h.task('B').node.dependsOn).toEqual([]);
    const promoted = await commitCanvasEdit(
      h.service,
      edit(h.project(), h.key('B'), { kind: 'edge', a: h.key('A'), b: h.key('C') }),
    );
    expect(promoted?.key).toBe(h.key('B'));
    expect(h.task('B').target.type).toBe('task');
    expect(h.task('B').node.dependsOn).toEqual(['a']);
    expect(h.task('C').node.dependsOn).toEqual(['b']);
    expect(Notice).not.toHaveBeenCalled();
  });

  it('can promote an unlinked child from a nested row to the shelf', async () => {
    const h = await harness('- [ ] A\n  - [ ] B\n');
    const result = await commitCanvasEdit(
      h.service,
      edit(h.project(), h.key('B'), { kind: 'shelf' }),
    );
    expect(result?.key).toBe(h.key('B'));
    expect(h.task('B').target.type).toBe('task');
  });

  it('uses the captured neighbors after prepending to the same note with a nested blocker', async () => {
    const h = await harness('- [ ] Group\n  - [ ] A 🆔 a\n- [ ] B ⛔ a\n');
    const insertion = edit(h.project(), 'draft', { kind: 'edge', a: h.key('A'), b: h.key('B') });
    const result = await commitCanvasEdit(h.service, { ...insertion, created: await h.prepend() });
    expect(result?.key).toBe(h.key('New'));
    expect(result?.target).toEqual(h.task('New').target);
    expect(h.task('New').node.dependsOn).toEqual(['a']);
    expect(h.task('B').node.dependsOn).toEqual([h.task('New').node.dependencyId]);
    expect(h.task('A').target.type).toBe('subtask');
    expect(Notice).not.toHaveBeenCalled();
  });

  it('returns the confirmed new shelf task for selection', async () => {
    const h = await harness(chain);
    const draft = edit(h.project(), 'draft', { kind: 'shelf' });
    const created = await h.prepend();
    const result = await commitCanvasEdit(h.service, { ...draft, created });
    expect(result?.target).toEqual(created.target);
    expect(Notice).not.toHaveBeenCalled();
  });

  it('does not select a replacement at a newly created shelf address', async () => {
    const h = await harness(chain);
    const draft = edit(h.project(), 'draft', { kind: 'shelf' });
    const created = await h.prepend();
    const changed = (await h.read()).replace('New', 'Replacement');
    await h.app.vault.modify(h.file, changed);
    h.index.installCommittedContent('tasks.md', changed);
    const result = await commitCanvasEdit(h.service, { ...draft, created });
    expect(result).toBeUndefined();
    expect(Notice).toHaveBeenCalledOnce();
  });

  it('does not retarget a saved draft if a neighbor changed during insertion', async () => {
    const h = await harness(chain);
    const insertion = edit(h.project(), 'draft', { kind: 'edge', a: h.key('A'), b: h.key('B') });
    const created = await h.prepend();
    const text = (await h.read()).replace('B 🆔', 'Changed 🆔');
    await h.app.vault.modify(h.file, text);
    h.index.installCommittedContent('tasks.md', text);
    expect(await commitCanvasEdit(h.service, { ...insertion, created })).toBeUndefined();
    expect(await h.read()).toBe(text);
    expect(Notice).toHaveBeenCalledOnce();
  });

  it('refuses partial extraction across a filter, but can cut and undo just one visible edge', async () => {
    const h = await harness(chain);
    const graph = h.project('B');
    expect(
      await commitCanvasEdit(h.service, edit(graph, h.key('B'), { kind: 'shelf' })),
    ).toBeUndefined();
    expect(await h.read()).toBe(chain);
    expect(Notice).toHaveBeenCalledOnce();
    const result = await commitCanvasEdit(
      h.service,
      edit(graph, h.key('A'), { kind: 'cut', a: h.key('A'), b: h.key('B') }),
    );
    expect(await h.read()).toBe('- [ ] A 🆔 a\n- [ ] B 🆔 b\n- [ ] C ⛔ b\n');
    const redo = await undoCanvasLinks(h.service, expectDefined(result?.undo));
    expect(redo?.undo).toBeDefined();
    expect(await h.read()).toBe(chain);
    expect(Notice).toHaveBeenCalledOnce();
  });

  it('rejects Shift insertion when a filtered successor makes an intermediate task look like a leaf', async () => {
    const source = `${chain}- [ ] X 🆔 x\n- [ ] Y ⛔ x\n`;
    const h = await harness(source);
    const graph = h.project('A', 'B', 'X', 'Y');
    const drop = edit(graph, h.key('A'), { kind: 'edge', a: h.key('X'), b: h.key('Y') }, true);
    expect(await commitCanvasEdit(h.service, drop)).toBeUndefined();
    expect(await h.read()).toBe(source);
    expect(h.writes).not.toHaveBeenCalled();
    expect(Notice).toHaveBeenCalledOnce();
  });

  it('attaches a complete Shift suffix at its actual leaf', async () => {
    const h = await harness(`${chain}- [ ] X 🆔 x\n- [ ] Y ⛔ x\n`);
    const drop = edit(
      h.project(),
      h.key('A'),
      { kind: 'edge', a: h.key('X'), b: h.key('Y') },
      true,
    );
    expect(await commitCanvasEdit(h.service, drop)).toBeDefined();
    expect(h.task('Y').node.dependsOn).toEqual([h.task('C').node.dependencyId]);
    expect(h.task('A').node.dependsOn).toEqual(['x']);
    expect(Notice).not.toHaveBeenCalled();
  });

  it('does not silently omit a hidden predecessor of the parallel anchor', async () => {
    const source = '- [ ] A 🆔 a\n- [x] B 🆔 b\n- [ ] C ⛔ a, b\n- [ ] X\n';
    const h = await harness(source);
    const done = expectDefined(statuses.find(({ symbol }) => symbol === 'x'));
    const graph = projectCanvas(
      h.index.listNodes(),
      h.service.queries,
      { ...settings, hiddenStatuses: [done.id] },
      { statuses },
    );
    const drop = edit(graph, h.key('X'), { kind: 'parallel', key: h.key('C') });
    expect(await commitCanvasEdit(h.service, drop)).toBeUndefined();
    expect(await h.read()).toBe(source);
    expect(h.writes).not.toHaveBeenCalled();
    expect(Notice).toHaveBeenCalledOnce();
  });

  it('matches the shifted neighbors of a new parallel task prepended to the note', async () => {
    const h = await harness(chain);
    const draft = edit(h.project(), 'draft', { kind: 'parallel', key: h.key('B') });
    const result = await commitCanvasEdit(h.service, { ...draft, created: await h.prepend() });
    expect(result?.key).toBe(h.key('New'));
    expect(h.task('New').node.dependsOn).toEqual(['a']);
    expect(Notice).not.toHaveBeenCalled();
  });

  it('rebases older undo entries across a second edit and its undo', async () => {
    const h = await harness(chain);
    const cut = edit(h.project(), h.key('B'), { kind: 'cut', a: h.key('B'), b: h.key('C') });
    const first = expectDefined(await commitCanvasEdit(h.service, cut));
    const link = edit(h.project(), h.key('A'), { kind: 'link', a: h.key('A'), b: h.key('C') });
    const second = expectDefined(await commitCanvasEdit(h.service, link));
    const older = expectDefined(second.rebase)(expectDefined(first.undo));
    const inverse = expectDefined(await undoCanvasLinks(h.service, expectDefined(second.undo)));
    const undone = await undoCanvasLinks(h.service, inverse.rebase(older));
    expect(undone?.undo).toBeDefined();
    expect(await h.read()).toBe(chain);
    expect(Notice).not.toHaveBeenCalled();
  });

  it('rechecks successors added by another note after the drag started', async () => {
    const h = await harness(chain, { 'other.md': '- [ ] New\n' });
    const drop = edit(h.project(), h.key('B'), { kind: 'free' });
    const file = h.app.vault.getAbstractFileByPath('other.md');
    if (!(file instanceof TFile)) throw new Error('Missing fixture');
    const changed = '- [ ] New ⛔ b\n';
    await h.app.vault.modify(file, changed);
    h.index.installCommittedContent('other.md', changed);
    expect(await commitCanvasEdit(h.service, drop)).toBeUndefined();
    expect(await h.read()).toBe(chain);
    expect(Notice).toHaveBeenCalledOnce();
  });

  it.each([
    ['extract', 'b'],
    ['shift', 'b'],
    ['parallel', 'a'],
  ] as const)(
    'restores the %s edit if another note adds a successor before publication',
    async (kind, id) => {
      const source = `${chain}- [ ] X 🆔 x\n- [ ] Y ⛔ x\n`;
      const h = await harness(source, { 'other.md': '- [ ] D\n' });
      const graph = h.project();
      const drops = {
        extract: edit(graph, h.key('B'), { kind: 'free' }),
        shift: edit(graph, h.key('A'), { kind: 'edge', a: h.key('X'), b: h.key('Y') }, true),
        parallel: edit(graph, h.key('Y'), { kind: 'parallel', key: h.key('A') }),
      };
      const other = h.app.vault.getAbstractFileByPath('other.md');
      if (!(other instanceof TFile)) throw new Error('Missing fixture');
      const changed = `- [ ] D ⛔ ${id}\n`;
      h.writes.mockImplementationOnce(async (file, transform, options) => {
        const written = await h.process(file, transform, options);
        await h.app.vault.modify(other, changed);
        h.index.installCommittedContent('other.md', changed);
        return written;
      });
      const result = await commitCanvasEdit(h.service, drops[kind]);
      expect(await h.read()).toBe(source);
      expect(await h.app.vault.read(other)).toBe(changed);
      expect(result).toBeUndefined();
      expect(Notice).toHaveBeenCalledOnce();
    },
  );

  it('restores links and reports once when the hierarchy write fails', async () => {
    const original = `${chain}- [ ] Parent\n`;
    const h = await harness(original);
    const drop = { ...edit(h.project(), h.key('B'), { kind: 'kid' }), parent: h.key('Parent') };
    vi.spyOn(h.repository, 'hierarchy').mockResolvedValueOnce({
      type: 'io-error',
      contentState: 'unchanged',
      cause: 'storage',
    });
    expect(await commitCanvasEdit(h.service, drop)).toBeUndefined();
    expect(await h.read()).toBe(original);
    expect(Notice).toHaveBeenCalledOnce();
  });

  it('names affected notes once if an external edit prevents restoration', async () => {
    const h = await harness('- [ ] A 🆔 a\n- [ ] B 🆔 b ⛔ a\n', { 'other.md': '- [ ] C ⛔ b\n' });
    const drop = edit(h.project(), h.key('B'), { kind: 'free' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let first: TFile | undefined;
    h.writes
      .mockImplementationOnce(async (file, transform, options) => {
        first = file;
        return h.process(file, transform, options);
      })
      .mockImplementationOnce(async () => {
        await h.app.vault.modify(expectDefined(first), '- [ ] External\n');
        throw new Error('injected failure');
      });
    expect(await commitCanvasEdit(h.service, drop)).toBeUndefined();
    expect(await h.app.vault.read(expectDefined(first))).toBe('- [ ] External\n');
    expect(Notice).toHaveBeenCalledOnce();
    expect(Notice).toHaveBeenCalledWith(expect.stringContaining('other.md'));
    expect(Notice).toHaveBeenCalledWith(expect.stringContaining('tasks.md'));
  });

  it('rejects nesting into a descendant before touching any link', async () => {
    const source = chain.replace('- [ ] C', '  - [ ] Kid\n- [ ] C');
    const h = await harness(source);
    const drop = { ...edit(h.project(), h.key('B'), { kind: 'kid' }), parent: h.key('Kid') };
    expect(await commitCanvasEdit(h.service, drop)).toBeUndefined();
    expect(h.writes).not.toHaveBeenCalled();
    expect(await h.read()).toBe(source);
    expect(Notice).toHaveBeenCalledOnce();
  });

  it('does not attempt another write when a hierarchy transfer has an uncertain outcome', async () => {
    const h = await harness(`${chain}- [ ] Parent\n`);
    const drop = { ...edit(h.project(), h.key('B'), { kind: 'kid' }), parent: h.key('Parent') };
    vi.spyOn(h.repository, 'hierarchy').mockResolvedValueOnce({
      type: 'partial',
      operation: 'hierarchy',
      recovery: {
        source: h.task('B').target,
        sourcePath: 'tasks.md',
        destinationPath: 'tasks.md',
        state: 'unknown',
        cause: 'io-error',
      },
    });
    expect(await commitCanvasEdit(h.service, drop)).toBeUndefined();
    expect(h.writes.mock.calls).toHaveLength(1);
    expect(Notice).toHaveBeenCalledOnce();
  });
});
