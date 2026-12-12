import { describe, expect, it, vi } from 'vitest';
import * as timestamps from '../../src/tasks/domain/commentTimestamp';
import * as syntax from '../../src/tasks/infrastructure/markdown/taskBlockSyntax';
import { TaskIndex } from '../../src/tasks/infrastructure/TaskIndex';
import { canonicalStatusCatalog, createAppWithFiles, seedTaskCache } from '../helpers';

describe('task source discovery', () => {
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
