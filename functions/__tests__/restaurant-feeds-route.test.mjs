/**
 * Offline checks for /feeds/restaurants*.ics|xml (the openings and closings
 * ledger).
 *
 *   npx tsx functions/__tests__/restaurant-feeds-route.test.mjs
 *
 * fetch and the edge cache are stubbed; the documents themselves are covered in
 * src/lib/__tests__/restaurantLedger.test.ts.
 */
const route = await import('../feeds/[[path]].ts');

let bad = 0;
const ck = (n, c) => { console.log((c ? '  ok    ' : '  FAIL  ') + n); if (!c) bad++; };

const row = {
  entry_id: 'r1', kind: 'closed', restaurant_id: 'r1', slug: 'gone', name: 'Gone Grill', cuisine: null, city: 'Ankeny',
  location: null, latitude: null, longitude: null, event_date: '2026-12-03', expected_timeframe: null,
  date_basis: 'google_closed', listed_at: null, source_url: null,
};
const store = new Map();
globalThis.caches = { default: {
  match: async (req) => store.get(req.url)?.clone(),
  put: async (req, res) => { store.set(req.url, res); },
} };
let calls = [];
let answer = () => new Response(JSON.stringify([row, { ...row, entry_id: 'r2', name: 'Waukee Cafe', city: 'Waukee' }]), { status: 200 });
globalThis.fetch = async (url, init) => { calls.push({ url: String(url), body: init?.body }); return answer(); };
const get = async (path, { method = 'GET', env = { VITE_SUPABASE_URL: 'https://p.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon' } } = {}) => {
  const pending = [];
  const res = await route.onRequest({ request: new Request(`https://desmoinesinsider.com${path}`, { method }), env, waitUntil: (p) => pending.push(p) });
  await Promise.all(pending);
  return res;
};

let res = await get('/feeds/restaurants-narnia.ics');
ck('an unknown area is 404 and never reaches the database', res.status === 404 && calls.length === 0);

res = await get('/feeds/restaurants-ankeny.ics?utm=x');
let text = await res.text();
ck('an area calendar is 200 text/calendar', res.status === 200 && res.headers.get('content-type').startsWith('text/calendar'));
ck('it holds only that area', text.includes('SUMMARY:Closed: Gone Grill') && !text.includes('Waukee Cafe'));
ck('it reads the ledger RPC', calls[0]?.url === 'https://p.supabase.co/rest/v1/rpc/restaurant_ledger' && calls[0].body === '{"p_days":180}');
ck('cached without the query string', store.has('https://desmoinesinsider.com/feeds/restaurants-ankeny.ics'));
await get('/feeds/restaurants-ankeny.ics');
ck('the second read is a cache hit', calls.length === 1);

res = await get('/feeds/restaurants.xml');
text = await res.text();
ck('the metro feed is RSS with both', res.headers.get('content-type').startsWith('application/rss+xml') && text.includes('Gone Grill') && text.includes('Waukee Cafe'));

store.clear();
for (const [name, a] of [
  ['the function not deployed yet', () => new Response('{"code":"PGRST202"}', { status: 404 })],
  ['an upstream 500', () => new Response('boom', { status: 500 })],
  ['a body that is not rows', () => new Response('{}', { status: 200 })],
  ['a network failure', () => { throw new Error('network'); }],
]) {
  answer = a;
  res = await get('/feeds/restaurants.ics');
  ck(`${name} is an uncached 502`, res.status === 502 && res.headers.get('cache-control') === 'no-store' && store.size === 0);
}
ck('POST is 405', (await get('/feeds/restaurants.ics', { method: 'POST' })).status === 405);
ck('missing config is 502', (await get('/feeds/restaurants.ics', { env: {} })).status === 502);

console.log(bad ? `\n${bad} failed` : '\nall passed');
process.exit(bad ? 1 : 0);
