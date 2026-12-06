#!/usr/bin/env node
/**
 * The mobile CI workflows must compile before main (XPLAT-018).
 *
 * ios-ci.yml and android-ci.yml triggered on `push: branches: [main]` only.
 * Mobile code is written in Linux containers with no Xcode or Android SDK, so
 * a Swift or Kotlin compile error was first seen on main, the branch the
 * release workflows cut store builds from. 40 done mobile stories say "not
 * compiled" in their notes.
 *
 * For each workflow in MOBILE_WORKFLOWS this fails unless:
 *   - it has a pre-main trigger for its app directory: `pull_request`, or a
 *     `push` whose branches include develop, with a paths filter that is
 *     absent or names `<dir>/**`;
 *   - each compile step exists and neither it nor its job is gated to main
 *     (an `if:` naming refs/heads/main) or switched off (`if: false`);
 *   - each job in mainOnlyJobs (the iOS version-bump, which pushes to main)
 *     is `if: false` or names refs/heads/main, so a PR cannot start it.
 *
 * A workflow with `pending` is reported, not failed, until it gains the
 * trigger; then the check fails until the entry is deleted, so the gap cannot
 * close quietly and reopen later.
 *
 * Deliberately not a YAML library: js-yaml is only a transitive dependency
 * here. The workflows are block-style YAML and this reads them by indentation,
 * which is all the three questions above need.
 *
 *   node scripts/check-ci-triggers.mjs
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const MOBILE_WORKFLOWS = [
  {
    file: 'ios-ci.yml',
    dir: 'ios',
    compileSteps: ['Build for iOS Simulator', 'Run unit tests'],
    mainOnlyJobs: ['version-bump'],
  },
  {
    file: 'android-ci.yml',
    dir: 'android',
    compileSteps: ['Run Lint', 'Run Unit Tests', 'Build Debug APK'],
    mainOnlyJobs: [],
    pending:
      "XPLAT-018 Android half (android lane): android-ci.yml still triggers on push to main only",
  },
];

const indentOf = (line) => line.match(/^ */)[0].length;
const isCode = (line) => line.trim() !== '' && !line.trim().startsWith('#');

/**
 * The child `key:` of a block (the lines under some parent), at the block's
 * shallowest indentation. Returns { inline, lines } or null.
 */
export function child(lines, key) {
  const code = lines.filter(isCode);
  if (code.length === 0) return null;
  const base = Math.min(...code.map(indentOf));
  const re = new RegExp(`^ {${base}}(?:- )?${key.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}:(?:\\s+(.*))?$`);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(re);
    if (!m) continue;
    const own = indentOf(lines[i]);
    const body = [];
    for (let j = i + 1; j < lines.length; j++) {
      if (isCode(lines[j]) && indentOf(lines[j]) <= own) break;
      body.push(lines[j]);
    }
    return { inline: (m[1] ?? '').replace(/\s+#.*$/, '').trim(), lines: body };
  }
  return null;
}

/** A YAML list given inline (`[a, b]`) or as `- a` lines. Quotes stripped. */
export function listOf(node) {
  if (!node) return null;
  const unq = (s) => s.trim().replace(/^['"]|['"]$/g, '');
  if (node.inline.startsWith('[')) {
    return node.inline.replace(/^\[|\]$/g, '').split(',').map(unq).filter(Boolean);
  }
  return node.lines.filter(isCode).map((l) => l.trim()).filter((l) => l.startsWith('- ')).map((l) => unq(l.slice(2)));
}

function coversDir(event, dir) {
  const paths = listOf(child(event.lines, 'paths'));
  if (!paths) return true;
  return paths.some((p) => p === `${dir}/**` || p === '**');
}

/** The steps of a job, each { name, if, text }. */
function steps(job) {
  const node = child(job.lines, 'steps');
  if (!node) return [];
  const out = [];
  let cur = null;
  const base = Math.min(...node.lines.filter(isCode).map(indentOf));
  for (const line of node.lines) {
    if (isCode(line) && indentOf(line) === base && line.trim().startsWith('- ')) {
      cur = [line.replace('- ', '  ')];
      out.push(cur);
    } else if (cur) cur.push(line);
  }
  return out.map((ls) => ({
    name: child(ls, 'name')?.inline.replace(/^['"]|['"]$/g, '') ?? '',
    if: child(ls, 'if')?.inline ?? '',
  }));
}

const gatedOff = (cond) => cond === 'false' || /refs\/heads\/main/.test(cond);

export function checkWorkflow(text, spec) {
  const lines = text.split('\n');
  const problems = [];
  const on = child(lines, 'on');
  if (!on) return { preMain: false, problems: [`${spec.file}: no top-level on: block`] };

  const pr = child(on.lines, 'pull_request');
  const push = child(on.lines, 'push');
  const prOk = pr !== null && coversDir(pr, spec.dir);
  const pushOk = push !== null && (listOf(child(push.lines, 'branches')) ?? []).includes('develop') && coversDir(push, spec.dir);
  const preMain = prOk || pushOk;
  if (!preMain) {
    problems.push(`${spec.file}: no pull_request or develop push trigger covering ${spec.dir}/**`);
  }

  const jobsNode = child(lines, 'jobs');
  const jobNames = jobsNode
    ? jobsNode.lines.filter((l) => isCode(l) && indentOf(l) === Math.min(...jobsNode.lines.filter(isCode).map(indentOf)))
        .map((l) => l.trim().replace(/:.*$/, ''))
    : [];
  const jobs = jobNames.map((name) => {
    const node = child(jobsNode.lines, name);
    return { name, if: child(node.lines, 'if')?.inline ?? '', steps: steps(node) };
  });

  for (const stepName of spec.compileSteps) {
    const job = jobs.find((j) => j.steps.some((s) => s.name === stepName));
    if (!job) {
      problems.push(`${spec.file}: compile step "${stepName}" not found`);
      continue;
    }
    const step = job.steps.find((s) => s.name === stepName);
    if (gatedOff(step.if)) problems.push(`${spec.file}: step "${stepName}" is gated off before main (if: ${step.if})`);
    if (gatedOff(job.if)) problems.push(`${spec.file}: job ${job.name} running "${stepName}" is gated off before main (if: ${job.if})`);
  }

  for (const name of spec.mainOnlyJobs) {
    const job = jobs.find((j) => j.name === name);
    if (!job) problems.push(`${spec.file}: job ${name} not found`);
    else if (!gatedOff(job.if)) problems.push(`${spec.file}: job ${name} writes to main and must be if: false or name refs/heads/main (if: ${job.if || 'none'})`);
  }
  return { preMain, problems };
}

export function evaluate(root, specs = MOBILE_WORKFLOWS) {
  const problems = [];
  const notes = [];
  for (const spec of specs) {
    const path = join(root, '.github', 'workflows', spec.file);
    if (!existsSync(path)) {
      problems.push(`${spec.file}: does not exist`);
      continue;
    }
    const r = checkWorkflow(readFileSync(path, 'utf8'), spec);
    if (spec.pending) {
      if (r.preMain && r.problems.length === 0) {
        problems.push(`${spec.file}: now compiles before main; delete its pending entry in scripts/check-ci-triggers.mjs`);
      } else {
        notes.push(`${spec.file}: pending - ${spec.pending}`);
      }
    } else {
      problems.push(...r.problems);
    }
  }
  return { problems, notes };
}

function main() {
  const root = process.cwd();
  if (!existsSync(join(root, '.github', 'workflows'))) {
    console.error('[ci-triggers] run from the repo root (no .github/workflows here).');
    process.exit(1);
  }
  const { problems, notes } = evaluate(root);
  for (const n of notes) console.log(`[ci-triggers] ${n}`);
  if (problems.length) {
    console.error(`[ci-triggers] ${problems.length} problem(s):`);
    for (const p of problems) console.error(`  X ${p}`);
    process.exit(1);
  }
  const enforced = MOBILE_WORKFLOWS.filter((s) => !s.pending).map((s) => s.file);
  console.log(`[ci-triggers] ${enforced.join(', ')} compile before main.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
