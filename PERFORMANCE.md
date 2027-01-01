# Measure performance in Obsidian

Use the production plugin in the desktop app. **Collect the baseline before changing the code.**
Install the repository dependencies, enable [Obsidian CLI](https://help.obsidian.md/cli) and
open `dev-vault-tasks`. Both the vault and its canonical directory must have that name.
Use `--vault-path` to pin a specific checkout. Keep the window in front and leave the vault
idle until the runner restores it.

## Run and compare

```sh
pnpm run profile --out docs/performance/before

# After the change, under the same conditions
pnpm run profile --out docs/performance/after --baseline docs/performance/before
```

Use `pnpm run profile` because `pnpm profile` is a pnpm built-in. Choose fresh output directories
outside the vault for every pair. Omit `--out` for a timestamped directory in ignored
`docs/performance/`. A default run discards one warmup, measures ten repetitions in fixed order
and runs a separate diagnostic pass.

Check both `report.md` files for `complete` and verified restoration. A failed candidate stops
before comparison. In the candidate's `comparison.md`, check compatibility and the verdict
**for each scenario**. Exit code 0 can include unresolved results. To compare saved runs
without Obsidian or a rebuild, pass the baseline directory first.

```sh
pnpm profile:compare docs/performance/before docs/performance/after
```

### Keep the runs comparable

- Use the **same harness** on both product versions, including release artifact preparation.
  A change to the protocol, fixture or scenarios needs a fresh baseline. Different product
  bundle hashes are expected.
- Match the machine, Obsidian and enabled plugins, settings, locale, timezone, viewport,
  debugger state, diagnostic mode, workload and host day. Generated dates default to the host's
  local day. `--anchor YYYY-MM-DD` fixes them, but Calendar and Statistics still use the host day.
- Keep existing Markdown unchanged. Startup reads it before applying the fixture filters, so
  its digest matters even though only fixture tasks and projects appear in the views.
- Require complete, restored runs with the same scenarios and the same completed work in every
  iteration. Keep failed runs. Never drop a slow sample, omit a failed scenario or rerun until
  a comparison looks favorable.

### Choose a workload

Use the ordinary suite for both versions. Run narrower or heavier workloads as separate pairs.

```sh
pnpm profile:startup --runs 10
pnpm run profile --startup --fixture sparse --runs 20
pnpm run profile --runs 30
pnpm run profile --width 360 --out docs/performance/narrow
pnpm run profile --fixture wide-tree --anchor 2026-10-16 --out docs/performance/wide-before
pnpm run profile --api
pnpm run profile --fixture inspector --runs 30 --out docs/performance/entries-before
pnpm run profile --fixture inspector --runs 30 --out docs/performance/entries-after --baseline docs/performance/entries-before
pnpm run profile --fixture canvas --runs 20 --out docs/performance/canvas-before
pnpm run profile --fixture single-note --note-editor --runs 16
pnpm run profile --fixture single-note --command-stress
pnpm run profile --fixture single-note --command-mode
```

| Option             | Scope                                                                                                             |
| ------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `--runs`           | 1 to 100 repetitions. Use at least 10 per side for a verdict. Below 30, p95 is unstable.                          |
| `--startup`        | Restart the plugin through index readiness in a running host with warm caches.                                    |
| `--width`          | Constrain the desktop viewport to 320 through 3,840 CSS pixels. Close DevTools and disconnect any debugger first. |
| `--no-diagnostics` | Skip the separate CPU, trace, screenshot and heap pass.                                                           |
| `--api`            | Run startup, a public API scan and a status write with replay. Requires `getApi(1)` and excludes `--startup`.     |
| `--command-stress` | Time native edits supported by the older product.                                                                 |
| `--command-mode`   | Measure public task and note operations, paging and search without starting a chat, model or microphone.          |

Use `--note-editor` with `single-note` to compare opening and editing a short note and a
dense note, plus scrolling the dense note. The harness verifies the original saved text
after removing its edits. Typing measures four editor insertions and rendering. The pause
for recognition is outside the timing span. The first status change measures the time from
choosing To-do on a freshly saved task until the editor displays the change. Check hint
acceptance, dismissal, native Tab, blocked checkboxes and undo separately in the dev vault.

Use `standard` or `wide-tree` for startup and API runs. The `sparse` fixture requires `--startup`.
With `--startup`, `startup.enable` measures the call to Obsidian's `enablePlugin`, including
module execution, plugin initialization and host CSS loading. It overlaps `startup.index`,
which continues through index readiness. Both use a running host. Check Obsidian's Startup
time report after a fresh launch to measure the impact on app startup.

The command options require `single-note`
and exclude each other, `--api` and `--startup`. Ordinary runs never open a public API client.
Report absolute costs for features missing from the older version.

The `inspector` fixture submits a subtask and a comment through the real editors on two
tasks. Each starts with one or 100 entries of each kind. The three overlapping measurements
start at Enter. `row` ends when the submitted text appears in a list row. `paint` waits for
two animation frame callbacks after insertion, giving the host a chance to paint. It does
not measure physical display time. `confirmed` also waits for a single non-pending row, the
updated index and a read of the note with exactly one new line. The runner verifies that the
selected task stayed open. Use the same harness on both versions, including when comparing
the old panel with the tabbed inspector. Each checkpoint reports the final operation's DOM
count and verification facts. Only the durations end at the individual checkpoints. The
diagnostic trace spans the complete submission.

With `--width` the runner keeps its debugger attached, checks each scenario and clears the
override afterward. This still measures desktop rendering and CPU. Test mobile and touch separately.

## Decide whether a change helped

The [comparator](tooling/performance/statistics.ts) subtracts the baseline median from the
candidate median. Negative values mean faster. It uses 2,000 deterministic bootstrap resamples
for a 95% interval and a practical margin of `max(5 ms, 10% of baseline median)`.

| Verdict                  | Rule                                                                                                             |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `improvement`            | The entire interval falls below the negative margin.                                                             |
| `regression`             | The entire interval sits above the positive margin.                                                              |
| `no-material-difference` | The entire interval fits inside the two margins.                                                                 |
| `inconclusive`           | The interval crosses a decision boundary or either side has fewer than 10 observations. Leave the question open. |

For a 100 ms baseline, the margin is 10 ms. An interval from −18 to −12 ms supports an
improvement. An interval from −18 to −3 ms is inconclusive, even if every estimate favors
the candidate.

**Exit codes** · `0` completed without a detected regression · `1` execution, diagnostics or
restoration failed · `2` incompatible runs · `3` exploratory regression signal.

The intervals have no correction for multiple comparisons. Check noise with unchanged code
(A/A), then confirm apparent wins and regressions in A/B/B/A order on the same host. Watch
for thermal drift, garbage collection, JIT warmup, sync and background activity.

If the original wide run cannot finish, keep its diagnostics and report the gap. A standard
comparison and a candidate-only wide run still show useful results. Neither establishes the
original wide latency. Label a baseline with a maintenance fix as a separate control.

## Snapshot and scenarios

The [fixture](tooling/performance/fixture.mts) has 100 project notes, an inbox and an archive.
All variants have 4,000 live roots and 300 archived roots. They cover four statuses, dates over
a year, undated tasks, 200 short intervals, 200 recurring tasks, dependencies, tags,
descriptions, comments, archived history and project metadata. Both `standard` and `wide-tree` have
2,000 live time entries. The duplicate blocks in `single-note` leave 1,998.
The Canvas fixture replaces the usual 1,000 dependencies with 4,399.

| Fixture       | Live nodes | Distribution                                                                                                     |
| ------------- | ---------- | ---------------------------------------------------------------------------------------------------------------- |
| `standard`    | 6,000      | 4,000 roots and 2,000 children across the projects.                                                              |
| `inspector`   | 6,099      | Adds 99 subtasks and 99 comments to one root for the long-list editor scenarios.                                 |
| `sparse`      | 6,000      | Standard tasks plus 2,048 eligible notes with frontmatter and ordinary lists. Every eighth note has a wiki link. |
| `wide-tree`   | 6,999      | Adds 999 long-titled siblings after Child 0 of `profile-0` in Project-000. The widest root has 1,000 children.   |
| `canvas`      | 6,000      | A chain of 2,000 tasks and 200 independent graphs with four parallel branches each.                              |
| `single-note` | 6,000      | All tasks in Project-000, including two identical root and child blocks. The other 99 projects have no tasks.    |

After timing sparse startup, the runner checks that every extra note appears in the index
with its expected text length and zero tasks. Each repetition resets the inbox, Project-000
and view state, then reloads the plugin.
Before timing, the runner waits for metadata from the same file and verifies fresh and cached
text and exact UTF-8 bytes. Host text may omit one leading BOM only if file identity and stamp
stay stable. Other text, line ending or byte differences fail readiness.

### Canvas

Use `--fixture canvas` on both builds with the same run count. The
[scenarios](tooling/performance/native-canvas.ts) measure opening Canvas from List,
fitting the graph, focusing an unfinished task, panning and zooming. Fit validates
all 4,000 cards and 4,399 links in the overview. The 2,000 unlinked children stay
in the inspector. Pan and zoom each include twelve gestures with two frames per
gesture. Compare frame gaps and long tasks as well as elapsed time, which includes
the wait for those frames. The diagnostic pass saves views at open, fit and detail.

### Ordinary suite

Read the [scenario list](tooling/performance/types.ts) for exact IDs and order. The table groups
related spans by the work they must finish. UI timings include two animation-frame opportunities.
Search and Tasks Kanban scrolls wait for a changed, populated range to stabilize. DOM checks
cannot measure physical input-to-display latency.

| Scenarios                                            | Completion check                                                                                                                          |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `startup.index`                                      | Enable the plugin, wait for TaskIndex and verify exact root and node counts.                                                              |
| `query.*`                                            | Read roots, nodes, time and dependencies including first acquisition. Check project (40), tag (500), intersection (5) and absent tag (0). |
| `search.cold`                                        | Start a new service and Worker and wait for readiness.                                                                                    |
| `search.warm`, `search.no-results`, `search.subtree` | Open a cursor, read up to 40 hits, hydrate and release.                                                                                   |
| `panel.first-open`, `ui.search`, `ui.scroll`         | Open the panel, apply results and scroll through three changed, hydrated ranges.                                                          |
| `ui.inspector*`                                      | Open a task, verify highlighted suggestions for five wiki-link prefixes, cancel the draft and exercise the dependency picker.             |
| `ui.calendar.*`                                      | Enter Day, then Week and Month. Verify the active view, full date range and cards or selected agenda.                                     |
| `ui.tasks.group-options`                             | Open the list options, expand Group by and check that Tag is visible after two frames.                                                    |
| `ui.tasks.list-bulk-menu`                            | Select five tasks, trigger list warmup with a wheel event and open the menu on the next frame. Verify the count and keyboard focus.       |
| `ui.tasks.list-scrolled-bulk-menu`                   | Scroll seven times by 60% of the pane height, select five tasks and open the menu from a visible card. Check the count and focus.         |
| `ui.tasks.list-scroll*`                              | Scroll 12 steps each way at 280 px per frame. Separately time a visible card click through inspector title and a paint opportunity.       |
| `ui.tasks.kanban*`                                   | Open the full Profile collection. Verify each status count, bounded card mounts and three hydrated column ranges.                         |
| `ui.tasks.timeline*`                                 | Verify the full Profile count, bounded ready rows and populated date axis. Both task views exclude List setup and collection selection.   |
| `ui.projects.*`                                      | Enter through Table, then render Kanban and Timeline. Check scrolling and selection in each view.                                         |
| `statistics.acquire`, `ui.analysis.*`                | Await settled data without projection issues. Check all 11 Analysis views for rendered, nonbusy content.                                  |
| `index.wide-child-edit`                              | Wide only. Verify the last child's edited title, ancestry and exact counts.                                                               |
| `index.metadata-only`                                | Wide only. Change the budget. Verify accepted metadata, newer settled Statistics and unchanged task bytes and counts.                     |
| `search.edit-to-query`                               | Append one inbox task and find that exact current task through the Worker before `command.create`.                                        |
| `command.*`                                          | Check receipts for create, edit, complete, comment, tracking start/stop and recurrence.                                                   |
| `index.external-edit`                                | Edit the inbox through the vault and wait for its projection.                                                                             |
| `panel.close`                                        | Detach the panel. The shared Search Worker can live until plugin unload.                                                                  |

Calendar comparisons use visible dates and canonical occurrence counts collected after timing.
A full grid and a compact agenda can mount different card counts. Inspect diagnostic DOM and
screenshots for layout issues such as a zero-height grid even when the run passes.

When the task switcher includes Canvas, the diagnostic pass records opening the graph, twelve
wheel pans, zoom, fit and focus. See `task-canvas-dom.json` for elapsed times, the final camera
transform and the mounted card count. Inspect `task-canvas.png` for the focused card and its
neighbors. These timings include frame waits and stay separate from the paired samples.

### Search after an edit

After frame settling, the runner primes a Project-000 title edit and waits for Worker publication
outside the timer. It immediately appends `- [ ] abysssearchlatency sandbox` to the inbox.
Timing includes vault events, canonical acceptance, a newer publication, queueing, the node
query, hydration of the sole current match and cursor release.

Both publications require `compatibility: false`. The cursor must match the latest ready
generation before and after hydration. Switching to inline search, recovery, failure or disposal
invalidates the sample even if the Worker recovers. Compare like backends. These timings cannot
isolate maintenance CPU or prove that maintenance overlapped the edit.

### Scrolling and selection

**List context menu.** Timing starts after selection. A synthetic wheel event requests
offscreen rows without moving the list. The measurement includes the first frame of that
work and two frame opportunities after the context menu event. Check
`task-list-bulk-menu.png` in the diagnostic pass. The runner dismisses the menu, clears the
selection and reopens List before testing scroll.

**Context menu after scrolling.** Each large step keeps recently visited rows available
for reverse scrolling. Select five tasks starting at the first card in view. Time only
the context menu event through two frame opportunities, including the frame that pins
the opener. Check `task-list-scrolled-bulk-menu.png` in the diagnostic pass.

**Horizontal Timeline.** Both Tasks and Projects use Month scale. Setup selects Today and
aligns January 1 of the host year with the left edge. Timed scrolls target January 8, 29 and
15 in order. Each must move, land within one CSS pixel using the current date geometry and
show populated dates and ready rows. An unreachable date fails the run. Compare dates, scale,
population and successful scrolls. Use offsets and mounted counts for diagnosis only.

**Vertical reversals.** The [scroll probe](tooling/performance/native-scroll.ts) covers Tasks
Kanban and Timeline, the three project views and the inspector's dependency picker. On compact
layouts it closes expanded details before selecting a reference. Each `*.reversal` records two
passes of five advances and five reversals, scaled to the available range. Both directions must move.

| Surface             | Movement and observation                                                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tasks Timeline      | Advance 1, 2, 3, 4 and 7 viewport heights, reverse 6, 3, 2, 2 and 4. Cap the base height at 950 CSS pixels. Sample the first animation frame after each assignment. |
| Other five surfaces | Move up to 320 px per frame and sample immediately after assignment.                                                                                                |

Compare `scroll-<view>-<iteration>.json` for the same view and viewport. It records offsets,
assigned and observed movement, frame intervals, mounted and populated rows and uncovered height.
Designed gutters can count as uncovered. The picker counts usable labels and disabled options
with reasons, excluding hidden, inert and locally busy rows.

For Tasks Timeline, `uncoveredPx` measures space without a complete card (title and status)
or group heading. `blankPx` measures space without a title or heading. Metadata counts are
separate. After the second reversal the probe hit-tests a summary label and clicks it. Timeline
must offer an immediate target. Row height changes can shift the original card, so inspect
`originalTargetHit` and verify the inspector against the card actually clicked. Other views
report the first hit and corrective scrolls.

Separate time to a successful hit from click to verified visible DOM. Check task identity and
title, dashboard source paths or the accepted dependency. The probe restores the dependency
source. These observations precede paint. Ordinary List and horizontal Timeline have separate spans.

### Public API

[API mode](tooling/performance/native-api.ts) opens a fresh client each cycle. Discovery,
readiness, subscription and initial target acquisition happen outside the measured spans.

- **`api.scan`** includes the first allocation and every page at limit 100 in the fixture folder.
  Require unique targets in strict path and line order, identical observation fields and a final
  revision matching the latest event. Expect 6,000 nodes in 60 pages or 6,999 in 70.
- **`api.status` setup** creates one plain task with the configured defaults. Allow up to 30
  seconds for matching inbox metadata and a subsequent index notification for that stamp.
  A notification during creation can qualify. Initial publication alone cannot. Verify file
  identity, live and cached bytes and the canonical block and revision before resolving the
  fresh target. Never substitute a sleep, rewrite or second creation.
- **`api.status` timing** covers completion with a fresh ID and five-minute deadline, identical
  replay and final read. Require one committed change, complete snapshots, the original task
  done, no next occurrence or warnings, identical replay JSON and a done read at the receipt
  revision. This measures a prepared source. Immediate calls on arbitrary sources can differ.

Fail stale or incomplete reads, changed observations, wrong counts, resource errors or receipt
mismatches without retrying inside a sample. Release observers and clients even on failure.

### Single-note workloads

[Native edits](tooling/performance/native-command.ts) time a title change and a description
edit that shifts subsequent roots by one line. Target acquisition is untimed. Include the
command, accepted source readback, exact full-file comparison and unchanged populations.

The feature suite times task and prose preparation and application separately. Acquire the
client and sources first. Preparation must preserve bytes and revisions. Apply must preserve
sibling sources. Between task preparation and application, `content.review` stages the plan in
a temporary Command session and checks the edited title and retained child. The session closes
without opening history or saving. The original client applies the plan.

Appending prose before the roots via a section handle must also preserve the
public identities of both duplicate roots and children.

| Note workload    | Required evidence                                                                                                                            |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Paging           | Drain 10,000 lines with BOM, frontmatter, CRLF and emoji at 127 characters per page.                                                         |
| Body search      | Test a hit with two distant terms and an absent query at 262,144, 262,145 and 4,194,304 characters. These limits do not bound blocking time. |
| Continuation     | In a two-source folder, verify continuation before the large source. Time first match, remaining calls and a fresh complete scan separately. |
| Over the ceiling | At 4,194,305 characters require `RESOURCE_LIMIT` and verify that paged reading still works.                                                  |
| Scheduling       | Drain an absent query over all 100 projects, including the 99 without tasks. Repeat with the window hidden only during diagnostics.          |

[Scoped search](tooling/performance/native-note-search.ts) still follows global source order.
Drain empty, incomplete prefix pages before the first hit or refusal. Check `emptyPrefixPages`
and each call in `search-calls-<iteration>.json` alongside whole-operation latency. Premature
completion, unexpected results and observation changes fail the sample.

The hidden test starts with a focused, visible, non-minimized window. Check its ID and visibility
before, during and after in `hidden-window.json`. Restore it before cleanup even on failure.
Timers and throttling stay unchanged. The hide/show frame gap cannot measure foreground response.

## Read the evidence

Find a slow scenario in `report.md`. Check sample count, median, p95, median absolute deviation
and range. Verify the completed work in `summary.json` or per sample in `run.json`. Then locate
the span in the diagnostic trace and inspect CPU frames.

| Artifact                                                  | What to check                                                                                           |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `comparison.md`, `comparison.json`                        | Compatibility reasons, differences, intervals, margins and verdicts in the candidate directory.         |
| `run.json`, `iteration-*.json`                            | Run identity, commit, dirty state, bundle hash and raw samples. Iteration `-1` is the discarded warmup. |
| `settings.json`, `fixture-contents.json`                  | Effective settings and generated Markdown.                                                              |
| `fixture.json`                                            | Hashes, counts, largest root, maximum children, roots per file and UTF-16 and UTF-8 source sizes.       |
| `trace.json`                                              | Open in DevTools Performance. Match User Timing spans to script, layout, paint and garbage collection.  |
| `diagnostics-summary.json`, `cpu-summary.json`            | Hotspots and the complete frame table.                                                                  |
| `renderer.cpuprofile`, `worker-*.cpuprofile`              | Raw CPU profiles for DevTools.                                                                          |
| `memory-*.json`                                           | Renderer and Worker heaps around search readiness, Analysis and panel close.                            |
| `*.png`, `*-dom.json`                                     | Calendar, Kanban, Canvas, Timeline and Analysis outside measured spans.                                 |
| `task-list-scroll-*.json`                                 | Visible height missing populated rows immediately after each List scroll.                               |
| `runtime-errors.txt`, `progress.json`, `failure-dom.json` | Host errors, last attempted scenario and available renderer context.                                    |
| `fixture-reset-failure.json`, `note-apply-failure.json`   | Reset diagnostics or failed receipt checks, source preservation and retained targets.                   |
| `recovery.json`, `host-before.json`                       | Original managed files and native state for recovery.                                                   |

**Responsiveness.** Long tasks cover the renderer. Count entries of at least 50 ms overlapping
a span and clip their duration to the overlap. Unsupported metrics are `null`. Frame gaps use
animation-frame callbacks within the span. They cannot count dropped frames. DOM size counts
panel descendants. Whole-isolate heap samples without forced GC cannot establish RSS,
plugin allocations or a leak.

**CPU attribution.** Sample-weighted estimates include host, harness and profiling overhead.
Inclusive frames overlap. Never sum parent and child times. Worker recording starts after
standalone search and covers UI search onward. Cold startup and standalone queries have wall
times only for the Worker.

Use `source-maps.json` with the saved JS, maps and Worker prefix offset. Require production
`main.js` byte equality and matching live `search-worker.js`. For renderer mapping,
`renderer-sources.json` must bind the script ID and CPU resource URL to one exact occurrence
of the hashed bundle. Exclude wrapper code. The debugger can label the verified script
`plugin:abyss-tasks`. Conflicting URLs and unverified frames stay unmapped. An empty hotspot
list leaves an attribution gap even when timings are valid.

## Restoration and failures

The runner locks the fixture location and journals original files before installing the build,
release CSS and temporary settings. It unloads the plugin and sets aside `rules.json`,
`automation.json` and `automation.json.migrating` so no rules run. On exit it drains pending
work, restores and verifies original files, removes generated files and restores layout,
viewport and debugger state.

**Press Ctrl-C once** to request cancellation between operations and allow restoration.
A timeout bounds the controller's wait. Synchronous renderer work can still be running.
If recovery is necessary, replace `RUN` with the affected output directory.

With a responsive dev vault, run the normal recovery command.

```sh
pnpm run profile --recover docs/performance/RUN
```

If the host is unresponsive, close Obsidian completely before offline recovery. Reopen
`dev-vault-tasks` after restoring files, then restore its layout.

```sh
pnpm run profile --recover-offline docs/performance/RUN
# Reopen dev-vault-tasks before the next command
pnpm run profile --recover docs/performance/RUN
```

Recovery cannot turn a failed run into a valid measurement. Backups and traces may contain
settings or note text. Inspect them before sharing and never commit `docs/`.

## Implementation and references

Extend the [existing suite](tooling/performance/native.ts) when a workload is missing. Specify
what must finish, isolate every changed file, reset between repetitions and collect fresh runs
on both versions. Keep stress cases separate. Command session history stays inactive here.
A scenario that opens it must back up and restore that history separately from `data.json`.
Keep `pnpm verify` as the correctness check.

The [runner](tooling/performance/runner.mts) controls the vault and the separate renderer bundle.
The [driver](tooling/performance/driver.mts) launches each action once through the CLI and checks
a private temporary result file every 50 ms. Serialization and atomic delivery occur outside timed
spans. Ordinary calls have 120 seconds and diagnostics have six minutes. Rejection, missing or
invalid output, timeout or cleanup failure invalidates the run. Never replay a missing response.
A force-killed controller can leave a temporary directory behind.

- Timing and traces · [User Timing](https://www.w3.org/TR/user-timing/), [Long Tasks](https://www.w3.org/TR/longtasks-1/), [CDP tracing](https://chromedevtools.github.io/devtools-protocol/tot/Tracing/)
- Desktop controls · [Electron debugger](https://www.electronjs.org/docs/latest/api/debugger), [viewport override](https://chromedevtools.github.io/devtools-protocol/tot/Emulation/#method-setDeviceMetricsOverride), [owning window](https://www.electronjs.org/docs/latest/api/web-contents#contentsgetownerbrowserwindow), [visibility](https://www.electronjs.org/docs/latest/api/base-window#winhide)
- CPU evidence · [DevTools weighting](https://github.com/ChromeDevTools/devtools-frontend/blob/main/front_end/models/cpu_profile/CPUProfileDataModel.ts), [V8 debugger URLs](https://chromium.googlesource.com/v8/v8/+/refs/heads/main/src/inspector/v8-debugger-script.cc), [CPU frames](https://chromium.googlesource.com/v8/v8/+/refs/heads/main/src/inspector/v8-profiler-agent-impl.cc), [CDP coordinates](https://raw.githubusercontent.com/ChromeDevTools/devtools-protocol/master/pdl/js_protocol.pdl), [esbuild maps](https://esbuild.github.io/api/#sourcemap), [Node SourceMap](https://nodejs.org/api/module.html#class-modulesourcemap)
