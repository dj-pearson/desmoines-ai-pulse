#!/usr/bin/env node
/**
 * Scripts and the event-crawler workflow send each kind of Supabase key where
 * Supabase accepts it (WEB-SEC-112).
 *
 * The scripts run for real against a local server that records the headers it
 * gets, once with a legacy JWT-shaped key and once with an sb_ key. The server
 * answers 500, so each script stops at its first read.
 *
 *   npx tsx scripts/__tests__/supabase-key-headers.test.mjs
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { supabaseKeyHeaders as siteHeaders } from '../../src/lib/supabaseKeyHeaders.ts';
import { supabaseKeyHeaders } from '../lib/supabaseKeyHeaders.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
// Loaded by URL so tsc does not pull a Deno file into the scripts project.
const { supabaseKeyHeaders: edgeHeaders } = await import(new URL('../../supabase/functions/_shared/supabaseKeys.ts', import.meta.url).href);
const LEGACY = 'legacy.jwt.key';
const OPAQUE = 'sb_secret_test';

// The three copies agree, on both formats and on what is not a new key.
for (const key of [LEGACY, OPAQUE, 'sb_publishable_test', 'sb_other_test', '']) {
  assert.deepEqual(supabaseKeyHeaders(key), siteHeaders(key), key);
  assert.deepEqual(supabaseKeyHeaders(key), edgeHeaders(key), key);
}
assert.deepEqual(supabaseKeyHeaders(OPAQUE), { apikey: OPAQUE });
assert.deepEqual(supabaseKeyHeaders(LEGACY), { apikey: LEGACY, Authorization: `Bearer ${LEGACY}` });

const run = (cmd, args, env) =>
  new Promise((done) => {
    const child = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    child.stdout.on('data', (d) => (log += d));
    child.stderr.on('data', (d) => (log += d));
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ code, log });
    });
  });

/** Every request a script makes, as [apikey, authorization] pairs. */
async function headersSentBy(args, key) {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push([req.headers.apikey, req.headers.authorization]);
    res.writeHead(500).end('{}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const { log } = await run(process.execPath, ['--import', 'tsx', ...args], {
    SUPABASE_URL: url,
    VITE_SUPABASE_URL: url,
    VITE_SITE_URL: url,
    SUPABASE_ANON_KEY: key,
    VITE_SUPABASE_ANON_KEY: key,
    SUPABASE_SERVICE_ROLE_KEY: key,
    GITHUB_OUTPUT: '',
  });
  server.closeAllConnections();
  server.close();
  return { seen: seen.filter(([apikey]) => apikey !== undefined), all: seen, log };
}

const SCRIPTS = [
  ['scripts/audit-random-featured.mjs'],
  ['scripts/check-anon-exposure.ts'],
  ['scripts/check-bucket-posture.ts'],
  ['scripts/check-cron-health.ts'],
  ['scripts/check-cron-http-responses.ts'],
  ['scripts/check-duplicate-entities.ts'],
  ['scripts/check-edge-deploys.ts'],
  ['scripts/check-hub-inventory.mjs'],
  ['scripts/check-media-url-drift.mjs'],
  ['scripts/check-pseo-time-copy.ts'],
  ['scripts/check-stale-openings.ts'],
  ['scripts/merge-duplicate-events.ts'],
  ['scripts/report-guessed-restaurant-facts.mjs'],
  ['scripts/review-ai-writeups.mjs'],
];

await Promise.all(
  SCRIPTS.map(async (args) => {
    const legacy = await headersSentBy(args, LEGACY);
    assert.ok(legacy.seen.length > 0, `${args[0]} sent no key:\n${legacy.log}`);
    for (const pair of legacy.seen) assert.deepEqual(pair, [LEGACY, `Bearer ${LEGACY}`], args[0]);
    const opaque = await headersSentBy(args, OPAQUE);
    assert.ok(opaque.seen.length > 0, `${args[0]} sent no key:\n${opaque.log}`);
    for (const pair of opaque.all) assert.ok(!String(pair[1]).includes('sb_'), `${args[0]} sent the sb_ key as a bearer`);
    for (const pair of opaque.seen) assert.deepEqual(pair, [OPAQUE, undefined], args[0]);
  }),
);

// The rest need arguments or other secrets to reach the network, so the source
// is read instead: no script pairs a key with a hand-written bearer.
const PAIRED = /\bapikey\b['"]?\s*:[^}]{0,120}?\bauthorization\b['"]?\s*:\s*[`'"]Bearer /i;
assert.match("{ apikey: KEY, Authorization: `Bearer ${KEY}` }", PAIRED);
assert.match("{\n  apikey: KEY!,\n  authorization: `Bearer ${KEY}`,\n}", PAIRED);
assert.doesNotMatch("{ ...supabaseKeyHeaders(KEY), Prefer: 'count=exact' }", PAIRED);
const sources = ['scripts', 'scripts/lib'].flatMap((dir) =>
  readdirSync(join(ROOT, dir)).filter((f) => /\.(mjs|js|ts)$/.test(f)).map((f) => `${dir}/${f}`));
assert.ok(sources.length > 150, `only ${sources.length} scripts found`);
const paired = sources.filter((f) => f !== 'scripts/lib/supabaseKeyHeaders.mjs' && PAIRED.test(readFileSync(join(ROOT, f), 'utf8')));
assert.deepEqual(paired, [], 'use supabaseKeyHeaders() from scripts/lib/supabaseKeyHeaders.mjs');

// The workflow step, run as Actions runs it, with a curl that prints its arguments.
const workflow = yaml.load(readFileSync(join(ROOT, '.github/workflows/event-crawler.yml'), 'utf8'));
const step = workflow.jobs['update-ai-config'].steps.find((s) => s.name === 'Update AI Model Setting');
const bin = mkdtempSync(join(tmpdir(), 'key-headers-'));
try {
  writeFileSync(join(bin, 'curl'), '#!/usr/bin/env bash\nprintf "%s\\n" "$@"\n');
  chmodSync(join(bin, 'curl'), 0o755);
  const args = async (key) => {
    const { code, log } = await run('bash', ['-e', '-c', step.run], {
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      SUPABASE_URL: 'http://127.0.0.1:9',
      SUPABASE_SERVICE_ROLE_KEY: key,
    });
    assert.equal(code, 0, log);
    assert.match(log, /ai_configuration\?setting_key=eq\.default_model/);
    return log.split('\n').filter((line) => /^(apikey|authorization):/i.test(line));
  };
  assert.deepEqual(await args(LEGACY), [`apikey: ${LEGACY}`, `Authorization: Bearer ${LEGACY}`]);
  assert.deepEqual(await args(OPAQUE), [`apikey: ${OPAQUE}`]);
} finally {
  rmSync(bin, { recursive: true, force: true });
}

console.log(`ok - supabase-key-headers (${SCRIPTS.length} scripts run, ${sources.length} read, 1 workflow step)`);
