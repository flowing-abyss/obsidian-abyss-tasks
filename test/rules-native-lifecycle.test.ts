import { afterEach, expect, it, vi } from 'vitest';
import { RulesStore } from '../src/rules/RuleStore';
import { createRuleTaskWriter } from '../src/rules/RuleTaskWriter';
import { RulesRuntime } from '../src/rules/RulesRuntime';
import { exampleRuleStatuses } from '../src/rules/ruleSchema';
import { validateRule } from '../src/rules/ruleValidation';
import { runRuleWork } from '../src/rules/ruleWork';
import { StatusCatalog } from '../src/tasks/domain/StatusCatalog';
import { bind } from '../tooling/rules/host.mts';
import { runNativeLifecycle } from '../tooling/rules/lifecycle.mts';
import { metadataChangedEmitter } from './helpers';
import { publicApiHarness } from './support/publicApiHarness';

afterEach(() => {
  vi.restoreAllMocks();
});
it('exercises the native lifecycle protocol against checked Markdown commands and durable counters', async () => {
  const statusCatalog = new StatusCatalog(
    exampleRuleStatuses.map((status) => ({
      ...status,
      id: status.name,
      defaultForType: status.defaultForType === true,
    })),
  );
  const h = await publicApiHarness({}, { index: { statusCatalog } });
  let bytes = '';
  const store = new RulesStore(
    {
      read: async () => null,
      write: async (_, content) => {
        bytes = content;
      },
    },
    validateRule,
  );
  const runtime = new RulesRuntime({
    ...h.index.ruleSources(),
    store,
    ready: () => true,
    complete: () => h.reads.coverage().type === 'ok',
    settled: (p) => h.reads.coverage({ path: p }).type === 'ok',
    today: () => '2026-12-10',
    statuses: () => exampleRuleStatuses,
    resolve: () => undefined,
    yield: async () => {},
    compute: async (mode, input) => runRuleWork(mode, input),
    write: createRuleTaskWriter(h.service),
    id: () => crypto.randomUUID(),
    report: () => {},
  });
  const visibility = () => {
    runtime.dayChanged();
  };
  document.addEventListener('visibilitychange', visibility);
  h.reads.activateOccurrences();
  const subscription = h.reads.subscribe((e) => {
    if (e.type === 'accepted') runtime.accepted(e.change);
    if (e.type === 'health') runtime.sourceHealth(e.change.filePath, e.change.phase);
  });
  const app = h.app;
  const fire = metadataChangedEmitter(app);
  const create = app.vault.create.bind(app.vault),
    modify = app.vault.modify.bind(app.vault);
  vi.spyOn(app.vault, 'create').mockImplementation(async (path, data, options) => {
    const file = await create(path, data, options);
    fire(file, data, {});
    return file;
  });
  vi.spyOn(app.vault, 'modify').mockImplementation(async (file, data, options) => {
    await modify(file, data, options);
    fire(file, data, {});
  });
  const read = app.vault.adapter.read.bind(app.vault.adapter);
  vi.spyOn(app.vault.adapter, 'read').mockImplementation(async (p) =>
    p.endsWith('/automation.json') ? bytes : await read(p),
  );
  vi.spyOn(app.vault, 'getName').mockReturnValue('dev-vault-tasks');
  bind({
    application: Object.assign(app, {
      plugins: {
        plugins: {
          'abyss-tasks': { rulesStore: store, rulesRuntime: runtime, taskIndex: h.index },
        },
      },
    }),
    window,
    document,
  } as unknown as Parameters<typeof bind>[0]);
  try {
    await store.load();
    const namespace = '__abyss_rules_native_qa__';
    await app.vault.createFolder(namespace);
    const report = await runNativeLifecycle({
      scope: `${namespace}/case`,
      namespace,
      vault: '',
      profile: '',
      temp: '',
      out: '',
      bundle: '',
      protocol: '',
    });
    expect(report.cascade.counts).toEqual([1, 1]);
    expect(report.statusStages).toMatchObject({ counts: [1, 0], replay: 0 });
    expect(report.linkedDates.counts).toEqual([1, 2]);
    expect(report.stale.outcome).toBe('stale');
    expect(report.rollover.counts).toEqual([0, 1]);
    expect(report.timer.counts).toEqual([1]);
    expect(report.replay.changed).toBe(0);
    expect(store.state.rules).toHaveLength(0);
  } finally {
    document.removeEventListener('visibilitychange', visibility);
    subscription.unsubscribe();
    runtime.dispose();
    store.dispose();
    h.dispose();
  }
});
