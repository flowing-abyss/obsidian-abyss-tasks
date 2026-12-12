import { defineConfig } from 'vitest/config';
import base from './vitest.config.ts';
const suite = process.env['COMMAND_EVAL_SUITE'];
function liveSuite(): string {
  if (suite === 'mcp') return 'test/mcp-live/live.ts';
  return suite === 'rules' ? 'test/rules-chat-intents/live.ts' : 'test/command-live/live.ts';
}
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: [liveSuite()],
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 3_600_000,
    hookTimeout: 30_000,
  },
});
