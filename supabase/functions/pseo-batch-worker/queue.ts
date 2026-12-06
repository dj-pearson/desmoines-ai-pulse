/**
 * The batch worker's queue rules, kept out of index.ts (which starts a server
 * on import) so pseo-taxonomy-gate.test.ts can run them.
 */
import {
  checkPseoRequest,
  dimensionValues,
  PAGE_TYPES,
  type PseoDimValue,
  type PseoPageTypeSpec,
} from "../_shared/pseoTaxonomy.ts";

export interface QueueRow {
  id: string;
  page_type_id: string;
  dimensions: PseoDimValue[];
  tier: 1 | 2 | 3;
  priority: number;
  status: "pending";
}

function buildQueueId(pageTypeId: string, dims: PseoDimValue[]): string {
  const sorted = [...dims].map((d) => d.slug).sort().join("_");
  return `${pageTypeId}__${sorted}`;
}

function crossProduct<T>(arrays: T[][]): T[][] {
  return arrays.reduce<T[][]>(
    (acc, arr) => acc.flatMap((combo) => arr.map((item) => [...combo, item])),
    [[]],
  );
}

/**
 * tier = number of dimensions, so 1-dim < 2-dim < 3-dim in the queue order;
 * priority = base x 10 + (max dimension tier - 1), so the same tier sorts by
 * page type first and dimension quality second.
 */
export function buildQueueRows(spec: PseoPageTypeSpec): QueueRow[] {
  const filteredDims = spec.dims.map(({ key, maxTier }) =>
    dimensionValues(key).filter((v) => !maxTier || v.tier <= maxTier)
  );

  return crossProduct(filteredDims).map((dims) => {
    const maxDimTier = Math.max(...dims.map((d) => d.tier));
    return {
      id: buildQueueId(spec.id, dims),
      page_type_id: spec.id,
      dimensions: dims,
      tier: dims.length as 1 | 2 | 3,
      priority: spec.basePriority * 10 + (maxDimTier - 1),
      status: "pending",
    };
  });
}

export function allQueueRows(): QueueRow[] {
  return PAGE_TYPES.flatMap(buildQueueRows);
}

export interface PendingItem {
  id: string;
  page_type_id: unknown;
  dimensions: unknown;
  attempts?: number | null;
}

export type QueueVerdict =
  | { ok: true; body: { pageTypeId: string; dimensions: PseoDimValue[] } }
  | {
    ok: false;
    error: string;
    update: { status: "failed"; error_message: string; attempts: number; started_at: null };
  };

/**
 * WEB-SEC-096. A queue row is only as trustworthy as whoever wrote it, and
 * enqueue_pseo_generation was callable by anon. A row outside the taxonomy is
 * marked failed for good (no retry would make it valid) and never reaches
 * generate-pseo-page; a valid row is sent with the taxonomy's own entries.
 */
export function screenQueueItem(item: PendingItem): QueueVerdict {
  const checked = checkPseoRequest(item.page_type_id, item.dimensions);
  if (checked.ok) {
    return { ok: true, body: { pageTypeId: checked.pageTypeId, dimensions: checked.dimensions } };
  }
  const error = `Rejected, not in the pSEO taxonomy: ${checked.error}`;
  return {
    ok: false,
    error,
    update: { status: "failed", error_message: error, attempts: (item.attempts ?? 0) + 1, started_at: null },
  };
}
