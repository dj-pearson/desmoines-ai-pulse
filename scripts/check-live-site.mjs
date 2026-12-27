#!/usr/bin/env node
/**
 * Is the live site working, seen from outside (WEB-OPS-032)?
 *
 *   node scripts/check-live-site.mjs [--retry-after <seconds>] [--also <path>] [--site <origin>]
 *   node scripts/check-live-site.mjs --data-age <hours>
 *
 * The first form requests the public pages as a crawler does, one event, one
 * restaurant, the sitemaps, PostgREST, an edge function and every JavaScript and
 * CSS file the homepage and /events can load, and judges what came
 * back: a 200 around an empty list is a failure. With --retry-after a failed
 * pass is repeated once after that long, and only a second failure counts.
 * --also adds a path that must answer 200; give it one that does not exist to
 * prove a failure is reported.
 *
 * --data-age is the dead-man check. It fails when the newest event was inserted
 * more than that many hours ago: a crawl that never started reports no error,
 * so only the missing rows show it.
 *
 * The API checks read VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY. Without them
 * the run fails as "Unavailable", since the site did not get checked.
 *
 * Read-only and dependency-free. Exit 0 healthy, 1 not. In Actions the reason is
 * also written to $GITHUB_OUTPUT as `reason`. Its sibling,
 * check-live-freshness.mjs, asks a different question: is the page from today?
 */
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 1;
const ASSET_REQUESTS_AT_ONCE = 10;
const ASSETS_NAMED = 5;

const fail = (message) => {
  throw new Error(message);
};

/** GETs a URL, following at most MAX_REDIRECTS hops, and returns its body. Throws on anything but a 200. */
export async function read(url, headers = {}) {
  let next = url;
  for (let hop = 0; ; hop++) {
    const res = await fetch(next, { headers, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) }).catch((err) =>
      fail(`could not be reached: ${err?.cause?.code ?? err?.message ?? err}`),
    );
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location') ?? fail(`returned HTTP ${res.status} with no location`);
      if (hop >= MAX_REDIRECTS) fail(`redirected more than ${MAX_REDIRECTS} time, last to ${location}`);
      next = new URL(location, next).href;
      continue;
    }
    const body = await res.text();
    return res.status === 200 ? body : fail(`returned HTTP ${res.status}`);
  }
}

const withoutSlash = (url) => url.replace(/\/+$/, '');

/** A page must name itself as canonical and have a heading; an app shell or an error page does not. */
function judgePage(html, path) {
  const tag = /<link\b[^>]*\brel="canonical"[^>]*>/.exec(html)?.[0] ?? '';
  const canonical = /\bhref="([^"]*)"/.exec(tag)?.[1] ?? fail('has no canonical link');
  if (withoutSlash(new URL(canonical, 'https://x.invalid').pathname) !== withoutSlash(path)) {
    fail(`names ${canonical} as its canonical address`);
  }
  const heading = /<h1\b[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1].replace(/<[^>]*>/g, '').trim();
  if (!heading) fail('has no heading');
}

/** Event addresses end in their date, which is what tells them from /events/ankeny. Latest first. */
export function eventLinks(html) {
  const links = [...html.matchAll(/href="(\/events\/[a-z0-9-]+-(\d{4}-\d{2}-\d{2}))"/g)];
  return links.sort((a, b) => b[2].localeCompare(a[2])).map((m) => m[1]);
}

const sitemapPaths = (xml) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1].trim()).pathname);

const credentials = ({ api, key }) => {
  if (!api || !key) fail('Unavailable - VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY is not set');
};

async function rows(cfg, query) {
  credentials(cfg);
  const body = JSON.parse(await read(`${cfg.api}/rest/v1/${query}`, { apikey: cfg.key }));
  return Array.isArray(body) && body.length > 0 ? body : fail('returned no rows');
}

/** The /assets files a page's script and link tags name. */
export function assetTags(html) {
  const refs = [...html.matchAll(/<(script|link)\b[^>]*?\b(?:src|href)=["'](?:https?:\/\/[^/"']+)?(\/assets\/[^"'?#]+\.(?:js|css))["'?#]/g)];
  return refs.map((m) => ({ path: m[2], entry: m[1] === 'script' && m[2].endsWith('.js') }));
}

/** The hashed files a chunk's code names: its imports, and Vite's __vite__mapDeps list. */
export function chunkNames(js) {
  return [...js.matchAll(/["'`](?:\.?\/)?(?:assets\/)?([\w.$-]+-[\w-]{8}\.(?:js|css))["'`]/g)].map((m) => `/assets/${m[1]}`);
}

/** What is wrong with one asset request, or null. Reads no more of the body than it needs. */
async function assetProblem(url, headers) {
  const res = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) }).catch((err) => err);
  if (res instanceof Error) return `could not be reached: ${res.cause?.code ?? res.message}`;
  let start = '';
  try {
    if (res.status === 200 && res.body) {
      const decoder = new TextDecoder();
      for await (const part of res.body) {
        start = (start + decoder.decode(part, { stream: true })).trimStart();
        if (start) break;
      }
    } else {
      await res.body?.cancel();
    }
  } catch (err) {
    return `could not be read: ${err?.cause?.code ?? err?.message ?? err}`;
  }
  if (res.status !== 200) return `returned HTTP ${res.status}`;
  return start.startsWith('<') ? 'is an HTML page, not the file' : null;
}

/**
 * Every script and stylesheet the given pages can load is really that file.
 * A chunk that is missing used to come back as the homepage with a 200, and the
 * edge kept it for a year, so the pages above looked healthy while every
 * visitor who needed the chunk got the error card.
 *
 * Each file is asked for twice, because the edge keeps a separate copy for
 * requests that send an Origin header, as module scripts do. Returns how many
 * files were checked; throws naming the bad ones.
 */
export async function checkAssets(site, pages) {
  const tags = pages.flatMap(assetTags);
  const files = new Set(tags.map((t) => t.path));
  for (const entry of new Set(tags.filter((t) => t.entry).map((t) => t.path))) {
    // An entry that cannot be read is reported below, with every other file.
    const code = await read(`${site}${entry}`).catch(() => '');
    chunkNames(code).forEach((name) => files.add(name));
  }
  if (files.size === 0) fail('are not named by any page, so none was checked');

  const requests = [...files].flatMap((path) => [
    { path, headers: {}, how: '' },
    { path, headers: { origin: site }, how: ' when asked with an Origin header' },
  ]);
  const problems = [];
  const worker = async () => {
    for (let next = requests.shift(); next; next = requests.shift()) {
      const problem = await assetProblem(`${site}${next.path}`, next.headers);
      if (problem) problems.push(`${next.path} ${problem}${next.how}`);
    }
  };
  await Promise.all(Array.from({ length: ASSET_REQUESTS_AT_ONCE }, worker));

  const missing = `/assets/missing-${Math.random().toString(36).slice(2, 10)}.js`;
  const res = await fetch(`${site}${missing}`, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) }).catch((err) =>
    fail(`could not be checked for a missing file: ${err?.cause?.code ?? err?.message ?? err}`),
  );
  await res.body?.cancel();
  if (res.status !== 404) problems.push(`${missing}, which does not exist, returned HTTP ${res.status} instead of 404`);

  if (problems.length > 0) {
    const rest = problems.length - ASSETS_NAMED;
    fail(`are not all served: ${problems.slice(0, ASSETS_NAMED).join('; ')}${rest > 0 ? `; and ${rest} more` : ''}`);
  }
  return files.size;
}

/**
 * One pass over every surface. Returns what failed, as sentences. `details:
 * false` leaves out the event and the restaurant page, for a build read at its
 * own pages.dev address: the middleware names those pages only on the real host.
 * It leaves out the asset files too: builds from before public/assets/404.html
 * would all fail on the missing file and no rollback would ever be offered.
 */
export async function checkSite(cfg) {
  const { site, api, also, details = true } = cfg;
  const page = async (path) => {
    const html = await read(`${site}${path}`);
    judgePage(html, path);
    return html;
  };
  const failures = [];
  const check = async (name, fn) => {
    try {
      const value = await fn();
      console.log(`[live-site] ok    ${name}`);
      return value;
    } catch (err) {
      failures.push(`${name} ${err.message}.`);
      console.log(`[live-site] FAIL  ${name} ${err.message}`);
      return null;
    }
  };

  const restaurantPaths = check('/sitemap.xml', async () => {
    const children = sitemapPaths(await read(`${site}/sitemap.xml`));
    const child = children.find((p) => p.includes('restaurants')) ?? fail('lists no restaurant sitemap');
    const paths = sitemapPaths(await read(`${site}${child}`));
    return paths.length > 0 ? new Set(paths) : fail(`points at ${child}, which is empty`);
  });

  const home = check('/', () => page('/'));
  const events = check('/events', async () => {
    const html = await page('/events');
    return { html, first: eventLinks(html)[0] ?? fail('links to no event') };
  });

  await Promise.all([
    restaurantPaths,
    events.then((found) => found && details && check(found.first, () => page(found.first))),
    // With both pages down there is nothing to read, and they are already reported.
    Promise.all([home, events]).then(([homeHtml, found]) => {
      const read = [homeHtml, found?.html].filter(Boolean);
      return details && read.length > 0 && check('The JavaScript and CSS files', () => checkAssets(site, read));
    }),
    check('/restaurants', async () => {
      const links = [...(await page('/restaurants')).matchAll(/href="(\/restaurants\/[^"?#]+)"/g)].map((m) => m[1]);
      // Told from /restaurants/ankeny by the sitemap. If that failed it is already reported.
      const known = await restaurantPaths;
      return known && (links.find((l) => known.has(l)) ?? fail('links to no restaurant'));
    }).then((path) => path && details && check(path, () => page(path))),
    check('The database API (events)', () => rows(cfg, 'events?select=id&limit=1')),
    // A version that is not a number is answered but not counted, so the probe
    // stays out of the tally of app versions in use (_shared/versionCheckLog.ts).
    check('The version-check edge function', async () => {
      credentials(cfg);
      const body = JSON.parse(await read(`${api}/functions/v1/version-check?platform=ios&version=uptime-probe`));
      if (!body.minSupportedVersion) fail('answered without minSupportedVersion');
    }),
    also && check(also, () => read(`${site}${also}`)),
  ]);
  return failures;
}

/** The dead-man check. Returns what failed, as sentences. */
export async function checkDataAge(cfg, maxHours, now = Date.now()) {
  try {
    const [{ created_at: newest }] = await rows(cfg, 'events?select=created_at&order=created_at.desc&limit=1');
    const hours = (now - Date.parse(newest)) / 3_600_000;
    if (!(hours <= maxHours)) {
      return [`The newest event was added at ${newest}, ${Math.floor(hours)} hours ago, over the limit of ${maxHours}.`];
    }
    console.log(`[live-site] ok    newest event added ${hours.toFixed(1)} hours ago (limit ${maxHours})`);
    return [];
  } catch (err) {
    return [`The age of the newest event ${err.message}.`];
  }
}

function parseArgs(argv) {
  const args = { site: 'https://desmoinesinsider.com', also: '', retryAfter: null, dataAge: null };
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i], argv[i + 1]];
    if (flag === '--site' && value) args.site = withoutSlash(value);
    // Empty means "none": the workflow passes its input whether or not it was filled in.
    else if (flag === '--also' && (value === '' || /^\/[\w./-]*$/.test(value ?? ''))) args.also = value;
    else if (flag === '--retry-after' && Number(value) >= 0) args.retryAfter = Number(value);
    else if (flag === '--data-age' && Number(value) > 0) args.dataAge = Number(value);
    else throw new Error(`bad argument: ${flag} ${value ?? ''}`);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cfg = {
    site: args.site,
    also: args.also,
    api: withoutSlash(process.env.VITE_SUPABASE_URL ?? ''),
    key: process.env.VITE_SUPABASE_ANON_KEY ?? '',
  };
  const pass = () => (args.dataAge ? checkDataAge(cfg, args.dataAge) : checkSite(cfg));
  let failures = await pass();
  if (failures.length > 0 && args.retryAfter !== null) {
    console.log(`[live-site] ${failures.join(' ')} Checking again in ${args.retryAfter} seconds.`);
    await new Promise((r) => setTimeout(r, args.retryAfter * 1000));
    failures = await pass();
  }
  const reason = failures.join(' ').replace(/\s+/g, ' ');
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `reason=${reason}\n`);
  console.log(reason ? `::error::${reason}` : '[live-site] OK');
  return reason ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(`::error::live-site: ${err instanceof Error ? err.message : err}`);
      process.exit(1);
    },
  );
}
