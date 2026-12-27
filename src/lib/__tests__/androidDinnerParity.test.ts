import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { MAX_DINNER_BEFORE_SHOW } from "@/lib/tonightPairings";
import { DINNER_LEAD_MINUTES, EVENING_START_HOUR, PAIR_MAX_MILES } from "@/lib/tonightTime";

/**
 * "Dinner before the show" in the Android app is a port of pickDinnerBeforeShow.
 * A different radius or lead time would suggest different restaurants for one
 * event on the site and in the app.
 */
const src = readFileSync("android/app/src/main/java/com/desmoines/aipulse/util/DinnerBeforeShow.kt", "utf8");

const constant = (name: string) => Number(src.match(new RegExp(`const val ${name} = ([0-9.]+)L?\\n`))?.[1]);

describe("Android dinner before the show matches the web", () => {
  it("uses the same radius, lead time, evening hour and count", () => {
    expect(constant("PAIR_MAX_MILES")).toBe(PAIR_MAX_MILES);
    expect(constant("DINNER_LEAD_MINUTES")).toBe(DINNER_LEAD_MINUTES);
    expect(constant("EVENING_START_HOUR")).toBe(EVENING_START_HOUR);
    expect(constant("MAX_PICKS")).toBe(MAX_DINNER_BEFORE_SHOW);
  });
});
