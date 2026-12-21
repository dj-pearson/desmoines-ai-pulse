/**
 * One sitemap URL per running event (WEB-SEO-081).
 *
 * Catch Des Moines lists an ongoing event under every day it runs, and the
 * crawl stored a row per day until WEB-BE-082 slice 1 (2026-12-19). Every one
 * of those rows got its own /events/<title>-<date> URL in sitemap-events.xml
 * and its own prerender slot: on 2026-12-21 the build ran out of budget with
 * 424 event pages unrendered. All three writers of that file call this, so the
 * rule cannot differ between them, and it keeps holding after the stored
 * copies are merged.
 *
 * THE RULE IS TIER 5 OF eventDedup.ts, imported rather than restated: a row is
 * a copy when an event with the same title and venue already runs over its
 * Central day, and that event's end passes the end-date rule. The kept URL is
 * the earliest-starting row, the same keeper as
 * scripts/web-be-082-merge-running-event-copies.sql, so the URL in the sitemap
 * is the one that survives the merge.
 *
 * ONE STEP STRICTER THAN TIER 5: a row whose text says it is a weekly or
 * monthly series never absorbs another. The end-date rule keeps any end within
 * 14 days, so the second-to-last Tuesday of a trivia series "runs" until the
 * last Tuesday, and would take that night's URL with it. Those are two
 * performances.
 *
 * Copies are only left out of the sitemap. Their pages still resolve and keep
 * their own canonical, so no link breaks.
 */
import { centralCalendarDate, isCoveredByRunningEvent, normalizeEventTitle, normalizeVenueName } from "./eventDedup.ts";
import { END_DATE_RULE, keepsEndDate } from "./eventEndDateRule.ts";

/** What the rule reads. Every sitemap writer selects these columns. */
export interface SitemapEventRow {
  id: string;
  title: string | null;
  venue: string | null;
  date: string | null;
  end_date: string | null;
  category: string | null;
  original_description: string | null;
}

interface Prepared<T> {
  row: T;
  day: string;
  startMs: number;
  runs: boolean;
}

/** Runs over more than one Central day as one event, not as a dated series. */
function isRunningEvent(row: SitemapEventRow): boolean {
  if (!row.end_date || !Number.isFinite(Date.parse(row.end_date))) return false;
  if (centralCalendarDate(row.end_date) <= centralCalendarDate(row.date!)) return false;
  const spanDays = (Date.parse(row.end_date) - Date.parse(row.date!)) / 86_400_000;
  // A show that ends after midnight is one night, not a run.
  if (spanDays <= 0.5) return false;
  // Asked as if the span were past the free allowance, so the series words
  // decide even for a short one. See the header.
  const judgedSpan = Math.max(spanDays, END_DATE_RULE.maxSpanDays + 1);
  return keepsEndDate(judgedSpan, row.title ?? "", row.category, row.original_description ?? "");
}

/**
 * Splits rows into the ones that get a sitemap URL and the copies that don't.
 * `kept` is in input order. `copies` maps each left-out row to the kept row
 * that stands for it.
 */
export function collapseRunningEvents<T extends SitemapEventRow>(rows: T[]): { kept: T[]; copies: Map<T, T> } {
  // Same title and venue under the normalizers, which is every pair the
  // identity check can accept; only rows in one bucket need comparing. A row
  // with no usable date or venue is never judged: unknown is not a match.
  const buckets = new Map<string, Prepared<T>[]>();
  for (const row of rows) {
    const startMs = Date.parse(row.date ?? "");
    if (!row.title?.trim() || !row.venue?.trim() || !Number.isFinite(startMs)) continue;
    const key = `${normalizeEventTitle(row.title).key}|${normalizeVenueName(row.venue)}`;
    const entry = { row, day: centralCalendarDate(row.date!), startMs, runs: isRunningEvent(row) };
    const bucket = buckets.get(key);
    if (bucket) bucket.push(entry);
    else buckets.set(key, [entry]);
  }

  const copies = new Map<T, T>();
  for (const bucket of buckets.values()) {
    if (bucket.length < 2 || !bucket.some((e) => e.runs)) continue;
    // Earliest day first; on one day the row that carries the run is the
    // event and a single-day row is its copy. id last, for a stable choice.
    bucket.sort((a, b) =>
      a.day.localeCompare(b.day) ||
      Number(b.runs) - Number(a.runs) ||
      a.startMs - b.startMs ||
      a.row.id.localeCompare(b.row.id)
    );
    const running: { row: T; root: T }[] = [];
    for (const { row, startMs, runs } of bucket) {
      const incoming = { title: row.title!, venue: row.venue!, date: new Date(startMs), source_url: "" };
      const cover = running.find((r) =>
        isCoveredByRunningEvent(incoming, {
          ...r.row,
          title: r.row.title!,
          venue: r.row.venue!,
          date: r.row.date!,
          source_url: "",
        })
      );
      if (cover) copies.set(row, cover.root);
      // A copy whose own end is later still extends the run it belongs to.
      if (runs) running.push({ row, root: cover?.root ?? row });
    }
  }

  return { kept: rows.filter((r) => !copies.has(r)), copies };
}
