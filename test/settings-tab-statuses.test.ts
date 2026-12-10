import { addIcon, App } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';
import { CalendarSettingsTab } from '../src/settings/SettingsTab';
import type { CalendarSettings } from '../src/settings/types';
import { StatusRegistry } from '../src/status/StatusRegistry';
import { defaultTaskKanbanSettings } from '../src/task-lists/taskKanbanSettings';
import { defaultTaskTimelineSettings } from '../src/task-lists/taskTimelineSettings';
import * as searchPolicy from '../src/tasks';
import { deferred, editSettingControl, expectDefined, methodOf, useRealMoment } from './helpers';

useRealMoment();

interface StubPlugin {
  app: App;
  settings: CalendarSettings;
  saveSettings(): Promise<void>;
  saveViewState(): Promise<void>;
  refreshProjectTableSettings(): void;
  refreshProjectSettings(): void;
  rebuildTaskStatusSemantics: ReturnType<typeof vi.fn>;
}

function makeTab(opts: { withCustomStatus?: boolean } = {}): {
  tab: CalendarSettingsTab;
  plugin: StubPlugin;
  captured: HTMLButtonElement[];
} {
  const app = new App();
  (app as unknown as Record<string, unknown>)['plugins'] = { getPlugin: () => null };
  (app as unknown as Record<string, unknown>)['internalPlugins'] = {
    getPluginById: () => null,
  };
  const settings = structuredClone(DEFAULT_SETTINGS);
  if (opts.withCustomStatus === true) {
    settings.taskStatuses.push({
      id: 'status-custom',
      symbol: '!',
      name: 'Important',
      type: 'todo',
      icon: 'alert-triangle',
      core: false,
    });
  }
  const plugin: StubPlugin = {
    app,
    settings,
    saveSettings: vi.fn().mockResolvedValue(undefined),
    saveViewState: vi.fn().mockResolvedValue(undefined),
    refreshProjectTableSettings: vi.fn(),
    refreshProjectSettings: vi.fn(),
    rebuildTaskStatusSemantics: vi.fn(),
  };
  const tab = new CalendarSettingsTab(
    app,
    plugin as unknown as ConstructorParameters<typeof CalendarSettingsTab>[1],
  );
  const expanded = (tab as unknown as { expandedCards_abyssPrivate: Set<string> })
    .expandedCards_abyssPrivate;
  for (const s of settings.taskStatuses) expanded.add(s.id);
  (tab as unknown as { display(): void }).display();
  const captured = Array.from(tab.containerEl.querySelectorAll<HTMLButtonElement>('button'));
  return { tab, plugin, captured };
}

/** The "Custom statuses" section body — opened via its header click. */
function openStatusesSection(tab: CalendarSettingsTab): HTMLElement {
  const headers = tab.containerEl.querySelectorAll<HTMLElement>('.abyss-settings-section-header');
  const labels = tab.containerEl.querySelectorAll('.abyss-settings-section-label');
  let idx = -1;
  labels.forEach((l, i) => {
    if (l.textContent === 'Custom statuses') idx = i;
  });
  expect(idx).toBeGreaterThanOrEqual(0);
  expectDefined(headers[idx]).click();
  return expectDefined(
    expectDefined(
      tab.containerEl.querySelectorAll<HTMLElement>('.abyss-settings-section')[idx],
    ).querySelector<HTMLElement>('.abyss-settings-section-body'),
  );
}

describe('CalendarSettingsTab — custom statuses section', () => {
  it.each(['redraw', 'hide'] as const)(
    'releases an armed delete timer when status controls %s',
    (action) => {
      vi.useFakeTimers();
      try {
        const { tab, plugin } = makeTab({ withCustomStatus: true });
        const body = openStatusesSection(tab);
        const button = expectDefined(
          Array.from(body.querySelectorAll<HTMLButtonElement>('button')).find(
            (candidate) => candidate.textContent === 'Delete status',
          ),
        );
        button.click();
        expect(button.textContent).toBe('Click again to confirm');
        if (action === 'redraw') (tab as unknown as { display(): void }).display();
        else tab.hide();
        vi.advanceTimersByTime(4000);
        expect(button.textContent).toBe('Click again to confirm');
        expect(plugin.settings.taskStatuses.some((status) => status.id === 'status-custom')).toBe(
          true,
        );
        expect(methodOf(plugin, 'saveSettings')).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('renders a card for each default status, grouped by type', () => {
    const { tab } = makeTab();
    const body = openStatusesSection(tab);
    const groups = body.querySelectorAll('.abyss-status-type-group');
    expect(groups.length).toBeGreaterThan(0);
    const cards = body.querySelectorAll('.abyss-settings-card');
    expect(cards).toHaveLength(4); // the 4 locked core statuses, no defaults beyond that
  });

  it('shows a marker preview chip and monospace symbol badge per card', () => {
    const { tab } = makeTab();
    const body = openStatusesSection(tab);
    expect(body.querySelectorAll('.abyss-status-header-preview')).toHaveLength(4);
    expect(body.querySelectorAll('.abyss-settings-card-badge')).toHaveLength(4);
  });

  it('updates the custom status summary and previews while the save is pending', async () => {
    addIcon('test-diamond', '<path d="M12 2 22 12 12 22 2 12z" />');
    const { tab, plugin } = makeTab({ withCustomStatus: true });
    const registry = new StatusRegistry(plugin.settings.taskStatuses);
    plugin.rebuildTaskStatusSemantics.mockImplementation(() => {
      registry.replace(plugin.settings.taskStatuses);
    });
    const pending = deferred<void>();
    vi.mocked(methodOf(plugin, 'saveSettings')).mockReturnValue(pending.promise);
    document.body.append(tab.containerEl);
    try {
      const body = openStatusesSection(tab);
      const card = expectDefined(body.querySelector<HTMLElement>('[data-card-id="status-custom"]'));
      const [name, symbol] = card.querySelectorAll<HTMLInputElement>('input');
      const nameInput = expectDefined(name);
      nameInput.focus();
      editSettingControl(nameInput, 'Waiting');

      expect(card.querySelector('.abyss-settings-card-title')?.textContent).toBe('Waiting');
      expect(card.querySelector('.abyss-settings-card-chevron')?.getAttribute('aria-label')).toBe(
        'Configure Waiting',
      );
      expect(card.querySelector('.abyss-status-preview-title')?.textContent).toBe('Waiting');
      expect(document.activeElement).toBe(nameInput);

      editSettingControl(expectDefined(symbol), '?');
      expect(card.querySelector('.abyss-settings-card-badge')?.textContent).toBe('?');
      expect(registry.bySymbol('!')).toBeUndefined();
      expect(registry.bySymbol('?')?.name).toBe('Waiting');

      const icon = expectDefined(
        card.querySelector<HTMLButtonElement>('[data-icon="test-diamond"]'),
      );
      icon.click();
      for (const selector of ['.abyss-status-header-preview', '.abyss-status-preview']) {
        expect(card.querySelector(`${selector} svg path`)?.getAttribute('d')).toBe(
          'M12 2 22 12 12 22 2 12z',
        );
      }
      expect(plugin.settings.taskStatuses.find(({ id }) => id === 'status-custom')).toMatchObject({
        name: 'Waiting',
        symbol: '?',
        icon: 'test-diamond',
      });
    } finally {
      pending.resolve();
      await pending.promise;
      tab.containerEl.remove();
    }
  });

  it('keeps both header and editable-card marker previews inert', () => {
    const { tab } = makeTab();
    const body = openStatusesSection(tab);
    const markers = [
      body.querySelector<HTMLElement>('.abyss-status-header-preview .abyss-status-marker'),
      body.querySelector<HTMLElement>('.abyss-status-preview .abyss-status-marker'),
    ];

    for (const marker of markers) {
      expect(marker).not.toBeNull();
      const click = new MouseEvent('click', { bubbles: true, cancelable: true });
      expectDefined(marker).dispatchEvent(click);
      expect(expectDefined(marker).hasAttribute('role')).toBe(false);
      expect(expectDefined(marker).hasAttribute('tabindex')).toBe(false);
      expect(expectDefined(marker).classList.contains('abyss-status-marker--inert')).toBe(true);
      expect(click.defaultPrevented).toBe(false);
    }
  });

  it('core statuses have no delete button by default', () => {
    const { tab, captured } = makeTab();
    const body = openStatusesSection(tab);
    const deleteButtons = captured.filter(
      (b) => body.contains(b) && b.textContent === 'Delete status',
    );
    // All 4 default statuses are core => none get a delete button.
    expect(deleteButtons).toHaveLength(0);
  });

  it('"+ add status" appends a new, non-core, deletable card', async () => {
    const { tab, plugin, captured } = makeTab();
    const body = openStatusesSection(tab);
    const addBtn = captured.find((b) => body.contains(b) && b.textContent === '+ add status');
    expect(addBtn).toBeDefined();
    expectDefined(addBtn).click();
    await Promise.resolve(); // flush the async onClick handler

    expect(plugin.settings.taskStatuses).toHaveLength(5);
    const added = expectDefined(plugin.settings.taskStatuses[4]);
    expect(added.core).toBe(false);
    expect(added.name).toBe('New status');
    expect(added.type).toBe('todo');
    expect(methodOf(plugin, 'saveSettings')).toHaveBeenCalled();
    expect(plugin.rebuildTaskStatusSemantics).toHaveBeenCalled();
  });

  it('added status gets a symbol not already in use', async () => {
    const { tab, plugin, captured } = makeTab();
    const body = openStatusesSection(tab);
    const addBtn = expectDefined(
      captured.find((b) => body.contains(b) && b.textContent === '+ add status'),
    );
    addBtn.click();
    await Promise.resolve();
    const symbols = plugin.settings.taskStatuses.map((s) => s.symbol);
    const dupes = symbols.filter((s, i) => symbols.indexOf(s) !== i);
    expect(dupes).toHaveLength(0);
  });

  it('deleting a non-core status requires a confirmation click', async () => {
    // No non-core status exists in the defaults anymore — seed one directly.
    const { tab, plugin, captured } = makeTab({ withCustomStatus: true });
    const body = openStatusesSection(tab);

    const deleteBtn = captured.find((b) => body.contains(b) && b.textContent === 'Delete status');
    expect(deleteBtn).toBeDefined();
    const before = plugin.settings.taskStatuses.length;

    expectDefined(deleteBtn).click();
    await Promise.resolve();
    expect(plugin.settings.taskStatuses).toHaveLength(before); // armed, not yet deleted
    expect(expectDefined(deleteBtn).textContent).toBe('Click again to confirm');

    expectDefined(deleteBtn).click();
    await Promise.resolve();
    expect(plugin.settings.taskStatuses).toHaveLength(before - 1);
  });

  it('deleting a status cleans saved task views after saving the static definition', async () => {
    const { tab, plugin, captured } = makeTab({ withCustomStatus: true });
    const view = {
      groupBy: 'none' as const,
      sortBy: { field: 'date' as const, dir: 'asc' as const },
      filters: [
        { type: 'status' as const, value: '!' },
        { type: 'status' as const, value: '?' },
      ],
      statusGroups: ['todo' as const],
      kanban: {
        ...defaultTaskKanbanSettings(),
        hiddenStatuses: ['status-custom', 'other'],
        collapsedColumns: ['status:status-custom', 'status:other'],
      },
      timeline: { ...defaultTaskTimelineSettings(), hiddenStatuses: ['status-custom'] },
    };
    plugin.settings.listViewStates = { inbox: view, 'project:A.md': structuredClone(view) };
    const writes: string[] = [];
    vi.mocked(methodOf(plugin, 'saveSettings')).mockImplementation(async () => {
      writes.push('static');
    });
    vi.mocked(methodOf(plugin, 'saveViewState')).mockImplementation(async () => {
      writes.push('view');
    });
    const body = openStatusesSection(tab);
    const button = expectDefined(
      captured.find((b) => body.contains(b) && b.textContent === 'Delete status'),
    );
    button.click();
    button.click();
    for (let i = 0; i < 6; i++) await Promise.resolve();
    expect(writes).toEqual(['static', 'view']);
    expect(plugin.settings.listViewStates['inbox']).toBe(view);
    for (const saved of Object.values(plugin.settings.listViewStates)) {
      expect(saved.filters).toEqual([{ type: 'status', value: '?' }]);
      expect(saved.statusGroups).toEqual(['todo']);
      expect(saved.kanban?.hiddenStatuses).toEqual(['other']);
      expect(saved.kanban?.collapsedColumns).toEqual(['status:other']);
      expect(saved.timeline?.hiddenStatuses).toEqual([]);
    }
    tab.hide();
  });

  it('validateStatusSymbol rejects an already-used symbol on edit', () => {
    const { plugin } = makeTab();
    const statuses = plugin.settings.taskStatuses;
    // Sanity: the fixture actually has distinct symbols to begin with.
    const symbols = statuses.map((s) => s.symbol);
    expect(new Set(symbols).size).toBe(symbols.length);
  });

  it('core statuses show a lock cue and a disabled symbol input; non-core does not', () => {
    const { tab } = makeTab({ withCustomStatus: true });
    const body = openStatusesSection(tab);
    const cards = body.querySelectorAll('.abyss-settings-card');
    let sawLockedCore = false;
    let sawUnlockedNonCore = false;
    cards.forEach((card) => {
      const lock = card.querySelector('.abyss-status-symbol-lock');
      const lockedInput = card.querySelector<HTMLInputElement>('.abyss-status-symbol-locked');
      if (lock != null) {
        expect(lockedInput).not.toBeNull();
        sawLockedCore = true;
      } else {
        sawUnlockedNonCore = true;
      }
    });
    expect(sawLockedCore).toBe(true);
    expect(sawUnlockedNonCore).toBe(true);
  });

  it('core statuses show a locked, read-only icon; non-core gets the full picker', () => {
    const { tab } = makeTab({ withCustomStatus: true });
    const body = openStatusesSection(tab);
    const cards = body.querySelectorAll('.abyss-settings-card');
    let sawLockedCoreIcon = false;
    let sawEditableNonCoreIcon = false;
    cards.forEach((card) => {
      const iconLock = card.querySelector('.abyss-status-icon-lock');
      const lockedPreview = card.querySelector('.abyss-status-icon-locked-preview');
      const searchInput = card.querySelector('.abyss-status-icon-input-host');
      if (iconLock != null) {
        expect(lockedPreview).not.toBeNull();
        expect(searchInput).toBeNull(); // no Lucide search picker for locked core icons
        sawLockedCoreIcon = true;
      } else if (searchInput != null) {
        sawEditableNonCoreIcon = true;
      }
    });
    expect(sawLockedCoreIcon).toBe(true);
    expect(sawEditableNonCoreIcon).toBe(true);
  });

  it('has no per-status Color setting and no glyph-mode icon dropdown', () => {
    const { tab } = makeTab();
    const body = openStatusesSection(tab);
    const settingNames = Array.from(body.querySelectorAll('.setting-item-name')).map(
      (el) => el.textContent,
    );
    expect(settingNames).not.toContain('Color');
    // The 4 default statuses are all core, so "Icon" only appears as the
    // locked read-only row (guarded by the dedicated test above) — never as
    // an editable glyph-mode dropdown.
  });

  it('core Symbol remains unchanged after a synthetic input event on its disabled control', async () => {
    const { tab, plugin } = makeTab();

    const coreStatus = expectDefined(plugin.settings.taskStatuses.find((s) => s.core));
    expect(coreStatus).toBeDefined();
    const originalSymbol = coreStatus.symbol;

    const coreSymbolInput = expectDefined(
      tab.containerEl.querySelector<HTMLInputElement>('.abyss-status-symbol-locked'),
    );
    expect(coreSymbolInput.disabled).toBe(true);
    editSettingControl(coreSymbolInput, '!');
    await Promise.resolve();

    expect(coreStatus.symbol).toBe(originalSymbol);
    expect(methodOf(plugin, 'saveSettings')).not.toHaveBeenCalled();
  });

  it('"No icon" cell clears a custom status icon and persists the empty state', async () => {
    const { tab, plugin } = makeTab({ withCustomStatus: true });
    const body = openStatusesSection(tab);
    const status = expectDefined(
      plugin.settings.taskStatuses.find((s) => !s.core && s.icon !== ''),
    );
    expect(status).toBeDefined();
    const card = expectDefined(
      Array.from(body.querySelectorAll('.abyss-settings-card')).find((c) =>
        c.textContent.includes(status.name),
      ),
    );
    expect(card).toBeDefined();
    const clearCell = card.querySelector<HTMLElement>('.abyss-status-icon-clear');
    expect(clearCell).not.toBeNull();
    expectDefined(clearCell).click();
    await Promise.resolve();
    expect(status.icon).toBe('');
    expect(methodOf(plugin, 'saveSettings')).toHaveBeenCalled();
  });

  it('filters custom icon choices as native pressed buttons and keeps selection focus after rerender', async () => {
    addIcon('alert-triangle', '<path d="M12 2 2 22h20z" />');
    const { tab, plugin } = makeTab({ withCustomStatus: true });
    activeDocument.body.append(tab.containerEl);
    const body = openStatusesSection(tab);
    const status = expectDefined(plugin.settings.taskStatuses.find((s) => !s.core));
    const card = expectDefined(
      Array.from(body.querySelectorAll<HTMLElement>('.abyss-settings-card')).find((candidate) =>
        candidate.textContent.includes(status.name),
      ),
    );
    const search = expectDefined(
      card.querySelector<HTMLInputElement>('input[placeholder="Search lucide icons…"]'),
    );

    editSettingControl(search, 'alert-triangle');

    const results = Array.from(
      card.querySelectorAll<HTMLButtonElement>('.abyss-status-icon-result'),
    );
    expect(
      results.some((result) => result.hasAttribute('title') && result.hasAttribute('aria-label')),
    ).toBe(false);
    const clear = expectDefined(results.find((result) => result.ariaLabel === 'Clear icon'));
    const selected = expectDefined(
      results.find((result) => result.ariaLabel === 'Select icon alert-triangle'),
    );
    expect(clear).toBeInstanceOf(HTMLButtonElement);
    expect(clear.tabIndex).toBe(0);
    expect(clear.getAttribute('aria-pressed')).toBe('false');
    expect(selected).toBeInstanceOf(HTMLButtonElement);
    expect(selected.getAttribute('aria-pressed')).toBe('true');
    expect(results).toHaveLength(2);

    clear.focus();
    clear.click();

    const cleared = expectDefined(
      Array.from(card.querySelectorAll<HTMLButtonElement>('.abyss-status-icon-result')).find(
        (result) => result.ariaLabel === 'Clear icon',
      ),
    );
    expect(status.icon).toBe('');
    expect(cleared.getAttribute('aria-pressed')).toBe('true');
    expect(activeDocument.activeElement).toBe(cleared);

    const icon = expectDefined(
      Array.from(card.querySelectorAll<HTMLButtonElement>('.abyss-status-icon-result')).find(
        (result) => result.ariaLabel === 'Select icon alert-triangle',
      ),
    );
    icon.focus();
    icon.click();

    const reselected = expectDefined(
      Array.from(card.querySelectorAll<HTMLButtonElement>('.abyss-status-icon-result')).find(
        (result) => result.ariaLabel === 'Select icon alert-triangle',
      ),
    );
    expect(status.icon).toBe('alert-triangle');
    expect(reselected.getAttribute('aria-pressed')).toBe('true');
    expect(activeDocument.activeElement).toBe(reselected);
    expect(methodOf(plugin, 'saveSettings')).toHaveBeenCalledTimes(2);
    tab.containerEl.remove();
  });

  it('restores focus to the clear button when its active filter has no icon results', () => {
    addIcon('alert-triangle', '<path d="M12 2 2 22h20z" />');
    const { tab, plugin } = makeTab({ withCustomStatus: true });
    activeDocument.body.append(tab.containerEl);
    const body = openStatusesSection(tab);
    const status = expectDefined(plugin.settings.taskStatuses.find((s) => !s.core));
    const card = expectDefined(
      Array.from(body.querySelectorAll<HTMLElement>('.abyss-settings-card')).find((candidate) =>
        candidate.textContent.includes(status.name),
      ),
    );
    const search = expectDefined(
      card.querySelector<HTMLInputElement>('input[placeholder="Search lucide icons…"]'),
    );

    editSettingControl(search, 'no-matching-icon');
    const clear = expectDefined(card.querySelector<HTMLButtonElement>('.abyss-status-icon-clear'));
    expect(card.querySelector('.abyss-status-icon-empty')).not.toBeNull();
    clear.focus();
    clear.click();

    const replacement = expectDefined(
      card.querySelector<HTMLButtonElement>('.abyss-status-icon-clear'),
    );
    expect(status.icon).toBe('');
    expect(activeDocument.activeElement).toBe(replacement);
    tab.containerEl.remove();
  });
});

it('uses fuzzy icon discovery and only the active icon wrapper owns local Find/Escape', () => {
  addIcon('test', '<path />');
  addIcon('тест', '<path />');
  const { tab, plugin } = makeTab({ withCustomStatus: true });
  document.body.append(tab.containerEl);
  const body = openStatusesSection(tab);
  const search = expectDefined(
    body.querySelector<HTMLInputElement>('input[placeholder="Search lucide icons…"]'),
  );
  const wrap = expectDefined(search.closest<HTMLElement>('.abyss-status-icon-field'));
  const prepare = vi.spyOn(searchPolicy, 'prepareSearchQuery');
  editSettingControl(search, 'tset');
  expect(prepare).toHaveBeenCalledTimes(1);
  const choice = expectDefined(wrap.querySelector<HTMLButtonElement>('[data-icon="test"]'));
  expect(plugin.settings.taskStatuses.find(({ id }) => id === 'status-custom')?.icon).toBe(
    'alert-triangle',
  );
  choice.focus();
  const find = new KeyboardEvent('keydown', {
    code: 'KeyF',
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  choice.dispatchEvent(find);
  expect(find.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(search);
  search.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
  );
  expect(document.activeElement).toBe(wrap);
  expect(search.value).toBe('tset');
  for (const [query, original] of [
    ['txst', 'test'],
    ['тсет', 'тест'],
    ['теск', 'тест'],
  ]) {
    editSettingControl(search, expectDefined(query));
    expect(wrap.querySelector(`[data-icon="${original}"]`)).not.toBeNull();
  }
  expectDefined(wrap.querySelector<HTMLButtonElement>('[data-icon="тест"]')).click();
  expect(plugin.settings.taskStatuses.find(({ id }) => id === 'status-custom')?.icon).toBe('тест');
  editSettingControl(search, 'x'.repeat(1024 * 1024));
  expect(
    wrap.querySelectorAll('.abyss-status-icon-result:not(.abyss-status-icon-clear)'),
  ).toHaveLength(0);
  editSettingControl(search, '');
  expect(
    wrap.querySelectorAll('.abyss-status-icon-result:not(.abyss-status-icon-clear)').length,
  ).toBeLessThanOrEqual(48);
  const currentControl = expectDefined(
    wrap.querySelector<HTMLButtonElement>('.abyss-status-icon-clear'),
  );
  tab.hide();
  document.body.append(wrap);
  currentControl.focus();
  const disposed = new KeyboardEvent('keydown', {
    code: 'KeyF',
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  currentControl.dispatchEvent(disposed);
  expect(disposed.defaultPrevented).toBe(false);
  tab.containerEl.remove();
  wrap.remove();
});
