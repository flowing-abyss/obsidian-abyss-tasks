import * as http from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import { AppState } from '../src/app/AppState';
import { McpContext } from '../src/mcp/context';
import { McpService } from '../src/mcp/settings';
import { getActiveContext } from '../src/mcp/taskReads';
import { moment } from '../src/obsidianMoment';
import { CenterPanel } from '../src/panels/CenterPanel';
import { TaskModal } from '../src/ui/TaskModal';
import {
  expectDefined,
  flushMicrotasks,
  freshContainer,
  metadataChangedEmitter,
  useRealMoment,
} from './helpers';
import { mcpHarness, mcpStore } from './support/mcpHarness';
import { setCalendarDate, setCalendarViewType } from './support/panelHarness';

useRealMoment();
const owners: Array<() => void> = [];
afterEach(() => {
  for (const close of owners.splice(0).reverse()) close();
});

async function setup(leafFields = '') {
  const { plugin, ctx, app } = await mcpHarness({
    'Plan.md': `- [ ] Root\n  - [ ] Child\n    - [ ] Leaf${leafFields}\n- [ ] Other`,
  });
  owners.push(() => {
    plugin.onunload();
  });
  const active = plugin['activeTaskContext'];
  const state = new AppState(active);
  const nodes = plugin.queries.listNodes({ filePath: 'Plan.md' });
  const root = expectDefined(nodes[0]).root;
  const leaf = expectDefined(nodes.find((node) => node.node.title === 'Leaf'));
  const other = expectDefined(nodes.find((node) => node.node.title === 'Other'));
  const read = () => getActiveContext(ctx, active.read);
  function mount() {
    const panel = new CenterPanel({
      app,
      state,
      settings: plugin.settings,
      tasks: plugin.tasks,
      queries: plugin.queries,
      statusRegistry: plugin['statusRegistry'],
    });
    const el = freshContainer();
    panel.mount(el);
    owners.push(() => {
      panel.destroy();
    });
    return { panel, el };
  }
  return { state, root, leaf, other, read, active, app, ctx, plugin, mount };
}

it('keeps the most recent explicit navigation across blur, dependency history and background refresh', async () => {
  const { state, root, leaf, other, read, active } = await setup();
  state.set('taskStack', [root]);
  expect(await read()).toMatchObject({ status: 'active', task: { title: 'Root', line: 1 } });
  state.navigateInspectorSelection([root, ...leaf.path]);
  window.dispatchEvent(new Event('blur'));
  expect(await read()).toMatchObject({ status: 'active', task: { title: 'Leaf', line: 3 } });
  state.openInspectorDependency(other);
  expect(await read()).toMatchObject({ task: { title: 'Other' } });
  state.backInspectorDependency();
  expect(await read()).toMatchObject({ task: { title: 'Leaf' } });
  const second = new AppState(active);
  second.set('taskStack', [other.root]);
  state.updateInspectorSelection([root]);
  state.clearReconciledTaskSelection();
  state.releaseActiveTask();
  expect(await read()).toMatchObject({ task: { title: 'Other' } });
  second.releaseActiveTask();
  expect(await read()).toMatchObject({ status: 'none' });
});

it('does not silently reuse the inspector on multiple selection or clearing', async () => {
  const { state, root, leaf, read } = await setup();
  state.set('taskStack', [root]);
  state.selectTaskRows('ambiguous');
  expect(await read()).toMatchObject({ status: 'ambiguous' });
  expect(await read()).not.toHaveProperty('task');
  state.selectTaskRows(leaf.target);
  expect(await read()).toMatchObject({ task: { title: 'Leaf' } });
  state.selectTaskRows(undefined);
  expect(await read()).toMatchObject({ status: 'none' });
});

it('refuses a fallback parent or a replacement at the selected line after a vault edit', async () => {
  const { state, root, leaf, read, app } = await setup();
  state.set('taskStack', [root, ...leaf.path]);
  expect(await read()).toMatchObject({ task: { title: 'Leaf' } });
  const file = expectDefined(app.vault.getFileByPath('Plan.md'));
  const content = '- [ ] Root\n  - [ ] Child\n    - [ ] Replacement';
  await app.vault.modify(file, content);
  metadataChangedEmitter(app)(file, content, {});
  await flushMicrotasks();
  state.updateInspectorSelection([root]);
  const result = await read();
  expect(result).toMatchObject({ status: 'stale' });
  expect(result).not.toHaveProperty('task');
});

it('returns no ref when the selection changes during a v1 read', async () => {
  const { state, root, other, active, ctx } = await setup();
  state.set('taskStack', [root]);
  const racing = new McpContext(
    {
      ...ctx.api,
      tasks: {
        ...ctx.api.tasks,
        get: async (target, options) => {
          const result = await ctx.api.tasks.get(target, options);
          state.set('taskStack', [other.root]);
          return result;
        },
      },
    },
    ctx.open,
    ctx.signal,
  );
  const result = await getActiveContext(racing, active.read);
  expect(result).toMatchObject({ status: 'stale' });
  expect(result).not.toHaveProperty('task');
});

it.each(['list', 'kanban', 'timeline', 'canvas'] as const)(
  'uses the clicked %s card and disambiguates row gestures',
  async (view) => {
    const { state, read, mount } = await setup();
    state.set('selectedList', 'inbox');
    state.set('centerListViewState', { ...state.get('centerListViewState'), view });
    const { el } = mount();
    const card = (title: string) =>
      [...el.querySelectorAll<HTMLElement>('.abyss-task-card')].find((item) =>
        item.textContent.includes(title),
      );
    await vi.waitFor(() => {
      expect(card('Other')).toBeDefined();
    });
    expectDefined(card('Other')).click();
    expect(await read()).toMatchObject({ task: { title: 'Other' } });
    if (view === 'canvas') return;
    const toggle = (title: string) =>
      expectDefined(card(title)).dispatchEvent(
        new MouseEvent('click', { bubbles: true, ctrlKey: true }),
      );
    toggle('Root');
    expect(await read()).toMatchObject({ task: { title: 'Root' } });
    toggle('Other');
    expect(await read()).toMatchObject({ status: 'ambiguous' });
    toggle('Root');
    expect(await read()).toMatchObject({ task: { title: 'Other' } });
  },
);

it('publishes the calendar dialog child while open and never returns drafts', async () => {
  const { state, root, leaf, other, read, active, app, plugin } = await setup();
  state.set('taskStack', [other.root]);
  const modal = new TaskModal({
    app,
    activeTaskContext: active,
    queries: plugin.queries,
    tasks: plugin.tasks,
    settings: plugin.settings,
    statusRegistry: plugin['statusRegistry'],
  });
  try {
    modal.open(root, undefined, leaf.target);
    const input = expectDefined(
      document.querySelector<HTMLTextAreaElement>('.abyss-modal .abyss-comment-input'),
    );
    input.value = 'Draft';
    const result = await read();
    expect(result).toMatchObject({ task: { title: 'Leaf' } });
    expect(JSON.stringify(result)).not.toContain('Draft');
  } finally {
    modal.close();
  }
  expect(await read()).toMatchObject({ status: 'none' });
});

it('accepts a repeated selection instantly, even after another owner or an ambiguous range', async () => {
  const { root, state, read, active, other } = await setup();
  const original = [root];
  state.set('taskStack', original);
  const background = new AppState(active);
  background.set('taskStack', [other.root]);
  state.set('taskStack', original);
  expect(await read()).toMatchObject({ task: { title: 'Root' } });
  background.releaseActiveTask();
  background.set('taskStack', [other.root]);
  expect(await read()).toMatchObject({ task: { title: 'Root' } });
});

it('does not rebind a deleted task after a byte-identical recreation', async () => {
  const { app, state, root, read } = await setup();
  state.set('taskStack', [root]);
  expect(await read()).toMatchObject({ task: { title: 'Root' } });
  const file = expectDefined(app.vault.getFileByPath('Plan.md'));
  const original = await app.vault.read(file);
  for (const text of ['', original]) {
    await app.vault.modify(file, text);
    metadataChangedEmitter(app)(file, text, {});
    await flushMicrotasks();
    expect(await read()).toMatchObject({ status: 'stale' });
  }
});

it('reclaims the already open tracked task without adding an inspector history frame', async () => {
  const { state, root, active, read, other } = await setup();
  state.set('taskStack', [root]);
  new AppState(active).set('taskStack', [other.root]);
  state.openInspectorDependency({
    root,
    target: { type: 'task', ref: root.ref },
    path: [],
    node: root,
  });
  expect(await read()).toMatchObject({ task: { title: 'Root' } });
  expect(state.get('inspectorBackStack')).toHaveLength(0);
});

it.each(['today', 'week', 'month'] as const)(
  'opens the saved recurring subtask from a %s forecast',
  async (view) => {
    const { state, read, mount } = await setup(' 🔁 every day 📅 2026-08-08');
    const { panel, el } = mount();
    setCalendarDate(panel, moment('2026-08-09'));
    setCalendarViewType(panel, view);
    state.set('mode', 'calendar');
    const forecast = expectDefined(el.querySelector('[data-recurrence-forecast="true"]'));
    expectDefined(forecast.closest<HTMLElement>('.abyss-calendar-item')).click();
    expect(await read()).toMatchObject({
      task: { title: 'Leaf', line: 3, dates: { due: '2026-08-08' } },
    });
  },
);

it('retires explicit row choices on a list switch without clearing a later inspector choice', async () => {
  const { state, root, leaf, read, mount } = await setup();
  state.set('selectedList', 'inbox');
  const { el } = mount();
  const card = expectDefined(el.querySelector<HTMLElement>('.abyss-task-card'));
  card.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
  expect(await read()).toMatchObject({ status: 'active' });
  state.set('selectedList', 'today');
  expect(await read()).toMatchObject({ status: 'none' });
  state.navigateInspectorSelection([root, ...leaf.path]);
  state.set('selectedList', 'inbox');
  expect(await read()).toMatchObject({ task: { title: 'Leaf' } });
});

it('withdraws a pending creation reveal after selection in a different window or a row gesture', async () => {
  const { state, active, root, other, mount } = await setup();
  const { panel } = mount();
  const first = panel.captureCreationSelection();
  new AppState(active).set('taskStack', [root]);
  expect(first()).toBe(false);
  const second = panel.captureCreationSelection();
  state.selectTaskRows(other.target);
  expect(second()).toBe(false);
});

it('keeps the newer selection when a day grid restores focus after rendering', async () => {
  const { state, active, other, read, mount } = await setup(' 📅 2026-08-08 ⏰ 09:00');
  const { panel, el } = mount();
  setCalendarDate(panel, moment('2026-08-08'));
  setCalendarViewType(panel, 'today');
  state.set('mode', 'calendar');
  const block = expectDefined(el.querySelector<HTMLElement>('.abyss-tg-block'));
  block.focus();
  expect(await read()).toMatchObject({ task: { title: 'Leaf' } });
  new AppState(active).set('taskStack', [other.root]);
  panel['calendar_abyssPrivate'].render(el);
  await vi.waitFor(() => {
    expect(block.isConnected).toBe(false);
    expect(document.activeElement).toBe(el.querySelector('.abyss-tg-block'));
  });
  expect(await read()).toMatchObject({ task: { title: 'Other' } });
});

it('checks an unmounted search hit against its original source before issuing a ref', async () => {
  const { state, read, plugin } = await setup();
  const source = plugin['taskIndex'].searchSource();
  const docs = [...source.documents(expectDefined(source.files()[0]))];
  const leaf = expectDefined(docs.find((doc) => doc.title === 'Leaf'));
  const address = expectDefined(source.address(leaf.id));
  state.selectTaskRows(address);
  expect(await read()).toMatchObject({ status: 'active', task: { title: 'Leaf', line: 3 } });
  state.selectTaskRows({ ...address, version: address.version + 1 });
  const result = await read();
  expect(result).toMatchObject({ status: 'stale' });
  expect(result).not.toHaveProperty('task');
});

it('binds the selected occurrence before the first client read when MCP is enabled', async () => {
  const { plugin, state, root, app, ctx, read } = await setup();
  const service = new McpService(app, http, ctx.open, { version: 'test', preferences: mcpStore() });
  service.settings = { ...service.settings, enabled: true };
  plugin.mcp = service;
  state.set('taskStack', [root]);
  const file = expectDefined(app.vault.getFileByPath('Plan.md'));
  const original = await app.vault.read(file);
  for (const text of ['', original]) {
    await app.vault.modify(file, text);
    metadataChangedEmitter(app)(file, text, {});
    await flushMicrotasks();
  }
  expect(await read()).toMatchObject({ status: 'stale' });
});
