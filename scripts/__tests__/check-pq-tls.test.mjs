#!/usr/bin/env node
/**
 * Counter-test for scripts/check-pq-tls.mjs (WEB-SEC-086).
 *
 *   npx tsx scripts/__tests__/check-pq-tls.test.mjs
 *
 * Starts two local TLS 1.3 servers with a throwaway self-signed certificate:
 * one that accepts X25519MLKEM768 and one that only speaks X25519. The probe
 * must call the first PQ and the second not PQ (the negative control), and a
 * probe that does not trust the certificate must read "intercepted", not
 * either answer. Needs the openssl CLI for the certificate and a Node built
 * with OpenSSL 3.5+; without either it says so and exits 0 having checked the
 * pure parts only, which it prints.
 */
import tls from 'node:tls';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { classify, localSupportsPq, probe, regressions, PQ_GROUP } from '../check-pq-tls.mjs';

let bad = 0;
const ck = (name, ok, detail = '') => {
  if (ok) console.log(`  ok    ${name}`);
  else {
    bad++;
    console.log(`  FAIL  ${name}${detail ? `  -> ${JSON.stringify(detail)}` : ''}`);
  }
};

console.log('check-pq-tls');

// Pure classification.
const okR = { ok: true };
ck('both handshakes succeed -> pq', classify(okR, okR).status === 'pq');
ck('only the default succeeds -> not-pq', classify({ ok: false, code: 'ERR_SSL' }, okR).status === 'not-pq');
const intercepted = classify({ ok: false, code: 'SELF_SIGNED_CERT_IN_CHAIN' }, { ok: false, code: 'SELF_SIGNED_CERT_IN_CHAIN' });
ck('an untrusted chain -> unavailable/intercepted, never pq or not-pq', intercepted.status === 'unavailable' && /intercepted/.test(intercepted.reason));
ck('a DNS failure -> unavailable/unreachable', classify(okR, { ok: false, code: 'ENOTFOUND', message: 'x' }).status === 'unavailable');

// Regressions: only recorded-PQ -> measured-not-PQ fails.
const hosts = [
  { host: 'a', pq: true },
  { host: 'b', pq: true },
  { host: 'c', pq: false },
  { host: 'd', pq: null },
];
const res = new Map([
  ['a', { status: 'not-pq', reason: 'r' }],
  ['b', { status: 'unavailable', reason: 'r' }],
  ['c', { status: 'not-pq', reason: 'r' }],
  ['d', { status: 'not-pq', reason: 'r' }],
]);
const reg = regressions(hosts, res);
ck('a PQ host that stops being PQ is a regression', reg.length === 1 && reg[0].startsWith('a '), reg);
ck('an Unavailable result is not a regression', !reg.some((r) => r.startsWith('b ')));

// Live handshakes against local servers.
const haveOpenssl = spawnSync('openssl', ['version']).status === 0;
if (!localSupportsPq() || !haveOpenssl) {
  console.log(`  skip  local handshakes (ML-KEM in Node: ${localSupportsPq()}, openssl CLI: ${haveOpenssl})`);
} else {
  const dir = mkdtempSync(join(tmpdir(), 'pq-tls-'));
  const servers = [];
  try {
    const key = join(dir, 'k.pem');
    const crt = join(dir, 'c.pem');
    const gen = spawnSync('openssl', [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes',
      '-keyout', key, '-out', crt, '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost',
    ]);
    if (gen.status !== 0) throw new Error(`openssl req failed: ${gen.stderr}`);
    const cert = readFileSync(crt, 'utf8');
    const listen = (groups) =>
      new Promise((resolve) => {
        const s = tls.createServer({ key: readFileSync(key), cert, ecdhCurve: groups, minVersion: 'TLSv1.3' }, (c) => c.end());
        s.on('tlsClientError', () => {});
        servers.push(s);
        s.listen(0, '127.0.0.1', () => resolve(s.address().port));
      });
    const pqPort = await listen(`${PQ_GROUP}:X25519`);
    const classicPort = await listen('X25519');
    const opts = (port) => ({ port, ca: [cert], servername: 'localhost' });

    const a = await probe('127.0.0.1', opts(pqPort));
    ck('a server that accepts the hybrid group measures PQ', a.status === 'pq', a);
    const b = await probe('127.0.0.1', opts(classicPort));
    ck('negative control: an X25519-only server measures not PQ', b.status === 'not-pq', b);
    const c = await probe('127.0.0.1', { port: pqPort, servername: 'localhost' });
    ck('a certificate outside the public roots reads intercepted, not PQ', c.status === 'unavailable' && /intercepted/.test(c.reason), c);
  } finally {
    servers.forEach((s) => s.close());
    rmSync(dir, { recursive: true, force: true });
  }
}

if (bad) {
  console.log(`\n${bad} check(s) failed`);
  process.exit(1);
}
console.log('\nall passed');
