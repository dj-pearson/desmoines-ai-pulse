import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { applyEventVisibility } from "@/lib/eventQuery";
import type { EventWithoutCoordinates } from "@/lib/unmatchedVenues";

/** Visible upcoming events that no map or near-me read can show (WEB-BE-083). */
export function useEventsWithoutCoordinates() {
  return useQuery({
    queryKey: ["admin", "events-without-coordinates"],
    queryFn: async (): Promise<EventWithoutCoordinates[]> => {
      const { data, error } = await applyEventVisibility(
        supabase.from("events").select("venue, location, date"),
      )
        .is("latitude", null)
        .gte("date", new Date().toISOString())
        .order("date")
        .limit(1000);
      if (error) throw error;
      return data ?? [];
    },
    staleTime: 60 * 1000,
  });
}
