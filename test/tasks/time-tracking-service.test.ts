import type { App } from 'obsidian';
import { TFile } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/settings/defaults';
import type { TaskDiagnosticSink } from '../../src/tasks/application/TaskDependencyService';
import {
  MINIMUM_TRACKED_MS,
  TimeTrackingService,
  type TimeTrackingDependencies,
} from '../../src/tasks/application/TimeTrackingService';
import { clockFrom, systemClock, type Clock } from '../../src/tasks/domain/clock';
import type { TrackedEntry } from '../../src/tasks/domain/timeTracking';
import type { SubtaskSnapshot, TaskNodeRef, TaskSnapshot } from '../../src/tasks/domain/types';
import {
  configuredTaskApplication,
  createAppWithFiles,
  expectDefined,
  queryApiForTasks,
  subtask,
  task,
  taskQueryApi,
  useRealMoment,
} from '../helpers';

import { publicApiHarness } from '../support/publicApiHarness';

useRealMoment();

const OFFSET_MINUTES = 180;
const SECOND = 1000;
const SHORT_SESSION_MS = MINIMUM_TRACKED_MS / 2;
const LONG_SESSION_MS = MINIMUM_TRACKED_MS + SECOND;
/** 2026-09-18T14:05:32+03:00, the instant every fixture below is written against. */
const NOW_MS = Date.UTC(2026, 8, 18, 11, 5, 32);

function atomAt(offsetMs: number): string {
  return clockFrom(NOW_MS + offsetMs, OFFSET_MINUTES).read().atom;
}

const NOW_ATOM = atomAt(0);
const HOUR_AGO_ATOM = '2026-09-18T13:00:00+03:00';
const EARLIER_ATOM = '2026-09-18T12:30:00+03:00';
/** A hand-written entry whose start lies ahead of the clock, so no close can ever write it. */
const FUTURE_ATOM = '2026-09-19T09:00:00+03:00';

interface TestClock extends Clock {
  advance(milliseconds: number): void;
}

/** A clock the test drives, so no assertion depends on the machine's wall time or zone. */
function testClock(): TestClock {
  let nowMs = NOW_MS;
  const clock = systemClock(
    () => nowMs,
    () => OFFSET_MINUTES,
  );
  return {
    read: () => clock.read(),
    advance: (milliseconds) => {
      nowMs += milliseconds;
    },
  };
}

type Stack = ReturnType<typeof configuredTaskApplication> & {
  readonly app: App;
  readonly clock: TestClock;
};

interface StackOptions {
  readonly authority?: boolean;
  readonly diagnostics?: TaskDiagnosticSink;
}

async function stackFor(files: Record<string, string>, options: StackOptions = {}): Promise<Stack> {
  const app = await createAppWithFiles(files);
  const clock = testClock();
  const authority = options.authority ?? true;
  const stack = configuredTaskApplication(app, DEFAULT_SETTINGS, {
    authority,
    clock,
    ...(options.diagnostics === undefined ? {} : { diagnostics: options.diagnostics }),
  });
  await stack.index.initialize();
  if (authority) {
    for (const [path, content] of Object.entries(files)) {
      stack.index.installCommittedContent(path, content);
    }
  }
  return { ...stack, app, clock };
}

async function read(app: App, path: string): Promise<string> {
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) throw new Error(`missing ${path}`);
  return await app.vault.read(file);
}

function rootsIn(stack: Stack, path: string): readonly TaskSnapshot[] {
  return stack.index.list().filter((task) => task.source.filePath === path);
}

function rootIn(stack: Stack, path: string): TaskSnapshot {
  return expectDefined(rootsIn(stack, path)[0], `missing root in ${path}`);
}

function taskNode(root: TaskSnapshot): TaskNodeRef {
  return { type: 'task', ref: root.ref };
}

function subtaskNode(child: SubtaskSnapshot): TaskNodeRef {
  return { type: 'subtask', ref: child.ref };
}

function childOf(root: TaskSnapshot): SubtaskSnapshot {
  return expectDefined(root.subtasks[0]);
}

function active(stack: Stack): readonly TrackedEntry[] {
  return stack.tasks.queries.activeEntries();
}

function activeTitles(stack: Stack): readonly string[] {
  return active(stack)
    .map((entry) => entry.title)
    .sort((a, b) => a.localeCompare(b));
}

/** Rejects the vault write for one path so an orchestration step fails without touching others. */
function failWritesTo(app: App, path: string): void {
  const original = app.vault.process.bind(app.vault);
  vi.spyOn(app.vault, 'process').mockImplementation(async (file, fn, options) => {
    if (file.path === path) throw new Error('disk full');
    return await original(file, fn, options);
  });
}

/** Records the path of every committed vault write, in order, so interleaving is observable. */
function recordWrites(app: App): readonly string[] {
  const written: string[] = [];
  const original = app.vault.process.bind(app.vault);
  vi.spyOn(app.vault, 'process').mockImplementation(async (file, fn, options) => {
    written.push(file.path);
    return await original(file, fn, options);
  });
  return written;
}

/** Rejects every vault write after the first, so a follow-up write fails on its own. */
function failWritesAfterFirst(app: App): void {
  const original = app.vault.process.bind(app.vault);
  let writes = 0;
  vi.spyOn(app.vault, 'process').mockImplementation(async (file, fn, options) => {
    writes += 1;
    if (writes > 1) throw new Error('disk full');
    return await original(file, fn, options);
  });
}

describe('time tracking orchestration', () => {
  it('writes the canonical open entry under an idle task', async () => {
    expect(NOW_ATOM).toBe('2026-09-18T14:05:32+03:00');
    const stack = await stackFor({ 'a.md': '- [ ] Alpha\n' });
    try {
      const result = await stack.tasks.execute({
        type: 'start-tracking',
        parent: taskNode(rootIn(stack, 'a.md')),
      });

      expect(result).toMatchObject({ type: 'ok', changed: true });
      expect(await read(stack.app, 'a.md')).toBe(`- [ ] Alpha\n\t- ${NOW_ATOM} →\n`);
      expect(activeTitles(stack)).toEqual(['Alpha']);
    } finally {
      stack.index.destroy();
    }
  });

  it('starts on another file without closing an existing timer', async () => {
    const source = `- [ ] Alpha\n  - ${HOUR_AGO_ATOM} →\n`;
    const stack = await stackFor({ 'a.md': source, 'b.md': '- [ ] Bravo\n' });
    try {
      const result = await stack.tasks.execute({
        type: 'start-tracking',
        parent: taskNode(rootIn(stack, 'b.md')),
      });

      expect(result).toMatchObject({ type: 'ok', changed: true });
      expect(await read(stack.app, 'a.md')).toBe(source);
      expect(await read(stack.app, 'b.md')).toBe(`- [ ] Bravo\n\t- ${NOW_ATOM} →\n`);
      expect(activeTitles(stack)).toEqual(['Alpha', 'Bravo']);
    } finally {
      stack.index.destroy();
    }
  });

  it('starts the parent independently of a running child', async () => {
    const source = `- [ ] Bravo\n  - [ ] Alpha\n    - ${HOUR_AGO_ATOM} →\n`;
    const stack = await stackFor({ 'a.md': source });
    try {
      const result = await stack.tasks.execute({
        type: 'start-tracking',
        parent: taskNode(rootIn(stack, 'a.md')),
      });

      expect(result).toMatchObject({ type: 'ok', changed: true });
      expect(await read(stack.app, 'a.md')).toBe(`${source}  - ${NOW_ATOM} →\n`);
      expect(activeTitles(stack)).toEqual(['Alpha', 'Bravo']);
    } finally {
      stack.index.destroy();
    }
  });

  it('leaves a node that is already tracking untouched', async () => {
    const source = `- [ ] Alpha\n  - ${HOUR_AGO_ATOM} →\n`;
    const stack = await stackFor({ 'a.md': source });
    try {
      const result = await stack.tasks.execute({
        type: 'start-tracking',
        parent: taskNode(rootIn(stack, 'a.md')),
      });

      expect(result).toMatchObject({ type: 'ok', changed: false });
      expect(await read(stack.app, 'a.md')).toBe(source);
      expect(activeTitles(stack)).toEqual(['Alpha']);
    } finally {
      stack.index.destroy();
    }
  });

  it('repeated starts leave every active task and its open lines alone', async () => {
    const target = `- [ ] Target\n  - ${HOUR_AGO_ATOM} →\n`;
    const other = `- [ ] Other\n  - ${atomAt(-SHORT_SESSION_MS)} →\n`;
    const stack = await stackFor({ 'a.md': target, 'b.md': other });
    try {
      const result = await stack.tasks.execute({
        type: 'start-tracking',
        parent: taskNode(rootIn(stack, 'a.md')),
      });
      expect(result).toMatchObject({ type: 'ok', changed: false });
      expect(await read(stack.app, 'a.md')).toBe(target);
      expect(await read(stack.app, 'b.md')).toBe(other);
    } finally {
      stack.index.destroy();
    }
  });

  it('pauses only the selected node, including multiple open lines, and keeps its relatives running', async () => {
    const ownLines = `    - ${EARLIER_ATOM} →\n    - ${HOUR_AGO_ATOM} →\n`;
    const source = `- [ ] Parent\n  - ${HOUR_AGO_ATOM} →\n  - [ ] Selected\n${ownLines}    - [ ] Grandchild\n      - ${EARLIER_ATOM} →\n  - [ ] Sibling\n    - ${EARLIER_ATOM} →\n`;
    const stack = await stackFor({ 'a.md': source });
    try {
      const pause = async () =>
        await stack.tasks.execute({
          type: 'stop-tracking',
          parent: subtaskNode(childOf(rootIn(stack, 'a.md'))),
        });
      expect(await pause()).toMatchObject({ type: 'ok', changed: true });
      expect(await read(stack.app, 'a.md')).toBe(
        source.replace(ownLines, ownLines.replaceAll('→', `→ ${NOW_ATOM}`)),
      );
      expect(activeTitles(stack)).toEqual(['Grandchild', 'Parent', 'Sibling']);
      expect(await pause()).toMatchObject({ type: 'ok', changed: false });
    } finally {
      stack.index.destroy();
    }
  });

  it('conditional rule writes can start and stop while a different task keeps running', async () => {
    const other = `- [ ] Other\n  - ${HOUR_AGO_ATOM} →\n`;
    const stack = await publicApiHarness({ 'a.md': '- [ ] Target\n', 'b.md': other });
    stack.clock(NOW_MS);
    try {
      const set = async (running: boolean) =>
        await stack.service.setOwnedTracking(
          taskNode(
            expectDefined(stack.index.list().find((root) => root.source.filePath === 'a.md')),
          ),
          running,
          () => true,
        );
      expect(await set(true)).toMatchObject({ type: 'ok', changed: true });
      expect(await set(true)).toMatchObject({ type: 'ok', changed: false });
      expect(
        stack.service.queries
          .activeEntries()
          .map((entry) => entry.title)
          .sort((a, b) => a.localeCompare(b)),
      ).toEqual(['Other', 'Target']);
      stack.clock(NOW_MS + LONG_SESSION_MS);
      expect(await set(false)).toMatchObject({ type: 'ok', changed: true });
      expect(await stack.read('a.md')).toBe(
        '- [ ] Target\n\t- 2026-09-18T11:05:32+00:00 → 2026-09-18T11:06:33+00:00\n',
      );
      expect(await stack.read('b.md')).toBe(other);
    } finally {
      stack.dispose();
    }
  });

  it('refuses to start a rule timer on a finished owner and treats a repeated stop as unchanged', async () => {
    const source = '- [x] Finished\n';
    const stack = await publicApiHarness({ 'a.md': source });
    try {
      const owner = taskNode(expectDefined(stack.index.list()[0]));
      expect(await stack.service.setOwnedTracking(owner, true, () => true)).toEqual({
        type: 'invalid',
        issues: [{ code: 'invalid-target', field: 'time-entry' }],
      });
      expect(await stack.service.setOwnedTracking(owner, false, () => true)).toMatchObject({
        type: 'ok',
        changed: false,
      });
      expect(await stack.read('a.md')).toBe(source);
    } finally {
      stack.dispose();
    }
  });

  it('keeps every open entry when a rule cannot prepare all the closes on its owner', async () => {
    const future = [
      '- [ ] Target',
      `  - ${HOUR_AGO_ATOM} →`,
      `  - ${FUTURE_ATOM} →`,
      `  - ${EARLIER_ATOM} →`,
      '',
    ].join('\n');
    const stack = await publicApiHarness({ 'a.md': future });
    stack.clock(NOW_MS);
    try {
      const owner = taskNode(expectDefined(stack.index.list()[0]));
      expect(await stack.service.setOwnedTracking(owner, false, () => true)).toMatchObject({
        type: 'conflict',
      });
      expect(await stack.read('a.md')).toBe(future);
      expect(stack.index.activeEntries()).toHaveLength(3);
    } finally {
      stack.dispose();
    }
  });

  it.each([false, true])(
    'starts from the root a previous command returned with authority %s',
    async (authority) => {
      const stack = await stackFor({ 'a.md': '- [ ] Alpha\n' }, { authority });
      try {
        const commented = await stack.tasks.execute({
          type: 'add-comment',
          parent: taskNode(rootIn(stack, 'a.md')),
          text: 'note',
        });
        if (commented.type !== 'ok' || commented.outcome.type !== 'task') {
          throw new Error(`expected a committed comment, saw ${commented.type}`);
        }

        const result = await stack.tasks.execute({
          type: 'start-tracking',
          parent: taskNode(commented.outcome.task),
        });

        expect(result).toMatchObject({ type: 'ok', changed: true });
        expect(await read(stack.app, 'a.md')).toBe(
          `- [ ] Alpha\n\t- ${NOW_ATOM}: note\n\t- ${NOW_ATOM} →\n`,
        );
        expect(activeTitles(stack)).toEqual(['Alpha']);
      } finally {
        stack.index.destroy();
      }
    },
  );

  it('starts from a stale root the index rebases and writes under that task', async () => {
    const committed = '# Heading\n- [ ] Alpha\n- [ ] Bravo\n';
    const stack = await stackFor({ 'a.md': committed });
    try {
      // An earlier generation of the same file, so the ref a caller kept points at a root the
      // index has since relocated byte for byte under the authority.
      stack.index.installCommittedContent('a.md', '- [ ] Alpha\n- [ ] Bravo\n');
      const stale = rootIn(stack, 'a.md');
      stack.index.installCommittedContent('a.md', committed);
      expect(stack.tasks.queries.resolve(stale.ref)).toMatchObject({
        type: 'rebased',
        evidence: 'byte-identical-relocation',
      });

      const result = await stack.tasks.execute({
        type: 'start-tracking',
        parent: taskNode(stale),
      });

      expect(result).toMatchObject({ type: 'ok', changed: true });
      expect(await read(stack.app, 'a.md')).toBe(
        `# Heading\n- [ ] Alpha\n\t- ${NOW_ATOM} →\n- [ ] Bravo\n`,
      );
      expect(activeTitles(stack)).toEqual(['Alpha']);
    } finally {
      stack.index.destroy();
    }
  });

  it('skips a foreign entry it cannot close and still stops the rest', async () => {
    const diagnostics = vi.fn();
    const foreign = `- [ ] Foreign\n  - ${FUTURE_ATOM} →\n`;
    const stack = await stackFor(
      { 'a.md': foreign, 'b.md': `- [ ] Other\n  - ${HOUR_AGO_ATOM} →\n` },
      { diagnostics },
    );
    try {
      const result = await stack.tasks.execute({ type: 'stop-tracking' });

      expect(result).toEqual({ type: 'ok', changed: true, outcome: { type: 'stopped' } });
      expect(await read(stack.app, 'a.md')).toBe(foreign);
      expect(await read(stack.app, 'b.md')).toBe(
        `- [ ] Other\n  - ${HOUR_AGO_ATOM} → ${NOW_ATOM}\n`,
      );
      expect(activeTitles(stack)).toEqual(['Foreign']);
      expect(diagnostics.mock.calls).toEqual([
        [{ operation: 'close-time-entry', phase: 'close-others', cause: 'conflict' }],
      ]);
    } finally {
      stack.index.destroy();
    }
  });

  it('serializes tracking behind a dependency command on the shared queue', async () => {
    const stack = await stackFor({
      'a.md': '- [ ] Alpha\n',
      'b.md': `- [ ] Bravo\n  - ${HOUR_AGO_ATOM} →\n- [ ] Charlie\n`,
    });
    const writes = recordWrites(stack.app);
    try {
      const blocker = taskNode(rootIn(stack, 'b.md'));
      const dependent = taskNode(expectDefined(rootsIn(stack, 'b.md')[1]));
      const results = await Promise.all([
        stack.tasks.execute({ type: 'add-dependency', blocker, dependent }),
        stack.tasks.execute({ type: 'start-tracking', parent: taskNode(rootIn(stack, 'a.md')) }),
      ]);

      expect(results.map((result) => result.type)).toEqual(['ok', 'ok']);
      expect(writes).toEqual(['b.md', 'a.md']);
      expect(await read(stack.app, 'b.md')).toBe(
        `- [ ] Bravo 🆔 00000000\n  - ${HOUR_AGO_ATOM} →\n- [ ] Charlie ⛔ 00000000\n`,
      );
      expect(await read(stack.app, 'a.md')).toBe(`- [ ] Alpha\n\t- ${NOW_ATOM} →\n`);
      expect(activeTitles(stack)).toEqual(['Alpha', 'Bravo']);
    } finally {
      vi.restoreAllMocks();
      stack.index.destroy();
    }
  });

  it('refuses to track a completed task', async () => {
    const source = '- [x] Alpha ✅ 2026-09-17\n';
    const stack = await stackFor({ 'a.md': source });
    try {
      const result = await stack.tasks.execute({
        type: 'start-tracking',
        parent: taskNode(rootIn(stack, 'a.md')),
      });

      expect(result).toEqual({
        type: 'invalid',
        issues: [{ code: 'invalid-target', field: 'time-entry' }],
      });
      expect(await read(stack.app, 'a.md')).toBe(source);
      expect(active(stack)).toEqual([]);
    } finally {
      stack.index.destroy();
    }
  });

  it.each(['root', 'child'] as const)(
    'concurrent starts never duplicate an open line on one %s',
    async (owner) => {
      const stack = await stackFor({ 'a.md': '- [ ] Root\n  - [ ] Child\n' });
      try {
        const root = rootIn(stack, 'a.md');
        const parent = owner === 'root' ? taskNode(root) : subtaskNode(childOf(root));
        const results = await Promise.all([
          stack.tasks.execute({ type: 'start-tracking', parent }),
          stack.tasks.execute({ type: 'start-tracking', parent }),
        ]);
        expect(results).toMatchObject([
          { type: 'ok', changed: true },
          { type: 'ok', changed: false },
        ]);
        expect(active(stack)).toHaveLength(1);
        expect((await read(stack.app, 'a.md')).match(/→/gu)).toHaveLength(1);
      } finally {
        stack.index.destroy();
      }
    },
  );

  it('keeps both owners when two starts race', async () => {
    const stack = await stackFor({ 'a.md': '- [ ] Alpha\n', 'b.md': '- [ ] Bravo\n' });
    try {
      const results = await Promise.all([
        stack.tasks.execute({
          type: 'start-tracking',
          parent: taskNode(rootIn(stack, 'a.md')),
        }),
        stack.tasks.execute({
          type: 'start-tracking',
          parent: taskNode(rootIn(stack, 'b.md')),
        }),
      ]);

      expect(results.map((result) => result.type)).toEqual(['ok', 'ok']);
      expect(activeTitles(stack)).toEqual(['Alpha', 'Bravo']);
      expect(await read(stack.app, 'a.md')).toBe(`- [ ] Alpha\n\t- ${NOW_ATOM} →\n`);
      expect(await read(stack.app, 'b.md')).toBe(`- [ ] Bravo\n\t- ${NOW_ATOM} →\n`);
    } finally {
      stack.index.destroy();
    }
  });

  it('discards a session under a minute and keeps a longer one', async () => {
    const stack = await stackFor({ 'a.md': '- [ ] Alpha\n' });
    try {
      await stack.tasks.execute({
        type: 'start-tracking',
        parent: taskNode(rootIn(stack, 'a.md')),
      });
      stack.clock.advance(SHORT_SESSION_MS);
      const discarded = await stack.tasks.execute({ type: 'stop-tracking' });

      expect(discarded).toEqual({
        type: 'ok',
        changed: true,
        outcome: { type: 'stopped', discardedShortEntry: true },
      });
      expect(await read(stack.app, 'a.md')).toBe('- [ ] Alpha\n');
      expect(active(stack)).toEqual([]);

      await stack.tasks.execute({
        type: 'start-tracking',
        parent: taskNode(rootIn(stack, 'a.md')),
      });
      stack.clock.advance(LONG_SESSION_MS);
      const kept = await stack.tasks.execute({ type: 'stop-tracking' });

      expect(kept).toEqual({ type: 'ok', changed: true, outcome: { type: 'stopped' } });
      expect(await read(stack.app, 'a.md')).toBe(
        `- [ ] Alpha\n\t- ${atomAt(SHORT_SESSION_MS)} → ${atomAt(SHORT_SESSION_MS + LONG_SESSION_MS)}\n`,
      );
      expect(active(stack)).toEqual([]);
    } finally {
      stack.index.destroy();
    }
  });

  it('closes a short session that carries a tail rather than dropping the note on it', async () => {
    const tailed = `  - ${atomAt(-SHORT_SESSION_MS)} \u2192 what I was doing`;
    const stack = await stackFor({ 'a.md': `- [ ] Alpha\n${tailed}\n` });
    try {
      const result = await stack.tasks.execute({ type: 'stop-tracking' });

      expect(result).toEqual({ type: 'ok', changed: true, outcome: { type: 'stopped' } });
      expect(await read(stack.app, 'a.md')).toBe(
        `- [ ] Alpha\n  - ${atomAt(-SHORT_SESSION_MS)} \u2192 ${NOW_ATOM} what I was doing\n`,
      );
      expect(active(stack)).toEqual([]);
    } finally {
      stack.index.destroy();
    }
  });

  it('closes every hand-written open entry on one stop', async () => {
    const stack = await stackFor({
      'a.md': `- [ ] Alpha\n  - ${EARLIER_ATOM} →\n  - ${HOUR_AGO_ATOM} →\n`,
    });
    try {
      const result = await stack.tasks.execute({ type: 'stop-tracking' });

      expect(result).toEqual({ type: 'ok', changed: true, outcome: { type: 'stopped' } });
      expect(await read(stack.app, 'a.md')).toBe(
        `- [ ] Alpha\n  - ${EARLIER_ATOM} → ${NOW_ATOM}\n  - ${HOUR_AGO_ATOM} → ${NOW_ATOM}\n`,
      );
      expect(active(stack)).toEqual([]);
    } finally {
      stack.index.destroy();
    }
  });

  it('reports nothing to stop without writing', async () => {
    const stack = await stackFor({ 'a.md': '- [ ] Alpha\n' });
    try {
      const result = await stack.tasks.execute({ type: 'stop-tracking' });

      expect(result).toEqual({ type: 'ok', changed: false, outcome: { type: 'stopped' } });
      expect(await read(stack.app, 'a.md')).toBe('- [ ] Alpha\n');
    } finally {
      stack.index.destroy();
    }
  });

  it('reports a failed start and preserves every other timer', async () => {
    const stack = await stackFor({
      'a.md': `- [ ] Alpha\n  - ${HOUR_AGO_ATOM} →\n`,
      'b.md': '- [ ] Bravo\n',
    });
    failWritesTo(stack.app, 'b.md');
    try {
      const result = await stack.tasks.execute({
        type: 'start-tracking',
        parent: taskNode(rootIn(stack, 'b.md')),
      });

      expect(result).toMatchObject({ type: 'io-error', path: 'b.md', contentState: 'unknown' });
      expect(await read(stack.app, 'a.md')).toBe(`- [ ] Alpha\n  - ${HOUR_AGO_ATOM} →\n`);
      expect(await read(stack.app, 'b.md')).toBe('- [ ] Bravo\n');
      expect(activeTitles(stack)).toEqual(['Alpha']);
    } finally {
      vi.restoreAllMocks();
      stack.index.destroy();
    }
  });

  it('closes a running entry when the task is completed', async () => {
    const stack = await stackFor({ 'a.md': `- [ ] Alpha\n  - ${HOUR_AGO_ATOM} →\n` });
    try {
      const result = await stack.tasks.execute({
        type: 'toggle-completion',
        target: taskNode(rootIn(stack, 'a.md')),
      });

      expect(result).toMatchObject({ type: 'ok', outcome: { type: 'task' } });
      expect(await read(stack.app, 'a.md')).toBe(
        `- [x] Alpha ✅ 2026-09-18\n  - ${HOUR_AGO_ATOM} → ${NOW_ATOM}\n`,
      );
      expect(active(stack)).toEqual([]);
    } finally {
      stack.index.destroy();
    }
  });

  it('says so when completing a task drops the session it was running', async () => {
    const stack = await stackFor({
      'a.md': `- [ ] Alpha\n  - ${atomAt(-SHORT_SESSION_MS)} \u2192\n`,
    });
    try {
      const result = await stack.tasks.execute({
        type: 'toggle-completion',
        target: taskNode(rootIn(stack, 'a.md')),
      });

      expect(result).toMatchObject({
        type: 'ok',
        outcome: { type: 'task', discardedShortEntry: true },
      });
      expect(await read(stack.app, 'a.md')).toBe('- [x] Alpha \u2705 2026-09-18\n');
      expect(active(stack)).toEqual([]);
    } finally {
      stack.index.destroy();
    }
  });

  it('keeps a completion silent when the session it closed was worth recording', async () => {
    const stack = await stackFor({ 'a.md': `- [ ] Alpha\n  - ${HOUR_AGO_ATOM} \u2192\n` });
    try {
      const result = await stack.tasks.execute({
        type: 'toggle-completion',
        target: taskNode(rootIn(stack, 'a.md')),
      });

      expect(result).toMatchObject({ type: 'ok', outcome: { type: 'task' } });
      expect(result).not.toMatchObject({ outcome: { discardedShortEntry: true } });
    } finally {
      stack.index.destroy();
    }
  });

  it('closes a running entry when the task is cancelled', async () => {
    const stack = await stackFor({ 'a.md': `- [ ] Alpha\n  - ${HOUR_AGO_ATOM} →\n` });
    try {
      const result = await stack.tasks.execute({
        type: 'set-status',
        target: taskNode(rootIn(stack, 'a.md')),
        symbol: '-',
      });

      expect(result).toMatchObject({ type: 'ok', outcome: { type: 'task' } });
      expect(await read(stack.app, 'a.md')).toBe(
        `- [-] Alpha ❌ 2026-09-18\n  - ${HOUR_AGO_ATOM} → ${NOW_ATOM}\n`,
      );
      expect(active(stack)).toEqual([]);
    } finally {
      stack.index.destroy();
    }
  });

  it('keeps the timer running when a status change is not a completion', async () => {
    const source = `- [x] Alpha ✅ 2026-09-17\n  - ${HOUR_AGO_ATOM} →\n`;
    const stack = await stackFor({ 'a.md': source });
    try {
      const result = await stack.tasks.execute({
        type: 'toggle-completion',
        target: taskNode(rootIn(stack, 'a.md')),
      });

      expect(result).toMatchObject({ type: 'ok', outcome: { type: 'task' } });
      expect(await read(stack.app, 'a.md')).toBe(`- [ ] Alpha\n  - ${HOUR_AGO_ATOM} →\n`);
      expect(activeTitles(stack)).toEqual(['Alpha']);
    } finally {
      stack.index.destroy();
    }
  });

  it('closes a subtask entry when its parent is completed', async () => {
    const stack = await stackFor({
      'a.md': `- [ ] Alpha\n  - [ ] Child\n    - ${HOUR_AGO_ATOM} →\n`,
    });
    try {
      const result = await stack.tasks.execute({
        type: 'toggle-completion',
        target: taskNode(rootIn(stack, 'a.md')),
      });

      expect(result).toMatchObject({ type: 'ok', outcome: { type: 'task' } });
      expect(await read(stack.app, 'a.md')).toBe(
        `- [x] Alpha ✅ 2026-09-18\n  - [ ] Child\n    - ${HOUR_AGO_ATOM} → ${NOW_ATOM}\n`,
      );
      expect(active(stack)).toEqual([]);
    } finally {
      stack.index.destroy();
    }
  });

  it('leaves the next recurrence occurrence without any entries', async () => {
    const stack = await stackFor({
      'a.md': `- [ ] Repeat 🔁 every day 📅 2026-09-18\n  - ${HOUR_AGO_ATOM} →\n`,
    });
    try {
      const result = await stack.tasks.execute({
        type: 'toggle-completion',
        target: taskNode(rootIn(stack, 'a.md')),
      });

      expect(result).toMatchObject({ type: 'ok', outcome: { type: 'recurrence' } });
      const [next, completed] = rootsIn(stack, 'a.md');
      expect(expectDefined(next).status).toBe('open');
      expect(expectDefined(next).timeEntries).toEqual([]);
      expect(expectDefined(completed).status).toBe('done');
      expect(expectDefined(completed).timeEntries).toMatchObject([{ state: 'closed' }]);
      expect(active(stack)).toEqual([]);
    } finally {
      stack.index.destroy();
    }
  });

  it('keeps a completed status when its tracking follow-up fails', async () => {
    const diagnostics = vi.fn();
    const stack = await stackFor(
      { 'a.md': `- [ ] Alpha\n  - ${HOUR_AGO_ATOM} →\n` },
      { diagnostics },
    );
    failWritesAfterFirst(stack.app);
    try {
      const result = await stack.tasks.execute({
        type: 'toggle-completion',
        target: taskNode(rootIn(stack, 'a.md')),
      });

      expect(result).toMatchObject({ type: 'ok', outcome: { type: 'task' } });
      expect(await read(stack.app, 'a.md')).toBe(
        `- [x] Alpha ✅ 2026-09-18\n  - ${HOUR_AGO_ATOM} →\n`,
      );
      expect(diagnostics.mock.calls).toEqual([
        [{ operation: 'close-time-entry', phase: 'completion-follow-up', cause: 'io-error' }],
      ]);
      expect(activeTitles(stack)).toEqual(['Alpha']);
    } finally {
      vi.restoreAllMocks();
      stack.index.destroy();
    }
  });

  it('closes the timers it can when a completed subtree holds one it cannot', async () => {
    const diagnostics = vi.fn();
    const stack = await stackFor(
      {
        'a.md': `- [ ] Alpha\n  - [ ] Foreign\n    - ${FUTURE_ATOM} →\n  - [ ] Mine\n    - ${HOUR_AGO_ATOM} →\n`,
      },
      { diagnostics },
    );
    try {
      const result = await stack.tasks.execute({
        type: 'toggle-completion',
        target: taskNode(rootIn(stack, 'a.md')),
      });

      expect(result).toMatchObject({ type: 'ok', outcome: { type: 'task' } });
      expect(await read(stack.app, 'a.md')).toBe(
        `- [x] Alpha ✅ 2026-09-18\n  - [ ] Foreign\n    - ${FUTURE_ATOM} →\n  - [ ] Mine\n    - ${HOUR_AGO_ATOM} → ${NOW_ATOM}\n`,
      );
      expect(activeTitles(stack)).toEqual(['Foreign']);
      expect(diagnostics.mock.calls).toEqual([
        [{ operation: 'close-time-entry', phase: 'completion-follow-up', cause: 'conflict' }],
      ]);
    } finally {
      stack.index.destroy();
    }
  });

  it('starts on a subtask that a sibling timer does not own', async () => {
    const stack = await stackFor({
      'a.md': `- [ ] Alpha\n  - [ ] One\n    - ${HOUR_AGO_ATOM} →\n  - [ ] Two\n`,
    });
    try {
      const result = await stack.tasks.execute({
        type: 'start-tracking',
        parent: subtaskNode(expectDefined(rootIn(stack, 'a.md').subtasks[1])),
      });

      expect(result).toMatchObject({ type: 'ok', changed: true });
      expect(await read(stack.app, 'a.md')).toBe(
        `- [ ] Alpha\n  - [ ] One\n    - ${HOUR_AGO_ATOM} →\n  - [ ] Two\n  \t- ${NOW_ATOM} →\n`,
      );
      expect(activeTitles(stack)).toEqual(['One', 'Two']);
      expect(childOf(rootIn(stack, 'a.md')).timeEntries).toMatchObject([{ state: 'running' }]);
    } finally {
      stack.index.destroy();
    }
  });
});

/** The running entry a close rewrites, and the text that entry leaves behind once it is closed. */
const KEPT_OPEN = `  - ${HOUR_AGO_ATOM} →\n`;
const KEPT_CLOSED = `  - ${HOUR_AGO_ATOM} → ${NOW_ATOM}\n`;
/** A session under a minute, so closing it removes the line and shifts everything below it up. */
const SHORT_OPEN = `  - ${atomAt(-SHORT_SESSION_MS)} →\n`;
/** The mock metadata parser reads a root list that begins on line zero as its own child. */
const LEAD = '\n';

describe.each([
  { label: 'under a minute', open: SHORT_OPEN },
  { label: 'over a minute', open: KEPT_OPEN },
])('starting a second timer in the same file with a session $label', ({ open }) => {
  it.each([false, true])(
    'starts the root below the running one with authority %s',
    async (authority) => {
      const stack = await stackFor(
        { 'a.md': `${LEAD}- [ ] Above\n${open}- [ ] Below\n` },
        { authority },
      );
      try {
        const result = await stack.tasks.execute({
          type: 'start-tracking',
          parent: taskNode(expectDefined(rootsIn(stack, 'a.md')[1], 'missing Below')),
        });

        expect(result).toMatchObject({ type: 'ok', changed: true, outcome: { type: 'task' } });
        expect(await read(stack.app, 'a.md')).toBe(
          `${LEAD}- [ ] Above\n${open}- [ ] Below\n\t- ${NOW_ATOM} →\n`,
        );
        expect(activeTitles(stack)).toEqual(['Above', 'Below']);
      } finally {
        stack.index.destroy();
      }
    },
  );

  it.each([false, true])(
    'starts the root above the running one with authority %s',
    async (authority) => {
      const stack = await stackFor(
        { 'a.md': `${LEAD}- [ ] Above\n- [ ] Below\n${open}` },
        { authority },
      );
      try {
        const result = await stack.tasks.execute({
          type: 'start-tracking',
          parent: taskNode(expectDefined(rootsIn(stack, 'a.md')[0], 'missing Above')),
        });

        expect(result).toMatchObject({ type: 'ok', changed: true, outcome: { type: 'task' } });
        expect(await read(stack.app, 'a.md')).toBe(
          `${LEAD}- [ ] Above\n\t- ${NOW_ATOM} →\n- [ ] Below\n${open}`,
        );
        expect(activeTitles(stack)).toEqual(['Above', 'Below']);
      } finally {
        stack.index.destroy();
      }
    },
  );

  it.each([false, true])(
    'starts a subtask under a lower root with authority %s',
    async (authority) => {
      const stack = await stackFor(
        { 'a.md': `${LEAD}- [ ] Above\n${open}- [ ] Below\n  - [ ] Child\n` },
        { authority },
      );
      try {
        const below = expectDefined(rootsIn(stack, 'a.md')[1], 'missing Below');
        const result = await stack.tasks.execute({
          type: 'start-tracking',
          parent: subtaskNode(childOf(below)),
        });

        expect(result).toMatchObject({ type: 'ok', changed: true, outcome: { type: 'task' } });
        expect(await read(stack.app, 'a.md')).toBe(
          `${LEAD}- [ ] Above\n${open}- [ ] Below\n  - [ ] Child\n  \t- ${NOW_ATOM} →\n`,
        );
        expect(activeTitles(stack)).toEqual(['Above', 'Child']);
      } finally {
        stack.index.destroy();
      }
    },
  );
});

/** Stops have to close every root of one file, whichever order the entries arrive in. */
describe('stopping several running roots of one file', () => {
  it.each([false, true])('closes both roots with authority %s', async (authority) => {
    const stack = await stackFor(
      { 'a.md': `${LEAD}- [ ] One\n${KEPT_OPEN}- [ ] Two\n  - ${EARLIER_ATOM} →\n` },
      { authority },
    );
    try {
      const result = await stack.tasks.execute({ type: 'stop-tracking' });

      expect(result).toEqual({ type: 'ok', changed: true, outcome: { type: 'stopped' } });
      expect(await read(stack.app, 'a.md')).toBe(
        `${LEAD}- [ ] One\n${KEPT_CLOSED}- [ ] Two\n  - ${EARLIER_ATOM} → ${NOW_ATOM}\n`,
      );
      expect(active(stack)).toEqual([]);
    } finally {
      stack.index.destroy();
    }
  });

  it('closes three roots of one file', async () => {
    const stack = await stackFor({
      'a.md': `${LEAD}- [ ] One\n${KEPT_OPEN}- [ ] Two\n${KEPT_OPEN}- [ ] Three\n${KEPT_OPEN}`,
    });
    try {
      const result = await stack.tasks.execute({ type: 'stop-tracking' });

      expect(result).toEqual({ type: 'ok', changed: true, outcome: { type: 'stopped' } });
      expect(await read(stack.app, 'a.md')).toBe(
        `${LEAD}- [ ] One\n${KEPT_CLOSED}- [ ] Two\n${KEPT_CLOSED}- [ ] Three\n${KEPT_CLOSED}`,
      );
      expect(active(stack)).toEqual([]);
    } finally {
      stack.index.destroy();
    }
  });

  it('discards the short roots of one file together', async () => {
    const stack = await stackFor({
      'a.md': `${LEAD}- [ ] One\n${SHORT_OPEN}- [ ] Two\n${SHORT_OPEN}`,
    });
    try {
      const result = await stack.tasks.execute({ type: 'stop-tracking' });

      expect(result).toEqual({
        type: 'ok',
        changed: true,
        outcome: { type: 'stopped', discardedShortEntry: true },
      });
      expect(await read(stack.app, 'a.md')).toBe(`${LEAD}- [ ] One\n- [ ] Two\n`);
      expect(active(stack)).toEqual([]);
    } finally {
      stack.index.destroy();
    }
  });

  it('closes the writable roots of one file around an entry it cannot write', async () => {
    const diagnostics = vi.fn();
    const stack = await stackFor(
      {
        'a.md': `${LEAD}- [ ] One\n${KEPT_OPEN}- [ ] Foreign\n  - ${FUTURE_ATOM} →\n- [ ] Three\n${KEPT_OPEN}`,
      },
      { diagnostics },
    );
    try {
      const result = await stack.tasks.execute({ type: 'stop-tracking' });

      expect(result).toEqual({ type: 'ok', changed: true, outcome: { type: 'stopped' } });
      expect(await read(stack.app, 'a.md')).toBe(
        `${LEAD}- [ ] One\n${KEPT_CLOSED}- [ ] Foreign\n  - ${FUTURE_ATOM} →\n- [ ] Three\n${KEPT_CLOSED}`,
      );
      expect(activeTitles(stack)).toEqual(['Foreign']);
      expect(diagnostics.mock.calls).toEqual([
        [{ operation: 'close-time-entry', phase: 'close-others', cause: 'conflict' }],
      ]);
    } finally {
      stack.index.destroy();
    }
  });
});

/** A sub-task of a root that holds none, so every lookup for it comes back empty. */
function childRef(root: TaskSnapshot): TaskNodeRef {
  return {
    type: 'subtask',
    ref: {
      parent: { type: 'task', ref: root.ref },
      relativeLine: 1,
      originalBlock: '  - [ ] Child',
    },
  };
}

/** A root whose only entry is still running, built without touching the vault. */
function trackedRoot(statusSymbol: string): TaskSnapshot {
  return task({
    title: 'Alpha',
    statusSymbol,
    status: statusSymbol === 'x' ? 'done' : 'open',
    timeEntries: [
      {
        relativeLine: 1,
        originalMarkdown: `  - ${HOUR_AGO_ATOM} →`,
        state: 'running',
        startMs: NOW_MS - 3600 * SECOND,
      },
    ],
  });
}

function trackingService(
  overrides: Partial<TimeTrackingDependencies> & Pick<TimeTrackingDependencies, 'edit'>,
): TimeTrackingService {
  const queries = overrides.queries ?? taskQueryApi();
  return new TimeTrackingService({
    queries,
    resolveRoot: (ref) => queries.resolve(ref),
    statusOf: (symbol) => (symbol === 'x' ? 'done' : 'open'),
    serialize: async (operation) => await operation(),
    diagnostics: () => {},
    ...overrides,
  });
}

describe('time tracking service guards', () => {
  it.each([new Error('disk full'), 'disconnected'])(
    'propagates a failed manual pause without stopping a different owner (%s)',
    async (cause) => {
      const running = trackedRoot(' ');
      const other = task({ title: 'Other', ref: { line: 5 }, timeEntries: running.timeEntries });
      const edit = vi.fn().mockRejectedValue(cause);
      const service = trackingService({ edit, queries: queryApiForTasks(() => [running, other]) });
      const stop = service.stop(taskNode(running), testClock().read());
      if (cause instanceof Error) await expect(stop).rejects.toBe(cause);
      else await expect(stop).rejects.toThrow('Time entry edit failed');
      expect(edit).toHaveBeenCalledTimes(1);
      expect(edit.mock.calls[0]?.[0]).toMatchObject({
        type: 'close-time-entry',
        entry: { parent: taskNode(running) },
      });
    },
  );

  it.each(['missing at selection', 'replaced after selection'] as const)(
    'refuses a stale subtask pause when the child was %s',
    async (when) => {
      const stack = await stackFor({ 'a.md': '- [ ] Parent\n  - [ ] Original\n' });
      try {
        const previous = rootIn(stack, 'a.md');
        const current = expectDefined(
          stack.index.snapshotsFromContent('a.md', '- [ ] Parent\n  - [ ] Replacement\n')[0],
        );
        const target =
          when === 'missing at selection'
            ? subtaskNode(childOf(current))
            : subtaskNode(childOf(previous));
        const edit = vi.fn();
        const service = trackingService({
          edit,
          resolveRoot: () => ({
            type: 'rebased',
            previous,
            current,
            evidence: 'authority-transition',
            basis: { observed: previous },
          }),
        });
        expect(await service.stop(target, testClock().read())).toEqual({
          type: 'conflict',
          current,
        });
        expect(edit).not.toHaveBeenCalled();
      } finally {
        stack.index.destroy();
      }
    },
  );

  it('leaves the owner untouched when the rule writer cannot acquire or prepare a root edit', async () => {
    const root = trackedRoot(' ');
    const edit = vi.fn();
    const service = trackingService({ edit, queries: queryApiForTasks(() => [root]) });
    const current = () => true;
    const finish = vi.fn();
    const target = taskNode(root);
    expect(
      await service.setOwned(target, false, testClock().read(), {
        current,
        prepare: async () => undefined,
        finish,
      }),
    ).toEqual({
      type: 'invalid',
      issues: [{ code: 'invalid-target', field: 'target' }],
    });
    expect(finish).not.toHaveBeenCalled();
    const rejected = { type: 'invalid', result: { type: 'conflict', current: root } } as const;
    finish.mockResolvedValue(rejected.result);
    expect(
      await service.setOwned(target, false, testClock().read(), {
        current,
        prepare: async () => rejected,
        finish,
      }),
    ).toEqual(rejected.result);
    expect(finish).toHaveBeenCalledWith(rejected, current);
    expect(edit).not.toHaveBeenCalled();
  });

  it('starts against the root a rebased resolution returns', async () => {
    const previous = task({ title: 'Alpha' });
    const current = task({
      title: 'Alpha',
      source: { line: 4 },
      ref: { line: 4, revision: 'relocated' },
    });
    const edit = vi
      .fn()
      .mockResolvedValue({ type: 'ok', changed: true, outcome: { type: 'task', task: current } });
    const service = trackingService({
      edit,
      resolveRoot: () => ({
        type: 'rebased',
        previous,
        current,
        evidence: 'byte-identical-relocation',
        basis: { observed: previous },
      }),
    });

    const result = await service.start(
      { type: 'task', ref: previous.ref },
      clockFrom(NOW_MS, OFFSET_MINUTES).read(),
    );

    expect(result).toMatchObject({ type: 'ok', changed: true });
    expect(edit).toHaveBeenCalledWith({
      type: 'add-time-entry',
      parent: { type: 'task', ref: current.ref },
      stamp: NOW_ATOM,
    });
  });

  it('closes nothing when the committed node does not read as completed', async () => {
    const edit = vi.fn();
    const reading = clockFrom(NOW_MS, OFFSET_MINUTES).read();
    const open = trackedRoot(' ');

    await trackingService({ edit }).closeAfterCompletion(
      open,
      { type: 'task', ref: open.ref },
      reading,
    );

    expect(edit).not.toHaveBeenCalled();
  });

  it('closes the subtree when the committed node does read as completed', async () => {
    const edit = vi.fn().mockResolvedValue({ type: 'conflict', current: trackedRoot('x') });
    const reading = clockFrom(NOW_MS, OFFSET_MINUTES).read();
    const done = trackedRoot('x');

    await trackingService({ edit }).closeAfterCompletion(
      done,
      { type: 'task', ref: done.ref },
      reading,
    );

    expect(edit).toHaveBeenCalledTimes(1);
    expect(edit.mock.calls[0]?.[0]).toMatchObject({ type: 'close-time-entry' });
  });

  it('surfaces a committed close whose outcome carries no root', async () => {
    const running = trackedRoot(' ');
    const surprising = { type: 'ok', changed: true, outcome: { type: 'stopped' } } as const;
    const edit = vi.fn().mockResolvedValue(surprising);
    const service = trackingService({ edit, queries: queryApiForTasks(() => [running]) });

    const result = await service.stopAll(clockFrom(NOW_MS, OFFSET_MINUTES).read());

    expect(result).toEqual(surprising);
    expect(edit).toHaveBeenCalledTimes(1);
  });

  it('offers the candidates instead of guessing when the root is ambiguous', async () => {
    const first = task({
      title: 'Alpha',
      source: { line: 0 },
      ref: { line: 0, revision: 'first' },
    });
    const second = task({
      title: 'Alpha',
      source: { line: 9 },
      ref: { line: 9, revision: 'second' },
    });
    const edit = vi.fn();
    const service = trackingService({
      edit,
      resolveRoot: () => ({
        type: 'ambiguous',
        candidates: [
          { root: first, target: { type: 'task', ref: first.ref } },
          { root: second, target: { type: 'task', ref: second.ref } },
        ],
      }),
    });

    const result = await service.start(childRef(first), clockFrom(NOW_MS, OFFSET_MINUTES).read());

    // Each candidate carries the sub-task the caller asked for, rebased onto that candidate's root,
    // so picking one in the prompt names a node that can actually be written.
    expect(result).toEqual({
      type: 'ambiguous',
      candidates: [
        { root: first, target: childRef(first) },
        { root: second, target: childRef(second) },
      ],
    });
    expect(edit).not.toHaveBeenCalled();
  });

  it('reports a start whose root the index cannot place at all', async () => {
    const gone = task({ title: 'Alpha' });
    const parent: TaskNodeRef = { type: 'task', ref: gone.ref };
    const edit = vi.fn();
    const service = trackingService({
      edit,
      resolveRoot: () => ({ type: 'uncertain', ref: gone.ref }),
    });

    const result = await service.start(parent, clockFrom(NOW_MS, OFFSET_MINUTES).read());

    expect(result).toEqual({ type: 'not-found', target: parent });
    expect(edit).not.toHaveBeenCalled();
  });

  it('reports a conflict when the sub-task a start names is gone from its root', async () => {
    const root = task({ title: 'Alpha' });
    const edit = vi.fn();
    const service = trackingService({ edit, queries: queryApiForTasks(() => [root]) });

    const result = await service.start(childRef(root), clockFrom(NOW_MS, OFFSET_MINUTES).read());

    expect(result).toEqual({ type: 'conflict', current: root });
    expect(edit).not.toHaveBeenCalled();
  });

  it('closes nothing when the completed node is gone from the root it was read from', async () => {
    const edit = vi.fn();
    const done = trackedRoot('x');

    await trackingService({ edit }).closeAfterCompletion(
      done,
      childRef(done),
      clockFrom(NOW_MS, OFFSET_MINUTES).read(),
    );

    expect(edit).not.toHaveBeenCalled();
  });

  it('closes the completed sub-task and leaves its root and its sibling running', async () => {
    const open = trackedRoot(' ').timeEntries;
    const child = subtask({
      title: 'Child',
      statusSymbol: 'x',
      status: 'done',
      ref: { relativeLine: 1 },
      timeEntries: open,
    });
    const sibling = subtask({ title: 'Sibling', ref: { relativeLine: 2 }, timeEntries: open });
    const root = task({ title: 'Alpha', subtasks: [child, sibling], timeEntries: open });
    const settled = task({
      title: 'Alpha',
      subtasks: [subtask({ title: 'Child', ref: { relativeLine: 1 } }), sibling],
      timeEntries: open,
    });
    const edit = vi
      .fn()
      .mockResolvedValue({ type: 'ok', changed: true, outcome: { type: 'task', task: settled } });

    await trackingService({ edit }).closeAfterCompletion(
      root,
      { type: 'subtask', ref: child.ref },
      clockFrom(NOW_MS, OFFSET_MINUTES).read(),
    );

    expect(edit).toHaveBeenCalledTimes(1);
    expect(edit.mock.calls[0]?.[0]).toMatchObject({
      type: 'close-time-entry',
      entry: { parent: { type: 'subtask', ref: { relativeLine: 1 } } },
    });
  });

  it('reports a follow-up close that threw instead of letting it escape', async () => {
    const diagnostics = vi.fn();
    const edit = vi.fn().mockRejectedValue(new Error('disk full'));
    const done = trackedRoot('x');

    await trackingService({ edit, diagnostics }).closeAfterCompletion(
      done,
      { type: 'task', ref: done.ref },
      clockFrom(NOW_MS, OFFSET_MINUTES).read(),
    );

    expect(diagnostics.mock.calls).toEqual([
      [
        { operation: 'close-time-entry', phase: 'completion-follow-up', cause: 'repository-error' },
        new Error('disk full'),
      ],
    ]);
  });

  it('sets aside a running entry whose root the index can no longer address', async () => {
    const diagnostics = vi.fn();
    const stranded = trackedRoot(' ');
    const edit = vi.fn();
    const service = trackingService({
      edit,
      diagnostics,
      queries: queryApiForTasks(() => [stranded]),
      resolveRoot: () => ({ type: 'uncertain', ref: stranded.ref }),
    });

    const result = await service.stopAll(clockFrom(NOW_MS, OFFSET_MINUTES).read());

    expect(result).toEqual({ type: 'ok', changed: false, outcome: { type: 'stopped' } });
    expect(edit).not.toHaveBeenCalled();
    expect(diagnostics.mock.calls).toEqual([
      [{ operation: 'close-time-entry', phase: 'close-others', cause: 'not-found' }],
    ]);
  });

  it('closes through the root a rebased resolution returns', async () => {
    const previous = trackedRoot(' ');
    const current = task({
      title: 'Alpha',
      source: { line: 4 },
      ref: { line: 4, revision: 'relocated' },
      timeEntries: previous.timeEntries,
    });
    const edit = vi.fn().mockResolvedValue({
      type: 'ok',
      changed: true,
      outcome: { type: 'task', task: task({ title: 'Alpha', ref: { line: 4 } }) },
    });
    const service = trackingService({
      edit,
      queries: queryApiForTasks(() => [previous]),
      resolveRoot: () => ({
        type: 'rebased',
        previous,
        current,
        evidence: 'byte-identical-relocation',
        basis: { observed: previous },
      }),
    });

    const result = await service.stopAll(clockFrom(NOW_MS, OFFSET_MINUTES).read());

    expect(result).toEqual({ type: 'ok', changed: true, outcome: { type: 'stopped' } });
    expect(edit).toHaveBeenCalledTimes(1);
    expect(edit.mock.calls[0]?.[0]).toMatchObject({
      type: 'close-time-entry',
      entry: { parent: { type: 'task', ref: current.ref } },
    });
  });
});

it('reports known set-aside timers as unclosed in completion details', async () => {
  const done = trackedRoot('x');
  const diagnostics = vi.fn();
  const edit = vi.fn().mockResolvedValue({ type: 'conflict', current: done });
  const result = await trackingService({ edit, diagnostics }).closeAfterCompletion(
    done,
    taskNode(done),
    clockFrom(NOW_MS, OFFSET_MINUTES).read(),
  );
  expect(result).toEqual({
    root: done,
    closed: 0,
    unclosed: 1,
    discardedShortEntry: false,
    state: 'partial',
  });
  expect(diagnostics.mock.calls).toEqual([
    [{ operation: 'close-time-entry', phase: 'completion-follow-up', cause: 'conflict' }],
  ]);
});

it('keeps discarded progress and the last proven root when a later close throws', async () => {
  const initial = trackedRoot('x');
  const remaining = task({
    ...initial,
    timeEntries: [{ ...expectDefined(initial.timeEntries[0]), originalMarkdown: 'second timer' }],
  });
  const first = task({
    ...initial,
    timeEntries: [...initial.timeEntries, ...remaining.timeEntries],
  });
  const fallback = vi.fn();
  const edit = vi
    .fn()
    .mockResolvedValueOnce({
      type: 'ok',
      changed: true,
      outcome: { type: 'task', task: remaining, discardedShortEntry: true },
    })
    .mockRejectedValueOnce(new Error('disk full'));
  const result = await trackingService({ edit: fallback }).closeAfterCompletion(
    first,
    taskNode(first),
    clockFrom(NOW_MS, OFFSET_MINUTES).read(),
    { edit, stopOnFailure: true },
  );
  expect(result).toEqual({
    root: remaining,
    closed: 1,
    unclosed: 1,
    discardedShortEntry: true,
    state: 'unknown',
  });
  expect(fallback).not.toHaveBeenCalled();
});

it('reports an unprovable successful close as unknown rather than an unchanged timer', async () => {
  const done = trackedRoot('x');
  const edit = vi
    .fn()
    .mockResolvedValue({ type: 'ok', changed: true, outcome: { type: 'stopped' } });
  expect(
    await trackingService({ edit }).closeAfterCompletion(
      done,
      taskNode(done),
      clockFrom(NOW_MS, OFFSET_MINUTES).read(),
      { stopOnFailure: true },
    ),
  ).toEqual({ root: done, closed: 0, unclosed: 1, discardedShortEntry: false, state: 'unknown' });
});

it('preserves the ordinary suppressed discarded-entry notice when a later follow-up write fails', async () => {
  const diagnostics = vi.fn();
  const stack = await stackFor(
    {
      'a.md': `- [ ] Alpha\n  - ${atomAt(-SHORT_SESSION_MS)} →\n  - ${HOUR_AGO_ATOM} →\n`,
    },
    { diagnostics },
  );
  const process = stack.app.vault.process.bind(stack.app.vault);
  let writes = 0;
  vi.spyOn(stack.app.vault, 'process').mockImplementation(async (file, fn, options) => {
    writes += 1;
    if (writes === 3) throw new Error('disk full');
    return await process(file, fn, options);
  });
  try {
    const result = await stack.tasks.execute({
      type: 'toggle-completion',
      target: taskNode(rootIn(stack, 'a.md')),
    });
    expect(result).toMatchObject({ type: 'ok', changed: true, outcome: { type: 'task' } });
    expect(result).not.toMatchObject({ outcome: { discardedShortEntry: true } });
    const content = await read(stack.app, 'a.md');
    expect(content).toContain('- [x] Alpha');
    expect(content).not.toContain(atomAt(-SHORT_SESSION_MS));
    expect(content).toContain(`${HOUR_AGO_ATOM} →`);
    expect(diagnostics.mock.calls).toEqual([
      [{ operation: 'close-time-entry', phase: 'completion-follow-up', cause: 'io-error' }],
    ]);
  } finally {
    vi.restoreAllMocks();
    stack.index.destroy();
  }
});

it.each([false, true])(
  'reports unknown completion state when the status reader fails (guarded writer %s)',
  async (guarded) => {
    const done = trackedRoot('x');
    const error = new Error('status catalog unavailable');
    const diagnostics = vi.fn();
    const edit = vi.fn();
    const service = trackingService({
      edit,
      diagnostics,
      statusOf: () => {
        throw error;
      },
    });
    const result = await service.closeAfterCompletion(
      done,
      taskNode(done),
      clockFrom(NOW_MS, OFFSET_MINUTES).read(),
      guarded ? { stopOnFailure: true } : undefined,
    );
    expect(result).toMatchObject({
      discardedShortEntry: false,
      closed: 0,
      unclosed: 1,
      state: 'unknown',
    });
    expect(edit).not.toHaveBeenCalled();
    expect(diagnostics.mock.calls).toEqual([
      [
        { operation: 'close-time-entry', phase: 'completion-follow-up', cause: 'repository-error' },
        error,
      ],
    ]);
  },
);
