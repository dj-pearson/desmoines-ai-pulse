import { useQuery } from "@tanstack/react-query";
import { fetchShareCount, type ShareTarget } from "@/lib/shareTracking";

/**
 * WEB-SHARE-007: an item's server-side share count. data is undefined while
 * loading and after a failed read, so a failure never renders as 0.
 */
export function useShareCount(target: ShareTarget | null | undefined) {
  return useQuery({
    queryKey: ["share-count", target?.type, target?.id],
    queryFn: () => fetchShareCount(target as ShareTarget),
    enabled: !!target?.id,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
}
