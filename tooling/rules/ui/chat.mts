import { requireValue, type Config } from '../host.mts';
import { byName, collection, plugin, saved, screenshot, storedFile } from './evidence.mts';
import {
  click,
  control,
  ensure,
  menuItem,
  named,
  panel,
  press,
  typeValue,
  waitFor,
} from './form.mts';

const log = () =>
  requireValue(
    panel().querySelector<HTMLElement>('[role="log"][aria-label="Conversation"]'),
    'Chat log',
  );
type ToolStep = { tool: string; input: Record<string, unknown> };
type CapturedCall = { tool: string; prompt: string };
const reply = (text: string) => ({ tool: 'reply', input: { text } });
function transport(steps: ToolStep[], payloads: CapturedCall[]) {
  return {
    specificationVersion: 'v4',
    provider: 'native-qa-memory',
    modelId: 'local-rule-test',
    supportedUrls: {},
    async doGenerate(options: { prompt: unknown }) {
      const step = steps.shift();
      ensure(step, 'Unexpected deterministic model call');
      payloads.push({ tool: step.tool, prompt: JSON.stringify(options.prompt) });
      return {
        content: [
          {
            type: 'tool-call',
            toolCallId: crypto.randomUUID(),
            toolName: step.tool,
            input: JSON.stringify(step.input),
          },
        ],
        finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
        usage: {
          inputTokens: { total: 8, noCache: 8, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 8, text: 8, reasoning: 0 },
        },
        warnings: [],
      };
    },
  };
}
async function send(text: string, answer: string) {
  await typeValue('Message', text);
  await press('Send');
  await waitFor(
    () =>
      log()?.innerText.includes(answer) &&
      named(panel(), 'Send')?.getAttribute('aria-busy') === 'false',
    'native chat answer ' + answer,
    15000,
  );
}
export async function chatChecks(cfg: Config, ruleName: string, unrelatedName: string) {
  await collection(cfg);
  await press(ruleName);
  await press('Chat');
  await control('Connect provider');
  const disabled = await control('Send');
  ensure(
    disabled.getAttribute('aria-disabled') === 'true',
    'Unconfigured provider did not disable send',
  );
  await typeValue('Message', 'Disabled provider cannot send');
  (await control('Message')).dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
  );
  ensure(!log().innerText, 'Disabled provider received a turn');
  await control('Remove rule from context');
  await screenshot(cfg, 'desktop-chat-disabled');
  const p = plugin(),
    providers = p.providerConnections;
  ensure(p.settings.commandMode.provider === 'disabled', 'QA requires a disabled stored provider');
  const steps: ToolStep[] = [],
    payloads: CapturedCall[] = [],
    model = transport(steps, payloads),
    names = ['availability', 'model'];
  const originals = new Map(
    names.map((key) => [key, Object.getOwnPropertyDescriptor(providers, key)]),
  );
  // The actual UI, session, SDK and tools run. Only the provider transport is exchanged.
  Object.defineProperties(providers, {
    availability: { configurable: true, value: () => ({ agent: true, voice: false }) },
    model: { configurable: true, value: () => model },
  });
  try {
    await press('Task preview');
    await press('Chat');
    ensure(
      (await control('Send')).getAttribute('aria-disabled') === 'false',
      'Fixture model did not reach actual session',
    );
    steps.push(reply('Attached answer'));
    await send('Attached native question', 'Attached answer');
    ensure(
      requireValue(payloads[0], 'attached call').prompt.includes(ruleName) &&
        !requireValue(payloads[0], 'attached call').prompt.includes(unrelatedName),
      'Attached question included unrelated rule or omitted attached rule',
    );
    await screenshot(cfg, 'desktop-chat-attached');
    await press('Remove rule from context');
    ensure(!log().innerText, 'Detaching retained context history');
    steps.push(reply('Detached answer'));
    await send('Detached native question', 'Detached answer');
    ensure(
      !requireValue(payloads[1], 'detached call').prompt.includes(ruleName) &&
        !requireValue(payloads[1], 'detached call').prompt.includes('Attached native question'),
      'Detached prompt included previous context',
    );
    await screenshot(cfg, 'desktop-chat-detached');
    click(await control('Send'), 'contextmenu');
    await menuItem('New session');
    ensure(!log().innerText, 'New session retained history');
    await press('Attach current rule');
    await control('Remove rule from context');
    await press('Remove rule from context');
    const createdName = 'UI assistant test draft';
    const patch = {
      name: createdName,
      when: {
        id: 'qa-when',
        kind: 'group',
        match: 'all',
        children: [
          {
            id: 'qa-source',
            kind: 'predicate',
            field: 'filePath',
            op: 'contains',
            value: cfg.namespace + '/assistant-only/',
          },
        ],
      },
      then: [{ id: 'qa-tag', kind: 'addTag', value: '#assistant-draft' }],
    };
    steps.push(
      { tool: 'check_rule', input: { patch: JSON.stringify(patch) } },
      {
        tool: 'apply_rule',
        input: { token: 'checked-1', explanation: 'Created the scoped draft.' },
      },
    );
    await send('Create the native QA draft.', 'Created the scoped draft.');
    const draft = byName(createdName);
    ensure(
      draft && !draft.enabled && draft.definition.then.length === 1,
      'Detached chat did not create its disabled checked draft',
    );
    ensure(
      !requireValue(payloads[2], 'new session call').prompt.includes('Detached native question'),
      'Reset history reached a new model turn',
    );
    await control('Remove rule from context');
    steps.push(
      {
        tool: 'check_rule',
        input: {
          patch: JSON.stringify({
            appendActions: [{ id: 'qa-priority', kind: 'setPriority', value: 'A' }],
          }),
        },
      },
      {
        tool: 'apply_rule',
        input: { token: 'checked-1', explanation: 'Added a priority action.' },
      },
    );
    await send('Add highest priority to this draft.', 'Added a priority action.');
    const updated = requireValue(byName(createdName), 'Updated draft');
    ensure(
      updated.definition.id === draft.definition.id &&
        JSON.stringify(updated.definition.when) === JSON.stringify(draft.definition.when) &&
        JSON.stringify(updated.definition.then[0]) === JSON.stringify(draft.definition.then[0]) &&
        updated.definition.then[1]?.kind === 'setPriority',
      'Attached chat edit replaced or lost existing steps',
    );
    ensure(!steps.length && payloads.length === 6, 'Unexpected native tool sequence');
    await screenshot(cfg, 'desktop-chat-edited-rule');
    await press('Back to rules');
    await press('Delete ' + createdName);
    await waitFor(() => !byName(createdName) && saved(), 'clear disposable chat draft');
    ensure(
      !JSON.stringify(storedFile(cfg)).includes('Attached native question'),
      'Chat history leaked into automation storage',
    );
    return {
      transport: 'Deterministic in-memory LanguageModelV4; no network provider',
      realSdkCalls: payloads.length,
      tools: payloads.map((p) => p.tool),
      attachedPromptScoped: true,
      detachedPromptScoped: true,
      contextReset: true,
      newRuleDisabled: true,
      existingStepsPreserved: true,
      disabledSendPrevented: true,
      assistantDraftRemoved: true,
    };
  } finally {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(providers, key, descriptor);
      else Reflect.deleteProperty(providers, key);
    }
  }
}
