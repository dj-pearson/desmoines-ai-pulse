import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { DINNER_LEAD_MINUTES, MAX_DINNER_BEFORE_SHOW, PAIR_MAX_MILES } from "@/lib/tonightPairings";
import { SERIES_LIMIT } from "@/hooks/useRelatedEvents";

/**
 * iOS event detail ports "Dinner before the show" and "Other dates". Swift
 * can't import these numbers, so this reads them from the source; a rename
 * finds nothing and fails.
 */
function swiftNumber(file: string, name: string): number {
  const src = readFileSync(`ios/DesMoinesInsider/${file}`, "utf8");
  const m = src.match(new RegExp(`static let ${name} = ([\\d.]+)\\b`));
  expect(m, `${name} not found in ${file}`).not.toBeNull();
  return Number(m![1]);
}

describe("iOS event planning matches the web", () => {
  it("suggests dinner by the same distance, lead time and count", () => {
    const file = "Models/DinnerBeforeShow.swift";
    expect(swiftNumber(file, "maxMiles")).toBe(PAIR_MAX_MILES);
    expect(swiftNumber(file, "leadMinutes")).toBe(DINNER_LEAD_MINUTES);
    expect(swiftNumber(file, "maxPicks")).toBe(MAX_DINNER_BEFORE_SHOW);
  });

  it("lists as many other dates", () => {
    expect(swiftNumber("Services/EventsService.swift", "otherDatesLimit")).toBe(SERIES_LIMIT);
  });
});
