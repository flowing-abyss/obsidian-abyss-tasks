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
if [ "$1" = verify:static ]; then exec /bin/sh -c "$STATIC_SCRIPT"; fi
if [ "$1" = verify:bundle ]; then exec /bin/sh -c "$BUNDLE_SCRIPT"; fi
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
    STATIC_SCRIPT: scripts['verify:static'] ?? '',
    BUNDLE_SCRIPT: scripts['verify:bundle'] ?? '',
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
  it('uses master CI for release preparation and restricts draft creation to verified builds', () => {
    type Job = {
      needs?: string;
      permissions?: Record<string, string>;
      steps: Array<{ run?: string; uses?: string }>;
    };
    const workflow = (name: string) =>
      parseYaml(readFileSync(path.join(repositoryRoot, '.github/workflows', name), 'utf8')) as {
        jobs: Record<'prepare' | 'verify' | 'build', Job>;
      };
    const { prepare } = workflow('prepare-release.yml').jobs;
    const { verify, build } = workflow('release.yml').jobs;
    const commands = (job: Job) => job.steps.map((step) => step.run ?? '').join('\n');
    for (const job of [prepare, verify]) {
      expect(job.permissions?.['actions']).toBe('read');
      expect(commands(job)).toContain('release-automation.mjs wait-ci');
      expect(commands(job)).not.toMatch(/\bpnpm\b/u);
    }
    expect(verify.permissions?.['contents']).toBe('read');
    expect(build.needs).toBe('verify');
    expect(
      commands(build)
        .split('\n')
        .filter((line) => line.startsWith('pnpm ')),
    ).toEqual(['pnpm install --frozen-lockfile', 'pnpm run verify:bundle --release-ready']);
    expect(build.steps.some((step) => step.uses?.startsWith('obsidianmd/') === true)).toBe(false);
  });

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

  it('bounds the number of type-aware ESLint workers and keeps warnings fatal', () => {
    expect(scripts['lint']).toBe('eslint . --max-warnings 0 --concurrency 2');
  });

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
      jobs: Record<'runtime' | 'shared' | 'lint' | 'shard' | 'dependency-audit', { steps: Step[] }>;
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
    for (const job of [jobs.runtime, jobs.shared, jobs.lint, jobs.shard]) {
      const readers = cacheSteps(job.steps);
      expect(readers).toHaveLength(1);
      expect(readers[0]?.uses).toMatch(/^actions\/cache\/restore@/u);
      expect(readers[0]?.with).toEqual(writers[0]?.with);
    }
  });

  it('requires both coverage blobs for each Node version before merging', () => {
    const workflow = readFileSync(path.join(repositoryRoot, '.github/workflows/ci.yml'), 'utf8');
    const { jobs } = parseYaml(workflow) as {
      jobs: Record<
        'shard' | 'runtime',
        {
          needs?: string;
          strategy: { matrix: Record<string, unknown> };
          steps: Array<{ uses?: string; with?: Record<string, unknown> }>;
        }
      >;
    };
    expect(jobs.shard.strategy.matrix).toEqual({ 'node-version': ['22.x', '24.x'], shard: [1, 2] });
    expect(jobs.runtime.strategy.matrix['node-version']).toEqual(
      jobs.shard.strategy.matrix['node-version'],
    );
    expect(jobs.runtime.needs).toBe('shard');
    expect(
      jobs.shard.steps.find((step) => step.uses?.startsWith('actions/upload-artifact@') === true)
        ?.with,
    ).toMatchObject({
      name: 'vitest-${{ matrix.node-version }}-${{ matrix.shard }}',
      'if-no-files-found': 'error',
    });
    expect(
      jobs.runtime.steps.find(
        (step) => step.uses?.startsWith('actions/download-artifact@') === true,
      )?.with,
    ).toMatchObject({
      pattern: 'vitest-${{ matrix.node-version }}-*',
      'merge-multiple': true,
      path: 'docs/vitest-archives',
      'skip-decompress': true,
      'digest-mismatch': 'error',
    });
    expect(workflow).toContain('pnpm run ci --shard');
    expect(workflow).toContain('for shard in 1 2; do');
    expect(workflow).toContain('vitest-${{ matrix.node-version }}-$shard.zip');
    expect(workflow).toContain(
      'unzip -p "$archive" "$shard.json" > "docs/vitest-blobs/$shard.json"',
    );
    for (const index of [1, 2]) {
      expect(workflow).toContain(`test -s docs/vitest-blobs/${index}.json`);
    }
    expect(scripts['test:shard']).toContain('--reporter=blob');
    expect(scripts['test:merge']).toContain(
      'vitest run --merge-reports=docs/vitest-blobs --coverage',
    );
  });

  it('keeps full coverage on both runtimes and shares the static checks and dependency audit', () => {
    const workflow = readFileSync(path.join(repositoryRoot, '.github/workflows/ci.yml'), 'utf8');
    expect(workflow).toContain('node-version: &runtimes [22.x, 24.x]');
    expect(workflow).toContain('pnpm run ci --runtime');
    expect(workflow).toContain('pnpm run ci --shared');
    expect(workflow).toContain('pnpm audit:dependencies');
    expect(workflow).toContain('pnpm run ci --lint');
    expect(workflow).toContain('needs: [runtime, shared, lint, shard, dependency-audit]');
    for (const job of ['runtime', 'shared', 'lint', 'shard', 'dependency-audit']) {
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
