/**
 * SeatGeek Platform API adapter.
 *
 * Replaces scraping seatgeek.com/search?... which returns an empty SPA shell
 * to headless browsers. Uses the Platform API with the SEATGEEK_CLIENT_ID
 * secret. Filters to events within 50 miles of downtown Des Moines.
 *
 * Docs: https://platform.seatgeek.com/
 */

import type { AdapterEvent, AdapterResult, DomainAdapter } from "./types.ts";

// Des Moines geo center, 50 mile radius
const DES_MOINES_LAT = 41.5868;
const DES_MOINES_LON = -93.6250;
const SEARCH_RANGE = "50mi";
const PER_PAGE = 100;
const MAX_PAGES = 3;

interface SeatGeekVenue {
  name?: string;
  city?: string;
  state?: string;
  extended_address?: string;
  address?: string;
}
interface SeatGeekPerformer {
  name?: string;
}
interface SeatGeekTaxonomy {
  name?: string;
}
export interface SeatGeekEvent {
  id?: number;
  title?: string;
  short_title?: string;
  datetime_local?: string;
  datetime_utc?: string;
  /**
   * WEB-BE-038. Neither of these was in this interface, so neither was read.
   *
   * time_tbd: the date is announced, the start time is not. datetime_local
   * still carries a time -- SeatGeek's placeholder, 03:30:00 -- and it was
   * being ingested as a showtime.
   *
   * date_tbd: not even the date is known. datetime_local is then meaningless
   * in both halves, so the row is skipped rather than guessed at.
   */
  time_tbd?: boolean;
  date_tbd?: boolean;
  type?: string;
  url?: string;
  venue?: SeatGeekVenue;
  performers?: SeatGeekPerformer[];
  taxonomies?: SeatGeekTaxonomy[];
  stats?: { lowest_price?: number | null; highest_price?: number | null } | null;
  description?: string;
}
interface SeatGeekResponse {
  events?: SeatGeekEvent[];
  meta?: { total?: number; per_page?: number; page?: number };
}

export const seatgeekAdapter: DomainAdapter = {
  name: "seatgeek",

  matches(url: string): boolean {
    return url.toLowerCase().includes("seatgeek.com");
  },

  supports(category: string): boolean {
    return category === "events";
  },

  async fetch(_url: string, _category: string): Promise<AdapterResult> {
    const clientId = Deno.env.get("SEATGEEK_CLIENT_ID");
    if (!clientId) {
      return {
        success: false,
        items: [],
        adapter: "seatgeek",
        error: "SEATGEEK_CLIENT_ID not configured",
      };
    }

    const today = new Date().toISOString().slice(0, 10);
    const items: AdapterEvent[] = [];
    const statsKeys = new Set<string>();
    let withPrice = 0;

    for (let page = 1; page <= MAX_PAGES; page++) {
      const apiUrl =
        `https://api.seatgeek.com/2/events` +
        `?lat=${DES_MOINES_LAT}` +
        `&lon=${DES_MOINES_LON}` +
        `&range=${SEARCH_RANGE}` +
        `&datetime_local.gte=${today}` +
        `&per_page=${PER_PAGE}` +
        `&page=${page}` +
        `&client_id=${encodeURIComponent(clientId)}`;

      console.log(`🎟️ [seatgeek] Fetching page ${page}`);
      const response = await fetch(apiUrl, {
        headers: { Accept: "application/json" },
      });

      if (!response.ok) {
        return {
          success: false,
          items,
          adapter: "seatgeek",
          error: `SeatGeek API returned ${response.status} on page ${page}`,
        };
      }

      const data = (await response.json()) as SeatGeekResponse;
      const events = data.events ?? [];
      for (const evt of events) {
        const item = toAdapterEvent(evt);
        if (!item) continue;
        items.push(item);
        for (const key of Object.keys(evt.stats ?? {})) statsKeys.add(key);
        if (item.price !== UNKNOWN_PRICE) withPrice++;
      }

      if (events.length < PER_PAGE) break;
    }

    const priceReport = { events: items.length, withPrice, statsKeys: [...statsKeys].sort() };
    console.log(
      `✅ [seatgeek] ${items.length} upcoming events near Des Moines, ${withPrice} with a price ` +
        `(stats fields: ${priceReport.statsKeys.join(", ") || "none"})`,
    );
    return { success: true, items, adapter: "seatgeek", priceReport };
  },
};

const UNKNOWN_PRICE = "See website";

const usd = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
const isAmount = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

/**
 * "$35 - $120", "From $35", or "See website" when SeatGeek gave no amount.
 *
 * A zero is "no listings", not a free show, so it is treated as unknown.
 */
export function seatgeekPrice(stats: SeatGeekEvent["stats"]): string {
  const low = stats?.lowest_price;
  const high = stats?.highest_price;
  if (!isAmount(low)) return UNKNOWN_PRICE;
  return isAmount(high) && high > low ? `${usd(low)} - ${usd(high)}` : `From ${usd(low)}`;
}

export function toAdapterEvent(evt: SeatGeekEvent): AdapterEvent | null {
  if (!evt.title || !evt.datetime_local) return null;

  // WEB-BE-038. date_tbd means SeatGeek does not know WHEN, at all. Its
  // datetime_local is a placeholder in both halves, so there is nothing to
  // ingest -- an event with an invented date is worse than an event we do not
  // list, because it drops off the site on the day it never happens.
  if (evt.date_tbd === true) return null;

  const venue = evt.venue?.name ?? "Venue TBD";
  const city = evt.venue?.city ?? "Des Moines";
  const state = evt.venue?.state ?? "IA";

  const date = normalizeLocalDateTime(evt.datetime_local);
  if (!date) return null;

  return {
    title: evt.title,
    description: buildDescription(evt),
    date,
    // The date part of `date` is real; the time part is SeatGeek's 03:30
    // placeholder. Marked rather than rewritten so the row keeps a record of
    // what was actually ingested.
    time_tbd: evt.time_tbd === true,
    location: `${city}, ${state}`,
    venue,
    category: mapCategory(evt),
    price: seatgeekPrice(evt.stats),
    source_url: evt.url,
    // performers[].image is deliberately not passed on. SeatGeek's API terms
    // bar storing its materials, and an image_url here gets copied into our
    // Storage. The venue's own default image fills the gap; see
    // mayStoreSourceImage in ../venueImage.ts.
    image_url: null,
  };
}

function buildDescription(evt: SeatGeekEvent): string {
  const performers = (evt.performers ?? [])
    .map((p) => p.name)
    .filter(Boolean)
    .slice(0, 3)
    .join(", ");
  if (performers) return performers;
  return evt.short_title ?? evt.title ?? "";
}

/**
 * The words of a SeatGeek type ("minor-league-hockey",
 * "womens-college-volleyball") that decide its category.
 *
 * The old map compared whole values against a short list, so hockey, the G
 * League, wrestling, dance and the symphony were all stored as Entertainment
 * (WEB-BE-083). First group with a hit wins. Mirrored in
 * scripts/web-be-083-backfill-seatgeek-categories.sql; seatgeek-category.test.ts
 * runs both over the same URLs.
 */
const TYPE_WORDS: ReadonlyArray<readonly [category: string, words: readonly string[]]> = [
  ["Sports", [
    "sport", "sports", "ncaa", "mlb", "nba", "nfl", "nhl", "mls", "wwe", "nascar",
    "baseball", "basketball", "football", "hockey", "soccer", "volleyball", "wrestling",
    "rodeo", "racing", "auto", // auto-racing, and NASCAR's oreilly-auto-parts-series
  ]],
  ["Music", ["concert", "music", "classical", "orchestral", "vocal"]],
  ["Arts", ["theater", "broadway", "dance", "cirque"]],
  ["Comedy", ["comedy"]],
  ["Family", ["family"]],
];

/**
 * The type in an event URL. It sits before the date, except on a concert,
 * where a venue-and-date slug comes first:
 *   /iowa-wild-tickets/minor-league-hockey/2027-01-09-7-pm/123
 *   /emarosa-tickets/des-moines-iowa-xbk-live-2026-09-16-7-pm/concert/123
 */
export function seatgeekUrlType(url: string | undefined): string | null {
  const [, first, second] = (url ?? "").match(/^https?:\/\/(?:www\.)?seatgeek\.com\/[^/?#]+\/([^/?#]+)\/([^/?#]+)/i) ?? [];
  if (!first) return null;
  return (/^\d{4}-\d{2}-\d{2}(?:-|$)/.test(second) ? first : second).toLowerCase();
}

function categoryOfType(type: string): string | null {
  const words = type.toLowerCase().split(/[^a-z]+/);
  return TYPE_WORDS.find(([, known]) => known.some((w) => words.includes(w)))?.[0] ?? null;
}

/** The URL's type first: it is the finer of the two, and the one stored rows keep. */
function mapCategory(evt: SeatGeekEvent): string {
  return categoryOfType(seatgeekUrlType(evt.url) ?? "") ?? categoryOfType(evt.type ?? "") ?? "Entertainment";
}

function normalizeLocalDateTime(local: string): string | null {
  // SeatGeek returns datetime_local as "YYYY-MM-DDTHH:MM:SS" (no zone)
  const match = local.match(
    /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2}):(\d{2})/,
  );
  if (!match) return null;
  return `${match[1]} ${match[2]}:${match[3]}:${match[4]}`;
}
