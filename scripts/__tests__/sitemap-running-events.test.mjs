#!/usr/bin/env node
/**
 * One sitemap URL per running event, and no fewer than one per performance
 * (WEB-SEO-081).
 *
 *   npx tsx scripts/__tests__/sitemap-running-events.test.mjs
 *
 * First the shared rule every writer calls, then the real build script against
 * a local stub of PostgREST, reading the sitemap it writes. The dangerous
 * direction is dropping a performance, so most cases assert what stays.
 */
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { collapseRunningEvents } from '../../supabase/functions/_shared/sitemapEvents.ts';

let failures = 0;
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : `\n        got ${JSON.stringify(actual)}\n        want ${JSON.stringify(expected)}`}`);
  if (!ok) failures += 1;
};

// Days are offsets from today, so nothing here goes stale. 18:00Z is midday in
// Des Moines whatever the season, so an offset is one Central day.
const DAY = 86_400_000;
const noon = new Date(`${new Date().toISOString().slice(0, 10)}T18:00:00Z`).getTime();
const at = (offset, hours = 0) => new Date(noon + offset * DAY + hours * 3_600_000).toISOString();
const row = (id, title, start, end = null, extra = {}) => ({
  id,
  title,
  venue: 'Des Moines Art Center',
  category: 'Arts',
  original_description: null,
  date: at(start),
  end_date: end === null ? null : at(end),
  event_start_utc: at(start),
  updated_at: at(0),
  ...extra,
});
const keptIds = (rows) => collapseRunningEvents(rows).kept.map((r) => r.id);

// A running exhibit crawled on five days; every copy carries the same end.
const exhibit = [-20, -3, 0, 1, 9].map((d, i) => row(`ex${i}`, 'Todd Hido Exhibit', d, 24));
check('a running exhibit keeps its first day only', keptIds(exhibit), ['ex0']);
check('whatever order the writer reads in', keptIds([...exhibit].reverse()), ['ex0']);
check('each copy points at the kept row', [...collapseRunningEvents(exhibit).copies.values()].map((r) => r.id), ['ex0', 'ex0', 'ex0', 'ex0']);
check('venue spelling and case do not split it', keptIds([exhibit[0], row('v', 'TODD HIDO EXHIBIT', 2, 24, { venue: 'The Des Moines Art Center' })]), ['ex0']);
check('a single-day row on the first day is the copy, not the event',
  keptIds([row('single', 'Todd Hido Exhibit', -20, null, { date: at(-20, -3) }), exhibit[0]]), ['ex0']);
check('a copy that runs later carries the event on', keptIds([
  row('a', 'Holiday Pop Up', 0, 10), row('b', 'Holiday Pop Up', 8, 20), row('c', 'Holiday Pop Up', 15, 20),
]), ['a']);

// Performances.
const nights = [2, 3, 4].map((d, i) => row(`n${i}`, 'The Nutcracker', d));
check('a three-night show keeps three URLs', keptIds(nights), ['n0', 'n1', 'n2']);
check('also when each night ends the same evening',
  keptIds(nights.map((n, i) => ({ ...n, end_date: at(2 + i, 3) }))), ['n0', 'n1', 'n2']);
check('and when each night ends after midnight',
  keptIds([2, 3, 4].map((d, i) => row(`l${i}`, 'Late Show', d, null, { date: at(d, 9), end_date: at(d, 13.5) }))), ['l0', 'l1', 'l2']);
const weekly = (end) => [0, 7, 14, 21].map((d, i) =>
  row(`w${i}`, 'Pub Quiz', d, end, { original_description: 'Recurring weekly on Tuesday' }));
check('a weekly series carrying its series end keeps every week', keptIds(weekly(700)), ['w0', 'w1', 'w2', 'w3']);
// The end-date rule keeps any end within 14 days, so w2 "runs" until w3.
check('including the last two weeks, where the series end is near', keptIds(weekly(21)), ['w0', 'w1', 'w2', 'w3']);

// Not the same event.
check('another venue is another event', keptIds([exhibit[0], row('o', 'Todd Hido Exhibit', 0, 24, { venue: 'Hoyt Sherman Place' })]), ['ex0', 'o']);
check('after the run ends is another run', keptIds([row('r1', 'Winter Exhibit', -20, -10), row('r2', 'Winter Exhibit', 5, 9)]), ['r1', 'r2']);
check('no venue is unknown, not a match', keptIds([0, 1].map((d) => row(`u${d}`, 'Mystery Exhibit', d, 9, { venue: null }))), ['u0', 'u1']);
check('a row with no date is kept, not thrown on', keptIds([{ ...exhibit[0], id: 'nd', date: null }, exhibit[0]]), ['nd', 'ex0']);

// The build script end to end.
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const events = [...exhibit, ...nights, ...weekly(21)];
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://stub');
  // The event-series generator reads this table too, by title pattern.
  const isWindowRead = url.pathname === '/rest/v1/events' && (url.searchParams.get('or') ?? '').startsWith('(date.gte.');
  const offset = Number(url.searchParams.get('offset') ?? 0);
  res.writeHead(200, { 'content-type': 'application/json', 'content-range': '*/0' });
  res.end(req.method === 'HEAD' ? undefined : JSON.stringify(isWindowRead && offset === 0 ? events : []));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const dir = mkdtempSync(join(tmpdir(), 'sitemap-running-'));
mkdirSync(join(dir, 'public'));
mkdirSync(join(dir, 'scripts'));
const env = { ...process.env, SUPABASE_URL: `http://127.0.0.1:${server.address().port}`, SUPABASE_ANON_KEY: 'stub', SITE_URL: 'https://x.test' };
delete env.VITE_SUPABASE_URL;
delete env.VITE_SUPABASE_ANON_KEY;
delete env.VITE_SITE_URL;
await new Promise((done) => {
  const child = spawn(join(ROOT, 'node_modules', '.bin', 'tsx'), [join(ROOT, 'scripts', 'generate-dynamic-sitemaps.ts')], { cwd: dir, env, stdio: 'ignore' });
  child.on('close', done);
});
let xml = '';
try {
  xml = readFileSync(join(dir, 'public', 'sitemap-events.xml'), 'utf8');
} catch {
  /* reported by the check below as an empty list */
}
server.close();
rmSync(dir, { recursive: true, force: true });
const day = (offset) => at(offset).slice(0, 10);
check('the built sitemap lists one exhibit URL and every performance',
  [...xml.matchAll(/<loc>https:\/\/x\.test\/events\/([^<]+-\d{4}-\d{2}-\d{2})<\/loc>/g)].map((m) => m[1]).sort(),
  [
    `todd-hido-exhibit-${day(-20)}`,
    ...[2, 3, 4].map((d) => `the-nutcracker-${day(d)}`),
    ...[0, 7, 14, 21].map((d) => `pub-quiz-${day(d)}`),
  ].sort());

if (failures) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log('\nsitemap running events: all checks passed.');
