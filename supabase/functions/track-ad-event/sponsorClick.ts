/**
 * GET track-ad-event?sponsor=<campaign id>: the weekly digest's sponsor link
 * (LEAP-001). Counts an anonymous click in ad_clicks, where the campaign's
 * analytics page reads it, then sends the reader to the advertiser.
 *
 * NOT AN OPEN REDIRECT. The request names a campaign and nothing else. The
 * address is that campaign's approved link, read from the database, and any
 * other parameter is ignored.
 *
 * A reader clicked a link in an email, so every outcome is a redirect: a click
 * that can't be counted still goes to the advertiser, and a campaign with no
 * approved link goes to the home page.
 */
import { httpsUrl } from "../_shared/newsletterSponsor.ts";
import { looksAutomated, UUID_RE } from "../_shared/adEventFilters.ts";

export interface ClickTarget {
  creative_id: string;
  link_url: string | null;
  newsletter_campaign_id: string | null;
  click_date: string;
}

/** The ad_clicks row. Nothing about the reader is in it. */
export interface SponsorClick {
  campaign_id: string;
  creative_id: string;
  newsletter_campaign_id: string | null;
  date: string;
}

type DbError = { message: string } | null;

export interface SponsorClickDeps {
  siteUrl: string;
  /** newsletter_sponsor_click_target. */
  target(campaignId: string): PromiseLike<{ data: ClickTarget[] | null; error: DbError }>;
  /** False once this address has sent too many clicks for the campaign. */
  underLimit(campaignId: string): Promise<boolean>;
  record(click: SponsorClick): PromiseLike<{ error: DbError }>;
}

function redirect(location: string): Response {
  return new Response(null, {
    status: 302,
    // no-store, or a repeat click never reaches the counter.
    headers: { Location: location, "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" },
  });
}

export async function handleSponsorClick(req: Request, deps: SponsorClickDeps): Promise<Response> {
  const campaignId = (new URL(req.url).searchParams.get("sponsor") ?? "").toLowerCase();
  if (!UUID_RE.test(campaignId)) return redirect(deps.siteUrl);

  let row: ClickTarget | undefined;
  try {
    const { data, error } = await deps.target(campaignId);
    if (error) throw new Error(error.message);
    row = data?.[0];
  } catch (err) {
    console.error("[track-ad-event] sponsor link lookup failed:", err instanceof Error ? err.message : err);
  }
  const link = httpsUrl(row?.link_url ?? null);
  if (!row || !link) return redirect(deps.siteUrl);

  // HEAD is a link checker, and so is most of what looksAutomated names.
  if (req.method === "GET" && !looksAutomated(req.headers.get("user-agent"))) {
    try {
      if (await deps.underLimit(campaignId)) {
        const { error } = await deps.record({
          campaign_id: campaignId,
          creative_id: row.creative_id,
          newsletter_campaign_id: row.newsletter_campaign_id,
          date: row.click_date,
        });
        if (error) throw new Error(error.message);
      }
    } catch (err) {
      console.error("[track-ad-event] sponsor click not recorded:", err instanceof Error ? err.message : err);
    }
  }
  return redirect(link);
}
