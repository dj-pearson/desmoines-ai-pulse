/**
 * campaign-creative-review (WEB-AUTO-010)
 *
 * Auto-reviews ad creatives so advertisers get a verdict in seconds and the
 * owner only sees creatives the checks couldn't clear. Per creative:
 *   1. image loads + meets the placement's minimum dimensions,
 *   2. target URL is https and resolves (SSRF-guarded, no disallowed scheme),
 *   3. text passes a brand-safety check (Claude when configured),
 *   4. advertiser/campaign is in good standing.
 * THREE outcomes, not two (WEB-ADS-006):
 *   every check RAN and PASSED  -> is_approved=true, proceeds via the normal
 *                                  status flow.
 *   a check FAILED              -> unapproved, rejection_reason set, reasons in
 *                                  auto_review_reasons for AdminCampaigns.
 *   a check COULD NOT RUN       -> unapproved, rejection_reason NULL, the admin
 *                                  queue says what went unchecked.
 *
 * That third one is the whole of AC4 and it used to be an approval: brandSafe
 * returned safe:true with no ANTHROPIC_API_KEY, on an API error and on a throw,
 * so an unprovisioned environment put every creative live unmoderated. See
 * ./decision.ts.
 *
 * Every decision is audit-logged, with a distinct action for each of the three;
 * sweep mode records the auto-approval rate via the jobRunner.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { handleCors, getCorsHeaders } from '../_shared/cors.ts';
import { requireAdminOrApiKey } from '../_shared/apiKeyAuth.ts';
import { runJob } from '../_shared/jobRunner.ts';
import { fetchWithTimeout } from '../_shared/fetchWithTimeout.ts';
import { getAnthropicApiKey, lightweightModel, shapeClaudeRequest, extractClaudeText } from '../_shared/aiConfig.ts';
import { autoReviewOutcome, brandSafetyFinding, type BrandSafetyResult } from './decision.ts';
import { discardReviewCopy, publishReviewCopy, unpublishedPath } from './publish.ts';
import { serviceKey as resolveServiceKey } from '../_shared/supabaseKeys.ts';

// Minimum pixel dimensions per placement.
const MIN_DIMS: Record<string, { w: number; h: number }> = {
  // The smallest size src/lib/placementSpecs.ts sells for the slot.
  top_banner: { w: 320, h: 50 },
  below_fold: { w: 320, h: 50 },
  featured_spot: { w: 300, h: 250 },
  sponsored_listing: { w: 300, h: 250 },
  sidebar: { w: 160, h: 600 },
  newsletter_sponsor: { w: 280, h: 60 }, // a logo, shown at 140px
};

// deno-lint-ignore no-explicit-any
type Supa = any;

function isPrivateHost(host: string): boolean {
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host.endsWith('.local') ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  );
}

async function urlResolves(rawUrl: string): Promise<boolean> {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    if (isPrivateHost(u.hostname)) return false;
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 6000);
    try {
      let res = await fetchWithTimeout(rawUrl, { method: 'HEAD', redirect: 'follow', signal: ac.signal });
      if (!res.ok) res = await fetchWithTimeout(rawUrl, { method: 'GET', redirect: 'follow', signal: ac.signal });
      // A redirect that lands on a non-https URL is disallowed.
      if (res.url && !res.url.startsWith('https:')) return false;
      return res.ok;
    } finally {
      clearTimeout(t);
    }
  } catch {
    return false;
  }
}

async function imageLoads(rawUrl: string): Promise<boolean> {
  try {
    const u = new URL(rawUrl);
    if (isPrivateHost(u.hostname)) return false;
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 6000);
    try {
      const res = await fetchWithTimeout(rawUrl, { method: 'HEAD', signal: ac.signal });
      const type = res.headers.get('content-type') || '';
      return res.ok && type.startsWith('image/');
    } finally {
      clearTimeout(t);
    }
  } catch {
    return false;
  }
}

/**
 * Claude brand-safety check.
 *
 * `checked` is the part that matters (WEB-ADS-006). Every path below that
 * cannot reach the model returns checked:false, and ./decision.ts turns that
 * into "a human looks at it" rather than into an approval. It used to return
 * safe:true, so an environment with no ANTHROPIC_API_KEY - which is the default
 * one - auto-approved every creative on the site.
 *
 * Empty copy is `checked: true`: there is genuinely nothing to moderate, and a
 * creative whose title, description and CTA are all blank fails the checks that
 * are about having content.
 */
async function brandSafe(text: string): Promise<BrandSafetyResult> {
  const key = getAnthropicApiKey();
  if (!key) return { safe: false, checked: false, note: 'skipped (no ANTHROPIC_API_KEY)' };
  if (!text.trim()) return { safe: true, checked: true, note: 'empty' };
  try {
    const res = await fetchWithTimeout('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
      // The model comes from the model secrets (aiModel.ts); shapeClaudeRequest
      // raises the 10-token cap on a model that thinks before it answers.
      body: JSON.stringify(shapeClaudeRequest({
        model: lightweightModel(),
        max_tokens: 10,
        messages: [
          {
            role: 'user',
            content:
              `You are a brand-safety filter for a family-friendly local events site. ` +
              `Reply with exactly "SAFE" or "UNSAFE". Ad copy: """${text.slice(0, 1500)}"""`,
          },
        ],
      }, { lightweight: true })),
    }, 60_000);
    if (!res.ok) return { safe: false, checked: false, note: `claude error ${res.status}` };
    const data = await res.json();
    // content[0] can be a thinking block; read the first text block.
    const ex = extractClaudeText(data);
    const verdict = (ex.ok ? ex.text : '').toUpperCase();
    // A reply that is neither SAFE nor UNSAFE is not a verdict. Reading "not
    // UNSAFE" as safe made an empty or truncated response an approval.
    if (!verdict.includes('SAFE') && !verdict.includes('UNSAFE')) {
      return { safe: false, checked: false, note: `unreadable verdict: ${verdict.slice(0, 40) || '(empty)'}` };
    }
    const unsafe = verdict.includes('UNSAFE');
    return { safe: !unsafe, checked: true, note: unsafe ? 'flagged by Claude' : 'ok' };
  } catch (err) {
    return { safe: false, checked: false, note: `claude exception: ${err instanceof Error ? err.message : 'unknown'}` };
  }
}

/**
 * A URL the reviewer can actually fetch (WEB-LEGAL-011).
 *
 * A creative waiting for approval has its file at review_path in the private
 * ad-creatives-review bucket, so the URL has to be signed. That comes before
 * image_url, which on a re-review can still be the artwork being replaced.
 * This client holds the service-role key, so the signature always succeeds
 * where the object exists.
 */
async function reviewableImageUrl(supabase: Supa, creative: Record<string, unknown>): Promise<string | null> {
  const reviewPath = unpublishedPath(creative);
  if (!reviewPath) return (creative.image_url as string | null) || null;

  const { data, error } = await supabase.storage
    .from('ad-creatives-review')
    .createSignedUrl(reviewPath, 300);

  // null propagates to 'Missing creative image', which is the right verdict:
  // a creative whose file cannot be read is not reviewable.
  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}

// What the verdict is about, and the verdict it replaces. If any of it moved
// while the checks ran (they can take a minute), the advertiser edited the ad or
// another review got there first, and this verdict is about something else.
const JUDGED = [
  'title', 'description', 'link_url', 'cta_text', 'review_path', 'image_url',
  'placement_type', 'is_approved', 'auto_reviewed',
];

async function reviewOne(supabase: Supa, creative: Record<string, unknown>) {
  // Two lists, not one. `reasons` is what the advertiser can fix and becomes
  // rejection_reason; `unavailable` is a check that could not run, which blocks
  // auto-approval without rejecting anything. See ./decision.ts.
  const reasons: string[] = [];
  const unavailable: string[] = [];
  const checks: Record<string, unknown> = {};

  // 1. Image
  //
  // WEB-LEGAL-011: an unapproved creative lives in the PRIVATE
  // ad-creatives-review bucket and its image_url is null until an admin
  // approves it. A plain fetch of a private object 400s, so the review read
  // signs review_path first. Without this the auto-reviewer would report
  // 'Missing creative image' for every creative it was built to check -- and
  // it fails toward REJECTION, so it would block the whole ad product rather
  // than fail quietly.
  const imageUrl = (await reviewableImageUrl(supabase, creative)) as string | null;
  if (!imageUrl) {
    reasons.push('Missing creative image');
    checks.image = false;
  } else {
    const loads = await imageLoads(imageUrl);
    checks.image = loads;
    if (!loads) reasons.push('Image failed to load or is not an image');
    const min = MIN_DIMS[creative.placement_type as string];
    const w = creative.dimensions_width as number | null;
    const h = creative.dimensions_height as number | null;
    if (min && w != null && h != null && (w < min.w || h < min.h)) {
      reasons.push(`Image ${w}x${h} below ${min.w}x${min.h} minimum for ${creative.placement_type}`);
      checks.dimensions = false;
    } else {
      checks.dimensions = true;
    }
  }

  // 2. Target URL
  const linkUrl = creative.link_url as string | null;
  if (!linkUrl) {
    reasons.push('Missing target URL');
    checks.url = false;
  } else {
    const ok = await urlResolves(linkUrl);
    checks.url = ok;
    if (!ok) reasons.push('Target URL is not https or did not resolve');
  }

  // 3. Brand safety
  const text = [creative.title, creative.description, creative.cta_text].filter(Boolean).join('. ');
  const bs = await brandSafe(text);
  checks.brandSafety = bs.note;
  checks.brandSafetyChecked = bs.checked;
  const brand = brandSafetyFinding(bs);
  if (brand.failure) reasons.push(brand.failure);
  if (brand.unavailable) unavailable.push(brand.unavailable);

  // 4. Advertiser / campaign standing
  let standingOk = true;
  try {
    const { data: campaign } = await supabase
      .from('campaigns')
      .select('status')
      .eq('id', creative.campaign_id)
      .maybeSingle();
    if (campaign && ['rejected', 'cancelled', 'suspended'].includes(String(campaign.status))) {
      standingOk = false;
      reasons.push(`Campaign status is ${campaign.status}`);
    }
  } catch (err) {
    // Still not a rejection - the advertiser did nothing wrong - but no longer
    // an approval either. The old comment read "feature-tolerant: don't fail
    // the creative on a standing-check error", and it was right that this must
    // not REJECT. It silently approved instead, because there was one list.
    standingOk = false;
    checks.standingError = err instanceof Error ? err.message : 'unknown';
    unavailable.push('Campaign standing could not be checked');
  }
  checks.standing = standingOk;

  let outcome = autoReviewOutcome(reasons, unavailable);

  // Published before the approval, never after: an approved row with no
  // image_url is a paid ad with no artwork (LEAP-001). When the copy fails the
  // creative waits for an admin, whose Approve button makes the same copy.
  const uploadPath = unpublishedPath(creative);
  let publishedUrl: string | null = null;
  if (outcome.approved && uploadPath) {
    try {
      publishedUrl = await publishReviewCopy(supabase, uploadPath);
    } catch (err) {
      checks.publishError = err instanceof Error ? err.message : 'unknown';
      unavailable.push(`The image passed but was not published: ${checks.publishError}`);
      outcome = autoReviewOutcome(reasons, unavailable);
    }
  }

  let save = supabase
    .from('campaign_creatives')
    .update({
      is_approved: outcome.approved,
      ...(publishedUrl ? { image_url: publishedUrl } : {}),
      auto_reviewed: true,
      auto_review_reasons: outcome.approved ? null : outcome.summary,
      auto_review_checks: checks,
      // NULL when nothing actually failed. A creative waiting on a check that
      // could not run must not carry a rejection message the advertiser reads
      // as a verdict on their ad.
      rejection_reason: outcome.failures.length > 0 ? outcome.failures.join('; ') : null,
      reviewed_at: new Date().toISOString(),
    })
    .eq('id', creative.id);
  for (const column of JUDGED) {
    const value = creative[column] ?? null;
    save = value === null ? save.is(column, null) : save.eq(column, value);
  }
  const { data: saved, error: saveError } = await save.select('id');
  if (saveError || !saved?.length) {
    // Nothing was decided, so the review copy stays and no approval is logged.
    console.error(
      '[campaign-creative-review] verdict not saved:',
      creative.id,
      saveError?.message ?? 'the creative changed during the review',
    );
    return false;
  }
  if (publishedUrl && uploadPath) await discardReviewCopy(supabase, uploadPath);

  // Audit (best-effort).
  try {
    await supabase.from('security_audit_logs').insert({
      event_type: 'automation',
      action: outcome.auditAction,
      resource: 'campaign_creatives',
      identifier: String(creative.id),
      severity: 'info',
      details: { checks, reasons, unavailable },
      user_id: null,
      timestamp: new Date().toISOString(),
    });
  } catch {
    // ignore audit failures
  }

  return outcome.approved;
}

Deno.serve(async (req) => {
  const corsResponse = handleCors(req);
  if (corsResponse) return corsResponse;
  const origin = req.headers.get('origin') || undefined;
  const corsHeaders = getCorsHeaders(origin);

  // Authz: this runs cost-bearing AI review work, so only the DB trigger / cron
  // sweep (both send Authorization: Bearer <service_role_key>), the shared
  // EDGE_FUNCTION_API_KEY, or an admin JWT may call it. Blocks arbitrary
  // authenticated users from triggering reviews (cost/DoS, metric manipulation).
  const authFail = await requireAdminOrApiKey(req, corsHeaders);
  if (authFail) return authFail;

  const url = Deno.env.get('SUPABASE_URL')!;
  const serviceKey = resolveServiceKey();
  const supabase: Supa = createClient(url, serviceKey);

  let payload: { creativeId?: string; mode?: string } = {};
  try {
    payload = await req.json();
  } catch {
    payload = {};
  }

  // Single-creative review (from the insert trigger).
  if (payload.creativeId) {
    const { data: creative, error } = await supabase
      .from('campaign_creatives')
      .select('*')
      .eq('id', payload.creativeId)
      .maybeSingle();
    if (error || !creative) {
      return new Response(JSON.stringify({ success: false, error: 'creative not found' }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    const approved = await reviewOne(supabase, creative);
    return new Response(JSON.stringify({ success: true, approved }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  // Sweep mode (cron) — review unreviewed creatives, record the auto-approval rate.
  const job = await runJob('campaign-creative-review', async (ctx) => {
    const { data, error } = await supabase
      .from('campaign_creatives')
      .select('*')
      .eq('auto_reviewed', false)
      .limit(50);
    if (error) throw error;
    const creatives = (data || []) as Record<string, unknown>[];
    let approved = 0;
    for (const c of creatives) {
      const ok = await reviewOne(supabase, c);
      if (ok) approved++;
      ctx.processed(1);
    }
    const autoApprovalRate = creatives.length > 0 ? approved / creatives.length : 1;
    ctx.meta({ reviewed: creatives.length, approved, autoApprovalRate });
    return { reviewed: creatives.length, approved, autoApprovalRate };
  });

  return new Response(JSON.stringify({ success: job.ok, ...job.result }), {
    status: job.ok ? 200 : 500,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
});
