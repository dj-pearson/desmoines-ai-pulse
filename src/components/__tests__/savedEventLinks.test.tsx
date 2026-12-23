/**
 * WEB-FEAT-105: a saved event follows the event page's link rule. The fake
 * answers like PostgREST, with only the selected columns, because the bug was
 * a projection that never asked for affiliate_url or source_url_broken.
 */
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ row: {} as Record<string, unknown> }));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      select: (columns: string) => {
        const wanted = columns.split(",").map((c) => c.trim());
        const data = [Object.fromEntries(wanted.map((c) => [c, db.row[c] ?? null]))];
        return { in: () => ({ order: () => Promise.resolve({ data, error: null }) }) };
      },
    }),
  },
}));
vi.mock("@/hooks/useFavoritedRows", () => ({ useFavoritedRows: () => ({ data: [], isLoading: false }) }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
vi.mock("@/hooks/useFavorites", () => ({
  useFavorites: () => ({ favoritedEvents: ["e1"], toggleFavorite: () => {} }),
}));

import { FavoritesView } from "@/components/FavoritesView";

const PAGE = "https://www.ticketmaster.com/event/1";
const TAGGED = `https://ticketmaster.evyy.net/c/1/2/3?u=${encodeURIComponent(PAGE)}`;
const source = () => screen.queryByRole("link", { name: /source website/ });

async function show(row: Record<string, unknown>) {
  db.row = { id: "e1", title: "Some Show", price: "$25", source_url: PAGE, ...row };
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <FavoritesView />
    </QueryClientProvider>,
  );
  await screen.findByText("Some Show");
}

beforeEach(() => {
  db.row = {};
});

it("opens the affiliate link, disclosed, when the event has one", async () => {
  await show({ affiliate_url: TAGGED });
  expect(source()).toHaveAttribute("href", TAGGED);
  expect(screen.getByText("Affiliate link")).toBeInTheDocument();
});

it("shows no link when the checker flagged it broken", async () => {
  await show({ source_url_broken: true });
  expect(source()).toBeNull();
});

it("counter-check: an ordinary saved event keeps its plain link", async () => {
  await show({ source_url_broken: false });
  expect(source()).toHaveAttribute("href", PAGE);
  expect(screen.queryByText("Affiliate link")).toBeNull();
});
