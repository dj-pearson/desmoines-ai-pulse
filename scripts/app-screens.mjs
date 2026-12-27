#!/usr/bin/env node
/**
 * Pictures of the iOS or Android app, from a machine that can run neither.
 *
 *   node scripts/app-screens.mjs <branch> <ios|android> [folder] [--run <id>]
 *
 * Starts the `screens` job of ios-ci.yml or android-ci.yml on that branch, waits
 * for it, and unpacks what it made: one image per screen and appearance
 * (home_dark.jpg, home-2_dark.jpg one screenful further down), accessibility*.txt
 * with the platform's own audit, and notes*.txt when a screen could not be
 * reached. iOS has one of each text file per appearance. --run skips the start and fetches a run that already exists.
 *
 * REST only. GraphQL, `gh run` and `gh pr` are refused in a cloud session.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const REPO = 'repos/dj-pearson/desmoines-ai-pulse';
const args = process.argv.slice(2);
const at = args.indexOf('--run');
const existing = at < 0 ? null : args.splice(at, 2)[1];
const [branch, platform, folder = `screens-${platform}`] = args;

if (!branch || !['ios', 'android'].includes(platform) || (at >= 0 && !/^\d+$/.test(existing ?? ''))) {
  console.error('Usage: node scripts/app-screens.mjs <branch> <ios|android> [folder] [--run <id>]');
  process.exit(2);
}

const workflow = `${platform}-ci.yml`;
const out = resolve(folder);
// Old pictures beside new ones is how a fixed screen gets reported as broken.
if (existsSync(out) && readdirSync(out).length) {
  console.error(`${out} is not empty. Name a new folder.`);
  process.exit(2);
}

const gh = (...rest) => execFileSync('gh', ['api', ...rest], { maxBuffer: 1 << 29, stdio: ['ignore', 'pipe', 'pipe'] });
const json = (...rest) => JSON.parse(gh(...rest).toString());
const sleep = (seconds) => new Promise((done) => { setTimeout(done, seconds * 1000); });

/** A read that is retried: one dropped request must not lose a 30 minute run. */
async function read(...rest) {
  for (let attempt = 1; ; attempt++) {
    try {
      return json(...rest);
    } catch (error) {
      if (attempt === 5) throw error;
      await sleep(20);
    }
  }
}

async function start() {
  const runs = `${REPO}/actions/workflows/${workflow}/runs?event=workflow_dispatch&branch=${encodeURIComponent(branch)}&per_page=20`;
  const before = new Set((await read(runs)).workflow_runs.map((run) => run.id));
  gh('-X', 'POST', `${REPO}/actions/workflows/${workflow}/dispatches`, '-f', `ref=${branch}`, '-F', 'inputs[screens]=true');
  // The dispatch answers with nothing, so the run is found by being new. Only a
  // screens run has a Screens job that is not skipped, which tells it apart from
  // a normal run someone else dispatched in the same few seconds.
  for (let attempt = 0; attempt < 20; attempt++) {
    await sleep(8);
    for (const run of (await read(runs)).workflow_runs.filter((r) => !before.has(r.id))) {
      const { jobs } = await read(`${REPO}/actions/runs/${run.id}/jobs`);
      if (jobs.some((job) => job.name.startsWith('Screens') && job.conclusion !== 'skipped')) return run.id;
    }
  }
  throw new Error(`Started ${workflow} on ${branch}, but no screens run appeared. Does that branch have the screens job?`);
}

const id = existing ?? await start();
console.log(`https://github.com/dj-pearson/desmoines-ai-pulse/actions/runs/${id}`);

let run = await read(`${REPO}/actions/runs/${id}`);
while (run.status !== 'completed') {
  await sleep(60);
  run = await read(`${REPO}/actions/runs/${id}`);
}
console.log(`${run.conclusion} at ${run.head_sha.slice(0, 8)}, ${Math.round((Date.parse(run.updated_at) - Date.parse(run.run_started_at)) / 60_000)} minutes`);

const { artifacts } = await read(`${REPO}/actions/runs/${id}/artifacts`);
// Android makes one set. iOS makes one per appearance, each on its own runner.
const sets = artifacts.filter((a) => a.name.startsWith(`${platform}-screens`));
if (!sets.length) {
  console.error('The run made no pictures. Read its log at the address above.');
  process.exit(1);
}
for (const { id: artifact, name } of sets) {
  const mode = name.slice(`${platform}-screens`.length).replace('-', '_');
  const part = join(out, name);
  mkdirSync(part, { recursive: true });
  const zip = join(part, 'screens.zip');
  writeFileSync(zip, gh(`${REPO}/actions/artifacts/${artifact}/zip`));
  execFileSync('unzip', ['-q', zip, '-d', part]);
  rmSync(zip);
  // Pictures carry their appearance in the name; the text files do not.
  for (const file of readdirSync(part)) {
    renameSync(join(part, file), join(out, file.endsWith('.jpg') ? file : file.replace(/(\.\w+)$/, `${mode}$1`)));
  }
  rmSync(part, { recursive: true });
}

console.log(`${readdirSync(out).filter((f) => f.endsWith('.jpg')).length} pictures in ${out}`);
for (const file of readdirSync(out).filter((f) => f.startsWith('notes'))) {
  console.log(readFileSync(join(out, file), 'utf8'));
}
// A failed run still has pictures; the exit code says not to trust the set as complete.
process.exit(run.conclusion === 'success' ? 0 : 1);
