/**
 * A deploy that ships something broken is caught, and the issue says what to go
 * back to (WEB-OPS-037).
 *
 *   node scripts/__tests__/post-deploy.test.mjs
 *
 * Runs the real commands against one local server that stands in for the edge
 * gateway, the GitHub API and the old builds, then evaluates the conditions in
 * the workflow files against events shaped like the ones GitHub sends. The
 * redirect-loop case is in uptime.test.mjs, with the script it belongs to.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'js-yaml';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const workflow = (name) => load(readFileSync(join(ROOT, '.github', 'workflows', name), 'utf8'));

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

let routes = {};
let requests = [];
const server = createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  requests.push({ method: req.method, path: pathname, url: req.url, auth: req.headers.authorization });
  const route = routes[`${req.method} ${pathname}`] ?? routes[pathname] ?? [404, ''];
  const [status, body = ''] = typeof route === 'function' ? route() : route;
  res.writeHead(status);
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

function run(script, args, table, env = {}) {
  routes = table;
  requests = [];
  const dir = mkdtempSync(join(tmpdir(), 'post-deploy-'));
  const output = join(dir, 'output');
  return new Promise((done) => {
    const child = spawn(process.execPath, [join(ROOT, 'scripts', script), ...args], {
      env: {
        ...process.env,
        NODE_USE_ENV_PROXY: '',
        GITHUB_OUTPUT: output,
        GITHUB_API_URL: `${origin}/gh`,
        GITHUB_REPOSITORY: 'o/r',
        GH_TOKEN: 't',
        PAGES_BUILD_ORIGIN: `${origin}/build-{id}`,
        VITE_SUPABASE_URL: origin,
        VITE_SUPABASE_ANON_KEY: 'k',
        ...env,
      },
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (status) => {
      const written = existsSync(output) ? readFileSync(output, 'utf8') : '';
      rmSync(dir, { recursive: true, force: true });
      done({ status, out, output: Object.fromEntries(written.split('\n').filter(Boolean).map((l) => l.split(/=(.*)/s).slice(0, 2))) });
    });
  });
}

const fnPath = (name) => `/functions/v1/${name}`;
const GATEWAY = {
  [`OPTIONS ${fnPath('og-image')}`]: [204],
  [`OPTIONS ${fnPath('stripe-webhook')}`]: [405],
  [`OPTIONS ${fnPath('api-events')}`]: [204],
  [`GET ${fnPath('api-events')}`]: [200, '{"events":[]}'],
};
const probe = (names, broken = {}, env) => run('check-deployed-functions.mjs', names, { ...GATEWAY, ...broken }, env);

await test('functions that start pass, and a refused method counts as started', async () => {
  const r = await probe(['og-image', 'stripe-webhook', 'api-events']);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.output.reason, '');
});

await test('a function outside the read list gets one OPTIONS and no key, never a request that could start work', async () => {
  await probe(['og-image', 'api-events']);
  assert.deepEqual(requests.filter((r) => r.path === fnPath('og-image')), [
    { method: 'OPTIONS', path: fnPath('og-image'), url: fnPath('og-image'), auth: undefined },
  ]);
  const read = requests.find((r) => r.method === 'GET');
  assert.equal(read.url, `${fnPath('api-events')}?limit=1`);
  assert.equal(read.auth, 'Bearer k');
});

await test('a function that is missing, does not boot or fails its read turns the run red and is named', async () => {
  const r = await probe(['og-image', 'stripe-webhook', 'api-events', 'gone'], {
    [`OPTIONS ${fnPath('og-image')}`]: [503],
    [`GET ${fnPath('api-events')}`]: [500],
  });
  assert.equal(r.status, 1, r.out);
  assert.equal(r.output.failing, 'og-image api-events gone');
  assert.equal(
    r.output.reason,
    'Edge function og-image answered OPTIONS with HTTP 503. Edge function api-events returned HTTP 500. Edge function gone answered OPTIONS with HTTP 404.',
  );
});

await test('one slow start is forgiven on the second try, a lasting one is not', async () => {
  let calls = 0;
  const recovering = { [`OPTIONS ${fnPath('og-image')}`]: () => (++calls === 1 ? [503] : [204]) };
  const ok = await probe(['--retry-after', '0', 'og-image'], recovering);
  assert.equal(ok.status, 0, ok.out);
  assert.equal(ok.output.failing, '');
  assert.equal((await probe(['--retry-after', '0', 'og-image'], { [`OPTIONS ${fnPath('og-image')}`]: [503] })).status, 1);
});

await test('checking nothing is a failure, not a pass', async () => {
  assert.match((await probe([])).output.reason, /^Unavailable - no function was named/);
  const noKey = await probe(['og-image'], {}, { VITE_SUPABASE_ANON_KEY: '' });
  assert.equal(noKey.status, 1);
  assert.match(noKey.output.reason, /^Unavailable - /);
  assert.equal((await probe(['../rest'])).status, 1);
});

// --- What to go back to -----------------------------------------------------

/** Three releases on main, newest first, each with develop as its second parent. */
const commit = (sha, parent) => ({ sha, parents: [{ sha: parent }, { sha: 'develop' }] });
const build = (id, at, conclusion = 'success') => ({
  app: { slug: 'cloudflare-workers-and-pages' }, conclusion, external_id: id, completed_at: at, details_url: `https://dash.invalid/${id}`,
});
const runs = (...list) => [200, { check_runs: list }];
const page = (path, body = '') =>
  [200, `<link rel="canonical" href="https://desmoinesinsider.com${path}"/><h1>Heading</h1>${body}`];
/** An old build at its own address: lists work, but no detail page is served there. */
const oldBuild = (id, events = '<a href="/events/jazz-2020-03-02">Jazz</a>') => ({
  [`/build-${id}/`]: page('/', '<script type="module" src="/static/abc12345/index-1.js"></script>'),
  [`/build-${id}/static/abc12345/index-1.js`]: [200, 'export{}'],
  [`/build-${id}/events`]: page('/events', events),
  [`/build-${id}/restaurants`]: page('/restaurants', '<a href="/restaurants/alba">Alba</a>'),
  [`/build-${id}/sitemap.xml`]: [200, '<loc>https://x.invalid/sitemap-restaurants.xml</loc>'],
  [`/build-${id}/sitemap-restaurants.xml`]: [200, '<loc>https://x.invalid/restaurants/alba</loc>'],
});
const HISTORY = {
  '/gh/repos/o/r/commits/main': [200, commit('ccc', 'bbb')],
  '/gh/repos/o/r/commits/bbb': [200, commit('bbb', 'aaa')],
  '/gh/repos/o/r/commits/aaa': [200, { sha: 'aaa', parents: [] }],
  // The daily rebuild builds the same commit again.
  '/gh/repos/o/r/commits/ccc/check-runs': runs(build('c1111111-x', '2020-03-03T00:00:00Z'), build('c2222222-x', '2020-03-04T00:00:00Z')),
  '/gh/repos/o/r/commits/bbb/check-runs': runs(build('b1111111-x', '2020-03-02T00:00:00Z'), build('b0000000-x', '2020-03-02T01:00:00Z', 'failure')),
  '/gh/repos/o/r/commits/aaa/check-runs': runs(build('a1111111-x', '2020-03-01T00:00:00Z')),
  '/rest/v1/events': [200, [{ id: 1 }]],
  '/functions/v1/version-check': [200, { minSupportedVersion: '1.0.0' }],
  ...oldBuild('c1111111'),
  ...oldBuild('b1111111'),
  ...oldBuild('a1111111'),
};
const pages = async (id, changed = {}) => {
  const r = await run('find-rollback-target.mjs', ['pages', id], { ...HISTORY, ...changed });
  assert.equal(r.status, 0, r.out);
  return r.output.rollback;
};

await test('the newest earlier build is named, with its link', async () => {
  const text = await pages('c2222222-x');
  assert.match(text, /^Failing deployment: c2222222-x\. Previous good deployment: c1111111-x \(commit ccc/);
  assert.match(text, /https:\/\/dash\.invalid\/c1111111-x/);
  assert.ok(!requests.some((r) => r.path.includes('develop')), 'walked into develop, whose builds are previews');
});

await test('an earlier build that is broken too is passed over', async () => {
  const text = await pages('c2222222-x', oldBuild('c1111111', ''));
  assert.match(text, /Previous good deployment: b1111111-x /);
});

await test('with no id the newest build is the failing one', async () => {
  assert.match(await pages(''), /^Failing deployment: c2222222-x\. Previous good deployment: c1111111-x/);
});

await test('when the database is down, no build is offered as a way out', async () => {
  const text = await pages('c2222222-x', { '/rest/v1/events': [503] });
  assert.match(text, /None of the 3 builds before it passes .* a rollback would not fix it/);
  assert.doesNotMatch(text, /Previous good/);
});

await test('a lookup that fails says so and does not hide the alert', async () => {
  assert.match(await pages('c2222222-x', { '/gh/repos/o/r/commits/main': [403] }), /^Rollback target: Unavailable - GitHub returned HTTP 403/);
});

const edge = async (...args) => {
  const table = { '/gh/repos/o/r/actions/workflows/deploy-edge-functions.yml/runs': [200, { workflow_runs: [{ head_sha: 'good123' }] }] };
  return (await run('find-rollback-target.mjs', ['edge', ...args], table)).output.rollback;
};

await test('an edge rollback names the last green commit and only the failing functions', async () => {
  assert.match(await edge('bad456', 'og-image', 'weather'), /^Deployed from commit bad456\..* -f functions="og-image weather" -f source_ref=good123 /);
  assert.match(requests[0].url, /branch=main&event=push&status=success/);
  assert.doesNotMatch(await edge('bad456'), /gh workflow run/);
});

server.close();

// --- When the workflows run -------------------------------------------------

/** Evaluates one ${{ }} expression. The operators used here mean the same in JavaScript. */
function evaluate(expression, scope) {
  const js = String(expression).trim().replace(/^\$\{\{([\s\S]*)\}\}$/, '$1');
  const all = { contains: (list, x) => list.includes(x), fromJSON: JSON.parse, cancelled: () => false, ...scope };
  return new Function(...Object.keys(all), `return (${js});`)(...Object.values(all));
}

await test('only a finished production build from Cloudflare starts the check', () => {
  const runsFor = (change = {}, branch = 'main') =>
    evaluate(workflow('post-deploy.yml').jobs.probe.if, {
      github: {
        event_name: 'check_run',
        event: { check_run: { app: { slug: 'cloudflare-workers-and-pages' }, conclusion: 'success', check_suite: { head_branch: branch }, ...change } },
      },
    });
  assert.equal(runsFor(), true);
  assert.equal(runsFor({ conclusion: 'failure' }), true);
  assert.equal(runsFor({ conclusion: 'skipped' }), false);
  assert.equal(runsFor({}, 'develop'), false);
  assert.equal(runsFor({ app: { slug: 'supabase' } }), false);
});

await test('an edge run alerts on a failed deploy or check, and stays silent when it deployed nothing', () => {
  const { alert } = workflow('deploy-edge-functions.yml').jobs;
  const verdict = (deploy, probed) => {
    const scope = { needs: { deploy: { result: deploy }, probe: { result: probed } } };
    return evaluate(alert.if, scope) && evaluate(alert.with.outcome, scope);
  };
  assert.equal(verdict('success', 'success'), 'success');
  assert.equal(verdict('success', 'failure'), 'failure');
  assert.equal(verdict('failure', 'success'), 'failure');
  assert.equal(verdict('failure', 'skipped'), 'failure');
  assert.equal(verdict('success', 'skipped'), false);
});

await test('every output an alert reads is one that its job sets', () => {
  for (const name of ['post-deploy.yml', 'deploy-edge-functions.yml', 'prerender-rebuild.yml']) {
    const { jobs } = workflow(name);
    const used = [...JSON.stringify(jobs).matchAll(/needs\.(\w+)\.outputs\.(\w+)/g)];
    assert.ok(used.length > 0, name);
    for (const [, job, output] of used) assert.ok(jobs[job].outputs?.[output], `${name}: ${job}.${output}`);
    for (const job of Object.values(jobs)) {
      for (const [, id] of JSON.stringify(job.outputs ?? {}).matchAll(/steps\.(\w+)\./g)) {
        assert.ok(job.steps.some((s) => s.id === id), `${name}: no step with id ${id}`);
      }
    }
  }
});

if (failures) {
  console.error(`\n[post-deploy] ${failures} failure(s).`);
  process.exit(1);
}
console.log('\n[post-deploy] all passed.');
