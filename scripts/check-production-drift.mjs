#!/usr/bin/env node
/**
 * Has production fallen behind the released code? (WEB-CI-042)
 *
 * Production once ran a month behind the repo before anyone saw it: 76
 * migrations were unapplied and six deploy runs had failed in a row. This asks
 * production two questions a day:
 *
 *   1. Is every migration in supabase/migrations in the applied ledger?
 *   2. Does every function directory have a deployed function?
 *
 * WHERE THE ANSWERS COME FROM. The anon key cannot read the migration ledger.
 * Both lists come from Supabase's Management API, with the access token
 * deploy-edge-functions.yml already uses. The two alternatives were rejected: a
 * SECURITY DEFINER RPC puts the detector behind the thing it detects (it does
 * not exist until its own migration is applied), and a sentinel column per
 * batch needs someone to add one per batch and misses a migration that adds no
 * column. Both requests are GETs, and no function is called.
 *
 * COMPARE WITH MAIN, NOT DEVELOP. develop holds migrations and functions that
 * are waiting for a release, so --tree points at a checkout of main.
 *
 * A migration in production and not in the tree is reported and does not fail:
 * a release applies its migrations before it merges (CLAUDE.md, Cutting a
 * release).
 *
 * Exit 0 in step, 1 behind, 2 "Unavailable - <reason>" when a list could not be
 * read. Unavailable never counts as a pass. The verdict also goes to
 * $GITHUB_OUTPUT as `reason`, for the alert issue.
 *
 * Usage: node scripts/check-production-drift.mjs [--tree <checkout>] [--api <url>]
 * Needs SUPABASE_URL and SUPABASE_ACCESS_TOKEN.
 */
import { appendFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const API = 'https://api.supabase.com';
const LISTED = 10;

class Unavailable extends Error {}

const list = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []);

/** Migration files in a checkout, oldest first. The CLI applies only `<digits>_<name>.sql`. */
export function migrationsIn(tree) {
  return list(join(tree, 'supabase', 'migrations'))
    .map((e) => ({ file: e.name, version: /^(\d+)_.*\.sql$/.exec(e.name)?.[1] }))
    .filter((m) => m.version)
    .sort((a, b) => (a.file < b.file ? -1 : 1));
}

/** Function directories in a checkout: an index.ts, and no leading underscore or dot. */
export function functionsIn(tree) {
  const root = join(tree, 'supabase', 'functions');
  return list(root)
    .filter((e) => e.isDirectory() && !/^[_.]/.test(e.name) && existsSync(join(root, e.name, 'index.ts')))
    .map((e) => e.name)
    .sort();
}

const names = (all) =>
  all.slice(0, LISTED).join(', ') + (all.length > LISTED ? ` and ${all.length - LISTED} more` : '');

/** @returns {{ ok: boolean, text: string }} */
export function judgeMigrations(files, applied) {
  const missing = files.filter((m) => !applied.has(m.version)).map((m) => m.file);
  const released = new Set(files.map((m) => m.version));
  const ahead = [...applied].filter((v) => !released.has(v)).length;
  const note = ahead ? ` Production also has ${ahead} applied migration(s) that are not in this tree.` : '';
  return missing.length
    ? {
        ok: false,
        text: `${missing.length} released migration(s) are not applied; the first is ${missing[0]} and the newest is ${missing.at(-1)}.${note}`,
      }
    : { ok: true, text: `All ${files.length} released migrations are applied, up to ${files.at(-1).file}.${note}` };
}

/** @returns {{ ok: boolean, text: string }} */
export function judgeFunctions(dirs, deployed) {
  const missing = dirs.filter((d) => !deployed.has(d));
  return missing.length
    ? { ok: false, text: `${missing.length} released function(s) are not deployed: ${names(missing)}.` }
    : { ok: true, text: `All ${dirs.length} released functions are deployed.` };
}

/** GETs one Management API list. Anything but a non-empty array is Unavailable. */
async function readList(url, token, what, permission) {
  let res;
  try {
    res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
  } catch (err) {
    throw new Unavailable(`the ${what} request failed (${err.cause?.code ?? err.name})`);
  }
  if (res.status === 401 || res.status === 403) {
    throw new Unavailable(
      `the ${what} request answered HTTP ${res.status}: SUPABASE_ACCESS_TOKEN is expired or lacks ${permission}`
    );
  }
  if (!res.ok) throw new Unavailable(`the ${what} request answered HTTP ${res.status}`);
  const body = await res.json().catch(() => null);
  if (!Array.isArray(body)) throw new Unavailable(`the ${what} response was not a list`);
  // Production has hundreds of each, so an empty list is a bad read, not a finding.
  if (body.length === 0) throw new Unavailable(`the ${what} came back empty`);
  return body;
}

const flag = (argv, name, fallback) => {
  const i = argv.indexOf(name);
  return i < 0 ? fallback : argv[i + 1];
};

/** Runs one check; a failed read becomes a result, so it cannot hide the other check. */
async function attempt(label, check) {
  try {
    const { ok, text } = await check();
    return { code: ok ? 0 : 1, text: `${label}: ${text}` };
  } catch (err) {
    if (!(err instanceof Unavailable)) throw err;
    return { code: 2, text: `${label}: Unavailable - ${err.message}.` };
  }
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const tree = flag(argv, '--tree', '.');
  const api = flag(argv, '--api', API);
  const ref = /^https:\/\/([a-z]{20})\.supabase\.co\/?$/.exec(env.SUPABASE_URL?.trim() ?? '')?.[1];
  const token = env.SUPABASE_ACCESS_TOKEN?.trim();

  const from = (path, what, permission) => {
    if (!token) throw new Unavailable('SUPABASE_ACCESS_TOKEN is not set');
    if (!ref) throw new Unavailable('SUPABASE_URL is not set to https://<project ref>.supabase.co');
    return readList(`${api}/v1/projects/${ref}/${path}`, token, what, permission);
  };

  const results = [
    await attempt('Migrations', async () => {
      const files = migrationsIn(tree);
      if (!files.length) throw new Unavailable(`no migrations found under ${tree}`);
      const rows = await from('database/migrations', 'migration ledger', 'database_migrations_read');
      return judgeMigrations(files, new Set(rows.map((r) => String(r.version))));
    }),
    await attempt('Functions', async () => {
      const dirs = functionsIn(tree);
      if (!dirs.length) throw new Unavailable(`no functions found under ${tree}`);
      const rows = await from('functions', 'function list', 'edge_functions_read');
      return judgeFunctions(dirs, new Set(rows.filter((r) => r.status !== 'REMOVED').map((r) => r.slug)));
    }),
  ];

  for (const r of results) console.log(r.code ? `::error::${r.text}` : `[production-drift] OK ${r.text}`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `reason=${results.map((r) => r.text).join(' ')}\n`);
  // Known drift outranks an unread list.
  if (results.some((r) => r.code === 1)) return 1;
  return results.some((r) => r.code === 2) ? 2 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // exitCode, not exit(): exit() can cut off output still in the pipe.
  main().then((code) => {
    process.exitCode = code;
  });
}
