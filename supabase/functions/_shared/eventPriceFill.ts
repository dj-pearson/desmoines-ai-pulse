/**
 * Fill a price onto an event that was stored without one (WEB-BE-084).
 *
 * The stored row wins whenever it names anything at all: "Free", "$25" and "On
 * sale soon" may be an admin's words. Only a blank or the ingest placeholder
 * counts as missing. A price from a different site is refused too, because a
 * resale floor printed next to the venue's own ticket link would be wrong.
 */

interface PricedListing {
  price?: string | null;
  source_url?: string | null;
}

const hostOf = (url: string | null | undefined): string | null => {
  try {
    return new URL(url ?? "").hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
};

const isMissing = (price: string | null | undefined): boolean =>
  !price?.trim() || /^see website$/i.test(price.trim());

/** PURE. The price to write onto `existing`, or null to leave it alone. */
export function fillMissingPrice(existing: PricedListing, incoming: PricedListing): string | null {
  const next = incoming.price?.trim() ?? "";
  // Has to state an amount or say free; "Varies" tells a reader nothing new.
  if (!isMissing(existing.price) || !/\$\s*\d|\bfree\b/i.test(next)) return null;
  const host = hostOf(existing.source_url);
  return host && host === hostOf(incoming.source_url) ? next : null;
}
