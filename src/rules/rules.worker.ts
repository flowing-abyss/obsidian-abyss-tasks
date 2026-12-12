import type { RuleFact } from './ruleFacts';
import { runRuleWork, type RuleWorkMessage, type RuleWorkResult } from './ruleWork';
let header: Extract<RuleWorkMessage, { type: 'begin' }> | undefined;
let facts: RuleFact[] = [],
  subjects: string[] = [];

// A dedicated worker receives messages on its implicit port, with no window origin or source.
function receive(event: MessageEvent<RuleWorkMessage>): void {
  if (event.origin !== '' || event.source !== null) return;
  const data = event.data;
  switch (data.type) {
    case 'begin':
      header = data;
      facts = [];
      subjects = [];
      return;
    case 'batch':
      facts.push(...data.facts);
      subjects.push(...data.subjects);
      return;
    case 'finish':
      if (header === undefined) return;
      try {
        const reply: RuleWorkResult = runRuleWork(header.mode, { ...header, facts, subjects });
        self.postMessage(reply);
      } catch (cause) {
        self.postMessage({
          mode: 'error',
          message: cause instanceof Error ? cause.message : 'Rule evaluation failed.',
        } satisfies RuleWorkResult);
      } finally {
        header = undefined;
        facts = [];
        subjects = [];
      }
  }
}

if (!Reflect.has(self, 'document')) self.onmessage = receive;
