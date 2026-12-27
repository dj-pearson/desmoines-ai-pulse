export const meta = {
  name: 'module-round',
  description: 'Audit, plan, build and sign off modules on every platform, with one manager per module that reviews work it did not build',
  whenToUse: 'Running docs/module-program. args: { modules, repo, base, tools, date, trailers, maxRounds, resume }',
  phases: [
    { title: 'Audit', detail: 'one read-only agent per module and platform' },
    { title: 'Plan', detail: 'manager checks the findings and writes one plan per platform' },
    { title: 'Build', detail: 'one agent per platform in its own worktree' },
    { title: 'Review', detail: 'manager integrates, verifies, scores and decides' },
  ],
}

// args.modules    entries from docs/module-program/modules.json, each with `index`
// args.repo       absolute path of the main checkout
// args.base       sha every worktree starts from
// args.tools      directory holding heavy.sh, android-check.sh, ios-parse.sh
// args.maxRounds  build/review rounds before a module is returned as open
// args.resume     optional { [moduleId]: { plans, sha } }: skip audit and plan,
//                 start building from a previous punch list
const { modules: MODULES, repo: REPO, base: BASE, tools: TOOLS, date: DATE, trailers: TRAILERS } = args
const MAX_ROUNDS = args.maxRounds || 2
const RESUME = args.resume || {}

const str = { type: 'string' }
const obj = (properties) => ({ type: 'object', properties, required: Object.keys(properties) })
const list = (items) => ({ type: 'array', items })

const ITEM = obj({
  title: str, severity: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'] },
  evidence: { type: 'string', description: 'file:line and what the code does there' },
  impact: { type: 'string', description: 'who hits it and what they see' },
  change: { type: 'string', description: 'the concrete change' },
})
const AUDIT = obj({ summary: str, findings: list(ITEM), already_good: str, unverified: str })
const PLAN = obj({
  summary: str,
  rejected: { type: 'string', description: 'findings thrown out and why' },
  platforms: list(obj({ platform: str, items: list(ITEM), owns_backend: { type: 'boolean' } })),
})
const BUILD = obj({ sha: { type: 'string', description: 'full sha of your last commit, empty if none' }, done: list(str), not_done: list(str), verification: str })
const SCORES = obj(Object.fromEntries(
  ['correctness', 'ui_ux', 'accessibility', 'performance', 'security', 'resilience', 'tests', 'differentiation']
    .map((k) => [k, { type: 'integer', minimum: 0, maximum: 5 }])))
const REVIEW = obj({
  sha: { type: 'string', description: 'full sha of the integrated head' },
  platforms: list(obj({
    platform: str, verdict: { type: 'string', enum: ['pass', 'blocked', 'open'] }, scores: SCORES,
    reasons: str, unverified: str, blockers: list(str), punch_list: list(ITEM),
  })),
  verification: str,
})

const PATHS = {
  web: 'src/ and functions/', ios: 'ios/', android: 'android/', backend: 'supabase/',
}
const about = (m) => `Module "${m.name}" (id ${m.id}) of Des Moines Insider. Surfaces, as prefixes: web routes ${JSON.stringify(m.web)}, iOS views ${JSON.stringify(m.ios)}, Android screens ${JSON.stringify(m.android)}, edge functions ${JSON.stringify(m.edge)}. Follow the imports from there (hooks, view models, services, RPCs).`
const setup = (sha) => `Setup first: you are in your own git worktree. Run \`git reset --hard ${sha}\`; if node_modules is missing, \`ln -s ${REPO}/node_modules node_modules\`. Never edit or run git commands in ${REPO} itself, never push, never stop processes you did not start. Other agents share this 4-core machine: wrap vitest over more than a few files, tsc, eslint over the tree, vite build and Playwright in \`${TOOLS}/heavy.sh <command>\`, serve any preview on a random free port, and keep temp files in ${TOOLS}/${'$'}(basename $PWD)/.`
const CHECKS = `Checks. Web: eslint on changed files, npm run type-check, vitest for what you touched, the relevant check-* scripts. Backend: npm run type-check:functions, check-edge-types, check-edge-auth, check-migrations-parse, check-migration-order, check-schema, and the whole Deno lane with \`${TOOLS}/deno-lane.sh <worktree>\` (some suites scan src/ and the clients for exact text, so run it for web changes too; never commit a deno.lock change). Android: \`${TOOLS}/android-check.sh <worktree>\` (compile and unit tests; serialised). If it fails on fetching dependencies rather than on code, say "not compiled" and do not route around it. iOS: \`${TOOLS}/ios-parse.sh <worktree>\` checks syntax only; there is no type checker here, so confirm every symbol, initialiser and argument label you use by opening its declaration. CI compiles it afterwards.`
const RULES = `Rules that have bitten before: migrations are additive and idempotent, old app binaries keep working, money is decided on the server, no new vendor or paid API, no invented data or copy that claims something the data does not support, never loosen a test, ratchet or baseline to get green. Test dates must not depend on today's date. Android minSdk is 26: java.time and java.util members added later (LocalDate.EPOCH, List.getFirst, List.reversed) compile here and crash on a phone. Never put an exception's raw message in a log or on screen (SafeErrorText and userMessage on Android). A live-site outage or anything outside this module is reported in your answer, not fixed here: another session may already be on it. UI: use the existing tokens and components; no gradients-as-decoration, no eyebrow labels, no nested cards; both themes; 44pt/48dp targets.`

async function audit(m, platform) {
  return agent(
`Read-only audit. ${about(m)}
Platform: ${platform}, in ${REPO}${platform === 'web' ? ' (src/, functions/, plus the edge functions and SQL this module calls)' : ` (${PATHS[platform]})`}. Do not modify anything there.

Read docs/module-program/README.md for the rubric and the ${m.id} section of docs/module-program/BENCHMARK.md. Earlier work is written down in docs/page-plans/, docs/ios-deep-dive/, docs/improvement-loops/lanes/ and prd.json (search it, it is 1,200 stories; the notes field records what was refused and why). Do not report something already fixed or already refused unless circumstances changed, and say so.

Read the whole surface, not a sample. Trace the real journeys end to end: first visit, slow network, offline, empty result, error, signed out, long text, large type, screen reader, past-dated or missing data. Look for wrong behaviour first, then abuse and privacy, then performance (query count, over-fetching, re-renders, main-thread work), then craft, then what a rival does better. ${platform === 'web' ? 'You may load the live site https://desmoinesinsider.com in Playwright and take screenshots at phone and desktop widths; browse only, submit nothing.' : 'Compare with the other two platforms: a feature or a fix they have and this one lacks is a finding.'}

Return at most 12 findings, best first, each something you opened and confirmed at file:line. Severity: P0 security hole, data loss or money; P1 a user hits it in normal use; P2 a demanding user notices; P3 polish. Include up to 3 findings that would put this module clearly ahead of the benchmark, buildable with what the repo already has. An honest short list beats a padded one.`,
    { label: `audit:${m.id}:${platform}`, phase: 'Audit', schema: AUDIT })
}

async function plan(m, audits) {
  return agent(
`You are the manager for one module. ${about(m)} Repo: ${REPO} (read only).
Read docs/module-program/README.md and the ${m.id} section of docs/module-program/BENCHMARK.md.

Audits:
${JSON.stringify(audits)}

Open the cited code for every P0, P1 and feature finding. Throw out what is wrong, already done, or taste. Merge the same defect across platforms into one decision so behaviour matches everywhere. Then write one ordered plan per platform (${m.platforms.join(', ')}), at most 7 items each, that one agent can finish well in one sitting: defects first, then the one or two changes that put us ahead. A platform that needs nothing gets an empty list.
Exactly one platform entry has owns_backend true: it makes every supabase/ change for the module${m.platforms.includes('backend') ? ' (the backend entry)' : ' (normally web)'}; the others may only rely on a backend change if they still work without it, because the app can ship before the database does.
Each item must be specific enough to build without asking you anything.`,
    { label: `plan:${m.id}`, phase: 'Plan', schema: PLAN })
}

async function build(m, p, sha, round) {
  const result = await agent(
`You build one platform of one module. ${about(m)}
Platform: ${p.platform}. Round ${round}. ${setup(sha)}
You may edit ${PATHS[p.platform]}${p.owns_backend && p.platform !== 'backend' ? ' and supabase/' : ''} plus tests and check registrations for them. ${p.owns_backend ? `Name new migrations 20261228${String(m.index).padStart(2, '0')}${round}<n>10_<name>.sql with n from 0.` : 'Do not touch supabase/.'} Do not edit prd.json or docs/module-program/.

Plan:
${JSON.stringify(p.items)}

Reproduce each defect with a failing test where one is practical, then fix the cause. If an item turns out to be wrong once you are in the code, don't build it; say why in not_done. Finish what you start: loading, empty, error, dark mode, accessibility and a test come with the feature.
${RULES}
${CHECKS}
${p.platform === 'web' ? 'Look at what you built: run it with tests/support/fixtureBackend.ts data in Playwright at 390px and 1280px, and fix what looks wrong.' : ''}
Commit as you go, conventional subject with the scope, body saying why and how it was checked, ending with:
${TRAILERS}`,
    { label: `build:${m.id}:${p.platform}:r${round}`, phase: 'Build', isolation: 'worktree', schema: BUILD })
  return { platform: p.platform, ...(result || { sha: '', done: [], not_done: ['builder died'], verification: 'none' }) }
}

async function review(m, plans, builds, sha, round, previous) {
  return agent(
`You are the manager who decides whether a module is finished. You built none of this. ${about(m)} ${setup(sha)}
Read docs/module-program/README.md (rubric and verdicts) and the ${m.id} section of docs/module-program/BENCHMARK.md.

Plan: ${JSON.stringify(plans)}
Builders report: ${JSON.stringify(builds)}
${previous ? `Your previous review: ${JSON.stringify(previous)}` : ''}

1. Integrate: cherry-pick each builder's commits (\`git log ${sha}..<their sha>\`) onto your worktree in order. Resolve conflicts by understanding both sides.
2. Read every diff as someone who expects a bug. A builder's claim is not evidence: rerun the checks, open the code, and for web render the changed pages with fixture data at 390px and 1280px in both themes and look at the screenshots. Try to break it: stale responses, double taps, null fields, past dates, denied permissions, hostile input, an older app binary.
3. Fix small problems yourself in a separate commit. Anything larger goes on the punch list.
4. Score each platform. Read beyond the diff: the score is for the module as it now stands, not for the change. Do not round up. "pass" needs every score at 4 or more, no defect a user would hit, and no remaining change worth more than polish; if you can name one, the verdict is open and it goes on the punch list. For iOS, say what CI still has to prove in unverified; a missing local compile alone does not block a pass, since CI gates the merge.
5. Write docs/module-program/reports/${m.id}.md (or update it): date ${DATE}, what was wrong, what changed, scores with the reason for each, what is unverified, what is left. Plain prose, under 120 lines. Commit it.
Then run \`git branch -f module/${m.id} HEAD\` and return the full sha of HEAD.
${CHECKS}
${RULES}
Commits end with:
${TRAILERS}`,
    { label: `review:${m.id}:r${round}`, phase: 'Review', isolation: 'worktree', schema: REVIEW })
}

const results = await parallel(MODULES.map((m) => async () => {
  const resumed = RESUME[m.id]
  let sha = resumed?.sha || BASE
  let plans = resumed?.plans
  if (!plans) {
    const audits = (await parallel(m.platforms.map((p) => () =>
      audit(m, p).then((a) => ({ platform: p, ...(a || { summary: 'audit failed', findings: [] }) }))))).filter(Boolean)
    const planned = await plan(m, audits)
    if (!planned) return { module: m.id, failed: 'plan' }
    plans = planned.platforms
    log(`${m.id}: ${plans.map((p) => `${p.platform} ${p.items.length}`).join(', ')} items planned`)
  }
  let last = null
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    const work = plans.filter((p) => p.items.length > 0)
    const builds = await parallel(work.map((p) => () => build(m, p, sha, round)))
    const verdict = await review(m, plans, builds.filter(Boolean), sha, round, last)
    if (!verdict) return { module: m.id, failed: `review ${round}`, sha, builds, review: last }
    // Platforms the reviewer left out keep their earlier verdict.
    const seen = new Set(verdict.platforms.map((p) => p.platform))
    verdict.platforms.push(...(last?.platforms || []).filter((p) => !seen.has(p.platform)))
    last = verdict
    sha = verdict.sha || sha
    log(`${m.id} round ${round}: ${verdict.platforms.map((p) => `${p.platform} ${p.verdict}`).join(', ')}`)
    const open = verdict.platforms.filter((p) => p.verdict === 'open' && p.punch_list.length > 0)
    if (open.length === 0) break
    const backend = open.find((p) => p.platform === 'backend') || open.find((p) => p.platform === 'web') || open[0]
    plans = open.map((p) => ({ platform: p.platform, items: p.punch_list, owns_backend: p === backend }))
  }
  return { module: m.id, sha, review: last }
}))
return results.map((r, i) => r || { module: MODULES[i].id, failed: 'threw' })
