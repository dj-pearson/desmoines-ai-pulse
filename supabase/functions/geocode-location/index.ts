/**
 * SECURITY: verify_jwt = false
 * Reason: Public utility function that geocodes addresses using a free public API, no sensitive data involved
 * Alternative measures: Input validation on location strings, uses only public Nominatim API with no privileged access
 * Risk level: LOW
 */
import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { instrument } from "../_shared/instrument.ts"
import { checkRateLimitPersistent } from "../_shared/rateLimit.ts"
import { geocodeText } from "../_shared/geocodeText.ts"

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(instrument("geocode-location", async (req) => {
  console.log(`Geocode request: ${req.method} ${req.url}`);
  
  // Handle CORS preflight requests
  if (req.method === 'OPTIONS') {
    console.log('Handling CORS preflight');
    return new Response(null, { headers: corsHeaders });
  }

  // Generous per-IP rate limit: this is verify_jwt=false and proxies a free
  // public API (Nominatim) that has its own usage policy, so throttle abuse.
  // Fails OPEN on a rate-limit DB miss so geocoding never breaks.
  const rl = await checkRateLimitPersistent(req, {
    endpoint: "geocode-location",
    windowMs: 60_000,
    max: 60,
    message: "Too many geocoding requests. Please try again shortly.",
  });
  if (!rl.success && rl.response) {
    const headers = new Headers(rl.response.headers);
    for (const [k, v] of Object.entries(corsHeaders)) headers.set(k, v);
    return new Response(rl.response.body, { status: rl.response.status, headers });
  }

  try {
    const body = await req.text();
    console.log(`Request body: ${body}`);
    
    let parsedBody;
    try {
      parsedBody = JSON.parse(body);
    } catch (parseError) {
      console.error('JSON parse error:', parseError);
      return new Response(
        JSON.stringify({ error: "Invalid JSON in request body" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }
    
    const { location } = parsedBody;
    console.log(`Geocoding location: ${location}`);

    if (!location) {
      return new Response(
        JSON.stringify({ error: "Location is required" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      )
    }

    const result = await geocodeText(location);
    if (result) {
      return new Response(
        JSON.stringify(result),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    console.log(`No coordinates found for location after trying all strategies: ${location}`);
    return new Response(
      JSON.stringify({ error: "No coordinates found for the location" }),
      { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (error) {
    // Sanitized: full error logged server-side; generic message to clients.
    console.error(`Geocoding error:`, error);
    return new Response(
      JSON.stringify({ error: "Geocoding failed" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    )
  }
}))
