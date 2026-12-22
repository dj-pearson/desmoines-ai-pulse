# Secrets — Inventory & Rotation Runbook

**Owner:** platform owner · **Last updated:** 2026-12-21 (WEB-SEC-112)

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

**Rotate the Supabase API keys (see §Supabase below).** Until rotated, anyone
with the repo history has full service-role DB access. These paths are
Editing the migration files does **not** remove the value from git history;
rotation is the only real remediation.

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
      not the one-line rotation: that one breaks the installed apps.
- [ ] Set the Vault secret `service_role_key` if it is not already set. Until
      it is, the rewritten functions send unauthenticated requests and pg_cron
      still records SUCCESS, because enqueueing worked (WEB-OPS-007). The
      migration raises a warning saying so at apply time.
- [ ] `android/app/google-services.json` is no longer tracked. CI must provide
      it from a secret before the next Android build (AND-AUDIT-010).

**Rotation date:** _not recorded — owner to fill in_

---

## Inventory & rotation steps

### Supabase (DB, Auth, Storage, Edge Functions)
| Secret | Where set | Notes |
|---|---|---|
| `VITE_SUPABASE_URL` | `.env`, Cloudflare Pages env | Public (browser). |
| `VITE_SUPABASE_ANON_KEY` | `.env`, Cloudflare Pages env | Public by design. |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase (injected), CI, admin scripts, Vault as `service_role_key` | **Full DB access, never expose.** May hold an `sb_secret_` key everywhere but the injected one. |
| `SUPABASE_SECRET_KEYS`, `SUPABASE_PUBLISHABLE_KEYS` | Supabase (injected into functions) | JSON, name to key. |
| `ACCEPT_LEGACY_SERVICE_KEY` | Supabase function secrets | Not secret. `false` makes edge functions refuse the legacy `service_role` key. |
| `SUPABASE_DB_URL` / `DATABASE_URL` / `SUPABASE_DB_PASSWORD` | local `.env` for backup scripts; `SUPABASE_DB_URL` also in the GitHub environment `Backup` | Direct Postgres. |
| `BACKUP_S3_*` | GitHub environments `Backup` (write) and `Backup Drill` (read-only) | Off-platform backup bucket. |
| `BACKUP_AGE_RECIPIENT`, `BACKUP_AGE_IDENTITY` | `Backup` and `Backup Drill`; the identity also in the password manager | Encrypts and opens backups. **Lose the identity and every backup is unreadable.** Rotating it leaves old backups needing the old one. |

**Rotate:** a secret key (`sb_secret_...`) is created and deleted on its own in
Supabase Dashboard > Settings > API Keys. The legacy `anon` / `service_role`
pair can't be: see the next section.

### Retiring the leaked legacy keys (WEB-SEC-112)

The installed apps don't have to break. Supabase's publishable
(`sb_publishable_...`) and secret (`sb_secret_...`) keys work beside the legacy
pair, so new builds ship first and the legacy pair goes last. Docs read
2026-12-21:

| Question | What Supabase says | Source |
|---|---|---|
| Do both work at once? | "Both key systems work at the same time." The legacy pair is due for deprecation in early 2027 | [API keys][k] |
| What does disabling the legacy pair do? | Both legacy keys stop, never one alone. It can be undone, but undoing it restores the leaked key | [Rotate a leaked key][r] |
| Are users signed out? | Not by disabling: user sessions are separate JWTs. Changing the legacy secret in place signs everyone out; moving to signing keys and rotating doesn't, if you wait 1h15m before revoking | [Migrating][m], [Signing keys][j] |
| Is disabling enough? | No. "Also revoke the legacy JWT secret ... anything that still trusts the secret can accept the leaked key" | [Rotate a leaked key][r] |
| Where does a new key go? | `apikey`, not `Authorization: Bearer`. The Data API tolerates a bearer equal to `apikey` | [API keys][k], [announcement][a] |
| Edge functions with `verify_jwt`? | Turn it off for callers that send a key and authorize in code. The pages disagree on whether the check accepts one, so step 2 tests it | [Migrating][m], [Auth headers][h] |
| `pg_cron` / `pg_net`? | A secret key as a bearer is rejected when `verify_jwt` is on; send it on `apikey` | [Migrating][m] |

[k]: https://supabase.com/docs/guides/getting-started/api-keys
[m]: https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys
[r]: https://supabase.com/docs/guides/security/rotate-leaked-api-keys
[j]: https://supabase.com/docs/guides/auth/signing-keys
[h]: https://supabase.com/docs/guides/functions/auth-headers
[a]: https://github.com/orgs/supabase/discussions/29260

**Step 8 ends the exposure; step 7 alone doesn't.** After step 7 the leaked key
fails as an `apikey`, but it is still a correctly signed `service_role` JWT, so
a request with the public key on `apikey` and the leaked key as the bearer
should still be honoured (inferred from the docs, not tested). Issue #478's
check sends the leaked key in both places, so it prints 401 after step 7
already. Our own handlers are a third place that accepts it: they compare it
with `SUPABASE_SERVICE_ROLE_KEY`, which step 6 stops.

| # | Step | Breaks | Undo |
|---|---|---|---|
| 1 | Release this change (functions plus `supabase/config.toml`). Finish the open rows of the inventory first | Nothing; without new keys the code behaves as before. If the project already has them, the converted functions start using the secret key now | Redeploy |
| 2 | Settings > API Keys: make sure a publishable and a secret key named `default` exist, and add a secret key named `cron`. Test: `curl -i -X POST -H "apikey: $PUBLISHABLE_KEY" $VITE_SUPABASE_URL/functions/v1/track-ad-event -d '{}'`. An error from the function is a pass. A 401 naming a JWT means every function signed-out visitors call also needs `verify_jwt = false`; stop there | Nothing | Delete the new keys |
| 3 | Vault: `SELECT vault.update_secret(id, 'NEW_CRON_KEY') FROM vault.secrets WHERE name = 'service_role_key';` Then delete the query. Watch `npm run check-cron-http` for a day | Scheduled jobs, if step 1 isn't live | Put the old value back |
| 4 | GitHub (`Scrape` and repo secrets): `SUPABASE_SERVICE_ROLE_KEY` to a secret key; `SUPABASE_ANON_KEY` and `VITE_SUPABASE_ANON_KEY` to the publishable key. Cloudflare Pages: `VITE_SUPABASE_ANON_KEY` to the publishable key, then redeploy. Make.com and any admin `.env` too. Names stay, only values change | Nothing expected; anything missed still runs on the legacy pair | Put the old values back |
| 5 | Ship iOS and Android builds with the publishable key. Wait for adoption (`app_version_checks`), then raise `MIN_SUPPORTED_APP_VERSION` to those builds and give it two weeks | Older builds get the force-update screen | Lower the minimum |
| 6 | `supabase secrets set ACCEPT_LEGACY_SERVICE_KEY=false`. Edge functions stop honouring the leaked key | Any server caller missed in 3 or 4 gets 401 from our functions | Unset it |
| 7 | API Keys page: check "last used" on the legacy pair, then disable it | Every app build and script still on a legacy key, including `version-check`-blocked builds. No sign-outs | Re-enable, which also restores the leaked key |
| 8 | JWT Keys page: Migrate JWT secret, Rotate, sign in on the site and one app and use a feature that calls a function, wait 1h15m, then **Revoke** the legacy secret. **The exposure ends here** | Sessions not refreshed since the rotation renew themselves. If functions reject the new tokens after Rotate, rotate back before revoking | Move the revoked key to standby and rotate to it |
| 9 | Run the check in #478, then repeat it with `apikey` set to the publishable key and only the old key as the bearer. Every line must say 401. Record the date below | Nothing | |

If someone is using the leaked key today, skip to 6, 7 and 8 and accept that the
apps and anything unconverted stop. The self-hosted cutover needs its gateway to
accept the publishable key before an app build carrying one points at it.

**Where the legacy keys are held or assumed** (2026-12-21; "ready" means it runs
on either format)

| Surface | Where | State |
|---|---|---|
| Web client | `src/integrations/supabase/client.ts:10`, `src/lib/env.ts:46`, `src/lib/errorHandler.ts:121`, `src/pages/AdminGscCallback.tsx:39`, `src/components/admin/SearchTrafficDashboard.tsx:222,409`, `.../OAuthProviderSetup.tsx:72` | Ready: key on `apikey`, supabase-js 2.116 never sends a new key as a bearer |
| Pages Functions | `functions/_middleware.ts:185,253,1455,1542`, `functions/calendar/[[path]].ts:122,187` | Ready: `src/lib/supabaseKeyHeaders.ts` |
| Edge functions, who is calling | `_shared/callerKind.ts:88`; used by `apiKeyAuth.ts`, `rateLimit.ts`, `log-error`, `moderate-content`, `notify-event-submission`, `triage-event-submission` | Ready |
| Edge functions, calling each other | `agent-control`, `agent-data-quality`, `ai-article-pipeline`, `data-quality-heal`, `pseo-batch-worker`, `run-scheduled-audit`, `social-daily-poster`, `_shared/agents/data-quality-sweeper.ts` | Ready |
| Edge functions, their own database client | Every function: `git grep -ln "serviceKey" supabase/functions` | Ready: `serviceKey()` from `_shared/supabaseKeys.ts`; `scripts/check-edge-supabase-keys.mjs` fails on a direct read |
| Edge functions, anon client | `api-events`, `api-restaurants`, `email-unsubscribe`, `export-analytics-data`, `image-proxy`, `search-new-hotels`, `search-new-restaurants` | Ready: `publicKey()` from the same file. `log-error` and `track-ad-event` still read `SUPABASE_ANON_KEY`, only to recognise the bearer an installed app sends |
| pg_cron and Vault | `app_secret('service_role_key')` as a bearer: `git grep -n "app_secret('service_role_key')" supabase/migrations` (25 files) | Ready: targets have `verify_jwt = false` and accept a secret key as a bearer; a test covers new jobs |
| Workflows | `.github/workflows/event-crawler.yml:140,293`, `rls-config-audit.yml:54-193`, `deploy-edge-functions.yml:184`, `e2e.yml:58,165,246`, `pr-checks.yml:375,488`, `stale-openings-check.yml:41`, `weekend-article.yml:73`, `android-release.yml:255`, `ios-native-release.yml:77`, `ios-screenshots.yml:113` | Ready: values only |
| Crawler | `crawlers/catchdesmoines_crawler.py:551` | Ready: supabase-py 2.15 and older reject a non-JWT key, so the floor is now 2.16 |
| Scripts | `git grep -nE "Bearer .\{(key|KEY|SB_KEY|SUPABASE_KEY)\}" scripts` (26 files) | Work through the equal-to-`apikey` allowance; not tested with a new key |
| iOS | `ios/DesMoinesInsider/Services/SupabaseService.swift:43`, `ErrorSink.swift:45`, `ios/DesMoinesInsiderClip/ClipEventsViewModel.swift:84` | `ErrorSink` ready, not compiled. Build with supabase-swift 2.53 or later, whose notes say it handles new keys |
| Android | `android/app/build.gradle.kts:131`, `SupabaseClient.kt:49` (supabase-kt 3.1.1) | **Unverified:** try a signed-out function call on a test build before step 5 |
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
