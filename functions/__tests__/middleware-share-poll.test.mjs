/**
 * The "Who's in?" poll preview in the middleware (WEB-SHARE-006).
 *
 *   npx tsx functions/__tests__/middleware-share-poll.test.mjs
 *
 * /in/:code serves the homepage shell. A crawler that does not run JavaScript
 * would read the homepage's og:title, so the middleware rewrites it to
 * "Who's in for <title>?" from get_share_poll. Run through html-rewriter-wasm,
 * as middleware-shared-trip.test.mjs does.
 */
import { HTMLRewriter } from 'html-rewriter-wasm';

const {
  sharePollCodeFromPath,
  fetchSharePollTitle,
  sharePollShellRewrites,
  SHARE_POLL_SHELL_CACHE_CONTROL,
  sharePollFallbackCacheControl,
  unknownPathPlan,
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
ck('a poll code is read from /in/:code', sharePollCodeFromPath('/in/ab12cd34ef56') === 'ab12cd34ef56');
ck('an upper-case code is lowered, as the RPC does', sharePollCodeFromPath('/in/AB12CD34EF56') === 'ab12cd34ef56');
ck('a deeper path is not a poll', sharePollCodeFromPath('/in/ab12cd34ef56/x') === null);
ck('/in alone is not a poll', sharePollCodeFromPath('/in') === null);
ck('a short code is refused', sharePollCodeFromPath('/in/abc') === null);
ck('a code with markup in it is refused', sharePollCodeFromPath('/in/%3Cscript%3Eabcdefgh') === null);
ck('a malformed escape is refused, not thrown', sharePollCodeFromPath('/in/%E0%A4%A') === null);
ck('an events path is not a poll', sharePollCodeFromPath('/events/ab12cd34ef56') === null);

console.log('\nthe lookup');
let seen;
const okFetch = async (url, init) => {
  seen = { url, init };
  return new Response(
    JSON.stringify([{ code: 'ab12cd34ef56', title: 'Jazz "in" <the> Park', in_names: ['Sam'], in_count: 1 }]),
    { status: 200 },
  );
};
const title = await fetchSharePollTitle('https://proj.supabase.co', 'anon', 'ab12cd34ef56', okFetch);
ck('calls the get_share_poll RPC', seen.url === 'https://proj.supabase.co/rest/v1/rpc/get_share_poll', seen.url);
ck('with the code as p_code and no voter token', JSON.stringify(JSON.parse(seen.init.body)) === '{"p_code":"ab12cd34ef56"}', seen.init.body);
ck('as POST with the anon key', seen.init.method === 'POST' && seen.init.headers.apikey === 'anon');
ck('returns the poll title', title === 'Jazz "in" <the> Park', title);
const emptyFetch = async () => new Response('[]', { status: 200 });
ck('an unknown code is null', (await fetchSharePollTitle('b', 'a', 'ab12cd34ef56', emptyFetch)) === null);
const failFetch = async () => new Response('{"code":"PGRST202"}', { status: 404 });
ck('a failed RPC (not deployed yet) is "error"', (await fetchSharePollTitle('b', 'a', 'ab12cd34ef56', failFetch)) === 'error');
const throwFetch = async () => {
  throw new Error('network');
};
ck('a network failure is "error", not a throw', (await fetchSharePollTitle('b', 'a', 'ab12cd34ef56', throwFetch)) === 'error');

console.log('\nthe rewrite');
const pageUrl = 'https://desmoinesinsider.com/in/ab12cd34ef56';
const out = await rewrite(SHELL, sharePollShellRewrites({ pageUrl, title }));
ck(
  "og:title is Who's in for <title>?, escaped for the attribute",
  attr(out, /property="og:title" content="([^"]*)"/) === "Who's in for Jazz &quot;in&quot; &lt;the&gt; Park?",
  attr(out, /property="og:title" content="([^"]*)"/),
);
ck('twitter:title matches', attr(out, /name="twitter:title" content="([^"]*)"/) === "Who's in for Jazz &quot;in&quot; &lt;the&gt; Park?");
ck('<title> is escaped once (text sink)', out.includes('<title>Who\'s in for Jazz "in" &lt;the&gt; Park?</title>'));
ck('robots is noindex', attr(out, /name="robots" content="([^"]*)"/) === 'noindex, nofollow');
ck('canonical and og:url claim the poll URL', attr(out, /rel="canonical" href="([^"]*)"/) === pageUrl && attr(out, /property="og:url" content="([^"]*)"/) === pageUrl);
ck('the homepage JSON-LD is gone', !out.includes('FAQPage'));
ck('the homepage H1 is gone', !out.includes("What's Happening"));
ck('no voter name reaches the shell', !out.includes('Sam'));
// Counter-assertion: the unrewritten shell still carries the homepage title,
// so the og:title check above is not passing on the fixture alone.
ck('control: the fixture shell has the homepage og:title', attr(SHELL, /property="og:title" content="([^"]*)"/) === 'Des Moines Insider');

console.log('\ncaching');
const maxAge = Number((/max-age=(\d+)/.exec(SHARE_POLL_SHELL_CACHE_CONTROL) || [])[1]);
ck('the shell caches for an hour or less', maxAge > 0 && maxAge <= 3600, SHARE_POLL_SHELL_CACHE_CONTROL);

// A poll link with no title (read failed, unknown code, migration not yet
// applied) must not fall to the pSEO catch-all /:seg1/:seg2 and its cached 404.
const plan = await unknownPathPlan('/in/ab12cd34ef56', async () => false);
ck('/in/:code is an app route, not a pSEO 404', plan.action === 'pass', JSON.stringify(plan));
const control = await unknownPathPlan('/zz/ab12cd34ef56', async () => false);
ck('counter-check: an unlisted two-segment path with no row is still a 404', control.action === 'missing', JSON.stringify(control));
ck('a failed poll read is served uncached', sharePollFallbackCacheControl('error') === 'no-store');
ck('an unknown poll code caches like a real poll', sharePollFallbackCacheControl(null) === SHARE_POLL_SHELL_CACHE_CONTROL);

console.log(`\n${bad} failure(s)`);
process.exit(bad ? 1 : 0);
