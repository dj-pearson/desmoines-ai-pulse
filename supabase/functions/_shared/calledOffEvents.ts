/**
 * Keep cancelled and postponed events out of the mail we send (WEB-BE-082).
 *
 * A reminder that a cancelled show "starts tomorrow" sends someone to a dark
 * venue. Every sender that lists events passes them through here after its own
 * read. A postponed event is left out too: the date we would print is the one
 * it is no longer on.
 *
 * A SEPARATE READ, not a column in each sender's select: until migration
 * 20261223150010 is applied event_status is a 42703, which in the main select
 * would cost the whole email. Here it costs the stored status only, and the
 * title's own notice ("CANCELLED: X") still counts. Any other failure is
 * treated the same way and logged: one stale line beats no digest for anyone.
 */
import { eventStatusOf } from "./eventStatus.ts";

interface MailedEvent {
  id: string;
  title?: string | null;
}

/** ids per request: 100 uuids keep the query string near 4KB. */
const IDS_PER_REQUEST = 100;

/** Which of these events are not going ahead as listed. */
export async function calledOffIds(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  events: readonly MailedEvent[],
): Promise<Set<string>> {
  const stored = new Map<string, string | null>();
  const ids = [...new Set(events.map((e) => e.id))];
  for (let i = 0; i < ids.length; i += IDS_PER_REQUEST) {
    const { data, error } = await supabase
      .from("events")
      .select("id, event_status")
      .in("id", ids.slice(i, i + IDS_PER_REQUEST));
    if (error) {
      console.warn(`[calledOffEvents] event_status not read, using titles only: ${error.message}`);
      break;
    }
    for (const row of data ?? []) stored.set(row.id, row.event_status);
  }
  return new Set(
    events
      .filter((e) => eventStatusOf({ event_status: stored.get(e.id), title: e.title }) !== "scheduled")
      .map((e) => e.id),
  );
}

/** The same list without them, in the same order. */
export async function withoutCalledOff<T extends MailedEvent>(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  events: readonly T[],
): Promise<T[]> {
  const off = await calledOffIds(supabase, events);
  return events.filter((e) => !off.has(e.id));
}
