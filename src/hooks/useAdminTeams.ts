import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { AdminTeam, TeamRow } from "@/lib/teamForm";

const ADMIN_TEAMS_KEY = ["admin", "teams"] as const;

const ADMIN_TEAM_COLUMNS = "id, name, slug, sport, league, venue_name, logo_url, website, schedule_url, description";

/** Every row of public.teams, the table behind /sports. */
export function useAdminTeams() {
  return useQuery({
    queryKey: ADMIN_TEAMS_KEY,
    queryFn: async (): Promise<AdminTeam[]> => {
      const { data, error } = await supabase.from("teams").select(ADMIN_TEAM_COLUMNS).order("name");
      if (error) throw error;
      return (data ?? []) as unknown as AdminTeam[];
    },
    staleTime: 30 * 1000,
  });
}

/**
 * Saves a team. There is no delete: public.teams has no DELETE policy, and a
 * removed row would turn its page and every inbound link into a 404.
 */
export function useSaveTeam() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, row }: { id?: string; row: TeamRow }) => {
      if (id) {
        // The slug is the public URL; an existing team keeps the one it has.
        const { slug: _slug, ...rest } = row;
        const { data, error } = await supabase.from("teams").update(rest).eq("id", id).select("id");
        if (error) throw error;
        // RLS turns an update it refuses into zero rows, not an error.
        if (!data || data.length === 0) {
          throw new Error("The team was not saved. Your role may not be allowed to edit teams.");
        }
        return;
      }
      const { error } = await supabase.from("teams").insert(row);
      if (error) throw error;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ADMIN_TEAMS_KEY });
      // useTeams is the /sports list, useTeam the single page.
      void queryClient.invalidateQueries({ queryKey: ["teams"] });
      void queryClient.invalidateQueries({ queryKey: ["team"] });
    },
  });
}
