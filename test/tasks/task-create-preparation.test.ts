import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/settings/defaults';
import { runTaskFileMutation } from '../../src/tasks/infrastructure/obsidian/taskFileMutationQueue';
import { deferred, expectDefined, flushMicrotasks, useRealMoment } from '../helpers';
import { installTemplater } from '../support/installTemplater';
import { taskCreatePreparationHarness } from '../support/taskCreatePreparationHarness';
import { ready, taskEditPreparationHarness } from '../support/taskEditPreparationHarness';

useRealMoment();

describe('sealed task creation', () => {
  it('prepares a complete tree without writing and commits precisely that candidate once', async () => {
    const h = await taskEditPreparationHarness('- [ ] Existing\n');
    const p = await h.service.prepareCreateTree({
      destination: {
        type: 'explicit',
        destination: { filePath: 'tasks.md', insertion: { type: 'append' } },
      },
      tree: {
        markdownTitle: 'Root',
        description: 'Details',
        children: [
          {
            markdownTitle: 'Child',
            comments: [{ text: 'Check the source' }],
            children: [{ markdownTitle: 'Grandchild' }],
          },
        ],
      },
    });
    expect(p, JSON.stringify(p)).toMatchObject({ type: 'ready' });
    if (p.type !== 'ready') return;
    expect(h.writes).not.toHaveBeenCalled();
    expect(h.index.list()).toHaveLength(1);
    expect(p.after.description).toBe('Details');
    expect(p.after.subtasks[0]?.comments[0]?.text).toBe('Check the source');
    expect(p.after.subtasks[0]?.subtasks[0]?.title).toBe('Grandchild');
    expect(p.continuations).toEqual([]);
    const preview = p.after.source.originalBlock;
    Object.assign(p.after.source, { originalBlock: 'Forged' });
    const [first, second] = await Promise.all([p.commit(), p.commit()]);
    expect(first).toMatchObject({
      result: { type: 'ok', changed: true },
      destinationEffects: 'unchanged',
    });
    expect(second).toEqual(first);
    expect(await p.commit()).toEqual(first);
    expect(h.writes).toHaveBeenCalledTimes(1);
    expect(h.index.list()[1]?.source.originalBlock).toBe(preview);
  });

  it('continues duplicate draft siblings from the immediately preceding preview', async () => {
    const h = await taskEditPreparationHarness('- [ ] Root\n\t- [ ] Same\n\t- [ ] Same\n');
    let p = ready(await h.service.prepare(h.root, []));
    p = ready(
      p.append({
        type: 'add-subtask',
        parent: { type: 'task', ref: expectDefined(p.after).ref },
        text: 'Same',
      }),
    );
    const before = expectDefined(p.after);
    const survivor = expectDefined(before.subtasks[2]);
    p = ready(p.append({ type: 'delete-subtask', subtask: expectDefined(before.subtasks[0]).ref }));
    expect(p.continuations).toContainEqual({
      before: { type: 'subtask', ref: survivor.ref },
      after: { type: 'subtask', ref: expectDefined(p.after?.subtasks[1]).ref },
    });
    expect(p.continuations).toContainEqual({
      before: { type: 'subtask', ref: expectDefined(before.subtasks[0]).ref },
    });
  });
});

describe('guarded creation destinations', () => {
  it('freezes a missing note template without provisioning until commit', async () => {
    const h = await taskCreatePreparationHarness();
    const creates = vi.spyOn(h.app.vault, 'create');
    const folders = vi.spyOn(h.app.vault, 'createFolder');
    const p = await h.service.prepareCreateTree({
      destination: { type: 'configured-default' },
      tree: { markdownTitle: 'Planned' },
    });
    expect(p, JSON.stringify(p)).toMatchObject({ type: 'ready' });
    expect(creates).not.toHaveBeenCalled();
    expect(folders).not.toHaveBeenCalled();
    expect(h.app.vault.getAbstractFileByPath('draft/new.md')).toBeNull();
    if (p.type !== 'ready') return;
    const result = await p.commit();
    expect(result).toMatchObject({ result: { type: 'ok' }, destinationEffects: 'committed' });
    expect(h.index.list().find((root) => root.title === 'Planned')?.source.originalBlock).toBe(
      p.after.source.originalBlock,
    );
  });
  it('rejects an executable template before any provisioning', async () => {
    const h = await taskCreatePreparationHarness({
      files: { 'template.md': '<% tp.date.now() %>' },
    });
    const p = await h.service.prepareCreateTree({
      destination: { type: 'configured-default' },
      tree: { markdownTitle: 'Planned' },
    });
    expect(p).toMatchObject({
      type: 'invalid',
      result: { type: 'invalid', issues: [{ code: 'unsupported-template' }] },
    });
    expect(h.app.vault.getAbstractFileByPath('draft')).toBeNull();
  });
  it('previews independent captures for a missing daily note and renders its template once on save', async () => {
    const h = await taskCreatePreparationHarness({ files: { 'template.md': '<% dynamic %>' } });
    const renderer = installTemplater(h.app, async () => '# Morning\n');
    const prepare = (markdownTitle: string) =>
      h.service.prepareCreateTree({
        destination: { type: 'configured-default' },
        templateExecution: 'configured-templater',
        tree: { markdownTitle },
      });
    const first = await prepare('Gym'),
      second = await prepare('Meet a friend');
    if (first.type !== 'ready' || second.type !== 'ready')
      throw new Error(JSON.stringify([first, second]));
    expect(first.sharesDestinationBasis(second)).toBe(true);
    expect(renderer.start).not.toHaveBeenCalled();
    expect(h.app.vault.getAbstractFileByPath('draft')).toBeNull();
    const [saved, replay] = await Promise.all([first.commit(), first.commit()]);
    expect(saved).toMatchObject({ result: { type: 'ok' }, destinationEffects: 'committed' });
    expect(replay).toEqual(saved);
    const anchor = expectDefined(h.index.list().find((row) => row.title === 'Gym'));
    const next = await second.refresh({ createdDestinationAnchor: anchor });
    if (next.type !== 'ready') throw new Error(JSON.stringify(next));
    expect(await next.commit()).toMatchObject({
      result: { type: 'ok' },
      destinationEffects: 'unchanged',
    });
    const file = expectDefined(h.app.vault.getFileByPath('draft/new.md') ?? undefined);
    expect((await h.app.vault.read(file)).split('\n').filter(Boolean)).toEqual([
      '# Morning',
      first.after.source.originalBlock,
      second.after.source.originalBlock,
    ]);
    expect(renderer.parse).toHaveBeenCalledTimes(1);
  });

  it.each(['changed-template', 'collision', 'render-error'])(
    'protects a deferred task capture from %s',
    async (fault) => {
      const h = await taskCreatePreparationHarness({ files: { 'template.md': '<% dynamic %>' } });
      const renderer = installTemplater(h.app, async () => {
        throw new Error('render failed');
      });
      const capture = await h.service.prepareCreateTree({
        destination: { type: 'configured-default' },
        templateExecution: 'configured-templater',
        tree: { markdownTitle: 'Gym' },
      });
      if (capture.type !== 'ready') throw new Error(JSON.stringify(capture));
      if (fault === 'collision') {
        await h.app.vault.createFolder('draft');
        await h.app.vault.create('draft/new.md', 'Another note');
      } else if (fault === 'changed-template') {
        await h.app.vault.modify(
          expectDefined(h.app.vault.getFileByPath('template.md') ?? undefined),
          '<% altered %>',
        );
      }
      const result = await capture.commit();
      expect(result.result.type).not.toBe('ok');
      expect(result.destinationEffects).toBe(fault === 'render-error' ? 'committed' : 'unchanged');
      expect(await capture.commit()).toEqual(result);
      expect(renderer.parse).toHaveBeenCalledTimes(fault === 'render-error' ? 1 : 0);
      const file = h.app.vault.getFileByPath('draft/new.md');
      expect(file === null ? null : await h.app.vault.read(file)).toBe(
        { 'changed-template': null, collision: 'Another note', 'render-error': '' }[fault],
      );
    },
  );
  it('checks rendered metadata before applying a template to a task destination', async () => {
    const h = await taskCreatePreparationHarness({
      files: { 'template.md': '<% dynamic %>' },
      index: { excludeSource: (source) => source.tags.includes('#blocked') },
    });
    installTemplater(h.app, async () => '#blocked\n');
    const capture = await h.service.prepareCreateTree({
      destination: { type: 'configured-default' },
      templateExecution: 'configured-templater',
      tree: { markdownTitle: 'Gym' },
    });
    if (capture.type !== 'ready') throw new Error(JSON.stringify(capture));
    const saved = await capture.commit();
    expect(saved.result.type).not.toBe('ok');
    expect(saved.destinationEffects).toBe('committed');
    const file = expectDefined(h.app.vault.getFileByPath('draft/new.md') ?? undefined);
    expect(await h.app.vault.read(file)).toBe('');
  });
  it('preserves template tasks when the index is still reading the newly created blank note', async () => {
    const h = await taskCreatePreparationHarness({ files: { 'template.md': '<% dynamic %>' } });
    const path = 'draft/new.md';
    const cachedRead = h.app.vault.cachedRead.bind(h.app.vault);
    const blankRead = deferred<string>();
    const reads = vi
      .spyOn(h.app.vault, 'cachedRead')
      .mockImplementation((file) => (file.path === path ? blankRead.promise : cachedRead(file)));
    const rendered = '# Daily\n- [ ] Recurring task\n';
    const renderer = installTemplater(h.app, async () => rendered);
    try {
      const capture = await h.service.prepareCreateTree({
        destination: { type: 'configured-default' },
        templateExecution: 'configured-templater',
        tree: { markdownTitle: 'Gym' },
      });
      if (capture.type !== 'ready') throw new Error(JSON.stringify(capture));
      const saved = await capture.commit();
      expect(saved).toMatchObject({ result: { type: 'ok' }, destinationEffects: 'committed' });
      const file = expectDefined(h.app.vault.getFileByPath(path) ?? undefined);
      expect(reads).toHaveBeenCalledWith(file);
      blankRead.resolve('');
      await flushMicrotasks();
      expect(await h.app.vault.read(file)).toBe(
        `${rendered}${capture.after.source.originalBlock}\n`,
      );
      expect(
        h.index
          .list()
          .filter((row) => row.ref.filePath === path)
          .map((row) => row.title),
      ).toEqual(['Recurring task', 'Gym']);
      expect(renderer.parse).toHaveBeenCalledOnce();
    } finally {
      blankRead.resolve('');
      await flushMicrotasks();
      h.index.destroy();
    }
  });
  it.each(['settings', 'semantics'])(
    'skips the renderer when %s change during note creation',
    async (change) => {
      const settings = structuredClone(DEFAULT_SETTINGS);
      const h = await taskCreatePreparationHarness({
        files: { 'template.md': '<% dynamic %>' },
        behavior: () => settings,
      });
      const renderer = installTemplater(h.app);
      const capture = await h.service.prepareCreateTree({
        destination: { type: 'configured-default' },
        templateExecution: 'configured-templater',
        tree: { markdownTitle: 'Gym' },
      });
      if (capture.type !== 'ready') throw new Error(JSON.stringify(capture));
      const create = h.app.vault.create.bind(h.app.vault);
      vi.spyOn(h.app.vault, 'create').mockImplementation(async (...args) => {
        const file = await create(...args);
        if (change === 'settings') settings.taskPrefix = '#changed';
        else h.index.updateIntegrationSemantics('changed-during-creation');
        return file;
      });
      expect(await capture.commit()).toMatchObject({
        result: { type: 'invalid' },
        destinationEffects: 'committed',
      });
      const file = expectDefined(h.app.vault.getFileByPath('draft/new.md') ?? undefined);
      expect(await h.app.vault.read(file)).toBe('');
      expect(renderer.parse).not.toHaveBeenCalled();
    },
  );
  it.each([
    { scenario: 'eligible', status: 'daily', result: 'ok', taskWrites: 1 },
    { scenario: 'excluded', status: 'blocked', result: 'invalid', taskWrites: 0 },
    {
      scenario: 'unreadable during reconciliation',
      status: 'daily',
      result: 'invalid',
      taskWrites: 0,
    },
    { scenario: 'edited after readback', status: 'daily', result: 'invalid', taskWrites: 1 },
  ])('checks the completed Templater hook when the note is $scenario', async (testCase) => {
    const h = await taskCreatePreparationHarness({
      files: { 'template.md': '<% dynamic %>' },
      index: { excludeSource: (source) => source.frontmatter['status'] === 'blocked' },
    });
    const renderer = installTemplater(h.app, async () => '# Morning\n');
    const hooked = `---\nstatus: ${testCase.status}\n---\n# Morning\n`;
    renderer.finish.mockImplementation(async () => {
      const file = expectDefined(h.app.vault.getFileByPath('draft/new.md') ?? undefined);
      await h.app.vault.modify(file, hooked);
      if (testCase.scenario === 'unreadable during reconciliation')
        vi.spyOn(h.index, 'reconcileCommittedSource').mockRejectedValueOnce(
          new Error('Read failed'),
        );
    });
    const laterEdit = testCase.scenario === 'edited after readback';
    const edited = `${hooked}Later edit\n`;
    if (laterEdit) {
      h.writes.mockImplementationOnce(h.process).mockImplementationOnce(async (file, callback) => {
        await h.app.vault.modify(file, edited);
        return h.process(file, callback);
      });
    }
    const capture = await h.service.prepareCreateTree({
      destination: { type: 'configured-default' },
      templateExecution: 'configured-templater',
      tree: { markdownTitle: 'Gym' },
    });
    if (capture.type !== 'ready') throw new Error(JSON.stringify(capture));
    const saved = await capture.commit();
    expect(saved).toMatchObject({
      result: { type: testCase.result },
      destinationEffects: 'committed',
    });
    const file = expectDefined(h.app.vault.getFileByPath('draft/new.md') ?? undefined);
    const expected =
      testCase.result === 'ok' ? `${hooked}${capture.after.source.originalBlock}\n` : hooked;
    expect(await h.app.vault.read(file)).toBe(laterEdit ? edited : expected);
    expect(await capture.commit()).toEqual(saved);
    expect(h.writes).toHaveBeenCalledTimes(1 + testCase.taskWrites);
    expect(renderer.parse).toHaveBeenCalledOnce();
  });
  it('holds the file mutation queue until the new daily note is rendered', async () => {
    const h = await taskCreatePreparationHarness({ files: { 'template.md': '<% dynamic %>' } });
    const started = deferred<void>(),
      render = deferred<string>();
    installTemplater(h.app, async () => {
      started.resolve();
      return render.promise;
    });
    const capture = await h.service.prepareCreateTree({
      destination: { type: 'configured-default' },
      templateExecution: 'configured-templater',
      tree: { markdownTitle: 'Gym' },
    });
    if (capture.type !== 'ready') throw new Error(JSON.stringify(capture));
    const saving = capture.commit();
    await started.promise;
    const read = vi.fn(async () =>
      h.app.vault.read(expectDefined(h.app.vault.getFileByPath('draft/new.md') ?? undefined)),
    );
    const concurrent = runTaskFileMutation(h.app, 'draft/new.md', read);
    await flushMicrotasks();
    const readWhileRendering = read.mock.calls.length;
    render.resolve('# Daily\n');
    expect(await concurrent).toContain('# Daily');
    expect(readWhileRendering).toBe(0);
    expect(await saving).toMatchObject({ result: { type: 'ok' } });
  });
  it('rejects changed default configuration before provisioning instead of redirecting', async () => {
    const h = await taskCreatePreparationHarness();
    const p = await h.service.prepareCreateTree({
      destination: { type: 'configured-default' },
      tree: { markdownTitle: 'Planned' },
    });
    expect(p, JSON.stringify(p)).toMatchObject({ type: 'ready' });
    if (p.type !== 'ready') return;
    h.configuration.taskFilePath = 'other.md';
    expect(await p.commit()).toMatchObject({
      result: { type: 'invalid' },
      destinationEffects: 'unchanged',
    });
    expect(h.app.vault.getAbstractFileByPath('draft')).toBeNull();
    expect(h.app.vault.getAbstractFileByPath('other.md')).toBeNull();
  });
});

it('rejects a stale project guard before any writer attempt', async () => {
  const h = await taskEditPreparationHarness('- [ ] Existing\n');
  let stale = false;
  const p = await h.service.prepareCreateTree({
    destination: {
      type: 'project',
      destination: {
        filePath: 'tasks.md',
        insertion: { type: 'append' },
        check: () => (stale ? 'stale' : undefined),
        checkCopy: () => true,
      },
    },
    tree: { markdownTitle: 'Project task' },
  });
  expect(p.type).toBe('ready');
  if (p.type !== 'ready') return;
  stale = true;
  expect(await p.commit()).toMatchObject({
    result: { type: 'invalid' },
    destinationEffects: 'unchanged',
  });
  expect(h.writes).not.toHaveBeenCalled();
});

it('rejects candidate source exclusions before creating its destination', async () => {
  const h = await taskCreatePreparationHarness({
    index: { excludeSource: (metadata) => metadata.tags.includes('#blocked') },
  });
  const p = await h.service.prepareCreateTree({
    destination: { type: 'configured-default' },
    tree: { markdownTitle: 'Blocked #blocked' },
  });
  expect(p.type).toBe('ready');
  if (p.type !== 'ready') return;
  expect(await p.commit()).toMatchObject({
    result: { type: 'invalid' },
    destinationEffects: 'unchanged',
  });
  expect(h.app.vault.getAbstractFileByPath('draft')).toBeNull();
});

it.each(['description-cr', 'empty-comment', 'invalid-child'])(
  'rejects an invalid complete-tree %s without publishing or writing a partial tree',
  async (fault) => {
    const before = '- [ ] Existing\n';
    const h = await taskEditPreparationHarness(before);
    try {
      const p = await h.service.prepareCreateTree({
        destination: {
          type: 'explicit',
          destination: { filePath: 'tasks.md', insertion: { type: 'append' } },
        },
        tree: {
          markdownTitle: 'New',
          ...(fault === 'description-cr' ? { description: 'Bad\rdescription' } : {}),
          ...(fault === 'empty-comment' ? { comments: [{ text: '   ' }] } : {}),
          children: [
            { markdownTitle: fault === 'invalid-child' ? 'Bad\nchild' : 'Must not be created' },
          ],
        },
      });
      expect(p).toMatchObject({
        type: 'invalid',
        result: { type: 'invalid', issues: [{ field: 'tree' }] },
      });
      expect(h.writes).not.toHaveBeenCalled();
      expect(await h.read()).toBe(before);
      expect(h.index.list()).toHaveLength(1);
    } finally {
      h.index.destroy();
    }
  },
);

it.each(['missing-port', 'rejected-port', 'invalid-candidate'])(
  'preserves the destination when creation preparation has %s',
  async (fault) => {
    const before = '- [ ] Existing\n';
    const h = await taskEditPreparationHarness(before);
    try {
      if (fault === 'missing-port')
        Object.defineProperty(h.repository, 'prepareCreateRoot', { value: undefined });
      if (fault === 'rejected-port')
        vi.spyOn(h.repository, 'prepareCreateRoot').mockRejectedValue(new Error('Unavailable'));
      if (fault === 'invalid-candidate')
        vi.spyOn(h.repository, 'prepareCreateRoot').mockResolvedValue({
          type: 'invalid',
          result: { type: 'strict-rejected', reason: 'unsupported-precondition' },
        });
      const p = await h.service.prepareCreateTree({
        destination: {
          type: 'explicit',
          destination: { filePath: 'tasks.md', insertion: { type: 'append' } },
        },
        tree: { markdownTitle: 'New' },
      });
      expect(p).toMatchObject({
        type: 'invalid',
        result: { type: fault === 'rejected-port' ? 'io-error' : 'invalid' },
      });
      if (fault === 'rejected-port')
        expect(p).toMatchObject({ result: { contentState: 'unchanged' } });
      expect(h.writes).not.toHaveBeenCalled();
      expect(await h.read()).toBe(before);
    } finally {
      h.index.destroy();
    }
  },
);

it.each(['missing-owner', 'extra-child', 'rejected-append'])(
  'rejects repository tree correspondence with %s instead of guessing child identity',
  async (fault) => {
    const before = '- [ ] Existing\n';
    const h = await taskEditPreparationHarness(before);
    try {
      const prepare = h.repository.prepareCreateRoot.bind(h.repository);
      vi.spyOn(h.repository, 'prepareCreateRoot').mockImplementation(async (...args) => {
        const prepared = await prepare(...args);
        if (prepared.type !== 'ready') return prepared;
        return {
          ...prepared,
          append: (command) => {
            if (fault === 'rejected-append')
              return {
                type: 'invalid',
                result: { type: 'strict-rejected', reason: 'unsupported-precondition' },
              };
            const next = prepared.append(command);
            if (next.type !== 'ready') return next;
            if (fault === 'missing-owner') return { ...next, continuations: [] };
            return {
              ...next,
              after: { ...next.after, subtasks: [...next.after.subtasks, ...next.after.subtasks] },
            };
          },
        };
      });
      const p = await h.service.prepareCreateTree({
        destination: {
          type: 'explicit',
          destination: { filePath: 'tasks.md', insertion: { type: 'append' } },
        },
        tree: {
          markdownTitle: 'New',
          children: [{ markdownTitle: 'Same' }, { markdownTitle: 'Same' }],
        },
      });
      expect(p).toMatchObject({ type: 'invalid', result: { type: 'invalid' } });
      expect(h.writes).not.toHaveBeenCalled();
      expect(await h.read()).toBe(before);
    } finally {
      h.index.destroy();
    }
  },
);

it('rejects an initial status whose catalog meaning changed before tree preparation', async () => {
  const before = '- [ ] Existing\n';
  const h = await taskEditPreparationHarness(before);
  try {
    const status = expectDefined(h.catalog.defaultForType('done'));
    h.catalog.replace(
      h.catalog
        .all()
        .map((rule) => (rule.id === status.id ? { ...rule, type: 'cancelled' } : rule)),
    );
    const prepare = vi.spyOn(h.repository, 'prepareCreateRoot');
    const p = await h.service.prepareCreateTree({
      destination: {
        type: 'explicit',
        destination: { filePath: 'tasks.md', insertion: { type: 'append' } },
      },
      tree: { markdownTitle: 'New', initial: { status }, children: [{ markdownTitle: 'Child' }] },
    });
    expect(p).toEqual({
      type: 'invalid',
      result: { type: 'invalid', issues: [{ code: 'invalid-target', field: 'tree' }] },
    });
    expect(prepare).not.toHaveBeenCalled();
    expect(h.writes).not.toHaveBeenCalled();
    expect(await h.read()).toBe(before);
    expect(h.index.list()).toHaveLength(1);
  } finally {
    h.index.destroy();
  }
});

it.each(['empty-comment', 'invalid-tag'])(
  'rejects a prepared-tree %s append while keeping the earlier reviewed tree committable',
  async (fault) => {
    const before = '- [ ] Existing\n';
    const h = await taskEditPreparationHarness(before);
    try {
      const p = await h.service.prepareCreateTree({
        destination: {
          type: 'explicit',
          destination: { filePath: 'tasks.md', insertion: { type: 'append' } },
        },
        tree: { markdownTitle: 'New #keep', children: [{ markdownTitle: 'Child' }] },
      });
      if (p.type !== 'ready') throw new Error('Missing creation');
      const candidate = p.after.source.originalBlock;
      const target = { type: 'task' as const, ref: p.after.ref };
      const refused =
        fault === 'empty-comment'
          ? p.append({ type: 'add-comment', parent: target, text: '   ' })
          : p.append({ type: 'patch', target, patch: { tags: { add: ['#valid', '#bad!'] } } });
      expect(refused).toEqual({
        type: 'invalid',
        result: { type: 'invalid', issues: [{ code: 'invalid-target', field: 'target' }] },
      });
      expect(p.after.source.originalBlock).toBe(candidate);
      expect(p.after.comments).toEqual([]);
      expect(p.after.tags).toEqual(['#keep']);
      expect(h.writes).not.toHaveBeenCalled();
      expect(await h.read()).toBe(before);
      expect(await p.commit()).toMatchObject({
        result: { type: 'ok', changed: true },
        destinationEffects: 'unchanged',
      });
      expect(h.writes).toHaveBeenCalledOnce();
      expect(await h.read()).toBe(`${before}${candidate}\n`);
      expect(h.index.list()[1]?.source.originalBlock).toBe(candidate);
    } finally {
      h.index.destroy();
    }
  },
);
