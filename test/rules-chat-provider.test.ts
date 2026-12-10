// @vitest-environment node
import type { RequestUrlParam, RequestUrlResponse } from 'obsidian';
import { expect, it, vi } from 'vitest';
import { ChatGptPlan } from '../src/ai/providers/ChatGptPlan';
import { NativeProviderTransport } from '../src/ai/providers/NativeProviderTransport';
import { ProviderConnections } from '../src/ai/providers/ProviderConnections';
import { ProviderSecrets } from '../src/ai/providers/ProviderSecrets';
import { parseAgentSettings } from '../src/ai/providers/providerSettings';
import { RuleChatSession } from '../src/ai/rules/RuleChatSession';
import { PRIORITY_LEVELS } from '../src/priority';
import { RulesStore } from '../src/rules/RuleStore';
import { previewRule } from '../src/rules/rulePreview';
import { exampleRuleStatuses, ruleCatalog } from '../src/rules/ruleSchema';
import { validateRule } from '../src/rules/ruleValidation';
import { runRuleWork } from '../src/rules/ruleWork';

type Provider = 'openai' | 'openai-compatible' | 'chatgpt-plan';
type Answer = string | { tool: string; args: Record<string, unknown> };

function completion(provider: Provider, answer: Answer, step: number): string {
  const calls =
    typeof answer === 'string'
      ? []
      : [
          {
            id: `call-${step}`,
            type: 'function',
            function: { name: answer.tool, arguments: JSON.stringify(answer.args) },
          },
        ];
  if (provider === 'openai-compatible')
    return JSON.stringify({
      id: 'completion',
      model: 'sample',
      created: 1,
      object: 'chat.completion',
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: typeof answer === 'string' ? answer : null,
            tool_calls: calls,
          },
          finish_reason: calls.length > 0 ? 'tool_calls' : 'stop',
        },
      ],
    });
  const output =
    typeof answer === 'string'
      ? [
          {
            id: 'message',
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: answer, annotations: [] }],
          },
        ]
      : [
          {
            id: `fc-${step}`,
            type: 'function_call',
            call_id: `call-${step}`,
            ...(provider === 'chatgpt-plan' && { namespace: 'abyss_tasks' }),
            name: answer.tool,
            arguments: JSON.stringify(answer.args),
            status: 'completed',
          },
        ];
  const response = {
    id: `resp-${step}`,
    model: 'sample',
    created_at: 1,
    status: 'completed',
    output,
    usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 },
  };
  return provider === 'chatgpt-plan'
    ? `event: response.completed\ndata: ${JSON.stringify({
        type: 'response.completed',
        response,
      })}\n\n`
    : JSON.stringify(response);
}
async function harness(provider: Provider, answers: Answer[], reject = false) {
  const requests: string[] = [];
  async function request(params: RequestUrlParam): Promise<RequestUrlResponse> {
    if (typeof params.body !== 'string') throw Error('Missing provider request');
    requests.push(params.body);
    const answer = answers.shift();
    if (answer === undefined) throw Error('Unexpected extra request');
    const text = reject
      ? '{"error":{"message":"private response detail","type":"invalid_request_error"}}'
      : completion(provider, answer, requests.length);
    return {
      status: reject ? 403 : 200,
      headers: {
        'content-type': provider === 'chatgpt-plan' ? 'text/event-stream' : 'application/json',
      },
      text,
      arrayBuffer: new TextEncoder().encode(text).buffer,
      json: undefined,
    };
  }
  const transport = new NativeProviderTransport(request, () => () => {}, request);
  const grant = {
    access: 'fixture',
    idToken: 'fixture',
    scope: 'chatgpt.tokens.use.direct',
    expires: Date.now() + 3600000,
  };
  const host = {
    host: 'urn:uuid:00000000-0000-0000-0000-000000000000',
    active: 'oaiapp_fixture',
    accounts: [{ client: 'oaiapp_fixture', subject: 'fixture', email: '', grant }],
  };
  const plan = new ChatGptPlan(
    { getSecret: () => JSON.stringify(host), setSecret: vi.fn() },
    transport.chatGptFetch(),
    { authorize: vi.fn(), exclusive: async (work) => work() },
  );
  const connections = new ProviderConnections(
    new ProviderSecrets({ getSecret: () => 'fixture', setSecret: vi.fn() }),
    transport,
    plan,
  );
  const settings = {
    provider,
    model: 'sample',
    compatibleAgent: { baseURL: 'http://localhost:1234/v1', model: 'sample' },
  };
  const store = new RulesStore({ read: async () => null, write: async () => {} }, validateRule);
  await store.load();
  let nextId = 0;
  const chat = new RuleChatSession(
    {
      store,
      id: () => (++nextId === 1 ? 'saved-rule' : `saved-rule-${nextId}`),
      statuses: () => exampleRuleStatuses,
      available: () => connections.availability(settings).agent,
      model: () => connections.model(parseAgentSettings(settings)),
      preview: (r, signal, edits) =>
        previewRule(
          r,
          {
            today: '2026-12-10',
            statuses: exampleRuleStatuses,
            compute: async (mode, input) => runRuleWork(mode, input),
          },
          signal,
          edits,
        ),
    },
    vi.fn(),
  );
  return { chat, store, requests };
}
const providers: Provider[] = ['openai', 'openai-compatible', 'chatgpt-plan'];
it.each([...Object.keys(ruleCatalog.fields), ...Object.keys(ruleCatalog.actions)])(
  'returns a usable authoring example for %s through the provider',
  async (name) => {
    const h = await harness('openai', [{ tool: 'lookup', args: { name } }, 'Example']);
    await h.chat.send('Show a rule example');
    const { input } = JSON.parse(h.requests[1] ?? '{}') as {
      input: Array<{ type?: string; output?: string }>;
    };
    const { example, requiredCondition } = JSON.parse(
      input.find((entry) => entry.type === 'function_call_output')?.output ?? '{}',
    ) as { example?: unknown; requiredCondition?: unknown };
    const field = Object.prototype.hasOwnProperty.call(ruleCatalog.fields, name);
    const condition = {
      id: 'condition',
      kind: 'predicate',
      field: 'category',
      op: 'equals',
      value: 'done',
    };
    const rule = {
      id: 'example',
      name: 'Example',
      when: {
        id: 'when',
        kind: 'group',
        match: 'all',
        children: [field ? example : (requiredCondition ?? condition)],
      },
      then: [field ? { id: 'timer', kind: 'startTimer' } : example],
    };
    expect(validateRule(rule, exampleRuleStatuses)).toEqual([]);
  },
);
it('replaces a negative group with a single positive condition without duplicating its ID', async () => {
  const condition = {
    id: 'when',
    kind: 'predicate',
    field: 'category',
    op: 'equals',
    value: 'done',
  };
  const h = await harness('chatgpt-plan', [
    { tool: 'check_rule', args: { patch: JSON.stringify({ when: condition }), save: 'Updated.' } },
  ]);
  const entry = await h.store.addRule({
    id: 'existing',
    name: 'Existing',
    when: {
      id: 'when',
      kind: 'group',
      match: 'none',
      children: [{ id: 'old', kind: 'predicate', field: 'tags', op: 'has', value: '#old' }],
    },
    then: [{ id: 'action', kind: 'addTag', value: '#review' }],
  });
  h.chat.attach(entry.definition.id);
  await h.chat.send('Change the condition to a completed task.');
  expect(h.chat.state.error).toBeUndefined();
  const group = h.store.state.rules[0]?.definition.when;
  expect(group).toMatchObject({ match: 'all', children: [condition] });
  expect(group?.id).not.toBe(condition.id);
});
it.each([true, false])(
  'checks all explicitly requested new rules before publishing the group (valid companion %s)',
  async (valid) => {
    const patch = (category: string) =>
      JSON.stringify({
        name: category,
        when: { id: 'source', kind: 'predicate', field: 'category', op: 'equals', value: category },
        then: [
          {
            id: 'children',
            kind: 'setStatus',
            target: 'descendants',
            value: { defaultFor: category },
          },
        ],
      });
    const h = await harness('chatgpt-plan', [
      {
        tool: 'check_rule',
        args: {
          create: true,
          save: 'Created both rules.',
          patch: patch('done'),
          alsoCreate: [patch(valid ? 'cancelled' : 'unsupported')],
        },
      },
      'Created both.',
    ]);
    const publications: number[] = [];
    h.store.subscribe((event) => {
      if (event === 'rules') publications.push(h.store.state.rules.length);
    });
    await h.chat.send(
      'Create two rules, one that completes subtasks and one that cancels them with the parent.',
    );
    expect(h.store.state.rules.map((r) => [r.definition.name, r.enabled])).toEqual(
      valid
        ? [
            ['done', false],
            ['cancelled', false],
          ]
        : [],
    );
    expect(publications).toEqual(valid ? [2] : []);
    if (valid) expect(h.chat.state.error).toBeUndefined();
    else {
      expect(h.chat.state.error).toMatch(/status|value/i);
      expect(h.chat.state.messages.some((m) => m.text === 'Created both.')).toBe(false);
    }
  },
);
it('creates separate completion and cancellation rules on their first authoring turns', async () => {
  const request = (category: 'done' | 'cancelled') => ({
    tool: 'check_rule',
    args: {
      create: true,
      save: `Saved the ${category} rule.`,
      patch: JSON.stringify({
        name: category,
        when: { id: 'parent', kind: 'predicate', field: 'category', op: 'equals', value: category },
        then: [
          {
            id: 'children',
            kind: 'setStatus',
            target: 'descendants',
            value: { defaultFor: category },
          },
        ],
      }),
    },
  });
  const h = await harness('chatgpt-plan', [request('done'), request('cancelled')]);
  await h.chat.send(
    'Создай правило, которое будет завершать подзадачи, когда выполняется родительская задача.',
  );
  expect(h.chat.state.error).toBeUndefined();
  expect(h.chat.state.ruleId).toBe('saved-rule');
  await h.chat.send(
    'Также создай новое правило, которое отменяет подзадачи, если отменена главная задача.',
  );
  expect(h.chat.state.error).toBeUndefined();
  expect(
    h.store.state.rules.map(({ revision, enabled, definition }) => [
      revision,
      enabled,
      definition.name,
      definition.when.children,
      definition.then,
    ]),
  ).toEqual(
    ['done', 'cancelled'].map((value) => [
      1,
      false,
      value,
      [{ id: 'parent', kind: 'predicate', field: 'category', op: 'equals', value }],
      [{ id: 'children', kind: 'setStatus', target: 'descendants', value: { defaultFor: value } }],
    ]),
  );
  expect(h.requests).toHaveLength(2);
});

it('repairs an invalid direct save inside the same turn and only writes the checked rule', async () => {
  const request = (target: string) => ({
    tool: 'check_rule',
    args: {
      save: 'Created.',
      patch: JSON.stringify({
        name: 'Descendants',
        when: { id: 'parent', kind: 'predicate', field: 'category', op: 'equals', value: 'done' },
        appendActions: [{ id: 'a', kind: 'setStatus', value: { defaultFor: 'done' }, target }],
      }),
    },
  });
  const h = await harness('chatgpt-plan', [request('children'), request('descendants')]);
  await h.chat.send('Create a rule that completes subtasks.');
  expect(h.chat.state.error).toBeUndefined();
  expect(h.store.state.rules).toHaveLength(1);
  expect(h.store.state.rules[0]?.definition.then[0]).toMatchObject({ target: 'descendants' });
  const second = JSON.parse(h.requests[1] ?? '{}') as { input: Array<{ output?: string }> };
  expect(second.input.find((item) => item.output !== undefined)?.output).toContain('descendants');
});

it.each(providers)(
  'delivers an ordinary discussion through the selected %s SDK and native transport',
  async (provider) => {
    const answer = 'Да, правило проверяет срок.';
    const h = await harness(provider, [answer]);
    await h.chat.send('Можно проверить срок задачи?');
    expect(h.requests).toHaveLength(1);
    expect(h.chat.state.error).toBeUndefined();
    expect(h.chat.state.messages.slice(-1)[0]?.text).toBe(answer);
    expect(h.store.state.rules).toEqual([]);
  },
);
it.each(providers)(
  'creates then edits the checked definition through the selected %s tools',
  async (provider) => {
    const when = {
      id: 'when',
      kind: 'group',
      match: 'all',
      children: [{ id: 'p', kind: 'predicate', field: 'tags', op: 'has', value: '#work' }],
    };
    const then = [{ id: 'a', kind: 'setPriority', value: 'B' }];
    const h = await harness(provider, [
      { tool: 'check_rule', args: { patch: JSON.stringify({ name: 'Работа', when, then }) } },
      {
        tool: 'apply_rule',
        args: { token: 'checked-1', explanation: 'Высокий приоритет для #work.' },
      },
      {
        tool: 'check_rule',
        args: {
          patch: JSON.stringify({ appendActions: [{ id: 'tag', kind: 'addTag', value: '#seen' }] }),
        },
      },
      { tool: 'apply_rule', args: { token: 'checked-1', explanation: 'Добавлен тег #seen.' } },
    ]);
    await h.chat.send('Создай правило: всегда ставь высокий приоритет для #work.');
    expect(h.chat.state.error).toBeUndefined();
    expect(h.store.state.rules[0]).toMatchObject({ enabled: false, definition: { when, then } });
    await h.chat.send('Ещё добавляй #seen.');
    expect(h.chat.state.error).toBeUndefined();
    expect(h.store.state.rules[0]?.definition.then.map((a) => a.kind)).toEqual([
      'setPriority',
      'addTag',
    ]);
    expect(h.requests[1]).toContain('checked-1');
    expect(h.requests[2]).toContain('Работа');
  },
);
it('passes canonical priority meanings and native status choices to the authoring model', async () => {
  const h = await harness('openai', [
    { tool: 'lookup', args: { name: 'setPriority' } },
    { tool: 'lookup', args: { name: 'setStatus' } },
    { tool: 'lookup', args: { name: 'setDate' } },
    'Готово.',
  ]);
  await h.chat.send('Как задать высокий приоритет, статус и начало после блокера?');
  const body = (step: number) =>
    JSON.parse(h.requests[step] ?? '{}') as { input: Array<{ type?: string; output?: string }> };
  const outputs = body(3)
    .input.filter((item) => item.type === 'function_call_output')
    .map((item) => JSON.parse(item.output ?? '{}') as Record<string, unknown>);
  for (const p of PRIORITY_LEVELS) expect(h.requests[0]).toContain(`${p.value}=${p.label}`);
  expect(outputs[0]?.['values']).toEqual(PRIORITY_LEVELS);
  expect(outputs[1]?.['values']).toEqual(exampleRuleStatuses);
  expect(outputs[2]?.['latestBlockerDue']).toBe(
    'Skips the date if a dependency is unresolved or ambiguous, or an unfinished blocker lacks a due date.',
  );
  expect(outputs[2]?.['examples']).toContainEqual({
    id: 'after-blockers',
    kind: 'setDate',
    field: 'start',
    mode: 'fill',
    source: { source: 'latestBlockerDue', offset: 1 },
  });
  expect(outputs[2]?.['examples']).toContainEqual({
    id: 'parent-due',
    kind: 'setDate',
    field: 'due',
    mode: 'fill',
    source: { source: 'parent', field: 'due' },
  });
});
it('exposes an actionable provider failure without copying the server response', async () => {
  const h = await harness('openai', ['ignored'], true);
  await h.chat.send('Привет');
  expect(h.chat.state.error).toMatch(/API key|ключ/iu);
  expect(h.chat.state.error).not.toContain('private response detail');
});

it('reserves the last two Plan steps for a checked High edit after four lookups', async () => {
  const h = await harness('chatgpt-plan', [
    ...Array.from({ length: 4 }, () => ({ tool: 'lookup', args: { name: 'setPriority' } })),
    {
      tool: 'check_rule',
      args: {
        patch: JSON.stringify({
          appendActions: [{ id: 'priority', kind: 'setPriority', value: 'B' }],
        }),
      },
    },
    {
      tool: 'apply_rule',
      args: { token: 'checked-1', explanation: 'Добавлен высокий приоритет.' },
    },
  ]);
  const entry = await h.store.addRule({
    id: 'attached',
    name: 'Ready',
    when: {
      id: 'when',
      kind: 'group',
      match: 'all',
      children: [{ id: 'tag', kind: 'predicate', field: 'tags', op: 'has', value: '#work' }],
    },
    then: [{ id: 'ready', kind: 'addTag', value: '#ready' }],
  });
  h.chat.attach(entry.definition.id);
  await h.chat.send('Добавь к этому правилу второе действие — выставить высокий приоритет.');
  expect(h.chat.state.error).toBeUndefined();
  expect(h.store.state.rules[0]).toMatchObject({
    revision: 2,
    enabled: false,
    definition: {
      then: [...entry.definition.then, { id: 'priority', kind: 'setPriority', value: 'B' }],
    },
  });
  const steps = h.requests.map(
    (request) =>
      JSON.parse(request) as {
        tools: Array<{ tools: Array<{ name: string }> }>;
        input: Array<{ type?: string; call_id?: string; output?: string }>;
        tool_choice?: string;
      },
  );
  expect(steps.map((s) => s.tool_choice ?? 'auto')).toEqual(Array<string>(6).fill('auto'));
  expect(steps.slice(-2).map((s) => s.tools[0]?.tools.map((t) => t.name).sort())).toEqual([
    ['check_rule', 'reply'],
    ['apply_rule', 'reply'],
  ]);
  const last = steps[5]?.input;
  expect(
    last?.find((i) => i.type === 'function_call_output' && i.call_id === 'call-5')?.output,
  ).toContain('checked-1');
  expect(last).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: 'function_call', call_id: 'call-5' }),
      expect.objectContaining({
        type: 'function_call_output',
        call_id: 'call-5',
      }),
    ]),
  );
});

it('reports the rejected edit if the model exhausts its steps without a reply', async () => {
  const h = await harness('chatgpt-plan', [
    ...Array.from({ length: 4 }, () => ({ tool: 'lookup', args: { name: 'setPriority' } })),
    { tool: 'check_rule', args: { patch: JSON.stringify({ then: [] }) } },
    { tool: 'lookup', args: { name: 'setPriority' } },
  ]);
  await h.chat.send('Удали все действия.');
  expect(h.chat.state.error).toContain('Add between one and 32 actions.');
  expect(h.store.state.rules).toEqual([]);
});

it('corrects search-style lookups and creates a disabled blocker date rule within six Plan steps', async () => {
  const predicate = {
    id: 'blocked',
    kind: 'predicate',
    field: 'blocking',
    op: 'equals',
    value: 'blocked',
  };
  const action = {
    id: 'start',
    kind: 'setDate',
    field: 'start',
    mode: 'fill',
    source: { source: 'latestBlockerDue', offset: 1 },
  };
  const h = await harness('chatgpt-plan', [
    ...[
      'related blocker due date setDate next day rule examples',
      'relation',
      'blocking',
      'setDate',
    ].map((name) => ({ tool: 'lookup', args: { name } })),
    {
      tool: 'check_rule',
      args: {
        patch: JSON.stringify({
          name: 'Start after blockers',
          enabled: false,
          appendConditions: [predicate],
          appendActions: [action],
        }),
      },
    },
    {
      tool: 'apply_rule',
      args: { token: 'checked-1', explanation: 'Заполняет пустую дату начала.' },
    },
  ]);
  await h.chat.send(
    'Создай выключенное правило: если есть незавершённый блокер, заполни пустую дату начала днём после самого позднего срока блокеров.',
  );
  const request = JSON.parse(h.requests[4] ?? '{}') as {
    input: Array<{ type?: string; output?: string }>;
  };
  const outputs = request.input
    .filter((i) => i.type === 'function_call_output')
    .map((i) => i.output);
  expect(outputs.slice(0, 2)).toEqual([
    expect.stringContaining('relations'),
    expect.stringContaining('relations'),
  ]);
  expect(outputs[0]).not.toContain('"groups":');
  expect(outputs[2]).toContain('"value":"blocked"');
  expect(outputs[3]).toContain('"mode":"fill","source":{"source":"latestBlockerDue","offset":1}');
  expect(h.store.state.rules[0]).toMatchObject({
    enabled: false,
    revision: 1,
    definition: { when: { children: [predicate] }, then: [action] },
  });
});

it.each([
  [false, true],
  [true, false],
  [true, true],
] as const)(
  'keeps enablement outside check_rule (attached %s, enabled %s)',
  async (attached, enabled) => {
    const h = await harness('chatgpt-plan', [
      {
        tool: 'check_rule',
        args: {
          patch: JSON.stringify({
            enabled,
            appendActions: [{ id: 'p', kind: 'setPriority', value: 'B' }],
          }),
        },
      },
      'I cannot change enablement here.',
    ]);
    if (attached) {
      const entry = await h.store.addRule({
        id: 'draft',
        name: 'Draft',
        when: { id: 'when', kind: 'group', match: 'all', children: [] },
        then: [{ id: 'existing', kind: 'setPriority', value: 'A' }],
      });
      h.chat.attach(entry.definition.id);
    }
    await h.chat.send('Change the rule.');
    expect(h.requests[1]).toContain('Change enablement in the Rules panel.');
    expect(h.requests[1]).not.toContain('checked-1');
    expect(h.store.state.rules).toHaveLength(attached ? 1 : 0);
    if (attached) expect(h.store.state.rules[0]?.revision).toBe(1);
  },
);

it('accepts a plain-text preview discussion on the final Plan step without saving', async () => {
  const h = await harness('chatgpt-plan', [
    ...Array.from({ length: 4 }, () => ({ tool: 'lookup', args: { name: 'setPriority' } })),
    {
      tool: 'check_rule',
      args: {
        patch: JSON.stringify({
          appendActions: [{ id: 'priority', kind: 'setPriority', value: 'B' }],
        }),
      },
    },
    'Предпросмотр: изменится приоритет.',
  ]);
  await h.chat.send('Только проверь это правило. Не сохраняй.');
  expect(h.chat.state.error).toBeUndefined();
  expect(h.chat.state.messages.slice(-1)[0]?.text).toBe('Предпросмотр: изменится приоритет.');
  expect(h.store.state.rules).toEqual([]);
});
