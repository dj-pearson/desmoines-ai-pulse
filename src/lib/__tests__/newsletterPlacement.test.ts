import { describe, it, expect } from "vitest";
import { NEWSLETTER_SPONSOR, PLACEMENT_SPECS, withPlacement } from "@/lib/placementSpecs";
import { parseAdvertiseDraft } from "@/lib/advertiseDraft";
import { lowestDailyRate, type RateCardEntry } from "@/hooks/useCampaigns";
import { parseNewsletterOffer } from "@/hooks/useNewsletterOffer";

/** LEAP-001: the digest sponsor is conditional, sold alone and priced per issue. */
const rate = (placement_type: string, base_daily_rate: number) =>
  ({ placement_type, base_daily_rate }) as RateCardEntry;

describe("the newsletter sponsor placement", () => {
  it("is not in the list /advertise always sells", () => {
    expect(Object.keys(PLACEMENT_SPECS)).not.toContain(NEWSLETTER_SPONSOR);
  });

  it("never shares a campaign with a placement that runs over a range", () => {
    expect(withPlacement(["top_banner", "below_fold"], NEWSLETTER_SPONSOR, true)).toEqual([NEWSLETTER_SPONSOR]);
    expect(withPlacement([NEWSLETTER_SPONSOR], "top_banner", true)).toEqual(["top_banner"]);
    expect(withPlacement(["top_banner"], "below_fold", true)).toEqual(["top_banner", "below_fold"]);
    expect(withPlacement(["top_banner", "below_fold"], "top_banner", false)).toEqual(["below_fold"]);
  });

  it("does not set the From $X/day line", () => {
    expect(lowestDailyRate([rate("top_banner", 10), rate(NEWSLETTER_SPONSOR, 2)])).toBe(10);
    expect(lowestDailyRate([rate(NEWSLETTER_SPONSOR, 150)])).toBeNull();
  });

  it("survives in a saved draft", () => {
    expect(parseAdvertiseDraft({ placements: [NEWSLETTER_SPONSOR] })?.placements).toEqual([NEWSLETTER_SPONSOR]);
  });
});

describe("parseNewsletterOffer", () => {
  const issues = [{ date: "2026-10-06", open: true }];

  it("sells nothing without a price and dates", () => {
    for (const bad of [null, {}, { issue_price: 0, issues }, { issue_price: null, issues }, { issue_price: 150 }]) {
      expect(parseNewsletterOffer(bad)).toBeNull();
    }
  });

  it("keeps an unreadable count apart from a real zero", () => {
    expect(parseNewsletterOffer({ issue_price: 150, issues, subscribers: null })?.subscribers).toBeNull();
    expect(parseNewsletterOffer({ issue_price: 150, issues, subscribers: 0 })?.subscribers).toBe(0);
  });
});
