/**
 * The event an old dated URL was about, once it has moved to another day
 * (WEB-BE-082).
 *
 * events.previous_days (migration 20261224110010) keeps the Central days a row
 * was listed on. The detail page and the Pages middleware both ask for the rows
 * that were once on the slug's day and settle it here, so the 301 and the page
 * cannot disagree.
 *
 * Relative imports only: the Pages Functions bundler does not read "@/".
 */
import { createSlug } from "./slug";
import { centralDateOf, createEventSlugWithCentralTime } from "./timezone";

const DATED_SLUG_RE = /^(.+)-(\d{4}-\d{2}-\d{2})$/;

interface MovedCandidate {
  title: string | null;
  date?: string | null;
  event_start_utc?: string | null;
}

/** The day to look up in previous_days, or null for a slug with no real date. */
export function movedFromDay(slug: string): string | null {
  const day = DATED_SLUG_RE.exec(slug)?.[2];
  if (!day) return null;
  const parsed = new Date(`${day}T12:00:00Z`);
  // "2026-02-31" is a Postgres error, not an empty answer.
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(day) ? day : null;
}

/**
 * The first candidate whose title is exactly the slug's. Null when two of them
 * now live at different URLs: that is a guess, and a 404 is better than a guess.
 */
export function pickMovedEvent<C extends MovedCandidate>(slug: string, candidates: readonly C[]): C | null {
  const title = DATED_SLUG_RE.exec(slug)?.[1];
  const sameTitle = candidates.filter((e) => createSlug(e.title ?? "") === title);
  const urls = new Set(sameTitle.map((e) => createEventSlugWithCentralTime(e.title, e)));
  return urls.size === 1 && !urls.has(slug) ? sameTitle[0] : null;
}

/**
 * "Moved from Fri, Jan 9" for an event that is on another day now, or null.
 * The last entry of previous_days is the day it moved from most recently. It
 * is a date without a time, so it is formatted at noon UTC in UTC: read as
 * midnight it would be the day before in Central.
 */
export function movedFromLabel(event: {
  previous_days?: unknown;
  date?: string | null;
  event_start_utc?: string | null;
}): string | null {
  const days = Array.isArray(event.previous_days) ? event.previous_days : [];
  const last: unknown = days[days.length - 1];
  const start = new Date(event.event_start_utc || event.date || "");
  if (typeof last !== "string" || movedFromDay(`x-${last}`) !== last || Number.isNaN(start.getTime())) return null;
  const day = centralDateOf(start);
  if (last === day) return null;
  const label = new Date(`${last}T12:00:00Z`).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    // Only when the year changed too, where "Jan 9" would read as this year's.
    year: last.slice(0, 4) === day.slice(0, 4) ? undefined : "numeric",
    timeZone: "UTC",
  });
  return `Moved from ${label}`;
}
