import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { formatInTimeZone } from "date-fns-tz";
import { supabase } from "@/integrations/supabase/client";
import type { OpenNowRestaurantRow } from "@/hooks/useOpenNowRestaurants";
import { ErrorSeverity, handleError } from "@/lib/errorHandler";
import { isMissingFunctionError } from "@/lib/missingFunction";
import { DES_MOINES_TIME_ZONE, isServingToday } from "@/lib/restaurantStatus";

/**
 * "Who serves pho", on /restaurants/open-now and above a hub search.
 *
 * search_dishes (20261228011110) matches whole words, so "pho" is not Phony or
 * Chophouse, reads current menus only, leaves out merged and closed places, and
 * returns one row per restaurant with how many of its dishes matched. The price
 * is null once the menu is older than the page would print prices for
 * (lib/menuAge.ts).
 *
 * A failed search throws: "couldn't search" and "nobody serves it" are
 * different answers. The function not being in the database yet is neither, so
 * callers hide the section (isUnavailable).
 */

export const DISH_SEARCH_MIN_LENGTH = 3;
export const DISH_SEARCH_DEBOUNCE_MS = 400;
export const DISH_SEARCH_LIMIT = 200;
/** The hub shows five places. This leaves room to put open ones first without fetching 200. */
export const HUB_DISH_SEARCH_LIMIT = 40;

export interface DishMatch {
  restaurant_id: string;
  restaurant: OpenNowRestaurantRow;
  item_name: string;
  /** As printed on the menu. Null when unlisted, or when the menu is too old to quote. */
  price: string | null;
  captured_at: string | null;
  /** Dishes on this menu that matched, this one included. */
  match_count: number;
}

interface SearchDishesRow {
  restaurant_id: string;
  restaurant_data: OpenNowRestaurantRow | null;
  item_name: string;
  price: string | null;
  captured_at: string | null;
  match_count: number | null;
}

/** Not in the generated types until the migration is applied. */
type SearchDishesRpc = (
  fn: "search_dishes",
  args: { p_query: string; p_limit: number },
) => PromiseLike<{ data: SearchDishesRow[] | null; error: { message: string; code?: string } | null }>;

/** The term as sent: trimmed, or null when too short to search. */
export function dishSearchTerm(raw: string | null | undefined): string | null {
  const term = (raw ?? "").trim().replace(/\s+/g, " ");
  return term.length >= DISH_SEARCH_MIN_LENGTH ? term.slice(0, 80) : null;
}

/** Where a dish hit goes: the restaurant page's Menu section (RestaurantMenuSection, id="menu"). */
export function dishMenuHref(restaurant: { slug?: string | null; id: string }): string {
  return `/restaurants/${restaurant.slug || restaurant.id}#menu`;
}

/** "menu from Oct 11, 2026", Central, or null when the date cannot be read. */
export function dishMenuDate(capturedAt: string | null): string | null {
  const date = capturedAt ? new Date(capturedAt) : null;
  if (!date || Number.isNaN(date.getTime())) return null;
  return `menu from ${formatInTimeZone(date, DES_MOINES_TIME_ZONE, "MMM d, yyyy")}`;
}

/** "13" on a menu is "$13"; anything else is printed as the menu has it. */
export function dishPriceText(price: string | null): string | null {
  const p = price?.trim();
  if (!p) return null;
  return /^\d+(\.\d{1,2})?$/.test(p) ? `$${p}` : p;
}

export async function fetchDishMatches(term: string, limit = DISH_SEARCH_LIMIT): Promise<DishMatch[]> {
  const { data, error } = await (supabase.rpc as unknown as SearchDishesRpc)("search_dishes", {
    p_query: term,
    p_limit: limit,
  });
  if (error) {
    if (!isMissingFunctionError(error)) {
      handleError(error, { component: "useDishSearch", action: "search_dishes" }, ErrorSeverity.WARNING);
    }
    throw error;
  }
  return (data ?? []).flatMap((row) =>
    // Announced and opening-soon places can have a menu up; nobody can eat there today.
    row.restaurant_data && isServingToday(row.restaurant_data)
      ? [
          {
            restaurant_id: row.restaurant_id,
            restaurant: row.restaurant_data,
            item_name: row.item_name,
            price: row.price,
            captured_at: row.captured_at,
            match_count: Number(row.match_count) || 1,
          },
        ]
      : [],
  );
}

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    if (ms <= 0) return;
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return ms <= 0 ? value : debounced;
}

/**
 * Places whose captured menu mentions `raw`. `isSearching` is true while the
 * debounce or the request is in flight for a searchable term.
 */
export function useDishSearch(raw: string, options: { debounceMs?: number; limit?: number } = {}) {
  const { debounceMs = DISH_SEARCH_DEBOUNCE_MS, limit = DISH_SEARCH_LIMIT } = options;
  const term = dishSearchTerm(useDebounced(raw, debounceMs));
  const query = useQuery({
    queryKey: ["dish-search", term, limit],
    enabled: term !== null,
    staleTime: 5 * 60 * 1000,
    retry: false,
    queryFn: () => fetchDishMatches(term as string, limit),
  });
  const pendingTerm = dishSearchTerm(raw);
  const isUnavailable = isMissingFunctionError(query.error);
  return {
    term,
    matches: term && query.data ? query.data : NO_MATCHES,
    isSearching: pendingTerm !== null && (pendingTerm !== term || query.isFetching),
    isSuccess: term !== null && query.isSuccess,
    isError: term !== null && query.isError && !isUnavailable,
    isUnavailable,
    refetch: query.refetch,
  };
}

const NO_MATCHES: DishMatch[] = [];
