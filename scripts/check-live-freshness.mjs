#!/usr/bin/env node
/**
 * Is the live site serving a page built today (WEB-OPS-047)?
 *
 *   node scripts/check-live-freshness.mjs [--since <ISO time>] [--wait-minutes 35] [--site <origin>]
 *
 * Reads /events/today as a crawler does, without running JavaScript, and
 * passes when its <h1> carries today's Central date. With --since the page must
 * also come from a build stamped after that time, so an earlier deploy the same
 * day cannot stand in for the one being waited on. Polls once a minute until it
 * passes or --wait-minutes is spent.
 *
 * Read-only and dependency-free. Exit 0 fresh, 1 not. In Actions the reason is
 * also written to $GITHUB_OUTPUT as `reason`.
 */
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const PATH = '/events/today';
const POLL_MS = 60_000;

/** "December 21, 2026": the format todayHeadline() puts in the h1. */
export function centralDate(now) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(now);
}

/**
 * Judges one HTML response. Only the h1 counts: event descriptions on the page
 * name other dates ("recurring until December 27, 2026"), so searching the
 * whole page would pass a stale one on those days.
 */
export function judgePage(html, { now, since = null }) {
  const built = /<meta name="build-timestamp" content="([^"]+)"/.exec(html)?.[1] ?? null;
  if (since && !(Date.parse(built ?? '') >= since.getTime())) {
    return { fresh: false, reason: `${PATH} is still from the build of ${built ?? 'an unknown time'}, older than the rebuild triggered at ${since.toISOString()}.` };
  }
  const heading = (/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const shown = /[A-Z][a-z]+ \d{1,2}, \d{4}/.exec(heading)?.[0] ?? null;
  const today = centralDate(now);
  if (shown !== today) {
    return { fresh: false, reason: `${PATH} is headed ${shown ?? 'with no date'}, not ${today} (built ${built ?? 'at an unknown time'}).` };
  }
  return { fresh: true, reason: `${PATH} is headed ${today} (built ${built ?? 'at an unknown time'}).` };
}

async function readAndJudge(site, since) {
  try {
    const res = await fetch(`${site}${PATH}?_=${Date.now()}`, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) return { fresh: false, reason: `${PATH} returned HTTP ${res.status}.` };
    return judgePage(await res.text(), { now: new Date(), since });
  } catch (err) {
    return { fresh: false, reason: `${PATH} could not be read: ${err instanceof Error ? err.message : err}` };
  }
}

function parseArgs(argv) {
  const args = { site: 'https://desmoinesinsider.com', since: null, waitMinutes: 0 };
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i], argv[i + 1]];
    if (flag === '--site' && value) args.site = value.replace(/\/+$/, '');
    // An empty or malformed value fails rather than dropping the check.
    else if (flag === '--since' && !Number.isNaN(Date.parse(value))) args.since = new Date(value);
    else if (flag === '--wait-minutes' && Number(value) >= 0) args.waitMinutes = Number(value);
    else throw new Error(`bad argument: ${flag} ${value ?? ''}`);
  }
  return args;
}

async function main() {
  const { site, since, waitMinutes } = parseArgs(process.argv.slice(2));
  const deadline = Date.now() + waitMinutes * 60_000;
  let result = await readAndJudge(site, since);
  while (!result.fresh && Date.now() + POLL_MS <= deadline) {
    console.log(`[live-freshness] ${result.reason} Waiting.`);
    await new Promise((r) => setTimeout(r, POLL_MS));
    result = await readAndJudge(site, since);
  }
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `reason=${result.reason.replace(/\s+/g, ' ')}\n`);
  console.log(result.fresh ? `[live-freshness] OK: ${result.reason}` : `::error::${result.reason}`);
  return result.fresh ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(`::error::live-freshness: ${err instanceof Error ? err.message : err}`);
      process.exit(1);
    },
  );
}
