import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { handleError } from "@/lib/errorHandler";
import { isVisibleToOwner, type SupportMessage, type SupportRequest } from "@/lib/supportThread";

export const supportRequestsKey = (userId: string | undefined) => ["support-requests", userId] as const;

const MAX_REQUESTS = 50;

/** The signed-in person's own support tickets, newest first, each with its thread. */
export function useSupportRequests() {
  const { user } = useAuth();
  return useQuery({
    queryKey: supportRequestsKey(user?.id),
    enabled: !!user,
    staleTime: 30 * 1000,
    queryFn: async (): Promise<SupportRequest[]> => {
      // user_id is filtered here as well as by RLS: an admin's session can read
      // everybody's tickets. A merged ticket's messages moved to the one it was
      // merged into, so it would show as an empty duplicate.
      const { data, error } = await supabase
        .from("support_tickets")
        .select(
          "id, subject, body, status, created_at, csat_score, messages:support_messages(id, sender, body, metadata, created_at)",
        )
        .eq("user_id", user!.id)
        .is("merged_into", null)
        .order("created_at", { ascending: false })
        .limit(MAX_REQUESTS);
      if (error) throw error;
      return (data ?? []).map((ticket) => {
        const messages = ((ticket.messages ?? []) as SupportMessage[])
          .filter(isVisibleToOwner)
          .sort((a, b) => a.created_at.localeCompare(b.created_at));
        return { ...ticket, messages };
      });
    },
  });
}

export function useReplyToSupport() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ ticketId, messageId, body }: { ticketId: string; messageId: string; body: string }) => {
      const { error } = await supabase
        .from("support_messages")
        .insert({ id: messageId, ticket_id: ticketId, sender: "user", body });
      // 23505: the first try got there and its answer didn't come back.
      if (error && error.code !== "23505") throw error;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: supportRequestsKey(user?.id) }),
    onError: (error) => handleError(error, { component: "useReplyToSupport", action: "reply" }),
  });
}
