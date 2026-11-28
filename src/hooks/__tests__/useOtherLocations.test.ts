import { describe, it, expect } from "vitest";
import { toOtherLocations, type OtherLocationRow } from "../useOtherLocations";

const row = (over: Partial<OtherLocationRow>): OtherLocationRow => ({
  id: "x",
  slug: null,
  name: "Texas Roadhouse",
  location: null,
  city: null,
  status: "open",
  business_status: "OPERATIONAL",
  ...over,
});

describe("toOtherLocations", () => {
  it("never lists the page's own row", () => {
    const out = toOtherLocations([row({ id: "here" }), row({ id: "there", location: "B St" })], "here");
    expect(out.map((l) => l.id)).toEqual(["there"]);
  });

  it("puts open locations before closed ones, then sorts by address", () => {
    const out = toOtherLocations(
      [
        row({ id: "c", location: "A Ave", status: "closed" }),
        row({ id: "b", location: "Z St" }),
        row({ id: "a", location: "M St" }),
      ],
      "here",
    );
    expect(out.map((l) => l.id)).toEqual(["a", "b", "c"]);
    expect(out[2].closed).toBe(true);
  });

  it("reads Google's permanent closure as closed too", () => {
    const [l] = toOtherLocations([row({ id: "g", business_status: "CLOSED_PERMANENTLY" })], "here");
    expect(l.closed).toBe(true);
  });

  it("a temporary closure is not shown as permanently closed", () => {
    const [l] = toOtherLocations([row({ id: "t", business_status: "CLOSED_TEMPORARILY" })], "here");
    expect(l.closed).toBe(false);
  });
});
