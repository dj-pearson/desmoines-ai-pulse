/**
 * What GET /api-restaurants asks the database for, and the shape it answers in.
 * Apart from index.ts so a test can read both without starting the server
 * (_tests/api-restaurants-query.test.ts).
 */
import { sanitizeLikeInput } from "../_shared/validation.ts";

export const SITE_ORIGIN = "https://desmoinesinsider.com";

export const API_RESTAURANT_COLUMNS =
  "id, slug, name, cuisine, description, location, city, rating, price_range, phone, website, image_url, opening_date, status, business_status, latitude, longitude, google_place_id, opening_timeframe";

/** restaurants.status values that mean closed for good, as get_rotated_restaurants has them (20261017000059). */
const CLOSED_STATUSES = ["closed", "permanently_closed", "closed_permanently"];

export interface ApiRestaurantParams {
  limit: number;
  offset: number;
  cuisine?: string;
  city?: string;
  location?: string;
  search?: string;
  term?: string;
  price?: string;
  price_range?: string;
  status?: string;
}

/** The PostgREST methods used below; each returns the builder. */
interface FilterChain {
  neq(column: string, value: unknown): FilterChain;
  eq(column: string, value: unknown): FilterChain;
  ilike(column: string, pattern: string): FilterChain;
  or(filters: string): FilterChain;
  order(column: string, options: { ascending: boolean }): FilterChain;
  range(from: number, to: number): FilterChain;
}

/**
 * Filters, order and page. Rows merged into another are never listed. Places
 * closed for good are left out, by our status or by Google's, unless the caller
 * asked for a status: `status=closed` is a request for exactly those.
 *
 * The order ends in id because names repeat (a chain's locations), and without
 * a unique last key offset pages show some rows twice and others never.
 */
export function applyApiRestaurantFilters<Q>(start: Q, params: ApiRestaurantParams): Q {
  // The casts keep supabase-js's own builder type for the caller; its methods
  // are generic enough that naming them here recurses (TS2589).
  let query = start as unknown as FilterChain;
  query = query.neq("is_merged", true); // NOT NULL DEFAULT false, so no row is lost to a null

  const city = params.city || params.location;
  const search = params.search || params.term;
  const priceRange = params.price || params.price_range;

  if (params.status) {
    query = query.eq("status", params.status);
  } else {
    query = query.or(`status.is.null,status.not.in.(${CLOSED_STATUSES.join(",")})`);
  }
  if (!params.status || !CLOSED_STATUSES.includes(params.status)) {
    query = query.or("business_status.is.null,business_status.neq.CLOSED_PERMANENTLY");
  }

  if (params.cuisine) {
    query = query.ilike("cuisine", `%${sanitizeLikeInput(params.cuisine)}%`);
  }
  if (city) {
    const safeCity = sanitizeLikeInput(city);
    query = query.or(`city.ilike.%${safeCity}%,location.ilike.%${safeCity}%`);
  }
  if (search) {
    const safeSearch = sanitizeLikeInput(search);
    query = query.or(
      `name.ilike.%${safeSearch}%,description.ilike.%${safeSearch}%,cuisine.ilike.%${safeSearch}%`,
    );
  }
  if (priceRange) {
    query = query.eq("price_range", priceRange);
  }

  return query
    .order("name", { ascending: true })
    .order("id", { ascending: true })
    .range(params.offset, params.offset + params.limit - 1) as unknown as Q;
}

export interface ApiRestaurantRow {
  id: string;
  slug?: string | null;
  name?: string | null;
  cuisine?: string | null;
  description?: string | null;
  location?: string | null;
  city?: string | null;
  rating?: number | null;
  price_range?: string | null;
  phone?: string | null;
  website?: string | null;
  image_url?: string | null;
  opening_date?: string | null;
  status?: string | null;
  business_status?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  google_place_id?: string | null;
  opening_timeframe?: string | null;
}

/** One result. Fields are only ever added: assistants and scripts read this by name. */
export function formatApiRestaurant(restaurant: ApiRestaurantRow) {
  return {
    id: restaurant.id,
    slug: restaurant.slug ?? null,
    url: `${SITE_ORIGIN}/restaurants/${restaurant.slug || restaurant.id}`,
    name: restaurant.name,
    cuisine: restaurant.cuisine,
    description: restaurant.description,
    location: restaurant.location,
    city: restaurant.city,
    rating: restaurant.rating,
    price_range: restaurant.price_range,
    phone: restaurant.phone,
    website: restaurant.website,
    image_url: restaurant.image_url,
    opening_date: restaurant.opening_date,
    status: restaurant.status,
    business_status: restaurant.business_status ?? null,
    coordinates: restaurant.latitude && restaurant.longitude
      ? { latitude: restaurant.latitude, longitude: restaurant.longitude }
      : null,
    google_place_id: restaurant.google_place_id,
    opening_timeframe: restaurant.opening_timeframe,
  };
}
