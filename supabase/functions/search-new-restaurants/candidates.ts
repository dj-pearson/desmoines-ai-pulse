/**
 * Which Places results are new, and which are another location of a listed
 * restaurant.
 *
 * Identity is the Google place id. The search used to also drop any result
 * whose name matched a listed row, and it built that name set only from rows
 * that HAVE a place id, so a name match was by construction a different place:
 * a second location (a local mini-chain's Ankeny branch after its Ingersoll
 * one). The admin was never shown it. A same-name result is now kept and
 * carries the listings it shares a name with, so the admin decides.
 */

export interface ListedRestaurant {
  name: string | null;
  location: string | null;
  google_place_id: string | null;
}

export interface SameNameListing {
  location: string | null;
  has_place_id: boolean;
}

export interface ListedIndex {
  placeIds: Set<string>;
  byName: Map<string, SameNameListing[]>;
}

/** Lowercase, straight apostrophes, single spaces: "Fong's  Pizza" == "fong’s pizza". */
export function restaurantNameKey(name: string | null | undefined): string {
  return (name ?? "")
    .toLowerCase()
    .replace(/[‘’ʼ`]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function indexListed(rows: ListedRestaurant[]): ListedIndex {
  const placeIds = new Set<string>();
  const byName = new Map<string, SameNameListing[]>();
  for (const row of rows) {
    if (row.google_place_id) placeIds.add(row.google_place_id);
    const key = restaurantNameKey(row.name);
    if (!key) continue;
    const list = byName.get(key) ?? [];
    list.push({ location: row.location ?? null, has_place_id: !!row.google_place_id });
    byName.set(key, list);
  }
  return { placeIds, byName };
}

export type CandidateVerdict =
  | { kind: "listed" }
  | { kind: "new"; sameNameListings: SameNameListing[] };

/**
 * "listed" only when the place id is already in the table. Otherwise new, with
 * any same-name listings attached (empty when the name is unknown). A listing
 * with no place id may be this very place, unlinked; the admin sees
 * has_place_id: false and checks the address.
 */
export function classifyCandidate(
  placeId: string | null | undefined,
  name: string | null | undefined,
  index: ListedIndex,
): CandidateVerdict {
  if (placeId && index.placeIds.has(placeId)) return { kind: "listed" };
  return { kind: "new", sameNameListings: index.byName.get(restaurantNameKey(name)) ?? [] };
}
