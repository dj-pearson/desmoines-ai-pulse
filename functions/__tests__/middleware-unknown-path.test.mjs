/**
 * WEB-SEO-076: the homepage shell at a path no page owns is a 404, not a 200.
 *
 *   npx tsx functions/__tests__/middleware-unknown-path.test.mjs
 *
 * Every path that missed the entity resolver, the prerender and the static
 * page table ended at withSelfCanonical: status 200, canonical at the
 * requested URL, homepage title and body, no noindex. So /festivals/anything,
 * /zzz and any mistyped inbound link were indexable homepage copies for every
 * crawler that runs no JavaScript. unknownPathPlan decides the answer;
 * onRequest turns "missing" into the same 404 + noindex shell a dead entity
 * slug gets. HTMLRewriter does not exist here, so the plan is what is tested,
 * against a fake PostgREST for the published-row lookup.
 *
 * The second half holds src/lib/appRoutes.ts to src/App.tsx in both
 * directions: a route added to App.tsx and not to the list would start
 * answering 404 to crawlers, which is the failure to guard against.
 */
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const { unknownPathPlan, publishedPseoPageExists } = await import('../_middleware.ts');
const { APP_ROUTE_PATTERNS, PSEO_ROUTE_PATTERNS, matchesAppRoute } = await import('../../src/lib/appRoutes.ts');

let bad = 0;
const ck = (name, cond, detail = '') => {
  console.log((cond ? '  ok    ' : '  FAIL  ') + name + (cond || detail === '' ? '' : `  -> ${JSON.stringify(detail)}`));
  if (!cond) bad++;
};

const SB = 'https://proj.supabase.co';
const realFetch = globalThis.fetch;
const calls = [];
/** published: the slugs with a published row; status: force a PostgREST status. */
function fakePostgrest({ published = [], status = 200 } = {}) {
  calls.length = 0;
  globalThis.fetch = async (input) => {
    const pq = decodeURIComponent(String(input).slice(`${SB}/rest/v1/`.length));
    calls.push(pq);
    if (status !== 200) return new Response('{"message":"boom"}', { status });
    const slug = /slug=eq\.([^&]+)/.exec(pq)?.[1];
    const rows = published.includes(slug) && pq.includes('is_published=eq.true') ? [{ slug }] : [];
    return new Response(JSON.stringify(rows), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
}
const lookup = (p) => publishedPseoPageExists(SB, 'anon', p);

console.log('\nunknown paths\n');

fakePostgrest({ published: ['/festivals/ankeny'] });
let plan = await unknownPathPlan('/zzz', lookup);
ck('/zzz is a 404', plan.action === 'missing' && plan.status === 404, plan);
ck('a path PseoRoutePage rejects costs no database read', calls.length === 0, calls);

plan = await unknownPathPlan('/festivals/not-a-real-slug', lookup);
ck('/festivals/not-a-real-slug is a 404', plan.action === 'missing' && plan.status === 404, plan);

plan = await unknownPathPlan('/a/b/c', lookup);
ck('a three-segment path no route owns is a 404', plan.action === 'missing', plan);

plan = await unknownPathPlan('/things-to-do/no-such-page', lookup);
ck('a curated-prefix path with no published row is a 404', plan.action === 'missing', plan);
ck('it was looked up by its full path, published rows only', calls.some((c) => c.includes('slug=eq./things-to-do/no-such-page') && c.includes('is_published=eq.true')), calls);

plan = await unknownPathPlan('/festivals/ankeny', lookup);
ck('a published pSEO URL that missed the prerender keeps its 200', plan.action === 'pass', plan);

plan = await unknownPathPlan('/festivals/downtown', lookup);
ck('a taxonomy-valid pair with no published row is a 404', plan.action === 'missing', plan);

fakePostgrest({ status: 500 });
plan = await unknownPathPlan('/festivals/ankeny', lookup);
ck('a failed read is not a miss: 200, uncached', plan.action === 'unavailable' && plan.status === 200 && plan.cacheControl === 'no-store', plan);

plan = await unknownPathPlan('/festivals/ankeny', null);
ck('with no credentials a taxonomy-valid path keeps its 200', plan.action === 'pass', plan);
plan = await unknownPathPlan('/zzz', null);
ck('with no credentials an impossible path is still a 404', plan.action === 'missing', plan);

console.log('\nreal pages are untouched\n');

fakePostgrest();
const REAL = [
  '/trip-planner', '/events/this-weekend', '/events/some-event-2026-12-01', '/guides/winter-in-des-moines',
  '/music/venues/wells-fargo-arena', '/outdoors/high-trestle-trail', '/campaigns/abc/analytics',
  '/business/claim/restaurant/123', '/admin/articles/edit/9', '/Events/Today', '/things-to-do',
];
for (const p of REAL) {
  plan = await unknownPathPlan(p, lookup);
  ck(`${p} passes`, plan.action === 'pass', plan);
}
ck('no explicit route triggered a lookup', calls.length === 0, calls);

console.log('\nsrc/lib/appRoutes.ts agrees with src/App.tsx\n');

const here = dirname(fileURLToPath(import.meta.url));
const app = readFileSync(resolve(here, '..', '..', 'src', 'App.tsx'), 'utf8');
const routes = [...app.matchAll(/<Route\s+path="([^"]+)"\s+element=\{\s*<(\w+)/g)].map((m) => ({ path: m[1], element: m[2] }));
const pathAttrs = [...app.matchAll(/\bpath="([^"]+)"/g)].length;
ck('every path= in App.tsx was read with its element (the parser is not blind)', routes.length > 100 && routes.length === pathAttrs, { routes: routes.length, pathAttrs });

const explicit = new Set(routes.filter((r) => r.path !== '*' && r.element !== 'PseoRoutePage').map((r) => r.path));
const pseo = new Set(routes.filter((r) => r.element === 'PseoRoutePage').map((r) => r.path));
const listed = new Set(APP_ROUTE_PATTERNS);
const missingFromList = [...explicit].filter((p) => !listed.has(p));
const notInApp = [...listed].filter((p) => !explicit.has(p));
ck('every explicit App.tsx route is in APP_ROUTE_PATTERNS', missingFromList.length === 0, missingFromList);
ck('every APP_ROUTE_PATTERNS entry is an explicit App.tsx route', notInApp.length === 0, notInApp);
ck(
  'PSEO_ROUTE_PATTERNS is exactly the routes App.tsx gives PseoRoutePage',
  pseo.size === PSEO_ROUTE_PATTERNS.length && PSEO_ROUTE_PATTERNS.every((p) => pseo.has(p)),
  { app: [...pseo], listed: PSEO_ROUTE_PATTERNS },
);
// Counter-assertion: the matcher is not "anything".
ck('matchesAppRoute rejects a catch-all-only path', !matchesAppRoute('/festivals/ankeny') && !matchesAppRoute('/zzz'));
ck('matchesAppRoute accepts "/" and a parameterised route', matchesAppRoute('/') && matchesAppRoute('/stay/near/the-fieldhouse'));

globalThis.fetch = realFetch;
console.log(`\n${bad} failure(s)`);
process.exit(bad ? 1 : 0);
