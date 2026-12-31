import type { App } from 'obsidian';
import type { AppState, ListSelection } from '../../app/AppState';
import { listSelectionToKey } from '../../app/listViewState';
import { uiFragment, uiText } from '../../languages/messages';
import { activeTaskViewId } from '../../settings/taskViewTabs';
import type { CalendarSettings, ListViewState, TaskStatusDef } from '../../settings/types';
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
      readonly tabId: string;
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
    view(): ListViewState;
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
  private readonly app_abyssPrivate: App | undefined;
  private readonly captureTargets_abyssPrivate: CaptureTargetResolver | null;
  private readonly barRecognition_abyssPrivate: CaptureSessionsOptions['barRecognition'];
  private captureRequestId_abyssPrivate = 0;
  private resolvingCapture_abyssPrivate: {
    readonly requestId: number;
    readonly placement: PanelCapturePlacement;
  } | null = null;
  private activeCapture_abyssPrivate: PanelCaptureSession | null = null;
  private calendarPointerTarget_abyssPrivate: HTMLElement | null = null;
  private releaseCapturePointerIntent_abyssPrivate: (() => void) | undefined;
  private readonly state_abyssPrivate: AppState;
  private readonly collection_abyssPrivate: CaptureSessionsOptions['collection'];
  private readonly root_abyssPrivate: () => HTMLElement;
  private readonly captureReveal_abyssPrivate: CaptureSessionsOptions['captureReveal'];
  private readonly onCreationResult_abyssPrivate: CaptureSessionsOptions['onCreationResult'];
  private readonly onFooterVisibilityChange_abyssPrivate: CaptureSessionsOptions['onFooterVisibilityChange'];

  constructor(options: CaptureSessionsOptions) {
    this.app_abyssPrivate = options.app;
    this.barRecognition_abyssPrivate = options.barRecognition;
    this.state_abyssPrivate = options.state;
    this.collection_abyssPrivate = options.collection;
    this.root_abyssPrivate = options.root;
    this.onCreationResult_abyssPrivate = options.onCreationResult;
    this.onFooterVisibilityChange_abyssPrivate = options.onFooterVisibilityChange;
    this.captureReveal_abyssPrivate = options.captureReveal;
    this.captureTargets_abyssPrivate =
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
      this.onFooterVisibilityChange_abyssPrivate?.(existing.hidden === false);
      return;
    }
    const trigger = renderAddTaskTrigger(host, (trigger) => {
      const context: CaptureContext =
        placement.type === 'project'
          ? { type: 'project-dashboard', path: placement.path }
          : { type: 'list', selection: this.state_abyssPrivate.get('selectedList') };
      this.openCapture(placement, context, trigger);
    });
    const active = this.activeCapture_abyssPrivate;
    if (active != null && this.sameCapturePlacement_abyssPrivate(active.placement, placement)) {
      trigger.hidden = true;
      active.returnFocus = trigger;
      this.mountCaptureSurface_abyssPrivate(active, host);
    }
    this.onFooterVisibilityChange_abyssPrivate?.(trigger.hidden === false);
  }

  async canvasTarget(): Promise<CaptureTarget> {
    if (this.captureTargets_abyssPrivate === null) throw new Error('Task capture unavailable');
    return await this.captureTargets_abyssPrivate.resolve({
      type: 'list',
      selection: this.selection_abyssPrivate(),
    });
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
      this.onCreationResult_abyssPrivate(
        result,
        {
          ...description,
          message: uiText('couldNotConfirmCreationCheckValueBefore', { note }),
        },
        undefined,
      );
      return;
    }
    if (description.kind !== 'success')
      this.onCreationResult_abyssPrivate(result, description, undefined);
    if (result.type === 'invalid' || result.type === 'io-error') return null;
    return description.task;
  }

  openKanbanCapture(status: TaskStatusDef, trigger: HTMLElement): void {
    const selection = this.selection_abyssPrivate();
    this.openCapture(
      {
        type: 'kanban',
        tabId: activeTaskViewId(this.view_abyssPrivate()),
        selectionKey: listSelectionToKey(selection),
        status: { id: status.id, symbol: status.symbol, type: status.type },
      },
      { type: 'list', selection },
      trigger,
    );
  }

  openDateCapture(date: LocalDate): void {
    if (!this.collectionActive_abyssPrivate()) return;
    const active = this.activeCapture_abyssPrivate;
    if (
      active !== null &&
      (active.controller.snapshot().phase !== 'idle' || !active.controller.isEmpty())
    ) {
      active.focusOnMount = true;
      this.remountActiveCapture();
      if (active.surface !== undefined)
        this.focusNewCaptureSurface_abyssPrivate(active, active.surface);
      return;
    }
    const selection = this.selection_abyssPrivate();
    this.openCapture(
      { type: 'list', selectionKey: listSelectionToKey(selection) },
      { type: 'list', selection, date },
    );
  }

  openCapture(
    placement: PanelCapturePlacement,
    context: CaptureContext,
    returnFocus = this.currentCaptureFocusOrigin_abyssPrivate(),
  ): void {
    if (this.captureTargets_abyssPrivate == null) return;
    this.cancelActiveCapture();
    const requestId = ++this.captureRequestId_abyssPrivate;
    this.resolvingCapture_abyssPrivate = { requestId, placement };
    runAsyncAction(
      this.captureTargets_abyssPrivate.resolve(context).then((resolvedTarget) => {
        if (requestId !== this.captureRequestId_abyssPrivate) return;
        this.resolvingCapture_abyssPrivate = null;
        const target = this.targetForCapturePlacement_abyssPrivate(resolvedTarget, placement);
        const smart = usesAddTaskBar(placement) ? this.barRecognition_abyssPrivate?.() : undefined;
        const controller = new TaskCaptureController({
          target,
          ...(smart !== undefined && { smart }),
          describe: describeTaskCreationResult,
          onSubmit: () => this.activeCapture_abyssPrivate?.revealIntent?.beginSubmission(),
          onResult: (result, description) => {
            const current = this.activeCapture_abyssPrivate;
            if (current?.requestId === requestId && description.kind !== 'success') {
              current.restoreFocusOnClose = false;
            }
            this.onCreationResult_abyssPrivate(
              result,
              description,
              current?.revealIntent?.forResult(description.kind === 'success'),
            );
          },
          onRequestClose: () => {
            this.closeCaptureByRequestId_abyssPrivate(requestId);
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
        this.activeCapture_abyssPrivate = session;
        this.remountActiveCapture();
        if (!isCalendarCapturePlacement(placement)) {
          session.revealIntent = new CaptureRevealIntent(
            this.captureReveal_abyssPrivate?.(
              () =>
                this.activeCapture_abyssPrivate === session &&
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
    const active = this.activeCapture_abyssPrivate;
    if (active == null) return;
    const placement = active.placement;
    if (isCalendarCapturePlacement(placement)) {
      const host = calendarCaptureHost(this.root_abyssPrivate(), placement);
      if (host != null) this.mountCaptureSurface_abyssPrivate(active, host);
      return;
    }
    if (placement.type === 'kanban') {
      const column = [
        ...this.root_abyssPrivate().querySelectorAll<HTMLElement>('.abyss-task-kanban-column'),
      ].find((el) => el.dataset['columnKey'] === `status:${placement.status.id}`);
      const host = column?.querySelector<HTMLElement>('.abyss-task-kanban-capture');
      if (host != null) this.mountCaptureSurface_abyssPrivate(active, host);
      return;
    }
    const host = [
      ...this.root_abyssPrivate().querySelectorAll<HTMLElement>('[data-abyss-capture-host]'),
    ].find((candidate) =>
      placement.type === 'project'
        ? candidate.dataset['abyssCaptureHost'] === 'project' &&
          candidate.dataset['abyssCapturePath'] === placement.path
        : candidate.dataset['abyssCaptureHost'] === 'list' &&
          candidate.dataset['abyssCaptureSelection'] === placement.selectionKey,
    );
    if (host != null) this.mountCaptureSurface_abyssPrivate(active, host);
  }

  private targetForCapturePlacement_abyssPrivate(
    target: CaptureTarget,
    placement: PanelCapturePlacement,
  ): CaptureTarget {
    if (placement.type === 'kanban')
      return { ...target, initial: { ...target.initial, status: placement.status } };
    if (!isCalendarCapturePlacement(placement)) return target;
    return captureTargetForCalendarPlacement(target, placement);
  }

  private mountCaptureSurface_abyssPrivate(active: PanelCaptureSession, host: HTMLElement): void {
    if (this.activeCapture_abyssPrivate !== active) return;
    if (this.isCaptureSurfaceMounted_abyssPrivate(active, host)) return;
    this.unmountActiveCapture();
    const feedbackHost = this.prepareCaptureHost_abyssPrivate(active, host);
    const onEscape = (): void => {
      active.restoreFocusOnClose = true;
    };
    const options = {
      ...(this.app_abyssPrivate === undefined ? {} : { app: this.app_abyssPrivate }),
      preserveDraftOnBlur: (next: EventTarget | null) =>
        this.preserveCaptureDraftOnBlur_abyssPrivate(active, next),
      ...(active.placement.type === 'calendar-timed' && {
        placeholder: uiText('taskAtValue', { time: active.placement.time }),
      }),
      ...(feedbackHost !== undefined && { feedbackHost }),
      onEscape,
    };
    const presentation = !isCalendarCapturePlacement(active.placement) ? 'inline' : 'default';
    const surface = new CaptureSurface(host, active.controller, { ...options, presentation });
    this.applyCaptureInputClass_abyssPrivate(surface, active.placement);
    active.revealIntent?.mount(surface.input);
    active.surface = surface;
    active.host = host;
    if (isCalendarCapturePlacement(active.placement))
      this.trackCalendarPointerIntent_abyssPrivate(active, surface);
    this.focusNewCaptureSurface_abyssPrivate(active, surface);
  }

  private trackCalendarPointerIntent_abyssPrivate(
    active: PanelCaptureSession,
    surface: CaptureSurface,
  ): void {
    const root = this.root_abyssPrivate();
    const doc = root.ownerDocument;
    const win = root.win;
    let timer: number | undefined;
    const clear = (): void => {
      this.calendarPointerTarget_abyssPrivate = null;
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
      if (
        !this.isCaptureNavigationTarget_abyssPrivate(active, target) ||
        surface.element.contains(target)
      )
        return;
      this.calendarPointerTarget_abyssPrivate = target;
      // Pointerdown or compatibility mousedown may move focus during its default action.
      timer = win.setTimeout(clear, 0);
    };
    const endings = ['pointerup', 'pointercancel', 'mouseup', 'click', 'keydown'] as const;
    doc.addEventListener('pointerdown', onPress, true);
    doc.addEventListener('mousedown', onPress, true);
    for (const type of endings) doc.addEventListener(type, clear, true);
    this.releaseCapturePointerIntent_abyssPrivate = () => {
      clear();
      doc.removeEventListener('pointerdown', onPress, true);
      doc.removeEventListener('mousedown', onPress, true);
      for (const type of endings) doc.removeEventListener(type, clear, true);
    };
  }

  private preserveCaptureDraftOnBlur_abyssPrivate(
    active: PanelCaptureSession,
    next: EventTarget | null,
  ): boolean {
    const pointerTarget = this.calendarPointerTarget_abyssPrivate;
    this.calendarPointerTarget_abyssPrivate = null;
    return this.isCaptureNavigationTarget_abyssPrivate(active, next ?? pointerTarget);
  }

  private isCaptureNavigationTarget_abyssPrivate(
    active: PanelCaptureSession,
    next: EventTarget | null,
  ): boolean {
    if (
      this.activeCapture_abyssPrivate !== active ||
      !isRealmHTMLElement(next) ||
      !next.isConnected ||
      !this.root_abyssPrivate().contains(next)
    )
      return false;
    if (active.placement.type === 'list') return next.matches('button.abyss-group-add');
    return (
      isCalendarCapturePlacement(active.placement) &&
      next.closest('.abyss-calendar-date, .abyss-cal-nav') !== null
    );
  }

  private isCaptureSurfaceMounted_abyssPrivate(
    active: PanelCaptureSession,
    host: HTMLElement,
  ): boolean {
    return active.surface?.element.isConnected === true && active.host === host;
  }

  private applyCaptureInputClass_abyssPrivate(
    surface: CaptureSurface,
    placement: PanelCapturePlacement,
  ): void {
    const className = calendarCaptureInputClass(placement);
    if (className !== undefined && className !== '') surface.input.addClass(className);
  }

  private focusNewCaptureSurface_abyssPrivate(
    active: PanelCaptureSession,
    surface: CaptureSurface,
  ): void {
    if (!active.focusOnMount) return;
    active.focusOnMount = false;
    surface.focus();
  }

  private prepareCaptureHost_abyssPrivate(
    active: PanelCaptureSession,
    host: HTMLElement,
  ): HTMLElement | undefined {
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
      const feedbackHost = this.root_abyssPrivate().createDiv({
        cls: 'abyss-calendar-capture-feedback',
      });
      active.feedbackHost = feedbackHost;
      return feedbackHost;
    }
    const trigger = host.querySelector<HTMLButtonElement>('.abyss-add-task-trigger');
    if (trigger != null) {
      trigger.hidden = true;
      active.returnFocus = trigger;
      this.onFooterVisibilityChange_abyssPrivate?.(false);
    }
    return undefined;
  }

  unmountActiveCapture(): void {
    this.releaseCapturePointerIntent_abyssPrivate?.();
    this.releaseCapturePointerIntent_abyssPrivate = undefined;
    const active = this.activeCapture_abyssPrivate;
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

  private closeCapture_abyssPrivate(active: PanelCaptureSession): void {
    if (this.activeCapture_abyssPrivate !== active) return;
    const host = active.host;
    const placement = active.placement;
    const returnFocus = active.returnFocus;
    const restoreFocus = active.restoreFocusOnClose;
    const captureOwnedFocus =
      active.surface !== undefined &&
      active.surface.input.ownerDocument.activeElement === active.surface.input;
    this.unmountActiveCapture();
    active.controller.destroy();
    this.activeCapture_abyssPrivate = null;
    this.restoreCaptureHost_abyssPrivate(host, placement);
    if (
      restoreFocus &&
      captureOwnedFocus &&
      returnFocus != null &&
      this.canRestoreCaptureFocus_abyssPrivate(returnFocus)
    ) {
      returnFocus.focus({ preventScroll: true });
    }
  }

  private closeCaptureByRequestId_abyssPrivate(requestId: number): void {
    const active = this.activeCapture_abyssPrivate;
    if (active?.requestId === requestId) this.closeCapture_abyssPrivate(active);
  }

  cancelActiveCapture(): void {
    this.captureRequestId_abyssPrivate++;
    this.resolvingCapture_abyssPrivate = null;
    const active = this.activeCapture_abyssPrivate;
    if (active == null) return;
    const host = active.host;
    const placement = active.placement;
    this.unmountActiveCapture();
    active.controller.destroy();
    this.activeCapture_abyssPrivate = null;
    this.restoreCaptureHost_abyssPrivate(host, placement);
  }

  private restoreCaptureHost_abyssPrivate(
    host: HTMLElement | undefined,
    placement: PanelCapturePlacement,
  ): void {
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
      this.onFooterVisibilityChange_abyssPrivate?.(true);
    }
  }

  private sameCapturePlacement_abyssPrivate(
    left: PanelCapturePlacement,
    right: PanelCapturePlacement,
  ): boolean {
    return (
      this.capturePlacementKey_abyssPrivate(left) === this.capturePlacementKey_abyssPrivate(right)
    );
  }

  private capturePlacementKey_abyssPrivate(placement: PanelCapturePlacement): string {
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

  private view_abyssPrivate(): ListViewState {
    return (
      this.collection_abyssPrivate?.view() ?? this.state_abyssPrivate.get('centerListViewState')
    );
  }
  private captureLayoutCurrent_abyssPrivate(placement: PanelCapturePlacement): boolean {
    if (placement.type !== 'kanban') return true;
    const view = this.view_abyssPrivate();
    return view.view === 'kanban' && placement.tabId === activeTaskViewId(view);
  }
  private selection_abyssPrivate(): ListSelection {
    return this.collection_abyssPrivate?.selection() ?? this.state_abyssPrivate.get('selectedList');
  }
  private collectionActive_abyssPrivate(): boolean {
    return (
      this.collection_abyssPrivate?.active() ?? this.state_abyssPrivate.get('mode') === 'tasks'
    );
  }

  cancelStaleListCapture(): void {
    const placement =
      this.activeCapture_abyssPrivate?.placement ?? this.resolvingCapture_abyssPrivate?.placement;
    if (placement === undefined) return;
    if (placement.type !== 'list' && placement.type !== 'kanban') return;
    const currentSelectionKey = listSelectionToKey(this.selection_abyssPrivate());
    if (
      !this.collectionActive_abyssPrivate() ||
      placement.selectionKey !== currentSelectionKey ||
      !this.captureLayoutCurrent_abyssPrivate(placement)
    ) {
      this.cancelActiveCapture();
    }
  }

  private currentCaptureFocusOrigin_abyssPrivate(): HTMLElement | null {
    const active = this.root_abyssPrivate().ownerDocument.activeElement;
    return isRealmHTMLElement(active) ? active : null;
  }

  private canRestoreCaptureFocus_abyssPrivate(element: HTMLElement): boolean {
    if (!element.isConnected) return false;
    const ownerWindow = element.ownerDocument.defaultView;
    if (ownerWindow == null) return false;
    const style = ownerWindow.getComputedStyle(element);
    return (
      style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse'
    );
  }
}
