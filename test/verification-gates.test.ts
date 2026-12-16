// @vitest-environment node
import { parseYaml, Platform } from 'obsidian';
import { describe, expect, it } from 'vitest';
import { CHILD_PROCESS_TIMEOUT_MS } from './support/timeouts';

const loadNodeTools = async () => {
  if (!Platform.isDesktop) throw new Error('Verification gate tests require a desktop runtime');
  return Promise.all([
    import('node:child_process'),
    import('node:fs'),
    import('node:os'),
    import('node:path'),
  ]);
};
const [
  { spawnSync },
  { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync },
  { tmpdir },
  path,
] = await loadNodeTools();

const repositoryRoot = path.resolve(import.meta.dirname, '..');
const packageJson = JSON.parse(readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8')) as {
  scripts: Record<string, string>;
};
const scripts = packageJson.scripts;

function runGate(
  script: string,
  failCommand?: string,
): { status: number | null; commands: string[] } {
  const fixtureDirectory = mkdtempSync(path.join(tmpdir(), 'abyss-verification-gate-'));
  const repository = path.join(fixtureDirectory, 'repo');
  mkdirSync(path.join(repository, 'tooling'), { recursive: true });
  for (const file of ['verify-changes.mjs', 'verification-receipt.mjs']) {
    writeFileSync(
      path.join(repository, 'tooling', file),
      readFileSync(path.join(repositoryRoot, 'tooling', file)),
    );
  }
  const commandLog = path.join(fixtureDirectory, 'commands.log');
  const pnpmPath = path.join(fixtureDirectory, 'pnpm');
  // A POSIX shell stand-in for pnpm: the gate spawns it once per stage, and a shell starts in a
  // fraction of the time a Node process takes, which is what a busy machine stretches.
  writeFileSync(
    pnpmPath,
    `#!/bin/sh
if [ "$1" = run ] && [ "$2" = verify:checks ]; then exec /bin/sh -c "$VERIFY_CHECKS_SCRIPT"; fi
if [ "$1" = verify:shared ]; then exec /bin/sh -c "$SHARED_SCRIPT"; fi
if [ "$1" = verify:runtime ]; then exec /bin/sh -c "$RUNTIME_SCRIPT"; fi
command="$1"
if [ "$command" = 'release:artifacts' ]; then printf fresh > fresh-artifact; fi
if [ "$command" = 'lint:css:artifact' ] && [ ! -e fresh-artifact ]; then exit 2; fi
printf '%s\\n' "$command" >> "$COMMAND_LOG"
if [ -n "\${FAIL_COMMAND+set}" ] && [ "$command" = "$FAIL_COMMAND" ]; then exit 1; fi
exit 0
`,
  );
  chmodSync(pnpmPath, 0o755);

  const baseEnv = {
    ...process.env,
    COMMAND_LOG: commandLog,
    SHARED_SCRIPT: scripts['verify:shared'] ?? '',
    RUNTIME_SCRIPT: scripts['verify:runtime'] ?? '',
    VERIFY_CHECKS_SCRIPT: scripts['verify:checks'] ?? '',
    PATH: `${fixtureDirectory}${path.delimiter}${process.env['PATH'] ?? ''}`,
  };
  const env = failCommand === undefined ? baseEnv : { ...baseEnv, FAIL_COMMAND: failCommand };

  try {
    const result = spawnSync(script, {
      cwd: repository,
      encoding: 'utf8',
      env,
      shell: true,
    });
    const commands = existsSync(commandLog)
      ? readFileSync(commandLog, 'utf8').trim().split('\n').filter(Boolean)
      : [];
    return { status: result.status, commands };
  } finally {
    rmSync(fixtureDirectory, { recursive: true, force: true });
  }
}

describe('verification gates', () => {
  it(
    'stops the fast gate when CSS linting fails',
    () => {
      const result = runGate(scripts['verify:task'] ?? '', 'lint:css');

      expect(result.status).not.toBe(0);
      expect(result.commands).toContain('lint:css');
      expect(result.commands).not.toContain('test:affected');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'stops the fast gate when the architecture check fails',
    () => {
      const result = runGate(scripts['verify:task'] ?? '', 'arch');

      expect(result.status).not.toBe(0);
      expect(result.commands).toContain('arch');
      expect(result.commands).not.toContain('test:affected');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'stops the full gate when reviewed regex analysis fails',
    () => {
      const result = runGate(scripts['verify'] ?? '', 'lint:regex');
      expect(result.status).not.toBe(0);
      expect(result.commands).toEqual(['format:check', 'lint', 'lint:regex']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'stops the full gate when the Store review lint fails',
    () => {
      const result = runGate(scripts['verify'] ?? '', 'lint:store');

      expect(result.status).not.toBe(0);
      expect(result.commands).toContain('lint:store');
      expect(result.commands).not.toContain('typecheck');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'stops when artifact CSS fails after fresh generation',
    () => {
      const result = runGate(scripts['verify'] ?? '', 'lint:css:artifact');
      expect(result.status).not.toBe(0);
      expect(result.commands).toContain('release:artifacts');
      expect(result.commands).toContain('lint:css:artifact');
      expect(result.commands).not.toContain('release:check');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it('reserves affected tests for the development gate', () => {
    expect(scripts['verify:task']).toMatch(/&& pnpm test:affected$/u);
    expect(scripts['test:affected']).toBe('node tooling/verify-changes.mjs --affected');
    expect(scripts['test']).toBe('vitest run');
  });

  it('keeps standalone builds checked and both translation suites in coverage', () => {
    expect(scripts['build']).toBe('pnpm typecheck && pnpm build:bundle');
    expect(scripts['build:bundle']).toBe('node esbuild.config.mjs production');
    expect(scripts['i18n:check']).toBe('vitest run test/i18n-catalog.test.ts test/i18n.test.ts');
    expect(scripts['test:coverage']).toBe('vitest run --coverage');
  });

  it(
    'discovers both translation suites in the default Vitest project',
    () => {
      const result = spawnSync(
        process.execPath,
        ['node_modules/vitest/vitest.mjs', 'list', '--filesOnly'],
        {
          cwd: repositoryRoot,
          encoding: 'utf8',
        },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.split(/\r?\n/u)).toEqual(
        expect.arrayContaining(['test/i18n-catalog.test.ts', 'test/i18n.test.ts']),
      );
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it('lets only the audit job populate the shared pnpm store on a cache miss', () => {
    const workflow = readFileSync(path.join(repositoryRoot, '.github/workflows/ci.yml'), 'utf8');
    type Step = { uses?: string; with?: Record<string, string> };
    const { jobs } = parseYaml(workflow) as {
      jobs: Record<'runtime' | 'shared' | 'dependency-audit', { steps: Step[] }>;
    };
    const cacheSteps = (steps: Step[]) =>
      steps.filter(
        (step) =>
          step.uses?.startsWith('actions/cache') === true || step.with?.['cache'] !== undefined,
      );
    const writers = cacheSteps(jobs['dependency-audit'].steps);
    expect(writers).toHaveLength(1);
    expect(writers[0]?.uses).toMatch(/^actions\/cache@/u);
    expect(writers[0]?.with?.['key']).toContain("hashFiles('pnpm-lock.yaml')");
    for (const job of [jobs.runtime, jobs.shared]) {
      const readers = cacheSteps(job.steps);
      expect(readers).toHaveLength(1);
      expect(readers[0]?.uses).toMatch(/^actions\/cache\/restore@/u);
      expect(readers[0]?.with).toEqual(writers[0]?.with);
    }
  });

  it('keeps full coverage on both runtimes and shares the static checks and dependency audit', () => {
    const workflow = readFileSync(path.join(repositoryRoot, '.github/workflows/ci.yml'), 'utf8');
    expect(workflow).toContain('node-version: [22.x, 24.x]');
    expect(workflow).toContain('pnpm run ci --runtime');
    expect(workflow).toContain('pnpm run ci --shared');
    expect(workflow).toContain('pnpm audit:dependencies');
    expect(workflow).toContain('needs: [runtime, shared, dependency-audit]');
    for (const job of ['runtime', 'shared', 'dependency-audit']) {
      expect(workflow).toContain(`needs.${job}.result == 'success'`);
    }
    expect(workflow).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
    expect(scripts['verify:runtime']).toContain('pnpm test:coverage');
    expect(scripts['verify:shared']).toContain('pnpm lint &&');
  });

  it(
    'runs every established stage of the full verification gate',
    () => {
      const result = runGate(scripts['verify'] ?? '');

      expect(result.status).toBe(0);
      expect(result.commands).toEqual([
        'format:check',
        'lint',
        'lint:regex',
        'lint:css',
        'lint:store',
        'arch',
        'deadcode',
        'typecheck',
        'test:ai',
        'test:coverage',
        'build:bundle',
        'release:artifacts',
        'lint:css:artifact',
        'release:check',
        'audit:dependencies',
      ]);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
});
