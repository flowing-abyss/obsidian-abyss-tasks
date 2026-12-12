// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseLinks } from '../../src/markdown/links';
import { parseTaskLineSourceModel } from '../../src/tasks/domain/taskLineSourceModel';
import type { TaskRef } from '../../src/tasks/domain/types';
import { durationMinutes, localDate, localTime } from '../../src/tasks/domain/validation';
import { applyTaskCommand } from '../../src/tasks/infrastructure/markdown/applyTaskCommand';
import {
  TaskMarkdownCodec,
  type LineEditResult,
  type ParsedTaskLine,
  type SourceSpan,
  type TaskSpanKind,
} from '../../src/tasks/infrastructure/markdown/TaskMarkdownCodec';
import { canonicalStatusCatalog, interleavedRatio } from '../helpers';
import { seededRandom } from '../support/seededRandom';
import { expectDefined } from './../helpers';

const codec = new TaskMarkdownCodec(canonicalStatusCatalog());
const location = { filePath: 'Projects/Test.md', line: 4 };
const ref: TaskRef = { ...location, revision: 'test-revision' };

function parse(source: string): ParsedTaskLine {
  const parsed = codec.parseLine(source, location);
  expect(parsed).not.toBeNull();
  return expectDefined(parsed);
}

function spanText(parsed: ParsedTaskLine, kind: TaskSpanKind | 'malformed-known'): string[] {
  return parsed.spans
    .filter((span) => span.kind === kind)
    .map((span) => parsed.original.slice(span.from, span.to));
}

function expectLosslessPartition(parsed: ParsedTaskLine): void {
  expect(parsed.spans[0]?.from).toBe(0);
  for (let i = 1; i < parsed.spans.length; i++) {
    expect(parsed.spans[i]?.from).toBe(parsed.spans[i - 1]?.to);
  }
  expect(parsed.spans[parsed.spans.length - 1]?.to).toBe(parsed.original.length);
  expect(parsed.spans.map((span) => parsed.original.slice(span.from, span.to)).join('')).toBe(
    parsed.original,
  );
}

type AuthoritativePartition = Pick<
  ParsedTaskLine,
  | 'statusSymbol'
  | 'markdownTitle'
  | 'tags'
  | 'dependencyId'
  | 'dependsOn'
  | 'spans'
  | 'occurrences'
  | 'planning'
  | 'priority'
  | 'recurrence'
  | 'onCompletion'
  | 'onCompletionExplicit'
>;

function authoritativePartition(parsed: AuthoritativePartition): readonly unknown[] {
  return [
    parsed.statusSymbol,
    parsed.markdownTitle,
    parsed.tags,
    parsed.dependencyId,
    parsed.dependsOn,
    parsed.spans,
    parsed.occurrences,
    parsed.planning,
    parsed.priority,
    parsed.recurrence,
    parsed.onCompletion,
    parsed.onCompletionExplicit,
  ];
}

const REFUSED_LINK_EDIT: LineEditResult = {
  type: 'invalid',
  issues: [{ code: 'invalid-target', field: 'link' }],
};

function changedLine(content: string): LineEditResult {
  return { type: 'changed', content };
}

/**
 * Checks the links the panel shows in the title of `source`, as their text and index, and the
 * edit of each one and of the occurrence after the last, with the replacement `[[X]]`.
 */
function expectTitleLinkEdits(
  source: string,
  shown: ReadonlyArray<readonly [string, number]>,
  edits: readonly LineEditResult[],
): void {
  expect(parseLinks(parse(source).markdownTitle).map((link) => [link.raw, link.index])).toEqual(
    shown,
  );
  expect(edits).toHaveLength(shown.length + 1);
  expect(
    edits.map((_edit, occurrence) =>
      codec.applyLineEdit(source, { type: 'edit-link', occurrence, replacement: '[[X]]' }),
    ),
  ).toEqual(edits);
}

describe('TaskMarkdownCodec', () => {
  describe('dependency metadata edits', () => {
    const target = { type: 'task' as const, ref };

    it.each([
      [
        '- [ ] Task 🆔 first 🆔 second',
        { type: 'set-dependency-id' as const, value: 'next' },
        'duplicate-field',
        'dependency-id',
      ],
      [
        '- [ ] Task 🆔 bad.id',
        { type: 'set-dependency-id' as const, value: 'next' },
        'invalid-target',
        'dependency-id',
      ],
      [
        '- [ ] Task ⛔ first ⛔ second',
        { type: 'set-depends-on' as const, values: ['next'] },
        'duplicate-field',
        'depends-on',
      ],
      [
        '- [ ] Task ⛔ bad.id',
        { type: 'set-depends-on' as const, values: ['next'] },
        'invalid-target',
        'depends-on',
      ],
    ])('rejects ambiguous or malformed dependency carriers: %s', (source, edit, code, field) => {
      expect(codec.applyLineEdit(source, edit)).toEqual({
        type: 'invalid',
        issues: [{ code, field }],
      });
    });

    it('inserts dependency carriers in canonical order before a terminal block id', () => {
      const source = '- [ ] Task custom 🔁 every day 🏁 keep ^block\r\n';
      const withId = applyTaskCommand(codec, source, {
        type: 'set-dependency-id',
        target,
        id: 'task_01',
      });

      expect(withId).toEqual({
        type: 'changed',
        content: '- [ ] Task custom 🔁 every day 🏁 keep 🆔 task_01 ^block\r\n',
      });
      expect(
        applyTaskCommand(
          codec,
          (withId as Extract<typeof withId, { readonly type: 'changed' }>).content,
          {
            type: 'set-depends-on',
            target,
            ids: ['first', 'second', 'first'],
          },
        ),
      ).toEqual({
        type: 'changed',
        content:
          '- [ ] Task custom 🔁 every day 🏁 keep 🆔 task_01 ⛔ first, second, first ^block\r\n',
      });
    });

    it('replaces and removes carriers without reordering or deduplicating dependency ids', () => {
      const source = '- [ ] Task custom 🆔 old ⛔ first, second, first ^block\r\n';

      expect(
        applyTaskCommand(codec, source, {
          type: 'set-dependency-id',
          target,
          id: 'new-id',
        }),
      ).toEqual({
        type: 'changed',
        content: '- [ ] Task custom 🆔 new-id ⛔ first, second, first ^block\r\n',
      });
      expect(
        applyTaskCommand(codec, source, {
          type: 'set-depends-on',
          target,
          ids: ['second', 'second', 'third'],
        }),
      ).toEqual({
        type: 'changed',
        content: '- [ ] Task custom 🆔 old ⛔ second, second, third ^block\r\n',
      });
      expect(
        applyTaskCommand(codec, '- [ ] Task 🆔 old\r\n', {
          type: 'set-dependency-id',
          target,
          id: '',
        }),
      ).toEqual({ type: 'changed', content: '- [ ] Task\r\n' });
      expect(
        applyTaskCommand(codec, '- [ ] Task ⛔ first, first\r\n', {
          type: 'set-depends-on',
          target,
          ids: [],
        }),
      ).toEqual({ type: 'changed', content: '- [ ] Task\r\n' });
    });

    it('preserves unsupported pictographic spans while editing dependency carriers', () => {
      const source = '- [ ] Task 🧩 future 🆔 old ^block\r\n';
      const result = applyTaskCommand(codec, source, {
        type: 'set-depends-on',
        target,
        ids: ['old', 'old'],
      });

      expect(result).toEqual({
        type: 'changed',
        content: '- [ ] Task 🧩 future 🆔 old ⛔ old, old ^block\r\n',
      });
      const parsed = parse(
        (result as Extract<typeof result, { readonly type: 'changed' }>).content,
      );
      expect(spanText(parsed, 'unknown')).toContain('🧩');
      expect(parsed.markdownTitle).toBe('Task 🧩 future');
    });

    it.each([
      ['multiline source', '- [ ] Task ⛔ id 📅 2026-09-06\n- [ ] Injected'],
      ['invalid syntax', 'Task ⛔ id 📅 2026-09-06'],
      ['wrong ID count', '- [ ] Task ⛔ id, extra 📅 2026-09-06'],
      ['wrong ID', '- [ ] Task ⛔ other 📅 2026-09-06'],
      ['changed title', '- [ ] Changed ⛔ id 📅 2026-09-06'],
      ['changed metadata', '- [ ] Task ⛔ id 📅 2026-09-07'],
      ['ambiguous carrier', '- [ ] Task ⛔ id ⛔ other 📅 2026-09-06'],
    ])('rejects dependency recovery with %s', (_kind, restoreSource) => {
      expect(
        applyTaskCommand(codec, '- [ ] Task 📅 2026-09-06', {
          type: 'set-depends-on',
          target,
          ids: ['id'],
          restoreSource,
        }),
      ).toEqual({
        type: 'invalid',
        issues: [{ code: 'invalid-target', field: 'depends-on' }],
      });
    });

    it('restores exact dependency source only when the codec proves every changed byte', () => {
      expect(
        applyTaskCommand(codec, '- [ ] Task 🧩 future  📅 2026-09-06 ^block', {
          type: 'set-depends-on',
          target,
          ids: ['id'],
          restoreSource: '- [ ] Task 🧩 future  ⛔️  id 📅 2026-09-06 ^block',
        }),
      ).toEqual({
        type: 'changed',
        content: '- [ ] Task 🧩 future  ⛔️  id 📅 2026-09-06 ^block',
      });
    });

    it.each([
      [
        'set-dependency-id',
        { type: 'set-dependency-id' as const, target, id: 'bad.id' },
        'dependency-id',
      ],
      [
        'set-depends-on',
        { type: 'set-depends-on' as const, target, ids: ['valid', 'bad id'] },
        'depends-on',
      ],
    ])('rejects invalid ids for %s without changing source bytes', (_name, command, field) => {
      expect(applyTaskCommand(codec, '- [ ] Task custom ^block\r\n', command)).toEqual({
        type: 'invalid',
        issues: [{ code: 'invalid-target', field }],
      });
    });
  });

  it('guards and delegates recurrence-iteration line edits through the codec boundary', () => {
    const edit = {
      type: 'clean-owner' as const,
      planning: {},
      todoSymbol: ' ',
      today: localDate('2026-08-01'),
      addCreatedDate: false,
    };

    expect(codec.applyRecurrenceIterationLineEdit('not a task', edit)).toEqual({
      type: 'invalid',
      code: 'invalid-task-syntax',
    });
    expect(codec.applyRecurrenceIterationLineEdit('- [x] Owner 🔁 every day', edit)).toEqual({
      type: 'changed',
      content: '- [ ] Owner 🔁 every day',
    });
  });

  it('reports the targeted issue for each malformed metadata carrier', () => {
    expect(codec.applyLineEdit('- [ ] Task ⏰ nope', { type: 'set-time', value: '09:30' })).toEqual(
      {
        type: 'invalid',
        issues: [{ code: 'invalid-time', field: 'time' }],
      },
    );
    expect(codec.applyLineEdit('- [ ] Task ⏱️ nope', { type: 'set-duration', value: 30 })).toEqual({
      type: 'invalid',
      issues: [{ code: 'invalid-duration', field: 'duration' }],
    });
    expect(
      codec.applyLineEdit('- [ ] Task 🏁 nope', { type: 'set-on-completion', value: 'keep' }),
    ).toEqual({
      type: 'invalid',
      issues: [{ code: 'invalid-on-completion', field: 'on-completion' }],
    });
    expect(
      codec.applyLineEdit('- [ ] Task 📅 nope', {
        type: 'set-date',
        field: 'due',
        value: localDate('2026-08-01'),
      }),
    ).toEqual({
      type: 'invalid',
      issues: [{ code: 'invalid-date', field: 'due' }],
    });
  });

  it('handles metadata-only titles, invalid tag input, and semantically empty edits', () => {
    expect(
      codec.applyLineEdit('- [ ] 📅 2026-08-01', { type: 'append-title', markdown: 'Task' }),
    ).toEqual({
      type: 'changed',
      content: '- [ ] Task 📅 2026-08-01',
    });
    expect(
      codec.applyLineEdit('- [ ] Task', { type: 'change-tags', add: ['#bad!'], remove: [] }),
    ).toEqual({ type: 'invalid', issues: [{ code: 'invalid-target', field: 'tags' }] });
    expect(
      codec.applyLineEdit('- [ ] Task', { type: 'change-tags', add: [], remove: ['#absent'] }),
    ).toEqual({ type: 'unchanged', content: '- [ ] Task' });
    expect(
      codec.applyLineEdit('- [ ] Task 🏁 keep', { type: 'set-on-completion', value: 'keep' }),
    ).toEqual({ type: 'unchanged', content: '- [ ] Task 🏁 keep' });
  });

  it('rejects malformed source and invalid title-link positions at both edit entry points', () => {
    expect(codec.applyLineEdit('not a task', { type: 'set-title', markdownTitle: 'Task' })).toEqual(
      {
        type: 'invalid',
        issues: [{ code: 'invalid-task-syntax' }],
      },
    );
    expect(
      codec.applyLineEdits('not a task', [{ type: 'set-title', markdownTitle: 'Task' }]),
    ).toEqual({ type: 'invalid', issues: [{ code: 'invalid-task-syntax' }] });
    expect(
      codec.applyLineEdit('- [ ] [[Task]]', {
        type: 'edit-link',
        occurrence: -1,
        replacement: '[[New]]',
      }),
    ).toEqual({ type: 'invalid', issues: [{ code: 'invalid-target', field: 'link' }] });
  });

  it.each([
    '- [/] Punctuation 🔁 every day ⏫ #tag 📅 2026-08-02. ⏰ 09:30,',
    '- [ ] Malformed 📅 nope ⛔ one,two!',
    '- [ ] Protected `🔁 every hour 📅 2026-01-01` [🔁 link](https://example.com) 🔁 every day',
  ])('delegates the authoritative source partition for %j', (source) => {
    const model = expectDefined(parseTaskLineSourceModel(source));
    const parsed = parse(source);

    expect(authoritativePartition(parsed)).toEqual(authoritativePartition(model));
  });

  describe('atomic schedule commands', () => {
    it('shifts both boundaries of a three-day span backward by two days', () => {
      const source = '- [/] Span #keep 🛫 2026-03-01 📅 2026-03-03 ⏰ 09:30 ⏱️ 45m';

      expect(applyTaskCommand(codec, source, { type: 'shift-schedule', ref, days: -2 })).toEqual({
        type: 'changed',
        content: '- [/] Span #keep 🛫 2026-02-27 📅 2026-03-01 ⏰ 09:30 ⏱️ 45m',
      });
    });

    it('moves both span boundaries and its time in one lossless edit', () => {
      const source =
        '- [x] [[Exact title]] #alpha/sub 🔺 🛫 2026-07-18 ⏳ 2026-07-01 📅 2026-07-20 ⏰ 09:30 ⏱️ 1h45m 🆔 keep-id ^keep-block';

      expect(
        applyTaskCommand(codec, source, {
          type: 'move-time-slot',
          ref,
          days: 2,
          time: localTime('13:15'),
        }),
      ).toEqual({
        type: 'changed',
        content:
          '- [x] [[Exact title]] #alpha/sub 🔺 🛫 2026-07-20 ⏳ 2026-07-01 📅 2026-07-22 ⏰ 13:15 ⏱️ 1h45m 🆔 keep-id ^keep-block',
      });
    });

    it('changes time on the same day and treats an identical target as a no-op', () => {
      const source = '- [ ] Timed 📅 2026-07-20 ⏰ 09:30 ⏱️ 45m';

      expect(
        applyTaskCommand(codec, source, {
          type: 'move-time-slot',
          ref,
          days: 0,
          time: localTime('10:15'),
        }),
      ).toEqual({
        type: 'changed',
        content: '- [ ] Timed 📅 2026-07-20 ⏰ 10:15 ⏱️ 45m',
      });
      expect(
        applyTaskCommand(codec, source, {
          type: 'move-time-slot',
          ref,
          days: 0,
          time: localTime('09:30'),
        }),
      ).toEqual({ type: 'unchanged', content: source });
    });

    it('moves a timed span to all-day without changing unrelated bytes', () => {
      const source =
        '- [/] [[Exact title]] #alpha/sub 🔺 🛫 2026-07-18 ⏳ 2026-07-01 📅 2026-07-20 ⏰ 09:30 ⏱️ 1h45m 🆔 keep-id ^keep-block';

      expect(applyTaskCommand(codec, source, { type: 'move-to-all-day', ref, days: -2 })).toEqual({
        type: 'changed',
        content:
          '- [/] [[Exact title]] #alpha/sub 🔺 🛫 2026-07-16 ⏳ 2026-07-01 📅 2026-07-18 🆔 keep-id ^keep-block',
      });
    });

    it('moves a non-span anchor to all-day and clears its timed fields', () => {
      const source = '- [ ] Planned ⏳ 2026-07-20 📅 2026-07-30 ⏰ 09:30 ⏱️ 45m';

      expect(applyTaskCommand(codec, source, { type: 'move-to-all-day', ref, days: 3 })).toEqual({
        type: 'changed',
        content: '- [ ] Planned ⏳ 2026-07-23 📅 2026-07-30',
      });
    });

    it('does no write for an already all-day schedule with zero delta', () => {
      const source = '- [ ] All day 🛫 2026-07-18 📅 2026-07-20';

      expect(applyTaskCommand(codec, source, { type: 'move-to-all-day', ref, days: 0 })).toEqual({
        type: 'unchanged',
        content: source,
      });
    });

    it('converts a timed task to all-day on the same day', () => {
      const source = '- [ ] Timed 📅 2026-07-20 ⏰ 09:30 ⏱️ 45m';

      expect(applyTaskCommand(codec, source, { type: 'move-to-all-day', ref, days: 0 })).toEqual({
        type: 'changed',
        content: '- [ ] Timed 📅 2026-07-20',
      });
    });

    it.each([
      {
        command: {
          type: 'move-time-slot' as const,
          ref,
          days: -1,
          time: localTime('10:15'),
        },
        source: '- [ ] Earliest 🛫 0000-01-01 📅 0000-01-03 ⏰ 09:30',
      },
      {
        command: { type: 'move-to-all-day' as const, ref, days: 1 },
        source: '- [ ] Latest 🛫 9999-12-29 📅 9999-12-31 ⏰ 09:30 ⏱️ 45m',
      },
    ])('rejects an out-of-range final date for $command.type atomically', ({ command, source }) => {
      expect(applyTaskCommand(codec, source, command)).toEqual({
        type: 'invalid',
        issues: [{ code: 'invalid-date', field: 'schedule' }],
      });
    });
  });

  it('inserts a title before metadata when the source has no editable title fragment', () => {
    expect(
      codec.applyLineEdit('- [ ] 📅 2026-07-20', {
        type: 'set-title',
        markdownTitle: 'New title',
      }),
    ).toEqual({ type: 'changed', content: '- [ ] New title 📅 2026-07-20' });
  });

  it.each([-1, 0.5])('rejects invalid text-link occurrence %s', (occurrence) => {
    expect(codec.editTextLink('before [[Link]] after', occurrence, '[[Changed]]')).toEqual({
      type: 'invalid',
      issues: [{ code: 'invalid-target', field: 'link' }],
    });
  });

  it('rejects a missing text-link occurrence', () => {
    expect(codec.editTextLink('plain text', 0, '[[Changed]]')).toEqual({
      type: 'invalid',
      issues: [{ code: 'invalid-target', field: 'link' }],
    });
  });

  describe('editTextLinkAt', () => {
    const source = '  - > see [[a]] and [b](c)';

    it('replaces the link that starts at the column', () => {
      expect(codec.editTextLinkAt(source, { column: 20, raw: '[b](c)' }, '[[d]]')).toEqual({
        type: 'changed',
        content: '  - > see [[a]] and [[d]]',
      });
    });

    it('leaves the line unchanged when the replacement is the link', () => {
      expect(codec.editTextLinkAt(source, { column: 10, raw: '[[a]]' }, '[[a]]')).toEqual({
        type: 'unchanged',
        content: source,
      });
    });

    it.each([
      ['a column one to the left', { column: 19, raw: '[b](c)' }],
      ['a column one to the right', { column: 21, raw: '[b](c)' }],
      ['a link the line does not hold', { column: 10, raw: '[[x]]' }],
      ['a column past the end of the line', { column: 40, raw: '[b](c)' }],
    ])('reports a conflict for %s', (_case, link) => {
      expect(codec.editTextLinkAt(source, link, '[[d]]')).toEqual({ type: 'conflict' });
    });

    it('rejects a multiline replacement', () => {
      expect(codec.editTextLinkAt(source, { column: 10, raw: '[[a]]' }, '[[d]]\ninjected')).toEqual(
        {
          type: 'invalid',
          issues: [{ code: 'invalid-target', field: 'link' }],
        },
      );
    });
  });

  describe('full-line validation used by task creation', () => {
    it.each([
      ['ordinary metadata', '- [ ] Gym ⏰ 10:00 ⏱️ 1h 📅 2026-07-11'],
      ['plain task', '- [ ] Buy milk'],
      ['boundary time', '- [ ] t ⏰ 23:59 📅 2026-07-11'],
      ['valid start/due span', '- [ ] t 🛫 2026-07-01 📅 2026-07-05'],
      ['same-day start/due span', '- [ ] t 🛫 2026-07-15 📅 2026-07-15'],
    ])('accepts a well-formed %s line', (_case, source) => {
      expect(codec.validateLine(source)).toEqual([]);
    });

    it.each([
      ['out-of-grammar hour', '- [ ] t ⏰ 2093:15 📅 2026-07-11'],
      ['out-of-range hour', '- [ ] t ⏰ 25:00 📅 2026-07-11'],
      ['out-of-range minute', '- [ ] t ⏰ 10:75 📅 2026-07-11'],
      ['zero duration', '- [ ] t ⏱️ 0m 📅 2026-07-11'],
      ['impossible day', '- [ ] t 📅 2026-07-32'],
      ['impossible month', '- [ ] t 📅 2026-13-01'],
      ['non-task syntax', 'not a task line'],
      ['impossible start date', '- [ ] t 🛫 2026-02-30 📅 2026-07-05'],
      ['inverted start/due span', '- [ ] t 🛫 2026-07-16 📅 2026-07-15'],
    ])('rejects a malformed %s line without authorizing a write', (_case, source) => {
      expect(codec.validateLine(source)).not.toEqual([]);
    });
  });

  describe('lossless line edits', () => {
    it.each([
      ['set-title', { type: 'set-title', markdownTitle: 'Changed\n- [ ] injected' }, 'title'],
      ['append-title', { type: 'append-title', markdown: 'later\rinjected' }, 'title'],
      [
        'title edit-link',
        { type: 'edit-link', occurrence: 0, replacement: '[[Changed]]\n- [ ] injected' },
        'link',
      ],
    ] as const)(
      'rejects multiline input through %s without changing the task line',
      (_type, edit, field) => {
        expect(codec.applyLineEdit('- [ ] Task [[Link]]', edit)).toEqual({
          type: 'invalid',
          issues: [{ code: 'invalid-target', field }],
        });
      },
    );

    it.each(['[[Changed]]\n- [ ] injected', '[[Changed]]\rinjected'])(
      'rejects multiline text-link replacement %j without changing the source',
      (replacement) => {
        expect(codec.editTextLink('before [[Link]] after', 0, replacement)).toEqual({
          type: 'invalid',
          issues: [{ code: 'invalid-target', field: 'link' }],
        });
      },
    );

    it('edits only top-level non-overlapping link occurrences', () => {
      const source = String.raw`before [x]([[Doc]]) then [[Alias|\[y\](u)]] after`;

      expect(codec.editTextLink(source, 0, '[changed](target)')).toEqual({
        type: 'changed',
        content: String.raw`before [changed](target) then [[Alias|\[y\](u)]] after`,
      });
      expect(codec.editTextLink(source, 1, '[[Changed]]')).toEqual({
        type: 'changed',
        content: 'before [x]([[Doc]]) then [[Changed]] after',
      });
      expect(codec.editTextLink(source, 2, '[[Invalid]]')).toEqual({
        type: 'invalid',
        issues: [{ code: 'invalid-target', field: 'link' }],
      });
    });

    it.each([
      ['set-title', { type: 'set-title', markdownTitle: 'Changed 📅 nope' }, 'due', 'invalid-date'],
      ['append-title', { type: 'append-title', markdown: '📅 nope' }, 'due', 'invalid-date'],
      [
        'set-title',
        { type: 'set-title', markdownTitle: 'Changed ⏰ 2093:15' },
        'time',
        'invalid-time',
      ],
      ['append-title', { type: 'append-title', markdown: '⏰ 2093:15' }, 'time', 'invalid-time'],
      [
        'set-title',
        { type: 'set-title', markdownTitle: 'Changed ⏱️ nope' },
        'duration',
        'invalid-duration',
      ],
      [
        'append-title',
        { type: 'append-title', markdown: '⏱️ nope' },
        'duration',
        'invalid-duration',
      ],
    ] as const)('rejects invalid metadata introduced through %s', (_type, edit, field, code) => {
      expect(codec.applyLineEdit('- [ ] Task', edit)).toEqual({
        type: 'invalid',
        issues: [{ code, field }],
      });
    });

    it.each([
      [
        'set-title',
        '- [ ] Task 📅 2026-07-20',
        { type: 'set-title', markdownTitle: 'Changed 📅 2026-07-21' },
        'due',
      ],
      [
        'append-title',
        '- [ ] Task 📅 2026-07-20',
        { type: 'append-title', markdown: '📅 2026-07-21' },
        'due',
      ],
      [
        'set-title',
        '- [ ] Task ⏰ 08:00',
        { type: 'set-title', markdownTitle: 'Changed ⏰ 09:00' },
        'time',
      ],
      [
        'append-title',
        '- [ ] Task ⏰ 08:00',
        { type: 'append-title', markdown: '⏰ 09:00' },
        'time',
      ],
      [
        'set-title',
        '- [ ] Task ⏱️ 30m',
        { type: 'set-title', markdownTitle: 'Changed ⏱️ 45m' },
        'duration',
      ],
      [
        'append-title',
        '- [ ] Task ⏱️ 30m',
        { type: 'append-title', markdown: '⏱️ 45m' },
        'duration',
      ],
    ] as const)(
      'rejects duplicate metadata introduced through %s',
      (_type, source, edit, field) => {
        expect(codec.applyLineEdit(source, edit)).toEqual({
          type: 'invalid',
          issues: [{ code: 'duplicate-field', field }],
        });
      },
    );

    it.each([
      ['set-title', { type: 'set-title', markdownTitle: 'Changed 📅 2026-07-21' }],
      ['append-title', { type: 'append-title', markdown: '📅 2026-07-21' }],
      ['set-title', { type: 'set-title', markdownTitle: 'Changed #added' }],
      ['append-title', { type: 'append-title', markdown: '#added' }],
      ['set-title', { type: 'set-title', markdownTitle: 'Changed 🆔 introduced' }],
      ['append-title', { type: 'append-title', markdown: '🆔 introduced' }],
      ['set-title', { type: 'set-title', markdownTitle: 'Changed 🆔 bad.id' }],
      ['append-title', { type: 'append-title', markdown: '🆔 bad.id' }],
      ['set-title', { type: 'set-title', markdownTitle: 'Changed ⛔ introduced' }],
      ['append-title', { type: 'append-title', markdown: '⛔ introduced' }],
      ['set-title', { type: 'set-title', markdownTitle: 'Changed ⛔ one,,two' }],
      ['append-title', { type: 'append-title', markdown: '⛔ one,,two' }],
      ['set-title', { type: 'set-title', markdownTitle: 'Changed ^introduced' }],
      ['append-title', { type: 'append-title', markdown: '^introduced' }],
    ] as const)('rejects semantic spans introduced through %s', (_type, edit) => {
      expect(codec.applyLineEdit('- [ ] Task', edit)).toEqual({
        type: 'invalid',
        issues: [{ code: 'invalid-target', field: 'title' }],
      });
    });

    it('preserves unrelated malformed and opaque source spans when setting time', () => {
      const source = '- [?] Old [[Title]] #work 🆔 keep-me ⛔ a,b 📅 2026-02-30 ⏱️ nope ^block';

      expect(codec.applyLineEdit(source, { type: 'set-time', value: '09:30' })).toEqual({
        type: 'changed',
        content:
          '- [?] Old [[Title]] #work 🆔 keep-me ⛔ a,b 📅 2026-02-30 ⏱️ nope ⏰ 09:30 ^block',
      });
    });

    it('rejects an ambiguous targeted single-valued field without changing source', () => {
      const source = '- [ ] Duplicate 📅 2026-07-20 📅 2026-07-21';

      expect(
        codec.applyLineEdit(source, {
          type: 'set-date',
          field: 'due',
          value: '2026-07-20',
        }),
      ).toEqual({
        type: 'invalid',
        issues: [{ code: 'duplicate-field', field: 'due' }],
      });
    });

    it('preserves an unrelated duplicate while replacing only the targeted span', () => {
      const source = '- [ ] Task 📅 2026-07-20 📅 2026-07-21 ⏰ 08:00';

      expect(codec.applyLineEdit(source, { type: 'set-time', value: '09:30' })).toEqual({
        type: 'changed',
        content: '- [ ] Task 📅 2026-07-20 📅 2026-07-21 ⏰ 09:30',
      });
    });

    it('validates a changed field but ignores malformed unrelated fields', () => {
      const source = '- [ ] Task 📅 2026-02-30';

      expect(codec.applyLineEdit(source, { type: 'set-time', value: '25:00' })).toEqual({
        type: 'invalid',
        issues: [{ code: 'invalid-time', field: 'time' }],
      });
      expect(codec.applyLineEdit(source, { type: 'set-time', value: '09:30' })).toEqual({
        type: 'changed',
        content: '- [ ] Task 📅 2026-02-30 ⏰ 09:30',
      });
    });

    it('checks start/due ordering only when a span boundary changes', () => {
      const source = '- [ ] Old #work 🛫 2026-07-21 📅 2026-07-20';

      expect(codec.applyLineEdit(source, { type: 'set-title', markdownTitle: 'New' })).toEqual({
        type: 'changed',
        content: '- [ ] New #work 🛫 2026-07-21 📅 2026-07-20',
      });
      expect(
        codec.applyLineEdit(source, {
          type: 'set-date',
          field: 'due',
          value: '2026-07-19',
        }),
      ).toEqual({
        type: 'invalid',
        issues: [{ code: 'inverted-span', field: 'start,due' }],
      });
    });

    it('replaces title source while preserving tags, IDs, dependencies, metadata, and block ID', () => {
      const source =
        '- [ ] Old [[Title|alias]] #work 🆔 keep-me ⛔ a,b ⏰ 08:00 📅 2026-07-20 ^block';

      expect(
        codec.applyLineEdit(source, {
          type: 'set-title',
          markdownTitle: 'New [title](https://example.test)',
        }),
      ).toEqual({
        type: 'changed',
        content:
          '- [ ] New [title](https://example.test) #work 🆔 keep-me ⛔ a,b ⏰ 08:00 📅 2026-07-20 ^block',
      });
    });

    it('replaces only the selected title link occurrence without reconstructing the line', () => {
      const source =
        '> - [ ] [[Doc#Heading|same]]#tag [[Doc^block|same]] 🧭 opaque 🆔 keep-id ⛔ dep [[After|same]] ^block\r\n';

      expect(
        codec.applyLineEdit(source, {
          type: 'edit-link',
          occurrence: 1,
          replacement: '[[Changed^anchor|updated]]',
        }),
      ).toEqual({
        type: 'changed',
        content:
          '> - [ ] [[Doc#Heading|same]]#tag [[Changed^anchor|updated]] 🧭 opaque 🆔 keep-id ⛔ dep [[After|same]] ^block\r\n',
      });

      expect(
        codec.applyLineEdit(source, {
          type: 'edit-link',
          occurrence: 2,
          replacement: '[[AfterChanged]]',
        }),
      ).toEqual({
        type: 'changed',
        content:
          '> - [ ] [[Doc#Heading|same]]#tag [[Doc^block|same]] 🧭 opaque 🆔 keep-id ⛔ dep [[AfterChanged]] ^block\r\n',
      });
    });

    it.each([
      ['- [ ] [[Calendar 📅 2026-07-20|date]] 📅 2026-08-01', '- [ ] [[Changed]] 📅 2026-08-01'],
      ['- [ ] [[Doc|time ⏰ 09:00]] ⏰ 10:00', '- [ ] [[Changed]] ⏰ 10:00'],
      ['- [ ] [[Doc|ID 🆔 keep]] 🆔 real-id', '- [ ] [[Changed]] 🆔 real-id'],
    ])(
      'treats metadata-looking text inside a title link as atomic while preserving real metadata',
      (source, expected) => {
        expect(
          codec.applyLineEdit(source, {
            type: 'edit-link',
            occurrence: 0,
            replacement: '[[Changed]]',
          }),
        ).toEqual({ type: 'changed', content: expected });
      },
    );

    it('rejects an absent title-link occurrence and keeps embeds and escaped lookalikes uncounted', () => {
      const source = '- [ ] ![[embed.png]] \\[[escaped]] [[Real]]';

      expect(
        codec.applyLineEdit(source, {
          type: 'edit-link',
          occurrence: 0,
          replacement: '[[Changed]]',
        }),
      ).toEqual({ type: 'changed', content: '- [ ] ![[embed.png]] \\[[escaped]] [[Changed]]' });
      expect(
        codec.applyLineEdit(source, {
          type: 'edit-link',
          occurrence: 1,
          replacement: '[[Changed]]',
        }),
      ).toEqual({
        type: 'invalid',
        issues: [{ code: 'invalid-target', field: 'link' }],
      });
    });

    // The panel numbers the links of the rendered title, where each run of two or more whitespace
    // characters is one space, so it shows a wiki link that a lone CR hides from the source. Only
    // that link's edit is refused; each other link on the line is matched on its own.
    it.each([
      // Numbered by the fragments, occurrence 0 rewrites `[[Target]]`.
      [
        'a lone CR in a wiki link hides it before another link',
        '- [ ] see [[Note \r Other]] and [[Target]]',
        [
          ['[[Note Other]]', 4],
          ['[[Target]]', 23],
        ],
        [
          REFUSED_LINK_EDIT,
          changedLine('- [ ] see [[Note \r Other]] and [[X]]'),
          REFUSED_LINK_EDIT,
        ],
      ],
      // Matched by text alone, occurrence 2 rewrites the first `[[c]]`.
      [
        'a lone CR in a wiki link hides it before two equal links',
        '- [ ] [[a \r b]] [[c]] [[c]]',
        [
          ['[[a b]]', 0],
          ['[[c]]', 8],
          ['[[c]]', 14],
        ],
        [
          REFUSED_LINK_EDIT,
          changedLine('- [ ] [[a \r b]] [[X]] [[c]]'),
          changedLine('- [ ] [[a \r b]] [[c]] [[X]]'),
          REFUSED_LINK_EDIT,
        ],
      ],
      // Numbered by the fragments, occurrence 0 rewrites `[x](y)`.
      [
        'a lone CR in a wiki link leaves a Markdown link inside it',
        '- [ ] [[a \r [x](y) b]]',
        [['[[a [x](y) b]]', 0]],
        [REFUSED_LINK_EDIT, REFUSED_LINK_EDIT],
      ],
    ] as const)(
      'edits only the title links the source holds where the panel shows them when %s',
      (_case, source, shown, edits) => {
        expectTitleLinkEdits(source, shown, edits);
      },
    );

    // A check that compares the links without collapsing their whitespace runs refuses these.
    it.each([
      [
        'a double space',
        '- [ ] [[a  b]] and [[c]]',
        ['- [ ] [[X]] and [[c]]', '- [ ] [[a  b]] and [[X]]'],
      ],
      [
        'a space, a tab, and a space',
        '- [ ] [[a \t b]] [[c]]',
        ['- [ ] [[X]] [[c]]', '- [ ] [[a \t b]] [[X]]'],
      ],
    ])('edits each title link when a wiki link holds %s', (_case, source, edited) => {
      expect(parseLinks(parse(source).markdownTitle).map((link) => link.raw)).toEqual([
        '[[a b]]',
        '[[c]]',
      ]);
      edited.forEach((content, occurrence) => {
        expect(
          codec.applyLineEdit(source, { type: 'edit-link', occurrence, replacement: '[[X]]' }),
        ).toEqual({ type: 'changed', content });
      });
      expect(
        codec.applyLineEdit(source, {
          type: 'edit-link',
          occurrence: edited.length,
          replacement: '[[X]]',
        }),
      ).toEqual({ type: 'invalid', issues: [{ code: 'invalid-target', field: 'link' }] });
    });

    // The panel shows `a b [[c]] [[d]]`. A place that leaves out the collapse of `a  b`, or the
    // space that joins the fragments, refuses both edits.
    it('edits each title link in place after a whitespace run and removed fields', () => {
      expectTitleLinkEdits(
        '- [ ] a  b 📅 2026-09-30 [[c]] ⏫ [[d]]',
        [
          ['[[c]]', 4],
          ['[[d]]', 10],
        ],
        [
          changedLine('- [ ] a  b 📅 2026-09-30 [[X]] ⏫ [[d]]'),
          changedLine('- [ ] a  b 📅 2026-09-30 [[c]] ⏫ [[X]]'),
          REFUSED_LINK_EDIT,
        ],
      );
    });

    // The rendered title can make a link, image, or embed across a removed field, and its collapse
    // can complete an embed that a lone CR breaks in the source. A Markdown match that the title
    // drops still consumes the text up to its `)`. So a source link can sit hidden inside a made
    // image or embed, or inside a dropped match, while a link with the same text takes its number.
    it.each([
      // Without the place, occurrence 0 rewrites the `[i j](k)` inside the image.
      [
        'T1, a link made across two fields',
        '- [ ] ![p 🔁 x] ⏫ q](r [i j](k) [i 🔁 y] ⏫ j](k)',
        [['[i j](k)', 18]],
        [REFUSED_LINK_EDIT, REFUSED_LINK_EDIT],
      ],
      // Without the place, occurrence 1 rewrites the `[x y](z)` that the title's search from
      // `[x](]]` swallows.
      [
        'T4, a link made across two fields after a dropped match',
        '- [ ] [[x](]] ⏰ 10:00 [x y](z) [x 🔁 q] ⏫ y](z)',
        [
          ['[[x](]]', 0],
          ['[x y](z)', 17],
        ],
        [
          changedLine('- [ ] [[X]] ⏰ 10:00 [x y](z) [x 🔁 q] ⏫ y](z)'),
          REFUSED_LINK_EDIT,
          REFUSED_LINK_EDIT,
        ],
      ],
      // Without the place, occurrence 0 rewrites the `[[m n]]` inside the image.
      [
        'T2, a wiki link that a lone CR hides, after an image made across two fields',
        '- [ ] ![i 🔁 x] ⏫ j](k [[m n]] l) [[m \r n]]',
        [['[[m n]]', 20]],
        [REFUSED_LINK_EDIT, REFUSED_LINK_EDIT],
      ],
      // Without the place, occurrence 0 rewrites the `[x ](y)` inside the embed.
      [
        'T3, a link made across a field, after an embed that collapsing a lone CR completes',
        '- [ ] ![[p \r [x ](y) l]] [x 📅 ] ](y)',
        [['[x ](y)', 17]],
        [REFUSED_LINK_EDIT, REFUSED_LINK_EDIT],
      ],
      // Without the place, occurrence 0 rewrites the `[[m n]]` inside the image.
      [
        'T6, a wiki link that a lone CR hides, before an image made across a field',
        '- [ ] [[m \r n]]![p 📅 ] `xq](r [[m n]])',
        [['[[m n]]', 0]],
        [REFUSED_LINK_EDIT, REFUSED_LINK_EDIT],
      ],
    ] as const)(
      'edits a title link only where the source holds it, on %s',
      (_case, source, shown, edits) => {
        expectTitleLinkEdits(source, shown, edits);
      },
    );

    it('sets the title fragment after a repository-leading tag without retaining the old title', () => {
      const source = '- [ ] #task/one-off Buy milk 📅 2026-06-24';
      const result = codec.applyLineEdit(source, { type: 'set-title', markdownTitle: 'New' });

      expect(result).toEqual({
        type: 'changed',
        content: '- [ ] #task/one-off New 📅 2026-06-24',
      });
      expect(parse((result as Extract<typeof result, { type: 'changed' }>).content)).toMatchObject({
        markdownTitle: 'New',
        tags: ['#task/one-off'],
        planning: { due: '2026-06-24' },
      });
    });

    it('appends after the last title fragment following a repository-leading tag', () => {
      const source = '- [ ] #task/one-off Buy milk 📅 2026-06-24';
      const result = codec.applyLineEdit(source, { type: 'append-title', markdown: 'later' });

      expect(result).toEqual({
        type: 'changed',
        content: '- [ ] #task/one-off Buy milk later 📅 2026-06-24',
      });
      expect(parse((result as Extract<typeof result, { type: 'changed' }>).content)).toMatchObject({
        markdownTitle: 'Buy milk later',
        tags: ['#task/one-off'],
        planning: { due: '2026-06-24' },
      });
    });

    it('sets an interleaved-tag title by replacing the first fragment and removing later fragments', () => {
      const source = '- [ ] Buy #shop milk 📅 2026-06-24';
      const result = codec.applyLineEdit(source, { type: 'set-title', markdownTitle: 'New' });

      expect(result).toEqual({
        type: 'changed',
        content: '- [ ] New #shop 📅 2026-06-24',
      });
      expect(parse((result as Extract<typeof result, { type: 'changed' }>).content)).toMatchObject({
        markdownTitle: 'New',
        tags: ['#shop'],
        planning: { due: '2026-06-24' },
      });
    });

    it('appends after the last interleaved-tag title fragment', () => {
      const source = '- [ ] Buy #shop milk 📅 2026-06-24';
      const result = codec.applyLineEdit(source, { type: 'append-title', markdown: 'later' });

      expect(result).toEqual({
        type: 'changed',
        content: '- [ ] Buy #shop milk later 📅 2026-06-24',
      });
      expect(parse((result as Extract<typeof result, { type: 'changed' }>).content)).toMatchObject({
        markdownTitle: 'Buy milk later',
        tags: ['#shop'],
        planning: { due: '2026-06-24' },
      });
    });

    it.each([
      '- [ ] 🧭 leading Old',
      '- [ ] Old 🧪 middle End',
      '- [ ] Old trailing 🛰️',
      '- [ ] 🧭 leading Old 🧪 middle End 🛰️',
      '- [ ] 🔥 urgent',
    ])('treats arbitrary emoji syntax as replaceable title content in %j', (source) => {
      expect(codec.applyLineEdit(source, { type: 'set-title', markdownTitle: 'New' })).toEqual({
        type: 'changed',
        content: '- [ ] New',
      });
    });

    it('inserts the supplied full title exactly once across reorder and deletion', () => {
      const source = '- [ ] Old 🧭 same Middle 🧭 same End 🧪 other';

      expect(
        codec.applyLineEdit(source, {
          type: 'set-title',
          markdownTitle: '🧪 other New 🧭 same',
        }),
      ).toEqual({ type: 'changed', content: '- [ ] 🧪 other New 🧭 same' });
      expect(codec.applyLineEdit(source, { type: 'set-title', markdownTitle: 'New' })).toEqual({
        type: 'changed',
        content: '- [ ] New',
      });
    });

    it('accepts the UI-shaped snapshot title plus an edit exactly once', () => {
      const source =
        '- [ ] Old 🧭 future #work 📅 nope 🆔 bad.id ⛔ one,,two 📅 2026-07-20 🆔 keep ⛔ dep ^block';
      const snapshotTitle = parse(source).markdownTitle;

      expect(snapshotTitle).toBe('Old 🧭 future');
      expect(
        codec.applyLineEdit(source, {
          type: 'set-title',
          markdownTitle: `${snapshotTitle} TEMP`,
        }),
      ).toEqual({
        type: 'changed',
        content:
          '- [ ] Old 🧭 future TEMP #work 📅 nope 🆔 bad.id ⛔ one,,two 📅 2026-07-20 🆔 keep ⛔ dep ^block',
      });
    });

    it('treats links, aliases, and inline code containing marker text as title content', () => {
      const source =
        '- [ ] Old [[Doc|📅 nope]] [⏰ 9:5](https://example.test) `⏱️ nope 🆔 bad.id ^bad/value` 📅 2026-07-20 ^block';
      const parsed = parse(source);

      expect(parsed.markdownTitle).toBe(
        'Old [[Doc|📅 nope]] [⏰ 9:5](https://example.test) `⏱️ nope 🆔 bad.id ^bad/value`',
      );
      expect(spanText(parsed, 'malformed-known')).toEqual([]);
      expect(codec.applyLineEdit(source, { type: 'set-title', markdownTitle: 'New' })).toEqual({
        type: 'changed',
        content: '- [ ] New 📅 2026-07-20 ^block',
      });
    });

    it.each([
      ['inline code', '- [ ] Old `x ^bad`', 'Old `x ^bad`', '- [ ] New'],
      ['wiki alias', '- [ ] Old [[Doc|x ^bad]]', 'Old [[Doc|x ^bad]]', '- [ ] New'],
      [
        'Markdown link',
        '- [ ] Old [x ^bad](https://example.test)',
        'Old [x ^bad](https://example.test)',
        '- [ ] New',
      ],
      ['valid-looking caret in code', '- [ ] `x ^valid`\r\n', '`x ^valid`', '- [ ] New\r\n'],
      [
        'malformed caret in a leading alias',
        '- [ ] [[Doc|x ^bad/value]]\r\n',
        '[[Doc|x ^bad/value]]',
        '- [ ] New\r\n',
      ],
    ])(
      'keeps a terminal %s atom whole in the snapshot and semantic replacement',
      (_case, source, markdownTitle, changed) => {
        const parsed = parse(source);

        expect(parsed.markdownTitle).toBe(markdownTitle);
        expect(spanText(parsed, 'malformed-known')).toEqual([]);
        expectLosslessPartition(parsed);
        expect(codec.applyLineEdit(source, { type: 'set-title', markdownTitle: 'New' })).toEqual({
          type: 'changed',
          content: changed,
        });
      },
    );

    it.each([
      ['wiki link', '^bad[[Doc]]'],
      ['Markdown link', '^bad[x](u)'],
      ['inline code', '^bad`code`'],
      ['wiki link containing spaces', '^bad[[Doc|x y]]'],
      ['Markdown link containing spaces', '^bad[x y](u)'],
      ['inline code containing spaces', '^bad`x y`'],
      ['overlapping outer link containing spaces', '^bad[x y]([[Doc]])'],
      ['nested carrier before a Markdown link', '^📅[x](u)'],
    ])(
      'protects a complete malformed terminal caret token that ends with %s',
      (_case, terminal) => {
        const source = `- [ ] Old ${terminal}\r\n`;
        const parsed = parse(source);

        expect(parsed.markdownTitle).toBe('Old');
        expect(spanText(parsed, 'malformed-known')).toEqual([terminal]);
        expectLosslessPartition(parsed);

        const changed = codec.applyLineEdit(source, {
          type: 'set-title',
          markdownTitle: 'New',
        });
        expect(changed).toEqual({ type: 'changed', content: `- [ ] New ${terminal}\r\n` });
        expect(
          codec.applyLineEdit((changed as Extract<typeof changed, { type: 'changed' }>).content, {
            type: 'set-title',
            markdownTitle: 'New',
          }),
        ).toEqual({ type: 'unchanged', content: `- [ ] New ${terminal}\r\n` });
      },
    );

    it('protects a leading terminal caret token through a byte-exact title replacement', () => {
      const source = '- [ ] ^bad[x y](u)  \r\n';
      const parsed = parse(source);

      expect(parsed.markdownTitle).toBe('');
      expect(spanText(parsed, 'malformed-known')).toEqual(['^bad[x y](u)']);
      expectLosslessPartition(parsed);
      expect(codec.applyLineEdit(source, { type: 'set-title', markdownTitle: 'New' })).toEqual({
        type: 'changed',
        content: '- [ ] New ^bad[x y](u)  \r\n',
      });
    });

    it('keeps valid terminal blocks protected and ordinary nonterminal carets editable', () => {
      const valid = parse('- [ ] Old ^valid\r\n');
      expect(spanText(valid, 'block-id')).toEqual(['^valid']);
      expect(valid.markdownTitle).toBe('Old');
      expect(
        codec.applyLineEdit(valid.original, { type: 'set-title', markdownTitle: 'New' }),
      ).toEqual({ type: 'changed', content: '- [ ] New ^valid\r\n' });

      const ordinary = parse('- [ ] Old ^middle text\r\n');
      expect(spanText(ordinary, 'block-id')).toEqual([]);
      expect(spanText(ordinary, 'malformed-known')).toEqual([]);
      expect(ordinary.markdownTitle).toBe('Old ^middle text');
      expect(
        codec.applyLineEdit(ordinary.original, { type: 'set-title', markdownTitle: 'New' }),
      ).toEqual({ type: 'changed', content: '- [ ] New\r\n' });
    });

    it('sweeps thousands of marker candidates across merged code and link exclusions', () => {
      const segmentCount = 1_024;
      const segments = Array.from(
        { length: segmentCount },
        (_, index) =>
          ` [date${index} 📅 nope](https://example.test/${index})` +
          ` \`time${index} ⏰ 9:5\`` +
          ` 📅 nope${index}`,
      );
      const source = `- [ ] Head${segments.join('')}`;
      const parsed = parse(source);

      expect(spanText(parsed, 'malformed-known')).toHaveLength(segmentCount);
      expect(spanText(parsed, 'title')).toHaveLength(segmentCount * 2 + 1);
      expect(parsed.markdownTitle).toContain('[date0 📅 nope](https://example.test/0)');
      expect(parsed.markdownTitle).toContain('`time1023 ⏰ 9:5`');
      expectLosslessPartition(parsed);
    });

    it('preserves dense malformed ID/dependency grammar and carrier adjacency', () => {
      const segmentCount = 512;
      const segments = Array.from(
        { length: segmentCount },
        (_, index) =>
          ` 🆔 good_${index}` +
          ` 🆔️ bad.${index}` +
          ` ⛔ dep_${index}, next-${index}` +
          ` ⛔️ one,,two${index}` +
          ` 🆔adjacent${index}📅 2026-07-20`,
      );
      const parsed = parse(`- [ ] Head${segments.join('')}`);

      expect(spanText(parsed, 'task-id')).toHaveLength(segmentCount);
      expect(spanText(parsed, 'depends-on')).toHaveLength(segmentCount);
      expect(spanText(parsed, 'malformed-known')).toHaveLength(segmentCount * 3);
      expect(spanText(parsed, 'due')).toHaveLength(segmentCount);
      expectLosslessPartition(parsed);
    });

    it('avoids quadratic growth for dense ID/dependency markers', () => {
      const denseSource = (count: number): string =>
        `- [ ] Head${Array.from({ length: count }, () => ' 🆔 . ⛔ .').join('')}`;
      const small = denseSource(500);
      const large = denseSource(2_000);

      // Four times the markers cost about 4x; quadratic work costs 16x. The threshold is their
      // geometric mean, and interleaved pairs keep a CPU speed change to the pair it splits.
      expect(
        interleavedRatio({
          small: () => codec.parseLine(small, location),
          large: () => codec.parseLine(large, location),
        }),
      ).toBeLessThan(8);
    });

    it('preserves all valid source-owned carriers and CRLF byte-exactly', () => {
      const suffix =
        '⏰ 09:05 ⏱️ 1h30m 🔁 every week ➕ 2026-07-01 🛫 2026-07-02 ⏳ 2026-07-03 📅 2026-07-04 ❌ 2026-07-05 ✅ 2026-07-06 🆔 keep-id ⛔ dep-1, dep_2 ^block';
      const source = `> - [ ] Old ${suffix}\r\n`;

      expect(codec.applyLineEdit(source, { type: 'set-title', markdownTitle: 'New' })).toEqual({
        type: 'changed',
        content: `> - [ ] New ${suffix}\r\n`,
      });
    });

    it.each([
      ['lexical date', '📅 nope'],
      ['lexical time', '⏰ 9:5'],
      ['lexical duration', '⏱️ nope'],
      ['invalid ID', '🆔 bad.id'],
      ['invalid ID with variation selector', '🆔️ bad.id'],
      ['invalid dependency', '⛔ one,,two'],
      ['invalid terminal block', '^bad/value'],
    ])('hides and preserves a malformed known %s carrier', (_case, carrier) => {
      const source = `- [ ] Old ${carrier}`;
      const parsed = parse(source);

      expect(parsed.markdownTitle).toBe('Old');
      expect(spanText(parsed, 'malformed-known')).toEqual([carrier]);
      expect(codec.applyLineEdit(source, { type: 'set-title', markdownTitle: 'New' })).toEqual({
        type: 'changed',
        content: `- [ ] New ${carrier}`,
      });
      expectLosslessPartition(parsed);
    });

    it.each([
      ['semantic date', '📅 2026-02-30', 'due'],
      ['semantic time', '⏰ 25:00', 'time'],
      ['semantic duration', '⏱️ 0m', 'duration'],
    ] as const)('keeps a %s carrier dedicated and protected', (_case, carrier, kind) => {
      const source = `- [ ] Old ${carrier}`;
      const parsed = parse(source);

      expect(parsed.markdownTitle).toBe('Old');
      expect(spanText(parsed, kind)).toEqual([carrier]);
      expect(codec.applyLineEdit(source, { type: 'set-title', markdownTitle: 'New' })).toEqual({
        type: 'changed',
        content: `- [ ] New ${carrier}`,
      });
    });

    it('distinguishes valid and malformed IDs, dependencies, and terminal blocks', () => {
      const source =
        '- [ ] Old 🆔 bad.id 🆔 keep-id ⛔ one,,two ⛔ dep-1, dep_2 ^middle text ^bad/value';
      const parsed = parse(source);

      expect(parsed.markdownTitle).toBe('Old ^middle text');
      expect(spanText(parsed, 'task-id')).toEqual(['🆔 keep-id']);
      expect(spanText(parsed, 'depends-on')).toEqual(['⛔ dep-1, dep_2']);
      expect(spanText(parsed, 'block-id')).toEqual([]);
      expect(spanText(parsed, 'malformed-known')).toEqual([
        '🆔 bad.id',
        '⛔ one,,two',
        '^bad/value',
      ]);
      expect(codec.applyLineEdit(source, { type: 'set-title', markdownTitle: 'New' })).toEqual({
        type: 'changed',
        content: '- [ ] New 🆔 bad.id 🆔 keep-id ⛔ one,,two ⛔ dep-1, dep_2 ^bad/value',
      });
    });

    it('bounds a spaced malformed dependency to its comma-separated sequence', () => {
      const source = '- [ ] Old ⛔ one, two! tail';
      const parsed = parse(source);

      expect(parsed.markdownTitle).toBe('Old tail');
      expect(spanText(parsed, 'malformed-known')).toEqual(['⛔ one, two!']);
      expect(codec.applyLineEdit(source, { type: 'set-title', markdownTitle: 'New' })).toEqual({
        type: 'changed',
        content: '- [ ] New ⛔ one, two!',
      });
    });

    it('retains duplicate valid and malformed carriers in source order', () => {
      const source = '- [ ] Old 📅 nope Middle 📅 nope 📅 2026-02-30 📅 2026-02-30';
      const parsed = parse(source);

      expect(parsed.markdownTitle).toBe('Old Middle');
      expect(spanText(parsed, 'malformed-known')).toEqual(['📅 nope', '📅 nope']);
      expect(spanText(parsed, 'due')).toEqual(['📅 2026-02-30', '📅 2026-02-30']);
      expect(codec.applyLineEdit(source, { type: 'set-title', markdownTitle: 'New' })).toEqual({
        type: 'changed',
        content: '- [ ] New 📅 nope 📅 nope 📅 2026-02-30 📅 2026-02-30',
      });
    });

    it('bounds adjacent malformed markers without swallowing another carrier', () => {
      const source = '- [ ] 📅 📅 nope';
      const parsed = parse(source);

      expect(parsed.markdownTitle).toBe('');
      expect(spanText(parsed, 'malformed-known')).toEqual(['📅', '📅 nope']);
      expect(codec.applyLineEdit(source, { type: 'set-title', markdownTitle: 'New' })).toEqual({
        type: 'changed',
        content: '- [ ] New 📅 📅 nope',
      });
    });

    it.each(['#tag', '🔺', '📅 2026-07-20', '🆔 keep-id', '⛔ dep', '^block'])(
      'stops a malformed carrier before protected %s',
      (protectedToken) => {
        const source = `- [ ] Old 📅 ${protectedToken}`;
        const parsed = parse(source);

        expect(parsed.markdownTitle).toBe('Old');
        expect(spanText(parsed, 'malformed-known')).toEqual(['📅']);
        expectLosslessPartition(parsed);
      },
    );

    it('losslessly sweeps a long alternating malformed/protected/title corpus', () => {
      const segments = Array.from(
        { length: 256 },
        (_, index) => ` 📅 nope #tag/${index} word${index}`,
      );
      const source = `- [ ] Head${segments.join('')}`;
      const parsed = parse(source);

      expect(parsed.markdownTitle).toBe(
        ['Head', ...segments.map((_, index) => `word${index}`)].join(' '),
      );
      expect(spanText(parsed, 'malformed-known')).toHaveLength(256);
      expect(spanText(parsed, 'tag')).toHaveLength(256);
      expectLosslessPartition(parsed);
      expect(codec.applyLineEdit(source, { type: 'set-title', markdownTitle: 'New' })).toEqual({
        type: 'changed',
        content: `- [ ] New${segments.map((segment) => segment.replace(/ word\d+$/u, '')).join('')}`,
      });
    });

    it.each(['📅', '🆔', '⛔'])('stops a malformed %s carrier before recurrence', (carrier) => {
      const source = `- [ ] Old ${carrier} 🔁 every week`;
      const parsed = parse(source);

      expect(parsed.markdownTitle).toBe('Old');
      expect(parsed.recurrence).toBe('every week');
      expect(spanText(parsed, 'malformed-known')).toEqual([carrier]);
      expect(spanText(parsed, 'recurrence')).toEqual(['🔁 every week']);
      expectLosslessPartition(parsed);
      expect(codec.applyLineEdit(source, { type: 'set-title', markdownTitle: 'New' })).toEqual({
        type: 'changed',
        content: `- [ ] New ${carrier} 🔁 every week`,
      });
    });

    it.each(['^🔁', '^📅2026-07-20', '^🆔abc', '^⛔dep', '^📅nope', '^🆔bad.id', '^⛔one,,two'])(
      'gives the complete terminal malformed block %s precedence over nested carriers',
      (block) => {
        const source = `- [ ] Old ${block}\r\n`;
        const parsed = parse(source);

        expect(parsed.markdownTitle).toBe('Old');
        expect(parsed.recurrence).toBeUndefined();
        expect(spanText(parsed, 'due')).toEqual([]);
        expect(spanText(parsed, 'task-id')).toEqual([]);
        expect(spanText(parsed, 'depends-on')).toEqual([]);
        expect(spanText(parsed, 'malformed-known')).toEqual([block]);
        expectLosslessPartition(parsed);

        const changed = codec.applyLineEdit(source, { type: 'set-title', markdownTitle: 'New' });
        expect(changed).toEqual({ type: 'changed', content: `- [ ] New ${block}\r\n` });
        expect(
          codec.applyLineEdit((changed as Extract<typeof changed, { type: 'changed' }>).content, {
            type: 'set-title',
            markdownTitle: 'New',
          }),
        ).toEqual({ type: 'unchanged', content: `- [ ] New ${block}\r\n` });
      },
    );

    it('keeps protected-only empty replacement idempotent with zero whitespace growth', () => {
      const source = '- [ ] #tag 📅 nope 🆔 bad.id ^bad/value\r\n';
      expect(parse(source).markdownTitle).toBe('');
      expect(codec.applyLineEdit(source, { type: 'set-title', markdownTitle: '' })).toEqual({
        type: 'unchanged',
        content: source,
      });

      const added = codec.applyLineEdit(source, { type: 'set-title', markdownTitle: 'New' });
      expect(added).toEqual({
        type: 'changed',
        content: '- [ ] New #tag 📅 nope 🆔 bad.id ^bad/value\r\n',
      });
      expect(
        codec.applyLineEdit((added as Extract<typeof added, { type: 'changed' }>).content, {
          type: 'set-title',
          markdownTitle: 'New',
        }),
      ).toEqual({
        type: 'unchanged',
        content: '- [ ] New #tag 📅 nope 🆔 bad.id ^bad/value\r\n',
      });
    });

    it('appends after the last semantic fragment across unknown syntax and tags', () => {
      const source = '- [ ] Old 🧭 future #tag tail 📅 nope';
      expect(codec.applyLineEdit(source, { type: 'append-title', markdown: 'later' })).toEqual({
        type: 'changed',
        content: '- [ ] Old 🧭 future #tag tail later 📅 nope',
      });
    });

    it('returns unchanged for semantic no-op edits without normalizing bytes', () => {
      const source = '- [ ] Task  📅   2026-07-20 ^block\r\n';

      expect(
        codec.applyLineEdit(source, {
          type: 'set-date',
          field: 'due',
          value: '2026-07-20',
        }),
      ).toEqual({ type: 'unchanged', content: source });
    });
  });

  it('partitions a representative Tasks-compatible line without losing source bytes', () => {
    const source =
      '> - [/] Review [[Design|spec]] #work 🆔 review-1 ⛔ prep-1, prep_2 📅 2026-07-20 ^review';
    const parsed = parse(source);

    expect(parsed).toMatchObject({
      statusSymbol: '/',
      markdownTitle: 'Review [[Design|spec]]',
      tags: ['#work'],
      planning: { due: '2026-07-20' },
      source: { filePath: 'Projects/Test.md', line: 4, originalMarkdown: source },
    });
    expect(spanText(parsed, 'task-id')).toEqual(['🆔 review-1']);
    expect(spanText(parsed, 'depends-on')).toEqual(['⛔ prep-1, prep_2']);
    expect(spanText(parsed, 'block-id')).toEqual(['^review']);
    expectLosslessPartition(parsed);
  });

  it.each([
    ['root', '- [ ] Build API 🆔 build-api 🆔 ignored-id ⛔ schema, auth, schema ⛔ ignored'],
    ['nested', '  - [ ] Build API 🆔 build-api 🆔 ignored-id ⛔ schema, auth, schema ⛔ ignored'],
  ])('projects Tasks-compatible dependency metadata from a %s task line', (_kind, source) => {
    const parsed = parse(source);

    expect(parsed.markdownTitle).toBe('Build API');
    expect(parsed.dependencyId).toBe('build-api');
    expect(parsed.dependsOn).toEqual(['schema', 'auth', 'schema']);
    expectLosslessPartition(parsed);
  });

  it.each([
    ['malformed task ID', '🆔 bad.id'],
    ['malformed dependency list', '⛔ schema,,auth'],
  ])('keeps a %s as unknown source without projecting dependency metadata', (_kind, carrier) => {
    const parsed = parse(`- [ ] Build API ${carrier}`);

    expect(parsed.dependencyId).toBeUndefined();
    expect(parsed.dependsOn).toEqual([]);
    expect(spanText(parsed, 'malformed-known')).toEqual([carrier]);
    expectLosslessPartition(parsed);
  });

  it.each([
    ['🔺', 'A'],
    ['⏫', 'B'],
    ['🔼', 'C'],
    ['', 'D'],
    ['🔽', 'E'],
    ['⏬', 'F'],
  ] as const)('decodes priority %s as %s', (marker, priority) => {
    const parsed = parse(marker.length > 0 ? `- [ ] Task ${marker}` : '- [ ] Task');
    expect(parsed.priority).toBe(priority);
    expect(parsed.markdownTitle).toBe('Task');
    expectLosslessPartition(parsed);
  });

  it('recognizes every planning field, recurrence, created date, time, and duration', () => {
    const source =
      '- [x] Ship ⏰ 09:05 ⏱️ 1h30m 🔁 every week ➕ 2026-07-01 🛫 2026-07-02 ⏳ 2026-07-03 📅 2026-07-04 ❌ 2026-07-05 ✅ 2026-07-06';
    const parsed = parse(source);

    expect(parsed.markdownTitle).toBe('Ship');
    expect(parsed.recurrence).toBe('every week');
    expect(parsed.planning).toEqual({
      created: '2026-07-01',
      start: '2026-07-02',
      scheduled: '2026-07-03',
      due: '2026-07-04',
      cancelled: '2026-07-05',
      completion: '2026-07-06',
      time: '09:05',
      duration: 90,
    });
    expect(spanText(parsed, 'created')).toEqual(['➕ 2026-07-01']);
    expectLosslessPartition(parsed);
  });

  it('parses recurrence through its completion policy boundary', () => {
    const parsed = parse('- [ ] Ship 🔁 every week 🏁 DELETE ➕ 2026-08-01');

    expect(parsed).toMatchObject({
      recurrence: 'every week',
      onCompletion: 'delete',
      onCompletionExplicit: true,
      planning: { created: '2026-08-01' },
    });
    expect(spanText(parsed, 'recurrence')).toEqual(['🔁 every week']);
    expect(spanText(parsed, 'on-completion')).toEqual(['🏁 DELETE']);
    expectLosslessPartition(parsed);
  });

  it.each([
    ['🏁 delete', 'delete', true],
    ['🏁 DELETE', 'delete', true],
    ['🏁 Keep', 'keep', true],
    ['', 'keep', false],
  ] as const)('normalizes completion policy %j', (suffix, onCompletion, onCompletionExplicit) => {
    const parsed = parse(
      suffix.length > 0 ? `- [ ] Ship 🔁 every week ${suffix}` : '- [ ] Ship 🔁 every week',
    );

    expect(parsed).toMatchObject({ onCompletion, onCompletionExplicit });
    expectLosslessPartition(parsed);
  });

  it('inserts recurrence and completion policy before IDs without touching protected carriers', () => {
    const source =
      '> - [ ] `🔁 title` [🏁 label](https://example.test) #work 🆔 id-1 ⛔ prep-1 ^ship\r\n';
    const result = applyTaskCommand(codec, source, {
      type: 'patch',
      target: { type: 'task', ref },
      patch: {
        recurrence: { type: 'set', value: 'every week' },
        onCompletion: { type: 'set', value: 'delete' },
      },
    });

    expect(result).toEqual({
      type: 'changed',
      content:
        '> - [ ] `🔁 title` [🏁 label](https://example.test) #work 🔁 every week 🏁 delete 🆔 id-1 ⛔ prep-1 ^ship\r\n',
    });
  });

  it('clears recurrence and completion policy together as one valid candidate', () => {
    const source = '- [ ] Ship 🔁 every week 🏁 delete\r\n';
    const result = applyTaskCommand(codec, source, {
      type: 'patch',
      target: { type: 'task', ref },
      patch: {
        recurrence: { type: 'clear' },
        onCompletion: { type: 'clear' },
      },
    });

    expect(result).toEqual({ type: 'changed', content: '- [ ] Ship\r\n' });
  });

  it('rejects duplicate and malformed completion policies only when targeted', () => {
    expect(
      codec.applyLineEdit('- [ ] Ship 🏁 keep 🏁 delete', {
        type: 'set-on-completion',
        value: 'keep',
      }),
    ).toEqual({ type: 'invalid', issues: [{ code: 'duplicate-field', field: 'on-completion' }] });
    expect(
      codec.applyLineEdit('- [ ] Ship 🏁 later', {
        type: 'set-on-completion',
        value: 'keep',
      }),
    ).toEqual({
      type: 'invalid',
      issues: [{ code: 'invalid-on-completion', field: 'on-completion' }],
    });
  });

  it('rejects multiline recurrence and completion policy values through direct edits and patches', () => {
    expect(
      codec.applyLineEdit('- [ ] Ship', {
        type: 'set-recurrence',
        value: 'every\nweek',
      }),
    ).toEqual({ type: 'invalid', issues: [{ code: 'invalid-target', field: 'recurrence' }] });
    expect(
      codec.applyLineEdit('- [ ] Ship', {
        type: 'set-on-completion',
        value: 'keep\n- [ ] injected' as never,
      }),
    ).toEqual({ type: 'invalid', issues: [{ code: 'invalid-target', field: 'on-completion' }] });
    expect(
      applyTaskCommand(codec, '- [ ] Ship', {
        type: 'patch',
        target: { type: 'task', ref },
        patch: { recurrence: { type: 'set', value: 'every\nweek' } },
      }),
    ).toEqual({ type: 'invalid', issues: [{ code: 'invalid-target', field: 'recurrence' }] });
    expect(
      applyTaskCommand(codec, '- [ ] Ship', {
        type: 'patch',
        target: { type: 'task', ref },
        patch: { onCompletion: { type: 'set', value: 'delete\n- [ ] injected' as never } },
      }),
    ).toEqual({ type: 'invalid', issues: [{ code: 'invalid-target', field: 'on-completion' }] });
  });

  it('preserves invalid raw recurrence and lifecycle metadata across unrelated title, tag, and date edits', () => {
    const source =
      '> - [ ] `🔁 literal` [🏁 link](https://example.test) #old 🔁 nonsense 🏁 KEEP ➕ 2026-08-01 📅 2026-08-02 🆔 ship-1 ⛔ prep-1 ^ship\r\n';
    const titleChanged = codec.applyLineEdit(source, {
      type: 'set-title',
      markdownTitle: 'Renamed',
    });
    expect(titleChanged).toEqual({
      type: 'changed',
      content:
        '> - [ ] Renamed #old 🔁 nonsense 🏁 KEEP ➕ 2026-08-01 📅 2026-08-02 🆔 ship-1 ⛔ prep-1 ^ship\r\n',
    });
    const tagged = codec.applyLineEdit(
      (titleChanged as Extract<typeof titleChanged, { type: 'changed' }>).content,
      { type: 'change-tags', add: ['new'], remove: ['old'] },
    );
    expect(tagged).toEqual({
      type: 'changed',
      content:
        '> - [ ] Renamed #new 🔁 nonsense 🏁 KEEP ➕ 2026-08-01 📅 2026-08-02 🆔 ship-1 ⛔ prep-1 ^ship\r\n',
    });
    expect(
      codec.applyLineEdit((tagged as Extract<typeof tagged, { type: 'changed' }>).content, {
        type: 'set-date',
        field: 'due',
        value: '2026-08-03',
      }),
    ).toEqual({
      type: 'changed',
      content:
        '> - [ ] Renamed #new 🔁 nonsense 🏁 KEEP ➕ 2026-08-01 📅 2026-08-03 🆔 ship-1 ⛔ prep-1 ^ship\r\n',
    });
  });

  it('retains every duplicate occurrence while exposing legacy first-value semantics', () => {
    const parsed = parse('- [ ] Task 📅 2026-07-01 📅 2026-07-02 🔼 🔽');

    expect(parsed.planning.due).toBe('2026-07-01');
    expect(parsed.priority).toBe('C');
    expect(parsed.occurrences.get('due')).toHaveLength(2);
    expect(parsed.occurrences.get('priority')).toHaveLength(2);
    expectLosslessPartition(parsed);
  });

  it('does not skip a zero-duration first occurrence in favor of a later duplicate', () => {
    const parsed = parse('- [ ] Task ⏱️ 0m ⏱️ 1h');
    expect(parsed.planning.duration).toBeUndefined();
    expect(parsed.occurrences.get('duration')).toHaveLength(2);
    expectLosslessPartition(parsed);
  });

  it('keeps tags and nested tags as dedicated spans while preserving Markdown title markup', () => {
    const parsed = parse(
      '- [ ] Read [[Sources|secondary sources]] and [docs](https://example.test) #work #project/alpha-beta',
    );

    expect(parsed.markdownTitle).toBe(
      'Read [[Sources|secondary sources]] and [docs](https://example.test)',
    );
    expect(parsed.tags).toEqual(['#work', '#project/alpha-beta']);
    expect(spanText(parsed, 'tag')).toEqual(['#work', '#project/alpha-beta']);
    expectLosslessPartition(parsed);
  });

  it.each([
    '  - [ ] Indented',
    '\t- [ ] Tabbed',
    '> - [ ] Quoted',
    '> > - [ ] Nested callout task',
    '>>- [ ] Compact quote',
  ])('preserves indentation and blockquote/callout prefix in %j', (source) => {
    const parsed = parse(source);
    expect(spanText(parsed, 'prefix')).toHaveLength(1);
    expectLosslessPartition(parsed);
  });

  it('preserves CRLF as its own exact source span', () => {
    const source = '> - [ ] Windows task 📅 2026-07-20\r\n';
    const parsed = parse(source);

    expect(parsed.lineEnding).toBe('\r\n');
    expect(parsed.source.originalMarkdown).toBe(source);
    const separators = spanText(parsed, 'separator');
    expect(separators[separators.length - 1]).toBe('\r\n');
    expectLosslessPartition(parsed);
  });

  it.each([
    ['🆔 A', 'A'],
    ['🆔 abc-DEF_123', 'abc-DEF_123'],
    ['🆔️ id_with-vs16', 'id_with-vs16'],
  ])('recognizes the pinned task ID grammar in %j', (carrier, id) => {
    const parsed = parse(`- [ ] Task ${carrier}`);
    expect(spanText(parsed, 'task-id')).toEqual([carrier]);
    expect(parsed.markdownTitle).toBe('Task');
    expect(parsed.original).toContain(id);
    expectLosslessPartition(parsed);
  });

  it.each([
    '⛔ one',
    '⛔ one,two',
    '⛔ one, two',
    '⛔ one ,two',
    '⛔ one , two',
    '⛔️ one_1, two-2',
  ])('recognizes pinned dependency lists in %j', (carrier) => {
    const parsed = parse(`- [ ] Task ${carrier}`);
    expect(spanText(parsed, 'depends-on')).toEqual([carrier]);
    expect(parsed.markdownTitle).toBe('Task');
    expectLosslessPartition(parsed);
  });

  it('keeps the first value and each source range when a field repeats after a bad value', () => {
    const parsed = parse(
      '- [ ] Task ⏱️ bad 📅 later 📅 2026-12-01 ⏱️ 1h05m 📅 2026-12-04 🏁 DELETE',
    );
    expect(spanText(parsed, 'malformed-known')).toEqual(['⏱️ bad', '📅 later']);
    expect(spanText(parsed, 'due')).toEqual(['📅 2026-12-01', '📅 2026-12-04']);
    expect(parsed.planning).toEqual({ duration: 65, due: '2026-12-01' });
    expect(parsed.onCompletion).toBe('delete');
    expectLosslessPartition(parsed);
  });

  it('recognizes adjacent metadata only when separated by whitespace', () => {
    const parsed = parse('- [ ] Task 🆔 id-1 📅 2026-07-20 ⛔ prep,next ✅ 2026-07-21');
    expect(spanText(parsed, 'task-id')).toEqual(['🆔 id-1']);
    expect(spanText(parsed, 'depends-on')).toEqual(['⛔ prep,next']);
    expect(parsed.planning).toMatchObject({ due: '2026-07-20', completion: '2026-07-21' });
    expectLosslessPartition(parsed);
  });

  it.each(['🆔 id!', '🆔 id.dot', '🆔 id/next', '⛔ one,two!', '⛔ one,,two', '⛔ one,two/three'])(
    'retains partial ID/dependency matches as malformed-known spans in %j',
    (carrier) => {
      const parsed = parse(`- [ ] Task ${carrier}`);
      expect(parsed.occurrences.get('task-id') ?? []).toHaveLength(0);
      expect(parsed.occurrences.get('depends-on') ?? []).toHaveLength(0);
      expect(parsed.markdownTitle).toBe('Task');
      expect(spanText(parsed, 'malformed-known')).toEqual([carrier]);
      expectLosslessPartition(parsed);
    },
  );

  it('separates malformed recognized-looking carriers from unknown semantic emoji', () => {
    const source =
      '- [ ] Keep 🧭 north 📅 not-a-date ⏰ 9:5 ⏱️ nope ➕ 2026-7-1 🆔 bad.value ^bad/value';
    const parsed = parse(source);

    expect(parsed.planning).toEqual({});
    expect(parsed.markdownTitle).toBe('Keep 🧭 north');
    expect(spanText(parsed, 'malformed-known')).toEqual([
      '📅 not-a-date',
      '⏰ 9:5',
      '⏱️ nope',
      '➕ 2026-7-1',
      '🆔 bad.value',
      '^bad/value',
    ]);
    expect(spanText(parsed, 'unknown').length).toBeGreaterThan(0);
    expectLosslessPartition(parsed);
  });

  it('recognizes only a terminal Obsidian block ID', () => {
    const parsed = parse('- [ ] Mention ^middle in title ^terminal');
    expect(spanText(parsed, 'block-id')).toEqual(['^terminal']);
    expect(parsed.markdownTitle).toBe('Mention ^middle in title');
    expectLosslessPartition(parsed);
  });

  it('does not recognize a terminal caret token without the required whitespace boundary', () => {
    const parsed = parse('- [ ] Keep title^not-a-block');
    expect(spanText(parsed, 'block-id')).toEqual([]);
    expect(parsed.markdownTitle).toBe('Keep title^not-a-block');
    expectLosslessPartition(parsed);
  });

  it('parses shuffled suffix tokens from right to left without reordering source', () => {
    const source = '- [ ] Task 📅 2026-07-20 🔁 every week ⏫ ⏰ 14:30';
    const parsed = parse(source);

    expect(parsed.markdownTitle).toBe('Task');
    expect(parsed.recurrence).toBe('every week');
    expect(parsed.priority).toBe('B');
    expect(parsed.planning).toMatchObject({ due: '2026-07-20', time: '14:30' });
    expectLosslessPartition(parsed);
  });

  it('returns null for non-task source', () => {
    expect(codec.parseLine('> [!todo] Callout header', location)).toBeNull();
    expect(codec.parseLine('- plain bullet', location)).toBeNull();
  });

  it('uses the injected status catalog without requiring configured symbols to parse', () => {
    expect(codec.statusForSymbol('/')).toBe('in-progress');
    expect(codec.statusForSymbol('X')).toBe('done');
    expect(codec.statusForSymbol('?')).toBe('open');
    expect(parse('- [?] Unknown but compatible').statusSymbol).toBe('?');
  });
});

describe('task line tag and link boundaries', () => {
  const modelOf = (line: string) => expectDefined(parseTaskLineSourceModel(line));
  const mathBoldA = String.fromCodePoint(0x1d400);
  const partyPopper = String.fromCodePoint(0x1f389);

  it.each([
    ['skips tags attached to a word', '- [ ] Pay x#y and é#x #ok', ['#ok']],
    ['skips a tag after an astral letter', `- [ ] ${mathBoldA}#x #ok`, ['#ok']],
    ['skips a tag after an emoji', `- [ ] Pay x#y and ${partyPopper}#party #ok/sub`, ['#ok/sub']],
    ['hides a tag in an embed whose content starts with `[`', '- [ ] ![[[Note #tag]]', []],
    // Obsidian reads a tag inside Markdown link text (probe 4 P9); the tag grammar is SP1i's.
    ['hides a tag in a Markdown link right after an image opener', '- [ ] ![[a #t](b)', []],
  ])('%s', (_case, line, tags) => {
    expect(modelOf(line).tags).toEqual(tags);
  });

  // The tag sits in a link that starts inside a dropped match but after the kept link before it.
  // Skipping every match that starts inside a dropped match reads the tag `#tag`.
  it.each(['- [ ] [a]([[b) [c](#tag)]]', '- [ ] [[a[b](c]] [[#tag]])'])(
    'reads no tag in a link that starts inside a dropped match in %j',
    (line) => {
      const model = modelOf(line);

      expect(model.tags).toEqual([]);
      expect(model.markdownTitle).toBe(line.slice('- [ ] '.length));
    },
  );

  it('stays linear on many unclosed images', () => {
    const small = `- [ ] ${'![a](b '.repeat(1_000)}`;
    const large = `- [ ] ${'![a](b '.repeat(4_000)}`;

    // Four times the openers cost about 4x; a scan from every image opener costs 16x. The
    // threshold is their geometric mean, and interleaved pairs keep a CPU speed change to the
    // pair it splits.
    expect(
      interleavedRatio({
        small: () => parseTaskLineSourceModel(small),
        large: () => parseTaskLineSourceModel(large),
      }),
    ).toBeLessThan(8);
  });
});

const BACKSLASH = '\\';
const LATEX_ALPHA = String.raw`\alpha`;
const LATEX_BRACKETS = String.raw`\[x\] `;
const escapes = (count: number, escaped: string): string => (BACKSLASH + escaped).repeat(count);
const latexCommands = (count: number): string =>
  Array.from({ length: count }, () => LATEX_ALPHA).join(' + ');

describe('task line embeds and images', () => {
  const modelOf = (line: string) => expectDefined(parseTaskLineSourceModel(line));

  // SP1k UI QA defect 3 and probe 4: today the tag becomes a task tag and is cut out of the title.
  it.each([
    ['a wiki embed (probe 4 P1, P3)', '- [ ] ![[Note #tag]]'],
    ['a Markdown image (P2, P4)', '- [ ] ![alt #tag](img.png)'],
    ['an embed alias', '- [ ] ![[Note|alias #tag]]'],
    ['an embed alias in a table (P5)', String.raw`- [ ] ![[Note\|alias #tag]]`],
    ['an image destination in angle brackets (P7)', '- [ ] ![alt](<img #tag.png>)'],
  ])('keeps a tag inside %s in the title', (_case, line) => {
    const model = modelOf(line);

    expect(model.tags).toEqual([]);
    expect(model.markdownTitle).toBe(line.slice('- [ ] '.length));
  });

  it('keeps the whole of an embed that starts with `[` in the title', () => {
    // Master reads the same, as a wiki link after `!`, and SP1m reads an embed. The tag and link
    // boundaries check that the line reads no tag.
    expect(modelOf('- [ ] ![[[Note #tag]]').markdownTitle).toBe('![[[Note #tag]]');
  });

  // Probe 4: Obsidian reads these tags the same way.
  it.each([
    ['after an embed (P8)', '- [ ] ![[a]] #tag', ['#tag']],
    ['in a wiki link to a heading (P10)', '- [ ] [[Note #tag]]', []],
    // The plugin reads no image here because the alt text is empty, and Obsidian none because
    // the destination holds a space. If SP1q accepts empty alt text, it must refuse the space.
    ['in an image destination with a space (P6)', '- [ ] ![](a #tag.png)', ['#tag']],
  ])('reads the tag %s as Obsidian does', (_case, line, tags) => {
    expect(modelOf(line).tags).toEqual(tags);
  });

  // Today each field is read from inside the embed or image, and editing it rewrites the embed.
  it.each([
    ['due date', '- [ ] ![[Note 📅 2026-09-30]]', 'due'],
    ['due date in alt text', '- [ ] ![alt 📅 2026-09-30](img.png)', 'due'],
    ['priority', '- [ ] ![[Note ⏫]]', 'priority'],
    ['duration', '- [ ] ![[Note ⏱️ 1h30m]]', 'duration'],
    ['recurrence', '- [ ] ![alt 🔁 every day](img.png)', 'recurrence'],
    ['task id', '- [ ] ![[Note 🆔 abc123]]', 'malformed-known'],
  ] as const)('reads no %s inside an embed or image', (_case, line, kind) => {
    const parsed = parse(line);

    expect(spanText(parsed, kind)).toEqual([]);
    expect(parsed.markdownTitle).toBe(line.slice('- [ ] '.length));
    expectLosslessPartition(parsed);
  });

  it('still reads the tag and date after an embed', () => {
    const parsed = parse('- [ ] Task ![[Note]] #tag 📅 2026-09-30');

    expect(parsed.tags).toEqual(['#tag']);
    expect(parsed.planning.due).toBe('2026-09-30');
  });

  it('ends a recurrence at an embed as it does at a link', () => {
    // Today the recurrence runs over the embed and the rest of the title.
    const parsed = parse('- [ ] 🔁 every day ![[image.png]] rest');

    expect(parsed.recurrence).toBe('every day');
    expect(parsed.markdownTitle).toBe('![[image.png]] rest');
  });

  it('makes an image one atomic title range', () => {
    // Today the tag is a carrier inside the image.
    expect(modelOf('- [ ] ![alt #tag](img.png)').carriers).toEqual([
      { kind: 'title', from: 6, to: 26 },
    ]);
  });

  it('removes no tag from inside an embed', () => {
    // Today the edit rewrites the embed to `![[Note]]`.
    expect(
      codec.applyLineEdit('- [ ] ![[Note #tag]]', {
        type: 'change-tags',
        add: [],
        remove: ['#tag'],
      }),
    ).toEqual({ type: 'unchanged', content: '- [ ] ![[Note #tag]]' });
  });

  it('adds a due date instead of rewriting one inside an embed', () => {
    // Today the edit rewrites the embed to `![[Note 📅 2026-10-01]]`.
    expect(
      codec.applyLineEdit('- [ ] ![[Note 📅 2026-09-30]]', {
        type: 'set-date',
        field: 'due',
        value: '2026-10-01',
      }),
    ).toEqual({ type: 'changed', content: '- [ ] ![[Note 📅 2026-09-30]] 📅 2026-10-01' });
  });

  it('keeps the whole embed in the title', () => {
    const parsed = parse('- [ ] Review ![[Note #tag]] #real');

    // SP1n: the plain title keeps its legacy collapse patterns until title presentation changes it.
    expect(parsed.title).toBe('Review !🔗 Note #tag');
    expect(parsed.markdownTitle).toBe('Review ![[Note #tag]]');
    expect(parsed.tags).toEqual(['#real']);
  });
});

describe('TaskMarkdownCodec link reading', () => {
  it.each([
    ['a due date', String.raw`- [ ] Read [notes\](📅 2026-09-30)`, 'due', ['📅 2026-09-30']],
    ['a tag', String.raw`- [ ] see [a\](b #tag)`, 'tag', ['#tag']],
    // Today a wiki link to `a]b` is not read, so its tag is a task tag.
    ['no tag inside a wiki link with a single `]`', '- [ ] [[a]b #tag]]', 'tag', []],
  ] as const)('reads %s as Obsidian reads the links around it', (_case, source, kind, expected) => {
    expect(spanText(parse(source), kind)).toEqual(expected);
  });

  it('keeps a due date inside a link that an escaped lookalike no longer hides', () => {
    // SP1q: this relies on a destination with a space being a link, which Obsidian refuses.
    expect(spanText(parse(String.raw`- [ ] \[x](a [y](📅 2026-09-30) c)`), 'due')).toEqual([]);
  });

  it.each([
    ['a wiki target', (count: number) => `[[${escapes(count, 'a')}`],
    ['a wiki alias', (count: number) => `[[a|${escapes(count, 'a')}`],
    ['a Markdown text', (count: number) => `[${escapes(count, 'a')}`],
    ['a Markdown destination', (count: number) => `[a](${escapes(count, 'a')}`],
    ['an interval', (count: number) => `Prove it on $[0, 1)$ with ${latexCommands(count)}`],
  ] as const)('keeps escapes after %s in a task line linear', (_case, body) => {
    // A line has a fixed parse cost, so these sizes are larger than in test/links.test.ts.
    const small = `- [ ] ${body(10)}`;
    const large = `- [ ] ${body(18)}`;

    expect(
      interleavedRatio({
        small: () => codec.parseLine(small, location),
        large: () => codec.parseLine(large, location),
      }),
    ).toBeLessThan(8);
  });

  it.each([
    ['unclosed Markdown links', (count: number) => '[a](b '.repeat(count)],
    [
      'unclosed links before an escaped parenthesis',
      (count: number) => `${'[a](b '.repeat(count)}${BACKSLASH})`,
    ],
    // The closing parenthesis keeps the escaped openers inside the searched text.
    ['escaped openers', (count: number) => `[${escapes(count, '[')})`],
    ['LaTeX brackets', (count: number) => `[${LATEX_BRACKETS.repeat(count)})`],
    ['unclosed wiki links', (count: number) => '[[a'.repeat(count)],
    ['unclosed embeds', (count: number) => '![['.repeat(count)],
    ['escaped brackets in a wiki link', (count: number) => `[[${escapes(count, '[')}`],
  ] as const)('avoids quadratic growth for repeated %s in a task line', (_case, body) => {
    const small = `- [ ] ${body(500)}`;
    const large = `- [ ] ${body(2_000)}`;

    expect(
      interleavedRatio({
        small: () => codec.parseLine(small, location),
        large: () => codec.parseLine(large, location),
      }),
    ).toBeLessThan(8);
  });
});

// Title fragments for seeded task lines: links of each kind, whitespace runs, openers, closers,
// escapes, a tag, and task fields. The two wiki links with a lone CR in a whitespace run render as
// links that the source does not hold. Characters that do not show are built from their codes.
const CR = String.fromCharCode(13);
const TAB = String.fromCharCode(9);
const NO_BREAK_SPACE = String.fromCharCode(0xa0);
const LINE_SEPARATOR = String.fromCharCode(0x2028);
const TITLE_FRAGMENTS = [
  '[[a]]',
  '[[a b]]',
  '[[c]]',
  '[[a|b]]',
  `[[a${BACKSLASH}|b]]`,
  `[[a ${CR} b]]`,
  `[[a ${CR} [x](y) b]]`,
  '[a](b)',
  '[x y](z)',
  '![[e]]',
  '![i](j)',
  '`k`',
  '``',
  ' ',
  '  ',
  TAB,
  CR,
  NO_BREAK_SPACE,
  LINE_SEPARATOR,
  BACKSLASH,
  BACKSLASH + BACKSLASH,
  `${BACKSLASH}[`,
  `${BACKSLASH}!`,
  '[',
  ']',
  '(',
  ')',
  '[[',
  ']]',
  '](',
  '![[',
  '![',
  '!',
  '|',
  'x',
  '#t',
  ' #t ',
  ' 📅 2026-09-30 ',
  ' ⏫ ',
  ' 🔁 every day ',
  ' 🆔 abc ',
  ' ⏰ 10:00 ',
  ' ^blk',
];
// The replacement appears nowhere in the fragments, so an edit that is not refused changes the
// line, and the replacement marks where.
const TITLE_REPLACEMENT = '[[@Z@]]';

interface TitleEditTally {
  linkRefusals: number;
  otherRefusals: number;
  refusedLinesWithCr: number;
  rewrites: number;
}

/** `count` task lines of 1 to 12 seeded title fragments, the same on every run. */
function seededTitleLines(count: number): string[] {
  const next = seededRandom(20_260_927);
  return Array.from({ length: count }, () => {
    const fragments = Array.from(
      { length: 1 + next(12) },
      () => TITLE_FRAGMENTS[next(TITLE_FRAGMENTS.length)] ?? '',
    );
    return `- [ ] ${fragments.join('')}`;
  });
}

interface TitleFragment {
  readonly from: number;
  readonly to: number;
}

/** How a span takes part in the title fragments, by the rules the domain joins them with. */
function titleSpanRole(
  span: SourceSpan,
  contentEnd: number,
): 'extends' | 'continues' | 'ends' | 'skipped' {
  if (span.kind === 'prefix' || (span.kind === 'separator' && span.from === contentEnd)) {
    return 'skipped';
  }
  if (span.kind === 'title' || span.kind === 'unknown') return 'extends';
  return span.kind === 'separator' ? 'continues' : 'ends';
}

/**
 * The title fragments of a line, rebuilt from its spans as the domain joins them: title and
 * unknown spans extend a fragment, a separator inside one continues it, any other span ends it,
 * and the prefix and the line's final separator are skipped.
 */
function titleFragmentsOf(parsed: ParsedTaskLine): TitleFragment[] {
  const contentEnd = parsed.original.length - parsed.lineEnding.length;
  const fragments: TitleFragment[] = [];
  let open: TitleFragment | undefined;
  for (const span of parsed.spans) {
    const role = titleSpanRole(span, contentEnd);
    if (role === 'extends') {
      open = { from: open?.from ?? span.from, to: span.to };
    } else if (role === 'ends') {
      if (open !== undefined) fragments.push(open);
      open = undefined;
    }
  }
  if (open !== undefined) fragments.push(open);
  return fragments;
}

interface RenderedTitle {
  readonly text: string;
  /** The source index that each character of `text` comes from, or -1 for the join's space. */
  readonly sources: readonly number[];
}

/**
 * The title the panel renders for a line, rebuilt without the codec: the title fragments joined
 * with one space, each run of two or more whitespace characters collapsed to one space that comes
 * from the run's first source index, and the ends trimmed.
 */
function renderedTitle(parsed: ParsedTaskLine): RenderedTitle {
  const joined: number[] = [];
  for (const [index, fragment] of titleFragmentsOf(parsed).entries()) {
    if (index > 0) joined.push(-1);
    for (let at = fragment.from; at < fragment.to; at++) joined.push(at);
  }
  const joinedText = joined.map((at) => (at < 0 ? ' ' : (parsed.original[at] ?? ''))).join('');
  let text = '';
  const sources: number[] = [];
  let copied = 0;
  const runs = /\s{2,}/gu;
  let run: RegExpExecArray | null;
  while ((run = runs.exec(joinedText)) !== null) {
    text += `${joinedText.slice(copied, run.index)} `;
    sources.push(...joined.slice(copied, run.index), joined[run.index] ?? -1);
    copied = run.index + run[0].length;
  }
  text += joinedText.slice(copied);
  sources.push(...joined.slice(copied));
  const from = text.length - text.trimStart().length;
  const to = text.trimEnd().length;
  return { text: text.slice(from, to), sources: sources.slice(from, to) };
}

/**
 * Whether the source holds a link at source index `at` that renders as `raw`: a link that
 * `parseLinks` reads over the title fragment holding `at` starts there, and its text, with each
 * run of two or more whitespace characters collapsed to one space, is `raw`.
 */
function sourceHoldsLinkAt(parsed: ParsedTaskLine, at: number, raw: string): boolean {
  const fragment = titleFragmentsOf(parsed).find(({ from, to }) => from <= at && at < to);
  if (fragment === undefined) return false;
  return parseLinks(parsed.original.slice(fragment.from, fragment.to)).some(
    (link) => fragment.from + link.index === at && link.raw.replace(/\s{2,}/gu, ' ') === raw,
  );
}

function editSeededTitleLink(line: string, occurrence: number): LineEditResult {
  return codec.applyLineEdit(line, {
    type: 'edit-link',
    occurrence,
    replacement: TITLE_REPLACEMENT,
  });
}

function isLinkRefusal(result: LineEditResult): boolean {
  return (
    result.type === 'invalid' &&
    result.issues.length === 1 &&
    result.issues[0]?.code === 'invalid-target' &&
    result.issues[0].field === 'link'
  );
}

/** A title link the panel shows, with the source index its first character comes from. */
interface ShownTitleLink {
  readonly raw: string;
  readonly at: number;
}

/**
 * Judges the edit of shown title link `occurrence`. A rewrite must start at the source index of
 * the link's first character and replace text that collapses to the link's text. A refusal with
 * `invalid-target` on `link` must concern a link that the source does not hold there. A refusal
 * with another issue, a title edit that would add a field, is counted and not judged. Returns the
 * edit when it is wrong.
 */
function shownLinkEditSlip(
  parsed: ParsedTaskLine,
  occurrence: number,
  shown: ShownTitleLink,
  tally: TitleEditTally,
): string | undefined {
  const line = parsed.original;
  const result = editSeededTitleLink(line, occurrence);
  if (result.type === 'changed') {
    const from = result.content.indexOf(TITLE_REPLACEMENT);
    const length = line.length + TITLE_REPLACEMENT.length - result.content.length;
    const written = line.slice(from, from + length);
    if (from === shown.at && written.replace(/\s{2,}/gu, ' ') === shown.raw) {
      tally.rewrites++;
      return undefined;
    }
  } else if (result.type === 'invalid' && !isLinkRefusal(result)) {
    tally.otherRefusals++;
    return undefined;
  } else if (isLinkRefusal(result) && !sourceHoldsLinkAt(parsed, shown.at, shown.raw)) {
    tally.linkRefusals++;
    return undefined;
  }
  return JSON.stringify({ line, occurrence, shown, result });
}

/**
 * Checks that the title rebuilt from the spans equals the codec's, judges the edit of each title
 * link the panel shows on `line`, and checks that the edit of the occurrence after the last does
 * not change the line. Returns the first wrong result.
 */
function titleEditSlip(line: string, tally: TitleEditTally): string | undefined {
  const parsed = parse(line);
  const title = renderedTitle(parsed);
  if (title.text !== parsed.markdownTitle) return JSON.stringify({ line, rebuilt: title.text });
  const shown = parseLinks(parsed.markdownTitle);
  const linkRefusalsBefore = tally.linkRefusals;
  for (const [occurrence, link] of shown.entries()) {
    const at = title.sources[link.index] ?? -1;
    const slip = shownLinkEditSlip(parsed, occurrence, { raw: link.raw, at }, tally);
    if (slip !== undefined) return slip;
  }
  if (tally.linkRefusals > linkRefusalsBefore && line.includes(CR)) tally.refusedLinesWithCr++;
  const past = editSeededTitleLink(line, shown.length);
  return past.type === 'changed'
    ? JSON.stringify({ line, occurrence: shown.length, past })
    : undefined;
}

describe('title link edits and the panel numbering', () => {
  it('rewrites each title link where the panel shows it, or refuses one the source does not hold there, on seeded lines', () => {
    const tally: TitleEditTally = {
      linkRefusals: 0,
      otherRefusals: 0,
      refusedLinesWithCr: 0,
      rewrites: 0,
    };
    let slip: string | undefined;
    for (const line of seededTitleLines(3_000)) slip ??= titleEditSlip(line, tally);

    expect(slip).toBeUndefined();
    // Measured on these lines: 1,056 hold a CR, and the panel shows 3,772 links on 2,011 of them.
    // The edits rewrite 2,934 and refuse 838 as links the source does not hold there, on 717
    // lines, each of which holds a CR. None is refused for another issue.
    expect(tally.refusedLinesWithCr).toBeGreaterThan(0);
    expect(tally.rewrites).toBeGreaterThanOrEqual(2_900);
  });
});

describe('ordinary tag validity at the codec write boundary', () => {
  it.each(['#123', '#bad//part', '#bad/'])('rejects %s without changing authored bytes', (tag) => {
    const source = '- [ ] Task #keep ^block';
    expect(
      applyTaskCommand(codec, source, {
        type: 'patch',
        target: { type: 'task', ref },
        patch: { tags: { add: [tag] } },
      }),
    ).toMatchObject({ type: 'invalid' });
    expect(parse(source).original).toBe(source);
  });
});

describe('strict status semantic transition', () => {
  it('clears cancellation on a semantic transition while ordinary same-symbol edits stay unchanged', () => {
    const source = '- [x] Task ❌ 2026-07-01';
    const edit = { type: 'set-status' as const, symbol: 'x', today: '2026-08-01' };
    expect(codec.applyLineEdit(source, edit)).toEqual({ type: 'unchanged', content: source });
    expect(codec.applyLineEdit(source, { ...edit, semanticTransition: true })).toEqual({
      type: 'changed',
      content: '- [x] Task ✅ 2026-08-01',
    });
  });
});

describe('authored task marker offsets', () => {
  it.each(['-', '*', '+', '1.', '1)'])(
    'partitions %s without changing authored bytes',
    (marker) => {
      const source = `${marker} [ ] Ordinary`;
      expectLosslessPartition(parse(source));
      expect(parse(source).markdownTitle).toBe('Ordinary');
    },
  );
  it('edits only the status or title after a quoted multi-digit ordinal', () => {
    const source = '> \t12) [ ] Original #keep\r\n';
    expectLosslessPartition(parse(source));
    expect(
      codec.applyLineEdit(source, {
        type: 'set-status',
        symbol: 'x',
        today: '2026-10-03',
        addCompletionDate: false,
      }),
    ).toEqual({
      type: 'changed',
      content: '> \t12) [x] Original #keep\r\n',
    });
    expect(codec.applyLineEdit(source, { type: 'set-title', markdownTitle: 'Changed' })).toEqual({
      type: 'changed',
      content: '> \t12) [ ] Changed #keep\r\n',
    });
  });
});

describe('authored timed duration', () => {
  const overflow = '- [ ] Task ⏰ 20:30 ⏱️ 99h 📅 2026-07-20';

  it.each(['20:30', '21:00'])('normalizes even an idempotent explicit time edit to %s', (time) => {
    expect(codec.applyLineEdit(overflow, { type: 'set-time', value: time })).toEqual({
      type: 'changed',
      content:
        time === '20:30'
          ? '- [ ] Task ⏰ 20:30 ⏱️ 3h30m 📅 2026-07-20'
          : '- [ ] Task ⏰ 21:00 ⏱️ 3h 📅 2026-07-20',
    });
  });

  it('normalizes duration against the existing time', () => {
    expect(codec.applyLineEdit(overflow, { type: 'set-duration', value: 1200 })).toEqual({
      type: 'changed',
      content: '- [ ] Task ⏰ 20:30 ⏱️ 3h30m 📅 2026-07-20',
    });
  });

  it('normalizes only the final correlated candidate regardless of edit order', () => {
    for (const edits of [
      [
        { type: 'set-duration' as const, value: 600 },
        { type: 'set-time' as const, value: '09:00' },
      ],
      [
        { type: 'set-time' as const, value: '09:00' },
        { type: 'set-duration' as const, value: 600 },
      ],
    ]) {
      expect(codec.applyLineEdits(overflow, edits)).toEqual({
        type: 'changed',
        content: '- [ ] Task ⏰ 09:00 ⏱️ 10h 📅 2026-07-20',
      });
    }
  });

  it.each([
    { type: 'set-title' as const, markdownTitle: 'Changed' },
    { type: 'change-tags' as const, add: ['#tag'], remove: [] },
    { type: 'set-date' as const, field: 'due' as const, value: '2026-07-21' },
  ])('retains oversized source bytes during unrelated $type', (edit) => {
    const result = codec.applyLineEdit(overflow, edit);
    expect(result.type).toBe('changed');
    if (result.type !== 'invalid') expect(result.content).toContain('⏰ 20:30 ⏱️ 99h');
  });

  it('bounds a cleared time to a day and clears duration without adding a default', () => {
    expect(codec.applyLineEdit(overflow, { type: 'set-time', value: null })).toEqual({
      type: 'changed',
      content: '- [ ] Task ⏱️ 24h 📅 2026-07-20',
    });
    expect(codec.applyLineEdit(overflow, { type: 'set-duration', value: null })).toEqual({
      type: 'changed',
      content: '- [ ] Task ⏰ 20:30 📅 2026-07-20',
    });
    expect(codec.applyLineEdit('- [ ] Task', { type: 'set-duration', value: 5940 })).toEqual({
      type: 'changed',
      content: '- [ ] Task ⏱️ 24h',
    });
  });

  it.each(['⏰ 20:30 ⏱️ 99h ⏱️ 1h', '⏰ 20:30 ⏰ 21:00 ⏱️ 99h'])(
    'rejects an ambiguous or malformed normalized pair: %s',
    (metadata) => {
      expect(
        codec.applyLineEdit(`- [ ] Task ${metadata}`, { type: 'set-time', value: '21:00' }).type,
      ).toBe('invalid');
    },
  );

  it('applies the invariant through patch, set-time-slot and move-time-slot commands', () => {
    const commands = [
      {
        type: 'patch' as const,
        target: { type: 'task' as const, ref },
        patch: {
          time: { type: 'set' as const, value: localTime('21:00') },
          duration: { type: 'set' as const, value: durationMinutes(1200) },
        },
      },
      {
        type: 'set-time-slot' as const,
        ref,
        date: localDate('2026-07-20'),
        time: localTime('21:00'),
      },
      { type: 'move-time-slot' as const, ref, days: 0, time: localTime('21:00') },
    ];
    for (const command of commands) {
      expect(applyTaskCommand(codec, overflow, command)).toEqual({
        type: 'changed',
        content: '- [ ] Task ⏰ 21:00 ⏱️ 3h 📅 2026-07-20',
      });
    }
  });
});

it('normalizes a fresh child time edit through the existing public patch contract', () => {
  expect(
    applyTaskCommand(codec, '  - [ ] Child ⏰ 20:30 ⏱️ 99h', {
      type: 'patch',
      target: {
        type: 'subtask',
        ref: {
          parent: { type: 'task', ref },
          relativeLine: 1,
          originalBlock: '  - [ ] Child ⏰ 20:30 ⏱️ 99h',
        },
      },
      patch: { time: { type: 'set', value: localTime('21:00') } },
    }),
  ).toEqual({ type: 'changed', content: '  - [ ] Child ⏰ 21:00 ⏱️ 3h' });
});

describe('untimed within-day duration writes', () => {
  it.each([
    [1500, '24h'],
    [1440, '24h'],
    [1320, '22h'],
  ])('normalizes a new %i minute duration to %s without adding time or date', (value, expected) => {
    expect(
      codec.applyLineEdit('- [ ] Task', { type: 'set-duration', value: Number(value) }),
    ).toEqual({ type: 'changed', content: `- [ ] Task ⏱️ ${expected}` });
  });
  it('normalizes idempotent oversized duration and only the final correlated candidate', () => {
    expect(codec.applyLineEdit('- [ ] Task ⏱️ 25h', { type: 'set-duration', value: 1500 })).toEqual(
      { type: 'changed', content: '- [ ] Task ⏱️ 24h' },
    );
    for (const edits of [
      [
        { type: 'set-time' as const, value: null },
        { type: 'set-duration' as const, value: 1500 },
      ],
      [
        { type: 'set-duration' as const, value: 1500 },
        { type: 'set-time' as const, value: null },
      ],
    ])
      expect(codec.applyLineEdits('- [ ] Task ⏰ 23:59 ⏱️ 99h', edits)).toEqual({
        type: 'changed',
        content: '- [ ] Task ⏱️ 24h',
      });
  });
  it('reads legacy duration and preserves it through unrelated edits', () => {
    const source = '- [ ] Task ⏱️ 99h';
    expect(parse(source).planning.duration).toBe(5940);
    for (const edit of [
      { type: 'set-title' as const, markdownTitle: 'Changed' },
      { type: 'change-tags' as const, add: ['#tag'], remove: [] },
      { type: 'set-date' as const, field: 'due' as const, value: '2026-07-21' },
      { type: 'set-status' as const, symbol: '/', today: '2026-07-21', addCompletionDate: false },
    ]) {
      const result = codec.applyLineEdit(source, edit);
      expect(result.type).toBe('changed');
      if (result.type !== 'invalid') expect(result.content).toContain('⏱️ 99h');
    }
  });
  it.each(['⏰ 99:99', '⏰ nope', '⏰'])(
    'keeps an opaque companion %s instead of treating it as absent',
    (time) => {
      expect(
        codec.applyLineEdit(`- [ ] Task ${time} ⏱️ 99h`, { type: 'set-duration', value: 1500 }),
      ).toEqual({ type: 'changed', content: `- [ ] Task ${time} ⏱️ 25h` });
    },
  );
  it.each(['⏱️ 25h ⏱️ 99h', '⏰ 20:30 ⏰ 21:00 ⏱️ 99h'])(
    'rejects ambiguous timing %s',
    (timing) => {
      expect(
        codec.applyLineEdit(`- [ ] Task ${timing}`, { type: 'set-duration', value: 1500 }).type,
      ).toBe('invalid');
    },
  );
});
