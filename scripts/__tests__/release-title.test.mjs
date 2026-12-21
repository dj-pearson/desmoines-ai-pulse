#!/usr/bin/env node
/**
 * WEB-CI-058: the version a PR into main releases, three ways.
 *   1. releaseVersionFor(), the shared rule.
 *   2. check-release-title.mjs as release-title.yml runs it, against a real
 *      git remote with tags.
 *   3. The script inside release-tag.yml, run with a fake GitHub client. PR #505
 *      was titled "Release v1.1.3" and that script could not read it.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { nextVersion, parseReleaseTitle, releaseVersionFor } from '../lib/release.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const yaml = createRequire(import.meta.url)('js-yaml');
let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : ` (${detail})`}`);
  if (!ok) failed++;
};

// 1. The rule. `want` is the tag, or [text the error holds, the retitle].
const TAGS = ['v1.1.3', 'v1.2.0', 'v1.10.0', 'ios-v9.9.9+1'];
const rule = (name, title, head, tags, want) => {
  const got = releaseVersionFor({ title, head, tags });
  const ok = Array.isArray(want)
    ? got.error?.includes(want[0]) && got.retitle === want[1] && !got.tag
    : got.tag === want && !got.error;
  check(name, ok, JSON.stringify(got));
};
rule('a good title', 'Release v1.11.0', 'develop', TAGS, 'v1.11.0');
rule('a good title with no tag yet', 'Release v1.1.3', 'develop', [], 'v1.1.3');
rule('a good title from release/*', 'Release v2.0.0', 'release/2.0.0', TAGS, 'v2.0.0');
rule('a missing version', 'Merge develop', 'develop', TAGS, ['is not "Release vX.Y.Z"', 'Release v1.10.1']);
rule('a missing version with no tag yet', 'Merge develop', 'develop', [], ['is not "Release vX.Y.Z"', 'Release v1.0.0']);
rule('a missing v keeps the version meant', 'Release 1.11.0', 'develop', TAGS, ['is not "Release vX.Y.Z"', 'Release v1.11.0']);
rule('trailing words are refused', 'Release v1.11.0 sharing', 'develop', TAGS, ['is not "Release vX.Y.Z"', 'Release v1.11.0']);
rule('a reused version', 'Release v1.2.0', 'develop', TAGS, ['v1.2.0 is already tagged', 'Release v1.10.1']);
rule('an untagged version below the latest', 'Release v1.9.0', 'develop', TAGS, ['not above the latest tag v1.10.0', 'Release v1.10.1']);
rule('a hotfix with no version is a patch', 'fix: stop the double charge', 'hotfix/charge', TAGS, 'v1.10.1');
rule("a hotfix's dependency version is not ours", 'hotfix: pin supabase-js 2.45.0', 'hotfix/pin', TAGS, 'v1.10.1');
rule('a hotfix may name its patch', 'Release v1.10.1', 'hotfix/charge', TAGS, 'v1.10.1');
rule('a hotfix may not name a minor', 'Release v1.11.0', 'hotfix/charge', TAGS, ['a hotfix is a patch release', 'Release v1.10.1']);
rule('a hotfix may not reuse a version', 'Release v1.10.0', 'hotfix/charge', TAGS, ['already tagged', 'Release v1.10.1']);
rule('a hotfix with no tag to bump', 'fix: x', 'hotfix/x', [], ['no v* tag to bump', 'Release v1.0.0']);
check('a work branch makes no release', releaseVersionFor({ title: 'feat: x', head: 'claude/x', tags: TAGS }).release === false);
check('the title release.mjs prints is one the rule reads', parseReleaseTitle(`Release v${nextVersion(TAGS)}`)?.join('.') === '1.10.1');

// 2. The check, against a real remote.
const dir = mkdtempSync(join(tmpdir(), 'release-title-'));
try {
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: dir, stdio: 'pipe' });
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'x');
  git('-c', 'tag.gpgSign=false', 'tag', '-a', 'v1.1.3', '-m', 'x');
  git('remote', 'add', 'origin', dir);
  const run = (PR_TITLE, PR_HEAD) =>
    spawnSync(process.execPath, [join(ROOT, 'scripts/check-release-title.mjs')], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, PR_TITLE, PR_HEAD },
    });
  const good = run('Release v1.2.0', 'develop');
  check('check: a good title exits 0 and names the tag', good.status === 0 && good.stdout.includes('tags v1.2.0'), good.stdout + good.stderr);
  const none = run('Ship it', 'develop');
  check('check: no version exits 1 and says what to retitle to', none.status === 1 && none.stdout.includes('Retitle this PR to "Release v1.1.4"'), none.stdout + none.stderr);
  const reused = run('Release v1.1.3', 'develop');
  check('check: a tag on the remote is seen as reused', reused.status === 1 && reused.stdout.includes('already tagged'), reused.stdout + reused.stderr);
  check('check: a hotfix passes with no version', run('fix: x', 'hotfix/x').stdout.includes('tags v1.1.4'));
  check('check: a work branch passes', run('feat: x', 'claude/x').status === 0);
  git('remote', 'set-url', 'origin', join(dir, 'gone'));
  check('check: tags it cannot read fail it', ![0, null].includes(run('Release v1.2.0', 'develop').status));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// 3. release-tag.yml's own script.
const { jobs } = yaml.load(readFileSync(join(ROOT, '.github/workflows/release-tag.yml'), 'utf8'));
const { script } = jobs['release-tag'].steps.find((s) => s.uses?.startsWith('actions/github-script')).with;
process.env.GITHUB_WORKSPACE = ROOT;
async function runTag(title, head, tags) {
  const seen = { tagged: [], released: [], failed: [] };
  const pr = { number: 505, title, body: 'notes', merged_at: 'x', base: { ref: 'main' }, head: { ref: head } };
  const github = {
    paginate: async () => tags.map((name) => ({ name, commit: { sha: `old-${name}` } })),
    rest: {
      repos: {
        listPullRequestsAssociatedWithCommit: async () => ({ data: [pr] }),
        listTags: null,
        getReleaseByTag: async () => { throw Object.assign(new Error('none'), { status: 404 }); },
        createRelease: async (r) => seen.released.push(r.tag_name),
      },
      git: {
        createTag: async () => ({ data: { sha: 'tagobj' } }),
        createRef: async (r) => seen.tagged.push(r.ref),
      },
    },
  };
  const core = { notice() {}, setFailed: (m) => seen.failed.push(m) };
  const AsyncFunction = (async () => {}).constructor;
  await new AsyncFunction('github', 'context', 'core', script)(github, { repo: { owner: 'o', repo: 'r' }, sha: 'abc12345' }, core);
  return seen;
}
const first = await runTag('Release v1.1.3', 'develop', []);
check('release-tag: PR #505, "Release v1.1.3" with no tags, is tagged', first.tagged[0] === 'refs/tags/v1.1.3' && first.released[0] === 'v1.1.3', JSON.stringify(first));
const minor = await runTag('Release v2.0.0', 'develop', ['v1.1.3']);
check('release-tag: the named version wins over a patch bump', minor.tagged[0] === 'refs/tags/v2.0.0', JSON.stringify(minor));
const hot = await runTag('fix: x', 'hotfix/x', ['v1.1.3']);
check('release-tag: a hotfix bumps the patch', hot.tagged[0] === 'refs/tags/v1.1.4', JSON.stringify(hot));
const bad = await runTag('Ship it', 'develop', ['v1.1.3']);
check('release-tag: no version tags nothing and names the retitle', !bad.tagged.length && !bad.released.length && bad.failed[0]?.includes('"Release v1.1.4"'), JSON.stringify(bad));
const work = await runTag('feat: x', 'claude/x', ['v1.1.3']);
check('release-tag: a work branch tags nothing and does not fail', !work.tagged.length && !work.failed.length);

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nall release title checks passed');
