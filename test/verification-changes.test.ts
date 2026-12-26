// @vitest-environment node
import { Platform } from 'obsidian';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CHILD_PROCESS_TIMEOUT_MS } from './support/timeouts';

const loadNodeTools = async () => {
  if (!Platform.isDesktop) throw new Error('Verification tests require a desktop runtime');
  return Promise.all([
    import('node:child_process'),
    import('node:fs'),
    import('node:os'),
    import('node:path'),
  ]);
};
const [
  { execFileSync, spawn, spawnSync },
  {
    chmodSync,
    copyFileSync,
    existsSync,
    linkSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    renameSync,
    rmSync,
    statSync,
    symlinkSync,
    utimesSync,
    writeFileSync,
  },
  { tmpdir },
  path,
] = await loadNodeTools();
const runner = path.resolve(import.meta.dirname, '../tooling/verify-changes.mjs');
const localGitVariables = execFileSync('git', ['rev-parse', '--local-env-vars'], {
  encoding: 'utf8',
})
  .trim()
  .split('\n');
const cleanEnvironment = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !localGitVariables.includes(name) && !/^(?:GITHUB_|GH_)/u.test(name),
  ),
);
const manifest = {
  id: 'fixture',
  name: 'Fixture',
  author: 'Author',
  description: 'Fixture plugin.',
  version: '1.0.0',
  minAppVersion: '1.0.0',
  isDesktopOnly: false,
};
const packageMetadata = {
  name: 'fixture',
  version: '1.0.0',
  license: 'MIT',
  repository: { type: 'git', url: 'git@github.com:test/plugin.git' },
  dependencies: { example: '1.0.0' },
};
interface VerificationPlan {
  mode: 'light' | 'full';
  reason: string;
  commands: string[][];
}
interface Invocation {
  script?: string;
  args?: string[];
  event?: Record<string, unknown>;
  env?: Record<string, string | undefined>;
  input?: string;
}
let directory = '';
let repository = '';
let base = '';

function git(...args: string[]): string {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.com',
      '-c',
      'commit.gpgsign=false',
      '-c',
      `core.hooksPath=${path.join(directory, 'no-hooks')}`,
      ...args,
    ],
    { cwd: repository, env: cleanEnvironment, encoding: 'utf8', stdio: 'pipe' },
  ).trim();
}
function writeFiles(files: Record<string, string | null>): void {
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(repository, name);
    if (content === null) rmSync(target);
    else {
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
  }
}
function commit(files: Record<string, string | null>): string {
  writeFiles(files);
  git('add', '-A');
  git('commit', '-qm', 'chore: fixture');
  return git('rev-parse', 'HEAD');
}
function versionBump(): Record<string, string> {
  return {
    'package.json': JSON.stringify({ ...packageMetadata, version: '1.0.1' }),
    'manifest.json': JSON.stringify({ ...manifest, version: '1.0.1' }),
    'versions.json': '{"1.0.0":"1.0.0","1.0.1":"1.0.0"}',
  };
}
function releases(value: unknown): void {
  writeFileSync(path.join(directory, 'releases.json'), JSON.stringify(value));
}
function invocationEnvironment(options: Invocation) {
  const eventPath = path.join(directory, 'event.json');
  writeFileSync(
    eventPath,
    JSON.stringify(
      options.event ?? {
        before: base,
        after: git('rev-parse', 'HEAD'),
      },
    ),
  );
  return {
    ...cleanEnvironment,
    PATH: `${path.join(directory, 'bin')}${path.delimiter}${cleanEnvironment['PATH'] ?? ''}`,
    GITHUB_EVENT_NAME: 'push',
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_REF_TYPE: 'branch',
    GITHUB_REPOSITORY: 'test/plugin',
    COMMAND_LOG: path.join(directory, 'commands.log'),
    RELEASES_FILE: path.join(directory, 'releases.json'),
    CONFIG_FILE: path.join(directory, 'pnpm-config.json'),
    AUDIT_GENERATION_FILE: path.join(directory, 'audit-generation'),
    ...options.env,
  };
}
function invoke(options: Invocation = {}) {
  const env = invocationEnvironment(options);
  const flags = options.args ?? ['--plan'];
  return spawnSync(
    options.script === undefined ? process.execPath : '/bin/sh',
    options.script === undefined
      ? [runner, ...flags]
      : ['-c', `${options.script} "$@"`, 'verification-fixture', ...flags],
    {
      cwd: repository,
      encoding: 'utf8',
      ...(options.input === undefined ? {} : { input: options.input }),
      env,
    },
  );
}
function plan(options: Invocation = {}): VerificationPlan {
  const result = invoke(options);
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as VerificationPlan;
}
function pushedRef(remote: string, name = 'refs/heads/master'): string {
  return `${name} ${git('rev-parse', 'HEAD')} ${name} ${remote}\n`;
}

beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'abyss-verification-changes-'));
  repository = path.join(directory, 'repo');
  mkdirSync(repository);
  mkdirSync(path.join(directory, 'bin'));
  git('init', '-q', '-b', 'master');
  base = commit({
    'package.json': JSON.stringify(packageMetadata),
    'manifest.json': JSON.stringify(manifest),
    'versions.json': '{"1.0.0":"1.0.0"}',
    'README.md': '# Fixture\n',
    'ARCHITECTURE.md': '# Architecture\n',
    LICENSE: 'MIT\n',
    'src/main.ts': 'export {};\n',
    '.gitignore': 'node_modules/\nmain.js\ndist/\ncoverage/\n',
  });
  writeFiles({
    'node_modules/.modules.yaml': 'layoutVersion: 5\n',
    'node_modules/.pnpm/lock.yaml': 'lockfileVersion: 9\n',
    'node_modules/example/index.js': 'export const value = 1;\n',
  });
  git('tag', '1.0.0');
  git('update-ref', 'refs/remotes/origin/master', base);
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/master');
  releases([{ tag_name: '1.0.0', draft: false, prerelease: false, published_at: '2026-10-01' }]);
  writeFileSync(path.join(directory, 'pnpm-config.json'), '{}');
  writeFileSync(
    path.join(directory, 'bin', 'gh'),
    `#!/bin/sh
if [ "$RELEASE_API_FAILURE" = yes ]; then exit 1; fi
cat "$RELEASES_FILE"
`,
    { mode: 0o755 },
  );
  writeFileSync(
    path.join(directory, 'bin', 'pnpm'),
    `#!/bin/sh
if [ "$1 $2 $3" = 'exec vitest list' ]; then
  [ "$6" = --changed ] && [ "$7" = "$EXPECTED_BASE" ] || exit 29
  printf '%s' "$SELECTED_TESTS"
  exit 0
fi
if [ "$*" = '--version' ]; then printf '12.15.0\\n'; exit 0; fi
if [ "$*" = 'config list --json' ]; then cat "$CONFIG_FILE"; exit 0; fi
printf '%s\\n' "$*" >> "$COMMAND_LOG"
if [ -n "$SINCE_MAP" ] && [ ! -f "$SINCE_MAP" ]; then
  case "$*" in
    'exec eslint src/obsidianMoment.ts --max-warnings 0'|'run verify:checks')
      mkdir -p "$(dirname "$SINCE_MAP")"
      printf map > "$SINCE_MAP" ;;
  esac
fi
if [ "$*" = 'run verify:checks' ] && [ "$HOLD_RUN" = yes ]; then
  printf ready > "$HOLD_DIRECTORY/ready"
  count=0
  while [ ! -f "$HOLD_DIRECTORY/resume" ]; do
    count=$((count+1)); if [ "$count" -gt 1000 ]; then exit 25; fi
    sleep 0.01
  done
fi
if [ "$*" = "$FAIL_COMMAND" ]; then exit 23; fi
if [ -f "$FAIL_COMMAND_FILE" ] && [ "$*" = "$(cat "$FAIL_COMMAND_FILE")" ]; then exit 23; fi
case "$*" in
  'run build'|'run verify'|'run verify:checks') printf fresh > main.js ;;
esac
case "$*" in
  'run release:artifacts'|'run verify'|'run verify:checks') mkdir -p dist; printf fresh > dist/styles.css ;;
esac
if [ "$CHANGE_SOURCE" = yes ]; then printf changed > src/main.ts; fi
if [ "$*" = 'run audit:dependencies' ] && [ -f "$AUDIT_GENERATION_FILE" ]; then
  printf newer-run > .git/abyss-verification/generation
fi
if [ "$*" = 'run lint:css:artifact' ] && [ ! -f dist/styles.css ]; then exit 24; fi
`,
    { mode: 0o755 },
  );
}, CHILD_PROCESS_TIMEOUT_MS);
afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function localOptions(options: Invocation): Invocation {
  return {
    ...options,
    env: {
      GITHUB_EVENT_NAME: undefined,
      GITHUB_EVENT_PATH: undefined,
      GITHUB_REF_TYPE: undefined,
      GITHUB_REPOSITORY: undefined,
      GITHUB_ACTIONS: undefined,
      CI: undefined,
      FAIL_COMMAND_FILE: path.join(directory, 'fail-command'),
      ...options.env,
    },
  };
}

function localInvocation(options: Invocation) {
  return invoke(localOptions(options));
}

function verified(options: Invocation = {}): void {
  const result = localInvocation({ ...options, args: ['--full'] });
  expect(result.status, result.stderr).toBe(0);
}

function push(options: Invocation = {}) {
  return localInvocation({ args: ['--pre-push'], input: pushedRef(base), ...options });
}

function commands(): string[] {
  return readFileSync(path.join(directory, 'commands.log'), 'utf8').trim().split('\n');
}

function releasePush(version = '1.0.1'): string {
  const ref = `refs/tags/${version}`;
  git('tag', '-a', version, '-m', version);
  return `${pushedRef(base)}${ref} ${git('rev-parse', ref)} ${ref} ${'0'.repeat(40)}\n`;
}

describe('local release verification reuse', () => {
  it(
    'runs the full suite once across verify, release preparation and a tagged version bump',
    () => {
      commit({ 'src/main.ts': 'changed\n' });
      const manager = path.join(directory, 'bin', 'pnpm');
      const alias = path.join(directory, 'pnpm');
      symlinkSync(manager, alias);
      verified({ env: { npm_execpath: manager, GIT_SSH_COMMAND: undefined } });
      const env = {
        npm_execpath: alias,
        GIT_SSH_COMMAND: 'ssh -o ServerAliveInterval=30 -o ServerAliveCountMax=6',
      };
      const prepared = localInvocation({ args: ['--prepare-release'], env });
      expect(prepared.status, prepared.stderr).toBe(0);
      commit(versionBump());
      const result = push({ input: releasePush(), env });
      expect(result.status, result.stderr).toBe(0);
      expect(commands()).toEqual([
        'run verify:checks',
        'run verify:bundle',
        'exec prettier --check package.json manifest.json versions.json',
        'exec eslint package.json manifest.json --max-warnings 0',
        'run release:check --release-ready',
        'run audit:dependencies',
      ]);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'accepts a fresh verification of the tagged commit when retrying the tag alone',
    () => {
      commit({ 'src/main.ts': 'changed\n' });
      commit(versionBump());
      const input = releasePush().slice(pushedRef(base).length);
      verified();
      const result = push({ input });
      expect(result.status, result.stderr).toBe(0);
      expect(commands()).not.toContain('run verify');
      expect(commands()).toContain('run release:check --release-ready');
      expect(commands()).toContain('run audit:dependencies');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'requires a full run if a bump reorders the approved dependencies',
    () => {
      const metadata = { ...packageMetadata, dependencies: { a: '1', b: '2' } };
      commit({ 'package.json': JSON.stringify(metadata) });
      verified();
      commit({
        ...versionBump(),
        'package.json': JSON.stringify({
          ...metadata,
          version: '1.0.1',
          dependencies: { b: '2', a: '1' },
        }),
      });
      expect(push({ input: releasePush() }).status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it.each([
    'source',
    'package',
    'history',
    'environment',
    'artifact',
    'tag',
    'extra ref',
    'CI',
    'working manifest',
  ])(
    'falls back to full verification for a changed %s',
    (change) => {
      commit({ 'src/main.ts': 'changed\n' });
      verified();
      const bump = versionBump();
      if (change === 'source') bump['src/main.ts'] = 'another change\n';
      if (change === 'package')
        bump['package.json'] = JSON.stringify({
          ...packageMetadata,
          version: '1.0.1',
          scripts: {},
        });
      if (change === 'history') bump['versions.json'] = '{"1.0.0":"0.9.9","1.0.1":"1.0.0"}';
      commit(bump);
      if (change === 'working manifest') writeFiles({ 'manifest.json': JSON.stringify(manifest) });
      if (change === 'artifact') writeFiles({ 'main.js': 'different' });
      let input = releasePush(change === 'tag' ? '1.0.2' : '1.0.1');
      if (change === 'extra ref') input += pushedRef(base, 'refs/heads/another');
      const env = {
        ...(change === 'environment' && { NODE_ENV: 'another' }),
        ...(change === 'CI' && { CI: 'true' }),
      };
      expect(push({ input, env }).status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'blocks a tagged release when the verification changes during the audit',
    () => {
      commit({ 'src/main.ts': 'changed\n' });
      verified();
      commit(versionBump());
      writeFileSync(path.join(directory, 'audit-generation'), 'change');
      const result = push({ input: releasePush() });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('changed during pre-push');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
});

describe('full verification reuse', () => {
  it(
    'reuses verified additions and deletions after committing the same contents',
    () => {
      writeFiles({ 'src/main.ts': null, 'src/new.ts': 'export const value = 1;\n' });
      verified();
      commit({});

      const result = push();
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('Reusing successful full verification');
      expect(commands()).toEqual(['run verify:checks', 'run audit:dependencies']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'always reruns an explicitly requested full verification',
    () => {
      verified();
      verified();
      expect(commands()).toEqual(['run verify:checks', 'run verify:checks']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it.each(['src/main.ts', 'test/new.test.ts', 'tooling/new.mjs', 'pnpm-lock.yaml', 'styles.css'])(
    'requires another full run when %s changes',
    (file) => {
      verified();
      commit({ [file]: 'changed\n' });
      expect(push().status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'detects installed dependency edits even when their timestamps are restored',
    () => {
      commit({ 'src/main.ts': 'changed\n' });
      verified();
      const file = path.join(repository, 'node_modules/example/index.js');
      const before = statSync(file);
      writeFileSync(file, 'export const value = 2;\n');
      utimesSync(file, before.atime, before.mtime);
      expect(push().status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'records a cold install once and still detects edits to the Obsidian API map',
    () => {
      const modules = 'node_modules/.pnpm/obsidian@fixture/node_modules';
      writeFiles({ [`${modules}/obsidian/obsidian.d.ts`]: 'fixture' });
      symlinkSync(
        '.pnpm/obsidian@fixture/node_modules/obsidian',
        path.join(repository, 'node_modules/obsidian'),
      );
      const env = {
        SINCE_MAP: path.join(repository, modules, '.cache/eslint-plugin-obsidianmd/since-map.json'),
      };
      commit({ 'src/main.ts': 'committed' });
      verified({ env });
      expect(push({ env }).status).toBe(0);
      expect(commands()).toEqual([
        'exec eslint src/obsidianMoment.ts --max-warnings 0',
        'run verify:checks',
        'run audit:dependencies',
      ]);
      verified({ env });
      writeFileSync(env.SINCE_MAP, 'edited');
      expect(push({ env }).status).toBe(0);
      expect(commands().slice(3)).toEqual(['run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it.each(['.vite/vitest/results.json', '.vitest-cache/module'])(
    'ignores generated Vitest cache %s while hashing installed dependencies',
    (cache) => {
      commit({ 'src/main.ts': 'changed\n' });
      verified();
      writeFiles({ [`node_modules/${cache}`]: '{"cached":true}\n' });
      expect(push().status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run audit:dependencies']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it.each(['main.js', 'dist/styles.css'])(
    'rejects changed artifact %s',
    (file) => {
      commit({ 'src/main.ts': 'changed\n' });
      verified();
      writeFiles({ [file]: 'changed\n' });
      expect(push().status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'does not reuse a verification of uncommitted content for the pushed commit',
    () => {
      writeFiles({ 'src/main.ts': 'changed\n' });
      verified();
      expect(push().status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'invalidates earlier success when a later full verification fails',
    () => {
      commit({ 'src/main.ts': 'changed\n' });
      verified();
      writeFileSync(path.join(directory, 'fail-command'), 'run verify:checks');
      expect(localInvocation({ args: ['--full'] }).status).toBe(23);
      rmSync(path.join(directory, 'fail-command'));
      expect(push().status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'does not record success if inputs change during the full run',
    () => {
      verified({ env: { CHANGE_SOURCE: 'yes' } });
      commit({});
      expect(push({ env: { CHANGE_SOURCE: 'yes' } }).status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it.each(['missing', 'malformed', 'expired', 'future'])(
    'requires a full run for a %s receipt',
    (kind) => {
      commit({ 'src/main.ts': 'changed\n' });
      verified();
      const file = path.join(repository, '.git/abyss-verification/success.json');
      if (kind === 'missing') rmSync(file);
      else if (kind === 'malformed') writeFileSync(file, '{');
      else {
        const receipt = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
        receipt['finishedAt'] = Date.now() + (kind === 'expired' ? -86_400_001 : 60_000);
        writeFileSync(file, JSON.stringify(receipt));
      }
      expect(push().status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'invalidates a receipt when the effective test environment changes',
    () => {
      commit({ 'src/main.ts': 'changed\n' });
      verified({ env: { TZ: 'UTC' } });
      const result = push({ env: { TZ: 'Asia/Novosibirsk' } });
      expect(result.status).toBe(0);
      expect(result.stderr).toContain('Verification inputs changed');
      expect(result.stderr).not.toContain('Asia/Novosibirsk');
      expect(commands()).toEqual(['run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'still blocks a reused verification when the fresh dependency audit fails',
    () => {
      commit({ 'src/main.ts': 'changed\n' });
      verified();
      writeFileSync(path.join(directory, 'fail-command'), 'run audit:dependencies');
      expect(push().status).toBe(23);
      expect(commands()).toEqual(['run verify:checks', 'run audit:dependencies']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'never consumes local proof in CI',
    () => {
      commit({ 'src/main.ts': 'changed\n' });
      verified();
      expect(push({ env: { CI: 'true', GITHUB_ACTIONS: 'true' } }).status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'invalidates earlier success when a later full CI run fails in the same checkout',
    () => {
      commit({ 'src/main.ts': 'changed\n' });
      verified();
      writeFileSync(path.join(directory, 'fail-command'), 'run verify:checks');
      expect(localInvocation({ args: ['--full'], env: { CI: 'true' } }).status).toBe(23);
      rmSync(path.join(directory, 'fail-command'));
      expect(push().status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'never consumes local proof for --release',
    () => {
      commit({ 'src/main.ts': 'changed\n' });
      verified();
      expect(localInvocation({ args: ['--release'] }).status).toBe(0);
      expect(commands()).toEqual([
        'run verify:checks',
        'run verify',
        'run release:check --release-ready',
      ]);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'does not reuse a lightweight tag without a version bump',
    () => {
      commit({ 'src/main.ts': 'changed\n' });
      verified();
      expect(push({ input: pushedRef('0'.repeat(40), 'refs/tags/1.0.1') }).status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'detects a tag destination even when the local ref is HEAD',
    () => {
      commit({ 'src/main.ts': 'changed\n' });
      verified();
      const input = `HEAD ${git('rev-parse', 'HEAD')} refs/tags/1.0.1 ${'0'.repeat(40)}\n`;
      expect(push({ input }).status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'does not reuse a mixed branch and tag push without a version bump',
    () => {
      commit({ 'src/main.ts': 'changed\n' });
      verified();
      const input = pushedRef(base) + pushedRef('0'.repeat(40), 'refs/tags/1.0.1');
      expect(push({ input }).status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it.each(['npm_config_node_options', 'npm_config_script_shell'])(
    'includes execution-affecting %s in the fingerprint',
    (name) => {
      commit({ 'src/main.ts': 'changed\n' });
      verified({ env: { [name]: 'before' } });
      expect(push({ env: { [name]: 'after' } }).status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'ignores npm lifecycle bookkeeping when verify is followed by ci',
    () => {
      commit({ 'src/main.ts': 'changed\n' });
      verified({ env: { npm_lifecycle_event: 'verify', npm_lifecycle_script: 'verify command' } });
      expect(
        push({ env: { npm_lifecycle_event: 'ci', npm_lifecycle_script: 'ci command' } }).status,
      ).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run audit:dependencies']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'ignores the agent tool call identifier between verification and push',
    () => {
      commit({ 'src/main.ts': 'changed\n' });
      verified({ env: { CODEX_TOOL_CALL_ID: 'verification-call' } });
      expect(push({ env: { CODEX_TOOL_CALL_ID: 'push-call' } }).status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run audit:dependencies']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'includes effective user and global pnpm configuration',
    () => {
      commit({ 'src/main.ts': 'changed\n' });
      verified();
      writeFileSync(path.join(directory, 'pnpm-config.json'), '{"script-shell":"/another/shell"}');
      expect(push().status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'ignores object key ordering in pnpm configuration without ignoring values',
    () => {
      commit({ 'src/main.ts': 'changed\n' });
      writeFileSync(
        path.join(directory, 'pnpm-config.json'),
        '{"allowBuilds":{"a":true,"b":false}}',
      );
      verified();
      writeFileSync(
        path.join(directory, 'pnpm-config.json'),
        '{"allowBuilds":{"b":false,"a":true}}',
      );
      expect(push().status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run audit:dependencies']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'normalizes the default Git and Husky paths added by a real pre-push hook',
    () => {
      commit({ 'src/main.ts': 'changed\n' });
      const execPath = git('--exec-path');
      const original = `${path.join(directory, 'bin')}${path.delimiter}${cleanEnvironment['PATH'] ?? ''}`;
      const localBin = path.join(repository, 'node_modules/.bin');
      verified({
        env: { PATH: `${localBin}${path.delimiter}${original}`, GIT_EXEC_PATH: undefined },
      });
      const result = push({
        env: {
          PATH: `node_modules/.bin${path.delimiter}${execPath}${path.delimiter}${localBin}${path.delimiter}${original}`,
          GIT_EXEC_PATH: execPath,
        },
      });
      expect(result.status, result.stderr).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run audit:dependencies']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it.each(['hardlink', 'copy'])(
    'ignores a Git helper %s while detecting replacement of the primary executable',
    (kind) => {
      commit({ 'src/main.ts': 'changed\n' });
      const execDirectory = path.join(directory, 'git-core');
      mkdirSync(execDirectory);
      const originalGit = execFileSync('/bin/sh', ['-c', 'command -v git'], {
        env: cleanEnvironment,
        encoding: 'utf8',
      }).trim();
      const wrapper = path.join(directory, 'bin/git');
      const alias = path.join(execDirectory, 'git');
      writeFileSync(
        wrapper,
        `#!/bin/sh
if [ "$*" = '--exec-path' ]; then printf '%s\\n' "$FIXTURE_GIT_EXEC_PATH"; exit 0; fi
exec "$FIXTURE_REAL_GIT" "$@"
`,
        { mode: 0o755 },
      );
      if (kind === 'hardlink') linkSync(wrapper, alias);
      else copyFileSync(wrapper, alias);
      const originalPath = `${path.join(directory, 'bin')}${path.delimiter}${cleanEnvironment['PATH'] ?? ''}`;
      const env = { FIXTURE_REAL_GIT: originalGit, FIXTURE_GIT_EXEC_PATH: execDirectory };
      verified({ env: { ...env, PATH: originalPath, GIT_EXEC_PATH: undefined } });
      const hook = {
        env: {
          ...env,
          PATH: `${execDirectory}${path.delimiter}${originalPath}`,
          GIT_EXEC_PATH: execDirectory,
        },
      };
      expect(push(hook).status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run audit:dependencies']);

      // Keep the original inode alive while allocating its replacement.
      const replacement = path.join(directory, 'bin/git-replacement');
      copyFileSync(alias, replacement);
      expect(readFileSync(replacement)).toEqual(readFileSync(wrapper));
      expect(statSync(replacement).ino).not.toBe(statSync(wrapper).ino);
      renameSync(replacement, wrapper);
      expect(push(hook).status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run audit:dependencies', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it.each(['mismatched default', 'query failure', 'no outside candidate'])(
    'keeps the original Git candidate with %s',
    (kind) => {
      const custom = path.join(directory, 'custom-git');
      mkdirSync(custom);
      const realGit = execFileSync('/bin/sh', ['-c', 'command -v git'], {
        env: cleanEnvironment,
        encoding: 'utf8',
      }).trim();
      writeFileSync(path.join(custom, 'git'), '#!/bin/sh\nexec "$FIXTURE_REAL_GIT" "$@"\n', {
        mode: 0o755,
      });
      if (kind !== 'no outside candidate') {
        writeFileSync(
          path.join(directory, 'bin/git'),
          kind === 'query failure'
            ? '#!/bin/sh\nexit 73\n'
            : '#!/bin/sh\nif [ "$*" = --exec-path ]; then printf /different/helpers; exit 0; fi\nexit 73\n',
          { mode: 0o755 },
        );
      }
      const result = localInvocation({
        args: ['--plan'],
        env: {
          FIXTURE_REAL_GIT: realGit,
          GIT_EXEC_PATH: custom,
          PATH: `${custom}${path.delimiter}${path.join(directory, 'bin')}`,
        },
      });
      expect(result.status, result.stderr).toBe(0);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'keeps custom Git execution paths in the environment fingerprint',
    () => {
      commit({ 'src/main.ts': 'changed\n' });
      verified();
      expect(
        push({ env: { GIT_EXEC_PATH: path.join(directory, 'another-git-core') } }).status,
      ).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it.each(['--assume-unchanged', '--skip-worktree'])(
    'compares actual committed contents even with Git flag %s',
    (flag) => {
      commit({ 'src/main.ts': 'committed\n' });
      git('update-index', flag, 'src/main.ts');
      writeFiles({ 'src/main.ts': 'uncommitted\n' });
      verified();
      expect(push().status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'rejects staged contents different from the verified working tree',
    () => {
      commit({ 'src/main.ts': 'committed\n' });
      writeFiles({ 'src/main.ts': 'staged\n' });
      git('add', 'src/main.ts');
      writeFiles({ 'src/main.ts': 'working\n' });
      verified();
      expect(push().status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'compares executable modes even when Git ignores working-tree mode changes',
    () => {
      commit({ 'src/main.ts': 'committed\n' });
      git('config', 'core.filemode', 'false');
      chmodSync(path.join(repository, 'src/main.ts'), 0o755);
      verified();
      expect(push().status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'does not record proof for externally linked dependencies',
    () => {
      commit({ 'src/main.ts': 'committed\n' });
      const external = path.join(directory, 'external.js');
      writeFileSync(external, 'external\n');
      symlinkSync(external, path.join(repository, 'node_modules/external.js'));
      const result = localInvocation({ args: ['--full'] });
      expect(result.status).toBe(0);
      expect(result.stderr).toContain('External symlink');
      expect(result.stderr).not.toContain(external);
      expect(push().status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'hashes dangling internal dependency links and detects a target appearing later',
    () => {
      commit({ 'src/main.ts': 'committed\n' });
      symlinkSync('missing.js', path.join(repository, 'node_modules/internal.js'));
      verified();
      expect(push().status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run audit:dependencies']);
      writeFiles({ 'node_modules/missing.js': 'new dependency contents\n' });
      expect(push().status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run audit:dependencies', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it.each([
    ['node_modules/example/index.js', 'symlink'],
    ['node_modules/example/index.js', 'regular file'],
    ['src/main.ts', 'symlink'],
    ['src/main.ts', 'regular file'],
  ])(
    'rejects a %s replacement with a %s while collecting verification inputs',
    (file, kind) => {
      commit({ 'src/main.ts': 'committed\n' });
      const replacement = path.join(directory, 'replacement.js');
      const original = path.join(directory, 'original.js');
      const marker = path.join(directory, 'replacement-read');
      const preload = path.join(directory, 'replace-after-stat.cjs');
      writeFileSync(replacement, 'replacement contents\n');
      writeFileSync(
        preload,
        `const fs = require('node:fs');
const path = require('node:path');
const target = path.join(fs.realpathSync(process.cwd()), process.env.RACE_FILE);
const lstat = fs.lstatSync;
const open = fs.openSync;
const close = fs.closeSync;
const read = fs.readFileSync;
const targetDescriptors = new Set();
let changed = false;
fs.lstatSync = (file, ...args) => {
  const stat = lstat(file, ...args);
  if (!changed && file === target) {
    changed = true;
    fs.renameSync(file, process.env.RACE_ORIGINAL);
    if (process.env.RACE_KIND === 'symlink') fs.symlinkSync(process.env.RACE_REPLACEMENT, file);
    else fs.copyFileSync(process.env.RACE_REPLACEMENT, file);
  }
  return stat;
};
fs.openSync = (file, ...args) => {
  const descriptor = open(file, ...args);
  if (file === target) targetDescriptors.add(descriptor);
  return descriptor;
};
fs.closeSync = (descriptor) => {
  targetDescriptors.delete(descriptor);
  return close(descriptor);
};
fs.readFileSync = (file, ...args) => {
  if (changed && (file === target || targetDescriptors.has(file))) {
    fs.writeFileSync(process.env.RACE_MARKER, 'read replacement');
  }
  return read(file, ...args);
};
require('node:module').syncBuiltinESMExports();
`,
      );
      const result = localInvocation({
        args: ['--full'],
        env: {
          NODE_OPTIONS: `--require=${JSON.stringify(preload)}`,
          RACE_FILE: file,
          RACE_KIND: kind,
          RACE_REPLACEMENT: replacement,
          RACE_ORIGINAL: original,
          RACE_MARKER: marker,
        },
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('no reusable local receipt');
      expect(existsSync(original)).toBe(true);
      expect(existsSync(marker)).toBe(false);
      expect(push().status).toBe(0);
      expect(commands()).toEqual(['run verify:checks', 'run verify']);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'rechecks the latest full-run generation after refreshing the audit',
    () => {
      commit({ 'src/main.ts': 'committed\n' });
      verified();
      writeFileSync(path.join(directory, 'audit-generation'), 'start another run');
      const result = push();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('changed during pre-push');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'rejects an older overlapping success after a later full run fails',
    async () => {
      commit({ 'src/main.ts': 'committed\n' });
      const hold = path.join(directory, 'hold');
      mkdirSync(hold);
      const options = localOptions({ env: { HOLD_RUN: 'yes', HOLD_DIRECTORY: hold } });
      const child = spawn(process.execPath, [runner, '--full'], {
        cwd: repository,
        env: invocationEnvironment(options),
        stdio: 'pipe',
      });
      const completed = new Promise<number | null>((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', resolve);
      });
      try {
        await expect
          .poll(() => existsSync(path.join(hold, 'ready')), { timeout: CHILD_PROCESS_TIMEOUT_MS })
          .toBe(true);
        writeFileSync(path.join(directory, 'fail-command'), 'run verify:checks');
        expect(localInvocation({ args: ['--full'] }).status).toBe(23);
        rmSync(path.join(directory, 'fail-command'));
        writeFileSync(path.join(hold, 'resume'), 'resume');
        expect(await completed).toBe(0);
        expect(push({ env: options.env ?? {} }).status).toBe(0);
        expect(commands()).toEqual(['run verify:checks', 'run verify:checks', 'run verify']);
      } finally {
        writeFileSync(path.join(hold, 'resume'), 'resume');
        await completed;
      }
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
});

describe('verification scope', () => {
  it.each(['bin', 'absolute'])(
    'ignores a checkout command shadow in PATH at %s',
    (entry) => {
      commit({ 'README.md': '# Updated fixture\n' });
      const shadow = path.join(repository, 'bin');
      mkdirSync(shadow);
      writeFileSync(path.join(shadow, 'git'), '#!/bin/sh\nexit 77\n', { mode: 0o755 });
      const result = invoke({
        env: {
          PATH: `${entry === 'bin' ? entry : shadow}${path.delimiter}${cleanEnvironment['PATH'] ?? ''}`,
        },
      });
      expect(result.status, result.stderr).toBe(0);
      expect((JSON.parse(result.stdout) as VerificationPlan).mode).toBe('full');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it(
    'selects light checks through the existing ci command',
    () => {
      const metadata = JSON.parse(
        readFileSync(path.resolve(import.meta.dirname, '../package.json'), 'utf8'),
      ) as { scripts: Record<string, string> };
      base = commit({
        'tooling/verify-changes.mjs': readFileSync(runner, 'utf8'),
        'tooling/verification-receipt.mjs': readFileSync(
          path.join(path.dirname(runner), 'verification-receipt.mjs'),
          'utf8',
        ),
      });
      commit({ 'README.md': '# Updated fixture\n' });
      const script = metadata.scripts['ci'];
      if (script === undefined) throw new Error('The ci script is missing.');
      const result = invoke({ script });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toMatch(/^\{/u);
      expect((JSON.parse(result.stdout) as VerificationPlan).mode).toBe('light');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it(
    'uses light checks for documentation without building the plugin',
    () => {
      commit({ 'README.md': '# Updated fixture\n' });
      expect(plan()).toMatchObject({
        mode: 'light',
        commands: [
          ['run', 'format:check'],
          ['exec', 'eslint', 'package.json', 'manifest.json', 'LICENSE', '--max-warnings', '0'],
          ['run', 'release:check', '--metadata-only'],
        ],
      });
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it(
    'uses light checks for a consistent version bump',
    () => {
      commit(versionBump());
      expect(plan().mode).toBe('light');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it.each([
    'src/main.ts',
    'test/fixture.test.ts',
    'test/fixtures/task.md',
    'styles.css',
    'pnpm-lock.yaml',
    'tooling/build.mjs',
    '.github/workflows/ci.yml',
    'unknown.txt',
    'unknown\nfile.md',
  ])(
    'uses full checks for %s',
    (file) => {
      commit({ [file]: 'changed\n' });
      expect(plan()).toMatchObject({ mode: 'full', commands: [['run', 'verify']] });
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it(
    'uses full checks for dependencies changed alongside the version',
    () => {
      commit({
        ...versionBump(),
        'package.json': JSON.stringify({
          ...packageMetadata,
          version: '1.0.1',
          dependencies: { example: '2.0.0' },
        }),
      });
      expect(plan().mode).toBe('full');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it.each([{ minAppVersion: '2.0.0' }, { isDesktopOnly: true }])(
    'uses full checks for changed manifest compatibility %j',
    (change) => {
      commit({
        ...versionBump(),
        'manifest.json': JSON.stringify({
          ...manifest,
          version: '1.0.1',
          ...change,
        }),
      });
      expect(plan().mode).toBe('full');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it(
    'uses full checks for an edited historical version record',
    () => {
      commit({ ...versionBump(), 'versions.json': '{"1.0.0":"2.0.0","1.0.1":"1.0.0"}' });
      expect(plan().mode).toBe('full');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it(
    'uses full checks when code precedes the final version commit in a push',
    () => {
      commit({ 'src/main.ts': 'export const changed = true;\n' });
      commit(versionBump());
      expect(plan().mode).toBe('full');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it(
    'compares the whole PR with its merge base',
    () => {
      const target = commit({ 'src/main.ts': 'export const target = true;\n' });
      git('switch', '-qc', 'docs-pr', base);
      const head = commit({ 'README.md': '# PR documentation\n' });
      expect(
        plan({
          env: { GITHUB_EVENT_NAME: 'pull_request' },
          event: {
            pull_request: { base: { sha: target }, head: { sha: head } },
          },
        }).mode,
      ).toBe('light');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it.each(['src/main.ts', 'src/untracked.ts'])(
    'includes local dirty or untracked %s',
    (file) => {
      writeFiles({ [file]: 'export const dirty = true;\n' });
      expect(
        plan({ env: { GITHUB_EVENT_NAME: undefined, GITHUB_EVENT_PATH: undefined } }).mode,
      ).toBe('full');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it(
    'uses full checks when a documented path is renamed to an unknown path',
    () => {
      commit({ 'README.md': null, 'renamed.md': '# Fixture\n' });
      expect(plan().mode).toBe('full');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it.each(['0'.repeat(40), 'f'.repeat(40)])(
    'uses full checks for unavailable base %s',
    (before) => {
      commit({ 'README.md': '# Updated\n' });
      expect(plan({ event: { before, after: git('rev-parse', 'HEAD') } }).mode).toBe('full');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it(
    'preserves dirty changes even in a push context',
    () => {
      commit({ 'README.md': '# Updated\n' });
      writeFiles({ 'src/main.ts': 'export const dirty = true;\n' });
      expect(plan().mode).toBe('full');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
});

describe('pre-push ranges', () => {
  it(
    'uses the remote object rather than the last commit',
    () => {
      commit({ 'src/main.ts': 'export const changed = true;\n' });
      commit({ 'README.md': '# Latest documentation\n' });
      expect(plan({ args: ['--plan', '--pre-push'], input: pushedRef(base) }).mode).toBe('full');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it(
    'includes every updated ref',
    () => {
      const afterCode = commit({ 'src/main.ts': 'export const changed = true;\n' });
      commit({ 'README.md': '# Latest documentation\n' });
      expect(
        plan({
          args: ['--plan', '--pre-push'],
          input: pushedRef(afterCode) + pushedRef(base, 'refs/heads/other'),
        }).mode,
      ).toBe('full');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it(
    'rejects a pushed commit that does not match the checked-out source',
    () => {
      commit({ 'README.md': '# Current checkout\n' });
      const result = invoke({
        args: ['--plan', '--pre-push'],
        input: `refs/heads/other ${base} refs/heads/other ${base}\n`,
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toMatch(/checkout|checked.out/iu);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it(
    'uses full checks for a new branch with no known remote base',
    () => {
      commit({ 'README.md': '# Documentation\n' });
      expect(plan({ args: ['--plan', '--pre-push'], input: pushedRef('0'.repeat(40)) }).mode).toBe(
        'full',
      );
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it(
    'uses the published baseline for a new release tag',
    () => {
      commit(versionBump());
      git('tag', '1.0.1');
      expect(
        plan({
          args: ['--plan', '--pre-push'],
          input: pushedRef('0'.repeat(40), 'refs/tags/1.0.1'),
        }).mode,
      ).toBe('light');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
});

describe('release preparation and command execution', () => {
  it(
    'builds against the published baseline before the version bump',
    () => {
      commit({ 'src/main.ts': 'changed\n' });
      git('update-ref', 'refs/remotes/origin/master', git('rev-parse', 'HEAD'));
      expect(plan({ args: ['--plan', '--prepare-release'] })).toMatchObject({
        mode: 'full',
        commands: [['run', 'verify']],
      });
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it(
    'checks directory compatibility and prepares fresh artifacts for a metadata-only release',
    () => {
      commit(versionBump());
      const result = invoke({ args: ['--release'] });
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(path.join(directory, 'commands.log'), 'utf8').trim().split('\n')).toEqual(
        [
          'run format:check',
          'exec eslint package.json manifest.json LICENSE --max-warnings 0',
          'run release:check --metadata-only',
          'run lint:store',
          'run build',
          'run release:artifacts',
          'run lint:css:artifact',
          'run release:check --release-ready',
        ],
      );
      expect(readFileSync(path.join(repository, 'main.js'), 'utf8')).toBe('fresh');
      expect(readFileSync(path.join(repository, 'dist/styles.css'), 'utf8')).toBe('fresh');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it(
    'includes code since the published release even when the last commit only bumps version',
    () => {
      commit({ 'src/main.ts': 'export const changed = true;\n' });
      commit(versionBump());
      expect(plan({ args: ['--plan', '--release'] })).toMatchObject({
        mode: 'full',
        commands: [
          ['run', 'verify'],
          ['run', 'release:check', '--release-ready'],
        ],
      });
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it(
    'excludes the current published tag when rerunning a tag build',
    () => {
      commit({ 'src/main.ts': 'export const changed = true;\n' });
      commit(versionBump());
      git('tag', '1.0.1');
      releases([
        { tag_name: '1.0.1', draft: false, prerelease: false, published_at: '2026-10-02' },
        { tag_name: '1.0.0', draft: false, prerelease: false, published_at: '2026-10-01' },
      ]);
      expect(
        plan({
          args: ['--plan', '--release'],
          env: {
            GITHUB_REF_TYPE: 'tag',
            GITHUB_REF_NAME: '1.0.1',
          },
        }).mode,
      ).toBe('full');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it.each([
    { draft: true, prerelease: false },
    { draft: false, prerelease: true },
  ])(
    'does not trust unpublished or prerelease baseline %j',
    (flags) => {
      commit({ 'src/main.ts': 'export const changed = true;\n' });
      git('tag', '1.0.1');
      commit(versionBump());
      releases([
        { tag_name: '1.0.1', published_at: '2026-10-02', ...flags },
        { tag_name: '1.0.0', draft: false, prerelease: false, published_at: '2026-10-01' },
      ]);
      expect(plan({ args: ['--plan', '--release'] }).mode).toBe('full');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it(
    'uses full release checks when no published baseline exists',
    () => {
      commit(versionBump());
      releases([]);
      expect(plan({ args: ['--plan', '--release'] }).mode).toBe('full');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it(
    'uses full release checks when the GitHub API fails',
    () => {
      commit(versionBump());
      const result = plan({ args: ['--plan', '--release'], env: { RELEASE_API_FAILURE: 'yes' } });
      expect(result.mode).toBe('full');
      expect(result.reason).toMatch(/release|published/iu);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it(
    'uses full checks if a published tag is unavailable locally',
    () => {
      commit(versionBump());
      git('tag', '-d', '1.0.0');
      expect(plan({ args: ['--plan', '--release'] }).mode).toBe('full');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it(
    'stops and propagates a failing verification stage',
    () => {
      commit({ 'README.md': '# Updated\n' });
      const failed = 'exec eslint package.json manifest.json LICENSE --max-warnings 0';
      const result = invoke({ args: [], env: { FAIL_COMMAND: failed } });
      expect(result.status).toBe(23);
      expect(readFileSync(path.join(directory, 'commands.log'), 'utf8').trim().split('\n')).toEqual(
        ['run format:check', failed],
      );
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it(
    'reports the selected mode through the GitHub step output',
    () => {
      commit({ 'README.md': '# Updated\n' });
      const output = path.join(directory, 'github-output');
      const result = invoke({ args: [], env: { GITHUB_OUTPUT: output } });
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(output, 'utf8')).toContain('mode=light\n');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
});

describe('GitHub matrix', () => {
  it(
    'compares a new automated release branch with master before skipping tests',
    () => {
      const after = commit(versionBump());
      const event = {
        before: '0'.repeat(40),
        after,
        ref: 'refs/heads/release/patch-1.0.1',
        sender: { login: 'abyss-automation[bot]' },
      };
      git('update-ref', 'refs/remotes/origin/master', base);
      expect(plan({ event }).mode).toBe('light');
      expect(plan({ event: { ...event, sender: { login: 'other' } } }).mode).toBe('full');
      git('switch', '-qc', 'advanced-master', base);
      const advanced = commit({ 'src/main.ts': 'unrelated master change' });
      git('update-ref', 'refs/remotes/origin/master', advanced);
      git('checkout', '--detach', after);
      expect(plan({ event }).mode).toBe('light');
      git('checkout', '--detach', base);
      const changed = commit({ 'src/main.ts': 'changed' });
      expect(plan({ event: { ...event, after: changed } }).mode).toBe('full');
      const mixed = commit(versionBump());
      expect(plan({ event: { ...event, after: mixed } }).mode).toBe('full');
      git('update-ref', '-d', 'refs/remotes/origin/master');
      expect(plan({ event }).mode).toBe('full');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'runs full tests on master for a version-only push but keeps documentation pushes light',
    () => {
      const env = { GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/heads/master', VITEST_SHARD: '1' };
      const args = ['--plan', '--shard'];
      const versionCommit = commit(versionBump());
      expect(plan({ args, env }).commands[0]?.[1]).toBe('test:shard');
      expect(plan({ args, env: { ...env, GITHUB_REF: 'refs/heads/feature' } }).mode).toBe('light');
      const after = commit({ 'README.md': 'docs' });
      expect(plan({ args, env, event: { before: versionCommit, after } }).mode).toBe('light');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it.each([
    [
      'shared',
      [
        ['run', 'format:check'],
        ['run', 'verify:static'],
      ],
    ],
    ['lint', [['run', 'lint']]],
    [
      'runtime',
      [
        ['run', 'typecheck'],
        ['run', 'test:ai'],
        ['run', 'test:merge'],
        ['run', 'verify:bundle'],
      ],
    ],
    ['shard', [['run', 'test:shard', '--shard=2/2', '--outputFile.blob=docs/vitest-blobs/2.json']]],
  ] as const)(
    'splits full verification for the %s job only in Actions',
    (part, commands) => {
      commit({ 'src/main.ts': 'changed' });
      const args = ['--plan', `--${part}`];
      const env = { GITHUB_ACTIONS: 'true', VITEST_SHARD: '2' };
      expect(plan({ args, env }).commands).toEqual(commands);
      expect(localInvocation({ args }).status).not.toBe(0);
      expect(invoke({ args: [...args, '--release'], env }).status).not.toBe(0);
      expect(invoke({ args: [...args, '--pre-push'], env }).status).not.toBe(0);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it(
    'rejects missing and invalid shard indices before running tests',
    () => {
      commit({ 'src/main.ts': 'changed' });
      for (const index of [undefined, '0', '3']) {
        const result = invoke({
          args: ['--shard'],
          env: { GITHUB_ACTIONS: 'true', VITEST_SHARD: index },
        });
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain('VITEST_SHARD');
      }
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
  it(
    'partitions the original light checks without adding a full run',
    () => {
      commit({ 'README.md': 'docs' });
      const shared = plan({ args: ['--plan', '--shared'], env: { GITHUB_ACTIONS: 'true' } });
      const runtime = plan({ args: ['--plan', '--runtime'], env: { GITHUB_ACTIONS: 'true' } });
      expect([...shared.commands, ...runtime.commands]).toEqual(plan().commands);
      for (const part of ['shard', 'lint']) {
        expect(
          plan({ args: ['--plan', `--${part}`], env: { GITHUB_ACTIONS: 'true' } }).commands,
        ).toEqual([]);
      }
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
});

describe('local affected tests', () => {
  function affected(selected = ['test/unit.test.ts']) {
    return localInvocation({
      args: ['--affected', '--plan'],
      env: {
        EXPECTED_BASE: base,
        SELECTED_TESTS: JSON.stringify(
          selected.map((file) => ({ file: path.join(realpathSync(repository), file) })),
        ),
      },
    });
  }

  function selection(selected?: string[]) {
    const result = affected(selected);
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(result.stdout) as {
      mode: string;
      commands: string[][];
      base?: string;
      paths?: string[];
    };
  }

  it(
    'unions the Git range, index, working edits, untracked tests and source readers',
    () => {
      commit({ 'src/main.ts': 'committed' });
      writeFiles({ 'test/staged.test.ts': 'staged' });
      git('add', 'test/staged.test.ts');
      writeFiles({ 'src/main.ts': 'edited', 'test/new.test.ts': 'new' });
      expect(selection()).toMatchObject({
        mode: 'affected',
        base,
        paths: ['src/main.ts', 'test/new.test.ts', 'test/staged.test.ts'],
        commands: [
          expect.arrayContaining([
            'exec',
            'vitest',
            'run',
            'test/unit.test.ts',
            'test/staged.test.ts',
            'test/new.test.ts',
            'test/storage-authority.test.ts',
            'test/i18n-catalog.test.ts',
            'test/build-artifacts.test.ts',
            'test/rules-worker.test.ts',
            'test/tasks/task-search-worker.test.ts',
          ]),
        ],
      });
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it.each([
    'styles.css',
    'i18n/zh.json',
    'src/rules/rules.worker.ts',
    'test/setup/obsidianMocks.ts',
    'test/fixtures/data.json',
    'pnpm-lock.yaml',
    'vitest.config.ts',
    'test/helper.ts',
    'test/store/lint.test.ts',
    'src/global.d.ts',
  ])(
    'runs every test for %s',
    (file) => {
      writeFiles({ [file]: 'changed' });
      expect(selection()).toMatchObject({ mode: 'full', commands: [['run', 'test']] });
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'falls back on deletions, missing history and empty or invalid Vitest output',
    () => {
      expect(selection().mode).toBe('full');
      writeFiles({ 'src/main.ts': 'working' });
      expect(selection([]).mode).toBe('full');
      expect(selection(['../outside.test.ts']).mode).toBe('full');
      writeFiles({ 'src/main.ts': null, 'src/renamed.ts': 'new' });
      expect(selection().mode).toBe('full');
      git('symbolic-ref', '--delete', 'refs/remotes/origin/HEAD');
      expect(selection().mode).toBe('full');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it(
    'keeps test failures blocking and never runs a partial push',
    () => {
      writeFiles({ 'test/unit.test.ts': 'updated' });
      const {
        commands: [command],
      } = selection();
      expect(command).toContain('test/unit.test.ts');
      expect(command).toContain('test/obsidian-lint-parity.test.ts');
      const result = localInvocation({
        args: ['--affected'],
        env: {
          EXPECTED_BASE: base,
          SELECTED_TESTS: JSON.stringify([
            { file: path.join(realpathSync(repository), 'test/unit.test.ts') },
          ]),
          FAIL_COMMAND: command?.join(' '),
        },
      });
      expect(result.status).toBe(23);
      expect(push({ args: ['--pre-push', '--affected'] }).status).not.toBe(0);
      expect(
        existsSync(path.join(realpathSync(repository), '.git/abyss-verification/success.json')),
      ).toBe(false);
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );
});
