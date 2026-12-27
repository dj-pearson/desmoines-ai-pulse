#!/usr/bin/env node
/**
 * Is the live site working, seen from outside (WEB-OPS-032)?
 *
 *   node scripts/check-live-site.mjs [--retry-after <seconds>] [--also <path>] [--site <origin>]
 *   node scripts/check-live-site.mjs --data-age <hours>
 *
 * The first form requests the public pages as a crawler does, one event, one
 * restaurant, the sitemaps, PostgREST and an edge function, and judges what came
 * back: a 200 around an empty list is a failure. With --retry-after a failed
 * pass is repeated once after that long, and only a second failure counts.
 * It also fetches the JavaScript those pages load, as a browser does (with an
 * Origin header) and without one, because Cloudflare can hold a different copy
 * for each. A crawler never runs a script, so index.html cached under a chunk's
 * name left every page blank for real visitors while this check stayed green.
 *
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

const ASSET_CONCURRENCY = 12;

/** Every /assets/*.js address in a page: its module script and its preloads. */
export const scriptPaths = (html) => [...new Set([...html.matchAll(/\/assets\/[\w.-]+\.js\b/g)].map((m) => m[0]))];

/** The lazy chunks an entry file names: Vite keeps them in one __vite__mapDeps array. */
export function mapDepsPaths(entryJs) {
  const list = /__vite__mapDeps\s*=.*?\[([^\]]*)\]/s.exec(entryJs)?.[1] ?? '';
  return [...new Set([...list.matchAll(/["'`]\/?(assets\/[\w.-]+\.js)["'`]/g)].map((m) => `/${m[1]}`))];
}

/** What is wrong with a response for a script, or null. */
export function judgeAsset(status, body) {
  if (status !== 200) return `returned HTTP ${status}`;
  if (body.trimStart().startsWith('<')) return 'returned HTML instead of JavaScript';
  if (body.trim() === '') return 'returned an empty file';
  return null;
}

async function fetchAsset(url, headers) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
      return { status: res.status, body: await res.text() };
    } catch (err) {
      // Hundreds of requests a pass, so one dropped connection is not a finding.
      if (attempt > 0) fail(`could not be reached: ${err?.cause?.code ?? err?.message ?? err}`);
    }
  }
}

/** Requests every script the home page, /events and /auth can load, twice each. */
async function checkScripts(site) {
  const pages = await Promise.all(['/', '/events', '/auth'].map((path) => read(`${site}${path}`)));
  const paths = new Set(pages.flatMap(scriptPaths));
  if (paths.size === 0) fail('are not referenced by any page');
  const entries = new Set(
    pages.flatMap((html) => [...html.matchAll(/<script\b[^>]*\bsrc="(\/assets\/[\w.-]+\.js)"/g)].map((m) => m[1])),
  );
  if (entries.size === 0) fail('have no entry file');

  const bad = [];
  const seen = new Map();
  const probe = async (path) => {
    for (const [how, headers] of [['with an Origin header', { Origin: site }], ['without an Origin header', {}]]) {
      let wrong;
      try {
        const { status, body } = await fetchAsset(`${site}${path}`, headers);
        wrong = judgeAsset(status, body);
        if (!wrong) seen.set(path, body);
      } catch (err) {
        wrong = err.message;
      }
      if (wrong) bad.push(`${site}${path} ${wrong} (${how})`);
    }
  };
  const probeAll = async (list) => {
    const queue = [...list];
    await Promise.all(
      Array.from({ length: ASSET_CONCURRENCY }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) await probe(next);
      }),
    );
  };

  await probeAll(paths);
  const lazy = new Set([...entries].flatMap((path) => mapDepsPaths(seen.get(path) ?? '')).filter((path) => !paths.has(path)));
  await probeAll(lazy);
  if (bad.length > 0) {
    fail(`${bad.length} bad of ${(paths.size + lazy.size) * 2} requests: ${bad.slice(0, 4).join('; ')}${bad.length > 4 ? '; and more' : ''}`);
  }
}

/**
 * One pass over every surface. Returns what failed, as sentences. `details:
 * false` leaves out the event and the restaurant page, for a build read at its
 * own pages.dev address: the middleware names those pages only on the real host.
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

  await Promise.all([
    restaurantPaths,
    check('/', () => page('/')),
    check('/events', async () => eventLinks(await page('/events'))[0] ?? fail('links to no event')).then(
      (path) => path && details && check(path, () => page(path)),
    ),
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
    check('The scripts', () => checkScripts(site)),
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
