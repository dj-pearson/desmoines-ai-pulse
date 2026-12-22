#!/usr/bin/env node
/**
 * Do the edge functions that were just deployed start (WEB-OPS-037)?
 *
 *   node scripts/check-deployed-functions.mjs [--retry-after <seconds>] <name>...
 *
 * `supabase functions deploy` succeeds for a function that then fails to boot.
 * An OPTIONS request boots it: 404 means it is not there, 5xx that it does not
 * run, and anything else that its own code answered. Functions in READS also get
 * one real request, which must return 200.
 *
 * ONLY OPTIONS, and no key, for the rest. Many functions start work, send mail or
 * spend money on an ordinary request, and an anonymous one relies on each caller
 * check being right (WEB-OPS-036). Add to READS only what is public and
 * read-only.
 *
 * With --retry-after, functions that failed are asked once more after that long.
 * Reads VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (the reads go through the
 * gateway's JWT check). Exit 0 all start, 1 not. In Actions the reason and the
 * failing names are also written to $GITHUB_OUTPUT as `reason` and `failing`.
 */
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { read } from './check-live-site.mjs';
import { supabaseKeyHeaders } from './lib/supabaseKeyHeaders.mjs';

const TIMEOUT_MS = 20_000;
const CONCURRENCY = 8;

/** A version that is not a number is answered but not counted as an app launch. */
const READS = {
  'api-events': '?limit=1',
  'api-restaurants': '?limit=1',
  'version-check': '?platform=ios&version=deploy-probe',
};

/** What is wrong with one function, or null. */
async function problem(api, key, name) {
  const url = `${api}/functions/v1/${name}`;
  try {
    const res = await fetch(url, { method: 'OPTIONS', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    await res.body?.cancel();
    if (res.status === 404 || res.status >= 500) return `answered OPTIONS with HTTP ${res.status}`;
  } catch (err) {
    return `could not be reached: ${err?.cause?.code ?? err?.message ?? err}`;
  }
  return READS[name] ? read(url + READS[name], supabaseKeyHeaders(key)).then(() => null, (err) => err.message) : null;
}

/** Checks every name. Returns [name, what is wrong] for the ones that failed. */
export async function checkFunctions(api, key, names) {
  const failed = [];
  for (let i = 0; i < names.length; i += CONCURRENCY) {
    const batch = names.slice(i, i + CONCURRENCY);
    const results = await Promise.all(batch.map((name) => problem(api, key, name)));
    batch.forEach((name, j) => results[j] && failed.push([name, results[j]]));
  }
  return failed;
}

async function main() {
  const names = process.argv.slice(2);
  let retryAfter = null;
  if (names[0] === '--retry-after') {
    retryAfter = Number(names[1]);
    names.splice(0, 2);
  }
  const bad = names.find((name) => !/^[a-z0-9][a-z0-9_-]*$/.test(name));
  if (bad !== undefined || !(retryAfter === null || retryAfter >= 0)) throw new Error(`bad argument: ${bad ?? '--retry-after'}`);
  const api = (process.env.VITE_SUPABASE_URL ?? '').replace(/\/+$/, '');
  const key = process.env.VITE_SUPABASE_ANON_KEY;

  let reason = '';
  let failed = [];
  if (!api || !key) reason = 'Unavailable - VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY is not set, so no function was checked.';
  else if (names.length === 0) reason = 'Unavailable - no function was named, so none was checked.';
  else {
    failed = await checkFunctions(api, key, names);
    if (failed.length > 0 && retryAfter !== null) {
      console.log(`[deployed-functions] failed: ${failed.map((f) => f.join(' ')).join('; ')}. Checking again in ${retryAfter} seconds.`);
      await new Promise((r) => setTimeout(r, retryAfter * 1000));
      failed = await checkFunctions(api, key, failed.map(([name]) => name));
    }
    reason = failed.map(([name, what]) => `Edge function ${name} ${what}.`).join(' ').replace(/\s+/g, ' ');
  }
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `reason=${reason}\nfailing=${failed.map(([name]) => name).join(' ')}\n`);
  }
  console.log(reason ? `::error::${reason}` : `[deployed-functions] OK: ${names.length} start, ${names.filter((n) => READS[n]).length} also read.`);
  return reason ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(`::error::deployed-functions: ${err instanceof Error ? err.message : err}`);
      process.exit(1);
    },
  );
}
