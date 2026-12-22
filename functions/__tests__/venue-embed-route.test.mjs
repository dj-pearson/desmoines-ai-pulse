/**
 * Offline checks for the venue widget, GET /embed/venue/<id> (LEAP-003).
 *
 *   npx tsx functions/__tests__/venue-embed-route.test.mjs
 *
 * It renders on other people's sites, so what matters: nothing in a row can
 * become markup, only this route may be framed, an unknown venue is an empty
 * 200, a failed read is neither cached nor shown as "no events", and a busy
 * page is served from the cache. fetch and the edge cache are stubbed.
 */
import { readFileSync } from 'node:fs';

const route = await import('../embed/venue/[id].ts');
const embed = await import('../../src/lib/venueEmbed.ts');
const { isHomepageShell } = await import('../_middleware.ts');

let bad = 0;
const ck = (n, c) => { console.log((c ? '  ok    ' : '  FAIL  ') + n); if (!c) bad++; };

const ID = '07ac8dc5-3092-497e-bdbf-fd0c4dbc2786';
const VENUE = { id: ID, name: 'Funny Bone Comedy Club', slug: 'funny-bone-comedy-club' };
const NOW = new Date('2026-06-10T17:00:00Z');
const row = (title, date, extra = {}) => ({ title, date, venue: VENUE.name, venue_id: ID, ...extra });
const render = (rows, theme = 'auto', venue = VENUE) => route.renderEmbed(venue, rows, theme, NOW);

console.log('paths and themes');
ck('a uuid path gives its id, lower-cased', embed.embedVenueIdFromPath(`/embed/venue/${ID.toUpperCase()}/`) === ID);
for (const p of ['/embed/venue/', '/embed/venue/val-air-ballroom', `/embed/venue/${ID}/x`, `/embed/${ID}`, `/embed/venue/${ID},id.eq.1`])
  ck(`refuses ${p}`, embed.embedVenueIdFromPath(p) === null);
ck('unknown theme is auto', embed.embedTheme('"><script>') === 'auto' && embed.embedTheme(null) === 'auto');

console.log('\nescaping');
const XSS = `<img src=x onerror="alert(1)">'</style><script>x</script>`;
const hostile = render([row(XSS, '2026-06-12T00:00:00Z')], 'light', { id: ID, name: XSS, slug: `"><b>` });
ck('no tag from a row or venue survives', !/<img|<script|<b>|onerror="/.test(hostile));
ck('exactly one style block, and it is ours', hostile.split('</style>').length === 2);
ck('the title still shows, escaped', hostile.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&#39;'));
const snippet = embed.venueEmbedSnippet(ID, `Joe's "Bar" <b>`, 'dark');
ck('the snippet escapes the venue name', snippet.includes('title="Upcoming events at Joe&#39;s &quot;Bar&quot; &lt;b&gt;"'));
ck('and points at the themed widget', snippet.includes(`src="https://desmoinesinsider.com/embed/venue/${ID}?theme=dark"`));

console.log('\nwhat is listed');
const html = render([
  row('Ended', '2026-06-10T01:00:00Z'),
  row('Jazz & Wine', '2026-06-13T00:00:00Z'),
  row('Poetry Night (CANCELLED)', '2026-06-14T00:00:00Z'),
  row('Big Show', '2026-06-15T00:00:00Z', { event_status: 'postponed' }),
  row('No Time', '2026-06-16T00:00:00Z', { time_tbd: true }),
]);
ck('an event that is over is left out', !html.includes('Ended'));
ck('an upcoming one shows its Central day and time', html.includes('Jazz &amp; Wine</span><span class="w">Fri, Jun 12, 7:00 PM CT<'));
ck('a title notice reads as Cancelled', html.includes('>Poetry Night</span><span class="w"><span class="off">Cancelled</span>'));
ck('its link keeps the slug the event page resolves', html.includes('/events/poetry-night-cancelled-2026-06-13?'));
ck('event_status reads as Postponed', html.includes('>Big Show</span><span class="w"><span class="off">Postponed</span>'));
ck('an event that is on carries no status', (html.match(/class="off"/g) || []).length === 2);
ck('a placeholder time is not printed', html.includes('Mon, Jun 15, Time not listed'));
const link = new URL(/<li><a href="([^"]+)"/.exec(html)[1].replaceAll('&amp;', '&'));
ck('links go to the event page', link.origin + link.pathname === 'https://desmoinesinsider.com/events/jazz-wine-2026-06-12');
ck('tagged per venue', link.search === '?utm_source=venue-embed&utm_medium=widget&utm_campaign=funny-bone-comedy-club');
const many = render(Array.from({ length: 30 }, (_, i) => row(`Show ${i}`, '2026-06-13T00:00:00Z')));
ck('at most EMBED_MAX_EVENTS', many.split('<li>').length - 1 === embed.EMBED_MAX_EVENTS);
ck('the arena goes by its current name', render([], 'auto', { id: ID, name: 'Wells Fargo Arena', slug: null }).includes('at Casey&#39;s Center'));
ck('empty and failed say different things', render([]).includes('No upcoming events') && !render(null).includes('No upcoming events'));
ck('light and dark are fixed, auto follows the device',
   !render([], 'light').includes('prefers-color-scheme') && render([], 'dark').includes('color-scheme:dark') && render([]).includes('prefers-color-scheme'));
ck('the middleware passes it through', !isHomepageShell(html, 'https://desmoinesinsider.com'));

console.log('\nonRequest');
const ENV = { VITE_SUPABASE_URL: 'https://p.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon' };
const store = new Map();
globalThis.caches = { default: {
  match: async (req) => store.get(req.url)?.clone(),
  put: async (req, res) => { store.set(req.url, res); },
} };
const soon = new Date(Date.now() + 5 * 86_400_000).toISOString();
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
let fetched = [];
/** known: does the venue exist; statusColumn: is events.event_status there yet. */
const backend = ({ known = true, statusColumn = true, eventsStatus = 200 } = {}) => {
  fetched = [];
  globalThis.fetch = async (raw) => {
    const url = new URL(raw);
    fetched.push(url);
    if (url.pathname.endsWith('/known_venues')) return json(known ? [{ id: ID, name: VENUE.name, venues: [{ slug: VENUE.slug }] }] : []);
    if (eventsStatus !== 200) return json({ code: '57014' }, eventsStatus);
    if (!statusColumn && url.searchParams.get('select').includes('event_status')) return json({ code: '42703' }, 400);
    return json([
      row('Linked', soon),
      row('By name', soon, { venue: 'Funny Bone - Des Moines', venue_id: null }),
      row('Elsewhere', soon, { venue: 'Funny Bone Parking Ramp Of Ames', venue_id: null }),
    ]);
  };
};
let ip = 0;
const get = async (path, { method = 'GET', from = `10.0.0.${++ip}` } = {}) => {
  const pending = [];
  const res = await route.onRequest({
    request: new Request(`https://desmoinesinsider.com${path}`, { method, headers: { 'cf-connecting-ip': from } }),
    env: ENV, waitUntil: (p) => pending.push(p),
  });
  await Promise.all(pending);
  return { res, body: await res.text() };
};
const EMPTY = 'No upcoming events listed right now.';

backend();
let r = await get('/embed/venue/nope');
ck('a malformed id is an empty 200 with no read', r.res.status === 200 && r.body.includes(EMPTY) && fetched.length === 0);

backend({ known: false });
r = await get(`/embed/venue/${ID}`);
ck('an unknown venue is an empty 200', r.res.status === 200 && r.body.includes(EMPTY));
await get(`/embed/venue/${ID}`);
ck('and is cached, with no events read', fetched.length === 1);

store.clear();
backend();
r = await get(`/embed/venue/${ID}?x=1`);
ck('lists linked rows and rows matched by name', r.body.includes('Linked') && r.body.includes('By name'));
ck('drops a row at another place', !r.body.includes('Elsewhere'));
const q = fetched[1].searchParams;
ck('the read carries all three unpublish filters',
   q.get('is_merged') === 'neq.true' && q.get('is_hidden') === 'neq.true' && q.get('archived_at') === 'is.null');
ck('and is for this venue', q.get('or').includes(`venue_id.eq.${ID}`));
const reads = fetched.length;
r = await get(`/embed/venue/${ID}?x=2`);
ck('a second load reads nothing, whatever the query string', fetched.length === reads && r.body.includes('Linked'));
await get(`/embed/venue/${ID}?theme=dark`);
ck('a theme is its own entry', fetched.length === reads * 2);
r = await get(`/embed/venue/${ID}`, { method: 'HEAD' });
ck('HEAD has the headers and no body', r.body === '' && r.res.headers.get('content-type') === 'text/html; charset=utf-8');

console.log('\nframing');
const csp = r.res.headers.get('content-security-policy');
ck('any site may frame it', csp.includes('frame-ancestors *') && !r.res.headers.has('x-frame-options'));
ck('it may run no script', csp.includes("default-src 'none'") && !csp.includes('script-src'));
ck('it is not indexed', r.res.headers.get('x-robots-tag') === 'noindex');
const headersFile = readFileSync(new URL('../../public/_headers', import.meta.url), 'utf8');
ck('the rest of the site still refuses framing', /^\/\*\n(?:[ \t].*\n)*[ \t]+X-Frame-Options: DENY$/m.test(headersFile));
ck('and _headers carries no exception', !/^\/embed|^[^#\n]*frame-ancestors/m.test(headersFile));

console.log('\nbefore the event_status migration, and failures');
store.clear();
backend({ statusColumn: false });
r = await get(`/embed/venue/${ID}`);
ck('a missing event_status column still lists events', r.res.status === 200 && r.body.includes('Linked'));
store.clear();
backend({ eventsStatus: 500 });
r = await get(`/embed/venue/${ID}`);
ck('a failed read is a 503 that says so', r.res.status === 503 && r.body.includes("didn't load") && !r.body.includes(EMPTY));
ck('and is not cached', store.size === 0 && r.res.headers.get('cache-control') === 'no-store');

console.log('\nrate limit');
backend({ known: false });
const statuses = [];
for (let i = 0; i < 32; i++) {
  const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
  statuses.push((await get(`/embed/venue/${id}`, { from: '192.0.2.1' })).res.status);
}
ck('one address probing ids is stopped after 30 reads', statuses.indexOf(429) === 30 && fetched.length === 30);
r = await get(`/embed/venue/00000000-0000-4000-8000-000000000031`, { from: '192.0.2.1' });
ck('with Retry-After, and not cached', r.res.status === 429 && Number(r.res.headers.get('retry-after')) > 0 && store.size === 30);
r = await get('/embed/venue/00000000-0000-4000-8000-000000000001', { from: '192.0.2.1' });
ck('a cached widget still loads for it', r.res.status === 200);
r = await get('/embed/venue/00000000-0000-4000-8000-000000000099', { from: '192.0.2.2' });
ck('and other addresses are unaffected', r.res.status === 200);

console.log(bad ? `\n${bad} FAILED` : '\nall passed');
process.exit(bad ? 1 : 0);
