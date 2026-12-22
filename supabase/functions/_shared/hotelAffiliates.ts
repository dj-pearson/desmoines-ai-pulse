/**
 * The hotel affiliate programmes, in one place (WEB-FEAT-021).
 *
 * There were three accounts of this: hotels/<Brand>/affiliate.txt (impact.com
 * short links), src/lib/affiliateAds.ts (three of the five), and
 * generate-hotel-affiliate-urls (Partnerize, Awin and CJ credentials nobody
 * had, so it never wrote a row). The web app and the edge function both import
 * this file now. It must stay free of Deno and browser APIs.
 *
 * SHORT LINKS CANNOT BOOK A HOTEL. impact.com's help says "Deep links can only
 * be created from a full tracking URL", in this shape:
 *
 *   https://{tracking domain}/c/{Account ID}/{Ad ID}/{Campaign ID}?u={encoded page}
 *
 * brandLink below is a short ("vanity") link. It opens whatever page impact.com
 * has stored for it, never the hotel the guest picked, so it is for brand
 * banners only. The full link behind it is only visible after signing in
 * (Vanity Links, More, Edit, "Tracking URL"); the owner saves it as the Supabase
 * secret named in trackingLinkEnv. Until then no hotel link is written, and the
 * hotel keeps its plain website link.
 * https://help.impact.com/en/support/solutions/articles/48001232376-deep-link-without-logging-into-impact-com
 */

export interface HotelAffiliateProgramme {
  id: "choice" | "hilton" | "hyatt" | "ihg" | "marriott";
  name: string;
  /** Short impact.com link for brand banners. Carries no destination. */
  brandLink: string;
  /** Supabase secret holding the full /c/{account}/{ad}/{campaign} link. */
  trackingLinkEnv: string;
  /** The only site a deep link for this brand may point at. */
  site: string;
}

export const HOTEL_AFFILIATE_PROGRAMMES: readonly HotelAffiliateProgramme[] = [
  { id: "choice", name: "Choice", brandLink: "https://choice.mtko.net/7XaD7O", trackingLinkEnv: "HOTEL_IMPACT_LINK_CHOICE", site: "choicehotels.com" },
  { id: "hilton", name: "Hilton", brandLink: "https://hilton.ijrn.net/bkbJvP", trackingLinkEnv: "HOTEL_IMPACT_LINK_HILTON", site: "hilton.com" },
  { id: "hyatt", name: "Hyatt", brandLink: "https://hyatt.jewn.net/DWyqGG", trackingLinkEnv: "HOTEL_IMPACT_LINK_HYATT", site: "hyatt.com" },
  { id: "ihg", name: "IHG", brandLink: "https://ihg.hmxg.net/5kaEq9", trackingLinkEnv: "HOTEL_IMPACT_LINK_IHG", site: "ihg.com" },
  { id: "marriott", name: "Marriott", brandLink: "https://marriott.pxf.io/en1QGZ", trackingLinkEnv: "HOTEL_IMPACT_LINK_MARRIOTT", site: "marriott.com" },
];

const FULL_TRACKING_PATH = /^\/c\/\d+\/\d+\/\d+\/?$/;

function parseHttps(value: string | null | undefined): URL | null {
  try {
    const url = new URL((value ?? "").trim());
    return url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/**
 * The programme for a hotels.brand_parent value, or null.
 *
 * Matched on the first word, because the column holds "Choice", "Choice
 * Hotels", "Choice Hotels (Radisson Americas)", "Marriott" and "Marriott
 * International" for two companies.
 */
export function hotelAffiliateProgramme(
  brandParent: string | null | undefined,
): HotelAffiliateProgramme | null {
  const first = (brandParent ?? "").trim().toLowerCase().split(/[^a-z0-9]+/)[0];
  return HOTEL_AFFILIATE_PROGRAMMES.find((p) => p.id === first) ?? null;
}

/** True for a full impact.com link, the only kind that can carry a page. */
export function isImpactTrackingLink(link: string | null | undefined): boolean {
  const url = parseHttps(link);
  return url !== null && FULL_TRACKING_PATH.test(url.pathname);
}

/** The page a full impact.com link points at (its `u`), or null. */
export function impactDestination(link: string | null | undefined): string | null {
  return isImpactTrackingLink(link) ? parseHttps(link)!.searchParams.get("u") : null;
}

/**
 * True for a hotel programme link that opens the brand's page instead of a
 * hotel's: one of the short links above, or a full link with no `u`. A short
 * link made in impact.com for one hotel has a different code, so it is not
 * caught here.
 */
export function isBrandOnlyAffiliateLink(link: string | null | undefined): boolean {
  const url = parseHttps(link);
  if (!url) return false;
  const bare = `${url.origin}${url.pathname.replace(/\/$/, "")}`;
  if (HOTEL_AFFILIATE_PROGRAMMES.some((p) => p.brandLink === bare)) return true;
  return isImpactTrackingLink(link) && !impactDestination(link);
}

export type HotelAffiliateResult =
  | {
    url: string;
    /**
     * For hotels.affiliate_provider: the site the guest lands on. Shipped
     * Android builds print it ("Book on hilton.com"), so never the network.
     */
    provider: string;
    reason: null;
  }
  | { url: null; reason: string };

/**
 * The tracked link to one hotel's own page, or why there isn't one.
 * `readLink` looks up a trackingLinkEnv name (Deno.env.get in the function).
 */
export function hotelAffiliateUrl(
  hotel: { brand_parent: string | null; website: string | null },
  readLink: (envName: string) => string | undefined,
): HotelAffiliateResult {
  const programme = hotelAffiliateProgramme(hotel.brand_parent);
  if (!programme) return { url: null, reason: "no affiliate programme for this brand" };

  const link = readLink(programme.trackingLinkEnv)?.trim();
  if (!link) return { url: null, reason: `${programme.trackingLinkEnv} is not set` };
  if (!isImpactTrackingLink(link)) {
    return {
      url: null,
      reason: `${programme.trackingLinkEnv} is not a full impact.com tracking link (https://.../c/1/2/3)`,
    };
  }

  const website = parseHttps(hotel.website);
  const host = website?.hostname.toLowerCase() ?? "";
  if (!website || (host !== programme.site && !host.endsWith(`.${programme.site}`))) {
    return { url: null, reason: `website is not on ${programme.site}` };
  }

  const url = parseHttps(link)!;
  url.searchParams.set("subId1", "stay");
  url.searchParams.set("u", website.toString());
  return { url: url.toString(), provider: programme.site, reason: null };
}
