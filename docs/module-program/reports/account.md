# Sign-in, profile, privacy, support (account)

Review date: 2026-12-27. Base `8c7f4b1`. Verdicts: web open, iOS open, Android open.

## What was wrong

A second sign-in step could be skipped on the web by reloading or switching tabs, and
the admin functions never asked for it. The apps had no code prompt at all. On both
apps a profile that failed to load showed an empty form, and saving that form erased
the stored name, phone, location and interests.

Support never reached anyone: an admin's reply was saved and not sent, and no screen
showed it. People who signed up with Google or Apple and declined marketing email were
still mailed, because only the log recorded the "no". The iPhone app sent coordinates
to the assistant and to a weather service with its Location Data switch off. Android
error messages could print the bearer token. Password rules in both apps left out the
symbol the server requires, and neither recorded age or terms.

## What changed

Web and backend. A session that owes a code counts as signed out everywhere, including
after a reset link. `requireAdminOrApiKey` and `assign-role` refuse it. Every support
reply is emailed, and `/support` lists a person's requests with replies, a reply box
and a rating. The data export comes from the full server function, in pages, and names
anything missing. Lockout is per email and connection (5 tries) or per network (30).
"What shapes your picks" lists each signal behind For You and removes it; the list and
the ranking read one SQL function.

iOS and Android. Saves send only changed fields, and a failed load blocks saving. Both
have the two-step prompt, Account Security, the shared password checklist, terms and
age, sign-out that works offline, plain error text, and the picks screen. iOS explains
expired email links and honours the location switch for the assistant and Surprise Me.
Android has a working biometric lock and separate weekly and activity email switches.

Fixed during review:

- Android's "Finish setting up" logged a declined email but didn't store it where the
  senders look, the same fault the web had. It is stored first now, with two tests.
- White text on the red fill was 3.6:1 in light mode (Delete my account, the lockout
  toast). It is 5.8:1. The token is shared, so red buttons are darker site-wide.
- On a phone, `/contact` put three cards of addresses above the form.

The plan's first web item (missing script files served as HTML) was dropped. Commit
`127ea79` on `develop` already fixes it, and this branch merges with `develop` cleanly.

## Scores

| | Web | iOS | Android |
|---|---|---|---|
| Correctness | 4 | 4 | 4 |
| UI/UX | 3 | 3 | 3 |
| Accessibility | 4 | 3 | 3 |
| Performance | 4 | 3 | 3 |
| Security and privacy | 3 | 3 | 3 |
| Resilience | 4 | 4 | 3 |
| Tests | 4 | 4 | 4 |
| Differentiation | 3 | 3 | 3 |

Web. UI is 3 because the floating accessibility button covers the start of the chat
box and of "Email me a reset link" at 390px. Security is 3 because the database still
accepts an admin who owes a code. Differentiation is 3 because sessions can be ended
but not listed, which the benchmark calls table stakes; the picks list is ahead of it.

iOS. UI, accessibility and performance are 3 because nobody has seen a screen.
Security is 3 for the location promise in the privacy policy and the password code
described below. Differentiation is 3: no Google sign-in, and no support replies.

Android. UI, accessibility and performance are 3 for the same reason. Security is 3
for the password code and because other screens still print raw errors. Resilience is 3
because a failed read shows Personalized Suggestions as Off. Support replies are
missing here too.

## Checks run

- Web: 4,536 vitest tests passed on the integrated tree, then the affected suites again
  after the review fixes. `npm run validate` exits 0. 104 Playwright tests passed and
  2 were skipped. Nine screens were rendered at 390 and 1280px in both themes; axe
  found no WCAG A or AA violations after the red fill fix, and nothing overflowed.
- Backend: Deno suites for support, throttle, two-step, export, consent and picks pass.
  The support and picks migrations were applied twice to a local Postgres 16. Forged
  senders, internal notes and other people's tickets were refused. Removing Music took
  its average score from 71 to 3, and one new like brought it to 40.
- Android: compiles, 931 unit tests pass. iOS: syntax check passes, nothing more.

## Unverified

- iOS compile, tests, every screen, dark mode, VoiceOver.
- Android instrumented tests, lint, every screen on a device, TalkBack.
- Reset links, codes, reauthentication and "sign out other devices" against the live
  auth server, on any platform.
- The three migrations and the changed functions in production. Apply the migrations
  before the site deploys.
- The consent backfill migration was read, and parsed, but not run by the reviewer.

## What is left

1. P1, backend: `is_admin()` and role checks inside functions must require the second
   step. Today a stolen admin password still reads admin tables through the API.
2. P1, iOS: Google sign-in through the web flow (XPLAT-003).
3. P2, all: confirm "Secure password change" is on in the auth settings. If it is off,
   the emailed code is not checked. Even when on, the server skips it for sessions
   under 24 hours old.
4. P2, iOS and Android: show support requests and replies in the app.
5. P2, iOS: the map uses location whenever iOS allows; the privacy policy says the
   in-app switch must also be on. One of them has to change, and the owner picks.
6. P2, web: keep the accessibility button off form controls on phones.
7. P2, web: list signed-in sessions.
8. P2, Android: show an unknown personalization setting as unknown.
9. P2, Android: raw errors in event, trip, group and list screens (other modules).
10. P3: iOS profile typing during a save is overwritten and its save error is raw;
    Android's lockout countdown is announced every second.

Waiting on the owner: the Cloudflare purge (issue 517). Requiring the code for export
and deletion waits for the app releases that can ask for it (issue 518). Treating a
missing email preference as "no" is a separate decision under WEB-LEGAL-012.
