# Abyss Tasks for MCP clients

Connect Codex or Claude Code to your Obsidian vault. Ask your agent to find a task,
sort the Inbox or reschedule a project. Edits appear in your Markdown notes.

## Connect on desktop

1. Open **Settings → Abyss Tasks → Command mode** and turn on **Enable MCP**.
2. Under **Copy config**, choose [Codex or Claude Code](#client-configurations).
3. Paste the configuration into your client, reconnect and ask "What's in my Inbox?"

Keep the vault open while you work. If two vaults use the same port, change **Port**
in one of them, click **Apply** and copy its configuration again.

By default, any local app can read and edit your tasks and projects. Turn on
**Enable authorization** to require a token. The copied configuration includes
your token, so keep it private.

Syncing plugin settings shares the MCP switch, port and authorization choice across desktops.
Each computer has its own token. If one is missing, click **Regenerate** and update
your client. The server runs only on desktop.

## What you can ask for

| Ask your agent                                      | What happens in Obsidian                           | MCP tool             |
| --------------------------------------------------- | -------------------------------------------------- | -------------------- |
| What’s blocking the task I’ve selected?             | Identifies the selected task or subtask.           | `get_active_context` |
| Which open tasks in Atlas are due this week?        | Finds matching tasks and their deadlines.          | `find_tasks`         |
| Show comments and subtasks for "Print map".         | Shows comments and the subtasks with their status. | `get_tasks`          |
| Add "Buy paper" and "Call Sam" to Inbox.            | Creates two separate tasks.                        | `create_tasks`       |
| Finish "Buy paper" and add the comment "Order 418". | Marks the task done and saves the comment.         | `update_tasks`       |
| When do my active projects end?                     | Lists projects with their end dates.               | `find_projects`      |
| Create Festival with "Book hall" as its first task. | Creates a project note and its first task.         | `create_projects`    |
| Change the Festival budget to 500.                  | Changes only the Budget property.                  | `update_projects`    |

The agent can look up your project statuses, properties and tags before making changes.

## Work on the selected task

Select a task in Abyss Tasks, switch to your AI client and ask "What’s blocking this?"
You can leave Obsidian in the background. If you open a subtask in the details panel
and say "Move this to Friday", the agent can change just that subtask.

You can start from a list, Kanban, Timeline, Canvas, a project, search results,
Analysis or the calendar. Keep the task open if you’re using a calendar dialog.
The agent sees the saved task. Finish editing before you ask about a draft.

The agent calls `get_active_context` each time you refer to your selection. If you
select several tasks, delete the task or change the note enough that Abyss Tasks
can’t identify it, the agent should ask which one you mean. Select one task again
to continue. The selection resets when the plugin reloads.

## Task dependencies

> In Atlas, insert Review between Draft and Publish. Keep the legal approval step.

Find the saved tasks with `find_tasks`. Pass their refs to `get_tasks` and include
`"dependencies"`. You can request children and dependencies together.

```json
{ "refs": ["t_draft", "t_publish"], "include": ["children", "dependencies"] }
```

Each requested task has a `dependencies` object. Its `blockedBy` array lists direct
prerequisites, `blocks` lists downstream tasks and `activeBlockedByCount` counts active
blockers. Follow resolved refs to trace a branch. A link can be `active` or `satisfied`.
Clarify missing or ambiguous IDs before editing. To inspect a child's links, request
that child's ref explicitly.

A page with dependencies covers up to 50 refs and 500 direct connections. Continue with
the same refs and options plus the returned `cursor`. If the graph changes between pages,
start again with fresh refs.

Use `update_tasks` with either `changes` for task fields or `dependencies` for links.
A dependent waits for its blocker. To insert Review, preview the following batch using
the actual refs and a fresh key.

```json
{
  "key": "insert-review",
  "dryRun": true,
  "dependencies": {
    "remove": [{ "blocker": "t_draft", "dependent": "t_publish" }],
    "add": [
      { "blocker": "t_draft", "dependent": "t_review" },
      { "blocker": "t_review", "dependent": "t_publish" }
    ]
  }
}
```

Check the titles, paths and lines in the preview. To save, omit `dryRun` and pass the
returned `expectedGeneration` alongside `key`. An intervening change invalidates the
preview. Each batch accepts 1–100 pairs across `add` and `remove`. Reverse a link by
removing the old pair and adding the opposite pair in one batch. Other links stay intact.

After saving, `changed` counts link edits. The `tasks` array returns a fresh ref for each
verified dependent, up to 40 distinct tasks. Use these refs with `get_tasks` to check the
result. Use `find_tasks` for other refs or when `truncated` is true. Repeating an identical
write with the same key returns receipt counts while the result is cached. If the outcome is
uncertain, check the notes before making another change.

## Sort the Inbox

> Sort my Inbox by active project. Reuse my tags and leave anything unclear for me.

Subtasks move with their parent. A task can also leave the Inbox without moving to
another note. In **Settings → Abyss Tasks → Inbox**, look for
**Remove inbox tag when assigning another tag**.

| Setting | What happens when you add `#task/idea` to a task tagged `#task/inbox` |
| ------- | --------------------------------------------------------------------- |
| On      | The task leaves the Inbox. Its tag changes to `#task/idea`.           |
| Off     | The task keeps both tags and stays in the Inbox.                      |

This example assumes `#task/inbox` is your **Inbox tag**. If your Inbox shows
untagged tasks, moving one to a project can leave it in the Inbox until you add a tag.

## Reschedule a project

If you ask to "move Atlas by a week", the agent should ask whether to include tasks.
Name the dates you want to change to skip that question.

| Request                                              | Dates that change                                                        |
| ---------------------------------------------------- | ------------------------------------------------------------------------ |
| Move only the start and end of Atlas one week later. | Project start and end only                                               |
| Move Atlas and all its tasks one week later.         | Project dates plus start, scheduled and due dates for tasks and subtasks |
| Move all Atlas task deadlines seven days later.      | Task deadlines only                                                      |

Empty dates stay empty. To review a large change first, ask for a preview.
If a request stops halfway through, ask the agent to check what changed before continuing.

## Client configurations

These examples use port `27124` with authorization off. For other settings, use **Copy config**.

**Codex**

```toml
[mcp_servers.abyss_tasks]
url = "http://127.0.0.1:27124/mcp"
```

**Claude Code**

```json
{
  "mcpServers": {
    "abyss_tasks": {
      "type": "http",
      "url": "http://127.0.0.1:27124/mcp"
    }
  }
}
```
