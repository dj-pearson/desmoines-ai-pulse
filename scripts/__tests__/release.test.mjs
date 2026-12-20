#!/usr/bin/env node
/**
 * scripts/lib/release.mjs on fixtures: the version a release gets and the body
 * its PR carries. Each "is flagged" check has a counter-check that the same
 * function stays quiet on the harmless shape.
 */
import {
  FIRST_VERSION,
  addedMigrations,
  changedEdgeFunctions,
  groupCommits,
  isDestructive,
  mobileSurfaces,
  nextVersion,
  releaseBody,
} from '../lib/release.mjs';

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`);
  if (!ok) failed++;
};

// Versions.
check('no tags gives the first version', nextVersion([]) === FIRST_VERSION);
check('non-release tags are ignored', nextVersion(['ios-v1.2.1+4', 'nightly', '']) === FIRST_VERSION);
check('patch bump', nextVersion(['v1.2.3']) === '1.2.4');
check('minor bump resets patch', nextVersion(['v1.2.3'], 'minor') === '1.3.0');
check('major bump resets minor and patch', nextVersion(['v1.2.3'], 'major') === '2.0.0');
check('highest tag wins numerically, not as text', nextVersion(['v1.9.0', 'v1.10.0', 'v1.2.9']) === '1.10.1');

// Migrations.
const status = [
  'A\tsupabase/migrations/20261206000010_claim_rpcs_return_slug.sql',
  'M\tsupabase/migrations/20261115000041_guard.sql',
  'A\tsupabase/migrations/README.md',
  'A\tsupabase/migrations/20261206000002_earlier.sql',
].join('\n');
check(
  'only added .sql migrations, sorted',
  addedMigrations(status).join() === '20261206000002_earlier.sql,20261206000010_claim_rpcs_return_slug.sql',
);
check('no migrations in an empty diff', addedMigrations('').length === 0);

check('DROP COLUMN is destructive', isDestructive('ALTER TABLE events DROP COLUMN old_name;'));
check('SET NOT NULL is destructive', isDestructive('ALTER TABLE a ALTER COLUMN b SET NOT NULL;'));
check('ADD COLUMN is not', !isDestructive('ALTER TABLE events ADD COLUMN slug text;'));
check('a destructive word in a comment is not', !isDestructive('-- we never DROP TABLE here\nSELECT 1;'));

// Edge functions.
const edge = changedEdgeFunctions(
  ['supabase/functions/version-check/index.ts', 'supabase/functions/ai-crawler/deno.json', 'src/App.tsx'].join('\n'),
);
check('edge function dirs, sorted and deduped', edge.functions.join() === 'ai-crawler,version-check' && !edge.shared);
const shared = changedEdgeFunctions('supabase/functions/_shared/email.ts');
check('_shared sets shared and names no function', shared.shared && shared.functions.length === 0);
check('config.toml sets shared', changedEdgeFunctions('supabase/config.toml').shared);
check('a web-only diff touches no edge function', changedEdgeFunctions('src/App.tsx').functions.length === 0);

// Mobile.
check('ios tree is seen', mobileSurfaces('ios/project.yml').ios && !mobileSurfaces('ios/project.yml').android);
check('android tree is seen', mobileSurfaces('android/app/build.gradle').android);
check('web paths are not mobile', !mobileSurfaces('src/ios/readme.md').ios);

// Commit grouping.
const grouped = groupCommits([
  'feat(events): add a series page',
  'fix: stop the double charge',
  'docs(prd): record round 4',
  'ci(mobile): retry API 26',
  'Merge something by hand',
]);
check('feat goes under Features with its scope', grouped.sections[0].title === 'Features' && grouped.sections[0].items[0] === '**events:** add a series page');
check('fix without a scope', grouped.sections[1].items[0] === 'stop the double charge');
check('docs and ci are counted, not listed', grouped.housekeeping === 2);
check('a non-conventional subject is kept under other', grouped.other.join() === 'Merge something by hand');

// The body.
const input = {
  version: '1.4.0',
  base: 'origin/main',
  head: 'origin/develop',
  subjects: ['feat: a', 'fix: b', 'docs: c'],
  migrations: ['20261206000010_x.sql', '20261206000011_y.sql'],
  destructive: ['20261206000011_y.sql'],
  edge: { functions: ['version-check'], shared: false },
  mobile: { ios: true, android: false },
};
const body = releaseBody(input);
check('body opens with the version and commit count', body.startsWith('Release v1.4.0: 3 commit(s)'));
check('every migration is listed', body.includes('`20261206000010_x.sql`') && body.includes('`20261206000011_y.sql`'));
check('only the destructive migration is flagged', body.split('\n').filter((l) => l.includes('destructive:')).length === 1 && body.includes('`20261206000011_y.sql` **destructive'));
check('migrations make db push a before-merge step', body.includes('then `supabase db push`'));
check('changed edge function is named', body.includes('`version-check`') && body.includes('Deploy Edge Functions'));
check('iOS change says no store build starts', body.includes('## Mobile') && body.includes('iOS source changed'));
check('the tag step names the version', body.includes('`v1.4.0`'));

const quiet = releaseBody({ ...input, migrations: [], destructive: [], edge: { functions: [], shared: false }, mobile: { ios: false, android: false } });
check('no migrations says None and asks only for the dry run', quiet.includes('## Migrations included\n\nNone.') && !quiet.includes('then `supabase db push`'));
check('no edge change says so', quiet.includes('None changed.') && quiet.includes('nothing to deploy'));
check('no mobile change has no Mobile section', !quiet.includes('## Mobile'));

const many = releaseBody({ ...input, subjects: Array.from({ length: 30 }, (_, i) => `fix: number ${i}`), maxListed: 10 });
check('a long list stops at the cap and says how many it left out', many.includes('20 more not listed here') && many.split('\n').filter((l) => l.startsWith('- number')).length === 10);
check('a short list leaves nothing out', !body.includes('more not listed here'));

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nall release checks passed');
