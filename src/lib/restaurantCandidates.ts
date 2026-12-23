import { supabase } from "@/integrations/supabase/client";

/**
 * WEB-BE-088: the review queue restaurant-discovery fills. The table is
 * admin-read only; every decision goes through SECURITY DEFINER RPCs
 * (migrations 20261222150010 and 20261224170010).
 */

/** The listing a candidate may be, or may be another branch of. */
export interface RelatedListing {
  id: string;
  name: string;
  slug: string | null;
  location: string | null;
  google_place_id: string | null;
}

export interface RestaurantCandidate {
  id: string;
  google_place_id: string;
  name: string;
  formatted_address: string | null;
  primary_type: string | null;
  same_name_restaurant_ids: string[];
  created_at: string;
  /** Added since the sweep, so approving creates no second listing. */
  listed: RelatedListing | null;
  sameName: RelatedListing[];
}

export type RejectReason =
  | "not_restaurant"
  | "chain"
  | "spam"
  | "duplicate"
  | "out_of_scope"
  | "closed_permanent"
  | "other";

/** blocksName mirrors v_blocks_name in reject_restaurant_candidate. */
export const REJECT_REASONS: { value: RejectReason; label: string; blocksName: boolean }[] = [
  { value: "not_restaurant", label: "Not a restaurant", blocksName: true },
  { value: "chain", label: "Chain or fast food", blocksName: true },
  { value: "duplicate", label: "Already listed", blocksName: false },
  { value: "out_of_scope", label: "Out of the area", blocksName: false },
  { value: "closed_permanent", label: "Closed for good", blocksName: false },
  { value: "spam", label: "Spam or fake", blocksName: true },
  { value: "other", label: "Other (say why)", blocksName: false },
];

export const CANDIDATE_PAGE = 50;
/** bulk-update-restaurants takes at most this many ids a call. */
const ENRICH_MAX = 50;

const LISTING_COLUMNS = "id, name, slug, location, google_place_id";

function fail(error: { code?: string; message: string }): never {
  // The page can ship before `supabase db push` runs.
  if (["42P01", "42703", "PGRST205", "PGRST202"].includes(error.code ?? "")) {
    throw new Error("the review queue's database migration has not been applied yet");
  }
  throw new Error(error.message);
}

/** Pending candidates, newest first, and how many there are in all. A failed read throws. */
export async function fetchCandidates(limit: number): Promise<{ rows: RestaurantCandidate[]; total: number }> {
  const { data, error, count } = await supabase
    .from("restaurant_candidates" as never)
    .select("id, google_place_id, name, formatted_address, primary_type, same_name_restaurant_ids, created_at", {
      count: "exact",
    })
    .eq("status", "pending")
    .order("created_at", { ascending: false })
    .order("id")
    .limit(limit);
  if (error) fail(error);
  const rows = (data ?? []) as unknown as Omit<RestaurantCandidate, "listed" | "sameName">[];
  if (rows.length === 0) return { rows: [], total: count ?? 0 };

  const sameNameIds = [...new Set(rows.flatMap((r) => r.same_name_restaurant_ids))];
  const [byPlace, byId] = await Promise.all([
    supabase.from("restaurants").select(LISTING_COLUMNS).in("google_place_id", rows.map((r) => r.google_place_id)),
    sameNameIds.length > 0
      ? supabase.from("restaurants").select(LISTING_COLUMNS).in("id", sameNameIds)
      : Promise.resolve({ data: [] as RelatedListing[], error: null }),
  ]);
  // Without these an admin can't see that a candidate is a duplicate.
  if (byPlace.error) fail(byPlace.error);
  if (byId.error) fail(byId.error);
  const listings = new Map((byId.data ?? []).map((r) => [r.id, r as RelatedListing]));

  return {
    total: count ?? rows.length,
    rows: rows.map((r) => ({
      ...r,
      listed: (byPlace.data ?? []).find((l) => l.google_place_id === r.google_place_id) ?? null,
      sameName: r.same_name_restaurant_ids.flatMap((id) => listings.get(id) ?? []),
    })),
  };
}

export async function approveCandidate(
  id: string,
): Promise<{ outcome: "added" | "already_listed"; restaurant_id: string }> {
  const { data, error } = await supabase.rpc("approve_restaurant_candidate" as never, { p_candidate_id: id } as never);
  if (error) fail(error);
  return data as unknown as { outcome: "added" | "already_listed"; restaurant_id: string };
}

export async function rejectCandidate(id: string, reason: RejectReason, note: string): Promise<void> {
  const { error } = await supabase.rpc("reject_restaurant_candidate" as never, {
    p_candidate_id: id,
    p_reason_category: reason,
    p_note: note.trim() || null,
  } as never);
  if (error) fail(error);
}

export type RejectedCandidate = Pick<RestaurantCandidate, "id" | "name" | "formatted_address"> & {
  reviewed_at: string | null;
};

export const REJECTED_PAGE = 20;

/** The latest rejections, and how many there are in all. */
export async function fetchRejected(): Promise<{ rows: RejectedCandidate[]; total: number }> {
  const { data, error, count } = await supabase
    .from("restaurant_candidates" as never)
    .select("id, name, formatted_address, reviewed_at", { count: "exact" })
    .eq("status", "rejected")
    .order("reviewed_at", { ascending: false, nullsFirst: false })
    .order("id")
    .limit(REJECTED_PAGE);
  if (error) fail(error);
  const rows = (data ?? []) as unknown as RejectedCandidate[];
  return { rows, total: count ?? rows.length };
}

/** Puts a rejected candidate back in the queue and lifts the block its rejection added. */
export async function undoRejection(id: string): Promise<{ still_blocked: boolean }> {
  const { data, error } = await supabase.rpc(
    "undo_restaurant_candidate_rejection" as never,
    { p_candidate_id: id } as never,
  );
  if (error) fail(error);
  return data as unknown as { still_blocked: boolean };
}

/**
 * Runs Google enrichment on newly approved listings and returns the ids that
 * still need it. bulk-update-restaurants allows five calls in 15 minutes, so
 * the ids a refused call leaves behind go out together in the next one.
 */
export async function enrichListings(ids: string[]): Promise<{ left: string[]; reason: string | null }> {
  const batch = ids.slice(0, ENRICH_MAX);
  const rest = ids.slice(ENRICH_MAX);
  const { data, error } = await supabase.functions.invoke("bulk-update-restaurants", {
    body: { restaurantIds: batch, batchSize: batch.length },
  });
  if (error) {
    const status = (error as { context?: { status?: number } }).context?.status;
    return { left: ids, reason: status === 429 ? "the limit is five runs in 15 minutes" : error.message };
  }
  const result = data as { success?: boolean; error?: string; errorDetails?: { id: string; error: string }[] } | null;
  if (!result?.success) return { left: ids, reason: result?.error ?? "enrichment did not finish" };
  const failed = result.errorDetails ?? [];
  return { left: [...failed.map((f) => f.id), ...rest], reason: failed.length > 0 ? failed[0].error || "enrichment failed" : null };
}

export function candidateMapsLink(c: Pick<RestaurantCandidate, "name" | "formatted_address" | "google_place_id">): string {
  const q = encodeURIComponent([c.name, c.formatted_address].filter(Boolean).join(", "));
  return `https://www.google.com/maps/search/?api=1&query=${q}&query_place_id=${encodeURIComponent(c.google_place_id)}`;
}
