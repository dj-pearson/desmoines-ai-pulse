/**
 * The shared-plan preview card in the middleware (WEB-SHARE-003).
 *
 *   npx tsx functions/__tests__/middleware-shared-trip.test.mjs
 *
 * /trips/shared/:code serves the homepage shell. A crawler that does not run
 * JavaScript would read the homepage's og:title and generic image, so the
 * middleware rewrites them from get_shared_trip. Run through html-rewriter-wasm
 * (lol-html, the engine behind Cloudflare's HTMLRewriter), as
 * middleware-entity-shell.test.mjs does.
 */
import { HTMLRewriter } from 'html-rewriter-wasm';

const {
  sharedTripCodeFromPath,
  fetchSharedTripCard,
  sharedTripShellRewrites,
  SHARED_TRIP_SHELL_CACHE_CONTROL,
} = await import('../_middleware.ts');

let bad = 0;
const ck = (name, cond, detail = '') => {
  console.log((cond ? '  ok    ' : '  FAIL  ') + name + (cond || !detail ? '' : `  -> ${detail}`));
  if (!cond) bad++;
};

async function rewrite(html, rules) {
  const decoder = new TextDecoder();
  let out = '';
  const rewriter = new HTMLRewriter((chunk) => {
    out += decoder.decode(chunk, { stream: true });
  });
  for (const rule of rules) {
    if ('appendHtml' in rule) {
      rewriter.on(rule.selector, { element: (el) => el.append(rule.appendHtml, { html: true }) });
    } else if ('setInnerHtml' in rule) {
      rewriter.on(rule.selector, { element: (el) => el.setInnerContent(rule.setInnerHtml, { html: true }) });
    } else if ('remove' in rule) {
      rewriter.on(rule.selector, { element: (el) => el.remove() });
    } else if ('setText' in rule) {
      let done = false;
      rewriter.on(rule.selector, {
        text: (chunk) => {
          chunk.replace(done ? '' : rule.setText);
          done = true;
        },
      });
    } else {
      rewriter.on(rule.selector, { element: (el) => el.setAttribute(rule.setAttribute, rule.to) });
    }
  }
  await rewriter.write(new TextEncoder().encode(html));
  await rewriter.end();
  rewriter.free();
  return out;
}

const SHELL = `<!doctype html><html><head>
<title>Des Moines Insider</title>
<meta name="description" content="Home description">
<meta name="robots" content="index, follow">
<link rel="canonical" href="https://desmoinesinsider.com/">
<meta property="og:url" content="https://desmoinesinsider.com/">
<meta property="og:type" content="website">
<meta property="og:title" content="Des Moines Insider">
<meta property="og:description" content="Home description">
<meta property="og:image" content="https://desmoinesinsider.com/og-default.png">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="Des Moines Insider">
<meta name="twitter:description" content="Home description">
<meta name="twitter:image" content="https://desmoinesinsider.com/og-default.png">
<script type="application/ld+json">{"@type":"FAQPage"}</script>
</head><body><main id="main-content"><h1>What's Happening in Des Moines</h1></main></body></html>`;

const attr = (html, re) => (re.exec(html) || [])[1];

console.log('\nthe path');
ck('a share code is read from /trips/shared/:code', sharedTripCodeFromPath('/trips/shared/AB12CD34') === 'AB12CD34');
ck('a deeper path is not a shared plan', sharedTripCodeFromPath('/trips/shared/AB12CD34/x') === null);
ck('/trips/shared alone is not a shared plan', sharedTripCodeFromPath('/trips/shared') === null);
ck('a code with markup in it is refused', sharedTripCodeFromPath('/trips/shared/%3Cscript%3E') === null);
ck('a malformed escape is refused, not thrown', sharedTripCodeFromPath('/trips/shared/%E0%A4%A') === null);
ck('an event path is not a shared plan', sharedTripCodeFromPath('/events/AB12CD34') === null);

console.log('\nthe lookup');
const RPC = {
  title: 'Saturday "downtown" <crawl>',
  items: [
    { name: 'Lunch at Zombie Burger', order_index: 2, day_number: 1 },
    { name: 'Science Center of Iowa', order_index: 1, day_number: 1 },
    { name: 'Wooly\'s', order_index: 3, day_number: 1 },
    { name: 'Late show', order_index: 4, day_number: 1 },
  ],
};
let seen;
const okFetch = async (url, init) => {
  seen = { url, init };
  return new Response(JSON.stringify(RPC), { status: 200 });
};
const card = await fetchSharedTripCard('https://proj.supabase.co', 'anon', 'AB12CD34', okFetch);
ck('calls the get_shared_trip RPC', seen.url === 'https://proj.supabase.co/rest/v1/rpc/get_shared_trip', seen.url);
ck('with the share code as p_share_code', JSON.parse(seen.init.body).p_share_code === 'AB12CD34');
ck('as POST with the anon key', seen.init.method === 'POST' && seen.init.headers.apikey === 'anon');
ck('a found plan has 4 stops', card && card.stopCount === 4, JSON.stringify(card));
ck('and the first three stops in plan order', card && card.stops.join('|') === "Science Center of Iowa|Lunch at Zombie Burger|Wooly's", JSON.stringify(card?.stops));

const nullFetch = async () => new Response('null', { status: 200 });
ck('an unknown or unshared code is null', (await fetchSharedTripCard('b', 'a', 'AB12CD34', nullFetch)) === null);
const failFetch = async () => new Response('{"code":"42883"}', { status: 404 });
ck('a failed RPC (not deployed yet) is "error"', (await fetchSharedTripCard('b', 'a', 'AB12CD34', failFetch)) === 'error');
const throwFetch = async () => {
  throw new Error('network');
};
ck('a network failure is "error", not a throw', (await fetchSharedTripCard('b', 'a', 'AB12CD34', throwFetch)) === 'error');

console.log('\nthe rewrite');
const pageUrl = 'https://desmoinesinsider.com/trips/shared/AB12CD34';
const out = await rewrite(
  SHELL,
  sharedTripShellRewrites({ pageUrl, sbBase: 'https://proj.supabase.co', code: 'AB12CD34', card }),
);
const IMG = 'https://proj.supabase.co/functions/v1/og-image/trip/AB12CD34';
ck('og:image is the trip card', attr(out, /property="og:image" content="([^"]*)"/) === IMG);
ck('twitter:image is the trip card', attr(out, /name="twitter:image" content="([^"]*)"/) === IMG);
ck('twitter:card is summary_large_image', attr(out, /name="twitter:card" content="([^"]*)"/) === 'summary_large_image');
ck(
  'og:title names the plan, escaped for the attribute',
  attr(out, /property="og:title" content="([^"]*)"/) === 'Saturday &quot;downtown&quot; &lt;crawl&gt; | Des Moines Insider',
  attr(out, /property="og:title" content="([^"]*)"/),
);
const desc = attr(out, /property="og:description" content="([^"]*)"/);
ck('og:description says how many stops', desc?.startsWith('4 stops: Science Center of Iowa'), desc);
ck('og:description ends the list with "and more" when stops were cut', desc?.includes('and more'), desc);
ck('<title> is the plan, escaped once (text sink)', out.includes('<title>Saturday "downtown" &lt;crawl&gt; | Des Moines Insider</title>'));
ck('canonical and og:url claim the shared URL', attr(out, /rel="canonical" href="([^"]*)"/) === pageUrl && attr(out, /property="og:url" content="([^"]*)"/) === pageUrl);
ck('robots is noindex', attr(out, /name="robots" content="([^"]*)"/) === 'noindex, follow');
ck('the homepage JSON-LD is gone', !out.includes('FAQPage'));
ck('the homepage H1 is gone', !out.includes("What's Happening"));
ck('the body lists the stops', out.includes('<li>Science Center of Iowa</li>'));
ck('and links to the planner', out.includes('href="/trip-planner"'));
ck('nothing still points at the generic card', !out.includes('og-default.png'));

console.log('\ncaching');
const maxAge = Number((/max-age=(\d+)/.exec(SHARED_TRIP_SHELL_CACHE_CONTROL) || [])[1]);
ck('the shell caches for an hour or less', maxAge > 0 && maxAge <= 3600, SHARED_TRIP_SHELL_CACHE_CONTROL);

console.log(`\n${bad} failure(s)`);
process.exit(bad ? 1 : 0);
