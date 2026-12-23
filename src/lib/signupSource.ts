/**
 * Where a sign-up or a checkout came from (WEB-ADS-042): the campaign from
 * campaignAttribution plus the paywall feature that sent the visitor here.
 *
 * Labels only. The server cleans them again (_shared/signupSource.ts and
 * clean_source_label in SQL) and no price or plan is ever read from them.
 */
import { firstTouchSource, resolveCampaignAttribution } from "@/lib/campaignAttribution";

/** The key in the sign-up metadata that 20261221150010's trigger reads. */
export const SIGNUP_SOURCE_METADATA_KEY = "signup_source";

/** Same pattern as cleanFeature in _shared/signupSource.ts. */
const FEATURE_RE = /^[a-z][a-z0-9_]{0,49}$/;

let lastFeature: string | null = null;

export function paywallFeature(value: string | null | undefined): string | null {
  return value && FEATURE_RE.test(value) ? value : null;
}

/** `?from=` on this URL, or inside the `?redirect=` a paywall sent to /auth. */
export function featureFromSearch(search: string): string | null {
  const params = new URLSearchParams(search);
  const redirect = params.get("redirect") ?? "";
  return (
    paywallFeature(params.get("from")) ??
    paywallFeature(new URLSearchParams(redirect.split("?")[1] ?? "").get("from"))
  );
}

/** Memory only, so it needs no consent; it ends with the tab. */
export function rememberPaywallFeature(search: string): void {
  lastFeature = featureFromSearch(search) ?? lastFeature;
}

function compact(values: Record<string, string | null>): Record<string, string> | null {
  const found = Object.entries(values).filter((e): e is [string, string] => !!e[1]);
  return found.length ? Object.fromEntries(found) : null;
}

/** What a new account carries, or null when nothing is known. */
export function signupSource(search: string): Record<string, string> | null {
  return compact({
    ...resolveCampaignAttribution(search),
    first_touch_source: firstTouchSource(),
    via: featureFromSearch(search) ?? lastFeature,
  });
}

/** Sign-up metadata with the source added; unchanged when nothing is known. */
export function withSignupSource(
  metadata: Record<string, unknown> | undefined,
  search: string,
): Record<string, unknown> | undefined {
  const source = signupSource(search);
  return source ? { ...(metadata ?? {}), [SIGNUP_SOURCE_METADATA_KEY]: source } : metadata;
}

/** What create-subscription-checkout is sent as `source`, or null. */
export function checkoutSource(search: string): Record<string, string> | null {
  return compact({ ...resolveCampaignAttribution(search), from: featureFromSearch(search) });
}

/** Test seam. */
export function resetPaywallFeatureForTests(): void {
  lastFeature = null;
}
