/**
 * Which campaigns a won CRM deal turned into (AOS-PROSPECT-007 AC3, slice 2).
 *
 * A closer sends a won deal to /advertise with the account's listing
 * preselected (src/lib/advertiserOnboardingLink.ts). Nothing then told the
 * board that the business had started a campaign: crm_opportunities.campaign_id
 * was only set when a closer typed a campaign id into advance_stage by hand.
 *
 * The match is made here, on the server, from rows the advertiser cannot
 * steer: the account's business_ref (set when the prospect was promoted) and
 * the sponsored_listing_links row link_sponsored_listing wrote for the
 * campaign. Nothing from the link itself is trusted, so a URL cannot attach a
 * campaign to someone else's deal, and nothing here touches price. The board
 * offers the match; a person confirms it, because any member can sponsor any
 * listing and the first campaign on a restaurant is not proof it came from
 * the owner the closer spoke to.
 *
 * Only sponsored-listing campaigns can be matched: a banner-only campaign
 * names no listing, so it still has to be linked by hand.
 *
 * Pure, with no imports, so vitest and Deno test the same code.
 */

export type MatchListingType = "restaurant" | "event";

export interface MatchListing {
  listing_type: MatchListingType;
  listing_id: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// business_ref names the source table (plural). sponsored_listing_links only
// accepts 'event' and 'restaurant' (CHECK in 20260303000001).
const TABLE_TO_LISTING: Record<string, MatchListingType> = {
  restaurants: "restaurant",
  events: "event",
};

/** The sponsorable listing a crm_accounts.business_ref names, or null. */
export function listingForBusinessRef(ref: string | null | undefined): MatchListing | null {
  if (!ref) return null;
  const sep = ref.indexOf(":");
  if (sep < 0) return null;
  const listing_type = TABLE_TO_LISTING[ref.slice(0, sep).trim().toLowerCase()];
  const listing_id = ref.slice(sep + 1).trim().toLowerCase();
  if (!listing_type || !UUID_RE.test(listing_id)) return null;
  return { listing_type, listing_id };
}

export interface MatchOpportunity {
  id: string;
  stage: string;
  account_id: string | null;
  campaign_id: string | null;
}

export interface MatchAccount {
  id: string;
  business_ref?: string | null;
}

export interface MatchLink {
  campaign_id: string;
  listing_type: string;
  listing_id: string;
}

export interface MatchCampaign {
  id: string;
  name: string;
  status: string;
  created_at: string;
}

export interface CampaignSuggestion {
  campaign_id: string;
  name: string;
  status: string;
  created_at: string;
}

/** A campaign that was refused or withdrawn is not what the deal became. */
const NOT_SUGGESTED = new Set(["cancelled", "rejected"]);

function key(type: string, id: string): string {
  return `${type}:${id.toLowerCase()}`;
}

/** Won opportunities with no campaign yet, and the listing each one names. */
export function opportunitiesToMatch(
  opportunities: MatchOpportunity[],
  accounts: MatchAccount[],
): Map<string, MatchListing> {
  const refByAccount = new Map(accounts.map((a) => [a.id, a.business_ref ?? null]));
  const out = new Map<string, MatchListing>();
  for (const o of opportunities) {
    if (o.stage !== "won" || o.campaign_id || !o.account_id) continue;
    const listing = listingForBusinessRef(refByAccount.get(o.account_id));
    if (listing) out.set(o.id, listing);
  }
  return out;
}

/**
 * Suggested campaigns per opportunity id, newest first. A campaign already
 * linked to any opportunity is not offered again.
 */
export function suggestCampaigns(
  toMatch: Map<string, MatchListing>,
  links: MatchLink[],
  campaigns: MatchCampaign[],
  alreadyLinked: Iterable<string>,
): Record<string, CampaignSuggestion[]> {
  const linked = new Set(alreadyLinked);
  const campaignById = new Map(campaigns.map((c) => [c.id, c]));
  const campaignsByListing = new Map<string, MatchCampaign[]>();
  for (const l of links) {
    const c = campaignById.get(l.campaign_id);
    if (!c || linked.has(c.id) || NOT_SUGGESTED.has(c.status)) continue;
    const k = key(l.listing_type, l.listing_id);
    const list = campaignsByListing.get(k) ?? [];
    if (!list.some((x) => x.id === c.id)) list.push(c);
    campaignsByListing.set(k, list);
  }
  const out: Record<string, CampaignSuggestion[]> = {};
  for (const [oppId, listing] of toMatch) {
    const found = campaignsByListing.get(key(listing.listing_type, listing.listing_id));
    if (!found?.length) continue;
    out[oppId] = [...found]
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map((c) => ({ campaign_id: c.id, name: c.name, status: c.status, created_at: c.created_at }));
  }
  return out;
}

export type LinkRefusal =
  | "not_won"
  | "already_linked"
  | "no_listing"
  | "listing_mismatch"
  | "campaign_taken"
  | "campaign_not_suggestible";

/**
 * Whether link_campaign may set this opportunity's campaign_id. The same rule
 * the board's suggestion used, re-checked against fresh rows so a stale board
 * or a hand-built request cannot link a campaign the board would not offer.
 */
export function linkRefusal(input: {
  opportunity: MatchOpportunity;
  account: MatchAccount | null;
  campaign: MatchCampaign;
  campaignLinks: MatchLink[];
  campaignLinkedElsewhere: boolean;
}): LinkRefusal | null {
  const { opportunity, account, campaign, campaignLinks, campaignLinkedElsewhere } = input;
  if (opportunity.stage !== "won") return "not_won";
  if (opportunity.campaign_id) return "already_linked";
  const listing = listingForBusinessRef(account?.business_ref);
  if (!listing) return "no_listing";
  const want = key(listing.listing_type, listing.listing_id);
  if (!campaignLinks.some((l) => l.campaign_id === campaign.id && key(l.listing_type, l.listing_id) === want)) {
    return "listing_mismatch";
  }
  if (NOT_SUGGESTED.has(campaign.status)) return "campaign_not_suggestible";
  if (campaignLinkedElsewhere) return "campaign_taken";
  return null;
}
