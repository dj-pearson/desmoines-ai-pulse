/**
 * restaurant-discovery (WEB-BE-088)
 *
 * Weekly. Searches Google Places over a grid of the metro and writes places we
 * don't list to restaurant_candidates for an admin to review. It never writes
 * to restaurants. Grid, cost and filtering: sweep.ts.
 *
 * Body (optional): { maxRequests?: number } - default 200, never above 400.
 *
 * Every read the filter depends on happens before the first paid request, so a
 * missing table or a failed read costs nothing and proposes nothing.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders, handleCors } from "../_shared/cors.ts";
import { requireAdminOrApiKey } from "../_shared/apiKeyAuth.ts";
import { checkRateLimitPersistent } from "../_shared/rateLimit.ts";
import { fetchAllRows } from "../_shared/fetchAllRows.ts";
import { fetchWithTimeout } from "../_shared/fetchWithTimeout.ts";
import { runJob } from "../_shared/jobRunner.ts";
import { loadDoNotIngest } from "../_shared/restaurantDoNotIngest.ts";
import {
  type Cell,
  cellRadius,
  DISCOVERY_FIELD_MASK,
  type DiscoveredPlace,
  pickCandidates,
  PLACES_MAX_RESULTS,
  requestCap,
  type SearchResult,
  type StoredRestaurant,
  sweepMetro,
  USD_PER_REQUEST,
} from "./sweep.ts";
import { serviceKey } from "../_shared/supabaseKeys.ts";

const JOB = "restaurant-discovery";
const INSERT_CHUNK = 200;

async function searchCell(apiKey: string, cell: Cell): Promise<SearchResult> {
  try {
    const res = await fetchWithTimeout("https://places.googleapis.com/v1/places:searchNearby", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": DISCOVERY_FIELD_MASK,
      },
      body: JSON.stringify({
        includedTypes: ["restaurant"],
        maxResultCount: PLACES_MAX_RESULTS,
        languageCode: "en",
        locationRestriction: {
          circle: { center: { latitude: cell.latitude, longitude: cell.longitude }, radius: cellRadius(cell) },
        },
      }),
    }, 10_000);
    if (!res.ok) {
      const text = (await res.text()).slice(0, 200);
      return { error: `Places ${res.status}: ${text}`, fatal: res.status < 500 };
    }
    const data = await res.json() as { places?: DiscoveredPlace[] };
    return { places: data.places ?? [] };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e), fatal: false };
  }
}

Deno.serve(async (req) => {
  const corsResponse = handleCors(req);
  if (corsResponse) return corsResponse;
  const headers = { ...getCorsHeaders(req.headers.get("origin") || undefined), "Content-Type": "application/json" };

  const authFailure = await requireAdminOrApiKey(req, headers);
  if (authFailure) return authFailure;

  const rateLimit = await checkRateLimitPersistent(req, { endpoint: JOB, max: 2, windowMs: 60 * 60 * 1000 });
  if (!rateLimit.success) {
    return new Response(JSON.stringify({ error: "Discovery can run twice an hour. Try again later." }), {
      status: 429,
      headers,
    });
  }

  const body = await req.json().catch(() => ({})) as { maxRequests?: unknown } | null;
  const maxRequests = requestCap(body?.maxRequests);

  const result = await runJob(JOB, async (ctx) => {
    const apiKey = Deno.env.get("GOOGLE_SEARCH_API");
    if (!apiKey) throw new Error("GOOGLE_SEARCH_API is not configured");
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      serviceKey(),
    );

    const { error: queueError } = await supabase.from("restaurant_candidates").select("id").limit(1);
    if (queueError) throw new Error(`restaurant_candidates is not readable: ${queueError.message}`);
    const doNotIngest = await loadDoNotIngest(supabase);
    if (!doNotIngest.list) throw new Error(`do-not-ingest list unavailable: ${doNotIngest.error}`);
    const stored = await fetchAllRows<StoredRestaurant>((from, to) =>
      supabase.from("restaurants").select("id, name, google_place_id").order("id").range(from, to)
    );
    const { data: lastRun, error: lastRunError } = await supabase
      .from("automation_job_runs")
      .select("metadata")
      .eq("job_name", JOB)
      .not("metadata->nextSeed", "is", null)
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (lastRunError) throw new Error(`could not read where the last run stopped: ${lastRunError.message}`);
    const startSeed = Number((lastRun?.metadata as { nextSeed?: unknown } | null)?.nextSeed ?? 0);

    const sweep = await sweepMetro((cell) => searchCell(apiKey, cell), { maxRequests, startSeed });
    const { rows, skipped } = pickCandidates(sweep.places, stored, doNotIngest.list);
    const summary = {
      requests: sweep.requests,
      maxRequests,
      estimatedListCostUsd: Number((sweep.requests * USD_PER_REQUEST).toFixed(2)),
      startSeed,
      nextSeed: sweep.nextSeed,
      seedsFinished: sweep.seedsFinished,
      stopped: sweep.stopped,
      cellsTruncated: sweep.cellsTruncated,
      placesSeen: sweep.places.length,
      skipped,
      proposed: rows.length,
      errors: sweep.errors.slice(0, 5),
    };
    // Recorded before the write, so a run that spent money and then failed to
    // store still says what it spent.
    ctx.meta(summary);
    ctx.failed(sweep.errors.length);

    // A place already in the queue is left as it is, whatever its status, so a
    // rejected candidate never comes back as pending.
    let added = 0;
    for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
      const { data, error } = await supabase
        .from("restaurant_candidates")
        .upsert(rows.slice(i, i + INSERT_CHUNK), { onConflict: "google_place_id", ignoreDuplicates: true })
        .select("id");
      if (error) {
        // Start here again next week: these cells' places were not all stored.
        ctx.meta({ nextSeed: startSeed, added });
        throw new Error(`could not store candidates (${added} stored): ${error.message}`);
      }
      added += data?.length ?? 0;
    }
    ctx.processed(added);
    ctx.meta({ added });
    if (sweep.errors.length > 0 && sweep.places.length === 0) {
      throw new Error(`no cell could be searched: ${sweep.errors[0]}`);
    }
    return { ...summary, added };
  });

  return new Response(
    JSON.stringify(
      result.ok
        ? { success: true, runId: result.runId, status: result.status, ...(result.result ?? {}) }
        : { success: false, runId: result.runId, error: "Restaurant discovery failed. See Job Health for the reason." },
    ),
    { status: result.ok ? 200 : 500, headers },
  );
});
