import { useContext, useEffect, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useOptionalAuthState } from "@/contexts/AuthContext";
import {
  fetchReferralStats,
  REFERRAL_STATS_STALE_TIME,
  referralStatsQueryKey,
} from "@/hooks/useReferralStats";
import { ErrorSeverity, handleError } from "@/lib/errorHandler";

/**
 * The signed-in sharer's referral code for share links (WEB-SHARE-001): the
 * same code InviteFriendsCard shows, read through the same query key, so a
 * member who has opened their profile pays no second request.
 *
 * null when signed out, while the code loads, and when the stats RPC is
 * unavailable: the link then goes out without ref, which is what a
 * signed-out share does anyway.
 *
 * Works outside AuthProvider and QueryClientProvider (the share dialog is
 * rendered in isolation by its tests); without a query client it calls the
 * RPC directly.
 */
export function useShareReferralCode(): string | null {
  const auth = useOptionalAuthState();
  const userId = auth?.user?.id ?? null;
  const queryClient = useContext(QueryClientContext);
  const [loaded, setLoaded] = useState<{ userId: string; code: string | null } | null>(null);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    const request = queryClient
      ? queryClient.fetchQuery({
          queryKey: referralStatsQueryKey(userId),
          queryFn: fetchReferralStats,
          staleTime: REFERRAL_STATS_STALE_TIME,
        })
      : fetchReferralStats();
    request
      .then((stats) => {
        if (!cancelled) setLoaded({ userId, code: stats?.referralCode ?? null });
      })
      .catch((error: unknown) => {
        handleError(error, { component: "useShareReferralCode", action: "fetch" }, ErrorSeverity.WARNING);
        if (!cancelled) setLoaded({ userId, code: null });
      });
    return () => {
      cancelled = true;
    };
  }, [userId, queryClient]);

  // A code loaded for a previous user never leaks into the next user's links.
  return userId && loaded?.userId === userId ? loaded.code : null;
}
