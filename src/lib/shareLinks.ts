/**
 * Share-target URLs and button colours for ShareDialog.
 *
 * Every user-supplied value goes through encodeURIComponent. The mailto body
 * used to carry the description and url raw, so "Food & Drink" ended the body
 * at the "&" and the link never reached the email.
 */

import { normalizeReferralCode } from "@/lib/referralCode";

export type SharePlatform = "facebook" | "x" | "linkedin" | "whatsapp" | "email" | "sms";

/** Every way a link leaves the share dialog: a platform button, copy-link or the OS sheet. */
export type ShareMedium = SharePlatform | "copy" | "native";

/** What was shared; becomes utm_campaign (WEB-SHARE-001). "poll" is a "Who's in?" link (WEB-SHARE-006). */
export type ShareCampaign = "event" | "restaurant" | "attraction" | "article" | "playground" | "trip" | "poll";

export const SHARE_UTM_SOURCE = "share";

export const SHARE_PLATFORMS: readonly SharePlatform[] = [
  "facebook",
  "x",
  "linkedin",
  "whatsapp",
  "email",
  "sms",
];

export interface ShareTagInput {
  medium: ShareMedium;
  campaign: ShareCampaign;
  /** The sharer's referral code; null or absent for a signed-out share. */
  referralCode?: string | null;
}

/**
 * The outgoing share link (WEB-SHARE-001): utm_source=share, utm_medium=<how
 * it left>, utm_campaign=<what it is>, and ref=<code> when the sharer has one,
 * so useReferralCapture credits them. Everything else in the query string and
 * the hash is kept.
 *
 * Detail pages pass window.location.href, which still carries the ?ref and
 * utm_* the visitor arrived with. Those are replaced, never forwarded: a
 * signed-out visitor re-sharing a friend's link must not pass the friend's
 * code on, and the new share is a new campaign visit. Only the outgoing link
 * changes; the page's canonical URL is not touched.
 *
 * A url that does not parse is returned unchanged rather than dropped.
 */
export function tagShareUrl(url: string, { medium, campaign, referralCode }: ShareTagInput): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  const params = parsed.searchParams;
  params.delete("ref");
  params.delete("utm_source");
  params.delete("utm_medium");
  params.delete("utm_campaign");
  params.delete("utm_term");
  params.delete("utm_content");
  params.set("utm_source", SHARE_UTM_SOURCE);
  params.set("utm_medium", medium);
  params.set("utm_campaign", campaign);
  const code = normalizeReferralCode(referralCode);
  if (code) params.set("ref", code);
  return parsed.toString();
}

export interface ShareUrlInput {
  /** Subject line for email, e.g. "Jazz Night - Des Moines Events" */
  shareTitle: string;
  /** Short plain-text description (already truncated) */
  shareDescription: string;
  /** One-line message, e.g. "Check out this event: Jazz Night" */
  shareText: string;
  /** "event" | "article" */
  noun: string;
  url: string;
  /**
   * When set, each platform's link carries its own utm_medium and this as
   * utm_campaign (tagShareUrl). Absent, the url goes out as given.
   */
  campaign?: ShareCampaign;
  /** The sharer's referral code, added as ref= when campaign is set. */
  referralCode?: string | null;
}

export function buildShareUrls({
  shareTitle,
  shareDescription,
  shareText,
  noun,
  url,
  campaign,
  referralCode,
}: ShareUrlInput): Record<SharePlatform, string> {
  const link = (medium: SharePlatform) =>
    campaign ? tagShareUrl(url, { medium, campaign, referralCode }) : url;
  const text = encodeURIComponent(shareText);
  return {
    facebook: `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(link("facebook"))}&quote=${text}`,
    x: `https://twitter.com/intent/tweet?text=${text}&url=${encodeURIComponent(link("x"))}`,
    linkedin: `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(link("linkedin"))}`,
    whatsapp: `https://wa.me/?text=${encodeURIComponent(`${shareText} ${link("whatsapp")}`)}`,
    email: `mailto:?subject=${encodeURIComponent(shareTitle)}&body=${encodeURIComponent(
      `${shareDescription}\n\nView ${noun}: ${link("email")}`,
    )}`,
    sms: `sms:?body=${encodeURIComponent(`${shareText} ${link("sms")}`)}`,
  };
}

/**
 * Fill colours for the share buttons, all with white text. Tailwind only
 * generates arbitrary-value classes it can see as literal strings, so the
 * hexes live inside the class names; shareLinks.test.ts parses them back out
 * and asserts every fill (resting and hover) is at least 4.5:1 against white.
 *
 * WCAG contrast against #FFFFFF, resting / hover:
 *   Facebook  #1464D2 5.55 / #0F5BC4 6.34   (brand #1877F2 was 4.23)
 *   X         #000000 21.0 / #1F2937 14.68
 *   LinkedIn  #0A66C2 5.69 / #004182 10.10
 *   WhatsApp  #075E54 7.67 / #054A42 10.17  (brand #25D366 was 1.98)
 *   Email     #C5221F 5.80 / #A51C1A 7.55   (#EA4335 was 3.92)
 *   SMS       #6B46C1 6.42 / #5B21B6 8.98
 */
export const SHARE_BUTTON_CLASSES: Record<SharePlatform, string> = {
  facebook: "bg-[#1464D2] hover:bg-[#0F5BC4] text-white",
  x: "bg-[#000000] hover:bg-[#1F2937] text-white",
  linkedin: "bg-[#0A66C2] hover:bg-[#004182] text-white",
  whatsapp: "bg-[#075E54] hover:bg-[#054A42] text-white",
  email: "bg-[#C5221F] hover:bg-[#A51C1A] text-white",
  sms: "bg-[#6B46C1] hover:bg-[#5B21B6] text-white",
};
