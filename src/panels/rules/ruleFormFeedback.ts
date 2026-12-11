import type { RuleRunIssue } from '../../rules/RulesRuntime';
import type { RuleIssue } from '../../rules/ruleSchema';
import type { InteractionOwnershipPort } from '../../ui/interactionOwnership';
import { RuleIssueButton } from './RuleIssueButton';

interface Row {
  host: HTMLElement;
  label: string;
  controls: readonly HTMLElement[];
  issue?: RuleIssueButton;
}

export class RuleFormFeedback {
  private readonly rows = new Map<string, Row>();
  private readonly paths = new Map<string, string>();
  constructor(private readonly ownership?: InteractionOwnershipPort) {}
  register(path: string, host: HTMLElement, label: string, controls: readonly HTMLElement[]): void {
    this.rows.set(path, { host, label, controls });
    const nodeId = host.closest<HTMLElement>('[data-rule-node]')?.dataset['ruleNode'];
    if (nodeId !== undefined) this.paths.set(nodeId, path);
  }

  update(issues: readonly RuleIssue[], notices: readonly RuleRunIssue[]): void {
    const messages = new Map<string, string[]>();
    function add(path: string, message: string): void {
      const row = messages.get(path);
      if (row === undefined) messages.set(path, [message]);
      else if (!row.includes(message)) row.push(message);
    }
    for (const { path, message } of issues) add(path, message);
    const invalid = new Set(messages.keys());
    for (const { nodeId, message } of notices) {
      const path = nodeId === undefined ? undefined : this.paths.get(nodeId);
      if (path !== undefined) add(path, message);
    }
    for (const [path, row] of this.rows) {
      const list = messages.get(path);
      if (list !== undefined) {
        row.issue ??= new RuleIssueButton(row.host, row.label, this.ownership, row.controls);
        row.issue.update(list, undefined, invalid.has(path));
      } else if (row.issue !== undefined) {
        row.issue.dispose();
        delete row.issue;
      }
    }
  }

  dispose(): void {
    for (const row of this.rows.values()) row.issue?.dispose();
    this.rows.clear();
  }
}
