# Continuous improvement loops

Several agents improve Des Moines Insider (web, iOS, Android) at the same time.
Each agent owns one **lane** and ships **one improvement per loop**. Work that
doesn't fit one loop is split, and the next loop in that lane picks it up from
the handoff note.

Run one loop by hand with `/improve-loop <lane>`. Run a round across lanes with
a Workflow (one agent per lane, each in its own worktree), or on a schedule.

## Lanes

| Lane | Owns | prd.json prefixes |
|---|---|---|
| `events` | Event discovery, detail, calendar feeds, ingestion quality, submissions | `WEB-FEAT` (events), `XPLAT` (events) |
| `restaurants` | Restaurant discovery, detail, open-now, menus, dietary, deals | `WEB-FEAT` (restaurants) |
| `ui-ux` | Visual polish, interaction, empty/error states, accessibility (WCAG 2.1 AA) | `WEB-UX` |
| `performance` | Bundle size, LCP/CLS/INP, query count, caching, egress | `WEB-PERF` |
| `security` | RLS, edge-function auth, secrets, CSP, abuse limits, privacy | `WEB-SEC`, `WEB-AUTH`, `WEB-LEGAL` |
| `seo-geo` | Meta, structured data, sitemaps, internal links, AI-answer (GEO) content | `WEB-SEO` |
| `marketing-growth` | Acquisition, retention, email, referral, advertiser funnel, business claims | `WEB-ADS`, `AOS-PROSPECT`, `AOS-MANAGE` |
| `features` | Accounts, notifications, personalization, enterprise/admin features | `WEB-FEAT`, `WEB-BE` |
| `reliability` | Tests, CI lanes, data quality, observability, ops runbooks | `WEB-QA`, `WEB-CI`, `WEB-OPS`, `WEB-QUAL` |
| `ios` | `ios/` SwiftUI app: parity, crashes, UX, App Store compliance | `IOS-AUDIT-*`, `XPLAT` (iOS half) |
| `android` | `android/` Kotlin app: parity, crashes, UX, Play compliance | `AND-AUDIT`, `XPLAT` (Android half) |

Each lane has a file in `lanes/` with its mission, the paths it owns, and its
**handoff** section: the in-flight multi-loop item, if any.

## The backlog

`prd.json` at the repo root is the one backlog. Don't start a second one. A
story is open while `"passes": false`. New findings become new stories using the
lane's prefix and the next free number.

## One loop

1. **Resume or pick.** If the lane file has a handoff, continue it. Otherwise
   pick the highest-priority open story in the lane's prefixes. If none fits,
   audit the lane's paths for the single most valuable gap and add it as a story.
2. **Size it.** One loop is one reviewable commit (rough ceiling: ~400 changed
   lines, one concern). Bigger than that, split it: do slice 1 now, write the
   rest as a handoff in the lane file (what's done, what's next, the files,
   the trap you found).
3. **Reproduce, then change.** Bugs get reproduced first. Follow `CLAUDE.md`:
   server decides money, backward-compatible migrations and edge functions,
   `safeStorage`, `handleError`, no `any`.
4. **Verify.** Run the checks that cover what you touched (below). Never skip,
   disable or loosen a test or baseline to get green.
5. **Record.** Mark the story `"passes": true` with a `notes` line saying how
   it was verified, or add the new stories you found. Update the lane file's
   loop log (one line) and handoff.
6. **Commit.** Conventional commit with the story id, e.g.
   `fix(events): ... (WEB-FEAT-035)`. One loop, one commit.

## Checks by area

| Touched | Run |
|---|---|
| `src/**` | `npx eslint <files>`, `npm run type-check`, the `check-*` scripts named in `validate` that relate to the change |
| `supabase/functions/**` | `npm run type-check:functions`, `npm run check-edge-auth`, Deno tests for that function if present (no Deno here: `npm i deno` in the scratchpad, then `DENO=<that dir>/node_modules/.bin/deno node scripts/run-deno-lane.mjs <name>` runs every lane step whose line contains `<name>`, or the whole lane with no name. It adds `--no-lock` and an import map that points esm.sh URLs at the same npm packages, since esm.sh is blocked here. A new esm.sh URL reached by a suite fails at import: add it to `scripts/deno-container-import-map.json` at the version deno.lock resolves) |
| `supabase/migrations/**` | `npm run check-migrations-parse`, `npm run check-migration-order`, and `npm run check-schema` when code reads a new column or RPC: register it in `PENDING_MIGRATIONS` in `scripts/check-schema-usage.mjs` until types.ts is regenerated |
| A user journey | the relevant spec in `tests/`; if it should guard the journey, add it to a CI lane (`npm run check-e2e-lanes`) |
| `ios/**`, `android/**` | No Xcode/Gradle in cloud sessions. Keep changes small, mirror existing patterns, and say plainly in the notes that it was not compiled |

`npm run validate` is the full gate (~3.5 min cold). Run it before a round is
pushed, not in every loop.

## Running a round in parallel

Agents in the same round work in separate git worktrees and must not edit
`prd.json` or each other's lane files; they return their story updates and the
orchestrator applies them once, which avoids nine-way merge conflicts in one
JSON file. Each agent commits in its worktree; the orchestrator cherry-picks
the commits onto the round branch, runs `npm run validate`, and pushes.

### Round runbook (what the scheduled task does)

The rolling branch is `claude/continuous-improvement-loops-76i72u`. Rounds stack
on it so each round sees the last one's `prd.json` and handoffs; a PR into
`develop` takes whatever has accumulated. If that branch's PR has merged,
restart it from `develop` (or `main` if there is no `develop`).

1. `git fetch origin`, check out the rolling branch, `npm ci`.
2. Run the saved workflow `improvement-loop-round` with
   `{ repo, lanes: [all eleven], date, trailers, base }`, where `base` is
   `git rev-parse HEAD` of the rolling branch.
3. Save its result array to a scratch file and run
   `node scripts/merge-loop-round.mjs <results.json> <landed.json>`. It assigns
   real ids to new stories (lanes name them `<PREFIX>-NEW-<lane>` so parallel
   lanes cannot collide), cherry-picks each lane's commit with the placeholder
   rewritten, takes the lane's version on a lane-file conflict, and skips a
   lane on any other conflict.
4. Remove the agent worktrees, then `npm run validate`, `npx vitest run`,
   `npm run check-edge-types` and `npm run check-edge-auth` (the last two are
   not in `validate`, and each has caught a lane regression that it missed).
   When a ratchet reports files now under their baseline, shrink it
   (`--update`) so the gain can't quietly come back.
   If either fails, find the lane commit that broke it, `git revert` it, drop
   that lane from `<landed.json>`, and re-run until both pass. Then
   `node scripts/apply-loop-results.mjs <landed.json>`.
5. Add a row to the round log, commit `docs(prd): record improvement-loop round N`,
   push, and remove the agent worktrees (`git worktree remove --force`).
6. Smoke lane, in the background while the next round's agents work:
   `npx vite build` (placeholder `VITE_SUPABASE_*`), then
   `npx playwright test -c <config> --project=chromium-desktop --retries=1`
   against the pushed head (about 18 minutes for 810 tests). Use a config that
   serves on its own port, not 4173, so it never reuses a lane agent's preview
   server; `playwright.smoke.config.ts` reads `PLAYWRIGHT_TEST_BASE_URL` but its
   webServer port is fixed. A failure is fixed or its lane commit reverted in
   the next merge. Rounds 10-12 shipped a required-lane break (WEB-QA-052) that
   validate and vitest cannot see.

### Drain mode

Lanes that may define and fix their own stories keep the open count flat: rounds
20-26 closed about 10 stories each and logged nearly as many, so open went
151 -> 146 over seven rounds. Pass `mode: "drain"` to `improvement-loop-round`
to work the existing backlog only. Each lane takes an open story or commits
nothing, no "found and done" story is created, and a lane may log at most one
new story, only for a defect a user would hit.

### Continuous mode

The scheduler's minimum interval is one hour, and a round takes about 30
minutes, so the scheduled session runs rounds back to back instead of one per
fire. Only one session may run rounds at a time; `scripts/loop-lock.sh` holds
that lock as the remote branch `loops-lock`.

- On start: `scripts/loop-lock.sh acquire <session-id>`. Exit 1 means another
  session is running rounds; stop immediately and report "lock held".
- Before every round: `scripts/loop-lock.sh refresh <session-id>`. If it exits 1,
  another session took over; stop.
- Before each round, `git fetch` and fast-forward the rolling branch.
- Stop starting new rounds 4 hours after the session began, then
  `scripts/loop-lock.sh release <session-id>`. The next hourly fire takes over.
- A lock with no heartbeat for 75 minutes counts as abandoned.

## Round log

| Date | Branch | Lanes | Result |
|---|---|---|---|
| 2026-11-07 | claude/continuous-improvement-loops-76i72u | events, restaurants, ui-ux, performance, security, seo-geo, marketing-growth, ios, android | 9 commits; 5 stories closed, 4 split with handoffs, 12 new stories. validate exit 0, vitest 2737/2737 |
| 2026-11-07 | claude/continuous-improvement-loops-76i72u | all eleven | 11 commits; 8 stories closed, 3 split, 7 new stories. validate exit 0, vitest 2794/2794 |
| 2026-11-07 | claude/continuous-improvement-loops-76i72u | all eleven | 11 commits; 8 stories closed, 3 split. validate exit 0, vitest 2808/2808 |
| 2026-11-07 | claude/continuous-improvement-loops-76i72u | all eleven | 11 commits; 8 stories closed, 3 split. validate exit 0, vitest 2833/2833 |
| 2026-11-07 | claude/continuous-improvement-loops-76i72u | all eleven | 11 commits, no merge conflicts; 9 stories closed, 2 split. validate exit 0, vitest 2857/2857 |
| 2026-11-07 | claude/continuous-improvement-loops-76i72u | all eleven | 11 commits; 8 stories closed, 3 split, 10 new. Three lanes picked WEB-FEAT-041; renumbered to 042/043. validate exit 0, vitest 2909/2909 |
| 2026-11-08 | claude/continuous-improvement-loops-76i72u | all eleven | 11 commits (features hand-merged over a ui-ux conflict); 10 stories closed, 1 split. validate exit 0, vitest 2958/2958 |
| 2026-11-08 | claude/continuous-improvement-loops-76i72u | all eleven | 11 commits (reliability hand-merged over a schema-baseline conflict); 10 closed, 1 split; check-edge-types fixed. validate exit 0, vitest 2993/2993 |
| 2026-11-08 | claude/continuous-improvement-loops-76i72u | all eleven | 11 commits, all merged by script; 9 closed, 2 split. validate exit 0, vitest 3036/3036, check-edge-types clean |
| 2026-11-08 | claude/continuous-improvement-loops-76i72u | all eleven | 11 commits, all merged by script; 9 closed, 2 split. validate exit 0, vitest 3072/3072, check-edge-types clean |
| 2026-11-08 | claude/continuous-improvement-loops-76i72u | all eleven | 11 commits; 9 closed, 2 split; log-error discarded-error fix and baseline 106 -> 94. validate exit 0, vitest 3113/3113 |
| 2026-11-08 | claude/continuous-improvement-loops-76i72u | all eleven | 11 commits, 1 reverted (features duplicated events on WEB-FEAT-058); 9 closed, 1 split. validate exit 0, vitest 3147/3147, edge checks clean |
| 2026-11-08 | claude/continuous-improvement-loops-76i72u | all eleven | 11 commits, all by script; 10 closed, 1 split. validate exit 0, vitest 3187/3187, edge checks clean; smoke run in background |
| 2026-11-08 | claude/continuous-improvement-loops-76i72u | all eleven | 11 commits, all by script; 11 closed. validate exit 0, vitest 3212/3212, edge checks clean; round-13 smoke 809 passed, 1 flaky |
| 2026-11-08 | claude/continuous-improvement-loops-76i72u | all eleven | 11 commits, all by script; 11 closed. validate exit 0, vitest 3252/3252, edge checks clean; round-14 smoke 809 passed, 1 flaky |
| 2026-11-08 | claude/continuous-improvement-loops-76i72u | all eleven | 11 commits, all by script; 10 closed, 1 split. validate exit 0, vitest 3299/3299, edge checks clean; round-15 smoke 811 passed, 0 flaky |
| 2026-11-08 | claude/continuous-improvement-loops-76i72u | all eleven | 11 commits; 8 closed, 3 split; duplicate migration version fixed (097 -> 098) and the merge script now renumbers. validate exit 0, vitest 3361/3361, edge checks clean; round-16 smoke 811 passed, 0 flaky |
| 2026-11-08 | claude/continuous-improvement-loops-76i72u | all eleven | 11 commits, all by script; 9 closed, 2 split. validate exit 0, vitest 3427/3427, edge checks clean; round-17 smoke 811 passed, 0 flaky |
| 2026-11-08 | claude/continuous-improvement-loops-76i72u | all eleven | 11 commits; 7 closed, 4 split; script renumbered two migration clashes (099 -> 100, 101); pending-column registration. validate exit 0, vitest 3461/3461, edge checks clean; round-18 smoke 814 passed, 0 flaky |
| 2026-11-09 | claude/continuous-improvement-loops-76i72u | all eleven | 11 commits, all by script (one migration clash renumbered, 102 -> 103); 9 closed, 2 split. validate exit 0, vitest 3544/3544, edge and cron checks clean; round-19 smoke 814 passed, 0 flaky |
| 2026-11-15 | claude/awesome-cannon-5o3hxr | all eleven | 10 commits by script (one migration renumbered, 104 -> 105); ios dropped, it duplicated XPLAT-016 in ForYouService.swift and its sponsored-label work is now the ios handoff. 7 closed, 3 split, 3 new. validate exit 0, vitest 3584/3584, edge checks clean |
| 2026-11-15 | claude/awesome-cannon-5o3hxr | all eleven | 11 commits, all by script; 8 closed, 3 split, 4 new found plus 4 found-and-done. validate exit 0, vitest 3611/3611, edge checks clean |
| 2026-11-15 | claude/awesome-cannon-5o3hxr | all eleven | 11 commits (ui-ux hand-merged over the RestaurantFilters.tsx deletion); 8 closed, 3 split. Type ratchet caught 2 errors in the marketing lane's test, fixed in a follow-up commit. validate exit 0, vitest 3652/3652, edge checks clean; round-21 smoke 813 passed, 2 flaky |
| 2026-11-15 | claude/awesome-cannon-5o3hxr | all eleven | 11 commits, all by script; 9 closed, 2 split. validate exit 0, vitest 3688/3688, edge checks clean; round-22 smoke 841 passed, 0 flaky |
| 2026-11-15 | claude/awesome-cannon-5o3hxr | all eleven | 11 commits, all by script; 10 closed, 1 split. validate exit 0, vitest 3713/3713, edge checks clean; round-23 smoke 842 passed, 0 flaky |
| 2026-11-15 | claude/awesome-cannon-5o3hxr | all eleven | 11 commits, all by script; 10 closed, 1 split. check-error-handling flagged a helper result in the features lane's test as a discarded error; fixed in a follow-up, baseline 94 -> 91. validate exit 0, vitest 3747/3747, edge checks clean; round-24 smoke 845 passed, 0 flaky |
| 2026-11-15 | claude/awesome-cannon-5o3hxr | all eleven | 11 commits, all by script; 10 closed, 1 split. validate exit 0, vitest 3778/3778, edge checks clean; round-25 smoke 848 passed, 0 flaky |
| 2026-11-16 | claude/awesome-cannon-5o3hxr | all eleven, drain mode | 7 commits; ios, android, reliability hit the account's weekly usage limit; seo-geo found no workable story (all need GSC or production). 5 closed, 2 split, 0 new. Two cross-round test breaks fixed in a follow-up. validate exit 0, vitest 3837/3837, edge checks clean; round-26 smoke 850 passed |
| 2026-11-16 | claude/awesome-cannon-5o3hxr | ten (no seo-geo), drain mode | 9 commits, all by script; ui-ux found no workable story. 3 closed, 6 advanced, 0 new. validate exit 0, vitest 3876/3876, edge checks clean; round-27 smoke 851 passed |
| 2026-11-16 | claude/awesome-cannon-5o3hxr | nine, drain mode | 9 commits, all by script; 1 closed, 8 advanced, 0 new. validate exit 0, vitest 3909/3909, edge checks clean; round-28 smoke 851 passed |
| 2026-11-16 | claude/awesome-cannon-5o3hxr | nine, drain mode | 8 commits; restaurants found no workable story. 1 closed, 7 advanced, 0 new. check-schema read a scraper filter against the wrong table; restructured in a follow-up. validate exit 0, vitest 3938/3938, edge checks clean; round-29 smoke 852 passed |
| 2026-11-16 | claude/awesome-cannon-5o3hxr | platform deep dive (6 read-only auditors) | Drain rounds 27-30 closed 5, 3, 1, 1 as the workable backlog ran out. Deep dive filed 33 evidence-backed stories (14 high): WEB-UX-081..083, WEB-FEAT-100..101, WEB-ADS-039..046, WEB-PERF-081..085, WEB-SEO-074..078, WEB-SEC-081..084, WEB-LEGAL-015..016, WEB-BE-061..062, WEB-OPS-025, WEB-QA-063 |
| 2026-12-06 | claude/eager-cerf-hk3pk1 | nine (no events, restaurants), drain mode | 9 commits, all by script; 4 closed (WEB-UX-081, WEB-SEO-075, WEB-ADS-052, XPLAT-013), 5 advanced. App type ratchet 29 -> 28 re-baselined. validate exit 0, vitest 4116/4116, edge checks clean |
| 2026-12-06 | claude/eager-cerf-hk3pk1 | nine (no events, restaurants), drain mode | 9 commits, all by script (one migration renumbered, 010 -> 011); 2 closed (WEB-UX-091, WEB-QA-066), 7 advanced. The new check-fixture-dates caught the ios lane's test fixtures; shifted to past dates in a follow-up. validate exit 0, vitest 4148/4148, edge checks clean |
| 2026-12-06 | claude/eager-cerf-hk3pk1 | nine (no events, restaurants), drain mode | 9 commits, all by script; 3 closed (WEB-UX-082, WEB-SEC-096, WEB-ADS-041), 6 advanced. check-fixture-dates caught the marketing lane's digest test; shifted to past dates in a follow-up. validate exit 0, vitest 4190/4190, edge checks clean |
| 2026-12-06 | claude/eager-cerf-hk3pk1 | nine (no events, restaurants), drain mode | 9 commits (reliability hand-merged over a package.json validate-chain conflict with security); 1 closed (WEB-UX-096), 8 advanced. Lane prompt now asks for check-fixture-dates; no fixture-date breaks this round. validate exit 0, vitest 4201/4201, edge checks clean; smoke on the round-4 head 918 passed, 1 flaky (page-headings skip link), 2 skipped |
| 2026-12-21 | claude/trusting-goldberg-yiodkf | top10-2026-12 initiative, assigned stories (WEB-SEC-112, WEB-OPS-047, WEB-SEO-081, WEB-BE-105, WEB-BE-084, WEB-ADS-044, WEB-FEAT-021, WEB-BE-088) | 8 commits plus one review-fix commit; 1 closed (WEB-BE-105), 7 advanced and waiting mostly on owner steps. One conflict by hand (event-crawler.yml alert). Two Deno contract tests from #506 repaired. validate exit 0, vitest exit 0, Deno lane 223/223, offline suites 103/103 |
| 2026-12-22 | claude/trusting-goldberg-yiodkf | top10-2026-12 initiative, assigned stories (WEB-OPS-036, WEB-OPS-031, WEB-CI-042, WEB-CI-058, WEB-ADS-042, WEB-BE-106, WEB-FEAT-105, LEAP-001) | 8 commits, all clean picks; 1 closed (WEB-CI-058), 7 advanced. Two follow-ups by hand: a crypto inventory entry, and a click-handler guard that tripped the error-before-not-found test. validate exit 0, vitest 4379/4379 after the fix, Deno lane 226/226, offline suites 108/108. Round 1 smoke: 931 passed, 2 skipped |
| 2026-12-22 | claude/trusting-goldberg-yiodkf | top10-2026-12 initiative, assigned stories (WEB-OPS-028, WEB-OPS-032, WEB-BE-083, WEB-BE-082, WEB-BE-080, WEB-BE-088, WEB-ADS-042, WEB-FEAT-105) | 8 commits, all clean picks; none closed, all 8 advanced and most now wait on owner steps only. One lint follow-up. validate exit 0, vitest 4419/4419, Deno lane 228/228, offline suites 110/110, crawler tests pass. Round 2 smoke: 933 passed, 2 skipped |
| 2026-12-22 | claude/trusting-goldberg-yiodkf | top10-2026-12 initiative, assigned stories (WEB-OPS-037, WEB-OPS-031, LEAP-001, LEAP-003, WEB-BE-081, WEB-BE-082, WEB-BE-083, WEB-SEC-112) | 8 commits, one conflict by hand (WEB-BE-082, adjacent lines); none closed, all 8 advanced. Two follow-up commits: review fixes, then a visibility filter and test types that check-event-unpublish and check-edge-types caught (run check-edge-types every round; it is not in validate). validate exit 0, vitest 4447/4447, Deno lane 230/230, offline suites 113/113. Round 3 smoke: 933 passed, 1 failed, 2 skipped; the failure was a timing race in page-headings.spec.ts, fixed |
| 2026-12-22 | claude/trusting-goldberg-yiodkf | top10-2026-12 initiative, assigned stories (WEB-BE-106, WEB-BE-082, LEAP-001, LEAP-003, WEB-FEAT-021, WEB-SEC-112, WEB-BE-083, WEB-BE-088) | 8 commits, all landed clean; none closed, what is left waits on the release and the owner (docs/TOP10_OWNER_SETUP.md). Two follow-up commits for review findings. Filed WEB-BE-107 to 110. validate exit 0, vitest 4466/4466, Deno lane 234/234, offline suites 115/115. Never run `deno test` outside run-deno-lane.mjs without --frozen: it rewrote deno.lock |

Round 4 smoke (2026-12-22): 933 passed, 7 failed, 2 skipped while the round 5 agents shared the machine. Two failures were real (the event_status lookup is a second events request on /music and /sports; the spec now allows exactly that one). Three were Chrome killed for lack of memory, one a race in events-near-me.spec.ts, fixed, one the /events filter bar measured before it had slid away. All 7 pass on rerun. Run smoke after the agents finish, not beside them.

Round 5 smoke (2026-12-22): 943 passed, 0 failed, 2 skipped, run after the agents finished.
