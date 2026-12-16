# Abyss Tasks API v1

Obsidian plugins can read and update tasks, projects and notes, and subscribe to changes.
For TypeScript, copy the standalone [api.d.ts](api.d.ts) into your project.

## Connect and read a page

Look up `this.app.plugins?.plugins?.['abyss-tasks']` in Obsidian. Check that the instance has
a callable `getApi` before passing it to `firstOpenPage`. Use your own plugin ID as `consumerId`.

```ts
import type * as Abyss from './api';

async function firstOpenPage(provider: Abyss.TasksApiProviderV1) {
  const opened = provider.getApi(1, { consumerId: 'my-plugin' });
  if (!opened.ok) return opened;
  const client = opened.value;
  try {
    if (client.info.apiVersion !== 1) throw new Error('Unsupported API version');
    const ready = await client.ready();
    if (!ready.ok) return ready;
    return await client.tasks.list({ statuses: ['open'], limit: 20 });
  } finally {
    client.dispose();
  }
}
```

A successful read returns `{ ok: true, value }`. Handle failures by `error.code` and fall back
to `error.category` for unfamiliar codes. If you reuse a client, dispose it on plugin unload.

## Methods

`tasks` means `client.tasks`. Reads, writes and `ready` accept a final optional `{ signal }`.

| Call                                                                           | Purpose                                                                                                                                |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `provider.getApi(1, { consumerId })`                                           | Open a v1 client in your plugin's request namespace.                                                                                   |
| `client.info`                                                                  | Inspect the API and plugin versions, provider epoch, capabilities and current limits.                                                  |
| `client.ready()`                                                               | Wait for initialization. A later read can still be incomplete.                                                                         |
| `client.subscribe(listener)`                                                   | Receive the current state immediately and later invalidations. If `result.ok`, call `result.value()` to unsubscribe.                   |
| `client.dispose()`                                                             | Release this client, its subscriptions and pending reads.                                                                              |
| `tasks.list(query?)`                                                           | Page through `items`. Combine `path` or `folder` with `statuses`, `tagsAll` and inclusive `dates` filters.                             |
| `tasks.get(target)`                                                            | Read one current task occurrence.                                                                                                      |
| `tasks.resolve({ authoredId })` or `tasks.resolve({ source: { path, line } })` | Look up a `🆔` value or a vault-relative path and zero-based line. On success, `value.type` is `found`, `not-found` or `ambiguous`.    |
| `tasks.statuses()`                                                             | List checkbox symbols and their mappings to `open`, `in-progress`, `done` or `cancelled`. `defaultForStatus` marks the default symbol. |
| `tasks.complete(input)`                                                        | Mark a task done using its configured completion and recurrence rules.                                                                 |
| `tasks.setStatus({ ...input, symbol })`                                        | Apply a configured symbol. Preserve a literal space.                                                                                   |
| `tasks.toggleCompletion(input)`                                                | Reopen a done task or complete an unfinished one.                                                                                      |

## Reading tasks

Snapshots are immutable. Dates use `YYYY-MM-DD`. A `target` identifies one occurrence and can
expire. After a provider reload, reconnect and resolve the task again. If an authored ID matches
several tasks, confirm the intended occurrence before writing.

For a consistent scan, subscribe before reading the first page. Pass `nextCursor` as `cursor`
with the same filters and limit. Check that every page has the same `ObservationV1` and that
it still matches the latest event. On an intervening change, `STALE_CURSOR` or `INCOMPLETE_READ`,
discard the pages and restart.

| Optional call         | What to pass                                                                                                                  |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `tasks.search(input)` | Required `query` plus list filters. Set `fields` to `title`, `body` or `all` and `matchScope` to `node` or `subtree`.         |
| `tasks.tags(input)`   | An optional `folder`, `path` or `prefix` to page through task tags.                                                           |
| `tasks.tree(input)`   | A task `target`. Read its description and page through direct entries in source order. Expand incomplete children separately. |

## Task dependencies

Use `blockedBy` to see what a task is waiting for and `blocks` to see which tasks depend
on it. If Publish is waiting for Draft and Legal, completing Draft leaves one active blocker.

| Optional call on `client.tasks`               | Purpose                                                                        |
| --------------------------------------------- | ------------------------------------------------------------------------------ |
| `dependencies({ target, expectedRevision? })` | Read a task and its direct dependencies in both directions.                    |
| `previewDependencies({ add, remove })`        | Validate the changes and inspect the tasks in each pair.                       |
| `editDependencies(input)`                     | Save the same changes with the preview's `generation` as `expectedGeneration`. |

Each resolved link includes the other task and a `state`. The link is `active` while both
tasks are open or in progress and `satisfied` otherwise. Check for `missing` or `ambiguous`
IDs even when `activeBlockedByCount` is zero.

To follow a chain, call `dependencies` with the next task's `target`. Check that the
observations match across reads. A read fails if coverage is incomplete or the task
has more than 500 direct links.

### Change the order of tasks

To insert Review between Draft and Publish, read all three tasks and replace the original
link in one request. Publish still depends on Legal. For each task or subtask, pass the
`target` and `revision` from the latest read.

```ts
async function insertReview(
  client: Abyss.TasksApiV1,
  draft: Abyss.TaskDtoV1,
  review: Abyss.TaskDtoV1,
  publish: Abyss.TaskDtoV1,
  requestId: string,
  approve: (preview: Abyss.TaskDependencyPreviewV1) => Promise<boolean>,
) {
  const endpoint = (task: Abyss.TaskDtoV1) => ({
    target: task.target,
    expectedRevision: task.revision,
  });
  const edge = (from: Abyss.TaskDtoV1, to: Abyss.TaskDtoV1) => ({
    blocker: endpoint(from),
    dependent: endpoint(to),
  });
  const change = {
    remove: [edge(draft, publish)],
    add: [edge(draft, review), edge(review, publish)],
  };
  const { previewDependencies, editDependencies } = client.tasks;
  if (!previewDependencies || !editDependencies) throw new Error('Dependencies unavailable');
  const preview = await previewDependencies(change);
  if (!preview.ok) throw new Error(preview.error.message);
  if (!(await approve(preview.value))) return;
  const request = {
    ...change,
    expectedGeneration: preview.value.generation,
    requestId,
    expiresAt: Date.now() + client.info.limits.maxRequestWindowMs,
  };
  return editDependencies(request);
}
```

Pass both `add` and `remove` with 1–100 pairs in total. Use `[]` for an empty list.
To reverse a link, remove the original pair and add it with `blocker` and `dependent` swapped.

Each pair must identify two distinct tasks and appear only once. Add only new links and
remove only existing ones. The preview checks for cycles and limits each edited task to
500 direct links. Save new tasks before linking them. Abyss Tasks assigns IDs as needed
and preserves unrelated Markdown.

The receipt records the effects of the write. Read the tasks again to verify their links.
On a conflict, refresh the tasks and preview the changes again. Follow the
[status change recovery rules](#changing-a-status). If the outcome is uncertain, check
each affected note before retrying.

## Preparing a task edit

Check for the optional methods below on `client.tasks`.

1. For a new task, read `creationPolicy()` for the configured prefix, default tags and Inbox
   behavior. For an edit, pass `target: task.target` and `expectedRevision: task.revision`
   from a fresh read.
2. Call `prepare(input)` to get a revision-bound plan. Inspect `before` and `after`. To expand
   a tree, call `tree` with the task target, `plan: plan.target`, `expectedPlanRevision: plan.revision`
   and `side` set to `before` or `after`.
3. Commit with `create` for new tasks or `apply` for edits. Pass `plan: plan.target`,
   `expectedPlanRevision: plan.revision`, `requestId` and `expiresAt`. Check the receipt before retrying.

## Changing a status

Use a fresh task and a unique request ID for each operation. Set the acceptance deadline in
Unix milliseconds. The revision covers the entire task block and its status rules. For
`setStatus`, **read the task before calling `statuses()`** so a settings change invalidates
the captured revision.

```ts
declare const client: Abyss.TasksApiV1;
declare const task: Abyss.TaskDtoV1;
declare const requestId: string;

const input = {
  target: task.target,
  expectedRevision: task.revision,
  requestId,
  expiresAt: Date.now() + client.info.limits.maxRequestWindowMs,
};
const result = await client.tasks.complete(input);
```

On success, inspect `result.receipt.effects` and `result.receipt.recovery`. A recurring task
can produce a separate `next` occurrence. Snapshots of the original and next task are optional.
On failure, read `error`, `effects` and `recovery` directly from the result. An accepted write
can finish after cancellation or disposal.

| Recovery                               | Next step                                                                                   |
| -------------------------------------- | ------------------------------------------------------------------------------------------- |
| `none`                                 | No recovery is requested.                                                                   |
| `retry-same-request`                   | Repeat the same call with the original input before `expiresAt` in the same provider epoch. |
| `reread`                               | Fetch the current task before deciding what to change.                                      |
| `reconcile`, expiry or provider reload | Check what took effect before issuing a new request.                                        |

Within one provider epoch, matching requests with the same `consumerId` and `requestId`
share the accepted outcome, including failures. Reusing an accepted ID for a different
method returns `REQUEST_ID_REUSED`.

## Projects

Check `client.projects` first. Earlier v1 providers expose only task methods. A project is a
permitted Markdown note matching the user's project query, even if it has no tasks. The panel
can stay closed.

| Call on `client.projects`                                                              | Purpose                                                                                                |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `schema()`                                                                             | List the vault's statuses, field IDs, types, writable flags and suggestions.                           |
| `list({ limit?, cursor? }?)`                                                           | Page through summaries by path, with status, root counts and tracking totals.                          |
| `get(target)`                                                                          | Read current project detail, including note tags and configured fields.                                |
| `resolve({ path })`                                                                    | Look up an exact vault-relative Markdown path. Check for `found` or `not-found`.                       |
| `create({ name, statusId?, fields?, ...request })`                                     | Use the configured folder, collision policy and initial task section.                                  |
| `update({ target, expectedRevision, statusId?, fields?, ...request })`                 | Apply status and fields together to one note.                                                          |
| `createTask({ target, expectedRevision, title, ...request })`                          | Insert a root task from a single input line, using dashboard placement, prefix and lifecycle settings. |
| `moveTask({ target, expectedRevision, taskTarget, expectedTaskRevision, ...request })` | Move a subtree using dashboard placement. An existing root here yields a checked no-op.                |

Use the same `requestId` and `expiresAt` rules as for task writes. Project creation supports
static templates with core date, time and title substitutions. Executable templates are unsupported.

For a schema-dependent edit, **read the project before calling `schema()`**. Use the captured
revision so a source or configuration change can invalidate the edit. Resolve the path again
after a rename, file replacement or reload. If the index is verifying a changed note and returns
`INCOMPLETE_READ`, retry after the next subscription update.

```ts
async function addProjectTask(client: Abyss.TasksApiV1, path: string, requestId: string) {
  const projects = client.projects;
  if (projects === undefined) return;
  const found = await projects.resolve({ path });
  if (!found.ok || found.value.type !== 'found') return found;
  const project = found.value.project;
  return projects.createTask({
    target: project.target,
    expectedRevision: project.revision,
    title: 'Review the draft',
    requestId,
    expiresAt: Date.now() + client.info.limits.maxRequestWindowMs,
  });
}
```

Project progress counts roots. Page through `tasks.list({ path: project.path })` to include
children. Task and project pages share one subscription. When combining pages or checking
project membership, subscribe first and verify the final observation and project revision.

### Fields and statuses

After `const result = await projects.schema()`, check `result.ok`. Select entries in `result.value.fields`
with `kind === 'field'` and `writable === true`. Pass `{ fieldId: field.id, value }` for each
change. IDs can include `start`, `end`, `description` and `property:<configured-name>`.
Use a suggestion's typed `value` or another value of the same type. `displayName` is a label.

| Field                        | Accepted value                                                           |
| ---------------------------- | ------------------------------------------------------------------------ |
| `text`, `number`, `checkbox` | A string, a finite number or a boolean, respectively                     |
| `list`                       | An array of strings or finite numbers                                    |
| `tags`                       | An array of strings                                                      |
| Custom `date` or `datetime`  | `YYYY-MM-DD` or a local ISO date and time, respectively                  |
| Built-in `start` and `end`   | `YYYY-MM-DD` or an ISO datetime, optionally with `Z` or a numeric offset |

Omit a field to preserve it. Pass `null` to clear it. Empty strings and empty arrays are invalid.
Submitted strings, including descriptions and array items, cannot contain CR, LF or NUL.
Authored frontmatter can still return multiline text. Reads distinguish absent and unsupported
values from valid values such as `0` and `false`.

Pass `statusId` separately using an ID from `result.value.statuses`. Use `null` to clear it.
Omitting it on creation selects the configured default or, if blank, the first choice. Summaries
distinguish absent, configured, unrecognized and unsupported statuses.

Name, progress, tracking and aggregated note tags are read-only. A configured frontmatter tags
field can be writable. Missing bindings, ambiguous keys and unknown property-definition versions
can restrict reads and writes.

### Receipts and recovery

Accepted project writes return a receipt even on failure. An identical retry before expiry in
the same epoch replays it. Each delivery rechecks access to each project and task reference.
You may receive only opaque targets and revisions, or no references even after a confirmed write.

For a move, inspect **both** `destinationCopy` and `sourceRemoval`. Each can be `unchanged`,
`committed` or `unknown`. If the copy committed but removal is unconfirmed, both notes may
contain the subtree. Reread both permitted notes before moving or deleting anything. A failed
project creation can also leave a new folder behind.

### Limits

Read `client.info.projectLimits` for the current values.

| Limit                     | Initial value              |
| ------------------------- | -------------------------- |
| Assignments per write     | 64                         |
| Items per field           | 256                        |
| Text value                | 16,384 UTF-16 code units   |
| Normalized write          | 65,536 bytes of UTF-8 JSON |
| Project result            | 262,144 bytes              |
| Retained project requests | 4 MiB of payloads          |

Oversized schemas, details and pages return `RESOURCE_LIMIT`. Try a smaller page for list reads.
The target and cursor capacities and lifetimes in `client.info.limits` apply separately to
tasks and projects. Both share client lifetimes, consumer IDs and request quotas.

## Notes

Check `client.notes` and the relevant entries in `client.info.capabilities` before using
optional features. Frontmatter and task blocks stay protected.

| Call on `client.notes`          | Purpose                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------ |
| `search(input)`                 | Find permitted notes.                                                                            |
| `read(input)`                   | Page through a note or section. Pass `nextCursor` as `cursor` with the same selector and limits. |
| `prepare(input)`                | Preview creation or an edit.                                                                     |
| `create(input)`, `apply(input)` | Commit the reviewed plan using the task write protocol.                                          |

Find the section in `value.segments`. Check `canAppend` or `canReplace` and pass its `target` as
`operation.section`. Read every page of the section before replacing it.

### Create a note

For template-first creation, `plan.creationPreview.requestedBody` and `plan.after` show the
text to append. The template runs on creation. Read the saved note for its final contents.

With `notes.create.collision`, choose how preparation handles an occupied path.

- Omit `collision` or pass `'reject'` to require the exact requested path.
- Pass `'suffix'` to try up to 100 numbered alternatives in the same directory, from `Name 2.md`
  through `Name 101.md`.

Review `plan.path`. If another file takes that path before commit, prepare and review again.
The commit never overwrites the file or chooses a different destination.

### Revise a preview

With `notes.prepare.refine`, call `prepare` with `kind: 'refine'`, `plan: plan.target`,
`expectedPlanRevision: plan.revision` and `operation`. The plan keeps its target and deadline.
Use the returned revision for the next change or commit. A rejected change leaves the previous
proposal available.

- **Existing note.** Use the original revision-bound section handles. `append` extends the pending
  text and `replace-section` corrects it, preserving other pending sections. Up to 20 disjoint
  editable ranges commit in one validated write. For one range, inspect `plan.section`,
  `plan.before` and `plan.after`. For several, `plan.sections` gives each range's full before
  and after text. The top-level preview includes unchanged gaps. Preview and retention limits
  still apply.
- **New note.** Only `operation: { type: 'replace-body', text }` is valid. It replaces the authored
  body while keeping the path, title substitutions and static template.

### Verify a saved edit

With `notes.apply.section`, a successful receipt may include an opaque `section` reference.
Call `notes.read({ selector: { section: receipt.section } })` and compare the returned note target
and revision with `receipt.note`. The reference scopes readback only and expires on source changes.

The receipt keeps storage effects even when a current note or section reference cannot be
verified. **Never repeat creation just because readback failed.**

Older providers accept the original calls but reject unsupported collision and refinement
inputs. Older consumers can ignore optional result fields. Existing calls have no removal
deadline. Saved files remain ordinary Markdown and need no migration.
