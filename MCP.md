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
