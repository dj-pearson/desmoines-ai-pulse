# Restaurants

Date: 2026-12-27, second review. Reviewer built none of it. Verdict: web blocked, iOS open, Android open.

## What was wrong

The first round fixed the serious faults: menus any account could write, lists that repeated places, green "Open" labels on places that weren't, and an Android list that stopped at 30. That left six gaps. No page or screen listed closings. Android had no way to save from the list, and its detail page saved to a table web and iOS don't read. A place opening later on a holiday was shown without a caution. The accessibility button covered part of the Area list. No check caught table policies that trust any signed-in account. Nobody had seen the app screens.

## What changed

`restaurant_ledger` is a new read-only database function: one row per announced, opened or closed place, with a date, what the date means, and a source. `/restaurants/new` and a Dining screen in both apps show it, filtered by area and kind. A closing reads "Marked closed", because the stored date is the day it was recorded. On the web a reader follows an area by calendar or RSS feed, with no account. In the apps following is a count of new entries kept on the phone, and the text says so.

Android has a heart on every card, saves to the shared table, and still reads old saves. Holiday wording now covers a place that opens later the same day, on all three platforms. The accessibility button hides while a list is open. `check-rls-role-claims` runs in `validate`.

The review found and fixed these:

- A source address taken from another site went into the calendar feed unchecked. A line break in it could have added calendar entries.
- On a phone, a two-line restaurant name sat on top of the line below it in the closings list.
- The hub fetched up to 200 places to show five dishes. It now asks for 40, or 200 when an area is picked, because the area is filtered in the browser.
- Android kept followed dining areas after sign-out. iOS already cleared them.
- Nothing on the hub said closings exist. Its link now reads "All openings and closings".
- Android's wording had only its own tests. It now reads the same case files as the web.

## Scores

| | Web | iOS | Android |
|---|---|---|---|
| Correctness | 4 | 4 | 4 |
| UI/UX | 4 | 3 | 4 |
| Accessibility | 4 | 3 | 3 |
| Performance | 4 | 3 | 3 |
| Security and privacy | 4 | 4 | 4 |
| Resilience | 3 | 4 | 4 |
| Tests | 4 | 3 | 4 |
| Differentiation | 4 | 4 | 4 |

Correctness: the diffs were read line by line and no known wrong answer remains in ordinary use.

UI and accessibility: the web ledger, its closings and the Follow dialog were rendered at 390 and 1280px in both themes, and axe finds no WCAG A or AA failure in any of the eight. On Android I looked at the builder's rendered screens at normal and double text size; they hold up, apart from a price that can break across two lines at double size. Those renders have no photos and predate the last heading change. TalkBack has not been run, so accessibility is 3. Nobody has seen the iOS screens.

Performance, web: measured on the live site with a slow phone profile (4x CPU, 1.6 Mbps, 150 ms), the hub's main content appears in 1.7 to 2.0 seconds with a layout shift of 0.04, and `/restaurants/new` in 1.3 to 1.4 seconds with none. That is the released version, with the broken cached files bypassed. The new code gives the same shift (0.034) locally. Its local load time, 6.5 seconds, comes from a build without prerendered pages and isn't comparable. Dish query time is unknown. App start, scroll and memory were not measured on either phone.

Resilience, web: the live restaurants page is broken right now where Cloudflare holds bad copies. In a browser from Chicago, `/restaurants`, `/events` and the homepage all showed "Something went wrong", because about 17 script files come back as the homepage. The code fix is on this branch and not released, and the stored copies need a purge.

Tests, iOS: 159 tests ran against stand-ins for Apple's frameworks. The full suite has not run, and none reads the shared ledger cases.

Differentiation: no local rival found in the benchmark dates closings or offers a feed by area. It counts only once the migration is applied.

## Checked

Web and backend: `validate`, the edge type, auth, migration, schema and e2e-lane checks exit 0. 139 Playwright tests over every restaurant spec pass on a production build of the final code, and 324 passed before the last fixes, with layout, accessibility and request-budget specs included. The Deno suites for the ledger (7), menus and dishes (8), opening progress (6), closed flags (8) and the API (5) pass, as do the feed route and policy-rule suites.

Android: compiles, 958 unit tests pass. iOS: every file parses, and the shared symbols were matched to their declarations.

## Unverified

- Production data. None of the three migrations is applied. Nobody has confirmed that visitors can read `restaurant_openings` there; if they can't, its announcements will be missing from the ledger.
- The feeds on Cloudflare or in a real calendar app.
- iOS compile and the full test suite: `ios-ci.yml` has to prove both.
- Android lint, the androidTest compile, R8 and any device.
- The whole web smoke lane.

## Left

Owner: purge the Cloudflare cache and check the Functions quota ([issue 517](https://github.com/dj-pearson/desmoines-ai-pulse/issues/517)). Calendar feeds add to that quota. The release has to apply `20261228011010`, `20261228011110` and `20261228012010` before it merges, and before either app build ships.

Code, in order:

1. iOS: a CI job that captures Dining, filters, the ledger and detail with fixture data in light, dark and the largest text size, then fix what it shows. The current screenshot job uses empty data.
2. Android: the same on an emulator in CI, plus one TalkBack pass and a scroll and start-up measurement.
3. iOS: a test that reads `tests/fixtures/restaurant-ledger-cases.json`.
4. Web: after release, record `search_dishes` size and time for chicken, pho and tacos. If the area search is slow, filter by area in the database.
5. Android: keep the price on one line at large text sizes.
