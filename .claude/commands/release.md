---
description: Open the develop -> main release PR for Des Moines Insider with a filled body
argument-hint: [patch|minor|major]
allowed-tools: Bash(git fetch:*), Bash(git tag:*), Bash(npm run release*), Bash(node scripts/release.mjs*), Bash(supabase db push --dry-run*), Bash(gh pr list:*), Bash(gh pr create:*), Read, Grep, Glob
---

Open the release PR from `develop` into `main`. Bump: **$ARGUMENTS** (patch if empty).
The flow is in CLAUDE.md, "Cutting a release"; this is the sequence.

1. `git fetch --tags origin +refs/heads/main:refs/remotes/origin/main +refs/heads/develop:refs/remotes/origin/develop`.
2. `gh pr list --base main --state open`. If a release PR is already open, stop
   and say which one: two open release PRs is how two releases get one version.
3. Check that `develop` is green: `gh run list --branch develop --limit 10`.
   A red required check on `develop` will be red on the release PR too; say so
   before opening it.
4. `node scripts/release.mjs --$ARGUMENTS --out <scratchpad>/release-body.md`
   (drop the flag for a patch). The first line printed is the title; the file is
   the body. If it says there is nothing to release, stop.
5. `supabase db push --dry-run` (read-only). Report which migrations production
   has not applied. They go on before the merge, and applying them is the
   owner's call: do not run `supabase db push` unless asked to.
6. Open the PR: `gh pr create --base main --head develop --title "<title>" --body-file <file>`.
7. Report the PR link, the version, the pending migrations by name, the edge
   functions that will deploy on merge, and whether iOS or Android source
   changed (a store build is a separate, manual step).

Never merge it, and never push to `main`. The merge is the deploy, and it is the
owner's. Merge method is a merge commit; the `protect-main` ruleset allows no
other.
