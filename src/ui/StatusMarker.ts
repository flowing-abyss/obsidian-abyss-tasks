import { setIcon, setTooltip } from 'obsidian';
import { uiText } from '../languages/messages';
import type { StatusRegistry } from '../status/StatusRegistry';
import type { TaskOccurrenceCompletion, TaskPriority } from '../tasks';
import { labelWithElement } from './guardedDomWrites';

interface Opts {
  // Structural type: only statusSymbol/priority are read, so Task/SubTask
  // satisfy this without a cast, and callers needing a fake stand-in task
  // (menus/previews) can pass a plain object literal instead of a cast.
  task: { statusSymbol: string; priority?: TaskPriority };
  registry: StatusRegistry;
  interactive?: boolean | 'menu';
  tooltip?: boolean;
  completionBlocked?: boolean;
  completion?: TaskOccurrenceCompletion;
  completionHint?: string;
  onLeftClick: () => void;
  onBlockedClick?: () => void;
  onContextMenu: (ev: MouseEvent) => void;
}

// Lucide icons are identical for every marker sharing an icon id; building the
// svg via `setIcon` once and cloning it is far cheaper than re-running
// `setIcon` for every marker (hundreds in a non-virtualized calendar view).
const ICON_CACHE = new Map<string, SVGElement>();

function getLucideIcon(iconId: string): SVGElement | null {
  let svg = ICON_CACHE.get(iconId);
  if (svg == null) {
    const scratch = createFragment().createSpan();
    setIcon(scratch, iconId);
    svg = scratch.querySelector('svg') ?? undefined;
    if (svg == null) return null;
    ICON_CACHE.set(iconId, svg);
  }
  return svg.cloneNode(true) as SVGElement;
}

const semanticUpdates = new WeakMap<HTMLElement, (label: string, isDone: boolean) => void>();

const completionBlockUpdates = new WeakMap<HTMLElement, (blocked: boolean) => void>();

export function setStatusMarkerCompletionBlocked(marker: HTMLElement, blocked: boolean): void {
  completionBlockUpdates.get(marker)?.(blocked);
}

const occurrenceCompletionUpdates = new WeakMap<
  HTMLElement,
  (completion: TaskOccurrenceCompletion, hint: string) => void
>();

export function setStatusMarkerOccurrenceCompletion(
  marker: HTMLElement,
  completion: TaskOccurrenceCompletion,
  hint: string,
): void {
  occurrenceCompletionUpdates.get(marker)?.(completion, hint);
}

function bindContextMenu(control: HTMLElement, onContextMenu: (event: MouseEvent) => void): void {
  control.oncontextmenu = (event) => {
    event.preventDefault();
    event.stopPropagation();
    onContextMenu(event);
  };
}

const blockedHint = (): string => uiText('completePrerequisiteTasksOrRemoveTheDependency');

function setControlSemantics(
  control: HTMLElement,
  state: { label: string; isDone: boolean },
  hints: readonly string[],
  accessibleName?: HTMLElement,
): void {
  const suffix = hints.length > 0 ? `. ${hints.join(' ')}` : '';
  const name = uiText('taskStatusValueValue', { label: state.label, suffix });
  control.setAttrs({
    role: 'checkbox',
    'aria-checked': String(state.isDone),
    tabindex: '0',
  });
  if (hints.length > 0) control.setAttribute('aria-disabled', 'true');
  else control.removeAttribute('aria-disabled');
  if (accessibleName !== undefined) {
    accessibleName.setText(name);
    labelWithElement(control, accessibleName);
  } else {
    control.setAttribute('aria-label', name);
    setTooltip(control, name);
  }
}

function wrapStatusMarker(marker: HTMLElement): HTMLElement | undefined {
  const wrapper = marker.parentElement?.createSpan({ cls: 'abyss-status-control' });
  if (wrapper === undefined) return undefined;
  marker.before(wrapper);
  wrapper.append(marker);
  for (const attr of [
    'role',
    'aria-checked',
    'aria-label',
    'aria-labelledby',
    'aria-disabled',
    'tabindex',
  ])
    marker.removeAttribute(attr);
  marker.setAttribute('aria-hidden', 'true');
  return wrapper;
}

function activateMarker(
  event: MouseEvent,
  opts: Opts,
  blocked: boolean,
  continuation: boolean,
): void {
  event.preventDefault();
  event.stopPropagation();
  if (continuation) return;
  if (blocked) opts.onBlockedClick?.();
  else opts.onLeftClick();
}

function makeMarkerInteractive(
  marker: HTMLElement,
  presentation: { label: string; isDone: boolean },
  opts: Opts,
): void {
  let state = presentation;
  const { onLeftClick, onContextMenu } = opts;
  let blocked = false;
  let continuation = false;
  let completionHint = '';
  let wrapper: HTMLElement | undefined;
  // Obsidian shows aria-label on hover. Keep the referenced name outside the
  // icon so refreshing it or moving it into a blocked wrapper preserves the name.
  const name = opts.tooltip === false ? marker.parentElement?.createSpan() : undefined;
  if (name !== undefined) name.hidden = true;
  const control = (): HTMLElement => wrapper ?? marker;
  const semantics = (element: HTMLElement): void => {
    const hints = [];
    if (blocked) hints.push(blockedHint());
    if (continuation) hints.push(completionHint);
    setControlSemantics(element, state, hints, name);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    // Dependency-only keyboard activation retains the command's confirmation path.
    if (!event.repeat && !continuation) onLeftClick();
  };
  const onPointer = (event: Event): void => {
    if (!blocked && !continuation) return;
    event.preventDefault();
    event.stopPropagation();
    wrapper?.focus({ preventScroll: true });
  };
  const bind = (control: HTMLElement): void => {
    control.onclick = (event) => {
      activateMarker(event, opts, blocked, continuation);
    };
    bindContextMenu(control, onContextMenu);
    control.onkeydown = onKeyDown;
    control.onpointerdown = onPointer;
    control.ontouchstart = onPointer;
  };
  const refresh = (): void => {
    const focused = marker.ownerDocument.activeElement === control();
    marker.classList.toggle('abyss-status-marker--blocked', blocked);
    marker.classList.toggle('abyss-status-marker--continuation', continuation);
    if (blocked || continuation) {
      if (wrapper === undefined) {
        wrapper = wrapStatusMarker(marker);
        if (wrapper === undefined) return;
        bind(wrapper);
      }
    } else if (wrapper !== undefined) {
      wrapper.before(marker);
      wrapper.remove();
      wrapper = undefined;
      marker.removeAttribute('aria-hidden');
    }
    semantics(control());
    if (focused) control().focus({ preventScroll: true });
  };
  semanticUpdates.set(marker, (nextLabel, nextDone) => {
    state = { label: nextLabel, isDone: nextDone };
    semantics(control());
  });
  semantics(marker);
  bind(marker);
  completionBlockUpdates.set(marker, (next) => {
    if (blocked === next) return;
    blocked = next;
    refresh();
  });
  occurrenceCompletionUpdates.set(marker, (completion, hint) => {
    const next = completion.kind === 'continuation';
    if (continuation === next && completionHint === hint) return;
    continuation = next;
    completionHint = hint;
    refresh();
  });
}

function setMarkerMetadata(
  marker: HTMLElement,
  presentation: { id: string; type: string },
  priority: TaskPriority | undefined,
): void {
  marker.removeAttribute('data-priority');
  marker.setAttrs({
    'data-status': presentation.id,
    'data-status-type': presentation.type,
    ...(priority != null && priority !== 'D' ? { 'data-priority': priority } : {}),
  });
}

function renderMarkerIcon(
  marker: HTMLElement,
  statusSymbol: string,
  icon: string | undefined,
  hasDefinition: boolean,
): void {
  if (icon !== undefined && icon !== '') {
    const svg = getLucideIcon(icon);
    if (svg != null) marker.appendChild(svg);
  } else if (!hasDefinition) {
    const raw = statusSymbol.trim();
    if (raw !== '') marker.setText(raw);
  }
}

function markerPresentation(
  task: Opts['task'],
  registry: StatusRegistry,
): {
  id: string;
  type: string;
  label: string;
  icon: string | undefined;
  isDone: boolean;
  defined: boolean;
} {
  const def = registry.bySymbol(task.statusSymbol);
  return def == null
    ? {
        id: 'other',
        type: 'todo',
        label: task.statusSymbol,
        icon: undefined,
        isDone: false,
        defined: false,
      }
    : {
        id: def.id,
        type: def.type,
        label: def.name,
        icon: def.icon,
        isDone: def.type === 'done',
        defined: true,
      };
}

/** Refresh the existing marker and its owned accessibility wrapper without replacing focus. */
export function updateStatusMarker(
  marker: HTMLElement,
  opts: Pick<Opts, 'task' | 'registry' | 'completionBlocked' | 'completion' | 'completionHint'>,
): void {
  const presentation = markerPresentation(opts.task, opts.registry);
  setMarkerMetadata(marker, presentation, opts.task.priority);
  marker.empty();
  renderMarkerIcon(marker, opts.task.statusSymbol, presentation.icon, presentation.defined);
  semanticUpdates.get(marker)?.(presentation.label, presentation.isDone);
  setStatusMarkerCompletionBlocked(marker, opts.completionBlocked === true);
  setStatusMarkerOccurrenceCompletion(
    marker,
    opts.completion ?? { kind: 'allowed' },
    opts.completionHint ?? '',
  );
}

export function renderDraftStatusMarker(
  parent: HTMLElement,
  registry: StatusRegistry,
): HTMLElement {
  return renderStatusMarker(parent, {
    task: { statusSymbol: registry.defaultForType('todo')?.symbol ?? ' ' },
    registry,
    interactive: false,
    onLeftClick: () => {},
    onContextMenu: () => {},
  });
}

export function renderStatusMarker(parent: HTMLElement, opts: Opts): HTMLElement {
  const { task, registry, interactive = true, onContextMenu } = opts;
  const presentation = markerPresentation(task, registry);
  const el = parent.createSpan({ cls: 'abyss-status-marker' });
  if (interactive !== true) el.addClass('abyss-status-marker--inert');
  setMarkerMetadata(el, presentation, task.priority);
  renderMarkerIcon(el, task.statusSymbol, presentation.icon, presentation.defined);

  if (interactive === true) {
    makeMarkerInteractive(el, presentation, opts);
    setStatusMarkerCompletionBlocked(el, opts.completionBlocked === true);
    setStatusMarkerOccurrenceCompletion(
      el,
      opts.completion ?? { kind: 'allowed' },
      opts.completionHint ?? '',
    );
  } else if (interactive === 'menu') {
    completionBlockUpdates.set(el, (blocked) => {
      el.classList.toggle('abyss-status-marker--blocked', blocked);
      if (blocked) el.setAttribute('aria-description', blockedHint());
      else el.removeAttribute('aria-description');
    });
    setStatusMarkerCompletionBlocked(el, opts.completionBlocked === true);
    el.setAttrs({
      role: 'img',
      'aria-label': presentation.label,
      'aria-haspopup': 'menu',
      tabindex: 0,
    });
    el.onclick = (event) => {
      event.stopPropagation();
    };
    bindContextMenu(el, onContextMenu);
  }
  return el;
}
