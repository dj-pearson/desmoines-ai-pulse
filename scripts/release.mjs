#!/usr/bin/env node
// The develop -> main release PR's title and body.
//
//   npm run release                    next patch version
//   npm run release -- --minor|--major
//   npm run release -- --out <file>    also write the body to a file
//
// Read-only: it reads tags and the difference between origin/main and
// origin/develop. Opening the PR is the /release command's step
// (.claude/commands/release.md). Run `git fetch --tags origin` first.
//
// The first line printed is the PR title. Tagging is not this
// script's job: merging the PR is the release, and release-tag.yml tags the
// merge commit from the version in that title.

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

import {
  addedMigrations,
  changedEdgeFunctions,
  isDestructive,
  mobileSurfaces,
  nextVersion,
  releaseBody,
} from './lib/release.mjs';

const args = process.argv.slice(2);
const git = (a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const base = 'origin/main';
const head = 'origin/develop';
const bump = args.includes('--major') ? 'major' : args.includes('--minor') ? 'minor' : 'patch';

const version = nextVersion(git(['tag', '-l', 'v*']).split('\n'), bump);
// Three dots for the diffs: what develop added since it last contained main.
const range = `${base}...${head}`;
const subjects = git(['log', '--no-merges', '--pretty=format:%s', `${base}..${head}`])
  .split('\n')
  .filter(Boolean);

if (subjects.length === 0) {
  console.error(`Nothing to release: ${head} has no commits that ${base} lacks.`);
  process.exit(1);
}

const nameOnly = git(['diff', '--name-only', range]);
const migrations = addedMigrations(git(['diff', '--name-status', range, '--', 'supabase/migrations']));
const destructive = migrations.filter((m) => isDestructive(git(['show', `${head}:supabase/migrations/${m}`])));

const title = `Release v${version}`;
const body = releaseBody({
  version,
  base,
  head,
  subjects,
  migrations,
  destructive,
  edge: changedEdgeFunctions(nameOnly),
  mobile: mobileSurfaces(nameOnly),
});

const outAt = args.indexOf('--out');
if (outAt !== -1 && args[outAt + 1]) writeFileSync(args[outAt + 1], `${body}\n`);
console.log(`${title}\n\n${body}`);
