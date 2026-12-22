import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { requireAdminOrApiKey } from "../_shared/apiKeyAuth.ts";
import {
  HOTEL_AFFILIATE_PROGRAMMES,
  hotelAffiliateUrl,
  isImpactTrackingLink,
} from "../_shared/hotelAffiliates.ts";
import { serviceKey } from "../_shared/supabaseKeys.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

/**
 * Writes hotels.affiliate_url: impact.com links that open the hotel's own page.
 *
 * Brands, link format and secret names are in _shared/hotelAffiliates.ts. A
 * brand whose HOTEL_IMPACT_LINK_* secret is missing is skipped, so with no
 * secrets this writes nothing.
 */
serve(async (req) => {
  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  // Runs as service_role and had no caller check. verify_jwt is not a gate:
  // it defaults to true, and true only means "a valid Supabase JWT" - which
  // the publishable anon key is, in every client bundle.
  //
  // Every caller is admin-gated already: HotelManager, mounted at
  // /admin/hotels behind <ProtectedRoute requireAdmin>. No cron job posts here.
  // So the route assumed admin and the server did not enforce it; the admin
  // JWT that functions.invoke sends is what requireAdminOrApiKey checks.
  const authFailure = await requireAdminOrApiKey(req, corsHeaders);
  if (authFailure) return authFailure;

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseServiceKey = serviceKey();
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // Parse request body (optional filters)
    let hotelId: string | null = null;
    let hotelIds: string[] | null = null;
    let brandParent: string | null = null;

    if (req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      hotelId = body.hotel_id || null;
      // Bulk variant added for the admin HotelManager regen action
      // (ADMIN-HOTEL-003). Accepts an array of hotel UUIDs.
      hotelIds = Array.isArray(body.hotel_ids) ? body.hotel_ids : null;
      brandParent = body.brand_parent || null;
    }

    // Build query
    let query = supabase
      .from("hotels")
      .select("id, name, website, brand_parent, affiliate_url")
      .eq("is_active", true);

    if (hotelIds && hotelIds.length > 0) {
      query = query.in("id", hotelIds);
    } else if (hotelId) {
      query = query.eq("id", hotelId);
    }
    if (brandParent) {
      query = query.eq("brand_parent", brandParent);
    }

    // Only process hotels with a website and brand_parent
    query = query.not("website", "is", null).not("brand_parent", "is", null);

    const { data: hotels, error: fetchError } = await query;

    if (fetchError) {
      throw new Error(`Failed to fetch hotels: ${fetchError.message}`);
    }

    if (!hotels || hotels.length === 0) {
      return new Response(
        JSON.stringify({
          success: true,
          message: "No hotels to process",
          updated: 0,
          skipped: 0,
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    let updated = 0;
    let skipped = 0;
    const results: Array<{
      id: string;
      name: string;
      brand_parent: string;
      affiliate_url: string | null;
      status: string;
    }> = [];

    for (const hotel of hotels) {
      const link = hotelAffiliateUrl(
        hotel,
        (name) => Deno.env.get(name),
      );

      if (link.url !== null) {
        const affiliateUrl = link.url;
        const { error: updateError } = await supabase
          .from("hotels")
          .update({
            affiliate_url: affiliateUrl,
            affiliate_provider: link.provider,
            // Tracking column added by 20260520000001 — used by the admin
            // HotelManager "Last regen" column.
            affiliate_url_updated_at: new Date().toISOString(),
          })
          .eq("id", hotel.id);

        if (updateError) {
          results.push({
            id: hotel.id,
            name: hotel.name,
            brand_parent: hotel.brand_parent,
            affiliate_url: null,
            status: `error: ${updateError.message}`,
          });
          skipped++;
        } else {
          results.push({
            id: hotel.id,
            name: hotel.name,
            brand_parent: hotel.brand_parent,
            affiliate_url: affiliateUrl,
            status: "updated",
          });
          updated++;
        }
      } else {
        results.push({
          id: hotel.id,
          name: hotel.name,
          brand_parent: hotel.brand_parent,
          affiliate_url: null,
          status: `skipped - ${link.reason}`,
        });
        skipped++;
      }
    }

    return new Response(
      JSON.stringify({
        success: true,
        message: `Processed ${hotels.length} hotels: ${updated} updated, ${skipped} skipped`,
        updated,
        skipped,
        results,
        configured_brands: HOTEL_AFFILIATE_PROGRAMMES
          .filter((p) => isImpactTrackingLink(Deno.env.get(p.trackingLinkEnv)))
          .map((p) => p.name),
        unconfigured_brands: HOTEL_AFFILIATE_PROGRAMMES
          .filter((p) => !isImpactTrackingLink(Deno.env.get(p.trackingLinkEnv)))
          .map((p) => p.name),
      }),
      {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (error) {
    return new Response(
      JSON.stringify({
        success: false,
        error: error.message,
      }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
});
