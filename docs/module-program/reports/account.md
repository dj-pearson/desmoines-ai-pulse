# Sign-in, profile, privacy, support (account)

Review date: 2026-12-27, second review. Base `92e072a`. Verdicts: web blocked, iOS open,
Android open.

## What was wrong

The first round closed the two-step bypass in the web app and the shared admin check, and
left it open in the database: a stolen admin password with no code still read and wrote
every admin table through the REST API. Five edge functions had the same gap. Nobody could
see which devices were signed in. The accessibility button sat on the support chat box and
on "Email me a reset link" on phones.

iPhone had no Google sign-in, so a Google account needed a password reset to get in. Neither
app showed support requests or replies. iOS threw away what was typed during a save. Android
showed Personalized Suggestions as Off when it couldn't read the setting, put raw request
errors on screen in several view models, and read the lockout countdown aloud every second.

## What changed

Web and backend. `is_admin()` and the other role helpers say no while the caller has a
verified factor and the session hasn't passed it. 92 policies and 4 functions that looked the
role up themselves go through the same check, and so do the five edge functions. The security
checkup lists signed-in devices, each with a sign-out. The accessibility button is off form
pages on phones, with an entry in the menu and on `/auth`. `/contact` fills in the name from
the profile. `config.toml` asks for the emailed password code to be checked.

iOS. Google sign-in in the system sheet, "Your Requests" with threads, replies and a rating,
and a profile form that keeps what is typed while it saves. Errors have fixed wording.

Android. "Your requests" with the same contract, an unread suggestions switch that says it
couldn't load, fixed wording for every request error with a test that guards it, and one
announcement when the lockout starts and one when it ends. Trip planning's paywall and quota
refusals now reach the screen; before, the SDK threw first and they were lost.

Fixed during review:

- A support reply whose answer got lost could be posted twice from web and iOS. Both now
  reuse the message id for a retry, as Android did.
- On the web, closing a request threw away a half-written reply, and a paste over 4,000
  characters was cut without a word. The draft is kept and the length is stated.
- The device list could run to 100 rows, since sessions that were never logged out stay. It
  shows five and the rest on request.
- The admin migration would have let every session through if row security hid the factors
  table from its role. It stops with an error instead.
- `support-csat-submit` has three clients once the branches are joined, and the contract test
  failed until it had an entry.
- The selected tab on `/auth` hung below its bar.

## Scores

| | Web | iOS | Android |
|---|---|---|---|
| Correctness | 4 | 4 | 4 |
| UI/UX | 4 | 3 | 3 |
| Accessibility | 4 | 3 | 3 |
| Performance | 4 | 3 | 3 |
| Security and privacy | 3 | 3 | 3 |
| Resilience | 4 | 4 | 4 |
| Tests | 4 | 4 | 4 |
| Differentiation | 4 | 3 | 3 |

Web. Security is 3 for two things the web code can't settle. The emailed password code is
checked only once an auth setting is on (issue 520). Export and account deletion still accept
a session that owes its code, because app builds in the wild can't ask for one (issue 518).
Differentiation is 4: every table stake is met and the picks list is ahead of the rivals.

iOS. UI, accessibility and performance are 3 because no one has seen or measured a screen.
Security is 3 for the map and the privacy policy disagreeing (issue 519) and for issue 520.
Differentiation is 3 because signed-in devices can be ended together but not listed.

Android. The same reasons for UI, accessibility, performance and differentiation. Security is
3 for issue 520 and because the map sends an unrounded position to the nearby queries.

## Checks run

- Web: 4,407 vitest tests passed on the final code. `npm run validate` exited 0 before the
  last two small fixes (reply drafts, tab bar); eslint and the type ratchet were rerun after
  them. Playwright on a production build with fixture data: 112 passed, 2 skipped, then the
  sign-in, menu and settings specs again (18 passed). Settings, contact, support and `/auth`
  were rendered at 390 and 1280px in both themes, the menu and the accessibility panel at
  390px. axe found no WCAG A or AA violations and nothing overflowed.
- Backend: the Deno lane passed 237 of 238; the one failure was the missing contract entry,
  which passes now. The second-step suite runs the real migrations in PGlite and was rerun
  after the migration edit. Function types, auth, schema and migration checks exit 0. A scan
  of the migration files found no other policy that reads a role without the check.
- Android: compiles, 961 unit tests pass. iOS: syntax check passes, nothing more.

## Unverified

- iOS compile and tests, Google sign-in against the live auth server, every screen, dark
  mode, VoiceOver. `ios-ci.yml` has to prove the first two.
- Android instrumented tests, lint, every screen on a device, TalkBack.
- The migrations against the hosted database, including whether its migration role may read
  and delete `auth.sessions`. Apply `20261228082010` before `20261228082110` and read its
  WARNING output: it names any policy that exists only in production.

## What is left

1. P2, iOS and Android: list signed-in devices with a sign-out for each. The two database
   functions exist and the web uses them.
2. P2, iOS and Android: see the screens. Run both CI workflows, then take screenshots in both
   themes and at the largest text size, and fix what they show.
3. P2, Android: round the map's position before it is sent, as iOS does.
4. P2, iOS: apply the owner's answer to issue 519.
5. P3, iOS and Android: ask a new question from the app. Contact Support opens email, and an
   email never appears in "Your requests".

An admin with two-step on loses admin access in any app build with no code prompt. No shipped
build performs an admin action.

Waiting on the owner: 517 (Cloudflare purge), 519 and 520. Issue 518 waits for app releases.
Whether a missing email preference means "no" is still undecided under WEB-LEGAL-012 and has
no owner issue.
