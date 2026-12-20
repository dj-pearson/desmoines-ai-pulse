import { useQuery } from "@tanstack/react-query";
import { useAuthState } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { createLogger } from "@/lib/logger";

const log = createLogger("useReferralStats");

export interface ReferralStats {
  referralCode: string;
  signedUp: number;
  /** Of those, how many went on to a paid plan (20261107000105). */
  subscribed: number;
}

/**
 * The signed-in user's referral code and how many sign-ups it brought in, from
 * get_my_referral_stats (20261006000002). null when the RPC is missing (the
 * migration is not applied yet) or answers nothing, so the caller can hide the
 * card instead of showing a code that does not exist.
 *
 * `subscribed` counts referrals whose member went on to an active paid plan.
 * Until migration 20261107000105 is applied nothing moves a row there, so it
 * reads 0 and the card leaves that line out.
 */
export function referralStatsQueryKey(userId: string | null) {
  return ["referral-stats", userId] as const;
}

export const REFERRAL_STATS_STALE_TIME = 5 * 60 * 1000;

/**
 * The get_my_referral_stats read on its own, so the share dialog
 * (useShareReferralCode, WEB-SHARE-001) can fetch the same code under the
 * same query key without this hook's provider requirements.
 */
export async function fetchReferralStats(): Promise<ReferralStats | null> {
  const { data, error } = await supabase.rpc("get_my_referral_stats");
  if (error) {
    log.warn("fetch", "Referral stats unavailable", { code: error.code, message: error.message });
    return null;
  }
  const row = Array.isArray(data) ? data[0] : null;
  if (!row?.referral_code) return null;
  return {
    referralCode: row.referral_code,
    signedUp: Number(row.signed_up) || 0,
    subscribed: Number(row.subscribed) || 0,
  };
}

export function useReferralStats() {
  const { user } = useAuthState();
  const userId = user?.id ?? null;

  return useQuery({
    queryKey: referralStatsQueryKey(userId),
    enabled: !!userId,
    staleTime: REFERRAL_STATS_STALE_TIME,
    retry: false,
    queryFn: fetchReferralStats,
  });
}
