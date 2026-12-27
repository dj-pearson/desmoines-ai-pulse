# Restaurants

Date: 2026-12-27. Reviewer built none of it. Verdict: web open, iOS open, Android open.

## What was wrong

Web: a missing `/assets/*` file was answered with the homepage and cached as JavaScript for a year, so `/restaurants` failed in some Cloudflare locations. Any signed-in account could write menus. Sorted lists repeated places. Open-now lost Des Moines rows that had no city. Dish search matched inside words, and "tonight nearby" listed weekly shows on the wrong night.

iOS: closed places could lead a sorted list, an offline start never recovered, "Swipe these" dropped filters, and an owner's hours were credited to Google.

Android: the list stopped at 30 places. A restaurant opened from the map had no phone or hours. Detail showed a green "Open" from the wrong column and sold an invented dining tip. There was no search, area, diet or distance.

## What changed

All three platforms now have an area filter that works for Des Moines, a Nearest sort, hours with a source and check date, a holiday caution, and dish results with menu dates. Closed and merged places are left out of browsing, and sorted lists end on a unique key.

Web and backend also got: real 404s for assets with a live-site check, admin-only menu policies, `search_dishes`, and an `api-restaurants` that omits closed places and returns slug, url and business_status.

iOS also got offline labels and retry, a closure report, an AI label with a date, and ranked search. Android got a rebuilt cache, four explicit detail states, a closure report, a free local guide, and every filter it lacked.

The review found and fixed these:

- Web detail said "Open Now" in green on a holiday, above a line saying the hours were not confirmed.
- From 768px up, the restaurant's name lost the tail of a g or y.
- axe failed the at-a-glance list on detail for invalid markup.
- Android showed a saved copy as the full page when a request failed while connected, so it could say hours were not listed when they were.
- Android did not name paid placements, and showed AI descriptions unlabelled and for closed places.
- Both apps asked for 20 or 40 dish matches and then filtered by town, so a town with a match could show none. They now ask for all 200, and the function no longer sends the long AI write-up with each.
- iOS counted hours age in fractions of a day and web in whole days, so they disagreed on day 30.

## Scores

| | Web | iOS | Android |
|---|---|---|---|
| Correctness | 4 | 4 | 4 |
| UI/UX | 4 | 3 | 3 |
| Accessibility | 4 | 3 | 3 |
| Performance | 3 | 3 | 3 |
| Security and privacy | 4 | 4 | 4 |
| Resilience | 3 | 4 | 4 |
| Tests | 4 | 3 | 4 |
| Differentiation | 4 | 4 | 4 |

Correctness is 4 everywhere: the diffs were read line by line and no known wrong answer remains in ordinary use. A place that opens later on a holiday still says "opens 5 PM" without the caution on cards.

Web UI was viewed at 390 and 1280px in both themes. axe reports no WCAG A or AA failure on the hub, open-now or detail in either theme. The accessibility button covers part of the lowest row of the Area list. The mobile apps get 3 for UI and accessibility because nobody has seen them on a screen, with large text or with a screen reader.

Performance is unverified on all three, so it is 3: no page load, scroll or query time was measured. The web request-budget spec passes.

Security: menu writes need an admin once the migration is applied, and a Deno suite runs the real SQL to prove it. The menu parser and status checker both check for an admin before doing work.

Web resilience stays at 3 until the poisoned cache is purged. The apps handle offline, slow, empty and failed states, covered by unit tests on Android and reviewed by reading on iOS.

iOS tests are 3 because the full suite has not run. The builder ran 145 of them against stubs.

Differentiation is 4: the table stakes are present and dated hours ship on every platform. Dish search is built and stays hidden until its migration is applied. The openings and closings ledger is not built.

## Checked

Web and backend, on the integrated code: `validate` exits 0 and 4538 unit tests pass. After the review fixes: type check, the 873 component and page tests, 63 detail specs and the axe pass. 179 Playwright tests over every restaurant spec plus layout, touch targets and request budget passed before the last markup fix. The edge type, auth, migration and schema checks pass, as do the Deno suites for menus and dishes (8) and the API (5).

Android: compiles, 920 unit tests pass. iOS: every file parses.

## Unverified

- Production. No migration here is applied, and nobody confirmed that `restaurants_within_radius_v2`, `search_restaurants_by_relevance` or `report_restaurant_closed` exist there.
- iOS compile and tests: `ios-ci.yml` has to prove them.
- Android lint, the androidTest compile, R8 and any device.
- The whole web smoke lane. Only the specs above ran.

## Left

Owner: purge the Cloudflare cache and confirm the Functions quota ([issue 517](https://github.com/dj-pearson/desmoines-ai-pulse/issues/517)). The release has to apply `20261228011010` and `20261228011110`; until then the menu hole is open and open-now loses its dish results.

Code, in order:

1. An openings and closings ledger on all platforms, with dates, source, area filter and follow. Web `/restaurants/new` and the app filters list openings only.
2. Save from the Android Dining list. The heart is passed as null, so saving takes a trip into each page.
3. Look at both apps on a device: dark mode, large text, screen reader.
4. Measure the hub and `search_dishes` against production data.
5. The `audit-rls` rule that would have caught the menu policies (WEB-SEC-101, criterion 3).
6. Holiday wording for places that open later in the day, on all platforms.
7. Keep the floating accessibility button off open filter lists.

Outside this module: supabase-kt 3.1.1 sends only the first filter per column, so the Android event date filters in `EventsRemoteDataSource.kt` (lines 90, 103 and 225) probably do nothing. That belongs to events. The ingest cause of the repeated weekly shows is WEB-BE-079 and WEB-BE-082.
