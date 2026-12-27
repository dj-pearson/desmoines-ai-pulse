import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { FOR_YOU_SWIPES_KEY } from "@/hooks/useForYouRail";
import { FOR_YOU_RAIL_KEY } from "@/hooks/useHomeShownIds";
import { supabase } from "@/integrations/supabase/client";
import { handleError } from "@/lib/errorHandler";
import type { TasteSignal } from "@/lib/tasteSignals";

const signalsKey = (userId: string | undefined) => ["taste-signals", userId] as const;

/** What the For You ranking has learned. `null` data = the RPC isn't deployed. */
export function useTasteSignals() {
  const { user } = useAuth();
  return useQuery({
    queryKey: signalsKey(user?.id),
    enabled: !!user,
    staleTime: 60 * 1000,
    queryFn: async (): Promise<TasteSignal[] | null> => {
      const { data, error } = await supabase.rpc("get_my_taste_signals");
      if (error?.code === "PGRST202") return null;
      if (error) throw error;
      return data ?? [];
    },
  });
}

/** Stop using one category's evidence so far, or every category's when omitted. */
export function useForgetTasteSignal() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (category?: string) => {
      const { error } = await supabase.rpc("forget_taste_signal", category === undefined ? {} : { p_category: category });
      if (error) throw error;
    },
    onSuccess: (_data, category) => {
      // The row goes at once: focus moves to its neighbour in the same render.
      queryClient.setQueryData<TasteSignal[] | null>(signalsKey(user?.id), (signals) =>
        category === undefined ? [] : signals?.filter((s) => s.category !== category),
      );
      for (const queryKey of [signalsKey(user?.id), FOR_YOU_RAIL_KEY, FOR_YOU_SWIPES_KEY]) {
        void queryClient.invalidateQueries({ queryKey });
      }
    },
    onError: (error) => handleError(error, { component: "useForgetTasteSignal", action: "forget" }),
  });
}
