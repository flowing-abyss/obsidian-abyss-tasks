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
import { exampleRuleStatuses } from '../src/rules/ruleSchema';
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
  const chat = new RuleChatSession(
    {
      store,
      id: () => 'saved-rule',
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
  expect(outputs[2]?.['examples']).toContainEqual({
    id: 'after-blockers',
    kind: 'setDate',
    field: 'start',
    mode: 'set',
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
