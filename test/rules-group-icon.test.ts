import { addIcon } from 'obsidian';
import { expect, it, vi } from 'vitest';
import manifest from '../manifest.json';
import TaskCalendarPlugin from '../src/main';
import { RuleGroupModal } from '../src/panels/rules/RuleGroupModal';
import { ruleExamples } from '../src/rules/ruleExamples';
import { readRuleFile } from '../src/rules/ruleFile';
import { isRuleDefinition } from '../src/rules/ruleValidation';
import { PANEL_VIEW_TYPE } from '../src/views/PanelView';
import { createAppWithFiles, expectDefined, useRealMoment } from './helpers';
import { ruleControl } from './support/ruleControl';

useRealMoment();

it('adopts the old group icon only for rules without an explicit icon and retains stored metadata', () => {
  const group = { id: 'release', name: 'Release', description: 'Release tasks', extension: 7 };
  const plainGroup = { id: 'plain', name: 'Plain', extension: 8 };
  const entry = {
    definition: { ...expectDefined(ruleExamples[0]), groupId: group.id, vendor: 'keep' },
    enabled: true,
    revision: 12,
    runCount: 6,
    future: { counter: 8 },
  };
  const explicit = { ...entry, definition: { ...entry.definition, id: 'own', icon: 'star' } };
  const cleared = { ...entry, definition: { ...entry.definition, id: 'clear' } };
  const ungrouped = {
    ...entry,
    definition: { ...entry.definition, id: 'missing', groupId: 'old' },
  };
  const plain = {
    ...entry,
    definition: { ...entry.definition, id: 'plain-rule', groupId: plainGroup.id },
  };
  const file = readRuleFile(
    JSON.stringify({
      version: 1,
      vendor: 9,
      groups: [
        { ...group, icon: 'book-open' },
        { ...plainGroup, icon: '' },
      ],
      rules: [
        entry,
        explicit,
        { ...cleared, definition: { ...cleared.definition, icon: '' } },
        ungrouped,
        plain,
      ],
    }),
  );
  expect(file).toEqual({
    version: 1,
    vendor: 9,
    groups: [group, plainGroup],
    rules: [
      { ...entry, definition: { ...entry.definition, icon: 'book-open' } },
      explicit,
      cleared,
      ungrouped,
      plain,
    ],
  });
  expect(readRuleFile(JSON.stringify(file))).toEqual(file);
});

it('rejects a malformed rule icon without discarding the rest of the rule file', () => {
  const entry = {
    definition: { ...expectDefined(ruleExamples[0]), icon: 15 },
    enabled: false,
    revision: 1,
    runCount: 0,
  };
  expect(() => readRuleFile(JSON.stringify({ version: 1, groups: [], rules: [entry] }))).toThrow(
    /rules\.json/u,
  );
  expect(isRuleDefinition(entry.definition)).toBe(false);
});

it('applies the last icon choice to the latest rule and ignores a choice after deletion', async () => {
  const app = await createAppWithFiles({});
  await app.vault.adapter.mkdir(`${app.vault.configDir}/plugins/${manifest.id}`);
  const plugin = new TaskCalendarPlugin(app, manifest);
  await plugin.onload();
  (app.workspace as unknown as { setLayoutReady__(): void }).setLayoutReady__();
  const leaf = app.workspace.getLeaf('tab');
  try {
    const store = expectDefined(plugin.rulesStore);
    await vi.waitFor(() => {
      expect(store.state.ready).toBe(true);
    });
    const rule = { ...expectDefined(ruleExamples[0]), icon: 'star' };
    const saved = await store.addRule(rule);
    await leaf.setViewState({ type: PANEL_VIEW_TYPE });
    const view = leaf.view.containerEl;
    addIcon('lucide-star', '<path />');
    ruleControl(view, 'Rules').click();
    ruleControl(view, rule.name).click();
    ruleControl(view, 'Change rule icon').click();
    const choose = ruleControl(view, 'Select icon star');
    const amended = await store.applyCheckedRule(
      {
        ...rule,
        name: 'Updated by chat',
        icon: 'book',
        then: [...rule.then, { id: 'later', kind: 'addTag', value: '#later' }],
      },
      saved.revision,
    );
    choose.click();
    const latest = expectDefined(store.state.rules[0]);
    expect(latest.definition).toEqual({ ...amended.definition, icon: 'star' });
    expect(latest.revision).toBe(amended.revision + 1);
    expect(ruleControl(view, 'Rule notices').hidden).toBe(true);

    ruleControl(view, 'Change rule icon').click();
    const clear = ruleControl(view, 'Clear icon');
    await store.removeRule(rule.id, latest.revision);
    const edit = vi.spyOn(store, 'editRule');
    clear.click();
    expect(edit).not.toHaveBeenCalled();
    expect(store.state.rules).toEqual([]);
    expect(ruleControl(view, 'Rule notices').hidden).toBe(true);
  } finally {
    await leaf.setViewState({ type: 'empty' });
    leaf.detach();
    plugin.onunload();
  }
});

it.each([false, true])(
  'edits group name and description without offering a group icon (existing=%s)',
  async (existing) => {
    const app = await createAppWithFiles({});
    const group = { id: 'release', name: 'Release', description: 'Weekly', extension: 7 };
    const modal = new RuleGroupModal(app, group, existing, async () => {});
    modal.onOpen();
    try {
      expect(ruleControl<HTMLInputElement>(modal.contentEl, 'Group name').value).toBe('Release');
      expect(ruleControl<HTMLTextAreaElement>(modal.contentEl, 'Group description').value).toBe(
        'Weekly',
      );
      expect(modal.contentEl.querySelector('.abyss-status-icon-field')).toBeNull();
    } finally {
      modal.onClose();
    }
  },
);
