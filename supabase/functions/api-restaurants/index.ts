import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { serve } from "https://deno.land/std@0.200.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { handleCors, addCorsHeaders } from "../_shared/cors.ts";
import { checkRateLimit, addRateLimitHeaders } from "../_shared/rateLimit.ts";
import { validateQueryParams } from "../_shared/validation.ts";
import { publicKey } from "../_shared/supabaseKeys.ts";
import {
  API_RESTAURANT_COLUMNS,
  applyApiRestaurantFilters,
  type ApiRestaurantParams,
  type ApiRestaurantRow,
  formatApiRestaurant,
} from "./query.ts";

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const supabaseKey = publicKey();

serve(async (req) => {
  // Handle CORS preflight
  const corsResponse = handleCors(req);
  if (corsResponse) {
    return corsResponse;
  }

  // Check rate limit (100 requests per 15 minutes per IP)
  const rateLimitResult = checkRateLimit(req, {
    windowMs: 15 * 60 * 1000,
    max: 100,
  });

  if (!rateLimitResult.success) {
    return addCorsHeaders(rateLimitResult.response!);
  }

  try {
    const url = new URL(req.url);
    const pathname = url.pathname;
    const supabase = createClient(supabaseUrl, supabaseKey);

    // GET /api-restaurants - List/search restaurants
    if (req.method === "GET" && !pathname.includes("/restaurants/")) {
      // Validate query parameters
      const validationResult = validateQueryParams(url, {
        limit: { type: 'number', min: 1, max: 100, default: 20 },
        offset: { type: 'number', min: 0, max: 10000, default: 0 },
        cuisine: { type: 'string', max: 50 },
        city: { type: 'string', max: 100 },
        location: { type: 'string', max: 100 },
        search: { type: 'string', max: 200 },
        term: { type: 'string', max: 200 },
        price: { type: 'string', max: 10 },
        price_range: { type: 'string', max: 10 },
        status: { type: 'string', max: 20 },
      });

      if (!validationResult.success) {
        const errorResponse = new Response(
          JSON.stringify({ error: 'Invalid parameters', details: validationResult.errors }),
          {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          }
        );
        return addRateLimitHeaders(addCorsHeaders(errorResponse), rateLimitResult);
      }

      const params = validationResult.data!;

      const query = applyApiRestaurantFilters(
        supabase.from("restaurants").select(API_RESTAURANT_COLUMNS, { count: "exact" }),
        params as unknown as ApiRestaurantParams,
      );

      const { data, error, count } = await query;

      if (error) throw error;

      // Format response
      const restaurants = ((data || []) as unknown as ApiRestaurantRow[]).map(formatApiRestaurant);

      const response = new Response(
        JSON.stringify({
          restaurants,
          pagination: {
            total: count || 0,
            limit: params.limit,
            offset: params.offset,
            hasMore: (params.offset + params.limit) < (count || 0),
          },
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      );

      return addRateLimitHeaders(addCorsHeaders(response), rateLimitResult);
    }

    // Method not allowed
    const response = new Response(
      JSON.stringify({ error: "Method not allowed" }),
      {
        status: 405,
        headers: { "Content-Type": "application/json" },
      }
    );

    return addRateLimitHeaders(addCorsHeaders(response), rateLimitResult);

  } catch (error) {
    console.error("Error in api-restaurants:", error);

    // Sanitized: full error logged above; clients get a generic message.
    const response = new Response(
      JSON.stringify({
        error: "Internal server error",
      }),
      {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }
    );

    return addRateLimitHeaders(addCorsHeaders(response), rateLimitResult);
  }
});
