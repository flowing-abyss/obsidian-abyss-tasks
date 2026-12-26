#!/usr/bin/env node
// One conservative selector for CI, pre-push and release preparation. Unknown changes use verify.
import { spawnSync } from 'node:child_process';
import {
  accessSync,
  appendFileSync,
  constants,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { delimiter, isAbsolute, join, relative, sep } from 'node:path';
import process from 'node:process';
import { isDeepStrictEqual } from 'node:util';
import {
  beginVerification,
  canReuseVerification,
  finishVerification,
  versionFiles,
} from './verification-receipt.mjs';

/** @typedef {{mode: 'light' | 'full', reason: string}} Decision */
/** @typedef {{base: string, head?: string}} Range */
const documentation = new Set(['README.md', 'ARCHITECTURE.md', 'LICENSE']);
const objectId = /^(?:[a-f\d]{40}|[a-f\d]{64})$/iu;
const semver = /^\d+\.\d+\.\d+$/u;
const cwd = process.cwd();
/** @type {Map<string, string>} */
const executables = new Map();

/** @param {string} candidate @param {string} directory @returns {boolean} */
function ownsGitHelperDirectory(candidate, directory) {
  try {
    const result = spawnSync(candidate, ['--exec-path'], {
      cwd,
      env: { ...process.env, GIT_EXEC_PATH: undefined },
      encoding: 'utf8',
      timeout: 10_000,
    });
    return result.status === 0 && result.stdout.trim() === directory;
  } catch {
    return false;
  }
}

/** @param {string} directory @param {string} command @returns {string | undefined} */
function executableCandidate(directory, command) {
  if (!isAbsolute(directory)) return undefined;
  try {
    const candidate = realpathSync(join(directory, command));
    const fromCheckout = relative(cwd, candidate);
    if (!fromCheckout.startsWith(`..${sep}`) && !isAbsolute(fromCheckout)) return undefined;
    accessSync(candidate, constants.X_OK);
    return statSync(candidate).isFile() ? candidate : undefined;
  } catch {
    // Missing or inaccessible candidates are not executable tools.
    return undefined;
  }
}

/** Resolve once, ignoring relative/checkout PATH entries that could shadow developer tools.
 * @param {string} command @returns {string}
 */
function executable(command) {
  const cached = executables.get(command);
  if (cached !== undefined) return cached;
  const helperDirectory = command === 'git' ? process.env['GIT_EXEC_PATH'] : undefined;
  /** @type {string | undefined} */
  let helper;
  for (const directory of (process.env['PATH'] ?? '').split(delimiter)) {
    const candidate = executableCandidate(directory, command);
    if (candidate === undefined) continue;
    if (directory === helperDirectory) {
      helper ??= candidate;
      continue;
    }
    // Git prepends its internal executables to hook PATH. Distribution packages may
    // install a separate copy there, so retain the primary Git that owns that directory.
    const selected =
      helper !== undefined &&
      helperDirectory !== undefined &&
      !ownsGitHelperDirectory(candidate, helperDirectory)
        ? helper
        : candidate;
    executables.set(command, selected);
    return selected;
  }
  if (helper !== undefined) {
    executables.set(command, helper);
    return helper;
  }
  throw new Error(`The ${command} executable is unavailable outside the checkout.`);
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** @param {string} command @param {string[]} args @returns {string} */
function output(command, args) {
  const result = spawnSync(executable(command), args, {
    cwd,
    encoding: 'utf8',
    timeout: 10_000,
    env: process.env,
  });
  if (result.status !== 0) throw new Error(`${command} could not resolve verification history.`);
  return result.stdout;
}

/** @param {string[]} args @returns {string} */
function git(args) {
  return output('git', args);
}

/** @param {string} ref @returns {string} */
function commit(ref) {
  return git(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]).trim();
}

/** @param {string} base @param {string} head @returns {boolean} */
function isAncestor(base, head) {
  return (
    spawnSync(executable('git'), ['merge-base', '--is-ancestor', base, head], {
      cwd,
      encoding: 'utf8',
      timeout: 10_000,
    }).status === 0
  );
}

/** @param {string} raw @returns {Record<string, unknown>} */
function record(raw) {
  /** @type {unknown} */
  const value = JSON.parse(raw);
  if (!isRecord(value)) throw new Error('Metadata is not a JSON object.');
  return value;
}

/** @param {string} file @param {string | undefined} revision */
function snapshot(file, revision) {
  return record(
    revision === undefined ? readFileSync(file, 'utf8') : git(['show', `${revision}:${file}`]),
  );
}

/** @param {Record<string, unknown>} value */
function withoutVersion(value) {
  const copy = { ...value };
  delete copy['version'];
  return copy;
}

/** @param {Range} range @returns {boolean} */
function onlyVersionsChanged(range) {
  const oldPackage = snapshot('package.json', range.base);
  const newPackage = snapshot('package.json', range.head);
  const oldManifest = snapshot('manifest.json', range.base);
  const newManifest = snapshot('manifest.json', range.head);
  if (
    !isDeepStrictEqual(withoutVersion(oldPackage), withoutVersion(newPackage)) ||
    !isDeepStrictEqual(withoutVersion(oldManifest), withoutVersion(newManifest))
  )
    return false;

  const version = newManifest['version'];
  const minimum = newManifest['minAppVersion'];
  if (typeof version !== 'string' || newPackage['version'] !== version) return false;
  const before = snapshot('versions.json', range.base);
  const after = snapshot('versions.json', range.head);
  if (after[version] !== minimum) return false;
  const historyUnchanged = Object.entries(before).every(([key, value]) =>
    isDeepStrictEqual(after[key], value),
  );
  const additionsAreCurrent = Object.entries(after).every(
    ([key, value]) =>
      Object.prototype.hasOwnProperty.call(before, key) || (key === version && value === minimum),
  );
  return historyUnchanged && additionsAreCurrent;
}

/** @param {string} reason @returns {{mode: 'full', reason: string}} */
function full(reason) {
  return { mode: 'full', reason };
}

/** @param {Range} range @param {boolean} [masterPush] @returns {Decision} */
function inspect(range, masterPush = false) {
  try {
    const head = range.head ?? commit('HEAD');
    if (!isAncestor(range.base, head))
      return full('The verification base is missing or not ancestral.');
    const args = ['diff', '--name-only', '--no-renames', '-z', range.base];
    if (range.head !== undefined) args.push(range.head);
    const names = git(args).split('\0').filter(Boolean);
    if (range.head === undefined) {
      names.push(
        ...git(['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean),
      );
    }
    const significant = names.find((name) => !documentation.has(name) && !versionFiles.has(name));
    if (significant !== undefined)
      return full(`Behavior or tooling changed in ${JSON.stringify(significant)}.`);
    // The tag workflow relies on this run even when the version bump was pushed alone.
    if (masterPush && names.includes('manifest.json'))
      return full('A manifest change on master requires full release verification.');
    if (names.some((name) => versionFiles.has(name)) && !onlyVersionsChanged(range)) {
      return full('Metadata changes extend beyond version numbers and the current version record.');
    }
    return { mode: 'light', reason: 'Only documentation or version metadata changed.' };
  } catch {
    return full('Could not establish the complete Git or metadata comparison.');
  }
}

/** @returns {string} */
function repositoryName() {
  const configured = process.env['GITHUB_REPOSITORY'];
  if (configured !== undefined && /^[\w-]+\/[\w.-]+$/u.test(configured)) return configured;
  const repository = snapshot('package.json', undefined)['repository'];
  const url = isRecord(repository) ? repository['url'] : repository;
  if (typeof url !== 'string') throw new Error('No GitHub release repository is configured.');
  const name = /github\.com[:/]([\w-]+\/[\w.-]+?)(?:\.git)?$/u.exec(url)?.[1];
  if (name === undefined) throw new Error('No GitHub release repository is configured.');
  return name;
}

/** @param {unknown} release @param {string} excluded @returns {string | undefined} */
function publishedTag(release, excluded) {
  if (!isRecord(release)) return undefined;
  const tag = release['tag_name'];
  if (typeof tag !== 'string' || !semver.test(tag) || tag === excluded) return undefined;
  if (release['draft'] !== false || release['prerelease'] !== false) return undefined;
  const published = release['published_at'];
  return typeof published === 'string' && published.length > 0 ? tag : undefined;
}

/** @param {string} tag @param {string} head @returns {string | undefined} */
function reachableTag(tag, head) {
  try {
    const revision = commit(`refs/tags/${tag}`);
    return isAncestor(revision, head) ? revision : undefined;
  } catch {
    return undefined;
  }
}

/** @param {string} excluded @returns {string} */
function releaseBase(excluded) {
  /** @type {unknown} */
  const releases = JSON.parse(
    output('gh', ['api', `repos/${repositoryName()}/releases?per_page=100`]),
  );
  if (!Array.isArray(releases)) throw new Error('Published releases could not be read.');
  const head = commit('HEAD');
  for (const release of releases) {
    const tag = publishedTag(release, excluded);
    if (tag === undefined) continue;
    const revision = reachableTag(tag, head);
    if (revision !== undefined) return revision;
  }
  throw new Error('No reachable published stable release baseline is available.');
}

/** @returns {Range} */
function localRange() {
  let upstream;
  try {
    upstream = commit('@{upstream}');
  } catch {
    upstream = commit(git(['symbolic-ref', 'refs/remotes/origin/HEAD']).trim());
  }
  return { base: git(['merge-base', upstream, 'HEAD']).trim() };
}

/** @returns {Record<string, unknown>} */
function event() {
  const file = process.env['GITHUB_EVENT_PATH'];
  if (file === undefined) throw new Error('The GitHub event payload is unavailable.');
  return record(readFileSync(file, 'utf8'));
}

/** @param {unknown} value @returns {string} */
function eventCommit(value) {
  if (typeof value !== 'string' || !objectId.test(value) || /^0+$/u.test(value)) {
    throw new Error('The complete event commit range is unavailable.');
  }
  return commit(value);
}

/** @returns {Range} */
function githubRange() {
  const payload = event();
  if (process.env['GITHUB_EVENT_NAME'] === 'push') {
    const head = eventCommit(payload['after']);
    // The release bot creates this branch from master. A new ref has no previous tip.
    const sender = payload['sender'];
    const ref = payload['ref'];
    if (
      payload['before'] === '0'.repeat(40) &&
      isRecord(sender) &&
      sender['login'] === 'abyss-automation[bot]' &&
      typeof ref === 'string' &&
      /^refs\/heads\/release\/patch-\d+\.\d+\.\d+$/u.test(ref)
    ) {
      // Keep every matrix job on the same base even if master advances between jobs.
      const base = commit(`${head}^`);
      if (!isAncestor(base, 'refs/remotes/origin/master'))
        throw new Error('The automated patch commit has no verified master base.');
      return { base, head };
    }
    return { base: eventCommit(payload['before']), head };
  }
  const request = payload['pull_request'];
  if (!isRecord(request) || !isRecord(request['base']) || !isRecord(request['head'])) {
    throw new Error('The complete pull request range is unavailable.');
  }
  const base = eventCommit(request['base']['sha']);
  const head = eventCommit(request['head']['sha']);
  return { base: git(['merge-base', base, head]).trim(), head };
}

/** @param {boolean} release @returns {Decision} */
function contextDecision(release) {
  try {
    if (release) {
      const excluded =
        process.env['GITHUB_REF_TYPE'] === 'tag' ? (process.env['GITHUB_REF_NAME'] ?? '') : '';
      return inspect({ base: releaseBase(excluded), head: commit('HEAD') });
    }
    const kind = process.env['GITHUB_EVENT_NAME'];
    if (kind === undefined) return inspect(localRange());
    if (kind === 'push' || kind === 'pull_request')
      return inspect(
        githubRange(),
        kind === 'push' && process.env['GITHUB_REF'] === 'refs/heads/master',
      );
    return full('This event requires the full verification gate.');
  } catch {
    return full(
      release
        ? 'The published release baseline is unavailable; running full verification.'
        : 'The complete comparison range is unavailable; running full verification.',
    );
  }
}

/** @param {Decision[]} decisions @returns {Decision} */
function strongest(decisions) {
  return (
    decisions.find((decision) => decision.mode === 'full') ?? {
      mode: 'light',
      reason: 'Only documentation or version metadata changed.',
    }
  );
}

/** @param {string} line */
function pushUpdate(line) {
  const [localRef, localObject, remoteRef, remoteObject] = line.split(/\s+/u);
  if (
    localRef === undefined ||
    localObject === undefined ||
    remoteRef === undefined ||
    remoteObject === undefined ||
    !objectId.test(localObject) ||
    !objectId.test(remoteObject)
  ) {
    throw new Error('Cannot verify malformed pre-push ref updates.');
  }
  return { localRef, localObject, remoteRef, remoteObject };
}

/** Require exactly the metadata generated by pnpm and version-bump.mjs.
 * Key order matters to the store review tests, including the dependency roster.
 * @param {string} base @param {string} head @param {string} version
 */
function matchesVersionBump(base, head, version) {
  const changed = git(['diff', '--name-only', '--no-renames', '-z', base, head])
    .split('\0')
    .filter(Boolean);
  if (changed.length !== versionFiles.size || changed.some((name) => !versionFiles.has(name)))
    return false;
  const pkg = snapshot('package.json', base);
  const manifest = snapshot('manifest.json', base);
  const history = snapshot('versions.json', base);
  if (version === manifest['version'] || version in history) return false;
  const expected = {
    'package.json': { ...pkg, version },
    'manifest.json': { ...manifest, version },
    'versions.json': { ...history, [version]: manifest['minAppVersion'] },
  };
  return Object.entries(expected).every(
    ([file, contents]) => JSON.stringify(contents) === JSON.stringify(snapshot(file, head)),
  );
}

/** pnpm pushes an annotated version tag, optionally together with master.
 * @param {string} head @param {ReturnType<typeof pushUpdate>[]} updates
 */
function versionBump(head, updates) {
  const tags = updates.filter(({ remoteRef }) => remoteRef !== 'refs/heads/master');
  const [update] = tags;
  if (
    !update ||
    tags.length !== 1 ||
    update.localObject === head ||
    !/^0+$/u.test(update.remoteObject)
  )
    return undefined;
  if (
    updates.some(
      ({ localRef, remoteRef, localObject }) => localRef !== remoteRef || /^0+$/u.test(localObject),
    )
  )
    return undefined;
  const tag = /^refs\/tags\/(\d+\.\d+\.\d+)$/u.exec(update.remoteRef)?.[1];
  if (!tag) return undefined;
  try {
    const parents = git(['show', '-s', '--format=%P', head]).trim();
    if (!objectId.test(parents)) return undefined;
    return matchesVersionBump(parents, head, tag) ? { base: parents, head } : undefined;
  } catch {
    return undefined;
  }
}

/** @returns {Decision & {branchesOnly?: boolean, bump?: {base: string, head: string}}} */
function prePushDecision() {
  const updates = readFileSync(0, 'utf8').trim().split('\n').filter(Boolean).map(pushUpdate);
  if (!updates.length) return full('No pre-push range was provided.');
  const current = commit('HEAD');
  /** @type {Decision[]} */
  const decisions = [];
  let branchesOnly = true;
  for (const { localRef, localObject, remoteRef, remoteObject } of updates) {
    branchesOnly &&= !localRef.startsWith('refs/tags/') && remoteRef.startsWith('refs/heads/');
    if (/^0+$/u.test(localObject)) continue;
    if (commit(localObject) !== current) {
      throw new Error(
        'The pushed commit does not match this checkout. Check out that commit before pushing.',
      );
    }
    decisions.push(pushedRange(localRef, remoteObject, current));
  }
  const bump = branchesOnly ? undefined : versionBump(current, updates);
  return { ...strongest(decisions), branchesOnly, ...(bump && { bump }) };
}

/** @param {string} ref @param {string} remote @param {string} head @returns {Decision} */
function pushedRange(ref, remote, head) {
  if (!/^0+$/u.test(remote)) return inspect({ base: remote, head });
  if (!ref.startsWith('refs/tags/')) return full('A new branch has no verified remote base.');
  try {
    return inspect({ base: releaseBase(ref.slice('refs/tags/'.length)), head });
  } catch {
    return full('The published release baseline is unavailable; running full verification.');
  }
}

/** @param {boolean} prepare @param {boolean} bump @returns {string[][]} */
function reuseCommands(prepare, bump) {
  if (prepare) return [['run', 'verify:bundle']];
  const audit = ['run', 'audit:dependencies'];
  if (!bump) return [audit];
  return [
    ['exec', 'prettier', '--check', ...versionFiles],
    ['exec', 'eslint', 'package.json', 'manifest.json', '--max-warnings', '0'],
    ['run', 'release:check', '--release-ready'],
    audit,
  ];
}

/** @param {Decision} decision @param {boolean} release @param {boolean} releaseReady @returns {string[][]} */
function commandsFor(decision, release, releaseReady) {
  const commands =
    decision.mode === 'full'
      ? [['run', 'verify']]
      : [
          ['run', 'format:check'],
          ['exec', 'eslint', 'package.json', 'manifest.json', 'LICENSE', '--max-warnings', '0'],
          ['run', 'release:check', '--metadata-only'],
        ];
  if (release) {
    if (decision.mode === 'light') {
      commands.push(
        ['run', 'lint:store'],
        ['run', 'build'],
        ['run', 'release:artifacts'],
        ['run', 'lint:css:artifact'],
      );
    }
    if (releaseReady || decision.mode === 'light')
      commands.push(
        releaseReady ? ['run', 'release:check', '--release-ready'] : ['run', 'release:check'],
      );
  }
  return commands;
}

/** @param {string[]} args @param {{cwd: string, git: string, pnpm: string}} context */
function verifyFull(args, context) {
  if (args.length !== 1) throw new Error('--full cannot be combined with other options.');
  const started = beginVerification(context);
  const result = spawnSync(context.pnpm, ['run', 'verify:checks'], {
    cwd,
    env: process.env,
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    return;
  }
  process.stdout.write(
    finishVerification(context, started)
      ? 'Full verification recorded for unchanged local inputs.\n'
      : 'Full verification passed; no reusable local receipt was recorded.\n',
  );
}

const matrixJobs = /** @type {const} */ (['shared', 'runtime', 'lint', 'shard']);
/** @typedef {typeof matrixJobs[number]} MatrixJob */

/** @param {string[]} args @returns {MatrixJob | undefined} */
function matrixJob(args) {
  const job = matrixJobs.find((name) => args.includes('--' + name));
  if (!job) return undefined;
  if (
    process.env['GITHUB_ACTIONS'] !== 'true' ||
    !['push', 'pull_request'].includes(process.env['GITHUB_EVENT_NAME'] ?? '') ||
    process.env['GITHUB_REF_TYPE'] === 'tag' ||
    args.some((arg) => arg !== '--plan' && arg !== '--' + job)
  ) {
    throw new Error('Partial jobs are only valid in the branch and pull request CI workflow.');
  }
  return job;
}

/** @param {Decision} decision @param {MatrixJob} part @returns {string[][]} */
function matrixCommands(decision, part) {
  if (decision.mode === 'light') {
    if (part === 'lint' || part === 'shard') return [];
    return commandsFor(decision, false, false).filter(
      (command) => (command[1] === 'release:check') === (part === 'runtime'),
    );
  }
  switch (part) {
    case 'shared':
      return [
        ['run', 'format:check'],
        ['run', 'verify:static'],
      ];
    case 'lint':
      return [['run', 'lint']];
    case 'runtime':
      return [
        ['run', 'typecheck'],
        ['run', 'test:ai'],
        ['run', 'test:merge'],
        ['run', 'verify:bundle'],
      ];
    case 'shard': {
      const index = process.env['VITEST_SHARD'];
      if (index !== '1' && index !== '2') throw new Error('VITEST_SHARD must be 1 or 2.');
      return [
        [
          'run',
          'test:shard',
          `--shard=${index}/2`,
          `--outputFile.blob=docs/vitest-blobs/${index}.json`,
        ],
      ];
    }
  }
}

// These tests walk sources, invoke other tools or exercise embedded bundles outside Vite's graph.
// Keep the test-tree scans even when the only edits are to test files.
const testReaders = [
  'test/obsidian-lint-parity.test.ts',
  'test/test-timeouts.test.ts',
  'test/tasks/task-consumer-contract.test.ts',
];
const sourceReaders = [
  'test/architecture-boundaries.test.ts',
  'test/build-artifacts.test.ts',
  'test/css-policy.test.ts',
  'test/helpers.test.ts',
  'test/i18n-catalog.test.ts',
  'test/link-reading-layers.test.ts',
  'test/performance-build.test.ts',
  'test/preceding-code-point.test.ts',
  'test/product-metadata.test.ts',
  'test/provider-compatibility.test.ts',
  'test/public-api-contract.test.ts',
  'test/regex-runtime-scaling.test.ts',
  'test/rules-worker.test.ts',
  'test/settings-persistence.test.ts',
  'test/storage-authority.test.ts',
  'test/store-review.test.ts',
  'test/tasks/task-index.test.ts',
  'test/tasks/task-input-artifact.test.ts',
  'test/tasks/task-search-worker.test.ts',
];

/** @param {string} file */
function unitTest(file) {
  return (
    file.startsWith('test/') &&
    file.endsWith('.test.ts') &&
    !['test/perf/', 'test/store/', 'test/setup/'].some((prefix) => file.startsWith(prefix))
  );
}

/** @param {string} file */
function narrowInput(file) {
  if (!/^[\w./-]+$/u.test(file)) return false;
  if (unitTest(file)) return true;
  return (
    file.startsWith('src/') &&
    file.endsWith('.ts') &&
    !file.endsWith('.d.ts') &&
    !file.endsWith('.worker.ts')
  );
}

/** Match Vitest's Git inputs, including intermediate staged changes and both sides of renames.
 * @param {string} base
 */
function changedPaths(base) {
  const paths = new Set(
    git(['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean),
  );
  for (const range of [[base, 'HEAD'], ['--cached'], []]) {
    const entries = git(['diff', '--name-status', '--no-renames', '-z', ...range]).split('\0');
    for (let i = 0; i < entries.length - 1; i += 2) {
      const file = entries[i + 1];
      if (!file || !['A', 'M'].includes(entries[i] ?? ''))
        throw new Error('Unsupported file change.');
      paths.add(file);
    }
  }
  return [...paths].sort((a, b) => a.localeCompare(b, 'en'));
}

/** @param {string} base */
function vitestSelection(base) {
  /** @type {unknown} */
  const result = JSON.parse(
    output('pnpm', ['exec', 'vitest', 'list', '--filesOnly', '--json', '--changed', base]),
  );
  if (!Array.isArray(result)) throw new Error('Invalid Vitest list.');
  return result.map((entry) => {
    if (!isRecord(entry) || typeof entry['file'] !== 'string')
      throw new Error('Invalid Vitest entry.');
    const file = relative(cwd, entry['file']).split(sep).join('/');
    if (!unitTest(file) || !narrowInput(file)) throw new Error('Unexpected Vitest path.');
    return file;
  });
}

/** @returns {{mode: 'affected' | 'full', reason: string, commands: string[][], base?: string, paths?: string[], count?: number}} */
function affectedTests() {
  /** @type {{base?:string,paths?:string[]}} */
  const scope = {};
  /** @param {string} reason */
  const all = (reason) => ({ ...scope, ...full(reason), commands: [['run', 'test']] });
  try {
    scope.base = localRange().base;
    scope.paths = changedPaths(scope.base);
  } catch {
    return all('Missing Git history, deletion, rename or unsupported change.');
  }
  const paths = scope.paths;
  if (!paths.length) return all('No changes relative to the local base.');
  const broad = paths.find((file) => !narrowInput(file));
  if (broad) return all('Shared or unknown input ' + JSON.stringify(broad));
  try {
    const selected = vitestSelection(scope.base);
    if (!selected.length) return all('Vitest found no related tests.');
    const files = new Set([...selected, ...paths.filter(unitTest), ...testReaders]);
    if (paths.some((file) => file.startsWith('src/'))) {
      for (const file of sourceReaders) files.add(file);
    }
    return {
      ...scope,
      mode: 'affected',
      count: files.size,
      reason: `${files.size} test files including repository checks since ${scope.base.slice(0, 12)}.`,
      commands: [['exec', 'vitest', 'run', ...[...files].sort((a, b) => a.localeCompare(b, 'en'))]],
    };
  } catch {
    return all('Could not establish the affected Vitest files.');
  }
}

/** @param {string[][]} commands */
function runCommands(commands) {
  for (const command of commands) {
    const result = spawnSync(executable('pnpm'), command, {
      cwd,
      env: process.env,
      stdio: 'inherit',
    });
    if (result.status !== 0) {
      process.stderr.write(`Verification stopped at pnpm ${command.join(' ')}.\n`);
      process.exitCode = result.status ?? 1;
      return false;
    }
  }
  return true;
}

/** @param {string[]} args */
function runAffected(args) {
  if (args.some((arg) => arg !== '--affected' && arg !== '--plan'))
    throw new Error('--affected only accepts --plan.');
  const tests = affectedTests();
  if (args.includes('--plan')) process.stdout.write(JSON.stringify(tests) + '\n');
  else {
    process.stdout.write(`Tests ${tests.mode}: ${tests.reason}\n`);
    runCommands(tests.commands);
  }
}

/** @param {string[]} args @param {{cwd: string, git: string, pnpm: string}} context */
function verificationPlan(args, context) {
  const part = matrixJob(args);
  const releaseReady = args.includes('--release') || process.env['GITHUB_REF_TYPE'] === 'tag';
  const prepare = args.includes('--prepare-release');
  const release = releaseReady || prepare;
  const push = args.includes('--pre-push') ? prePushDecision() : undefined;
  const decision = push ?? contextDecision(release);
  const selected = strongest([decision, inspect({ base: commit('HEAD') })]);
  const local = push
    ? !release && Boolean(push.branchesOnly || push.bump)
    : prepare && !releaseReady;
  const reused = local && selected.mode === 'full' && canReuseVerification(context, push?.bump);
  let commands;
  if (part) commands = matrixCommands(selected, part);
  else if (reused) commands = reuseCommands(prepare, Boolean(push?.bump));
  else commands = commandsFor(selected, release, releaseReady);
  return { selected, commands, reused, prepare, bump: push?.bump };
}

function main() {
  const args = process.argv.slice(2).filter((arg) => arg !== '--');
  if (
    args.some(
      (arg) =>
        ![
          '--plan',
          '--affected',
          '--pre-push',
          '--prepare-release',
          '--release',
          '--full',
          ...matrixJobs.map((job) => '--' + job),
        ].includes(arg),
    )
  ) {
    throw new Error(
      'Supported verification options are --plan, --pre-push, --prepare-release, --release, --full, --affected, --shared, --runtime, --lint and --shard.',
    );
  }
  const context = { cwd, git: executable('git'), pnpm: executable('pnpm') };
  if (args.includes('--full')) return verifyFull(args, context);
  if (args.includes('--affected')) return runAffected(args);
  const { selected, commands, reused, prepare, bump } = verificationPlan(args, context);
  if (args.includes('--plan')) {
    process.stdout.write(`${JSON.stringify({ ...selected, commands })}\n`);
    return;
  }
  process.stdout.write(`Verification ${selected.mode}: ${selected.reason}\n`);
  if (reused)
    process.stdout.write(
      prepare
        ? 'Reusing successful full verification; rebuilding release assets.\n'
        : 'Reusing successful full verification; refreshing the dependency audit.\n',
    );
  const githubOutput = process.env['GITHUB_OUTPUT'];
  if (githubOutput !== undefined) appendFileSync(githubOutput, `mode=${selected.mode}\n`);
  if (!runCommands(commands)) return;
  if (reused && !canReuseVerification(context, bump)) {
    throw new Error(
      `Verification inputs changed during ${prepare ? 'release preparation' : 'pre-push'}. Run pnpm verify before retrying.`,
    );
  }
}

try {
  main();
} catch (error) {
  process.stderr.write(
    `Verification failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}
