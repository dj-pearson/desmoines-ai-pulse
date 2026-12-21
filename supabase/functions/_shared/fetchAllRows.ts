/**
 * Every row of a query, page by page. PostgREST returns at most 1000 rows to a
 * plain select and says nothing about the rest, so a "do we already have this?"
 * read that isn't paged starts answering no once the table outgrows a page.
 *
 * The callback must order by a unique column. Throws on a failed page: a short
 * list would be read as "not stored".
 */
export const FETCH_ALL_PAGE = 1000;

export async function fetchAllRows<T>(
  page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += FETCH_ALL_PAGE) {
    const { data, error } = await page(from, from + FETCH_ALL_PAGE - 1);
    if (error) throw new Error(`paged read failed at row ${from}: ${error.message}`);
    const batch = (data ?? []) as T[];
    rows.push(...batch);
    if (batch.length < FETCH_ALL_PAGE) return rows;
  }
}
