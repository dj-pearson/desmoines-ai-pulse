import { describe, expect, it } from "vitest";
import { groupStopsByDay, parseSharedTrip, sharedStopHref } from "@/lib/sharedTrip";
import { FIXTURE_SHARED_TRIP_CODE, fixtureSharedTrip } from "../../../tests/support/fixtureBackend";

/**
 * The smoke spec tests/shared-trip.spec.ts reads /trips/shared/:code from the
 * fixture backend's get_shared_trip answer (WEB-SHARE-011). If that fixture
 * drifts from what parseSharedTrip accepts, the page shows not-found and the
 * spec fails for a reason that has nothing to do with the page. This pins the
 * fixture to the parser the page uses.
 */
describe("fixtureBackend get_shared_trip answer", () => {
  it("parses as a found plan with every stop", () => {
    const raw = fixtureSharedTrip();
    const trip = parseSharedTrip(raw);
    expect(trip).not.toBeNull();
    expect(trip?.share_code).toBe(FIXTURE_SHARED_TRIP_CODE);
    expect(trip?.items.map((i) => i.name)).toEqual(raw.items.map((i) => i.name));
    expect(groupStopsByDay(trip!.items)).toHaveLength(1);
  });

  it("links the event, restaurant and attraction stops and leaves the custom stop plain", () => {
    const trip = parseSharedTrip(fixtureSharedTrip())!;
    const hrefs = trip.items.map((i) => [i.item_type, sharedStopHref(i)]);
    expect(hrefs).toEqual([
      ["attraction", "/attractions/fixture-attraction-0"],
      ["restaurant", "/restaurants/fixture-restaurant-1"],
      ["custom", null],
      ["event", expect.stringMatching(/^\/events\/.+/)],
    ]);
  });

  it("is a single object, not a row array (the RPC returns jsonb)", () => {
    expect(Array.isArray(fixtureSharedTrip())).toBe(false);
    // Counter-check: the same plan wrapped as rows would read as not found.
    expect(parseSharedTrip([fixtureSharedTrip()])).toBeNull();
  });
});
