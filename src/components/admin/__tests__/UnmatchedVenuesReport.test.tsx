import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

const query = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("@/hooks/useEventsWithoutCoordinates", () => ({
  useEventsWithoutCoordinates: () => query.current,
}));

import type { KnownVenue } from "@/hooks/useKnownVenues";
import { UnmatchedVenuesReport } from "../UnmatchedVenuesReport";

const venues = [{ name: "Blank Park Zoo", aliases: ["The Zoo"] }] as KnownVenue[];
const event = (venue: string | null, date: string) => ({ venue, location: "Des Moines, IA", date });

afterEach(cleanup);

describe("UnmatchedVenuesReport", () => {
  it("ranks venue strings, merging spacing and case, and marks the ones already listed", () => {
    query.current = {
      data: [
        event("Blank Park Zoo ", "2099-02-01T18:00:00Z"),
        event("Hilton Coliseum", "2099-01-05T18:00:00Z"),
        event("hilton  coliseum", "2099-01-03T18:00:00Z"),
        event(null, "2099-03-01T18:00:00Z"),
      ],
    };
    render(<UnmatchedVenuesReport venues={venues} />);
    expect(screen.getByText(/4 events at 3 venue names/)).toBeTruthy();

    const rows = screen.getAllByRole("row").slice(1);
    const cells = (i: number) => within(rows[i]).getAllByRole("cell").map((c) => c.textContent);
    expect(cells(0)).toEqual(["Hilton Coliseum", "Des Moines, IA", "2", "Jan 3, 2099", "Not listed"]);
    expect(cells(1)).toEqual([
      "Blank Park Zoo", "Des Moines, IA", "1", "Feb 1, 2099", "Listed, waiting for the nightly run",
    ]);
    expect(cells(2)[0]).toBe("(no venue)");
  });

  it("does not call a failed read a clean list", () => {
    query.current = { data: undefined, error: new Error("timeout") };
    render(<UnmatchedVenuesReport venues={venues} />);
    expect(screen.getByRole("alert").textContent).toMatch(/could not be loaded/);
    expect(screen.queryByText(/every upcoming event has a map pin/i)).toBeNull();
  });

  it("says so when nothing is missing", () => {
    query.current = { data: [], error: null };
    render(<UnmatchedVenuesReport venues={venues} />);
    expect(screen.getByText(/every upcoming event has a map pin/i)).toBeTruthy();
  });
});
