# Events: review, 2026-12-27

Verdict: open on web, iOS and Android. The work is sound and can be merged. Each
platform still has at least one change worth more than polish.

**Two owner steps come first.** Purge the Cloudflare cache for the whole site, then
release promptly. Checked today from this container, 15 requests for real script files
on desmoinesinsider.com came back as the homepage's HTML when sent with an Origin
header, the main script among them. A visitor who gets one sees the error card on every
page. The new file names route around the bad copies once released; the purge clears
them for people on the old build.

## What was wrong

A missing script file was answered with the homepage at status 200 and cached for a
year. Editing a submitted event took it off the site and asked nobody to look at it.
The form accepted no date, and promised a 48-hour review the site doesn't do. An end
time typed by an organizer never reached the column the lists read, so an all-day fair
left the list two hours in. A cancelled event still offered calendar, reminders and
hotels. Neither app knew that events can be cancelled or can move, so a phone could
remind someone about a show that wasn't on.

On Android, opening an event could drop it from the cached list, half the category chips
matched nothing in the database, hidden and duplicate events were public, the feed
stopped at 30, and subscribers were paying for a rating filter that did nothing.

## What changed

Web and backend: missing files are real 404s, every script has a new name, and the
post-deploy check requests each file with and without Origin. An edit goes back through
review. Submitted events publish their end time. Called-off pages drop the actions that
no longer make sense, moved events say so, and api-events returns `event_status`. Load
More counts pages correctly. Suburb pages link to every event. Repeats fold into one
card on the default hub view. An hourly job, `notify-event-changes`, emails people when
an event they saved moves or is called off.

iOS: status labels everywhere, reminders that follow a moved event, Home refreshing when
the day changes, festivals kept through their run, honest link labels, web links to past
and moved events, and a "Changed" group in Saved.

Android: the cache, filters, categories, scrolling and error states rebuilt; calendar and
the free filter unlocked; status labels, moved links and reminder checks added.

Fixed in review, in a separate commit:

- Android kept a festival in its lists but showed only the past start date. Cards now say
  "Through Sun, Aug 23" and detail shows the run.
- The hub folded dates that the linked event page didn't list (different punctuation, or
  past the fourth date). Both now use one rule, up to 12 dates.
- Cancelled, back on, then cancelled again sent no last email. It does now.
- On cards, a short venue name was cut while the district had room.
- The time-picker icons were invisible in dark mode, and About still promised 48 hours.
- `notify-event-changes` is in modules.json, the job list and the function catalog.

## Scores

| | Web | iOS | Android |
|---|---|---|---|
| Correctness | 4 | 4 | 3 |
| UI/UX | 4 | 3 | 3 |
| Accessibility | 4 | 3 | 3 |
| Performance | 4 | 4 | 4 |
| Security and privacy | 4 | 4 | 4 |
| Resilience | 4 | 4 | 4 |
| Tests | 4 | 4 | 4 |
| Differentiation | 3 | 3 | 3 |

**Web.** No defect found in the code by reading, tests, or the pages rendered at 390 and
1280 pixels in both themes. Differentiation is 3 because change alerts go by email only
and the "complete night" stops at dinner.

**iOS.** The logic reads correctly and is well tested. UI is 3 because a weekly event
still takes a card per date. Accessibility is 3 because nobody has seen these screens
at large text sizes or heard them in VoiceOver.

**Android.** Correctness is 3 because the "More Info" button can open a link we already
know is dead, and reviews can be left before a show happens. UI is 3 for the same missing
link names, no directions without a map pin, raw markdown in descriptions, and unfolded
repeats. Accessibility is 3 because TalkBack was not run.

## What was checked

Full vitest on the integrated tree: 4,528 passed. After the review fixes, 1,544 component,
hook and page tests passed. The app and function type checks, the 52 checks in `validate`
and the edge auth and type checks pass. Deno suites for the new function, its migration,
api-events, publish_submission, user data tables and mail pass, including a new test for
the repeat cancellation. Playwright on a production build: 47 of 47 events specs. Android
compiles with 921 unit tests passing. iOS passes a syntax check only.

The axe run passed 60 of 61. The failure is /articles, a color-contrast scan that comes and
goes between runs. This work doesn't touch that page; it belongs to the guides module.

## Not verified

- Neither migration has run on a real database, and the hourly schedule has never fired.
  No real email was sent.
- iOS has not been compiled here. CI must prove the build and the XCTests; a person
  should look at dark mode, large text and VoiceOver.
- Android was not run on a device: alarms, notifications, TalkBack, scrolling, themes.

## What is left

1. Android detail (P1): name the ticket link, hide it when broken, add directions by
   address, clean the description text and label AI text, as iOS now does.
2. Android (P2): no review form before the event starts.
3. iOS and Android (P2): fold repeating events into one card, using the web's rule.
4. All (P2): finish the complete night: what is open after the show on web, dinner and
   after on both apps.
5. Backend (P2): push as well as email for a change. Today a phone learns of it only when
   the app is opened.
6. Backend (P3): one bulk correction stops all change emails for up to 48 hours.
7. iOS (P3): "Tonight" sorts only the 30 rows it fetched, so long runs could push out a
   show that starts tonight.
