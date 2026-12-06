/**
 * Which paths can be a pSEO page at all, before any database read.
 *
 * Two readers: PseoRoutePage (the client, which renders NotFound for anything
 * else) and functions/_middleware.ts (WEB-SEO-076, which answers 404 to a
 * crawler for the same paths). One definition, so the edge and the page cannot
 * disagree about which URLs exist.
 */
import { allDimensions } from './taxonomy';

// Every slug across all taxonomy dimensions (content_type, location, audience,
// temporal, category) - the universe of valid generic pSEO path segments.
const KNOWN_PSEO_SLUGS = new Set(allDimensions.flatMap((d) => d.values.map((v) => v.slug)));

// Curated prefixes that have their own explicit pSEO routes in App.tsx.
const PSEO_PREFIXES = new Set(['things-to-do', 'nightlife', 'guide']);

/**
 * A path is a candidate pSEO page only when it is one or two segments and
 * either starts with a curated prefix or is composed entirely of recognized
 * taxonomy slugs (e.g. /italian, /brunch/east-village).
 */
export function isKnownPseoPath(pathname: string): boolean {
  const segs = pathname.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
  if (segs.length === 0 || segs.length > 2) return false;
  if (PSEO_PREFIXES.has(segs[0])) return true;
  return segs.every((s) => KNOWN_PSEO_SLUGS.has(s));
}
