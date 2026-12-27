import { describe, expect, it } from "vitest";
import { movedFromLabel } from "@/lib/movedEvent";

/** Sat Jan 10 2026, 7 PM CST, which is already Jan 11 in UTC. */
const NOW_ON = { event_start_utc: "2026-01-11T01:00:00Z", date: "2026-01-11T01:00:00Z" };

describe("movedFromLabel", () => {
  it("names the last day it moved from, on that calendar day in any zone", () => {
    expect(movedFromLabel({ ...NOW_ON, previous_days: ["2026-01-02", "2026-01-09"] })).toBe("Moved from Fri, Jan 9");
  });

  it("adds the year only when it was another year", () => {
    expect(movedFromLabel({ ...NOW_ON, previous_days: ["2025-12-19"] })).toBe("Moved from Fri, Dec 19, 2025");
  });

  it.each([
    ["no column", undefined],
    ["null", null],
    ["an empty list", []],
    ["a value that is not a day", ["soon"]],
    ["an impossible day", ["2026-02-31"]],
    ["the Central day it is on now", ["2026-01-02", "2026-01-10"]],
  ])("says nothing for %s", (_name, previous_days) => {
    expect(movedFromLabel({ ...NOW_ON, previous_days })).toBeNull();
  });

  it("says nothing when the event has no readable date", () => {
    expect(movedFromLabel({ date: null, previous_days: ["2026-01-09"] })).toBeNull();
  });
});
