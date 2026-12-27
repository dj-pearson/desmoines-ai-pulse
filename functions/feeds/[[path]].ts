/**
 * Following restaurant openings and closings: GET /feeds/restaurants.ics and
 * /feeds/restaurants.xml, plus one of each per area
 * (/feeds/restaurants-ankeny.ics). The rows come from restaurant_ledger() and
 * the documents from src/lib/restaurantLedgerFeeds.ts, so a feed says the same
 * words as /restaurants/new.
 *
 * Same rules as functions/calendar: an unknown path never reaches the database,
 * query strings do not split the cache, and an upstream error is an uncached
 * 502, because an empty 200 would wipe a subscriber's calendar. That includes
 * the RPC not being deployed yet.
 */
import {
  ledgerFeedFromPath,
  ledgerFeedPath,
  LEDGER_FEED_DAYS,
  renderLedgerCalendar,
  renderLedgerRss,
} from "../../src/lib/restaurantLedgerFeeds";
import type { LedgerEntry } from "../../src/lib/restaurantLedger";
import { supabaseKeyHeaders } from "../../src/lib/supabaseKeyHeaders";
import { centralDateOf } from "../../src/lib/timezone";

interface Env {
  VITE_SUPABASE_URL?: string;
  SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
  SUPABASE_ANON_KEY?: string;
}

interface Ctx {
  request: Request;
  env: Env;
  waitUntil(p: Promise<unknown>): void;
}

const CACHE_SECONDS = 3600;

const unavailable = () =>
  new Response("Feed temporarily unavailable", {
    status: 502,
    headers: { "Cache-Control": "no-store", "Retry-After": "600" },
  });

export async function onRequest(context: Ctx): Promise<Response> {
  const { request, env } = context;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }

  const url = new URL(request.url);
  const feed = ledgerFeedFromPath(url.pathname);
  if (!feed) {
    return new Response("No such feed", { status: 404, headers: { "Cache-Control": "public, max-age=300" } });
  }

  const base = (env.VITE_SUPABASE_URL || env.SUPABASE_URL || "").replace(/\/+$/, "");
  const anon = env.VITE_SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY;
  if (!base || !anon) return unavailable();

  // deno-lint-ignore no-explicit-any
  const cache = (globalThis as any).caches?.default;
  const path = ledgerFeedPath(feed.format, feed.area?.slug);
  const cacheKey = new Request(`${url.origin}${path}`, { method: "GET" });
  if (cache) {
    const hit: Response | undefined = await cache.match(cacheKey);
    if (hit) return request.method === "HEAD" ? new Response(null, { headers: hit.headers }) : hit;
  }

  let entries: LedgerEntry[];
  try {
    const res = await fetch(`${base}/rest/v1/rpc/restaurant_ledger`, {
      method: "POST",
      headers: { ...supabaseKeyHeaders(anon), "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ p_days: LEDGER_FEED_DAYS }),
    });
    if (!res.ok) return unavailable();
    const body: unknown = await res.json();
    if (!Array.isArray(body)) return unavailable();
    entries = body as LedgerEntry[];
  } catch {
    return unavailable();
  }

  const stamp = new Date();
  const at = { today: centralDateOf(stamp), stamp };
  const calendar = feed.format === "ics";
  const response = new Response(
    calendar ? renderLedgerCalendar(entries, feed.area, at) : renderLedgerRss(entries, feed.area, at),
    {
      status: 200,
      headers: {
        "Content-Type": calendar ? "text/calendar; charset=utf-8" : "application/rss+xml; charset=utf-8",
        "Content-Disposition": `inline; filename="${path.slice("/feeds/".length)}"`,
        "Cache-Control": `public, max-age=${CACHE_SECONDS}`,
        "X-Content-Type-Options": "nosniff",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
  if (cache) context.waitUntil(cache.put(cacheKey, response.clone()));
  return request.method === "HEAD" ? new Response(null, { headers: response.headers }) : response;
}
