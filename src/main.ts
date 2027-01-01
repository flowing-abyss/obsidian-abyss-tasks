import taskSearchWorkerSource from 'abyss-task-search-worker';
import {
  getAllTags,
  getLanguage,
  normalizePath,
  Notice,
  Plugin,
  requestUrl,
  TFile,
  type DataAdapter,
  type TAbstractFile,
} from 'obsidian';
import type { ApiResultV1, TasksApiV1 } from '../api';
import { CommandAgent } from './ai/CommandAgent';
import { commandRef } from './ai/commandMessages';
import { CommandSession } from './ai/CommandSession';
import { CommandSessionOwner } from './ai/CommandSessionOwner';
import {
  CommandSessionStore,
  isCommandSessionFileId,
  type CommandHistoryFileKey,
  type CommandSessionStoragePort,
} from './ai/CommandSessionStore';
import type {
  CommandJournalPort,
  CommandResearchPort,
  CommandSessionTransitions,
} from './ai/commandTypes';
import { CommandFailure } from './ai/commandTypes';
import { desktopChatGptSignIn } from './ai/providers/chatGptLoopback';
import { ChatGptPlan } from './ai/providers/ChatGptPlan';
import { NativeProviderTransport } from './ai/providers/NativeProviderTransport';
import { ProviderConnections } from './ai/providers/ProviderConnections';
import { ProviderModelCatalog } from './ai/providers/ProviderModelCatalog';
import { ProviderResearch } from './ai/providers/ProviderResearch';
import { ProviderSecrets } from './ai/providers/ProviderSecrets';
import {
  parseAgentSettings,
  providerSecretBindings,
  providerVoiceMode,
} from './ai/providers/providerSettings';
import { RuleChatSession, RuleChatThread } from './ai/rules/RuleChatSession';
import {
  ProviderTranscription,
  type CommandTranscriptionPort,
} from './ai/voice/ProviderTranscription';
import { ActiveTaskContext } from './app/ActiveTaskContext';
import { TaskApiProvider } from './integrations/TaskApiProvider';
import { readError } from './integrations/taskApiReads';
import { LanguageController } from './languages/LanguageController';
import { t, uiEnglish, uiFragment, uiText } from './languages/messages';
import { ObsidianLocaleStorage } from './languages/ObsidianLocaleStorage';
import { extractMarkdownBodyTags } from './markdown/markdownTagRename';
import { compileNotePathPattern, type NotePathPattern } from './markdown/notePathPattern';
import { checked } from './mcp/context';
import { desktopMcp, type McpService } from './mcp/settings';
import { NoteApplicationService } from './notes/NoteApplicationService';
import { NoteHostAdapter } from './notes/NoteHostAdapter';
import { NoteTemplateService } from './notes/NoteTemplateService';
import { moment } from './obsidianMoment';
import { initializeProjectPropertyDefinitions } from './projects/initializeProjectPropertyDefinitions';
import {
  ObsidianProjectProperties,
  type ProjectPropertyCatalog,
} from './projects/ObsidianProjectProperties';
import { createProjectIntegrationReads, projectSemantics } from './projects/projectIntegration';
import { ProjectManager } from './projects/ProjectManager';
import { createProjectTaskCommands } from './projects/projectTaskCommands';
import { compileQuery, compileQueryPathProof, type CompiledQuery } from './query/evaluateQuery';
import { ObsidianRuleStorage } from './rules/ObsidianRuleStorage';
import { createRuleComputer, type RuleCompute } from './rules/RuleComputer';
import { previewRule } from './rules/rulePreview';
import type { RuleStatusCatalog } from './rules/ruleSchema';
import type { RulesPanelServices } from './rules/RulesPanelServices';
import { RulesRuntime } from './rules/RulesRuntime';
import { RulesStore } from './rules/RuleStore';
import { createRuleTaskWriter } from './rules/RuleTaskWriter';
import { validateRule } from './rules/ruleValidation';
import { DEFAULT_SETTINGS } from './settings/defaults';
import {
  isViewStateWritesSuspended,
  SettingsPersistenceCoordinator,
  type SettingsPersistencePort,
} from './settings/persistence';
import { reportSettingsDraftSaveFailure } from './settings/settingsSaveFailure';
import { beginSettingsSave, latestSettingsSaveRevision } from './settings/settingsSaveRevision';
import { CalendarSettingsTab } from './settings/SettingsTab';
import { toStatusRules } from './settings/statusCatalogAdapter';
import {
  taskSourceIgnoreQuery,
  validateTaskStorageDraft,
  type TaskStorageSettings,
} from './settings/taskStorageSettings';
import type { CalendarSettings } from './settings/types';
import { ViewStatePathOwner } from './settings/ViewStatePathOwner';
import { StatusRegistry } from './status/StatusRegistry';
import { TagManager } from './tags/TagManager';
import type { TaskSearchApi } from './tasks';
import {
  localDate,
  taskInputReference,
  type TaskApplicationApi,
  type TaskCaptureApplicationApi,
  type TaskCreatePreparationApi,
  type TaskDependencyQueryApi,
  type TaskEditPreparationApi,
  type TaskInputLanguages,
  type TaskInputServices,
  type TaskInsertionPolicy,
  type TaskQueryApi,
  type TaskStatisticsSource,
  type TimeTrackingQueryApi,
} from './tasks';
import { TaskApplicationService } from './tasks/application/TaskApplicationService';
import {
  TaskDependencyService,
  type TaskDiagnosticSink,
} from './tasks/application/TaskDependencyService';
import type {
  TaskSearchDiagnostic,
  TaskSearchScheduler,
} from './tasks/application/TaskSearchBackend';
import { systemClock } from './tasks/domain/clock';
import type { CommentTimeContextProvider } from './tasks/domain/commentTimeLabel';
import { StatusCatalog } from './tasks/domain/StatusCatalog';
import { systemCommentTimeContext } from './tasks/infrastructure/commentTimeContext';
import { ChronoTaskInputRecognizer } from './tasks/infrastructure/input/ChronoTaskInputRecognizer';
import { RecurrenceTextInputParser } from './tasks/infrastructure/input/RecurrenceTextInputParser';
import { MarkdownTaskCreatePreview } from './tasks/infrastructure/markdown/MarkdownTaskCreatePreview';
import { TaskBlockEditor } from './tasks/infrastructure/markdown/TaskBlockEditor';
import { parseMarkdownFrontmatter } from './tasks/infrastructure/markdown/taskBlockSyntax';
import { TaskLocator } from './tasks/infrastructure/markdown/TaskLocator';
import { TaskMarkdownCodec } from './tasks/infrastructure/markdown/TaskMarkdownCodec';
import { nativeTaskIndentUnit } from './tasks/infrastructure/obsidian/nativeTaskIndentation';
import { CanonicalNoteTaskProtection } from './tasks/infrastructure/obsidian/NoteTaskProtection';
import { ObsidianTaskDestinationProvider } from './tasks/infrastructure/obsidian/ObsidianTaskDestinationProvider';
import { ObsidianTaskRepository } from './tasks/infrastructure/obsidian/ObsidianTaskRepository';
import {
  runTaskFileMutation,
  runTaskTemplateProvision,
  taskTemplateProvisioning,
} from './tasks/infrastructure/obsidian/taskFileMutationQueue';
import {
  BrowserTaskSearchBackend,
  createBrowserSearchScheduler,
} from './tasks/infrastructure/search/BrowserTaskSearchBackend';
import { createMiniSearchTaskEngine } from './tasks/infrastructure/search/MiniSearchTaskEngine';
import { createSearchWordSegmenter } from './tasks/infrastructure/search/searchWordSegmenter';
import { TaskSearchRuntime } from './tasks/infrastructure/search/TaskSearchRuntime';
import { TaskSearchService } from './tasks/infrastructure/search/TaskSearchService';
import {
  TaskIndex,
  type TaskIndexOptions,
  type TaskSourceMetadata,
} from './tasks/infrastructure/TaskIndex';
import { TaskRefAuthority } from './tasks/infrastructure/TaskRefAuthority';
import type { CommandSurfaceMemory } from './ui/commandMode/CommandModeSurface';
import { registerNoteTasks } from './ui/noteTasks';
import { createRuleRunMessage } from './ui/ruleRunNotice';
import { TaskModal } from './ui/TaskModal';
import { ReminderAudio } from './ui/timeTracking/ReminderAudio';
import { TimeTrackingReminder } from './ui/timeTracking/TimeTrackingReminder';
import { createTrackingReminderMessage } from './ui/timeTracking/trackingReminderNotice';
import { GlobalQuickCapture } from './views/GlobalQuickCapture';
import { PANEL_VIEW_TYPE, PanelView, type PanelCommandServices } from './views/PanelView';

function configuredTaskInsertion(settings: CalendarSettings): TaskInsertionPolicy {
  if (settings.taskInsertionMode === 'section' && settings.taskInsertionSection.trim().length > 0) {
    return {
      type: 'section',
      heading: settings.taskInsertionSection,
      position: settings.taskInsertionSectionPosition,
    };
  }
  return settings.taskInsertionMode === 'prepend' ? { type: 'prepend' } : { type: 'append' };
}
const DEVICE_OFFSET_AT = (epochMs: number): number => -new Date(epochMs).getTimezoneOffset();
// The host reloads the bundle while native writes from the retired instance can still be pending.
const COMMAND_HISTORY_OPENINGS = Symbol.for('abyss-tasks.command-history-openings');

export default class TaskCalendarPlugin extends Plugin {
  override settings!: CalendarSettings;
  tagManager!: TagManager;
  queries!: TaskQueryApi & TaskDependencyQueryApi & TimeTrackingQueryApi;
  tasks!: TaskApplicationApi &
    TaskCaptureApplicationApi &
    TaskEditPreparationApi &
    TaskCreatePreparationApi;
  private taskIndex!: TaskIndex;
  rulesStore: RulesStore | undefined;
  rulesRuntime: RulesRuntime | undefined;
  ruleComputer!: RuleCompute;
  private rulePanels: RulesPanelServices | undefined;
  private readonly activeTaskContext = new ActiveTaskContext(
    (ref) => this.taskApiProvider?.commandTaskTarget(ref)?.target,
    async (address, signal) =>
      (await this.tasks.queries.resolveSearchHits([{ address, score: 0 }], signal))[0]?.task.target,
    () => this.mcp?.settings.enabled === true,
  );
  private taskApiProvider: TaskApiProvider | undefined = undefined;
  getApi(version: number, options: { readonly consumerId: string }): ApiResultV1<TasksApiV1> {
    return (
      this.taskApiProvider?.getApi(version, options) ??
      readError('lifecycle', 'NOT_READY', 'Task API is initializing.')
    );
  }
  taskStatistics!: TaskStatisticsSource;
  private taskInputServices!: TaskInputServices;
  private refreshCommandNames: (() => void) | undefined;
  languages!: LanguageController;
  private settingsTab: CalendarSettingsTab | undefined = undefined;
  private statisticsArchivePattern!: NotePathPattern;
  private taskSourcePolicy!: CompiledQuery;
  private taskSourcePathPolicy!: (path: string) => boolean;
  private taskIgnorePolicy!: CompiledQuery;
  private taskSearch!: TaskSearchService;
  get search(): TaskSearchApi {
    return this.taskSearch;
  }
  private statusCatalog!: StatusCatalog;
  private statusRegistry!: StatusRegistry;
  private refreshNoteTasks: (() => void) | undefined = undefined;
  private projectManager!: ProjectManager;
  private projectProperties!: ProjectPropertyCatalog;
  private settingsPersistence!: SettingsPersistenceCoordinator;
  private viewStatePaths!: ViewStatePathOwner;
  private effectiveTaskStorage!: TaskStorageSettings;
  private projectPropertyCaptureQueue: Promise<void> = Promise.resolve();
  private timeTrackingReminder: TimeTrackingReminder | undefined = undefined;

  mcp: McpService | undefined;
  chatGptPlan!: ChatGptPlan;
  providerSecrets!: ProviderSecrets;
  providerConnections!: ProviderConnections;
  providerModels!: ProviderModelCatalog;
  commandResearch!: CommandResearchPort;
  commandTranscription!: CommandTranscriptionPort;
  private globalCapture: GlobalQuickCapture | undefined = undefined;
  private readonly commandSurfaceMemory: CommandSurfaceMemory = {
    active: false,
    selectionStart: 0,
    selectionEnd: 0,
    scrollTop: 0,
  };
  private commandSessionOpening: Promise<CommandSessionOwner> | undefined = undefined;
  private phase: 'loading' | 'active' | 'unloaded' = 'loading';
  private commandSessionOwner: CommandSessionOwner | undefined = undefined;
  private readonly commandRuntimes = new Set<CommandSession>();

  override async onload(): Promise<void> {
    await this.loadSettings();
    await this.initializeLanguages();
    this.providerSecrets = new ProviderSecrets(this.app.secretStorage, () =>
      providerSecretBindings(this.settings.commandMode),
    );
    const providerTransport = new NativeProviderTransport(requestUrl, (callback, delayMs) => {
      const timer = window.setTimeout(callback, delayMs);
      return () => {
        window.clearTimeout(timer);
      };
    });
    this.chatGptPlan = new ChatGptPlan(
      this.app.secretStorage,
      providerTransport.chatGptFetch(),
      desktopChatGptSignIn(),
    );
    this.providerConnections = new ProviderConnections(
      this.providerSecrets,
      providerTransport,
      this.chatGptPlan,
    );
    this.providerModels = new ProviderModelCatalog(this.providerSecrets, providerTransport);
    this.commandResearch = new ProviderResearch(
      this.providerSecrets,
      providerTransport,
      () => this.settings.commandMode,
    );
    this.commandTranscription = new ProviderTranscription(
      this.providerSecrets,
      providerTransport,
      () => this.settings.commandMode,
    );
    this.register(() => {
      this.chatGptPlan.dispose();
      providerTransport.dispose();
    });
    for (const ref of this.viewStatePaths.listen(this.app.vault)) this.registerEvent(ref);
    this.projectProperties = new ObsidianProjectProperties(this.app);
    this.registerProjectPropertyCaptureOpportunities();
    await this.captureProjectPropertyDefinitions();
    this.initializeTaskServices();
    this.timeTrackingReminder = new TimeTrackingReminder({
      queries: this.queries,
      win: window,
      now: () => Date.now(),
      createSound: () => new ReminderAudio(window),
      notify: (entry, minutes) => {
        new Notice(createTrackingReminderMessage(window.document, entry.title, minutes), 8000);
      },
      reportFailure: (error) => {
        console.warn('[abyss-tasks] Reminder sound is unavailable', error);
        new Notice(uiText('reminderSoundIsUnavailableTimeTrackingAnd'));
      },
    });
    this.timeTrackingReminder.setInterval(this.settings.timeTrackingReminderMinutes);
    const commentTimeContext: CommentTimeContextProvider = systemCommentTimeContext;
    if (this.phase === 'unloaded') return;
    this.phase = 'active';
    this.initializeNoteTasks();
    this.registerPanel(commentTimeContext);
    this.registerCommands();
    const mcp = desktopMcp(this.app, () => checked(this.getApi(1, { consumerId: 'abyss-mcp' })), {
      version: this.manifest.version,
      preferences: this.settingsPersistence,
      activeTask: this.activeTaskContext.read,
    });
    this.mcp = mcp;
    if (mcp !== undefined)
      void mcp.start().catch((error: unknown) => {
        mcp.failed(error);
      });
    this.settingsTab = new CalendarSettingsTab(this.app, this);
    this.addSettingTab(this.settingsTab);
    this.initializeIndexWhenReady();
  }

  private initializeNoteTasks(): void {
    const sources = this.taskIndex.projectSources();
    // A scroll or a single character can cause several viewport updates. Reuse
    // the tag list for the current host metadata snapshot across those updates.
    const tagsByMetadata = new WeakMap<object, string[]>();
    this.refreshNoteTasks = registerNoteTasks(this, {
      app: this.app,
      settings: this.settings,
      registry: this.statusRegistry,
      tasks: this.tasks,
      services: this.taskInputServices,
      prepare: (signal) => this.taskIndex.prepareVisibleDependencies(signal),
      ready: () => this.taskIndex.integrationReads().coverage().type === 'ok',
      excluded: (file) => {
        if (this.taskSourcePathPolicy(file.path)) return true;
        const cache = this.app.metadataCache.getFileCache(file);
        const tags = cache === null ? [] : (tagsByMetadata.get(cache) ?? getAllTags(cache) ?? []);
        if (cache !== null) tagsByMetadata.set(cache, tags);
        return this.isTaskSourceExcluded({
          filePath: file.path,
          tags,
          frontmatter: cache?.frontmatter ?? {},
        });
      },
      source: (file) => {
        const source = sources.get(file.path);
        return source.type === 'ok' &&
          source.value !== undefined &&
          sources.matchesFile(source.value, file)
          ? source.value
          : undefined;
      },
      modal: () =>
        new TaskModal({
          app: this.app,
          statusRegistry: this.statusRegistry,
          settings: this.settings,
          queries: this.queries,
          tasks: this.tasks,
          search: this.taskSearch,
          recurrenceInput: this.taskInputServices.recurrence,
          activeTaskContext: this.activeTaskContext,
          commentTimeContext: systemCommentTimeContext,
          onSaveViewState: () => this.saveViewStateWithNotice(),
        }),
    });
  }

  private initializeSearch(scheduler: TaskSearchScheduler): void {
    const segment = createSearchWordSegmenter();
    this.taskSearch = new TaskSearchService({
      source: this.taskIndex.searchSource(),
      reads: this.taskIndex,
      segment,
      scheduler,
      createBackend: async (mode, signal) =>
        mode === 'worker'
          ? BrowserTaskSearchBackend.create(taskSearchWorkerSource(), signal)
          : new TaskSearchRuntime(createMiniSearchTaskEngine(segment)),
      diagnose: (value: TaskSearchDiagnostic) => {
        console.error('[abyss-tasks] search operation failed', value);
      },
    });
  }

  private taskDestinationProvider(
    noteTemplates: NoteTemplateService,
  ): ObsidianTaskDestinationProvider {
    return new ObsidianTaskDestinationProvider(
      () => ({
        taskFilePath: this.settings.taskFilePath,
        taskArchivePath: this.effectiveTaskStorage.taskArchivePath,
        taskTemplatePath: this.settings.taskTemplatePath,
        capturedToday: window.moment().format('YYYY-MM-DD'),
        insertion: configuredTaskInsertion(this.settings),
      }),
      (filePath, templatePath, title) => noteTemplates.ensureNote(filePath, templatePath, title),
      (filePath) => this.isExcludedDestination(filePath),
      {
        provisionTemplate: (path, work) => runTaskTemplateProvision(this.app, path, work),
        canonicalize: (filePath) => this.canonicalTaskDestinationPath(filePath),
        readNote: (path) => {
          const sources = this.taskIndex.projectSources();
          const source = sources.get(path);
          const file = this.app.vault.getAbstractFileByPath(path);
          return source.type === 'ok' &&
            source.value !== undefined &&
            file !== null &&
            sources.matchesFile(source.value, file)
            ? { file, content: source.value.content }
            : undefined;
        },
        planNote: (filePath, templatePath, title, execution) =>
          noteTemplates.planTaskNote(filePath, templatePath, title, execution),
      },
    );
  }

  private initializeTaskServices(): void {
    this.statusCatalog = new StatusCatalog(toStatusRules(this.settings.taskStatuses));
    this.statusRegistry = new StatusRegistry(this.settings.taskStatuses);
    const refAuthority = new TaskRefAuthority();
    const scheduler = createBrowserSearchScheduler();
    this.initializeTaskStatisticsPolicy();
    this.taskIndex = new TaskIndex(this.app, {
      statusCatalog: this.statusCatalog,
      refAuthority,
      ...this.taskSourceExclusion(),
      statisticsFileKind: (path, tags, frontmatter) =>
        this.taskStatisticsFileKind(path, tags, frontmatter),
      readYield: (signal) => scheduler.yield(signal),
    });
    this.taskStatistics = this.taskIndex;
    this.initializeSearch(scheduler);
    const codec = new TaskMarkdownCodec(this.statusCatalog);
    const diagnostics: TaskDiagnosticSink = (diagnostic, error) => {
      console.error('[abyss-tasks] task operation failed', diagnostic, error);
    };
    const repository = new ObsidianTaskRepository(this.app, {
      codec,
      editor: new TaskBlockEditor(() => nativeTaskIndentUnit(this.app.vault)),
      locator: new TaskLocator(refAuthority),
      snapshotsFromContent: (path, content) => this.taskIndex.snapshotsFromContent(path, content),
      refAuthority,
      ...this.taskPreparationSources(),
      configuredTaskNotePath: () => this.settings.taskFilePath,
      diagnostics,
    });
    const noteTemplates = new NoteTemplateService(this.app);
    const destinationProvider = this.taskDestinationProvider(noteTemplates);
    const clock = this.initializeTaskInputServices();
    const tasks = new TaskApplicationService(
      this.taskIndex,
      repository,
      this.statusCatalog,
      clock,
      destinationProvider,
      () => ({
        taskPrefix: this.settings.taskPrefix,
        applyTaskPrefixToSubtasks: this.settings.applyTaskPrefixToSubtasks,
        inbox: this.settings.inbox,
        taskLifecycle: this.settings.taskLifecycle,
        recurrence: this.settings.recurrence,
      }),
      new TaskDependencyService(
        this.taskIndex,
        repository,
        () =>
          Array.from(crypto.getRandomValues(new Uint8Array(8)), (value) =>
            (value % 36).toString(36),
          ).join(''),
        diagnostics,
      ),
      diagnostics,
      new MarkdownTaskCreatePreview(codec),
      this.taskIndex.statusReadBasis(),
    );
    this.projectManager = new ProjectManager(
      this.app,
      this.settings,
      noteTemplates,
      tasks,
      this.projectProperties,
    );
    this.initializeTaskApi(tasks, refAuthority, scheduler);
    this.initializeRules(tasks, scheduler, () => clock.read().localDate);
    this.initializeTagManager();
  }

  ruleStatuses(): RuleStatusCatalog {
    return this.statusRegistry.grouped().flatMap(({ type, statuses }) => {
      const defaultId = this.statusCatalog.defaultForType(type)?.id;
      return statuses.map(({ id, symbol, name }) => ({
        id,
        symbol,
        type,
        name,
        defaultForType: id === defaultId,
      }));
    });
  }

  private initializeRules(
    tasks: TaskApplicationService,
    scheduler: TaskSearchScheduler,
    today: () => string,
  ): void {
    const directory =
      this.manifest.dir ?? normalizePath(`${this.app.vault.configDir}/plugins/${this.manifest.id}`);
    const store = new RulesStore(
      new ObsidianRuleStorage(this.app.vault.adapter, directory),
      (rule) => validateRule(rule, this.ruleStatuses()),
    );
    const reads = this.taskIndex.integrationReads();
    const report = (message: string, delivery: 'notice' | 'log' = 'notice'): void => {
      console.error('[abyss-tasks] Rules', message);
      if (delivery === 'notice') new Notice(message);
    };
    this.rulesStore = store;
    this.ruleComputer = createRuleComputer(window);
    const runtime: RulesRuntime = new RulesRuntime({
      store,
      ...this.taskIndex.ruleSources(),
      ready: () => reads.capture().lifecycle === 'ready',
      complete: () => reads.coverage().type === 'ok',
      settled: (path) => reads.coverage({ path }).type === 'ok',
      resolve: (target, from) => this.app.metadataCache.getFirstLinkpathDest(target, from)?.path,
      statuses: () => this.ruleStatuses(),
      today,
      yield: (signal) => scheduler.yield(signal),
      compute: this.ruleComputer,
      write: createRuleTaskWriter(tasks),
      applied: (notice) => {
        new Notice(createRuleRunMessage(activeDocument, notice), 8000);
      },
      id: () => crypto.randomUUID(),
      report,
      observe: () => {
        this.observeRuleSources(runtime);
      },
    });
    this.rulesRuntime = runtime;
    this.rulePanels = this.rulePanelServices(store, runtime, today);
    this.register(() => {
      runtime.dispose();
      store.dispose();
    });
    // On mobile the adapter serializes rule file checks with Obsidian's plugin CSS read.
    this.app.workspace.onLayoutReady(() => {
      if (this.phase === 'unloaded') return;
      void store.load().catch((error: unknown) => {
        report(
          error instanceof Error ? error.message : uiText('rulesCouldNotLoadRulesJson'),
          this.phase === 'unloaded' ? 'log' : 'notice',
        );
      });
    });
  }

  private rulePanelServices(
    store: RulesStore,
    runtime: RulesRuntime,
    today: () => string,
  ): RulesPanelServices {
    const thread = new RuleChatThread();
    this.register(() => {
      thread.reset();
    });
    const options: Omit<RulesPanelServices, 'createChat'> = {
      store,
      runtime,
      openSource: async (task, signal) => {
        const file = await this.taskIndex.fileForOccurrence(task);
        if (file === undefined || signal.aborted) return false;
        await this.app.workspace.getLeaf('tab').openFile(file, { eState: { line: task.line } });
        return true;
      },
      id: () => crypto.randomUUID(),
      statuses: () => this.ruleStatuses(),
      preview: (rule, signal, edits) =>
        previewRule(
          rule,
          { today: today(), statuses: this.ruleStatuses(), compute: this.ruleComputer },
          signal,
          edits,
        ),
    };
    return {
      ...options,
      createChat: (onApply, editor) =>
        new RuleChatSession(
          {
            ...options,
            editor,
            model: () =>
              this.providerConnections.model(parseAgentSettings(this.settings.commandMode)),
            available: () => this.providerConnections.availability(this.settings.commandMode).agent,
          },
          onApply,
          thread,
        ),
    };
  }

  private observeRuleSources(runtime: RulesRuntime): void {
    const reads = this.taskIndex.integrationReads();
    reads.activateOccurrences();
    const sub = reads.subscribe((event) => {
      if (event.type === 'accepted') {
        runtime.accepted(event.change);
        for (const path of event.change.paths) runtime.linkChanged(path);
      } else if (event.type === 'health') {
        runtime.sourceHealth(event.change.filePath, event.change.phase);
      } else runtime.indexReady();
    });
    this.register(sub.unsubscribe);
    this.registerEvent(
      this.app.metadataCache.on('resolve', (file) => {
        runtime.linkResolved(file.path);
      }),
    );
    this.registerEvent(
      this.app.vault.on('rename', (file, old) => {
        runtime.linkChanged(old);
        runtime.linkChanged(file.path);
      }),
    );
    this.registerEvent(
      this.app.vault.on('delete', (file) => {
        runtime.linkChanged(file.path);
      }),
    );
    this.registerDomEvent(window.document, 'visibilitychange', () => {
      runtime.dayChanged();
    });
    this.registerDomEvent(window, 'focus', () => {
      runtime.dayChanged();
    });
    this.registerInterval(
      window.setInterval(() => {
        runtime.dayChanged();
      }, 60000),
    );
  }

  private taskPreparationSources(): Pick<
    ConstructorParameters<typeof ObsidianTaskRepository>[1],
    'snapshotState' | 'preparedRootSources' | 'preparedRootReads' | 'preparedRootQueries'
  > {
    return {
      snapshotState: this.taskIndex,
      preparedRootQueries: this.taskIndex,
      preparedRootSources: this.taskIndex.projectSources(),
      preparedRootReads: this.taskIndex.integrationReads(),
    };
  }

  createCommandSession(
    journal: CommandJournalPort,
    research?: CommandResearchPort,
    transitions?: CommandSessionTransitions,
  ): CommandSession {
    const id = (): string => crypto.randomUUID();
    if (this.taskApiProvider === undefined) throw new Error('Task API is unavailable.');
    const result = this.taskApiProvider.getApi(
      1,
      { consumerId: `command-mode:${id()}` },
      'configured-templater',
    );
    if (!result.ok) throw new Error(result.error.message);
    const session: CommandSession = new CommandSession({
      api: result.value,
      defaultVoiceMode: () => providerVoiceMode(this.settings.commandMode),
      journal,
      now: () => Date.now(),
      id,
      agent: { run: async (input) => agent.run(input) },
      ...(transitions === undefined ? {} : { transitions }),
      onDispose: () => {
        this.commandRuntimes.delete(session);
      },
    });
    const agent: CommandAgent = new CommandAgent({
      api: result.value,
      session,
      connections: this.providerConnections,
      settings: () => this.settings.commandMode,
      temporalContext: () =>
        `Local date/time: ${moment().format('YYYY-MM-DD HH:mm Z')}; time zone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
      now: () => Date.now(),
      research: research ?? {
        search: (query, signal) => this.commandResearch.search(query, signal),
        readPage: (url, signal) => {
          if (this.commandResearch.readPage === undefined)
            throw new CommandFailure('PAGE_UNAVAILABLE', commandRef('pageReadingUnavailable'));
          return this.commandResearch.readPage(url, signal);
        },
      },
    });
    this.commandRuntimes.add(session);
    return session;
  }

  private commandSessionStorage(checkOpening: () => void = () => {}): CommandSessionStoragePort {
    const legacyKey = 'abyss-tasks:command-sessions:v1';
    const directory = normalizePath(
      this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`,
    );
    const sessions = normalizePath(`${directory}/sessions`),
      adapter = this.app.vault.adapter;
    const path = (key: CommandHistoryFileKey): string => {
      if (key.kind === 'state') return normalizePath(`${directory}/command-session-state.json`);
      if (!isCommandSessionFileId(key.fileId)) throw new Error('Invalid history file ID');
      return normalizePath(`${sessions}/${key.fileId}.json`);
    };
    const exists = (file: string): Promise<boolean> => {
      checkOpening();
      return adapter.exists(file);
    };
    const ensureDirectory = async (): Promise<void> => {
      if (await exists(sessions)) return;
      checkOpening();
      await adapter.mkdir(sessions);
    };
    return {
      listSessions: async () => {
        if (!(await exists(sessions))) return [];
        checkOpening();
        const listed = await adapter.list(sessions);
        checkOpening();
        return listed.files.map((file) => {
          const prefix = `${sessions}/`;
          if (!file.startsWith(prefix) || !file.endsWith('.json'))
            throw new Error('Invalid history entry');
          const fileId = file.slice(prefix.length, -5);
          if (!isCommandSessionFileId(fileId)) throw new Error('Invalid history entry');
          return fileId;
        });
      },
      read: async (key) => {
        const file = path(key);
        if (!(await exists(file))) return null;
        checkOpening();
        const value = await adapter.read(file);
        checkOpening();
        return value;
      },
      write: async (key, text, previous) => {
        const file = path(key);
        await ensureDirectory();
        checkOpening();
        if (previous === null) {
          if (await exists(file)) throw new Error('History file already exists');
          checkOpening();
          // The public adapter has no atomic create-if-absent or fsync contract.
          await adapter.write(file, text);
        } else {
          await adapter.process(file, (current) => {
            checkOpening();
            if (current !== previous) throw new Error('History changed outside this writer');
            return text;
          });
        }
      },
      remove: async (fileId, previous) => {
        const file = path({ kind: 'session', fileId });
        if (!(await exists(file))) return;
        checkOpening();
        const bytes = await adapter.readBinary(file);
        const current = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
        if (current !== previous) throw new Error('History changed outside this writer');
        checkOpening();
        await adapter.remove(file);
      },
      loadLegacy: () => {
        checkOpening();
        return this.app.loadLocalStorage(legacyKey) as unknown;
      },
      clearLegacy: () => {
        checkOpening();
        this.app.saveLocalStorage(legacyKey, null);
      },
    };
  }
  getCommandSessionOwner(
    research?: CommandResearchPort,
  ): CommandSessionOwner | Promise<CommandSessionOwner> {
    if (this.phase !== 'active' || this.commandSessionOwner?.isDisposed() === true)
      throw new CommandFailure('CLOSED', commandRef('sessionClosed'));
    if (this.commandSessionOwner !== undefined) return this.commandSessionOwner;
    this.commandSessionOpening ??= this.queueCommandSessionOpen(research);
    return this.commandSessionOpening;
  }

  private queueCommandSessionOpen(research?: CommandResearchPort): Promise<CommandSessionOwner> {
    const workspaceWindow = this.app.workspace.containerEl.win as Window & {
      [COMMAND_HISTORY_OPENINGS]?: Map<DataAdapter, Promise<void>>;
    };
    const openings =
      workspaceWindow[COMMAND_HISTORY_OPENINGS] ?? new Map<DataAdapter, Promise<void>>();
    workspaceWindow[COMMAND_HISTORY_OPENINGS] = openings;
    const adapter = this.app.vault.adapter;
    const previous = openings.get(adapter) ?? Promise.resolve();
    const current = previous.then(() => this.openCommandSessionOwner(research));
    const drained = current.then(
      () => {},
      () => {},
    );
    openings.set(adapter, drained);
    return current.finally(() => {
      if (openings.get(adapter) === drained) openings.delete(adapter);
      if (openings.size === 0) delete workspaceWindow[COMMAND_HISTORY_OPENINGS];
      this.commandSessionOpening = undefined;
    });
  }

  private async openCommandSessionOwner(
    research?: CommandResearchPort,
  ): Promise<CommandSessionOwner> {
    let opening = true;
    const checkOpening = (): void => {
      if (opening && this.phase !== 'active')
        throw new CommandFailure('CLOSED', commandRef('sessionClosed'));
    };
    const store = await CommandSessionStore.open(
      {
        storage: this.commandSessionStorage(checkOpening),
        now: () => Date.now(),
        fileId: () => crypto.randomUUID(),
      },
      checkOpening,
    );
    checkOpening();
    // Once acquired, the owner's admitted journal and final save must drain through unload.
    opening = false;
    this.commandSessionOwner = this.createCommandSessionOwner(store, research);
    return this.commandSessionOwner;
  }

  private createCommandSessionOwner(
    store: CommandSessionStore,
    research?: CommandResearchPort,
  ): CommandSessionOwner {
    return new CommandSessionOwner({
      store,
      createSession: (journal, transitions) =>
        this.createCommandSession(journal, research, transitions),
      schedule: (callback) => {
        const timer = window.setTimeout(callback, 250);
        return () => {
          window.clearTimeout(timer);
        };
      },
      diagnose: (code) => {
        console.warn('[abyss-tasks] Command history persistence failed', { code });
      },
      notify: (state) => {
        let message: Parameters<typeof t>[0] = 'command.readyNotice';
        if (state.status.kind === 'error')
          console.warn('[abyss-tasks] Background command stopped', {
            message: state.status.message,
          });
        if (state.status.kind === 'error') message = 'command.attentionNotice';
        else if (state.activeQuestion !== null) message = 'command.questionNotice';
        else if (state.status.kind === 'saved') message = 'command.savedNotice';
        new Notice(t(message));
      },
    });
  }

  private initializeTaskApi(
    tasks: TaskApplicationService,
    authority: TaskRefAuthority,
    scheduler: TaskSearchScheduler,
  ): void {
    this.tasks = tasks;
    this.queries = tasks.queries;
    const sources = this.taskIndex.projectSources();
    const settings = (): CalendarSettings['projects'] => this.settings.projects;
    const reads = createProjectIntegrationReads(sources, settings);
    this.taskApiProvider = new TaskApiProvider({
      taskTemplateProvisioning: (path) => taskTemplateProvisioning(this.app, path),
      notes: new NoteApplicationService(this.app, sources, {
        yield: (signal) => scheduler.yield(signal),
        capture: () => this.taskIndex.integrationReads().capture(),
        host: new NoteHostAdapter(this.app, sources, (source) =>
          this.taskIndex.noteStructure(source),
        ),
        protection: new CanonicalNoteTaskProtection(this.app, this.taskIndex, authority),
        serialize: (path, work) => runTaskFileMutation(this.app, path, work),
      }),
      reads: this.taskIndex.integrationReads(),
      creationPolicy: () => tasks.creationPolicy(),
      mutations: tasks,
      dependencies: tasks,
      search: this.taskSearch,
      content: {
        edits: tasks,
        creates: tasks,
        hierarchies: tasks,
        statuses: () => this.statusCatalog.all(),
      },
      projects: {
        reads,
        writes: this.projectManager.integrationWrites(
          reads,
          sources,
          new CanonicalNoteTaskProtection(this.app, this.taskIndex, authority),
          {
            provisionTemplate: (path, work) => runTaskTemplateProvision(this.app, path, work),
            observation: () => this.taskIndex.integrationReads().capture(),
          },
        ),
        tasks: createProjectTaskCommands(reads, sources, tasks, settings),
      },
      pluginVersion: this.manifest.version,
      epoch: Array.from(crypto.getRandomValues(new Uint8Array(16)), (value) =>
        value.toString(16).padStart(2, '0'),
      ).join(''),
      now: () => Date.now(),
      diagnostic: (operation, code, diagnosticId) => {
        console.error('[abyss-tasks] API operation failed', { operation, code, diagnosticId });
      },
    });
    this.updateTaskApiSemantics();
  }

  private initializeTagManager(): void {
    this.tagManager = new TagManager(this.app, this.settings, () => this.saveSettings(), {
      check: (change) => this.settingsPersistence.checkTagRename(this.settings, change),
      apply: async (change, applyLive) => {
        this.viewStatePaths.cancelPendingSave();
        const pending = this.settingsPersistence.renameTagViewState(this.settings, change);
        try {
          applyLive();
        } finally {
          await pending;
        }
      },
    });
  }

  private async initializeLanguages(): Promise<void> {
    this.languages = new LanguageController({
      settings: this.settings,
      host: getLanguage(),
      version: this.manifest.version,
      storage: new ObsidianLocaleStorage(this.app.vault, this.manifest),
      save: () => this.settingsPersistence.saveSettings(this.settings),
      notice: (message) => {
        new Notice(message);
      },
      refresh: (changed) => {
        if (this.settingsTab === undefined) return;
        Object.assign(this.taskInputServices, this.inputParsers());
        this.settingsTab.refreshLanguages();
        if (!changed) return;
        this.refreshCommandNames?.();
        for (const leaf of this.app.workspace.getLeavesOfType(PANEL_VIEW_TYPE)) {
          if (leaf.view instanceof PanelView) leaf.view.refreshLanguage();
        }
      },
    });
    await this.languages.start();
  }

  private inputParsers(): Pick<TaskInputServices, 'recognizer' | 'recurrence'> {
    const snapshot: TaskInputLanguages = this.languages.inputLanguages();
    return {
      recognizer: new ChronoTaskInputRecognizer(snapshot),
      recurrence: new RecurrenceTextInputParser(snapshot),
    };
  }

  private initializeTaskInputServices(): ReturnType<typeof systemClock> {
    const clock = systemClock(
      () => Date.now(),
      DEVICE_OFFSET_AT,
      (epochMs) => localDate(window.moment(epochMs).format('YYYY-MM-DD')),
    );
    this.taskInputServices = {
      ...this.inputParsers(),
      readReference: () => taskInputReference(clock.read()),
    };
    return clock;
  }

  private captureCommands(): PanelCommandServices {
    return {
      owner: () => this.getCommandSessionOwner(),
      knownVoiceMode: () => this.commandSessionOwner?.snapshot().voiceMode,
      availability: () => this.providerConnections.availability(this.settings.commandMode),
      memory: this.commandSurfaceMemory,
      transcription: this.commandTranscription,
      commandTaskTarget: (ref) => this.taskApiProvider?.commandTaskTarget(ref),
      nativeTarget: (target, revision) => this.taskApiProvider?.nativeTaskTarget(target, revision),
    };
  }

  private registerPanel(commentTimeContext: CommentTimeContextProvider): void {
    this.registerView(
      PANEL_VIEW_TYPE,
      (leaf) =>
        new PanelView(
          leaf,
          this.settings,
          this.tagManager,
          this.queries,
          this.tasks,
          this.statusRegistry,
          () => this.saveSettings(),
          commentTimeContext,
          () => this.saveViewStateWithNotice(),
          this.projectManager,
          this.search,
          this.taskStatistics,
          this.taskInputServices,
          this.captureCommands(),
          this.rulePanels,
          this.activeTaskContext,
        ),
    );
  }

  private registerCommands(): void {
    const openPanel = async (): Promise<void> => {
      try {
        await this.openPanel();
      } catch (error) {
        console.error('[abyss-tasks] Could not open view', error);
        const message = error instanceof Error ? error.message : String(error);
        new Notice(uiText('couldNotOpenTaskViewValue', { message }));
      }
    };
    const globalCapture = new GlobalQuickCapture(
      {
        app: this.app,
        settings: this.settings,
        tasks: this.tasks,
        registry: this.statusRegistry,
        taskInputServices: this.taskInputServices,
      },
      this.captureCommands(),
    );
    this.globalCapture = globalCapture;
    this.registerEvent(
      this.app.workspace.on('active-leaf-change', (leaf) => {
        globalCapture.remember(leaf);
      }),
    );
    this.registerEvent(
      this.app.workspace.on('window-close', (_, win) => {
        globalCapture.close(win.document);
      }),
    );
    const capture = this.addCommand({
      id: 'quick-capture',
      name: uiText('quickCapture'),
      icon: 'check',
      callback: () => {
        globalCapture.open();
      },
    });
    const panelIcon = 'list-checks';
    // Obsidian persists the registration title in the ribbon item ID in workspace.json.
    const ribbon = this.addRibbonIcon(panelIcon, uiEnglish('openTaskView'), openPanel);
    const open = this.addCommand({
      id: 'open-panel',
      name: uiText('openView'),
      icon: panelIcon,
      callback: openPanel,
    });
    // Keep the host's plugin prefix, registered IDs and hotkeys intact.
    const prefix = capture.name.slice(0, -uiText('quickCapture').length);
    this.refreshCommandNames = () => {
      capture.name = prefix + uiText('quickCapture');
      open.name = prefix + uiText('openView');
      ribbon.setAttribute('aria-label', uiText('openTaskView'));
    };
    this.refreshCommandNames();
  }

  private initializeIndexWhenReady(): void {
    this.app.workspace.onLayoutReady(() => {
      if (this.phase === 'unloaded') return;
      this.captureProjectPropertyDefinitions().catch((error: unknown) => {
        console.error('[abyss-tasks] project property capture failed unexpectedly', error);
      });
      this.taskIndex
        .initialize()
        .then(() => this.rulesRuntime?.indexReady())
        .catch((error: unknown) => {
          console.error('[abyss-tasks] task index initialization failed', error);
        });
    });
  }

  private registerProjectPropertyCaptureOpportunities(): void {
    let used = false;
    this.registerEvent(
      this.app.metadataCache.on('resolved', () => {
        if (used) return;
        used = true;
        this.captureProjectPropertyDefinitions().catch((error: unknown) => {
          console.error('[abyss-tasks] project property capture failed unexpectedly', error);
        });
      }),
    );
  }

  private async captureProjectPropertyDefinitions(): Promise<void> {
    const capture = this.projectPropertyCaptureQueue.then(async () => {
      await initializeProjectPropertyDefinitions({
        projects: this.settings.projects,
        catalog: this.projectProperties,
        save: () => this.saveSettings(),
      });
    });
    this.projectPropertyCaptureQueue = capture.then(
      () => undefined,
      () => undefined,
    );
    try {
      await capture;
    } catch (error) {
      reportSettingsDraftSaveFailure(
        {
          action: uiFragment('saveCapturedProjectPropertyTypes'),
          save: () => this.saveSettings(),
        },
        error,
      );
    }
  }

  override onunload(): void {
    this.phase = 'unloaded';
    this.languages.dispose();
    // Retire Q acquisition before callbacks and runtimes; host unload owns view registrations.
    this.globalCapture?.destroy();
    this.globalCapture = undefined;
    this.commandSurfaceMemory.active = false;
    this.commandSessionOwner?.dispose();
    this.commandSurfaceMemory.presentation?.clear();
    this.commandSessionOwner = undefined;
    for (const session of this.commandRuntimes) session.dispose();
    this.commandRuntimes.clear();
    this.timeTrackingReminder?.destroy();
    this.viewStatePaths.flushPendingSave();
    this.taskSearch.dispose();
    const mcp = this.mcp;
    if (mcp !== undefined)
      void mcp.close().catch((error: unknown) => {
        mcp.failed(error);
      });
    this.taskApiProvider?.dispose();
    this.rulesRuntime?.dispose();
    this.rulesStore?.dispose();
    this.taskIndex.destroy();
  }

  async loadSettings(): Promise<void> {
    this.settingsPersistence = new SettingsPersistenceCoordinator(this.persistencePort());
    try {
      const loaded = await this.settingsPersistence.loadSettings(DEFAULT_SETTINGS);
      this.settings = loaded.settings;
      this.viewStatePaths = new ViewStatePathOwner(
        (change) => this.settingsPersistence.rebaseNotePath(this.settings, change),
        () => this.saveViewState(),
      );
      for (const message of loaded.notices) new Notice(message);
      if (loaded.issues.length > 0) {
        for (const issue of loaded.issues) {
          console.error('[abyss-tasks] saved view state is unavailable', issue);
        }
        new Notice(uiText('savedViewStateCouldNotBeLoaded'));
      }
    } catch (error) {
      console.error('[abyss-tasks] settings load failed', error);
      new Notice(uiText('abyssTasksSettingsCouldNotBeLoaded'));
      throw error;
    }
  }

  async saveSettings(): Promise<void> {
    this.updateTaskApiSemantics();
    beginSettingsSave(this.settings);
    await this.settingsPersistence.saveSettings(this.settings);
    this.timeTrackingReminder?.setInterval(this.settings.timeTrackingReminderMinutes);
    this.refreshNoteTasks?.();
    this.refreshProjectSettings();
  }

  previewTimeTrackingReminder(): void {
    this.timeTrackingReminder?.setInterval(this.settings.timeTrackingReminderMinutes);
    this.timeTrackingReminder?.preview();
  }

  async saveTaskStorageSettings(draft: TaskStorageSettings): Promise<void> {
    const current = {
      taskArchivePath: this.settings.taskArchivePath,
      taskIgnoreQuery: this.settings.taskIgnoreQuery,
    };
    const validated = validateTaskStorageDraft(current, draft);
    if (validated.type === 'invalid') throw new Error(validated.message);
    this.settings.taskArchivePath = validated.settings.taskArchivePath;
    this.settings.taskIgnoreQuery = validated.settings.taskIgnoreQuery;
    const save = this.saveSettings();
    const revision = latestSettingsSaveRevision(this.settings);
    try {
      await save;
    } catch (error) {
      if (latestSettingsSaveRevision(this.settings) === revision) {
        this.settings.taskArchivePath = current.taskArchivePath;
        this.settings.taskIgnoreQuery = current.taskIgnoreQuery;
      }
      throw error;
    }
    this.effectiveTaskStorage = { ...validated.settings };
    this.compileTaskSourcePolicy();
    const { excludeSource, excludePath } = this.taskSourceExclusion();
    await this.taskIndex.refreshSourceExclusion(excludeSource, excludePath);
  }

  private initializeTaskStatisticsPolicy(): void {
    this.effectiveTaskStorage = {
      taskArchivePath: this.settings.taskArchivePath,
      taskIgnoreQuery: this.settings.taskIgnoreQuery,
    };
    this.compileTaskSourcePolicy();
  }

  private compileTaskSourcePolicy(): void {
    this.statisticsArchivePattern = compileNotePathPattern(
      this.effectiveTaskStorage.taskArchivePath,
    );
    const query = taskSourceIgnoreQuery(this.effectiveTaskStorage);
    this.taskSourcePolicy = compileQuery(query);
    this.taskSourcePathPolicy = compileQueryPathProof(query);
    this.taskIgnorePolicy = compileQuery(this.effectiveTaskStorage.taskIgnoreQuery);
  }

  private taskSourceExclusion(): Pick<TaskIndexOptions, 'excludeSource' | 'excludePath'> {
    return {
      excludeSource: (source) => this.isTaskSourceExcluded(source),
      excludePath: (path) => this.taskSourcePathPolicy(path),
    };
  }

  private isTaskSourceExcluded(source: TaskSourceMetadata): boolean {
    return this.taskSourcePolicy(source.filePath, source.tags, source.frontmatter);
  }

  private taskStatisticsFileKind(
    path: string,
    tags: readonly string[],
    frontmatter: Readonly<Record<string, unknown>>,
  ): 'live' | 'archive' | undefined {
    if (this.taskIgnorePolicy(path, tags, frontmatter)) return undefined;
    return this.statisticsArchivePattern.matches(path) ? 'archive' : 'live';
  }

  private async isExcludedDestination(filePath: string): Promise<boolean> {
    const actual = this.app.vault
      .getMarkdownFiles()
      .find((file) => file.path.toLowerCase() === filePath.toLowerCase());
    if (!(actual instanceof TFile)) {
      return this.isTaskSourceExcluded({ filePath, tags: [], frontmatter: {} });
    }
    const content = await this.app.vault.cachedRead(actual);
    const parsed = parseMarkdownFrontmatter(content);
    const frontmatter = parsed.type === 'valid' ? (parsed.value ?? {}) : {};
    const frontmatterTags = getAllTags({ frontmatter }) ?? [];
    return this.isTaskSourceExcluded({
      filePath: actual.path,
      tags: [...new Set([...frontmatterTags, ...extractMarkdownBodyTags(content)])],
      frontmatter: { ...frontmatter },
    });
  }

  private canonicalTaskDestinationPath(filePath: string): string {
    interface CaseInsensitiveVaultLookup {
      getAbstractFileByPathInsensitive?(path: string): TAbstractFile | null;
    }
    const vault = this.app.vault as typeof this.app.vault & CaseInsensitiveVaultLookup;
    const existing = vault.getAbstractFileByPathInsensitive?.(filePath);
    if (existing != null) return existing.path;
    const slash = filePath.lastIndexOf('/');
    if (slash < 0) return filePath;
    const parent = vault.getAbstractFileByPathInsensitive?.(filePath.slice(0, slash));
    return parent == null ? filePath : `${parent.path}/${filePath.slice(slash + 1)}`;
  }

  /**
   * A plain view-state write, like `saveSettings()`: it rethrows without presenting the failure.
   * The coordinator snapshots the whole runtime settings, so this write carries the note-path
   * owner's pending change and cancels that save.
   */
  async saveViewState(): Promise<void> {
    this.viewStatePaths.cancelPendingSave();
    await this.settingsPersistence.saveViewState(this.settings);
  }

  /**
   * The panel's route. A failed write gets this route's log and one Notice, then rejects, so the
   * caller may log its own context; a write refused while writes are suspended resolves silently.
   */
  private async saveViewStateWithNotice(): Promise<void> {
    try {
      await this.saveViewState();
    } catch (error) {
      if (isViewStateWritesSuspended(error)) return;
      console.error('[abyss-tasks] saved view state write failed', error);
      new Notice(uiText('couldNotSaveViewPreferencesYourCurrent'));
      throw error;
    }
  }

  /** Brings every open panel's project settings in line with the settings in memory. */
  refreshProjectSettings(): void {
    this.globalCapture?.refreshTagAppearance();
    for (const leaf of this.app.workspace.getLeavesOfType(PANEL_VIEW_TYPE)) {
      if (leaf.view instanceof PanelView) leaf.view.refreshProjectSettings();
    }
  }

  refreshProjectTableSettings(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(PANEL_VIEW_TYPE)) {
      if (leaf.view instanceof PanelView) leaf.view.refreshProjectTableSettings();
    }
  }

  async renameProjectStatus(id: string, name: string, expectedName: string): Promise<void> {
    await this.projectManager.renameStatusDefinition(id, name, expectedName, () =>
      this.saveSettings(),
    );
  }

  private updateTaskApiSemantics(): void {
    if (this.taskApiProvider === undefined) return;
    this.taskIndex.updateProjectIntegrationSemantics(projectSemantics(this.settings.projects));
    this.taskIndex.updateIntegrationSemantics(
      JSON.stringify({
        statuses: this.statusCatalog.all(),
        taskLifecycle: {
          addCreatedDate: this.settings.taskLifecycle.addCreatedDate,
          addCompletionDate: this.settings.taskLifecycle.addCompletionDate,
        },
        recurrence: {
          newOccurrencePlacement: this.settings.recurrence.newOccurrencePlacement,
          removeScheduledDate: this.settings.recurrence.removeScheduledDate,
        },
      }),
    );
  }

  rebuildTaskStatusSemantics(): void {
    this.statusCatalog.replace(toStatusRules(this.settings.taskStatuses));
    this.statusRegistry.replace(this.settings.taskStatuses);
    this.refreshNoteTasks?.();
    this.taskIndex.setStatusCatalog(this.statusCatalog);
    this.rulesRuntime?.semanticsChanged();
    this.updateTaskApiSemantics();
  }

  private async openPanel(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(PANEL_VIEW_TYPE);
    if (existing.length > 0 && existing[0] != null) {
      await this.app.workspace.revealLeaf(existing[0]);
      return;
    }
    const leaf = this.app.workspace.getLeaf('tab');
    await leaf.setViewState({ type: PANEL_VIEW_TYPE, active: true });
    await this.app.workspace.revealLeaf(leaf);
  }

  private persistencePort(): SettingsPersistencePort {
    const adapter = this.app.vault.adapter;
    const pluginDirectory =
      this.manifest.dir ?? normalizePath(`${this.app.vault.configDir}/plugins/${this.manifest.id}`);
    const statePath = normalizePath(`${pluginDirectory}/state.json`);
    return {
      loadStatic: () => this.loadData(),
      saveStatic: async (data) => {
        const expected = JSON.stringify(data);
        await this.saveData(data);
        if (JSON.stringify(await this.loadData()) !== expected) {
          throw new Error('Saved settings could not be confirmed.');
        }
      },
      state: {
        path: statePath,
        exists: (path) => adapter.exists(path),
        read: (path) => adapter.read(path),
        write: (path, data) => adapter.write(path, data),
      },
    };
  }
}
