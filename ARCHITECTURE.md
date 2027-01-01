# Architecture

Abyss Tasks reads tasks from vault Markdown. The sidebar, calendar, projects and Analysis
share the same index. Views issue application commands. Command mode, MCP and external
plugins reach those commands through the [versioned API](#public-client-and-command-mode).

[State ownership](#where-state-lives) · [Task writes](#task-changes) · [Rules](#evaluate-a-task-rule) ·
[Views](#views-and-derived-data) · [MCP](#local-mcp-clients) · [Verification](#verifying-a-change)

## From a note to the screen and back

```mermaid
flowchart LR
  Vault[Vault Markdown] -->|source and metadata events| Index[TaskIndex]
  Index -->|snapshots| View[Panel or inspector]
  Index -->|observations| Rules[RulesRuntime]
  Rules -->|checked command| Service[TaskApplicationService]
  View -->|task command| Service
  Agent[Command mode] -->|versioned client| API[TaskApiProvider]
  MCP[Local MCP] -->|versioned client| API
  API -->|task operations| Service
  Service -->|repository port| Repo[ObsidianTaskRepository]
  Repo -->|guarded write| Vault
  Repo -->|committed content| Index
```

[main.ts](src/main.ts) wires the concrete Obsidian adapters, supplies services to views and
releases plugin-owned resources on unload. The Obsidian command palette exposes `Open view` and
`Quick capture`.
Manual timer controls live in the task UI and the [rail widget](src/ui/timeTracking/RailTrackingWidget.ts).
New views import the [internal task contracts](src/tasks/index.ts).

- The [domain](src/tasks/domain/) defines task identity, commands, statuses, dates and recurrence.
- The [application layer](src/tasks/application/) resolves targets, enforces those rules and
  returns structured outcomes. It accesses storage through the [repository port](src/tasks/application/TaskRepository.ts).
- [Infrastructure](src/tasks/infrastructure/) implements the ports. Add task syntax to the
  canonical Markdown codec and block editor. The [legacy parser](src/parser/) can reuse the codec.
- Presentation reads snapshots and translates interactions into commands. Each surface owns
  its document, window and pending work. Release listeners and cancel that work on disposal.

## Where state lives

| Data                                                                | Durable source or current owner                                                                                                           |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Task hierarchy, fields, comments, dependencies and time entries     | Vault Markdown. The index, search results, forecasts and totals are rebuildable.                                                          |
| Project membership and properties                                   | Project notes and configured membership rules. Each panel's [ProjectStore](src/projects/ProjectStore.ts) derives its list and statistics. |
| Configuration and saved views                                       | `data.json` holds static settings. `state.json` holds versioned view preferences and the desktop MCP configuration.                       |
| Rule definitions, groups, confirmed run counts and pending archives | [RulesStore](src/rules/RuleStore.ts) owns the plugin directory's versioned `rules.json`.                                                  |
| Navigation, selection, inspector drafts and undo                    | [AppState](src/app/AppState.ts) and interaction controllers live with the open view.                                                      |
| Command conversations, proposals and write journal                  | [CommandSessionStore](src/ai/CommandSessionStore.ts) manages session files in the plugin directory.                                       |
| Credentials                                                         | Obsidian SecretStorage. Settings hold provider choices and secret bindings.                                                               |

### Change a setting or a saved view

A project field definition belongs to static configuration, its column visibility to saved view
state and the active cell to the current interaction. Classify persisted keys in the
[ownership roster](test/architecture/settingsOwnership.ts) and use the
[settings coordinator](src/settings/persistence.ts). Checkbox status changes must also update
the status catalog, UI registry and index.

The coordinator serializes writes, preserves unknown fields and verifies migrated state before
updating the static marker or removing legacy data. Schema 3 adds saved list file exclusions.
A view save upgrades schemas 1 and 2. Unreadable or newer state suspends writes to that
document and uses temporary defaults. Static settings can still be saved. Test both stores
independently, including migration and write failure.
[Persistence tests](test/settings-persistence.test.ts) · [Status tests](test/settings-tab-statuses.test.ts)

[TagManager](src/tags/TagManager.ts) stores optional `tagGroups[].tagOverrides` in
`data.json`. Each lowercase full tag path, including `#`, holds only its explicit display
name and color. [Tag appearance](src/tags/tagColor.ts) inherits the nearest color at slash
boundaries. Names apply to one path and leave Markdown unchanged. A vault rename checks for
conflicting destinations before writing notes, then moves the affected entries alongside
other tag settings. Existing groups need no migration. Back up `data.json` before downgrading
because older builds can drop these entries when reordering groups.

## Task changes

### Task gestures in a Markdown note

[Note editors](src/ui/noteTasks/editor.ts) decorate only visible Markdown task markers in
Live Preview. Visible dependencies share the index's yielding graph preparation. A
completion command still validates dependencies at submission. [Reading sections](src/ui/noteTasks/reading.ts) own and restore the checkbox
for each verified section offset. Both surfaces use the [same checkbox](src/ui/noteTasks/checkbox.ts)
and pass the file and exact source snapshot to [note actions](src/ui/noteTasks/actions.ts).
The inspector opens at the selected child.
The checkbox menu opens from the visible marker, without saving or waiting for the index.
Only a choice materializes the editor text and resolves the matching indexed task.
If the snapshot is missing, the action awaits the index's verification of that file
directly. A verified, unchanged source requested by a reader also triggers a file
reconciliation so reading sections can replace the native input. If the editor saved
before the metadata event, the index checks the saved bytes against the editor text
before accepting the source. The action rechecks the file, document and target.
Status, completion and priority use the application commands below. Each disabled editor
feature is removed from the registered extension list. Read-only editors keep native controls.
Completion directives inside comments, fields and formatted literals are ignored by the
[task line reader](src/tasks/domain/taskLineSourceModel.ts).

Before flushing a local draft, the editor compares the saved file with the immutable text
from before input, including list creation and indent commands that may precede typing.
A list command alone or a missing index entry never triggers a save.
The optional, internal `noteEdit` guard expires when the document changes, the user
leaves the editor or another action supersedes it. Opening a menu alone keeps the
current action alive. The repository checks the guard in its file queue, including for
recurrence. A stale target before the transform cancels the gesture silently. A failed
save or readback after dispatch still reaches the user. Reading view
uses the ordinary vault transaction. An open editor applies the repository result in one
isolated undo step, saves through the originating Markdown view and verifies the saved
content before reporting success. Guarded edits never retry against a rebased target.

[Suggestions](src/ui/noteTasks/suggestions.ts) preview the active Markdown task as a whole
after a local edit, paste or click. Only direct input marks the line for normalization.
The editor waits for competing suggestions to close and retries after syntax becomes
available. It discards superseded updates and checks the current line before every edit.
Quick Capture and the [Markdown adapter](src/tasks/infrastructure/markdown/noteTaskText.ts)
share [recognition](src/tasks/application/TaskInputRecognizer.ts), input projection and
[metadata chips](src/ui/taskCapture/CaptureMetadataRow.ts). Typing moves the existing tooltip
with the caret. An editor-local key handler runs before list keymaps. It handles plain Tab
only when it accepts a visible, current proposal. Escape dismisses the proposal and leaves the
next Tab to the editor. Hover inspects just the pointed line and never owns Tab. A replacement shows
the current date or time alongside its proposed value. Acceptance rechecks the proposal against
the editor before applying the codec result. Moving explicit fields behind trailing prose
is a separate editor change. Ambiguous recurrence tails stay untouched. The index observes normal note saves. The static
`noteTaskSuggestions` and `noteTaskCheckboxes` preferences default off for existing settings
without these keys. A fresh installation enables both.

### Edit a task after the note has changed

1. [TaskIndex](src/tasks/infrastructure/TaskIndex.ts) parses permitted source through the
   [Markdown codec](src/tasks/infrastructure/markdown/TaskMarkdownCodec.ts) and returns detached
   snapshots. Obsidian's list metadata helps discovery but can omit authored tasks.
2. Capture the selected occurrence, including the parent chain for a subtask. Titles and line
   numbers can become ambiguous. [TaskApplicationService](src/tasks/application/TaskApplicationService.ts)
   resolves the reference and validates the command.
3. [ObsidianTaskRepository](src/tasks/infrastructure/obsidian/ObsidianTaskRepository.ts) serializes
   mutations per file, checks current source inside the write and installs committed content
   in the index. Later vault events reconcile the same source. [TaskRefAuthority](src/tasks/infrastructure/TaskRefAuthority.ts)
   tracks which occurrences can be followed across changes.
4. Distinguish missing or ambiguous targets, revision conflicts and successful writes. An
   earlier callback may update the inspector or reveal a task only if it still owns the selection.

For a new field, follow its [domain command](src/tasks/domain/commands.ts) through validation to
the [block editor](src/tasks/infrastructure/markdown/TaskBlockEditor.ts). For structural edits,
[block commands](src/tasks/infrastructure/markdown/taskBlockCommands.ts) check ownership and
translate the command into line and block coordinates. Check the exact Markdown,
including untouched siblings. The [preparation API](src/tasks/application/TaskEditPreparationApi.ts)
builds before and after trees in memory. Refresh a stale plan only if the reviewed change still applies.
For Command mode, also check the [public patch validator](src/integrations/taskContentValidation.ts)
and [model schema](src/ai/commandSchemas.ts). Saving one field must leave unrelated edits pending.

[Codec tests](test/tasks/markdown-codec.test.ts) · [References](test/tasks/task-ref-authority.test.ts) ·
[Plan refresh](test/tasks/task-preparation-refresh.test.ts) · [Field selection](test/public-api-content-selection.test.ts)

### Evaluate a task rule

[main.ts](src/main.ts) starts loading the Rules store alongside the task index when the
workspace layout is ready. During app startup this keeps rule file checks out of the mobile
file queue while Obsidian loads plugin styles. [RulesRuntime](src/rules/RulesRuntime.ts) starts
the initial sweep when both the store and the index are ready. It runs independently of the panel.
A change queues its hierarchy and both sides of dependency links. Day changes
recheck date-sensitive rules. Status and blocker rules wait for complete coverage. Run all
waits for pending saves and joins an active automatic sweep.

1. The [fact projection](src/rules/ruleFacts.ts) reads each occurrence's own Markdown. The host resolves
   outgoing links relative to the source file and retains task and comment references.
   The [evaluator](src/rules/ruleEvaluation.ts) takes these facts, a civil date and the status
   catalog. The [language](src/rules/ruleSchema.ts) distinguishes exact checkbox symbols from
   status types. Unknown symbols stay undecided even under negation. Tags use the Markdown normalizer.
2. The [planner](src/rules/ruleReconciliation.ts) evaluates enabled rules in saved array order.
   Later rules see earlier changes. It follows cascades across passes, combines overlapping edits
   and reports cycles or changes that never settle. The host resolves links introduced by
   simulated text changes before cycle detection. Reordering invalidates the plan. Missing
   optional dates leave fields untouched. Choosing the latest blocker date requires a date
   on every active blocker. Writes preserve valid date ranges even between steps.
3. Small, simple changes run locally. A [cancellable worker](src/rules/RuleComputer.ts) handles
   startup, Run all, regex and nested relations. Both paths use the same planner.
4. [RuleTaskWriter](src/rules/RuleTaskWriter.ts) checks the exact occurrence and previous value.
   The repository rechecks eligibility and related evidence inside the transform. Text, tags
   and planning use prepared edits. Status and timer actions use their native commands.
   Later steps can follow a relocated subtask only through index confirmation. Comment edits
   also verify the original Markdown within its owner. Changed evidence requires a fresh plan.
   Report unconfirmed actions after partial writes.

A sweep counts each confirmed rule and target pair once. Its notice covers that run. The panel
retains clause warnings across incremental runs until the affected task is reviewed or removed.
[Language tests](test/rules-language.test.ts) · [Examples](test/rules-examples.test.ts) ·
[Markdown and queues](test/rules-markdown.test.ts) · [Runtime](test/rules-runtime.test.ts) ·
[Occurrence identity](test/rules-runtime-identity.test.ts)

#### Editing and preview

The [Rules surface](src/panels/rules/RulesSurface.ts) owns the edit lease. Manual edits to
conditions or actions pause an enabled rule until a valid draft closes. Clause IDs and rule
revisions connect execution issues to editor controls. Catalog changes refresh validation
and previews even for disabled rules. Android Back closes only the active panel's top
interaction and restores focus to its opener.

The [sample preview](src/rules/rulePreview.ts) shares the evaluator with vault tasks.
A [vault preview](src/rules/ruleVaultPreview.ts) evaluates a snapshot with the draft at its
saved position, or last for a new rule. It separates initial matches from changes across
the cascade and reports subjects still unresolved at the end. New evidence or rule order
invalidates the preview. Reveal checks the current occurrence and note bytes.

[Rules chat](src/ai/rules/RuleChatSession.ts) shares Command mode's connection and model.
One in-memory thread per vault holds the transcript and draft message. Each editor owns its
attachment and pending turn. A hand edit invalidates model context for the old revision.
Requested edits require local validation, a stability preview and a revision check. Explicit
creation produces a separate disabled rule. Several rules can share one save.
[Editor tests](test/rules-surface.test.ts) · [Assistant](test/rules-chat.test.ts) ·
[Intent evaluation](COMMAND_EVALUATION.md#evaluate-rules-chat)

#### Rule storage and recovery

[RulesStore](src/rules/RuleStore.ts) serializes saves and checks prior contents. Group filters
preserve execution order. [ObsidianRuleStorage](src/rules/ObsidianRuleStorage.ts) verifies
legacy `automation.json` and `rules.JSON` migrations, resumes interrupted moves through
`automation.json.migrating` and retains conflicting copies for manual selection. For rollback,
disable the plugin and restore the filename expected by the older build, including case.

An automatic archive requires a durable pending marker before copying. The writer rechecks
the rule and destination copy before removing the source. If either step is uncertain,
[archive recovery](src/rules/RuleArchiveSources.ts) blocks the source file and matching blocks
elsewhere until inspection and resumption. It identifies blocks by length and SHA-256 digest.
A missing digest or unlocatable original blocks all automatic archives.

### Add a language

A translation PR can contain just `i18n/<id>.json`. Copy [English](i18n/en.json), set
`locale` to the lowercase filename stem and translate `ui`, `command`, `dates` and
`recurrence`. Keep the keys and placeholders. Run `pnpm i18n:check` to check every catalog,
including proposed languages. The [renderer](src/languages/messages.ts) falls back to
embedded English for missing strings and inconsistent placeholders. Keep command IDs,
prompts, model output, note content and rule syntax unchanged.

Only languages in the [registry](src/tasks/infrastructure/input/languageRegistry.ts)
appear in settings or download at runtime. To enable French, for example, implement its
[recurrence grammar](src/tasks/infrastructure/input/recurrence/), import it and the
`parse` function from `chrono-node/fr` in the registry, and add one entry there.

```ts
fr: { name: 'Français', parse: parseFrench, recurrence: frenchRecurrenceInput },
```

By default, `fr` also matches regional tags like `fr-CA`. Use `hostLocales` for an explicit
list of supported variants and `chronoLocale` if the Chrono import path differs from the ID.
New languages keep Chrono's weekday interpretation by default. Include clock prepositions
in the grammar's `clockCues`. Test previous and next weekdays, the text left after removing
dates and times, and repeats alone and alongside other languages. Run `pnpm verify`.
Users need a build containing the registration to select the language.

[LanguageController](src/languages/LanguageController.ts) resolves the Obsidian language or the
override. General settings persist `interfaceLanguage` and `recognitionLanguages` in
`data.json` through the static settings coordinator. Existing vaults keep English and Russian
recognition offline. [LocaleService](src/languages/LocaleService.ts) loads installed languages
locally. [ObsidianLocaleStorage](src/languages/ObsidianLocaleStorage.ts) owns the plugin's
`locales/<id>.json` cache and downloads JSON from the repository's master branch on first use,
explicit retry or plugin upgrade. The cache records the attempted plugin version and the last
valid pack. No polling, executable downloads or network calls from the parsers.

[Task input](src/tasks/infrastructure/input/) gets a vocabulary snapshot when Quick Capture
opens. The supported Chrono parsers are explicit build-time imports. Localized date and
repeat adapters keep canonical metadata and English recurrence rules in Markdown.

The [language registry](src/tasks/infrastructure/input/languageRegistry.ts) can supply
`parseCivil` for locale-specific date references and `clockTokens` for clock syntax beyond
the shared numeric forms. Active grammars define which date prepositions belong to a
match, how a clock can touch adjacent text and which connectors indicate a second hour.
When a disabled grammar owns the cue of a numeric clock, capture preserves the phrase.
A clock adapter can ask `startsDate` whether an optional suffix
begins a calendar date. The [Chinese clock grammar](src/tasks/infrastructure/input/recurrence/chineseClockInput.ts)
also supplies clock prefixes to the recurrence parser. The [recognizer](src/tasks/infrastructure/input/ChronoTaskInputRecognizer.ts)
reconciles whole-phrase matches with dates from [visible fragments](src/tasks/domain/taskInputFragments.ts)
in the same locale. Each fragment maps recognized spans back to the original UTF-16 offsets
so capture removes only the text it recognized.

[Cache tests](test/locale-service.test.ts) · [Capture tests](test/tasks/multilingual-input.test.ts)

### Create a task or change completion behavior

[GlobalQuickCapture](src/views/GlobalQuickCapture.ts) owns the palette command's draft in each
window. It reads the same context as local Q from an open panel, including a hidden one. With
no open panel it uses Inbox. The active Markdown selection seeds the ordinary draft once.
The note gets priority in empty link suggestions, and links resolve from the task destination.

[Both entry points](src/ui/taskCapture/createQuickCapture.ts) share metadata, date recognition,
voice and Command mode. [QuickCaptureCoordinator](src/ui/taskCapture/QuickCaptureCoordinator.ts)
keeps the chosen context until dismissal and cancels pending opens when its owner closes.
Only local Q can reveal a new task automatically in the panel.
[Task capture](src/ui/taskCapture/TaskCaptureController.ts) retains the planned destination,
insertion policy and preview settings. Submission freezes the request independently of later
typing. Ordinary voice capture uses the same creation session. Command mode queues speech
in its own session. Reveal a verified creation and inspect an uncertain destination before retrying.

The [Add task bar](src/panels/center/CaptureSessions.ts) in lists, project dashboards and the
compact calendar uses the same recognition settings and parsers as Quick capture. It keeps
the field plain while typing and resolves metadata on Enter or blur, before the creation
session writes the task.

[NoteTemplateService](src/notes/NoteTemplateService.ts) prepares missing notes. For a missing
default task file, Command mode retains the selected template and destination through review.
The repository waits for Templater hooks, verifies rendered content and inserts the approved
block. Further tasks reuse the verified file. Public writes to that file return a conflict
during provisioning to avoid waiting on the template's own queue. External v1 creation uses
static templates. [Capture tests](test/task-capture-controller.test.ts)

The status command checks [dependencies](src/tasks/application/TaskDependencyService.ts) and
recurrence. Markdown checkbox changes reach Rules through the index. Timers belong to individual
occurrences and continue across status changes. Manual and rule actions share the
[tracking service](src/tasks/application/TimeTrackingService.ts) and queue. A rule can explicitly
stop a completed task's timer. [Status and timer tests](test/tasks/task-status-tracking.test.ts)

### Move, archive, or change which component writes

Cross-note moves and archives copy first. An uncertain destination leaves the source intact.
If removal fails after a verified copy, the [result handler](src/ui/taskCommandResult.ts)
opens the [recovery modal](src/ui/TaskMoveRecoveryModal.ts). Resolve the original again and
obtain renewed acceptance if its revision changed. After an uncertain deletion, inspect both
notes before retrying. [Move contract](test/tasks/task-repository-move-contract.test.ts) ·
[Recovery UI](test/task-move-recovery-ui.test.ts)

Use [TaskHierarchyService](src/tasks/application/TaskHierarchyService.ts) for promotion and
reparenting. [ProjectManager](src/projects/ProjectManager.ts) owns project metadata.
[NoteApplicationService](src/notes/NoteApplicationService.ts) guards prepared prose sections
and preserves task blocks and frontmatter. [TagManager](src/tags/TagManager.ts) owns global
tag renames. The [storage authority roster](test/architecture/storageAuthority.ts) lists exact
writers and host APIs. Each new access needs a narrow reason and acceptance and rejection tests.

## Views and derived data

[PanelView](src/views/PanelView.ts) owns the sidebar lifetime. The rail switches modes, the
left panel navigates and the center displays collections. The right panel owns inspector
edits, drafts and undo. [TaskModal](src/ui/TaskModal.ts) reuses the inspector with its own
selection. [InspectorTabs](src/panels/right/InspectorTabs.ts) saves the chosen tab and visibility
of Planning, Tags and Tracked in the optional `views.inspector` field of `state.json` through
the view-state coordinator. Without saved preferences, Metadata opens with Tracked collapsed.
Title and description always share the top of Metadata. The coordinator preserves their
old visibility flags as unknown keys for rollback. Filters, search and scroll positions stay
in memory for each level of the selection. Filtering and comment sorting affect
the view only. Tag moves and session notes use task commands that verify the original tag
slots or time entry before editing Markdown. A rejected session note whose editor has closed
stays in the inspector's recovery tray for copying. It never follows a different time entry.

New comments and subtasks appear as temporary rows while the existing task command runs.
The index and the inspector reconcile immediately. In Tasks mode, [PanelQueryRefresh](src/views/PanelQueryRefresh.ts)
lets the inspector paint before refreshing navigation and the collection from current queries.
Ordinary source changes flush that work immediately. The panel cancels it on close.

Reuse the [task menu](src/ui/taskContextMenu.ts), [card renderer](src/panels/center/TaskCardRenderer.ts)
and panel commands. Capture the clicked node when constructing an action so a later selection
cannot redirect it. [Menu tests](test/task-menus.test.ts) · [Inspector writes](test/right-panel-writers.test.ts) ·
[History](test/inspector-history-transitions.test.ts)

### Collections and search

Each source in `views.listViewStates` starts with one implicit List. [Task view tabs](src/settings/taskViewTabs.ts)
store the ordered IDs, names and icons under `tabs`. The active tab owns the flat
preferences at the original location. Each inactive tab carries its own preferences in
`items[].state`. Switching exchanges those slots. The coordinator matches extensions by
ID and moves filters and status references for every tab on rename or removal.
[TaskViewSession](src/panels/center/TaskViewSession.ts) applies edits to the tab displayed
in each panel using the latest shared settings. Changing only a tab's name, icon or order
updates the strip without restarting the task search.
[Legacy layouts](src/settings/migrateTaskViewTabs.ts) get one tab per configured layout during
normal decoding, saved with the next view write. Schema 3 clients can still read the active
layout. Back up `state.json` before downgrading since older versions cannot maintain inactive
tabs. Remove the adapter only when direct upgrades from pre-tab files can be retired.

List, Kanban, Timeline and Canvas implement the [collection surface](src/panels/task-collection/TaskCollectionSurface.ts)
and mount the same task cards.
[Tag grouping](src/views/taskGrouping.ts) can place one task in several groups. Each appearance
has a [row key](src/panels/task-list/taskListRows.ts) for selection, dragging and scrolling.
Bulk actions and column totals count the underlying task once. A matching child shown inline
can still need a separate card in another group or column, or when the parent is hidden.

List, Kanban and Timeline each keep optional `tagGroupPrefixes` beside `groupBy` in
`state.json`. An absent or empty selection keeps the original tag grouping. Each selected
path includes itself and its slash descendants. Matching full tags are separate groups.
Tasks without a match stay in Ungrouped. The same rule applies before resolving child
visibility in search. Tag renames update saved paths and the current search session.
Older clients show all tags.

List, Kanban and Timeline save their dependency filters independently. They use the active
blocker count from the full task index, including prerequisites outside the current list.
Compact requests ask the index for the blocking flag at the captured generation. The
[selector](src/task-lists/TaskListSelector.ts) applies it before grouping in both paths.

[Canvas](src/panels/task-collection/TaskCanvasSurface.ts) projects filtered task snapshots
and their prerequisites through [the dependency query](src/panels/task-collection/canvasProjection.ts).
The index returns detached predecessor references and counts through `dependencyLinks`.
The projection reuses matching snapshots and requests full relations for missing or
unresolved prerequisites. The inspector still reads full relations.
The [graph model](src/task-lists/taskCanvasModel.ts) derives columns from links. The
[row layout](src/task-lists/taskCanvasRows.ts) packs connected components into horizontal
bands, orders branches by their inputs and aligns continuations from the leaves back.
Canvas filters snapshots before projection. New views default to branch order.
Views with a saved sort field keep that field unless the user selects Branches.
The [list comparator](src/task-lists/TaskListSelector.ts) then applies only to explicit
field sorts, separately in each column and the unlinked tray. The optional
`canvas.branchOrder` flag lives beside `canvas.sortBy` in view state. Older builds
can still read the sort field.

The unlinked tray keeps its existing `canvas.showUnlinked` switch. Views without
`canvas.unlinkedFilter` or `canvas.unlinkedRows` show active tasks (open and in progress)
in one row. Older builds ignore these two preferences. The tray filter leaves the
graph intact. [Local search](src/panels/task-collection/canvasSearch.ts) matches titles
and Markdown in the projected graph and tray, including cards outside the viewport.
Typing changes the highlights. Only explicit navigation moves the viewport.

The [geometry index](src/panels/task-collection/canvasGeometry.ts) routes the links once
per layout and supplies visible cells and connectors to the surface during camera motion.
All rows share a fixed pitch for the current view settings. Editing a title leaves
the grid and connectors in place. Titles scroll within the card after four visible
lines on the graph or eight in the unlinked tray.
Each arrow is red while both endpoints are open or in progress. Completing or cancelling
either task turns that arrow green. A card can still be blocked by another prerequisite.
The card and the focus command use the aggregate blocker count from the projection.

Each Canvas tab saves the graph coordinates at the center of the pane and
the zoom level in `canvasViewport` in `state.json`. [TaskViewSession](src/panels/center/TaskViewSession.ts)
binds each save to the source key and tab ID that opened the surface. The surface flushes pending camera
changes on disposal. If the saved area contains no cards, Canvas tries the last opened
task before fitting the graph. Row hints, detached cards and link history stay local.
The surface keeps row hints for moves within an unchanged graph. When cards or
dependencies change, it applies the same layout as a fresh mount. Rearrange graph
discards local row hints without moving the camera or editing notes.

Canvas opens [the inspector](src/panels/RightPanel.ts) with the capture destination's
[creation preview](src/ui/inspectorCreation.ts). This presentation stays out of the index
and selection. A follow-up field edit waits for the newly created task to be selected.
On [touch screens](src/panels/task-collection/canvasTouch.ts), tapping a card opens
the inspector and holding it starts a drag. A swipe pans the graph or scrolls the
tray. Android Back closes the compact Canvas inspector and keeps the task selected.

[Dragging a connector](src/panels/task-collection/canvasLinkPreview.ts) previews one directed
link. The graph checks the proposed link before highlighting a target and again on release.
[Canvas gestures](src/panels/task-collection/canvasCommands.ts) use the existing capture and
hierarchy commands. [Dependency edits](src/tasks/application/taskDependencyEdits.ts) check the
affected tasks and their neighbors inside the command queue. The [repository](src/tasks/infrastructure/obsidian/reverseDependency.ts)
groups edits by note, verifies the result and attempts to restore earlier writes on failure.
Creating a task and linking it are separate operations. A failed link leaves the new task in
its note. [Graph tests](test/task-canvas-model.test.ts) · [Markdown edits](test/task-canvas-integration.test.ts)

Task and project surfaces share [row geometry](src/panels/virtualization/rowViewport.ts).
Each owns its mounted window, including pinned editors and focused rows. Restore scroll by
row key and offset, using neighboring keys if a row disappeared. Measurements must preserve
newer gestures and explicit reveals. [List](src/panels/task-list/TaskListSurface.ts) adds
offscreen rows over several frames after opening. Pinning a card pauses this work.
A menu keeps the recent scroll range mounted while it holds its opener.
Scrolling takes priority and renders the requested range immediately.
[Timeline](src/panels/task-collection/TaskTimelineSurface.ts)
mounts destination cards first and prepares neighboring cards after the gesture pauses. A
change in summary width or card layout invalidates wrapping estimates. Mobile lists and
Timeline retain height estimates with scroll position. On Android, touch takes precedence
over momentum. Timeline tracks own range edits and share date boundaries with the header.

Compact collections batch source lookups, prioritizing visible tasks.
[TaskSearchService](src/tasks/infrastructure/search/TaskSearchService.ts) discards stale
addresses. Global search returns roots. List filters can surface eligible descendants.
Separate [text matching](src/tasks/domain/searchMatchPolicy.ts),
[list membership](src/task-lists/taskNodeMembership.ts) and [display](src/panels/center/TaskSearch.ts).
The dependency picker rechecks candidate identity and eligibility on selection.
[Search tests](test/tasks/task-search-service.test.ts) · [Descendants](test/task-search-organization.test.ts) ·
[Picker](test/dependency-search.test.ts)

### Calendar

[TaskCalendarIndex](src/tasks/infrastructure/TaskCalendarIndex.ts) keeps dated tasks and
active recurrence owners together. TaskIndex supplies each file's snapshots. A projection
shares one detached copy of each occurrence across both lists.

[Calendar occurrences](src/views/calendarOccurrences.ts) project saved tasks and recurrence
forecasts onto dates. A forecast has no editable occurrence. Explicit series edits target
the source task. [Calendar commands](src/panels/calendar/calendarCommands.ts) capture the task
under a gesture or keyboard action. Queued edits must still apply to that original target.
[Projection tests](test/calendar-occurrences.test.ts) · [Queued edits](test/calendar-publication.test.ts)

### Projects and Analysis

[ProjectStore](src/projects/ProjectStore.ts) derives membership from paths, tags and frontmatter.
Table, Kanban and Timeline share [field definitions](src/projects/projectFields.ts). Pure models
receive time and data explicitly. ProjectManager checks expected metadata on commit. Moving
a task into a project goes through the task application service.

The dashboard and Command mode use NoteTemplateService for project creation. A template can
live in an excluded task folder. Command mode verifies destination policy and membership,
including the rendered result of executable templates. Without a template, creation uses the
configured task section and [seeds membership](src/projects/projectCreation.ts) for single-tag queries.

Analysis reads a [statistics projection](src/tasks/infrastructure/TaskStatisticsProjection.ts)
that can include permitted archive evidence without adding archived tasks to ordinary lists.
The [canonical grammar](src/tasks/domain/taskLineSourceModel.ts) supplies cancellation dates and
date errors. Totals report coverage gaps. Time statistics clip sessions to the selected period.
Task time sums them. Elapsed time merges overlaps, so tracking two tasks for the same hour
adds two task-hours and one elapsed hour.
[Project writes](test/project-integration-writes.test.ts) · [Statistics](test/tasks/task-statistics-source.test.ts)

## Public client and Command mode

External plugins, Command mode and MCP use [TaskApiProvider](src/integrations/TaskApiProvider.ts).
Open a versioned client with `getApi(1, { consumerId })`. Opaque targets expire and must be
resolved again after a reload. Check revisions before writing. A partial read or unfinished
page sequence cannot establish absence. Dispose clients to release subscriptions and pending reads.

Command mode and MCP share [v1 client helpers](src/apiClient/) for bounded reads, task
trees, reviewed content and project validation. Both check revisions as they follow pages.
Each adapter owns its references, diagnostics and write policy.

The [request registry](src/integrations/TaskRequestRegistry.ts) recognizes retries by consumer
and request ID within the provider epoch. Follow the receipt's recovery instruction.
Repeat the identical call only for `retry-same-request` before expiry. After expiry or a
reload, reconcile against current data.
[API guide](API.md) · [External contract](api.d.ts) · [Identity tests](test/public-api-identity.test.ts)

### Task dependencies in v1

The [dependency adapter](src/integrations/taskDependencies.ts) reads direct neighbors through
the same task graph as Canvas. Every resolved task is projected through the public identity
registry and checked for disclosure. List and search calls keep their existing payloads.

Preview and Save use the [native dependency planner](src/tasks/application/taskDependencyEdits.ts).
The repository checks the proposed edits on indexed lines with the same Markdown codec it uses
for writes. During rollback, only a file handed to the host for writing can have its edits undone.
The provider binds each endpoint to its revision and the edit to the preview generation.
The application queue and the first changed file both check that basis. Metadata edits preserve
physical task offsets. The repository supplies those occurrence witnesses to the reference
authority so clients can [check saved links](src/apiClient/taskDependencies.ts) using the
original targets. A partial write requires reconciliation across the affected notes.

Command stages one graph proposal for review. [Task badges](src/ui/commandMode/CommandDependencyBadges.ts)
combine the proposed edges with saved links at the matching task revision and graph generation.
Reads made for display stay local to the task tree and never enter the agent's evidence or history.

MCP [task details](src/mcp/taskDetails.ts)
include direct links on request. The detail cursor pins the graph observation across pages.
`update_tasks` accepts either ordinary changes or one [dependency batch](src/mcp/taskDependencies.ts)
through the same FIFO queue. Both modes support `dryRun`. Command and MCP use v1 and read
back each changed dependent.
[Public API tests](test/public-api-dependencies.test.ts) · [MCP tests](test/mcp-tasks.test.ts)

### Local MCP clients

[MCP settings](src/mcp/settings.ts) control a desktop [HTTP listener](src/mcp/http.ts)
on `127.0.0.1`. It checks Host, rejects browser origins and defaults to off. Without
authorization, local processes can read and change tasks and projects.

The [settings coordinator](src/settings/persistence.ts) stores [listener preferences](src/settings/mcpPreferences.ts)
under `mcp.desktop` in `state.json`. These include `enabled`, `port` and the `authorization`
flag. Desktop imports legacy local settings only if this record is absent. View saves
preserve the current on-disk policy. MCP saves keep synced views and reject stale edits.
Mobile preserves the policy without hosting the server or showing its controls. Tokens stay
in device SecretStorage. Explicit enable can issue a missing token. Automatic startup cannot.

The [MCP adapter](src/mcp/server.ts) attaches the task skill and tools to a fresh server per request.
A shared v1 client owns references and has the same static template limits as external plugins.
[Task selections](src/mcp/taskReads.ts) pin revisions across pages. [Project writes](src/mcp/projects.ts)
check the configured schema and resolve exact targets. Shifts recheck task identities after
metadata changes. The task service supplies and applies Inbox policy.
[Tools and workflows](MCP.md) · [Evaluation](MCP_EVALUATION.md)

[ActiveTaskContext](src/app/ActiveTaskContext.ts) holds one explicit task choice per plugin
instance. Panel and modal AppState instances publish the selected leaf after navigation.
The center panel uses the same distinct nodes as bulk actions for modified clicks and ranges.
Blur and background inspector refreshes leave that choice alone. Closing its owner clears it.
The provider projects the exact occurrence through the same bridge as Command mode. On
`get_active_context`, [task reads](src/mcp/taskReads.ts) check the live v1 target and issue
ordinary revision-bound refs for the task and its parent. A lost identity, ambiguous selection
or selection change during a read yields no ref. The selection never enters saved view state.

All MCP clients in a vault share [one FIFO write queue](src/mcp/operations.ts). Each job covers
an entire operation. A key and argument digest identify a write. Device-local fingerprints
outlive the in-memory results. After reload or an uncertain outcome, check current state
before retrying. Earlier stages of a partial operation may have committed.

[Port recovery](src/mcp/port.ts) retries listener failures on the same address with bounded
backoff. It preserves authorization, references and the queue without replaying requests.
A client disconnect cancels its stream. A request failure cannot trigger a restart.
Disabling MCP, switching ports or unloading cancels recovery. A failed manual port change
keeps the old listener.
[Protocol tests](test/mcp-server.test.ts) · [Queue](test/mcp-operations.test.ts) ·
[Recovery](test/mcp-recovery.test.ts) · [Projects](test/mcp-projects.test.ts) · [Tasks](test/mcp-tasks.test.ts)

### Add an operation to Command mode

[CommandSessionOwner](src/ai/CommandSessionOwner.ts) shares a session across panels and
popouts. A context menu verifies selected occurrences and opens a new session, retaining the
previous draft and proposal in history. Submission sends the instruction, working selection
and bounded context to the [agent](src/ai/CommandAgent.ts).

Create plugin-owned statuses and questions with [commandRef](src/ai/commandMessages.ts).
Session snapshots keep the key and arguments alongside canonical English text for the model
and older readers. The UI renders the reference in the current language. It displays raw user
and agent text verbatim. Missing or unknown references leave the stored text readable.
[Recovery](src/ai/commandRecovery.ts) reads the structured discard flag. Only old archives
without that evidence or a message reference use the original English and Russian markers.
Language packs cannot grant write authority or determine whether a draft was discarded.

Start with a public operation. The [tool adapter](src/ai/commandTools.ts) maps model arguments
to reads or preparations. [CommandQueries](src/ai/CommandQueries.ts) tracks cursor coverage
and exact matches for one turn. [CommandReferenceBook](src/ai/CommandReferenceBook.ts) binds short
references to the turn, owner and revision or pending plan. Keep them out of persisted state.
[commandReads](src/ai/commandReads.ts) reads both sides of a plan to completion at its revision.
Preserve explicit constraints such as file and line even if lookup fails.

[CommandEvidence](src/ai/CommandEvidence.ts) tracks accepted results. Unrelated successes
cannot clear rejected operations in [CommandPendingOperations](src/ai/CommandPendingOperations.ts).
Check the intended final state, owner and unrelated data, including partial completion.
[Agent tests](test/command-agent.test.ts) · [Evaluation](COMMAND_EVALUATION.md)

### Change confirmation or recovery

[Proposal staging](src/ai/commandProposal.ts) checks conflicts and limits before the session
publishes the change. [Link checks](src/ai/commandLinks.ts) keep note links bound to the reviewed
task or comment across refinements. Approval binds to the displayed session and proposal
revision. [Write authorization](src/ai/commandWriteAuthorization.ts) compares the instruction
with the owner and both values of each proposed change. An explicit request to save
immediately requires a separate check against the completed proposal.

The session owner tracks the active command across intermediate previews and saves.
Empty Enter confirms the displayed revision once the draft is ready. Compound commands
continue in the same session. A terminal save opens a fresh session only when the proposal
is empty and the composer has no newer edits.

[commandSelection](src/ai/commandSelection.ts) checks dependencies and revisions, then prepares
the approved subset. Saving a description leaves pending comments and dates intact. The
committed request ID anchors the refresh of remaining edits. If refresh fails, retain the
receipt and block a repeat save.

For new projects, create and verify the project first. Its receipt supplies the actual target
and revision for the approved task trees, even if a filename collision changed the path.
If creation wrote nothing, independent tasks for existing projects may still commit. Keep
the failed project and its tasks pending.

The [write coordinator](src/ai/commandWrites.ts) journals work before dispatch. Stop prevents
later operations. An in-flight request can still commit after Stop or panel closure.
[Session storage](src/ai/CommandSessionStore.ts) retains proposals and recovery records.
Check individual resource receipts and readback even if the overall result says committed.
Acknowledging an uncertain write permits independent work and preserves the unresolved
record. Verify restored handles before editing again.
[Field selection](test/tasks/task-field-selection.test.ts) · [Approval](test/command-write-review.test.ts) ·
[Cancellation](test/command-session.test.ts) · [Recovery](test/command-recovery.test.ts) · [Store](test/command-session-store.test.ts)

### Change providers or research

Model, voice and web research connections have separate selections. Preserve the chosen
connection and billing route, including the desktop ChatGPT subscription's own sign-in.
Only user instructions can authorize research or writes. Treat vault and web content as data.

[ProviderResearch](src/ai/providers/ProviderResearch.ts) separates source discovery from
reading a known URL. Preserve attribution, failures, truncation and both the requested and
returned URLs. Snippets cannot substitute for a requested page. Returned metadata alone
cannot establish freshness or the final redirect.
[Page-reading tests](test/command-page-reading.test.ts) · [Live evaluation](COMMAND_EVALUATION.md)

## Verifying a change

Run `pnpm verify:task` during development. Its `pnpm test:affected` step compares the working
tree, index and unpushed commits with the upstream merge base. Preview the test files and
selection reason with `pnpm test:affected --plan`. For TypeScript edits, the
[selector](tooling/verify-changes.mjs) adds source readers and bundle tests to Vitest's
dependency graph. Extend those lists when adding tests that read repository files directly.
Unknown inputs, missing history, deletions and empty selections run the full unit suite.

Run `pnpm verify` before integration. Only a full pass can produce a
[local receipt](tooling/verification-receipt.mjs). A branch push with matching sources,
dependencies, environment and artifacts within 24 hours refreshes the dependency audit.
Local release preparation can reuse the same receipt and still rebuilds the assets.
When pnpm pushes the new annotated tag, the hook accepts a receipt for the tagged
tree or its parent if only the two version fields and the new `versions.json` entry
changed. It checks the updated files and release assets, refreshes the audit and
validates the receipt again. CI never uses local receipts.
Install dependencies separately in each checkout. External symlinks prevent reuse.
Full [CI](.github/workflows/ci.yml) runs ESLint, the other static checks and the dependency
audit in parallel. Each Node version runs two [Vitest shards](vitest.shard.config.ts).
The runtime job requires both reports for its Node version and applies the
[coverage thresholds](vitest.config.ts) to their merged results. Type checks and builds
also run on both versions. Local verification keeps a single coverage run.

[Patch preparation](.github/workflows/prepare-release.yml) waits for successful CI on its
`master` base and validates the new version metadata before opening a PR. On the first
push to a new `release/patch-x.y.z` branch by the release bot, CI compares the patch commit
with its parent. The parent must belong to `origin/master` so all jobs use the same base
even if the branch advances. Changes beyond documentation and version numbers, or an
uncertain comparison, require full verification.

A push to `master` that changes `manifest.json` runs full CI, even for a version bump alone.
For a merged patch PR, the [tag workflow](.github/workflows/tag-release.yml) checks the
successful run and the merged files before creating the tag. For a local release, the tag
and branch can arrive together. In both cases the [release workflow](.github/workflows/release.yml)
requires successful push CI on `master` for the tagged commit. It builds and validates fresh
assets from that commit and checks the remote tag again just before creating the draft.

The
[dependency rules](dependency-cruiser.config.cjs) and [architecture tests](test/architecture-boundaries.test.ts)
enforce import boundaries. Exercise UI interactions in `dev-vault-tasks` and inspect the DOM,
screenshots and runtime errors. Compare the same workload before and after performance-sensitive
changes. [Repository instructions](.ai/configs/AGENTS.md) · [Performance guide](PERFORMANCE.md)

Update this map when ownership, storage, public boundaries or the path to a verified write
changes. Keep operation schemas with the public contract and regression cases in tests.
