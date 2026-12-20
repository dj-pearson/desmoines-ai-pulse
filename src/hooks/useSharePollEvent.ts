import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { applyEventVisibility } from "@/lib/eventQuery";
import { parseSharePollTrip, type SharePollTrip } from "@/lib/sharePollView";

/**
 * The event a "Who's in?" poll is about, for the summary on /in/:code
 * (WEB-SHARE-006). events is public-read, so a signed-out voter can see where
 * and when. A trip poll's plan is owner-only in trip_plans, so its summary
 * comes from get_share_poll_trip by poll code instead (useSharePollTrip).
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
      // A merged, hidden or archived event reads as gone, as it does on the
      // rest of the public site; the page then shows the poll title alone.
      const { data, error } = await applyEventVisibility(
        supabase.from("events").select("id, title, date, event_start_utc, venue, location").eq("id", id),
      ).maybeSingle();
      if (error) throw error;
      return (data as SharePollEvent | null) ?? null;
    },
  });
}

/**
 * The plan a trip poll is about: title, dates, stop count and the first few
 * stops, read through get_share_poll_trip (migration 20261220000060) by the
 * poll's own code. Null for an event poll or a plan that is gone. Until the
 * migration is applied the RPC answers PGRST202, which throws, and the page
 * shows the poll title alone, as it did before.
 */
export function useSharePollTrip(code: string | null | undefined, enabled: boolean) {
  const trimmed = (code ?? "").trim();
  return useQuery({
    queryKey: ["share-poll-trip", trimmed],
    enabled: enabled && trimmed.length > 0,
    staleTime: 5 * 60 * 1000,
    retry: false,
    queryFn: async (): Promise<SharePollTrip | null> => {
      // Not in the generated types until the migration is applied
      // (scripts/check-schema-usage.mjs lists it as pending).
      const { data, error } = await supabase.rpc("get_share_poll_trip" as never, { p_code: trimmed } as never);
      if (error) throw error;
      return parseSharePollTrip(data);
    },
  });
}
