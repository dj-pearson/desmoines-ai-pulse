import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  linkRefusal,
  listingForBusinessRef,
  opportunitiesToMatch,
  suggestCampaigns,
  type MatchCampaign,
  type MatchLink,
} from "../../../supabase/functions/_shared/crmCampaignMatch.ts";

/**
 * AOS-PROSPECT-007 AC3 slice 2: a won deal sent to /advertise had no way back
 * onto the board. crm-console now matches the campaigns that sponsor the
 * account's listing, from rows the advertiser cannot steer, and link_campaign
 * re-checks the same rule before writing campaign_id.
 */

const R1 = "0b7f3c1e-2a4d-4e5f-8a9b-1c2d3e4f5a6b";
const R2 = "1c8f4d2f-3b5e-4f60-9bac-2d3e4f5a6b7c";

const opp = (id: string, stage: string, account_id: string | null, campaign_id: string | null = null) => ({ id, stage, account_id, campaign_id });
const camp = (id: string, status: string, created_at: string): MatchCampaign => ({ id, name: `${id} name`, status, created_at });

describe("listingForBusinessRef", () => {
  it("maps a restaurant or event ref to a sponsorable listing", () => {
    expect(listingForBusinessRef(`restaurants:${R1}`)).toEqual({ listing_type: "restaurant", listing_id: R1 });
    expect(listingForBusinessRef(`events:${R1.toUpperCase()}`)).toEqual({ listing_type: "event", listing_id: R1 });
  });

  it("refuses refs sponsored_listing_links cannot hold", () => {
    expect(listingForBusinessRef(`attractions:${R1}`)).toBeNull();
    expect(listingForBusinessRef("restaurants:not-a-uuid")).toBeNull();
    expect(listingForBusinessRef(null)).toBeNull();
  });
});

describe("suggestCampaigns", () => {
  const accounts = [
    { id: "a1", business_ref: `restaurants:${R1}` },
    { id: "a2", business_ref: `restaurants:${R2}` },
    { id: "a3", business_ref: null },
  ];
  const links: MatchLink[] = [
    { campaign_id: "c-old", listing_type: "restaurant", listing_id: R1 },
    { campaign_id: "c-new", listing_type: "restaurant", listing_id: R1 },
    { campaign_id: "c-cancel", listing_type: "restaurant", listing_id: R1 },
    { campaign_id: "c-event", listing_type: "event", listing_id: R1 },
    { campaign_id: "c-r2", listing_type: "restaurant", listing_id: R2 },
  ];
  const campaigns = [
    camp("c-old", "active", "2026-11-01T00:00:00Z"),
    camp("c-new", "pending_payment", "2026-11-20T00:00:00Z"),
    camp("c-cancel", "cancelled", "2026-11-25T00:00:00Z"),
    camp("c-event", "active", "2026-11-26T00:00:00Z"),
    camp("c-r2", "active", "2026-11-02T00:00:00Z"),
  ];

  it("matches only won, unlinked deals whose account names a listing", () => {
    const toMatch = opportunitiesToMatch(
      [opp("o1", "won", "a1"), opp("o2", "proposal", "a1"), opp("o3", "won", "a3"), opp("o4", "won", "a1", "c-x"), opp("o5", "won", null)],
      accounts,
    );
    expect([...toMatch.keys()]).toEqual(["o1"]);
  });

  it("offers campaigns on the same listing and type, newest first, never cancelled ones", () => {
    const toMatch = opportunitiesToMatch([opp("o1", "won", "a1"), opp("o2", "won", "a2")], accounts);
    const out = suggestCampaigns(toMatch, links, campaigns, []);
    expect(out.o1.map((c) => c.campaign_id)).toEqual(["c-new", "c-old"]);
    expect(out.o2.map((c) => c.campaign_id)).toEqual(["c-r2"]);
  });

  it("does not offer a campaign already linked to another deal", () => {
    const toMatch = opportunitiesToMatch([opp("o1", "won", "a1")], accounts);
    const out = suggestCampaigns(toMatch, links, campaigns, ["c-new"]);
    expect(out.o1.map((c) => c.campaign_id)).toEqual(["c-old"]);
  });

  it("leaves a deal with no matching campaign out", () => {
    const toMatch = opportunitiesToMatch([opp("o1", "won", "a1")], accounts);
    expect(suggestCampaigns(toMatch, [], campaigns, [])).toEqual({});
  });
});

describe("linkRefusal", () => {
  const base = {
    opportunity: opp("o1", "won", "a1"),
    account: { id: "a1", business_ref: `restaurants:${R1}` },
    campaign: camp("c1", "active", "2026-11-01T00:00:00Z"),
    campaignLinks: [{ campaign_id: "c1", listing_type: "restaurant", listing_id: R1 }],
    campaignLinkedElsewhere: false,
  };

  it("allows the match the board offered", () => {
    expect(linkRefusal(base)).toBeNull();
  });

  it("refuses a campaign on another listing, so a hand-built request cannot attach it", () => {
    expect(linkRefusal({ ...base, campaignLinks: [{ campaign_id: "c1", listing_type: "restaurant", listing_id: R2 }] })).toBe("listing_mismatch");
    expect(linkRefusal({ ...base, campaignLinks: [] })).toBe("listing_mismatch");
    expect(linkRefusal({ ...base, campaignLinks: [{ campaign_id: "c1", listing_type: "event", listing_id: R1 }] })).toBe("listing_mismatch");
  });

  it("refuses a deal that is not won, already linked, or has no listing", () => {
    expect(linkRefusal({ ...base, opportunity: opp("o1", "proposal", "a1") })).toBe("not_won");
    expect(linkRefusal({ ...base, opportunity: opp("o1", "won", "a1", "c0") })).toBe("already_linked");
    expect(linkRefusal({ ...base, account: { id: "a1", business_ref: null } })).toBe("no_listing");
    expect(linkRefusal({ ...base, account: null })).toBe("no_listing");
  });

  it("refuses a campaign linked elsewhere or cancelled", () => {
    expect(linkRefusal({ ...base, campaignLinkedElsewhere: true })).toBe("campaign_taken");
    expect(linkRefusal({ ...base, campaign: camp("c1", "rejected", "2026-11-01T00:00:00Z") })).toBe("campaign_not_suggestible");
  });
});

describe("crm-console wiring", () => {
  const src = readFileSync("supabase/functions/crm-console/index.ts", "utf8");

  it("re-checks the match before writing, and only onto an unlinked row", () => {
    const action = src.slice(src.indexOf('action === "link_campaign"'), src.indexOf('action === "advance_stage"'));
    expect(action).toMatch(/linkRefusal\(/);
    expect(action.indexOf("linkRefusal(")).toBeLessThan(action.indexOf(".update({ campaign_id"));
    expect(action).toMatch(/\.is\("campaign_id", null\)/);
  });

  it("reports a failed match read instead of an empty one", () => {
    expect(src).toMatch(/campaign_match_error: matchError/);
  });
});
