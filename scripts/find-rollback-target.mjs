#!/usr/bin/env node
/**
 * What to go back to when a deploy is bad (WEB-OPS-037).
 *
 *   node scripts/find-rollback-target.mjs pages [<failing deployment id>]
 *   node scripts/find-rollback-target.mjs edge <deployed commit> [<failing function>...]
 *
 * pages: Cloudflare reports each build as a check run on the commit it built,
 * with the deployment id as external_id, and keeps every build at its own
 * address. So this walks back through main, runs the live-site check against the
 * last few builds and names the newest that passes today. If none does, the
 * fault is outside the build and a rollback would not help. Without an id, the
 * newest build is taken to be the failing one.
 *
 * edge: Supabase keeps no earlier version to return to, so the target is a
 * commit: the last push to main whose edge deploy went green.
 *
 * Reads GH_TOKEN and GITHUB_REPOSITORY; pages also reads VITE_SUPABASE_URL and
 * VITE_SUPABASE_ANON_KEY. Read-only. It only describes an incident that is
 * already being reported, so it exits 0 and says "Unavailable" when a lookup
 * fails. In Actions the text is also written to $GITHUB_OUTPUT as `rollback`.
 */
import { appendFileSync } from 'node:fs';
import { checkSite } from './check-live-site.mjs';

const { GITHUB_API_URL = 'https://api.github.com', GITHUB_REPOSITORY = 'dj-pearson/desmoines-ai-pulse', GH_TOKEN } = process.env;
/** Where build <id> stays reachable; the first 8 characters of the id fill the gap. */
const BUILD_ORIGIN = process.env.PAGES_BUILD_ORIGIN ?? 'https://{id}.desmoines-ai-pulse.pages.dev';
const CANDIDATES = 3;
const MAX_COMMITS = 15;

async function gh(path) {
  const res = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/${path}`, {
    headers: { accept: 'application/vnd.github+json', ...(GH_TOKEN && { authorization: `Bearer ${GH_TOKEN}` }) },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`GitHub returned HTTP ${res.status} for ${path}`);
  return res.json();
}

/** Successful production builds other than `current`, newest first. */
async function earlierBuilds(current) {
  const found = [];
  // First parents only: the other side of a release merge is develop, whose
  // builds are previews, and Pages cannot roll production back to a preview.
  for (let ref = 'main', i = 0; ref && i < MAX_COMMITS && found.length < CANDIDATES; i++) {
    const { sha, parents } = await gh(`commits/${ref}`);
    const { check_runs: runs } = await gh(`commits/${sha}/check-runs?check_name=Cloudflare%20Pages&filter=all&per_page=100`);
    const built = runs
      .filter((r) => r.app?.slug === 'cloudflare-workers-and-pages' && r.conclusion === 'success' && r.external_id)
      .sort((a, b) => b.completed_at.localeCompare(a.completed_at));
    for (const run of built) {
      current ||= run.external_id;
      if (run.external_id !== current) found.push({ id: run.external_id, sha, at: run.completed_at, url: run.details_url });
    }
    ref = parents[0]?.sha;
  }
  return { current, builds: found.slice(0, CANDIDATES) };
}

async function pages(id) {
  const { current, builds } = await earlierBuilds(id);
  const failing = `Failing deployment: ${current || 'unknown'}.`;
  if (builds.length === 0) return `${failing} No earlier production build was found in the last ${MAX_COMMITS} commits of main.`;
  let newestFailure = '';
  for (const build of builds) {
    const problems = await checkSite({
      site: BUILD_ORIGIN.replace('{id}', build.id.slice(0, 8)),
      api: (process.env.VITE_SUPABASE_URL ?? '').replace(/\/+$/, ''),
      key: process.env.VITE_SUPABASE_ANON_KEY ?? '',
      details: false,
    });
    if (problems.length === 0) {
      return `${failing} Previous good deployment: ${build.id} (commit ${build.sha.slice(0, 8)}, built ${build.at}), whose list pages and sitemap pass the same check now (single event and restaurant pages can't be judged until it is live). To go back to it, open ${build.url} and follow docs/PRODUCTION_RUNBOOK.md 4.1.`;
    }
    newestFailure ||= problems.join(' ');
  }
  return `${failing} None of the ${builds.length} builds before it passes the same check either (${builds.map((b) => b.id).join(', ')}), so the fault is probably outside the build and a rollback would not fix it. The newest of them: ${newestFailure}`;
}

async function edge(commit, ...names) {
  const deployed = `Deployed from commit ${commit}.`;
  const { workflow_runs: runs } = await gh('actions/workflows/deploy-edge-functions.yml/runs?branch=main&event=push&status=success&per_page=1');
  const good = runs[0]?.head_sha;
  if (!good) return `${deployed} No earlier green edge deploy was found.`;
  const target = `${deployed} Last commit whose edge deploy went green: ${good}.`;
  // A function that failed to deploy still runs its old version.
  if (names.length === 0) return target;
  return `${target} To go back to it: gh workflow run deploy-edge-functions.yml --ref main -f functions="${names.join(' ')}" -f source_ref=${good} (docs/PRODUCTION_RUNBOOK.md 4.3).`;
}

const [surface, ...args] = process.argv.slice(2);
const find = { pages, edge }[surface];
if (!find) {
  console.error('usage: find-rollback-target.mjs pages [<id>] | edge <commit> [<function>...]');
  process.exit(2);
}
const text = await find(...args).catch((err) => `Rollback target: Unavailable - ${err?.cause?.code ?? err?.message ?? err}. See docs/PRODUCTION_RUNBOOK.md section 4.`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `rollback=${text.replace(/\s+/g, ' ')}\n`);
console.log(`[rollback-target] ${text}`);
