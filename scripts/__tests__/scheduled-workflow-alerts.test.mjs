/**
 * A red scheduled workflow tells somebody (WEB-OPS-028).
 *
 *   node scripts/__tests__/scheduled-workflow-alerts.test.mjs
 *
 * Runs the real shell of the weekend-article and stale-openings steps the way
 * Actions does (`bash -e`, no pipefail) against a stub `npx`, then checks the
 * alert wiring. The issue open/comment/close shell of run-alert.yml itself is
 * exercised in prerender-rebuild.test.mjs.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'js-yaml';

const DIR = join(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'), '.github', 'workflows');
const workflow = (name) => load(readFileSync(join(DIR, name), 'utf8'));

let failures = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures++;
    console.error(`  FAIL  ${name}\n        ${err.message}`);
  }
}

function runStep(job, stepName, npxBody, env = {}) {
  const step = job.steps.find((s) => s.name === stepName);
  assert.ok(step?.run, `no step "${stepName}"`);
  const dir = mkdtempSync(join(tmpdir(), 'alerts-'));
  try {
    writeFileSync(join(dir, 'npx'), `#!/usr/bin/env bash\n${npxBody}\n`);
    chmodSync(join(dir, 'npx'), 0o755);
    // The publish step logs to /tmp; keep parallel runs of this suite apart.
    writeFileSync(join(dir, 'step.sh'), step.run.replaceAll('/tmp/', `${dir}/`));
    const output = join(dir, 'output');
    const r = spawnSync('bash', ['-e', join(dir, 'step.sh')], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${dir}${delimiter}${process.env.PATH}`,
        RUNNER_TEMP: dir,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: join(dir, 'summary'),
        INPUT_DATE: '',
        DRY_RUN: '',
        ...env,
      },
    });
    const detail = existsSync(output) ? /^detail=(.*)$/m.exec(readFileSync(output, 'utf8'))?.[1] : undefined;
    return { status: r.status, out: r.stdout + r.stderr, detail };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const weekend = workflow('weekend-article.yml');
const publish = (npx, env) => runStep(weekend.jobs.publish, 'Build and publish', npx, env);

test('a publish that fails is a red run, and one that works is green', () => {
  const db = { SUPABASE_DB_URL: 'postgres://stub.invalid/db' };
  assert.notEqual(publish('echo "psql failed" >&2; exit 1', db).status, 0);
  const ok = publish('echo "Published https://example.invalid/articles/a"', db);
  assert.equal(ok.status, 0, ok.out);
});

test('a missing SUPABASE_DB_URL is red and names the secret for the issue', () => {
  const r = publish('echo should-not-run', { SUPABASE_DB_URL: '' });
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.out, /should-not-run/);
  assert.match(r.detail, /SUPABASE_DB_URL/);
});

const stale = workflow('stale-openings-check.yml');
const check = (npx) => runStep(stale.jobs.check, 'Flag stale upcoming restaurants', npx);
const SUMMARY = (n) => `echo "[stale-openings] 3 upcoming restaurant row(s), ${n} need a person to check, 0 handled by automation"`;

test('flagged restaurants fail the run and are named in the issue', () => {
  const r = check(
    `${SUMMARY(2)}; echo "  /restaurants/a-place  announced  Google business_status is OPERATIONAL"; ` +
      'echo "  /restaurants/b-place  opening_soon  opening_date has passed"; exit 1',
  );
  assert.notEqual(r.status, 0);
  assert.match(r.detail, /\/restaurants\/a-place .*;\/restaurants\/b-place /);
});

test('a clean check is green; one that read nothing is not', () => {
  const clean = check(SUMMARY(0));
  assert.equal(clean.status, 0, clean.out);
  const skipped = check('echo "keys not set; skipping." >&2; exit 0');
  assert.notEqual(skipped.status, 0);
  assert.match(skipped.detail, /^Unavailable - /);
});

test('both pass their job result to the shared alert, and a dry run never does', () => {
  for (const [wf, job, output] of [[weekend, 'publish', 'publish'], [stale, 'check', 'stale']]) {
    const { alert } = wf.jobs;
    assert.equal(alert.uses, './.github/workflows/run-alert.yml');
    assert.equal(alert.needs, job);
    assert.equal(alert.permissions.issues, 'write');
    assert.equal(alert.with.outcome, `\${{ needs.${job}.result }}`);
    assert.match(alert.with.summary, new RegExp(`needs\\.${job}\\.outputs\\.detail`));
    assert.equal(wf.jobs[job].outputs.detail, `\${{ steps.${output}.outputs.detail }}`);
    assert.match(alert.if, /^\$\{\{ !cancelled\(\)/);
  }
  assert.match(weekend.jobs.alert.if, /github\.event\.inputs\.dry_run != 'true'/);
});

/** Scheduled workflows that still go red silently. Shrink this; don't add to it. */
const NO_ALERT_YET = new Set([
  'backmerge.yml',
  'codeql.yml',
  'dependency-scan.yml',
  'dependency-update.yml',
  'mobile-tls-probe.yml',
  'pq-tls.yml',
  'secret-history-scan.yml',
]);
/** Opens its own issue, with a report file as the body. */
const OWN_ALERT = new Set(['future-clock-tests.yml']);

test('every other scheduled workflow alerts, each under its own issue title', () => {
  const titles = [];
  const silent = [];
  for (const name of readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f))) {
    const wf = workflow(name);
    if (!wf.on?.schedule) continue;
    const alerts = Object.values(wf.jobs).filter((j) => j.uses === './.github/workflows/run-alert.yml');
    titles.push(...alerts.map((j) => j.with.title));
    if (!alerts.length && !OWN_ALERT.has(name) && !NO_ALERT_YET.has(name)) silent.push(name);
  }
  assert.ok(titles.length >= 8, `found only ${titles.length} alert(s)`);
  assert.deepEqual(silent, [], 'scheduled with no failure alert');
  assert.equal(new Set(titles).size, titles.length, `duplicate title in ${titles.join(' | ')}`);
});

if (failures) {
  console.error(`\n[scheduled-workflow-alerts] ${failures} failure(s).`);
  process.exit(1);
}
console.log('\n[scheduled-workflow-alerts] all passed.');
