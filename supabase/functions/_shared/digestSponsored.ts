/**
 * Sponsored places in the personal weekly digest (WEB-ADS-041).
 *
 * The digest used to do the opposite of the site: it hid sponsored rows from
 * free readers and showed them, unlabelled, to Insider and VIP members, who
 * are sold "Ad-free browsing" (src/lib/planBenefits.ts). The site's rule
 * (src/lib/sponsored.ts) is that a sponsored listing is labelled and shown to
 * every tier that sees ads. This module is that rule for email:
 *
 *   - ad-free readers (Insider, VIP, or a tier we could not read) get no
 *     active sponsored listing at all;
 *   - everyone else gets at most DIGEST_SPONSORED_CAP per section, first, and
 *     each one says "Sponsored" in both the HTML and the plain-text part;
 *   - a sponsorship whose sponsored_until has passed is an ordinary listing.
 *
 * Both copies of the agent (agent-runner's weekly-digest-personal and the
 * standalone agent-weekly-digest) pick and render through here, so the two
 * cannot drift apart again.
 */

/** Sponsored listings allowed per digest section for readers who see ads. */
export const DIGEST_SPONSORED_CAP = 1;

export interface DigestPlaceRow {
  id: string;
  name: string | null;
  is_sponsored?: boolean | null;
  sponsored_until?: string | null;
}

export interface DigestPlace extends DigestPlaceRow {
  /** True when this row is a live sponsorship and must carry the label. */
  sponsored: boolean;
}

/** Same rule as isSponsoredActive in src/lib/sponsored.ts. */
export function isSponsorshipActive(row: DigestPlaceRow, now: Date = new Date()): boolean {
  if (!row.is_sponsored) return false;
  if (!row.sponsored_until) return true;
  const until = new Date(row.sponsored_until).getTime();
  return Number.isFinite(until) ? until > now.getTime() : true;
}

/**
 * Whether this reader's digest is ad-free. A failed tier read counts as
 * ad-free: the reader still gets their digest, minus the paid rows, rather
 * than a paying member being shown an ad we promised them they would not see.
 */
export function digestIsAdFree(tier: string | null | undefined, tierReadFailed: boolean): boolean {
  if (tierReadFailed) return true;
  return tier === "insider" || tier === "vip";
}

export function pickDigestPlaces(
  rows: DigestPlaceRow[],
  opts: { adFree: boolean; limit: number; now?: Date; sponsoredCap?: number },
): DigestPlace[] {
  const now = opts.now ?? new Date();
  const cap = opts.adFree ? 0 : (opts.sponsoredCap ?? DIGEST_SPONSORED_CAP);
  const sponsored: DigestPlace[] = [];
  const organic: DigestPlace[] = [];
  for (const row of rows) {
    if (isSponsorshipActive(row, now)) {
      // Past the cap (or ad-free) a paid row is dropped, never shown unlabelled.
      if (sponsored.length < cap) sponsored.push({ ...row, sponsored: true });
    } else {
      organic.push({ ...row, sponsored: false });
    }
  }
  return [...sponsored, ...organic].slice(0, Math.max(0, opts.limit));
}

export const SPONSORED_LABEL = "Sponsored";

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] ?? c));
}

/**
 * One digest section of places. Returns empty strings for no items so the
 * caller can skip the section.
 */
export function renderDigestPlaces(
  places: DigestPlace[],
  section: { heading: string; path: string; fallbackName: string; site: string },
): { html: string; text: string } {
  if (places.length === 0) return { html: "", text: "" };
  const items = places.map((p) => {
    const name = esc(p.name ?? section.fallbackName);
    const label = p.sponsored ? ` <em>(${SPONSORED_LABEL})</em>` : "";
    return `<li><a href="${section.site}/${section.path}/${encodeURIComponent(p.id)}">${name}</a>${label}</li>`;
  });
  const names = places.map((p) => `${p.name ?? section.fallbackName}${p.sponsored ? ` (${SPONSORED_LABEL})` : ""}`);
  return {
    html: `<h2>${esc(section.heading)}</h2><ul>${items.join("")}</ul>`,
    text: `${section.heading}: ${names.join(", ")}`,
  };
}
