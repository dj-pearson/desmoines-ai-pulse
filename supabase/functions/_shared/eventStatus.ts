/**
 * Is this event still on? (WEB-BE-082)
 *
 * Sources say so in two places: schema.org eventStatus in a page's JSON-LD, and
 * a notice in the title ("Opera in the Park/CANCELLED"). Both reduce to the
 * value of events.event_status (migration 20261223150010). Null means nobody
 * said, which every reader treats as scheduled.
 *
 * Pure and import-free: src/lib/eventStatus.ts uses this same file in the
 * browser and in the Pages middleware. crawlers/event_detail.py is the Python
 * port; eventStatusCases.json is what both must answer.
 */
export type EventStatus = "scheduled" | "cancelled" | "postponed";

const SCHEMA_STATUS: Record<string, EventStatus> = {
  eventscheduled: "scheduled",
  // On, at the date the page now gives.
  eventrescheduled: "scheduled",
  eventmovedonline: "scheduled",
  eventcancelled: "cancelled",
  eventpostponed: "postponed",
};

/** schema.org eventStatus, as a full URL, a bare name or a list of either. */
export function schemaEventStatus(raw: unknown): EventStatus | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") return null;
  return SCHEMA_STATUS[value.trim().split("/").pop()!.toLowerCase()] ?? null;
}

// A notice is in capitals and set off by punctuation, or in brackets. Anything
// looser reads a show called "Cancelled: A Comedy" as called off.
const SEPARATOR = "(?:[:|]|/+|[-\\u2013\\u2014*]+)";
const TITLE_NOTICES: ReadonlyArray<{ re: RegExp; status: number; title: number }> = [
  { re: /^\s*[[(]\s*(cancell?ed|postponed)\s*[\])][\s:-]*(\S.*)$/i, status: 1, title: 2 },
  { re: new RegExp(`^\\W*(CANCELL?ED|POSTPONED)\\s*${SEPARATOR}\\s*(\\w.*)$`), status: 1, title: 2 },
  { re: /^(.*\S)\s*[[(]\s*(cancell?ed|postponed)\s*[\])]\W*$/i, status: 2, title: 1 },
  { re: new RegExp(`^(.*\\w\\W*?)\\s*${SEPARATOR}\\s*(CANCELL?ED|POSTPONED)\\W*$`), status: 2, title: 1 },
];

/** The status a title announces, and the title without the notice. */
export function splitTitleStatus(title: string | null | undefined): { status: EventStatus | null; title: string } {
  const text = title ?? "";
  for (const notice of TITLE_NOTICES) {
    const m = notice.re.exec(text);
    if (m) {
      const status = m[notice.status].toLowerCase() === "postponed" ? "postponed" : "cancelled";
      return { status, title: m[notice.title].trim() };
    }
  }
  return { status: null, title: text };
}

/** What a stored or scraped event says: its own field first, then its title. */
export function eventStatusOf(event: { event_status?: string | null; title?: string | null }): EventStatus {
  const own = event.event_status;
  if (own === "scheduled" || own === "cancelled" || own === "postponed") return own;
  return splitTitleStatus(event.title).status ?? "scheduled";
}

const titleKey = (title: string | null | undefined) =>
  splitTitleStatus(title).title.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * The status to write for a scraped item, or null for one that is on. With the
 * stored row it matched, the titles must also be equal apart from the notice:
 * the dedupe accepts an 80% similar title from one listing page, which is good
 * enough to skip an insert and not to call another class off.
 */
export function calledOffStatus(
  item: { event_status?: string | null; title?: string | null },
  row?: { title?: string | null },
): EventStatus | null {
  const status = eventStatusOf(item);
  if (status === "scheduled") return null;
  return row && titleKey(item.title) !== titleKey(row.title) ? null : status;
}

/**
 * Record cancellations and postponements on stored rows, one UPDATE each.
 *
 * Separate from the insert on purpose: until the migration is applied the
 * column is a 42703, which here costs the status and in the insert would cost
 * every event in the chunk. Stops at the first error. A row an admin locked, or
 * that already says so, is not matched.
 */
export async function writeEventStatuses(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  statuses: ReadonlyMap<string, EventStatus>,
): Promise<{ written: number; error: string | null }> {
  let written = 0;
  for (const [id, status] of statuses) {
    const { data, error } = await supabase
      .from("events")
      .update({ event_status: status, updated_at: new Date().toISOString() })
      .eq("id", id)
      .or(`event_status.is.null,event_status.neq.${status}`)
      .is("locked_fields->status", null)
      .select("id");
    if (error) return { written, error: error.message ?? String(error) };
    written += (data ?? []).length;
  }
  return { written, error: null };
}
