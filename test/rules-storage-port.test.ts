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
    exists: async (path: string) => files.has(path),
    read,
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

  it('only writes automation.json under the configured plugin directory and checks exact prior bytes', async () => {
    const { files, port } = adapter();
    const storage = new ObsidianRuleStorage(port, '.custom/plugins/abyss-tasks');
    expect(await storage.read()).toBeNull();
    await storage.write(null, 'first');
    const target = '.custom/plugins/abyss-tasks/automation.json';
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
    expect(files.get('.custom/plugins/abyss-tasks/automation.json')).toBe('one');
    expect(port.write).toHaveBeenCalledTimes(1);
  });
});
