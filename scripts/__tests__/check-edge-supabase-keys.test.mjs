#!/usr/bin/env node
/**
 * Runs the edge-function key ratchet on the repo, and proves it can fail
 * (WEB-SEC-112).
 *
 *   npx tsx scripts/__tests__/check-edge-supabase-keys.test.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHECKER = join(ROOT, 'scripts', 'check-edge-supabase-keys.mjs');

function run(root) {
  const r = spawnSync(process.execPath, [CHECKER, root], { encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

/** Run the check on a throwaway tree of supabase/functions files. */
function plant(files) {
  const root = mkdtempSync(join(tmpdir(), 'edge-keys-'));
  try {
    mkdirSync(join(root, 'supabase', 'functions'), { recursive: true });
    for (const [rel, body] of Object.entries(files)) {
      const p = join(root, 'supabase', 'functions', rel);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, body);
    }
    return run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const GOOD = 'import { serviceKey } from "../_shared/supabaseKeys.ts";\nconst db = createClient(url, serviceKey());\n';

const repo = run(ROOT);
assert.equal(repo.code, 0, repo.out);
const scanned = Number(/OK (\d+)/.exec(repo.out)?.[1]);
assert.ok(scanned > 300, `only ${scanned} files scanned; the walk is broken`);

for (const read of [
  'Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!',
  "Deno.env.get('SUPABASE_ANON_KEY') ?? ''",
  'globalThis.Deno?.env?.get("SUPABASE_ANON_KEY")',
  'Deno.env.get(\n  "SUPABASE_SERVICE_ROLE_KEY",\n)',
  'Deno.env.toObject().SUPABASE_SERVICE_ROLE_KEY',
  'JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")!).default',
]) {
  const r = plant({ 'good/index.ts': GOOD, 'bad/index.ts': `const a = 1;\nconst k = ${read};\n` });
  assert.equal(r.code, 1, `${read} passed`);
  assert.match(r.out, /supabase\/functions\/bad\/index\.ts:[23]\b/);
  assert.doesNotMatch(r.out, /good\/index/);
}
assert.equal(plant({ '_shared/deep/x.ts': 'env.get("SUPABASE_ANON_KEY")' }).code, 1, 'shared modules count too');

// The two legacy-bearer comparisons are allowed once each, not as a free pass.
const compare = 'const anon = token === Deno.env.get("SUPABASE_ANON_KEY");\n';
assert.equal(plant({ 'log-error/index.ts': compare }).code, 0);
assert.equal(plant({ 'log-error/index.ts': compare + compare }).code, 1);

// Prose, tests and the helper itself may name the variables.
const quiet = plant({
  'good/index.ts': `/** Needs "SUPABASE_SERVICE_ROLE_KEY". */\n// Deno.env.get("SUPABASE_ANON_KEY")\n${GOOD}` +
    'throw new Error("missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");\n',
  '_shared/supabaseKeys.ts': 'get("SUPABASE_SERVICE_ROLE_KEY")',
  'good/index.test.ts': 'Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "x");',
});
assert.equal(quiet.code, 0, quiet.out);

assert.equal(plant({}).code, 1, 'an empty tree is a broken scan, not a clean one');

console.log(`ok - check-edge-supabase-keys (${scanned} files in the repo)`);
