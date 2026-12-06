/**
 * WEB-SEO-076, slice 2: a dead slug under a slug-read App.tsx route is a 404.
 *
 *   npx tsx functions/__tests__/middleware-param-route.test.mjs
 *
 * matchesAppRoute passes any slug under /guides/:slug, /music/venues/:slug,
 * /outdoors/:slug, /sports/:slug, /itineraries/:slug, /stay/near/:slug and
 * /best-of/:category, so the homepage shell
 * at /guides/no-such-guide answered 200 with a self-canonical while the page
 * rendered "not found". paramRoutePlan reads the page's row the way its hook
 * does and answers 404 on a miss. HTMLRewriter does not exist here, so the plan
 * is what is tested, against a fake PostgREST.
 *
 * /events/series/:slug and /neighborhoods/:neighborhood resolve against a list
 * in src/lib, so the edge asks the same list and makes no read.
 *
 * The last block holds PARAM_ROUTES to App.tsx (each is an explicit route) and
 * to the page hooks (same table, same is_published filter), so the edge cannot
 * 404 a row the page would show, or 200 one it would not.
 */
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const { paramRoutePlan, paramRouteLookup, paramRouteRowExists, unknownPathPlan, PARAM_ROUTES, STATIC_PARAM_ROUTES, staticParamRouteKnown } =
  await import('../_middleware.ts');
const { EVENT_SERIES } = await import('../../src/lib/eventSeries.ts');
const { NEIGHBORHOODS } = await import('../../src/lib/neighborhoods.ts');
const { APP_ROUTE_PATTERNS } = await import('../../src/lib/appRoutes.ts');

let bad = 0;
const ck = (name, cond, detail = '') => {
  console.log((cond ? '  ok    ' : '  FAIL  ') + name + (cond || detail === '' ? '' : `  -> ${JSON.stringify(detail)}`));
  if (!cond) bad++;
};

const SB = 'https://proj.supabase.co';
const realFetch = globalThis.fetch;
const calls = [];
/**
 * rows: { table: [{ slug, is_published, is_active }] }. Applies slug=eq and
 * any <col>=eq.true the way PostgREST would; status forces a failure.
 */
function fakePostgrest({ rows = {}, status = 200 } = {}) {
  calls.length = 0;
  globalThis.fetch = async (input) => {
    const raw = String(input).slice(`${SB}/rest/v1/`.length);
    calls.push(raw);
    if (status !== 200) return new Response('{"message":"boom"}', { status });
    const [table, query] = raw.split('?');
    const params = new URLSearchParams(query);
    const slug = (params.get('slug') || '').replace(/^eq\./, '');
    const flags = [...params.entries()].filter(([k, v]) => k !== 'slug' && v === 'eq.true').map(([k]) => k);
    const out = (rows[table] || []).filter((r) => r.slug === slug && flags.every((k) => r[k] === true));
    return new Response(JSON.stringify(out.map((r) => ({ slug: r.slug }))), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
}
const exists = (l) => paramRouteRowExists(SB, 'anon', l);

const DB = {
  seasonal_guides: [
    { slug: 'winter-in-des-moines', is_published: true },
    { slug: 'draft-guide', is_published: false },
  ],
  venues: [{ slug: 'wells-fargo-arena' }],
  trails: [{ slug: 'high-trestle-trail' }],
  teams: [{ slug: 'iowa-cubs' }],
  curated_itineraries: [
    { slug: 'family-weekend', is_published: true },
    { slug: 'unpublished-trip', is_published: false },
  ],
  voting_categories: [
    { slug: 'best-tacos', is_active: true },
    { slug: 'retired-category', is_active: false },
  ],
};

console.log('\ndead slugs are a 404\n');

fakePostgrest({ rows: DB });
for (const p of [
  '/guides/no-such-guide',
  '/music/venues/no-such-venue',
  '/outdoors/no-such-trail',
  '/sports/no-such-team',
  '/itineraries/no-such-trip',
  '/stay/near/no-such-venue',
  '/best-of/no-such-category',
]) {
  const plan = await paramRoutePlan(p, exists);
  ck(`${p} is a 404`, plan.action === 'missing' && plan.status === 404 && plan.cacheControl === 'public, max-age=300', plan);
}

let plan = await paramRoutePlan('/guides/draft-guide', exists);
ck('an unpublished guide is a 404 (the hook filters is_published)', plan.action === 'missing', plan);
plan = await paramRoutePlan('/itineraries/unpublished-trip', exists);
ck('an unpublished itinerary is a 404', plan.action === 'missing', plan);
plan = await paramRoutePlan('/best-of/retired-category', exists);
ck('an inactive best-of category is a 404 (the hook filters is_active)', plan.action === 'missing', plan);

console.log('\nreal rows keep their 200\n');

for (const p of [
  '/guides/winter-in-des-moines',
  '/music/venues/wells-fargo-arena',
  '/outdoors/high-trestle-trail',
  '/sports/iowa-cubs',
  '/itineraries/family-weekend',
  '/Guides/winter-in-des-moines',
  '/stay/near/wells-fargo-arena',
  '/best-of/best-tacos',
]) {
  plan = await paramRoutePlan(p, exists);
  ck(`${p} passes`, plan.action === 'pass', plan);
}

fakePostgrest({ rows: { venues: [{ slug: 'café bar' }] } });
plan = await paramRoutePlan('/music/venues/caf%C3%A9%20bar', exists);
ck('an escaped slug is decoded before the read, as useParams does', plan.action === 'pass', { plan, calls });

fakePostgrest({ rows: DB });
plan = await paramRoutePlan('/guides/%E0%A4%A', exists);
ck('a malformed escape is a 404 with no read', plan.action === 'missing' && calls.length === 0, { plan, calls });

console.log('\nlist-backed routes answer from the list, with no read\n');

const series = EVENT_SERIES[0].slug;
const guided = NEIGHBORHOODS.find((n) => n.guidePath);
const plain = NEIGHBORHOODS.find((n) => !n.guidePath);
fakePostgrest({ rows: DB });
for (const p of ['/events/series/no-such-series', '/neighborhoods/no-such-place', '/neighborhoods/%E0%A4%A']) {
  // A null reader too: the list needs no credentials.
  for (const reader of [exists, null]) {
    plan = await paramRoutePlan(p, reader);
    ck(`${p} is a 404 (${reader ? 'with' : 'without'} credentials)`, plan.action === 'missing' && plan.status === 404, plan);
  }
}
for (const p of [`/events/series/${series}`, `/neighborhoods/${plain.slug}`, `/neighborhoods/${guided.slug}`, `/Events/Series/${series}`]) {
  plan = await paramRoutePlan(p, exists);
  ck(`${p} passes`, plan.action === 'pass', plan);
}
plan = await paramRoutePlan(`/events/series/${series.toUpperCase()}`, exists);
ck('a series slug in the wrong case is a 404, as getEventSeries is exact', plan.action === 'missing', plan);
ck('the list-backed routes cost no read', calls.length === 0, calls);
ck('/events/series alone is not a list-backed route', staticParamRouteKnown('/events/series') === null);
ck('/events/some-event-2026-12-01 is not a list-backed route', staticParamRouteKnown('/events/some-event-2026-12-01') === null);
// Counter-assertion: the read-backed table check alone would pass these.
const unread = await paramRoutePlan('/events/series/no-such-series', null);
ck('the old resolver (no list, no credentials) is not what answers', paramRouteLookup('/events/series/no-such-series') === null && unread.action === 'missing', unread);

console.log('\nfailures and missing credentials are not misses\n');

fakePostgrest({ status: 500 });
plan = await paramRoutePlan('/guides/winter-in-des-moines', exists);
ck('a failed read is 200, uncached', plan.action === 'unavailable' && plan.status === 200 && plan.cacheControl === 'no-store', plan);
plan = await paramRoutePlan('/guides/no-such-guide', null);
ck('with no credentials a slug-read route passes', plan.action === 'pass', plan);

console.log('\nother paths are not this resolver\'s\n');

fakePostgrest({ rows: DB });
for (const p of ['/guides', '/music/venues', '/sports', '/guides/a/b', '/events/some-event-2026-12-01', '/stay/near', '/best-of', '/stay/near/x/y']) {
  plan = await paramRoutePlan(p, exists);
  ck(`${p} is not a slug-read route`, plan.action === 'pass' && paramRouteLookup(p) === null, plan);
}
ck('none of them cost a read', calls.length === 0, calls);

// Counter-assertion: before this slice, the only check on these paths was
// unknownPathPlan, and it passes every one. That is the bug being fixed.
const old = await unknownPathPlan('/guides/no-such-guide', async () => false);
ck('unknownPathPlan alone passes a dead /guides slug (the old behaviour)', old.action === 'pass', old);

console.log('\nPARAM_ROUTES agrees with App.tsx and the page hooks\n');

const listed = new Set(APP_ROUTE_PATTERNS);
const PARAM_NAME = { 'best-of': 'category', neighborhoods: 'neighborhood' };
for (const r of PARAM_ROUTES) {
  const pattern = `/${r.prefix.join('/')}/:${PARAM_NAME[r.prefix.join('/')] || 'slug'}`;
  ck(`${pattern} is an explicit App.tsx route`, listed.has(pattern));
}
for (const r of STATIC_PARAM_ROUTES) {
  const pattern = `/${r.prefix.join('/')}/:${PARAM_NAME[r.prefix.join('/')] || 'slug'}`;
  ck(`${pattern} is an explicit App.tsx route`, listed.has(pattern));
}
const pageSrc = (f) => readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'pages', f), 'utf8');
ck('EventSeriesPage resolves its slug with getEventSeries', pageSrc('EventSeriesPage.tsx').includes('getEventSeries(slug)'));
ck('NeighborhoodPage resolves its slug with findNeighborhood', pageSrc('NeighborhoodPage.tsx').includes('findNeighborhood(slug)'));

const here = dirname(fileURLToPath(import.meta.url));
const src = (f) => readFileSync(resolve(here, '..', '..', 'src', 'hooks', f), 'utf8');
// [file, hook, the variable the hook passes to .eq('slug', ...), filter column]
const HOOKS = {
  seasonal_guides: ['useSeasonalGuides.ts', 'useSeasonalGuide', 'slug', 'is_published'],
  venues: ['useVenues.ts', 'useVenue', 'slug', 'is_published'],
  trails: ['useTrails.ts', 'useTrail', 'slug', 'is_published'],
  teams: ['useTeams.ts', 'useTeam', 'slug', 'is_published'],
  curated_itineraries: ['useItineraries.ts', 'useItinerary', 'slug', 'is_published'],
  voting_categories: ['useVoting.ts', 'useCategoryResults', 'categorySlug', 'is_active'],
};
for (const r of PARAM_ROUTES) {
  const [file, fn, slugVar, flag] = HOOKS[r.table] || [];
  ck(`${r.table} has a page hook on record`, !!file);
  if (!file) continue;
  const text = src(file);
  const start = text.search(new RegExp(`export function ${fn}\\(`));
  const body = start >= 0 ? text.slice(start, text.indexOf('\n}\n', start)) : '';
  ck(`${fn} reads ${r.table} by slug`, body.includes(`.from('${r.table}')`) && body.includes(`.eq('slug', ${slugVar})`), fn);
  const hookFiltered = body.includes(`.eq('${flag}', true)`);
  ck(
    `${fn} and the edge agree on ${flag} (${hookFiltered ? 'filtered' : 'unfiltered'})`,
    hookFiltered === (r.filter === `${flag}=eq.true`),
    { hookFiltered, filter: r.filter },
  );
}

globalThis.fetch = realFetch;
console.log(`\n${bad} failure(s)`);
process.exit(bad ? 1 : 0);
