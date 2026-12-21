import { describe, expect, it, vi } from "vitest";
import {
  isShareCode,
  SHARED_TRIP_CARD_CACHE_CONTROL,
  sharedTripBadge,
  sharedTripCardFrom,
  sharedTripDescription,
  sharedTripTitle,
  stopCountLabel,
} from "../../../supabase/functions/_shared/sharedTripCard.ts";

const ITEMS = [
  { name: "Dinner", order_index: 1, day_number: 2 },
  { name: "Zoo", order_index: 2, day_number: 1 },
  { name: "Coffee", order_index: 1, day_number: 1 },
  { custom_title: "Walk the bridge", order_index: 3, day_number: 1 },
];

describe("sharedTripCardFrom", () => {
  it("reads a json object and orders stops by day then order", () => {
    const card = sharedTripCardFrom({ title: "Saturday", items: ITEMS });
    expect(card).toEqual({ title: "Saturday", stopCount: 4, stops: ["Coffee", "Zoo", "Walk the bridge"] });
  });

  it("reads a one-row array, a { trip, items } pair and a named-column row", () => {
    const expected = { title: "T", stopCount: 1, stops: ["A"] };
    expect(sharedTripCardFrom([{ title: "T", items: [{ name: "A" }] }])).toEqual(expected);
    expect(sharedTripCardFrom({ trip: { title: "T" }, items: [{ title: "A" }] })).toEqual(expected);
    expect(sharedTripCardFrom([{ get_shared_trip: { title: "T", items: [{ name: "A" }] } }])).toEqual(expected);
  });

  it("is null for no plan: null, empty array, missing title, junk", () => {
    expect(sharedTripCardFrom(null)).toBeNull();
    expect(sharedTripCardFrom([])).toBeNull();
    expect(sharedTripCardFrom({ items: [{ name: "A" }] })).toBeNull();
    expect(sharedTripCardFrom("nope")).toBeNull();
    expect(sharedTripCardFrom([{ title: "a" }, { title: "b" }])).toBeNull();
  });

  it("counts unnamed stops but does not print them", () => {
    const card = sharedTripCardFrom({ title: "T", items: [{ item_type: "break" }, { name: "Zoo" }] });
    expect(card).toEqual({ title: "T", stopCount: 2, stops: ["Zoo"] });
  });

  it("a plan with no items is 0 stops", () => {
    const card = sharedTripCardFrom({ title: "T" });
    expect(card?.stopCount).toBe(0);
    expect(sharedTripBadge(card!)).toBe("0 stops");
  });
});

describe("copy", () => {
  it("pluralises the stop count", () => {
    expect(stopCountLabel(1)).toBe("1 stop");
    expect(stopCountLabel(3)).toBe("3 stops");
  });

  it("describes the stops and says when some were left off", () => {
    const card = sharedTripCardFrom({ title: "Saturday", items: ITEMS })!;
    expect(sharedTripDescription(card)).toBe(
      "4 stops: Coffee, Zoo, Walk the bridge and more. A Des Moines plan shared on Des Moines Insider.",
    );
    const short = sharedTripCardFrom({ title: "S", items: [{ name: "Zoo" }] })!;
    expect(sharedTripDescription(short)).not.toContain("and more");
    expect(sharedTripTitle(card)).toBe("Saturday | Des Moines Insider");
  });

  it("keeps the description to 200 characters", () => {
    const long = "x".repeat(150);
    const card = sharedTripCardFrom({ title: "T", items: [{ name: long }, { name: long }, { name: long }] })!;
    expect(sharedTripDescription(card).length).toBeLessThanOrEqual(202);
  });
});

describe("isShareCode", () => {
  it("accepts generated codes and refuses markup or paths", () => {
    expect(isShareCode("AB12CD34")).toBe(true);
    expect(isShareCode("<x>")).toBe(false);
    expect(isShareCode("a/b")).toBe(false);
    expect(isShareCode("")).toBe(false);
    expect(isShareCode(undefined)).toBe(false);
  });
});

describe("trip card caching", () => {
  it("is an hour or less", () => {
    const maxAge = Number(/max-age=(\d+)/.exec(SHARED_TRIP_CARD_CACHE_CONTROL)?.[1]);
    expect(maxAge).toBeGreaterThan(0);
    expect(maxAge).toBeLessThanOrEqual(3600);
    expect(SHARED_TRIP_CARD_CACHE_CONTROL).not.toContain("immutable");
  });
});

describe("ogImageUrl('trip')", () => {
  it("points at the og-image trip path with the share code", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://proj.supabase.co");
    vi.resetModules();
    const { ogImageUrl } = await import("../ogImage");
    expect(ogImageUrl("trip", "AB12CD34")).toBe("https://proj.supabase.co/functions/v1/og-image/trip/AB12CD34");
    expect(ogImageUrl("event", "11111111-1111-1111-1111-111111111111")).toBe(
      "https://proj.supabase.co/functions/v1/og-image/event/11111111-1111-1111-1111-111111111111",
    );
    vi.unstubAllEnvs();
  });
});
