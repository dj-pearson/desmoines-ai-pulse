/**
 * check-cron-targets and check-cron-health against throwaway repos and a stub
 * API (WEB-OPS-036). Each script finds its root from its own path, so a copy in
 * a temp directory reads that directory's baselines.
 *
 *   npx tsx scripts/__tests__/cron-monitor-baselines.test.mjs
 */
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, copyFileSync, rmSync, symlinkSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
let bad = 0;
const ck = (name, ok, detail = '') => {
  console.log((ok ? '  ok    ' : '  FAIL  ') + name + (ok || !detail ? '' : '\n        ' + detail));
  if (!ok) bad++;
};

const dirs = [];
function repo(script, files) {
  const dir = mkdtempSync(join(tmpdir(), 'cron-'));
  dirs.push(dir);
  files = { 'package.json': '{"type":"module"}', ...files };
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), typeof body === 'string' ? body : JSON.stringify(body));
  }
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  copyFileSync(join(ROOT, 'scripts', script), join(dir, 'scripts', script));
  mkdirSync(join(dir, 'scripts', 'lib'));
  copyFileSync(join(ROOT, 'scripts/lib/supabaseKeyHeaders.mjs'), join(dir, 'scripts/lib/supabaseKeyHeaders.mjs'));
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'), 'junction');
  return dir;
}
// Async, because the stub API below answers from this process.
const run = (dir, script, args = [], env = {}) =>
  new Promise((done) => {
    const pre = script.endsWith('.ts') ? ['--import', 'tsx'] : [];
    const p = spawn(process.execPath, [...pre, join(dir, 'scripts', script), ...args], { cwd: dir, env: { ...process.env, ...env } });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('close', (code) => done({ code, out }));
  });

// --- cron targets ---------------------------------------------------------
const T = 'check-cron-targets.mjs';
const targets = (undeployed, dead) =>
  repo(T, {
    'supabase/migrations/1.sql':
      "SELECT net.http_post(url := base || '/functions/v1/live');\n" +
      "SELECT net.http_post(url := base || '/functions/v1/asleep');\n" +
      "SELECT net.http_post(url := base || '/functions/v1/agent-' || name);\n",
    'supabase/functions/live/index.ts': '',
    'supabase/functions/asleep/index.ts': '',
    'edge-deploy-baseline.json': { undeployed },
    'cron-targets-baseline.json': { dead },
  });

{
  const r = await run(targets([], []), T);
  ck('targets: all deployed passes, and a name built in SQL is not a target', r.code === 0 && !r.out.includes('agent-'), r.out);
}
{
  const r = await run(targets(['asleep'], []), T);
  ck('targets: an undeployed target outside the baseline fails', r.code === 1 && r.out.includes('asleep - never deployed'), r.out);
}
{
  const dir = targets([], []);
  rmSync(join(dir, 'supabase/functions/asleep'), { recursive: true });
  const r = await run(dir, T);
  ck('targets: a target with no function in the repo fails', r.code === 1 && r.out.includes('asleep - no such function'), r.out);
}
{
  const r = await run(targets(['asleep'], ['asleep']), T);
  ck('targets: a baselined dead target passes', r.code === 0, r.out);
}
{
  const dir = targets(['asleep'], ['live']);
  const r = await run(dir, T, ['--update']);
  const { dead } = JSON.parse(readFileSync(join(dir, 'cron-targets-baseline.json'), 'utf8'));
  ck('targets: --update drops a fixed entry and never adds a dead one', dead.length === 0 && r.code === 1, `exit ${r.code} ${JSON.stringify(dead)}`);
}

// --- cron health ----------------------------------------------------------
const H = 'check-cron-health.ts';
const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const row = { jobname: 'sweeper', schedule: '0 * * * *', active: true, window_hours: 24, runs: 1, succeeded: 1, failed: 0 };
const server = createServer((_req, res) =>
  res.setHeader('content-type', 'application/json').end(JSON.stringify([{ ...row, captured_at: new Date().toISOString() }])),
);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const env = { SUPABASE_URL: `http://127.0.0.1:${server.address().port}`, SUPABASE_SERVICE_ROLE_KEY: 'stub', NO_PROXY: '127.0.0.1' };
const health = (baseline) => repo(H, { 'cron-health-baseline.json': baseline });

{
  const r = await run(health({ generated: daysAgo(5), failing: [], healthy: ['sweeper'] }), H, [], env);
  ck('health: prints the age of a recent baseline', r.code === 0 && /baseline is 5 days old/.test(r.out) && !/STALE/.test(r.out), r.out);
}
{
  const r = await run(health({ generated: daysAgo(31), failing: [], healthy: ['sweeper'] }), H, [], env);
  ck('health: reports a baseline over 30 days as stale without failing', r.code === 0 && /STALE baseline: 31 days old/.test(r.out), r.out);
}
{
  const r = await run(health({ failing: [], healthy: ['sweeper'] }), H, [], env);
  ck('health: a baseline with no date is stale, not fresh', /STALE baseline: no generated date/.test(r.out), r.out);
}
{
  const dir = health({ failing: ['sweeper'], healthy: [] });
  await run(dir, H, ['--update'], env);
  const b = JSON.parse(readFileSync(join(dir, 'cron-health-baseline.json'), 'utf8'));
  ck('health: --update stamps today', b.generated === daysAgo(0) && b.healthy[0] === 'sweeper', JSON.stringify(b));
}
{
  const b = JSON.parse(readFileSync(join(ROOT, 'cron-health-baseline.json'), 'utf8'));
  ck('health: the committed baseline carries a date', !Number.isNaN(Date.parse(b.generated)));
}

server.close();
for (const d of dirs) rmSync(d, { recursive: true, force: true });
console.log(bad ? `\n${bad} check(s) failed.` : '\nAll checks passed.');
process.exit(bad ? 1 : 0);
