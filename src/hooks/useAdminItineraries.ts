import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import type { AdminItinerary, ItineraryRow } from "@/lib/itineraryForm";

/**
 * stops is jsonb. A stop's carried-through keys are typed unknown because they
 * came back from that same column, so they are JSON values already.
 */
const toDbRow = (row: ItineraryRow) => ({ ...row, stops: row.stops as unknown as Json });

const ADMIN_ITINERARIES_KEY = ["admin", "curated-itineraries"] as const;

const ADMIN_ITINERARY_COLUMNS =
  "id, title, slug, description, duration, theme, cover_image, stops, seo_title, seo_description, is_published, updated_at";

/**
 * Every itinerary, drafts included. The "Admins can manage itineraries" policy
 * is what lets an admin read unpublished rows; anyone else gets published ones.
 */
export function useAdminItineraries() {
  return useQuery({
    queryKey: ADMIN_ITINERARIES_KEY,
    queryFn: async (): Promise<AdminItinerary[]> => {
      const { data, error } = await supabase
        .from("curated_itineraries")
        .select(ADMIN_ITINERARY_COLUMNS)
        .order("title");
      if (error) throw error;
      return (data ?? []) as unknown as AdminItinerary[];
    },
    staleTime: 30 * 1000,
  });
}

function useInvalidateItineraries() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ADMIN_ITINERARIES_KEY });
    // useItineraries is the /itineraries list, useItinerary the single page.
    void queryClient.invalidateQueries({ queryKey: ["curated-itineraries"] });
    void queryClient.invalidateQueries({ queryKey: ["curated-itinerary"] });
  };
}

export function useSaveItinerary() {
  const invalidate = useInvalidateItineraries();
  return useMutation({
    mutationFn: async ({ id, row }: { id?: string; row: ItineraryRow }) => {
      if (id) {
        // The slug is the public URL; an existing itinerary keeps the one it has.
        const { slug: _slug, ...rest } = toDbRow(row);
        const { data, error } = await supabase
          .from("curated_itineraries")
          .update(rest)
          .eq("id", id)
          .select("id");
        if (error) throw error;
        // RLS turns an update it refuses into zero rows, not an error.
        if (!data || data.length === 0) {
          throw new Error("The itinerary was not saved. It may have been deleted, or your role cannot edit itineraries.");
        }
        return;
      }
      const { error } = await supabase.from("curated_itineraries").insert(toDbRow(row));
      if (error) throw error;
    },
    onSuccess: invalidate,
  });
}

export function useDeleteItinerary() {
  const invalidate = useInvalidateItineraries();
  return useMutation({
    mutationFn: async (id: string) => {
      const { data, error } = await supabase
        .from("curated_itineraries")
        .delete()
        .eq("id", id)
        .select("id");
      if (error) throw error;
      if (!data || data.length === 0) {
        throw new Error("The itinerary was not deleted. Your role may not be allowed to delete itineraries.");
      }
    },
    onSuccess: invalidate,
  });
}
