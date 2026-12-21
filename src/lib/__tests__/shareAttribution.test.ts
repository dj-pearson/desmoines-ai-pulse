import { describe, it, expect } from "vitest";
import {
  buildShareUrls,
  SHARE_PLATFORMS,
  tagShareUrl,
  type ShareCampaign,
  type SharePlatform,
} from "@/lib/shareLinks";

/**
 * WEB-SHARE-001. A visit from a share must read as one (utm_source=share,
 * utm_medium=<how it left>, utm_campaign=<what it is>) and credit a signed-in
 * sharer through ref=<code>, which useReferralCapture already honours.
 */

const CODE = "ABCD2345";

/** The shared page url each platform link carries, decoded back out. */
function sharedUrl(platform: SharePlatform, link: string): string {
  switch (platform) {
    case "facebook":
      return new URL(link).searchParams.get("u")!;
    case "x":
      return new URL(link).searchParams.get("url")!;
    case "linkedin":
      return new URL(link).searchParams.get("url")!;
    case "whatsapp":
      return new URL(link).searchParams.get("text")!.split(" ").pop()!;
    case "sms":
      return new URLSearchParams(link.split("?")[1]).get("body")!.split(" ").pop()!;
    case "email":
      return new URLSearchParams(new URL(link).search).get("body")!.split(" ").pop()!;
  }
}

describe("tagShareUrl", () => {
  it("adds the utm triple and keeps the existing query string and hash", () => {
    const tagged = new URL(
      tagShareUrl("https://example.com/events/jazz?date=2026-12-20&sort=asc#tickets", {
        medium: "facebook",
        campaign: "event",
      }),
    );
    expect(tagged.pathname).toBe("/events/jazz");
    expect(tagged.hash).toBe("#tickets");
    expect(tagged.searchParams.get("date")).toBe("2026-12-20");
    expect(tagged.searchParams.get("sort")).toBe("asc");
    expect(tagged.searchParams.get("utm_source")).toBe("share");
    expect(tagged.searchParams.get("utm_medium")).toBe("facebook");
    expect(tagged.searchParams.get("utm_campaign")).toBe("event");
  });

  it("adds ref only when there is a valid code", () => {
    const withCode = new URL(
      tagShareUrl("https://example.com/r/x", { medium: "copy", campaign: "restaurant", referralCode: CODE }),
    );
    expect(withCode.searchParams.get("ref")).toBe(CODE);

    // Control for the negative checks below: the same call without a code.
    for (const referralCode of [null, undefined, "", "not-a-code"]) {
      const tagged = new URL(
        tagShareUrl("https://example.com/r/x", { medium: "copy", campaign: "restaurant", referralCode }),
      );
      expect(tagged.searchParams.has("ref"), String(referralCode)).toBe(false);
      expect(tagged.searchParams.get("utm_medium")).toBe("copy");
    }
  });

  it("does not forward the ref and utm_* the page was opened with", () => {
    const inbound = "https://example.com/events/jazz?ref=ZZZZ2345&utm_source=newsletter&utm_medium=email&utm_campaign=weekly&utm_content=hero&x=1";
    const signedOut = new URL(tagShareUrl(inbound, { medium: "sms", campaign: "event" }));
    expect(signedOut.searchParams.has("ref")).toBe(false);
    expect(signedOut.searchParams.has("utm_content")).toBe(false);
    expect(signedOut.searchParams.getAll("utm_source")).toEqual(["share"]);
    expect(signedOut.searchParams.getAll("utm_medium")).toEqual(["sms"]);
    expect(signedOut.searchParams.getAll("utm_campaign")).toEqual(["event"]);
    expect(signedOut.searchParams.get("x")).toBe("1");

    const signedIn = new URL(tagShareUrl(inbound, { medium: "sms", campaign: "event", referralCode: CODE }));
    expect(signedIn.searchParams.getAll("ref")).toEqual([CODE]);
  });

  it("normalises a lower-case code", () => {
    const tagged = new URL(tagShareUrl("https://example.com/", { medium: "x", campaign: "trip", referralCode: "abcd2345" }));
    expect(tagged.searchParams.get("ref")).toBe(CODE);
  });

  it("returns an unparseable url unchanged", () => {
    expect(tagShareUrl("", { medium: "copy", campaign: "event" })).toBe("");
    expect(tagShareUrl("not a url", { medium: "copy", campaign: "event" })).toBe("not a url");
  });

  it("accepts every campaign kind", () => {
    const kinds: ShareCampaign[] = ["event", "restaurant", "attraction", "article", "playground", "trip"];
    for (const campaign of kinds) {
      expect(new URL(tagShareUrl("https://example.com/", { medium: "native", campaign })).searchParams.get("utm_campaign")).toBe(campaign);
    }
  });
});

describe("buildShareUrls with a campaign", () => {
  const base = {
    shareTitle: "Food & Drink Fest - Des Moines Events",
    shareDescription: "Tacos & beer",
    shareText: "Check out this event: Food & Drink Fest",
    noun: "event",
    url: "https://example.com/events/food-drink?b=c#map",
  };

  it("gives every platform its own utm_medium, keeping the query string and hash", () => {
    const urls = buildShareUrls({ ...base, campaign: "event" });
    const mediums = new Set<string>();
    for (const platform of SHARE_PLATFORMS) {
      const shared = new URL(sharedUrl(platform, urls[platform]));
      expect(shared.searchParams.get("utm_source"), platform).toBe("share");
      expect(shared.searchParams.get("utm_medium"), platform).toBe(platform);
      expect(shared.searchParams.get("utm_campaign"), platform).toBe("event");
      expect(shared.searchParams.get("b"), platform).toBe("c");
      expect(shared.hash, platform).toBe("#map");
      expect(shared.searchParams.has("ref"), platform).toBe(false);
      mediums.add(shared.searchParams.get("utm_medium")!);
    }
    expect(mediums.size).toBe(SHARE_PLATFORMS.length);
  });

  it("puts the sharer's code on every platform link", () => {
    const urls = buildShareUrls({ ...base, campaign: "restaurant", referralCode: CODE });
    for (const platform of SHARE_PLATFORMS) {
      expect(new URL(sharedUrl(platform, urls[platform])).searchParams.get("ref"), platform).toBe(CODE);
    }
  });

  it("without a campaign, sends the url as given", () => {
    const urls = buildShareUrls({ ...base, referralCode: CODE });
    for (const platform of SHARE_PLATFORMS) {
      expect(sharedUrl(platform, urls[platform]), platform).toBe(base.url);
    }
  });
});
