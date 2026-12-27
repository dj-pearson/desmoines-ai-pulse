import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { serve } from "https://deno.land/std@0.200.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { handleCors, addCorsHeaders } from "../_shared/cors.ts";
import { checkRateLimit, addRateLimitHeaders } from "../_shared/rateLimit.ts";
import { validateQueryParams } from "../_shared/validation.ts";
import { applyEventListFilters, applyEventVisibility, readWithEventStatus } from "./listQuery.ts";
import { eventStatusOf } from "../_shared/eventStatus.ts";
import { publicKey } from "../_shared/supabaseKeys.ts";

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const supabaseKey = publicKey();

const LIST_COLUMNS =
  "id, title, date, end_date, event_start_local, location, venue, price, category, enhanced_description, original_description, image_url, source_url, event_start_utc, city, latitude, longitude, is_featured";

/** Stated because a column list held in a variable gives supabase-js no row type. */
interface ListAnswer {
  // deno-lint-ignore no-explicit-any
  data: Record<string, any>[] | null;
  error: { code?: string; message?: string } | null;
  count: number | null;
}

/**
 * The wall-clock time an event starts, as HH:MM.
 *
 * The response has always carried a `time` key sourced from events.time, and
 * THAT COLUMN HAS NEVER EXISTED - the list select 42703d on it, so this
 * endpoint returned an error rather than events. No consumer has ever received
 * a value for it, which is what makes changing where it comes from safe: there
 * is no shipped expectation to break (CLAUDE.md response-field rule).
 *
 * event_start_local is the timezone-correct wall clock; event_start_utc is
 * already exposed separately for anyone who wants the instant.
 */
function localStartTime(startLocal: string | null | undefined): string | null {
  if (!startLocal) return null;
  const m = /T(\d{2}:\d{2})/.exec(startLocal);
  return m ? m[1] : null;
}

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

    // THE DETAIL BRANCH WAS UNREACHABLE. Routing tested
    // `!pathname.includes("/events/")` for the list, and the request path is
    // /api-events/<id> - which contains "-events/", never "/events/". So every
    // request, id or not, fell into the list branch and /api-events/<id>
    // returned a paginated list rather than one event. It was invisible
    // because the list branch 500s on its own (see the select below), so both
    // shapes failed identically.
    //
    // The trailing segment after the function name is the id, or nothing. That
    // is the actual question, and it does not depend on a substring that a
    // rename could break again.
    const segments = pathname.split("/").filter(Boolean);
    const fnIndex = segments.lastIndexOf("api-events");
    const eventIdSegment = fnIndex === -1 ? undefined : segments[fnIndex + 1];
    const supabase = createClient(supabaseUrl, supabaseKey);

    // GET /api-events - List events
    if (req.method === "GET" && !eventIdSegment) {
      // Validate query parameters
      const validationResult = validateQueryParams(url, {
        limit: { type: 'number', min: 1, max: 100, default: 20 },
        offset: { type: 'number', min: 0, max: 10000, default: 0 },
        category: { type: 'string', max: 50 },
        location: { type: 'string', max: 100 },
        city: { type: 'string', max: 100 },
        search: { type: 'string', max: 200 },
        start_date: { type: 'string', max: 10 },
        end_date: { type: 'string', max: 10 },
        status: { type: 'string', max: 20, default: 'live' },
      });

      if (!validationResult.success) {
        const errorResponse = new Response(
          JSON.stringify({
            success: false,
            error: 'Invalid parameters',
            details: validationResult.errors
          }),
          {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          }
        );
        return addRateLimitHeaders(addCorsHeaders(errorResponse), rateLimitResult);
      }

      const params = validationResult.data!;

      // Visibility, the Central-time date window (with the running arm),
      // category, location and search all live in listQuery.ts, which the
      // suite next to it covers offline. WEB-FEAT-078.
      const { data, error, count } = await readWithEventStatus<ListAnswer>(LIST_COLUMNS, (columns) =>
        applyEventListFilters(
          supabase.from("events").select(columns, { count: "exact" }),
          {
            category: params.category,
            location: params.location || params.city,
            search: params.search,
            start_date: params.start_date,
            end_date: params.end_date,
          },
        )
          .order("date", { ascending: true })
          .range(params.offset, params.offset + params.limit - 1) as unknown as PromiseLike<ListAnswer>);

      if (error) throw error;

      // Format response
      const events = (data || []).map((event) => ({
        id: event.id,
        title: event.title,
        date: event.date,
        // Added for WEB-FEAT-078: the list now includes runs that started
        // before the requested window, and this is how a caller tells one.
        end_date: event.end_date ?? null,
        time: localStartTime(event.event_start_local),
        venue: event.venue,
        location: event.location,
        city: event.city,
        price: event.price,
        category: event.category,
        description: event.enhanced_description || event.original_description,
        image_url: event.image_url,
        // events has source_url, never event_url. Same story as `time`.
        event_url: event.source_url,
        coordinates:
          event.latitude && event.longitude
            ? {
                latitude: event.latitude,
                longitude: event.longitude,
              }
            : null,
        is_featured: event.is_featured,
        event_status: eventStatusOf(event),
      }));

      const response = new Response(
        JSON.stringify({
          success: true,
          data: events,
          pagination: {
            total: count || 0,
            limit: params.limit,
            offset: params.offset,
            has_more: params.offset + params.limit < (count || 0),
          },
        }),
        {
          headers: { "Content-Type": "application/json" },
          status: 200,
        }
      );

      return addRateLimitHeaders(addCorsHeaders(response), rateLimitResult);
    }

    // GET /api-events/{id} - Get event details
    if (req.method === "GET" && eventIdSegment) {
      const eventId = eventIdSegment;

      // A merged, hidden or archived event is a 404 here, as it is on the
      // site. It was served in full before WEB-FEAT-078.
      const { data, error } = await applyEventVisibility(
        supabase.from("events").select("*"),
      )
        .eq("id", eventId)
        .single();

      if (error) {
        if (error.code === "PGRST116") {
          const errorResponse = new Response(
            JSON.stringify({
              success: false,
              error: "Event not found",
            }),
            {
              headers: { "Content-Type": "application/json" },
              status: 404,
            }
          );
          return addRateLimitHeaders(addCorsHeaders(errorResponse), rateLimitResult);
        }
        throw error;
      }

      const event = {
        id: data.id,
        title: data.title,
        date: data.date,
        end_date: data.end_date ?? null,
        time: localStartTime(data.event_start_local),
        venue: data.venue,
        location: data.location,
        city: data.city,
        price: data.price,
        category: data.category,
        description: data.enhanced_description || data.original_description,
        image_url: data.image_url,
        event_url: data.source_url,
        event_start_utc: data.event_start_utc,
        coordinates:
          data.latitude && data.longitude
            ? {
                latitude: data.latitude,
                longitude: data.longitude,
              }
            : null,
        is_featured: data.is_featured,
        event_status: eventStatusOf(data),
        ai_writeup: data.ai_writeup,
        source: data.source,
      };

      const response = new Response(
        JSON.stringify({
          success: true,
          data: event,
        }),
        {
          headers: { "Content-Type": "application/json" },
          status: 200,
        }
      );

      return addRateLimitHeaders(addCorsHeaders(response), rateLimitResult);
    }

    // Method not allowed
    const methodNotAllowedResponse = new Response(
      JSON.stringify({
        success: false,
        error: "Method not allowed",
      }),
      {
        headers: { "Content-Type": "application/json" },
        status: 405,
      }
    );

    return addRateLimitHeaders(addCorsHeaders(methodNotAllowedResponse), rateLimitResult);
  } catch (error) {
    console.error("API Error:", error);

    // Sanitized: never return internal error detail to clients (full error is
    // logged above). Shape (success:false) + status preserved for backward compat.
    const errorResponse = new Response(
      JSON.stringify({
        success: false,
        error: "Internal server error",
      }),
      {
        headers: { "Content-Type": "application/json" },
        status: 500,
      }
    );

    return addRateLimitHeaders(addCorsHeaders(errorResponse), rateLimitResult);
  }
});
