import { describe, it, expect } from "vitest";
import {
  parseShareAnalytics,
  shareAnalyticsErrorReason,
  shareAnalyticsUnavailable,
  SHARE_VISITS_UNAVAILABLE_REASON,
} from "@/lib/shareAnalytics";

/** WEB-SHARE-008: an unreadable figure is a reason, never a zero. */
const FULL = {
  days: 30,
  since: "2026-11-21T00:00:00Z",
  top_items: {
    rows: [
      { target_type: "event", target_id: "e1", title: "Jazz in July", shares: 3 },
      { target_type: "trip", target_id: "abc123", title: null, shares: 1 },
    ],
  },
  by_platform: { rows: [{ platform: "copy", shares: 2 }, { platform: "x", shares: 1 }], total: 3 },
  signups: { accounts_from_referral: 4 },
  newsletter: { from_share: 2, from_referral: 1 },
  sources: { busiest_source_shares: 2, distinct_sources: 2 },
};

describe("parseShareAnalytics", () => {
  it("reads every section of a full response", () => {
    const a = parseShareAnalytics(FULL);
    expect(a.days).toBe(30);
    expect(a.topItems).toEqual({
      ok: true,
      value: [
        { targetType: "event", targetId: "e1", title: "Jazz in July", shares: 3 },
        { targetType: "trip", targetId: "abc123", title: null, shares: 1 },
      ],
    });
    expect(a.byPlatform).toEqual({
      ok: true,
      value: { rows: [{ platform: "copy", shares: 2 }, { platform: "x", shares: 1 }], total: 3 },
    });
    expect(a.accountSignupsFromReferral).toEqual({ ok: true, value: 4 });
    expect(a.newsletterFromShare).toEqual({ ok: true, value: 2 });
    expect(a.newsletterFromReferral).toEqual({ ok: true, value: 1 });
    expect(a.busiestSourceShares).toEqual({ ok: true, value: 2 });
    expect(a.distinctSources).toEqual({ ok: true, value: 2 });
  });

  it("keeps a real zero as zero", () => {
    const a = parseShareAnalytics({
      ...FULL,
      top_items: { rows: [] },
      by_platform: { rows: [], total: 0 },
      signups: { accounts_from_referral: 0 },
    });
    expect(a.topItems).toEqual({ ok: true, value: [] });
    expect(a.byPlatform).toEqual({ ok: true, value: { rows: [], total: 0 } });
    expect(a.accountSignupsFromReferral).toEqual({ ok: true, value: 0 });
  });

  it("marks only the section that carried an error as unavailable", () => {
    const a = parseShareAnalytics({
      ...FULL,
      newsletter: { error: 'relation "public.newsletter_subscribers" does not exist' },
    });
    expect(a.newsletterFromShare).toEqual({
      ok: false,
      reason: 'relation "public.newsletter_subscribers" does not exist',
    });
    expect(a.newsletterFromReferral.ok).toBe(false);
    // Counter-assertion: the other sections still read.
    expect(a.accountSignupsFromReferral).toEqual({ ok: true, value: 4 });
    expect(a.topItems.ok).toBe(true);
  });

  it("treats a missing section, a non-count and a malformed row as unavailable, not 0", () => {
    const a = parseShareAnalytics({
      days: 7,
      top_items: { rows: [{ target_type: "event", shares: 2 }] },
      by_platform: { rows: [], total: null },
      signups: { accounts_from_referral: "lots" },
    });
    expect(a.topItems.ok).toBe(false);
    expect(a.byPlatform.ok).toBe(false);
    expect(a.accountSignupsFromReferral.ok).toBe(false);
    expect(a.newsletterFromShare).toEqual({
      ok: false,
      reason: 'the "newsletter" section was missing from the response',
    });
    expect(a.busiestSourceShares.ok).toBe(false);
  });

  it("makes everything unavailable for a null or non-object response", () => {
    for (const raw of [null, undefined, "x", 3, []]) {
      const a = parseShareAnalytics(raw);
      expect(a.topItems.ok).toBe(false);
      expect(a.accountSignupsFromReferral.ok).toBe(false);
    }
  });

  it("always reports visits from shares as unavailable, with why", () => {
    expect(parseShareAnalytics(FULL).visitsFromShares).toEqual({
      ok: false,
      reason: SHARE_VISITS_UNAVAILABLE_REASON,
    });
  });
});

describe("shareAnalyticsUnavailable", () => {
  it("carries one reason onto every server figure", () => {
    const a = shareAnalyticsUnavailable("admin access is required");
    for (const fig of [
      a.topItems,
      a.byPlatform,
      a.accountSignupsFromReferral,
      a.newsletterFromShare,
      a.newsletterFromReferral,
      a.busiestSourceShares,
      a.distinctSources,
    ]) {
      expect(fig).toEqual({ ok: false, reason: "admin access is required" });
    }
  });
});

describe("shareAnalyticsErrorReason", () => {
  it("names the cause an admin can act on", () => {
    expect(shareAnalyticsErrorReason({ code: "42501", message: "x" })).toBe("admin access is required");
    expect(shareAnalyticsErrorReason({ code: "PGRST202", message: "x" })).toMatch(/not deployed/);
    expect(shareAnalyticsErrorReason({ code: "42883", message: "x" })).toMatch(/20261220000080/);
    expect(shareAnalyticsErrorReason({ code: "500", message: "boom" })).toBe("boom");
    expect(shareAnalyticsErrorReason(null)).toBe("the analytics could not be read");
  });
});
