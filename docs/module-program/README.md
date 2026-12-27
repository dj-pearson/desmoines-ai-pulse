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
| Android | compile and unit tests once Gradle's cache is warm (Maven Central rate-limits shared cloud IPs; wait it out) | `android-ci.yml`: lint, R8 |
| iOS | `swiftc -frontend -parse` on every file (syntax only) | `ios-ci.yml`: the real compile and tests |

Both mobile workflows can be dispatched on any branch, and the repository is
public, so macOS minutes are free.
