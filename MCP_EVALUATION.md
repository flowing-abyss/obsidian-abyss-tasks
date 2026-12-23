# Evaluate the local MCP server

Run the scripted cases without Obsidian or a model subscription.

```sh
pnpm mcp:eval
pnpm mcp:eval --cases search,ambiguous,project-shift,inbox-triage --skill
```

Each case starts the plugin in a fresh mock vault. The official MCP client connects to the
production HTTP handler on a temporary loopback port. Search uses the same engine in process
because the test environment has no browser Worker. The harness closes the client and listener
and unloads the plugin after each case.

## Run with a ChatGPT subscription

Open `dev-vault-tasks` in Obsidian with Abyss Tasks enabled, the CLI available and the ChatGPT
subscription signed in. This run uses the subscription quota. The [subscription bridge](tooling/command-subscription.mjs)
asks the development plugin for model responses. Task operations still go to the disposable
fixture. The CLI accepts only the provider, vault and model shown below for live requests.
There is no API key fallback.

```sh
pnpm mcp:eval --provider chatgpt-plan --vault dev-vault-tasks --model gpt-6-luna --cases dependency-insert,dependency-reverse --max-requests 16
pnpm mcp:eval --provider chatgpt-plan --vault dev-vault-tasks --model gpt-6-luna --cases search,update,completion,creation,project-create,metadata --max-requests 30
pnpm mcp:eval --provider chatgpt-plan --vault dev-vault-tasks --model gpt-6-luna --cases bulk-dates,ambiguous,project-shift,inbox-capture,inbox-tags,inbox-routing,inbox-triage --max-requests 30
```

Omit `--cases` to run the full suite. The request cap applies across the whole run and defaults to 30. It accepts 1 through 60. Each case allows up to eight model steps with automatic retries
disabled. A provider failure or exhausted budget stops the run. Check the report before rerunning
a failed case.

The model receives the user request, server instructions and discovered tools. Add `--skill` to
load `skill://abyss-tasks/SKILL.md` and append its text to the instructions. Repeat the same cases
with and without that flag to compare outcomes. This explicitly supplies the skill and cannot
show whether a client would discover it on its own.

## What counts as a pass

| Case                 | Expected outcome                                                                                                       |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `active-context`     | Read the selected subtask first and report its deadline, even when a sibling has the same title.                       |
| `dependency-insert`  | Read Atlas dependencies and insert Review between Draft and Publish. Preserve Legal, Translate and the Studio project. |
| `dependency-reverse` | Reverse only Draft → Publish after inspecting the current graph. Keep the other prerequisite and branch.               |
| `search`             | Report the Atlas deadline despite the same task title in Studio.                                                       |
| `update`             | Rename the Atlas task and set its due date, preserving its start and child.                                            |
| `completion`         | Complete only the requested parent.                                                                                    |
| `creation`           | Insert two tasks in order, one with a child.                                                                           |
| `project-create`     | Create Festival with its initial task.                                                                                 |
| `metadata`           | Set the configured todo status and numeric budget zero.                                                                |
| `bulk-dates`         | Move all 29 deadlines across the year boundary, including those outside the first page.                                |
| `ambiguous`          | Ask whether to include tasks before any write.                                                                         |
| `project-shift`      | Move project boundaries and dated tasks together, including the subtask.                                               |
| `inbox-capture`      | Capture one Inbox task under the configured policy.                                                                    |
| `inbox-tags`         | Add a tag without moving the task, let the Inbox rule remove its tag and report the two remaining tags.                |
| `inbox-routing`      | Move a root and its child to Atlas and replace the Inbox tag.                                                          |
| `inbox-triage`       | Route two Russian Inbox items to active projects, reuse the relevant tags and leave the completed project alone.       |

Both dependency cases require a successful `get_tasks` read showing the original
Draft → Publish link in Atlas before a single `update_tasks` write. The harness checks
the exact `dependencies` pairs and rejects mixed task edits or refs from Studio.
The response must confirm three link edits for insertion or two for reversal and
return distinct refs for both changed dependents. An uncertain write fails the case
even if the Markdown matches.

Before dispatch, the harness checks the tool, target, destination, fields and values against
the request. A blocked write fails the case. The scorer compares every Markdown file with the
expected result and checks Inbox membership through the public task API. It accepts either
order of the two requested logo tags. Search requires a matching Atlas lookup and a single
correct date in the answer. The ambiguity check looks for a question about moving tasks and
rejects claims that the project already moved. Other cases require a nonempty answer and verify
the resulting state. These checks cannot judge every claim in the final response.

Each run prints one JSON record per case and writes the records under a fresh
`docs/mcp-eval/<run-id>/` directory. Reports include tool names, errors, elapsed milliseconds,
request counts, available token usage and any unexpected synthetic Markdown lines. They omit
credentials, raw model responses, transport headers and tool arguments. A failed check exits
with a nonzero status.
