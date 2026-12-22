/**
 * The upcoming-events widget a venue puts on its own site (LEAP-003):
 * GET /embed/venue/<known_venues id>, served by functions/embed/venue/[id].ts.
 *
 * The id is a known_venues id because that is what a venue claim and
 * events.venue_id both point at; venues.id is a different table. The URL is
 * pasted into other people's sites, so treat it as a schema: never rename it.
 *
 * Relative imports only: the Pages Functions bundler reads no "@/" alias.
 */
import { BRAND } from "./brandConfig";
import { feedWindowOrFilter } from "./calendarFeeds";
import { venueIlikeOrFilter } from "./venuePages";

export const EMBED_THEMES = ["auto", "light", "dark"] as const;
export type EmbedTheme = (typeof EMBED_THEMES)[number];

/** Rows shown. The fetch over-reads: ended rows are dropped afterwards. */
export const EMBED_MAX_EVENTS = 10;
const EMBED_FETCH = 60;

const EMBED_PATH = /^\/embed\/venue\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/?$/i;

/** The venue id in a widget path, or null, so a probe never reaches the database. */
export function embedVenueIdFromPath(pathname: string): string | null {
  return EMBED_PATH.exec(pathname)?.[1].toLowerCase() ?? null;
}

/** An unknown ?theme= is "auto", so junk values can't multiply cache entries. */
export function embedTheme(raw: string | null | undefined): EmbedTheme {
  return EMBED_THEMES.find((t) => t === raw) ?? "auto";
}

export function venueEmbedUrl(venueId: string, theme: EmbedTheme = "auto"): string {
  const query = theme === "auto" ? "" : `?theme=${theme}`;
  return `${BRAND.baseUrl}/embed/venue/${venueId}${query}`;
}

/** A site link tagged so visits from the widget can be counted per venue. */
export function embedLink(path: string, campaign: string): string {
  const url = new URL(path, BRAND.baseUrl);
  url.searchParams.set("utm_source", "venue-embed");
  url.searchParams.set("utm_medium", "widget");
  url.searchParams.set("utm_campaign", campaign);
  return url.toString();
}

export function escapeEmbedHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** The snippet an owner pastes into their site. */
export function venueEmbedSnippet(venueId: string, venueName: string, theme: EmbedTheme = "auto"): string {
  const src = escapeEmbedHtml(venueEmbedUrl(venueId, theme));
  const title = escapeEmbedHtml(`Upcoming events at ${venueName}`);
  return `<iframe src="${src}" title="${title}" width="100%" height="480" style="border:0" loading="lazy"></iframe>`;
}

/**
 * The PostgREST query for one venue's upcoming events, with the visibility
 * filters every reader applies (applyEventVisibility in eventQuery.ts).
 *
 * events.venue_id decides when it is set. A row the database left unlinked is
 * fetched by name and settled by matchVenue, the venue page's own rule: on
 * 2026-12-22 all 17 upcoming "Funny Bone - Des Moines" rows had no venue_id.
 */
export function embedEventsQuery(
  venue: { id: string; name: string; slug: string | null },
  dayStartIso: string,
  columns: string,
): URLSearchParams {
  const byName = venueIlikeOrFilter(venue);
  const place = [`venue_id.eq.${venue.id}`, ...(byName ? [`and(venue_id.is.null,or(${byName}))`] : [])];
  return new URLSearchParams({
    select: columns,
    is_merged: "neq.true",
    is_hidden: "neq.true",
    archived_at: "is.null",
    or: `(and(or(${place.join(",")}),or(${feedWindowOrFilter(new Date(dayStartIso))})))`,
    order: "date.asc",
    limit: String(EMBED_FETCH),
  });
}
