/**
 * The search grid, the request cap and the candidate filter for
 * restaurant-discovery (WEB-BE-088). Pure: no network, no database.
 *
 * searchNearby returns at most 20 places and has no next page, so one wide
 * circle over the metro only ever shows the same 20. The metro is cut into 80
 * cells of about 11 by 10 km. A cell that comes back full (20) is split into
 * four, down to a radius of about 470 m, so requests go where restaurants are.
 *
 * COST. The field mask below bills as "Places API Nearby Search Pro": $32.00
 * per 1,000 requests after 5,000 free a month (Google's price list, last
 * updated 2026-12-16, read 2026-12-21:
 * https://developers.google.com/maps/billing-and-pricing/pricing). At the
 * default cap of 200 a run costs at most $6.40, and a weekly run about 870
 * requests a month. The free allowance is per billing account, so whether any
 * of it is left for this job is not known here. These are estimates.
 *
 * A full pass is more than one capped run: simulated from the 432 stored metro
 * coordinates scaled up 2-4 times, 340-584 requests, so roughly two or three
 * weeks. Each run therefore starts at the cell where the last one stopped.
 */
import { normalizePlaceName } from "../_shared/placeLookup.ts";
import { isExcludedChain } from "../_shared/restaurantChains.ts";
import { type DoNotIngestList, isDoNotIngest } from "../_shared/restaurantDoNotIngest.ts";

/** Same box as DES_MOINES_METRO_BOUNDS in src/lib/geo.ts; a test compares them. */
export const METRO = { minLatitude: 41.2, maxLatitude: 42.0, minLongitude: -94.3, maxLongitude: -93.1 };

export const GRID_ROWS = 8;
export const GRID_COLS = 10;
export const PLACES_MAX_RESULTS = 20;
export const DEFAULT_MAX_REQUESTS = 200;
export const HARD_MAX_REQUESTS = 400;
export const USD_PER_REQUEST = 0.032;
const MIN_RADIUS_METERS = 400;
const CONCURRENCY = 5;
/** Transient failures tolerated before the run stops spending. */
const MAX_ERRORS = 10;

/** Pro-tier fields only. Rating, price, phone, hours and website would move
 *  every request to the Enterprise SKU; enrichment reads those on approval. */
export const DISCOVERY_FIELD_MASK =
  "places.id,places.displayName,places.formattedAddress,places.location,places.businessStatus,places.types,places.primaryType";

export interface Cell {
  latitude: number;
  longitude: number;
  halfLat: number;
  halfLng: number;
}

/** The radius of the circle that covers the whole cell. */
export function cellRadius(c: Cell): number {
  const lat = c.halfLat * 111_320;
  // The edge nearer the equator is the wider one.
  const lng = c.halfLng * 111_320 * Math.cos(((c.latitude - c.halfLat) * Math.PI) / 180);
  return Math.ceil(Math.hypot(lat, lng));
}

export function seedCells(): Cell[] {
  const halfLat = (METRO.maxLatitude - METRO.minLatitude) / GRID_ROWS / 2;
  const halfLng = (METRO.maxLongitude - METRO.minLongitude) / GRID_COLS / 2;
  const cells: Cell[] = [];
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      cells.push({
        latitude: METRO.minLatitude + (2 * r + 1) * halfLat,
        longitude: METRO.minLongitude + (2 * c + 1) * halfLng,
        halfLat,
        halfLng,
      });
    }
  }
  return cells;
}

export function splitCell(c: Cell): Cell[] {
  const halfLat = c.halfLat / 2;
  const halfLng = c.halfLng / 2;
  return [[-1, -1], [-1, 1], [1, -1], [1, 1]].map(([a, b]) => ({
    latitude: c.latitude + a * halfLat,
    longitude: c.longitude + b * halfLng,
    halfLat,
    halfLng,
  }));
}

/** The caller's cap, never above HARD_MAX_REQUESTS; the default when absent or unusable. */
export function requestCap(value: unknown): number {
  const n = Math.floor(Number(value));
  return value != null && Number.isFinite(n) && n > 0 ? Math.min(n, HARD_MAX_REQUESTS) : DEFAULT_MAX_REQUESTS;
}

export interface DiscoveredPlace {
  id?: string;
  displayName?: { text?: string } | null;
  formattedAddress?: string | null;
  location?: { latitude?: number; longitude?: number } | null;
  businessStatus?: string | null;
  types?: string[] | null;
  primaryType?: string | null;
}

/** `fatal`: Google refused the request (key, quota, bad field), so the next one would be too. */
export type SearchResult = { places: DiscoveredPlace[] } | { error: string; fatal: boolean };

export interface SweepResult {
  places: DiscoveredPlace[];
  requests: number;
  seedsFinished: number;
  /** Where the next run starts. */
  nextSeed: number;
  /** Cells still full at the smallest radius: places beyond the 20th were not seen. */
  cellsTruncated: number;
  errors: string[];
  stopped: "complete" | "cap" | "errors";
}

export async function sweepMetro(
  search: (cell: Cell) => Promise<SearchResult>,
  opts: { maxRequests: number; startSeed?: number },
): Promise<SweepResult> {
  const seeds = seedCells();
  const start = Number.isInteger(opts.startSeed) && opts.startSeed! >= 0 ? opts.startSeed! % seeds.length : 0;
  const found = new Map<string, DiscoveredPlace>();
  const errors: string[] = [];
  let requests = 0;
  let cellsTruncated = 0;
  let fatal = false;

  const done = (stopped: SweepResult["stopped"], seedsFinished: number, nextSeed: number): SweepResult => ({
    places: [...found.values()],
    requests,
    seedsFinished,
    nextSeed,
    cellsTruncated,
    errors,
    stopped,
  });

  for (let n = 0; n < seeds.length; n++) {
    const seed = (start + n) % seeds.length;
    const queue: Cell[] = [seeds[seed]];
    while (queue.length > 0) {
      if (requests >= opts.maxRequests) {
        // A first cell too dense for the cap would otherwise hold every later
        // run at the same place, so it is passed over.
        return done("cap", n, n === 0 ? (seed + 1) % seeds.length : seed);
      }
      const batch = queue.splice(0, Math.min(CONCURRENCY, opts.maxRequests - requests));
      requests += batch.length;
      const results = await Promise.all(batch.map(search));
      results.forEach((result, i) => {
        if ("error" in result) {
          errors.push(result.error);
          fatal = fatal || result.fatal;
          return;
        }
        for (const p of result.places) if (p.id) found.set(p.id, p);
        if (result.places.length < PLACES_MAX_RESULTS) return;
        const children = splitCell(batch[i]);
        if (cellRadius(children[0]) >= MIN_RADIUS_METERS) queue.push(...children);
        else cellsTruncated++;
      });
      if (fatal || errors.length >= MAX_ERRORS) return done("errors", n, seed);
    }
  }
  return done("complete", seeds.length, start);
}

export interface StoredRestaurant {
  id: string;
  name: string | null;
  google_place_id: string | null;
}

export interface CandidateRow {
  google_place_id: string;
  name: string;
  formatted_address: string | null;
  latitude: number | null;
  longitude: number | null;
  primary_type: string | null;
  types: string[];
  same_name_restaurant_ids: string[];
}

export type SkipReason = "incomplete" | "not_operational" | "not_restaurant" | "chain" | "stored" | "do_not_ingest";

/** Google tags these with "restaurant" too when they sell hot food. */
const NOT_A_RESTAURANT = new Set([
  "gas_station", "convenience_store", "grocery_store", "supermarket", "department_store", "hotel", "motel",
]);

/**
 * What to put in front of an admin. Stored means the same place id, merged and
 * hidden rows included. A place sharing only a name is kept, with the ids of
 * the rows it shares it with: another branch, or a row that has no place id.
 */
export function pickCandidates(
  places: readonly DiscoveredPlace[],
  stored: readonly StoredRestaurant[],
  doNotIngest: DoNotIngestList,
): { rows: CandidateRow[]; skipped: Record<SkipReason, number> } {
  const placeIds = new Set(stored.map((r) => r.google_place_id).filter(Boolean));
  const byName = new Map<string, string[]>();
  for (const r of stored) {
    const key = normalizePlaceName(r.name ?? "");
    if (key) byName.set(key, [...(byName.get(key) ?? []), r.id]);
  }
  const skipped: Record<SkipReason, number> = {
    incomplete: 0, not_operational: 0, not_restaurant: 0, chain: 0, stored: 0, do_not_ingest: 0,
  };
  const rows: CandidateRow[] = [];
  for (const p of places) {
    const name = p.displayName?.text?.trim() ?? "";
    const reason: SkipReason | null = !p.id || !name
      ? "incomplete"
      : placeIds.has(p.id)
      ? "stored"
      : isDoNotIngest(doNotIngest, { name, google_place_id: p.id })
      ? "do_not_ingest"
      : p.businessStatus !== "OPERATIONAL"
      ? "not_operational"
      : !p.types?.includes("restaurant") || NOT_A_RESTAURANT.has(p.primaryType ?? "")
      ? "not_restaurant"
      : isExcludedChain(name)
      ? "chain"
      : null;
    if (reason) {
      skipped[reason]++;
      continue;
    }
    rows.push({
      google_place_id: p.id!,
      name,
      formatted_address: p.formattedAddress ?? null,
      latitude: p.location?.latitude ?? null,
      longitude: p.location?.longitude ?? null,
      primary_type: p.primaryType ?? null,
      types: p.types ?? [],
      same_name_restaurant_ids: byName.get(normalizePlaceName(name)) ?? [],
    });
  }
  return { rows, skipped };
}
