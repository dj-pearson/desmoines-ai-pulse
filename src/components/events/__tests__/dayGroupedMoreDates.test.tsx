import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { DayGroupedList } from "../DayGroupedList";
import type { HubEvent } from "../eventsHubQuery";

const row = (id: string, title: string) =>
  ({ id, title, date: "2026-10-08T00:00:00Z", event_start_utc: "2026-10-08T00:00:00Z", venue: "The Hall" }) as HubEvent;

function show(laterDays?: ReadonlyMap<string, string[]>) {
  render(
    <MemoryRouter>
      <DayGroupedList
        events={[row("a", "Trivia Night"), row("b", "Opera")]}
        grouped
        now={new Date("2026-10-07T17:00:00Z")}
        renderEvent={(event) => <article key={event.id}>{event.title}</article>}
        laterDays={laterDays}
      />
    </MemoryRouter>
  );
}

describe("the other dates of a folded event", () => {
  it("are one link to that event, named for it, under its card only", () => {
    show(new Map([["a", ["2026-10-14", "2026-10-21"]]]));
    const link = screen.getByRole("link", { name: "+2 more dates: Oct 14, Oct 21 for Trivia Night" });
    expect(link).toHaveAttribute("href", "/events/trivia-night-2026-10-07");
    expect(link.className).toContain("min-h-11");
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });

  it("are absent when nothing was folded", () => {
    show();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByText("Opera")).toBeInTheDocument();
  });
});
