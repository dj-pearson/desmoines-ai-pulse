/**
 * The pSEO taxonomy the edge functions accept (WEB-SEC-096).
 *
 * generate-pseo-page used to take whatever { dimension, slug, name } it was
 * sent and put `name` straight into the Claude prompt, the page title and the
 * published slug, and enqueue_pseo_generation was anon-callable, so anyone
 * could queue a page worded by them and paid for by us. Now a request is
 * accepted only when its page type is in PAGE_TYPES and every dimension is a
 * { dimension, slug } pair listed here, and the name used downstream is this
 * file's, never the request's.
 *
 * The values are src/pseo/taxonomy.ts's (slug, name, dimension, tier), which a
 * deployed function cannot import. pseo-taxonomy-gate.test.ts compares the two
 * and fails on any difference, so edit both or neither.
 *
 * Kept free of Deno APIs so that test can read it.
 */

export type PseoDimensionKey = "content_type" | "location" | "audience" | "temporal" | "category";

export interface PseoDimValue {
  slug: string;
  name: string;
  dimension: PseoDimensionKey;
  tier: 1 | 2 | 3;
}

export const CONTENT_TYPES: readonly PseoDimValue[] = [
  { slug: "things-to-do", name: "Things to Do", dimension: "content_type", tier: 1 },
  { slug: "events", name: "Events", dimension: "content_type", tier: 1 },
  { slug: "restaurants", name: "Restaurants", dimension: "content_type", tier: 1 },
  { slug: "attractions", name: "Attractions", dimension: "content_type", tier: 1 },
  { slug: "nightlife", name: "Nightlife", dimension: "content_type", tier: 2 },
  { slug: "outdoors", name: "Outdoor Activities", dimension: "content_type", tier: 2 },
];

export const LOCATIONS: readonly PseoDimValue[] = [
  { slug: "downtown", name: "Downtown Des Moines", dimension: "location", tier: 1 },
  { slug: "east-village", name: "East Village", dimension: "location", tier: 1 },
  { slug: "valley-junction", name: "Valley Junction", dimension: "location", tier: 1 },
  { slug: "drake", name: "Drake", dimension: "location", tier: 2 },
  { slug: "beaverdale", name: "Beaverdale", dimension: "location", tier: 2 },
  { slug: "sherman-hill", name: "Sherman Hill", dimension: "location", tier: 2 },
  { slug: "ingersoll", name: "Ingersoll", dimension: "location", tier: 2 },
  { slug: "west-des-moines", name: "West Des Moines", dimension: "location", tier: 1 },
  { slug: "ankeny", name: "Ankeny", dimension: "location", tier: 1 },
  { slug: "urbandale", name: "Urbandale", dimension: "location", tier: 2 },
  { slug: "johnston", name: "Johnston", dimension: "location", tier: 2 },
  { slug: "altoona", name: "Altoona", dimension: "location", tier: 2 },
  { slug: "clive", name: "Clive", dimension: "location", tier: 3 },
  { slug: "waukee", name: "Waukee", dimension: "location", tier: 2 },
  { slug: "pleasant-hill", name: "Pleasant Hill", dimension: "location", tier: 3 },
  { slug: "windsor-heights", name: "Windsor Heights", dimension: "location", tier: 3 },
];

export const AUDIENCES: readonly PseoDimValue[] = [
  { slug: "families", name: "For Families", dimension: "audience", tier: 1 },
  { slug: "date-night", name: "Date Night", dimension: "audience", tier: 1 },
  { slug: "foodies", name: "For Foodies", dimension: "audience", tier: 1 },
  { slug: "budget", name: "Budget-Friendly", dimension: "audience", tier: 1 },
  { slug: "tourists", name: "For Visitors", dimension: "audience", tier: 1 },
  { slug: "couples", name: "For Couples", dimension: "audience", tier: 2 },
  { slug: "groups", name: "For Groups", dimension: "audience", tier: 2 },
  { slug: "seniors", name: "For Seniors", dimension: "audience", tier: 3 },
  { slug: "pet-friendly", name: "Pet-Friendly", dimension: "audience", tier: 2 },
];

export const TEMPORALS: readonly PseoDimValue[] = [
  { slug: "today", name: "Today", dimension: "temporal", tier: 1 },
  { slug: "this-weekend", name: "This Weekend", dimension: "temporal", tier: 1 },
  { slug: "this-week", name: "This Week", dimension: "temporal", tier: 2 },
  { slug: "spring", name: "Spring", dimension: "temporal", tier: 1 },
  { slug: "summer", name: "Summer", dimension: "temporal", tier: 1 },
  { slug: "fall", name: "Fall", dimension: "temporal", tier: 1 },
  { slug: "winter", name: "Winter", dimension: "temporal", tier: 1 },
  { slug: "january", name: "January", dimension: "temporal", tier: 2 },
  { slug: "february", name: "February", dimension: "temporal", tier: 2 },
  { slug: "march", name: "March", dimension: "temporal", tier: 2 },
  { slug: "april", name: "April", dimension: "temporal", tier: 2 },
  { slug: "may", name: "May", dimension: "temporal", tier: 2 },
  { slug: "june", name: "June", dimension: "temporal", tier: 2 },
  { slug: "july", name: "July", dimension: "temporal", tier: 2 },
  { slug: "august", name: "August", dimension: "temporal", tier: 1 },
  { slug: "september", name: "September", dimension: "temporal", tier: 2 },
  { slug: "october", name: "October", dimension: "temporal", tier: 2 },
  { slug: "november", name: "November", dimension: "temporal", tier: 2 },
  { slug: "december", name: "December", dimension: "temporal", tier: 1 },
];

export const CATEGORIES: readonly PseoDimValue[] = [
  { slug: "italian", name: "Italian", dimension: "category", tier: 1 },
  { slug: "mexican", name: "Mexican", dimension: "category", tier: 1 },
  { slug: "asian", name: "Asian", dimension: "category", tier: 1 },
  { slug: "bbq", name: "BBQ & Smokehouse", dimension: "category", tier: 1 },
  { slug: "brunch", name: "Brunch", dimension: "category", tier: 1 },
  { slug: "coffee", name: "Coffee & Cafes", dimension: "category", tier: 2 },
  { slug: "steakhouse", name: "Steakhouses", dimension: "category", tier: 2 },
  { slug: "pizza", name: "Pizza", dimension: "category", tier: 2 },
  { slug: "live-music", name: "Live Music", dimension: "category", tier: 1 },
  { slug: "festivals", name: "Festivals", dimension: "category", tier: 1 },
  { slug: "arts-culture", name: "Arts & Culture", dimension: "category", tier: 2 },
  { slug: "sports", name: "Sports", dimension: "category", tier: 2 },
  { slug: "farmers-markets", name: "Farmers Markets", dimension: "category", tier: 2 },
  { slug: "museums", name: "Museums", dimension: "category", tier: 2 },
  { slug: "parks", name: "Parks & Nature", dimension: "category", tier: 2 },
];

const VALUES_BY_KEY: Record<PseoDimensionKey, readonly PseoDimValue[]> = {
  content_type: CONTENT_TYPES,
  location: LOCATIONS,
  audience: AUDIENCES,
  temporal: TEMPORALS,
  category: CATEGORIES,
};

export interface PseoPageTypeSpec {
  id: string;
  /** 10 = most important, 100 = least. Orders the batch worker's queue. */
  basePriority: number;
  /** The worker seeds only values with tier <= maxTier; a request may name any tier. */
  dims: ReadonlyArray<{ key: PseoDimensionKey; maxTier?: 1 | 2 | 3 }>;
}

/** The ten page types of src/pseo/pageTypes.ts, in the worker's seeding order. */
export const PAGE_TYPES: readonly PseoPageTypeSpec[] = [
  { id: "location-guide", basePriority: 10, dims: [{ key: "location" }] },
  { id: "content-location", basePriority: 20, dims: [{ key: "content_type", maxTier: 1 }, { key: "location", maxTier: 1 }] },
  { id: "content-category", basePriority: 30, dims: [{ key: "content_type", maxTier: 1 }, { key: "category", maxTier: 1 }] },
  { id: "content-audience", basePriority: 40, dims: [{ key: "content_type", maxTier: 1 }, { key: "audience", maxTier: 1 }] },
  { id: "content-temporal", basePriority: 50, dims: [{ key: "content_type", maxTier: 1 }, { key: "temporal", maxTier: 1 }] },
  { id: "category-location", basePriority: 60, dims: [{ key: "category", maxTier: 1 }, { key: "location", maxTier: 1 }] },
  { id: "audience-temporal", basePriority: 70, dims: [{ key: "audience", maxTier: 1 }, { key: "temporal", maxTier: 1 }] },
  { id: "category-temporal", basePriority: 80, dims: [{ key: "category", maxTier: 1 }, { key: "temporal", maxTier: 1 }] },
  { id: "content-location-audience", basePriority: 90, dims: [{ key: "content_type", maxTier: 1 }, { key: "location", maxTier: 1 }, { key: "audience", maxTier: 1 }] },
  { id: "content-location-temporal", basePriority: 100, dims: [{ key: "content_type", maxTier: 1 }, { key: "location", maxTier: 1 }, { key: "temporal", maxTier: 1 }] },
];

export function dimensionValues(key: PseoDimensionKey): readonly PseoDimValue[] {
  return VALUES_BY_KEY[key];
}

export type PseoRequestCheck =
  | { ok: true; pageTypeId: string; dimensions: PseoDimValue[] }
  | { ok: false; error: string };

// Error text echoes a little of what was sent, never all of it.
const shown = (v: unknown) => (JSON.stringify(v) ?? String(v)).slice(0, 60);

/**
 * Accepts a page type and its dimensions only when both are in the taxonomy,
 * and returns the taxonomy's own entries (name and tier included) in the order
 * they were sent. Each of the page type's dimensions must appear exactly once
 * and nothing else may. The request's `name` and `tier` are never read.
 */
export function checkPseoRequest(pageTypeId: unknown, dimensions: unknown): PseoRequestCheck {
  const spec = PAGE_TYPES.find((p) => p.id === pageTypeId);
  if (!spec) return { ok: false, error: `Unknown pageTypeId ${shown(pageTypeId)}` };
  if (!Array.isArray(dimensions)) return { ok: false, error: "dimensions must be an array" };
  if (dimensions.length !== spec.dims.length) {
    return { ok: false, error: `${spec.id} takes ${spec.dims.length} dimension(s), got ${dimensions.length}` };
  }

  const wanted = new Set<string>(spec.dims.map((d) => d.key));
  const canonical: PseoDimValue[] = [];
  for (const d of dimensions) {
    const entry = (typeof d === "object" && d !== null ? d : {}) as { dimension?: unknown; slug?: unknown };
    const key = entry.dimension;
    if (typeof key !== "string" || !wanted.has(key)) {
      return { ok: false, error: `${spec.id} does not take dimension ${shown(key)} here` };
    }
    wanted.delete(key);
    const value = VALUES_BY_KEY[key as PseoDimensionKey].find((v) => v.slug === entry.slug);
    if (!value) return { ok: false, error: `Unknown ${key} slug ${shown(entry.slug)}` };
    canonical.push(value);
  }
  return { ok: true, pageTypeId: spec.id, dimensions: canonical };
}
