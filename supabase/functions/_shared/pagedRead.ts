/**
 * Read every row a query matches, or say how many are missing (XPLAT-007).
 *
 * PostgREST caps a response at its configured row limit and returns a plain 200
 * for the capped page, so a `select("*")` over a long history came back short
 * with nothing in the response to show it. A data export cannot do that: each
 * query is read in pages against its exact count, and a shortfall is returned
 * as `missing` for the caller to report.
 */

export const PAGE_SIZE = 1000;

export interface PageError {
  code?: string;
  message: string;
}

export interface PageResult {
  data: Record<string, unknown>[] | null;
  error: PageError | null;
  count?: number | null;
}

/** The slice of a PostgREST select builder this needs. */
export interface PageQuery extends PromiseLike<PageResult> {
  order(column: string, options?: { ascending?: boolean }): PageQuery;
  range(from: number, to: number): PageQuery;
}

export interface AllRows {
  rows: Record<string, unknown>[];
  /** The first page could not be read: nothing is known about the table. */
  error?: PageError;
  /** Rows were read but not all of them. A sentence for the export document. */
  missing?: string;
}

const UNDEFINED_COLUMN = "42703";
const RANGE_PAST_END = "PGRST103";

/**
 * `query` builds a fresh select with `{ count: "exact" }` and its filters each
 * time; a builder can only be awaited once.
 *
 * Pages need a stable order. `id` where there is one, else `created_at`, else
 * a single unordered page, which is complete only if the count says so.
 */
export async function readAllRows(query: () => PageQuery): Promise<AllRows> {
  let first: PageResult | null = null;
  let order: string | null = null;
  for (const column of ["id", "created_at", null]) {
    const base = query();
    first = await (column ? base.order(column, { ascending: true }) : base).range(0, PAGE_SIZE - 1);
    order = column;
    if (first.error?.code !== UNDEFINED_COLUMN) break;
  }
  if (!first || first.error) return { rows: [], error: first?.error ?? { message: "no response" } };

  const rows = [...(first.data ?? [])];
  const total = first.count ?? null;
  // The next offset is what the server returned, not PAGE_SIZE: its own cap may
  // be lower.
  let offset = rows.length;
  while (order && offset > 0 && (total === null || offset < total)) {
    const page: PageResult = await query().order(order, { ascending: true }).range(offset, offset + PAGE_SIZE - 1);
    if (page.error?.code === RANGE_PAST_END) break;
    if (page.error) {
      return { rows, missing: `Read ${rows.length} of ${total ?? "an unknown number of"} rows, then: ${page.error.message}` };
    }
    const got = page.data ?? [];
    if (got.length === 0) break;
    rows.push(...got);
    offset += got.length;
  }

  // created_at repeats, so a page boundary inside a tie can return one row twice
  // and skip another. Dropping the repeats lets the count expose the skip.
  const distinct = order === "created_at" && offset > (first.data ?? []).length
    ? [...new Map(rows.map((row) => [JSON.stringify(row), row])).values()]
    : rows;
  if (total !== null && distinct.length < total) {
    return { rows: distinct, missing: `Read ${distinct.length} of ${total} rows.` };
  }
  return { rows: distinct };
}
