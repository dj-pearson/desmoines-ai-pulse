import { classifyCandidate, indexListed } from "./candidates.ts";
import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { errorResponse } from "../_shared/errorResponse.ts";
import { fetchWithTimeout } from "../_shared/fetchWithTimeout.ts";
import { requireAdminOrApiKey } from "../_shared/apiKeyAuth.ts";
import { checkRateLimitPersistent } from "../_shared/rateLimit.ts";
import { buildDoNotIngestList, isDoNotIngest, loadDoNotIngest } from "../_shared/restaurantDoNotIngest.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

interface GooglePlacesSearchRequest {
  location: string;
  radius: number;
  offset?: number;
}

interface GooglePlacesResult {
  place_id: string;
  name: string;
  formatted_address: string;
  business_status: string;
  rating?: number;
  user_ratings_total?: number;
  // Places API (New) returns an enum string such as "PRICE_LEVEL_MODERATE".
  price_level?: string;
  types: string[];
  opening_hours?: {
    open_now: boolean;
  };
  photos?: Array<{
    photo_reference: string;
    height: number;
    width: number;
  }>;
  formatted_phone_number?: string;
  website?: string;
}

interface GooglePlace {
  place_id: string;
  name: string;
  formatted_address: string;
  business_status: string;
  types: string[];
}

const MAX_SEARCHES_PER_WINDOW = 30;
const MAX_RADIUS_METERS = 50000;

serve(async (req) => {
  // Handle CORS preflight requests
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  // Every call spends Google Geocoding and Places quota on the site's key, so
  // only the admin tool (an admin JWT) or a machine key may make one.
  const authFailure = await requireAdminOrApiKey(req, corsHeaders);
  if (authFailure) return authFailure;

  const rateLimit = await checkRateLimitPersistent(req, {
    endpoint: "search-new-restaurants",
    max: MAX_SEARCHES_PER_WINDOW,
    windowMs: 15 * 60 * 1000,
  });
  if (!rateLimit.success) {
    return new Response(
      JSON.stringify({ error: "Too many searches. Try again in a few minutes." }),
      { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }

  try {
    const body: Partial<GooglePlacesSearchRequest> = await req.json().catch(() => ({}));
    const location = typeof body.location === "string" ? body.location.trim() : "";
    const radius = Number(body.radius);
    const offset = Number.isFinite(Number(body.offset)) ? Number(body.offset) : 0;
    if (!location || location.length > 200 || !Number.isFinite(radius) || radius <= 0) {
      return new Response(
        JSON.stringify({ error: "location (up to 200 characters) and a positive radius are required" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }
    // Places searchNearby refuses anything above 50 km; clamp rather than
    // spend a geocode call on a request that can't succeed.
    const searchRadius = Math.min(radius, MAX_RADIUS_METERS);

    const GOOGLE_API_KEY = globalThis.Deno?.env?.get("GOOGLE_SEARCH_API");
    if (!GOOGLE_API_KEY) {
      throw new Error("Google API key not configured");
    }

    // Initialize Supabase client
    const supabaseUrl = globalThis.Deno?.env?.get("SUPABASE_URL") ?? "";
    const supabaseAnonKey =
      globalThis.Deno?.env?.get("SUPABASE_ANON_KEY") ?? "";
    const supabase = createClient(supabaseUrl, supabaseAnonKey);
    // The blacklist is admin-only (WEB-SEC-074): its rows name the
    // admin who blocked each place (blocked_by), so it has no public read.
    // requireAdminOrApiKey above has already vetted the caller, and an API-key
    // caller carries no user JWT to read it with, so this one read uses the
    // service role.
    const serviceClient = createClient(
      supabaseUrl,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    );

    console.log(
      "Starting search for location:",
      location,
      "radius:",
      radius,
      "offset:",
      offset
    );
    console.log("API key configured:", GOOGLE_API_KEY ? "Yes" : "No");

    // First, geocode the location to get coordinates
    const geocodeUrl = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(
      location
    )}&key=${GOOGLE_API_KEY}`;

    console.log("Geocoding URL:", geocodeUrl.replace(GOOGLE_API_KEY, "***"));

    const geocodeResponse = await fetchWithTimeout(geocodeUrl);

    if (!geocodeResponse.ok) {
      console.error(
        "Geocode response not OK:",
        geocodeResponse.status,
        geocodeResponse.statusText
      );
      throw new Error(
        `Geocoding request failed with status: ${geocodeResponse.status}`
      );
    }

    const geocodeData = await geocodeResponse.json();
    console.log("Geocode response status:", geocodeData.status);
    console.log("Geocode results count:", geocodeData.results?.length || 0);

    if (geocodeData.status !== "OK") {
      console.error(
        "Geocoding API error:",
        geocodeData.status,
        geocodeData.error_message
      );
      throw new Error(
        `Geocoding API error: ${geocodeData.status} - ${
          geocodeData.error_message || "Unknown error"
        }`
      );
    }

    if (!geocodeData.results?.length) {
      throw new Error("Could not geocode location - no results returned");
    }

    const { lat, lng } = geocodeData.results[0].geometry.location;
    console.log("Geocoded coordinates:", lat, lng);

    // Search for restaurants using Places API (New)
    const placesUrl = `https://places.googleapis.com/v1/places:searchNearby`;
    console.log("Places search URL (New API):", placesUrl);

    const placesRequestBody = {
      includedTypes: ["restaurant"],
      maxResultCount: 20,
      locationRestriction: {
        circle: {
          center: {
            latitude: lat,
            longitude: lng,
          },
          radius: searchRadius,
        },
      },
      languageCode: "en",
      // Add ranking preference to get more diverse results
      rankPreference: offset > 0 ? "DISTANCE" : "POPULARITY",
    };

    const placesResponse = await fetchWithTimeout(placesUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": GOOGLE_API_KEY,
        "X-Goog-FieldMask":
          "places.id,places.displayName,places.formattedAddress,places.businessStatus,places.rating,places.userRatingCount,places.priceLevel,places.types,places.currentOpeningHours,places.nationalPhoneNumber,places.websiteUri",
      },
      body: JSON.stringify(placesRequestBody),
    });

    if (!placesResponse.ok) {
      console.error(
        "Places response not OK:",
        placesResponse.status,
        placesResponse.statusText
      );
      const errorText = await placesResponse.text();
      console.error("Places API error response:", errorText);
      throw new Error(
        `Places API request failed with status: ${placesResponse.status} - ${errorText}`
      );
    }

    const placesData = await placesResponse.json();
    console.log("Places API response received");
    console.log("Places found:", placesData.places?.length || 0);
    console.log("First place sample:", placesData.places?.[0]);

    if (!placesData.places) {
      console.log("No places found in response");
      placesData.places = [];
    }

    // Get existing restaurants from database to avoid duplicates
    console.log("Fetching existing restaurants from database...");
    const { data: existingRestaurants, error: dbError } = await supabase
      .from("restaurants")
      .select("name, location, google_place_id")
      // Every live listing, with or without a place id: a same-name row
      // without one may be this place unlinked, and the admin should see it.
      .neq("is_merged", true);

    if (dbError) {
      console.error("Error fetching existing restaurants:", dbError);
      // Continue without filtering if database error
    }

    const listed = indexListed(existingRestaurants ?? []);
    const existingPlaceIds = listed.placeIds;
    console.log(
      "Found",
      existingPlaceIds.size,
      "existing restaurants in database"
    );

    // The do-not-ingest list (WEB-FEAT-103): places blocked in these tools
    // and every listing an admin hid. This function only proposes candidates
    // and an admin chooses which to add, so a failed read is logged and the
    // search goes on unfiltered, as it always has.
    console.log("Fetching the do-not-ingest list...");
    const doNotIngest = await loadDoNotIngest(serviceClient);
    if (doNotIngest.error) {
      console.error("Error fetching blacklist:", doNotIngest.error);
    }
    const blacklist = doNotIngest.list ?? buildDoNotIngestList([]);
    console.log(
      "Do-not-ingest entries:",
      blacklist.placeIds.size,
      "by place_id,",
      blacklist.names.size,
      "by name"
    );

    // Filter out fast food chains and already existing restaurants
    const filteredRestaurants = placesData.places.filter((place: any) => {
      // Skip fast food chains (common chain indicators)
      const fastFoodChains = [
        "mcdonald",
        "burger king",
        "kfc",
        "taco bell",
        "subway",
        "pizza hut",
        "domino",
        "papa john",
        "wendys",
        "arbys",
        "dairy queen",
        "sonic",
        "popeyes",
        "chipotle",
        "panera",
        "jimmy john",
        "starbucks",
        "dunkin",
        "casey's",
        "kwik trip",
        "hy-vee",
        "walmart",
        "target",
      ];

      const nameLower = (
        place.displayName?.text ||
        place.displayName ||
        place.name ||
        ""
      ).toLowerCase();

      const isChain = fastFoodChains.some((chain) => nameLower.includes(chain));

      // Only include actual restaurants (not just food)
      const isRestaurant = place.types?.includes("restaurant") || false;

      // Already listed means the same place id. A same-name result is another
      // location and is kept (candidates.ts).
      const isExisting = classifyCandidate(place.id, nameLower, listed).kind === "listed";

      // Check if restaurant is blacklisted
      const isBlacklisted = isDoNotIngest(blacklist, { name: nameLower, google_place_id: place.id });

      console.log(
        `Filtering ${nameLower}: chain=${isChain}, restaurant=${isRestaurant}, existing=${isExisting}, blacklisted=${isBlacklisted}, operational=${
          place.businessStatus === "OPERATIONAL"
        }`
      );

      return (
        !isChain &&
        isRestaurant &&
        !isExisting &&
        !isBlacklisted &&
        place.businessStatus === "OPERATIONAL"
      );
    });

    // Convert the new API format to our expected format
    const detailedRestaurants: GooglePlacesResult[] = filteredRestaurants.map(
      (place: any) => {
        const mapped = {
          place_id: place.id,
          name:
            place.displayName?.text ||
            place.displayName ||
            place.name ||
            "Unknown Restaurant",
          formatted_address: place.formattedAddress,
          business_status: place.businessStatus,
          rating: place.rating,
          user_ratings_total: place.userRatingCount,
          price_level: place.priceLevel,
          types: place.types || [],
          opening_hours: place.currentOpeningHours
            ? {
                open_now: place.currentOpeningHours.openNow,
              }
            : undefined,
          formatted_phone_number: place.nationalPhoneNumber,
          website: place.websiteUri,
          // Listings that share this name: another location, or this place
          // listed without a place id. Empty for a name we do not carry.
          same_name_listings: (() => {
            const v = classifyCandidate(place.id, place.displayName?.text || place.displayName || place.name, listed);
            return v.kind === "new" ? v.sameNameListings : [];
          })(),
        };
        console.log("Mapped restaurant:", mapped);
        return mapped;
      }
    );

    console.log(
      `Filtered results: ${filteredRestaurants.length} new restaurants found (${placesData.places.length} total places returned)`
    );

    return new Response(
      JSON.stringify({
        restaurants: detailedRestaurants,
        total_found: filteredRestaurants.length,
        total_places_searched: placesData.places.length,
        offset: offset,
        existing_restaurants_count: existingPlaceIds.size,
        has_more: placesData.places.length === 20, // Suggest there might be more if we got max results
      }),
      {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 200,
      }
    );
  } catch (error) {
    console.error("Error in search-new-restaurants function:", error);
    console.error("Error details:", {
      message: error.message,
      stack: error.stack,
      name: error.name,
    });

    return errorResponse(error, {
      status: 500,
      headers: corsHeaders,
      clientMessage: "An unexpected error occurred",
      logContext: "search-new-restaurants",
    });
  }
});
