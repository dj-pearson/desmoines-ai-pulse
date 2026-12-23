#!/usr/bin/env node
/**
 * A scheduled job must point at a function that exists (WEB-OPS-007).
 *
 * THE FAILURE IS A SUCCESS, which is why nothing has ever reported it. A pg_cron
 * job here posts to an edge function with net.http_post, and the job SUCCEEDS
 * when the POST is ENQUEUED - not when it lands. So a job whose target has never
 * been deployed reports success on every run, forever:
 *
 *     cron_health          the trigger fired      -> healthy
 *     automation_job_runs  the function never ran -> no row, looks idle
 *
 * WEB-OPS-007 AC6 describes the second half. This is the first. Between them
 * nothing checks that the endpoint on the other end of the POST exists, and
 * measuring it found five of the eleven jobs the nightly audit called "now
 * succeeding" were firing into 404s.
 *
 * OFFLINE. Cross-references the /functions/v1/<name> URLs written into
 * supabase/migrations against edge-deploy-baseline.json, which
 * scripts/check-edge-deploys.ts maintains from production. No database, no
 * network, deterministic per commit.
 *
 * WHAT IT CANNOT TELL YOU, stated because the number is large and easy to
 * over-read: a URL in a migration is a job that was SCHEDULED AT SOME POINT, not
 * necessarily one that is scheduled now. A later migration may have unscheduled
 * it, and this reads files rather than cron.job. Treat the list as "these
 * schedules were written against functions that do not exist", and confirm
 * against cron.job before concluding a specific job is live and firing blanks.
 *
 * A RATCHET (WEB-OPS-036). It printed 35 dead targets and exited 0 until every
 * function was deployed on 2026-12-20. A dead target now fails unless it is in
 * cron-targets-baseline.json, and --update can only take names out of that file.
 * A target is dead when edge-deploy-baseline.json lists it as undeployed, or
 * when no supabase/functions/<name>/index.ts exists to deploy.
 *
 *   node scripts/check-cron-targets.mjs
 *   node scripts/check-cron-targets.mjs --update   # drop entries that now exist
 */
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');
const FUNCTIONS = join(ROOT, 'supabase', 'functions');
const DEPLOY_BASELINE = join(ROOT, 'edge-deploy-baseline.json');
const BASELINE = join(ROOT, 'cron-targets-baseline.json');

for (const [label, path] of [
  ['migrations', MIGRATIONS],
  ['supabase/functions', FUNCTIONS],
  ['edge-deploy-baseline.json', DEPLOY_BASELINE],
  ['cron-targets-baseline.json', BASELINE],
]) {
  if (!existsSync(path)) {
    console.error(`[cron-targets] ${label} not found - refusing to pass.`);
    process.exit(1);
  }
}

const undeployed = new Set(JSON.parse(readFileSync(DEPLOY_BASELINE, 'utf8')).undeployed ?? []);
const baseline = JSON.parse(readFileSync(BASELINE, 'utf8')).dead ?? [];

/** function name -> the migration files that post to it. */
const targets = new Map();
for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql'))) {
  const sql = readFileSync(join(MIGRATIONS, file), 'utf8');
  for (const m of sql.matchAll(/\/functions\/v1\/([a-z0-9-]+)/g)) {
    // '/functions/v1/agent-' || name: the SQL builds the name at run time.
    if (m[1].endsWith('-')) continue;
    if (!targets.has(m[1])) targets.set(m[1], []);
    if (!targets.get(m[1]).includes(file)) targets.get(m[1]).push(file);
  }
}

// A SCAN THAT FOUND NO TARGETS IS NOT A CLEAN RESULT. Several checks in this
// repo have reported success while reading zero inputs; see check-edge-types.
if (targets.size === 0) {
  console.error('[cron-targets] no /functions/v1/ URL found in any migration - refusing to pass.');
  process.exit(1);
}

const dead = new Map();
for (const [name, files] of targets) {
  if (!existsSync(join(FUNCTIONS, name, 'index.ts'))) dead.set(name, { why: 'no such function in supabase/functions', files });
  else if (undeployed.has(name)) dead.set(name, { why: 'never deployed', files });
}

const known = new Set(baseline);
const added = [...dead.keys()].filter((name) => !known.has(name)).sort();
const resolved = baseline.filter((name) => !dead.has(name));

if (process.argv.includes('--update')) {
  const kept = baseline.filter((name) => dead.has(name));
  writeFileSync(BASELINE, `${JSON.stringify({ dead: kept }, null, 2)}\n`);
  console.log(`[cron-targets] baseline: ${resolved.length} removed, ${kept.length} kept. New dead targets are never added.`);
}

console.log(`[cron-targets] ${targets.size} function(s) are posted to from migrations; ${dead.size} dead, ${baseline.length} in the baseline.`);

if (resolved.length) {
  console.log(`\nNo longer dead (${resolved.length}) - drop them with --update: ${resolved.join(', ')}`);
}

if (added.length) {
  console.error(`\nX ${added.length} scheduled target(s) that cannot answer and are not in the baseline:`);
  for (const name of added) {
    const { why, files } = dead.get(name);
    console.error(`  ${name} - ${why}`);
    console.error(`    scheduled by ${files.join(', ')}`);
  }
  console.error(
    '\n  The job still reports success, because net.http_post succeeds when the\n' +
      '  request is ENQUEUED: cron_health shows healthy and no automation_job_runs\n' +
      '  row is written. Deploy the function, or unschedule the job. A migration URL\n' +
      '  means it was scheduled at some point; confirm against cron.job.\n',
  );
  process.exit(1);
}

console.log('\nOK No new scheduled target is dead.');
