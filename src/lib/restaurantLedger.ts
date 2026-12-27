import { format, parseISO } from "date-fns";
import { restaurantInArea } from "./restaurantAreas";
import type { EventArea } from "./eventAreas";

/**
 * The openings and closings ledger: rows of restaurant_ledger()
 * (20261228012010) and the words each one is printed with, on /restaurants/new,
 * in the calendar and in the RSS feed.
 *
 * The date on a row is not always the day the thing happened. date_basis says
 * what is known, and the line says no more than that.
 * tests/fixtures/restaurant-ledger-cases.json holds the lines, for the apps to
 * read too. Relative imports only: the /feeds Pages Function bundles this file.
 */

export type LedgerKind = "announced" | "opened" | "closed";
export type LedgerBasis =
  | "expected"
  | "timeframe"
  | "opening_date"
  | "google_open"
  | "google_closed"
  | "marked_closed";

export interface LedgerEntry {
  entry_id: string;
  kind: LedgerKind;
  /** Null, with slug, for an announcement that has no page here yet. */
  restaurant_id: string | null;
  slug: string | null;
  name: string;
  cuisine: string | null;
  city: string | null;
  location: string | null;
  latitude: number | null;
  longitude: number | null;
  /** A Central calendar date, "2026-12-03". Null only for `timeframe`. */
  event_date: string | null;
  expected_timeframe: string | null;
  date_basis: LedgerBasis;
  /** The day the listing joined the site. Never a claim about an opening. */
  listed_at: string | null;
  source_url: string | null;
}

/** "Dec 3", or "Dec 3, 2025" when that is not the year on today's Central date. */
function shortDay(day: string, today: string): string {
  return format(parseISO(day), day.slice(0, 4) === today.slice(0, 4) ? "MMM d" : "MMM d, yyyy");
}

/** What happened and when, saying no more than the row knows. `today` is a Central date. */
export function ledgerLine(entry: Pick<LedgerEntry, "date_basis" | "event_date" | "expected_timeframe">, today: string): string {
  const day = entry.event_date ? shortDay(entry.event_date, today) : null;
  switch (entry.date_basis) {
    case "expected":
      return day ? `Opening ${day}` : "Announced";
    case "timeframe":
      return entry.expected_timeframe ? `Opening ${entry.expected_timeframe}` : "Announced";
    case "opening_date":
      return day ? `Opened ${day}` : "Opened";
    case "google_open":
      return day ? `Open by ${day}` : "Open";
    case "google_closed":
    case "marked_closed":
      return day ? `Marked closed ${day}` : "Closed";
  }
}

/** Who says so: "Google Maps", a publisher's host, or null when there is nothing to cite. */
export function ledgerSourceName(entry: Pick<LedgerEntry, "date_basis" | "source_url">): string | null {
  if (entry.date_basis === "google_open" || entry.date_basis === "google_closed") return "Google Maps";
  if (!entry.source_url) return null;
  try {
    return new URL(entry.source_url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** "/restaurants/<slug>", or null for a place with no page here. */
export function ledgerPath(entry: Pick<LedgerEntry, "slug" | "restaurant_id">): string | null {
  const key = entry.slug || entry.restaurant_id;
  return key ? `/restaurants/${key}` : null;
}

export function ledgerInArea(entries: readonly LedgerEntry[], area: EventArea | undefined): LedgerEntry[] {
  return area ? entries.filter((e) => restaurantInArea(e, area)) : [...entries];
}
