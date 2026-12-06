#!/usr/bin/env node
/**
 * A failed sitemap query fails the build instead of shipping the committed
 * file (WEB-SEO-075).
 *
 *   npx tsx scripts/__tests__/sitemap-generator-failure.test.mjs
 *
 * Thirteen generators in scripts/generate-dynamic-sitemaps.ts returned null on
 * a PostgREST error before writing, and main() filtered the nulls out, so
 * `npm run generate-sitemaps` exited 0 and the build shipped whatever the last
 * commit held. sitemap-events.xml was a month old when that was measured, with
 * 369 URLs the middleware answers 410.
 *
 * This runs the real script, in a scratch directory holding a copy of the
 * committed public/sitemap*.xml, against a local stub of PostgREST. The stub
 * answers [] for every table except the one a case names, which gets a 400
 * with a PostgREST error body. Nothing here touches the network or public/.
 */
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = join(ROOT, 'scripts', 'generate-dynamic-sitemaps.ts');
const TSX = join(ROOT, 'node_modules', '.bin', 'tsx');
const COMMITTED = readdirSync(join(ROOT, 'public')).filter((f) => /^sitemap.*\.xml$/.test(f));

let failures = 0;
function check(label, ok, detail) {
  if (ok) {
    console.log(`  ok   ${label}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${label}${detail === undefined ? '' : `\n       ${String(detail).slice(-1500)}`}`);
  }
}

// One server; each run passes the table to fail in its key, so runs can go in
// parallel without sharing state.
const server = createServer((req, res) => {
  const table = (req.url.match(/^\/rest\/v1\/([^?/]+)/) ?? [])[1] ?? '';
  const failTable = String(req.headers.apikey ?? '').replace(/^stub-/, '');
  if (failTable && table === failTable) {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ code: '42P01', details: null, hint: null, message: `relation "public.${table}" does not exist` }));
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json', 'content-range': '*/0' });
  res.end(req.method === 'HEAD' ? undefined : '[]');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

function scratch({ drop = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sitemap-fail-'));
  mkdirSync(join(dir, 'public'));
  mkdirSync(join(dir, 'scripts'));
  for (const f of COMMITTED) {
    if (!drop.includes(f)) cpSync(join(ROOT, 'public', f), join(dir, 'public', f));
  }
  return dir;
}

function run(dir, failTable = '') {
  return new Promise((done) => {
    const env = { ...process.env, SUPABASE_URL: `http://127.0.0.1:${port}`, SUPABASE_ANON_KEY: `stub-${failTable}` };
    delete env.VITE_SUPABASE_URL;
    delete env.VITE_SUPABASE_ANON_KEY;
    const child = spawn(TSX, [SCRIPT], { cwd: dir, env });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => done({ code, out }));
  });
}

const read = (dir, f) => (existsSync(join(dir, 'public', f)) ? readFileSync(join(dir, 'public', f), 'utf8') : null);
const committed = (f) => readFileSync(join(ROOT, 'public', f), 'utf8');
const indexChildren = (xml) => [...xml.matchAll(/<loc>[^<]*\/(sitemap-[^<]+\.xml)<\/loc>/g)].map((m) => m[1]);

// table that fails -> generator name main() must report
const FATAL = [
  ['events', 'events'],
  ['restaurants', 'restaurants'],
  ['attractions', 'attractions'],
  ['playgrounds', 'playgrounds'],
  ['articles', 'articles'],
  ['hotels', 'hotels'],
  ['venues', 'venues'],
  ['trails', 'trails'],
  ['teams', 'teams'],
  ['curated_itineraries', 'itineraries'],
  ['voting_categories', 'best-of'],
];

const dirs = [];
try {
  const controlDir = scratch();
  const absentDir = scratch({ drop: ['sitemap-event-series.xml'] });
  const guidesDir = scratch();
  const fatalDirs = FATAL.map(() => scratch());
  dirs.push(controlDir, absentDir, guidesDir, ...fatalDirs);

  const [control, absent, guides, ...fatal] = await Promise.all([
    run(controlDir),
    run(absentDir),
    run(guidesDir, 'seasonal_guides'),
    ...FATAL.map(([table], i) => run(fatalDirs[i], table)),
  ]);

  console.log('negative control: every query succeeds (empty tables)');
  check('exits 0', control.code === 0, control.out);
  const events = read(controlDir, 'sitemap-events.xml');
  check('sitemap-events.xml is this run\'s, not the committed copy', events !== null && events !== committed('sitemap-events.xml'));
  const index = read(controlDir, 'sitemap.xml') ?? '';
  const listed = indexChildren(index);
  check('sitemap.xml is rewritten', index !== committed('sitemap.xml') && listed.length > 0, index);
  check('every child sitemap.xml lists exists', listed.every((f) => read(controlDir, f) !== null), listed.join(', '));

  console.log('\nAC2: a child with no file is not listed');
  check('exits 0 (event series kept, nothing to keep)', absent.code === 0, absent.out);
  const absentListed = indexChildren(read(absentDir, 'sitemap.xml') ?? '');
  check('sitemap-event-series.xml is absent from public/', read(absentDir, 'sitemap-event-series.xml') === null);
  check('sitemap.xml does not list sitemap-event-series.xml', absentListed.length > 0 && !absentListed.includes('sitemap-event-series.xml'), absentListed.join(', '));
  check('it says why it left the child out', /Left out of sitemap\.xml[^\n]*sitemap-event-series\.xml/.test(absent.out), absent.out);

  console.log('\nguides keep their WEB-SEO-003 fallback (fresh hub-only file, not fatal)');
  check('exits 0', guides.code === 0, guides.out);
  const guidesXml = read(guidesDir, 'sitemap-guides.xml') ?? '';
  check('sitemap-guides.xml holds only the /guides hub', (guidesXml.match(/<loc>/g) ?? []).length === 1 && /<loc>[^<]*\/guides<\/loc>/.test(guidesXml), guidesXml);

  FATAL.forEach(([table, name], i) => {
    const r = fatal[i];
    console.log(`\n${table} query fails`);
    check('exits non-zero', r.code !== 0 && r.code !== null, r.out);
    check(`names the "${name}" generator`, new RegExp(`failed and wrote nothing: [^\\n]*\\b${name}\\b`).test(r.out), r.out);
    check('does not write sitemap.xml', read(fatalDirs[i], 'sitemap.xml') === committed('sitemap.xml'));
  });
  check(
    'events failure leaves the committed sitemap-events.xml untouched (the stale file the exit keeps out of dist/)',
    read(fatalDirs[0], 'sitemap-events.xml') === committed('sitemap-events.xml'),
  );
} finally {
  server.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
