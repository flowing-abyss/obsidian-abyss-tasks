import { Notice, Platform } from 'obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';
import type { ShortcutActionId } from '../src/settings/shortcuts';
import {
  localDate,
  localTime,
  type TaskCaptureApplicationApi,
  type TaskCommandResult,
  type TaskCreateSession,
} from '../src/tasks';
import type { InteractionOwnershipPort } from '../src/ui/interactionOwnership';
import { CaptureSurface } from '../src/ui/taskCapture/CaptureSurface';
import type { CaptureContext, CaptureTarget } from '../src/ui/taskCapture/CaptureTargetResolver';
import { CaptureTargetResolver } from '../src/ui/taskCapture/CaptureTargetResolver';
import {
  QuickCaptureCoordinator,
  type QuickCapturePhase,
} from '../src/ui/taskCapture/QuickCaptureCoordinator';
import { TaskCaptureController } from '../src/ui/taskCapture/TaskCaptureController';
import { cssDeclarations, cssDeclarationText } from './cssHelpers';
import {
  cssRuleParts,
  deferred,
  expectDefined,
  flushMicrotasks,
  stripCssComments,
  task,
} from './helpers';
import { smartHarness } from './support/taskInputHarness';

async function loadStylesFixture(): Promise<string> {
  if (!Platform.isDesktop) throw new Error('CSS fixture requires the desktop test runtime');
  const fileSystem = await import('node:fs');
  const nodePath = await import('node:path');
  return fileSystem.readFileSync(nodePath.resolve(import.meta.dirname, '..', 'styles.css'), 'utf8');
}

const css = await loadStylesFixture();

function declarationsFor(selector: string): string {
  const matches = cssRuleParts(stripCssComments(css)).filter((rule) => rule.selector === selector);
  return matches[matches.length - 1]?.declarations ?? '';
}

const success = (): TaskCommandResult => ({
  type: 'ok',
  changed: true,
  outcome: {
    type: 'task',
    task: task({ title: 'Captured', source: { filePath: 'Inbox.md', line: 2 } }),
  },
});

function readySession(
  execute: TaskCreateSession['execute'] = async () => success(),
): TaskCreateSession {
  return {
    preview: () => ({ type: 'unavailable' as const, cause: 'preview-capability' as const }),
    type: 'ready',
    destination: { filePath: 'Inbox.md', insertion: { type: 'append' } },
    execute,
  };
}

function target(
  context: CaptureContext,
  label = 'Frozen target',
  execute: TaskCreateSession['execute'] = async () => success(),
): CaptureTarget {
  return {
    label,
    context,
    session: readySession(execute),
    markdownPrefix: '',
    markdownSuffixes: [],
  };
}

interface Harness {
  readonly coordinator: QuickCaptureCoordinator;
  readonly host: HTMLElement;
  readonly resolveTarget: ReturnType<
    typeof vi.fn<(context: CaptureContext) => Promise<CaptureTarget>>
  >;
  readonly acquire: ReturnType<typeof vi.fn<InteractionOwnershipPort<ShortcutActionId>['acquire']>>;
  readonly release: ReturnType<typeof vi.fn>;
  readonly onResult: ReturnType<typeof vi.fn>;
  setContext(context: CaptureContext): void;
}

const mounted: HTMLElement[] = [];
const coordinators: QuickCaptureCoordinator[] = [];

function harness(
  resolution: (context: CaptureContext) => Promise<CaptureTarget> = async (context) =>
    target(context),
): Harness {
  const host = createDiv();
  host.className = 'abyss-quick-capture-host';
  document.body.appendChild(host);
  mounted.push(host);
  let context: CaptureContext = { type: 'list', selection: 'today' };
  const resolveTarget = vi.fn(resolution);
  const release = vi.fn();
  const acquire = vi.fn(() => ({ release }));
  const onResult = vi.fn();
  const coordinator = new QuickCaptureCoordinator({
    host,
    context: () => context,
    resolveTarget,
    interactionOwnership: { acquire },
    onResult,
  });
  coordinators.push(coordinator);
  return {
    coordinator,
    host,
    resolveTarget,
    acquire,
    release,
    onResult,
    setContext: (next) => {
      context = next;
    },
  };
}

afterEach(() => {
  for (const coordinator of coordinators.splice(0)) coordinator.destroy();
  for (const element of mounted.splice(0)) element.remove();
  vi.restoreAllMocks();
});

async function open(h: Harness): Promise<HTMLInputElement> {
  h.coordinator.openOrFocus();
  await flushMicrotasks(0);
  return expectDefined(h.host.querySelector<HTMLInputElement>('.abyss-quick-capture-input'));
}

function phase(h: Harness): QuickCapturePhase {
  return h.coordinator.phase;
}

describe('QuickCaptureCoordinator', () => {
  it('keeps compact overlays below the retained task header without a dedicated controls row', () => {
    expect(declarationsFor('.abyss-layout')).not.toContain('--abyss-compact-controls-height');
    expect(declarationsFor('.abyss-compact-pane-controls')).toBe('');
    expect(
      declarationsFor(
        ':is(.abyss-layout--tasks, .abyss-layout--rules) > .abyss-right.is-compact-open',
      ),
    ).toContain(
      'inset-block: var(--abyss-compact-overlay-top, var(--abyss-center-toolbar-height)) 0',
    );
    expect(
      declarationsFor(
        ':is(.abyss-layout--tasks, .abyss-layout--statistics) > .abyss-left.is-compact-open',
      ),
    ).toContain(
      'inset-block: var(--abyss-compact-overlay-top, var(--abyss-center-toolbar-height)) 0',
    );
  });

  it('lets narrow task-header controls wrap only when their content requires it', () => {
    const compactControls = cssDeclarationText(css, '.abyss-task-header .abyss-center-controls');

    expect(compactControls).toContain('flex: 1 1 auto');
    expect(compactControls).toContain('min-inline-size: 0');
    expect(compactControls).toContain('flex-wrap: wrap');
    expect(compactControls).not.toContain('flex: 1 1 100%');
    expect(compactControls).not.toContain('margin-inline-start: 0');
  });

  it('reserves the native header above global quick capture only when native bars are active', () => {
    const native = declarationsFor('body.has-native-chrome .abyss-global-quick-capture');
    expect(native).toContain('var(--safe-area-inset-top');
    expect(native).toContain('var(--view-header-height, var(--size-4-16))');
    expect(declarationsFor('.abyss-global-quick-capture')).not.toContain('--view-header-height');
  });

  it('keeps the stable host out of flow and width-clamped with theme-token styling', () => {
    const layoutRules = declarationsFor('.abyss-layout');
    const shellRules = declarationsFor('.abyss-center-shell');
    const hostRules = declarationsFor('.abyss-quick-capture-host');
    const activeRules = declarationsFor('.abyss-quick-capture-host:not(:empty)');
    const surfaceRules = declarationsFor('.abyss-quick-capture-host > .abyss-capture-surface');

    expect(layoutRules).toMatch(/container-type:\s*inline-size/u);
    expect(layoutRules).toMatch(/container-name:\s*abyss-panel-layout/u);
    expect(shellRules).toMatch(/position:\s*relative/u);
    expect(shellRules).toMatch(/display:\s*flex/u);
    expect(shellRules).toMatch(/min-inline-size:\s*0/u);
    expect(hostRules).toMatch(/position:\s*absolute/u);
    expect(hostRules).toContain('inset-inline: var(--size-4-4, 1rem)');
    expect(declarationsFor('.abyss-global-quick-capture')).toContain(
      'inset-inline: max(var(--size-4-4), env(safe-area-inset-left), env(safe-area-inset-right))',
    );
    expect(hostRules).toMatch(/inline-size:\s*auto/u);
    expect(hostRules).toMatch(/max-inline-size:\s*36rem/u);
    expect(hostRules).toMatch(/margin-inline:\s*auto/u);
    expect(hostRules).not.toMatch(/translateX/u);
    expect(hostRules).toMatch(/pointer-events:\s*none/u);
    expect(activeRules).toMatch(/pointer-events:\s*auto/u);
    expect(surfaceRules).toContain('var(--background-primary)');
    expect(surfaceRules).toContain('var(--background-modifier-border)');
    expect(surfaceRules).not.toMatch(/#[\da-f]{3,8}|(?:rgb|hsl)a?\(/iu);
    expect(css).toMatch(
      /@container\s+abyss-panel-layout\s*\(max-width:\s*58rem\)[\s\S]*?:is\(\.abyss-layout--tasks,\s*\.abyss-layout--rules\)\s*>\s*\.abyss-right:not\(\.is-compact-open\)\s*\{[\s\S]*?display:\s*none/u,
    );
    expect(css).toMatch(
      /@container\s+abyss-panel-layout\s*\(max-width:\s*38rem\)[\s\S]*?:is\(\.abyss-layout--tasks,\s*\.abyss-layout--statistics\)\s*>\s*\.abyss-left:not\(\.is-compact-open\)\s*\{[\s\S]*?display:\s*none/u,
    );
    expect(css).toMatch(
      /:is\(\.abyss-layout--tasks,\s*\.abyss-layout--rules\)\s*>\s*\.abyss-right\.is-compact-open\s*\{[\s\S]*?position:\s*absolute[\s\S]*?z-index:/u,
    );
    expect(
      cssDeclarationText(
        css,
        ':is(.abyss-layout--tasks, .abyss-layout--statistics, .abyss-layout--project-dashboard) button.abyss-compact-pane-button.is-compact-available',
      ),
    ).toContain('display: inline-flex');
  });

  it('keeps the hovered Q input on the menu surface and uses one softened theme accent for focus', () => {
    expect(declarationsFor('.abyss-capture-input-shell')).toContain('background: inherit');
    expect(declarationsFor('.abyss-capture-input-shell .abyss-capture-input')).toContain(
      'background: inherit',
    );
    const focus = declarationsFor('.abyss-capture-input-shell:focus-within');
    expect(focus).toMatch(
      /border-color:\s*color-mix\(\s*in srgb,\s*var\(--interactive-accent\) \d+%,\s*var\(--background-modifier-border\)\s*\)/u,
    );
    expect(focus).toContain('box-shadow: none');
  });

  it('uses the host UI type scale for both Q inputs and their captions', () => {
    const size = (selector: string) =>
      cssDeclarations(css, selector, true)
        .reverse()
        .find((rule) => rule.prop === 'font-size')?.value;
    const input = size('.abyss-quick-capture-host .abyss-capture-input');
    expect(input).toBe('var(--font-ui-medium)');
    expect(size('.abyss-capture-input-shell .abyss-capture-input') ?? input).toBe(input);
    expect(size('.abyss-quick-capture-host .abyss-capture-metadata')).toBe(
      'var(--font-ui-smaller)',
    );
    expect(size('.abyss-command-phase')).toBe('var(--font-ui-smaller)');
  });

  it('hides the caret only on a recording Q input that is still empty', () => {
    expect(declarationsFor('.abyss-capture-input[data-recording]:placeholder-shown')).toContain(
      'caret-color: transparent',
    );
  });

  it('owns one closed → resolving → open transition and focuses the mounted surface', async () => {
    const pending = deferred<CaptureTarget>();
    const h = harness(() => pending.promise);

    h.coordinator.openOrFocus();

    expect(phase(h)).toBe('resolving');
    expect(h.resolveTarget).toHaveBeenCalledOnce();
    expect(h.acquire).toHaveBeenCalledWith({
      blocksShortcuts: true,
      allowActions: ['openQuickCapture'],
    });
    pending.resolve(target({ type: 'list', selection: 'today' }));
    await flushMicrotasks(0);

    const input = h.host.querySelector<HTMLInputElement>('.abyss-quick-capture-input');
    expect(phase(h)).toBe('open');
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
    expect(h.host.querySelectorAll('.abyss-capture-surface')).toHaveLength(1);
  });

  it('cancels a resolving generation on an outside pointer and ignores its late target', async () => {
    const pending = deferred<CaptureTarget>();
    const h = harness(() => pending.promise);
    const outside = document.body.appendChild(createEl('button'));
    mounted.push(outside);
    h.coordinator.openOrFocus();

    outside.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
    pending.resolve(target({ type: 'list', selection: 'today' }));
    await flushMicrotasks(0);

    expect(phase(h)).toBe('closed');
    expect(h.host.childElementCount).toBe(0);
    expect(h.release).toHaveBeenCalledOnce();
  });

  it('makes repeated Q idempotent while resolving and refocuses without resolving again when open', async () => {
    const pending = deferred<CaptureTarget>();
    const h = harness(() => pending.promise);
    const external = document.body.appendChild(createDiv());
    external.tabIndex = 0;
    mounted.push(external);

    h.coordinator.openOrFocus();
    h.coordinator.openOrFocus();

    expect(h.resolveTarget).toHaveBeenCalledOnce();
    expect(h.acquire).toHaveBeenCalledOnce();
    pending.resolve(target({ type: 'list', selection: 'today' }));
    await flushMicrotasks(0);
    const input = expectDefined(
      h.host.querySelector<HTMLInputElement>('.abyss-quick-capture-input'),
    );
    external.focus();

    h.coordinator.openOrFocus();

    expect(document.activeElement).toBe(input);
    expect(h.resolveTarget).toHaveBeenCalledOnce();
    expect(h.host.querySelectorAll('.abyss-capture-surface')).toHaveLength(1);
  });

  it.each(['', '   '])(
    'dismisses ordinary empty Enter (%j) and restores the opener',
    async (value) => {
      const opener = document.body.createEl('button');
      mounted.push(opener);
      opener.focus();
      const execute = vi.fn<TaskCreateSession['execute']>(async () => success());
      const h = harness(async (context) => target(context, 'Empty', execute));
      const input = await open(h);
      input.value = value;
      input.dispatchEvent(new Event('input'));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }));
      expect(input.isConnected).toBe(true);
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
      expect(input.isConnected).toBe(false);
      expect(document.activeElement).toBe(opener);
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it('submits edited text and dismisses an untouched date hint on the next Enter', async () => {
    const opener = document.body.createEl('button');
    mounted.push(opener);
    opener.focus();
    const execute = vi.fn<TaskCreateSession['execute']>(async () => success());
    const resolver = new CaptureTargetResolver(
      { planCreate: async () => readySession(execute) },
      DEFAULT_SETTINGS,
      () => localDate('2026-10-14'),
    );
    const h = harness((context) => resolver.resolve(context));
    h.setContext({ type: 'list', selection: 'today', date: localDate('2026-10-16') });
    const input = await open(h);
    expect(input.value).toBe(' 📅 2026-10-16');
    input.value = `Review${input.value}`;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flushMicrotasks(0);
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ markdownBody: 'Review 📅 2026-10-16' }),
    );
    expect(input.value).toBe(' 📅 2026-10-16');
    expect(input.isConnected).toBe(true);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(input.isConnected).toBe(false);
    expect(document.activeElement).toBe(opener);
    expect(execute).toHaveBeenCalledOnce();
  });

  it('returns to an editor adopted from the main window by a popout on empty Enter', async () => {
    const frame = document.body.createEl('iframe');
    mounted.push(frame);
    const doc = expectDefined(frame.contentDocument);
    const h = harness();
    const opener = document.body.createEl('textarea');
    opener.value = 'Selected text';
    doc.body.append(opener, h.host);
    opener.focus();
    opener.setSelectionRange(2, 6);
    const input = await open(h);
    expect(doc.activeElement).toBe(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(doc.activeElement).toBe(opener);
    expect([opener.selectionStart, opener.selectionEnd]).toEqual([2, 6]);
  });

  it('cancels a pending resolution with Escape and ignores a late failure', async () => {
    const pending = deferred<void>();
    const h = harness(async () => {
      await pending.promise;
      throw new Error('secret');
    });
    const errors = vi.spyOn(console, 'error');
    h.coordinator.openOrFocus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    expect(phase(h)).toBe('closed');
    pending.resolve();
    await flushMicrotasks(0);
    expect(errors).not.toHaveBeenCalled();
    expect(h.release).toHaveBeenCalledOnce();
  });

  it('closes an empty capture only for an outside pointer and releases its owner once', async () => {
    const h = harness();
    await open(h);
    const outside = document.body.appendChild(createEl('button'));
    mounted.push(outside);
    const pointer = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });

    outside.dispatchEvent(pointer);

    expect(pointer.defaultPrevented).toBe(false);
    expect(phase(h)).toBe('closed');
    expect(h.host.childElementCount).toBe(0);
    expect(h.release).toHaveBeenCalledOnce();
  });

  it('keeps an empty programmatic blur open so repeated Q can refocus the same surface', async () => {
    const h = harness();
    const input = await open(h);
    const outside = document.body.appendChild(createEl('button'));
    mounted.push(outside);

    input.blur();
    expect(phase(h)).toBe('open');
    expect(h.release).not.toHaveBeenCalled();

    outside.focus();
    h.coordinator.openOrFocus();

    expect(document.activeElement).toBe(input);
    expect(h.resolveTarget).toHaveBeenCalledOnce();
    expect(h.host.querySelectorAll('.abyss-capture-surface')).toHaveLength(1);
  });

  it('submits one frozen draft on non-empty outside blur and closes without focus theft', async () => {
    const execute = vi.fn<TaskCreateSession['execute']>(async () => success());
    const h = harness(async (context) => target(context, 'Frozen blur target', execute));
    const input = await open(h);
    const outside = document.body.appendChild(createEl('button'));
    mounted.push(outside);
    input.value = '  pointer blur draft  ';
    input.dispatchEvent(new Event('input', { bubbles: true }));

    outside.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
    outside.focus();
    await flushMicrotasks(0);

    expect(execute).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledWith({ markdownBody: 'pointer blur draft' });
    expect(phase(h)).toBe('closed');
    expect(document.activeElement).toBe(outside);
    expect(h.release).toHaveBeenCalledOnce();
  });

  it('preserves the exact draft and error after one failed outside-blur submission', async () => {
    const execute = vi.fn<TaskCreateSession['execute']>(async () => ({
      type: 'io-error',
      cause: 'repository-error',
      contentState: 'unknown',
    }));
    const h = harness(async (context) => target(context, 'Failed blur target', execute));
    const input = await open(h);
    const outside = document.body.appendChild(createEl('button'));
    mounted.push(outside);
    input.value = '  exact failed draft  ';
    input.dispatchEvent(new Event('input', { bubbles: true }));

    outside.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
    outside.focus();
    await flushMicrotasks(0);

    expect(execute).toHaveBeenCalledOnce();
    expect(phase(h)).toBe('open');
    expect(input.value).toBe('  exact failed draft  ');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(outside);
    expect(h.release).not.toHaveBeenCalled();

    const laterOutside = document.body.appendChild(createEl('button'));
    mounted.push(laterOutside);
    laterOutside.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
    laterOutside.focus();
    await flushMicrotasks(0);
    expect(execute).toHaveBeenCalledOnce();

    h.coordinator.openOrFocus();
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    await flushMicrotasks(0);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('treats an outside pointer during Enter submission as blur intent without duplicating', async () => {
    const pending = deferred<TaskCommandResult>();
    const execute = vi.fn<TaskCreateSession['execute']>(() => pending.promise);
    const h = harness(async (context) => target(context, 'Pending pointer target', execute));
    const input = await open(h);
    const outside = document.body.appendChild(createEl('button'));
    mounted.push(outside);
    input.value = 'pending once';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );

    outside.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
    outside.focus();
    pending.resolve(success());
    await flushMicrotasks(0);

    expect(execute).toHaveBeenCalledOnce();
    expect(phase(h)).toBe('closed');
    expect(document.activeElement).toBe(outside);
    expect(h.release).toHaveBeenCalledOnce();
  });

  it('removes the outside-pointer policy from closed, stale, and destroyed generations', async () => {
    const firstExecute = vi.fn<TaskCreateSession['execute']>(async () => success());
    const secondExecute = vi.fn<TaskCreateSession['execute']>(async () => success());
    let request = 0;
    const h = harness(async (context) =>
      target(
        context,
        request++ === 0 ? 'First' : 'Second',
        request === 1 ? firstExecute : secondExecute,
      ),
    );
    const first = await open(h);
    first.value = 'stale draft';
    first.dispatchEvent(new Event('input', { bubbles: true }));
    h.coordinator.close();
    const second = await open(h);
    second.value = 'winning draft';
    second.dispatchEvent(new Event('input', { bubbles: true }));
    const outside = document.body.appendChild(createEl('button'));
    mounted.push(outside);

    outside.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
    outside.focus();
    await flushMicrotasks(0);

    expect(firstExecute).not.toHaveBeenCalled();
    expect(secondExecute).toHaveBeenCalledOnce();
    expect(h.release).toHaveBeenCalledTimes(2);

    h.coordinator.destroy();
    outside.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
    expect(secondExecute).toHaveBeenCalledOnce();
    expect(h.release).toHaveBeenCalledTimes(2);
  });

  it('freezes a mutable navigation context before target resolution awaits', async () => {
    const pending = deferred<CaptureTarget>();
    const selection = { type: 'tag', tag: '#frozen' } as const;
    const h = harness(() => pending.promise);
    h.setContext({ type: 'list', selection });

    h.coordinator.openOrFocus();
    (selection as { tag: string }).tag = '#changed';
    h.setContext({ type: 'default', source: 'search' });

    expect(h.resolveTarget).toHaveBeenCalledWith({
      type: 'list',
      selection: { type: 'tag', tag: '#frozen' },
    });
    pending.resolve(target({ type: 'list', selection: { type: 'tag', tag: '#frozen' } }));
    await flushMicrotasks(0);
    expect(h.host.querySelector('.abyss-capture-destination')?.textContent).toBe('Frozen target');
  });

  it('keeps the Calendar context frozen across a deferred plan', async () => {
    const planned = deferred<TaskCreateSession>();
    const execute = vi.fn<TaskCreateSession['execute']>(async () => success());
    const application: TaskCaptureApplicationApi = {
      planCreate: vi.fn(() => planned.promise),
    };
    const settings = structuredClone(DEFAULT_SETTINGS);
    let today = localDate('2026-10-14');
    const resolver = new CaptureTargetResolver(application, settings, () => today);
    const h = harness((context) => resolver.resolve(context));
    h.setContext({ type: 'default', source: 'calendar', date: localDate('2026-10-16') });

    h.coordinator.openOrFocus();
    today = localDate('2026-10-15');
    h.setContext({ type: 'default', source: 'calendar', date: localDate('2026-10-17') });
    planned.resolve(readySession(execute));
    await flushMicrotasks(0);
    const input = expectDefined(
      h.host.querySelector<HTMLInputElement>('.abyss-quick-capture-input'),
    );
    input.value = 'draft';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    await flushMicrotasks(0);

    expect(execute).toHaveBeenCalledWith({
      markdownBody: 'draft',
      initial: { due: { type: 'set', value: localDate('2026-10-16') } },
    });
    expect(h.resolveTarget).toHaveBeenCalledWith({
      type: 'default',
      source: 'calendar',
      date: '2026-10-16',
    });
  });

  it.each([
    ['plain', 'Draft', undefined, '2026-10-16'],
    ['typed', 'Draft 📅 2026-10-20', undefined, '2026-10-20'],
    ['manual', 'Draft', '2026-10-21', '2026-10-21'],
    ['natural clock', 'Draft tomorrow', undefined, '2026-10-15'],
  ] as const)(
    'preserves %s planning precedence over calendar context',
    async (_name, raw, manual, due) => {
      const h = await smartHarness(
        {},
        {
          resolveContext: { type: 'default', source: 'calendar', date: localDate('2026-10-16') },
          reference: {
            epochMs: Date.parse('2026-10-14T12:00:00+07:00'),
            localDate: localDate('2026-10-14'),
            localTime: localTime('12:00'),
            second: 0,
            offsetMinutes: 420,
          },
        },
      );
      try {
        h.controller.setDraft(raw);
        if (manual !== undefined)
          h.controller.applyMetadataAction({
            type: 'select-date',
            role: 'due',
            value: localDate(manual),
          });
        await h.controller.submit('enter');
        expect(h.readCanonicalRoot(h.repository.content('tasks.md') ?? '').planning.due).toBe(due);
        expect(h.readReference).toHaveReturnedWith(
          expect.objectContaining({ localDate: '2026-10-14' }),
        );
      } finally {
        h.controller.destroy();
      }
    },
  );

  it('ignores a resolution after close or destroy and releases its resolving token once', async () => {
    const closePending = deferred<CaptureTarget>();
    const closed = harness(() => closePending.promise);
    closed.coordinator.openOrFocus();
    closed.coordinator.close();
    closed.coordinator.close();
    closePending.resolve(target({ type: 'list', selection: 'today' }));

    const destroyPending = deferred<CaptureTarget>();
    const destroyed = harness(() => destroyPending.promise);
    destroyed.coordinator.openOrFocus();
    destroyed.coordinator.destroy();
    destroyed.coordinator.destroy();
    destroyPending.resolve(target({ type: 'list', selection: 'today' }));
    await flushMicrotasks(0);

    expect(phase(closed)).toBe('closed');
    expect(phase(destroyed)).toBe('closed');
    expect(closed.host.children).toHaveLength(0);
    expect(destroyed.host.children).toHaveLength(0);
    expect(closed.release).toHaveBeenCalledOnce();
    expect(destroyed.release).toHaveBeenCalledOnce();
  });

  it('lets only the newest generation mount when an older resolution arrives late', async () => {
    const first = deferred<CaptureTarget>();
    const second = deferred<CaptureTarget>();
    let request = 0;
    const h = harness(() => (++request === 1 ? first.promise : second.promise));

    h.coordinator.openOrFocus();
    h.coordinator.close();
    h.coordinator.openOrFocus();
    second.resolve(target({ type: 'default', source: 'search' }, 'Winning target'));
    await flushMicrotasks(0);
    first.resolve(target({ type: 'list', selection: 'today' }, 'Stale target'));
    await flushMicrotasks(0);

    expect(phase(h)).toBe('open');
    expect(h.resolveTarget).toHaveBeenCalledTimes(2);
    expect(h.host.querySelectorAll('.abyss-capture-surface')).toHaveLength(1);
    expect(h.host.querySelector('.abyss-capture-destination')?.textContent).toBe('Winning target');
  });

  it('destroys the winning controller and surface and releases ownership exactly once', async () => {
    const surfaceDestroy = vi.spyOn(CaptureSurface.prototype, 'destroy');
    const controllerDestroy = vi.spyOn(TaskCaptureController.prototype, 'destroy');
    const h = harness();
    await open(h);

    h.coordinator.close();
    h.coordinator.close();
    h.coordinator.destroy();

    expect(surfaceDestroy).toHaveBeenCalledOnce();
    expect(controllerDestroy).toHaveBeenCalledOnce();
    expect(h.release).toHaveBeenCalledOnce();
    expect(h.host.children).toHaveLength(0);
    expect(phase(h)).toBe('closed');
  });

  it('contains a rejected target resolution and returns to closed ownership', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const notices = vi.spyOn(
      Notice.prototype as unknown as { constructor__(message: string): void },
      'constructor__',
    );
    const h = harness(async () => await Promise.reject(new Error('target failed')));

    h.coordinator.openOrFocus();
    await flushMicrotasks(0);

    expect(phase(h)).toBe('closed');
    expect(h.release).toHaveBeenCalledOnce();
    expect(h.host.children).toHaveLength(0);
    expect(errors).toHaveBeenCalledOnce();
    expect(notices).toHaveBeenCalledOnce();
    expect(notices.mock.calls[0]?.[0]).toMatch(/quick capture/iu);
    expect(String(errors.mock.calls)).not.toContain('target failed');
    expect(String(notices.mock.calls)).not.toContain('target failed');
  });

  it('keeps Enter and Escape owned by the capture surface', async () => {
    const execute = vi.fn<TaskCreateSession['execute']>(async () => success());
    const h = harness(async (context) => target(context, 'Surface target', execute));
    const input = await open(h);
    input.value = 'captured';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const enter = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });

    input.dispatchEvent(enter);
    await flushMicrotasks(0);

    expect(enter.defaultPrevented).toBe(true);
    expect(execute).toHaveBeenCalledOnce();
    const escape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(phase(h)).toBe('closed');
  });

  it.each(['task card', 'rail control'] as const)(
    'restores the connected %s origin after Escape dismissal',
    async (kind) => {
      const origin = document.body.appendChild(createEl('button'));
      origin.className = kind === 'task card' ? 'abyss-task-card' : 'abyss-rail-btn';
      mounted.push(origin);
      origin.focus();
      const h = harness();
      const input = await open(h);

      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );

      expect(phase(h)).toBe('closed');
      expect(document.activeElement).toBe(origin);
    },
  );

  it('does not restore a disconnected origin after Escape dismissal', async () => {
    const origin = document.body.appendChild(createEl('button'));
    origin.focus();
    const h = harness();
    const input = await open(h);
    origin.remove();

    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );

    expect(phase(h)).toBe('closed');
    expect(document.activeElement).not.toBe(origin);
  });

  it('restores the origin when Escape requests close during a successful pending submit', async () => {
    const pending = deferred<TaskCommandResult>();
    const origin = document.body.appendChild(createEl('button'));
    mounted.push(origin);
    origin.focus();
    const h = harness(async (context) => target(context, 'Pending target', () => pending.promise));
    const input = await open(h);
    input.value = 'pending capture';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );

    expect(phase(h)).toBe('open');
    pending.resolve(success());
    await flushMicrotasks(0);

    expect(phase(h)).toBe('closed');
    expect(document.activeElement).toBe(origin);
  });

  it('does not steal focus back when the user moves elsewhere after pending Escape', async () => {
    const pending = deferred<TaskCommandResult>();
    const origin = document.body.appendChild(createEl('button'));
    const elsewhere = document.body.appendChild(createEl('button'));
    mounted.push(origin, elsewhere);
    origin.focus();
    const h = harness(async (context) => target(context, 'Pending target', () => pending.promise));
    const input = await open(h);
    input.value = 'pending capture';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    elsewhere.focus();

    pending.resolve(success());
    await flushMicrotasks(0);

    expect(phase(h)).toBe('closed');
    expect(document.activeElement).toBe(elsewhere);
  });

  it('does not restore focus during destroy teardown', async () => {
    const origin = document.body.appendChild(createEl('button'));
    const elsewhere = document.body.appendChild(createEl('button'));
    mounted.push(origin, elsewhere);
    origin.focus();
    const h = harness();
    await open(h);
    elsewhere.focus();

    h.coordinator.destroy();

    expect(document.activeElement).toBe(elsewhere);
  });
});

it('remounts a migrated surface while retaining the controller and in-flight operation', async () => {
  const pending = deferred<TaskCommandResult>();
  const execute = vi.fn(() => pending.promise);
  const h = harness(async (context) => target(context, 'Migration', execute));
  const first = await open(h);
  first.value = 'Migrating draft';
  first.dispatchEvent(new Event('input'));
  first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
  const destroys = vi.spyOn(TaskCaptureController.prototype, 'destroy');
  h.coordinator.onWindowMigrated();
  const second = expectDefined(h.host.querySelector<HTMLInputElement>('input'));
  expect(second).not.toBe(first);
  expect(second.value).toBe('Migrating draft');
  expect(second.readOnly).toBe(true);
  expect(destroys).not.toHaveBeenCalled();
  pending.resolve(success());
  await flushMicrotasks(0);
  expect(execute).toHaveBeenCalledOnce();
  expect(h.onResult).toHaveBeenCalledOnce();
  expect(h.resolveTarget).toHaveBeenCalledOnce();
  expect(h.acquire).toHaveBeenCalledOnce();
});
