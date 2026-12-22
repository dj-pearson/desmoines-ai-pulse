# Secrets — Inventory & Rotation Runbook

**Owner:** platform owner · **Last updated:** 2026-12-22 (WEB-SEC-112)

This is the authoritative list of every secret the platform uses, where it
lives, and how to rotate it. Secrets are **never** committed — `.env` is
gitignored, a pre-commit hook (`.githooks/pre-commit`) blocks env-file commits,
and CI runs gitleaks (`.gitleaks.toml`) on every PR.

---

## 🚨 Action required — already-exposed secrets to rotate now

A **`service_role`** Supabase JWT was hard-coded into 11 historical migrations
(it appears in git history, so it is effectively public):

```
supabase/migrations/20250820173146_*.sql   20250903031613_*.sql
supabase/migrations/20250822015522_*.sql   20250903140840_*.sql
supabase/migrations/20250823012338_*.sql   20251004030356_*.sql
supabase/migrations/20250825174423_*.sql
supabase/migrations/20250830035320_*.sql
supabase/migrations/20250830035336_*.sql
supabase/migrations/20250830144003_*.sql
supabase/migrations/20250831045616_*.sql
```

**Follow [Retiring the leaked legacy keys](#retiring-the-leaked-legacy-keys-web-sec-112).**
Until its step 8 is done, anyone with the repo history has full service-role DB
access. Editing the migration files does **not** remove the value from git
history; only revoking the key ends it.

### What changed on 2026-09-02 (WEB-SEC-032)

Three things were done, and none of them is rotation.

1. **The key is out of the working tree.** All eleven migrations now read
   `public.app_secret('service_role_key')`. They are applied history and are
   never re-run, so this changes no database — it stops the tree carrying a live
   credential. The four debug scripts and the two docs that carried the **anon**
   key read `VITE_SUPABASE_ANON_KEY` instead, and refuse to run without it.

2. **The key is out of the DATABASE**, which nobody had noticed it was in. The
   eleven migrations wrote it inside `CREATE OR REPLACE FUNCTION` bodies —
   `trigger_due_scraping_jobs`, `run_scraping_jobs_simple`,
   `run_social_media_automation`, `run_social_media_publishing`,
   `trigger_article_webhook` — and no later migration replaced any of them, so
   the value was readable through `pg_get_functiondef` by anyone who could
   connect. `supabase/migrations/20260902000015_purge_embedded_service_key.sql`
   rewrites whatever is actually installed, without naming the value.

3. **The gitleaks allowlist lost fifteen entries.** It had been configured not
   to look at exactly the files that had the problem. An allowlist that grows is
   a scanner that reports less every quarter.

**Still outstanding, and only the owner can do it:**

- [ ] End the exposure of the leaked `service_role` key. It was live on
      2026-11-17 (issue #478). Follow **Retiring the leaked legacy keys** below,
      not the steps in the issue: those break the installed apps.
- [ ] Set the Vault secret `service_role_key` if it is not already set (step 3
      of the runbook checks and sets it). Until it is, the rewritten functions send unauthenticated requests and pg_cron
      still records SUCCESS, because enqueueing worked (WEB-OPS-007). The
      migration raises a warning saying so at apply time.
- [ ] `android/app/google-services.json` is no longer tracked. The
      Android release workflow writes it from the GitHub secret
      `GOOGLE_SERVICES_JSON_BASE64`, which must be set (AND-AUDIT-010).

**Rotation date:** _not recorded — owner to fill in_

---

## Inventory & rotation steps

### Supabase (DB, Auth, Storage, Edge Functions)
| Secret | Where set | Notes |
|---|---|---|
| `VITE_SUPABASE_URL` | `.env`, Cloudflare Pages env | Public (browser). |
| `VITE_SUPABASE_ANON_KEY`, `SUPABASE_ANON_KEY` | `.env`, Cloudflare Pages env, GitHub repo secrets | Public by design. May hold an `sb_publishable_` key. |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase (injected), GitHub environments `Scrape` and `Backup`, admin scripts' `.env`, Vault as `service_role_key` | **Full DB access, never expose.** May hold an `sb_secret_` key everywhere but the injected one. |
| `SUPABASE_SECRET_KEYS`, `SUPABASE_PUBLISHABLE_KEYS` | Supabase (injected into functions) | JSON, name to key. |
| `ACCEPT_LEGACY_SERVICE_KEY` | Supabase function secrets | Not secret. `false` makes edge functions refuse the legacy `service_role` key. |
| `SUPABASE_DB_URL` / `DATABASE_URL` / `SUPABASE_DB_PASSWORD` | local `.env` for backup scripts; `SUPABASE_DB_URL` also in the GitHub environment `Backup` | Direct Postgres. |
| `BACKUP_S3_*` | GitHub environments `Backup` (write) and `Backup Drill` (read-only) | Off-platform backup bucket. |
| `BACKUP_AGE_RECIPIENT`, `BACKUP_AGE_IDENTITY` | `Backup` and `Backup Drill`; the identity also in the password manager | Encrypts and opens backups. **Lose the identity and every backup is unreadable.** Rotating it leaves old backups needing the old one. |

**Rotate:** a secret key (`sb_secret_...`) is created and deleted on its own in
Supabase Dashboard > Settings > API Keys. The legacy `anon` / `service_role`
pair can't be: see the next section. Every caller in this repo takes either
format in the same variable, so only the value changes.

### Retiring the leaked legacy keys (WEB-SEC-112)

The installed apps don't have to break. Supabase's publishable
(`sb_publishable_...`) and secret (`sb_secret_...`) keys work beside the legacy
pair, so new builds ship first and the legacy pair goes last. Docs read
2026-12-22:

| Question | What Supabase says | Source |
|---|---|---|
| Do both work at once? | "Both key systems work at the same time." The legacy pair is due for deprecation in early 2027 | [API keys][k] |
| What does disabling the legacy pair do? | Both legacy keys stop, never one alone. It can be undone, but undoing it restores the leaked key | [Rotate a leaked key][r] |
| Are users signed out? | Not by disabling: user sessions are separate JWTs. Changing the legacy secret in place signs everyone out; moving to signing keys and rotating doesn't, if you wait 1h15m before revoking | [Migrating][m], [Signing keys][j] |
| Is disabling enough? | No. "Also revoke the legacy JWT secret ... anything that still trusts the secret can accept the leaked key" | [Rotate a leaked key][r] |
| Where does a new key go? | On `apikey`, not `Authorization: Bearer`. The Data API tolerates a bearer equal to `apikey` | [API keys][k], [announcement][a] |
| Edge functions with `verify_jwt`? | Three pages say the check accepts a new key on either header. The migration guide's step 4 says it only understands legacy keys. Step 2 below settles it for our project | [Auth headers][h], [API keys][k], [Migrating][m] |
| `pg_cron` / `pg_net`? | A secret key as a bearer is rejected; send it on `apikey`. Ours still sends a bearer, to functions with `verify_jwt` off; step 3 tests that before anything is turned off | [Migrating][m] |
| Does Supabase show who still uses a legacy key? | No: "There's no automatic usage indicator" | [Migrating][m] |

[k]: https://supabase.com/docs/guides/getting-started/api-keys
[m]: https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys
[r]: https://supabase.com/docs/guides/security/rotate-leaked-api-keys
[j]: https://supabase.com/docs/guides/auth/signing-keys
[h]: https://supabase.com/docs/guides/functions/auth-headers
[a]: https://github.com/orgs/supabase/discussions/29260
[sw]: https://github.com/supabase/supabase-swift/blob/main/CHANGELOG.md
[kt1]: https://github.com/supabase-community/supabase-kt/blob/3.1.1/Auth/src/commonMain/kotlin/io/github/jan/supabase/auth/AuthenticatedSupabaseApi.kt
[kt2]: https://github.com/supabase-community/supabase-kt/blob/master/CHANGELOG.md

**Step 8 ends the exposure; step 7 alone doesn't.** After step 7 the leaked key
fails as an `apikey`, but it is still a correctly signed `service_role` JWT, so
a request with the public key on `apikey` and the leaked key as the bearer
should still be honoured (inferred from the docs, not tested). Issue #478's
check sends the leaked key in both places, so it prints 401 after step 7
already. Our own handlers are a third place that accepts it: they compare it
with `SUPABASE_SERVICE_ROLE_KEY`, which step 6 stops.

| # | Step | Breaks | Undo |
|---|---|---|---|
| 1 | Release the code | Nothing. If the project already has new keys, edge functions switch to them at this deploy | Redeploy the previous release |
| 2 | Create the new keys and test them | Nothing | Delete the new keys |
| 3 | Put a new key in the Vault | Scheduled jobs, if step 1 isn't live | Put the old value back |
| 4 | Change GitHub, Cloudflare, Make.com, `.env` | Nothing expected | Put the old values back |
| 5 | Ship app builds, wait, raise the minimum version | Older builds show the update screen | Lower the minimum |
| 6 | Make edge functions refuse the leaked key | Any caller missed in 3 or 4 gets 401 from our functions | Delete the setting |
| 7 | Disable the legacy keys | Every app build, script or integration still on one. No sign-outs | Re-enable, which restores the leaked key |
| 8 | Revoke the legacy JWT secret. **The exposure ends here** | Nothing, if you wait 1h15m after Rotate | Move the revoked key to standby and rotate to it |
| 9 | Check, and record the date | Nothing | |

You need the owner's logins for Supabase, GitHub, Cloudflare and Make.com, and
Git Bash in a full clone of this repo. The Supabase project is
`wtkhfqpmcegzcbngroui`; its pages below start with
`https://supabase.com/dashboard/project/wtkhfqpmcegzcbngroui`. Never paste a key
into chat, email, an issue or a document. Do the steps in order.

**Step 1. Release the code.** First open the API keys page from step 2. If the
project already has keys named `default`, run step 2's test before merging,
because functions start using those keys at this deploy. Then a developer runs
`/release` and the owner merges it. Done when the **Deploy Edge Functions** run
on `main` is green in the repo's Actions tab.

**Step 2. Create the new keys and test them.**

- Open `/settings/api-keys`, tab "Publishable and secret API keys". If it offers
  "Create new API keys", click it: it makes one of each, named `default`. If
  there are keys but none named `default`, add it; the code looks for that name.
- Add one more secret key, named `cron`.
- Open `/functions/secrets` and check that `SUPABASE_PUBLISHABLE_KEYS` and
  `SUPABASE_SECRET_KEYS` are listed.
- In Git Bash, paste the publishable key into the first line and run both:

  ```bash
  export PUBLISHABLE_KEY='sb_publishable_...'
  curl -s -X POST -H "apikey: $PUBLISHABLE_KEY" -H "Content-Type: application/json" -d '{}' https://wtkhfqpmcegzcbngroui.supabase.co/functions/v1/track-ad-event
  ```

  Pass: the answer contains `kind must be`. `Invalid API key` means the key
  was pasted wrong. `Missing authorization header` or `Invalid JWT` means
  functions that signed-out visitors call need `verify_jwt = false` first: **stop
  and give the message to a developer.**

**Step 3. Put the `cron` key in the Vault.** In `/sql/new`, run the first
query on its own, then only the one that matches its result:

```sql
SELECT name, updated_at FROM vault.secrets WHERE name = 'service_role_key';
-- if that gave one row, replace it:
SELECT vault.update_secret(id, 'NEW_CRON_KEY') FROM vault.secrets WHERE name = 'service_role_key';
-- if it gave no rows, create it:
SELECT vault.create_secret('NEW_CRON_KEY', 'service_role_key');
```

Delete the query from the saved list afterwards. An hour later, and again the
next day, run this. A 401 row that wasn't there before means put the old value
back (tab "Legacy API Keys") and call a developer:

```sql
SELECT status_code, count(*), max(created) FROM net._http_response WHERE created > now() - interval '1 hour' GROUP BY 1;
```

**Step 4. Change the other places.** Names stay the same; only values change.

| Where | Change |
|---|---|
| GitHub > Settings > Environments > `Scrape` | `SUPABASE_SERVICE_ROLE_KEY` to the secret key `default` |
| Same page > `Backup` | `SUPABASE_SERVICE_ROLE_KEY` to a secret key. Missed, the nightly file backup stops at step 7 |
| GitHub > Settings > Secrets and variables > Actions | `SUPABASE_ANON_KEY` and `VITE_SUPABASE_ANON_KEY` to the publishable key |
| Cloudflare > Workers & Pages > `desmoines-ai-pulse` > Settings > Variables and Secrets | `VITE_SUPABASE_ANON_KEY` (and `SUPABASE_ANON_KEY` if it's there) to the publishable key. Then Deployments > newest production one > Retry deployment |
| Make.com: every scenario that mentions `wtkhfqpmcegzcbngroui` | Add a header `apikey` with the secret key and delete the `Authorization: Bearer` header. If the old value was the `anon` key, use the publishable key |
| `.env` files used to run admin scripts | The same variables, new values |

Leave the GitHub environment `selfhosted` alone; it belongs to another server.
Then, in the Actions tab, run **RLS Config Drift Audit**, **Database Backup**
(storage: measure) and **Daily Event Crawler** (tick dry run), and wait a night for
the backup's real copy, because measure doesn't use the key. Open the site
in a private window: events load and signing in works.

**Step 5. Ship the apps.** A developer runs **iOS Native Release** and **Android
Release**; both take the key from the secrets changed in step 4. On each test build,
signed out, browse events; then sign in and use Ask Pulse. After the
stores publish, this shows who is still on an old build:

```sql
SELECT platform, version, sum(hits) FROM app_version_checks WHERE day > current_date - 14 GROUP BY 1, 2 ORDER BY 1, 2;
```

When few are left, a developer raises `MIN_SUPPORTED_APP_VERSION` to those
builds and releases it. Wait two weeks.

**Step 6. Make edge functions refuse the leaked key.** In `/functions/secrets` add
`ACCEPT_LEGACY_SERVICE_KEY` with the value `false`. Run the step 3 query an hour
later: no new 401s.

**Step 7. Disable the legacy keys.** Supabase won't tell you whether anything
still uses them, so recheck every row of step 4 first. Then `/settings/api-keys`,
tab "Legacy API Keys", disable. Repeat the checks at the end of step 4. If
something broke, give it a new key; don't re-enable the old ones.

**Step 8. Revoke the legacy JWT secret.** In `/settings/jwt`:

1. Click "Migrate JWT secret", then "Rotate keys".
2. Sign out and in again on the site and make a plan at `/trip-planner`; do the
   same in one app with Ask Pulse. If either fails, rotate back and call a
   developer: Supabase's [signing keys page][j] warns this can happen to
   functions with `verify_jwt` on.
3. Wait 1 hour 15 minutes, so nobody is signed out.
4. Find the legacy secret under "Previously used" and click **Revoke**.

**Step 9. Check.** In Git Bash, in this repo, with `PUBLISHABLE_KEY` set as in
step 2. It prints status codes, never a key:

```bash
git log --all -p -G 'eyJ' --format= | node -e "
let b='';process.stdin.on('data',d=>b+=d).on('end',async()=>{
const ref='wtkhfqpmcegzcbngroui',pub=process.env.PUBLISHABLE_KEY;
const get=async(apikey,bearer)=>(await fetch('https://'+ref+'.supabase.co/rest/v1/events?select=id&limit=1',{headers:{apikey,...(bearer&&{Authorization:'Bearer '+bearer})}})).status;
console.log('publishable key alone (want 200):',await get(pub));
let n=0;for(const t of new Set(b.match(/eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{20,}/g))){
let p;try{p=JSON.parse(Buffer.from(t.split('.')[1],'base64url'))}catch{continue}
if(p.ref!==ref||p.role!=='service_role')continue;
console.log('old key '+(++n)+' (want 401 401):',await get(t,t),await get(pub,t));}
if(n===0)console.log('NOT CHECKED: no old key found. This needs a full clone.');})"
```

Done when the first line says 200 and every other line says `401 401`. The
second number is the one that matters: issue #478's own check covers only the
first, and turns to 401 at step 7. (Don't test the new key on `/rest/v1/` itself;
Supabase answers 401 there to every publishable key.) Record the date above and
close #478.

**If someone is using the leaked key today**, do steps 1 and 2, then 6, 7 and 8
straight away, and accept that the apps and anything else on a legacy key stop.
Don't skip 1 and 2: without the new keys every edge function loses the database
at step 7. The self-hosted cutover needs its gateway to accept the publishable
key before an app build carrying one points at it.

**Where the legacy keys are held or assumed** (2026-12-22; "ready" means it
runs on either format. None has met a real new key yet; steps 2 to 4 are that test)

| Surface | Where | State |
|---|---|---|
| Web client | `src/integrations/supabase/client.ts:10`, `src/lib/env.ts:46`, `src/lib/errorHandler.ts:121`, `src/pages/AdminGscCallback.tsx:39`, `src/components/admin/SearchTrafficDashboard.tsx:222,409`, `.../OAuthProviderSetup.tsx:72` | Ready: key on `apikey`, supabase-js 2.116 never sends a new key as a bearer |
| Pages Functions | `functions/_middleware.ts:186,254,1471,1558`, `functions/calendar/[[path]].ts:122,187` | Ready: `src/lib/supabaseKeyHeaders.ts` |
| Edge functions, who is calling | `_shared/callerKind.ts:88`; used by `apiKeyAuth.ts`, `rateLimit.ts`, `log-error`, `moderate-content`, `notify-event-submission`, `triage-event-submission` | Ready |
| Edge functions, calling each other | `agent-control`, `agent-data-quality`, `ai-article-pipeline`, `data-quality-heal`, `pseo-batch-worker`, `run-scheduled-audit`, `social-daily-poster`, `_shared/agents/data-quality-sweeper.ts` | Ready |
| Edge functions, their own database client | Every function: `git grep -ln "serviceKey" supabase/functions` | Ready: `serviceKey()` from `_shared/supabaseKeys.ts`; `scripts/check-edge-supabase-keys.mjs` fails on a direct read |
| Edge functions, anon client | `api-events`, `api-restaurants`, `email-unsubscribe`, `export-analytics-data`, `image-proxy`, `search-new-hotels`, `search-new-restaurants` | Ready: `publicKey()` from the same file. `log-error` and `track-ad-event` still read `SUPABASE_ANON_KEY`, only to recognise the bearer an installed app sends |
| pg_cron and Vault | `app_secret('service_role_key')` as a bearer: `git grep -n "app_secret('service_role_key')" supabase/migrations` | Ready: targets have `verify_jwt = false` and accept a secret key as a bearer; a test covers new jobs |
| Workflows | `git grep -nE "secrets.*SUPABASE_[A-Z_]*KEY" .github/workflows` | Ready: values only. The one hand-written request (`event-crawler.yml`, job `update-ai-config`) picks its headers by key format |
| Crawler | `crawlers/requirements.txt:12` | Ready: supabase-py 2.15 and older reject a non-JWT key, so the floor is 2.16 |
| Scripts | `git grep -ln "supabaseKeyHeaders" scripts` | Ready: `supabaseKeyHeaders()` from `scripts/lib/supabaseKeyHeaders.mjs`; its test fails on a hand-written pair. The rest use supabase-js. The two `scripts/windows/*writeup*.ps1` call a function that no longer exists |
| iOS | `ios/DesMoinesInsider/Services/SupabaseService.swift:43`, `ErrorSink.swift:45`, `ios/DesMoinesInsiderClip/ClipEventsViewModel.swift:84` | Ready, not compiled. `ios/project.yml` needs supabase-swift 2.53.0 or later: its [release notes][sw] say "never send new-format key as Bearer" on function calls |
| Android | `android/app/build.gradle.kts:131`, `SupabaseClient.kt:49` (supabase-kt 3.1.1) | Should work, not run. 3.1.1 [sends the key in both headers][kt1] when signed out. That is the equal-bearer case the Data API tolerates, and the three functions the app calls signed out (`version-check`, `log-error`, `get-sponsored-pick`) have `verify_jwt` off. [3.7.0][kt2] stopped doing it for functions ("forbid using new api key as fallback") but is built with Kotlin 2.4 and Ktor 3.5; the app is on 2.2.10 and 3.0.3, so that upgrade is its own job |
| Secret scanners | `.githooks/pre-commit`, `secret-scan.yml`, `secret-history-scan.yml`, `_shared/scrubPii.ts` | Ready: they match `sb_` keys as well as JWTs |

### Stripe
| Secret | Where set |
|---|---|
| `VITE_STRIPE_PUBLISHABLE_KEY` | `.env`, Cloudflare Pages (public) |
| `STRIPE_SECRET_KEY` | Supabase function secrets |
| `STRIPE_WEBHOOK_SECRET` | Supabase function secrets |
| `STRIPE_PRICE_*` | Supabase function secrets / config |

**Rotate:** Stripe Dashboard → Developers → API keys → *Roll* the secret key
(grace period available). Webhook secret: Developers → Webhooks → roll signing
secret, then `supabase secrets set STRIPE_WEBHOOK_SECRET=whsec_…`.

### AI providers
| Secret | Where set |
|---|---|
| `ANTHROPIC_API_KEY` (a.k.a. `CLAUDE_API` / `CLAUDE_API_KEY`) | Supabase function secrets |
| `OPENAI_API_KEY` | Supabase function secrets |

**Rotate:** provider console → create new key → `supabase secrets set …` →
revoke the old key.

### Email
| Secret | Where set |
|---|---|
| `AWS_SES_ACCESS_KEY_ID` | Supabase function secrets; Infisical `des-moines-insider-b-yvw`, env `prod`, folder `/edge-functions` |
| `AWS_SES_SECRET_ACCESS_KEY` | same |
| `AWS_SES_REGION` (`us-east-2`), `SES_FROM_ADDRESS`, `SES_CONFIGURATION_SET`, `SES_SNS_TOPIC_ARN` | same (config, not secret) |

All mail goes through Amazon SES (`_shared/email.ts`). The key is an IAM access
key allowed `ses:SendEmail`; an SES SMTP password is a derived value and does
not work as `AWS_SES_SECRET_ACCESS_KEY`.

**Rotate:** IAM console → the sending user → create a second access key →
`supabase secrets set AWS_SES_ACCESS_KEY_ID=… AWS_SES_SECRET_ACCESS_KEY=…` and
update Infisical → confirm a send lands in `email_log` as `sent` → deactivate,
then delete, the old key.

### Google
| Secret | Where set |
|---|---|
| `GOOGLE_PLACES_API` | Supabase function secrets |
| `VITE_GOOGLE_CLIENT_ID` | `.env` (public) |
| `GSC_CLIENT_ID` / `GSC_CLIENT_SECRET` | Supabase function secrets |
| `PAGESPEED_INSIGHTS_API_KEY` | Supabase function secrets |

**Rotate:** Google Cloud Console → APIs & Services → Credentials → regenerate /
create new → update secret → revoke old. Restrict keys by API + referrer.

### Platform automation controls (not credentials, but env-gated)
`EDGE_FUNCTION_API_KEY` (rotate like any shared key),
`CRAWLER_DOMAIN_ALLOWLIST`, `CRAWLER_ALLOW_ALL`, `CORS_PREVIEW_ORIGINS`,
`ALLOW_LOVABLE_PREVIEWS` — see `.env.example`.

---

## Prevention (in place)
- **`.env` gitignored** (`.env`, `.env.local`, `.env.*.local`).
- **Pre-commit hook** `.githooks/pre-commit` (activated by the npm `prepare`
  script via `core.hooksPath`) blocks committing env files and runs gitleaks
  locally if installed.
- **CI secret scanning**: `.github/workflows/pr-checks.yml` runs
  `gitleaks/gitleaks-action@v2` with `.gitleaks.toml`; the build fails on any
  newly-detected credential.

## If a secret leaks
1. Rotate it immediately (steps above) — assume it's compromised.
2. Update every store that holds it (Supabase secrets, Cloudflare Pages, GitHub
   Actions, local `.env`).
3. Re-deploy affected edge functions.
4. Review access logs for misuse.
5. Add a gitleaks rule / allowlist entry as appropriate and record it here.
