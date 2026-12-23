/**
 * Where an account or a subscription came from (WEB-ADS-042).
 *
 * utm_* values and the paywall feature arrive from a URL anybody can type, by
 * way of the browser, so they are labels and nothing else: cleaned here before
 * they reach Stripe metadata, cleaned again when the webhook reads them back,
 * and never read by anything that decides a plan or a price.
 *
 * clean_source_label() in 20261221150010 applies the same rule in SQL and
 * src/lib/signupSource.ts the same feature pattern; signup-source.test.ts
 * holds the first two together.
 */

/** Printable ASCII a campaign tag uses. No @ (an address), no quotes or markup. */
const LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9 _.:+|/()&%-]{0,99}$/;
/** A key such as save_searches, as UpgradeModal names its features. */
const FEATURE_RE = /^[a-z][a-z0-9_]{0,49}$/;

export interface SubscriptionSource {
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  paywall_feature: string | null;
}

export function cleanLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const label = value.trim().slice(0, 100);
  return LABEL_RE.test(label) ? label : null;
}

export function cleanFeature(value: unknown): string | null {
  return typeof value === "string" && FEATURE_RE.test(value) ? value : null;
}

const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};

/** The utm trio in one place, or null when it names neither a source nor a campaign. */
function campaign(value: unknown) {
  const v = asRecord(value);
  const found = {
    utm_source: cleanLabel(v.utm_source),
    utm_medium: cleanLabel(v.utm_medium),
    utm_campaign: cleanLabel(v.utm_campaign),
  };
  return found.utm_source || found.utm_campaign ? found : null;
}

/**
 * The source one checkout carries. The campaign this visit arrived on wins;
 * without one it is the campaign the account signed up from, so somebody who
 * subscribes a week later on another device still counts for it.
 */
export function resolveSubscriptionSource(
  requested: unknown,
  account: unknown,
): SubscriptionSource {
  return {
    ...(campaign(requested) ?? campaign(account) ??
      { utm_source: null, utm_medium: null, utm_campaign: null }),
    paywall_feature: cleanFeature(asRecord(requested).from),
  };
}

/** Stripe metadata: only the keys that have a value. */
export function sourceMetadata(source: SubscriptionSource): Record<string, string> {
  return Object.fromEntries(
    Object.entries(source).filter((e): e is [string, string] => !!e[1]),
  );
}

/**
 * What the checkout idempotency key needs added. Stripe refuses a reused key
 * whose parameters differ, so without this, opening checkout from a second
 * paywall inside the same minute would fail instead of selling the plan.
 * Hashed because Stripe caps a key at 255 characters.
 */
export async function sourceKeySuffix(source: SubscriptionSource): Promise<string> {
  const metadata = sourceMetadata(source);
  if (Object.keys(metadata).length === 0) return "";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(metadata)));
  return ":" + Array.from(new Uint8Array(digest).slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

interface SourceWriter {
  from(table: string): {
    update(row: SubscriptionSource): {
      match(match: Record<string, string>): PromiseLike<{ error: { code?: string; message: string } | null }>;
    };
  };
}

/**
 * Write a paid checkout's source onto its subscription row.
 *
 * A separate UPDATE, and it never throws: the columns arrive with
 * 20261221150010, and folding them into the row write would make every paid
 * checkout fail and be redelivered until that is applied.
 */
export async function recordSubscriptionSource(
  supabase: SourceWriter,
  metadata: Record<string, unknown>,
  match: { user_id: string; stripe_subscription_id: string },
): Promise<void> {
  const row: SubscriptionSource = {
    utm_source: cleanLabel(metadata.utm_source),
    utm_medium: cleanLabel(metadata.utm_medium),
    utm_campaign: cleanLabel(metadata.utm_campaign),
    paywall_feature: cleanFeature(metadata.paywall_feature),
  };
  // Written even when empty: a returning subscriber's row is reused, and it
  // must not keep the source of the subscription before this one.
  try {
    const { error } = await supabase.from("user_subscriptions").update(row).match(match);
    if (error) {
      console.error(
        `Source not recorded for subscription ${match.stripe_subscription_id} ` +
          `(${error.code ?? "no code"}: ${error.message}). Apply 20261221150010 if this is 42703/PGRST204.`,
      );
    }
  } catch (error) {
    console.error(`Source not recorded for subscription ${match.stripe_subscription_id}:`, error);
  }
}
