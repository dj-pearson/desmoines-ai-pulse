// The develop -> main release, as data: the next version from the tags, and the
// release PR body built from what is on develop and not yet on main.
//
// Same shape as GradeThread's scripts/lib/release.mjs (Server repo,
// docs/ci-standard.md), with Des Moines Insider's deploy facts in the body:
// migrations are applied by hand with `supabase db push`, edge functions deploy
// themselves on the push to main (deploy-edge-functions.yml), Cloudflare Pages
// builds the site from main, and store builds are started by hand.
//
// It also decides the version a PR into main releases (releaseVersionFor), for
// both the check on the open PR (scripts/check-release-title.mjs) and the tag
// made after the merge (release-tag.yml), so the two cannot disagree.
//
// Pure functions. scripts/release.mjs feeds them git output;
// scripts/__tests__/release.test.mjs and release-title.test.mjs run them on
// fixtures.

/** With no v* tag yet, the first release. */
export const FIRST_VERSION = '1.0.0';

const SEMVER_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;

const compareVersions = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** The highest vX.Y.Z tag as [major, minor, patch], or undefined with none. */
function latestVersion(tags) {
  return tags
    .map((t) => SEMVER_TAG.exec(t.trim()))
    .filter(Boolean)
    .map((m) => m.slice(1).map(Number))
    .sort(compareVersions)
    .at(-1);
}

/** The highest vX.Y.Z tag, bumped. `tags` is a list of tag names. */
export function nextVersion(tags, bump = 'patch') {
  const latest = latestVersion(tags);
  if (!latest) return FIRST_VERSION;
  const [maj, min, pat] = latest;
  if (bump === 'major') return `${maj + 1}.0.0`;
  if (bump === 'minor') return `${maj}.${min + 1}.0`;
  return `${maj}.${min}.${pat + 1}`;
}

const RELEASE_TITLE = /^Release v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/**
 * [major, minor, patch] from a title that is exactly "Release vX.Y.Z", else
 * null. Exact on purpose: a hotfix titled "pin supabase-js 2.45.0" names a
 * dependency's version, not ours.
 */
export function parseReleaseTitle(title) {
  const m = RELEASE_TITLE.exec(title.trim());
  return m ? m.slice(1).map(Number) : null;
}

/**
 * What merging a PR into main releases. `head` is the PR's branch, `tags` the
 * repo's tag names. Returns one of:
 *   { release: false }                 not develop, release/* or hotfix/*
 *   { release: true, tag }             the tag the merge gets
 *   { release: true, error, retitle }  why it can't be tagged, and a title that can
 *
 * develop and release/* must name their version. A hotfix is a patch release:
 * it may leave the version out and get the latest tag's next patch, or name a
 * patch above it. With no tag yet there is nothing to bump, so it names one too.
 */
export function releaseVersionFor({ title, head, tags }) {
  const hotfix = head.startsWith('hotfix/');
  if (!hotfix && head !== 'develop' && !head.startsWith('release/')) return { release: false };

  const latest = latestVersion(tags);
  const named = parseReleaseTitle(title);
  const usable = (v) =>
    !latest || (compareVersions(v, latest) > 0 && (!hotfix || (v[0] === latest[0] && v[1] === latest[1])));
  // Keep the version the author meant when only the wording is off
  // ("Release 1.4.0"); otherwise the next patch.
  const loose = /^\s*release\b/i.test(title) ? /(\d+)\.(\d+)\.(\d+)/.exec(title)?.slice(1).map(Number) : null;
  const retitle = `Release v${loose && usable(loose) ? loose.join('.') : nextVersion(tags)}`;
  const fail = (error) => ({ release: true, error, retitle });

  if (!named) {
    if (hotfix && latest && !/^\s*release\b/i.test(title)) return { release: true, tag: `v${nextVersion(tags)}` };
    return fail(
      hotfix && !latest
        ? `the title "${title}" names no version and the repo has no v* tag to bump`
        : `the title "${title}" is not "Release vX.Y.Z"`,
    );
  }

  const tag = `v${named.join('.')}`;
  if (usable(named)) return { release: true, tag };
  if (tags.some((t) => t.trim() === tag)) return fail(`${tag} is already tagged`);
  if (compareVersions(named, latest) <= 0) return fail(`${tag} is not above the latest tag v${latest.join('.')}`);
  return fail(`${tag} is not a patch of v${latest.join('.')}, and a hotfix is a patch release`);
}

/** Migration files ADDED in the range (`git diff --name-status` lines). */
export function addedMigrations(nameStatus) {
  return nameStatus
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .filter(([status, path]) => status === 'A' && /^supabase\/migrations\/\d+_.+\.sql$/.test(path ?? ''))
    .map(([, path]) => path.split('/').pop())
    .sort();
}

/**
 * Edge function directories touched in the range (`git diff --name-only`
 * lines). `shared` is true when supabase/functions/_shared or config.toml
 * changed, which deploy-edge-functions.yml widens to every deployed function.
 */
export function changedEdgeFunctions(nameOnly) {
  const functions = new Set();
  let shared = false;
  for (const line of nameOnly.split('\n')) {
    const path = line.trim();
    if (path === 'supabase/config.toml') shared = true;
    const m = /^supabase\/functions\/([^/]+)\//.exec(path);
    if (!m) continue;
    if (m[1] === '_shared') shared = true;
    else functions.add(m[1]);
  }
  return { functions: [...functions].sort(), shared };
}

/** Which mobile trees the range touched (`git diff --name-only` lines). */
export function mobileSurfaces(nameOnly) {
  const paths = nameOnly.split('\n').map((l) => l.trim());
  return {
    ios: paths.some((p) => p.startsWith('ios/')),
    android: paths.some((p) => p.startsWith('android/')),
  };
}

/** Statements the Backward Compatibility rules in CLAUDE.md split across releases. */
const DESTRUCTIVE =
  /\b(DROP\s+COLUMN|DROP\s+TABLE|DROP\s+TYPE|RENAME\s+COLUMN|RENAME\s+TO|SET\s+NOT\s+NULL)\b/i;

/** True when migration SQL, comments stripped, holds a destructive statement. */
export function isDestructive(sql) {
  return DESTRUCTIVE.test(sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, ''));
}

// What a reader of the release wants listed. docs, test, chore, ci, build and
// style commits are counted, not listed.
const LISTED = [
  { type: 'feat', title: 'Features' },
  { type: 'fix', title: 'Fixes' },
  { type: 'perf', title: 'Performance' },
  { type: 'refactor', title: 'Refactors' },
];
const HOUSEKEEPING = new Set(['docs', 'test', 'chore', 'ci', 'build', 'style']);

/**
 * Sort commit subjects into the listed sections, an "other" list for subjects
 * that are not conventional commits, and a count of housekeeping commits.
 */
export function groupCommits(subjects) {
  const sections = new Map(LISTED.map((s) => [s.type, []]));
  const other = [];
  let housekeeping = 0;
  for (const subject of subjects) {
    const m = /^(\w+)(?:\(([^)]*)\))?!?:\s*(.+)$/.exec(subject);
    const type = m?.[1].toLowerCase();
    if (m && sections.has(type)) sections.get(type).push(m[2] ? `**${m[2]}:** ${m[3]}` : m[3]);
    else if (m && HOUSEKEEPING.has(type)) housekeeping += 1;
    else other.push(subject);
  }
  return {
    sections: LISTED.map((s) => ({ title: s.title, items: sections.get(s.type) })).filter((s) => s.items.length),
    other,
    housekeeping,
  };
}

/**
 * The PR body.
 *
 * GitHub refuses a PR body over 65,536 characters, so the commit list stops at
 * `maxListed` lines and says how many it left out and how to see them. Every
 * migration and edge function is always listed: those are what the checklist
 * below them acts on.
 */
export function releaseBody({
  version,
  base,
  head,
  subjects,
  migrations,
  destructive = [],
  edge,
  mobile,
  maxListed = 200,
}) {
  const out = [`Release v${version}: ${subjects.length} commit(s) from \`${head}\` onto \`${base}\`.`, ''];

  const { sections, other, housekeeping } = groupCommits(subjects);
  let room = maxListed;
  let dropped = 0;
  const list = (title, items) => {
    if (!items.length) return;
    const shown = items.slice(0, Math.max(room, 0));
    dropped += items.length - shown.length;
    room -= shown.length;
    if (!shown.length) return;
    out.push(`## ${title}`, '');
    for (const item of shown) out.push(`- ${item}`);
    out.push('');
  };
  for (const s of sections) list(s.title, s.items);
  list('Other', other);
  if (dropped) out.push(`${dropped} more not listed here: \`git log --oneline ${base}..${head}\`.`, '');
  if (housekeeping) out.push(`Plus ${housekeeping} docs, test, chore and CI commit(s).`, '');

  out.push('## Migrations included', '');
  if (migrations.length === 0) out.push('None.', '');
  else {
    const flagged = new Set(destructive);
    for (const m of migrations) {
      out.push(
        `- \`${m}\`${flagged.has(m) ? ' **destructive: check the deprecation flow in CLAUDE.md (Backward Compatibility) before applying.**' : ''}`,
      );
    }
    out.push('');
  }

  out.push('## Edge functions', '');
  if (!edge.functions.length && !edge.shared) out.push('None changed.', '');
  else {
    if (edge.functions.length) out.push(edge.functions.map((f) => `\`${f}\``).join(', '), '');
    if (edge.shared) {
      out.push('`_shared/` or `config.toml` changed, so every function that is already deployed is redeployed.', '');
    }
    out.push('`deploy-edge-functions.yml` deploys these on the push to `main`.', '');
  }

  if (mobile.ios || mobile.android) {
    const which = [mobile.ios && 'iOS', mobile.android && 'Android'].filter(Boolean).join(' and ');
    out.push(
      '## Mobile',
      '',
      `${which} source changed. This release does not start a store build: run \`ios-native-release.yml\` / \`android-release.yml\` by hand when the binary should ship.`,
      '',
    );
  }

  out.push('## Before merge', '');
  out.push(
    migrations.length
      ? '- [ ] `supabase db push --dry-run`, then `supabase db push`, so the database has the new shape before the site that reads it deploys'
      : '- [ ] `supabase db push --dry-run` says "Remote database is up to date."',
  );
  out.push('- [ ] The required checks on this PR are green');
  out.push('', '## After merge', '');
  out.push('1. [ ] Cloudflare Pages builds `main`; the production deploy finishes.');
  out.push(
    edge.functions.length || edge.shared
      ? '2. [ ] The `Deploy Edge Functions` run for the merge commit is green.'
      : '2. [ ] Edge functions: nothing to deploy.',
  );
  out.push(`3. [ ] The \`Release tag\` run tagged the merge commit \`v${version}\` and published the GitHub Release.`);
  out.push('4. [ ] The `Back-merge` run left `develop` containing `main`.');
  return out.join('\n');
}
