import { Platform, TFile, type CachedMetadata, type TAbstractFile } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, getListViewDefaults } from '../../src/settings/defaults';
import { resolveEffectiveTagGroups } from '../../src/tags/effectiveTagGroups';
import { selectTaskList } from '../../src/task-lists/TaskListSelector';
import { TaskApplicationService } from '../../src/tasks/application/TaskApplicationService';
import * as taskTypes from '../../src/tasks/domain/types';
import { localDate } from '../../src/tasks/domain/validation';
import { TaskIndex } from '../../src/tasks/infrastructure/TaskIndex';
import {
  TaskRefAuthority,
  taskRefContentFingerprint,
} from '../../src/tasks/infrastructure/TaskRefAuthority';
import {
  canonicalStatusCatalog,
  createAppWithFiles,
  flushMicrotasks,
  metadataChangedEmitter,
  seedTaskCache,
  setVaultSource,
  useRealMoment,
} from '../helpers';
import { expectDefined } from './../helpers';

useRealMoment();

function taskCache(line = 0, frontmatter?: Record<string, unknown>): CachedMetadata {
  return {
    listItems: [
      {
        task: ' ',
        parent: -1,
        position: { start: { line }, end: { line } },
      },
    ],
    ...(frontmatter != null ? { frontmatter } : {}),
  } as CachedMetadata;
}

function rootsCache(lines: readonly number[]): CachedMetadata {
  return {
    listItems: lines.map((line) => ({
      task: ' ',
      parent: -1,
      position: { start: { line }, end: { line } },
    })),
  } as CachedMetadata;
}

async function setup(
  files: Record<string, string>,
  refAuthority?: TaskRefAuthority,
): Promise<{
  app: Awaited<ReturnType<typeof createAppWithFiles>>;
  index: TaskIndex;
  fireChanged: (file: TFile, data: string, cache: CachedMetadata) => void;
}> {
  const app = await createAppWithFiles(files);
  for (const path of Object.keys(files))
    seedTaskCache(app, path, [{ task: ' ', parent: -1, line: 0 }]);
  const emitChanged = metadataChangedEmitter(app);
  // These lifecycle fixtures model accepted native events: bytes/stat have changed first.
  // Explicit stale callbacks continue to use metadataChangedEmitter directly.
  const fireChanged = (file: TFile, data: string, cache: CachedMetadata): void => {
    if (app.vault.getAbstractFileByPath(file.path) === file) {
      setVaultSource(app, file.path, data);
    }
    emitChanged(file, data, cache);
  };
  const index = new TaskIndex(app, {
    statusCatalog: canonicalStatusCatalog(),

    ...(refAuthority === undefined ? {} : { refAuthority }),
  });
  return { app, index, fireChanged };
}

function mdFile(app: Awaited<ReturnType<typeof createAppWithFiles>>, path: string): TFile {
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) throw new Error(`missing ${path}`);
  return file;
}

function reconciliationState(index: TaskIndex): {
  readonly generations: readonly string[];
  readonly transitions: readonly string[];
} {
  const internal = index as unknown as {
    fileGenerations_abyssPrivate: ReadonlyMap<string, number>;
    reconciliationTransitions_abyssPrivate: ReadonlyMap<string, unknown>;
  };
  return {
    generations: [...internal.fileGenerations_abyssPrivate.keys()].sort((left, right) =>
      left.localeCompare(right),
    ),
    transitions: [...internal.reconciliationTransitions_abyssPrivate.keys()].sort((left, right) =>
      left.localeCompare(right),
    ),
  };
}

function deferred(): { readonly promise: Promise<void>; readonly release: () => void } {
  let release!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    release = resolvePromise;
  });
  return { promise, release };
}

function blockRead(
  app: Awaited<ReturnType<typeof createAppWithFiles>>,
  path: string,
  staleContent: string,
): { readonly started: Promise<void>; readonly release: () => void } {
  const originalRead = app.vault.cachedRead.bind(app.vault);
  const gate = deferred();
  let markStarted!: () => void;
  const started = new Promise<void>((resolvePromise) => {
    markStarted = resolvePromise;
  });
  let blocked = false;
  app.vault.cachedRead = async (file): Promise<string> => {
    const observedPath = file.path;
    if (observedPath !== path || blocked) return originalRead(file);
    blocked = true;
    markStarted();
    await gate.promise;
    return staleContent;
  };
  return { started, release: gate.release };
}

function captureCreateCallback(
  app: Awaited<ReturnType<typeof createAppWithFiles>>,
): (file: TAbstractFile) => void {
  let captured: ((file: TAbstractFile) => void) | undefined;
  const originalOn = app.vault.on.bind(app.vault) as (
    name: string,
    callback: (...args: unknown[]) => void,
  ) => unknown;
  app.vault.on = ((name: string, callback: (...args: unknown[]) => void) => {
    if (name === 'create') captured = callback;
    return originalOn(name, callback);
  }) as typeof app.vault.on;
  return (file: TAbstractFile): void => {
    if (captured == null) throw new Error('captureCreateCallback: no create handler registered');
    captured(file);
  };
}

describe('TaskIndex lifecycle and events', () => {
  it.each([
    { indent: '  ', column: 2 },
    { indent: '\t', column: 1 },
  ])(
    'indexes sibling tasks with automatic metadata for indent $column',
    async ({ indent, column }) => {
      const path = 'nested.md';
      const lines = ['- [ ] Root', `${indent}- [x] Child`, `${indent}- [ ] Sibling`, '- [ ] Other'];
      const app = await createAppWithFiles({ [path]: lines.join('\n') });
      const cache = expectDefined(app.metadataCache.getCache(path));
      expect(
        cache.listItems?.map((item) => [
          item.parent,
          item.position.start.line,
          item.position.start.col,
        ]),
      ).toEqual([
        [-1, 0, 0],
        [0, 1, column],
        [0, 2, column],
        [-1, 3, 0],
      ]);
      const index = new TaskIndex(app, { statusCatalog: canonicalStatusCatalog() });
      try {
        await index.initialize();
        const tasks = index.list();
        expect(tasks.map((task) => task.title)).toEqual(['Root', 'Other']);
        const root = expectDefined(tasks[0]);
        expect(root.subtasks).toMatchObject([
          { title: 'Child', status: 'done', ref: { relativeLine: 1 } },
          { title: 'Sibling', status: 'open', ref: { relativeLine: 2 } },
        ]);
        expect(root.source.originalBlock).toBe(lines.slice(0, 3).join('\n'));
        expect(tasks[1]?.ref.line).toBe(3);
        expect(tasks[1]?.source.originalBlock).toBe(lines[3]);
      } finally {
        index.destroy();
      }
    },
  );

  it('refreshes complete formatted root and child comment refs after an external file change', async () => {
    const source =
      '- [ ] Root\n\t- 2026-10-07: head\n\t\ttail\n\t\tthird\n\t- [ ] Child\n\t\t- child head\n\t\t\tchild tail\n\t- [ ] Sibling';
    const initial =
      '- [ ] Root\n\t- 2026-10-07: head\n\t  tail\n\t  third\n\t- [ ] Child\n\t\t- child head\n\t\t  child tail\n\t- [ ] Sibling';
    const { app, index, fireChanged } = await setup({ 'tasks.md': initial });
    await index.initialize();
    const previous = expectDefined(index.list()[0]);
    expect(previous.comments[0]?.text).toBe('head\ntail\nthird');
    fireChanged(mdFile(app, 'tasks.md'), source, taskCache());
    const root = expectDefined(index.list()[0]);
    expect(root.ref.revision).not.toBe(previous.ref.revision);
    expect(root.comments).toMatchObject([
      {
        text: 'head\ntail\nthird',
        ref: {
          relativeLine: 1,
          originalMarkdown: '\t- 2026-10-07: head\n\t\ttail\n\t\tthird',
        },
      },
    ]);
    expect(root.subtasks).toMatchObject([
      {
        title: 'Child',
        comments: [
          {
            text: 'child head\nchild tail',
            ref: {
              relativeLine: 1,
              originalMarkdown: '\t\t- child head\n\t\t\tchild tail',
            },
          },
        ],
      },
      { title: 'Sibling', comments: [] },
    ]);
    index.destroy();
  });
  it.each(['metadata', 'fallback'] as const)(
    'indexes exact mixed-marker hierarchy with %s',
    async (mode) => {
      const lines = [
        '- [ ] Dash',
        '  * [x] Child',
        '    2) [ ] Grandchild',
        '* [ ] Star',
        '+ [ ] Plus',
        '1. [ ] Dot',
        '1) [ ] Paren',
        '2. ordinary list',
      ];
      const content = lines.join('\n');
      const app = await createAppWithFiles({ 'markers.md': content });
      if (mode === 'fallback') app.metadataCache.getFileCache = (): null => null;
      else
        seedTaskCache(
          app,
          'markers.md',
          lines.slice(0, 7).map((_, line) => {
            let parent = -1;
            if (line === 1) parent = 0;
            if (line === 2) parent = 1;
            return { task: line === 1 ? 'x' : ' ', parent, line };
          }),
        );
      const index = new TaskIndex(app, { statusCatalog: canonicalStatusCatalog() });
      const fireCreate = captureCreateCallback(app);
      try {
        await index.initialize();
        if (mode === 'fallback') {
          fireCreate(mdFile(app, 'markers.md'));
          await flushMicrotasks();
        }
        const roots = index.list();
        expect(
          roots.map((root) => [root.title, root.source.line, root.source.originalMarkdown]),
        ).toEqual([0, 3, 4, 5, 6].map((line) => [lines[line]?.split('] ')[1], line, lines[line]]));
        expect(roots[0]?.subtasks).toMatchObject([
          {
            title: 'Child',
            status: 'done',
            ref: { relativeLine: 1, originalBlock: `${lines[1]}\n${lines[2]}` },
            subtasks: [{ title: 'Grandchild', ref: { relativeLine: 1, originalBlock: lines[2] } }],
          },
        ]);
      } finally {
        index.destroy();
      }
    },
  );

  it('mints detached initial duplicate refs and preserves them on an unchanged metadata refresh', async () => {
    const authority = new TaskRefAuthority('initial-duplicates');
    const source = '\n- [ ] Same\n- [ ] Same\n- [ ] Unique\n';
    const { app, index, fireChanged } = await setup({ 'tasks.md': source }, authority);
    seedTaskCache(
      app,
      'tasks.md',
      [1, 2, 3].map((line) => ({ task: ' ', parent: -1, line })),
    );
    await index.initialize();
    const roots = index.list({ filePath: 'tasks.md' });

    expect(roots).toHaveLength(3);
    expect(expectDefined(roots[0]).ref.revision).not.toBe(expectDefined(roots[1]).ref.revision);
    expect(expectDefined(roots[2]).ref.revision).toBe(authority.revision('- [ ] Unique'));
    fireChanged(mdFile(app, 'tasks.md'), source, rootsCache([1, 2, 3]));
    await flushMicrotasks(20);
    expect(index.list({ filePath: 'tasks.md' })).toEqual(roots);
    Object.assign(expectDefined(roots[0]).ref, { line: 99 });
    expect(index.list({ filePath: 'tasks.md' })[0]?.ref.line).toBe(1);
    index.destroy();
  });

  it.each([
    '\n- [ ] Same\n- [ ] Same\ntext\n- [ ] Same\n',
    '\n- [ ] Same\ntext\n- [ ] Same\n- [ ] Same\n',
    '\ntext\n- [ ] Same\n',
    '\n- [ ] Same\ntext\n',
    '\ntext\n- [ ] Same\n- [ ] Same\n',
  ])(
    'does not rebind stale duplicate refs after an observed population change (%#)',
    async (current) => {
      const authority = new TaskRefAuthority('changed-duplicates');
      const source = '\n- [ ] Same\ntext\n- [ ] Same\n';
      const { app, index } = await setup({ 'tasks.md': source }, authority);
      seedTaskCache(
        app,
        'tasks.md',
        [1, 3].map((line) => ({ task: ' ', parent: -1, line })),
      );
      await index.initialize();
      const previous = index.list({ filePath: 'tasks.md' });
      index.installCommittedContent('tasks.md', current);
      for (const root of previous)
        expect(['exact', 'rebased']).not.toContain(index.resolve(root.ref).type);
      index.destroy();
    },
  );

  it('resolves each live byte-identical root by exact line and authority revision', async () => {
    const authority = new TaskRefAuthority('live-duplicates');
    const { index } = await setup({ 'tasks.md': '\n- [ ] Same\n- [ ] Same\n' }, authority);
    await index.initialize();
    const roots = index.installCommittedContent('tasks.md', '\n- [ ] Same\n- [ ] Same\n');

    expect(roots).toHaveLength(2);
    for (const task of roots) {
      expect(index.resolve(task.ref)).toMatchObject({ type: 'exact', task });
      expect(index.currentRoot('tasks.md', task.ref.line, task.source.originalBlock)).toEqual(
        task.ref,
      );
      expect(
        index.currentRoot('tasks.md', task.ref.line, task.source.originalBlock, [1, 2]),
      ).toEqual(task.ref);
      for (const changed of [[1], [2], [1, 2, 3], [2, 3]]) {
        expect(
          index.currentRoot('tasks.md', task.ref.line, task.source.originalBlock, changed),
        ).toBeUndefined();
      }
    }
    expect(index.resolve({ ...expectDefined(roots[0]).ref, line: 99 }).type).toBe('ambiguous');
    index.destroy();
  });

  it('refreshes dependency projections after catalog changes, edits, rename and deletion', async () => {
    const { app, index, fireChanged } = await setup({
      'a.md': '- [?] blocker 🆔 a',
      'b.md': '- [ ] dependent ⛔ a',
    });
    await index.initialize();
    const dependent = (): taskTypes.TaskNodeRef => ({
      type: 'task',
      ref: expectDefined(index.list({ filePath: 'b.md' })[0]).ref,
    });
    expect(index.dependencies(dependent()).activeBlockedByCount).toBe(1);
    const catalog = canonicalStatusCatalog();
    catalog.replace([
      ...catalog.all(),
      { id: 'custom', symbol: '?', type: 'cancelled', defaultForType: false },
    ]);
    index.setStatusCatalog(catalog);
    expect(index.dependencies(dependent()).activeBlockedByCount).toBe(0);
    expect(index.list({ filePath: 'a.md' })[0]?.status).toBe('open');
    catalog.replace(catalog.all().filter((rule) => rule.symbol !== '?'));
    expect(index.dependencies(dependent()).activeBlockedByCount).toBe(1);
    fireChanged(mdFile(app, 'a.md'), '- [x] blocker 🆔 a', taskCache());
    expect(index.dependencies(dependent()).activeBlockedByCount).toBe(0);
    fireChanged(mdFile(app, 'a.md'), '- [ ] blocker 🆔 a', taskCache());
    const beforeRename = expectDefined(
      index.listNodes().find((item) => item.node.title === 'blocker'),
    ).target;
    expect(index.dependencies(dependent()).activeBlockedByCount).toBe(1);
    await app.vault.rename(mdFile(app, 'a.md'), 'renamed.md');
    await flushMicrotasks();
    expect(index.dependencies(dependent()).blockedBy[0]).toMatchObject({
      task: { root: { source: { filePath: 'renamed.md' } } },
    });
    expect(index.dependencyEligibility(beforeRename, dependent())).toEqual({
      type: 'rejected',
      reason: 'unavailable',
    });
    await app.fileManager.trashFile(mdFile(app, 'renamed.md'));
    await flushMicrotasks();
    expect(index.dependencies(dependent()).blockedBy).toEqual([
      { type: 'unavailable', dependencyId: 'a', reason: 'missing' },
    ]);
    expect(index.dependencies(dependent()).activeBlockedByCount).toBe(0);
    index.destroy();
    expect(index.listNodes()).toEqual([]);
  });

  it('distinguishes a plugin-owned authority successor and safely applies the intent', async () => {
    const source = '- [ ] alpha\n';
    const candidate = '- [ ] beta\n';
    const authority = new TaskRefAuthority('identity-session');
    const { index } = await setup({ 'task.md': source }, authority);
    await index.initialize();
    const observed = expectDefined(index.list()[0]);
    const successor = authority.successor(observed.ref.revision, candidate.trimEnd());
    if (successor === undefined) throw new Error('missing successor');
    const staged = authority.stage(
      {
        filePath: 'task.md',
        candidateFingerprint: taskRefContentFingerprint(candidate),
        candidateLength: candidate.length,
        expectedRevision: observed.ref.revision,
        roots: [{ line: 0, source: candidate.trimEnd(), revision: successor }],
      },
      observed.ref.revision,
    );
    if (staged.type !== 'staged') throw new Error('missing staged transition');
    authority.commit(staged.token);
    const installed = expectDefined(index.installCommittedContent('task.md', candidate)[0]);
    authority.acknowledge('task.md', candidate);

    expect(authority.evidence(observed.ref.revision)).toMatchObject({ generation: '0' });
    expect(authority.evidence(installed.ref.revision)).toMatchObject({ generation: '1' });
    expect(index.resolve(observed.ref)).toMatchObject({
      type: 'rebased',
      evidence: 'authority-transition',
      previous: { ref: observed.ref },
      current: { ref: installed.ref },
    });

    const edit = vi.fn().mockResolvedValue({
      type: 'committed',
      outcome: { type: 'task', task: installed },
      changed: true,
    });
    const application = new TaskApplicationService(
      index,
      {
        edit,
        hierarchy: vi.fn(),
        editBatch: vi.fn(),
        createDependencySubtask: vi.fn(),
        completeRecurrence: vi.fn(),
        create: vi.fn(),
        move: vi.fn(),
      },
      canonicalStatusCatalog(),
      { today: () => localDate('2026-08-13') },
    );
    await expect(
      application.execute({
        type: 'toggle-completion',
        target: { type: 'task', ref: observed.ref },
      }),
    ).resolves.toMatchObject({ type: 'ok', changed: true });
    expect(edit).toHaveBeenCalledOnce();
    index.destroy();
  });

  it('does not treat an ordinary external edit as authority provenance', async () => {
    const source = '- [ ] alpha\n';
    const candidate = '- [ ] beta\n';
    const authority = new TaskRefAuthority('identity-session');
    const { app, index, fireChanged } = await setup({ 'task.md': source }, authority);
    await index.initialize();
    const observed = expectDefined(index.list()[0]);

    fireChanged(mdFile(app, 'task.md'), candidate, taskCache());
    const current = expectDefined(index.list()[0]);

    expect(authority.evidence(observed.ref.revision)).toMatchObject({ generation: '0' });
    expect(authority.evidence(current.ref.revision)).toMatchObject({ generation: '1' });
    expect(authority.observeTransition('task.md', candidate)).toBeUndefined();
    expect(index.resolve(observed.ref)).toMatchObject({
      type: 'visual',
      stale: observed.ref,
      current: { ref: current.ref, title: 'beta' },
      evidence: 'same-line',
    });
    index.destroy();
  });

  it('installs a committed byte-identical successor and preserves it across line drift', async () => {
    const source = '- [ ] task\n';
    const authority = new TaskRefAuthority('index-session');
    const { app, index, fireChanged } = await setup({ 'task.md': source }, authority);
    await index.initialize();
    const initial = expectDefined(index.list()[0]);
    const rootSource = initial.source.originalBlock;
    const successor = authority.successor(initial.ref.revision, rootSource);
    if (successor === undefined) throw new Error('missing successor');
    const staged = authority.stage(
      {
        filePath: 'task.md',
        candidateFingerprint: taskRefContentFingerprint(source),
        candidateLength: source.length,
        expectedRevision: initial.ref.revision,
        roots: [{ line: 0, source: rootSource, revision: successor }],
      },
      initial.ref.revision,
    );
    if (staged.type !== 'staged') throw new Error('missing transition');
    authority.commit(staged.token);

    const installed = index.installCommittedContent('task.md', source);

    expect(installed[0]?.ref.revision).toBe(successor);
    expect(index.list()[0]?.ref.revision).toBe(successor);
    authority.acknowledge('task.md', source);
    expect(authority.observeTransition('task.md', source)?.roots ?? []).toEqual([]);

    const drifted = `heading\n${source}`;
    await app.vault.modify(mdFile(app, 'task.md'), drifted);
    fireChanged(mdFile(app, 'task.md'), drifted, taskCache(1));
    await flushMicrotasks();

    expect(index.list()[0]?.ref).toMatchObject({ line: 1, revision: successor });
    index.destroy();
  });

  it('keeps duplicate exact source ambiguous after a generated revision', async () => {
    const source = '- [ ] duplicate\n';
    const authority = new TaskRefAuthority('index-session');
    const { app, index, fireChanged } = await setup({ 'task.md': source }, authority);
    await index.initialize();
    const initial = expectDefined(index.list()[0]);
    const rootSource = initial.source.originalBlock;
    const successor = authority.successor(initial.ref.revision, rootSource);
    if (successor === undefined) throw new Error('missing successor');
    const staged = authority.stage(
      {
        filePath: 'task.md',
        candidateFingerprint: taskRefContentFingerprint(source),
        candidateLength: source.length,
        expectedRevision: initial.ref.revision,
        roots: [{ line: 0, source: rootSource, revision: successor }],
      },
      initial.ref.revision,
    );
    if (staged.type !== 'staged') throw new Error('missing transition');
    authority.commit(staged.token);
    index.installCommittedContent('task.md', source);
    authority.acknowledge('task.md', source);

    const duplicated = `${source}${source}`;
    await app.vault.modify(mdFile(app, 'task.md'), duplicated);
    fireChanged(mdFile(app, 'task.md'), duplicated, {
      listItems: [
        { task: ' ', parent: -1, position: { start: { line: 0 }, end: { line: 0 } } },
        { task: ' ', parent: -1, position: { start: { line: 1 }, end: { line: 1 } } },
      ],
    } as CachedMetadata);
    await flushMicrotasks();

    expect(index.resolve({ ...initial.ref, line: 99, revision: successor })).toMatchObject({
      type: 'ambiguous',
      candidates: [{ root: { source: { line: 0 } } }, { root: { source: { line: 1 } } }],
    });
    index.destroy();
  });

  it('advances a known root generation across an external A-to-B-to-A mutation', async () => {
    const sourceA = '- [ ] alpha\n';
    const sourceB = '- [ ] beta\n';
    const authority = new TaskRefAuthority('index-session');
    const { app, index, fireChanged } = await setup({ 'task.md': sourceA }, authority);
    await index.initialize();
    const initialRevision = expectDefined(index.list()[0]).ref.revision;

    fireChanged(mdFile(app, 'task.md'), sourceB, taskCache());
    const intermediateRevision = expectDefined(index.list()[0]).ref.revision;
    fireChanged(mdFile(app, 'task.md'), sourceA, taskCache());
    const restoredRevision = expectDefined(index.list()[0]).ref.revision;

    expect(intermediateRevision).not.toBe(initialRevision);
    expect(restoredRevision).not.toBe(initialRevision);
    expect(restoredRevision).not.toBe(intermediateRevision);
    expect(authority.evidence(initialRevision)).toMatchObject({ generation: '0' });
    expect(authority.evidence(intermediateRevision)).toMatchObject({ generation: '1' });
    expect(authority.evidence(restoredRevision)).toMatchObject({ generation: '2' });
    expect(
      index.resolve({ filePath: 'task.md', line: 0, revision: initialRevision }),
    ).toMatchObject({
      type: 'visual',
      stale: { filePath: 'task.md', line: 0, revision: initialRevision },
      current: { ref: { revision: restoredRevision }, title: 'alpha' },
      evidence: 'same-line',
    });
    index.destroy();
  });

  it('does not identify a deleted then recreated byte-identical root as the original', async () => {
    const source = '- [ ] alpha\n';
    const authority = new TaskRefAuthority('identity-session');
    const { app, index, fireChanged } = await setup({ 'task.md': source }, authority);
    await index.initialize();
    const observed = expectDefined(index.list()[0]);
    const file = mdFile(app, 'task.md');

    fireChanged(file, '', rootsCache([]));
    expect(index.resolve(observed.ref)).toEqual({ type: 'not-found', ref: observed.ref });
    fireChanged(file, source, taskCache());

    const recreated = expectDefined(index.list()[0]);
    expect(recreated.ref.revision).not.toBe(observed.ref.revision);
    expect(index.resolve(observed.ref)).toMatchObject({
      type: 'visual',
      stale: observed.ref,
      current: { ref: recreated.ref, title: 'alpha' },
      evidence: 'same-line',
    });
    index.destroy();
  });

  it('fresh-mints a recreated root while an unrelated sibling survives', async () => {
    const alpha = '- [ ] alpha';
    const sibling = '- [ ] sibling';
    const authority = new TaskRefAuthority('identity-session');
    const { app, index, fireChanged } = await setup(
      { 'task.md': `${alpha}\n${sibling}\n` },
      authority,
    );
    seedTaskCache(app, 'task.md', [
      { task: ' ', parent: -1, line: 0 },
      { task: ' ', parent: -1, line: 1 },
    ]);
    await index.initialize();
    const observedAlpha = expectDefined(index.list()[0]);
    const file = mdFile(app, 'task.md');

    fireChanged(file, `${sibling}\n`, rootsCache([0]));
    fireChanged(file, `${alpha}\n${sibling}\n`, rootsCache([0, 1]));

    const recreatedAlpha = expectDefined(index.list()[0]);
    expect(recreatedAlpha.ref.revision).not.toBe(observedAlpha.ref.revision);
    expect(['exact', 'rebased']).not.toContain(index.resolve(observedAlpha.ref).type);
    index.destroy();
  });

  it('does not identify either stale duplicate after two identical roots collapse to one', async () => {
    const duplicate = '- [ ] duplicate';
    const authority = new TaskRefAuthority('identity-session');
    const { app, index, fireChanged } = await setup(
      { 'task.md': `${duplicate}\n${duplicate}\n` },
      authority,
    );
    seedTaskCache(app, 'task.md', [
      { task: ' ', parent: -1, line: 0 },
      { task: ' ', parent: -1, line: 1 },
    ]);
    await index.initialize();
    const [first, second] = index.list();

    fireChanged(mdFile(app, 'task.md'), `${duplicate}\n`, rootsCache([0]));

    expect(['exact', 'rebased']).not.toContain(index.resolve(expectDefined(first).ref).type);
    expect(['exact', 'rebased']).not.toContain(index.resolve(expectDefined(second).ref).type);
    index.destroy();
  });

  it('does not resolve a different task that replaces the observed stale line', async () => {
    const authority = new TaskRefAuthority('index-session');
    const { app, index, fireChanged } = await setup({ 'task.md': '- [ ] observed\n' }, authority);
    await index.initialize();
    const observed = expectDefined(index.list()[0]);

    fireChanged(mdFile(app, 'task.md'), '- [ ] replacement\n', taskCache());

    expect(index.resolve(observed.ref)).toMatchObject({
      type: 'visual',
      stale: observed.ref,
      current: { title: 'replacement' },
      evidence: 'same-line',
    });
    index.destroy();
  });

  it('rebases a changed root only inside byte-identical neighboring anchors', async () => {
    const initial = ['- [ ] before', '- [ ] observed', '- [ ] after'].join('\n');
    const changed = ['- [ ] before', '- [ ] edited externally', '- [ ] after'].join('\n');
    const authority = new TaskRefAuthority('index-session');
    const { app, index, fireChanged } = await setup({ 'task.md': initial }, authority);
    seedTaskCache(app, 'task.md', [
      { task: ' ', parent: -1, line: 0 },
      { task: ' ', parent: -1, line: 1 },
      { task: ' ', parent: -1, line: 2 },
    ]);
    await index.initialize();
    const observed = expectDefined(index.list()[1]);

    fireChanged(mdFile(app, 'task.md'), changed, {
      listItems: [
        { task: ' ', parent: -1, position: { start: { line: 0 }, end: { line: 0 } } },
        { task: ' ', parent: -1, position: { start: { line: 1 }, end: { line: 1 } } },
        { task: ' ', parent: -1, position: { start: { line: 2 }, end: { line: 2 } } },
      ],
    } as CachedMetadata);

    expect(index.resolve(observed.ref)).toMatchObject({
      type: 'visual',
      stale: observed.ref,
      current: { title: 'edited externally' },
      evidence: 'anchored-range',
    });
    index.destroy();
  });

  it('does not identify a replacement merely because two surrounding anchors survived', async () => {
    const initial = ['- [ ] before', '- [ ] observed', '- [ ] after'].join('\n');
    const replaced = ['- [ ] before', '- [ ] replacement', '- [ ] after'].join('\n');
    const authority = new TaskRefAuthority('identity-session');
    const { app, index, fireChanged } = await setup({ 'task.md': initial }, authority);
    seedTaskCache(app, 'task.md', [
      { task: ' ', parent: -1, line: 0 },
      { task: ' ', parent: -1, line: 1 },
      { task: ' ', parent: -1, line: 2 },
    ]);
    await index.initialize();
    const observed = expectDefined(index.list()[1]);

    fireChanged(mdFile(app, 'task.md'), replaced, rootsCache([0, 1, 2]));

    expect(index.resolve(observed.ref)).toMatchObject({
      type: 'visual',
      stale: observed.ref,
      current: { title: 'replacement' },
      evidence: 'anchored-range',
    });
    index.destroy();
  });

  it('does not positionally identify changed roots that were also swapped', async () => {
    const initial = ['- [ ] before', '- [ ] alpha', '- [ ] beta', '- [ ] after'].join('\n');
    const swappedAndEdited = [
      '- [ ] before',
      '- [ ] beta edited',
      '- [ ] alpha edited',
      '- [ ] after',
    ].join('\n');
    const authority = new TaskRefAuthority('identity-session');
    const { app, index, fireChanged } = await setup({ 'task.md': initial }, authority);
    seedTaskCache(app, 'task.md', [
      { task: ' ', parent: -1, line: 0 },
      { task: ' ', parent: -1, line: 1 },
      { task: ' ', parent: -1, line: 2 },
      { task: ' ', parent: -1, line: 3 },
    ]);
    await index.initialize();
    const alpha = expectDefined(index.list()[1]);
    const beta = expectDefined(index.list()[2]);

    fireChanged(mdFile(app, 'task.md'), swappedAndEdited, rootsCache([0, 1, 2, 3]));

    expect(index.resolve(alpha.ref)).toMatchObject({
      type: 'visual',
      stale: alpha.ref,
      current: { title: 'beta edited' },
      evidence: 'anchored-range',
    });
    expect(index.resolve(beta.ref)).toMatchObject({
      type: 'visual',
      stale: beta.ref,
      current: { title: 'alpha edited' },
      evidence: 'anchored-range',
    });
    index.destroy();
  });

  it('keeps only the current per-file reconciliation transition', async () => {
    const initial = ['- [ ] before', '- [ ] observed', '- [ ] after'].join('\n');
    const second = ['- [ ] before', '- [ ] second', '- [ ] after'].join('\n');
    const third = ['- [ ] before', '- [ ] third', '- [ ] after'].join('\n');
    const authority = new TaskRefAuthority('index-session');
    const { app, index, fireChanged } = await setup({ 'task.md': initial }, authority);
    seedTaskCache(app, 'task.md', [
      { task: ' ', parent: -1, line: 0 },
      { task: ' ', parent: -1, line: 1 },
      { task: ' ', parent: -1, line: 2 },
    ]);
    await index.initialize();
    const observed = expectDefined(index.list()[1]);
    const cache = {
      listItems: [
        { task: ' ', parent: -1, position: { start: { line: 0 }, end: { line: 0 } } },
        { task: ' ', parent: -1, position: { start: { line: 1 }, end: { line: 1 } } },
        { task: ' ', parent: -1, position: { start: { line: 2 }, end: { line: 2 } } },
      ],
    } as CachedMetadata;

    fireChanged(mdFile(app, 'task.md'), second, cache);
    const secondSnapshot = expectDefined(index.list()[1]);
    expect(index.resolve(observed.ref).type).toBe('visual');
    fireChanged(mdFile(app, 'task.md'), third, cache);

    expect(index.resolve(observed.ref)).toMatchObject({ type: 'visual', evidence: 'same-line' });
    expect(index.resolve(secondSnapshot.ref).type).toBe('visual');
    index.destroy();
  });

  it('expires a transition on the next observed file generation even when tasks are unchanged', async () => {
    const initial = ['- [ ] before', '- [ ] observed', '- [ ] after'].join('\n');
    const changed = ['- [ ] before', '- [ ] edited', '- [ ] after'].join('\n');
    const authority = new TaskRefAuthority('index-session');
    const { app, index, fireChanged } = await setup({ 'task.md': initial }, authority);
    seedTaskCache(app, 'task.md', [
      { task: ' ', parent: -1, line: 0 },
      { task: ' ', parent: -1, line: 1 },
      { task: ' ', parent: -1, line: 2 },
    ]);
    await index.initialize();
    const observed = expectDefined(index.list()[1]);
    const cache = {
      listItems: [
        { task: ' ', parent: -1, position: { start: { line: 0 }, end: { line: 0 } } },
        { task: ' ', parent: -1, position: { start: { line: 1 }, end: { line: 1 } } },
        { task: ' ', parent: -1, position: { start: { line: 2 }, end: { line: 2 } } },
      ],
    } as CachedMetadata;

    fireChanged(mdFile(app, 'task.md'), changed, cache);
    expect(index.resolve(observed.ref).type).toBe('visual');
    fireChanged(mdFile(app, 'task.md'), changed, cache);

    expect(index.resolve(observed.ref)).toMatchObject({ type: 'visual', evidence: 'same-line' });
    index.destroy();
  });

  it('lets an event observe staging before commit and keeps post-commit installation idempotent', async () => {
    const source = '- [ ] task\n';
    const candidate = '- [ ] changed\n';
    const authority = new TaskRefAuthority('index-session');
    const { app, index, fireChanged } = await setup({ 'task.md': source }, authority);
    await index.initialize();
    const initial = expectDefined(index.list()[0]);
    const candidateRoot = candidate.trimEnd();
    const successor = authority.successor(initial.ref.revision, candidateRoot);
    if (successor === undefined) throw new Error('missing successor');
    const staged = authority.stage(
      {
        filePath: 'task.md',
        candidateFingerprint: taskRefContentFingerprint(candidate),
        candidateLength: candidate.length,
        expectedRevision: initial.ref.revision,
        roots: [{ line: 0, source: candidateRoot, revision: successor }],
      },
      initial.ref.revision,
    );
    if (staged.type !== 'staged') throw new Error('missing transition token');

    fireChanged(mdFile(app, 'task.md'), candidate, taskCache());
    expect(index.list()[0]?.ref.revision).toBe(successor);
    authority.commit(staged.token);
    expect(index.installCommittedContent('task.md', candidate)[0]?.ref.revision).toBe(successor);
    authority.acknowledge('task.md', candidate);
    expect(authority.observeTransition('task.md', candidate)?.roots ?? []).toEqual([]);
    index.destroy();
  });

  it('does not allocate root authority for a candidate rejected by the canonical codec', async () => {
    const authority = new TaskRefAuthority('rejected-root');
    const revision = vi.spyOn(authority, 'revision');
    const { index } = await setup({ 'task.md': '- [xx] Rejected\n- [ ] Accepted' }, authority);
    try {
      await index.initialize();
      expect(index.list().map((task) => task.title)).toEqual(['Accepted']);
      expect(revision.mock.calls.map(([source]) => source)).toEqual(['- [ ] Accepted']);
    } finally {
      index.destroy();
    }
  });

  it('creates one authority revision for a root with one thousand subtasks', async () => {
    const source = [
      '- [ ] root',
      ...Array.from({ length: 1_000 }, (_, index) => `  - [ ] child ${index}`),
    ].join('\n');
    const authority = new TaskRefAuthority('index-session');
    const revision = vi.spyOn(authority, 'revision');
    const { index } = await setup({ 'task.md': source }, authority);

    const roots = index.snapshotsFromContent('task.md', source);

    expect(roots).toHaveLength(1);
    expect(roots[0]?.subtasks).toHaveLength(1_000);
    expect(revision).toHaveBeenCalledOnce();
    index.destroy();
  });

  it('previews changed content without allocating a successor generation', async () => {
    const authority = new TaskRefAuthority('index-session');
    const { index } = await setup({ 'task.md': '- [ ] alpha\n' }, authority);
    await index.initialize();
    const successor = vi.spyOn(authority, 'successor');

    const first = index.previewContent('task.md', '- [ ] beta\n');
    const second = index.previewContent('task.md', '- [ ] beta\n');

    expect(successor).not.toHaveBeenCalled();
    expect(first[0]?.ref.revision).toBe(second[0]?.ref.revision);
    index.destroy();
  });

  it('holds file lifecycle generations by weak identity', async () => {
    const { index } = await setup({ 'task.md': '- [ ] task' });
    expect(
      (index as unknown as { fileLifecycles_abyssPrivate: unknown }).fileLifecycles_abyssPrivate,
    ).toBeInstanceOf(WeakMap);
    index.destroy();
  });

  it('composes TaskMarkdownCodec directly instead of the legacy root parser', async () => {
    if (!Platform.isDesktop) throw new Error('Source contracts require a desktop test host');
    const { readFileSync } = await import('node:fs');
    const path = await import('node:path');
    const source = readFileSync(
      path.resolve(import.meta.dirname, '../../src/tasks/infrastructure/TaskIndex.ts'),
      'utf8',
    );
    expect(source).toContain('TaskMarkdownCodec');
    expect(source).not.toContain("from '../../parser/TaskParser'");
    expect(source).not.toMatch(/\bparseTask\s*\(/u);
  });

  it('projects complete recursive snapshots directly from lossless task blocks', async () => {
    const content = [
      '> - [/] Parent [[Note|alias]] #root 🔺 🔁 every week 🛫 2026-07-10 📅 2026-07-12 ⏰ 09:30 ⏱️ 1h30m 🆔 parent-id ⛔ dep-1 ^parent',
      '>   - > first description line',
      '>   - > second description line',
      '>   - 2026-07-11: root comment [[Comment]]',
      '>   - [x] Child [docs](https://example.com) #child ⏳ 2026-07-11 ✅ 2026-07-11 🆔 child-id',
      '>     - plain child comment',
      '>     - [ ] Grandchild #deep 🛫 2026-07-09 ⏰ 08:00',
    ].join('\n');
    const { index } = await setup({ 'nested.md': content });

    const root = expectDefined(index.snapshotsFromContent('nested.md', content)[0]);

    expect(root).toMatchObject({
      title: 'Parent 🔗 alias',
      markdownTitle: 'Parent [[Note|alias]]',
      status: 'in-progress',
      statusSymbol: '/',
      priority: 'A',
      planning: {
        start: '2026-07-10',
        due: '2026-07-12',
        time: '09:30',
        duration: 90,
      },
      tags: ['#root'],
      recurrence: 'every week',
      description: 'first description line\nsecond description line',
    });
    expect(root.source.originalMarkdown).toContain('🆔 parent-id ⛔ dep-1 ^parent');
    expect(root.source.originalBlock).toBe(content);
    expect(root.presentation.linkCount).toBe(2);
    expect(root.comments).toMatchObject([
      {
        timestamp: { precision: 'day', value: '2026-07-11', raw: '2026-07-11' },
        text: 'root comment [[Comment]]',
      },
    ]);
    expect(root.subtasks[0]).toMatchObject({
      title: 'Child 🌐 docs',
      markdownTitle: 'Child [docs](https://example.com)',
      status: 'done',
      planning: { scheduled: '2026-07-11' },
      tags: ['#child'],
      comments: [{ text: 'plain child comment' }],
    });
    expect(root.subtasks[0]?.ref.originalBlock).toContain('🆔 child-id');
    expect(root.subtasks[0]?.subtasks[0]).toMatchObject({
      title: 'Grandchild',
      tags: ['#deep'],
      planning: { start: '2026-07-09', time: '08:00' },
    });
    expect(root.subtasks[0]?.comments[0]?.ref.parent).toEqual({
      type: 'subtask',
      ref: root.subtasks[0]?.ref,
    });
    index.destroy();
  });

  it('initially scans markdown files and returns stable vault-path/line ordering', async () => {
    const { index } = await setup({
      'z.md': '- [ ] z',
      'a.md': '- [ ] first\n- [ ] second',
    });
    const app = (
      index as unknown as { app_abyssPrivate: Awaited<ReturnType<typeof createAppWithFiles>> }
    ).app_abyssPrivate;
    seedTaskCache(app, 'a.md', [
      { task: ' ', parent: -1, line: 0 },
      { task: ' ', parent: -1, line: 1 },
    ]);
    const events: unknown[] = [];
    index.subscribe((event) => events.push(event));
    await index.initialize();
    expect(index.list().map((task) => `${task.source.filePath}:${task.source.line}`)).toEqual([
      'a.md:0',
      'a.md:1',
      'z.md:0',
    ]);
    expect(events).toEqual([{ type: 'initialized' }]);
    expect(Object.isFrozen(events[0])).toBe(true);
    index.destroy();
  });

  it('atomically replaces modified files, observes metadata-only changes, and batches refresh events', async () => {
    const { app, index, fireChanged } = await setup({ 'a.md': '- [ ] a', 'b.md': '- [ ] b' });
    await index.initialize();
    const events: Array<{ type: string; files?: readonly string[] }> = [];
    index.subscribe((event) => {
      if (event.type === 'changed') {
        const filePath = event.files[0];
        expect(index.list(filePath === undefined ? {} : { filePath })).toHaveLength(1);
      }
      events.push(event);
    });
    fireChanged(mdFile(app, 'b.md'), '- [ ] b2', taskCache(0, { color: '#bbb' }));
    fireChanged(mdFile(app, 'a.md'), '- [ ] a2', taskCache(0, { color: '#aaa' }));
    await flushMicrotasks();

    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({ type: 'changed', files: ['a.md', 'b.md'] });
    expect(Object.isFrozen(events[0])).toBe(true);
    expect(Object.isFrozen(events[0]?.files)).toBe(true);
    expect(index.list().map((task) => [task.title, task.presentation.noteColor])).toEqual([
      ['a2', '#aaa'],
      ['b2', '#bbb'],
    ]);
    index.destroy();
  });

  it('delivers a change to every subscriber and the reconciled signal when one subscriber throws', async () => {
    const { app, index, fireChanged } = await setup({ 'a.md': '- [ ] a', 'b.md': '- [ ] b' });
    await index.initialize();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('subscriber failed');
    const first = vi.fn();
    const later = vi.fn();
    const reconciled = vi.fn();
    index.subscribe(first);
    index.subscribe(() => {
      throw failure;
    });
    index.subscribe(later);
    index.subscribeReconciled(reconciled);

    fireChanged(mdFile(app, 'a.md'), '- [ ] a2', taskCache(0));
    fireChanged(mdFile(app, 'b.md'), '- [ ] b', taskCache(0, { budget: 140 }));
    await flushMicrotasks();

    const changed = { type: 'changed', files: ['a.md'] };
    expect(first).toHaveBeenCalledExactlyOnceWith(changed);
    expect(later).toHaveBeenCalledExactlyOnceWith(changed);
    expect(reconciled).toHaveBeenCalledExactlyOnceWith(['b.md']);
    index.destroy();
    expect(log).toHaveBeenCalledExactlyOnceWith('[abyss-tasks] task index listener failed', {
      event: 'changed',
      error: failure,
    });
  });

  it('delivers the reconciled signal to every subscriber when one throws', async () => {
    const source = '- [ ] unchanged';
    const { app, index, fireChanged } = await setup({ 'project.md': source });
    await index.initialize();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('subscriber failed');
    const later = vi.fn();
    index.subscribeReconciled(() => {
      throw failure;
    });
    index.subscribeReconciled(later);

    fireChanged(mdFile(app, 'project.md'), source, taskCache(0, { budget: 140 }));
    await flushMicrotasks();

    expect(later).toHaveBeenCalledExactlyOnceWith(['project.md']);
    index.destroy();
    expect(log).toHaveBeenCalledExactlyOnceWith('[abyss-tasks] task index listener failed', {
      event: 'reconciled',
      error: failure,
    });
  });

  it('finishes initialization when an initialized subscriber throws', async () => {
    const { index } = await setup({ 'a.md': '- [ ] a' });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('subscriber failed');
    const later = vi.fn();
    index.subscribe(() => {
      throw failure;
    });
    index.subscribe(later);

    await expect(index.initialize()).resolves.toBeUndefined();

    expect(later).toHaveBeenCalledExactlyOnceWith({ type: 'initialized' });
    expect(index.list({ filePath: 'a.md' }).map(({ title }) => title)).toEqual(['a']);
    index.destroy();
    expect(log).toHaveBeenCalledExactlyOnceWith('[abyss-tasks] task index listener failed', {
      event: 'initialized',
      error: failure,
    });
  });

  it('logs a failure in a scheduled publication instead of dropping it', async () => {
    const { app, index, fireChanged } = await setup({ 'a.md': '- [ ] a' });
    await index.initialize();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('publication failed');
    vi.spyOn(
      index as unknown as { publish_abyssPrivate: (event: unknown) => void },
      'publish_abyssPrivate',
    ).mockImplementation(() => {
      throw failure;
    });

    fireChanged(mdFile(app, 'a.md'), '- [ ] a2', taskCache(0));
    await flushMicrotasks();
    index.destroy();

    expect(log).toHaveBeenCalledExactlyOnceWith(
      '[abyss-tasks] task index publication failed',
      failure,
    );
  });

  it('publishes an accepted metadata observation when task snapshots are unchanged', async () => {
    const source = '- [ ] unchanged';
    const { app, index, fireChanged } = await setup({ 'project.md': source });
    await index.initialize();
    const reconciled: string[][] = [];
    const changes: unknown[] = [];
    const before = index.list({ filePath: 'project.md' });
    index.subscribe((event) => changes.push(event));
    index.subscribeReconciled((files) => reconciled.push([...files]));

    fireChanged(mdFile(app, 'project.md'), source, taskCache(0, { budget: 140 }));
    await flushMicrotasks();

    expect(index.list({ filePath: 'project.md' }).map(({ title }) => title)).toEqual(['unchanged']);
    expect(index.list({ filePath: 'project.md' })).toEqual(before);
    expect(changes).toEqual([]);
    expect(reconciled).toEqual([['project.md']]);
    index.destroy();
  });

  it('publishes reissued refs as a change even when task content stays equal', async () => {
    const source = '- [ ] Same\n';
    const authority = new TaskRefAuthority('reissued-reference');
    const { app, index, fireChanged } = await setup({ 'task.md': source }, authority);
    try {
      await index.initialize();
      const prior = expectDefined(index.list()[0]);
      const revision = authority.mintRevision(prior.source.originalBlock);
      const staged = authority.stage(
        {
          filePath: 'task.md',
          candidateFingerprint: taskRefContentFingerprint(source),
          candidateLength: source.length,
          expectedRevision: prior.ref.revision,
          roots: [{ line: 0, source: prior.source.originalBlock, revision }],
        },
        prior.ref.revision,
      );
      expect(staged.type).toBe('staged');
      const events: unknown[] = [];
      index.subscribe((event) => events.push(event));

      fireChanged(mdFile(app, 'task.md'), source, taskCache());
      await flushMicrotasks();

      expect(index.list()[0]?.ref.revision).toBe(revision);
      expect(index.list()[0]?.source).toEqual(prior.source);
      expect(index.resolve(prior.ref).type).not.toBe('exact');
      expect(events).toEqual([{ type: 'changed', files: ['task.md'] }]);
    } finally {
      index.destroy();
    }
  });

  it('publishes an accepted metadata observation for an empty markdown note', async () => {
    const source = '---\nstatus: active\n---\n';
    const { app, index, fireChanged } = await setup({ 'empty.md': source });
    await index.initialize();
    const reconciled: string[][] = [];
    index.subscribeReconciled((files) => reconciled.push([...files]));

    fireChanged(mdFile(app, 'empty.md'), source, {
      frontmatter: { status: 'active', budget: 140 },
      listItems: [],
    });
    await flushMicrotasks();

    expect(index.list({ filePath: 'empty.md' })).toEqual([]);
    expect(reconciled).toEqual([['empty.md']]);
    index.destroy();
  });

  it('handles create, rename with oldPath, and delete after applying each change', async () => {
    const { app, index } = await setup({ 'old.md': '- [ ] old' });
    seedTaskCache(app, 'old.md', [{ line: 0, parent: -1, task: ' ' }], {
      color: '#bada55',
      textColor: '#222',
      icon: 'book',
    });
    await index.initialize();
    const events: unknown[] = [];
    index.subscribe((event) => events.push(event));

    const created = await app.vault.create('created.md', '- [ ] created');
    expect(index.list({ filePath: 'created.md' })).toHaveLength(1);
    await flushMicrotasks();
    expect(index.list({ filePath: 'created.md' })).toHaveLength(1);

    await app.vault.rename(mdFile(app, 'old.md'), 'new.md');
    await flushMicrotasks();
    expect(index.list({ filePath: 'old.md' })).toEqual([]);
    expect(index.list({ filePath: 'new.md' }).map((task) => task.presentation)).toEqual([
      { linkCount: 0, noteColor: '#bada55', noteTextColor: '#222', noteIcon: 'book' },
    ]);

    await app.fileManager.trashFile(created);
    await flushMicrotasks();
    expect(index.list({ filePath: 'created.md' })).toEqual([]);
    expect(events).toContainEqual({ type: 'renamed', oldPath: 'old.md', newPath: 'new.md' });
    expect(events).toContainEqual({ type: 'deleted', path: 'created.md' });
    index.destroy();
  });

  it('bounds reconciliation maps to live paths across rename, delete, and destroy', async () => {
    const authority = new TaskRefAuthority('lifecycle-session');
    const { app, index } = await setup({ 'old.md': '- [ ] old' }, authority);
    await index.initialize();
    const initialRevision = expectDefined(index.list()[0]).ref.revision;
    expect(reconciliationState(index)).toEqual({
      generations: ['old.md'],
      transitions: ['old.md'],
    });

    await app.vault.rename(mdFile(app, 'old.md'), 'new.md');
    const renamedRevision = expectDefined(index.list()[0]).ref.revision;
    expect(renamedRevision).not.toBe(initialRevision);
    expect(reconciliationState(index)).toEqual({
      generations: ['new.md'],
      transitions: ['new.md'],
    });

    await app.fileManager.trashFile(mdFile(app, 'new.md'));
    expect(reconciliationState(index)).toEqual({ generations: [], transitions: [] });

    index.destroy();
    expect(reconciliationState(index)).toEqual({ generations: [], transitions: [] });
  });

  it('clears pending authority state when the owning index is destroyed', async () => {
    const source = '- [ ] old\n';
    const candidate = '- [ ] changed\n';
    const authority = new TaskRefAuthority('lifecycle-session');
    const { index } = await setup({ 'task.md': source }, authority);
    await index.initialize();
    const observed = expectDefined(index.list()[0]);
    const successor = authority.successor(observed.ref.revision, candidate.trimEnd());
    if (successor === undefined) throw new Error('missing successor');
    const staged = authority.stage(
      {
        filePath: 'task.md',
        candidateFingerprint: taskRefContentFingerprint(candidate),
        candidateLength: candidate.length,
        expectedRevision: observed.ref.revision,
        roots: [{ line: 0, source: candidate.trimEnd(), revision: successor }],
      },
      observed.ref.revision,
    );
    if (staged.type !== 'staged') throw new Error('missing staged transition');
    authority.commit(staged.token);

    index.destroy();

    expect(authority.observeTransition('task.md', candidate)).toBeUndefined();
  });

  it('unsubscribe and destroy dispose listeners and pending notifications', async () => {
    const { app, index, fireChanged } = await setup({ 'a.md': '- [ ] a' });
    await index.initialize();
    let calls = 0;
    const off = index.subscribe(() => calls++);
    off();
    fireChanged(mdFile(app, 'a.md'), '- [ ] changed', taskCache());
    await flushMicrotasks();
    expect(calls).toBe(0);

    index.destroy();
    index.destroy();
    app.metadataCache.trigger('changed', mdFile(app, 'a.md'), '- [ ] later', taskCache());
    await flushMicrotasks();
    expect(index.list()).toEqual([]);
  });

  it('destroy prevents an in-flight initial read from repopulating the index', async () => {
    const { app, index } = await setup({ 'a.md': '- [ ] a' });
    const cachedRead = app.vault.cachedRead.bind(app.vault);
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    app.vault.cachedRead = async (file): Promise<string> => {
      await blocked;
      return cachedRead(file);
    };
    const events: unknown[] = [];
    index.subscribe((event) => events.push(event));
    const initializing = index.initialize();
    index.destroy();
    release();
    await initializing;
    expect(index.list()).toEqual([]);
    expect(events).toEqual([]);
  });

  it('indexes a file created while the initial scan is blocked', async () => {
    const { app, index } = await setup({ 'blocked.md': '- [ ] initial' });
    const read = blockRead(app, 'blocked.md', '- [ ] initial');
    const events: unknown[] = [];
    index.subscribe((event) => events.push(event));

    const initializing = index.initialize();
    await read.started;
    await app.vault.create('created.md', '- [ ] created');
    read.release();
    await initializing;

    expect(index.list().map((task) => task.title)).toEqual(['initial', 'created']);
    expect(events).toEqual([{ type: 'initialized' }]);
    index.destroy();
  });

  it('fallback creation indexes nested tasks once under their root parent', async () => {
    const content = ['- [ ] parent', '  - [ ] child', '    - [ ] grandchild', '- [ ] sibling'].join(
      '\n',
    );
    const app = await createAppWithFiles({ 'created.md': content });
    app.metadataCache.getFileCache = (): null => null;
    const index = new TaskIndex(app, {
      statusCatalog: canonicalStatusCatalog(),
    });
    const fireCreate = captureCreateCallback(app);
    await index.initialize();
    const file = mdFile(app, 'created.md');

    fireCreate(file);
    await flushMicrotasks();

    const tasks = index.list();
    expect(tasks.map((task) => task.title)).toEqual(['parent', 'sibling']);
    expect(tasks[0]?.subtasks.map((task) => task.title)).toEqual(['child']);
    expect(tasks[0]?.subtasks[0]?.subtasks.map((task) => task.title)).toEqual(['grandchild']);
    index.destroy();
  });

  it('fallback creation leaves an unclosed quoted fence before indexing plain tasks', async () => {
    const content = [
      '> [!example] Fenced tasks',
      '> ```md',
      '> - [ ] hidden quoted example',
      '- [ ] visible plain',
    ].join('\n');
    const app = await createAppWithFiles({ 'created.md': content });
    app.metadataCache.getFileCache = (): null => null;
    const index = new TaskIndex(app, {
      statusCatalog: canonicalStatusCatalog(),
    });
    const fireCreate = captureCreateCallback(app);
    await index.initialize();

    fireCreate(mdFile(app, 'created.md'));
    await flushMicrotasks();

    expect(index.list().map((task) => task.title)).toEqual(['visible plain']);
    index.destroy();
  });

  it('fallback creation keeps an indented task after a closed quoted fence as a root', async () => {
    const content = [
      '- [ ] parent',
      '> ```md',
      '> code example',
      '> ```',
      '  - [ ] after boundary',
    ].join('\n');
    const app = await createAppWithFiles({ 'created.md': content });
    app.metadataCache.getFileCache = (): null => null;
    const index = new TaskIndex(app, {
      statusCatalog: canonicalStatusCatalog(),
    });
    const fireCreate = captureCreateCallback(app);
    await index.initialize();

    fireCreate(mdFile(app, 'created.md'));
    await flushMicrotasks();

    const tasks = index.list();
    expect(tasks.map((task) => task.title)).toEqual(['parent', 'after boundary']);
    expect(tasks[0]?.subtasks).toEqual([]);
    index.destroy();
  });

  it('fallback creation treats a same-depth root fence as a non-list boundary', async () => {
    const content = ['- [ ] parent', '```md', 'code example', '```', '  - [ ] after boundary'].join(
      '\n',
    );
    const app = await createAppWithFiles({ 'created.md': content });
    app.metadataCache.getFileCache = (): null => null;
    const index = new TaskIndex(app, {
      statusCatalog: canonicalStatusCatalog(),
    });
    const fireCreate = captureCreateCallback(app);
    await index.initialize();

    fireCreate(mdFile(app, 'created.md'));
    await flushMicrotasks();

    const tasks = index.list();
    expect(tasks.map((task) => task.title)).toEqual(['parent', 'after boundary']);
    expect(tasks[0]?.subtasks).toEqual([]);
    index.destroy();
  });

  it('fallback creation preserves hierarchy across a list-indented fence', async () => {
    const content = [
      '- [ ] parent',
      '  ```md',
      '  code example',
      '  ```',
      '  - [ ] child after fence',
    ].join('\n');
    const app = await createAppWithFiles({ 'created.md': content });
    app.metadataCache.getFileCache = (): null => null;
    const index = new TaskIndex(app, {
      statusCatalog: canonicalStatusCatalog(),
    });
    const fireCreate = captureCreateCallback(app);
    await index.initialize();

    fireCreate(mdFile(app, 'created.md'));
    await flushMicrotasks();

    const tasks = index.list();
    expect(tasks.map((task) => task.title)).toEqual(['parent']);
    expect(tasks[0]?.subtasks.map((task) => task.title)).toEqual(['child after fence']);
    index.destroy();
  });

  it('keeps a metadata modification that arrives during a blocked initial read', async () => {
    const { app, index, fireChanged } = await setup({ 'blocked.md': '- [ ] stale' });
    const read = blockRead(app, 'blocked.md', '- [ ] stale');

    const initializing = index.initialize();
    await read.started;
    fireChanged(mdFile(app, 'blocked.md'), '- [ ] current', taskCache());
    read.release();
    await initializing;

    expect(index.list().map((task) => task.title)).toEqual(['current']);
    index.destroy();
  });

  it('discovers visible and %% tasks from source when cache only lists the visible task', async () => {
    const content = ['- [ ] visible', '', '%%', '# Tasks', '', '- [ ] hidden', '%%', ''].join('\n');
    const { app, index, fireChanged } = await setup({ 'mixed.md': content });

    await index.initialize();
    expect(index.list().map((task) => task.title)).toEqual(['visible', 'hidden']);

    fireChanged(mdFile(app, 'mixed.md'), content, rootsCache([0]));
    expect(index.list().map((task) => task.title)).toEqual(['visible', 'hidden']);
    index.destroy();
  });

  it('uses source candidates to reject cached task examples in frontmatter and fences', async () => {
    const content = [
      '---',
      'example: "- [ ] frontmatter fake"',
      '---',
      '```md',
      '- [ ] fenced fake',
      '```',
      '- [ ] real',
    ].join('\n');
    const app = await createAppWithFiles({ 'examples.md': content });
    seedTaskCache(app, 'examples.md', [
      { task: ' ', parent: -1, line: 1 },
      { task: ' ', parent: -1, line: 4 },
      { task: ' ', parent: -1, line: 6 },
    ]);
    const index = new TaskIndex(app, {
      statusCatalog: canonicalStatusCatalog(),
    });

    await index.initialize();

    expect(index.list().map((task) => task.title)).toEqual(['real']);
    index.destroy();
  });

  it.each([
    {
      name: 'a fence marker with a non-whitespace suffix',
      content: ['```md', '```example', '# Tasks', '- [ ] fenced fake', '```', '- [ ] real'].join(
        '\n',
      ),
      cachedLines: [3, 5],
    },
    {
      name: 'leaving a blockquote fence container',
      content: ['> ```md', '> - [ ] fenced fake', '# Tasks', '- [ ] real'].join('\n'),
      cachedLines: [1, 3],
    },
  ])('uses valid container-aware boundaries for $name', async ({ content, cachedLines }) => {
    const app = await createAppWithFiles({ 'boundaries.md': content });
    seedTaskCache(
      app,
      'boundaries.md',
      cachedLines.map((line) => ({ task: ' ', parent: -1, line })),
    );
    const index = new TaskIndex(app, {
      statusCatalog: canonicalStatusCatalog(),
    });

    await index.initialize();

    expect(index.list().map((task) => task.title)).toEqual(['real']);
    index.destroy();
  });

  it('indexes a real task after a CRLF closing fence during initialization', async () => {
    const path = 'crlf-boundaries.md';
    const content = '```md\r\n- [ ] fenced fake\r\n```\r\n- [ ] real\r\n';
    const app = await createAppWithFiles({ [path]: content });
    seedTaskCache(app, path, [
      { task: ' ', parent: -1, line: 1 },
      { task: ' ', parent: -1, line: 3 },
    ]);
    const index = new TaskIndex(app, {
      statusCatalog: canonicalStatusCatalog(),
    });

    await index.initialize();

    expect(index.list().map((task) => task.title)).toEqual(['real']);
    index.destroy();
  });

  it('indexes a real task after a CRLF closing fence in committed content', async () => {
    const path = 'crlf-boundaries.md';
    const app = await createAppWithFiles({ [path]: '- [ ] Before\r\n' });
    const index = new TaskIndex(app, {
      statusCatalog: canonicalStatusCatalog(),
    });
    await index.initialize();

    const installed = index.installCommittedContent(
      path,
      '```md\r\n- [ ] fenced fake\r\n```\r\n- [ ] real\r\n',
    );

    expect(installed.map((task) => task.title)).toEqual(['real']);
    expect(index.list().map((task) => task.title)).toEqual(['real']);
    index.destroy();
  });

  it('publishes a committed insertion after leaving a blockquote fence container', async () => {
    const path = 'boundaries.md';
    const original = '> ```md\n> example\n# Tasks\n- [ ] Old\n';
    const committed = '> ```md\n> example\n# Tasks\n- [ ] New\n- [ ] Old\n';
    const app = await createAppWithFiles({ [path]: original });
    const index = new TaskIndex(app, {
      statusCatalog: canonicalStatusCatalog(),
    });
    await index.initialize();

    const installed = index.installCommittedContent(path, committed);

    expect(installed.map((task) => task.title)).toEqual(['New', 'Old']);
    expect(index.list().map((task) => task.title)).toEqual(['New', 'Old']);
    index.destroy();
  });

  it('keeps a committed insertion that arrives during a blocked initial read', async () => {
    const path = 'boundaries.md';
    const original = '> ```md\n> example\n# Tasks\n- [ ] Old\n';
    const committed = '> ```md\n> example\n# Tasks\n- [ ] New\n- [ ] Old\n';
    const { app, index } = await setup({ [path]: original });
    const read = blockRead(app, path, original);

    const initializing = index.initialize();
    await read.started;
    index.installCommittedContent(path, committed);
    expect(index.list().map((task) => task.title)).toEqual(['New', 'Old']);
    read.release();
    await initializing;

    expect(index.list().map((task) => task.title)).toEqual(['New', 'Old']);
    index.destroy();
  });

  it('keeps a delete that arrives during a blocked initial read', async () => {
    const { app, index } = await setup({ 'blocked.md': '- [ ] stale' });
    const read = blockRead(app, 'blocked.md', '- [ ] stale');

    const initializing = index.initialize();
    await read.started;
    await app.fileManager.trashFile(mdFile(app, 'blocked.md'));
    read.release();
    await initializing;

    expect(index.list()).toEqual([]);
    index.destroy();
  });

  it('keeps a markdown-to-non-markdown rename during a blocked initial read', async () => {
    const { app, index } = await setup({ 'blocked.md': '- [ ] stale' });
    const read = blockRead(app, 'blocked.md', '- [ ] stale');

    const initializing = index.initialize();
    await read.started;
    await app.vault.rename(mdFile(app, 'blocked.md'), 'blocked.txt');
    read.release();
    await initializing;

    expect(index.list()).toEqual([]);
    index.destroy();
  });

  it('indexes the new path after a markdown rename during a blocked initial read', async () => {
    const { app, index } = await setup({ 'blocked.md': '- [ ] renamed task' });
    const read = blockRead(app, 'blocked.md', '- [ ] renamed task');

    const initializing = index.initialize();
    await read.started;
    await app.vault.rename(mdFile(app, 'blocked.md'), 'renamed.md');
    read.release();
    await initializing;

    expect(index.list().map((task) => [task.source.filePath, task.title])).toEqual([
      ['renamed.md', 'renamed task'],
    ]);
    index.destroy();
  });

  it('invalidates a create read after newer metadata and transfers the current snapshot on rename', async () => {
    const { app, index, fireChanged } = await setup({ 'created.md': '- [ ] initial' });
    const fireCreate = captureCreateCallback(app);
    await index.initialize();
    const read = blockRead(app, 'created.md', '- [ ] stale create');
    const events: unknown[] = [];
    index.subscribe((event) => events.push(event));

    const created = mdFile(app, 'created.md');
    fireCreate(created);
    await read.started;
    fireChanged(created, '- [ ] current metadata', taskCache());
    expect(index.list().map((task) => task.title)).toEqual(['current metadata']);
    await app.vault.rename(created, 'renamed.md');
    expect(index.list().map((task) => task.title)).toEqual(['current metadata']);
    read.release();
    await flushMicrotasks();

    expect(index.list().map((task) => [task.source.filePath, task.title])).toEqual([
      ['renamed.md', 'current metadata'],
    ]);
    expect(events.filter((event) => (event as { type: string }).type === 'renamed')).toEqual([
      { type: 'renamed', oldPath: 'created.md', newPath: 'renamed.md' },
    ]);
    expect(events).not.toContainEqual({ type: 'changed', files: ['renamed.md'] });
    index.destroy();
  });

  it('invalidates a create read when the file is deleted', async () => {
    const { app, index } = await setup({ 'created.md': '- [ ] indexed' });
    const fireCreate = captureCreateCallback(app);
    await index.initialize();
    const read = blockRead(app, 'created.md', '- [ ] stale create');

    const created = mdFile(app, 'created.md');
    fireCreate(created);
    await read.started;
    await app.fileManager.trashFile(created);
    read.release();
    await flushMicrotasks();

    expect(index.list()).toEqual([]);
    index.destroy();
  });

  it('ignores stale metadata after delete without publishing changed after deleted', async () => {
    const { app, index, fireChanged } = await setup({ 'deleted.md': '- [ ] current' });
    await index.initialize();
    const file = mdFile(app, 'deleted.md');
    const events: unknown[] = [];
    index.subscribe((event) => events.push(event));

    await app.fileManager.trashFile(file);
    fireChanged(file, '- [ ] stale metadata', taskCache());
    await flushMicrotasks();

    expect(index.list()).toEqual([]);
    expect(events).toEqual([{ type: 'deleted', path: 'deleted.md' }]);
    index.destroy();
  });

  it('keeps renamed dated notes unscheduled', async () => {
    const { app, index } = await setup({ '2026-07-01.md': '- [ ] daily task' });
    await index.initialize();

    await app.vault.rename(mdFile(app, '2026-07-01.md'), '2026-07-02.md');

    expect(index.list()[0]?.planning).toEqual({});
    expect(index.forCalendarProjection([localDate('2026-07-02')]).materialized).toEqual([]);
    index.destroy();
  });

  it('removes tasks and publishes rename when markdown becomes non-markdown', async () => {
    const { app, index } = await setup({ 'task.md': '- [ ] task' });
    await index.initialize();
    const events: unknown[] = [];
    index.subscribe((event) => events.push(event));

    await app.vault.rename(mdFile(app, 'task.md'), 'task.txt');

    expect(index.list()).toEqual([]);
    expect(events).toEqual([{ type: 'renamed', oldPath: 'task.md', newPath: 'task.txt' }]);
    index.destroy();
  });

  it('safely indexes content when a non-markdown file becomes markdown', async () => {
    const { app, index } = await setup({ 'task.txt': '- [ ] newly markdown' });
    await index.initialize();
    const file = app.vault.getAbstractFileByPath('task.txt');
    if (!(file instanceof TFile)) throw new Error('missing task.txt');
    const events: unknown[] = [];
    index.subscribe((event) => events.push(event));

    await app.vault.rename(file, 'task.md');
    await flushMicrotasks();

    expect(index.list().map((task) => [task.source.filePath, task.title])).toEqual([
      ['task.md', 'newly markdown'],
    ]);
    expect(events).toEqual([{ type: 'renamed', oldPath: 'task.txt', newPath: 'task.md' }]);
    index.destroy();
  });

  it('fallback rename preserves quoted task hierarchy without duplicate roots', async () => {
    const content = [
      '> [!todo] Tasks',
      '> - [ ] quoted parent',
      '>   - [ ] quoted child',
      '> - [ ] quoted sibling',
    ].join('\n');
    const { app, index } = await setup({ 'callout.txt': content });
    await index.initialize();
    const file = app.vault.getAbstractFileByPath('callout.txt');
    if (!(file instanceof TFile)) throw new Error('missing callout.txt');

    await app.vault.rename(file, 'callout.md');
    await flushMicrotasks();

    const tasks = index.list();
    expect(tasks.map((task) => task.title)).toEqual(['quoted parent', 'quoted sibling']);
    expect(tasks[0]?.subtasks.map((task) => task.title)).toEqual(['quoted child']);
    index.destroy();
  });

  it('fallback rename does not close an outer fence from a deeper quote container', async () => {
    const content = [
      '> [!example] Fenced tasks',
      '> ```md',
      '> > ```',
      '> > - [ ] hidden deeper example',
      '> - [ ] hidden outer example',
      '> ```',
      '- [ ] visible root',
    ].join('\n');
    const app = await createAppWithFiles({ 'examples.txt': content });
    app.metadataCache.getFileCache = (): null => null;
    const index = new TaskIndex(app, {
      statusCatalog: canonicalStatusCatalog(),
    });
    await index.initialize();
    const file = app.vault.getAbstractFileByPath('examples.txt');
    if (!(file instanceof TFile)) throw new Error('missing examples.txt');

    await app.vault.rename(file, 'examples.md');
    await flushMicrotasks();

    expect(index.list().map((task) => task.title)).toEqual(['visible root']);
    index.destroy();
  });

  it('fallback rename keeps an indented task after a closed quoted fence as a root', async () => {
    const content = [
      '- [ ] parent',
      '> ~~~md',
      '> callout code example',
      '> ~~~',
      '  - [ ] after boundary',
    ].join('\n');
    const app = await createAppWithFiles({ 'examples.txt': content });
    app.metadataCache.getFileCache = (): null => null;
    const index = new TaskIndex(app, {
      statusCatalog: canonicalStatusCatalog(),
    });
    await index.initialize();
    const file = app.vault.getAbstractFileByPath('examples.txt');
    if (!(file instanceof TFile)) throw new Error('missing examples.txt');

    await app.vault.rename(file, 'examples.md');
    await flushMicrotasks();

    const tasks = index.list();
    expect(tasks.map((task) => task.title)).toEqual(['parent', 'after boundary']);
    expect(tasks[0]?.subtasks).toEqual([]);
    index.destroy();
  });

  it('fallback rename treats a same-depth quoted fence as a non-list boundary', async () => {
    const content = [
      '> - [ ] parent',
      '> ~~~md',
      '> code example',
      '> ~~~',
      '>   - [ ] after boundary',
    ].join('\n');
    const app = await createAppWithFiles({ 'examples.txt': content });
    app.metadataCache.getFileCache = (): null => null;
    const index = new TaskIndex(app, {
      statusCatalog: canonicalStatusCatalog(),
    });
    await index.initialize();
    const file = app.vault.getAbstractFileByPath('examples.txt');
    if (!(file instanceof TFile)) throw new Error('missing examples.txt');

    await app.vault.rename(file, 'examples.md');
    await flushMicrotasks();

    const tasks = index.list();
    expect(tasks.map((task) => task.title)).toEqual(['parent', 'after boundary']);
    expect(tasks[0]?.subtasks).toEqual([]);
    index.destroy();
  });

  it('fallback hierarchy does not cross quote-container boundaries', async () => {
    const content = [
      '- [ ] plain parent',
      '> - [ ] quoted boundary',
      '  - [ ] plain after boundary',
    ].join('\n');
    const { app, index } = await setup({ 'boundaries.txt': content });
    await index.initialize();
    const file = app.vault.getAbstractFileByPath('boundaries.txt');
    if (!(file instanceof TFile)) throw new Error('missing boundaries.txt');

    await app.vault.rename(file, 'boundaries.md');
    await flushMicrotasks();

    expect(index.list().map((task) => task.title)).toEqual([
      'plain parent',
      'quoted boundary',
      'plain after boundary',
    ]);
    index.destroy();
  });

  it('replaces recurrence-owner sources atomically with the owning file snapshot', async () => {
    const initial = ['- [ ] root', '  - [ ] repeating 🔁 every day 📅 2026-08-01'].join('\n');
    const { app, index, fireChanged } = await setup({ 'owners.md': initial });
    await index.initialize();

    expect(
      index
        .forCalendarProjection([localDate('2026-08-08')])
        .recurringSources.map(({ node }) => node.title),
    ).toEqual(['repeating']);

    const replacement = ['- [ ] root', '  - [ ] no longer repeating 📅 2026-08-08'].join('\n');
    fireChanged(mdFile(app, 'owners.md'), replacement, taskCache());

    const projection = index.forCalendarProjection([localDate('2026-08-08')]);
    expect(projection.recurringSources).toEqual([]);
    expect(projection.materialized.map(({ node }) => node.title)).toEqual(['no longer repeating']);
    index.destroy();
  });

  it('relocates and deletes flattened recurrence-owner sources with their file', async () => {
    const content = '- [ ] owner 🔁 every week 📅 2026-07-01';
    const { app, index } = await setup({ 'old.md': content });
    await index.initialize();

    await app.vault.rename(mdFile(app, 'old.md'), 'new.md');
    const renamed = expectDefined(
      index.forCalendarProjection([localDate('2026-08-08')]).recurringSources[0],
    );
    expect(renamed.root.source.filePath).toBe('new.md');
    expect(renamed.target).toMatchObject({ type: 'task', ref: { filePath: 'new.md' } });

    await app.fileManager.trashFile(mdFile(app, 'new.md'));
    expect(index.forCalendarProjection([localDate('2026-08-08')])).toEqual({
      materialized: [],
      recurringSources: [],
    });
    index.destroy();
  });

  it('returns detached calendar source graphs with matching root and subtask navigation identity', async () => {
    const content = ['- [ ] root', '  - [ ] nested 🔁 every day 📅 2026-08-08'].join('\n');
    const { index } = await setup({ 'owners.md': content });
    await index.initialize();

    const compareNodeRefs = vi.spyOn(taskTypes, 'sameTaskNodeRef');
    compareNodeRefs.mockClear();
    const first = index.forCalendarProjection([localDate('2026-08-08')]);
    const breadthSearchOperations = compareNodeRefs.mock.calls.length;
    compareNodeRefs.mockRestore();
    expect(breadthSearchOperations).toBe(0);
    const source = expectDefined(first.materialized[0]);
    expect(source.target.type).toBe('subtask');
    expect(source.node).toBe(source.root.subtasks[0]);
    if (source.target.type !== 'subtask') throw new Error('expected nested source');
    expect(source.target.ref).toBe(source.node.ref);
    const firstRecurring = expectDefined(first.recurringSources[0]);
    expect(firstRecurring.root).toBe(source.root);
    expect(firstRecurring.node).toBe(source.node);

    (first.materialized as unknown as unknown[]).length = 0;
    (first.recurringSources as unknown as unknown[]).length = 0;
    (source.root as unknown as { title: string }).title = 'Mutated root';
    (source.node as unknown as { title: string }).title = 'Mutated nested';
    (source.root.subtasks as unknown as unknown[]).length = 0;
    (source.target.ref as unknown as { originalBlock: string }).originalBlock = 'mutated target';

    const fresh = index.forCalendarProjection([localDate('2026-08-08')]);
    const freshSource = expectDefined(fresh.materialized[0]);
    const freshRecurring = expectDefined(fresh.recurringSources[0]);
    expect(freshSource.root).not.toBe(source.root);
    expect(freshRecurring.root).toBe(freshSource.root);
    expect(freshSource.root.title).toBe('root');
    expect(freshSource.node.title).toBe('nested');
    expect(freshSource.root.subtasks).toHaveLength(1);
    expect(freshSource.target.type).toBe('subtask');
    if (freshSource.target.type !== 'subtask') throw new Error('expected nested source');
    expect(freshSource.target.ref.originalBlock).toContain('nested');
    index.destroy();
  });
});

describe('ordinary tag identity through the real index', () => {
  it('finds Unicode and both case spellings with one discovered identity and exact-list membership', async () => {
    const app = await createAppWithFiles({
        'tags.md': '- [ ] One #Work #работа\n- [ ] Two #work #café/子\n',
      }),
      index = new TaskIndex(app, { statusCatalog: canonicalStatusCatalog() });
    await index.initialize();
    try {
      expect(index.list({ tag: '#WORK' }).map((t) => t.title)).toEqual(['One', 'Two']);
      expect(index.list({ tag: '#работа' }).map((t) => t.title)).toEqual(['One']);
      const tasks = index.list(),
        groups = resolveEffectiveTagGroups(
          { ...DEFAULT_SETTINGS, tagGroups: [] },
          tasks.flatMap((t) => t.tags),
        );
      expect(groups.filter((g) => g.id === 'discovered:tag:%23work')).toHaveLength(1);
      expect(
        selectTaskList({
          tasks,
          selection: { type: 'tag', tag: '#WORK' },
          viewState: getListViewDefaults('inbox'),
          settings: DEFAULT_SETTINGS,
          today: localDate('2026-10-03'),
          nowMs: 0,
        }).map((t) => t.title),
      ).toEqual(['One', 'Two']);
    } finally {
      index.destroy();
    }
  });
});
