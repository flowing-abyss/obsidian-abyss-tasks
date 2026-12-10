import { MockLanguageModelV4 } from 'ai/test';
import { seed } from './cases';

type Step = { tool: string; args: Record<string, unknown> } | string;
export const save = (patch: object, extra: object = {}): Step => ({
  tool: 'check_rule',
  args: { patch: JSON.stringify(patch), save: 'Saved.', ...extra },
});
const priority = save({ appendActions: [{ id: 'p', kind: 'setPriority', value: 'B' }] });
export const parentRule = (value: string) => ({
  name: value,
  when: { id: 'state', kind: 'predicate', field: 'category', op: 'equals', value },
  then: [
    { id: 'children', kind: 'setStatus', target: 'descendants', value: { defaultFor: value } },
  ],
});
const tagRule = {
  name: seed.name,
  when: { id: 'in', kind: 'predicate', field: 'tags', op: 'has', value: 'intake' },
  then: [{ id: 'out', kind: 'addTag', value: 'review' }],
};
const scripts: Record<string, Step[]> = {
  'tags-and-manual-edit': [
    save({ ...tagRule, then: [{ id: 'p', kind: 'setPriority', value: 'wrong' }] }),
    save(tagRule),
    priority,
    { tool: 'lookup', args: { name: 'attached' } },
    { tool: 'reply', args: { text: 'Explanation.' } },
  ],
  'paired-status-types': [
    save(parentRule('done'), {
      create: true,
      alsoCreate: [JSON.stringify(parentRule('cancelled'))],
    }),
  ],
  'blocker-due': [
    save({
      name: 'After unfinished blockers',
      when: { id: 'blocked', kind: 'predicate', field: 'blocking', op: 'equals', value: 'blocked' },
      then: [
        {
          id: 'due',
          kind: 'setDate',
          field: 'due',
          mode: 'set',
          source: { source: 'latestBlockerDue', offset: 1 },
        },
      ],
    }),
  ],
  'exact-status-timer': [
    { tool: 'lookup', args: { name: 'statusOptions' } },
    save({
      name: 'Review timer',
      when: { id: 'status', kind: 'predicate', field: 'status', op: 'equals', value: 'r' },
      then: [{ id: 'timer', kind: 'startTimer' }],
    }),
  ],
  'stale-attachment': [priority, 'Saved.', priority],
  advice: [{ tool: 'reply', args: { text: 'Explanation.' } }],
};

export function scripted(steps: readonly Step[]) {
  let index = 0;
  return new MockLanguageModelV4({
    doGenerate: async () => {
      const step = steps[index++];
      if (step === undefined) throw Error('Script exhausted.');
      const text = typeof step === 'string';
      return {
        content: text
          ? [{ type: 'text', text: step }]
          : [
              {
                type: 'tool-call',
                toolName: step.tool,
                toolCallId: crypto.randomUUID(),
                input: JSON.stringify(step.args),
              },
            ],
        finishReason: { unified: text ? 'stop' : 'tool-calls', raw: text ? 'stop' : 'tool_calls' },
        usage: {
          inputTokens: { total: 8, noCache: 8, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 8, text: 8, reasoning: 0 },
        },
        warnings: [],
      };
    },
  });
}
export function scriptedIntent(id: string) {
  return scripted(scripts[id] ?? []);
}
