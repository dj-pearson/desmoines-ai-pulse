/**
 * SeatGeek partner tagging (WEB-FEAT-105). The one place a SeatGeek link gets
 * the partner id.
 *
 * The parameter is `aid`. SeatGeek's API documentation, section "Partners"
 * (https://seatgeek.github.io/, read 2026-12-21): "aid: optional, default is
 * null. Adding the aid argument will append an aid to all URLs". This appends
 * the same argument to the event URLs already stored, so no re-scrape is
 * needed and events.source_url stays the plain page.
 *
 * Off until VITE_SEATGEEK_PARTNER_ID holds an id. SeatGeek also runs its
 * programme through affiliate networks, whose links are redirects rather than
 * an `aid`. An id from a network must not go here: the link would be labelled
 * as paid and earn nothing. Only a numeric id, the form SeatGeek documents,
 * switches tagging on; anything else reads as unset.
 */

/** The configured partner id, or null when unset or not a numeric id. */
export function seatgeekPartnerId(): string | null {
  const id = String(import.meta.env.VITE_SEATGEEK_PARTNER_ID ?? "").trim();
  return /^\d+$/.test(id) ? id : null;
}

/**
 * The link with the partner id on it, or null when there is nothing to tag:
 * no id, or not an http(s) seatgeek.com URL. Callers keep their own URL on null.
 */
export function seatgeekPartnerUrl(
  url: string | null | undefined,
  partnerId: string | null = seatgeekPartnerId(),
): string | null {
  if (!partnerId || !url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (!/(^|\.)seatgeek\.com$/.test(parsed.hostname)) return null;
  parsed.searchParams.set("aid", partnerId);
  return parsed.href;
}
