/**
 * pseo-batch-worker — Self-driving pSEO Page Generation Worker
 *
 * Designed to be called by Make.com (or any scheduler) via HTTP POST.
 * On each invocation it:
 *   1. Resets any items stuck in "in_progress" for >5 minutes back to "pending"
 *   2. Seeds the generation queue from the full taxonomy (once, on first call)
 *   3. Picks the next N pending items ordered by tier → priority
 *   4. Calls generate-pseo-page for each item CONCURRENTLY (not sequentially)
 *   5. Updates queue status and logs results
 *   6. Returns a summary including how many pages remain
 *
 * Tier ordering (guaranteed correct):
 *   tier = number of dimensions in the page type (1-dim < 2-dim < 3-dim)
 *   priority = (page_type_priority × 10) + (max_dimension_tier - 1)
 *   This ensures location-guide pages are always generated before complex combos.
 *
 * Make.com setup:
 *   Method:  POST
 *   URL:     https://<project-ref>.supabase.co/functions/v1/pseo-batch-worker
 *   Headers: x-worker-secret: <PSEO_WORKER_SECRET>
 *             Content-Type: application/json
 *   Body:    {} (or { "batchSize": 3 } to override)
 *   Schedule: Every 1 hour
 *
 * SECURITY: verify_jwt = false
 * Protected by PSEO_WORKER_SECRET environment variable header check.
 */

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { requireAdminOrApiKey } from "../_shared/apiKeyAuth.ts";
import { PAGE_TYPES } from "../_shared/pseoTaxonomy.ts";
import { serviceKey, supabaseKeyHeaders } from "../_shared/supabaseKeys.ts";
import { allQueueRows, buildQueueRows, screenQueueItem } from "./queue.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-worker-secret",
};

// The taxonomy and page types are ../_shared/pseoTaxonomy.ts, shared with
// generate-pseo-page so the worker seeds exactly what that function accepts.

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// ---------------------------------------------------------------------------
// Main handler
// ---------------------------------------------------------------------------

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  // Runs as service_role and had no caller check. verify_jwt defaults to
  // true, which only means "a valid Supabase JWT" - the publishable anon
  // key is one and ships in every client bundle.
  //
  // Callers, enumerated before guarding:
  //   NO caller anywhere in src/, migrations, edge functions, workflows or mobile
  // requireAdminOrApiKey accepts EDGE_FUNCTION_API_KEY, the service-role
  // key and an admin JWT, so a manual or server-to-server call still works.
  const authFailure = await requireAdminOrApiKey(req, corsHeaders);
  if (authFailure) return authFailure;

  // ── Auth ──────────────────────────────────────────────────────────────────
  const workerSecret = Deno.env.get("PSEO_WORKER_SECRET");
  if (workerSecret) {
    const provided =
      req.headers.get("x-worker-secret") ??
      req.headers.get("authorization")?.replace("Bearer ", "");
    if (provided !== workerSecret) {
      console.error("pseo-batch-worker: unauthorized request");
      return jsonResponse({ error: "Unauthorized" }, 401);
    }
  }

  // ── Parse body ────────────────────────────────────────────────────────────
  let body: {
    batchSize?: number;
    seed?: boolean;
    forceRegenerate?: boolean;
    dryRun?: boolean;
  } = {};
  try {
    if (req.headers.get("content-type")?.includes("application/json")) {
      const text = await req.text();
      if (text.trim()) body = JSON.parse(text);
    }
  } catch {
    // empty body is fine
  }

  const batchSize = Math.min(Math.max(body.batchSize ?? 3, 1), 10);
  const forceRegenerate = body.forceRegenerate ?? false;
  const dryRun = body.dryRun ?? false;

  console.log(`pseo-batch-worker: starting — batchSize=${batchSize}, dryRun=${dryRun}`);

  // ── Supabase client ───────────────────────────────────────────────────────
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const supabaseKey = serviceKey();

  if (!supabaseUrl || !supabaseKey) {
    return jsonResponse({ error: "Supabase env vars not configured" }, 500);
  }

  const supabase = createClient(supabaseUrl, supabaseKey);

  // ── Step 1: Unstick items — reset in_progress items older than 5 min ──────
  const stuckCutoff = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const { count: unstuckCount, error: unstuckError } = await supabase
    .from("pseo_generation_queue")
    .update({ status: "pending", started_at: null, error_message: "Reset after timeout" })
    .eq("status", "in_progress")
    .lt("started_at", stuckCutoff)
    .select("*", { count: "exact", head: true } as never);

  if (unstuckError) {
    console.error("pseo-batch-worker: could not reset stuck items:", unstuckError.message);
  } else if (unstuckCount && unstuckCount > 0) {
    console.log(`pseo-batch-worker: reset ${unstuckCount} stuck in_progress items back to pending`);
  }

  // ── Step 2: Seed queue if needed ──────────────────────────────────────────
  // AN UNREADABLE COUNT MUST NOT LOOK LIKE AN EMPTY QUEUE. `!totalCount` was
  // true for a failed read as well as for zero, and the next line seeds the
  // queue - so a transient error re-seeded a queue that already had items,
  // duplicating generation jobs and the model spend behind them.
  const { count: totalCount, error: totalError } = await supabase
    .from("pseo_generation_queue")
    .select("*", { count: "exact", head: true });

  if (totalError) {
    console.error("pseo-batch-worker: could not size the queue:", totalError.message);
    return jsonResponse(
      { error: "Could not read the generation queue", details: totalError.message },
      503,
    );
  }

  const queueIsEmpty = !totalCount || totalCount === 0;
  const forceSeed = body.seed === true;

  let seedResult: { inserted: number; skipped: number } | null = null;

  if (queueIsEmpty || forceSeed) {
    const allRows = allQueueRows();

    if (dryRun) {
      return jsonResponse({
        dryRun: true,
        totalCombinations: allRows.length,
        byPageType: PAGE_TYPES.map((pt) => ({
          pageTypeId: pt.id,
          count: buildQueueRows(pt).length,
          tier: pt.dims.length,
          basePriority: pt.basePriority,
        })),
      });
    }

    const CHUNK = 500;
    let inserted = 0;
    let skipped = 0;

    for (let i = 0; i < allRows.length; i += CHUNK) {
      const chunk = allRows.slice(i, i + CHUNK);
      const { error, count } = await supabase
        .from("pseo_generation_queue")
        .upsert(chunk, { onConflict: "id", ignoreDuplicates: true, count: "exact" } as never);

      if (error) {
        console.error("pseo-batch-worker: queue seed error:", error);
        return jsonResponse({ error: "Failed to seed queue", details: error.message }, 500);
      }

      inserted += count ?? 0;
      skipped += chunk.length - (count ?? 0);
    }

    seedResult = { inserted, skipped };
    console.log(`pseo-batch-worker: seeded queue — ${inserted} inserted, ${skipped} already existed`);
  }

  // ── Step 3: Fetch next batch of pending items ─────────────────────────────
  const { data: pendingItems, error: fetchError } = await supabase
    .from("pseo_generation_queue")
    .select("id, page_type_id, dimensions, tier, priority, attempts, max_attempts")
    .eq("status", "pending")
    .order("tier", { ascending: true })
    .order("priority", { ascending: true })
    .limit(batchSize);

  if (fetchError) {
    console.error("pseo-batch-worker: fetch error:", fetchError);
    return jsonResponse({ error: "Failed to fetch queue", details: fetchError.message }, 500);
  }

  if (!pendingItems || pendingItems.length === 0) {
    // A COUNT THAT FAILED IS NOT A COUNT OF ZERO. `remainingCount ?? 0` below
    // logged "remaining=0" whether the queue was drained or the count errored,
    // which reads as "the backlog is clear" either way. The main queue fetch
    // above already checks its own error and 500s, so this is reporting only -
    // but a reporting number that lies about a backlog is how a stuck queue
    // goes unnoticed.
    const { count: remainingCount, error: remainingError } = await supabase
      .from("pseo_generation_queue")
      .select("*", { count: "exact", head: true })
      .eq("status", "pending");

    console.log(
      `pseo-batch-worker: no pending items, remaining=${remainingError ? 'UNKNOWN (' + remainingError.message + ')' : remainingCount ?? 0}`,
    );
    return jsonResponse({
      success: true,
      processed: 0,
      succeeded: 0,
      failed: 0,
      remaining: remainingCount ?? 0,
      hasMore: false,
      message: "Queue is empty — all pages have been generated.",
      seed: seedResult,
    });
  }

  console.log(`pseo-batch-worker: processing ${pendingItems.length} items concurrently`);

  // Mark all as in_progress before firing concurrent requests
  const batchIds = pendingItems.map((item) => item.id);
  await supabase
    .from("pseo_generation_queue")
    .update({ status: "in_progress", started_at: new Date().toISOString() })
    .in("id", batchIds);

  // ── Step 4: Generate all items concurrently ───────────────────────────────
  const functionUrl = `${supabaseUrl}/functions/v1/generate-pseo-page`;

  const generateOne = async (item: typeof pendingItems[0]) => {
    const startTime = Date.now();

    // WEB-SEC-096: a row outside the taxonomy is failed for good, unsent.
    const verdict = screenQueueItem(item);
    if (!verdict.ok) {
      console.error(`pseo-batch-worker: rejected ${item.id}: ${verdict.error}`);
      const { error: rejectError } = await supabase
        .from("pseo_generation_queue")
        .update(verdict.update)
        .eq("id", item.id);
      if (rejectError) {
        console.error(`pseo-batch-worker: could not mark ${item.id} failed: ${rejectError.message}`);
      }
      return {
        queueId: item.id,
        pageTypeId: item.page_type_id,
        status: "failed" as const,
        error: verdict.error,
        generationTimeMs: 0,
      };
    }

    try {
      const response = await fetch(functionUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...supabaseKeyHeaders(supabaseKey),
        },
        body: JSON.stringify({
          ...verdict.body,
          forceRegenerate,
        }),
      });

      const resultJson = await response.json();
      const generationTimeMs = Date.now() - startTime;

      if (!response.ok) {
        throw new Error(resultJson.error ?? `HTTP ${response.status}`);
      }

      // Mark completed (whether generated fresh or already existed/skipped)
      await supabase
        .from("pseo_generation_queue")
        .update({ status: "completed", completed_at: new Date().toISOString() })
        .eq("id", item.id);

      if (!resultJson.skipped) {
        await supabase.from("pseo_generation_log").insert({
          page_id: resultJson.pageId ?? item.id,
          action: "generated",
          details: { queueId: item.id, pageTypeId: item.page_type_id },
          generation_time_ms: generationTimeMs,
          quality_score: 0.8,
        });
      }

      return {
        queueId: item.id,
        pageTypeId: item.page_type_id,
        status: resultJson.skipped ? "skipped" : "succeeded",
        slug: resultJson.slug,
        generationTimeMs,
      };
    } catch (err) {
      const generationTimeMs = Date.now() - startTime;
      const errorMessage = err instanceof Error ? err.message : String(err);
      console.error(`pseo-batch-worker: failed ${item.id}: ${errorMessage}`);

      const newAttempts = (item.attempts ?? 0) + 1;
      const maxAttempts = item.max_attempts ?? 3;

      await supabase
        .from("pseo_generation_queue")
        .update({
          status: newAttempts >= maxAttempts ? "failed" : "pending",
          error_message: errorMessage,
          attempts: newAttempts,
          started_at: null,
        })
        .eq("id", item.id);

      await supabase.from("pseo_generation_log").insert({
        page_id: item.id,
        action: "failed",
        details: { queueId: item.id, pageTypeId: item.page_type_id, error: errorMessage, attempt: newAttempts },
        generation_time_ms: generationTimeMs,
      });

      return {
        queueId: item.id,
        pageTypeId: item.page_type_id,
        status: "failed" as const,
        error: errorMessage,
        generationTimeMs,
      };
    }
  };

  // Fire all items in parallel — each Claude call takes ~20s,
  // but concurrently they all finish in ~20-30s total (well within timeout)
  const settledResults = await Promise.allSettled(pendingItems.map(generateOne));

  const results = settledResults.map((r) =>
    r.status === "fulfilled" ? r.value : { status: "failed" as const, error: String(r.reason) }
  );

  // ── Step 5: Count remaining ───────────────────────────────────────────────
  // Same as above: distinguish a failed count from a drained queue.
  const { count: remainingCount, error: remainingError } = await supabase
    .from("pseo_generation_queue")
    .select("*", { count: "exact", head: true })
    .eq("status", "pending");

  const succeeded = results.filter((r) => r.status === "succeeded").length;
  const skippedCount = results.filter((r) => r.status === "skipped").length;
  const failed = results.filter((r) => r.status === "failed").length;

  console.log(`pseo-batch-worker: done — succeeded=${succeeded}, skipped=${skippedCount}, failed=${failed}, remaining=${remainingError ? 'UNKNOWN' : remainingCount ?? 0}`);

  return jsonResponse({
    success: true,
    processed: results.length,
    succeeded,
    skipped: skippedCount,
    failed,
    remaining: remainingCount ?? 0,
    hasMore: (remainingCount ?? 0) > 0,
    seed: seedResult,
    results,
  });
});
