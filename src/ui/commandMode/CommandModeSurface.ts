import { Component, Menu, Notice, parseLinktext, setIcon, setTooltip, type App } from 'obsidian';
import { discardedHistoryPreview } from '../../ai/commandHistoryMetadata';
import { displayCommand } from '../../ai/commandMessages';
import type { CommandSessionOwner } from '../../ai/CommandSessionOwner';
import {
  CommandFailure,
  type CommandSessionSnapshot,
  type CommandSubmissionBasis,
} from '../../ai/commandTypes';
import { hasMaterialCommandWork } from '../../ai/commandWriteSubjects';
import { CommandVoiceController } from '../../ai/voice/CommandVoiceController';
import type { CommandTranscriptionPort } from '../../ai/voice/ProviderTranscription';
import { messagesVersion, onMessagesChanged, t } from '../../languages/messages';
import type { ProjectsSettings } from '../../settings/types';
import type { StatusRegistry } from '../../status/StatusRegistry';
import { showMenuAtMouseEventWithFocus } from '../nativeMenuFocus';
import { runAsyncAction } from '../runAsyncAction';
import type {
  CaptureExtension,
  CaptureExtensionHost,
  CaptureTaskTarget,
} from '../taskCapture/CaptureSurface';
import { updateTaskTagContent } from '../taskMetadataContent';
import { decorateTaskTextDifference } from '../taskTextDifference';
import { createToolbarButton, setToolbarAction } from '../toolbarButton';
import { CommandChangeViewport } from './CommandChangeViewport';
import { dependencyContent } from './commandDependencyDisplay';
import { CommandElapsedTime, type CommandElapsedMemory } from './CommandElapsedTime';
import { CommandHistoryPopover } from './CommandHistoryPopover';
import { CommandNotes } from './CommandNotes';
import { CommandProjects } from './CommandProjects';
import {
  CommandTree,
  type CommandPresentationMemory,
  type CommandTreeOptions,
} from './CommandTree';
import { CommandVoiceWaveform } from './CommandVoiceWaveform';

export interface CommandSurfaceMemory extends CommandElapsedMemory {
  active: boolean;
  selectionStart: number;
  selectionEnd: number;
  scrollTop: number;
  presentation?: CommandPresentationMemory;
  scrolledChange?: string;
}
export interface CommandModeOptions extends Pick<
  CommandTreeOptions,
  'formatDate' | 'getDateClass' | 'getTagAppearance' | 'showSource'
> {
  readonly app: App;
  readonly availability?: () => { agent: boolean; voice: boolean };
  readonly startWithSelection?: boolean;
  readonly knownVoiceMode?: () => 'manual' | 'continuous' | undefined;
  readonly availabilityRevision?: () => number;
  readonly transcription?: CommandTranscriptionPort;
  readonly owner: () => CommandSessionOwner | Promise<CommandSessionOwner>;
  readonly memory: CommandSurfaceMemory;
  readonly registry: StatusRegistry;
  readonly projectSettings: () => ProjectsSettings;
  readonly context: () => string;
  readonly close: (restoreFocus?: boolean) => void;
  readonly navigate: (target: string, revision: string, intent: 'feedback' | 'reveal') => boolean;
}
type PrimaryAction = 'send' | 'save' | 'stop';
const contentFields = [
  'id',
  'proposal',
  'entities',
  'dependencyReads',
  'focus',
  'exchanges',
  'journal',
  'presentation',
  'actual',
  'recovery',
  'recoveryEvidence',
  'blocked',
] as const satisfies ReadonlyArray<keyof CommandSessionSnapshot>;
function busyPhase(state: CommandSessionSnapshot): boolean {
  return ['thinking', 'searching', 'writing'].includes(state.status.kind);
}
function readyToSave(state: CommandSessionSnapshot): boolean {
  return (
    state.status.kind === 'ready' &&
    hasMaterialCommandWork(state) &&
    state.activeQuestion === null &&
    !state.blocked &&
    state.pendingTransition == null &&
    (state.recovery ?? 'live') === 'live'
  );
}
function needsResolution(state: CommandSessionSnapshot): boolean {
  return (
    state.activeQuestion !== null ||
    state.status.kind === 'error' ||
    state.blocked ||
    state.pendingTransition != null
  );
}
export class CommandModeSurface implements CaptureExtension {
  private readonly component_abyssPrivate = new Component();
  private readonly phase: HTMLElement;
  private readonly phaseLabel_abyssPrivate: HTMLElement;
  private readonly voicePhase: HTMLElement;
  private readonly elapsed: CommandElapsedTime;
  private readonly content_abyssPrivate: HTMLElement;
  private readonly viewport: CommandChangeViewport;
  private scrollGeneration_abyssPrivate = 0;
  private readonly treeHost: HTMLElement;
  private readonly dependencyHost: HTMLElement;
  private readonly latest: HTMLElement;
  private readonly question: HTMLElement;
  private readonly historyButton_abyssPrivate: HTMLButtonElement;
  private readonly toggle: HTMLButtonElement;
  private readonly toolbar: HTMLElement;
  private readonly primary: HTMLButtonElement;
  private readonly microphone_abyssPrivate: HTMLButtonElement;
  private readonly waveform_abyssPrivate: CommandVoiceWaveform;
  private voice: CommandVoiceController | undefined;
  private primaryAction_abyssPrivate: PrimaryAction = 'send';
  private readonly projects: CommandProjects;
  private readonly notes: CommandNotes;
  private tree: CommandTree | undefined;
  private owner: CommandSessionOwner | undefined;
  private noteReview_abyssPrivate:
    ReturnType<CommandSessionOwner['registerNoteReview']> | undefined;
  private unsubscribe_abyssPrivate: (() => void) | undefined;
  private menu: Menu | undefined;
  private history: CommandHistoryPopover | undefined;
  private releaseMenu_abyssPrivate = (): void => {};
  private live = true;
  private commandActive_abyssPrivate = false;
  private modeGeneration_abyssPrivate = 0;
  private openingTaskSessions_abyssPrivate = 0;
  private popupGeneration_abyssPrivate = 0;
  private readonly visibility_abyssPrivate = Symbol();
  private readonly initializing_abyssPrivate: boolean = true;
  private inputGeneration_abyssPrivate = 0;
  private contentLanguage_abyssPrivate = -1;
  private contentState_abyssPrivate: CommandSessionSnapshot | undefined;
  private availabilityRevision_abyssPrivate: number | undefined;
  private navigated = '';
  private phaseTimer_abyssPrivate: number | undefined;
  private pendingPhase_abyssPrivate = '';
  constructor(
    private readonly capture_abyssPrivate: CaptureExtensionHost,
    private readonly options_abyssPrivate: CommandModeOptions,
  ) {
    this.component_abyssPrivate.load();
    this.waveform_abyssPrivate = new CommandVoiceWaveform(
      capture_abyssPrivate.shell,
      capture_abyssPrivate.input,
    );
    this.toolbar = capture_abyssPrivate.shell.createDiv({
      cls: 'abyss-command-toolbar',
      attr: { role: 'toolbar', 'aria-label': t('command.captureControls') },
    });
    this.historyButton_abyssPrivate = createToolbarButton(
      this.toolbar,
      t('command.history'),
      'history',
    );
    this.toggle = createToolbarButton(this.toolbar, t('command.commandMode'), 'sparkles');
    this.microphone_abyssPrivate = createToolbarButton(
      this.toolbar,
      t('command.microphone'),
      'mic',
    );
    this.primary = createToolbarButton(this.toolbar, t('command.send'), 'arrow-up');
    this.phase = capture_abyssPrivate.element.createDiv({
      cls: 'abyss-command-phase',
      attr: { role: 'status' },
    });
    this.phase.id = `abyss-command-phase-${++nextSurface}`;
    this.phaseLabel_abyssPrivate = this.phase.createSpan();
    this.voicePhase = this.phase.createSpan({ cls: 'abyss-command-voice-phase' });
    this.elapsed = new CommandElapsedTime(
      this.phase.createSpan({ cls: 'abyss-command-elapsed' }),
      options_abyssPrivate.memory,
    );
    this.content_abyssPrivate = capture_abyssPrivate.element.createDiv({
      cls: 'abyss-command-content',
    });
    this.viewport = new CommandChangeViewport(this.content_abyssPrivate);
    const projectHost = this.content_abyssPrivate.createDiv({ cls: 'abyss-command-projects' });
    this.projects = new CommandProjects(
      projectHost,
      options_abyssPrivate,
      this.component_abyssPrivate,
      {
        allowLink: (href, path) => this.allowLink(href, path),
        changed: () => {
          if (this.live && this.active() && this.owner !== undefined)
            this.scrollChanges_abyssPrivate(this.owner.snapshot());
        },
      },
    );
    this.dependencyHost = this.content_abyssPrivate.createDiv();
    this.treeHost = this.content_abyssPrivate.createDiv({ cls: 'abyss-command-tree' });
    this.notes = new CommandNotes(
      this.content_abyssPrivate.createDiv({ cls: 'abyss-command-notes' }),
      options_abyssPrivate.app,
      this.component_abyssPrivate,
      {
        memory: options_abyssPrivate.memory,
        allowLink: (href, path) => this.allowLink(href, path),
        changed: () => {
          if (!this.live || !this.active() || this.owner === undefined) return;
          const state = this.owner.snapshot();
          this.renderPrimary_abyssPrivate(state);
          this.renderPhase_abyssPrivate(state, this.busy(state));
          this.scrollChanges_abyssPrivate(state);
        },
      },
    );
    this.latest = capture_abyssPrivate.element.createDiv({ cls: 'abyss-command-latest' });
    this.question = capture_abyssPrivate.element.createDiv({ cls: 'abyss-command-question' });
    this.initialize_abyssPrivate();
    this.initializing_abyssPrivate = false;
  }
  private initialize_abyssPrivate(): void {
    try {
      this.component_abyssPrivate.register(
        onMessagesChanged(() => {
          this.refreshLanguage_abyssPrivate();
        }),
      );
      this.bindControls_abyssPrivate();
      this.bindInputSizing_abyssPrivate();
      this.setActive(this.options_abyssPrivate.memory.active);
      this.renderMicrophone_abyssPrivate();
    } catch (error) {
      this.destroy();
      throw error;
    }
  }
  refreshTagAppearance(): void {
    const lookup = this.options_abyssPrivate.getTagAppearance;
    if (lookup === undefined) return;
    const chips = this.content_abyssPrivate.querySelectorAll<HTMLElement>(
      '.abyss-task-meta-right > .abyss-task-tag[data-tag]',
    );
    for (const chip of chips) {
      const tag = chip.dataset['tag'];
      if (tag === undefined) continue;
      const previous = chip.textContent;
      updateTaskTagContent(chip, tag, lookup(tag));
      if (previous !== chip.textContent && chip.dataset['change'] === 'changed')
        decorateTaskTextDifference(chip, '');
    }
  }

  private refreshLanguage_abyssPrivate(): void {
    if (!this.live) return;
    this.menu?.hide();
    this.history?.refreshLanguage();
    this.toolbar.setAttribute('aria-label', t('command.captureControls'));
    setToolbarAction(this.historyButton_abyssPrivate, t('command.history'), 'history');
    setToolbarAction(this.toggle, t('command.commandMode'), 'sparkles');
    this.labelInput_abyssPrivate(this.active());
    this.renderMicrophone_abyssPrivate();
    if (!this.active()) {
      this.renderOrdinaryVoice_abyssPrivate();
      return;
    }
    if (this.owner !== undefined) this.render(this.owner.snapshot());
  }
  private labelInput_abyssPrivate(command: boolean): void {
    this.capture_abyssPrivate.setInputLabel(t(command ? 'command.command' : 'command.addTask'));
    this.capture_abyssPrivate.input.placeholder = t(
      command ? 'command.inputPlaceholder' : 'command.taskName',
    );
  }
  private bindControls_abyssPrivate(): void {
    this.component_abyssPrivate.registerDomEvent(this.microphone_abyssPrivate, 'click', () => {
      const generation = this.modeGeneration_abyssPrivate;
      this.withOwner(
        (owner) => {
          this.activateOwner_abyssPrivate(owner);
          this.voice?.toggle();
        },
        () =>
          generation === this.modeGeneration_abyssPrivate &&
          !this.capture_abyssPrivate.input.ownerDocument.hidden,
      );
    });
    this.component_abyssPrivate.registerDomEvent(
      this.microphone_abyssPrivate,
      'contextmenu',
      (event) => {
        event.preventDefault();
        this.openMenu(this.microphone_abyssPrivate, event);
      },
    );
    this.component_abyssPrivate.registerDomEvent(
      this.microphone_abyssPrivate,
      'keydown',
      (event) => {
        if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
          event.preventDefault();
          this.openMenu(this.microphone_abyssPrivate);
        }
      },
    );
    this.component_abyssPrivate.registerDomEvent(this.historyButton_abyssPrivate, 'click', () => {
      this.openHistory_abyssPrivate();
    });
    this.component_abyssPrivate.registerDomEvent(this.toggle, 'click', () => {
      this.setActive(!this.active());
    });
    this.component_abyssPrivate.registerDomEvent(this.primary, 'contextmenu', (event) => {
      event.preventDefault();
      this.openMenu(this.primary, event);
    });
    this.component_abyssPrivate.registerDomEvent(this.primary, 'keydown', (event) => {
      if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
        event.preventDefault();
        this.openMenu(this.primary);
      }
    });
    this.component_abyssPrivate.registerDomEvent(this.primary, 'click', () => {
      this.activatePrimary_abyssPrivate();
    });
    this.component_abyssPrivate.registerDomEvent(
      this.content_abyssPrivate,
      'click',
      (event) => {
        this.guardPlannedLink_abyssPrivate(event);
      },
      true,
    );
    this.component_abyssPrivate.registerDomEvent(this.capture_abyssPrivate.input, 'select', () => {
      this.remember();
    });
    this.component_abyssPrivate.registerDomEvent(this.capture_abyssPrivate.input, 'focus', () => {
      this.updateAvailability_abyssPrivate();
      if (this.active() && this.owner !== undefined)
        this.renderPrimary_abyssPrivate(this.owner.snapshot());
    });
  }
  private updateAvailability_abyssPrivate(
    availability = this.options_abyssPrivate.availability?.(),
  ): void {
    this.availabilityRevision_abyssPrivate = this.options_abyssPrivate.availabilityRevision?.();
    const agent = availability?.agent !== false;
    this.toggle.hidden = !agent;
    this.updateHistoryAvailability_abyssPrivate(agent);
    this.microphone_abyssPrivate.hidden =
      availability?.voice === false ||
      this.options_abyssPrivate.transcription === undefined ||
      (this.active() && !agent);
    this.microphone_abyssPrivate.disabled = this.microphone_abyssPrivate.hidden === true;
  }
  private updateHistoryAvailability_abyssPrivate(available: boolean): void {
    this.historyButton_abyssPrivate.hidden = !available;
    this.historyButton_abyssPrivate.disabled = !available;
    if (!available) this.history?.close(false);
  }
  private bindInputSizing_abyssPrivate(): void {
    const win = this.capture_abyssPrivate.input.win as Window & {
      ResizeObserver?: typeof ResizeObserver;
    };
    if (typeof win.ResizeObserver === 'function') {
      let width = -1,
        frame: number | undefined;
      const observer = new win.ResizeObserver(() => {
        const next = this.capture_abyssPrivate.input.clientWidth;
        if (width === next) return;
        width = next;
        this.waveform_abyssPrivate.resize();
        frame ??= win.requestAnimationFrame(() => {
          frame = undefined;
          this.sizeInput();
        });
      });
      observer.observe(this.capture_abyssPrivate.input);
      this.component_abyssPrivate.register(() => {
        observer.disconnect();
        if (frame !== undefined) win.cancelAnimationFrame(frame);
      });
    }
    this.component_abyssPrivate.registerDomEvent(this.capture_abyssPrivate.input, 'input', () => {
      this.sizeInput();
    });
  }
  addTasks(tasks: readonly CaptureTaskTarget[]): void {
    if (this.options_abyssPrivate.availability?.().agent === false) return;
    runAsyncAction(this.openTaskSession_abyssPrivate(tasks));
  }
  private async openTaskSession_abyssPrivate(tasks: readonly CaptureTaskTarget[]): Promise<void> {
    const generation = this.modeGeneration_abyssPrivate;
    const current = (): boolean => this.live && this.modeGeneration_abyssPrivate === generation;
    this.openingTaskSessions_abyssPrivate++;
    this.primary.disabled = true;
    try {
      const owner = await (this.owner ?? this.options_abyssPrivate.owner());
      if (!current()) return;
      this.owner = owner;
      await owner.startTaskSession(tasks);
      if (current() && !this.active()) this.setActive(true, 'preference');
    } catch (error) {
      new Notice(
        error instanceof CommandFailure ? error.displayMessage : t('command.selectionUnverified'),
      );
      if (!(error instanceof CommandFailure)) throw error;
    } finally {
      this.openingTaskSessions_abyssPrivate--;
      if (this.live) this.refreshTaskSessionPrimary_abyssPrivate();
    }
  }
  private refreshTaskSessionPrimary_abyssPrivate(): void {
    if (this.active() && this.owner !== undefined)
      this.renderPrimary_abyssPrivate(this.owner.snapshot());
    else if (!this.active()) this.setPrimary_abyssPrivate('send', false);
  }
  active(): boolean {
    return this.commandActive_abyssPrivate;
  }
  private setActive(requested: boolean, reason: 'open' | 'history' | 'preference' = 'open'): void {
    const availability = this.options_abyssPrivate.availability?.();
    const active = this.shouldActivate_abyssPrivate(requested, availability);
    this.retirePreviousInput_abyssPrivate(active);
    const generation = ++this.modeGeneration_abyssPrivate;
    this.commandActive_abyssPrivate = active;
    this.updateAvailability_abyssPrivate(availability);
    if (!this.openingSelection_abyssPrivate()) this.options_abyssPrivate.memory.active = active;
    this.capture_abyssPrivate.element.classList.remove('abyss-capture-surface--voice');
    this.toggle.setAttribute('aria-pressed', String(active));
    this.phase.hidden = !active;
    this.content_abyssPrivate.hidden = !active;
    this.latest.hidden = !active || this.latest.textContent === '';
    this.question.hidden = !active || this.question.textContent === '';
    if (active) {
      this.withOwner(
        (owner) => {
          this.activateCommand_abyssPrivate(owner, reason);
        },
        () => generation === this.modeGeneration_abyssPrivate,
        () => {
          this.capture_abyssPrivate.input.readOnly = true;
          this.capture_abyssPrivate.input.setAttribute('aria-busy', 'true');
          this.phaseLabel_abyssPrivate.textContent = t('command.openingSession');
          this.setPrimary_abyssPrivate('send', true);
        },
      );
    } else {
      this.deactivateCommand_abyssPrivate();
      this.openOrdinaryVoice_abyssPrivate(generation);
    }
    if (!this.initializing_abyssPrivate) this.capture_abyssPrivate.refresh();
  }
  private openingSelection_abyssPrivate(): boolean {
    return this.initializing_abyssPrivate && this.options_abyssPrivate.startWithSelection === true;
  }
  private shouldActivate_abyssPrivate(
    requested: boolean,
    availability?: { agent: boolean },
  ): boolean {
    return requested && availability?.agent !== false && !this.openingSelection_abyssPrivate();
  }
  private openOrdinaryVoice_abyssPrivate(generation: number): void {
    if (
      this.initializing_abyssPrivate &&
      !this.openingSelection_abyssPrivate() &&
      this.microphone_abyssPrivate.hidden === false &&
      this.options_abyssPrivate.knownVoiceMode?.() !== 'manual'
    ) {
      this.withOwner(
        (owner) => {
          if (owner.snapshot().voiceMode !== 'continuous') return;
          this.activateOwner_abyssPrivate(owner);
          this.startContinuous_abyssPrivate();
        },
        () => generation === this.modeGeneration_abyssPrivate,
      );
    }
  }
  private retirePreviousInput_abyssPrivate(active: boolean): void {
    if (active) {
      if (!this.active()) this.voice?.stop();
      return;
    }
    this.inputGeneration_abyssPrivate++;
    this.clearPhaseTimer_abyssPrivate();
    this.elapsed.dispose();
  }
  private activateCommand_abyssPrivate(
    owner: CommandSessionOwner,
    reason: 'open' | 'history' | 'preference',
  ): void {
    this.activateOwner_abyssPrivate(owner);
    this.bindNoteReview_abyssPrivate();
    owner.updateContext(this.options_abyssPrivate.context());
    this.options_abyssPrivate.memory.presentation ??= new Map();
    this.tree ??= new CommandTree(this.treeHost, {
      ...this.options_abyssPrivate,
      dependencyHost: this.dependencyHost,
      projectTaskHost: (id) => this.projects.taskHost(id),
      owner,
      component: this.component_abyssPrivate,
      presentation: this.options_abyssPrivate.memory.presentation,
      isCurrent: () => this.live && this.active(),
      failure: (message) => {
        this.failure(message);
      },
      allowLink: (href, path) => this.allowLink(href, path),
    });
    this.unsubscribe_abyssPrivate ??= owner.subscribe((state) => {
      this.render(state);
    });
    this.restoreCommandInput_abyssPrivate();
    if (reason === 'open') this.startContinuous_abyssPrivate();
  }
  private deactivateCommand_abyssPrivate(): void {
    this.tree?.destroy();
    this.tree = undefined;
    this.contentState_abyssPrivate = undefined;
    this.voice?.stop();
    this.releaseNoteReview_abyssPrivate();
    this.unsubscribe_abyssPrivate?.();
    this.unsubscribe_abyssPrivate = undefined;
    if (this.owner !== undefined)
      runAsyncAction(
        this.owner.hide(this.visibility_abyssPrivate),
        t('command.retainSessionError'),
      );
    this.labelInput_abyssPrivate(false);
    this.setPrimary_abyssPrivate('send', false);
  }
  private restoreCommandInput_abyssPrivate(): void {
    this.labelInput_abyssPrivate(true);
    this.capture_abyssPrivate.input.readOnly = false;
    this.capture_abyssPrivate.input.setAttribute('aria-describedby', this.phase.id);
    this.capture_abyssPrivate.input.setSelectionRange(
      this.options_abyssPrivate.memory.selectionStart,
      this.options_abyssPrivate.memory.selectionEnd,
    );
    this.content_abyssPrivate.scrollTop = this.options_abyssPrivate.memory.scrollTop;
  }
  private withOwner(
    action: (owner: CommandSessionOwner) => void,
    current: () => boolean,
    loading?: () => void,
  ): void {
    const resolved = this.owner ?? this.options_abyssPrivate.owner();
    const accept = (owner: CommandSessionOwner): void => {
      if (!this.live || !current()) return;
      this.owner = owner;
      action(owner);
    };
    if (!(resolved instanceof Promise)) {
      accept(resolved);
      return;
    }
    loading?.();
    runAsyncAction(
      resolved.then(accept, (error: unknown) => {
        if (!this.live || !current()) return;
        this.failure(t('command.openHistoryFailed'));
        throw error;
      }),
      t('command.openHistoryFailed'),
    );
  }
  private activateOwner_abyssPrivate(owner: CommandSessionOwner): void {
    owner.open(this.visibility_abyssPrivate);
    this.bindVoice();
  }
  edited(): void {
    this.refreshChangedAvailability_abyssPrivate();
    this.waveform_abyssPrivate.clear();
    this.voice?.edited();
  }
  input(text: string): void {
    this.inputGeneration_abyssPrivate++;
    this.voice?.clearMessage();
    this.owner?.setInput(text);
    this.remember();
  }
  private bindNoteReview_abyssPrivate(): void {
    this.noteReview_abyssPrivate ??= this.owner?.registerNoteReview(
      (basis) => this.live && this.active() && this.notes.reviewStatus(basis) === 'ready',
    );
  }
  private releaseNoteReview_abyssPrivate(): void {
    this.noteReview_abyssPrivate?.dispose();
    this.noteReview_abyssPrivate = undefined;
  }
  private bindVoice(): void {
    if (
      this.voice !== undefined ||
      this.owner === undefined ||
      this.options_abyssPrivate.transcription === undefined
    )
      return;
    const win = this.capture_abyssPrivate.input.ownerDocument.defaultView;
    if (win === null) return;
    this.voice = new CommandVoiceController({
      owner: this.owner,
      visibility: this.visibility_abyssPrivate,
      window: win,
      transcription: this.options_abyssPrivate.transcription,
      mode: () => this.voiceMode(),
      ordinary: () => !this.active(),
      continuousAvailable: () => {
        this.updateAvailability_abyssPrivate();
        return this.voiceMode() === 'continuous';
      },
      input: () =>
        this.active()
          ? this.capture_abyssPrivate.input.value
          : this.capture_abyssPrivate.ordinaryVoiceInput(),
      retain: (text) => {
        this.inputGeneration_abyssPrivate++;
        if (this.active()) this.owner?.setInput(text);
        else this.capture_abyssPrivate.replaceOrdinaryInput(text);
      },
      submit: (text, basis, admission) => {
        const owner = this.submissionOwner_abyssPrivate();
        if (owner === undefined) return Promise.resolve(false);
        owner.updateContext(this.options_abyssPrivate.context());
        return owner.enqueueVoice(
          text,
          basis,
          {
            noteReview: this.noteReview_abyssPrivate?.token,
            visibility: this.visibility_abyssPrivate,
          },
          admission,
        );
      },
      send: (text, basis, admission) => {
        if (!this.live || !admission()) return;
        if (this.active())
          runAsyncAction(this.submitText(text, basis, admission), t('command.runFailed'));
        else
          this.capture_abyssPrivate.submitOrdinary(
            this.voiceMode() === 'continuous' ? 'voice' : undefined,
          );
      },
      activity: (samples, listening) => {
        const speaking = String(samples !== undefined);
        if (this.microphone_abyssPrivate.dataset['speaking'] !== speaking)
          this.microphone_abyssPrivate.dataset['speaking'] = speaking;
        if (listening) this.waveform_abyssPrivate.draw(samples);
        else this.waveform_abyssPrivate.clear();
      },
      changed: () => {
        if (!this.live || this.owner === undefined) return;
        if (!this.active()) {
          this.renderOrdinaryVoice_abyssPrivate();
          return;
        }
        const state = this.owner.snapshot();
        this.renderPrimary_abyssPrivate(state);
        this.renderPhase_abyssPrivate(state, this.busy(state));
        this.renderMicrophone_abyssPrivate();
      },
    });
    this.renderMicrophone_abyssPrivate();
  }
  private startContinuous_abyssPrivate(): void {
    if (this.microphone_abyssPrivate.hidden === false && this.voice !== undefined)
      this.voice.startContinuous();
  }
  private voiceMode(): 'manual' | 'continuous' {
    return this.microphone_abyssPrivate.hidden === false
      ? (this.owner?.snapshot().voiceMode ?? 'manual')
      : 'manual';
  }
  private renderOrdinaryVoice_abyssPrivate(): void {
    const status = this.voice?.status();
    this.voicePhase.hidden = true;
    this.phase.hidden = status === undefined;
    this.capture_abyssPrivate.element.classList.toggle(
      'abyss-capture-surface--voice',
      status !== undefined,
    );
    if (status !== undefined) this.phaseLabel_abyssPrivate.textContent = status.message;
    this.setPrimary_abyssPrivate('send', false);
    if (this.owner !== undefined) this.renderMicrophone_abyssPrivate();
  }
  prepareOrdinarySubmit(): void {
    if (this.openingTaskSessions_abyssPrivate > 0) return;
    if (this.capture_abyssPrivate.ordinaryVoiceInput().trim() !== '')
      this.voice?.stopIfWaitingForSpeech();
  }
  pendingInput(): boolean {
    return (
      this.openingTaskSessions_abyssPrivate > 0 ||
      this.voice?.active() === true ||
      this.voice?.pending() === true
    );
  }
  private renderMicrophone_abyssPrivate(): void {
    const mode = this.voiceMode(),
      active = this.voice?.microphoneActive() === true;
    if (!active) this.waveform_abyssPrivate.clear();
    const icon = microphoneIcon(mode, active);
    if (this.microphone_abyssPrivate.dataset['voiceIcon'] !== icon) {
      this.microphone_abyssPrivate.dataset['voiceIcon'] = icon;
      setIcon(this.microphone_abyssPrivate, icon);
      if (icon === 'square')
        this.microphone_abyssPrivate.querySelector('svg')?.setAttribute('fill', 'currentColor');
    }
    this.describeMicrophone_abyssPrivate(mode);
    this.microphone_abyssPrivate.setAttribute(
      'aria-label',
      t(mode === 'manual' && active ? 'command.stopDictation' : 'command.microphone'),
    );
    this.microphone_abyssPrivate.dataset['voiceMode'] = mode;
    this.microphone_abyssPrivate.dataset['speaking'] = String(this.voice?.speaking() === true);
    this.microphone_abyssPrivate.setAttribute('aria-pressed', String(active));
    this.capture_abyssPrivate.input.toggleAttribute('data-recording', active);
  }
  private describeMicrophone_abyssPrivate(mode: 'manual' | 'continuous'): void {
    const status = this.voice?.status();
    const message = status?.message ?? t('command.microphoneInputMode');
    const parts = [t(mode === 'continuous' ? 'command.continuous' : 'command.dictation'), message];
    const queued = this.owner?.queuedVoice() ?? 0;
    if (queued > 0) parts.push(t('command.queuedCount', { count: String(queued) }));
    const description = parts.join(' · ');
    setTooltip(this.microphone_abyssPrivate, description);
    this.microphone_abyssPrivate.setAttribute('aria-description', description);
  }
  submit(): void {
    const owner = this.owner;
    if (!this.live || this.openingTaskSessions_abyssPrivate > 0) return;
    if (this.finishVoice_abyssPrivate()) return;
    if (!this.active()) {
      this.capture_abyssPrivate.submitOrdinary();
      return;
    }
    if (owner === undefined) return;
    if (this.capture_abyssPrivate.input.value.trim() === '' && this.busy(owner.snapshot())) return;
    const state = owner.snapshot();
    this.voice?.clearMessage();
    runAsyncAction(
      this.submitText(this.capture_abyssPrivate.input.value, {
        sessionId: state.id,
        proposalRevision: state.proposal.revision,
      }),
      t('command.runFailed'),
    );
  }
  private finishVoice_abyssPrivate(): boolean {
    return this.voiceMode() === 'manual' && this.voice?.requestSend() === true;
  }
  private submissionOwner_abyssPrivate(): CommandSessionOwner | undefined {
    this.updateAvailability_abyssPrivate();
    if (this.toggle.hidden === true) {
      this.setPrimary_abyssPrivate('send', true);
      return undefined;
    }
    return this.owner;
  }
  private async submitText(
    text: string,
    basis: CommandSubmissionBasis,
    admission?: () => boolean,
  ): Promise<void> {
    const owner = this.submissionOwner_abyssPrivate();
    if (owner === undefined) return;
    owner.updateContext(this.options_abyssPrivate.context());
    const generation = ++this.inputGeneration_abyssPrivate,
      input = owner.captureInput(),
      submission = owner.captureSubmission(this.visibility_abyssPrivate);
    const current = (): boolean =>
      this.live &&
      this.active() &&
      input.current() &&
      submission.current() &&
      admission?.() !== false;
    if (text.trim() === '')
      await owner.confirmAndStart(
        basis.proposalRevision,
        this.noteReview_abyssPrivate?.token,
        this.visibility_abyssPrivate,
      );
    else
      await owner.submit(
        text,
        basis,
        {
          noteReview: this.noteReview_abyssPrivate?.token,
          visibility: this.visibility_abyssPrivate,
        },
        current,
      );
    const next = owner.snapshot();
    if (
      generation === this.inputGeneration_abyssPrivate &&
      input.current() &&
      next.id === basis.sessionId &&
      next.input === text &&
      next.status.kind !== 'error'
    )
      owner.clearInput();
  }
  private activatePrimary_abyssPrivate(): void {
    if (this.primaryAction_abyssPrivate !== 'stop') {
      this.submit();
      return;
    }
    if (this.finishVoice_abyssPrivate()) return;
    this.inputGeneration_abyssPrivate++;
    if (this.owner !== undefined) runAsyncAction(this.owner.stop(), t('command.stopFailed'));
  }
  private setPrimary_abyssPrivate(action: PrimaryAction, disabled: boolean): void {
    const labels = {
      send: t('command.send'),
      save: t('command.saveProposal'),
      stop: t('command.stop'),
    };
    const icons = { send: 'arrow-up', save: 'check', stop: 'square' };
    setToolbarAction(this.primary, labels[action], icons[action]);
    this.primaryAction_abyssPrivate = action;
    this.primary.disabled = disabled || this.openingTaskSessions_abyssPrivate > 0;
  }
  private busy(state: CommandSessionSnapshot): boolean {
    return this.owner?.turnActive() === true || busyPhase(state);
  }
  private renderPrimary_abyssPrivate(state: CommandSessionSnapshot): void {
    this.refreshChangedAvailability_abyssPrivate();
    if (this.toggle.hidden === true) {
      this.setPrimary_abyssPrivate('send', true);
      return;
    }
    this.renderAvailablePrimary_abyssPrivate(state);
  }
  private refreshChangedAvailability_abyssPrivate(): void {
    if (
      this.availabilityRevision_abyssPrivate !== this.options_abyssPrivate.availabilityRevision?.()
    )
      this.updateAvailability_abyssPrivate();
  }
  private renderAvailablePrimary_abyssPrivate(state: CommandSessionSnapshot): void {
    if (this.renderDictationPrimary_abyssPrivate()) return;
    if (state.input.trim() !== '') {
      this.setPrimary_abyssPrivate('send', false);
      return;
    }
    if (this.busy(state)) this.setPrimary_abyssPrivate('stop', false);
    else if (readyToSave(state))
      this.setPrimary_abyssPrivate('save', this.noteReviewStatus_abyssPrivate(state) !== 'ready');
    else this.setPrimary_abyssPrivate('send', needsResolution(state));
  }
  private renderDictationPrimary_abyssPrivate(): boolean {
    if (this.voiceMode() !== 'manual') return false;
    if (this.voice?.active() === true) {
      this.setPrimary_abyssPrivate('send', false);
      return true;
    }
    if (this.voice?.pending() === true) {
      this.setPrimary_abyssPrivate('send', false);
      return true;
    }
    return false;
  }
  escape(restoreFocus = true): void {
    this.voice?.stop();
    this.remember();
    if (this.owner !== undefined)
      runAsyncAction(
        this.owner.hide(this.visibility_abyssPrivate),
        t('command.retainSessionError'),
      );
    this.options_abyssPrivate.close(restoreFocus);
  }
  private remember(): void {
    if (!this.active()) return;
    this.options_abyssPrivate.memory.selectionStart =
      this.capture_abyssPrivate.input.selectionStart ?? 0;
    this.options_abyssPrivate.memory.selectionEnd =
      this.capture_abyssPrivate.input.selectionEnd ?? 0;
    this.options_abyssPrivate.memory.scrollTop = this.content_abyssPrivate.scrollTop;
  }
  private failure(message: string): void {
    this.clearPhaseTimer_abyssPrivate();
    if (this.live) this.phaseLabel_abyssPrivate.textContent = message;
  }
  private render(state: CommandSessionSnapshot): void {
    if (!this.live || !this.active()) return;
    const input = this.capture_abyssPrivate.input;
    if (input.value !== state.input) {
      const start = input.selectionStart ?? 0,
        end = input.selectionEnd ?? start;
      input.value = state.input;
      input.setSelectionRange(start, end);
      this.sizeInput();
    }
    if (input.value !== '') this.waveform_abyssPrivate.clear();
    const isBusy = this.busy(state);
    this.renderContent_abyssPrivate(
      dependencyContent(state, this.contentState_abyssPrivate, isBusy),
    );
    this.renderPrimary_abyssPrivate(state);
    this.capture_abyssPrivate.input.setAttribute('aria-busy', String(isBusy));
    this.capture_abyssPrivate.input.setAttribute(
      'aria-invalid',
      String(state.status.kind === 'error'),
    );
    this.renderPhase_abyssPrivate(state, isBusy);
    this.renderLatest_abyssPrivate(state);
    this.question.textContent =
      state.activeQuestion === null
        ? ''
        : displayCommand(state.activeQuestion, state.activeQuestionRef);
    this.question.hidden = state.activeQuestion === null;
    this.scrollChanges_abyssPrivate(state);
    this.navigateSaved_abyssPrivate(state);
    this.reveal(state);
  }
  private renderContent_abyssPrivate(state: CommandSessionSnapshot): void {
    const previous = this.contentState_abyssPrivate;
    this.contentState_abyssPrivate = state;
    const language = messagesVersion();
    if (
      this.contentLanguage_abyssPrivate === language &&
      previous !== undefined &&
      contentFields.every((key) => state[key] === previous[key])
    )
      return;
    this.contentLanguage_abyssPrivate = language;
    const evidence = discardedHistoryPreview(state);
    const display =
      evidence !== undefined
        ? {
            ...state,
            proposal: evidence.proposal,
            focus: evidence.focus,
            preparations: evidence.preparations,
          }
        : state;
    this.notes.update(display);
    this.projects.update(display);
    this.tree?.update(display);
    this.content_abyssPrivate.classList.toggle(
      'abyss-command-content--populated',
      this.tree?.hasTasks === true ||
        this.content_abyssPrivate.querySelector(
          '.abyss-project-dashboard-header, .abyss-command-note',
        ) !== null,
    );
  }
  private renderLatest_abyssPrivate(state: CommandSessionSnapshot): void {
    const last = [...state.exchanges].reverse().find((entry) => entry.role === 'user');
    this.latest.textContent = last?.text ?? '';
    this.latest.hidden = last === undefined || last.text === state.input;
  }
  private scrollChanges_abyssPrivate(state: CommandSessionSnapshot): void {
    const generation = ++this.scrollGeneration_abyssPrivate;
    const key = `${state.id}:${state.proposal.revision}:${state.exchanges.length}`;
    if (
      busyPhase(state) ||
      this.options_abyssPrivate.memory.scrolledChange === key ||
      this.noteReviewStatus_abyssPrivate(state) === 'pending'
    )
      return;
    if (this.tree === undefined) return;
    void Promise.all([this.tree.settled, this.projects.settled]).then(
      ([result, projectsReady]) => {
        if (
          result.type !== 'ready' ||
          !projectsReady ||
          !this.live ||
          !this.active() ||
          generation !== this.scrollGeneration_abyssPrivate
        )
          return;
        this.viewport.update(state.id);
        this.options_abyssPrivate.memory.scrolledChange = key;
      },
      () => {
        this.failure(t('command.taskRenderFailed'));
      },
    );
  }
  sizeInput(): void {
    const input = this.capture_abyssPrivate.input;
    if (!this.live || input.tagName !== 'TEXTAREA') return;
    const textarea = input as HTMLTextAreaElement;
    const style = input.win.getComputedStyle(input);
    const line = cssPixels(style.lineHeight, cssPixels(style.fontSize, 16) * 1.5);
    const padding = cssPixels(style.paddingTop, 0) + cssPixels(style.paddingBottom, 0);
    const scroll = textarea.scrollTop;
    textarea.rows = 1;
    textarea.rows = Math.max(
      1,
      Math.min(6, Math.ceil((textarea.scrollHeight - padding - 1) / line)),
    );
    textarea.scrollTop = scroll;
  }
  private renderPhase_abyssPrivate(state: CommandSessionSnapshot, isBusy: boolean): void {
    this.elapsed.update(
      `${state.id}:${state.exchanges.filter((entry) => entry.role === 'user').length}`,
      isBusy,
    );
    this.renderVoicePhase_abyssPrivate();
    const message = this.phaseMessage_abyssPrivate(state, isBusy);
    const starting = isBusy && this.pendingPhase_abyssPrivate === '';
    if (!isBusy || starting) {
      this.pendingPhase_abyssPrivate = isBusy ? message : '';
      this.clearPhaseTimer_abyssPrivate();
      this.phaseLabel_abyssPrivate.textContent = message;
      return;
    }
    this.pendingPhase_abyssPrivate = message;
    if (
      this.phaseTimer_abyssPrivate !== undefined ||
      this.phaseLabel_abyssPrivate.textContent === message
    )
      return;
    this.phaseTimer_abyssPrivate = this.phase.win.setTimeout(() => {
      this.phaseTimer_abyssPrivate = undefined;
      if (this.live && this.active())
        this.phaseLabel_abyssPrivate.textContent = this.pendingPhase_abyssPrivate;
    }, 150);
  }
  private phaseMessage_abyssPrivate(state: CommandSessionSnapshot, isBusy: boolean): string {
    if (isBusy && ['ready', 'saved'].includes(state.status.kind))
      return t(hasMaterialCommandWork(state) ? 'command.updatingDraft' : 'command.working');
    if (!isBusy && state.activeQuestion !== null && state.status.kind !== 'error')
      return t('command.needsAnswer');
    if (!isBusy && state.input.trim() === '' && readyToSave(state))
      return this.noteReviewMessage_abyssPrivate(state);
    return phaseMessage(displayCommand(state.status.message, state.status.ref));
  }
  private renderVoicePhase_abyssPrivate(): void {
    const voice = this.voice?.status(),
      queued = this.owner?.queuedVoice() ?? 0;
    const message =
      voice?.message ?? (this.voiceMode() === 'continuous' ? t('command.microphoneStopped') : '');
    this.voicePhase.textContent = [
      message,
      ...(queued > 0 ? [t('command.queuedCount', { count: String(queued) })] : []),
    ]
      .filter(Boolean)
      .join(' · ');
    this.voicePhase.hidden = this.voicePhase.textContent === '';
  }
  private noteReviewStatus_abyssPrivate(
    state: CommandSessionSnapshot,
  ): 'ready' | 'pending' | 'failed' {
    return this.notes.reviewStatus({
      sessionId: state.id,
      proposalRevision: state.proposal.revision,
    });
  }
  private noteReviewMessage_abyssPrivate(state: CommandSessionSnapshot): string {
    const review = this.noteReviewStatus_abyssPrivate(state);
    if (review === 'ready') return t('command.readyToSave');
    if (review === 'failed') return t('command.notePreviewFailed');
    return t('command.loadingNotePreview');
  }
  private clearPhaseTimer_abyssPrivate(): void {
    this.phase.win.clearTimeout(this.phaseTimer_abyssPrivate);
    this.phaseTimer_abyssPrivate = undefined;
  }
  private navigateSaved_abyssPrivate(state: CommandSessionSnapshot): void {
    const task = state.focus.find(
      (focus) => focus.kind === 'task' && focus.plan === undefined && focus.revision !== undefined,
    );
    if (state.status.kind === 'saved' && task?.kind === 'task' && task.revision !== undefined) {
      const key = `${state.id}:${task.target}:${task.revision}`;
      if (this.navigated !== key) {
        this.navigated = key;
        this.options_abyssPrivate.navigate(task.target, task.revision, 'feedback');
      }
    }
  }
  private reveal(state: CommandSessionSnapshot): void {
    const request = state.reveal,
      owner = this.owner;
    if (request === undefined || owner?.claimReveal(request) !== true) return;
    runAsyncAction(
      Promise.resolve().then(() => {
        let accepted = false;
        try {
          if (this.live && this.active())
            accepted = this.options_abyssPrivate.navigate(
              request.target,
              request.revision,
              'reveal',
            );
        } finally {
          owner.acknowledgeReveal(request, accepted);
        }
      }),
      t('command.openTaskFailed'),
    );
  }
  private openHistory_abyssPrivate(): void {
    this.updateAvailability_abyssPrivate();
    if (this.historyButton_abyssPrivate.disabled) return;
    if (this.history !== undefined) {
      this.history.close();
      return;
    }
    this.menu?.hide();
    const generation = ++this.popupGeneration_abyssPrivate;
    this.withOwner(
      (owner) => {
        this.updateAvailability_abyssPrivate();
        if (!this.historyButton_abyssPrivate.disabled)
          this.showHistory_abyssPrivate(this.historyButton_abyssPrivate, owner);
      },
      () => generation === this.popupGeneration_abyssPrivate,
    );
  }
  private showHistory_abyssPrivate(trigger: HTMLElement, owner: CommandSessionOwner): void {
    this.history = new CommandHistoryPopover({
      capture: this.capture_abyssPrivate,
      anchor: trigger,
      owner,
      available: () => {
        this.updateAvailability_abyssPrivate();
        return !this.historyButton_abyssPrivate.disabled;
      },
      selected: () => {
        if (this.live) this.setActive(true, 'history');
      },
      closed: () => {
        this.history = undefined;
      },
    });
  }
  private openMenu(trigger: HTMLElement, event?: MouseEvent): void {
    if (!this.canOpenMenu_abyssPrivate(trigger)) return;
    this.history?.close(false);
    this.menu?.hide();
    const generation = ++this.popupGeneration_abyssPrivate;
    this.withOwner(
      (owner) => {
        this.showMenu(owner, trigger, event);
      },
      () => generation === this.popupGeneration_abyssPrivate,
    );
  }
  private showMenu(owner: CommandSessionOwner, trigger: HTMLElement, event?: MouseEvent): void {
    const menu = new Menu();
    this.menu = menu;
    trigger.setAttribute('aria-expanded', 'true');
    trigger.setAttribute('aria-haspopup', 'menu');
    if (trigger === this.microphone_abyssPrivate) this.populateVoiceMenu_abyssPrivate(menu, owner);
    else this.populateMenu_abyssPrivate(menu, owner);
    menu.onHide(() => {
      this.releaseMenu_abyssPrivate();
      this.releaseMenu_abyssPrivate = () => {};
      if (this.menu === menu) this.menu = undefined;
      trigger.setAttribute('aria-expanded', 'false');
      if (this.live && trigger.isConnected) trigger.focus({ preventScroll: true });
    });
    const bounds = trigger.getBoundingClientRect();
    const win = trigger.ownerDocument.defaultView;
    if (win === null) return;
    const click =
      event ??
      new win.MouseEvent('click', {
        clientX: bounds.left,
        clientY: bounds.bottom,
      });
    if (event === undefined) Object.defineProperty(click, 'target', { value: trigger });
    showMenuAtMouseEventWithFocus(menu, click, (surface) => {
      surface.classList.add('abyss-command-history-menu');
      this.releaseMenu_abyssPrivate = this.capture_abyssPrivate.registerSurface(surface);
      surface.addEventListener('keydown', (key) => {
        if (key.key === 'Escape' && !key.isComposing) {
          key.preventDefault();
          key.stopPropagation();
          menu.hide();
        }
      });
    });
  }
  private canOpenMenu_abyssPrivate(trigger: HTMLElement): boolean {
    return trigger === this.microphone_abyssPrivate
      ? trigger.hidden === false
      : this.toggle.hidden === false || this.active();
  }
  private populateVoiceMenu_abyssPrivate(menu: Menu, owner: CommandSessionOwner): void {
    for (const [mode, label] of [
      ['manual', 'command.dictation'],
      ['continuous', 'command.continuous'],
    ] as const) {
      menu.addItem((item) =>
        item
          .setTitle(t(label))
          .setChecked(this.voiceMode() === mode)
          .onClick(() => {
            if (mode === 'manual' && this.voiceMode() === 'continuous') this.voice?.stop();
            this.activateOwner_abyssPrivate(owner);
            owner.setVoiceMode(mode, this.visibility_abyssPrivate);
          }),
      );
    }
  }
  private populateMenu_abyssPrivate(menu: Menu, owner: CommandSessionOwner): void {
    if (this.toggle.hidden === false)
      menu.addItem((item) =>
        item
          .setTitle(t('command.newSession'))
          .setIcon('plus')
          .onClick(() => {
            this.setActive(true);
            runAsyncAction(owner.newSession('keep'), t('command.newSessionFailed'));
          }),
      );
    const snapshot = owner.snapshot();
    if (snapshot.pendingTransition != null) {
      const basis = {
        sessionId: snapshot.id,
        proposalRevision: snapshot.proposal.revision,
        pendingTransition: snapshot.pendingTransition,
      };
      const surface = this.noteReview_abyssPrivate?.token;
      for (const [label, value] of [
        [t('command.saveAndContinue'), 'save'],
        [t('command.keepForLater'), 'keep'],
        [t('command.discardDraft'), 'discard'],
        [t('command.cancel'), 'cancel'],
      ] as const)
        menu.addItem((item) =>
          item.setTitle(label).onClick(() => {
            runAsyncAction(
              owner.resolveTransition(value, basis, surface),
              t('command.changeSessionFailed'),
            );
          }),
        );
    }
    if (snapshot.recovery === 'historical')
      menu.addItem((item) =>
        item.setTitle(t('command.reviewSource')).onClick(() => {
          runAsyncAction(owner.review(), t('command.reviewSessionFailed'));
        }),
      );
    if (snapshot.blocked)
      menu.addItem((item) =>
        item.setTitle(t('command.acknowledgeUncertain')).onClick(() => {
          runAsyncAction(owner.acknowledgeUncertainty(), t('command.retainUncertainFailed'));
        }),
      );
  }

  private guardPlannedLink_abyssPrivate(event: MouseEvent): void {
    const win = this.content_abyssPrivate.ownerDocument.defaultView;
    if (win === null || !(event.target instanceof win.Element)) return;
    const anchor = event.target.closest<HTMLAnchorElement>('a.internal-link');
    if (anchor === null) return;
    const href = anchor.getAttribute('data-href') ?? anchor.getAttribute('href') ?? '';
    const source =
      anchor.closest<HTMLElement>('[data-task-source-path]')?.dataset['taskSourcePath'];
    if (source !== undefined && this.allowLink(href, source)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  private allowLink(href: string, sourcePath: string): boolean {
    const { path } = parseLinktext(href);
    if (this.options_abyssPrivate.app.metadataCache.getFirstLinkpathDest(path, sourcePath) !== null)
      return true;
    this.failure(t('command.noteMissing'));
    return false;
  }
  destroy(): void {
    if (!this.live) return;
    this.remember();
    this.live = false;
    if (this.owner !== undefined)
      runAsyncAction(
        this.owner.hide(this.visibility_abyssPrivate),
        t('command.retainSessionError'),
      );
    this.voice?.dispose();
    this.waveform_abyssPrivate.destroy();
    this.clearPhaseTimer_abyssPrivate();
    this.elapsed.dispose();
    this.menu?.hide();
    this.history?.close(false);
    this.releaseMenu_abyssPrivate();
    this.unsubscribe_abyssPrivate?.();
    this.releaseNoteReview_abyssPrivate();
    this.tree?.destroy();
    this.projects.destroy();
    this.notes.destroy();
    this.component_abyssPrivate.unload();
    this.toolbar.remove();
    this.phase.remove();
    this.content_abyssPrivate.remove();
    this.latest.remove();
    this.question.remove();
  }
}
let nextSurface = 0;

function microphoneIcon(mode: 'manual' | 'continuous', active: boolean): string {
  if (mode === 'continuous') return active ? 'audio-lines' : 'radio';
  return active ? 'square' : 'mic';
}

function cssPixels(value: string, fallback: number): number {
  const pixels = Number.parseFloat(value);
  return Number.isFinite(pixels) ? pixels : fallback;
}

function phaseMessage(message: string): string {
  return message === '' ? t('command.waiting') : message;
}
