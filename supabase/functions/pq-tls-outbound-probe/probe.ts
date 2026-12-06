/**
 * WEB-SEC-086 slice 2: what key exchange does the Supabase Edge Runtime's TLS
 * client offer when our functions call out?
 *
 * The server side is measured by scripts/check-pq-tls.mjs from a GitHub runner.
 * That cannot answer this question, because the answer depends on the client:
 * Anthropic accepting X25519MLKEM768 protects nothing if the runtime that calls
 * it only offers X25519. The edge runtime has one TLS client for every fetch,
 * so what it offers to one host is what it offers to Stripe, SES and Google.
 *
 * Cloudflare answers /cdn-cgi/trace with the group it negotiated as a kex=
 * line, and Cloudflare accepts X25519MLKEM768. So a Cloudflare host that
 * negotiated an MLKEM group means the client offered one; X25519 means it did
 * not. The targets are fixed here, never taken from the request: a probe that
 * fetched a caller-supplied URL would be a server-side request forgery.
 *
 * Measuring from anywhere but a deployed function measures the wrong client.
 * A cloud container's egress proxy re-terminates TLS (it reports kex=X25519
 * whatever Node offers), so a result from there is not this measurement.
 */

export interface TraceTarget {
  /** Short name for the report. */
  name: string;
  url: string;
}

/** Cloudflare-fronted pages that print kex=. Fixed: see the file comment. */
export const FIXED_TRACE_TARGETS: readonly TraceTarget[] = [
  { name: 'cloudflare-research', url: 'https://pq.cloudflareresearch.com/cdn-cgi/trace' },
  { name: 'site', url: 'https://desmoinesinsider.com/cdn-cgi/trace' },
];

/**
 * The project's own API host, which the mobile probes (WEB-SEC-092) also used.
 * Only an https URL on supabase.co qualifies; anything else is dropped rather
 * than fetched, so a misconfigured SUPABASE_URL cannot point the probe inward.
 */
export function supabaseTraceTarget(supabaseUrl: string | undefined): TraceTarget | null {
  if (!supabaseUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(supabaseUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname.endsWith('.supabase.co')) return null;
  return { name: 'supabase-api', url: `https://${parsed.hostname}/cdn-cgi/trace` };
}

/** The value of the first `key=` line in a Cloudflare trace body, or null. */
export function traceField(body: string, key: string): string | null {
  for (const line of body.split(/\r?\n/)) {
    if (line.startsWith(`${key}=`)) {
      const value = line.slice(key.length + 1).trim();
      return value || null;
    }
  }
  return null;
}

export function isPostQuantumGroup(kex: string): boolean {
  return kex.toUpperCase().includes('MLKEM');
}

export type TargetStatus = 'PQ' | 'not PQ' | `Unavailable - ${string}`;

export interface TargetResult {
  name: string;
  url: string;
  status: TargetStatus;
  kex: string | null;
  tls: string | null;
}

export type Verdict =
  | 'offers X25519MLKEM768'
  | 'classical only'
  | 'inconsistent'
  | `Unavailable - ${string}`;

export async function probeTarget(
  target: TraceTarget,
  fetchTrace: (url: string) => Promise<Response>,
): Promise<TargetResult> {
  const base = { name: target.name, url: target.url, kex: null, tls: null };
  let response: Response;
  try {
    response = await fetchTrace(target.url);
  } catch (err) {
    const reason = err instanceof Error
      ? `${err.name}: ${err.message}`.slice(0, 160)
      : 'network error';
    return { ...base, status: `Unavailable - ${reason}` };
  }
  if (!response.ok) {
    await response.body?.cancel();
    return { ...base, status: `Unavailable - HTTP ${response.status}` };
  }
  const body = await response.text();
  const kex = traceField(body, 'kex');
  const tls = traceField(body, 'tls');
  if (!kex) return { ...base, tls, status: 'Unavailable - no kex line in trace' };
  return { ...base, kex, tls, status: isPostQuantumGroup(kex) ? 'PQ' : 'not PQ' };
}

/**
 * One answer for the runtime. An unmeasured target never counts as a pass or a
 * fail; with none measured the verdict says so instead of reading "classical".
 * Targets that disagree are reported as such, because one client offering PQ
 * to one host and not another would itself be a finding.
 */
export function verdictFor(results: readonly TargetResult[]): Verdict {
  const measured = results.filter((r) => r.status === 'PQ' || r.status === 'not PQ');
  if (measured.length === 0) return 'Unavailable - no target reported a key-exchange group';
  const pq = measured.filter((r) => r.status === 'PQ').length;
  if (pq === measured.length) return 'offers X25519MLKEM768';
  if (pq === 0) return 'classical only';
  return 'inconsistent';
}

export async function probeOutboundTls(
  targets: readonly TraceTarget[],
  fetchTrace: (url: string) => Promise<Response>,
): Promise<{ verdict: Verdict; results: TargetResult[] }> {
  const results = await Promise.all(targets.map((t) => probeTarget(t, fetchTrace)));
  return { verdict: verdictFor(results), results };
}
