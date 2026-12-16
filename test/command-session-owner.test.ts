import { afterEach, expect, it } from 'vitest';
import type { TasksApiV1 } from '../api';
import { commandRef, displayCommand } from '../src/ai/commandMessages';
import { CommandSession } from '../src/ai/CommandSession';
import { CommandSessionOwner } from '../src/ai/CommandSessionOwner';
import { CommandSessionStore } from '../src/ai/CommandSessionStore';
import type { CommandAgentPort, CommandSessionSnapshot } from '../src/ai/commandTypes';
import { deferred, expectDefined } from './helpers';
import { commandSessionStorage } from './support/commandSessionStorage';
import { configureCommandLocale } from './support/configureCommandLocale';
import { publicApiHarness, type PublicApiHarness } from './support/publicApiHarness';

const harnesses: PublicApiHarness[] = [];
const owners: CommandSessionOwner[] = [];
afterEach(() => {
  configureCommandLocale('en');
  owners.splice(0).forEach((owner) => {
    owner.dispose();
  });
  harnesses.splice(0).forEach((harness) => {
    harness.dispose();
  });
});
async function setup(
  initial?: unknown,
  defaultVoiceMode: () => 'manual' | 'continuous' = () => 'manual',
) {
  const h = await publicApiHarness({ 'a.md': '- [ ] Existing\n' });
  harnesses.push(h);
  let failed = false,
    saves = 0,
    ids = 0,
    clients = 0;
  let now = Date.UTC(2026, 7, 1, 12);
  let live: CommandSession;
  let api: TasksApiV1;
  type CreateResult = Awaited<ReturnType<NonNullable<TasksApiV1['tasks']['create']>>>;
  let aroundCreate = async (write: () => Promise<CreateResult>) => write();
  let run: CommandAgentPort['run'] = async () => {};
  const timers = new Set<() => void>();
  const notifications: CommandSessionSnapshot[] = [];
  let afterSave: (() => void) | undefined;
  const memory = commandSessionStorage(initial);
  const storage = memory.storage,
    write = storage.write;
  storage.write = async (...args) => {
    if (args[0].kind === 'session') saves++;
    if (failed) throw new Error('quota');
    await write(...args);
    const callback = afterSave;
    afterSave = undefined;
    callback?.();
  };
  const store = await CommandSessionStore.open({ storage, fileId: memory.fileId, now: () => now });
  const createOwner = (sessionStore = store) => {
    const owner = new CommandSessionOwner({
      store: sessionStore,
      notify: (state) => {
        notifications.push(state);
      },
      schedule: (callback) => {
        timers.add(callback);
        return () => {
          timers.delete(callback);
        };
      },
      createSession: (journal, transitions) => {
        clients++;
        const facade = h.client(`owner-${clients}`);
        api = {
          ...facade,
          tasks: {
            ...facade.tasks,
            create: (input, options) =>
              aroundCreate(() => expectDefined(facade.tasks.create)(input, options)),
          },
        };
        live = new CommandSession({
          api,
          defaultVoiceMode,
          journal,
          transitions,
          now: () => now,
          id: () => `session-${++ids}`,
          agent: { run: (input) => run(input) },
        });
        return live;
      },
    });
    owners.push(owner);
    return { owner, store: sessionStore };
  };
  const { owner } = createOwner();
  return {
    ...h,
    owner,
    notifications,
    store,
    createOwner,
    reopenOwner: async () =>
      createOwner(
        await CommandSessionStore.open({ storage, fileId: memory.fileId, now: () => now }),
      ),
    session: () => live,
    api: () => api,
    aroundCreate: (work: typeof aroundCreate) => {
      aroundCreate = work;
    },
    afterSave: (callback: () => void) => {
      afterSave = callback;
    },
    raw: memory.raw,
    storage,
    saves: () => saves,
    clients: () => clients,
    fail: (value: boolean) => {
      failed = value;
    },
    clock: (value: number) => {
      now = value;
      h.clock(value);
    },
    run: (value: CommandAgentPort['run']) => {
      run = value;
    },
    tick: async () => {
      for (const timer of [...timers]) {
        timers.delete(timer);
        timer();
      }
      await Promise.resolve();
    },
  };
}
it('continues a hidden turn and notifies once after its final preview is retained', async () => {
  const h = await setup();
  h.owner.open();
  const started = deferred<void>(),
    release = deferred<void>();
  let cancelled = false;
  h.run(async ({ signal }) => {
    started.resolve();
    await release.promise;
    cancelled = signal.aborted;
    if (!signal.aborted) await stageCreate(h);
  });
  const pending = h.owner.submit('Prepare a task');
  await started.promise;
  await h.owner.hide();
  release.resolve();
  await pending;
  expect(cancelled).toBe(false);
  expect(h.owner.snapshot().proposal.changes).toHaveLength(1);
  expect(h.notifications).toHaveLength(1);
  expect(h.notifications[0]?.status.kind).toBe('ready');
  expect(h.owner.open().proposal.changes).toHaveLength(1);
  expect(h.notifications).toHaveLength(1);
  expect(await h.read('a.md')).toBe('- [ ] Existing\n');
});
it.each(['reopen', 'stop', 'dispose'] as const)(
  'does not notify a hidden turn after %s',
  async (action) => {
    const h = await setup();
    h.owner.open();
    const started = deferred<void>(),
      release = deferred<void>();
    h.run(async () => {
      started.resolve();
      await release.promise;
    });
    const pending = h.owner.submit('Working');
    await started.promise;
    await h.owner.hide();
    if (action === 'reopen') h.owner.open();
    if (action === 'stop') await h.owner.stop();
    if (action === 'dispose') h.owner.dispose();
    release.resolve();
    await pending;
    expect(h.notifications).toHaveLength(0);
  },
);
it('does not notify while another mounted Q still displays the same owner', async () => {
  const h = await setup();
  const first = Symbol(),
    second = Symbol();
  h.owner.open(first);
  h.owner.open(second);
  const started = deferred<void>(),
    release = deferred<void>();
  h.run(async () => {
    started.resolve();
    await release.promise;
  });
  const pending = h.owner.submit('Prepare');
  await started.promise;
  await h.owner.hide(first);
  release.resolve();
  await pending;
  expect(h.notifications).toHaveLength(0);
  await h.owner.hide(second);
});
it('starts a new session only after the complete confirmed proposal is saved in history', async () => {
  const h = await setup();
  const plan = await stageCreate(h);
  const before = h.owner.snapshot();
  expect(await h.owner.confirmAndStart(before.proposal.revision)).toBe(true);
  expect(h.owner.snapshot().id).not.toBe(before.id);
  expect(h.owner.snapshot().proposal.changes).toHaveLength(0);
  expect(
    h.owner.recent().find((r) => r.snapshot.id === before.id)?.snapshot.actual[0]?.markdownTitle,
  ).toBe(plan.after?.markdownTitle);
  expect((await h.read('a.md')).match(/Created once/g)).toHaveLength(1);
});
it.each(['question', 'failure', 'new-input'] as const)(
  'retains the current session after save/new encounters %s',
  async (reason) => {
    const h = await setup();
    await stageCreate(h);
    const before = h.owner.snapshot();
    if (reason === 'question') h.session().question('Which destination?');
    if (reason === 'failure') h.fail(true);
    if (reason === 'new-input')
      h.aroundCreate(async (write) => {
        const result = await write();
        h.owner.setInput('One more thing');
        return result;
      });
    expect(await h.owner.confirmAndStart(before.proposal.revision)).toBe(false);
    expect(h.owner.snapshot().id).toBe(before.id);
    if (reason === 'new-input') {
      expect(h.owner.snapshot().input).toBe('One more thing');
      expect((await h.read('a.md')).match(/Created once/g)).toHaveLength(1);
    } else expect(await h.read('a.md')).toBe('- [ ] Existing\n');
  },
);
it('binds note confirmation to its initiating live surface and never persists the review capability', async () => {
  const h = await setup();
  h.owner.open();
  const notes = expectDefined(h.api().notes);
  const prepared = await notes.prepare({
    kind: 'create',
    path: 'Review.md',
    title: 'Review',
    text: 'Inspect this.',
  });
  if (!prepared.ok) throw new Error(prepared.error.code);
  h.session().stage({ kind: 'note', plan: prepared.value });
  const snapshot = h.owner.snapshot();
  const basis = { sessionId: snapshot.id, proposalRevision: snapshot.proposal.revision };
  const ready = h.owner.registerNoteReview(
    (value) =>
      value.sessionId === basis.sessionId && value.proposalRevision === basis.proposalRevision,
  );
  const unavailable = h.owner.registerNoteReview(() => false);
  expect(await h.owner.confirm()).toBe(false);
  expect(await h.owner.confirm(basis.proposalRevision, unavailable.token)).toBe(false);
  expect(h.app.vault.getFileByPath('Review.md')).toBeNull();
  ready.dispose();
  expect(await h.owner.confirm(basis.proposalRevision, ready.token)).toBe(false);
  const current = h.owner.registerNoteReview(() => true);
  await h.owner.flush();
  expect(JSON.stringify(h.raw())).not.toContain('noteReview');
  expect(await h.owner.confirm(basis.proposalRevision, current.token)).toBe(true);
  expect(await h.read('Review.md')).toContain('Inspect this.');
});
it.each(['session', 'revision'] as const)(
  'rejects an empty submission against an older %s even when the initiating surface is now ready',
  async (stale) => {
    const h = await setup();
    h.owner.open();
    const notes = expectDefined(h.api().notes);
    const prepared = await notes.prepare({
      kind: 'create',
      path: 'Review.md',
      title: 'Review',
      text: 'First draft.',
    });
    if (!prepared.ok) throw new Error(prepared.error.code);
    h.session().stage({ kind: 'note', plan: prepared.value });
    const previous = h.owner.snapshot();
    const refined = await notes.prepare({
      kind: 'refine',
      plan: prepared.value.target,
      expectedPlanRevision: prepared.value.revision,
      operation: { type: 'replace-body', text: 'Current draft.' },
    });
    if (!refined.ok) throw new Error(refined.error.code);
    h.session().stage({ kind: 'note', plan: refined.value });
    const current = h.owner.snapshot();
    const registration = h.owner.registerNoteReview(
      (basis) =>
        basis.sessionId === current.id && basis.proposalRevision === current.proposal.revision,
    );
    await h.owner.submit(
      '',
      {
        sessionId: stale === 'session' ? 'previous-session' : current.id,
        proposalRevision:
          stale === 'revision' ? previous.proposal.revision : current.proposal.revision,
      },
      { noteReview: registration.token, visibility: undefined },
    );
    expect(h.app.vault.getFileByPath('Review.md')).toBeNull();
    expect(h.owner.snapshot().journal).toHaveLength(0);
    await h.owner.submit(
      '',
      { sessionId: current.id, proposalRevision: current.proposal.revision },
      { noteReview: registration.token, visibility: undefined },
    );
    expect(await h.read('Review.md')).toContain('Current draft.');
    expect(h.owner.snapshot().journal).toHaveLength(1);
  },
);
it('retains the same runtime and exact unsent state through hide and reopen, with coalesced typing writes', async () => {
  const h = await setup();
  h.owner.open();
  for (let i = 0; i < 100; i++) h.owner.setInput(`Unsent ${i}`);
  expect(h.saves()).toBe(0);
  const before = h.owner.snapshot();
  await h.owner.hide();
  expect(h.owner.open()).toEqual(before);
  expect(h.clients()).toBe(1);
  expect(h.saves()).toBe(1);
  const reloaded = (await h.reopenOwner()).owner;
  expect(reloaded.snapshot().input).toBe('Unsent 99');
});
it('retires shared input captures on same-session restoration and treats retained bytes as a draft', async () => {
  const h = await setup();
  await h.owner.submit('Retained command');
  const captured = h.owner.captureInput();
  expect(captured.dirty).toBe(false);
  expect(await h.owner.select(h.owner.snapshot().id)).toBe(true);
  expect(captured.current()).toBe(false);
  expect(h.owner.captureInput().dirty).toBe(false);
  expect(h.owner.snapshot().input).toBe('');
  h.owner.setInput('Retained command');
  const unsent = h.owner.captureInput();
  expect(await h.owner.select(h.owner.snapshot().id)).toBe(true);
  expect(unsent.current()).toBe(false);
  expect(h.owner.captureInput().dirty).toBe(true);
  expect(h.owner.snapshot().input).toBe('Retained command');
  expect(await h.read('a.md')).toBe('- [ ] Existing\n');
});
it('accepted commands and internal clearing preserve input ownership until an explicit identical edit', async () => {
  const h = await setup();
  const captured = h.owner.captureInput();
  await h.owner.submit('First accepted command');
  h.owner.clearInput();
  await h.owner.submit('Next accepted command');
  expect(captured.current()).toBe(true);
  expect(h.owner.captureInput().dirty).toBe(false);
  h.owner.setInput('Next accepted command');
  expect(captured.current()).toBe(false);
  expect(h.owner.captureInput().dirty).toBe(true);
});
it('checks transition basis after queued focus work settles and requires its own live note review token', async () => {
  const h = await setup();
  h.owner.open();
  await h.external('a.md', '- [ ] First\n- [ ] Second\n');
  const listed = await h.api().tasks.list();
  if (!listed.ok) throw new Error(listed.error.code);
  const first = expectDefined(listed.value.items[0]),
    second = expectDefined(listed.value.items[1]);
  const prepared = await expectDefined(h.api().notes).prepare({
    kind: 'create',
    path: 'Review.md',
    title: 'Review',
    text: 'Pending note.',
  });
  if (!prepared.ok) throw new Error(prepared.error.code);
  h.session().stage({ kind: 'note', plan: prepared.value });
  await h.owner.focus({ kind: 'task', target: first.target, revision: first.revision });
  const state = h.owner.snapshot();
  if (state.pendingTransition == null) throw new Error('Missing transition');
  const basis = {
    sessionId: state.id,
    proposalRevision: state.proposal.revision,
    pendingTransition: state.pendingTransition,
  };
  const ready = h.owner.registerNoteReview(() => true);
  expect(await h.owner.resolveTransition('save', basis)).toBe(false);
  expect(
    await h.owner.resolveTransition(
      'save',
      {
        ...basis,
        pendingTransition: {
          kind: 'focus',
          target: [{ kind: 'task', target: second.target, revision: second.revision }],
        },
      },
      ready.token,
    ),
  ).toBe(false);
  expect(h.app.vault.getFileByPath('Review.md')).toBeNull();
  const gate = deferred<void>();
  h.run(async () => {
    await gate.promise;
  });
  const turn = h.owner.submit('Wait');
  const moving = h.owner.focus({ kind: 'task', target: second.target, revision: second.revision });
  const saving = h.owner.resolveTransition('save', basis, ready.token);
  gate.resolve();
  await turn;
  await moving;
  expect(await saving).toBe(false);
  expect(h.app.vault.getFileByPath('Review.md')).toBeNull();
  expect(h.owner.snapshot().journal).toHaveLength(0);
  expect(h.owner.snapshot().pendingTransition).toMatchObject({
    kind: 'focus',
    target: [{ target: second.target }],
  });
  expect(await h.owner.resolveTransition('save', undefined, ready.token)).toBe(true);
  expect(h.owner.snapshot().focus[0]?.target).toBe(second.target);
  expect(h.owner.snapshot().journal).toHaveLength(1);
});
it('persists every normal command and retains the current runtime when a required transition save fails', async () => {
  const h = await setup();
  h.owner.open();
  await h.owner.submit('Remember the full original intent');
  const id = h.owner.snapshot().id;
  h.fail(true);
  expect(await h.owner.newSession('keep')).toBe(false);
  expect(h.owner.snapshot().id).toBe(id);
  expect(h.owner.snapshot().exchanges[0]?.text).toBe('Remember the full original intent');
  h.fail(false);
  expect(await h.owner.newSession('keep')).toBe(true);
  expect(h.owner.snapshot().id).not.toBe(id);
  expect(h.clients()).toBe(1);
  expect(
    h.owner.recent().find((record) => record.snapshot.id === id)?.snapshot.exchanges[0]?.text,
  ).toBe('Remember the full original intent');
});
it('keeps malformed storage untouched while permitting in-memory planning', async () => {
  const h = await setup({ version: 99, future: true });
  h.owner.open();
  await h.owner.submit('Inspect without a write');
  await h.owner.flush();
  expect(h.owner.snapshot().exchanges).toEqual([{ role: 'user', text: 'Inspect without a write' }]);
  expect(h.owner.persistenceFailure()?.code).toBe('UNREADABLE_HISTORY');
  expect(h.owner.snapshot().status.kind).toBe('error');
  expect(h.raw()).toEqual({ version: 99, future: true });
  expect(h.saves()).toBe(0);
});
it('revokes delayed old-owner callbacks before a replacement can write history', async () => {
  const h = await setup();
  const wait = deferred<void>();
  h.run(async ({ signal }) => {
    await wait.promise;
    if (!signal.aborted) throw new Error('accepted stale turn');
  });
  const running = h.owner.submit('Delayed command');
  h.owner.dispose();
  wait.resolve();
  await running;
  await h.owner.drained();
  const replacement = h.createOwner().owner;
  replacement.setInput('Replacement input');
  await replacement.flush();
  const saved = h.raw();
  wait.resolve();
  await running;
  await h.tick();
  expect(h.raw()).toEqual(saved);
  expect(replacement.snapshot().input).toBe('Replacement input');
});
it('selection storage failure leaves the active session and its unsent input intact', async () => {
  const h = await setup();
  h.owner.setInput('Retained first session');
  const first = h.owner.snapshot().id;
  await h.owner.newSession('keep');
  h.owner.setInput('Do not lose this');
  const current = h.owner.snapshot().id;
  h.fail(true);
  expect(await h.owner.select(first)).toBe(false);
  expect(h.owner.snapshot().id).toBe(current);
  expect(h.owner.snapshot().input).toBe('Do not lose this');
});

async function stageCreate(h: Awaited<ReturnType<typeof setup>>, title = 'Created once') {
  const result = await expectDefined(h.api().tasks.prepare)({
    kind: 'create',
    destination: { type: 'note', path: 'a.md', insertion: { type: 'append' } },
    tree: { markdownTitle: title },
  });
  if (!result.ok) throw new Error(result.error.code);
  h.session().stage({ kind: 'task', plan: result.value });
  return result.value;
}
it('preserves the running turn and capture when a menu selection exceeds the limit', async () => {
  const h = await setup();
  const started = deferred<AbortSignal>();
  const release = deferred<void>();
  h.run(async ({ signal }) => {
    started.resolve(signal);
    await release.promise;
  });
  const turn = h.owner.submit('Keep working');
  const signal = await started.promise;
  let stops = 0;
  let captureChanges = 0;
  const retire = h.owner.claimCapture({
    visibility: Symbol(),
    stop: () => {
      stops++;
    },
    workChanged: () => {
      captureChanges++;
    },
    awaitingTranscript: () => false,
    continuous: () => true,
  });
  try {
    const tasks = Array.from({ length: 6 }, (_, index) => ({
      target: String(index),
      revision: 'r',
    }));
    const attempt = h.owner.startTaskSession(tasks);
    await Promise.resolve();
    await Promise.resolve();
    expect(signal.aborted).toBe(false);
    expect(stops).toBe(0);
    expect(captureChanges).toBe(0);
    await expect(attempt).rejects.toThrow('Choose at most five working entities.');
  } finally {
    release.resolve();
    await turn;
    retire();
  }
});

it.each(['normal', 'retry', 'retire'] as const)(
  'keeps edits made during a %s archive write with the displayed session',
  async (mode) => {
    const h = await setup();
    h.owner.setInput('Previous input');
    await h.owner.flush();
    const id = h.owner.snapshot().id;
    const task = expectDefined(
      h.provider.commandTaskTarget(expectDefined(h.index.listNodes()[0]).target),
    );
    const persist = h.storage.write;
    const paused = deferred<void>();
    const release = deferred<void>();
    let failed = false;
    h.storage.write = async (key, text, previous) => {
      if (key.kind === 'session' && previous === null) {
        paused.resolve();
        await release.promise;
      }
      if (mode !== 'normal' && !failed && text.includes('Updated while opening the new session')) {
        failed = true;
        throw new Error('Temporary archive write failure');
      }
      await persist(key, text, previous);
    };
    const handoff = h.owner.startTaskSession([task]);
    await paused.promise;
    h.owner.setInput('Updated while opening the new session');
    release.resolve();
    expect(await handoff).toBe(true);
    expect(h.owner.snapshot().input).toBe('');
    if (mode !== 'normal') {
      expect(failed).toBe(true);
      expect(h.owner.persistenceFailure()).not.toBeNull();
      if (mode === 'retire') {
        h.owner.dispose();
        await h.owner.drained();
      } else {
        await h.tick();
        expect(await h.owner.flush()).toBe(true);
        expect(h.owner.persistenceFailure()).toBeNull();
      }
    }
    const restored = await h.reopenOwner();
    expect(restored.store.activeId()).toBe(h.owner.snapshot().id);
    expect(restored.store.record(id)?.snapshot.input).toBe('Updated while opening the new session');
  },
);

it('keeps real receipt/readback after post-write storage failure and never duplicates the applied create', async () => {
  const h = await setup();
  await stageCreate(h);
  h.aroundCreate(async (write) => {
    const result = await write();
    h.fail(true);
    return result;
  });
  expect(await h.owner.confirm()).toBe(false);
  expect(h.owner.snapshot().journal[0]?.effects).toBe('committed');
  expect(h.owner.snapshot().actual[0]?.title).toBe('Created once');
  expect(h.owner.snapshot().blocked).toBe(true);
  h.fail(false);
  expect(await h.owner.confirm()).toBe(false);
  expect((await h.read('a.md')).match(/Created once/g)).toHaveLength(1);
});
it('external session switching drains an admitted effect while hide preserves its real outcome', async () => {
  const h = await setup();
  await stageCreate(h);
  const admitted = deferred<void>(),
    finish = deferred<void>();
  h.aroundCreate(async (write) => {
    const result = await write();
    admitted.resolve();
    await finish.promise;
    return result;
  });
  const id = h.owner.snapshot().id;
  const writing = h.owner.confirm();
  await admitted.promise;
  await h.owner.hide();
  const switching = h.owner.newSession('keep');
  expect(h.owner.snapshot().id).toBe(id);
  finish.resolve();
  expect(await writing).toBe(true);
  expect(await switching).toBe(true);
  expect(
    h.owner.recent().find((entry) => entry.snapshot.id === id)?.snapshot.journal[0]?.effects,
  ).toBe('committed');
  expect((await h.read('a.md')).match(/Created once/g)).toHaveLength(1);
});

it('reload retains historical preview and intent, then explicit review keeps its ID and invalidates old confirmation', async () => {
  const h = await setup();
  await stageCreate(h);
  await h.owner.submit('Create exactly this original tree');
  const original = h.owner.snapshot();
  await h.owner.flush();
  h.owner.dispose();
  await h.owner.drained();
  const restored = (await h.reopenOwner()).owner;
  expect(restored.snapshot().id).toBe(original.id);
  expect(restored.snapshot().trees).toEqual(original.trees);
  expect(restored.snapshot().recovery).toBe('historical');
  expect(await restored.confirm()).toBe(false);
  expect(await restored.review()).toBe(true);
  expect(restored.snapshot().id).toBe(original.id);
  expect(restored.snapshot().recovery).toBe('reviewing');
  expect(restored.snapshot().proposal.changes).toEqual([]);
  expect(restored.snapshot().recoveryEvidence?.proposal).toEqual(original.proposal);
  expect(restored.snapshot().exchanges).toEqual(original.exchanges);
  await stageCreate(h, 'Renewed preview');
  h.session().finishReview();
  expect(await restored.confirm(original.proposal.revision)).toBe(false);
  expect(await h.read('a.md')).not.toContain('Renewed preview');
  expect(await restored.confirm()).toBe(true);
});
it('kept same-runtime plan resumes only after public source proof and expiry requires renewed review', async () => {
  const h = await setup();
  await stageCreate(h);
  const id = h.owner.snapshot().id;
  await h.owner.newSession('keep');
  expect(await h.owner.select(id)).toBe(true);
  expect(h.owner.snapshot().recovery ?? 'live').toBe('live');
  await h.owner.newSession('keep');
  h.clock(Date.UTC(2026, 7, 1, 12) + 300001);
  expect(await h.owner.select(id)).toBe(true);
  expect(h.owner.snapshot().recovery).toBe('historical');
  expect(await h.owner.confirm()).toBe(false);
});
it('unresolved effects permit inspection and only explicit acknowledgement starts an independent session', async () => {
  const h = await setup();
  await stageCreate(h);
  h.aroundCreate(async (write) => {
    await write();
    return {
      ok: false,
      effects: 'unknown',
      recovery: 'reconcile',
      error: { category: 'io', code: 'LOST', message: 'Lost' },
    };
  });
  await h.owner.confirm();
  const id = h.owner.snapshot().id;
  let inspected = false;
  h.run(async () => {
    inspected = true;
  });
  await h.owner.submit('Show the current source');
  expect(inspected).toBe(true);
  const tasks = await h.api().tasks.list();
  if (!tasks.ok) throw new Error('list');
  const existing = expectDefined(tasks.value.items.find((task) => task.title === 'Existing'));
  expect(
    await h.owner.focus({ kind: 'task', target: existing.target, revision: existing.revision }),
  ).toBe(true);
  expect(await h.owner.newSession('discard')).toBe(false);
  expect(await h.owner.acknowledgeUncertainty()).toBe(true);
  expect(h.owner.snapshot().id).not.toBe(id);
  expect(h.owner.snapshot().status.message).not.toBe('Draft discarded. Ready to continue.');
  expect(
    h.owner.recent().find((entry) => entry.snapshot.id === id)?.snapshot.status.message,
  ).not.toBe('Draft discarded.');
  await h.owner.clearCompleted();
  expect(
    h.owner.recent().find((entry) => entry.snapshot.id === id)?.snapshot.journal[0]?.effects,
  ).toBe('unknown');
  expect((await h.read('a.md')).match(/Created once/g)).toHaveLength(1);
});

it('reload treats a persisted admission as unresolved even when the last snapshot predates blocked state', async () => {
  const h = await setup();
  await stageCreate(h);
  const admitted = deferred<void>(),
    finish = deferred<void>();
  h.aroundCreate(async (write) => {
    const result = await write();
    admitted.resolve();
    await finish.promise;
    return result;
  });
  const writing = h.owner.confirm();
  await admitted.promise;
  h.owner.dispose();
  finish.resolve();
  await writing;
  await h.owner.drained();
  const replacement = h.createOwner().owner;
  expect(replacement.snapshot().blocked).toBe(true);
  expect(replacement.snapshot().recovery).toBe('uncertain');
  expect(await replacement.review()).toBe(false);
  const before = h.raw();
  finish.resolve();
  await writing;
  expect(h.raw()).toEqual(before);
  expect(await replacement.confirm()).toBe(false);
  expect((await h.read('a.md')).match(/Created once/g)).toHaveLength(1);
});
it('changed source or ambiguous identity prevents same-runtime plan resumption', async () => {
  const h = await setup();
  const initial = await h.api().tasks.list();
  if (!initial.ok) throw new Error('list');
  const task = expectDefined(initial.value.items[0]);
  const prepared = await expectDefined(h.api().tasks.prepare)({
    kind: 'edit',
    target: task.target,
    expectedRevision: task.revision,
    operation: {
      type: 'patch',
      target: task.target,
      patch: { markdownTitle: { type: 'set', value: 'Intended' } },
    },
  });
  if (!prepared.ok) throw new Error(prepared.error.code);
  h.session().stage({ kind: 'task', plan: prepared.value });
  const id = h.owner.snapshot().id;
  await h.owner.newSession('keep');
  await h.external(
    'a.md',
    '- [ ] Existing changed externally\n- [ ] Existing changed externally\n',
  );
  await h.owner.select(id);
  expect(h.owner.snapshot().recovery).toBe('historical');
  expect(await h.owner.confirm()).toBe(false);
  expect(await h.read('a.md')).not.toContain('Intended');
});

it('binds a submission after an external selection to the selected session', async () => {
  const h = await setup();
  h.owner.setInput('Retained first session');
  const first = h.owner.snapshot().id;
  await h.owner.newSession('keep');
  const received: string[] = [];
  h.run(async ({ session }) => {
    received.push(session.id);
  });
  await Promise.all([h.owner.select(first), h.owner.submit('For the selected conversation')]);
  expect(received).toEqual([first]);
  expect(h.owner.snapshot().exchanges.slice(-1)[0]?.text).toBe('For the selected conversation');
});

it('never reports Saved when a real receipt retains per-resource uncertainty', async () => {
  const h = await setup();
  await stageCreate(h);
  h.aroundCreate(async (write) => {
    const result = await write();
    return result.ok
      ? { ...result, receipt: { ...result.receipt, destinationEffects: 'unknown' } }
      : result;
  });
  expect(await h.owner.confirm()).toBe(false);
  expect(h.owner.snapshot().status.kind).toBe('error');
  expect(h.owner.snapshot().blocked).toBe(true);
  expect(h.owner.snapshot().actual[0]?.title).toBe('Created once');
  expect(await h.owner.confirm()).toBe(false);
  expect((await h.read('a.md')).match(/Created once/g)).toHaveLength(1);
});

it.each(['keep', 'discard'] as const)(
  'cancellation during archive persistence cannot accept a %s new session',
  async (disposition) => {
    const h = await setup();
    await stageCreate(h);
    const id = h.owner.snapshot().id;
    h.run(async ({ signal }) => {
      await h.session().newSession(disposition, signal);
    });
    h.afterSave(() => {
      h.session().cancelTurn();
    });
    await h.owner.submit('Start an independent conversation');
    expect(h.owner.snapshot().id).toBe(id);
    expect(h.store.activeId()).toBe(id);
    expect(h.owner.snapshot().status.message).not.toBe('Draft discarded. Ready to continue.');
    expect(h.owner.snapshot().proposal.changes).toHaveLength(1);
  },
);

it('failed discard persistence keeps the draft and shows the retention failure', async () => {
  const h = await setup();
  await stageCreate(h);
  await h.owner.flush();
  const before = h.owner.snapshot();
  h.fail(true);
  expect(await h.owner.newSession('discard')).toBe(false);
  expect(h.owner.snapshot().id).toBe(before.id);
  expect(h.store.activeId()).toBe(before.id);
  expect(h.owner.snapshot().proposal).toEqual(before.proposal);
  expect(h.owner.snapshot().status).toEqual({
    kind: 'error',
    message: 'Local history could not be saved. Keep this session open.',
    ref: { key: 'historyWriteFailed' },
  });
});

it.each([
  {
    locale: 'en' as const,
    acknowledgement: 'Draft discarded. Ready to continue.',
    archivedMessage: 'Draft discarded.',
  },
  {
    locale: 'ru' as const,
    acknowledgement: 'Черновик удалён. Можно продолжать.',
    archivedMessage: 'Черновик удалён.',
  },
])(
  'persists unsent input after discard and resumes writable work with the $locale acknowledgement',
  async ({ locale, acknowledgement, archivedMessage }) => {
    configureCommandLocale(locale);
    const h = await setup();
    const discardedId = h.owner.snapshot().id;
    await stageCreate(h, 'Discarded proposal');

    expect(await h.owner.newSession('discard')).toBe(true);
    const freshId = h.owner.snapshot().id;
    const status = h.owner.snapshot().status;
    expect(displayCommand(status.message, status.ref)).toBe(acknowledgement);
    expect(h.owner.snapshot().recoveryEvidence?.discarded).not.toBe(true);
    expect(h.owner.snapshot().proposal.changes).toEqual([]);
    expect(h.owner.recent().some((record) => record.snapshot.id === freshId)).toBe(false);
    const archive = expectDefined(
      h.owner.recent().find((record) => record.snapshot.id === discardedId),
    );
    const archived = archive.snapshot.status;
    expect(displayCommand(archived.message, archived.ref)).toBe(archivedMessage);
    expect(archived.message).toBe('Draft discarded.');
    expect(archived.ref).toEqual({ key: 'draftDiscarded' });
    expect(archive.snapshot.recoveryEvidence?.discarded).toBe(true);

    h.owner.setInput('Keep this unsent instruction');
    await h.owner.flush();
    const storedFresh = expectDefined(
      h.owner.recent().find((record) => record.snapshot.id === freshId),
    );
    expect(storedFresh.snapshot.input).toBe('Keep this unsent instruction');
    expect(storedFresh.snapshot.recoveryEvidence?.discarded).not.toBe(true);

    expect(await h.owner.newSession('keep')).toBe(true);
    expect(await h.owner.select(freshId)).toBe(true);
    expect(h.owner.snapshot().input).toBe('Keep this unsent instruction');
    expect(h.owner.snapshot().recovery).toBe('live');
    expect(h.session().readOnly()).toBe(false);
    await stageCreate(h, 'Continued task');
    expect(h.owner.snapshot().proposal.changes).toHaveLength(1);
    expect(await h.owner.confirm()).toBe(true);
    expect(h.owner.snapshot().journal).toHaveLength(1);
    const committed = expectDefined(
      h.owner.snapshot().journal[h.owner.snapshot().journal.length - 1],
    );
    expect(committed.effects).toBe('committed');
    expect(committed.receipt).toBeDefined();
    expect(await h.read('a.md')).toBe('- [ ] Existing\n- [ ] Continued task ➕ 2026-08-01\n');
  },
);

it('a superseded discard transition cannot replace later session feedback', async () => {
  const h = await setup();
  await stageCreate(h);
  await h.owner.flush();
  const write = h.storage.write,
    started = deferred<void>(),
    release = deferred<void>();
  h.storage.write = async (...args) => {
    if (args[0].kind === 'session') {
      started.resolve();
      await release.promise;
    }
    await write(...args);
  };
  const changing = h.owner.newSession('discard');
  await started.promise;
  const later = {
    ...h.owner.snapshot(),
    id: 'later-session',
    input: 'Later unsent input',
    status: { kind: 'ready' as const, message: 'Later session feedback.' },
  };
  expect(h.session().restore(later, false)).toBe(true);
  release.resolve();
  expect(await changing).toBe(false);
  expect(h.owner.snapshot().id).toBe('later-session');
  expect(h.owner.snapshot().input).toBe('Later unsent input');
  expect(h.owner.snapshot().status).toEqual({ kind: 'ready', message: 'Later session feedback.' });
});

it.each(['hide', 'stop'] as const)(
  'retains newer unsent input while %s lets an admitted write settle exactly once',
  async (action) => {
    const h = await setup();
    await stageCreate(h);
    h.owner.setInput('The confirmed command');
    const admitted = deferred<void>(),
      finish = deferred<void>();
    h.aroundCreate(async (write) => {
      const result = await write();
      admitted.resolve();
      await finish.promise;
      return result;
    });
    const writing = h.owner.confirm();
    await admitted.promise;
    const unsent = 'Next instruction, still unsent';
    h.owner.setInput(unsent);
    await h.owner[action]();
    finish.resolve();
    expect(await writing).toBe(true);
    expect(h.owner.open().input).toBe(unsent);
    expect(h.owner.snapshot().actual[0]?.title).toBe('Created once');
    expect((await h.read('a.md')).match(/Created once/g)).toHaveLength(1);
    const restored = (await h.reopenOwner()).owner;
    expect(restored.snapshot().input).toBe(unsent);
  },
);

it('retains a submitted follow-up while a menu-confirmed write is still settling', async () => {
  const h = await setup();
  await stageCreate(h);
  const admitted = deferred<void>(),
    finish = deferred<void>();
  h.aroundCreate(async (write) => {
    const result = await write();
    admitted.resolve();
    await finish.promise;
    return result;
  });
  const received: string[] = [];
  h.run(async ({ text }) => {
    received.push(text);
  });
  const writing = h.owner.confirm();
  await admitted.promise;
  const next = h.owner.submit('Follow-up intent');
  finish.resolve();
  await Promise.all([writing, next]);
  expect(received).toEqual(['Follow-up intent']);
  expect(h.owner.snapshot().input).toBe('');
  expect(h.owner.snapshot().exchanges).toContainEqual({ role: 'user', text: 'Follow-up intent' });
  expect((await h.read('a.md')).match(/Created once/g)).toHaveLength(1);
});

it('history cannot bypass uncertainty acknowledgement and acknowledged evidence remains inspectable after reload', async () => {
  const h = await setup();
  h.owner.setInput('Retained first session');
  const first = h.owner.snapshot().id;
  await h.owner.newSession('keep');
  await stageCreate(h);
  h.aroundCreate(async (write) => {
    await write();
    return {
      ok: false,
      effects: 'unknown',
      recovery: 'reconcile',
      error: { category: 'io', code: 'LOST', message: 'Lost' },
    };
  });
  await h.owner.confirm();
  const uncertain = h.owner.snapshot().id;
  expect(await h.owner.select(first)).toBe(false);
  expect(h.owner.snapshot().id).toBe(uncertain);
  expect(h.store.activeId()).toBe(uncertain);
  expect(h.owner.snapshot().status.kind).toBe('question');
  expect(await h.owner.acknowledgeUncertainty()).toBe(true);
  const independent = h.owner.snapshot().id;
  h.owner.setInput('Independent draft');
  expect(await h.owner.select(uncertain)).toBe(true);
  expect(h.owner.snapshot().blocked).toBe(true);
  expect(await h.owner.confirm()).toBe(false);
  h.owner.dispose();
  await h.owner.drained();
  const reloaded = (await h.reopenOwner()).owner;
  expect(reloaded.snapshot().id).toBe(uncertain);
  expect(await reloaded.select(independent)).toBe(true);
  await reloaded.clearCompleted();
  expect(
    reloaded.recent().find((record) => record.snapshot.id === uncertain)?.snapshot.blocked,
  ).toBe(true);
  expect((await h.read('a.md')).match(/Created once/g)).toHaveLength(1);
});

it('a verified direct status receipt does not make a separate pending draft uncertain on reload', async () => {
  const h = await setup();
  const listed = await h.api().tasks.list();
  if (!listed.ok) throw new Error('list');
  const task = expectDefined(listed.value.items[0]);
  await stageCreate(h, 'Retained draft');
  expect(
    await h.owner.applyStatus({ target: task.target, revision: task.revision, symbol: 'x' }),
  ).toBe(true);
  expect(await h.read('a.md')).toBe('- [x] Existing ✅ 2026-08-01\n');
  const retained = h.owner.snapshot().proposal;
  expect(retained.changes).toHaveLength(1);
  await h.owner.flush();
  h.owner.dispose();
  await h.owner.drained();
  const reloaded = (await h.reopenOwner()).owner;
  expect(reloaded.snapshot().proposal).toEqual(retained);
  expect(reloaded.snapshot().blocked).toBe(false);
  expect(reloaded.snapshot().recovery).toBe('historical');
  expect(await reloaded.confirm()).toBe(false);
  expect(await reloaded.review()).toBe(true);
});

it.each([false, true])(
  'a %s stale status queued after selection cannot change its session or source',
  async (valid) => {
    const h = await setup();
    h.owner.setInput('Retained first session');
    const first = h.owner.snapshot().id;
    await h.owner.newSession('keep');
    const listed = await h.api().tasks.list();
    if (!listed.ok) throw new Error('list');
    const task = expectDefined(listed.value.items[0]);
    const waiting = deferred<void>(),
      started = deferred<void>();
    h.run(async () => {
      started.resolve();
      await waiting.promise;
    });
    const running = h.owner.submit('Wait for a model response');
    await started.promise;
    const selection = h.owner.select(first);
    await Promise.resolve();
    const status = h.owner.applyStatus({
      target: task.target,
      revision: valid ? task.revision : 'stale',
      symbol: 'x',
    });
    waiting.resolve();
    await running;
    expect(await selection).toBe(true);
    expect(await status).toBe(false);
    expect(h.owner.snapshot().id).toBe(first);
    expect(h.store.activeId()).toBe(first);
    expect(await h.read('a.md')).toBe('- [ ] Existing\n');
  },
);

it('a real status queued before selection settles in its original session', async () => {
  const h = await setup();
  h.owner.setInput('Retained first session');
  const first = h.owner.snapshot().id;
  await h.owner.newSession('keep');
  const original = h.owner.snapshot().id;
  const listed = await h.api().tasks.list();
  if (!listed.ok) throw new Error('list');
  const task = expectDefined(listed.value.items[0]);
  const waiting = deferred<void>(),
    started = deferred<void>();
  h.run(async () => {
    started.resolve();
    await waiting.promise;
  });
  const running = h.owner.submit('Wait for a model response');
  await started.promise;
  const status = h.owner.applyStatus({ target: task.target, revision: task.revision, symbol: 'x' });
  const selection = h.owner.select(first);
  waiting.resolve();
  await running;
  expect(await status).toBe(true);
  expect(await selection).toBe(true);
  expect(h.owner.snapshot().id).toBe(first);
  expect(h.store.activeId()).toBe(first);
  expect(
    h.owner.recent().find((record) => record.snapshot.id === original)?.snapshot.journal[0]
      ?.effects,
  ).toBe('committed');
  expect(await h.read('a.md')).toBe('- [x] Existing ✅ 2026-08-01\n');
});

it('a refused restore reports failure and restores the live selection after a competing direct write', async () => {
  const h = await setup();
  h.owner.setInput('Retained first session');
  const first = h.owner.snapshot().id;
  await h.owner.newSession('keep');
  const active = h.owner.snapshot().id;
  const listed = await h.api().tasks.list();
  if (!listed.ok) throw new Error('list');
  const task = expectDefined(listed.value.items[0]);
  let writing: Promise<boolean> | undefined;
  h.afterSave(() => {
    writing = h
      .session()
      .applyStatus({ target: task.target, revision: task.revision, symbol: 'x' });
  });
  expect(await h.owner.select(first)).toBe(false);
  expect(await expectDefined(writing)).toBe(true);
  expect(h.owner.snapshot().id).toBe(active);
  expect(h.store.activeId()).toBe(active);
  expect(await h.read('a.md')).toBe('- [x] Existing ✅ 2026-08-01\n');
});

it('hide cancels queued status and selection before their admission without changing the active record', async () => {
  const h = await setup();
  h.owner.setInput('Retained first session');
  const first = h.owner.snapshot().id;
  await h.owner.newSession('keep');
  const active = h.owner.snapshot().id;
  const listed = await h.api().tasks.list();
  if (!listed.ok) throw new Error('list');
  const task = expectDefined(listed.value.items[0]);
  const waiting = deferred<void>(),
    started = deferred<void>();
  h.run(async () => {
    started.resolve();
    await waiting.promise;
  });
  const running = h.owner.submit('Waiting');
  await started.promise;
  const selecting = h.owner.select(first);
  await Promise.resolve();
  const status = h.owner.applyStatus({ target: task.target, revision: task.revision, symbol: 'x' });
  const queuedSelection = h.owner.select(first);
  await h.owner.hide();
  waiting.resolve();
  await running;
  expect(await selecting).toBe(false);
  expect(await queuedSelection).toBe(false);
  expect(await status).toBe(false);
  expect(h.owner.snapshot().id).toBe(active);
  expect(h.store.activeId()).toBe(active);
  expect(await h.read('a.md')).toBe('- [ ] Existing\n');
});

it.each([false, true])(
  'hide retires a queued command behind writing and preserves newer input=%s',
  async (newer) => {
    const h = await setup();
    await stageCreate(h);
    const admitted = deferred<void>(),
      finish = deferred<void>();
    h.aroundCreate(async (write) => {
      const result = await write();
      admitted.resolve();
      await finish.promise;
      return result;
    });
    const received: string[] = [];
    h.run(async ({ text }) => {
      received.push(text);
    });
    const writing = h.owner.confirm();
    await admitted.promise;
    const next = h.owner.submit('Queued command');
    if (newer) h.owner.setInput('New unsent text');
    await h.owner.hide();
    finish.resolve();
    await Promise.all([writing, next]);
    expect(received).toEqual([]);
    expect(h.owner.open().input).toBe(newer ? 'New unsent text' : 'Queued command');
    expect((await h.read('a.md')).match(/Created once/g)).toHaveLength(1);
  },
);

it('does not grant write admission after retirement while its JSON save is pending', async () => {
  const h = await setup();
  await stageCreate(h);
  await h.owner.flush();
  const write = h.storage.write,
    started = deferred<void>(),
    release = deferred<void>();
  h.storage.write = async (...args) => {
    started.resolve();
    await release.promise;
    await write(...args);
  };
  const writing = h.owner.confirm();
  await started.promise;
  h.owner.dispose();
  release.resolve();
  await writing;
  await h.owner.drained();
  const replacement = h.createOwner().owner;
  expect(await h.read('a.md')).toBe('- [ ] Existing\n');
  expect(replacement.snapshot().blocked).toBe(true);
});
it('explicit deletion settles an admitted write before removing its row and cannot resurrect it', async () => {
  const h = await setup();
  await stageCreate(h);
  const id = h.owner.snapshot().id,
    started = deferred<void>(),
    release = deferred<void>();
  h.aroundCreate(async (write) => {
    const result = await write();
    started.resolve();
    await release.promise;
    return result;
  });
  const writing = h.owner.confirm();
  await started.promise;
  const deletion = h.owner.delete(id);
  release.resolve();
  await writing;
  expect(await deletion).toBe(true);
  expect(h.owner.recent().some((row) => row.snapshot.id === id)).toBe(false);
  expect((await h.read('a.md')).match(/Created once/g)).toHaveLength(1);
  await h.owner.flush();
  expect(h.owner.recent().some((row) => row.snapshot.id === id)).toBe(false);
});

it('clear-all retires a hidden imported empty active record before accepting new input', async () => {
  const h = await setup({
    version: 1,
    activeSessionId: 'empty-import',
    sessions: [
      {
        handles: 'historical',
        updatedAt: 1,
        snapshot: {
          id: 'empty-import',
          input: '',
          focus: [],
          context: '',
          trees: [],
          entities: { tasks: [], projects: [], notes: [] },
          exchanges: [],
          activeQuestion: null,
          status: { kind: 'ready', message: '' },
          proposal: { revision: 0, operations: 0, changes: [] },
          journal: [],
          actual: [],
          blocked: false,
        },
      },
    ],
  });
  expect(h.owner.recent()).toEqual([]);
  expect(await h.owner.clearHistory()).toBe(true);
  h.owner.setInput('New work after clear');
  expect(await h.owner.flush()).toBe(true);
  expect(h.owner.recent()[0]?.snapshot.input).toBe('New work after clear');
});
it('restores the next draft after erasing an active draft and reopening twice', async () => {
  const h = await setup();
  h.owner.setInput('Temporary draft');
  expect(await h.owner.flush()).toBe(true);
  h.owner.setInput('');
  expect(await h.owner.flush()).toBe(true);
  h.owner.dispose();
  await h.owner.drained();
  const next = (await h.reopenOwner()).owner;
  next.setInput('New draft after restart');
  expect(await next.flush()).toBe(true);
  next.dispose();
  await next.drained();
  expect((await h.reopenOwner()).owner.snapshot().input).toBe('New draft after restart');
});
it('derives the session title from the root that owns a focused child', async () => {
  const h = await setup();
  const prepared = await expectDefined(h.api().tasks.prepare)({
    kind: 'create',
    destination: { type: 'note', path: 'a.md', insertion: { type: 'append' } },
    tree: { markdownTitle: 'Root title', children: [{ markdownTitle: 'Focused child' }] },
  });
  if (!prepared.ok) throw new Error(prepared.error.code);
  h.session().stage({ kind: 'task', plan: prepared.value });
  const child = expectDefined(prepared.value.after?.children[0]);
  expect(await h.owner.focus({ kind: 'task', target: child.target })).toBe(true);
  await h.owner.flush();
  expect(h.owner.recent()[0]?.title).toBe('Root title');
});

it('keeps the top-level root title when a direct child result is the newest actual subtree', async () => {
  const h = await setup();
  const prepared = await expectDefined(h.api().tasks.prepare)({
    kind: 'create',
    destination: { type: 'note', path: 'a.md', insertion: { type: 'append' } },
    tree: { markdownTitle: 'Top-level root', children: [{ markdownTitle: 'Child result' }] },
  });
  if (!prepared.ok) throw new Error(prepared.error.code);
  const root = expectDefined(prepared.value.after),
    child = expectDefined(root.children[0]);
  h.session().restore(
    {
      ...h.owner.snapshot(),
      actual: [child],
      trees: [{ before: null, after: root }],
      focus: [{ kind: 'task', target: child.target }],
    },
    false,
  );
  await h.owner.flush();
  expect(h.owner.recent()[0]?.title).toBe('Top-level root');
});

it.each(['input', 'proposal'] as const)(
  'preserves a retained %s draft when active deletion fails after replacement selection',
  async (kind) => {
    const h = await setup();
    if (kind === 'proposal') await stageCreate(h, 'Keep this proposal');
    h.owner.setInput('Keep this unsent input');
    await h.owner.flush();
    const before = h.owner.snapshot(),
      write = h.storage.write;
    const started = deferred<void>(),
      release = deferred<void>();
    h.storage.write = async (...args) => {
      const control =
        args[0].kind === 'state' ? (JSON.parse(args[1]) as { deletedFiles: string[] }) : null;
      if (control !== null && control.deletedFiles.length > 0) {
        started.resolve();
        await release.promise;
        throw new Error('Control write failed');
      }
      await write(...args);
    };
    const deleting = h.owner.delete(before.id);
    await started.promise;
    expect(h.owner.snapshot().id).not.toBe(before.id);
    release.resolve();
    expect(await deleting).toBe(false);
    expect(h.owner.persistenceFailure()?.code).toBe('WRITE_FAILED');
    const retained = expectDefined(
      h.owner.recent().find((record) => record.snapshot.id === before.id),
    ).snapshot;
    expect(retained.input).toBe(before.input);
    expect(retained.trees).toEqual(before.trees);
    expect(retained.proposal).toEqual(before.proposal);
    const reopened = (await h.reopenOwner()).owner;
    const durable = expectDefined(
      reopened.recent().find((record) => record.snapshot.id === before.id),
    ).snapshot;
    expect(durable.input).toBe(before.input);
    expect(durable.trees).toEqual(before.trees);
    expect(durable.proposal).toEqual(before.proposal);
    expect(await h.read('a.md')).toBe('- [ ] Existing\n');
  },
);
it('shows a persistence error when derived metadata pushes otherwise valid input over the file structure limit', async () => {
  const h = await setup();
  const input = 'a'.repeat(9 * 1024 * 1024);
  h.owner.setInput(input);
  expect(await h.owner.flush()).toBe(false);
  expect(h.owner.persistenceFailure()?.code).toBe('INVALID_SNAPSHOT');
  expect(h.owner.snapshot().status.kind).toBe('error');
  expect(h.owner.snapshot().input).toBe(input);
});

it('snapshots the voice default only for fresh sessions and preserves explicit historical modes', async () => {
  let mode: 'manual' | 'continuous' = 'continuous';
  const h = await setup(undefined, () => mode);
  expect(h.owner.snapshot().voiceMode).toBe('continuous');
  h.owner.setVoiceMode('manual');
  h.owner.setInput('Retain this session');
  const original = h.owner.snapshot().id;
  await h.owner.flush();
  mode = 'continuous';
  await h.owner.newSession();
  expect(h.owner.snapshot().voiceMode).toBe('continuous');
  await h.owner.select(original);
  expect(h.owner.snapshot().voiceMode).toBe('manual');
});
it('queues continuous followups in order across agent-created focus without interrupting work', async () => {
  const h = await setup();
  const release = deferred<void>(),
    started = deferred<void>();
  const calls: string[] = [];
  h.run(async ({ text, signal }) => {
    calls.push(text);
    if (text === 'Create') {
      started.resolve();
      await release.promise;
      expect(signal.aborted).toBe(false);
      const created = await stageCreate(h, 'Created');
      await h.session().focus(
        {
          kind: 'task',
          target: expectDefined(created.after).target,
          plan: created.target,
          expectedPlanRevision: created.revision,
        },
        signal,
      );
    } else {
      const current = h.owner.snapshot().proposal.changes[0];
      if (current?.kind !== 'task') throw new Error('Missing proposal');
      expect(h.owner.snapshot().focus[0]?.target).toBe(current.plan.after?.target);
      const refined = await expectDefined(h.api().tasks.prepare)({
        kind: 'append',
        plan: current.plan.target,
        expectedPlanRevision: current.plan.revision,
        operation: {
          type: 'patch',
          target: expectDefined(current.plan.after).target,
          patch: { markdownTitle: { type: 'set', value: text } },
        },
      });
      if (!refined.ok) throw new Error(refined.error.code);
      h.session().stage({ kind: 'task', plan: refined.value });
    }
  });
  const first = h.owner.submit('Create');
  await started.promise;
  const captured = h.owner.captureSubmission();
  const followups = ['Refine one', 'Refine two'].map((text) =>
    h.owner.enqueueVoice(text, captured.basis, undefined, () => captured.continuationCurrent()),
  );
  expect(h.owner.queuedVoice()).toBe(2);
  release.resolve();
  await Promise.all([first, ...followups]);
  expect(calls).toEqual(['Create', 'Refine one', 'Refine two']);
  expect(h.owner.snapshot().trees[0]?.after?.markdownTitle).toBe('Refine two');
  expect(captured.current()).toBe(false);
  expect(h.owner.queuedVoice()).toBe(0);
  expect(await h.read('a.md')).toBe('- [ ] Existing\n');
});

it('does not reorder an inactive input-only session merely by selecting and flushing it', async () => {
  const h = await setup();
  h.owner.setInput('Older retained text');
  await h.owner.flush();
  const old = h.owner.snapshot().id;
  h.clock(10_000);
  await h.owner.newSession();
  h.owner.setInput('Newer retained text');
  await h.owner.flush();
  const before = h.owner.recent().map(({ snapshot, updatedAt }) => [snapshot.id, updatedAt]);
  h.clock(20_000);
  await h.owner.select(old);
  h.owner.updateContext('Current view');
  await h.owner.flush();
  expect(h.owner.recent().map(({ snapshot, updatedAt }) => [snapshot.id, updatedAt])).toEqual(
    before,
  );
  h.owner.setInput('Actually changed');
  await h.owner.flush();
  expect(h.owner.recent().find((entry) => entry.snapshot.id === old)?.updatedAt).toBe(20_000);
});
it.each(['hide', 'stop', 'new', 'dispose'])(
  'retains waiting recognized text on %s without losing newer typed input',
  async (action) => {
    const h = await setup(),
      release = deferred<void>(),
      started = deferred<void>();
    h.run(async ({ signal }) => {
      started.resolve();
      await release.promise;
      if (action === 'hide') expect(signal.aborted).toBe(false);
    });
    const first = h.owner.submit('Running');
    await started.promise;
    const captured = h.owner.captureSubmission(),
      input = h.owner.captureInput();
    const waiting = ['First waiting', 'Second waiting'].map((text) =>
      h.owner.enqueueVoice(
        text,
        captured.basis,
        undefined,
        () => captured.continuationCurrent() && input.current(),
      ),
    );
    h.owner.setInput('Newer typed text');
    let retired: Promise<unknown> | undefined;
    if (action === 'dispose') h.owner.dispose();
    else if (action === 'new') retired = h.owner.newSession();
    else if (action === 'hide') retired = h.owner.hide();
    else retired = h.owner.stop();
    await Promise.all(waiting);
    expect(h.owner.snapshot().input).toBe('Newer typed text\n\nFirst waiting\n\nSecond waiting');
    release.resolve();
    await first;
    await retired;
  },
);
it('bounds the voice FIFO and retains the exact waiting text before overflow text', async () => {
  const h = await setup(),
    release = deferred<void>(),
    started = deferred<void>();
  h.run(async () => {
    started.resolve();
    await release.promise;
  });
  const first = h.owner.submit('Running');
  await started.promise;
  const capture = h.owner.captureSubmission();
  const pending = Array.from({ length: 8 }, (_, n) =>
    h.owner.enqueueVoice(`Waiting ${n}`, capture.basis, undefined, () =>
      capture.continuationCurrent(),
    ),
  );
  expect(await h.owner.enqueueVoice('Overflow', capture.basis, undefined, () => true)).toBe(false);
  expect(h.owner.snapshot().input).toBe(
    'Waiting 0\n\nWaiting 1\n\nWaiting 2\n\nWaiting 3\n\nWaiting 4\n\nWaiting 5\n\nWaiting 6\n\nWaiting 7\n\nOverflow',
  );
  release.resolve();
  await first;
  await Promise.all(pending);
  expect(h.owner.snapshot().exchanges.filter((entry) => entry.role === 'user')).toHaveLength(1);
});
it('manual interaction retires continuation proof even when the strict submission basis stays current', async () => {
  const h = await setup(),
    capture = h.owner.captureSubmission();
  const confirmation = h.owner.confirm();
  expect(capture.current()).toBe(true);
  expect(capture.continuationCurrent()).toBe(false);
  await confirmation;
});
it('retires continuation proof when a pending transition opens and closes before admission', async () => {
  const h = await setup();
  await stageCreate(h);
  const captured = h.owner.captureSubmission();
  await h.session().newSession();
  expect(h.owner.snapshot().pendingTransition).not.toBeNull();
  await h.session().resolveTransition('cancel');
  expect(h.owner.snapshot().pendingTransition).toBeNull();
  expect(captured.continuationCurrent()).toBe(false);
});
it('retains failed active input and every queued followup for review', async () => {
  const h = await setup(),
    release = deferred<void>(),
    started = deferred<void>();
  h.run(async () => {
    started.resolve();
    await release.promise;
    throw new Error('provider failed');
  });
  const first = h.owner.submit('Failed first');
  await started.promise;
  const captured = h.owner.captureSubmission(),
    input = h.owner.captureInput();
  const waiting = ['Next one', 'Next two'].map((text) =>
    h.owner.enqueueVoice(
      text,
      captured.basis,
      undefined,
      () => captured.continuationCurrent() && input.current(),
    ),
  );
  release.resolve();
  await first;
  await Promise.all(waiting);
  expect(h.owner.snapshot().input).toBe('Failed first\n\nNext one\n\nNext two');
  expect(h.owner.snapshot().exchanges.filter((entry) => entry.role === 'user')).toEqual([
    { role: 'user', text: 'Failed first' },
  ]);
});

it.each(['origin', 'idle'] as const)(
  'finishing an admitted save after hiding %s Q keeps the correct session lifetime',
  async (hidden) => {
    const h = await setup();
    await stageCreate(h);
    const origin = Symbol(),
      idle = Symbol(),
      admitted = deferred<void>(),
      held = deferred<void>();
    h.owner.open(origin);
    h.owner.open(idle);
    const sessionId = h.owner.snapshot().id;
    h.aroundCreate(async (write) => {
      const result = await write();
      admitted.resolve();
      await held.promise;
      return result;
    });
    const finishing = h.owner.confirmAndStart(undefined, undefined, origin);
    await admitted.promise;
    await h.owner.hide(hidden === 'origin' ? origin : idle);
    held.resolve();
    await finishing;
    expect((await h.read('a.md')).match(/Created once/gu)).toHaveLength(1);
    if (hidden === 'origin') {
      expect(h.owner.snapshot().id).toBe(sessionId);
      expect(h.owner.snapshot().journal[0]?.effects).toBe('committed');
    } else expect(h.owner.snapshot().id).not.toBe(sessionId);
  },
);

it('a queued voice item cannot gain fresh authority when its surface hides at dequeue', async () => {
  const h = await setup(),
    origin = Symbol();
  h.owner.open(origin);
  let armed = false;
  let hidden: Promise<void> | undefined;
  const release = h.owner.subscribe(() => {
    if (armed && h.owner.queuedVoice() === 0) {
      armed = false;
      hidden = h.owner.hide(origin);
    }
  });
  armed = true;
  await h.owner.enqueueVoice(
    'Waiting voice',
    h.owner.captureSubmission(origin).basis,
    {
      noteReview: undefined,
      visibility: origin,
    },
    () => true,
  );
  await hidden;
  release();
  expect(h.owner.snapshot().exchanges).toEqual([]);
  expect(h.owner.snapshot().input).toBe('Waiting voice');
});

it('notifies once when an admitted empty-Enter save finishes after its Q hides', async () => {
  const h = await setup(),
    origin = Symbol(),
    admitted = deferred<void>(),
    held = deferred<void>();
  await stageCreate(h);
  h.owner.open(origin);
  h.aroundCreate(async (write) => {
    const result = await write();
    admitted.resolve();
    await held.promise;
    return result;
  });
  const finishing = h.owner.confirmAndStart(undefined, undefined, origin);
  await admitted.promise;
  await h.owner.hide(origin);
  held.resolve();
  await finishing;
  expect(h.owner.snapshot().status.kind).toBe('saved');
  expect(h.notifications.map((state) => state.status.kind)).toEqual(['saved']);
  expect((await h.read('a.md')).match(/Created once/gu)).toHaveLength(1);
});

it('restores a command question and its parameters in another language without translating typed input', async () => {
  const h = await setup();
  const id = h.owner.snapshot().id;
  const question = commandRef('searchIncomplete', {
    entity: commandRef('searchTask'),
    query: 'релиз',
  });
  h.owner.setInput('Saved.');
  h.session().question(question);
  h.session().exchange('agent', question);
  await h.owner.flush();
  expect(await h.owner.newSession('keep')).toBe(true);
  configureCommandLocale('ru');
  expect(await h.owner.select(id)).toBe(true);
  const state = h.owner.snapshot();
  expect(state.input).toBe('Saved.');
  expect(state.activeQuestionRef).toEqual(question);
  expect(state.exchanges[state.exchanges.length - 1]?.ref).toEqual(question);
  expect(displayCommand(state.activeQuestion ?? '', state.activeQuestionRef)).toBe(
    'Поиск «релиз» (задачи) ещё не завершён. Продолжить?',
  );
  expect(state.activeQuestion).toBe('The task search for “релиз” is incomplete. Continue?');
  h.session().question('Saved.');
  expect(h.owner.snapshot().activeQuestionRef).toBeFalsy();
});
