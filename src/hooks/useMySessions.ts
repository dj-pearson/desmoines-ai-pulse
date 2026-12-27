import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { handleError } from "@/lib/errorHandler";

export type SignedInSession = Database["public"]["Functions"]["list_my_sessions"]["Returns"][number];

const sessionsKey = (userId: string | undefined) => ["my-sessions", userId] as const;

/** The caller's signed-in sessions, this one first. `null` data = the RPC isn't deployed. */
export function useMySessions() {
  const { user } = useAuth();
  return useQuery({
    queryKey: sessionsKey(user?.id),
    enabled: !!user,
    staleTime: 60 * 1000,
    queryFn: async (): Promise<SignedInSession[] | null> => {
      const { data, error } = await supabase.rpc("list_my_sessions");
      if (error?.code === "PGRST202") return null;
      if (error) throw error;
      return data ?? [];
    },
  });
}

/** Ends one other session. Resolves false when it had already ended. */
export function useRevokeSession() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (sessionId: string): Promise<boolean> => {
      const { data, error } = await supabase.rpc("revoke_my_session", { p_session_id: sessionId });
      if (error) throw error;
      return data === true;
    },
    onSuccess: (_ended, sessionId) => {
      // Gone either way, so the row goes at once.
      queryClient.setQueryData<SignedInSession[] | null>(sessionsKey(user?.id), (sessions) =>
        sessions?.filter((s) => s.session_id !== sessionId),
      );
      void queryClient.invalidateQueries({ queryKey: sessionsKey(user?.id) });
    },
    onError: (error) => handleError(error, { component: "useRevokeSession", action: "revoke" }),
  });
}

/** After "Sign out of other devices", which goes through GoTrue. */
export function useRefreshMySessions() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: sessionsKey(user?.id) });
}
