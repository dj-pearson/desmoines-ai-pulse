#!/usr/bin/env node
// Fails a PR into main whose merge release-tag.yml could not tag (WEB-CI-058).
//
//   PR_TITLE="Release v1.4.0" PR_HEAD=develop node scripts/check-release-title.mjs
//
// The rule is releaseVersionFor() in scripts/lib/release.mjs, the one
// release-tag.yml tags with. Tags are read from `origin` with ls-remote, so a
// shallow checkout does not read as "no tags yet"; if that read fails, so does
// the check. Run by .github/workflows/release-title.yml.

import { execFileSync } from 'node:child_process';

import { releaseVersionFor } from './lib/release.mjs';

const { PR_TITLE: title, PR_HEAD: head } = process.env;
if (!title || !head) {
  console.error('PR_TITLE and PR_HEAD must both be set.');
  process.exit(2);
}

const tags = execFileSync('git', ['ls-remote', '--tags', '--refs', 'origin', 'v*'], { encoding: 'utf8' })
  .split('\n')
  .filter(Boolean)
  .map((line) => line.split('refs/tags/')[1]);

const result = releaseVersionFor({ title, head, tags });
if (!result.release) {
  console.log(`${head} is not develop, release/* or hotfix/*; merging it makes no release.`);
} else if (result.error) {
  // An annotation: the title is the PR author's text, so it must not be able to
  // start a second workflow command.
  const message = `${result.error}. Retitle this PR to "${result.retitle}".`;
  console.log(`::error title=Release title::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
  process.exit(1);
} else {
  console.log(`Merging this PR tags ${result.tag}.`);
}
