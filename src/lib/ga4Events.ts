/**
 * GA4 conversion events (WEB-ADS-042).
 *
 * index.html queues gtag() calls even while consent is denied and gtag.js is
 * not loaded, so the check is here: without the analytics category nothing is
 * queued, and a later grant cannot send what happened before it.
 */
import { analyticsGranted } from "@/lib/analyticsConsent";

export type Ga4Conversion = "sign_up" | "generate_lead" | "purchase";

export function sendGa4Conversion(event: Ga4Conversion, params: Record<string, unknown> = {}): void {
  if (typeof window === "undefined" || !analyticsGranted()) return;
  (window as Window & { gtag?: (...args: unknown[]) => void }).gtag?.("event", event, {
    ...params,
    // GA4 fills this from the address bar otherwise, and the confirm page's
    // address holds a newsletter token.
    page_location: window.location.origin + window.location.pathname,
  });
}
