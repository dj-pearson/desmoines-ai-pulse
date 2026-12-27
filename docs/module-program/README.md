# Module program

Every user-facing and backend module of Des Moines Insider is audited, planned,
built and signed off separately on web, iOS and Android. The improvement loops
(`docs/improvement-loops/`) work across the product by lane and never declare
anything finished. This program does: a module is done on a platform when a
reviewer who did not build it says so against the rubric below.

- `modules.json`: the inventory. `npm run check-module-inventory` fails when a
  route, screen or edge function belongs to no module.
- `status.json`: the verdict per module and platform. `STATUS.md` is generated
  from it.
- `BENCHMARK.md`: what competitors do per module, with sources. The bar for the
  differentiation score.
- `reports/<module>.md`: audit findings, plan, what was built, the review.

`prd.json` stays the one backlog. Work a review leaves open becomes a story
there, not a list here.

## One module

1. **Audit.** One read-only agent per platform. Every finding cites file:line and
   says how a user, attacker or owner would hit it.
2. **Plan.** The manager agent opens the cited code, throws out findings that are
   wrong or already fixed, and writes one plan per platform in priority order. A
   feature that matters on one platform is considered on all three.
3. **Build.** One agent per platform in its own worktree. Database and edge
   function changes belong to one named builder so contracts change once.
4. **Review.** The manager agent reads the diffs, runs the checks, looks at the
   rendered page where it can, scores the rubric and returns `pass` or a punch
   list. A punch list goes back to step 3.

## Rubric

Eight dimensions, 0 to 5: correctness, UI/UX, accessibility, performance,
security and privacy, resilience (offline, slow, empty, error), tests, and
differentiation against `BENCHMARK.md`.

| Score | Meaning |
|---|---|
| 5 | The reviewer looked for something better and could not name it |
| 4 | Ships with pride; only polish left |
| 3 | Works, and a demanding user would notice what is missing |
| 2 | A user hits a defect in normal use |
| 0-1 | Broken or absent |

Verdicts:

- `pass`: every dimension at 4 or more, no open defect a user would hit, and no
  code change left that is worth more than polish.
- `blocked`: the code meets the bar and something outside it does not (a store
  console setting, an owner decision, missing production data). The blocker is
  named and has an `on-dj` issue.
- `open`: neither. The next round starts from the punch list.

A score is about what was verified. A dimension nobody could check is written
`unverified - <reason>` and counts as below 4, never as a pass.

## What can be verified in a cloud session

| Platform | Here | Needs GitHub Actions |
|---|---|---|
| Web | type check, lint, vitest, Playwright, screenshots | |
| Backend | function type check, Deno lane, migration parse | behaviour against production |
| Android | compile and unit tests once Gradle's cache is warm (Maven Central rate-limits shared cloud IPs; wait it out). The session's `android-check.sh <worktree>` runs both offline, one at a time | `android-ci.yml`: lint, R8, emulator tests, screens |
| iOS | `swiftc -frontend -parse` on every file (syntax only) | `ios-ci.yml`: the real compile, tests, screens |

Both mobile workflows can be dispatched on any branch, and the repository is
public, so macOS minutes are free.

### Looking at the app screens

```bash
node scripts/app-screens.mjs <branch> <ios|android> <new folder>
```

It starts the `screens` job on that branch, waits, and unpacks the pictures. The
branch has to be pushed and has to contain that job. Allow about 25
minutes for Android and TIME_IOS for iOS. Read the images with the Read tool; do not score UI, accessibility or performance of an app module
without them.

- `home_light.jpg`, `home_dark.jpg`, `home_large-text.jpg`: one per screen in
  light, dark, and the largest text (iOS AX5, Android font scale 2.0).
  `home-2_dark.jpg` is the same screen one swipe further down.
- `accessibility.txt`: Apple's accessibility audit or Google's Accessibility Test
  Framework, for the top of each screen. Findings never fail the run.
- `notes.txt`: a screen that could not be reached or never showed its content.
  That does fail the run, and the pictures still arrive.
- `requests.log`: what the app asked for. A 404 line is a missing fixture.

iOS runs one simulator per appearance, so its text files carry the appearance in
their names (`notes_dark.txt`).

The rows are invented and come from `scripts/app-screens/rows.mjs`, served by
`fixture-server.mjs` on the runner. Both apps are built against that address, so
there is no fixture code in either app. To photograph another screen, add it to
`ios/DesMoinesInsiderScreens/ScreenTests.swift` or
`android/app/src/screens/java/com/desmoines/aipulse/screens/ScreensTest.kt`.

Two things these pictures cannot show. Android's map is blank under its
controls, with no tiles or pins, because CI has no Maps key, and its paywall has no prices, because the emulator is not
signed in to Play. And a screenshot says nothing about frame rate or launch time.
