import type { RuleFile } from '../../src/rules/ruleFile';
import type { RuleRunReport } from '../../src/rules/RulesRuntime';
import type { SubtaskSnapshot, TaskSnapshot } from '../../src/tasks';
import type { MatrixCase } from './cases.mts';
import { generateCases } from './cases.mts';
import { runColdArchive } from './coldArchive.mts';
import { verifyCoverage } from './coverage.mts';
import {
  application,
  diagnostic,
  fs,
  hashes,
  hostState,
  ownerWindow,
  path,
  remote,
  requireValue,
  type Config,
  type NativePlugin,
} from './host.mts';
import { runNativeLifecycle } from './lifecycle.mts';
import { retirePlugin } from './retire.mts';
import { outsideControl } from './scope-control.mts';
import { runTrackingOverlap } from './trackingOverlap.mts';
import { processIdentity, windowState } from './window.mts';
export { bind } from './host.mts';
export { identity, prepareForeground, quit, restoreWindow, verifyWindow } from './window.mts';
export {
  automation,
  awaitSources,
  compareBytes,
  createNotes,
  guard,
  identify,
  install,
  inventory,
  json,
  restore,
  start,
};
const id = 'abyss-tasks';
export interface FileEvidence {
  text: string;
  sha256: string;
  mtimeNs: string;
}
export type FilesEvidence = Record<string, FileEvidence | null>;
interface Result {
  id: string;
  group: string;
  passed: boolean;
  errors: string[];
}
interface Replay {
  report: RuleRunReport;
  storedCounts: Record<string, number>;
  bytesAndMtimesUnchanged: boolean;
  automationBytesAndMtimeUnchanged: boolean;
  writes: Write[];
}
interface Write {
  phase: string;
  path: string;
}
interface CaseLog {
  id: string;
  group: string;
  definition: MatrixCase['definition'];
  initial: MatrixCase['files'];
  expectedCount: number;
  rationale: string | undefined;
  expectedIssue: MatrixCase['expectedIssue'];
  allowedTokenAdditions: MatrixCase['markers'];
  expectedAfterRemovingAddedTokens: MatrixCase['expected'];
  dynamicChecks: MatrixCase['dynamic'];
  errors: string[];
  before?: FilesEvidence;
  after?: FilesEvidence;
  automaticCounter?: number | undefined;
  automaticReport?: RuleRunReport;
  replay?: Replay;
  canonical?: unknown;
  actual?: FilesEvidence;
  modificationEvents?: Write[];
  passed?: boolean;
  outOfScope?: {
    path: string;
    before: FilesEvidence;
    after: FilesEvidence;
    replay: FilesEvidence;
    writes: Write[];
  };
}
interface Summary {
  started: string;
  bundle: string;
  protocol: string;
  host: unknown;
  namespace: string;
  expected: number;
  results: Result[];
  runnerError?: string;
  finished?: string;
  commands?: number;
  passed?: boolean;
}
export const fileEvidence = (files: FilesEvidence, key: string) =>
  requireValue(files[key], 'Missing Markdown ' + key);

const iso = '\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:Z|[+-]\\d{2}:\\d{2})';
const pause = (ms: number) => new Promise((resolve) => ownerWindow.setTimeout(resolve, ms));
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}
function guard(cfg: Config) {
  check(
    application.vault.getName() === 'dev-vault-tasks' &&
      fs.realpathSync(application.vault.adapter.getBasePath()) === cfg.vault,
    'Refusing a different vault',
  );
  check(
    fs.realpathSync(remote.app.getPath('userData')) === cfg.profile,
    'Refusing a different application profile',
  );
}
function json(file: string, data: unknown) {
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(file + '.tmp', file);
}
async function waitFor(fn: () => boolean, label: string, ms = 12e3) {
  const limit = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > limit) throw Error('Timed out waiting for ' + label);
    await pause(24);
  }
}
function inventory(c: MatrixCase, cfg: Config): FilesEvidence {
  return Object.fromEntries(
    Object.keys(c.files).map((key) => {
      const f = path.join(cfg.vault, cfg.scope, key);
      if (!fs.existsSync(f)) return [key, null];
      const b = fs.readFileSync(f);
      return [
        key,
        {
          text: b.toString('utf8'),
          sha256: hashes.createHash('sha256').update(b).digest('hex'),
          mtimeNs: String(fs.statSync(f, { bigint: true }).mtimeNs),
        },
      ];
    }),
  );
}
function compareBytes(c: MatrixCase, after: FilesEvidence) {
  const normalized: Record<string, string> = {};
  for (const name of Object.keys(c.files)) {
    check(after[name], name + ' disappeared');
    normalized[name] = fileEvidence(after, name).text;
  }
  for (const item of c.dynamic) {
    const rows = requireValue(normalized[item.file], item.file).split('\n');
    if (item.kind === 'start') {
      const i = requireValue(item.index, 'timer line') + 1;
      check(
        new RegExp('^\\s+- ' + iso + ' →$', 'u').test(rows[i] ?? ''),
        'Expected one open timestamp in ' + item.file + ': ' + rows[i],
      );
      rows.splice(i, 1);
      normalized[item.file] = rows.join('\n');
    } else if (item.kind === 'stop') {
      const i = requireValue(item.index, 'timer line'),
        re = new RegExp(' → ' + iso + '$', 'u');
      check(re.test(rows[i] ?? ''), 'Expected closed timestamp in ' + item.file + ': ' + rows[i]);
      rows[i] = requireValue(rows[i], 'timestamp row').replace(re, ' →');
      normalized[item.file] = rows.join('\n');
    } else {
      const body = requireValue(normalized[item.file], item.file),
        original = requireValue(c.files[item.file], item.file),
        block = item.input;
      check(
        body === original + block || body === original + '\n' + block,
        'Archive bytes did not append the single source block',
      );
      normalized[item.file] = original;
    }
  }
  for (const m of c.markers) {
    const rows = requireValue(normalized[m.file], m.file).split('\n'),
      l = rows[m.line] ?? '';
    const at = l.indexOf(m.token);
    check(
      at >= 0 && l.indexOf(m.token, at + m.token.length) === -1,
      'Expected ' +
        JSON.stringify(m.token) +
        ' once on ' +
        m.file +
        ' line ' +
        (m.line + 1) +
        ': ' +
        l,
    );
    rows[m.line] = l.slice(0, at) + l.slice(at + m.token.length);
    normalized[m.file] = rows.join('\n');
  }
  for (const [name, expected] of Object.entries(c.expected))
    check(
      normalized[name] === expected,
      'Byte mismatch in ' +
        name +
        '; wanted ' +
        JSON.stringify(expected) +
        '; normalized actual ' +
        JSON.stringify(normalized[name]),
    );
}
function automation(cfg: Config) {
  const f = path.join(cfg.vault, application.vault.configDir, 'plugins', id, 'rules.json');
  const bytes = fs.readFileSync(f);
  return {
    sha256: hashes.createHash('sha256').update(bytes).digest('hex'),
    mtimeNs: String(fs.statSync(f, { bigint: true }).mtimeNs),
    counts: Object.fromEntries(
      (JSON.parse(bytes.toString('utf8')) as RuleFile).rules.map((e) => [
        e.definition.id,
        e.runCount,
      ]),
    ),
  };
}
async function createNotes(c: MatrixCase, cfg: Config) {
  check(!application.vault.getAbstractFileByPath(cfg.scope), 'Previous case folder remains');
  await application.vault.createFolder(cfg.scope);
  for (const [key, body] of Object.entries(c.files)) {
    const location = cfg.scope + '/' + key,
      parent = location.slice(0, location.lastIndexOf('/'));
    if (!application.vault.getAbstractFileByPath(parent))
      await application.vault.createFolder(parent);
    await application.vault.create(location, body);
  }
}
function awaitSources(c: MatrixCase, cfg: Config, plugin: NativePlugin, pre: boolean) {
  return waitFor(
    () =>
      Object.entries(c.files).every(([key, bytes]) => {
        if (key === 'archive.md') return true;
        const full = cfg.scope + '/' + key,
          file = application.vault.getFileByPath(full);
        if (!file || !application.metadataCache.getFileCache(file)) return false;
        const source = plugin.taskIndex.projectSources().get(full);
        return (
          source.type === 'ok' &&
          source.value?.content ===
            (pre ? bytes : fs.readFileSync(path.join(cfg.vault, full), 'utf8'))
        );
      }) && !plugin.rulesRuntime.status.running,
    'accepted current Markdown',
  );
}
function nodes(plugin: NativePlugin, cfg: Config, c: MatrixCase) {
  const fold = (n: TaskSnapshot | SubtaskSnapshot): unknown => ({
    title: n.markdownTitle,
    status: n.statusSymbol,
    tags: n.tags,
    planning: n.planning,
    recurrence: n.recurrence,
    description: n.description,
    comments: n.comments.map((x) => x.text),
    entries: n.timeEntries,
    dependsOn: n.dependsOn,
    id: n.dependencyId,
    children: n.subtasks.map(fold),
  });
  return Object.fromEntries(
    Object.keys(c.files).map((k) => [
      k,
      plugin.taskIndex
        .ruleSources()
        .roots(cfg.scope + '/' + k)
        .map(fold),
    ]),
  );
}
async function removeCaseFolder(scope: string, c: MatrixCase) {
  const folder = application.vault.getAbstractFileByPath(scope);
  if (!folder) return;
  const files = application.vault.getFiles().filter((f) => f.path.startsWith(scope + '/'));
  check(
    files.every((f) =>
      Object.prototype.hasOwnProperty.call(c.files, f.path.slice(scope.length + 1)),
    ),
    'Unowned file in case folder',
  );
  await application.vault.delete(folder, true);
}
export function matchesCaseIssues(
  c: MatrixCase,
  revision: number,
  issues: RuleRunReport['issues'],
): boolean {
  if (c.expectedIssue === undefined) return issues.length === 0;
  const [issue] = issues;
  return (
    issues.length === 1 &&
    issue !== undefined &&
    issue.ruleId === c.id &&
    issue.revision === revision &&
    issue.nodeId === c.expectedIssue.nodeId &&
    issue.message === c.expectedIssue.message
  );
}
async function perform(c: MatrixCase, cfg: Config, plugin: NativePlugin): Promise<Result> {
  const store = plugin.rulesStore,
    runtime = plugin.rulesRuntime,
    writes: Write[] = [];
  const file = path.join(cfg.out, 'cases', c.id + '.json');
  const log: CaseLog = {
    id: c.id,
    group: c.group,
    definition: c.definition,
    initial: c.files,
    expectedCount: c.expectedCount,
    rationale: c.rationale,
    expectedIssue: c.expectedIssue,
    allowedTokenAdditions: c.markers,
    expectedAfterRemovingAddedTokens: c.expected,
    dynamicChecks: c.dynamic,
    errors: [],
  };
  const outside = outsideControl(c, cfg),
    controlCfg = { ...cfg, scope: outside.scope };
  let phase = 'creating',
    subscription;
  try {
    await createNotes(outside.scenario, controlCfg);
    await awaitSources(outside.scenario, controlCfg, plugin, true);
    const controlBefore = inventory(outside.scenario, controlCfg);
    await createNotes(c, cfg);
    await awaitSources(c, cfg, plugin, true);
    const before = inventory(c, cfg);
    log.before = before;
    phase = 'automatic';
    subscription = application.vault.on('modify', (f) => {
      if (f.path.startsWith(cfg.scope + '/') || f.path.startsWith(outside.scope + '/'))
        writes.push({ phase, path: f.path });
    });
    const entry = await store.addRule(c.definition);
    await store.setEnabled(c.definition.id, entry.revision, true);
    await runtime.idle();
    await awaitSources(c, cfg, plugin, false);
    await pause(28);
    await runtime.idle();
    await awaitSources(c, cfg, plugin, false);
    const after = inventory(c, cfg),
      saved = automation(cfg);
    log.after = after;
    log.automaticCounter = saved.counts[c.id];
    log.automaticReport = runtime.status.report;
    try {
      compareBytes(c, after);
    } catch (e) {
      log.errors.push(String(e));
    }
    if (saved.counts[c.id] !== c.expectedCount)
      log.errors.push('Expected counter ' + c.expectedCount + ', observed ' + saved.counts[c.id]);
    for (const key of Object.keys(c.files)) {
      if (
        fileEvidence(after, key).text === fileEvidence(before, key).text &&
        fileEvidence(after, key).mtimeNs !== fileEvidence(before, key).mtimeNs
      )
        log.errors.push('Unchanged note was rewritten: ' + key);
    }
    const controlAfter = inventory(outside.scenario, controlCfg);
    phase = 'replay';
    const replay = await runtime.runAll();
    await runtime.idle();
    await awaitSources(c, cfg, plugin, false);
    const again = inventory(c, cfg),
      savedAgain = automation(cfg);
    const controlReplay = inventory(outside.scenario, controlCfg),
      controlWrites = writes.filter((w) => w.path.startsWith(outside.scope + '/'));
    log.outOfScope = {
      path: outside.scope,
      before: controlBefore,
      after: controlAfter,
      replay: controlReplay,
      writes: controlWrites,
    };
    if (
      JSON.stringify(controlBefore) !== JSON.stringify(controlAfter) ||
      JSON.stringify(controlBefore) !== JSON.stringify(controlReplay) ||
      controlWrites.length
    )
      log.errors.push('Matching out-of-scope fixture changed');
    log.replay = {
      report: replay,
      storedCounts: savedAgain.counts,
      bytesAndMtimesUnchanged: JSON.stringify(again) === JSON.stringify(after),
      automationBytesAndMtimeUnchanged: JSON.stringify(savedAgain) === JSON.stringify(saved),
      writes: writes.filter((x) => x.phase === 'replay'),
    };
    if (
      replay.changed ||
      !log.replay.bytesAndMtimesUnchanged ||
      !log.replay.automationBytesAndMtimeUnchanged ||
      log.replay.writes.length
    )
      log.errors.push('Replay did not converge without writes');
    const current = requireValue(
      store.state.rules.find((e) => e.definition.id === c.id),
      'Missing active rule ' + c.id,
    );
    if (!matchesCaseIssues(c, current.revision, replay.issues))
      log.errors.push('Unexpected replay issues: ' + JSON.stringify(replay.issues));
    if (log.errors.length) log.canonical = nodes(plugin, cfg, c);
  } catch (e) {
    log.errors.push(phase + ': ' + diagnostic(e));
    log.actual = inventory(c, cfg);
    log.canonical = nodes(plugin, cfg, c);
  } finally {
    if (subscription) application.vault.offref(subscription);
    log.modificationEvents = writes;
    const enabled = store.state.rules.find((e) => e.definition.id === c.id);
    if (enabled) await store.removeRule(c.id, enabled.revision);
    await runtime.idle();
    await removeCaseFolder(outside.scope, outside.scenario);
    await removeCaseFolder(cfg.scope, c);
    log.passed = log.errors.length === 0;
    json(file, log);
  }
  return { id: c.id, group: c.group, passed: log.errors.length === 0, errors: log.errors };
}
function identify(cfg: Config) {
  guard(cfg);
  const original = application.plugins.plugins[id];
  check(original, 'Original plugin not enabled');
  check(!application.vault.getAbstractFileByPath(cfg.namespace), 'QA namespace exists');
  const data = {
    window: windowState(),
    process: processIdentity(cfg),
    layout: application.workspace.getLayout(),
    recent: application.workspace.recentFileTracker.serialize(),
    enabled: true,
    debugger: remote.getCurrentWebContents().debugger.isAttached(),
    today: /* @__PURE__ */ new Date().toLocaleDateString('en-CA'),
    version: remote.app.getVersion(),
    viewport: [innerWidth, innerHeight],
    configDir: application.vault.configDir,
  };
  json(cfg.temp + '/host.json', data);
  return JSON.stringify({ today: data.today, version: data.version, configDir: data.configDir });
}
async function install(cfg: Config) {
  guard(cfg);
  const dir = path.join(cfg.vault, application.vault.configDir, 'plugins', id);
  for (const l of application.workspace.getLeavesOfType('task-calendar-panel')) l.detach();
  await retirePlugin();
  for (const name of [
    'main.js',
    'manifest.json',
    'data.json',
    'state.json',
    ...(cfg.css ? ['styles.css'] : []),
  ])
    fs.copyFileSync(path.join(cfg.temp, 'candidate', name), path.join(dir, name));
  for (const name of ['automation.json', 'rules.json', 'rules.JSON', 'automation.json.migrating']) {
    const file = path.join(dir, name);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
  await application.vault.createFolder(cfg.namespace);
  await application.plugins.enablePlugin(id);
  const p = application.plugins.plugins[id];
  check(p?.rulesStore && p?.rulesRuntime, 'Installed build has no Rules runtime');
  await waitFor(
    () =>
      p.rulesStore.state.ready && p.taskIndex.integrationReads().capture().lifecycle === 'ready',
    'ready index and rule store',
  );
  check(
    p.rulesStore.state.rules.length === 0 && p.settings.taskIgnoreQuery.includes(cfg.namespace),
    'Invalid QA configuration',
  );
  return JSON.stringify({
    ready: true,
    commandRuntimes: p.commandRuntimes.size,
    statuses: p.ruleStatuses().map((s) => [s.symbol, s.name]),
  });
}
function start(cfg: Config) {
  guard(cfg);
  const host = hostState(cfg),
    p = application.plugins.plugins[id];
  const full = generateCases(cfg.scope, host.today);
  const filter = cfg.filter ? new RegExp(cfg.filter) : undefined;
  const selected = (name: string) => filter === undefined || filter.test(name);
  const cases = full.filter((c) => selected(c.id));
  const lifecycleSelected = selected('lifecycle');
  const coldSelected = selected('cold-archive') || selected('relocated-archive');
  const trackingSelected = filter !== undefined && selected('tracking-overlap');
  check(
    cases.length > 0 || lifecycleSelected || coldSelected || trackingSelected,
    'No matching native cases',
  );
  json(path.join(cfg.out, 'coverage.json'), verifyCoverage(full));
  const summary: Summary = {
    started: /* @__PURE__ */ new Date().toISOString(),
    bundle: cfg.bundle,
    protocol: cfg.protocol,
    host: { today: host.today, version: host.version, viewport: host.viewport },
    namespace: cfg.namespace,
    expected: cases.length,
    results: [],
  };
  const progress = (current: string) =>
    json(path.join(cfg.out, 'progress.json'), {
      current,
      total: cases.length,
      done: summary.results.length,
      failed: summary.results.filter((x) => !x.passed).length,
    });
  void (async () => {
    try {
      if (trackingSelected) {
        progress('tracking-overlap');
        json(path.join(cfg.out, 'tracking-overlap.json'), await runTrackingOverlap(cfg));
      }
      for (const c of cases) {
        if (fs.existsSync(cfg.temp + '/cancel')) throw Error('QA cancelled');
        progress(c.id);
        summary.results.push(await perform(c, cfg, p));
      }
      if (lifecycleSelected) {
        progress('lifecycle');
        const lifecycle = await runNativeLifecycle(cfg);
        json(path.join(cfg.out, 'lifecycle.json'), lifecycle);
      }
      if (coldSelected) {
        progress('cold archive');
        await runColdArchive(cfg);
      }
    } catch (e) {
      summary.runnerError = diagnostic(e);
    } finally {
      summary.finished = /* @__PURE__ */ new Date().toISOString();
      summary.commands = Math.max(
        p.commandRuntimes.size,
        application.plugins.plugins[id]?.commandRuntimes.size ?? 0,
      );
      summary.passed =
        !summary.runnerError &&
        summary.results.length === cases.length &&
        summary.results.every((x) => x.passed);
      json(path.join(cfg.out, 'summary.json'), summary);
      progress('finished');
    }
  })();
  return 'Started ' + cases.length + ' cases';
}
async function restore(cfg: Config) {
  guard(cfg);
  const initial = hostState(cfg);
  const dir = path.join(application.vault.configDir, 'plugins', id),
    original = path.join(cfg.temp, 'original', dir);
  for (const l of application.workspace.getLeavesOfType('task-calendar-panel')) l.detach();
  await retirePlugin();
  const folder = application.vault.getAbstractFileByPath(cfg.namespace);
  if (folder) await application.vault.delete(folder, true);
  for (const name of [
    'main.js',
    'manifest.json',
    'data.json',
    'state.json',
    'automation.json',
    'automation.json.migrating',
    'rules.json',
    'rules.JSON',
    ...(cfg.css ? ['styles.css'] : []),
  ]) {
    const source = path.join(original, name),
      dest = path.join(cfg.vault, dir, name);
    if (fs.readdirSync(original).includes(name)) fs.copyFileSync(source, dest);
    else if (fs.readdirSync(path.dirname(dest)).includes(name)) fs.unlinkSync(dest);
  }
  if (initial.enabled) await application.plugins.enablePlugin(id);
  await waitFor(
    () =>
      application.plugins.plugins[id].taskIndex.integrationReads().capture().lifecycle === 'ready',
    'original index readiness',
  );
  await application.workspace.changeLayout(initial.layout);
  application.workspace.recentFileTracker.load(initial.recent);
  application.workspace.requestSaveLayout.cancel();
  await application.workspace.saveLayout();
  application.workspace.requestSaveLayout.cancel();
  return JSON.stringify({
    ready: true,
    fixtureRemoved: !application.vault.getAbstractFileByPath(cfg.namespace),
  });
}
