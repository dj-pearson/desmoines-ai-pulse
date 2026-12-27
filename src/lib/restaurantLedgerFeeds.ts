import { BRAND } from "./brandConfig";
import type { EventArea } from "./eventAreas";
import { rfc822, xmlEscape } from "./feedXml";
import { buildCalendarIcs } from "./icsEvent";
import { findRestaurantArea } from "./restaurantAreas";
import { ledgerInArea, ledgerLine, ledgerPath, ledgerSourceName, type LedgerEntry } from "./restaurantLedger";
import { safeHttpUrl } from "./safeUrl";

/**
 * Following the openings and closings ledger: /feeds/restaurants.ics for a
 * calendar and /feeds/restaurants.xml for a feed reader, each with an area
 * version (/feeds/restaurants-ankeny.ics). No account and no email address.
 *
 * These URLs live in people's calendars for years: never rename one. Relative
 * imports only, because the Pages Function at functions/feeds bundles this file.
 */

export const LEDGER_FEED_FORMATS = ["ics", "xml"] as const;
export type LedgerFeedFormat = (typeof LEDGER_FEED_FORMATS)[number];

/** How far back a feed reaches. Long enough that a reader who checks monthly misses nothing. */
export const LEDGER_FEED_DAYS = 180;

export interface LedgerFeed {
  format: LedgerFeedFormat;
  area: EventArea | undefined;
}

/** The feed a path names, or null for anything that is not one of ours. */
export function ledgerFeedFromPath(pathname: string): LedgerFeed | null {
  const m = /^\/feeds\/restaurants(?:-([a-z-]{1,40}))?\.(ics|xml)$/.exec(pathname);
  if (!m) return null;
  const area = m[1] ? findRestaurantArea(m[1]) : undefined;
  if (m[1] && !area) return null;
  return { format: m[2] as LedgerFeedFormat, area };
}

export function ledgerFeedPath(format: LedgerFeedFormat, areaSlug?: string | null): string {
  return `/feeds/restaurants${areaSlug ? `-${areaSlug}` : ""}.${format}`;
}

/** Always the production domain: a preview URL in a calendar dies with the preview. */
export function ledgerFeedUrl(format: LedgerFeedFormat, areaSlug?: string | null): string {
  return `${BRAND.baseUrl}${ledgerFeedPath(format, areaSlug)}`;
}

export function ledgerFeedName(area: EventArea | undefined): string {
  return `${BRAND.name}: Restaurant openings and closings${area ? `, ${area.label}` : ""}`;
}

const TITLE: Record<LedgerEntry["kind"], string> = { announced: "Opening", opened: "Opened", closed: "Closed" };

function describe(entry: LedgerEntry, today: string): string {
  const source = ledgerSourceName(entry);
  return [
    `${ledgerLine(entry, today)}.`,
    [entry.cuisine, entry.city].filter(Boolean).join(", "),
    source ? `Source: ${source}` : "",
  ]
    .filter(Boolean)
    .join(" ")
    .trim();
}

/**
 * The entry's page here, else its source. Parsed first: the calendar writes a
 * URL unescaped, so a line break in a scraped one would add its own lines.
 */
function link(entry: LedgerEntry): string {
  const path = ledgerPath(entry);
  return path ? `${BRAND.baseUrl}${path}` : (safeHttpUrl(entry.source_url) ?? `${BRAND.baseUrl}/restaurants/new`);
}

/** 18:00 UTC is midday in Des Moines all year, so the Central day is the one written. */
const midday = (day: string) => new Date(`${day}T18:00:00Z`);

/**
 * All-day entries on each row's date. A place keeps one UID as it goes from
 * announced to opened, so the calendar moves its entry instead of adding one.
 * An announcement with only a season has no day to sit on and is left out.
 */
export function renderLedgerCalendar(
  entries: readonly LedgerEntry[],
  area: EventArea | undefined,
  { today, stamp }: { today: string; stamp: Date },
): string {
  return buildCalendarIcs(
    ledgerInArea(entries, area).flatMap((entry) =>
      entry.event_date
        ? [
            {
              id: `restaurant-${entry.entry_id}`,
              title: `${TITLE[entry.kind]}: ${entry.name}`,
              description: describe(entry, today),
              date: midday(entry.event_date).toISOString(),
              allDay: true,
              location: entry.location ?? entry.city ?? undefined,
              url: link(entry),
            },
          ]
        : [],
    ),
    { name: ledgerFeedName(area), refreshInterval: "PT12H", alarm: false, stamp },
  );
}

/**
 * RSS 2.0. The guid carries the kind and the date, so a reader sees a new item
 * when an announced place opens. An announcement is dated by the day we listed
 * it, since its own date has not happened.
 */
export function renderLedgerRss(
  entries: readonly LedgerEntry[],
  area: EventArea | undefined,
  { today, stamp }: { today: string; stamp: Date },
): string {
  const publishedAt = (entry: LedgerEntry): Date | null => {
    const raw = entry.kind === "announced" ? entry.listed_at : entry.event_date && midday(entry.event_date).toISOString();
    const date = raw ? new Date(raw) : null;
    return date && !Number.isNaN(date.getTime()) ? date : null;
  };
  const items = ledgerInArea(entries, area)
    .map((entry) => ({ entry, at: publishedAt(entry) }))
    .sort((a, b) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0))
    .map(({ entry, at }) =>
      [
        "    <item>",
        `      <title>${xmlEscape(`${TITLE[entry.kind]}: ${entry.name}`)}</title>`,
        `      <link>${xmlEscape(link(entry))}</link>`,
        `      <guid isPermaLink="false">${xmlEscape(`${entry.kind}:${entry.entry_id}:${entry.event_date ?? entry.expected_timeframe ?? ""}`)}</guid>`,
        `      <description>${xmlEscape(describe(entry, today))}</description>`,
        `      <category>${entry.kind}</category>`,
        ...(at ? [`      <pubDate>${rfc822(at)}</pubDate>`] : []),
        "    </item>",
      ].join("\n"),
    );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    "  <channel>",
    `    <title>${xmlEscape(ledgerFeedName(area))}</title>`,
    `    <link>${BRAND.baseUrl}/restaurants/new</link>`,
    `    <atom:link href="${xmlEscape(ledgerFeedUrl("xml", area?.slug))}" rel="self" type="application/rss+xml" />`,
    `    <description>${xmlEscape("Restaurants announced, opened and closed in the Des Moines area. A closing carries the day it was recorded.")}</description>`,
    "    <language>en-us</language>",
    `    <lastBuildDate>${rfc822(stamp)}</lastBuildDate>`,
    ...items,
    "  </channel>",
    "</rss>",
    "",
  ].join("\n");
}
