/**
 * WEB-SHARE-007: record a share server-side and read an item's share count.
 *
 * record_share dedupes on (target, person, day): the signed-in user's id, or
 * else the token kept here. The token is a random id with no link to anything
 * else, and the server stores only its md5. Without analytics consent it lives
 * in sessionStorage, so nothing persistent is written for a visitor who
 * declined; with consent it persists so a repeat visit the same day still
 * counts once.
 *
 * Recording is fire-and-forget. A failure is logged as a warning (no toast)
 * and never reaches the share itself.
 */
import { supabase } from "@/integrations/supabase/client";
import { storage, sessionStore } from "@/lib/safeStorage";
import { handleError, ErrorSeverity } from "@/lib/errorHandler";
import { analyticsGranted } from "@/lib/analyticsConsent";

export type ShareTargetType = "event" | "restaurant" | "attraction" | "article" | "playground" | "trip";

export type ShareChannel =
  | "facebook"
  | "x"
  | "linkedin"
  | "whatsapp"
  | "email"
  | "sms"
  | "copy"
  | "native";

export interface ShareTarget {
  type: ShareTargetType;
  id: string;
}

/** Below this a count is not shown: "Shared 2 times" reads as unpopular. */
export const SHARE_COUNT_DISPLAY_MIN = 5;

const TOKEN_KEY = "dmi-share-token";

function newToken(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function getShareClientToken(): string {
  const store = analyticsGranted() ? storage : sessionStore;
  let token = store.getString(TOKEN_KEY);
  if (!token) {
    token = newToken();
    store.setString(TOKEN_KEY, token);
  }
  return token;
}

/**
 * Record one share. Resolves whether or not the write worked; never throws.
 */
export async function recordShare(target: ShareTarget | undefined, platform: ShareChannel): Promise<void> {
  if (!target?.id) return;
  try {
    const { error } = await supabase.rpc("record_share", {
      p_target_type: target.type,
      p_target_id: target.id,
      p_platform: platform,
      p_client_token: getShareClientToken(),
    });
    if (error) throw error;
  } catch (error) {
    handleError(
      error,
      { component: "shareTracking", action: "recordShare", metadata: { type: target.type, platform } },
      ErrorSeverity.WARNING,
    );
  }
}

/**
 * Read a target's share count. Throws on failure so the caller can tell a
 * failed read from a real zero.
 */
export async function fetchShareCount(target: ShareTarget): Promise<number> {
  const { data, error } = await supabase.rpc("get_share_count", {
    p_target_type: target.type,
    p_target_id: target.id,
  });
  if (error) throw error;
  if (typeof data !== "number" || !Number.isFinite(data)) {
    throw new Error("get_share_count returned no number");
  }
  return data;
}

/**
 * The text to show for a count, or null for nothing. Null below the
 * threshold and for an unknown count (a failed read is not a zero).
 */
export function shareCountLabel(count: number | null | undefined): string | null {
  if (typeof count !== "number" || !Number.isFinite(count)) return null;
  if (count < SHARE_COUNT_DISPLAY_MIN) return null;
  return `Shared ${count.toLocaleString("en-US")} times`;
}
