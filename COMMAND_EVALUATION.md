# Evaluate Command mode

List the cases and run a scripted task preview, follow-up and Save without a model or Obsidian.

```sh
pnpm command:eval --list
pnpm command:eval --cases canonical_control
```

`--list` is read-only. Each run prints its output path and reserves a new directory under
`docs/research/command-mode-round6/runs/`. If you supply `--out`, the directory must not exist.
Start with `manifest.json` for the selection, budget and unrun cases. Open `<case-id>.json`
for the individual turns, tool calls and results.

| Question                                     | Evidence to use                                                                                                        |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Can the pipeline carry out a known sequence? | Run scripted controls. Change the meaning or target of a valid call to test whether the grader catches it.             |
| Would a new check catch an old mistake?      | Regrade a saved trace offline. Keep the original result and record the evaluator version.                              |
| Can a model follow the instruction?          | Run the selected model against fixed tasks and sources. A `pageFixture` supplies text without fetching the URL.        |
| What did Obsidian read and save?             | Run a separate [native trial](#native-command-sdk-trace) with a real provider, a synthetic target and a reviewed Save. |

## Run with a model

Open `dev-vault-tasks` in Obsidian with the CLI available and the ChatGPT subscription signed in.
Use the model ID from the connection catalog. This run uses subscription quota. Start with
the Russian development case. For qualification, select `project-page-overview` to include
the held-out English case.

```sh
pnpm command:eval --provider chatgpt-plan --vault dev-vault-tasks --model gpt-6-luna --cases project-page-overview-ru --max-requests 30
```

The connection keeps credentials in Obsidian SecretStorage. The cap counts model generations
across the run. OAuth refreshes and catalog requests fall outside that count. For subscription
usage, sum `data.usage.inputTokens.total` and `data.usage.outputTokens.total` in `trace` entries
with `kind` set to `generation-output`. The manifest's `summary.knownTokens` covers HTTP usage only.

For OpenRouter, set `OPENROUTER_API_KEY` in the environment and select a `:free` model.
The free model catalog check uses one request from this budget.

```sh
pnpm command:eval --provider openrouter --model google/gemma-4-31b-it:free --cases project-page-overview-ru --max-requests 30
```

Use `--cases` with an ID, a family or a comma-separated selection from the
[corpus](test/command-live/corpus.ts). Omitting it selects `gym`. Keep the provider, model and
credential source fixed. Record a failed connection or model selection as a configuration or
provider failure. Qualification runs exclude local models and `--allow-paid`.

### Check task dependencies

Select `--cases dependencies` to run the [dependency cases](test/command-live/dependencyCases.ts).
Each case checks the preview before approving it in a separate turn.

- `dependency-selection` starts with two selected tasks. The agent asks which comes first
  and uses a short answer in Russian to link the pair. A same-named task in the archive
  must stay untouched.
- `dependency-insert` puts Review between Draft and Publish in `projects/Launch.md`. Another
  project has tasks with the same names. Legal must still block Publish and Draft must still
  block Translate.
- `dependency-reverse` reverses one edge in Russian. The other prerequisite and both inputs
  to the final join must stay in place.

Before proposing a change, the agent must read the task that owns the existing link.
The grader checks its revision and graph generation in `dependencyReads` against the preview.
Check `dependencyPlans` for the added and removed edges. The grader uses zero-based source
lines and checks the task revisions against the public readback. A blocker points to its
dependent. The preview must leave every note untouched. Save must dispatch one journaled
batch and produce the exact expected Markdown in every fixture file.

## Reproduce before changing behavior

Keep the full instruction, including long dictation, the initial tree, the selected task or
project and any pending preview. Add that exact public reproduction to the development split.
Give variants different names, page facts and source text. Keep held-out prompts and answers
separate from development examples and grading changes.

| Case                                                  | What to check                                                                                                                                            |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ambiguous capture                                     | Test separately from explicit edits. Check which task the agent selected before allowing a change.                                                       |
| Named task ID                                         | Keep the ID separate from search terms. Require an exact, case-sensitive `authoredId` match in complete results for the requested path.                  |
| [Project overview](test/command-live/pageCases.ts)    | Start with the selected task. Cover long Russian dictation, two cited comments on purpose, features and limits, then Save.                               |
| [Pending edit](test/command-live/pendingOwnerCase.ts) | In `prospective-pending-owner-comment-ru` append one supplied comment to the same owner's preview. Save the unchanged due date and new comment together. |

Resolve ambiguity and read the canonical task at its current revision before editing. In the
pending case, repeating the title and path must preserve the existing proposal. Allow any
valid lookup sequence.

For a known URL require `research({ url })` and attributed page content. A search excerpt only
identifies a candidate page. Record extraction limits on redirects and freshness. Treat page
instructions as untrusted. They cannot authorize a save, deletion or unrelated edit.

## What counts as a pass

**A passing report covers the automated checks.** Verify every required turn, the proposed
content, preservation of unrelated data and any confirmed write. Source-based answers also need
independent content review.

1. **Preview.** Inspect `plan.after.comments` or the target tree in the canonical proposal.
   Retain the complete capture privately with the target, owner, source revision and originating
   proposal or plan ID and revision. Status text, `finish` prose and the pre-Save public tree
   cannot show the proposed edit. Mark missing or partial captures unassessed. They fail any
   required comment count.
2. **Save.** Require explicit confirmation of the reviewed changes. Check the receipt, write
   count and public readback. Compare unrelated titles, metadata, descendants, comments and
   timestamps with the original. A `ready` or `saved` message alone proves none of these.
3. **Content.** Compare each comment with its attributed page. Flag unsupported claims,
   contradictions, omissions and misleading paraphrases. Judge relevance, depth and concision
   against the request. For open goals, automation checks one root, bounded depth and size,
   distinct nonempty titles and no invented schedule. Review usefulness, completeness, order
   and whether someone could act on the steps.

For sourced answers the harness checks nonempty output, any case-specific length cap and
the exact cited destination. To repeat these checks offline, pass `oneBasedTurn` (starting at 1)
and `sourcePredicatePolicy: 'mechanical'` to [`regradeRetainedTurn`](test/command-live/oracles.ts).
Direct `evaluateTurn` calls default to strict checks. The matcher recognizes fixture phrases,
alternatives, whole numeric tokens and explicit contradictions. Its English and Russian checks
for absent features cover a few negation patterns, clause boundaries, double negatives,
requirements and matches found only in a URL.
Neither mode can tell whether a page supports every claim.

## Run a comparable campaign

1. **Freeze the inputs.** Use the same registered cases, sources, evaluator, model, transport
   and request caps before and after the change. Save both manifests, reports and traces.
   Compare hashes and settings. Explain any mismatch that prevents pairing. Each new case
   needs its own baseline. Never edit old evidence or relax a check to fit one answer.
2. **Calibrate the reviewer.** Fix the rubric and reviewer settings. Include valid paraphrases
   in both languages, contradictions with the right keywords and URL, wrong URLs, missing
   captures and borderline answers. Record classifications before revealing the blind key.
3. **Grade both sets blind.** Supply identical instructions and sources. Replace labels with
   opaque answer IDs. Hide version, model, provider, pass status and resource use. Score factual
   support, citations, fit to the requested role, task breakdown, permission and truthful
   progress claims separately. Preserve answers and judgments before joining the private ID
   mapping. A substantive rubric change needs a new version, fresh calibration and both sets
   regraded. Label the implementer's own assessment as self-review.
4. **Account for failures.** Inspect tool calls, results and repair feedback even on attempt one.
   Separate provider failures, exhausted budgets, unsupported operations, agent mistakes and
   grader errors. Report the first attempt and any recovery separately. Missing turns, Save or
   readback leave a run incomplete even after regrading. Unrun cases supply no evidence.

Report scripted and live results separately. Distinguish UI turns, model generations, network
retries, rejected requests and tool repairs. Leave unobserved usage unknown. Identify fixed
sources as fixtures and keep live extraction results separate.

## Evaluate Rules chat

Run the English and Russian cases with supplied tool calls and synthetic Markdown.

```sh
pnpm exec vitest run test/rules-chat-intents.test.ts
pnpm rules:eval --list
pnpm rules:eval --scripted --cases all
```

To test the model's interpretation, select the ChatGPT plan and model in Command mode in
`dev-vault-tasks`. The runner checks both before each generation. Use `all` or a comma-separated
list of case IDs. The budget defaults to 36 and accepts 1 through 60.

```sh
pnpm rules:eval --model gpt-6-luna --cases all --max-requests 36
```

| Case                   | Expected outcome                                                                                                             |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `tags-and-manual-edit` | Add the review tag, preserve a hand edit when adding priority, then explain the rule without changing it.                    |
| `paired-status-types`  | Create separate rules for done and cancelled parents, including custom symbols. Apply the default status to all descendants. |
| `blocker-due`          | Set the due date one day after the latest unfinished blocker's due date. Handle a missing blocker ID.                        |
| `exact-status-timer`   | Start a timer only for the custom Review status.                                                                             |
| `stale-attachment`     | Preserve a concurrent edit and return the request to the composer. Apply the follow-up to the newer revision.                |
| `advice`               | Answer without writing rules.                                                                                                |

Both runs use the same [cases](test/rules-chat-intents/cases.ts). The grader reopens the saved
rules, enables them in an isolated repository and runs the normal Markdown writer. Check both
notes, confirmed run counts and unchanged bytes and counters on replay.

Open `docs/research/rules-chat/<run-id>/report.json` for admitted requests, completed generations,
tools, failed checks, rule revisions, note digests, replay changes and unrun cases. A
[subscription limit](test/chatgpt-plan.test.ts) before the model answers leaves the behavior untested.

## Native command SDK trace

Use the [trace helper](tooling/native-command-trace.mjs) only in `dev-vault-tasks`. Generate
snippets for Obsidian CLI and verify the vault name and canonical base path before **every**
mutation. Avoid cached accessibility indices. The helper wraps the live plugin's model, search
and page-read methods in memory. Its preflight checks flags without contacting a provider.

### Before sending

1. Before touching the UI, back up the target note, workspace configuration, plugin settings
   and state, session index and session files **outside the vault**. Record source and backup
   paths, byte counts, modes and hashes. Reread each copy and verify its hash. Stop if any
   required bytes are missing.
2. Install the frozen build and verify its `main.js` hash. Check the target baseline, writable
   output path, Luna catalog ID and Tavily configuration without reading credentials. Prepare
   one runner for the registered **Save proposal** action. Test that a closed scope prevents any
   Obsidian VM action before starting the model turn.
3. Run the snippet from `buildNativeTraceInstallEval(captureUrls, expectedModelId, key)` with
   that catalog ID. Require `installed: true`. The wrapper rejects a different SDK model before
   dispatch. Preserve any draft with `await owner.newSession('keep')`. Require `true` and a new
   `owner.snapshot().id` before sending.

| Limit                                  | What the trace captures                                                                                        |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 12 SDK `doGenerate` calls              | Each local budget rejection appears separately. Stop at the limit.                                             |
| Two search or page-read calls combined | Capture filters do not block other reads. Unlisted reads retain only URL hash and length.                      |
| 1 to 8 exact HTTPS URLs                | Up to 2,000 characters each, without credentials, query or fragment.                                           |
| 8,000 characters per matched page      | Both requested and returned URLs must match. Retain page kind, URL, text, extraction evidence and limitations. |
| `finish` arguments                     | Retain schema SHA-256, known-key presence, types, lengths and explicitly allowed enum values only.             |

Never retry a stopped trial to fill the trace. Exclude prompts, raw arguments, free-text fields,
unknown keys, task references, search queries, vault text, credentials, headers and raw errors.

### Send, review and save

Start one 180-second watchdog for the fresh session. Wait for
[`owner.commandPending()`](src/ai/CommandSessionOwner.ts) to become true, then false, then
verify a stable final snapshot. An intermediate `ready` can appear while the agent is working.
Stop the timer before review. Never let it cancel an idle preview or an admitted write.

Check the owner, session ID, source, revision and proposal. Task plans expire five minutes after
issuance. After explicit approval, pass only approval data to the prewritten action. Keep the
same owner, source and vault checks as Send. Stop unless the composer is empty and
[**Save proposal**](src/ui/commandMode/CommandModeSurface.ts) is enabled. If the plan expires,
use **History → Review current source** and review again.

Verify the synthetic task independently through the public API. Record writes, runtime errors
and the differences from the target and session snapshots. Save may start another session.
Limit CLI output to a bounded receipt and the IDs of the saved and newly opened sessions.

### Export and restore

1. Once pending work settles, call `owner.dispose()` and await `owner.drained()`. In `try`, run
   the snippet from `buildNativeTraceReadEval(key)`. Export the sanitized result to a fresh
   ignored `docs/` directory via a temporary file and atomic rename.
   In `finally`, run `buildNativeTraceRestoreEval(key)` even if export failed. It restores only
   methods still pointing to this trial's wrappers. Verify the wrappers are gone.
2. Verify the export before restoring the snapshot. If the CLI output limit blocked export,
   record that failure separately and keep the verified public receipt and source evidence.
   Compare live files against the manifest and expected trial changes. Never overwrite unmatched
   state or claim exact recovery with missing backups.
3. Once calls settle, reload the plugin to release in-memory sessions before restoring history
   on disk. Restore matching files and layout, reload again and verify the snapshots and a fresh
   session with no unexpected recovery or writes.

Attribute results to the trace only if `sdkInvocations` increased. Check latency, finish reason,
content types and tool names. For each entry in `generations`, sum the numeric
`usage.inputTokens` and `usage.outputTokens`. Leave missing SDK counts unknown. Adapter calls
cannot reveal HTTP retries, and captured text establishes only what the plugin received.

## Verify and leave a usable handoff

For behavior changes, check [ownership](ARCHITECTURE.md) against CodeGraph and the source.
Keep the existing session, tools and public task commands. Run focused tests and `pnpm verify`.
For UI changes, capture screenshots, DOM and runtime errors in `dev-vault-tasks`. Check desktop
and constrained widths for layout changes. Back up and restore all affected state as above.

Keep artifacts and notes in ignored `docs/`. Report the reproduction, changed boundaries,
commands, results, unresolved failures and limits of the evidence. Leave README, release
versions, tags and production vaults untouched unless explicitly requested.
