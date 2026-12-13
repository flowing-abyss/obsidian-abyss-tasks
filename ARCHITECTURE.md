# Architecture

Abyss Tasks presents the same vault tasks in a sidebar, calendar, project views, and Analysis.
Markdown holds the authored data. The plugin indexes it for reads and routes changes through
application commands. Start with the flow below when a change crosses a view, the task model,
or storage. The section for each workflow points to the tests that exercise its boundaries.

## From a note to the screen and back

```mermaid
flowchart LR
  Vault[Vault Markdown] -->|source and metadata events| Index[TaskIndex]
  Index -->|snapshots| View[Panel or inspector]
  View -->|task command| Service[TaskApplicationService]
  Agent[Command mode] -->|versioned client| API[TaskApiProvider]
  MCP[Local MCP] -->|versioned client| API
  API -->|task operations| Service
  Service -->|repository port| Repo[ObsidianTaskRepository]
  Repo -->|guarded write| Vault
  Repo -->|committed content| Index
```

[main.ts](src/main.ts) is the Obsidian entry point. It builds the task index, repository,
application service, and shared search service. It supplies capabilities to the views and
releases plugin-owned services on unload. A new view receives the existing service through the
[internal task API](src/tasks/index.ts).

- The [domain](src/tasks/domain/) owns task references, commands, status, dates, recurrence,
  and the meaning of a change. The [application layer](src/tasks/application/) resolves targets,
  applies those rules, and returns structured outcomes through its ports.
- [Infrastructure](src/tasks/infrastructure/) implements the ports. The Markdown codec reads task
  blocks, the block editor changes their source, and the Obsidian repository coordinates writes.
  New task syntax belongs at this boundary. Some established views still consume the
  [legacy parser](src/parser/), which can reuse the canonical codec.
- Presentation reads snapshots and translates interactions into commands. External plugins
  and Command mode use a separate, versioned client described [below](#public-client-and-command-mode).

## Where state lives

| Data                                                         | Durable source or current owner                                                                                                   |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Task hierarchy, fields, comments, dependencies, time entries | Vault Markdown. The index, search results, forecasts, and totals can be rebuilt.                                                  |
| Project membership and properties                            | Project notes and configured membership rules. Each panel's ProjectStore derives its project list and statistics.                 |
| Configuration and saved views                                | Static preferences in `data.json` and versioned view preferences in `state.json`. Both contribute to the runtime settings object. |
| Rule definitions, groups and confirmed run counts            | The plugin directory’s versioned `rules.json`, owned by RulesStore.                                                               |
| Current navigation, selection, inspector drafts and undo     | The view's AppState and interaction controllers. Their lifetime is the open view.                                                 |
| Command conversations, proposals, write journal              | Session files in the plugin directory, managed by CommandSessionStore. They survive reopening.                                    |
| Credentials                                                  | Obsidian SecretStorage. Settings hold provider choices and secret bindings.                                                       |

### Change a setting or a saved view

First decide who must remember the value. A project field definition belongs to static
configuration, its column visibility belongs to saved view state, and the cell being edited
belongs to the current interaction. Classify a new persisted key in the
[settings ownership roster](test/architecture/settingsOwnership.ts) and route it through the
[settings coordinator](src/settings/persistence.ts). Changing the configured checkbox statuses also
updates the status catalog, the UI registry, and the index's interpretation of those symbols.

The coordinator preserves unknown persisted fields. When migrating saved views, it verifies
the new envelope before cleaning up the legacy values. If the stored view state is unreadable
or newer than the supported schema, the plugin uses temporary defaults and suspends writes
to that state. Schema 3 adds file exclusions to saved task lists. A view-state save upgrades schema 1
or 2 and verifies the new file before updating the marker in static settings. An older version
can still save static settings while schema 3 view preferences are suspended. Static and view-state
saves can fail separately. Exercise the actual coordinator with older data, an unknown extension,
and a failed write.
[Persistence tests](test/settings-persistence.test.ts) · [Status settings tests](test/settings-tab-statuses.test.ts)

## Task changes

### Edit a task after the note has changed

1. [TaskIndex](src/tasks/infrastructure/TaskIndex.ts) parses accepted source with the
   [Markdown codec](src/tasks/infrastructure/markdown/TaskMarkdownCodec.ts). List-item metadata
   helps discovery. Authored tasks can still exist when the host cache omits them. Queries
   return detached snapshots within the current source policy.
2. The view captures the chosen occurrence, including the parent chain for a subtask.
   [TaskApplicationService](src/tasks/application/TaskApplicationService.ts) resolves that
   reference, validates the command, and delegates the write to the repository. A title,
   checkbox position, or search result can help a person find a task. None uniquely identifies
   an identically named sibling after an edit.
3. [ObsidianTaskRepository](src/tasks/infrastructure/obsidian/ObsidianTaskRepository.ts) checks the
   write against current source and serializes mutations per file. After committing, it installs
   the resulting content in the index. Subsequent Obsidian events reconcile the note through
   the same source model. [TaskRefAuthority](src/tasks/infrastructure/TaskRefAuthority.ts)
   tracks which occurrences can be followed across accepted changes.
4. The initiating view handles the outcome. A missing or ambiguous target, a revision conflict,
   and a successful write require different feedback. A later selection belongs to the user.
   An earlier write may complete, but its callback must still prove ownership before updating
   the inspector or revealing a task.

For a new editable field, follow the command from its [domain definition](src/tasks/domain/commands.ts)
through application validation to the [block editor](src/tasks/infrastructure/markdown/TaskBlockEditor.ts).
Check the exact Markdown after editing a nested task, including untouched sibling content.
For a staged edit, the [preparation API](src/tasks/application/TaskEditPreparationApi.ts)
produces the before/after tree in memory. An intervening source change can invalidate a plan.
Refreshing it requires proof that the reviewed edit still applies.
[Codec tests](test/tasks/markdown-codec.test.ts) · [Reference tests](test/tasks/task-ref-authority.test.ts) · [Plan refresh tests](test/tasks/task-preparation-refresh.test.ts)

If Command mode should edit that field, also follow the [public patch validator](src/integrations/taskContentValidation.ts)
and the [model-facing schema](src/ai/commandSchemas.ts). Each controls which fields its callers
can send. A field that saves from the inspector can still be rejected at either boundary.
Test selecting it from a larger proposal and confirm that the other fields remain pending.
[Public field-selection tests](test/public-api-content-selection.test.ts)

### Evaluate a task rule

The [rule language](src/rules/ruleSchema.ts) defines the conditions, related-task groups and
ordered actions that an author can combine. An exact status uses the checkbox symbol. Status type
matches all configured statuses of that type. An unconfigured checkbox leaves a status comparison
undecided, including under negation. A dry run counts unresolved comparisons that have a specific
issue to report, such as a missing blocker ID. Tag predicates and actions use the Markdown tag
normalizer, so an input such as `work` is saved as `#work`. [Projection](src/rules/ruleFacts.ts) reads each
occurrence's own Markdown fields and resolves outgoing note links through a caller-supplied
resolver. Separate host maps retain the source-bound task and comment references.
The [evaluator](src/rules/ruleEvaluation.ts) accepts these facts, a civil date and the
configured statuses. It returns matching evidence, skipped actions and proposed changes
with their original and requested values. Preview and reconciliation can apply those
changes to a copy of the facts. Regex and nested relation conditions run in a cancellable worker.
Within one projected state, repeated relation paths share the matched occurrence and its text evidence.
When simulated text changes introduce note links, the planner asks the host to resolve those
destinations from their source files before checking for cycles.
[Language tests](test/rules-language.test.ts) · [Examples](test/rules-examples.test.ts)

[RuleTaskWriter](src/rules/RuleTaskWriter.ts) resolves the exact occurrence and compares its current field with the evaluator's before value. Text, tag and planning edits use a one-shot prepared Markdown edit. The repository checks the rule and its related observations inside the file transform. Status uses the strict status command for dependency and recurrence checks. Conditional timer starts and stops share the manual tracking queue. Each matched occurrence can start its own timer. A stop closes only that occurrence's entries. Before archiving, the writer awaits a durable pending marker. It retains that marker if the copy or removal is uncertain. Source removal checks the rule again and requires the destination copy to remain current. [Markdown and queue tests](test/rules-markdown.test.ts)

[RulesRuntime](src/rules/RulesRuntime.ts) waits for the initial task scan and reads enabled rules in
their `rules.json` array order. The [planner](src/rules/ruleReconciliation.ts) evaluates each
rule against the preceding rule’s projected results. It folds overlapping field assignments and
individual tag changes before issuing native commands. A later rule can read an intermediate value.
If a later rule enables an earlier one, the planner follows that field through subsequent passes
before it selects the surviving native change. Rules that re-arm one another or keep changing a field
produce an issue. A move invalidates plans made under the previous active order.
For a cycle of conditional assignments within one pass, the planner marks each action in the cycle.
When a rule moves both ends of a date range, it computes the dates in the author's order.
If writing the first date would temporarily put the start after the due date, the writer receives
the other date first.

An accepted edit queues its hierarchy and both sides of its dependency links. Updating a parent’s
due date can therefore change a child’s due date and the dates of tasks blocked by that child.
Startup catch-up and Run all send batches to a dedicated worker. Small edits with simple conditions
use the same planner locally. A day change rechecks rules that use today. Status and blocker rules
wait for a complete vault read and run again when an unread source becomes available.
Date actions wait for a usable source. An active dependent needs a due date on every active
blocker before the rule can choose the latest one. A missing optional date leaves the destination
untouched. Broken dependency references and out-of-range offsets identify the affected clause.

The runtime checks eligibility and source evidence inside each write. Before the first action it
captures the source and target occurrences for the whole plan. If a multiline replacement moves a
subtask, later actions follow the index’s confirmation of that same subtask at its new position.
Comment replacements also verify the original comment Markdown within its owner. A repeated index
notification can continue the same rule once the writer confirms its accepted contents. Changes to the
evidence require a fresh plan. If an external edit interrupts a rule after its first write,
the runtime reports any remaining actions it could not confirm. Run all waits for pending rule saves
and joins an active automatic sweep. Their shared occurrence witnesses count each confirmed rule/target pair once.
When the sweep finishes, confirmed Markdown writes produce one Obsidian notice. It names one task
and its confirmed results, counts the other affected tasks, and shows a storage or rule error when
one occurred. A cascade within one parent uses the parent’s title and identifies the task whose
results are shown.
The runtime captures titles from indexed tasks before writing, including tasks removed by an archive.
The notice works with the Rules panel closed.
The panel keeps clause warnings for untouched tasks across incremental runs. Reviewing a task
replaces its warnings, and removing the task clears them. The notice covers only the current run.
[Runtime tests](test/rules-runtime.test.ts) · [Occurrence identity tests](test/rules-runtime-identity.test.ts)

The [vault preview](src/rules/ruleVaultPreview.ts) takes its own snapshot and evaluates the draft
at its saved position among enabled rules. A new draft runs last. The result lists matches at the
draft’s first turn and the targets its actions would change across the cascade. The unresolved
count reflects subjects that still need attention after the forecast. The editor can subscribe with every rule
disabled. Changes to the evidence or rule order invalidate a preview in progress. Opening a result
checks the indexed occurrence and current note bytes before revealing its source line.
The dry run excludes dates that would invert a task's range before forecasting dependent actions.
It drops the date warning if a later pass can apply the change.

[RulesStore](src/rules/RuleStore.ts) serializes writes to `rules.json` and checks the previous contents.
On upgrade, the adapter normalizes an existing `rules.JSON` directory entry through the recovery
file before reading it as `rules.json`. Conflicting copies are kept for manual selection. An older
build on a case-sensitive filesystem needs the previous spelling restored.
For the original filename, the adapter copies the original bytes from `automation.json`, verifies both files and
moves the old source through `automation.json.migrating` into the vault trash. A restart can finish
an interrupted move. Conflicting versions stay available for recovery. To return to an older build,
disable the plugin and rename the current `rules.json` to `automation.json`.
Moving a rule changes its position in that array. The list and card layouts show this
same order, including when a group filter is active. Moving an action or condition reorders
siblings within its block. The store removes groups without members on load and after rule edits.
Creating a group and assigning its first rule share one save. Each rule owns its optional Lucide
icon and defaults to `workflow`. On read, a legacy group icon moves onto each member that has no
icon of its own. The next store write persists those choices and removes the old group field.
A manually edited enabled rule pauses while its conditions or actions change. Closing a valid
draft resumes it. A pending archive
records the source, destination, operation token, and the length and
SHA-256 digest of the accepted task block. Until the user inspects the copy and resumes the rule,
automatic archives hold the source file and matching blocks at other paths. Other sources can
proceed when the original block is identifiable. An older marker without a digest, or a block
that can no longer be found, holds all automatic archives until inspection.

The [Rules surface](src/panels/rules/RulesSurface.ts) owns the list, open editor and its edit lease.
Android Back dismisses a rule picker or validation message only when it is the active panel’s top
interaction. Closing it returns focus to the control that opened it. A warning on a library row
opens that rule at the affected clause. The planner and writer attach clause IDs to execution
issues, and the runtime tracks the rule revision that produced them. The editor combines these
with draft validation at the corresponding controls. Only invalid draft inputs receive
`aria-invalid`. The dry run routes draft diagnostics to the same controls even while its task list
is collapsed. Changing the task status catalog refreshes validation and previews in an open editor,
including disabled rules. Vault and storage issues use the header.
The right pane builds one synthetic task family from the draft and previews it with the same
[evaluator](src/rules/rulePreview.ts) used for vault tasks. It highlights matching conditions in the
original sample and shows changed text on either side. [Rules chat](src/ai/rules/RuleChatSession.ts) uses the connection and model
selected for Command Mode. One in-memory thread per vault holds the transcript and unsent message
across rule changes and panel switches. Each editor owns its attachment and its pending turn.
Before each turn the editor reads its attached rule and revision. A hand edit invalidates earlier
model dialogue about that revision and leaves the visible transcript intact. Removing the
attachment clears the model's previous context. New session clears the thread.
The assistant can answer questions and look up the vault's status symbols and supported actions.
Read-only answers use `reply`, and the chat can retry a plain-text response once within the same
six-step turn.
A requested edit runs local validation and a stability preview before it commits to the checked
revision. An explicit creation starts a separate disabled rule even when an editor is attached.
The assistant can check several requested rules together and save them in one store write.
The shipped [Russian message catalog](src/ai/commandMessages.ru.json) uses the same lazy
UTF-8 decoder as the embedded workers. Command Mode reads it for Russian text or when it resolves
a translated entry from earlier chat history.
[Editor tests](test/rules-surface.test.ts) · [Assistant tests](test/rules-chat.test.ts) · [Intent evaluation](COMMAND_EVALUATION.md#evaluate-rules-chat)

### Create a task or change completion behavior

Capture asks the application to plan a destination, such as the configured task file or today's
note. The retained creation session carries the destination, insertion policy, and settings
used for the preview. Submitting freezes that request independently of later typing.
With Continuous voice enabled, ordinary Q submits one transcript through this creation session
and closes after a successful write. In Command Mode, speech goes to the command queue and
the listening surface resumes after a save starts a fresh session.
[NoteTemplateService](src/notes/NoteTemplateService.ts) prepares a required note at execution.
For Command Mode captures to a missing default task file, the preview retains the configured
template and destination. Saving runs the configured executable template through Templater.
The task repository verifies the new file and its content after Templater finishes its hooks,
then inserts the reviewed task block. Other tasks from the proposal reuse the file after
verifying the first write. During template provisioning, public API writes to that file return
a conflict so a template can finish without waiting on its own write queue. The public task
API keeps static provisioning.
After creation, the view can reveal the accepted task. If the write outcome is unknown, the
user needs to inspect the destination before retrying.
[Capture controller](src/ui/taskCapture/TaskCaptureController.ts) · [Capture tests](test/task-capture-controller.test.ts)

The status command checks dependencies and applies the configured recurrence behavior. A checkbox
edit in Markdown reaches the Rules engine through the task index. Each running timer belongs to
its task occurrence and continues across status changes. Manual tracking and the Rules actions
**Start timer** and **Stop timer** share the same tracking service. A rule can stop a task’s timer
when it enters any completed status. The activity rail lists concurrent timers across dates and
can pause them individually.
[Dependency service](src/tasks/application/TaskDependencyService.ts) · [Status and timer tests](test/tasks/task-status-tracking.test.ts)

### Move, archive, or change which component writes

Moves and archives across notes write the destination before removing the source. An unknown
destination outcome leaves the source untouched. If the destination is confirmed and source
removal fails, the [move result handler](src/ui/taskCommandResult.ts) opens recovery. The
[recovery modal](src/ui/TaskMoveRecoveryModal.ts) resolves the original task before offering to
delete it. If its revision changed, removal needs renewed user acceptance. If the recovery
delete has an unknown outcome, the user must inspect both notes before retrying.
[Repository move contract](test/tasks/task-repository-move-contract.test.ts) · [Recovery UI tests](test/task-move-recovery-ui.test.ts)

Use [TaskHierarchyService](src/tasks/application/TaskHierarchyService.ts) for reparenting and
promotion. For other text writes, follow the owner of that part of the file. ProjectManager owns
project metadata, NoteApplicationService guards prepared prose sections and preserves task blocks
and frontmatter, NoteTemplateService handles note creation, and TagManager owns global tag renames.
The [storage authority roster](test/architecture/storageAuthority.ts) names each authorized
writer and host API. A new acquisition needs a narrowly scoped reason and tests for both
acceptance and rejection.

## Views and derived data

[PanelView](src/views/PanelView.ts) owns the sidebar and its lifetime. The rail switches modes,
the left panel handles navigation, and the center hosts task collections, calendar, projects,
search, and Analysis. The right panel owns inspector edits, drafts, and undo.
[TaskModal](src/ui/TaskModal.ts) reuses that inspector with its own selection. Reuse the
[task menu](src/ui/taskContextMenu.ts), card renderer, and panel commands when exposing an
existing action on another surface. Capture the clicked node when constructing the action.
Opening a menu on one task must still target that task if the inspector selection later changes.
[Menu tests](test/task-menus.test.ts) · [Inspector writer tests](test/right-panel-writers.test.ts) · [Inspector history tests](test/inspector-history-transitions.test.ts)

**Collections and search.** List, Kanban, and Timeline share the task list surface and card
interactions. Logical rows own order and selection. [Tag grouping](src/views/taskGrouping.ts)
places a task in each distinct tag group in the selected sort order. Inside a single tag list,
only tasks with no other tags appear under the selected tag. Sorting those groups by tag
compares the tags that differ between tasks. In a text-filtered list, a parent card can
show matching children inline for a shared tag. A child keeps its own card under other
tags, in a different Kanban column or when the timeline hides the parent. Each occurrence has its own
[row key](src/panels/task-list/taskListRows.ts) for scrolling and selection. Switching views
preserves matching groups. A Kanban drag carries the row key so only a selected card can move
the selection. Bulk actions and Kanban column totals count the underlying task once.
The timeline breaks date ties by source path and line. Each view mounts full cards around the
viewport. Timeline uses the same task cards and calendar tracks during scrolling and at rest.
Vertical wheel steps of half a screen or more mount the destination window in the input handler.
When the scrollbar jumps at least four screens, Timeline also mounts a compact destination window
before paint. After the gesture pauses, small batches prepare neighboring cards. Overlapping Timeline windows keep
recently visited cards within the row budget so a reversal can reuse them. When compact Timeline
cards finish measuring, a newer scrollbar move keeps its position if the visible anchor still maps
to the same native coordinate. Explicit reveals and pinned editors retain their scroll corrections.
The task and project timelines paint the grid from the same date boundaries as the header.
Mobile task lists and task timelines estimate unseen row heights from settled cards and retain
the estimate with the scroll position. The center panel remembers the 32 most recently closed
task collection views. A saved position contains the row key, intra-row offset, adjacent keys
and scroll coordinate. Live updates can still use the full previous row order to find a survivor.
Timeline measures wrapping at the width of the task
summary and recalibrates when that width or the card layout changes. On Android the task list
and Timeline publish the destination cards with each vertical swipe and commit the final finger
position on release. A new touch stops the remaining momentum. Calendar tracks keep their
range-edit gestures.
Compact collections batch exact-source lookups and prioritize tasks in the viewport. The search service
discards stale addresses. [TaskSearchService](src/tasks/infrastructure/search/TaskSearchService.ts)

Task and project views share the row geometry for their vertical windows. Each scrolling
surface owns its mounted rows, including any focused or pinned row. The inspector's dependency
picker loads visible candidates before filling the surrounding window during scrolling. Selecting
a loaded option rechecks its identity and eligibility against the current search session.
[Row geometry](src/panels/virtualization/rowViewport.ts) · [Dependency picker tests](test/dependency-search.test.ts)

Change text matching in [searchMatchPolicy](src/tasks/domain/searchMatchPolicy.ts), list membership
in [taskNodeMembership](src/task-lists/taskNodeMembership.ts), and display in the
[search surface](src/panels/center/TaskSearch.ts). Global search returns roots. A task-list
filter can surface an eligible descendant. Preserve that distinction when changing results.
[Search service tests](test/tasks/task-search-service.test.ts) · [Descendant selection tests](test/task-search-organization.test.ts)

**Calendar.** [Calendar occurrences](src/views/calendarOccurrences.ts) project saved tasks and
recurrence forecasts onto dates. A forecast has no editable occurrence of its own. Explicit
series edits target the source task. A drag or keyboard edit captures the task under the
gesture and goes through [calendar commands](src/panels/calendar/calendarCommands.ts).
Queued edits require proof that they still apply to the original target.
[Projection tests](test/calendar-occurrences.test.ts) · [Queued edit after an unverified write](test/calendar-publication.test.ts)

**Projects and Analysis.** [ProjectStore](src/projects/ProjectStore.ts) derives membership from
paths, tags, and frontmatter. Table, Kanban, and Timeline share field definitions and model logic.
[ProjectManager](src/projects/ProjectManager.ts) checks expected metadata when committing a field
edit. Moving a task into a project uses the task application service. Pure project models take
explicit time and data. Analysis consumes a separate [statistics projection](src/tasks/infrastructure/TaskStatisticsProjection.ts)
that can include permitted archive evidence without introducing archived tasks into ordinary
lists. The projection reads cancellation dates and date errors from each physical task line
using the [canonical Markdown grammar](src/tasks/domain/taskLineSourceModel.ts). It reports gaps
in coverage alongside totals. Time statistics clip each session to the selected period.
Task time sums those clipped sessions. Elapsed tracked time merges overlapping intervals so
an hour spent tracking two tasks contributes one elapsed hour and two task-hours.
[Project write tests](test/project-integration-writes.test.ts) · [Statistics source tests](test/tasks/task-statistics-source.test.ts)

When a project is created from the dashboard or Command mode, NoteTemplateService reads the
project template selected in settings, including a template stored in an ignored task folder.
Command mode checks the destination against task-source policy and the project membership query.
For an executable template, it checks the rendered note after Templater finishes. A template-free
project gets the configured task section and, for a single-tag membership query, that tag.
External v1 clients keep the static template and indexed-source checks described in the API guide.

## Public client and Command mode

External plugins open a versioned client with `getApi(1, { consumerId })`. Command mode uses the
same [provider](src/integrations/TaskApiProvider.ts) for task, project, and note operations.
Clients receive opaque targets and revisions. Targets can expire and must be resolved again
after a provider reload. Disposing the client releases subscriptions and pending reads. Source
coverage matters. A lookup with incomplete coverage or more pages to read cannot establish absence.
[API guide](API.md) · [External contract](api.d.ts) · [Identity tests](test/public-api-identity.test.ts)

### Local MCP clients

On desktop, [MCP settings](src/mcp/settings.ts) follow the provider controls in Command mode.
The server is off by default. Enabling it binds a single [HTTP listener](src/mcp/http.ts) to
`127.0.0.1` on the selected port. It accepts native clients with an exact Host and rejects browser
origins. Without authorization, local processes can read and change tasks and projects. Optional
Bearer authorization stores a generated key in Obsidian SecretStorage. Config copies for Codex
and Claude Code include that key when enabled. Listener preferences and write fingerprints use
vault-local device storage. Neither belongs to the synced settings or the API contract.

While MCP is enabled, [the configured port](src/mcp/port.ts) owns one HTTP listener.
An unexpected close, listener error or unavailable port at startup schedules a retry on
the same loopback address. Each bind has a ten-second deadline. Retries start after one
second and double up to a minute. A minute of stable operation resets the delay on the
next failure. A healthy listener has no polling timer. Disabling MCP, switching ports
or unloading the plugin cancels pending recovery. A failed manual port change keeps
the existing listener. A disconnected request cancels its response stream.

Recovery replaces only the socket. The existing handler keeps its authorization,
references and write queue. Reconnecting never replays requests. A failure in a
single request does not trigger a restart.

[The official MCP server](src/mcp/server.ts) publishes seven tools and a task management skill.
Each request gets a fresh protocol server. A shared client acquired through `getApi(1)` owns
read references, including comment handles. Tasks and projects use the same public v1 capabilities
as external consumers, including the restriction to static templates. The adapter checks the
current project schema and resolves exact task targets before writing. A collected selection
pins revisions across pages. Project shifts have an explicit scope. The server verifies identities
again after editing project frontmatter and before changing any task dates.

Inbox searches expose the provider's current `creationPolicy.inbox` as `inboxPolicy`.
The task service applies tag rules. MCP previews show the planned tags and successful
updates return the tags from the retained task snapshots.

All MCP writers share [one FIFO](src/mcp/operations.ts). It orders complete operations across
connections. A key and argument digest identify a logical write. Only counts and outcome codes
for the last 64 writes can be replayed from memory. The device keeps up to 256 fingerprints
with receipt counts and the last request ID. Settled entries expire after a day. Pending and
unknown outcomes are retained to guard against duplicate writes. After a reload, a recognized repeat requires
a read to reconcile the outcome. A partial write can leave earlier stages committed. The
queue never rolls those back or automatically repeats an uncertain mutation. On shutdown the
listener closes, pending work is cancelled and server-owned clients are released.

[Protocol tests](test/mcp-server.test.ts) · [Queue tests](test/mcp-operations.test.ts) ·
[Project tests](test/mcp-projects.test.ts) · [Task tests](test/mcp-tasks.test.ts)

### Add an operation to Command mode

[CommandSessionOwner](src/ai/CommandSessionOwner.ts) coordinates the session shared by panels
and popouts. Adding tasks from a context menu verifies the selected occurrences against current
source and opens one new session with that selection. The transition keeps the previous draft
and its pending proposal in history. Opening the composer does not submit a turn. When the user submits, the
[agent](src/ai/CommandAgent.ts) receives the instruction, working selection, and bounded
session context.

Start with the existing public operation. The [tool adapter](src/ai/commandTools.ts) translates
model arguments into reads or preparations. [CommandReferenceBook](src/ai/CommandReferenceBook.ts)
binds the model's short edit references to this turn, their owner, and the saved revision or
pending plan. When adding an edit, keep those references out of persisted state.
[commandReads](src/ai/commandReads.ts) reads both sides of the prepared plan to completion at
the plan revision before staging. A first page alone can omit children or comments from review.

If the user specified a file and line and lookup fails, dropping the
line and editing a similarly named task is unsafe. An incomplete result calls for a narrower
read. A complete result with no match can support a clarification.

A successful tool call proves only what that operation did. [CommandEvidence](src/ai/CommandEvidence.ts)
tracks accepted results within the turn. [CommandPendingOperations](src/ai/CommandPendingOperations.ts)
tracks rejected operations that still need repair. An unrelated successful edit cannot clear one.
When adding a command, test the intended final state, the owner, and unrelated data.
Include a case that produces a plausible answer while leaving part of the request undone.
[Agent tests](test/command-agent.test.ts) · [Evaluation workflow](COMMAND_EVALUATION.md)

### Change confirmation or recovery

Ordinary creation and edits produce a reviewable proposal. Confirmation binds to the session
and the proposal revision the user reviewed. If the user approves only one field or one task,
the [authorization check](src/ai/commandWriteAuthorization.ts) evaluates that instruction against
the displayed owners and before/after values. For example, “save the description” must leave
pending comments and date changes in the proposal. [commandSelection](src/ai/commandSelection.ts) checks revisions and
dependencies and prepares the approved subset through the public client. After a partial
field save, the committed request ID anchors the refresh of that task's remaining edits.
If that fails, the session retains the receipt and blocks a repeat save.

The panel shows each staged change as it arrives. The session owner tracks the active command
across tool calls, so the panel can keep showing progress through intermediate previews and
saves. Once the command finishes and the draft is ready for review, empty Enter confirms the
displayed revision. An explicit instruction to save new work immediately has a separate check on the completed proposal. After a terminal
agent save, the panel archives the verified journal and opens a fresh session when the
proposal is empty and the composer has received no further edits. Compound commands
continue in the same session.

A new-project proposal can include task trees. Confirmation creates the project first and
verifies the project returned in its receipt. The task writer uses that project's actual target
and revision for the reviewed trees, including when a name collision changes the filename.
If project creation wrote nothing, a full save can still commit independent tasks addressed
to existing projects. The failed project and its own tasks stay in the proposal. Partial or
unverified writes go through journal recovery.

The [write coordinator](src/ai/commandWrites.ts) records admitted work in the journal before
dispatch. Stop prevents the next batch operation. A request already dispatched may still
commit after Stop or after the panel closes. Receipts and readback
establish what actually changed. If a write committed but its readback failed, keep its
record, surface the uncertainty, and check the current state before taking further action.
[CommandSessionStore](src/ai/CommandSessionStore.ts) persists proposals and journal entries
under the plugin directory. Recovery inspects individual resource outcomes, even if the overall
receipt says committed. Acknowledging uncertainty lets the user begin independent work while
the unresolved record stays in history. Restored handles must be verified before a new edit.
[Field selection tests](test/tasks/task-field-selection.test.ts) · [Approval tests](test/command-write-review.test.ts) · [Partial saves and cancellation](test/command-session.test.ts) · [Recovery tests](test/command-recovery.test.ts) · [Store tests](test/command-session-store.test.ts)

### Change providers or research

Model, voice, and web research connections have separate selections. Credentials go through
Obsidian SecretStorage. The desktop ChatGPT subscription uses its own sign-in. Preserve the
connection the user selected, including its billing route. Before allowing web research, the
agent checks the current request and recent user messages. A page, task comment, or search
result is evidence and cannot authorize a new external request or a task write.

[ProviderResearch](src/ai/providers/ProviderResearch.ts) separates searching for a source from
reading a known URL through a provider that supports extraction. Preserve attribution, failures,
and truncation so a snippet cannot stand in for a page the user asked to read. Record the
requested URL and the URL returned by the provider separately. That metadata cannot verify
the final redirect or the freshness of the page.
[Page-reading tests](test/command-page-reading.test.ts) · [Live evaluation procedure](COMMAND_EVALUATION.md)

## Verifying a change

Use `pnpm verify:task` during development and `pnpm verify` before integration. Import direction
is enforced by the [dependency rules](dependency-cruiser.config.cjs) and
[architecture tests](test/architecture-boundaries.test.ts). For UI work, exercise the actual
interaction in `dev-vault-tasks`, inspect the DOM and screenshots, and check runtime errors.
For performance-sensitive changes, compare the same workload before and after.
[Repository instructions](AGENTS.md) · [Performance guide](PERFORMANCE.md)

Update this map when a change moves ownership, crosses a public boundary, changes where data
is stored, or changes how an edit reaches a verified result. Keep operation schemas with the
public contract and regression examples in the tests linked from the workflow they protect.
