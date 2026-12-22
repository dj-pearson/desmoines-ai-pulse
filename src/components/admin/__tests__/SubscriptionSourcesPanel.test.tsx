import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/**
 * WEB-ADS-042 criterion 3. A null label reads "Not recorded", a failed read
 * never looks like zero subscribers, and long lists still add up.
 */
type RpcResult = { data: unknown; error: { code?: string; message: string } | null };
const rpc = vi.fn<(fn: string, args: Record<string, unknown>) => Promise<RpcResult>>();

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (fn: string, args: Record<string, unknown>) => rpc(fn, args) },
}));

import { SubscriptionSourcesPanel } from "@/components/admin/SubscriptionSourcesPanel";

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SubscriptionSourcesPanel />
    </QueryClientProvider>,
  );
}

const OK = {
  days: 30,
  checkouts: 5,
  active: 2,
  by_feature: [
    { label: "save_searches", checkouts: 3, active: 2 },
    { label: null, checkouts: 2, active: 0 },
  ],
  by_source: [
    { label: null, checkouts: 4, active: 1 },
    { label: "facebook", checkouts: 1, active: 1 },
  ],
};

const EMPTY = { days: 30, checkouts: 0, active: 0, by_feature: [], by_source: [] };
const cells = (row: HTMLElement) => within(row).getAllByRole("cell").map((cell) => cell.textContent);

beforeEach(() => rpc.mockReset());

describe("SubscriptionSourcesPanel", () => {
  it("breaks checkouts down by paywall and by source, and says who is counted", async () => {
    rpc.mockResolvedValue({ data: OK, error: null });
    renderPanel();

    const paywalls = await screen.findByRole("table", { name: "By paywall" });
    expect(within(paywalls).getAllByRole("row").slice(1).map(cells)).toEqual([
      ["Save searches", "3", "2"],
      ["Not recorded", "2", "0"],
    ]);
    const sources = screen.getByRole("table", { name: "By campaign source" });
    expect(within(sources).getAllByRole("row").slice(1).map(cells)).toEqual([
      ["Not recorded", "4", "1"],
      ["facebook", "1", "1"],
    ]);
    expect(screen.getByText(/visitors who accepted analytics cookies, so the two won't match/)).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith("get_subscription_source_breakdown", { p_days: 30 });
  });

  it("names the missing function before the migration is applied, and shows no zero", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "not found" } });
    renderPanel();
    expect((await screen.findByRole("alert")).textContent).toContain("migration 20261222160010");
    expect(screen.queryByText(/Nobody first subscribed/)).toBeNull();
  });

  it("treats a response without counts as a failed read, and a real zero as zero", async () => {
    rpc.mockResolvedValueOnce({ data: { ...EMPTY, by_source: undefined }, error: null });
    renderPanel();
    expect((await screen.findByRole("alert")).textContent).toContain('"by_source" was missing');

    rpc.mockResolvedValue({ data: EMPTY, error: null });
    fireEvent.click(screen.getByRole("button", { name: "90 days" }));
    expect(await screen.findByText("Nobody first subscribed on the website in the last 90 days.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("adds up what it doesn't list", async () => {
    const many = Array.from({ length: 18 }, (_, i) => ({ label: `s${i}`, checkouts: 2, active: 1 }));
    rpc.mockResolvedValue({ data: { ...OK, by_source: many }, error: null });
    renderPanel();
    await waitFor(() => expect(screen.getByText("3 more")).toBeTruthy());
    expect(cells(screen.getByText("3 more").closest("tr")!)).toEqual(["3 more", "6", "3"]);
  });
});
