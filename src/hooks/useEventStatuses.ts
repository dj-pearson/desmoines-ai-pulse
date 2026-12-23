/**
 * Which listed events are cancelled or postponed (WEB-BE-082).
 *
 * A SEPARATE REQUEST, not a column in EVENT_LIST_COLUMNS: PostgREST fails the
 * whole select on a column that is not there yet, so naming event_status in a
 * list before migration 20261223150010 is applied would blank every events
 * page (WEB-QA-017). The same arrangement as useEventIndoorFlags.
 *
 * One small query for the whole site rather than one per page of ids: it asks
 * for the few rows that are NOT going ahead, and every card shares the answer.
 * If it fails, the title's own notice is still read.
 */
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { applyEventVisibility } from '@/lib/eventQuery';
import { eventStatusOf, type EventStatus } from '@/lib/eventStatus';
import type { Event } from '@/lib/types';

/** Reaches back past any run a list still shows as under way. */
const LOOKBACK_DAYS = 120;
const NONE: ReadonlyMap<string, EventStatus> = new Map();

async function fetchCalledOff(): Promise<ReadonlyMap<string, EventStatus>> {
  const since = new Date(Date.now() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await applyEventVisibility(supabase.from('events').select('id, event_status'))
    // .filter, not .in: the typed column list doesn't have event_status yet.
    .filter('event_status', 'in', '(cancelled,postponed)')
    .gte('date', since)
    .limit(1000);
  if (error) {
    // Expected (42703) until the migration is applied; not worth a toast.
    if (import.meta.env.DEV) console.warn('useEventStatuses: event_status unavailable', error.message);
    return NONE;
  }
  // Through `unknown` until types.ts is regenerated with the column.
  const rows = (data ?? []) as unknown as { id: string; event_status?: string | null }[];
  return new Map(rows.map((row) => [row.id, eventStatusOf({ event_status: row.event_status })]));
}

function useCalledOff(): ReadonlyMap<string, EventStatus> {
  const { data } = useQuery({
    queryKey: ['event-statuses'],
    queryFn: fetchCalledOff,
    staleTime: 10 * 60 * 1000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  return data ?? NONE;
}

/** One card's event: the shared answer, else what the row itself says. */
export function useEventStatus(event: Pick<Event, 'id' | 'title' | 'event_status'>): EventStatus {
  return useCalledOff().get(event.id) ?? eventStatusOf(event);
}

/** The events with event_status filled in, for a list's structured data. */
export function useEventsWithStatus<T extends Event>(events: T[] | undefined): T[] | undefined {
  const calledOff = useCalledOff();
  if (!events || calledOff.size === 0) return events;
  return events.map((e) => (calledOff.has(e.id) ? { ...e, event_status: calledOff.get(e.id) } : e));
}
