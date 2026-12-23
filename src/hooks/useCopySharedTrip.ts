import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

/**
 * Copies a shared trip plan into a new private plan owned by the signed-in
 * caller (WEB-SHARE-004), through copy_shared_trip (migration
 * 20261220000040). Resolves to the new trip id, or null when the code is
 * unknown or the plan is no longer shared. A failed request throws.
 */
export async function copySharedTrip(code: string): Promise<string | null> {
  // copy_shared_trip is not in the generated types until the migration is
  // applied and types are regenerated (scripts/check-schema-usage.mjs lists it
  // as pending).
  const { data, error } = await supabase.rpc("copy_shared_trip" as never, { p_share_code: code } as never);
  if (error) throw error;
  const id: unknown = data;
  return typeof id === "string" && id.length > 0 ? id : null;
}

export function useCopySharedTrip() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: copySharedTrip,
    onSuccess: (tripId) => {
      // The planner's "My trips" list is keyed ['trip-plans', userId].
      if (tripId) void queryClient.invalidateQueries({ queryKey: ["trip-plans"] });
    },
  });
}
