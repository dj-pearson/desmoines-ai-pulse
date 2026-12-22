/**
 * Runs the steps of rls-config-audit.yml the way Actions would (WEB-OPS-036).
 *
 *   node scripts/__tests__/rls-config-audit-workflow.test.mjs
 *
 * The audit is a list of production monitors in one job. Its first red step
 * used to stop the job, so one known failure hid every later check. This takes
 * the real `run` scripts and `if` conditions out of the workflow, executes them
 * against stub checks that record being called, and forces one to fail.
 */
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import yaml from 'js-yaml';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const workflow = yaml.load(readFileSync(join(ROOT, '.github/workflows/rls-config-audit.yml'), 'utf8'));
const STEPS = workflow.jobs.audit.steps.filter((s) => s.run);
const CHECKS = [...new Set(STEPS.flatMap((s) => [...s.run.matchAll(/scripts\/(check-[\w-]+\.\w+)/g)].map((m) => m[1])))];

let bad = 0;
const ck = (name, ok, detail = '') => {
  console.log((ok ? '  ok    ' : '  FAIL  ') + name + (ok || !detail ? '' : '\n        ' + detail));
  if (!ok) bad++;
};

/** Just enough of the Actions expression language for this file's `if`s. */
function shouldRun(step, outcomes, jobFailed) {
  if (step.if === undefined) return !jobFailed;
  const expr = String(step.if).replace(/^\$\{\{|\}\}$/g, '').trim();
  return expr.split('&&').every((part) => {
    const t = part.trim();
    if (t === '!cancelled()' || t === 'always()') return true;
    const m = t.match(/^steps\.([\w-]+)\.outcome == 'success'$/);
    if (!m) throw new Error(`unsupported condition: ${t}`);
    return outcomes[m[1]]?.outcome === 'success';
  });
}

/** `fail` maps a stub name to its exit code; `say` maps one to its output. */
function runJob({ steps = STEPS, fail = {}, say = {}, unset = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'audit-'));
  try {
    for (const d of ['bin', 'scripts', 'docs', 'runner']) mkdirSync(join(dir, d));
    writeFileSync(join(dir, 'docs/rls-audit-findings.json'), '{"findingKeys":[]}');
    writeFileSync(join(dir, 'docs/security-config-baseline.json'), '{}');
    const calls = join(dir, 'calls.log');
    writeFileSync(calls, '');
    const stub = (name) =>
      `echo "${name}" >> "${calls}"; echo "${say[name] ?? ''}"; exit ${fail[name] ?? 0}\n`;
    // npx tsx scripts/x.ts dispatches to the stub for x.ts.
    writeFileSync(join(dir, 'bin/npx'), '#!/bin/bash\nexec bash "scripts/$(basename "$2").stub"\n', { mode: 0o755 });
    for (const n of ['npm', 'curl']) writeFileSync(join(dir, 'bin', n), '#!/bin/bash\n' + stub(n), { mode: 0o755 });
    for (const f of [...CHECKS, 'audit-rls.ts', 'security-config-snapshot.ts']) {
      if (f.endsWith('.sh')) writeFileSync(join(dir, 'scripts', f), stub(f));
      else {
        writeFileSync(join(dir, 'scripts', `${f}.stub`), stub(f));
        writeFileSync(
          join(dir, 'scripts', f),
          `import { spawnSync } from 'node:child_process';\n` +
            `process.exit(spawnSync('bash', ['scripts/${f}.stub'], { stdio: 'inherit' }).status);\n`,
        );
      }
    }

    const outcomes = {};
    const summaryFile = join(dir, 'summary.md');
    writeFileSync(summaryFile, '');
    let jobFailed = false;
    for (const step of steps) {
      const outFile = join(dir, 'output');
      writeFileSync(outFile, '');
      let outcome = 'skipped';
      if (shouldRun(step, outcomes, jobFailed)) {
        const env = {
          PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
          RUNNER_TEMP: join(dir, 'runner'),
          GITHUB_OUTPUT: outFile,
          GITHUB_STEP_SUMMARY: summaryFile,
        };
        for (const [k, v] of Object.entries(step.env ?? {})) {
          const secret = String(v).match(/secrets\.(\w+)/)?.[1];
          env[k] = secret ? (unset.includes(secret) ? '' : `stub-${secret}`) : JSON.stringify(outcomes);
        }
        const r = spawnSync('bash', ['-e', '-c', step.run], { cwd: dir, env, encoding: 'utf8' });
        outcome = r.status === 0 ? 'success' : 'failure';
        if (outcome === 'failure') jobFailed = true;
      }
      const outputs = Object.fromEntries(
        readFileSync(outFile, 'utf8').split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
      );
      if (step.id) outcomes[step.id] = { outputs, outcome, conclusion: outcome };
    }
    return {
      calls: readFileSync(calls, 'utf8').split('\n').filter(Boolean),
      summary: readFileSync(summaryFile, 'utf8'),
      detail: outcomes.summary?.outputs.detail,
      jobFailed,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const missing = (r) => CHECKS.filter((c) => !r.calls.includes(c));

ck('the workflow still lists its 12 checks', CHECKS.length >= 12, CHECKS.join(', '));
ck('each check script exists', CHECKS.every((c) => existsSync(join(ROOT, 'scripts', c))));

{
  const r = runJob();
  ck('all green: every check ran and the job passed', !r.jobFailed && missing(r).length === 0, missing(r).join(', '));
  ck('all green: drift is reported', r.calls.includes('curl'));
  ck('all green: nothing to alert on', r.detail === '', r.detail);
}

for (const first of [CHECKS[0], 'check-edge-deploys.ts']) {
  const r = runJob({ fail: { [first]: 1 } });
  ck(`${first} red: every other check still ran`, missing(r).length === 0, 'never ran: ' + missing(r).join(', '));
  ck(`${first} red: the job is red`, r.jobFailed);
}

{
  const r = runJob({ fail: { 'check-anon-exposure.ts': 1, 'check-cron-health.ts': 1 } });
  ck('the alert names every failing check', r.detail === 'Failing: anon-read-exposure, cron-health.', r.detail);
  ck('the summary lists fails and passes', /\| anon-read-exposure \| FAIL \|/.test(r.summary) && /\| cron-targets \| pass \|/.test(r.summary), r.summary);
}

{
  const r = runJob({ unset: ['SUPABASE_SERVICE_ROLE_KEY'] });
  ck('a missing credential is Unavailable and red, not a pass',
    r.jobFailed && /\| cron-health \| Unavailable - not set: SUPABASE_SERVICE_ROLE_KEY \|/.test(r.summary), r.summary);
  ck('a check missing its credential does not run', !r.calls.includes('check-cron-health.ts'));
}

{
  const r = runJob({ say: { 'check-sitemap-freshness.ts': 'Unavailable - fetch failed' } });
  ck('a check that says it could not measure is not listed as a pass', /\| sitemap-freshness \| Unavailable - fetch failed \|/.test(r.summary), r.summary);
}

{
  const r = runJob({ fail: { 'audit-rls.ts': 1 } });
  ck('no snapshot: the drift diff is Unavailable, not clean', /\| config-drift \| Unavailable - did not run \|/.test(r.summary) && !r.calls.includes('curl'), r.summary);
}

{
  const r = runJob({ fail: { npm: 1 } });
  ck('failed install: red, and every check listed as Unavailable', r.jobFailed && missing(r).length === CHECKS.length && /Unavailable: .*cron-health \(did not run\)/.test(r.detail), r.detail);
}

// Counter-assertion: without the conditions the harness reproduces the bug.
{
  const r = runJob({ steps: STEPS.map(({ if: _if, ...s }) => s), fail: { [CHECKS[0]]: 1 } });
  ck('without the `if`s, one red check hides the rest', missing(r).length === CHECKS.length - 1, missing(r).join(', '));
}

const alert = workflow.jobs.alert;
ck('one alert job opens or closes the issue from the audit result',
  alert?.uses === './.github/workflows/run-alert.yml' && alert.needs === 'audit' &&
    alert.if === '${{ !cancelled() }}' && alert.with.outcome === '${{ needs.audit.result }}' && alert.permissions?.issues === 'write');

console.log(bad ? `\n${bad} check(s) failed.` : '\nAll checks passed.');
process.exit(bad ? 1 : 0);
