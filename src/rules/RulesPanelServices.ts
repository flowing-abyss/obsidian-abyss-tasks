import type { PreviewEdits } from './rulePreview';
import type { RuleDefinition, RuleStatusCatalog } from './ruleSchema';
import type { RulesRuntime, RuleVaultTask } from './RulesRuntime';
import type { RulesStore } from './RuleStore';
import type { RulePreview } from './ruleWork';

export interface RuleChatMessage {
  role: 'assistant' | 'user';
  text: string;
}
export interface RuleChatState {
  messages: readonly RuleChatMessage[];
  draft: string;
  busy: boolean;
  stopped: boolean;
  ruleId: string | undefined;
  available: boolean;
  error?: string;
}
export interface RuleChatApi {
  readonly state: RuleChatState;
  subscribe(listener: () => void): () => void;
  attach(id: string | undefined): void;
  detach(): void;
  setDraft(text: string): void;
  stop(): void;
  reset(): void;
  send(text: string): Promise<void>;
  dispose(): void;
}
export interface RulesPanelServices {
  store: RulesStore;
  runtime: RulesRuntime;
  statuses(): RuleStatusCatalog;
  openSource(task: RuleVaultTask, signal: AbortSignal): Promise<boolean>;
  preview(rule: RuleDefinition, signal: AbortSignal, edits?: PreviewEdits): Promise<RulePreview>;
  createChat(onApply: (ruleId: string) => void, editor?: symbol): RuleChatApi;
  id(): string;
}
