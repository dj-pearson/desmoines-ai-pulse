import { useMemo } from "react";
import { DISH_SEARCH_LIMIT, HUB_DISH_SEARCH_LIMIT, useDishSearch } from "@/hooks/useDishSearch";
import { useMinuteClock } from "@/hooks/useMinuteClock";
import { openStatusOf } from "@/hooks/useOpenNowRestaurants";
import { DishMatchList } from "@/components/restaurants/DishMatchList";
import { findRestaurantArea, restaurantInArea } from "@/lib/restaurantAreas";
import { cardStatusLine } from "@/lib/hoursTrust";

const MAX_PLACES = 5;

/**
 * "On menus we've captured", above a hub search. An extra on the results: the
 * page mounts it once the list has its answer, it holds no space while it asks,
 * and it says nothing when no menu matches or the request fails.
 */
export function RestaurantsDishMatches({
  search,
  area: areaSlug,
}: {
  search: string;
  area: string;
}) {
  const now = useMinuteClock();
  const area = findRestaurantArea(areaSlug);
  // The search box has already waited for typing to stop. An area is filtered
  // here, not in the database, so it needs every match to choose from.
  const { matches, term } = useDishSearch(search, {
    debounceMs: 0,
    limit: area ? DISH_SEARCH_LIMIT : HUB_DISH_SEARCH_LIMIT,
  });

  const items = useMemo(() => {
    const evaluated = matches
      .filter((match) => !area || restaurantInArea(match.restaurant, area))
      .map((match) => ({ match, status: openStatusOf(match.restaurant, now) }));
    // Open places first, otherwise the order the search ranked them in.
    return [...evaluated.filter((e) => e.status.isOpen), ...evaluated.filter((e) => !e.status.isOpen)]
      .slice(0, MAX_PLACES)
      .map(({ match, status }) => ({ match, statusLine: cardStatusLine(status, now) }));
  }, [matches, area, now]);

  if (!term || items.length === 0) return null;
  return (
    <section aria-labelledby="hub-dishes-heading" className="mb-6 max-w-3xl" data-hub-dishes="">
      <h2 id="hub-dishes-heading" className="mb-2 text-lg font-semibold text-foreground">
        On menus we've captured
      </h2>
      <DishMatchList items={items} />
      <p className="mt-2 text-sm text-muted-foreground">Dishes and prices change, so check with the place.</p>
    </section>
  );
}
