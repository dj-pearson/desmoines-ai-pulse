import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { requireAdminOrApiKey } from "../_shared/apiKeyAuth.ts";
import { serviceKey } from "../_shared/supabaseKeys.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

serve(async (req) => {
  // Handle CORS preflight requests
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  // Runs as service_role and had no caller check. verify_jwt defaults to
  // true, which only means "a valid Supabase JWT" - the publishable anon
  // key is one and ships in every client bundle.
  //
  // Callers, enumerated before guarding:
  //   NO caller anywhere - src/, migrations, other edge functions, workflows, ios/, android/, scripts/
  // requireAdminOrApiKey accepts EDGE_FUNCTION_API_KEY, the service-role
  // key and an admin JWT, so a manual or server-to-server call still works.
  const authFailure = await requireAdminOrApiKey(req, corsHeaders);
  if (authFailure) return authFailure;

  try {
    // Create Supabase client
    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      serviceKey()
    )

    console.log('Starting trending calculation...')

    // Call the stored procedure to calculate trending scores
    const { error } = await supabaseClient.rpc('calculate_trending_scores')

    if (error) {
      console.error('Error calculating trending scores:', error)
      return new Response(
        JSON.stringify({ error: 'Failed to calculate trending scores', details: error.message }), 
        {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        }
      )
    }

    console.log('Trending calculation completed successfully')

    return new Response(
      JSON.stringify({ 
        success: true, 
        message: 'Trending scores calculated successfully',
        timestamp: new Date().toISOString()
      }),
      { 
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      },
    )

  } catch (error) {
    console.error('Unexpected error:', error)
    return new Response(
      JSON.stringify({ error: 'Internal server error', details: error.message }),
      {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      },
    )
  }
})