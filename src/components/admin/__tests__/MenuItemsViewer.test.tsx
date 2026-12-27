import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/**
 * WEB-SEC-101: row-level security refuses a write with no error and no rows.
 * Delete and Restore here said they had worked when nothing had changed.
 */
const h = vi.hoisted(() => ({
  write: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      const call: Record<string, unknown> = { table };
      const q = {
        delete: () => ((call.verb = "delete"), q),
        update: (values: unknown) => ((call.verb = "update"), (call.values = values), q),
        eq: (_: string, id: unknown) => ((call.id = id), q),
        select: (columns: string) => Promise.resolve(h.write({ ...call, columns })),
      };
      return q;
    },
  },
}));
vi.mock("@/lib/toast", () => ({ toast: h.toast }));

import { MenuItemsViewer } from "@/components/admin/MenuItemsViewer";
import type { MenuItemRow, MenuVersion } from "@/hooks/useRestaurantMenu";

const version = (n: number, is_current: boolean): MenuVersion => ({
  id: `menu-${n}`,
  restaurant_id: "r1",
  version: n,
  is_current,
  source_type: "scraped",
  source_url: null,
  captured_at: "2026-10-11T12:00:00Z",
  notes: null,
  created_at: "2026-10-11T12:00:00Z",
});
const item: MenuItemRow = {
  id: "item-1",
  section_name: "Noodles",
  section_sort_order: 0,
  item_name: "Pho tai",
  item_description: null,
  price: "$13",
  price_numeric: 13,
  dietary_tags: [],
  is_popular: false,
  sort_order: 0,
};

const onClose = vi.fn();
function renderViewer() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MenuItemsViewer
        restaurantId="r1"
        restaurantName="A Dong"
        menu={version(2, true)}
        sections={[{ name: "Noodles", items: [item] }]}
        versions={[version(2, true), version(1, false)]}
        onClose={onClose}
      />
    </QueryClientProvider>,
  );
}

const actions: [name: string, run: () => void, call: Record<string, unknown>][] = [
  ["deleting the menu", () => fireEvent.click(screen.getByRole("button", { name: /Delete Menu/ })), { table: "restaurant_menus", verb: "delete", id: "menu-2" }],
  [
    "restoring a version",
    () => {
      fireEvent.click(screen.getByRole("button", { name: /History/ }));
      fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    },
    { table: "restaurant_menus", verb: "update", id: "menu-1", values: { is_current: true } },
  ],
  ["deleting an item", () => fireEvent.click(screen.getByRole("button", { name: "Delete menu item" })), { table: "restaurant_menu_items", verb: "delete", id: "item-1" }],
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("confirm", () => true);
});

describe.each(actions)("%s", (_name, run, call) => {
  it("says it failed when no row changed", async () => {
    h.write.mockReturnValue({ data: [], error: null });
    renderViewer();
    run();
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(expect.stringMatching(/nothing changed/)));
    expect(h.write).toHaveBeenCalledWith({ ...call, columns: "id" });
    expect(h.toast.success).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("says it worked when the row came back", async () => {
    h.write.mockReturnValue({ data: [{ id: call.id }], error: null });
    renderViewer();
    run();
    await waitFor(() => expect(h.toast.success).toHaveBeenCalled());
    expect(h.toast.error).not.toHaveBeenCalled();
  });
});
