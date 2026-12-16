import { countWord, uiText } from '../languages/messages';
import type { RuleRunNotice } from '../rules/ruleRunNotice';

function brief(value: string, limit: number): string {
  const text = value.replace(/\s+/gu, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}
function taskTitle(value: string): string {
  const title = brief(value, 100);
  return title === '' ? uiText('untitledTask') : title;
}

export function createRuleRunMessage(doc: Document, notice: RuleRunNotice): DocumentFragment {
  const fragment = doc.adoptNode(createFragment());
  const root = fragment.createDiv({
    cls: 'abyss-rule-run-notice',
    attr: { role: 'status', 'aria-atomic': 'true' },
  });
  root.createDiv().createEl('strong', { text: taskTitle(notice.title) });
  if (notice.parent !== undefined)
    root
      .createDiv()
      .createEl('small', { text: uiText('subtaskOfValue', { value: taskTitle(notice.parent) }) });
  if (notice.focus !== undefined)
    root
      .createDiv()
      .createEl('small', { text: uiText('forValue', { value: taskTitle(notice.focus) }) });
  for (const rule of notice.rules) {
    const results = rule.results.map((label) => brief(label, 80)).join(', ');
    root.createDiv({ text: `${brief(rule.name, 70)} · ${results}${rule.more ? ', …' : ''}` });
  }
  addTotals(root, notice);
  if (notice.issue !== undefined)
    root.createDiv().createEl('small', {
      text: uiText('valueOpenRulesToReviewTheWarning', { value: brief(notice.issue, 120) }),
    });
  return fragment;
}

function addTotals(root: HTMLElement, notice: RuleRunNotice): void {
  const totals: string[] = [];
  if (notice.tasks > 1) totals.push(taskTotal(notice));
  if (notice.otherRules > 0)
    totals.push(
      uiText('valueMoreValue', {
        otherRules: notice.otherRules,
        value2: countWord('rule', notice.otherRules),
      }),
    );
  if (totals.length > 0) root.createDiv().createEl('small', { text: totals.join(' · ') });
}
function taskTotal(notice: RuleRunNotice): string {
  if (notice.focus !== undefined)
    return uiText('valueValueUpdated', {
      tasks: notice.tasks,
      value2: countWord(notice.subtasks ? 'subtask' : 'task', notice.tasks),
    });
  const others = notice.tasks - 1;
  return uiText('alsoUpdatedValueOtherValue', { others, value2: countWord('task', others) });
}
