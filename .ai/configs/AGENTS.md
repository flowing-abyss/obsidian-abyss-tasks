# Abyss Tasks

Tasks live in Obsidian Markdown notes. Views share the task index and issue application
commands. Command mode, MCP and external plugins use the versioned API.

## Before editing

- Read `ARCHITECTURE.md` before planning a cross-cutting change. Check the current code.
  Update the map in the same commit if ownership, a public boundary, dependency direction,
  a critical data flow or a persisted source of truth changes.
- For performance-sensitive work, follow `PERFORMANCE.md`. Extend missing scenarios in the
  existing profiler. Run `pnpm run profile` **before changing the product**, then compare
  with `--baseline` under matching conditions using fresh output directories. Treat
  `inconclusive` as unresolved. Keep the usual correctness checks.
- Keep plans, future designs and run artifacts in ignored `docs/`. Never commit it.

## Commands

Use pnpm. See `package.json` for individual checks and supported Node.js and pnpm versions.

| Command | When to use it |
| --- | --- |
| `pnpm dev` | Rebuild `main.js` on save |
| `pnpm build` | Typecheck and build the production bundle |
| `pnpm exec vitest run test/storage-authority.test.ts` | Run one test file by path |
| `pnpm test` | Run the unit suite |
| `pnpm test:ai` | Check agent instructions, hooks and setup |
| `pnpm verify:task` | Check lint, CSS, types, architecture and tests during development |
| `pnpm verify` | Run the full gate before integration |

CI and pre-push select checks through `pnpm run ci`. See `tooling/verify-changes.mjs` for scope.
See `API.md` for the public contract, `COMMAND_EVALUATION.md` for Command mode and Rules tests,
and `MCP_EVALUATION.md` for MCP scenarios.

## Conventions

- Use strict TypeScript and prefer `async/await`. Add tests for behavior changes.
- Extend the existing workflow. Reuse its commands, rendering, controls, menus, state and
  `abyss-*` styles. Finish one usable workflow before adding another view.
- Derive display state from existing task data. New persisted fields need a compatibility
  and migration plan.
- Fix lint and architecture violations at their source. Never weaken checks or add blanket exceptions.
- Never disable, downgrade, bypass, or warn-only an applicable `eslint-plugin-obsidianmd` rule.
  This covers runtime code, `manifest.json`, and `LICENSE`.

| When changing | What to check |
| --- | --- |
| Storage writes | Justify new file, owner and API combinations in `test/architecture/storageAuthority.ts`. Test allowed and rejected cases. |
| Settings | Classify new keys in `test/architecture/settingsOwnership.ts`. Test static and view state routing through the real coordinator. |
| Persistence | Preserve unknown fields and keep session state transient. |
| Pure project models | Pass time and data explicitly. Add new pure modules to `eslint.config.mts`. |
| UI and styles | Use the surface's own document and window. Cancel pending work on disposal. Scope CSS to the plugin and use semantic host tokens. |
| Dynamic CSS | Register producers and consumers in `tooling/css-contracts.mjs` with source-backed tests. |
| Dates | Import host Moment through `src/obsidianMoment.ts`. |

## Verify in Obsidian

Use `dev-vault-tasks` for automated UI and writable smoke tests. Snapshot and restore affected
notes, settings and workspace state. Never deploy to or modify a production vault without
an explicit user request.

`pnpm dev` only rebuilds the bundle. Check the running vault path before copying files.

```sh
obsidian vault="dev-vault-tasks" vault info=path
# Copy updated main.js, manifest.json and styles.css into .obsidian/plugins/abyss-tasks/ in that vault
obsidian vault="dev-vault-tasks" plugin:reload id=abyss-tasks
obsidian vault="dev-vault-tasks" dev:screenshot path=screenshot.png
obsidian vault="dev-vault-tasks" dev:dom selector=".abyss-panel-view" text
obsidian vault="dev-vault-tasks" dev:errors
```

Exercise the changed UI. Inspect screenshots, DOM and captured runtime errors. For layout
changes, test desktop and constrained widths.

## Development Workflow MCP

This repository is bound to **Abyss Tasks**. For “this task”, always call
`get_active_context`. Ask if the selection isn't `active` in this project or is ambiguous.

- Before substantial work, find or automatically create one task per goal.
  Give it a short, self-contained title. Track major milestones as subtasks.
- Read `taskStatuses` from `find_projects` with `include: ["schema"]`. Use
  `statusSymbol` for custom stages.
- Keep the status in sync with the work. Signal when the user's review is
  needed and update it again when work resumes. Close the task automatically
  once the final changes are pushed and all agreed work is complete.
- Keep descriptions to one phrase clarifying the title or a compact line of
  Markdown links. Link only to web pages or vault notes. Omit if unnecessary.
- Comment briefly on request or for key findings and decisions. For longer
  research, link to an Obsidian note in the comment. Skip routine logs.

## Writing and releases

- Use the `humanizer` skill for user-facing prose, including PRs, commit messages and release
  notes. Preserve verified results, compatibility limits and scope. Follow Conventional Commits
  for commit messages and PR titles.
- Edit `README.md` only with the user's explicit request or approval.
- Version bumps, tags and releases require an explicit request. Use `pnpm run release` with
  the requested increment. Never tag manually. Keep the plugin ID `abyss-tasks`.

## CodeGraph

Use ordinary search for local edits. Prefer CodeGraph for unfamiliar code, dependencies and
cross-module changes. Each worktree needs its own index.

Get the checkout root with `git rev-parse --show-toplevel`. Check for `.codegraph/codegraph.db`
there and run `pnpm exec codegraph sync` before a query batch and again after edits. Pass the
absolute root as `codegraph_explore.projectPath` or run `pnpm exec codegraph explore` there.
Fall back to source search if the index is missing, stale or belongs to another worktree,
or if sync fails. `pnpm run codegraph:setup` can create a missing index.
