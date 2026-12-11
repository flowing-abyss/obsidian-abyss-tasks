import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { ruleCatalog, type RuleCondition, type RuleDefinition } from '../src/rules/ruleSchema';
import { RuleStorageConflict, RulesStore, type RuleStoragePort } from '../src/rules/RuleStore';
import { validateRule } from '../src/rules/ruleValidation';
import { expectDefined } from './helpers';

function rule(name = 'Reading'): RuleDefinition {
  return {
    id: 'reading',
    name,
    when: {
      id: 'when',
      kind: 'group',
      match: 'all',
      children: [{ id: 'title', kind: 'predicate', field: 'title', op: 'contains', value: 'read' }],
    },
    then: [{ id: 'tag', kind: 'addTag', value: '#reading' }],
  };
}

function setup(initial: string | null = null) {
  let bytes = initial;
  const read = vi.fn<RuleStoragePort['read']>(async () => bytes);
  const write = vi.fn<RuleStoragePort['write']>(async (expected, content) => {
    if (expected !== bytes) throw new RuleStorageConflict('rules.json changed on disk');
    bytes = content;
  });
  const store = new RulesStore({ read, write }, (value) =>
    value.then.length > 0 ? [] : [{ path: 'then', message: 'Add an action.' }],
  );
  return {
    store,
    read,
    write,
    bytes: () => bytes,
    external: (content: string) => {
      bytes = content;
    },
  };
}

describe('Rules configuration', () => {
  it('removes legacy empty groups on load and preserves extensions of groups with disabled rules', async () => {
    const group = { id: 'keep', name: 'Books', color: 'teal' };
    const h = setup(
      JSON.stringify({
        version: 1,
        vendor: { keep: true },
        groups: [group, { id: 'empty', name: 'Empty' }],
        rules: [
          { definition: { ...rule(), groupId: 'keep' }, enabled: false, revision: 1, runCount: 6 },
        ],
      }),
    );
    await h.store.load();
    expect(h.store.state.groups).toEqual([group]);
    expect(JSON.parse(h.bytes() ?? 'null')).toMatchObject({
      groups: [group],
      vendor: { keep: true },
    });
    expect(h.store.state.rules[0]?.runCount).toBe(6);
    await h.store.removeRule('reading', 1);
    expect(h.store.state.groups).toEqual([]);
    expect(JSON.parse(h.bytes() ?? 'null')).toHaveProperty('groups', []);
  });

  it('moves stored entries by their current IDs without revising definitions or losing a concurrent edit', async () => {
    const entries = ['one', 'two', 'three'].map((id, i) => ({
      definition: { ...rule(), id },
      revision: i + 1,
      enabled: true,
      runCount: i,
      extension: id,
    }));
    const h = setup(JSON.stringify({ version: 1, groups: [], rules: entries, vendor: 'keep' }));
    await h.store.load();
    const before = h.store.state.rules;
    const editing = h.store.editRule({ ...rule('Updated'), id: 'two' }, 2);
    const moving = h.store.moveRule('three', 'one', 'before');
    await Promise.all([editing, moving]);
    const expected = [
      entries[2],
      entries[0],
      {
        ...entries[1],
        revision: 3,
        definition: { ...rule('Updated'), id: 'two' },
      },
    ];
    expect(JSON.parse(h.bytes() ?? 'null')).toEqual({
      version: 1,
      groups: [],
      vendor: 'keep',
      rules: expected,
    });
    expect(before.map((r) => [r.definition.id, r.revision])).toEqual([
      ['one', 1],
      ['two', 2],
      ['three', 3],
    ]);
    const reopened = setup(h.bytes());
    await reopened.store.load();
    expect(reopened.store.state.rules).toEqual(expected);
    const calls = h.write.mock.calls.length;
    await h.store.moveRule('three', 'one', 'before');
    await h.store.moveRule('one', 'one', 'after');
    await expect(h.store.moveRule('gone', 'one', 'after')).rejects.toThrow();
    await expect(h.store.moveRule('one', 'gone', 'before')).rejects.toThrow();
    expect(h.write).toHaveBeenCalledTimes(calls);
  });
  it('keeps a failed move pending for retry with the next counter update', async () => {
    const h = setup();
    await h.store.load();
    await h.store.addRule(rule(), [{ ...rule(), id: 'second' }]);
    const original = h.bytes();
    h.write.mockRejectedValueOnce(Error('Disk full'));
    await expect(h.store.moveRule('reading', 'second', 'after')).rejects.toThrow('Disk full');
    expect(h.bytes()).toEqual(original);
    expect(h.store.state.saved).toBe(false);
    await h.store.recordFixes(new Map([['reading', 1]]));
    const reopened = setup(h.bytes());
    await reopened.store.load();
    expect(reopened.store.state.rules.map((r) => [r.definition.id, r.runCount])).toEqual([
      ['second', 0],
      ['reading', 1],
    ]);
  });
  it('retries a repeated move when its earlier save failed', async () => {
    const h = setup();
    await h.store.load();
    await h.store.addRule(rule(), [{ ...rule(), id: 'two' }]);
    h.write.mockRejectedValueOnce(Error('Disk full'));
    await expect(h.store.moveRule('two', 'reading', 'before')).rejects.toThrow('Disk full');
    await h.store.moveRule('two', 'reading', 'before');
    const reopened = setup(h.bytes());
    await reopened.store.load();
    expect(reopened.store.state.rules.map((r) => r.definition.id)).toEqual(['two', 'reading']);
  });
  it('creates a group and assigns its first rule in one save, then removes only the abandoned group', async () => {
    const h = setup();
    await h.store.load();
    const first = await h.store.addRule(rule());
    const second = await h.store.addRule({ ...rule(), id: 'second' });
    const home = { id: 'home', name: 'Home' };
    const work = { id: 'work', name: 'Work' };
    h.write.mockClear();
    await h.store.putGroup(home, { ruleId: 'reading', revision: first.revision });
    expect(h.write).toHaveBeenCalledOnce();
    expect(h.store.state.rules[0]?.definition.groupId).toBe(home.id);
    await h.store.editRule({ ...second.definition, groupId: home.id }, second.revision);
    const current = h.store.state.rules[0];
    if (current === undefined) throw Error('Missing rule');
    await expect(
      h.store.putGroup(work, { ruleId: 'reading', revision: first.revision }),
    ).rejects.toThrow();
    expect(h.store.state.groups).toEqual([home]);
    await h.store.putGroup(work, { ruleId: 'reading', revision: current.revision });
    expect(h.store.state.groups).toEqual([home, work]);
    await h.store.editRule(second.definition, second.revision + 1);
    expect(h.store.state.groups).toEqual([work]);
    await h.store.removeRule('reading', current.revision + 1);
    expect(JSON.parse(h.bytes() ?? 'null')).toHaveProperty('groups', []);
  });

  it('merges independent group edits and rejects competing changes to the same field', async () => {
    const h = setup();
    await h.store.load();
    const entry = await h.store.addRule(rule());
    const group = { id: 'work', name: 'Work', description: 'Reading', custom: 'keep' };
    await h.store.putGroup(group, { ruleId: entry.definition.id, revision: entry.revision });
    const opened = expectDefined(h.store.state.groups[0]);
    await h.store.putGroup({ ...opened, description: 'Weekly' }, undefined, opened);
    await h.store.putGroup({ ...opened, name: 'Focus' }, undefined, opened);
    expect(h.store.state.groups).toEqual([{ ...group, name: 'Focus', description: 'Weekly' }]);
    await expect(
      h.store.putGroup({ ...opened, description: 'Daily' }, undefined, opened),
    ).rejects.toThrow(/group.*changed/iu);
    expect(JSON.parse(h.bytes() ?? 'null')).toHaveProperty('groups', h.store.state.groups);
  });

  it('keeps a migrated icon across group moves and a cleared default across saves and reloads', async () => {
    const base = {
      definition: { ...rule(), groupId: 'old' },
      enabled: true,
      revision: 4,
      runCount: 6,
    };
    const other = { ...base, definition: { ...rule(), id: 'other', groupId: 'work' } };
    const h = setup(
      JSON.stringify({
        version: 1,
        groups: [
          { id: 'old', name: 'Reading', icon: 'book' },
          { id: 'work', name: 'Work', icon: 'star' },
        ],
        rules: [base, other],
      }),
    );
    await h.store.load();
    const first = expectDefined(h.store.state.rules[0]);
    const moved = await h.store.editRule({ ...first.definition, groupId: 'work' }, 4, Symbol());
    expect(moved).toMatchObject({ enabled: true, runCount: 6, definition: { icon: 'book' } });
    const clear = await h.store.editRule(
      { ...moved.definition, icon: '' },
      moved.revision,
      Symbol(),
    );
    const fresh = await h.store.addRule({ ...rule(), id: 'new', groupId: 'work' });
    const reopened = setup(h.bytes());
    await reopened.store.load();
    expect(reopened.store.state.rules).toEqual([
      { ...clear, definition: { ...base.definition, groupId: 'work' } },
      { ...other, definition: { ...other.definition, icon: 'star' } },
      fresh,
    ]);
    expect(reopened.store.state.groups).toEqual([{ id: 'work', name: 'Work' }]);
    expect(fresh.definition).not.toHaveProperty('icon');
  });

  it('retries an already assigned new group after a failed save without revising the rule again', async () => {
    const h = setup();
    await h.store.load();
    const entry = await h.store.addRule(rule());
    const group = { id: 'work', name: 'Work' };
    const assign = { ruleId: entry.definition.id, revision: entry.revision };
    h.write.mockRejectedValueOnce(Error('Disk full'));
    await expect(h.store.putGroup(group, assign)).rejects.toThrow('Disk full');
    await h.store.putGroup(group, assign);
    const reopened = setup(h.bytes());
    await reopened.store.load();
    expect(reopened.store.state.groups).toEqual([group]);
    expect(reopened.store.state.rules[0]).toMatchObject({
      revision: entry.revision + 1,
      definition: { groupId: group.id },
    });
  });

  it.each([false, true])(
    'recovers the exact counter payload after consecutive read failures (closed %s)',
    async (closed) => {
      const h = setup();
      await h.store.load();
      await h.store.addRule(rule());
      const record = h.store.counterWriter();
      if (closed) h.store.dispose();
      h.write.mockImplementationOnce(async (_expected, next) => {
        h.external(next);
        h.read.mockRejectedValueOnce(Error('Verification read unavailable'));
        throw Error('First verification read failed after committing');
      });
      await record(new Map([['reading', 1]]));
      expect(JSON.parse(h.bytes() ?? 'null')).toHaveProperty('rules.0.runCount', 1);
      expect(h.write).toHaveBeenCalledTimes(2);
    },
  );

  it('resolves an unconfirmed save before combining a later editor change with counts', async () => {
    const h = setup();
    await h.store.load();
    const entry = await h.store.addRule(rule());
    h.write.mockImplementationOnce(async (_expected, next) => {
      h.external(next);
      h.read.mockRejectedValue(Error('Offline'));
      throw Error('Write acknowledgement lost');
    });
    await expect(h.store.recordFixes(new Map([['reading', 1]]))).rejects.toThrow();
    h.read.mockImplementation(async () => h.bytes());
    await h.store.editRule(rule('Edited after recovery'), entry.revision);
    expect(h.store.state.rules[0]).toMatchObject({
      definition: { name: 'Edited after recovery' },
      runCount: 1,
    });
    expect(JSON.parse(h.bytes() ?? 'null')).toHaveProperty('rules.0.runCount', 1);
  });

  it('recovers the foreign count in an unconfirmed merged save exactly once', async () => {
    const h = setup();
    await h.store.load();
    const entry = await h.store.addRule(rule());
    const previous = h.bytes();
    if (previous === null) throw Error('Missing rule data');
    const foreign = previous.replace('"runCount": 0', '"runCount": 3');
    h.external(foreign);
    h.write.mockRejectedValueOnce(new RuleStorageConflict('Confirmed peer change'));
    h.write.mockImplementationOnce(async (expected, next) => {
      expect(expected).toBe(foreign);
      h.external(next);
      h.read.mockRejectedValue(Error('Offline'));
      throw Error('Acknowledgement lost');
    });
    await expect(h.store.recordFixes(new Map([['reading', 1]]))).rejects.toThrow();
    h.read.mockImplementation(async () => h.bytes());
    await h.store.editRule(rule('Reviewed after recovery'), entry.revision);
    expect(h.store.state.rules[0]?.runCount).toBe(4);
    expect(JSON.parse(h.bytes() ?? 'null')).toHaveProperty('rules.0.runCount', 4);
  });
  it.each([false, true])(
    'counts a durable write once when its acknowledgement is lost (closed %s)',
    async (closed) => {
      const h = setup();
      await h.store.load();
      await h.store.addRule(rule());
      const record = h.store.counterWriter();
      if (closed) h.store.dispose();
      h.write.mockImplementationOnce(async (_expected, next) => {
        h.external(next);
        throw Error('Read failed after writing');
      });
      await record(new Map([['reading', 1]]));
      const restarted = setup(h.bytes());
      await restarted.store.load();
      expect(restarted.store.state.rules[0]?.runCount).toBe(1);
      if (!closed) expect(h.store.state.rules[0]?.runCount).toBe(1);
      expect(h.write).toHaveBeenCalledTimes(2);
    },
  );

  it('protects malformed action and predicate payloads while accepting empty draft values', async () => {
    const original = rule();
    const definition = {
      ...original,
      then: [{ id: 'date', kind: 'setDate', field: 'due', mode: 'set' }],
    };
    const h = setup(
      JSON.stringify({
        version: 1,
        groups: [],
        rules: [{ definition, revision: 1, runCount: 0, enabled: true }],
      }),
    );
    await expect(h.store.load()).rejects.toThrow();
    expect(h.write).not.toHaveBeenCalled();
  });

  it('retains the last accepted rule edit and every confirmed fix over generated save schedules', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.nat(8), { minLength: 1, maxLength: 20 }), async (increments) => {
        const h = setup();
        await h.store.load();
        await h.store.addRule(rule());
        const pending: Array<Promise<unknown>> = [];
        for (const [index, increment] of increments.entries()) {
          const entry = h.store.state.rules[0];
          if (entry === undefined) throw Error('Expected the authored rule');
          pending.push(h.store.editRule(rule(`Revision ${index}`), entry.revision));
          pending.push(h.store.recordFixes(new Map([['reading', increment]])));
        }
        await Promise.all(pending);
        const reloaded = setup(h.bytes());
        await reloaded.store.load();
        expect(reloaded.store.state.rules[0]).toMatchObject({
          definition: { name: `Revision ${increments.length - 1}` },
          runCount: increments.reduce((sum, n) => sum + n, 0),
        });
      }),
      { numRuns: 35 },
    );
  });
  it('starts empty without writing and stores new rules disabled', async () => {
    const h = setup();
    await h.store.load();
    expect(h.write).not.toHaveBeenCalled();
    expect(h.store.state.rules).toEqual([]);
    await h.store.addRule(rule());
    expect(h.store.state.rules[0]).toMatchObject({ enabled: false, runCount: 0 });
    expect(h.bytes()).toContain('"Reading"');
  });

  it('pauses immediately while typing, autosaves drafts, and reactivates a valid closed editor', async () => {
    const h = setup();
    await h.store.load();
    let entry = await h.store.addRule(rule());
    entry = await h.store.setEnabled(entry.definition.id, entry.revision, true);
    const owner = Symbol('editor');
    const invalid = h.store.editRule({ ...rule(), then: [] }, entry.revision, owner);
    expect(h.store.state.rules[0]?.enabled).toBe(false);
    const draft = await invalid;
    const other = setup(h.bytes());
    await other.store.load();
    expect(other.store.state.rules[0]?.enabled).toBe(false);
    const valid = await h.store.editRule(rule(), draft.revision, owner);
    await h.store.finishEditing(valid.definition.id, owner);
    expect(h.store.state.rules[0]?.enabled).toBe(true);
    expect(h.store.state.rules[0]?.definition.then).toHaveLength(1);
  });

  it('keeps metadata live, rejects stale edits, and separates counters from edit revisions', async () => {
    const h = setup();
    await h.store.load();
    const first = await h.store.addRule(rule());
    const enabled = await h.store.setEnabled('reading', first.revision, true);
    const renamed = await h.store.editRule(rule('Books'), enabled.revision, Symbol());
    expect(renamed.enabled).toBe(true);
    const counts = h.store.recordFixes(new Map([['reading', 2]]));
    const edit = h.store.editRule(rule('Library'), renamed.revision);
    await Promise.all([counts, edit]);
    await expect(h.store.editRule(rule('Stale'), enabled.revision)).rejects.toThrow(/changed/i);
    expect(h.store.state.rules[0]).toMatchObject({ definition: { name: 'Library' }, runCount: 2 });
  });

  it('restores a pending archive and requires its exact marker to clear it', async () => {
    const h = setup();
    await h.store.load();
    const first = await h.store.addRule(rule());
    const enabled = await h.store.setEnabled('reading', first.revision, true);
    await h.store.beginArchive('reading', enabled.revision, {
      token: 'job',
      source: 'Tasks.md',
      line: 7,
      destination: 'Archive.md',
    });
    const second = setup(h.bytes());
    await second.store.load();
    expect(second.store.state.rules[0]?.pendingArchive?.source).toBe('Tasks.md');
    await expect(second.store.resumeArchive('reading', 'previous')).rejects.toThrow();
    await second.store.setEnabled('reading', enabled.revision, false);
    expect(second.store.state.rules[0]?.pendingArchive).toBeDefined();
    await expect(second.store.resumeArchive('reading', 'job', enabled.revision)).rejects.toThrow(
      /changed/i,
    );
    await second.store.resumeArchive('reading', 'job');
    expect(second.store.state.rules[0]?.pendingArchive).toBeUndefined();
  });

  it.each([
    '{',
    '{"version":87,"rules":[],"groups":[]}',
    '{"version":1,"rules":[{"id":"bad"}],"groups":[]}',
  ])('protects unreadable bytes', async (bytes) => {
    const h = setup(bytes);
    await expect(h.store.load()).rejects.toThrow();
    await expect(h.store.addRule(rule())).rejects.toThrow();
    expect(h.store.state.error).toBeTruthy();
    expect(h.bytes()).toBe(bytes);
    expect(h.write).not.toHaveBeenCalled();
  });

  it('preserves extensions, does not overwrite external edits and can retry a transient failure', async () => {
    const h = setup('{"version":1,"rules":[],"groups":[],"extension":{"v":3}}');
    await h.store.load();
    h.write.mockRejectedValueOnce(Error('Disk full'));
    await expect(h.store.addRule(rule())).rejects.toThrow('Disk full');
    expect(h.store.state.error).toBeTruthy();
    await h.store.retry();
    expect(JSON.parse(h.bytes() ?? 'null')).toHaveProperty('extension.v', 3);
    const old = h.bytes();
    h.external('external change');
    await expect(
      h.store.removeRule('reading', h.store.state.rules[0]?.revision ?? 0),
    ).rejects.toThrow();
    expect(h.bytes()).not.toBe(old);
    expect(h.bytes()).toBe('external change');
  });

  it('retains extension fields on the definition, individual conditions and actions when an AI replaces known data', async () => {
    const original = rule();
    const extended = {
      ...original,
      vendor: 'private',
      when: {
        ...original.when,
        children: original.when.children.map((node) => ({ ...node, decoration: { version: 3 } })),
      },
      then: original.then.map((action) => ({ ...action, external: 'kept' })),
    };
    const h = setup(
      JSON.stringify({
        version: 1,
        groups: [],
        rules: [{ definition: extended, enabled: false, revision: 1, runCount: 0, custom: 'kept' }],
      }),
    );
    await h.store.load();
    await h.store.editRule(rule('Edited'), 1);
    expect(h.store.state.rules[0]).toMatchObject({
      custom: 'kept',
      definition: {
        name: 'Edited',
        vendor: 'private',
        when: { children: [{ decoration: { version: 3 } }] },
        then: [{ external: 'kept' }],
      },
    });
  });

  it('keeps an invalid closed edit disabled and does not resume a rule explicitly paused in another view', async () => {
    const h = setup();
    await h.store.load();
    const created = await h.store.addRule(rule()),
      owner = Symbol();
    const enabled = await h.store.setEnabled('reading', created.revision, true);
    const invalid = await h.store.editRule({ ...rule(), then: [] }, enabled.revision, owner);
    await h.store.finishEditing('reading', owner);
    expect(h.store.state.rules[0]?.enabled).toBe(false);
    const repaired = await h.store.editRule(rule(), invalid.revision, owner);
    const active = await h.store.setEnabled('reading', repaired.revision, true);
    const changed = await h.store.editRule(
      { ...rule(), then: [{ id: 'p', kind: 'setPriority', value: 'A' }] },
      active.revision,
      owner,
    );
    await h.store.setEnabled('reading', changed.revision, false);
    await h.store.finishEditing('reading', owner);
    expect(h.store.state.rules[0]?.enabled).toBe(false);
  });
});

function nestedDraft(depth: number): RuleDefinition {
  let child: RuleCondition = {
    id: 'leaf',
    kind: 'predicate',
    field: 'title',
    op: 'contains',
    value: '',
  };
  for (let level = depth - 1; level > 1; level--)
    child =
      level % 2 === 0
        ? { id: `group${level}`, kind: 'group', match: 'all', children: [child] }
        : {
            id: `relation${level}`,
            kind: 'related',
            relation: 'parent',
            quantifier: 'any',
            where: child,
          };
  const source = rule();
  return { ...source, when: { ...source.when, children: [child] }, then: [] };
}
it('round trips the deepest incomplete draft, rejects deeper edits before pausing or publishing, and reloads independent rules', async () => {
  const h = setup();
  await h.store.load();
  const first = await h.store.addRule(rule());
  const enabled = await h.store.setEnabled(first.definition.id, first.revision, true);
  const max = nestedDraft(ruleCatalog.limits.depth);
  await h.store.addRule({ ...max, id: 'neighbor' });
  const writes = h.write.mock.calls.length,
    changed = vi.fn(),
    stop = h.store.subscribe(changed);
  const tooDeep = nestedDraft(ruleCatalog.limits.depth + 1);
  await expect(h.store.editRule(tooDeep, enabled.revision, Symbol())).rejects.toThrow();
  await expect(h.store.addRule({ ...tooDeep, id: 'bad' })).rejects.toThrow();
  expect(h.store.state.rules[0]).toEqual(enabled);
  expect(h.write).toHaveBeenCalledTimes(writes);
  expect(changed).not.toHaveBeenCalled();
  stop();
  const reopened = setup(h.bytes());
  await reopened.store.load();
  expect(reopened.store.state.rules[1]?.definition).toEqual({ ...max, id: 'neighbor' });
  await reopened.store.editRule(rule('Still usable'), enabled.revision);
});
it('enforces structural condition and action bounds before publishing a draft', async () => {
  const h = setup();
  await h.store.load();
  const base = rule();
  const children = Array.from(
    { length: ruleCatalog.limits.nodes - 1 },
    (_, i) => ({ id: String(i), kind: 'related', relation: 'parent', quantifier: 'any' }) as const,
  );
  const then = Array.from(
    { length: ruleCatalog.limits.actions },
    (_, i) => ({ id: `a${i}`, kind: 'archive' }) as const,
  );
  const limit = { ...base, when: { ...base.when, children }, then };
  const entry = await h.store.addRule(limit);
  const over: RuleDefinition = {
    ...limit,
    when: {
      ...limit.when,
      children: [
        ...children.slice(1),
        {
          id: 'wrapper',
          kind: 'related',
          relation: 'parent',
          quantifier: 'any',
          where: { id: 'extra', kind: 'predicate', field: 'title', op: 'contains', value: 'read' },
        },
      ],
    },
  };
  expect(validateRule(over)).toContainEqual(
    expect.objectContaining({ message: 'This rule has too many conditions.' }),
  );
  const observer = vi.fn();
  h.store.subscribe(observer);
  await expect(h.store.editRule(over, entry.revision, Symbol())).rejects.toThrow();
  await expect(
    h.store.editRule(
      { ...limit, then: [...then, { kind: 'archive', id: 'extra' }] },
      entry.revision,
      Symbol(),
    ),
  ).rejects.toThrow();
  await expect(
    h.store.editRule(
      { ...limit, then: [{ kind: 'setDuration', id: 'bad', value: NaN }] },
      entry.revision,
      Symbol(),
    ),
  ).rejects.toThrow();
  expect(observer).not.toHaveBeenCalled();
  expect(h.write).toHaveBeenCalledTimes(1);
  const persisted = setup(h.bytes());
  await persisted.store.load();
  expect(persisted.store.state.rules[0]?.definition).toEqual(limit);
  const malformed = setup(
    JSON.stringify({ version: 1, groups: [], rules: [{ ...entry, definition: over }] }),
  );
  await expect(malformed.store.load()).rejects.toThrow();
  expect(malformed.write).not.toHaveBeenCalled();
});
