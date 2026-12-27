import { describe, expect, it } from "vitest";
import fixture from "../../../tests/fixtures/open-after-show-cases.json";
import { DEFAULT_EVENT_HOURS } from "@/lib/eventTiming";
import { MAX_ONE_NIGHT_HOURS, MAX_OPEN_AFTER, pickOpenAfterShow } from "@/lib/openAfterShow";
import { CLOSING_SOON_MINUTES } from "@/lib/restaurantHours";
import type { TonightRestaurant } from "@/lib/tonightPairings";
import { EVENING_START_HOUR, PAIR_MAX_MILES } from "@/lib/tonightTime";

const restaurants = fixture.restaurants.map(({ hours, ...rest }) => ({
  ...rest,
  name: rest.id,
  hours_json: hours ? { version: 1, timeZone: "America/Chicago", periods: hours } : null,
})) as unknown as TonightRestaurant[];

describe("open-after-show-cases.json", () => {
  it("states the numbers the code uses", () => {
    expect(fixture.rule).toEqual({
      maxMiles: PAIR_MAX_MILES,
      maxPicks: MAX_OPEN_AFTER,
      minStartHourCentral: EVENING_START_HOUR,
      assumedHours: DEFAULT_EVENT_HOURS,
      maxOneNightHours: MAX_ONE_NIGHT_HOURS,
      minMinutesUntilClosing: CLOSING_SOON_MINUTES,
      noTimeEndCentral: "23:59",
    });
  });

  it.each(fixture.cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    const { start, end, ...place } = c.event;
    const got = pickOpenAfterShow(
      { id: "e", title: "Show", date: start, event_start_utc: start, end_date: end, ...place },
      restaurants,
      new Date(c.now),
    );
    if (!c.expected) {
      expect(got).toBeNull();
      return;
    }
    expect(got?.end).toEqual({ at: new Date(c.expected.endsAt), assumed: c.expected.assumed });
    expect(got?.picks.map((p) => ({ id: p.restaurant.id, closesAt: p.closesAt }))).toEqual(c.expected.picks);
  });
});
