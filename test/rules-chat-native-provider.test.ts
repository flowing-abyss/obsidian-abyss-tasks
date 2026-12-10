import { Platform } from 'obsidian';
import { expect, it } from 'vitest';
import { parseArgs } from '../tooling/command-eval.mjs';
import { subscriptionModel } from '../tooling/command-subscription.mjs';
import { RequestBudget } from './command-live/safety';

it('lists rule intents offline and requires the development vault’s bounded subscription route', () => {
  expect(parseArgs(['--rules', '--list'])).toMatchObject({ rules: true, list: true });
  expect(parseArgs(['--rules', '--scripted'])).toMatchObject({ rules: true, scripted: true });
  expect(parseArgs(['--rules', '--model', 'gpt-6-luna'])).toMatchObject({
    rules: true,
    provider: 'chatgpt-plan',
    vault: 'dev-vault-tasks',
  });
  for (const extra of [
    ['--provider', 'openai', '--allow-paid'],
    ['--vault', 'production'],
    ['--max-requests', '61'],
    [],
  ]) {
    const prefix = extra.length !== 0 ? ['--model', 'gpt-6-luna'] : [];
    expect(() => parseArgs(['--rules', ...prefix, ...extra])).toThrow();
  }
});

it('checks the actual Command selection at dispatch and leaves its credentials inside the host', async () => {
  if (!Platform.isDesktop) throw Error('Requires desktop.');
  const [{ createRequire }, vm] = await Promise.all([import('node:module'), import('node:vm')]);
  const settings = { provider: 'chatgpt-plan', model: 'gpt-6-luna' };
  let available = true;
  let calls = 0;
  const plugin = {
    settings: { commandMode: settings },
    providerConnections: {
      availability: () => ({ agent: available }),
      model: () => ({
        doGenerate: async () => {
          calls++;
          return {
            content: [],
            usage: {},
            warnings: [],
            finishReason: { unified: 'stop', raw: 'stop' },
          };
        },
      }),
    },
  };
  const app = {
    vault: { getName: () => 'dev-vault-tasks' },
    plugins: { plugins: { 'abyss-tasks': plugin } },
  };
  const execute = async (code: string) =>
    await (vm.runInNewContext(`(async()=>{${code}})()`, {
      app,
      require: createRequire(import.meta.url),
      AbortSignal,
      AbortController,
      setInterval,
      clearInterval,
    }) as Promise<unknown>);
  const model = subscriptionModel('gpt-6-luna', new RequestBudget(4), execute, true);
  await expect(model.doGenerate({ prompt: [] })).resolves.toMatchObject({
    finishReason: { unified: 'stop' },
  });
  available = false;
  await expect(model.doGenerate({ prompt: [] })).rejects.toMatchObject({
    code: 'selection-unavailable',
  });
  available = true;
  settings.model = 'other';
  await expect(model.doGenerate({ prompt: [] })).rejects.toMatchObject({
    code: 'selection-mismatch',
  });
  settings.model = 'gpt-6-luna';
  settings.provider = 'openai';
  await expect(model.doGenerate({ prompt: [] })).rejects.toMatchObject({
    code: 'selection-mismatch',
  });
  expect(calls).toBe(1);
});
