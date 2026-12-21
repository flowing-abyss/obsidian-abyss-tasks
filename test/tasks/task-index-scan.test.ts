import { describe, expect, it, vi } from 'vitest';
import type { TaskAcceptedOccurrenceChange } from '../../src/tasks/application/TaskIntegrationReadApi';
import * as timestamps from '../../src/tasks/domain/commentTimestamp';
import * as editor from '../../src/tasks/infrastructure/markdown/TaskBlockEditor';
import * as syntax from '../../src/tasks/infrastructure/markdown/taskBlockSyntax';
import { TaskIndex } from '../../src/tasks/infrastructure/TaskIndex';
import { TaskRefAuthority } from '../../src/tasks/infrastructure/TaskRefAuthority';
import {
  canonicalStatusCatalog,
  createAppWithFiles,
  expectDefined,
  flushMicrotasks,
  metadataChangedEmitter,
  seedTaskCache,
  setVaultSource,
} from '../helpers';

describe('task source discovery', () => {
  it('keeps a task under an ordinary list item when the cache still marks its parent as a task', async () => {
    const path = 'group.md';
    const content = '- Group\n  - [ ] Still here';
    const app = await createAppWithFiles({ [path]: content });
    const file = expectDefined(app.vault.getFileByPath(path));
    seedTaskCache(app, path, [{ line: 0, parent: -1, task: 'x' }]);
    const index = new TaskIndex(app, { statusCatalog: canonicalStatusCatalog() });
    try {
      await index.initialize();
      const expected = [{ title: 'Still here', source: { line: 1 } }];
      expect(index.previewContent(path, content)).toMatchObject(expected);
      expect(index.list()).toMatchObject(expected);

      const parent = '- [x] Group\n  - [ ] Still here';
      setVaultSource(app, path, parent);
      seedTaskCache(app, path, [{ line: 0, parent: -1, task: 'x' }]);
      expect(index.list()).toMatchObject([{ title: 'Group', subtasks: [{ title: 'Still here' }] }]);
      const stale = expectDefined(app.metadataCache.getFileCache(file));
      setVaultSource(app, path, content);
      metadataChangedEmitter(app)(file, content, stale);
      expect(index.list()).toMatchObject(expected);
    } finally {
      index.destroy();
    }
  });

  it('accepts prose with metadata without building task lists, even with stale checkboxes', async () => {
    const path = 'plain.md';
    const content = '---\nstatus: active\n---\n# Notes\n- ordinary list #work\n';
    const app = await createAppWithFiles({ [path]: content });
    seedTaskCache(app, path, [{ line: 4, parent: -1, task: 'x' }]);
    const index = new TaskIndex(app, { statusCatalog: canonicalStatusCatalog() });
    const scan = vi.spyOn(editor, 'scanTaskSource');
    try {
      await index.initialize();
      expect(index.projectSources().get(path)).toMatchObject({
        type: 'ok',
        value: {
          content,
          roots: [],
          metadata: { tags: ['#work'], frontmatter: { status: 'active' } },
        },
      });
      expect(index.previewContent(path, content)).toEqual([]);
      expect(scan).not.toHaveBeenCalled();
    } finally {
      scan.mockRestore();
      index.destroy();
    }
  });

  it('retires the last root on prose and discovers the next root without host list items', async () => {
    const path = 'notes.md',
      content = '> 2) [🟡]Task\r\n>    * [/] Child';
    const app = await createAppWithFiles({ [path]: content });
    const file = expectDefined(app.vault.getFileByPath(path));
    seedTaskCache(app, path, []);
    const index = new TaskIndex(app, {
      statusCatalog: canonicalStatusCatalog(),
      refAuthority: new TaskRefAuthority('prose'),
    });
    try {
      await index.initialize();
      const original = expectDefined(index.list()[0]);
      expect(original).toMatchObject({ title: 'Task', subtasks: [{ title: 'Child' }] });
      const reads = index.integrationReads();
      reads.activateOccurrences();
      const changes: TaskAcceptedOccurrenceChange[] = [];
      reads.subscribe((event) => {
        if (event.type === 'accepted') changes.push(event.change);
      });
      const change = metadataChangedEmitter(app);
      const plain = '# Notes\n- ordinary list';
      setVaultSource(app, path, plain);
      change(file, plain, {});
      expect(index.listNodes()).toEqual([]);
      expect(index.resolve(original.ref).type).toBe('not-found');
      expect(changes.flatMap((entry) => entry.invalidated)).toMatchObject([
        { rootRevision: original.ref.revision, nodeOffset: 0 },
        { rootRevision: original.ref.revision, nodeOffset: 1 },
      ]);
      setVaultSource(app, path, content);
      change(file, content, {});
      const current = expectDefined(index.list()[0]);
      expect(current.ref.revision).not.toBe(original.ref.revision);
      expect(current.source.originalBlock).toBe(content);
      expect(changes.flatMap((entry) => entry.witnesses)).toEqual([]);
    } finally {
      index.destroy();
    }
  });

  it('keeps source paths in API order without re-sorting accepted paths', async () => {
    const app = await createAppWithFiles({
      'я.md': 'Prose',
      'Z.md': '- [ ] Last uppercase',
      'a.md': 'Prose',
      'A.md': '- [ ] First uppercase',
    });
    const index = new TaskIndex(app, { statusCatalog: canonicalStatusCatalog() });
    const sources = index.projectSources();
    const sort = vi.spyOn(sources.paths() as string[], 'sort');
    try {
      await index.initialize();
      expect([...sources.paths()]).toEqual(['A.md', 'Z.md', 'a.md', 'я.md']);
      const created = await app.vault.create('AA.md', 'Plain text');
      await flushMicrotasks();
      expect([...sources.paths()]).toEqual(['A.md', 'AA.md', 'Z.md', 'a.md', 'я.md']);
      await app.vault.rename(created, '0.md');
      await index.refreshSourceExclusion(undefined);
      expect([...sources.paths()]).toEqual(['0.md', 'A.md', 'Z.md', 'a.md', 'я.md']);
      await app.fileManager.trashFile(created);
      expect([...sources.paths()]).toEqual(['A.md', 'Z.md', 'a.md', 'я.md']);
      await app.vault.create('0.md', '- [ ] Recreated');
      await flushMicrotasks();
      expect([...sources.paths()]).toEqual(['0.md', 'A.md', 'Z.md', 'a.md', 'я.md']);
      expect(sort).not.toHaveBeenCalled();
    } finally {
      sort.mockRestore();
      index.destroy();
    }
  });

  it('scans list structure once and parses single-line timestamps only for the snapshot', async () => {
    const lines = [
      '- [ ] Root',
      '  - > Description',
      '  - 2026-10-07: Review',
      '  - [x] Child',
      '~~~',
      '- [ ] Hidden',
      '~~~',
      '- [ ] Next',
    ];
    const app = await createAppWithFiles({ 'tasks.md': lines.join('\n') });
    const index = new TaskIndex(app, { statusCatalog: canonicalStatusCatalog() });
    const fences = vi.spyOn(syntax, 'consumeMarkdownFenceLine');
    const parse = vi.spyOn(timestamps, 'parseCommentTimestampPrefix');
    try {
      await index.initialize();
      const roots = index.list();
      expect(roots.map((task) => task.title)).toEqual(['Root', 'Next']);
      expect(roots[0]).toMatchObject({
        source: { originalBlock: lines.slice(0, 4).join('\n') },
        comments: [{ text: 'Review', timestamp: { value: '2026-10-07' } }],
        subtasks: [{ title: 'Child' }],
      });
      expect(parse).toHaveBeenCalledTimes(1);
      expect(fences).toHaveBeenCalled();
      expect(fences.mock.calls.length).toBeLessThanOrEqual(lines.length);
    } finally {
      parse.mockRestore();
      fences.mockRestore();
      index.destroy();
    }
  });

  it.each(['\n', '\r\n'])(
    'keeps exact authored blocks with a stale list cache and %j',
    async (eol) => {
      const block = ['> - [ ] Root', '>   - Review', '>     details', '>   - [ ] Child'].join(eol);
      const app = await createAppWithFiles({ 'tasks.md': `${block}${eol}- [ ] Next` });
      seedTaskCache(app, 'tasks.md', [{ line: 1, parent: -1, task: 'x' }]);
      const index = new TaskIndex(app, { statusCatalog: canonicalStatusCatalog() });
      try {
        await index.initialize();
        expect(index.list()).toMatchObject([
          {
            title: 'Root',
            source: { originalBlock: block, line: 0 },
            comments: [{ text: 'Review\ndetails' }],
            subtasks: [{ title: 'Child' }],
          },
          { title: 'Next', source: { originalBlock: '- [ ] Next', line: 4 } },
        ]);
      } finally {
        index.destroy();
      }
    },
  );
});
