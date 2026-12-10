// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { TaskEditCommand } from '../../src/tasks/application/TaskRepository';
import { atomDateTime } from '../../src/tasks/domain/commentTimestamp';
import { localDate } from '../../src/tasks/domain/validation';
import { applyTaskCommand } from '../../src/tasks/infrastructure/markdown/applyTaskCommand';
import { TaskBlockEditor } from '../../src/tasks/infrastructure/markdown/TaskBlockEditor';
import { TaskLocator } from '../../src/tasks/infrastructure/markdown/TaskLocator';
import { TaskMarkdownCodec } from '../../src/tasks/infrastructure/markdown/TaskMarkdownCodec';
import { TaskRefAuthority } from '../../src/tasks/infrastructure/TaskRefAuthority';
import { canonicalStatusCatalog, expectDefined } from './../helpers';

describe('TaskBlockEditor', () => {
  it('refuses a formatted comment range overlapping an owned child', () => {
    const editor = new TaskBlockEditor();
    const content = '- [ ] root\n\t- head\n\t\ttail\n\t- neighbor';
    const block = expectDefined(editor.rootBlocks(content)[0]);
    const target = { relativeLine: 0, lineCount: 4, childRanges: [{ from: 2, to: 2 }] };
    expect(
      editor.edit(content, block, target, {
        type: 'delete-comment',
        relativeLine: 1,
        originalMarkdown: '\t- head\n\t\ttail',
      }),
    ).toEqual({ type: 'conflict' });
    expect(
      editor.commentLink(
        content,
        block,
        target,
        {
          relativeLine: 1,
          originalMarkdown: '\t- head\n\t\ttail',
          parent: { type: 'task', ref: { filePath: 'tasks.md', line: 0, revision: 'before' } },
        },
        0,
      ),
    ).toEqual({ type: 'conflict' });
  });
  it.each(['blocked-by', 'blocks'] as const)(
    'creates a canonical nested linked child (%s)',
    (direction) => {
      const editor = new TaskBlockEditor();
      const codec = new TaskMarkdownCodec(canonicalStatusCatalog());
      const content =
        '> - [ ] root\r\n>   - [ ] current\r\n>     - [ ] existing\r\n>       - [ ] grandchild\r\n>   - [ ] sibling';
      const result = editor.createDependencySubtask(
        codec,
        content,
        expectDefined(editor.rootBlocks(content)[0]),
        {
          type: 'create-dependency-subtask',
          current: { relativeLine: 1, lineCount: 3, childRanges: [{ from: 1, to: 2 }] },
          direction,
          text: 'New #tag 📅 2026-09-10 ^child',
          currentId: 'current_id',
          childId: 'child_id',
          createdDate: localDate('2026-09-06'),
        },
      );
      expect(result.type).toBe('changed');
      if (result.type !== 'changed') throw new Error('missing linked child');
      expect(result.content).toBe(
        direction === 'blocked-by'
          ? '> - [ ] root\r\n>   - [ ] current ⛔ child_id\r\n>     - [ ] existing\r\n>       - [ ] grandchild\r\n>     - [ ] New #tag ➕ 2026-09-06 📅 2026-09-10 🆔 child_id ^child\r\n>   - [ ] sibling'
          : '> - [ ] root\r\n>   - [ ] current 🆔 current_id\r\n>     - [ ] existing\r\n>       - [ ] grandchild\r\n>     - [ ] New #tag ➕ 2026-09-06 📅 2026-09-10 ⛔ current_id ^child\r\n>   - [ ] sibling',
      );
      expect(result.createdChildRelativeLine).toBe(4);
    },
  );

  it.each(['\n', '\r\n'])('preserves root newline layout with %j', (ending) => {
    for (const final of ['', ending]) {
      const editor = new TaskBlockEditor();
      const content = `- [ ] root${ending}  - [ ] existing${final}`;
      const result = editor.createDependencySubtask(
        new TaskMarkdownCodec(canonicalStatusCatalog()),
        content,
        expectDefined(editor.rootBlocks(content)[0]),
        {
          type: 'create-dependency-subtask',
          current: { relativeLine: 0, lineCount: 2, childRanges: [{ from: 1, to: 1 }] },
          direction: 'blocks',
          text: 'New ➕ 2026-01-01',
          currentId: 'root_id',
          createdDate: localDate('2026-09-06'),
        },
      );
      expect(result).toMatchObject({
        type: 'changed',
        content: `- [ ] root 🆔 root_id${ending}  - [ ] existing${ending}  - [ ] New ➕ 2026-01-01 ⛔ root_id${final}`,
      });
    }
  });

  it.each([
    '',
    'New\nother',
    'New 🆔 authored',
    'New ⛔ external',
    'New 🆔',
    'New ⛔',
    'New ➕ 2026-99-99',
  ])('rejects unsafe linked child input %j without mutation', (text) => {
    const editor = new TaskBlockEditor();
    const content = '- [ ] root\n';
    const result = editor.createDependencySubtask(
      new TaskMarkdownCodec(canonicalStatusCatalog()),
      content,
      expectDefined(editor.rootBlocks(content)[0]),
      {
        type: 'create-dependency-subtask',
        current: { relativeLine: 0, lineCount: 1, childRanges: [] },
        direction: 'blocked-by',
        text,
        childId: 'child_id',
      },
    );
    expect(result.type).toBe('invalid');
    expect(editor.rootBlocks(content)[0]?.source).toBe('- [ ] root');
  });
  it('applies dependency metadata to root and subtask lines without touching surrounding bytes', () => {
    const editor = new TaskBlockEditor();
    const codec = new TaskMarkdownCodec(canonicalStatusCatalog());
    const source =
      '- [ ] root 🧩 future ^root\r\n' +
      '  - 2026-07-14T09:30:45+00:00: root comment\r\n' +
      '  - [ ] child 🧲 future ^child\r\n' +
      '    - 2026-07-14: child comment\r\n' +
      '  - [ ] sibling\r\n' +
      '- [ ] neighbor\r\n';
    const rootTarget = {
      type: 'task' as const,
      ref: { filePath: 'tasks.md', line: 0, revision: 'root' },
    };
    const childTarget = {
      type: 'subtask' as const,
      ref: {
        parent: rootTarget,
        relativeLine: 2,
        originalBlock: '  - [ ] child 🧲 future ^child\r\n    - 2026-07-14: child comment',
      },
    };
    const apply = (content: string, relativeLine: number, command: TaskEditCommand): string => {
      const block = expectDefined(editor.rootBlocks(content)[0]);
      const line = expectDefined(content.split(/\r?\n/u)[block.line + relativeLine]);
      const result = applyTaskCommand(codec, line, command);
      expect(result.type).toBe('changed');
      return editor.replaceLine(
        content,
        block,
        relativeLine,
        (result as Extract<typeof result, { readonly type: 'changed' }>).content,
      ).content;
    };

    const withRootId = apply(source, 0, {
      type: 'set-dependency-id',
      target: rootTarget,
      id: 'root_id',
    });
    const withChildDependencies = apply(withRootId, 2, {
      type: 'set-depends-on',
      target: childTarget,
      ids: ['root_id', 'root_id', 'external'],
    });

    expect(withChildDependencies).toBe(
      '- [ ] root 🧩 future 🆔 root_id ^root\r\n' +
        '  - 2026-07-14T09:30:45+00:00: root comment\r\n' +
        '  - [ ] child 🧲 future ⛔ root_id, root_id, external ^child\r\n' +
        '    - 2026-07-14: child comment\r\n' +
        '  - [ ] sibling\r\n' +
        '- [ ] neighbor\r\n',
    );
  });

  it('rejects multiline roots and malformed aggregates without changing a destination', () => {
    const editor = new TaskBlockEditor();

    expect(editor.insertRoot('', '- [ ] root\n- [ ] second', { type: 'append' })).toBeUndefined();
    expect(
      editor.insertRootBlock('', '- [ ] root\nplain sibling', { type: 'append' }),
    ).toBeUndefined();
    expect(editor.insertRoot('', '- [ ] root', { type: 'append' })?.content).toBe('- [ ] root');
  });

  it.each([
    { type: 'prepend' } as const,
    { type: 'append' } as const,
    { type: 'section', heading: '# Tasks' } as const,
  ])('rejects delimiter-complete malformed frontmatter for $type insertion', (insertion) => {
    const source = '---\nstatus: [\n---\nBody\n';

    expect(new TaskBlockEditor().insertRoot(source, '- [ ] New', insertion)).toBeUndefined();
  });

  it('rejects empty recurrence subtree replacements without touching the block', () => {
    const editor = new TaskBlockEditor();
    const source = '- [ ] root\n  - [ ] child';
    const block = expectDefined(editor.rootBlocks(source)[0]);

    expect(editor.replaceOwnedTaskSubtree(source, block, 0, [''])).toBeUndefined();
  });

  it('rejects child evidence whose captured range extends beyond current content', () => {
    const editor = new TaskBlockEditor();
    const source = '- [ ] root\n  - [ ] child';
    const block = expectDefined(editor.rootBlocks(source)[0]);

    expect(
      editor.edit(
        source,
        block,
        { relativeLine: 0, lineCount: 2, childRanges: [{ from: 1, to: 2 }] },
        {
          type: 'delete-subtask',
          relativeLine: 1,
          originalBlock: '  - [ ] child\n    - [ ] missing descendant',
        },
      ),
    ).toEqual({ type: 'conflict' });
    expect(
      editor.edit(
        source,
        block,
        { relativeLine: 0, lineCount: 2, childRanges: [{ from: 0, to: 0 }] },
        { type: 'delete-subtask', relativeLine: 0, originalBlock: '- [ ] root' },
      ),
    ).toEqual({ type: 'conflict' });
  });

  it('rejects deletion when the referenced root range is outside current content', () => {
    expect(
      new TaskBlockEditor().deleteRoot('- [ ] current', {
        line: 3,
        toLine: 4,
        source: '- [ ] stale',
      }),
    ).toBeUndefined();
  });

  it('creates a missing section before blank content without adding a second spacer', () => {
    expect(
      new TaskBlockEditor().insertRootBlock('\n', '- [ ] task', {
        type: 'section',
        heading: '## Tasks',
      })?.content,
    ).toBe('## Tasks\n- [ ] task\n\n');
  });

  it('prepends after complete frontmatter and inserts first inside a commented section', () => {
    const editor = new TaskBlockEditor();

    expect(
      editor.insertRoot('---\nstatus: inbox\n---\nBody\n', '- [ ] New', { type: 'prepend' })
        ?.content,
    ).toBe('---\nstatus: inbox\n---\n- [ ] New\nBody\n');
    const wrapped = '%%\n# Tasks\n\n- [ ] Old\n\n%%\n';
    expect(
      editor.insertRoot(wrapped, '- [ ] New', { type: 'section', heading: '# Tasks' })?.content,
    ).toBe('%%\n# Tasks\n- [ ] New\n\n- [ ] Old\n\n%%\n');
  });

  it('inserts at the bottom of a section before its next boundary', () => {
    const editor = new TaskBlockEditor();
    const source = [
      '%%',
      '# Tasks',
      '',
      '- [ ] First',
      '  continuation',
      '',
      '- [ ] Second',
      '',
      '```md',
      '- [ ] Example',
      '```',
      '',
      '# Later',
      '- [ ] Excluded',
      '%%',
      '',
    ].join('\n');

    expect(
      editor.insertRoot(source, '- [ ] New', {
        type: 'section',
        heading: '# Tasks',
        position: 'bottom',
      } as never)?.content,
    ).toBe(
      [
        '%%',
        '# Tasks',
        '',
        '- [ ] First',
        '  continuation',
        '',
        '- [ ] Second',
        '- [ ] New',
        '',
        '```md',
        '- [ ] Example',
        '```',
        '',
        '# Later',
        '- [ ] Excluded',
        '%%',
        '',
      ].join('\n'),
    );
    expect(
      editor.insertRoot('# Tasks\n\n', '- [ ] New', {
        type: 'section',
        heading: '# Tasks',
        position: 'bottom',
      })?.content,
    ).toBe('# Tasks\n- [ ] New\n\n');
  });

  it('preserves BOM, CRLF, and final-newline semantics when prepending', () => {
    const editor = new TaskBlockEditor();

    expect(editor.insertRoot('\uFEFFBody', '- [ ] New', { type: 'prepend' })?.content).toBe(
      '\uFEFF- [ ] New\nBody',
    );
    expect(
      editor.insertRoot('\uFEFF---\r\nstatus: inbox\r\n---\r\nBody\r\n', '- [ ] New', {
        type: 'prepend',
      })?.content,
    ).toBe('\uFEFF---\r\nstatus: inbox\r\n---\r\n- [ ] New\r\nBody\r\n');
  });

  it('ignores fenced headings and creates a missing section safely after frontmatter', () => {
    const editor = new TaskBlockEditor();
    const fenced = '---\nstatus: inbox\n---\n```md\n# Tasks\n```\nBody\n';

    expect(
      editor.insertRoot(fenced, '- [ ] New', { type: 'section', heading: '# Tasks' })?.content,
    ).toBe('---\nstatus: inbox\n---\n# Tasks\n- [ ] New\n```md\n# Tasks\n```\nBody\n');
    expect(
      editor.insertRoot('```md\n# Tasks\n', '- [ ] New', {
        type: 'section',
        heading: '# Tasks',
      })?.content,
    ).toBe('# Tasks\n- [ ] New\n```md\n# Tasks\n');
    expect(
      editor.insertRoot('---\nstatus: inbox\nBody\n', '- [ ] New', { type: 'prepend' }),
    ).toBeUndefined();
  });

  it.each([
    ['ordinary body', 'Body\n', '# Tasks\n- [ ] New\nBody\n'],
    [
      'valid frontmatter and body',
      '---\nstatus: inbox\n---\nBody\n',
      '---\nstatus: inbox\n---\n# Tasks\n- [ ] New\nBody\n',
    ],
  ])('creates a missing section after frontmatter for %s', (_case, source, expected) => {
    expect(
      new TaskBlockEditor().insertRoot(source, '- [ ] New', {
        type: 'section',
        heading: '# Tasks',
      })?.content,
    ).toBe(expected);
  });

  it('keeps a suffixed fence marker inside the fence when finding a section', () => {
    const source = '```md\n```example\n# Tasks\n- [ ] Fake\n```\nBody\n';

    expect(
      new TaskBlockEditor().insertRoot(source, '- [ ] New', {
        type: 'section',
        heading: '# Tasks',
      })?.content,
    ).toBe('# Tasks\n- [ ] New\n```md\n```example\n# Tasks\n- [ ] Fake\n```\nBody\n');
  });

  it('ends a quoted fence when its blockquote container ends', () => {
    const source = '> ```md\n> example\n# Tasks\n- [ ] Old\n';

    expect(
      new TaskBlockEditor().insertRoot(source, '- [ ] New', {
        type: 'section',
        heading: '# Tasks',
      })?.content,
    ).toBe('> ```md\n> example\n# Tasks\n- [ ] New\n- [ ] Old\n');
  });

  it('removes the preceding line ending with a final root that has no ending', () => {
    const editor = new TaskBlockEditor();
    const source = 'note\n- [ ] final';

    expect(editor.deleteRoot(source, expectDefined(editor.rootBlocks(source)[0]))).toBe('note');
  });

  it.each([
    [
      'append mode',
      '# Note\n\nbody',
      '- [ ] task',
      { type: 'append' } as const,
      '# Note\n\nbody\n- [ ] task',
    ],
    [
      'an existing section',
      '# Note\n## Tasks\n- [ ] existing\n## Notes\nblah',
      '- [ ] task',
      { type: 'section', heading: '## Tasks' } as const,
      '# Note\n## Tasks\n- [ ] task\n- [ ] existing\n## Notes\nblah',
    ],
    [
      'a newly-created section',
      '# Note\nbody',
      '- [ ] task',
      { type: 'section', heading: '## Tasks' } as const,
      '## Tasks\n- [ ] task\n# Note\nbody',
    ],
    [
      'a blank section name falling back to append',
      'body',
      '- [ ] task',
      { type: 'section', heading: '   ' } as const,
      'body\n- [ ] task',
    ],
    [
      'a contiguous task aggregate',
      '## Tasks\nexisting',
      '- [ ] parent\n\t- [ ] child',
      { type: 'section', heading: '## Tasks' } as const,
      '## Tasks\n- [ ] parent\n\t- [ ] child\nexisting',
    ],
  ])(
    'inserts a root block through %s',
    (
      ...[_case, source, block, insertion, expected]: readonly [
        string,
        string,
        string,
        Parameters<TaskBlockEditor['insertRootBlock']>[2],
        string,
      ]
    ) => {
      expect(new TaskBlockEditor().insertRootBlock(source, block, insertion)?.content).toBe(
        expected,
      );
    },
  );

  it.each([
    [
      'a parent and its complete nested range without touching the following root',
      '- [ ] parent\n  - [ ] child\n- [ ] sibling',
      0,
      '- [ ] sibling',
    ],
    [
      'a blockquote parent and its quoted descendants',
      '> - [ ] parent\n> \t- [ ] child\n> \t- [ ] child2\n> - [ ] sibling',
      0,
      '> - [ ] sibling',
    ],
    [
      'one flat blockquote task while preserving its siblings',
      '> - [ ] A\n> - [ ] B\n> - [ ] C',
      1,
      '> - [ ] A\n> - [ ] C',
    ],
    [
      'a quoted task without consuming the following plain-list aggregate',
      '> - [ ] quoted\n- [ ] plain next\n  - [ ] plain sub',
      0,
      '- [ ] plain next\n  - [ ] plain sub',
    ],
  ])('deletes %s', (_case, source, rootIndex, expected) => {
    const editor = new TaskBlockEditor();
    const block = editor.rootBlocks(source)[rootIndex];

    expect(block).toBeDefined();
    expect(editor.deleteRoot(source, expectDefined(block))).toBe(expected);
  });

  it('keeps the complete root aggregate and CRLF when replacing its task line', () => {
    const editor = new TaskBlockEditor();
    const source = '- [ ] root\r\n  - description\r\n  - [ ] child\r\n- [ ] next\r\n';
    const blocks = editor.rootBlocks(source);

    expect(blocks.map((block) => block.source)).toEqual([
      '- [ ] root\r\n  - description\r\n  - [ ] child',
      '- [ ] next',
    ]);
    expect(editor.replaceLine(source, expectDefined(blocks[0]), 0, '- [ ] changed').content).toBe(
      '- [ ] changed\r\n  - description\r\n  - [ ] child\r\n- [ ] next\r\n',
    );
  });

  it('ends a root revision at the first non-child structural boundary', () => {
    const editor = new TaskBlockEditor();
    const blocks = editor.rootBlocks('- [ ] root\n  - [ ] child\n## heading\n- [ ] next\n');

    expect(blocks.map((block) => block.source)).toEqual([
      '- [ ] root\n  - [ ] child',
      '- [ ] next',
    ]);
  });

  it('applies structural edits synchronously while preserving the file newline boundary', () => {
    const editor = new TaskBlockEditor();
    const source = '- [ ] root\n  - > description';
    const block = expectDefined(editor.rootBlocks(source)[0]);
    const target = {
      relativeLine: 0,
      lineCount: 2,
      childRanges: [],
      description: 'description',
    };

    const cleared = editor.edit(source, block, target, {
      type: 'set-description',
      text: null,
    });
    expect(cleared).toMatchObject({ type: 'changed', content: '- [ ] root' });

    const changed = cleared.type === 'changed' ? cleared : undefined;
    const added = editor.edit(
      expectDefined(changed).content,
      expectDefined(changed).block,
      { relativeLine: 0, lineCount: 1, childRanges: [] },
      {
        type: 'add-comment',
        text: 'note',
        stamp: atomDateTime('2026-07-14T12:34:56+07:00'),
      },
    );
    expect(added).toMatchObject({
      type: 'changed',
      content: '- [ ] root\n\t- 2026-07-14T12:34:56+07:00: note',
    });
  });

  it.each([
    '2026-07-13',
    '2026-07-13T10:20:30Z',
    '2026-07-13T10:20:30.123Z',
    '2026-07-13T17:20:30+07:00',
  ])('preserves the exact %s prefix while updating comment text', (stamp) => {
    const editor = new TaskBlockEditor();
    const source = `- [ ] root\n  - ${stamp}: old`;
    const block = expectDefined(editor.rootBlocks(source)[0]);
    const result = editor.edit(
      source,
      block,
      { relativeLine: 0, lineCount: 2, childRanges: [] },
      {
        type: 'update-comment',
        relativeLine: 1,
        originalMarkdown: `  - ${stamp}: old`,
        text: 'new',
      },
    );

    expect(result).toMatchObject({ type: 'changed', content: `- [ ] root\n  - ${stamp}: new` });
  });

  it('does not consume an invalid Atom-looking prefix when editing an undated comment', () => {
    const editor = new TaskBlockEditor();
    const source = '- [ ] root\n  - 2026-07-13T25:20:30Z: old';
    const block = expectDefined(editor.rootBlocks(source)[0]);
    const result = editor.edit(
      source,
      block,
      { relativeLine: 0, lineCount: 2, childRanges: [] },
      {
        type: 'update-comment',
        relativeLine: 1,
        originalMarkdown: '  - 2026-07-13T25:20:30Z: old',
        text: 'new',
      },
    );

    expect(result).toMatchObject({ type: 'changed', content: '- [ ] root\n  - new' });
  });

  it('refuses a comment edit when relative-line and original-Markdown evidence disagree', () => {
    const editor = new TaskBlockEditor();
    const source = '- [ ] root\r\n  - 2026-07-13: duplicate\r\n  - 2026-07-13: duplicate\r\n';
    const block = expectDefined(editor.rootBlocks(source)[0]);
    const result = editor.edit(
      source,
      block,
      { relativeLine: 0, lineCount: 3, childRanges: [] },
      {
        type: 'update-comment',
        relativeLine: 2,
        originalMarkdown: '  - 2026-07-13: stale\r',
        text: 'replacement',
      },
    );

    expect(result).toEqual({ type: 'conflict' });
  });

  it('adds a quoted child without changing CRLF or the missing final newline', () => {
    const editor = new TaskBlockEditor();
    const source = '>\t12) [ ] root\r\n>\t  * [ ] existing';
    const block = expectDefined(editor.rootBlocks(source)[0]);
    const result = editor.edit(
      source,
      block,
      { relativeLine: 0, lineCount: 2, childRanges: [{ from: 1, to: 1 }] },
      { type: 'add-subtask', text: 'new [[child]]' },
    );

    expect(result).toMatchObject({
      type: 'changed',
      content: '>\t12) [ ] root\r\n>\t  * [ ] existing\r\n>\t  - [ ] new [[child]]',
    });
  });

  it('rejects a blank subtask before changing the source block', () => {
    const editor = new TaskBlockEditor();
    const source = '- [ ] root\n';
    const block = expectDefined(editor.rootBlocks(source)[0]);

    expect(
      editor.edit(
        source,
        block,
        { relativeLine: 0, lineCount: 1, childRanges: [] },
        { type: 'add-subtask', text: '   ' },
      ),
    ).toEqual({ type: 'invalid', field: 'subtask' });
  });

  it('deletes the exact duplicate child and all of its descendants', () => {
    const editor = new TaskBlockEditor();
    const source =
      '- [ ] root\n' + '  - [ ] duplicate\n' + '    - [ ] descendant\n' + '  - [ ] duplicate\n';
    const block = expectDefined(editor.rootBlocks(source)[0]);
    const result = editor.edit(
      source,
      block,
      {
        relativeLine: 0,
        lineCount: 4,
        childRanges: [
          { from: 1, to: 2 },
          { from: 3, to: 3 },
        ],
      },
      {
        type: 'delete-subtask',
        relativeLine: 1,
        originalBlock: '  - [ ] duplicate\n    - [ ] descendant',
      },
    );

    expect(result).toMatchObject({
      type: 'changed',
      content: '- [ ] root\n  - [ ] duplicate\n',
    });
  });

  it('reorders only exact immediate-child blocks and preserves mixed indentation', () => {
    const editor = new TaskBlockEditor();
    const source =
      '12) [ ] root\r\n' + '\t* [ ] first\r\n' + '\t  + [ ] nested\r\n' + '    3. [ ] second\r\n';
    const block = expectDefined(editor.rootBlocks(source)[0]);
    const result = editor.edit(
      source,
      block,
      {
        relativeLine: 0,
        lineCount: 4,
        childRanges: [
          { from: 1, to: 2 },
          { from: 3, to: 3 },
        ],
      },
      {
        type: 'reorder-subtask',
        source: {
          relativeLine: 1,
          originalBlock: '\t* [ ] first\r\n\t  + [ ] nested',
        },
        target: { relativeLine: 3, originalBlock: '    3. [ ] second' },
        placement: 'after',
      },
    );

    expect(result).toMatchObject({
      type: 'changed',
      content:
        '12) [ ] root\r\n' + '    3. [ ] second\r\n' + '\t* [ ] first\r\n' + '\t  + [ ] nested\r\n',
    });
  });

  it('restores a mixed-marker child subtree without changing neighboring source', () => {
    const editor = new TaskBlockEditor();
    const source = '12) [ ] root\r\n  + [ ] sibling\r\n- [ ] neighbor\r\n';
    const result = editor.edit(
      source,
      expectDefined(editor.rootBlocks(source)[0]),
      {
        relativeLine: 0,
        lineCount: 2,
        childRanges: [{ from: 1, to: 1 }],
      },
      {
        type: 'restore-subtask',
        markdown: '  * [ ] restored\r\n    2. [x] nested',
        placement: {
          relativeLine: 1,
          before: { relativeLine: 1, originalBlock: '  + [ ] sibling' },
          lineEnding: '\r\n',
        },
      },
    );
    expect(result).toMatchObject({
      type: 'changed',
      content:
        '12) [ ] root\r\n  * [ ] restored\r\n    2. [x] nested\r\n  + [ ] sibling\r\n- [ ] neighbor\r\n',
    });
  });

  it('refuses structural edits whose exact child evidence is stale', () => {
    const editor = new TaskBlockEditor();
    const source = '- [ ] root\n  - [ ] current\n';
    const block = expectDefined(editor.rootBlocks(source)[0]);

    expect(
      editor.edit(
        source,
        block,
        { relativeLine: 0, lineCount: 2, childRanges: [{ from: 1, to: 1 }] },
        { type: 'delete-subtask', relativeLine: 1, originalBlock: '  - [ ] stale' },
      ),
    ).toEqual({ type: 'conflict' });
  });
});

describe('TaskBlockEditor description links', () => {
  const editor = new TaskBlockEditor();
  const content = '- [ ] task\n  - > see [a\n  - > b](c) and [[d]]\n';
  const block = expectDefined(editor.rootBlocks(content)[0]);
  const target = {
    relativeLine: 0,
    lineCount: 3,
    childRanges: [],
    description: 'see [a\nb](c) and [[d]]',
  };

  it('finds a link in the line that holds it', () => {
    expect(editor.descriptionLink(content, block, target, 1)).toEqual({
      type: 'ready',
      relativeLine: 2,
      column: 16,
      raw: '[[d]]',
    });
  });

  it.each([
    ['a link that crosses a line break', 0],
    ['an occurrence past the last link', 2],
  ])('refuses %s', (_case, occurrence) => {
    expect(editor.descriptionLink(content, block, target, occurrence)).toEqual({ type: 'invalid' });
  });

  it("reports a conflict when the lines do not read as the target's description", () => {
    expect(
      editor.descriptionLink(content, block, { ...target, description: 'see [[d]]' }, 0),
    ).toEqual({ type: 'conflict' });
  });
});

describe('TaskLocator', () => {
  it('disambiguates identical blocks only with a matching current authority ref', () => {
    const authority = new TaskRefAuthority('duplicate-locator');
    const locator = new TaskLocator(authority);
    const blocks = new TaskBlockEditor().rootBlocks('- [ ] Same\n- [ ] Same\n');
    const ref = { filePath: 'tasks.md', line: 1, revision: authority.revision('- [ ] Same') };

    expect(locator.locate(blocks, ref)).toMatchObject({ type: 'ambiguous' });
    expect(locator.locate(blocks, ref, ref)).toMatchObject({ type: 'exact', block: { line: 1 } });
    for (const current of [
      { ...ref, line: 0 },
      { ...ref, filePath: 'other.md' },
      { ...ref, revision: authority.mintRevision('- [ ] Same') },
    ])
      expect(locator.locate(blocks, ref, current)).toMatchObject({ type: 'ambiguous' });
  });

  it('decodes legacy separator-free revisions and rejects non-string JSON payloads', () => {
    const locator = new TaskLocator();

    expect(locator.exactSource('block:"legacy source"')).toBe('legacy source');
    expect(locator.exactSource('block:fingerprint:42')).toBeUndefined();
  });

  it('uses the line hint, recovers unique drift, and reports duplicate exact blocks as ambiguous', () => {
    const locator = new TaskLocator(() => 'same-fingerprint');
    const editor = new TaskBlockEditor();
    const original = expectDefined(editor.rootBlocks('- [ ] wanted\n')[0]);
    const ref = { filePath: 'tasks.md', line: 0, revision: locator.revision(original.source) };

    expect(locator.locate(editor.rootBlocks('- [ ] wanted\n'), ref)).toMatchObject({
      type: 'exact',
    });
    expect(locator.locate(editor.rootBlocks('heading\n- [ ] wanted\n'), ref)).toMatchObject({
      type: 'exact',
      block: { line: 1 },
    });
    expect(locator.locate(editor.rootBlocks('- [ ] wanted\n- [ ] wanted\n'), ref)).toMatchObject({
      type: 'ambiguous',
      blocks: [{ line: 0 }, { line: 1 }],
    });
  });

  it('never authorizes a write from a colliding fingerprint without exact source confirmation', () => {
    const locator = new TaskLocator(() => 'collision');
    const editor = new TaskBlockEditor();
    const first = expectDefined(editor.rootBlocks('- [ ] first\n')[0]);
    const second = expectDefined(editor.rootBlocks('- [ ] second\n')[0]);
    const ref = { filePath: 'tasks.md', line: 0, revision: locator.revision(first.source) };

    expect(locator.revision(first.source)).not.toBe(locator.revision(second.source));
    expect(locator.locate([second], ref)).toEqual({ type: 'conflict', block: second });
  });
});

/**
 * A new nested line has to join the indentation the note already uses, so a plugin write never
 * leaves one node with children at two different indents.
 */
describe('TaskBlockEditor nested line indentation', () => {
  const STAMP = atomDateTime('2026-07-14T12:34:56+07:00');

  function written(source: string, lineCount: number, edit: 'comment' | 'subtask'): string {
    const editor = new TaskBlockEditor();
    const block = expectDefined(editor.rootBlocks(source)[0]);
    const result = editor.edit(
      source,
      block,
      { relativeLine: 0, lineCount, childRanges: [] },
      edit === 'comment'
        ? { type: 'add-comment', text: 'note', stamp: STAMP }
        : { type: 'add-subtask', text: 'child' },
    );
    if (result.type !== 'changed') throw new Error(`expected a change, saw ${result.type}`);
    return result.content;
  }

  const ADDED = { comment: '- 2026-07-14T12:34:56+07:00: note', subtask: '- [ ] child' } as const;

  it.each(['comment', 'subtask'] as const)('follows a four space child for a new %s', (edit) => {
    const source = '- [ ] root\n    - [ ] existing\n';

    expect(written(source, 2, edit)).toBe(`${source}    ${ADDED[edit]}\n`);
  });

  it.each(['comment', 'subtask'] as const)('follows a tab indented child for a new %s', (edit) => {
    const source = '- [ ] root\n\t- [ ] existing\n';

    expect(written(source, 2, edit)).toBe(`${source}\t${ADDED[edit]}\n`);
  });

  it.each(['comment', 'subtask'] as const)('follows a quoted child for a new %s', (edit) => {
    const source = '> - [ ] root\n>     - [ ] existing\n';

    expect(written(source, 2, edit)).toBe(`${source}>     ${ADDED[edit]}\n`);
  });

  it.each(['comment', 'subtask'] as const)(
    'follows an existing entry line for a new %s',
    (edit) => {
      const entry = '\t- 2026-07-14T09:00:00+07:00 → 2026-07-14T10:00:00+07:00\n';

      // The entry closes the node, so the new line takes its indentation and its place above it.
      expect(written(`- [ ] root\n${entry}`, 2, edit)).toBe(
        `- [ ] root\n\t${ADDED[edit]}\n${entry}`,
      );
    },
  );

  it.each(['comment', 'subtask'] as const)(
    'defaults to a tab without a nested line for a %s',
    (edit) => {
      const source = '- [ ] root\n';

      expect(written(source, 1, edit)).toBe(`${source}\t${ADDED[edit]}\n`);
    },
  );

  it.each(['comment', 'subtask'] as const)(
    'follows the first child past a blank line for a %s',
    (edit) => {
      const source = '- [ ] root\n\n\t- [ ] existing\n';

      expect(written(source, 3, edit)).toBe(`${source}\t${ADDED[edit]}\n`);
    },
  );

  it.each(['comment', 'subtask'] as const)(
    'follows the shallowest child, not a grandchild, for a %s',
    (edit) => {
      const source = '- [ ] root\n    - [ ] existing\n        - [ ] deeper\n';

      expect(written(source, 3, edit)).toBe(`${source}    ${ADDED[edit]}\n`);
    },
  );
});

/**
 * A node reads top to bottom as description, subtasks, comments and then its tracking lines, so a
 * new line joins the group it belongs to instead of landing at the end of everything. Only the new
 * line moves; the note's existing lines keep their exact places and bytes.
 */
describe('TaskBlockEditor content order', () => {
  const STAMP = atomDateTime('2026-07-14T12:34:56+07:00');
  const COMMENT = '- 2026-07-14T12:34:56+07:00: note';
  const SUBTASK = '- [ ] child';

  function inserted(
    source: string,
    target: { relativeLine: number; lineCount: number },
    edit: 'comment' | 'subtask',
  ): string {
    const editor = new TaskBlockEditor();
    const block = expectDefined(editor.rootBlocks(source)[0]);
    const result = editor.edit(
      source,
      block,
      { ...target, childRanges: [] },
      edit === 'comment'
        ? { type: 'add-comment', text: 'note', stamp: STAMP }
        : { type: 'add-subtask', text: 'child' },
    );
    if (result.type !== 'changed') throw new Error(`expected a change, saw ${result.type}`);
    return result.content;
  }

  const ENTRY = '  - 2026-07-14T09:00:00+07:00 → 2026-07-14T10:00:00+07:00';
  const CHILD_ENTRY = '    - 2026-07-14T09:00:00+07:00 → 2026-07-14T10:00:00+07:00';
  const OPEN_ENTRY = '  - 2026-07-14T11:00:00+07:00 →';
  const EARLIER = '  - 2026-07-13T09:00:00+07:00: earlier';
  const ADDED_COMMENT = `  ${COMMENT}`;
  const ADDED_SUBTASK = `  ${SUBTASK}`;

  /** The exact bytes of a note written as lines, with the final newline a note normally has. */
  const note = (...lines: readonly string[]): string => `${lines.join('\n')}\n`;

  it.each(['  - > about', '  - [ ] existing'])(
    'keeps a subtask outside a fenced example after %s',
    (anchor) => {
      const example = ['  ```md', '    - [ ] phantom', '    - > example description', '  ```'];
      const source = note('- [ ] root', anchor, ...example);
      expect(inserted(source, { relativeLine: 0, lineCount: 6 }, 'subtask')).toBe(
        note('- [ ] root', anchor, ADDED_SUBTASK, ...example),
      );
    },
  );

  it('keeps the complete fenced example inside its last real subtask', () => {
    const example = ['    ```md', '  - [ ] phantom', '    ```'];
    const source = note('- [ ] root', '  - [ ] existing', ...example, EARLIER);
    expect(inserted(source, { relativeLine: 0, lineCount: 6 }, 'subtask')).toBe(
      note('- [ ] root', '  - [ ] existing', ...example, ADDED_SUBTASK, EARLIER),
    );
  });

  it('puts a comment above the closing run of tracking lines', () => {
    const source = note(
      '- [ ] root',
      '  - > about',
      '  - [ ] existing',
      EARLIER,
      ENTRY,
      OPEN_ENTRY,
    );

    expect(inserted(source, { relativeLine: 0, lineCount: 6 }, 'comment')).toBe(
      note(
        '- [ ] root',
        '  - > about',
        '  - [ ] existing',
        EARLIER,
        ADDED_COMMENT,
        ENTRY,
        OPEN_ENTRY,
      ),
    );
  });

  it('appends a comment when the node ends with a subtask rather than a tracking line', () => {
    const source = note('- [ ] root', ENTRY, '  - [ ] existing');

    expect(inserted(source, { relativeLine: 0, lineCount: 3 }, 'comment')).toBe(
      note('- [ ] root', ENTRY, '  - [ ] existing', ADDED_COMMENT),
    );
  });

  it('reads the closing run of a sub-task against that sub-task, not its parent', () => {
    const source = note('- [ ] root', '  - [ ] existing', CHILD_ENTRY, ENTRY);

    expect(inserted(source, { relativeLine: 1, lineCount: 2 }, 'comment')).toBe(
      note('- [ ] root', '  - [ ] existing', `    ${COMMENT}`, CHILD_ENTRY, ENTRY),
    );
  });

  it('leaves the entries a sub-task owns out of the parent closing run', () => {
    const source = note('- [ ] root', '  - [ ] existing', CHILD_ENTRY);

    expect(inserted(source, { relativeLine: 0, lineCount: 3 }, 'comment')).toBe(
      note('- [ ] root', '  - [ ] existing', CHILD_ENTRY, ADDED_COMMENT),
    );
  });

  it('puts a new subtask under the last subtask the node already has', () => {
    const source = note(
      '- [ ] root',
      '  - > about',
      '  - [ ] first',
      '    - > about the first',
      '  - [ ] second',
      EARLIER,
      ENTRY,
    );

    expect(inserted(source, { relativeLine: 0, lineCount: 7 }, 'subtask')).toBe(
      note(
        '- [ ] root',
        '  - > about',
        '  - [ ] first',
        '    - > about the first',
        '  - [ ] second',
        ADDED_SUBTASK,
        EARLIER,
        ENTRY,
      ),
    );
  });

  it('puts the first subtask of a node under its description', () => {
    const source = note('- [ ] root', '  - > about', '  - > and more', EARLIER);

    expect(inserted(source, { relativeLine: 0, lineCount: 4 }, 'subtask')).toBe(
      note('- [ ] root', '  - > about', '  - > and more', ADDED_SUBTASK, EARLIER),
    );
  });

  it('puts the first subtask of a node with no description right under its own line', () => {
    const source = note('- [ ] root', EARLIER, ENTRY);

    expect(inserted(source, { relativeLine: 0, lineCount: 3 }, 'subtask')).toBe(
      note('- [ ] root', ADDED_SUBTASK, EARLIER, ENTRY),
    );
  });

  it('keeps CRLF and a missing final newline while inserting above the closing run', () => {
    const source = `- [ ] root\r\n  - [ ] existing\r\n${ENTRY}`;

    expect(inserted(source, { relativeLine: 0, lineCount: 3 }, 'comment')).toBe(
      `- [ ] root\r\n  - [ ] existing\r\n  ${COMMENT}\r\n${ENTRY}`,
    );
  });

  it('keeps a quoted tab indented node together when a subtask joins it', () => {
    const source = '>\t- [ ] root\r\n>\t  - 2026-07-14T09:00:00+07:00 →\r\n';

    expect(inserted(source, { relativeLine: 0, lineCount: 2 }, 'subtask')).toBe(
      `>\t- [ ] root\r\n>\t  ${SUBTASK}\r\n>\t  - 2026-07-14T09:00:00+07:00 →\r\n`,
    );
  });

  it('keeps a blank line inside the block where the note put it', () => {
    const source = note('- [ ] root', '  - > about', '', ENTRY);

    expect(inserted(source, { relativeLine: 0, lineCount: 4 }, 'comment')).toBe(
      note('- [ ] root', '  - > about', '', ADDED_COMMENT, ENTRY),
    );
  });

  /**
   * A hand-edited note spaces its lines out however it likes, and a blank line says nothing about
   * where the tracking lines begin, so the run reads through one instead of ending at it.
   */
  it('reads the closing run through a blank line between two entries', () => {
    const source = note('- [ ] root', '  - [ ] existing', ENTRY, '', OPEN_ENTRY);

    expect(inserted(source, { relativeLine: 0, lineCount: 5 }, 'comment')).toBe(
      note('- [ ] root', '  - [ ] existing', ADDED_COMMENT, ENTRY, '', OPEN_ENTRY),
    );
  });

  it('leaves a blank line that trails the entries outside the block alone', () => {
    const source = note('- [ ] root', '  - [ ] existing', ENTRY, '');

    expect(inserted(source, { relativeLine: 0, lineCount: 3 }, 'comment')).toBe(
      note('- [ ] root', '  - [ ] existing', ADDED_COMMENT, ENTRY, ''),
    );
  });

  it('puts the comment under a blank line that follows an earlier comment', () => {
    const source = note('- [ ] root', EARLIER, '', ENTRY);

    expect(inserted(source, { relativeLine: 0, lineCount: 4 }, 'comment')).toBe(
      note('- [ ] root', EARLIER, '', ADDED_COMMENT, ENTRY),
    );
  });

  it('puts a linked subtask under the last subtask and still reports its line', () => {
    const editor = new TaskBlockEditor();
    const source = note('- [ ] root', '  - [ ] existing', EARLIER, ENTRY);
    const result = editor.createDependencySubtask(
      new TaskMarkdownCodec(canonicalStatusCatalog()),
      source,
      expectDefined(editor.rootBlocks(source)[0]),
      {
        type: 'create-dependency-subtask',
        current: { relativeLine: 0, lineCount: 4, childRanges: [] },
        direction: 'blocks',
        text: 'New',
        currentId: 'root_id',
      },
    );

    expect(result).toMatchObject({
      type: 'changed',
      content: note(
        '- [ ] root 🆔 root_id',
        '  - [ ] existing',
        '  - [ ] New ⛔ root_id',
        EARLIER,
        ENTRY,
      ),
      createdChildRelativeLine: 2,
    });
  });
});

it('inserts after complete child comments with reformatted quote continuations', () => {
  const editor = new TaskBlockEditor();
  const source =
    '   >   > - [ ] Root\n   >   >   - [ ] Child\n   >   >     - head\n> >       tail\n   >   >   - root note';
  const result = editor.edit(
    source,
    expectDefined(editor.rootBlocks(source)[0]),
    { relativeLine: 0, lineCount: 5, childRanges: [{ from: 1, to: 3 }] },
    { type: 'add-subtask', text: 'Added' },
  );
  expect(result).toMatchObject({
    type: 'changed',
    content:
      '   >   > - [ ] Root\n   >   >   - [ ] Child\n   >   >     - head\n> >       tail\n   >   >   - [ ] Added\n   >   >   - root note',
  });
});

describe('editor occurrence line evidence', () => {
  it('omits occurrence maps when restoring a removed tracking entry', () => {
    const editor = new TaskBlockEditor();
    const content = '- [ ] Root\n  - [ ] Child';
    const block = expectDefined(editor.rootBlocks(content)[0]);
    const result = editor.edit(
      content,
      block,
      { relativeLine: 0, lineCount: 2, childRanges: [{ from: 1, to: 1 }] },
      { type: 'restore-time-entry', markdown: '  - 2026-08-01T10:00:00Z →', relativeLine: 1 },
      true,
    );
    expect(result).toMatchObject({
      type: 'changed',
      content: '- [ ] Root\n  - 2026-08-01T10:00:00Z →\n  - [ ] Child',
    });
    expect(result).not.toHaveProperty('nodeMap');
  });

  it('maps the edited deep task line explicitly without comparing task text', () => {
    const editor = new TaskBlockEditor();
    const content = '- [ ] Same\n  - [ ] Same\n    - [ ] Same\n  - [ ] Same';
    const block = expectDefined(editor.rootBlocks(content)[0]);
    expect(editor.replaceLine(content, block, 2, '    - [x] Edited', true).nodeMap).toEqual([
      { beforeOffset: 0, afterOffset: 0 },
      { beforeOffset: 1, afterOffset: 1 },
      { beforeOffset: 2, afterOffset: 2 },
      { beforeOffset: 3, afterOffset: 3 },
    ]);
    expect(editor.replaceLine(content, block, 2, '    - [x] Edited').nodeMap).toBeUndefined();
  });
  it('maps physical node survival after deleting a multiline comment before descendants', () => {
    const editor = new TaskBlockEditor();
    const content =
      '- [ ] Root\n  - 2026-08-01: comment\n    continuation\n  - [ ] Child\n    - [ ] Grandchild';
    const block = expectDefined(editor.rootBlocks(content)[0]);
    const result = editor.edit(
      content,
      block,
      { relativeLine: 0, lineCount: 5, childRanges: [{ from: 3, to: 4 }] },
      {
        type: 'delete-comment',
        relativeLine: 1,
        originalMarkdown: '  - 2026-08-01: comment\n    continuation',
      },
      true,
    );
    expect(result).toMatchObject({
      type: 'changed',
      nodeMap: [
        { beforeOffset: 0, afterOffset: 0 },
        { beforeOffset: 3, afterOffset: 1 },
        { beforeOffset: 4, afterOffset: 2 },
      ],
    });
  });
});
