import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

/**
 * Web subscription checkouts by paywall feature and by utm_source
 * (WEB-ADS-042), from the admin-only get_subscription_source_breakdown RPC.
 *
 * Every failure throws, an unexpected shape included: the panel must never
 * show an empty breakdown for one it could not read.
 */
export interface SourceRow {
  /** Null when the subscription holds no label: not recorded, not "direct". */
  label: string | null;
  checkouts: number;
  active: number;
}

export interface SubscriptionSources {
  checkouts: number;
  active: number;
  byFeature: SourceRow[];
  bySource: SourceRow[];
}

export const SUBSCRIPTION_SOURCE_RANGES = [30, 90, 365] as const;
export type SubscriptionSourceRange = (typeof SUBSCRIPTION_SOURCE_RANGES)[number];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function count(raw: Record<string, unknown>, key: string): number {
  const value = raw[key];
  if (typeof value !== "number") throw new Error(`"${key}" was missing from the breakdown.`);
  return value;
}

function rows(raw: Record<string, unknown>, key: string): SourceRow[] {
  const value = raw[key];
  if (!Array.isArray(value) || !value.every(isRecord)) {
    throw new Error(`"${key}" was missing from the breakdown.`);
  }
  return value.map((row) => ({
    label: typeof row.label === "string" ? row.label : null,
    checkouts: count(row, "checkouts"),
    active: count(row, "active"),
  }));
}

export function parseSubscriptionSources(raw: unknown): SubscriptionSources {
  if (!isRecord(raw)) throw new Error("The breakdown came back empty.");
  return {
    checkouts: count(raw, "checkouts"),
    active: count(raw, "active"),
    byFeature: rows(raw, "by_feature"),
    bySource: rows(raw, "by_source"),
  };
}

export function useSubscriptionSources(days: SubscriptionSourceRange) {
  return useQuery<SubscriptionSources>({
    queryKey: ["admin", "subscription-sources", days],
    queryFn: async () => {
      const { data, error } = await supabase.rpc(
        "get_subscription_source_breakdown" as never,
        { p_days: days } as never,
      );
      if (error) {
        if (error.code === "PGRST202") {
          throw new Error("The database function for this isn't installed yet (migration 20261222160010).");
        }
        throw error;
      }
      return parseSubscriptionSources(data);
    },
    staleTime: 5 * 60 * 1000,
  });
}
