/**
 * Other listed locations of the restaurant on this page.
 *
 * There is no brand or chain table, so a location is another live row with the
 * same name (case-insensitive, exact otherwise). Two Texas Roadhouses, one in
 * Johnston and one in West Des Moines, were separate pages that never pointed
 * at each other, so a reader on the wrong one had no way across and a search
 * engine saw two unrelated pages with the same name.
 */
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { handleError } from "@/lib/errorHandler";
import { shouldRetry } from "@/lib/queryConfig";
import { sanitizePostgrestPattern } from "@/lib/postgrestPattern";
import { isPermanentlyClosedRestaurant } from "@/lib/restaurantStatus";

export interface OtherLocation {
  id: string;
  slug: string | null;
  name: string;
  location: string | null;
  city: string | null;
  closed: boolean;
}

export interface OtherLocationRow {
  id: string;
  slug: string | null;
  name: string;
  location: string | null;
  city: string | null;
  status: string | null;
  business_status: string | null;
}

export const OTHER_LOCATION_COLUMNS = "id, slug, name, location, city, status, business_status";
/** More than this is a national chain, where a list helps nobody. */
export const OTHER_LOCATIONS_MAX = 6;

/** Rows to show: not this one, open ones first, then by address. */
export function toOtherLocations(rows: OtherLocationRow[], currentId: string): OtherLocation[] {
  return rows
    .filter((r) => r.id !== currentId)
    .map((r) => ({
      id: r.id,
      slug: r.slug,
      name: r.name,
      location: r.location,
      city: r.city,
      closed: isPermanentlyClosedRestaurant(r),
    }))
    .sort((a, b) => Number(a.closed) - Number(b.closed) || (a.location ?? "").localeCompare(b.location ?? ""));
}

export function useOtherLocations(restaurant: { id: string; name: string } | null | undefined) {
  const name = restaurant?.name?.trim() ?? "";
  const query = useQuery({
    queryKey: ["restaurant-other-locations", restaurant?.id, name],
    enabled: !!restaurant?.id && name.length > 0,
    staleTime: 30 * 60 * 1000,
    retry: shouldRetry,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("restaurants")
        .select(OTHER_LOCATION_COLUMNS)
        .ilike("name", sanitizePostgrestPattern(name))
        .neq("is_merged", true)
        .neq("id", restaurant!.id)
        .limit(OTHER_LOCATIONS_MAX + 1);
      if (error) throw error;
      return toOtherLocations((data ?? []) as OtherLocationRow[], restaurant!.id);
    },
  });

  useEffect(() => {
    if (query.error) {
      handleError(query.error, { component: "RestaurantDetails", action: "fetchOtherLocations" });
    }
  }, [query.error]);

  const all = query.data ?? [];
  // Past the cap it is a chain with locations everywhere; show nothing rather
  // than an arbitrary six.
  return { locations: all.length > OTHER_LOCATIONS_MAX ? [] : all, isLoading: query.isLoading };
}
