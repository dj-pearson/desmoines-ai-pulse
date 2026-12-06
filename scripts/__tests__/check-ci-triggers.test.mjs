#!/usr/bin/env node
/**
 * XPLAT-018: scripts/check-ci-triggers.mjs on fixtures, on the real tree, and
 * on the real ios-ci.yml with each fix taken back out.
 */
import { readFileSync } from 'node:fs';
import { child, listOf, checkWorkflow, evaluate, MOBILE_WORKFLOWS } from '../check-ci-triggers.mjs';

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`);
  if (!ok) failed++;
};

// Lists, inline and block.
check('inline list', listOf(child(['b: [main, develop]'], 'b')).join() === 'main,develop');
check('block list strips quotes', listOf(child(['p:', "  - 'ios/**'", '  - "x"'], 'p')).join() === 'ios/**,x');
check('a missing key is null', child(['a: 1'], 'b') === null);

const spec = { file: 'f.yml', dir: 'app', compileSteps: ['Build'], mainOnlyJobs: ['bump'] };
const wf = (on, buildIf = '', bumpIf = 'false') => `name: X
on:
${on}
jobs:
  bump:
    runs-on: ubuntu-latest
${bumpIf ? `    if: ${bumpIf}\n` : ''}    steps:
      - name: Push
        run: git push
  build:
    runs-on: macos-15
    steps:
      - name: Checkout
        uses: actions/checkout@v4
      - name: Build
${buildIf ? `        if: ${buildIf}\n` : ''}        run: make
`;
const mainOnly = '  push:\n    branches: [main]\n    paths:\n      - \'app/**\'';
const withPr = `${mainOnly}\n  pull_request:\n    paths:\n      - 'app/**'`;
const withDevelop = '  push:\n    branches: [main, develop]\n    paths:\n      - \'app/**\'';

check('main-only push is refused', checkWorkflow(wf(mainOnly), spec).problems.length === 1);
check('pull_request passes', checkWorkflow(wf(withPr), spec).problems.length === 0, checkWorkflow(wf(withPr), spec).problems.join('; '));
check('develop push passes', checkWorkflow(wf(withDevelop), spec).problems.length === 0);
check(
  'a pull_request for other paths does not count',
  checkWorkflow(wf(`${mainOnly}\n  pull_request:\n    paths:\n      - 'web/**'`), spec).problems.length === 1,
);
check('pull_request with no paths counts', checkWorkflow(wf(`${mainOnly}\n  pull_request:`), spec).problems.length === 0);
check(
  'a compile step gated to main is refused',
  checkWorkflow(wf(withPr, "github.ref == 'refs/heads/main'"), spec).problems.some((p) => p.includes('"Build"')),
);
check('a compile step switched off is refused', checkWorkflow(wf(withPr, 'false'), spec).problems.length === 1);
check('an always() step passes', checkWorkflow(wf(withPr, 'always()'), spec).problems.length === 0);
check(
  'a main-only job a PR could start is refused',
  checkWorkflow(wf(withPr, '', ''), spec).problems.some((p) => p.includes('job bump')),
);
check(
  'a main-only job gated to main passes',
  checkWorkflow(wf(withPr, '', "github.ref == 'refs/heads/main'"), spec).problems.length === 0,
);
check(
  'a missing compile step is refused',
  checkWorkflow(wf(withPr), { ...spec, compileSteps: ['Nope'] }).problems.some((p) => p.includes('not found')),
);

// The real tree.
const real = evaluate(process.cwd());
check('the repo passes', real.problems.length === 0, real.problems.join('; '));

// The real ios-ci.yml, each fix reverted. Counter-assertions for the pass above.
const ios = MOBILE_WORKFLOWS.find((s) => s.file === 'ios-ci.yml');
const iosText = readFileSync('.github/workflows/ios-ci.yml', 'utf8');
check('real ios-ci.yml passes', checkWorkflow(iosText, ios).problems.length === 0);
const preFix = iosText
  .replace('branches: [main, develop]', 'branches: [main]')
  .replace(/\n {2}pull_request:\n(?: {4}.*\n)+/, '\n');
check('ios-ci.yml as it was (main only) fails', checkWorkflow(preFix, ios).problems.some((p) => p.includes('no pull_request')));
const gated = iosText.replace(
  '      - name: Run unit tests\n',
  "      - name: Run unit tests\n        if: github.ref == 'refs/heads/main'\n",
);
check('ios-ci.yml with unit tests gated to main fails', checkWorkflow(gated, ios).problems.some((p) => p.includes('Run unit tests')));
const bumpOn = iosText.replace(/(version-bump:[\s\S]*?\n {4}if: )false/, '$1always()');
check('ios-ci.yml with version-bump enabled for PRs fails', checkWorkflow(bumpOn, ios).problems.some((p) => p.includes('version-bump')));

// The Android entry is pending, and would fail if it were not.
const android = MOBILE_WORKFLOWS.find((s) => s.file === 'android-ci.yml');
const androidText = readFileSync('.github/workflows/android-ci.yml', 'utf8');
const androidResult = checkWorkflow(androidText, { ...android, pending: undefined });
if (android.pending) {
  check('android-ci.yml is still main-only while pending', !androidResult.preMain);
}
check('android compile steps are found', !androidResult.problems.some((p) => p.includes('not found')), androidResult.problems.join('; '));

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
