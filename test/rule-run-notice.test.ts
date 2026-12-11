import { expect, it, vi } from 'vitest';
import { RuleRunChanges } from '../src/rules/ruleRunNotice';
import { createRuleRunMessage } from '../src/ui/ruleRunNotice';

it('shows a task heading above the rule result and renders vault text literally', () => {
  const fragment = createRuleRunMessage(document, {
    title: '<img src=x> Check',
    parent: '<b>Release</b>',
    tasks: 1,
    subtasks: false,
    rules: [{ name: '<a href=x>Tracking</a>', results: ['Stopped timer'], more: false }],
    otherRules: 0,
  });
  const root = fragment.querySelector('.abyss-rule-run-notice');
  expect(root?.firstElementChild?.textContent).toBe('<img src=x> Check');
  expect(root?.querySelector('strong')?.textContent).toBe('<img src=x> Check');
  expect(root?.textContent).toContain('Subtask of <b>Release</b>');
  expect(root?.textContent).toContain('<a href=x>Tracking</a> · Stopped timer');
  expect(root?.querySelector('img, a, b')).toBeNull();
  expect(root?.getAttribute('role')).toBe('status');
  expect(root?.getAttribute('aria-atomic')).toBe('true');
});

it.each([
  [{ field: 'title', before: 'Draft', after: 'Ready' }, 'Renamed task'],
  [{ field: 'description', before: 'Draft', after: null }, 'Cleared description'],
  [{ field: 'comment', commentId: 'c', before: 'Draft', after: 'Ready' }, 'Updated comment'],
  [{ field: 'due', before: null, after: '2026-12-12' }, 'Due date set to 2026-12-12'],
  [{ field: 'scheduled', before: '2026-12-12', after: null }, 'Cleared scheduled date'],
  [{ field: 'time', before: null, after: '09:00' }, 'Time set to 09:00'],
  [{ field: 'duration', before: null, after: 90 }, 'Duration set to 1h30m'],
  [{ field: 'tags', before: ['#read'], after: [] }, 'Removed #read'],
] as const)('describes the confirmed Markdown change %j', (change, label) => {
  const confirmed = new RuleRunChanges(() => []);
  confirmed.record(
    'task',
    { ruleId: 'r', actionId: 'a', sourceId: 'task', targetId: 'task', ...change },
    { title: 'Draft', rule: 'Planning' },
  );
  const notice = confirmed.notice(new Map([['r', new Set(['task'])]]));
  expect(notice?.rules[0]?.results).toEqual([label]);
  expect(notice?.title).toBe(change.field === 'title' ? 'Ready' : 'Draft');
});

it('reads the custom status catalog once for an entire set of confirmed subtasks', () => {
  const catalog = vi.fn(() => [{ symbol: 'r', type: 'in-progress' as const, name: 'Review' }]);
  const confirmed = new RuleRunChanges(catalog);
  const ids = new Set<string>();
  for (let i = 0; i < 100; i++) {
    const id = String(i);
    ids.add(id);
    confirmed.record(
      id,
      {
        ruleId: 'r',
        actionId: 'a',
        sourceId: 'parent',
        targetId: id,
        field: 'status',
        before: ' ',
        after: 'r',
      },
      {
        title: id,
        parent: 'Release',
        rule: 'Review tasks',
        group: { occurrence: 'parent', title: 'Release' },
      },
    );
  }
  const notice = confirmed.notice(new Map([['r', ids]]));
  expect(notice).toMatchObject({
    title: 'Release',
    tasks: 100,
    subtasks: true,
    rules: [{ results: ['Status set to Review'] }],
  });
  expect(catalog).toHaveBeenCalledTimes(1);
});

it('keeps a large partially completed run in a single bounded notice', () => {
  const fragment = createRuleRunMessage(document, {
    title: 'Release',
    tasks: 204,
    subtasks: true,
    focus: 'Check',
    rules: [
      { name: 'Close children', results: ['Status set to Done', 'Stopped timer'], more: true },
    ],
    otherRules: 3,
    issue: 'Could not save rule counters.',
  });
  const notice = fragment.querySelector('.abyss-rule-run-notice');
  expect(fragment.children).toHaveLength(1);
  expect(notice?.querySelector('strong')?.textContent).toBe('Release');
  expect(notice?.textContent).toContain('204 subtasks updated');
  expect(notice?.textContent).toContain('For Check');
  expect(notice?.textContent).toContain('3 more rules');
  expect(notice?.textContent).toContain('Open Rules to review');
  expect(notice?.textContent).toContain('Could not save rule counters.');
});

it('distinguishes the named task’s results from other updated tasks', () => {
  const fragment = createRuleRunMessage(document, {
    title: 'A',
    tasks: 2,
    subtasks: false,
    rules: [{ name: 'Raise priority', results: ['Priority set to High'], more: false }],
    otherRules: 1,
  });
  expect(fragment.textContent).toContain('Also updated 1 other task · 1 more rule');
  expect(fragment.textContent).toContain('Raise priority · Priority set to High');
});
