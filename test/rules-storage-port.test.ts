import { describe, expect, it, vi } from 'vitest';
import { ObsidianRuleStorage } from '../src/rules/ObsidianRuleStorage';
import { RulesStore } from '../src/rules/RuleStore';
import { ruleExamples } from '../src/rules/ruleExamples';
import { expectDefined } from './helpers';

function adapter() {
  const files = new Map<string, string>([['Tasks.md', 'original Markdown']]);
  const read = async (path: string) => {
    const value = files.get(path);
    if (value === undefined) throw Error('Missing file');
    return value;
  };
  const port = {
    list: async (folder: string) => ({
      files: [...files.keys()].filter((p) => p.startsWith(`${folder}/`)),
      folders: [],
    }),
    exists: async (path: string) => files.has(path),
    read: vi.fn(read),
    copy: vi.fn(async (source: string, destination: string) => {
      if (files.has(destination)) throw Error('Destination exists');
      files.set(destination, await read(source));
    }),
    rename: vi.fn(async (source: string, destination: string) => {
      if (files.has(destination)) throw Error('Destination exists');
      files.set(destination, await read(source));
      files.delete(source);
    }),
    trashLocal: vi.fn(async (path: string) => {
      files.set(`.trash/${String(files.size)}`, await read(path));
      files.delete(path);
    }),
    write: vi.fn(async (path: string, value: string) => {
      files.set(path, value);
    }),
    process: vi.fn(async (path: string, update: (previous: string) => string) => {
      const next = update(await read(path));
      files.set(path, next);
      return next;
    }),
  };
  return { files, port };
}

describe('Rule settings storage authority', () => {
  const directory = '.custom/plugins/abyss-tasks';
  const legacy = `${directory}/automation.json`;
  const canonical = `${directory}/rules.json`;
  const recovery = `${directory}/automation.json.migrating`;
  const entry = {
    definition: { ...expectDefined(ruleExamples[0]), groupId: 'reading' },
    enabled: true,
    revision: 3,
    runCount: 15,
    pendingArchive: { token: 't', source: 'Tasks.md', line: 12, destination: 'Archive.md' },
    extension: { history: [2, 4] },
  };
  const contents = {
    version: 1,
    groups: [{ id: 'reading', name: 'Books', color: 'green' }],
    rules: [entry, { ...entry, definition: { ...entry.definition, id: 'second' }, runCount: 1 }],
    vendor: { keep: true },
  };
  const bytes = `${JSON.stringify(contents, null, 3)}\r\n`;

  it.each([false, true])(
    'normalizes the exact directory entry (case insensitive=%s)',
    async (insensitive) => {
      const { files, port } = adapter();
      const old = `${directory}/rules.JSON`;
      files.set(old, bytes);
      if (insensitive)
        port.exists = async (path) =>
          [...files.keys()].some((p) => p.toLowerCase() === path.toLowerCase());
      const storage = new ObsidianRuleStorage(port, directory);
      expect(await storage.read()).toBe(bytes);
      expect(files.has(old)).toBe(false);
      expect(files.get(canonical)).toBe(bytes);
      expect(await new ObsidianRuleStorage(port, directory).read()).toBe(bytes);
      expect(port.rename).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps distinct rules files when their contents differ', async () => {
    const { files, port } = adapter();
    const old = `${directory}/rules.JSON`;
    files.set(old, bytes);
    files.set(canonical, '{}');
    await expect(new ObsidianRuleStorage(port, directory).read()).rejects.toThrow(/differ/u);
    expect(files.get(old)).toBe(bytes);
    expect(files.get(canonical)).toBe('{}');
  });

  it('moves an installed configuration byte-for-byte, including counts, archive markers, extensions and order', async () => {
    const { files, port } = adapter();
    files.set(legacy, bytes);
    const open = () => new RulesStore(new ObsidianRuleStorage(port, directory), () => []);
    const store = open();
    await Promise.all([store.load(), open().load()]);
    expect(store.state).toMatchObject({ ...contents, ready: true });
    expect(files.get(canonical)).toBe(bytes);
    expect(files.has(legacy)).toBe(false);
    await store.recordFixes(new Map([['second', 1]]));
    const reopened = open();
    await reopened.load();
    expect(reopened.state.rules.map((r) => r.runCount)).toEqual([15, 2]);
    expect(reopened.state.rules[0]).toMatchObject(entry);
    expect(files.has(legacy)).toBe(false);
  });

  it('keeps divergent copies for inspection and can retry when the legacy copy is moved aside', async () => {
    const { files, port } = adapter();
    const changed = bytes.replace('Books', 'Fiction');
    files.set(legacy, bytes);
    files.set(canonical, changed);
    const store = new RulesStore(new ObsidianRuleStorage(port, directory), () => []);
    await expect(store.load()).rejects.toThrow(
      /automation\.json.*rules\.json|rules\.json.*automation\.json/u,
    );
    expect(store.state.ready).toBe(false);
    expect(files.get(legacy)).toBe(bytes);
    expect(files.get(canonical)).toBe(changed);
    files.delete(legacy);
    await store.retry();
    expect(store.state.groups[0]?.name).toBe('Fiction');
  });

  it('retains the original until the new copy is verified and retries after a cleanup failure', async () => {
    const { files, port } = adapter();
    files.set(legacy, bytes);
    const store = new RulesStore(new ObsidianRuleStorage(port, directory), () => []);
    port.copy.mockRejectedValueOnce(Error('Disk full'));
    await expect(store.load()).rejects.toThrow(/disk full/iu);
    expect(files.has(canonical)).toBe(false);
    expect(files.get(legacy)).toBe(bytes);
    port.rename.mockRejectedValueOnce(Error('Read-only'));
    await expect(store.retry()).rejects.toThrow(/read-only/iu);
    expect(store.state.ready).toBe(false);
    expect(files.get(canonical)).toBe(bytes);
    expect(files.get(legacy)).toBe(bytes);
    port.rename.mockResolvedValueOnce(undefined);
    await expect(store.retry()).rejects.toThrow(/automation\.json/u);
    expect(store.state.ready).toBe(false);
    await store.retry();
    expect(store.state).toMatchObject({ ...contents, ready: true });
    expect(files.has(legacy)).toBe(false);
  });

  it('preserves both copies if the legacy bytes change during migration', async () => {
    const { files, port } = adapter();
    files.set(legacy, bytes);
    const edited = bytes.replace('Books', 'Other books');
    port.copy.mockImplementationOnce(async (from, to) => {
      files.set(to, await port.read(from));
      files.set(legacy, edited);
    });
    const store = new RulesStore(new ObsidianRuleStorage(port, directory), () => []);
    await expect(store.load()).rejects.toThrow();
    expect(store.state.ready).toBe(false);
    expect(files.get(legacy)).toBe(edited);
    expect(files.get(canonical)).toBe(bytes);
  });

  it('keeps a legacy edit made just as the host moves the source, also after an interrupted move', async () => {
    const { files, port } = adapter();
    const edited = bytes.replace('Books', 'Synced before rename');
    files.set(legacy, bytes);
    port.rename.mockImplementationOnce(async (from, to) => {
      files.set(to, edited);
      files.delete(from);
      throw Error('Host closed after renaming');
    });
    const open = () => new RulesStore(new ObsidianRuleStorage(port, directory), () => []);
    await expect(open().load()).rejects.toThrow();
    expect(files.get(recovery)).toBe(edited);
    const reopened = open();
    await expect(reopened.load()).rejects.toThrow(/automation\.json.*rules\.json/u);
    expect(reopened.state.ready).toBe(false);
    expect(files.get(canonical)).toBe(bytes);
    expect(files.get(legacy)).toBe(edited);
    files.delete(legacy);
    await reopened.retry();
    expect(reopened.state.ready).toBe(true);
  });

  it('retains a concurrently created canonical file without replacing it', async () => {
    const { files, port } = adapter();
    const edited = bytes.replace('Books', 'Canonical from another device');
    files.set(legacy, bytes);
    port.copy.mockImplementationOnce(async (_source, destination) => {
      files.set(destination, edited);
      throw Error('Destination exists');
    });
    const store = new RulesStore(new ObsidianRuleStorage(port, directory), () => []);
    await expect(store.load()).rejects.toThrow(/automation\.json.*rules\.json/u);
    expect(files.get(canonical)).toBe(edited);
    expect(files.get(legacy)).toBe(bytes);
  });

  it('leaves a new legacy file and changed recovery bytes available during cleanup', async () => {
    const { files, port } = adapter();
    const replacement = bytes.replace('Books', 'New legacy');
    const lastEdit = bytes.replace('Books', 'Late recovery edit');
    files.set(legacy, bytes);
    const trash = expectDefined(port.trashLocal.getMockImplementation());
    port.trashLocal.mockImplementationOnce(async (path) => {
      files.set(legacy, replacement);
      files.set(path, lastEdit);
      await trash(path);
    });
    const store = new RulesStore(new ObsidianRuleStorage(port, directory), () => []);
    await expect(store.load()).rejects.toThrow(/automation\.json.*rules\.json/u);
    expect(files.get(canonical)).toBe(bytes);
    expect(files.get(legacy)).toBe(replacement);
    expect(
      [...files].filter(([path]) => path.startsWith('.trash/')).map(([, value]) => value),
    ).toEqual([lastEdit]);
  });

  it.each(['{broken', '{"version":15}', '{"version":1,"rules":[{"unknown":true}],"groups":[]}'])(
    'keeps unreadable or newer legacy configurations available under the original filename',
    async (raw) => {
      const { files, port } = adapter();
      files.set(legacy, raw);
      const store = new RulesStore(new ObsidianRuleStorage(port, directory), () => []);
      await expect(store.load()).rejects.toThrow();
      expect(store.state.ready).toBe(false);
      expect(files.get(legacy)).toBe(raw);
      expect(files.has(canonical)).toBe(false);
    },
  );

  it('refuses a new save if synchronization reintroduces divergent legacy bytes', async () => {
    const { files, port } = adapter();
    files.set(canonical, bytes);
    const store = new RulesStore(new ObsidianRuleStorage(port, directory), () => []);
    await store.load();
    const edited = bytes.replace('Books', 'Fiction');
    files.set(legacy, edited);
    await expect(store.recordFixes(new Map([['second', 1]]))).rejects.toThrow();
    expect(files.get(legacy)).toBe(edited);
    expect(files.get(canonical)).toBe(bytes);
    files.delete(legacy);
    await store.retry();
    expect(JSON.parse(expectDefined(files.get(canonical)))).toMatchObject({
      rules: [entry, { runCount: 2 }],
    });
  });

  it('serializes independent late increments from one retired plugin instance', async () => {
    const { port } = adapter();
    const storage = new ObsidianRuleStorage(port, '.obsidian/plugins/abyss-tasks');
    const store = new RulesStore(storage, () => []);
    await store.load();
    const rule = expectDefined(ruleExamples[0]);
    await store.addRule(rule);
    const increment = store.counterWriter();
    store.dispose();
    await Promise.all([increment(new Map([[rule.id, 1]])), increment(new Map([[rule.id, 1]]))]);
    const reopened = new RulesStore(storage, () => []);
    await reopened.load();
    expect(reopened.state.rules[0]?.runCount).toBe(2);
  });

  it('counts separate confirmed fixes from two plugin lifetimes even when they request identical bytes', async () => {
    const { port } = adapter();
    const store = () =>
      new RulesStore(new ObsidianRuleStorage(port, '.obsidian/plugins/abyss-tasks'), () => []);
    const first = store();
    const rule = expectDefined(ruleExamples[0]);
    await first.load();
    await first.addRule(rule);
    const late = first.counterWriter();
    first.dispose();
    const next = store();
    await next.load();
    const increment = new Map([[rule.id, 1]]);
    await late(increment);
    await next.recordFixes(increment);
    const readback = store();
    await readback.load();
    expect(next.state.rules[0]?.runCount).toBe(2);
    expect(readback.state.rules[0]?.runCount).toBe(2);
  });

  it('only writes rules.json under the configured plugin directory and checks exact prior bytes', async () => {
    const { files, port } = adapter();
    const storage = new ObsidianRuleStorage(port, '.custom/plugins/abyss-tasks');
    expect(await storage.read()).toBeNull();
    await storage.write(null, 'first');
    const target = canonical;
    expect([...files.keys()]).toEqual(['Tasks.md', target]);
    files.set(target, 'changed elsewhere');
    await expect(storage.write('first', 'second')).rejects.toThrow(/changed/iu);
    expect(files.get(target)).toBe('changed elsewhere');
    expect(files.get('Tasks.md')).toBe('original Markdown');
    await storage.write('changed elsewhere', 'second');
    expect(await storage.read()).toBe('second');
    await storage.write('changed elsewhere', 'second');
    expect(port.write).toHaveBeenCalledTimes(1);
  });

  it('serializes competing creations from two store lifetimes sharing a vault adapter', async () => {
    const { files, port } = adapter();
    const first = new ObsidianRuleStorage(port, '.custom/plugins/abyss-tasks');
    const second = new ObsidianRuleStorage(port, '.custom/plugins/abyss-tasks');
    const requests = await Promise.allSettled([
      first.write(null, 'one'),
      second.write(null, 'two'),
    ]);
    expect(requests.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(files.get(canonical)).toBe('one');
    expect(port.write).toHaveBeenCalledTimes(1);
  });
});
