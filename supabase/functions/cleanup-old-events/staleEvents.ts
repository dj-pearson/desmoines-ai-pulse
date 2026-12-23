/**
 * Which events are past the lifecycle window (WEB-BE-080).
 *
 * public.stale_events(days) is the selection hide_stale_events and
 * archive_and_purge_events use: it ages an event from when it ends, not when
 * it opened. This function deletes a purged event's images BEFORE the purge,
 * so it has to pick the same rows, or it strips the pictures off an exhibit
 * the purge keeps.
 *
 * Until migration 20261222140010 is applied the RPC does not exist (PGRST202),
 * and the purge in force then deletes by start date, so that is the fallback.
 * Any other error is returned: guessing here would delete files.
 */
interface QueryError {
  code?: string;
  message: string;
}
interface Query extends PromiseLike<{ data: unknown; count?: number | null; error: QueryError | null }> {
  select(columns: string, options?: { count: 'exact' }): Query;
  eq(column: string, value: unknown): Query;
  is(column: string, value: null): Query;
  lt(column: string, value: string): Query;
  limit(n: number): Query;
}
/** The slice of supabase-js this needs; `unknown` returns keep its generics out. */
export interface StaleEventsClient {
  rpc(fn: 'stale_events', args: { p_older_than_days: number }, options?: { count: 'exact' }): unknown;
  from(table: 'events'): unknown;
}

const RPC_MISSING = 'PGRST202';

/** Ids of the events the purge in force will delete. */
export async function staleEventIds(
  supabase: StaleEventsClient,
  days: number,
  startCutoff: string,
): Promise<{ ids: string[]; error: QueryError | null }> {
  let res = await (supabase.rpc('stale_events', { p_older_than_days: days }) as Query).select('id');
  if (res.error?.code === RPC_MISSING) {
    res = await (supabase.from('events') as Query).select('id').lt('date', startCutoff);
  }
  if (res.error) return { ids: [], error: res.error };
  return { ids: ((res.data ?? []) as { id: string }[]).map((r) => r.id), error: null };
}

/**
 * How many events are past `days`. `hideable` counts only rows the hide phase
 * would touch. limit(1) rather than a HEAD request, whose errors carry no code.
 */
export async function countStaleEvents(
  supabase: StaleEventsClient,
  days: number,
  startCutoff: string,
  hideable: boolean,
): Promise<{ count: number | null; error: QueryError | null }> {
  const narrow = (q: Query) => (hideable ? q.eq('is_hidden', false).is('hidden_at', null) : q).limit(1);
  let res = await narrow(
    (supabase.rpc('stale_events', { p_older_than_days: days }, { count: 'exact' }) as Query).select('id'),
  );
  if (res.error?.code === RPC_MISSING) {
    res = await narrow((supabase.from('events') as Query).select('id', { count: 'exact' }).lt('date', startCutoff));
  }
  return { count: res.error ? null : res.count ?? null, error: res.error };
}
