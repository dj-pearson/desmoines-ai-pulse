# CLAUDE.md - AI Assistant Development Guide

**Project**: Des Moines AI Pulse — modern web platform for Des Moines events, restaurants, and attractions, powered by AI.

## Tech Stack

- **Frontend**: React 18 + TypeScript, Vite 5, React Router v6, TanStack Query v5, React Hook Form + Zod
- **UI**: shadcn/ui (Radix), Tailwind CSS 3, Lucide icons; Three.js, Leaflet, FullCalendar, Recharts
- **Backend**: Supabase (Postgres, Auth, Storage, Realtime, Edge Functions on Deno)
- **Hosting/CI**: Cloudflare Pages, GitHub Actions
- **Testing**: Playwright (E2E, a11y, performance)
- **Tooling**: ESLint 9, TypeScript 5.5, npm
- **Integrations**: Stripe (subscriptions/campaigns), OpenAI/Anthropic, Amazon SES (all mail, `_shared/email.ts`), Puppeteer

## Project Structure

```
src/
├── components/        # React components (ui/ for shadcn primitives)
├── hooks/             # custom hooks (`ls src/hooks | wc -l` - 160 on 2026-09-19)
├── contexts/          # AuthContext, etc.
├── integrations/supabase/  # Client + generated types
├── lib/               # Utilities (errorHandler, safeStorage, utils)
├── pages/             # Route pages
└── App.tsx            # Routing entry
supabase/
├── functions/         # Edge Functions, _shared/ for CORS, rate limiting, validation
│                     # (`ls supabase/functions | wc -l` - 166 on 2026-09-19)
└── migrations/        # SQL migrations (`ls supabase/migrations/*.sql | wc -l` - 396)
tests/                 # Playwright suites
scripts/               # Utility scripts
```

## Architecture Patterns

### Data Flow
- **Server state**: TanStack Query with custom hooks (`useEvents`, `useRestaurants`, etc.)
- **Client state**: React hooks + Context
- **Real-time**: Supabase subscriptions

```typescript
const { data, isLoading } = useQuery({
  queryKey: ['events', filters],
  queryFn: () => fetchEvents(filters),
  staleTime: 5 * 60 * 1000,
});
```

### Authentication
Centralized via `AuthProvider` (`src/contexts/AuthContext.tsx`). Use `useAuth()` for `{ user, isAuthenticated, isAdmin, login, logout }`. Wrap admin pages in `<ProtectedRoute>`. Google OAuth supported.

### Subscription Tiers
Free / Insider / VIP. Gate premium content with `<PremiumGate feature="..." requiredTier="insider">`. Check status with `useSubscription()` → `{ tier, isPremium, hasFeature }`.

### Edge Functions
Use shared middleware from `supabase/functions/_shared/`:
- `corsHeaders` — environment-aware CORS
- `rateLimiter` — 100 req / 15 min per IP
- `validateInput` — schema validation

Always handle `OPTIONS` preflight, rate-limit, then validate before logic.

### Routing
- Public: `/`, `/events`, `/restaurants`, `/attractions`
- SEO landings: `/events/today`, `/restaurants/open-now`, etc.
- AI: `/trip-planner`
- Auth: `/auth`, `/profile`, `/dashboard`
- Protected: `/admin/*` (admin role)
- Dynamic: `/events/:id`, `/restaurants/:id`

Use lazy loading for heavy pages:
```typescript
const Page = lazy(() => import("./pages/Page"));
<Suspense fallback={<PageLoader />}><Page /></Suspense>
```

## Database

Core tables: `events`, `restaurants`, `attractions`, `profiles`, `campaigns`.

**Do not assume a table exists because it is named in this file or in `types.ts`.** Probed against production 2026-08-11: `favorites`, `ratings`, `reviews` and `advertisements` were listed here as core tables and all four return `42P01 (relation does not exist)`. They have been removed from the list above. This is not a documentation nit — code was written against them, it type-checks, and it fails only at runtime as an empty state (WEB-QA-017 tracks 179 such references, of which a production probe confirmed 45 missing tables and 32 missing columns, with zero false positives).

To check a table before you write against it, ask PostgREST rather than reading the generated types — the types can be stale, and absence there is not proof:

```bash
curl -s -H "apikey: $VITE_SUPABASE_ANON_KEY" \
  "$VITE_SUPABASE_URL/rest/v1/<table>?select=*&limit=1"
# 42P01 = no such table, 42703 = no such column, [] = exists (RLS may hide rows)
```

To check **everything at once**, with credentials in the environment:

```bash
npm run check-schema:probe          # --json for machine-readable output
```

It probes every table and RPC the code references (276 today) and classifies
each. The line to read first is "in types.ts but MISSING": a reference the
static `npm run check-schema` calls fine and that production answers 42P01 on.
Nothing else in this repo can catch those, and they are the shape that produced
WEB-QA-017. Read-only: `select=*&limit=0` and an argument-less RPC POST touch
no data. The key is read from the environment and never printed.

Common columns across content tables: `id` (UUID PK), `name`/`title`, `description`, `category`, `image_url`, SEO fields (`seo_title`, `seo_description`, `seo_keywords`), GEO fields (`geo_summary`, `geo_key_facts`, `geo_faq`), `latitude`, `longitude`, `created_at`, `updated_at`.

**RLS is enabled on all tables.** Pattern: public read, authenticated write with role checks, admin-only for sensitive ops. Auto-update `updated_at` via triggers.

**There is no geocoding trigger.** This file said "geocoding triggers maintain
lat/lng" and it was never true: `auto_geocode_location()` only ever
`RAISE NOTICE`d that a row needed geocoding, and a NOTICE from a BEFORE trigger
goes to the Postgres log and nowhere else. The claim is why four separate
nightly jobs were written to backfill the same coordinates. What the trigger
actually does is keep `geom` in sync with the numeric pair, and it is now named
for that (`sync_geom_from_latlng`, migration 20260919000005).

Coordinates are set **at ingest**, from a known-venue match, by
`supabase/functions/_shared/knownVenues.ts` - used by both `firecrawl-scraper`
and `ai-crawler`. `data-quality-heal-nightly` is the safety net for rows the
match refused. If you add an ingestion path, call `findKnownVenue` and spread
`venueCoordinates` into the row; a Deno test asserts both scrapers do.

Generated types live in `src/integrations/supabase/types.ts`:
```typescript
type Event = Database['public']['Tables']['events']['Row'];
```

## Conventions

### TypeScript
- Avoid `any`; use generated Supabase types
- Current config is relaxed (`strictNullChecks: false`); add compliant files to `tsconfig.strict.json` and verify with `npm run type-check:strict`

### React
- Function components only; type all props with interfaces
- Named exports preferred (default exports for pages only)
- Encapsulate logic in custom hooks (`use-*` naming)
- Break down large components

### Vite Environment
```typescript
// ❌ process.env.NODE_ENV
// ✅ import.meta.env.DEV / .PROD / .MODE
const url = import.meta.env.VITE_SUPABASE_URL;
```

### Storage
```typescript
// ❌ localStorage.setItem(...) — crashes in private mode
// ✅
import { storage } from '@/lib/safeStorage';
storage.set('key', value);
storage.get('key', defaultValue);
```

### Error Handling
```typescript
import { handleError, withErrorHandling } from '@/lib/errorHandler';

try { await op(); }
catch (error) { handleError(error, { component: 'X', action: 'Y' }); }

const data = await withErrorHandling(
  async () => await fetch(),
  { component: 'X', action: 'fetch' },
  fallbackValue
);
```

### Logging
`console.*` is stripped in production (`vite.config.ts` → `esbuild.drop`). Wrap dev logs in `if (import.meta.env.DEV)`.

### Naming
- Components: `PascalCase`
- Hooks/utils: `camelCase` (hooks prefixed `use`)
- Constants: `UPPER_SNAKE_CASE`
- Types/interfaces: `PascalCase`

### Imports (order)
External → internal components → hooks → utilities → types → styles.

## Testing

**Writing a spec is not the same as running it** (WEB-CI-028). `playwright.config.ts`
has `testDir: './tests'`, so `npm test` runs everything locally and a new spec looks
wired up — but **no CI workflow uses that config**. The lanes name their specs
explicitly, so a spec nobody adds to a lane is written, committed, and never executed
again. Nine were in that state when this was written. `npm run check-e2e-lanes`
ratchets the list.

### What actually runs in CI (`.github/workflows/e2e.yml`)

| Lane | Config | Specs | Required? |
|---|---|---|---|
| Smoke | `playwright.smoke.config.ts`, against a production build | the `testMatch` list in that config (about 87 specs on 2026-09-30; read the config, not this row) | **Yes** — no `continue-on-error` |
| Accessibility (axe) | `playwright.a11y.config.ts`, against a production build | the axe block only | **Yes** |
| Broad suites | `playwright.config.ts` | accessibility, links-and-buttons, forms, mobile-responsive | No — `continue-on-error: true` |

Everything else in `tests/` runs only when someone runs it by hand. See
`.github/e2e-lane-baseline.json` for the current list.

**A spec that needs rows uses `tests/support/fixtureBackend.ts`.** The smoke
lane builds with placeholder `VITE_SUPABASE_*`, so every query fails and no list
page ever shows a result. `installFixtureBackend(page)` answers PostgREST from
fixtures, which is what let the three filter specs above join the lane after
four passes of "they need a live backend". It does not emulate filtering on
purpose - a fake that pretended to would let a broken filter pass. Two things it
had to get right, both of which presented as "the backend is down": a count-only
query is a HEAD request and must not be given a body, and an RPC's return shape
is part of its contract (`get_rotated_restaurants` returns
`{ restaurant_data, total_count }`, not bare rows).

### Configs

- `playwright.config.ts` — base URL `http://localhost:8080`, chromium/firefox/webkit
  desktop plus mobile projects, 60s timeout, 2 retries on CI. Sweeps all of `tests/`
  except `route-smoke.spec.ts`.
- `playwright.smoke.config.ts` — base URL `http://localhost:4173`, an explicit
  `testMatch` of the critical journeys.
- `playwright.a11y.config.ts` — base URL `http://localhost:4174`, the axe block.

### Commands

```bash
npm test                  # every spec in tests/, locally only
npm run test:a11y         # accessibility
npm run test:mobile       # mobile responsive
npm run test:performance  # performance
npm run test:ui           # interactive UI
npm run check-e2e-lanes   # which specs no CI lane runs
```

There are **no visual snapshots**. `visual-regression.spec.ts` carried 37MB of
`-win32` baselines that could not match on any CI runner, so its two screenshot tests
are gone; the fourteen DOM-measuring tests survive as `layout-integrity.spec.ts`.

## Common Commands

```bash
# Development
npm run dev                 # http://localhost:8080
# validate is ~30 offline checks, then eslint, then the app-project type
# ratchet. It runs NO tests - `npm test` and the Deno suites are separate.
# About 3m30s cold, most of it the type ratchet; about 35s warm, because
# tsc and eslint cache under node_modules/.cache (rm -rf it to go cold).
npm run validate            # checks + lint + type-check (no tests)
npm run validate:strict     # strict variant
npm test                    # all Playwright tests (not part of validate)

# Build
npm run build               # production
npm run build:analyze       # bundle analysis

# Database
supabase db push                      # apply migrations
supabase migration new <name>         # new migration; rename it to sort after
                                      # the newest file (the repo is dated ahead,
                                      # see npm run check-migration-order)
supabase functions deploy <name>      # deploy edge function
supabase secrets set KEY=value        # set secret

# Scripts (in scripts/)
npm run crawl-events:apply            # crawl + apply events
npm run convert-timezones:apply       # convert event timezones
tsx scripts/backfill-coordinates.ts   # backfill lat/lng
npm run generate-sitemaps            # all sitemaps; also runs inside npm run build
```

## Critical Rules

These override anything else in this file. Read before doing work.

### Money is decided on the server

Nothing the browser computes may reach a row that says what someone is charged.
For advertisers, `useCampaignQuote()` in `src/hooks/useCampaignQuote.ts` shows
the total by calling `calculate_campaign_pricing()` itself, the same call
`create-campaign-checkout` makes, so the page has no formula of its own; the
trigger on `campaign_placements` and `create-campaign-checkout` decide the
amount, server-side. There is no admin price override: a discount is a Stripe
promotion code, and what was actually paid is recorded on the campaign
(`amount_paid_cents`). WEB-ADS-003 is what happens when that slips: the
summary totalled a hardcoded daily rate with no volume discount while the stored
row came from the RPC with one, so the page said $70 and the row said $66.50.
Two formulas for one price is a bug generator. Same rule for subscriptions -
`create-subscription-checkout` owns the plan and the amount.

### Work goes straight to develop

**All non-emergency work commits or merges to `develop` directly, with no PR.** This is the owner's standing decision (2026-11-08): the PR step on `develop` cost a day of red, mutually blocking PRs and gave no review in return, because there is one person to approve. It applies to every kind of change: features, fixes, docs, chores, dependency bumps. A short-lived work branch is fine for something large; merge it into `develop` yourself when it is done instead of opening a PR.

`develop` is the repository's default branch on GitHub (since 2026-12-06), so a fresh clone, a cloud session, `gh pr create` and the dependency bot all start from it and target it without anyone remembering to. Nothing on `develop` reaches production until a release is merged into `main` (see **Cutting a release** below).

Before you push to `develop`, run what the PR checks would have run on the change: `npm run validate`, the unit tests for what you touched, and the Deno suite for any edge function you touched. CI still runs on every push to `develop`, and a red `develop` is yours to fix next.

| Phrase the user used | Where it goes |
|---|---|
| "production bug", "live site is broken", "users are seeing X right now", "hotfix" | `hotfix/<short-slug>` from `main`, PR into `main`, then merge `main` into `develop` |
| "release prep", "cut a release", "ship v1.4", "push it to production" | Run `/release`: a PR from `develop` into `main` titled `Release vX.Y.Z`. Open it; the owner merges it |
| "submit to App Store", "ship the Android build" | A release as above, then `ios-native-release.yml` / `android-release.yml` by hand |
| Anything else | Commit to `develop` |

If it is unclear whether something is a production emergency or ordinary work, **ask**. Otherwise don't ask which branch: it is `develop`.

### Never do these (rulesets will block, but don't try)

- Force-push to `main`, `develop`, `release/*`, or `hotfix/*`.
- Delete `main`, `develop`, `release/*`, or `hotfix/*`.
- Commit directly to `main`; it changes only through a release PR from `develop` (or a `release/x.y.z` train) or a `hotfix/*` PR. (`develop` is the opposite: commit to it directly, see above.)
- Merge a release PR yourself. Opening it is the agent's job; merging it is the owner's decision, because the merge is the deploy.
- Squash or rebase a PR into `main`. Merge commit only, so `main` and `develop` keep one history and the next release lists only what is new.
- Open a PR into `main` from a work branch (`claude/*`, `feat/*`, `fix/*`). Work reaches `main` through `develop`.
- Skip pre-commit / CI hooks with `--no-verify` (see top of this file).
- Ship a destructive DB migration (DROP COLUMN, NOT NULL tightening, enum value removal, RPC arg removal) in the same release that introduces the new shape. See **Backward Compatibility** below.

## Branching & Release

This project has **three live client surfaces** (web, iOS app, Android app) and one shared backend (Supabase). The branching model has to keep older mobile clients working while web ships continuously.

### Branch → deploy surface map

| Branch / pattern | Deploys to | Purpose |
|---|---|---|
| `main` | **Web prod** (Cloudflare Pages auto-deploys on push) and the edge functions (`deploy-edge-functions.yml`). | Production. Changes only by merging a release or hotfix PR. Every merge is tagged `vX.Y.Z` and published as a GitHub Release. |
| `develop` | Web preview / staging (Cloudflare Pages preview deploys per commit). Internal-only mobile builds (TestFlight internal / Play internal track) cut from here on demand. | The default branch and the long-lived integration branch. All non-emergency work is committed or merged here directly, without a PR, and waits here until a release. |
| `release/x.y.z` | Web prod **candidate** (preview URL); mobile store submission candidate (TestFlight external / Play closed testing). | Optional. Only when a release needs days of stabilization while `develop` keeps moving: bug fixes, version bumps, store metadata, no new features. Its PR into `main` is released the same way. |
| `hotfix/<slug>` | Direct fast-path to prod, skipping queued features on `develop`. Web deploys when merged to `main`; mobile may need an out-of-band store submission. | Emergency-only. Branch from `main`, PR into `main` AND `develop`. |
| `claude/<slug>`, `feat/<slug>`, `fix/<slug>`, `docs/<slug>`, `chore/<slug>` | Nothing. | Optional, for large changes only. Branch from `develop` and merge back into `develop` yourself; no PR. |

### Cutting a release

This is the system GradeThread and EatPal use (the Server repo's `docs/ci-standard.md`). **Merging the release PR is the release.** Nobody tags by hand and nobody edits a version file.

1. `/release` (or `/release minor`, `/release major`) runs `npm run release`, which reads the tags and the difference between `origin/main` and `origin/develop` and prints the PR title (`Release vX.Y.Z`) and a body: the commits by type, every migration added, every edge function touched, whether iOS or Android source changed, and the before/after checklist. The first release is `v1.0.0`; after that the default is a patch bump.
2. Migrations in the release are applied with `supabase db push` **before** the merge, so the database has the new shape before the site that reads it deploys. That is safe only because migrations are additive (Backward Compatibility below); the body flags any that are not.
3. The owner merges the PR with a **merge commit** once the required checks are green.
4. On the push to `main`: Cloudflare Pages builds the site, `deploy-edge-functions.yml` deploys the functions the release changed, `release-tag.yml` tags the merge commit from the version in the PR title and publishes the GitHub Release with the PR body as its notes, and `backmerge.yml` merges `main` back into `develop` (it also runs Mondays, in case a run was missed).

A release starts no mobile build. Scheduled jobs that write to or audit production (`event-crawler`, `weekend-article`, `prerender-rebuild`, `rls-config-audit`, `stale-openings-check`) check out `main` explicitly, because a scheduled workflow otherwise runs the default branch, which is unreleased code. A new scheduled job that touches production needs the same `ref: main`.

### Rules of thumb

- **Hotfixes branch from `main`, not `develop`.** `develop` may contain unreleased features you don't want to ship as part of a hotfix. `backmerge.yml` merges `main` into `develop` after the hotfix lands, so the fix isn't lost on the next release; if it reports a conflict, resolve the PR it opens. A merged hotfix is tagged as a patch release.
- **Web ships independently of mobile.** A web-only change goes out with the next release PR from `develop` and deploys to Cloudflare Pages on merge to `main`. Mobile workflows are `workflow_dispatch`-only and don't trigger.
- **Mobile review in flight ≠ frozen web.** While iOS/Android are in App Store/Play review, keep releasing web on the same cadence — just don't bump the mobile binary version until the previous one clears review.
- **Tags on `main` are made by `release-tag.yml`, not by hand.** Pattern: `vX.Y.Z` for a release; `ios-vX.Y.Z+build` and `android-vX.Y.Z+code` for store builds. Mobile release workflows take version inputs explicitly; tags are documentation, not triggers. The `tags` ruleset stops a `v*` tag being moved or deleted.
- **One release PR at a time.** A second one open against `main` is how two releases end up with the same version.
- **`release/x.y.z`, when used, accepts merges only from `develop`** (cut point) and small fix-up PRs branched from `release/x.y.z` itself. No feature work goes into `release/*`.
- **`MIN_SUPPORTED_APP_VERSION`** (defined in `supabase/functions/_shared/`, see Backward Compatibility) is load-bearing — older iOS/Android binaries still in the wild rely on the backend keeping shapes they read.

### Conventional commits

`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`, `perf:`. Scope is encouraged: `feat(events): …`, `fix(ios): …`.

## Backward Compatibility — Persistent State

Three surfaces carry persistent state that older clients depend on. All three follow the same multi-release deprecation flow.

### The deprecation flow (memorize this)

1. **Release N**: add the new shape alongside the old. Dual-write (server populates both). Old readers keep working.
2. **Release N+1**: migrate readers (web + new mobile binaries) to the new shape. Old shape is still populated but unused by new code.
3. **Release N+M** (where `M` is large enough that `MIN_SUPPORTED_APP_VERSION` ≥ the binary shipped in N+1): retire the old shape. Now safe to drop.

Never compress these steps into a single release while live clients exist.

### 1. Supabase Postgres (the database)

**Always safe in a single release:**
- `CREATE TABLE`
- `ADD COLUMN ... NULL` (no default that forces a table rewrite on big tables)
- `CREATE INDEX CONCURRENTLY`
- `CREATE OR REPLACE FUNCTION` that **adds** an optional parameter (with default) or **adds** a returned column
- New RLS policy that loosens access; new view; new enum **value** (additive only)

**Never do in a single release** (split across releases per the flow above):
- `DROP COLUMN` / `DROP TABLE` / `DROP TYPE`
- `RENAME COLUMN` / `RENAME TABLE` (drops the old name from the client's POV)
- Tightening: adding `NOT NULL` to an existing column, tightening a `CHECK`, narrowing a type (`text → varchar(50)`), changing default values that affect existing rows
- **Removing** an enum value (Postgres can't even do this directly; requires a type swap)
- Changing or removing a function/RPC parameter (old clients still send it)
- Reducing a function's return columns
- Tightening an RLS policy in a way that would deny reads/writes the old client expects to succeed

**Rule:** every migration in `supabase/migrations/` that does any of the "never" items must be paired with a prior migration (in an earlier release) that introduced the replacement and switched the writers.

### 2. Supabase Edge Functions (the API contract)

73 edge functions in `supabase/functions/`. Each one is a versioned API surface — older mobile binaries call them by name with the request shape that shipped with that binary.

**Always safe:**
- New endpoint (new function directory)
- New optional request field (must default cleanly when absent)
- New response field (older clients ignore unknown keys)

**Never in a single release:**
- Renaming or removing an endpoint
- Removing or renaming a request field
- Removing a response field that any shipped binary reads
- Tightening validation (e.g. `validateInput` rejecting a value previously accepted)
- Changing an HTTP status code an older client branches on
- Tightening rate limits below what an older client retries against

**Deprecation path:** add `v2` endpoint → switch web + new mobile binaries → wait until `MIN_SUPPORTED_APP_VERSION` ≥ the binary using `v2` → retire `v1`.

### 3. Mobile app store binaries (iOS / Android)

Define and maintain a `MIN_SUPPORTED_APP_VERSION` constant per platform (recommended location: `supabase/functions/_shared/minSupportedVersions.ts`, returned by a `version-check` edge function the apps call on launch). Any data shape, edge function, or RPC any binary `≥ MIN_SUPPORTED_APP_VERSION` still reads is load-bearing.

**Always safe:**
- Adding a new screen / feature behind a remote config flag
- Adding a new field to a response (clients ignore unknowns)

**Never in a single release:**
- Removing a feature an older binary tries to call without first updating `MIN_SUPPORTED_APP_VERSION` to exclude that binary
- Adding a required request field older binaries don't send
- Changing the auth/session shape (`profiles` table, `subscription_tier` enum, JWT claims) without a dual-shape transition

**Force-update flow:** when you genuinely need to retire a binary, bump `MIN_SUPPORTED_APP_VERSION` in a release ≥ 2 weeks before the destructive change. The `version-check` endpoint returns a force-upgrade payload that older binaries display as a blocking screen.

**This is implemented** — `supabase/functions/_shared/minSupportedVersions.ts` (`MIN_SUPPORTED_APP_VERSION`, `LATEST_APP_VERSION`, `compareVersions`/`isBelowMinimum`/`isUpdateAvailable`) and `supabase/functions/version-check/index.ts`. iOS gates in `App/DesMoinesInsiderApp.swift` via `VersionCheckService` → `ForceUpdateView`; Android in `MainActivity.kt` → `ForceUpdateScreen`. Both fail open on error, which is deliberate — a version-check outage must not brick the apps. Covered in CI by `subscription-sync-tests.yml` (Deno) and `VersionCheckTests.swift`.

The iOS App Store id is `6759137729` in both `version-check/index.ts` (`IOS_APP_STORE_ID`) and `ios/DesMoinesInsider/Configuration/Config.swift` (`appStoreId`); keep them equal, since nothing links them. The `0000000000` sentinel checks stay, so resetting the id falls back to the website rather than a dead listing. One known gap: `LATEST_APP_VERSION` is hand-maintained, though `npm run check-app-versions` now fails when its iOS value differs from `MARKETING_VERSION` in `ios/project.yml` (Android's gradle version is patched at release, so it is not checked).

### 4. On-disk / client-stored state

- **`localStorage`** (via `@/lib/safeStorage`): treat saved keys as a schema. Don't rename keys; if the shape changes, write to a new key and migrate-on-read with a fallback to the old key for one release.
- **Cookies / session storage**: same rule.
- **URL params and route shapes**: external links and the sitemap reference these. Don't remove or rename a public route without a 301 redirect kept in place for ≥ 1 release cycle.

### Branch protection backs this up

`release/*` and `hotfix/*` are protected (see `.github/rulesets/`) so destructive migrations can't be slipped in via direct push — they have to go through a reviewed PR where the deprecation flow is checked.


## Deployment

**Cloudflare Pages** auto-deploys on push to `main`. Build command `npm run build`, output `dist`, Node from `.nvmrc` (22.20.0). supabase-js 2.116+ throws "native WebSocket not found" on Node 20, which failed every Pages build from 2026-09-10 to 2026-09-23 while prod kept serving the old one.

Required env vars: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_SITE_URL` (see `.env.example`).

Pre-deploy: `npm run validate && npm test && npm run build`. Rollback via Cloudflare Pages "Rollback to this deployment".

## Quality Standards

- **Bundle**: <500KB gzipped target, <200KB critical path
- **Core Web Vitals**: LCP <2.5s, FID <100ms, CLS <0.1
- **Lighthouse**: >90 all categories
- **A11y**: WCAG 2.1 AA, keyboard nav, ARIA labels, 4.5:1 contrast
- **Mobile-first**: design for touch targets first

## When to Use What

| Need | Use |
|------|-----|
| UI primitive | `@/components/ui` (shadcn) |
| Data fetching | TanStack Query in custom hook |
| Forms | React Hook Form + Zod |
| Auth | `useAuth()` from `AuthContext` |
| Premium gates | `PremiumGate` + `useSubscription()` |
| Styling | Tailwind utility classes |
| Icons | Lucide React |
| Dates | date-fns / date-fns-tz |
| Errors | `@/lib/errorHandler` |
| Storage | `@/lib/safeStorage` |
| API | Supabase client or Edge Functions |

## Key Files

| File | Purpose |
|------|---------|
| `src/App.tsx` | Routing |
| `src/contexts/AuthContext.tsx` | Auth state |
| `src/integrations/supabase/client.ts` | Supabase client |
| `src/integrations/supabase/types.ts` | Generated DB types |
| `src/lib/errorHandler.ts` | Centralized errors |
| `src/lib/safeStorage.ts` | Safe localStorage |
| `src/components/PremiumGate.tsx` | Premium gating |
| `src/hooks/useSubscription.ts` | Tier checks |
| `src/hooks/useTripPlanner.ts` | AI itinerary |
| `vite.config.ts` | Build config |
| `playwright.config.ts` | Test config |
| `supabase/config.toml` | Supabase config |

## AI Assistant Guidelines

**Before changes**: read this file, check for existing similar implementations, review related tests.

**When adding features**: follow existing patterns, type strictly, extract reusable hooks, add error handling, design mobile-first, add Playwright tests for critical paths.

**When fixing bugs**: reproduce first, fix root cause not symptoms, add regression tests.

**Common pitfalls**:
- Don't use `process.env.NODE_ENV` (use `import.meta.env.DEV`)
- Don't call `localStorage` directly (use `storage` wrapper)
- Don't swallow errors (use `handleError`)
- Don't write 1000-line components (decompose)
- Don't introduce `any` types

**Review checklist**: types, hooks correctness, lazy loading where heavy, a11y, mobile, error handling, tests, security (no XSS/secrets), SEO (meta + structured data).

## Related Docs

`README.md`, `DEVELOPER_GUIDE.md`, `CONTRIBUTING.md`, `DEPLOYMENT.md`, `ENVIRONMENT_SETUP.md`, `TESTING.md`, `SUPABASE_DATABASE_STRUCTURE.md`, `SEO_IMPLEMENTATION_GUIDE.md`.

---

**Last Updated**: 2026-09-19 - counts replaced with the command that produces
them (they were stale by 2-3x), the `npm run validate` line corrected (it runs
no tests), and the server-side pricing rule added. Update this file when
patterns shift; prefer a command over a number.

<!-- SELVEDGE:START -->
## Pearson Media — shared context

*Managed from the vault. Edit `14 - Resources/Shared CLAUDE Block.md` in the vault; direct edits between these markers are overwritten once a sync exists. Everything outside them is yours and is never touched.*

**The memory vault.** Portfolio-wide memory lives in the **Hermes** vault at `<your-home>\Documents\Hermes` (override with `HERMES_VAULT_PATH`; remote: https://github.com/dj-pearson/Hermes). It holds the profile, the map of every project, and cross-project knowledge. Read `VAULT-INDEX.md` there when a task needs context beyond this repo. This repo's own `CLAUDE.md`, `~/.claude` memory, and skills remain authoritative for work inside it — the vault supplements them, never replaces them.

**Name the project.** Pearson Media runs a portfolio of projects on a shared stack. Never say "the app," "the repo," or "production" without naming which one. A right answer about the wrong project is a wrong answer.

**The shared stack.** React + TypeScript + Vite, Tailwind, shadcn/ui, self-hosted Supabase, Cloudflare Pages, Coolify on Contabo, Stripe. A problem solved in one repo is usually already solved for this one — check the vault before solving it twice.

**Secrets are references, never values.** Never write a password, key, or token value into a note, summary, commit, or setup doc; name where it's stored instead. Loose credential files exist under your `Documents` folder — never read one into a document.

**Never delete what Claude Code relies on.** Repo `CLAUDE.md` files, `~/.claude/projects/*/memory/`, `.claude/skills/`, settings. Copy from them freely; removing or stubbing them is Dj's call alone.

**Evidence only.** Verify state from the actual file or command before claiming anything is done or in place. If unsure, say so and go find out.

**Work that waits on Dj is a GitHub issue labelled `on-dj`, and nowhere else.** That one label, across both orgs (`dj-pearson`, `Pearson-Media`), is the operator's to-do list: github.com/issues/assigned, or "Assigned to me" in the GitHub app. No hub, board or doc table has to be running for it.
- **File only what only Dj can do**: a secret or token to create, an account, a payment, a platform form, a decision, an approval. If an agent could do it, do it instead.
- **Search before filing**: `gh search issues --label on-dj --state open --owner dj-pearson --owner Pearson-Media "<keywords>"`. If one already covers it, comment there; never open a second.
- **File in the repo the work belongs to**: `gh issue create --assignee @me --label on-dj --title ... --body-file ...`. Portfolio-wide items go to `dj-pearson/Server`, vault items to `dj-pearson/Hermes`. Always add `--label project:<key>` with the project's registry key, e.g. `project:gradethread` or `project:eatpal` (`project:portfolio` when it spans projects; Server and Hermes carry every key, a project repo carries its own). Add `needs-hub` only if the payoff exists solely while the local ADE Hub is running.
- **The bar for the body**: an assistant who is not a developer can finish it line by line without asking anyone. Use the sections `## Why` (what it unblocks: story ids, features), `## You need` (logins and tools), `## Steps` (numbered; exact URLs, menu paths, Infisical project/environment/secret NAME, file paths, commands and the folder to run them from; for a decision, the options, a recommendation and how to record the choice), `## Done when` (a check the assistant can run) and `## Notes`. Names of secrets, never values.
- **Close the loop**: at the start of work, `gh issue list --label on-dj --state closed --search "closed:>=<last run date>"` in this repo, and pick up whatever those closures unblocked. When you can verify an item is done (the secret now exists, the setting is on), close it with a comment saying how you checked.

**Sessions share GitHub, not memory.** On this PC, coord prints a "Shared state" brief when a session starts: open `on-dj` and `agent-work` issues for this project, `on-dj` issues Dj closed in the last 7 days, and open `agent/*` PRs. Read it before planning; where it is absent (another machine, a cloud session), run the same searches with `gh`.
- **Work you find and will not do in this session is an issue labelled `agent-work`**, never a line in a summary: `gh issue create --label agent-work --label project:<key> --title ... --body-file ...`, in the repo it belongs to, after searching for an existing one. The body says what you found, where (`file:line`), why it matters and what you checked; the next session starts from it.
- **Starting on one, say so**: comment on the issue before you begin and link the PR when you finish, so two sessions don't take the same one. Close it with the PR or commit that did it.

**Operating principles.** Distilled from the ADE Hub's design rules (the Server repo's `hub/CLAUDE.md`, with the reasoning in its `docs/engineering-log.md`); they hold in every repo.

1. **Unmeasured is not zero, and a real zero stays zero.** A gap reads `Unavailable - <reason>`. A floor is labelled a floor: it can prove a target was hit, never that it was missed. An empty result that could mean "nothing happened" or "the read failed" says which. A total inherits the honesty of its rows, and a cached figure states its age.
2. **Read-only by default; gate on consequence, not on file location.** Anything that starts autonomous work, sends outward or touches a production box waits for approval; storing local config does not. Stopping something is never gated; starting it is.
3. **Never a second, weaker path into production.** Use the repo's own migrator and deploy path.
4. **Report, don't ration.** No cost cap, failure counter or WIP limit that stops work mid-run; report the number and let a person decide.
5. **Report drift; never resolve it silently.**
6. **A fix instruction names a remedy that can work**, and says when it is one example of several.
7. **Declare once and import it, derive what can be derived, and check a table against reality in both directions.** A duplicated literal is how two truths come to disagree.
8. **Measure; never assert a saving.** An estimate says it is one.
9. **Refuse, never truncate.** If what was approved can't be done whole, refuse; doing part of it and reporting success does something nobody approved.
10. **Assert on behaviour, not on wording, and give every negative check a counter-assertion** that proves it still fires. A green unit test on a pure function is not a working feature; look at the rendered page.
11. **Record refusals with their reasoning** so they are not silently re-proposed. A recorded refusal is not a ban: re-propose it openly, with what has changed.

**Write like a person.** Every model was trained on the same corpus, so the default register is recognisable within a sentence and it lands in commits, PR bodies, docs, UI copy and error strings alike. State the point first, then support it. Have an opinion; asked which of two, name one. Use real names and numbers, not categories. Never label your own significance ("important", "crucial", "worth noting", "notably"); if it matters the reader will see it. Banned outright: *delve, dive into, deep dive, unpack, shed light on, pave the way, usher in, tap into, supercharge, unlock, elevate, empower, streamline, curate, showcase, boast, groundbreaking, cutting-edge, transformative, game-changing, innovative, pivotal, invaluable, meticulous, bespoke, vibrant, multifaceted, holistic, testament, tapestry, synergy, cornerstone, treasure trove, plethora, myriad, moreover, furthermore, additionally.* Banned decoratively but fine literally: *navigate, harness, leverage, robust, comprehensive, landscape, realm, journey*; the test is whether a reader could check the claim. Banned phrases: *"In today's…", "It's important/worth noting", "When it comes to", "At its core", "At the end of the day", "This is where X comes in", "Let's break it down", "plays a crucial role", "cannot be overstated", "underscoring the importance of", "highlighting the need for"*, and the whole chat register (*"Great question!", "Absolutely!", "I'd be happy to", "Let me know if you need anything else", "I hope this helps"*). Banned structures, which imitate insight without carrying any: *"not just X, it's Y"*, *"not only X but Y"*, *"this isn't about X, it's about Y"*, *"No X. No Y. Just Z."*, the rule of three that goes abstract on the third item, the rhetorical question as a transition, and closing with a summary of what was just read. **At most one em dash** per piece of writing, never as the default connector; use commas, parentheses and semicolons. Vary sentence and paragraph length deliberately. Uniform 18-word sentences are the signature that survives every word-level edit. Use contractions. Don't restate the question, don't open with a sweeping scene-setter, don't over-format (no emoji as structure, no header on a three-paragraph answer, no table for two rows). The one allowed exception is a **bold lead-in used as a heading** in a reference document like this one; a *run* of "**Bold term:** one sentence" bullets standing in for prose is the tell.

**Plain characters only.** Generated text carries Unicode that renders as ordinary punctuation, as ordinary whitespace, or as nothing at all, and it survives review precisely because it looks correct. **Anything a machine parses is ASCII unless the content requires otherwise**: code, config, JSON, YAML, CSV, SQL, regex, env values, filenames, URLs, commit subjects. Straight quotes `'` `"`, hyphen-minus `-`, three dots for an ellipsis, one ordinary space between words. Never emit curly quotes (U+2018/2019/201C/201D), en/em dashes (U+2013/2014), U+2026 ellipsis, U+2212 minus or U+2032 primes into code; a look-alike character in a PowerShell string or a SQL literal is a runtime failure, which is how `backup-databases.ps1` and `ssl-check.ps1` sat unparseable for months. Never emit a no-break space (U+00A0, and U+202F/2007/2009/2002/2003/3000), which breaks shell word-splitting, `grep` and column parsing while looking exactly like a space, or U+2028/U+2029, which are valid JSON and a syntax error inside a JS string literal. **Never emit an invisible or bidi character anywhere:** U+200B-U+200F, U+2060-U+2064, U+FEFF, U+00AD, U+034F, U+180E, the bidi controls U+202A-U+202E and U+2066-U+2069, and above all the Unicode tag block **U+E0000-U+E007F**, which encodes arbitrary ASCII invisibly and is the usual carrier for text a reviewer cannot see. Avoid homoglyphs (Cyrillic a/e/o/p/c/x, Greek omicron, fullwidth Latin, mathematical alphanumerics for bold): an identifier holding one compares unequal to the identifier it appears to be. Prose may use real typography and real accented names; prose may not carry characters that don't render. The one exception is a deliberate, load-bearing use, which carries a comment saying why. Scan with `rg -n '[\x{0000}-\x{0008}\x{000B}\x{000C}\x{000E}-\x{001F}\x{00A0}\x{00AD}\x{034F}\x{061C}\x{180E}\x{200B}-\x{200F}\x{202A}-\x{202E}\x{2060}-\x{2064}\x{2066}-\x{2069}\x{FEFF}\x{E0000}-\x{E007F}]'`. The C0 control range and the no-break space are in it because the older scan missed a live instance: a stray U+0008 backspace inside a regex in the Server repo's `hub/test/ui-smoke.mjs` disabled a test guard for as long as the guard existed.

**Terminal output is scrollback, not a report.** Answer first — no "I'll start by", no restating the request, no narrating tool calls the transcript already shows. Don't summarise a diff the reader can see or paste back code you just wrote; one line naming what changed and where, with `file:line` because it's clickable. Length matches the question: a yes/no gets a yes/no plus the clause that makes it trustworthy, and under about six lines there are no headers, bullets or tables. Report actual output, not a paraphrase: quote the failing assertion, say what was skipped, say plainly what's verified and what isn't. No emoji and no status theatre; "246 tests, 246 passing" beats "✅ All tests passing!" and is falsifiable. Don't close with an offer of more help or unrequested next steps: ask a real question, or name the real remaining work. Commits are imperative, what and why, no launch copy. PR bodies say what changed, why, how it was verified, and what's still open.

**UI has a craft floor.** Every model trained on the same SaaS templates, so the *default* frontend output is a recognizable handful of tells — and Tailwind + shadcn/ui puts each of them one autocomplete away. Treat the following as the category's defaults rather than as bans: the brief's own words can earn any of them, but reaching for one on a free axis means you were not deciding. Refuse **purple/blue gradients and gradient text** (emphasis comes from weight and size); **Inter or a system default as the type *choice***; a colored **`border-left`/`border-right` above 1px** on cards, list items, callouts or alerts — the single most recognizable tell; grids of **same-size icon-tile + heading + text cards** as the page structure, and **cards nested in cards**; a **1px border under a wide soft shadow** (declare elevation once — border *or* shadow); **gray text on colored surfaces** (tint secondary text from the surface hue or the foreground); **bounce/elastic easing**; **monospace as a costume** for "technical" rather than for code, data or measurement; and a **tracked uppercase eyebrow over every section**. Keep body measure at 65–75ch, tracking no tighter than -0.04em, and card radii at 12–16px.

**Check UI, don't just intend it.** `npx impeccable detect <path>` runs 60 deterministic anti-pattern rules with no install, no API key and no LLM — it works from any repo, so there is no excuse for asserting a UI is clean. Use the `/impeccable` skill (`audit`, `critique`, `polish`, `colorize`, `typeset`) for the judgement calls it cannot make. Source: [Impeccable](https://github.com/pbakaus/impeccable), Apache 2.0.
<!-- SELVEDGE:END -->

## Session title

In a cloud session, once you know the task, call `set_session_title` with `DMI - <short description>` so the owner can tell Des Moines Insider sessions from other projects' at a glance; rename it if the task changes. Local CLI sessions get the prefix from `.claude/hooks/session-title.mjs`, generated by the Server repo's `coord title-hook` from `hub/coord/repos.json`.
