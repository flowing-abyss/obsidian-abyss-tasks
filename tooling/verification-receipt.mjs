// Local optimization only. CI always establishes its own evidence.
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import process from 'node:process';

/** @typedef {{cwd: string, git: string, pnpm: string}} Context */
/** @typedef {{base: string, head: string}} VersionBump */
/** @typedef {{inputs: string, sourceTree: string}} Fingerprint */
/** @typedef {{directory: string, generation: string, fingerprint: Fingerprint}} Started */
// Only fixed messages may cross this boundary. Tool failures can include environment values.
class ReceiptError extends Error {}

/** @param {string} reason @returns {false} */
function unavailable(reason) {
  process.stderr.write(`Cannot reuse local verification: ${reason}\n`);
  return false;
}

/** @param {unknown} error @returns {false} */
function reportFailure(error) {
  if (error instanceof ReceiptError) return unavailable(error.message);
  return unavailable(
    missingFile(error)
      ? 'Missing receipt, input or build artifact.'
      : 'Could not validate verification inputs or receipt.',
  );
}

const lifetime = 24 * 60 * 60 * 1000;
const schema = 1;
export const versionFiles = new Set(['package.json', 'manifest.json', 'versions.json']);
// Vitest 5 also persists transformed modules in its documented fsModuleCachePath.
const dependencyOutputs = new Set(['.cache', '.vite', '.vite-temp', '.vitest-cache']);
const bookkeeping = new Set([
  '_',
  'PWD',
  'OLDPWD',
  'SHLVL',
  'INIT_CWD',
  'HUSKY',
  'HUSKY_GIT_PARAMS',
  'GIT_PREFIX',
  'CODEX_TOOL_CALL_ID',
  'npm_command',
  'npm_config_argv',
]);

/** @returns {boolean} */
function automated() {
  return Boolean(
    process.env['CI'] || process.env['GITHUB_ACTIONS'] || process.env['GITHUB_EVENT_NAME'],
  );
}

/** @param {Context} context @param {string} executable @param {string[]} args @param {NodeJS.ProcessEnv} [env] @returns {string} */
function output(context, executable, args, env = process.env) {
  const result = spawnSync(executable, args, {
    cwd: context.cwd,
    env,
    encoding: 'utf8',
    timeout: 10_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0) throw new ReceiptError('Verification inputs are unavailable.');
  return result.stdout;
}

/** @param {string | Buffer} value @returns {string} */
function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

/** @param {string} root @param {string} file @returns {void} */
function requireContained(root, file) {
  const local = relative(root, file);
  if (local === '..' || local.startsWith(`..${sep}`) || isAbsolute(local))
    throw new ReceiptError(
      'External symlink detected. Check that this checkout has its own dependencies.',
    );
}

/** @param {unknown} error @returns {boolean} */
function missingFile(error) {
  return error !== null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT';
}

/** @param {string} file @returns {import('node:fs').Stats | undefined} */
function fileStat(file) {
  try {
    return lstatSync(file);
  } catch (error) {
    if (missingFile(error)) return undefined;
    throw error;
  }
}

/** @param {import('node:fs').Stats} stat @returns {string} */
function sourceMode(stat) {
  if (stat.isSymbolicLink()) return '120000';
  return stat.mode & 0o111 ? '100755' : '100644';
}

/** @param {import('node:fs').Stats} before @param {import('node:fs').Stats} after @returns {boolean} */
function sameFile(before, after) {
  return (
    after.isFile() &&
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.mode === after.mode &&
    before.size === after.size &&
    before.mtimeMs === after.mtimeMs &&
    before.ctimeMs === after.ctimeMs
  );
}

/** @param {string} file @param {import('node:fs').Stats} checked @returns {Buffer} */
function readRegularFile(file, checked) {
  if (![constants.O_NOFOLLOW, constants.O_NONBLOCK].every(Number.isInteger))
    throw new ReceiptError('Safe file-open flags are unavailable for local verification reuse.');
  const descriptor = openSync(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (!sameFile(checked, fstatSync(descriptor)))
      throw new ReceiptError('Verification input changed before reading.');
    const contents = readFileSync(descriptor);
    if (!sameFile(checked, fstatSync(descriptor)))
      throw new ReceiptError('Verification input changed while reading.');
    return contents;
  } finally {
    closeSync(descriptor);
  }
}

/** @param {string} executable @returns {{device: number, inode: number, content: string}} */
function executableIdentity(executable) {
  const stat = lstatSync(executable);
  return { device: stat.dev, inode: stat.ino, content: digest(readRegularFile(executable, stat)) };
}

/** @param {string} left @param {string} right @returns {number} */
function compare(left, right) {
  return left.localeCompare(right, 'en');
}

/** @param {Context} context @param {VersionBump} [bump] @returns {{content: string, tree: string}} */
function source(context, bump) {
  const root = realpathSync(context.cwd);
  const algorithm = output(context, context.git, ['rev-parse', '--show-object-format']).trim();
  if (!['sha1', 'sha256'].includes(algorithm))
    throw new ReceiptError('Unsupported Git object format.');
  const names = new Set(
    output(context, context.git, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'])
      .split('\0')
      .filter(Boolean),
  );
  const hash = createHash('sha256');
  /** @type {string[]} */
  const tree = [];
  for (const name of [...names].sort(compare)) {
    const file = join(root, name);
    const stat = fileStat(file);
    if (stat === undefined) continue;
    if (!stat.isFile() && !stat.isSymbolicLink())
      throw new ReceiptError('Unsupported source entry.');
    const mode = sourceMode(stat);
    const bytes = stat.isSymbolicLink()
      ? Buffer.from(readlinkSync(file))
      : readRegularFile(file, stat);
    // Compare the validated bump with the preversion inputs. The Git tree below
    // still uses every actual byte, including the three newly written files.
    const verifiedBytes =
      bump && versionFiles.has(name) && stat.isFile()
        ? Buffer.from(output(context, context.git, ['show', `${bump.base}:${name}`]))
        : bytes;
    hash.update(JSON.stringify([name, mode, verifiedBytes.length])).update(verifiedBytes);
    if (stat.isSymbolicLink()) {
      const target = realpathSync(file);
      requireContained(root, target);
      hash.update(readRegularFile(target, lstatSync(target)));
    }
    const object = createHash(algorithm)
      .update(`blob ${bytes.length}\0`)
      .update(bytes)
      .digest('hex');
    tree.push(`${mode} blob ${object}\t${name}`);
  }
  tree.sort(compare);
  return { content: hash.digest('hex'), tree: digest(tree.join('\0')) };
}

/** @param {string} root @param {string} file @returns {string} */
function dependencyLink(root, file) {
  const target = readlinkSync(file);
  const local = resolve(dirname(file), target);
  requireContained(root, local);
  if (dependencyOutputs.has(relative(root, local).split(sep)[0] ?? ''))
    throw new ReceiptError('Dependencies linked into generated caches cannot reuse verification.');
  try {
    requireContained(root, realpathSync(file));
  } catch (error) {
    // pnpm can leave unused internal links behind. The inventory hashes the link and any
    // target that later appears; every physical link is checked for escapes from this root.
    if (!missingFile(error)) throw error;
  }
  return target;
}

/** @param {Context} context @returns {string} */
function installedDependencies(context) {
  const root = realpathSync(join(context.cwd, 'node_modules'));
  const hash = createHash('sha256');
  /** @param {string} directory @param {string} prefix */
  function visit(directory, prefix) {
    for (const name of readdirSync(directory).sort(compare)) {
      if (prefix === '' && dependencyOutputs.has(name)) continue;
      const file = join(directory, name);
      const local = `${prefix}${name}`;
      const stat = lstatSync(file);
      hash.update(JSON.stringify([local, stat.mode]));
      if (stat.isSymbolicLink()) {
        hash.update(dependencyLink(root, file));
      } else if (stat.isDirectory()) {
        visit(file, `${local}/`);
      } else if (stat.isFile()) {
        hash.update(digest(readRegularFile(file, stat)));
      } else throw new ReceiptError('Unsupported installed dependency entry.');
    }
  }
  visit(root, '');
  return hash.digest('hex');
}

/** @param {unknown} value @returns {unknown} */
function canonicalJson(value) {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => compare(left, right))
      .map(([name, child]) => [name, canonicalJson(child)]),
  );
}

/** @param {string} entry @param {string} localBin @returns {string} */
function searchPathEntry(entry, localBin) {
  if (entry === 'node_modules/.bin') return localBin;
  if (!entry.endsWith(`${sep}node_modules${sep}.bin`)) return entry;
  try {
    return realpathSync(dirname(entry)) === dirname(localBin) ? localBin : entry;
  } catch {
    return entry;
  }
}

/** @param {Context} context @param {string} defaultGitPath @returns {string} */
function environment(context, defaultGitPath) {
  /** @type {NodeJS.ProcessEnv} */
  const effective = {
    ...process.env,
    GIT_EXEC_PATH: process.env['GIT_EXEC_PATH'] ?? defaultGitPath,
  };
  // The documented release command adds only SSH transport keepalives.
  if (effective['GIT_SSH_COMMAND'] === 'ssh -o ServerAliveInterval=30 -o ServerAliveCountMax=6')
    delete effective['GIT_SSH_COMMAND'];
  // Nested pnpm scripts can use the resolved executable instead of its symlink.
  const manager = effective['npm_execpath'];
  if (manager && isAbsolute(manager)) effective['npm_execpath'] = realpathSync(manager);
  const localBin = join(realpathSync(join(context.cwd, 'node_modules')), '.bin');
  const searchPath = (process.env['PATH'] ?? '')
    .split(delimiter)
    .map((entry) => searchPathEntry(entry, localBin))
    .filter((entry) => entry !== defaultGitPath);
  const values = Object.entries(effective)
    .filter(
      ([name]) =>
        !bookkeeping.has(name) &&
        !name.startsWith('npm_lifecycle_') &&
        !name.startsWith('npm_package_'),
    )
    .map(([name, value]) => [
      name,
      name === 'PATH' ? [...new Set(searchPath)].join(delimiter) : value,
    ])
    .sort(([left = ''], [right = '']) => left.localeCompare(right));
  return digest(JSON.stringify(values));
}

/** @param {Context} context @param {VersionBump} [bump] @returns {Fingerprint} */
function fingerprint(context, bump) {
  const files = source(context, bump);
  const defaultGitPath = output(context, context.git, ['--exec-path'], {
    ...process.env,
    GIT_EXEC_PATH: undefined,
  }).trim();
  const runtime = {
    root: realpathSync(context.cwd),
    executable: realpathSync(process.execPath),
    versions: process.versions,
    platform: process.platform,
    architecture: process.arch,
    git: executableIdentity(context.git),
    gitVersion: output(context, context.git, ['--version']).trim(),
    pnpm: realpathSync(context.pnpm),
    managerVersion: output(context, context.pnpm, ['--version']).trim(),
    // Includes user/global settings such as script-shell, without storing their plaintext.
    managerConfiguration: digest(
      JSON.stringify(
        canonicalJson(JSON.parse(output(context, context.pnpm, ['config', 'list', '--json']))),
      ),
    ),
    environment: environment(context, defaultGitPath),
  };
  return {
    sourceTree: files.tree,
    inputs: digest(
      JSON.stringify([schema, files.content, installedDependencies(context), runtime]),
    ),
  };
}

/** @param {Context} context @returns {string} */
function receiptDirectory(context) {
  const directory = output(context, context.git, ['rev-parse', '--absolute-git-dir']).trim();
  return join(directory, 'abyss-verification');
}

/** @param {string} directory @param {string} name @param {string} contents */
function atomicWrite(directory, name, contents) {
  mkdirSync(directory, { recursive: true });
  const temporary = join(directory, `${name}.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, contents, { mode: 0o600, flag: 'wx' });
    renameSync(temporary, join(directory, name));
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** @param {Context} context @returns {string} */
function artifacts(context) {
  return digest(
    JSON.stringify(
      ['main.js', 'dist/styles.css'].map((file) => [
        file,
        digest(readFileSync(join(context.cwd, file))),
      ]),
    ),
  );
}

// eslint-plugin-obsidianmd builds its API map beside the resolved Obsidian package.
// With pnpm this is inside the dependency inventory. Populate it before the first
// snapshot and keep hashing it, since the lint rule reads it on subsequent runs.
/** @param {Context} context */
function prepareApiMap(context) {
  const root = realpathSync(join(context.cwd, 'node_modules'));
  const obsidian = join(root, 'obsidian');
  if (!fileStat(obsidian)) return;
  const installed = realpathSync(obsidian);
  requireContained(root, installed);
  const map = join(dirname(installed), '.cache', 'eslint-plugin-obsidianmd', 'since-map.json');
  if (fileStat(map)) return;
  const result = spawnSync(
    context.pnpm,
    ['exec', 'eslint', 'src/obsidianMoment.ts', '--max-warnings', '0'],
    {
      cwd: context.cwd,
      stdio: 'inherit',
      timeout: 120_000,
    },
  );
  if (result.status !== 0) throw new ReceiptError('Could not prepare the Obsidian API map.');
}

/** @param {Context} context @returns {Started | undefined} */
export function beginVerification(context) {
  try {
    const directory = receiptDirectory(context);
    const generation = randomUUID();
    atomicWrite(directory, 'generation', generation);
    if (automated()) return undefined;
    prepareApiMap(context);
    return { directory, generation, fingerprint: fingerprint(context) };
  } catch (error) {
    reportFailure(error);
    return undefined;
  }
}

/** @param {Context} context @param {Started | undefined} started @returns {boolean} */
export function finishVerification(context, started) {
  if (started === undefined) return false;
  try {
    const after = fingerprint(context);
    if (after.inputs !== started.fingerprint.inputs)
      return unavailable('Verification inputs changed during the run.');
    if (readFileSync(join(started.directory, 'generation'), 'utf8') !== started.generation)
      return unavailable('A newer verification started.');
    atomicWrite(
      started.directory,
      'success.json',
      JSON.stringify({
        schema,
        generation: started.generation,
        finishedAt: Date.now(),
        ...after,
        artifacts: artifacts(context),
      }),
    );
    return true;
  } catch (error) {
    return reportFailure(error);
  }
}

/** @param {Context} context @param {string} revision */
function committedTree(context, revision) {
  const entries = output(context, context.git, ['ls-tree', '-r', '-z', revision])
    .split('\0')
    .filter(Boolean)
    .sort(compare);
  return digest(entries.join('\0'));
}

/** @param {Context} context @param {VersionBump} [bump] @returns {boolean} */
export function canReuseVerification(context, bump) {
  if (automated()) return false;
  try {
    const directory = receiptDirectory(context);
    const generation = readFileSync(join(directory, 'generation'), 'utf8');
    /** @type {unknown} */
    const receipt = JSON.parse(readFileSync(join(directory, 'success.json'), 'utf8'));
    if (receipt === null || typeof receipt !== 'object' || Array.isArray(receipt))
      return unavailable('Invalid receipt.');
    if (!('schema' in receipt) || receipt.schema !== schema)
      return unavailable('Incompatible receipt.');
    if (!('generation' in receipt) || receipt.generation !== generation)
      return unavailable('No success for the latest verification.');
    if (!('finishedAt' in receipt) || typeof receipt.finishedAt !== 'number')
      return unavailable('Invalid receipt timestamp.');
    const age = Date.now() - receipt.finishedAt;
    if (!Number.isFinite(age) || age < 0 || age > lifetime)
      return unavailable('Verification expired or has an invalid timestamp.');
    const committed = committedTree(context, bump?.head ?? 'HEAD');
    // Retrying a failed push can follow a fresh verify of the tagged commit itself.
    const tree = 'sourceTree' in receipt ? receipt.sourceTree : undefined;
    const previous = tree === committed ? undefined : bump;
    if (previous && tree !== committedTree(context, previous.base))
      return unavailable('The version bump does not follow the verified tree.');
    const current = fingerprint(context, previous);
    if (!('inputs' in receipt) || current.inputs !== receipt.inputs)
      return unavailable(
        'Verification inputs changed (files, dependencies, tools or environment).',
      );
    if (current.sourceTree !== committed)
      return unavailable('Working tree differs from the pushed commit.');
    if (!('artifacts' in receipt) || artifacts(context) !== receipt.artifacts)
      return unavailable('Build artifacts changed.');
    return (
      readFileSync(join(directory, 'generation'), 'utf8') === generation ||
      unavailable('A newer verification started.')
    );
  } catch (error) {
    return reportFailure(error);
  }
}
