import { afterEach, expect, it, vi } from 'vitest';
import { RulesStore } from '../src/rules/RuleStore';
import { createRuleTaskWriter } from '../src/rules/RuleTaskWriter';
import { RulesRuntime } from '../src/rules/RulesRuntime';
import { ruleExamples } from '../src/rules/ruleExamples';
import { exampleRuleStatuses, type RuleDefinition } from '../src/rules/ruleSchema';
import { validateRule } from '../src/rules/ruleValidation';
import { runRuleWork } from '../src/rules/ruleWork';
import { expectDefined } from './helpers';
import { publicApiHarness } from './support/publicApiHarness';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const stop of cleanup.splice(0).reverse()) stop();
});
const path = 'a.md';
const archive = 'tasks/archive.md';
async function fixture(
  markdown: string,
  initialRules: string | null = null,
  files: Record<string, string> = {},
) {
  const h = await publicApiHarness(
    { [path]: markdown, [archive]: '# Archive\n', ...files },
    {
      provision: true,
      index: { excludePath: (p) => p === archive, excludeSource: (s) => s.filePath === archive },
    },
  );
  let bytes = initialRules;
  const store = new RulesStore(
    {
      read: async () => bytes,
      write: async (_previous, next) => {
        bytes = next;
      },
    },
    validateRule,
  );
  const native = createRuleTaskWriter(h.service);
  const write = vi.fn(native);
  const runtime = new RulesRuntime({
    ...h.index.ruleSources(),
    store,
    write,
    settled: (p) => h.reads.coverage({ path: p }).type === 'ok',
    ready: () => true,
    complete: () => h.reads.coverage().type === 'ok',
    resolve: () => undefined,
    statuses: () => exampleRuleStatuses,
    today: () => '2026-12-10',
    yield: async () => {},
    compute: async (mode, input) => runRuleWork(mode, input),
    id: () => crypto.randomUUID(),
    report: () => {},
  });
  const sub = h.reads.subscribe((e) => {
    if (e.type === 'accepted') runtime.accepted(e.change);
    if (e.type === 'health') runtime.sourceHealth(e.change.filePath, e.change.phase);
  });
  cleanup.push(() => {
    sub.unsubscribe();
    runtime.dispose();
    store.dispose();
    h.dispose();
  });
  h.reads.activateOccurrences();
  await store.load();
  return {
    h,
    bytes: () => bytes,
    native,
    write,
    store,
    runtime,
    enable: async (rule: RuleDefinition) => {
      const entry = await store.addRule(rule);
      await store.setEnabled(rule.id, entry.revision, true);
      await runtime.idle();
    },
  };
}

it('rechecks the match when another editor changes the same file after an ordered action', async () => {
  const f = await fixture('- [ ] Draft');
  f.write.mockImplementationOnce(async (...args) => {
    const result = await f.native(...args);
    await f.h.external(path, (await f.h.read(path)).replace('Draft', 'Other'));
    return result;
  });
  await f.enable({
    id: 'draft',
    name: 'Draft',
    when: {
      id: 'w',
      kind: 'group',
      match: 'all',
      children: [{ id: 'p', kind: 'predicate', field: 'title', op: 'equals', value: 'Draft' }],
    },
    then: [
      { id: 'a', kind: 'addTag', value: '#seen' },
      { id: 'b', kind: 'setPriority', value: 'A' },
    ],
  });
  expect(await f.h.read(path)).toBe('- [ ] Other #seen');
  expect(f.store.state.rules[0]?.runCount).toBe(1);
});

it.each(['description', 'comment', 'descendant status'] as const)(
  'keeps the physical child for %s after an earlier action moves its Markdown',
  async (operation) => {
    const field = operation === 'comment' ? 'comment' : 'description';
    const prefix = field === 'comment' ? '- 2026-07-14:' : '- >';
    const source = [
      '- [ ] Parent',
      '  - > draft',
      '  - [ ] Bystander',
      `    ${prefix} duplicate`,
      '  - [ ] Eligible #pick',
      `    ${prefix} duplicate`,
    ];
    const f = await fixture(source.join('\n'));
    await f.enable({
      id: 'moved-child',
      name: 'Update the eligible child',
      when: {
        id: 'all',
        kind: 'group',
        match: 'all',
        children: [
          {
            id: 'parent-text',
            kind: 'predicate',
            field: 'description',
            op: 'contains',
            value: 'draft',
          },
          {
            id: 'child',
            kind: 'related',
            relation: 'children',
            quantifier: 'any',
            where: {
              id: 'eligible',
              kind: 'group',
              match: 'all',
              children: [
                {
                  id: 'name',
                  kind: 'predicate',
                  field: 'title',
                  op: 'contains',
                  value: 'Eligible',
                },
                { id: 'child-text', kind: 'predicate', field, op: 'contains', value: 'duplicate' },
              ],
            },
          },
        ],
      },
      then: [
        { id: 'expand', kind: 'replace', conditionId: 'parent-text', value: 'one\ntwo\nthree' },
        operation === 'descendant status'
          ? {
              id: 'finish',
              kind: 'setStatus',
              target: 'descendants',
              value: { defaultFor: 'done' },
            }
          : { id: 'replace', kind: 'replace', conditionId: 'child-text', value: 'only eligible' },
      ],
    });
    const output = await f.h.read(path);
    expect(output).toContain('  - > one\n  - > two\n  - > three');
    if (operation === 'descendant status') {
      expect(output).toContain('[x] Bystander');
      expect(output).toContain('[x] Eligible');
    } else {
      expect(output).toContain(`Bystander\n    ${prefix} duplicate`);
      expect(output).toContain(`Eligible #pick\n    ${prefix} only eligible`);
    }
    expect(f.runtime.status.report.issues).toEqual([]);
    expect(f.store.state.rules[0]?.runCount).toBe(operation === 'descendant status' ? 3 : 2);
    expect((await f.runtime.runAll()).changed).toBe(0);
  },
);

it('keeps all five identical matching comments when their own task’s description moves them', async () => {
  const initial = [
    '- [ ] Parent',
    '  - > draft',
    '  - 2026-07-14: keep',
    ...Array<string>(5).fill('  - 2026-07-15: ticket'),
  ].join('\n');
  const f = await fixture(initial);
  await f.enable({
    id: 'moved-comments',
    name: 'Update tickets',
    when: {
      id: 'all',
      kind: 'group',
      match: 'all',
      children: [
        { id: 'body', kind: 'predicate', field: 'description', op: 'contains', value: 'draft' },
        { id: 'comment', kind: 'predicate', field: 'comment', op: 'contains', value: 'ticket' },
      ],
    },
    then: [
      { id: 'expand', kind: 'replace', conditionId: 'body', value: 'one\ntwo' },
      { id: 'edit', kind: 'replace', conditionId: 'comment', value: 'checked' },
    ],
  });
  expect(await f.h.read(path)).toBe(
    initial.replace('draft', 'one\n  - > two').replaceAll('ticket', 'checked'),
  );
  expect(f.store.state.rules[0]?.runCount).toBe(1);
});

it.each(['removed', 'replaced', 'restored'] as const)(
  'drops a planned child after it was %s at the same address during a write',
  async (change) => {
    const child = '\n  - [ ] Eligible\n    - > duplicate';
    const f = await fixture(`- [ ] Parent\n  - > draft${child}`);
    f.write.mockImplementationOnce(async (...args) => {
      const result = await f.native(...args);
      const committed = await f.h.read(path);
      await f.h.external(path, committed.replace(child, ''));
      if (change !== 'removed')
        await f.h.external(
          path,
          change === 'restored' ? committed : committed.replace('Eligible', 'Another'),
        );
      return result;
    });
    await f.enable({
      id: 'removed-child',
      name: 'Update eligible child',
      when: {
        id: 'all',
        kind: 'group',
        match: 'all',
        children: [
          { id: 'parent', kind: 'predicate', field: 'description', op: 'contains', value: 'draft' },
          {
            id: 'related',
            kind: 'related',
            relation: 'children',
            quantifier: 'any',
            where: {
              id: 'sub',
              kind: 'predicate',
              field: 'description',
              op: 'contains',
              value: 'duplicate',
            },
          },
        ],
      },
      then: [
        { id: 'parent-edit', kind: 'replace', conditionId: 'parent', value: 'ready' },
        { id: 'child-edit', kind: 'replace', conditionId: 'sub', value: 'changed child' },
      ],
    });
    const output = await f.h.read(path);
    expect(output).toContain('- > ready');
    expect(output).not.toContain('changed child');
    expect(f.store.state.rules[0]?.runCount).toBe(1);
  },
);

it.each([false, true])(
  'archives each adjacent occurrence once when duplicate titles are %s',
  async (duplicates) => {
    const tasks = Array.from({ length: 6 }, (_, i) => {
      const name = duplicates ? `Copy #group${i}` : String(i);
      return `- [x] ${name} #archive`;
    });
    const f = await fixture(`${tasks.join('\n')}\n`);
    await f.enable(expectDefined(ruleExamples[12]));
    expect((await f.h.read(path)).trim()).toBe('');
    expect(
      (await f.h.read(archive))
        .split('\n')
        .filter((l) => l.startsWith('- [x]'))
        .sort((a, b) => a.localeCompare(b)),
    ).toEqual([...tasks].sort((a, b) => a.localeCompare(b)));
    expect(f.store.state.rules[0]?.runCount).toBe(tasks.length);
    expect((await f.runtime.runAll()).changed).toBe(0);
  },
);

it('preserves canonical ambiguity for byte-identical archive sources', async () => {
  const markdown = '- [x] Copy #archive\n'.repeat(6);
  const f = await fixture(markdown);
  await f.enable(expectDefined(ruleExamples[12]));
  expect(await f.h.read(path)).toBe(markdown);
  expect(await f.h.read(archive)).toBe('# Archive\n');
  expect(f.store.state.rules[0]?.runCount).toBe(0);
});

it('holds legacy unwitnessed archive sources until inspection across a cold start', async () => {
  const definition = expectDefined(ruleExamples[12]);
  const first = {
    definition,
    revision: 1,
    enabled: false,
    runCount: 0,
    pendingArchive: { token: 'interrupted', source: path, line: 0, destination: archive },
  };
  const second = {
    definition: { ...definition, id: 'another-archive' },
    revision: 1,
    enabled: true,
    runCount: 0,
  };
  const row = '- [x] Copy #archive\n';
  const f = await fixture(
    `# A line inserted by sync\n${row}`,
    JSON.stringify({
      version: 1,
      groups: [],
      rules: [first, second],
    }),
    { [archive]: `# Archive\n${row}`, 'another.md': '- [x] Independent #archive\n' },
  );
  await f.runtime.runAll();
  expect(await f.h.read(path)).toBe(`# A line inserted by sync\n${row}`);
  expect(await f.h.read('another.md')).toBe('- [x] Independent #archive\n');
  expect((await f.h.read(archive)).split(row)).toHaveLength(2);
  expect(f.store.state.rules.map((r) => r.runCount)).toEqual([0, 0]);
  expect((await f.runtime.runAll()).changed).toBe(0);
  await expect(f.store.removeRule(definition.id, 1)).rejects.toThrow(/archive/iu);
  await f.h.external(path, '# Archive copy inspected\n');
  await f.runtime.resumeArchive(definition.id, 'interrupted', 1);
  await f.store.removeRule(definition.id, 1);
  expect((await f.h.read(archive)).split(row)).toHaveLength(2);
});

it.each(['renamed', 'missing'] as const)(
  'uses the interrupted native archive witness after the source is %s offline',
  async (location) => {
    const definition = expectDefined(ruleExamples[12]);
    const source = '- [x] Copy #archive\n\t- [ ] Keep this subtree\n';
    const independent = '- [x] Copy #archive\n\t- [ ] Distinct subtree\n';
    const initial = await fixture(source);
    let current = true;
    const process = initial.h.app.vault.process.bind(initial.h.app.vault);
    vi.spyOn(initial.h.app.vault, 'process').mockImplementation(async (file, callback) => {
      if (file.path === path) current = false;
      return process(file, callback);
    });
    initial.write.mockImplementation(async (...[intent, ref, comment, guard, journal]) =>
      initial.native(intent, ref, comment, () => guard() && current, journal),
    );
    await initial.enable(definition);
    const bytes = expectDefined(initial.bytes());
    const marker = expectDefined(initial.store.state.rules[0]?.pendingArchive);
    expect(await initial.h.read(path)).toBe(source);
    const copied = await initial.h.read(archive);
    expect(copied).toContain(source);
    expect(bytes).not.toContain('Keep this subtree');
    initial.runtime.dispose();
    initial.store.dispose();
    const relocated = 'renamed.md';
    const f = await fixture('# Old path reused\n', bytes, {
      ...(location === 'renamed' && { [relocated]: source }),
      'unrelated.md': independent,
      [archive]: copied,
    });
    await f.enable({ ...definition, id: 'another-archive' });
    if (location === 'renamed') {
      expect(await f.h.read(relocated)).toBe(source);
      expect(await f.h.read('unrelated.md')).toBe('');
      expect(await f.h.read(archive)).toBe(copied + independent);
    } else {
      expect(await f.h.read('unrelated.md')).toBe(independent);
      expect(await f.h.read(archive)).toBe(copied);
    }
    expect(f.store.state.rules.map((r) => r.runCount)).toEqual([0, location === 'renamed' ? 1 : 0]);
    expect((await f.runtime.runAll()).changed).toBe(0);
    expect(marker.sourceDigest).toMatch(/^[0-9a-f]{64}$/u);
  },
);
it('rechecks collateral conditions on another root in the edited file', async () => {
  const f = await fixture('- [ ] Plan 🆔 plan\n- [ ] Work ⛔ plan');
  f.write.mockImplementationOnce(async (...args) => {
    const result = await f.native(...args);
    await f.h.external(path, (await f.h.read(path)).replace('Plan', 'Other'));
    return result;
  });
  await f.enable({
    id: 'dependent',
    name: 'Dependent',
    when: {
      id: 'w',
      kind: 'group',
      match: 'all',
      children: [
        {
          id: 'blocker',
          kind: 'related',
          relation: 'blockers',
          quantifier: 'any',
          where: { id: 'p', kind: 'predicate', field: 'title', op: 'equals', value: 'Plan' },
        },
      ],
    },
    then: [
      { id: 'a', kind: 'addTag', value: '#seen' },
      { id: 'b', kind: 'setPriority', value: 'A' },
    ],
  });
  expect(await f.h.read(path)).toContain('#seen');
  expect(await f.h.read(path)).not.toContain('🔺');
});

it.each(['setStatus', 'startTimer'] as const)(
  'continues ordered actions using the exact %s transaction',
  async (kind) => {
    const f = await fixture('- [ ] Draft');
    await f.enable({
      id: 'once',
      name: 'Once',
      when: {
        id: 'w',
        kind: 'group',
        match: 'all',
        children: [
          kind === 'setStatus'
            ? { id: 'p', kind: 'predicate', field: 'status', op: 'equals', value: ' ' }
            : { id: 'p', kind: 'predicate', field: 'running', op: 'equals', value: false },
        ],
      },
      then: [
        kind === 'setStatus' ? { id: 'a', kind, target: 'self', value: 'x' } : { id: 'a', kind },
        { id: 'b', kind: 'setPriority', value: 'A' },
      ],
    });
    expect(await f.h.read(path)).toContain('🔺');
    expect(f.store.state.rules[0]?.runCount).toBe(1);
  },
);
