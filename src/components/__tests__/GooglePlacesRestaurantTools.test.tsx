import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

/** WEB-BE-088: "Add" must not publish a place id that already has a listing. */
const h = vi.hoisted(() => ({
  stored: vi.fn(),
  insert: vi.fn(),
  invoke: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      select: () => ({ eq: (_c: string, id: string) => ({ limit: () => h.stored(id) }) }),
      insert: h.insert,
    }),
    functions: { invoke: h.invoke },
  },
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }) }));

import GooglePlacesRestaurantTools from "@/components/GooglePlacesRestaurantTools";

beforeEach(() => {
  vi.clearAllMocks();
  h.insert.mockResolvedValue({ error: null });
  h.invoke.mockResolvedValue({
    data: {
      restaurants: [
        { place_id: "p1", name: "Cafe 1", formatted_address: "1 Main St", business_status: "OPERATIONAL", types: [] },
      ],
    },
    error: null,
  });
});

async function openAdd() {
  render(<GooglePlacesRestaurantTools />);
  fireEvent.click(screen.getByRole("button", { name: /Search New Restaurants/ }));
  return screen.findByRole("button", { name: /^Add/ });
}

describe("Add restaurant (WEB-BE-088)", () => {
  it("adds nothing when the place id is already stored, and says under which name", async () => {
    h.stored.mockResolvedValue({ data: [{ name: "Cafe One" }], error: null });
    const add = await openAdd();
    fireEvent.click(add);
    await waitFor(() => expect(add.isConnected).toBe(false));
    expect(h.stored).toHaveBeenCalledWith("p1");
    expect(h.insert).not.toHaveBeenCalled();
    expect(h.toast).toHaveBeenLastCalledWith(
      expect.objectContaining({ description: "1 Main St is stored as Cafe One. Nothing was added." }),
    );
  });

  it("adds nothing when the check itself fails", async () => {
    h.stored.mockResolvedValue({ data: null, error: { message: "timeout" } });
    fireEvent.click(await openAdd());
    await waitFor(() =>
      expect(h.toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Failed to Add Restaurant" })),
    );
    expect(h.insert).not.toHaveBeenCalled();
  });

  it("adds a new place once, even on a double click", async () => {
    h.stored.mockResolvedValue({ data: [], error: null });
    const add = await openAdd();
    fireEvent.click(add);
    fireEvent.click(add);
    await waitFor(() => expect(add.isConnected).toBe(false));
    expect(h.insert).toHaveBeenCalledTimes(1);
    expect(h.insert.mock.calls[0][0]).toMatchObject({ google_place_id: "p1", name: "Cafe 1" });
  });
});
