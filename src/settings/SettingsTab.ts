import {
  type App,
  Notice,
  Platform,
  type Plugin,
  PluginSettingTab,
  setIcon,
  Setting,
  type SettingDefinitionItem,
} from 'obsidian';
import type { ChatGptPlan } from '../ai/providers/ChatGptPlan';
import type { ProviderModelCatalog } from '../ai/providers/ProviderModelCatalog';
import type { ProviderSecrets } from '../ai/providers/ProviderSecrets';
import { uiText } from '../i18n/uiMessages';
import { extractMarkdownBodyTags } from '../markdown/markdownTagRename';
import {
  ObsidianProjectProperties,
  type ProjectPropertyCatalog,
} from '../projects/ObsidianProjectProperties';
import { sameProjectPropertyName } from '../projects/projectPropertyNames';
import { projectStatusDisplayName } from '../projects/status';
import { type TagGroupUpdate, type TagManager } from '../tags/TagManager';
import { type EffectiveTagGroup, resolveEffectiveTagGroups } from '../tags/effectiveTagGroups';
import { tagSettingsFailureNotice } from '../tags/tagSettingsFailure';
import { collectTaskNodeTags } from '../tags/taskTagCatalog';
import { normalizeTaskTagInput, type TaskDependencyQueryApi } from '../tasks';
import { runAsyncAction } from '../ui/runAsyncAction';
import { renderProjectTableSettings } from './projectTableSettings';
import { type ProjectValueRowControls, renderProjectValueRow } from './projectValueRow';
import { ProviderSettingsSection } from './sections/ProviderSettingsSection';
import { ShortcutSettings } from './sections/ShortcutSettings';
import { TaskStatusSettings } from './sections/TaskStatusSettings';
import { type CardListOptions, renderSettingsCard } from './settingsCard';
import { captureSettingsRenderContext, restoreSettingsRenderContext } from './settingsRenderState';
import { saveSettingsDraft } from './settingsSaveFailure';
import { SettingsValueCommit } from './settingsValueCommit';
import { removeProjectStatusViewState, removeTaskStatusViewState } from './statusViewState';
import { type TaskStorageSettings, validateTaskStorageDraft } from './taskStorageSettings';
import {
  normalizeTimeTrackingReminderInterval,
  TIME_TRACKING_REMINDER_INTERVALS,
} from './timeTrackingReminderSettings';
import type { CalendarSettings, ProjectStatus } from './types';

const IGNORED_SOURCE_EXAMPLE = '#private';
const IGNORED_SOURCE_DESCRIPTION =
  'Exclude note paths, tags, or frontmatter from all task views. Example: archive/ OR #private.';

interface TaskCalendarPlugin extends Plugin {
  chatGptPlan?: ChatGptPlan;
  providerSecrets?: ProviderSecrets;
  providerModels?: ProviderModelCatalog;
  settings: CalendarSettings;
  tagManager?: TagManager;
  queries?: Pick<TaskDependencyQueryApi, 'listNodes'>;
  rebuildTaskStatusSemantics(): void;
  saveSettings(): Promise<void>;
  previewTimeTrackingReminder?(): void;
  saveTaskStorageSettings?(draft: TaskStorageSettings): Promise<void>;
  saveViewState(): Promise<void>;
  refreshProjectTableSettings(): void;
  refreshProjectSettings(): void;
  renameProjectStatus(id: string, name: string, expectedName: string): Promise<void>;
}

interface TagSettingsActionCallbacks {
  readonly onSuccess?: () => void;
  readonly onFailure?: () => void;
}

type ReorderItemsOptions<T> = readonly [
  idFor: (item: T) => string,
  persist: () => Promise<void>,
  action: string,
];

type ProjectTextSetting = readonly [
  key: 'membershipQuery' | 'createFolder' | 'templatePath' | 'taskInsertionSection',
  name: string,
  description: string,
  placeholder: string,
];

type ProjectTaskInsertionKey = 'taskInsertionMode' | 'taskInsertionSectionPosition';
type ProjectTaskInsertionChoice<K extends ProjectTaskInsertionKey> = readonly [
  key: K,
  name: string,
  description: string,
  choices: Record<CalendarSettings['projects'][K], string>,
];

interface ProjectMetadataSourceSetting {
  readonly description: string;
  readonly key: 'statusProperty' | 'startProperty' | 'endProperty';
  readonly name: string;
}

interface PendingProjectStatusRename {
  readonly expectedName: string;
  readonly requestedName: string;
}

let nextSettingsTabScope = 0;

export class CalendarSettingsTab extends PluginSettingTab {
  /** Ids of cards (statuses / tag groups) currently expanded — persists across re-renders. */
  private readonly expandedCards_abyssPrivate = new Set<string>();
  readonly #providers: ProviderSettingsSection | undefined;
  readonly #shortcuts: ShortcutSettings;
  readonly #taskStatuses: TaskStatusSettings;
  private readonly openSections_abyssPrivate = new Set<string>();
  private readonly sectionScope_abyssPrivate = ++nextSettingsTabScope;
  private projectSettingsCleanup_abyssPrivate: (() => void) | undefined = undefined;
  private settingsValueCommit_abyssPrivate: SettingsValueCommit | undefined = undefined;
  private settingsVisible_abyssPrivate = false;
  private readonly pendingProjectStatusRenames_abyssPrivate = new Map<
    string,
    PendingProjectStatusRename
  >();
  private propertyCatalogCleanup_abyssPrivate: (() => void) | undefined = undefined;
  private propertyCatalogSignature_abyssPrivate: string | undefined = undefined;

  constructor(
    app: App,
    private readonly plugin_abyssPrivate: TaskCalendarPlugin,
    private readonly projectProperties_abyssPrivate: ProjectPropertyCatalog = new ObsidianProjectProperties(
      app,
    ),
  ) {
    super(app, plugin_abyssPrivate);
    this.containerEl.addClass('abyss-settings-tab');
    if (plugin_abyssPrivate.providerSecrets !== undefined) {
      this.#providers = new ProviderSettingsSection({
        app,
        ...(plugin_abyssPrivate.chatGptPlan === undefined
          ? {}
          : { plan: plugin_abyssPrivate.chatGptPlan }),
        ...(plugin_abyssPrivate.providerModels === undefined
          ? {}
          : { models: plugin_abyssPrivate.providerModels }),
        settings: () => plugin_abyssPrivate.settings.commandMode,
        setSettings: (value) => {
          plugin_abyssPrivate.settings.commandMode = value;
        },
        save: () => plugin_abyssPrivate.saveSettings(),
        secrets: plugin_abyssPrivate.providerSecrets,
      });
    }
    this.#shortcuts = new ShortcutSettings({
      shortcuts: () => this.plugin_abyssPrivate.settings.shortcuts,
      save: () => this.plugin_abyssPrivate.saveSettings(),
      sectionScope: this.sectionScope_abyssPrivate,
      platform: { mod: Platform.isMacOS ? 'meta' : 'ctrl' },
    });
    this.#taskStatuses = new TaskStatusSettings({
      statuses: () => this.plugin_abyssPrivate.settings.taskStatuses,
      host: {
        renderCards: (container, items, options) => {
          this.renderCardList_abyssPrivate(container, items, options);
        },
        reorderStatuses: (items, draggedId, targetId) => {
          const reordered = this.reorderItems_abyssPrivate(items, draggedId, targetId, [
            (status) => status.id,
            () => this.plugin_abyssPrivate.saveSettings(),
            'reorder task statuses',
          ]);
          if (reordered) this.plugin_abyssPrivate.rebuildTaskStatusSemantics();
          return reordered;
        },
        commitDraft: (action, removed) => {
          if (removed !== undefined)
            removeTaskStatusViewState(this.plugin_abyssPrivate.settings, removed);
          this.commitDraft_abyssPrivate(action, undefined, {
            rebuildStatuses: true,
            saveViews: removed !== undefined,
          });
        },
        saveStatusEdit: () => {
          this.plugin_abyssPrivate.rebuildTaskStatusSemantics();
          saveSettingsDraft({
            owner: this.plugin_abyssPrivate,
            action: 'save task status',
            save: () => this.plugin_abyssPrivate.saveSettings(),
          });
        },
        setExpanded: (id, expanded) => {
          if (expanded) this.expandedCards_abyssPrivate.add(id);
          if (!expanded) this.expandedCards_abyssPrivate.delete(id);
        },
      },
    });
  }

  override getSettingDefinitions(): SettingDefinitionItem[] {
    return [];
  }

  /**
   * Renders a list of collapsible, drag-to-reorder cards. Collapsed by default
   * (title only) so the whole set can be scanned at a glance; click to expand
   * and edit. Shared by statuses and tag groups for a consistent UI.
   */
  private renderCardList_abyssPrivate<T>(
    containerEl: HTMLElement,
    items: T[],
    opts: CardListOptions<T>,
  ): void {
    items.forEach((item) => {
      this.renderCard_abyssPrivate(containerEl, item, opts);
    });
  }

  private renderCard_abyssPrivate<T>(
    containerEl: HTMLElement,
    item: T,
    opts: CardListOptions<T>,
  ): void {
    renderSettingsCard({
      container: containerEl,
      item,
      expandedIds: this.expandedCards_abyssPrivate,
      id: opts.id,
      listKey: opts.listKey,
      ...(opts.groupKey === undefined ? {} : { groupKey: opts.groupKey }),
      title: opts.title,
      renderSummary: (header, value) => {
        opts.preview?.(header, value);
        const accent = opts.accent?.(value);
        if (accent !== undefined && accent !== '') {
          const dot = header.createSpan({ cls: 'abyss-status-dot' });
          dot.style.background = accent;
        }
        header.createSpan({ cls: 'abyss-settings-card-title', text: opts.title(value) });
        const badge = opts.badge?.(value);
        if (badge !== undefined && badge !== '') {
          header.createSpan({ cls: 'abyss-settings-card-badge', text: badge });
        }
      },
      renderBody: opts.body,
      onReorder: opts.onReorder,
      ...(opts.onCrossGroupDrop === undefined ? {} : { onCrossGroupDrop: opts.onCrossGroupDrop }),
    });
  }

  private reorderItems_abyssPrivate<T>(
    items: T[],
    draggedId: string,
    targetId: string,
    options: ReorderItemsOptions<T>,
  ): boolean {
    const [idFor, persist, action] = options;
    const from = items.findIndex((item) => idFor(item) === draggedId);
    const to = items.findIndex((item) => idFor(item) === targetId);
    if (from < 0 || to < 0 || from === to) return false;
    items.splice(to, 0, ...items.splice(from, 1));
    saveSettingsDraft({ action, save: persist });
    return true;
  }

  private commitDraft_abyssPrivate(
    action: string,
    focus?: () => HTMLElement | null,
    options: {
      readonly rebuildStatuses?: boolean;
      readonly saveViews?: boolean;
      readonly projectStatuses?: boolean;
    } = {},
  ): void {
    if (options.rebuildStatuses === true) this.plugin_abyssPrivate.rebuildTaskStatusSemantics();
    this.render_abyssPrivate(focus);
    const saveStatic = (): Promise<void> => {
      if (options.projectStatuses === true) return this.persistProjectSettings_abyssPrivate();
      return this.plugin_abyssPrivate.saveSettings();
    };
    saveSettingsDraft({
      action,
      save:
        options.saveViews === true
          ? async () => {
              await saveStatic();
              await this.plugin_abyssPrivate.saveViewState();
            }
          : saveStatic,
    });
  }

  private saveProjectDraft_abyssPrivate(action: string): void {
    saveSettingsDraft({
      owner: this.plugin_abyssPrivate,
      action,
      save: () => this.persistProjectSettings_abyssPrivate(),
    });
  }

  private async persistProjectSettings_abyssPrivate(): Promise<void> {
    try {
      await this.plugin_abyssPrivate.saveSettings();
    } catch (error) {
      this.plugin_abyssPrivate.refreshProjectSettings();
      throw error;
    }
  }

  override display(): void {
    this.settingsVisible_abyssPrivate = true;
    this.propertyCatalogSignature_abyssPrivate = this.projectCatalogSignature_abyssPrivate();
    this.propertyCatalogCleanup_abyssPrivate ??= this.projectProperties_abyssPrivate.onChange(
      () => {
        const signature = this.projectCatalogSignature_abyssPrivate();
        if (signature === this.propertyCatalogSignature_abyssPrivate) return;
        this.propertyCatalogSignature_abyssPrivate = signature;
        this.render_abyssPrivate();
      },
    );
    this.render_abyssPrivate();
  }

  override hide(): void {
    this.#providers?.dispose();
    this.settingsVisible_abyssPrivate = false;
    const valueCommit = this.settingsValueCommit_abyssPrivate;
    this.settingsValueCommit_abyssPrivate = undefined;
    valueCommit?.flush();
    valueCommit?.dispose();
    this.projectSettingsCleanup_abyssPrivate?.();
    this.projectSettingsCleanup_abyssPrivate = undefined;
    this.propertyCatalogCleanup_abyssPrivate?.();
    this.propertyCatalogCleanup_abyssPrivate = undefined;
    this.#taskStatuses.resetRenderedControls();
    super.hide();
  }

  private render_abyssPrivate(focus?: () => HTMLElement | null): void {
    if (!this.settingsVisible_abyssPrivate) return;
    const { containerEl } = this;
    const renderContext = captureSettingsRenderContext(containerEl);
    const previousValueCommit = this.settingsValueCommit_abyssPrivate;
    this.settingsValueCommit_abyssPrivate = undefined;
    previousValueCommit?.dispose();
    const previousCleanup = this.projectSettingsCleanup_abyssPrivate;
    this.projectSettingsCleanup_abyssPrivate = undefined;
    this.#taskStatuses.resetRenderedControls();
    const nextContainer = containerEl.ownerDocument.adoptNode(createFragment().createDiv());
    const valueCommit = new SettingsValueCommit(containerEl);
    this.settingsValueCommit_abyssPrivate = valueCommit;

    this.addSection_abyssPrivate(nextContainer, 'General', 'sliders-horizontal', (body) => {
      this.renderGeneralSettings_abyssPrivate(body);
    });
    this.addSection_abyssPrivate(nextContainer, 'Inbox', 'inbox', (body) => {
      this.renderInboxSettings_abyssPrivate(body);
    });
    this.addSection_abyssPrivate(nextContainer, 'Tags', 'tags', (body) => {
      this.renderTagGroupSettings_abyssPrivate(body);
    });
    this.addSection_abyssPrivate(nextContainer, 'Projects', 'folder-kanban', (body) => {
      this.renderProjectsSettings_abyssPrivate(body);
    });
    this.addSection_abyssPrivate(nextContainer, 'Custom statuses', 'list-checks', (body) => {
      this.#taskStatuses.render(body);
    });
    this.addSection_abyssPrivate(nextContainer, 'Command mode', 'sparkles', (body) => {
      this.#providers?.render(body);
    });
    this.addSection_abyssPrivate(nextContainer, 'Hotkeys', 'keyboard', (body) => {
      this.#shortcuts.render(body);
    });
    previousCleanup?.();
    containerEl.replaceChildren(...nextContainer.childNodes);
    restoreSettingsRenderContext(containerEl, renderContext, focus);
  }

  private projectCatalogSignature_abyssPrivate(): string {
    return JSON.stringify(this.projectProperties_abyssPrivate.list() ?? null);
  }

  private addSection_abyssPrivate(
    containerEl: HTMLElement,
    title: string,
    icon: string,
    renderFn: (bodyEl: HTMLElement) => void,
  ): void {
    const isOpen = this.openSections_abyssPrivate.has(title);
    const section = containerEl.createDiv({
      cls: `abyss-settings-section${isOpen ? ' is-open' : ''}`,
      attr: { 'data-section-title': title },
    });
    const bodyId = `abyss-settings-section-${this.sectionScope_abyssPrivate}-${title
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, '-')}`;

    const header = section.createEl('button', {
      cls: 'abyss-settings-section-header',
      attr: {
        type: 'button',
        'aria-expanded': String(isOpen),
        'aria-controls': bodyId,
      },
    });

    const iconEl = header.createDiv({ cls: 'abyss-settings-section-icon' });
    setIcon(iconEl, icon);

    header.createSpan({ cls: 'abyss-settings-section-label', text: uiText(title) });

    const chevronEl = header.createDiv({ cls: 'abyss-settings-section-chevron' });
    setIcon(chevronEl, 'chevron-right');

    const body = section.createDiv({
      cls: 'abyss-settings-section-body',
      attr: { id: bodyId },
    });
    body.hidden = !isOpen;
    const bodyInner = body.createDiv({ cls: 'abyss-settings-section-body-inner' });
    renderFn(bodyInner);

    header.addEventListener('click', () => {
      const opening = !section.classList.contains('is-open');
      section.classList.toggle('is-open', opening);
      header.setAttribute('aria-expanded', String(opening));
      body.hidden = !opening;
      if (opening) this.openSections_abyssPrivate.add(title);
      else this.openSections_abyssPrivate.delete(title);
    });
  }

  private renderGeneralSettings_abyssPrivate(containerEl: HTMLElement): void {
    new Setting(containerEl).setName(uiText('First day of week')).addDropdown((dropdown) =>
      dropdown
        .addOptions({
          '0': uiText('Sunday'),
          '1': uiText('Monday'),
          '2': uiText('Tuesday'),
          '3': uiText('Wednesday'),
          '4': uiText('Thursday'),
          '5': uiText('Friday'),
          '6': uiText('Saturday'),
        })
        .setValue(String(this.plugin_abyssPrivate.settings.firstDayOfWeek))
        .onChange(async (value) => {
          this.plugin_abyssPrivate.settings.firstDayOfWeek = Number(
            value,
          ) as CalendarSettings['firstDayOfWeek'];
          await this.plugin_abyssPrivate.saveSettings();
        }),
    );
    this.renderTaskCreationSettings_abyssPrivate(containerEl);
    this.renderTaskDestinationSettings_abyssPrivate(containerEl);
    this.renderTaskLifecycleSettings_abyssPrivate(containerEl);
    this.renderRecurrenceSettings_abyssPrivate(containerEl);
    new Setting(containerEl)
      .setName(uiText('Time tracking reminder'))
      .setDesc(
        uiText(
          'Play a gentle sound while tracking a task with Obsidian visible. Changing the interval previews the sound.',
        ),
      )
      .addDropdown((dropdown) => {
        for (const interval of TIME_TRACKING_REMINDER_INTERVALS) {
          dropdown.addOption(
            String(interval),
            interval === 0 ? uiText('Off') : uiText('{count} minutes', { count: String(interval) }),
          );
        }
        dropdown
          .setValue(String(this.plugin_abyssPrivate.settings.timeTrackingReminderMinutes))
          .onChange((value) => {
            this.plugin_abyssPrivate.settings.timeTrackingReminderMinutes =
              normalizeTimeTrackingReminderInterval(Number(value));
            this.plugin_abyssPrivate.previewTimeTrackingReminder?.();
            saveSettingsDraft({
              action: 'save time tracking reminders',
              save: () => this.plugin_abyssPrivate.saveSettings(),
            });
          });
      });
  }

  private renderTaskCreationSettings_abyssPrivate(containerEl: HTMLElement): void {
    const taskPrefixDescription = (): string => {
      const taggedPrefixInUntaggedInbox =
        this.plugin_abyssPrivate.settings.inbox.mode === 'untagged' &&
        extractMarkdownBodyTags(this.plugin_abyssPrivate.settings.taskPrefix).length > 0;
      return `Prepended when adding a new task. Tags in the prefix are added only when the task has no tag. Tasks added from Inbox skip this prefix.${taggedPrefixInUntaggedInbox ? ' Tasks created elsewhere with this prefix do not appear in an untagged inbox.' : ''}`;
    };
    const taskPrefixSetting = new Setting(containerEl)
      .setName(uiText('Task prefix'))
      .setDesc(taskPrefixDescription())
      .addText((t) =>
        t
          .setPlaceholder('#Task/one-off')
          .setValue(this.plugin_abyssPrivate.settings.taskPrefix)
          .onChange(async (v) => {
            this.plugin_abyssPrivate.settings.taskPrefix = v;
            await this.plugin_abyssPrivate.saveSettings();
            taskPrefixSetting.setDesc(taskPrefixDescription());
          }),
      );

    new Setting(containerEl)
      .setName(uiText('Apply task prefix to subtasks'))
      .setDesc(
        uiText(
          'Use the task prefix for new subtasks outside inbox. Subtasks of inbox tasks never receive an automatic prefix or inbox tag.',
        ),
      )
      .addToggle((t) =>
        t
          .setValue(this.plugin_abyssPrivate.settings.applyTaskPrefixToSubtasks)
          .onChange(async (value) => {
            this.plugin_abyssPrivate.settings.applyTaskPrefixToSubtasks = value;
            await this.plugin_abyssPrivate.saveSettings();
          }),
      );

    const smartDescription = containerEl.ownerDocument.adoptNode(createFragment());
    smartDescription.append('Recognize dates, times, and repeats while adding a task with ');
    const captureKey = smartDescription.createEl('kbd');
    captureKey.textContent = 'Q';
    smartDescription.append(captureKey, '.');
    new Setting(containerEl)
      .setName(uiText('Smart recognition in quick capture'))
      .setDesc(smartDescription)
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin_abyssPrivate.settings.parseDatesInQuickCapture)
          .onChange(async (value) => {
            this.plugin_abyssPrivate.settings.parseDatesInQuickCapture = value;
            await this.plugin_abyssPrivate.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName(uiText('Source note display'))
      .setDesc(uiText('Show which note a task comes from, before the tag chip in list view.'))
      .addDropdown((d) =>
        d
          .addOptions({
            never: uiText('Never'),
            'non-default': uiText('Non-default notes'),
            always: uiText('Always'),
          })
          .setValue(this.plugin_abyssPrivate.settings.sourceNoteDisplay)
          .onChange(async (v) => {
            this.plugin_abyssPrivate.settings.sourceNoteDisplay =
              v as CalendarSettings['sourceNoteDisplay'];
            await this.plugin_abyssPrivate.saveSettings();
          }),
      );
  }

  private renderTaskLifecycleSettings_abyssPrivate(containerEl: HTMLElement): void {
    new Setting(containerEl)
      .setName(uiText('Add created date'))
      .setDesc(uiText('Add a created date to newly created tasks.'))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin_abyssPrivate.settings.taskLifecycle.addCreatedDate)
          .onChange(async (value) => {
            this.plugin_abyssPrivate.settings.taskLifecycle.addCreatedDate = value;
            await this.plugin_abyssPrivate.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName(uiText('Add completion date'))
      .setDesc(uiText('Add a completion date when a task is completed.'))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin_abyssPrivate.settings.taskLifecycle.addCompletionDate)
          .onChange(async (value) => {
            this.plugin_abyssPrivate.settings.taskLifecycle.addCompletionDate = value;
            await this.plugin_abyssPrivate.saveSettings();
          }),
      );
  }

  private renderRecurrenceSettings_abyssPrivate(containerEl: HTMLElement): void {
    new Setting(containerEl)
      .setName(uiText('New occurrence placement'))
      .setDesc(uiText('Place recurring task occurrences before or after the completed task.'))
      .addDropdown((dropdown) =>
        dropdown
          .addOptions({
            before: uiText('Before completed task'),
            after: uiText('After completed task'),
          })
          .setValue(this.plugin_abyssPrivate.settings.recurrence.newOccurrencePlacement)
          .onChange(async (value) => {
            this.plugin_abyssPrivate.settings.recurrence.newOccurrencePlacement = value as
              'before' | 'after';
            await this.plugin_abyssPrivate.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName(uiText('Remove scheduled date'))
      .setDesc(uiText('Remove the scheduled date from a newly generated recurring task.'))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin_abyssPrivate.settings.recurrence.removeScheduledDate)
          .onChange(async (value) => {
            this.plugin_abyssPrivate.settings.recurrence.removeScheduledDate = value;
            await this.plugin_abyssPrivate.saveSettings();
          }),
      );
  }

  private renderTaskDestinationSettings_abyssPrivate(containerEl: HTMLElement): void {
    new Setting(containerEl)
      .setName(uiText('Task file'))
      .setDesc(uiText('New tasks are captured here. For dated files, use tasks/{{YYYY-MM-DD}}.md.'))
      .addText((text) =>
        text
          .setPlaceholder('tasks/active.md')
          .setValue(this.plugin_abyssPrivate.settings.taskFilePath)
          .onChange(async (value) => {
            this.plugin_abyssPrivate.settings.taskFilePath = value;
            await this.plugin_abyssPrivate.saveSettings();
          }),
      );

    this.renderArchiveSettings_abyssPrivate(containerEl);

    new Setting(containerEl)
      .setName(uiText('Note template'))
      .setDesc(uiText('Optional template for a task file created during capture.'))
      .addText((text) =>
        text
          .setPlaceholder('templates/task.md')
          .setValue(this.plugin_abyssPrivate.settings.taskTemplatePath)
          .onChange(async (value) => {
            this.plugin_abyssPrivate.settings.taskTemplatePath = value;
            await this.plugin_abyssPrivate.saveSettings();
          }),
      );

    this.renderTaskInsertionSettings_abyssPrivate(containerEl);
  }

  private renderArchiveSettings_abyssPrivate(containerEl: HTMLElement): void {
    let archiveInput!: HTMLInputElement;
    let ignoreInput!: HTMLInputElement;
    const archiveSetting = new Setting(containerEl)
      .setName(uiText('Archive file'))
      .setDesc(uiText('Tasks are archived here. Use {{YYYY-MM-DD}} for a local date.'))
      .addText((text) => {
        text
          .setPlaceholder('tasks/archive.md')
          .setValue(this.plugin_abyssPrivate.settings.taskArchivePath);
        archiveInput = text.inputEl;
      });
    const ignoreSetting = new Setting(containerEl)
      .setName(uiText('Ignored task sources'))
      .setDesc(IGNORED_SOURCE_DESCRIPTION)
      .addText((text) => {
        text
          .setPlaceholder(IGNORED_SOURCE_EXAMPLE)
          .setValue(this.plugin_abyssPrivate.settings.taskIgnoreQuery);
        ignoreInput = text.inputEl;
      });
    const storageDraft = (): TaskStorageSettings => ({
      taskArchivePath: archiveInput.value,
      taskIgnoreQuery: ignoreInput.value,
    });
    const commitStorage = (): boolean => {
      archiveSetting.setDesc(
        uiText('Tasks are archived here. Use {{YYYY-MM-DD}} for a local date.'),
      );
      ignoreSetting.setDesc(IGNORED_SOURCE_DESCRIPTION);
      const validation = validateTaskStorageDraft(
        {
          taskArchivePath: this.plugin_abyssPrivate.settings.taskArchivePath,
          taskIgnoreQuery: this.plugin_abyssPrivate.settings.taskIgnoreQuery,
        },
        storageDraft(),
      );
      if (validation.type === 'invalid') {
        const target = validation.field === 'taskArchivePath' ? archiveSetting : ignoreSetting;
        target.setDesc(validation.message);
        return false;
      }
      saveSettingsDraft({
        action: 'save task storage settings',
        save: async () => {
          if (this.plugin_abyssPrivate.saveTaskStorageSettings !== undefined) {
            await this.plugin_abyssPrivate.saveTaskStorageSettings(storageDraft());
          } else {
            this.plugin_abyssPrivate.settings.taskArchivePath = validation.settings.taskArchivePath;
            this.plugin_abyssPrivate.settings.taskIgnoreQuery = validation.settings.taskIgnoreQuery;
            await this.plugin_abyssPrivate.saveSettings();
          }
          archiveInput.value = this.plugin_abyssPrivate.settings.taskArchivePath;
          ignoreInput.value = this.plugin_abyssPrivate.settings.taskIgnoreQuery;
          this.settingsValueCommit_abyssPrivate?.synchronize(archiveInput);
          this.settingsValueCommit_abyssPrivate?.synchronize(ignoreInput);
        },
      });
      return true;
    };
    this.settingsValueCommit_abyssPrivate?.register(archiveInput, commitStorage);
    this.settingsValueCommit_abyssPrivate?.register(ignoreInput, commitStorage);
  }

  private renderTaskInsertionSettings_abyssPrivate(containerEl: HTMLElement): void {
    new Setting(containerEl)
      .setName(uiText('Insert position'))
      .setDesc(uiText('Where in the task file to add new tasks.'))
      .addDropdown((dropdown) =>
        dropdown
          .addOptions({
            append: uiText('End of file'),
            prepend: uiText('Start of file'),
            section: uiText('In section'),
          })
          .setValue(this.plugin_abyssPrivate.settings.taskInsertionMode)
          .onChange(async (value) => {
            this.plugin_abyssPrivate.settings.taskInsertionMode =
              value as typeof this.plugin_abyssPrivate.settings.taskInsertionMode;
            await this.plugin_abyssPrivate.saveSettings();
            this.render_abyssPrivate();
          }),
      );
    if (this.plugin_abyssPrivate.settings.taskInsertionMode !== 'section') return;
    new Setting(containerEl)
      .setName(uiText('Section heading'))
      .setDesc(uiText('Tasks are inserted under this heading. Created if absent.'))
      .addText((text) =>
        text
          .setPlaceholder('## Tasks')
          .setValue(this.plugin_abyssPrivate.settings.taskInsertionSection)
          .onChange(async (value) => {
            this.plugin_abyssPrivate.settings.taskInsertionSection = value;
            await this.plugin_abyssPrivate.saveSettings();
          }),
      );
    new Setting(containerEl)
      .setName(uiText('Section position'))
      .setDesc(uiText('Place new tasks at the top or bottom of this section.'))
      .addDropdown((dropdown) =>
        dropdown
          .addOptions({ top: uiText('Top of section'), bottom: uiText('Bottom of section') })
          .setValue(this.plugin_abyssPrivate.settings.taskInsertionSectionPosition)
          .onChange(async (value) => {
            this.plugin_abyssPrivate.settings.taskInsertionSectionPosition = value as
              'top' | 'bottom';
            await this.plugin_abyssPrivate.saveSettings();
          }),
      );
  }

  private renderInboxSettings_abyssPrivate(containerEl: HTMLElement): void {
    new Setting(containerEl)
      .setName(uiText('Inbox source'))
      .setDesc(uiText('What appears in your inbox list. Tasks added from inbox follow this rule.'))
      .addDropdown((d) =>
        d
          .addOptions({
            tag: uiText('With inbox tag'),
            untagged: uiText('Untagged tasks'),
            both: uiText('Both'),
          })
          .setValue(this.plugin_abyssPrivate.settings.inbox.mode)
          .onChange(async (v) => {
            const mode = v as 'tag' | 'untagged' | 'both';
            this.plugin_abyssPrivate.settings.inbox.mode = mode;
            if (mode !== 'untagged') {
              const tags = normalizeTaskTagInput(this.plugin_abyssPrivate.settings.inbox.tag);
              this.plugin_abyssPrivate.settings.inbox.tag =
                tags?.length === 1 ? (tags[0] ?? '#inbox') : '#inbox';
            }
            await this.plugin_abyssPrivate.saveSettings();
            this.render_abyssPrivate();
          }),
      );

    if (this.plugin_abyssPrivate.settings.inbox.mode !== 'untagged') {
      const inboxTagSetting = new Setting(containerEl)
        .setName(uiText('Inbox tag'))
        .setDesc(uiText('Tasks with this tag appear in inbox.'));
      const feedback = inboxTagSetting.descEl.createDiv({ cls: 'abyss-tag-input-feedback' });
      feedback.id = 'abyss-inbox-tag-feedback';
      inboxTagSetting.addText((text) => {
        text.inputEl.setAttribute('aria-describedby', feedback.id);
        return text
          .setPlaceholder('#Task/inbox')
          .setValue(this.plugin_abyssPrivate.settings.inbox.tag)
          .onChange(async (value) => {
            const tags = normalizeTaskTagInput(value);
            if (tags?.length !== 1) {
              text.inputEl.setAttribute('aria-invalid', 'true');
              feedback.setText('Enter one inbox tag.');
              return;
            }
            text.inputEl.removeAttribute('aria-invalid');
            feedback.setText('');
            this.plugin_abyssPrivate.settings.inbox.tag = tags[0] ?? '';
            await this.plugin_abyssPrivate.saveSettings();
          });
      });
      new Setting(containerEl)
        .setName(uiText('Remove inbox tag when assigning another tag'))
        .setDesc(uiText('When another tag is assigned, the inbox tag is removed automatically.'))
        .addToggle((t) =>
          t
            .setValue(this.plugin_abyssPrivate.settings.inbox.removeTagOnAssign)
            .onChange(async (v) => {
              this.plugin_abyssPrivate.settings.inbox.removeTagOnAssign = v;
              await this.plugin_abyssPrivate.saveSettings();
            }),
        );
    }
  }

  private renderTagGroupSettings_abyssPrivate(containerEl: HTMLElement): void {
    const groups = this.effectiveTagGroups_abyssPrivate().filter((group) => !group.archived);
    this.renderCardList_abyssPrivate(containerEl, groups, {
      listKey: 'tag-groups',
      id: (g) => g.id,
      title: (g) => g.name,
      accent: (g) => g.color,
      badge: (g) => (g.mode === 'prefix' ? 'prefix' : 'manual'),
      body: (bodyEl, group) => {
        this.renderTagGroupCard_abyssPrivate(bodyEl, group);
      },
      onReorder: (draggedId, targetId) => {
        const tagManager = this.plugin_abyssPrivate.tagManager;
        if (tagManager !== undefined) {
          if (draggedId === targetId) return false;
          const previousOrder = this.plugin_abyssPrivate.settings.tagGroups.map(({ id }) => id);
          runAsyncAction(
            this.runTagSettingsAction_abyssPrivate(
              tagManager.reorderGroups(draggedId, targetId, groups),
              'reorder tags',
              () =>
                previousOrder.join('\0') ===
                this.plugin_abyssPrivate.settings.tagGroups.map(({ id }) => id).join('\0'),
            ),
          );
          return true;
        }
        return this.reorderItems_abyssPrivate(
          this.plugin_abyssPrivate.settings.tagGroups,
          draggedId,
          targetId,
          [
            (group) => group.id,
            () => this.plugin_abyssPrivate.saveSettings(),
            'reorder tag groups',
          ],
        );
      },
    });

    this.renderArchivedTags_abyssPrivate(containerEl);

    new Setting(containerEl).addButton((b) =>
      b
        .setButtonText('+ add group')
        .setCta()
        .onClick(() => {
          this.addTagGroup_abyssPrivate();
        }),
    );
  }

  private addTagGroup_abyssPrivate(): void {
    const id = `group-${Date.now()}`;
    const group = { id, name: 'New group', mode: 'prefix' as const, prefix: '' };
    const tagManager = this.plugin_abyssPrivate.tagManager;
    if (tagManager === undefined) {
      this.plugin_abyssPrivate.settings.tagGroups.push(group);
      this.expandedCards_abyssPrivate.add(id);
      this.commitDraft_abyssPrivate('add tag group');
      return;
    }
    const action = tagManager.addGroup(group);
    this.expandedCards_abyssPrivate.add(id);
    this.render_abyssPrivate();
    runAsyncAction(
      this.runTagSettingsAction_abyssPrivate(
        action,
        'add tag group',
        () => !this.hasConfiguredTagGroup_abyssPrivate(id),
        { onFailure: () => this.expandedCards_abyssPrivate.delete(id) },
      ),
    );
  }

  private renderArchivedTags_abyssPrivate(containerEl: HTMLElement): void {
    const archivedGroups = this.effectiveTagGroups_abyssPrivate().filter(
      (group) => group.archived && (group.origin === 'configured' || group.mode === 'prefix'),
    );
    const archivedTags = this.plugin_abyssPrivate.settings.archivedTags;
    if (archivedGroups.length > 0 || archivedTags.length > 0) {
      new Setting(containerEl).setName(uiText('Archived')).setHeading();
      for (const group of archivedGroups) {
        new Setting(containerEl).setName(group.name).addButton((button) =>
          button.setButtonText('Unarchive').onClick(() => {
            const tagManager = this.plugin_abyssPrivate.tagManager;
            if (tagManager === undefined) return;
            runAsyncAction(
              this.runTagSettingsAction_abyssPrivate(
                tagManager.unarchiveGroup(group.id),
                'unarchive tag group',
                () => this.isEffectiveGroupArchived_abyssPrivate(group.id),
              ),
            );
          }),
        );
      }
      for (const tag of archivedTags) {
        new Setting(containerEl).setName(tag).addButton((b) =>
          b.setButtonText('Unarchive').onClick(() => {
            const tagManager = this.plugin_abyssPrivate.tagManager;
            if (tagManager === undefined) return;
            runAsyncAction(
              this.runTagSettingsAction_abyssPrivate(
                tagManager.unarchiveTag(tag),
                'unarchive tag',
                () => this.plugin_abyssPrivate.settings.archivedTags.includes(tag),
              ),
            );
          }),
        );
      }
    }
  }

  private renderTagGroupCard_abyssPrivate(card: HTMLElement, group: EffectiveTagGroup): void {
    new Setting(card).setName(uiText('Group name')).addText((t) =>
      t.setValue(group.name).onChange(async (v) => {
        await this.updateTagGroup_abyssPrivate(group, { name: v });
      }),
    );

    new Setting(card).setName(uiText('Mode')).addDropdown((d) =>
      d
        .addOptions({ prefix: uiText('Prefix'), manual: uiText('Manual') })
        .setValue(group.mode)
        .onChange(async (v) => {
          await this.updateTagGroup_abyssPrivate(group, { mode: v as 'prefix' | 'manual' });
          this.render_abyssPrivate();
        }),
    );

    new Setting(card).setName(uiText('Color')).addColorPicker((cp) =>
      cp.setValue(group.color ?? '#888888').onChange(async (v) => {
        await this.updateTagGroup_abyssPrivate(group, { color: v });
      }),
    );

    this.renderTagGroupMatchSetting_abyssPrivate(card, group);

    new Setting(card).addButton((b) =>
      b
        .setButtonText(group.origin === 'configured' ? 'Delete group' : 'Archive')
        .setClass('mod-warning')
        .onClick(() => {
          this.applyTagGroupCardAction_abyssPrivate(group);
        }),
    );
  }

  private renderTagGroupMatchSetting_abyssPrivate(
    card: HTMLElement,
    group: EffectiveTagGroup,
  ): void {
    if (group.mode === 'prefix') {
      const prefixSetting = new Setting(card)
        .setName(uiText('Prefix'))
        .setDesc(uiText('E.g. "work" matches #work and #work/dev'));
      const feedback = prefixSetting.descEl.createDiv({ cls: 'abyss-tag-input-feedback' });
      feedback.id = `abyss-tag-prefix-feedback-${group.id}`;
      prefixSetting.addText((t) => {
        t.inputEl.setAttribute('aria-describedby', feedback.id);
        return t
          .setPlaceholder('Work')
          .setValue(group.prefix ?? '')
          .onChange(async (v) => {
            const tags = normalizeTaskTagInput(v);
            if (tags?.length !== 1) {
              t.inputEl.setAttribute('aria-invalid', 'true');
              feedback.setText('Enter one tag prefix.');
              return;
            }
            t.inputEl.removeAttribute('aria-invalid');
            feedback.setText('');
            await this.updateTagGroup_abyssPrivate(group, {
              prefix: (tags[0] ?? '').slice(1),
            });
          });
      });
    } else {
      const tagsSetting = new Setting(card)
        .setName(uiText('Tags'))
        .setDesc(uiText('Comma-separated, e.g. #Work, #side-project'));
      const feedback = tagsSetting.descEl.createDiv({ cls: 'abyss-tag-input-feedback' });
      feedback.id = `abyss-tag-list-feedback-${group.id}`;
      tagsSetting.addText((t) => {
        t.inputEl.setAttribute('aria-describedby', feedback.id);
        return t
          .setPlaceholder('#Work, #side-project')
          .setValue((group.tags ?? []).join(', '))
          .onChange(async (v) => {
            const segments = v
              .split(',')
              .map((segment) => segment.trim())
              .filter(Boolean);
            const normalized = segments.map((segment) => normalizeTaskTagInput(segment));
            if (normalized.some((tags) => tags === undefined)) {
              t.inputEl.setAttribute('aria-invalid', 'true');
              feedback.setText('Enter comma-separated task tags.');
              return;
            }
            t.inputEl.removeAttribute('aria-invalid');
            feedback.setText('');
            await this.updateTagGroup_abyssPrivate(group, {
              tags: [...new Set(normalized.flatMap((tags) => tags ?? []))],
            });
          });
      });
    }
  }

  private applyTagGroupCardAction_abyssPrivate(group: EffectiveTagGroup): void {
    const tagManager = this.plugin_abyssPrivate.tagManager;
    if (group.origin === 'discovered') {
      if (tagManager === undefined) return;
      const current =
        this.effectiveTagGroups_abyssPrivate().find((candidate) => candidate.id === group.id) ??
        group;
      runAsyncAction(
        this.runTagSettingsAction_abyssPrivate(
          tagManager.archiveGroup(current),
          'archive tag group',
          () => !this.isEffectiveGroupArchived_abyssPrivate(group.id),
        ),
      );
      return;
    }
    if (tagManager === undefined) {
      const configured = this.plugin_abyssPrivate.settings.tagGroups;
      const index = configured.findIndex((candidate) => candidate.id === group.id);
      const removed = index < 0 ? undefined : configured.splice(index, 1)[0];
      if (removed != null) this.expandedCards_abyssPrivate.delete(removed.id);
      this.commitDraft_abyssPrivate('delete tag group');
      return;
    }
    const action = tagManager.deleteGroup(group.id);
    this.render_abyssPrivate();
    runAsyncAction(
      this.runTagSettingsAction_abyssPrivate(
        action,
        'delete tag group',
        () => this.hasConfiguredTagGroup_abyssPrivate(group.id),
        { onSuccess: () => this.expandedCards_abyssPrivate.delete(group.id) },
      ),
    );
  }

  private hasConfiguredTagGroup_abyssPrivate(groupId: string): boolean {
    return this.plugin_abyssPrivate.settings.tagGroups.some(
      (candidate) => candidate.id === groupId,
    );
  }

  private effectiveTagGroups_abyssPrivate(): readonly EffectiveTagGroup[] {
    return resolveEffectiveTagGroups(
      this.plugin_abyssPrivate.settings,
      collectTaskNodeTags(this.plugin_abyssPrivate.queries?.listNodes() ?? []),
    );
  }

  private isEffectiveGroupArchived_abyssPrivate(groupId: string): boolean {
    return (
      this.effectiveTagGroups_abyssPrivate().find((group) => group.id === groupId)?.archived ===
      true
    );
  }

  private async updateTagGroup_abyssPrivate(
    group: EffectiveTagGroup,
    update: TagGroupUpdate,
  ): Promise<void> {
    const tagManager = this.plugin_abyssPrivate.tagManager;
    if (tagManager !== undefined) {
      const previous = this.plugin_abyssPrivate.settings.tagGroups.find(
        (candidate) => candidate.id === group.id,
      );
      const previousSnapshot = previous === undefined ? undefined : structuredClone(previous);
      try {
        await tagManager.updateGroup(group, update);
      } catch (error) {
        console.error('[abyss-tasks] Could not update tag group', error);
        const current = this.plugin_abyssPrivate.settings.tagGroups.find(
          (candidate) => candidate.id === group.id,
        );
        const rolledBack = JSON.stringify(current) === JSON.stringify(previousSnapshot);
        new Notice(tagSettingsFailureNotice('update tag group', rolledBack));
        this.render_abyssPrivate();
      }
      return;
    }
    const configured = this.plugin_abyssPrivate.settings.tagGroups.find(
      (candidate) => candidate.id === group.id,
    );
    if (configured === undefined) return;
    Object.assign(configured, update);
    await this.plugin_abyssPrivate.saveSettings();
  }

  private async runTagSettingsAction_abyssPrivate(
    action: Promise<void>,
    description: string,
    rolledBack: () => boolean,
    callbacks: TagSettingsActionCallbacks = {},
  ): Promise<void> {
    try {
      await action;
      callbacks.onSuccess?.();
    } catch (error) {
      console.error(`[abyss-tasks] Could not ${description}`, error);
      new Notice(tagSettingsFailureNotice(description, rolledBack()));
      callbacks.onFailure?.();
    }
    this.render_abyssPrivate();
  }

  private renderProjectsSettings_abyssPrivate(containerEl: HTMLElement): void {
    this.renderProjectDefinitionSettings_abyssPrivate(containerEl);
    this.renderProjectTaskInsertionSettings_abyssPrivate(containerEl);
    const valueCommit = this.settingsValueCommit_abyssPrivate;
    this.projectSettingsCleanup_abyssPrivate = renderProjectTableSettings({
      app: this.app,
      container: containerEl,
      projects: this.plugin_abyssPrivate.settings.projects,
      catalog: this.projectProperties_abyssPrivate,
      // saveSettings() refreshes open panels after a durable write. A failed save keeps the change
      // in the session, so the panels are brought in line here.
      saveStatic: () => this.persistProjectSettings_abyssPrivate(),
      saveViewState: async () => {
        try {
          await this.plugin_abyssPrivate.saveViewState();
        } finally {
          this.plugin_abyssPrivate.refreshProjectTableSettings();
        }
      },
      expandedCards: this.expandedCards_abyssPrivate,
      renderStatusSettings: (host, sourceChanged) => {
        this.renderProjectStatusesSettings_abyssPrivate(host, false, sourceChanged);
      },
      refresh: (focusCardId) => {
        this.render_abyssPrivate(
          focusCardId === undefined
            ? undefined
            : () =>
                Array.from(this.containerEl.querySelectorAll<HTMLElement>('[data-card-id]'))
                  .find((card) => card.dataset['cardId'] === focusCardId)
                  ?.querySelector<HTMLButtonElement>('.abyss-project-property-toggle') ?? null,
        );
      },
      ...(valueCommit === undefined ? {} : { valueCommit }),
    });
  }

  private renderProjectTextSetting_abyssPrivate(
    container: HTMLElement,
    [key, name, description, placeholder]: ProjectTextSetting,
  ): void {
    const projects = this.plugin_abyssPrivate.settings.projects;
    new Setting(container)
      .setName(name)
      .setDesc(description)
      .addText((text) =>
        text
          .setPlaceholder(placeholder)
          .setValue(projects[key])
          .onChange((value) => {
            projects[key] = value;
            this.saveProjectDraft_abyssPrivate(`save project ${name.toLowerCase()}`);
          }),
      );
  }

  private renderProjectDefinitionSettings_abyssPrivate(containerEl: HTMLElement): void {
    this.renderProjectTextSetting_abyssPrivate(containerEl, [
      'membershipQuery',
      'Membership query',
      'What counts as a project. Syntax: folder/, #tag, key=value, and / or / not / ( ).',
      'Projects/',
    ]);
    this.renderProjectTextSetting_abyssPrivate(containerEl, [
      'createFolder',
      'Create folder',
      'Where new project notes are created.',
      'Projects',
    ]);
    this.renderProjectTextSetting_abyssPrivate(containerEl, [
      'templatePath',
      'Template path',
      'Optional template for new projects. Templater is used when installed.',
      'Templates/Project.md',
    ]);
  }

  private renderProjectTaskInsertionChoice_abyssPrivate<K extends ProjectTaskInsertionKey>(
    container: HTMLElement,
    [key, name, description, choices]: ProjectTaskInsertionChoice<K>,
  ): void {
    const projects = this.plugin_abyssPrivate.settings.projects;
    new Setting(container)
      .setName(name)
      .setDesc(description)
      .addDropdown((dropdown) =>
        dropdown
          .addOptions(choices)
          .setValue(projects[key])
          .onChange((value) => {
            projects[key] = value as CalendarSettings['projects'][K];
            this.saveProjectDraft_abyssPrivate(`save project ${name.toLowerCase()}`);
            if (key === 'taskInsertionMode') this.render_abyssPrivate();
          }),
      );
  }

  private renderProjectTaskInsertionSettings_abyssPrivate(containerEl: HTMLElement): void {
    const projects = this.plugin_abyssPrivate.settings.projects;
    this.renderProjectTaskInsertionChoice_abyssPrivate(containerEl, [
      'taskInsertionMode',
      'Task insert position',
      'Where a task is placed in a project note when created there or moved in.',
      { append: 'End of note', prepend: 'Start of note', section: 'In section' },
    ]);
    if (projects.taskInsertionMode === 'section') {
      this.renderProjectTextSetting_abyssPrivate(containerEl, [
        'taskInsertionSection',
        'Task section heading',
        'Tasks are inserted under this heading in the project note. Created if absent.',
        '## Tasks',
      ]);
      this.renderProjectTaskInsertionChoice_abyssPrivate(containerEl, [
        'taskInsertionSectionPosition',
        'Task section position',
        'Place new tasks at the top or bottom of this section.',
        { top: 'Top of section', bottom: 'Bottom of section' },
      ]);
    }
  }

  private renderStatusMigration_abyssPrivate(containerEl: HTMLElement): void {
    const projects = this.plugin_abyssPrivate.settings.projects;
    const migration = projects.statusMigration;
    if (migration === undefined) return;
    const resolve = (property: string): void => {
      projects.statusProperty = property;
      delete projects.statusMigration;
      this.saveProjectDraft_abyssPrivate('resolve project status migration');
      this.render_abyssPrivate();
    };
    const setting = new Setting(containerEl)
      .setName(uiText('Status migration needs attention'))
      .setDesc(
        migration.issue === 'conflicting-properties'
          ? 'Legacy statuses used several properties. Choose the one property that now defines every status; note properties are not renamed.'
          : 'Some legacy status definitions were malformed or duplicated. Valid definitions remain available; discard the invalid entries to continue.',
      );
    if (migration.propertyCandidates.length > 0) {
      setting.addDropdown((dropdown) => {
        dropdown.addOption('', uiText('Choose source'));
        for (const property of migration.propertyCandidates) dropdown.addOption(property, property);
        dropdown.onChange((property) => {
          if (property.length > 0) resolve(property);
        });
      });
    } else {
      setting.addButton((button) =>
        button.setButtonText('Discard invalid entries').onClick(() => {
          resolve('status');
        }),
      );
    }
  }

  private renderProjectMetadataSource_abyssPrivate(
    containerEl: HTMLElement,
    source: ProjectMetadataSourceSetting,
    sourceChanged?: () => void,
  ): void {
    const { description, key, name } = source;
    const projects = this.plugin_abyssPrivate.settings.projects;
    const setting = new Setting(containerEl).setName(name).setDesc(description);
    setting.addText((text) => {
      const siblingKeys = (['statusProperty', 'startProperty', 'endProperty'] as const).filter(
        (candidate) => candidate !== key,
      );
      const input = text.setValue(projects[key]).inputEl;
      input.setAttribute('aria-label', name);
      const commit = (): void => {
        const current = projects[key];
        const property = input.value.trim();
        if (property !== '' && this.sameProperty_abyssPrivate(property, current)) {
          input.value = current;
          return;
        }
        if (
          property === '' ||
          this.sameProperty_abyssPrivate(property, 'tags') ||
          this.sameProperty_abyssPrivate(property, 'description') ||
          siblingKeys.some((candidate) =>
            this.sameProperty_abyssPrivate(projects[candidate], property),
          )
        ) {
          new Notice(`${name} must use a different property from the other curated fields.`);
          input.value = current;
          return;
        }
        projects[key] = property;
        input.value = property;
        if (this.settingsVisible_abyssPrivate) sourceChanged?.();
        this.saveProjectDraft_abyssPrivate(`save ${name.toLowerCase()}`);
      };
      this.settingsValueCommit_abyssPrivate?.register(input, commit);
    });
  }

  private sameProperty_abyssPrivate(left: string, right: string): boolean {
    return sameProjectPropertyName(left, right);
  }

  private renderProjectStatusesSettings_abyssPrivate(
    containerEl: HTMLElement,
    includeHeading = true,
    sourceChanged?: () => void,
  ): void {
    const projects = this.plugin_abyssPrivate.settings.projects;
    if (includeHeading) new Setting(containerEl).setName(uiText('Statuses')).setHeading();
    this.renderStatusMigration_abyssPrivate(containerEl);
    this.renderProjectMetadataSource_abyssPrivate(
      containerEl,
      {
        name: uiText('Status property'),
        description: uiText('The single frontmatter property used for every project status.'),
        key: 'statusProperty',
      },
      sourceChanged,
    );
    const list = containerEl.createDiv({ cls: 'abyss-project-value-list' });
    for (const status of projects.statuses) {
      this.renderProjectStatusRow_abyssPrivate(list, status);
    }

    const add = containerEl.createEl('button', {
      cls: 'abyss-project-value-add',
      text: uiText('+ add status'),
      attr: { type: 'button', 'aria-label': uiText('Add project status') },
    });
    add.addEventListener('click', () => {
      // Collision-proof id: smallest status-N not already taken.
      let n = projects.statuses.length + 1;
      while (
        projects.statuses.some(
          (status) => status.id === `status-${n}` || status.name === `status ${n}`,
        )
      ) {
        n++;
      }
      const id = `status-${n}`;
      projects.statuses.push({
        id,
        name: `status ${n}`,
        color: '#888888',
        onLeftPanel: false,
      });
      this.commitDraft_abyssPrivate(
        'add project status',
        () =>
          this.containerEl.querySelector<HTMLInputElement>(
            `[data-settings-item-id="${id}"] .abyss-project-value-raw`,
          ),
        { projectStatuses: true },
      );
    });

    const firstStatus = projects.statuses[0];
    if (firstStatus !== undefined)
      this.renderDefaultProjectStatusSetting_abyssPrivate(containerEl, firstStatus);
  }

  private renderDefaultProjectStatusSetting_abyssPrivate(
    containerEl: HTMLElement,
    firstStatus: ProjectStatus,
  ): void {
    const projects = this.plugin_abyssPrivate.settings.projects;
    new Setting(containerEl)
      .setName(uiText('Default status'))
      .setDesc(uiText('Applied to newly created projects.'))
      .addDropdown((dropdown) => {
        dropdown.selectEl.setAttribute('aria-label', 'Default status');
        for (const status of projects.statuses) {
          dropdown.addOption(status.id, projectStatusDisplayName(status));
        }
        dropdown
          .setValue(projects.defaultStatusId === '' ? firstStatus.id : projects.defaultStatusId)
          .onChange((value) => {
            projects.defaultStatusId = value;
            this.saveProjectDraft_abyssPrivate('save default project status');
          });
      });
  }

  private renderProjectStatusRow_abyssPrivate(
    containerEl: HTMLElement,
    status: ProjectStatus,
  ): void {
    const projects = this.plugin_abyssPrivate.settings.projects;
    const statuses = projects.statuses;
    const label = projectStatusDisplayName(status);
    const controls = renderProjectValueRow({
      container: containerEl,
      id: status.id,
      listKey: 'project-statuses',
      label,
      value: status.name,
      valueType: 'text',
      ...(status.displayName === undefined ? {} : { displayName: status.displayName }),
      ...(status.color === undefined ? {} : { color: status.color }),
      ...(status.display === undefined ? {} : { display: status.display }),
      onLeftPanel: status.onLeftPanel,
      removeDisabled: statuses.length <= 1,
      onReorder: (draggedId, targetId) =>
        this.reorderItems_abyssPrivate(statuses, draggedId, targetId, [
          (candidate) => candidate.id,
          () => this.plugin_abyssPrivate.saveSettings(),
          'reorder project statuses',
        ]),
    });
    const pendingRename = this.pendingProjectStatusRenames_abyssPrivate.get(status.id);
    if (pendingRename !== undefined) {
      controls.value.value = pendingRename.requestedName;
      controls.value.disabled = true;
    }
    const expectedName = pendingRename?.expectedName ?? status.name;
    this.registerProjectStatusName_abyssPrivate(status, controls, expectedName);
    this.registerProjectStatusPresentation_abyssPrivate(status, controls);
    controls.remove.addEventListener('click', () => {
      const index = statuses.findIndex((candidate) => candidate.id === status.id);
      const removed = index < 0 ? undefined : statuses.splice(index, 1)[0];
      if (removed === undefined) return;
      removeProjectStatusViewState(projects, removed.id);
      if (removed.id === projects.defaultStatusId) {
        projects.defaultStatusId = statuses[0]?.id ?? '';
      }
      this.commitDraft_abyssPrivate('delete project status', undefined, {
        saveViews: true,
        projectStatuses: true,
      });
    });
  }

  private registerProjectStatusName_abyssPrivate(
    status: ProjectStatus,
    controls: ProjectValueRowControls,
    expectedName: string,
  ): void {
    const commitName = (): void => {
      if (controls.value.value === expectedName || controls.value.disabled) return;
      const requestedName = controls.value.value;
      const pendingRename = { expectedName, requestedName };
      this.pendingProjectStatusRenames_abyssPrivate.set(status.id, pendingRename);
      controls.value.disabled = true;
      runAsyncAction(
        this.plugin_abyssPrivate.renameProjectStatus(status.id, requestedName, expectedName).then(
          () => {
            if (this.pendingProjectStatusRenames_abyssPrivate.get(status.id) !== pendingRename) {
              return;
            }
            this.pendingProjectStatusRenames_abyssPrivate.delete(status.id);
            this.render_abyssPrivate();
          },
          (error: unknown) => {
            if (this.pendingProjectStatusRenames_abyssPrivate.get(status.id) === pendingRename) {
              this.pendingProjectStatusRenames_abyssPrivate.delete(status.id);
              this.render_abyssPrivate();
            }
            const message = error instanceof Error ? error.message : String(error);
            console.error('[abyss-tasks] Could not rename project status', {
              statusId: status.id,
              expectedName,
              requestedName,
              cause: error,
            });
            new Notice(`Could not rename project status: ${message}`);
          },
        ),
      );
    };
    this.settingsValueCommit_abyssPrivate?.register(controls.value, commitName);
  }

  private registerProjectStatusPresentation_abyssPrivate(
    status: ProjectStatus,
    controls: ProjectValueRowControls,
  ): void {
    const commitDisplayName = (): void => {
      const displayName = controls.displayName.value.trim();
      if (displayName === (status.displayName?.trim() ?? '')) return;
      if (displayName === '') delete status.displayName;
      else status.displayName = displayName;
      const label = projectStatusDisplayName(status);
      controls.updateLabel(label);
      const statusCard = controls.row.closest<HTMLElement>('[data-column-id="status"]');
      const defaultStatus = statusCard?.querySelector<HTMLSelectElement>(
        'select[aria-label="Default status"]',
      );
      const defaultOption = Array.from(defaultStatus?.options ?? []).find(
        (option) => option.value === status.id,
      );
      if (defaultOption !== undefined) defaultOption.textContent = label;
      saveSettingsDraft({
        action: 'save project status display name',
        save: () => this.plugin_abyssPrivate.saveSettings(),
      });
    };
    const commitColor = (): void => {
      if (status.color === controls.color.value) return;
      status.color = controls.color.value;
      saveSettingsDraft({
        action: 'save project status color',
        save: () => this.plugin_abyssPrivate.saveSettings(),
      });
    };
    this.settingsValueCommit_abyssPrivate?.register(controls.displayName, commitDisplayName);
    this.settingsValueCommit_abyssPrivate?.register(controls.color, commitColor);
    controls.appearance.addEventListener('change', () => {
      const display =
        controls.appearance.value === 'text' || controls.appearance.value === 'dot'
          ? controls.appearance.value
          : 'badge';
      if ((status.display ?? 'badge') === display) return;
      status.display = display;
      saveSettingsDraft({
        action: 'save project status appearance',
        save: () => this.plugin_abyssPrivate.saveSettings(),
      });
    });
    const onLeftPanel = controls.onLeftPanel;
    onLeftPanel?.addEventListener('change', () => {
      status.onLeftPanel = onLeftPanel.checked;
      saveSettingsDraft({
        action: 'save project status left panel visibility',
        save: () => this.plugin_abyssPrivate.saveSettings(),
      });
    });
  }
}
