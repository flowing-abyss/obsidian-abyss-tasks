import type { RuleDefinition } from '../../src/rules/ruleSchema';
import type { RuleWorkMessage, RuleWorkResult } from '../../src/rules/ruleWork';
import { application, fs, ownerWindow, path, remote, requireValue, type Config } from './host.mts';
import { guard, json } from './matrix.mts';
import { atViewport, plugin } from './ui/evidence.mts';
import { click, ensure, named, panel, pause, press, shown, waitFor } from './ui/form.mts';

const alpha = 'QA tracked alpha';
const bravo = 'QA tracked bravo';
const ruleId = 'qa-track-in-progress';
const stopRuleId = 'qa-pause-completed';
const minute = 60_000;

function stamp(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19) + '+00:00';
}

/** Observe real plan replies before the runtime consumes them. Forward every native message unchanged. */
function observeWorkers() {
  const realm = ownerWindow as Window & typeof globalThis;
  const NativeWorker = realm.Worker;
  const plans: number[] = [];
  class ObservedWorker extends NativeWorker {
    override postMessage(
      message: RuleWorkMessage,
      transfer?: Transferable[] | StructuredSerializeOptions,
    ): void {
      if (
        message?.type === 'begin' &&
        message.mode === 'plan' &&
        message.rules.some((rule) => rule.id === ruleId)
      ) {
        this.addEventListener(
          'message',
          (event: MessageEvent<RuleWorkResult>) => {
            if (event.data.mode === 'plan')
              plans.push(
                event.data.plan.intents.filter(
                  (intent) =>
                    intent.ruleId === ruleId && intent.field === 'running' && intent.after,
                ).length,
              );
          },
          { once: true },
        );
      }
      super.postMessage(message, Array.isArray(transfer) ? { transfer } : transfer);
    }
  }
  realm.Worker = ObservedWorker;
  return {
    plans,
    restore: () => {
      realm.Worker = NativeWorker;
    },
  };
}

function activeLabels() {
  return plugin()
    .tasks.queries.activeEntries()
    .map((entry) => entry.title)
    .sort((left, right) => left.localeCompare(right));
}
function rows() {
  const group = panel().querySelector('[role="group"][aria-label="Running now"]');
  return (
    group &&
    [...group.querySelectorAll<HTMLElement>('.abyss-tracked-row-title')]
      .map((row) => row.innerText)
      .sort((left, right) => left.localeCompare(right))
  );
}
function dialog() {
  return panel().querySelector<HTMLElement>('[role="dialog"][aria-label="Tracked tasks"]');
}
async function toggleList(): Promise<void> {
  click(
    await waitFor(() => {
      const button = panel().querySelector('.abyss-rail-tracking-task');
      return shown(button) && button;
    }, 'visible rail tracking control'),
  );
}
async function constrainedPanel(cfg: Config, action: () => Promise<void>) {
  const { leftSplit, rightSplit } = application.workspace;
  const open = [leftSplit, rightSplit].filter((split) => !split.collapsed);
  for (const split of open) split.collapse();
  try {
    await atViewport(cfg, 390, action);
  } finally {
    for (const split of open) split.expand();
  }
}
async function showBoth(): Promise<HTMLElement> {
  if (!shown(dialog())) await toggleList();
  await waitFor(
    () => JSON.stringify(rows()) === JSON.stringify([alpha, bravo]),
    'two individually owned running rows',
  );
  const element = requireValue(dialog(), 'Tracked tasks list');
  for (const title of [alpha, bravo]) {
    const button = named(element, 'Pause ' + title);
    ensure(button, 'Missing individual Pause control for ' + title);
    const rect = button.getBoundingClientRect();
    ensure(
      rect.left >= 0 && rect.right <= ownerWindow.innerWidth,
      `Pause control outside viewport at ${rect.left}…${rect.right} of ${ownerWindow.innerWidth}. Panel ${JSON.stringify(panel().getBoundingClientRect())}, dialog ${JSON.stringify(element.getBoundingClientRect())}.`,
    );
  }
  return element;
}
/** Capture only the fixture's popover or metric cells. Other panes of the Obsidian window never enter the evidence. */
async function capture(cfg: Config, name: string, element: HTMLElement) {
  guard(cfg);
  element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  await pause(80);
  const box = element.getBoundingClientRect();
  const x = Math.max(0, box.left),
    y = Math.max(0, box.top);
  const width = Math.min(ownerWindow.innerWidth, box.right) - x,
    height = Math.min(ownerWindow.innerHeight, box.bottom) - y;
  ensure(width > 0 && height > 0, 'Empty evidence rectangle for ' + name);
  const result = await remote
    .getCurrentWebContents()
    .debugger.sendCommand('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      clip: { x, y, width, height, scale: 1 },
    });
  fs.writeFileSync(path.join(cfg.out, name + '.png'), result.data, 'base64');
  json(path.join(cfg.out, name + '.json'), {
    viewport: [ownerWindow.innerWidth, ownerWindow.innerHeight],
    text: element.innerText,
    html: element.outerHTML,
  });
}

function openEntries(markdown: string): string[] {
  return markdown.split('\n').filter((line) => line.endsWith(' →'));
}

function rule(filePath: string, action: 'startTimer' | 'stopTimer'): RuleDefinition {
  const start = action === 'startTimer';
  return {
    id: start ? ruleId : stopRuleId,
    name: start ? 'QA track work in progress' : 'QA pause completed tasks',
    when: {
      id: 'when',
      kind: 'group',
      match: 'all',
      children: [
        { id: 'file', kind: 'predicate', field: 'filePath', op: 'equals', value: filePath },
        {
          id: 'status',
          kind: 'predicate',
          field: 'category',
          op: 'equals',
          value: start ? 'in-progress' : 'done',
        },
      ],
    },
    then: [{ id: 'timer', kind: action }],
  };
}
async function rulesAndRail(cfg: Config, filePath: string) {
  const p = plugin(),
    store = p.rulesStore,
    runtime = p.rulesRuntime;
  const statuses = p.ruleStatuses();
  const progress = requireValue(
    statuses.find((s) => s.type === 'in-progress'),
    'In-progress status',
  ).symbol;
  const note = await application.vault.create(
    filePath,
    `- [${progress}] ${alpha}\n- [${progress}] ${bravo}\n`,
  );
  await waitFor(
    () => p.tasks.queries.list({ filePath }).length === 2,
    'both fixture tasks indexed',
  );
  const entry = await store.addRule(rule(filePath, 'startTimer'));
  const observer = observeWorkers();
  try {
    await store.setEnabled(ruleId, entry.revision, true);
    await runtime.idle();
    const current = () =>
      requireValue(
        store.state.rules.find((r) => r.definition.id === ruleId),
        'Stored start rule',
      );
    await waitFor(
      () => current().runCount === 2 && activeLabels().join() === [alpha, bravo].join(),
      'two confirmed timer starts',
    );
    ensure(observer.plans.includes(2), 'No native worker returned two timer starts');
    const before = await application.vault.read(note);
    const started = openEntries(before);
    ensure(started.length === 2, 'Expected exactly two open Markdown entries');
    ensure(application.commands.executeCommandById('abyss-tasks:open-panel'), 'Open panel command');
    await press('Rules');
    const counter = () => panel().querySelector('[data-rule-count="' + ruleId + '"]')?.textContent;
    await waitFor(() => counter() === '2 runs', 'Rules list shows both confirmed runs');
    const previousWorkerResults = observer.plans.length;
    await press('Run all rules');
    await waitFor(
      () => observer.plans.length > previousWorkerResults,
      'explicit Run all completed its worker scan',
    );
    await runtime.idle();
    ensure(
      runtime.status.report.changed === 0 &&
        !runtime.status.report.issues.length &&
        counter() === '2 runs' &&
        current().runCount === 2 &&
        (await application.vault.read(note)) === before,
      'Idempotent Run all changed Markdown or the rule counter',
    );
    await capture(cfg, 'running-desktop', await showBoth());
    await toggleList();
    await constrainedPanel(cfg, async () => {
      await capture(cfg, 'running-constrained', await showBoth());
      await toggleList();
    });

    const first = requireValue(
      p.tasks.queries.list({ filePath }).find((task) => task.title === alpha),
      'Alpha task',
    );
    await p.tasks.execute({
      type: 'toggle-completion',
      target: { type: 'task', ref: first.ref },
    });
    await waitFor(
      () =>
        p.tasks.queries
          .list({ filePath })
          .some((task) => task.title === alpha && task.status === 'done') &&
        activeLabels().join() === [alpha, bravo].join(),
      'both timers still running after completing Alpha',
    );
    await runtime.idle();
    const remainingAfterCompletion = activeLabels();
    const afterCompletion = await application.vault.read(note);
    ensure(
      JSON.stringify(openEntries(afterCompletion)) === JSON.stringify(started),
      'Completing Alpha changed its running time entries',
    );
    await capture(cfg, 'running-after-completion', await showBoth());
    await toggleList();
    const stop = await store.addRule(rule(filePath, 'stopTimer'));
    await store.setEnabled(stopRuleId, stop.revision, true);
    await runtime.idle();
    await waitFor(
      () =>
        activeLabels().join() === bravo &&
        store.state.rules.find((r) => r.definition.id === stopRuleId)?.runCount === 1,
      'the stop rule pauses only the completed task',
    );
    const remainingAfterRuleStop = activeLabels();
    const afterRuleStop = await application.vault.read(note);
    ensure(
      JSON.stringify(openEntries(afterRuleStop)) === JSON.stringify(started.slice(1)),
      'Expected one open Markdown entry after the stop rule',
    );
    await store.setEnabled(ruleId, current().revision, false);
    await runtime.idle();
    await toggleList();
    const stillRunning = await waitFor(() => {
      const currentDialog = dialog();
      return currentDialog && named(currentDialog, 'Pause ' + bravo);
    }, 'Bravo still independently actionable');
    click(stillRunning);
    await waitFor(() => activeLabels().length === 0, 'targeted rail pause');
    if (shown(dialog())) await toggleList();
    ensure(!/ →$/mu.test(await application.vault.read(note)), 'Markdown retains a stopped timer');
    return {
      workerPlannedStarts: observer.plans,
      counterAfterEnabling: 2,
      counterAfterRunAll: current().runCount,
      remainingAfterCompletion,
      remainingAfterRuleStop,
      afterCompletion,
      afterRuleStop,
      remainingAfterRailPause: activeLabels(),
    };
  } finally {
    observer.restore();
    for (const id of [ruleId, stopRuleId]) {
      const remaining = store.state.rules.find((r) => r.definition.id === id);
      if (remaining) await store.removeRule(id, remaining.revision);
    }
    await runtime.idle();
    await application.vault.delete(note);
    await waitFor(
      () => p.tasks.queries.list({ filePath }).length === 0,
      'timer fixture removed from index',
    );
  }
}

function timeCells(): { host: HTMLElement; task: string; elapsed: string } | undefined {
  for (const host of panel().querySelectorAll<HTMLElement>('.abyss-statistics-metrics')) {
    if (!shown(host)) continue;
    const values = new Map(
      [...host.querySelectorAll('.abyss-statistics-metric')].map((element) => [
        element.querySelector('.abyss-statistics-metric-label')?.textContent,
        element.querySelector('.abyss-statistics-metric-value')?.textContent,
      ]),
    );
    const task = values.get('Task time in period'),
      elapsed = values.get('Elapsed tracked time');
    if (task && elapsed) return { host, task, elapsed };
  }
  return undefined;
}
async function selectPeriod(period: 'all' | 'today', task: number, elapsed: number) {
  const picker = await waitFor(
    () => panel().querySelector<HTMLSelectElement>('select[aria-label="Period"]'),
    'Analysis period control',
  );
  picker.value = period;
  picker.dispatchEvent(new Event('change', { bubbles: true }));
  return await waitFor(() => {
    const values = timeCells();
    return (
      values &&
      values.task === task.toLocaleString('en-US') + ' min' &&
      values.elapsed === elapsed.toLocaleString('en-US') + ' min' &&
      values
    );
  }, `Analysis ${period} displays ${task} task minutes and ${elapsed} elapsed tracked minutes`);
}
async function statistics(cfg: Config, filePath: string) {
  const now = Date.now(),
    midnight = new Date(now).setHours(0, 0, 0, 0);
  const m = Math.min(60, Math.floor((now - midnight) / (minute * 2)));
  const note = await application.vault.create(
    filePath,
    [
      '- [ ] QA long session',
      `\t- ${stamp(midnight - 2880 * minute)} → ${stamp(midnight + m * minute)}`,
      '- [ ] QA overlapping session',
      `\t- ${stamp(midnight - 60 * minute)} → ${stamp(midnight + 2 * m * minute)}`,
      '',
    ].join('\n'),
  );
  try {
    await press('Analysis');
    await waitFor(
      () =>
        plugin()
          .taskIndex.readStatistics()
          .files.some(
            (f) =>
              f.path === filePath &&
              f.roots.length === 2 &&
              f.roots.every((root) => root.timeEntries.length === 1),
          ),
      'both long sessions in the native statistics projection',
    );
    const choice = () => panel().querySelector('[data-statistics-view="allocation"]');
    if (!shown(choice())) {
      const compact = await waitFor(
        () =>
          panel().querySelector<HTMLButtonElement>('button[aria-controls^="abyss-task-lists-"]'),
        'open Analysis navigation',
      );
      click(compact);
    }
    const allocation = await waitFor(() => {
      const el = choice();
      return shown(el) && el;
    }, 'Allocation navigation choice');
    click(allocation);
    const all = await selectPeriod('all', 2940 + 3 * m, 2880 + 2 * m);
    await capture(cfg, 'allocation-all-desktop', all.host);
    const today = await selectPeriod('today', 3 * m, 2 * m);
    await capture(cfg, 'allocation-today-desktop', today.host);
    await constrainedPanel(cfg, async () => {
      const current = await waitFor(timeCells, 'time totals at constrained width');
      await capture(cfg, 'allocation-today-constrained', current.host);
      ensure(
        current.task === today.task && current.elapsed === today.elapsed,
        'Constrained width changed period totals',
      );
    });
    return {
      all: { task: all.task, elapsed: all.elapsed },
      today: { task: today.task, elapsed: today.elapsed },
      localDayStartMs: midnight,
      minutesAfterMidnight: m,
    };
  } finally {
    await application.vault.delete(note);
  }
}
export async function runTrackingOverlap(cfg: Config) {
  guard(cfg);
  ensure(
    cfg.scope === '__abyss_rules_native_qa__/case' &&
      cfg.css &&
      !application.vault.getAbstractFileByPath(cfg.scope),
    'Expected a fresh isolated fixture and candidate CSS',
  );
  ensure(
    plugin().tasks.queries.list().length === 0 && !plugin().rulesStore.state.rules.length,
    'Expected an empty synthetic task and rule scope',
  );
  await application.vault.createFolder(cfg.scope);
  const folder = requireValue(
    application.vault.getFolderByPath(cfg.scope),
    'Synthetic case folder',
  );
  try {
    const timers = await rulesAndRail(cfg, cfg.scope + '/timers.md');
    json(path.join(cfg.out, 'tracking-actions.json'), timers);
    return { timers, statistics: await statistics(cfg, cfg.scope + '/history.md') };
  } finally {
    ensure(folder.children.length === 0, 'Unexpected file in tracking fixture directory');
    await application.vault.delete(folder, true);
  }
}
