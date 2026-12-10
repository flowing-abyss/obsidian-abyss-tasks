import workerSource from 'abyss-rules-worker';
import { createBrowserTaskScheduler } from '../browserTaskScheduler';
import type { RulePlanInput } from './ruleReconciliation';
import {
  runRuleWork,
  type RuleWorkMessage,
  type RuleWorkMode,
  type RuleWorkResult,
} from './ruleWork';

export type RuleCompute = (
  mode: RuleWorkMode,
  input: RulePlanInput,
  background: boolean,
  signal: AbortSignal,
) => Promise<RuleWorkResult>;

/** Each evaluation owns a cancellable worker; one blocked regex cannot occupy the renderer. */
export function createRuleComputer(owner: Window): RuleCompute {
  const scheduler = createBrowserTaskScheduler(owner),
    realm = owner as Window & typeof globalThis;
  return async (mode, input, background, signal) => {
    signal.throwIfAborted();
    if (!background) return runRuleWork(mode, input);
    const url = realm.URL.createObjectURL(
      new realm.Blob([workerSource()], { type: 'text/javascript' }),
    );
    let worker: Worker | undefined, timeout: number | undefined;
    const cancel = new AbortController();
    const abort = (): void => {
      cancel.abort(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    try {
      worker = new realm.Worker(url);
      const active = worker;
      const post = (message: RuleWorkMessage): void => {
        active.postMessage(message);
      };
      const outcome = new Promise<RuleWorkResult>((resolve, reject) => {
        active.onmessage = (event: MessageEvent<RuleWorkResult>) => {
          resolve(event.data);
        };
        active.onerror = () => {
          reject(Error('Could not run the Rules worker.'));
        };
        cancel.signal.addEventListener(
          'abort',
          () => {
            reject(
              Error(
                signal.aborted ? 'Rule evaluation cancelled.' : 'Rule evaluation took too long.',
              ),
            );
          },
          {
            once: true,
          },
        );
      });
      // Observe worker errors while the input is being streamed.
      void outcome.catch(() => undefined);
      const { facts, subjects, ...header } = input;
      post({ type: 'begin', mode, ...header });
      for (let offset = 0; offset < Math.max(facts.length, subjects.length); offset += 96) {
        signal.throwIfAborted();
        post({
          type: 'batch',
          facts: facts.slice(offset, offset + 96),
          subjects: subjects.slice(offset, offset + 96),
        });
        if (offset + 96 < Math.max(facts.length, subjects.length)) await scheduler.yield(signal);
      }
      timeout = owner.setTimeout(
        () => {
          cancel.abort();
        },
        Math.min(15000, 1800 + facts.length * 2),
      );
      post({ type: 'finish' });
      return await outcome;
    } finally {
      if (timeout !== undefined) owner.clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      worker?.terminate();
      realm.URL.revokeObjectURL(url);
    }
  };
}
