import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import cases from "../../../tests/fixtures/restaurant-hours-trust-cases.json";
import { cardStatusLine, holidayHoursSentence, holidayName, hoursTrustLine } from "@/lib/hoursTrust";
import type { RestaurantOpenResult } from "@/lib/restaurantStatus";

const result = (over: Partial<RestaurantOpenResult>): RestaurantOpenResult => ({
  status: "open",
  isOpen: true,
  closingSoon: false,
  closesAt: "10 PM",
  nextOpensAt: null,
  nextOpensInMinutes: null,
  ...over,
});
const CLOSED = result({ status: "closed", isOpen: false, closesAt: null, nextOpensAt: "11 AM", nextOpensInMinutes: 60 });
const NEW_YEAR = new Date("2027-01-01T18:00:00Z");
const ORDINARY = new Date("2026-12-28T18:00:00Z");

// Every call passes its own clock; pinning today proves none falls back to it.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(ORDINARY);
});
afterEach(() => vi.useRealTimers());

describe("holidayName, by Central date", () => {
  it.each(cases.holidays)("$at is $name", ({ at, name }) => {
    expect(holidayName(new Date(at))).toBe(name);
  });
});

describe("hoursTrustLine", () => {
  it.each(cases.trust)("$name", ({ now, hours_json, line }) => {
    expect(hoursTrustLine(hours_json, new Date(now))).toBe(line);
  });
});

describe("a place that reads open on a holiday", () => {
  it("states the usual hours and that the holiday's are not confirmed", () => {
    expect(holidayHoursSentence(result({}), NEW_YEAR)).toBe(
      "Usual hours: open until 10 PM. New Year's Day hours not confirmed, call ahead.",
    );
    expect(holidayHoursSentence(result({ closesAt: null }), NEW_YEAR)).toContain("Usual hours: open 24 hours.");
    expect(cardStatusLine(result({}), NEW_YEAR)).toBe("Holiday hours, call ahead");
  });

  it("says nothing new for a closed place or an ordinary day", () => {
    expect(holidayHoursSentence(CLOSED, NEW_YEAR)).toBeNull();
    expect(holidayHoursSentence(result({}), ORDINARY)).toBeNull();
    expect(holidayHoursSentence(null, NEW_YEAR)).toBeNull();
    expect(cardStatusLine(CLOSED, NEW_YEAR)).toBe("Closed, opens 11 AM");
    expect(cardStatusLine(result({}), ORDINARY)).toBe("Open until 10 PM");
  });
});
