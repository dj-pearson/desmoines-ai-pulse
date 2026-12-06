import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { resolveOpenStatus, type StoredOpeningHours } from "@/lib/restaurantHours";
import { formatOpenStatusLine } from "@/lib/restaurantStatus";

/**
 * AND-AUDIT-047 AC3: tests/fixtures/restaurant-hours-cases.json is the one set
 * of hours_json rows the Android JUnit reader (RestaurantHoursFixtureTest.kt)
 * also decodes. Running it through the web evaluator here is what makes the
 * fixture's expectations the web's answers rather than whatever the port says:
 * if the Kotlin port and this file disagree, one of the two ports is wrong.
 *
 * Rows with business_status or lifecycle set test the apps' overrides, which
 * resolveOpenStatus does not take, so they are skipped here and counted below.
 */
interface FixtureCase {
  name: string;
  at: string;
  hours_json: unknown;
  business_status: string | null;
  lifecycle: string | null;
  expected: {
    status: string;
    closesAt: string | null;
    nextOpensAt: string | null;
    line: string | null;
  };
}

const fixture = JSON.parse(
  readFileSync(resolve(__dirname, "../../../tests/fixtures/restaurant-hours-cases.json"), "utf8"),
) as { cases: FixtureCase[] };

const hoursOnly = fixture.cases.filter((c) => c.business_status === null && c.lifecycle === null);

describe("restaurant-hours-cases.json against the web evaluator", () => {
  it("covers every status, so a reader that selected nothing cannot pass", () => {
    expect(hoursOnly.length).toBeGreaterThanOrEqual(15);
    const statuses = new Set(hoursOnly.map((c) => c.expected.status));
    expect([...statuses].sort()).toEqual(["closed", "closing-soon", "open", "unknown"]);
  });

  it.each(hoursOnly.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    const result = resolveOpenStatus(c.hours_json as StoredOpeningHours, null, new Date(c.at));
    expect({
      status: result.status,
      closesAt: result.closesAt,
      nextOpensAt: result.nextOpensAt,
      line: formatOpenStatusLine(result),
    }).toEqual(c.expected);
  });
});
