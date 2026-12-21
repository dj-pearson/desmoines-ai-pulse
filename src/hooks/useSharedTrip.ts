import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { parseSharedTrip, type SharedTrip } from "@/lib/sharedTrip";

/**
 * A shared trip plan by its share code, for /trips/shared/:code
 * (WEB-SHARE-002). Reads through get_shared_trip (migration
 * 20261220000010), the only public read path to trip_plans: the table's own
 * SELECT policies stay owner-only.
 *
 * Resolves to null for an unknown or unshared code (the RPC answers NULL).
 * A failed request throws, so the page can tell "no such plan" from "we
 * couldn't ask", and does not show a not-found for an outage.
 */
export async function fetchSharedTrip(code: string): Promise<SharedTrip | null> {
  // get_shared_trip is not in the generated types until the migration is
  // applied and types are regenerated (scripts/check-schema-usage.mjs lists it
  // as pending).
  const { data, error } = await supabase.rpc("get_shared_trip" as never, { p_share_code: code } as never);
  if (error) throw error;
  return parseSharedTrip(data);
}

export function useSharedTrip(code: string | undefined) {
  const trimmed = code?.trim() ?? "";
  return useQuery({
    queryKey: ["shared-trip", trimmed],
    queryFn: () => fetchSharedTrip(trimmed),
    enabled: trimmed.length > 0,
    staleTime: 5 * 60 * 1000,
    retry: 1,
  });
}
