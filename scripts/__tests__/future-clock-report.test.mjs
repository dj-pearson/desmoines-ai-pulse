#!/usr/bin/env node
/**
 * Offline checks for future-clock-report (WEB-QA-066 AC4).
 *
 *   node scripts/__tests__/future-clock-report.test.mjs
 *
 * The report's one job is the difference between two vitest runs: a test red
 * in the future run and green today is the finding; red in both is pr-checks'
 * business. These cases feed it vitest JSON shapes and check both directions,
 * plus a file that failed to load (no assertion results, file status failed),
 * which must still count rather than vanish.
 */
import { failuresFrom, futureOnly, renderReport } from '../future-clock-report.mjs';

let failures = 0;
const check = (name, cond, detail = '') => {
  if (cond) {
    console.log(`  ok    ${name}`);
  } else {
    failures++;
    console.log(`  FAIL  ${name}${detail ? `  -> ${detail}` : ''}`);
  }
};

const ROOT = '/repo';
const t = (title, status, ancestors = [], msg = '') => ({
  title,
  status,
  ancestorTitles: ancestors,
  fullName: [...ancestors, title].join(' '),
  failureMessages: msg ? [msg] : [],
});

const futureReport = {
  testResults: [
    {
      name: '/repo/src/lib/__tests__/deals.test.ts',
      status: 'failed',
      assertionResults: [
        t('drops a stale row', 'failed', ['the reads'], 'AssertionError: expected [] to deeply equal [ "fresh" ]\n    at deals.test.ts:191'),
        t('keeps the hotel', 'failed', ['the reads'], 'AssertionError: expected [] to deeply equal [ "hotel" ]'),
        t('passes', 'passed'),
      ],
    },
    { name: '/repo/src/lib/__tests__/broken.test.ts', status: 'failed', message: 'Error: hook timed out', assertionResults: [] },
    { name: '/repo/src/lib/__tests__/green.test.ts', status: 'passed', assertionResults: [t('fine', 'passed')] },
  ],
};
const todayReport = {
  testResults: [
    {
      name: '/repo/src/lib/__tests__/deals.test.ts',
      status: 'failed',
      assertionResults: [t('drops a stale row', 'failed', ['the reads']), t('keeps the hotel', 'passed', ['the reads'])],
    },
    { name: '/repo/src/lib/__tests__/broken.test.ts', status: 'passed', assertionResults: [t('loads', 'passed')] },
  ],
};

const future = failuresFrom(futureReport, ROOT);
check('collects failed tests with repo-relative paths', future.length === 3 && future[0].file === 'src/lib/__tests__/deals.test.ts', JSON.stringify(future));
check('names a test by its describe path', future[0].test === 'the reads > drops a stale row', future[0].test);
check('a file that failed with no assertions still counts', future.some((f) => f.file === 'src/lib/__tests__/broken.test.ts'));
check('passing tests are not collected', !future.some((f) => f.test.includes('passes') || f.file.includes('green')));

const today = failuresFrom(todayReport, ROOT);
const found = futureOnly(future, today);
const names = found.map((f) => `${f.file} > ${f.test}`);
check('a test red today is not reported', !names.some((n) => n.includes('drops a stale row')), names.join(' | '));
check('a test red only in the future is reported', names.some((n) => n.includes('keeps the hotel')), names.join(' | '));
check('a file broken only in the future is reported', names.some((n) => n.includes('broken.test.ts')), names.join(' | '));
check('with nothing red today every future failure is reported', futureOnly(future, []).length === 3);

const body = renderReport({ days: 90, found, alreadyRed: [future[0]], runDate: '2026-12-06' });
check('report names each finding', body.includes('`src/lib/__tests__/deals.test.ts` > the reads > keeps the hotel'), body);
check('report carries the first assertion line', body.includes('expected [] to deeply equal'), body);
check('report counts what pr-checks already owns', body.includes("1 test(s) also fail on today's clock"), body);
check('report gives the command to reproduce', body.includes('FUTURE_CLOCK_DAYS=90 npx vitest run -c vitest.future.config.ts'), body);
const empty = renderReport({ days: 90, found: [], alreadyRed: [], runDate: '2026-12-06' });
check('an empty run says so', empty.includes('No test fails only in the future.'), empty);

if (failures > 0) {
  console.log(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log('\nfuture-clock-report: all checks passed.');
