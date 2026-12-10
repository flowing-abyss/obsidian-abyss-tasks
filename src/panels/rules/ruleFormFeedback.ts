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
  constructor(private readonly ownership?: InteractionOwnershipPort) {}
  register(path: string, host: HTMLElement, label: string, controls: readonly HTMLElement[]): void {
    this.rows.set(path, { host, label, controls });
  }

  update(issues: readonly RuleIssue[]): void {
    const messages = new Map<string, string[]>();
    for (const { path, message } of issues) {
      const row = messages.get(path);
      if (row === undefined) messages.set(path, [message]);
      else row.push(message);
    }
    for (const [path, row] of this.rows) {
      const list = messages.get(path);
      if (list !== undefined) {
        row.issue ??= new RuleIssueButton(row.host, row.label, this.ownership, row.controls);
        row.issue.update(list);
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
