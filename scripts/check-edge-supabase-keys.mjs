#!/usr/bin/env node
/**
 * Edge functions get their Supabase keys from _shared/supabaseKeys.ts, never
 * from the legacy variables (WEB-SEC-112).
 *
 * SUPABASE_SERVICE_ROLE_KEY and SUPABASE_ANON_KEY always hold the legacy JWT
 * pair, even on a project that has moved to sb_secret_ / sb_publishable_ keys.
 * One function that reads them directly stops working the day the legacy pair is
 * disabled, and disabling it is how the leaked service_role key gets retired
 * (docs/SECRETS_ROTATION.md). serviceKey() and publicKey() pick the new key when
 * the project has one and the legacy key when it does not.
 *
 *   node scripts/check-edge-supabase-keys.mjs [root]
 *
 * Runs in test:offline through scripts/__tests__/check-edge-supabase-keys.test.mjs.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HELPER = '_shared/supabaseKeys.ts';

/**
 * Reads that have to name the legacy variable, as file -> how many. Both ask
 * "is this bearer the public anon key an installed app sends?", so the legacy
 * value is the subject of the question. Neither uses it to reach the database.
 */
const LEGACY_COMPARISONS = {
  'log-error/index.ts': 1,
  'track-ad-event/index.ts': 1,
};

const NAMES = '(?:SUPABASE_SERVICE_ROLE_KEY|SUPABASE_ANON_KEY|SUPABASE_SECRET_KEYS|SUPABASE_PUBLISHABLE_KEYS)';
/** env.get("X"), env["X"], const NAME = "X", env.X. Not the name inside prose. */
const READ = new RegExp(`(['"\`])${NAMES}\\1|\\.${NAMES}\\b`, 'g');

/** Blank out comments, keeping line numbers. */
const withoutComments = (src) =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    .replace(/(^|\s)\/\/.*$/gm, '$1');

function* sources(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== '_tests' && entry.name !== '_typecheck') yield* sources(path);
    } else if (/\.(ts|tsx|js|mjs)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) {
      yield path;
    }
  }
}

/** `{ scanned, problems }` for the tree at root. */
export function scan(root) {
  const functions = join(root, 'supabase', 'functions');
  if (!existsSync(functions)) return { scanned: 0, problems: ['supabase/functions not found'] };
  const problems = [];
  let scanned = 0;
  for (const path of sources(functions)) {
    const rel = relative(functions, path).replaceAll('\\', '/');
    if (rel === HELPER) continue;
    scanned++;
    const src = withoutComments(readFileSync(path, 'utf8'));
    const lines = [...src.matchAll(READ)].map((m) => src.slice(0, m.index).split('\n').length);
    const allowed = LEGACY_COMPARISONS[rel] ?? 0;
    if (lines.length > allowed) {
      for (const line of lines) problems.push(`supabase/functions/${rel}:${line}`);
    }
  }
  if (scanned === 0) problems.push('no source files under supabase/functions');
  return { scanned, problems };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..');
  const { scanned, problems } = scan(resolve(root));
  if (problems.length) {
    console.error('X Edge function(s) read a Supabase key variable directly:');
    for (const p of problems) console.error(`  ${p}`);
    console.error('\n  Use serviceKey() or publicKey() from _shared/supabaseKeys.ts.');
    process.exit(1);
  }
  console.log(`OK ${scanned} edge function source files take their Supabase keys from ${HELPER}.`);
}
