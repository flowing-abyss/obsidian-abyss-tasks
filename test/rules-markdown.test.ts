import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NoteTemplateService } from '../src/notes/NoteTemplateService';
import { projectRuleFacts, type RuleIntent } from '../src/rules';
import { createRuleTaskWriter, type RuleArchiveJournal } from '../src/rules/RuleTaskWriter';
import { deferred } from './helpers';
import { publicApiHarness, type PublicApiHarness } from './support/publicApiHarness';

type Payload<T> = T extends RuleIntent
  ? Omit<T, 'ruleId' | 'actionId' | 'sourceId' | 'targetId'>
  : never;
type Change = Payload<RuleIntent>;
const handles: PublicApiHarness[] = [];
afterEach(() => {
  for (const handle of handles.splice(0)) handle.dispose();
  vi.restoreAllMocks();
});
async function harness(
  files: Record<string, string>,
  options: Parameters<typeof publicApiHarness>[1] = {},
) {
  const h = await publicApiHarness(files, { ...options, provision: true });
  handles.push(h);
  const write = createRuleTaskWriter(h.service);
  const journal = {
    before: vi.fn(async (_destination: string) => {}),
    settled: vi.fn(async () => {}),
  };
  function target(
    title: string,
    change: Change,
    current = () => true,
    log: RuleArchiveJournal = journal,
  ) {
    const projected = projectRuleFacts(h.service.queries.list(), () => undefined);
    const fact = projected.facts.find((f) => f.title === title);
    if (fact === undefined) throw new Error(`Missing fixture task ${title}`);
    const ref = projected.refs.get(fact.id);
    if (ref === undefined) throw new Error('Missing fixture ref');
    const comment = change.field === 'comment' ? fact.comments[0] : undefined;
    const intent = {
      ruleId: 'rule',
      actionId: 'act',
      sourceId: fact.id,
      targetId: fact.id,
      ...change,
    };
    return write(
      intent,
      ref,
      comment === undefined ? undefined : projected.commentRefs.get(comment.id),
      current,
      log,
    );
  }
  return { ...h, target, journal };
}

it('explains why an empty replacement cannot erase the entire task title', async () => {
  const h = await harness({ 'Tasks.md': '- [ ] Draft' });
  expect(await h.target('Draft', { field: 'title', before: 'Draft', after: '' })).toEqual({
    state: 'skipped',
    message: 'Keep a nonempty task title on a single line.',
  });
});

describe('rule writes through the task application', () => {
  it.each(['revision-changed', 'semantics-changed'] as const)(
    'leaves transient %s out of user-facing run diagnostics',
    async (reason) => {
      const h = await harness({ 'a.md': '- [ ] A\n' });
      vi.spyOn(h.service, 'setCheckedStatus').mockResolvedValueOnce({ type: 'rejected', reason });
      expect(await h.target('A', { field: 'status', before: ' ', after: 'x' })).toEqual({
        state: reason === 'revision-changed' ? 'retryable' : 'stale',
      });
      expect(await h.read('a.md')).toBe('- [ ] A\n');
    },
  );
  it('retains the exact Markdown for stale, mismatched and already stopped timer requests', async () => {
    const original = '- [ ] Root\n  - [ ] Child\n';
    const h = await harness({ 'a.md': original });
    const root = h.index.list()[0];
    const child = root?.subtasks[0];
    if (root === undefined || child === undefined) throw new Error('Missing fixture');
    const owner = { type: 'subtask', ref: child.ref } as const;
    const process = vi.spyOn(h.app.vault, 'process');
    expect(await h.service.setOwnedTracking(owner, false, () => true)).toMatchObject({
      type: 'ok',
      changed: false,
    });
    expect(await h.service.setOwnedTracking(owner, true, () => false)).toMatchObject({
      type: 'not-found',
    });
    for (const ref of [
      { ...child.ref, relativeLine: child.ref.relativeLine + 1 },
      { ...child.ref, originalBlock: '- [ ] Earlier child' },
    ]) {
      expect(
        await h.service.setOwnedTracking({ type: 'subtask', ref }, true, () => true),
      ).toMatchObject({ type: 'conflict' });
    }
    expect(process).not.toHaveBeenCalled();
    expect(await h.read('a.md')).toBe(original);
  });

  it.each<[string, string, Change]>([
    ['A', 'Better', { field: 'title', before: 'A', after: 'Better' }],
    ['A', 'A 📅 2026-08-03', { field: 'due', before: null, after: '2026-08-03' }],
    ['A', 'A ⏳ 2026-08-03', { field: 'scheduled', before: null, after: '2026-08-03' }],
    ['A', 'A 🛫 2026-08-03', { field: 'start', before: null, after: '2026-08-03' }],
    ['A', 'A ⏰ 09:30', { field: 'time', before: null, after: '09:30' }],
    ['A', 'A ⏱️ 45m', { field: 'duration', before: null, after: 45 }],
    ['A 🔺', 'A', { field: 'priority', before: 'A', after: 'D' }],
    ['A #one', 'A #two', { field: 'tags', before: ['#one'], after: ['#two'] }],
    ['A 📅 2026-08-03', 'A', { field: 'due', before: '2026-08-03', after: null }],
    [
      'A\n    - > before',
      'A\n    - > after',
      { field: 'description', before: 'before', after: 'after' },
    ],
    [
      'A\n    - 2026-07-14: before',
      'A\n    - 2026-07-14: after',
      { field: 'comment', commentId: 'comment', before: 'before', after: 'after' },
    ],
  ])('edits a child without touching siblings (%s to %s)', async (before, after, change) => {
    const content = (s: string) =>
      `# Heading\n- [ ] Parent #keep\n  - [ ] ${s}\n  - [ ] Sibling ^keep\n`;
    const h = await harness({ 'a.md': content(before) });
    expect(await h.target('A', change)).toMatchObject({ state: 'changed' });
    expect(await h.read('a.md')).toBe(content(after));
  });
  it.each<Change>([
    { field: 'title', before: 'A', after: 'Edited' },
    { field: 'status', before: ' ', after: 'x' },
    { field: 'running', before: false, after: true },
  ])('rechecks related source while a %s write waits', async (change) => {
    const original = '- [ ] A\n';
    const h = await harness({ 'a.md': original, 'b.md': '- [ ] Witness\n' });
    const witness = h.index.list().find((root) => root.markdownTitle === 'Witness');
    if (witness === undefined) throw new Error('Missing witness');
    const ref = witness.ref;
    const process = h.app.vault.process.bind(h.app.vault);
    vi.spyOn(h.app.vault, 'process').mockImplementationOnce(async (file, callback) => {
      await h.external('b.md', '- [ ] Edited witness\n');
      return process(file, callback);
    });
    expect(await h.target('A', change, () => h.index.resolve(ref).type === 'exact')).toMatchObject({
      state: 'stale',
    });
    expect(await h.read('a.md')).toBe(original);
  });
  it('archives to a configured excluded note while keeping it out of ordinary queries', async () => {
    const excluded = 'tasks/archive.md';
    const h = await harness(
      { 'a.md': '- [x] A\n', [excluded]: '# Archive\n' },
      {
        index: {
          excludeSource: (source) => source.filePath === excluded,
          excludePath: (path) => path === excluded,
        },
      },
    );
    expect((await h.target('A', { field: 'archive', before: false, after: true })).state).toBe(
      'changed',
    );
    expect(await h.read(excluded)).toContain('- [x] A');
    expect(h.index.list()).toEqual([]);
  });
  it('preserves timer Markdown when a checked status consumes its own reference', async () => {
    const h = await harness({ 'a.md': '- [ ] A\n  - 2026-08-01T10:00:00+00:00 →\n' });
    const root = h.index.list()[0];
    if (root === undefined) throw new Error('Missing fixture');
    const result = await h.target(
      'A',
      { field: 'status', before: ' ', after: 'x' },
      () => h.index.resolve(root.ref).type === 'exact',
    );
    expect(result.state).toBe('changed');
    expect(await h.read('a.md')).toBe('- [x] A ✅ 2026-08-01\n  - 2026-08-01T10:00:00+00:00 →\n');
  });
  it('uses completion stamps and recurrence handling', async () => {
    const h = await harness({ 'a.md': '- [ ] A 🔁 every day 📅 2026-08-01\n' });
    expect(await h.target('A', { field: 'status', before: ' ', after: 'x' })).toMatchObject({
      state: 'changed',
    });
    const result = await h.read('a.md');
    expect(result).toContain('- [ ] A');
    expect(result).toContain('📅 2026-08-02');
    expect(result).toContain('- [x] A');
    expect(result).toContain('✅ 2026-08-01');
  });
  it('starts on an idle child and discards a short session when the child stops', async () => {
    const original = '- [ ] Root\n  - [ ] Child\n';
    const h = await harness({ 'a.md': original });
    expect((await h.target('Child', { field: 'running', before: false, after: true })).state).toBe(
      'changed',
    );
    expect(await h.read('a.md')).toContain('2026-08-01T12:00:00+00:00 →');
    expect((await h.target('Child', { field: 'running', before: true, after: false })).state).toBe(
      'changed',
    );
    expect(await h.read('a.md')).toBe(original);
  });
  it('starts alongside a timer opened by a queued user action', async () => {
    const h = await harness({ 'a.md': '- [ ] A\n', 'b.md': '- [ ] Manual\n' });
    const manual = h.index.list().find((root) => root.markdownTitle === 'Manual');
    if (manual === undefined) throw new Error('Missing manual task');
    const start = h.service.execute({
      type: 'start-tracking',
      parent: { type: 'task', ref: manual.ref },
    });
    const automated = h.target('A', { field: 'running', before: false, after: true });
    expect((await start).type).toBe('ok');
    expect((await automated).state).toBe('changed');
    expect(await h.read('a.md')).toContain(' →');
    expect(await h.read('b.md')).toContain(' →');
  });
  it('closes only entries owned by the matched occurrence', async () => {
    const entry = '  - 2026-08-01T10:00:00+00:00 →';
    const foreign = `- [ ] Foreign\n${entry}\n`;
    const h = await harness({
      'a.md': `- [ ] A\n${entry}\n${entry.replace('10:00', '11:00')}\n`,
      'b.md': foreign,
    });
    expect(await h.target('A', { field: 'running', before: true, after: false })).toMatchObject({
      state: 'changed',
    });
    expect(await h.read('a.md')).toMatch(/ → 2026.*\n.* → 2026/u);
    expect(await h.read('b.md')).toBe(foreign);
  });
  it('persists archive interlock before provisioning and clears after confirmed removal', async () => {
    const h = await harness({ 'a.md': '- [x] A\n- [ ] Sibling\n' });
    let destination = '';
    const outcome = await h.target(
      'A',
      { field: 'archive', before: false, after: true },
      () => true,
      {
        before: async (path) => {
          expect(h.app.vault.getFileByPath(path)).toBeNull();
          destination = path;
        },
        settled: async () => {
          expect(await h.read('a.md')).toBe('- [ ] Sibling\n');
        },
      },
    );
    expect(outcome).toMatchObject({ state: 'changed' });
    expect(await h.read(destination)).toContain('- [x] A');
  });
  it('retains the source if another edit removes the copied archive block', async () => {
    const source = '- [x] A\n';
    const dest = 'tasks/archive.md';
    const h = await harness({ 'a.md': source, [dest]: '# Archive\n' });
    const process = h.app.vault.process.bind(h.app.vault);
    vi.spyOn(h.app.vault, 'process').mockImplementation(async (file, callback) => {
      if (file.path === 'a.md') await h.external(dest, '# Changed by sync\n');
      return process(file, callback);
    });
    expect((await h.target('A', { field: 'archive', before: false, after: true })).state).toBe(
      'partial',
    );
    expect(await h.read('a.md')).toBe(source);
    expect(h.journal.settled).not.toHaveBeenCalled();
  });
  it('leaves unrelated authored content intact across repeated rule edits', async () => {
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[a-z]{1,14}$/u), async (suffix) => {
        const prefix = `## ${suffix}\n- [ ] ${suffix} #keep\n`;
        const original = `${prefix}- [ ] Target\n`;
        const h = await harness({ 'a.md': original });
        const change = { field: 'due', before: null, after: '2026-08-03' } as const;
        expect((await h.target('Target', change)).state).toBe('changed');
        const process = vi.spyOn(h.app.vault, 'process');
        expect((await h.target('Target', change)).state).toBe('unchanged');
        expect(process).not.toHaveBeenCalled();
        expect(await h.read('a.md')).toBe(`${prefix}- [ ] Target 📅 2026-08-03\n`);
      }),
      { numRuns: 12, seed: 421 },
    );
  });
  it('resumes a pending native receipt after inspection without copying twice', async () => {
    const source = '- [x] A\n';
    const h = await harness({ 'a.md': source, 'tasks/archive.md': '# Archive\n' });
    let enabled = true;
    const process = h.app.vault.process.bind(h.app.vault);
    vi.spyOn(h.app.vault, 'process')
      .mockImplementationOnce(process)
      .mockImplementationOnce(async (file, callback) => {
        enabled = false;
        return process(file, callback);
      });
    const archive = () =>
      h.target('A', { field: 'archive', before: false, after: true }, () => enabled);
    expect((await archive()).state).toBe('partial');
    enabled = true;
    expect((await archive()).state).toBe('changed');
    expect(await h.read('a.md')).toBe('');
    expect((await h.read('tasks/archive.md')).split('- [x] A')).toHaveLength(2);
  });
  it('refuses a stale target without refreshing a reviewed title edit', async () => {
    const h = await harness({ 'a.md': '- [ ] A\n' });
    const process = h.app.vault.process.bind(h.app.vault);
    vi.spyOn(h.app.vault, 'process').mockImplementationOnce(async (file, callback) => {
      await h.external('a.md', '- [ ] A #manual\n');
      return process(file, callback);
    });
    expect((await h.target('A', { field: 'title', before: 'A', after: 'Edited' })).state).toBe(
      'stale',
    );
    expect(await h.read('a.md')).toBe('- [ ] A #manual\n');
  });
  it.each(['archive.md', 'new-folder/archive.md'])(
    'checks the live lease before creating %s',
    async (path) => {
      const h = await harness({ 'a.md': '- [x] A\n' });
      const plan = await new NoteTemplateService(h.app).planTaskNote(path, '', 'Archive');
      if (plan.type !== 'ready') throw new Error('Missing archive plan');
      const result = await plan.provision(
        async () => true,
        () => false,
        () => true,
        async () => true,
      );
      expect(result.effects).toBe('unchanged');
      expect(h.app.vault.getFileByPath(path)).toBeNull();
      expect(h.app.vault.getAbstractFileByPath('new-folder')).toBeNull();
    },
  );
  it('stops before provisioning when saving the pending marker fails', async () => {
    const h = await harness({ 'a.md': '- [x] A\n' });
    h.journal.before.mockRejectedValueOnce(new Error('disk full'));
    expect((await h.target('A', { field: 'archive', before: false, after: true })).state).toBe(
      'failed',
    );
    expect(h.app.vault.getFileByPath('tasks/archive.md')).toBeNull();
    expect(await h.read('a.md')).toBe('- [x] A\n');
  });
  it.each(['copy', 'remove'])('checks the rule in the archive %s transform', async (stage) => {
    const source = '- [x] A\n';
    const h = await harness({ 'a.md': source, 'tasks/archive.md': '# Archive\n' });
    let enabled = true;
    const process = h.app.vault.process.bind(h.app.vault);
    vi.spyOn(h.app.vault, 'process').mockImplementation(async (file, callback) => {
      if (file.path === (stage === 'copy' ? 'tasks/archive.md' : 'a.md')) enabled = false;
      return process(file, callback);
    });
    expect(
      await h.target('A', { field: 'archive', before: false, after: true }, () => enabled),
    ).toMatchObject({ state: stage === 'copy' ? 'stale' : 'partial' });
    expect(await h.read('a.md')).toBe(source);
    if (stage === 'remove') {
      expect(await h.read('tasks/archive.md')).toContain('- [x] A');
      expect(h.journal.settled).not.toHaveBeenCalled();
    } else {
      expect(await h.read('tasks/archive.md')).toBe('# Archive\n');
      expect(h.journal.settled).toHaveBeenCalledOnce();
    }
  });
});
it('renews a physically matching archive proof invalidated by a host metadata echo before source removal', async () => {
  const h = await harness({ 'a.md': '- [x] A\n', 'tasks/archive.md': '# Archive\n' });
  const retain = h.index.retainsCommittedSource.bind(h.index);
  let renewed = false;
  vi.spyOn(h.index, 'retainsCommittedSource').mockImplementation((path, file, bytes) =>
    path === 'tasks/archive.md' && !renewed ? false : retain(path, file, bytes),
  );
  const reconcile = h.index.reconcileCommittedSource.bind(h.index);
  vi.spyOn(h.index, 'reconcileCommittedSource').mockImplementation(
    async (path, file, content, install) => {
      const accepted = await reconcile(path, file, content, install);
      if (install === undefined && path === 'tasks/archive.md' && content.includes('[x] A'))
        renewed = accepted;
      return accepted;
    },
  );
  expect((await h.target('A', { field: 'archive', before: false, after: true })).state).toBe(
    'changed',
  );
  expect(renewed).toBe(true);
  expect(await h.read('a.md')).not.toContain('[x] A');
  expect((await h.read('tasks/archive.md')).split('[x] A')).toHaveLength(2);
});

it('renews the same archive copy if its first valid proof expires inside the source transform', async () => {
  const h = await harness({ 'a.md': '- [x] A\n', 'tasks/archive.md': '# Archive\n' });
  const dst = 'tasks/archive.md',
    pending = deferred<string>();
  const retains = h.index.retainsCommittedSource.bind(h.index);
  let checked = false,
    injected = false;
  vi.spyOn(h.index, 'retainsCommittedSource').mockImplementation((path, file, bytes) => {
    if (path === dst && bytes.includes('[x] A')) {
      if (checked && !injected) {
        injected = true;
        vi.spyOn(h.app.vault, 'read').mockImplementationOnce(() => pending.promise);
        h.app.metadataCache.trigger('changed', file, '# Archive\n', {});
      }
      checked ||= retains(path, file, bytes);
    }
    return retains(path, file, bytes);
  });
  try {
    const result = await h.target('A', { field: 'archive', before: false, after: true });
    expect(injected).toBe(true);
    expect(result.state).toBe('changed');
    expect(await h.read('a.md')).not.toContain('[x] A');
    expect((await h.read(dst)).split('[x] A')).toHaveLength(2);
  } finally {
    pending.resolve(await h.read(dst));
  }
});
