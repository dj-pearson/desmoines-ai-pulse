/**
 * The outside-in uptime check fails on a site that answers but is broken, and
 * alerts once per outage (WEB-OPS-032).
 *
 *   node scripts/__tests__/uptime.test.mjs
 *
 * Runs the real command against a local site that can be broken one page at a
 * time, and the real shell of run-alert.yml against a stub `gh`.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eventLinks, judgeAsset, mapDepsPaths, scriptPaths } from '../check-live-site.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const workflow = (name) => readFileSync(join(ROOT, '.github', 'workflows', name), 'utf8').replace(/\r\n/g, '\n');

let failures = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures++;
    console.error(`  FAIL  ${name}\n        ${err.message}`);
  }
}

/** The shape production serves: attribute order, absolute canonical, landing pages among the links. */
const page = (path, body = '') =>
  `<html><head><link rel="canonical" href="https://desmoinesinsider.com${path}" data-rh="true"/>` +
  `<script type="module" crossorigin src="/assets/index-v2-a_1.js"></script><link rel="modulepreload" href="/assets/vendor-v2-b.js"></head>` +
  `<body><h1 class="text-3xl">Heading for <span>${path}</span></h1>${body}</body></html>`;
const EVENT = '/events/jazz-night-2020-03-02';
const landings = '<a href="/events/ankeny">Ankeny</a><a href="/events/april-2020">April</a><a href="/restaurants/ankeny">Ankeny</a>';
const loc = (path) => `<loc>https://desmoinesinsider.com${path}</loc>`;

const js = (body) => [200, body, { 'content-type': 'text/javascript' }];
const HTML_AS_JS = [200, '<!DOCTYPE html><html></html>', { 'content-type': 'text/javascript' }];
const HEALTHY = {
  '/auth': [200, page('/auth')],
  '/assets/index-v2-a_1.js': js(
    'const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["assets/Lazy-v2-c.js","assets/Lazy-v2-c.css"])))=>i.map(i=>d[i]);',
  ),
  '/assets/vendor-v2-b.js': js('export const v = 1;'),
  '/assets/Lazy-v2-c.js': js('export default 1;'),
  '/': [200, page('/')],
  '/events': [200, page('/events', `${landings}<a href="/events/old-show-2020-01-01">Old</a><a href="${EVENT}">Jazz</a>`)],
  [EVENT]: [200, page(EVENT)],
  '/restaurants': [200, page('/restaurants', `${landings}<a href="/restaurants/alba">Alba</a>`)],
  '/restaurants/alba': [200, page('/restaurants/alba')],
  '/sitemap.xml': [200, loc('/sitemap-events.xml') + loc('/sitemap-restaurants.xml')],
  '/sitemap-restaurants.xml': [200, loc('/restaurants/alba')],
  '/rest/v1/events': [200, '[{"id":"1","created_at":"2020-01-01T00:00:00Z"}]'],
  '/functions/v1/version-check': [200, '{"minSupportedVersion":"1.0.0"}'],
};

let routes = HEALTHY;
let requested = [];
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  requested.push(path);
  const route = routes[path] ?? [404, page(path)];
  const [status, body, headers] = typeof route === 'function' ? route(req) : route;
  res.writeHead(status, headers);
  res.end(body);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

/** Runs the command against `HEALTHY` with some routes replaced. */
function run(broken = {}, args = [], env = {}) {
  routes = { ...HEALTHY, ...broken };
  requested = [];
  const dir = mkdtempSync(join(tmpdir(), 'uptime-'));
  const output = join(dir, 'output');
  return new Promise((done) => {
    const child = spawn(process.execPath, [join(ROOT, 'scripts', 'check-live-site.mjs'), '--site', origin, ...args], {
      env: { ...process.env, NODE_USE_ENV_PROXY: '', GITHUB_OUTPUT: output, VITE_SUPABASE_URL: origin, VITE_SUPABASE_ANON_KEY: 'k', ...env },
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (status) => {
      const reason = existsSync(output) ? readFileSync(output, 'utf8').replace(/^reason=|\n$/g, '') : '';
      rmSync(dir, { recursive: true, force: true });
      done({ status, out, reason });
    });
  });
}

await test('a healthy site passes, and one event and one restaurant page were opened', async () => {
  const r = await run();
  assert.equal(r.status, 0, r.out);
  assert.equal(r.reason, '');
  assert.ok(requested.includes(EVENT) && requested.includes('/restaurants/alba'), requested.join());
  assert.ok(!requested.includes('/restaurants/ankeny'), 'a landing page was taken for a restaurant');
});

const loop = [301, '', { location: '/events' }];
const cases = [
  ['a 200 events page that links to no event', { '/events': [200, page('/events', landings)] }, /^\/events links to no event\.$/],
  ['a 200 restaurants page with only landing pages', { '/restaurants': [200, page('/restaurants', landings)] }, /^\/restaurants links to no restaurant\.$/],
  ['an app shell with no heading', { '/': [200, page('/').replace(/<h1.*<\/h1>/, '<div id="root"></div>')] }, /^\/ has no heading\.$/],
  ['a page that is canonical to another page', { [EVENT]: [200, page('/events')] }, /jazz-night-2020-03-02 names .*\/events as its canonical/],
  ['a redirect loop', { '/events': loop }, /^\/events redirected more than 1 time/],
  ['a sitemap index with no restaurants', { '/sitemap.xml': [200, loc('/sitemap-events.xml')] }, /^\/sitemap\.xml lists no restaurant sitemap\.$/],
  ['a database read that returns no rows', { '/rest/v1/events': [200, '[]'] }, /^The database API \(events\) returned no rows\.$/],
  ['an edge function that is down', { '/functions/v1/version-check': [503, ''] }, /^The version-check edge function returned HTTP 503\.$/],
];
for (const [name, broken, reason] of cases) {
  await test(`${name} fails`, async () => {
    const r = await run(broken);
    assert.equal(r.status, 1, r.out);
    assert.match(r.reason, reason);
  });
}

await test('a script judged: HTML and a 404 are wrong, JavaScript is not', () => {
  assert.match(judgeAsset(200, '\n<!DOCTYPE html>'), /HTML/);
  assert.match(judgeAsset(404, 'not found'), /404/);
  assert.match(judgeAsset(200, ''), /empty/);
  assert.equal(judgeAsset(200, 'import{r}from"./x.js"'), null);
});

await test('scripts are collected from a page and from the entry file', () => {
  assert.deepEqual(scriptPaths(page('/')), ['/assets/index-v2-a_1.js', '/assets/vendor-v2-b.js']);
  assert.deepEqual(mapDepsPaths(HEALTHY['/assets/index-v2-a_1.js'][1]), ['/assets/Lazy-v2-c.js']);
  assert.deepEqual(mapDepsPaths('const a = ["assets/x.js"]'), []);
});

await test('HTML cached under a lazy chunk name fails only for requests with an Origin, and names the file', async () => {
  // The 2026-12-27 outage: curl and every crawler got JavaScript.
  const poisoned = (req) => (req.headers.origin ? HTML_AS_JS : HEALTHY['/assets/Lazy-v2-c.js']);
  const r = await run({ '/assets/Lazy-v2-c.js': poisoned });
  assert.equal(r.status, 1, r.out);
  assert.match(r.reason, /^The scripts 1 bad of 6 requests: .*\/assets\/Lazy-v2-c\.js returned HTML instead of JavaScript \(with an Origin header\)\.$/);
});

await test('a missing preloaded script fails', async () => {
  const r = await run({ '/assets/vendor-v2-b.js': [404, 'x'] });
  assert.equal(r.status, 1, r.out);
  assert.match(r.reason, /vendor-v2-b\.js returned HTTP 404/);
});

await test('one redirect is allowed', async () => {
  const r = await run({ '/': [301, '', { location: '/home' }], '/home': [200, page('/')] });
  assert.equal(r.status, 0, r.out);
});

await test('negative control: --also with a page that does not exist fails; blank adds nothing', async () => {
  const r = await run({}, ['--also', '/uptime-negative-control']);
  assert.equal(r.status, 1, r.out);
  assert.equal(r.reason, '/uptime-negative-control returned HTTP 404.');
  assert.equal((await run({}, ['--also', ''])).status, 0);
});

await test('one failed pass is forgiven when the next is clean; two are not', async () => {
  let calls = 0;
  const blip = () => (++calls === 1 ? [502, ''] : HEALTHY['/']);
  const recovered = await run({ '/': blip }, ['--retry-after', '0']);
  assert.equal(recovered.status, 0, recovered.out);
  assert.equal(recovered.reason, '');
  assert.match(recovered.out, /\/ returned HTTP 502/);

  calls = 0;
  assert.equal((await run({ '/': blip })).status, 1, 'without --retry-after the first failure counts');
  assert.equal((await run({ '/': [502, ''] }, ['--retry-after', '0'])).status, 1);
});

await test('missing credentials fail as Unavailable, and a dead host names the reason', async () => {
  const r = await run({}, [], { VITE_SUPABASE_ANON_KEY: '' });
  assert.equal(r.status, 1);
  assert.match(r.reason, /The database API \(events\) Unavailable - VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY is not set/);
  const dead = await run({}, [], { VITE_SUPABASE_URL: 'http://127.0.0.1:1' });
  assert.equal(dead.status, 1);
  assert.match(dead.reason, /could not be reached/);
});

await test('the dead-man check fails on old data or none, and only on that', async () => {
  // Relative to the real clock: the command reads it.
  const added = (hours) => ({ '/rest/v1/events': [200, JSON.stringify([{ created_at: new Date(Date.now() - hours * 3_600_000).toISOString() }])] });
  assert.equal((await run({ ...added(26), '/': [500, ''] }, ['--data-age', '36'])).status, 0);
  const old = await run(added(37), ['--data-age', '36']);
  assert.equal(old.status, 1);
  assert.match(old.reason, /^The newest event was added at .*, 37 hours ago, over the limit of 36\.$/);
  assert.equal((await run({ '/rest/v1/events': [200, '[]'] }, ['--data-age', '36'])).status, 1);
  assert.equal((await run({ '/rest/v1/events': [200, '[{"created_at":null}]'] }, ['--data-age', '36'])).status, 1);
});

server.close();

await test('event links leave out landing pages and put the latest date first', () => {
  assert.deepEqual(eventLinks(HEALTHY['/events'][1]), [EVENT, '/events/old-show-2020-01-01']);
});

/** The one `run: |` block in run-alert.yml, run as Actions does, with a stub gh. */
function runAlert(env) {
  const script = workflow('run-alert.yml').split('        run: |\n')[1].replace(/^ {10}/gm, '');
  const dir = mkdtempSync(join(tmpdir(), 'uptime-alert-'));
  try {
    const stub =
      '#!/usr/bin/env bash\nif [[ "$2" == *"?state=open"* ]]; then printf "%s" "$OPEN"\n' +
      'elif [[ "$3" == "--jq" ]]; then echo "$UPDATED"\nelse echo "$@" >> "$CALLS"; fi\n';
    writeFileSync(join(dir, 'gh'), stub);
    chmodSync(join(dir, 'gh'), 0o755);
    writeFileSync(join(dir, 'step.sh'), script);
    const calls = join(dir, 'calls');
    const r = spawnSync('bash', ['-e', join(dir, 'step.sh')], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}`, CALLS: calls, REPO: 'o/r', RUN_URL: 'u', TITLE: 'T', SUMMARY: 'Why.', OPEN: '', ...env },
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return existsSync(calls) ? readFileSync(calls, 'utf8') : '';
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const hoursAgo = (h) => String(Math.floor(Date.now() / 1000) - h * 3600);

await test('a new alert is assigned when a login is given, and not otherwise', () => {
  assert.match(runAlert({ OUTCOME: 'failure', ASSIGNEE: 'octocat' }), /-f assignees\[\]=octocat/);
  assert.doesNotMatch(runAlert({ OUTCOME: 'failure', ASSIGNEE: '' }), /assignees/);
});

await test('a long outage comments once per quiet period, and recovery always closes', () => {
  const open = { OPEN: '12', QUIET_HOURS: '6' };
  assert.equal(runAlert({ ...open, OUTCOME: 'failure', UPDATED: hoursAgo(1) }), '');
  assert.match(runAlert({ ...open, OUTCOME: 'failure', UPDATED: hoursAgo(7) }), /issues\/12\/comments/);
  assert.match(runAlert({ ...open, OUTCOME: 'success', UPDATED: hoursAgo(1) }), /-X PATCH .*issues\/12 -f state=closed/);
  // Callers that set no quiet period comment every time, as before.
  assert.match(runAlert({ OPEN: '12', QUIET_HOURS: '0', OUTCOME: 'failure', UPDATED: hoursAgo(0) }), /issues\/12\/comments/);
});

await test('each alert title is found by the search that decides whether to close it', () => {
  const text = workflow('uptime.yml');
  const titles = [...text.matchAll(/^ {6}title: (.+)$/gm)].map((m) => m[1]);
  const searched = [...text.matchAll(/outputs\.open, '([^']+)'/g)].map((m) => m[1]);
  assert.equal(titles.length, 2);
  assert.equal(searched.length, 2);
  titles.forEach((title, i) => assert.ok(title.includes(searched[i]) && title.includes('(WEB-OPS-032)'), title));
});

if (failures) {
  console.error(`\n[uptime] ${failures} failure(s).`);
  process.exit(1);
}
console.log('\n[uptime] all passed.');
