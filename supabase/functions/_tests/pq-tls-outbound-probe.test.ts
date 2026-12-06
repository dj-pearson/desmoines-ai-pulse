import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  FIXED_TRACE_TARGETS,
  isPostQuantumGroup,
  probeOutboundTls,
  supabaseTraceTarget,
  traceField,
  verdictFor,
} from "../pq-tls-outbound-probe/probe.ts";

/**
 * WEB-SEC-086 slice 2. The probe only measures once deployed, so what is
 * pinned here is the reading of a trace and the honesty of the verdict: an
 * unmeasured target is never a pass or a fail, and the function cannot be
 * pointed at a URL the caller chose.
 */

const trace = (kex: string | null, tls = "TLSv1.3") =>
  `fl=1\nh=x\nip=1.2.3.4\ntls=${tls}\nsni=plaintext\n${kex === null ? "" : `kex=${kex}\n`}`;

const fakeFetch = (bodies: Record<string, string | number | Error>) => (url: string) => {
  const b = bodies[url];
  if (b instanceof Error) return Promise.reject(b);
  if (typeof b === "number") return Promise.resolve(new Response("nope", { status: b }));
  if (b === undefined) return Promise.reject(new TypeError("unexpected url " + url));
  return Promise.resolve(new Response(b, { status: 200 }));
};

const [a, b] = FIXED_TRACE_TARGETS;

Deno.test("reads kex and tls from a Cloudflare trace", () => {
  const body = trace("X25519MLKEM768");
  assertEquals(traceField(body, "kex"), "X25519MLKEM768");
  assertEquals(traceField(body, "tls"), "TLSv1.3");
  assertEquals(traceField("kex=\n", "kex"), null);
  assertEquals(traceField("fl=1\r\nkex=X25519\r\n", "kex"), "X25519");
});

Deno.test("only an MLKEM group counts as post-quantum", () => {
  assert(isPostQuantumGroup("X25519MLKEM768"));
  assert(isPostQuantumGroup("SecP256r1MLKEM768"));
  assert(!isPostQuantumGroup("X25519"));
  assert(!isPostQuantumGroup("P-256"));
  // The draft Kyber hybrid is not ML-KEM (FIPS 203); it must not read as PQ.
  assert(!isPostQuantumGroup("X25519Kyber768Draft00"));
});

Deno.test("PQ everywhere reads as offering X25519MLKEM768", async () => {
  const r = await probeOutboundTls(FIXED_TRACE_TARGETS, fakeFetch({
    [a.url]: trace("X25519MLKEM768"),
    [b.url]: trace("X25519MLKEM768"),
  }));
  assertEquals(r.verdict, "offers X25519MLKEM768");
  assertEquals(r.results.map((x) => x.status), ["PQ", "PQ"]);
});

Deno.test("classical everywhere reads as classical only", async () => {
  const r = await probeOutboundTls(FIXED_TRACE_TARGETS, fakeFetch({
    [a.url]: trace("X25519"),
    [b.url]: trace("X25519"),
  }));
  assertEquals(r.verdict, "classical only");
});

Deno.test("an unreachable target is Unavailable, never a pass or a fail", async () => {
  const r = await probeOutboundTls(FIXED_TRACE_TARGETS, fakeFetch({
    [a.url]: new TypeError("dns error"),
    [b.url]: trace("X25519"),
  }));
  assertEquals(r.results[0].status, "Unavailable - TypeError: dns error");
  // The one measured target decides; the failure does not dilute it to "inconsistent".
  assertEquals(r.verdict, "classical only");
});

Deno.test("nothing measured is Unavailable, not classical", async () => {
  const r = await probeOutboundTls(FIXED_TRACE_TARGETS, fakeFetch({
    [a.url]: 503,
    [b.url]: trace(null),
  }));
  assertEquals(r.results[0].status, "Unavailable - HTTP 503");
  assertEquals(r.results[1].status, "Unavailable - no kex line in trace");
  assert(r.verdict.startsWith("Unavailable - "), r.verdict);
});

Deno.test("targets that disagree are reported as inconsistent", () => {
  assertEquals(verdictFor([
    { name: "a", url: "u", status: "PQ", kex: "X25519MLKEM768", tls: null },
    { name: "b", url: "v", status: "not PQ", kex: "X25519", tls: null },
  ]), "inconsistent");
});

Deno.test("the Supabase target is derived only from an https supabase.co URL", () => {
  assertEquals(
    supabaseTraceTarget("https://abcd.supabase.co")?.url,
    "https://abcd.supabase.co/cdn-cgi/trace",
  );
  assertEquals(
    supabaseTraceTarget("https://abcd.supabase.co/rest/v1?x=1")?.url,
    "https://abcd.supabase.co/cdn-cgi/trace",
  );
  assertEquals(supabaseTraceTarget(undefined), null);
  assertEquals(supabaseTraceTarget("not a url"), null);
  assertEquals(supabaseTraceTarget("http://abcd.supabase.co"), null);
  assertEquals(supabaseTraceTarget("http://kong:8000"), null);
  assertEquals(supabaseTraceTarget("https://supabase.co.evil.example"), null);
});

Deno.test("every fixed target is an https Cloudflare trace page", () => {
  for (const t of FIXED_TRACE_TARGETS) {
    const u = new URL(t.url);
    assertEquals(u.protocol, "https:");
    assertEquals(u.pathname, "/cdn-cgi/trace");
  }
});

const handler = await Deno.readTextFile(
  new URL("../pq-tls-outbound-probe/index.ts", import.meta.url),
);

Deno.test("the handler is gated before it fetches anything", () => {
  const gate = handler.indexOf("await requireAdminOrApiKey(");
  assert(gate > 0, "must call requireAdminOrApiKey");
  assert(gate < handler.indexOf("probeOutboundTls("), "gate must run before the probe");
});

Deno.test("the handler never fetches a caller-supplied URL", () => {
  // Reading the body or the query string is the first step of an SSRF here.
  assert(!handler.includes("req.json("), "must not read a request body");
  assert(!handler.includes("searchParams"), "must not read query parameters");
  assert(!handler.includes("req.url"), "must not read the request URL");
});
