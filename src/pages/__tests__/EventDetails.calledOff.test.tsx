import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

/**
 * A cancelled or postponed event's page offered a calendar file, a reminder
 * that never arrives, hotels and check-in. Only what still makes sense stays:
 * save, share, directions and where it was listed.
 */

const h = vi.hoisted(() => ({ event: {} as Record<string, unknown>, dinner: vi.fn() }));
const stub = vi.hoisted(() => (name: string) => () => <div data-stub={name}>{name}</div>);

vi.mock("@/hooks/useEventBySlug", () => ({
  useEventBySlug: () => ({ event: h.event, archived: false, isLoading: false, error: null, refetch: vi.fn(), isFetching: false }),
}));
vi.mock("@/hooks/useVenues", () => ({ useVenueMatchRows: () => ({ data: [] }) }));
vi.mock("@/hooks/useRelatedEvents", () => ({
  useRelatedEvents: () => ({ events: [] }),
  useEventSeries: () => ({ events: [] }),
  useSameNightNearby: (event: unknown) => ({
    events: event ? [{ item: { id: "n1", title: "Open Mic", date: "2026-01-11T01:00:00Z", venue: "Next Door" }, miles: 0.2 }] : [],
  }),
}));
vi.mock("@/hooks/useDinnerBeforeShow", () => ({
  useDinnerBeforeShow: (event: unknown) => {
    h.dinner(event);
    return {
      picks: event ? [{ dinnerAt: new Date("2026-01-10T23:30:00Z") }] : [],
      after: event ? { end: { at: new Date("2026-01-11T04:00:00Z"), assumed: true }, picks: [] } : null,
    };
  },
}));
vi.mock("@/hooks/useContentTracking", () => ({ useContentTracking: () => ({ trackShare: vi.fn(), trackClick: vi.fn() }) }));
vi.mock("@/hooks/useRecentlyViewedFeed", () => ({ useRecordRecentView: () => {} }));
vi.mock("@/hooks/useSiteFooter", () => ({ useSiteFooter: () => {} }));
vi.mock("@/components/EnhancedEventSEO", () => ({ default: () => null }));
vi.mock("@/components/schema/BreadcrumbListSchema", () => ({ BreadcrumbListSchema: () => null }));
vi.mock("@/components/RouteCanonical", () => ({ RouteCanonical: () => null }));
vi.mock("@/components/ui/breadcrumbs", () => ({ Breadcrumbs: () => null }));
vi.mock("@/components/LazyLocationMap", () => ({ LazyLocationMap: () => null }));
vi.mock("@/components/SharePrompt", () => ({ SharePrompt: () => null }));
vi.mock("@/components/ShareCountNote", () => ({ ShareCountNote: () => null }));
vi.mock("@/components/AddToCalendarButton", () => ({ AddToCalendarButton: stub("Add to Calendar menu") }));
vi.mock("@/components/AskWhosInButton", () => ({ AskWhosInButton: stub("Who's in") }));
vi.mock("@/components/FavoriteButton", () => ({ FavoriteButton: stub("Save") }));
vi.mock("@/components/ShareDialog", () => ({ default: stub("Share") }));
vi.mock("@/components/EventHotelCallout", () => ({ default: stub("Hotels") }));
vi.mock("@/components/NearbyContent", () => ({ DinnerBeforeShow: stub("Dinner before"), OpenAfterShow: stub("Open after"), NearbyContent: () => null }));
vi.mock("@/components/DeferredWidget", () => ({ DeferredWidget: ({ label }: { label: string }) => <div>{label}</div> }));
vi.mock("@/components/LazySection", () => ({ LazySection: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

import EventDetails from "@/pages/EventDetails";

/** Sat Jan 10, 7 PM CST: a weekend evening, so hotels and dinner both apply. */
const EVENT = {
  id: "e1",
  title: "Jazz Night",
  date: "2026-01-11T01:00:00Z",
  event_start_utc: "2026-01-11T01:00:00Z",
  category: "Music",
  venue: "Fixture Hall",
  location: "Des Moines, IA",
  city: "Des Moines",
  latitude: 41.58,
  longitude: -93.62,
  price: "$25",
  source_url: "https://www.ticketmaster.com/event/1",
  previous_days: ["2026-01-02", "2026-01-09"],
};

const FOR_GOING = [
  "Add to Calendar menu",
  "Add to Calendar", // the sticky bar's
  "Who's in",
  "Event check-in",
  "Event reminders",
  "Hotels",
  "Dinner before",
  "Open after",
];

function show(over: Record<string, unknown> = {}) {
  h.event = { ...EVENT, ...over };
  render(
    <MemoryRouter initialEntries={["/events/jazz-night-2026-01-10"]}>
      <Routes>
        <Route path="/events/:slug" element={<EventDetails />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-01-10T18:00:00Z"), toFake: ["Date"] });
  h.dinner.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("an event that is on", () => {
  it.each([[null], ["scheduled"]])("with status %s keeps every block, and says where it moved from", (event_status) => {
    show({ event_status });
    for (const text of FOR_GOING) expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.getAllByText("Get tickets").length).toBeGreaterThan(0);
    expect(screen.queryByText("Check the listing")).not.toBeInTheDocument();
    expect(screen.getByText("Moved from Fri, Jan 9")).toBeInTheDocument();
  });
});

describe("an event that is called off", () => {
  it.each([
    ["cancelled", { event_status: "cancelled" }, "Cancelled"],
    ["postponed", { event_status: "postponed" }, "Postponed"],
  ])("%s offers nothing for going", (_name, over, badge) => {
    show(over);
    expect(screen.getByText(badge)).toBeInTheDocument();
    for (const text of FOR_GOING) expect(screen.queryByText(text)).not.toBeInTheDocument();
    expect(screen.queryByText("Get tickets")).not.toBeInTheDocument();
    expect(screen.queryByText(/Moved from/)).not.toBeInTheDocument();
    expect(h.dinner).toHaveBeenCalledWith(null);

    // What still helps stays.
    expect(screen.getByText("Save")).toBeInTheDocument();
    expect(screen.getByText("Share")).toBeInTheDocument();
    expect(screen.getByText("Directions")).toBeInTheDocument();
    expect(screen.getByText("Also that night nearby")).toBeInTheDocument();
    const listing = screen.getByRole("link", { name: /Check the listing/ });
    expect(listing.getAttribute("href")).toContain("ticketmaster.com");
  });

  it("counts a notice that is only in the title", () => {
    h.event = { ...EVENT, title: "CANCELLED: Jazz Night" };
    render(
      <MemoryRouter initialEntries={["/events/cancelled-jazz-night-2026-01-10"]}>
        <Routes>
          <Route path="/events/:slug" element={<EventDetails />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText("Cancelled")).toBeInTheDocument();
    expect(screen.queryByText("Event reminders")).not.toBeInTheDocument();
  });
});
