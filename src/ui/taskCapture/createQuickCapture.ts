import type { App } from 'obsidian';
import { latestSettingsSaveRevision } from '../../settings/settingsSaveRevision';
import type { CalendarSettings } from '../../settings/types';
import type { StatusRegistry } from '../../status/StatusRegistry';
import { tagAppearanceFor } from '../../tags/tagColor';
import type { TaskApplicationApi, TaskCaptureApplicationApi, TaskInputServices } from '../../tasks';
import { CommandModeSurface, type CommandModeOptions } from '../commandMode/CommandModeSurface';
import { shouldShowSourcePath } from '../sourceNoteChip';
import type { TagAppearanceLookup } from '../taskMetadataContent';
import { formatDateForCapture, getDateClassForCapture } from './captureDates';
import { CaptureTargetResolver, type CaptureContext } from './CaptureTargetResolver';
import {
  QuickCaptureCoordinator,
  type QuickCaptureCoordinatorOptions,
} from './QuickCaptureCoordinator';
import type { CaptureSmartOptions } from './TaskCaptureController';

export type QuickCaptureCommandServices = Pick<
  CommandModeOptions,
  'owner' | 'memory' | 'transcription' | 'availability' | 'knownVoiceMode'
>;

export interface QuickCaptureServices {
  readonly app: App;
  readonly settings: CalendarSettings;
  readonly registry: StatusRegistry;
  readonly tasks: TaskApplicationApi & TaskCaptureApplicationApi;
  readonly taskInputServices: TaskInputServices | undefined;
}

interface QuickCaptureOptions
  extends
    QuickCaptureServices,
    Pick<
      QuickCaptureCoordinatorOptions,
      | 'host'
      | 'context'
      | 'interactionOwnership'
      | 'captureReveal'
      | 'onSubmit'
      | 'onResult'
      | 'initialDraft'
      | 'preferredFile'
      | 'onClose'
    > {
  readonly command?: QuickCaptureCommandServices & {
    readonly navigate: CommandModeOptions['navigate'];
    readonly context: (context: CaptureContext) => string;
  };
}

/** Take a fresh parser snapshot for each capture, including after a language change. */
export function captureSmartOptions(
  services: TaskInputServices | undefined,
  settings: CalendarSettings,
  mode: 'live' | 'submit',
): CaptureSmartOptions | undefined {
  if (services === undefined) return undefined;
  return {
    ...services,
    mode,
    enabled: () => settings.parseDatesInQuickCapture,
    onRecognitionFailure: () => {
      console.error('[abyss-tasks] Task capture date recognition failed');
    },
    onPreviewFailure: (phase) => {
      console.error(`[abyss-tasks] Task capture ${phase} preview failed`);
    },
  };
}

/** Both Q and the palette use the same creation policies, metadata, voice and Command mode. */
export function createQuickCapture(options: QuickCaptureOptions): QuickCaptureCoordinator {
  const { app, settings, registry, tasks, taskInputServices, command, ...surface } = options;
  const targets = new CaptureTargetResolver(tasks, settings, undefined, () =>
    tasks.queries.listNodes(),
  );
  const getTagAppearance: TagAppearanceLookup = (tag) => tagAppearanceFor(tag, settings.tagGroups);
  const showSource = (path: string): boolean =>
    shouldShowSourcePath(path, settings.sourceNoteDisplay, settings.taskFilePath);
  return new QuickCaptureCoordinator({
    ...surface,
    app,
    // Obsidian restores the original field after the palette closes, even on cancellation.
    preserveDraftOnBlur: () =>
      surface.host.ownerDocument.querySelector('.modal-container .prompt') !== null,
    resolveTarget: (context) => targets.resolve(context),
    getTagAppearance,
    formatDate: formatDateForCapture,
    getDateClass: getDateClassForCapture,
    shouldShowSourceNote: showSource,
    get smart() {
      return captureSmartOptions(taskInputServices, settings, 'live');
    },
    ...(command !== undefined && {
      command: {
        mount: (capture, close, context) =>
          new CommandModeSurface(capture, {
            ...command,
            context: () => command.context(context),
            app,
            registry,
            close,
            startWithSelection: surface.initialDraft !== undefined,
            availabilityRevision: () => latestSettingsSaveRevision(settings),
            projectSettings: () => settings.projects,
            getTagAppearance,
            formatDate: formatDateForCapture,
            getDateClass: getDateClassForCapture,
            showSource,
          }),
      },
    }),
  });
}
