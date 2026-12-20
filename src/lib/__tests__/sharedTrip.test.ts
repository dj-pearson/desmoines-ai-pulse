import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { formatStopTime, groupStopsByDay, parseSharedTrip, sharedStopHref, type SharedTripStop } from "@/lib/sharedTrip";

// The fixtures use December 2026 dates. Pin the clock so they keep meaning the
// same thing after those days pass (check-fixture-dates).
beforeAll(() => {
  vi.setSystemTime(new Date("2026-12-20T12:00:00Z"));
});
afterAll(() => {
  vi.useRealTimers();
});

function stop(over: Partial<SharedTripStop>): SharedTripStop {
  return {
    day_number: 1,
    order_index: 0,
    item_type: "custom",
    name: "Stop",
    start_time: null,
    end_time: null,
    duration_minutes: null,
    event_id: null,
    event_date: null,
    event_start_utc: null,
    restaurant_id: null,
    restaurant_slug: null,
    attraction_id: null,
    attraction_slug: null,
    ...over,
  };
}

describe("parseSharedTrip", () => {
  it("null, arrays and plans without a title or dates read as not found", () => {
    expect(parseSharedTrip(null)).toBeNull();
    expect(parseSharedTrip([])).toBeNull();
    expect(parseSharedTrip({ title: "x", start_date: "2026-12-20" })).toBeNull();
    expect(parseSharedTrip({ title: "", start_date: "2026-12-20", end_date: "2026-12-20" })).toBeNull();
  });

  it("keeps the public fields and defaults missing items to an empty list", () => {
    const trip = parseSharedTrip({
      share_code: "abc",
      title: "Saturday downtown",
      description: null,
      start_date: "2026-12-20",
      end_date: "2026-12-20",
      user_id: "should-not-survive",
    });
    expect(trip).toEqual({
      share_code: "abc",
      title: "Saturday downtown",
      description: null,
      start_date: "2026-12-20",
      end_date: "2026-12-20",
      items: [],
    });
  });

  it("parses stops and drops non-object entries", () => {
    const trip = parseSharedTrip({
      title: "t",
      start_date: "2026-12-20",
      end_date: "2026-12-21",
      items: [null, "x", { day_number: 2, order_index: 1, item_type: "restaurant", name: "Proof", restaurant_id: "r1", restaurant_slug: "proof" }],
    });
    expect(trip?.items).toHaveLength(1);
    expect(trip?.items[0]).toMatchObject({ day_number: 2, order_index: 1, restaurant_id: "r1", restaurant_slug: "proof" });
  });
});

describe("groupStopsByDay", () => {
  it("groups by day and orders each day by order_index", () => {
    const days = groupStopsByDay([
      stop({ day_number: 2, order_index: 0, name: "c" }),
      stop({ day_number: 1, order_index: 1, name: "b" }),
      stop({ day_number: 1, order_index: 0, name: "a" }),
    ]);
    expect(days.map((d) => [d.day, d.stops.map((s) => s.name)])).toEqual([
      [1, ["a", "b"]],
      [2, ["c"]],
    ]);
  });
});

describe("sharedStopHref", () => {
  it("links a restaurant by its stored slug, else its id", () => {
    expect(sharedStopHref(stop({ restaurant_id: "r1", restaurant_slug: "proofs" }))).toBe("/restaurants/proofs");
    expect(sharedStopHref(stop({ restaurant_id: "r1" }))).toBe("/restaurants/r1");
  });

  it("links an attraction by its stored slug", () => {
    expect(sharedStopHref(stop({ attraction_id: "a1", attraction_slug: "riverview-park-2", name: "Riverview Park" }))).toBe(
      "/attractions/riverview-park-2",
    );
  });

  it("links an event by title plus its Central date", () => {
    const href = sharedStopHref(
      stop({ event_id: "e1", name: "Jazz Night", event_start_utc: "2026-12-21T01:00:00Z", event_date: "2026-12-21T01:00:00Z" }),
    );
    expect(href).toMatch(/^\/events\/jazz-night-2026-12-20/);
  });

  it("a custom stop, or a row the site hides (id nulled by the RPC), has no link", () => {
    expect(sharedStopHref(stop({}))).toBeNull();
    expect(sharedStopHref(stop({ item_type: "restaurant", restaurant_slug: "gone" }))).toBeNull();
  });
});

describe("formatStopTime", () => {
  it("formats a Postgres time as a 12-hour clock", () => {
    expect(formatStopTime("14:30:00")).toBe("2:30 PM");
    expect(formatStopTime("00:05:00")).toBe("12:05 AM");
    expect(formatStopTime("12:00")).toBe("12:00 PM");
  });

  it("anything else is null", () => {
    expect(formatStopTime(null)).toBeNull();
    expect(formatStopTime("soon")).toBeNull();
    expect(formatStopTime("25:00:00")).toBeNull();
  });
});
