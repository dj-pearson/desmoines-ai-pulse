#!/usr/bin/env node
/**
 * Names the unit tests that pass today and fail with the clock moved ahead
 * (WEB-QA-066 AC4). Run weekly by .github/workflows/future-clock-tests.yml.
 *
 *   node scripts/future-clock-report.mjs [--days 90] [--out report.md] [files...]
 *
 * Two runs, because "fails in the future" alone is not the finding:
 *  1. The whole suite under vitest.future.config.ts (clock + FUTURE_CLOCK_DAYS).
 *  2. Only the files that failed there, on today's clock.
 * A test that fails in both is red now and pr-checks already says so; the ones
 * that fail only in run 1 are what this reports. A file that could not load in
 * run 1 counts as one failure named by its path.
 *
 * Exit 0 with nothing found, 1 when it found future-only failures (the report
 * is written either way), 2 when a run produced no JSON, so a broken vitest
 * invocation never reads as "nothing found".
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Failures in a vitest JSON report, as `file > full test name` keys. */
export function failuresFrom(report, root = ROOT) {
  const out = [];
  for (const file of report.testResults ?? []) {
    const path = relative(root, file.name).split('\\').join('/');
    const failed = (file.assertionResults ?? []).filter((t) => t.status === 'failed');
    if (failed.length === 0 && file.status === 'failed') {
      out.push({ file: path, test: '(file failed to load or a hook threw)', message: file.message ?? '' });
      continue;
    }
    for (const t of failed) {
      const test = [...(t.ancestorTitles ?? []), t.title].filter(Boolean).join(' > ') || t.fullName;
      out.push({ file: path, test, message: (t.failureMessages ?? []).join('\n') });
    }
  }
  return out;
}

const key = (f) => `${f.file} > ${f.test}`;

/** Future failures that do not also fail on today's clock. */
export function futureOnly(future, today) {
  const red = new Set(today.map(key));
  return future.filter((f) => !red.has(key(f)));
}

/** First line of the assertion message, trimmed to something a title can hold. */
const firstLine = (msg) => (msg.split('\n').find((l) => l.trim()) ?? '').trim().slice(0, 200);

export function renderReport({ days, found, alreadyRed, runDate }) {
  const lines = [];
  lines.push(`Weekly future-clock run, ${runDate}: the unit suite with the clock moved ${days} days ahead.`);
  lines.push('');
  if (found.length === 0) {
    lines.push('No test fails only in the future.');
  } else {
    lines.push(`${found.length} test(s) pass today and fail ${days} days from now:`);
    lines.push('');
    for (const f of found) {
      lines.push(`- \`${f.file}\` > ${f.test}`);
      const msg = firstLine(f.message);
      if (msg) lines.push(`  - ${msg.replace(/`/g, "'")}`);
    }
    lines.push('');
    lines.push('Each one carries a date that will pass. Pin the clock in the test (vi.setSystemTime, or pass `now` into the code under test) or date its fixtures relative to the clock.');
  }
  if (alreadyRed.length > 0) {
    lines.push('');
    lines.push(`${alreadyRed.length} test(s) also fail on today's clock and are left to pr-checks.`);
  }
  lines.push('');
  lines.push(`Reproduce: \`FUTURE_CLOCK_DAYS=${days} npx vitest run -c vitest.future.config.ts <file>\` (WEB-QA-066).`);
  return lines.join('\n') + '\n';
}

function runVitest({ config, days, files, outFile }) {
  const args = ['vitest', 'run', '--reporter=json', `--outputFile=${outFile}`];
  if (config) args.push('-c', config);
  args.push(...files);
  const env = { ...process.env };
  if (days !== undefined) env.FUTURE_CLOCK_DAYS = String(days);
  spawnSync('npx', args, { cwd: ROOT, env, stdio: ['ignore', 'ignore', 'inherit'] });
  if (!existsSync(outFile)) {
    console.error(`[future-clock] vitest wrote no JSON to ${outFile}; refusing to report "nothing found".`);
    process.exit(2);
  }
  return JSON.parse(readFileSync(outFile, 'utf8'));
}

function main(argv) {
  let days = 90;
  let out = null;
  const files = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--days') days = Number(argv[++i]);
    else if (argv[i] === '--out') out = argv[++i];
    else files.push(argv[i]);
  }
  if (!Number.isInteger(days) || days < 1) {
    console.error('[future-clock] --days must be a positive whole number');
    process.exit(2);
  }

  const tmp = mkdtempSync(join(tmpdir(), 'future-clock-'));
  const future = failuresFrom(runVitest({ config: 'vitest.future.config.ts', days, files, outFile: join(tmp, 'future.json') }));
  const failedFiles = [...new Set(future.map((f) => f.file))];
  const today = failedFiles.length
    ? failuresFrom(runVitest({ files: failedFiles, outFile: join(tmp, 'today.json') }))
    : [];
  const found = futureOnly(future, today);
  const alreadyRed = future.filter((f) => !found.includes(f));

  const report = renderReport({ days, found, alreadyRed, runDate: new Date().toISOString().slice(0, 10) });
  if (out) writeFileSync(out, report);
  process.stdout.write(report);
  process.exit(found.length > 0 ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
