#!/usr/bin/env node
/**
 * WEB-CI-044: the pieces of scripts/check-develop-push-triggers.mjs, plus the
 * real tree. The negative fixture is the shape every gate had before the fix:
 * pull_request only.
 */
import { createRequire } from 'node:module';
import {
  requiredContexts,
  runsOnPushTo,
  findProblems,
  loadWorkflows,
  RULESETS,
  EXTRA_GATES,
} from '../check-develop-push-triggers.mjs';
import { readFileSync } from 'node:fs';

const yaml = createRequire(import.meta.url)('js-yaml');

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`);
  if (!ok) failed++;
};

const on = (text) => yaml.load(`on:\n${text}`).on;

// Trigger shapes.
check('pull_request only does not run on push', !runsOnPushTo(on('  pull_request:\n    branches: [develop]\n')));
check('push to develop runs', runsOnPushTo(on('  push:\n    branches: [develop]\n')));
check('push to main only does not', !runsOnPushTo(on('  push:\n    branches: [main]\n')));
check('a bare push runs on every branch', runsOnPushTo(on('  push:\n')));
check('on: push as a string', runsOnPushTo('push'));
check('on: [push, pull_request] as a list', runsOnPushTo(['pull_request', 'push']));
check('a branch glob covers develop', runsOnPushTo(on("  push:\n    branches: ['dev*']\n")));
check('branches-ignore develop excludes it', !runsOnPushTo(on('  push:\n    branches-ignore: [develop]\n')));
check('tags-only push runs on no branch', !runsOnPushTo(on("  push:\n    tags: ['v*']\n")));
check('`on: push` parses as the key "on", not true', yaml.load('on:\n  push:\n').on !== undefined);

// Ruleset reading.
const ruleset = {
  rules: [
    { type: 'deletion' },
    { type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'A' }, { context: 'B' }] } },
  ],
};
check('reads required contexts', JSON.stringify(requiredContexts(ruleset)) === '["A","B"]');
check('a ruleset with no checks yields none', requiredContexts({ rules: [{ type: 'deletion' }] }).length === 0);

// findProblems on fixtures.
const wf = (file, onText, jobName) => ({
  file,
  doc: yaml.load(`name: x\non:\n${onText}jobs:\n  j:\n    name: ${jobName}\n    runs-on: ubuntu-latest\n`),
});
const prOnly = wf('pr-checks.yml', '  pull_request:\n    branches: [main, develop]\n', 'Gate');
const withPush = wf('pr-checks.yml', '  pull_request:\n  push:\n    branches: [develop]\n', 'Gate');

const neg = findProblems([prOnly], ['Gate'], {});
check('negative: a required job in a pull_request-only workflow fails', neg.length === 1 && /no push trigger/.test(neg[0]), neg.join('; '));
check('positive: the same workflow with push to develop passes', findProblems([withPush], ['Gate'], {}).length === 0);
const renamed = findProblems([withPush], ['Gate (renamed)'], {});
check('a required context no job carries fails', renamed.length === 1 && /name of no job/.test(renamed[0]));
const extraMissing = findProblems([withPush], ['Gate'], { 'audit.yml': 'audit' });
check('a missing extra gate workflow fails', extraMissing.length === 1 && /missing/.test(extraMissing[0]));
const extraPrOnly = findProblems([withPush, wf('audit.yml', '  pull_request:\n', 'Audit')], ['Gate'], { 'audit.yml': 'audit' });
check('an extra gate on pull_request only fails', extraPrOnly.length === 1 && /audit\.yml/.test(extraPrOnly[0]));

// The real tree.
const root = process.cwd();
const contexts = [...new Set(RULESETS.flatMap((r) => requiredContexts(JSON.parse(readFileSync(r, 'utf8')))))];
const workflows = loadWorkflows(root);
check('the rulesets require at least six contexts', contexts.length >= 6, String(contexts.length));
const real = findProblems(workflows, contexts);
check('the real tree has no problems', real.length === 0, real.join('; '));

// Counter-assertion on the real tree: strip the push trigger from pr-checks
// and the check names every context it carries.
const stripped = workflows.map((w) => {
  if (w.file !== 'pr-checks.yml') return w;
  const doc = structuredClone(w.doc);
  delete doc.on.push;
  return { file: w.file, doc };
});
const strippedProblems = findProblems(stripped, contexts);
check(
  'removing push from the real pr-checks.yml fails its four required jobs',
  strippedProblems.length === 4 && strippedProblems.every((p) => p.startsWith('pr-checks.yml')),
  strippedProblems.join('; '),
);
const noExtra = workflows.map((w) => {
  if (w.file !== 'subscription-sync-tests.yml') return w;
  const doc = structuredClone(w.doc);
  delete doc.on.push;
  return { file: w.file, doc };
});
check(
  'removing push from the real Deno lane fails it',
  findProblems(noExtra, contexts).some((p) => p.startsWith('subscription-sync-tests.yml')),
);
check('EXTRA_GATES names three workflows', Object.keys(EXTRA_GATES).length === 3);

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nAll check-develop-push-triggers checks passed.');
