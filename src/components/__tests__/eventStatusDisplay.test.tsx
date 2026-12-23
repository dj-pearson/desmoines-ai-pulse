/**
 * A cancelled or postponed event says so on the card and keeps its detail page
 * (WEB-BE-082), before and after events.event_status exists.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { Event } from "@/lib/types";

const MISSING = { code: "42703", message: "column events.event_status does not exist" };
let columnExists = true;
let calledOff: { id: string; event_status: string }[] = [];
let detailRow: Record<string, unknown> | null = null;
const selects: string[] = [];

vi.mock("@/integrations/supabase/client", () => {
  const from = () => {
    let columns = "";
    const answer = (data: unknown) =>
      !columnExists && columns.includes("event_status") ? { data: null, error: MISSING } : { data, error: null };
    const chain: Record<string, unknown> = {};
    for (const m of ["neq", "is", "not", "eq", "gte", "lt", "or", "order", "limit", "filter"]) chain[m] = () => chain;
    chain.select = (c: string) => {
      columns = c;
      selects.push(c);
      return chain;
    };
    chain.maybeSingle = () => Promise.resolve(answer(detailRow));
    chain.then = (resolve: (v: unknown) => unknown) =>
      Promise.resolve(answer(columns === "id, event_status" ? calledOff : [])).then(resolve);
    return chain;
  };
  return { supabase: { from } };
});
vi.mock("@/hooks/useEventSocial", () => ({ useEventSocial: () => ({ liveStats: null, attendees: [] }) }));
vi.mock("@/hooks/useFeedback", () => ({ useTrackInteraction: () => () => {} }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ isAuthenticated: false }) }));
vi.mock("@/hooks/useViewTracking", () => ({ useViewTracking: () => ({ trackView: () => {} }) }));
vi.mock("@/hooks/useSponsoredImpression", () => ({ useSponsoredImpression: () => {} }));
vi.mock("@/components/FavoriteButton", () => ({ FavoriteButton: () => null }));
vi.mock("@/components/AddToCalendarButton", () => ({ AddToCalendarButton: () => null }));
vi.mock("@/components/ShareDialog", () => ({ default: () => null }));

const { default: EventCard } = await import("@/components/EventCard");
const social = await import("@/components/SocialEventCard");
const SocialEventCard = social.SocialEventCard;
const { fetchEventBySlug } = await import("@/hooks/useEventBySlug");
const { eventOutboundLink } = await import("@/lib/eventSchema");

const event = (id: string, title: string): Event => ({
  id,
  title,
  date: "2030-08-02T00:00:00Z",
  location: "Des Moines, IA",
  venue: "Noce",
  category: "Music",
});

function show(Card: typeof SocialEventCard | typeof EventCard, events: Event[]) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        {events.map((e) => (
          <Card key={e.id} event={e} onViewDetails={() => {}} />
        ))}
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  columnExists = true;
  calledOff = [];
  selects.length = 0;
});
afterEach(cleanup);

describe.each([
  ["SocialEventCard", SocialEventCard],
  ["EventCard", EventCard],
])("%s", (_name, Card) => {
  it("labels the event that was called off and no other, from one request", async () => {
    calledOff = [{ id: "a", event_status: "cancelled" }, { id: "b", event_status: "postponed" }];
    show(Card, [event("a", "Jazz Night"), event("b", "Blues Night"), event("c", "Folk Night")]);
    expect(await screen.findAllByText("Cancelled")).toHaveLength(1);
    expect(screen.getAllByText("Postponed")).toHaveLength(1);
    expect(selects).toEqual(["id, event_status"]);
  });

  it("still renders, and reads the title's notice, before the column exists", async () => {
    columnExists = false;
    show(Card, [event("a", "Opera in the Park/CANCELLED"), event("c", "Folk Night")]);
    await waitFor(() => expect(selects).toHaveLength(1));
    expect(screen.getAllByText("Cancelled")).toHaveLength(1);
    expect(screen.getAllByText("Folk Night").length).toBeGreaterThan(0);
  });
});

describe("the detail page's row", () => {
  const ID = "00000000-0000-4000-8000-000000000001";

  it("carries event_status", async () => {
    detailRow = { id: ID, title: "Jazz Night", event_status: "cancelled" };
    const lookup = await fetchEventBySlug(ID);
    expect((lookup?.event as unknown as Event).event_status).toBe("cancelled");
    expect(selects).toHaveLength(1);
  });

  it("drops only the missing column and asks again", async () => {
    columnExists = false;
    detailRow = { id: ID, title: "Jazz Night" };
    const lookup = await fetchEventBySlug(ID);
    expect(lookup?.event.id).toBe(ID);
    expect(selects).toHaveLength(2);
    expect(selects[1]).toContain("affiliate_url");
    expect(selects[1]).not.toContain("event_status");
  });

  it("does not offer tickets to a cancelled show", () => {
    const row = { source_url: "https://www.ticketmaster.com/jazz/1", price: "$25" };
    expect(eventOutboundLink(row)?.sellsTickets).toBe(true);
    expect(eventOutboundLink({ ...row, event_status: "cancelled" })?.sellsTickets).toBe(false);
  });
});
