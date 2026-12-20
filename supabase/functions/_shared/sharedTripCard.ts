/**
 * The preview card for a shared trip plan (WEB-SHARE-003).
 *
 * Two readers, one definition: the og-image edge function draws the card from
 * this, and functions/_middleware.ts writes og:title / og:description from it
 * for crawlers that do not run JavaScript. If they each formatted the stops on
 * their own, the image and the text under it would drift apart.
 *
 * No imports and no Deno or Workers APIs, so Deno, the Pages bundler and
 * vitest can all load it.
 *
 * THE INPUT IS WHATEVER get_shared_trip RETURNS. That RPC is WEB-SHARE-002's
 * (migration 20261220000010_get_shared_trip_rpc.sql) and is built in parallel
 * with this, so the reader accepts the shapes it can reasonably take: a json
 * object `{ title, items: [...] }`, the same object wrapped in a one-row
 * array (a RETURNS TABLE / SETOF jsonb result), or a `{ trip, items }` pair.
 * Anything else reads as "no card", which both callers turn into the generic
 * preview - a wrong card is worse than a generic one.
 */

/** share_code is generate_trip_share_code()'s 8 upper-case hex chars; allow some slack. */
const SHARE_CODE_RE = /^[A-Za-z0-9_-]{4,64}$/;

/** Stop names shown on the card. */
export const SHARED_TRIP_CARD_STOPS = 3;

/** Cache-Control for a rendered trip card: a plan can still change, so <= 1h (here 10 minutes). */
export const SHARED_TRIP_CARD_CACHE_CONTROL = "public, max-age=600, s-maxage=600";

export interface SharedTripCard {
  title: string;
  stopCount: number;
  /** The first SHARED_TRIP_CARD_STOPS stop names, in plan order. */
  stops: string[];
}

export function isShareCode(code: string | null | undefined): code is string {
  return typeof code === "string" && SHARE_CODE_RE.test(code);
}

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function num(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
}

function itemName(item: Rec): string {
  return str(item.name) || str(item.title) || str(item.custom_title) || str(item.entity_name);
}

/** "3 stops", "1 stop". */
export function stopCountLabel(n: number): string {
  return `${n} ${n === 1 ? "stop" : "stops"}`;
}

/**
 * The card for an RPC result, or null when there is no shared trip in it
 * (unknown code, not public, unexpected shape).
 */
export function sharedTripCardFrom(raw: unknown): SharedTripCard | null {
  let root: unknown = raw;
  if (Array.isArray(root)) root = root.length === 1 ? root[0] : null;
  // A RETURNS TABLE(get_shared_trip jsonb) row arrives as { get_shared_trip: {...} }.
  if (isRec(root) && isRec(root.get_shared_trip)) root = root.get_shared_trip;
  if (!isRec(root)) return null;

  const trip = isRec(root.trip) ? root.trip : root;
  const title = str(trip.title);
  if (!title) return null;

  const rawItems = Array.isArray(root.items) ? root.items : Array.isArray(trip.items) ? trip.items : [];
  const items = rawItems
    .filter(isRec)
    .map((item, i) => ({
      name: itemName(item),
      day: num(item.day_number ?? item.day),
      order: num(item.order_index ?? item.order ?? item.position),
      i,
    }))
    .sort((a, b) => a.day - b.day || a.order - b.order || a.i - b.i);

  return {
    title,
    stopCount: items.length,
    stops: items.map((it) => it.name).filter(Boolean).slice(0, SHARED_TRIP_CARD_STOPS),
  };
}

/** The badge line on the image, e.g. "4 stops". */
export function sharedTripBadge(card: SharedTripCard): string {
  return stopCountLabel(card.stopCount);
}

/** og:description for the plan, e.g. "4 stops: Zoo, Lunch at X, Science Center and more. A Des Moines plan ...". */
export function sharedTripDescription(card: SharedTripCard): string {
  const more = card.stopCount > card.stops.length ? " and more" : "";
  const list = card.stops.length ? `: ${card.stops.join(", ")}${more}` : "";
  const text = `${stopCountLabel(card.stopCount)}${list}. A Des Moines plan shared on Des Moines Insider.`;
  return text.length > 200 ? `${text.slice(0, 199)}...` : text;
}

/** og:title for the plan. */
export function sharedTripTitle(card: SharedTripCard): string {
  return `${card.title} | Des Moines Insider`;
}
