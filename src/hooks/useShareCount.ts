import { useQuery } from "@tanstack/react-query";
import { useFirstInteraction } from "@/hooks/useFirstInteraction";
import { fetchShareCount, type ShareTarget } from "@/lib/shareTracking";

/**
 * WEB-SHARE-007: an item's server-side share count. data is undefined while
 * loading and after a failed read, so a failure never renders as 0.
 */
export function useShareCount(target: ShareTarget | null | undefined) {
  // Not part of the first view: wait for a scroll, tap or keypress so the
  // detail page stays inside its request budget.
  const interacted = useFirstInteraction();
  return useQuery({
    queryKey: ["share-count", target?.type, target?.id],
    queryFn: () => fetchShareCount(target as ShareTarget),
    enabled: !!target?.id && interacted,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
}
