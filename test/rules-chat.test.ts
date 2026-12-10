import { MockLanguageModelV4 } from 'ai/test';
import { expect, it, vi } from 'vitest';
import { RuleChatSession } from '../src/ai/rules/RuleChatSession';
import { RulesStore } from '../src/rules/RuleStore';
import { ruleExamples } from '../src/rules/ruleExamples';
import { previewRule } from '../src/rules/rulePreview';
import { exampleRuleStatuses, type RuleDefinition } from '../src/rules/ruleSchema';
import { validateRule } from '../src/rules/ruleValidation';
import { runRuleWork } from '../src/rules/ruleWork';
import { expectDefined } from './helpers';

type Reply = Awaited<ReturnType<MockLanguageModelV4['doGenerate']>>;
const call = (name: string, args: unknown): Reply => ({
  content: [
    {
      type: 'tool-call',
      toolCallId: crypto.randomUUID(),
      toolName: name,
      input: JSON.stringify(args),
    },
  ],
  finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
  usage: {
    inputTokens: { total: 8, noCache: 8, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 8, text: 8, reasoning: 0 },
  },
  warnings: [],
});
async function harness(available = true) {
  const editor = Symbol('open rule');
  let bytes: string | null = null;
  const store = new RulesStore(
    {
      read: async () => bytes,
      write: async (_, next) => {
        bytes = next;
      },
    },
    validateRule,
  );
  await store.load();
  const scripts: Array<() => Reply | Promise<Reply>> = [];
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      const next = scripts.shift();
      if (next === undefined) throw Error('Missing model script');
      return await next();
    },
  });
  const applied = vi.fn<(id: string) => void>();
  const preview = vi.fn(async (rule: RuleDefinition, signal: AbortSignal) =>
    previewRule(
      rule,
      {
        today: '2026-12-10',
        statuses: exampleRuleStatuses,
        compute: async (mode, input) => runRuleWork(mode, input),
      },
      signal,
    ),
  );
  const chat = new RuleChatSession(
    {
      store,
      editor,
      statuses: () => exampleRuleStatuses,
      model: () => model,
      available: () => available,
      id: () => 'new-rule',
      preview,
    },
    applied,
  );
  return { store, chat, scripts, applied, preview, model, editor, bytes: () => bytes };
}
it('dry-runs a provider draft before creating it disabled and keeps chat out of automation.json', async () => {
  const h = await harness(),
    base = expectDefined(ruleExamples[4]);
  h.scripts.push(
    () =>
      call('check_rule', {
        patch: JSON.stringify({ name: base.name, when: base.when, then: base.then }),
      }),
    () =>
      call('apply_rule', {
        token: 'checked-1',
        explanation: 'Completed parents close their descendants.',
      }),
  );
  await h.chat.send('Please create the family rule.');
  expect(h.preview).toHaveBeenCalledTimes(1);
  expect(h.store.state.rules[0]).toMatchObject({
    enabled: false,
    definition: { id: 'new-rule', name: base.name },
  });
  expect(h.applied).toHaveBeenCalledWith('new-rule');
  expect(h.chat.state.messages.slice(-1)[0]?.text).toContain('descendants');
  expect(h.bytes()).not.toContain('Please create');
  h.chat.dispose();
});
it('appends an action to the attached revision without replacing earlier conditions or steps', async () => {
  const h = await harness(),
    base = expectDefined(ruleExamples[0]);
  await h.store.addRule(base);
  h.chat.attach(base.id);
  h.scripts.push(
    () =>
      call('check_rule', {
        patch: JSON.stringify({ appendActions: [{ id: 'p', kind: 'setPriority', value: 'A' }] }),
      }),
    () => call('apply_rule', { token: 'checked-1', explanation: 'Also sets highest priority.' }),
  );
  await h.chat.send('Add the highest priority as well.');
  expect(h.store.state.rules[0]?.definition.when).toEqual(base.when);
  expect(h.store.state.rules[0]?.definition.then).toHaveLength(2);
  h.chat.dispose();
});
it('detaching during a provider request drops context and prevents a late apply', async () => {
  const h = await harness(),
    base = expectDefined(ruleExamples[0]);
  await h.store.addRule(base);
  h.chat.attach(base.id);
  let release!: () => void, entered!: () => void;
  const waiting = new Promise<void>((r) => {
      entered = r;
    }),
    barrier = new Promise<void>((r) => {
      release = r;
    });
  h.scripts.push(
    () => call('check_rule', { patch: JSON.stringify({ name: 'Changed' }) }),
    async () => {
      entered();
      await barrier;
      return call('apply_rule', { token: 'checked-1', explanation: 'Updated' });
    },
  );
  const pending = h.chat.send('Change the name');
  await waiting;
  h.chat.attach(undefined);
  release();
  await pending;
  expect(h.store.state.rules[0]?.definition.name).toBe(base.name);
  expect(h.chat.state.messages).toEqual([]);
  expect(h.applied).not.toHaveBeenCalled();
  h.chat.dispose();
});
it('reset discards the session and a stale or unvalidated token cannot write', async () => {
  const h = await harness();
  h.scripts.push(
    () => call('apply_rule', { token: 'guess', explanation: 'Done' }),
    () => call('reply', { text: 'I need a condition first.' }),
  );
  await h.chat.send('Create');
  expect(h.store.state.rules).toEqual([]);
  expect(h.chat.state.messages.slice(-1)[0]?.text).toContain('condition');
  h.chat.reset();
  expect(h.chat.state.messages).toEqual([]);
  h.chat.dispose();
});

it('keeps unattached rules and detached history out of the model payload', async () => {
  const h = await harness(),
    base = expectDefined(ruleExamples[0]);
  await h.store.addRule({ ...base, name: 'Private attached rule' });
  await h.store.addRule({ ...base, id: 'another', name: 'Unrelated vault rule' });
  h.chat.attach(base.id);
  h.scripts.push(() => call('reply', { text: 'Attached answer' }));
  await h.chat.send('Private attached question');
  const first = JSON.stringify(h.model.doGenerateCalls[0]?.prompt);
  expect(first).toContain('Private attached rule');
  expect(first).not.toContain('Unrelated vault rule');
  h.chat.attach(undefined);
  h.scripts.push(() => call('reply', { text: 'Fresh answer' }));
  await h.chat.send('Fresh question');
  const second = JSON.stringify(h.model.doGenerateCalls[1]?.prompt);
  expect(second).toContain('Fresh question');
  for (const previous of ['Private attached', 'Unrelated vault rule', 'Attached answer'])
    expect(second).not.toContain(previous);
  expect(h.model.doGenerateCalls[1]?.tools?.map((t) => t.name).sort()).toEqual([
    'apply_rule',
    'check_rule',
    'lookup',
    'reply',
  ]);
  h.chat.dispose();
});

it('validates malformed proposals and never applies their token', async () => {
  const h = await harness();
  h.scripts.push(
    () => call('check_rule', { patch: '{"then":[{"kind":"shell"}]}' }),
    () => call('apply_rule', { token: 'checked-1', explanation: 'invalid' }),
    () => call('reply', { text: 'Choose a supported action.' }),
  );
  await h.chat.send('Create a rule');
  expect(h.preview).not.toHaveBeenCalled();
  expect(h.store.state.rules).toEqual([]);
  expect(JSON.stringify(h.model.doGenerateCalls[1]?.prompt)).toContain('errors');
  h.chat.dispose();
});

it('preserves a concurrent manual edit between validation and apply', async () => {
  const h = await harness(),
    base = expectDefined(ruleExamples[0]);
  const stored = await h.store.addRule(base);
  h.chat.attach(base.id);
  h.scripts.push(
    () => call('check_rule', { patch: JSON.stringify({ name: 'Provider edit' }) }),
    async () => {
      await h.store.editRule({ ...base, name: 'Manual edit' }, stored.revision);
      return call('apply_rule', { token: 'checked-1', explanation: 'Updated' });
    },
    () => call('reply', { text: 'The rule changed while editing.' }),
  );
  await h.chat.send('Rename the rule');
  expect(h.store.state.rules[0]?.definition.name).toBe('Manual edit');
  expect(h.applied).not.toHaveBeenCalled();
  expect(JSON.stringify(h.model.doGenerateCalls[2]?.prompt)).toContain('has changed');
  h.chat.dispose();
});

it('reports a missing provider without contacting a model', async () => {
  const h = await harness(false);
  await h.chat.send('Create');
  expect(h.chat.state.error).toContain('Connect an AI provider');
  expect(h.model.doGenerateCalls).toHaveLength(0);
  h.chat.dispose();
});

it('looks up a large attached rule on demand and edits one node by ID', async () => {
  const h = await harness(),
    base = expectDefined(ruleExamples[0]);
  const privateValue = `Only on demand ${'x'.repeat(3500)}`;
  const large: RuleDefinition = {
    ...base,
    when: {
      ...base.when,
      children: [
        {
          id: 'private',
          kind: 'predicate',
          field: 'description',
          op: 'contains',
          value: privateValue,
        },
        {
          id: 'selected',
          kind: 'predicate',
          field: 'title',
          op: 'contains',
          value: 'Expense voucher',
        },
        ...base.when.children,
      ],
    },
    description: 'detail'.repeat(360),
  };
  await h.store.addRule(large);
  h.chat.attach(base.id);
  h.scripts.push(
    () => call('lookup', { name: 'attached', id: 'selected' }),
    () =>
      call('check_rule', {
        patch: JSON.stringify({
          replaceNodes: [
            { id: 'selected', kind: 'predicate', field: 'title', op: 'contains', value: 'Invoice' },
          ],
        }),
      }),
    () => call('apply_rule', { token: 'checked-1', explanation: 'Now matches invoices.' }),
  );
  await h.chat.send('Change the title condition to Invoice');
  const initial = JSON.stringify(h.model.doGenerateCalls[0]?.prompt);
  expect(initial).not.toContain('Only on demand');
  expect(initial).toContain('selected');
  expect(JSON.stringify(h.model.doGenerateCalls[1]?.prompt)).toContain('Expense voucher');
  expect(h.store.state.rules[0]?.definition.when.children[1]).toMatchObject({
    id: 'selected',
    value: 'Invoice',
  });
  expect(h.store.state.rules[0]?.definition.when.children[0]).toEqual(large.when.children[0]);
  h.chat.dispose();
});

it.each([true, false])(
  'respects manual editor ownership while applying a checked edit (same view %s)',
  async (sameView) => {
    const h = await harness(),
      base = expectDefined(ruleExamples[0]);
    const first = await h.store.addRule(base),
      active = await h.store.setEnabled(base.id, first.revision, true);
    const owner = sameView ? h.editor : Symbol('another pane');
    const draft = await h.store.editRule(
      { ...base, then: [...base.then, { id: 'manual', kind: 'addTag', value: '#manual' }] },
      active.revision,
      owner,
    );
    expect(draft.enabled).toBe(false);
    h.chat.attach(base.id);
    h.scripts.push(
      () =>
        call('check_rule', {
          patch: JSON.stringify({
            appendActions: [{ id: 'assistant', kind: 'addTag', value: '#assisted' }],
          }),
        }),
      () => call('apply_rule', { token: 'checked-1', explanation: 'Also adds assisted.' }),
      () => call('reply', { text: 'The other editor holds the rule.' }),
    );
    await h.chat.send('Also tag with assisted.');
    expect(h.store.state.rules[0]?.definition.then.some((a) => a.id === 'assistant')).toBe(
      sameView,
    );
    expect(h.store.state.rules[0]?.enabled).toBe(false);
    await h.store.finishEditing(base.id, owner);
    expect(h.store.state.rules[0]?.enabled).toBe(true);
    h.chat.dispose();
  },
);

it('bounds large synthetic dry-run results in the provider tool response', async () => {
  const h = await harness(),
    base = expectDefined(ruleExamples[0]);
  const value = 'Long result '.repeat(280);
  h.scripts.push(
    () =>
      call('check_rule', {
        patch: JSON.stringify({
          name: 'Title',
          when: base.when,
          then: [{ id: 'set', kind: 'setText', field: 'title', value }],
        }),
      }),
    () => call('reply', { text: 'The sample title changes.' }),
  );
  await h.chat.send('Preview a long title without saving');
  const results = h.model.doGenerateCalls[1]?.prompt.filter((m) => m.role === 'tool');
  expect(JSON.stringify(results)).toContain('Long result');
  expect(JSON.stringify(results).length).toBeLessThan(1600);
  h.chat.dispose();
});
