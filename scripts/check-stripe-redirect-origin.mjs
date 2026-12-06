#!/usr/bin/env node
/**
 * No Stripe redirect URL is built from the request's Origin header
 * (WEB-ADS-053 AC3).
 *
 * create-campaign-checkout built success_url and cancel_url from
 * `Deno.env.get("VITE_SITE_URL") || req.headers.get("origin")`. Whenever that
 * secret was missing, the caller chose where Stripe sent a paying advertiser.
 * create-subscription-checkout had already moved to getSiteUrl() ("Configured,
 * never taken from the request"); this check stops a third checkout from
 * copying the old line.
 *
 * How: in every edge function file, any variable assigned from an expression
 * that reads headers.get("origin") is tainted, and so is any variable assigned
 * from a tainted one (siteUrl -> successUrl -> success_url). A line that sets
 * success_url, cancel_url, return_url or refresh_url and names a tainted
 * variable, or reads the header directly, fails. CORS use of the Origin header
 * is untouched: it never reaches a redirect key.
 *
 * Before scanning, the check runs itself against the old create-campaign-checkout
 * lines and a clean CORS-only file, and exits 2 if either answer is wrong, so a
 * pattern that stopped matching cannot pass the tree silently.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const FUNCTIONS = join(ROOT, 'supabase', 'functions');

const ORIGIN_READ = /headers\.get\(\s*["'`]origin["'`]\s*\)/i;
const ASSIGN = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(.+)$/;
const REDIRECT_KEY = /\b(success_url|cancel_url|return_url|refresh_url)\s*:/;

/** Lines of `source` that build a redirect from the request Origin. */
export function originRedirects(source) {
  const lines = source.split('\n');
  const tainted = new Set();
  let grew = true;
  while (grew) {
    grew = false;
    for (const line of lines) {
      const m = ASSIGN.exec(line);
      if (!m || tainted.has(m[1])) continue;
      const rhs = m[2];
      const fromTainted = [...tainted].some((name) => new RegExp(`(^|[^\\w$])${name.replace(/\$/g, '\\$')}([^\\w$]|$)`).test(rhs));
      if (ORIGIN_READ.test(rhs) || fromTainted) {
        tainted.add(m[1]);
        grew = true;
      }
    }
  }
  const hits = [];
  lines.forEach((line, i) => {
    if (!REDIRECT_KEY.test(line)) return;
    const named = [...tainted].find((name) => new RegExp(`(^|[^\\w$])${name.replace(/\$/g, '\\$')}([^\\w$]|$)`).test(line.replace(REDIRECT_KEY, '')));
    if (ORIGIN_READ.test(line) || named) hits.push({ line: i + 1, text: line.trim() });
  });
  return hits;
}

function selfTest() {
  const old = [
    'const siteUrl = Deno.env.get("VITE_SITE_URL") || req.headers.get("origin") || "";',
    'const successUrl = `${siteUrl}/advertise/success?campaign_id=${campaignId}`;',
    'const session = await stripe.checkout.sessions.create({',
    '  success_url: successUrl,',
    '  cancel_url: `${siteUrl}/advertise/cancel`,',
  ].join('\n');
  const direct = '  return_url: req.headers.get("origin") + "/business",';
  const clean = [
    'const origin = req.headers.get("origin") || "";',
    'const corsHeaders = getCorsHeaders(isOriginAllowed(origin) ? origin : undefined);',
    'const siteUrl = getSiteUrl();',
    '  success_url: `${siteUrl}/business?pro=success`,',
    '  cancel_url: `${siteUrl}/business?pro=canceled`,',
  ].join('\n');
  const problems = [];
  if (originRedirects(old).length !== 2) problems.push(`old checkout lines: expected 2 hits, got ${originRedirects(old).length}`);
  if (originRedirects(direct).length !== 1) problems.push('a direct header read in return_url was not caught');
  if (originRedirects(clean).length !== 0) problems.push('a CORS-only use of Origin was flagged');
  return problems;
}

function edgeFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === 'node_modules' || name === '_tests') continue;
      out.push(...edgeFiles(full));
    } else if (/\.(ts|js|mjs)$/.test(name) && !/\.test\.(ts|js|mjs)$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const problems = selfTest();
  if (problems.length) {
    console.error('check-stripe-redirect-origin: self-test failed, the pattern no longer matches:');
    for (const p of problems) console.error(`  ${p}`);
    process.exit(2);
  }
  const files = edgeFiles(FUNCTIONS);
  let failures = 0;
  for (const file of files) {
    for (const hit of originRedirects(readFileSync(file, 'utf8'))) {
      console.error(`${relative(ROOT, file)}:${hit.line}  redirect built from the request Origin: ${hit.text}`);
      failures++;
    }
  }
  if (failures) {
    console.error(`\n${failures} Stripe redirect(s) take their base from the caller. Use getSiteUrl() from _shared/siteUrl.ts.`);
    process.exit(1);
  }
  console.log(`check-stripe-redirect-origin: ${files.length} edge function files, no redirect built from the request Origin.`);
}
