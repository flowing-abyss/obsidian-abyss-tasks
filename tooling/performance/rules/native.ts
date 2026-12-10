import type { App, TFile } from 'obsidian';
import type { StoredRule } from '../../../src/rules/ruleFile';
import type { RulesRuntime } from '../../../src/rules/RulesRuntime';
import type { RulesStore } from '../../../src/rules/RuleStore';
import type { TaskApplicationApi, TaskQueryApi } from '../../../src/tasks';
import type { TaskIndex } from '../../../src/tasks/infrastructure/TaskIndex';
import { NativeObservation } from '../native-observation';
import { AbyssProfiler, bounded } from '../profiler';
import type { Sample } from '../types';
import { auditWork } from './audit';
import {
  buildWorkload,
  checkAudit,
  checkModifications,
  expectedFixes,
  repetitions,
  scenarios,
  summarizeSamples,
  type Audit,
  type Scenario,
} from './workload';

interface RulesPlugin {
  rulesRuntime: RulesRuntime;
  rulesStore: RulesStore;
  tasks: TaskApplicationApi;
  queries: TaskQueryApi;
  taskIndex: TaskIndex;
}
interface RulesHost extends App {
  plugins: { plugins: Record<string, RulesPlugin | undefined> };
}
type Workload = ReturnType<typeof buildWorkload>;

function check(condition: boolean, detail: string): asserts condition {
  if (!condition) throw Error(`Rules profile: ${detail}`);
}
function frame(): Promise<void> {
  return bounded(
    new Promise<void>((done) =>
      window.requestAnimationFrame(() => {
        done();
      }),
    ),
    5000,
    'visible frame',
  );
}
async function waitFor(read: () => boolean, label: string): Promise<void> {
  const end = performance.now() + 15000;
  while (!read()) {
    check(performance.now() < end, `timed out waiting for ${label}`);
    await frame();
  }
}

class NativeWorkload {
  constructor(
    readonly host: App,
    readonly plugin: RulesPlugin,
    readonly data: Workload,
  ) {}
  file(path: string): TFile {
    const file = this.host.vault.getFileByPath(path);
    check(file !== null, `fixture note disappeared: ${path}`);
    return file;
  }
  private accepted(path: string, text: string): boolean {
    const source = this.plugin.taskIndex.projectSources().get(path);
    return source.type === 'ok' && source.value?.content === text;
  }
  async idle(): Promise<void> {
    while (this.plugin.rulesRuntime.status.running) await this.plugin.rulesRuntime.idle();
  }
  async ready(): Promise<void> {
    await waitFor(
      () => Object.entries(this.data.files).every(([p, text]) => this.accepted(p, text)),
      'corpus ingestion',
    );
    check(
      this.plugin.queries.list().length === this.data.roots,
      'fixture does not exclusively own the eligible corpus',
    );
  }
  async replace(path: string, text: string): Promise<void> {
    const file = this.file(path);
    if ((await this.host.vault.read(file)) !== text) await this.host.vault.modify(file, text);
    await waitFor(() => this.accepted(path, text), path);
    await this.idle();
  }
  rule(id: string): StoredRule {
    const entry = this.plugin.rulesStore.state.rules.find((r) => r.definition.id === id);
    check(entry !== undefined, `missing profile rule ${id}`);
    return entry;
  }
  async enable(id: string, value: boolean): Promise<void> {
    const r = this.rule(id);
    if (r.enabled !== value) await this.plugin.rulesStore.setEnabled(id, r.revision, value);
    await this.idle();
  }
  private initial(path: string): string {
    const text = this.data.files[path];
    check(text !== undefined, 'unknown fixture path');
    return text;
  }
  async setup(s: Scenario): Promise<void> {
    const { bulk, scoped, bulkFiles, target } = this.data;
    const store = this.plugin.rulesStore;
    if (s === 'idle' || s === 'disabled-edit') {
      check(store.state.rules.length === 0, 'idle requires empty configuration');
    } else {
      const rule = s === 'scoped-edit' ? scoped : bulk;
      if (!store.state.rules.some((r) => r.definition.id === rule.id)) await store.addRule(rule);
      await this.enable(rule.id, s !== 'bulk-repair');
    }
    if (s === 'disabled-edit' || s === 'scoped-edit') await this.replace(target, '- [ ] Focus');
    if (s === 'bulk-repair')
      for (const path of bulkFiles) await this.replace(path, this.initial(path));
    await this.idle();
    await frame();
  }
  async run(s: Scenario): Promise<void> {
    if (s === 'idle' || s === 'bulk-replay') {
      const report = await this.plugin.rulesRuntime.runAll();
      check(report.changed === 0 && report.issues.length === 0, 'unexpected replay result');
    } else if (s === 'bulk-repair') {
      await this.enable(this.data.bulk.id, true);
    } else {
      const target = this.plugin.queries.list({ filePath: this.data.target })[0];
      check(target?.markdownTitle === 'Focus', 'missing ordinary edit target');
      const result = await this.plugin.tasks.execute({
        type: 'append-title',
        target: { type: 'task', ref: target.ref },
        markdown: 'selected',
      });
      check(result.type === 'ok' && result.changed, 'ordinary task command failed');
    }
    await this.idle();
  }
  count(): number {
    return this.plugin.rulesStore.state.rules.reduce((sum, r) => sum + r.runCount, 0);
  }
  async replayStamps(s: Scenario): Promise<string | undefined> {
    if (s !== 'bulk-replay' && s !== 'idle') return undefined;
    const notes = Object.keys(this.data.files).map((path) => {
      const file = this.file(path);
      return [path, file.stat.mtime, file.stat.size];
    });
    const settings = await this.host.vault.adapter.stat(
      `${this.host.vault.configDir}/plugins/abyss-tasks/automation.json`,
    );
    return JSON.stringify([notes, settings?.mtime, settings?.size]);
  }
  async verify(s: Scenario): Promise<void> {
    if (s === 'disabled-edit' || s === 'scoped-edit') {
      const expected = `- [ ] Focus selected${s === 'scoped-edit' ? ' #profile-hit' : ''}`;
      check(
        (await this.host.vault.read(this.file(this.data.target))) === expected &&
          this.accepted(this.data.target, expected),
        'wrong scoped edit bytes',
      );
    }
    if (s === 'bulk-replay' || s === 'bulk-repair') {
      for (const path of this.data.bulkFiles) {
        const expected = `${this.data.files[path]} #profile-bulk`;
        check(
          (await this.host.vault.read(this.file(path))) === expected &&
            this.accepted(path, expected),
          `wrong bulk bytes for ${path}`,
        );
      }
    }
    const problem = this.plugin.rulesStore.state.error;
    check(problem === undefined, problem ?? '');
    check(
      this.plugin.rulesRuntime.status.report.issues.length === 0,
      'unexpected reconciliation issue',
    );
  }
}

async function scenarioSamples(
  work: NativeWorkload,
  s: Scenario,
  cancel: () => void,
): Promise<{ audit: Audit; samples: Sample[] }> {
  await work.setup(s);
  const audit = await auditWork(work.plugin.rulesRuntime, work.host.vault, async () => {
    await work.run(s);
  });
  await work.verify(s);
  checkAudit(s, audit, work.data);
  const samples: Sample[] = [];
  const observer = new NativeObservation();
  const profiler = new AbyssProfiler(performance, async (start, end) => {
    await frame();
    return observer.read(start, end);
  });
  for (let iteration = -1; iteration < repetitions; iteration++) {
    cancel();
    check(activeDocument.visibilityState === 'visible', 'host is no longer visible');
    await work.setup(s);
    const before = work.count();
    const stamps = await work.replayStamps(s);
    const modified: string[] = [];
    const changes = work.host.vault.on('modify', (file) => {
      modified.push(file.path);
    });
    observer.start();
    try {
      const sample = await profiler.measure(s, iteration, async () => {
        await work.run(s);
        const confirmed = work.count() - before;
        check(confirmed === expectedFixes(s), `${s} confirmed ${String(confirmed)}`);
        return { confirmed, roots: work.data.roots };
      });
      checkModifications(s, modified, work.data);
      sample.facts['markdownModifications'] = modified.length;
      if (iteration >= 0) samples.push(sample);
    } finally {
      observer.stop();
      work.host.vault.offref(changes);
    }
    await work.verify(s);
    check(
      stamps === (await work.replayStamps(s)),
      `${s} rewrote a converged note or Rules configuration`,
    );
  }
  return { samples, audit };
}

interface RulesPerformanceReport {
  repetitions: number;
  warmups: number;
  diagnosticIterations: number;
  roots: number;
  notes: number;
  viewport: number[];
  samples: Sample[];
  summary: ReturnType<typeof summarizeSamples>;
  audits: Partial<Record<Scenario, Audit>>;
}
function isolatedPlugin(app: App, scope: string): RulesPlugin {
  check(
    app.vault.getName() === 'dev-vault-tasks' && scope === '__abyss_rules_native_qa__/case',
    'unexpected transaction scope',
  );
  check(app.vault.getAbstractFileByPath(scope) === null, 'fixture scope already exists');
  const plugin = (app as RulesHost).plugins.plugins['abyss-tasks'];
  check(
    plugin?.rulesStore.state.ready === true &&
      plugin.rulesStore.state.rules.length === 0 &&
      plugin.rulesStore.state.groups.length === 0,
    'requires isolated empty Rules state',
  );
  return plugin;
}
async function checkBackground(app: App, work: NativeWorkload): Promise<void> {
  const { data } = work;
  for (const [path, expected] of Object.entries(data.files)) {
    if (path === data.target || data.bulkFiles.includes(path)) continue;
    check((await app.vault.read(work.file(path))) === expected, `background note changed: ${path}`);
  }
}
/** The tooling/rules controller owns the dev-vault snapshot, host identity, build and restoration. */
export async function runRulesPerformance(
  app: App,
  scope: string,
  cancel: () => void,
): Promise<RulesPerformanceReport> {
  const plugin = isolatedPlugin(app, scope);
  const data = buildWorkload(scope);
  const work = new NativeWorkload(app, plugin, data);
  const samples: Sample[] = [];
  const audits: Partial<Record<Scenario, Audit>> = {};
  await app.vault.createFolder(scope);
  try {
    for (const [path, text] of Object.entries(data.files)) {
      cancel();
      await app.vault.create(path, text);
    }
    await work.ready();
    for (const s of scenarios) {
      cancel();
      const result = await scenarioSamples(work, s, cancel);
      samples.push(...result.samples);
      audits[s] = result.audit;
      if (s === 'scoped-edit') {
        const r = work.rule(data.scoped.id);
        await plugin.rulesStore.removeRule(r.definition.id, r.revision);
        await work.idle();
      }
    }
    await checkBackground(app, work);
    return {
      repetitions,
      warmups: 1,
      diagnosticIterations: 1,
      roots: data.roots,
      notes: Object.keys(data.files).length,
      viewport: [window.innerWidth, window.innerHeight],
      samples,
      summary: summarizeSamples(samples),
      audits,
    };
  } finally {
    for (const r of plugin.rulesStore.state.rules) {
      if (r.definition.id === data.scoped.id || r.definition.id === data.bulk.id)
        await plugin.rulesStore.removeRule(r.definition.id, r.revision);
    }
    await work.idle();
    // The controller disables the plugin and removes its exclusive namespace during restoration.
  }
}
