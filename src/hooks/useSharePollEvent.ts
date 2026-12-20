import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

/**
 * The event a "Who's in?" poll is about, for the summary on /in/:code
 * (WEB-SHARE-006). events is public-read, so a signed-out voter can see where
 * and when. A trip poll has no public summary by id (get_shared_trip reads by
 * share code), so the page shows the poll's own title for those.
 *
 * Resolves to null when the event is gone; the page still works from the
 * poll title. A failed read throws and the page shows the title alone too.
 */
export interface SharePollEvent {
  id: string;
  title: string;
  date: string | null;
  event_start_utc: string | null;
  venue: string | null;
  location: string | null;
}

export function useSharePollEvent(eventId: string | null | undefined) {
  const id = eventId ?? "";
  return useQuery({
    queryKey: ["share-poll-event", id],
    enabled: id.length > 0,
    staleTime: 5 * 60 * 1000,
    retry: false,
    queryFn: async (): Promise<SharePollEvent | null> => {
      const { data, error } = await supabase
        .from("events")
        .select("id, title, date, event_start_utc, venue, location")
        .eq("id", id)
        .maybeSingle();
      if (error) throw error;
      return (data as SharePollEvent | null) ?? null;
    },
  });
}
