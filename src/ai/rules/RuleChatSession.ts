import type { LanguageModel } from 'ai';
import type { StoredRule } from '../../rules/ruleFile';
import type { RuleChatApi, RuleChatMessage, RuleChatState } from '../../rules/RulesPanelServices';
import { ProviderFailure } from '../providers/providerFailure';
import type { RuleAuthoringPorts } from './ruleAssistantTools';
import { runRuleChat } from './ruleChatDispatch';

interface ChatPorts extends RuleAuthoringPorts {
  model(): LanguageModel;
  available(): boolean;
}

type RecentMessage = RuleChatMessage & { rule?: { id: string; revision: number } };
function atRevision(message: RuleChatMessage, entry: StoredRule | undefined): RecentMessage {
  return entry === undefined
    ? message
    : { ...message, rule: { id: entry.definition.id, revision: entry.revision } };
}

/** One in-memory dialogue per vault. Views keep their own attachment and edit authority. */
export class RuleChatThread {
  messages: RuleChatMessage[] = [];
  recent: RecentMessage[] = [];
  draft = '';
  stopped = false;
  error: string | ProviderFailure | undefined;
  active: AbortController | undefined;
  readonly listeners = new Set<() => void>();

  historyFor(attached: StoredRule | undefined): RecentMessage[] {
    if (attached !== undefined) {
      const prior = [...this.recent].reverse().find((m) => m.rule?.id === attached.definition.id);
      if (prior?.rule !== undefined && prior.rule.revision !== attached.revision) this.recent = [];
    }
    return this.recent;
  }

  notify(): void {
    for (const listener of this.listeners) listener();
  }

  stop(): void {
    if (this.active === undefined) return;
    this.stopped = true;
    this.active.abort();
    this.active = undefined;
  }

  reset(): void {
    this.stop();
    this.stopped = false;
    this.messages = [];
    this.recent = [];
    this.draft = '';
    this.error = undefined;
    this.notify();
  }
}

export class RuleChatSession implements RuleChatApi {
  private scope_abyssPrivate: string | undefined;
  private request_abyssPrivate: AbortController | undefined;
  private closed = false;

  constructor(
    private readonly ports: ChatPorts,
    private readonly onApply: (ruleId: string) => void,
    private readonly thread_abyssPrivate = new RuleChatThread(),
  ) {}

  get state(): RuleChatState {
    const { error } = this.thread_abyssPrivate;
    return {
      messages: this.thread_abyssPrivate.messages,
      draft: this.thread_abyssPrivate.draft,
      busy: this.thread_abyssPrivate.active !== undefined,
      stopped: this.thread_abyssPrivate.stopped,
      available: this.ports.available(),
      ruleId: this.scope_abyssPrivate,
      ...(error === undefined
        ? {}
        : {
            error: typeof error === 'string' ? error : error.displayMessage,
          }),
    };
  }
  subscribe(listener: () => void): () => void {
    this.thread_abyssPrivate.listeners.add(listener);
    return () => this.thread_abyssPrivate.listeners.delete(listener);
  }
  attach(id: string | undefined): void {
    this.scope_abyssPrivate = id;
    if (
      this.request_abyssPrivate !== undefined &&
      this.thread_abyssPrivate.active === this.request_abyssPrivate
    )
      this.thread_abyssPrivate.stop();
    this.thread_abyssPrivate.notify();
  }
  detach(): void {
    // Drop previous model context, including answers derived from the removed rule.
    // The conversation the user can read is independent of the next provider payload.
    this.thread_abyssPrivate.recent = [];
    this.attach(undefined);
  }
  setDraft(text: string): void {
    if (text === this.thread_abyssPrivate.draft) return;
    this.thread_abyssPrivate.draft = text;
    this.thread_abyssPrivate.notify();
  }
  stop(): void {
    this.thread_abyssPrivate.stop();
    this.thread_abyssPrivate.notify();
  }
  reset(): void {
    this.thread_abyssPrivate.reset();
  }
  dispose(): void {
    this.closed = true;
    if (
      this.request_abyssPrivate !== undefined &&
      this.thread_abyssPrivate.active === this.request_abyssPrivate
    )
      this.stop();
  }

  private failed(cause: unknown, prompt: string): void {
    const thread = this.thread_abyssPrivate;
    if (cause instanceof ProviderFailure) thread.error = cause;
    else
      thread.error =
        cause instanceof Error
          ? cause.message
          : 'The Rules assistant could not finish this request.';
    if (this.thread_abyssPrivate.draft === '') this.thread_abyssPrivate.draft = prompt;
  }

  private finish(request: AbortController): void {
    if (this.request_abyssPrivate === request) this.request_abyssPrivate = undefined;
    if (this.thread_abyssPrivate.active === request) this.thread_abyssPrivate.active = undefined;
    if (!request.signal.aborted) this.thread_abyssPrivate.notify();
  }

  private async respond(user: RuleChatMessage, request: AbortController): Promise<void> {
    const thread = this.thread_abyssPrivate;
    const attached = this.ports.store.state.rules.find(
      (r) => r.definition.id === this.scope_abyssPrivate,
    );
    if (this.scope_abyssPrivate !== undefined && attached === undefined)
      throw Error('The attached rule was removed.');
    const previous = thread.historyFor(attached);
    const history = [...previous, atRevision(user, attached)];
    const result = await runRuleChat(this.ports, attached, history, request.signal);
    request.signal.throwIfAborted();
    const reply: RuleChatMessage = { role: 'assistant', text: result.text };
    thread.messages.push(reply);
    const contextReply = atRevision(
      { ...reply, text: result.text.slice(0, 2000) },
      result.applied ?? attached,
    );
    if (thread.recent === previous) thread.recent = [...history, contextReply].slice(-8);
    thread.active = undefined;
    if (result.applied !== undefined) {
      this.scope_abyssPrivate = result.applied.definition.id;
      this.onApply(result.applied.definition.id);
    }
  }

  async send(text: string): Promise<void> {
    const prompt = text.trim().slice(0, 4000),
      thread = this.thread_abyssPrivate;
    if (prompt === '' || this.closed || thread.active !== undefined) return;
    if (!this.ports.available()) {
      thread.error = 'Connect an AI provider in settings to use Rules chat.';
      thread.notify();
      return;
    }
    const request = new AbortController();
    this.request_abyssPrivate = thread.active = request;
    thread.error = undefined;
    thread.stopped = false;
    const user: RuleChatMessage = { role: 'user', text: prompt };
    thread.messages.push(user);
    thread.draft = '';
    thread.notify();
    try {
      await this.respond(user, request);
    } catch (cause) {
      if (!request.signal.aborted) this.failed(cause, prompt);
    } finally {
      this.finish(request);
    }
  }
}
