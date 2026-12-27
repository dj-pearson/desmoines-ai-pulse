import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { ErrorSeverity, handleError } from "@/lib/errorHandler";
import { isMissingFunctionError } from "@/lib/missingFunction";
import { STALE_TIME } from "@/lib/queryConfig";
import type { LedgerEntry } from "@/lib/restaurantLedger";

/** Not in the generated types until the migration is applied. */
type LedgerRpc = (
  fn: "restaurant_ledger",
  args: { p_days: number },
) => PromiseLike<{ data: LedgerEntry[] | null; error: { message: string; code?: string } | null }>;

export async function fetchRestaurantLedger(days: number): Promise<LedgerEntry[]> {
  const { data, error } = await (supabase.rpc as unknown as LedgerRpc)("restaurant_ledger", { p_days: days });
  if (error) {
    if (!isMissingFunctionError(error)) {
      handleError(error, { component: "useRestaurantLedger", action: "restaurant_ledger" }, ErrorSeverity.WARNING);
    }
    throw error;
  }
  return data ?? [];
}

/**
 * Announced, opened and closed places (restaurant_ledger, 20261228012010).
 *
 * A failed read is an error, never "nothing closed". The function not being in
 * the database yet is neither: callers leave the ledger's parts of the page out
 * (isUnavailable).
 */
export function useRestaurantLedger(days: number) {
  const query = useQuery({
    queryKey: ["restaurants", "ledger", days],
    staleTime: STALE_TIME.CONTENT_LIST,
    retry: (count, error) => !isMissingFunctionError(error) && count < 1,
    queryFn: () => fetchRestaurantLedger(days),
  });
  const isUnavailable = isMissingFunctionError(query.error);
  return {
    entries: query.data ?? NO_ENTRIES,
    isLoading: query.isLoading,
    isSuccess: query.isSuccess,
    isUnavailable,
    error: isUnavailable ? null : query.error,
    refetch: query.refetch,
  };
}

const NO_ENTRIES: LedgerEntry[] = [];
