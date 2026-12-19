import { addIcon, Platform, WorkspaceLeaf, type App } from 'obsidian';
import { expect, it, vi } from 'vitest';
import { AppState } from '../src/app/AppState';
import { RailPanel } from '../src/panels/RailPanel';
import { RuleGroupModal } from '../src/panels/rules/RuleGroupModal';
import { RulesSurface } from '../src/panels/rules/RulesSurface';
import { RulesStore } from '../src/rules/RuleStore';
import type { RulesPanelServices } from '../src/rules/RulesPanelServices';
import { ruleExamples } from '../src/rules/ruleExamples';
import { exampleRuleStatuses } from '../src/rules/ruleSchema';
import * as ruleValidation from '../src/rules/ruleValidation';
import type { RulePreview } from '../src/rules/ruleWork';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';
import { TagManager } from '../src/tags/TagManager';
import { PanelView } from '../src/views/PanelView';
import { panelTitle } from '../src/views/panelTitle';
import {
  configuredTaskApplication,
  createAppWithFiles,
  deferred,
  expectDefined,
  flushMicrotasks,
  freshContainer,
  useRealMoment,
} from './helpers';
import { pickRuleValue, ruleControl } from './support/ruleControl';
import { recordVirtualSurfaceResources } from './support/virtualSurfaceResources';

useRealMoment();
it('places Rules immediately before Analysis and names its phone header', () => {
  const rail = freshContainer();
  new RailPanel(new AppState(), {}, undefined, { rules: true, statistics: true }).mount(rail);
  const items = Array.from(rail.querySelectorAll('button'), (b) => b.ariaLabel);
  expect(items.slice(items.indexOf('Projects'), items.indexOf('Search'))).toEqual([
    'Projects',
    'Rules',
    'Analysis',
  ]);
  expect(panelTitle('rules', () => '')).toBe('Rules');
});
async function harness(write = vi.fn(async () => {}), saved: string | null = null) {
  let bytes = saved;
  const store = new RulesStore(
    {
      read: async () => bytes,
      write: async (_expected, content) => {
        await write();
        bytes = content;
      },
    },
    (def) => ruleValidation.validateRule(def, exampleRuleStatuses),
  );
  await store.load();
  const rule = expectDefined(ruleExamples[0]);
  if (saved === null) await store.addRule(rule);
  const center = freshContainer(),
    right = freshContainer();
  const chatState = {
    messages: [] as Array<{ role: 'user' | 'assistant'; text: string }>,
    draft: '',
    busy: false,
    stopped: false,
    ruleId: undefined as string | undefined,
    available: false,
  };
  let onChatChange = (): void => {};
  const send = vi.fn(async () => {}),
    attach = vi.fn((id?: string) => {
      chatState.ruleId = id;
    }),
    reset = vi.fn(),
    stop = vi.fn(() => {
      chatState.busy = false;
      onChatChange();
    }),
    detach = vi.fn(() => {
      chatState.ruleId = undefined;
      onChatChange();
    }),
    configure = vi.fn();
  let statusChanged: (event?: 'semantics') => void = () => {};
  const runtime = {
    status: {
      running: false,
      report: {
        changed: 0,
        issues: [] as Array<{
          ruleId: string;
          message: string;
          nodeId?: string;
          revision?: number;
        }>,
      },
    },
    subscribe: (listener: (event?: 'semantics') => void) => {
      statusChanged = listener;
      return () => {};
    },
    notify: (event?: 'semantics') => {
      statusChanged(event);
    },
    previewVault: vi.fn(async () => ({ matches: [], changes: [], issues: [] })),
    subscribeVault: vi.fn(() => () => {}),
    runAll: vi.fn(async () => ({ changed: 0, issues: [] })),
    resumeArchive: vi.fn(async () => {}),
  };
  const svc = {
    store,
    runtime,
    id: () => 'fresh',
    statuses: () => exampleRuleStatuses,
    preview: vi.fn(async () => ({
      evaluation: { matched: true, evidence: [], intents: [], skipped: [] },
      before: [],
      after: [],
      stable: true,
    })),
    createChat: () => ({
      state: chatState,
      send,
      attach,
      detach,
      stop,
      reset,
      setDraft: (text: string) => {
        chatState.draft = text;
        onChatChange();
      },
      subscribe: (listener: () => void) => {
        onChatChange = listener;
        return () => {
          onChatChange = () => {};
        };
      },
      dispose: vi.fn(),
    }),
  } as unknown as RulesPanelServices;
  const surface = new RulesSurface({
    app: await createAppWithFiles({}),
    center,
    right,
    services: svc,
    header: () => {},
    configure,
  });
  const get = (label: string, host = center) => ruleControl(host, label);
  return {
    store,
    rule,
    center,
    right,
    surface,
    get,
    runtime,
    configure,
    services: svc,
    chatState,
    notifyChat: () => {
      onChatChange();
    },
    attach,
    detach,
    stop,
    send,
    reset,
  };
}
it('keeps New in the fixed capture footer across layouts and restores focus after Back', async () => {
  const { get, surface, center } = await harness();
  document.body.append(center);
  for (const layout of ['Cards', 'List']) {
    get(layout).click();
    const add = get('New');
    expect(add.closest('.abyss-add-task-bar')?.previousElementSibling).toBe(
      center.querySelector('.abyss-center-scroll'),
    );
    expect(get('New').closest('.abyss-center-header')).toBeNull();
  }
  get('New').click();
  expect(get('Rule name')).toBe(get('Rule name').ownerDocument.activeElement);
  get('Back to rules').click();
  expect(get('New rule')).toBe(get('New rule').ownerDocument.activeElement);
  surface.dispose();
  center.remove();
});
it('uses the shared panel toolbar buttons in the library and editor', async () => {
  const { surface, rule, get } = await harness();
  try {
    expect(get('Run all rules').hasClass('abyss-view-state-btn')).toBe(true);
    expect(get('Rule notices').hasClass('abyss-view-state-btn')).toBe(true);
    get(rule.name).click();
    expect(get('Back to rules').hasClass('abyss-view-state-btn')).toBe(true);
    expect(get('Rule group issue').hasClass('abyss-view-state-btn')).toBe(true);
  } finally {
    surface.dispose();
  }
});
it.each([
  { phone: true, first: 'Back to rules' },
  { phone: false, first: 'Rule name' },
])(
  'opens existing rules with focus on $first and selects the name for New (phone=$phone)',
  async ({ phone, first }) => {
    const { get, rule, surface, center } = await harness();
    const wasPhone = Platform.isPhone;
    Platform.isPhone = phone;
    document.body.append(center);
    let nameFocused = false;
    center.addEventListener('focusin', (event) => {
      if (event.target instanceof HTMLInputElement && event.target.hasClass('abyss-rule-name'))
        nameFocused = true;
    });
    try {
      get(rule.name).click();
      expect(document.activeElement).toBe(get(first));
      expect(nameFocused).toBe(!phone);
      get('Back to rules').click();
      get('New').click();
      const name = get('Rule name') as HTMLInputElement;
      expect(document.activeElement).toBe(name);
      expect([name.selectionStart, name.selectionEnd]).toEqual([0, name.value.length]);
    } finally {
      Platform.isPhone = wasPhone;
      surface.dispose();
      center.remove();
    }
  },
);
it('uses native mobile group menus for filtering and editing without opening a Rules popover', async () => {
  const { get, rule, store, surface, center, runtime } = await harness();
  const mobile = vi.spyOn(Platform, 'isMobile', 'get').mockReturnValue(true);
  const modal = vi.spyOn(RuleGroupModal.prototype, 'open').mockImplementation(() => {});
  document.body.append(center);
  const select = (label: string) => {
    const control = ruleControl<HTMLSelectElement>(center, label);
    expect(control.tagName).toBe('SELECT');
    return control;
  };
  const choose = (control: HTMLSelectElement, value: string) => {
    control.value = value;
    control.dispatchEvent(new Event('change', { bubbles: true }));
  };
  try {
    expect(center.querySelector('.abyss-center-controls select')).toBeNull();
    await store.putGroup(
      { id: 'reading', name: 'Reading' },
      { ruleId: rule.id, revision: expectDefined(store.state.rules[0]).revision },
    );
    const other = expectDefined(ruleExamples[1]);
    await store.addRule(other);
    const filter = select('Group filter');
    expect(Array.from(filter.options, (option) => [option.value, option.text])).toEqual([
      ['', 'All groups'],
      ['reading', 'Reading'],
    ]);
    filter.focus();
    filter.click();
    runtime.notify();
    expect(select('Group filter')).toBe(filter);
    expect(document.querySelector('.abyss-rule-picker')).toBeNull();
    choose(filter, 'reading');
    expect(surface.state.filter).toBe('reading');
    expect(select('Group filter')).toBe(filter);
    expect(document.activeElement).toBe(filter);
    expect(center.querySelectorAll('.abyss-rule-open')).toHaveLength(1);
    choose(select('Group filter'), '');
    expect(center.querySelectorAll('.abyss-rule-open')).toHaveLength(2);
    get(other.name).click();
    const group = select('Rule group');
    expect(group.value).toBe('');
    choose(group, 'reading');
    expect(store.state.rules[1]?.definition.groupId).toBe('reading');
    expect(select('Rule group')).toBe(group);
    for (const action of ['$new', '$edit']) {
      choose(group, action);
      expect(group.value).toBe('reading');
    }
    expect(modal).toHaveBeenCalledTimes(2);
    choose(group, '');
    expect(store.state.rules[1]?.definition.groupId).toBeUndefined();
    expect(Array.from(group.options, (option) => option.value)).toEqual(['', 'reading', '$new']);
    get('Back to rules').click();
    get(rule.name).click();
    choose(group, '');
    expect(store.state.rules[0]?.definition.groupId).toBe('reading');
  } finally {
    surface.dispose();
    center.remove();
    mobile.mockRestore();
    modal.mockRestore();
  }
});
it('keeps the native group filter focused while an archive starts and finishes', async () => {
  const { get, rule, store, surface, center } = await harness();
  const mobile = vi.spyOn(Platform, 'isMobile', 'get').mockReturnValue(true);
  document.body.append(center);
  try {
    await store.putGroup({ id: 'group', name: 'Group' }, { ruleId: rule.id, revision: 1 });
    const enabled = await store.setEnabled(rule.id, 2, true);
    const filter = get('Group filter');
    filter.focus();
    await store.beginArchive(rule.id, enabled.revision, {
      source: 'Inbox.md',
      line: 9,
      destination: 'Archive.md',
      token: 'receipt',
    });
    expect(
      center
        .querySelector('.abyss-rule-row > .abyss-rule-recovery')
        ?.contains(get('Resume archive')),
    ).toBe(true);
    expect(document.activeElement).toBe(filter);
    await store.resumeArchive(rule.id, 'receipt', enabled.revision);
    expect(center.querySelector('.abyss-rule-recovery')).toBeNull();
    expect(document.activeElement).toBe(filter);
  } finally {
    surface.dispose();
    center.remove();
    mobile.mockRestore();
  }
});
it.each([' ', '', 'removed'])(
  'allows clearing unavailable mobile group "%s" with no other groups',
  async (groupId) => {
    const { get, rule, store, surface, center } = await harness();
    const mobile = vi.spyOn(Platform, 'isMobile', 'get').mockReturnValue(true);
    document.body.append(center);
    try {
      await store.addRule({ ...rule, id: 'broken', name: 'Broken', groupId });
      get('Broken').click();
      const group = ruleControl<HTMLSelectElement>(center, 'Rule group');
      expect(group.selectedOptions[0]?.disabled).toBe(true);
      expect(group.value).not.toBe('');
      group.value = '';
      group.dispatchEvent(new Event('change', { bubbles: true }));
      expect(store.state.rules[1]?.definition).not.toHaveProperty('groupId');
      expect(group.selectedOptions[0]?.text).toBe('Ungrouped');
      expect(get('Rule group issue').hidden).toBe(true);
    } finally {
      surface.dispose();
      center.remove();
      mobile.mockRestore();
    }
  },
);
it('validates once per editor rebuild and shares the issues between the form and preview', async () => {
  const { get, rule, surface, right, services } = await harness();
  const validate = vi.spyOn(ruleValidation, 'validateRule');
  const preview = vi.spyOn(services, 'preview');
  try {
    get(rule.name).click();
    expect(validate).toHaveBeenCalledTimes(1);
    expect(preview).toHaveBeenCalledTimes(1);
    validate.mockClear();
    get('Remove action').click();
    expect(validate).toHaveBeenCalledTimes(1);
    expect(get('Add action').getAttribute('aria-invalid')).toBe('true');
    expect(right.textContent).toContain('Complete the highlighted fields');
    expect(preview).toHaveBeenCalledTimes(1);
  } finally {
    preview.mockRestore();
    validate.mockRestore();
    surface.dispose();
  }
});
it('shows execution order across groups and moves only the chosen rule in both layouts and a group filter', async () => {
  const definition = expectDefined(ruleExamples[0]);
  const ids = ['first', 'middle', 'last'];
  const saved = JSON.stringify({
    version: 1,
    groups: [{ id: 'group', name: 'Group' }],
    rules: ids.map((id) => ({
      definition: { ...definition, id, name: id, ...(id !== 'middle' && { groupId: 'group' }) },
      enabled: false,
      revision: 1,
      runCount: 0,
    })),
  });
  const { center, store, surface, get } = await harness(undefined, saved);
  document.body.append(center);
  const visible = () =>
    [...center.querySelectorAll<HTMLElement>('.abyss-rule-row')].map((r) => r.dataset['ruleId']);
  const row = (id: string) => expectDefined(get(id).closest<HTMLElement>('.abyss-rule-row'));
  const move = (id: string, key: string) => {
    const r = row(id);
    r.focus();
    r.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, altKey: true }),
    );
    expect(document.activeElement).toBe(row(id));
  };
  try {
    const labelled = row('middle').getAttribute('aria-labelledby');
    expect(labelled).toBe(row('middle').querySelector('.abyss-rule-title')?.id);
    expect(visible()).toEqual(ids);
    move('last', 'ArrowUp');
    expect(visible()).toEqual(['first', 'last', 'middle']);
    get('Cards').click();
    move('middle', 'ArrowUp');
    expect(visible()).toEqual(ids);
    pickRuleValue(center, 'Group filter', 'group');
    expect(visible()).toEqual(['first', 'last']);
    move('last', 'ArrowUp');
    expect(visible()).toEqual(['last', 'first']);
    expect(store.state.rules.map((entry) => entry.definition.id)).toEqual([
      'last',
      'first',
      'middle',
    ]);
    expect(
      store.state.rules.find((entry) => entry.definition.id === 'middle')?.definition.groupId,
    ).toBeUndefined();
  } finally {
    surface.dispose();
    center.remove();
  }
});
it('returns from a field choice to the same group when its children also have add buttons', async () => {
  const { get, surface, center, store } = await harness();
  const definition = expectDefined(ruleExamples[4]);
  await store.addRule(definition);
  document.body.append(center);
  try {
    get(definition.name).click();
    const rootAdd = () =>
      expectDefined(
        [...center.querySelectorAll<HTMLButtonElement>('button')]
          .filter((el) => el.textContent.trim() === 'Add condition')
          .find(
            (el) =>
              el.closest<HTMLElement>('[data-rule-node]')?.dataset['ruleNode'] ===
              definition.when.id,
          ),
      );
    const add = rootAdd();
    add.focus();
    add.click();
    ruleControl(expectDefined(document.querySelector('.abyss-rule-picker')), 'Title').click();
    expect(document.activeElement).toBe(rootAdd());
    rootAdd().click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.activeElement).toBe(rootAdd());
  } finally {
    surface.dispose();
    center.remove();
  }
});
it('renders only authored descriptions aligned with the title in either layout', async () => {
  const { get, rule, store, surface, center } = await harness();
  try {
    const other = expectDefined(ruleExamples[1]);
    await store.addRule({ ...other, description: 'Only this rule has a description.' });
    await store.editRule(
      { ...rule, description: '' },
      expectDefined(store.state.rules[0]).revision,
    );
    for (const layout of ['List', 'Cards']) {
      get(layout).click();
      const entries = center.querySelectorAll('.abyss-rule-open');
      expect(entries[0]?.textContent).toBe(rule.name);
      expect(entries[0]?.hasAttribute('aria-describedby')).toBe(false);
      const described = expectDefined(entries[1]);
      const caption = expectDefined(described.querySelector('.abyss-rule-caption'));
      expect(caption.textContent).toBe('Only this rule has a description.');
      expect(caption.id).not.toBe('');
      expect(described.getAttribute('aria-describedby')).toBe(caption.id);
    }
  } finally {
    surface.dispose();
  }
});

it('toggles from the full editor switch surface with a click or the keyboard', async () => {
  const { get, rule, store, surface } = await harness();
  try {
    get(rule.name).click();
    const control = get('Enable rule');
    control.click();
    expect(store.state.rules[0]?.enabled).toBe(true);
    expect(control.getAttribute('aria-checked')).toBe('true');
    control.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: ' ' }));
    expect(store.state.rules[0]?.enabled).toBe(false);
  } finally {
    surface.dispose();
  }
});

it('scrolls the rule collection during a mouse drag, keeping the title closed when the drop completes', async () => {
  const { center, store, rule, get, surface } = await harness();
  const other = expectDefined(ruleExamples[1]);
  await store.addRule(other);
  document.body.append(center);
  const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
  vi.useFakeTimers();
  try {
    const scroller = expectDefined(center.querySelector<HTMLElement>('.abyss-rule-body'));
    scroller.getBoundingClientRect = () => new DOMRect(0, 0, 300, 120);
    Object.defineProperties(scroller, {
      scrollHeight: { value: 500 },
      clientHeight: { value: 120 },
    });
    const dest = get(other.name);
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => dest });
    expectDefined(dest.closest<HTMLElement>('.abyss-rule-row')).getBoundingClientRect = () =>
      new DOMRect(0, 70, 300, 50);
    const title = get(rule.name);
    const pointer = (kind: string, y: number) =>
      title.dispatchEvent(
        new PointerEvent(kind, {
          pointerType: 'mouse',
          pointerId: 1,
          button: 0,
          isPrimary: true,
          clientX: 40,
          clientY: y,
          cancelable: true,
          bubbles: true,
        }),
      );
    pointer('pointerdown', 40);
    pointer('pointermove', 115);
    vi.advanceTimersByTime(65);
    expect(scroller.scrollTop).toBeGreaterThan(0);
    pointer('pointerup', 115);
    expect(store.state.rules.map((entry) => entry.definition.id)).toEqual([other.id, rule.id]);
    get(rule.name).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(center.querySelector('.abyss-rule-name')).toBeNull();
    expect(center.querySelector('.abyss-rule-body')?.scrollTop).toBe(scroller.scrollTop);
  } finally {
    if (original === undefined) Reflect.deleteProperty(document, 'elementFromPoint');
    else Object.defineProperty(document, 'elementFromPoint', original);
    vi.useRealTimers();
    surface.dispose();
    center.remove();
  }
});
it.each(['ltr', 'rtl'])(
  'marks the physical insertion edge of adjacent cards in %s',
  async (direction) => {
    const { center, store, rule, get, surface } = await harness();
    const next = { ...rule, id: 'next', name: 'Next card' };
    await store.addRule(next);
    document.body.append(center);
    const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
    try {
      get('Cards').click();
      const source = expectDefined(get(rule.name).closest<HTMLElement>('.abyss-rule-row'));
      const target = expectDefined(get(next.name).closest<HTMLElement>('.abyss-rule-row'));
      target.style.direction = direction;
      source.getBoundingClientRect = () => new DOMRect(0, 0, 100, 50);
      target.getBoundingClientRect = () => new DOMRect(100, 0, 100, 50);
      Object.defineProperty(document, 'elementFromPoint', {
        configurable: true,
        value: () => target,
      });
      const pointer = (kind: string, x: number) =>
        source.dispatchEvent(
          new PointerEvent(kind, {
            pointerType: 'mouse',
            pointerId: 1,
            button: 0,
            clientX: x,
            clientY: 25,
            bubbles: true,
          }),
        );
      pointer('pointerdown', 40);
      pointer('pointermove', 110);
      expect(target.hasClass('is-drop-left')).toBe(true);
      pointer('pointermove', 190);
      expect(target.hasClass('is-drop-left')).toBe(false);
      expect(target.hasClass('is-drop-right')).toBe(true);
      pointer('pointerup', direction === 'ltr' ? 190 : 110);
      expect(store.state.rules.map((entry) => entry.definition.id)).toEqual([next.id, rule.id]);
    } finally {
      if (original === undefined) Reflect.deleteProperty(document, 'elementFromPoint');
      else Object.defineProperty(document, 'elementFromPoint', original);
      surface.dispose();
      center.remove();
    }
  },
);
it('commits typing immediately and keeps the editor, caret and draft through count notifications', async () => {
  const { store, rule, center, surface, get } = await harness();
  get(rule.name).click();
  const name = get('Rule name') as HTMLInputElement;
  name.focus();
  name.value = 'Edited name';
  name.setSelectionRange(3, 3);
  name.dispatchEvent(new Event('input'));
  expect(store.state.rules[0]?.definition.name).toBe('Edited name');
  await store.recordFixes(new Map([[rule.id, 2]]));
  expect(get('Rule name')).toBe(name);
  expect(name.selectionStart).toBe(3);
  get('Back to rules').click();
  expect(center.textContent).toContain('2 runs');
  expect(get('Delete Edited name').previousElementSibling?.getAttribute('role')).toBe('switch');
  get('Cards').click();
  expect(get('Cards').getAttribute('aria-pressed')).toBe('true');
  surface.dispose();
});
it('keeps an enabled rule with a missing group visible in Ungrouped with its recovery controls', async () => {
  const definition = { ...expectDefined(ruleExamples[0]), groupId: 'removed' };
  const entry = {
    definition,
    revision: 3,
    enabled: true,
    runCount: 7,
    pendingArchive: { source: 'Inbox.md', line: 9, destination: 'Archive.md', token: 'receipt' },
  };
  const saved = JSON.stringify({
    version: 1,
    groups: [{ id: 'present', name: 'Existing' }],
    rules: [
      entry,
      {
        ...entry,
        definition: { ...expectDefined(ruleExamples[1]), groupId: 'present' },
        pendingArchive: undefined,
      },
    ],
  });
  const { store, get, surface, runtime, center } = await harness(undefined, saved);
  expect(get(definition.name).closest('section')?.querySelector('h3')?.textContent).toBe(
    'Ungrouped',
  );
  expect(get(`Enable ${definition.name}`).getAttribute('aria-checked')).toBe('true');
  expect(get(`Delete ${definition.name}`)).toBeDefined();
  runtime.resumeArchive.mockImplementation(async () => {
    await store.resumeArchive(definition.id, 'receipt', 3);
  });
  get('Resume archive').click();
  expect(runtime.resumeArchive).toHaveBeenCalledWith(definition.id, 'receipt', 3);
  expect(center.querySelector('.abyss-rule-recovery')).toBeNull();
  get(`Enable ${definition.name}`).dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
  );
  expect(store.state.rules[0]?.enabled).toBe(false);
  get(definition.name).click();
  const group = get('Rule group') as HTMLButtonElement;
  expect(group.textContent).toBe('Ungrouped');
  expect(group.value).toBe('');
  pickRuleValue(center, 'Rule group', 'present');
  expect(store.state.rules[0]?.definition.groupId).toBe('present');
  get('Back to rules').click();
  expect(get(definition.name).closest('section')?.querySelector('h3')?.textContent).toBe(
    'Existing',
  );
  get(`Delete ${definition.name}`).click();
  expect(store.state.rules.map((r) => r.definition.id)).toEqual([ruleExamples[1]?.id]);
  surface.dispose();
});
it('shows pending archive inspection and requires the explicit resume control', async () => {
  const { store, rule, center, get, runtime, surface } = await harness();
  await store.setEnabled(rule.id, 1, true);
  await store.beginArchive(rule.id, 2, {
    source: 'Inbox.md',
    line: 9,
    destination: 'Archive.md',
    token: 'receipt',
  });
  expect(center.textContent).toContain('Inbox.md');
  expect(center.textContent).toContain('Archive.md');
  get('Run all rules').click();
  expect(runtime.resumeArchive).not.toHaveBeenCalled();
  get('Resume archive').click();
  expect(runtime.resumeArchive).toHaveBeenCalledWith(rule.id, 'receipt', 2);
  surface.dispose();
});
it('provides local provider configuration and keeps the Send menu reachable with an empty composer', async () => {
  const { get, right, configure, surface } = await harness();
  get('Chat', right).click();
  get('Connect provider', right).click();
  expect(configure).toHaveBeenCalledOnce();
  expect((get('Send', right) as HTMLButtonElement).disabled).toBe(false);
  surface.dispose();
});

it('highlights only the link and changes the two matches without marking intervening Markdown', async () => {
  const { renderRuleComparison } = await import('../src/panels/rules/ruleComparison');
  const { previewRule } = await import('../src/rules/rulePreview');
  const { runRuleWork } = await import('../src/rules/ruleWork');
  const options = {
    statuses: exampleRuleStatuses,
    today: '2026-07-14',
    compute: async (
      mode: Parameters<typeof runRuleWork>[0],
      input: Parameters<typeof runRuleWork>[1],
    ) => runRuleWork(mode, input),
  };
  const linked = expectDefined(ruleExamples[7]);
  const host = freshContainer();
  renderRuleComparison(
    host,
    linked,
    await previewRule(linked, options, new AbortController().signal),
  );
  expect(host.querySelector('[data-side="before"] mark')?.textContent).toContain('[[Research/');
  const edited = await previewRule(linked, options, new AbortController().signal, {
    task: {
      title: 'No title link',
      description:
        '[paper](Research/Release%20brief.md#Methods) and [[Release brief|draft]] and [[Research/Release%20brief.md|literal]]',
    },
  });
  host.empty();
  renderRuleComparison(host, linked, edited);
  expect(
    Array.from(host.querySelectorAll('[data-side="before"] mark'), (m) => m.textContent),
  ).toEqual(['[paper](Research/Release%20brief.md#Methods)', '[[Release brief|draft]]']);
  const rule = {
    ...expectDefined(ruleExamples[10]),
    when: {
      kind: 'group',
      id: 'w',
      match: 'all',
      children: [{ id: 'p', kind: 'predicate', field: 'comment', op: 'contains', value: 'ticket' }],
    },
    then: [{ id: 'r', kind: 'replace', conditionId: 'p', value: 'issue' }],
  } as const;
  const preview = await previewRule(rule, options, new AbortController().signal, {
    task: { comment: 'First ticket **between** second ticket.' },
  });
  host.empty();
  renderRuleComparison(host, rule, preview);
  const marks = Array.from(host.querySelectorAll('[data-side="after"] ins'), (m) => m.textContent);
  expect(marks).toEqual(['issue', 'issue']);
  expect(
    Array.from(host.querySelectorAll('[data-side="before"] del'), (m) => m.textContent),
  ).toEqual(['ticket', 'ticket']);
  const withGap = { ...rule, then: [{ ...rule.then[0], value: 'abc - def' }] };
  const repeated = await previewRule(withGap, options, new AbortController().signal, {
    task: { comment: 'ticket - ticket' },
  });
  host.empty();
  renderRuleComparison(host, withGap, repeated);
  expect(
    Array.from(host.querySelectorAll('[data-side="after"] ins'), (m) => m.textContent),
  ).toEqual(['abc - def', 'abc - def']);
});

async function mountRulesPanel(services: RulesPanelServices) {
  const app = await createAppWithFiles({ 'Tasks.md': '- [ ] Example\n' });
  const settings = structuredClone(DEFAULT_SETTINGS),
    tasks = configuredTaskApplication(app, settings, { authority: true });
  await tasks.index.initialize();
  const tags = new TagManager(app, settings, async () => {}, {
    check: () => 'ready',
    apply: async (_change, live) => {
      live();
    },
  });
  const leaf = new (WorkspaceLeaf as unknown as { new (app: App): WorkspaceLeaf })(app);
  const view = new PanelView(
    leaf,
    settings,
    tags,
    tasks.index,
    tasks.tasks,
    tasks.statusRegistry,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    services,
  );
  const by = (label: string) => ruleControl(view.contentEl, label);
  await view.onOpen();
  return { app, view, by };
}

function showGeometry(element: HTMLElement): void {
  const bounds = new DOMRect(0, 0, 800, 600);
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(bounds);
  vi.spyOn(element, 'getClientRects').mockReturnValue(
    Object.assign([bounds], { item: () => bounds }),
  );
}

async function presentRulesPanel() {
  const { services, surface } = await harness();
  surface.dispose();
  const { app, view, by } = await mountRulesPanel(services);
  const leaf = { active: true };
  const lookup = vi
    .spyOn(app.workspace, 'getActiveViewOfType')
    .mockImplementation((type) => (type === PanelView && leaf.active ? view : null));
  showGeometry(view.containerEl);
  showGeometry(view.contentEl);
  document.body.append(view.containerEl);
  const close = async (): Promise<void> => {
    await view.onClose();
    view.containerEl.remove();
    lookup.mockRestore();
  };
  return { view, by, leaf, close };
}

it('keeps panel shortcuts inside open rule popovers and restores the trigger on Escape', async () => {
  const { view, by, close } = await presentRulesPanel();
  const key = (target: HTMLElement, key: string, code: string): KeyboardEvent => {
    const event = new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
  };
  try {
    by('Tasks').click();
    view.contentEl.tabIndex = -1;
    view.contentEl.focus();
    expect(key(view.contentEl, 'r', 'KeyR').defaultPrevented).toBe(true);
    by('New').click();
    for (const label of ['Group issue', 'Rule group', 'Change rule icon', 'Add condition']) {
      const trigger = by(label);
      trigger.click();
      const popup = expectDefined(
        view.contentEl.querySelector<HTMLElement>('.abyss-popover[role="dialog"]'),
      );
      popup.focus();
      expect(key(popup, 'r', 'KeyR').defaultPrevented).toBe(false);
      expect(key(popup, 't', 'KeyT').defaultPrevented).toBe(false);
      expect(popup.isConnected).toBe(true);
      expect(key(popup, 'Escape', 'Escape').defaultPrevented).toBe(true);
      expect(popup.isConnected).toBe(false);
      expect(document.activeElement).toBe(trigger);
    }
    view.contentEl.focus();
    expect(key(view.contentEl, 't', 'KeyT').defaultPrevented).toBe(true);
    expect(view.contentEl.querySelector('.abyss-rule-surface')).toBeNull();
    expect(key(view.contentEl, 'r', 'KeyR').defaultPrevented).toBe(true);
    expect(by('Rule name')).toBeDefined();
  } finally {
    await close();
  }
});

it.each(['Group issue', 'Change rule icon'])(
  'keeps the %s popover above the mobile navigation on window resize without ResizeObserver',
  async (label) => {
    const { by, close } = await presentRulesPanel();
    try {
      by('Rules').click();
      by('New').click();
      const trigger = by(label);
      const panel = expectDefined(trigger.closest<HTMLElement>('.abyss-panel-view'));
      const visible = expectDefined(trigger.closest<HTMLElement>('.abyss-rule-surface'));
      vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 768));
      vi.spyOn(visible, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 680));
      vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 630, 32, 32));
      vi.stubGlobal('ResizeObserver', undefined);
      trigger.click();
      const popup = expectDefined(
        panel.querySelector<HTMLElement>('.abyss-popover[role="dialog"]'),
      );
      vi.spyOn(popup, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 160, 80));
      window.dispatchEvent(new Event('resize'));
      expect(popup.parentElement).toBe(panel);
      expect(popup.dataset['side']).toBe('above');
    } finally {
      await close();
    }
  },
);

it('resizes the open icon picker when the phone keyboard shrinks only the rules surface', async () => {
  const { by, close } = await presentRulesPanel();
  try {
    by('Rules').click();
    by('New').click();
    const trigger = by('Change rule icon');
    const visible = expectDefined(trigger.closest<HTMLElement>('.abyss-rule-surface'));
    let bottom = 686;
    const bounds = vi
      .spyOn(visible, 'getBoundingClientRect')
      .mockImplementation(() => new DOMRect(0, 0, 343, bottom));
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new DOMRect(16, 189, 32, 32));
    const resources = recordVirtualSurfaceResources();
    trigger.click();
    const picker = expectDefined(document.querySelector<HTMLElement>('.abyss-rule-icon-picker'));
    const height = () => picker.style.getPropertyValue('--abyss-pop-height');
    expect(height()).toBe('453px');

    const [observer] = resources.observers;
    const resize = () => {
      if (observer !== undefined) resources.callbacks[0]?.([], observer);
    };
    bottom = 475;
    resize();
    expect(height()).toBe('242px');
    expect(resources.observed.has(visible)).toBe(true);

    trigger.click();
    expect(resources.observed.has(visible)).toBe(false);
    expect(resources.observers.size).toBe(0);
    bounds.mockClear();
    bottom = 686;
    resize();
    expect(bounds).not.toHaveBeenCalled();
    expect(height()).toBe('242px');
  } finally {
    await close();
  }
});

it('dismisses only the active leaf’s top Rules popup on Android Back and lets the next press reach Obsidian', async () => {
  const android = vi.spyOn(Platform, 'isAndroidApp', 'get').mockReturnValue(true);
  const { by, leaf, close } = await presentRulesPanel();
  const modal = createDiv({ cls: 'modal-container' });
  showGeometry(modal);
  const hostBack = vi.fn();
  const removeListener = vi.spyOn(window, 'removeEventListener');
  document.addEventListener('backbutton', hostBack);
  const handled = (): boolean => {
    hostBack.mockClear();
    document.dispatchEvent(new Event('backbutton', { bubbles: false, cancelable: false }));
    return hostBack.mock.calls.length === 0;
  };
  try {
    by('Rules').click();
    by('New').click();
    const issue = by('Group issue');
    issue.click();
    leaf.active = false;
    expect(handled()).toBe(false);
    leaf.active = true;
    document.body.append(modal);
    expect(handled()).toBe(false);
    expect(issue.getAttribute('aria-expanded')).toBe('true');
    modal.remove();
    expect(handled()).toBe(true);
    expect(document.activeElement).toBe(issue);
    expect(handled()).toBe(false);
    for (const label of ['Rule group', 'Change rule icon', 'Add condition']) {
      const control = by(label);
      control.click();
      expect(handled()).toBe(true);
      expect(control.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(control);
    }
    by('Tasks').click();
    expect(handled()).toBe(false);
  } finally {
    modal.remove();
    await close();
    document.removeEventListener('backbutton', hostBack);
    android.mockRestore();
  }
  expect(removeListener).toHaveBeenCalledWith('backbutton', expect.any(Function), true);
  removeListener.mockRestore();
});

it.each(['resolved', 'rejected'] as const)(
  'keeps the active preview while the same rule is computed and ignores a late %s result after switching rules',
  async (late) => {
    const h = await harness();
    const other = expectDefined(ruleExamples[1]);
    const preview = vi.spyOn(h.services, 'preview');
    const earlier = deferred<void>();
    const latest = deferred<RulePreview>();
    const result: RulePreview = {
      evaluation: { matched: false, evidence: [], intents: [], skipped: [] },
      before: [],
      after: [],
      stable: true,
    };
    try {
      await h.store.addRule(other);
      h.get(h.rule.name).click();
      const sample = expectDefined(h.right.querySelector('.abyss-rule-preview > [aria-live]'));
      await vi.waitFor(() => {
        expect(sample.textContent).toContain('The sample needs no changes.');
      });
      const rendered = [...sample.childNodes];
      preview.mockClear();
      const entry = expectDefined(h.store.state.rules[0]);
      const renamed = await h.store.editRule(
        { ...entry.definition, name: 'New display name', description: 'Updated description' },
        entry.revision,
      );
      await h.store.putGroup(
        { id: 'preview-group', name: 'Preview group' },
        { ruleId: renamed.definition.id, revision: renamed.revision },
      );
      expect(preview).not.toHaveBeenCalled();
      const grouped = expectDefined(h.store.state.rules[0]);
      preview.mockImplementationOnce(async () => {
        await earlier.promise;
        if (late === 'rejected') throw Error('Stale preview');
        return result;
      });
      await h.store.editRule({ ...grouped.definition, then: other.then }, grouped.revision);
      expect(sample.getAttribute('aria-busy')).toBe('true');
      expect(rendered.every((node) => sample.contains(node))).toBe(true);
      const previousSignal = expectDefined(preview.mock.lastCall)[1];
      h.get('Back to rules').click();
      expect(previousSignal.aborted).toBe(true);
      expect(sample.textContent).toBe('Open a rule to preview its changes.');
      expect(sample.getAttribute('aria-busy')).toBe('false');
      h.get('Cards').click();
      expect(sample.textContent).toBe('Open a rule to preview its changes.');
      preview.mockImplementationOnce(() => latest.promise);
      h.get(other.name).click();
      expect(previousSignal.aborted).toBe(true);
      expect(sample.textContent).toBe('');
      expect(sample.getAttribute('aria-busy')).toBe('true');
      earlier.resolve();
      await flushMicrotasks();
      expect(sample.textContent).toBe('');
      expect(sample.getAttribute('aria-busy')).toBe('true');
      latest.resolve(result);
      await vi.waitFor(() => {
        expect(sample.textContent).toContain('The sample does not satisfy this rule.');
        expect(sample.getAttribute('aria-busy')).toBe('false');
      });
    } finally {
      h.surface.dispose();
    }
  },
);

it.each(['Task preview', 'the rule'] as const)(
  'retries a failed sample when reopening %s without changing its conditions',
  async (reopen) => {
    const h = await harness();
    const preview = vi
      .spyOn(h.services, 'preview')
      .mockRejectedValueOnce(Error('Preview timed out'));
    try {
      h.get(h.rule.name).click();
      const sample = expectDefined(h.right.querySelector('.abyss-rule-preview > [aria-live]'));
      await vi.waitFor(() => {
        expect(sample.textContent).toContain('Preview timed out');
      });
      h.runtime.notify();
      expect(preview).toHaveBeenCalledTimes(1);
      if (reopen === 'Task preview') {
        h.get('Chat', h.right).click();
        h.get('Task preview', h.right).click();
      } else {
        h.get('Back to rules').click();
        h.get(h.rule.name).click();
      }
      await vi.waitFor(() => {
        expect(sample.textContent).toContain('The sample needs no changes.');
      });
      expect(preview).toHaveBeenCalledTimes(2);
    } finally {
      h.surface.dispose();
    }
  },
);

it('reconstructs the open rule when returning via the native rail and keeps task details out of its inspector', async () => {
  const { services, surface, store, rule, chatState, attach, send } = await harness();
  const other = expectDefined(ruleExamples[1]);
  await store.addRule(other);
  chatState.available = true;
  surface.dispose();
  const { view, by } = await mountRulesPanel(services);
  try {
    by('Rules').click();
    by(rule.name).click();
    by('Chat').click();
    expect(view.contentEl.querySelector('.abyss-right .abyss-rule-chat')).not.toBeNull();
    by('Remove rule from context').click();
    attach.mockClear();
    by('Tasks').click();
    expect(view.contentEl.querySelector('.abyss-rule-chat')).toBeNull();
    by('Rules').click();
    expect((by('Rule name') as HTMLInputElement).value).toBe(rule.name);
    expect(by('Chat').getAttribute('aria-pressed')).toBe('true');
    expect(attach).not.toHaveBeenCalledWith(rule.id);
    expect(by('Attach current rule')).toBeDefined();
    const prompt = by('Message') as HTMLTextAreaElement;
    prompt.value = 'Create a new rule';
    prompt.dispatchEvent(new Event('input'));
    by('Send').click();
    expect(send).toHaveBeenCalledWith('Create a new rule');
    expect(chatState.ruleId).toBeUndefined();
    by('Back to rules').click();
    by(other.name).click();
    expect(chatState.ruleId).toBe(other.id);
    expect(by('Remove rule from context')).toBeDefined();
  } finally {
    await view.onClose();
  }
});
it('uses a keyboard-operable native toggle and rolls it back when an invalid draft cannot be enabled', async () => {
  const { get, surface, store } = await harness();
  get('New').click();
  const control = get('Enable rule');
  expect(control.tagName).toBe('DIV');
  control.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
  expect(control.getAttribute('aria-checked')).toBe('false');
  expect(store.state.rules.find((entry) => entry.definition.id === 'fresh')?.enabled).toBe(false);
  surface.dispose();
});
it('keeps storage recovery in the header popover while preserving an unsaved input', async () => {
  const write = vi.fn(async () => {});
  const { get, surface, rule, store, center } = await harness(write);
  document.body.append(center);
  try {
    get(rule.name).click();
    write.mockRejectedValueOnce(Error('write failed'));
    const name = get('Rule name') as HTMLInputElement;
    name.value = 'Retry me';
    name.dispatchEvent(new Event('input'));
    await vi.waitFor(() => {
      expect(store.state.error).toBe('write failed');
    });
    const indicator = get('Rule notices');
    expect(indicator.hidden).toBe(false);
    expect(center.querySelector('.abyss-rule-body [role="alert"]')).toBeNull();
    indicator.click();
    const popup = expectDefined(
      document.body.querySelector<HTMLElement>('.abyss-rule-issue-popover'),
    );
    expect(popup.textContent).toContain('write failed');
    get('Retry', popup).click();
    await vi.waitFor(() => {
      expect(store.state.saved).toBe(true);
    });
    expect(indicator.hidden).toBe(true);
    expect(get('Rule name')).toBe(name);
  } finally {
    surface.dispose();
    center.remove();
  }
});
it('keeps current rule diagnostics in an anchored explanation without displacing focused fields', async () => {
  const { rule, runtime, get, center, surface } = await harness();
  document.body.append(center);
  try {
    get(rule.name).click();
    const name = get('Rule name');
    name.focus();
    runtime.status.report.issues.push({ ruleId: rule.id, message: 'Conflicting due dates.' });
    runtime.notify();
    expect(document.activeElement).toBe(name);
    expect(
      center
        .querySelector('.abyss-rule-surface')
        ?.firstElementChild?.matches('.abyss-center-header'),
    ).toBe(true);
    expect(document.querySelector('.abyss-rule-issue-popover')).toBeNull();
    expect(get('Rule notices').hidden).toBe(true);
    get('Rule issue').click();
    expect(document.querySelector('.abyss-rule-issue-popover')?.textContent).toContain(
      'Conflicting due dates.',
    );
  } finally {
    surface.dispose();
    center.remove();
  }
});
it('updates warnings, status choices and previews when the configured statuses change', async () => {
  const { get, runtime, services, store, surface, center } = await harness();
  document.body.append(center);
  const rule = expectDefined(ruleExamples[2]);
  const statuses = vi.spyOn(services, 'statuses');
  const preview = vi.spyOn(services, 'preview');
  try {
    await store.addRule(rule);
    const indicator = () =>
      center.querySelector(`article[data-rule-id="${rule.id}"] .abyss-rule-issue-button`);
    expect(indicator()).toBeNull();
    statuses.mockReturnValue(exampleRuleStatuses.filter((s) => s.symbol !== '/'));
    runtime.notify('semantics');
    expect(indicator()).not.toBeNull();
    get(rule.name).click();
    expect(get('Condition value').getAttribute('aria-invalid')).toBe('true');
    const renamed = exampleRuleStatuses.map((s) =>
      s.symbol === '/' ? { ...s, name: 'Under way' } : s,
    );
    statuses.mockReturnValue(renamed);
    runtime.notify('semantics');
    const value = get('Condition value');
    expect(value.hasAttribute('aria-invalid')).toBe(false);
    expect(value.textContent).toContain('Under way');
    expect(preview).toHaveBeenCalledTimes(1);
    value.focus();
    statuses.mockReturnValue(
      renamed.map((s) => (s.symbol === '/' ? { ...s, name: 'Working' } : s)),
    );
    runtime.notify('semantics');
    expect(get('Condition value').textContent).toContain('Working');
    expect(document.activeElement).toBe(get('Condition value'));
    expect(preview).toHaveBeenCalledTimes(2);
    runtime.notify('semantics');
    expect(preview).toHaveBeenCalledTimes(2);
    get('Back to rules').click();
    expect(indicator()).toBeNull();
  } finally {
    statuses.mockRestore();
    preview.mockRestore();
    surface.dispose();
    center.remove();
  }
});

it('shows a disabled draft’s dry run warning on the exact action while the task list stays collapsed', async () => {
  const { get, services, store, surface, center, rule } = await harness();
  document.body.append(center);
  const action = expectDefined(rule.then[0]);
  const other = expectDefined(ruleExamples[1]);
  const message = 'Add a due date to each active blocker.';
  const preview = vi.spyOn(services.runtime, 'previewVault').mockResolvedValue({
    matches: [],
    changes: [],
    issues: [message],
    diagnostics: [{ ruleId: rule.id, nodeId: action.id, message }],
  });
  try {
    await store.addRule(other);
    get(rule.name).click();
    const row = () =>
      expectDefined(center.querySelector<HTMLElement>(`[data-rule-node="${action.id}"]`));
    await vi.waitFor(() => {
      expect(row().querySelector('.abyss-rule-issue-button')).not.toBeNull();
    });
    expect(center.querySelector<HTMLDetailsElement>('.abyss-rule-dry-run')?.open).toBe(false);
    get('Action issue', row()).click();
    expect(document.querySelector('.abyss-rule-issue-popover')?.textContent).toBe(message);
    expect(get('Action', row()).hasAttribute('aria-invalid')).toBe(false);
    expect(get('Rule notices').hidden).toBe(true);
    get('Back to rules').click();
    preview.mockResolvedValue({ matches: [], changes: [], issues: [] });
    get(other.name).click();
    expect(
      center.querySelector('.abyss-rule-body .abyss-rule-issue-button:not([hidden])'),
    ).toBeNull();
    expect(document.querySelector('.abyss-rule-issue-popover')).toBeNull();
  } finally {
    surface.dispose();
    center.remove();
  }
});

it('locates a runtime warning in its rule and action without marking valid inputs as invalid', async () => {
  const { rule, runtime, get, center, surface, store } = await harness();
  document.body.append(center);
  const target = {
    ...rule,
    id: 'target',
    name: 'Plan from blockers',
    then: [
      { id: 'tag', kind: 'addTag', value: '#plan' },
      {
        id: 'start',
        kind: 'setDate',
        field: 'start',
        source: { source: 'latestBlockerDue' },
        mode: 'set',
      },
    ],
  } as const;
  const message = 'Add a due date to the blocking task.';
  try {
    const saved = await store.addRule(target);
    runtime.status.report.issues.push({
      ruleId: target.id,
      nodeId: 'start',
      revision: saved.revision,
      message,
    });
    runtime.notify();
    expect(get('Rule notices').hidden).toBe(true);
    expect(
      center.querySelector('[data-rule-id="target"] .abyss-rule-issue-button:not([hidden])'),
    ).toBeTruthy();
    expect(
      center
        .querySelector('.abyss-rule-row .abyss-rule-issue-button:not([hidden])')
        ?.closest('article')?.dataset['ruleId'],
    ).toBe(target.id);
    get('Cards').click();
    expect(center.querySelectorAll('article .abyss-rule-issue-button:not([hidden])')).toHaveLength(
      1,
    );
    const indicator = expectDefined(
      center.querySelector<HTMLButtonElement>(
        '[data-rule-id="target"] .abyss-rule-issue-button:not([hidden])',
      ),
    );
    indicator.click();
    const row = expectDefined(center.querySelector<HTMLElement>('[data-rule-node="start"]'));
    const action = get('Action', row);
    expect(row.querySelector('[aria-expanded="true"]')?.getAttribute('aria-controls')).toBe(
      document.activeElement?.id,
    );
    expect(document.querySelector('.abyss-rule-issue-popover')?.textContent).toBe(message);
    expect(action.hasAttribute('aria-invalid')).toBe(false);
    expect(action.getAttribute('aria-describedby')).toBeTruthy();
    expect(
      center.querySelector('[data-rule-node="tag"] .abyss-rule-issue-button:not([hidden])'),
    ).toBeNull();
    expect(get('Rule notices').hidden).toBe(true);

    const latest = expectDefined(store.state.rules.find((e) => e.definition.id === target.id));
    await store.editRule({ ...target, then: [target.then[1], target.then[0]] }, latest.revision);
    expect(
      center.querySelector('.abyss-rule-body .abyss-rule-issue-button:not([hidden])'),
    ).toBeNull();
    expect(document.querySelector('.abyss-rule-issue-popover')).toBeNull();

    get('Back to rules').click();
    expect(center.querySelector('article .abyss-rule-issue-button:not([hidden])')).toBeNull();
    runtime.status.report.issues.splice(0, 1, {
      ruleId: '',
      message: 'A vault file is unavailable.',
    });
    runtime.notify();
    expect(get('Rule notices').hidden).toBe(false);
    get(rule.name).click();
    expect(
      center.querySelector('.abyss-rule-body .abyss-rule-issue-button:not([hidden])'),
    ).toBeNull();
  } finally {
    surface.dispose();
    center.remove();
  }
});

it('pins concurrent runtime warnings to a nested When condition and its own Then action', async () => {
  const { get, center, surface, store, rule, runtime } = await harness();
  document.body.append(center);
  try {
    const entry = await store.addRule({
      ...rule,
      id: 'release',
      name: 'Release window',
      when: {
        ...rule.when,
        children: [
          {
            id: 'family',
            kind: 'related',
            relation: 'children',
            quantifier: 'any',
            where: {
              id: 'block-check',
              kind: 'predicate',
              field: 'blocking',
              op: 'equals',
              value: 'blocked',
            },
          },
        ],
      },
    });
    const first = expectDefined(entry.definition.then[0]);
    const reason = { ruleId: 'release', revision: entry.revision };
    runtime.status.report.issues.push(
      { ...reason, nodeId: 'block-check', message: 'Give each blocker a unique ID.' },
      { ...reason, nodeId: first.id, message: 'Review the affected task.' },
      { ruleId: rule.id, message: 'A different rule stopped.' },
    );
    runtime.notify();
    get('Release window').click();
    const nodes = [
      ...center.querySelectorAll('.abyss-rule-body .abyss-rule-issue-button:not([hidden])'),
    ];
    expect(
      nodes.map((n) => n.closest<HTMLElement>('[data-rule-node]')?.dataset['ruleNode']),
    ).toEqual(['block-check', first.id]);
    get(
      'Condition issue',
      expectDefined(center.querySelector<HTMLElement>('[data-rule-node="block-check"]')),
    ).click();
    expect(document.querySelector('.abyss-rule-issue-popover')?.textContent).toBe(
      'Give each blocker a unique ID.',
    );
    runtime.status.report.issues.splice(0, 1);
    runtime.notify();
    expect(document.querySelector('.abyss-rule-issue-popover')).toBeNull();
    expect(
      center.querySelectorAll('.abyss-rule-body .abyss-rule-issue-button:not([hidden])'),
    ).toHaveLength(1);
  } finally {
    surface.dispose();
    center.remove();
  }
});

it('links an unfinished saved rule to its first invalid clause', async () => {
  const { get, center, surface } = await harness();
  document.body.append(center);
  try {
    get('New').click();
    get('Back to rules').click();
    expect(get('Rule notices').hidden).toBe(true);
    expectDefined(
      center.querySelector<HTMLButtonElement>(
        '[data-rule-id="fresh"] .abyss-rule-issue-button:not([hidden])',
      ),
    ).click();
    expect(center.querySelector('.abyss-rule-body [aria-expanded="true"]')).toBeTruthy();
    expect(document.querySelector('.abyss-rule-issue-popover')?.textContent).toMatch(
      /condition|action/iu,
    );
  } finally {
    surface.dispose();
    center.remove();
  }
});

it('opens a group-only warning beside the group chooser from the library', async () => {
  const { get, center, surface, store, rule } = await harness();
  document.body.append(center);
  try {
    await store.addRule({ ...rule, id: 'group-issue', groupId: ' ' });
    expectDefined(
      center.querySelector<HTMLButtonElement>(
        '[data-rule-id="group-issue"] .abyss-rule-issue-button:not([hidden])',
      ),
    ).click();
    expect(get('Rule group issue').getAttribute('aria-expanded')).toBe('true');
    expect(get('Rule notices').hidden).toBe(true);
    expect(document.querySelector('.abyss-rule-issue-popover')?.textContent).toBe(
      'Choose a valid group.',
    );
  } finally {
    surface.dispose();
    center.remove();
  }
});

it('keeps named automation notes below the preview without a hover tooltip', async () => {
  const { get, right, rule, surface } = await harness();
  const notes = () => expectDefined(right.querySelector<HTMLElement>('.abyss-rule-preview ul'));
  try {
    const footer = notes();
    const lines = [...footer.querySelectorAll('li')];
    expect(footer.closest('[aria-label],[title]')).toBeNull();
    expect(footer.querySelector('[aria-label],[title]')).toBeNull();
    const nameId = expectDefined(footer.getAttribute('aria-labelledby'));
    expect(right.querySelector(`[id="${nameId}"]`)?.textContent).toBe('How rules run');
    expect(lines).toHaveLength(3);
    expect(lines.every((line) => line.querySelector('[aria-hidden="true"]') !== null)).toBe(true);
    expect(footer.textContent).toMatch(/startup/iu);
    expect(footer.textContent).toMatch(/order/iu);
    expect(footer.textContent).toMatch(/dry run/iu);
    expect(footer.textContent).not.toMatch(/[:—–-]/u);
    expect(footer.closest('[aria-live]')).toBeNull();
    get(rule.name).click();
    await vi.waitFor(() => {
      expect(right.querySelector('[aria-live]')?.getAttribute('aria-busy')).toBe('false');
    });
    expect(notes()).toBe(footer);
    expect(footer.parentElement?.lastElementChild).toBe(footer);
    get('Chat', right).click();
    expect(footer.closest('[hidden]')).toBeTruthy();
    expect(right.querySelector('.abyss-rule-chat .abyss-rule-notes')).toBeNull();
    get('Task preview', right).click();
    get('Back to rules').click();
    expect(notes()).toBe(footer);
  } finally {
    surface.dispose();
  }
});

it('changes just the named rule icon from a filtered list, card and editor, including the chat attachment', async () => {
  const { store, rule, center, right, get, surface } = await harness();
  document.body.append(center);
  addIcon('lucide-book-open', '<path />');
  addIcon('lucide-star', '<path />');
  const rowIcon = () => get(`Change icon for ${rule.name}`);
  const picker = () =>
    expectDefined(document.querySelector<HTMLElement>('.abyss-rule-picker[role="dialog"]'));
  try {
    expect(rowIcon().dataset['icon']).toBe('workflow');
    await store.putGroup(
      { id: 'release', name: 'Release' },
      { ruleId: rule.id, revision: expectDefined(store.state.rules[0]).revision },
    );
    const sibling = expectDefined(ruleExamples[1]);
    await store.addRule({ ...sibling, groupId: 'release' });
    await store.setEnabled(rule.id, expectDefined(store.state.rules[0]).revision, true);
    expect(center.querySelector('.abyss-rule-heading h3')?.previousElementSibling).toBeNull();
    pickRuleValue(center, 'Group filter', 'release');
    rowIcon().click();
    const search = ruleControl<HTMLInputElement>(picker(), 'Search icons');
    expect(document.activeElement).toBe(search);
    search.value = 'book-open';
    search.dispatchEvent(new Event('input'));
    ruleControl(picker(), 'Select icon book-open').click();
    expect(surface.state.editing).toBe(false);
    expect(rowIcon().dataset['icon']).toBe('book-open');
    expect(store.state.rules[0]?.enabled).toBe(true);
    expect(document.activeElement).toBe(rowIcon());
    expect(get(`Change icon for ${sibling.name}`).dataset['icon']).toBe('workflow');
    get('Cards').click();
    expect(rowIcon().dataset['icon']).toBe('book-open');
    rowIcon().click();
    expect(ruleControl(picker(), 'Select icon book-open').ariaPressed).toBe('true');
    ruleControl(picker(), 'Select icon star').click();
    expect(rowIcon().dataset['icon']).toBe('star');
    expect(center.querySelector('.abyss-rule-heading h3')?.previousElementSibling).toBeNull();
    get(rule.name).click();
    const trigger = get('Change rule icon');
    expect(get('Rule name').previousElementSibling).toBe(trigger);
    expect(trigger.dataset['icon']).toBe('star');
    expect(get('Rule group').querySelector('.abyss-rule-choice-icon')).toBeNull();
    get('Chat', right).click();
    const chipIcon = () =>
      right.querySelector<HTMLElement>('.abyss-filter-chip [data-icon]')?.dataset['icon'];
    expect(chipIcon()).toBe('star');
    trigger.click();
    ruleControl(picker(), 'Clear icon').click();
    expect(chipIcon()).toBe('workflow');
    expect(get('Enable rule').getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(trigger);
    expect(store.state.rules[0]?.definition).not.toHaveProperty('icon');
    get('Back to rules').click();
    expect(rowIcon().dataset['icon']).toBe('workflow');
  } finally {
    surface.dispose();
    center.remove();
  }
});

it('preserves the other editor’s paused draft and lease when its icon changes in the library', async () => {
  const { store, rule, get, surface } = await harness();
  addIcon('lucide-star', '<path />');
  try {
    const owner = Symbol('other editor');
    const enabled = await store.setEnabled(
      rule.id,
      expectDefined(store.state.rules[0]).revision,
      true,
    );
    await store.editRule(
      { ...rule, then: [{ id: 'rank', kind: 'setPriority', value: 'A' }] },
      enabled.revision,
      owner,
    );
    get(`Change icon for ${rule.name}`).click();
    ruleControl(document, 'Select icon star').click();
    expect(store.state.rules[0]).toMatchObject({
      enabled: false,
      definition: { icon: 'star', then: [{ id: 'rank' }] },
    });
    await store.finishEditing(rule.id, owner);
    expect(store.state.rules[0]?.enabled).toBe(true);
  } finally {
    surface.dispose();
  }
});

it('keeps an explicitly detached rule out of chat after visiting the library', async () => {
  const h = await harness();
  const other = expectDefined(ruleExamples[1]);
  await h.store.addRule(other);
  h.get(h.rule.name).click();
  h.get('Chat', h.right).click();
  h.get('Remove rule from context', h.right).click();
  h.chatState.busy = true;
  h.attach.mockClear();
  h.get('Back to rules').click();
  expect(h.attach).toHaveBeenCalledWith(undefined);
  expect(h.reset).not.toHaveBeenCalled();
  h.get(h.rule.name).click();
  expect(h.chatState.ruleId).toBeUndefined();
  expect(h.surface.state.detachedRuleId).toBe(h.rule.id);
  h.get('Back to rules').click();
  h.get(other.name).click();
  expect(h.chatState.ruleId).toBe(other.id);
  expect(h.surface.state.detachedRuleId).toBeUndefined();
  h.surface.dispose();
});

it('keeps unsent text when choosing rules or removing their context', async () => {
  const h = await harness();
  h.chatState.available = true;
  h.get('Chat', h.right).click();
  const input = h.get('Message', h.right) as HTMLTextAreaElement;
  input.value = 'What if the due date changes?';
  input.dispatchEvent(new Event('input'));
  h.get(h.rule.name).click();
  expect(input.value).toBe('What if the due date changes?');
  h.get('Remove rule from context', h.right).click();
  expect(h.detach).toHaveBeenCalledOnce();
  expect(input.value).toBe('What if the due date changes?');
  h.get('Back to rules').click();
  expect(h.chatState.draft).toBe(input.value);
  h.surface.dispose();
});
it('shows a pending response and lets the user stop it from the composer', async () => {
  const h = await harness();
  h.chatState.available = true;
  h.get('Chat', h.right).click();
  h.chatState.busy = true;
  h.notifyChat();
  const status = h.right.querySelector('[role="status"]');
  expect(status?.textContent.trim()).toBeTruthy();
  h.get('Stop', h.right).click();
  expect(h.stop).toHaveBeenCalledOnce();
  expect(h.get('Send', h.right)).toBeDefined();
  h.surface.dispose();
});

it('renders assistant emphasis and inline code while keeping the original user message literal', async () => {
  const h = await harness();
  h.get('Chat', h.right).click();
  h.chatState.messages.push(
    { role: 'user', text: 'What does `#ready` mean?' },
    { role: 'assistant', text: 'On **19 December**, add `#ready`. Keep <b>literal</b>.' },
  );
  h.notifyChat();
  const log = h.get('Conversation', h.right);
  expect(log.querySelector('strong')?.textContent).toBe('19 December');
  expect(log.querySelector('code')?.textContent).toBe('#ready');
  expect(log.querySelector('b')).toBeNull();
  expect(log.textContent).toContain('What does `#ready` mean?');
  expect(log.textContent).toContain('Keep <b>literal</b>.');
  h.surface.dispose();
});

it('keeps Task preview and Chat in the compact text switcher and excludes the sample editor', async () => {
  const { get, rule, right, surface } = await harness();
  get(rule.name).click();
  for (const label of ['Task preview', 'Chat']) {
    const button = get(label, right);
    expect(button.closest('.abyss-view-switcher')).not.toBeNull();
    expect(button.hasAttribute('aria-label')).toBe(false);
    button.click();
    expect(button.getAttribute('aria-pressed')).toBe('true');
  }
  expect(right.querySelector('details')).toBeNull();
  expect(right.textContent).not.toContain('Edit sample');
  surface.dispose();
});

it('assigns a new group while saving the modal and exposes it in the same store event', async () => {
  const h = await harness();
  let modalContent: HTMLElement | undefined;
  const opened = vi.spyOn(RuleGroupModal.prototype, 'open').mockImplementation(function (
    this: RuleGroupModal,
  ) {
    this.onOpen();
    modalContent = this.contentEl;
  });
  const seen: Array<[string | undefined, string | undefined]> = [];
  const stop = h.store.subscribe((e) => {
    if (e === 'groups')
      seen.push([h.store.state.groups[0]?.id, h.store.state.rules[0]?.definition.groupId]);
  });
  try {
    h.get(h.rule.name).click();
    pickRuleValue(h.center, 'Rule group', '$new');
    const content = expectDefined<HTMLElement>(modalContent);
    const name = ruleControl<HTMLInputElement>(content, 'Group name');
    name.value = 'Reading list';
    name.dispatchEvent(new Event('input'));
    ruleControl(content, 'Create group').click();
    await vi.waitFor(() => {
      expect(seen).toEqual([['fresh', 'fresh']]);
    });
    expect((h.get('Rule group') as HTMLButtonElement).value).toBe('fresh');
  } finally {
    stop();
    opened.mockRestore();
    h.surface.dispose();
  }
});

it('strikes removed Markdown metadata and underlines inserted metadata while leaving unchanged source intact', async () => {
  const { renderRuleComparison } = await import('../src/panels/rules/ruleComparison');
  const { previewRule } = await import('../src/rules/rulePreview');
  const { runRuleWork } = await import('../src/rules/ruleWork');
  const base = expectDefined(ruleExamples[1]);
  const rule = {
    ...base,
    then: [...base.then, { id: 'remove', kind: 'removeTag', value: '#context/work' } as const],
  };
  const preview = await previewRule(
    rule,
    {
      today: '2026-07-14',
      statuses: exampleRuleStatuses,
      compute: async (mode, input) => runRuleWork(mode, input),
    },
    new AbortController().signal,
  );
  const annotate = (facts: typeof preview.before) =>
    facts.map((fact) => ({ ...fact, dependencyId: 'ref', dependsOn: ['other'] }));
  const host = freshContainer();
  renderRuleComparison(host, rule, {
    ...preview,
    before: annotate(preview.before),
    after: annotate(preview.after),
  });
  const changes = (side: string, tag: string) =>
    [...host.querySelectorAll(`[data-side="${side}"] ${tag}`)].map((e) => e.textContent);
  expect(changes('before', 'del')).toEqual(['#context/work']);
  expect(changes('after', 'ins')).toEqual(['📅 2026-07-17']);
  expect(host.querySelector('[data-side="after"] code')?.textContent).toContain('🆔 ref ⛔ other');
});
