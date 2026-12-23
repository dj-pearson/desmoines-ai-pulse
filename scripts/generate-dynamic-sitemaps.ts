/**
 * Generate dynamic sitemaps for events, restaurants, attractions, playgrounds,
 * articles, hotels, music venues, trails, teams, curated itineraries,
 * Best-Of voting categories, guides
 * and pSEO pages.
 * Run before build to populate individual sitemap XML files.
 *
 * Requires: VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY
 * Optional: VITE_SITE_URL (defaults to https://desmoinesinsider.com)
 */

import { createClient } from '@supabase/supabase-js';
import { readFileSync, existsSync, writeFileSync, mkdirSync, rmSync } from 'fs';
import { join } from 'path';
import { computePseoShippable } from './lib/pseoShippable';
import { computePseoCoverage, PSEO_CANONICAL_ELSEWHERE_FILE, PSEO_NOINDEX_ROUTES_FILE } from './lib/pseoCoverage';
import { childLastmod } from './lib/sitemapLastmod';
import { isInMetro } from '../src/lib/geo';
// SEO-045. No `@/` imports in hotelsNear.ts, so the page and this file share one rule.
import { hotelsNear, hotelsNearPath, isHotelsNearIndexable } from '../src/lib/hotelsNear';
// The month floor, the range and the Central-month rule are the month page's
// own (src/lib/monthPages.ts has no `@/` imports so it loads under tsx here).
import {
  centralMonthOf,
  LEAD_WINDOW_DAYS,
  monthSlug,
  MIN_EVENTS_PER_MONTH,
  selectSitemapMonths,
  type MonthTally,
} from '../src/lib/monthPages';
// Slug shapes live in one place so the freshness check cannot build a URL the
// generator would not have written. See scripts/lib/sitemapSlugs.ts.
import { createSlug, createEventSlug, storedSlug } from './lib/sitemapSlugs';
// WEB-SEO-081: one URL per running event, the same rule the edge writers use.
import { collapseRunningEvents, type SitemapEventRow } from '../supabase/functions/_shared/sitemapEvents.ts';
// SEO-043. No `@/` imports in eventSeries.ts, for the same reason as monthPages.
import { EVENT_SERIES, allSeriesTitlePatterns, seriesForEvent, seriesPath } from '../src/lib/eventSeries';

// Load .env for local development (Cloudflare Pages / Infisical set env vars at build time)
function loadEnvFile(filePath: string): void {
  if (!existsSync(filePath)) return;
  try {
    const content = readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIndex = trimmed.indexOf('=');
      if (eqIndex <= 0) continue;
      const key = trimmed.slice(0, eqIndex).trim();
      let value = trimmed.slice(eqIndex + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (key && !process.env[key]) process.env[key] = value;
    }
  } catch {
    // Ignore .env parse errors
  }
}
loadEnvFile(join(process.cwd(), '.env'));
loadEnvFile(join(process.cwd(), '.env.local'));


// Environment variables - no hardcoded secrets
// Support both VITE_* (frontend) and plain names (Infisical/server scripts)
const SUPABASE_URL = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;
const baseUrl = process.env.VITE_SITE_URL || process.env.SITE_URL || 'https://desmoinesinsider.com';
const currentDate = new Date().toISOString().split('T')[0];

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error('❌ Missing required env vars. Set one of:');
  console.error('   VITE_SUPABASE_URL or SUPABASE_URL');
  console.error('   VITE_SUPABASE_ANON_KEY or SUPABASE_ANON_KEY');
  console.error('');
  console.error('For Infisical: npm run generate-sitemaps:infisical');
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

interface SitemapUrl {
  loc: string;
  lastmod?: string;
  changefreq?: string;
  priority?: string;
}

/**
 * Collapses repeated <loc> values, keeping the first and its metadata.
 *
 * Two rows that slug to the same URL produced two identical <url> blocks.
 * Measured 2026-08-27 against production: sitemap-events carried 413 entries for
 * 397 distinct URLs and sitemap-playgrounds 69 for 67, and the live file has
 * been doing this for as long as the duplicate rows have existed. A URL listed
 * twice does not rank twice; it makes the file disagree with its own count and
 * advertises a duplication problem to the one audience most likely to act on it.
 *
 * DEDUPING HERE IS NOT A FIX FOR THE DUPLICATE ROWS and must not be mistaken for
 * one - see WEB-SEO-017 for the crawler-side cause and the 10 event groups still
 * awaiting a per-group merge. This stops the sitemap being a second, avoidable
 * symptom of them, and the collapsed count is logged every run precisely so
 * fixing it here does not make the underlying rows invisible.
 *
 * It lives in the single function every generator funnels through, so a sitemap
 * added later cannot reintroduce it.
 *
 * Keeping the FIRST occurrence is deliberate: callers order deliberately
 * (events by date desc, restaurants by name), so the first is the one the
 * generator meant to rank.
 *
 * THAT ARGUMENT NEEDS A TOTAL ORDER, which none of the six queries had. They
 * ordered by one column and stopped, so every tie was broken by whatever
 * Postgres happened to return - and ties are the normal case here, not the
 * edge: hundreds of events share a date, and two restaurants share the name
 * "Texas Roadhouse". So "the first occurrence" was not a stable choice, and
 * the checked-in sitemaps were rewritten on every single build with the same
 * URL set in a different sequence. Real changes were invisible in a diff of
 * several hundred reordered lines.
 *
 * Every query now carries .order('id') as a final tiebreaker. Ordering is not
 * significant to a crawler; determinism is significant to review. It also
 * pre-empts a sharper version of the same fault: PostgREST caps a response at
 * 1000 rows, and once events passes that, an ambiguous sort decides WHICH
 * events make the cut. That is membership churn with no data change. The
 * counts today are 397 events and 478 restaurants, so this is latent.
 */
function dedupeUrls(urls: SitemapUrl[], label: string): SitemapUrl[] {
  const seen = new Set<string>();
  const kept: SitemapUrl[] = [];
  const collapsed = new Map<string, number>();

  for (const url of urls) {
    if (seen.has(url.loc)) {
      collapsed.set(url.loc, (collapsed.get(url.loc) ?? 1) + 1);
      continue;
    }
    seen.add(url.loc);
    kept.push(url);
  }

  if (collapsed.size > 0) {
    const extra = [...collapsed.values()].reduce((n, c) => n + c - 1, 0);
    console.warn(
      `⚠️ ${label}: ${collapsed.size} URL(s) appeared more than once (${extra} extra entr(ies)) and were collapsed. ` +
        'These are duplicate ROWS, not a sitemap bug - see WEB-SEO-017.'
    );
    for (const [loc, count] of [...collapsed].sort((a, b) => b[1] - a[1]).slice(0, 5)) {
      console.warn(`     x${count}  ${loc}`);
    }
  }

  return kept;
}

/**
 * What one generator did this run (WEB-SEO-075).
 *
 *   number     wrote a fresh file with that many URLs
 *   'fallback' its query failed and it wrote a fresh hub-only file instead
 *              (guides, pSEO), so the file on disk is this run's
 *   'kept'     it deliberately left the committed file alone for a reason it
 *              logged (pSEO partial measurement, no event series rows)
 *   null       its query failed and it wrote nothing
 *
 * null is fatal. Thirteen generators returned null on a PostgREST error and
 * main() filtered the nulls out, so the build passed and shipped whatever the
 * last commit held: sitemap-events.xml was a month old on 2026-11-16, with 369
 * URLs the middleware answers 410, and prerender.mjs rendered those too.
 */
type GeneratorOutcome = number | null | 'kept' | 'fallback';

/**
 * Writes a sitemap and returns how many URLs actually landed in it.
 *
 * The count matters: every generator used to log `urls.length`, which is the
 * count BEFORE duplicates are collapsed, so sitemap-events reported 413 URLs
 * while writing 397. A number that describes the input rather than the output is
 * how a duplication problem stays invisible in a log people read every build.
 */
function writeSitemap(filename: string, urls: SitemapUrl[], label: string): number {
  const unique = dedupeUrls(urls, label);
  writeFileSync(join(process.cwd(), 'public', filename), renderSitemapXML(unique));
  return unique.length;
}

function renderSitemapXML(unique: SitemapUrl[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${unique.map(url => `  <url>
    <loc>${url.loc}</loc>
    <lastmod>${url.lastmod || currentDate}</lastmod>
    <changefreq>${url.changefreq || 'weekly'}</changefreq>
    <priority>${url.priority || '0.7'}</priority>
  </url>`).join('\n')}
</urlset>`;
}

async function generateEventsSitemap(): Promise<GeneratorOutcome> {
  console.log('📅 Generating events sitemap...');

  // Only submit events a searcher can still act on.
  //
  // This query previously had NO date filter, so the sitemap advertised every
  // event ever ingested: 744 of 1000 URLs (74%) were for events that had
  // already happened. Submitting expired pages burns crawl budget on content
  // that cannot rank and is a well-known contributor to the "discovered,
  // currently not indexed" state this project is trying to fix (PROD-SEO-001).
  //
  // The grace window keeps very recently finished events, which still get
  // searched for ("was X any good") and may hold fresh links, without
  // advertising a two-year backlog.
  const GRACE_DAYS = 7;
  const cutoff = new Date(Date.now() - GRACE_DAYS * 24 * 60 * 60 * 1000)
    .toISOString()
    .split('T')[0];

  // PostgREST caps a single response at max-rows (1000 by default), so the old
  // `.limit(5000)` was silently truncated — the generator quietly dropped rows
  // and reported success. Page explicitly so the cap cannot hide data again.
  const PAGE = 1000;
  const eventList: Array<SitemapEventRow & {
    event_start_utc: string | null;
    updated_at: string | null;
  }> = [];

  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('events')
      .select('id, title, venue, category, original_description, date, end_date, event_start_utc, updated_at')
      // A run that started before the cutoff and is still on (an exhibit, a
      // festival week, a show's run) is live and must stay in the sitemap.
      // Filtering on `date` alone dropped it once its first day was more than
      // GRACE_DAYS ago (events-pass2 WP6 item 2).
      .or(`date.gte.${cutoff},end_date.gte.${cutoff}`)
      // THE SITEMAP MUST NOT ADVERTISE A URL THE APP REFUSES TO RENDER.
      // useEventBySlug.ts:53-54 filters both of these, so a merged or hidden
      // event resolves to nothing on its own detail page - while this query
      // filtered neither and would happily submit it to Google. That is a
      // soft-404 with a sitemap entry pointing at it, which is worse than the
      // page simply not existing.
      //
      // INERT TODAY AND VERIFIED SO, not assumed: of the 413 events inside the
      // grace window, 0 are merged and 0 are hidden, and the same query with
      // both filters still returns 413. Neither column has a NULL row, which
      // matters because `col <> true` is NULL for a NULL row and would drop it.
      //
      // NOT INERT SOON. WEB-SEO-017 AC2 is ten duplicate groups waiting to be
      // merged, and merging is exactly what sets is_merged - so doing that work
      // without this filter would manufacture ten sitemapped soft-404s. 700
      // events are already hidden; they sit outside the window only because
      // WEB-AUTO-006 hides stale past-dated rows.
      .neq('is_merged', true)
      .neq('is_hidden', true)
      // WEB-BE-034: archived_at is the other unpublish switch.
      .is('archived_at', null)
      .order('date', { ascending: false })
      .order('id')
      .range(from, from + PAGE - 1);

    if (error) {
      console.error('❌ Error fetching events:', error);
      return null;
    }

    const batch = data ?? [];
    eventList.push(...batch);
    if (batch.length < PAGE) break;

    // Sitemaps cap at 50,000 URLs; stop well short rather than emit an invalid file.
    if (eventList.length >= 45000) {
      console.warn(`⚠️ Event sitemap hit the 45,000 URL guard — output is truncated.`);
      break;
    }
  }

  console.log(`   ${eventList.length} event(s) starting or still running on or after ${cutoff} (grace: ${GRACE_DAYS}d)`);

  if (eventList.length === 0) {
    console.warn('⚠️ No events found in database - check RLS policies or add events');
  }

  // The month tally below still counts eventList: MonthlyEventsPage lists every
  // row, and its noindex rule has to agree with the count here.
  const { kept, copies } = collapseRunningEvents(eventList);
  if (copies.size > 0) {
    console.log(
      `   ${copies.size} daily cop(ies) of ${new Set(copies.values()).size} running event(s) left out (WEB-SEO-081)`
    );
  }

  const urls = kept.map(event => {
    const slug = createEventSlug(event.title, event);
    const lastmod = event.updated_at ? event.updated_at.split('T')[0] : currentDate;
    return {
      loc: `${baseUrl}/events/${slug}`,
      lastmod,
      changefreq: 'weekly',
      priority: '0.7'
    };
  });

  // SEO-016: month index pages, e.g. /events/september-2026.
  //
  // These pages EXIST and are reachable - EventsSegmentHandler dispatches a
  // month-year slug on /events/:slug to MonthlyEventsPage, which declares its
  // own canonical and emits EventListJsonLd. They were in NO sitemap, in no
  // prerender route, and linked from nowhere on the site, so nothing could find
  // them. A page that works and cannot be discovered is indistinguishable from
  // one that was never built.
  //
  // "des moines events september 2026" is how people search a calendar, and the
  // demand is already visible in Search Console without a page to serve it:
  // "des moines festivals 2026" earns 2.51% CTR at position 10.3.
  //
  // DERIVED FROM THE EVENTS THIS SITEMAP JUST COLLECTED, which is the whole
  // point. The story's own criterion is "do not publish month pages for periods
  // with no data" - a thin page per month across two years is 24 near-empty
  // pages, which is the pSEO trap. Building the set from real rows makes that
  // true by construction rather than by a rule somebody has to remember: a
  // month appears only if an event falls in it.
  //
  // MIN_EVENTS_PER_MONTH is a floor on top of that. One event in a month is not
  // a listing page, it is a detail page with a heading, and it would compete
  // with the event's own URL. It is imported from src/lib/monthPages.ts, the
  // same rule MonthlyEventsPage uses to decide noindex, and the month must
  // also be in the page's range (last month to twelve ahead): a sitemap entry
  // for a page that renders noindex is a contradiction Search Console reports.
  //
  // SEO-033 RELAXES THE FLOOR FOR THE NEXT FEW MONTHS, and only for them.
  // Months whose first day is within LEAD_WINDOW_DAYS are published at any
  // count, because the page carries a seasonal intro and month links and is
  // not a bare heading over an empty grid. selectSitemapMonths lists exactly
  // the months isIndexableMonth calls indexable.
  //
  // Months are CENTRAL months. getUTCMonth put an 8 PM CDT Sep 30 event
  // (01:00Z Oct 1) in October, so a month's count could differ from what its
  // own page lists. centralMonthOf is pinned at exactly that instant by
  // src/hooks/__tests__/landingQueries.test.ts.
  const perMonth = new Map<string, MonthTally>();
  for (const event of eventList) {
    // Prefer the UTC start, matching what the page itself queries on.
    const raw = event.event_start_utc || event.date;
    if (!raw) continue;
    const d = new Date(raw);
    if (!Number.isFinite(d.getTime())) continue;
    const ref = centralMonthOf(d);
    const slug = monthSlug(ref);
    const lastmod = event.updated_at ? event.updated_at.split('T')[0] : currentDate;
    const seen = perMonth.get(slug);
    if (!seen) perMonth.set(slug, { count: 1, lastmod });
    else {
      seen.count += 1;
      // Newest touched event in the month is the month page's real lastmod.
      if (lastmod > seen.lastmod) seen.lastmod = lastmod;
    }
  }

  const selectedMonths = selectSitemapMonths(perMonth, new Date(), { today: currentDate });
  const monthUrls = selectedMonths.map(({ slug, lastmod }) => ({
    loc: `${baseUrl}/events/${slug}`,
    lastmod,
    changefreq: 'daily',
    priority: '0.8',
  }));

  const forced = selectedMonths.filter((m) => m.forced).map((m) => m.slug);
  const skipped = [...perMonth.keys()].filter((slug) => !selectedMonths.some((m) => m.slug === slug));
  console.log(
    `   ${monthUrls.length} month page(s): >= ${MIN_EVENTS_PER_MONTH} events, or within ${LEAD_WINDOW_DAYS}d` +
      (forced.length > 0 ? `; under the floor but published ahead: ${forced.join(', ')}` : '') +
      (skipped.length > 0 ? `; ${skipped.length} month(s) skipped as too thin or out of range` : ''),
  );
  urls.push(...monthUrls);

  // Sitemap spec requires at least one <url> - include events index if empty
  if (urls.length === 0) {
    urls.push({
      loc: `${baseUrl}/events`,
      lastmod: currentDate,
      changefreq: 'daily',
      priority: '0.9'
    });
  }

  const written = writeSitemap('sitemap-events.xml', urls, 'events');
  console.log(`✅ Events sitemap generated: ${written} URLs`);
  return written;
}

async function generateRestaurantsSitemap(): Promise<GeneratorOutcome> {
  console.log('🍽️ Generating restaurants sitemap...');

  const { data: restaurants, error } = await supabase
    .from('restaurants')
    .select('name, slug, is_featured, updated_at')
    // Same rule as events above: useRestaurants.ts:193 hides merged rows, so
    // sitemapping one submits a URL the listing will not show. 0 of 478
    // restaurants are merged today and none is NULL, so this is inert now.
    .neq('is_merged', true)
    // A closed restaurant's page is noindex (the React page and the edge
    // shell both say so), so submitting it asks Google to crawl a page we've
    // told it not to index. status is nullable and a bare neq would also drop
    // the NULL rows, so "not closed" is an OR that keeps them
    // (useBreweryTrail.ts uses the same filter). It names all three spellings
    // of closed-for-good the restaurant page reads as closed (WEB-BE-045):
    // nothing filters this list after the query, unlike the listing hooks.
    .or('status.is.null,status.not.in.(closed,permanently_closed,closed_permanently)')
    // SEO-059: the page is also noindex when Google's business_status says
    // CLOSED_PERMANENTLY, so that row leaves the sitemap too. A second `or`
    // param is ANDed with the first by PostgREST.
    .or('business_status.is.null,business_status.neq.CLOSED_PERMANENTLY')
    .order('name')
    .order('id')
    .limit(5000);

  if (error) {
    console.error('❌ Error fetching restaurants:', error);
    return null;
  }

  const urls = restaurants.map(restaurant => {
    const slug = restaurant.slug || createSlug(restaurant.name);
    const lastmod = restaurant.updated_at ? restaurant.updated_at.split('T')[0] : currentDate;
    const priority = restaurant.is_featured ? '0.8' : '0.6';
    return {
      loc: `${baseUrl}/restaurants/${slug}`,
      lastmod,
      changefreq: 'monthly',
      priority
    };
  });

  if (urls.length === 0) {
    urls.push({ loc: `${baseUrl}/restaurants`, lastmod: currentDate, changefreq: 'weekly', priority: '0.8' });
  }

  const written = writeSitemap('sitemap-restaurants.xml', urls, 'restaurants');
  console.log(`✅ Restaurants sitemap generated: ${written} URLs`);
  return written;
}

async function generateAttractionsSitemap(): Promise<GeneratorOutcome> {
  console.log('📍 Generating attractions sitemap...');

  // is_active, because the HUB filters it and this did not (WEB-SEO-037 AC2).
  // useAttractions and functions/_middleware.ts both drop inactive rows, so a
  // sitemap that lists them submits URLs the site itself will not show - and
  // the detail page resolved them anyway, which is the other half of the fix.
  const { data: attractions, error } = await supabase
    .from('attractions')
    .select('id, name, slug, updated_at')
    .eq('is_active', true)
    .order('name')
    .order('id');

  if (error) {
    console.error('❌ Error fetching attractions:', error);
    return null;
  }

  const urls = attractions.map(attraction => {
    const slug = storedSlug(attraction);
    const lastmod = attraction.updated_at ? attraction.updated_at.split('T')[0] : currentDate;
    return {
      loc: `${baseUrl}/attractions/${slug}`,
      lastmod,
      changefreq: 'monthly',
      priority: '0.7'
    };
  });

  if (urls.length === 0) {
    urls.push({ loc: `${baseUrl}/attractions`, lastmod: currentDate, changefreq: 'monthly', priority: '0.7' });
  }

  const written = writeSitemap('sitemap-attractions.xml', urls, 'attractions');
  console.log(`✅ Attractions sitemap generated: ${written} URLs`);
  return written;
}

async function generatePlaygroundsSitemap(): Promise<GeneratorOutcome> {
  console.log('🎮 Generating playgrounds sitemap...');

  // WEB-SEO-037 AC3. 21 of the 69 rows are in Oregon, Washington, Colorado and
  // Missouri - a Google Places import that went wide - so a third of this
  // sitemap pointed at parks a Des Moines reader cannot visit, on the module
  // SEO-014 records as the site's best performing. Filtered in TypeScript
  // rather than in the query because a row with no coordinates counts as
  // inside (see isInMetro), and expressing "in the box OR null" as a PostgREST
  // or(...) is less legible than the predicate it is imitating. The table is
  // 69 rows.
  const { data: playgrounds, error } = await supabase
    .from('playgrounds')
    .select('id, name, slug, updated_at, latitude, longitude')
    .order('name')
    .order('id');

  if (error) {
    console.error('❌ Error fetching playgrounds:', error);
    return null;
  }

  const inMetro = playgrounds.filter((p) => isInMetro(p.latitude, p.longitude));
  const dropped = playgrounds.length - inMetro.length;
  if (dropped > 0) {
    console.log(`   ${dropped} playground(s) outside the Des Moines metro box, not submitted`);
  }

  const urls = inMetro.map(playground => {
    const slug = storedSlug(playground);
    const lastmod = playground.updated_at ? playground.updated_at.split('T')[0] : currentDate;
    return {
      loc: `${baseUrl}/playgrounds/${slug}`,
      lastmod,
      changefreq: 'monthly',
      priority: '0.6'
    };
  });

  if (urls.length === 0) {
    urls.push({ loc: `${baseUrl}/playgrounds`, lastmod: currentDate, changefreq: 'monthly', priority: '0.7' });
  }

  const written = writeSitemap('sitemap-playgrounds.xml', urls, 'playgrounds');
  console.log(`✅ Playgrounds sitemap generated: ${written} URLs`);
  return written;
}

/**
 * Hotels (WEB-SEO-034).
 *
 * /stay/:slug had no generator at all, so not one hotel page was ever
 * submitted -- the module shipped with a route, a detail page and schema and no
 * way for a crawler to find any of it except by following an internal link.
 *
 * Uses the `slug` COLUMN, not createSlug(name). /stay/:slug is resolved by
 * useHotel against that column, so a generated slug that disagreed with it
 * would submit URLs the app answers with Hotel Not Found -- which is worse than
 * submitting nothing.
 */
async function generateHotelsSitemap(): Promise<GeneratorOutcome> {
  console.log('🏨 Generating hotels sitemap...');

  const { data: hotels, error } = await supabase
    .from('hotels')
    .select('id, slug, updated_at, latitude, longitude')
    // Only rows the detail page will actually render. useHotel filters on
    // is_active too, so an inactive hotel resolves to nothing.
    .eq('is_active', true)
    .not('slug', 'is', null)
    .order('updated_at', { ascending: false })
    .order('id');

  if (error) {
    console.error('❌ Error fetching hotels:', error);
    return null;
  }

  const urls = (hotels ?? [])
    .filter((hotel) => !!hotel.slug)
    .map((hotel) => ({
      loc: `${baseUrl}/stay/${hotel.slug}`,
      lastmod: hotel.updated_at ? hotel.updated_at.split('T')[0] : currentDate,
      changefreq: 'weekly',
      priority: '0.6',
    }));

  // SEO-045: /stay/near/:slug, one per venue with enough hotels in range.
  // The rule is the page's own (hotelsNear + isHotelsNearIndexable), so a URL
  // is submitted exactly when the page would not noindex itself. In this
  // sitemap rather than a new one: it is the stay module, and the prerenderer
  // already renders every URL here.
  const { data: venues, error: venuesError } = await supabase
    .from('venues')
    .select('slug, latitude, longitude, updated_at')
    .not('slug', 'is', null)
    .not('latitude', 'is', null)
    .order('slug');
  if (venuesError) {
    // The hotel pages above are still right; the near pages are left out
    // rather than guessed at, and the log says so.
    console.error('❌ Error fetching venues for hotels-near pages:', venuesError);
  } else {
    let nearPages = 0;
    for (const venue of venues ?? []) {
      const near = hotelsNear(venue, hotels ?? []);
      if (!venue.slug || !isHotelsNearIndexable(near.length)) continue;
      urls.push({
        loc: `${baseUrl}${hotelsNearPath(venue.slug)}`,
        lastmod: venue.updated_at ? venue.updated_at.split('T')[0] : currentDate,
        changefreq: 'monthly',
        priority: '0.6',
      });
      nearPages += 1;
    }
    console.log(`   ${nearPages} hotels-near-venue page(s) of ${(venues ?? []).length} located venues`);
  }

  // The hub only as the empty-set fallback, as for venues/trails/teams below:
  // /stay is already in sitemap-static.xml, and a URL in two sitemaps fails
  // check-sitemap-duplicates. An empty urlset would be a Search Console warning.
  if (urls.length === 0) {
    urls.push({ loc: `${baseUrl}/stay`, lastmod: currentDate, changefreq: 'weekly', priority: '0.8' });
  }

  const written = writeSitemap('sitemap-hotels.xml', urls, 'hotels');
  console.log(`✅ Hotels sitemap generated: ${written} URLs`);
  return written;
}

/**
 * Music venues, trails, teams and curated itineraries (WEB-SEO-035).
 *
 * Four route families with a detail page, a hook and a hub, and no generator -
 * so /music/venues/:slug, /outdoors/:slug, /sports/:slug and
 * /itineraries/:slug were reachable only by following an internal link. A
 * crawler that does not execute JavaScript never saw one.
 *
 * ALL FOUR USE THE `slug` COLUMN, not createSlug(name), for the reason the
 * hotels generator gives above: useVenue, useTrail, useTeam and useItinerary
 * each resolve with `.eq('slug', slug)`, so a derived slug that disagreed with
 * the stored one would submit URLs the app answers with a not-found state.
 * That is worse than submitting nothing.
 *
 * NO HUB URL IS UNSHIFTED. /music, /outdoors, /sports and /itineraries are
 * already in sitemap-static.xml, and a URL in two sitemaps is a URL reported
 * twice. The hub is used only as the empty-set fallback, matching the articles
 * generator, because an empty urlset is a Search Console warning.
 */
async function generateVenuesSitemap(): Promise<GeneratorOutcome> {
  console.log('🎵 Generating music venues sitemap...');

  const { data: venues, error } = await supabase
    .from('venues')
    .select('id, slug, updated_at')
    .not('slug', 'is', null)
    .order('updated_at', { ascending: false })
    .order('id');

  if (error) {
    console.error('❌ Error fetching venues:', error);
    return null;
  }

  const urls = (venues ?? [])
    .filter((venue) => !!venue.slug)
    .map((venue) => ({
      loc: `${baseUrl}/music/venues/${venue.slug}`,
      lastmod: venue.updated_at ? venue.updated_at.split('T')[0] : currentDate,
      changefreq: 'monthly',
      priority: '0.6',
    }));

  if (urls.length === 0) {
    urls.push({ loc: `${baseUrl}/music`, lastmod: currentDate, changefreq: 'weekly', priority: '0.7' });
  }

  const written = writeSitemap('sitemap-venues.xml', urls, 'venues');
  console.log(`✅ Music venues sitemap generated: ${written} URLs`);
  return written;
}

/**
 * Trails. `trails` has NO updated_at column - created_at is the only date it
 * carries - so lastmod is the creation date rather than a stale guess at a
 * modification date.
 */
async function generateTrailsSitemap(): Promise<GeneratorOutcome> {
  console.log('🥾 Generating trails sitemap...');

  const { data: trails, error } = await supabase
    .from('trails')
    .select('id, slug, created_at')
    .not('slug', 'is', null)
    .order('created_at', { ascending: false })
    .order('id');

  if (error) {
    console.error('❌ Error fetching trails:', error);
    return null;
  }

  const urls = (trails ?? [])
    .filter((trail) => !!trail.slug)
    .map((trail) => ({
      loc: `${baseUrl}/outdoors/${trail.slug}`,
      lastmod: trail.created_at ? trail.created_at.split('T')[0] : currentDate,
      changefreq: 'monthly',
      priority: '0.6',
    }));

  if (urls.length === 0) {
    urls.push({ loc: `${baseUrl}/outdoors`, lastmod: currentDate, changefreq: 'weekly', priority: '0.7' });
  }

  const written = writeSitemap('sitemap-trails.xml', urls, 'trails');
  console.log(`✅ Trails sitemap generated: ${written} URLs`);
  return written;
}

/** Teams. Same shape as trails: no updated_at on the table. */
async function generateTeamsSitemap(): Promise<GeneratorOutcome> {
  console.log('🏟️ Generating teams sitemap...');

  const { data: teams, error } = await supabase
    .from('teams')
    .select('id, slug, created_at')
    .not('slug', 'is', null)
    .order('created_at', { ascending: false })
    .order('id');

  if (error) {
    console.error('❌ Error fetching teams:', error);
    return null;
  }

  const urls = (teams ?? [])
    .filter((team) => !!team.slug)
    .map((team) => ({
      loc: `${baseUrl}/sports/${team.slug}`,
      lastmod: team.created_at ? team.created_at.split('T')[0] : currentDate,
      changefreq: 'monthly',
      priority: '0.6',
    }));

  if (urls.length === 0) {
    urls.push({ loc: `${baseUrl}/sports`, lastmod: currentDate, changefreq: 'weekly', priority: '0.7' });
  }

  const written = writeSitemap('sitemap-teams.xml', urls, 'teams');
  console.log(`✅ Teams sitemap generated: ${written} URLs`);
  return written;
}

/**
 * Curated itineraries. GATED ON is_published, because useItinerary filters on
 * it - an unpublished itinerary resolves to nothing, so submitting its URL
 * would submit a not-found page.
 */
async function generateItinerariesSitemap(): Promise<GeneratorOutcome> {
  console.log('🗺️ Generating itineraries sitemap...');

  const { data: itineraries, error } = await supabase
    .from('curated_itineraries')
    .select('id, slug, updated_at')
    .eq('is_published', true)
    .not('slug', 'is', null)
    .order('updated_at', { ascending: false })
    .order('id');

  if (error) {
    console.error('❌ Error fetching itineraries:', error);
    return null;
  }

  const urls = (itineraries ?? [])
    .filter((itinerary) => !!itinerary.slug)
    .map((itinerary) => ({
      loc: `${baseUrl}/itineraries/${itinerary.slug}`,
      lastmod: itinerary.updated_at ? itinerary.updated_at.split('T')[0] : currentDate,
      changefreq: 'monthly',
      priority: '0.7',
    }));

  if (urls.length === 0) {
    urls.push({ loc: `${baseUrl}/itineraries`, lastmod: currentDate, changefreq: 'weekly', priority: '0.7' });
  }

  const written = writeSitemap('sitemap-itineraries.xml', urls, 'itineraries');
  console.log(`✅ Itineraries sitemap generated: ${written} URLs`);
  return written;
}

/*
 * TWO FAMILIES DELIBERATELY EXCLUDED (WEB-SEO-035 AC3 and AC4).
 *
 * /best-of/:category (voting_categories). BestOfCategory.tsx has a Helmet
 * title and description and NO RouteCanonical, so every category page would be
 * submitted with the SPA fallback's canonical - which is what WEB-SEO-006
 * describes as every page declaring itself a duplicate of the homepage.
 * Submitting them in that state makes the problem measurable rather than
 * fixing it. Add RouteCanonical and a schema first, then a generator.
 *
 * /neighborhoods/:neighborhood. Excluded by AC4 until WEB-SEO-036 gives those
 * pages data - they are currently mock arrays, already prerendered and already
 * sitemapped, which is the opposite problem.
 */

async function generateArticlesSitemap(): Promise<GeneratorOutcome> {
  console.log('📰 Generating articles sitemap...');

  const { data: articles, error } = await supabase
    .from('articles')
    .select('id, slug, updated_at, created_at')
    .order('created_at', { ascending: false })
    .order('id');

  if (error) {
    console.error('❌ Error fetching articles:', error);
    return null;
  }

  const urls = articles.map(article => ({
    loc: `${baseUrl}/articles/${article.slug || article.id}`,
    lastmod: article.updated_at ? article.updated_at.split('T')[0] : currentDate,
    changefreq: 'weekly',
    priority: '0.8'
  }));

  if (urls.length === 0) {
    urls.push({ loc: `${baseUrl}/articles`, lastmod: currentDate, changefreq: 'weekly', priority: '0.8' });
  }

  const written = writeSitemap('sitemap-articles.xml', urls, 'articles');
  console.log(`✅ Articles sitemap generated: ${written} URLs`);
  return written;
}

/**
 * pSEO paths with measured Search Console impressions (SEO-029), committed by
 * scripts/generate-pseo-demand-routes.mjs because the build host cannot read
 * gsc_page_performance. Missing or unreadable is loud, not fatal: the sitemap
 * falls back to the shippable set alone, which is what it was before.
 */
function readPseoDemandRoutes(): string[] {
  const file = join(process.cwd(), 'scripts', 'pseo-demand-routes.json');
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { routes?: Record<string, unknown> };
    const routes = Object.keys(parsed.routes ?? {}).filter((p) => /^(\/[a-z0-9-]+){1,2}$/.test(p));
    if (routes.length === 0) throw new Error('no routes in the file');
    return routes.sort();
  } catch (error) {
    console.warn(
      `⚠️ scripts/pseo-demand-routes.json unusable (${(error as Error).message}). pSEO pages with ` +
        'impressions outside the shippable set will be left out of sitemap-pseo.xml and keep serving the homepage.'
    );
    return [];
  }
}

/** SEO-041: the noindex pSEO pages the prerender renders but the sitemap omits. */
function writePseoNoindexRoutes(routes: string[]): void {
  const file = join(process.cwd(), PSEO_NOINDEX_ROUTES_FILE);
  try {
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ generatedAt: new Date().toISOString(), routes: [...routes].sort() }, null, 2)}
`);
  } catch (error) {
    // Not fatal: without it these pages fall back to the shell for non-JS
    // crawlers, which is where they were before. Say so rather than hide it.
    rmSync(file, { force: true });
    console.warn(`⚠️ could not write ${PSEO_NOINDEX_ROUTES_FILE}: ${(error as Error).message}`);
  }
}

/**
 * SEO-064: published pSEO pages that canonical another page (the duplicates
 * src/pseo/duplicateRule.ts holds at noindex), for check-prerender-head.mjs.
 */
function writePseoCanonicalElsewhere(routes: Record<string, string>): void {
  const file = join(process.cwd(), PSEO_CANONICAL_ELSEWHERE_FILE);
  try {
    mkdirSync(join(file, '..'), { recursive: true });
    const sorted = Object.fromEntries(Object.entries(routes).sort(([a], [b]) => a.localeCompare(b)));
    writeFileSync(file, `${JSON.stringify({ generatedAt: new Date().toISOString(), routes: sorted }, null, 2)}
`);
  } catch (error) {
    rmSync(file, { force: true });
    console.warn(`could not write ${PSEO_CANONICAL_ELSEWHERE_FILE}: ${(error as Error).message}`);
  }
}

/**
 * pSEO pages (WEB-SEO-013).
 *
 * src/pseo/ contains a complete programmatic-SEO system — taxonomy, ten page
 * types, a generation pipeline, two edge functions and live routes — and until
 * now no sitemap referenced a single page it produced, so nothing it generated
 * was discoverable except by typing the URL.
 *
 * `slug` in pseo_pages is the FULL pathname with a leading slash (see
 * fetchPseoPage in src/pseo/hooks/usePseoPage.ts), which is why it is
 * concatenated directly rather than prefixed with a route.
 */
async function generatePseoSitemap(): Promise<GeneratorOutcome> {
  console.log('🧩 Generating pSEO sitemap...');

  const target = join(process.cwd(), 'public', 'sitemap-pseo.xml');
  // SEO-041: last run's noindex list must not outlive a run that could not
  // measure this one. Rewritten below only when the coverage rule was measured.
  rmSync(join(process.cwd(), PSEO_NOINDEX_ROUTES_FILE), { force: true });
  rmSync(join(process.cwd(), PSEO_CANONICAL_ELSEWHERE_FILE), { force: true });

  // IT SOURCES THE SHIPPABLE SET, NOT is_published.
  //
  // This used to select every published row above a 0.6 quality_score, capped
  // at 300, and the comment here said the inventory gate belonged where pages
  // are published because "the sitemap step cannot re-count live inventory per
  // page without N queries". The N queries turned out to cost 19 seconds for
  // 244 pages, which is nothing against a two-minute build, and the gate never
  // arrived at the publish step - so the 244 URLs shipped.
  //
  // Measured 2026-08-27: of those 244, 123 clear AC5's inventory floor and 101
  // of THOSE render a listing identical to another passing page's. Submitting
  // them is the doorway pattern by the ordinary definition, several URLs
  // rendering the same content to catch different queries, and a sitemap is a
  // stronger signal to Google than leaving a page merely reachable.
  //
  // quality_score is gone from the selection rather than kept alongside. It
  // scores the generated PROSE; the floor counts the ENTITIES the page lists.
  // A page can be well-written about nothing, and that is the failure mode here.
  //
  // The 300-URL cap is gone with it. It was capping a number that does not
  // exist - the shippable set is 22 - and AC6's batching now has room to raise
  // real pages into it rather than to hold back duplicates.
  let shippable: Awaited<ReturnType<typeof computePseoShippable>>;
  try {
    shippable = await computePseoShippable({
      base: SUPABASE_URL,
      key: SUPABASE_KEY,
      now: new Date(),
    });
  } catch (error) {
    console.error('❌ Error computing the shippable pSEO set:', error);
    // Same reasoning as the guides generator: never leave a stale file behind,
    // because that looks like success. Write nothing-but-valid instead.
    writeSitemap(
      'sitemap-pseo.xml',
      [{ loc: `${baseUrl}/things-to-do`, lastmod: currentDate, changefreq: 'weekly', priority: '0.6' }],
      'pseo',
    );
    console.warn('⚠️ pSEO sitemap fell back to the hub URL only.');
    return 'fallback';
  }

  // A PAGE WHOSE QUERY FAILED READS AS rendered 0, which is indistinguishable
  // from a page with no inventory - so a transient network fault would silently
  // shrink the sitemap and look exactly like a clean run. Keep the last good
  // file instead. This is not the stale-file case the fallback above guards
  // against: there the measurement is absent, here it is known to be partial.
  if (shippable.errors > 0) {
    console.warn(
      `⚠️ ${shippable.errors} pSEO listing quer${shippable.errors === 1 ? 'y' : 'ies'} failed, so the shippable set is understated. ` +
        'Keeping the existing sitemap-pseo.xml rather than publishing a shrunken one.'
    );
    return 'kept';
  }

  const published = shippable.results.length;
  const bySlug = new Map(shippable.pages.map((p: { slug: string }) => [p.slug, p]));
  const excluded = published - shippable.canonical.length;

  // Never truncate silently — a filtered sitemap that reports only its own size
  // reads as full coverage.
  if (excluded > 0) {
    console.warn(
      `⚠️ ${excluded} published pSEO page(s) outside the shippable set: below AC5's inventory floor, ` +
        `or a duplicate of another URL's listing (${shippable.shadowed.length} duplicates). ` +
        'Run `npm run check-pseo-inventory` for the per-page verdict.'
    );
  }

  if (shippable.temporalOnlyByClaim.length > 0) {
    console.warn(
      `⚠️ ${shippable.temporalOnlyByClaim.length} listing(s) are submitted under a SEASONAL url because their ` +
        'evergreen one is claimed by an entity-detail route (e.g. /asian/fall, because /restaurants/asian ' +
        'resolves to RestaurantDetails). WEB-SEO-013 AC7 - decide who owns /<content-type>/<category>.'
    );
  }

  // SEO-029: plus every published page Search Console has already shown to
  // searchers. Measured 2026-09-30 as Googlebot, 74 of 87 such URLs returned
  // the homepage's title and H1: each had a published row, none was in this
  // sitemap, so the prerender never reached it and Cloudflare served the SPA
  // fallback (the prerendered homepage). Keeping an indexed, ranking page out of
  // the sitemap does not un-index it; it only keeps it broken. The doorway
  // filter above still governs every page nobody has found yet.
  const demandRoutes = readPseoDemandRoutes();
  const demandAdded = demandRoutes.filter((slug) => bySlug.has(slug) && !shippable.canonical.includes(slug));
  const demandUnpublished = demandRoutes.filter((slug) => !bySlug.has(slug));
  if (demandUnpublished.length > 0) {
    console.warn(
      `⚠️ ${demandUnpublished.length} pSEO path(s) with measured impressions have no published row, so they ` +
        `are not submitted and will 404: ${demandUnpublished.slice(0, 10).join(', ')}`
    );
  }
  // SEO-041: the coverage rule for cuisine x suburb pages. It ADDS the
  // indexable ones (5+ places, distinct listing, copy written from the rows)
  // whether or not Search Console has seen them yet, and it REMOVES the noindex and under-floor ones even
  // when they carry impressions: a page telling crawlers noindex must not be
  // submitted, and submitting it is the contradiction Search Console reports as
  // "Submitted URL marked noindex". The rule is narrow on purpose (suburbs x
  // restaurant cuisines, counted live), which is what keeps this addition from
  // reopening the doorway question the shippable filter answered: every page it
  // admits lists at least five real places that no other admitted page lists
  // in the same combination. See src/pseo/coverageRule.ts.
  //
  // A coverage failure keeps the last good file, for the same reason a failed
  // listing query does above: falling back to the old selection would submit
  // the noindex pages.
  let coverage: Awaited<ReturnType<typeof computePseoCoverage>>;
  try {
    coverage = await computePseoCoverage({ base: SUPABASE_URL as string, key: SUPABASE_KEY as string });
  } catch (error) {
    console.warn(
      `⚠️ pSEO coverage rule could not be measured (${(error as Error).message}). Keeping the existing ` +
        'sitemap-pseo.xml rather than submitting pages the rule may hold out.'
    );
    return 'kept';
  }
  // Only data-built pages are added on the rule's say-so; see `submittable`.
  const coverageAdded = coverage.submittable.filter(
    (slug) => bySlug.has(slug) && !shippable.canonical.includes(slug) && !demandAdded.includes(slug)
  );
  const selected = [...new Set([...shippable.canonical, ...demandAdded, ...coverageAdded])];
  const heldOut = selected.filter((slug) => coverage.keepOutOfSitemap.has(slug));
  if (coverage.violations.length > 0) {
    console.warn(
      `⚠️ ${coverage.violations.length} published pSEO page(s) break the SEO-041 coverage rule; ` +
        'run `npm run check-pseo-coverage`. They are held out of the sitemap meanwhile.'
    );
  }
  if (heldOut.length > 0) {
    console.log(`🧩 pSEO coverage rule held out ${heldOut.length} page(s): ${heldOut.join(', ')}`);
  }

  // The noindex pages are still prerendered, so a crawler that does not run
  // JavaScript reads their own title and the noindex, not the homepage shell
  // Cloudflare would otherwise serve (SEO-029). scripts/prerender.mjs reads
  // this file; it is written fresh on every run and is not committed.
  writePseoNoindexRoutes(coverage.noindexPublished);
  writePseoCanonicalElsewhere(coverage.canonicalElsewhere);

  console.log(
    `🧩 pSEO sitemap: ${shippable.canonical.length} shippable + ${demandAdded.length} published with measured impressions ` +
      `(scripts/pseo-demand-routes.json) + ${coverageAdded.length} indexable under the coverage rule, ` +
      `less ${heldOut.length} held out`
  );

  const urls = selected.filter((slug) => !coverage.keepOutOfSitemap.has(slug)).map((slug: string) => {
    const page = bySlug.get(slug) as { updated_at?: string; published_at?: string } | undefined;
    return {
      loc: `${baseUrl}${slug.startsWith('/') ? slug : `/${slug}`}`,
      lastmod: (page?.updated_at || page?.published_at || currentDate).split('T')[0],
      changefreq: 'weekly',
      priority: '0.6'
    };
  });

  if (urls.length === 0) {
    urls.push({ loc: `${baseUrl}/things-to-do`, lastmod: currentDate, changefreq: 'weekly', priority: '0.6' });
  }

  const written = writeSitemap('sitemap-pseo.xml', urls, 'pseo');
  console.log(`✅ pSEO sitemap generated: ${written} URLs (of ${published} published)`);
  return written;
}

/**
 * Best-Of voting categories (WEB-SEO-035 AC3).
 *
 * HELD OUT OF THE FIRST PASS ON PURPOSE, and this is what changed. AC3 says to
 * include a family only once its detail page carries SEO metadata and schema.
 * BestOfCategory.tsx had a Helmet title and description and NO CANONICAL AT
 * ALL, so every category page would have been submitted carrying the SPA
 * shell's canonical - each one declaring itself a duplicate of the home page,
 * which is precisely the WEB-SEO-006 failure. It now renders RouteCanonical
 * and an ItemList of the ranked winners, so it is submittable.
 *
 * GATED ON is_active, matching useVotingCategories. An inactive category still
 * has a row and a slug; the hub does not link it and submitting it would point
 * a crawler at a page the site does not consider live.
 *
 * `slug` is the COLUMN, as useCategoryResults resolves with .eq('slug', slug).
 * voting_categories has no updated_at, so lastmod is created_at - the same
 * decision the trails generator documents.
 */
async function generateVotingCategoriesSitemap(): Promise<GeneratorOutcome> {
  console.log('\ud83c\udfc6 Generating Best-Of categories sitemap...');

  const { data: categories, error } = await supabase
    .from('voting_categories')
    .select('id, slug, created_at')
    .eq('is_active', true)
    .not('slug', 'is', null)
    .order('created_at', { ascending: false })
    .order('id');

  if (error) {
    console.error('\u274c Error fetching voting categories:', error);
    return null;
  }

  const urls = (categories ?? [])
    .filter((category) => !!category.slug)
    .map((category) => ({
      loc: `${baseUrl}/best-of/${category.slug}`,
      lastmod: category.created_at ? category.created_at.split('T')[0] : currentDate,
      changefreq: 'weekly',
      priority: '0.6',
    }));

  if (urls.length === 0) {
    urls.push({ loc: `${baseUrl}/best-of`, lastmod: currentDate, changefreq: 'weekly', priority: '0.7' });
  }

  const written = writeSitemap('sitemap-best-of.xml', urls, 'voting categories');
  console.log(`\u2705 Best-Of categories sitemap generated: ${written} URLs`);
  return written;
}

/**
 * SEO-043: /events/series/<slug>, one per annual event in EVENT_SERIES.
 *
 * A series is submitted only when at least one row belongs to it, because the
 * page noindexes itself with nothing on file. Hidden and archived rows count:
 * a past edition is what the page lists. Merged duplicates do not, and nor
 * does a row a moderator hid (hidden on or before its own date; the stale
 * sweep only hides rows already past - see src/lib/eventSeriesView.ts).
 * lastmod is the newest member row's updated_at.
 *
 * Every URL here is prerendered in prerender.mjs's unbudgeted pass, so a
 * series page that does not render as itself fails the build.
 */
async function generateEventSeriesSitemap(): Promise<GeneratorOutcome> {
  console.log('Generating event series sitemap...');

  const { data: rows, error } = await supabase
    .from('events')
    .select('title, venue, location, date, updated_at, is_hidden, hidden_at, archived_at')
    .neq('is_merged', true)
    .or(allSeriesTitlePatterns().join(','))
    .order('id')
    .limit(2000);

  if (error) {
    console.error('Error fetching event series rows:', error);
    return null;
  }

  const lastmodBySlug = new Map<string, string>();
  for (const row of rows ?? []) {
    const def = seriesForEvent(row);
    if (!def) continue;
    // Within a day of the start counts as the event's own day; the sweep's
    // cutoff is days later, so this cannot mistake it for a moderator.
    if (row.is_hidden && (!row.hidden_at || Date.parse(row.hidden_at) < Date.parse(row.date) + 86_400_000)) continue;
    const stamp = row.updated_at ? row.updated_at.split('T')[0] : currentDate;
    const held = lastmodBySlug.get(def.slug);
    if (!held || stamp > held) lastmodBySlug.set(def.slug, stamp);
  }

  const urls = EVENT_SERIES.filter((def) => lastmodBySlug.has(def.slug)).map((def) => ({
    loc: `${baseUrl}${seriesPath(def)}`,
    lastmod: lastmodBySlug.get(def.slug),
    changefreq: 'weekly',
    priority: '0.7',
  }));

  const missing = EVENT_SERIES.filter((def) => !lastmodBySlug.has(def.slug)).map((def) => def.slug);
  if (missing.length) {
    console.warn(`Event series with no rows, left out of the sitemap: ${missing.join(', ')}`);
  }

  // /events is already in sitemap-static.xml, so it cannot stand in here (a URL
  // in two sitemaps fails check-sitemap-duplicates). Keep the committed file.
  if (urls.length === 0) {
    console.error('No event series has a row; keeping the existing sitemap-event-series.xml.');
    return 'kept';
  }

  const written = writeSitemap('sitemap-event-series.xml', urls, 'event series');
  console.log(`Event series sitemap generated: ${written} URLs`);
  return written;
}

async function generateGuidesSitemap(): Promise<GeneratorOutcome> {
  console.log('📖 Generating guides sitemap...');

  // WEB-SEO-003: this queried `public.guides`, which does not exist (42P01).
  // Every run logged the error and returned null BEFORE writing, so the
  // committed public/sitemap-guides.xml survived untouched from the day it was
  // added and has been handed to Google ever since as if it were current.
  //
  // The real table is `seasonal_guides`, which is what /guides/:slug reads via
  // useSeasonalGuide (App.tsx:471 -> SeasonalGuide.tsx). Only published rows
  // belong in a sitemap.
  const { data: guides, error } = await supabase
    .from('seasonal_guides')
    .select('id, slug, title, updated_at, is_published')
    .eq('is_published', true)
    .order('title')
    .order('id');

  if (error) {
    console.error('❌ Error fetching guides:', error);
    // Do NOT return early. Returning before the write is what let a stale file
    // ship silently for months — the worst of the available options, because it
    // looks like success. Write a valid sitemap containing just the hub so the
    // output always reflects this run.
    writeSitemap(
      'sitemap-guides.xml',
      [{ loc: `${baseUrl}/guides`, lastmod: currentDate, changefreq: 'monthly', priority: '0.7' }],
      'guides',
    );
    console.warn('⚠️ Guides sitemap fell back to the hub URL only — stale entries have been cleared.');
    return 'fallback';
  }

  // The /guides hub goes in FIRST, always. It was only being added on the
  // empty and error paths, so the moment a single published guide existed the
  // hub dropped out of the sitemap — and the hub is the one URL here that is
  // actually prerendered (it is in PRERENDER_ROUTES; /guides/:slug is not).
  // Measured 2026-08-11: /guides returns its own 106 KB document with the title
  // "Des Moines Local Guides", while every /guides/:slug returns the same
  // 173,953-byte prerendered HOMEPAGE to a JS-less crawler. So the generator
  // was submitting only the URLs that serve homepage content and omitting the
  // one that serves its own. WEB-SEO-003.
  const urls = [
    { loc: `${baseUrl}/guides`, lastmod: currentDate, changefreq: 'monthly', priority: '0.8' },
    ...(guides ?? []).map(guide => ({
      loc: `${baseUrl}/guides/${guide.slug || guide.id}`,
      lastmod: guide.updated_at ? guide.updated_at.split('T')[0] : currentDate,
      changefreq: 'monthly',
      priority: '0.7'
    })),
  ];

  const written = writeSitemap('sitemap-guides.xml', urls, 'guides');
  console.log(`✅ Guides sitemap generated: ${written} URLs`);
  return written;
}

async function main(): Promise<void> {
  console.log('🚀 Starting dynamic sitemap generation...\n');
  console.log(`📅 Date: ${currentDate}`);
  console.log(`🌐 Base URL: ${baseUrl}\n`);

  try {
    const generators: Array<[string, () => Promise<GeneratorOutcome>]> = [
      ['events', generateEventsSitemap],
      ['restaurants', generateRestaurantsSitemap],
      ['attractions', generateAttractionsSitemap],
      ['playgrounds', generatePlaygroundsSitemap],
      ['articles', generateArticlesSitemap],
      ['hotels', generateHotelsSitemap],
      ['venues', generateVenuesSitemap],
      ['trails', generateTrailsSitemap],
      ['teams', generateTeamsSitemap],
      ['itineraries', generateItinerariesSitemap],
      ['best-of', generateVotingCategoriesSitemap],
      ['guides', generateGuidesSitemap],
      ['event-series', generateEventSeriesSitemap],
      ['pseo', generatePseoSitemap],
    ];
    const results = await Promise.all(generators.map(([, run]) => run()));

    // WEB-SEO-075: A GENERATOR THAT WROTE NOTHING FAILS THE BUILD. Its file on
    // disk is the committed one, and a passing build would put that stale file
    // in dist/, submit it, and prerender every URL in it. Cloudflare Pages keeps
    // serving the previous deployment when the build fails, and that deployment
    // was built from data that was current when it ran, so failing beats
    // shipping. The index is not written either: it describes files this run
    // produced.
    const failed = generators.filter((_, i) => results[i] === null).map(([name]) => name);
    if (failed.length > 0) {
      console.error(
        `\n❌ ${failed.length} sitemap generator(s) failed and wrote nothing: ${failed.join(', ')}. ` +
          'Refusing to build with the committed copies of those files (WEB-SEO-075).'
      );
      process.exit(1);
    }
    const fallback = generators.filter((_, i) => results[i] === 'fallback').map(([name]) => name);
    if (fallback.length > 0) {
      console.warn(`⚠️ Query failed, hub-only sitemap written instead: ${fallback.join(', ')}`);
    }
    const kept = generators.filter((_, i) => results[i] === 'kept').map(([name]) => name);
    if (kept.length > 0) {
      console.warn(`⚠️ Existing file deliberately kept (reason logged above): ${kept.join(', ')}`);
    }

    const totalUrls = results.filter((r): r is number => typeof r === 'number').reduce((sum, count) => sum + count, 0);

    // THE INDEX'S lastmod IS EACH CHILD'S OWN, NOT TODAY'S (WEB-SEO-038 AC3).
    //
    // Every child used to be stamped with currentDate on every build, so the
    // index told a crawler that all thirteen sitemaps had changed every day -
    // including sitemap-static.xml, which is a committed file that changes a
    // few times a year. A lastmod that is always "now" carries no signal, and
    // Google's own guidance is that it will stop trusting the value rather
    // than re-crawl on it.
    //
    // Read back off the files just written rather than threaded through
    // thirteen generator return types: the index is describing those files, so
    // deriving its stamps from them is both the smallest change and the one
    // that cannot disagree with what shipped.
    //
    // A CHILD WHOSE FILE IS ABSENT IS LEFT OUT (WEB-SEO-075 AC2). It used to be
    // listed with today's date, and an absent .xml falls through the asset
    // bypass in functions/_middleware.ts to the SPA fallback, so the index
    // pointed crawlers at an HTML page. Six children (hotels, venues, trails,
    // teams, best-of, itineraries) are not committed, so a checkout where one
    // of them was not written has no file for it.
    const CHILD_SITEMAPS = [
      'sitemap-static.xml',
      'sitemap-events.xml',
      'sitemap-restaurants.xml',
      'sitemap-attractions.xml',
      'sitemap-playgrounds.xml',
      'sitemap-articles.xml',
      'sitemap-hotels.xml',
      'sitemap-venues.xml',
      'sitemap-trails.xml',
      'sitemap-teams.xml',
      'sitemap-best-of.xml',
      'sitemap-itineraries.xml',
      'sitemap-guides.xml',
      'sitemap-event-series.xml',
      'sitemap-pseo.xml',
    ];
    const presentChildren = CHILD_SITEMAPS.filter((file) => existsSync(join(process.cwd(), 'public', file)));
    const absent = CHILD_SITEMAPS.filter((file) => !presentChildren.includes(file));
    if (absent.length > 0) {
      console.warn(`⚠️ Left out of sitemap.xml because the file does not exist: ${absent.join(', ')}`);
    }

    const sitemapIndexPath = join(process.cwd(), 'public', 'sitemap.xml');
    const sitemapIndex = `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${presentChildren.map((file) => `  <sitemap>
    <loc>${baseUrl}/${file}</loc>
    <lastmod>${childLastmod(join(process.cwd(), 'public', file), currentDate)}</lastmod>
  </sitemap>`).join('\n')}
</sitemapindex>`;
    writeFileSync(sitemapIndexPath, sitemapIndex);

    console.log('\n' + '='.repeat(50));
    console.log('✨ Dynamic sitemap generation complete!');
    console.log(`📊 Total URLs generated: ${totalUrls}`);
    console.log('='.repeat(50));
  } catch (error) {
    console.error('❌ Error generating sitemaps:', error);
    process.exit(1);
  }
}

main();
