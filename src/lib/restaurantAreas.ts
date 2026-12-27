import { EVENT_AREAS, eventAreaOrFilter, eventInArea, type EventArea } from "./eventAreas"; // relative: the /feeds Pages Function bundles this file

/**
 * Where a restaurant is, as a filter: one rule for /restaurants and
 * /restaurants/open-now.
 *
 * The areas are the events ones with a single difference. EVENT_AREAS matches
 * Des Moines on the city column alone, which for restaurants lost every Des
 * Moines place whose city was never filled in (31 of 106 on open-now, web audit
 * 2026-12-27). Here every city also takes a row with no city whose address
 * ends in that city, as the suburbs always have. ", Des Moines, IA" with its
 * leading comma does not match ", West Des Moines, IA".
 */
export const RESTAURANT_AREAS: readonly EventArea[] = EVENT_AREAS.map((area) =>
  area.kind === "city" ? { ...area, locationFallback: true } : area,
);

export function findRestaurantArea(slug: string | null | undefined): EventArea | undefined {
  return slug ? RESTAURANT_AREAS.find((area) => area.slug === slug) : undefined;
}

/** The area an old `?city=` value names ("Ankeny", "des moines"), if it is one. */
export function restaurantAreaForCity(city: string | null | undefined): EventArea | undefined {
  const value = city?.trim().toLowerCase();
  return value ? RESTAURANT_AREAS.find((area) => area.kind === "city" && area.city.toLowerCase() === value) : undefined;
}

export function restaurantInArea(row: Parameters<typeof eventInArea>[0], area: EventArea): boolean {
  return eventInArea(row, area);
}

/**
 * The same rule for the server, as the argument of one `.or()` call. A district
 * has no column that names it, so it is its box: a place with no coordinates is
 * in no district.
 */
export function restaurantAreaOrFilter(area: EventArea): string {
  if (area.kind === "bbox") {
    const { south, west, north, east } = area.bbox;
    // postgrest-safe: numbers from the fixed area list, not from input
    return `and(latitude.gte.${south},latitude.lte.${north},longitude.gte.${west},longitude.lte.${east})`;
  }
  // Never null: every city above has locationFallback.
  return eventAreaOrFilter(area) ?? `city.ilike.${area.city}`; // postgrest-safe: fixed list
}
