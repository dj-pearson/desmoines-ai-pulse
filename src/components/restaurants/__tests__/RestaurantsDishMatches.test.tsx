import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: (...args: unknown[]) => rpc(...args) } }));

const { RestaurantsDishMatches } = await import("@/components/restaurants/RestaurantsDishMatches");

const row = (id: string, city: string) => ({
  restaurant_id: id,
  restaurant_data: { id, name: id, slug: id, city, status: "open" },
  item_name: "Pho tai",
  price: "13",
  captured_at: "2026-10-11T18:00:00Z",
  match_count: 1,
});

const show = (area: string) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <RestaurantsDishMatches search="pho" area={area} />
      </MemoryRouter>
    </QueryClientProvider>,
  );

beforeEach(() => {
  rpc.mockReset();
  rpc.mockResolvedValue({ data: [row("Far Noodles", "Des Moines"), row("Ankeny Pho", "Ankeny")], error: null });
});

describe("RestaurantsDishMatches", () => {
  it("asks for a short list when no area is picked", async () => {
    show("");
    expect(await screen.findByText("Far Noodles")).toBeInTheDocument();
    expect(rpc).toHaveBeenCalledWith("search_dishes", { p_query: "pho", p_limit: 40 });
  });

  it("asks for every match when it has to filter by area itself", async () => {
    show("ankeny");
    expect(await screen.findByText("Ankeny Pho")).toBeInTheDocument();
    expect(screen.queryByText("Far Noodles")).not.toBeInTheDocument();
    expect(rpc).toHaveBeenCalledWith("search_dishes", { p_query: "pho", p_limit: 200 });
  });
});
