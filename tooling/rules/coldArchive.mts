import { readRuleFile } from '../../src/rules/ruleFile';
import type { RuleDefinition } from '../../src/rules/ruleSchema';
import { application, fs, hashes, ownerWindow, path, requireValue, type Config } from './host.mts';
import { retirePlugin } from './retire.mts';
import { processIdentity } from './window.mts';

const pluginId = 'abyss-tasks';
const livePlugin = () => application.plugins.plugins[pluginId];
const first = 'qa-cold-archive-interrupted';
const second = 'qa-cold-archive-other';
const pendingTask = '- [x] Previously copied #qa-cold-archive\n';
const independentTask = '- [x] Independent #qa-cold-archive\n';
const source = '# A line inserted by sync after the copy\n' + pendingTask;
const priorArchive = '# Archive\n' + pendingTask;
const files = {
  'Pending.md': source,
  'Independent.md': independentTask,
  'archive.md': priorArchive,
  'Unrelated.md': '- [x] Unrelated #unmatched\n',
};
function ensure(ok: unknown, detail: string): asserts ok {
  if (!ok) throw Error('Native cold archive: ' + detail);
}
function rule(scope: string, id: string): RuleDefinition {
  return {
    id,
    name: id,
    when: {
      id: 'both',
      kind: 'group',
      match: 'all',
      children: [
        { id: 'file', kind: 'predicate', field: 'filePath', op: 'contains', value: scope + '/' },
        { id: 'tag', kind: 'predicate', field: 'tags', op: 'has', value: '#qa-cold-archive' },
      ],
    },
    then: [{ id: 'archive', kind: 'archive' }],
  };
}
function physical(file: string) {
  const b = fs.readFileSync(file);
  return {
    text: b.toString('utf8'),
    sha256: hashes.createHash('sha256').update(b).digest('hex'),
    mtimeNs: String(fs.statSync(file, { bigint: true }).mtimeNs),
  };
}
function snapshot(cfg: Config) {
  const file = (name: keyof typeof files) => physical(path.join(cfg.vault, cfg.scope, name));
  return {
    pending: file('Pending.md'),
    independent: file('Independent.md'),
    archive: file('archive.md'),
    unrelated: file('Unrelated.md'),
    automation: physical(
      path.join(cfg.vault, application.vault.configDir, 'plugins', pluginId, 'automation.json'),
    ),
  };
}
async function waitFor(probe: () => boolean, condition: string) {
  const until = Date.now() + 12000;
  while (!probe()) {
    ensure(Date.now() < until, condition);
    await new Promise<void>((done) => ownerWindow.setTimeout(done, 20));
  }
}
function inspect(snapshot: ReturnType<typeof physical>) {
  const file = readRuleFile(snapshot.text);
  const a = requireValue(
    file.rules.find((r) => r.definition.id === first),
    'first archive rule',
  );
  const b = requireValue(
    file.rules.find((r) => r.definition.id === second),
    'second archive rule',
  );
  return {
    counts: [a.runCount, b.runCount],
    pending: a.pendingArchive,
    firstEnabled: a.enabled,
    secondEnabled: b.enabled,
  };
}

/** Reopen the real plugin on a durable partial transfer with no surviving native receipt or generation. */
export async function runColdArchive(cfg: Config) {
  processIdentity(cfg);
  ensure(
    cfg.scope === '__abyss_rules_native_qa__/case' &&
      application.vault.getAbstractFileByPath(cfg.scope) === null,
    'scope must be vacant',
  );
  const old = livePlugin();
  ensure(old.rulesStore.state.rules.length === 0, 'prior rules remain');
  await application.vault.createFolder(cfg.scope);
  const pending = {
    token: 'native-cold-partial',
    source: cfg.scope + '/Pending.md',
    line: 0,
    destination: cfg.scope + '/archive.md',
  };
  const make = async (id: string) => {
    const row = await old.rulesStore.addRule(rule(cfg.scope, id));
    return await old.rulesStore.setEnabled(id, row.revision, true);
  };
  const a = await make(first);
  await old.rulesStore.beginArchive(first, a.revision, pending);
  await old.rulesStore.setEnabled(first, a.revision, false);
  await make(second);
  await retirePlugin();
  ensure(!livePlugin(), 'old plugin is still installed');
  for (const [file, text] of Object.entries(files))
    await application.vault.create(cfg.scope + '/' + file, text);
  const before = snapshot(cfg);
  const seeded = inspect(before.automation);
  ensure(
    !seeded.firstEnabled &&
      seeded.secondEnabled &&
      JSON.stringify(seeded.counts) === '[0,0]' &&
      JSON.stringify(seeded.pending) === JSON.stringify(pending),
    'interrupted fixture was not saved',
  );
  const writes: string[] = [];
  const listener = application.vault.on('modify', (f) => {
    if (f.path.startsWith(cfg.scope + '/')) writes.push(f.path);
  });
  const resultPath = path.join(cfg.out, 'cold-archive.json');
  try {
    await application.plugins.enablePlugin(pluginId);
    const fresh = livePlugin();
    ensure(
      fresh &&
        fresh !== old &&
        fresh.rulesRuntime !== old.rulesRuntime &&
        fresh.taskIndex !== old.taskIndex,
      'archive receipt or runtime generation survived reload',
    );
    await waitFor(
      () =>
        fresh.rulesStore.state.ready &&
        fresh.taskIndex.integrationReads().capture().lifecycle === 'ready',
      'cold index did not become ready',
    );
    await waitFor(
      () => physical(path.join(cfg.vault, cfg.scope, 'Independent.md')).text === '',
      'independent file never archived',
    );
    await fresh.rulesRuntime.idle();
    const after = snapshot(cfg);
    const recovered = inspect(after.automation);
    ensure(
      after.pending.text === source &&
        after.pending.mtimeNs === before.pending.mtimeNs &&
        JSON.stringify(after.unrelated) === JSON.stringify(before.unrelated),
      'held source or unrelated note changed',
    );
    ensure(
      after.archive.text === priorArchive + independentTask ||
        after.archive.text === priorArchive + '\n' + independentTask,
      'archive acquired a duplicate copy or unexpected bytes',
    );
    ensure(
      after.independent.text === '' &&
        JSON.stringify(recovered) === JSON.stringify({ ...seeded, counts: [0, 1] }),
      'pending marker or counters changed unexpectedly',
    );
    const onOpen = writes.splice(0);
    const reports = [];
    for (let i = 0; i < 2; i++) {
      const report = await fresh.rulesRuntime.runAll();
      await fresh.rulesRuntime.idle();
      ensure(
        report.changed === 0 &&
          writes.length === 0 &&
          JSON.stringify(snapshot(cfg)) === JSON.stringify(after),
        'replay changed Markdown, automation, counters or mtimes',
      );
      reports.push(report);
    }
    const proof = {
      passed: true,
      freshGeneration: true,
      marker: pending,
      seeded,
      recovered,
      before,
      after,
      onOpen,
      replay: { reports, writes },
    };
    fs.writeFileSync(resultPath, JSON.stringify(proof, null, 2) + '\n');
  } catch (error) {
    fs.writeFileSync(
      resultPath,
      JSON.stringify(
        { passed: false, error: String(error), before, observed: snapshot(cfg), writes },
        null,
        2,
      ) + '\n',
    );
    throw error;
  } finally {
    application.vault.offref(listener);
  }
}
