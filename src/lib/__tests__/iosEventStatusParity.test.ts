import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import cases from "../../../supabase/functions/_shared/eventStatusCases.json";
import { eventStatusNotice } from "@/lib/eventStatus";

/**
 * The iOS app has its own copy of the cancelled/postponed title rule
 * (Models/EventStatus.swift). Swift cannot read the shared JSON from a unit
 * test bundle, so EventStatusTests.swift lists the cases by hand; this fails
 * when a case is added to the JSON and not to the Swift test.
 */

const SWIFT_TEST = "ios/DesMoinesInsiderTests/EventStatusTests.swift";
const SWIFT_MODEL = "ios/DesMoinesInsider/Models/EventStatus.swift";

function swiftTitleCases() {
  const src = readFileSync(SWIFT_TEST, "utf8");
  const block = src.match(/titleCases: \[[^\]]*\] = \[([\s\S]*?)\n {4}\]/);
  expect(block, `titleCases not found in ${SWIFT_TEST}`).not.toBeNull();
  return [...block![1].matchAll(/^\s*\("(.*?)", (nil|\.\w+), "(.*?)"\),$/gm)].map((m) => ({
    title: m[1],
    status: m[2] === "nil" ? null : m[2].slice(1),
    plain: m[3],
  }));
}

describe("iOS event status matches the shared rule", () => {
  it("EventStatusTests.swift holds every title case with the same answer", () => {
    const wanted = cases.titles.map(({ title, status, plain }) => ({ title, status, plain }));
    expect(swiftTitleCases()).toEqual(wanted);
  });

  it("the detail screen uses the web's sentences", () => {
    const src = readFileSync(SWIFT_MODEL, "utf8");
    expect(src).toContain(`"${eventStatusNotice("cancelled")}"`);
    expect(src).toContain(`"${eventStatusNotice("postponed")}"`);
  });
});
