/**
 * track-ad-event — the only way an ad impression or click gets recorded on web.
 *
 * WEB-ADS-002. src/lib/tracking.ts inserted straight into ad_impressions and
 * ad_clicks from the browser. Neither table has an INSERT policy in any
 * migration, so every one of those writes was refused by RLS and every
 * advertiser dashboard read zero. The client's own frequency cap SELECTed the
 * same tables and failed the same way, so it capped nothing, and useActiveAds
 * passed p_session_id: null, which switched off the server cap inside
 * get_active_ads as well. An advertiser was billed for a product with no
 * reporting and no frequency control.
 *
 * The write happens here, on the service role, so RLS is satisfied by design
 * rather than by opening those tables to anonymous callers -- which is what a
 * client-side insert would have required, and which would have let anyone
 * inflate any advertiser's numbers.
 *
 * WHAT THIS REFUSES TO RECORD
 *   - a campaign that is not active, or a creative that belongs to a different
 *     campaign: billing data must not accrue against something nobody bought;
 *   - a request whose User-Agent looks like a crawler. Bots render ads and
 *     would otherwise be billed as reach.
 * Both refusals answer 200. A tracking endpoint that tells the caller it
 * declined is a tracking endpoint that teaches a caller how not to be declined.
 *
 * IDEMPOTENCY: client_event_id is a uuid the browser mints per event, and the
 * unique indexes from 20260823000003 make a retry a no-op. Without it a flaky
 * network turned one impression into several, and every one of them was
 * billable.
 *
 * NEWSLETTER SPONSOR LINK: GET ?sponsor=<campaign id> counts a click from the
 * weekly digest and redirects to the advertiser (LEAP-001, ./sponsorClick.ts).
 * A mail client sends no Authorization header, which is why config.toml sets
 * verify_jwt = false for this function.
 *
 * MOBILE IS NOT CHANGED. iOS and Android keep writing to the tables directly,
 * per this story's constraint. Their writes are refused by the same RLS that
 * refused the browser's, so their analytics stay at zero until they move to
 * this endpoint -- stated plainly here because "web is fixed" is easy to read
 * as "ad tracking is fixed".
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';
import { handleCors, getCorsHeaders } from '../_shared/cors.ts';
import { checkRateLimitPersistent } from '../_shared/rateLimit.ts';
import { isOpaqueKey, serviceKey } from '../_shared/supabaseKeys.ts';
import { fetchWithTimeout } from '../_shared/fetchWithTimeout.ts';
import { getSiteUrl } from '../_shared/siteUrl.ts';
import { handleSponsorClick } from './sponsorClick.ts';
import {
  clampTrackingText,
  looksAutomated,
  resolveClickImpressionId,
  TRACKING_TEXT_MAX,
  UUID_RE,
  type ImpressionOwner,
} from '../_shared/adEventFilters.ts';

Deno.serve(async (req) => {
  const corsResponse = handleCors(req);
  if (corsResponse) return corsResponse;

  const origin = req.headers.get('origin') || undefined;
  const corsHeaders = getCorsHeaders(origin);
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });

  if ((req.method === 'GET' || req.method === 'HEAD') && new URL(req.url).searchParams.has('sponsor')) {
    return sponsorClick(req);
  }

  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  try {
    const body = await req.json().catch(() => ({}));
    const {
      kind,
      campaign_id: campaignId,
      creative_id: creativeId,
      placement_type: placementType,
      session_id: sessionId,
      client_event_id: clientEventId,
      page_url: pageUrl,
      referrer_url: referrerUrl,
      impression_id: impressionId,
    } = body ?? {};

    // One page view legitimately produces a handful of these; a flood is abuse.
    // Persistent, because the in-memory count reset on every cold start and was
    // per isolate, so a flood spread across instances never reached it. Keyed
    // by client IP and campaign: inflating one advertiser's numbers is the
    // abuse, and a page showing several campaigns should not share one budget.
    // A malformed campaign id shares one bucket per IP rather than escaping the
    // limit. Limit and window unchanged (120 per 15 minutes).
    // Lowercased: UUID_RE is case-insensitive and Postgres reads every
    // spelling of a uuid as the same campaign, but the key is text, so
    // varying the case of one id gave the same IP a fresh bucket per spelling.
    const limitKey = UUID_RE.test(String(campaignId ?? '')) ? String(campaignId).toLowerCase() : 'invalid';
    const limited = await checkRateLimitPersistent(req, {
      endpoint: `track-ad-event:${limitKey}`,
      max: 120,
      message: 'Too many tracking events.',
    });
    if (!limited.success && limited.response) return limited.response;

    if (kind !== 'impression' && kind !== 'click') {
      return json({ error: 'kind must be "impression" or "click"' }, 400);
    }
    if (!UUID_RE.test(String(campaignId ?? '')) || !UUID_RE.test(String(creativeId ?? ''))) {
      return json({ error: 'campaign_id and creative_id must be uuids' }, 400);
    }

    const userAgent = req.headers.get('user-agent');

    // Recorded as accepted so a crawler learns nothing from the response.
    if (looksAutomated(userAgent)) {
      return json({ recorded: false, reason: 'automated' });
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      serviceKey(),
    );

    // The creative must exist, be approved, and belong to a campaign that is
    // actually running. Anything else is not billable reach.
    const { data: creative, error: creativeError } = await supabase
      .from('campaign_creatives')
      .select('id, campaign_id, is_approved, campaigns!inner(id, status)')
      .eq('id', creativeId)
      .eq('campaign_id', campaignId)
      .maybeSingle();

    if (creativeError) {
      console.error('[track-ad-event] creative lookup failed', creativeError);
      return json({ recorded: false, reason: 'lookup_failed' });
    }

    const campaignStatus = (creative as { campaigns?: { status?: string } } | null)?.campaigns?.status;
    if (!creative || creative.is_approved !== true || campaignStatus !== 'active') {
      return json({ recorded: false, reason: 'not_billable' });
    }

    // The caller's own id when it sent a session-scoped JWT; null for anonymous
    // traffic, which is most of it.
    let userId: string | null = null;
    const authHeader = req.headers.get('authorization');
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (token && !isOpaqueKey(token) && token !== Deno.env.get('SUPABASE_ANON_KEY')) {
      // WEB-CI-032: `error` was discarded. A failed token read is not the
      // same thing as anonymous traffic, but it was recorded as if it were -
      // the impression lands with user_id null, so the per-account frequency
      // cap and the attribution for a signed-in viewer are both quietly lost.
      // Anonymous is still the right fallback (an impression must be recorded
      // either way); it is no longer silent.
      const { data, error: userError } = await supabase.auth.getUser(token);
      if (userError) {
        console.warn("track-ad-event: token read failed, recording as anonymous:", userError.message);
      }
      userId = data?.user?.id ?? null;
    }

    const eventId = UUID_RE.test(String(clientEventId ?? '')) ? clientEventId : crypto.randomUUID();
    const today = new Date().toISOString().split('T')[0];

    if (kind === 'impression') {
      const { data, error } = await supabase
        .from('ad_impressions')
        .upsert(
          {
            campaign_id: campaignId,
            creative_id: creativeId,
            placement_type: placementType ?? null,
            user_id: userId,
            session_id: sessionId ?? null,
            // WEB-SEC-065: stored at a fixed maximum length, not whatever
            // the caller sent.
            user_agent: clampTrackingText(userAgent, TRACKING_TEXT_MAX.user_agent),
            page_url: clampTrackingText(pageUrl, TRACKING_TEXT_MAX.page_url),
            referrer_url: clampTrackingText(referrerUrl, TRACKING_TEXT_MAX.referrer_url),
            client_event_id: eventId,
            date: today,
          },
          { onConflict: 'client_event_id', ignoreDuplicates: true },
        )
        .select('id')
        .maybeSingle();

      if (error) {
        console.error('[track-ad-event] impression insert failed', error);
        return json({ recorded: false, reason: 'write_failed' });
      }
      return json({ recorded: true, id: data?.id ?? null, client_event_id: eventId });
    }

    // WEB-SEC-065: linked only to an impression of this same campaign and
    // creative; anything else is stored unlinked.
    const linkedImpressionId = await resolveClickImpressionId(
      impressionId,
      campaignId,
      creativeId,
      async (id) => {
        const { data, error: impressionError } = await supabase
          .from('ad_impressions')
          .select('campaign_id, creative_id')
          .eq('id', id)
          .maybeSingle();
        if (impressionError) {
          console.warn('[track-ad-event] impression lookup failed, click stored unlinked', impressionError.message);
          return null;
        }
        return (data as ImpressionOwner | null) ?? null;
      },
    );

    const { error } = await supabase.from('ad_clicks').upsert(
      {
        impression_id: linkedImpressionId,
        campaign_id: campaignId,
        creative_id: creativeId,
        client_event_id: eventId,
        date: today,
      },
      { onConflict: 'client_event_id', ignoreDuplicates: true },
    );

    if (error) {
      console.error('[track-ad-event] click insert failed', error);
      return json({ recorded: false, reason: 'write_failed' });
    }
    return json({ recorded: true, client_event_id: eventId });
  } catch (err) {
    console.error('[track-ad-event] unhandled', err);
    // Never fail a page because a metric did not land.
    return json({ recorded: false, reason: 'error' });
  }
});

/** The weekly digest's sponsor link. A reader is waiting, so no call may hang. */
function sponsorClick(req: Request): Promise<Response> {
  const supabase = createClient(Deno.env.get('SUPABASE_URL') ?? '', serviceKey(), {
    auth: { persistSession: false },
    global: { fetch: (input: string | URL | Request, init?: RequestInit) => fetchWithTimeout(input, init, 5000) },
  });
  return handleSponsorClick(req, {
    siteUrl: getSiteUrl(),
    target: (campaignId) => supabase.rpc('newsletter_sponsor_click_target', { p_campaign_id: campaignId }),
    underLimit: async (campaignId) =>
      (await checkRateLimitPersistent(req, { endpoint: `track-ad-event:${campaignId}`, max: 120 })).success,
    record: (click) => supabase.from('ad_clicks').insert(click),
  });
}
