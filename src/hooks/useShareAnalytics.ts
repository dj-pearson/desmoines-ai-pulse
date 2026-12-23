import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { handleError, ErrorSeverity } from "@/lib/errorHandler";
import {
  parseShareAnalytics,
  shareAnalyticsErrorReason,
  shareAnalyticsUnavailable,
  type ShareAnalytics,
  type ShareAnalyticsRange,
} from "@/lib/shareAnalytics";

/**
 * Admin share analytics for the last `days` days (WEB-SHARE-008), through the
 * admin-only get_share_analytics RPC. Never throws: a failed call comes back
 * as every figure unavailable with the reason, so the panel cannot show 0 for
 * something it did not read.
 */
export async function fetchShareAnalytics(days: ShareAnalyticsRange): Promise<ShareAnalytics> {
  try {
    const { data, error } = await supabase.rpc("get_share_analytics", { p_days: days });
    if (error) {
      handleError(error, { component: "useShareAnalytics", action: "rpc" }, ErrorSeverity.WARNING);
      return shareAnalyticsUnavailable(shareAnalyticsErrorReason(error));
    }
    return parseShareAnalytics(data);
  } catch (error) {
    handleError(error, { component: "useShareAnalytics", action: "rpc" }, ErrorSeverity.WARNING);
    return shareAnalyticsUnavailable(
      error instanceof Error && error.message ? error.message : "the analytics could not be read",
    );
  }
}

export function useShareAnalytics(days: ShareAnalyticsRange) {
  return useQuery({
    queryKey: ["admin", "share-analytics", days],
    queryFn: () => fetchShareAnalytics(days),
    staleTime: 5 * 60 * 1000,
  });
}
