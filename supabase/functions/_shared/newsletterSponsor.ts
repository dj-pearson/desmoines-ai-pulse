/**
 * The weekly digest's presenting sponsor (LEAP-001): reserving an issue at
 * checkout, and picking and rendering the block when the digest is assembled.
 *
 * The database decides who holds an issue (migration 20261221180011). No remote
 * import, so the suite runs this offline.
 */
import { addDays, centralDateOf } from "./campaignDates.ts";
import { escapeHtml, escapeHtmlAttr } from "./escapeHtml.ts";

export const NEWSLETTER_SPONSOR = "newsletter_sponsor";

/** The slice of supabase-js these calls use. */
export interface RpcClient {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{
    data: unknown;
    error: { code?: string; message: string } | null;
  }>;
}

export interface CheckoutRefusal {
  status: number;
  body: { error: string; code: string; nextOpenDates?: string[] };
}

/**
 * Reserve the campaign's issue before Stripe is asked for anything. Null means
 * go ahead; anything unreadable is a refusal, because the alternative is taking
 * money for an issue somebody else may hold.
 */
export async function claimSponsorIssue(db: RpcClient, campaignId: string): Promise<CheckoutRefusal | null> {
  const { data, error } = await db.rpc("claim_newsletter_sponsor_issue", { p_campaign_id: campaignId });
  const claim = data as { ok?: boolean; code?: string; next_open_dates?: string[] } | null;
  if (error || !claim) {
    console.error("[newsletter-sponsor] claim failed:", error?.message ?? "empty answer");
    return {
      status: 503,
      body: { error: "Could not reserve this newsletter issue. Please try again.", code: "ISSUE_NOT_RESERVED" },
    };
  }
  if (claim.ok === true) return null;

  const nextOpenDates = claim.next_open_dates ?? [];
  switch (claim.code) {
    case "ISSUE_DATE_TAKEN":
      return {
        status: 409,
        body: { error: "That newsletter issue already has a sponsor. Pick another date.", code: claim.code, nextOpenDates },
      };
    case "NOT_AN_ISSUE_DATE":
      return {
        status: 400,
        body: {
          error: "The newsletter goes out on Tuesdays. Start and end the campaign on the same upcoming Tuesday.",
          code: claim.code,
          nextOpenDates,
        },
      };
    case "NOT_ON_SALE":
      return { status: 400, body: { error: "Newsletter sponsorship is not on sale yet.", code: claim.code } };
    default:
      return { status: 400, body: { error: "Campaign is not in a payable state", code: claim.code ?? "NOT_PAYABLE" } };
  }
}

/**
 * The Tuesday a digest assembled now belongs to. A failed Tuesday run is
 * retried later in the week and still owes its sponsor. Monday counts forward:
 * the digest's six-day duplicate check makes a Monday send replace Tuesday's.
 */
export function digestIssueDate(now: Date = new Date()): string {
  const today = centralDateOf(now);
  const sinceTuesday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 5) % 7;
  return addDays(today, sinceTuesday === 6 ? 1 : -sinceTuesday);
}

export interface SponsorRow {
  campaign_id: string;
  campaign_status: string;
  sent_in: string | null;
  creative_id: string | null;
  title: string | null;
  description: string | null;
  image_url: string | null;
  link_url: string | null;
  cta_text: string | null;
}

export interface Sponsor {
  campaignId: string;
  title: string;
  description: string | null;
  logoUrl: string | null;
  linkUrl: string;
  linkText: string;
}

/**
 * none: nobody paid for this issue. blocked: somebody did (or it could not be
 * read) and the block can't run, which a person has to hear about. Neither
 * stops the digest.
 */
export type SponsorPick =
  | { state: "none" }
  | { state: "blocked"; reason: string; campaignId?: string }
  | { state: "sponsor"; sponsor: Sponsor };

const UNPAID = ["draft", "pending_payment", "cancelled", "refunded"];
// Paid, by whichever job last touched it. The lifecycle job may not have
// activated the campaign yet, or may have completed it before a late retry.
const RUNNABLE = ["pending_creative", "pending_review", "active", "completed"];

export function httpsUrl(raw: string | null): string | null {
  try {
    const url = new URL(raw ?? "");
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

export function pickSponsor(row: SponsorRow | null | undefined): SponsorPick {
  if (!row || row.sent_in || UNPAID.includes(row.campaign_status)) return { state: "none" };
  const blocked = (reason: string): SponsorPick => ({ state: "blocked", reason, campaignId: row.campaign_id });
  if (!RUNNABLE.includes(row.campaign_status)) return blocked(`the campaign is ${row.campaign_status}`);
  if (!row.creative_id) return blocked("no approved creative");
  const title = row.title?.trim();
  const linkUrl = httpsUrl(row.link_url);
  if (!title) return blocked("the approved creative has no title");
  if (!linkUrl) return blocked("the approved creative has no https link");
  return {
    state: "sponsor",
    sponsor: {
      campaignId: row.campaign_id,
      title,
      description: row.description?.trim() || null,
      logoUrl: httpsUrl(row.image_url),
      linkUrl,
      linkText: row.cta_text?.trim() || "Learn more",
    },
  };
}

export async function readSponsor(db: RpcClient, now: Date = new Date()): Promise<SponsorPick> {
  const { data, error } = await db.rpc("newsletter_sponsor_for_issue", { p_issue_date: digestIssueDate(now) });
  // Before migration 20261221180011 there is nothing to have sold.
  if (error?.code === "PGRST202") return { state: "none" };
  if (error) return { state: "blocked", reason: `the sponsor could not be read: ${error.message}` };
  return pickSponsor((data as SponsorRow[] | null)?.[0]);
}

/**
 * The tracked link. It names the campaign, not the address it goes to:
 * track-ad-event looks that up, so nobody can point it elsewhere.
 */
export function sponsorClickUrl(supabaseUrl: string, campaignId: string): string {
  return `${supabaseUrl.replace(/\/+$/, "")}/functions/v1/track-ad-event?sponsor=${encodeURIComponent(campaignId)}`;
}

/** Empty strings with no sponsor: no filler that implies one. */
export function renderSponsor(pick: SponsorPick, siteUrl: string, supabaseUrl: string): { html: string; text: string } {
  if (pick.state !== "sponsor") return { html: "", text: "" };
  const s = pick.sponsor;
  const policy = `${siteUrl}/advertising-policies`;
  const link = sponsorClickUrl(supabaseUrl, s.campaignId);
  const logo = s.logoUrl
    ? `<img src="${escapeHtmlAttr(s.logoUrl)}" alt="" width="140" style="display:block;max-width:140px;height:auto;margin:0 0 10px;" />`
    : "";
  return {
    html: `
    <div style="margin:0 0 28px;padding:16px;border:1px solid #ddd;">
      <p style="font-size:12px;margin:0 0 10px;"><a href="${escapeHtmlAttr(policy)}" style="color:#555;">Sponsored</a></p>
      ${logo}
      <p style="font-size:16px;font-weight:600;margin:0 0 4px;">${escapeHtml(s.title)}</p>
      ${s.description ? `<p style="font-size:14px;color:#444;margin:0 0 8px;">${escapeHtml(s.description)}</p>` : ""}
      <a href="${escapeHtmlAttr(link)}" rel="sponsored noopener" style="color:#1a73e8;">${escapeHtml(s.linkText)}</a>
    </div>`,
    text: [`Sponsored (${policy})`, s.title, s.description, `${s.linkText}: ${link}`].filter(Boolean).join("\n"),
  };
}
