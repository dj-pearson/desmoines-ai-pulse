/**
 * The daily rebuild cannot be green when nothing was rebuilt (WEB-OPS-047).
 *
 *   node scripts/__tests__/prerender-rebuild.test.mjs
 *
 * Judges recorded-shape pages with the freshness check, runs its CLI against a
 * local server, and runs the real shell of the deploy-hook step and of the
 * shared alert workflow against stub `curl` and `gh` commands.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { centralDate, judgePage } from '../check-live-freshness.mjs';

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

/** The shape production serves, reduced to the parts that matter. */
const page = (heading, built) =>
  `<html><head><meta name="build-timestamp" content="${built}"/></head><body>` +
  `<h1 class="text-3xl font-bold">${heading}</h1>` +
  `<p>Weekly bingo, recurring until December 7, 2026.</p></body></html>`;

const NOW = new Date('2026-12-07T13:20:00Z');
const SINCE = new Date('2026-12-07T13:00:00Z');
const NEW_BUILD = '2026-12-07T13:06:00.000Z';
const STALE = page('Events in Des Moines: Sunday, December 6, 2026', '2026-12-06T19:25:23.046Z');
const FRESH = page('Events in Des Moines: Monday, December 7, 2026', NEW_BUILD);

await test("a page headed with today's date passes", () => {
  assert.equal(judgePage(FRESH, { now: NOW, since: SINCE }).fresh, true);
  assert.equal(judgePage(FRESH, { now: NOW }).fresh, true);
});

await test("yesterday's page fails even though its text mentions today's date", () => {
  const verdict = judgePage(STALE, { now: NOW });
  assert.equal(verdict.fresh, false);
  assert.match(verdict.reason, /December 6, 2026.*December 7, 2026/);
});

await test('a new build that baked in the wrong date, or none, fails', () => {
  const wrong = page('Events in Des Moines: Sunday, December 6, 2026', NEW_BUILD);
  assert.equal(judgePage(wrong, { now: NOW, since: SINCE }).fresh, false);
  assert.equal(judgePage(page('Events Today in Des Moines', NEW_BUILD), { now: NOW, since: SINCE }).fresh, false);
  assert.equal(judgePage('<html></html>', { now: NOW }).fresh, false);
});

await test('an earlier deploy the same day does not count as the triggered build', () => {
  const earlier = page('Events in Des Moines: Monday, December 7, 2026', '2026-12-07T09:00:00.000Z');
  assert.equal(judgePage(earlier, { now: NOW }).fresh, true);
  assert.equal(judgePage(earlier, { now: NOW, since: SINCE }).fresh, false);
  assert.equal(judgePage(FRESH.replace(/<meta[^>]*>/, ''), { now: NOW, since: SINCE }).fresh, false);
});

await test('"today" is the Central day, not the UTC one', () => {
  assert.equal(centralDate(new Date('2026-12-08T03:00:00Z')), 'December 7, 2026');
  assert.equal(centralDate(new Date('2026-12-08T06:30:00Z')), 'December 8, 2026');
});

const SCRIPT = join(ROOT, 'scripts', 'check-live-freshness.mjs');
/** Async, because the server it talks to lives in this process. */
const cli = (...args) =>
  new Promise((done) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { env: { ...process.env, GITHUB_OUTPUT: '' } });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (status) => done({ status, out }));
  });

await test('the command exits 0 on a fresh page, 1 on a stale one, a 500 or a blank --since', async () => {
  let reply = [200, ''];
  const server = createServer((_req, res) => {
    res.writeHead(reply[0]);
    res.end(reply[1]);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const site = `http://127.0.0.1:${server.address().port}`;
  try {
    // Relative to the real clock: the command reads it.
    const today = page(`Events in Des Moines: ${centralDate(new Date())}`, new Date().toISOString());
    reply = [200, today];
    assert.equal((await cli('--site', site)).status, 0);
    assert.equal((await cli('--site', site, '--since', '')).status, 1);
    reply = [500, today];
    assert.equal((await cli('--site', site)).status, 1);
    reply = [200, page('Events in Des Moines: Sunday, December 20, 2020', '2020-12-20T00:00:00Z')];
    const stale = await cli('--site', site);
    assert.equal(stale.status, 1);
    assert.match(stale.out, /::error::.*December 20, 2020/);
  } finally {
    server.close();
  }
});

/** The de-indented `run: |` block of a named step. */
function stepScript(text, name) {
  const lines = text.split('\n');
  const step = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  assert.ok(step >= 0, `no step named "${name}"`);
  const run = lines.findIndex((l, i) => i > step && l.trim() === 'run: |');
  const indent = lines[run].indexOf('run:');
  const end = lines.findIndex((l, i) => i > run && l.trim() !== '' && l.search(/\S/) <= indent);
  return lines.slice(run + 1, end < 0 ? undefined : end).map((l) => l.slice(indent + 2)).join('\n');
}

/** Runs a step the way Actions does (bash -e), with `stub` first on PATH. */
function runStep(script, stub, env) {
  const dir = mkdtempSync(join(tmpdir(), 'rebuild-'));
  try {
    writeFileSync(join(dir, stub.name), `#!/usr/bin/env bash\n${stub.body}\n`);
    chmodSync(join(dir, stub.name), 0o755);
    writeFileSync(join(dir, 'step.sh'), script);
    const output = join(dir, 'output');
    const calls = join(dir, 'calls');
    const r = spawnSync('bash', ['-e', join(dir, 'step.sh')], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}`, GITHUB_OUTPUT: output, CALLS: calls, ...env },
    });
    const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');
    return { status: r.status, out: r.stdout + r.stderr, output: read(output), calls: read(calls) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const hook = stepScript(workflow('prerender-rebuild.yml'), 'POST the deploy hook');
const curl = { name: 'curl', body: 'echo called >> "$CALLS"; printf "%s" "$HTTP"' };

await test('no hook secret fails the run and names issue #507', () => {
  const r = runStep(hook, curl, { DEPLOY_HOOK: '' });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /::error::.*#507/);
  assert.match(r.output, /^reason=.*#507/m);
  assert.equal(r.calls, '');
});

await test('an accepted hook passes on the time it fired; a refused one fails', () => {
  const ok = runStep(hook, curl, { DEPLOY_HOOK: 'https://hook.invalid', HTTP: '200' });
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.output, /^triggered=true$/m);
  assert.ok(!Number.isNaN(Date.parse(/^triggered_at=(.+)$/m.exec(ok.output)?.[1])), ok.output);
  assert.notEqual(runStep(hook, curl, { DEPLOY_HOOK: 'https://hook.invalid', HTTP: '404' }).status, 0);
});

await test('the deployment id is read from the hook answer, and a run without one still passes', () => {
  const id = 'b1dee592-277d-4bea-bf81-9164e7a988f2';
  const answer = (body) => {
    const dir = mkdtempSync(join(tmpdir(), 'hook-'));
    try {
      return runStep(hook.replaceAll('/tmp/', `${dir}/`), { name: 'curl', body: `printf '%s' '${body}' > "$3"; printf 200` }, { DEPLOY_HOOK: 'https://hook.invalid' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  assert.match(answer(`{"result":{"id":"${id}"},"success":true}`).output, new RegExp(`^deployment=${id}$`, 'm'));
  const none = answer('{"success":true}');
  assert.equal(none.status, 0, none.out);
  assert.match(none.output, /^deployment=$/m);
});

const alert = stepScript(workflow('run-alert.yml'), 'Open, comment on or close the issue');
const gh = { name: 'gh', body: 'if [[ "$2" == *"?state=open"* ]]; then printf "%s" "$OPEN"; else echo "$@" >> "$CALLS"; fi' };
const runAlert = (OUTCOME, OPEN) =>
  runStep(alert, gh, { REPO: 'o/r', RUN_URL: 'https://run.invalid/1', TITLE: 'T', SUMMARY: 'Why.', OUTCOME, OPEN });

await test('a failure opens one issue, then comments on it; a green run closes it', () => {
  const opened = runAlert('failure', '');
  assert.equal(opened.status, 0, opened.out);
  assert.match(opened.calls, /^api repos\/o\/r\/issues -f title=T -f body=Failed on .*Why\. Run: https:\/\/run\.invalid\/1/);
  assert.match(opened.calls, /labels\[\]=agent-work/);

  const again = runAlert('cancelled', '12').calls;
  assert.match(again, /^api repos\/o\/r\/issues\/12\/comments/);
  assert.doesNotMatch(again, /title=|state=closed/);

  assert.match(runAlert('success', '12').calls, /-X PATCH repos\/o\/r\/issues\/12 -f state=closed/);
  const quiet = runAlert('success', '');
  assert.equal(quiet.status, 0, quiet.out);
  assert.equal(quiet.calls, '');
});

await test('both scheduled workflows use the shared alert and carry no copy of it', () => {
  for (const name of ['event-crawler.yml', 'prerender-rebuild.yml']) {
    assert.match(workflow(name), /^ {4}uses: \.\/\.github\/workflows\/run-alert\.yml$/m, name);
    assert.doesNotMatch(workflow(name), /gh api/, name);
  }
});

if (failures) {
  console.error(`\n[prerender-rebuild] ${failures} failure(s).`);
  process.exit(1);
}
console.log('\n[prerender-rebuild] all passed.');
