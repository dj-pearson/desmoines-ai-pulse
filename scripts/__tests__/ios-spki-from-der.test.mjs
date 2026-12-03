#!/usr/bin/env node
/**
 * iOS certificate pinning hashes the SPKI read from the certificate DER, for
 * any key type (WEB-SEC-087).
 *
 *   node scripts/__tests__/ios-spki-from-der.test.mjs
 *
 * Cloud sessions have no Xcode, so CertificatePinningTests.swift does not run
 * here. This suite checks what it can without a Swift compiler:
 *
 *   1. The algorithm. A line-for-line port of
 *      CertificatePinningService.subjectPublicKeyInfo(fromCertificateDER:)
 *      runs over every certificate fixture embedded in the Swift test file,
 *      and each SPKI hash must equal the one the Swift test expects, which
 *      came from openssl. If a fixture or an expected hash is wrong, the Swift
 *      test would fail on the next iOS CI run for a reason unrelated to the
 *      code; this catches that first.
 *   2. The shape. The service must not go back to rebuilding the SPKI from a
 *      per-algorithm header table, the code that returned nil for RSA-3072,
 *      Ed25519 and every post-quantum key.
 *
 * It does not prove the Swift compiles or that the port matches the Swift
 * exactly; the iOS CI run does that.
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const SERVICE = 'ios/DesMoinesInsider/Services/CertificatePinningService.swift';
const TESTS = 'ios/DesMoinesInsiderTests/CertificatePinningTests.swift';

let bad = 0;
const ck = (name, ok, detail = '') => {
  if (ok) console.log(`  ok    ${name}`);
  else {
    bad++;
    console.log(`  FAIL  ${name}${detail ? `  -> ${detail}` : ''}`);
  }
};

/** Port of derElement(_:at:) in the Swift service. */
function derElement(bytes, index) {
  if (index < 0 || index + 2 > bytes.length) return null;
  const tag = bytes[index];
  const first = bytes[index + 1];
  let length = 0;
  let contentStart = index + 2;
  if (first < 0x80) length = first;
  else {
    const count = first & 0x7f;
    if (count < 1 || count > 4 || index + 2 + count > bytes.length) return null;
    for (let i = 0; i < count; i++) length = length * 256 + bytes[index + 2 + i];
    contentStart = index + 2 + count;
  }
  const end = contentStart + length;
  if (end > bytes.length) return null;
  return { tag, start: index, contentStart, end };
}

/** Port of subjectPublicKeyInfo(fromCertificateDER:). */
export function subjectPublicKeyInfo(bytes) {
  const cert = derElement(bytes, 0);
  if (!cert || cert.tag !== 0x30) return null;
  const tbs = derElement(bytes, cert.contentStart);
  if (!tbs || tbs.tag !== 0x30) return null;
  let offset = tbs.contentStart;
  const first = derElement(bytes, offset);
  if (first && first.tag === 0xa0) offset = first.end;
  for (let i = 0; i < 5; i++) {
    const e = derElement(bytes, offset);
    if (!e || e.end > tbs.end) return null;
    offset = e.end;
  }
  const spki = derElement(bytes, offset);
  if (!spki || spki.tag !== 0x30 || spki.end > tbs.end) return null;
  return bytes.subarray(spki.start, spki.end);
}

console.log('ios-spki-from-der');

const tests = readFileSync(TESTS, 'utf8');
const fixtures = new Map();
for (const m of tests.matchAll(/private static let (\w+DER) =\s*((?:"[A-Za-z0-9+/=]*"\s*\+?\s*)+)/g)) {
  fixtures.set(m[1], [...m[2].matchAll(/"([A-Za-z0-9+/=]*)"/g)].map((x) => x[1]).join(''));
}
const expectations = [...tests.matchAll(/fromBase64: Self\.(\w+DER)\)\s*\n\s*XCTAssertEqual\(service\.spkiSHA256Hash\(of: cert\), "([A-Za-z0-9+/=]+)"\)/g)];

ck('the Swift test embeds at least four certificate fixtures', fixtures.size >= 4, [...fixtures.keys()].join(', '));
ck('at least four fixtures have an expected SPKI hash', expectations.length >= 4, String(expectations.length));

for (const [, name, expected] of expectations) {
  const der = Buffer.from(fixtures.get(name) ?? '', 'base64');
  const spki = subjectPublicKeyInfo(der);
  const got = spki ? createHash('sha256').update(spki).digest('base64') : null;
  ck(`${name}: SPKI hash from the DER equals the openssl value`, got === expected, `got ${got}, want ${expected}`);
}

const gts = Buffer.from(fixtures.get('gtsRootR4DER') ?? '', 'base64');
ck('a truncated certificate yields no SPKI', subjectPublicKeyInfo(gts.subarray(0, 200)) === null);
ck('indefinite length (0x80) is refused', subjectPublicKeyInfo(Buffer.from([0x30, 0x80])) === null);

const service = readFileSync(SERVICE, 'utf8');
ck('the service hashes the DER it gets from SecCertificateCopyData', /SecCertificateCopyData\(certificate\)/.test(service));
ck(
  'the service has no per-algorithm SPKI header table',
  !/spkiHeaders|kSecAttrKeySizeInBits|SecKeyCopyExternalRepresentation\(/.test(service.replace(/\/\/\/.*$/gm, '')),
);

if (bad) {
  console.log(`\n${bad} check(s) failed`);
  process.exit(1);
}
console.log('\nall passed');
