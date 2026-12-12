import * as z from 'zod/v4';

const options = z.discriminatedUnion('provider', [
  z.object({
    provider: z.literal('offline'),
    vault: z.undefined().optional(),
    model: z.undefined().optional(),
  }),
  z.object({
    provider: z.literal('chatgpt-plan'),
    vault: z.literal('dev-vault-tasks'),
    model: z.literal('gpt-6-luna'),
  }),
]);

/** @param {string[]} args */
export function parseOptions(args) {
  /** @type {Map<string,string>} */
  const flags = new Map();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--') continue;
    if (
      flag === undefined ||
      !['--provider', '--vault', '--model', '--max-requests', '--skill', '--cases'].includes(
        flag,
      ) ||
      flags.has(flag)
    )
      throw new Error('Invalid option');
    const value = flag === '--skill' ? 'true' : args[++i];
    if (!value || value.startsWith('--')) throw new Error('Missing option value');
    flags.set(flag, value);
  }
  const provider = flags.get('--provider') ?? 'offline';
  const vault = flags.get('--vault');
  const model = flags.get('--model');
  return {
    ...options.parse({ provider, vault, model }),
    cases: (flags.get('--cases') ?? 'all').split(','),
    maxRequests: z.coerce
      .number()
      .int()
      .min(1)
      .max(60)
      .parse(flags.get('--max-requests') ?? 30),
    skill: flags.has('--skill'),
  };
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    parseOptions(args);
    process.env['COMMAND_EVAL_SUITE'] = 'mcp';
    process.env['MCP_EVAL_ARGS'] = JSON.stringify(args);
    const { startVitest } = await import('vitest/node');
    const runner = await startVitest([], {
      config: 'vitest.command-live.config.ts',
      watch: false,
      run: true,
    });
    await runner.close();
  } catch {
    process.stderr.write(
      'Invalid MCP evaluation options or launcher failure. See MCP_EVALUATION.md.\n',
    );
    process.exitCode = 1;
  }
}
