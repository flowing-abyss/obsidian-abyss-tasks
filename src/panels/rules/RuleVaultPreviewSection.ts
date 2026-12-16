import { countWord, uiText } from '../../languages/messages';
import type {
  RuleRunIssue,
  RulesRuntime,
  RuleVaultPreview,
  RuleVaultTask,
} from '../../rules/RulesRuntime';
import type { RuleDefinition } from '../../rules/ruleSchema';

type Source = Pick<RulesRuntime, 'previewVault' | 'subscribeVault'>;
type OpenSource = (task: RuleVaultTask, signal: AbortSignal) => Promise<boolean>;
interface Navigation {
  open: OpenSource;
  signal: AbortSignal;
  refresh: () => void;
}

function evidence(
  host: HTMLElement,
  label: string,
  tasks: readonly RuleVaultTask[],
  navigation: Navigation,
): void {
  if (tasks.length === 0) return;
  host.createEl('h4', { text: label });
  let offset = 0;
  function more(): void {
    const page = tasks.slice(offset, offset + 40);
    for (const task of page) {
      const row = host.createDiv({ cls: 'abyss-statistics-evidence-row' });
      const button = row.createEl('button', {
        cls: 'abyss-statistics-evidence-action',
        text: task.title.length > 0 ? task.title : task.filePath,
        attr: { type: 'button' },
      });
      button.onclick = () => {
        const current = (): boolean => !navigation.signal.aborted && host.contains(row);
        if (!current()) return;
        const failed = (): void => {
          if (!current() || row.querySelector('[role="alert"]') !== null) return;
          const alert = row.createDiv({
            text: uiText('theTaskSSourceChangedOrIs'),
            attr: { role: 'alert' },
          });
          alert.createEl('button', {
            text: uiText('refreshDryRun'),
            attr: { type: 'button' },
          }).onclick = navigation.refresh;
        };
        void navigation
          .open(task, navigation.signal)
          .then((opened) => {
            if (!opened) failed();
          })
          .catch(failed);
      };
      row.createDiv({
        cls: 'abyss-statistics-context',
        text: `${task.filePath} · ${String(task.line + 1)}`,
      });
    }
    offset += page.length;
    if (offset >= tasks.length) return;
    const next = host.createEl('button', {
      cls: 'abyss-rule-add',
      text: uiText('loadMore'),
      attr: { type: 'button' },
    });
    next.onclick = () => {
      next.remove();
      more();
    };
  }
  more();
}

function showResults(
  host: HTMLElement,
  result: RuleVaultPreview,
  navigation: Navigation,
  hasEditorFeedback: boolean,
): void {
  const messages =
    hasEditorFeedback && result.diagnostics !== undefined
      ? result.diagnostics.filter((issue) => issue.ruleId === '').map((issue) => issue.message)
      : result.issues;
  for (const text of messages) host.createDiv({ text, cls: 'abyss-statistics-context' });
  const changed = new Set(result.changes.map((task) => task.id));
  evidence(host, uiText('wouldChange'), result.changes, navigation);
  evidence(
    host,
    changed.size === 0 ? uiText('matchingTasks') : uiText('otherMatchingTasks'),
    result.matches.filter((task) => !changed.has(task.id)),
    navigation,
  );
}

export class RuleVaultPreviewSection {
  private host: HTMLElement | undefined;
  private signature = '';
  private stop: (() => void) | undefined;

  constructor(
    private readonly source: Source,
    private readonly openSource: OpenSource,
    private readonly ruleIssues?: (issues: readonly RuleRunIssue[]) => void,
  ) {}

  render(host: HTMLElement, rule: RuleDefinition): void {
    const signature = JSON.stringify([rule.id, rule.when, rule.then]);
    if (this.host === host && this.signature === signature) return;
    const expanded = host === this.host && host.querySelector('details')?.open === true;
    this.clear();
    this.host = host;
    this.signature = signature;
    const details = host.createEl('details', { cls: 'abyss-rule-dry-run' });
    details.open = expanded;
    const summary = details.createEl('summary');
    summary.appendText(uiText('dryRun'));
    const status = summary.createSpan({
      cls: 'abyss-statistics-evidence-count',
      attr: { role: 'status' },
    });
    const rows = details.createDiv();
    const owner = host.ownerDocument.defaultView;
    if (owner === null) return;
    let active: AbortController | undefined;
    let timer: number | undefined;
    let result: RuleVaultPreview | undefined;
    let error = '';
    const discard = (): void => {
      if (result !== undefined) this.ruleIssues?.([]);
      result = undefined;
    };
    const display = (): void => {
      rows.empty();
      if (!details.open) return;
      if (error !== '') {
        const retry = rows.createEl('button', { text: uiText('retry'), attr: { type: 'button' } });
        retry.onclick = refresh;
      }
      if (result === undefined || active === undefined) return;
      const navigation = { open: this.openSource, signal: active.signal, refresh };
      showResults(rows, result, navigation, this.ruleIssues !== undefined);
    };
    details.ontoggle = display;
    const refresh = (): void => {
      active?.abort();
      owner.clearTimeout(timer);
      const controller = new AbortController();
      active = controller;
      discard();
      error = '';
      rows.empty();
      status.setText(uiText('checkingTasks'));
      timer = owner.setTimeout(() => {
        void this.source
          .previewVault(rule, controller.signal)
          .then((preview) => {
            if (controller.signal.aborted) return;
            result = preview;
            this.ruleIssues?.(
              preview.diagnostics?.filter((issue) => issue.ruleId === rule.id) ?? [],
            );
            const matches = preview.matches.length.toLocaleString('en');
            const changes = preview.changes.length.toLocaleString('en');
            const noun = countWord('match', preview.matches.length);
            status.setText(uiText('valueInitialValueValueWouldChange', { matches, noun, changes }));
            display();
          })
          .catch((cause: unknown) => {
            if (controller.signal.aborted) return;
            error = cause instanceof Error ? cause.message : uiText('vaultPreviewIsUnavailable');
            status.setText(error);
            display();
          });
      }, 150);
    };
    const unsubscribe = this.source.subscribeVault(refresh);
    this.stop = () => {
      unsubscribe();
      owner.clearTimeout(timer);
      active?.abort();
      discard();
    };
    refresh();
  }

  clear(): void {
    this.stop?.();
    this.stop = undefined;
    this.host?.empty();
    this.host = undefined;
  }
}
