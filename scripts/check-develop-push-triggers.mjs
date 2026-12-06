#!/usr/bin/env node
/**
 * Every gate also runs on a push to develop (WEB-CI-044).
 *
 * Since 2026-11-08 all non-emergency work is committed to develop directly,
 * with no PR (CLAUDE.md, "Work goes straight to develop"). Every gate in
 * .github/workflows triggered on pull_request only, so for four weeks the
 * branch all work lands on ran nothing but CodeQL, and the first automated
 * signal on a change was the release PR into main, hundreds of commits later.
 *
 * What it checks:
 *   1. Every context the main and release rulesets require is the `name:` of
 *      some job in .github/workflows (a renamed job would otherwise drop the
 *      gate silently), and that job's workflow runs on a push to develop.
 *   2. The workflows in EXTRA_GATES, which no ruleset requires but which the
 *      story names as gates (the Deno lane, the npm audit gate, the diff
 *      secret scan), run on a push to develop too.
 *
 * A gate, not a ratchet. Offline; reads only the repo.
 *
 *   node scripts/check-develop-push-triggers.mjs
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export const RULESETS = ['.github/rulesets/main.json', '.github/rulesets/release.json'];
export const WORKFLOW_DIR = '.github/workflows';

/** Workflows no ruleset requires that must still gate develop, with why. */
export const EXTRA_GATES = {
  'subscription-sync-tests.yml': 'the Deno edge-function and cross-platform contract suites',
  'dependency-audit-pr.yml': 'the npm audit high/critical gate',
  'secret-scan.yml': 'the added-lines key and Secrets-file scan',
};

/** The required status check contexts named in a ruleset JSON object. */
export function requiredContexts(ruleset) {
  const out = [];
  for (const rule of ruleset?.rules ?? []) {
    if (rule?.type !== 'required_status_checks') continue;
    for (const c of rule.parameters?.required_status_checks ?? []) {
      if (typeof c?.context === 'string') out.push(c.context);
    }
  }
  return out;
}

/** GitHub branch filter glob -> RegExp (`*` stops at `/`, `**` does not). */
function branchGlob(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*' && glob[i + 1] === '*') {
      re += '.*';
      i++;
    } else if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '.';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

function matchesAny(branch, globs) {
  return (Array.isArray(globs) ? globs : [globs]).some((g) => typeof g === 'string' && branchGlob(g).test(branch));
}

/**
 * Whether a parsed workflow's `on:` runs on a push to `branch`. `on` may be a
 * string, a list of event names, or a map; a push with no branch filter runs
 * on every branch.
 */
export function runsOnPushTo(on, branch = 'develop') {
  if (on === 'push') return true;
  if (Array.isArray(on)) return on.includes('push');
  if (!on || typeof on !== 'object' || !('push' in on)) return false;
  const push = on.push ?? {};
  if (push.branches !== undefined) return matchesAny(branch, push.branches);
  if (push['branches-ignore'] !== undefined) return !matchesAny(branch, push['branches-ignore']);
  // tags-only: a push filtered to tags runs on no branch push.
  if (push.tags !== undefined && push.branches === undefined) return false;
  return true;
}

/**
 * workflows: [{ file, doc }] with `doc` the parsed YAML.
 * Returns { problems, contexts, extras } where problems are strings.
 */
export function findProblems(workflows, contexts, extras = EXTRA_GATES) {
  const problems = [];
  for (const ctx of contexts) {
    const owners = workflows.filter(({ doc }) =>
      Object.values(doc?.jobs ?? {}).some((job) => job && job.name === ctx),
    );
    if (owners.length === 0) {
      problems.push(`required context "${ctx}" is the name of no job in ${WORKFLOW_DIR}`);
      continue;
    }
    for (const { file, doc } of owners) {
      if (!runsOnPushTo(doc.on)) {
        problems.push(`${file} carries required context "${ctx}" but has no push trigger for develop`);
      }
    }
  }
  for (const [file, why] of Object.entries(extras)) {
    const wf = workflows.find((w) => w.file === file);
    if (!wf) problems.push(`${file} (${why}) is missing from ${WORKFLOW_DIR}`);
    else if (!runsOnPushTo(wf.doc.on)) problems.push(`${file} (${why}) has no push trigger for develop`);
  }
  return problems;
}

export function loadWorkflows(root) {
  const yaml = createRequire(import.meta.url)('js-yaml');
  const dir = join(root, WORKFLOW_DIR);
  return readdirSync(dir)
    .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
    .map((file) => ({ file, doc: yaml.load(readFileSync(join(dir, file), 'utf8')) }));
}

function main() {
  const root = process.cwd();
  const contexts = new Set();
  for (const r of RULESETS) {
    if (!existsSync(join(root, r))) {
      console.error(`[develop-push] ${r} is missing - refusing to pass.`);
      process.exit(1);
    }
    for (const c of requiredContexts(JSON.parse(readFileSync(join(root, r), 'utf8')))) contexts.add(c);
  }
  if (contexts.size === 0) {
    console.error('[develop-push] the rulesets require no status check - refusing to pass on nothing.');
    process.exit(1);
  }
  let workflows;
  try {
    workflows = loadWorkflows(root);
  } catch (e) {
    console.error(`[develop-push] could not read the workflows: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
  const problems = findProblems(workflows, [...contexts]);
  console.log(
    `[develop-push] ${contexts.size} required context(s), ${Object.keys(EXTRA_GATES).length} extra gate workflow(s), ${workflows.length} workflow(s) read.`,
  );
  if (problems.length === 0) {
    console.log('OK Every required gate runs on a push to develop.');
    process.exit(0);
  }
  console.error('\nX Gates that a direct commit to develop never meets:');
  for (const p of problems) console.error(`  ${p}`);
  console.error(
    '\nWork lands on develop without a PR (CLAUDE.md), so a gate that runs only on\n' +
      'pull_request checks nothing there. Add `push: branches: [develop]` to its `on:`.',
  );
  process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
