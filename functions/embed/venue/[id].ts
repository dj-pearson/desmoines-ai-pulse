/**
 * A venue's upcoming events as an iframe widget (LEAP-003):
 * GET /embed/venue/<known_venues id>[?theme=light|dark].
 *
 * WHY A PAGES FUNCTION AND NOT A SUPABASE EDGE FUNCTION. supabase.co serves an
 * edge function's text/html as text/plain, so an iframe would show source. It
 * also keeps the URL on our domain, as functions/calendar does.
 *
 * FRAMING. public/_headers sends X-Frame-Options: DENY, but Pages applies that
 * file to static assets only, never to a function's response. So this response
 * states its own policy, and nothing in _headers has to be loosened: this
 * route is the only one that opts in to being framed. It runs no script, takes
 * no input and reads no cookie, so there is nothing in it to clickjack.
 *
 * LOAD. An answer is kept in the edge cache, so a busy venue site costs about
 * one read per theme per CACHE_SECONDS per Cloudflare location. Only a miss is
 * rate limited. The counter is per isolate, so it slows one noisy address; it
 * is not a global quota.
 *
 * AN UNKNOWN ID is an empty widget with a 200. A failed read is not: it says
 * the list didn't load, answers 503 and is never cached.
 */
import { createSlug } from "../../../src/lib/slug";
import { eventStatusLabel, eventStatusOf, splitTitleStatus } from "../../../src/lib/eventStatus";
import { isMultiDay } from "../../../src/lib/eventTime";
import { eventRunLabel, eventStart, eventTimeLabel, isEventOver } from "../../../src/lib/eventTiming";
import { supabaseKeyHeaders } from "../../../src/lib/supabaseKeyHeaders";
import { centralDayStartUtcISO, createEventSlugWithCentralTime, formatInCentralTime } from "../../../src/lib/timezone";
import {
  EMBED_MAX_EVENTS,
  embedEventsQuery,
  embedLink,
  embedTheme,
  embedVenueIdFromPath,
  escapeEmbedHtml as esc,
  type EmbedTheme,
} from "../../../src/lib/venueEmbed";
import { currentVenueName, matchVenue } from "../../../src/lib/venuePages";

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

export interface EmbedVenue {
  id: string;
  name: string;
  /** Its /music/venues page, when it has one. */
  slug: string | null;
}

export interface EmbedEvent {
  title: string | null;
  date: string | null;
  event_start_utc?: string | null;
  end_date?: string | null;
  time_tbd?: boolean | null;
  source_url?: string | null;
  venue?: string | null;
  venue_id?: string | null;
  event_status?: string | null;
}

const CACHE_SECONDS = 900;
const MISS_LIMIT = 30;
const MISS_WINDOW_MS = 5 * 60 * 1000;
const EVENT_COLUMNS = "title,date,event_start_utc,end_date,time_tbd,source_url,venue,venue_id";

const LIGHT = "--bg:#fff;--fg:#030b2f;--muted:#4b5470;--rule:#d9dde8;--off:#a4161a";
const DARK = "--bg:#060a13;--fg:#f6f7fb;--muted:#b3bacd;--rule:#2a3350;--off:#ff9c9c";

function themeCss(theme: EmbedTheme): string {
  if (theme === "light") return `:root{color-scheme:light;${LIGHT}}`;
  if (theme === "dark") return `:root{color-scheme:dark;${DARK}}`;
  return `:root{color-scheme:light dark;${LIGHT}}@media (prefers-color-scheme:dark){:root{${DARK}}}`;
}

const CSS = `*{box-sizing:border-box}
body{margin:0;padding:16px;background:var(--bg);color:var(--fg);font:16px/1.45 system-ui,sans-serif;overflow-wrap:anywhere}
h1{margin:0 0 8px;font-size:1.125rem;line-height:1.3}
ul{list-style:none;margin:0;padding:0}
li{border-top:1px solid var(--rule)}
a{color:inherit}
li a{display:block;padding:12px 0;text-decoration:none}
li a:hover .t{text-decoration:underline}
a:focus-visible{outline:2px solid;outline-offset:2px}
.t{display:block;font-weight:600}
.w,footer{color:var(--muted);font-size:.875rem}
.off{color:var(--off);font-weight:600}
footer{border-top:1px solid var(--rule);padding-top:12px}`;

/** "Fri, Jan 8, 7:00 PM CT", or the span of a run that lasts several days. */
function whenLabel(event: EmbedEvent, start: Date, now: Date): string {
  const run = eventRunLabel(event, now);
  if (run && isMultiDay(event)) return run;
  return `${formatInCentralTime(start, "EEE, MMM d")}, ${run ?? eventTimeLabel(event)}`;
}

function eventItem(event: EmbedEvent, campaign: string, now: Date): string {
  const start = eventStart(event);
  if (!start || !event.title) return "";
  // A called-off event stays listed and says so, as on the site: a venue's
  // visitors are the people who most need to know.
  const status = eventStatusLabel(eventStatusOf(event));
  const title = status ? splitTitleStatus(event.title).title : event.title;
  const href = embedLink(`/events/${createEventSlugWithCentralTime(event.title, event)}`, campaign);
  return `<li><a href="${esc(href)}" target="_blank" rel="noopener"><span class="t">${esc(title)}</span><span class="w">${
    status ? `<span class="off">${status}</span> - ` : ""
  }${esc(whenLabel(event, start, now))}</span></a></li>`;
}

/** The whole document. Pure, so the offline test runs it. Null rows: the read failed. */
export function renderEmbed(
  venue: EmbedVenue | null,
  rows: readonly EmbedEvent[] | null,
  theme: EmbedTheme,
  now: Date = new Date(),
): string {
  const name = venue ? currentVenueName(venue.name) : null;
  const campaign = venue ? venue.slug || createSlug(venue.name) : "unknown";
  const items = (rows ?? [])
    .filter((row) => !isEventOver(row, now))
    .map((row) => eventItem(row, campaign, now))
    .filter(Boolean)
    .slice(0, EMBED_MAX_EVENTS);
  const heading = esc(name ? `Upcoming events at ${name}` : "Upcoming events");
  const list = items.length
    ? `<ul>${items.join("")}</ul>`
    : `<p class="w">${rows ? "No upcoming events listed right now." : "The event list didn't load. Reload the page to try again."}</p>`;
  const more = embedLink(venue?.slug ? `/music/venues/${encodeURIComponent(venue.slug)}` : "/events", campaign);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${heading}</title><style>${themeCss(theme)}${CSS}</style></head><body><h1>${heading}</h1>${list}<footer>Listings from <a href="${esc(more)}" target="_blank" rel="noopener">Des Moines Insider</a></footer></body></html>`;
}

function respond(html: string, status = 200, cache = `public, max-age=${CACHE_SECONDS}`): Response {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": cache,
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors *",
      // A page that sets COEP can only frame a document that sends both.
      "Cross-Origin-Embedder-Policy": "credentialless",
      "Cross-Origin-Resource-Policy": "cross-origin",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex",
    },
  });
}

const misses = new Map<string, { count: number; resetAt: number }>();

/** Seconds until this address may cause another read, or 0 when it may now. */
export function missWait(ip: string, now: number = Date.now()): number {
  let entry = misses.get(ip);
  if (!entry || entry.resetAt <= now) {
    if (misses.size >= 5000) misses.clear();
    entry = { count: 0, resetAt: now + MISS_WINDOW_MS };
    misses.set(ip, entry);
  }
  entry.count += 1;
  return entry.count > MISS_LIMIT ? Math.ceil((entry.resetAt - now) / 1000) : 0;
}

class ReadError extends Error {
  constructor(readonly code: string | undefined) {
    super(`PostgREST ${code}`);
  }
}

async function read<T>(base: string, anon: string, path: string): Promise<T[]> {
  const res = await fetch(`${base}/rest/v1/${path}`, {
    headers: { ...supabaseKeyHeaders(anon), Accept: "application/json" },
  });
  const body = await res.json();
  if (!res.ok || !Array.isArray(body)) throw new ReadError(body?.code);
  return body;
}

async function readVenue(base: string, anon: string, id: string): Promise<EmbedVenue | null> {
  const [row] = await read<{ id: string; name: string; venues?: Array<{ slug: string | null }> }>(
    base,
    anon,
    `known_venues?select=id,name,venues(slug)&id=eq.${id}&limit=1`,
  );
  return row ? { id: row.id, name: row.name, slug: row.venues?.[0]?.slug ?? null } : null;
}

async function readEvents(base: string, anon: string, venue: EmbedVenue): Promise<EmbedEvent[]> {
  const from = centralDayStartUtcISO();
  const get = (columns: string) => read<EmbedEvent>(base, anon, `events?${embedEventsQuery(venue, from, columns)}`);
  const rows = await get(`${EVENT_COLUMNS},event_status`).catch((error) => {
    // events.event_status arrives with migration 20261223150010. Until it is
    // applied, the title's own notice is what says a show is off.
    if (error instanceof ReadError && error.code === "42703") return get(EVENT_COLUMNS);
    throw error;
  });
  return rows.filter((row) => row.venue_id === venue.id || matchVenue(row.venue, [venue]) !== null);
}

export async function onRequest(context: Ctx): Promise<Response> {
  const { request, env } = context;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const send = (res: Response) =>
    request.method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;

  const url = new URL(request.url);
  const theme = embedTheme(url.searchParams.get("theme"));
  const id = embedVenueIdFromPath(url.pathname);
  if (!id) return send(respond(renderEmbed(null, [], theme)));

  const cache = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
  // Only the parsed id and theme, so a random query string is not a new entry.
  const cacheKey = new Request(`${url.origin}/embed/venue/${id}?theme=${theme}`, { method: "GET" });
  const hit: Response | undefined = await cache?.match(cacheKey);
  if (hit) return send(hit);

  const wait = missWait(request.headers.get("cf-connecting-ip") || "unknown");
  if (wait > 0) {
    const limited = respond(renderEmbed(null, null, theme), 429, "no-store");
    limited.headers.set("Retry-After", String(wait));
    return send(limited);
  }

  const base = (env.VITE_SUPABASE_URL || env.SUPABASE_URL || "").replace(/\/+$/, "");
  const anon = env.VITE_SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY;
  let venue: EmbedVenue | null = null;
  try {
    if (!base || !anon) throw new Error("Supabase origin not configured");
    venue = await readVenue(base, anon, id);
    const response = respond(renderEmbed(venue, venue ? await readEvents(base, anon, venue) : [], theme));
    if (cache) context.waitUntil(cache.put(cacheKey, response.clone()));
    return send(response);
  } catch {
    return send(respond(renderEmbed(venue, null, theme), 503, "no-store"));
  }
}
