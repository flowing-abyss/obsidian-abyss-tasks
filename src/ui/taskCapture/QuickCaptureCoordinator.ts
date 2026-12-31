import { Notice, type App, type TFile } from 'obsidian';
import { uiText } from '../../languages/messages';
import type { ShortcutActionId } from '../../settings/shortcuts';
import type { TaskCommandResult } from '../../tasks';
import type { CreationRevealAuthority } from '../creation/CreationPresentationController';
import { isRealmHTMLElement } from '../domRealm';
import { isImeOwnedEvent } from '../ime';
import type { InteractionOwnershipPort } from '../interactionOwnership';
import { runAsyncAction } from '../runAsyncAction';
import { describeTaskCreationResult, type CreationResultDescription } from '../taskCommandResult';
import type { TagAppearanceLookup } from '../taskMetadataContent';
import { CaptureRevealIntent, type CaptureRevealAuthority } from './CaptureRevealIntent';
import {
  CaptureSurface,
  type CaptureExtension,
  type CaptureExtensionHost,
  type CaptureTaskTarget,
} from './CaptureSurface';
import type { CaptureContext, CaptureTarget } from './CaptureTargetResolver';
import { TaskCaptureController, type CaptureSmartOptions } from './TaskCaptureController';

export type QuickCapturePhase = 'closed' | 'resolving' | 'open';

export interface QuickCaptureCoordinatorOptions {
  readonly initialDraft?: string;
  readonly preferredFile?: TFile;
  readonly preserveDraftOnBlur?: (target: EventTarget | null) => boolean;
  readonly onClose?: () => void;
  readonly command?: {
    readonly mount: (
      host: CaptureExtensionHost,
      close: (restoreFocus?: boolean) => void,
      context: CaptureContext,
    ) => CaptureExtension;
  };
  readonly app?: App;
  readonly smart?: CaptureSmartOptions | undefined;
  readonly getTagAppearance?: TagAppearanceLookup;
  readonly formatDate?: (value: string, referenceDate?: string) => string;
  readonly shouldShowSourceNote?: (path: string) => boolean;
  readonly getDateClass?: (value: string, referenceDate?: string) => string;
  readonly host: HTMLElement;
  readonly context: () => CaptureContext | Promise<CaptureContext>;
  readonly resolveTarget: (context: CaptureContext) => Promise<CaptureTarget>;
  readonly interactionOwnership: InteractionOwnershipPort<ShortcutActionId>;
  readonly onSubmit?: () => void;
  readonly onResult?: (
    result: TaskCommandResult,
    description: CreationResultDescription,
    revealAuthority?: CreationRevealAuthority,
  ) => void;
  readonly captureReveal?: (isCurrent: () => boolean) => CaptureRevealAuthority | undefined;
}

function frozenContext(context: CaptureContext): CaptureContext {
  if (context.type === 'list') {
    return {
      ...context,
      selection:
        typeof context.selection === 'string' ? context.selection : { ...context.selection },
    };
  }
  return { ...context };
}

export function reportQuickCaptureFailure(): void {
  console.error('[abyss-tasks] Could not open quick capture');
  new Notice(uiText('couldNotOpenQuickCaptureTryAgain'));
}

export class QuickCaptureCoordinator {
  private currentPhase: QuickCapturePhase = 'closed';
  private generation = 0;
  private surfaceGeneration = 0;
  private ownershipToken: { release(): void } | null = null;
  private controller: TaskCaptureController | null = null;
  private surface: CaptureSurface | null = null;
  private outsidePointerCleanup: (() => void) | null = null;
  private focusOrigin: HTMLElement | null = null;
  private restoreFocusOnClose = false;
  private revealIntent: CaptureRevealIntent | null = null;
  private destroyed = false;

  constructor(private readonly options: QuickCaptureCoordinatorOptions) {}

  get phase(): QuickCapturePhase {
    return this.currentPhase;
  }

  refreshTagAppearance(): void {
    this.surface?.refreshTagAppearance();
  }

  get isSubmitting(): boolean {
    return this.currentPhase === 'open' && this.controller?.snapshot().phase === 'submitting';
  }

  private pendingTaskBatches: Array<readonly CaptureTaskTarget[]> = [];

  openOrFocus(tasks: readonly CaptureTaskTarget[] = []): void {
    if (this.destroyed) return;
    if (tasks.length > 0) {
      if (this.surface !== null) this.surface.addTasks(tasks);
      else this.pendingTaskBatches.push(tasks);
    }
    if (this.currentPhase === 'resolving') return;
    if (this.currentPhase === 'open') {
      this.surface?.focus();
      return;
    }

    const generation = ++this.generation;
    this.focusOrigin = this.currentFocusOrigin();
    this.restoreFocusOnClose = false;
    this.currentPhase = 'resolving';
    this.revealIntent = new CaptureRevealIntent(
      this.options.captureReveal?.(
        () =>
          !this.destroyed &&
          this.generation === generation &&
          this.currentPhase === 'open' &&
          this.controller?.snapshot().phase !== 'closed' &&
          this.surface?.input.isConnected === true &&
          this.surface.input.ownerDocument.activeElement === this.surface.input,
      ),
    );
    this.ownershipToken = this.options.interactionOwnership.acquire({
      blocksShortcuts: true,
      allowActions: ['openQuickCapture'],
    });
    this.armOutsidePointerPolicy(generation);

    runAsyncAction(this.resolveGeneration(generation), uiText('couldNotOpenQuickCapture'));
  }

  close(): void {
    if (this.destroyed || this.currentPhase === 'closed') return;
    this.releaseCurrentGeneration(false);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.releaseCurrentGeneration();
  }

  private async resolveGeneration(generation: number): Promise<void> {
    try {
      const request = this.options.context();
      const context = 'type' in request ? request : await request;
      if (!this.ownsResolvingGeneration(generation)) return;
      const target = await this.options.resolveTarget(frozenContext(context));
      this.openResolvedTarget(generation, target);
    } catch {
      if (this.destroyed || this.generation !== generation) return;
      this.releaseCurrentGeneration();
      reportQuickCaptureFailure();
    }
  }

  private openResolvedTarget(generation: number, target: CaptureTarget): void {
    if (!this.ownsResolvingGeneration(generation)) return;

    const smart = this.options.smart;
    const controller = new TaskCaptureController({
      target,
      ...(smart !== undefined && { smart }),
      describe: describeTaskCreationResult,
      onSubmit: () => {
        this.options.onSubmit?.();
        this.revealIntent?.beginSubmission();
      },
      onResult: (result, description) => {
        if (this.generation === generation && this.controller === controller) {
          if (description.kind !== 'success') this.restoreFocusOnClose = false;
          this.options.onResult?.(
            result,
            description,
            this.revealIntent?.forResult(description.kind === 'success'),
          );
        }
      },
      onRequestClose: () => {
        if (this.generation === generation && this.controller === controller) {
          this.releaseCurrentGeneration(this.restoreFocusOnClose);
        }
      },
    });

    let surface: CaptureSurface;
    try {
      if (this.options.initialDraft !== undefined) controller.setDraft(this.options.initialDraft);
      surface = this.mountSurface(controller, generation);
    } catch (error) {
      controller.destroy();
      throw error;
    }
    if (!this.ownsResolvingGeneration(generation)) {
      surface.destroy();
      controller.destroy();
      return;
    }

    this.controller = controller;
    this.surface = surface;
    for (const tasks of this.pendingTaskBatches.splice(0)) surface.addTasks(tasks);
    this.currentPhase = 'open';
    this.revealIntent?.mount(surface.input);
    surface.focus();
  }

  onWindowMigrated(): void {
    if (this.destroyed || this.currentPhase === 'closed') return;
    this.outsidePointerCleanup?.();
    this.outsidePointerCleanup = null;
    this.armOutsidePointerPolicy(this.generation);
    const controller = this.controller;
    if (controller === null) return;
    const ownedFocus = this.ownsFocus();
    this.surface?.destroy();
    this.surface = this.mountSurface(controller, this.generation);
    this.revealIntent?.mount(this.surface.input);
    if (ownedFocus) this.surface.focus();
  }

  private mountSurface(controller: TaskCaptureController, generation: number): CaptureSurface {
    const surfaceGeneration = ++this.surfaceGeneration;
    const command = this.options.command;
    return new CaptureSurface(this.options.host, controller, {
      ...(this.options.app === undefined ? {} : { app: this.options.app }),
      closeOnEmptyBlur: false,
      closeOnEmptyEnter: true,
      ...(this.options.preferredFile !== undefined && {
        preferredFile: this.options.preferredFile,
      }),
      ...(this.options.preserveDraftOnBlur !== undefined && {
        preserveDraftOnBlur: this.options.preserveDraftOnBlur,
      }),
      ...(command === undefined
        ? {}
        : {
            extend: (host: CaptureExtensionHost) =>
              command.mount(
                host,
                (restoreFocus = true) => {
                  if (this.generation === generation) this.releaseCurrentGeneration(restoreFocus);
                },
                controller.target.context,
              ),
          }),
      ...(this.options.getTagAppearance === undefined
        ? {}
        : { getTagAppearance: this.options.getTagAppearance }),
      ...(this.options.formatDate === undefined ? {} : { formatDate: this.options.formatDate }),
      ...(this.options.shouldShowSourceNote === undefined
        ? {}
        : { shouldShowSourceNote: this.options.shouldShowSourceNote }),
      ...(this.options.getDateClass === undefined
        ? {}
        : { getDateClass: this.options.getDateClass }),
      interactionOwnership: this.options.interactionOwnership,
      isLive: () =>
        !this.destroyed &&
        generation === this.generation &&
        surfaceGeneration === this.surfaceGeneration,
      onEscape: () => {
        if (this.generation === generation && this.controller === controller)
          this.restoreFocusOnClose = true;
      },
    });
  }

  private armOutsidePointerPolicy(generation: number): void {
    const ownerDocument = this.options.host.ownerDocument;
    const onOutsidePointerDown = (event: Event): void => {
      this.handleOutsidePointer(event, generation, ownerDocument);
    };
    const onEscape = (event: KeyboardEvent): void => {
      if (
        this.generation !== generation ||
        event.defaultPrevented ||
        event.key !== 'Escape' ||
        this.options.preserveDraftOnBlur?.(event.target) === true ||
        isImeOwnedEvent(event)
      )
        return;
      if (this.currentPhase === 'resolving') this.releaseCurrentGeneration();
      else if (this.surface?.escape() !== true) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    ownerDocument.addEventListener('keydown', onEscape);
    ownerDocument.addEventListener('pointerdown', onOutsidePointerDown, true);
    this.outsidePointerCleanup = () => {
      ownerDocument.removeEventListener('pointerdown', onOutsidePointerDown, true);
      ownerDocument.removeEventListener('keydown', onEscape);
    };
  }

  private handleOutsidePointer(event: Event, generation: number, ownerDocument: Document): void {
    if (!this.isOutsideCurrentCapture(event, generation)) return;

    this.restoreFocusOnClose = false;
    if (this.currentPhase === 'resolving') {
      this.releaseCurrentGeneration(false);
      return;
    }
    if (this.options.smart !== undefined || this.options.command !== undefined) return;
    const controller = this.controller;
    const surface = this.surface;
    if (controller == null || surface == null) return;
    const snapshot = controller.snapshot();
    if (this.shouldCloseOutside(snapshot)) {
      controller.escape();
    } else if (ownerDocument.activeElement === surface.input) {
      runAsyncAction(controller.submit('blur'), uiText('couldNotAddQuickCaptureTask'));
    }
  }

  private shouldCloseOutside(snapshot: ReturnType<TaskCaptureController['snapshot']>): boolean {
    return snapshot.phase === 'submitting' || snapshot.draft.trim().length === 0;
  }

  private isOutsideCurrentCapture(event: Event, generation: number): boolean {
    return (
      !this.destroyed &&
      this.generation === generation &&
      this.currentPhase !== 'closed' &&
      this.options.preserveDraftOnBlur?.(event.target) !== true &&
      !event.composedPath().includes(this.options.host) &&
      this.surface?.ownsInteraction(event.target) !== true
    );
  }

  private ownsResolvingGeneration(generation: number): boolean {
    return !this.destroyed && this.generation === generation && this.currentPhase === 'resolving';
  }

  private ownsFocus(): boolean {
    const element = this.surface?.element;
    return element?.contains(element.ownerDocument.activeElement) === true;
  }

  private releaseCurrentGeneration(restoreFocus = false): void {
    ++this.generation;
    ++this.surfaceGeneration;
    this.pendingTaskBatches = [];
    this.currentPhase = 'closed';
    const surface = this.surface;
    const controller = this.controller;
    const ownershipToken = this.ownershipToken;
    const outsidePointerCleanup = this.outsidePointerCleanup;
    const focusOrigin = this.focusOrigin;
    const captureOwnedFocus = this.ownsFocus();
    this.surface = null;
    this.controller = null;
    this.ownershipToken = null;
    this.outsidePointerCleanup = null;
    this.focusOrigin = null;
    this.restoreFocusOnClose = false;
    this.revealIntent?.unmount();
    this.revealIntent = null;
    outsidePointerCleanup?.();
    surface?.destroy();
    controller?.destroy();
    ownershipToken?.release();
    this.options.onClose?.();
    this.restoreReleasedFocus(restoreFocus, captureOwnedFocus, focusOrigin);
  }

  private restoreReleasedFocus(
    restoreFocus: boolean,
    captureOwnedFocus: boolean,
    focusOrigin: HTMLElement | null,
  ): void {
    if (!restoreFocus || !captureOwnedFocus || focusOrigin == null) return;
    if (this.canRestoreFocus(focusOrigin)) focusOrigin.focus({ preventScroll: true });
  }

  private currentFocusOrigin(): HTMLElement | null {
    const active = this.options.host.ownerDocument.activeElement;
    return isRealmHTMLElement(active) ? active : null;
  }

  private canRestoreFocus(element: HTMLElement): boolean {
    if (!element.isConnected || element.ownerDocument !== this.options.host.ownerDocument)
      return false;
    const ownerWindow = element.ownerDocument.defaultView;
    if (ownerWindow == null) return false;
    const style = ownerWindow.getComputedStyle(element);
    return (
      style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse'
    );
  }
}
