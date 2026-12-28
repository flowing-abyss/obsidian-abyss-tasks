import type { App } from 'obsidian';
import type { AppState, ListSelection } from '../../app/AppState';
import { listSelectionToKey } from '../../app/listViewState';
import { uiFragment, uiText } from '../../languages/messages';
import type { CalendarSettings, TaskStatusDef } from '../../settings/types';
import type {
  LocalDate,
  TaskApplicationApi,
  TaskCaptureApplicationApi,
  TaskCommandResult,
  TaskNodeSnapshot,
} from '../../tasks';
import type { CreationRevealAuthority } from '../../ui/creation/CreationPresentationController';
import { isRealmHTMLElement } from '../../ui/domRealm';
import { runAsyncAction } from '../../ui/runAsyncAction';
import {
  CaptureRevealIntent,
  type CaptureRevealAuthority,
} from '../../ui/taskCapture/CaptureRevealIntent';
import { CaptureSurface } from '../../ui/taskCapture/CaptureSurface';
import {
  CaptureTargetResolver,
  commandBodyForCapture,
  type CaptureContext,
  type CaptureTarget,
} from '../../ui/taskCapture/CaptureTargetResolver';
import { renderAddTaskTrigger } from '../../ui/taskCapture/renderAddTaskTrigger';
import {
  TaskCaptureController,
  type CaptureSmartOptions,
} from '../../ui/taskCapture/TaskCaptureController';
import {
  describeTaskCreationResult,
  type CreationResultDescription,
} from '../../ui/taskCommandResult';
import {
  calendarCaptureHost,
  calendarCaptureInputClass,
  captureTargetForCalendarPlacement,
  isCalendarCapturePlacement,
  type CalendarCapturePlacement,
} from '../calendar/calendarCapturePlacement';

export type BarCapturePlacement =
  | { readonly type: 'list'; readonly selectionKey: string }
  | { readonly type: 'project'; readonly path: string };

export type PanelCapturePlacement =
  | BarCapturePlacement
  | CalendarCapturePlacement
  | {
      readonly type: 'kanban';
      readonly selectionKey: string;
      readonly status: Pick<TaskStatusDef, 'id' | 'symbol' | 'type'>;
    };

function usesAddTaskBar({ type }: PanelCapturePlacement): boolean {
  return type === 'list' || type === 'project' || type === 'calendar-agenda';
}

interface PanelCaptureSession {
  readonly requestId: number;
  readonly placement: PanelCapturePlacement;
  readonly controller: TaskCaptureController;
  surface?: CaptureSurface | undefined;
  host?: HTMLElement | undefined;
  feedbackHost?: HTMLElement | undefined;
  returnFocus?: HTMLElement;
  restoreFocusOnClose: boolean;
  focusOnMount: boolean;
  revealIntent?: CaptureRevealIntent | undefined;
}

interface CaptureSessionsOptions {
  readonly collection?: {
    selection(): ListSelection;
    kanban(): boolean;
    active(): boolean;
  };
  readonly app?: App;
  readonly state: AppState;
  readonly settings: CalendarSettings;
  readonly application: (TaskApplicationApi & TaskCaptureApplicationApi) | null;
  readonly barRecognition?: (() => CaptureSmartOptions | undefined) | undefined;
  readonly listNodes: () => readonly TaskNodeSnapshot[];
  readonly onCreationResult: (
    result: TaskCommandResult,
    description: CreationResultDescription,
    revealAuthority?: CreationRevealAuthority,
  ) => void;
  readonly captureReveal?: (isCurrent: () => boolean) => CaptureRevealAuthority;
  readonly onFooterVisibilityChange?: ((visible: boolean) => void) | undefined;
  readonly root: () => HTMLElement;
}

export class CaptureSessions {
  readonly #app: App | undefined;
  readonly #captureTargets: CaptureTargetResolver | null;
  readonly #barRecognition: CaptureSessionsOptions['barRecognition'];
  #captureRequestId = 0;
  #resolvingCapture: {
    readonly requestId: number;
    readonly placement: PanelCapturePlacement;
  } | null = null;
  #activeCapture: PanelCaptureSession | null = null;
  #calendarPointerTarget: HTMLElement | null = null;
  #releaseCapturePointerIntent: (() => void) | undefined;
  readonly #state: AppState;
  readonly #collection: CaptureSessionsOptions['collection'];
  readonly #root: () => HTMLElement;
  readonly #captureReveal: CaptureSessionsOptions['captureReveal'];
  readonly #onCreationResult: CaptureSessionsOptions['onCreationResult'];
  readonly #onFooterVisibilityChange: CaptureSessionsOptions['onFooterVisibilityChange'];

  constructor(options: CaptureSessionsOptions) {
    this.#app = options.app;
    this.#barRecognition = options.barRecognition;
    this.#state = options.state;
    this.#collection = options.collection;
    this.#root = options.root;
    this.#onCreationResult = options.onCreationResult;
    this.#onFooterVisibilityChange = options.onFooterVisibilityChange;
    this.#captureReveal = options.captureReveal;
    this.#captureTargets =
      options.application != null
        ? new CaptureTargetResolver(
            options.application,
            options.settings,
            undefined,
            options.listNodes,
          )
        : null;
  }

  renderCaptureHost(host: HTMLElement, placement: BarCapturePlacement): void {
    host.dataset['abyssCaptureHost'] = placement.type;
    if (placement.type === 'project') host.dataset['abyssCapturePath'] = placement.path;
    if (placement.type === 'list') {
      host.dataset['abyssCaptureSelection'] = placement.selectionKey;
    }
    const existing = host.querySelector<HTMLButtonElement>('.abyss-add-task-trigger');
    if (existing !== null) {
      this.#onFooterVisibilityChange?.(existing.hidden === false);
      return;
    }
    const trigger = renderAddTaskTrigger(host, (trigger) => {
      const context: CaptureContext =
        placement.type === 'project'
          ? { type: 'project-dashboard', path: placement.path }
          : { type: 'list', selection: this.#state.get('selectedList') };
      this.openCapture(placement, context, trigger);
    });
    const active = this.#activeCapture;
    if (active != null && this.#sameCapturePlacement(active.placement, placement)) {
      trigger.hidden = true;
      active.returnFocus = trigger;
      this.#mountCaptureSurface(active, host);
    }
    this.#onFooterVisibilityChange?.(trigger.hidden === false);
  }

  async canvasTarget(): Promise<CaptureTarget> {
    if (this.#captureTargets === null) throw new Error('Task capture unavailable');
    return await this.#captureTargets.resolve({ type: 'list', selection: this.#selection() });
  }

  async createCanvasTask(
    title: string,
    signal: AbortSignal,
    prepared?: CaptureTarget,
  ): Promise<CreationResultDescription['task'] | null> {
    const target = prepared ?? (await this.canvasTarget());
    if (signal.aborted) return;
    const result = await target.session.execute({
      markdownBody: commandBodyForCapture(target, title),
      ...(target.initial !== undefined && { initial: target.initial }),
    });
    const description = describeTaskCreationResult(result);
    if (result.type === 'io-error' && result.contentState === 'unknown') {
      const note =
        target.session.type === 'ready'
          ? target.session.destination.filePath
          : uiFragment('theDestinationNote');
      this.#onCreationResult(
        result,
        {
          ...description,
          message: uiText('couldNotConfirmCreationCheckValueBefore', { note }),
        },
        undefined,
      );
      return;
    }
    if (description.kind !== 'success') this.#onCreationResult(result, description, undefined);
    if (result.type === 'invalid' || result.type === 'io-error') return null;
    return description.task;
  }

  openKanbanCapture(status: TaskStatusDef, trigger: HTMLElement): void {
    const selection = this.#selection();
    this.openCapture(
      {
        type: 'kanban',
        selectionKey: listSelectionToKey(selection),
        status: { id: status.id, symbol: status.symbol, type: status.type },
      },
      { type: 'list', selection },
      trigger,
    );
  }

  openDateCapture(date: LocalDate): void {
    if (!this.#collectionActive()) return;
    const active = this.#activeCapture;
    if (
      active !== null &&
      (active.controller.snapshot().phase !== 'idle' || !active.controller.isEmpty())
    ) {
      active.focusOnMount = true;
      this.remountActiveCapture();
      if (active.surface !== undefined) this.#focusNewCaptureSurface(active, active.surface);
      return;
    }
    const selection = this.#selection();
    this.openCapture(
      { type: 'list', selectionKey: listSelectionToKey(selection) },
      { type: 'list', selection, date },
    );
  }

  openCapture(
    placement: PanelCapturePlacement,
    context: CaptureContext,
    returnFocus = this.#currentCaptureFocusOrigin(),
  ): void {
    if (this.#captureTargets == null) return;
    this.cancelActiveCapture();
    const requestId = ++this.#captureRequestId;
    this.#resolvingCapture = { requestId, placement };
    runAsyncAction(
      this.#captureTargets.resolve(context).then((resolvedTarget) => {
        if (requestId !== this.#captureRequestId) return;
        this.#resolvingCapture = null;
        const target = this.#targetForCapturePlacement(resolvedTarget, placement);
        const smart = usesAddTaskBar(placement) ? this.#barRecognition?.() : undefined;
        const controller = new TaskCaptureController({
          target,
          ...(smart !== undefined && { smart }),
          describe: describeTaskCreationResult,
          onSubmit: () => this.#activeCapture?.revealIntent?.beginSubmission(),
          onResult: (result, description) => {
            const current = this.#activeCapture;
            if (current?.requestId === requestId && description.kind !== 'success') {
              current.restoreFocusOnClose = false;
            }
            this.#onCreationResult(
              result,
              description,
              current?.revealIntent?.forResult(description.kind === 'success'),
            );
          },
          onRequestClose: () => {
            this.#closeCaptureByRequestId(requestId);
          },
        });
        const session: PanelCaptureSession = {
          requestId,
          placement,
          controller,
          ...(returnFocus !== null && { returnFocus }),
          restoreFocusOnClose: false,
          focusOnMount: true,
        };
        this.#activeCapture = session;
        this.remountActiveCapture();
        if (!isCalendarCapturePlacement(placement)) {
          session.revealIntent = new CaptureRevealIntent(
            this.#captureReveal?.(
              () =>
                this.#activeCapture === session &&
                session.controller.snapshot().phase !== 'closed' &&
                session.surface?.input.isConnected === true &&
                session.surface.input.ownerDocument.activeElement === session.surface.input,
            ),
          );
          if (session.surface !== undefined) session.revealIntent.mount(session.surface.input);
        }
      }),
    );
  }

  remountActiveCapture(): void {
    const active = this.#activeCapture;
    if (active == null) return;
    const placement = active.placement;
    if (isCalendarCapturePlacement(placement)) {
      const host = calendarCaptureHost(this.#root(), placement);
      if (host != null) this.#mountCaptureSurface(active, host);
      return;
    }
    if (placement.type === 'kanban') {
      const column = [
        ...this.#root().querySelectorAll<HTMLElement>('.abyss-task-kanban-column'),
      ].find((el) => el.dataset['columnKey'] === `status:${placement.status.id}`);
      const host = column?.querySelector<HTMLElement>('.abyss-task-kanban-capture');
      if (host != null) this.#mountCaptureSurface(active, host);
      return;
    }
    const host = [...this.#root().querySelectorAll<HTMLElement>('[data-abyss-capture-host]')].find(
      (candidate) =>
        placement.type === 'project'
          ? candidate.dataset['abyssCaptureHost'] === 'project' &&
            candidate.dataset['abyssCapturePath'] === placement.path
          : candidate.dataset['abyssCaptureHost'] === 'list' &&
            candidate.dataset['abyssCaptureSelection'] === placement.selectionKey,
    );
    if (host != null) this.#mountCaptureSurface(active, host);
  }

  #targetForCapturePlacement(
    target: CaptureTarget,
    placement: PanelCapturePlacement,
  ): CaptureTarget {
    if (placement.type === 'kanban')
      return { ...target, initial: { ...target.initial, status: placement.status } };
    if (!isCalendarCapturePlacement(placement)) return target;
    return captureTargetForCalendarPlacement(target, placement);
  }

  #mountCaptureSurface(active: PanelCaptureSession, host: HTMLElement): void {
    if (this.#activeCapture !== active) return;
    if (this.#isCaptureSurfaceMounted(active, host)) return;
    this.unmountActiveCapture();
    const feedbackHost = this.#prepareCaptureHost(active, host);
    const onEscape = (): void => {
      active.restoreFocusOnClose = true;
    };
    const options = {
      ...(this.#app === undefined ? {} : { app: this.#app }),
      preserveDraftOnBlur: (next: EventTarget | null) =>
        this.#preserveCaptureDraftOnBlur(active, next),
      ...(active.placement.type === 'calendar-timed' && {
        placeholder: uiText('taskAtValue', { time: active.placement.time }),
      }),
      ...(feedbackHost !== undefined && { feedbackHost }),
      onEscape,
    };
    const presentation = !isCalendarCapturePlacement(active.placement) ? 'inline' : 'default';
    const surface = new CaptureSurface(host, active.controller, { ...options, presentation });
    this.#applyCaptureInputClass(surface, active.placement);
    active.revealIntent?.mount(surface.input);
    active.surface = surface;
    active.host = host;
    if (isCalendarCapturePlacement(active.placement))
      this.#trackCalendarPointerIntent(active, surface);
    this.#focusNewCaptureSurface(active, surface);
  }

  #trackCalendarPointerIntent(active: PanelCaptureSession, surface: CaptureSurface): void {
    const root = this.#root();
    const doc = root.ownerDocument;
    const win = root.win;
    let timer: number | undefined;
    const clear = (): void => {
      this.#calendarPointerTarget = null;
      if (timer !== undefined) win.clearTimeout(timer);
      timer = undefined;
    };
    const onPress = (event: MouseEvent & { readonly isPrimary?: boolean }): void => {
      clear();
      if (
        active.surface !== surface ||
        !surface.input.isConnected ||
        doc.activeElement !== surface.input ||
        event.button > 0 ||
        event.isPrimary === false
      )
        return;
      const target = event.composedPath().find(isRealmHTMLElement) ?? null;
      if (!this.#isCaptureNavigationTarget(active, target) || surface.element.contains(target))
        return;
      this.#calendarPointerTarget = target;
      // Pointerdown or compatibility mousedown may move focus during its default action.
      timer = win.setTimeout(clear, 0);
    };
    const endings = ['pointerup', 'pointercancel', 'mouseup', 'click', 'keydown'] as const;
    doc.addEventListener('pointerdown', onPress, true);
    doc.addEventListener('mousedown', onPress, true);
    for (const type of endings) doc.addEventListener(type, clear, true);
    this.#releaseCapturePointerIntent = () => {
      clear();
      doc.removeEventListener('pointerdown', onPress, true);
      doc.removeEventListener('mousedown', onPress, true);
      for (const type of endings) doc.removeEventListener(type, clear, true);
    };
  }

  #preserveCaptureDraftOnBlur(active: PanelCaptureSession, next: EventTarget | null): boolean {
    const pointerTarget = this.#calendarPointerTarget;
    this.#calendarPointerTarget = null;
    return this.#isCaptureNavigationTarget(active, next ?? pointerTarget);
  }

  #isCaptureNavigationTarget(active: PanelCaptureSession, next: EventTarget | null): boolean {
    if (
      this.#activeCapture !== active ||
      !isRealmHTMLElement(next) ||
      !next.isConnected ||
      !this.#root().contains(next)
    )
      return false;
    if (active.placement.type === 'list') return next.matches('button.abyss-group-add');
    return (
      isCalendarCapturePlacement(active.placement) &&
      next.closest('.abyss-calendar-date, .abyss-cal-nav') !== null
    );
  }

  #isCaptureSurfaceMounted(active: PanelCaptureSession, host: HTMLElement): boolean {
    return active.surface?.element.isConnected === true && active.host === host;
  }

  #applyCaptureInputClass(surface: CaptureSurface, placement: PanelCapturePlacement): void {
    const className = calendarCaptureInputClass(placement);
    if (className !== undefined && className !== '') surface.input.addClass(className);
  }

  #focusNewCaptureSurface(active: PanelCaptureSession, surface: CaptureSurface): void {
    if (!active.focusOnMount) return;
    active.focusOnMount = false;
    surface.focus();
  }

  #prepareCaptureHost(active: PanelCaptureSession, host: HTMLElement): HTMLElement | undefined {
    if (isCalendarCapturePlacement(active.placement)) {
      host.empty();
      // Retained drafts can cross layouts; only clipped full-grid hosts need the portal.
      if (host.classList.contains('abyss-calendar-agenda-capture')) {
        const trigger =
          host.parentElement?.querySelector<HTMLButtonElement>('.abyss-add-task-trigger');
        if (trigger != null) {
          trigger.hidden = true;
          active.returnFocus = trigger;
        }
        return undefined;
      }
      const feedbackHost = this.#root().createDiv({ cls: 'abyss-calendar-capture-feedback' });
      active.feedbackHost = feedbackHost;
      return feedbackHost;
    }
    const trigger = host.querySelector<HTMLButtonElement>('.abyss-add-task-trigger');
    if (trigger != null) {
      trigger.hidden = true;
      active.returnFocus = trigger;
      this.#onFooterVisibilityChange?.(false);
    }
    return undefined;
  }

  unmountActiveCapture(): void {
    this.#releaseCapturePointerIntent?.();
    this.#releaseCapturePointerIntent = undefined;
    const active = this.#activeCapture;
    const surface = active?.surface;
    active?.revealIntent?.unmount();
    if (active == null || surface == null) return;
    active.focusOnMount =
      active.focusOnMount || surface.input.ownerDocument.activeElement === surface.input;
    active.surface = undefined;
    active.host = undefined;
    surface.destroy();
    active.feedbackHost?.remove();
    active.feedbackHost = undefined;
  }

  #closeCapture(active: PanelCaptureSession): void {
    if (this.#activeCapture !== active) return;
    const host = active.host;
    const placement = active.placement;
    const returnFocus = active.returnFocus;
    const restoreFocus = active.restoreFocusOnClose;
    const captureOwnedFocus =
      active.surface !== undefined &&
      active.surface.input.ownerDocument.activeElement === active.surface.input;
    this.unmountActiveCapture();
    active.controller.destroy();
    this.#activeCapture = null;
    this.#restoreCaptureHost(host, placement);
    if (
      restoreFocus &&
      captureOwnedFocus &&
      returnFocus != null &&
      this.#canRestoreCaptureFocus(returnFocus)
    ) {
      returnFocus.focus({ preventScroll: true });
    }
  }

  #closeCaptureByRequestId(requestId: number): void {
    const active = this.#activeCapture;
    if (active?.requestId === requestId) this.#closeCapture(active);
  }

  cancelActiveCapture(): void {
    this.#captureRequestId++;
    this.#resolvingCapture = null;
    const active = this.#activeCapture;
    if (active == null) return;
    const host = active.host;
    const placement = active.placement;
    this.unmountActiveCapture();
    active.controller.destroy();
    this.#activeCapture = null;
    this.#restoreCaptureHost(host, placement);
  }

  #restoreCaptureHost(host: HTMLElement | undefined, placement: PanelCapturePlacement): void {
    if (host?.isConnected !== true) return;
    if (isCalendarCapturePlacement(placement)) {
      host.parentElement
        ?.querySelector<HTMLButtonElement>('.abyss-add-task-trigger')
        ?.removeAttribute('hidden');
      host.remove();
      return;
    }
    const trigger = host.querySelector<HTMLButtonElement>('.abyss-add-task-trigger');
    if (trigger !== null) {
      trigger.removeAttribute('hidden');
      this.#onFooterVisibilityChange?.(true);
    }
  }

  #sameCapturePlacement(left: PanelCapturePlacement, right: PanelCapturePlacement): boolean {
    return this.#capturePlacementKey(left) === this.#capturePlacementKey(right);
  }

  #capturePlacementKey(placement: PanelCapturePlacement): string {
    switch (placement.type) {
      case 'kanban':
        return `kanban:${placement.selectionKey}:${placement.status.id}:${placement.status.symbol}`;
      case 'project':
        return `project:${placement.path}`;
      case 'calendar-timed':
        return `calendar-timed:${placement.date}:${placement.time}`;
      case 'calendar-all-day':
        return `calendar-all-day:${placement.date}`;
      case 'calendar-agenda':
        return `calendar-agenda:${placement.date}`;
      case 'calendar-month':
        return `calendar-month:${placement.date}`;
      case 'list':
        return `list:${placement.selectionKey}`;
    }
  }

  #captureLayoutCurrent(placement: PanelCapturePlacement): boolean {
    return (
      placement.type !== 'kanban' ||
      (this.#collection?.kanban() ?? this.#state.get('centerListViewState').view === 'kanban')
    );
  }
  #selection(): ListSelection {
    return this.#collection?.selection() ?? this.#state.get('selectedList');
  }
  #collectionActive(): boolean {
    return this.#collection?.active() ?? this.#state.get('mode') === 'tasks';
  }

  cancelStaleListCapture(): void {
    const placement = this.#activeCapture?.placement ?? this.#resolvingCapture?.placement;
    if (placement === undefined) return;
    if (placement.type !== 'list' && placement.type !== 'kanban') return;
    const currentSelectionKey = listSelectionToKey(this.#selection());
    if (
      !this.#collectionActive() ||
      placement.selectionKey !== currentSelectionKey ||
      !this.#captureLayoutCurrent(placement)
    ) {
      this.cancelActiveCapture();
    }
  }

  #currentCaptureFocusOrigin(): HTMLElement | null {
    const active = this.#root().ownerDocument.activeElement;
    return isRealmHTMLElement(active) ? active : null;
  }

  #canRestoreCaptureFocus(element: HTMLElement): boolean {
    if (!element.isConnected) return false;
    const ownerWindow = element.ownerDocument.defaultView;
    if (ownerWindow == null) return false;
    const style = ownerWindow.getComputedStyle(element);
    return (
      style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse'
    );
  }
}
