/**
 * SECURITY: admin or API key only (requireAdminOrApiKey). It makes outbound
 *   requests on each call, so an open version is a free request amplifier.
 *   It fetches only the fixed trace pages in probe.ts, never a caller URL.
 * Risk level: LOW. Reads no table and writes nothing.
 *
 * pq-tls-outbound-probe (WEB-SEC-086 slice 2) - does the Supabase Edge
 * Runtime's TLS client offer hybrid post-quantum key exchange
 * (X25519MLKEM768) when our functions call Stripe, OpenAI, Anthropic, SES and
 * Google? See probe.ts for how one Cloudflare trace answers that for every
 * vendor.
 *
 * It only measures once deployed. Run it with:
 *   curl -s -X POST -H "Authorization: Bearer $EDGE_FUNCTION_API_KEY" \
 *     "$SUPABASE_URL/functions/v1/pq-tls-outbound-probe"
 * and record the verdict, runtime and date in docs/security/crypto-inventory.json
 * under TLS-OUTBOUND.
 */
import { handleCors, getCorsHeaders, isOriginAllowed } from "../_shared/cors.ts";
import { requireAdminOrApiKey } from "../_shared/apiKeyAuth.ts";
import { fetchWithTimeout } from "../_shared/fetchWithTimeout.ts";
import { FIXED_TRACE_TARGETS, probeOutboundTls, supabaseTraceTarget } from "./probe.ts";

/** A trace page is a few hundred bytes; a target that takes longer is unavailable. */
const TIMEOUT_MS = 10_000;

Deno.serve(async (req) => {
  const corsResponse = handleCors(req);
  if (corsResponse) return corsResponse;

  const origin = req.headers.get("origin") || "";
  const corsHeaders = getCorsHeaders(isOriginAllowed(origin) ? origin : undefined);
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const denied = await requireAdminOrApiKey(req, corsHeaders);
  if (denied) return denied;

  const supabaseTarget = supabaseTraceTarget(Deno.env.get("SUPABASE_URL"));
  const targets = supabaseTarget ? [...FIXED_TRACE_TARGETS, supabaseTarget] : [...FIXED_TRACE_TARGETS];

  const { verdict, results } = await probeOutboundTls(
    targets,
    (url) => fetchWithTimeout(url, { method: "GET", redirect: "manual" }, TIMEOUT_MS),
  );

  return json({
    story: "WEB-SEC-086",
    measuredAt: new Date().toISOString(),
    runtime: {
      deno: Deno.version?.deno ?? null,
      region: Deno.env.get("SB_REGION") ?? null,
    },
    verdict,
    results,
  });
});
