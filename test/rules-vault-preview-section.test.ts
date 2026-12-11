import { afterEach, expect, it, vi } from 'vitest';
import { RuleVaultPreviewSection } from '../src/panels/rules/RuleVaultPreviewSection';
import { emptyRule } from '../src/rules/ruleDraft';
import type { RuleDefinition } from '../src/rules/ruleSchema';
import type { RuleRunIssue, RuleVaultPreview } from '../src/rules/RulesRuntime';

const draft = emptyRule('draft');
function result(total: number): RuleVaultPreview {
  const matches = Array.from({ length: total }, (_, line) => ({
    id: String(line),
    title: `Source ${line}`,
    filePath: 'Notes.md',
    line,
    rootLine: line,
    rootRevision: `notes-${String(line)}`,
    nodeOffset: 0,
  }));
  return {
    matches,
    changes: [
      {
        id: 'child',
        title: 'A descendant',
        filePath: 'Child.md',
        line: 5,
        rootRevision: 'family',
        rootLine: 3,
        nodeOffset: 2,
      },
    ],
    issues: [],
  };
}
function harness(evaluate: (r: RuleDefinition, signal: AbortSignal) => Promise<RuleVaultPreview>) {
  vi.useFakeTimers();
  const host = document.createElement('div'),
    openSource = vi.fn(async () => true);
  let changed = () => {};
  const unsubscribe = vi.fn();
  const runtime = {
    previewVault: vi.fn(evaluate),
    subscribeVault: (listener: () => void) => {
      changed = listener;
      return unsubscribe;
    },
  };
  const ruleIssues = vi.fn<(issues: readonly RuleRunIssue[]) => void>();
  const view = new RuleVaultPreviewSection(runtime, openSource, ruleIssues);
  const expanded = (open: boolean) => {
    const details = host.querySelector('details');
    if (details === null) throw Error('Missing dry run');
    details.open = open;
    details.dispatchEvent(new Event('toggle'));
  };
  return {
    host,
    view,
    ruleIssues,
    openSource,
    runtime,
    changed: () => {
      changed();
    },
    unsubscribe,
    expanded,
  };
}

afterEach(() => vi.useRealTimers());

it('publishes the draft’s clause warning while collapsed and clears it when evidence changes', async () => {
  const issue = { ruleId: draft.id, nodeId: 'assign', message: 'Add a due date to the task.' };
  const global = { ruleId: '', message: 'Could not evaluate every task.' };
  const preview = {
    ...result(0),
    issues: [issue.message, global.message],
    diagnostics: [issue, global],
  };
  const h = harness(async () => preview);
  h.view.render(h.host, draft);
  await vi.runAllTimersAsync();
  expect(h.host.querySelector('details')?.open).toBe(false);
  expect(h.ruleIssues).toHaveBeenLastCalledWith([issue]);
  h.expanded(true);
  expect(h.host.textContent).toContain(global.message);
  expect(h.host.textContent).not.toContain(issue.message);
  h.changed();
  expect(h.ruleIssues).toHaveBeenLastCalledWith([]);
  await vi.runAllTimersAsync();
  expect(h.ruleIssues).toHaveBeenLastCalledWith([issue]);
  h.view.clear();
  expect(h.ruleIssues).toHaveBeenLastCalledWith([]);
});

it('shows actual match and change counts before mounting evidence, then pages and opens the source', async () => {
  const h = harness(async () => result(2000));
  h.view.render(h.host, draft);
  await vi.runAllTimersAsync();
  expect(h.host.querySelector('summary')?.textContent).toContain('2,000');
  expect(h.host.querySelector('summary')?.textContent).toContain('1 would change');
  expect(h.host.querySelectorAll('.abyss-statistics-evidence-row')).toHaveLength(0);
  h.expanded(true);
  expect(h.host.querySelectorAll('.abyss-statistics-evidence-row').length).toBeLessThan(60);
  const button = (label: string) =>
    Array.from(h.host.querySelectorAll('button')).find((b) => b.textContent === label);
  button('A descendant')?.click();
  expect(h.openSource).toHaveBeenCalledWith(result(0).changes[0], expect.any(AbortSignal));
  button('Load more')?.click();
  expect(h.host.querySelectorAll('.abyss-statistics-evidence-row').length).toBeGreaterThan(60);
  h.expanded(false);
  expect(h.host.querySelectorAll('.abyss-statistics-evidence-row')).toHaveLength(0);
  h.view.render(h.host, { ...draft, name: 'Another name' });
  await vi.runAllTimersAsync();
  expect(h.runtime.previewVault).toHaveBeenCalledTimes(1);
  h.view.clear();
  expect(h.unsubscribe).toHaveBeenCalledOnce();
});

it('gives local feedback when a source changed and retires buttons from older results', async () => {
  const h = harness(async () => result(1));
  h.view.render(h.host, draft);
  await vi.runAllTimersAsync();
  h.expanded(true);
  await vi.runAllTimersAsync();
  const old = h.host.querySelector<HTMLButtonElement>('.abyss-statistics-evidence-action');
  h.openSource.mockResolvedValue(false);
  old?.click();
  await vi.runAllTimersAsync();
  expect(h.host.querySelector('[role="alert"]')?.textContent).toMatch(/changed|unavailable/iu);
  h.changed();
  old?.click();
  expect(h.openSource).toHaveBeenCalledOnce();
  h.view.clear();
});

it('cancels stale work on vault edits and disposal, and shows unavailable coverage as a diagnostic', async () => {
  const finish: Array<(r: RuleVaultPreview) => void> = [];
  const h = harness(() => new Promise((resolve) => finish.push(resolve)));
  h.view.render(h.host, draft);
  await vi.runAllTimersAsync();
  h.changed();
  expect(h.runtime.previewVault.mock.calls[0]?.[1].aborted).toBe(true);
  await vi.runAllTimersAsync();
  finish[1]?.(result(2));
  await vi.runAllTimersAsync();
  finish[0]?.(result(99));
  await vi.runAllTimersAsync();
  expect(h.host.querySelector('summary')?.textContent).toContain('2 initial matches');
  expect(h.host.textContent).not.toContain('99');
  h.runtime.previewVault.mockRejectedValueOnce(Error('Index is still loading.'));
  h.changed();
  await vi.runAllTimersAsync();
  expect(h.host.textContent).toContain('Index is still loading.');
  expect(h.host.textContent).not.toContain('0 initial matches');
  h.changed();
  await vi.runAllTimersAsync();
  h.view.clear();
  expect(h.runtime.previewVault.mock.calls.slice(-1)[0]?.[1].aborted).toBe(true);
  expect(h.host.childElementCount).toBe(0);
});
