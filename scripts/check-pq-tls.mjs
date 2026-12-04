#!/usr/bin/env node
/**
 * Which hosts we serve or call negotiate hybrid post-quantum TLS key exchange
 * (X25519MLKEM768), and has any of them stopped (WEB-SEC-086).
 *
 * WHY. Harvest-now-decrypt-later is the one quantum risk with a cost today:
 * traffic recorded now under a classical-only key exchange (X25519, P-256) can
 * be read once a large enough quantum computer exists. Signatures can be fixed
 * later; recorded key exchanges cannot. See docs/security/pqc-roadmap.md.
 *
 * HOW. For each host in pq-tls-baseline.json, two TLS 1.3 handshakes:
 *
 *   1. offering ONLY X25519MLKEM768. Success means the server accepted the
 *      hybrid group; there is no other group it could have picked. Node's
 *      getEphemeralKeyInfo() returns {} for hybrid groups, so the offer is the
 *      measurement, not a reading after the fact.
 *   2. offering the default groups, to tell "reachable but not PQ" from
 *      "unreachable".
 *
 * Both handshakes verify against Node's bundled public roots ONLY
 * (tls.rootCertificates), not NODE_EXTRA_CA_CERTS or the system store. That is
 * on purpose: a network that re-terminates TLS (a corporate proxy, the egress
 * gateway in a Claude Code cloud container) presents its own certificate, and
 * what it negotiates says nothing about the host. Such a run fails
 * verification and reads "Unavailable - intercepted", never "not PQ" and
 * never "PQ".
 *
 * Results per host: PQ / not PQ / Unavailable - <reason>. Only a host recorded
 * as PQ in the baseline that now measures "not PQ" fails the run; an
 * Unavailable result is reported, not counted as a pass or a regression.
 * If every host is Unavailable the run exits 2: that run measured nothing.
 *
 *   node scripts/check-pq-tls.mjs            # measure, compare to the baseline
 *   node scripts/check-pq-tls.mjs --json     # machine-readable results
 *   node scripts/check-pq-tls.mjs --write    # record measured results in the baseline
 *
 * Needs Node built with OpenSSL 3.5+ (ML-KEM). Older builds read
 * "Unavailable - local OpenSSL <v> has no ML-KEM" for every host.
 *
 * Runs from .github/workflows/pq-tls.yml (weekly). It needs the network, so it
 * is not part of `npm run validate`.
 */
import tls from 'node:tls';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const PQ_GROUP = 'X25519MLKEM768';
const BASELINE = 'pq-tls-baseline.json';
const TIMEOUT_MS = 10_000;

/** True when this Node's OpenSSL can offer the hybrid group at all. */
export function localSupportsPq() {
  try {
    tls.createSecureContext({ ecdhCurve: PQ_GROUP });
    return true;
  } catch {
    return false;
  }
}

/**
 * One TLS 1.3 handshake. Resolves { ok: true, cert } or { ok: false, code, message }.
 * `ca` defaults to Node's bundled public roots (see header).
 */
export function handshake({ host, port = 443, groups, ca = tls.rootCertificates, servername = host }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(r);
    };
    const opts = { host, port, servername, ca, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ALPNProtocols: ['http/1.1'] };
    if (groups) opts.ecdhCurve = groups;
    const socket = tls.connect(opts, () => {
      const cert = socket.getPeerCertificate();
      finish({ ok: true, protocol: socket.getProtocol(), issuer: cert?.issuer?.CN ?? cert?.issuer?.O ?? '' });
    });
    socket.setTimeout(TIMEOUT_MS, () => finish({ ok: false, code: 'TIMEOUT', message: `no handshake in ${TIMEOUT_MS / 1000}s` }));
    socket.on('error', (e) => finish({ ok: false, code: e.code ?? 'ERROR', message: e.message }));
  });
}

const VERIFY_CODES = new Set([
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'CERT_UNTRUSTED',
]);

/**
 * Classify a host from its two handshakes. Pure, so the test can drive every
 * branch without a network.
 */
export function classify(pqResult, defaultResult) {
  if (defaultResult.ok === false) {
    if (VERIFY_CODES.has(defaultResult.code)) {
      return { status: 'unavailable', reason: `intercepted (certificate does not chain to a public root: ${defaultResult.code})` };
    }
    return { status: 'unavailable', reason: `unreachable (${defaultResult.code}: ${defaultResult.message})` };
  }
  if (pqResult.ok) return { status: 'pq', reason: `${PQ_GROUP} accepted` };
  return { status: 'not-pq', reason: `rejected an offer of only ${PQ_GROUP} (${pqResult.code})` };
}

export async function probe(host, opts = {}) {
  const defaultResult = await handshake({ host, ...opts });
  const pqResult = await handshake({ host, groups: PQ_GROUP, ...opts });
  return classify(pqResult, defaultResult);
}

/** Problems that fail the run: a host recorded PQ that now measures not PQ. */
export function regressions(hosts, results) {
  const out = [];
  for (const h of hosts) {
    const r = results.get(h.host);
    if (h.pq === true && r?.status === 'not-pq') out.push(`${h.host} was PQ in ${BASELINE} and now ${r.reason}.`);
  }
  return out;
}

const LABEL = { pq: 'PQ', 'not-pq': 'not PQ', unavailable: 'Unavailable' };

async function main() {
  const baselinePath = join(process.cwd(), BASELINE);
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
  const results = new Map();

  if (!localSupportsPq()) {
    for (const h of baseline.hosts) {
      results.set(h.host, { status: 'unavailable', reason: `local OpenSSL ${process.versions.openssl} has no ML-KEM` });
    }
  } else {
    for (const h of baseline.hosts) results.set(h.host, await probe(h.host));
  }

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(baseline.hosts.map((h) => ({ ...h, measured: results.get(h.host) })), null, 2));
  } else {
    console.log(`[pq-tls] Node ${process.version}, OpenSSL ${process.versions.openssl}`);
    for (const h of baseline.hosts) {
      const r = results.get(h.host);
      const label = r.status === 'unavailable' ? `Unavailable - ${r.reason}` : `${LABEL[r.status]} (${r.reason})`;
      console.log(`  ${h.host.padEnd(44)} ${h.owner.padEnd(7)} ${label}`);
    }
  }

  const measured = [...results.values()].filter((r) => r.status !== 'unavailable');
  if (process.argv.includes('--write')) {
    if (measured.length === 0) {
      console.error('[pq-tls] nothing was measured; baseline left as it was.');
      process.exit(2);
    }
    for (const h of baseline.hosts) {
      const r = results.get(h.host);
      if (r.status !== 'unavailable') h.pq = r.status === 'pq';
    }
    baseline.measuredAt = new Date().toISOString().slice(0, 10);
    writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`);
    console.log(`[pq-tls] recorded ${measured.length} measured host(s) in ${BASELINE}.`);
    return;
  }

  const problems = regressions(baseline.hosts, results);
  if (problems.length) {
    console.error(`[pq-tls] ${problems.length} regression(s):`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  if (measured.length === 0) {
    console.error('[pq-tls] every host was Unavailable: this run measured nothing.');
    process.exit(2);
  }
  const notPqOurs = baseline.hosts.filter((h) => h.owner === 'ours' && results.get(h.host)?.status === 'not-pq');
  console.log(
    `[pq-tls] ${measured.length}/${baseline.hosts.length} measured, no regressions.` +
      (notPqOurs.length ? ` Not PQ on hosts we control: ${notPqOurs.map((h) => h.host).join(', ')}.` : ''),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
