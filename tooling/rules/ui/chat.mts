import { application, ownerWindow, requireValue, type Config } from '../host.mts';
import { automation } from '../matrix.mts';
import { secondEditor } from './authoringGuards.mts';
import {
  allFiles,
  byName,
  cases,
  collection,
  plugin,
  saved,
  screenshot,
  storedFile,
} from './evidence.mts';
import {
  accessible,
  click,
  control,
  ensure,
  menuItem,
  named,
  panel,
  pause,
  press,
  typeValue,
  waitFor,
} from './form.mts';

const log = () =>
  requireValue(
    [...panel().querySelectorAll<HTMLElement>('[role="log"]')].find(
      (entry) => accessible(entry) === 'Conversation',
    ),
    'Chat log',
  );
// Exercise Obsidian's DOM-backed menu so the renderer can select its real menu item on macOS too.
// The host's preference changes in memory only while this one menu is constructed.
async function newSession() {
  const host = application as typeof application & {
    vault: { config: Record<string, unknown> };
    updateUseNativeMenu(): void;
  };
  const button = await control('Send');
  const config = host.vault.config;
  const previous = Object.getOwnPropertyDescriptor(config, 'nativeMenus');
  try {
    config['nativeMenus'] = false;
    host.updateUseNativeMenu();
    click(button, 'contextmenu');
  } finally {
    if (previous === undefined) Reflect.deleteProperty(config, 'nativeMenus');
    else Object.defineProperty(config, 'nativeMenus', previous);
    host.updateUseNativeMenu();
  }
  await menuItem('New session');
}
type ToolStep = {
  tool: string;
  input: Record<string, unknown>;
  hold?: (signal: AbortSignal | undefined) => Promise<void>;
};
type CapturedCall = { tool: string; prompt: string };
const reply = (text: string) => ({ tool: 'reply', input: { text } });
function transport(steps: ToolStep[], payloads: CapturedCall[]) {
  return {
    specificationVersion: 'v4',
    provider: 'native-qa-memory',
    modelId: 'local-rule-test',
    supportedUrls: {},
    async doGenerate(options: { prompt: unknown; abortSignal?: AbortSignal }) {
      const step = steps.shift();
      ensure(step, 'Unexpected deterministic model call');
      payloads.push({ tool: step.tool, prompt: JSON.stringify(options.prompt) });
      await step.hold?.(options.abortSignal);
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
// Hold an otherwise valid SDK apply response until the native interaction has invalidated it.
function delayedApply() {
  let signal: AbortSignal | undefined,
    release: (() => void) | undefined,
    resumed = false;
  const step: ToolStep = {
    tool: 'apply_rule',
    input: { token: 'checked-1', explanation: 'Applied delayed edit.' },
    async hold(active) {
      signal = active;
      await new Promise<void>((resolve, reject) => {
        const timeout = ownerWindow.setTimeout(
          () => reject(Error('QA apply response timed out')),
          20000,
        );
        release = () => {
          ownerWindow.clearTimeout(timeout);
          resolve();
        };
      });
      resumed = true;
    },
  };
  return {
    step,
    started: () => release !== undefined,
    aborted: () => signal?.aborted === true,
    released: () => resumed,
    release: () => release?.(),
  };
}
function snapshot(cfg: Config) {
  return { automation: automation(cfg), notes: allFiles(cfg, cases(cfg)) };
}
async function waitForCheck(payloads: CapturedCall[], hold: ReturnType<typeof delayedApply>) {
  await waitFor(hold.started, 'provider received checked draft');
  const prompt = payloads[payloads.length - 1]?.prompt ?? '';
  ensure(
    prompt.includes('checked-1') && prompt.includes('check_rule'),
    'Delayed apply had no locally checked token',
  );
}
async function staleRevision(
  cfg: Config,
  ruleName: string,
  steps: ToolStep[],
  payloads: CapturedCall[],
) {
  const hold = delayedApply(),
    before = requireValue(byName(ruleName), 'attached revision');
  steps.push(
    { tool: 'check_rule', input: { patch: JSON.stringify({ name: 'Unwanted stale name' }) } },
    hold.step,
    ...Array.from({ length: 4 }, () => reply('Recheck the edited rule.')),
  );
  await typeValue('Message', 'Change the attached draft name.');
  await press('Send');
  try {
    await waitForCheck(payloads, hold);
    const split = await secondEditor(ruleName);
    try {
      await typeValue('Rule description', 'Newer edit in second panel', () => split.root);
    } finally {
      split.close();
    }
    await waitFor(
      () => saved() && byName(ruleName)?.definition.description === 'Newer edit in second panel',
      'second panel metadata persisted',
    );
    const latest = requireValue(byName(ruleName), 'revised rule'),
      baseline = snapshot(cfg);
    ensure(latest.revision > before.revision, 'Second panel did not advance revision');
    hold.release();
    await waitFor(
      () => named(panel(), 'Send')?.getAttribute('aria-busy') === 'false',
      'stale apply finished',
    );
    const response = payloads[payloads.length - 1];
    ensure(
      response?.tool === 'reply' && response.prompt.includes('The attached rule has changed'),
      'Stale checked edit was not rejected by the rule tool',
    );
    ensure(
      !byName('Unwanted stale name') && JSON.stringify(snapshot(cfg)) === JSON.stringify(baseline),
      'Stale turn changed rule storage, counts or Markdown',
    );
    ensure(
      steps.every((step) => step.tool === 'reply'),
      'Unexpected pending stale tool',
    );
    steps.length = 0;
    return {
      checkedRevision: before.revision,
      retainedRevision: latest.revision,
      unchangedAutomation: baseline.automation,
    };
  } finally {
    hold.release();
  }
}
async function cancelledApply(
  cfg: Config,
  steps: ToolStep[],
  payloads: CapturedCall[],
  patch: Record<string, unknown>,
) {
  await press('Remove rule from context');
  const hold = delayedApply(),
    target = 'Cancelled late QA draft',
    baseline = snapshot(cfg);
  steps.push(
    { tool: 'check_rule', input: { patch: JSON.stringify({ ...patch, name: target }) } },
    hold.step,
  );
  await typeValue('Message', 'Create the delayed native draft.');
  await press('Send');
  try {
    await waitForCheck(payloads, hold);
    ensure(
      named(panel(), 'Stop')?.getAttribute('aria-busy') === 'true',
      'Delayed detached turn never started',
    );
    await press('Back to rules');
    await waitFor(hold.aborted, 'navigation aborted the detached provider request');
    hold.release();
    await waitFor(hold.released, 'late response actually released');
    await pause(80);
    await plugin().rulesRuntime.idle();
    ensure(
      !byName(target) && JSON.stringify(snapshot(cfg)) === JSON.stringify(baseline),
      'Cancelled detached apply persisted a rule, task change or count',
    );
    ensure(!steps.length, 'Unexpected deterministic provider step remaining');
    return {
      lateResponseReleased: true,
      requestAborted: true,
      unchangedAutomation: baseline.automation,
    };
  } finally {
    hold.release();
  }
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
    ensure(log().innerText.includes('Attached answer'), 'Detaching discarded the conversation');
    steps.push(reply('Detached answer'));
    await send('Detached native question', 'Detached answer');
    ensure(
      !requireValue(payloads[1], 'detached call').prompt.includes(ruleName) &&
        !requireValue(payloads[1], 'detached call').prompt.includes('Attached native question'),
      'Detached prompt included previous context',
    );
    await screenshot(cfg, 'desktop-chat-detached');
    await newSession();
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
    const stale = await staleRevision(cfg, createdName, steps, payloads);
    const cancelled = await cancelledApply(cfg, steps, payloads, patch);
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
      stale,
      cancelled,
    };
  } finally {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(providers, key, descriptor);
      else Reflect.deleteProperty(providers, key);
    }
  }
}
