import { uiText } from '../../languages/messages';
import {
  creationFailureMessage,
  isProjectCreationError,
  projectCreationFailureNotice,
  type ProjectCreateRequest,
} from '../../projects/projectCreation';
import { isRealmNode } from '../../ui/domRealm';
import { isImeOwnedEvent } from '../../ui/ime';
import { mountProjectCellEditorPosition } from './projectCellEditorPosition';

interface ProjectCreationContext {
  readonly source?: 'footer' | 'column';
  readonly statusId?: string;
  readonly statusLabel?: string;
}

interface ProjectCreationComposerOpenOptions extends ProjectCreationContext {
  readonly anchor: HTMLElement;
}

interface ProjectCreationComposerOptions {
  readonly host: HTMLElement;
  readonly boundary: HTMLElement;
  readonly statuses: () => ReadonlyArray<{ id: string; label: string }>;
  readonly create: (request: ProjectCreateRequest) => Promise<string | null>;
  readonly created: (path: string, statusId: string | undefined) => void;
  readonly failed: (error: unknown) => void;
  readonly openProject: (path: string) => void;
}

interface RetainedDraft {
  name: string;
  statusId: string | undefined;
  statusLabel: string | undefined;
  recoveryPath: string | undefined;
  blockedPath: string | undefined;
  error: string | undefined;
}

/** The draft's error line text; a failure without a message leaves the line hidden. */
function draftErrorText(error: unknown): string | undefined {
  if (isProjectCreationError(error) && error.phase === 'verification')
    return projectCreationFailureNotice(error);
  const message = creationFailureMessage(error);
  return message.length > 0 ? message : undefined;
}

/** Owns the single retained project-name composer and its in-flight command. */
export class ProjectCreationComposer {
  private surface_abyssPrivate: HTMLElement | undefined;
  private anchor_abyssPrivate: HTMLElement | undefined;
  private positionCleanup_abyssPrivate: (() => void) | undefined;
  private submitting_abyssPrivate = false;
  private destroyed_abyssPrivate = false;
  private creationContext_abyssPrivate: ProjectCreationContext = {};
  private draft_abyssPrivate: RetainedDraft = {
    name: '',
    statusId: undefined,
    statusLabel: undefined,
    recoveryPath: undefined,
    blockedPath: undefined,
    error: undefined,
  };

  constructor(private readonly options_abyssPrivate: ProjectCreationComposerOptions) {}

  open({ anchor, ...context }: ProjectCreationComposerOpenOptions): void {
    if (this.destroyed_abyssPrivate) return;
    if (this.surface_abyssPrivate !== undefined) {
      this.surface_abyssPrivate
        .querySelector<HTMLInputElement>('.abyss-project-creation-name')
        ?.focus();
      return;
    }
    this.restoreDraftStatus_abyssPrivate(context);
    this.creationContext_abyssPrivate = context;
    this.anchor_abyssPrivate = anchor;
    this.render_abyssPrivate();
  }

  private restoreDraftStatus_abyssPrivate(options: ProjectCreationContext): void {
    if (
      this.submitting_abyssPrivate ||
      this.draft_abyssPrivate.recoveryPath !== undefined ||
      this.draft_abyssPrivate.blockedPath !== undefined
    )
      return;
    const retained =
      this.creationContext_abyssPrivate.source === options.source &&
      this.creationContext_abyssPrivate.statusId === options.statusId
        ? this.options_abyssPrivate
            .statuses()
            .find(({ id }) => id === this.draft_abyssPrivate.statusId)
        : undefined;
    this.draft_abyssPrivate.statusId = retained?.id ?? options.statusId;
    this.draft_abyssPrivate.statusLabel = retained?.label ?? options.statusLabel;
    this.draft_abyssPrivate.error = undefined;
  }

  destroy(): void {
    this.destroyed_abyssPrivate = true;
    this.close_abyssPrivate(false);
  }

  private render_abyssPrivate(): void {
    const anchor = this.anchor_abyssPrivate;
    if (anchor?.isConnected !== true) return;
    const surface = this.options_abyssPrivate.host.createDiv({
      cls: 'abyss-project-creation-composer',
      attr: { role: 'dialog', 'aria-label': uiText('createProject') },
    });
    this.surface_abyssPrivate = surface;
    const header = surface.createDiv({ cls: 'abyss-project-creation-header' });
    const title = header.createDiv({
      cls: 'abyss-project-creation-title',
      text: uiText('newProject'),
    });
    title.id = `abyss-project-creation-${String(Date.now())}`;
    surface.setAttribute('aria-labelledby', title.id);
    const input = surface.createEl('input', {
      cls: 'abyss-project-creation-name',
      attr: {
        type: 'text',
        enterkeyhint: 'enter',
        placeholder: uiText('projectName'),
        'aria-label': uiText('projectNameLabel'),
      },
    });
    input.value = this.draft_abyssPrivate.name;
    const error = surface.createDiv({
      cls: 'abyss-project-creation-error',
      attr: { role: 'alert' },
    });
    error.setText(this.draft_abyssPrivate.error ?? '');
    error.hidden = this.draft_abyssPrivate.error === undefined;
    this.renderActions_abyssPrivate(surface, input);
    surface.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && event.target === input && !isImeOwnedEvent(event)) {
        event.preventDefault();
        this.submit_abyssPrivate(input);
      }
    });
    surface.ownerDocument.addEventListener(
      'keydown',
      this.handleDocumentKeyDown_abyssPrivate,
      true,
    );
    surface.ownerDocument.addEventListener(
      'pointerdown',
      this.handlePointerDown_abyssPrivate,
      true,
    );
    this.positionCleanup_abyssPrivate = mountProjectCellEditorPosition({
      anchor,
      host: surface,
      boundary: this.options_abyssPrivate.boundary,
      positioningContainer: this.options_abyssPrivate.host,
      preferredWidth: 320,
    });
    this.patchSurface_abyssPrivate();
    if (!input.readOnly) input.focus({ preventScroll: true });
  }

  private renderActions_abyssPrivate(surface: HTMLElement, input: HTMLInputElement): void {
    const actions = surface.createDiv({ cls: 'abyss-project-creation-actions' });
    const submit = actions.createEl('button', {
      cls: 'mod-cta abyss-project-creation-submit',
      text: uiText('create'),
      attr: { type: 'button' },
    });
    const open = actions.createEl('button', {
      cls: 'abyss-project-creation-open',
      text: uiText('openNote'),
      attr: { type: 'button' },
    });
    open.addEventListener('click', () => {
      const blockedPath = this.draft_abyssPrivate.blockedPath;
      if (blockedPath !== undefined) this.options_abyssPrivate.openProject(blockedPath);
    });
    const another = actions.createEl('button', {
      cls: 'abyss-project-creation-another',
      text: uiText('createAnother'),
      attr: { type: 'button' },
    });
    another.addEventListener('click', () => {
      this.draft_abyssPrivate = {
        name: '',
        statusId: this.creationContext_abyssPrivate.statusId,
        statusLabel: this.creationContext_abyssPrivate.statusLabel,
        recoveryPath: undefined,
        blockedPath: undefined,
        error: undefined,
      };
      input.value = '';
      this.patchSurface_abyssPrivate();
      input.focus({ preventScroll: true });
    });
    const cancel = actions.createEl('button', {
      cls: 'abyss-project-creation-cancel',
      text: uiText('cancel'),
      attr: { type: 'button' },
    });
    submit.addEventListener('click', () => {
      this.submit_abyssPrivate(input);
    });
    cancel.addEventListener('click', () => {
      this.close_abyssPrivate(true);
    });
  }

  private readonly handlePointerDown_abyssPrivate = (event: PointerEvent): void => {
    const surface = this.surface_abyssPrivate;
    if (
      surface === undefined ||
      !isRealmNode(event.target, 'Node') ||
      surface.contains(event.target)
    ) {
      return;
    }
    this.close_abyssPrivate(false);
  };

  private readonly handleDocumentKeyDown_abyssPrivate = (event: KeyboardEvent): void => {
    const surface = this.surface_abyssPrivate;
    if (event.key !== 'Escape' || surface === undefined || isImeOwnedEvent(event)) return;
    const active = surface.ownerDocument.activeElement;
    const restoreFocus = active === surface.ownerDocument.body || surface.contains(active);
    event.preventDefault();
    event.stopPropagation();
    this.close_abyssPrivate(restoreFocus);
  };

  private close_abyssPrivate(restoreFocus: boolean): void {
    const surface = this.surface_abyssPrivate;
    if (surface === undefined) return;
    const input = surface.querySelector<HTMLInputElement>('.abyss-project-creation-name');
    if (input !== null) this.draft_abyssPrivate.name = input.value;
    surface.ownerDocument.removeEventListener(
      'keydown',
      this.handleDocumentKeyDown_abyssPrivate,
      true,
    );
    surface.ownerDocument.removeEventListener(
      'pointerdown',
      this.handlePointerDown_abyssPrivate,
      true,
    );
    this.positionCleanup_abyssPrivate?.();
    this.positionCleanup_abyssPrivate = undefined;
    surface.remove();
    this.surface_abyssPrivate = undefined;
    const anchor = this.anchor_abyssPrivate;
    this.anchor_abyssPrivate = undefined;
    if (restoreFocus && anchor?.isConnected === true) anchor.focus({ preventScroll: true });
  }

  private submit_abyssPrivate(input: HTMLInputElement): void {
    if (this.submitting_abyssPrivate || this.draft_abyssPrivate.blockedPath !== undefined) return;
    const name = input.value.trim();
    this.draft_abyssPrivate.name = input.value;
    if (name.length === 0) return;
    this.submitting_abyssPrivate = true;
    this.patchSurface_abyssPrivate();
    const request: ProjectCreateRequest = {
      name,
      ...(this.draft_abyssPrivate.statusId === undefined
        ? {}
        : { statusId: this.draft_abyssPrivate.statusId }),
      ...(this.draft_abyssPrivate.recoveryPath === undefined
        ? {}
        : { recoveryPath: this.draft_abyssPrivate.recoveryPath }),
    };
    void this.options_abyssPrivate.create(request).then(
      (path) => {
        this.submitting_abyssPrivate = false;
        if (path !== null) this.options_abyssPrivate.created(path, request.statusId);
        this.close_abyssPrivate(false);
        this.draft_abyssPrivate = {
          name: '',
          statusId: undefined,
          statusLabel: undefined,
          recoveryPath: undefined,
          blockedPath: undefined,
          error: undefined,
        };
      },
      (error: unknown) => {
        this.submitting_abyssPrivate = false;
        this.draft_abyssPrivate.error = draftErrorText(error);
        if (isProjectCreationError(error)) {
          if (error.phase === 'status') this.draft_abyssPrivate.recoveryPath = error.createdPath;
          else this.draft_abyssPrivate.blockedPath = error.createdPath;
        }
        this.options_abyssPrivate.failed(error);
        this.patchSurface_abyssPrivate();
      },
    );
  }

  private patchSurface_abyssPrivate(): void {
    const surface = this.surface_abyssPrivate;
    if (surface === undefined) return;
    this.patchStatus_abyssPrivate(surface);
    const blocked = this.draft_abyssPrivate.blockedPath !== undefined;
    surface.setAttribute('aria-busy', String(this.submitting_abyssPrivate));
    const input = surface.querySelector<HTMLInputElement>('.abyss-project-creation-name');
    if (input !== null) input.readOnly = this.submitting_abyssPrivate || blocked;
    const submit = surface.querySelector<HTMLButtonElement>('.abyss-project-creation-submit');
    if (submit !== null) {
      submit.disabled = this.submitting_abyssPrivate || blocked;
      submit.setText(this.submitLabel_abyssPrivate());
    }
    const error = surface.querySelector<HTMLElement>('.abyss-project-creation-error');
    if (error !== null) {
      error.setText(this.draft_abyssPrivate.error ?? '');
      error.hidden = this.draft_abyssPrivate.error === undefined;
    }
    const open = surface.querySelector<HTMLButtonElement>('.abyss-project-creation-open');
    if (open !== null) open.hidden = !blocked;
    const another = surface.querySelector<HTMLButtonElement>('.abyss-project-creation-another');
    if (another !== null) another.hidden = !blocked;
  }

  private patchStatus_abyssPrivate(surface: HTMLElement): void {
    const { statusId, statusLabel, recoveryPath, blockedPath } = this.draft_abyssPrivate;
    const header = surface.querySelector<HTMLElement>('.abyss-project-creation-header');
    if (header === null) return;
    let picker = header.querySelector<HTMLSelectElement>('.abyss-project-creation-status');
    if (statusId === undefined) {
      picker?.remove();
      return;
    }
    if (picker === null) {
      picker = header.createEl('select', {
        cls: 'dropdown abyss-project-creation-status',
        attr: { 'aria-label': uiText('projectStatus') },
      });
      for (const { id, label } of this.options_abyssPrivate.statuses()) {
        picker.createEl('option', { value: id, text: label });
      }
      const select = picker;
      select.addEventListener('change', () => {
        this.draft_abyssPrivate.statusId = select.value;
        this.draft_abyssPrivate.statusLabel = select.selectedOptions[0]?.text;
      });
    }
    if (!Array.from(picker.options).some((option) => option.value === statusId)) {
      picker.createEl('option', { value: statusId, text: statusLabel ?? statusId });
    }
    picker.value = statusId;
    picker.disabled =
      this.submitting_abyssPrivate || recoveryPath !== undefined || blockedPath !== undefined;
  }

  private submitLabel_abyssPrivate(): string {
    return this.draft_abyssPrivate.recoveryPath === undefined
      ? uiText('create')
      : uiText('retryStatus');
  }
}
