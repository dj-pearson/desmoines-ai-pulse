/**
 * WEB-FEAT-105: the booking-link worklist and the record drawer, against a
 * fake that records the query and the writes.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  filters: [] as unknown[][],
  updates: [] as Array<{ id: unknown; patch: Record<string, unknown> }>,
  refuse: false,
}));

vi.mock("@/integrations/supabase/client", () => {
  const read = (table: string) => {
    const result = () => {
      const rows = table === "restaurants" ? db.rows : [];
      return { data: rows, error: null, count: rows.length };
    };
    const q: Record<string, unknown> = {
      maybeSingle: () => Promise.resolve({ data: db.rows[0] ?? null, error: null }),
      then: (ok: (v: unknown) => unknown) => Promise.resolve(result()).then(ok),
    };
    for (const m of ["eq", "is", "neq", "or", "order", "range", "limit", "in"]) {
      q[m] = (...args: unknown[]) => {
        if (table === "restaurants") db.filters.push([m, ...args]);
        return q;
      };
    }
    return q;
  };
  return {
    supabase: {
      from: (table: string) => ({
        select: () => read(table),
        update: (patch: Record<string, unknown>) => ({
          eq: (_: string, id: unknown) => ({
            select: () => {
              if (db.refuse) return Promise.resolve({ data: [], error: null });
              db.updates.push({ id, patch });
              db.rows = db.rows.filter((r) => r.id !== id);
              return Promise.resolve({ data: [{ id }], error: null });
            },
          }),
        }),
      }),
      rpc: () => Promise.resolve({ data: {}, error: null }),
    },
  };
});
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/admin/RestaurantChangeHistory", () => ({ RestaurantChangeList: () => null }));

import { BookingLinkWorklist } from "@/components/admin/BookingLinkWorklist";
import { RestaurantAdminDrawer } from "@/components/admin/RestaurantAdminDrawer";

const ALBA = { id: "r1", name: "Alba", website: "http://albadsm.com/", google_maps_uri: "https://maps.google.com/?cid=1" };
const OTHER = { id: "r2", name: "Bistro", website: null, google_maps_uri: null };

function show(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

async function typeLink(url: string) {
  const input = await screen.findByLabelText("Booking link for Alba");
  fireEvent.change(input, { target: { value: url } });
  fireEvent.click(screen.getByRole("button", { name: "Save booking link for Alba" }));
}

beforeEach(() => {
  db.rows = [ALBA, OTHER];
  db.filters = [];
  db.updates = [];
  db.refuse = false;
});

describe("BookingLinkWorklist", () => {
  it("asks for reservable, listed, open restaurants with no link, and suggests none", async () => {
    show(<BookingLinkWorklist />);
    expect(await screen.findByLabelText("Booking link for Alba")).toHaveValue("");
    expect(screen.getByText("2 restaurants without a booking link")).toBeInTheDocument();
    expect(db.filters).toEqual(
      expect.arrayContaining([
        ["eq", "reservable", true],
        ["is", "reservation_url", null],
        ["neq", "is_merged", true],
        ["is", "hidden_at", null],
        ["or", expect.stringMatching(/^status\.is\.null,status\.not\.in\.\(closed,/)],
        ["or", expect.stringContaining("CLOSED_TEMPORARILY")],
      ]),
    );
  });

  it("saves the URL with the provider its host names, and the row leaves the list", async () => {
    show(<BookingLinkWorklist />);
    await typeLink("https://www.opentable.com/r/alba");
    await waitFor(() => expect(screen.queryByText("Alba")).toBeNull());
    expect(screen.getByText("Bistro")).toBeInTheDocument();
    expect(db.updates).toEqual([
      { id: "r1", patch: { reservation_url: "https://www.opentable.com/r/alba", reservation_provider: "opentable" } },
    ]);
  });

  it("holds an unknown host until the admin confirms it, and a new URL drops the confirmation", async () => {
    show(<BookingLinkWorklist />);
    await typeLink("https://book.example/alba");
    expect(screen.getByRole("alert")).toHaveTextContent("book.example is not a booking site we know");
    fireEvent.click(screen.getByRole("checkbox"));
    await typeLink("https://other.example/alba");
    expect(db.updates).toEqual([]);

    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Save booking link for Alba" }));
    await waitFor(() => expect(db.updates).toHaveLength(1));
    expect(db.updates[0].patch).toEqual({ reservation_url: "https://other.example/alba", reservation_provider: "direct" });
  });

  it("says so when the database refuses the write without an error", async () => {
    db.refuse = true;
    show(<BookingLinkWorklist />);
    await typeLink("https://resy.com/x");
    expect(await screen.findByRole("alert")).toHaveTextContent("Nothing was saved");
    expect(screen.getByText("Alba")).toBeInTheDocument();
  });
});

describe("RestaurantAdminDrawer reservation link", () => {
  it("uses the same rule: refuses a guess, then saves the pair", async () => {
    db.rows = [{ ...ALBA, status: "open", reservation_url: null }];
    show(<RestaurantAdminDrawer restaurantId="r1" onOpenChange={() => {}} onChanged={() => {}} onEditContent={() => {}} />);
    const drawer = within(await screen.findByRole("dialog"));
    const input = await drawer.findByLabelText("Reservation link");
    const save = drawer.getByRole("button", { name: "Save corrections" });

    fireEvent.change(input, { target: { value: "https://www.yelp.com/biz/alba" } });
    fireEvent.click(save);
    expect(drawer.getByRole("alert")).toHaveTextContent("not a booking page");
    expect(db.updates).toEqual([]);

    fireEvent.change(input, { target: { value: "https://albadsm.com/reserve" } });
    fireEvent.click(save);
    await waitFor(() => expect(db.updates).toHaveLength(1));
    expect(db.updates[0].patch).toEqual({ reservation_url: "https://albadsm.com/reserve", reservation_provider: "direct" });
  });
});
