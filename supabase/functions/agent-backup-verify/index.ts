/**
 * SECURITY: verify_jwt = false
 * Reason: cron control-plane job; auth via requireAdminOrApiKey per WEB-SEC-001.
 * Risk level: LOW (reads backup and drill recency plus row counts; opens an
 *   incident on a stale backup, never restores or changes content).
 *
 * agent-backup-verify (AOS-MAINT-003): the HTTP entry point. What it checks is
 * in _shared/agents/backup-verifier.ts, which agent-runner schedules.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { handleCors, getCorsHeaders } from "../_shared/cors.ts";
import { requireAdminOrApiKey } from "../_shared/apiKeyAuth.ts";
import { runAgent } from "../_shared/agentRun.ts";
import { serviceKey } from "../_shared/supabaseKeys.ts";
import { run } from "../_shared/agents/backup-verifier.ts";

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, "Content-Type": "application/json" } });
}

Deno.serve(async (req) => {
  const corsResponse = handleCors(req);
  if (corsResponse) return corsResponse;
  const corsHeaders = getCorsHeaders(req.headers.get("origin") || undefined);
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, corsHeaders);

  const authError = await requireAdminOrApiKey(req, corsHeaders);
  if (authError) return authError;

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    serviceKey(),
  );

  const ledger = await runAgent("backup-verifier", (ctx) => run(ctx, { supabase, req, body: {} }));

  return json({ ok: ledger.ok, status: ledger.status, ...(ledger.result as Record<string, unknown> ?? {}) }, ledger.ok ? 200 : 500, corsHeaders);
});
