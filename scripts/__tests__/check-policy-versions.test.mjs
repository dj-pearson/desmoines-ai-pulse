/**
 * check-policy-versions.mjs
 *
 *   node --test scripts/__tests__/check-policy-versions.test.mjs
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { check } from '../check-policy-versions.mjs';

const WEB = 'src/lib/policyVersions.ts';
const IOS = 'ios/DesMoinesInsider/Configuration/PolicyVersions.swift';
const ANDROID = 'android/app/src/main/java/com/desmoines/aipulse/util/PolicyVersions.kt';

const web = 'export const TERMS_VERSION = "2026-03-10";\nexport const PRIVACY_VERSION = "2025-11-25";\n';
const swift = (terms, privacy) =>
  `enum PolicyVersions {\n    static let terms = "${terms}"\n    static let privacy = "${privacy}"\n}\n`;
const kotlin = (terms, privacy) =>
  `object PolicyVersions {\n    const val TERMS = "${terms}"\n    const val PRIVACY: String = "${privacy}"\n}\n`;

let root;
function repo(files) {
  root = mkdtempSync(join(tmpdir(), 'policy-versions-'));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return check(root);
}
afterEach(() => rmSync(root, { recursive: true, force: true }));

test('passes when the copies agree, with or without Android', () => {
  assert.deepEqual(repo({ [WEB]: web, [IOS]: swift('2026-03-10', '2025-11-25') }).problems, []);
  rmSync(root, { recursive: true, force: true });
  const both = repo({
    [WEB]: web,
    [IOS]: swift('2026-03-10', '2025-11-25'),
    [ANDROID]: kotlin('2026-03-10', '2025-11-25'),
  });
  assert.deepEqual(both.problems, []);
  assert.match(both.android, /PolicyVersions\.kt$/);
});

test('fails on a stale iOS copy', () => {
  const { problems } = repo({ [WEB]: web, [IOS]: swift('2025-01-01', '2025-11-25') });
  assert.equal(problems.length, 1);
  assert.ok(problems[0].includes('terms is 2025-01-01'));
});

test('fails on a stale Android copy once the file exists', () => {
  const { problems } = repo({
    [WEB]: web,
    [IOS]: swift('2026-03-10', '2025-11-25'),
    [ANDROID]: kotlin('2026-03-10', '2024-01-01'),
  });
  assert.equal(problems.length, 1);
  assert.ok(problems[0].includes('privacy is 2024-01-01'));
});

test('fails rather than passes when a version cannot be read', () => {
  assert.equal(repo({ [WEB]: web, [IOS]: 'enum PolicyVersions {}' }).problems.length, 2);
});
