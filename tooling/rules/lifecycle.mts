import type { RuleTaskWriter, RuleWriteOutcome } from '../../src/rules/RuleTaskWriter';
import { readRuleFile } from '../../src/rules/ruleFile';
import type { RuleCondition, RuleDefinition } from '../../src/rules/ruleSchema';
import {
  application,
  ownerDocument,
  ownerWindow,
  requireValue,
  type Config,
  type NativePlugin,
} from './host.mts';

const fixture = {
  'cascade.md': '- [ ] Prepare launch\n',
  'grant.md': '- [x] Clearance 🆔 qa7pmt\n',
  'target.md': '- [ ] Launch ⛔ qa7pmt\n',
  'day.md': '- [ ] Review 📅 2030-12-31\n',
  'timer.md': '- [x] Finished #work\n- [ ] Available #work\n',
  'sentinel.md': '- [ ] Prepare launch 📅 2030-12-31\n',
};
type Note = keyof typeof fixture;
const noteNames = Object.keys(fixture) as Note[];
const revised = '- [ ] Clearance withdrawn by author 🆔 qa7pmt\n';
function ensure(condition: boolean, message: string): asserts condition {
  if (!condition) throw Error('Rules lifecycle: ' + message);
}
function scopedRule(
  id: string,
  path: string,
  condition: RuleCondition,
  action: RuleDefinition['then'][number],
): RuleDefinition {
  return {
    id,
    name: id,
    when: {
      id: 'all',
      kind: 'group',
      match: 'all',
      children: [
        { id: 'source', kind: 'predicate', field: 'filePath', op: 'equals', value: path },
        condition,
      ],
    },
    then: [action],
  };
}

/** A trusted native test owns these two existing injected ports only for the duration of a case. */
interface TestPorts {
  today: () => string;
  write: RuleTaskWriter;
}

class NativeCases {
  readonly at: TestPorts;
  readonly added = new Set<string>();
  constructor(
    readonly scope: string,
    readonly plugin: NativePlugin,
  ) {
    this.at = (plugin.rulesRuntime as unknown as { ports: TestPorts }).ports;
  }
  path(note: Note): string {
    return this.scope + '/' + note;
  }
  async ready(note: Note, expected: string): Promise<void> {
    const path = this.path(note),
      end = Date.now() + 12000;
    for (;;) {
      const current = this.plugin.taskIndex.projectSources().get(path);
      if (current.type === 'ok' && current.value?.content === expected) return;
      ensure(Date.now() < end, 'awaiting accepted bytes in ' + path);
      await new Promise<void>((r) => ownerWindow.setTimeout(r, 15));
    }
  }
  async idle(): Promise<void> {
    while (this.plugin.rulesRuntime.status.running) await this.plugin.rulesRuntime.idle();
  }
  async enable(rule: RuleDefinition): Promise<void> {
    const row = await this.plugin.rulesStore.addRule(rule);
    this.added.add(rule.id);
    await this.plugin.rulesStore.setEnabled(rule.id, row.revision, true);
    await this.idle();
  }
  async counts(...ids: string[]): Promise<number[]> {
    const file = readRuleFile(await this.automation());
    return ids.map(
      (id) =>
        requireValue(
          file.rules.find((r) => r.definition.id === id),
          id,
        ).runCount,
    );
  }
  automation(): Promise<string> {
    return application.vault.adapter.read(
      application.vault.configDir + '/plugins/abyss-tasks/automation.json',
    );
  }
  async state(note: Note) {
    const f = requireValue(application.vault.getFileByPath(this.path(note)), note);
    return { text: await application.vault.read(f), mtime: f.stat.mtime };
  }
  async cascade() {
    const path = this.path('cascade.md');
    const first = scopedRule(
      'qa-cascade-first',
      path,
      { id: 'name', kind: 'predicate', field: 'title', op: 'equals', value: 'Prepare launch' },
      { id: 'then', kind: 'addTag', value: '#stage' },
    );
    const second = scopedRule(
      'qa-cascade-second',
      path,
      { id: 'stage', kind: 'predicate', field: 'tags', op: 'has', value: '#stage' },
      { id: 'then', kind: 'addTag', value: '#ready' },
    );
    await this.enable(second);
    const before = await this.state('cascade.md');
    ensure(before.text === fixture['cascade.md'], 'downstream rule ran early');
    await this.enable(first);
    const counts = await this.counts(first.id, second.id),
      after = await this.state('cascade.md');
    ensure(
      after.text === '- [ ] Prepare launch #stage #ready\n' && counts[0] === 1 && counts[1] === 1,
      'cascade diverged: ' + JSON.stringify({ after, counts }),
    );
    return { before, after, counts };
  }
  async stale() {
    const rule = scopedRule(
      'qa-guarded',
      this.path('target.md'),
      {
        id: 'dependencies',
        kind: 'related',
        relation: 'blockers',
        quantifier: 'all',
        where: { id: 'done', kind: 'predicate', field: 'category', op: 'equals', value: 'done' },
      },
      { id: 'then', kind: 'addTag', value: '#allowed' },
    );
    const write = this.at.write;
    let outcome: RuleWriteOutcome | undefined,
      rejected = false;
    const before = await this.state('target.md');
    this.at.write = async (...args) => {
      if (args[0].ruleId !== rule.id || outcome !== undefined || !args[3]())
        return await write(...args);
      const blocker = requireValue(
        application.vault.getFileByPath(this.path('grant.md')),
        'missing blocker',
      );
      await application.vault.modify(blocker, revised);
      await this.ready('grant.md', revised);
      rejected = !args[3]();
      outcome = await write(...args);
      return outcome;
    };
    try {
      await this.enable(rule);
    } finally {
      this.at.write = write;
    }
    const after = await this.state('target.md'),
      userEdit = await this.state('grant.md'),
      counts = await this.counts(rule.id);
    const state = outcome?.state;
    ensure(rejected && state === 'stale' && counts[0] === 0, 'stale plan was accepted');
    ensure(
      userEdit.text === revised &&
        before.text === fixture['target.md'] &&
        JSON.stringify(before) === JSON.stringify(after),
      'stale plan changed Markdown',
    );
    return { before, after, userEdit, outcome: state, guardRejectedAfterEdit: rejected, counts };
  }
  async rollover() {
    const today = this.at.today;
    let day = '2030-12-31';
    this.at.today = () => day;
    try {
      const rule = scopedRule(
        'qa-midnight',
        this.path('day.md'),
        {
          id: 'overdue',
          kind: 'predicate',
          field: 'due',
          op: 'before',
          value: { source: 'today' },
        },
        { id: 'then', kind: 'addTag', value: '#late' },
      );
      const before = await this.state('day.md');
      await this.enable(rule);
      const [first] = await this.counts(rule.id);
      ensure(
        first === 0 && JSON.stringify(before) === JSON.stringify(await this.state('day.md')),
        'due today was treated as overdue',
      );
      day = '2031-01-01';
      ownerDocument.dispatchEvent(new Event('visibilitychange'));
      await this.idle();
      const [next] = await this.counts(rule.id),
        after = await this.state('day.md');
      ensure(
        next === 1 && after.text === '- [ ] Review #late 📅 2030-12-31\n',
        'rollover diverged: ' + JSON.stringify({ after, next }),
      );
      return { days: ['2030-12-31', day], before, after, counts: [first, next] };
    } finally {
      this.at.today = today;
    }
  }
  async timer() {
    const rule = scopedRule(
      'qa-timer',
      this.path('timer.md'),
      { id: 'work', kind: 'predicate', field: 'tags', op: 'has', value: '#work' },
      { id: 'start', kind: 'startTimer' },
    );
    await this.enable(rule);
    const after = await this.state('timer.md'),
      counts = await this.counts(rule.id);
    const remaining = after.text.slice(fixture['timer.md'].length);
    ensure(
      after.text.startsWith(fixture['timer.md']) &&
        /^[ \t]+- \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2}) →\n$/u.test(remaining) &&
        counts[0] === 1,
      'timer was not started exactly once under the eligible task: ' +
        JSON.stringify({ after, counts }),
    );
    return { after, counts };
  }
  async replay() {
    const snapshot = async () =>
      JSON.stringify([
        await this.automation(),
        ...(await Promise.all(noteNames.map((n) => this.state(n)))),
      ]);
    const before = await snapshot(),
      writes: string[] = [];
    const watch = application.vault.on('modify', (f) => {
      writes.push(f.path);
    });
    try {
      const report = await this.plugin.rulesRuntime.runAll();
      await this.idle();
      ensure(
        report.changed === 0 &&
          report.issues.length === 0 &&
          writes.length === 0 &&
          (await snapshot()) === before,
        'replay changed persistent state: ' + JSON.stringify({ report, writes }),
      );
      return { ...report, writes };
    } finally {
      application.vault.offref(watch);
    }
  }
}
export async function runNativeLifecycle(cfg: Config) {
  const plugin = application.plugins.plugins['abyss-tasks'];
  ensure(
    application.vault.getName() === 'dev-vault-tasks' &&
      cfg.scope === '__abyss_rules_native_qa__/case',
    'incorrect isolated scope',
  );
  ensure(
    plugin.rulesStore.state.rules.length === 0 &&
      application.vault.getAbstractFileByPath(cfg.scope) === null,
    'occupied lifecycle fixture',
  );
  const h = new NativeCases(cfg.scope, plugin);
  const folder = await application.vault.createFolder(cfg.scope);
  try {
    for (const n of noteNames) await application.vault.create(h.path(n), fixture[n]);
    await Promise.all(noteNames.map((n) => h.ready(n, fixture[n])));
    const sentinel = await h.state('sentinel.md');
    const cascade = await h.cascade(),
      stale = await h.stale(),
      rollover = await h.rollover(),
      timer = await h.timer(),
      replay = await h.replay();
    ensure(
      JSON.stringify(sentinel) === JSON.stringify(await h.state('sentinel.md')),
      'sentinel changed',
    );
    return { cascade, stale, rollover, timer, replay, sentinel };
  } finally {
    for (const row of plugin.rulesStore.state.rules)
      if (h.added.has(row.definition.id))
        await plugin.rulesStore.removeRule(row.definition.id, row.revision);
    await h.idle();
    ensure(
      application.vault.getAbstractFileByPath(cfg.scope) === folder &&
        folder.children.every((f) => noteNames.some((n) => f.path === h.path(n))),
      'unowned lifecycle fixture contents',
    );
    await application.vault.delete(folder, true);
  }
}
