/**
 * WEB-SHARE-002: /trips/shared/:code reads a shared plan through
 * get_shared_trip and has four states. "Not found" (the RPC answered NULL) and
 * "couldn't load" (the request failed) must stay distinct, so an outage never
 * tells a friend the plan was unshared. Every state is noindex.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const rpc = vi.fn();
const handleError = vi.fn();

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...a: unknown[]) => rpc(...a) },
}));
vi.mock("@/lib/errorHandler", () => ({
  handleError: (...a: unknown[]) => handleError(...a),
}));

import SharedTrip from "@/pages/SharedTrip";

function renderAt(url: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <HelmetProvider>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[url]}>
          <Routes>
            <Route path="/trips/shared/:code" element={<SharedTrip />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </HelmetProvider>,
  );
}

async function robots(): Promise<string | null> {
  let content: string | null = null;
  await waitFor(() => {
    content = document.head.querySelector('meta[name="robots"]')?.getAttribute("content") ?? null;
    expect(content).not.toBeNull();
  });
  return content;
}

const PLAN = {
  share_code: "c0de",
  title: "Saturday in the East Village",
  description: "Coffee, lunch, then the show.",
  start_date: "2026-12-19",
  end_date: "2026-12-19",
  items: [
    { day_number: 1, order_index: 1, item_type: "restaurant", name: "Proof", start_time: "12:00:00", restaurant_id: "r1", restaurant_slug: "proofs" },
    { day_number: 1, order_index: 0, item_type: "custom", name: "Coffee at home", start_time: "09:30:00" },
    { day_number: 1, order_index: 2, item_type: "attraction", name: "Pappajohn Sculpture Park", attraction_id: "a1", attraction_slug: "pappajohn-sculpture-park" },
  ],
};

describe("SharedTrip page (WEB-SHARE-002)", () => {
  beforeEach(() => {
    rpc.mockReset();
    handleError.mockReset();
  });

  it("shows a loading state while the plan is requested", async () => {
    rpc.mockReturnValue(new Promise(() => {}));
    const { container } = renderAt("/trips/shared/c0de");
    expect(container.querySelector('[data-shared-trip="loading"]')).not.toBeNull();
    expect(await robots()).toBe("noindex, nofollow");
  });

  it("found: renders the stops in order with links and the plan-your-own CTA", async () => {
    rpc.mockResolvedValue({ data: PLAN, error: null });
    renderAt("/trips/shared/c0de");

    expect(await screen.findByRole("heading", { level: 1, name: PLAN.title })).toBeInTheDocument();
    expect(rpc).toHaveBeenCalledWith("get_shared_trip", { p_share_code: "c0de" });

    const items = screen.getAllByRole("listitem").map((li) => li.textContent ?? "");
    expect(items[0]).toContain("Coffee at home");
    expect(items[1]).toContain("Proof");
    expect(items[2]).toContain("Pappajohn Sculpture Park");

    expect(screen.getByRole("link", { name: "Proof" })).toHaveAttribute("href", "/restaurants/proofs");
    expect(screen.getByRole("link", { name: "Pappajohn Sculpture Park" })).toHaveAttribute(
      "href",
      "/attractions/pappajohn-sculpture-park",
    );
    // A custom stop has no page to link to; counter-check it still renders.
    expect(screen.queryByRole("link", { name: "Coffee at home" })).toBeNull();
    expect(screen.getByText("Coffee at home")).toBeInTheDocument();
    expect(screen.getByText("9:30 AM")).toBeInTheDocument();

    expect(screen.getByRole("link", { name: "Plan your own day" })).toHaveAttribute("href", "/trip-planner");
    // WEB-SHARE-004: a found plan offers "Copy this plan".
    expect(screen.getByRole("button", { name: "Copy this plan" })).toBeInTheDocument();
    expect(await robots()).toBe("noindex, nofollow");
    expect(handleError).not.toHaveBeenCalled();
  });

  it("not found: an unknown or unshared code (RPC answers null) links to the planner", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    const { container } = renderAt("/trips/shared/nope");

    expect(await screen.findByRole("heading", { level: 1, name: "This plan isn't available" })).toBeInTheDocument();
    expect(container.querySelector('[data-shared-trip="not-found"]')).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Copy this plan" })).toBeNull();
    expect(screen.getByRole("link", { name: "Plan your own day" })).toHaveAttribute("href", "/trip-planner");
    expect(await robots()).toBe("noindex, nofollow");
    expect(handleError).not.toHaveBeenCalled();
  });

  it("a failed request is an error state, not a not-found, and is reported", async () => {
    const error = { message: "Could not find the function", code: "PGRST202" };
    rpc.mockResolvedValue({ data: null, error });
    renderAt("/trips/shared/c0de");

    // useSharedTrip retries once (about a second) before giving up.
    expect(
      await screen.findByRole("heading", { level: 1, name: "We couldn't load this plan" }, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("This plan isn't available")).toBeNull();
    expect(handleError).toHaveBeenCalledWith(error, { component: "SharedTrip", action: "fetchSharedTrip" });
  });
});
