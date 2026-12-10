import { addIcon } from 'obsidian';
import { expect, it, vi } from 'vitest';
import { RuleGroupModal } from '../src/panels/rules/RuleGroupModal';
import { RulesStore } from '../src/rules/RuleStore';
import { ruleExamples } from '../src/rules/ruleExamples';
import { readRuleFile, type RuleFolder } from '../src/rules/ruleFile';
import { createAppWithFiles, expectDefined } from './helpers';
import { ruleControl } from './support/ruleControl';

it('chooses, reopens and clears a group icon without changing the rule or other group fields', async () => {
  const app = await createAppWithFiles({});
  addIcon('lucide-book-open', '<path />');
  let bytes: string | null = null;
  const open = async () => {
    const store = new RulesStore(
      {
        read: async () => bytes,
        write: async (_, content) => {
          bytes = content;
        },
      },
      () => [],
    );
    await store.load();
    return store;
  };
  const store = await open();
  const rule = await store.addRule(expectDefined(ruleExamples[0]));
  const group = { id: 'group', name: 'Books', description: 'Reading', extension: 17 };
  const commit = (value: RuleFolder) =>
    store.putGroup(value, { ruleId: rule.definition.id, revision: rule.revision });
  const create = new RuleGroupModal(app, group, false, commit);
  create.onOpen();
  const query = ruleControl<HTMLInputElement>(create.contentEl, 'Group icon');
  query.value = 'book-open';
  query.dispatchEvent(new Event('input'));
  ruleControl(create.contentEl, 'Select icon book-open').click();
  ruleControl(create.contentEl, 'Create group').click();
  await vi.waitFor(() => {
    expect(store.state.groups).toEqual([{ ...group, icon: 'book-open' }]);
  });
  await store.whenSettled();
  const reopened = await open();
  const saved = expectDefined(reopened.state.groups[0]);
  const edit = new RuleGroupModal(app, saved, true, (value) => reopened.putGroup(value));
  edit.onOpen();
  expect(ruleControl(edit.contentEl, 'Select icon book-open').ariaPressed).toBe('true');
  ruleControl(edit.contentEl, 'Clear icon').click();
  ruleControl(edit.contentEl, 'Update group').click();
  await vi.waitFor(() => {
    expect(reopened.state.groups).toEqual([group]);
  });
  await reopened.whenSettled();
  const cleared = await open();
  expect(cleared.state.groups).toEqual([group]);
  expect(cleared.state.rules[0]).toEqual({
    ...rule,
    definition: { ...rule.definition, groupId: group.id },
    revision: rule.revision + 1,
  });
});

it('reads an explicitly empty group icon as the default without dropping group extensions', () => {
  const group = { id: 'release', name: 'Release', extension: 7 };
  const raw = JSON.stringify({ version: 1, groups: [{ ...group, icon: '' }], rules: [] });
  expect(readRuleFile(raw).groups).toEqual([group]);
});
