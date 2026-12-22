/**
 * Clicks on ticket and booking links (WEB-FEAT-105).
 *
 * content_metrics already counts a "click" on a detail page, but it can't say
 * which link was clicked or whether it earns anything, and it mixes in clicks
 * on the related-events rail. Each click here is its own user_analytics row:
 * event_type "outbound_click", with the kind of link, whether it was an
 * affiliate link, and its host in filters_used.
 *
 * Needs analytics consent like every other writer to that table
 * (WEB-LEGAL-014), so the count is a floor, not a total.
 */
import { supabase } from "@/integrations/supabase/client";
import { storage } from "@/lib/safeStorage";
import { createLogger } from "@/lib/logger";
import { analyticsGranted } from "@/lib/analyticsConsent";

const log = createLogger("outboundClicks");
const SESSION_KEY = "dmi-session-id";

export type OutboundLinkKind =
  /** A page that sells tickets to the event. */
  | "ticket"
  /** An event listing that makes no ticket promise. */
  | "event_listing"
  | "hotel_booking"
  | "table_booking";

export interface OutboundClick {
  kind: OutboundLinkKind;
  contentType: "event" | "hotel" | "restaurant";
  contentId: string;
  href: string;
  /** True when the link carries an affiliate id. */
  tagged: boolean;
}

function getSessionId(): string {
  let sessionId = storage.get<string>(SESSION_KEY);
  if (!sessionId) {
    sessionId = crypto.randomUUID();
    storage.set(SESSION_KEY, sessionId);
  }
  return sessionId;
}

function hostOf(href: string): string | null {
  try {
    return new URL(href).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** Fire-and-forget; never throws into the UI and never delays the link. */
export function logOutboundClick(click: OutboundClick): void {
  if (!analyticsGranted()) return;

  void (async () => {
    try {
      // supabase-js resolves with { error } rather than throwing.
      const { error } = await supabase.from("user_analytics").insert({
        event_type: "outbound_click",
        content_type: click.contentType,
        content_id: click.contentId,
        session_id: getSessionId(),
        page_url: window.location.pathname,
        filters_used: {
          link_kind: click.kind,
          tagged: click.tagged,
          link_host: hostOf(click.href),
        },
      });
      if (error) {
        log.warn("logOutboundClick", "insert rejected", { code: error.code, message: error.message });
      }
    } catch (err) {
      log.warn("logOutboundClick", "failed", { error: String(err) });
    }
  })();
}
