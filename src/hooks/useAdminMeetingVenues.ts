import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { AdminMeetingVenue, MeetingVenueRow } from "@/lib/meetingVenueForm";

const ADMIN_MEETING_VENUES_KEY = ["admin", "meeting-venues"] as const;

const ADMIN_MEETING_VENUE_COLUMNS =
  "id, name, slug, venue_type, max_capacity, sq_footage, catering, av_equipment, website, description";

/** Every row of public.meeting_venues, the table behind /group-travel. */
export function useAdminMeetingVenues() {
  return useQuery({
    queryKey: ADMIN_MEETING_VENUES_KEY,
    queryFn: async (): Promise<AdminMeetingVenue[]> => {
      const { data, error } = await supabase
        .from("meeting_venues")
        .select(ADMIN_MEETING_VENUE_COLUMNS)
        .order("name");
      if (error) throw error;
      return (data ?? []) as unknown as AdminMeetingVenue[];
    },
    staleTime: 30 * 1000,
  });
}

/**
 * Saves a meeting venue. There is no delete: public.meeting_venues has no
 * DELETE policy.
 */
export function useSaveMeetingVenue() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, row }: { id?: string; row: MeetingVenueRow }) => {
      if (id) {
        // An existing venue keeps the slug it has.
        const { slug: _slug, ...rest } = row;
        const { data, error } = await supabase.from("meeting_venues").update(rest).eq("id", id).select("id");
        if (error) throw error;
        // RLS turns an update it refuses into zero rows, not an error. Until
        // migration 20261206000030 is applied there is no UPDATE policy at all.
        if (!data || data.length === 0) {
          throw new Error(
            "The venue was not saved. Your role may not be allowed to edit meeting venues, or the update policy migration is not applied yet.",
          );
        }
        return;
      }
      const { error } = await supabase.from("meeting_venues").insert(row);
      if (error) throw error;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ADMIN_MEETING_VENUES_KEY });
      // useMeetingVenues is the /group-travel list.
      void queryClient.invalidateQueries({ queryKey: ["meeting-venues"] });
    },
  });
}
