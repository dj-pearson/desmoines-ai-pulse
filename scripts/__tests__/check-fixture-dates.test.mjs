#!/usr/bin/env node
/**
 * WEB-QA-041: the matcher behind scripts/check-fixture-dates.mjs.
 *
 * The first case is the literal that broke the required smoke lane: an
 * opening_date a few weeks ahead in a spec that never pins the clock.
 */
import { findDateBombs, stripComments, SCAN_ROOTS } from '../check-fixture-dates.mjs';

const TODAY = '2026-10-15';

const cases = [
  ['the 2026-11-01 opening that rotted', `  opening_date: '2026-11-01',`, 1],
  ['a timestamp counts by its day', `  event_start_utc: '2027-03-01T19:00:00Z',`, 1],
  ['today is not the future', `  date: '2026-10-15',`, 0],
  ['the past stays past', `  opening_date: '2025-03-03',`, 0],
  ['a 2099 sentinel is deliberate', `const FUTURE = '2099-01-01T00:00:00Z';`, 0],
  ['a file that pins the clock is skipped', `await page.clock.setFixedTime(new Date('2026-09-25T18:00:00Z'));\nconst d = '2026-11-01';`, 0],
  ['a comment naming the date is not a fixture', `// the literal '2026-11-01' went stale\nconst d = centralDay(30);`, 0],
  ['a block comment naming the date is not a fixture', `/* was '2026-11-01' */ const d = centralDay(30);`, 0],
  [
    'a route glob is not a block comment',
    `page.route('**/auth/v1/**', f);\nawait page.clock.setFixedTime(NOW);\npage.route('**/rest/v1/x**', g);\nconst d = '2026-11-01';`,
    0,
  ],
  ['a URL is not a line comment', `const u = 'https://example.com/2026-11-01';`, 1],
  ['a version string is not a date', `const v = '12026-11-01';`, 0],
  // WEB-QA-066: vitest and Deno unit tests.
  ['a vitest file that leaves the clock alone is flagged', `it('x', () => { expect(f('2026-12-31')).toBe(1); });`, 1],
  ['a vitest file that calls vi.setSystemTime is skipped', `beforeEach(() => vi.setSystemTime(NOW));\nconst end = '2026-12-31';`, 0],
  ['useFakeTimers with a now pins the clock', `vi.useFakeTimers({ toFake: ['Date'], now: NOW });\nconst end = '2026-12-31';`, 0],
  ['a bare useFakeTimers starts from the real clock and is flagged', `vi.useFakeTimers();\nconst end = '2026-12-31';`, 1],
  ['a Deno test using FakeTime is skipped', `using time = new FakeTime(NOW);\nconst end = '2026-12-31';`, 0],
];

let failed = 0;
for (const [name, text, want] of cases) {
  const got = findDateBombs(text, TODAY).length;
  const ok = got === want;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} (want ${want}, got ${got})`);
  if (!ok) failed++;
}

// Line numbers survive comment stripping, so the report points at the line.
const multi = `/**\n * header\n */\nconst a = 1;\nconst d = '2026-12-01';`;
const lineOk = findDateBombs(multi, TODAY)[0]?.line === 5 && stripComments(multi).split('\n').length === 5;
console.log(`${lineOk ? 'PASS' : 'FAIL'}  reports the source line after stripping a block comment`);
if (!lineOk) failed++;

// The unit test trees are scanned, not only tests/.
const rootFor = (path) =>
  SCAN_ROOTS.find(({ dir, keep }) => path.startsWith(`${dir}/`) && keep.test(path.split('/').pop()));
const scanned = [
  ['src/lib/__tests__/dealFreshness.test.ts', true],
  ['supabase/functions/_shared/eventWindow.test.ts', true],
  ['scripts/__tests__/check-fixture-dates.test.mjs', true],
  ['tests/home-dashboard.spec.ts', true],
  ['src/lib/dealFreshness.ts', false],
];
let rootsOk = true;
for (const [path, want] of scanned) {
  if (Boolean(rootFor(path)) !== want) {
    rootsOk = false;
    console.log(`      ${path}: want ${want ? 'scanned' : 'not scanned'}`);
  }
}
console.log(`${rootsOk ? 'PASS' : 'FAIL'}  scans vitest, Deno and scripts tests as well as Playwright, and skips app source`);
if (!rootsOk) failed++;

const total = cases.length + 2;
console.log(`\n${total - failed}/${total} passed.`);
process.exit(failed ? 1 : 0);
