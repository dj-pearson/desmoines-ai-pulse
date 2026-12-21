import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/**
 * WEB-SHARE-008: the admin Sharing section. A figure the RPC could not read
 * shows "Unavailable - <reason>", never 0.
 */
type RpcResult = { data: unknown; error: { code?: string; message: string } | null };
const rpc = vi.fn((_fn: string, _args: Record<string, unknown>): Promise<RpcResult> =>
  Promise.resolve({ data: null, error: null }),
);

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (fn: string, args: Record<string, unknown>) => rpc(fn, args) },
}));
vi.mock("@/lib/errorHandler", () => ({ handleError: vi.fn(), ErrorSeverity: { WARNING: "warning" } }));

import { ShareAnalyticsPanel } from "@/components/admin/ShareAnalyticsPanel";

function renderPanel() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ShareAnalyticsPanel />
    </QueryClientProvider>,
  );
}

const OK = {
  days: 30,
  top_items: { rows: [{ target_type: "event", target_id: "e1", title: "Jazz in July", shares: 7 }] },
  by_platform: { rows: [{ platform: "whatsapp", shares: 7 }], total: 7 },
  signups: { accounts_from_referral: 0 },
  newsletter: { from_share: 3, from_referral: 1 },
  sources: { busiest_source_shares: 2, distinct_sources: 5 },
};

beforeEach(() => {
  rpc.mockReset();
});

describe("ShareAnalyticsPanel", () => {
  it("shows Unavailable with the reason for every figure when the RPC fails, and no 0", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "get_share_analytics: admin only" } });
    renderPanel();

    await waitFor(() =>
      expect(screen.getAllByText("Unavailable - admin access is required").length).toBeGreaterThan(0),
    );
    // Six server figures plus the top-items and by-platform cards.
    expect(screen.getAllByText("Unavailable - admin access is required")).toHaveLength(8);
    expect(screen.getByTestId("share-figure-Shares").textContent).not.toMatch(/\b0\b/);
    expect(screen.queryByText("0")).toBeNull();
    expect(screen.queryByText(/No shares were recorded/)).toBeNull();
  });

  it("shows a section's own error while the rest render", async () => {
    rpc.mockResolvedValue({
      data: { ...OK, newsletter: { error: 'relation "public.newsletter_subscribers" does not exist' } },
      error: null,
    });
    renderPanel();

    expect(await screen.findByText("Jazz in July")).toBeTruthy();
    expect(
      screen.getAllByText('Unavailable - relation "public.newsletter_subscribers" does not exist'),
    ).toHaveLength(2);
    // Counter-assertion: a real zero is still shown as 0.
    expect(screen.getByTestId("share-figure-Account sign-ups from a referral link").textContent).toContain("0");
    expect(screen.getByText("WhatsApp")).toBeTruthy();
  });

  it("says visits from shares are not recorded", async () => {
    rpc.mockResolvedValue({ data: OK, error: null });
    renderPanel();
    await screen.findByText("Jazz in July");
    expect(screen.getByTestId("share-figure-Visits from shares").textContent).toMatch(
      /Unavailable - visits are not recorded server-side/,
    );
  });

  it("asks the RPC for 30 days, then 7 when the range changes", async () => {
    rpc.mockResolvedValue({ data: OK, error: null });
    renderPanel();
    await screen.findByText("Jazz in July");
    expect(rpc).toHaveBeenCalledWith("get_share_analytics", { p_days: 30 });

    fireEvent.click(screen.getByRole("button", { name: "Last 7 days" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("get_share_analytics", { p_days: 7 }));
  });

  it("turns a thrown transport error into Unavailable", async () => {
    rpc.mockRejectedValue(new Error("Failed to fetch"));
    renderPanel();
    await waitFor(() => expect(screen.getAllByText("Unavailable - Failed to fetch")).toHaveLength(8));
  });
});
