# Events: review, 2026-12-27 (third round)

Verdict: open on web, iOS and Android. The work can be merged. Web has one change left
worth more than polish; each app has one more.

**Owner steps, still open.**

1. Purge the Cloudflare cache for desmoinesinsider.com, then release promptly. An earlier
   review today found 15 script requests answered with the homepage's HTML. Not rechecked.
2. Apply migrations 20261228001010, 20261228001110 and 20261228002010 before the merge.
   Push also needs 20261015000005 (device_tokens) applied.
3. For push: create the FCM service account and the APNs key, store them under the names in
   docs/API_REFERENCE.md, and approve app builds with push turned on (IOS-AUDIT-FEAT-029,
   XPLAT-015). Until then nobody receives a push. Email works without any of it.

## What was wrong

Someone who saved a show heard about a cancellation only by email. One bulk correction
silenced every change email for up to 48 hours. The evening on the event page stopped at
dinner. An organizer was told an edited listing was off the site even when the takedown
had failed. The page also put a green "Verified" beside "Last updated" on any row written
in the last week, though an enrichment run sets that date too.

In both apps a weekly event took one card per date and there was no dinner suggestion. On
iOS, long festivals could push tonight's concert out of the Tonight rail. On Android the
"More Info" button could open a link we knew was dead, an event without a map pin had no
directions, descriptions showed markdown, AI text wasn't labelled, and anyone could review
a show before it happened.

## What changed

Backend: after the email, `notify-event-changes` sends one push to each registered device
on the same claim. A failed push leaves the email alone, and the existing opt-out covers
both. A burst of more than 50 changed events inside an hour is left out and reported once;
everything else still goes out.

Web: "Open after the show" lists up to three restaurants within 1.5 miles, and says so
when the end time is assumed. The edit form has a separate message for hidden, not live,
and could not be taken down.

iOS: repeats fold into one card on the default feed, detail lists the other dates and
dinner before the show, and Tonight reads what starts tonight first.

Android: the link button names its destination or is absent, directions work from an
address, text is cleaned and AI text labelled, reviews open once the event starts, repeats
fold, and detail lists other dates and dinner.

Fixed in review, in a separate commit: "Verified" is gone from event and attraction pages,
with a test, and the listed end time reads better ("Listed to end at 9:30 PM CT").

## Scores

| | Web | iOS | Android |
|---|---|---|---|
| Correctness | 4 | 4 | 4 |
| UI/UX | 4 | 3 | 3 |
| Accessibility | 4 | 3 | 3 |
| Performance | 4 | 4 | 4 |
| Security and privacy | 4 | 4 | 4 |
| Resilience | 4 | 4 | 4 |
| Tests | 4 | 4 | 4 |
| Differentiation | 4 | 3 | 3 |

**Web.** No open defect found. Differentiation is 4: change alerts for events we don't
sell, and a full evening around the show, are both beyond the rivals in BENCHMARK.md. The
third win move, a source and check date, isn't built, which is why the verdict is open.

**iOS and Android.** The code reads correctly and carries the web's test cases. UI and
accessibility are 3 because nobody has seen these screens or heard them in VoiceOver or
TalkBack. Differentiation is 3 because the evening still stops at dinner.

## What was checked

Full vitest on the final code: 4,554 passed. App and function type checks pass, eslint has
no errors on changed web files, and the 52 checks in `validate` plus check-edge-types and
check-edge-auth pass. Deno: push 5, notify-event-changes 25, its migrations 5. Playwright
on a production build: 39 of 39 event tests (hub, detail, landings, submit form, request
budget). Event detail viewed at 390 and 1280 pixels in light and dark. Android compiles
with 964 unit tests passing. iOS passes a syntax check only.

## Not verified

- No push has reached a real FCM or APNs server, no email was sent, and no migration has
  run on a real database.
- iOS isn't compiled here. CI must prove the build and the XCTests, including the new
  EventRepeatsTests and DinnerBeforeShowTests. The Tonight fix has no failing-first run.
- Neither app was run: dark mode, large text, screen readers and scrolling are unseen.
- In both apps dinner reads structured hours only. How many restaurants have hours only as
  text wasn't measured; those appear on the web and not in the apps.

## What is left

1. Web and backend (P2): record when an event's source was last read and show it: "From
   woolysdm.com, checked today". `updated_at` can't stand in for it.
2. iOS and Android (P2): port "Open after the show". The rule and its 14 cases are in
   tests/fixtures/open-after-show-cases.json.
3. iOS and Android (P3): show the same source and check date once the column exists.
