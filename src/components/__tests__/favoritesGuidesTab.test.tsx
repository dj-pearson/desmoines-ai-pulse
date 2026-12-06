import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ReactNode } from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/**
 * XPLAT-013 AC8. A guide saved on iOS (or on the web article page) is a
 * content_favorites row with content_type 'article'. Before the Guides tab,
 * FavoritesView never asked for that type: the guide showed as a filled Save
 * on its own page and in no web list, and a user whose only save was a guide
 * saw "No Favorites Yet".
 */

const rowsByType: Record<string, Record<string, unknown>[]> = {};
const requested: Array<{ type: string; table: string }> = [];

vi.mock("@/hooks/useFavoritedRows", () => ({
  useFavoritedRows: (type: string, table: string) => {
    requested.push({ type, table });
    return { data: rowsByType[type] ?? [], isLoading: false };
  },
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
vi.mock("@/hooks/useFavorites", () => ({
  useFavorites: () => ({ favoritedEvents: [], toggleFavorite: () => {} }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => ({}) } }));
vi.mock("@/components/ui/SpriteIcon", () => ({ SpriteIcon: () => null }));

import { FavoritesView } from "@/components/FavoritesView";

function wrap(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/** Radix Tabs switch on mousedown, not click. */
function openTab(name: RegExp) {
  const tab = screen.getByRole("tab", { name });
  fireEvent.mouseDown(tab, { button: 0 });
  fireEvent.click(tab);
}

describe("FavoritesView Guides tab", () => {
  beforeEach(() => {
    for (const k of Object.keys(rowsByType)) delete rowsByType[k];
    requested.length = 0;
  });

  it("asks for article favourites from the articles table", () => {
    render(wrap(<FavoritesView />));
    expect(requested).toContainEqual({ type: "article", table: "articles" });
  });

  it("lists a saved guide linked by its slug, even when it is the only save", () => {
    rowsByType.article = [
      {
        id: "a1",
        title: "Best Patios in Des Moines",
        slug: "best-patios-des-moines",
        excerpt: "Where to sit outside.",
        category: "Food & Drink",
      },
    ];
    render(wrap(<FavoritesView />));
    expect(screen.queryByText("No Favorites Yet")).toBeNull();
    openTab(/Guides \(1\)/);
    expect(screen.getByText("Best Patios in Des Moines")).toBeTruthy();
    expect(screen.getByText("Where to sit outside.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Read Guide" }).getAttribute("href")).toBe(
      "/articles/best-patios-des-moines",
    );
  });

  it("still shows the empty state when nothing at all is saved", () => {
    // Counter-assertion: the empty state is reachable, so the test above is
    // proving the guide counts, not that the empty state never renders.
    render(wrap(<FavoritesView />));
    expect(screen.getByText("No Favorites Yet")).toBeTruthy();
  });
});
