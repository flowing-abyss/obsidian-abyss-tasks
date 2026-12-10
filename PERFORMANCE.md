# Native performance evaluation

Measure the production plugin in the real Obsidian desktop host and compare saved results. The
harness uses Obsidian CLI, Performance API, and Electron's Chrome DevTools Protocol connection.
It adds no packages or product behavior. Playwright, Appium, and device automation are not involved.

## Run and compare

Install repository dependencies and enable [Obsidian CLI](https://help.obsidian.md/cli). Open
**dev-vault-tasks**, bring its window to the foreground, and leave the vault idle during the run.
The running vault's canonical directory must also be named `dev-vault-tasks`. Use `--vault-path`
to require a particular checkout's dev vault. Other vaults are refused.

```sh
# One discarded warmup, 10 measured repetitions, one separate diagnostic pass.
pnpm run profile --out docs/performance/before

# After a code change, repeat under the same conditions.
pnpm run profile --out docs/performance/after --baseline docs/performance/before

# Opt-in public API scan and status receipt measurements (requires API v1).
pnpm run profile --api --out <fresh-output>

# Offline comparison: no running Obsidian or rebuild needed.
pnpm profile:compare docs/performance/before docs/performance/after

# Plugin restart through index readiness in an already-running host.
pnpm profile:startup --runs 10

# More observations, or a separate narrow desktop workload.
pnpm run profile --runs 30
pnpm run profile --width 360 --out docs/performance/narrow
pnpm run profile --fixture wide-tree --anchor 2026-10-16 --out docs/performance/wide-before

# Common native edits in one dense note; supported by the pre-feature product.
pnpm run profile --fixture single-note --command-stress --out <fresh-output>

# Absolute facade preparation, apply, prose, paging and whole-source search costs.
pnpm run profile --fixture single-note --command-mode --out <fresh-output>
```

Use **`pnpm run profile`**: `pnpm profile` is a pnpm built-in. Output directories must be new and
outside the vault. The default is a timestamped folder in ignored `docs/performance/`.
`--anchor YYYY-MM-DD` fixes generated dates; the default is the host's local day. The actual host
day also belongs to comparison identity because calendar and statistics views use it. `--runs`
accepts 1–100. `--fixture standard|wide-tree` selects a finite corpus; the default is `standard`. `--no-diagnostics` omits the CPU, trace, screenshot, and heap pass.

`--api` selects exactly `startup.index`, `api.scan`, and `api.status` for either fixture.
It cannot be combined with `--startup`. Ordinary runs keep their existing scenarios and never
request a public API client. An API run requires structural `getApi(1)` support and fails clearly
on an older plugin. The selection is recorded as `apiOnly` in comparison identity; historical
ordinary reports without that field remain readable.

The API run measures absolute new-path cost. There is no API baseline on the pre-feature runtime.
The ordinary profiler unloads the plugin and sets aside `rules.JSON`, the older `automation.json` and any interrupted `automation.json.migrating`
before installing the fixture. Rules stay empty during measurement. Recovery restores each file's
original bytes and removes files created by the run. API profiling and rule isolation both change the protocol hash.
Collect the ordinary baseline on the base runtime with the same harness used for the candidate.

`single-note` requires exactly one of `--command-stress` or `--command-mode`; neither combines
with `--api` or `--startup`. It concentrates 4,000 roots and 6,000 nodes in Project-000, including
two identical root/child blocks, and leaves the other project notes task-free. `fixture.json`
records live roots per file, maximum roots per file, and every source's UTF-16 character count
and UTF-8 byte count. These facts and the mode are part of comparison identity.

The common roster times a native title edit and a native description edit that shifts subsequent
roots by one line. Target acquisition is untimed; each span includes the command, accepted-source
readback, exact full-file conservation and unchanged populations. The feature roster separately
times public task preparation/apply and a section-handle-selected prose append before all roots.
Preparation must preserve bytes and accepted revisions. Apply must preserve all sibling sources;
the prose append also verifies retained public identities for both duplicate roots and children.
Clients, readiness and source acquisition precede the measured operations. No CommandMode session,
model or microphone is activated. Every client and subscription is disposed before restoration.

Feature note paging drains the existing 10,000-line BOM/frontmatter/CRLF/emoji workload at
127 characters per page. Search drains body-only hit and absent queries over complete sources of
262,144, 262,145 and 4,194,304 characters. Two far-apart terms must match. A two-source folder
proves continuation before the oversized source, and a 4,194,305-character source must return
`RESOURCE_LIMIT` while ordinary paged reading remains available. The ordinary profiler records
latency, long tasks and frame gaps for the complete operations; `search-calls-N.json` records each
individual search call's duration separately from deterministic completed-work facts. The
continuation roster includes separate first-match, remaining-call and fresh complete-scan spans.
Scoped search still scans the global source order. The first-match and over-ceiling spans drain
coherent empty/incomplete prefix pages before the required match or refusal. They record every
actual call and `emptyPrefixPages`; premature completion, unexpected results or changed observations
remain failures.
The character target and ceiling are policy limits, not blocking-time guarantees.

The feature roster also drains an absent body query over all 100 project notes, including 99
zero-task sources, to exercise the scanner's scheduling yields. Its separate diagnostic pass repeats
that query with the captured native window hidden. `hidden-window.json` records the same window ID
and native/document visibility before, during and after the operation. The harness requires a
visible, focused, non-minimized starting window and restores it in finally and before pending-work
cleanup. Normal animation-frame observations run while visible. The hidden span's frame gap includes
the intentional hide/show lifecycle and is not a foreground responsiveness measurement. No timer
deadline or Chromium throttling setting is changed. Window ownership and visibility use Electron's
[owning BrowserWindow](https://www.electronjs.org/docs/latest/api/web-contents#contentsgetownerbrowserwindow)
and [window methods](https://www.electronjs.org/docs/latest/api/base-window#winhide).

Renderer CPU mapping requires `renderer-sources.json` evidence for the sampled script ID and URL.
The evidence retains the debugger URL separately: V8's debugger prefers a sourceURL comment, while
the CPU profiler uses the script resource name. An owned script ID can bind `plugin:abyss-tasks`
to its captured CPU resource URL only after the same complete-source proof below. Other unequal
debugger URLs and conflicting CPU URLs for one ID are rejected; mapping uses only the captured CPU
URL. This distinction follows V8's [debugger script URL](https://chromium.googlesource.com/v8/v8/+/refs/heads/main/src/inspector/v8-debugger-script.cc)
and [CPU profile frame](https://chromium.googlesource.com/v8/v8/+/refs/heads/main/src/inspector/v8-profiler-agent-impl.cc)
implementations.
The owned CDP session reads that script and verifies one exact occurrence of the complete saved
production `main.js`; a host wrapper is represented by its precise source interval and prefix/suffix
lengths. Mapping excludes code outside that interval and checks the saved main hash. Unrecognized
or contradictory frames remain unmapped with a reason. Coordinate origins follow CDP's
[scriptParsed and getScriptSource contract](https://raw.githubusercontent.com/ChromeDevTools/devtools-protocol/master/pdl/js_protocol.pdl).
An empty mapped hotspot list remains a diagnostic gap, even when timing samples are valid.

Failed note-apply receipt checks save `note-apply-failure.json` with receipt predicates, exact
source conservation and retained-target outcomes. The profiler does not wrap product read,
reconciliation or installation methods during measured operations. Historical ordering traces
remain diagnostic evidence; they are excluded from responsiveness acceptance.

Only Project-000 is changed by these new rosters, so the existing exact Project-000/inbox cycle
reset remains sufficient. The new modes use the same fixture transaction, diagnostics and pending
work drain. They do not activate the App-local session-history owner. Ordinary Q remains lazy when
CommandMode is inactive; `data.json` is not a backup of that history. A future scenario that
activates the owner must add exact history isolation/restoration to the existing transaction.
Fixture readiness requires a metadata event from the captured native file, verified fresh and
cached text, and exact raw UTF-8 bytes. Host text may omit one leading BOM only while the original
file identity and stamp remain stable across all reads; contrary text, line endings or raw bytes
fail readiness. A failed reset saves scalar diagnostic evidence in `fixture-reset-failure.json`.

`--width` constrains the desktop renderer viewport through CDP, verifies it during every scenario,
and clears the override afterward. Close existing DevTools/debugger before using this mode so the
harness can own and restore that state. It does not test mobile Obsidian, touch, a slower CPU, or
Android/iOS. Compare matching widths; this mode keeps the debugger attached during timing.

Exit codes: `0` completed with no detected material regression, possibly **inconclusive**; `1`
execution/diagnostics/restoration failure; `2` incompatible inputs; `3` exploratory regression
signal. Read validity and verdicts instead of treating zero as proof that a patch is safe.

## Snapshot and scenarios

The deterministic corpus has 100 project notes, an inbox, and an archive: 4,000 live root tasks and
2,000 children (**6,000 live nodes**), plus 300 archived roots. It covers four statuses, dates spread
over a year, undated tasks, 200 short intervals, 200 recurring tasks, 1,000 dependency edges, tags,
rich descriptions, comments, 2,000 live time entries, and archived completion/time history.
Projects have statuses, date ranges, and budgets. Tests parse the corpus through the real TaskIndex.

The `wide-tree` corpus inserts 999 additional direct children immediately after Child 0 under
`profile-0` in Project-000. It retains the same files, 4,000 live roots, and 300 archived roots,
and has **6,999 live nodes**. Its widest root has 1,000 children with deterministic long titles.
`fixture.json` records the actual largest root byte size and maximum direct child count. The
standard corpus keeps its original Markdown bytes and digest for a given anchor. Fixture kind,
digest, counts, and scenario roster belong to comparison identity.

Temporary settings select the corpus for tasks and projects. Existing notes stay in place.
Startup still reads existing Markdown before applying source exclusion, so a content digest of
those notes belongs to comparison identity. This is not an empty-host benchmark.

| Scenarios                                        | Work and completion condition                                                                                                                                                                                                                                                          |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `startup.index`                                  | Enable the plugin, join TaskIndex initialization, assert the selected fixture's exact root and node counts after readiness. Host and filesystem caches are warm.                                                                                                                       |
| `query.roots/nodes/dependencies/time`            | Public read projections; dependencies include first acquisition in the cycle.                                                                                                                                                                                                          |
| `query.project/tag/project-tag/nodes-no-tag`     | Detached root reads for one project (40), one exact tag (500), their intersection (5), and an absent-tag node read (0). These isolate query work from UI mounting; ordinary node-tag lists also use the full `query.nodes` projection before membership filtering.                     |
| `search.cold`                                    | Prepare the newly created Search service/Worker and await readiness; service-cold, not OS-cold.                                                                                                                                                                                        |
| `search.warm/no-results/subtree`                 | Open a cursor, read 40 hits, hydrate, and release it.                                                                                                                                                                                                                                  |
| `panel.first-open`, `ui.search/scroll/inspector` | Open the real panel, join applied search results, visit three changed/hydrated virtual ranges, and open a task.                                                                                                                                                                        |
| `ui.inspector.link-input`                        | Open the title editor, type five progressive wiki-link prefixes, await nonempty results with highlights matching each query, then cancel the draft.                                                                                                                                    |
| `ui.calendar.day/week/month`                     | Enter Calendar and switch views, checking the active view, complete visible date range, and populated cards or compact agenda. Day includes entering Calendar.                                                                                                                         |
| `ui.tasks.list-scroll`                           | Move the ordinary Profile list by 280 px per animation frame for 12 steps in each direction. The per-iteration `task-list-scroll-*.json` records the height of the visible content area without populated rows immediately after each input.                                           |
| `ui.tasks.list-scroll-inspector`                 | Rapidly scroll the ordinary list in both directions, focus and click a visible card, then time its inspector title through a paint opportunity. Scroll preparation is outside the measured span.                                                                                       |
| `ui.tasks.kanban/kanban-scroll`                  | Open the complete Profile collection (6,000 nodes, or 6,999 for wide-tree) in Tasks Kanban, assert every configured status count and ready bounded card mounts, then visit three changed/hydrated ranges in a populated column. Collection selection and List preparation are untimed. |
| `ui.tasks.timeline/timeline-scroll`              | Open the same complete Profile collection in Tasks Timeline. Await its applied collection count, ready bounded task rows, and populated date axis; then visit the three logical dates below. Collection selection and List preparation are untimed.                                    |
| `ui.projects.table/kanban/timeline`              | Enter Projects and render its three views. Table includes entering Projects.                                                                                                                                                                                                           |
| `ui.projects.timeline-scroll`                    | Visit the same three logical dates in Projects Timeline with ready bounded rows and a populated date axis.                                                                                                                                                                             |
| `statistics.acquire`                             | Subscribe to retained Statistics data, await settlement, reject projection issues.                                                                                                                                                                                                     |
| `ui.analysis.*`                                  | Rhythm, completion, deadlines, cohorts, allocation, timeline, sessions, patterns, movement, aging, dependencies. Await nonbusy content and rendering opportunities.                                                                                                                    |
| `search.edit-to-query`                           | After one untimed Project-000 title edit and Worker publication, append one inbox task and await its exact canonical acceptance, newer Worker publication, sole node-scoped query hit, current hydration, and cursor release.                                                          |
| `command.*`                                      | Create, edit, complete, comment, start/stop tracking, and advance recurrence through existing application commands; require successful receipts.                                                                                                                                       |
| `index.external-edit`                            | Modify the fixture inbox through the vault API and await its changed task projection.                                                                                                                                                                                                  |
| `index.wide-child-edit` (wide-tree only)         | Edit only the final wide child's title through the vault API; await that descendant with matching ancestry and exact root/node counts.                                                                                                                                                 |
| `index.metadata-only` (wide-tree only)           | Change Project-000's frontmatter budget, await accepted task metadata and a newer settled Statistics source, and verify task bytes/population stay unchanged.                                                                                                                          |
| `panel.close`                                    | Detach the panel. The shared Search Worker may remain alive until plugin unload.                                                                                                                                                                                                       |

API mode uses the same fixture, profiler, samples, diagnostics, cycle reset, pending-work drain,
and restoration as ordinary mode. Each cycle creates a fresh client named
`abyss-performance-api`, waits for readiness, and subscribes during untimed `api.scan` preparation.
Provider discovery and occurrence activation are outside the span. The first scan allocation and
every page read are timed. Pages use the fixture folder and limit 100, require matching provider
epoch/revision/generation/scope/semantics, unique targets, strict code-unit path/line order, and a
final revision equal to the latest subscription event. Standard completes 6,000 nodes in 60 pages;
wide-tree completes 6,999 nodes in 70 pages. Facts contain only nodes, pages, and page size.

Untimed `api.status` preparation creates one plain task through the existing configured-default
command. Before dispatch it observes the exact fixture inbox file's metadata and ordinary queued
changed/reconciled notifications. A bounded 30-second read-only wait requires matching post-create
metadata, a later canonical notification associated with that metadata stamp, unchanged file identity,
exact current/cached full bytes, and the returned created root's exact canonical source block/basis.
It retains an echo already delivered during creation, and ignores early creation publication as
proof of a later echo. This uses the index's deferred ordinary notifications; synchronous API events
can precede the metadata observer when the index listener is registered first. Preparation releases
all three observers on success, failure or cancellation, then returns the single freshly resolved
target/revision. It performs no rewrite, extra task creation, status retry or arbitrary readiness sleep.
This measures completion from a prepared source. It does not guarantee complete receipt snapshots
for an arbitrary immediate consumer call; a later unrelated acquisition still fails the sample.

The timed span completes that task with a new request ID and five-minute deadline, repeats the
identical request, then gets the original target. Completion requires a changed, committed receipt
with complete snapshots, retained done original, no next occurrence or warnings, identical replay
JSON, and a done final read at the
receipt's revision. Facts record one write, two requests, one replay, and one hydration. API mode
stops there so this sandbox cannot alter ordinary population assumptions. Listeners and the client
are released on success or failure; pending work drains before transaction restoration. Incomplete
or stale reads, observation changes, wrong counts, resource failures, warnings, replay mismatches,
and failed hydration fail the run without a retry inside the sample.

Both Timeline scroll scenarios use Month scale. Untimed preparation selects Month and Today,
then aligns January 1 of the host's current year with the exposed date viewport's left edge.
The timed requests align January 8, January 29, and January 15 with that same edge. Each request
must change the native offset, reach the requested logical date within one CSS pixel, and finish
with populated dates and ready bounded rows. The mapping comes from the current date cell's
date bounds, percentage position, and measured track geometry, and is read again after scrolling.
A view that cannot expose a target at the current width fails the run. This finite workload runs
on both the existing and candidate views; long-range stress belongs to separate correctness checks.
Comparison facts contain the logical collection population, Timeline layout, Month scale, starting
date, three target dates, and successful scroll count. Mounted row counts, pixel offsets, and scroll
geometry stay out of completed-work facts.
The diagnostic pass saves a screenshot and DOM with scroll geometry when each Timeline opens.

Wide index scenarios run before `search.edit-to-query`, while task population still matches the
generated fixture. Both full rosters then run `search.edit-to-query` immediately before
`command.create`. Startup-only mode runs only `startup.index` for either fixture.

`search.edit-to-query` primes only Project-000's root title from `Profile task 0 database` to
`Profile task 0 database abysssearchprime`, after the measurement boundary's frame settling and
before its observation and clock start. There is no frame or sleep between successful preparation
and the timed inbox append of `- [ ] abysssearchlatency sandbox`. The span ends after hydrating
the sole `abysssearchlatency` hit as the exact current inbox task and releasing its cursor.
Canonical acceptance alone cannot finish this sample. Preparation and action both use tracked,
bounded work; failure or cancellation unwinds subscriptions and aborts outstanding search work.
The existing unload/reset and transaction restoration own temporary fixture bytes.

Both publications must report `compatibility: false` through the public Search subscription. The
cursor must match the latest ready generation, newer than the priming generation, before and
after hydration. Any inline-ready, recovering, failed, or disposed transition invalidates the
Worker workload, even if it later returns to ready. Deterministic completed-work facts record one
priming edit, one measured edit, exact root/node counts plus one, one result and hydrated row,
current title/path/target and publication matches, and `backend: 'worker'`. Absolute generations,
durations, and incidental maintenance overlap stay out of these facts.

This measures end-to-end update visibility, including vault events, canonical acceptance, Search
publication, Worker queueing, query, and hydration. It does not isolate vacuum CPU or establish that
maintenance overlaps the next mutation. The public compatibility flag attributes each sample's
backend; the separate CDP diagnostic pass still owns Worker source and transport evidence.
Inline behavior needs separately labeled evidence and a matching protocol/backend for comparison.

Each repetition resets the modified inbox, Project-000 (including its children, recurrence, and metadata), and view state, then reloads the plugin.
Preparation joins host metadata events and checks exact file/cache contents before timing starts.
Scenario order is fixed. UI spans include two animation-frame opportunities; they are not OS
input-to-photon measurements. Scrolling also waits for changed, populated, nonbusy cards and a
stable range. A scenario or fixture change invalidates old baselines through the protocol hash.

## Read the evidence

Start with `report.md` or `summary.json`: per-scenario sample count, median, p95, median absolute
deviation, min/max, long tasks, frame gaps, DOM size, and completed-work facts. `run.json` preserves
all measured samples and identities: commit/dirty state, exact bundle hash, effective settings,
fixture, existing Markdown, host versions, CPU, viewport, locale, timezone, enabled plugin versions,
and protocol hash. `settings.json` contains the effective configuration, not just its patch.
`fixture-contents.json` preserves the generated Markdown; `fixture.json` records its hashes and counts.

Each run invokes `release-artifacts.mjs` and installs the freshly generated `dist/styles.css`.
The saved `styles.css` contains those exact release bytes. Final comparisons must use this
artifact preparation in both checkouts; the build change invalidates earlier protocol hashes.

Calendar completion accepts the existing month/time-grid dates and cards as well as compact date
buttons with a selected agenda. Completed-work facts record the same visible dates and canonical
semantic occurrence population in both forms; full-grid and selected-agenda card totals are not
compared as work. Canonical occurrence facts are collected after each timed calendar span using
the public query and existing occurrence projector. This extra evidence is outside the measured
duration. A zero-height hour grid is recorded as baseline evidence and does not fail a run.

Next read `diagnostics-summary.json`: source-mapped CPU hotspots by self/inclusive time and separate
renderer/Worker heap observations at Search readiness, after Analysis, and after panel close.
`cpu-summary.json` retains the complete frame table. CPU times are sample-weighted estimates from
a separate run, including profiling/host/harness overhead. Inclusive frames overlap; do not sum
parents and children. Only verified plugin frames receive the plugin source map.
Worker CPU recording begins after the standalone API search scenarios, before UI scenarios. It
covers UI search and subsequent work; cold construction and the standalone warm/no-results/subtree
queries have wall times but no Worker CPU attribution in this version.

| Artifact                                                          | Use                                                                                                                                                  |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `comparison.json/md`                                              | Compatibility reasons, median differences, confidence intervals, practical margins, verdicts. Written into the candidate directory.                  |
| `iteration-*.json`                                                | Raw spans; `-1` is the discarded warmup. Diagnostic samples are separate.                                                                            |
| `renderer.cpuprofile`, `worker-*.cpuprofile`                      | Load in DevTools' JavaScript profiler. Worker recording covers UI search and subsequent work, after the standalone API search scenarios.             |
| `trace.json`                                                      | Load in DevTools Performance. User Timing spans sit alongside JS, layout, paint, and GC events.                                                      |
| `main.js/map`, `search-worker.js/map`, `source-maps.json`         | Exact builds/maps and Worker prefix offset. Mapped main JS must equal normal production bytes; live Worker source must equal the saved Worker build. |
| `memory-*.json`                                                   | Whole-isolate JS heap, no forced GC. Not RSS, plugin-exclusive allocation, or proof of a leak.                                                       |
| `analysis.png`, `analysis-dom.json`, `runtime-errors.txt`         | Screenshot, DOM evidence, captured host errors.                                                                                                      |
| `calendar-day/week/month-dom.json`, `calendar-day/week/month.png` | Diagnostic calendar DOM, rendered-card counts, selected agenda date, rectangles and scroll dimensions, plus screenshots taken outside timed spans.   |
| `task-kanban.png`, `task-kanban-dom.json`                         | Diagnostic board screenshot, mounted card count, viewport and DOM after the verified populated board opening.                                        |
| `progress.json`, `failure-dom.json`                               | Last attempted scenario and failure context when the renderer can respond.                                                                           |
| `recovery.json`, `host-before.json`                               | Original managed bytes and native state for recovery.                                                                                                |

Long-task counts include entries of at least 50 ms overlapping a span; duration is clipped to
that overlap. They cover the renderer, not just the plugin. Unsupported metrics are `null`.
Frame gaps are a requestAnimationFrame proxy bounded by the span, not a dropped-frame count.
DOM size counts plugin-panel descendants. Use care interpreting sub-frame UI changes.

### Vertical scrolling and selection

The ordinary suite exercises both task collections, all three project overviews and the inspector's dependency picker. On compact layouts the profiler closes the expanded task details pane before choosing a reference card in the center panel. Each `*.reversal` span makes two five-step advances and reversals. Task Timeline advances by one, two, three, four and seven viewport heights on successive frames. It reverses by six, three, two, two and four heights. The base height is capped at 950 CSS pixels. The other surfaces advance up to 320 pixels per frame. All six scale the route to the available scroll range. Both directions must move. Task Timeline samples the first animation frame after each offset assignment so the native scroll event can update the viewport. Other surfaces sample immediately after assignment. These DOM observations precede paint.

Each `scroll-<view>-<iteration>.json` records native offsets, distances between sampled viewport positions, the offset change caused by each assignment, animation-frame intervals, mounted and populated row counts, and visible height outside populated row rectangles. A busy picker can retain actionable options while it fetches the next range. The probe counts those labels and disabled options with a stated reason. It excludes inert, hidden and locally busy rows. Designed gutters can contribute to the uncovered height. Task Timeline counts visible group headings as occupied space. Compare one view against the same view at the same viewport. For Task Timeline, a populated row must contain a regular task card with a readable title and status marker. The report separates height missing complete cards (`uncoveredPx`) from height with no title or group heading (`blankPx`). It also counts visible rows with metadata, which some tasks lack. The summary column supplies the click target. The first and second passes are retained separately. After the second reversal the profiler resolves the chosen label with `elementFromPoint` and dispatches a DOM click. Task Timeline clicks a visible card immediately and fails if none can be hit. Changes in measured row heights can put a different card at the original offset. `originalTargetHit` records whether the reference task was still reachable, and the inspector must match the card actually clicked. Other surfaces record whether the first hit succeeded and the number of corrective scrolls needed. The probe measures time until a successful hit, and time from clicking until the destination has visible DOM geometry and passes the identity check. This timestamp precedes the next paint opportunity. It verifies the selected task key and inspector title, a dashboard's task source paths, or the accepted relationship between the two fixture tasks. The dependency probe restores its source before continuing. The ordinary List and horizontal Timeline workloads retain their own spans.

## Decide whether a change helped

Comparison rejects failed/unrestored runs, missing/duplicate scenarios, incomplete iterations,
changed environment/protocol/settings/corpus, and different completed-work facts. Different bundle
hashes are expected when testing an optimization. This scenario extension changes the protocol
hash, so apply the same tooling to both product checkouts and collect fresh runs under the same
host day, anchor, settings, viewport, diagnostic mode, and roster.

Preserve failed original-product wide runs as diagnostics. Do not remove scenarios, accept partial
iterations, filter failed samples, or repeat runs until a lucky pass. If the original wide workload
cannot finish, report that comparison limit. Complete standard comparisons and candidate-wide
correctness/latency evidence remain useful, but do not establish an original-wide latency result.
A separately labeled original-product-plus-maintenance-fix control can isolate other optimization
effects; it cannot replace the original-versus-fix latency comparison.

The comparator uses 2,000 deterministic bootstrap resamples for an exploratory, unadjusted 95%
interval of median difference. The practical margin is `max(5 ms, 10% of baseline median)`.
At least 10 observations per side are required:

- **improvement/regression:** the entire interval exceeds the practical margin in that direction;
- **no-material-difference:** the entire interval fits inside the margin;
- **inconclusive:** neither conclusion is established.

Below 30 observations, p95 is flagged as unstable. The full scenario comparisons have no multiplicity
correction. Thermal drift, GC, JIT, sync, and background applications can affect a whole batch.
Run A/A on unchanged code to learn the noise floor; confirm apparent wins/regressions in A/B/B/A
order on the same host. These are investigation signals, not automatic causal proof.

Choose a slow scenario from the summary, inspect its trace span and CPU frames, then add a workload
where evidence is thin: dense calendar overlap, large dependency components, different project
distributions, long sessions, or device interaction. Keep stress workloads separate from the
ordinary baseline. A 6,000-node fixture does not represent every 6,000-task vault.

## Restoration and failures

The transaction reserves a fixture directory and exclusive lock. It journals original bytes before
replacing installed plugin artifacts/settings. It restores those bytes, removes generated files,
restores layout/viewport/debugger state, and verifies the files. Existing notes and unrelated files
are not intentionally written. Do not edit the dev vault while the runner owns its temporary state.

Each evaluation launches its body once through a synchronous CLI acknowledgement. The renderer
publishes completion separately into a unique controller-owned directory in the OS temporary
folder, outside the vault. It writes only the serialized result or rejection, then renames the
staging file so the controller reads a complete envelope with the matching call identity. The
controller checks that file every 50 ms; it does not poll the renderer through CLI during native
scenario spans. The action is never replayed to recover missing output. Body rejections, invalid
results, delivery timeouts, and cleanup failures invalidate the run.

The controller aborts its CLI subprocess and removes the temporary directory on success, failure,
or the evaluation deadline. Ordinary calls have 120 seconds. The separate diagnostic pass has six minutes to finish collecting its trace and CPU profiles. A queued launch checks that its pending file still exists
before starting. Completion can only open an existing staging file, so work that settles after
cleanup cannot recreate it. A non-cancellation publication error is logged in the renderer and a
missing completion fails the evaluation. Cleanup errors are reported; if an operation also failed,
both errors are retained. A force-killed controller can leave an OS temporary directory behind.

Ctrl-C requests cancellation between native operations and restoration afterward. A hung renderer
or force-killed controller can require recovery. Renderer timers cannot interrupt synchronous JS;
the evaluation deadline bounds the controller's wait, not an arbitrary plugin operation already
in progress. Serialization and result-file I/O occur after the body settles, outside its native
timing spans. They still add work between evaluations, so comparisons require matching protocol
hashes and fresh baselines. The result transport does not establish why an earlier CLI response
was missing after a completed operation.

```sh
# Responsive dev vault:
pnpm run profile --recover docs/performance/RUN

# Unresponsive host: close Obsidian completely, then restore files offline.
pnpm run profile --recover-offline docs/performance/RUN
# Reopen dev-vault-tasks, then restore its layout:
pnpm run profile --recover docs/performance/RUN
```

Offline recovery refuses a running Obsidian process. Recovery never converts a failed benchmark
into a successful one. Backups/traces stay local and may contain original settings or note text;
inspect before sharing. `docs/` is ignored and must not be committed.

## Implementation and references

`tooling/performance/runner.mts` owns orchestration; `native.ts` is a separate renderer bundle.
`AbyssProfiler` owns and cleans its Performance marks. CDP owns a secondary renderer session and
verified Search Worker sessions, preserving a preexisting root debugger. None of this is imported
by `src/main.ts`. `pnpm verify` remains the quality gate; native profiling is an explicit workflow.

Sources: [User Timing](https://www.w3.org/TR/user-timing/),
[Long Tasks](https://www.w3.org/TR/longtasks-1/),
[Electron debugger](https://www.electronjs.org/docs/latest/api/debugger),
[CDP viewport override](https://chromedevtools.github.io/devtools-protocol/tot/Emulation/#method-setDeviceMetricsOverride),
[CDP tracing](https://chromedevtools.github.io/devtools-protocol/tot/Tracing/),
[esbuild maps](https://esbuild.github.io/api/#sourcemap),
[Node SourceMap](https://nodejs.org/api/module.html#class-modulesourcemap).
CPU hotspot weighting follows the average-sample approach in
[DevTools' profile tree](https://github.com/ChromeDevTools/devtools-frontend/blob/main/front_end/models/cpu_profile/CPUProfileDataModel.ts).
