/**
 * The Pages Functions read Supabase with either key format (WEB-SEC-112).
 *
 *   npx tsx functions/__tests__/supabase-key-headers.test.mjs
 *
 * A publishable key is not a JWT and goes on `apikey` only; the legacy anon
 * key keeps its bearer. fetch is stubbed.
 */
const { supabaseKeyHeaders } = await import('../../src/lib/supabaseKeyHeaders.ts');
const { fetchSharedTripCard, fetchSharePollTitle } = await import('../_middleware.ts');
const { resolvePersonalFeed } = await import('../calendar/[[path]].ts');

let bad = 0;
const ck = (n, c) => { console.log((c ? '  ok    ' : '  FAIL  ') + n); if (!c) bad++; };

const BASE = 'https://x.supabase.co';
let sent;
globalThis.fetch = async (_url, init) => {
  sent = new Headers(init.headers);
  return new Response('[]', { status: 200 });
};

const callers = {
  fetchSharedTripCard: (key) => fetchSharedTripCard(BASE, key, 'abc123', globalThis.fetch),
  fetchSharePollTitle: (key) => fetchSharePollTitle(BASE, key, 'abc123', globalThis.fetch),
  resolvePersonalFeed: (key) => resolvePersonalFeed(BASE, key, 'abc123'),
};
for (const [name, call] of Object.entries(callers)) {
  sent = undefined;
  await call('sb_publishable_web1');
  ck(`${name}: publishable key on apikey`, sent?.get('apikey') === 'sb_publishable_web1');
  ck(`${name}: no bearer for it`, sent?.has('Authorization') === false);
  ck(`${name}: still posts JSON`, sent?.get('Content-Type') === 'application/json');
  await call('legacy.anon.jwt');
  ck(`${name}: legacy key keeps its bearer`, sent?.get('Authorization') === 'Bearer legacy.anon.jwt');
}
ck('placeholder CI key is treated as legacy', 'Authorization' in supabaseKeyHeaders('placeholder-anon-key'));

if (bad) { console.error(`\n${bad} check(s) failed`); process.exit(1); }
console.log('\nall checks passed');
