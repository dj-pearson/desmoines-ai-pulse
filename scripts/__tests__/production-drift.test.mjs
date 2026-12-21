/**
 * Production behind main turns the check red, and an unreadable production is
 * never green (WEB-CI-042).
 *
 *   node scripts/__tests__/production-drift.test.mjs
 *
 * Runs the real command on a temporary checkout, against a local server that
 * answers the two Management API lists.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'js-yaml';
import { functionsIn, migrationsIn } from '../check-production-drift.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = join(ROOT, 'scripts', 'check-production-drift.mjs');
const REF = 'abcdefghijklmnopqrst';
const TOKEN = 'test-token-not-real';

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

const dir = mkdtempSync(join(tmpdir(), 'drift-'));
const put = (path) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), '');
};
put('supabase/migrations/20200101000001_first.sql');
put('supabase/migrations/20200101000002_second.sql');
put('supabase/functions/alpha/index.ts');
put('supabase/functions/beta/index.ts');
put('supabase/functions/_shared/index.ts');
put('supabase/functions/notes/README.md');

const LEDGER = [{ version: '20200101000001', name: 'first' }, { version: '20200101000002', name: 'second' }];
const FUNCTIONS = [{ slug: 'alpha', status: 'ACTIVE' }, { slug: 'beta', status: 'ACTIVE' }];

/** What production answers; a test overrides one list or status. */
let prod;
const requests = [];
const server = createServer((req, res) => {
  requests.push(`${req.method} ${req.url} ${req.headers.authorization}`);
  const [status, body] = req.url.endsWith('/database/migrations') ? prod.ledger : prod.functions;
  res.writeHead(status);
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const api = `http://127.0.0.1:${server.address().port}`;

/** Async, because the server it talks to lives in this process. */
function run({ ledger = [200, LEDGER], functions = [200, FUNCTIONS], env = {}, tree = dir, url = api } = {}) {
  prod = { ledger, functions };
  const output = join(dir, 'output');
  rmSync(output, { force: true });
  return new Promise((done) => {
    const child = spawn(process.execPath, [SCRIPT, '--tree', tree, '--api', url], {
      env: {
        ...process.env,
        SUPABASE_URL: `https://${REF}.supabase.co`,
        SUPABASE_ACCESS_TOKEN: TOKEN,
        GITHUB_OUTPUT: output,
        ...env,
      },
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (status) =>
      done({ status, out, reason: existsSync(output) ? readFileSync(output, 'utf8') : '' })
    );
  });
}

await test('production in step with the tree passes, on two authorised GETs', async () => {
  const r = await run();
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(requests.sort(), [
    `GET /v1/projects/${REF}/database/migrations Bearer ${TOKEN}`,
    `GET /v1/projects/${REF}/functions Bearer ${TOKEN}`,
  ]);
});

await test('an unapplied migration fails and the first missing one is named', async () => {
  const r = await run({ ledger: [200, LEDGER.slice(1)] });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /::error::Migrations: 1 released.*first is 20200101000001_first\.sql/);
});

await test('negative control: a newer migration file nobody applied turns a green tree red', async () => {
  const fake = 'supabase/migrations/20200101000003_fake_newer.sql';
  assert.equal((await run()).status, 0);
  put(fake);
  try {
    const r = await run();
    assert.equal(r.status, 1, r.out);
    assert.match(r.reason, /^reason=.*first is 20200101000003_fake_newer\.sql/);
  } finally {
    rmSync(join(dir, fake));
  }
});

await test('migrations applied ahead of the release are reported and do not fail', async () => {
  const r = await run({ ledger: [200, [...LEDGER, { version: '20200101000009' }]] });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /1 applied migration\(s\) that are not in this tree/);
});

await test('a function directory with no deployed function, or a removed one, fails', async () => {
  for (const list of [FUNCTIONS.slice(0, 1), [FUNCTIONS[0], { slug: 'beta', status: 'REMOVED' }]]) {
    const r = await run({ functions: [200, list] });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /::error::Functions: 1 released function\(s\) are not deployed: beta\./);
  }
});

await test('an answer that cannot be read is Unavailable, never a pass', async () => {
  for (const [ledger, why] of [
    [[403, {}], /HTTP 403.*database_migrations_read/],
    [[500, {}], /HTTP 500/],
    [[200, 'not json'], /not a list/],
    [[200, { message: 'x' }], /not a list/],
    [[200, []], /empty/],
  ]) {
    const r = await run({ ledger });
    assert.equal(r.status, 2, r.out);
    assert.match(r.reason, /^reason=Migrations: Unavailable - /);
    assert.match(r.reason, why);
    // The list that was read is still judged.
    assert.match(r.reason, /Functions: All 2/);
  }
});

await test('drift found in one list is not hidden by the other being unreadable', async () => {
  const r = await run({ ledger: [500, {}], functions: [200, FUNCTIONS.slice(1)] });
  assert.equal(r.status, 1, r.out);
  assert.match(r.reason, /Unavailable.*not deployed: alpha/);
});

await test('no token, no URL, an unreachable API or an empty checkout is Unavailable', async () => {
  for (const [options, why] of [
    [{ env: { SUPABASE_ACCESS_TOKEN: '' } }, /SUPABASE_ACCESS_TOKEN is not set/],
    [{ env: { SUPABASE_URL: '' } }, /SUPABASE_URL is not set/],
    [{ url: 'http://127.0.0.1:1' }, /request failed/],
    [{ tree: join(dir, 'nowhere') }, /no migrations found/],
  ]) {
    const r = await run(options);
    assert.equal(r.status, 2, r.out);
    assert.match(r.reason, why);
    assert.doesNotMatch(r.out, new RegExp(TOKEN));
  }
});

await test("this repo's own migrations and functions are all seen", () => {
  assert.ok(migrationsIn(ROOT).length > 500);
  const functions = functionsIn(ROOT);
  assert.ok(functions.length > 150);
  assert.ok(!functions.some((f) => f.startsWith('_')));
});

await test('the workflow compares with main and alerts on anything but success', () => {
  const { jobs } = load(readFileSync(join(ROOT, '.github', 'workflows', 'production-drift.yml'), 'utf8'));
  const checkouts = jobs.check.steps.filter((s) => s.uses?.startsWith('actions/checkout')).map((s) => s.with);
  assert.equal(checkouts[0].ref, undefined);
  assert.equal(checkouts[1].ref, 'main');
  const drift = jobs.check.steps.find((s) => s.id === 'drift');
  assert.ok(drift.run.endsWith(`--tree ${checkouts[1].path}`), drift.run);
  assert.equal(jobs.check['continue-on-error'] ?? drift['continue-on-error'], undefined);
  assert.equal(jobs.alert.uses, './.github/workflows/run-alert.yml');
  assert.equal(jobs.alert.if, '${{ !cancelled() }}');
  assert.equal(jobs.alert.with.outcome, '${{ needs.check.result }}');
  assert.match(jobs.alert.with.summary, /needs\.check\.outputs\.reason \|\| 'Unavailable - /);
});

server.close();
rmSync(dir, { recursive: true, force: true });

if (failures) {
  console.error(`\n[production-drift] ${failures} failure(s).`);
  process.exit(1);
}
console.log('\n[production-drift] all passed.');
