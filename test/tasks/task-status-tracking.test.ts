import { afterEach, describe, expect, it, vi } from 'vitest';
import { StatusCatalog } from '../../src/tasks/domain/StatusCatalog';
import { ObsidianTaskRepository } from '../../src/tasks/infrastructure/obsidian/ObsidianTaskRepository';
import { expectDefined } from '../helpers';
import { publicApiHarness, type PublicApiHarness } from '../support/publicApiHarness';

const harnesses: PublicApiHarness[] = [];
const source =
  '- [ ] Root\n  - 2026-08-01T10:00:00Z →\n  - [ ] Child\n    - 2026-08-01T11:00:00Z →\n  - [ ] Last\n    - 2026-08-01T11:30:00Z →\n';
async function harness(content = source, options?: Parameters<typeof publicApiHarness>[1]) {
  const h = await publicApiHarness({ 'a.md': content }, options);
  harnesses.push(h);
  return h;
}
function request(h: PublicApiHarness, nested = false) {
  const root = expectDefined(h.index.list()[0]);
  const target = nested
    ? { type: 'subtask' as const, ref: expectDefined(root.subtasks[0]).ref }
    : { type: 'task' as const, ref: root.ref };
  return { root, target, observation: h.reads.capture(), intent: { type: 'complete' as const } };
}
afterEach(() => {
  vi.restoreAllMocks();
  harnesses.splice(0).forEach((h) => {
    h.dispose();
  });
});

it.each(['ordinary', 'strict', 'external'] as const)(
  'rebuilds running entries on a custom completed subtask via %s checkbox edits',
  async (path) => {
    const statusCatalog = new StatusCatalog([
      { id: 'todo', symbol: ' ', type: 'todo', defaultForType: true },
      { id: 'shipped', symbol: '!', type: 'done', defaultForType: true },
    ]);
    const h = await harness(source, { index: { statusCatalog } });
    const target = request(h, true);
    if (path === 'external') {
      await h.external('a.md', source.replace('[ ] Child', '[!] Child'));
    } else if (path === 'ordinary') {
      expect(
        await h.service.execute({ type: 'set-status', target: target.target, symbol: '!' }),
      ).toMatchObject({ type: 'ok', changed: true });
    } else {
      expect(await h.service.mutateStatus(target)).toMatchObject({
        type: 'result',
        result: { type: 'ok', changed: true },
        occurrences: { original: { state: 'retained' } },
      });
    }
    const checkbox = path === 'external' ? '[!] Child' : '[!] Child ✅ 2026-08-01';
    expect(await h.read('a.md')).toBe(source.replace('[ ] Child', checkbox));
    expect(
      h.index
        .activeEntries()
        .map((entry) => entry.title)
        .sort((a, b) => a.localeCompare(b)),
    ).toEqual(['Child', 'Last', 'Root']);
    const reopen = await harness(await h.read('a.md'), { index: { statusCatalog } });
    const selected = expectDefined(reopen.index.list()[0]?.subtasks[0]);
    expect(selected).toMatchObject({ status: 'done', timeEntries: [{ state: 'running' }] });
    await reopen.service.execute({
      type: 'stop-tracking',
      parent: { type: 'subtask', ref: selected.ref },
    });
    expect(await reopen.read('a.md')).toBe(
      source
        .replace('[ ] Child', checkbox)
        .replace('11:00:00Z →', '11:00:00Z → 2026-08-01T12:00:00+00:00'),
    );
  },
);

describe('status write outcomes with active timers', () => {
  it.each(['publication', 'dispatch-throw'] as const)(
    'preserves the committed checkbox and timer when %s fails after persistence',
    async (failure) => {
      const h = await harness();
      const input = request(h, true);
      const writes = vi.spyOn(h.app.vault, 'process');
      if (failure === 'publication') {
        vi.spyOn(h.index, 'installCommittedContent').mockImplementation(() => {
          h.index.destroy();
          throw new Error('publication failed');
        });
      } else {
        const edit = vi.spyOn(ObsidianTaskRepository.prototype, 'edit');
        edit.mockImplementationOnce(async function (this: ObsidianTaskRepository, command) {
          edit.mockRestore();
          await this.edit(command);
          throw new Error('after confirmed dispatch');
        });
      }
      const outcome = await h.service.mutateStatus(input);
      expect(await h.read('a.md')).toContain('- [x] Child');
      expect(await h.read('a.md')).toContain('2026-08-01T11:00:00Z →\n');
      expect(writes).toHaveBeenCalledTimes(1);
      expect(outcome).toMatchObject({
        type: 'result',
        result: { type: 'io-error', contentState: 'unknown' },
        occurrences: { original: { state: 'retained' } },
      });
    },
  );

  it.each(['', ' 🔁 every day 📅 2026-08-01'])(
    'removes only the deleted occurrence and its timer%s',
    async (recurrence) => {
      const other = '- [ ] Other\n  - 2026-08-01T10:00:00Z →\n';
      const h = await harness(
        `- [ ] Task${recurrence} 🏁 delete\n  - 2026-08-01T11:00:00Z →\n${other}`,
      );
      const result = await h.service.mutateStatus(request(h));
      expect(result).toMatchObject({
        type: 'result',
        result: { type: 'ok', changed: true },
        occurrences: { original: { state: 'removed' } },
      });
      expect(h.index.activeEntries().map((entry) => entry.title)).toEqual(['Other']);
      const content = await h.read('a.md');
      expect(content).toContain(other);
      expect(content).not.toContain('11:00:00Z');
      if (recurrence.length > 0) expect(content).toContain('📅 2026-08-02');
    },
  );

  it('preserves an unproven occurrence when the status writer fails without confirming the commit', async () => {
    const h = await harness();
    vi.spyOn(h.app.vault, 'process').mockRejectedValue(new Error('unknown writer'));
    const outcome = await h.service.mutateStatus(request(h));
    expect(outcome).toMatchObject({
      type: 'result',
      occurrences: { original: { state: 'unproven' } },
    });
    expect(await h.read('a.md')).toBe(source);
  });
});
