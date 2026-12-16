import { MockLanguageModelV4 } from 'ai/test';
import { expect, it, vi } from 'vitest';
import { RuleChatSession, RuleChatThread } from '../src/ai/rules/RuleChatSession';
import { RulesStore } from '../src/rules/RuleStore';
import { ruleExamples } from '../src/rules/ruleExamples';
import { previewRule } from '../src/rules/rulePreview';
import { exampleRuleStatuses, type RuleDefinition } from '../src/rules/ruleSchema';
import { validateRule } from '../src/rules/ruleValidation';
import { runRuleWork } from '../src/rules/ruleWork';
import { expectDefined } from './helpers';
import { configureCommandLocale } from './support/configureCommandLocale';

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
async function harness(available = true, thread?: RuleChatThread) {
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
    thread,
  );
  return { store, chat, scripts, applied, preview, model, editor, bytes: () => bytes };
}
it('localizes a retained provider failure when the Rules chat is read again', async () => {
  const h = await harness();
  h.scripts.push(() => {
    throw new Error('private provider details');
  });
  await h.chat.send('Review the rule');
  expect(h.chat.state.error).toContain('The provider request failed.');
  try {
    configureCommandLocale('ru');
    expect(h.chat.state.error).toContain('Запрос к провайдеру не выполнен.');
  } finally {
    configureCommandLocale('en');
  }
});
it('dry-runs a provider draft before creating it disabled and keeps chat out of rules.json', async () => {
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
it('appends an action to the attached revision and preserves its conditions, steps and icon', async () => {
  const h = await harness(),
    base = expectDefined(ruleExamples[0]);
  await h.store.addRule({ ...base, icon: 'book-open' });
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
  expect(h.store.state.rules[0]?.definition.icon).toBe('book-open');
  h.chat.dispose();
});
it.each([true, false])(
  'saves a date rule only if its sample converges (converges=%s)',
  async (converges) => {
    const h = await harness();
    const base = expectDefined(ruleExamples[0]);
    const copy = {
      id: 'copy',
      kind: 'setDate',
      field: converges ? 'scheduled' : 'start',
      mode: 'set',
      source: { source: 'task', field: 'start', offset: 1 },
    };
    const anchor = {
      id: 'anchor',
      kind: 'setDate',
      field: 'start',
      mode: 'set',
      source: { source: 'fixed', day: '2026-12-15' },
    };
    const then = converges ? [copy, anchor] : [copy];
    h.scripts.push(() =>
      call('check_rule', {
        patch: JSON.stringify({ name: 'Schedule', when: base.when, then }),
        save: 'Configured the dates.',
      }),
    );
    if (!converges) h.scripts.push(() => call('reply', { text: 'Finished checking the sample.' }));
    await h.chat.send('Create the scheduling rule.');
    const sample: unknown = await h.preview.mock.results[0]?.value;
    expect(sample).toMatchObject({
      firstPassOnly: true,
      stable: converges,
      ...(converges && { after: [{ scheduled: '2026-12-11', start: '2026-12-15' }] }),
    });
    expect(h.store.state.rules.map((entry) => entry.definition.then)).toEqual(
      converges ? [then] : [],
    );
    if (!converges) expect(h.chat.state.error).toMatch(/converge|stable/iu);
    h.chat.dispose();
  },
);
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
  h.chat.detach();
  release();
  await pending;
  expect(h.store.state.rules[0]?.definition.name).toBe(base.name);
  expect(h.chat.state.messages).toEqual([{ role: 'user', text: 'Change the name' }]);
  expect(h.applied).not.toHaveBeenCalled();
  expect(h.chat.state.stopped).toBe(true);
  h.chat.reset();
  expect(h.chat.state.stopped).toBe(false);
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
  expect(h.chat.state.error).toContain('Check the proposed rule');
  expect(h.chat.state.messages.map((m) => m.role)).toEqual(['user']);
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
  h.chat.detach();
  expect(h.chat.state.messages.map((m) => m.text)).toEqual([
    'Private attached question',
    'Attached answer',
  ]);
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

it('keeps the visible conversation and its follow-up while switching the attached rule', async () => {
  const h = await harness();
  const first = expectDefined(ruleExamples[0]),
    second = expectDefined(ruleExamples[1]);
  await h.store.addRule(first);
  await h.store.addRule(second);
  h.chat.attach(first.id);
  h.scripts.push(() => call('reply', { text: 'Use a condition on tags.' }));
  await h.chat.send('How do I filter work?');
  h.chat.attach(undefined);
  h.chat.attach(second.id);
  h.scripts.push(() => call('reply', { text: 'Yes, use the same condition here.' }));
  await h.chat.send('Can I use that here?');
  expect(h.chat.state.messages.map((m) => m.text)).toEqual([
    'How do I filter work?',
    'Use a condition on tags.',
    'Can I use that here?',
    'Yes, use the same condition here.',
  ]);
  const next = JSON.stringify(h.model.doGenerateCalls[1]?.prompt);
  expect(next).toContain('Use a condition on tags.');
  expect(next).toContain(second.name);
  expect(next).not.toContain(first.name);
  h.chat.dispose();
});

it('keeps the session and unsent prompt when the Rules surface remounts until New session', async () => {
  const memory = new RuleChatThread();
  const first = await harness(true, memory);
  first.scripts.push(() => call('reply', { text: 'Start with the due date.' }));
  await first.chat.send('How can I identify urgent work?');
  first.chat.setDraft('What about due today?');
  first.chat.dispose();
  const second = await harness(true, memory);
  expect(second.chat.state.messages.slice(-1)[0]?.text).toBe('Start with the due date.');
  expect(second.chat.state.draft).toBe('What about due today?');
  second.chat.reset();
  expect(second.chat.state.messages).toEqual([]);
  expect(second.chat.state.draft).toBe('');
  second.chat.dispose();
});

it('keeps older turns on screen while the provider receives bounded recent dialogue', async () => {
  const h = await harness();
  for (let i = 0; i < 9; i++) {
    h.scripts.push(() => call('reply', { text: `Answer #${i}` }));
    await h.chat.send(`Question #${i}`);
  }
  expect(h.chat.state.messages).toHaveLength(18);
  expect(JSON.stringify(h.model.doGenerateCalls.slice(-1)[0]?.prompt)).not.toContain('Question #0');
  expect(h.chat.state.messages[0]?.text).toBe('Question #0');
  h.chat.dispose();
});

it('preserves long answers on screen and bounds the model context on the next turn', async () => {
  const h = await harness();
  const text = `${'Explanation '.repeat(1800)}private trailing detail`;
  h.scripts.push(() => call('reply', { text }));
  await h.chat.send('Explain my rule.');
  expect(h.chat.state.messages[1]?.text).toBe(text);
  h.scripts.push(() => call('reply', { text: 'Yes.' }));
  await h.chat.send('Can I use a tag too?');
  const next = h.model.doGenerateCalls[1]?.prompt.find((message) => message.role === 'assistant');
  expect(JSON.stringify(next)).toContain('Explanation');
  expect(JSON.stringify(next)).not.toContain('private trailing detail');
  h.chat.dispose();
});

it('keeps panel requests independent and lets New session cancel a turn in another pane', async () => {
  const thread = new RuleChatThread();
  const first = await harness(true, thread),
    second = await harness(true, thread);
  let release!: () => void, entered!: () => void;
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  first.scripts.push(async () => {
    entered();
    await held;
    return call('reply', { text: 'Old reply' });
  });
  const pending = first.chat.send('Question from the first pane');
  await waiting;
  second.chat.attach('another');
  expect(first.chat.state.busy).toBe(true);
  second.chat.reset();
  second.chat.setDraft('New conversation');
  release();
  await pending;
  expect(first.chat.state.messages).toEqual([]);
  expect(first.chat.state.draft).toBe('New conversation');
  expect(first.chat.state.busy).toBe(false);
  first.chat.dispose();
  second.chat.dispose();
});

it('keeps newly typed text when the pending send fails', async () => {
  const h = await harness();
  h.scripts.push(() => {
    h.chat.setDraft('Next question');
    throw new Error('test provider failure');
  });
  await h.chat.send('First question');
  expect(h.chat.state.error).toBeDefined();
  expect(h.chat.state.draft).toBe('Next question');
  h.chat.dispose();
});

it('lets the other editor finish its checked edit without restoring detached context', async () => {
  const thread = new RuleChatThread();
  const first = await harness(true, thread),
    second = await harness(true, thread);
  const base = expectDefined(ruleExamples[0]);
  await first.store.addRule(base);
  first.chat.attach(base.id);
  second.chat.attach('another');
  first.scripts.push(() => call('reply', { text: 'Previous attached answer' }));
  await first.chat.send('Previous attached question');
  let release!: () => void, entered!: () => void;
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  first.scripts.push(
    () => call('check_rule', { patch: JSON.stringify({ name: 'Updated first rule' }) }),
    async () => {
      entered();
      await held;
      return call('apply_rule', { token: 'checked-1', explanation: 'Saved the first rule.' });
    },
  );
  const pending = first.chat.send('Change the first rule');
  await waiting;
  second.chat.detach();
  release();
  await pending;
  expect(first.store.state.rules[0]?.definition.name).toBe('Updated first rule');
  expect(second.chat.state.messages.slice(-1)[0]?.text).toBe('Saved the first rule.');
  expect(second.chat.state.ruleId).toBeUndefined();
  second.scripts.push(() => call('reply', { text: 'A new rule is possible.' }));
  await second.chat.send('Help with a separate rule');
  const prompt = JSON.stringify(second.model.doGenerateCalls[0]?.prompt);
  expect(prompt).not.toContain('Previous attached');
  expect(prompt).not.toContain('Saved the first rule.');
  first.chat.dispose();
  second.chat.dispose();
});

it('uses the hand-edited revision and clears superseded provider dialogue while the transcript stays visible', async () => {
  const h = await harness(),
    base = expectDefined(ruleExamples[0]);
  const first = await h.store.addRule(base);
  h.chat.attach(base.id);
  h.scripts.push(() => call('reply', { text: 'It still uses the retired label.' }));
  await h.chat.send('Explain the retired label.');
  const manual = await h.store.editRule(
    {
      ...base,
      description: 'Edited by hand',
      then: [...base.then, { id: 'my-step', kind: 'addTag', value: '#manual' }],
    },
    first.revision,
  );
  h.scripts.push(() =>
    call('check_rule', {
      patch: JSON.stringify({ appendActions: [{ id: 'extra', kind: 'setPriority', value: 'B' }] }),
      save: 'Added high priority.',
    }),
  );
  await h.chat.send('Добавь высокий приоритет.');
  const next = JSON.stringify(h.model.doGenerateCalls[1]?.prompt);
  expect(next).toContain('Edited by hand');
  expect(next).toContain('#manual');
  expect(next).not.toContain('retired label');
  expect(h.chat.state.messages).toHaveLength(4);
  expect(h.store.state.rules[0]?.definition.then.slice(0, -1)).toEqual(manual.definition.then);
});

it('withholds a bare claim of success and gives the provider one correction within the turn', async () => {
  const h = await harness();
  const claim = () => ({
    ...call('reply', {}),
    content: [{ type: 'text' as const, text: 'Both rules are saved.' }],
    finishReason: { unified: 'stop' as const, raw: 'stop' },
  });
  h.scripts.push(claim, claim);
  await h.chat.send('Create my two rules.');
  expect(h.model.doGenerateCalls, h.chat.state.error).toHaveLength(2);
  expect(h.store.state.rules).toEqual([]);
  expect(h.chat.state.messages).toEqual([{ role: 'user', text: 'Create my two rules.' }]);
  expect(h.chat.state.error).toContain('No rule was saved');
  expect(h.chat.state.draft).toBe('Create my two rules.');
});
it('rejects a plain-text success after a hand edit invalidates the checked revision', async () => {
  const h = await harness(),
    base = expectDefined(ruleExamples[0]);
  const stored = await h.store.addRule(base);
  h.chat.attach(base.id);
  h.scripts.push(
    () => call('check_rule', { patch: JSON.stringify({ name: 'Old name' }) }),
    async () => {
      await h.store.editRule({ ...base, name: 'Kept manual name' }, stored.revision);
      return call('apply_rule', { token: 'checked-1', explanation: 'Saved' });
    },
    () => ({
      ...call('reply', {}),
      content: [{ type: 'text', text: 'Saved the name.' }],
      finishReason: { unified: 'stop', raw: 'stop' },
    }),
  );
  await h.chat.send('Change the name.');
  expect(h.chat.state.error).toContain('changed');
  expect(h.chat.state.messages.map((m) => m.role)).toEqual(['user']);
  expect(h.chat.state.draft).toBe('Change the name.');
  expect(h.store.state.rules[0]?.definition.name).toBe('Kept manual name');
});

it('reports a rejected checked write when the provider claims that another editor’s change was saved', async () => {
  const h = await harness(),
    base = expectDefined(ruleExamples[0]);
  const first = await h.store.addRule(base);
  const active = await h.store.setEnabled(base.id, first.revision, true);
  await h.store.editRule(
    {
      ...base,
      then: [...base.then, { id: 'manual', kind: 'addTag', value: '#kept' }],
    },
    active.revision,
    Symbol('second panel'),
  );
  const before = h.bytes();
  h.chat.attach(base.id);
  h.scripts.push(
    () =>
      call('check_rule', {
        patch: JSON.stringify({ appendActions: [{ id: 'p', kind: 'setPriority', value: 'B' }] }),
      }),
    () => call('apply_rule', { token: 'checked-1', explanation: 'Saved' }),
    () => call('reply', { text: 'Saved your priority.' }),
  );
  await h.chat.send('Add high priority.');
  expect(h.bytes()).toEqual(before);
  expect(h.chat.state.error).toContain('another view');
  expect(h.chat.state.messages.map((m) => m.role)).toEqual(['user']);
});

it('previews and persists canonical tags for a bare condition and action', async () => {
  const h = await harness();
  h.scripts.push(() =>
    call('check_rule', {
      save: 'Saved',
      patch: JSON.stringify({
        name: 'Mixed spelling',
        when: { id: 'p', kind: 'predicate', field: 'tags', op: 'has', value: 'inbox' },
        then: [{ id: 'a', kind: 'addTag', value: 'Work/Today' }],
      }),
    }),
  );
  await h.chat.send('When tagged inbox add Work/Today.');
  const checked = h.preview.mock.calls[0]?.[0];
  expect(checked?.when.children[0]).toMatchObject({ value: '#inbox' });
  expect(checked?.then[0]).toMatchObject({ value: '#Work/Today' });
  expect(h.store.state.rules[0]?.definition).toEqual(checked);
});

it('finishes a repairable requested save in one user turn, including a separate corrected preview', async () => {
  const h = await harness(),
    base = expectDefined(ruleExamples[0]);
  const wouldAsk = () =>
    h.model.doGenerateCalls.slice(-1)[0]?.tools?.some((tool) => tool.name === 'reply');
  h.scripts.push(
    () =>
      call('check_rule', {
        patch: JSON.stringify({ name: base.name, when: base.when, then: [] }),
        save: 'Saved.',
      }),
    () =>
      wouldAsk() === true
        ? call('reply', { text: 'Should I fix it?' })
        : call('check_rule', {
            patch: JSON.stringify({ name: base.name, when: base.when, then: base.then }),
          }),
    () =>
      wouldAsk() === true
        ? call('reply', { text: 'Save the corrected preview?' })
        : call('apply_rule', { token: 'checked-1', explanation: 'Saved.' }),
  );
  await h.chat.send('Create the reading rule.');
  expect(h.chat.state.error).toBeUndefined();
  expect(h.store.state.rules[0]?.definition.then).toEqual(base.then);
  expect(h.chat.state.messages).toHaveLength(2);
});

it('drops details of a revised source attachment after the chat used it to create a different rule', async () => {
  const h = await harness(),
    base = expectDefined(ruleExamples[0]);
  const first = await h.store.addRule(base);
  h.chat.attach(base.id);
  h.scripts.push(() =>
    call('check_rule', {
      create: true,
      patch: JSON.stringify({ name: 'Other', when: base.when, then: base.then }),
      save: 'Used the retired source detail.',
    }),
  );
  await h.chat.send('Create a separate rule from this one.');
  expect(h.chat.state.ruleId).not.toBe(base.id);
  await h.store.editRule({ ...base, description: 'Current replacement' }, first.revision);
  h.chat.attach(base.id);
  h.scripts.push(() => call('reply', { text: 'Current explanation.' }));
  await h.chat.send('Explain the current rule.');
  const current = JSON.stringify(h.model.doGenerateCalls[1]?.prompt);
  expect(current).toContain('Current replacement');
  expect(current).not.toContain('retired source detail');
  expect(h.chat.state.messages).toHaveLength(4);
});
