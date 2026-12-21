/**
 * Static registry for affiliate ad partners.
 * Maps brands to their creative assets. The tracking links come from
 * supabase/functions/_shared/hotelAffiliates.ts, the one list of programmes.
 */
import { HOTEL_AFFILIATE_PROGRAMMES } from '../../supabase/functions/_shared/hotelAffiliates.ts';

export type AffiliateAdSize = '728x90' | '300x250' | '160x600';

export interface AffiliatePartner {
  id: string;
  name: string;
  affiliateUrl: string;
  /** Null for a brand that has sent no banner creative (Choice, Hilton). */
  assets: Record<AffiliateAdSize, string> | null;
  /** The banner switch. It does not affect booking links on hotel pages. */
  isActive: boolean;
}

// WEB-ADS-007: `sidebar` dropped here too. AffiliateAdBanner is reachable only
// through AdBanner, whose placement prop no longer admits it, so the branch was
// unreachable the moment the campaign placement went.
export type AffiliatePlacement = 'top_banner' | 'below_fold' | 'featured_spot';

/** Maps ad placements to the image size used for that slot */
export const AFFILIATE_PLACEMENT_SIZE_MAP: Record<AffiliatePlacement, AffiliateAdSize> = {
  top_banner: '728x90',
  below_fold: '728x90',
  featured_spot: '300x250',
};

/** Brands with creative under public/ads/affiliates/<id>/. */
const BRANDS_WITH_BANNERS: ReadonlySet<string> = new Set(['hyatt', 'ihg', 'marriott']);

function bannerAssets(id: string): Record<AffiliateAdSize, string> {
  return {
    '728x90': `/ads/affiliates/${id}/728x90.jpeg`,
    '300x250': `/ads/affiliates/${id}/300x250.jpeg`,
    '160x600': `/ads/affiliates/${id}/160x600.jpeg`,
  };
}

export const AFFILIATE_PARTNERS: AffiliatePartner[] = HOTEL_AFFILIATE_PROGRAMMES.map((p) => {
  const hasBanners = BRANDS_WITH_BANNERS.has(p.id);
  return {
    id: p.id,
    name: p.name,
    affiliateUrl: p.brandLink,
    assets: hasBanners ? bannerAssets(p.id) : null,
    isActive: hasBanners,
  };
});

/**
 * Returns only partners flagged as active that have a banner to show. `isActive` above is the only
 * switch: the admin page shows it read-only (plan WP6).
 */
export function getActiveAffiliatePartners(): AffiliatePartner[] {
  return AFFILIATE_PARTNERS.filter((p) => p.isActive && p.assets !== null);
}
