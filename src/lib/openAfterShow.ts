/**
 * "Open after the show" on event detail: the other half of
 * pickDinnerBeforeShow. Up to MAX_OPEN_AFTER restaurants within PAIR_MAX_MILES
 * of the venue that are open when the event ends, with more than an hour left
 * before they close, nearest first.
 *
 * tests/fixtures/open-after-show-cases.json states the rule and holds the
 * cases, so the iOS and Android ports answer to the same file.
 */
import { formatInTimeZone } from "date-fns-tz";
import { DEFAULT_EVENT_HOURS } from "@/lib/eventTiming";
import { haversineDistance } from "@/lib/geo";
import { isOpenForDinner, type TonightRestaurant } from "@/lib/tonightPairings";
import {
  CENTRAL,
  EVENING_START_HOUR,
  eventStartInstant,
  PAIR_MAX_MILES,
  type TonightEvent,
} from "@/lib/tonightTime";

export const MAX_OPEN_AFTER = 3;

/** Longer than this is a run over several days, with no "after" to plan. */
export const MAX_ONE_NIGHT_HOURS = 12;

const HOUR_MS = 60 * 60 * 1000;

export interface ShowEnd {
  at: Date;
  /** True when the listing gives no end time and DEFAULT_EVENT_HOURS stood in. */
  assumed: boolean;
}

export interface OpenAfterPick {
  restaurant: TonightRestaurant;
  distanceMiles: number;
  /** "11 PM" or "midnight"; null when open around the clock. */
  closesAt: string | null;
}

export interface OpenAfterShow {
  end: ShowEnd;
  picks: OpenAfterPick[];
}

/**
 * When an evening event lets out, or null when there is no such moment: a
 * daytime or untimed event, or a run over several days.
 *
 * An end in the last minute of the Central day is not an end time. It is how
 * the crawler stores an end that came as a date alone (crawlers/event_detail.py).
 */
export function showEnd(event: TonightEvent): ShowEnd | null {
  const start = eventStartInstant(event);
  if (!start || Number(formatInTimeZone(start, CENTRAL, "H")) < EVENING_START_HOUR) return null;
  const assumed: ShowEnd = { at: new Date(start.getTime() + DEFAULT_EVENT_HOURS * HOUR_MS), assumed: true };

  const end = event.end_date ? new Date(event.end_date) : null;
  if (!end || Number.isNaN(end.getTime()) || end.getTime() <= start.getTime()) return assumed;
  if (end.getTime() - start.getTime() > MAX_ONE_NIGHT_HOURS * HOUR_MS) return null;
  if (formatInTimeZone(end, CENTRAL, "HH:mm") === "23:59") return assumed;
  return { at: end, assumed: false };
}

/** Null when the show is over, has no known end, or nothing nearby qualifies. */
export function pickOpenAfterShow(
  event: TonightEvent,
  restaurants: readonly TonightRestaurant[],
  now: Date,
): OpenAfterShow | null {
  const end = showEnd(event);
  const { latitude, longitude } = event;
  if (!end || end.at.getTime() <= now.getTime()) return null;
  if (typeof latitude !== "number" || typeof longitude !== "number") return null;

  const byId = new Map<string, OpenAfterPick>();
  for (const restaurant of restaurants) {
    if (typeof restaurant.latitude !== "number" || typeof restaurant.longitude !== "number") continue;
    const distanceMiles = haversineDistance(
      { latitude, longitude },
      { latitude: restaurant.latitude, longitude: restaurant.longitude },
    );
    if (distanceMiles > PAIR_MAX_MILES) continue;
    // Same bar as dinner: open, hours readable, over an hour until closing.
    const open = isOpenForDinner(restaurant, end.at, now);
    if (open) byId.set(restaurant.id, { restaurant, distanceMiles, closesAt: open.closesAt });
  }
  const picks = [...byId.values()].sort((a, b) => a.distanceMiles - b.distanceMiles).slice(0, MAX_OPEN_AFTER);
  return picks.length > 0 ? { end, picks } : null;
}
