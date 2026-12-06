# Lane: android

**Mission.** The Android app matches the web on core journeys and is ready for Play production.

**Owns.** android/app/**

**Backlog.** Open stories in `prd.json` with prefix AND-AUDIT, XPLAT (Android half). See `../README.md` for the loop.

## Handoff

XPLAT-017's Android half landed 2026-12-06: validate-android-receipt and play-rtdn-webhook build their
user_subscriptions writes with new _shared/googleSubscriptionRow.ts (googleReceiptState,
buildGoogleReceiptRow, playNotificationTransition, buildPlayNotificationPatch), which store an expiry as
'canceled' + canceled_at through _shared/subscriptionStatus.ts. play-rtdn-webhook now answers 500 on a
failed update before play_rtdn_log is written, so Pub/Sub redelivers and nothing is logged 'applied'.
No Android app code changed. Still open on XPLAT-017, neither of it Android's: the Stripe mapping and
AC4's check-* ratchet (no status literal outside the five in a file that writes user_subscriptions);
with the Apple and Google literals gone, the ratchet's remaining blockers are the Stripe writers only.
XPLAT-022's Android half (trial_start/trial_end when paymentState is 2) is the next natural slice:
add a googleTrialColumns spread to buildGoogleReceiptRow, and decide what play-rtdn-webhook should do,
since its patch has the purchase (paymentState) but SUBSCRIPTION_PURCHASED is the only type that
starts a trial.

AND-AUDIT-047 (restaurant hours column) slice 1 of 2 landed 2026-12-06: Restaurant decodes hours_json and
business_status (business_hours and dietary_options, neither a restaurants column, are gone) and
data/model/RestaurantHours.kt ports iOS RestaurantHours (periods to weekly intervals, merge, Central week
minute, closing-soon, next-opening label, CLOSED_* and unvisitable-lifecycle overrides). isOpenNow/isOpenAt
keep their Boolean? shape, so the list badge and both Open now filters pick it up unchanged; openStatusText
now reads the web/iOS line ("Open until 10 PM"). Slice 2 (AC4) landed the same day:
check-mobile-schema-usage.mjs now reads the keys of 20 table-backed models (10 per platform, MODEL_TABLES)
through scripts/lib/mobileModelKeys.mjs and fails on a key that is neither a snapshot column, an
allowlisted client-side field (MODEL_KEY_ALLOWLIST: android VotingCategory.vote_count), nor added by some
migration. Keys a migration adds but the 2026-08-24 snapshot lacks (hours_json, business_status, time_tbd,
attractions.slug, the four reservation columns) print as "unverified", not pass and not fail; a snapshot
refresh turns them into plain columns. events.description is baselined on both platforms
(.github/mobile-schema-baseline.json modelKeys). What remains:
  - AC3, iOS half only. tests/fixtures/restaurant-hours-cases.json (22 rows: hours_json, an ISO instant
    with offset, business_status, lifecycle, expected {status, closesAt, nextOpensAt, line} in the web's
    names) is now read by android RestaurantHoursFixtureTest.kt (all 22, parameterized) and by
    src/lib/__tests__/restaurantHoursFixture.test.ts (the 18 with no override, through web
    resolveOpenStatus), so the expectations are the web's answers. RestaurantHoursTest.kt kept only the
    non-row cases. Left: an XCTest that reads the same file (bundle it as a test resource, or read it by
    #filePath relative to ios/DesMoinesInsiderTests) and maps OpenStatus to the same four names; the
    row cases in RestaurantHoursTests.swift can then go. That is ios/ code, so it belongs to the ios lane;
    Android's part of AC3 is done.
  - AC5 device check: with the Dining tab never opened, adb am start https://desmoinesinsider.com/restaurants/open-now
    and confirm the list is non-empty during Central business hours and rows show Open/Closed badges. The
    trap: if every row is unknown, logcat a row's JSON; a select() that names columns would drop hours_json
    (the direct read and get_rotated_restaurants both return the whole row today).

XPLAT-012 (Android Apple Sign-In) is code-complete; two things close it, and neither is code:

1. Owner step: the hosted Supabase project's redirect allowlist (Auth > URL Configuration) must accept
   `com.desmoines.aipulse://auth-callback?flow=oauth`. The recovery redirect
   (`...?flow=recovery`) already works, so a wildcard entry may already cover it; if it does not, GoTrue
   falls back to the Site URL and the Apple sign-in finishes on the website instead of in the app. That
   is the failure to look for.
2. Device check: tap Continue with Apple on an Android build, finish in the browser, confirm the app
   comes back signed in with "You're signed in." and that an Apple-only account lands on its existing
   profiles row.

AND-AUDIT-027 (Add to Calendar rules) is code-complete and JVM-tested; one device check closes it.
On an Android build with Google Calendar, tap Add to Calendar on (a) a timed event with no end_date,
expecting a 3-hour block in Central time, and (b) a time_tbd or 19:31:58 row, expecting an all-day
entry on the right date. The trap to look for is (b) landing a day early: all-day intents carry UTC
midnights by CalendarContract's rule, and a calendar app that ignores EXTRA_EVENT_ALL_DAY would show
a 6pm/7pm block the evening before.

AND-AUDIT-028 (Saved-row Add to Calendar) is code-complete; one device check closes it. Upcoming Saved
event rows have an overflow button (MoreVert under the heart) with Add to Calendar and a TalkBack custom
action of the same name; past rows and rows with no parseable date get neither. The intent and the
"No calendar app available." toast now live in util/EventCalendarIntent, which event detail also uses.
On a build: tap the overflow on an upcoming saved row and confirm the calendar insert matches what event
detail's Add to Calendar produces for the same event; with TalkBack on, confirm the row's actions menu
lists Add to Calendar and Remove from saved. The trap: the overflow sits inside the card's clickable, so
if a tap on it opens event detail instead of the menu, the IconButton is not consuming the click.
(Past rows now also get the overflow, holding Share only; see AND-AUDIT-033.)

AND-AUDIT-033 (Saved-row Share and Remind Me) is code-complete; both slices landed 2026-11-08. Every
Saved event row has Share (util/EventShareText, shared with detail); upcoming rows also have Remind me /
Remove reminder in the overflow and as a TalkBack action, gated by EventReminderTiming.offersReminder,
which event detail's button now uses too. Saved asks POST_NOTIFICATIONS in TabDestinations and shows the
refusal messages (EventReminderTiming.refusedMessage / PERMISSION_DENIED_MESSAGE) in a new snackbar.
Two device checks close it:
  1. Share from a Saved row and from event detail for the same event; the text should match, and the
     link should open event detail on a phone with the app.
  2. On API 33+ with notifications not yet granted, tap Remind me on an upcoming Saved row, allow the
     prompt, and confirm the item now reads Remove reminder; open the event and confirm detail shows the
     bell as set, cancel it there, go Back, and confirm the row reads Remind me again. The trap: the
     Saved ViewModel outlives the trip to detail, so if the row still says Remove reminder, the
     LaunchedEffect(Unit) refreshReminderIds call in TabDestinations is not re-running on return.

Still open under AND-AUDIT-026: a device tap on a real push needs a server-side FCM sender (XPLAT-015).

AND-AUDIT-029 (TBA reminders) is code-complete; one device check closes it. On a build, open a
time_tbd or 19:31:58 row before 9am on its day, tap Remind Me, and confirm the notification arrives at
9:00 Central reading "<title> is today", then reboot and confirm BootCompletedReceiver replays it at
9:00 (the record now carries triggerAtMillis; records from older installs fall back to an hour before).

AND-AUDIT-030 (Des Moines days everywhere) is code-complete and JVM-tested. The day badge, featured
card, related chips, featured-card label, urgencyLabel, map pin colour, Saved past/upcoming split and
Weekend grouping now read the Des Moines day via EventTimeText, and the Weekend fetch is bounded at
Central midnights with an offset. One device check closes it: open Weekend on a Saturday with a 7pm+
show and confirm it sits under Saturday (it used to sit under Sunday, and a 7pm+ Sunday show was not
fetched at all).

AND-AUDIT-031 (preset bounds) is code-complete and JVM-tested. Events tab and Discover presets now go
through EventTimeText.presetBounds (Central midnights with offset, today from America/Chicago), and the
"upcoming" floor in EventsRemoteDataSource.todayIso is Central midnight instead of the device day at
UTC midnight. One device check closes it: after 7pm Central, pick Today on the Events tab and confirm a
tonight 7pm+ show is listed and last night's 7pm+ show is not. The trap: the floor change also drops
last night's late shows from Featured, Related and Nearby until midnight, which is intended; if a list
goes empty in the evening, check the date column on those rows before suspecting the bound.

AND-AUDIT-034 (place share links) is code-complete and JVM-tested. Restaurant, attraction and hotel share
text now ends "Found on Des Moines Insider: <url>" via util/PlaceShareLinks: /restaurants/<slug or id>,
/attractions/<slug> (falling back to the name slug while the slug column may be absent), /stay/<slug>
(no link without a slug). Attraction and Hotel decode `slug` now. One device check closes it: share each
of the three from detail and tap the link on a phone with the app; it should reopen the same screen. The
trap: an attraction whose name collides with another gets a -2 slug from migration 20260919000008, so
if the shared link opens the wrong attraction, the slug column is not in production yet and the name
fallback is in play.

AND-AUDIT-035 (attraction Open on web) is code-complete and JVM-tested. The not-found screen's Open on web
now goes to the loaded row's /attractions/<slug or name slug>, else the opened value if it is a slug, else
the /attractions listing, through PlaceShareLinks.attractionWebUrl; a UUID never reaches the path. One
device check closes it: open an attraction from a favorite or notification whose row has been deleted
(so the screen opens by UUID and shows not-found), tap Open on web, and confirm the in-app web view shows
the attractions listing rather than the web's not-found page.

AND-AUDIT-036 (restaurant open-now in Des Moines time) is code-complete and JVM-tested. Restaurant.isOpenNow
now reads Instant.now() converted to America/Chicago through isOpenAt, so the Restaurants list badge, the
Restaurants Open now filter and the Discover Open now filter all evaluate business_hours on the Central
clock (they all call isOpenNow, which used LocalDateTime.now() in the phone's zone). One device check
closes it: set the phone to Pacific time, open Restaurants when a place opened within the last two
hours Central, and confirm the badge reads Open (it read Closed before). Deals now read the same clock
(AND-AUDIT-037).

AND-AUDIT-037 (deal Active now in Des Moines time) is code-complete and JVM-tested. Deal.isActiveNow reads
the instant in America/Chicago before taking the weekday and minute, so the Deals tab's Active badge and
its Active now filter (both call it with no argument) follow the Des Moines clock, and a window whose end
is before its start (21:00-02:00) runs past midnight on the day it starts, as iOS does. One device check
closes it: set the phone to UTC, open Deals after 7pm Central on a weekday with a weekday happy hour that
ended at 6pm, and confirm it is not marked Active (it used to read the next day's schedule). The trap: a
deal row with start_time but no end_time is treated as all day on its scheduled days, as before and as
iOS does; if one looks active at the wrong hour, check for a missing end_time before suspecting the zone.

AND-AUDIT-038 (article and review dates) is code-complete and JVM-tested. Article.formattedDate and
Review.formattedDate now take the Des Moines day through EventSlug.centralDate (they formatted the +00:00
offset Postgres sends, so anything posted after 6pm/7pm Central was dated tomorrow), an article with no
published_at falls back to created_at as iOS does, and Guides list cards now show "<date> · <n> min read"
under the title as iOS cards do. One device check closes it: open Guides and a guide published in the
evening Central and confirm card and detail show the same, Central, date. Reading time now rounds up as
iOS and web do (AND-AUDIT-039), so a 399-word guide reads 2 min on all three; if a card and the web
disagree by one minute, check the word split (web and Android split on any whitespace, iOS on space,
newline and tab only) before suspecting the rounding.

AND-AUDIT-040 (landing links keep their filter) is code-complete and JVM-tested.
/restaurants/open-now now opens Dining with Open now on (DeepLinkHandler.Destination.RestaurantsOpenNow;
the flag waits in pendingRestaurantsOpenNow until RestaurantsViewModel applies and consumes it), and
/events/near-me opens the Map tab as on iOS. /restaurants/new and /dietary still open Dining unfiltered,
because Android has no new-openings or dietary filter. One device check closes it: tap an open-now link
(push url or adb am start) with the Dining tab never opened, then again with it already open, and confirm
the Open now chip is on both times. The trap: if it is on only the second time, the view model is being
created after MainScreen consumed the destination and the pending flag is not surviving until init.

AND-AUDIT-041 (/events/kids runs the kids rule) is code-complete and JVM-tested. /events/kids now opens Search
with a removable "Kids & family" chip (Destination.KidsEvents; the flag waits in pendingKidsEvents until
SearchViewModel applies and consumes it) and lists upcoming events matching the web's KIDS_EVENTS_FILTER,
sent as one supabase-kt or { imatch } group from util/KidsEventsFilter (held equal to the web by
src/lib/__tests__/androidKidsEventsParity.test.ts). It used to full-text search "kids events". One device
check closes it: open /events/kids (adb am start) and confirm a storytime or children's show with no
"kids" in its title is listed, then remove the chip and confirm Search returns to suggestions. The trap:
if the list is empty and logcat shows a PostgREST 400 "failed to parse logic tree", the double quotes
around each pattern are not reaching the URL intact; the colons and parentheses inside need them.

AND-AUDIT-042 (native event-series screen) is code-complete; slices 1, 2, 3a and 3b landed 2026-11-15.
/events/series/<slug> now opens ui/screens/series/EventSeriesScreen (Route.EventSeries,
"event_series/{slug}") when EventSeries.forSlug knows the slug; an unknown slug, bare /events/series or
an extra segment still opens the web view (DeepLinkHandler.seriesDestination). EventSeriesViewModel calls
EventsRepository.fetchSeriesRows (uncached, logged on failure) then EventSeriesSchedule.build; the screen
shows name and blurb, "<year> dates" with the current edition or "<year> date not announced yet", then
past years newest first with editionSummary; rows with a linkId open event detail, sweep-hidden rows are
plain text; a failed read shows Try again instead of the unannounced line; the toolbar shares
SITE_URL/events/series/<slug>. The row and heading text live in EventSeriesSchedule (currentHeading,
editionSummary, instanceTitle, instanceDetail) and are JVM-tested. One device check closes it: open
/events/series/cloris-awards (adb am start) and confirm past years are listed, a sweep-hidden edition is
plain text, and tapping a linked past row opens its detail. Two traps: if the list is empty and logcat
shows a PostgREST 400, the % in the ilike values is not reaching the URL encoded; if a linked archived
row opens detail as not-found, the by-id read is not returning archived rows (Android's fetchEvent has
no archived_at filter today, so look at RLS; iOS hit this and passes the row it already has instead).

AND-AUDIT-043 (event detail links to its series) is code-complete and JVM-tested. Event detail now
shows "<name> happens every year." and an "Every year's dates for <name>" link under the action buttons
when EventSeries.forEvent places the row in one of the 20 series, as the web's event page does (SEO-043);
the link opens Route.EventSeries. The two strings live in EventSeries.everyYearSentence/everyYearLinkLabel
and androidEventSeriesParity.test.ts holds them to the web's JSX. One device check closes it: open an
edition of Cloris Awards or Panda Fest, tap the link, confirm the series screen opens, then tap a past
row and Back twice to land on the original event. The trap: a venue-qualified series (Jazz in July,
Pumpkin Fest) shows the line only when the venue or location names the place; a row with neither is
not a missing link.

AND-AUDIT-044 (past events on detail) is code-complete and JVM-tested. Event detail now shows
"This event has already happened" under the date, drops the Today/In n days chip and hides Add to Calendar
when util/EventPastState.isPast says the row is over: archived_at set (Event decodes it now), or the web's
isEventOver through EventSeriesSchedule.isOver (end_date, else end of the Central day untimed, else three
hours in). One device check closes it: from /events/series/cloris-awards tap a linked past edition and
confirm the banner shows and Add to Calendar is gone; then open a festival on its second day and confirm
it still offers Add to Calendar. The trap: if a linked archived row opens as not-found instead, the by-id
read is not returning archived rows (look at the events RLS policy), which this change does not touch.

AND-AUDIT-045 (month links) is code-complete and JVM-tested. /events/<month>-<year> opens the in-app web
view of the same URL instead of Home. Month pages go to the web on purpose: every native events read
floors at today in Central, so june-2026 could never be shown natively. One device check closes it: adb am
start https://desmoinesinsider.com/events/june-2026 and confirm the web page opens in the app, not Home.
The trap: if the web view hands off to the system browser instead, its initialHost check is comparing
against a different host spelling (www vs bare). (/events/date-night no longer goes to the web view; see
AND-AUDIT-046.)

AND-AUDIT-046 (native date night) is code-complete and JVM-tested. /events/date-night opens Search on
Events with a removable "Date night" chip (Destination.DateNight; the times wait in pendingDateNight until
SearchViewModel applies and consumes them). util/DateNightFilter holds the web's DATE_NIGHT_FILTER
(category.in.(Music,Comedy,Arts) or the title words, one supabase-kt or { isIn; imatch } group), the 14
Central days and the 4pm-4am Central evening rule, held equal to the web by
src/lib/__tests__/androidDateNightParity.test.ts. Evenings are filtered on the phone from 60 fetched rows,
as iOS does; ?time=all keeps every time. Kids and date night are exclusive (each is its own or() param).
One device check closes it: adb am start https://desmoinesinsider.com/events/date-night and confirm the
chip reads "Date night - Evenings" and every row starts 4pm or later Central, then the same with
?time=all and confirm an afternoon or Time TBA row can appear. Two traps: a PostgREST 400 "failed to parse
logic tree" means the quotes around the imatch pattern are not reaching the URL; an empty evening list
on a busy week means the 60-row fetch is all daytime rows, not a broken filter (check with ?time=all).

AND-AUDIT-017 (unmounted composables) is partly done. The cosmetic and superseded orphans from the
2026-08-29 triage are deleted: ParallaxHeroHeader, BrandedRefreshIndicator, MapPreviewSheet (with
CategoryMapMarker), ToastOverlay (with ToastMessage), AnimatedTabItem, GlassTextField, AppTypography
(AppText, rememberAppTextStyle, AppTextStyle), GlassCard and BrandDestructiveButton. BrandSecondaryButton
was on that list and is now used, so it stays; BackdropBlurScope is a false positive of the scan (it is the
type of LocalBackdropBlurState). The second slice (2026-11-16) found the "wire-ups" were already shipped
another way: SearchScreen's private SearchSuggestions renders Trending chips, the last 5 recent searches
with Clear all, and Recently viewed; SearchViewModel debounces at 300ms; OnboardingScreen draws its own
pill indicator, Skip and Next/Get Started. So SearchSuggestions.kt (TrendingChipsRow, RecentSearchesList,
SuggestionChip, DebouncedQueryState, rememberDebouncedQuery) and the OnboardingPage, OnboardingPageIndicator
and OnboardingNavRow composables were duplicates and are deleted; iOS deleted its own unused
RecentSearchesList the same way (docs/ios-deep-dive/05-search.md S08). PermissionPrimingCard, the one live
piece of OnboardingPage.kt, now sits alone in PermissionPrimingCard.kt. What is left is not a cleanup:
  1. Owner decision (AC4): AffiliateAdBanner, PaywallSheet, SubscriptionTierCard + BillingCycleToggle are
     revenue surfaces; ask before wiring or deleting them.
  2. One wire-up: Modifier.entranceAnimation (iOS uses its twin on Home, Search, Restaurants and
     Attractions). Before wiring it into a LazyColumn, note its Animatable lives in `remember` inside
     `composed`, so an item that scrolls off and back replays the fade; key it per item or accept that.
  3. Leave the Category* colour tokens, StatusWarning and CardShadow (design tokens, per the triage).
A Gradle build is the check these deletions have not had: run :app:compileDebugKotlin once on a machine with
the SDK. The static check found 0 references to any removed name and 0 unresolved project imports, so a
failure there would point at a reference the scan cannot see (reflection or a string-built class name).
Three iOS comments still say they match the deleted Android files (AnimatedTabItem.swift,
ParallaxHeroHeader.swift, BrandedRefreshView.swift); they are iOS-lane files and were left alone.

## Loop log

| Date | Story | Commit | Result |
|---|---|---|---|
| 2026-11-07 | XPLAT-007 | this commit | Android data export wired to export-user-data; 8 classification tests pass on a JVM harness (Kotlin 2.2.10); app module not compiled (no Android SDK) |
| 2026-11-07 | AND-AUDIT-025 | this commit | /neighborhoods and /neighborhoods/<slug> App Links open the native hub and guide; 44 DeepLink JVM tests pass on a stub harness (kotlinc 2.2.10), mutation run fails the 2 new route tests; app module not compiled (no Android SDK) |
| 2026-11-07 | AND-AUDIT-026 | this commit | Push taps now read the iOS payload keys (url, type + id) and reach hotels and articles; 55 DeepLink JVM tests pass on a stub harness (11 new), a mutation dropping the type key and hotel_detail fails 4; app module not compiled (no Android SDK) |
| 2026-11-07 | XPLAT-012 | this commit | Android offers Continue with Apple via the Supabase browser OAuth flow web uses; return lands as AuthCallback.OAuth and is exchanged on the guarded path. 20 AuthCallbackRouter JVM tests pass on a stub harness (4 new; kotlinc 2.2.10), a mutation disabling flow=oauth fails exactly the 4; AuthViewModelTest additions and app module not compiled (no Android SDK, no mockk in cache) |
| 2026-11-07 | AND-AUDIT-027 | this commit | Add to Calendar now uses iOS's rules via a shared EventCalendarEntry: end_date or 3h (was a fixed 2h), all-day on the Des Moines day for time_tbd / 19:31:58 / SeatGeek 03:30 / bare dates, Central time zone. Event decodes end_date, time_tbd, source. 12 JVM tests pass on a stub harness (kotlinc 2.2.10); a mutation making every row timed fails 7. App module not compiled (no Android SDK); no device check |
| 2026-11-07 | AND-AUDIT-029 | this commit | TBA rows get a 9am Central day-of reminder ("is today") instead of one an hour before the 19:31:58 / 03:30 placeholder; detail, cards, map popup and Saved rows show "Time TBA" in Des Moines time via a shared EventTimeText. 13 new JVM tests pass on a stub harness (kotlinc 2.2.10), 12 EventCalendarEntry tests still pass; a mutation using the timed rule for every row fails 5, one formatting in the arrival offset fails 1. EventDetailReminderTest additions and app module not compiled (no Android SDK, no mockk in cache); no device check |
| 2026-11-07 | AND-AUDIT-030 | this commit | Day badge, featured card, related chips, urgency label, map pin, Saved past/upcoming and Weekend grouping read the Des Moines day through EventTimeText; Weekend fetch bounded at Central midnight. 12 new JVM tests pass on a stub harness (kotlinc 2.2.10), 25 existing EventCalendarEntry/EventReminderTiming tests still pass; a mutation reading the UTC day fails 6 of the new 12. WeekendViewModelTest addition and app module not compiled (no Android SDK); no device check |
| 2026-11-08 | AND-AUDIT-031 | this commit | Events tab and Discover date presets are bounded at Des Moines midnights with an offset via EventTimeText.presetBounds (was bare local timestamps PostgREST read as UTC), today comes from America/Chicago, and the upcoming floor is Central midnight. 6 new DatePresetBoundsTest JVM tests pass on a stub harness (kotlinc 2.2.10) with the 37 existing EventCalendarEntry/EventReminderTiming/EventDesMoinesDay tests; a mutation restoring bare local bounds fails 3 of the 6. ViewModels, EventsRemoteDataSource and app module not compiled (no Android SDK); no device check |
| 2026-11-08 | AND-AUDIT-028 | this commit | Upcoming Saved event rows offer Add to Calendar from an overflow menu and a TalkBack custom action, built from the same EventCalendarEntry as event detail via a new shared EventCalendarIntent (intent + no-calendar toast); past and undated rows offer neither. 3 new EventCalendarEntryTest JVM tests pass on a stub harness (kotlinc 2.2.10), 46/46 across the four event-time suites; a mutation ignoring isPast fails exactly the past-row test. Compose UI and app module not compiled (no Android SDK); no device check |
| 2026-11-08 | AND-AUDIT-033 | this commit | Slice 1 of 2: every Saved event row offers Share (overflow item and TalkBack action), and event detail and Saved share one EventShareText whose text now ends with the event page SITE_URL/events/<id>, as iOS shares (it had no link). 5 new EventShareTextTest JVM tests pass on a stub harness (kotlinc 2.2.10), 51/51 across five event-time suites; a mutation dropping the link fails 2. Reminder toggle is the handoff. Compose UI and app module not compiled (no Android SDK); no device check |
| 2026-11-08 | AND-AUDIT-033 | this commit | Slice 2 of 2: upcoming Saved rows offer Remind me / Remove reminder (overflow item and TalkBack action) with detail's timing, so TBA rows get the 9am Central day-of reminder; POST_NOTIFICATIONS asked in the Saved destination, refusals shown in a new Saved snackbar. Detail and Saved share EventReminderTiming.offersReminder / refusedMessage. 6 new EventReminderTimingTest JVM tests pass on a stub harness (kotlinc 2.2.10), 57/57 across five event-time suites; a mutation dropping the past-row guard fails exactly the past-row test. EventDetailReminderTest, Compose UI and app module not compiled (no Android SDK, no mockk in cache); no device check |
| 2026-11-08 | AND-AUDIT-034 | this commit | Restaurant, attraction and hotel shares now end with their site page (/restaurants/<slug or id>, /attractions/<slug or name slug>, /stay/<slug>) through a shared PlaceShareLinks, matching the event share shape; Attraction and Hotel decode slug. 8 new PlaceShareLinksTest JVM tests pass on a stub harness (kotlinc 2.2.10); a mutation linking restaurants by id and dropping the attraction name fallback fails 2. ViewModels, models and app module not compiled (no Android SDK); no device check |
| 2026-11-08 | AND-AUDIT-035 | this commit | Attraction Open on web no longer builds /attractions/<uuid> (the web resolves by slug only, so a UUID-opened not-found screen sent users to a web 404): it uses the loaded row's slug or name slug, else a non-UUID opened value, else the /attractions listing, via a new PlaceShareLinks.attractionWebUrl. 3 new PlaceShareLinksTest JVM tests pass on a stub harness (kotlinc 2.2.10), 11/11 in the suite; a mutation dropping the UUID guard fails exactly the no-UUID test. ViewModel, DetailDestinations and app module not compiled (no Android SDK); no device check |
| 2026-11-08 | AND-AUDIT-032 | this commit | Trip planner start and end dates count from the Des Moines day via a new TripDates.range (EventTimeText.desMoinesToday of the phone's instant), not LocalDate.now(), so a phone on UTC after 7pm Central no longer sends generate-itinerary tomorrow as "today". 4 new TripDatesTest JVM tests pass on a stub harness (kotlinc 2.2.10) with the 52 existing event-time tests; a mutation restoring the device day fails exactly the 2 cross-zone tests. TripPlannerViewModel and app module not compiled (no Android SDK); no device check |
| 2026-11-08 | AND-AUDIT-036 | this commit | Restaurant open/closed now reads the Des Moines wall clock: isOpenNow converts Instant.now() to America/Chicago via a new isOpenAt (was LocalDateTime.now() in the phone's zone), so the list badge and the Restaurants and Discover Open now filters agree with business_hours on any phone. 5 new RestaurantOpenNowTest JVM tests pass on a stub harness (kotlinc 2.2.10); a mutation reading the instant in UTC fails exactly the 4 cross-zone tests. App module not compiled (no Android SDK); no device check |
| 2026-11-08 | AND-AUDIT-037 | this commit | Deal Active now reads the Des Moines clock: isActiveNow converts the instant to America/Chicago before taking weekday and minute (was the phone offset via OffsetDateTime.now()), and a 21:00-02:00 window now runs past midnight as on iOS (it could never match). 2 new DealTest JVM tests pass on a stub harness (kotlinc 2.2.10), 7/7 in the suite; the pre-fix Deal.kt fails exactly the 2 new tests. Existing recurring test inputs moved from Z to -05:00 so they still mean 4pm Central. DealsScreen, DealsViewModel and app module not compiled (no Android SDK); no device check |
| 2026-11-08 | AND-AUDIT-038 | this commit | Article and review dates read the Des Moines day via EventSlug.centralDate (were formatted in the +00:00 offset, so evening posts showed tomorrow); articles fall back to created_at like iOS, and Guides cards now show date and reading time. 8 new ArticleTest and 1 new ReviewTest JVM tests pass on a stub harness (kotlinc 2.2.10), 14/14 across both suites; a mutation restoring offset-day formatting fails 5 of the article tests and the new review test. Compose screens and app module not compiled (no Android SDK); no device check |
| 2026-11-08 | AND-AUDIT-039 | this commit | Guide reading time rounds up (ceil of words / 200, min 1) to match web readTimeLabel and iOS readingMinutes; it truncated, so 201-399 word guides read one minute short on cards and detail. 3 new MarkdownParserTest JVM tests pass on a stub harness (kotlinc 2.2.10), 17/17 across MarkdownParserTest and ArticleTest; restoring truncation fails exactly 2 (rounding boundaries, newline/tab split). App module not compiled (no Android SDK); no device check needed beyond reading a card |
| 2026-11-08 | AND-AUDIT-040 | this commit | /restaurants/open-now opens Dining with Open now on (was the unfiltered tab) and /events/near-me opens the Map tab (was Home), matching iOS. 3 new DeepLinkPendingFilterTest JVM tests pass with the 55 existing DeepLink tests (58/58) on a stub harness (kotlinc 2.2.10); a mutation dropping the pending flag and the near-me case fails the 3 expected tests. RestaurantsViewModel tests, MainScreen and app module not compiled (no Android SDK, no mockk in cache); no device check |
| 2026-11-08 | AND-AUDIT-041 | this commit | /events/kids opens Search with a Kids & family filter that sends the web's KIDS_EVENTS_FILTER as one or-group (was a full-text search for "kids events", which missed storytimes and children's shows); the chip removes it, and the fuzzy fallback is skipped so adult events cannot return. 6 new JVM tests (4 KidsEventsFilterTest, 2 DeepLinkPendingFilterTest) pass with the updated DeepLink suites, 58/58 on a stub harness (kotlinc 2.2.10); a mutation restoring the text search and dropping "family" fails 3. New vitest parity test 4/4, fails on the same mutation. SearchViewModel, SearchScreen, EventsRemoteDataSource and app module not compiled (no Android SDK); no device check |
| 2026-11-15 | AND-AUDIT-042 | this commit | Slice 1 of 3: util/EventSeries.kt ports the web's 20 annual series and normaliseEventTitle (plus forEvent, forSlug, path, titlePatterns); new vitest androidEventSeriesParity.test.ts holds the catalogue and 16 normalise cases equal to src/lib/eventSeries.ts, 3/3 (an alias edit fails it). 7 EventSeriesTest JVM tests pass on a stub harness (kotlinc 2.2.10, JUnit 5.10); a mutation dropping the apostrophe step fails 1, an alias edit fails 1. Not wired to any screen yet; app module not compiled (no Android SDK) |
| 2026-11-15 | AND-AUDIT-042 | this commit | Slice 2 of 3: util/EventSeriesSchedule.kt ports the web's buildSeriesView rules (moderator vs sweep hidden, linkable, eventEnd/isOver, one instance per Central day, editions by year, current/past/unannounced, date labels). 14 EventSeriesScheduleTest JVM tests (the iOS/web cases plus an isOver case) pass with 34 existing EventSeries/EventCalendarEntry/EventDesMoinesDay tests, 48/48 on a stub harness (kotlinc 2.2.10, JUnit 5.10); three mutations (moderator rule off, no live preference, untimed end_date not run to day end) each fail exactly 1. Not wired to a screen; app module not compiled (no Android SDK) |
| 2026-11-15 | AND-AUDIT-042 | this commit | Slice 3a: EventsRemoteDataSource.fetchSeriesRows ports the web/iOS series read (neq is_merged, or of title ilikes via new EventSeries.titleLikePatterns, hidden and archived rows kept, limit 200) and util/SeriesEventRows decodes it lossily into SeriesEventRow. 5 new SeriesEventRowsTest and 1 new EventSeriesTest JVM tests pass with the 48 existing series/calendar/day tests, 54/54 on a stub harness (kotlinc 2.2.10 with the real kotlinx-serialization 1.6.2 plugin and runtime, JUnit 5.10); two mutations (rethrow instead of drop, wrong hidden_at name) each fail exactly 1. Parity vitest extended to pin the read and the 200 against web and iOS, 5/5. Not wired to a screen; data source and app module not compiled (no Android SDK) |
| 2026-11-15 | AND-AUDIT-042 | this commit | Slice 3b (last): native series screen wired. /events/series/<slug> opens EventSeriesScreen for the 20 catalogued slugs (unknown or malformed stays in the web view); EventSeriesViewModel reads fetchSeriesRows through EventsRepository and builds the schedule; current/unannounced, past years, linked vs plain rows, Try again on error, share. 4 new EventSeriesScheduleTest and 2 new DeepLinkWebDestinationTest JVM tests (1 rewritten) pass, 114/114 across the series, calendar, day and three DeepLink suites on a stub harness (kotlinc 2.2.10, JUnit 5.10); mutations (series link back to web, time on untimed rows) fail exactly 3. Route registration checked by the RouteRegistrationTest regexes in node (0 missing). Parity vitest 5/5. ViewModel, screen, nav and app module not compiled (no Android SDK); no device check |
| 2026-11-15 | AND-AUDIT-043 | this commit | Event detail links an annual edition to its native series screen ("<name> happens every year." + "Every year's dates for <name>"), matching the web event page; neither mobile app linked detail to the series. 1 new EventSeriesTest JVM test passes, 9/9 in the suite on a stub harness (kotlinc 2.2.10, JUnit 5.10); parity vitest 6/6 (1 new, pins both strings to src/pages/EventDetails.tsx); changing the link label fails 1 JVM and 1 vitest. Compose screen, nav and app module not compiled (no Android SDK); no device check |
| 2026-11-15 | AND-AUDIT-044 | this commit | Event detail treats an ended or archived row as past, as the web event page does (!isOver && !archived): "This event has already happened" banner (iOS wording), no urgency chip, no Add to Calendar; Event decodes archived_at. 7 new EventPastStateTest JVM tests pass, 122/122 with the series, calendar, day and DeepLink suites on a stub harness (kotlinc 2.2.10, JUnit 5.10); ignoring archived_at fails 2, a start-based rule fails 3. check-mobile-schema OK. Compose screen and app module not compiled (no Android SDK); no device check |
| 2026-11-15 | AND-AUDIT-045 | this commit | /events/date-night and /events/<month>-<year> open the in-app web view of the same URL (was Home, which dropped the link); month archives go to the web because native reads floor at today. 3 new DeepLinkWebDestinationTest tests (10 runs) pass, 125/125 across the series, calendar, day and three DeepLink suites on a stub harness (kotlinc 2.2.10, JUnit 5.10); restoring Home fails exactly 5. Instrumented DeepLinkHandlerTest updated, not run. App module not compiled (no Android SDK); no device check |
| 2026-11-16 | AND-AUDIT-046 | this commit | /events/date-night opens a native Search with the web's DATE_NIGHT_FILTER over 14 Central days, evenings only unless ?time=all, and a removable chip (was the in-app web view); matches iOS IOS-AUDIT-008. 8 new DateNightFilterTest and 2 new DeepLinkPendingFilterTest JVM tests pass, 86/86 across six util suites on a stub harness (kotlinc 2.2.10, JUnit 5.10); a mutation routing date-night back to the web and counting no-time rows as evenings fails exactly 2. New vitest androidDateNightParity 5/5, src/lib/__tests__ 2273/2273, check-mobile-schema OK. SearchViewModel, SearchScreen, EventsRemoteDataSource and app module not compiled (no Android SDK); instrumented DeepLinkHandlerTest updated, not run; no device check |
| 2026-11-16 | AND-AUDIT-017 | this commit | Deleted the 14 cosmetic/superseded orphans from the AC2 triage (6 whole files, AppTypography.kt, GlassCard, BrandDestructiveButton; 968 lines). A static check over android/app/src finds 0 remaining references to any removed name and 0 unresolved com.desmoines.aipulse imports across 1305 (a planted reference fails it); the orphan scan drops 49 -> 35, the rest being revenue surfaces, wire-up candidates, tokens and scan false positives. Not compiled (no Android SDK); no device check needed (nothing reachable changed) |
| 2026-11-16 | AND-AUDIT-017 | this commit | Slice 2: the search-suggestion and onboarding "wire-up candidates" were duplicates of UI SearchScreen and OnboardingScreen already render inline, so SearchSuggestions.kt and three OnboardingPage.kt composables are deleted (355 lines net) and PermissionPrimingCard moves to its own file. Static check over android/app/src: 0 references to any removed name; 1305 project imports, the only unresolved being generated R/BuildConfig (11, same as before), and a planted import of a removed name fails it; orphan scan 35 -> 27, the rest being revenue surfaces, entranceAnimation, tokens and scan false positives. Not compiled (no Android SDK); no device check needed (nothing reachable changed) |
| 2026-12-06 | AND-AUDIT-047 | this commit | Slice 1 of 2: Restaurant decodes hours_json + business_status (was business_hours, a business_profiles column, so every row was unknown and Open now emptied the list); new RestaurantHours.kt ports iOS RestaurantHours. 16 JVM tests (11 RestaurantHoursTest mirroring the iOS cases, 5 RestaurantOpenNowTest decoding the tests/business-hub.spec.ts row) pass on a stub harness (kotlinc 2.2.10, kotlinx-serialization 1.7.3 plugin and runtime, JUnit 5.10); decoding business_hours again fails 2, a UTC clock fails 6. check-mobile-schema OK. App module not compiled (no Android SDK); no device check |
| 2026-12-06 | AND-AUDIT-047 | this commit | Slice 2 (AC4): check-mobile-schema-usage.mjs reads @SerialName/parameter keys of 10 Android and CodingKeys of 10 iOS table-backed models (new scripts/lib/mobileModelKeys.mjs) and fails on a key that is not a snapshot column, not allowlisted, and added by no migration; post-snapshot migration columns print as unverified. 350 keys checked, events.description baselined on both platforms. Check exits 0; reverting Restaurant.kt or Restaurant.swift to business_hours exits 1 naming it. 7 offline reader tests pass (mobile-model-keys.test.mjs); the old regex comment-stripper fails one. eslint, type-check:scripts, check-check-wiring clean. No app code changed; AC3 and AC5 remain |
| 2026-12-06 | AND-AUDIT-047 | this commit | AC3 Android half: tests/fixtures/restaurant-hours-cases.json (22 rows) read by new RestaurantHoursFixtureTest.kt and by a web vitest through resolveOpenStatus (18 override-free rows), so Android is held to the web's answers; row cases moved out of RestaurantHoursTest.kt; fixture declared a Gradle test input. 31 JVM tests pass on the stub harness (kotlinc 2.2.10, JUnit 5.10); vitest 19/19. Mutations: a wrong fixture label fails both readers, CLOSING_SOON_MINUTES 30 fails 4. App module not compiled (no Android SDK). iOS reader (ios lane) and AC5 device check remain |
| 2026-12-06 | XPLAT-017 (Android half) | this commit | validate-android-receipt and play-rtdn-webhook store a Play expiry as 'canceled' + canceled_at via new _shared/googleSubscriptionRow.ts (were 'expired', refused whole by the CHECK: Restore on a lapsed plan got 500, the webhook logged 'applied' and answered 200); the webhook answers 500 on a failed update before logging, so Pub/Sub redelivers. Deno: googleSubscriptionRow 8/8, PGlite play-subscription-status-check 4/4 (real CHECK from its migration), cross-platform-sync 7/7, billing-webhook-idempotency 5/5; with the mapper reverted 6 fail, with the old writers the 2 wiring tests fail. type-check:functions, check-deno-lanes, check-deno-lane-paths, check-edge-auth, check-edge-types clean. No app code; Stripe and the AC4 ratchet remain |
