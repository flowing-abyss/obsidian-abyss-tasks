import source from 'abyss-rules-worker';
import fc from 'fast-check';
import { Worker } from 'node:worker_threads';
import { expect, it } from 'vitest';
import type { RuleFact } from '../src/rules/ruleFacts';
import type { RulePlanInput } from '../src/rules/ruleReconciliation';
import { exampleRuleStatuses, type RuleDefinition } from '../src/rules/ruleSchema';
import { runRuleWork, type RuleWorkResult } from '../src/rules/ruleWork';
import { CHILD_PROCESS_TIMEOUT_MS } from './support/timeouts';

const rule: RuleDefinition = {
  id: 'books',
  name: 'Books',
  when: {
    kind: 'group',
    id: 'w',
    match: 'all',
    children: [{ kind: 'predicate', id: 'p', field: 'title', op: 'regex', value: '^Read' }],
  },
  then: [{ id: 'a', kind: 'addTag', value: '#reading' }],
};
async function streamedPlan(worker: Worker, input: RulePlanInput): Promise<RuleWorkResult> {
  const { facts, subjects, ...header } = input;
  const reply = new Promise<RuleWorkResult>((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
  });
  worker.postMessage({ type: 'begin', mode: 'plan', ...header });
  for (const [i, fact] of facts.entries())
    worker.postMessage({ type: 'batch', facts: [fact], subjects: [subjects[i]] });
  worker.postMessage({ type: 'finish' });
  try {
    return await reply;
  } finally {
    worker.removeAllListeners('error');
  }
}
it(
  'runs the shipped worker without Obsidian and returns the same plan as the inline evaluator for streamed facts',
  async () => {
    const worker = new Worker(
      `const {parentPort}=require('node:worker_threads');global.self={postMessage:r=>parentPort.postMessage(r)};\n${source()}\nparentPort.on('message', data=>self.onmessage(new MessageEvent('message', {data})));`,
      { eval: true },
    );
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.array(fc.boolean(), { minLength: 1, maxLength: 20 }),
          fc.boolean(),
          async (flags, inspect) => {
            const facts: RuleFact[] = flags.map((matched, n) => ({
              id: String(n),
              filePath: 'QA.md',
              line: n,
              title: matched ? 'Read' : 'Write',
              status: ' ',
              priority: 'D',
              tags: [],
              onCompletion: 'keep',
              dependsOn: [],
              comments: [],
              running: false,
              linkedNotes: [],
            }));
            const inspection = inspect ? { inspectRule: rule.id } : {};
            const input = {
              ...inspection,
              facts,
              subjects: facts.map((f) => f.id),
              rules: [rule],
              today: '2026-12-10',
              statuses: exampleRuleStatuses,
            };
            expect(await streamedPlan(worker, input)).toEqual(runRuleWork('plan', input));
            const assign: RuleDefinition = {
              ...rule,
              id: 'assign',
              then: [{ id: 'high', kind: 'setPriority', value: 'A' }],
            };
            const reset: RuleDefinition = {
              ...rule,
              id: 'reset',
              then: [{ id: 'clear', kind: 'setPriority', value: 'D' }],
            };
            const consume: RuleDefinition = {
              ...rule,
              when: {
                ...rule.when,
                children: [
                  { id: 'high', kind: 'predicate', field: 'priority', op: 'equals', value: 'A' },
                ],
              },
            };
            const affected = facts.filter((f) => f.title === 'Read').map((f) => f.id);
            for (const [rules, targets] of [
              [[assign, consume, reset], affected],
              [[assign, reset, consume], []],
            ] as const) {
              const result = await streamedPlan(worker, { ...input, rules });
              if (result.mode !== 'plan')
                throw Error('Expected the shipped worker to return a plan.');
              expect(result.plan.issues).toEqual([]);
              if (inspect)
                expect(result.plan.inspection).toEqual({ matches: targets, changes: targets });
              else
                expect(result.plan.intents.map((i) => [i.ruleId, i.targetId, i.after])).toEqual(
                  targets.map((id) => [rule.id, id, ['#reading']]),
                );
            }
          },
        ),
        { numRuns: 16 },
      );
    } finally {
      await worker.terminate();
    }
  },
  CHILD_PROCESS_TIMEOUT_MS,
);
