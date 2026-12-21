/**
 * Admin share analytics (WEB-SHARE-008).
 *
 * get_share_analytics (migration 20261220000080) returns one jsonb object
 * whose sections each carry either their figures or an `error`. This module
 * turns that into typed sections where an unreadable figure is a reason, not
 * a zero: the admin page renders "Unavailable - <reason>" for it.
 */

// Both members declare both keys so the union reads without strictNullChecks,
// which this app's tsconfig leaves off (narrowing on `ok` alone does not work
// there).
export type Readable<T> =
  | { ok: true; value: T; reason?: undefined }
  | { ok: false; reason: string; value?: undefined };

export interface ShareTopItem {
  targetType: string;
  targetId: string;
  title: string | null;
  shares: number;
}

export interface SharePlatformRow {
  platform: string;
  shares: number;
}

export interface ShareAnalytics {
  days: number | null;
  topItems: Readable<ShareTopItem[]>;
  byPlatform: Readable<{ rows: SharePlatformRow[]; total: number }>;
  accountSignupsFromReferral: Readable<number>;
  newsletterFromShare: Readable<number>;
  newsletterFromReferral: Readable<number>;
  busiestSourceShares: Readable<number>;
  distinctSources: Readable<number>;
  /** Visits from shares are recorded nowhere server-side. Always unavailable. */
  visitsFromShares: Readable<number>;
}

export const SHARE_VISITS_UNAVAILABLE_REASON =
  "visits are not recorded server-side; filter utm_source=share in the web analytics provider";

export const SHARE_ANALYTICS_RANGES = [7, 30] as const;
export type ShareAnalyticsRange = (typeof SHARE_ANALYTICS_RANGES)[number];

function unavailable<T>(reason: string): Readable<T> {
  return { ok: false, reason };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A count from jsonb: bigint arrives as a number; anything else is not a count. */
function toCount(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  return null;
}

function sectionOf(raw: Record<string, unknown>, key: string): Record<string, unknown> | string {
  const section = raw[key];
  if (!isRecord(section)) return `the "${key}" section was missing from the response`;
  if (typeof section.error === "string" && section.error) return section.error;
  return section;
}

function countIn(raw: Record<string, unknown>, key: string, field: string): Readable<number> {
  const section = sectionOf(raw, key);
  if (typeof section === "string") return unavailable(section);
  const n = toCount(section[field]);
  return n === null ? unavailable(`"${key}.${field}" was not a count`) : { ok: true, value: n };
}

function parseTopItems(raw: Record<string, unknown>): Readable<ShareTopItem[]> {
  const section = sectionOf(raw, "top_items");
  if (typeof section === "string") return unavailable(section);
  if (!Array.isArray(section.rows)) return unavailable('"top_items.rows" was not a list');
  const items: ShareTopItem[] = [];
  for (const row of section.rows) {
    const shares = isRecord(row) ? toCount(row.shares) : null;
    if (!isRecord(row) || typeof row.target_type !== "string" || typeof row.target_id !== "string" || shares === null) {
      return unavailable('a "top_items" row was malformed');
    }
    items.push({
      targetType: row.target_type,
      targetId: row.target_id,
      title: typeof row.title === "string" && row.title ? row.title : null,
      shares,
    });
  }
  return { ok: true, value: items };
}

function parseByPlatform(raw: Record<string, unknown>): ShareAnalytics["byPlatform"] {
  const section = sectionOf(raw, "by_platform");
  if (typeof section === "string") return unavailable(section);
  const total = toCount(section.total);
  if (!Array.isArray(section.rows) || total === null) return unavailable('"by_platform" was malformed');
  const rows: SharePlatformRow[] = [];
  for (const row of section.rows) {
    const shares = isRecord(row) ? toCount(row.shares) : null;
    if (!isRecord(row) || typeof row.platform !== "string" || shares === null) {
      return unavailable('a "by_platform" row was malformed');
    }
    rows.push({ platform: row.platform, shares });
  }
  return { ok: true, value: { rows, total } };
}

/** Every figure unavailable for one reason: the RPC failed or was not called. */
export function shareAnalyticsUnavailable(reason: string): ShareAnalytics {
  return {
    days: null,
    topItems: unavailable(reason),
    byPlatform: unavailable(reason),
    accountSignupsFromReferral: unavailable(reason),
    newsletterFromShare: unavailable(reason),
    newsletterFromReferral: unavailable(reason),
    busiestSourceShares: unavailable(reason),
    distinctSources: unavailable(reason),
    visitsFromShares: unavailable(SHARE_VISITS_UNAVAILABLE_REASON),
  };
}

export function parseShareAnalytics(raw: unknown): ShareAnalytics {
  if (!isRecord(raw)) return shareAnalyticsUnavailable("the analytics response was empty or not an object");
  return {
    days: toCount(raw.days),
    topItems: parseTopItems(raw),
    byPlatform: parseByPlatform(raw),
    accountSignupsFromReferral: countIn(raw, "signups", "accounts_from_referral"),
    newsletterFromShare: countIn(raw, "newsletter", "from_share"),
    newsletterFromReferral: countIn(raw, "newsletter", "from_referral"),
    busiestSourceShares: countIn(raw, "sources", "busiest_source_shares"),
    distinctSources: countIn(raw, "sources", "distinct_sources"),
    visitsFromShares: unavailable(SHARE_VISITS_UNAVAILABLE_REASON),
  };
}

/** The reason an RPC error gives, in words an admin can act on. */
export function shareAnalyticsErrorReason(error: { code?: string; message?: string } | null | undefined): string {
  if (!error) return "the analytics could not be read";
  if (error.code === "42501") return "admin access is required";
  if (error.code === "42883" || error.code === "PGRST202") {
    return "get_share_analytics is not deployed (migration 20261220000080)";
  }
  return error.message || "the analytics could not be read";
}

