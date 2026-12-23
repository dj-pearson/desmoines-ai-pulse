import { restaurantHref } from "@/lib/dashboardItems";
import { attractionHref } from "@/lib/slugHref";
import { createEventSlugWithCentralTime } from "@/lib/timezone";

/**
 * The public shape of a shared trip plan, as get_shared_trip
 * (migration 20261220000010) returns it, and the pure helpers the
 * /trips/shared/:code page uses. Kept out of the page so the parsing and link
 * rules can be tested without rendering.
 */

export interface SharedTripStop {
  day_number: number;
  order_index: number;
  item_type: string;
  name: string | null;
  start_time: string | null;
  end_time: string | null;
  duration_minutes: number | null;
  /** Null when the event is gone or hidden from the public site. */
  event_id: string | null;
  event_date: string | null;
  event_start_utc: string | null;
  restaurant_id: string | null;
  restaurant_slug: string | null;
  attraction_id: string | null;
  attraction_slug: string | null;
}

export interface SharedTrip {
  share_code: string;
  title: string;
  description: string | null;
  start_date: string;
  end_date: string;
  items: SharedTripStop[];
}

export interface SharedTripDay {
  day: number;
  stops: SharedTripStop[];
}

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * The RPC answers jsonb, so nothing about its shape is checked by the types.
 * Anything that is not a plan with a title and dates reads as "not found"
 * rather than rendering a half-empty page.
 */
export function parseSharedTrip(raw: unknown): SharedTrip | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const title = str(r.title);
  const start = str(r.start_date);
  const end = str(r.end_date);
  if (!title || !start || !end) return null;
  const items = Array.isArray(r.items) ? r.items : [];
  return {
    share_code: str(r.share_code) ?? "",
    title,
    description: str(r.description),
    start_date: start,
    end_date: end,
    items: items
      .filter((i): i is Record<string, unknown> => !!i && typeof i === "object")
      .map((i) => ({
        day_number: num(i.day_number) ?? 1,
        order_index: num(i.order_index) ?? 0,
        item_type: str(i.item_type) ?? "custom",
        name: str(i.name),
        start_time: str(i.start_time),
        end_time: str(i.end_time),
        duration_minutes: num(i.duration_minutes),
        event_id: str(i.event_id),
        event_date: str(i.event_date),
        event_start_utc: str(i.event_start_utc),
        restaurant_id: str(i.restaurant_id),
        restaurant_slug: str(i.restaurant_slug),
        attraction_id: str(i.attraction_id),
        attraction_slug: str(i.attraction_slug),
      })),
  };
}

/** Stops grouped by day, each day in plan order. */
export function groupStopsByDay(items: SharedTripStop[]): SharedTripDay[] {
  const byDay = new Map<number, SharedTripStop[]>();
  for (const item of items) {
    const list = byDay.get(item.day_number) ?? [];
    list.push(item);
    byDay.set(item.day_number, list);
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => a - b)
    .map(([day, stops]) => ({ day, stops: [...stops].sort((a, b) => a.order_index - b.order_index) }));
}

/**
 * The detail page for a stop, built the way each list page builds it, or null
 * for a custom stop or one whose row the public site no longer shows.
 */
export function sharedStopHref(stop: SharedTripStop): string | null {
  if (stop.event_id) {
    return `/events/${createEventSlugWithCentralTime(stop.name ?? "", {
      date: stop.event_date,
      event_start_utc: stop.event_start_utc,
    })}`;
  }
  if (stop.restaurant_id) return restaurantHref({ id: stop.restaurant_id, slug: stop.restaurant_slug });
  if (stop.attraction_id) {
    return attractionHref({ id: stop.attraction_id, slug: stop.attraction_slug, name: stop.name });
  }
  return null;
}

/** "14:30:00" -> "2:30 PM". Null for anything that is not a clock time. */
export function formatStopTime(value: string | null): string | null {
  const m = value?.match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const h = Number(m[1]);
  if (h > 23) return null;
  const suffix = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m[2]} ${suffix}`;
}
