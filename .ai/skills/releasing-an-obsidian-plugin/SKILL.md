---
name: releasing-an-obsidian-plugin
description: Cuts a release for this Obsidian plugin — bumps the version, runs the canonical verification gate, tags, pushes, and confirms the release actually came out clean on GitHub. Use when the user asks to release, publish, ship, or cut a new version of the plugin.
---

# Releasing an Obsidian Plugin

## Local release

Run this from `master`. The release workflow requires successful push CI on that branch
for the exact tagged commit. A passing PR or feature branch run cannot authorize a draft.

```bash
GIT_SSH_COMMAND='ssh -o ServerAliveInterval=30 -o ServerAliveCountMax=6' \
  pnpm run release patch   # or: minor / major
```

The SSH keepalive prevents an idle connection from closing while the pre-push tests run. It applies only to this command and its child processes, without changing global SSH settings.

**Confirm with the user before running this.** It pushes a commit and a tag to the remote and (via `.github/workflows/release.yml`) creates a draft GitHub release — a one-way action, not a local dry run. (It's a draft — nothing is public until it's manually published; see "What's still manual" below.)

## What it does, in order

1. **`preversion`** runs `pnpm run ci --prepare-release` through the [shared selector](../../../tooling/verify-changes.mjs). It compares the complete release with the previous reachable published stable release, discovered through the existing GitHub CLI. Only explicitly allowed documentation and semantic version-only metadata changes use formatting, official manifest/license lint and metadata checks; code, tests, CSS, dependencies, tooling or uncertain history run the unchanged full `pnpm verify` gate. Missing GitHub CLI/API access, published releases or Git history means full verification. Both routes build fresh release assets and check shipped CSS and development metadata; full verify already owns that build. Aborts here, untouched, if anything fails — no partial release state.
2. **`version`** — bumps `manifest.json`'s `version`, syncs `versions.json` (via `version-bump.mjs`), runs the strict release-ready check on the new version, then stages both files.
3. pnpm's own version step commits (`"<new-version>"`) and tags **without a leading `v`** (`--tag-version-prefix ''`) — the tag must equal `manifest.json`'s `version` exactly; this is what `release.yml` and Obsidian's community-plugin submission process both expect.
4. **`postversion`** — `git push --follow-tags`, which pushes the version commit and tag. The pre-push hook runs `pnpm run ci --pre-push`, consumes every updated ref and compares the full remote-to-local range. New release tags use the previous published baseline; a version commit cannot hide earlier source changes. On `master`, the manifest change triggers full `ci.yml` checks, including tests and the Obsidian preflight. The tag triggers `release.yml`, which waits for that exact commit to pass push CI on `master`. If CI fails, is cancelled or times out, the release stops. After CI passes, the release workflow builds and checks fresh assets from the tagged commit, generates a changelog and opens a **draft** GitHub release with `main.js`, `manifest.json` and `styles.css` attached.

## Automated patch PR

If the user chose GitHub's `Prepare patch release` workflow, run it from `master` and
skip the local version command. Preparation waits for CI on the checked-out base, updates
the three version files and validates the metadata. CI compares the bot's patch commit with
its parent on `master` and checks the PR. After merge, full CI on `master` must pass before
`Tag merged patch release` can tag the verified merge commit. Use that commit and tag
when checking the draft below.

## Verify the draft on GitHub

`pnpm run release` returning success only means the **local** steps and the push worked. The actual release isn't real until the CI it triggered has finished and produced a correct result. Do not tell the user the release shipped until you've checked this.

For a local release, record the commit and tag before switching branches. For a patch PR,
use the merge SHA and version from the tag workflow summary in place of the two Git lookups.

Bash:

```bash
release_sha=$(git rev-parse HEAD)
release_tag=$(git describe --tags --exact-match HEAD)

run_id=$(gh run list \
  --workflow=release.yml \
  --commit="$release_sha" \
  --limit=1 \
  --json databaseId \
  --jq '.[0].databaseId')

test -n "$run_id"
gh run watch "$run_id" --exit-status
```

PowerShell (the bash snippet above does not run as-is in PowerShell — command substitution, `test -n`, and line-continuation syntax all differ):

```powershell
$release_sha = git rev-parse HEAD
$release_tag = git describe --tags --exact-match HEAD

$run_id = gh run list `
  --workflow=release.yml `
  --commit=$release_sha `
  --limit=1 `
  --json databaseId `
  --jq '.[0].databaseId'

if (-not $run_id) {
  throw "No release workflow run found for $release_sha"
}

gh run watch $run_id --exit-status
```

`--commit` filters server-side to runs for that exact commit, so `--limit=1` is safe here — unlike an unfiltered `gh run list --limit=1`, which can return someone else's concurrent run or a stale one.

Then confirm the release exists at the exact tag, with a real changelog body — not an empty one (a broken changelog-builder step still exits 0):

```bash
gh release view "$release_tag" --json isDraft,body,name
```

If the run has not appeared yet, retry the lookup. The release workflow allows two minutes
for the matching `master` CI run to appear and waits up to 30 minutes for completion.
If CI fails, inspect `gh run view <id> --log-failed`. Once CI passes on the same commit,
retry the failed release run. A manual dispatch from `master` also works if only
`.github/workflows/release.yml` differs from the tag. It still builds the original commit
and checks the remote tag before creating the draft. Report a missing run, failed workflow
or empty changelog before publishing anything.

**Do not rerun `pnpm run release patch` after the version commit and tag were pushed.** It may create the next patch release rather than retrying the failed workflow for the existing tag. Diagnose and fix forward instead.

## Release Notes

Use superpowers:humanizer in embedded mode on the draft changelog before it
is published. Check the commit range and actual behavior first; preserve
versions, compatibility limits, migration/rollback instructions, links, and
verified checks. Generated categories are a starting point, not evidence.
Keep the rewritten notes local, then update the authorized draft release with
`gh release edit <exact-tag> --notes-file <local-notes-file>` and read the body
back. Do not edit README unless the release request separately includes it.
Humanizer does not authorize publishing the draft.

## What's still manual

- Open the draft release on GitHub, skim the changelog you just confirmed is real, publish it.
- Obsidian now runs an automated review on every submitted version (security + code-quality scan, results in minutes) — see https://obsidian.md/blog/future-of-plugins/. Before a first submission, or if you want a pre-check beyond what this repo's own `eslint-plugin-obsidianmd` rules already catch, use the developer dashboard's own preview-scan feature on the pushed tag (https://docs.obsidian.md/Plugins/Releasing/Submission+requirements+for+plugins) — it's the same scanner that gates review, and nothing local can fully replicate it.
- First release only: submit the plugin to the community catalog per https://docs.obsidian.md/Plugins/Releasing/Submit+your+plugin.

## If `preversion` fails

Nothing was tagged or pushed — fix the failure, rerun `pnpm run release <bump>`. Don't hand-bump `manifest.json`/`versions.json` to route around a failure; that's exactly the drift `release-check.mjs` and this whole chain exist to catch.
