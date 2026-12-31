import { MarkdownView, type PluginManifest } from 'obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TaskCalendarPlugin from '../src/main';
import type { CenterPanel } from '../src/panels/CenterPanel';
import { localDate } from '../src/tasks';
import type { CommandSurfaceMemory } from '../src/ui/commandMode/CommandModeSurface';
import * as textFieldPosition from '../src/ui/textFieldAnchor';
import type { PanelNavigator } from '../src/views/panelNavigation';
import { PANEL_VIEW_TYPE, PanelView } from '../src/views/PanelView';
import { appWithFiles, deferred, expectDefined, flushMicrotasks, useRealMoment } from './helpers';

useRealMoment();

const inbox = 'tasks/active.md';
const project = 'projects/Release.md';
const origin = 'notes/Meeting.md';
const globalSelector = '.abyss-global-quick-capture .abyss-quick-capture-input';

const cleanup: Array<() => void> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
  await flushMicrotasks(0);
  document.body.empty();
});

function key(input: EventTarget, name: string, extra?: KeyboardEventInit): void {
  input.dispatchEvent(
    new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...extra }),
  );
}
function edit(input: HTMLTextAreaElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function openDuePicker(field: HTMLElement) {
  const surface = expectDefined(field.closest<HTMLElement>('.abyss-capture-surface'));
  const due = expectDefined(
    surface.querySelector<HTMLButtonElement>(
      '.abyss-capture-chip-body[aria-label^="Remove due date"]',
    ),
  );
  due.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  const picker = expectDefined(surface.querySelector<HTMLInputElement>('input[type="date"]'));
  await flushMicrotasks();
  return { surface, due, picker };
}

async function setup(initialInbox = '') {
  const app = appWithFiles({
    [inbox]: initialInbox,
    [project]: '---\nstatus: wip\n---\n## Tasks\n',
    [origin]: 'Check\nthe dates',
  });
  const manifest = { id: 'abyss-tasks', name: 'Abyss Tasks', version: '1.0.0' } as PluginManifest;
  await app.vault.adapter.mkdir(`${app.vault.configDir}/plugins/${manifest.id}`);
  const plugin = new TaskCalendarPlugin(app, manifest);
  await plugin.saveData({
    taskPrefix: '#normal',
    taskLifecycle: { addCreatedDate: false, addCompletionDate: false },
    inbox: { mode: 'tag', tag: '#service', removeTagOnAssign: true },
  });
  const registered = vi.spyOn(plugin, 'addCommand');
  await plugin.onload();
  cleanup.push(() => {
    plugin.onunload();
  });
  (app.workspace as unknown as { setLayoutReady__(): void }).setLayoutReady__();
  await flushMicrotasks(0);
  const command = registered.mock.calls.find(([entry]) => entry.id === 'quick-capture')?.[0];
  expect(command?.name).toBe('Quick capture');
  const invoke = expectDefined(command?.callback);
  const note = (path: string) => expectDefined(app.vault.getFileByPath(path));
  const read = (path = inbox) => app.vault.read(note(path));
  const input = () =>
    expectDefined(activeDocument.querySelector<HTMLTextAreaElement>(globalSelector));
  const open = async () => {
    invoke();
    await flushMicrotasks();
    return input();
  };
  const openPopout = async () => {
    const doc = expectDefined(document.body.createEl('iframe').contentDocument);
    // Adopt a body with Obsidian's DOM extensions into the popout document.
    doc.body.replaceWith(document.createElement('body'));
    const original = activeDocument;
    vi.stubGlobal('activeDocument', doc);
    try {
      return await open();
    } finally {
      vi.stubGlobal('activeDocument', original);
    }
  };
  const editor = async () => {
    const leaf = app.workspace.getLeaf('tab');
    await leaf.openFile(note(origin), { active: true });
    cleanup.push(() => {
      leaf.detach();
    });
    return expectDefined(app.workspace.getActiveViewOfType(MarkdownView)).editor;
  };
  const panel = async () => {
    const leaf = app.workspace.getLeaf('tab');
    await leaf.setViewState({ type: PANEL_VIEW_TYPE, active: true });
    cleanup.push(() => {
      leaf.detach();
    });
    const view = leaf.view;
    if (!(view instanceof PanelView)) throw new Error('Panel did not open');
    if (!view.containerEl.isConnected) document.body.append(view.containerEl);
    const { panelNavigation_abyssPrivate: navigation, center_abyssPrivate: center } =
      view as unknown as {
        panelNavigation_abyssPrivate: PanelNavigator;
        center_abyssPrivate: CenterPanel;
      };
    return { leaf, view, navigation, center };
  };
  return { app, plugin, invoke, input, open, openPopout, editor, panel, read };
}

function selectMode(mode: string, navigation: PanelNavigator, center: CenterPanel): void {
  if (mode === 'list') navigation.openList({ type: 'tag', tag: '#launch' });
  if (mode === 'calendar') {
    navigation.openCalendar();
    vi.spyOn(center, 'calendarCaptureDate').mockReturnValue(localDate('2028-07-06'));
  }
  if (mode === 'dashboard') navigation.openProjects(project);
  if (mode === 'table' || mode === 'projects') {
    navigation.openProjects();
    vi.spyOn(center, 'selectedProjectPath').mockReturnValue(mode === 'table' ? project : undefined);
  }
  if (mode === 'search') {
    navigation.openProjects(project);
    navigation.openSearch();
  }
  if (mode === 'rules') navigation.openRules();
  if (mode === 'statistics') navigation.openStatistics();
}

describe('global Quick capture', () => {
  it.each(['local', 'global', 'command'])(
    'refreshes tags in an open %s draft without changing the selection or saving a task',
    async (mode) => {
      const initial = '- [ ] Review #normal/Idea';
      const h = await setup(initial);
      const owner = await h.plugin.getCommandSessionOwner();
      if (mode === 'command') {
        vi.spyOn(h.plugin.providerConnections, 'availability').mockReturnValue({
          agent: true,
          voice: false,
        });
        const api = h.plugin.getApi(1, { consumerId: 'capture-test' });
        if (!api.ok) throw new Error(api.error.message);
        const result = await api.value.tasks.list({ path: inbox });
        if (!result.ok) throw new Error(result.error.message);
        expect(await owner.startTaskSession(result.value.items)).toBe(true);
      }
      let field: HTMLTextAreaElement;
      if (mode === 'local') {
        const { view, navigation } = await h.panel();
        navigation.openQuickCapture();
        await flushMicrotasks();
        field = expectDefined(
          view.containerEl.querySelector<HTMLTextAreaElement>('.abyss-quick-capture-input'),
        );
      } else field = await h.openPopout();
      if (mode === 'command') {
        expectDefined(
          field.ownerDocument.querySelector<HTMLButtonElement>(
            '.abyss-global-quick-capture [aria-label="CommandMode"]',
          ),
        ).click();
        await flushMicrotasks();
      }
      const draft = mode === 'command' ? 'Unsent instruction' : 'Review #normal/Idea';
      edit(field, draft);
      await flushMicrotasks(50);
      field.setSelectionRange(2, 5);
      const session = owner.snapshot();
      const scope = mode === 'command' ? '.abyss-command-tree' : '.abyss-capture-metadata';
      const chip = () =>
        expectDefined(
          field.ownerDocument.querySelector<HTMLElement>(
            `${scope} .abyss-task-tag[data-tag="#normal/Idea"]`,
          ),
        );
      expect(chip().textContent).toBe('#normal/Idea');
      h.plugin.settings.tagGroups = [
        {
          id: 'normal',
          name: 'Normal',
          mode: 'prefix',
          prefix: 'normal',
          tagOverrides: { '#normal/idea': { displayName: 'Idea', color: '#41ae81' } },
        },
      ];
      await h.plugin.saveSettings();
      expect(chip().textContent).toBe('Idea');
      expect(chip().style.getPropertyValue('--abyss-tag-color')).toBe('#41ae81');
      h.plugin.settings.tagGroups = [];
      await h.plugin.saveSettings();
      expect(chip().textContent).toBe('#normal/Idea');
      expect(chip().style.getPropertyValue('--abyss-tag-color')).toBe('');
      expect(field.isConnected).toBe(true);
      expect(field.ownerDocument.activeElement).toBe(field);
      expect(field.value).toBe(draft);
      expect([field.selectionStart, field.selectionEnd]).toEqual([2, 5]);
      expect(owner.snapshot()).toEqual(session);
      expect(await h.read()).toBe(initial);
      key(field, 'Escape');
    },
  );

  it('creates in the real Inbox with no panel and returns to the opener after a series', async () => {
    const h = await setup();
    const opener = document.body.createEl('button');
    opener.focus();
    const field = await h.open();
    for (const title of ['One', 'Two']) {
      edit(field, title);
      key(field, 'Enter');
      await flushMicrotasks();
      expect(field.value).toBe('');
      expect(document.activeElement).toBe(field);
    }
    key(field, 'Enter');
    expect(field.isConnected).toBe(false);
    expect(document.activeElement).toBe(opener);
    expect(h.app.workspace.getLeavesOfType(PANEL_VIEW_TYPE)).toHaveLength(0);
    expect((await h.read()).trim()).toBe('- [ ] One #service\n- [ ] Two #service');
  });

  it('captures a selection once, preserving the command draft, preference, and source', async () => {
    const h = await setup();
    const editor = await h.editor();
    const selection = vi
      .spyOn(editor, 'getSelection')
      .mockReturnValueOnce('Check\r\nthe\ndates')
      .mockReturnValue('  ');
    vi.spyOn(h.plugin.providerConnections, 'availability').mockReturnValue({
      agent: true,
      voice: true,
    });
    const owner = await h.plugin.getCommandSessionOwner();
    owner.setInput('Unsent command');
    owner.setVoiceMode('continuous');
    const memory = (h.plugin as unknown as { commandSurfaceMemory: CommandSurfaceMemory })
      .commandSurfaceMemory;
    memory.active = true;
    const acquire = vi.spyOn(h.plugin, 'getCommandSessionOwner');
    h.invoke();
    const field = await h.open();
    h.invoke();
    expect(field.value).toBe('Check the dates');
    expect(selection).toHaveBeenCalledOnce();
    expect(acquire).not.toHaveBeenCalled();
    key(field, 'Enter');
    await flushMicrotasks();
    expect((await h.read()).trim()).toBe('- [ ] Check the dates #service');
    expect(field.value).toBe('');
    key(field, 'Enter');
    expect(await h.read(origin)).toBe('Check\nthe dates');
    expect(owner.snapshot().input).toBe('Unsent command');
    expect(memory.active).toBe(true);
    owner.setVoiceMode('manual');
    const command = await h.open();
    expect(command.value).toBe('Unsent command');
    edit(command, '');
    key(command, 'Enter');
    expect(command.isConnected).toBe(true);
  });

  it('passes only the frozen capture context to an explicitly opened Command mode', async () => {
    const h = await setup();
    const { navigation } = await h.panel();
    navigation.openProjects(project);
    const editor = await h.editor();
    vi.spyOn(editor, 'getSelection').mockReturnValue('Private selection');
    vi.spyOn(h.plugin.providerConnections, 'availability').mockReturnValue({
      agent: true,
      voice: false,
    });
    const owner = await h.plugin.getCommandSessionOwner();
    const context = vi.spyOn(owner, 'updateContext');
    const field = await h.open();
    expect(field.value).toBe('Private selection');
    expect(context).not.toHaveBeenCalled();
    navigation.openList({ type: 'tag', tag: '#other' });
    expectDefined(
      document.querySelector<HTMLButtonElement>(
        '.abyss-global-quick-capture [aria-label="CommandMode"]',
      ),
    ).click();
    await flushMicrotasks();
    const hint = expectDefined(context.mock.calls[0]?.[0]);
    expect(hint).toContain(project);
    expect(hint).not.toContain('#other');
    expect(hint).not.toContain('Private selection');
    expect(hint).not.toContain(origin);
  });

  it('cleans up after an extension mount failure and lets the next command open normally', async () => {
    const h = await setup();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(h.plugin.providerConnections, 'availability').mockImplementationOnce(() => {
      throw new Error('Private provider error');
    });
    h.invoke();
    await flushMicrotasks();
    expect(document.querySelector('.abyss-global-quick-capture')).toBeNull();
    expect(errors).toHaveBeenCalledOnce();
    expect(String(errors.mock.calls)).not.toContain('Private provider error');
    const field = await h.open();
    expect(document.activeElement).toBe(field);
  });

  it('inserts the original note suggestion relative to the project without creating a task', async () => {
    const h = await setup();
    const { navigation } = await h.panel();
    navigation.openProjects(project);
    await h.editor();
    const file = expectDefined(h.app.vault.getFileByPath(origin));
    file.stat.mtime = 0;
    const link = vi.spyOn(h.app.fileManager, 'generateMarkdownLink').mockReturnValue('[[Meeting]]');
    vi.spyOn(textFieldPosition, 'textFieldAnchor').mockReturnValue(new DOMRect(100, 100, 1, 20));
    vi.spyOn(textFieldPosition, 'textFieldViewport').mockReturnValue(new DOMRect(0, 0, 1000, 800));
    const field = await h.open();
    edit(field, 'Refer [[');
    await flushMicrotasks();
    expect(
      document.querySelector('.abyss-link-suggest .suggestion-title')?.getAttribute('data-href'),
    ).toBe(origin);
    key(field, 'Enter');
    expect(field.value).toBe('Refer [[Meeting]]');
    expect(link.mock.calls[0]?.slice(0, 2)).toEqual([file, project]);
    expect(await h.read(project)).not.toContain('Refer');
  });

  it.each(['shortcut', 'palette', 'pending'] as const)(
    'refocuses active local Q on global %s without saving',
    async (method) => {
      const h = await setup();
      const { navigation, view } = await h.panel();
      const resolve = vi.spyOn(h.plugin.tasks, 'planCreate');
      navigation.openQuickCapture();
      if (method === 'pending') h.invoke();
      await flushMicrotasks();
      const field = expectDefined(
        view.containerEl.querySelector<HTMLTextAreaElement>('.abyss-quick-capture-input'),
      );
      edit(field, 'Unfinished');
      if (method === 'palette') {
        const modal = document.body.createDiv({ cls: 'modal-container' });
        modal.createDiv({ cls: 'prompt' }).createEl('input').focus();
        await flushMicrotasks();
        modal.remove();
      }
      h.invoke();
      await flushMicrotasks();
      expect(await h.read()).toBe('');
      expect(field.value).toBe('Unfinished');
      expect(document.activeElement).toBe(field);
      expect(document.querySelector(globalSelector)).toBeNull();
      expect(resolve).toHaveBeenCalledOnce();
    },
  );

  it('delays empty Enter until IME and the current picker have settled', async () => {
    const h = await setup();
    const { navigation } = await h.panel();
    navigation.openList('today');
    const field = await h.open();
    field.dispatchEvent(new CompositionEvent('compositionstart'));
    key(field, 'Enter');
    expect(field.isConnected).toBe(true);
    field.dispatchEvent(new CompositionEvent('compositionend'));
    await flushMicrotasks();
    const { picker } = await openDuePicker(field);
    picker.value = '0202-01-01';
    key(field, 'Enter');
    expect(document.activeElement).toBe(picker);
    expect(field.isConnected).toBe(true);
    key(picker, 'Escape');
    expect(picker.isConnected).toBe(false);
    expect(field.isConnected).toBe(true);
    expect(await h.read()).toBe('');
  });

  it('restores the opener on Escape from the date chip after dismissing its picker', async () => {
    const h = await setup();
    const { navigation } = await h.panel();
    navigation.openList('today');
    const opener = document.body.createEl('button');
    opener.focus();
    const field = await h.open();
    const { due, picker } = await openDuePicker(field);
    expect(document.activeElement).toBe(picker);
    key(picker, 'Escape');
    expect(picker.isConnected).toBe(false);
    expect(document.activeElement).toBe(due);
    key(due, 'Escape');
    expect(field.isConnected).toBe(false);
    expect(document.activeElement).toBe(opener);
    expect(await h.read()).toBe('');
  });

  it.each([
    { width: 1710, left: 567, menuWidth: 576, pickerLeft: '252px' },
    { width: 390, left: 16, menuWidth: 358, pickerLeft: '194px' },
  ])(
    'places the date picker below the chip in a $width px viewport',
    async ({ width, left, menuWidth, pickerLeft }) => {
      const h = await setup();
      const { navigation } = await h.panel();
      navigation.openList('today');
      vi.stubGlobal(
        'visualViewport',
        Object.assign(new EventTarget(), {
          width,
          height: 800,
          offsetLeft: 0,
          offsetTop: 0,
        }),
      );
      const { surface, due, picker } = await openDuePicker(await h.open());
      const row = expectDefined(due.closest<HTMLElement>('.abyss-capture-metadata'));
      const popover = expectDefined(picker.closest<HTMLElement>('.abyss-date-picker-popover'));
      vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue(
        new DOMRect(left, 48, menuWidth, 80),
      );
      vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(
        new DOMRect(left + 12, 96, menuWidth - 24, 24),
      );
      vi.spyOn(due, 'getBoundingClientRect').mockReturnValue(new DOMRect(left + 264, 96, 74, 24));
      vi.spyOn(popover, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 160, 44));
      window.dispatchEvent(new Event('resize'));
      expect(popover.dataset['side']).toBe('below');
      expect(popover.style.getPropertyValue('--abyss-pop-top')).toBe('28px');
      expect(popover.style.getPropertyValue('--abyss-pop-left')).toBe(pickerLeft);
    },
  );

  it('cleans up a pending target and leaves no popovers after window close', async () => {
    const h = await setup();
    const pending = deferred<void>();
    const plan = h.plugin.tasks.planCreate.bind(h.plugin.tasks);
    const resolve = vi.spyOn(h.plugin.tasks, 'planCreate').mockImplementation(async (...args) => {
      await pending.promise;
      return plan(...args);
    });
    h.invoke();
    await flushMicrotasks();
    expect(resolve).toHaveBeenCalledOnce();
    h.app.workspace.trigger('window-close', {}, window);
    pending.resolve();
    await flushMicrotasks();
    expect(document.querySelector('.abyss-global-quick-capture')).toBeNull();
    const field = await h.open();
    h.app.workspace.trigger('window-close', {}, window);
    expect(field.isConnected).toBe(false);
  });

  it.each([
    'list',
    'calendar',
    'dashboard',
    'table',
    'projects',
    'search',
    'rules',
    'statistics',
  ] as const)('matches local Q on a hidden %s panel without activating it', async (mode) => {
    const h = await setup();
    const { view, navigation, center } = await h.panel();
    selectMode(mode, navigation, center);
    await flushMicrotasks();
    navigation.openQuickCapture();
    await flushMicrotasks();
    const local = expectDefined(
      view.containerEl.querySelector<HTMLTextAreaElement>('.abyss-quick-capture-input'),
    );
    edit(local, 'Local');
    key(local, 'Enter');
    await flushMicrotasks();
    key(local, 'Enter');
    expect(local.isConnected).toBe(false);
    await h.editor();
    view.containerEl.hidden = true;
    const reveal = vi.spyOn(h.app.workspace, 'revealLeaf');
    const field = await h.open();
    edit(field, 'Global');
    key(field, 'Enter');
    await flushMicrotasks();
    expect(reveal).not.toHaveBeenCalled();
    expect(view.containerEl.hidden).toBe(true);
    expect(h.app.workspace.getActiveViewOfType(PanelView)).toBeNull();
    const dest = mode === 'dashboard' || mode === 'table' ? project : inbox;
    const lines = (await h.read(dest)).split('\n').filter((line) => line.startsWith('- [ ]'));
    expect(lines).toHaveLength(2);
    const localLine = expectDefined(lines.find((line) => line.includes('Local')));
    expect(lines).toContain(localLine.replace('Local', 'Global'));
    if (mode === 'calendar') expect(localLine).toContain('📅 2028-07-06');
    if (mode === 'list') expect(localLine).toContain('#launch');
    else expect(localLine).toContain('#normal');
  });

  it('retains the last active panel and its initial selection until close, then rereads the workspace', async () => {
    const h = await setup();
    const first = await h.panel();
    first.navigation.openList({ type: 'tag', tag: '#first' });
    const last = await h.panel();
    last.navigation.openList({ type: 'tag', tag: '#last' });
    h.app.workspace.trigger('active-leaf-change', last.leaf);
    await h.editor();
    const field = await h.open();
    last.navigation.openList({ type: 'tag', tag: '#later' });
    for (const title of ['A', 'B']) {
      edit(field, title);
      h.invoke();
      key(field, 'Enter');
      await flushMicrotasks();
    }
    key(field, 'Escape');
    expect(await h.read()).toContain('A #last');
    expect(await h.read()).toContain('B #last');
    first.navigation.openList('today');
    const reopened = await h.open();
    edit(reopened, 'C');
    key(reopened, 'Enter');
    await flushMicrotasks();
    expect(await h.read()).toContain('C #later');
    key(reopened, 'Escape');
    await first.leaf.setViewState({ type: 'empty' });
    await last.leaf.setViewState({ type: 'empty' });
    const fallback = await h.open();
    edit(fallback, 'D');
    key(fallback, 'Enter');
    await flushMicrotasks();
    expect(await h.read()).toContain('D #service');
  });

  it('loads a deferred panel without activation and waits for its real context', async () => {
    const h = await setup();
    const { leaf, navigation } = await h.panel();
    const loaded = deferred<void>();
    Object.assign(leaf, { isDeferred: true });
    const load = vi.spyOn(leaf, 'loadIfDeferred').mockImplementation(() => loaded.promise);
    h.invoke();
    h.invoke();
    await flushMicrotasks(0);
    expect(document.querySelector(globalSelector)).toBeNull();
    navigation.openList({ type: 'tag', tag: '#after-load' });
    loaded.resolve();
    await flushMicrotasks();
    expect(load).toHaveBeenCalledOnce();
    const field = h.input();
    edit(field, 'Deferred');
    key(field, 'Enter');
    await flushMicrotasks();
    expect(await h.read()).toContain('Deferred #after-load');
  });

  it.each(['Escape', 'outside', 'window', 'unload'] as const)(
    'abandons deferred panel loading on %s',
    async (cancel) => {
      const h = await setup();
      const { leaf } = await h.panel();
      const loaded = deferred<void>();
      Object.assign(leaf, { isDeferred: true });
      vi.spyOn(leaf, 'loadIfDeferred').mockImplementation(() => loaded.promise);
      const resolve = vi.spyOn(h.plugin.tasks, 'planCreate');
      h.invoke();
      if (cancel === 'Escape') key(document, 'Escape');
      if (cancel === 'outside')
        document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      if (cancel === 'window') h.app.workspace.trigger('window-close', {}, window);
      if (cancel === 'unload') {
        cleanup
          .splice(0)
          .reverse()
          .forEach((fn) => {
            fn();
          });
      }
      loaded.resolve();
      await flushMicrotasks();
      expect(resolve).not.toHaveBeenCalled();
      expect(document.querySelector('.abyss-global-quick-capture')).toBeNull();
    },
  );

  it('keeps unavailable project failures and the draft inline', async () => {
    const h = await setup();
    const { navigation } = await h.panel();
    navigation.openList({ type: 'project', path: 'tasks/archive.md' });
    const field = await h.open();
    edit(field, 'Keep me');
    key(field, 'Enter');
    await flushMicrotasks();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(field.value).toBe('Keep me');
    expect(await h.read()).toBe('');
  });

  it.each(['mouse', 'keyboard', 'cancel'] as const)(
    'preserves ordinary drafts across palette %s',
    async (method) => {
      const h = await setup();
      const field = await h.open();
      edit(field, 'Keep this');
      const modal = document.body.createDiv({ cls: 'modal-container mod-dim' });
      const palette = modal.createDiv({ cls: 'prompt' });
      const prompt = palette.createEl('input', { cls: 'prompt-input' });
      const item = palette.createDiv({ cls: 'suggestion-item' });
      field.blur();
      prompt.focus();
      await flushMicrotasks();
      expect(field.isConnected).toBe(true);
      if (method === 'mouse') {
        item.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
        await flushMicrotasks();
      }
      if (method === 'cancel') key(prompt, 'Escape');
      modal.remove();
      field.focus();
      if (method !== 'cancel') h.invoke();
      await flushMicrotasks();
      expect(h.input()).toBe(field);
      expect(field.value).toBe('Keep this');
      expect(await h.read()).toBe('');
      const next = document.body.createEl('button');
      next.focus();
      await flushMicrotasks();
      expect(await h.read()).toContain('Keep this #service');
    },
  );
});
