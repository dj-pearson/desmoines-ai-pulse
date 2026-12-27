import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RestaurantStatus } from "@/components/RestaurantStatus";
import { resolveOpenStatus } from "@/lib/restaurantHours";

/** The hours carry their source and date, and don't promise a holiday. */
const HOURS = {
  version: 1,
  source: "google-places",
  fetchedAt: "2026-12-20T18:00:00Z",
  periods: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ open: { day, hour: 11 }, close: { day, hour: 22 } })),
};
const show = (iso: string) => {
  const now = new Date(iso);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  render(<RestaurantStatus hours={null} hoursJson={HOURS} openStatus={resolveOpenStatus(HOURS, null, now)} now={now} />);
};
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("puts the source and date under the hours", () => {
  show("2026-12-28T18:00:00Z");
  const line = screen.getByText("Hours from Google, checked Dec 20, 2026");
  expect(screen.getByRole("table").compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByText("Open until 10 PM CT").className).toContain("emerald");
});

it("on New Year's Day gives the usual hours in the plain colour", () => {
  show("2027-01-01T18:00:00Z");
  const line = screen.getByText("Usual hours: open until 10 PM. New Year's Day hours not confirmed, call ahead.");
  expect(line.className).not.toContain("emerald");
  expect(screen.queryByText("Open until 10 PM CT")).toBeNull();
});

it("a closed place is still closed on a holiday, and its opening later that day is hedged", () => {
  show("2027-01-01T14:00:00Z");
  expect(
    screen.getByText("Usual hours: closed, opens 11 AM. New Year's Day hours not confirmed, call ahead."),
  ).toBeTruthy();
  expect(screen.queryByText("Closed now. Opens 11 AM CT")).toBeNull();
});
