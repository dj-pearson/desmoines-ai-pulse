import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/**
 * WEB-BE-083. "Backfill Events" kept its own substring match, so an event at
 * "Park" was offered Principal Park's address and pin, already ticked. It now
 * asks the matcher the scrapers use. Real hook and dialog; only the client is
 * faked.
 */

const db = vi.hoisted(() => ({
  tables: {} as Record<string, unknown[]>,
  updates: [] as Array<{ id: string; values: unknown }>,
}));

vi.mock("@/integrations/supabase/client", () => {
  const read = (table: string) => {
    const result = Promise.resolve({ data: db.tables[table] ?? [], error: null });
    const chain = Object.assign(result, { select: () => chain, order: () => chain, eq: () => chain, not: () => chain });
    return chain;
  };
  return {
    supabase: {
      from: (table: string) =>
        Object.assign(read(table), {
          update: (values: unknown) => ({
            eq: async (_column: string, id: string) => {
              db.updates.push({ id, values });
              return { error: null };
            },
          }),
        }),
    },
  };
});
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/hooks/useEventsWithoutCoordinates", () => ({
  useEventsWithoutCoordinates: () => ({ data: [], isLoading: false, error: null }),
}));

import VenuesManager from "../VenuesManager";

const venue = (name: string, aliases: string[] | null, address: string, latitude: number, longitude: number) => ({
  id: name, name, aliases, address, city: "Des Moines", state: "IA", zip: "50309", latitude, longitude, is_active: true,
});
const event = (id: string, venueText: string) => ({
  id, title: `Show ${id}`, venue: venueText, location: null, latitude: null, longitude: null,
});

beforeEach(() => {
  db.updates.length = 0;
  db.tables.known_venues = [
    venue("Principal Park", null, "1 Line Dr", 41.58, -93.61),
    venue("Wooly's", ["Wooly's Des Moines"], "504 E Locust St", 41.59, -93.611),
    venue("Hoyt Sherman Place", ["Hoyt Sherman"], "1501 Woodland Ave", 41.589, -93.638),
  ];
});

async function scan() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <VenuesManager />
    </QueryClientProvider>,
  );
  await screen.findByText("Principal Park");
  fireEvent.click(screen.getByText("Backfill Events"));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByText("Scan Events"));
  return dialog;
}

describe("Backfill Events", () => {
  it("offers a venue for a name the scrapers would match, not for one it only contains", async () => {
    db.tables.events = [
      event("park", "Park"),
      event("city", "Des Moines"),
      event("other", "The Great Outdoors Stage at Wooly's Warehouse Annex"),
      event("alias", "hoyt  sherman "),
      event("suffix", "Principal Park, Des Moines"),
    ];
    const dialog = await scan();

    await within(dialog).findByText("Show suffix");
    expect(within(dialog).getAllByText(/^Show /).map((el) => el.textContent)).toEqual(["Show alias", "Show suffix"]);

    fireEvent.click(within(dialog).getByText("Apply to 2 Events"));
    await waitFor(() => expect(db.updates).toHaveLength(2));
    expect(db.updates).toEqual([
      { id: "alias", values: { location: "1501 Woodland Ave, Des Moines, IA 50309", latitude: 41.589, longitude: -93.638 } },
      { id: "suffix", values: { location: "1 Line Dr, Des Moines, IA 50309", latitude: 41.58, longitude: -93.61 } },
    ]);
  });
});
