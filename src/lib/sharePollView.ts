/**
 * View helpers for the "Who's in?" poll page /in/:code (WEB-SHARE-006).
 *
 * The data and the RPC calls live in src/hooks/useSharePoll.ts (WEB-SHARE-005);
 * this module is the pure part of the page: the link, the title, labels and
 * which state the vote form is in. Kept out of the page so the state rules
 * have unit tests that do not need a renderer.
 */

import { SharePollError, type SharePoll, type SharePollChoice } from "@/hooks/useSharePoll";

export const SHARE_POLL_PATH_PREFIX = "/in/";

/** Path of a poll's public page. The code is URL-encoded, though the server only issues [a-z0-9]. */
export function sharePollPath(code: string): string {
  return `${SHARE_POLL_PATH_PREFIX}${encodeURIComponent(code)}`;
}

/** Absolute link to a poll, on the given origin (the production base URL in practice). */
export function sharePollUrl(code: string, origin: string): string {
  return `${origin.replace(/\/+$/, "")}${sharePollPath(code)}`;
}

/** The page title and og:title: "Who's in for Jazz Night?". */
export function sharePollTitle(title: string | null | undefined): string {
  const t = (title ?? "").trim();
  return t ? `Who's in for ${t}?` : "Who's in?";
}

export const SHARE_POLL_CHOICE_LABEL: Record<SharePollChoice, string> = {
  in: "I'm in",
  maybe: "Maybe",
  out: "Can't make it",
};

/** Column headings for the tally. */
export const SHARE_POLL_TALLY_LABEL: Record<SharePollChoice, string> = {
  in: "In",
  maybe: "Maybe",
  out: "Out",
};

/** What the visitor sees once they have a vote on record. */
export const SHARE_POLL_CONFIRMATION: Record<SharePollChoice, string> = {
  in: "You're in.",
  maybe: "You're a maybe.",
  out: "You're out this time.",
};

/**
 * Where the vote form is:
 *   closed   the poll has expired; the tally shows, the buttons are disabled
 *   new      this browser has not voted; name field and three buttons
 *   voted    this browser has a vote on record (this visit or an earlier one);
 *            the current choice is marked and can be changed
 */
export type SharePollVoteState = "closed" | "new" | "voted";

export function sharePollVoteState(poll: Pick<SharePoll, "isExpired" | "myChoice">): SharePollVoteState {
  if (poll.isExpired) return "closed";
  return poll.myChoice ? "voted" : "new";
}

/**
 * The sign-up link shows only to a signed-out visitor who has voted. Never
 * before the vote: the poll is the reason they came, and asking first is the
 * kind of interruption that makes people close the tab.
 */
export function showSharePollSignup(
  poll: Pick<SharePoll, "myChoice">,
  isAuthenticated: boolean,
): boolean {
  return !isAuthenticated && poll.myChoice != null;
}

/** Total votes across the three choices. */
export function sharePollTotal(poll: Pick<SharePoll, "counts">): number {
  return poll.counts.in + poll.counts.maybe + poll.counts.out;
}

/**
 * The names under a tally column. The RPC returns at most 50 per choice, so
 * when the count is higher the rest are summarised rather than dropped
 * silently.
 */
export function sharePollNamesLine(names: readonly string[], count: number): string {
  if (count <= 0 || names.length === 0) return "";
  const shown = names.join(", ");
  const rest = count - names.length;
  return rest > 0 ? `${shown} and ${rest} more` : shown;
}

/** Where the sign-up link sends a voter, coming back to the poll afterwards. */
export function sharePollSignupHref(code: string): string {
  return `/auth?mode=signup&redirect=${encodeURIComponent(sharePollPath(code))}`;
}

/** Toast copy for a failed create, by SharePollError kind. */
export function askWhosInErrorMessage(error: unknown): string {
  const kind = error instanceof SharePollError ? error.kind : "unknown";
  switch (kind) {
    case "auth":
      return "Sign in to ask who's in.";
    case "rate_limited":
      return "You've started a lot of polls today. Try again tomorrow.";
    case "invalid":
      return "This can't take a poll.";
    case "unavailable":
      return "Polls aren't available yet.";
    default:
      return "Couldn't start the poll. Try again.";
  }
}

/**
 * The plan a trip poll is about, as get_share_poll_trip (migration
 * 20261220000060) returns it. stops lists at most six linked stops by public
 * name; stopCount counts every stop, custom ones included. shareCode is set
 * only when the owner published the plan, so the page can link to it.
 */
export interface SharePollTrip {
  title: string;
  startDate: string;
  endDate: string;
  stopCount: number;
  dayCount: number;
  stops: { dayNumber: number; name: string }[];
  shareCode: string | null;
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

/** jsonb from the RPC; anything without a title and dates reads as no summary. */
export function parseSharePollTrip(raw: unknown): SharePollTrip | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const title = text(r.title);
  const startDate = text(r.start_date);
  const endDate = text(r.end_date);
  if (!title || !startDate || !endDate) return null;
  const stops = (Array.isArray(r.stops) ? r.stops : [])
    .filter((s): s is Record<string, unknown> => !!s && typeof s === "object")
    .map((s) => ({ dayNumber: count(s.day_number) || 1, name: text(s.name) }))
    .filter((s): s is { dayNumber: number; name: string } => s.name !== null);
  return {
    title,
    startDate,
    endDate,
    stopCount: Math.max(count(r.stop_count), stops.length),
    dayCount: count(r.day_count),
    stops,
    shareCode: text(r.share_code),
  };
}

/** "5 stops over 2 days", "1 stop", or null for an empty plan. */
export function sharePollTripStopsLine(trip: Pick<SharePollTrip, "stopCount" | "dayCount">): string | null {
  if (trip.stopCount === 0) return null;
  const stops = trip.stopCount === 1 ? "1 stop" : `${trip.stopCount} stops`;
  return trip.dayCount > 1 ? `${stops} over ${trip.dayCount} days` : stops;
}
