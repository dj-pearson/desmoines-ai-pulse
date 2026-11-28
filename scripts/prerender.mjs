/**
 * Post-build prerender (PROD-SEO-001).
 *
 * The app is a client-rendered SPA, so crawlers historically received an empty
 * shell — the root cause behind the soft-404 / "discovered, not indexed" issues.
 * This step renders the high-value PUBLIC landing/hub routes with headless
 * Chromium after `vite build` and writes real HTML to dist/<route>.html.
 * Cloudflare Pages serves those static files to crawlers, while the SPA bundle
 * (still present in the captured HTML) boots and takes over for real users.
 *
 * FAILURE POLICY (WEB-OPS-020): a hub-route shortfall FAILS THE BUILD.
 *
 * This used to end in `.finally(() => process.exit(0))`, on the reasoning that
 * a failed prerender leaves the SPA build intact so "worst case is same as
 * before". That reasoning is wrong now. Prerendering is the mechanism — the
 * only mechanism — by which the JS-less crawlers robots.txt invites see any
 * content at all, and the build output is byte-identical whether it ran or
 * not. So a Chromium launch failure produced a green build, a successful
 * deploy, and a site that silently served empty shells to every AI crawler,
 * with one `[prerender]` warning buried in build logs nobody reads.
 *
 * Measured against production on 2026-08-11: `/` returns 39 data-rh tags and
 * its real canonical, `/restaurants/` 46, `/events/today/` 32 — so Chromium
 * does launch on the Cloudflare Pages build image, and a shortfall there means
 * something actually broke rather than the host being incapable.
 *
 * Fatal: puppeteer missing, Chromium unlaunchable, dist/index.html absent, or
 * fewer hub routes written than PRERENDER_ROUTES contains. Not fatal: the
 * entity pass, which is opt-in, budgeted, and fail-closed by design.
 *
 * TWO PASSES (WEB-SEO-006):
 *   1. Hub routes from PRERENDER_ROUTES — always run, no time budget.
 *   2. Entity detail pages (/events/:slug, /restaurants/:slug, ...) enumerated
 *      from the sitemaps in dist/. Opt-in via PRERENDER_ENTITIES=true, bounded
 *      by PRERENDER_ENTITY_BUDGET_SECONDS, and gated by a strict check that the
 *      page rendered as ITSELF before it is written.
 *
 * Why the entity pass matters: Googlebot renders our SPA, so it already sees
 * these pages. The AI crawlers robots.txt invites — GPTBot, OAI-SearchBot,
 * ChatGPT-User, ClaudeBot, PerplexityBot, Applebot-Extended — execute no
 * JavaScript, and entity pages are exactly what AI assistants cite by name.
 *
 * Why the entity pass is strict: measured on a build with an unreachable
 * database, all 877 entity URLs produced the same ~1,370 characters of promo
 * boilerplate with no title and no canonical of their own. Publishing those
 * would replace a shell Google renders into real content with static, thin,
 * near-duplicate HTML. Fail-closed is the only safe default here.
 *
 * Measured on a 4-core box, placeholder DB credentials:
 *   sequential  2.26 s/route
 *   concurrency 3 (cores-1)  ~0.94 s/route  → 877 entities ≈ 13.7 min
 * Real data will be slower. Cloudflare Pages kills a build at 20 minutes, and
 * `vite build` already costs ~70s, which is what the budget exists to protect.
 */
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import {
  stripInjectedPreloads,
  restoreAsyncFontLinks,
  dedupeJsonLd,
  stripLeafletRuntime,
  dedupeShareTags,
  stripPrerenderSignal,
  strictGateFailures,
} from './lazy-preload-patterns.mjs';
import { PRERENDER_ROUTES } from './prerender-routes.mjs';
import { expectedCanonicalFor, readPseoCanonicalElsewhere } from './pseo-canonical-elsewhere.mjs';
import { prerenderOutputPath } from './prerender-output.mjs';
import { orderEntityRoutes, pinFirst, MONTH_PAGE_ROUTE } from './prerender-order.mjs';
import process from 'node:process';

const DIST = path.resolve('dist');

// Curated public, static (non-param, non-auth, non-admin) routes worth indexing.
// Defined in scripts/prerender-routes.mjs so public/sitemap-static.xml can be
// checked against the same list — see WEB-SEO-005 and
// scripts/check-seo-route-parity.mjs.
const ROUTES = PRERENDER_ROUTES;

// Render N pages at once. Chromium pages are CPU-bound here, so leave the host
// a core. Measured on a 4-core box: 2.26s/route sequential, ~0.8s/route at 4.
const CONCURRENCY = Math.max(
  1,
  Number(process.env.PRERENDER_CONCURRENCY) || Math.min(6, Math.max(2, os.cpus().length - 1)),
);

// WEB-SEO-006 / SEO-001: prerender entity detail pages (/events/:slug,
// /restaurants/:slug, ...) as well as hubs.
//
// ON by default since SEO-001. It was off, and the cost of that was measured on
// 2026-08-28: fetched as GPTBot, /restaurants/atlas-caf,
// /restaurants/marvs-mainstreet-dive, /attractions/pappajohn-sculpture-park and
// /events/touch-a-truck-2026-05-22 each returned the HOMEPAGE title, the
// homepage H1 ("Good Afternoon!...") and zero JSON-LD. That is ~1,070 of the
// 1,109 URLs in our own sitemaps serving a near-identical copy of the homepage
// to every crawler that does not run JavaScript — while robots.txt invites six
// of them by name.
//
// WHAT CHANGED, because the old default was not wrong when it was written. The
// stated reason for off-by-default was that a bad build would publish 877 pages
// of boilerplate, and the named guard against that was the strict gate. The
// strict gate did not exist: `strict` was threaded into renderRoute() and never
// read, `shellTitle` was computed and never read. It exists now (see renderRoute),
// so a page that did not render as itself is REFUSED and keeps its SPA shell,
// which is the pre-prerender behaviour rather than a regression.
//
// The other stated reason was build time, and that was already handled by
// ENTITY_BUDGET_SECONDS: going over budget is reported as incomplete coverage,
// not an error, so the worst case is fewer pages rather than a failed deploy.
//
// Opt out with PRERENDER_ENTITIES=false if a build host turns out to be slower
// than the budget assumes.
const PRERENDER_ENTITIES = process.env.PRERENDER_ENTITIES !== 'false';

// Ceiling on the entity pass. Going over budget is not an error; it is reported
// as incomplete coverage.
//
// SEO-027 MADE THIS ADAPTIVE, because a fixed 420 was standing in for a question
// it could not ask: how long is left before the host kills the build? Cloudflare
// Pages allows 20 minutes for the whole thing - clone, install, sitemaps, vite,
// hubs, entities - and 420 is only the right answer for one particular speed of
// runner. On a fast one it leaves minutes unspent while 860 URLs ship a shell;
// on a slow one it is what pushes the build past 20 minutes, and a build that
// overruns does not deploy at all.
//
// scripts/build-clock.mjs stamps .build-start at the head of `npm run build`, so
// the budget below is computed from time ACTUALLY elapsed. That makes it
// strictly safer than the fixed number in both directions: it can only shrink
// when the build is already running late, and only grow when there is measured
// headroom.
//
// An explicit PRERENDER_ENTITY_BUDGET_SECONDS still wins outright, and a missing
// or stale stamp falls back to the old fixed default, so `npm run prerender` on
// its own behaves exactly as before.
const ENTITY_BUDGET_DEFAULT_SECONDS = 420;
const ENTITY_BUDGET_MAX_SECONDS = Number(process.env.PRERENDER_ENTITY_BUDGET_MAX_SECONDS) || 900;
const ENTITY_BUDGET_MIN_SECONDS = 60;
const HOST_TIMEOUT_SECONDS = Number(process.env.PRERENDER_HOST_TIMEOUT_SECONDS) || 1200;
// What to leave unspent for everything after the entity pass.
//
// SIZED FROM A MEASURED OVERRUN, not from a guess. renderPool checks the
// deadline BETWEEN routes, so a route that starts one millisecond before it can
// still run to its own timeouts - 30s navigation plus the content, Helmet,
// queries-settled, skeleton and element-settle waits, about 82s worst case - and
// then six Chromium processes have to close. A full local build on 2026-08-31
// took a 742s budget and finished the pass 128s past the deadline.
//
// 180 would have left 52 seconds of the host's 20 minutes unspent, which is not
// a margin, it is a coin toss on whether the deploy happens at all. 300 covers
// the observed overrun with room and still leaves the budget far above the
// fixed 420s it replaced.
const HOST_TIMEOUT_MARGIN_SECONDS = Number(process.env.PRERENDER_HOST_TIMEOUT_MARGIN_SECONDS) || 300;

/**
 * Seconds the entity pass may run for, decided at the moment it starts so that
 * install, vite and the hub pass are already counted against the host's limit.
 *
 * @returns {{ seconds: number, why: string }}
 */
function entityBudgetSeconds() {
  const explicit = Number(process.env.PRERENDER_ENTITY_BUDGET_SECONDS);
  if (explicit > 0) return { seconds: explicit, why: 'PRERENDER_ENTITY_BUDGET_SECONDS' };

  let startedAt = null;
  try {
    const raw = Number(fs.readFileSync(path.resolve('.build-start'), 'utf8').trim());
    // A stamp left behind by an earlier build would compute a nonsense elapsed
    // and starve the pass. Older than an hour is not this build.
    if (Number.isFinite(raw) && Date.now() - raw < 3600000 && Date.now() >= raw) startedAt = raw;
  } catch {
    /* no clock; fall through */
  }
  if (startedAt === null) {
    return {
      seconds: ENTITY_BUDGET_DEFAULT_SECONDS,
      why: 'no .build-start stamp, using the fixed default',
    };
  }

  const elapsed = Math.round((Date.now() - startedAt) / 1000);
  const remaining = HOST_TIMEOUT_SECONDS - HOST_TIMEOUT_MARGIN_SECONDS - elapsed;
  const seconds = Math.min(ENTITY_BUDGET_MAX_SECONDS, Math.max(ENTITY_BUDGET_MIN_SECONDS, remaining));
  return {
    seconds,
    why:
      `${elapsed}s of the host's ${HOST_TIMEOUT_SECONDS}s already spent, ` +
      `${HOST_TIMEOUT_MARGIN_SECONDS}s held back as margin, so ${remaining}s remain` +
      (seconds !== remaining ? ` (clamped to ${seconds}s)` : ''),
  };
}

// Entity sitemaps, in priority order. If the budget runs out, later files lose
// out, so this order is a product decision, not an alphabetical accident. The
// budget does run out: the last measured pass rendered 328 of 1,115 URLs in
// 150s at concurrency 6, so roughly seven in ten entity URLs are decided by
// this list alone.
//
// Restaurants first. The previous order put events first on the reasoning that
// they are freshest and highest-intent, which is a plausible assumption and is
// not what Search Console shows: in the 2026-08-17 pull, restaurant URLs drew
// 6,794 impressions while event URLs drew far fewer and converted zero clicks.
// Restaurants are also the larger set (480 URLs against 312), so they lose more
// to a truncated budget. Events stay second because they are the half of the
// list that goes stale, and guides/articles stay last because they do not.
//
// Re-check this against Search Console rather than against intuition. The
// figure above is a single pull, not a trend.
const ENTITY_SITEMAPS = [
  'sitemap-restaurants.xml',
  'sitemap-events.xml',
  // sitemap-pseo.xml is NOT here: it is in UNBUDGETED_SITEMAPS below (SEO-029).
  // As an entity family it lost the budget race, and on 2026-09-30 74 of 87
  // pSEO URLs with Search Console impressions served the homepage to Googlebot.
  'sitemap-attractions.xml',
  'sitemap-playgrounds.xml',
  'sitemap-articles.xml',
  // WEB-SEO-034. LAST ON PURPOSE. This list is a strict priority order and the
  // budget shortfall falls entirely on the tail, so adding hotels ahead of an
  // existing family would take that family's whole allocation rather than
  // sharing the cost. /stay is roughly 70 rows and had no sitemap at all until
  // now, so being in one is the change that matters; being prerendered is the
  // improvement after it.
  'sitemap-hotels.xml',
  // WEB-SEO-035, and AFTER hotels for the reason the hotels comment gives: the
  // list is a strict priority order and the budget shortfall falls on the tail,
  // so a new family inserted higher takes an existing family's allocation
  // rather than sharing the cost. These four are small (venues, trails, teams
  // and published itineraries are tens of rows, not hundreds) and had no
  // sitemap at all until now, so being submitted is the change that matters.
  'sitemap-venues.xml',
  'sitemap-trails.xml',
  'sitemap-teams.xml',
  'sitemap-itineraries.xml',
  // WEB-SEO-035 AC3, added once BestOfCategory.tsx got a canonical and an
  // ItemList. Behind the other four for the same tail-priority reason, and it
  // is the smallest family of the lot - one URL per active voting category.
  'sitemap-best-of.xml',
  'sitemap-guides.xml',
];

/**
 * Entity URLs to prerender, read from the sitemaps in dist/.
 *
 * Deriving these from the sitemap rather than querying Supabase directly is
 * deliberate:
 *   - the sitemaps are generated immediately before this step by
 *     `npm run generate-sitemaps`, so they are already the canonical, freshly
 *     built list of what we want indexed;
 *   - it keeps prerendered ⊆ sitemapped by construction, which is the invariant
 *     scripts/check-seo-route-parity.mjs enforces for hub routes;
 *   - it needs no service credentials in the prerender step.
 *
 * WHY THIS IS OFF BY DEFAULT: at ~0.8s/route with 4 workers, 884 entity URLs is
 * roughly 12 minutes on top of the vite build. That fits inside Cloudflare's
 * 20-minute limit with little margin, and the measurement was taken with a
 * placeholder Supabase key, so pages resolved without waiting on real queries —
 * a production build will be slower. Enable with PRERENDER_ENTITIES=true once
 * the timing has been confirmed on the real build host, and tune
 * PRERENDER_ENTITY_BUDGET_SECONDS / PRERENDER_CONCURRENCY from there.
 */
/**
 * Which sitemap each entity route came from, so an incomplete pass can say WHICH
 * categories it dropped rather than only how many URLs.
 *
 * ENTITY_SITEMAPS is a strict priority order, so the shortfall is never spread
 * evenly - the files at the end lose everything while the ones at the front lose
 * nothing. A recent default-budget pass rendered restaurants 478/478 and events
 * 391/397 while attractions, playgrounds, articles and pSEO came out at ZERO,
 * and the log said only "135 of 1004". That number hides the shape of the loss.
 */
const entitySource = new Map();

// SEO-027 REPLACED THE SMALL-SITEMAPS-FIRST RULE. It was a proxy for value -
// "render the cheap categories so none of them is at zero" - and the proxy is no
// longer needed now that the real thing is measurable. scripts/prerender-order.mjs
// orders by MEASURED impressions and interleaves a round-robin across sitemaps,
// which delivers what small-sitemaps-first was reaching for (no category at zero)
// without spending the front of the budget on 126 URLs regardless of whether
// anyone has ever searched for them.
//
// The measurement that settled it, on the 2026-08-31 sitemaps joined to
// gsc_page_performance over the trailing 365 days, at the 267-URL coverage
// production actually achieves:
//
//   alphabetical-within-sitemap   44,965 of 93,272 impressions   48%, events 0
//   prerender-order.mjs           91,257 of 93,272 impressions   98%, events 16
//
// ENTITY_SITEMAPS above is still the priority order, but it now only breaks ties
// and drives the fairness round-robin rather than deciding coverage outright.
const FAIRNESS_EVERY = Number(process.env.PRERENDER_FAIRNESS_EVERY ?? 4);

/**
 * Measured impressions per path, written by generate-prerender-priority.mjs.
 *
 * Missing or unreadable is survivable and loud: the order degrades to the
 * fairness round-robin, which is still better than alphabetical, and the reason
 * is printed. It is NOT read from the database here - the build host has the
 * anon key, gsc_page_performance is admin-only, and a silent [] would restore the
 * exact defect this story fixed while the log said nothing.
 */
function loadPriorityRanking() {
  const file = path.resolve('scripts/prerender-priority.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const impressions = parsed?.impressions ?? {};
    const count = Object.keys(impressions).length;
    if (count === 0) throw new Error('no impressions in the file');
    console.log(
      `[prerender] render order: ${count} paths ranked by measured impressions ` +
        `(${parsed.source}, ${parsed.windowDays}d window, generated ${parsed.generatedAt})`,
    );
    return impressions;
  } catch (e) {
    warn(
      `scripts/prerender-priority.json unusable (${e.message}) - falling back to a round-robin ` +
        'across sitemaps. Coverage will not be ordered by value. Regenerate with ' +
        '`node scripts/generate-prerender-priority.mjs`.',
    );
    return {};
  }
}

const IMPRESSION_PRIORITY = loadPriorityRanking();

function collectEntityRoutes() {
  const seen = new Set();
  const buckets = new Map();
  for (const file of ENTITY_SITEMAPS) {
    const full = path.join(DIST, file);
    if (!fs.existsSync(full)) {
      warn(`${file} not found in dist — skipping its entity URLs`);
      continue;
    }
    let xml;
    try {
      xml = fs.readFileSync(full, 'utf8');
    } catch (e) {
      warn(`could not read ${file} (${e.message}) — skipping`);
      continue;
    }
    for (const m of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) {
      let pathname;
      try {
        pathname = new URL(m[1]).pathname;
      } catch {
        continue;
      }
      // Hub routes are handled by ROUTES; a sitemap listing a hub (the events
      // generator falls back to /events when it finds no rows) must not cause a
      // second render of it.
      if (seen.has(pathname) || ROUTES.includes(pathname)) continue;
      seen.add(pathname);
      entitySource.set(pathname, file.replace(/^sitemap-|\.xml$/g, ''));
      if (!buckets.has(file)) buckets.set(file, []);
      buckets.get(file).push(pathname);
    }
  }

  const present = ENTITY_SITEMAPS.filter((f) => (buckets.get(f) || []).length > 0);
  const bySitemap = present.map((f) => [f.replace(/^sitemap-|\.xml$/g, ''), buckets.get(f)]);
  // SEO-033: month index pages first, then the measured order. See pinFirst.
  const ordered = pinFirst(
    orderEntityRoutes(bySitemap, IMPRESSION_PRIORITY, FAIRNESS_EVERY),
    (route) => MONTH_PAGE_ROUTE.test(route),
  );

  // Print the shape of the order the budget will be spent in. When a pass comes
  // back short, this line is what says which categories were ever going to be
  // reached - and, now, how much measured value the front of the list carries.
  const impressionsIn = (routes) => routes.reduce((n, r) => n + (IMPRESSION_PRIORITY[r] ?? 0), 0);
  const total = impressionsIn(ordered);
  const head = ordered.slice(0, 267); // the coverage production achieved on 2026-08-31
  const headCategories = new Map();
  for (const r of head) {
    const src = entitySource.get(r) ?? 'unknown';
    headCategories.set(src, (headCategories.get(src) ?? 0) + 1);
  }
  console.log(
    `[prerender] entity order: ${bySitemap.map(([n, r]) => `${n}(${r.length})`).join(' + ')} ` +
      `interleaved, fairness every ${FAIRNESS_EVERY}`,
  );
  console.log(
    `[prerender] first 267 of ${ordered.length} carry ${impressionsIn(head)}/${total} measured impressions` +
      `${total > 0 ? ` (${Math.round((100 * impressionsIn(head)) / total)}%)` : ''}; ` +
      `categories: ${[...headCategories].map(([k, v]) => `${k} ${v}`).join(', ')}`,
  );
  return ordered;
}

/**
 * Sitemaps rendered in their own pass with no deadline, after the hubs and
 * before the entity pass. A URL in one of these that does not render as itself
 * fails the build. scripts/check-sitemap-registration.mjs reads this list.
 */
// SEO-043: the annual event series pages, 20 URLs. They exist to keep a URL's
// search history across years, which a page served as the homepage shell to a
// JS-less crawler does not do, so they get the same fatal, unbudgeted render.
const UNBUDGETED_SITEMAPS = ['sitemap-pseo.xml', 'sitemap-event-series.xml'];

/**
 * SEO-029: the URLs for the unbudgeted pass, read from the sitemaps in dist/
 * for the reason collectEntityRoutes gives (prerendered stays a subset of
 * sitemapped). A missing file is fatal rather than a skip: the generator
 * always writes one, so absence means this is not the build we think it is.
 */
function collectPseoRoutes() {
  const routes = new Set();
  for (const file of UNBUDGETED_SITEMAPS) {
    const full = path.join(DIST, file);
    if (!fs.existsSync(full)) {
      throw new PrerenderFailure(
        `${full} not found. Its pages would fall back to the homepage shell in production (SEO-029).`,
      );
    }
    for (const m of fs.readFileSync(full, 'utf8').matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) {
      let pathname;
      try {
        pathname = new URL(m[1]).pathname.replace(/\/+$/, '') || '/';
      } catch {
        continue;
      }
      if (ROUTES.includes(pathname)) continue;
      routes.add(pathname);
    }
  }
  // SEO-041: published pSEO pages the coverage rule holds at noindex. They are
  // not submitted, but they are public URLs, and an unrendered pSEO URL is
  // served Cloudflare's SPA fallback: the prerendered homepage, indexable, with
  // its title (SEO-029). Rendering them here means a crawler reads the page's
  // own title and its noindex. Written by scripts/generate-dynamic-sitemaps.ts
  // (PSEO_NOINDEX_ROUTES_FILE in scripts/lib/pseoCoverage.ts); absent means the
  // sitemap step could not measure the rule, which it already warned about.
  //
  // SEO-066 kept SEO-064's noindex duplicates (/bbq/today -> canonical
  // /restaurants) in this pass rather than excluding them. Excluded, they get
  // the same fallback: an indexable homepage with a self-canonical from
  // functions/_middleware.ts, which is the duplicate SEO-064 set out to remove.
  // The gate checks them against their declared target instead
  // (scripts/pseo-canonical-elsewhere.mjs).
  const noindexFile = path.join(process.cwd(), 'scripts', '.generated', 'pseo-noindex-routes.json');
  if (fs.existsSync(noindexFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(noindexFile, 'utf8'));
      for (const r of Array.isArray(parsed?.routes) ? parsed.routes : []) {
        if (typeof r === 'string' && /^(\/[a-z0-9-]+){1,2}$/.test(r) && !ROUTES.includes(r)) routes.add(r);
      }
    } catch (err) {
      warn(`could not read ${noindexFile} (${err.message}); noindex pSEO pages will not be prerendered`);
    }
  } else {
    warn(`${noindexFile} not found; noindex pSEO pages will not be prerendered this build`);
  }
  return [...routes];
}

/** The prerendered homepage's <title>, once the hub pass has written it. */
function homepageTitle() {
  try {
    const html = fs.readFileSync(prerenderOutputPath(DIST, '/'), 'utf8');
    return /<title[^>]*>(.*?)<\/title>/is.exec(html)?.[1]?.trim() || null;
  } catch {
    return null;
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function warn(msg) {
  console.warn(`[prerender] ${msg}`);
}

/**
 * A condition that must fail the build rather than warn. See the failure policy
 * at the top of this file. Thrown, not exited on, so cleanup still runs.
 */
class PrerenderFailure extends Error {}

async function main() {
  if (process.env.PRERENDER === 'false') {
    console.log('[prerender] skipped (PRERENDER=false)');
    return;
  }

  const indexPath = path.join(DIST, 'index.html');
  if (!fs.existsSync(indexPath)) {
    throw new PrerenderFailure(
      `${indexPath} not found. vite build reported success, so either the output directory ` +
        'moved or the build did not actually emit — nothing downstream of here can be trusted.',
    );
  }

  // Cache the original SPA shell ONCE so per-route writes can't affect the
  // fallback we serve while rendering other routes.
  const indexHtml = fs.readFileSync(indexPath);

  // ...but caching it is only safe if it IS the pristine vite shell. Route '/'
  // writes back to this same file, so a SECOND prerender run against the same
  // dist/ picks up the previously RENDERED homepage and serves that as the SPA
  // fallback for every unresolved path. React then boots on top of a fully
  // rendered DOM, and the resulting hydration mismatch silently breaks Helmet:
  // the body renders fine while <title>, <link rel=canonical> and the JSON-LD
  // blocks stay at whatever the stale file had — with the run still reporting
  // success.
  //
  // Cost me an hour chasing a phantom "concurrency broke Helmet" theory, which
  // a controlled A/B disproved. CI is unaffected because it always builds into
  // a fresh dist/, so this only bites re-runs — which is precisely when it is
  // least expected.
  //
  // The tell used to be `data-rh` anywhere in the file. That stopped working:
  // index.html now authors data-rh onto its own fallback <title>/description/og
  // tags on purpose (WEB-SEO-002/012 — it hands them to Helmet so per-page tags
  // REPLACE rather than duplicate them), so the warning fired on every clean
  // build. A warning that is always wrong is worse than no warning; it is how
  // the real one gets scrolled past.
  //
  // React replaces the entire contents of #root when it renders, so the shell's
  // <noscript> fallback block surviving inside #root is positive proof this file
  // has not been rendered into.
  const rootIndex = indexHtml.toString('utf8').indexOf('<div id="root">');
  const rootHead = rootIndex === -1 ? '' : indexHtml.toString('utf8').slice(rootIndex, rootIndex + 600);
  if (rootIndex !== -1 && !rootHead.includes('<noscript>')) {
    warn(
      'dist/index.html is ALREADY PRERENDERED (the shell noscript fallback is gone from #root). ' +
        'Using it as the SPA ' +
        'fallback can corrupt every route\'s <head> via hydration mismatch. Re-run `vite build` ' +
        'for a clean dist/ before prerendering; results from this run are not trustworthy.',
    );
  }
  // Vite-built HTML, captured before any prerender write. The set of
  // modulepreload links IN here is the ground truth for what should be
  // preloaded; anything the browser adds on top is a lazy chunk.
  const buildHtml = indexHtml.toString("utf8");

  let puppeteer;
  try {
    puppeteer = (await import('puppeteer')).default;
  } catch (e) {
    throw new PrerenderFailure(
      `puppeteer could not be imported (${e.message}). It is a devDependency, so this normally ` +
        'means the build host installed production dependencies only, or the Chromium download ' +
        'was skipped. Prerendering cannot run and the deploy would ship shells to JS-less crawlers.',
    );
  }

  // Static server for dist with SPA fallback to the cached index.html.
  const server = http.createServer((req, res) => {
    try {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const rel = urlPath.replace(/^\/+/, '');
      const filePath = path.join(DIST, rel);
      if (
        rel &&
        filePath.startsWith(DIST) &&
        fs.existsSync(filePath) &&
        fs.statSync(filePath).isFile()
      ) {
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
        fs.createReadStream(filePath).pipe(res);
        return;
      }
    } catch {
      /* fall through to SPA shell */
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(indexHtml);
  });

  // Port 0 = let the OS pick a free one, then read it back. This used to be a
  // hard-coded 4178, so a leftover prerender from an interrupted run made the
  // next build die on EADDRINUSE — and, under the old exit-0 policy, ship an
  // SPA-only bundle. Nothing outside this process needs to know the port.
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const PORT = server.address().port;

  // ONE BROWSER PER WORKER, not one browser with N tabs (WEB-SEO-002).
  //
  // With N pages open in a single Chromium, only one is the active tab and the
  // rest never get their rAF callbacks serviced. react-helmet-async commits
  // <head> from a rAF, so on the backgrounded tabs it simply never runs: the
  // body renders completely — correct content, correct h1 — while <title>,
  // <link rel=canonical> and every JSON-LD block stay at the build shell's
  // values, and the run reports success.
  //
  // Measured on a pristine dist/, varying only concurrency: at 1 and 2 the
  // homepage shipped its real title and canonical; at 3, 4 and 6 it shipped
  // data-rh=0, no canonical, and the shell title. The heaviest page loses
  // first, which here is the homepage — the single most valuable URL on the
  // site. Separate browser processes each have their own foreground page and
  // fix it outright: data-rh=35 and the correct canonical at concurrency 6.
  //
  // --disable-renderer-backgrounding and friends do NOT help; that was tried
  // and A/B'd on a pristine shell, and made no difference. Do not "simplify"
  // this back to a shared browser.
  //
  // Cost is N Chromium processes instead of one. At the concurrency levels here
  // (2-6) that is a few hundred MB, which is the right trade for output that is
  // actually correct.
  const LAUNCH_ARGS = ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'];
  let browsers = [];
  try {
    browsers = await Promise.all(
      Array.from({ length: CONCURRENCY }, () =>
        puppeteer.launch({ headless: 'new', args: LAUNCH_ARGS }),
      ),
    );
  } catch (e) {
    await Promise.all(browsers.map((b) => b.close().catch(() => {})));
    server.close();
    throw new PrerenderFailure(
      `could not launch Chromium (${e.message}). On a Linux build host this is usually a missing ` +
        'shared library (libnss3, libatk-1.0, libgbm) or a Chromium binary that npm ci did not ' +
        'download. Production does launch it, so treat this as broken rather than unsupported.',
    );
  }

  /** Release the browsers and the static server. Safe to call more than once. */
  const shutdown = async () => {
    await Promise.all(browsers.map((b) => b.close().catch(() => {})));
    server.close();
  };

  let ok = 0;
  let failed = 0;
  let strippedTotal = 0;
let leafletStrippedTotal = 0;
// Routes whose queries never reported settled. Not a failure - the capture still
// happens - but it is the population thin captures come from, so it is printed.
const unsettledRoutes = [];
// Routes still showing a skeleton when the capture ran. Same idea, different
// blind spot: a fetch that is not a TanStack query is invisible to the wait above.
const stillLoadingRoutes = [];
  let restoredFontsTotal = 0;
let duplicateJsonLdTotal = 0;
const duplicateJsonLdRoutes = [];

  // The title vite shipped in the shell. An entity page that still carries this
  // never rendered itself — see the strict gate in renderRoute().
  const shellTitle = /<title>(.*?)<\/title>/is.exec(buildHtml)?.[1]?.trim() ?? null;

  // SEO-029: titles that mean "this page never rendered as itself". The vite
  // shell's is the one Chromium sees here, but it is NOT the one production
  // serves at an unrendered URL: Cloudflare's SPA fallback is dist/index.html,
  // which the hub pass overwrites with the prerendered homepage. The homepage
  // title is appended once the hub pass has written it.
  const forbiddenTitles = [shellTitle];

  // SEO-066: pSEO duplicates SEO-064 holds at noindex canonical their parent
  // (/bbq/today -> /restaurants). Without this map the gate demanded a
  // self-canonical from them and the pSEO pass failed the build on all 26.
  const pseoCanonicalElsewhere = readPseoCanonicalElsewhere(warn);

  // SEO-001: routes the strict gate refused, with the reason. Reported at the
  // end rather than only thrown, because a rejection is the interesting output
  // here: it means a page is in the sitemap and is NOT publishable, which is a
  // content or data problem somebody has to see. A silent skip reads identically
  // to a page that was never in the list.
  const strictRejections = [];

  /**
   * Render one route and write dist/<route>.html. Throws on failure.
   *
   * `strict` (entity pass) additionally requires positive proof the page
   * rendered as ITSELF rather than as the SPA shell.
   */
  async function renderRoute(route, strict = false, browser = browsers[0]) {
    const page = await browser.newPage();
    try {
      // Tell the app it is being prerendered (src/lib/isPrerender.ts), before
      // any of its scripts run. LazySection then mounts every section at once:
      // this page never scrolls, so without the flag Home's snapshot,
      // neighbourhood links and dashboard shipped as empty placeholders
      // (home-pass2 WP1 item 1). Not navigator.webdriver, which Playwright also
      // sets and which would defeat the request-budget spec.
      await page.evaluateOnNewDocument(() => {
        window.__DMI_PRERENDER__ = true;
      });
      await page.goto(`http://127.0.0.1:${PORT}${route}`, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });
      // Wait for the SPA to render real content into #main-content rather than
      // for network idle — realtime sockets / analytics keep the network busy
      // and never reach networkidle (this is why the home route used to time out).
      //
      // ">40 characters" is not enough on its own. "Loading articles..." plus a
      // heading clears 40 instantly, so this resolved mid-fetch and the capture
      // downstream was a skeleton — which the publish gate then correctly
      // rejected, failing the build. /articles did that on 2 of 4 consecutive
      // clean builds, its render pass finishing in 11s against 20s on the runs
      // that succeeded. The gate was right and this wait was wrong: it has to
      // hold until the page is no longer telling us it is still loading.
      //
      // Same predicate the publish gate uses, so the two cannot disagree: a
      // "Loading <thing>..." marker only counts as still-loading while
      // #main-content is under 2000 characters — below-the-fold widgets on an
      // otherwise complete page must not block the capture.
      await page
        .waitForFunction(
          () => {
            const m = document.getElementById('main-content');
            if (!m) return false;
            const text = (m.textContent || '').trim();
            if (text.length <= 40) return false;
            // WEB-UX-041 moved the site footer out of <main>. It is lazy, so
            // wait for it on routes that have one (data-chrome="full") or the
            // capture can ship without its crawl links. The 2000 below was set
            // with the footer inside <main> (about 2000 characters on its own),
            // so it is still counted.
            const footer = document.querySelector('footer[aria-labelledby="site-footer-heading"]');
            if (m.dataset.chrome === 'full' && !footer) return false;
            const total = text.length + (footer?.textContent || '').trim().length;
            const stillLoading = /Loading [a-z][a-z ]{2,24}\.\.\./i.test(document.body.innerHTML);
            return !stillLoading || total >= 2000;
          },
          { timeout: 20000 },
        )
        .catch(() => {});

      // Then wait for Helmet to have actually committed the <head>, rather than
      // sleeping a fixed 600ms and hoping. react-helmet-async stamps data-rh on
      // every tag it manages, so its presence is a precise "Helmet has run"
      // signal. See the browser-per-worker note at launch for why this matters.
      //
      // A route that renders no SEO component at all emits no data-rh and just
      // hits the timeout, same as the old sleep. This comment used to say
      // "twelve hub routes are in that state today (WEB-SEO-002)"; measured
      // 2026-08-28, ZERO are - all 35 carry a canonical, a unique title and a
      // description. The timeout stays short anyway, because a route that
      // regresses should cost seconds rather than dominate the run, and
      // scripts/check-prerender-head.mjs now fails the build if one does.
      // The old predicate was `!!document.head.querySelector('[data-rh]')`, and
      // it had silently become a no-op: index.html now authors 9 data-rh tags
      // of its own (WEB-SEO-002/012 hands the fallback title/description/og
      // tags to Helmet so per-page values REPLACE rather than duplicate them),
      // so the selector matched before React had even mounted. Every route got
      // the 250ms sleep below and nothing more.
      //
      // MEASURED CONSEQUENCE on a clean build: /events/free, /events/date-night,
      // /events/ankeny and /events/johnston shipped with data-rh=9 — the shell
      // count, i.e. Helmet never committed — no canonical, and the site-wide
      // default description. Their siblings /events/kids, /events/urbandale,
      // /events/altoona and /events/clive, which render the SAME component with
      // the same props, shipped data-rh=30-31 with correct canonicals. Same
      // build, same code: a race, not a missing component. That is the shape
      // WEB-SEO-002 was reading as "12 routes render no SEOHead".
      //
      // Waiting for the count to EXCEED the shell's baseline is a real "Helmet
      // has run" signal. Falling back to the count keeps this honest if a route
      // genuinely renders no SEO component: it times out, exactly as before.
      const shellDataRh = (buildHtml.match(/\sdata-rh[=\s>]/g) || []).length;
      await page
        .waitForFunction(
          (baseline) => document.head.querySelectorAll('[data-rh]').length > baseline,
          { timeout: 8000 },
          shellDataRh,
        )
        .catch(() => {});
      await new Promise((r) => setTimeout(r, 250));

      // THE HELMET SIGNAL PROVES THE PAGE MOUNTED, NOT THAT IT HAS DATA, and
      // that is a different thing. Helmet commits head tags on the FIRST render;
      // TanStack Query resolves later. So the wait above can be satisfied while
      // the body is still a loading skeleton, and the capture ships a 200 with a
      // correct title, a correct canonical and no content.
      //
      // MEASURED, not theorised. Production served /events/today with 0 Event and
      // 0 ItemList JSON-LD and 5 <h3> where its sibling /events/date-night served
      // 40 and 56; a local build of the same commit had 7 and 12. CI's own build
      // collapsed /restaurants/dietary from 2163 elements to 556 and /playgrounds
      // from 2388 to 494 (WEB-SEO-006).
      //
      // WAITING FOR #root TO STOP GROWING is route-agnostic, which matters
      // because the alternative is a per-route content selector and this repo
      // keeps finding that hand-maintained route lists go stale. Two consecutive
      // equal samples is the settle; the cap means a page that legitimately
      // renders nothing still proceeds, exactly as before.
      // FIRST, WAIT FOR THE QUERIES THEMSELVES. src/components/PrerenderSignal.tsx
      // publishes data-queries-settled on <html> when TanStack Query has nothing
      // in flight (and has actually fetched, or a grace period has passed for a
      // route that never fetches). That is the signal the two waits above were
      // standing in for: Helmet proves the page mounted, a stable element count
      // proves it stopped changing, and a LOADING SKELETON IS STABLE - which is
      // how /events/this-weekend captured 422 elements with zero event cards on
      // 2026-08-28 and 2,390 with forty on the next build of the same code.
      //
      // Fails open. If the signal never arrives - an older bundle, a route that
      // throws before mounting - this proceeds to the element-count settle
      // below, which is exactly the previous behaviour.
      const queriesSettled = await page
        .waitForFunction(
          () => document.documentElement.dataset.queriesSettled === 'true',
          { timeout: 10000 },
        )
        .then(() => true)
        .catch(() => false);
      if (!queriesSettled) unsettledRoutes.push(route);

      // AND THEN FOR THE APP'S OWN "I AM LOADING" MARKER TO GO AWAY, because
      // useIsFetching only sees TanStack Query. useRestaurants is a manual
      // useState/useEffect fetch, so /restaurants reported settled while its
      // main list was still a skeleton - captured with "Loading restaurants..."
      // in the HTML, an ItemList of numberOfItems 0, and a description promising
      // "200+ local restaurants".
      //
      // SkeletonGroup (src/components/ui/skeleton.tsx) renders
      // role="status" aria-busy="true", which is the semantic declaration that a
      // region is loading and is set by nothing else in this app. That makes it
      // a real discriminator rather than a proxy - WEB-SEO-006 rejected
      // animate-pulse for being present in loaded pages too, and this is not.
      //
      // Fails open on the same terms as the wait above.
      const skeletonsGone = await page
        .waitForFunction(() => !document.querySelector('[aria-busy="true"]'), { timeout: 10000 })
        .then(() => true)
        .catch(() => false);
      if (!skeletonsGone) stillLoadingRoutes.push(route);

      const SAMPLE_MS = 150;
      const SETTLE_CAP_MS = 4000;
      let previous = -1;
      for (let waited = 0; waited < SETTLE_CAP_MS; waited += SAMPLE_MS) {
        const count = await page
          .evaluate(() => document.getElementById('root')?.querySelectorAll('*').length ?? 0)
          .catch(() => -1);
        if (count === -1) break; // page gone; the existing error handling owns it
        if (count > 0 && count === previous) break;
        previous = count;
        await new Promise((r) => setTimeout(r, SAMPLE_MS));
      }

      const captured = await page.content();

      // Chromium ran the app, so Vite's runtime __vitePreload helper injected
      // modulepreload links for every lazy chunk that rendered. Serializing the
      // DOM bakes those into the shipped HTML, turning lazy chunks back into
      // eager first-paint downloads (~440KB gzipped of 3D engine, editor,
      // Recharts and D3 on the homepage). Strip them back out — the build
      // plugin already removed the build-time copies, and this removes the
      // runtime-injected ones. See scripts/lazy-preload-patterns.mjs.
      const [dePreloaded, strippedPreloads] = stripInjectedPreloads(captured, buildHtml);
      // Chromium already fired the font link's onload, flipping rel to
      // "stylesheet" in the live DOM. Serializing that makes the shipped HTML
      // render-block on fonts.googleapis.com. Put it back to preload.
      const [deFonted, restoredFonts] = restoreAsyncFontLinks(dePreloaded);
      if (restoredFonts > 0) restoredFontsTotal += restoredFonts;
      // Helmet removes its old head tags and inserts new ones, so a snapshot
      // taken mid-update captures both copies. Four live URLs were serving
      // FAQPage twice, which Google treats as invalid structured data. See
      // dedupeJsonLd for why this is fixed after the fact rather than waited out.
      const [deJsonLd, dropped, droppedTypes] = dedupeJsonLd(deFonted);
      if (dropped > 0) {
        duplicateJsonLdTotal += dropped;
        duplicateJsonLdRoutes.push(`${route} (${droppedTypes.join(', ')})`);
      }
      // Leaflet built a whole map in Chromium: one <img> per marker, one per
      // marker shadow, one per visible tile. react-leaflet rebuilds all of it on
      // hydration, so every one of those nodes is parsed and discarded. On /map
      // that was 1,121 of 1,958 elements in #root against 550 words of text.
      // See stripLeafletRuntime for what it costs to keep them.
      const [deLeaflet, leafletDropped] = stripLeafletRuntime(deJsonLd);
      if (leafletDropped > 0) leafletStrippedTotal += leafletDropped;
      // The queries-settled handshake has done its job by now; shipping it would
      // tell every reader of production HTML that a visitor's queries had
      // settled before they started. See stripPrerenderSignal.
      // WEB-SEO-074: the shell's og:image came first, so every shared entity
      // page showed the generic card. See dedupeShareTags.
      const [deShare] = dedupeShareTags(deLeaflet);
      const [html] = stripPrerenderSignal(deShare);
      if (strippedPreloads > 0) {
        strippedTotal += strippedPreloads;
      }
      // Sanity: only write if we captured a real document with our root.
      if (!html || !html.includes('<div id="root"')) {
        throw new Error('captured HTML missing #root');
      }

      // Never freeze a transient failure state into static HTML.
      //
      // The prerenderer captures whatever the page happens to be showing. If a
      // data fetch is slow or the database is briefly unreachable during the
      // build, that is a loading skeleton or an error screen — and it gets
      // written to dist/ and served to crawlers as the page's final content.
      // Observed with unreachable credentials: /events captured "Loading events
      // page…" and /articles captured "You're offline".
      //
      // Throwing leaves no file for the route, so Cloudflare serves the SPA
      // shell and Googlebot renders it client-side — exactly the behaviour
      // before the route was prerendered, and strictly better than publishing
      // an error page.
      //
      // TWO CLASSES, TREATED DIFFERENTLY. A hard error means the page failed,
      // full stop. A loading skeleton does NOT: this app lazy-loads plenty of
      // below-the-fold sections, so a fully-rendered page can legitimately
      // still show "Loading dashboard…" in one widget. Rejecting on that alone
      // threw away the homepage — 11k characters of real content — over a
      // single spinner. So skeletons only count when the page is MOSTLY
      // skeleton, measured by how much text #main-content actually has.
      const hardFailure = [
        "You're offline",
        'Check your internet connection',
        'Unable to Load',
        'Something went wrong',
      ].find((marker) => html.includes(marker));

      let loadingFailure = null;
      if (!hardFailure) {
        // Matched by shape rather than by listing each variant — the app renders
        // "Loading <thing>…" a dozen ways and an explicit list only ever catches
        // the ones somebody happened to see.
        const skeleton = /<[^>]*>Loading [a-z][a-z ]{2,24}\.\.\.</i.exec(html)?.[0];
        if (skeleton) {
          const main = /id="main-content"([\s\S]*?)<\/main>/.exec(html)?.[1] ?? '';
          // The site footer sits after </main> since WEB-UX-041; counted as
          // before, when it was inside it (see the wait above).
          const footer = /aria-labelledby="site-footer-heading"([\s\S]*?)<\/footer>/.exec(html)?.[1] ?? '';
          const textLength = (main + ' ' + footer).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().length;
          // Below this, the skeleton IS the page rather than one section of it.
          // Fully-rendered hub pages measure several thousand characters.
          if (textLength < 2000) {
            loadingFailure = `${skeleton.replace(/<[^>]*>/g, '')} (only ${textLength} chars rendered)`;
          }
        }
      }

      const failureMarker = hardFailure ?? loadingFailure;
      if (failureMarker) {
        throw new Error(
          `captured a transient failure/loading state ("${failureMarker}") — refusing to publish it ` +
            `as static HTML; the route keeps its SPA shell`,
        );
      }

      // SEO-001: THE STRICT GATE. Positive proof this page rendered as ITSELF.
      //
      // This block is new. Until now `strict` was threaded from renderPool into
      // this function and never read, and `shellTitle` was computed and never
      // read — so the check this file's own header describes ("gated by a strict
      // check that the page rendered as ITSELF before it is written") did not
      // exist. That matters more than an ordinary dead parameter, because it is
      // the mitigation the PRERENDER_ENTITIES=false decision rests on: the
      // header's argument for keeping the entity pass off is that a bad build
      // would publish 877 pages of boilerplate, and the named guard against
      // that was this. Enabling entities without building it first would have
      // been enabling a feature whose safety catch was a comment.
      //
      // The checks below are the discriminators that actually separate "this
      // page" from "the SPA shell", measured against the failure this guards:
      // on a build with an unreachable database every entity URL produced the
      // same ~1,370 characters with NO title of its own and NO canonical.
      //
      // Deliberately NOT checked: body word count. Legitimate entity pages vary
      // enormously (a playground has far less to say than a restaurant), so any
      // threshold either rejects real pages or passes boilerplate. The head is
      // where the discriminator actually lives.
      //
      // Hub routes are exempt because they can legitimately share a title with
      // the shell — the shell's title IS the homepage's — and because hub
      // coverage is already verified on disk after the pass.
      if (strict) {
        const failures = strictGateFailures(
          html,
          route,
          forbiddenTitles,
          expectedCanonicalFor(route, pseoCanonicalElsewhere),
        );
        if (failures.length > 0) {
          strictRejections.push(`${route}: ${failures.join('; ')}`);
          throw new Error(
            `strict gate: page did not render as itself (${failures.join('; ')}) — ` +
              `refusing to publish it; the route keeps its SPA shell`,
          );
        }
      }

      // SEO-021: flat <route>.html, NOT <route>/index.html. Directory-style
      // output makes Cloudflare Pages 308 /events -> /events/, which is the
      // opposite of what every canonical tag and every sitemap <loc> on this
      // site declares. See scripts/prerender-output.mjs for the measurement.
      const outFile = prerenderOutputPath(DIST, route);
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, html);
    } finally {
      await page.close().catch(() => {});
    }
  }

  /**
   * Run `routes` through `concurrency` parallel workers.
   *
   * `deadline` (epoch ms, or null) stops the pool early. Anything not reached
   * is RETURNED, not silently dropped — the caller logs the shortfall. A
   * prerender step that quietly covers 60% of its input reads as "covered
   * everything" in CI output, which is exactly how you end up believing pages
   * are indexed when they are not.
   */
  async function renderPool(routes, concurrency, deadline, strict = false) {
    const queue = [...routes];
    const unrendered = [];
    const worker = async (browser) => {
      for (;;) {
        if (deadline && Date.now() > deadline) {
          unrendered.push(...queue.splice(0));
          return;
        }
        const route = queue.shift();
        if (route === undefined) return;
        try {
          await renderRoute(route, strict, browser);
          ok++;
        } catch (e) {
          failed++;
          warn(`route ${route} failed: ${e.message}`);
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, (_, i) => worker(browsers[i % browsers.length])));
    return unrendered;
  }

  const startedAt = Date.now();

  // Hub routes first and without a deadline: they are the highest-value pages
  // and there are only ~41 of them.
  //
  // SEO-022 turned the strict gate ON for this pass. It was written for the
  // entity pass, where a rejection is survivable — the URL keeps its SPA shell
  // and Googlebot still renders it. On a hub it is not survivable and it is not
  // supposed to be: every route in ROUTES is in sitemap-static.xml, and the
  // missing-on-disk assertion below turns a rejection into a build failure
  // rather than a warning. That is the asymmetry the two passes want. A hub
  // that renders as the homepage shell is precisely the defect this story
  // exists to fix, so publishing one quietly is the outcome to prevent.
  //
  // Verified safe before flipping it: every one of the 40 already-prerendered
  // routes in dist/ carried at least one JSON-LD block and its own canonical,
  // which are the two things strict adds over what check-prerender-head.mjs
  // already asserts post-build.
  await renderPool(ROUTES, CONCURRENCY, null, true);
  const hubSeconds = Math.round((Date.now() - startedAt) / 1000);
  console.log(
    `[prerender] hubs: ${ok} prerendered, ${failed} skipped, of ${ROUTES.length} routes in ${hubSeconds}s (concurrency ${CONCURRENCY})`,
  );

  // The whole point of WEB-OPS-020: 1 of 35 must not look like 35 of 35. Every
  // hub route is in sitemap-static.xml (check-seo-route-parity.mjs enforces
  // that), so a missing one is a URL we told search engines to crawl and then
  // served an empty shell.
  // Assert against the artifact on disk, not against `ok`. A counter can be
  // incremented by a render that wrote somewhere unexpected; dist/<route>.html
  // is what Cloudflare actually serves.
  const missingOnDisk = ROUTES.filter((route) => !fs.existsSync(prerenderOutputPath(DIST, route)));
  if (ok < ROUTES.length || missingOnDisk.length > 0) {
    await shutdown();
    // Name the strict-gate reasons inline rather than leaving them to be found
    // in the scrollback. "did not render as itself, no JSON-LD" and "Chromium
    // timed out" call for completely different fixes and both arrive here as
    // "missing from dist/".
    const hubRejections = strictRejections.length
      ? ` Strict gate refused ${strictRejections.length}: ${strictRejections.join(' | ')}.`
      : '';
    throw new PrerenderFailure(
      `hub prerender incomplete: ${ok}/${ROUTES.length} routes rendered (${failed} failed), ` +
        `${missingOnDisk.length} missing from dist/${missingOnDisk.length ? `: ${missingOnDisk.join(', ')}` : ''}.` +
        `${hubRejections} Per-route reasons are in the [prerender] warnings above.`,
    );
  }
  // Reset so the entity pass reports only its own rejections. A hub rejection
  // cannot reach this line — it threw above — so nothing is being discarded.
  strictRejections.length = 0;
  console.log(`[prerender] hub coverage verified on disk: ${ROUTES.length}/${ROUTES.length}`);

  // From here on, a page carrying the homepage's title is the production
  // symptom, so the strict gate refuses it too. See forbiddenTitles.
  const homeTitle = homepageTitle();
  if (homeTitle) {
    forbiddenTitles.push(homeTitle);
  } else {
    warn('could not read the prerendered homepage <title> from dist/index.html; the gate knows only the vite shell title');
  }

  // SEO-029: pSEO pages, unbudgeted and fatal.
  //
  // Every URL in sitemap-pseo.xml is either in the WEB-SEO-013 shippable set or
  // a published page Search Console has already shown to searchers
  // (scripts/pseo-demand-routes.json). When these were an entity family they
  // sat behind restaurants and events in a pass that runs out of time, and
  // anything it did not reach got Cloudflare's SPA fallback: the prerendered
  // homepage, with a self-canonical from functions/_middleware.ts. Measured
  // 2026-09-30 as Googlebot, 74 of 87 pSEO URLs with impressions returned the
  // homepage title and H1, including /things-to-do/east-village (1,208
  // impressions, position 11.8).
  //
  // There are under 100 of them, so they get the hub treatment: no deadline,
  // and a page that does not render as itself fails the build instead of
  // shipping the homepage again. One retry, because a single slow Supabase read
  // should not cost a deploy, and two in a row is not slow.
  const pseoRoutes = collectPseoRoutes();
  if (pseoRoutes.length > 0) {
    const pseoStarted = Date.now();
    const okBefore = ok;
    const failedBefore = failed;
    let pending = [...pseoRoutes];
    for (let attempt = 1; attempt <= 2 && pending.length > 0; attempt++) {
      strictRejections.length = 0;
      // A file left by an earlier attempt or an earlier run must not count as
      // this run's success.
      for (const r of pending) fs.rmSync(prerenderOutputPath(DIST, r), { force: true });
      await renderPool(pending, CONCURRENCY, null, true);
      pending = pending.filter((r) => !fs.existsSync(prerenderOutputPath(DIST, r)));
      if (pending.length > 0 && attempt === 1) {
        warn(`pSEO: ${pending.length} route(s) did not render as themselves; retrying once: ${pending.join(', ')}`);
      }
    }
    const pseoSeconds = Math.round((Date.now() - pseoStarted) / 1000);
    console.log(`[prerender] pSEO: ${pseoRoutes.length - pending.length}/${pseoRoutes.length} written in ${pseoSeconds}s`);
    if (pending.length > 0) {
      await shutdown();
      const reasons = strictRejections.length ? ` Strict gate: ${strictRejections.join(' | ')}.` : '';
      throw new PrerenderFailure(
        `pSEO prerender incomplete: ${pending.length}/${pseoRoutes.length} pSEO URL(s) (sitemap-pseo.xml plus noindex pages) did not ` +
          `render as themselves after a retry: ${pending.join(', ')}.${reasons} In production these would ` +
          'serve the homepage title and H1 (SEO-029). Per-route reasons are in the [prerender] warnings above.',
      );
    }
    // A retried route was counted as failed on its first attempt; it succeeded.
    ok = okBefore + pseoRoutes.length;
    failed = failedBefore;
    strictRejections.length = 0;
  }

  // WEB-SEO-006: entity detail pages.
  let entityUnrendered = [];
  let entityTotal = 0;
  let entityBudgetUsed = ENTITY_BUDGET_DEFAULT_SECONDS;
  if (PRERENDER_ENTITIES) {
    const entityRoutes = collectEntityRoutes();
    entityTotal = entityRoutes.length;
    if (entityTotal === 0) {
      warn('entity prerender enabled but no entity URLs found in the sitemaps — skipping');
    } else {
      const budget = entityBudgetSeconds();
      entityBudgetUsed = budget.seconds;
      const budgetMs = budget.seconds * 1000;
      console.log(
        `[prerender] entities: ${entityTotal} URLs from sitemaps, budget ${budget.seconds}s (${budget.why})`,
      );
      const before = ok;
      entityUnrendered = await renderPool(entityRoutes, CONCURRENCY, Date.now() + budgetMs, true);
      console.log(
        `[prerender] entities: ${ok - before} prerendered, ${entityUnrendered.length} left unrendered (budget)`,
      );
      // SEO-001: the strict gate's own output. Two different facts that used to
      // look alike in this log: "we ran out of time" (above) and "this page is
      // not publishable" (here). They call for opposite reactions — raise the
      // budget, versus go and fix the page's data — so they are reported apart.
      if (strictRejections.length > 0) {
        warn(
          `STRICT GATE REJECTED ${strictRejections.length} entity URL(s). These are in the sitemap ` +
            `and did NOT render as themselves, so they keep their SPA shell rather than being ` +
            `frozen as boilerplate. This is the guard working, not a build failure — but each one ` +
            `is a page a crawler cannot read, so it is worth fixing at the source:`,
        );
        for (const r of strictRejections.slice(0, 25)) warn(`  rejected: ${r}`);
        if (strictRejections.length > 25) {
          warn(`  ...and ${strictRejections.length - 25} more`);
        }
      } else {
        console.log('[prerender] strict gate: 0 rejections');
      }
      if (entityUnrendered.length > 0) {
        // Loud on purpose. See renderPool's docstring.
        // Name the categories, not just the count. ENTITY_SITEMAPS is a strict
        // priority order, so a shortfall lands entirely on the files at the end -
        // and a category at ZERO is invisible to crawlers in a way that a category
        // at 90% is not. "135 of 1004" does not distinguish those two shapes.
        const lostBySource = new Map();
        for (const route of entityUnrendered) {
          const src = entitySource.get(route) ?? 'unknown';
          lostBySource.set(src, (lostBySource.get(src) ?? 0) + 1);
        }
        const totalBySource = new Map();
        for (const src of entitySource.values()) {
          totalBySource.set(src, (totalBySource.get(src) ?? 0) + 1);
        }
        const breakdown = [...lostBySource.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([src, n]) => {
            const total = totalBySource.get(src) ?? n;
            return n === total ? `${src} ${n}/${total} (ALL)` : `${src} ${n}/${total}`;
          })
          .join(', ');
        warn(
          `ENTITY COVERAGE INCOMPLETE: ${entityUnrendered.length}/${entityTotal} entity URLs were not prerendered ` +
            `within the ${entityBudgetUsed}s budget. Unrendered by sitemap: ${breakdown}. ` +
            `Those URLs are in the sitemap but ship as an SPA shell, ` +
            `so JS-less crawlers (GPTBot, PerplexityBot, ClaudeBot, OAI-SearchBot) see nothing on them. ` +
            `A category marked (ALL) is entirely unreadable, which the priority order in ENTITY_SITEMAPS ` +
            `makes the normal outcome rather than an accident. ` +
            `The budget already adapts to the host's timeout (see entityBudgetSeconds), so the lever ` +
            `here is the ORDER these are rendered in - scripts/prerender-order.mjs - not more ` +
            `seconds. Measured 2026-08-31: raising PRERENDER_CONCURRENCY above 6 does not raise throughput.`,
        );
      }
    }
  }

  await shutdown();
  const totalSeconds = Math.round((Date.now() - startedAt) / 1000);
  const scope = PRERENDER_ENTITIES ? `${ROUTES.length} hub + ${entityTotal} entity` : `${ROUTES.length} hub`;
  console.log(
    `[prerender] done in ${totalSeconds}s: ${ok} prerendered, ${failed} failed, ` +
      `${entityUnrendered.length} over budget, of ${scope} routes; ` +
      `stripped ${strippedTotal} runtime-injected modulepreload link(s); ` +
      `${leafletStrippedTotal} Leaflet runtime image(s); ` +
      (unsettledRoutes.length
        ? `${unsettledRoutes.length} route(s) captured WITHOUT a queries-settled signal (${unsettledRoutes.slice(0, 5).join(', ')}); `
        : 'all routes reported queries settled; ') +
      (stillLoadingRoutes.length
        ? `${stillLoadingRoutes.length} route(s) captured with a skeleton still mounted (${stillLoadingRoutes.slice(0, 5).join(', ')}); `
        : 'no route captured mid-skeleton; ') +
      `restored ${restoredFontsTotal} async font link(s); ` +
      `dropped ${duplicateJsonLdTotal} duplicate JSON-LD block(s)` +
      (duplicateJsonLdRoutes.length ? ` on ${duplicateJsonLdRoutes.slice(0, 5).join(', ')}` : ''),
  );

  // WEB-OPS-020 AC5. The counts only ever existed in the raw build log, which
  // is where a drop from 35 to 1 went unnoticed for weeks. The step summary is
  // on the run's front page.
  if (process.env.GITHUB_STEP_SUMMARY) {
    const entityLine = PRERENDER_ENTITIES
      ? `\n- Entity routes: ${entityTotal - entityUnrendered.length}/${entityTotal} (${entityUnrendered.length} over the ${entityBudgetUsed}s budget)`
      : '\n- Entity routes: not run (PRERENDER_ENTITIES unset)';
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### Prerender\n- Hub routes: **${ROUTES.length}/${ROUTES.length}** written to dist/${entityLine}\n- Wall clock: ${totalSeconds}s at concurrency ${CONCURRENCY}\n`,
    );
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    // ::error:: so the reason lands in the GitHub Actions run summary instead of
    // only in the build log, where the old warning went to die.
    if (process.env.GITHUB_ACTIONS === 'true') {
      console.log(`::error title=Prerender failed::${e.message.replace(/\r?\n/g, ' ')}`);
    }
    console.error(`[prerender] FAILED: ${e.message}`);
    if (!(e instanceof PrerenderFailure) && e.stack) console.error(e.stack);
    process.exit(1);
  });
