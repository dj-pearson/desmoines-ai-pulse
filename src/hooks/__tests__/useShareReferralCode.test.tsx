import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

/**
 * WEB-SHARE-001: the share dialog reads the sharer's referral code. Signed out
 * there is none; signed in it is the get_my_referral_stats code, cached under
 * InviteFriendsCard's query key; an unavailable RPC means no code.
 */
const auth = vi.hoisted(() => ({ value: undefined as { user: { id: string } | null } | undefined }));
vi.mock("@/contexts/AuthContext", () => ({
  useOptionalAuthState: () => auth.value,
}));
const fetchReferralStats = vi.fn();
vi.mock("@/hooks/useReferralStats", () => ({
  fetchReferralStats: () => fetchReferralStats(),
  referralStatsQueryKey: (userId: string | null) => ["referral-stats", userId],
  REFERRAL_STATS_STALE_TIME: 300000,
}));

const { useShareReferralCode } = await import("@/hooks/useShareReferralCode");

beforeEach(() => {
  auth.value = undefined;
  fetchReferralStats.mockReset();
});

describe("useShareReferralCode", () => {
  it("is null outside an AuthProvider and when signed out, without a request", () => {
    expect(renderHook(() => useShareReferralCode()).result.current).toBeNull();
    auth.value = { user: null };
    expect(renderHook(() => useShareReferralCode()).result.current).toBeNull();
    expect(fetchReferralStats).not.toHaveBeenCalled();
  });

  it("returns the signed-in user's code, without a query client", async () => {
    auth.value = { user: { id: "u1" } };
    fetchReferralStats.mockResolvedValue({ referralCode: "ABCD2345", signedUp: 0, subscribed: 0 });
    const { result } = renderHook(() => useShareReferralCode());
    await waitFor(() => expect(result.current).toBe("ABCD2345"));
  });

  it("reuses InviteFriendsCard's cached stats under a query client", async () => {
    auth.value = { user: { id: "u1" } };
    const client = new QueryClient();
    client.setQueryData(["referral-stats", "u1"], { referralCode: "WXYZ2345", signedUp: 1, subscribed: 0 });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useShareReferralCode(), { wrapper });
    await waitFor(() => expect(result.current).toBe("WXYZ2345"));
    expect(fetchReferralStats).not.toHaveBeenCalled();
  });

  it("is null when the stats RPC is unavailable or throws", async () => {
    auth.value = { user: { id: "u1" } };
    fetchReferralStats.mockResolvedValue(null);
    const first = renderHook(() => useShareReferralCode());
    await waitFor(() => expect(fetchReferralStats).toHaveBeenCalled());
    expect(first.result.current).toBeNull();

    fetchReferralStats.mockReset().mockRejectedValue(new Error("network"));
    const second = renderHook(() => useShareReferralCode());
    await waitFor(() => expect(fetchReferralStats).toHaveBeenCalled());
    expect(second.result.current).toBeNull();
  });
});
