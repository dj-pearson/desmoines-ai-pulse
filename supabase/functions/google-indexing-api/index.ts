/**
 * Google Indexing API Edge Function
 *
 * Submits URLs to Google's Indexing API for faster crawling/indexing.
 * Uses a service account credential stored in the GOOGLE_SERVICE_ACCOUNT_JSON secret.
 *
 * Reference: https://developers.google.com/search/apis/indexing-api/v3/prereqs
 *
 * Request body:
 *   { "urls": string[], "type": "URL_UPDATED" | "URL_DELETED" }
 *
 * SECURITY: verify_jwt = true (requires authenticated admin user)
 */

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders, handleCors, isOriginAllowed } from "../_shared/cors.ts";
import { checkRateLimit } from "../_shared/rateLimit.ts";
import { fetchWithTimeout } from "../_shared/fetchWithTimeout.ts";
import { requireAdminOrApiKey } from "../_shared/apiKeyAuth.ts";
import { assertionExchangeBody, GOOGLE_TOKEN_URL, signGoogleAssertion } from "../_shared/googleServiceAccount.ts";
import { serviceKey } from "../_shared/supabaseKeys.ts";

const INDEXING_API_ENDPOINT = "https://indexing.googleapis.com/v3/urlNotifications:publish";
const BATCH_ENDPOINT = "https://indexing.googleapis.com/batch";
const SCOPE = "https://www.googleapis.com/auth/indexing";

interface ServiceAccountKey {
  type: string;
  project_id: string;
  private_key_id: string;
  private_key: string;
  client_email: string;
  client_id: string;
  auth_uri: string;
  token_uri: string;
  auth_provider_x509_cert_url: string;
  client_x509_cert_url: string;
}

interface IndexingRequest {
  urls: string[];
  type?: "URL_UPDATED" | "URL_DELETED";
}

interface IndexingResult {
  url: string;
  status: "success" | "error";
  statusCode?: number;
  message?: string;
}

/**
 * Exchange a signed JWT for a Google OAuth2 access token
 */
async function getAccessToken(
  serviceAccount: ServiceAccountKey
): Promise<string> {
  const jwt = await signGoogleAssertion(serviceAccount, SCOPE);

  const response = await fetchWithTimeout(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: assertionExchangeBody(jwt),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Failed to get access token: ${response.status} ${errorText}`);
  }

  const data = await response.json();
  return data.access_token;
}

/**
 * Submit a single URL to the Google Indexing API
 */
async function submitUrl(
  url: string,
  type: "URL_UPDATED" | "URL_DELETED",
  accessToken: string
): Promise<IndexingResult> {
  try {
    const response = await fetchWithTimeout(INDEXING_API_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        url,
        type,
      }),
    });

    if (response.ok) {
      return { url, status: "success", statusCode: response.status };
    }

    const errorBody = await response.text();
    return {
      url,
      status: "error",
      statusCode: response.status,
      message: errorBody,
    };
  } catch (error) {
    return {
      url,
      status: "error",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

serve(async (req) => {
  // Handle CORS preflight
  const corsResponse = handleCors(req);
  if (corsResponse) return corsResponse;

  const origin = req.headers.get("origin") || undefined;
  const corsHeaders = getCorsHeaders(origin);

  // Rate limit: 30 write requests per 15 minutes
  const rateLimit = checkRateLimit(req, {
    max: 30,
    message: "Google Indexing API rate limit exceeded. Please try again later.",
  });
  if (!rateLimit.success) {
    return rateLimit.response!;
  }

  if (req.method !== "POST") {
    return new Response(
      JSON.stringify({ error: "Method not allowed" }),
      { status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }

  try {
    // WEB-SEC-023: was a hand-rolled gate on profiles.role keyed by the row PK.
    // Beyond locking real admins out, this is the endpoint WEB-SEO-011's daily
    // indexing submission depends on, so the failure was silent and structural.
    // requireAdminOrApiKey also accepts EDGE_FUNCTION_API_KEY, which is what
    // lets a scheduled job call it without a browser session.
    const authFailure = await requireAdminOrApiKey(req, corsHeaders);
    if (authFailure) return authFailure;

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseServiceKey = serviceKey();
    const supabaseClient = createClient(supabaseUrl, supabaseServiceKey);

    // Parse the service account JSON from environment
    const serviceAccountJson = Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON");
    if (!serviceAccountJson) {
      return new Response(
        JSON.stringify({
          error: "Google service account not configured. Set GOOGLE_SERVICE_ACCOUNT_JSON secret.",
        }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    let serviceAccount: ServiceAccountKey;
    try {
      serviceAccount = JSON.parse(serviceAccountJson);
    } catch {
      return new Response(
        JSON.stringify({ error: "Invalid GOOGLE_SERVICE_ACCOUNT_JSON format" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Parse request body
    const body: IndexingRequest = await req.json();
    const { urls, type = "URL_UPDATED" } = body;

    if (!urls || !Array.isArray(urls) || urls.length === 0) {
      return new Response(
        JSON.stringify({ error: "urls must be a non-empty array of URL strings" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Google Indexing API has a daily quota of 200 URLs
    if (urls.length > 200) {
      return new Response(
        JSON.stringify({
          error: "Maximum 200 URLs per request (Google daily quota limit)",
        }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Validate URL format
    for (const url of urls) {
      try {
        new URL(url);
      } catch {
        return new Response(
          JSON.stringify({ error: `Invalid URL: ${url}` }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
    }

    // Get access token
    const accessToken = await getAccessToken(serviceAccount);

    // Submit each URL
    const results: IndexingResult[] = [];
    for (const url of urls) {
      const result = await submitUrl(url, type, accessToken);
      results.push(result);
    }

    const successCount = results.filter((r) => r.status === "success").length;
    const errorCount = results.filter((r) => r.status === "error").length;

    return new Response(
      JSON.stringify({
        submitted: urls.length,
        success: successCount,
        errors: errorCount,
        results,
      }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (error) {
    console.error("Google Indexing API error:", error);
    return new Response(
      JSON.stringify({
        error: "Internal server error",
        message: error instanceof Error ? error.message : String(error),
      }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
});
