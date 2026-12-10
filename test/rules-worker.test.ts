import source from 'abyss-rules-worker';
import fc from 'fast-check';
import { Worker } from 'node:worker_threads';
import { expect, it } from 'vitest';
import type { RuleFact } from '../src/rules/ruleFacts';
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
it(
  'runs the shipped worker without Obsidian and returns the same plan as the inline evaluator for streamed facts',
  async () => {
    const worker = new Worker(
      `const {parentPort}=require('node:worker_threads');global.self={postMessage:r=>parentPort.postMessage(r)};\n${source()}\nparentPort.on('message', data=>self.onmessage({data}));`,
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
            const reply = new Promise<RuleWorkResult>((resolve, reject) => {
              worker.once('message', resolve);
              worker.once('error', reject);
            });
            worker.postMessage({
              type: 'begin',
              mode: 'plan',
              ...inspection,
              rules: [rule],
              today: input.today,
              statuses: input.statuses,
            });
            for (const fact of facts)
              worker.postMessage({ type: 'batch', facts: [fact], subjects: [fact.id] });
            worker.postMessage({ type: 'finish' });
            expect(await reply).toEqual(runRuleWork('plan', input));
            worker.removeAllListeners('error');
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
